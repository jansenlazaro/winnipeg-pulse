// Live transit engine for Winnipeg Transit's Open Data Web Service (v4).
// https://api.winnipegtransit.com  (free key: WINNIPEG_TRANSIT_API_KEY)
//
// The service publishes live arrival predictions per stop and per trip, not
// vehicle coordinates, and allows 100 requests a minute. So this engine:
//
//   1. learns the network once a day: every route and the stops along it
//   2. watches a small set of "lookout" stops chosen to cover every route in
//      both directions; one schedule call there reveals every trip passing
//      within the hour, with its live delay
//   3. fetches each newly seen trip's stop-by-stop timetable once
//   4. places each bus between its stops from those predicted times
//
// It runs only while someone is looking at the map, stays well under the rate
// limit (under 80 requests a minute while warming up, fewer once steady),
// and keeps everything in memory.

import { fetchUpstream, UpstreamError } from '../lib/http.js';
import { floatingToMs, msToFloating, cityClock } from '../lib/time.js';
import { inRegion } from '../lib/geo.js';

const BASE = 'https://api.winnipegtransit.com/v4';
const apiKey = () => process.env.WINNIPEG_TRANSIT_API_KEY?.trim() || '';

const RATE_PER_SECOND = 1.3; // ~78/min; with stop lookups (below) the total stays under the 100/min limit
const BURST = 6;
const MAX_INFLIGHT = 4;
const ACTIVE_WINDOW_MS = 150_000; // keep working this long after the last viewer request
const LOOKOUT_INTERVAL_MS = 5 * 60_000;
const LOOKOUT_BACK_MIN = 45; // a bus that passed a lookout longer ago than this has usually finished its trip
const LOOKOUT_AHEAD_MIN = 35;
const FETCH_AHEAD_MS = 25 * 60_000; // fetch a trip's timetable once it is this close to a lookout
const NETWORK_TTL_MS = 20 * 3_600_000;
const INFO_TTL_MS = 5 * 60_000;
const DEPARTURES_TTL_MS = 30_000;
const USER_CALLS_PER_MINUTE = 16;

const PRIORITY = { user: 0, trip: 1, lookout: 2, info: 3, network: 4 };

const engine = {
  phase: 'idle', // idle | warming | live | error
  error: null,
  lastTouch: 0,
  networkAt: 0,
  routes: new Map(), // key -> { key, label, name, loaded }
  stops: new Map(), // number -> { number, name, lat, lon, direction, routes:Set }
  lookouts: new Map(), // stop number -> { lastPoll, covers:Set<"route|direction"> }
  covered: new Set(),
  trips: new Map(), // trip key -> trip
  pending: new Map(), // trip key -> { passAt }
  finished: new Map(), // trip key -> finishedAt (so ended trips are not re-fetched)
  queue: [],
  queued: new Set(),
  inflight: 0,
  tokens: BURST,
  lastRefill: Date.now(),
  backoffUntil: 0,
  calls: [], // timestamps of recent upstream calls
  userCalls: [],
  advisories: [],
  status: null,
  infoAt: 0,
  departures: new Map(), // stop number -> { at, data, promise }
  timer: null,
};

// ---- Upstream access ---------------------------------------------------------

/** hyphen-case -> camelCase, recursively, so v3/v4 field spellings both work. */
function camel(value) {
  if (Array.isArray(value)) return value.map(camel);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = camel(v);
    return out;
  }
  return value;
}

async function call(path, params = {}) {
  const url = new URL(`${BASE}/${path}.json`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('api-key', apiKey());
  engine.calls.push(Date.now());
  try {
    return camel(await fetchUpstream(url.toString(), { timeoutMs: 20_000 }));
  } catch (err) {
    // Never let the key leak into logs or API responses.
    const message = String(err.message || err).replaceAll(apiKey(), '***');
    if (/invalid api key/i.test(message)) {
      engine.phase = 'error';
      engine.error = 'Winnipeg Transit rejected the API key';
      engine.errorAt = Date.now();
    } else if (err instanceof UpstreamError && (err.status === 429 || err.status === 503)) {
      engine.backoffUntil = Date.now() + 60_000;
    }
    throw new Error(message);
  }
}

function enqueue(id, priority, run) {
  if (engine.queued.has(id)) return;
  engine.queued.add(id);
  engine.queue.push({ id, priority, run, at: Date.now() });
}

function pump() {
  const now = Date.now();
  engine.tokens = Math.min(BURST, engine.tokens + ((now - engine.lastRefill) / 1000) * RATE_PER_SECOND);
  engine.lastRefill = now;
  if (now < engine.backoffUntil || engine.phase === 'error') return;
  engine.queue.sort((a, b) => a.priority - b.priority || a.at - b.at);
  while (engine.tokens >= 1 && engine.inflight < MAX_INFLIGHT && engine.queue.length) {
    const job = engine.queue.shift();
    engine.tokens -= 1;
    engine.inflight += 1;
    job
      .run()
      .catch((err) => console.warn(`[transit] ${job.id}: ${err.message}`))
      .finally(() => {
        engine.inflight -= 1;
        engine.queued.delete(job.id);
      });
  }
}

// ---- Parsing helpers ---------------------------------------------------------------

const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const truthy = (v) => v === true || v === 'true';

function stopFrom(raw) {
  const geo = raw?.centre?.geographic;
  const lat = Number(geo?.latitude);
  const lon = Number(geo?.longitude);
  if (!raw || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { number: String(raw.number ?? raw.key), name: String(raw.name || `Stop ${raw.number}`), lat, lon, direction: raw.direction || '' };
}

function timesFrom(times) {
  const sched = floatingToMs(times?.departure?.scheduled || times?.arrival?.scheduled);
  const est = floatingToMs(times?.departure?.estimated || times?.arrival?.estimated) ?? sched;
  return { sched, est };
}

const routeLabel = (route) => String(route?.badgeLabel ?? route?.number ?? route?.key ?? '');

// ---- 1. Network: routes and their stops ----------------------------------------------

async function loadRoutes() {
  const body = await call('routes');
  engine.routes.clear();
  for (const r of arr(body.routes)) {
    const key = String(r.key);
    engine.routes.set(key, { key, label: routeLabel(r), name: String(r.name || ''), loaded: false });
  }
  engine.networkAt = Date.now();
  engine.lookouts.clear();
  engine.covered.clear();
  for (const route of engine.routes.values()) enqueue(`route-stops:${route.key}`, PRIORITY.network, () => loadRouteStops(route));
}

async function loadRouteStops(route) {
  const body = await call('stops', { route: route.key });
  const byDirection = new Map();
  for (const raw of arr(body.stops)) {
    const s = stopFrom(raw);
    if (!s || !inRegion(s.lat, s.lon)) continue;
    const existing = engine.stops.get(s.number);
    if (existing) existing.routes.add(route.key);
    else engine.stops.set(s.number, { ...s, routes: new Set([route.key]) });
    if (!byDirection.has(s.direction)) byDirection.set(s.direction, []);
    byDirection.get(s.direction).push(s.number);
  }
  route.loaded = true;
  // Lookouts: for the route's two main directions, reuse a stop that is already a
  // lookout if one serves this route in that direction, otherwise add the stop that
  // serves the most routes (so one call covers as many routes as possible).
  const main = [...byDirection.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 2);
  for (const [direction, numbers] of main) {
    const tag = `${route.key}|${direction}`;
    if (engine.covered.has(tag)) continue;
    const reuse = numbers.find((n) => engine.lookouts.has(n));
    const pick = reuse ?? numbers.reduce((best, n) => (engine.stops.get(n).routes.size > engine.stops.get(best).routes.size ? n : best), numbers[Math.floor(numbers.length / 2)]);
    if (!engine.lookouts.has(pick)) engine.lookouts.set(pick, { lastPoll: 0, covers: new Set() });
    engine.lookouts.get(pick).covers.add(tag);
    engine.covered.add(tag);
  }
}

// ---- 2. Lookout stops: discover trips and refresh their delays ------------------------

async function pollLookout(number) {
  const lookout = engine.lookouts.get(number);
  if (!lookout) return;
  const now = Date.now();
  lookout.lastPoll = now;
  const body = await call(`stops/${number}/schedule`, { start: msToFloating(now - LOOKOUT_BACK_MIN * 60_000), end: msToFloating(now + LOOKOUT_AHEAD_MIN * 60_000) });
  ingestStopSchedule(body.stopSchedule);
}

function tripKeyOf(scheduledStop) {
  if (scheduledStop.tripKey !== undefined) return String(scheduledStop.tripKey);
  // Older API versions encode it in the scheduled-stop key as "<trip>-<sequence>".
  const m = /^(\d+)-\d+$/.exec(String(scheduledStop.key || ''));
  return m ? m[1] : null;
}

function ingestStopSchedule(schedule) {
  if (!schedule) return;
  const stopNumber = String(schedule.stop?.number ?? schedule.stop?.key ?? '');
  const now = Date.now();
  for (const rs of arr(schedule.routeSchedules)) {
    for (const ss of arr(rs.scheduledStops)) {
      const key = tripKeyOf(ss);
      if (!key || truthy(ss.cancelled) || engine.finished.has(key)) continue;
      const { sched, est } = timesFrom(ss.times);
      if (!sched) continue;
      const trip = engine.trips.get(key);
      if (trip) applyDelay(trip, stopNumber, est - sched, now);
      else if (!engine.pending.has(key)) engine.pending.set(key, { passAt: est, destination: String(ss.variant?.name || '') });
    }
  }
}

/** A fresh prediction at one stop shifts every stop the bus has not reached yet. */
function applyDelay(trip, stopNumber, delayMs, now) {
  const i = trip.stops.findIndex((s) => s.number === stopNumber);
  if (i === -1 || trip.stops[i].est < now - 30_000) return; // already passed: its "estimate" is history
  const shift = delayMs - (trip.stops[i].est - trip.stops[i].sched);
  if (Math.abs(shift) >= 1000) {
    for (const s of trip.stops) if (s.est >= now - 30_000) s.est += shift;
  }
  trip.asOf = now;
}

// ---- 3. Trips ----------------------------------------------------------------------------

/** "15:01:00" (or a full timestamp) -> seconds since midnight; null when unreadable. */
function clockSeconds(value) {
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || ''));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0) : null;
}

/**
 * A trip's timetable gives clock times with no date. Rebuild real timestamps:
 * keep the stops in the order given (rolling past midnight when the clock wraps),
 * then pick the service day that puts the trip closest to when we expect it.
 */
function datedStops(rawStops, expectedAt) {
  const DAY = 86_400;
  const stops = [];
  let previous = -Infinity;
  for (const ss of rawStops) {
    if (truthy(ss.cancelled)) continue;
    const stop = stopFrom(ss.stop);
    let sched = clockSeconds(ss.times?.departure?.scheduled ?? ss.times?.arrival?.scheduled);
    if (!stop || sched === null) continue;
    while (sched < previous - DAY / 2) sched += DAY;
    previous = sched;
    let est = clockSeconds(ss.times?.departure?.estimated ?? ss.times?.arrival?.estimated) ?? sched;
    while (est - sched > DAY / 2) est -= DAY;
    while (sched - est > DAY / 2) est += DAY;
    stops.push({ number: stop.number, name: stop.name, lat: stop.lat, lon: stop.lon, sched, est });
  }
  if (stops.length < 2) return stops;
  const midnight = floatingToMs(`${msToFloating(expectedAt).slice(0, 10)}T00:00:00`);
  const middle = ((stops[0].sched + stops[stops.length - 1].sched) / 2) * 1000;
  const dayStart = [-1, 0, 1].map((d) => midnight + d * DAY * 1000).reduce((best, start) => (Math.abs(start + middle - expectedAt) < Math.abs(best + middle - expectedAt) ? start : best));
  for (const stop of stops) {
    stop.sched = dayStart + stop.sched * 1000;
    stop.est = dayStart + stop.est * 1000;
  }
  return stops;
}

async function loadTrip(key) {
  const hint = engine.pending.get(key) || {};
  engine.pending.delete(key);
  const body = await call(`trips/${key}`);
  const raw = body.trip || body;
  const stops = datedStops(arr(raw.scheduledStops), hint.passAt || Date.now());
  if (stops.length < 2) {
    engine.finished.set(key, Date.now());
    return;
  }
  if (stops[0].sched > Date.now() + 2 * 3_600_000) return; // hours away: a lookout will find it again nearer the time
  const routeKey = String(raw.variant?.key ?? '').split('-')[0];
  const route = engine.routes.get(routeKey) || [...engine.routes.values()].find((r) => r.label === routeKey);
  const lastStop = stops[stops.length - 1].name.replace(/^(North|South|East|West)bound\s+/i, '');
  engine.trips.set(key, {
    key,
    route: route?.label || routeKey,
    routeName: route?.name || '',
    // The destination comes from the stop schedule that revealed the trip; a trip
    // reached by following a bus onto its next run is described by its last stop.
    destination: hint.destination || String(raw.variant?.name || '') || lastStop,
    bus: raw.bus?.key !== undefined ? String(raw.bus.key) : null,
    bikeRack: truthy(raw.bus?.bikeRack),
    wifi: truthy(raw.bus?.wifi),
    nextTripKey: raw.nextTripKey ? String(raw.nextTripKey) : null,
    stops,
    asOf: Date.now(),
  });
}

function sweepTrips(now) {
  for (const [key, trip] of engine.trips) {
    const last = trip.stops[trip.stops.length - 1];
    if (last.est < now - 45_000) {
      engine.trips.delete(key);
      engine.finished.set(key, now);
      // The same bus usually starts another trip: follow the chain without waiting for a lookout.
      if (trip.nextTripKey && !engine.finished.has(trip.nextTripKey) && !engine.trips.has(trip.nextTripKey) && !engine.pending.has(trip.nextTripKey)) engine.pending.set(trip.nextTripKey, { passAt: now });
    }
  }
  for (const [key, at] of engine.finished) if (now - at > 4 * 3_600_000) engine.finished.delete(key);
  for (const [key, p] of engine.pending) if (p.passAt < now - 2 * 3_600_000) engine.pending.delete(key);
}

// ---- Advisories and service status -------------------------------------------------------

async function loadInfo() {
  engine.infoAt = Date.now();
  const [adv, status] = await Promise.allSettled([call('service-advisories', { 'max-age': 7, limit: 12 }), call('statuses/schedule')]);
  if (adv.status === 'fulfilled') {
    engine.advisories = arr(adv.value.serviceAdvisories)
      .map((a) => ({
        id: `adv-${a.key}`,
        title: String(a.title || 'Service advisory'),
        body: String(a.body || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\*\*/g, '')
          .replace(/^\*+ /gm, '• ')
          .replace(/[ \t]+/g, ' ')
          .replace(/\n\s*\n+/g, '\n')
          .trim()
          .slice(0, 1200),
        priority: Number(a.priority) || 5,
        updatedAt: new Date(floatingToMs(a.updatedAt) || Date.now()).toISOString(),
      }))
      .sort((a, b) => a.priority - b.priority);
  }
  if (status.status === 'fulfilled') {
    const s = status.value.status || arr(status.value.statuses)[0];
    engine.status = s ? { value: String(s.value || ''), message: String(s.message || '') } : null;
  }
}

// ---- Planner ---------------------------------------------------------------------------------

function plan() {
  const now = Date.now();
  if (now - engine.lastTouch > ACTIVE_WINDOW_MS) {
    // Nobody is watching: stop calling upstream. State is kept briefly, then rebuilt.
    clearInterval(engine.timer);
    engine.timer = null;
    engine.queue.length = 0;
    engine.queued.clear();
    if (engine.phase !== 'error') engine.phase = 'idle';
    return;
  }
  engine.calls = engine.calls.filter((t) => now - t < 60_000);
  sweepTrips(now);

  if (!engine.routes.size || now - engine.networkAt > NETWORK_TTL_MS) enqueue('routes', PRIORITY.network, loadRoutes);
  if (now - engine.infoAt > INFO_TTL_MS) enqueue('info', PRIORITY.info, loadInfo);

  for (const [number, lookout] of engine.lookouts) {
    if (now - lookout.lastPoll > LOOKOUT_INTERVAL_MS) enqueue(`lookout:${number}`, PRIORITY.lookout, () => pollLookout(number));
  }
  // Trips nearest a lookout right now are certainly on the road: fetch those first.
  const due = [...engine.pending.entries()].filter(([, p]) => p.passAt - now < FETCH_AHEAD_MS).sort((a, b) => Math.abs(a[1].passAt - now) - Math.abs(b[1].passAt - now));
  for (const [key] of due.slice(0, 40)) enqueue(`trip:${key}`, PRIORITY.trip, () => loadTrip(key));

  if (engine.phase !== 'error') {
    const routesLoaded = engine.routes.size && [...engine.routes.values()].every((r) => r.loaded);
    const lookoutsPolled = engine.lookouts.size && [...engine.lookouts.values()].every((l) => l.lastPoll);
    engine.phase = routesLoaded && lookoutsPolled && due.length < 15 ? 'live' : 'warming';
  }
  pump();
}

/** Called on every /api/transit request: wakes the engine and keeps it running. */
export function touch() {
  if (!apiKey()) return;
  engine.lastTouch = Date.now();
  if (engine.phase === 'error' && Date.now() - (engine.errorAt || 0) > 5 * 60_000) {
    engine.phase = 'idle'; // retry a rejected key occasionally
    engine.error = null;
  }
  if (!engine.timer) {
    if (engine.phase === 'idle') engine.phase = 'warming';
    cityClock().catch(() => {});
    engine.timer = setInterval(plan, 500);
    engine.timer.unref?.();
  }
}

// ---- Output ------------------------------------------------------------------------------------

function statusOf(delaySeconds) {
  if (delaySeconds > 600) return 'verylate';
  if (delaySeconds > 180) return 'late';
  if (delaySeconds < -60) return 'early';
  return 'ontime';
}

export function liveSnapshot() {
  const now = Date.now();
  const buses = [];
  for (const trip of engine.trips.values()) {
    const stops = trip.stops;
    if (stops[0].est > now + 90_000 || stops[stops.length - 1].est < now) continue; // not started yet, or finished
    let next = stops.findIndex((s) => s.est >= now);
    if (next === -1) continue;
    const from = Math.max(0, next - 1);
    // Enough of the predicted path for the client to animate until its next poll.
    const path = [];
    for (let i = from; i < stops.length && (path.length < 4 || stops[i].est < now + 4 * 60_000); i++) path.push([stops[i].est, stops[i].lon, stops[i].lat]);
    const delay = Math.round((stops[next].est - stops[next].sched) / 1000);
    buses.push({
      id: `bus-${trip.key}`,
      route: trip.route,
      routeName: trip.routeName,
      destination: trip.destination,
      bus: trip.bus,
      bikeRack: trip.bikeRack,
      wifi: trip.wifi,
      delay,
      status: statusOf(delay),
      nextStop: { name: stops[next].name, eta: new Date(stops[next].est).toISOString() },
      upcoming: stops.slice(next, next + 6).map((s) => ({ name: s.name, eta: new Date(s.est).toISOString() })),
      path,
      asOf: new Date(trip.asOf).toISOString(),
    });
  }
  const rated = buses.length;
  const onTime = buses.filter((b) => b.status === 'ontime').length;
  return {
    phase: engine.phase,
    error: engine.error,
    buses,
    advisories: engine.advisories,
    status: engine.status,
    summary: {
      buses: rated,
      onTime: rated ? Math.round((onTime / rated) * 100) : null,
      late: buses.filter((b) => b.status === 'late' || b.status === 'verylate').length,
      early: buses.filter((b) => b.status === 'early').length,
    },
  };
}

/** Stops inside a bounding box, served from memory (no upstream call). */
export function stopsInBox(west, south, east, north, limit = 400) {
  const out = [];
  for (const s of engine.stops.values()) {
    if (s.lon >= west && s.lon <= east && s.lat >= south && s.lat <= north) {
      out.push({ id: `st-${s.number}`, number: s.number, name: s.name, lat: s.lat, lon: s.lon });
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Live departures for one stop. Shared 30 s cache; user lookups are rate-capped. */
export async function departures(number) {
  if (!apiKey()) return { ok: false, status: 503, error: 'Live departures need the Winnipeg Transit API key.' };
  if (!/^\d{4,6}$/.test(number)) return { ok: false, status: 404, error: 'Unknown stop.' };
  const now = Date.now();
  const hit = engine.departures.get(number);
  if (hit && now - hit.at < DEPARTURES_TTL_MS) return hit.promise;
  // Answer straight away rather than queue behind a service that is refusing calls.
  if (engine.phase === 'error' || now < engine.backoffUntil) return { ok: false, status: 503, error: 'Winnipeg Transit is not answering right now. Try again shortly.' };
  engine.userCalls = engine.userCalls.filter((t) => now - t < 60_000);
  if (engine.userCalls.length >= USER_CALLS_PER_MINUTE) return { ok: false, status: 429, error: 'Lots of people are checking stops right now. Try again in a moment.' };
  engine.userCalls.push(now);
  touch(); // only a lookup that will really call upstream wakes the engine

  const promise = new Promise((resolve) => {
    enqueue(`departures:${number}:${now}`, PRIORITY.user, async () => {
      try {
        const body = await call(`stops/${number}/schedule`, { 'max-results-per-route': 3 });
        const schedule = body.stopSchedule;
        ingestStopSchedule(schedule);
        const list = [];
        for (const rs of arr(schedule?.routeSchedules)) {
          for (const ss of arr(rs.scheduledStops)) {
            const { sched, est } = timesFrom(ss.times);
            if (!sched) continue;
            const name = String(ss.variant?.name || '');
            const delay = Math.round((est - sched) / 1000);
            list.push({
              route: routeLabel(rs.route),
              destination: name || String(rs.route?.name || ''),
              scheduled: new Date(sched).toISOString(),
              estimated: new Date(est).toISOString(),
              delay,
              status: statusOf(delay),
              cancelled: truthy(ss.cancelled),
            });
          }
        }
        list.sort((a, b) => Date.parse(a.estimated) - Date.parse(b.estimated));
        resolve({ ok: true, fetchedAt: new Date().toISOString(), data: { stop: stopFrom(schedule?.stop), departures: list.slice(0, 18) } });
      } catch (err) {
        engine.departures.delete(number);
        resolve({ ok: false, status: 502, error: 'Winnipeg Transit did not answer. Try again shortly.' });
      }
    });
    pump();
  });
  engine.departures.set(number, { at: now, promise });
  if (engine.departures.size > 500) for (const [k, v] of engine.departures) if (now - v.at > DEPARTURES_TTL_MS) engine.departures.delete(k);
  return promise;
}

export function engineStatus() {
  const now = Date.now();
  return {
    phase: engine.phase,
    error: engine.error,
    callsLastMinute: engine.calls.filter((t) => now - t < 60_000).length,
    queue: engine.queue.length,
    routes: engine.routes.size,
    stops: engine.stops.size,
    lookouts: engine.lookouts.size,
    trips: engine.trips.size,
    pendingTrips: engine.pending.size,
  };
}
