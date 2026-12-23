import crypto from "node:crypto";

// Real Redis 7 Atomic Multi-Seat Pre-Hold Lua Script (Stage 3):
// All-or-nothing check across sorted seat keys so 99% of duplicate fan clicks on sold/held front-row seats
// reject in <0.4ms in Redis before ever opening a PostgreSQL transaction!
const REDIS_MULTI_SEAT_HOLD_LUA = `
for i = 1, #KEYS do
  if redis.call('EXISTS', KEYS[i]) == 1 then
    return 0
  end
end
local ttlMs = tonumber(ARGV[1])
local holder = ARGV[2]
for i = 1, #KEYS do
  redis.call('SET', KEYS[i], holder, 'PX', ttlMs)
end
return 1
`;

export function createTicketmasterLab(infra) {
  let seatMapSingleflight = null;

  const stats = {
    stage1PostgresDeadlocks40P01: 0,
    stage1BookingsWritten: 0,
    stage2HoldsCreated: 0,
    stage2NowaitFastRejects55P03: 0,
    stage2AlreadyTakenRejects: 0,
    stage2ConfirmedBookings: 0,
    stage2ExpiredHoldsSwept: 0,
    stage3RedisShieldFastRejects: 0,
    stage3SeatMapCacheHits: 0,
  };

  /**
   * STAGE 1 — Simple 3-Component Baseline (User -> Server -> Real PostgreSQL)
   * Demonstrates TWO real PostgreSQL failure modes:
   *  1) Single-seat rush (`SELECT status` without `FOR UPDATE` -> `UPDATE`): 15 fans double-book the EXACT SAME seat!
   *  2) Multi-seat unsorted locks (`[A02, A01]` vs `[A01, A02]`): Real PostgreSQL throws `SQLSTATE 40P01: deadlock detected`!
   */
  async function stage1UnsortedSqlDeadlock({ buyerId, seatIds = ["A01"] }) {
    const client = await infra.appPool.connect();
    try {
      await client.query("BEGIN");

      if (seatIds.length === 1) {
        const seatId = seatIds[0];
        const { rows } = await client.query(`SELECT status FROM seats WHERE seat_id = $1`, [seatId]);
        if (rows.length === 0 || rows[0].status !== "AVAILABLE") {
          await client.query("ROLLBACK");
          return { status: 409, body: { booked: false, reason: "SEAT_TAKEN" } };
        }
        await client.query("SELECT pg_sleep(0.015)");
        await client.query(`UPDATE seats SET status = 'BOOKED', booked_by = $1 WHERE seat_id = $2`, [buyerId, seatId]);
        await client.query(
          `INSERT INTO seat_bookings (seat_id, buyer_id, stage) VALUES ($1, $2, 'stage1')`,
          [seatId, buyerId]
        );
        await client.query("COMMIT");
        stats.stage1BookingsWritten += 1;
        return { status: 200, body: { booked: true, stage: "stage1-naive-sql", seatIds } };
      }

      // Multi-seat unsorted locking: locks seatIds[0], pauses 35ms, then locks seatIds[1] -> triggers REAL Postgres 40P01!
      for (let i = 0; i < seatIds.length; i += 1) {
        const { rows } = await client.query(
          `SELECT status FROM seats WHERE seat_id = $1 FOR UPDATE`,
          [seatIds[i]]
        );
        if (rows.length === 0 || rows[0].status !== "AVAILABLE") {
          await client.query("ROLLBACK");
          return { status: 409, body: { booked: false, reason: "SEAT_TAKEN" } };
        }
        if (i === 0) {
          await client.query("SELECT pg_sleep(0.035)");
        }
      }

      for (const s of seatIds) {
        await client.query(`UPDATE seats SET status = 'BOOKED', booked_by = $1 WHERE seat_id = $2`, [buyerId, s]);
        await client.query(`INSERT INTO seat_bookings (seat_id, buyer_id, stage) VALUES ($1, $2, 'stage1')`, [s, buyerId]);
      }
      await client.query("COMMIT");
      stats.stage1BookingsWritten += 1;
      return { status: 200, body: { booked: true, stage: "stage1-naive-sql", seatIds } };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err.code === "40P01") {
        // REAL PostgreSQL deadlock detector (`SQLSTATE 40P01`) killed the circular transaction!
        stats.stage1PostgresDeadlocks40P01 += 1;
        return {
          status: 409,
          body: { booked: false, stage: "stage1-naive-sql", sqlState: "40P01", error: "POSTGRES_DEADLOCK_DETECTED" },
        };
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * STAGE 2 — Hardened Inside Real PostgreSQL (`ORDER BY seat_id ASC FOR UPDATE NOWAIT` + 5m Hold TTL + `SKIP LOCKED` Sweeper)
   *  - Ascending lock ordering makes `40P01` circular deadlocks mathematically impossible.
   *  - `NOWAIT` triggers real `SQLSTATE 55P03` (`lock_not_available`) in <1ms instead of queueing 10,000 DB connections.
   *  - Short `<3ms` hold commit keeps DB locks out of the user's 5-minute credit-card entry flow.
   */
  async function stage2SortedForUpdateNowaitSql({ buyerId, seatIds = ["A01"], holdMs = 300_000 }) {
    const sortedSeats = [...new Set(seatIds)].sort();
    const client = await infra.appPool.connect();

    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT seat_id, status
         FROM seats
         WHERE seat_id = ANY($1::text[])
         ORDER BY seat_id ASC
         FOR UPDATE NOWAIT`,
        [sortedSeats]
      );

      if (rows.length !== sortedSeats.length || rows.some((r) => r.status !== "AVAILABLE")) {
        await client.query("ROLLBACK");
        stats.stage2AlreadyTakenRejects += 1;
        return { status: 409, body: { held: false, stage: "stage2-sorted-nowait-sql", error: "SEAT_ALREADY_HELD_OR_BOOKED" } };
      }

      const holdToken = `hold_${crypto.randomUUID()}`;
      await client.query(
        `UPDATE seats
         SET status = 'HELD',
             held_by = $1,
             hold_token = $2,
             held_until = now() + ($3 || ' milliseconds')::interval
         WHERE seat_id = ANY($4::text[])`,
        [buyerId, holdToken, String(holdMs), sortedSeats]
      );
      await client.query("COMMIT");

      stats.stage2HoldsCreated += 1;
      return {
        status: 201,
        body: { held: true, stage: "stage2-sorted-nowait-sql", holdToken, seatIds: sortedSeats },
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err.code === "55P03") {
        // REAL PostgreSQL `FOR UPDATE NOWAIT` fast-fail (`SQLSTATE 55P03`)!
        stats.stage2NowaitFastRejects55P03 += 1;
        return {
          status: 409,
          body: { held: false, stage: "stage2-sorted-nowait-sql", sqlState: "55P03", error: "POSTGRES_LOCK_NOT_AVAILABLE_NOWAIT" },
        };
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function confirmHoldSql({ buyerId, holdToken }) {
    const client = await infra.appPool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT seat_id, status, held_until
         FROM seats
         WHERE hold_token = $1 AND held_by = $2
         ORDER BY seat_id ASC
         FOR UPDATE`,
        [holdToken, buyerId]
      );
      if (rows.length === 0) {
        await client.query("ROLLBACK");
        return { status: 404, body: { confirmed: false, error: "HOLD_EXPIRED_OR_INVALID" } };
      }
      if (rows.every((r) => r.status === "BOOKED")) {
        await client.query("ROLLBACK");
        return { status: 200, body: { confirmed: true, idempotentReplay: true, seatIds: rows.map((r) => r.seat_id) } };
      }
      if (rows.some((r) => r.status !== "HELD" || new Date(r.held_until).getTime() < Date.now())) {
        await client.query("ROLLBACK");
        return { status: 410, body: { confirmed: false, error: "HOLD_TTL_EXPIRED" } };
      }

      const seatIds = rows.map((r) => r.seat_id);
      await client.query(
        `UPDATE seats SET status = 'BOOKED', booked_by = $1, held_until = NULL WHERE hold_token = $2`,
        [buyerId, holdToken]
      );
      for (const s of seatIds) {
        await client.query(`INSERT INTO seat_bookings (seat_id, buyer_id, stage) VALUES ($1, $2, 'stage2')`, [s, buyerId]);
      }
      await client.query("COMMIT");
      await infra.redis.del("ticket:seatmap").catch(() => {});
      stats.stage2ConfirmedBookings += 1;
      return { status: 200, body: { confirmed: true, seatIds } };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Background Expiry Sweeper (`FOR UPDATE SKIP LOCKED`) — releases abandoned holds back to AVAILABLE + frees Redis keys.
   */
  async function sweepExpiredHoldsSql() {
    const client = await infra.appPool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT seat_id
         FROM seats
         WHERE status = 'HELD' AND held_until <= now()
         FOR UPDATE SKIP LOCKED`
      );
      if (rows.length > 0) {
        const ids = rows.map((r) => r.seat_id);
        await client.query(
          `UPDATE seats
           SET status = 'AVAILABLE', held_by = NULL, hold_token = NULL, held_until = NULL
           WHERE seat_id = ANY($1::text[])`,
          [ids]
        );
        await infra.redis.del(...ids.map((id) => `ticket:hold:${id}`), "ticket:seatmap").catch(() => {});
      }
      await client.query("COMMIT");
      stats.stage2ExpiredHoldsSwept += rows.length;
      return { releasedCount: rows.length };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * STAGE 3 — Scale With Real Redis 7 Seat-Map Cache (Singleflight) + Multi-Seat Lua Pre-Hold Gate
   * Shields PostgreSQL from 50,000 fans refreshing the stadium map & clicking already-held front-row seats!
   */
  async function getSeatMapCached() {
    const cached = await infra.redis.get("ticket:seatmap");
    if (cached) {
      stats.stage3SeatMapCacheHits += 1;
      return JSON.parse(cached);
    }
    if (seatMapSingleflight) return seatMapSingleflight;
    seatMapSingleflight = (async () => {
      try {
        const { rows } = await infra.appPool.query(`SELECT seat_id, status FROM seats ORDER BY seat_id ASC`);
        await infra.redis.set("ticket:seatmap", JSON.stringify(rows), "PX", 1200);
        return rows;
      } finally {
        seatMapSingleflight = null;
      }
    })();
    return seatMapSingleflight;
  }

  async function stage3RedisShieldAndPostgresHold({ buyerId, seatIds = ["A01"], holdMs = 300_000 }) {
    const sortedSeats = [...new Set(seatIds)].sort();
    const redisKeys = sortedSeats.map((s) => `ticket:hold:${s}`);

    const wonPreLock = await infra.redis.eval(
      REDIS_MULTI_SEAT_HOLD_LUA,
      redisKeys.length,
      ...redisKeys,
      String(holdMs),
      buyerId
    );

    if (Number(wonPreLock) === 0) {
      stats.stage3RedisShieldFastRejects += 1;
      return {
        status: 409,
        body: { held: false, stage: "stage3-redis-lua-shield", error: "REDIS_PRELOCK_SEAT_ALREADY_HELD" },
      };
    }

    const pgResult = await stage2SortedForUpdateNowaitSql({ buyerId, seatIds: sortedSeats, holdMs });
    if (pgResult.status !== 201) {
      await infra.redis.del(...redisKeys).catch(() => {});
      return pgResult;
    }
    await infra.redis.del("ticket:seatmap").catch(() => {});
    return {
      status: 201,
      body: { ...pgResult.body, stage: "stage3-redis-lua-plus-postgres-nowait" },
    };
  }

  async function getSnapshot() {
    const seatsRes = await infra.adminPool.query(`SELECT seat_id, status, held_by, booked_by FROM seats ORDER BY seat_id ASC`);
    const dupStage1 = await infra.adminPool.query(
      `SELECT seat_id, COUNT(*)::int AS cnt
       FROM seat_bookings
       WHERE stage = 'stage1'
       GROUP BY seat_id
       HAVING COUNT(*) > 1`
    );
    const dupStage2 = await infra.adminPool.query(
      `SELECT seat_id, COUNT(*)::int AS cnt
       FROM seat_bookings
       WHERE stage = 'stage2'
       GROUP BY seat_id
       HAVING COUNT(*) > 1`
    );
    return {
      seats: seatsRes.rows,
      stage1DoubleBookedSeats: dupStage1.rows,
      stage2DoubleBookedSeats: dupStage2.rows,
      stats: { ...stats },
    };
  }

  return {
    stats,
    stage1UnsortedSqlDeadlock,
    stage2SortedForUpdateNowaitSql,
    confirmHoldSql,
    sweepExpiredHoldsSql,
    getSeatMapCached,
    stage3RedisShieldAndPostgresHold,
    getSnapshot,
  };
}
