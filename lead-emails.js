// Emails du circuit partenaires (lot 2).
// Textes provisoires : ils seront repris au lot 3 avec le guide de ton
// (kompasio/dodomove/site-web/emails/TON.md côté Pierre). Seul ce fichier change alors.

const NAVY = '#243163';
const CORAL = '#F47D6C';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatEuros(amount) {
  return `${Number(amount).toLocaleString("fr-FR")}\u00a0€\u00a0HT`;
}

// Gabarit commun : une colonne de 560 px, tableaux pour Outlook
function layout({ preheader, title, body }) {
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7;">
<span style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;">
<tr><td style="padding:28px 28px 8px 28px;font-family:Georgia,'Roboto Slab',serif;font-size:22px;line-height:1.3;color:${NAVY};font-weight:bold;">${escapeHtml(title)}</td></tr>
<tr><td style="padding:8px 28px 28px 28px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#333333;">${body}</td></tr>
</table>
<p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#888888;margin:16px 0 0 0;">Dodomove, service de Kompasio SAS · RCS Saint-Pierre 999 521 982</p>
</td></tr></table>
</body></html>`;
}

// Salutation au prénom du contact (fiche partenaire), jamais au nom de l'entreprise
function greeting(firstName) {
  return firstName ? `Bonjour ${escapeHtml(firstName)},` : 'Bonjour,';
}

function button(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0;"><tr><td style="background:${CORAL};border-radius:6px;">
<a href="${escapeHtml(href)}" style="display:inline-block;padding:13px 22px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a>
</td></tr></table>`;
}

function rows(pairs) {
  const lines = pairs
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([label, value]) => `<tr><td style="padding:6px 12px 6px 0;color:#777777;vertical-align:top;white-space:nowrap;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#222222;">${escapeHtml(value)}</td></tr>`)
    .join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;font-family:Arial,Helvetica,sans-serif;font-size:14px;border-top:1px solid #eeeeee;margin:12px 0;">${lines}</table>`;
}

function summaryRows(summary) {
  return rows([
    ['Départ', summary.departure],
    ['Arrivée', summary.arrival],
    ['Date', summary.date],
    ['Enlèvement', summary.pickup],
    ['Livraison', summary.delivery],
    ['Motif', summary.reason],
    ['Volume', summary.volume],
    ['Objets', summary.description],
    ['Véhicules', summary.vehicles],
    ['Photos', summary.photos],
  ]);
}

function priceLine(offer) {
  if (offer.free) {
    return `Cette demande fait partie de vos demandes offertes (il vous en reste ${offer.freeRemaining}). Elle ne vous sera pas facturée.`;
  }
  return `Prix du déblocage : <strong>${escapeHtml(formatEuros(offer.amount))}</strong> (${escapeHtml(offer.categoryLabel)}), sur votre facture mensuelle.`;
}

// 1. Au partenaire : nouvelle demande, sans coordonnées
function newRequestEmail({ contactFirstName, summary, offer, recipientsCount, unlockUrl, expiresLabel }) {
  const others = recipientsCount > 1
    ? `Cette demande a été transmise à ${recipientsCount} professionnels, vous compris.`
    : 'Vous êtes le seul professionnel à recevoir cette demande.';
  const body = `<p>${greeting(contactFirstName)}</p>
<p>Un particulier cherche un transporteur pour le projet ci-dessous. Ses coordonnées s'affichent quand vous débloquez la demande.</p>
${summaryRows(summary)}
<p>${priceLine(offer)}</p>
<p>${escapeHtml(others)}</p>
${button(unlockUrl, 'Débloquer cette demande')}
<p style="font-size:13px;color:#777777;">Le bouton ouvre une page de confirmation : rien n'est débloqué ni facturé avant que vous confirmiez. Lien valable jusqu'au ${escapeHtml(expiresLabel)}.</p>`;
  return {
    subject: `Nouvelle demande : ${summary.routeShort}`,
    html: layout({ preheader: `${summary.routeShort}, ${summary.volume || summary.vehicles || ''}`, title: 'Nouvelle demande de devis', body }),
  };
}

// 2. Au partenaire : demande débloquée, coordonnées complètes (sa preuve)
function unlockedEmail({ contactFirstName, summary, contact, offer, reference, unlockUrl }) {
  const billing = offer.free
    ? 'Demande offerte, non facturée.'
    : `${formatEuros(offer.amount)} sur votre facture mensuelle.`;
  const body = `<p>${greeting(contactFirstName)}</p>
<p>Vous avez débloqué la demande ${escapeHtml(reference)}. Merci de contacter ce particulier sous 24 heures ouvrées, en vous présentant de la part de Dodomove et en citant cette référence : nous la lui avons annoncée.</p>
${rows([
    ['Nom', contact.name],
    ['Téléphone', contact.phone],
    ['Email', contact.email],
    ['Adresse de départ', contact.departureStreet],
    ['Adresse d\'arrivée', contact.arrivalStreet],
    ['Message', contact.comment],
  ])}
${summaryRows(summary)}
<p>${escapeHtml(billing)}</p>
${summary.photos ? `<p>Les photos jointes par le particulier sont sur la page de la demande : <a href="${escapeHtml(unlockUrl)}" style="color:${NAVY};font-weight:bold;">voir les photos</a>.</p>` : ''}
<p style="font-size:13px;color:#777777;">Vous pouvez revoir la demande ici : <a href="${escapeHtml(unlockUrl)}" style="color:${NAVY};">${escapeHtml(unlockUrl)}</a></p>`;
  return {
    subject: `Demande débloquée ${reference} : ${contact.name}`,
    html: layout({ preheader: `${contact.name}, ${contact.phone}`, title: 'Demande débloquée', body }),
  };
}

// Emails au particulier. Ton : site-web/emails/TON.md côté Pierre (rassurant, concret, vouvoiement)

function steps(items) {
  const lines = items.map((text, i) => `<tr><td style="padding:6px 12px 6px 0;vertical-align:top;"><span style="display:inline-block;width:24px;height:24px;line-height:24px;border-radius:12px;background:#FDECE9;color:${CORAL};font-weight:bold;font-size:13px;text-align:center;">${i + 1}</span></td><td style="padding:6px 0;color:#333333;">${text}</td></tr>`).join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;margin:8px 0 4px 0;">${lines}</table>`;
}

function subtitle(text) {
  return `<p style="font-family:Georgia,'Roboto Slab',serif;font-size:17px;font-weight:bold;color:${NAVY};margin:24px 0 4px 0;">${escapeHtml(text)}</p>`;
}

function requestRows(summary, reference) {
  return rows([
    ['Trajet', summary.routeShort],
    ['Date', summary.date],
    ['Volume', summary.volume],
    ['Véhicules', summary.vehicles],
    ['Référence', reference],
  ]);
}

function carriersLabel(count) {
  return count > 1 ? `${count} transporteurs` : 'un transporteur';
}

// 3. Au particulier, dès l'envoi aux transporteurs : demande reçue et transmise
// hasVehicle : le bloc « Complétez votre demande » propose aussi la carte grise (Pierre, 10/12)
function completeBlock(requestUrl, hasVehicle) {
  const what = hasVehicle
    ? 'Ajoutez la carte grise de votre véhicule et quelques photos de vos affaires'
    : 'Ajoutez quelques photos de vos affaires';
  return `${subtitle('Complétez votre demande')}
<p style="margin:4px 0;">${what} : les transporteurs chiffrent plus juste, et ceux que vous retiendrez auront tout sous la main. C'est sur votre page de suivi, où vous pouvez revenir à tout moment. <a href="${escapeHtml(requestUrl)}#dossier" style="color:${NAVY};font-weight:bold;">Compléter ma demande</a></p>`;
}

function requestSentEmail({ firstName, summary, reference, carriersCount, requestUrl, hasVehicle = false }) {
  const body = `<p>Bonjour ${escapeHtml(firstName)},</p>
<p>Votre demande de devis ${escapeHtml(summary.routeShort)} est bien enregistrée. Nous venons de la transmettre à <strong>${carriersLabel(carriersCount)}</strong> qui couvre${carriersCount > 1 ? 'nt' : ''} votre trajet. Jamais plus de trois : vous ne serez pas submergé d'appels.</p>
${subtitle('Ce qui va se passer')}
${steps([
    'Chaque transporteur étudie votre projet. Dès que l\'un d\'eux s\'engage à vous faire un devis, nous vous envoyons son nom par email.',
    `Il vous contacte par téléphone ou par email sous 24 h, en citant votre demande Dodomove ${escapeHtml(reference)}.`,
    'Vous comparez les devis et choisissez librement. Notre service est gratuit et sans engagement.',
  ])}
${subtitle('En attendant')}
<p style="margin:4px 0;">Décrochez aux numéros que vous ne connaissez pas ces prochains jours : l'appel peut venir de métropole comme d'outre-mer. Sans nouvelles, jetez un œil à vos courriers indésirables.</p>
${completeBlock(requestUrl, hasVehicle)}
${requestRows(summary, reference)}
${button(requestUrl, 'Suivre ma demande')}
<p style="font-size:13px;color:#777777;">Une question, une erreur dans votre demande ? Répondez simplement à cet email.</p>`;
  return {
    subject: `Votre demande de devis ${summary.routeShort} est transmise`,
    html: layout({ preheader: `${carriersLabel(carriersCount)} vous contacte${carriersCount > 1 ? 'nt' : ''} sous 24 h, jamais plus de trois.`, title: 'Votre demande est transmise', body }),
  };
}

// 4. Au particulier, à chaque déblocage : un transporteur va le contacter (décision D13)
// vehicleForDossier : « Peugeot 308 » si la demande a un véhicule et pas encore de carte grise (lot 3)
function customerNotifiedEmail({ firstName, partnerName, summary, reference, requestUrl, vehicleForDossier = '' }) {
  const dossier = vehicleForDossier
    ? `${subtitle('Préparez votre dossier')}
<p style="margin:4px 0;">Il vous demandera la carte grise de votre ${escapeHtml(vehicleForDossier)}. Ajoutez-en une photo depuis votre page de suivi : seuls les transporteurs qui ont retenu votre demande la verront. <a href="${escapeHtml(requestUrl)}#dossier" style="color:${NAVY};font-weight:bold;">Ajouter ma carte grise</a></p>`
    : '';
  const body = `<p>Bonjour ${escapeHtml(firstName)},</p>
<p><strong>${escapeHtml(partnerName)}</strong> a étudié votre projet ${escapeHtml(summary.routeShort)} et va vous contacter pour vous proposer un devis, par téléphone ou par email, dans les prochaines 24 heures ouvrées.</p>
<p>Pour le reconnaître : il se présentera de la part de Dodomove et citera votre demande ${escapeHtml(reference)}.</p>
${subtitle('Pour comparer les devis')}
<p style="margin:4px 0 8px 0;">Demandez à chaque transporteur, pour pouvoir comparer :</p>
${steps([
    'le volume qu\'il a retenu, et comment il l\'a estimé ;',
    'livraison jusqu\'à votre porte ou retrait au port ;',
    'ce que couvre l\'assurance, et pour quelle valeur ;',
    'ce qui n\'est pas compris : taxes à l\'arrivée, stockage, frais d\'attente au chargement.',
  ])}
${dossier}
${button(requestUrl, 'Suivre ma demande')}
<p style="font-size:13px;color:#777777;">Pas de nouvelles de ${escapeHtml(partnerName)} d'ici deux jours ouvrés ? Répondez à cet email, nous nous en occupons.</p>`;
  return {
    subject: `${partnerName} va vous contacter pour votre devis`,
    html: layout({ preheader: `Il citera votre demande Dodomove ${reference}.`, title: 'Un transporteur va vous contacter', body }),
  };
}

// Au transporteur qui a débloqué la demande : le particulier a ajouté sa carte grise (lot 3).
// Seuls les transporteurs qui ont débloqué reçoivent cet email.
function registrationAddedEmail({ customerFirstName, reference, unlockUrl, readLabel = '', mismatch = [], changes = [] }) {
  const lines = [];
  if (readLabel) lines.push(`<p>Lu sur la carte grise : <strong>${escapeHtml(readLabel)}</strong>.</p>`);
  if (changes.length) lines.push(`<p>La demande a été mise à jour : ${changes.map(escapeHtml).join(' ; ')}.</p>`);
  if (mismatch.length) lines.push(`<p style="color:#b91c1c;"><strong>À vérifier avec le particulier :</strong> ${mismatch.map(escapeHtml).join(' ; ')}. La demande n'a pas été modifiée.</p>`);
  const body = `<p>Bonjour,</p>
<p>${escapeHtml(customerFirstName)} a ajouté la carte grise de son véhicule à la demande ${escapeHtml(reference)}.</p>
${lines.join('\n')}
${button(unlockUrl, 'Voir la carte grise')}
<p style="font-size:13px;color:#777777;">Le lien du fichier expire au bout de quelques heures : rouvrez la page de la demande pour l'afficher à nouveau. Gardez ce document pour la réservation, il ne sert à rien d'autre.</p>`;
  return {
    subject: `${customerFirstName} a ajouté sa carte grise (${reference})`,
    html: layout({ preheader: readLabel || 'Le document est sur la page de la demande.', title: 'Carte grise ajoutée', body }),
  };
}

// Au transporteur qui a débloqué la demande : le particulier a modifié sa demande (page de suivi).
// Un seul email par tranche de 15 minutes, seulement ce qui change (request-edits.js).
// Maquette : kompasio/dodomove/site-web/emails/maquettes-2026-12/08-partenaire-demande-mise-a-jour.html
function requestUpdatedEmail({ contactFirstName, customerName, reference, routeShort, changes, unlockUrl }) {
  const cell = 'padding:10px 0;border-top:1px solid #E5E7EB;';
  const lines = changes.map(c => `<tr><td style="${cell}font-size:14px;color:#6B7280;vertical-align:top;width:34%;">${escapeHtml(c.label)}</td>
<td style="${cell}font-size:15px;color:#252525;"><span style="color:#6B7280;text-decoration:line-through;">${escapeHtml(c.before)}</span> &nbsp;→&nbsp; <strong style="color:${NAVY};">${escapeHtml(c.after)}</strong></td></tr>`).join('');
  const body = `<p style="margin:0 0 14px 0;">${greeting(contactFirstName)}</p>
<p style="margin:0 0 14px 0;">${escapeHtml(customerName)} (${escapeHtml(reference)}, ${escapeHtml(routeShort)}) a modifié sa demande. Ce qui change :</p>
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="font-family:Arial,Helvetica,sans-serif;margin:4px 0 8px 0;border-bottom:1px solid #E5E7EB;">${lines}</table>
${button(unlockUrl, 'Voir la demande à jour')}
<p style="margin:0 0 8px 0;font-size:13px;line-height:1.55;color:#6B7280;">Vous recevez cet email parce que vous avez débloqué cette demande. Cette mise à jour n'est pas facturée.</p>`;
  const preheader = changes.map(c => `${c.label} : ${c.after}`).join(', ');
  return {
    subject: `${reference} modifiée`,
    html: layout({ preheader, title: 'Demande mise à jour', body }),
  };
}

// 5. Au particulier : aucun transporteur partenaire sur ce trajet pour l'instant
function noCarrierEmail({ firstName, summary, reference }) {
  const body = `<p>Bonjour ${escapeHtml(firstName)},</p>
<p>Merci pour votre demande de devis ${escapeHtml(summary.routeShort)}. Nous préférons vous le dire tout de suite : aucun de nos transporteurs partenaires ne couvre encore ce trajet ou ces prestations. Votre demande n'a donc été transmise à personne, et personne ne vous appellera de notre part.</p>
<p>Nous la gardons de côté : si un transporteur vérifié couvre bientôt votre trajet, nous vous écrirons avant de la lui transmettre.</p>
${requestRows(summary, reference)}
<p style="font-size:13px;color:#777777;">Vous préférez que nous supprimions votre demande ? Répondez simplement à cet email.</p>`;
  return {
    subject: `Votre demande ${summary.routeShort} : pas encore de transporteur sur ce trajet`,
    html: layout({ preheader: 'Votre demande n\'a été transmise à personne. Nous vous expliquons.', title: 'Pas encore de transporteur sur ce trajet', body }),
  };
}

// 0. Au particulier, juste après le formulaire : confirmer son adresse email.
// Rien ne part chez les transporteurs avant ce clic (27/11/2026). Le même email sert
// aux relances (reminder 1, 2, 3 : à 24, 48 et 72 h sans confirmation), demandées par
// Pierre le 27/11 : il craint qu'on croie la demande envoyée sans avoir cliqué.
const CONFIRM_VARIANTS = {
  0: {
    subject: route => `Dernière étape : confirmez votre email pour recevoir vos devis ${route}`,
    preheader: 'Votre demande n\'est pas encore envoyée aux transporteurs. Un clic suffit.',
    title: 'Dernière étape : confirmez votre email',
    intro: route => `Votre demande de devis ${route} est enregistrée, mais <strong>elle n'est pas encore envoyée aux transporteurs</strong>. Pour qu'ils la reçoivent, confirmez que cette adresse email est bien la vôtre.`,
  },
  1: {
    subject: route => `Votre demande ${route} n'est pas encore envoyée : il manque votre confirmation`,
    preheader: 'Les transporteurs n\'ont pas reçu votre demande. Un clic suffit.',
    title: 'Votre demande attend votre confirmation',
    intro: route => `Hier, vous avez demandé des devis pour votre déménagement ${route}. <strong>Nous ne l'avons pas encore envoyée aux transporteurs</strong> : il manque la confirmation de votre adresse email.`,
  },
  2: {
    subject: route => `Rappel : vos devis ${route} ne sont pas encore demandés`,
    preheader: 'Sans votre clic, aucun transporteur ne reçoit votre demande.',
    title: 'Vos devis ne sont pas encore demandés',
    intro: route => `Il y a deux jours, vous avez rempli notre formulaire pour votre déménagement ${route}. <strong>Aucun transporteur n'a encore reçu votre demande</strong> : elle attend toujours la confirmation de votre adresse email.`,
  },
  3: {
    subject: route => `Dernier rappel : les transporteurs n'ont toujours pas reçu votre demande ${route}`,
    preheader: 'C\'est notre dernier message à ce sujet.',
    title: 'Les transporteurs n\'ont toujours pas reçu votre demande',
    intro: route => `Votre demande de devis ${route} attend votre confirmation depuis trois jours. <strong>Sans votre clic, nous ne la transmettrons à aucun transporteur</strong>, et personne ne vous appellera.`,
  },
};

function confirmRequestEmail({ firstName, summary, reference, confirmUrl, validityDays, reminder = 0 }) {
  const v = CONFIRM_VARIANTS[reminder] || CONFIRM_VARIANTS[0];
  const route = escapeHtml(summary.routeShort);
  const daysLeft = Math.max(1, validityDays - reminder);
  const closing = reminder === 3
    ? `Ce lien reste valable ${daysLeft} jours. Vous avez trouvé un transporteur ou ne déménagez plus ? Ignorez cet email : nous ne vous écrirons plus à ce sujet et aucune donnée ne sera transmise.`
    : `Ce lien est valable ${daysLeft} jours. Vous n'avez rien demandé ? Ignorez cet email : aucune donnée ne sera transmise.`;
  const body = `<p>${firstName ? `Bonjour ${escapeHtml(firstName)},` : 'Bonjour,'}</p>
<p>${v.intro(route)}</p>
${button(confirmUrl, 'Confirmer et envoyer ma demande')}
<p>Un seul clic suffit. Nous transmettons alors votre demande aux transporteurs qui couvrent votre trajet, trois au plus, et ceux qui s'engagent vous contactent sous 24 h.</p>
<p style="font-size:13px;color:#555555;">Pourquoi cette étape ? Elle protège nos transporteurs des fausses demandes et vous garantit que leurs devis arrivent à la bonne adresse.</p>
${requestRows(summary, reference)}
<p style="font-size:13px;color:#777777;">${closing}</p>`;
  return {
    subject: v.subject(summary.routeShort),
    html: layout({ preheader: v.preheader, title: v.title, body }),
  };
}

// 7. Au particulier : lien « Terminer plus tard » (drafts.js). Pas de prénom : il n'est pas
// encore connu. Spec : kompasio/dodomove/site-web/fonction-reprise/SPEC.md, § 3.
function resumeDraftEmail({ route, dateLabel, stepNumber, stepTotal, resumeUrl, eraseUrl, expiresLabel, expiresShort }) {
  const left = Math.max(1, Number(stepTotal) - Number(stepNumber));
  const leftText = left > 1 ? `Il reste ${left} questions` : 'Il reste une question';
  const body = `<p>Bonjour,</p>
<p>Vos réponses sont gardées. ${leftText} pour recevoir jusqu'à trois devis de transporteurs.</p>
${rows([
    ['Trajet', route],
    ['Date', dateLabel],
    ['Où vous en êtes', `Étape ${stepNumber} sur ${stepTotal}`],
  ])}
${button(resumeUrl, 'Reprendre ma demande')}
<p style="font-size:13px;color:#777777;margin:0 0 8px 0;">Le lien marche sur téléphone comme sur ordinateur, jusqu'au ${escapeHtml(expiresLabel)}. Ensuite, vos réponses sont effacées.</p>
<p style="font-size:13px;color:#777777;margin:0;">Ce n'est pas vous ? Ignorez cet email. <a href="${escapeHtml(eraseUrl)}" style="color:#777777;">Effacer mes réponses maintenant</a></p>`;
  return {
    subject: route ? `Votre demande ${route} vous attend` : 'Votre demande de devis Dodomove vous attend',
    html: layout({ preheader: `Vos réponses sont gardées jusqu'au ${expiresShort}. ${leftText}.`, title: 'Reprenez votre demande', body }),
  };
}

// 6. Interne : aucun partenaire éligible, ou envoi en échec
function adminAlertEmail({ title, reference, details }) {
  const body = `<p>Demande ${escapeHtml(reference)}.</p><p>${escapeHtml(details)}</p>`;
  return {
    subject: `[Dodomove] ${title} : ${reference}`,
    html: layout({ preheader: title, title, body }),
  };
}

module.exports = {
  escapeHtml,
  confirmRequestEmail,
  newRequestEmail,
  unlockedEmail,
  requestSentEmail,
  customerNotifiedEmail,
  registrationAddedEmail,
  requestUpdatedEmail,
  noCarrierEmail,
  adminAlertEmail,
  resumeDraftEmail,
};
