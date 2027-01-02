// Le particulier modifie sa demande depuis sa page de suivi (note de cadrage
// kompasio/dodomove/site-web/espace-client/SPEC-modifier.md, 10/12/2026).
//
// - PATCH /api/requests/:reference?k=… avec { section, values } : une section à la fois.
// - Accès : la clé k de la page de suivi, rien d'autre. Demande confirmée (statut différent de
//   « À confirmer ») et date de départ (date exacte ou fin de période) pas encore passée.
// - Liste blanche stricte par section : tout champ inconnu est refusé. Le pays de départ ou
//   d'arrivée, le mode d'enlèvement ou de livraison, l'ajout ou le retrait d'un véhicule, l'email
//   et le nom ne se modifient pas ici (ils passent par « Écrivez-nous »).
// - Chaque modification est ajoutée, horodatée, au champ texte `modifications` de la demande
//   (s'il manque, l'enregistrement se fait quand même).
// - Les transporteurs qui ont DÉBLOQUÉ la demande reçoivent un seul email par tranche de
//   15 minutes avec ce qui a changé (ancien → nouveau). Les autres voient l'aperçu à jour,
//   recalculé à chaque ouverture (lead-dispatch.js, buildSummary), sans email.
//
// Limite connue : le lot en attente vit en mémoire. Un redémarrage du serveur pendant les
// 15 minutes perd l'email aux transporteurs (la modification, elle, est bien enregistrée et
// visible sur leur page). Acceptable au lancement ; à déplacer dans Airtable si besoin.

const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const emails = require('./lead-emails');
const { copyToTeam } = require('./partner-copies');
const { requestVolume } = require('./lead-dispatch');

const REQUESTS_TABLE = 'tblic0CaPaaKZwouK';
const VEHICLES_TABLE = 'tblVffkJ0XQx5wB9L';
const DISPATCH_TABLE = process.env.AIRTABLE_DISPATCH_TABLE || 'Envois';
const PARTNERS_TABLE = process.env.AIRTABLE_PARTNERS_TABLE || 'Partenaires';
const FUNNEL_URL = process.env.FUNNEL_URL || 'https://devis.dodomove.fr';
const SENDER = 'Dodomove <hello@dodomove.fr>';
const REPLY_TO = require('./team-emails').alertEmails();

const REFERENCE_PATTERN = /^DM-\d{6}-\d{3}$/;
const RECORD_ID_PATTERN = /^rec[A-Za-z0-9]{14}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PENDING_STATUS = 'À confirmer';
const UNLOCKED = 'Débloqué';
const NOTIFY_DELAY_MS = 15 * 60 * 1000;
const HOUSING_TYPES = ['house', 'apartment', 'office', 'other'];
const HOUSING_LABELS = { house: 'maison', apartment: 'appartement', office: 'bureau', other: 'autre' };
const LOG_FIELD = 'modifications';
const LOG_MAX_CHARS = 20000;

// Préfixe du code postal attendu par pays (valeurs du champ Airtable departure_country / arrival_country)
const POSTAL_PREFIX = {
  'Réunion': '974', 'Martinique': '972', 'Guadeloupe': '971', 'Guyane': '973', 'Mayotte': '976',
  'Nouvelle-Calédonie': '988', 'Polynésie Française': '987',
};

class EditError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// ---------- Lecture lisible (en français) de ce que voit le transporteur ----------

function formatDay(iso) {
  if (!iso) return '';
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(/^1 /, '1er ');
}

function dateText(f) {
  if (f.moving_is_flexible) {
    if (!f.moving_start_date && !f.moving_end_date) return 'non précisée';
    return `entre le ${formatDay(f.moving_start_date)} et le ${formatDay(f.moving_end_date)}`;
  }
  return f.moving_exact_date ? `le ${formatDay(f.moving_exact_date)}` : 'non précisée';
}

function placeText(postalCode, city) {
  return [postalCode, city].filter(Boolean).join(' ') || 'non précisé';
}

function streetText(number, street) {
  return [number, street].filter(Boolean).join(' ') || 'non précisée';
}

function housingText(type, floor, elevator) {
  if (!type) return 'non précisé';
  const parts = [HOUSING_LABELS[type] || type];
  if (type === 'apartment' || Number(floor) > 0) {
    const n = Number(floor) || 0;
    parts.push(n === 0 ? 'rez-de-chaussée' : `${n}${n === 1 ? 'er' : 'e'} étage`);
    if (n > 0) parts.push(elevator ? 'avec ascenseur' : 'sans ascenseur');
  }
  return parts.join(', ');
}

function volumeText(f) {
  const v = requestVolume(f);
  return v ? `${Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} m³` : 'non précisé';
}

function vehicleText(v) {
  const parts = [[v.brand, v.model].filter(Boolean).join(' ') || 'véhicule'];
  const year = Number(v.year);
  if (Number.isInteger(year) && year > 1900) parts.push(String(year));
  if (v.runs === 'Oui') parts.push('roule');
  if (v.runs === 'Non') parts.push('ne roule pas');
  return parts.join(', ');
}

const orNone = (value, none = 'aucun') => (String(value ?? '').trim() ? String(value).trim() : none);

// Ce qui se compare avant / après, section par section (une ligne de l'email par entrée)
const VIEWS = {
  date: [{ key: 'date', label: 'Date de départ', text: dateText }],
  addresses: [
    { key: 'departure_place', label: 'Ville de départ', text: f => placeText(f.departure_postal_code, f.departure_city) },
    { key: 'departure_street', label: 'Adresse de départ', text: f => streetText(f.departure_number, f.departure_street) },
    { key: 'arrival_place', label: 'Ville d’arrivée', text: f => placeText(f.arrival_postal_code, f.arrival_city) },
    { key: 'arrival_street', label: 'Adresse d’arrivée', text: f => (f.arrival_unknown_exact_address && !f.arrival_street ? 'pas encore connue' : streetText(f.arrival_number, f.arrival_street)) },
  ],
  housing: [
    { key: 'departure_housing', label: 'Logement au départ', text: f => housingText(f.pickup_housing_type, f.pickup_housing_floor, f.pickup_housing_has_elevator) },
    { key: 'arrival_housing', label: 'Logement à l’arrivée', text: f => housingText(f.delivery_housing_type, f.delivery_housing_floor, f.delivery_housing_has_elevator) },
  ],
  belongings: [
    { key: 'volume', label: 'Volume', text: volumeText },
    { key: 'description', label: 'Description', text: f => orNone(f.itemDetails_description, 'aucune') },
  ],
  contact: [
    { key: 'phone', label: 'Téléphone', text: f => orNone(f.contact_phone) },
    { key: 'comment', label: 'Message', text: f => orNone(f.attached_note) },
  ],
};

function diff(views, before, after) {
  return views
    .map(v => ({ key: v.key, label: v.label, before: v.text(before), after: v.text(after) }))
    .filter(c => c.before !== c.after);
}

// ---------- Validation des valeurs ----------

function todayIso(now) {
  return new Date(now).toISOString().slice(0, 10);
}

// Dernier jour où la demande se modifie : la date exacte, ou la fin de la période
function lastDay(f) {
  const d = f.moving_is_flexible ? (f.moving_end_date || f.moving_start_date) : f.moving_exact_date;
  return d ? String(d).slice(0, 10) : null;
}

function isEditable(fields, now) {
  if (!fields || fields.status === PENDING_STATUS) return false;
  const last = lastDay(fields);
  return !last || last >= todayIso(now);
}

function rejectUnknown(values, allowed) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new EditError('values', 'Aucune valeur reçue.');
  const keys = Object.keys(values);
  if (keys.some(k => /country/i.test(k))) {
    throw new EditError('country', 'Le pays de départ ou d’arrivée ne se modifie pas. Écrivez-nous.');
  }
  const unknown = keys.filter(k => !allowed.includes(k));
  if (unknown.length) throw new EditError('field', `Champ non modifiable : ${unknown.join(', ')}.`);
  if (!keys.length) throw new EditError('values', 'Aucune valeur reçue.');
}

function text(value, { max, required = false, label }) {
  if (value === null || value === undefined) value = '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new EditError('invalid', `${label} : valeur invalide.`);
  const out = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (required && !out) throw new EditError('invalid', `${label} : à remplir.`);
  if (out.length > max) throw new EditError('invalid', `${label} : ${max} caractères au plus.`);
  return out;
}

function bool(value, label) {
  if (typeof value !== 'boolean') throw new EditError('invalid', `${label} : valeur invalide.`);
  return value;
}

function isoDate(value, label, now) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value) || Number.isNaN(new Date(`${value}T12:00:00Z`).getTime())) {
    throw new EditError('invalid', `${label} : date invalide.`);
  }
  if (value < todayIso(now)) throw new EditError('past_date', `${label} : cette date est déjà passée.`);
  const limit = new Date(now);
  limit.setUTCFullYear(limit.getUTCFullYear() + 3);
  if (value > todayIso(limit)) throw new EditError('invalid', `${label} : date trop lointaine.`);
  return value;
}

function postalCode(value, country, label) {
  const code = text(value, { max: 10, label });
  if (!code) return '';
  if (!/^\d{5}$/.test(code)) throw new EditError('invalid', `${label} : 5 chiffres.`);
  const prefix = POSTAL_PREFIX[country];
  if (prefix && !code.startsWith(prefix)) throw new EditError('invalid', `${label} : un code postal de ${country} commence par ${prefix}.`);
  if (country === 'France' && /^9[78]/.test(code)) throw new EditError('invalid', `${label} : ce code postal n’est pas en France métropolitaine. Pour changer de pays, écrivez-nous.`);
  return code;
}

function phone(value) {
  const out = text(value, { max: 25, required: true, label: 'Téléphone' });
  if (!/^[+\d][\d\s().-]*$/.test(out) || out.replace(/\D/g, '').length < 6) {
    throw new EditError('invalid', 'Téléphone : numéro invalide.');
  }
  return out;
}

function integer(value, { min, max, label }) {
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  if (!Number.isInteger(n) || n < min || n > max) throw new EditError('invalid', `${label} : nombre entre ${min} et ${max}.`);
  return n;
}

function volume(value) {
  const n = typeof value === 'string' ? Number(value.replace(',', '.').trim()) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 500) {
    throw new EditError('invalid', 'Volume : un nombre de m³ entre 0,1 et 500.');
  }
  return Math.round(n * 10) / 10;
}

// Champs Airtable à écrire pour une section, d'après les valeurs reçues (liste blanche stricte)
function parseSection(section, values, fields, now) {
  const set = {};
  const has = k => Object.prototype.hasOwnProperty.call(values, k);
  switch (section) {
    case 'date': {
      rejectUnknown(values, ['flexible', 'exactDate', 'startDate', 'endDate']);
      if (bool(values.flexible, 'Type de date')) {
        const start = isoDate(values.startDate, 'Début de période', now);
        const end = isoDate(values.endDate, 'Fin de période', now);
        if (end < start) throw new EditError('invalid', 'La fin de la période doit suivre son début.');
        Object.assign(set, { moving_is_flexible: true, moving_start_date: start, moving_end_date: end, moving_exact_date: null });
      } else {
        const day = isoDate(values.exactDate, 'Date de départ', now);
        Object.assign(set, { moving_is_flexible: false, moving_exact_date: day, moving_start_date: null, moving_end_date: null });
      }
      return set;
    }
    case 'addresses': {
      rejectUnknown(values, ['departureCity', 'departurePostalCode', 'departureStreet', 'departureNumber',
        'arrivalCity', 'arrivalPostalCode', 'arrivalStreet', 'arrivalNumber']);
      if (has('departureCity')) set.departure_city = text(values.departureCity, { max: 80, required: true, label: 'Ville de départ' });
      if (has('departurePostalCode')) set.departure_postal_code = postalCode(values.departurePostalCode, fields.departure_country, 'Code postal de départ');
      if (has('departureStreet')) set.departure_street = text(values.departureStreet, { max: 120, label: 'Rue de départ' });
      if (has('departureNumber')) set.departure_number = text(values.departureNumber, { max: 10, label: 'Numéro de départ' });
      if (has('arrivalCity')) set.arrival_city = text(values.arrivalCity, { max: 80, label: 'Ville d’arrivée' });
      if (has('arrivalPostalCode')) set.arrival_postal_code = postalCode(values.arrivalPostalCode, fields.arrival_country, 'Code postal d’arrivée');
      if (has('arrivalStreet')) {
        set.arrival_street = text(values.arrivalStreet, { max: 120, label: 'Rue d’arrivée' });
        if (set.arrival_street) set.arrival_unknown_exact_address = false;
      }
      if (has('arrivalNumber')) set.arrival_number = text(values.arrivalNumber, { max: 10, label: 'Numéro d’arrivée' });
      return set;
    }
    case 'housing': {
      rejectUnknown(values, ['departureType', 'departureFloor', 'departureElevator', 'arrivalType', 'arrivalFloor', 'arrivalElevator']);
      const type = (v, label) => {
        if (!HOUSING_TYPES.includes(v)) throw new EditError('invalid', `${label} : valeur invalide.`);
        return v;
      };
      if (has('departureType')) set.pickup_housing_type = type(values.departureType, 'Logement au départ');
      if (has('departureFloor')) set.pickup_housing_floor = integer(values.departureFloor, { min: 0, max: 50, label: 'Étage au départ' });
      if (has('departureElevator')) set.pickup_housing_has_elevator = bool(values.departureElevator, 'Ascenseur au départ');
      if (has('arrivalType')) set.delivery_housing_type = type(values.arrivalType, 'Logement à l’arrivée');
      if (has('arrivalFloor')) set.delivery_housing_floor = integer(values.arrivalFloor, { min: 0, max: 50, label: 'Étage à l’arrivée' });
      if (has('arrivalElevator')) set.delivery_housing_has_elevator = bool(values.arrivalElevator, 'Ascenseur à l’arrivée');
      return set;
    }
    case 'belongings': {
      if (!fields.has_personal_belongings) throw new EditError('not_applicable', 'Votre demande ne comporte pas d’effets personnels. Écrivez-nous pour en ajouter.', 409);
      rejectUnknown(values, ['volume', 'description']);
      if (has('volume')) {
        const v = volume(values.volume);
        // Volume repris à la main : il remplace celui du calculateur
        if (v !== requestVolume(fields)) Object.assign(set, { userEstimatedVolume: v, knowsVolume: true, usedCalculator: false });
      }
      if (has('description')) set.itemDetails_description = text(values.description, { max: 2000, label: 'Description' });
      return set;
    }
    case 'contact': {
      rejectUnknown(values, ['phone', 'comment']);
      if (has('phone')) set.contact_phone = phone(values.phone);
      if (has('comment')) set.attached_note = text(values.comment, { max: 1000, label: 'Message' });
      return set;
    }
    default:
      throw new EditError('section', 'Section inconnue.');
  }
}

// Véhicule : seulement les lignes existantes, ni ajout ni retrait
function parseVehicle(values) {
  rejectUnknown(values, ['id', 'brand', 'model', 'year', 'runs']);
  if (typeof values.id !== 'string' || !RECORD_ID_PATTERN.test(values.id)) throw new EditError('invalid', 'Véhicule inconnu.');
  const has = k => Object.prototype.hasOwnProperty.call(values, k);
  const set = {};
  if (has('brand')) set.brand = text(values.brand, { max: 40, required: true, label: 'Marque' });
  if (has('model')) set.model = text(values.model, { max: 60, label: 'Modèle' });
  if (has('year')) {
    set.year = values.year === null || values.year === ''
      ? null
      : integer(values.year, { min: 1900, max: new Date().getUTCFullYear() + 1, label: 'Année' });
  }
  if (has('runs')) set.runs = bool(values.runs, 'Le véhicule roule') ? 'Oui' : 'Non';
  return { id: values.id, set };
}

// Lots d'emails en attente : avant le plus ancien, après le plus récent, ligne retirée si la valeur revient
function mergeChanges(into, changes) {
  for (const c of changes) {
    const existing = into.get(c.key);
    if (existing) {
      existing.after = c.after;
      existing.label = c.label;
    } else {
      into.set(c.key, { ...c });
    }
  }
  return into;
}

function subjectFor(reference, changes) {
  const labels = [...new Set(changes.map(c => c.label.toLowerCase()))];
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} et ${labels[labels.length - 1]}` : labels[0];
  return `${reference} modifiée : ${list}`;
}

function createRequestEdits({
  base,
  resend,
  requestAccessKey,
  logger = console,
  clock = () => Date.now(),
  notifyDelayMs = NOTIFY_DELAY_MS,
  schedule = (fn, ms) => {
    const timer = setTimeout(fn, ms);
    if (timer.unref) timer.unref();
    return timer;
  },
  cancel = timer => clearTimeout(timer),
  // Débloquée, la demande ne se modifie plus : le particulier voit avec le transporteur (Marin, 27/12/2026)
  lockAfterUnlock = true,
}) {
  const pending = new Map();

  function isValidAccessKey(reference, key) {
    const expected = requestAccessKey(reference);
    if (!expected || typeof key !== 'string' || key.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(key));
  }

  async function findRequest(reference) {
    if (!REFERENCE_PATTERN.test(reference || '')) return null;
    const [record] = await base(REQUESTS_TABLE).select({ filterByFormula: `{reference} = '${reference}'`, maxRecords: 1 }).firstPage();
    return record || null;
  }

  async function loadVehicles(reference) {
    if (!REFERENCE_PATTERN.test(reference || '')) return [];
    return base(VEHICLES_TABLE).select({ filterByFormula: `{reference} = '${reference}'` }).all();
  }

  async function unlockedSends(recordId) {
    return base(DISPATCH_TABLE).select({
      filterByFormula: `AND({demande_id} = '${recordId}', {statut} = '${UNLOCKED}')`,
    }).all();
  }

  async function partnerFirstName(send) {
    const id = (send.fields.partenaire || [])[0];
    if (!id) return '';
    try {
      const partner = await base(PARTNERS_TABLE).find(id);
      return partner?.fields?.prenom_contact || '';
    } catch {
      return '';
    }
  }

  // Journal horodaté dans la demande ; jamais bloquant (le champ peut manquer)
  async function appendLog(record, changes) {
    try {
      const stamp = new Date(clock()).toISOString().replace(/\.\d{3}Z$/, 'Z');
      const lines = changes.map(c => `${stamp} · ${c.label} : ${c.before} → ${c.after}`).join('\n');
      const previous = record.fields[LOG_FIELD] ? `${record.fields[LOG_FIELD]}\n` : '';
      await base(REQUESTS_TABLE).update(record.id, { [LOG_FIELD]: `${previous}${lines}`.slice(-LOG_MAX_CHARS) });
    } catch (error) {
      logger.warn(`Journal des modifications non écrit (${record.fields.reference}):`, error.message);
    }
  }

  // Ce que la page de suivi reçoit pour pré-remplir les feuilles (avec la clé seulement)
  async function editState(record, { hasKey, carriersEngaged = 0 }) {
    const f = record.fields;
    if (!hasKey) return { canEdit: false };
    const canEdit = isEditable(f, clock()) && !(lockAfterUnlock && carriersEngaged > 0);
    if (!canEdit) return { canEdit: false };
    let vehicles = [];
    if (f.has_vehicles) {
      try {
        vehicles = (await loadVehicles(f.reference)).map(v => ({
          id: v.id,
          type: String(v.fields.type || '').toLowerCase(),
          brand: v.fields.brand || '',
          model: v.fields.model || '',
          year: Number.isInteger(Number(v.fields.year)) && v.fields.year ? Number(v.fields.year) : null,
          runs: v.fields.runs === 'Oui' ? true : v.fields.runs === 'Non' ? false : null,
        }));
      } catch (error) {
        logger.warn(`Véhicules non lus pour la modification (${f.reference}):`, error.message);
      }
    }
    return {
      canEdit: true,
      carriersEngaged,
      values: {
        date: {
          flexible: f.moving_is_flexible === true,
          exactDate: f.moving_exact_date ? String(f.moving_exact_date).slice(0, 10) : '',
          startDate: f.moving_start_date ? String(f.moving_start_date).slice(0, 10) : '',
          endDate: f.moving_end_date ? String(f.moving_end_date).slice(0, 10) : '',
        },
        addresses: {
          departureCountry: f.departure_country || '',
          departureCity: f.departure_city || '',
          departurePostalCode: f.departure_postal_code || '',
          departureStreet: f.departure_street || '',
          departureNumber: f.departure_number || '',
          arrivalCountry: f.arrival_country || '',
          arrivalCity: f.arrival_city || '',
          arrivalPostalCode: f.arrival_postal_code || '',
          arrivalStreet: f.arrival_street || '',
          arrivalNumber: f.arrival_number || '',
          arrivalUnknown: f.arrival_unknown_exact_address === true,
        },
        housing: {
          departureMethod: ['port', 'agency'].includes(f.pickup_method) ? f.pickup_method : 'home',
          departureType: f.pickup_housing_type || '',
          departureFloor: Number(f.pickup_housing_floor) || 0,
          departureElevator: f.pickup_housing_has_elevator === true,
          arrivalMethod: f.delivery_method === 'port' ? 'port' : 'home',
          arrivalType: f.delivery_housing_type || '',
          arrivalFloor: Number(f.delivery_housing_floor) || 0,
          arrivalElevator: f.delivery_housing_has_elevator === true,
          arrivalPortAccepted: f.delivery_method === 'home' && f.delivery_port_accepted === true,
        },
        belongings: f.has_personal_belongings ? {
          volume: requestVolume(f),
          description: f.itemDetails_description || '',
        } : null,
        vehicles,
        contact: {
          phone: f.contact_phone || '',
          comment: f.attached_note || '',
        },
      },
    };
  }

  // Applique une section. Renvoie les changements (libellé, avant, après), déjà enregistrés.
  async function applyEdit(record, section, values) {
    const now = clock();
    const fields = record.fields;
    if (section === 'vehicle') {
      if (!fields.has_vehicles) throw new EditError('not_applicable', 'Votre demande ne comporte pas de véhicule. Écrivez-nous pour en ajouter un.', 409);
      const { id, set } = parseVehicle(values);
      const vehicles = await loadVehicles(fields.reference);
      const vehicle = vehicles.find(v => v.id === id);
      if (!vehicle) throw new EditError('invalid', 'Véhicule inconnu.');
      const after = { ...vehicle.fields, ...set };
      const before = vehicleText(vehicle.fields);
      const changes = before === vehicleText(after) ? [] : [{ key: `vehicle:${id}`, label: 'Véhicule', before, after: vehicleText(after) }];
      if (changes.length) await base(VEHICLES_TABLE).update(id, set, { typecast: true });
      return changes;
    }
    const set = parseSection(section, values, fields, now);
    const after = { ...fields, ...set };
    const changes = diff(VIEWS[section], fields, after);
    if (changes.length) await base(REQUESTS_TABLE).update(record.id, set, { typecast: true });
    return changes;
  }

  // Ajoute les changements au lot de la demande ; le premier lance le délai de 15 minutes
  function queue(record, changes, sendsCount) {
    const reference = record.fields.reference;
    let batch = pending.get(reference);
    if (!batch) {
      if (!sendsCount) return false;
      batch = { recordId: record.id, startedAt: clock(), changes: new Map() };
      batch.timer = schedule(() => {
        flush(reference).catch(error => logger.error(`Email de mise à jour non envoyé (${reference}):`, error.message));
      }, notifyDelayMs);
      pending.set(reference, batch);
    }
    mergeChanges(batch.changes, changes);
    return true;
  }

  // Envoie le lot : un email par transporteur qui avait débloqué la demande au début du lot
  async function flush(reference) {
    const batch = pending.get(reference);
    if (!batch) return { sent: 0 };
    pending.delete(reference);
    if (batch.timer) cancel(batch.timer);
    const changes = [...batch.changes.values()].filter(c => c.before !== c.after);
    if (!changes.length) return { sent: 0 };
    const [request, sends] = await Promise.all([
      base(REQUESTS_TABLE).find(batch.recordId),
      unlockedSends(batch.recordId),
    ]);
    const f = request.fields;
    const recipients = sends.filter(s => s.fields.email_partenaire && s.fields.lien
      && (!s.fields.debloque_le || new Date(s.fields.debloque_le).getTime() <= batch.startedAt));
    const customerName = [f.contact_first_name, f.contact_last_name].filter(Boolean).join(' ') || 'Le particulier';
    const routeShort = `${f.departure_city || f.departure_country || '?'} → ${f.arrival_city || f.arrival_country || '?'}`;
    let sent = 0;
    await Promise.allSettled(recipients.map(async send => {
      try {
        const mail = emails.requestUpdatedEmail({
          contactFirstName: await partnerFirstName(send),
          customerName,
          reference,
          routeShort,
          changes,
          unlockUrl: `${FUNNEL_URL}/debloquer/${send.fields.lien}`,
        });
        const { error } = await resend.emails.send({ from: SENDER, to: send.fields.email_partenaire, subject: mail.subject, html: mail.html, reply_to: REPLY_TO });
        if (error) throw new Error(`Resend: ${error.message || JSON.stringify(error)}`);
        if (!send.fields.test) await copyToTeam(resend, { partnerName: send.fields.email_partenaire, mail, logger });
        sent++;
      } catch (error) {
        logger.error(`Email de mise à jour au transporteur non envoyé (${reference}):`, error.message);
      }
    }));
    return { sent };
  }

  async function flushAll() {
    const results = [];
    for (const reference of [...pending.keys()]) results.push(await flush(reference));
    return results;
  }

  const router = express.Router();
  router.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false }));

  router.patch('/:reference', async (req, res) => {
    const { reference } = req.params;
    try {
      if (!REFERENCE_PATTERN.test(reference || '') || !isValidAccessKey(reference, req.query.k)) {
        return res.status(403).json({ success: false, code: 'forbidden', error: 'Ce lien ne permet pas de modifier la demande. Ouvrez la page depuis votre email.' });
      }
      const section = req.body?.section;
      if (!['date', 'addresses', 'housing', 'belongings', 'vehicle', 'contact'].includes(section)) {
        return res.status(400).json({ success: false, code: 'section', error: 'Section inconnue.' });
      }
      const record = await findRequest(reference);
      if (!record) return res.status(404).json({ success: false, code: 'unknown', error: 'Demande introuvable.' });
      if (!isEditable(record.fields, clock())) {
        return res.status(409).json({ success: false, code: 'locked', error: 'Cette demande ne se modifie plus. Écrivez-nous si besoin.' });
      }
      if (lockAfterUnlock && (await unlockedSends(record.id)).length) {
        return res.status(409).json({ success: false, code: 'unlocked', error: 'Un transporteur a retenu votre demande : dites-lui directement ce qui change.' });
      }
      const changes = await applyEdit(record, section, req.body.values);
      let notified = false;
      if (changes.length) {
        await appendLog(record, changes);
        try {
          const sends = pending.has(reference) ? [] : await unlockedSends(record.id);
          notified = queue(record, changes, sends.length);
        } catch (error) {
          logger.error(`Transporteurs à prévenir non lus (${reference}):`, error.message);
        }
      }
      return res.json({ success: true, changes: changes.map(({ label, before, after }) => ({ label, before, after })), carriersWillBeNotified: notified });
    } catch (error) {
      if (error instanceof EditError) return res.status(error.status).json({ success: false, code: error.code, error: error.message });
      logger.error(`Modification de demande en échec (${reference}):`, error?.message);
      return res.status(500).json({ success: false, code: 'server', error: 'Un problème technique empêche l’enregistrement. Réessayez dans quelques minutes.' });
    }
  });

  return { router, editState, flush, flushAll, pendingCount: () => pending.size };
}

module.exports = {
  createRequestEdits,
  // Exposés pour les tests
  parseSection,
  parseVehicle,
  isEditable,
  mergeChanges,
  subjectFor,
  dateText,
  housingText,
  NOTIFY_DELAY_MS,
};
