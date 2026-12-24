// Emails du circuit partenaires et du particulier.
// Maquettes validées par Pierre le 10/12/2026 :
// kompasio/dodomove/site-web/emails/maquettes-2026-12/ (LISEZMOI.md, _generer.js).
// Ton : kompasio/dodomove/site-web/emails/TON.md (« dans les trois jours » côté particulier).
// Une colonne de 560 px en tableaux et styles en ligne (Gmail, Outlook), un seul bouton par email,
// lisible sans images. Tout texte qui vient des données passe par escapeHtml.

const NAVY = '#243163';
const CORAL = '#F47D6C';
const LAV = '#EDEEFF';
const LAV_PALE = '#F6F6FF';
const INK = '#252525';
const GREY = '#6B7280';
const BORDER = '#E5E7EB';
const SANS = 'Lato,Arial,Helvetica,sans-serif';
const SERIF = "'Roboto Slab',Georgia,serif";

// Illustrations du dodo, hébergées par le formulaire (dodomove-funnel, public/images/email/).
// Côté particulier seulement, une au plus par email. Largeur calculée sur les PNG d'origine.
const ILLUSTRATIONS = {
  content: { file: 'dodo-tete-content', alt: 'Le dodo de Dodomove sourit', width: 68, height: 96 },
  carton: { file: 'dodo-porte-carton', alt: 'Le dodo de Dodomove porte un carton', width: 128, height: 150 },
  telephone: { file: 'dodo-tete-telephone', alt: 'Le dodo de Dodomove au téléphone', width: 88, height: 110 },
  cargo: { file: 'dodo-cargo-proue', alt: 'Le dodo de Dodomove scrute l\'horizon à la proue d\'un cargo', width: 154, height: 150 },
  clinDoeil: { file: 'dodo-tete-clin-doeil', alt: 'Le dodo de Dodomove fait un clin d\'œil', width: 72, height: 96 },
};

function imageUrl(file) {
  return `${process.env.FUNNEL_URL || 'https://devis.dodomove.fr'}/images/email/${file}.png`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatEuros(amount) {
  return `${Number(amount).toLocaleString('fr-FR')} € HT`;
}

const FOOTERS = {
  customer: 'Vous recevez cet email parce que vous avez demandé des devis sur <a href="https://www.dodomove.fr" style="color:#6B7280;">dodomove.fr</a>.',
  waitlist: 'Vous recevez cet email parce que vous avez demandé à être prévenu de l\'ouverture sur <a href="https://www.dodomove.fr" style="color:#6B7280;">dodomove.fr</a>.',
  partner: 'Vous recevez cet email en tant que transporteur partenaire de Dodomove.',
};

// Gabarit commun. title et preheader : texte brut (échappé ici). body : HTML déjà échappé.
function layout({ preheader, title, body, illustration, audience }) {
  const illus = illustration
    ? `<tr><td align="center" style="padding:8px 24px 0 24px;"><img src="${escapeHtml(imageUrl(illustration.file))}" alt="${escapeHtml(illustration.alt)}" width="${illustration.width}" height="${illustration.height}" style="display:block;width:${illustration.width}px;height:${illustration.height}px;border:0;outline:none;text-decoration:none;font-family:${SANS};font-size:13px;color:${GREY};"></td></tr>`
    : '';
  const footerLine = FOOTERS[audience] ? `${FOOTERS[audience]}<br>` : '';
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>@media (max-width:480px){.pad{padding-left:20px!important;padding-right:20px!important}.outer{padding:12px 8px!important}}</style></head>
<body style="margin:0;padding:0;background:${LAV_PALE};">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${LAV_PALE};"><tr><td align="center" class="outer" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
<tr><td style="padding:4px 4px 14px 4px;font-family:${SERIF};font-size:22px;font-weight:bold;color:${NAVY};letter-spacing:-0.3px;">dodo<span style="color:${CORAL};">move</span></td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;border:1px solid #E4E5F5;">
${illus}
<tr><td class="pad" style="padding:${illustration ? '16px' : '32px'} 32px 4px 32px;font-family:${SERIF};font-size:24px;line-height:1.3;color:${NAVY};font-weight:bold;">${escapeHtml(title)}</td></tr>
<tr><td class="pad" style="padding:8px 32px 32px 32px;font-family:${SANS};font-size:16px;line-height:1.6;color:${INK};">${body}</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;"><tr><td style="padding:18px 8px 0 8px;font-family:${SANS};font-size:12px;line-height:1.6;color:${GREY};text-align:center;">
${footerLine}Dodomove, service de Kompasio SAS · RCS Saint-Pierre 999 521 982
</td></tr></table>
</td></tr></table>
</body></html>`;
}

// Blocs (repris de _generer.js). Arguments html : déjà échappés par l'appelant.
const p = (html, style = '') => `<p style="margin:0 0 14px 0;${style}">${html}</p>`;
const small = html => `<p style="margin:0 0 8px 0;font-size:13px;line-height:1.55;color:${GREY};">${html}</p>`;

// Salutation au prénom, jamais au nom de l'entreprise
function greeting(firstName) {
  return p(firstName ? `Bonjour ${escapeHtml(firstName)},` : 'Bonjour,');
}

// Le bouton principal, un seul par email
function button(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:22px 0 18px 0;"><tr><td align="center" style="background:${CORAL};border-radius:8px;">
<a href="${escapeHtml(href)}" style="display:block;padding:15px 20px;font-family:${SANS};font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;text-align:center;">${escapeHtml(label)}</a>
</td></tr></table>`;
}

// Carte clé / valeur. Les valeurs vides disparaissent. Valeur : texte, ou { html } déjà échappé.
function card(pairs, { bg = LAV_PALE, title } = {}) {
  const head = title ? `<tr><td colspan="2" style="padding:0 0 6px 0;font-family:${SANS};font-size:12px;font-weight:bold;letter-spacing:0.8px;text-transform:uppercase;color:${GREY};">${escapeHtml(title)}</td></tr>` : '';
  const lines = pairs
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(typeof v === 'object' && !v.html))
    .map(([k, v]) => `<tr><td style="padding:5px 12px 5px 0;color:${GREY};vertical-align:top;white-space:nowrap;font-size:14px;">${escapeHtml(k)}</td><td style="padding:5px 0;color:${INK};font-size:14px;">${typeof v === 'object' ? v.html : escapeHtml(v)}</td></tr>`)
    .join('');
  if (!lines) return '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:${bg};border-radius:12px;margin:6px 0 16px 0;"><tr><td style="padding:14px 18px;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="font-family:${SANS};">${head}${lines}</table></td></tr></table>`;
}

function steps(items) {
  const lines = items.map((t, i) => `<tr><td style="padding:6px 12px 6px 0;vertical-align:top;width:26px;"><div style="width:26px;height:26px;line-height:26px;border-radius:13px;background:#FDECE9;color:${CORAL};font-weight:bold;font-size:13px;text-align:center;font-family:${SANS};">${i + 1}</div></td><td style="padding:8px 0 6px 0;font-size:15px;line-height:1.5;color:${INK};">${t}</td></tr>`).join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="font-family:${SANS};margin:0 0 10px 0;">${lines}</table>`;
}

function h2(text) {
  return `<p style="margin:22px 0 8px 0;font-family:${SERIF};font-size:18px;font-weight:bold;color:${NAVY};">${escapeHtml(text)}</p>`;
}

// Cases à cocher du bloc « Complétez votre demande » ([titre, sous-titre] en texte)
function checklist(items) {
  return items.map(([t, sub]) => `<tr><td style="padding:8px 12px 8px 0;vertical-align:top;width:22px;"><div style="width:20px;height:20px;border:2px solid ${NAVY};border-radius:6px;background:#ffffff;"></div></td><td style="padding:8px 0;font-family:${SANS};font-size:15px;line-height:1.45;color:${INK};"><strong style="color:${NAVY};">${escapeHtml(t)}</strong><br><span style="font-size:14px;color:${GREY};">${escapeHtml(sub)}</span></td></tr>`).join('');
}

function tinted(inner, bg = LAV) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:${bg};border-radius:12px;margin:8px 0 4px 0;"><tr><td style="padding:18px 20px;font-family:${SANS};font-size:15px;line-height:1.55;color:${INK};">${inner}</td></tr></table>`;
}

// Tableau « avant → après » ({ label, before, after } en texte)
function diff(changes) {
  const cell = `padding:10px 0;border-top:1px solid ${BORDER};`;
  const lines = changes.map(c => `<tr>
<td style="${cell}font-size:14px;color:${GREY};vertical-align:top;width:34%;">${escapeHtml(c.label)}</td>
<td style="${cell}font-size:15px;color:${INK};"><span style="color:${GREY};text-decoration:line-through;">${escapeHtml(c.before)}</span> &nbsp;→&nbsp; <strong style="color:${NAVY};">${escapeHtml(c.after)}</strong></td></tr>`).join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="font-family:${SANS};margin:4px 0 8px 0;border-bottom:1px solid ${BORDER};">${lines}</table>`;
}

function pill(text, bg, color) {
  return `<span style="display:inline-block;padding:3px 10px;border-radius:999px;background:${bg};color:${color};font-size:13px;font-weight:bold;">${escapeHtml(text)}</span>`;
}

// « 25 m³ (calculateur) » → « 25 m³ » ; « non précisé » → ''
function shortVolume(volume) {
  const v = String(volume || '').replace(/\s*\(.*\)$/, '');
  return v === 'non précisé' ? '' : v;
}

function vehiclesShort(count) {
  const n = Number(count) || 0;
  if (!n) return '';
  return n > 1 ? `${n} véhicules` : '1 véhicule';
}

// « 15 mars 2027 » → « le 15 mars 2027 » ; « entre le … et le … » inchangé
function onDate(date) {
  if (!date) return '';
  return /^(entre|le|dès|du|à)\s/i.test(date) ? date : `le ${date}`;
}

// Préheader : moins de 90 caractères (TON.md)
function clip(text, max = 90) {
  const t = String(text || '');
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function carriersLabel(count) {
  return count > 1 ? `${count} transporteurs` : 'un transporteur';
}

const join = (...parts) => parts.filter(Boolean).join(', ');

// 1. Au partenaire : nouvelle demande, sans coordonnées
// summary.vehiclesCount : nombre de véhicules (buildSummary), pour l'objet « 25 m³ + 1 véhicule »
function newRequestEmail({ contactFirstName, summary, offer, recipientsCount, unlockUrl, expiresLabel }) {
  const count = Number(recipientsCount) || 1;
  const extras = [shortVolume(summary.volume), vehiclesShort(summary.vehiclesCount)].filter(Boolean).join(' + ');
  const price = offer.free
    ? `${pill(`Offerte (il vous en reste ${offer.freeRemaining})`, '#FDECE9', '#B5432F')} &nbsp;non facturée`
    : `${pill(formatEuros(offer.amount), '#FDECE9', '#B5432F')} &nbsp;sur votre facture mensuelle`;
  const others = count > 1
    ? `Envoyée à ${count} transporteurs, vous compris.`
    : 'Vous êtes le seul transporteur à la recevoir.';
  const body = `${greeting(contactFirstName)}
${p('Un particulier cherche un transporteur. Son nom et son téléphone s\'affichent quand vous débloquez la demande.')}
${card([
    ['Trajet', { html: `<strong>${escapeHtml(summary.routeShort)}</strong>` }],
    ['Date', summary.date],
    ['Volume', summary.volume],
    [Number(summary.vehiclesCount) > 1 ? 'Véhicules' : 'Véhicule', summary.vehicles],
    ['Enlèvement', join(summary.pickup, summary.departure)],
    ['Livraison', join(summary.delivery, summary.arrival)],
    ['Motif', summary.reason],
    ['Objets', summary.description],
    ['Photos', summary.photos],
  ])}
${p(price, 'margin:0 0 6px 0;font-size:15px;')}
${p(escapeHtml(others), `font-size:15px;color:${GREY};`)}
${button(unlockUrl, 'Voir et débloquer')}
${small(`Rien n'est débloqué ni facturé avant votre confirmation sur la page.${expiresLabel ? ` Lien valable jusqu'au ${escapeHtml(expiresLabel)}.` : ''}`)}`;
  const preheader = [
    summary.date ? `Départ ${onDate(summary.date)}.` : '',
    offer.free ? 'Déblocage offert.' : `Déblocage ${formatEuros(offer.amount)}.`,
    count > 1 ? `Envoyée à ${count} transporteurs.` : 'Vous seul la recevez.',
  ].filter(Boolean).join(' ');
  return {
    subject: `Nouvelle demande : ${summary.routeShort}${extras ? `, ${extras}` : ''}`,
    html: layout({ preheader: clip(preheader), title: 'Nouvelle demande', body, audience: 'partner' }),
  };
}

// 2. Au partenaire : demande débloquée, coordonnées complètes (sa preuve)
function unlockedEmail({ contactFirstName, summary, contact, offer, reference, unlockUrl }) {
  const firstName = contact.firstName || contact.name || '';
  const phoneHref = String(contact.phone || '').replace(/[^\d+]/g, '');
  const billing = offer.free
    ? 'Demande offerte, non facturée.'
    : `${formatEuros(offer.amount)} sur votre facture mensuelle.`;
  const addresses = [
    contact.departureStreet ? `Départ : ${escapeHtml(contact.departureStreet)}` : '',
    contact.arrivalStreet ? `Arrivée : ${escapeHtml(contact.arrivalStreet)}` : '',
  ].filter(Boolean).join('<br>');
  const block = [
    contact.name ? `<p style="margin:0 0 4px 0;font-family:${SERIF};font-size:20px;font-weight:bold;color:${NAVY};">${escapeHtml(contact.name)}</p>` : '',
    contact.phone ? `<p style="margin:0 0 2px 0;font-size:18px;"><a href="tel:${escapeHtml(phoneHref)}" style="color:${NAVY};font-weight:bold;text-decoration:none;">${escapeHtml(contact.phone)}</a></p>` : '',
    contact.email ? `<p style="margin:0 0 10px 0;"><a href="mailto:${escapeHtml(contact.email)}" style="color:${NAVY};">${escapeHtml(contact.email)}</a></p>` : '',
    addresses ? `<p style="margin:0;font-size:14px;color:${GREY};">${addresses}</p>` : '',
  ].filter(Boolean).join('\n');
  const body = `${greeting(contactFirstName)}
${p(`${escapeHtml(firstName || 'Le particulier')} attend votre appel <strong>sous 24 h ouvrées</strong>. Présentez-vous de la part de Dodomove et citez <strong>${escapeHtml(reference)}</strong> : nous lui avons annoncé ce numéro.`)}
${block ? tinted(block) : ''}
${card([
    ['Date', summary.date],
    ['Volume', summary.volume],
    [Number(summary.vehiclesCount) > 1 ? 'Véhicules' : 'Véhicule', summary.vehicles],
    ['Enlèvement', summary.pickup],
    ['Livraison', summary.delivery],
    ['Message', contact.comment ? `« ${contact.comment} »` : ''],
  ], { title: 'Le projet', bg: '#ffffff' })}
${button(unlockUrl, summary.photos ? 'Ouvrir la demande et ses photos' : 'Ouvrir la demande')}
${small(`${escapeHtml(billing)} Le bouton rouvre la demande à tout moment.`)}`;
  const who = firstName || 'le particulier';
  const preheader = contact.phone
    ? `Appelez ${who} sous 24 h ouvrées : ${contact.phone}.`
    : `Contactez ${who} sous 24 h ouvrées.`;
  return {
    subject: `Débloquée : ${contact.name ? `${contact.name}, ` : ''}${summary.routeShort} (${reference})`,
    html: layout({ preheader: clip(preheader), title: 'Demande débloquée', body, audience: 'partner' }),
  };
}

// 3. Au particulier, dès l'envoi aux transporteurs : demande reçue et transmise
// hasVehicle : le bloc « Complétez votre demande » propose aussi la carte grise (Pierre, 10/12).
// vehicleName : « Peugeot 308 », pour nommer la carte grise (facultatif).
function completeBlock(requestUrl, hasVehicle, vehicleName) {
  const photos = ['Quelques photos de vos affaires', 'Les gros meubles, l\'électroménager, une pièce pleine.'];
  const items = hasVehicle
    ? [[`La carte grise de votre ${vehicleName || 'véhicule'}`, 'Une photo prise au téléphone suffit.'], photos]
    : [photos];
  return tinted(`<p style="margin:0 0 4px 0;font-family:${SERIF};font-size:18px;font-weight:bold;color:${NAVY};">Complétez votre demande</p>
<p style="margin:0 0 6px 0;">Avec ${hasVehicle ? 'ces éléments' : 'des photos'}, les transporteurs chiffrent plus juste et vous posent moins de questions au téléphone.</p>
<table role="presentation" cellpadding="0" cellspacing="0" width="100%">${checklist(items)}</table>
${button(`${requestUrl}#dossier`, hasVehicle ? 'Compléter ma demande' : 'Ajouter mes photos')}
<p style="margin:0;font-size:13px;color:${GREY};">Seuls les transporteurs qui retiennent votre demande les verront.</p>`);
}

function requestSentEmail({ firstName, summary, reference, carriersCount, requestUrl, hasVehicle = false, vehicleName = '' }) {
  const many = carriersCount > 1;
  const body = `${p(`Nous l'avons envoyée à <strong>${carriersLabel(carriersCount)}</strong> qui couvre${many ? 'nt' : ''} votre trajet ${escapeHtml(summary.routeShort)}. Jamais plus de trois : pas de flot d'appels.`)}
${steps([
    'Dès qu\'un transporteur s\'engage, nous vous envoyons son nom.',
    `Il vous contacte dans les trois jours en citant votre référence <strong>${escapeHtml(reference)}</strong>.`,
    'Vous comparez et choisissez. C\'est gratuit et sans engagement.',
  ])}
${completeBlock(requestUrl, hasVehicle, vehicleName)}
${h2('En attendant')}
${p('Décrochez aux numéros inconnus ces prochains jours : l\'appel peut venir de métropole comme de La Réunion. Sans nouvelles, regardez vos courriers indésirables.', 'font-size:15px;')}
${small('Votre espace Dodomove garde tout au même endroit : suivi de la demande, photos, documents. Une question ? Répondez simplement à cet email.')}`;
  const who = many ? `${carriersCount} transporteurs l'étudient.` : 'Un transporteur l\'étudie.';
  return {
    subject: `Votre demande ${summary.routeShort} est transmise`,
    html: layout({
      preheader: `${who} ${hasVehicle ? 'Ajoutez votre carte grise et des photos.' : 'Ajoutez des photos pour des devis plus justes.'}`,
      title: firstName ? `Merci ${firstName}, votre demande est transmise` : 'Merci, votre demande est transmise',
      illustration: ILLUSTRATIONS.carton,
      body,
      audience: 'customer',
    }),
  };
}

// 4. Au particulier, à chaque déblocage : un transporteur va le contacter (décision D13)
// vehicleForDossier : « Peugeot 308 » si la demande a un véhicule et pas encore de carte grise (lot 3)
function customerNotifiedEmail({ firstName, partnerName, summary, reference, requestUrl, vehicleForDossier = '' }) {
  const name = partnerName || 'Un transporteur';
  const dossier = vehicleForDossier
    ? p(`Il vous demandera la carte grise de votre ${escapeHtml(vehicleForDossier)}. Ajoutez-la dans votre espace : il la verra tout de suite.`, 'font-size:15px;margin:14px 0 0 0;')
    : '';
  const body = `${greeting(firstName)}
${p(`<strong>${escapeHtml(name)}</strong> a étudié votre projet ${escapeHtml(summary.routeShort)}. Il vous appelle ou vous écrit <strong>sous 24 heures ouvrées</strong> pour vous proposer un devis.`)}
${tinted(`<strong style="color:${NAVY};">Pour le reconnaître</strong> : il se présente de la part de Dodomove et cite votre référence <strong>${escapeHtml(reference)}</strong>.`, LAV_PALE)}
${h2('Pour comparer les devis')}
${p('Demandez à chaque transporteur :', 'margin:0 0 6px 0;font-size:15px;')}
${steps([
    'le volume retenu, et comment il l\'a estimé ;',
    'livraison à votre porte ou retrait au port ;',
    'ce que couvre l\'assurance, et pour quelle valeur ;',
    'ce qui n\'est pas compris : taxes à l\'arrivée, stockage.',
  ])}
${dossier}
${vehicleForDossier ? button(`${requestUrl}#dossier`, 'Ajouter ma carte grise') : button(requestUrl, 'Ouvrir mon espace')}
${small('Pas de nouvelles d\'ici deux jours ouvrés ? Répondez à cet email, nous relançons le transporteur.')}`;
  return {
    subject: `${name} va vous contacter pour votre devis`,
    html: layout({
      preheader: `Sous 24 h ouvrées. Il citera votre référence ${reference}.`,
      title: `${name} va vous contacter`,
      illustration: ILLUSTRATIONS.telephone,
      body,
      audience: 'customer',
    }),
  };
}

// Lignes de correction de request-files.js (« Année : 2019 au lieu de 2018 », « Année : 2019 »)
// ou objets { label, before, after } → objets pour diff()
const FEMININE = ['marque', 'année', 'énergie'];
function toChange(change) {
  if (change && typeof change === 'object') return change;
  const text = String(change || '');
  let m = text.match(/^(.+?) : (.+) au lieu de (.+)$/);
  if (m) return { label: m[1], before: m[3], after: m[2] };
  m = text.match(/^(.+?) : (.+)$/);
  if (m) return { label: m[1], before: FEMININE.includes(m[1].toLowerCase()) ? 'non précisée' : 'non précisé', after: m[2] };
  return { label: 'Changement', before: '', after: text };
}

// Au transporteur qui a débloqué la demande : le particulier a ajouté sa carte grise (lot 3).
// Seuls les transporteurs qui ont débloqué reçoivent cet email.
function registrationAddedEmail({ customerFirstName, reference, unlockUrl, readLabel = '', mismatch = [], changes = [], contactFirstName = '', customerName = '', routeShort = '' }) {
  const who = customerName || customerFirstName || 'Le particulier';
  const [readHead, ...readRest] = String(readLabel || '').split(', ');
  const read = readLabel
    ? card([['Lu sur la carte grise', { html: `<strong>${escapeHtml(readHead)}</strong>${readRest.length ? `, ${escapeHtml(readRest.join(', '))}` : ''}` }]])
    : '';
  const updated = changes.length
    ? `${p('La demande est mise à jour :', 'margin:0 0 4px 0;font-size:15px;')}\n${diff(changes.map(toChange))}`
    : '';
  const warning = mismatch.length
    ? p(`<strong>À vérifier avec le particulier :</strong> ${mismatch.map(escapeHtml).join(' ; ')}. La demande n'a pas été modifiée.`, 'color:#b91c1c;font-size:15px;')
    : '';
  const body = `${greeting(contactFirstName)}
${p(`${escapeHtml(who)} a ajouté la carte grise de son véhicule (${escapeHtml(reference)}${routeShort ? `, ${escapeHtml(routeShort)}` : ''}).`)}
${read}
${updated}
${warning}
${button(unlockUrl, 'Voir la carte grise')}
${small('Pour préparer la réservation uniquement. Si le lien du document a expiré, rouvrez la page de la demande.')}`;
  return {
    subject: `Carte grise ajoutée : ${who} (${reference})`,
    html: layout({
      preheader: clip(readLabel ? `${readLabel}. Le document est sur la page de la demande.` : 'Le document est sur la page de la demande.'),
      title: 'Carte grise ajoutée',
      body,
      audience: 'partner',
    }),
  };
}

// Au transporteur qui a débloqué la demande : le particulier a modifié sa demande (page de suivi).
// Un seul email par tranche de 15 minutes, seulement ce qui change (request-edits.js).
function requestUpdatedEmail({ contactFirstName, customerName, reference, routeShort, changes, unlockUrl }) {
  const body = `${greeting(contactFirstName)}
${p(`${escapeHtml(customerName)} (${escapeHtml(reference)}, ${escapeHtml(routeShort)}) a modifié sa demande. Ce qui change :`)}
${diff(changes)}
${button(unlockUrl, 'Voir la demande à jour')}
${small('Vous recevez cet email parce que vous avez débloqué cette demande. Cette mise à jour n\'est pas facturée.')}`;
  const preheader = changes.map((c, i) => `${i ? String(c.label).toLowerCase() : c.label} : ${c.after}`).join(', ');
  return {
    subject: `${customerName} a mis à jour sa demande (${reference})`,
    html: layout({ preheader: clip(preheader), title: 'Demande mise à jour', body, audience: 'partner' }),
  };
}

// 5. Au particulier : aucun transporteur partenaire sur ce trajet pour l'instant
function noCarrierEmail({ firstName, summary, reference }) {
  const body = `${greeting(firstName)}
${p(`Merci pour votre demande ${escapeHtml(summary.routeShort)}. Nous préférons vous le dire tout de suite : aucun de nos transporteurs partenaires ne couvre encore ce trajet.`)}
${p('<strong>Votre demande n\'a été transmise à personne</strong>, et personne ne vous appellera de notre part.')}
${tinted('Nous la gardons de côté. Si un transporteur vérifié couvre bientôt votre trajet, nous vous écrivons <strong>avant</strong> de la lui transmettre.', LAV_PALE)}
${card([['Trajet', summary.routeShort], ['Date', summary.date], ['Référence', reference]], { bg: '#ffffff' })}
${small('Vous préférez que nous supprimions votre demande ? Répondez simplement à cet email.')}`;
  return {
    subject: `Votre demande ${summary.routeShort} : pas encore de transporteur sur ce trajet`,
    html: layout({
      preheader: 'Votre demande n\'a été transmise à personne. Voici pourquoi.',
      title: 'Pas encore de transporteur sur ce trajet',
      illustration: ILLUSTRATIONS.cargo,
      body,
      audience: 'customer',
    }),
  };
}

// 0. Au particulier, juste après le formulaire : confirmer son adresse email.
// Rien ne part chez les transporteurs avant ce clic (27/11/2026). Le même email sert
// aux relances (reminder 1, 2, 3 : à 24, 48 et 72 h sans confirmation), qui gardent leurs
// objets, préheaders, titres et accroches ; seul l'email 0 reprend la maquette mot pour mot.
const CONFIRM_VARIANTS = {
  0: {
    subject: route => `Dernière étape pour recevoir vos devis ${route}`,
    preheader: 'Votre demande n\'est pas encore partie. Un clic suffit pour l\'envoyer.',
    title: firstName => (firstName ? `Plus qu'un clic, ${firstName}` : 'Plus qu\'un clic'),
    intro: route => `Votre demande de devis ${route} est prête. <strong>Elle n'est pas encore envoyée aux transporteurs</strong> : confirmez d'abord que cette adresse email est bien la vôtre.`,
  },
  1: {
    subject: route => `Votre demande ${route} n'est pas encore envoyée : il manque votre confirmation`,
    preheader: 'Les transporteurs n\'ont pas reçu votre demande. Un clic suffit.',
    title: () => 'Votre demande attend votre confirmation',
    intro: route => `Hier, vous avez demandé des devis pour votre déménagement ${route}. <strong>Nous ne l'avons pas encore envoyée aux transporteurs</strong> : il manque la confirmation de votre adresse email.`,
  },
  2: {
    subject: route => `Rappel : vos devis ${route} ne sont pas encore demandés`,
    preheader: 'Sans votre clic, aucun transporteur ne reçoit votre demande.',
    title: () => 'Vos devis ne sont pas encore demandés',
    intro: route => `Il y a deux jours, vous avez rempli notre formulaire pour votre déménagement ${route}. <strong>Aucun transporteur n'a encore reçu votre demande</strong> : elle attend toujours la confirmation de votre adresse email.`,
  },
  3: {
    subject: route => `Dernier rappel : les transporteurs n'ont toujours pas reçu votre demande ${route}`,
    preheader: 'C\'est notre dernier message à ce sujet.',
    title: () => 'Les transporteurs n\'ont toujours pas reçu votre demande',
    intro: route => `Votre demande de devis ${route} attend votre confirmation depuis trois jours. <strong>Sans votre clic, nous ne la transmettrons à aucun transporteur</strong>, et personne ne vous appellera.`,
  },
};

function confirmRequestEmail({ firstName, summary, reference, confirmUrl, validityDays, reminder = 0 }) {
  const v = CONFIRM_VARIANTS[reminder] || CONFIRM_VARIANTS[0];
  const isFirst = v === CONFIRM_VARIANTS[0];
  const route = escapeHtml(summary.routeShort);
  const daysLeft = Math.max(1, (Number(validityDays) || 7) - (Number(reminder) || 0));
  const days = daysLeft > 1 ? `${daysLeft} jours` : '1 jour';
  const closing = reminder === 3
    ? `Ce lien reste valable ${days}. Vous avez trouvé un transporteur ou ne déménagez plus ? Ignorez cet email : nous ne vous écrirons plus à ce sujet et rien ne sera transmis.`
    : `Ce lien est valable ${days}. Vous n'avez rien demandé ? Ignorez cet email : rien ne sera transmis.`;
  const body = `${isFirst ? '' : greeting(firstName)}
${p(v.intro(route))}
${button(confirmUrl, 'Confirmer et envoyer ma demande')}
${p('Ensuite, nous l\'envoyons à trois transporteurs au plus. Ceux qui s\'engagent vous contactent dans les trois jours.', `font-size:15px;color:${INK};`)}
${card([['Trajet', summary.routeShort], ['Date', summary.date], ['Référence', reference]])}
${small(escapeHtml(closing))}`;
  return {
    subject: v.subject(summary.routeShort),
    html: layout({
      preheader: v.preheader,
      title: v.title(firstName),
      illustration: ILLUSTRATIONS.content,
      body,
      audience: 'customer',
    }),
  };
}

// Barre de progression (deux cellules, lisible dans Outlook) et « Étape n sur N »
function progress(step, total) {
  const pct = Math.min(95, Math.max(5, Math.round((step / total) * 100) || 5));
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:4px 0 6px 0;"><tr>
<td width="${pct}%" style="background:${CORAL};height:8px;border-radius:4px 0 0 4px;font-size:0;line-height:0;">&nbsp;</td>
<td width="${100 - pct}%" style="background:${LAV};height:8px;border-radius:0 4px 4px 0;font-size:0;line-height:0;">&nbsp;</td></tr></table>
<p style="margin:0 0 14px 0;font-size:13px;color:${GREY};">Étape ${escapeHtml(step)} sur ${escapeHtml(total)}</p>`;
}

// 7. Au particulier : lien « Terminer plus tard » (drafts.js). Pas de prénom : il n'est pas
// encore connu. Spec : kompasio/dodomove/site-web/fonction-reprise/SPEC.md, § 3.
// dateLabel : gardé pour les appelants, la maquette ne l'affiche plus.
function resumeDraftEmail({ route, dateLabel, stepNumber, stepTotal, resumeUrl, eraseUrl, expiresLabel, expiresShort }) {
  const step = Number(stepNumber) || 1;
  const total = Math.max(step, Number(stepTotal) || step);
  const left = Math.max(1, total - step);
  const leftText = left > 1 ? `Il reste ${left} questions` : 'Il reste une question';
  const leftHtml = left > 1 ? `Il reste <strong>${left} questions</strong>` : 'Il reste <strong>une question</strong>';
  const body = `${p('Bonjour,')}
${p(`${leftHtml} pour recevoir jusqu'à trois devis pour votre déménagement${route ? ` ${escapeHtml(route)}` : ''}.`)}
${progress(step, total)}
${button(resumeUrl, 'Reprendre où j\'en étais')}
${small(`Le lien marche sur téléphone comme sur ordinateur${expiresLabel ? `, jusqu'au ${escapeHtml(expiresLabel)}` : ''}. Ensuite, vos réponses sont effacées.`)}
${small(`Ce n'est pas vous ? Ignorez cet email. <a href="${escapeHtml(eraseUrl)}" style="color:${GREY};">Effacer mes réponses maintenant</a>`)}`;
  return {
    subject: route ? `Votre demande ${route} vous attend` : 'Votre demande de devis Dodomove vous attend',
    html: layout({
      preheader: expiresShort ? `Vos réponses sont gardées jusqu'au ${expiresShort}. ${leftText}.` : `Vos réponses sont gardées. ${leftText}.`,
      title: 'Vos réponses sont gardées',
      illustration: ILLUSTRATIONS.clinDoeil,
      body,
      audience: 'customer',
    }),
  };
}

// 6. Interne : aucun partenaire éligible, ou envoi en échec
function adminAlertEmail({ title, reference, details }) {
  const body = `${p(`Demande ${escapeHtml(reference)}.`)}${p(escapeHtml(details))}`;
  return {
    subject: `[Dodomove] ${title} : ${reference}`,
    html: layout({ preheader: title, title, body }),
  };
}

// Trois discours pour la même annonce (retour de Pierre du 24/12 : dire merci à ceux qui ont cru en nous,
// comme un petit discours d'ouverture, ému et léger). Seul celui que Pierre et Marin choisissent est envoyé.
const WAITLIST_SPEECHES = {
  // Le petit discours, avec le micro et le ruban
  discours: {
    subject: 'Un petit discours avant d\'ouvrir',
    hero: ['Ça y est,', 'on coupe le ruban'],
    sub: 'Et on a deux mots à vous dire avant.',
    image: { file: 'dodo-salut-soleil', width: 260, height: 280, alt: 'Le dodo de Dodomove lève les bras, un collier de fleurs autour du cou' },
    speech: ({ count }) => [
      '<em>(On tapote le micro. Un, deux. Un, deux.)</em>',
      'Bonjour à vous. Merci d\'être là. Surtout, merci d\'être là depuis le début.',
      'Parce qu\'au début, soyons honnêtes, il n\'y avait rien à voir. Pas de devis, pas de transporteurs, juste une petite case pour laisser votre email. Il fallait y croire un peu.',
      `<strong style="color:#243163;">Vous y avez cru.</strong> Vous êtes ${count} à avoir rempli cette case. Quelques secondes pour vous, un sacré coup de pouce pour nous deux.`,
      'Depuis, on a frappé aux portes des transporteurs, on a construit, on a recommencé. Et nous y voilà : Dodomove ouvre pour de bon.',
      '<strong>Alors merci d\'avoir cru en nous quand il n\'y avait encore rien à voir.</strong> Le buffet est imaginaire, mais l\'émotion est bien réelle.',
    ],
    next: 'La piste est à vous',
  },
  // Le merci, plus tendre
  merci: {
    subject: 'Merci d\'y avoir cru avant tout le monde',
    hero: ['Merci', 'd\'y avoir cru'],
    sub: 'Dodomove ouvre. C\'est à vous qu\'on pense en premier.',
    image: { file: 'dodo-letchis', width: 270, height: 280, alt: 'Le dodo de Dodomove offre une grappe de letchis' },
    speech: () => [
      'Bonjour,',
      'Le jour où vous avez croisé Dodomove, il n\'y avait pas grand-chose à voir. Une idée, une page et une case pour laisser votre email.',
      'Vous auriez pu passer votre chemin. Vous nous avez fait confiance.',
      '<strong style="color:#243163;">Merci pour ça.</strong> On ne sait pas si vous vous en souvenez. Nous, si : chaque inscription arrivait dans nos deux boîtes mail, comme quelqu\'un qui nous dit « allez-y, je vous attends ».',
      'Alors on y est allés. Dodomove est ouvert et on tenait à vous l\'annoncer nous-mêmes.',
    ],
    next: 'Et maintenant, si le cœur vous en dit',
  },
  // La promesse tenue, la plus courte
  promesse: {
    subject: 'On vous avait promis de vous prévenir',
    hero: ['Chose promise,', 'chose due'],
    sub: 'Dodomove est ouvert.',
    image: { file: 'dodo-arrivee-plage-valise', width: 284, height: 280, alt: 'Le dodo de Dodomove arrive sur la plage avec sa valise' },
    speech: () => [
      'Bonjour,',
      'Vous nous aviez laissé votre email sur une page presque vide. En échange, on vous avait fait une seule promesse : vous prévenir le jour venu.',
      '<strong style="color:#243163;">Le jour est venu.</strong>',
      'Aujourd\'hui, des transporteurs nous ont rejoints. Mais les premiers à nous avoir fait confiance, c\'est vous. Avant eux, avant tout le monde, presque les yeux fermés.',
      '<strong>Ça nous touche beaucoup. Merci.</strong> À nous, maintenant, d\'être à la hauteur.',
    ],
    next: 'Nous sommes prêts, à vous de voir',
  },
};

// Annonce de l'ouverture aux inscrits de la liste d'attente (scripts/annonce-liste-attente.js).
// Mise en page à part, plus festive que les emails de service : c'est une lettre, pas une notification.
// `count` : nombre d'inscrits, compté par le script au moment de l'envoi.
function waitlistLaunchEmail({ vehicle = false, older = false, count = 71, version = 'discours' } = {}) {
  const v = WAITLIST_SPEECHES[version];
  const formUrl = `https://devis.dodomove.fr/?utm_source=liste-attente&utm_medium=email&utm_campaign=ouverture-2027${vehicle ? '&utm_content=voiture' : ''}`;
  const YELLOW = '#EFB104';
  const HERO = '#CFD0F7';
  const text = html => `<p style="margin:0 0 18px 0;font-family:${SANS};font-size:17px;line-height:1.65;color:${INK};">${html.replace(/ ([:?!»])/g, '&nbsp;$1').replace(/« /g, '«&nbsp;')}</p>`;
  const cta = label => `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto;"><tr><td align="center" style="background:${CORAL};border-radius:32px;"><a href="${escapeHtml(formUrl)}" style="display:block;padding:19px 38px;font-family:${SANS};font-size:18px;font-weight:bold;color:#ffffff;text-decoration:none;">${label}</a></td></tr></table>`;
  const step = (file, w, h, title, line) => `<tr><td width="76" align="center" valign="middle" style="padding:10px 16px 10px 0;"><img src="${escapeHtml(imageUrl(file))}" alt="" width="${w}" height="${h}" style="display:block;width:${w}px;height:${h}px;border:0;"></td><td valign="middle" style="padding:10px 0;font-family:${SANS};font-size:16px;line-height:1.5;color:${INK};"><strong style="font-family:${SERIF};font-size:18px;color:${NAVY};">${title}</strong><br>${line}</td></tr>`;
  const subject = v.subject;
  const preheader = 'Vous avez cru en nous quand il n\'y avait encore rien à voir. Merci.';
  return {
    subject,
    html: `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title>
<style>@media (max-width:480px){.pad{padding-left:24px!important;padding-right:24px!important}.outer{padding:0!important}.hero{font-size:32px!important}}</style></head>
<body style="margin:0;padding:0;background:${LAV_PALE};">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${LAV_PALE};"><tr><td align="center" class="outer" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:24px;overflow:hidden;">
<tr><td class="pad" align="center" bgcolor="${HERO}" style="background:${HERO};padding:28px 40px 0 40px;">
<p style="margin:0 0 26px 0;font-family:${SERIF};font-size:22px;font-weight:bold;color:${NAVY};">dodo<span style="color:${CORAL};">move</span></p>
<p class="hero" style="margin:0 0 14px 0;font-family:${SERIF};font-size:44px;line-height:1.16;font-weight:bold;color:${NAVY};">${v.hero[0]}<br><span style="background:${YELLOW};padding:0 10px;">${v.hero[1]}</span></p>
<p style="margin:0 0 20px 0;font-family:${SANS};font-size:18px;line-height:1.5;color:${NAVY};">${v.sub}</p>
<img src="${escapeHtml(imageUrl(v.image.file))}" alt="${escapeHtml(v.image.alt)}" width="${v.image.width}" height="${v.image.height}" style="display:block;width:${v.image.width}px;height:${v.image.height}px;border:0;font-family:${SANS};font-size:14px;color:${NAVY};">
</td></tr>
<tr><td class="pad" style="padding:38px 48px 6px 48px;">
${v.speech({ count }).map(text).join('\n')}
</td></tr>
<tr><td class="pad" style="padding:6px 48px 0 48px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${LAV};border-radius:20px;"><tr><td style="padding:24px 24px 28px 24px;">
<p style="margin:0 0 8px 0;font-family:${SERIF};font-size:22px;font-weight:bold;color:${NAVY};">${v.next}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${step('dodo-tete-content', 51, 72, vehicle ? 'Vous décrivez votre voiture' : 'Vous racontez votre projet', 'Une seule fois, depuis votre téléphone.')}
${step('dodo-tete-telephone', 58, 72, 'Les transporteurs vous appellent', 'Trois au plus, dans les trois jours.')}
${step('dodo-tete-clin-doeil', 58, 72, 'Vous comparez, vous choisissez', 'C\'est gratuit et sans engagement.')}
</table>
<div style="height:16px;line-height:16px;">&nbsp;</div>
${cta(vehicle ? 'Je fais voyager ma voiture' : 'Je lance mon déménagement')}
</td></tr></table></td></tr>
<tr><td class="pad" style="padding:34px 48px 8px 48px;">
<p style="margin:0 0 10px 0;font-family:${SERIF};font-size:22px;font-weight:bold;color:${NAVY};">${older ? 'Le grand départ, c\'est déjà fait&nbsp;?' : 'Et vous, vous en êtes où&nbsp;?'}</p>
${text(older
    ? 'Votre inscription date un peu, vous avez peut-être déjà posé vos valises. Si c\'est le cas, on adorerait savoir comment ça s\'est passé. Vos conseils aideront ceux qui partent après vous.'
    : 'Un départ dans un mois, dans un an, un projet qui a changé de cap ? Répondez à cet email, on sera heureux de vous lire. C\'est nous deux qui répondons.')}
<p style="margin:26px 0 34px 0;font-family:${SERIF};font-size:20px;line-height:1.4;font-weight:bold;color:${NAVY};">À très vite,<br><span style="color:${CORAL};">Pierre et Marin</span></p>
</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;"><tr><td style="padding:20px 24px;font-family:${SANS};font-size:12px;line-height:1.6;color:${GREY};text-align:center;">
${FOOTERS.waitlist}<br>C'est le seul email de cette liste. Pour effacer votre adresse, répondez « supprimer ».<br>Dodomove, service de Kompasio SAS · RCS Saint-Pierre 999 521 982
</td></tr></table>
</td></tr></table>
</body></html>`,
  };
}

// Demande d'avis (scripts/demande-avis.js). La même pour tout le monde, au même moment, sans trier
// selon la satisfaction et sans contrepartie : règles de Trustpilot.
function reviewRequestEmail({ firstName, routeShort }) {
  const body = `${greeting(firstName)}
${p(`Il y a quelques jours, un transporteur a pris en charge votre demande ${escapeHtml(routeShort)}. Comment ça s'est passé ?`)}
${p('Votre avis, bon ou mauvais, aide les prochaines familles à savoir à quoi s\'attendre. Il nous aide aussi à voir ce qu\'il faut corriger. Deux phrases suffisent.')}
${button('https://fr.trustpilot.com/evaluate/dodomove.fr', 'Donner mon avis')}
${p('Un transporteur ne vous a pas rappelé, ou quelque chose n\'a pas marché ? Vous pouvez aussi répondre à cet email : nous vous aidons, que vous laissiez un avis ou non.')}
${p('Merci,<br>Pierre et Marin')}`;
  return {
    subject: `Votre demande ${routeShort} : comment ça s'est passé ?`,
    html: layout({ preheader: 'Deux phrases suffisent, bonnes ou mauvaises.', title: 'Votre avis nous intéresse', body, audience: 'customer' }),
  };
}

// Récap quotidien à l'équipe (daily-report.js)
function dailyReportEmail(report) {
  const day = new Date(`${report.day}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const cell = (v, style = '') => `<td style="padding:8px 6px;border-top:1px solid ${BORDER};font-size:14px;color:${INK};${style}">${v}</td>`;
  const head = ['Partenaire', 'Envoyées', 'Débloquées', 'Offertes restantes', 'À facturer (mois)']
    .map((t, i) => `<td style="padding:6px;font-size:12px;color:${GREY};${i ? 'text-align:center;' : ''}">${t}</td>`).join('');
  const count = (dayCount, total) => cell(`<strong>${dayCount}</strong> <span style="color:${GREY};">/ ${total}</span>`, 'text-align:center;');
  const lines = report.rows.map(r => `<tr>${cell(`<strong style="color:${NAVY};">${escapeHtml(r.name)}</strong>${r.status === 'prêt' ? '' : `<br><span style="font-size:12px;color:${GREY};">${escapeHtml(r.status)}</span>`}`)}${count(r.sentDay, r.sentTotal)}${count(r.unlockedDay, r.unlockedTotal)}${cell(r.freeLeft, 'text-align:center;')}${cell(`${r.dueMonth} € HT`, 'text-align:center;white-space:nowrap;')}</tr>`).join('');
  const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
  const received = `${plural(report.received, 'demande')} ${report.received > 1 ? 'reçues' : 'reçue'}`;
  const body = `${p(`Hier : <strong>${received}</strong>, dont ${report.unconfirmed} sans email confirmé et ${report.noCarrier} sans partenaire.`)}
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="font-family:${SANS};margin:0 0 14px 0;"><tr>${head}</tr>${lines}</table>
${small('Envoyées et débloquées : hier, puis depuis le début. Les demandes de test ne sont pas comptées.')}`;
  return {
    subject: `Dodomove, récap du ${day} : ${received}`,
    html: layout({ preheader: `${received} hier.`, title: `Récap du ${day}`, body }),
  };
}

module.exports = {
  dailyReportEmail,
  waitlistLaunchEmail,
  reviewRequestEmail,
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
