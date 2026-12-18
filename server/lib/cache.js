// In-memory, live-only cache. Nothing is written to disk and nothing older than
// `maxStaleMs` is ever served: when an upstream feed stays down, the layer goes
// empty rather than showing old data as if it were current.

const registry = new Map();

/**
 * Wrap an async loader in a TTL cache with in-flight de-duplication.
 *
 * get() resolves to { data, fetchedAt, stale, error }.
 *  - fresh entry: returned immediately
 *  - expired entry: a refresh starts; the caller waits up to `waitMs` for it and
 *    otherwise gets the previous value flagged stale
 *  - upstream failure: the previous value is kept (flagged stale) until it is
 *    older than `maxStaleMs`, then dropped
 */
export function cached(name, { ttlMs, maxStaleMs = 10 * 60_000, waitMs = 6_000 }, loader) {
  const entry = { name, data: null, fetchedAt: 0, error: null, errorAt: 0, inflight: null, loads: 0, failures: 0 };
  registry.set(name, entry);

  function refresh() {
    if (entry.inflight) return entry.inflight;
    entry.inflight = (async () => {
      try {
        const data = await loader(entry.data);
        entry.data = data;
        entry.fetchedAt = Date.now();
        entry.error = null;
        entry.loads++;
      } catch (err) {
        entry.error = err?.message || String(err);
        entry.errorAt = Date.now();
        entry.failures++;
        console.warn(`[${name}] refresh failed: ${entry.error}`);
      } finally {
        entry.inflight = null;
      }
    })();
    return entry.inflight;
  }

  function snapshot() {
    const age = Date.now() - entry.fetchedAt;
    if (entry.data !== null && age > maxStaleMs) entry.data = null;
    return {
      data: entry.data,
      fetchedAt: entry.data !== null ? entry.fetchedAt : null,
      stale: entry.data !== null && age > ttlMs * 2,
      error: entry.error,
    };
  }

  async function get() {
    const age = Date.now() - entry.fetchedAt;
    if (entry.data !== null && age < ttlMs) return snapshot();
    // Back off briefly after a failure so a broken upstream is not hammered.
    if (entry.error && Date.now() - entry.errorAt < Math.min(ttlMs, 20_000)) return snapshot();
    const pending = refresh();
    if (entry.data === null) {
      await pending;
    } else {
      await Promise.race([pending, new Promise((r) => setTimeout(r, waitMs))]);
    }
    return snapshot();
  }

  get.peek = snapshot;
  get.entry = entry;
  return get;
}

/** Health summary of every cache, for /api/status. */
export function cacheStatus() {
  const now = Date.now();
  return [...registry.values()].map((e) => ({
    name: e.name,
    ageSeconds: e.fetchedAt ? Math.round((now - e.fetchedAt) / 1000) : null,
    loads: e.loads,
    failures: e.failures,
    error: e.error,
  }));
}
