#!/usr/bin/env node
// Demande d'avis Trustpilot. SIMULATION par défaut ; --envoyer pour écrire vraiment (railway run node scripts/...).
// Tous les clients dont une demande a été débloquée il y a 10 à 45 jours, sans tri selon leur
// satisfaction : Trustpilot interdit de n'inviter que les clients contents.
// Un journal sur la demande (champ Airtable `avis_demande_le`, à créer) évite d'écrire deux fois.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { reviewRequestEmail } = require('../lead-emails');

const DAY = 86400 * 1000;

// Calcul pur : une demande par client, au premier déblocage
function dueReviews({ sends, requests, now = Date.now() }) {
  const first = {};
  sends.filter(s => !s.test && s.statut === 'Débloqué' && s.debloque_le).forEach(s => {
    const at = new Date(s.debloque_le).getTime();
    first[s.demande_id] = Math.min(first[s.demande_id] || Infinity, at);
  });
  const seen = new Set(requests.filter(r => r.fields.avis_demande_le).map(r => String(r.fields.contact_email).toLowerCase()));
  return requests.filter(r => {
    const age = (now - first[r.id]) / DAY;
    const email = String(r.fields.contact_email || '').toLowerCase();
    if (!(age >= 10 && age <= 45) || !email || seen.has(email)) return false;
    seen.add(email);
    return true;
  });
}

async function main() {
  const Airtable = require('airtable');
  const base = new Airtable({ apiKey: process.env.AIRTABLE_SCHEMA_TOKEN || process.env.AIRTABLE_API_KEY }).base('appyuDiWXUzpy9DTT');
  const [sends, requests] = await Promise.all([
    base('Envois').select().all(),
    base('tblic0CaPaaKZwouK').select({ filterByFormula: 'IS_AFTER({created_at}, DATEADD(TODAY(), -90, \'days\'))' }).all(),
  ]);
  const due = dueReviews({ sends: sends.map(s => s.fields), requests });
  console.log(`${due.length} client(s) à qui demander un avis : ${due.map(r => r.fields.reference).join(', ') || 'aucun'}`);
  if (!process.argv.includes('--envoyer')) return console.log('Simulation : rien n\'est parti.');
  const { Resend } = require('resend');
  const resend = new Resend(process.env.RESEND_API_KEY);
  for (const r of due) {
    const f = r.fields;
    // Noté avant l'envoi : mieux vaut un avis manqué qu'un doublon
    await base('tblic0CaPaaKZwouK').update(r.id, { avis_demande_le: new Date().toISOString() });
    const { error } = await resend.emails.send({
      from: 'Dodomove <hello@dodomove.fr>', to: f.contact_email, reply_to: 'hello@dodomove.fr',
      ...reviewRequestEmail({ firstName: f.contact_first_name, routeShort: `${f.departure_city || f.departure_country} → ${f.arrival_city || f.arrival_country}` }),
    });
    if (error) console.error(`${f.reference} : ${error.message}`);
  }
}

module.exports = { dueReviews };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
