// Tests de la modification d'une demande depuis la page de suivi (request-edits.js).
// Airtable et Resend sont simulés, l'horloge et le délai de 15 minutes sont injectés. Aucun appel réseau sortant.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createRequestEdits, parseSection, isEditable, mergeChanges, subjectFor, dateText } = require('../request-edits');
const emails = require('../lead-emails');

const silent = { log() {}, warn() {}, error() {} };
const REF = 'DM-251209-001';
const KEY = 'k'.repeat(32);
const NOW = Date.parse('2026-12-10T09:00:00Z');

function baseRequest(overrides = {}) {
  return {
    reference: REF, status: 'Transmitted', contact_first_name: 'Marie', contact_last_name: 'Lefèvre',
    contact_phone: '06 12 34 56 78', attached_note: 'Rue étroite.',
    departure_country: 'France', departure_city: 'Paris', departure_postal_code: '75011', departure_street: 'rue Oberkampf', departure_number: '12',
    arrival_country: 'Réunion', arrival_city: 'Saint-Pierre', arrival_postal_code: '97410', arrival_unknown_exact_address: true,
    moving_is_flexible: true, moving_start_date: '2027-01-12', moving_end_date: '2027-02-03',
    pickup_method: 'home', pickup_housing_type: 'apartment', pickup_housing_floor: 3, pickup_housing_has_elevator: true,
    delivery_method: 'home', delivery_housing_type: 'house', delivery_housing_floor: 0,
    has_personal_belongings: true, usedCalculator: true, calculatedVolumeFromCalculator: 12.3, itemDetails_description: 'Mobilier d’un T3',
    has_vehicles: true,
    ...overrides,
  };
}

function fakeWorld({ request = {}, unlocked = 2, sent = 1, logField = true } = {}) {
  const tables = {
    tblic0CaPaaKZwouK: new Map([['recREQ00000000001', baseRequest(request)]]),
    tblVffkJ0XQx5wB9L: new Map([['recVEH00000000001', { reference: REF, type: 'car', brand: 'Peugeot', model: '208', year: 2019, runs: 'Oui' }]]),
    Envois: new Map([
      ...Array.from({ length: unlocked }, (_, i) => [`recENVU000000000${i}`, {
        demande_id: 'recREQ00000000001', statut: 'Débloqué', email_partenaire: `t${i}@exemple.fr`, lien: `L${i}`.padEnd(32, 'x'),
        partenaire: [`recPAR000000000${i}`], debloque_le: '2026-12-08T10:00:00Z',
      }]),
      ...Array.from({ length: sent }, (_, i) => [`recENVS000000000${i}`, {
        demande_id: 'recREQ00000000001', statut: 'Envoyé', email_partenaire: `s${i}@exemple.fr`, lien: `S${i}`.padEnd(32, 'x'),
      }]),
    ]),
    Partenaires: new Map([['recPAR0000000000', { prenom_contact: 'Julien' }]]),
  };
  const writes = [];
  function match(formula) {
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
        const pick = async () => [...rows.entries()].filter(([, f]) => match(filterByFormula)(f))
          .slice(0, maxRecords || Infinity).map(([id, f]) => ({ id, fields: { ...f } }));
        return { firstPage: pick, all: pick };
      },
      find: async (id) => {
        if (!rows.has(id)) throw new Error('NOT_FOUND');
        return { id, fields: { ...rows.get(id) } };
      },
      update: async (id, fields) => {
        if (!logField && 'modifications' in fields) throw new Error('Unknown field name: "modifications"');
        writes.push({ table: name, id, fields });
        rows.set(id, { ...rows.get(id), ...fields });
        return { id, fields: rows.get(id) };
      },
    };
  };
  const mails = [];
  const resend = { emails: { send: async (mail) => { mails.push(mail); return { error: null }; } } };
  return { tables, base, resend, mails, writes };
}

async function serve(world, { now = NOW , lockAfterUnlock = false } = {}) {
  const timers = [];
  const edits = createRequestEdits({
    base: world.base, resend: world.resend, logger: silent,
    requestAccessKey: (ref) => (ref === REF ? KEY : null),
    clock: () => now,
    schedule: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    cancel: () => {},
    lockAfterUnlock,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/requests', edits.router);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/api/requests`;
  const patch = async (body, key = KEY, ref = REF) => {
    const res = await fetch(`${url}/${ref}?k=${key}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { edits, timers, patch, close: () => new Promise(r => server.close(r)) };
}

// ---------- Accès et refus ----------

test('clé absente ou fausse : refusé, rien n’est écrit', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    const r = await s.patch({ section: 'contact', values: { phone: '0692 11 22 33' } }, 'x'.repeat(32));
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'forbidden');
    assert.equal(world.writes.length, 0);
  } finally { await s.close(); }
});

test('champ hors liste blanche refusé (email, nom, mode d’enlèvement)', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    for (const values of [{ phone: '0692112233', email: 'x@y.fr' }, { contact_last_name: 'Autre' }]) {
      const r = await s.patch({ section: 'contact', values });
      assert.equal(r.status, 400);
      assert.equal(r.body.code, 'field');
    }
    const r = await s.patch({ section: 'housing', values: { pickup_method: 'port' } });
    assert.equal(r.body.code, 'field');
    const unknown = await s.patch({ section: 'status', values: { status: 'Completed' } });
    assert.equal(unknown.body.code, 'section');
    assert.equal(world.writes.length, 0);
  } finally { await s.close(); }
});

test('changement de pays refusé', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    const r = await s.patch({ section: 'addresses', values: { arrivalCountry: 'Martinique', arrivalCity: 'Fort-de-France' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'country');
    // Un code postal d'un autre territoire revient à changer de pays
    const other = await s.patch({ section: 'addresses', values: { arrivalPostalCode: '97200' } });
    assert.equal(other.status, 400);
    assert.match(other.body.error, /974/);
    assert.equal(world.writes.length, 0);
  } finally { await s.close(); }
});

test('nouvelle date déjà passée refusée', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    const r = await s.patch({ section: 'date', values: { flexible: false, exactDate: '2026-12-01' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'past_date');
    const reversed = await s.patch({ section: 'date', values: { flexible: true, startDate: '2027-03-01', endDate: '2027-02-01' } });
    assert.equal(reversed.status, 400);
  } finally { await s.close(); }
});

test('demande dont la date de départ est passée, ou pas encore confirmée : plus modifiable', async () => {
  assert.equal(isEditable(baseRequest(), NOW), true);
  assert.equal(isEditable(baseRequest({ moving_end_date: '2026-12-09' }), NOW), false);
  assert.equal(isEditable(baseRequest({ moving_is_flexible: false, moving_exact_date: '2026-12-10' }), NOW), true);
  assert.equal(isEditable(baseRequest({ status: 'À confirmer' }), NOW), false);
  const world = fakeWorld({ request: { moving_end_date: '2026-12-01' } });
  const s = await serve(world);
  try {
    const r = await s.patch({ section: 'contact', values: { phone: '0692112233' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'locked');
  } finally { await s.close(); }
});

test('valeurs invalides refusées', () => {
  const f = baseRequest();
  assert.throws(() => parseSection('housing', { departureFloor: 120 }, f, NOW), /entre 0 et 50/);
  assert.throws(() => parseSection('housing', { departureType: 'castle' }, f, NOW), /invalide/);
  assert.throws(() => parseSection('belongings', { volume: 'beaucoup' }, f, NOW), /Volume/);
  assert.throws(() => parseSection('contact', { phone: 'appelez-moi' }, f, NOW), /Téléphone/);
  assert.throws(() => parseSection('contact', { comment: 'x'.repeat(1001) }, f, NOW), /1000/);
  assert.throws(() => parseSection('addresses', { departurePostalCode: '97410' }, f, NOW), /métropolitaine/);
  assert.throws(() => parseSection('addresses', { departureCity: '' }, f, NOW), /remplir/);
  assert.deepEqual(parseSection('belongings', { volume: '15,5' }, f, NOW), { userEstimatedVolume: 15.5, knowsVolume: true, usedCalculator: false });
});

// ---------- Enregistrement et changements calculés ----------

test('changements calculés en français, écrits dans Airtable et dans le journal', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    const r = await s.patch({ section: 'date', values: { flexible: true, startDate: '2027-02-01', endDate: '2027-02-28' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.changes, [{
      label: 'Date de départ',
      before: 'entre le 12 janvier 2027 et le 3 février 2027',
      after: 'entre le 1er février 2027 et le 28 février 2027',
    }]);
    const row = world.tables.tblic0CaPaaKZwouK.get('recREQ00000000001');
    assert.equal(row.moving_start_date, '2027-02-01');
    assert.match(row.modifications, /^2026-12-10T09:00:00Z · Date de départ : entre le 12 janvier 2027/);

    const vol = await s.patch({ section: 'belongings', values: { volume: 15 } });
    assert.deepEqual(vol.body.changes, [{ label: 'Volume', before: '12,3 m³', after: '15 m³' }]);
    assert.equal(world.tables.tblic0CaPaaKZwouK.get('recREQ00000000001').modifications.split('\n').length, 2);

    const housing = await s.patch({ section: 'housing', values: { departureFloor: 5, departureElevator: false } });
    assert.deepEqual(housing.body.changes, [{ label: 'Logement au départ', before: 'appartement, 3e étage, avec ascenseur', after: 'appartement, 5e étage, sans ascenseur' }]);

    const vehicle = await s.patch({ section: 'vehicle', values: { id: 'recVEH00000000001', model: '208 GT', runs: false } });
    assert.deepEqual(vehicle.body.changes, [{ label: 'Véhicule', before: 'Peugeot 208, 2019, roule', after: 'Peugeot 208 GT, 2019, ne roule pas' }]);
    assert.equal(world.tables.tblVffkJ0XQx5wB9L.get('recVEH00000000001').runs, 'Non');

    // Rien ne change : rien n'est écrit
    const before = world.writes.length;
    const same = await s.patch({ section: 'contact', values: { phone: '06 12 34 56 78' } });
    assert.deepEqual(same.body.changes, []);
    assert.equal(world.writes.length, before);
  } finally { await s.close(); }
});

test('un véhicule d’une autre demande est refusé', async () => {
  const world = fakeWorld();
  world.tables.tblVffkJ0XQx5wB9L.set('recVEH00000000002', { reference: 'DM-251209-002', brand: 'Renault' });
  const s = await serve(world);
  try {
    const r = await s.patch({ section: 'vehicle', values: { id: 'recVEH00000000002', brand: 'Audi' } });
    assert.equal(r.status, 400);
    assert.equal(world.tables.tblVffkJ0XQx5wB9L.get('recVEH00000000002').brand, 'Renault');
  } finally { await s.close(); }
});

test('champ « modifications » absent : la modification est quand même enregistrée', async () => {
  const world = fakeWorld({ logField: false });
  const s = await serve(world);
  try {
    const r = await s.patch({ section: 'contact', values: { phone: '0692 11 22 33' } });
    assert.equal(r.status, 200);
    assert.equal(world.tables.tblic0CaPaaKZwouK.get('recREQ00000000001').contact_phone, '0692 11 22 33');
  } finally { await s.close(); }
});

// ---------- Emails aux transporteurs ----------

test('un seul email regroupé, aux seuls transporteurs qui ont débloqué', async () => {
  const world = fakeWorld({ unlocked: 2, sent: 1 });
  const s = await serve(world);
  try {
    await s.patch({ section: 'date', values: { flexible: true, startDate: '2027-02-01', endDate: '2027-02-28' } });
    await s.patch({ section: 'belongings', values: { volume: 15 } });
    await s.patch({ section: 'belongings', values: { volume: 18 } });
    assert.equal(s.timers.length, 1, 'un seul délai pour le lot');
    assert.equal(s.timers[0].ms, 15 * 60 * 1000);
    assert.equal(world.mails.length, 0, 'rien ne part avant la fin du délai');

    const [result] = await s.edits.flushAll();
    assert.equal(result.sent, 2);
    assert.deepEqual(world.mails.map(m => m.to).sort(), ['t0@exemple.fr', 't1@exemple.fr']);
    const mail = world.mails.find(m => m.to === 't0@exemple.fr');
    assert.equal(mail.subject, `Marie Lefèvre a mis à jour sa demande (${REF})`);
    assert.match(mail.html, /Bonjour Julien,/);
    assert.match(mail.html, /Marie Lefèvre \(DM-251209-001, Paris → Saint-Pierre\) a modifié sa demande/);
    // Avant le plus ancien, après le plus récent
    assert.match(mail.html, /line-through;">12,3 m³<\/span> &nbsp;→&nbsp; <strong[^>]*>18 m³/);
    assert.doesNotMatch(mail.html, /15 m³/);
    assert.match(mail.html, /Voir la demande à jour/);
    assert.match(mail.html, /\/debloquer\/L0x+/);
    assert.match(mail.html, /Cette mise à jour n'est pas facturée/);
    assert.equal(s.edits.pendingCount(), 0);
  } finally { await s.close(); }
});

test('valeur revenue à l’identique : la ligne disparaît, et plus rien à dire = aucun email', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    await s.patch({ section: 'contact', values: { phone: '0692 11 22 33' } });
    await s.patch({ section: 'contact', values: { phone: '06 12 34 56 78' } });
    const [result] = await s.edits.flushAll();
    assert.equal(result.sent, 0);
    assert.equal(world.mails.length, 0);
  } finally { await s.close(); }
});

test('aucun transporteur n’a débloqué : aucun email, aucun délai lancé', async () => {
  const world = fakeWorld({ unlocked: 0, sent: 2 });
  const s = await serve(world);
  try {
    const r = await s.patch({ section: 'contact', values: { phone: '0692 11 22 33' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.carriersWillBeNotified, false);
    assert.equal(s.timers.length, 0);
    await s.edits.flushAll();
    assert.equal(world.mails.length, 0);
  } finally { await s.close(); }
});

test('le délai écoulé déclenche l’envoi', async () => {
  const world = fakeWorld({ unlocked: 1, sent: 0 });
  const s = await serve(world);
  try {
    await s.patch({ section: 'contact', values: { comment: 'Portail bleu.' } });
    await s.timers[0].fn();
    await new Promise(r => setImmediate(r));
    assert.equal(world.mails.length, 1);
    assert.equal(world.mails[0].subject, `Marie Lefèvre a mis à jour sa demande (${REF})`);
  } finally { await s.close(); }
});

// ---------- Pré-remplissage de la page ----------

test('editState : valeurs pré-remplies avec la clé, rien sans', async () => {
  const world = fakeWorld();
  const s = await serve(world);
  try {
    const record = { id: 'recREQ00000000001', fields: baseRequest() };
    assert.deepEqual(await s.edits.editState(record, { hasKey: false }), { canEdit: false });
    const state = await s.edits.editState(record, { hasKey: true, carriersEngaged: 2 });
    assert.equal(state.canEdit, true);
    assert.equal(state.carriersEngaged, 2);
    assert.equal(state.values.date.startDate, '2027-01-12');
    assert.equal(state.values.belongings.volume, 12.3);
    assert.deepEqual(state.values.vehicles, [{ id: 'recVEH00000000001', type: 'car', brand: 'Peugeot', model: '208', year: 2019, runs: true }]);
    assert.equal(state.values.contact.phone, '06 12 34 56 78');
    const pending = await s.edits.editState({ id: 'x', fields: baseRequest({ status: 'À confirmer' }) }, { hasKey: true });
    assert.equal(pending.canEdit, false);
  } finally { await s.close(); }
});

test('fonctions pures : objet, fusion, date', () => {
  assert.equal(subjectFor(REF, [{ label: 'Téléphone' }]), `${REF} modifiée : téléphone`);
  assert.equal(subjectFor(REF, [{ label: 'Date de départ' }, { label: 'Volume' }, { label: 'Message' }]), `${REF} modifiée : date de départ, volume et message`);
  const m = mergeChanges(new Map(), [{ key: 'a', label: 'A', before: '1', after: '2' }]);
  mergeChanges(m, [{ key: 'a', label: 'A', before: '2', after: '3' }]);
  assert.deepEqual(m.get('a'), { key: 'a', label: 'A', before: '1', after: '3' });
  assert.equal(dateText({ moving_is_flexible: false, moving_exact_date: '2027-03-15' }), 'le 15 mars 2027');
  const mail = emails.requestUpdatedEmail({ contactFirstName: '', customerName: '<b>X</b>', reference: REF, routeShort: 'A → B', changes: [{ label: 'Volume', before: '1 m³', after: '2 m³' }], unlockUrl: 'https://d/debloquer/t' });
  assert.match(mail.html, /Bonjour,/);
  assert.match(mail.html, /&lt;b&gt;X&lt;\/b&gt;/);
});

test('demande débloquée : plus de modification', async () => {
  const world = fakeWorld({ unlocked: 1 });
  const s = await serve(world, { lockAfterUnlock: true });
  try {
    const r = await s.patch({ section: 'contact', values: { phone: '0692 11 22 33' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'unlocked');
    assert.equal(world.writes.length, 0);
    const state = await s.edits.editState({ id: 'x', fields: baseRequest() }, { hasKey: true, carriersEngaged: 1 });
    assert.deepEqual(state, { canEdit: false });
  } finally { await s.close(); }
});
