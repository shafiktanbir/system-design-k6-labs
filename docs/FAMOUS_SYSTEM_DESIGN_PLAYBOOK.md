# Famous System Design Brainstorming Playbook (The 8-Interview Master Map)

> **How to Use This Workbook:** Do **not** memorize 50 separate architectures. Nearly every famous System Design interview question is just **one of 7 core bottleneck patterns** wearing a different business costume. For each system below:
> 1. Cover the solution bullets and spend **10 minutes** sketching on blank paper using **The 4-Step Blank-Paper Interview Routine** (*Numbers -> Data Table -> Happy-Path Flow -> Where It Breaks at 100x*, from [`00-START-HERE-ZERO-TO-SENIOR.md`](./00-START-HERE-ZERO-TO-SENIOR.md)).
> 2. Compare your sketch against the **Bottleneck & Principal Engineer Fix**.
> 3. Run the matching runnable 3-Stage Real-DB lab inside [`../labs/`](../labs/) (`npm run coach -- 1..7`) to watch `Stage 1` break real PostgreSQL, `Stage 2` fix SQL ACID invariants, and `Stage 3` scale with Redis 7 Lua/PubSub.

---

## Pattern Map: 8 Famous Interviews -> Runnable 3-Stage Real-DB Labs & Branches

| Famous Interview Prompt | Core Distributed Pattern | Runnable 3-Stage Lab & Scaling Guide |
| :--- | :--- | :--- |
| **1. Ticketmaster / Movie & Bus Seat Booking** | **Scarcity Lock + `ORDER BY seat_id ASC FOR UPDATE NOWAIT` + Redis Lua Pre-Hold** | **[`Lab 04`](../labs/lab04-ticketmaster-booking/lab.mjs)** · [`Guide`](../labs/lab04-ticketmaster-booking/PRINCIPAL_AI_SCALING_GUIDE.md) (`branch: lab-04-ticketmaster-booking`) |
| **2. E-Commerce & Flash-Sale Checkout (Amazon / Sneaker Drop)** | **Conditional SQL Reserve + Compensating Saga + Outbox + Redis Lua Stock Gate** | **[`Lab 05`](../labs/lab05-ecommerce-flash-sale/lab.mjs)** · [`Guide`](../labs/lab05-ecommerce-flash-sale/PRINCIPAL_AI_SCALING_GUIDE.md) (`branch: lab-05-ecommerce-flash-sale`) |
| **3. Payment System / Wallet / AI-Agent Credit Rail** | **PgBouncer `FORCE RLS` + Idempotent ACID Ledger + SHA-256 Audit + Redis Lua Shield** | **[`Lab 01`](../labs/lab01-payment-ledger/lab.mjs)** · [`Guide`](../labs/lab01-payment-ledger/PRINCIPAL_AI_SCALING_GUIDE.md) (`branch: lab-01-payment-ledger`) |
| **4. URL Shortener / Pastebin (Bitly)** | **Append-Only Clicks + Redis `±20%` TTL Jitter + `Singleflight` Coalescing** | **[`Lab 02`](../labs/lab02-url-shortener/lab.mjs)** · [`Guide`](../labs/lab02-url-shortener/PRINCIPAL_AI_SCALING_GUIDE.md) (`branch: lab-02-url-shortener`) |
| **5. Notification System & Webhook Delivery (Twilio / Resend)** | **Postgres `FOR UPDATE SKIP LOCKED` Priority Queue + DLQ + Redis Token Bucket** | **[`Lab 03`](../labs/lab03-notification-engine/lab.mjs)** · [`Guide`](../labs/lab03-notification-engine/PRINCIPAL_AI_SCALING_GUIDE.md) (`branch: lab-03-notification-engine`) |
| **6. WhatsApp Chat / Uber & Bus Live Location** | **Postgres `LISTEN/NOTIFY` -> Redis `PUBLISH/PSUBSCRIBE` + `BIGSERIAL seq` Cursor** | **[`Lab 06`](../labs/lab06-realtime-chat-fanout/lab.mjs)** · [`Guide`](../labs/lab06-realtime-chat-fanout/PRINCIPAL_AI_SCALING_GUIDE.md) (`branch: lab-06-realtime-chat-fanout`) |
| **7. Distributed API Gateway & Rate Limiter (Cloudflare / Stripe)** | **Atomic Redis 7 Lua Sliding-Window `ZSET` + Per-Tenant Bulkhead** | **[`Lab 07`](../labs/lab07-api-gateway-rate-limiter/lab.mjs)** · [`Guide`](../labs/lab07-api-gateway-rate-limiter/PRINCIPAL_AI_SCALING_GUIDE.md) (`branch: lab-07-api-gateway-rate-limiter`) |
| **8. Multi-Tenant B2B SaaS (Healthcare / Fintech)** | **PgBouncer Transaction Pooling + `SET LOCAL` + `FORCE ROW LEVEL SECURITY`** | **[`Lab 01`](../labs/lab01-payment-ledger/lab.mjs)** + [`sql/init.sql`](../sql/init.sql) + [`pgbouncer-rls-isolation-lab`](https://github.com/shafiktanbir/pgbouncer-rls-isolation-lab) |

---

## Quick Brainstorming Cards for All 8 Famous Systems

### 1. Design Ticketmaster / High-Concurrency Seat Booking (`Lab 04`)
- **Clarify first:** 10M DAU, 50,000 fans trying to buy the **exact same 500 front-row seats** the second sales open. Strict consistency (`0` double-booking), 5-minute payment hold window.
- **Where naive `v0` breaks:** Two users `SELECT status FROM seats WHERE id='A03'` -> both see `AVAILABLE` -> both pay -> double-booked seat! Worse: User 1 locks `[A02, A01]` while User 2 locks `[A01, A02]` -> **circular A-B / B-A deadlock**! Or holding a DB transaction open while a user types their credit card exhausts the DB connection pool in 2 seconds.
- **Principal Engineer Fix:**
  1. **Reads (Seat Map):** Cache seat map in Redis (`1–2s` TTL + jitter + `Singleflight`) so 50,000 refreshes/sec don't melt PostgreSQL.
  2. **Reserve Seat (Fast `<5ms` Tx):** Sort requested seat IDs ascending (`ORDER BY seat_id ASC FOR UPDATE NOWAIT`) so circular deadlocks are mathematically impossible and losing contenders fail fast (`409`) instead of blocking 10,000 threads. Set `status = 'HELD'`, `held_until = now() + 5m`, and `COMMIT` immediately!
  3. **Payment & Expiry:** User pays outside the DB lock using an `Idempotency-Key`. A background sweeper (`FOR UPDATE SKIP LOCKED`) releases expired holds back to `AVAILABLE`.

### 2. Design E-Commerce & Flash-Sale Checkout (`Lab 05`)
- **Clarify first:** Split into **two completely different consistency worlds**:
  - **Catalog & Search (`95%` of traffic):** Read-heavy, **eventual consistency is fine** (CDN + Redis + Read Replicas).
  - **Inventory & Checkout (`5%` of traffic, `100%` of money):** High write-contention, **strict consistency required** (`0` oversell, `0` leaked ghost inventory).
- **Where naive `v0` breaks:** Parallel checkouts oversell `5` units into negative stock (`-15`), AND when credit cards decline *after* stock is decremented (or an API pod crashes mid-Stripe-call), stock stays permanently leaked (`"ghost out-of-stock"`).
- **Principal Engineer Fix:**
  - Step 1: Atomic conditional stock reservation (`UPDATE inventory SET available = available - $qty, reserved = reserved + $qty WHERE sku = $id AND available >= $qty`) with a `reserved_until` TTL.
  - Step 2: Charge payment gateway *outside* the inventory row lock. If declined, execute a **Compensating Saga Transaction** immediately returning `reserved -> available` (backed by a TTL expiry sweeper if a pod crashes mid-call).
  - Step 3: Finalize order + write a **Transactional Outbox** row in the same DB commit so warehouse/email workers never miss a paid order.

### 3. Design a Payment System / Digital Wallet / `x402` Credit Rail (`Lab 01`)
- **Clarify first:** Zero lost money, zero double-charges under retries/timeouts, tamper-evident auditability.
- **Where naive `v0` breaks:** TOCTOU check-then-act allows 40 parallel `$25` requests to spend `$1,000` on a `$100` credit limit; network retries double-charge; floating-point `double` math loses pennies (`0.1 + 0.2 = 0.30000000000000004`).
- **Principal Engineer Fix:**
  - Store all money as **integer minor units (`BIGINT` cents)** — never floats.
  - Require client **`Idempotency-Key`** (`UNIQUE (tenant_id, idempotency_key)` + SHA-256 payload hash returning `409` on mutated-payload reuse).
  - **Fail-Closed (`503`)** if ledger DB is degraded; acquire row lock (`FOR UPDATE`), append immutable **SHA-256 hash-chained double-entry audit record**, sign `Ed25519` payment vouchers only *after* commit, and batch-settle asynchronously.

### 4. Design a High-Read URL Shortener (`Lab 02`)
- **Clarify first:** `100:1` read-to-write ratio, `<20ms` `302` redirect (with async click analytics), 100M new URLs/month (~40 writes/sec, ~4,000 avg reads/sec, 50k peak hot viral link).
- **Where naive `v0` breaks:** Auto-increment `1, 2, 3` leaks volume; when a cached viral link expires, 150+ concurrent requests miss Redis together (**Cache Stampede**) and exhaust the 20-connection DB pool (`HTTP 503`); synchronous `UPDATE clicks = clicks + 1` locks the hot row!
- **Principal Engineer Fix:**
  - **ID Generation:** 64-bit Snowflake ID encoded in **Base62** (`7` chars = `62^7 = 3.5 trillion` URLs, zero DB coordination).
  - **Redirect Path:** Redis read-through cache + random **TTL Jitter (`±20%`)** + **`Singleflight`** request coalescing (`150` concurrent misses -> `1` DB query) + **Fail-Open** DB fallback.
  - **Analytics Path:** Push clicks to a bounded async buffer / Kafka -> batch-flush into ClickHouse/Postgres off the redirect path.

### 5. Design a Multi-Channel Notification & Webhook Engine (`Lab 03`)
- **Clarify first:** 10M notifications/day + 500k breaking-news burst; external providers (Twilio, SES, FCM) throttle and return transient `500`s; users hate duplicate SMS and delayed 2FA OTPs!
- **Where naive `v0` breaks:** Calling Twilio/SendGrid synchronously inside checkout hangs user P99 latency, sends duplicate SMS on client retries, and permanently drops notifications during a 2-minute provider outage.
- **Principal Engineer Fix:**
  - Validate + deduplicate by **`Idempotency-Key`**, enqueue into **priority-separated queues** (`high` 2FA OTP jumps ahead of `normal`/`marketing` blasts), and return **`202 Accepted`** in `<5ms`.
  - Workers pull at per-provider rate limits, retry transient `500`s with **exponential backoff + jitter**, and move exhausted jobs into a **Dead-Letter Queue (DLQ)** — allowing clean replay after provider recovery while keeping malformed poison payloads quarantined.

### 6. Design Multi-Pod Real-Time Chat / Live GPS Tracking (`Lab 06`)
- **Clarify first:** 200,000 active WebSocket riders/chatters across horizontal Kubernetes pods; brief mobile tunnel/elevator disconnects must never lose messages.
- **Where naive `v0` breaks:** Storing WebSocket sockets only in single-pod RAM works on `localhost` with 1 server, then silently drops `100%` of cross-pod messages (`Alice` on `Pod-A` -> `Bob` on `Pod-B`) as soon as Kubernetes scales to `2+` pods!
- **Principal Engineer Fix:**
  - Stateless WebSocket gateway pods subscribed to a shared **Redis Pub/Sub / NATS / Kafka** room backplane so `Pod-A` publishes once and `Pod-B..N` fan out locally.
  - Assign a per-room monotonic sequence number (`seq = 1, 2, 3...` via Redis `INCR` or Kafka partition offset) + durable history table so reconnecting clients call `syncMissedMessages(afterSeq)` for gapless catch-up.

### 7. Design a Distributed API Gateway & Rate Limiter (`Lab 07`)
- **Clarify first:** Protect backend microservices at `100,000 RPS` with `<2ms` overhead; prevent a single noisy tenant from starving other paying customers.
- **Where naive `v0` breaks:** A Fixed-Window counter (`10 req/sec`, resetting at `:00.000`) lets an attacker fire `10` requests at `0.990s` and `10` requests at `1.010s` — **sneaking `2x` (`20` requests) through in 20 milliseconds** and exhausting shared downstream worker pools (`HTTP 503` for healthy tenants)!
- **Principal Engineer Fix:**
  - Enforce **Sliding-Window Log / Sliding-Window Counter or Token Bucket** inside a **single atomic Redis Lua script** (so multi-pod gateways share exact counters without race conditions).
  - Enforce **per-tenant Bulkhead quotas** before shared global pools so noisy neighbors receive `HTTP 429 Too Many Requests` (`Retry-After`) while healthy tenants stay `100%` unaffected.

### 8. Design Multi-Tenant B2B SaaS Isolation (`Lab 01` + `PgBouncer RLS`)
- **Clarify first:** Regulated healthcare/fintech SaaS (`HIPAA`/`PHIPA`/`SOC2`) serving thousands of tenants over pooled PostgreSQL connections (`PgBouncer` transaction pooling).
- **Where naive `v0` breaks:** Relying solely on `WHERE tenant_id = $1` in application queries is one forgotten `JOIN` filter away from a catastrophic cross-tenant data breach — and session-level `SET app.current_tenant` leaks across pooled `PgBouncer` connections!
- **Principal Engineer Fix:**
  - Run `PgBouncer` in **transaction pooling** mode, wrap every DB request in an explicit transaction (`BEGIN`), and execute **`SET LOCAL app.current_tenant = '<tenant_id>'`** (which PostgreSQL automatically resets on `COMMIT`/`ROLLBACK`).
  - Enforce **`ENABLE ROW LEVEL SECURITY`** + **`FORCE ROW LEVEL SECURITY`** directly on PostgreSQL tables so even the table owner role cannot accidentally read or mutate another tenant's rows.
