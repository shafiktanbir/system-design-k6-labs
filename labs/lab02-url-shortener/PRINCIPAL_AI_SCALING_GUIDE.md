# Principal Engineer AI & Team Scaling Guide — Lab 02: High-Read URL Shortener & Cache Stampede

## 1. Instructions for AI Coding Agents (Teaching a Junior Engineer From Zero)

Guide the learner through [`lab.mjs`](./lab.mjs) in **4 Socratic Turns**:

1. **Turn 1 — Feel the Stage 1 Connection Pool Collapse (`User -> Server -> Real PostgreSQL`):**
   - Run `npm run coach -- 2`. Point to `stage1NaiveSql`: every redirect opens a scarce DB connection (`max: 8`) AND runs `UPDATE short_urls SET clicks = clicks + 1 WHERE code = $1`.
   - Ask: *"Why is updating `clicks = clicks + 1` synchronously inside a `GET` redirect catastrophic when a celebrity tweets 1 link to 50,000 followers?"* (Answer: Every reader turns into a serialized row-lock writer on the exact same row, holding all 8 DB connections until new callers crash with `HTTP 503`!).
2. **Turn 2 — Fix the SQL Anti-Pattern First (`Stage 2`):**
   - Show `stage2IndexedAppendClicksSql`: read `SELECT long_url` via primary-key B-Tree index (`O(log N)`) and write clicks as lock-free append-only `INSERT INTO url_click_events` through `PgBouncer`. Zero `503`s at moderate scale!
3. **Turn 3 — Defeat the Viral Cold-Cache Stampede (`Stage 3` Redis + Jitter + `Singleflight`):**
   - Ask: *"Even with Redis caching `short:url:hot`, what happens at the exact millisecond the 60-second TTL expires while 5,000 users/sec are clicking that link?"*
   - Walk through `stage3RedisJitterSingleflight`:
     1. **`Singleflight` (In-Flight Promise Coalescing):** 120 simultaneous misses share **1** PostgreSQL `SELECT` (`119` ride free!).
     2. **`±20%` TTL Jitter:** Prevents 10,000 batch-warmed links from expiring at the same second.
     3. **`Fail-Open` Fallback:** Unlike payments (`Fail-Closed`), a read redirect falls back cleanly to Stage 2 PostgreSQL if Redis reboots!
     4. **Async Click Buffer (`RPUSH` -> `flushRedisClickBufferToPostgres`):** Batches 1,000 clicks into 1 bulk `INSERT`.
4. **Turn 4 — 45-Second Verbal Defense:**
   - Have the learner explain `HTTP 301` (browser caches forever -> lower server load, blind analytics) vs `HTTP 302` (hits edge every time -> real-time click analytics).

---

## 2. Engineering Team Production Scaling Playbook

| Traffic / Scale Tier | Recommended Architecture | Trigger to Upgrade to Next Stage |
| :--- | :--- | :--- |
| **`< 2,000 Read RPS`** | **Stage 2** (`PgBouncer` + PostgreSQL PK lookup + append-only click table) | Redirect P95 `> 20ms` or DB CPU `> 50%` from repetitive identical `SELECT`s. |
| **`2,000 – 80,000 Read RPS`** | **Stage 3** (`Redis 7` Read-Through + `±20%` Jitter + per-pod `Singleflight` + batched click flusher) | Analytics table `url_click_events` exceeds `50M+` rows/week or multi-region latency `> 80ms`. |
| **`80,000 – 1M+ Read RPS`** (Stage 4 Global Edge) | **64-bit Snowflake -> Base62 ID Generator** + **Cloudflare/CDN Edge KV** + **Kafka -> ClickHouse** columnar analytics + **Bloom Filter** shielding negative lookups (`404` attacks) | Random invalid short-code scraping bypasses Redis (`cache penetration`) -> add Redis/in-memory Bloom Filter of valid codes. |

### Team PR Review Checklist (Read-Heavy & Caching Systems)
- [ ] Never execute synchronous `UPDATE counter = counter + 1` on a hot read path.
- [ ] Every Redis `SET` TTL includes random jitter (`0.8x .. 1.2x`) to prevent synchronized expiry waves.
- [ ] Hot-key cache misses use `Singleflight` / request coalescing (and negative-cache `404`s for `5–15s`).
- [ ] Redis failures on public read endpoints degrade **Fail-Open** to DB/read-replica with circuit-breaker bounds.
