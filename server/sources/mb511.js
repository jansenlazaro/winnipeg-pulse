// Manitoba 511 (Government of Manitoba) developer API: highway cameras, events
// and road conditions. Free developer key required: https://www.manitoba511.ca/developers/doc
// Licence: OpenMB Information and Data Use Licence.
//
// The API allows 10 calls per 60 seconds. This module makes at most ~2 per minute:
// events every minute, the camera list and road conditions every five.

import { cached } from '../lib/cache.js';
import { fetchUpstream } from '../lib/http.js';
import { inRegion, roundCoord } from '../lib/geo.js';
import { iso } from '../lib/time.js';

const BASE = 'https://www.manitoba511.ca/api/v2/get';
const key = () => process.env.MB511_API_KEY?.trim() || '';

export const mb511Configured = () => Boolean(key());

const NOT_CONFIGURED = { data: null, fetchedAt: null, stale: false, error: null };

function api(resource) {
  return fetchUpstream(`${BASE}/${resource}?key=${encodeURIComponent(key())}&format=json`, { timeoutMs: 20_000 });
}

/** Case-insensitive property read: the 511 platform mixes PascalCase and camelCase across versions. */
function pick(obj, ...names) {
  if (!obj) return undefined;
  for (const name of names) {
    if (obj[name] !== undefined && obj[name] !== null) return obj[name];
    const lower = name.toLowerCase();
    for (const k of Object.keys(obj)) if (k.toLowerCase() === lower && obj[k] !== null) return obj[k];
  }
  return undefined;
}

const clean = (v) => (v === undefined || v === null ? '' : String(v).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

/** 511 timestamps arrive as epoch seconds, epoch ms or ISO strings depending on the field. */
function toMs(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
  if (/^\d+$/.test(v)) return toMs(Number(v));
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

// ---- Cameras -------------------------------------------------------------

const cameraList = cached('mb511-cameras', { ttlMs: 5 * 60_000, maxStaleMs: 30 * 60_000 }, async () => {
  const rows = await api('cameras');
  const cameras = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const lat = Number(pick(r, 'Latitude'));
    const lon = Number(pick(r, 'Longitude'));
    if (!inRegion(lat, lon)) continue;
    // Newer API versions nest one or more views per camera site; older ones are flat.
    const rawViews = pick(r, 'Views');
    const views = (Array.isArray(rawViews) && rawViews.length ? rawViews : [r])
      .map((v) => ({
        url: pick(v, 'Url', 'ImageUrl'),
        description: clean(pick(v, 'Description', 'Name')),
        status: clean(pick(v, 'Status')) || 'Enabled',
      }))
      .filter((v) => typeof v.url === 'string' && /^https?:\/\//i.test(v.url) && !/disabled/i.test(v.status));
    if (!views.length) continue;
    const id = String(pick(r, 'Id', 'ID'));
    cameras.push({
      id: `cam-${id}`,
      name: clean(pick(r, 'Location', 'Name', 'Description')) || `Camera ${id}`,
      roadway: clean(pick(r, 'Roadway', 'RoadwayName')),
      direction: clean(pick(r, 'Direction')).replace(/^unknown$/i, ''),
      lat,
      lon,
      views,
    });
  }
  cameras.sort((a, b) => a.name.localeCompare(b.name));
  return cameras;
});

export async function cameras() {
  if (!mb511Configured()) return NOT_CONFIGURED;
  const res = await cameraList();
  if (!res.data) return res;
  // Clients get proxied image paths, never the upstream URLs.
  return {
    ...res,
    data: res.data.map((c) => ({
      ...c,
      views: c.views.map((v, i) => ({ description: v.description, image: `/api/cameras/${c.id.slice(4)}/${i}.jpg` })),
    })),
  };
}

// Snapshots are re-fetched at most once a minute per view, however many people are watching.
const snapshots = new Map();

export async function cameraImage(cameraId, viewIndex) {
  if (!mb511Configured()) return null;
  const list = (await cameraList()).data;
  const view = list?.find((c) => c.id === `cam-${cameraId}`)?.views[viewIndex];
  if (!view) return null;
  const cacheKey = `${cameraId}/${viewIndex}`;
  if (!snapshots.has(cacheKey)) {
    snapshots.set(
      cacheKey,
      cached(`camera-image-${cacheKey}`, { ttlMs: 55_000, maxStaleMs: 5 * 60_000 }, async () => {
        const img = await fetchUpstream(view.url, { as: 'buffer', timeoutMs: 15_000, maxBytes: 3_000_000 });
        if (!/^image\//i.test(img.contentType)) throw new Error(`camera returned ${img.contentType}`);
        if (img.body.length > 3_000_000) throw new Error('camera image too large');
        return img;
      }),
    );
  }
  return snapshots.get(cacheKey)();
}

// ---- Highway events -----------------------------------------------------

const events = cached('mb511-events', { ttlMs: 55_000 }, async () => {
  const rows = await api('event');
  const now = Date.now();
  const items = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const lat = Number(pick(r, 'Latitude'));
    const lon = Number(pick(r, 'Longitude'));
    if (!inRegion(lat, lon)) continue;
    const end = toMs(pick(r, 'PlannedEndDate'));
    if (end && end < now) continue;
    const start = toMs(pick(r, 'StartDate', 'Reported'));
    if (start && start > now + 12 * 3_600_000) continue; // not in effect yet
    const type = clean(pick(r, 'EventType')) || 'event';
    const subType = clean(pick(r, 'EventSubType'));
    const roadway = clean(pick(r, 'RoadwayName'));
    const lat2 = Number(pick(r, 'LatitudeSecondary'));
    const lon2 = Number(pick(r, 'LongitudeSecondary'));
    items.push({
      id: `hw-${pick(r, 'ID', 'Id')}`,
      kind: 'highway',
      category: /clos/i.test(type) || pick(r, 'IsFullClosure') === true ? 'closure' : /accident|incident|collision/i.test(type) ? 'incident' : /construction|roadwork/i.test(type) ? 'roadwork' : 'event',
      full: pick(r, 'IsFullClosure') === true,
      title: [roadway, subType || type].filter(Boolean).join(' · ') || 'Highway event',
      where: clean(pick(r, 'DirectionOfTravel')).replace(/^unknown$/i, ''),
      detail: clean(pick(r, 'Description')),
      comment: clean(pick(r, 'Comment')),
      lanes: clean(pick(r, 'LanesAffected')),
      severity: clean(pick(r, 'Severity')),
      startedAt: iso(start),
      updatedAt: iso(toMs(pick(r, 'LastUpdated'))),
      endsAt: iso(end),
      lat,
      lon,
      line: Number.isFinite(lat2) && Number.isFinite(lon2) && lat2 && lon2 ? [[roundCoord([lon, lat]), roundCoord([lon2, lat2])]] : null,
      source: 'Manitoba 511',
    });
  }
  return items;
});

export async function highwayEvents() {
  return mb511Configured() ? events() : NOT_CONFIGURED;
}
