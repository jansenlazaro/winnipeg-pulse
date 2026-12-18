// Formatting and DOM helpers.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

export const $ = (selector, root = document) => root.querySelector(selector);

/** "just now", "4 min ago", "2 h 10 min ago" */
export function ago(isoTime, now = Date.now()) {
  if (!isoTime) return '';
  const s = Math.max(0, Math.round((now - Date.parse(isoTime)) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 && h < 6 ? `${h} h ${m % 60} min ago` : `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** Compact age for tight spots: "12s", "4m", "2h" */
export function shortAge(isoTime, now = Date.now()) {
  if (!isoTime) return '';
  const s = Math.max(0, Math.round((now - Date.parse(isoTime)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

// Times are shown on Winnipeg's clock wherever the viewer is. The server sends the
// city's current UTC offset with each response (it works that out from the live
// data, because bundled time zone databases can lag behind rule changes).
let cityOffsetMinutes = -300;
export function setCityOffset(minutes) {
  if (Number.isFinite(minutes)) cityOffsetMinutes = minutes;
}
const cityDate = (isoTime) => new Date(Date.parse(isoTime) + cityOffsetMinutes * 60_000);

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
export const clock = (isoTime) => (isoTime ? timeFmt.format(cityDate(isoTime)) : '');

const dateTimeFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
export const dateTime = (isoTime) => (isoTime ? dateTimeFmt.format(cityDate(isoTime)) : '');

const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
/** Calendar date string (YYYY-MM-DD) -> "Dec 13, 2026" without time zone drift. */
export const day = (ymd) => (ymd ? dayFmt.format(new Date(`${ymd}T00:00:00Z`)) : '');

export function minutesUntil(isoTime, now = Date.now()) {
  return Math.round((Date.parse(isoTime) - now) / 60_000);
}

export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function matches(query, ...fields) {
  if (!query) return true;
  const q = query.toLowerCase();
  return fields.some((f) => f && String(f).toLowerCase().includes(q));
}

export const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(`wpgpulse:${key}`);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`wpgpulse:${key}`, JSON.stringify(value));
    } catch {
      /* private mode: preferences just do not persist */
    }
  },
};

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const isMobile = () => window.matchMedia('(max-width: 859px)').matches;
