const test = require('node:test');
const assert = require('node:assert/strict');
const { subscribers, waveOf } = require('../scripts/annonce-liste-attente');
const { dueReviews } = require('../scripts/demande-avis');
const emails = require('../lead-emails');
const { waitlistLaunchEmail, reviewRequestEmail } = emails;

test('waiting list: one line per person, latest sign-up, template rows ignored', () => {
  const csv = '"<span class=""x"">Email</span>",Post,"Submitted on"\n"A@b.fr","Accueil","juin 2, 2026 8:00"\na@b.fr,"Envoyer une voiture à la Réunion","juillet 3, 2026 8:00"\n{email},Accueil,"mai 1, 2026 8:00"\n';
  const list = subscribers([csv]);
  assert.deepEqual(list, [{ email: 'a@b.fr', day: '2026-07-03', vehicle: true }]);
  assert.equal(waveOf(list[0]), 1);
});

test('review request: everyone once, 10 to 45 days after the first unlock, never tests', () => {
  const now = Date.parse('2027-02-01T00:00:00Z');
  const send = (id, day, extra) => ({ demande_id: id, statut: 'Débloqué', debloque_le: `2027-01-${day}T00:00:00Z`, ...extra });
  const request = (id, email, extra) => ({ id, fields: { contact_email: email, ...extra } });
  const due = dueReviews({
    now,
    sends: [send('a', '10'), send('b', '29'), send('c', '10', { test: true }), send('d', '10'), send('e', '11')],
    requests: [request('a', 'a@x.fr'), request('b', 'b@x.fr'), request('c', 'c@x.fr'), request('d', 'd@x.fr', { avis_demande_le: '2027-01-25' }), request('e', 'A@x.fr')],
  });
  assert.deepEqual(due.map(r => r.id), ['a']);
});

test('outreach emails stay honest: no more than three carriers, no sorting by satisfaction', () => {
  assert.match(waitlistLaunchEmail({ vehicle: true }).html, /Trois au plus, dans les trois jours/);
  assert.match(reviewRequestEmail({ firstName: 'Camille', routeShort: 'Paris → Saint-Denis' }).html, /bon ou mauvais/);
});

test('aucun email ne demande de citer la référence pendant l\'appel', () => {
  const summary = { routeShort: 'Paris → Saint-Denis' };
  for (const mail of [
    emails.requestSentEmail({ firstName: 'Léa', summary, carriersCount: 2, requestUrl: 'https://x.test' }),
    emails.customerNotifiedEmail({ firstName: 'Léa', partnerName: 'Alizés', summary, requestUrl: 'https://x.test' }),
  ]) assert.doesNotMatch(mail.html, /votre référence|undefined/);
});

test('réponses et alertes : toute l\'équipe, sinon Pierre', () => {
  const { alertEmails, teamEmails } = require('../team-emails');
  assert.deepEqual(alertEmails({ LEAD_TEAM_EMAILS: 'a@x.fr, b@x.fr' }), ['a@x.fr', 'b@x.fr']);
  assert.deepEqual(teamEmails({ LEAD_ALERT_EMAIL: 'a@x.fr' }), ['a@x.fr']);
  assert.equal(alertEmails({}).length, 1);
});
