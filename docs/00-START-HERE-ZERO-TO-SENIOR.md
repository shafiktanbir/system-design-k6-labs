# Start Here: System Design From Zero to Senior (Beginner's Flight Manual)

Welcome! If you have **never studied System Design before** — or if you watched 20 YouTube videos full of scary boxes (`Kafka! Cassandra! Envoy!`) and still freeze when someone asks *"Design a scalable payment or ticketing system"* — **this guide was written for you.**

You don't learn to fly an airplane by memorizing vocabulary flashcards. You learn in a **flight simulator**: you pull a lever, see what warning light flashes, and learn how to stabilize the plane. That is how this repository works.

---

## Step 1: Forget Tool Logos — Picture a 4-Room Restaurant

Every giant software system on Earth (Netflix, Stripe, Amazon, Uber, WhatsApp) is just a **busy restaurant with 4 simple rooms**:

1. **The Bouncer at the Front Door (`API Gateway & Rate Limiter`):**
   Checks IDs and stops 10,000 bots from rushing the kitchen door in the same second.
2. **The Waiters (`Stateless App Servers — Node.js / Go`):**
   Waiters don't store customer money in their pockets. Because they keep no permanent data inside themselves ("stateless"), when Friday dinner rush arrives, you can add 20 extra waiters in seconds.
3. **The Drink Counter vs. The Bank Vault (`Redis Cache` vs. `PostgreSQL Database`):**
   - **Front Counter (`Redis`):** Pre-poured cold drinks sitting in RAM (`< 1 millisecond`). Super fast! If the counter tips over on a read-only page, waiters just fetch drinks from the kitchen (**Fail-Open**).
   - **The Bank Vault (`PostgreSQL`):** Where permanent truth, tickets, and money live on disk. Only ~20–50 vault keys exist at once (**Connection Pool / PgBouncer**). If the vault door jams during a money transfer, you **never** guess "approved" — you lock down safely (**Fail-Closed**).
4. **The Kitchen Ticket Rail (`Message Queue + Background Workers — RabbitMQ / Kafka`):**
   Once a customer pays, don't make them stand frozen at the cash register for 10 seconds while you print a receipt and mail an invoice. Clip an order ticket onto the rail (`202 Accepted` / Outbox), say *"Done!"*, and let background workers finish slow tasks at their own pace.

---

## Step 2: Plain-English Dictionary (10 Words That Unlock 90% of Interviews)

| Word You Hear in Interviews | Plain-English Meaning (Zero Jargon) |
| :--- | :--- |
| **Throughput (`RPS`)** | How many customer requests finish per second (e.g., `1,600 requests/sec`). |
| **Latency (`P50` vs `P95`)** | `P50` (median) = typical speed (`17ms`). **`P95`** = speed for the unluckiest 5% of users (`38ms`). Seniors watch `P95/P99` because angry customers live in the tail! |
| **Concurrency & Race Condition (`TOCTOU`)** | Two requests check `$100` balance at the exact same millisecond, both see *"Enough money!"*, and both subtract `$80` — spending `$160` from `$100`. (*See **Lab 01**!*) |
| **Atomic Lock / Transaction (`ACID`)** | Making *"Check balance + Subtract money"* **one unbreakable step** so Request B must wait 1 millisecond until Request A finishes. |
| **Idempotency (`Idempotency-Key`)** | Attaching a unique receipt ID (`order_99`) to a request so if bad Wi-Fi makes the user tap "Pay" 5 times, they get charged **once**, not 5 times. |
| **Connection Pool (`PgBouncer`)** | PostgreSQL slows down if 5,000 app servers open 5,000 direct connections. A pooler shares 25 database connections cleanly across thousands of requests. |
| **Cache Stampede & `Singleflight`** | When a viral link expires from Redis cache, 500 users miss cache at once and slam the database. **`Singleflight`** lets **1** request query the DB while the other **499** wait and share its answer! (*See **Lab 02**!*) |
| **Fail-Open vs. Fail-Closed** | **Fail-Open** = fire exit (if Redis cache dies on a public blog/bus map, query Postgres so the site stays up). **Fail-Closed** = bank vault (if the ledger DB dies on a payment, reject `503` — never allow free money). |
| **Dead-Letter Queue (`DLQ`)** | A "hospital parking lot" for broken background jobs after 3 failed retries, so 1 bad email doesn't block 100,000 healthy emails — and you can replay them once fixed. (*See **Lab 03**!*) |
| **Sharding / Partitioning** | When 1 database machine physically maxes out on writes, split customers alphabetically/by hash (`hash(user_id) % 10`) across 10 independent database servers. |

---

## Step 3: Your 7-Day Hands-On Self-Study Plan (30 Minutes / Day)

You only need **Node.js 20+** on your PC (`0` external npm packages to install!).

### Day 1 — Watch a Naive Payment System Lose Money (`Lab 01`)
1. Run `npm run coach -- 1` in your terminal.
2. Open [`src/labs/lab01-x402-credit-rail.mjs`](../src/labs/lab01-x402-credit-rail.mjs) and compare `authorizeNaiveV0` (20 lines) with `authorizeHardenedV1`.
3. Run `npm start`, open `http://127.0.0.1:4300`, and click **"Run 60x Parallel Burst"** to watch `v0` overspend while `v1` holds `$100.00` with `0.00%` error.

### Day 2 — Crash a Database Pool & Rescue It With `Singleflight` (`Lab 02`)
1. Run `npm run coach -- 2`.
2. Open [`src/labs/lab02-url-shortener-stampede.mjs`](../src/labs/lab02-url-shortener-stampede.mjs) and see how 15 lines of `inflightReads` Promise sharing turns `130` `HTTP 503` crashes into `1` calm database read.

### Day 3 — Tame Slow Third-Party Outages With Queues & `DLQ` (`Lab 03`)
1. Run `npm run coach -- 3`.
2. Read [`src/labs/lab03-notification-pipeline.mjs`](../src/labs/lab03-notification-pipeline.mjs) and see how `202 Accepted` + `Idempotency-Key` + `3`-retry `DLQ` prevents lost or duplicate notifications.

### Day 4 — Drive Real Load With Grafana `k6`
1. Run `npm test` (reads [`tests/labs-break-and-fix.test.mjs`](../tests/labs-break-and-fix.test.mjs)).
2. If you have `k6` installed, run `npm run bench:k6` and read `P50`, `P95`, `RPS`, and the invariant checks in [`k6/load-test-all-labs.js`](../k6/load-test-all-labs.js).

### Days 5–7 — Brainstorm the 8 Famous Interview Systems With Your AI Mentor
1. Open [`docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md`](./FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md).
2. Open this folder in **Claude Code, Antigravity, Cursor, or Copilot** (it automatically loads [`AGENTS.md`](../AGENTS.md)!) and say:
   > *"Run a 15-minute beginner-friendly mock System Design interview with me on Design Ticketmaster (or Design E-Commerce / URL Shortener / Payment Ledger), one step at a time."*

---

## Step 4: The 4-Step Interview Routine (So You Never Get Stuck)

Whenever an interviewer gives you *any* problem — even one you have never seen before — breathe and walk these 4 steps out loud:

1. **Ask 3 Numbers (2 mins):** *"How many reads vs writes? Does this need strict money/seat consistency or is a 2-second cache delay fine? What's our latency goal?"*
2. **Draw 2 Core Tables (3 mins):** Sketch the primary key and unique constraints (`Idempotency-Key`, `seat_id`, `short_code`).
3. **Draw the Simple 100-User Flow First (3 mins):** `Client -> Stateless API -> PostgreSQL`.
4. **Break Your Own Drawing at 50,000 RPS (10 mins):** Check the 4 classic breakpoints in order:
   - *Hot reads?* -> Add Redis + TTL Jitter + Singleflight.
   - *Hot single-row writes?* -> Add Atomic Row Lock + Idempotency.
   - *Slow external work?* -> Add Queue + Workers + DLQ.
   - *Single DB write ceiling?* -> Partition / Shard by `tenant_id` or `user_id`.
