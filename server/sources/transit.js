// Transit layer.
//   - Bus detours and stop disruptions: City of Winnipeg open data (no key)
//       https://data.winnipeg.ca/d/fxq5-ign2
//   - Live service: Winnipeg Transit Open Data Web Service (free key, WINNIPEG_TRANSIT_API_KEY)
//       https://api.winnipegtransit.com

import { cached } from '../lib/cache.js';
import { fetchUpstream, socrata } from '../lib/http.js';
import { cityClock, floatingToMs, iso } from '../lib/time.js';
import { touch, liveSnapshot } from './transit-live.js';

export const transitConfigured = () => Boolean(process.env.WINNIPEG_TRANSIT_API_KEY?.trim());

const decode = (s) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"');

/** Detour descriptions arrive as HTML; reduce them to plain paragraphs and bullet lines. */
function htmlToLines(html) {
  return decode(
    (html || '')
      .replace(/<li[^>]*>/gi, '\n• ')
      .replace(/<\/(p|ul|li|div)>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l && l !== '•');
}

const detours = cached('transit-detours', { ttlMs: 55_000 }, async () => {
  await cityClock();
  const rows = await fetchUpstream(
    socrata('fxq5-ign2', {
      select: 'id,title,description,start_date,end_date,additional_attributes,location_point',
      where: "subcategory = 'Bus stops' AND status = 'Active'",
      order: 'start_date DESC',
      limit: 200,
    }),
  );
  return rows.map((r) => {
    const points = r.location_point?.coordinates || [];
    let stops = [];
    try {
      stops = JSON.parse(r.additional_attributes || '{}').stops || [];
    } catch {
      /* attributes are optional */
    }
    const title = (r.title || 'Detour').replace(/^\([^)]*\)\s*/, '');
    const routes = [...new Set((title.match(/\b(?:[A-Z]{1,2}\d{1,3}|\d{2,3})\b/g) || []).filter((x) => !stops.includes(Number(x))))];
    const lat = points.length ? points.reduce((a, p) => a + p[1], 0) / points.length : null;
    const lon = points.length ? points.reduce((a, p) => a + p[0], 0) / points.length : null;
    return {
      id: `dt-${r.id}`,
      kind: 'detour',
      title,
      routes,
      lines: htmlToLines(r.description),
      stopCount: stops.length,
      stopPoints: points,
      startedAt: iso(floatingToMs(r.start_date)),
      lat,
      lon,
      source: 'City of Winnipeg',
    };
  }).filter((d) => d.lat !== null);
});

export async function transit() {
  const d = await detours();
  if (!transitConfigured()) {
    return {
      data: d.data ? { live: 'nokey', summary: { detours: d.data.length, buses: 0, onTime: null, late: 0, early: 0 }, status: null, detours: d.data, buses: [], advisories: [] } : null,
      fetchedAt: d.fetchedAt,
      stale: d.stale,
      error: d.error,
    };
  }
  touch();
  const live = liveSnapshot();
  const liveState = live.phase === 'error' ? 'offline' : live.phase === 'live' ? 'live' : 'warming';
  return {
    data: {
      live: liveState,
      liveError: live.error,
      summary: { detours: d.data?.length ?? 0, ...live.summary },
      status: live.status,
      detours: d.data || [],
      buses: live.buses,
      advisories: live.advisories,
    },
    fetchedAt: Date.now(),
    stale: false,
    error: d.error || live.error,
  };
}
