# Principal Engineer AI & Team Scaling Guide — Lab 07: Distributed API Gateway & Redis Lua Rate Limiter

## 1. Instructions for AI Coding Agents (Teaching a Junior Engineer From Zero)

Guide the learner through [`lab.mjs`](./lab.mjs) in **4 Socratic Turns**:

1. **Turn 1 — Exploit Stage 1 (`2x Fixed-Window Boundary Burst + Noisy-Neighbor Starvation`):**
   - Run `npm run coach -- 7`. Point to `stage1FixedWindowSql`:
     - Quota is `10 req/sec`, downstream global ceiling is `20 req/sec`.
     - Attacker fires `10` reqs at `t = 990ms` (bucket `0`) and `10` reqs at `t = 1010ms` (bucket `1`). **All `20` pass inside `20 milliseconds` (`2x` bypass!)**, filling `20/20` backend capacity and starving healthy Tenant B (`0/5` -> `HTTP 503`)!
   - Ask: *"Aside from the 2x boundary bug, why is storing API Gateway rate-limit counters in PostgreSQL (`gateway_fixed_buckets`) a deadly anti-pattern during a DDoS attack?"* (Answer: You hit your most expensive, hardest-to-scale database with a `B-Tree` write on every blocked DDoS request — DDoSing your own database!).
2. **Turn 2 — Fix the Window Math in SQL First (`Stage 2` — Sliding-Window + Per-Tenant Bulkhead):**
   - Show `stage2SlidingWindowSql`: trailing `req_ms > now - 1000` inside a per-tenant `pg_advisory_xact_lock` stops the boundary burst (`10/10` exact) and keeps Tenant B `100%` isolated (`5/5` OK).
   - Now point out the benchmark cost: every request still runs an SQL transaction + index scan!
3. **Turn 3 — Move the Shield to Redis 7 Atomic Lua (`Stage 3` — `<0.4ms`, Zero Postgres Hits):**
   - Walk line-by-line through `REDIS_SLIDING_WINDOW_BULKHEAD_LUA` in `stage3RedisLuaSlidingWindowZset`:
     - `ZREMRANGEBYSCORE` -> `ZCARD` tenant bulkhead check (`429` + exact `retryAfterMs`) -> global ceiling check -> `ZADD` + `PEXPIRE`.
     - Because Redis executes a Lua script **atomically on one thread**, `10` stateless Kubernetes gateway pods (`:4300`, `:4301`, ...) enforce one exact cluster-wide quota with **zero race conditions and zero PostgreSQL queries**!
4. **Turn 4 — 45-Second Verbal Defense:**
   - Ask: *"At 500,000 RPS, storing every timestamp in a Sliding-Window `ZSET` uses too much RAM per user — what algorithm gives `O(1)` memory per tenant in Redis Lua?"* (Answer: **Token Bucket** or **Sliding-Window Counter approximation** storing just 2 numbers `{tokens, last_refill_ms}` in a Redis Hash, plus **Fail-Open** local in-memory token buckets if Redis goes unreachable!).

---

## 2. Engineering Team Production Scaling Playbook

| Algorithm | Memory per Tenant | Boundary Accuracy | Best Production Fit |
| :--- | :--- | :--- | :--- |
| **Fixed-Window Counter** | `O(1)` (1 integer) | Poor (`2x` edge spike) | Coarse daily/monthly billing quotas only. |
| **Sliding-Window `ZSET` Log** *(Lab 07 Stage 3)* | `O(Limit)` timestamps | **100% Exact** | High-value fintech/auth/webhook APIs (`10–500 req/min`). |
| **Token Bucket / GCRA in Redis Lua** | `O(1)` (2 numbers) | Smooth + controlled burst | General API Gateways (`10k–500k RPS` across millions of keys). |
| **Local Pod Quota Batching + Redis Sync** | `O(1)` in pod RAM | `~95–98%` accurate | Hyperscale (`1M+ RPS` Cloudflare/Envoy style — syncs tokens with Redis every `100ms` instead of per-request network hop!). |

### Redis Cluster Production Guardrail
Notice the `{global}` hash tag in `gw:s3:zset:{global}:${tenantId}` when evaluating multi-key Lua scripts: in **Redis Cluster**, all `KEYS[...]` passed to a single `EVAL` script must hash to the **same `CRC16` hash slot** (or drop the global key in Lua and shard purely by `{tenant_id}` across all Redis Cluster primaries for linear horizontal scaling!).
