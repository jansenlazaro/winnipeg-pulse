// Traffic layer: City of Winnipeg "Real-Time Midblock Traffic Data".
// Radar count stations report lane-level volume and speed in 15-minute bins.
// https://data.winnipeg.ca/d/bh78-7qpb  (Canada Open Government Licence)

import { cached } from '../lib/cache.js';
import { fetchUpstream, socrata } from '../lib/http.js';
import { cityClock, floatingToMs, msToFloating, iso } from '../lib/time.js';

const DATASET = 'bh78-7qpb';
const BIN_MS = 15 * 60_000;
const TREND_BINS = 16; // four hours of history for the sparkline, read live from the portal
const DIRECTIONS = {
  N: { label: 'Northbound', bearing: 0 },
  E: { label: 'Eastbound', bearing: 90 },
  S: { label: 'Southbound', bearing: 180 },
  W: { label: 'Westbound', bearing: 270 },
};

const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

// Station names/coordinates and each direction's free-flow speed. Free flow is the
// average 85th-percentile speed over the past week, which is dominated by
// uncongested periods. Slow to compute upstream (~9 s), so refreshed rarely.
const reference = cached('traffic-reference', { ttlMs: 6 * 3_600_000, maxStaleMs: 48 * 3_600_000 }, async () => {
  await cityClock();
  const since = msToFloating(Date.now() - 7 * 24 * 3_600_000);
  const [freeFlow, meta] = await Promise.all([
    fetchUpstream(
      socrata(DATASET, {
        select: 'site_id,tracel_direction,avg(_85th_percentile_speed) as ff',
        where: `start_15_minute_bin >= '${since}' AND traffic_volume >= 10`,
        group: 'site_id,tracel_direction',
        limit: 500,
      }),
      { timeoutMs: 45_000 },
    ),
    fetchUpstream(
      socrata(DATASET, {
        select: 'site_id,location,location_street_block,point',
        where: `start_15_minute_bin >= '${msToFloating(Date.now() - 3 * 3_600_000)}'`,
        limit: 5000,
      }),
      { timeoutMs: 30_000 },
    ),
  ]);
  const ff = new Map(freeFlow.map((r) => [`${r.site_id}|${r.tracel_direction}`, num(r.ff)]));
  const sites = new Map();
  for (const r of meta) {
    const [lon, lat] = r.point?.coordinates || [];
    // The portal has rows where latitude was overwritten by longitude; skip them.
    if (!(lat > 49 && lat < 51 && lon < -96 && lon > -98)) continue;
    if (!sites.has(r.site_id)) sites.set(r.site_id, { name: r.location, block: r.location_street_block, lat, lon });
  }
  return { ff, sites };
});

function classify(speed, volume, freeFlow) {
  if (speed === null || volume === null) return { level: 'nodata', ratio: null };
  if (!freeFlow) return { level: 'nodata', ratio: null };
  // With only a handful of vehicles the median speed is noise, not congestion.
  if (volume < 4) return { level: 'quiet', ratio: null };
  const ratio = Math.min(1.2, speed / freeFlow);
  const level = ratio >= 0.85 ? 'free' : ratio >= 0.65 ? 'moderate' : ratio >= 0.45 ? 'slow' : 'jam';
  return { level, ratio: Math.round(ratio * 100) / 100 };
}

export const traffic = cached('traffic', { ttlMs: 55_000, maxStaleMs: 20 * 60_000 }, async () => {
  await cityClock();
  const ref = (await reference()).data;
  if (!ref) throw new Error('station reference data unavailable');

  const since = msToFloating(Date.now() - (TREND_BINS + 3) * BIN_MS);
  const rows = await fetchUpstream(
    socrata(DATASET, {
      select:
        'site_id,tracel_direction,start_15_minute_bin,sum(traffic_volume) as vol,' +
        'sum(traffic_volume*_50th_percentile_speed) as wsum,max(_85th_percentile_speed) as p85,count(*) as lanes',
      where: `start_15_minute_bin >= '${since}'`,
      group: 'site_id,tracel_direction,start_15_minute_bin',
      order: 'start_15_minute_bin',
      limit: 5000,
    }),
  );

  // site -> direction -> ordered bins
  const bySite = new Map();
  let latestBin = 0;
  for (const r of rows) {
    const t = floatingToMs(r.start_15_minute_bin);
    if (!t) continue;
    latestBin = Math.max(latestBin, t);
    const vol = num(r.vol);
    const speed = vol > 0 ? Math.round(num(r.wsum) / vol) : null;
    if (!bySite.has(r.site_id)) bySite.set(r.site_id, new Map());
    const dirs = bySite.get(r.site_id);
    if (!dirs.has(r.tracel_direction)) dirs.set(r.tracel_direction, []);
    dirs.get(r.tracel_direction).push({ t, vol, speed, p85: num(r.p85), lanes: num(r.lanes) });
  }

  const stations = [];
  for (const [siteId, dirs] of bySite) {
    const site = ref.sites.get(siteId);
    if (!site) continue;
    const directions = [];
    for (const [dir, bins] of dirs) {
      const last = bins[bins.length - 1];
      // A station that stopped reporting is offline, not free-flowing.
      const current = last.t >= latestBin - BIN_MS;
      const freeFlow = ref.ff.get(`${siteId}|${dir}`) ?? null;
      const { level, ratio } = current ? classify(last.speed, last.vol, freeFlow) : { level: 'nodata', ratio: null };
      directions.push({
        dir,
        label: DIRECTIONS[dir]?.label || dir,
        bearing: DIRECTIONS[dir]?.bearing ?? 0,
        level,
        ratio,
        speed: current ? last.speed : null,
        p85: current ? last.p85 : null,
        freeFlow: freeFlow ? Math.round(freeFlow) : null,
        volume: current ? last.vol : null,
        perHour: current && last.vol !== null ? last.vol * 4 : null,
        lanes: last.lanes,
        trend: bins.slice(-TREND_BINS).map((b) => ({ t: iso(b.t), speed: b.speed, vol: b.vol })),
      });
    }
    directions.sort((a, b) => a.bearing - b.bearing);
    stations.push({ id: `tr-${siteId}`, name: site.name, block: site.block, lat: site.lat, lon: site.lon, directions });
  }
  stations.sort((a, b) => a.name.localeCompare(b.name));

  const measured = stations.flatMap((s) => s.directions).filter((d) => d.ratio !== null);
  const summary = {
    stations: stations.length,
    directions: measured.length,
    // Share of free-flow speed across all measured approaches: 100 = everything moving freely.
    flowIndex: measured.length ? Math.round((measured.reduce((a, d) => a + Math.min(1, d.ratio), 0) / measured.length) * 100) : null,
    slow: measured.filter((d) => d.level === 'slow' || d.level === 'jam').length,
    moderate: measured.filter((d) => d.level === 'moderate').length,
  };

  return {
    observedFrom: iso(latestBin),
    observedTo: iso(latestBin + BIN_MS),
    binMinutes: 15,
    summary,
    stations,
  };
});
