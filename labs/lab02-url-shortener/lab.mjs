export function createUrlShortenerLab(infra) {
  const inflightSingleflight = new Map(); // code -> Promise<string | null>

  const stats = {
    stage1Http503PoolTimeouts: 0,
    stage1DbQueries: 0,
    stage2DbQueries: 0,
    stage3RedisHits: 0,
    stage3SingleflightCoalesced: 0,
    stage3DbQueries: 0,
    stage3FailOpenFallbacks: 0,
    stage3FlushedAnalyticsClicks: 0,
  };

  /**
   * STAGE 1 — Simple 3-Component Baseline (User -> Server -> Real PostgreSQL, 8-Connection Pool)
   * Flaw: Every redirect hits Postgres directly AND runs a synchronous `UPDATE short_urls SET clicks = clicks + 1`
   * locking the hot row. Under an 80-request viral burst, real `pg.Pool` (max 8, 90ms timeout) throws connection timeouts -> 503!
   */
  async function stage1NaiveSql(code) {
    let client;
    try {
      client = await infra.shortenerStage1Pool.connect();
    } catch {
      stats.stage1Http503PoolTimeouts += 1;
      return {
        status: 503,
        body: { error: "POSTGRES_CONNECTION_POOL_EXHAUSTED", stage: "stage1-naive-sql" },
      };
    }

    try {
      stats.stage1DbQueries += 1;
      await client.query("BEGIN");
      const { rows } = await client.query(`SELECT long_url FROM short_urls WHERE code = $1`, [code]);
      if (rows.length === 0) {
        await client.query("ROLLBACK");
        return { status: 404, body: { error: "SHORT_CODE_NOT_FOUND" } };
      }
      // Synchronous hot-row click counter update + cold-disk/network wait holds the scarce DB connection!
      await client.query("SELECT pg_sleep(0.020)");
      await client.query(`UPDATE short_urls SET clicks = clicks + 1 WHERE code = $1`, [code]);
      await client.query("COMMIT");

      return {
        status: 302,
        location: rows[0].long_url,
        body: { redirectTo: rows[0].long_url, stage: "stage1-naive-sql" },
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      stats.stage1Http503PoolTimeouts += 1;
      return { status: 503, body: { error: err.message } };
    } finally {
      client.release();
    }
  }

  /**
   * STAGE 2 — Hardened Inside Real PostgreSQL (PgBouncer Pool + Indexed Read + Append-Only Click Event Table)
   * Eliminates the hot-row `UPDATE short_urls` write lock so concurrent redirects don't block each other in Postgres.
   * Bottleneck remaining at 50k RPS: still executes SQL queries on every single click.
   */
  async function stage2IndexedAppendClicksSql(code) {
    stats.stage2DbQueries += 1;
    const { rows } = await infra.appPool.query(`SELECT long_url FROM short_urls WHERE code = $1`, [code]);
    if (rows.length === 0) {
      return { status: 404, body: { error: "SHORT_CODE_NOT_FOUND" } };
    }
    await infra.appPool.query(`INSERT INTO url_click_events (code, stage) VALUES ($1, 'stage2')`, [code]);
    return {
      status: 302,
      location: rows[0].long_url,
      body: { redirectTo: rows[0].long_url, stage: "stage2-hardened-postgres-sql" },
    };
  }

  /**
   * STAGE 3 — Scale With Real Redis 7 Read-Through Cache + ±20% TTL Jitter + Singleflight Coalescing + Async Redis->PG Click Batcher
   * 150 simultaneous cold-cache misses trigger EXACTLY 1 PostgreSQL `SELECT`. Fails open to Postgres if Redis goes down.
   */
  async function stage3RedisJitterSingleflight(code, { baseTtlMs = 30_000, simulateRedisDown = false } = {}) {
    const cacheKey = `short:url:${code}`;

    if (!simulateRedisDown) {
      try {
        const cachedUrl = await infra.redis.get(cacheKey);
        if (cachedUrl) {
          stats.stage3RedisHits += 1;
          infra.redis.rpush("short:clicks:buffer", code).catch(() => {});
          return {
            status: 302,
            location: cachedUrl,
            body: { redirectTo: cachedUrl, stage: "stage3-redis-cache-hit" },
          };
        }
      } catch {
        // Fail-Open: read-heavy redirects fall back cleanly to PostgreSQL
        stats.stage3FailOpenFallbacks += 1;
        return stage2IndexedAppendClicksSql(code);
      }
    } else {
      stats.stage3FailOpenFallbacks += 1;
      return stage2IndexedAppendClicksSql(code);
    }

    if (inflightSingleflight.has(code)) {
      stats.stage3SingleflightCoalesced += 1;
      const sharedUrl = await inflightSingleflight.get(code);
      if (!sharedUrl) return { status: 404, body: { error: "SHORT_CODE_NOT_FOUND" } };
      infra.redis.rpush("short:clicks:buffer", code).catch(() => {});
      return {
        status: 302,
        location: sharedUrl,
        body: { redirectTo: sharedUrl, stage: "stage3-singleflight-shared" },
      };
    }

    const leaderPromise = (async () => {
      try {
        stats.stage3DbQueries += 1;
        const { rows } = await infra.appPool.query(`SELECT long_url FROM short_urls WHERE code = $1`, [code]);
        if (rows.length === 0) return null;
        const url = rows[0].long_url;
        // ±20% randomized TTL jitter prevents synchronized cache-expiry stampedes
        const jitterFactor = 0.8 + Math.random() * 0.4;
        const ttlMs = Math.max(1_000, Math.round(baseTtlMs * jitterFactor));
        await infra.redis.set(cacheKey, url, "PX", ttlMs);
        return url;
      } finally {
        inflightSingleflight.delete(code);
      }
    })();

    inflightSingleflight.set(code, leaderPromise);
    const resolvedUrl = await leaderPromise;
    if (!resolvedUrl) return { status: 404, body: { error: "SHORT_CODE_NOT_FOUND" } };

    infra.redis.rpush("short:clicks:buffer", code).catch(() => {});
    return {
      status: 302,
      location: resolvedUrl,
      body: { redirectTo: resolvedUrl, stage: "stage3-singleflight-leader" },
    };
  }

  /**
   * Batch Analytics Worker (Stage 3): pops buffered clicks from Redis and bulk-inserts into PostgreSQL in 1 SQL statement.
   */
  async function flushRedisClickBufferToPostgres({ maxBatch = 1_000 } = {}) {
    const codes = await infra.redis.lrange("short:clicks:buffer", 0, maxBatch - 1);
    if (codes.length === 0) return { flushed: 0 };
    await infra.redis.ltrim("short:clicks:buffer", codes.length, -1);

    const placeholders = codes.map((_, i) => `($${i + 1}, 'stage3')`).join(", ");
    await infra.appPool.query(`INSERT INTO url_click_events (code, stage) VALUES ${placeholders}`, codes);
    stats.stage3FlushedAnalyticsClicks += codes.length;
    return { flushed: codes.length };
  }

  async function getSnapshot() {
    const clicksRes = await infra.adminPool.query(
      `SELECT stage, COUNT(*)::int AS cnt FROM url_click_events GROUP BY stage`
    );
    const urlRes = await infra.adminPool.query(`SELECT code, clicks FROM short_urls ORDER BY code ASC`);
    return {
      shortUrlsTable: urlRes.rows,
      clickEventsByStage: Object.fromEntries(clicksRes.rows.map((r) => [r.stage, r.cnt])),
      stats: { ...stats },
    };
  }

  return {
    stats,
    stage1NaiveSql,
    stage2IndexedAppendClicksSql,
    stage3RedisJitterSingleflight,
    flushRedisClickBufferToPostgres,
    getSnapshot,
  };
}
