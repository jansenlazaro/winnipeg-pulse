// Incidents layer. Three live feeds merged into one list:
//   - City of Winnipeg lane/street closures            https://data.winnipeg.ca/d/h367-iifg
//   - Fire Paramedic Service calls flagged as a motor
//     vehicle incident (neighbourhood-level location)   https://data.winnipeg.ca/d/yg42-q284
//   - Manitoba 511 highway events around the city       (see mb511.js; needs MB511_API_KEY)

import { cached } from '../lib/cache.js';
import { fetchUpstream, socrata } from '../lib/http.js';
import { centroid, nudge, roundCoord } from '../lib/geo.js';
import { cityClock, floatingToMs, msToFloating, iso, winnipegNow, parseClock } from '../lib/time.js';
import { highwayEvents, mb511Configured } from './mb511.js';

// How far back collision responses are shown (default: the last three hours).
const COLLISION_WINDOW_HOURS = Math.min(24, Math.max(1, Number(process.env.COLLISION_WINDOW_HOURS) || 3));
const COLLISION_WINDOW_MS = COLLISION_WINDOW_HOURS * 3_600_000;
const text = (v) => (v || '').replace(/\s+/g, ' ').trim();

// ---- Lane closures -------------------------------------------------------

const closures = cached('closures', { ttlMs: 55_000 }, async () => {
  await cityClock();
  const rows = await fetchUpstream(
    socrata('h367-iifg', {
      select:
        'lane_closure_id,primary_street,cross_street,boundaries,direction,date_closed_from,date_closed_to,' +
        'traffic_effect,organization,time_closed_from,time_closed_to,status,complete_closure,latitude,longitude,geometry',
      where: "status in ('Current','Today')",
      limit: 2000,
    }),
  );
  const now = winnipegNow();
  return rows
    .filter((r) => r.latitude && r.longitude)
    .map((r) => {
      const from = parseClock(r.time_closed_from);
      const to = parseClock(r.time_closed_to);
      const allDay = from === null || to === null || from === to;
      const inHours = allDay || (from < to ? now.minutes >= from && now.minutes < to : now.minutes >= from || now.minutes < to);
      const full = r.complete_closure === 'Yes';
      return {
        id: `lc-${r.lane_closure_id}`,
        kind: 'closure',
        full,
        activeNow: inHours,
        title: text(r.primary_street),
        where: text(r.boundaries) || text(r.cross_street),
        direction: text(r.direction),
        detail: text(r.traffic_effect),
        organization: text(r.organization),
        startDate: r.date_closed_from?.slice(0, 10) || null,
        endDate: r.date_closed_to?.slice(0, 10) || null,
        hours: allDay ? null : `${r.time_closed_from} – ${r.time_closed_to}`,
        lat: Number(r.latitude),
        lon: Number(r.longitude),
        line: r.geometry?.type === 'MultiLineString' ? r.geometry.coordinates.map((part) => part.map(roundCoord)) : null,
        source: 'City of Winnipeg',
      };
    });
});

// ---- Collision responses (WFPS) -----------------------------------------

// Neighbourhood polygons only change with boundary reviews; centroids are computed
// once a day and the polygons discarded.
const neighbourhoods = cached('neighbourhoods', { ttlMs: 24 * 3_600_000, maxStaleMs: 7 * 24 * 3_600_000 }, async () => {
  const rows = await fetchUpstream(socrata('8k6x-xxsy', { select: 'name,location', limit: 1000 }), { timeoutMs: 40_000 });
  const map = new Map();
  for (const r of rows) {
    const c = centroid(r.location);
    if (c) map.set(r.name.trim().toLowerCase(), c);
  }
  return map;
});

const collisions = cached('collisions', { ttlMs: 55_000 }, async () => {
  const [hoods] = await Promise.all([neighbourhoods(), cityClock()]);

  const rows = await fetchUpstream(
    socrata('yg42-q284', {
      where: `motor_vehicle_incident = 'YES' AND call_time >= '${msToFloating(Date.now() - COLLISION_WINDOW_MS)}'`,
      order: 'call_time DESC',
      limit: 300,
    }),
  );
  const items = [];
  for (const r of rows) {
    const hood = text(r.neighbourhood);
    const centre = hoods.data?.get(hood.toLowerCase());
    if (!centre) continue; // "Outside Winnipeg" and unmatched names cannot be placed
    const pos = nudge(centre, r.incident_number);
    const units = text(r.units).split(',').filter(Boolean);
    items.push({
      id: `mv-${r.incident_number}`,
      kind: 'collision',
      active: !r.closed_time,
      title: `Collision response · ${hood}`,
      where: hood,
      ward: text(r.ward),
      detail: r.incident_type === 'Medical Response' ? 'Paramedic response to a motor vehicle incident' : 'Fire and rescue response to a motor vehicle incident',
      responseType: text(r.incident_type),
      units: units.length,
      startedAt: iso(floatingToMs(r.call_time)),
      clearedAt: r.closed_time ? iso(floatingToMs(r.closed_time)) : null,
      lat: pos.lat,
      lon: pos.lon,
      approximate: true,
      source: 'Winnipeg Fire Paramedic Service',
    });
  }
  return items;
});

// ---- Merge ----------------------------------------------------------------

export async function incidents() {
  const [c, m, h] = await Promise.all([closures(), collisions(), highwayEvents()]);
  const feeds = [
    { key: 'closures', label: 'City lane closures', ...feedState(c) },
    { key: 'collisions', label: 'Fire Paramedic collision calls', ...feedState(m) },
    { key: 'highway', label: 'Manitoba 511 highway events', ...(mb511Configured() ? feedState(h) : { status: 'nokey', count: 0, fetchedAt: null, error: null }) },
  ];
  const items = [...(c.data || []), ...(m.data || []), ...(h.data || [])];
  const fetched = [c, m, h].map((x) => x.fetchedAt).filter(Boolean);
  return {
    data: fetched.length
      ? {
          summary: {
            closures: (c.data || []).length,
            fullClosures: (c.data || []).filter((x) => x.full).length,
            collisionsActive: (m.data || []).filter((x) => x.active).length,
            collisionsRecent: (m.data || []).length,
            collisionWindowHours: COLLISION_WINDOW_HOURS,
            highway: (h.data || []).length,
          },
          feeds,
          items,
        }
      : null,
    fetchedAt: fetched.length ? Math.min(...fetched) : null,
    stale: [c, m].some((x) => x.stale),
    error: [c, m, h].map((x) => x.error).filter(Boolean).join('; ') || null,
  };
}

function feedState(x) {
  return {
    status: x.data === null ? 'offline' : x.stale ? 'stale' : 'live',
    count: x.data?.length ?? 0,
    fetchedAt: iso(x.fetchedAt),
    error: x.error,
  };
}
