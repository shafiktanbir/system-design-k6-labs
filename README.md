# System Design Flight Simulator: Zero-to-Senior Break-and-Fix Labs (`Node.js` · `k6` · `K3s`)

Most people study System Design by memorizing whiteboard diagrams (`Load Balancer -> Cache -> Database -> Queue`). Then in a real interview or production outage, someone asks ***"Why did you put that there, and what breaks first at 10,000 requests per second?"*** — and they freeze.

This repository is a **hands-on System Design Flight Simulator** designed so **anyone — even with zero prior System Design experience — can clone it, watch naive `v0` code break under real parallel traffic, understand *why* every `v1` architectural change exists, and practice with a built-in AI Mentor.**

---

## Quick Start in 60 Seconds (Zero External NPM Dependencies)

You only need **Node.js `20+`** to run the guided lessons, unit tests, and visual browser simulator (`k6` and `K3s` Kubernetes are optional next steps):

```bash
git clone https://github.com/shafiktanbir/system-design-k6-labs.git
cd system-design-k6-labs

# 1. Check which optional tools (k6, Docker, kubectl, K3s) are on your PC
npm run env:check

# 2. Run the guided terminal coach (watches v0 crash & v1 fix side-by-side!)
npm run coach -- all

# 3. Launch the interactive visual Browser Simulator at http://127.0.0.1:4300
npm start

# 4. Run automated concurrency tests (+ optional 115-VU Grafana k6 load test)
npm test
npm run bench:k6
```

---

## What Is Inside & *WHY* We Made Every Architectural Change (`v0` -> `v1`)

Instead of throwing buzzwords at you, each lab compares a **Naive `v0` version** (the code most developers write first) against a **Hardened `v1` version**, explaining **what broke, what changed, and why**:

### Lab 01 — The Double-Spend Money Bug (`Payments, Wallets, Credits & Ticket Booking`)
- **Code:** [`src/labs/lab01-x402-credit-rail.mjs`](./src/labs/lab01-x402-credit-rail.mjs) · **Run it:** `npm run coach -- 1`
- **What `v0` does wrong:** A customer has a **$100** credit limit. The naive code checks `if (balance >= $25)`, waits 2 milliseconds for a network/DB hop, and subtracts `$25`. When a looping AI agent or script fires **40 parallel `$25` requests at the exact same millisecond**, all 40 read `"$100 available"` before any subtraction finishes — **spending `$1,000` on a `$100` limit!**
- **What we changed in `v1` — and *WHY*:**
  1. **Atomic Row Lock (`withBorrowerRowLock` / SQL `FOR UPDATE`):** *Why?* Forces concurrent payments on the same customer account to line up one-by-one for a millisecond so *"check balance + subtract money"* happens as one unbreakable step (`4` succeed = `$100.00`, `36` cleanly reject with `HTTP 402`).
  2. **`Idempotency-Key` (Unique Receipt ID):** *Why?* When Wi-Fi drops or an AI agent times out and retries the exact same `$25` payment 5 times, the server recognizes the receipt ID and returns the original result instead of charging `$125`.
  3. **`Fail-Closed` (`HTTP 503` when DB is down):** *Why?* Like a bank vault — if the database goes offline during a money check, you **must block** the transaction rather than guessing *"approved."*
  4. **Transaction-Scoped Tenant Isolation (`SET LOCAL` equivalent):** *Why?* Under connection pooling (`PgBouncer`), database connections are reused across customers; scoping tenant IDs strictly to the active transaction prevents Customer A from ever seeing Customer B's ledger.
  5. **Post-Commit `Ed25519` Voucher Signing & `SHA-256` Hash-Chained Audit Log:** *Why?* We only sign the cryptographic `x402` payment voucher *after* the debit is safely committed, and chain every audit log row's SHA-256 hash to the previous row so tampering is mathematically detectable.

---

### Lab 02 — The Viral Link Database Crash (`URL Shorteners, Product Catalogs & News Feeds`)
- **Code:** [`src/labs/lab02-url-shortener-stampede.mjs`](./src/labs/lab02-url-shortener-stampede.mjs) · **Run it:** `npm run coach -- 2`
- **What `v0` does wrong:** Your database only allows **20 simultaneous connections** (just like a small PostgreSQL server). When a popular short link is missing or expires from cache and **150 users click it at the same instant**, all 150 slam the database at once — **130 users crash with `HTTP 503`!**
- **What we changed in `v1` — and *WHY*:**
  1. **`Singleflight` Request Coalescing:** *Why?* When 150 users ask for the exact same uncached link `/s/hot` at the same millisecond, Request #1 queries the database while Requests #2–#150 wait 12ms and share Request #1's exact answer — turning **150 database queries into 1 query (`0` crashes!)**.
  2. **Randomized Cache Expiry (`TTL Jitter ±20%`):** *Why?* If 10,000 cached items all expire at exactly `60.00s`, they cause a synchronized "cache stampede." Adding random seconds spreads refreshes smoothly over time.
  3. **`Fail-Open` Read Fallback:** *Why?* Unlike money, redirecting a public link is read-only. Like a fire exit, if the Redis cache goes offline, falling back directly to the database keeps the website working instead of showing an error page.
  4. **Buffered Async Click Analytics:** *Why?* Updating a click-counter row in SQL on every redirect slows down users; buffering clicks in memory/queue and flushing in batches keeps redirects fast.

---

### Lab 03 — The Slow & Failing Third-Party API (`Emails, SMS, Push & Webhooks`)
- **Code:** [`src/labs/lab03-notification-pipeline.mjs`](./src/labs/lab03-notification-pipeline.mjs) · **Run it:** `npm run coach -- 3`
- **What `v0` does wrong:** Calling an external email/SMS provider directly inside your user's HTTP checkout request makes your app slow whenever the provider lags, sends duplicate messages when callers retry, and loses notifications forever when the provider throws `HTTP 500`.
- **What we changed in `v1` — and *WHY*:**
  1. **Async Queue (`HTTP 202 Accepted`):** *Why?* Accepts the job in `<1ms` so the user never waits on slow third-party servers.
  2. **Producer Retry Deduplication (`Idempotency-Key`):** *Why?* Ensures upstream retries never spam a customer with 3 duplicate SMS messages.
  3. **3 Bounded Retries + Dead-Letter Queue (`DLQ`) Replay:** *Why?* Retries temporary network hiccups 3 times, then moves persistently failing "poison" jobs into a side holding queue (`DLQ`) so 1 broken message never blocks 10,000 healthy messages — and lets engineers replay them cleanly once the provider recovers.

---

## Architecture Map Across All 3 Labs

```mermaid
flowchart TD
    Users["Learners / Browser UI (:4300) / 115 k6 Load VUs"] --> API["Stateless Node.js 22 Lab Server (Local PC or 3-Replica K3s)"]

    subgraph L1["Lab 01: Money & Credit Ledger (Fail-Closed)"]
        API --> Rate["Rate Limiter & Idempotency-Key Check"]
        Rate --> Lock["Atomic Per-Account Row Lock + Policy Check"]
        Lock --> Audit["SHA-256 Hash-Chained Audit Log + Ed25519 x402 Voucher"]
    end

    subgraph L2["Lab 02: Read-Heavy URL Shortener (Fail-Open)"]
        API --> Cache["Read Cache (Randomized TTL Jitter)"]
        Cache -- "150 Simultaneous Cold Misses" --> SF["Singleflight Coalescing -> 1 Single DB Query"]
    end

    subgraph L3["Lab 03: Async Notification Pipeline"]
        API --> Queue["202 Accepted Queue + Duplicate Filter"]
        Queue --> Worker["3-Retry Worker -> Dead-Letter Queue (DLQ) & Replay"]
    end
```

---

## Guided Study Path (Self-Study + Built-In AI Mentor)

1. **Start From Zero Knowledge:** Read [`docs/00-START-HERE-ZERO-TO-SENIOR.md`](./docs/00-START-HERE-ZERO-TO-SENIOR.md) (the **4-Room Restaurant Model**, 10-word plain-English dictionary, 7-day study plan, and 4-step blank-paper interview routine).
2. **Install `k6` & Local `K3s` Kubernetes (Optional Chaos Drills):** Read [`docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md`](./docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md) to spin up a 3-node `K3s` / `k3d` cluster, deploy [`k8s/lab-deployment.yaml`](./k8s/lab-deployment.yaml), and kill pods mid-traffic to watch Kubernetes self-heal.
3. **Practice the 8 Famous Interview Questions (= 6 Core Patterns):** Read [`docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md`](./docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md) covering **Ticketmaster**, **E-Commerce & Flash Sales**, **Stripe/Wallet Ledgers**, **URL Shorteners**, **Notification Engines**, and **WhatsApp / Live GPS Tracking**.
4. **Practice With Your AI Editor (`AGENTS.md` & `CLAUDE.md` Included!):**
   Open this cloned folder in **Claude Code, Antigravity, Cursor, GitHub Copilot, or Codex**. Your AI automatically reads [`AGENTS.md`](./AGENTS.md) and acts as a **Principal-Engineer Mentor** — try asking it:
   - *"Teach me Lesson 1 from zero and quiz me before showing the `v1` fix."*
   - *"Check my PC with `npm run env:check` and help me install `k6` or `k3d`."*
   - *"Run a 15-minute mock System Design interview with me on Design Ticketmaster."*

---

## Verified Benchmark Output (`npm test && npm run bench:k6`)

Raw benchmark evidence saved in [`evidence/k6-benchmark-summary.txt`](./evidence/k6-benchmark-summary.txt):

```text
✔ Lab 01 (Breakpoint vs Fix): v0 Naive overspends massively under 100 parallel agent calls, while v1 Hardened enforces 0.00% overspend
✔ Lab 01: End-to-end x402 HTTP 402 challenge -> Ed25519 signed voucher -> anti-replay -> batched Base USDC settlement
✔ Lab 01: Fail-Closed money posture + Tenant RLS isolation + Policy Interceptor
✔ Lab 02 (Breakpoint vs Fix): v0 URL Shortener exhausts 20-conn DB pool on 150 cold misses, while v1 Singleflight collapses 150 misses into 1 DB query
✔ Lab 03: Notification Pipeline deduplicates producer retries, quarantines poison jobs in DLQ after 3 attempts, and replays cleanly
ℹ pass 5 | fail 0

█ TOTAL RESULTS (Grafana k6 — 115 Concurrent VUs)
  checks_total.......: 6791    1637.40/s (100.00% succeeded, 0 failed)
  http_req_duration..: med=17.28ms  p(90)=32.61ms  p(95)=38.27ms
  http_req_failed....: 0.00% (0 out of 6789)
  ✓ zero oversell invariant (spent == $1,000.00 exact across 400 concurrent agent calls)
  ✓ SHA-256 audit hash chain 100% intact across 400 concurrent tx
  ✓ Singleflight collapsed cold storm into 1 DB query (6,061 cache hits, 0 pool errors)
```

---

## Companion Open-Source System Design References

- [`ZeeshanAdilButt/system-design-labs`](https://github.com/ZeeshanAdilButt/system-design-labs) — Runnable Docker Compose microservice bottleneck labs.
- [`rahulshettyacademy/SystemDesign`](https://github.com/rahulshettyacademy/SystemDesign) — E-commerce microservice architecture with `k6` load scripts.
- [`luketn/docker-k6-grafana-influxdb`](https://github.com/luketn/docker-k6-grafana-influxdb) & [`MarcelMYSchmitt/api-loadtests-docker`](https://github.com/MarcelMYSchmitt/api-loadtests-docker) — Containerized `k6` + live Grafana dashboard templates.
- [`donnemartin/system-design-primer`](https://github.com/donnemartin/system-design-primer) & [`ByteByteGoHq/system-design-101`](https://github.com/ByteByteGoHq/system-design-101) — Visual concept catalogs to pair with live `k6` simulations.
- [`shafiktanbir/pgbouncer-rls-isolation-lab`](https://github.com/shafiktanbir/pgbouncer-rls-isolation-lab) — Companion PostgreSQL 16 + PgBouncer transaction-mode `FORCE ROW LEVEL SECURITY` & cursor-keyset `pg_toast` migration lab.
