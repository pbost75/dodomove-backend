#!/usr/bin/env node
// Annonce de l'ouverture aux inscrits de la liste d'attente. SIMULATION par défaut : rien ne part.
//   node scripts/annonce-liste-attente.js <dossier des CSV Breakdance> [autres adresses.csv]
//   ... --vague 1            inscrits depuis le 01/07/2026 (projet encore probable) ; --vague 2 : les autres
//   ... --test moi@exemple.fr   envoie les deux versions à cette seule adresse
//   ... --envoyer            envoi réel (clé RESEND_API_KEY : railway run node scripts/...)
// Les adresses restent dans les CSV (données personnelles, hors dépôt). Un journal « envoyes.txt » posé
// à côté empêche d'écrire deux fois à la même personne. Ceux qui ont déjà fait une demande sont sautés.

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { waitlistLaunchEmail } = require('../lead-emails');

const RECENT_SINCE = '2026-07-01';
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

function parseCsv(text) {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows[rows.length - 1].push(cell); cell = ''; } else if (c === '\n') { rows[rows.length - 1].push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); } else cell += c;
  }
  if (cell || rows[rows.length - 1].length) rows[rows.length - 1].push(cell);
  return rows.filter(r => r.length > 1);
}

function toIsoDay(label) {
  const iso = String(label).match(/\d{4}-\d{2}-\d{2}/);
  if (iso) return iso[0];
  const m = String(label).match(/^(\S+) (\d+),? ?(\d{4})/);
  return m && MONTHS.includes(m[1]) ? `${m[3]}-${String(MONTHS.indexOf(m[1]) + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
}

// Une ligne par personne, à sa dernière inscription
function subscribers(csvTexts) {
  const people = new Map();
  csvTexts.forEach(text => {
    const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ''));
    const post = header.indexOf('Post');
    const date = header.indexOf('Submitted on');
    rows.forEach(row => {
      const email = (row.find(v => /^[^@\s{}]+@[^@\s{}]+\.[a-z]{2,}$/i.test(v.trim())) || '').trim().toLowerCase();
      if (!email) return;
      const day = toIsoDay(row[date]);
      const known = people.get(email);
      const vehicle = /voiture/i.test(row[post] || '');
      if (!known || day > known.day) people.set(email, { email, day, vehicle });
    });
  });
  return [...people.values()].sort((a, b) => b.day.localeCompare(a.day));
}

const waveOf = person => (person.day >= RECENT_SINCE ? 1 : 2);

async function main() {
  const args = process.argv.slice(2);
  const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const { Resend } = require('resend');
  const send = async (to, mail) => {
    const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
      from: 'Pierre et Marin, Dodomove <hello@dodomove.fr>', to, reply_to: 'hello@dodomove.fr', ...mail,
      headers: { 'List-Unsubscribe': '<mailto:hello@dodomove.fr?subject=supprimer>' },
    });
    if (error) throw new Error(error.message || JSON.stringify(error));
  };
  if (option('--test')) {
    for (const v of [{ vehicle: true }, { vehicle: false }, { vehicle: false, older: true }]) await send(option('--test'), waitlistLaunchEmail(v));
    return console.log(`3 versions envoyées à ${option('--test')}`);
  }

  const skipNext = new Set(['--vague', '--test'].map(n => args.indexOf(n) + 1).filter(i => i > 0));
  const files = args.filter((a, i) => !a.startsWith('--') && !skipNext.has(i))
    .flatMap(f => (fs.statSync(f).isDirectory() ? fs.readdirSync(f).filter(n => n.endsWith('.csv')).map(n => path.join(f, n)) : [f]));
  if (!files.length) throw new Error('Indiquer le dossier des CSV');
  const log = path.join(path.dirname(files[0]), 'envoyes.txt');
  const done = new Set(fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : []);

  const Airtable = require('airtable');
  const base = new Airtable({ apiKey: process.env.AIRTABLE_SCHEMA_TOKEN || process.env.AIRTABLE_API_KEY }).base('appyuDiWXUzpy9DTT');
  const requests = await base('tblic0CaPaaKZwouK').select({ fields: ['contact_email'] }).all();
  requests.forEach(r => done.add(String(r.fields.contact_email || '').trim().toLowerCase()));

  const all = subscribers(files.map(f => fs.readFileSync(f, 'utf8')));
  const wave = Number(option('--vague')) || null;
  const list = all.filter(s => !done.has(s.email) && (!wave || waveOf(s) === wave));
  console.log(`${all.length} inscrits, ${all.filter(s => done.has(s.email)).length} déjà clients ou déjà prévenus, ${list.length} à écrire${wave ? ` (vague ${wave})` : ''}.`);
  console.log(`Vague 1 : ${list.filter(s => waveOf(s) === 1).length}, vague 2 : ${list.filter(s => waveOf(s) === 2).length} ; version voiture : ${list.filter(s => s.vehicle).length}.`);
  if (!args.includes('--envoyer')) return console.log('Simulation : rien n\'est parti. Ajouter --envoyer pour écrire vraiment.');
  if (!wave) throw new Error('Préciser --vague 1 ou --vague 2 pour un envoi réel');

  for (const person of list) {
    try {
      await send(person.email, waitlistLaunchEmail({ vehicle: person.vehicle, older: waveOf(person) === 2, count: all.length }));
      fs.appendFileSync(log, `${person.email}\n`);
    } catch (error) {
      console.error(`Échec (${person.email}) : ${error.message}`);
    }
    await new Promise(r => setTimeout(r, 700));
  }
  console.log('Envoi terminé.');
}

module.exports = { subscribers, waveOf };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
