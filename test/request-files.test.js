// Tests du lot 3 (request-files.js) : ajout de photos et de la carte grise après l'envoi.
// Airtable, Resend, l'envoi de pièces jointes et le modèle d'IA sont simulés. Aucun appel réseau sortant.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createRequestFiles, validateReading, proposal, pickVehicle, decodeImage, tidyBrand, REG_STATUS } = require('../request-files');
const emails = require('../lead-emails');
const { vehicleForDossier, vehicleLine } = require('../lead-dispatch');

const silent = { log() {}, warn() {}, error() {} };
const REF = 'DM-251209-001';
const KEY = 'k'.repeat(32);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]).toString('base64');

function fakeWorld({ status = 'Transmitted', hasVehicles = true, unlocked = 0, photos = 0, vehicle = { brand: 'Peugeot', model: '308', year: 2018, type: 'car', energy: 'essence ou diesel', reference: REF } } = {}) {
  let seq = 0;
  const newId = (p) => `${p}${String(++seq).padStart(14, '0')}`;
  const tables = {
    tblic0CaPaaKZwouK: new Map([['recREQ00000000001', {
      reference: REF, status, has_vehicles: hasVehicles, contact_first_name: 'Marie',
      photos: Array.from({ length: photos }, () => ({ id: newId('att'), url: 'https://x/p.jpg' })),
    }]]),
    tblVffkJ0XQx5wB9L: new Map(vehicle ? [['recVEH00000000001', { ...vehicle }]] : []),
    Envois: new Map(Array.from({ length: unlocked }, (_, i) => [`recENV0000000000${i}`, {
      demande_id: 'recREQ00000000001', statut: 'Débloqué', email_partenaire: `t${i}@exemple.fr`, lien: 'L'.repeat(32),
    }])),
  };
  const writes = [];
  function match(table, formula) {
    let m = formula.match(/^\{reference\} = '(.+)'$/);
    if (m) return f => f.reference === m[1];
    m = formula.match(/^AND\(\{demande_id\} = '(.+)', \{statut\} = 'Débloqué'\)$/);
    if (m) return f => f.demande_id === m[1] && f.statut === 'Débloqué';
    throw new Error(`Formule non simulée : ${formula}`);
  }
  const base = (name) => {
    const rows = tables[name];
    return {
      select: ({ filterByFormula, maxRecords } = {}) => {
        const pick = async () => [...rows.entries()].filter(([, f]) => match(name, filterByFormula)(f))
          .slice(0, maxRecords || Infinity).map(([id, f]) => ({ id, fields: { ...f } }));
        return { firstPage: pick, all: pick };
      },
      update: async (id, fields) => {
        writes.push({ table: name, id, fields });
        const next = { ...rows.get(id), ...fields };
        if (fields.carte_grise) next.carte_grise = fields.carte_grise.map(a => rows.get(id).carte_grise.find(o => o.id === a.id));
        rows.set(id, next);
        return { id, fields: next };
      },
    };
  };
  async function upload(recordId, field) {
    const row = tables.tblic0CaPaaKZwouK.get(recordId);
    row[field] = [...(row[field] || []), { id: newId('att'), url: `https://x/${field}.jpg`, thumbnails: { large: { url: 'https://x/t.jpg' } } }];
    return row[field];
  }
  const sent = [];
  const resend = { emails: { send: async (mail) => { sent.push(mail); return { error: null }; } } };
  const unlock = (n) => Array.from({ length: n }, (_, i) => tables.Envois.set(`recUNL0000000000${i}`, { demande_id: 'recREQ00000000001', statut: 'Débloqué', email_partenaire: `u${i}@exemple.fr`, lien: 'L'.repeat(32) }));
  return { tables, base, upload, resend, sent, writes, unlock };
}

function fakeClient(answer) {
  const calls = [];
  return {
    calls,
    messages: { create: async (req) => { calls.push(req); return { content: [{ type: 'text', text: JSON.stringify(answer) }], usage: {}, stop_reason: 'end_turn' }; } },
  };
}

const GOOD_READING = {
  is_registration_certificate: true, legible: true, brand: 'PEUGEOT', model: '308 SW', first_registration_year: 2019,
  genre: 'VP', body: 'BREAK', energy: 'diesel', empty_mass_kg: 1320, confidence: 'high',
};

async function serve(world, { client = null, enabled = true } = {}) {
  const alerts = [];
  const files = createRequestFiles({
    base: world.base, resend: world.resend, upload: world.upload, logger: silent,
    requestAccessKey: (ref) => (ref === REF ? KEY : null),
    alertAdmin: async (...args) => alerts.push(args),
    client, env: { VEHICLE_ENRICH_ENABLED: enabled ? 'true' : 'false' },
  });
  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use('/api/requests', files.router);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/api/requests`;
  const post = async (path, body) => {
    const res = await fetch(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { files, alerts, post, close: () => new Promise(r => server.close(r)) };
}

// ---------- Fonctions pures ----------

test('decodeImage refuse ce qui n’est pas une image', () => {
  assert.equal(decodeImage({ image: Buffer.from('<html>' + 'x'.repeat(200)).toString('base64') }).error, 'type');
  assert.equal(decodeImage({ image: 'AAAA' }).error, 'size');
  assert.equal(decodeImage({ image: JPEG }).mediaType, 'image/jpeg');
});

test('validateReading borne l’année et la masse, ignore le reste', () => {
  const r = validateReading({ ...GOOD_READING, first_registration_year: 1820, empty_mass_kg: 99999, holder_name: 'DUPONT' });
  assert.equal(r.year, null);
  assert.equal(r.emptyMass, null);
  assert.equal(r.brand, 'Peugeot');
  assert.equal('holder_name' in r, false);
});

test('tidyBrand met en forme les capitales de la carte grise', () => {
  assert.equal(tidyBrand('MERCEDES-BENZ'), 'Mercedes-Benz');
  assert.equal(tidyBrand('BMW'), 'Bmw');
  assert.equal(tidyBrand('Citroën'), 'Citroën');
});

test('proposal liste ce qui changerait, marque comprise', () => {
  const p = proposal(validateReading(GOOD_READING), { fields: { brand: 'peugeot', model: '308', year: 2018, energy: 'essence ou diesel' } });
  assert.deepEqual(p.updates, { model: '308 SW', year: 2019, energy: 'diesel' });
  assert.deepEqual(p.changes, ['Modèle : 308 SW au lieu de 308', 'Année : 2019 au lieu de 2018']);
  assert.equal(p.sameBrand, true);
  const other = proposal(validateReading(GOOD_READING), { fields: { brand: 'Renault', model: 'Clio' } });
  assert.equal(other.sameBrand, false);
  assert.equal(other.updates.brand, 'Peugeot');
});

test('pickVehicle prend le véhicule de la même marque', () => {
  const vs = [{ id: 'a', fields: { brand: 'Renault' } }, { id: 'b', fields: { brand: 'Peugeot' } }];
  assert.equal(pickVehicle(vs, { brand: 'PEUGEOT' }).id, 'b');
});

test('email n° 4 : rappel de la carte grise, sans ajout sur Dodomove', () => {
  assert.equal(vehicleForDossier({ has_vehicles: true }, [{ brand: 'Peugeot', model: '308' }]), 'Peugeot 308');
  assert.equal(vehicleForDossier({ has_vehicles: true, carte_grise: [{}] }, [{ brand: 'Peugeot' }]), '');
  assert.equal(vehicleForDossier({ has_vehicles: false }, []), '');
  // Après un déblocage, la carte grise se donne directement au transporteur
  const mail = emails.customerNotifiedEmail({ firstName: 'Marie', summary: { routeShort: 'Paris → Saint-Pierre' }, requestUrl: 'https://d/x?k=1', needsRegistration: true });
  assert.match(mail.html, /Envoyez-les-lui directement\. Il aura besoin de votre carte grise/);
  assert.doesNotMatch(mail.html, /#dossier/);
});

test('ligne véhicule : poids de la carte grise prioritaire sur l’estimation', () => {
  assert.match(vehicleLine({ type: 'car', brand: 'Peugeot', model: '308', weight: 1200, cg_poids_vide: 1320 }), /poids à vide 1\s320 kg \(carte grise\)/);
});

// ---------- Route ----------

test('sans clé valable : refusé', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    const r = await s.post(`/${REF}/files?k=${'x'.repeat(32)}`, { type: 'photo', image: JPEG });
    assert.equal(r.status, 403);
  } finally { await s.close(); }
});

test('photo ajoutée : compteur et date d’effacement posés', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    const r = await s.post(`/${REF}/files?k=${KEY}`, { type: 'photo', image: JPEG, contentType: 'image/jpeg' });
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 1);
    const row = world.tables.tblic0CaPaaKZwouK.get('recREQ00000000001');
    assert.equal(row.nb_photos, 1);
    assert.match(row.fichiers_a_effacer_le, /^\d{4}-\d{2}-\d{2}$/);
  } finally { await s.close(); }
});

test('photo refusée au-delà de 10 et avant confirmation', async () => {
  const full = await serve(fakeWorld({ photos: 10 }));
  try {
    assert.equal((await full.post(`/${REF}/files?k=${KEY}`, { type: 'photo', image: JPEG })).status, 409);
  } finally { await full.close(); }
  const pending = await serve(fakeWorld({ status: 'À confirmer' }));
  try {
    assert.equal((await pending.post(`/${REF}/files?k=${KEY}`, { type: 'photo', image: JPEG })).status, 409);
  } finally { await pending.close(); }
});

test('carte grise lue : rien n’est corrigé avant l’accord du particulier', async () => {
  const world = fakeWorld();
  const client = fakeClient(GOOD_READING);
  const s = await serve(world, { client });
  try {
    const r = await s.post(`/${REF}/files?k=${KEY}`, { type: 'carte_grise', image: JPEG });
    assert.equal(r.status, 200);
    assert.equal(r.body.registration.status, 'à confirmer');
    assert.equal(r.body.registration.read, 'Peugeot 308 SW, 2019, diesel');
    assert.deepEqual(r.body.registration.changes, ['Modèle : 308 SW au lieu de 308', 'Année : 2019 au lieu de 2018']);
    const v = world.tables.tblVffkJ0XQx5wB9L.get('recVEH00000000001');
    assert.equal(v.model, '308');
    assert.equal(v.cg_modele, '308 SW');
    assert.equal(world.sent.length, 0);
    assert.match(client.calls[0].system, /Never output/);
    assert.equal(client.calls[0].messages[0].content[0].type, 'image');

    // Deux transporteurs débloquent avant la réponse : ils sont prévenus à la confirmation
    world.unlock(2);
    const ok = await s.post(`/${REF}/files/carte-grise/confirm?k=${KEY}`, { accepted: true });
    assert.equal(ok.body.registration.status, 'corrigée');
    assert.equal(world.tables.tblVffkJ0XQx5wB9L.get('recVEH00000000001').model, '308 SW');
    await new Promise(r2 => setTimeout(r2, 20));
    assert.equal(world.sent.length, 2);
    assert.match(world.sent[0].subject, /^Carte grise ajoutée : Marie \(DM-/);
  } finally { await s.close(); }
});

test('carte grise contestée : demande inchangée, écart signalé, alerte', async () => {
  const world = fakeWorld();
  const s = await serve(world, { client: fakeClient({ ...GOOD_READING, brand: 'RENAULT', model: 'CLIO' }) });
  try {
    const r = await s.post(`/${REF}/files?k=${KEY}`, { type: 'carte_grise', image: JPEG });
    assert.equal(r.body.registration.sameBrand, false);
    const no = await s.post(`/${REF}/files/carte-grise/confirm?k=${KEY}`, { accepted: false });
    assert.equal(no.body.registration.status, 'écart signalé');
    assert.equal(world.tables.tblVffkJ0XQx5wB9L.get('recVEH00000000001').model, '308');
    assert.equal(s.alerts.length, 1);
  } finally { await s.close(); }
});

test('carte grise acceptée dès l’envoi, sans transporteur', async () => {
  const s = await serve(fakeWorld({ unlocked: 0 }), { enabled: false });
  try {
    const r = await s.post(`/${REF}/files?k=${KEY}`, { type: 'carte_grise', image: JPEG });
    assert.equal(r.status, 200);
  } finally { await s.close(); }
});

test('remplacer : seule la dernière carte grise reste', async () => {
  const world = fakeWorld();
  const s = await serve(world, { client: fakeClient(GOOD_READING) });
  try {
    await s.post(`/${REF}/files?k=${KEY}`, { type: 'carte_grise', image: JPEG });
    await s.post(`/${REF}/files?k=${KEY}`, { type: 'carte_grise', image: JPEG });
    assert.equal(world.tables.tblic0CaPaaKZwouK.get('recREQ00000000001').carte_grise.length, 1);
  } finally { await s.close(); }
});

test('lecture coupée : la carte grise est gardée sans statut', async () => {
  const world = fakeWorld();
  const s = await serve(world, { enabled: false });
  try {
    const r = await s.post(`/${REF}/files?k=${KEY}`, { type: 'carte_grise', image: JPEG });
    assert.equal(r.status, 200);
    assert.equal(r.body.registration.status, null);
  } finally { await s.close(); }
});

test('publicState : sans clé, ni photos ni carte grise', async () => {
  const world = fakeWorld({ photos: 2 });
  const s = await serve(world);
  try {
    const [rec] = await world.base('tblic0CaPaaKZwouK').select({ filterByFormula: `{reference} = '${REF}'` }).all();
    const anon = await s.files.publicState(rec, { hasKey: false, carriersEngaged: 1 });
    assert.equal(anon.photosCount, 2);
    assert.deepEqual(anon.photos, []);
    assert.equal(anon.canAddRegistration, false);
    const locked = await s.files.publicState(rec, { hasKey: true, carriersEngaged: 1 });
    assert.equal(locked.canAddPhotos, false);
    assert.equal(locked.canAddRegistration, false);
    const owner = await s.files.publicState(rec, { hasKey: true, carriersEngaged: 0 });
    assert.equal(owner.photos.length, 2);
    assert.equal(owner.canAddRegistration, true);
    assert.equal(owner.vehicleLabel, 'Peugeot 308');
  } finally { await s.close(); }
});

test('demande débloquée : plus d’ajout de photo ni de carte grise', async () => {
  const s = await serve(fakeWorld({ unlocked: 1 }));
  try {
    for (const type of ['photo', 'carte_grise']) {
      const r = await s.post(`/${REF}/files?k=${KEY}`, { type, image: JPEG });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'unlocked');
    }
  } finally { await s.close(); }
});
