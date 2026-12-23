# System Design Flight Simulator: All 7 Famous Interviews as Runnable Break-and-Fix Labs (`Node.js` · `k6` · `K3s`)

Most people study System Design by memorizing whiteboard diagrams (`Load Balancer -> Cache -> Database -> Queue`). Then in a real interview or production outage, someone asks ***"Why did you put that there, and what breaks first at 10,000 requests per second?"*** — and they freeze.

This repository is a **hands-on System Design Flight Simulator** featuring **all 7 of the most famous System Design interview problems implemented in real runnable code**. Anyone — even with **zero prior System Design knowledge** — can clone it on their PC, watch naive `v0` code crash under parallel traffic, understand *why* every `v1` architectural change exists, run Grafana `k6` load tests and `K3s` Kubernetes chaos drills, and study interactively with a built-in AI Mentor ([`AGENTS.md`](./AGENTS.md)).

---

## Start in 60 Seconds (Zero External NPM Dependencies)

Only **Node.js `20+`** is required to run all 7 guided terminal lessons, the browser capacity calculator & simulator, and the automated concurrency test suite (`k6` and `K3s` Kubernetes are optional next steps):

```bash
git clone https://github.com/shafiktanbir/system-design-k6-labs.git
cd system-design-k6-labs

# 1. Check what optional tools (k6, Docker, kubectl, K3s) are on your PC
npm run env:check

# 2. Run any (or all 7!) guided terminal lessons — watch v0 crash & v1 fix live!
npm run coach
npm run coach -- all     # or: npm run coach -- 1 .. 7

# 3. Launch the Browser Flight Simulator + Capacity Calculator on http://127.0.0.1:4300
npm start

# 4. Run all 9 automated concurrency tests (+ optional 135-VU Grafana k6 load benchmark)
npm test
npm run bench:k6
```

---

## Guided Visual Walkthrough: How a Complete Beginner Learns System Design Step-by-Step

Instead of memorizing abstract diagrams, every learner follows the exact **4-Step Flight Simulator Loop** below on their own PC:

### Step 1 — Estimate Scale & Catch the Bottleneck Before Drawing Boxes (`http://127.0.0.1:4300`)
Type `DAU`, `Actions/Day`, and `Read:Write Ratio` into the **Interactive Capacity & Bottleneck Calculator**. When peak writes push a single PostgreSQL node past **`75%` write capacity** (for example `130% BOTTLENECK WARNING`), the simulator highlights the exact physical limit and tells you which runnable lab (`Lab 01`–`Lab 07`) solves it:

![Step 1: Interactive Capacity & Bottleneck Calculator catching a 130% PostgreSQL write saturation bottleneck](./docs/screenshots/01-step1-capacity-estimator-saturation-alert.png)

### Step 2 — Day 1 Gentle Start: Break `v0` & Watch `v1` Fix It Side-by-Side (`Lab 02` Cache Stampede)
Drag the **Tunable Parallel Traffic Burst** slider to `120 simultaneous requests` and click **`Run Lab 02 (Cache Stampede)`**:
- **Red Card (`v0` Naive Code — CRASHED):** `100` users crash with `HTTP 503` as `20` identical cold-cache misses exhaust the PostgreSQL pool.
- **Green Card (`v1` Hardened Code — PASSED):** `Singleflight` request coalescing collapses all `120` misses into **`1` DB query** (`119` shared reads, `0` crashes) — followed by a **30-Second Spoken Interview Answer** to practice out loud:

![Step 2: Day 1 Lab 02 URL Shortener showing Red v0 503 Pool Crash vs Green v1 Singleflight 1-DB-Query Fix](./docs/screenshots/02-step2-day1-url-shortener-stampede-vs-singleflight.png)

### Step 3 — Capstone Contention & Money Safety (`Lab 01` Payment Race + `SHA-256` Audit Chain)
Fire `100` simultaneous `$25` payment requests against a strict **`$100.00` credit limit**:
- **Red Card (`v0` Naive):** Approves all `100` (`$2,500.00` spent -> `$-2,400.00` double-spend disaster!).
- **Green Card (`v1` Hardened):** Atomic row lock + `Idempotency-Key` approves exact `4` (`$100.00` spent, `$0.00` remaining), rejects `96` with `HTTP 402`, and verifies **`100 / 100` `SHA-256` hash-chained audit rows**:

![Step 3: Capstone Lab 01 Payment Race showing $2,500 v0 double-spend vs exact $100.00 v1 atomic lock + SHA-256 audit chain](./docs/screenshots/03-step3-capstone-payment-race-and-audit-chain.png)

### Step 4 — Guided CLI Coach + Real `135-VU` Grafana `k6` Load Proof (`~5,800 RPS`)
Run `npm run coach -- 1..7` in your terminal to study any lab offline (and pair with your AI Mentor via [`AGENTS.md`](./AGENTS.md)), then prove all **7 hardened architectures** hold under **`135` concurrent Grafana `k6` Virtual Users (`24,877 / 24,877` checks `100.00%` PASS, `P95 = 6.75ms`)**:

![Step 4: Terminal CLI Coach + 9/9 Unit Tests + 135-VU Grafana k6 100% Verification](./docs/screenshots/04-step4-terminal-coach-and-k6-135vu-load-proof.png)

---

## All 7 Famous System Design Labs — What Broke in `v0`, What Changed in `v1` & *WHY*

Every lab in [`src/labs/`](./src/labs/) runs a **Naive `v0` version** (the code most developers write first) side-by-side with a **Hardened `v1` version**:

### Lab 01 — Design a Payment System / Wallet / AI-Agent `x402` Credit Ledger
- **Code:** [`src/labs/lab01-x402-credit-rail.mjs`](./src/labs/lab01-x402-credit-rail.mjs) · **Run:** `npm run coach -- 1`
- **What `v0` does wrong:** Checks `if (balance >= $25)`, waits 2ms for a network/DB hop, and subtracts `$25`. When 40 parallel `$25` requests arrive together against a `$100` limit, all 40 see `"$100 available"` and spend **`$1,000` on a `$100` limit!**
- **What changed in `v1` & *WHY*:**
  - **Atomic Row Lock (`FOR UPDATE` equivalent):** Forces concurrent charges on the same account to execute one-by-one so check-and-debit is indivisible (`4` succeed = `$100.00`, `36` reject `402`).
  - **`Idempotency-Key` (Receipt ID):** Prevents network timeouts and client/agent retries from double-charging.
  - **`Fail-Closed (503)`:** Like a bank vault — if the database goes down, reject payments safely instead of guessing *"approved."*
  - **`SET LOCAL` Tenant Isolation + Post-Commit `Ed25519` Voucher & `SHA-256` Hash-Chained Audit Log:** Isolates pooled tenant connections, signs `x402` vouchers only *after* commit, and makes historical audit tampering mathematically detectable.

### Lab 02 — Design a High-Read URL Shortener (Bitly / TinyURL)
- **Code:** [`src/labs/lab02-url-shortener-stampede.mjs`](./src/labs/lab02-url-shortener-stampede.mjs) · **Run:** `npm run coach -- 2`
- **What `v0` does wrong:** Queries a 20-connection database directly on every cache miss. When 150 users click an expired viral short link simultaneously, **130 users crash with `HTTP 503`!**
- **What changed in `v1` & *WHY*:**
  - **`Singleflight` Request Coalescing:** Request #1 queries Postgres while Requests #2–#150 wait 12ms and share its exact response — turning **150 DB queries into 1 (`0` crashes)**.
  - **Random `TTL Jitter (±20%)` + `Fail-Open` Read Fallback + Async Click Buffer:** Spreads cache expiry so keys don't stampede together, falls back to DB if cache is down, and batches click analytics asynchronously.

### Lab 03 — Design a Multi-Channel Notification & Webhook Engine (Twilio / Resend)
- **Code:** [`src/labs/lab03-notification-pipeline.mjs`](./src/labs/lab03-notification-pipeline.mjs) · **Run:** `npm run coach -- 3`
- **What `v0` does wrong:** Calls slow email/SMS/webhook providers synchronously inside user requests — hanging checkouts, sending duplicate SMS on retries, and losing messages on `HTTP 500`.
- **What changed in `v1` & *WHY*:**
  - **`202 Accepted` Queue + `Idempotency-Key` Dedup + 3-Retry `Dead-Letter Queue (DLQ)` Replay:** Responds in `<1ms`, drops duplicate retries, retries transient errors 3 times, and quarantines failing "poison" jobs in a DLQ so 1 bad job never blocks healthy traffic and can be replayed cleanly after recovery.

### Lab 04 — Design Ticketmaster High-Concurrency Seat Booking
- **Code:** [`src/labs/lab04-ticketmaster-seat-booking.mjs`](./src/labs/lab04-ticketmaster-seat-booking.mjs) · **Run:** `npm run coach -- 4`
- **What `v0` does wrong:** Locks multiple seats in whatever order the user clicked (`[Seat A02, Seat A01]` vs `[Seat A01, Seat A02]`) — causing **circular A-B / B-A Deadlocks** — and double-sells front-row seats under parallel rushes!
- **What changed in `v1` & *WHY*:**
  - **Ascending Lock Order (`ORDER BY seat_id ASC FOR UPDATE NOWAIT`):** Sorting seat IDs before locking makes circular deadlocks mathematically impossible, while `NOWAIT` fails fast instead of freezing connection pools.
  - **5-Minute Time-Bounded `HOLD` + `SKIP LOCKED` Expiry Sweeper:** Lets users type their credit card *outside* the database transaction, and automatically releases abandoned holds back to `AVAILABLE`.

### Lab 05 — Design Amazon E-Commerce Flash-Sale Checkout & Saga
- **Code:** [`src/labs/lab05-ecommerce-flash-sale-saga.mjs`](./src/labs/lab05-ecommerce-flash-sale-saga.mjs) · **Run:** `npm run coach -- 5`
- **What `v0` does wrong:** Oversells 5 flash-sale GPU units into negative stock under parallel buyers, AND when 3 credit cards decline *after* stock was subtracted, those 3 units leak forever ("ghost out-of-stock").
- **What changed in `v1` & *WHY*:**
  - **Decoupled Catalog Cache + Atomic Reservation + Compensating Saga Rollback + Transactional Outbox:** Keeps `95%` product browsing off the checkout DB, reserves inventory atomically, runs a **Compensating Saga** to restore stock immediately if payment declines, and writes an Outbox event so warehouse/email workers never miss a paid order.

### Lab 06 — Design WhatsApp / Uber Multi-Pod Real-Time Chat & Live GPS
- **Code:** [`src/labs/lab06-whatsapp-realtime-chat-fanout.mjs`](./src/labs/lab06-whatsapp-realtime-chat-fanout.mjs) · **Run:** `npm run coach -- 6`
- **What `v0` does wrong:** Stores WebSocket connections only in a single server's RAM. As soon as you scale to 2 Kubernetes pods (`Alice` on `Pod-A`, `Bob` on `Pod-B`), **Bob receives `0` messages**, and brief tunnel disconnects lose messages forever!
- **What changed in `v1` & *WHY*:**
  - **Shared Pub/Sub Backplane + Monotonic Sequence Cursor (`afterSeq`):** Fans messages across all horizontal WebSocket pods instantly and numbers every room message (`seq = 1, 2, 3...`) so reconnecting phones fetch exact missed messages with zero gaps.

### Lab 07 — Design a Distributed API Gateway & Rate Limiter (Cloudflare / Stripe)
- **Code:** [`src/labs/lab07-distributed-rate-limiter-gateway.mjs`](./src/labs/lab07-distributed-rate-limiter-gateway.mjs) · **Run:** `npm run coach -- 7`
- **What `v0` does wrong:** Uses a naive Fixed-Window counter (`10 req/sec`). An attacker fires 10 requests at `0.99s` and 10 requests at `1.01s` — **sneaking `20` requests (`2x` limit!) through in 20 milliseconds** and starving healthy tenants (`HTTP 503`)!
- **What changed in `v1` & *WHY*:**
  - **Per-Tenant Sliding-Window Log + Bulkhead Quota Isolation:** Measures the true trailing `1,000ms` window (blocking boundary bursts) and isolates quotas per tenant so an abusive noisy neighbor gets `HTTP 429` while healthy customers stay `100%` unaffected.

---

## Architecture Overview Across All 7 Labs

```mermaid
flowchart TD
    Client["CLI Coach / Browser Simulator + Capacity Calc (:4300) / k6 Load VUs"] --> GW["Lab 07: API Gateway (Per-Tenant Sliding-Window Rate Limiter)"]
    GW --> Pods["Stateless Node.js 22 Pods (Local PC or 3-Replica K3s Cluster)"]

    Pods --> L1["Lab 01: Payment & x402 Credit Ledger (Atomic Lock + Idempotency + Fail-Closed + SHA-256 Audit)"]
    Pods --> L2["Lab 02: URL Shortener (TTL Jitter + Singleflight 150->1 DB Read + Fail-Open)"]
    Pods --> L3["Lab 03: Notification Engine (202 Queue + Dedup + 3-Retry DLQ Replay)"]
    Pods --> L4["Lab 04: Ticketmaster Seats (Sorted ORDER BY seat_id NOWAIT Hold + Sweeper)"]
    Pods --> L5["Lab 05: E-Commerce Flash Sale (Atomic Reserve + Compensating Saga + Outbox)"]
    Pods --> L6["Lab 06: Multi-Pod Real-Time Chat (Pub/Sub Backplane + Sequence Cursor Catch-Up)"]
```

---

## Complete Self-Study & AI-Mentor Guides

1. **Beginner Zero-to-Senior Flight Manual:** [`docs/00-START-HERE-ZERO-TO-SENIOR.md`](./docs/00-START-HERE-ZERO-TO-SENIOR.md) — 4-Room Restaurant model, 14-word plain-English dictionary covering all 7 labs, gentle-to-advanced 7-day study schedule (`Lab 02` -> `Lab 01` Capstone), and 4-step blank-paper interview routine.
2. **Local `k6` & `K3s` Kubernetes Chaos Setup Guide:** [`docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md`](./docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md) — run `npm run env:check`, spin up `k3d` / `K3s` via `NodePort 30430`, deploy [`k8s/lab-deployment.yaml`](./k8s/lab-deployment.yaml), and kill pods mid-load.
3. **Whiteboard Brainstorming Workbook (8 Famous Interviews):** [`docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md`](./docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md).
4. **Built-In AI Principal-Engineer Mentor:** [`AGENTS.md`](./AGENTS.md) & [`CLAUDE.md`](./CLAUDE.md) — open this repo in **Claude Code, Antigravity, Cursor, or Copilot** and ask it to teach you from Lesson 1 or run a 15-minute mock interview!

---

## Observed Verification Evidence (`npm test` + `135-VU` Grafana `k6` Suite)

Full reproducible benchmark output is archived in [`evidence/k6-benchmark-summary.txt`](./evidence/k6-benchmark-summary.txt) (regenerate anytime via `node scripts/run-k6-benchmark.mjs --write-evidence`):

- **Automated Break-and-Fix Test Suite (`npm test`):** `9 / 9` passing (`0` failures) across all 7 labs, including concurrent multi-borrower tenant SHA-256 audit hash-chain serialization, transient vs. malformed DLQ replay, and pod-crash Saga reservation TTL recovery.
- **Grafana `k6` Multi-Scenario Load Suite (`npm run bench:k6` — `135` max VUs across 4 concurrent/staggered scenarios):**
  - **Checks Succeeded:** `100.00%` (`24,877 / 24,877` checks passed, `0.00%` `http_req_failed`)
  - **Throughput & Latency:** `24,870` HTTP requests (`~5,799 req/s`), `P95 = 6.75ms` (threshold `< 150ms`)
  - **All 7 Post-Load Teardown Invariants Verified:**
    - `Lab 01`: `$1,000.00` exact spend (`0.00%` overspend), `400 / 400` SHA-256 hash-chained audit rows intact
    - `Lab 02`: `0` DB pool exhaustion errors, `1` total DB query via `Singleflight` across `23,000+` hot reads
    - `Lab 03`: `100` duplicate retries deduplicated, `100` notifications cleanly drained
    - `Lab 04`: `12 / 12` Ticketmaster seats held cleanly (`0` double-bookings, `188` fast `NOWAIT` `409` rejects)
    - `Lab 05`: `25 / 25` Flash-Sale units sold (`0` negative inventory, `25` Transactional Outbox events)
    - `Lab 06`: `200` messages published with `400` cross-pod subscriber deliveries
    - `Lab 07`: `75` requests allowed (`25/window` across 3 tenants) + `125` overflow bursts blocked with `HTTP 429`

---

## Companion Open-Source Simulators & Learning References

We studied the best open-source simulators and load-testing educators across GitHub and YouTube and combined **visual capacity estimation (`>75%` saturation alerts)** with **real HTTP concurrency & `k6` verification**:
- [`vijaygupta18/system-design-simulator`](https://github.com/vijaygupta18/system-design-simulator) & [`taeezx44/System-design-playground`](https://github.com/taeezx44/System-design-playground) — Visual architecture canvases with capacity scoring and `>75%` saturation warnings (inspiration for our built-in Capacity & Bottleneck Calculator on `:4300`).
- [Fly.io Distributed Systems Challenges (`Maelstrom`)](https://fly.io/dist-sys/) — Fault-injected distributed systems verification.
- [`ZeeshanAdilButt/system-design-labs`](https://github.com/ZeeshanAdilButt/system-design-labs) & [`rahulshettyacademy/SystemDesign`](https://github.com/rahulshettyacademy/SystemDesign) — Docker Compose microservice bottleneck & `k6` journey labs.
- [`donnemartin/system-design-primer`](https://github.com/donnemartin/system-design-primer) & [`ByteByteGoHq/system-design-101`](https://github.com/ByteByteGoHq/system-design-101) — Visual concept catalogs.
- [`shafiktanbir/pgbouncer-rls-isolation-lab`](https://github.com/shafiktanbir/pgbouncer-rls-isolation-lab) — Companion PostgreSQL 16 + PgBouncer `FORCE ROW LEVEL SECURITY` lab.
