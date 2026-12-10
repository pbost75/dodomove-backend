// Simulation des règles d'envoi, en lecture seule : à qui partiraient les demandes, et pourquoi.
// Rien n'est envoyé ni écrit. Sert à vérifier un changement de règle ou un nouveau partenaire.
//
//   node scripts/simuler-envoi.js                 les 20 dernières demandes
//   node scripts/simuler-envoi.js DM-251204-001   une demande précise
//   node scripts/simuler-envoi.js --date 2027-01-04   en se plaçant à cette date (dates d'ouverture)
//
// Clé : AIRTABLE_SCHEMA_TOKEN (ou AIRTABLE_API_KEY) du fichier .env.

require('dotenv').config();
const Airtable = require('airtable');
const rules = require('../dispatch-rules');
const routing = require('../partner-routing');
const { requestVolume, todayInParis } = require('../lead-dispatch');

const BASE_ID = process.env.AIRTABLE_DODOMOVE_BASE_ID || 'appyuDiWXUzpy9DTT';
const REQUESTS_TABLE = 'tblic0CaPaaKZwouK';
const PARTNERS_TABLE = 'tblxIiNsmzJLho58V';
const DISPATCH_TABLE = 'tbl4SqSOzcizTjUYy';

async function main() {
  const args = process.argv.slice(2);
  const dateIndex = args.indexOf('--date');
  const today = dateIndex >= 0 ? args[dateIndex + 1] : todayInParis();
  const reference = args.find(a => /^DM-\d{6}-\d{3}$/.test(a));

  const base = new Airtable({ apiKey: process.env.AIRTABLE_SCHEMA_TOKEN || process.env.AIRTABLE_API_KEY }).base(BASE_ID);
  const [partners, sends, requests] = await Promise.all([
    base(PARTNERS_TABLE).select().all(),
    base(DISPATCH_TABLE).select({ fields: ['partenaire', 'statut', 'offerte', 'envoye_le'] }).all(),
    base(REQUESTS_TABLE).select(reference
      ? { filterByFormula: `{reference} = '${reference}'` }
      : { maxRecords: 20, sort: [{ field: 'created_at', direction: 'desc' }] }).all(),
  ]);

  const since = Date.now() - rules.rotationWindowDays * 86400 * 1000;
  const stats = { freeUsed: {}, recentSends: {} };
  sends.forEach(r => (r.fields.partenaire || []).forEach(id => {
    if (r.fields.statut === 'Débloqué' && r.fields.offerte) stats.freeUsed[id] = (stats.freeUsed[id] || 0) + 1;
    if (r.fields.envoye_le && new Date(r.fields.envoye_le).getTime() >= since) stats.recentSends[id] = (stats.recentSends[id] || 0) + 1;
  }));

  console.log(`Simulation au ${today}, ${partners.length} partenaires, ${requests.length} demande(s). Rien n'est envoyé.\n`);
  for (const request of requests) {
    const selection = routing.selectPartners({
      fields: request.fields, volume: requestVolume(request.fields), partners, stats, rules, today,
    });
    console.log(`— ${request.fields.reference || request.id}`);
    console.log(routing.explain(selection, stats));
    console.log('');
  }
}

main().catch(error => {
  console.error('Simulation en échec :', error.message);
  process.exit(1);
});
