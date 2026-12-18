// Cost guards. Hosting bills for bytes sent, and nothing on the platform caps that,
// so the server caps it itself:
//
//   1. a per-visitor request limit, so one client cannot hammer the server
//   2. a daily budget for bytes sent; past it, large files stop, then everything stops
//
// Both are in memory and reset on restart, which is fine for a backstop.

const RATE_PER_MINUTE = positive(process.env.RATE_LIMIT_PER_MINUTE, 150);
const BURST = 100; // a cold page load is about 25 requests; the camera wall adds a dozen a minute
const DROP_BELOW = -200; // this far over the limit, stop answering at all
const DAILY_BUDGET_BYTES = positive(process.env.DAILY_EGRESS_MB, 2048) * 1024 * 1024;
const HARD_FACTOR = 1.25;
const MAX_CLIENTS = 20_000;

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// ---- 1. Per-visitor request limit ------------------------------------------------

const clients = new Map(); // ip -> { tokens, at }

/** The visitor's address. Behind Railway's edge the socket address is the proxy's. */
export function clientAddress(req) {
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real) return real.trim();
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

/** 'ok' to serve, 'limited' to answer 429, 'drop' to close the connection unanswered. */
export function admit(address, now = Date.now()) {
  let c = clients.get(address);
  if (!c) {
    if (clients.size >= MAX_CLIENTS) prune(now);
    c = { tokens: BURST, at: now };
    clients.set(address, c);
  }
  c.tokens = Math.min(BURST, c.tokens + ((now - c.at) / 60_000) * RATE_PER_MINUTE);
  c.at = now;
  c.tokens = Math.max(DROP_BELOW - 1, c.tokens - 1);
  if (c.tokens >= 0) return 'ok';
  return c.tokens > DROP_BELOW ? 'limited' : 'drop';
}

function prune(now) {
  for (const [address, c] of clients) if (now - c.at > 120_000) clients.delete(address);
  // Still full of active addresses (a flood from many sources): start over rather than grow.
  if (clients.size >= MAX_CLIENTS) clients.clear();
}

// ---- 2. Daily budget for bytes sent ------------------------------------------------

let day = '';
let sent = 0;

function roll(now) {
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    sent = 0;
  }
}

export function countSent(bytes, now = Date.now()) {
  roll(now);
  if (bytes > 0) sent += bytes;
}

/** 'ok', 'lean' (budget used: no large files) or 'closed' (well past it: nothing at all). */
export function budgetState(now = Date.now()) {
  roll(now);
  if (sent >= DAILY_BUDGET_BYTES * HARD_FACTOR) return 'closed';
  return sent >= DAILY_BUDGET_BYTES ? 'lean' : 'ok';
}

export function guardStatus(now = Date.now()) {
  roll(now);
  return {
    sentTodayMB: Math.round((sent / 1024 / 1024) * 10) / 10,
    dailyBudgetMB: Math.round(DAILY_BUDGET_BYTES / 1024 / 1024),
    state: budgetState(now),
    requestsPerMinutePerVisitor: RATE_PER_MINUTE,
  };
}
