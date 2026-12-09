// Protection contre les fausses demandes (27/11/2026) : les partenaires paient
// chaque déblocage, une demande ne part donc chez eux qu'une fois l'adresse email
// confirmée par le particulier. Avant l'enregistrement : anti-robot Cloudflare
// Turnstile, numéro de téléphone valide, au plus trois demandes par jour pour un
// même email ou un même numéro.
// Décision : kompasio/dodomove/docs/DECISIONS.md (2026-11-27).

const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { isPossiblePhoneNumber, isValidPhoneNumber } = require('libphonenumber-js');
const emails = require('./lead-emails');
const { buildSummary } = require('./lead-dispatch');

const REQUESTS_TABLE = 'tblic0CaPaaKZwouK';
const PENDING_STATUS = 'À confirmer';
const CONFIRMED_STATUS = 'New';
const CONFIRM_VALIDITY_DAYS = 7;
const SUBMISSIONS_PER_CONTACT_PER_DAY = 3;
const RESENDS_PER_REQUEST_PER_DAY = 3;
const REMINDER_HOURS = [24, 48, 72];
const REMINDER_CHECK_MINUTES = 30;
const DAY_MS = 24 * 3600 * 1000;
const REFERENCE_PATTERN = /^DM-\d{6}-\d{3}$/;
const FUNNEL_URL = process.env.FUNNEL_URL || 'https://devis.dodomove.fr';
const REPLY_TO = process.env.LEAD_ALERT_EMAIL || 'bost.analytics@gmail.com';
const SENDER = 'Dodomove <hello@dodomove.fr>';
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// Compteurs en mémoire, sur 24 h glissantes. Ils repartent de zéro à chaque
// redémarrage du serveur : c'est un frein, pas un registre.
function createCounter() {
  const hits = new Map();
  return {
    count(key) {
      const now = Date.now();
      const recent = (hits.get(key) || []).filter(t => now - t < DAY_MS);
      hits.set(key, recent);
      return recent.length;
    },
    add(key) {
      const list = hits.get(key) || [];
      list.push(Date.now());
      hits.set(key, list);
    },
  };
}

function contactKeys(contactInfo = {}) {
  const keys = [];
  const email = String(contactInfo.email || '').trim().toLowerCase();
  const phone = String(contactInfo.phone || '').replace(/[^\d+]/g, '');
  if (email) keys.push(`email:${email}`);
  if (phone) keys.push(`phone:${phone}`);
  return keys;
}

function rejection(status, code, error) {
  return { status, body: { success: false, code, error } };
}

async function verifyTurnstile(token, remoteIp) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true; // Pas encore configuré : contrôle sauté (voir README)
  if (!token || typeof token !== 'string') return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.append('remoteip', remoteIp);
    const res = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body });
    const data = await res.json();
    if (!data.success) console.warn('Turnstile refusé:', (data['error-codes'] || []).join(', '));
    return data.success === true;
  } catch (error) {
    // Cloudflare injoignable : on laisse passer plutôt que de perdre une vraie demande,
    // la confirmation par email reste le vrai verrou
    console.error('Turnstile injoignable, demande acceptée:', error.message);
    return true;
  }
}

function createRequestConfirmation({ base, resend, leadDispatch, requestAccessKey, vehicleEnrichment = null }) {
  const submissions = createCounter();
  const resends = createCounter();
  const confirming = new Set();

  function confirmKey(reference) {
    const secret = process.env.REQUEST_LINK_SECRET;
    if (!secret || !reference) return null;
    return crypto.createHmac('sha256', secret).update(`confirm:${reference}`).digest('base64url').slice(0, 32);
  }

  function isValidConfirmKey(reference, key) {
    const expected = confirmKey(reference);
    if (!expected || typeof key !== 'string' || key.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(key));
  }

  function isValidAccessKey(reference, key) {
    const expected = requestAccessKey(reference);
    if (!expected || typeof key !== 'string' || key.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(key));
  }

  function confirmUrl(reference) {
    return `${FUNNEL_URL}/confirmer/${encodeURIComponent(reference)}?c=${confirmKey(reference)}`;
  }

  // Contrôles avant l'enregistrement d'une demande. Renvoie null si tout va bien.
  async function checkSubmission(req) {
    const body = req.body || {};
    const contactInfo = body.contactInfo || {};

    if (!(await verifyTurnstile(body.turnstileToken, req.ip))) {
      return rejection(403, 'robot', 'La vérification anti-robot n\'a pas abouti. Rechargez la page et réessayez.');
    }

    const phone = String(contactInfo.phone || '').replace(/\s/g, '');
    // Refus seulement si la longueur est impossible pour l'indicatif : les tables de
    // numéros sont parfois plus strictes que la réalité (nouvelles tranches, DOM)
    if (!phone || !isPossiblePhoneNumber(phone)) {
      console.warn('Demande refusée : numéro de téléphone invalide');
      return rejection(400, 'invalid_phone', 'Ce numéro de téléphone ne semble pas valide. Vérifiez l\'indicatif et le nombre de chiffres.');
    }
    if (!isValidPhoneNumber(phone)) console.warn('Numéro de longueur possible mais hors des tranches connues, demande acceptée');

    if (contactKeys(contactInfo).some(key => submissions.count(key) >= SUBMISSIONS_PER_CONTACT_PER_DAY)) {
      console.warn('Demande refusée : trop de demandes pour ce contact en 24 h');
      return rejection(429, 'too_many', 'Vous avez déjà envoyé plusieurs demandes aujourd\'hui. Vérifiez votre boîte mail, ou écrivez-nous à hello@dodomove.fr.');
    }
    return null;
  }

  function recordSubmission(contactInfo) {
    contactKeys(contactInfo).forEach(key => submissions.add(key));
  }

  // Email de confirmation. Ne lève jamais d'erreur : la demande reste enregistrée.
  async function sendConfirmation(fields, vehicles, reminder = 0) {
    const reference = fields.reference;
    if (!fields.contact_email || !confirmKey(reference)) {
      console.error(`Email de confirmation impossible pour ${reference} (email ou REQUEST_LINK_SECRET manquant)`);
      return false;
    }
    try {
      const { subject, html } = emails.confirmRequestEmail({
        firstName: fields.contact_first_name || '',
        summary: buildSummary(fields, vehicles),
        reference,
        confirmUrl: confirmUrl(reference),
        validityDays: CONFIRM_VALIDITY_DAYS,
        reminder,
      });
      const { error } = await resend.emails.send({ from: SENDER, to: fields.contact_email, subject, html, reply_to: REPLY_TO });
      if (error) throw new Error(error.message || JSON.stringify(error));
      console.log(`Email de confirmation${reminder ? ` (relance ${reminder})` : ''} envoyé pour ${reference}`);
      return true;
    } catch (error) {
      console.error(`Email de confirmation non envoyé (${reference}):`, error.message);
      await leadDispatch.alertAdmin('Email de confirmation non envoyé', reference,
        `Le particulier ne peut pas confirmer sa demande, qui ne partira chez aucun transporteur : ${error.message}`);
      return false;
    }
  }

  async function findRequest(reference) {
    if (!REFERENCE_PATTERN.test(reference || '')) return null;
    const [record] = await base(REQUESTS_TABLE).select({ filterByFormula: `{reference} = '${reference}'`, maxRecords: 1 }).firstPage();
    return record || null;
  }

  function isExpired(record) {
    const created = new Date(record._rawJson?.createdTime || record.fields.created_at || 0);
    return Date.now() - created.getTime() > CONFIRM_VALIDITY_DAYS * DAY_MS;
  }

  // Relances des demandes jamais confirmées : à 24, 48 et 72 h (Pierre, 27/11/2026).
  // Une seule relance par passage et par demande : un serveur arrêté deux jours
  // n'envoie pas trois emails d'un coup, seulement la plus récente due.
  let remindersRunning = false;
  async function runReminders(now = Date.now()) {
    if (remindersRunning) return { skipped: true };
    remindersRunning = true;
    const result = { sent: 0, failed: 0 };
    try {
      const records = await base(REQUESTS_TABLE).select({
        filterByFormula: `AND({status} = '${PENDING_STATUS}', IS_AFTER(CREATED_TIME(), DATEADD(NOW(), -${CONFIRM_VALIDITY_DAYS}, 'days')))`,
      }).all();
      for (const record of records) {
        const created = new Date(record._rawJson?.createdTime || record.fields.created_at || 0).getTime();
        const hours = (now - created) / 3600000;
        const due = REMINDER_HOURS.filter(h => hours >= h).length; // 0 à 3
        const done = Number(record.fields.relances_confirmation || 0);
        if (due <= done) continue;
        // Compteur posé avant l'envoi : jamais deux fois la même relance, quitte à en perdre une
        await base(REQUESTS_TABLE).update(record.id, {
          relances_confirmation: due,
          derniere_relance_le: new Date(now).toISOString(),
        });
        const vehicles = await leadDispatch.loadVehicles(record.fields.reference).catch(() => []);
        const ok = await sendConfirmation(record.fields, vehicles, due);
        ok ? result.sent++ : result.failed++;
      }
      if (result.sent || result.failed) console.log(`Relances de confirmation : ${result.sent} envoyée(s), ${result.failed} en échec`);
    } catch (error) {
      console.error('Relances de confirmation en échec:', error.message);
      result.error = error.message;
    } finally {
      remindersRunning = false;
    }
    return result;
  }

  function startReminderSchedule() {
    if (process.env.CONFIRMATION_REMINDERS_ENABLED === 'false') {
      console.log('Relances de confirmation désactivées (CONFIRMATION_REMINDERS_ENABLED=false)');
      return null;
    }
    setTimeout(() => runReminders(), 60 * 1000);
    return setInterval(() => runReminders(), REMINDER_CHECK_MINUTES * 60 * 1000);
  }

  // Sens du trajet, renvoyé à la page de confirmation pour la conversion Google Ads
  const routeOf = (record) => ({
    departureCountry: record.fields.departure_country || '',
    arrivalCountry: record.fields.arrival_country || '',
  });

  const router = express.Router();
  router.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }));

  // Clic sur le lien de l'email : la demande devient « New » puis part aux partenaires
  router.post('/:reference/confirm', async (req, res) => {
    const { reference } = req.params;
    if (!REFERENCE_PATTERN.test(reference) || !isValidConfirmKey(reference, req.body?.c)) {
      return res.status(404).json({ success: false, code: 'unknown', error: 'Ce lien de confirmation n\'est pas valide.' });
    }
    if (confirming.has(reference)) {
      return res.status(429).json({ success: false, code: 'in_progress', error: 'Confirmation en cours, patientez quelques secondes.' });
    }
    confirming.add(reference);
    try {
      const record = await findRequest(reference);
      if (!record) return res.status(404).json({ success: false, code: 'unknown', error: 'Cette demande n\'existe plus.' });
      const accessKey = requestAccessKey(reference);

      if (record.fields.status !== PENDING_STATUS) {
        return res.json({ success: true, already: true, reference, accessKey, ...routeOf(record) });
      }
      if (isExpired(record)) {
        return res.status(410).json({ success: false, code: 'expired', error: `Ce lien a expiré : il était valable ${CONFIRM_VALIDITY_DAYS} jours. Refaites une demande, cela prend deux minutes.` });
      }

      const confirmedAt = new Date().toISOString();
      try {
        await base(REQUESTS_TABLE).update(record.id, { status: CONFIRMED_STATUS, email_confirme_le: confirmedAt }, { typecast: true });
      } catch (error) {
        // Champ email_confirme_le absent de la table : le statut suffit
        console.warn('email_confirme_le non enregistré:', error.message);
        await base(REQUESTS_TABLE).update(record.id, { status: CONFIRMED_STATUS }, { typecast: true });
      }
      console.log(`Demande ${reference} confirmée par email`);

      const fields = { ...record.fields, status: CONFIRMED_STATUS };
      // Envoi aux partenaires après la réponse : on laisse d'abord finir l'estimation IA des
      // véhicules (quelques secondes au plus), pour que le résumé transporteur soit complet
      setImmediate(async () => {
        if (vehicleEnrichment) await vehicleEnrichment.waitFor(reference).catch(() => {});
        const vehicles = await leadDispatch.loadVehicles(reference).catch(() => []);
        leadDispatch.dispatchRequest(record.id, fields, vehicles);
      });

      res.json({ success: true, reference, accessKey, ...routeOf(record) });
    } catch (error) {
      console.error(`Confirmation en échec pour ${reference}:`, error.message);
      res.status(500).json({ success: false, code: 'server', error: 'Un problème technique empêche la confirmation. Réessayez dans quelques minutes.' });
    } finally {
      confirming.delete(reference);
    }
  });

  // Renvoyer l'email, depuis la page de suivi (clé d'accès de la page exigée)
  router.post('/:reference/resend', async (req, res) => {
    const { reference } = req.params;
    if (!REFERENCE_PATTERN.test(reference) || !isValidAccessKey(reference, req.body?.k)) {
      return res.status(404).json({ success: false, code: 'unknown', error: 'Demande introuvable.' });
    }
    if (resends.count(reference) >= RESENDS_PER_REQUEST_PER_DAY) {
      return res.status(429).json({ success: false, code: 'too_many', error: 'L\'email a déjà été renvoyé plusieurs fois aujourd\'hui. Regardez vos courriers indésirables, ou écrivez-nous à hello@dodomove.fr.' });
    }
    try {
      const record = await findRequest(reference);
      if (!record) return res.status(404).json({ success: false, code: 'unknown', error: 'Demande introuvable.' });
      if (record.fields.status !== PENDING_STATUS) return res.json({ success: true, already: true });
      if (isExpired(record)) {
        return res.status(410).json({ success: false, code: 'expired', error: 'Cette demande a expiré. Refaites une demande, cela prend deux minutes.' });
      }
      resends.add(reference);
      const vehicles = await leadDispatch.loadVehicles(reference).catch(() => []);
      const sent = await sendConfirmation(record.fields, vehicles);
      if (!sent) return res.status(502).json({ success: false, code: 'email', error: 'L\'email n\'a pas pu partir. Réessayez dans quelques minutes.' });
      res.json({ success: true });
    } catch (error) {
      console.error(`Renvoi de confirmation en échec pour ${reference}:`, error.message);
      res.status(500).json({ success: false, code: 'server', error: 'Un problème technique empêche le renvoi. Réessayez dans quelques minutes.' });
    }
  });

  return { checkSubmission, recordSubmission, sendConfirmation, runReminders, startReminderSchedule, router, confirmKey };
}

module.exports = {
  createRequestConfirmation,
  PENDING_STATUS,
  CONFIRM_VALIDITY_DAYS,
};
