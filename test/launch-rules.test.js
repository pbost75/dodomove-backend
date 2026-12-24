const test = require('node:test');
const assert = require('node:assert/strict');
const { selectPartners, partnerCapabilities } = require('../partner-routing');
const rules = require('../dispatch-rules');

process.env.LEAD_TEST_CUSTOMERS = 'team@example.com';
process.env.LEAD_TEAM_EMAILS = 'pierre@example.com,marin@example.com';
process.env.LEAD_PARTNER_COPY_EMAILS = 'pierre@example.com,marin@example.com';
delete process.env.LEAD_DISPATCH_ENABLED;
const { computeStats, createLeadDispatch, isTestRequest, buildSummary } = require('../lead-dispatch');
const { readOnlyLinks } = require('../partner-copies');
const { buildReport } = require('../daily-report');
const { dailyReportEmail } = require('../lead-emails');

const ALL = ['Véhicules', 'Colis et petit volume (moins de 10 m³)', 'Déménagement partiel (10 à 25 m³)', 'Déménagement complet (plus de 25 m³)'];
const row = (id, fields) => ({ id, fields: { nom: id, code: id, email: `${id}@partner.example`, statut: 'prêt', prestations: ALL, offertes_incluses: 5, ...fields } });
const OUT = 'Métropole → Réunion';
const BACK = 'Réunion → Métropole';
// Même périmètre que la table Partenaires au 24/12/2026
const PARTNERS = [
  row('alizes', { trajets: [OUT], prestations: ALL.slice(0, 2), enlevement: ['Dépôt en agence'], livraison: ['Port ou dépôt'] }),
  row('long-cours', { trajets: [OUT], enlevement: ['Domicile', 'Port', 'Dépôt en agence'], livraison: ['Port ou dépôt'], departements_metropole_exclus: '06, 13' }),
  row('kargopei', { trajets: [OUT, BACK, 'Réunion ↔ Mayotte'], statut: 'signé', actif_le: '2027-01-04' }),
  row('transcausse', { trajets: [OUT], prestations: [ALL[0], ALL[2], ALL[3]], enlevement: ['Domicile', 'Dépôt en agence'] }),
  row('reunion-demenagement', { trajets: [BACK], prestations: ALL.slice(1) }),
  row('stdm', { trajets: [BACK] }),
];
const base0 = { departure_country: 'France', departure_postal_code: '75011', arrival_country: 'Réunion', arrival_postal_code: '97410', pickup_method: 'home', delivery_method: 'home' };
const back = { departure_country: 'Réunion', departure_postal_code: '97410', arrival_country: 'France', arrival_postal_code: '69003' };
const pick = (fields, volume, extra = {}) => selectPartners({
  fields: { ...base0, ...fields }, volume, partners: PARTNERS, rules, today: '2027-01-04', random: () => 0.5,
  statuses: ['pret', 'signe'], ...extra,
});
const codes = r => r.chosen.map(p => p.code).sort();

test('a deposit at an agency reaches Alizés', () => {
  assert.deepEqual(codes(pick({ has_vehicles: true, pickup_method: 'agency' }, null, { stats: { lastAlternation: { 'long-cours|kargopei': 'kargopei' } } })), ['alizes', 'long-cours', 'transcausse']);
  assert.ok(codes(pick({ has_personal_belongings: true, pickup_method: 'agency', delivery_method: 'port' }, 3)).includes('alizes'));
  assert.ok(!codes(pick({ has_vehicles: true })).includes('alizes'));
});

test('vehicles to La Réunion alternate between KargoPéi and Long-Cours, never both', () => {
  const key = 'long-cours|kargopei';
  const afterK = pick({ has_vehicles: true }, null, { stats: { lastAlternation: { [key]: 'kargopei' } } });
  assert.deepEqual(codes(afterK), ['long-cours', 'transcausse']);
  assert.deepEqual(afterK.alternations, [{ key, code: 'long-cours' }]);
  assert.deepEqual(codes(pick({ has_vehicles: true }, null, { stats: { lastAlternation: { [key]: 'long-cours' } } })), ['kargopei', 'transcausse']);
  // Méditerranée : Long-Cours exclu, pas d'alternance à consommer
  const south = pick({ has_vehicles: true, departure_postal_code: '13001' }, null, { stats: { lastAlternation: { [key]: 'kargopei' } } });
  assert.deepEqual(codes(south), ['kargopei', 'transcausse']);
  assert.deepEqual(south.alternations, []);
});

test('door to door goes to KargoPéi, port collection to Long-Cours', () => {
  assert.deepEqual(codes(pick({ has_personal_belongings: true }, 30)), ['kargopei', 'transcausse']);
  assert.deepEqual(codes(pick({ has_personal_belongings: true, delivery_method: 'port' }, 30)), ['long-cours', 'transcausse']);
});

test('Réunion to mainland: three partners for a move, two for a vehicle', () => {
  assert.deepEqual(codes(pick({ ...back, has_personal_belongings: true }, 30)), ['kargopei', 'reunion-demenagement', 'stdm']);
  assert.deepEqual(codes(pick({ ...back, has_vehicles: true })), ['kargopei', 'stdm']);
});

test('test and real sends never share counters, last alternation is read by date', () => {
  const now = Date.parse('2027-01-10T00:00:00Z');
  const s = computeStats([
    { partenaire: ['a'], statut: 'Débloqué', offerte: true, envoye_le: '2027-01-05T00:00:00Z', alternance: 'x|y=x' },
    { partenaire: ['a'], statut: 'Débloqué', offerte: true, envoye_le: '2027-01-06T00:00:00Z', alternance: 'x|y=y', test: true },
    { partenaire: ['b'], statut: 'Envoyé', envoye_le: '2027-01-04T00:00:00Z', alternance: 'x|y=y' },
  ], { now });
  assert.deepEqual(s, { freeUsed: { a: 1 }, recentSends: { a: 1, b: 1 }, lastAlternation: { 'x|y': 'x' } });
});

test('test customers are recognised with or without an alias', () => {
  assert.equal(isTestRequest({ contact_email: 'Team+3@example.com' }), true);
  assert.equal(isTestRequest({ contact_email: 'someone@example.com' }), false);
  assert.equal(isTestRequest({}), false);
});

// Fausse base Airtable et faux Resend : circuit complet d'envoi
function setup() {
  const sent = [];
  const created = [];
  const base = table => ({
    select: () => ({ all: async () => (table === 'Partenaires' ? PARTNERS : []), firstPage: async () => [] }),
    update: async () => ({}),
    create: async rows => rows.map(r => { created.push(r.fields); return { id: `rec${created.length}`, fields: r.fields }; }),
  });
  const dispatch = createLeadDispatch({ base, resend: { emails: { send: async m => { sent.push(m); return {}; } } } });
  return { dispatch, sent, created };
}
const lead = { ...base0, reference: 'DM-270104-001', has_personal_belongings: true, userEstimatedVolume: 30, contact_first_name: 'Test' };

test('test request: dispatched while sending is off, partner emails go to the team only', async () => {
  const { dispatch, sent, created } = setup();
  const result = await dispatch.dispatchRequest('rec1', { ...lead, contact_email: 'team+1@example.com' }, []);
  assert.equal(result.sent, 2);
  assert.ok(created.every(c => c.test === true && c.email_partenaire === 'pierre@example.com'));
  assert.ok(!sent.some(m => [].concat(m.to).some(t => t.endsWith('@partner.example'))));
  assert.equal(sent.filter(m => /^\[Test, pour /.test(m.subject)).length, 2);
});

test('real request: nothing leaves while sending is off, partner plus read-only copy once it is on', async () => {
  const off = setup();
  assert.deepEqual(await off.dispatch.dispatchRequest('rec1', { ...lead, contact_email: 'someone@example.com' }, []), { sent: 0, disabled: true });
  assert.equal(off.sent.length, 0);
  process.env.LEAD_DISPATCH_ENABLED = 'true';
  try {
    const on = setup();
    await on.dispatch.dispatchRequest('rec1', { ...lead, contact_email: 'someone@example.com' }, []);
    const toPartner = on.sent.filter(m => String(m.to).endsWith('@partner.example'));
    const copies = on.sent.filter(m => m.subject.startsWith('[Copie'));
    assert.equal(toPartner.length, 1); // KargoPéi « signé » ne reçoit rien en vrai
    assert.equal(copies.length, 1);
    assert.match(copies[0].html, /\/debloquer\/[\w-]{32}\?copie=1"/);
    assert.doesNotMatch(toPartner[0].html, /copie=1/);
  } finally { delete process.env.LEAD_DISPATCH_ENABLED; }
});

test('read-only links leave everything else untouched', () => {
  const url = `https://devis.dodomove.fr/debloquer/${'a'.repeat(32)}`;
  assert.equal(readOnlyLinks(`<a href="${url}">x</a> <a href="https://b.fr">y</a>`), `<a href="${url}?copie=1">x</a> <a href="https://b.fr">y</a>`);
});

test('agency pickup is worded for the carrier', () => {
  assert.equal(buildSummary({ ...base0, pickup_method: 'agency' }, []).pickup, 'dépôt en agence par le client');
});

test('daily report counts the day, the total, the free requests left and the month due', () => {
  const report = buildReport({
    day: '2027-01-12',
    partners: [{ id: 'a', fields: { nom: 'A', statut: 'prêt', offertes_incluses: 1 } }],
    sends: [
      { partenaire: ['a'], statut: 'Débloqué', offerte: true, envoye_le: '2027-01-05T08:00:00Z', debloque_le: '2027-01-05T09:00:00Z' },
      { partenaire: ['a'], statut: 'Débloqué', montant_ht: 15, envoye_le: '2027-01-12T08:00:00Z', debloque_le: '2027-01-12T09:00:00Z' },
      { partenaire: ['a'], statut: 'Débloqué', montant_ht: 30, envoye_le: '2027-01-12T08:00:00Z', debloque_le: '2027-01-12T09:00:00Z', test: true },
    ],
    requests: [{ created_at: '2027-01-12T05:00:00Z', status: 'Transmitted' }],
  });
  assert.deepEqual(report.rows[0], { name: 'A', status: 'prêt', sentDay: 1, unlockedDay: 1, sentTotal: 2, unlockedTotal: 2, freeLeft: 0, dueMonth: 15 });
  assert.match(dailyReportEmail(report).subject, /récap du 12 janvier : 1 demande reçue/);
});

test('partner capabilities keep reading the partners table as is', () => {
  assert.equal(partnerCapabilities(PARTNERS[0], rules).pickup.has('agency'), true);
});
