// Règles d'envoi : chaque test reprend un cas réel des partenaires signés au 10/12/2026
// (kompasio/dodomove/docs/PARTENAIRES.md).
const test = require('node:test');
const assert = require('node:assert');
const rules = require('../dispatch-rules');
const { selectPartners, requestProfile, department, explain } = require('../partner-routing');

const ALL_VOLUMES = ['Colis et petit volume (moins de 10 m³)', 'Déménagement partiel (10 à 25 m³)', 'Déménagement complet (plus de 25 m³)'];
const MEDITERRANEE = '06, 11, 13, 30, 34, 66, 83, 84, 2A, 2B';

const PARTNERS = [
  { id: 'recLC', fields: { code: 'long-cours', nom: 'Long-Cours', email: 'lc@x.fr', statut: 'prêt', trajets: ['Métropole → Réunion'], prestations: ['Véhicules', ...ALL_VOLUMES], enlevement: ['Domicile', 'Port'], livraison: ['Port ou dépôt'], departements_metropole_exclus: MEDITERRANEE } },
  { id: 'recAL', fields: { code: 'alizes', nom: 'Alizés', email: 'al@x.fr', statut: 'prêt', trajets: ['Métropole → Réunion'], prestations: ['Véhicules', 'Colis et petit volume (moins de 10 m³)'], enlevement: ['Dépôt en agence'], livraison: ['Port ou dépôt'] } },
  { id: 'recKP', fields: { code: 'kargopei', nom: 'KargoPéi', email: 'kp@x.fr', statut: 'prêt', trajets: ['Métropole → Réunion', 'Réunion → Métropole', 'Réunion ↔ Mayotte'], prestations: ['Véhicules', ...ALL_VOLUMES], enlevement: ['Domicile', 'Port', 'Dépôt en agence'], livraison: ['Domicile', 'Port ou dépôt'] } },
  { id: 'recRD', fields: { code: 'reunion-demenagement', nom: 'Réunion Déménagement', email: 'rd@x.fr', statut: 'prêt', trajets: ['Réunion → Métropole'], prestations: ALL_VOLUMES } },
  { id: 'recST', fields: { code: 'stdm', nom: 'STDM', email: 'st@x.fr', statut: 'prêt', trajets: ['Réunion → Métropole'], prestations: ['Véhicules', 'Effets personnels'], livraison: ['Domicile', 'Port ou dépôt'] } },
  { id: 'recTC', fields: { code: 'transcausse', nom: 'Transcausse', email: 'tc@x.fr', statut: 'prêt', trajets: ['Métropole → Réunion'], prestations: ['Véhicules', 'Déménagement partiel (10 à 25 m³)', 'Déménagement complet (plus de 25 m³)'], enlevement: ['Domicile', 'Dépôt en agence'] } },
  { id: 'recIF', fields: { code: 'iftl', nom: 'IFTL', email: 'if@x.fr', statut: 'prospect', trajets: ['Métropole → Réunion'], prestations: ['Véhicules', ...ALL_VOLUMES] } },
];

const TODAY = '2027-01-04';
const fixed = () => 0.5;

function request(overrides = {}) {
  return {
    departure_country: 'France', departure_postal_code: '75011',
    arrival_country: 'Réunion', arrival_postal_code: '97400',
    has_vehicles: false, has_personal_belongings: true,
    pickup_method: 'home', delivery_method: 'port',
    ...overrides,
  };
}

function names({ fields, volume = 30, partners = PARTNERS, stats = {}, today = TODAY }) {
  return selectPartners({ fields, volume, partners, stats, rules, today, random: fixed }).chosen.map(p => p.name).sort();
}

function reasonFor(result, name) {
  return (result.skipped.find(s => s.partner.name === name) || {}).reason || null;
}

test('profil : sens, prestations, département côté Métropole', () => {
  const p = requestProfile(request({ has_vehicles: true }), 12);
  assert.strictEqual(p.route, 'Métropole → Réunion');
  assert.deepStrictEqual(p.services, ['vehicle', 'medium']);
  assert.strictEqual(p.department, '75');
  assert.strictEqual(requestProfile(request({ departure_country: 'La Réunion', departure_postal_code: '97410', arrival_country: 'France', arrival_postal_code: '13008' }), 5).department, '13');
  assert.strictEqual(department('20090'), '2A');
  assert.strictEqual(department('20200'), '2B');
  assert.strictEqual(department('97400'), null);
});

test('déménagement complet Paris → Réunion, retrait au port : Long-Cours gardé face à KargoPéi', () => {
  const result = selectPartners({ fields: request(), volume: 30, partners: PARTNERS, stats: {}, rules, today: TODAY, random: fixed });
  assert.deepStrictEqual(result.chosen.map(p => p.name).sort(), ['Long-Cours', 'Transcausse']);
  assert.match(reasonFor(result, 'KargoPéi'), /jamais avec Long-Cours/);
  assert.match(reasonFor(result, 'Alizés'), /ne fait pas : déménagement complet/);
  assert.match(reasonFor(result, 'IFTL'), /statut « prospect »/);
});

test('même demande livrée à domicile : KargoPéi (porte-à-porte), Long-Cours ne livre pas', () => {
  const result = selectPartners({ fields: request({ delivery_method: 'home' }), volume: 30, partners: PARTNERS, rules, today: TODAY, random: fixed });
  assert.deepStrictEqual(result.chosen.map(p => p.name).sort(), ['KargoPéi', 'Transcausse']);
  assert.match(reasonFor(result, 'Long-Cours'), /pas de livraison à domicile/);
});

test('livraison à domicile, retrait au port accepté : les partenaires port s\'ajoutent', () => {
  const noKP = PARTNERS.filter(p => p.id !== 'recKP');
  const home = request({ delivery_method: 'home', departure_postal_code: '44000' });
  const flexible = { ...home, delivery_port_accepted: true };
  assert.deepStrictEqual(names({ fields: home, volume: 3, partners: noKP }), []);
  assert.deepStrictEqual(names({ fields: flexible, volume: 3, partners: noKP }), ['Long-Cours']);
  assert.deepStrictEqual(names({ fields: { ...flexible, pickup_method: 'agency' }, volume: 3 }), ['Alizés', 'KargoPéi']);
  // KargoPéi livre à domicile, ce que le client préfère : il reste gardé face à Long-Cours
  assert.deepStrictEqual(names({ fields: flexible, volume: 3 }), ['KargoPéi']);
});

test('départ de Marseille : Long-Cours n\'embarque pas en Méditerranée, KargoPéi reprend', () => {
  const result = selectPartners({ fields: request({ departure_postal_code: '13008' }), volume: 30, partners: PARTNERS, rules, today: TODAY, random: fixed });
  assert.match(reasonFor(result, 'Long-Cours'), /département 13 exclu/);
  assert.deepStrictEqual(result.chosen.map(p => p.name).sort(), ['KargoPéi', 'Transcausse']);
});

test('colis déposé en agence : Alizés et KargoPéi ; Transcausse ne fait pas les colis', () => {
  const chosen = names({ fields: request({ pickup_method: 'agency' }), volume: 3 });
  assert.deepStrictEqual(chosen, ['Alizés', 'KargoPéi']);
});

test('colis enlevé à domicile : pas d\'Alizés (dépôt à dépôt seulement)', () => {
  assert.ok(!names({ fields: request(), volume: 3 }).includes('Alizés'));
});

test('Réunion → Métropole, déménagement : Réunion Déménagement, STDM, KargoPéi', () => {
  const fields = request({ departure_country: 'Réunion', departure_postal_code: '97430', arrival_country: 'France', arrival_postal_code: '69003', delivery_method: 'home' });
  assert.deepStrictEqual(names({ fields, volume: 20 }), ['KargoPéi', 'Réunion Déménagement', 'STDM']);
});

test('Réunion → Métropole, véhicule seul : STDM et KargoPéi, pas Réunion Déménagement', () => {
  const fields = request({ departure_country: 'Réunion', arrival_country: 'France', arrival_postal_code: '33000', has_vehicles: true, has_personal_belongings: false });
  assert.deepStrictEqual(names({ fields }), ['KargoPéi', 'STDM']);
});

test('Martinique, ou déménagement interne à La Réunion : personne', () => {
  assert.deepStrictEqual(names({ fields: request({ arrival_country: 'Martinique' }) }), []);
  assert.deepStrictEqual(names({ fields: request({ departure_country: 'Réunion' }) }), []);
});

test('date d\'ouverture : rien avant actif_le', () => {
  const partners = PARTNERS.map(p => (p.id === 'recKP' ? { ...p, fields: { ...p.fields, actif_le: '2027-01-11' } } : p));
  const fields = request({ delivery_method: 'home' });
  assert.ok(!names({ fields, partners }).includes('KargoPéi'));
  assert.ok(names({ fields, partners, today: '2027-01-11' }).includes('KargoPéi'));
});

test('partenaire en test : pause quand ses demandes offertes sont toutes débloquées', () => {
  const partners = PARTNERS.map(p => (p.id === 'recIF' ? { ...p, fields: { ...p.fields, statut: 'en test' } } : p));
  const fields = request({ departure_postal_code: '44000' });
  const before = selectPartners({ fields, volume: 30, partners, stats: { freeUsed: { recIF: 4 } }, rules, today: TODAY, random: fixed });
  assert.ok(before.chosen.some(p => p.name === 'IFTL') || /jamais avec/.test(reasonFor(before, 'IFTL') || ''));
  const after = selectPartners({ fields, volume: 30, partners, stats: { freeUsed: { recIF: 5 } }, rules, today: TODAY, random: fixed });
  assert.match(reasonFor(after, 'IFTL'), /épuisées/);
});

test('IFTL et Long-Cours : on garde le mieux placé (offertes restantes d\'abord)', () => {
  const partners = PARTNERS.map(p => (p.id === 'recIF' ? { ...p, fields: { ...p.fields, statut: 'en test' } } : p));
  const fields = request({ departure_postal_code: '44000' });
  // Long-Cours a fini ses 5 offertes, IFTL non : IFTL passe devant et Long-Cours est écarté
  const result = selectPartners({ fields, volume: 30, partners, stats: { freeUsed: { recLC: 5 } }, rules, today: TODAY, random: fixed });
  assert.ok(result.chosen.some(p => p.name === 'IFTL'));
  assert.match(reasonFor(result, 'Long-Cours'), /jamais avec IFTL/);
});

test('trois au plus : priorité aux offertes restantes, puis aux moins servis récemment', () => {
  const extra = [1, 2].map(i => ({ id: `recX${i}`, fields: { code: `x${i}`, nom: `X${i}`, email: `x${i}@x.fr`, statut: 'prêt', trajets: ['Réunion'], prestations: ['Effets personnels'] } }));
  const partners = [...PARTNERS, ...extra];
  const fields = request({ delivery_method: 'home' }); // KargoPéi, Transcausse, X1, X2 éligibles
  const stats = { freeUsed: { recKP: 5, recTC: 5, recX1: 5 }, recentSends: { recKP: 9, recTC: 1, recX1: 4 } };
  const result = selectPartners({ fields, volume: 30, partners, stats, rules, today: TODAY, random: fixed });
  // X2 a encore ses offertes : premier ; puis les payants les moins servis (Transcausse 1, X1 4)
  assert.deepStrictEqual(result.chosen.map(p => p.name), ['X2', 'Transcausse', 'X1']);
  assert.match(reasonFor(result, 'KargoPéi'), /3 partenaires déjà choisis/);
});

test('ancien format de ligne : territoire seul et « Effets personnels »', () => {
  const partners = [{ id: 'recOLD', fields: { nom: 'Ancien', email: 'o@x.fr', statut: 'prêt', trajets: ['Réunion'], prestations: ['Effets personnels', 'Véhicules'] } }];
  assert.deepStrictEqual(names({ fields: request({ has_vehicles: true }), partners }), ['Ancien']);
  const back = request({ departure_country: 'Réunion', arrival_country: 'France', arrival_postal_code: '31000' });
  assert.deepStrictEqual(names({ fields: back, partners }), ['Ancien']);
});

test('la trace explique chaque choix et chaque exclusion', () => {
  const result = selectPartners({ fields: request(), volume: 30, partners: PARTNERS, rules, today: TODAY, random: fixed });
  const text = explain(result);
  assert.match(text, /Métropole → Réunion, déménagement complet/);
  assert.match(text, /✓ Long-Cours/);
  assert.match(text, /✗ KargoPéi : jamais avec Long-Cours/);
});
