/**
 * Lab 07 — Distributed API Gateway: Fixed-Window Boundary Exploit vs. Sliding-Window + Noisy-Neighbor Isolation
 *
 * Compares:
 *  - v0 Naive:
 *      1. Fixed-Window Counter (max 10 reqs per 1,000ms bucket `Math.floor(now / 1000)`):
 *         An attacker sends 10 requests at `t = 990ms` and 10 requests at `t = 1010ms` ->
 *         20 requests succeed inside 20 milliseconds (2x rate-limit bypass at window boundary!).
 *      2. Unreserved shared global capacity (`globalCapacity = 20` for two 10-req/s tenants): 1 noisy tenant's 2x boundary
 *         burst consumes 20/20 slots and starves healthy tenants (`HTTP 503`, `0/5` allowed).
 *  - v1 Hardened:
 *      1. True Sliding-Window Log per tenant (`now - 1000ms .. now`) -> blocks the 2x boundary burst (`10/10` exact)!
 *      2. Per-Tenant Bulkhead Quota Isolation under the same `globalCapacity = 20` gateway ceiling -> Tenant A stops at
 *         its `10`-req bulkhead (`HTTP 429`), leaving `10` gateway slots free for healthy Tenant B (`5/5` OK)!
 *
 * In Real Multi-Pod Production:
 *  - Store sliding-window / token-bucket counters centrally in Redis Cluster using an atomic Lua script (`EVALSHA`)
 *    with `{tenant_id}` hash tags so 3+ stateless Kubernetes gateway pods enforce one shared global limit without 3x drift.
 */

export function createRateLimiterGatewayLab({ limitPerWindow = 10, windowMs = 1_000, globalCapacity = 20 } = {}) {
  const v0FixedBuckets = new Map(); // `${tenantId}:${bucketId}` -> count
  const v0TrailingTimestamps = new Map(); // tracks true 1s burst only to measure v0BoundaryBypassCount
  let v0GlobalTrailing = [];

  const v1SlidingLogs = new Map(); // tenantId -> timestamp[]
  let v1GlobalTrailing = [];

  const stats = {
    v0Allowed: 0,
    v0BoundaryBypassCount: 0,
    v0HealthyTenantStarved: 0,
    v1Allowed: 0,
    v1RateLimited429: 0,
  };

  // v0 Naive: Fixed-window counter + unisolated global pool vulnerable to boundary bursts & noisy neighbors
  function checkNaiveFixedWindowV0({ tenantId = "tenant_a", now = Date.now(), isHealthyNeighbor = false }) {
    const cutoff = now - windowMs;
    v0GlobalTrailing = v0GlobalTrailing.filter((ts) => ts > cutoff);

    // Bug 2: Unisolated global capacity lets noisy tenant_a's 2x boundary burst consume all 15 slots and starve tenant_b!
    if (v0GlobalTrailing.length >= globalCapacity) {
      if (isHealthyNeighbor) stats.v0HealthyTenantStarved += 1;
      return { status: 503, body: { allowed: false, error: "GLOBAL_GATEWAY_STARVED_BY_NOISY_NEIGHBOR" } };
    }

    const bucketId = Math.floor(now / windowMs);
    const key = `${tenantId}:${bucketId}`;
    const count = v0FixedBuckets.get(key) ?? 0;
    if (count >= limitPerWindow) {
      return { status: 429, body: { allowed: false, error: "FIXED_WINDOW_LIMIT" } };
    }

    v0FixedBuckets.set(key, count + 1);
    v0GlobalTrailing.push(now);

    const tenantTrailing = (v0TrailingTimestamps.get(tenantId) ?? []).filter((ts) => ts > cutoff);
    tenantTrailing.push(now);
    v0TrailingTimestamps.set(tenantId, tenantTrailing);
    if (tenantTrailing.length > limitPerWindow) {
      stats.v0BoundaryBypassCount += 1;
    }

    stats.v0Allowed += 1;
    return { status: 200, body: { allowed: true, mode: "v0-fixed-window", bucketCount: count + 1 } };
  }

  // v1 Hardened: Per-tenant atomic sliding-window log + fair bulkhead under the exact same globalCapacity
  function checkHardenedSlidingWindowV1({ tenantId = "tenant_a", now = Date.now() }) {
    const cutoff = now - windowMs;
    const history = (v1SlidingLogs.get(tenantId) ?? []).filter((ts) => ts > cutoff);

    if (history.length >= limitPerWindow) {
      v1SlidingLogs.set(tenantId, history);
      stats.v1RateLimited429 += 1;
      return {
        status: 429,
        body: {
          allowed: false,
          mode: "v1-sliding-window",
          tenantId,
          error: "TENANT_SLIDING_WINDOW_RATE_LIMIT_EXCEEDED",
          retryAfterMs: history[0] + windowMs - now,
        },
      };
    }

    v1GlobalTrailing = v1GlobalTrailing.filter((ts) => ts > cutoff);
    if (v1GlobalTrailing.length >= globalCapacity) {
      return { status: 503, body: { allowed: false, error: "GATEWAY_GLOBAL_CAPACITY_REACHED" } };
    }

    history.push(now);
    v1SlidingLogs.set(tenantId, history);
    v1GlobalTrailing.push(now);
    stats.v1Allowed += 1;
    return {
      status: 200,
      body: { allowed: true, mode: "v1-sliding-window", tenantId, windowUsed: history.length },
    };
  }

  return {
    stats,
    checkNaiveFixedWindowV0,
    checkHardenedSlidingWindowV1,
  };
}
