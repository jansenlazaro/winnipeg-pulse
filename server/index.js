// Winnipeg Pulse server.
// Serves the static front end and a small JSON API that proxies and normalises
// the upstream open-data feeds. Everything is cached in memory for about a
// minute; there is no database and no history.

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

import { cacheStatus } from './lib/cache.js';
import { iso, winnipegOffsetHours } from './lib/time.js';
import { admit, budgetState, clientAddress, countSent, guardStatus } from './lib/guard.js';
import { traffic } from './sources/traffic.js';
import { incidents } from './sources/incidents.js';
import { cameras, cameraImage, mb511Configured } from './sources/mb511.js';
import { transit, transitConfigured } from './sources/transit.js';
import { stopsInBox, departures, engineStatus } from './sources/transit-live.js';
import { weather } from './sources/weather.js';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const STARTED = Date.now();

// Third-party front-end assets are served from node_modules, so the browser only
// ever talks to this server and the map tile host.
const VENDOR = {
  '/vendor/maplibre-gl.js': 'node_modules/maplibre-gl/dist/maplibre-gl.js',
  '/vendor/maplibre-gl.css': 'node_modules/maplibre-gl/dist/maplibre-gl.css',
};
const VENDOR_DIRS = {
  '/vendor/fonts/barlow/': 'node_modules/@fontsource/barlow/files/',
  '/vendor/fonts/barlow-condensed/': 'node_modules/@fontsource/barlow-condensed/files/',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = /^(text\/|application\/(json|manifest\+json)|image\/svg)/;

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self' https://tiles.openfreemap.org",
    'worker-src blob:',
    'child-src blob:',
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; '),
};

// ---- Response helpers --------------------------------------------------------

async function send(req, res, status, body, headers = {}) {
  const type = headers['content-type'] || 'application/octet-stream';
  let payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const accepts = req.headers['accept-encoding'] || '';
  if (payload.length > 1024 && COMPRESSIBLE.test(type)) {
    if (/\bbr\b/.test(accepts)) {
      payload = await brotli(payload, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
      headers['content-encoding'] = 'br';
    } else if (/\bgzip\b/.test(accepts)) {
      payload = await gzip(payload, { level: 6 });
      headers['content-encoding'] = 'gzip';
    }
    headers.vary = 'accept-encoding';
  }
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers, 'content-length': payload.length });
  res.end(req.method === 'HEAD' ? undefined : payload);
}

const json = (req, res, status, obj, headers = {}) =>
  send(req, res, status, JSON.stringify(obj), { 'content-type': MIME['.json'], 'cache-control': 'no-store', ...headers });

/** Standard envelope for a layer: the data plus how fresh it is. */
function layerResponse(req, res, result, extra = {}) {
  const ok = result.data !== null && result.data !== undefined;
  return json(req, res, ok ? 200 : 503, {
    ok,
    fetchedAt: iso(result.fetchedAt),
    serverTime: iso(Date.now()),
    // Winnipeg's current UTC offset, so every browser shows Winnipeg clock times.
    utcOffsetMinutes: -winnipegOffsetHours() * 60,
    stale: Boolean(result.stale),
    error: ok && !result.stale ? null : result.error || (ok ? null : 'No live data available right now'),
    ...extra,
    data: ok ? result.data : null,
  });
}

// ---- Static files (compressed once, kept in memory) -------------------------

const staticCache = new Map();

async function serveStatic(req, res, filePath, cacheControl) {
  let info;
  try {
    info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
  } catch {
    return send(req, res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
  }
  const type = MIME[path.extname(filePath)] || 'application/octet-stream';
  const etag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`;
  const baseHeaders = { ...SECURITY_HEADERS, 'content-type': type, 'cache-control': cacheControl, etag };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, baseHeaders);
    return res.end();
  }
  const accepts = req.headers['accept-encoding'] || '';
  const encoding = !COMPRESSIBLE.test(type) ? 'identity' : /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : 'identity';
  const key = `${filePath}|${etag}|${encoding}`;
  let body = staticCache.get(key);
  if (!body) {
    const raw = await readFile(filePath);
    body = encoding === 'br' ? await brotli(raw) : encoding === 'gzip' ? await gzip(raw, { level: 9 }) : raw;
    staticCache.set(key, body);
  }
  const headers = { ...baseHeaders, 'content-length': body.length };
  if (encoding !== 'identity') headers['content-encoding'] = encoding;
  if (COMPRESSIBLE.test(type)) headers.vary = 'accept-encoding';
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function resolveStatic(pathname) {
  if (VENDOR[pathname]) return { file: path.join(ROOT, VENDOR[pathname]), cache: 'public, max-age=86400' };
  for (const [prefix, dir] of Object.entries(VENDOR_DIRS)) {
    if (pathname.startsWith(prefix)) {
      const name = pathname.slice(prefix.length);
      if (!/^[a-z0-9-]+\.woff2$/.test(name)) return null;
      return { file: path.join(ROOT, dir, name), cache: 'public, max-age=31536000, immutable' };
    }
  }
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return null;
  // App code changes on deploy: always revalidate (cheap 304s via ETag).
  return { file, cache: 'no-cache' };
}

// ---- Routes ------------------------------------------------------------------

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(req, res, 405, 'Method not allowed', { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD' });
  }

  if (pathname === '/healthz') return json(req, res, 200, { ok: true, uptimeSeconds: Math.round((Date.now() - STARTED) / 1000) });

  // Daily data budget (see lib/guard.js): once it is used up, stop sending the large
  // files (camera images, the map library, fonts) so the day's cost stays bounded.
  if (budgetState() === 'lean' && (pathname.startsWith('/vendor/') || /^\/api\/cameras\/\d+\//.test(pathname))) {
    return send(req, res, 503, 'Winnipeg Pulse has reached its data budget for today. It resets at midnight UTC.', { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '3600' });
  }

  if (pathname === '/api/traffic') return layerResponse(req, res, await traffic());
  if (pathname === '/api/incidents') return layerResponse(req, res, await incidents());
  if (pathname === '/api/transit') return layerResponse(req, res, await transit());
  if (pathname === '/api/weather') return layerResponse(req, res, await weather());

  if (pathname === '/api/transit/stops') {
    const box = (url.searchParams.get('bbox') || '').split(',').map(Number);
    if (box.length !== 4 || box.some((n) => !Number.isFinite(n))) return json(req, res, 400, { ok: false, error: 'bbox=west,south,east,north is required' });
    return json(req, res, 200, { ok: true, data: { stops: stopsInBox(...box) } });
  }
  const stop = /^\/api\/transit\/stops\/(\d+)$/.exec(pathname);
  if (stop) {
    const result = await departures(stop[1]);
    return json(req, res, result.ok ? 200 : result.status, result.ok ? result : { ok: false, error: result.error });
  }

  if (pathname === '/api/cameras') {
    if (!mb511Configured()) return json(req, res, 200, { ok: false, needsKey: 'MB511_API_KEY', fetchedAt: null, serverTime: iso(Date.now()), stale: false, error: null, data: null });
    const result = await cameras();
    return layerResponse(req, res, { ...result, data: result.data ? { cameras: result.data, summary: { cameras: result.data.length } } : null });
  }

  const cam = /^\/api\/cameras\/(\d+)\/(\d+)\.jpg$/.exec(pathname);
  if (cam) {
    const result = await cameraImage(cam[1], Number(cam[2]));
    if (!result?.data) return send(req, res, result ? 502 : 404, 'Camera image unavailable', { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    const age = Math.max(0, Math.round((Date.now() - result.fetchedAt) / 1000));
    return send(req, res, 200, result.data.body, {
      'content-type': result.data.contentType,
      'cache-control': `public, max-age=${Math.max(5, 55 - age)}`,
      'x-snapshot-time': iso(result.fetchedAt),
      'access-control-expose-headers': 'x-snapshot-time',
    });
  }

  if (pathname === '/api/status') {
    return json(req, res, 200, {
      ok: true,
      serverTime: iso(Date.now()),
      uptimeSeconds: Math.round((Date.now() - STARTED) / 1000),
      keys: { winnipegTransit: transitConfigured(), manitoba511: mb511Configured() },
      feeds: [...cacheStatus().filter((f) => !f.name.startsWith('camera-image-')), transitFeed()],
      transit: transitConfigured() ? engineStatus() : null,
      guard: guardStatus(),
    });
  }

  if (pathname.startsWith('/api/')) return json(req, res, 404, { ok: false, error: 'Unknown endpoint' });

  const target = resolveStatic(decodeURIComponent(pathname));
  if (!target) return send(req, res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
  return serveStatic(req, res, target.file, target.cache);
}

/** The live transit engine is not a simple cache; report it in the same shape as the other feeds. */
function transitFeed() {
  if (!transitConfigured()) return { name: 'transit-live', ageSeconds: null, loads: 0, failures: 0, error: null };
  const e = engineStatus();
  return { name: 'transit-live', ageSeconds: e.phase === 'live' || e.phase === 'warming' ? 0 : null, loads: e.trips, failures: 0, error: e.error };
}

const server = http.createServer((req, res) => {
  // Count what this response puts on the wire (headers included) against the daily budget.
  const socket = req.socket;
  const before = socket.bytesWritten;
  res.on('close', () => countSent(socket.bytesWritten - before));

  // Past the hard budget, or for a client far over its request limit, do not answer
  // at all: even an error response costs bytes.
  const admission = admit(clientAddress(req));
  if (admission === 'drop' || (budgetState() === 'closed' && req.url !== '/healthz')) return socket.destroy();
  if (admission === 'limited') {
    res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '20' });
    return res.end('Too many requests. Slow down and try again shortly.');
  }

  handle(req, res).catch((err) => {
    console.error(`[http] ${req.method} ${req.url} failed:`, err);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: false, error: 'Internal error' }));
  });
});

// The first traffic and incidents requests depend on two slow reference lookups
// (free-flow speeds, neighbourhood centroids). Start them now so the first visitor
// does not wait for them.
traffic().catch(() => {});
incidents().catch(() => {});

server.listen(PORT, () => {
  console.log(`Winnipeg Pulse listening on http://localhost:${PORT}`);
  console.log(`  Winnipeg Transit key: ${transitConfigured() ? 'configured' : 'missing (live buses and departures disabled)'}`);
  console.log(`  Manitoba 511 key:     ${mb511Configured() ? 'configured' : 'missing (cameras and highway events disabled)'}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3_000).unref();
  });
}
