/**
 * Lab 04 — Ticketmaster High-Concurrency Seat Booking (Deadlock Prevention & Hold Expiry)
 *
 * Compares:
 *  - v0 Naive:
 *      1. Checks seat availability -> async delay -> marks SOLD (double-books front-row seats under parallel buyers!).
 *      2. Locks multiple seats in caller-supplied order ([Seat-2, Seat-1] vs [Seat-1, Seat-2]) -> classic A-B / B-A DEADLOCK!
 *  - v1 Hardened:
 *      1. Deterministic ascending lock order (ORDER BY seat_id ASC) -> mathematically eliminates circular deadlocks.
 *      2. Fast NOWAIT atomic 5-minute HOLD (status='HELD', heldUntil=now+ttl) so slow credit-card typing never holds DB locks.
 *      3. Idempotent payment confirmation (HELD -> CONFIRMED) verified by holdToken.
 *      4. Background SKIP LOCKED expiry sweeper releasing abandoned holds back to AVAILABLE.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createTicketmasterLab({ totalSeats = 12, holdTtlMs = 5_000 } = {}) {
  const v0Seats = new Map();
  const v1Seats = new Map();
  const seatLocks = new Map(); // seatId -> boolean (simulates row-level FOR UPDATE NOWAIT)

  for (let i = 1; i <= totalSeats; i += 1) {
    const seatId = `A${String(i).padStart(2, "0")}`;
    v0Seats.set(seatId, { seatId, status: "AVAILABLE", owners: [] });
    v1Seats.set(seatId, { seatId, status: "AVAILABLE", heldBy: null, holdToken: null, heldUntil: 0, confirmedBy: null });
  }

  const stats = {
    v0BookingsSucceeded: 0,
    v0DoubleBookedSeats: 0,
    v0DeadlocksDetected: 0,
    v1HoldsCreated: 0,
    v1LockContentionFastRejects: 0,
    v1ConfirmedOrders: 0,
    v1ExpiredHoldsReleased: 0,
  };

  /**
   * v0 Naive Multi-Seat Booking:
   *  - Locks seats in arbitrary user order (causes circular A->B / B->A deadlock!)
   *  - Non-atomic availability check causes double-sold seats.
   */
  const v0HeldLocks = new Map();
  async function bookSeatsNaiveV0({ buyerId, seatIds }) {
    // 1. Check availability without atomic lock (classic SELECT status == 'AVAILABLE')
    for (const id of seatIds) {
      const seat = v0Seats.get(id);
      if (!seat || seat.status === "SOLD") {
        return { status: 409, body: { booked: false, reason: "SEAT_ALREADY_SOLD" } };
      }
    }

    // Single-seat naive path: no row lock between SELECT and UPDATE -> parallel buyers double-book!
    if (seatIds.length === 1) {
      await sleep(3);
      const seat = v0Seats.get(seatIds[0]);
      seat.status = "SOLD";
      seat.owners.push(buyerId);
      stats.v0BookingsSucceeded += 1;
      stats.v0DoubleBookedSeats = Array.from(v0Seats.values()).filter((s) => s.owners.length > 1).length;
      return { status: 200, body: { booked: true, mode: "v0-naive", seatIds } };
    }

    // 2. Multi-seat naive path: acquires locks in UNSORTED caller order -> circular A->B / B->A deadlock!
    const acquired = [];
    try {
      for (const id of seatIds) {
        if (v0HeldLocks.has(id) && v0HeldLocks.get(id) !== buyerId) {
          stats.v0DeadlocksDetected += 1;
          return { status: 500, body: { booked: false, error: "DEADLOCK_DETECTED_UNSORTED_SEAT_LOCKS" } };
        }
        v0HeldLocks.set(id, buyerId);
        acquired.push(id);
        await sleep(3); // gap allowing opposite-order transaction to grab second lock
      }

      for (const id of seatIds) {
        const seat = v0Seats.get(id);
        seat.status = "SOLD";
        seat.owners.push(buyerId);
      }
      stats.v0BookingsSucceeded += 1;
      stats.v0DoubleBookedSeats = Array.from(v0Seats.values()).filter((s) => s.owners.length > 1).length;
      return { status: 200, body: { booked: true, mode: "v0-naive", seatIds } };
    } finally {
      for (const id of acquired) {
        if (v0HeldLocks.get(id) === buyerId) v0HeldLocks.delete(id);
      }
    }
  }

  /**
   * v1 Hardened Seat Hold:
   *  - Sorts seatIds lexicographically (ORDER BY seat_id ASC) -> 0 deadlocks!
   *  - FOR UPDATE NOWAIT fast fail -> 0 connection-pool thread pileups!
   *  - Short time-bounded HOLD -> user pays outside DB lock!
   *
   * Note (Simulation vs. Multi-Connection PostgreSQL):
   *  In single-threaded Node.js, a synchronous function never interleaves mid-block, whereas in real PostgreSQL
   *  50 concurrent client connections execute `SELECT ... FROM seats WHERE seat_id = ANY($1) ORDER BY seat_id ASC FOR UPDATE NOWAIT`
   *  in parallel OS threads/processes — raising SQLSTATE `55P03 (lock_not_available)` immediately on contention while
   *  the background expiry worker uses `FOR UPDATE SKIP LOCKED` to skip active row locks without blocking.
   */
  function holdSeatsHardenedV1({ buyerId, seatIds, now = Date.now() }) {
    if (!Array.isArray(seatIds) || seatIds.length === 0) {
      return { status: 400, body: { error: "EMPTY_SEAT_SELECTION" } };
    }
    const sortedIds = [...new Set(seatIds)].sort(); // ORDER BY seat_id ASC

    // NOWAIT lock acquisition check in strictly ascending order
    const acquired = [];
    for (const id of sortedIds) {
      if (seatLocks.get(id)) {
        for (const held of acquired) seatLocks.delete(held);
        stats.v1LockContentionFastRejects += 1;
        return { status: 409, body: { held: false, error: "NOWAIT_LOCK_CONTENTION_RETRY" } };
      }
      seatLocks.set(id, true);
      acquired.push(id);
    }

    try {
      for (const id of sortedIds) {
        const seat = v1Seats.get(id);
        if (!seat) return { status: 404, body: { held: false, error: `UNKNOWN_SEAT_${id}` } };
        const isExpiredHold = seat.status === "HELD" && seat.heldUntil <= now;
        if (seat.status !== "AVAILABLE" && !isExpiredHold) {
          stats.v1LockContentionFastRejects += 1;
          return { status: 409, body: { held: false, error: `SEAT_UNAVAILABLE_${id}` } };
        }
      }

      const holdToken = `hold_${buyerId}_${now}_${Math.random().toString(36).slice(2, 8)}`;
      const heldUntil = now + holdTtlMs;
      for (const id of sortedIds) {
        const seat = v1Seats.get(id);
        seat.status = "HELD";
        seat.heldBy = buyerId;
        seat.holdToken = holdToken;
        seat.heldUntil = heldUntil;
      }
      stats.v1HoldsCreated += 1;
      return {
        status: 201,
        body: { held: true, mode: "v1-hardened", seatIds: sortedIds, holdToken, heldUntil },
      };
    } finally {
      for (const id of acquired) seatLocks.delete(id);
    }
  }

  function confirmHoldHardenedV1({ buyerId, holdToken, now = Date.now() }) {
    const matching = Array.from(v1Seats.values()).filter((s) => s.holdToken === holdToken);
    if (matching.length === 0) {
      return { status: 404, body: { confirmed: false, error: "HOLD_TOKEN_NOT_FOUND_OR_EXPIRED" } };
    }
    // Idempotent replay if already confirmed
    if (matching.every((s) => s.status === "CONFIRMED" && s.confirmedBy === buyerId)) {
      return { status: 200, body: { confirmed: true, idempotentReplay: true, seatIds: matching.map((s) => s.seatId) } };
    }
    if (matching.some((s) => s.heldBy !== buyerId || s.heldUntil <= now)) {
      return { status: 410, body: { confirmed: false, error: "HOLD_EXPIRED" } };
    }
    for (const seat of matching) {
      seat.status = "CONFIRMED";
      seat.confirmedBy = buyerId;
    }
    stats.v1ConfirmedOrders += 1;
    return { status: 200, body: { confirmed: true, seatIds: matching.map((s) => s.seatId) } };
  }

  // Simulates background `FOR UPDATE SKIP LOCKED` hold expiration worker
  function sweepExpiredHolds({ now = Date.now() } = {}) {
    let released = 0;
    for (const seat of v1Seats.values()) {
      if (seatLocks.get(seat.seatId)) continue; // SKIP LOCKED
      if (seat.status === "HELD" && seat.heldUntil <= now) {
        seat.status = "AVAILABLE";
        seat.heldBy = null;
        seat.holdToken = null;
        seat.heldUntil = 0;
        released += 1;
      }
    }
    stats.v1ExpiredHoldsReleased += released;
    return { released };
  }

  function getSnapshot() {
    return {
      v0DoubleBookedSeats: Array.from(v0Seats.values()).filter((s) => s.owners.length > 1).length,
      v1SeatsSummary: Array.from(v1Seats.values()).map((s) => ({
        seatId: s.seatId,
        status: s.status,
        confirmedBy: s.confirmedBy,
      })),
      stats: { ...stats },
    };
  }

  return {
    stats,
    bookSeatsNaiveV0,
    holdSeatsHardenedV1,
    confirmHoldHardenedV1,
    sweepExpiredHolds,
    getSnapshot,
  };
}
