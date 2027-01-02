// Moteur de choix des partenaires pour une demande. Fonctions pures, sans Airtable ni réseau :
// lead-dispatch.js lui passe la demande, les lignes de la table Partenaires et les compteurs,
// il rend les partenaires choisis et, pour chacun des autres, la raison de son exclusion.
//
// Les règles réglables sont dans dispatch-rules.js ; le périmètre de chaque partenaire dans
// sa ligne Airtable. Champs lus (tous facultatifs sauf nom, email, statut) :
//   code                           identifiant stable (« long-cours »), utilisé par dispatch-rules.js
//   statut                         « prêt » ou « en test » reçoivent ; « en pause », « suspendu »… non
//   actif_le                       date d'ouverture : rien avant ce jour (heure de Paris)
//   trajets                        « Métropole → Réunion », « Réunion → Métropole », « Réunion ↔ Mayotte » ;
//                                  un territoire seul (« Réunion ») vaut les deux sens avec la Métropole
//   prestations                    « Véhicules », « Colis et petit volume (moins de 10 m³) »,
//                                  « Déménagement partiel (10 à 25 m³) », « Déménagement complet (plus de 25 m³) » ;
//                                  « Effets personnels » vaut les trois volumes
//   enlevement                     « Domicile », « Port », « Dépôt en agence » ; vide = tous
//   livraison                      « Domicile », « Port ou dépôt » ; vide = tous
//   departements_metropole         « 18, 36, 45 » : seulement ces départements côté Métropole ; vide = tous
//   departements_metropole_exclus  « 13, 83 » : jamais ces départements côté Métropole
//   offertes_incluses              demandes débloquées offertes (défaut : dispatch-rules.js)

const ELIGIBLE_STATUSES = ['pret', 'en test']; // comparés sans accents

const TERRITORIES = {
  france: 'Métropole',
  metropole: 'Métropole',
  'france metropolitaine': 'Métropole',
  reunion: 'Réunion',
  'ile de la reunion': 'Réunion',
  mayotte: 'Mayotte',
  martinique: 'Martinique',
  guadeloupe: 'Guadeloupe',
  guyane: 'Guyane',
  'guyane francaise': 'Guyane',
  'nouvelle-caledonie': 'Nouvelle-Calédonie',
  'nouvelle caledonie': 'Nouvelle-Calédonie',
  polynesie: 'Polynésie',
  'polynesie francaise': 'Polynésie',
  maurice: 'Maurice',
  'ile maurice': 'Maurice',
};

const SERVICES = {
  vehicle: 'véhicule',
  small: 'colis ou petit volume',
  medium: 'déménagement partiel',
  large: 'déménagement complet',
};

const SERVICE_OPTIONS = {
  'vehicules': ['vehicle'],
  'colis et petit volume (moins de 10 m3)': ['small'],
  'demenagement partiel (10 a 25 m3)': ['medium'],
  'demenagement complet (plus de 25 m3)': ['large'],
  'effets personnels': ['small', 'medium', 'large'],
};

const PICKUP_OPTIONS = { domicile: 'home', port: 'port', 'depot en agence': 'agency' };
const DELIVERY_OPTIONS = { domicile: 'home', 'port ou depot': 'port', port: 'port' };
const METHOD_LABELS = { home: 'à domicile', port: 'au port', agency: 'en agence' };

function plain(value) {
  return String(value || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/³/g, '3')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

function territory(value) {
  const key = plain(value).replace(/^(la|l')\s*/, '');
  if (!key) return null;
  return TERRITORIES[key] || String(value).trim();
}

const routeKey = (from, to) => `${plain(from)}>${plain(to)}`;

// Département côté Métropole : « 13 », « 2A » ; null hors Métropole ou sans code postal
function department(postalCode) {
  const code = String(postalCode || '').trim();
  if (!/^\d{5}$/.test(code)) return null;
  if (code.startsWith('97') || code.startsWith('98')) return null;
  if (code.startsWith('20')) return Number(code.slice(0, 3)) < 202 ? '2A' : '2B';
  return code.slice(0, 2);
}

function volumeClass(volume) {
  if (volume === null || volume === undefined) return 'medium';
  if (volume < 10) return 'small';
  if (volume <= 25) return 'medium';
  return 'large';
}

// Ce que demande le particulier, ramené aux notions des annexes
function requestProfile(fields, volume) {
  const from = territory(fields.departure_country);
  const to = territory(fields.arrival_country);
  const services = [];
  if (fields.has_vehicles) services.push('vehicle');
  if (fields.has_personal_belongings) services.push(volumeClass(volume));
  const mainlandPostalCode = from === 'Métropole' ? fields.departure_postal_code
    : to === 'Métropole' ? fields.arrival_postal_code : null;
  // Personne ne livre un véhicule à domicile à La Réunion : seul, il se récupère au port ou au dépôt
  const vehicleOnlyToReunion = to === 'Réunion' && services.length === 1 && services[0] === 'vehicle';
  return {
    from,
    to,
    route: `${from || '?'} → ${to || '?'}`,
    services,
    pickup: ['home', 'port', 'agency'].includes(fields.pickup_method) ? fields.pickup_method : 'home',
    delivery: fields.delivery_method === 'port' || vehicleOnlyToReunion ? 'port' : 'home',
    // Livraison à domicile demandée, mais retrait au port accepté si c'est moins cher
    portAccepted: fields.delivery_method === 'home' && !vehicleOnlyToReunion && fields.delivery_port_accepted === true,
    department: department(mainlandPostalCode),
  };
}

function list(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === '') return [];
  return [value];
}

function departments(value) {
  const codes = String(value || '').split(/[\s,;]+/).map(c => c.trim().toUpperCase()).filter(Boolean)
    .map(c => (/^\d$/.test(c) ? `0${c}` : c));
  return codes.length ? new Set(codes) : null;
}

function optionSet(values, map) {
  const out = new Set();
  list(values).forEach(v => [].concat(map[plain(v)] || []).forEach(x => out.add(x)));
  return out.size ? out : null;
}

// Ligne Airtable → périmètre lisible par le moteur
function partnerCapabilities(record, rules) {
  const f = record.fields || {};
  const routes = new Set();
  list(f.trajets).forEach(value => {
    const text = String(value);
    const both = text.split('↔');
    const oneWay = text.split('→');
    if (both.length === 2) {
      const [a, b] = both.map(territory);
      routes.add(routeKey(a, b)).add(routeKey(b, a));
    } else if (oneWay.length === 2) {
      const [a, b] = oneWay.map(territory);
      routes.add(routeKey(a, b));
    } else {
      const t = territory(text);
      routes.add(routeKey('Métropole', t)).add(routeKey(t, 'Métropole'));
    }
  });
  const services = new Set();
  list(f.prestations).forEach(v => (SERVICE_OPTIONS[plain(v)] || []).forEach(s => services.add(s)));
  const included = Number(f.offertes_incluses);
  return {
    id: record.id,
    code: String(f.code || '').trim().toLowerCase() || plain(f.nom).replace(/[^a-z0-9]+/g, '-'),
    name: f.nom || record.id,
    email: f.email || '',
    status: plain(f.statut),
    statusLabel: f.statut || '',
    startsOn: f.actif_le || null,
    routes,
    services,
    pickup: optionSet(f.enlevement, PICKUP_OPTIONS),
    delivery: optionSet(f.livraison, DELIVERY_OPTIONS),
    departmentsOnly: departments(f.departements_metropole),
    departmentsExcluded: departments(f.departements_metropole_exclus) || new Set(),
    freeIncluded: Number.isFinite(included) && included >= 0 ? included : rules.defaultFreeRequests,
  };
}

function freeRemaining(partner, stats) {
  return Math.max(0, partner.freeIncluded - ((stats.freeUsed || {})[partner.id] || 0));
}

// Raison pour laquelle ce partenaire ne reçoit pas la demande, ou null s'il est éligible
function ineligibility(partner, profile, { stats, today, statuses }) {
  if (!statuses.includes(partner.status)) return `statut « ${partner.statusLabel || 'vide'} »`;
  if (!partner.email) return 'pas d\'adresse de réception';
  if (partner.startsOn && partner.startsOn > today) return `ouvre le ${partner.startsOn}`;
  if (partner.status === 'en test' && freeRemaining(partner, stats) === 0) return 'en test, demandes offertes épuisées : en attente du bilan';
  if (!profile.from || !profile.to || profile.from === profile.to) return `trajet non couvert (${profile.route})`;
  if (!partner.routes.has(routeKey(profile.from, profile.to))) return `ne fait pas ${profile.route}`;
  const missing = profile.services.filter(s => !partner.services.has(s));
  if (!profile.services.length) return 'demande sans prestation';
  if (missing.length) return `ne fait pas : ${missing.map(s => SERVICES[s]).join(', ')}`;
  if (partner.pickup && !partner.pickup.has(profile.pickup)) return `pas d'enlèvement ${METHOD_LABELS[profile.pickup]}`;
  if (partner.delivery && !partner.delivery.has(profile.delivery) && !(profile.portAccepted && partner.delivery.has('port'))) return `pas de livraison ${METHOD_LABELS[profile.delivery]}`;
  if (profile.department && partner.departmentsExcluded.has(profile.department)) return `département ${profile.department} exclu`;
  if (profile.department && partner.departmentsOnly && !partner.departmentsOnly.has(profile.department)) return `département ${profile.department} hors zone`;
  if (!profile.department && partner.departmentsOnly) return 'département inconnu, partenaire limité à certaines zones';
  return null;
}

// Choix des partenaires. `stats` : { freeUsed: {id: n}, recentSends: {id: n} } ;
// `today` : « AAAA-MM-JJ » (heure de Paris) ; `random` injectable pour les tests.
// `statuses` : statuts qui reçoivent (élargi par le mode test) ; `stats.lastAlternation` :
// { 'code-a|code-b': dernier code servi } pour les paires en alternance.
function selectPartners({ fields, volume, partners, stats = {}, rules, today, random = Math.random, statuses = ELIGIBLE_STATUSES }) {
  const profile = requestProfile(fields, volume);
  const all = partners.map(p => partnerCapabilities(p, rules));
  const skipped = [];
  let eligible = [];
  all.forEach(p => {
    const reason = ineligibility(p, profile, { stats, today, statuses });
    if (reason) skipped.push({ partner: p, reason });
    else eligible.push(p);
  });

  // Ordre : d'abord ceux qui ont encore des demandes offertes (tester tout le monde vite),
  // puis ceux qui ont reçu le moins de demandes récemment, puis le hasard
  const ranked = eligible
    .map(p => ({ p, free: freeRemaining(p, stats) > 0 ? 0 : 1, recent: (stats.recentSends || {})[p.id] || 0, r: random() }))
    .sort((a, b) => a.free - b.free || a.recent - b.recent || a.r - b.r)
    .map(x => x.p);

  // Paires exclusives : on retire celui que la règle ne garde pas
  const rank = new Map(ranked.map((p, i) => [p.code, i]));
  const removed = new Set();
  const alternations = [];
  (rules.exclusivePairs || []).forEach(pair => {
    const [a, b] = pair.codes;
    if (!rank.has(a) || !rank.has(b) || removed.has(a) || removed.has(b)) return;
    const byRank = rank.get(a) < rank.get(b) ? a : b;
    let keep = typeof pair.keep === 'function' ? pair.keep(profile) : byRank;
    if (keep === 'alternate') {
      const key = pair.codes.join('|');
      const last = (stats.lastAlternation || {})[key];
      keep = last === a ? b : last === b ? a : byRank;
      alternations.push({ key, code: keep });
    }
    const drop = keep === a ? b : a;
    removed.add(drop);
    skipped.push({ partner: ranked[rank.get(drop)], reason: `jamais avec ${ranked[rank.get(keep)].name} (${pair.why})` });
  });
  eligible = ranked.filter(p => !removed.has(p.code));

  const chosen = eligible.slice(0, rules.maxPartnersPerRequest);
  eligible.slice(rules.maxPartnersPerRequest).forEach(p => skipped.push({ partner: p, reason: `éligible, mais ${rules.maxPartnersPerRequest} partenaires déjà choisis` }));
  return { profile, chosen, skipped, alternations };
}

// Trace lisible, rangée dans la demande (champ `envoi_explication`) pour comprendre un choix
function explain({ profile, chosen, skipped }, stats = {}) {
  const lines = [
    `Demande : ${profile.route}, ${profile.services.map(s => SERVICES[s]).join(' + ') || 'aucune prestation'}, `
      + `enlèvement ${METHOD_LABELS[profile.pickup]}, livraison ${METHOD_LABELS[profile.delivery]}${profile.portAccepted ? ' (port accepté)' : ''}`
      + (profile.department ? `, département ${profile.department}` : ''),
    chosen.length ? 'Envoyée à :' : 'Envoyée à personne.',
    ...chosen.map(p => `  ✓ ${p.name} (offertes restantes : ${freeRemaining(p, stats)}, envois récents : ${(stats.recentSends || {})[p.id] || 0})`),
  ];
  if (skipped.length) lines.push('Écartés :', ...skipped.map(s => `  ✗ ${s.partner.name} : ${s.reason}`));
  return lines.join('\n');
}

module.exports = {
  ELIGIBLE_STATUSES,
  requestProfile,
  partnerCapabilities,
  selectPartners,
  freeRemaining,
  explain,
  department,
  territory,
};
