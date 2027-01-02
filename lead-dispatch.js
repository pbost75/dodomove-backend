// Circuit partenaires (lot 2) : choix des partenaires, envoi des demandes sans
// coordonnées, déblocage confirmé et facturable.
// Choix des partenaires : partner-routing.js (moteur) et dispatch-rules.js (règles réglables).
// Règles : convention de partenariat Kompasio du 29/10/2026 et
// kompasio/dodomove/site-web/PLAN-funnel-deblocage.md (décisions D1, D5, D6, D10, D13).

const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const emails = require('./lead-emails');
const rules = require('./dispatch-rules');
const routing = require('./partner-routing');
const { copyToTeam } = require('./partner-copies');
const { buildExport } = require('./request-export');

const REQUESTS_TABLE = 'tblic0CaPaaKZwouK';
const VEHICLES_TABLE = 'tblVffkJ0XQx5wB9L';
const PARTNERS_TABLE = process.env.AIRTABLE_PARTNERS_TABLE || 'Partenaires';
const DISPATCH_TABLE = process.env.AIRTABLE_DISPATCH_TABLE || 'Envois';

const CONVENTION_VERSION = 'convention-2026-10-29';
const FUNNEL_URL = process.env.FUNNEL_URL || 'https://devis.dodomove.fr';
const { expiryEnabled, linkDeadline, isLinkClosed } = require('./link-expiry');
const ALERT_EMAIL = require('./team-emails').alertEmails();
// Pause d'un partenaire en test : Pierre et Marin (adresses séparées par des virgules)
const TEAM_EMAILS = require('./team-emails').teamEmails();
const SENDER = 'Dodomove <hello@dodomove.fr>';
const emailList = value => String(value || '').split(',').map(e => e.trim()).filter(Boolean);
// Mode test : une demande faite avec une de ces adresses suit tout le circuit comme au lancement,
// mais les emails des partenaires arrivent à l'équipe et rien n'est compté ni facturé.
const TEST_CUSTOMERS = emailList(process.env.LEAD_TEST_CUSTOMERS).map(normalizeEmail);
const TEST_STATUSES = [...routing.ELIGIBLE_STATUSES, 'signe'];
const LAUNCH_DATE = '2027-01-04';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

// Tarifs HT, convention art. 3.2
const CATEGORIES = {
  small: { amount: 10, label: 'moins de 10 m³ ou colis' },
  vehicle: { amount: 15, label: 'véhicule seul' },
  medium: { amount: 20, label: 'de 10 à 25 m³' },
  large: { amount: 30, label: 'plus de 25 m³' },
};

// « Pierre+test2@gmail.com » → « pierre@gmail.com »
function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase().replace(/\+[^@]*(?=@)/, '');
}

function isTestRequest(fields, testCustomers = TEST_CUSTOMERS) {
  return testCustomers.includes(normalizeEmail(fields.contact_email));
}

function dispatchEnabled() {
  return process.env.LEAD_DISPATCH_ENABLED === 'true';
}

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Volume retenu : calculateur, sinon saisi, sinon estimé d'après le logement
function requestVolume(fields) {
  if (fields.usedCalculator) {
    const fromCalculator = toNumber(fields.calculatedVolumeFromCalculator);
    if (fromCalculator) return fromCalculator;
  }
  return toNumber(fields.userEstimatedVolume) || toNumber(fields.calculatedVolume);
}

// D1 : demande mixte = le tarif le plus élevé ; 10 et 25 m³ pile = 20 €
function priceCategory(fields) {
  const options = [];
  if (fields.has_vehicles) options.push('vehicle');
  if (fields.has_personal_belongings) {
    const volume = requestVolume(fields);
    if (volume === null) options.push('medium');
    else if (volume < 10) options.push('small');
    else if (volume <= 25) options.push('medium');
    else options.push('large');
  }
  if (options.length === 0) options.push('medium');
  return options.reduce((best, key) => (CATEGORIES[key].amount > CATEGORIES[best].amount ? key : best));
}

function requestServices(fields) {
  const services = [];
  if (fields.has_personal_belongings) services.push('Effets personnels');
  if (fields.has_vehicles) services.push('Véhicules');
  return services;
}

// Date du jour à Paris, « AAAA-MM-JJ » : comparée au champ actif_le des partenaires
function todayInParis(now = new Date()) {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
}

// Retire emails et numéros glissés dans un texte libre destiné au partenaire
function stripContactDetails(text) {
  return String(text || '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[masqué]')
    .replace(/(\+?\d[\d .-]{7,}\d)/g, '[masqué]')
    .slice(0, 2000);
}

function formatDate(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}

const HOUSING = { house: 'maison', apartment: 'appartement', office: 'bureau', other: 'autre' };
const VEHICLE_TYPES = { car: 'voiture', van: 'utilitaire', motorcycle: 'moto', scooter: 'scooter', quad: 'quad', boat: 'bateau', other: 'autre' };
// Gabarits proposés par le formulaire (audit de l'étape véhicule, 09/12/2026)
const SIZE_CLASSES = {
  city: 'citadine', compact: 'compacte', sedan: 'berline ou break', suv: 'SUV ou monospace',
  'van-small': 'petit utilitaire', 'van-medium': 'fourgon moyen', 'van-large': 'grand fourgon',
};

const ENERGY_LABELS = {
  thermal: 'essence ou diesel', hybrid: 'hybride', phev: 'hybride rechargeable', electric: 'électrique',
};

// Dimensions en cm : champs Airtable length/width/height, ou chaîne « L×l×h » du formulaire
function vehicleDimensions(v) {
  let dims = [v.length, v.width, v.height];
  if (dims.every(d => d === undefined || d === null) && typeof v.size === 'string') {
    dims = v.size.split(/[×x*]/).map(d => d.trim());
  }
  return dims.map(d => {
    const n = Number(String(d ?? '').replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? n : null;
  });
}

// « voiture Peugeot 308 SW, compacte, roule, 2019, valeur 12 000 €, env. 4,4 × 1,8 × 1,5 m »
// Aucune coordonnée : peut figurer dans l'aperçu envoyé avant déblocage.
function vehicleLine(v) {
  const parts = [[VEHICLE_TYPES[v.type] || v.type, v.brand, v.model].filter(Boolean).join(' ')];
  const sizeClass = SIZE_CLASSES[v.size_class || v.sizeClass];
  if (sizeClass) parts.push(sizeClass);
  // Airtable écrit « Oui » / « Non » (champ runs), le formulaire un booléen
  const runs = typeof v.runs === 'string' ? v.runs.toLowerCase() : v.runs;
  if (runs === true || runs === 'yes' || runs === 'oui') parts.push('roule');
  if (runs === false || runs === 'no' || runs === 'non') parts.push('ne roule pas');
  const year = Number(v.year);
  if (Number.isInteger(year) && year > 1900) parts.push(String(year));
  const value = Number(v.value);
  if (Number.isFinite(value) && value > 0) parts.push(`valeur ${value.toLocaleString('fr-FR')} €`);
  const dims = vehicleDimensions(v);
  if (dims.some(Boolean)) {
    const m = dims.map(d => (d ? (d / 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) : '?')).join(' × ');
    // Origine : dimensions_source (Airtable, écrit par vehicle-enrichment.js) ou dimensionsEstimated (formulaire)
    const source = v.dimensions_source
      || (v.dimensionsEstimated === true ? 'gabarit' : v.dimensionsEstimated === false ? 'saisies' : null);
    if (source === 'saisies') parts.push(`${m} m`);
    else if (source === 'estimées IA') parts.push(`env. ${m} m (estimation Dodomove d'après le modèle)`);
    else if (source === 'gabarit') parts.push(`env. ${m} m (estimation Dodomove)`);
    else parts.push(`env. ${m} m`);
  }
  // Poids à vide : jamais demandé au particulier, toujours une estimation (vehicle-enrichment.js)
  const weight = Number(v.weight);
  const registeredWeight = Number(v.cg_poids_vide);
  if (Number.isFinite(registeredWeight) && registeredWeight > 0) parts.push(`poids à vide ${Math.round(registeredWeight).toLocaleString('fr-FR')} kg (carte grise)`);
  else if (Number.isFinite(weight) && weight > 0) parts.push(`poids à vide estimé env. ${Math.round(weight).toLocaleString('fr-FR')} kg`);
  // Motorisation : réponse du formulaire (thermal, hybrid, phev, electric) ou champ Airtable energy
  // (écrit par vehicle-enrichment.js, la réponse de la personne y prime sur l'estimation IA)
  const energy = ENERGY_LABELS[v.energy] || v.energy;
  if (energy && energy !== 'autre/inconnu') parts.push(energy);
  return parts.filter(Boolean).join(', ');
}

function place(city, postalCode, country) {
  return [postalCode, city].filter(Boolean).join(' ') + (country ? ` (${country})` : '');
}

function handling(method, type, floor, elevator) {
  if (method === 'port') return 'au port';
  if (method === 'agency') return 'dépôt en agence par le client';
  const parts = ['à domicile'];
  if (type) parts.push(HOUSING[type] || type);
  if (type === 'apartment' || floor) parts.push(`étage ${floor || 0}${elevator ? ', ascenseur' : ', sans ascenseur'}`);
  return parts.join(', ');
}

// Résumé sans nom, adresse, email ni téléphone : ville et code postal seulement
function buildSummary(fields, vehicles) {
  const date = fields.moving_is_flexible
    ? `entre le ${formatDate(fields.moving_start_date)} et le ${formatDate(fields.moving_end_date)}`
    : formatDate(fields.moving_exact_date);
  const volume = fields.has_personal_belongings
    ? (requestVolume(fields) ? `${Number(requestVolume(fields)).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} m³${fields.usedCalculator ? ' (calculateur)' : ''}` : 'non précisé')
    : '';
  const vehicleText = (vehicles || []).map(vehicleLine).filter(Boolean).join(' ; ');
  return {
    departure: place(fields.departure_city, fields.departure_postal_code, fields.departure_country),
    arrival: place(fields.arrival_city, fields.arrival_postal_code, fields.arrival_country),
    routeShort: `${fields.departure_city || fields.departure_country || '?'} → ${fields.arrival_city || fields.arrival_country || '?'}`,
    date,
    pickup: handling(fields.pickup_method, fields.pickup_housing_type, fields.pickup_housing_floor, fields.pickup_housing_has_elevator),
    delivery: fields.delivery_method === 'port' ? 'au port ou au dépôt' : handling(fields.delivery_method, fields.delivery_housing_type, fields.delivery_housing_floor, fields.delivery_housing_has_elevator)
      + (fields.delivery_method === 'home' && fields.delivery_port_accepted ? ' ; retrait au port accepté si moins cher' : ''),
    reason: fields.shipping_reason === 'purchase'
      ? 'achat'
      : fields.shipping_reason === 'moving'
        ? `déménagement${fields.tax_exemption_eligible ? ', éligible à l\'exonération de taxes' : ''}`
        : '',
    volume,
    description: stripContactDetails(fields.itemDetails_description),
    vehicles: vehicleText || (fields.has_vehicles ? `${fields.vehicles_count_total || 1} véhicule(s)` : ''),
    // Pour l'objet de l'email au transporteur (« 25 m³ + 1 véhicule »)
    vehiclesCount: (vehicles || []).length || (fields.has_vehicles ? Number(fields.vehicles_count_total) || 1 : 0),
    // Étape photos (lot 2) : avant déblocage, seulement le nombre ; les fichiers après
    photos: photosLabel(fields),
  };
}

function photosCount(fields) {
  const attached = Array.isArray(fields.photos) ? fields.photos.length : 0;
  return attached || Math.max(0, Number(fields.nb_photos) || 0);
}

function photosLabel(fields) {
  const n = Array.isArray(fields.photos) ? fields.photos.length : 0;
  if (!n) return '';
  return n > 1 ? `${n} photos jointes` : '1 photo jointe';
}

// Photos de la demande, pour la page de déblocage une fois débloquée. Adresses Airtable :
// elles expirent d'elles-mêmes au bout de quelques heures, la page les redemande à chaque visite.
function requestPhotos(fields) {
  return (Array.isArray(fields.photos) ? fields.photos : []).map(a => ({
    url: a.url,
    thumb: a.thumbnails?.large?.url || a.url,
    filename: a.filename || '',
  }));
}

// Demandes offertes restantes : calculées depuis la table Envois (débloquées et offertes), pour
// qu'un doublon signalé (statut « Signalé ») rende sa demande offerte sans retouche à la main
function offerFor(partner, categoryKey, stats) {
  const freeRemaining = routing.freeRemaining(routing.partnerCapabilities(partner, rules), stats);
  const category = CATEGORIES[categoryKey];
  return {
    free: freeRemaining > 0,
    freeRemaining,
    amount: category.amount,
    categoryKey,
    categoryLabel: category.label,
  };
}

function expiresLabel(date) {
  return date.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + ' (heure de Paris)';
}

// Carte grise (lot 3) : seulement pour un transporteur qui a débloqué la demande
function requestRegistration(fields) {
  return (Array.isArray(fields.carte_grise) ? fields.carte_grise : []).map(a => ({
    url: a.url,
    thumb: a.thumbnails?.large?.url || a.url,
    filename: a.filename || '',
  }));
}

// « Peugeot 308 » : le véhicule à citer dans l'email n° 4 tant qu'il manque la carte grise
function vehicleForDossier(fields, vehicles) {
  if (!fields.has_vehicles || (Array.isArray(fields.carte_grise) && fields.carte_grise.length)) return '';
  const v = (vehicles || [])[0];
  if (!v) return 'véhicule';
  return [v.brand, v.model].filter(Boolean).join(' ') || 'véhicule';
}

// Compteurs à partir des lignes Envois ; `test` choisit les envois de test ou les vrais, jamais les deux
function computeStats(rows, { test = false, now = Date.now() } = {}) {
  const since = now - rules.rotationWindowDays * 86400 * 1000;
  const stats = { freeUsed: {}, recentSends: {}, lastAlternation: {} };
  const lastDate = {};
  rows.filter(f => Boolean(f.test) === test).forEach(f => {
    const [key, code] = String(f.alternance || '').split('=');
    if (code && String(f.envoye_le || '') >= (lastDate[key] || '')) {
      lastDate[key] = String(f.envoye_le || '');
      stats.lastAlternation[key] = code;
    }
    (f.partenaire || []).forEach(id => {
      if (f.statut === 'Débloqué' && f.offerte) stats.freeUsed[id] = (stats.freeUsed[id] || 0) + 1;
      if (f.envoye_le && new Date(f.envoye_le).getTime() >= since) stats.recentSends[id] = (stats.recentSends[id] || 0) + 1;
    });
  });
  return stats;
}

function createLeadDispatch({ base, resend, requestAccessKey = () => null }) {
  // Lien vers la page de suivi, avec la clé qui affiche les coordonnées du particulier
  function requestUrl(reference) {
    const key = requestAccessKey(reference);
    return `${FUNNEL_URL}/confirmation/${encodeURIComponent(reference)}${key ? `?k=${key}` : ''}`;
  }

  // Emails au particulier : jamais bloquants pour le reste du circuit
  async function emailCustomer(fields, template) {
    if (!fields.contact_email) return;
    try {
      await sendEmail(fields.contact_email, template, { reply_to: ALERT_EMAIL });
    } catch (error) {
      console.error(`Email au particulier non envoyé (${fields.reference}):`, error.message);
    }
  }

  async function sendEmail(to, { subject, html }, extra = {}) {
    const { error } = await resend.emails.send({ from: SENDER, to, subject, html, ...extra });
    if (error) throw new Error(`Resend: ${error.message || JSON.stringify(error)}`);
  }

  // Email à un partenaire, puis copie à l'équipe (partner-copies.js). `build(url)` rend l'email.
  // En test, l'email part à l'équipe seule, avec un vrai lien pour essayer le déblocage.
  async function sendPartnerEmail(partner, build, unlockUrl, { test = false } = {}) {
    const name = partner.fields.nom || 'partenaire';
    if (test) {
      const mail = build(unlockUrl);
      return sendEmail(TEAM_EMAILS, { ...mail, subject: `[Test, pour ${name}] ${mail.subject}` }, { reply_to: ALERT_EMAIL });
    }
    const mail = build(unlockUrl);
    await sendEmail(partner.fields.email, mail, { reply_to: ALERT_EMAIL });
    await copyToTeam(resend, { partnerName: name, mail });
  }

  async function alertTeam({ title, reference, details }) {
    const results = await Promise.allSettled(TEAM_EMAILS.map(to => sendEmail(to, emails.adminAlertEmail({ title, reference, details }))));
    results.forEach(r => r.status === 'rejected' && console.error('Alerte équipe non envoyée:', r.reason?.message));
  }

  async function alertAdmin(title, reference, details) {
    try {
      await sendEmail(ALERT_EMAIL, emails.adminAlertEmail({ title, reference, details }));
    } catch (error) {
      console.error('Alerte interne non envoyée:', error.message);
    }
  }

  async function loadVehicles(reference) {
    if (!/^DM-\d{6}-\d{3}$/.test(reference || '')) return [];
    const records = await base(VEHICLES_TABLE).select({ filterByFormula: `{reference} = '${reference}'` }).all();
    return records.map(r => r.fields);
  }

  // Compteurs du moteur de choix : demandes offertes déjà débloquées (depuis toujours) et
  // envois récents (rotation), par identifiant de partenaire ; dernier servi des paires en alternance.
  // Les envois de test et les vrais ne se mélangent jamais.
  async function partnerStats({ test = false } = {}) {
    const records = await base(DISPATCH_TABLE).select({
      filterByFormula: `OR(AND({statut} = 'Débloqué', {offerte}), {alternance}, IS_AFTER({envoye_le}, DATEADD(TODAY(), -${rules.rotationWindowDays}, 'days')))`,
      fields: ['partenaire', 'statut', 'offerte', 'envoye_le', 'test', 'alternance'],
    }).all();
    return computeStats(records.map(r => r.fields), { test });
  }

  // Trace du choix dans la demande ; un échec d'écriture n'empêche pas l'envoi
  async function saveExplanation(recordId, text) {
    try {
      await base(REQUESTS_TABLE).update(recordId, { envoi_explication: text });
    } catch (error) {
      console.error('Trace du choix des partenaires non enregistrée:', error.message);
    }
  }

  // Appelé après l'enregistrement d'une demande. Ne lève jamais d'erreur.
  async function dispatchRequest(recordId, fields, vehicles) {
    const reference = fields.reference;
    const test = isTestRequest(fields);
    if (!test && !dispatchEnabled()) {
      console.log(`Envoi aux partenaires désactivé (LEAD_DISPATCH_ENABLED), demande ${reference} gardée dans Airtable`);
      return { sent: 0, disabled: true };
    }
    try {
      const [partners, stats] = await Promise.all([base(PARTNERS_TABLE).select().all(), partnerStats({ test })]);
      const selection = routing.selectPartners({
        fields, volume: requestVolume(fields), partners, stats, rules,
        // En test, on se place au jour du lancement, avec les partenaires signés pas encore ouverts
        ...(test ? { today: [todayInParis(), LAUNCH_DATE].sort().pop(), statuses: TEST_STATUSES } : { today: todayInParis() }),
      });
      const explanation = (test ? 'TEST : emails partenaires envoyés à l\'équipe.\n' : '') + routing.explain(selection, stats);
      console.log(`Choix des partenaires pour ${reference}\n${explanation}`);
      await saveExplanation(recordId, explanation);
      const recordsById = new Map(partners.map(p => [p.id, p]));
      const chosen = selection.chosen.map(c => recordsById.get(c.id));

      if (chosen.length === 0) {
        await base(REQUESTS_TABLE).update(recordId, { status: 'Sans partenaire' }, { typecast: true });
        const summary = buildSummary(fields, vehicles);
        await alertAdmin('Aucun partenaire disponible', reference,
          `Trajet ${summary.routeShort}, prestations : ${requestServices(fields).join(', ') || 'non précisées'}. La demande n'a été envoyée à personne. Le particulier en a été prévenu par email.\n\n${explanation}`);
        await emailCustomer(fields, emails.noCarrierEmail({ firstName: fields.contact_first_name || '', summary, reference }));
        return { sent: 0 };
      }

      const summary = buildSummary(fields, vehicles);
      const categoryKey = priceCategory(fields);
      const now = new Date();
      const expiresAt = linkDeadline(now);
      let sent = 0;

      for (const partner of chosen) {
        const token = crypto.randomBytes(24).toString('base64url');
        const offer = offerFor(partner, categoryKey, stats);
        const partnerCode = routing.partnerCapabilities(partner, rules).code;
        const alternation = selection.alternations.find(a => a.code === partnerCode);
        const unlockUrl = `${FUNNEL_URL}/debloquer/${token}`;
        const [row] = await base(DISPATCH_TABLE).create([{ fields: {
          reference,
          demande_id: recordId,
          partenaire: [partner.id],
          email_partenaire: test ? TEAM_EMAILS[0] : partner.fields.email,
          lien: token,
          statut: 'Envoyé',
          envoye_le: now.toISOString(),
          expire_le: expiresAt.toISOString(),
          categorie: CATEGORIES[categoryKey].label,
          montant_ht: CATEGORIES[categoryKey].amount,
          destinataires: chosen.length,
          ...(test ? { test: true } : {}),
          ...(alternation ? { alternance: `${alternation.key}=${alternation.code}` } : {}),
        } }], { typecast: true });
        try {
          await sendPartnerEmail(partner, url => emails.newRequestEmail({
            contactFirstName: partner.fields.prenom_contact || '',
            summary,
            offer,
            recipientsCount: chosen.length,
            unlockUrl: url,
            expiresLabel: expiryEnabled() ? expiresLabel(expiresAt) : '',
          }), unlockUrl, { test });
          sent++;
        } catch (error) {
          await base(DISPATCH_TABLE).update(row.id, { statut: 'Échec d\'envoi' }, { typecast: true });
          await alertAdmin('Email partenaire non envoyé', reference, `${partner.fields.nom} : ${error.message}`);
        }
      }

      await base(REQUESTS_TABLE).update(recordId, { status: 'Transmitted' }, { typecast: true });
      if (sent > 0) {
        await emailCustomer(fields, emails.requestSentEmail({
          firstName: fields.contact_first_name || '', summary, reference, carriersCount: sent, requestUrl: requestUrl(reference),
          vehicleName: vehicleForDossier(fields, vehicles), photosCount: photosCount(fields),
        }));
      }
      return { sent };
    } catch (error) {
      console.error(`Envoi aux partenaires en échec pour ${reference}:`, error.message);
      await alertAdmin('Envoi aux partenaires en échec', reference, error.message);
      return { sent: 0, error: error.message };
    }
  }

  async function findDispatch(token) {
    if (!TOKEN_PATTERN.test(token || '')) return null;
    const [row] = await base(DISPATCH_TABLE).select({ filterByFormula: `{lien} = '${token}'`, maxRecords: 1 }).firstPage();
    return row || null;
  }

  function fullContact(fields) {
    const street = (number, streetName, postalCode, city) =>
      [[number, streetName].filter(Boolean).join(' '), [postalCode, city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return {
      name: [fields.contact_first_name, fields.contact_last_name].filter(Boolean).join(' '),
      firstName: fields.contact_first_name || '',
      phone: fields.contact_phone || '',
      email: fields.contact_email || '',
      departureStreet: street(fields.departure_number, fields.departure_street, fields.departure_postal_code, fields.departure_city),
      arrivalStreet: fields.arrival_unknown_exact_address
        ? `${place(fields.arrival_city, fields.arrival_postal_code, fields.arrival_country)}, adresse exacte pas encore connue`
        : street(fields.arrival_number, fields.arrival_street, fields.arrival_postal_code, fields.arrival_city),
      comment: fields.attached_note || '',
    };
  }

  // Ce que voit la page /debloquer : résumé seul, ou tout si déjà débloqué
  async function viewFor(dispatch) {
    const d = dispatch.fields;
    const [request, partner] = await Promise.all([
      base(REQUESTS_TABLE).find(d.demande_id),
      base(PARTNERS_TABLE).find((d.partenaire || [])[0]),
    ]);
    const [vehicles, stats] = await Promise.all([loadVehicles(d.reference), partnerStats({ test: Boolean(d.test) })]);
    const unlocked = d.statut === 'Débloqué';
    const remaining = routing.freeRemaining(routing.partnerCapabilities(partner, rules), stats);
    const offer = unlocked
      ? { free: !!d.offerte, freeRemaining: remaining, amount: d.montant_ht, categoryLabel: d.categorie }
      : offerFor(partner, priceCategory(request.fields), stats);
    return {
      reference: d.reference,
      partnerName: partner.fields.nom || '',
      contactFirstName: partner.fields.prenom_contact || '',
      summary: buildSummary(request.fields, vehicles),
      offer: { free: offer.free, freeRemaining: offer.freeRemaining, amount: offer.amount, categoryLabel: offer.categoryLabel },
      recipientsCount: d.destinataires || 1,
      unlocked,
      unlockedAt: d.debloque_le || null,
      expired: !unlocked && isLinkClosed({
        expiresAt: d.expire_le,
        departure: request.fields.moving_is_flexible
          ? (request.fields.moving_end_date || request.fields.moving_start_date)
          : request.fields.moving_exact_date,
      }),
      expiresAt: expiryEnabled() ? (d.expire_le || null) : null,
      contact: unlocked ? fullContact(request.fields) : null,
      photosCount: photosCount(request.fields),
      photos: unlocked ? requestPhotos(request.fields) : [],
      registration: unlocked ? requestRegistration(request.fields) : [],
      registrationStatus: unlocked ? (request.fields.carte_grise_statut || null) : null,
      request,
      partner,
      vehicles,
    };
  }

  function publicView(view) {
    const { request, partner, vehicles, ...rest } = view;
    return rest;
  }

  const router = express.Router();
  router.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false }));

  router.get('/:token', async (req, res) => {
    try {
      const dispatch = await findDispatch(req.params.token);
      if (!dispatch) return res.status(404).json({ error: 'Lien inconnu' });
      // Ouvrir le lien ne débloque rien (les messageries ouvrent les liens toutes seules)
      res.json(publicView(await viewFor(dispatch)));
    } catch (error) {
      console.error('Lecture d\'un lien de déblocage en échec:', error.message);
      res.status(500).json({ error: 'Erreur serveur' });
    }
  });

  // Dossier complet (fiche PDF, tableau, photos), seulement une fois la demande débloquée
  router.get('/:token/dossier', async (req, res) => {
    try {
      const dispatch = await findDispatch(req.params.token);
      if (!dispatch) return res.status(404).json({ error: 'Lien inconnu' });
      const view = await viewFor(dispatch);
      if (!view.unlocked) return res.status(403).json({ error: 'Demande non débloquée' });
      const zip = await buildExport(view);
      res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="Dodomove-${view.reference}.zip"`, 'Cache-Control': 'no-store' });
      res.send(zip);
    } catch (error) {
      console.error('Dossier à télécharger en échec:', error.message);
      res.status(500).json({ error: 'Erreur serveur' });
    }
  });

  // Deux confirmations simultanées sur le même lien : une seule passe
  const confirming = new Set();

  router.post('/:token/confirm', async (req, res) => {
    const { token } = req.params;
    if (confirming.has(token)) return res.status(429).json({ error: 'Confirmation déjà en cours' });
    confirming.add(token);
    try {
      const dispatch = await findDispatch(req.params.token);
      if (!dispatch) return res.status(404).json({ error: 'Lien inconnu' });
      const view = await viewFor(dispatch);

      // Second clic : on réaffiche, sans nouvelle facturation
      if (view.unlocked) return res.json(publicView(view));
      if (view.expired) return res.status(410).json({ error: 'Lien expiré', ...publicView(view) });
      if (dispatch.fields.statut !== 'Envoyé') return res.status(409).json({ error: 'Demande indisponible' });

      // Le montant affiché doit être celui qu'on facture
      const shown = req.body || {};
      if (Boolean(shown.free) !== view.offer.free || (!view.offer.free && Number(shown.amount) !== view.offer.amount)) {
        return res.status(409).json({ error: 'Le montant a changé, rechargez la page', ...publicView(view) });
      }

      const now = new Date();
      const proof = {
        confirme_le: now.toISOString(),
        ip: req.ip,
        navigateur: String(req.get('user-agent') || '').slice(0, 300),
        montant_affiche: view.offer.free ? 0 : view.offer.amount,
        offerte: view.offer.free,
        texte_affiche: String(shown.text || '').slice(0, 2000),
        convention: CONVENTION_VERSION,
      };
      await base(DISPATCH_TABLE).update(dispatch.id, {
        statut: 'Débloqué',
        debloque_le: now.toISOString(),
        offerte: view.offer.free,
        montant_ht: view.offer.free ? 0 : view.offer.amount,
        preuve: JSON.stringify(proof, null, 2),
      }, { typecast: true });
      // Partenaire en test : en pause quand il a débloqué toutes ses demandes offertes, puis bilan
      const test = Boolean(dispatch.fields.test);
      if (view.offer.free && view.offer.freeRemaining - 1 <= 0 && !test
        && routing.partnerCapabilities(view.partner, rules).status === 'en test') {
        try {
          await base(PARTNERS_TABLE).update(view.partner.id, { statut: 'en pause' }, { typecast: true });
          const title = `${view.partnerName} en pause : fin de la phase de test`;
          const details = `${view.partnerName} vient de débloquer sa dernière demande offerte (${view.reference}). Il ne reçoit plus rien jusqu'au bilan. Pour reprendre, repasser son statut à « prêt » (payant) ou « en test » dans la table Partenaires.`;
          await alertTeam({ title, reference: view.reference, details });
        } catch (error) {
          console.error(`Mise en pause de ${view.partnerName} en échec:`, error.message);
          await alertAdmin('Mise en pause d\'un partenaire en test en échec', view.reference, `${view.partnerName} : ${error.message}`);
        }
      }

      // Partenaire normal : on prévient l'équipe, sans rien couper (décision du 08/12). Les suivantes sont payantes.
      if (view.offer.free && view.offer.freeRemaining - 1 <= 0 && !test
        && routing.partnerCapabilities(view.partner, rules).status !== 'en test') {
        await alertTeam({
          title: `${view.partnerName} a utilisé ses demandes offertes`,
          reference: view.reference,
          details: `${view.partnerName} vient de débloquer sa dernière demande offerte. Il continue de recevoir des demandes, désormais payantes. C'est le bon moment pour prendre de ses nouvelles.`,
        });
      }

      // Le particulier reçoit « un autre transporteur » à partir du deuxième déblocage
      const unlockedCount = await base(DISPATCH_TABLE).select({
        filterByFormula: `AND({demande_id} = '${dispatch.fields.demande_id}', {statut} = 'Débloqué')`,
      }).all().then(rows => rows.length, () => 1);

      const contact = fullContact(view.request.fields);
      const unlockUrl = `${FUNNEL_URL}/debloquer/${req.params.token}`;
      const offer = { ...view.offer, freeRemaining: view.offer.free ? view.offer.freeRemaining - 1 : view.offer.freeRemaining };
      await Promise.allSettled([
        sendPartnerEmail(view.partner, url => emails.unlockedEmail({
          contactFirstName: view.contactFirstName, summary: view.summary, contact, offer, reference: view.reference, unlockUrl: url,
        }), unlockUrl, { test }),
        contact.email && sendEmail(contact.email, emails.customerNotifiedEmail({
          firstName: contact.firstName, summary: view.summary, requestUrl: requestUrl(view.reference),
          another: unlockedCount > 1, needsRegistration: Boolean(vehicleForDossier(view.request.fields, view.vehicles)),
        }), { reply_to: ALERT_EMAIL }),
      ]).then(results => results.forEach(r => r.status === 'rejected' && console.error('Email après déblocage:', r.reason?.message)));

      // Photos et carte grise comprises : la page n'a pas à être rechargée pour les voir
      res.json(publicView({
        ...view, unlocked: true, unlockedAt: now.toISOString(), offer, contact,
        photos: requestPhotos(view.request.fields),
        registration: requestRegistration(view.request.fields),
        registrationStatus: view.request.fields.carte_grise_statut || null,
      }));
    } catch (error) {
      console.error('Déblocage en échec:', error.message);
      res.status(500).json({ error: 'Erreur serveur' });
    } finally {
      confirming.delete(token);
    }
  });

  return { dispatchRequest, router, alertAdmin, loadVehicles };
}

module.exports = {
  createLeadDispatch,
  computeStats,
  isTestRequest,
  priceCategory,
  requestVolume,
  buildSummary,
  vehicleLine,
  todayInParis,
  requestPhotos,
  requestRegistration,
  vehicleForDossier,
  stripContactDetails,
};
