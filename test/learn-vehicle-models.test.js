// Boucle d'apprentissage des modèles (scripts/vehicle-models-learning.js), IA simulée.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../scripts/vehicle-models-learning');

const seed = {
  car: { Peugeot: ['308', '3008', '308 SW', '208'], Renault: ['Clio', 'Captur', 'Mégane'] },
  moto: { Yamaha: ['TMAX', 'MT-07'] },
  van: {}, quad: {},
};
const learned = { models: { car: { Renault: [{ name: 'Rafale', addedAt: '2026-11-30' }] } }, corrections: [{ category: 'car', brand: 'Peugeot', typed: '308 gt', model: '308' }] };

const records = [
  { type: 'car', brand: 'Peugeot', model: '308', reference: 'DM-1' }, // connu
  { type: 'car', brand: 'peugeot', model: '308sw', reference: 'DM-2' }, // connu (écriture différente)
  { type: 'car', brand: 'Renault', model: 'rafale', reference: 'DM-3' }, // déjà appris
  { type: 'car', brand: 'Peugeot', model: '308 GT', reference: 'DM-4' }, // faute déjà rattachée
  { type: 'car', brand: 'Renault', model: 'Cleo', reference: 'DM-5' }, // faute
  { type: 'car', brand: 'Renault', model: 'cleo', reference: 'DM-6' },
  { type: 'car', brand: 'Renault', model: 'Austral', reference: 'DM-7' }, // nouveau
  { type: 'scooter', brand: 'Yamaha', model: 'XMAX 125', reference: 'DM-8' }, // nouveau, deux-roues
  { type: 'car', brand: 'Zorglub', model: 'X1', reference: 'DM-9' }, // marque inconnue
  { type: 'boat', brand: 'Bénéteau', model: 'Flyer 6', reference: 'DM-10' }, // pas de liste
  { type: 'car', brand: 'Peugeot', model: '', reference: 'DM-11' }, // incomplet
];

test('candidats : seuls les modèles absents de la liste, regroupés', () => {
  const index = L.buildIndex(seed, learned);
  const { candidates, unknownBrands, skipped } = L.collectCandidates(records, index, learned.corrections);
  const typed = candidates.map(c => `${c.brand}:${c.typed}:${c.count}`);
  assert.deepEqual(typed.sort(), ['Renault:Austral:1', 'Renault:Cleo:2', 'Yamaha:XMAX 125:1'].sort());
  assert.equal(candidates.find(c => c.typed === 'Cleo').closest[0], 'Clio');
  assert.equal(candidates.find(c => c.typed === 'XMAX 125').category, 'moto');
  assert.deepEqual(unknownBrands.map(u => u.brand), ['Zorglub']);
  assert.equal(skipped, 2);
});

// IA simulée : réponses toutes faites selon le modèle tapé
const answers = {
  Cleo: { exists: true, same_as_known: 'Clio', canonical: 'Clio', confidence: 'high', note: 'Faute de frappe de Clio.' },
  Austral: { exists: true, same_as_known: null, canonical: 'Austral', confidence: 'high', note: 'SUV Renault depuis 2022.' },
  'XMAX 125': { exists: true, same_as_known: null, canonical: 'XMAX 125', confidence: 'medium', note: 'Scooter Yamaha.' },
};
const fakeClient = {
  calls: [],
  messages: {
    async create(request) {
      fakeClient.calls.push(request);
      const typed = JSON.parse(request.messages[0].content.split('\n')[1]).typed_model;
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answers[typed]) }] };
    },
  },
};

test('certification : ajout d\'office si sûr, faute rattachée, doute en revue', async () => {
  const index = L.buildIndex(seed, learned);
  const { candidates } = L.collectCandidates(records, index, learned.corrections);
  const results = await L.certifyAll(candidates, { client: fakeClient, model: 'test', logger: { error() {} } });
  assert.equal(fakeClient.calls.length, 3);
  assert.equal(fakeClient.calls[0].output_config.format.type, 'json_schema');
  const decisions = results.map(({ candidate, cert }) => ({
    candidate, decision: L.decide(candidate, cert, L.findBrand(index, candidate.category, candidate.brand).models),
  }));
  const by = typed => decisions.find(d => d.candidate.typed === typed).decision;
  assert.equal(by('Cleo').action, 'correct');
  assert.equal(by('Cleo').name, 'Clio');
  assert.equal(by('Austral').action, 'add');
  assert.equal(by('XMAX 125').action, 'review');

  const { learned: next, added, corrected } = L.applyDecisions(learned, decisions, '2026-12-31');
  assert.equal(added, 1);
  assert.equal(corrected, 1);
  assert.deepEqual(next.models.car.Renault.map(m => m.name), ['Rafale', 'Austral']);
  assert.match(next.models.car.Renault[1].reason, /confiance haute/);
  assert.equal(next.lastRunAt, '2026-12-31');
  assert.equal(learned.models.car.Renault.length, 1, 'le fichier d\'origine n\'est pas modifié');

  const md = L.reviewMarkdown({ date: '2026-12-31', since: '2026-12-01', recordsCount: 11, decisions, unknownBrands: [] });
  assert.match(md, /- \[ \] moto \| Yamaha \| XMAX 125 \|/);
  assert.match(md, /« Cleo » \(2 demandes\) → Clio/);
});

test('garde-fous de la décision', () => {
  const known = new Map([['clio', 'Clio'], ['captur', 'Captur']]);
  const c = { typed: 'Clioo', closest: ['Clio'] };
  // Pas de réponse : revue
  assert.equal(L.decide(c, null, known).action, 'review');
  // Nom canonique déjà connu : rattachement, pas d'ajout
  assert.equal(L.decide(c, { exists: true, sameAsKnown: null, canonical: 'CLIO', confidence: 'high', note: '' }, known).action, 'correct');
  // Nom à une lettre d'un modèle connu, même si l'IA est sûre : revue
  assert.equal(L.decide(c, { exists: true, sameAsKnown: null, canonical: 'Captus', confidence: 'high', note: '' }, known).action, 'review');
  // Inexistant : revue
  assert.equal(L.decide(c, { exists: false, sameAsKnown: null, canonical: null, confidence: 'high', note: '' }, known).action, 'review');
});

test('réponse IA invalide ou hors liste ignorée', () => {
  const cand = { closest: ['Clio'] };
  assert.equal(L.parseCertification({ stop_reason: 'max_tokens', content: [] }, cand), null);
  assert.equal(L.parseCertification({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'oops' }] }, cand), null);
  const cert = L.parseCertification({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ exists: true, same_as_known: 'Golf', canonical: 'X', confidence: 'sure', note: 'n' }) }] }, cand);
  assert.equal(cert.sameAsKnown, null, 'un modèle hors de la liste proposée n\'est pas accepté');
  assert.equal(cert.confidence, 'low');
});

test('revue validée par Pierre : seules les lignes cochées', () => {
  const md = [
    '- [x] car | Renault | Austral | tapé « austral »',
    '- [ ] car | Renault | Rafale X | tapé',
    '- [X] moto | Yamaha | XMAX 125 | tapé',
    '- [x] bateau | Bénéteau | Flyer | catégorie inconnue',
  ].join('\n');
  const approved = L.parseApprovedLines(md);
  assert.deepEqual(approved, [
    { category: 'car', brand: 'Renault', name: 'Austral' },
    { category: 'moto', brand: 'Yamaha', name: 'XMAX 125' },
  ]);
  const { learned: next, added } = L.applyApproved(learned, approved, '2027-01-02', 'revue.md');
  assert.equal(added, 2);
  assert.match(next.models.moto.Yamaha[0].reason, /validé par Pierre/);
  assert.equal(next.lastRunAt, null);
});
