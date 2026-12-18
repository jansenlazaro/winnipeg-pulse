// Time helpers.
//
// City of Winnipeg feeds publish "floating" timestamps: Winnipeg wall-clock time
// with no zone. Converting them needs Winnipeg's current UTC offset, and the
// time zone database bundled with Node can be out of date (Node 25 still had
// Winnipeg on UTC-6 in winter after Manitoba moved to UTC-5 year-round).
//
// So the offset starts from the runtime's database and is then corrected with
// one fact that needs no database: a live feed never contains rows from the
// future. If the newest fire/paramedic call would land in the future under the
// runtime's offset, the offset is too large and is reduced until it does not.
// A stalled feed can therefore only make things look older, never newer.

import { cached } from './cache.js';
import { fetchUpstream, socrata } from './http.js';

function runtimeOffsetHours() {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Winnipeg', timeZoneName: 'shortOffset' }).formatToParts(new Date());
    const m = /GMT([+-]\d+)/.exec(parts.find((p) => p.type === 'timeZoneName')?.value || '');
    if (m) return -Number(m[1]);
  } catch {
    /* fall through */
  }
  return 5;
}

let offsetHours = runtimeOffsetHours();

/** Hours behind UTC that Winnipeg wall-clock time currently is. */
export const winnipegOffsetHours = () => offsetHours;

function calibrate(latestFloating) {
  const asUtc = Date.parse(`${latestFloating}Z`);
  if (!Number.isFinite(asUtc)) return;
  const largestValid = Math.floor((Date.now() + 2 * 60_000 - asUtc) / 3_600_000);
  offsetHours = Math.max(4, Math.min(runtimeOffsetHours(), largestValid));
}

/** Await before converting City timestamps; re-checks the offset every ten minutes. */
export const cityClock = cached('city-clock', { ttlMs: 10 * 60_000, maxStaleMs: 24 * 3_600_000 }, async () => {
  const rows = await fetchUpstream(socrata('yg42-q284', { select: 'max(call_time) as latest' }));
  if (rows[0]?.latest) calibrate(rows[0].latest.slice(0, 19));
  return { offsetHours };
});

/** Winnipeg wall-clock timestamp ("2026-12-13T14:05:00") -> epoch ms. */
export function floatingToMs(floating) {
  if (!floating) return null;
  const asUtc = Date.parse(`${String(floating).slice(0, 19)}Z`);
  return Number.isFinite(asUtc) ? asUtc + offsetHours * 3_600_000 : null;
}

/** Epoch ms -> Winnipeg wall-clock timestamp, for upstream query filters. */
export function msToFloating(ms) {
  return new Date(ms - offsetHours * 3_600_000).toISOString().slice(0, 19);
}

export const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

/** Current Winnipeg wall-clock time as { date: 'YYYY-MM-DD', minutes: minutes since midnight }. */
export function winnipegNow(ms = Date.now()) {
  const wall = new Date(ms - offsetHours * 3_600_000);
  return { date: wall.toISOString().slice(0, 10), minutes: wall.getUTCHours() * 60 + wall.getUTCMinutes() };
}

/** "09:30 AM" -> minutes since midnight, or null. */
export function parseClock(text) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec((text || '').trim());
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3].toUpperCase() === 'PM') h += 12;
  return h * 60 + Number(m[2]);
}
