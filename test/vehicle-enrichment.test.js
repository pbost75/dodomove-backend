// Tests de l'enrichissement IA des véhicules : aucun appel réel à l'API ni à Airtable.
// Lancer : npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createVehicleEnrichment, validateEstimate, parseResponse, mergeEstimate,
  buildUserPrompt, dimensionsOrigin, isEnrichable,
} = require('../vehicle-enrichment');
const { vehicleLine } = require('../lead-dispatch');

const silent = { log() {}, warn() {}, error() {} };

const peugeot = {
  type: 'car', brand: 'Peugeot', model: '308 SW', year: 2019, sizeClass: 'compact',
  size: '440×180×150', dimensionsEstimated: true,
};
const goodRaw = {
  length_cm: 458, width_cm: 180, height_cm: 147, empty_weight_kg: 1250,
  energy: 'diesel', body_type: 'break', confidence: 'high',
};

function message(json, stop = 'end_turn') {
  return {
    stop_reason: stop,
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(json) }],
    usage: { input_tokens: 450, output_tokens: 120 },
  };
}

function fakeBase(failOptional = false) {
  const updates = [];
  const base = () => ({
    async update(id, fields) {
      if (failOptional && ('ai_notes' in fields || 'dimensions_source' in fields)) {
        const error = new Error('Unknown field name: "ai_notes"');
        error.error = 'UNKNOWN_FIELD_NAME';
        error.statusCode = 422;
        throw error;
      }
      updates.push({ id, fields });
    },
  });
  return { base, updates };
}

function fakeClient(responses) {
  const calls = [];
  return {
    calls,
    messages: {
      async create(params) {
        calls.push(params);
        const next = responses.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
}

test('parseResponse lit le JSON du bloc texte et ignore la réflexion', () => {
  assert.deepEqual(parseResponse(message(goodRaw)), goodRaw);
});

test('parseResponse rend null sur refus, réponse coupée ou JSON illisible', () => {
  assert.equal(parseResponse(message(goodRaw, 'refusal')), null);
  assert.equal(parseResponse(message(goodRaw, 'max_tokens')), null);
  assert.equal(parseResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{oups' }] }), null);
  assert.equal(parseResponse(null), null);
});

test('validateEstimate garde les valeurs plausibles et arrondit', () => {
  const e = validateEstimate({ ...goodRaw, length_cm: 458.4 }, 'car');
  assert.equal(e.length, 458);
  assert.equal(e.weight, 1250);
  assert.equal(e.energy, 'diesel');
  assert.equal(e.confidence, 'high');
});

test('validateEstimate écarte les valeurs hors bornes du type', () => {
  const e = validateEstimate({ ...goodRaw, length_cm: 900, empty_weight_kg: 5000 }, 'car');
  assert.equal(e.length, null);
  assert.equal(e.weight, null);
  assert.equal(e.width, 180);
  // Une voiture de 220 kg n'existe pas, une moto si
  assert.equal(validateEstimate({ ...goodRaw, empty_weight_kg: 220 }, 'car').weight, null);
  assert.equal(validateEstimate({ ...goodRaw, length_cm: 210, width_cm: 80, height_cm: 110, empty_weight_kg: 220 }, 'motorcycle').weight, 220);
});

test('validateEstimate : tout à null ou largeur > longueur → confiance basse', () => {
  const none = validateEstimate({ ...goodRaw, length_cm: null, width_cm: null, height_cm: null, empty_weight_kg: null }, 'car');
  assert.equal(none.confidence, 'low');
  const swapped = validateEstimate({ ...goodRaw, length_cm: 180, width_cm: 200, empty_weight_kg: null }, 'other');
  assert.equal(swapped.length, null);
  assert.equal(swapped.confidence, 'low');
});

test('validateEstimate : énergie et confiance inconnues ramenées aux valeurs sûres', () => {
  const e = validateEstimate({ ...goodRaw, energy: 'GPL', confidence: 'sure' }, 'car');
  assert.equal(e.energy, 'autre/inconnu');
  assert.equal(e.confidence, 'low');
  assert.equal(validateEstimate(null, 'car'), null);
});

test('dimensionsOrigin distingue saisie, gabarit et absence', () => {
  assert.equal(dimensionsOrigin(peugeot), 'gabarit');
  assert.equal(dimensionsOrigin({ ...peugeot, dimensionsEstimated: false }), 'saisies');
  // Ancien envoi sans drapeau : considéré comme saisi, donc jamais écrasé
  assert.equal(dimensionsOrigin({ size: '458×0×0' }), 'saisies');
  assert.equal(dimensionsOrigin({ size: '' }), null);
});

test('mergeEstimate remplace les moyennes du gabarit en confiance haute', () => {
  const { core, optional } = mergeEstimate(peugeot, validateEstimate(goodRaw, 'car'));
  assert.deepEqual(core, { length: 458, width: 180, height: 147, weight: 1250 });
  assert.equal(optional.dimensions_source, 'estimées IA');
  assert.equal(optional.energy, 'diesel');
  assert.match(optional.ai_notes, /claude-haiku-5-5\), confiance haute/);
});

test('mergeEstimate ne touche jamais aux dimensions saisies par la personne', () => {
  const typed = { ...peugeot, size: '452×179×146', dimensionsEstimated: false };
  const { core, optional } = mergeEstimate(typed, validateEstimate(goodRaw, 'car'));
  assert.deepEqual(core, { weight: 1250 });
  assert.equal(optional.dimensions_source, 'saisies');
});

test('mergeEstimate en confiance basse : rien dans les champs chiffrés', () => {
  const { core, optional } = mergeEstimate(peugeot, validateEstimate({ ...goodRaw, confidence: 'low' }, 'car'));
  assert.deepEqual(core, {});
  assert.equal(optional.dimensions_source, 'gabarit');
  assert.equal(optional.energy, undefined);
});

test('mergeEstimate en confiance moyenne : seules les valeurs valides remplacent le gabarit', () => {
  const e = validateEstimate({ ...goodRaw, height_cm: 400, confidence: 'medium' }, 'car');
  const { core } = mergeEstimate(peugeot, e);
  assert.deepEqual(core, { length: 458, width: 180, weight: 1250 });
});

test('mergeEstimate sans estimation (API en échec)', () => {
  const { core, optional } = mergeEstimate(peugeot, null);
  assert.deepEqual(core, {});
  assert.match(optional.ai_notes, /aucune estimation/);
});

test('buildUserPrompt ne transmet que le véhicule, jamais de coordonnées', () => {
  const prompt = buildUserPrompt({ ...peugeot, email: 'a@b.fr', phone: '0692000000' });
  assert.match(prompt, /"brand":"Peugeot"/);
  assert.match(prompt, /"size_class":"compacte"/);
  assert.doesNotMatch(prompt, /a@b\.fr|0692/);
});

test('isEnrichable demande au moins un modèle (ou une marque hors « autre »)', () => {
  assert.equal(isEnrichable(peugeot), true);
  assert.equal(isEnrichable({ type: 'car', brand: 'Peugeot' }), true);
  assert.equal(isEnrichable({ type: 'other', brand: 'Inconnu' }), false);
  assert.equal(isEnrichable({ type: 'boat' }), false);
});

test('start + waitFor : appel au modèle, écriture Airtable, réponse jamais bloquée', async () => {
  const { base, updates } = fakeBase();
  const client = fakeClient([message(goodRaw)]);
  const enrichment = createVehicleEnrichment({ base, client, env: { VEHICLE_ENRICH_ENABLED: 'true' }, logger: silent });
  enrichment.start('DM-091226-001', [{ recordId: 'rec1', vehicle: peugeot }]);
  assert.equal(client.calls.length, 0, 'rien ne part avant la fin de la requête en cours');
  assert.equal(await enrichment.waitFor('DM-091226-001', 1000), true);
  assert.equal(client.calls[0].model, 'claude-haiku-5-5');
  assert.equal(client.calls[0].output_config.format.type, 'json_schema');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].fields.length, 458);
  assert.equal(updates[0].fields.dimensions_source, 'estimées IA');
});

test('champs facultatifs absents : repli sur dimensions et poids seuls', async () => {
  const { base, updates } = fakeBase(true);
  const client = fakeClient([message(goodRaw), message(goodRaw)]);
  const enrichment = createVehicleEnrichment({ base, client, env: { VEHICLE_ENRICH_ENABLED: 'true' }, logger: silent });
  enrichment.start('DM-091226-002', [{ recordId: 'rec1', vehicle: peugeot }, { recordId: 'rec2', vehicle: peugeot }]);
  await enrichment.waitFor('DM-091226-002', 1000);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0].fields, { length: 458, width: 180, height: 147, weight: 1250 });
});

test('erreur API : journalisée, jamais levée, gabarit conservé', async () => {
  const { base, updates } = fakeBase();
  const client = fakeClient([new Error('timeout')]);
  const enrichment = createVehicleEnrichment({ base, client, env: { VEHICLE_ENRICH_ENABLED: 'true' }, logger: silent });
  enrichment.start('DM-091226-003', [{ recordId: 'rec1', vehicle: peugeot }]);
  assert.equal(await enrichment.waitFor('DM-091226-003', 1000), true);
  assert.deepEqual(Object.keys(updates[0].fields).sort(), ['ai_notes', 'dimensions_source']);
});

test('fonction coupée sans drapeau ou sans clé : aucun appel', async () => {
  const client = fakeClient([message(goodRaw)]);
  const off = createVehicleEnrichment({ base: fakeBase().base, env: { VEHICLE_ENRICH_ENABLED: 'false', ANTHROPIC_API_KEY: 'x' }, logger: silent });
  assert.equal(off.enabled(), false);
  const noKey = createVehicleEnrichment({ base: fakeBase().base, env: { VEHICLE_ENRICH_ENABLED: 'true' }, logger: silent });
  assert.equal(noKey.enabled(), false);
  noKey.start('DM-091226-004', [{ recordId: 'rec1', vehicle: peugeot }]);
  assert.equal(await noKey.waitFor('DM-091226-004', 10), true);
  assert.equal(client.calls.length, 0);
});

test('waitFor rend la main après le délai si le modèle traîne', async () => {
  const slow = { messages: { create: () => new Promise(resolve => setTimeout(() => resolve(message(goodRaw)), 200)) } };
  const enrichment = createVehicleEnrichment({ base: fakeBase().base, client: slow, env: { VEHICLE_ENRICH_ENABLED: 'true' }, logger: silent });
  enrichment.start('DM-091226-005', [{ recordId: 'rec1', vehicle: peugeot }]);
  assert.equal(await enrichment.waitFor('DM-091226-005', 20), false);
  assert.equal(await enrichment.waitFor('DM-091226-005', 1000), true);
});

test('résumé transporteur : estimé, gabarit et saisie bien distingués', () => {
  const fromAirtable = { type: 'car', brand: 'Peugeot', model: '308 SW', year: 2019, length: 458, width: 180, height: 147, weight: 1250, dimensions_source: 'estimées IA', energy: 'diesel' };
  const line = vehicleLine(fromAirtable);
  assert.match(line, /env\. 4,6 × 1,8 × 1,5 m \(estimation Dodomove d'après le modèle\)/);
  assert.match(line, /poids à vide estimé env\. 1\s250 kg/);
  assert.match(line, /diesel/);
  assert.match(vehicleLine(peugeot), /env\. 4,4 × 1,8 × 1,5 m \(estimation Dodomove\)/);
  assert.match(vehicleLine({ ...peugeot, dimensionsEstimated: false }), /, 4,4 × 1,8 × 1,5 m$/);
  // Table sans dimensions_source : toujours « env. »
  assert.match(vehicleLine({ type: 'car', length: 458, width: 180, height: 147 }), /env\. 4,6 × 1,8 × 1,5 m$/);
});

// Motorisation déclarée dans le formulaire (09/12/2026) : elle prime sur l'estimation IA
test('la motorisation déclarée prime sur celle estimée par l\'IA', () => {
  const { mergeEstimate: merge, buildUserPrompt: prompt } = require('../vehicle-enrichment');
  const estimate = { length: 440, width: 180, height: 150, weight: 1300, energy: 'diesel', bodyType: 'berline', confidence: 'high' };
  const vehicle = { type: 'car', brand: 'Peugeot', model: '308', energy: 'electric' };
  assert.equal(merge(vehicle, estimate).optional.energy, 'électrique');
  assert.equal(merge({ ...vehicle, energy: undefined }, estimate).optional.energy, 'diesel');
  assert.match(prompt(vehicle), /"energy":"électrique"/);
});

test('la ligne transporteur donne la motorisation', () => {
  const { vehicleLine: line } = require('../lead-dispatch');
  assert.match(line({ type: 'car', brand: 'Tesla', model: 'Model 3', energy: 'electric' }), /électrique/);
  assert.match(line({ type: 'car', brand: 'Peugeot', model: '308', energy: 'hybride rechargeable' }), /hybride rechargeable/);
});
