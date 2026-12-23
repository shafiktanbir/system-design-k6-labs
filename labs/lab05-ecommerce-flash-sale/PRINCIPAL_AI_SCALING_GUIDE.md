# Principal Engineer AI & Team Scaling Guide — Lab 05: E-Commerce Flash-Sale Checkout, Compensating Saga & Outbox

## 1. Instructions for AI Coding Agents (Teaching a Junior Engineer From Zero)

Guide the learner through [`lab.mjs`](./lab.mjs) in **4 Socratic Turns**:

1. **Turn 1 — Break Stage 1 (`Negative Inventory + Ghost Leaked Stock`):**
   - Run `npm run coach -- 5`. Point to `stage1NaiveSqlOversell`:
     - `SELECT available_qty` -> `UPDATE available_qty = available_qty - 1` without `WHERE available_qty >= $1` drives real PostgreSQL stock to `-15`!
     - Worse: when 3 buyers' credit cards decline *after* stock is decremented, those 3 units stay missing forever (`"ghost out-of-stock"`).
   - Ask: *"Why can't we just put `Stripe.charge()` inside the PostgreSQL `BEGIN ... COMMIT` inventory transaction?"* (Answer: Stripe takes `300–1,500ms`; holding the hot SKU's row lock for `1s` limits throughput to **1 order per second** and risks charging a card right before the DB rolls back!).
2. **Turn 2 — Build the 3-Step PostgreSQL Compensating Saga + Transactional Outbox (`Stage 2`):**
   - Walk through `stage2PostgresCompensatingSagaOutbox` & `sweepExpiredReservationsSql`:
     1. **Step 1 (Short `<2ms` Tx):** Atomic `UPDATE products_inventory SET available_qty = available_qty - $1, reserved_qty = reserved_qty + $1 WHERE sku = $2 AND available_qty >= $1` + `inventory_reservations` row with `expires_at` TTL. `COMMIT` immediately!
     2. **Step 2 (Outside DB Lock):** Call payment provider. On decline, run **Compensating SQL Saga** (`reserved_qty -> available_qty`). If the pod crashes mid-Stripe-call (`simulatePodCrashMidPayment`), `sweepExpiredReservationsSql()` (`FOR UPDATE SKIP LOCKED`) recovers leaked stock automatically — and Step 3 guards `WHERE status = 'RESERVED'` so a late zombie pod cannot double-sell!
     3. **Step 3 (Atomic Commit + Outbox):** Finalize `ecommerce_orders` + `ecommerce_outbox` (`ORDER_PAID`) in **one** commit so warehouse/email events never vanish!
3. **Turn 3 — Absorb a 100,000-Shopper Sneaker/GPU Drop (`Stage 3` Redis Catalog Cache + Atomic Lua Stock Gate):**
   - Show `getCatalogCached` (keeps `95%` read browsing off Checkout Postgres) + `REDIS_FLASH_SALE_GATE_LUA`: `99,995` excess buyers reject in `<0.4ms` in Redis (`0` Postgres connections touched!), while declined cards `INCRBY` Redis stock back so wave-2 buyers succeed cleanly!
4. **Turn 4 — 45-Second Verbal Defense:**
   - Have the learner explain the difference between **2PC (Two-Phase Commit)** and an **Orchestrated Compensating Saga + Transactional Outbox**.

---

## 2. Engineering Team Production Scaling Playbook

| Traffic / Scale Tier | Recommended Architecture | Trigger to Upgrade to Next Stage |
| :--- | :--- | :--- |
| **Everyday Store (`< 1,000 checkouts/sec`)** | **Stage 2** (`PgBouncer` + PostgreSQL Conditional Reserve + Compensating Saga + Outbox + Redis Catalog Cache) | Single hot SKU flash drop (`> 2,000` concurrent buyers contending for `< 500` items). |
| **Flash Sale (`1,000 – 100,000 RPS` on 1 SKU)** | **Stage 3** (Add `Redis 7` Atomic Lua Stock Gate `DECRBY` in front of PostgreSQL Saga + `INCRBY` compensation + Outbox relay) | Global multi-warehouse inventory (`US-East`, `EU-West`, `APAC`) exceeding 1 primary DB. |
| **Global Marketplace (`100k+ RPS` — Amazon Prime Day)** | **Inventory Sharding / Stock Striping** (split 10,000 units of 1 hot SKU across `16` regional inventory buckets `sku#0..15`) + **CDC Debezium Outbox -> Kafka** | Eliminates single-shard Redis/Postgres hot-key ceiling across continents. |

### Team PR Review Checklist (Checkout & Sagas)
- [ ] External HTTP calls (Stripe, Adyen, Twilio) are **never** invoked while holding an open PostgreSQL transaction/row lock.
- [ ] Every reservation has an `expires_at` column swept by an idempotent `FOR UPDATE SKIP LOCKED` worker.
- [ ] Finalization verifies `WHERE status = 'RESERVED'` (fencing token / state check) before marking `CONFIRMED` and refunds late payments if swept.
- [ ] Order state change and `outbox` event row are written in the **same** local database transaction.
