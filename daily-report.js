// Récap quotidien par partenaire, envoyé à Pierre et Marin (demande de Marin, call du 08/12/2026) :
// demandes envoyées et débloquées la veille et depuis le début, offertes restantes, à facturer ce mois.
// Coupé par défaut : LEAD_DAILY_REPORT_ENABLED=true. Heure : 8 h à La Réunion.
// À la main, sans rien envoyer : node daily-report.js

const rules = require('./dispatch-rules');
const emails = require('./lead-emails');

const TIME_ZONE = 'Indian/Reunion';
const SEND_AT = '08:00';
const SENDER = 'Dodomove <hello@dodomove.fr>';
const REQUESTS_TABLE = 'tblic0CaPaaKZwouK';
const PARTNERS_TABLE = process.env.AIRTABLE_PARTNERS_TABLE || 'Partenaires';
const DISPATCH_TABLE = process.env.AIRTABLE_DISPATCH_TABLE || 'Envois';

const dayOf = value => (value ? new Date(value).toLocaleDateString('sv-SE', { timeZone: TIME_ZONE }) : '');
const timeOf = date => date.toLocaleTimeString('fr-FR', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' });

// Calcul pur. `day` : jour raconté, « AAAA-MM-JJ ». Les envois de test sont ignorés.
function buildReport({ partners, sends, requests, day }) {
  const real = sends.filter(s => !s.test && s.statut !== 'Échec d\'envoi');
  const month = day.slice(0, 7);
  const rows = partners.map(({ id, fields }) => {
    const mine = real.filter(s => (s.partenaire || []).includes(id));
    const unlocked = mine.filter(s => s.statut === 'Débloqué');
    const included = Number.isFinite(Number(fields.offertes_incluses)) && fields.offertes_incluses !== undefined
      ? Number(fields.offertes_incluses) : rules.defaultFreeRequests;
    return {
      name: fields.nom || id,
      status: fields.statut || '',
      sentDay: mine.filter(s => dayOf(s.envoye_le) === day).length,
      unlockedDay: unlocked.filter(s => dayOf(s.debloque_le) === day).length,
      sentTotal: mine.length,
      unlockedTotal: unlocked.length,
      freeLeft: Math.max(0, included - unlocked.filter(s => s.offerte).length),
      dueMonth: unlocked.filter(s => !s.offerte && dayOf(s.debloque_le).startsWith(month))
        .reduce((sum, s) => sum + (Number(s.montant_ht) || 0), 0),
    };
  }).sort((a, b) => b.sentTotal - a.sentTotal || a.name.localeCompare(b.name, 'fr'));
  const ofDay = requests.filter(r => dayOf(r.created_at) === day);
  return {
    day,
    rows,
    received: ofDay.length,
    unconfirmed: ofDay.filter(r => r.status === 'À confirmer').length,
    noCarrier: ofDay.filter(r => r.status === 'Sans partenaire').length,
  };
}

function toText(report) {
  return [
    `Récap du ${report.day} : ${report.received} demande(s) reçue(s), dont ${report.unconfirmed} non confirmée(s) et ${report.noCarrier} sans partenaire.`,
    ...report.rows.map(r => `- ${r.name} (${r.status}) : veille ${r.sentDay} envoyée(s), ${r.unlockedDay} débloquée(s) ; total ${r.sentTotal} / ${r.unlockedTotal} ; offertes restantes ${r.freeLeft} ; à facturer ce mois ${r.dueMonth} € HT`),
  ].join('\n');
}

async function loadReport(base, day, isTestRequest = () => false) {
  const [partners, sends, requests] = await Promise.all([
    base(PARTNERS_TABLE).select().all(),
    base(DISPATCH_TABLE).select({ fields: ['partenaire', 'statut', 'offerte', 'envoye_le', 'debloque_le', 'montant_ht', 'test'] }).all(),
    base(REQUESTS_TABLE).select({ filterByFormula: 'IS_AFTER({created_at}, DATEADD(TODAY(), -3, \'days\'))', fields: ['created_at', 'status', 'contact_email'] }).all(),
  ]);
  return buildReport({
    partners: partners.map(p => ({ id: p.id, fields: p.fields })),
    sends: sends.map(s => s.fields),
    requests: requests.map(r => r.fields).filter(f => !isTestRequest(f)),
    day,
  });
}

function startDailyReport({ base, resend, isTestRequest, logger = console }) {
  if (process.env.LEAD_DAILY_REPORT_ENABLED !== 'true') {
    logger.log('Récap quotidien partenaires coupé (LEAD_DAILY_REPORT_ENABLED != true)');
    return null;
  }
  const to = (process.env.LEAD_TEAM_EMAILS || process.env.LEAD_ALERT_EMAIL || 'bost.analytics@gmail.com').split(',').map(e => e.trim()).filter(Boolean);
  let lastSent = '';
  return setInterval(async () => {
    const now = new Date();
    if (timeOf(now) !== SEND_AT || lastSent === dayOf(now)) return;
    lastSent = dayOf(now);
    try {
      const report = await loadReport(base, dayOf(now.getTime() - 86400 * 1000), isTestRequest);
      const { error } = await resend.emails.send({ from: SENDER, to, ...emails.dailyReportEmail(report) });
      if (error) throw new Error(error.message || JSON.stringify(error));
      logger.log(`Récap quotidien du ${report.day} envoyé`);
    } catch (error) {
      logger.error('Récap quotidien en échec:', error.message);
    }
  }, 20 * 1000);
}

module.exports = { buildReport, toText, loadReport, startDailyReport };

if (require.main === module) {
  require('dotenv').config();
  const Airtable = require('airtable');
  const base = new Airtable({ apiKey: process.env.AIRTABLE_SCHEMA_TOKEN || process.env.AIRTABLE_API_KEY }).base(process.env.AIRTABLE_BASE_ID || 'appyuDiWXUzpy9DTT');
  loadReport(base, process.argv[2] || dayOf(Date.now() - 86400 * 1000)).then(r => console.log(toText(r))).catch(e => { console.error(e.message); process.exit(1); });
}
