/**
 * Lab 02 — High-Read URL Shortener & Cache Stampede Prevention
 *
 * Compares:
 *  - v0 Naive: Direct DB read on every cache miss with fixed max DB pool (20) + synchronous click write.
 *    Under a 150-request cold/expired hot-link storm, DB pool exhausts (HTTP 503).
 *  - v1 Hardened:
 *      1. Read-through cache with randomized TTL jitter (±20%) to prevent synchronized cache avalanche.
 *      2. Singleflight Promise coalescing (150 concurrent misses for /s/hot -> 1 single DB query).
 *      3. Fail-open DB fallback when cache is offline (availability wins for read-only redirects).
 *      4. Async buffered click-analytics batch flush so redirects never block on analytics writes.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createUrlShortenerLab({ maxDbConnections = 20, dbReadLatencyMs = 12 } = {}) {
  const dbUrls = new Map([
    ["hot", "https://shafiktanbir.com/architecture/x402-credit-rails"],
    ["pg-rls", "https://github.com/shafiktanbir/pgbouncer-rls-isolation-lab"],
  ]);

  const cache = new Map(); // code -> { targetUrl, expiresAt }
  const inflightReads = new Map(); // code -> Promise<string | null>
  const analyticsBuffer = [];

  const stats = {
    activeDbConnections: 0,
    peakDbConnections: 0,
    totalDbQueries: 0,
    poolExhaustedErrors: 0,
    cacheHits: 0,
    singleflightCoalescedReads: 0,
    flushedAnalyticsCount: 0,
    cacheOffline: false,
  };

  async function queryDatabase(code) {
    if (stats.activeDbConnections >= maxDbConnections) {
      stats.poolExhaustedErrors += 1;
      const err = new Error("DB_CONNECTION_POOL_EXHAUSTED");
      err.statusCode = 503;
      throw err;
    }
    stats.activeDbConnections += 1;
    if (stats.activeDbConnections > stats.peakDbConnections) {
      stats.peakDbConnections = stats.activeDbConnections;
    }
    stats.totalDbQueries += 1;
    try {
      await sleep(dbReadLatencyMs);
      return dbUrls.get(code) ?? null;
    } finally {
      stats.activeDbConnections -= 1;
    }
  }

  function setCacheWithJitter(code, targetUrl, baseTtlMs = 30_000) {
    const jitterFactor = 0.8 + Math.random() * 0.4; // 0.8x .. 1.2x
    cache.set(code, {
      targetUrl,
      expiresAt: Date.now() + Math.round(baseTtlMs * jitterFactor),
    });
  }

  // v0 Naive: no Singleflight, no cache shield -> collapses DB pool on hot-key burst
  async function resolveNaiveV0(code) {
    try {
      const targetUrl = await queryDatabase(code);
      if (!targetUrl) return { status: 404, body: { error: "SHORT_URL_NOT_FOUND" } };
      return { status: 302, location: targetUrl, body: { targetUrl, mode: "v0-naive" } };
    } catch (err) {
      return { status: err.statusCode || 500, body: { error: err.message } };
    }
  }

  function recordAnalyticsBuffered(code, ts) {
    analyticsBuffer.push({ code, ts });
    // Bounded memory buffer: auto-flush every 500 click events so sustained high-RPS traffic never leaks RAM
    if (analyticsBuffer.length >= 500) {
      flushAnalyticsBatch();
    }
  }

  // v1 Hardened: Jittered Read Cache + Singleflight Coalescing + Fail-Open Fallback + Async Analytics
  // Note (Multi-Pod Production): In-process Singleflight coalesces per pod (so 3 Kubernetes pods fire at most 3 DB reads instead of 150).
  async function resolveHardenedV1(code) {
    const now = Date.now();
    if (!stats.cacheOffline) {
      const cached = cache.get(code);
      if (cached && cached.expiresAt > now) {
        stats.cacheHits += 1;
        recordAnalyticsBuffered(code, now);
        return { status: 302, location: cached.targetUrl, body: { targetUrl: cached.targetUrl, source: "cache" } };
      }
    }

    // Singleflight: coalesce N concurrent misses for the same short code into 1 DB query per pod
    let pending = inflightReads.get(code);
    let coalesced = false;
    if (pending) {
      stats.singleflightCoalescedReads += 1;
      coalesced = true;
    } else {
      pending = queryDatabase(code).finally(() => {
        inflightReads.delete(code);
      });
      inflightReads.set(code, pending);
    }

    try {
      const targetUrl = await pending;
      if (!targetUrl) return { status: 404, body: { error: "SHORT_URL_NOT_FOUND" } };
      if (!stats.cacheOffline && !coalesced) {
        setCacheWithJitter(code, targetUrl);
      }
      recordAnalyticsBuffered(code, Date.now());
      return {
        status: 302,
        location: targetUrl,
        body: { targetUrl, source: coalesced ? "singleflight" : "db" },
      };
    } catch (err) {
      return { status: err.statusCode || 500, body: { error: err.message } };
    }
  }

  function createShortUrl({ code, targetUrl }) {
    dbUrls.set(code, targetUrl);
    setCacheWithJitter(code, targetUrl);
    return { status: 201, body: { code, targetUrl } };
  }

  function flushAnalyticsBatch() {
    const count = analyticsBuffer.length;
    analyticsBuffer.length = 0;
    stats.flushedAnalyticsCount += count;
    return { flushed: count, totalFlushed: stats.flushedAnalyticsCount };
  }

  function invalidateCache() {
    cache.clear();
  }

  return {
    stats,
    resolveNaiveV0,
    resolveHardenedV1,
    createShortUrl,
    flushAnalyticsBatch,
    invalidateCache,
  };
}
