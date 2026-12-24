// Copie à l'équipe des emails envoyés aux partenaires (LEAD_PARTNER_COPY_EMAILS, adresses séparées
// par des virgules). Le lien de déblocage y est remplacé par la version en lecture seule (?copie=1) :
// l'équipe voit exactement l'email, sans pouvoir débloquer à la place du partenaire.
const SENDER = 'Dodomove <hello@dodomove.fr>';

function copyRecipients() {
  return String(process.env.LEAD_PARTNER_COPY_EMAILS || '').split(',').map(e => e.trim()).filter(Boolean);
}

function readOnlyLinks(html) {
  return String(html).replace(/(\/debloquer\/[A-Za-z0-9_-]{32})(?=["'<\s])/g, '$1?copie=1');
}

// Ne lève jamais d'erreur : une copie manquée ne doit pas gêner l'envoi au partenaire
async function copyToTeam(resend, { partnerName, mail, logger = console }) {
  const to = copyRecipients();
  if (!to.length) return false;
  try {
    const { error } = await resend.emails.send({
      from: SENDER, to, subject: `[Copie, envoyé à ${partnerName || 'un partenaire'}] ${mail.subject}`, html: readOnlyLinks(mail.html),
    });
    if (error) throw new Error(error.message || JSON.stringify(error));
    return true;
  } catch (error) {
    logger.error(`Copie de l'email à ${partnerName} non envoyée:`, error.message);
    return false;
  }
}

module.exports = { copyToTeam, readOnlyLinks };
