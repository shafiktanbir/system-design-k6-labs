# Principal Engineer AI & Team Scaling Guide — Lab 03: Multi-Channel Notification & Webhook Engine

## 1. Instructions for AI Coding Agents (Teaching a Junior Engineer From Zero)

Guide the learner through [`lab.mjs`](./lab.mjs) in **4 Socratic Turns**:

1. **Turn 1 — Diagnose Stage 1 (`Synchronous Inline Webhook Inside User Request`):**
   - Run `npm run coach -- 3`. Inspect `stage1SyncSqlWebhook`: the API waits inline for Twilio/SendGrid, lacks `idempotency_key`, and records `FAILED_LOST` on provider `500`.
   - Ask: *"If Stripe or Checkout calls our notification service synchronously and SendGrid has a 30-second outage, what happens to Checkout?"* (Answer: Cascading failure — Checkout threads hang, upstream retries spam duplicate SMS, and `500`s drop receipts forever!).
2. **Turn 2 — Build a Production Queue Inside PostgreSQL First (`Stage 2` — `FOR UPDATE SKIP LOCKED` + `DLQ`):**
   - Before reaching for Kafka/RabbitMQ, show `stage2PostgresSkipLockedEnqueue` + `drainPostgresQueueWorkerSql`:
     - `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING` -> instant `<3ms` `202 Accepted`!
     - Partial index `WHERE status = 'PENDING'` + `ORDER BY priority DESC, id ASC FOR UPDATE SKIP LOCKED` lets 10 worker pods pull concurrently with **zero lock blocking**, always delivering `2FA OTP (priority=10)` ahead of `marketing (priority=0)`!
     - Exponential backoff (`100ms, 200ms, 400ms`) + `status = 'DLQ'` after 3 failures + `replayDlqSql()` separating transient outages from permanent malformed poison payloads!
3. **Turn 3 — Scale Burst Ingestion With Redis Priority Queues & Provider Token Bucket (`Stage 3`):**
   - Show `stage3RedisPriorityIngestAndDrain`: when a breaking-news event fires `100,000` notifications in 2 seconds, Redis `SET NX EX` + `ntf:queue:high`/`ntf:queue:normal` + `PROVIDER_TOKEN_BUCKET_LUA` absorbs the spike without exhausting Postgres `WAL` IOPS, and throttles workers so Twilio/SES doesn't ban our IP!
4. **Turn 4 — 45-Second Verbal Defense:**
   - Ask: *"Why must `2FA OTP` and `Marketing Blast` NEVER share the same FIFO queue?"* (Head-of-line blocking: a 1M promo blast makes a user's 60-second login OTP arrive 25 minutes late!).

---

## 2. Engineering Team Production Scaling Playbook

| Traffic / Scale Tier | Recommended Architecture | Trigger to Upgrade to Next Stage |
| :--- | :--- | :--- |
| **`< 1,500 jobs/sec`** (`~100M/day`) | **Stage 2 (`PostgreSQL FOR UPDATE SKIP LOCKED`)** — zero extra broker ops overhead, ACID transactional enqueue! | `notifications` table bloat (`autovacuum` lag on churned rows) or burst ingest `> 5,000 msgs/sec`. |
| **`1,500 – 50,000 jobs/sec`** | **Stage 3** (`Redis Streams / BullMQ` or `RabbitMQ` with separate `high`/`normal`/`bulk` queues + Lua per-provider Token Bucket + Postgres audit/DLQ) | Multi-consumer event replay or `> 50k msgs/sec` sustained multi-channel fan-out needed. |
| **`50,000 – 1M+ jobs/sec`** (Stage 4 Hyperscale) | **Partitioned Kafka** (separate topics `ntf.high`, `ntf.normal`, `ntf.retry.1m`, `ntf.dlq`) + Redis user opt-out/dedup cache + ClickHouse delivery telemetry | Strict regulatory multi-region active-active failover across SMS/Email vendors (Twilio -> Vonage circuit breaker). |

### Team PR Review Checklist (Async Queues & Webhooks)
- [ ] Ingestion returns `202 Accepted` after durable write; external HTTP providers are never called inside user transactions.
- [ ] Priority lanes (`critical_otp`, `transactional`, `marketing`) are physically isolated so bulk blasts cannot starve OTPs.
- [ ] Retries use exponential backoff + random jitter, bounded `max_attempts`, and a `DLQ` with replay + poison-message quarantine.
- [ ] Consumer delivery is idempotent downstream (passing provider idempotency headers where supported).
