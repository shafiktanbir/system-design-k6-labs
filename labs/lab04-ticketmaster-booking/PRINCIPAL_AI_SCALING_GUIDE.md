# Principal Engineer AI & Team Scaling Guide — Lab 04: Ticketmaster Seat Booking & Deadlock Elimination

## 1. Instructions for AI Coding Agents (Teaching a Junior Engineer From Zero)

Guide the learner through [`lab.mjs`](./lab.mjs) in **4 Socratic Turns**:

1. **Turn 1 — Trigger a REAL PostgreSQL `SQLSTATE 40P01` Deadlock (`Stage 1`):**
   - Run `npm run coach -- 4`. Point to `stage1UnsortedSqlDeadlock` in [`lab.mjs`](./lab.mjs):
     - Single seat: `SELECT status` (no `FOR UPDATE`) -> `UPDATE status = 'BOOKED'` -> 15 fans double-book Seat `A03`!
     - Multi-seat: Fan 1 locks `A02` then `A01`; Fan 2 locks `A01` then `A02`. **Real PostgreSQL 16 throws `ERROR 40P01: deadlock detected`!**
   - Ask: *"Why is holding a PostgreSQL transaction open while the user types their 16-digit credit card number even worse than a deadlock?"* (Answer: 20 slow typists hold all 20 DB connections for 5 minutes -> the entire site goes offline in 2 seconds!).
2. **Turn 2 — Master the 3-Part PostgreSQL Seat-Hold Pattern (`Stage 2`):**
   - Walk through `stage2SortedForUpdateNowaitSql`, `confirmHoldSql`, and `sweepExpiredHoldsSql`:
     1. **Sort Seat IDs Ascending (`ORDER BY seat_id ASC`):** Eliminates circular lock cycles (`A01` is always locked before `A02` — `0` deadlocks mathematically!).
     2. **`FOR UPDATE NOWAIT` (`SQLSTATE 55P03`):** If Seat `A03` is locked by Fan 1, Fans 2..10,000 fail fast (`409` in `<1ms`) instead of queuing behind the lock!
     3. **Time-Bounded `HELD` State (`held_until = now() + 5m`) + `FOR UPDATE SKIP LOCKED` Expiry Sweeper:** Commits in `<3ms` so users pay outside the DB transaction, and abandoned carts auto-heal!
3. **Turn 3 — Shield PostgreSQL During Taylor Swift Stadium Drops (`Stage 3` Redis Cache + Multi-Seat Lua Gate):**
   - Show `getSeatMapCached` (`1.2s` Redis cache + `Singleflight` absorbing `50,000` stadium-map refreshes/sec) + `REDIS_MULTI_SEAT_HOLD_LUA` (rejecting `99%` of repeat clicks on already-held front-row seats in `<0.4ms` in Redis before touching Postgres!).
4. **Turn 4 — 45-Second Verbal Defense:**
   - Ask the learner to explain `FOR UPDATE` vs `FOR UPDATE NOWAIT` vs `FOR UPDATE SKIP LOCKED` and when each is used in this exact system!

---

## 2. Engineering Team Production Scaling Playbook

| PostgreSQL Lock Clause | Exact Use Case in Ticketmaster | Behavior Under Contention |
| :--- | :--- | :--- |
| **`FOR UPDATE NOWAIT`** | Fan clicking specific seats `['A01', 'A02']` | Fails immediately with `55P03` (`409 Seat Taken`) — protects connection pool! |
| **`FOR UPDATE SKIP LOCKED`** | `"Best Available 2 Seats"` query OR Background Hold-Expiry Sweeper | Skips rows locked by other workers and grabs the next free row — zero blocking! |
| **`FOR UPDATE`** *(plain)* | Confirming a single buyer's already-owned `hold_token` | Waits briefly if concurrent retry from the same buyer is finalizing payment. |

### Production Scaling Ladder
- **Stage 2 (`< 5,000 booking attempts/sec`):** Pure PostgreSQL `ORDER BY seat_id ASC FOR UPDATE NOWAIT` + `SKIP LOCKED` sweeper.
- **Stage 3 (`5,000 – 100,000 attempts/sec`):** Add CDN/Redis `1s` Seat-Map Cache (`Singleflight`) + Redis Lua pre-hold gate.
- **Stage 4 (`1M+ Virtual Waiting Room` — Taylor Swift / World Cup Drop):** Add **Edge Virtual Waiting Room Queue** (Cloudflare Waiting Room / signed admission JWT admitting `5,000` fans/sec per event) + **Partition PostgreSQL by `event_id`** so Event A never shares a DB primary with Event B.
