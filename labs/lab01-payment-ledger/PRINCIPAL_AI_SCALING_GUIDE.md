# Principal Engineer AI & Team Scaling Guide — Lab 01: Payment Wallet & `x402` Credit Ledger

## 1. Instructions for AI Coding Agents (Teaching a Junior Engineer From Zero)

When a learner opens `labs/lab01-payment-ledger/` and asks you to teach or practice this lab, follow this **strict 4-Turn Socratic Loop** (never dump Stage 3 immediately!):

1. **Turn 1 — Run Stage 1 (`User -> Server -> Real PostgreSQL`) & Inspect the Real Crash:**
   - Have the learner run `npm run coach -- 1` (or click **Lab 01** on `http://127.0.0.1:4300`).
   - Show them `stage1NaiveSql` in [`lab.mjs`](./lab.mjs): `SELECT balance_cents` followed by `UPDATE wallets SET balance_cents = balance_cents - $1`.
   - Ask them: *"Under PostgreSQL's default `READ COMMITTED` isolation, if 30 requests execute `SELECT balance_cents` before the first `COMMIT` finishes, what value do all 30 read?"*
2. **Turn 2 — Harden PostgreSQL First (`Stage 2` — Zero Extra Boxes):**
   - Walk through `stage2HardenedSql`:
     1. `SELECT set_config('app.current_tenant', $1, true)` inside `BEGIN...COMMIT` so `PgBouncer` transaction pooling never leaks tenant state and PostgreSQL `FORCE ROW LEVEL SECURITY` blocks cross-tenant access at the DB kernel.
     2. `payment_idempotency_keys` (`PRIMARY KEY (tenant_id, idempotency_key)` + `payload_sha256` conflict `409`).
     3. Atomic row lock (`FOR UPDATE`) + conditional `UPDATE ... WHERE balance_cents >= $1`.
     4. Immutable `audit_ledger` (`REVOKE UPDATE, DELETE` on `lab_app`) chained by `SHA-256` + `settlement_outbox`.
3. **Turn 3 — Prove Why Stage 3 (`Redis 7 Lua Shield + Outbox Worker`) Exists:**
   - Ask: *"If an AI agent gets stuck in a retry loop firing 20,000 duplicate retries/sec, Stage 2 won't double-charge — so what DOES break?"* (Answer: `PgBouncer` / PostgreSQL CPU saturates checking `payment_idempotency_keys` 20,000 times/sec!).
   - Show `REDIS_PAYMENT_SHIELD_LUA` in `stage3RedisLuaAndOutbox`: Redis absorbs duplicate idempotency hits & rate bursts in `<0.4ms` while PostgreSQL remains the **Fail-Closed (`503`)** ACID ledger of truth.
4. **Turn 4 — 45-Second Verbal Defense:**
   - Ask the learner to explain out loud why financial ledgers **never** use Redis alone as the source of truth (async replication can lose acknowledged writes during primary failover).

---

## 2. Engineering Team Production Scaling Playbook

| Traffic / Scale Tier | Recommended Architecture | Trigger to Upgrade to Next Stage |
| :--- | :--- | :--- |
| **`< 500 TPS`** (Seed / Series A) | **Stage 2 Only** (`Node/Go` + `PgBouncer` transaction pool + single Primary `PostgreSQL 16` with standby replica) | Hot-account row lock wait (`ClientRead` / `tuple` lock in `pg_stat_activity`) `> 15ms` at P95, or retry traffic `> 30%` of DB CPU. |
| **`500 – 10,000 TPS`** | **Stage 3** (Add `Redis 7` Lua Idempotency/Rate Shield + `FOR UPDATE SKIP LOCKED` Outbox Batch Settlement) | Single PostgreSQL primary disk `WAL fsync` / write CPU crosses **`70%` sustained**. |
| **`10,000 – 100,000+ TPS`** (Stage 4 Enterprise) | **Hash-Sharded PostgreSQL** (`Citus` / app-routed shards by `tenant_id` or `borrower_id`) + `Redis Cluster` (`{tenant_id}` hash tags) + Sub-Account / TigerBeetle Hot-Wallet Sharding | Single hot merchant wallet exceeds `~2,500` serial `FOR UPDATE` commits/sec (split 1 hot merchant wallet into `N` striped sub-ledgers `merchant_01..16`). |

### Live PostgreSQL Diagnostic Queries for On-Call Engineers
```sql
-- 1. Check active row-lock contention on hot wallets
SELECT pid, wait_event_type, wait_event, state, query
FROM pg_stat_activity
WHERE datname = 'sd_labs' AND wait_event IS NOT NULL;

-- 2. Verify FORCE ROW LEVEL SECURITY is active on wallets
SELECT relname, relrowsecurity, relforcerowsecurity
FROM pg_class WHERE relname = 'wallets';
```

### Team PR Review Checklist (Payments & Ledgers)
- [ ] Money is stored strictly in integer minor units (`BIGINT` cents), never `FLOAT`/`NUMERIC` floats.
- [ ] Every mutating payment endpoint mandates `Idempotency-Key` + `SHA-256` request body fingerprint validation.
- [ ] Every transaction through `PgBouncer` sets `SET LOCAL` (`set_config(..., true)`), never session-level `SET`.
- [ ] Downstream webhooks / L2 chain settlements write to an `outbox` table inside the ledger `COMMIT`, never via dual-writes.
