// Tests de « Terminer plus tard » et de l'étape photos (drafts.js) : Airtable, Resend et
// l'envoi de pièces jointes sont simulés en mémoire. Aucun appel réseau sortant.
// Lancer : npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createDrafts, sanitizeState, hashToken, routeOf, dateLabel, isMissingTableError } = require('../drafts');
const emails = require('../lead-emails');
const { buildSummary, requestPhotos } = require('../lead-dispatch');

const silent = { log() {}, warn() {}, error() {} };
const DAY = 24 * 3600 * 1000;

// ---------- Airtable en mémoire ----------
function fakeAirtable({ missingTable = false } = {}) {
  const tables = { Brouillons: new Map(), tblic0CaPaaKZwouK: new Map() };
  let seq = 0;
  const newId = (prefix) => `${prefix}${String(++seq).padStart(14, '0')}`;
  const record = (id, fields) => ({ id, fields: { ...fields } });
  const notFound = (what) => Object.assign(new Error(`Could not find ${what}`), { statusCode: 404, error: 'NOT_FOUND' });

  function matcher(formula) {
    if (!formula) return () => true;
    let m = formula.match(/^FIND\('([0-9a-f]+)', \{jeton_hash\}\)$/);
    if (m) return f => String(f.jeton_hash || '').includes(m[1]);
    if (formula === 'IS_BEFORE({expire_le}, NOW())') return f => f.expire_le && new Date(f.expire_le) < new Date();
    if (formula.startsWith("AND({statut} = 'converti', {photos}")) {
      return f => f.statut === 'converti' && (f.photos || []).length > 0 && new Date(f.mis_a_jour_le) < new Date(Date.now() - DAY);
    }
    if (formula.startsWith('AND({photos}, {fichiers_a_effacer_le}')) {
      return f => (f.photos || []).length > 0 && f.fichiers_a_effacer_le && new Date(f.fichiers_a_effacer_le) < new Date(new Date().toISOString().slice(0, 10));
    }
    throw new Error(`Formule non simulée : ${formula}`);
  }

  function base(name) {
    if (missingTable && name === 'Brouillons') {
      const fail = () => { throw Object.assign(new Error('Could not find table Brouillons in application'), { statusCode: 404, error: 'TABLE_NOT_FOUND' }); };
      return { find: fail, select: () => ({ firstPage: fail, all: fail }), create: fail, update: fail, destroy: fail };
    }
    const rows = tables[name];
    return {
      async find(id) {
        if (!rows.has(id)) throw notFound(`record ${id}`);
        return record(id, rows.get(id));
      },
      select({ filterByFormula, maxRecords } = {}) {
        const pick = () => [...rows.entries()].filter(([, f]) => matcher(filterByFormula)(f)).slice(0, maxRecords || Infinity).map(([id, f]) => record(id, f));
        return { firstPage: async () => pick(), all: async () => pick() };
      },
      async create(list) {
        return list.map(({ fields }) => {
          const id = newId('rec');
          rows.set(id, { ...fields });
          return record(id, fields);
        });
      },
      async update(id, fields) {
        if (!rows.has(id)) throw notFound(`record ${id}`);
        const next = { ...rows.get(id), ...fields };
        if (fields.photos) {
          // Comme Airtable : { id } garde une pièce existante, { url } en crée une nouvelle
          const old = rows.get(id).photos || [];
          next.photos = fields.photos.map(p => (p.id ? old.find(o => o.id === p.id) : { id: newId('att'), url: p.url, filename: p.filename }));
        }
        rows.set(id, next);
        return record(id, next);
      },
      async destroy(ids) {
        (Array.isArray(ids) ? ids : [ids]).forEach(id => rows.delete(id));
      },
    };
  }

  // Envoi de pièce jointe (API content.airtable.com)
  const uploads = [];
  async function upload(recordId, field, file) {
    uploads.push({ recordId, field, size: Buffer.from(file.base64, 'base64').length, filename: file.filename });
    const row = tables.Brouillons.get(recordId);
    const att = { id: newId('att'), url: `https://dl.airtable.test/${file.filename}`, filename: file.filename, thumbnails: { large: { url: `https://dl.airtable.test/thumb-${file.filename}` } } };
    row[field] = [...(row[field] || []), att];
    return row[field];
  }

  return { base, tables, upload, uploads };
}

function fakeResend({ fail = false } = {}) {
  const sent = [];
  return {
    sent,
    emails: {
      async send(message) {
        if (fail) return { error: { message: 'Resend en panne' } };
        sent.push(message);
        return { data: { id: 'email_1' }, error: null };
      },
    },
  };
}

async function startApp(drafts) {
  const app = express();
  app.use('/api/drafts', express.json({ limit: '8mb' }));
  app.use('/api/drafts', drafts.router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/drafts`;
  const call = async (method, path, body) => {
    const res = await fetch(url + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { call, close: () => new Promise(resolve => server.close(resolve)) };
}

function setup(opts = {}) {
  const air = fakeAirtable(opts);
  const resend = fakeResend(opts);
  const alerts = [];
  const drafts = createDrafts({
    base: air.base,
    resend,
    upload: air.upload,
    logger: silent,
    requestAccessKey: ref => `key-${ref}`,
    alertAdmin: async (...a) => { alerts.push(a); },
  });
  return { air, resend, drafts, alerts };
}

const STATE = {
  departureAddress: { city: 'Paris', postalCode: '75001', country: 'France', isComplete: true },
  arrivalAddress: { city: 'Saint-Pierre', postalCode: '97410', country: 'Réunion', isComplete: true },
  movingDate: { isFlexible: true, startDate: '2027-01-12', endDate: '2027-02-12' },
  pickupMethod: 'home',
  deliveryMethod: 'home',
  shippingItems: { personalBelongings: true, vehicles: false },
  personalBelongingsDetails: { knowsVolume: false, images: ['blob:x'] },
  contactInfo: { firstName: 'Marie', lastName: 'Dupont', phone: '+33612345678', email: 'marie@exemple.fr', consent: true, comment: 'appelez-moi' },
  draftId: 'recXXXXXXXXXXXXXX',
  isSubmitted: false,
};

const SAVE = { email: 'Marie.Dupont@Exemple.fr', state: STATE, step: 'delivery-method', stepNumber: 6, stepTotal: 15, device: 'mobile' };

const tokenFrom = (message) => message.html.match(/\/reprendre\/([A-Za-z0-9_-]{32})"/)[1];

// Une petite image JPEG valide (en-tête suffisant pour le contrôle de type)
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]).toString('base64');

// ---------- Fonctions pures ----------
test('sanitizeState retire identité, consentement, commentaire et aperçus locaux', () => {
  const kept = sanitizeState(STATE);
  assert.equal(kept.contactInfo, undefined);
  assert.equal(kept.draftId, undefined);
  assert.equal(kept.isSubmitted, undefined);
  assert.equal(kept.personalBelongingsDetails.images, undefined);
  assert.equal(kept.departureAddress.city, 'Paris');
  assert.equal(sanitizeState(null), null);
  assert.equal(sanitizeState([1]), null);
});

test('routeOf et dateLabel', () => {
  assert.equal(routeOf(STATE), 'Paris → Saint-Pierre');
  assert.equal(routeOf({ departureAddress: { city: 'Paris' } }), '');
  assert.match(dateLabel(STATE.movingDate), /^Entre le 12 janvier 2027 et le 12 février 2027$/);
  assert.equal(dateLabel({ isFlexible: false, exactDate: '2027-03-01' }), 'Le 1 mars 2027');
});

test('isMissingTableError reconnaît table absente et champ inconnu', () => {
  assert.ok(isMissingTableError({ error: 'TABLE_NOT_FOUND' }));
  assert.ok(isMissingTableError({ error: 'UNKNOWN_FIELD_NAME' }));
  assert.ok(!isMissingTableError({ error: 'SERVER_ERROR' }));
});

test('email de reprise : objet, préheader, un seul bouton, lien d\'effacement', () => {
  const { subject, html } = emails.resumeDraftEmail({
    route: 'Paris → Saint-Pierre', dateLabel: 'Dès le 12 janvier 2027', stepNumber: 6, stepTotal: 14,
    resumeUrl: 'https://devis.dodomove.fr/reprendre/abc', eraseUrl: 'https://devis.dodomove.fr/reprendre/abc?effacer=1',
    expiresLabel: '8 janvier 2027', expiresShort: '8 janvier',
  });
  assert.equal(subject, 'Votre demande Paris → Saint-Pierre vous attend');
  assert.match(html, /Vos réponses sont gardées jusqu&#39;au 8 janvier\. Il reste 8 questions\./);
  assert.match(html, /Étape 6 sur 14/);
  assert.equal((html.match(/Reprendre où j&#39;en étais/g) || []).length, 1);
  assert.match(html, /Effacer mes réponses maintenant/);
  const noRoute = emails.resumeDraftEmail({ route: '', stepNumber: 2, stepTotal: 15, resumeUrl: 'x', eraseUrl: 'y', expiresLabel: 'z', expiresShort: 'z' });
  assert.equal(noRoute.subject, 'Votre demande de devis Dodomove vous attend');
});

// ---------- Points d'entrée ----------
test('POST /api/drafts crée le brouillon sans identité, envoie le lien, ne stocke que l\'empreinte', async () => {
  const { air, resend, drafts } = setup();
  const app = await startApp(drafts);
  try {
    const r = await app.call('POST', '/', SAVE);
    assert.equal(r.status, 200);
    assert.match(r.body.draftId, /^rec/);
    const row = air.tables.Brouillons.get(r.body.draftId);
    assert.equal(row.email, 'marie.dupont@exemple.fr');
    assert.equal(row.statut, 'actif');
    assert.equal(row.etape, 'delivery-method');
    assert.equal(row.etape_numero, 6);
    assert.equal(row.trajet, 'Paris → Saint-Pierre');
    assert.equal(row.appareil, 'mobile');
    assert.equal(row.nb_envois, 1);
    const stored = JSON.parse(row.reponses);
    assert.equal(stored.contactInfo, undefined);
    assert.ok(!row.reponses.includes('Marie'));
    assert.ok(!row.reponses.includes('+33612345678'));
    const days = (new Date(row.expire_le) - Date.now()) / DAY;
    assert.ok(days > 29.9 && days <= 30);

    assert.equal(resend.sent.length, 1);
    assert.equal(resend.sent[0].subject, 'Votre demande Paris → Saint-Pierre vous attend');
    assert.equal(resend.sent[0].from, 'Dodomove <hello@dodomove.fr>');
    const token = tokenFrom(resend.sent[0]);
    assert.ok(!JSON.stringify(row).includes(token), 'le jeton en clair n\'est jamais stocké');
    assert.equal(row.jeton_hash, hashToken(token));
  } finally { await app.close(); }
});

test('POST /api/drafts : même appareil = même brouillon, anciens liens gardés ; nouvelle adresse = anciens liens annulés', async () => {
  const { air, resend, drafts } = setup();
  const app = await startApp(drafts);
  try {
    const first = await app.call('POST', '/', SAVE);
    const second = await app.call('POST', '/', { ...SAVE, draftId: first.body.draftId, step: 'shipping-reason', stepNumber: 8 });
    assert.equal(second.body.draftId, first.body.draftId);
    assert.equal(air.tables.Brouillons.size, 1);
    const [t1, t2] = resend.sent.map(tokenFrom);
    assert.equal((await app.call('GET', `/resolve?t=${t1}`)).body.stepNumber, 8);
    assert.equal((await app.call('GET', `/resolve?t=${t2}`)).body.stepNumber, 8);

    await app.call('POST', '/', { ...SAVE, draftId: first.body.draftId, email: 'autre@exemple.fr' });
    assert.equal((await app.call('GET', `/resolve?t=${t1}`)).status, 404);
    assert.equal(air.tables.Brouillons.get(first.body.draftId).nb_envois, 3);
  } finally { await app.close(); }
});

test('POST /api/drafts : refus (email, étape, taille), champ piège, limite par adresse', async () => {
  const { air, resend, drafts } = setup();
  const app = await startApp(drafts);
  try {
    assert.equal((await app.call('POST', '/', { ...SAVE, email: 'pas-un-email' })).status, 400);
    assert.equal((await app.call('POST', '/', { ...SAVE, step: 'Étape 6' })).status, 400);
    assert.equal((await app.call('POST', '/', { ...SAVE, state: 'texte' })).status, 400);
    const huge = { ...STATE, personalBelongingsDetails: { description: 'x'.repeat(70 * 1024) } };
    assert.equal((await app.call('POST', '/', { ...SAVE, state: huge })).status, 413);

    const trap = await app.call('POST', '/', { ...SAVE, website: 'http://spam' });
    assert.equal(trap.status, 200);
    assert.equal(trap.body.draftId, null);
    assert.equal(air.tables.Brouillons.size, 0);
    assert.equal(resend.sent.length, 0);

    for (let i = 0; i < 3; i++) assert.equal((await app.call('POST', '/', SAVE)).status, 200);
    const fourth = await app.call('POST', '/', SAVE);
    assert.equal(fourth.status, 429);
    assert.equal(fourth.body.code, 'too_many');
    // Une autre adresse n'est pas bloquée
    assert.equal((await app.call('POST', '/', { ...SAVE, email: 'b@exemple.fr' })).status, 200);
  } finally { await app.close(); }
});

test('POST /api/drafts : email en échec = 502 et message clair, brouillon gardé', async () => {
  const { air, drafts } = setup({ fail: true });
  const app = await startApp(drafts);
  try {
    const r = await app.call('POST', '/', SAVE);
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'email');
    assert.equal(r.body.error, 'L\'email n\'a pas pu partir. Réessayez dans une minute.');
    assert.equal(air.tables.Brouillons.size, 1);
  } finally { await app.close(); }
});

test('table Brouillons absente : 503 lisible, une seule alerte, pas de plantage', async () => {
  const { drafts, alerts } = setup({ missingTable: true });
  const app = await startApp(drafts);
  try {
    const r = await app.call('POST', '/', SAVE);
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'unavailable');
    assert.match(r.body.error, /momentanément indisponible/);
    assert.equal((await app.call('GET', `/resolve?t=${'a'.repeat(32)}`)).status, 503);
    assert.equal((await app.call('POST', '/new/photos', { image: JPEG, contentType: 'image/jpeg' })).status, 503);
    assert.equal(alerts.length, 1);
    assert.equal((await drafts.convertDraft('rec00000000000001', 'rec00000000000002', 'DM-1')).converted, false);
  } finally { await app.close(); }
});

test('GET /resolve : actif, expiré (410), inconnu (404), jeton mal formé', async () => {
  const { air, resend, drafts } = setup();
  const app = await startApp(drafts);
  try {
    const saved = await app.call('POST', '/', SAVE);
    const token = tokenFrom(resend.sent[0]);
    const ok = await app.call('GET', `/resolve?t=${token}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.status, 'active');
    assert.equal(ok.body.draftId, saved.body.draftId);
    assert.equal(ok.body.email, 'marie.dupont@exemple.fr');
    assert.equal(ok.body.step, 'delivery-method');
    assert.equal(ok.body.route, 'Paris → Saint-Pierre');
    assert.equal(ok.body.state.contactInfo, undefined);
    assert.deepEqual(ok.body.photos, []);

    air.tables.Brouillons.get(saved.body.draftId).expire_le = new Date(Date.now() - 1000).toISOString();
    const expired = await app.call('GET', `/resolve?t=${token}`);
    assert.equal(expired.status, 410);
    assert.equal(expired.body.status, 'expired');

    assert.equal((await app.call('GET', `/resolve?t=${'b'.repeat(32)}`)).status, 404);
    assert.equal((await app.call('GET', '/resolve?t=court')).status, 404);
  } finally { await app.close(); }
});

test('DELETE /api/drafts?t= efface la ligne et ses photos ; second appel sans erreur', async () => {
  const { air, resend, drafts } = setup();
  const app = await startApp(drafts);
  try {
    const saved = await app.call('POST', '/', SAVE);
    await app.call('POST', `/${saved.body.draftId}/photos`, { image: JPEG, contentType: 'image/jpeg' });
    const token = tokenFrom(resend.sent[0]);
    assert.equal((await app.call('DELETE', `/?t=${token}`)).status, 200);
    assert.equal(air.tables.Brouillons.size, 0);
    assert.deepEqual((await app.call('DELETE', `/?t=${token}`)).body, { success: true, already: true });
    assert.equal((await app.call('GET', `/resolve?t=${token}`)).status, 404);
  } finally { await app.close(); }
});

test('photos : brouillon créé sans email (7 jours), 10 au plus, retrait, contrôles de type et de taille', async () => {
  const { air, drafts } = setup();
  const app = await startApp(drafts);
  try {
    const first = await app.call('POST', '/new/photos', { image: JPEG, contentType: 'image/jpeg', device: 'mobile' });
    assert.equal(first.status, 200);
    const draftId = first.body.draftId;
    const row = air.tables.Brouillons.get(draftId);
    assert.equal(row.email, undefined);
    assert.equal(row.statut, 'actif');
    const days = (new Date(row.expire_le) - Date.now()) / DAY;
    assert.ok(days > 6.9 && days <= 7);
    assert.match(first.body.photo.id, /^att/);
    assert.match(first.body.photo.thumb, /thumb-/);

    for (let i = 2; i <= 10; i++) {
      const r = await app.call('POST', `/${draftId}/photos`, { image: `data:image/jpeg;base64,${JPEG}`, contentType: 'image/jpeg' });
      assert.equal(r.body.count, i);
    }
    const eleventh = await app.call('POST', `/${draftId}/photos`, { image: JPEG, contentType: 'image/jpeg' });
    assert.equal(eleventh.status, 409);
    assert.equal(air.uploads.length, 10);

    const removed = await app.call('DELETE', `/${draftId}/photos/${first.body.photo.id}`);
    assert.equal(removed.body.count, 9);
    assert.ok(!air.tables.Brouillons.get(draftId).photos.some(p => p.id === first.body.photo.id));

    assert.equal((await app.call('POST', `/${draftId}/photos`, { image: Buffer.from('GIF89a' + 'x'.repeat(200)).toString('base64'), contentType: 'image/jpeg' })).status, 415);
    assert.equal((await app.call('POST', `/${draftId}/photos`, { image: JPEG, contentType: 'application/pdf' })).status, 415);
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024 + 10)]).toString('base64');
    assert.equal((await app.call('POST', `/${draftId}/photos`, { image: big, contentType: 'image/jpeg' })).status, 413);
    assert.equal((await app.call('POST', '/recINCONNU0000000/photos', { image: JPEG })).status, 410);
    assert.equal((await app.call('POST', '/../photos', { image: JPEG })).status, 404);
  } finally { await app.close(); }
});

test('envoi de la demande : photos recopiées, brouillon converti, lien = « déjà envoyée »', async () => {
  const { air, resend, drafts } = setup();
  const app = await startApp(drafts);
  try {
    const saved = await app.call('POST', '/', SAVE);
    const draftId = saved.body.draftId;
    for (let i = 0; i < 3; i++) await app.call('POST', `/${draftId}/photos`, { image: JPEG, contentType: 'image/jpeg' });
    const [request] = await air.base('tblic0CaPaaKZwouK').create([{ fields: { reference: 'DM-123456-789', status: 'À confirmer' } }]);

    const result = await drafts.convertDraft(draftId, request.id, 'DM-123456-789');
    assert.deepEqual(result, { converted: true, photos: 3 });
    const req = air.tables.tblic0CaPaaKZwouK.get(request.id);
    assert.equal(req.photos.length, 3);
    assert.equal(req.nb_photos, 3);
    const months = (new Date(req.fichiers_a_effacer_le) - Date.now()) / DAY / 30.4;
    assert.ok(months > 5.8 && months < 6.2);
    const draft = air.tables.Brouillons.get(draftId);
    assert.equal(draft.statut, 'converti');
    assert.equal(draft.reponses, '');
    assert.equal(draft.email, '');
    assert.deepEqual(draft.demande, [request.id]);

    const r = await app.call('GET', `/resolve?t=${tokenFrom(resend.sent[0])}`);
    assert.equal(r.body.status, 'converted');
    assert.equal(r.body.trackingUrl, '/confirmation/DM-123456-789?k=key-DM-123456-789');
    assert.equal((await app.call('DELETE', `/?t=${tokenFrom(resend.sent[0])}`)).status, 409);
    // Une seconde conversion ne refait rien
    assert.equal((await drafts.convertDraft(draftId, request.id, 'DM-123456-789')).converted, false);
    // Plus de photo ni de mise à jour sur un brouillon converti
    assert.equal((await app.call('POST', `/${draftId}/photos`, { image: JPEG })).status, 410);
  } finally { await app.close(); }
});

test('conservation : brouillons expirés supprimés, photos converties retirées, photos de demande à 6 mois', async () => {
  const { air, drafts } = setup();
  const rows = air.tables.Brouillons;
  const old = new Date(Date.now() - 40 * DAY).toISOString();
  rows.set('rec00000000000101', { statut: 'actif', expire_le: old });
  rows.set('rec00000000000102', { statut: 'actif', expire_le: new Date(Date.now() + DAY).toISOString() });
  rows.set('rec00000000000103', { statut: 'converti', expire_le: new Date(Date.now() + 20 * DAY).toISOString(), mis_a_jour_le: new Date(Date.now() - 2 * DAY).toISOString(), photos: [{ id: 'att1' }] });
  const reqs = air.tables.tblic0CaPaaKZwouK;
  reqs.set('rec00000000000201', { reference: 'DM-1', photos: [{ id: 'att2' }], fichiers_a_effacer_le: '2026-01-01' });
  reqs.set('rec00000000000202', { reference: 'DM-2', photos: [{ id: 'att3' }], fichiers_a_effacer_le: '2099-01-01' });

  const dry = await drafts.runDraftCleanup({ dryRun: true });
  assert.deepEqual(dry, { deleted: 1, photosCleared: 1 });
  assert.equal(rows.size, 3);

  assert.deepEqual(await drafts.runDraftCleanup(), { deleted: 1, photosCleared: 1 });
  assert.ok(!rows.has('rec00000000000101'));
  assert.deepEqual(rows.get('rec00000000000103').photos, []);

  const purge = await drafts.purgeRequestPhotos();
  assert.deepEqual(purge, { cleared: 1, references: ['DM-1'] });
  assert.deepEqual(reqs.get('rec00000000000201').photos, []);
  assert.equal(reqs.get('rec00000000000202').photos.length, 1);
});

test('aperçu transporteur : « N photos jointes » sans fichiers ; fichiers après déblocage seulement', () => {
  const fields = { departure_city: 'Paris', arrival_city: 'Saint-Pierre', has_personal_belongings: true, photos: [{ id: 'a', url: 'u1', filename: 'p.jpg', thumbnails: { large: { url: 't1' } } }, { id: 'b', url: 'u2' }] };
  const summary = buildSummary(fields, []);
  assert.equal(summary.photos, '2 photos jointes');
  assert.ok(!JSON.stringify(summary).includes('u1'));
  assert.equal(buildSummary({ ...fields, photos: [fields.photos[0]] }, []).photos, '1 photo jointe');
  assert.equal(buildSummary({ ...fields, photos: undefined }, []).photos, '');
  assert.deepEqual(requestPhotos(fields)[0], { url: 'u1', thumb: 't1', filename: 'p.jpg' });

  const preview = emails.newRequestEmail({ contactFirstName: '', summary, offer: { free: true, freeRemaining: 4 }, recipientsCount: 2, unlockUrl: 'https://x/debloquer/t', expiresLabel: 'demain' });
  assert.match(preview.html, /2 photos jointes/);
  assert.ok(!preview.html.includes('u1'));
  const unlocked = emails.unlockedEmail({ contactFirstName: '', summary, contact: { name: 'M D' }, offer: { free: true }, reference: 'DM-1', unlockUrl: 'https://x/debloquer/t' });
  assert.match(unlocked.html, /Ouvrir la demande et ses photos/);
});

test('createAirtableUploader : bonne adresse, clé en en-tête, erreur lisible', async () => {
  const { createAirtableUploader } = require('../drafts');
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ id: 'rec1', fields: { fldPhotos: [{ id: 'att1', url: 'u' }] } }) };
  };
  const upload = createAirtableUploader({ apiKey: 'test-key', baseId: 'appTEST', fetchImpl: okFetch });
  const list = await upload('rec00000000000001', 'photos', { base64: 'QUJD', contentType: 'image/jpeg', filename: 'p.jpg' });
  assert.deepEqual(list, [{ id: 'att1', url: 'u' }]);
  assert.equal(calls[0].url, 'https://content.airtable.com/v0/appTEST/rec00000000000001/photos/uploadAttachment');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key');
  assert.deepEqual(JSON.parse(calls[0].init.body), { contentType: 'image/jpeg', file: 'QUJD', filename: 'p.jpg' });

  const failing = createAirtableUploader({ apiKey: 'k', baseId: 'b', fetchImpl: async () => ({ ok: false, status: 422, json: async () => ({ error: { type: 'INVALID_ATTACHMENT_OBJECT', message: 'trop gros' } }) }) });
  await assert.rejects(() => failing('rec1', 'photos', { base64: 'x' }), err => err.statusCode === 422 && /trop gros/.test(err.message));
  await assert.rejects(() => createAirtableUploader({ apiKey: '', baseId: '' })('r', 'photos', {}), /manquant/);
});

test('POST /api/drafts avec un brouillon expiré ou converti : nouveau brouillon', async () => {
  const { air, drafts } = setup();
  const app = await startApp(drafts);
  try {
    const first = await app.call('POST', '/', SAVE);
    air.tables.Brouillons.get(first.body.draftId).statut = 'converti';
    const second = await app.call('POST', '/', { ...SAVE, draftId: first.body.draftId });
    assert.notEqual(second.body.draftId, first.body.draftId);
    assert.equal(air.tables.Brouillons.size, 2);
  } finally { await app.close(); }
});
