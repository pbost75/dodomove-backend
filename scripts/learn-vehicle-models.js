#!/usr/bin/env node
// Boucle d'apprentissage des modèles de véhicules (demande de Pierre du 09/12/2026).
// Mode d'emploi pas à pas : kompasio/dodomove/site-web/audit-etape-vehicule/LISTE-MODELES.md.
//
//   node scripts/learn-vehicle-models.js                 passage du mois : lit les véhicules des demandes
//                                                        depuis le dernier passage, fait certifier par
//                                                        l'IA les modèles absents de la liste, ajoute ceux
//                                                        qui sont sûrs, écrit le fichier de revue
//   node scripts/learn-vehicle-models.js --dry-run       liste seulement les candidats (ni IA, ni écriture)
//   node scripts/learn-vehicle-models.js --since 2026-11-01
//   node scripts/learn-vehicle-models.js --apply-review <fichier .md>
//                                                        ajoute les lignes cochées [x] par Pierre
//   --funnel <dossier>   dépôt du formulaire (par défaut ../dodomove-funnel, à côté de ce dépôt)
//   --no-build           ne pas régénérer les fichiers du formulaire après coup
//
// Lit Airtable (lecture seule) avec AIRTABLE_SCHEMA_TOKEN ou AIRTABLE_API_KEY, et appelle l'IA avec
// ANTHROPIC_API_KEY : clés lues dans .env ou l'environnement, jamais affichées. N'écrit que dans le
// dépôt du formulaire (src/data/vehicleModels.learned.json, journal des décisions, et
// scripts/vehicle-models/revue/AAAA-MM-JJ.md). Rien n'est publié : relire, puis commiter.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const learning = require('./vehicle-models-learning');

const VEHICLES_TABLE = 'tblVffkJ0XQx5wB9L';
const BASE_ID = process.env.AIRTABLE_BASE_ID || 'appyuDiWXUzpy9DTT';
const MODEL = 'claude-haiku-5-5';

function option(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = name => process.argv.includes(name);

const today = () => new Date().toISOString().slice(0, 10);

function paths() {
  const funnel = path.resolve(option('--funnel') || path.join(__dirname, '..', '..', 'dodomove-funnel'));
  const p = {
    funnel,
    seed: path.join(funnel, 'src/data/vehicleModels.json'),
    learned: path.join(funnel, 'src/data/vehicleModels.learned.json'),
    reviewDir: path.join(funnel, 'scripts/vehicle-models/revue'),
  };
  if (!fs.existsSync(p.seed)) throw new Error(`Liste introuvable : ${p.seed} (option --funnel ?)`);
  return p;
}

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);

function writeLearned(file, learned) {
  const doc = 'Modèles appris des demandes (scripts/learn-vehicle-models.js du backend). models : ajoutés à la liste, avec la raison. corrections : fautes de frappe rattachées à un modèle connu. Repris par scripts/build-vehicle-models.mjs.';
  const { models = {}, corrections = [], lastRunAt = null } = learned;
  fs.writeFileSync(file, `${JSON.stringify({ _doc: doc, lastRunAt, models, corrections }, null, 1)}\n`);
}

function rebuild(p) {
  if (flag('--no-build')) return;
  execFileSync(process.execPath, ['--no-warnings', 'scripts/build-vehicle-models.mjs', '--learned-only'], { cwd: p.funnel, stdio: 'inherit' });
}

async function readVehicles(since) {
  const token = process.env.AIRTABLE_SCHEMA_TOKEN || process.env.AIRTABLE_API_KEY;
  if (!token) throw new Error('Clé Airtable absente (AIRTABLE_SCHEMA_TOKEN ou AIRTABLE_API_KEY dans .env)');
  const Airtable = require('airtable');
  const base = new Airtable({ apiKey: token }).base(BASE_ID);
  const records = await base(VEHICLES_TABLE).select({
    fields: ['type', 'brand', 'model', 'reference'],
    filterByFormula: `IS_AFTER(CREATED_TIME(), '${since}')`,
  }).all();
  return records.map(r => r.fields);
}

async function monthlyRun(p) {
  const seed = readJson(p.seed);
  const learned = readJson(p.learned, {});
  const fallbackSince = new Date(Date.now() - 35 * 86400000).toISOString().slice(0, 10);
  const since = option('--since') || learned.lastRunAt || fallbackSince;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error('--since attend une date AAAA-MM-JJ');

  const records = await readVehicles(since);
  const index = learning.buildIndex(seed, learned);
  const { candidates, unknownBrands, skipped } = learning.collectCandidates(records, index, learned.corrections);
  console.log(`${records.length} véhicules depuis le ${since} (${skipped} sans type, marque ou modèle) : ${candidates.length} modèle(s) absent(s) de la liste, ${unknownBrands.length} marque(s) inconnue(s).`);

  if (flag('--dry-run')) {
    for (const c of candidates) console.log(`  ${c.category} | ${c.brand} | ${c.typed} (${c.count}) ; proches : ${c.closest.slice(0, 3).join(', ')}`);
    for (const u of unknownBrands) console.log(`  marque inconnue ${u.category} | ${u.brand} : ${u.models.join(', ')}`);
    return;
  }

  let results = [];
  if (candidates.length) {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY absente (.env) : rien n\'a été écrit');
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 20000, maxRetries: 1 });
    results = await learning.certifyAll(candidates, { client, model: MODEL });
  }
  const decisions = results.map(({ candidate, cert }) => ({
    candidate,
    decision: learning.decide(candidate, cert, learning.findBrand(index, candidate.category, candidate.brand).models),
  }));
  const date = today();
  const { learned: next, added, corrected } = learning.applyDecisions(learned, decisions, date);
  writeLearned(p.learned, next);

  fs.mkdirSync(p.reviewDir, { recursive: true });
  const reviewFile = path.join(p.reviewDir, `${date}.md`);
  fs.writeFileSync(reviewFile, learning.reviewMarkdown({ date, since, recordsCount: records.length, decisions, unknownBrands }));
  const toReview = decisions.filter(d => d.decision.action === 'review').length;
  console.log(`${added} ajouté(s) d'office, ${corrected} faute(s) rattachée(s), ${toReview} à valider : ${reviewFile}`);
  if (added) rebuild(p);
}

function applyReview(p, file) {
  const markdown = fs.readFileSync(file, 'utf8');
  const approved = learning.parseApprovedLines(markdown);
  if (!approved.length) { console.log('Aucune ligne cochée [x] : rien à ajouter.'); return; }
  const learned = readJson(p.learned, {});
  const { learned: next, added } = learning.applyApproved(learned, approved, today(), path.basename(file));
  writeLearned(p.learned, next);
  console.log(`${added} modèle(s) validé(s) ajouté(s).`);
  if (added) rebuild(p);
}

async function main() {
  const p = paths();
  const reviewFile = option('--apply-review');
  if (reviewFile) applyReview(p, path.resolve(reviewFile));
  else await monthlyRun(p);
}

main().catch(error => {
  console.error(`Échec : ${error.message}`);
  process.exit(1);
});
