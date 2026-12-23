# System Design Flight Simulator: Zero-to-Senior Break-and-Fix `k6` & `K3s` Labs

> **Built for Both Total Beginners & Senior Interview Prep:** System design diagrams look easy on a whiteboard until 10,000 concurrent requests hit one database lock, expired cache key, or retry loop. Clone this repo on any PC to learn from **zero prior system-design knowledge** using:
> 1. **Plain-English Beginner Flight Manual** ([`docs/00-START-HERE-ZERO-TO-SENIOR.md`](./docs/00-START-HERE-ZERO-TO-SENIOR.md))
> 2. **Interactive Terminal Flight Coach** (`npm run coach`) & **Browser Visual Simulator** (`npm start` -> `http://127.0.0.1:4300`)
> 3. **Built-In AI Principal-Engineer Mentor** ([`AGENTS.md`](./AGENTS.md) & [`CLAUDE.md`](./CLAUDE.md) — open in Claude Code, Cursor, Antigravity, or Copilot and your AI automatically coaches and mock-interviews you!)
> 4. **Local `K3s` Kubernetes & Grafana `k6` Chaos Setup Guide** ([`docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md`](./docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md) + `npm run env:check`)

---

## Start in 60 Seconds (Zero External NPM Packages Needed)

Only **Node.js `20+`** is required to run the lessons, tests, and visual simulator:

```bash
git clone https://github.com/shafiktanbir/system-design-k6-labs.git
cd system-design-k6-labs

# 1. Check what optional tools (k6, Docker, kubectl, K3s) are on your PC
npm run env:check

# 2. Run the guided beginner-friendly CLI lessons (watches v0 crash & v1 fix live!)
npm run coach
npm run coach -- all

# 3. Open the visual Break-and-Fix Browser Flight Simulator on http://127.0.0.1:4300
npm start

# 4. Run automated concurrency & cryptographic tests (+ optional 115-VU k6 load benchmark)
npm test
npm run bench:k6
```

---

## Learning Path (From Zero Knowledge to Senior Interview Ready)

| Step | Guide / Command | What You Master |
| :--- | :--- | :--- |
| **Step 0 (Zero Knowledge)** | [`docs/00-START-HERE-ZERO-TO-SENIOR.md`](./docs/00-START-HERE-ZERO-TO-SENIOR.md) | The **4-Room Restaurant Model**, 10-word plain-English dictionary (`P95`, `TOCTOU`, `Idempotency`, `Singleflight`, `Fail-Open/Closed`, `DLQ`, `Sharding`), and 7-day study plan |
| **Step 1 (`Lab 01`)** | `npm run coach -- 1` · [`lab01-x402-credit-rail.mjs`](./src/labs/lab01-x402-credit-rail.mjs) | **Money & Double-Spend Prevention (`Fail-Closed`):** TOCTOU race (`v0`) vs. `Idempotency-Key`, `SET LOCAL` tenant isolation, atomic debit, **Ed25519 `x402` vouchers**, **SHA-256 hash-chained audit logs**, and batched settlement (`v1`) |
| **Step 2 (`Lab 02`)** | `npm run coach -- 2` · [`lab02-url-shortener-stampede.mjs`](./src/labs/lab02-url-shortener-stampede.mjs) | **Read Storms & Cache Stampedes (`Fail-Open`):** 20-conn DB pool crash (`503`) vs. TTL jitter + **`Singleflight` Promise coalescing** (`150` misses -> `1` DB read) |
| **Step 3 (`Lab 03`)** | `npm run coach -- 3` · [`lab03-notification-pipeline.mjs`](./src/labs/lab03-notification-pipeline.mjs) | **Async Queues & Reliability:** `202 Accepted` decoupling, producer retry dedup, 3-retry backoff, and **Dead-Letter Queue (`DLQ`)** replay |
| **Step 4 (`k6` & `K3s`)** | [`docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md`](./docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md) · [`k8s/lab-deployment.yaml`](./k8s/lab-deployment.yaml) | Installing `k6` & local **`K3s` / `k3d` Kubernetes**, deploying 3 non-root pods with readiness probes, scaling replicas, and killing pods mid-load |
| **Step 5 (Interviews)** | [`docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md`](./docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md) | **8 Famous Interviews = 6 Core Patterns:** Ticketmaster, E-Commerce Flash Sale, Payment Ledger, URL Shortener, Notifications, and WhatsApp / Live GPS |

---

## Architecture Overview

```mermaid
flowchart TD
    Agents["Concurrent AI Agents & Users (CLI Coach / Browser UI / k6 VUs)"] --> API["Stateless Node.js 22 Lab Pods (:4300 on Local PC or K3s)"]

    subgraph Lab01["Lesson 1: AI-Agent x402 Credit Rail (Fail-Closed Money)"]
        API --> Shield["Fast Rate Shield & Hot Idempotency Cache"]
        Shield --> Policy["Deterministic Policy Interceptor (Per-Tx Cap, Merchant Allowlist, Retry Budget)"]
        Policy --> Ledger["Tenant-Scoped (SET LOCAL) Atomic Credit Debit + Payload-Hashed Idempotency-Key"]
        Ledger --> Audit["Canonical SHA-256 Hash-Chained Append-Only Audit Log"]
        Audit --> Voucher["Asymmetric Ed25519 x402 Voucher Signer -> Async Batched Base USDC Settlement"]
    end

    subgraph Lab02["Lesson 2: High-Read URL Shortener (Fail-Open Reads)"]
        API --> Cache["Read-Through Cache (Randomized TTL Jitter +-20%)"]
        Cache -- "Cold Miss Storm" --> SF["Singleflight In-Flight Promise Coalescing (150 Misses -> 1 DB Read)"]
        SF --> Pool["Bounded 20-Connection DB Pool + Async Click-Analytics Buffer"]
    end

    subgraph Lab03["Lesson 3: Resilient Notification Pipeline"]
        API --> Ingest["202 Accepted Queue + Idempotency-Key Producer Dedup"]
        Ingest --> Worker["Bounded 3-Attempt Worker -> Dead-Letter Queue (DLQ) Quarantine & Replay"]
    end
```

---

## Talk With Your AI Mentor (`AGENTS.md` / `CLAUDE.md`)

Open this cloned directory in **Claude Code, Antigravity, Cursor, GitHub Copilot, or Codex** and ask:
- *"Check my PC tools with `npm run env:check` and help me set up `k6` or `K3s`."*
- *"Teach me System Design from zero starting at Lesson 1, and quiz me before showing `v1`."*
- *"Run a 15-minute mock System Design interview with me on Design Ticketmaster (or E-Commerce / Payment System / URL Shortener) and grade my spoken trade-offs."*

---

## Observed Verification Evidence (`npm test && npm run bench:k6`)

Full raw output: [`evidence/k6-benchmark-summary.txt`](./evidence/k6-benchmark-summary.txt)

```text
✔ Lab 01 (Breakpoint vs Fix): v0 Naive overspends massively under 100 parallel agent calls, while v1 Hardened enforces 0.00% overspend
✔ Lab 01: End-to-end x402 HTTP 402 challenge -> Ed25519 signed voucher -> anti-replay -> batched Base USDC settlement
✔ Lab 01: Fail-Closed money posture + Tenant RLS isolation + Policy Interceptor
✔ Lab 02 (Breakpoint vs Fix): v0 URL Shortener exhausts 20-conn DB pool on 150 cold misses, while v1 Singleflight collapses 150 misses into 1 DB query
✔ Lab 03: Notification Pipeline deduplicates producer retries, quarantines poison jobs in DLQ after 3 attempts, and replays cleanly
ℹ pass 5 | fail 0

█ TOTAL RESULTS (k6 Multi-Scenario Load — 115 VUs)
  checks_total.......: 6791    1637.40/s (100.00% succeeded, 0 failed)
  http_req_duration..: med=17.28ms  p(90)=32.61ms  p(95)=38.27ms
  http_req_failed....: 0.00% (0 out of 6789)
  ✓ zero oversell invariant (spent == $1,000.00 exact across 400 concurrent agent calls)
  ✓ SHA-256 audit hash chain 100% intact across 400 concurrent tx
  ✓ Singleflight collapsed cold storm into 1 DB query (6,061 cache hits, 0 pool errors)
```

---

## Companion Open-Source & Community System Design References

- [`ZeeshanAdilButt/system-design-labs`](https://github.com/ZeeshanAdilButt/system-design-labs) — Runnable Docker Compose microservice bottleneck labs.
- [`rahulshettyacademy/SystemDesign`](https://github.com/rahulshettyacademy/SystemDesign) — E-commerce microservice architecture with `k6` load scripts.
- [`luketn/docker-k6-grafana-influxdb`](https://github.com/luketn/docker-k6-grafana-influxdb) & [`MarcelMYSchmitt/api-loadtests-docker`](https://github.com/MarcelMYSchmitt/api-loadtests-docker) — Containerized `k6` + live Grafana dashboard templates.
- [`donnemartin/system-design-primer`](https://github.com/donnemartin/system-design-primer) & [`ByteByteGoHq/system-design-101`](https://github.com/ByteByteGoHq/system-design-101) — Visual concept catalogs to pair with live `k6` simulations.
- [`shafiktanbir/pgbouncer-rls-isolation-lab`](https://github.com/shafiktanbir/pgbouncer-rls-isolation-lab) — Companion PostgreSQL 16 + PgBouncer transaction-mode `FORCE ROW LEVEL SECURITY` & cursor-keyset `pg_toast` migration lab.
