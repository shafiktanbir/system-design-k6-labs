# Famous System Design Brainstorming Playbook (The 6-Pattern Master Map)

> **How to Use This Workbook:** Do **not** memorize 50 separate architectures. Nearly every famous interview question is just **one of 6 core patterns** wearing a different business costume. For each system below:
> 1. Cover the right column and spend **10 minutes** sketching on blank paper using the **4-Step Father's Rule** (*Numbers -> Data Table -> Happy-Path Flow -> Where It Breaks at 100x*).
> 2. Compare your sketch against the **Bottleneck & Production Fix**.
> 3. Run or extend the matching `k6` lab in [`../src/labs/`](../src/labs/) to feel the bottleneck firsthand.

---

## Pattern Map: 8 Famous Interviews = 6 Core Patterns

| Famous Interview Prompt | Secret Core Pattern | Your Existing Real Proof / Lab |
| :--- | :--- | :--- |
| **1. Ticketmaster / Movie & Bus Seat Booking** | **Scarcity & Contention Lock** | `01-ticket-booking-system` (`FOR UPDATE NOWAIT` + 5m hold expiry `SKIP LOCKED`) |
| **2. E-Commerce & Flash-Sale Checkout (Amazon / Sneaker Drop)** | **Read Cache + Atomic Inventory + Saga/Outbox** | `Sneaker-Drop-System` (Redis Lua `0.00%` oversell) + Lab 01 & Lab 02 |
| **3. Payment System / Wallet / AI-Agent Credit Rail** | **Idempotent ACID Double-Entry Ledger** | `emmai.ca` Stripe split billing + **Lab 01 (`x402` Credit Rail)** |
| **4. URL Shortener / Pastebin** | **100:1 Read Cache + Singleflight Stampede Guard** | **Lab 02 (Singleflight `150 -> 1` DB query)** |
| **5. Notification System & Webhook Delivery** | **Async Queue + Dedup + Rate Limit + DLQ** | **Lab 03 (Idempotent Queue + 3-Retry DLQ Replay)** |
| **6. WhatsApp Chat / Uber & Bus Live Location** | **Stateful WebSockets + Pub/Sub Backplane** | `ridebustang.com` (`-45%` P95 GTFS-Realtime WebSockets) |
| **7. Distributed API Rate Limiter** | **Atomic Sliding-Window / Token-Bucket Shield** | **Lab 01 Rate Shield** + `senior-backend-accelerator` Phase 4 Lua |
| **8. Multi-Tenant B2B SaaS (Healthcare / Fintech)** | **Connection Pooling + DB-Enforced Tenant Isolation** | `emmai.ca` + `pgbouncer-rls-isolation-lab` (`SET LOCAL` + `FORCE RLS`) |

---

## Quick Brainstorming Cards for the Top 6 Famous Systems

### 1. Design Ticketmaster / High-Concurrency Ticket Booking
- **Clarify first:** 10M DAU, 50,000 fans trying to buy the **exact same 500 front-row seats** the second sales open. Strict consistency (`0` double-booking), 5-minute payment hold window.
- **Where naive v0 breaks:** Two users `SELECT status FROM seats WHERE id=12` -> both see `AVAILABLE` -> both pay -> double-booked seat! Or one slow user on the payment screen holds a DB transaction open for 5 minutes -> exhausts the entire DB connection pool in 2 seconds!
- **Principal Engineer Fix:**
  1. **Reads (Seat Map):** Cache seat map in Redis (`1–2s` TTL + jitter + `Singleflight`) so 50,000 refreshes/sec don't melt PostgreSQL.
  2. **Reserve Seat (Fast Short Tx):** `SELECT ... FROM seats WHERE id = ANY($1) ORDER BY id ASC FOR UPDATE NOWAIT` (sorting seat IDs prevents A-B / B-A deadlocks; `NOWAIT` fails fast instead of queueing 10,000 threads). Set `status = 'HELD'`, `held_until = now() + 5m`, `COMMIT` immediately!
  3. **Payment & Expiry:** User pays outside the DB lock using an `Idempotency-Key`. A background sweeper (`FOR UPDATE SKIP LOCKED`) releases expired holds back to `AVAILABLE`.

### 2. Design E-Commerce (Catalog + Cart + Checkout + Flash Sale)
- **Clarify first:** Split into **two completely different worlds**:
  - **Catalog & Search (`95%` of traffic):** Read-heavy, **eventual consistency is fine** (if product description updates 2 seconds late, nobody cares -> CDN + Redis + Read Replicas + Elasticsearch).
  - **Inventory & Checkout (`5%` of traffic, `100%` of money):** Write-contention, **strict consistency required** (`0` oversell, `0` double-charge).
- **Principal Engineer Fix:**
  - Never couple product browsing to the checkout database.
  - Normal checkout: PostgreSQL conditional atomic stock decrement (`UPDATE inventory SET qty = qty - $n WHERE sku = $id AND qty >= $n`) + `orders` row + **Transactional Outbox** -> async worker triggers warehouse/email/analytics.
  - Extreme 100k-user 1-SKU flash sale: Redis Lua atomic stock reservation gate at the edge + queue into durable order workers (with reconciliation sweep if unpaid after 10 minutes).

### 3. Design a Payment System / Digital Wallet (Stripe / SohoPay)
- **Clarify first:** Zero lost money, zero double-charges under retries/timeouts, full auditability.
- **Where naive v0 breaks:** Network drops *after* charging downstream bank/ledger; client retries and charges twice. Or floating-point `double` math loses pennies (`0.1 + 0.2 = 0.30000000000000004`).
- **Principal Engineer Fix:**
  - Store all money as **integer minor units (`BIGINT` cents/paisa)** — never floats!
  - Require client **`Idempotency-Key`** (`UNIQUE (tenant_id, idempotency_key)` + payload SHA-256 hash).
  - **Fail-closed (`503`)** if ledger DB is unreachable; **synchronous PostgreSQL ACID commit** writing an immutable **append-only double-entry ledger** (every debit has a matching credit; balance = sum or locked snapshot) + **Transactional Outbox** for async settlement/webhooks.

### 4. Design a URL Shortener (Bitly / TinyURL)
- **Clarify first:** `100:1` read-to-write ratio, `<20ms` redirect (`302` if you need live click analytics; `301` if pure permanent browser caching), 100M new URLs/month (~40 writes/sec, ~4,000 reads/sec, 50k peak hot celebrity link).
- **Where naive v0 breaks:** Auto-increment `1, 2, 3` leaks volume and creates single-node sequence contention; a celebrity posting 1 link causes a cache-miss stampede; synchronous `UPDATE clicks = clicks + 1` on every redirect locks the hot row!
- **Principal Engineer Fix:**
  - **ID Generation:** 64-bit Snowflake ID encoded in **Base62** (`0-9a-zA-Z`, 7 chars = `62^7 = 3.5 trillion` URLs, zero DB coordination).
  - **Redirect Path:** Redis read-through cache + TTL jitter + `Singleflight` coalescing.
  - **Analytics Path:** Never write to Postgres synchronously on redirect — push click events to an async buffer/Kafka -> batch insert into ClickHouse/Postgres every few seconds.

### 5. Design a Multi-Channel Notification System (Email, SMS, Push, Webhook)
- **Clarify first:** 10M notifications/day + sudden 500k breaking-news burst; external providers (Twilio, SES, FCM) throttle and randomly return `500`s; users hate duplicate SMS!
- **Principal Engineer Fix:**
  - API does quick validation + `Idempotency-Key` check -> writes to partitioned broker (Kafka / RabbitMQ, separate queues per channel & priority so a 1M marketing email blast never delays a **2FA OTP SMS**!) -> returns `202 Accepted`.
  - Channel workers pull at **per-provider token-bucket rate limits**, check user opt-out cache, retry transient failures with **exponential backoff + jitter**, and quarantine poison messages in a **Dead-Letter Queue (DLQ)** with alert + replay tooling.

### 6. Design Live Location Tracking / Real-Time Chat (`ridebustang.com` / WhatsApp)
- **Clarify first:** 10,000 buses/drivers pushing GPS every 3 seconds; 200,000 riders watching live maps.
- **Where naive v0 breaks:** HTTP polling every second (`200,000 req/s` of empty responses!) melts servers; or WebSockets break as soon as you scale from 1 Node.js pod to 5 pods (Driver connected to Pod 1, Rider connected to Pod 4!).
- **Principal Engineer Fix:**
  - Persistent **WebSockets** (or SSE for one-way map updates) across horizontal stateless gateway pods.
  - **Redis Pub/Sub / NATS** backplane by region/route (`route:colorado-north`) so Pod 1 publishes once and Pods 2..N push to subscribed riders.
  - Latest snapshot cached in Redis with short TTL + periodic batch flush to PostgreSQL/TimescaleDB for historical trip replay.
