# Start Here: System Design From Zero to Senior (Beginner's Flight Manual)

Welcome! If you have **never studied System Design before** — or if you watched 20 YouTube videos full of scary boxes (`Kafka! Cassandra! Envoy!`) and still freeze when someone asks *"Design Ticketmaster, Amazon Checkout, WhatsApp, or Stripe"* — **this guide was written for you.**

You don't learn to fly an airplane by memorizing vocabulary flashcards. You learn in a **flight simulator**: you pull a lever, see what warning light flashes, and learn how to stabilize the plane. That is how all **7 runnable labs** in this repository work.

---

## Step 1: Forget Tool Logos — Picture a 4-Room Restaurant

Every giant software system on Earth (Netflix, Stripe, Amazon, Ticketmaster, Uber, WhatsApp) is just a **busy restaurant with 4 simple rooms**:

1. **The Bouncer at the Front Door (`API Gateway & Rate Limiter` — Lab 07):**
   Checks IDs and stops 10,000 abusive requests from one noisy user from starving everyone else.
2. **The Waiters (`Stateless App Servers — Node.js / Go`):**
   Waiters don't store customer money or chat sockets permanently in their own pockets. Because they are stateless, when Friday dinner rush arrives, Kubernetes can add 20 extra waiters in seconds.
3. **The Drink Counter vs. The Bank Vault (`Redis Cache` vs. `PostgreSQL Database`):**
   - **Front Counter (`Redis` — Lab 02):** Pre-poured cold drinks sitting in RAM (`< 1ms`). If the shelf tips over on a read-only link, waiters fetch from the kitchen (**Fail-Open**).
   - **The Bank Vault (`PostgreSQL` — Labs 01, 04, 05):** Where real money, concert seats, and inventory live on disk. Only ~20–50 vault keys exist at once (**Connection Pool / PgBouncer**). If the vault door jams during a money transfer, you **never** guess *"approved"* — you lock down safely (**Fail-Closed**).
4. **The Kitchen Ticket Rail (`Message Queue + Workers — RabbitMQ / Kafka` — Labs 03, 05, 06):**
   Once a customer pays, don't freeze the cashier for 10 seconds while someone prints a receipt and emails it. Clip an order ticket onto the rail (`202 Accepted` / Outbox), say *"Done!"*, and let background workers finish slow chores asynchronously.

---

## Step 2: Plain-English Dictionary (14 Words That Unlock All 7 Famous Interviews)

| Word You Hear in Interviews | Plain-English Meaning & Which Lab Shows It Live |
| :--- | :--- |
| **Throughput (`RPS`)** | How many customer requests finish per second (e.g., `3,900 requests/sec`). |
| **Latency (`P50` vs `P95`)** | `P50` (median) = typical speed (`5ms`). **`P95`** = speed for the unluckiest 5% of users (`12ms`). Seniors watch `P95/P99` because angry customers live in the tail! |
| **Connection Pool (`PgBouncer`)** | PostgreSQL slows down if 5,000 app servers open 5,000 direct connections. A pooler shares ~20–50 DB connections cleanly across thousands of requests. |
| **Cache Stampede & `Singleflight`** | When a viral link expires from Redis, 150 users miss cache at once and crash a 20-connection DB pool. **`Singleflight`** lets **1** request query Postgres while **149** wait 12ms and share its answer! (*See **Lab 02**!*) |
| **Fail-Open vs. Fail-Closed** | **Fail-Open** = fire exit (if Redis dies on a read-only URL shortener, query Postgres so links keep working — **Lab 02**). **Fail-Closed** = bank vault (if the ledger DB dies on a payment, reject `503` — **Lab 01**). |
| **Idempotency (`Idempotency-Key`)** | Attaching a unique receipt ID (`order_99`) so if bad Wi-Fi makes a phone or AI agent tap "Pay" 5 times, it charges **once**, not 5 times (*See **Labs 01, 03, 05***). |
| **Dead-Letter Queue (`DLQ`)** | A side "hospital parking lot" for broken background jobs after 3 failed retries, so 1 failing webhook doesn't block 100,000 healthy ones — ready to replay once fixed (*See **Lab 03***). |
| **Sliding-Window vs. Fixed-Window & Bulkhead** | A naive "10 req/second" counter resets on the clock tick, letting an attacker sneak 10 requests at `0.99s` + 10 at `1.01s` (`20` in `20ms`!). A **Sliding Window** checks the true trailing 1,000ms, and a **Bulkhead** isolates each tenant's quota so one noisy neighbor can't starve healthy customers (*See **Lab 07***). |
| **Race Condition (`TOCTOU`) & Atomic Lock** | Two requests read `"$100 available"` at the same millisecond and both subtract `$80`! An **Atomic Row Lock** forces them to line up one-by-one (*See **Labs 01, 04, 05***). |
| **Deadlock & Lock Ordering (`NOWAIT`)** | Fan 1 locks `Seat A02` then wants `Seat A01`, while Fan 2 locks `Seat A01` then wants `Seat A02` — both freeze forever! Sorting IDs (`A01` then `A02`) makes circular deadlocks impossible (*See **Lab 04***). |
| **Time-Bounded Hold & `SKIP LOCKED`** | Don't hold a database lock for 5 minutes while a user finds their credit card! Save a fast `held_until` timestamp row, and let a background sweeper release expired holds without blocking active buyers (*See **Lab 04***). |
| **Compensating Saga & Transactional Outbox** | When stock is reserved first and the credit card declines second, a **Compensating Saga** automatically puts the stock back! When payment succeeds, an **Outbox** row inside the same DB commit guarantees warehouse/email events are never lost (*See **Lab 05***). |
| **Pub/Sub Backplane & Sequence Cursor (`afterSeq`)** | When Alice is on WebSocket `Pod-A` and Bob is on `Pod-B`, a **Pub/Sub Backplane** (Redis/NATS) broadcasts across pods, and numbering messages `seq = 1, 2, 3...` lets reconnecting phones catch up cleanly (*See **Lab 06***). |
| **Sharding / Partitioning** | When 1 database machine physically maxes out (`>75%` write CPU — check the Capacity Calculator on `:4300`!), split accounts by hash (`hash(tenant_id) % N`) across N independent database servers. |

---

## Step 3: Visual Tour + Your Gentle 7-Day Self-Study Plan (Ordered Easiest -> Capstone!)

You only need **Node.js 20+** on your PC (`0` external npm packages!). Start `npm start` (`http://127.0.0.1:4300`) alongside your terminal so you can follow the 4-part loop visually on every lesson:

1. **Test the Numbers First (`Step 1` Calculator on `:4300`):** Adjust `DAU` and `Read:Write Ratio` until you trigger the red **`>75%` Single-Node Postgres Saturation Alert**:
   ![Step 1 Capacity Estimator Alert](./screenshots/01-step1-capacity-estimator-saturation-alert.png)
2. **Compare Red `v0` Crash vs. Green `v1` Pass + Practice the 30-Second Spoken Answer:**
   ![Step 2 Day 1 URL Shortener Stampede vs Singleflight](./screenshots/02-step2-day1-url-shortener-stampede-vs-singleflight.png)
3. **Run the Guided Terminal Coach (`npm run coach`) & `135-VU` Grafana `k6` Verification (`npm run bench:k6`):**
   ![Step 4 Terminal Coach and k6 135-VU Verification](./screenshots/04-step4-terminal-coach-and-k6-135vu-load-proof.png)

### Day-by-Day Curriculum (`30 mins/day` on Real PostgreSQL 16 + Redis 7 — Run `npm run infra:up` First!)

- **Day 1 (Gentle Start): `Lab 02` URL Shortener & Cache Stampede** (`branch: lab-02-url-shortener`)
  Run `npm run coach -- 2`, click **`"Compare 3 Stages: Lab 02"`** on `http://127.0.0.1:4300`, and read [`labs/lab02-url-shortener/lab.mjs`](../labs/lab02-url-shortener/lab.mjs) + [`PRINCIPAL_AI_SCALING_GUIDE.md`](../labs/lab02-url-shortener/PRINCIPAL_AI_SCALING_GUIDE.md).
- **Day 2: `Lab 03` Multi-Channel Notification & Webhook Pipeline (`SKIP LOCKED` + `DLQ`)** (`branch: lab-03-notification-engine`)
  Run `npm run coach -- 3`, click **`"Compare 3 Stages: Lab 03"`**, and read [`labs/lab03-notification-engine/lab.mjs`](../labs/lab03-notification-engine/lab.mjs) + [`PRINCIPAL_AI_SCALING_GUIDE.md`](../labs/lab03-notification-engine/PRINCIPAL_AI_SCALING_GUIDE.md).
- **Day 3: `Lab 07` Distributed API Gateway Rate Limiter & Noisy Neighbor** (`branch: lab-07-api-gateway-rate-limiter`)
  Run `npm run coach -- 7`, click **`"Compare 3 Stages: Lab 07"`**, and read [`labs/lab07-api-gateway-rate-limiter/lab.mjs`](../labs/lab07-api-gateway-rate-limiter/lab.mjs) + [`PRINCIPAL_AI_SCALING_GUIDE.md`](../labs/lab07-api-gateway-rate-limiter/PRINCIPAL_AI_SCALING_GUIDE.md).
- **Day 4: `Lab 04` Ticketmaster High-Concurrency Seat Booking & `40P01` Deadlocks** (`branch: lab-04-ticketmaster-booking`)
  Run `npm run coach -- 4`, click **`"Compare 3 Stages: Lab 04"`**, and read [`labs/lab04-ticketmaster-booking/lab.mjs`](../labs/lab04-ticketmaster-booking/lab.mjs) + [`PRINCIPAL_AI_SCALING_GUIDE.md`](../labs/lab04-ticketmaster-booking/PRINCIPAL_AI_SCALING_GUIDE.md).
- **Day 5: `Lab 05` Amazon E-Commerce Flash-Sale Checkout & Compensating Saga** (`branch: lab-05-ecommerce-flash-sale`)
  Run `npm run coach -- 5`, click **`"Compare 3 Stages: Lab 05"`**, and read [`labs/lab05-ecommerce-flash-sale/lab.mjs`](../labs/lab05-ecommerce-flash-sale/lab.mjs) + [`PRINCIPAL_AI_SCALING_GUIDE.md`](../labs/lab05-ecommerce-flash-sale/PRINCIPAL_AI_SCALING_GUIDE.md).
- **Day 6: `Lab 06` WhatsApp / Uber Multi-Pod Real-Time Chat (`LISTEN/NOTIFY` -> `Redis Pub/Sub`)** (`branch: lab-06-realtime-chat-fanout`)
  Run `npm run coach -- 6`, click **`"Compare 3 Stages: Lab 06"`**, and read [`labs/lab06-realtime-chat-fanout/lab.mjs`](../labs/lab06-realtime-chat-fanout/lab.mjs) + [`PRINCIPAL_AI_SCALING_GUIDE.md`](../labs/lab06-realtime-chat-fanout/PRINCIPAL_AI_SCALING_GUIDE.md).
- **Day 7 (Capstone): `Lab 01` Payment Wallet & `x402` Credit Ledger + `120-VU` `k6` Load Test** (`branch: lab-01-payment-ledger`)
  Run `npm run coach -- 1`, click **`"Compare 3 Stages: Lab 01"`**, read [`labs/lab01-payment-ledger/lab.mjs`](../labs/lab01-payment-ledger/lab.mjs) + [`PRINCIPAL_AI_SCALING_GUIDE.md`](../labs/lab01-payment-ledger/PRINCIPAL_AI_SCALING_GUIDE.md), then run `npm test` and `npm run bench:k6`!

---

## Step 4: The 4-Step Blank-Paper Interview Routine (So You Never Freeze)

Whenever an interviewer gives you *any* problem — breathe and walk these 4 steps out loud:

1. **Ask 3 Numbers (2 mins):** *"Read-heavy or write-heavy? Strict consistency (money/seats) or eventual consistency (feeds/catalog)? What DAU / peak RPS?"* *(Practice with the **Interactive Capacity Calculator** at the top of `http://127.0.0.1:4300`!)*
2. **Draw 2 Core Tables (3 mins):** Sketch the primary key and unique constraints (`Idempotency-Key`, `seat_id`, `short_code`).
3. **Draw the Simple 100-User Flow First (3 mins):** `Client -> Stateless API -> PostgreSQL`.
4. **Attack Your Own Drawing at 50,000 RPS (10 mins):** Check the 4 classic breakpoints in order:
   - *Hot reads?* -> Redis + TTL Jitter + `Singleflight` (**Lab 02**).
   - *Hot single-row writes / multi-row deadlocks?* -> Sorted Atomic Lock / Reservation + `Idempotency-Key` (**Labs 01, 04, 05**).
   - *Slow external work or multi-pod fan-out?* -> Async Queue + `DLQ` (**Lab 03**) or Pub/Sub Backplane (**Lab 06**).
   - *Abusive traffic or `>75%` single-DB write saturation?* -> Sliding-Window Bulkhead (**Lab 07**) + Partition/Shard by `tenant_id`.
