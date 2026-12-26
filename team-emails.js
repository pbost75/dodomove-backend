// Adresses de l'équipe (Pierre et Marin). LEAD_ALERT_EMAIL et LEAD_TEAM_EMAILS : adresses séparées par
// des virgules. Les réponses des clients et des partenaires arrivent aux mêmes personnes que les alertes.
const list = value => String(value || '').split(',').map(e => e.trim()).filter(Boolean);

function teamEmails(env = process.env) {
  const team = list(env.LEAD_TEAM_EMAILS);
  return team.length ? team : alertEmails(env);
}

function alertEmails(env = process.env) {
  const alert = list(env.LEAD_ALERT_EMAIL);
  if (alert.length) return alert;
  const team = list(env.LEAD_TEAM_EMAILS);
  return team.length ? team : ['bost.analytics@gmail.com'];
}

module.exports = { teamEmails, alertEmails };
