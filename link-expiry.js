// Délai laissé à un partenaire pour débloquer une demande (Pierre, 26/12/2026).
// Éteint par défaut : sans autre partenaire pour prendre la place, expirer ne ferait que perdre le
// contact. LEAD_LINK_EXPIRY_ENABLED=true l'allume, quand une demande pourra passer au suivant.
// Dans les deux cas, une demande dont la date de départ est passée ne se débloque plus.
const VALIDITY_WORKING_DAYS = 3;
const DAY = 24 * 3600 * 1000;
const FIXED_HOLIDAYS = ['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25'];

const expiryEnabled = (env = process.env) => env.LEAD_LINK_EXPIRY_ENABLED === 'true';
const parisDay = date => date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

// Dimanche de Pâques (algorithme de Meeus)
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1);
}

function isWorkingDay(day) {
  const time = Date.parse(`${day}T00:00:00Z`);
  const weekday = new Date(time).getUTCDay();
  if (weekday === 0 || weekday === 6 || FIXED_HOLIDAYS.includes(day.slice(5))) return false;
  const sinceEaster = (time - easter(Number(day.slice(0, 4)))) / DAY;
  return ![1, 39, 50].includes(sinceEaster); // lundi de Pâques, Ascension, lundi de Pentecôte
}

// Le jour d'envoi ne compte pas : envoyée vendredi soir, la demande reste ouverte jusqu'à mercredi soir
function linkDeadline(sentAt) {
  let date = new Date(sentAt);
  for (let left = VALIDITY_WORKING_DAYS; left > 0;) {
    date = new Date(date.getTime() + DAY);
    if (isWorkingDay(parisDay(date))) left--;
  }
  return date;
}

function isLinkClosed({ expiresAt, departure, now = new Date(), enabled = expiryEnabled() }) {
  if (departure && String(departure).slice(0, 10) < parisDay(now)) return true;
  return Boolean(enabled && expiresAt && new Date(expiresAt) < now);
}

module.exports = { expiryEnabled, linkDeadline, isLinkClosed };
