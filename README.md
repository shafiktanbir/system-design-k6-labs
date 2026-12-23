# System Design Flight Simulator `v3.0`: All 7 Famous Interviews Built on Real `PostgreSQL 16` · `PgBouncer` · `Redis 7 Lua` · `Grafana k6`

Most System Design repos either draw static whiteboard diagrams or fake databases with in-memory JavaScript `Map`s. Neither shows you what **real PostgreSQL** actually does when `100` concurrent requests trigger `READ COMMITTED` double-spends, `SQLSTATE 40P01` circular deadlocks, `pg.Pool` exhaustion (`503`), or cross-pod WebSocket drops.

This repository implements **all 7 of the most famous System Design interview problems on 100% real infrastructure (`PostgreSQL 16` + `PgBouncer` transaction pooling + `Redis 7` Lua/PubSub + `2` stateless Node.js 22 server pods)** using the **3-Stage Principal Engineer Evolutionary Ladder**:

1. **Stage 1 — Simple 3-Component Baseline (`User Request -> Server -> Real PostgreSQL`):** Pure HTTP + naive SQL (`SELECT` then `UPDATE`). Run `k6` and watch **real PostgreSQL** fail with negative balances, `40P01` deadlocks, `503` pool timeouts, and cross-pod message drops.
2. **Stage 2 — Harden Inside PostgreSQL First (`Same 3 Components, Better ACID SQL`):** Fix correctness in SQL *before* adding extra infrastructure (`SET LOCAL` + `FORCE ROW LEVEL SECURITY` over `PgBouncer`, `UNIQUE Idempotency-Key`, `ORDER BY seat_id ASC FOR UPDATE NOWAIT` `55P03`, `FOR UPDATE SKIP LOCKED` priority queues & TTL sweepers, `Compensating Sagas` + `Transactional Outbox`, `LISTEN/NOTIFY`).
3. **Stage 3 — Scale Beyond Single-DB Limits (`+ Real Redis 7 Lua / Singleflight / PubSub + Async Workers`):** Add Redis Lua atomic gates, `Singleflight` jittered caches, Redis `PUBLISH/PSUBSCRIBE` multi-pod backplanes, and batch outbox workers *only* where single-node PostgreSQL physically bottlenecks.

Every lab folder also includes a **`PRINCIPAL_AI_SCALING_GUIDE.md`** — turning **Claude Code, Antigravity, Cursor, or Copilot** into a Socratic Principal-Engineer Mentor for juniors while serving as a production scaling runbook for engineering teams.

---

## Start in 60 Seconds (Real `PostgreSQL 16` + `PgBouncer` + `Redis 7`)

```bash
git clone https://github.com/shafiktanbir/system-design-k6-labs.git
cd system-design-k6-labs
npm install

# 1. Boot real PostgreSQL 16 (:5434), PgBouncer Tx-Pool (:6434), and Redis 7 (:6384)
npm run infra:up
npm run env:check

# 2. Run all 7 real 3-Stage CLI simulations (Stage 1 Crash -> Stage 2 SQL Fix -> Stage 3 Redis+PG Scale)
npm run coach -- all          # or: npm run coach -- 1 .. 7

# 3. Open the 3-Stage Browser Flight Simulator (:4300 Pod-A + :4301 Pod-B)
npm start

# 4. Run 8/8 real Postgres+Redis integration tests & 120-VU Grafana k6 load benchmark
npm test
npm run bench:k6

# 5. Practice any individual stage of any lab directly under k6 load!
LAB=lab01 STAGE=stage1 k6 run k6/lab-stage-compare.js   # Watch Stage 1 double-spend Postgres!
LAB=lab01 STAGE=stage2 k6 run k6/lab-stage-compare.js   # Watch Stage 2 hold $100.00 exact in SQL!
LAB=lab01 STAGE=stage3 k6 run k6/lab-stage-compare.js   # Watch Stage 3 scale with Redis Lua + Outbox!
```

---

## Dedicated Synced GitHub Branches Per Lab (For Focused Practice & Upgrades)

All 7 labs live together on `main` **and** each lab has its own synced branch (`npm run sync:branches` merges `main` cleanly across all 7 branches anytime a stage is upgraded):

| Dedicated Branch | Runnable 3-Stage Code | Principal AI & Team Scaling Guide |
| :--- | :--- | :--- |
| **`lab-01-payment-ledger`** | [`labs/lab01-payment-ledger/lab.mjs`](./labs/lab01-payment-ledger/lab.mjs) | [`PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab01-payment-ledger/PRINCIPAL_AI_SCALING_GUIDE.md) |
| **`lab-02-url-shortener`** | [`labs/lab02-url-shortener/lab.mjs`](./labs/lab02-url-shortener/lab.mjs) | [`PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab02-url-shortener/PRINCIPAL_AI_SCALING_GUIDE.md) |
| **`lab-03-notification-engine`** | [`labs/lab03-notification-engine/lab.mjs`](./labs/lab03-notification-engine/lab.mjs) | [`PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab03-notification-engine/PRINCIPAL_AI_SCALING_GUIDE.md) |
| **`lab-04-ticketmaster-booking`** | [`labs/lab04-ticketmaster-booking/lab.mjs`](./labs/lab04-ticketmaster-booking/lab.mjs) | [`PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab04-ticketmaster-booking/PRINCIPAL_AI_SCALING_GUIDE.md) |
| **`lab-05-ecommerce-flash-sale`** | [`labs/lab05-ecommerce-flash-sale/lab.mjs`](./labs/lab05-ecommerce-flash-sale/lab.mjs) | [`PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab05-ecommerce-flash-sale/PRINCIPAL_AI_SCALING_GUIDE.md) |
| **`lab-06-realtime-chat-fanout`** | [`labs/lab06-realtime-chat-fanout/lab.mjs`](./labs/lab06-realtime-chat-fanout/lab.mjs) | [`PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab06-realtime-chat-fanout/PRINCIPAL_AI_SCALING_GUIDE.md) |
| **`lab-07-api-gateway-rate-limiter`** | [`labs/lab07-api-gateway-rate-limiter/lab.mjs`](./labs/lab07-api-gateway-rate-limiter/lab.mjs) | [`PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab07-api-gateway-rate-limiter/PRINCIPAL_AI_SCALING_GUIDE.md) |

---

## Guided Visual Walkthrough: How a Beginner Learns System Design on Real Databases

### Step 1 — Estimate Capacity & Spot the `>75%` Single-Postgres Write Ceiling (`http://127.0.0.1:4300`)
Verify live `Postgres 16 (lab_app via PgBouncer :6434 Tx-Pool) + Redis 7` connectivity in the topbar, enter `DAU` and `Workload Pattern`, and watch the calculator flag physical database saturation (`130% BOTTLENECK WARNING`) before writing code:

![Step 1: Capacity & Bottleneck Calculator on live Postgres 16 + PgBouncer + Redis 7](./docs/screenshots/01-step1-capacity-estimator-saturation-alert.png)

### Step 2 — Day 1 Gentle Start: Compare All 3 Real Stages on URL Shortener (`Lab 02`)
- **Stage 1 (Red — Naive Postgres):** Synchronous `UPDATE short_urls SET clicks = clicks + 1` locks the hot row and exhausts the 8-connection `pg.Pool` (`HTTP 503` crashes).
- **Stage 2 (Blue — Hardened SQL):** Append-only `INSERT INTO url_click_events` eliminates row locks (`0` crashes, `100` SQL queries).
- **Stage 3 (Green — Redis + `Singleflight`):** Collapses `50` cold misses into **`1` PostgreSQL `SELECT`**, serves warm hits from Redis, and flushes buffered clicks in 1 bulk SQL `INSERT`:

![Step 2: Lab 02 URL Shortener 3-Stage Real Postgres + Redis Comparison](./docs/screenshots/02-step2-day1-url-shortener-stampede-vs-singleflight.png)

### Step 3 — Capstone Financial Rigor: `Lab 01` Payment Wallet (`PgBouncer FORCE RLS` + `SHA-256` Audit + `Redis Lua`)
- **Stage 1 (Red):** `READ COMMITTED` `SELECT` then `UPDATE` double-spends a `$100.00` Postgres wallet down to **`$-450.00`**!
- **Stage 2 (Blue):** `SET LOCAL` + `FORCE ROW LEVEL SECURITY` blocks cross-tenant access (`HTTP 403`), enforces `REVOKE UPDATE, DELETE ON audit_ledger`, and spends exact **`$100.00` (`$0.00` left)** with a `100%` valid `SHA-256` hash chain.
- **Stage 3 (Green):** Real **Redis 7 Lua shield** absorbs `20` duplicate agent retries in `<0.4ms` (`0` Postgres queries) while the `FOR UPDATE SKIP LOCKED` Outbox worker settles `4` vouchers in 1 Base USDC batch:

![Step 3: Lab 01 Payment Ledger 3-Stage Real Postgres + PgBouncer RLS + Redis Lua Comparison](./docs/screenshots/03-step3-capstone-payment-race-and-audit-chain.png)

### Step 4 — CLI Coach + `8/8` Real DB Integration Tests + `120-VU` Grafana `k6` Load Proof
Run `npm run coach -- 4` to watch **real PostgreSQL throw `SQLSTATE 40P01` (`deadlock detected`)** in Stage 1 and eliminate it with `ORDER BY seat_id ASC FOR UPDATE NOWAIT` (`55P03`) + Redis Lua in Stages 2 & 3 — then verify all 7 systems under `120-VU` Grafana `k6` load (`10,756 / 10,756` checks `100.00%` PASS):

![Step 4: Terminal CLI Coach + Real Postgres 40P01 Deadlock Fix + 120-VU Grafana k6 Proof](./docs/screenshots/04-step4-terminal-coach-and-k6-135vu-load-proof.png)

---

## All 7 Labs — Stage 1 -> Stage 2 -> Stage 3 Architecture Summary

1. **Lab 01 (`Payment Wallet & x402 Credit Ledger`):** `READ COMMITTED` negative double-spend -> `PgBouncer SET LOCAL` + `FORCE RLS` + `pg_advisory_xact_lock` Idempotency + `FOR UPDATE` + immutable `SHA-256` `audit_ledger` -> `Redis 7 Lua` retry/rate shield + `SKIP LOCKED` Outbox batch settlement.
2. **Lab 02 (`High-Read URL Shortener`):** Hot-row `UPDATE clicks` + `pg.Pool` `503` timeout -> append-only `url_click_events` SQL -> `Redis 7` `±20%` TTL Jitter + `Singleflight` (`N -> 1` SQL `SELECT`) + `Fail-Open` + bulk click flusher.
3. **Lab 03 (`Notification & Webhook Engine`):** Blocking inline webhook + lost `500`s -> PostgreSQL partial-indexed `ORDER BY priority DESC FOR UPDATE SKIP LOCKED` (`2FA OTP` ahead of `marketing`) + exponential backoff + `DLQ` poison quarantine -> `Redis SET NX` + Priority Lists + Lua Token Bucket.
4. **Lab 04 (`Ticketmaster Seat Booking`):** Real Postgres `SQLSTATE 40P01` circular deadlock + single-seat double-sell -> `ORDER BY seat_id ASC FOR UPDATE NOWAIT` (`55P03`) + 5m `HELD` TTL + `SKIP LOCKED` expiry sweeper -> `Redis` `1.2s` Seat-Map Cache + Multi-Seat Lua Pre-Hold Gate.
5. **Lab 05 (`E-Commerce Flash-Sale Checkout`):** Negative Postgres `available_qty` + ghost leaked stock on declined cards -> short-tx SQL Reserve + external payment + **Compensating SQL Saga** + pod-crash TTL sweeper + **Transactional Outbox** -> `Redis` Catalog Cache + Atomic Lua `DECRBY`/`INCRBY` Flash Gate.
6. **Lab 06 (`Multi-Pod Real-Time Chat`):** `Pod-A` (`:4300`) local RAM drops messages for Bob on `Pod-B` (`:4301`) -> PostgreSQL `LISTEN / NOTIFY` + `BIGSERIAL seq` cursor -> `Redis 7 PUBLISH / PSUBSCRIBE` multi-pod backplane + SQL `afterSeq` offline tunnel sync.
7. **Lab 07 (`Distributed API Gateway Rate Limiter`):** Fixed-Window SQL `2x` boundary exploit (`20/10` in `20ms`) starving Tenant B (`0/5`) -> Sliding-Window SQL + per-tenant bulkhead -> **Atomic Redis 7 Lua Sliding-Window `ZSET`** (`<0.4ms`, `0` SQL hits, `100%` tenant isolation).

---

## Self-Study & Team Guides

- **Beginner Zero-to-Senior Flight Manual:** [`docs/00-START-HERE-ZERO-TO-SENIOR.md`](./docs/00-START-HERE-ZERO-TO-SENIOR.md)
- **Local Docker, `k6` & `K3s` Kubernetes Chaos Guide:** [`docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md`](./docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md)
- **8-Interview Whiteboard Brainstorming Playbook:** [`docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md`](./docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md)
- **Real PostgreSQL 16 Schema & `FORCE RLS` Policies:** [`sql/init.sql`](./sql/init.sql)
- **Observed `k6` Benchmark Evidence (`10,756 / 10,756` checks `100.00%`):** [`evidence/k6-benchmark-summary.txt`](./evidence/k6-benchmark-summary.txt)
