// Effacement des données selon les durées de conservation (spec « Terminer plus tard », § 6) :
// - brouillons expirés (30 jours après le dernier enregistrement, 7 jours sans email) : supprimés ;
// - photos des brouillons convertis : retirées un jour après l'envoi de la demande (déjà recopiées) ;
// - photos d'une demande : retirées à la date fichiers_a_effacer_le (6 mois après l'envoi) ;
// - carte grise : retirée 3 mois après son ajout (lot 3), les champs véhicule lus restent.
//
// Pas planifié par défaut. Deux façons de le lancer :
//   node scripts/retention.js            (une fois, à la main ou par une tâche cron Railway)
//   node scripts/retention.js --dry-run  (compte sans rien effacer)
// ou RETENTION_SCHEDULE_ENABLED=true sur le serveur : un passage par jour (server.js).

const DAY_MS = 24 * 3600 * 1000;

async function runRetention(drafts, { dryRun = false, logger = console, requestFiles = null } = {}) {
  const result = {};
  try {
    result.drafts = await drafts.runDraftCleanup({ dryRun });
  } catch (error) {
    logger.error('Effacement des brouillons en échec:', error.message);
    result.draftsError = error.message;
  }
  try {
    result.requestPhotos = await drafts.purgeRequestPhotos({ dryRun });
  } catch (error) {
    logger.error('Effacement des photos de demandes en échec:', error.message);
    result.requestPhotosError = error.message;
  }
  if (requestFiles) {
    try {
      result.registrations = await requestFiles.purgeRegistrations({ dryRun });
    } catch (error) {
      logger.error('Effacement des cartes grises en échec:', error.message);
      result.registrationsError = error.message;
    }
  }
  logger.log(`Conservation${dryRun ? ' (essai, rien effacé)' : ''} :`, JSON.stringify(result));
  return result;
}

function startRetentionSchedule(drafts, { logger = console, requestFiles = null } = {}) {
  if (process.env.RETENTION_SCHEDULE_ENABLED !== 'true') {
    logger.log('Effacement planifié des brouillons et photos coupé (RETENTION_SCHEDULE_ENABLED != true)');
    return null;
  }
  setTimeout(() => runRetention(drafts, { logger, requestFiles }), 5 * 60 * 1000);
  return setInterval(() => runRetention(drafts, { logger, requestFiles }), DAY_MS);
}

module.exports = { runRetention, startRetentionSchedule };

if (require.main === module) {
  require('dotenv').config();
  const Airtable = require('airtable');
  const { createDrafts } = require('../drafts');
  Airtable.configure({ apiKey: process.env.AIRTABLE_API_KEY });
  const base = Airtable.base(process.env.AIRTABLE_BASE_ID);
  const { createRequestFiles } = require('../request-files');
  const drafts = createDrafts({ base, resend: null });
  const requestFiles = createRequestFiles({ base, resend: null, requestAccessKey: () => null, upload: null });
  runRetention(drafts, { dryRun: process.argv.includes('--dry-run'), requestFiles })
    .then(result => process.exit(result.draftsError || result.requestPhotosError || result.registrationsError ? 1 : 0));
}
