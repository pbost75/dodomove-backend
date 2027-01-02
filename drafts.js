// « Terminer plus tard » et étape photos (lots 1 et 2, 09/12/2026).
// Spec validée : kompasio/dodomove/site-web/fonction-reprise/SPEC.md (dossier du studio).
//
// Un brouillon = une ligne de la table Airtable « Brouillons ». Il garde les réponses du
// formulaire SANS prénom, nom, téléphone, commentaire ni consentement, et les photos de l'étape
// photos. Le lien envoyé par email porte un jeton : seule son empreinte SHA-256 est stockée (une
// fuite de la base ne donne aucun lien valable). L'identifiant public du brouillon (draftId) est
// l'identifiant de la ligne Airtable : il sert à mettre à jour le brouillon et à y joindre des
// photos depuis l'appareil qui l'a créé.
//
// Durées : 30 jours après le dernier enregistrement, 7 jours sans email (photos seules). Un
// brouillon converti (demande envoyée) est vidé de ses réponses tout de suite ; la ligne reste
// 30 jours pour que le lien de l'email affiche « Cette demande est déjà envoyée ». Ses photos,
// recopiées dans la demande, y sont retirées au passage suivant de la tâche d'effacement
// (Airtable télécharge la copie depuis leur adresse, il ne faut pas la retirer trop tôt).

const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const emails = require('./lead-emails');

const DRAFTS_TABLE = process.env.AIRTABLE_DRAFTS_TABLE || 'Brouillons';
const REQUESTS_TABLE = 'tblic0CaPaaKZwouK';
const FUNNEL_URL = process.env.FUNNEL_URL || 'https://devis.dodomove.fr';
const REPLY_TO = require('./team-emails').alertEmails();
const SENDER = 'Dodomove <hello@dodomove.fr>';
const AIRTABLE_CONTENT_URL = 'https://content.airtable.com/v0';

const DAY_MS = 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;
const VALIDITY_DAYS = 30;
const VALIDITY_DAYS_NO_EMAIL = 7;
const PHOTO_RETENTION_MONTHS = 6;
const MAX_PHOTOS = 10;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;   // limite d'Airtable par fichier
const MAX_STATE_CHARS = 60 * 1024;
const EMAILS_PER_HOUR = 3;
const EMAILS_PER_DAY = 5;
const PHOTOS_PER_DRAFT_PER_HOUR = 30;
const KEPT_TOKENS = 5;                     // anciens liens encore valables pour la même adresse
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const DRAFT_ID_PATTERN = /^rec[A-Za-z0-9]{14}$/;
const ATTACHMENT_ID_PATTERN = /^att[A-Za-z0-9]{14}$/;
const STEP_PATTERN = /^[a-z][a-z-]{1,39}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STATUS = { active: 'actif', converted: 'converti', expired: 'expiré', erased: 'effacé' };

// Réponses gardées : tout le store du formulaire, sauf l'identité et le consentement.
// Liste blanche : un champ ajouté plus tard au store n'entre pas sans décision.
const KEPT_KEYS = [
  'departureAddress', 'arrivalAddress', 'movingDate', 'pickupMethod', 'deliveryMethod', 'acceptsPortPickup',
  'pickupHousingInfo', 'deliveryHousingInfo', 'shippingReason', 'taxExemptionEligibility',
  'shippingItems', 'personalBelongingsDetails', 'vehicleDetails',
];

function sanitizeState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const kept = {};
  for (const key of KEPT_KEYS) {
    if (state[key] !== undefined) kept[key] = state[key];
  }
  // Aperçus locaux des photos (adresses blob:) : sans valeur sur un autre appareil
  if (kept.personalBelongingsDetails && typeof kept.personalBelongingsDetails === 'object') {
    const { images, imageUrl, ...rest } = kept.personalBelongingsDetails;
    kept.personalBelongingsDetails = rest;
  }
  return kept;
}

const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url');

function cleanEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null;
}

function routeOf(state) {
  const from = state?.departureAddress?.city || '';
  const to = state?.arrivalAddress?.city || '';
  return from && to ? `${from} → ${to}` : '';
}

function formatDay(value, withYear = true) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const opts = { day: 'numeric', month: 'long', timeZone: 'Europe/Paris' };
  if (withYear) opts.year = 'numeric';
  return d.toLocaleDateString('fr-FR', opts);
}

function dateLabel(movingDate) {
  if (!movingDate) return '';
  if (movingDate.isFlexible && movingDate.startDate) {
    return movingDate.endDate
      ? `Entre le ${formatDay(movingDate.startDate)} et le ${formatDay(movingDate.endDate)}`
      : `Dès le ${formatDay(movingDate.startDate)}`;
  }
  return movingDate.exactDate ? `Le ${formatDay(movingDate.exactDate)}` : '';
}

function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

// Airtable : table absente ou champ inconnu. Le reste du formulaire continue de marcher.
function isMissingTableError(error) {
  const code = String(error?.error || error?.code || '');
  return ['TABLE_NOT_FOUND', 'NOT_FOUND', 'MODEL_NOT_FOUND', 'INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND', 'UNKNOWN_FIELD_NAME', 'INVALID_VALUE_FOR_COLUMN']
    .includes(code) || /could not find table|unknown field name/i.test(String(error?.message || ''));
}

function parseState(raw) {
  try {
    const data = JSON.parse(raw || '');
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function publicPhoto(attachment) {
  return {
    id: attachment.id,
    thumb: attachment.thumbnails?.large?.url || attachment.thumbnails?.small?.url || attachment.url,
  };
}

// Envoi d'une pièce jointe : API « upload attachment » d'Airtable (fichier en base64, 5 Mo au plus)
function createAirtableUploader({ apiKey = process.env.AIRTABLE_API_KEY, baseId = process.env.AIRTABLE_BASE_ID, fetchImpl = globalThis.fetch } = {}) {
  return async function upload(recordId, field, { base64, contentType, filename }) {
    if (!apiKey || !baseId) throw new Error('AIRTABLE_API_KEY ou AIRTABLE_BASE_ID manquant');
    const res = await fetchImpl(`${AIRTABLE_CONTENT_URL}/${baseId}/${recordId}/${encodeURIComponent(field)}/uploadAttachment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contentType, file: base64, filename }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(`Airtable upload ${res.status}: ${data?.error?.message || data?.error?.type || data?.error || 'erreur'}`);
      error.error = data?.error?.type || data?.error;
      error.statusCode = res.status;
      throw error;
    }
    // Réponse : { id, fields: { <id ou nom du champ>: [pièces jointes] } }
    const lists = Object.values(data.fields || {}).filter(Array.isArray);
    return lists[0] || [];
  };
}

// Compteurs glissants en mémoire (un frein, pas un registre : repartent de zéro au redémarrage)
function createWindowCounter(windowMs) {
  const hits = new Map();
  return {
    count(key) {
      const now = Date.now();
      const recent = (hits.get(key) || []).filter(t => now - t < windowMs);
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

function createDrafts({
  base,
  resend,
  requestAccessKey = () => null,
  alertAdmin = async () => {},
  upload = createAirtableUploader(),
  logger = console,
  clock = () => Date.now(),
}) {
  const table = () => base(DRAFTS_TABLE);
  const emailsLastHour = createWindowCounter(HOUR_MS);
  const emailsLastDay = createWindowCounter(DAY_MS);
  const photosLastHour = createWindowCounter(HOUR_MS);
  let missingTableAlerted = false;

  const unavailable = (res, error) => {
    if (isMissingTableError(error)) {
      logger.error(`Brouillons : table « ${DRAFTS_TABLE} » absente ou incomplète dans Airtable (${error.message}). Voir README, section « Terminer plus tard ».`);
      if (!missingTableAlerted) {
        missingTableAlerted = true;
        alertAdmin('Table Brouillons absente ou incomplète', '-', `« Terminer plus tard » et l'étape photos ne marchent pas : ${error.message}`).catch(() => {});
      }
    } else {
      logger.error('Brouillons : erreur Airtable:', error.message);
    }
    return res.status(503).json({
      success: false,
      code: 'unavailable',
      error: 'Cette fonction est momentanément indisponible. Vos réponses restent sur cet appareil.',
    });
  };

  async function findById(draftId) {
    if (!DRAFT_ID_PATTERN.test(draftId || '')) return null;
    try {
      return await table().find(draftId);
    } catch (error) {
      // Ligne inconnue (identifiant périmé) : rien à reprendre. Table absente : erreur remontée.
      const notFound = error?.statusCode === 404 || String(error?.error) === 'NOT_FOUND';
      if (notFound && /record/i.test(String(error?.message))) return null;
      throw error;
    }
  }

  async function findByToken(token) {
    if (!TOKEN_PATTERN.test(token || '')) return null;
    const hash = hashToken(token); // hexadécimal : sans risque dans une formule
    const [record] = await table().select({ filterByFormula: `FIND('${hash}', {jeton_hash})`, maxRecords: 1 }).firstPage();
    return record || null;
  }

  const isExpired = (record, now = clock()) => {
    const expires = new Date(record.fields.expire_le || 0).getTime();
    return !expires || expires < now;
  };

  const isUsable = record => record && record.fields.statut === STATUS.active && !isExpired(record);

  function expiryFrom(now, hasEmail) {
    return new Date(now + (hasEmail ? VALIDITY_DAYS : VALIDITY_DAYS_NO_EMAIL) * DAY_MS);
  }

  async function sendResumeEmail({ email, token, state, stepNumber, stepTotal, expiresAt }) {
    const { subject, html } = emails.resumeDraftEmail({
      route: routeOf(state),
      dateLabel: dateLabel(state.movingDate),
      stepNumber,
      stepTotal,
      resumeUrl: `${FUNNEL_URL}/reprendre/${token}`,
      eraseUrl: `${FUNNEL_URL}/reprendre/${token}?effacer=1`,
      expiresLabel: formatDay(expiresAt),
      expiresShort: formatDay(expiresAt, false),
    });
    const { error } = await resend.emails.send({ from: SENDER, to: email, subject, html, reply_to: REPLY_TO });
    if (error) throw new Error(error.message || JSON.stringify(error));
  }

  // Après l'envoi d'une demande : photos recopiées dans la demande, brouillon vidé et marqué converti.
  // Ne lève jamais d'erreur (appelé en arrière-plan par /submit-funnel).
  async function convertDraft(draftId, requestRecordId, reference) {
    if (!DRAFT_ID_PATTERN.test(draftId || '') || !requestRecordId) return { converted: false };
    try {
      const draft = await findById(draftId);
      if (!draft || draft.fields.statut === STATUS.converted) return { converted: false };
      const photos = (draft.fields.photos || []).slice(0, MAX_PHOTOS);
      const now = clock();
      if (photos.length > 0) {
        try {
          // Airtable télécharge chaque fichier depuis son adresse : pas de nouvel envoi
          await base(REQUESTS_TABLE).update(requestRecordId, {
            photos: photos.map(p => ({ url: p.url, filename: p.filename || 'photo.jpg' })),
            nb_photos: photos.length,
            fichiers_a_effacer_le: addMonths(now, PHOTO_RETENTION_MONTHS).toISOString().slice(0, 10),
          });
        } catch (error) {
          logger.error(`Photos du brouillon non recopiées dans ${reference}:`, error.message);
          await alertAdmin('Photos non jointes à la demande', reference,
            `${photos.length} photo(s) du brouillon ${draftId} n'ont pas pu être recopiées (champs photos, nb_photos ou fichiers_a_effacer_le absents de la table des demandes ?) : ${error.message}`);
        }
      }
      await table().update(draftId, {
        statut: STATUS.converted,
        demande: [requestRecordId],
        reponses: '',
        email: '',
        mis_a_jour_le: new Date(now).toISOString(),
        expire_le: new Date(now + VALIDITY_DAYS * DAY_MS).toISOString(),
      }, { typecast: true });
      logger.log(`Brouillon ${draftId} converti en ${reference} (${photos.length} photo(s))`);
      return { converted: true, photos: photos.length };
    } catch (error) {
      logger.error(`Conversion du brouillon ${draftId} en échec:`, error.message);
      return { converted: false, error: error.message };
    }
  }

  // Tâche d'effacement (quotidienne, voir scripts/retention.js) :
  // brouillons expirés supprimés, photos des brouillons convertis retirées après un jour.
  async function runDraftCleanup({ dryRun = false } = {}) {
    const result = { deleted: 0, photosCleared: 0 };
    const expired = await table().select({ filterByFormula: 'IS_BEFORE({expire_le}, NOW())', fields: ['statut'] }).all();
    const ids = expired.map(r => r.id);
    for (let i = 0; i < ids.length; i += 10) {
      if (!dryRun) await table().destroy(ids.slice(i, i + 10));
    }
    result.deleted = ids.length;
    const converted = await table().select({
      filterByFormula: `AND({statut} = '${STATUS.converted}', {photos}, IS_BEFORE({mis_a_jour_le}, DATEADD(NOW(), -1, 'days')))`,
      fields: ['statut'],
    }).all();
    for (const record of converted) {
      if (!dryRun) await table().update(record.id, { photos: [] });
    }
    result.photosCleared = converted.length;
    return result;
  }

  // Photos d'une demande : retirées 6 mois après l'envoi (fichiers_a_effacer_le). La demande reste.
  async function purgeRequestPhotos({ dryRun = false } = {}) {
    const records = await base(REQUESTS_TABLE).select({
      filterByFormula: "AND({photos}, {fichiers_a_effacer_le}, IS_BEFORE({fichiers_a_effacer_le}, TODAY()))",
      fields: ['reference', 'nb_photos'],
    }).all();
    for (const record of records) {
      if (!dryRun) await base(REQUESTS_TABLE).update(record.id, { photos: [] });
    }
    return { cleared: records.length, references: records.map(r => r.fields.reference).filter(Boolean) };
  }

  const router = express.Router();
  // Large par adresse IP : derrière le relais du formulaire (Vercel), beaucoup de visiteurs
  // partagent la même. Les vraies limites sont par adresse email et par brouillon.
  router.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false }));

  // Créer ou mettre à jour le brouillon, puis envoyer le lien de reprise
  router.post('/', async (req, res) => {
    const body = req.body || {};
    // Champ piège : invisible pour une personne, rempli par les robots. Réponse muette.
    if (body.website) return res.json({ success: true, draftId: null });

    const email = cleanEmail(body.email);
    if (!email) return res.status(400).json({ success: false, code: 'invalid_email', error: 'Cette adresse email ne semble pas valide.' });
    const state = sanitizeState(body.state);
    if (!state) return res.status(400).json({ success: false, code: 'invalid_state', error: 'Réponses illisibles.' });
    const reponses = JSON.stringify(state);
    if (reponses.length > MAX_STATE_CHARS) return res.status(413).json({ success: false, code: 'too_large', error: 'Réponses trop volumineuses.' });
    const step = STEP_PATTERN.test(body.step || '') ? body.step : null;
    const stepNumber = Number.isInteger(body.stepNumber) && body.stepNumber > 0 && body.stepNumber <= 30 ? body.stepNumber : null;
    const stepTotal = Number.isInteger(body.stepTotal) && body.stepTotal >= (stepNumber || 1) && body.stepTotal <= 30 ? body.stepTotal : null;
    if (!step || !stepNumber) return res.status(400).json({ success: false, code: 'invalid_step', error: 'Étape inconnue.' });

    if (emailsLastHour.count(email) >= EMAILS_PER_HOUR || emailsLastDay.count(email) >= EMAILS_PER_DAY) {
      return res.status(429).json({ success: false, code: 'too_many', error: 'Plusieurs liens sont déjà partis vers cette adresse. Regardez votre boîte (et les courriers indésirables), ou réessayez plus tard.' });
    }

    const now = clock();
    const expiresAt = expiryFrom(now, true);
    const token = newToken();
    try {
      const existing = body.draftId ? await findById(body.draftId) : null;
      const reuse = isUsable(existing);
      // Même adresse : les liens déjà envoyés restent valables. Nouvelle adresse : eux seuls sont annulés.
      const previous = reuse && existing.fields.email === email
        ? String(existing.fields.jeton_hash || '').split(/\s+/).filter(Boolean)
        : [];
      const fields = {
        jeton_hash: [...previous, hashToken(token)].slice(-KEPT_TOKENS).join(' '),
        email,
        reponses,
        etape: step,
        etape_numero: stepNumber,
        trajet: routeOf(state),
        statut: STATUS.active,
        mis_a_jour_le: new Date(now).toISOString(),
        expire_le: expiresAt.toISOString(),
        appareil: body.device === 'mobile' ? 'mobile' : 'ordinateur',
      };
      let record;
      if (reuse) {
        record = await table().update(existing.id, fields, { typecast: true });
      } else {
        [record] = await table().create([{ fields: { ...fields, nb_envois: 0 } }], { typecast: true });
      }
      const draftId = record.id;

      emailsLastHour.add(email);
      emailsLastDay.add(email);
      try {
        await sendResumeEmail({ email, token, state, stepNumber, stepTotal: stepTotal || stepNumber, expiresAt });
      } catch (error) {
        logger.error(`Email de reprise non envoyé (brouillon ${draftId}):`, error.message);
        return res.status(502).json({ success: false, code: 'email', draftId, error: 'L\'email n\'a pas pu partir. Réessayez dans une minute.' });
      }
      await table().update(draftId, {
        nb_envois: Number(record.fields?.nb_envois || 0) + 1,
        dernier_envoi: new Date(now).toISOString(),
      }).catch(error => logger.warn('Compteur d\'envois non mis à jour:', error.message));
      logger.log(`Brouillon ${draftId} enregistré, lien envoyé (étape ${stepNumber})`);
      return res.json({ success: true, draftId, expiresAt: expiresAt.toISOString() });
    } catch (error) {
      return unavailable(res, error);
    }
  });

  // Ouverture du lien : réponses et étape, ou expiré / déjà envoyé
  router.get('/resolve', async (req, res) => {
    const token = String(req.query.t || '');
    if (!TOKEN_PATTERN.test(token)) return res.status(404).json({ success: false, status: 'unknown' });
    try {
      const draft = await findByToken(token);
      if (!draft || draft.fields.statut === STATUS.erased) return res.status(404).json({ success: false, status: 'unknown' });
      const f = draft.fields;
      if (f.statut === STATUS.converted) {
        let trackingUrl = null;
        const requestId = (f.demande || [])[0];
        if (requestId) {
          const request = await base(REQUESTS_TABLE).find(requestId).catch(() => null);
          const reference = request?.fields?.reference;
          const key = reference ? requestAccessKey(reference) : null;
          if (reference) trackingUrl = `/confirmation/${encodeURIComponent(reference)}${key ? `?k=${key}` : ''}`;
        }
        return res.json({ success: true, status: 'converted', submittedAt: f.mis_a_jour_le || null, trackingUrl });
      }
      if (isExpired(draft) || f.statut === STATUS.expired) {
        return res.status(410).json({ success: false, status: 'expired' });
      }
      const state = parseState(f.reponses);
      if (!state) return res.status(410).json({ success: false, status: 'expired' });
      return res.json({
        success: true,
        status: 'active',
        draftId: draft.id,
        email: f.email || '',
        state,
        step: f.etape || null,
        stepNumber: Number(f.etape_numero) || null,
        route: f.trajet || routeOf(state),
        dateLabel: dateLabel(state.movingDate),
        savedAt: f.mis_a_jour_le || null,
        expiresAt: f.expire_le || null,
        photos: (f.photos || []).map(publicPhoto),
      });
    } catch (error) {
      return unavailable(res, error);
    }
  });

  // « Effacer mes réponses maintenant » : la ligne est supprimée, photos comprises
  router.delete('/', async (req, res) => {
    const token = String(req.query.t || '');
    if (!TOKEN_PATTERN.test(token)) return res.status(404).json({ success: false, status: 'unknown' });
    try {
      const draft = await findByToken(token);
      if (!draft) return res.json({ success: true, already: true });
      if (draft.fields.statut === STATUS.converted) {
        return res.status(409).json({ success: false, status: 'converted', error: 'Cette demande est déjà envoyée. Pour la supprimer, écrivez-nous à hello@dodomove.fr.' });
      }
      await table().destroy(draft.id);
      logger.log(`Brouillon ${draft.id} effacé à la demande de la personne`);
      return res.json({ success: true });
    } catch (error) {
      return unavailable(res, error);
    }
  });

  // Une photo compressée par le navigateur (base64). draftId « new » : brouillon créé sans email.
  router.post('/:draftId/photos', async (req, res) => {
    const { draftId } = req.params;
    if (draftId !== 'new' && !DRAFT_ID_PATTERN.test(draftId)) return res.status(404).json({ success: false, code: 'unknown' });
    const body = req.body || {};
    const contentType = String(body.contentType || 'image/jpeg');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) {
      return res.status(415).json({ success: false, code: 'type', error: 'Format non pris en charge.' });
    }
    const base64 = String(body.image || '').replace(/^data:[^;]+;base64,/, '');
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length < 100 || bytes.length > MAX_PHOTO_BYTES) {
      return res.status(413).json({ success: false, code: 'size', error: 'Cette photo n\'a pas pu être ajoutée. Réessayez.' });
    }
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
    const isWebp = bytes.slice(8, 12).toString('ascii') === 'WEBP';
    if (!isJpeg && !isPng && !isWebp) {
      return res.status(415).json({ success: false, code: 'type', error: 'Format non pris en charge.' });
    }

    try {
      const now = clock();
      let draft = draftId === 'new' ? null : await findById(draftId);
      if (draftId !== 'new' && !isUsable(draft)) {
        return res.status(410).json({ success: false, code: 'gone', error: 'Ce brouillon n\'existe plus. Rechargez la page.' });
      }
      if (draft && photosLastHour.count(draft.id) >= PHOTOS_PER_DRAFT_PER_HOUR) {
        return res.status(429).json({ success: false, code: 'too_many', error: 'Trop de photos envoyées. Réessayez plus tard.' });
      }
      if (draft && (draft.fields.photos || []).length >= MAX_PHOTOS) {
        return res.status(409).json({ success: false, code: 'max_photos', error: `${MAX_PHOTOS} photos au plus.` });
      }
      if (!draft) {
        [draft] = await table().create([{ fields: {
          statut: STATUS.active,
          mis_a_jour_le: new Date(now).toISOString(),
          expire_le: expiryFrom(now, false).toISOString(),
          appareil: body.device === 'mobile' ? 'mobile' : 'ordinateur',
          nb_envois: 0,
        } }], { typecast: true });
      }
      const before = new Set((draft.fields.photos || []).map(p => p.id));
      const ext = isPng ? 'png' : isWebp ? 'webp' : 'jpg';
      const attachments = await upload(draft.id, 'photos', {
        base64: bytes.toString('base64'),
        contentType,
        filename: `photo-${new Date(now).toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString('hex')}.${ext}`,
      });
      photosLastHour.add(draft.id);
      const added = attachments.find(a => !before.has(a.id)) || attachments[attachments.length - 1];
      // Une activité prolonge le brouillon (7 jours sans email, 30 avec)
      await table().update(draft.id, {
        mis_a_jour_le: new Date(now).toISOString(),
        expire_le: expiryFrom(now, !!draft.fields.email).toISOString(),
      }).catch(error => logger.warn('Échéance du brouillon non prolongée:', error.message));
      return res.json({ success: true, draftId: draft.id, photo: added ? publicPhoto(added) : null, count: attachments.length });
    } catch (error) {
      if (error?.statusCode && error.statusCode < 500 && !isMissingTableError(error)) {
        logger.error('Photo refusée par Airtable:', error.message);
        return res.status(422).json({ success: false, code: 'upload', error: 'Cette photo n\'a pas pu être ajoutée. Réessayez.' });
      }
      return unavailable(res, error);
    }
  });

  router.delete('/:draftId/photos/:attachmentId', async (req, res) => {
    const { draftId, attachmentId } = req.params;
    if (!DRAFT_ID_PATTERN.test(draftId) || !ATTACHMENT_ID_PATTERN.test(attachmentId)) {
      return res.status(404).json({ success: false, code: 'unknown' });
    }
    try {
      const draft = await findById(draftId);
      if (!isUsable(draft)) return res.status(410).json({ success: false, code: 'gone' });
      const photos = draft.fields.photos || [];
      const remaining = photos.filter(p => p.id !== attachmentId);
      if (remaining.length !== photos.length) {
        await table().update(draftId, { photos: remaining.map(p => ({ id: p.id })) });
      }
      return res.json({ success: true, count: remaining.length });
    } catch (error) {
      return unavailable(res, error);
    }
  });

  return { router, convertDraft, runDraftCleanup, purgeRequestPhotos, findByToken };
}

module.exports = {
  createDrafts,
  createAirtableUploader,
  sanitizeState,
  hashToken,
  routeOf,
  dateLabel,
  isMissingTableError,
  DRAFTS_TABLE,
  MAX_PHOTOS,
  VALIDITY_DAYS,
};
