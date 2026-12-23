# Real-Time System Design Break-and-Fix `k6` Labs

> **Plain-English Overview (For Founders, CTOs & Engineering Managers):** System design diagrams look clean on a whiteboard until 10,000 parallel requests hit a single database lock, cache key, or retry loop. This repository packages runnable **Break-and-Fix** simulations where each lab exposes an intentional `v0` production failure mode (double-spend TOCTOU races, hot-key cache stampede pool exhaustion, poison-message retry storms) side-by-side with its `v1` hardened architecture — verified continuously under multi-scenario **`k6`** load and `node:test` concurrency invariants.

---

## Architecture Overview

```mermaid
flowchart TD
    Agents["Concurrent AI Agents & Users (k6 VUs)"] --> API["Stateless Node.js 22 Lab Server (:4300)"]

    subgraph Lab01["Lab 01: AI-Agent x402 Credit Rail (Fail-Closed Money)"]
        API --> Shield["Fast Rate Shield & Hot Idempotency Cache"]
        Shield --> Policy["Deterministic Policy Interceptor (Per-Tx Cap, Merchant Allowlist, Retry Budget)"]
        Policy --> Ledger["Tenant-Scoped (SET LOCAL) Atomic Credit Debit + Payload-Hashed Idempotency-Key"]
        Ledger --> Audit["Canonical SHA-256 Hash-Chained Append-Only Audit Log"]
        Audit --> Voucher["Asymmetric Ed25519 x402 Voucher Signer -> Async Batched Base USDC Settlement"]
    end

    subgraph Lab02["Lab 02: High-Read URL Shortener (Fail-Open Reads)"]
        API --> Cache["Read-Through Cache (Randomized TTL Jitter +-20%)"]
        Cache -- "Cold Miss Storm" --> SF["Singleflight In-Flight Promise Coalescing (150 Misses -> 1 DB Read)"]
        SF --> Pool["Bounded 20-Connection DB Pool + Async Click-Analytics Buffer"]
    end

    subgraph Lab03["Lab 03: Resilient Notification Pipeline"]
        API --> Ingest["202 Accepted Queue + Idempotency-Key Producer Dedup"]
        Ingest --> Worker["Bounded 3-Attempt Worker -> Dead-Letter Queue (DLQ) Quarantine & Replay"]
    end
```

---

## Included Break-and-Fix Simulations

| Lab | `v0` Naive Breakpoint (Proven in Tests) | `v1` Hardened Production Fix | Verified Invariant |
| :--- | :--- | :--- | :--- |
| **Lab 01: AI-Agent `x402` Credit Rail & Ledger** ([`lab01-x402-credit-rail.mjs`](./src/labs/lab01-x402-credit-rail.mjs)) | Non-atomic `READ -> await -> WRITE` (TOCTOU race) overspends `$100` credit line under 100 parallel `$25` agent calls | **Fail-closed (`503`)** degradation guard, deterministic policy middleware, `SET LOCAL` tenant isolation, payload-hashed `Idempotency-Key`, atomic per-borrower row lock debit, **Ed25519** `x402` voucher signing *after* commit, **SHA-256 hash-chained** immutable audit log, and batched Base USDC settlement | **`0.00%` overspend** (`4` exact `$25` approvals, `96` deterministic `402` rejects, `100/100` audit hashes intact) |
| **Lab 02: Hot-Link URL Shortener** ([`lab02-url-shortener-stampede.mjs`](./src/labs/lab02-url-shortener-stampede.mjs)) | `150` concurrent cold-cache redirects exhaust a `20`-connection DB pool (`130` `HTTP 503` failures) | Randomized TTL jitter (`±20%`), **`Singleflight` Promise coalescing**, **fail-open** DB fallback when cache is offline, and buffered async analytics flush | **`150` concurrent misses collapsed into `1` DB query** (`0` `503` errors) |
| **Lab 03: Multi-Channel Notification Pipeline** ([`lab03-notification-pipeline.mjs`](./src/labs/lab03-notification-pipeline.mjs)) | Synchronous provider calls block HTTP latency, duplicate on retries, and drop events on `500` outages | Fast `202 Accepted` queue ingestion, `Idempotency-Key` deduplication, bounded `3`-attempt retries, **Dead-Letter Queue (DLQ)** quarantine, and post-recovery replay | **`0` duplicate deliveries + `100%` DLQ recovery** |

---

## Quick Start (Zero External NPM Dependencies)

Requirements: **Node.js `>= 20`** (and **`k6`** for load benchmarks).

```bash
# 1. Run all Break-and-Fix concurrency & cryptographic invariant tests
npm test

# 2. Run multi-scenario k6 load benchmark (writes summary to evidence/k6-benchmark-summary.txt)
npm run bench:k6

# 3. Launch interactive browser Break-and-Fix simulator UI on http://127.0.0.1:4300
npm start
```

### Interactive Browser Simulator (`http://127.0.0.1:4300`)
Running `npm start` serves a zero-build dark-mode visual simulator at `http://127.0.0.1:4300` (plus Prometheus metrics at `/metrics`) where you can trigger:
- **60x Parallel `$25` AI-Agent `x402` Payment Burst** (`v0` TOCTOU overspend vs. `v1` `$100.00` exact cap + SHA-256 audit chain verification)
- **80x Cold-Cache URL Shortener Redirect Storm** (`v0` `503` pool collapse vs. `v1` `Singleflight` `1`-query coalescing)

---

## Observed Verification Evidence

Run locally on Node.js 22 + Grafana `k6` ([`evidence/k6-benchmark-summary.txt`](./evidence/k6-benchmark-summary.txt)):

```text
✔ Lab 01 (Breakpoint vs Fix): v0 Naive overspends massively under 100 parallel agent calls, while v1 Hardened enforces 0.00% overspend
✔ Lab 01: End-to-end x402 HTTP 402 challenge -> Ed25519 signed voucher -> anti-replay -> batched Base USDC settlement
✔ Lab 01: Fail-Closed money posture + Tenant RLS isolation + Policy Interceptor
✔ Lab 02 (Breakpoint vs Fix): v0 URL Shortener exhausts 20-conn DB pool on 150 cold misses, while v1 Singleflight collapses 150 misses into 1 DB query
✔ Lab 03: Notification Pipeline deduplicates producer retries, quarantines poison jobs in DLQ after 3 attempts, and replays cleanly
ℹ pass 5 | fail 0

█ TOTAL RESULTS (k6 Multi-Scenario Load)
  checks_total.......: 6791    1637.40/s (100.00% succeeded, 0 failed)
  http_req_duration..: med=17.28ms  p(90)=32.61ms  p(95)=38.27ms
  http_req_failed....: 0.00% (0 out of 6789)
  ✓ zero oversell invariant (spent == $1,000.00 exact across 400 concurrent agent calls)
  ✓ SHA-256 audit hash chain 100% intact across 400 concurrent tx
  ✓ Singleflight collapsed cold storm into 1 DB query (6,061 cache hits, 0 pool errors)
```

---

## Famous System Design Brainstorming Workbook & Community References

- **Brainstorming Workbook (8 Famous Systems = 6 Core Patterns):** [`docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md`](./docs/FAMOUS_SYSTEM_DESIGN_PLAYBOOK.md) — covers **Ticketmaster Seat Booking**, **E-Commerce & Flash Sales**, **Payment Ledgers (`x402`/Stripe)**, **URL Shorteners**, **Notification & Webhook Pipelines**, and **Real-Time WebSocket Transit/Chat**.
- **Companion Community & Open-Source Reference Repos:**
  - [`ZeeshanAdilButt/system-design-labs`](https://github.com/ZeeshanAdilButt/system-design-labs) — Runnable Docker Compose microservice bottleneck labs (URL shortener, replicas, Redis, SQL/NoSQL).
  - [`rahulshettyacademy/SystemDesign`](https://github.com/rahulshettyacademy/SystemDesign) — E-commerce microservice architecture with `k6` journey load scripts (search, cart, payment).
  - [`luketn/docker-k6-grafana-influxdb`](https://github.com/luketn/docker-k6-grafana-influxdb) & [`MarcelMYSchmitt/api-loadtests-docker`](https://github.com/MarcelMYSchmitt/api-loadtests-docker) — Containerized `k6` + live Grafana bottleneck dashboard templates.
  - [`donnemartin/system-design-primer`](https://github.com/donnemartin/system-design-primer) & [`ByteByteGoHq/system-design-101`](https://github.com/ByteByteGoHq/system-design-101) — Visual concept catalogs to pair with live `k6` Break-and-Fix benchmarks.
  - [`shafiktanbir/pgbouncer-rls-isolation-lab`](https://github.com/shafiktanbir/pgbouncer-rls-isolation-lab) — Companion PostgreSQL 16 + PgBouncer transaction-mode `FORCE ROW LEVEL SECURITY` & cursor-keyset `pg_toast` migration lab.
