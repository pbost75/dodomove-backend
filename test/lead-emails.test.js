// Gabarits d'emails (maquettes validées le 10/12/2026) : chaque email a un objet, aucun
// « undefined » ni « null », les données passent par escapeHtml, un seul bouton principal.
const test = require('node:test');
const assert = require('node:assert');
const emails = require('../lead-emails');

const XSS = '<script>alert(1)</script>';
const REF = 'DM-251209-001';
const BUTTON = /background:#F47D6C;border-radius:8px/g;
const IMAGE = /<img /g;

const summary = (over = {}) => ({
  departure: '75015 Paris (France)', arrival: '97410 Saint-Pierre (Réunion)', routeShort: 'Paris → Saint-Pierre',
  date: '15 mars 2027', pickup: 'à domicile', delivery: 'à domicile', reason: 'déménagement', volume: '25 m³',
  description: '', vehicles: 'voiture, Peugeot 308, 2019', vehiclesCount: 1, photos: '6 photos jointes', ...over,
});

// Chaque gabarit, appelé avec un prénom piégé là où il en prend un
const CASES = {
  confirmRequestEmail: { audience: 'customer', make: (name) => emails.confirmRequestEmail({ firstName: name, summary: summary(), reference: REF, confirmUrl: 'https://x/c', validityDays: 7 }) },
  confirmRequestEmailReminder: { audience: 'customer', make: (name) => emails.confirmRequestEmail({ firstName: name, summary: summary(), reference: REF, confirmUrl: 'https://x/c', validityDays: 7, reminder: 2 }) },
  newRequestEmail: { audience: 'partner', make: (name) => emails.newRequestEmail({ contactFirstName: name, summary: summary(), offer: { free: false, amount: 20, freeRemaining: 0, categoryLabel: 'x' }, recipientsCount: 2, unlockUrl: 'https://x/u', expiresLabel: '12 décembre' }) },
  unlockedEmail: { audience: 'partner', make: (name) => emails.unlockedEmail({ contactFirstName: name, summary: summary(), contact: { name: `${name} Lefèvre`, firstName: name, phone: '06 12 34 56 78', email: 'm@x.fr', departureStreet: '1 rue A', arrivalStreet: '2 rue B', comment: name }, offer: { free: false, amount: 20 }, reference: REF, unlockUrl: 'https://x/u' }) },
  requestSentEmail: { audience: 'customer', make: (name) => emails.requestSentEmail({ firstName: name, summary: summary(), reference: REF, carriersCount: 2, requestUrl: 'https://x/r', vehicleName: name }) },
  requestSentEmailNoVehicle: { audience: 'customer', make: (name) => emails.requestSentEmail({ firstName: name, summary: summary(), reference: REF, carriersCount: 1, requestUrl: 'https://x/r' }) },
  customerNotifiedEmail: { audience: 'customer', make: (name) => emails.customerNotifiedEmail({ firstName: name, summary: summary(), requestUrl: 'https://x/r', needsRegistration: true }) },
  noCarrierEmail: { audience: 'customer', buttons: 0, make: (name) => emails.noCarrierEmail({ firstName: name, summary: summary(), reference: REF }) },
  resumeDraftEmail: { audience: 'customer', make: (name) => emails.resumeDraftEmail({ route: name, dateLabel: '', stepNumber: 5, stepTotal: 8, resumeUrl: 'https://x/r', eraseUrl: 'https://x/e', expiresLabel: 'jeudi 17 décembre', expiresShort: '17/12' }) },
  registrationAddedEmail: { audience: 'partner', make: (name) => emails.registrationAddedEmail({ customerFirstName: name, customerName: name, contactFirstName: name, routeShort: 'Paris → Saint-Pierre', reference: REF, unlockUrl: 'https://x/u', readLabel: 'Peugeot 308, 2019, essence', changes: ['Année : 2019'], mismatch: [] }) },
  requestUpdatedEmail: { audience: 'partner', make: (name) => emails.requestUpdatedEmail({ contactFirstName: name, customerName: name, reference: REF, routeShort: 'Paris → Saint-Pierre', changes: [{ label: 'Volume', before: '25 m³', after: name }], unlockUrl: 'https://x/u' }) },
  adminAlertEmail: { audience: 'admin', buttons: 0, make: (name) => emails.adminAlertEmail({ title: 'Alerte', reference: REF, details: name }) },
};

for (const [name, c] of Object.entries(CASES)) {
  test(`gabarit ${name} : objet, aucun undefined, échappement, un bouton`, () => {
    const { subject, html } = c.make(XSS);
    assert.ok(subject && subject.trim().length > 0, 'objet vide');
    assert.doesNotMatch(html, /undefined|null|NaN/);
    assert.ok(!html.includes(XSS), 'texte non échappé');
    assert.equal((html.match(BUTTON) || []).length, c.buttons ?? 1, 'un seul bouton principal');
    // Illustration : particulier seulement, une au plus
    const images = (html.match(IMAGE) || []).length;
    // (le logo compte pour une image, partout)
    assert.equal(images, c.audience === 'customer' ? 2 : 1);
    // Préheader de moins de 90 caractères (TON.md)
    const plain = c.make('Marie').html;
    const pre = plain.match(/<span style="display:none[^>]*>([^<]*)<\/span>/)[1].replace(/&#39;/g, "'");
    assert.ok(pre.length > 0 && pre.length <= 90, `préheader : ${pre}`);
  });
}

test('gabarits : données absentes sans « undefined » ni ligne vide', () => {
  const bare = { routeShort: 'A → B' };
  const all = [
    emails.confirmRequestEmail({ summary: bare, reference: REF, confirmUrl: 'u', validityDays: 7 }),
    emails.newRequestEmail({ summary: bare, offer: { free: true, freeRemaining: 4 }, recipientsCount: 1, unlockUrl: 'u' }),
    emails.unlockedEmail({ summary: bare, contact: { name: 'M D' }, offer: { free: true }, reference: REF, unlockUrl: 'u' }),
    emails.requestSentEmail({ summary: bare, reference: REF, carriersCount: 1, requestUrl: 'u', vehicleName: 'véhicule' }),
    emails.customerNotifiedEmail({ summary: bare, reference: REF, requestUrl: 'u' }),
    emails.noCarrierEmail({ summary: bare, reference: REF }),
    emails.resumeDraftEmail({ route: '', stepNumber: 2, stepTotal: 15, resumeUrl: 'x', eraseUrl: 'y' }),
    emails.registrationAddedEmail({ customerFirstName: 'Marie', reference: REF, unlockUrl: 'u' }),
  ];
  for (const { subject, html } of all) {
    assert.doesNotMatch(subject, /undefined|null/);
    assert.doesNotMatch(html, /undefined|null|NaN/);
    assert.doesNotMatch(html, /<td[^>]*><\/td><\/tr>/, 'ligne de carte vide');
    assert.doesNotMatch(html, /Bonjour ,/);
  }
  assert.match(all[3].html, /la carte grise de votre véhicule/);
  assert.match(all[4].subject, /^Un transporteur va vous contacter/);
  assert.match(all[0].html, /Plus qu&#39;un clic</);
});

test('textes des maquettes : délais, objets, blocs', () => {
  const confirm = CASES.confirmRequestEmail.make('Marie');
  assert.equal(confirm.subject, 'Dernière étape pour recevoir vos devis Paris → Saint-Pierre');
  assert.match(confirm.html, /Plus qu&#39;un clic, Marie/);
  assert.match(confirm.html, /dans les 72 heures/);
  assert.doesNotMatch(confirm.html, /24 h/);
  // Les relances gardent leurs objets
  assert.equal(CASES.confirmRequestEmailReminder.make('Marie').subject, 'Rappel : vos devis Paris → Saint-Pierre ne sont pas encore demandés');

  const sent = emails.requestSentEmail({ firstName: 'Marie', summary: summary(), reference: REF, carriersCount: 2, requestUrl: 'https://x/r', vehicleName: 'Peugeot 308' });
  assert.equal(sent.subject, 'Votre demande Paris → Saint-Pierre est transmise');
  assert.match(sent.html, /Merci Marie, votre demande est transmise/);
  assert.match(sent.html, /la carte grise de votre Peugeot 308/);
  assert.match(sent.html, /href="https:\/\/x\/r#dossier"[^>]*>Ajouter ma carte grise/);
  assert.match(sent.html, /dans les 72 heures/);
  assert.doesNotMatch(sent.html, /24 h/);
  const noVehicle = CASES.requestSentEmailNoVehicle.make('Marie');
  assert.doesNotMatch(noVehicle.html, /carte grise/);
  assert.match(noVehicle.html, />Ajouter des photos</);
  assert.match(noVehicle.html, /un transporteur<\/strong> qui couvre votre trajet/);

  const fresh = emails.newRequestEmail({ contactFirstName: 'Julien', summary: summary(), offer: { free: true, freeRemaining: 3 }, recipientsCount: 2, unlockUrl: 'u', expiresLabel: 'x' });
  assert.equal(fresh.subject, 'Nouvelle demande : Paris → Saint-Pierre, 25 m³ + 1 véhicule');
  assert.match(fresh.html, /Offerte \(il vous en reste 3\)/);

  // Photos déjà jointes : on propose d'en rajouter ; tout est là : plus de bloc
  const withPhotos = emails.requestSentEmail({ summary: summary(), carriersCount: 1, requestUrl: 'u', photosCount: 3 });
  assert.match(withPhotos.html, /Vos 3 photos sont bien jointes/);
  assert.match(withPhotos.html, />Rajouter des photos</);
  assert.doesNotMatch(emails.requestSentEmail({ summary: summary(), carriersCount: 1, requestUrl: 'u', photosCount: 10 }).html, /gagner du temps/);

  // Liste du calculateur : courte dans l'email
  const items = Array.from({ length: 9 }, (_, i) => `Objet ${i + 1} (${i ? 1 : 2}x - 0,5 m³)`).join('\n');
  const long = emails.newRequestEmail({ summary: { ...summary(), description: items }, offer: { free: true, freeRemaining: 3 }, recipientsCount: 1, unlockUrl: 'u' });
  assert.match(long.html, /Objet 1 × 2, Objet 2, Objet 3, Objet 4, Objet 5 et 4 autres \(liste complète sur la page\)/);

  // Jamais le nom du transporteur, même transmis par erreur
  const notified = emails.customerNotifiedEmail({ firstName: 'Marie', partnerName: 'Transports Long-Cours', summary: summary(), requestUrl: 'u' });
  assert.doesNotMatch(notified.subject + notified.html, /Long-Cours/);
  assert.match(emails.customerNotifiedEmail({ summary: summary(), requestUrl: 'u', another: true }).subject, /^Un autre transporteur va vous contacter/);
  assert.match(notified.html, /nous relançons le transporteur/);

  const reg = emails.registrationAddedEmail({ customerFirstName: 'Marie', customerName: 'Marie Lefèvre', reference: REF, unlockUrl: 'u', changes: ['Année : 2019 au lieu de 2018', 'Modèle : 308'] });
  assert.equal(reg.subject, `Carte grise ajoutée : Marie Lefèvre (${REF})`);
  assert.match(reg.html, /line-through;">2018<\/span> &nbsp;→&nbsp; <strong[^>]*>2019/);
  assert.match(reg.html, /line-through;">non précisé<\/span> &nbsp;→&nbsp; <strong[^>]*>308/);

  const upd = CASES.requestUpdatedEmail.make('Julien');
  assert.match(upd.html, /Cette mise à jour n'est pas facturée/);
});

test('illustrations servies par le formulaire (FUNNEL_URL)', () => {
  const before = process.env.FUNNEL_URL;
  process.env.FUNNEL_URL = 'https://preprod.exemple.fr';
  try {
    const { html } = CASES.noCarrierEmail.make('Marie');
    assert.match(html, /<img src="https:\/\/preprod\.exemple\.fr\/images\/email\/dodo-cargo-proue\.png" alt="[^"]+" width="154" height="150"/);
  } finally {
    if (before === undefined) delete process.env.FUNNEL_URL; else process.env.FUNNEL_URL = before;
  }
});
