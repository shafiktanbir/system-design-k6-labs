/**
 * Lab 05 — E-Commerce Flash-Sale Checkout & Compensating Saga Rollback
 *
 * Compares:
 *  - v0 Naive:
 *      1. Reads stock -> charges card -> decrements stock -> oversells into NEGATIVE inventory under flash-sale burst!
 *      2. If downstream payment gateway fails AFTER stock was decremented, stock stays leaked forever ("ghost out-of-stock").
 *  - v1 Hardened:
 *      1. Separates read-heavy Product Catalog cache (eventual consistency OK) from strict Checkout Inventory.
 *      2. Step 1 (Reserve): Atomic conditional stock reservation (`WHERE available_qty >= qty`) + `reserved_until` TTL.
 *      3. Step 2 (Charge): Calls payment gateway; if payment FAILS, runs Compensating Saga Action releasing reserved stock immediately!
 *         (Plus `sweepExpiredReservations`: if a Kubernetes pod crashes mid-Stripe-call, expired reservations self-heal automatically!)
 *      4. Step 3 (Finalize + Transactional Outbox): Marks order PAID and emits outbox event for async warehouse/email workers.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createEcommerceFlashSaleLab({ initialStock = 5, reservationTtlMs = 30_000 } = {}) {
  const catalogCache = new Map([
    ["sku_gpu_box", { sku: "sku_gpu_box", title: "AI Workstation GPU Unit", priceCents: 49_900 }],
  ]);

  const state = {
    v0Stock: initialStock,
    v0Orders: [],
    v1AvailableStock: initialStock,
    v1ReservedStock: 0,
    v1SoldStock: 0,
    v1ActiveReservations: new Map(), // idempotencyKey -> { qty, expiresAt }
    v1Orders: new Map(), // idempotencyKey -> order
    v1Outbox: [],
    skuLock: Promise.resolve(),
    stats: {
      catalogCacheReads: 0,
      v0OversoldUnits: 0,
      v0LeakedStockOnPaymentFail: 0,
      v1PaidOrders: 0,
      v1SoldOutRejects: 0,
      v1SagaCompensationsOnPaymentFail: 0,
      v1PodCrashExpiredReservationsSwept: 0,
      v1IdempotentReplays: 0,
    },
  };

  async function withSkuLock(fn) {
    const prev = state.skuLock;
    let release;
    state.skuLock = prev.then(() => new Promise((res) => (release = res)));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function getCatalogFast(sku = "sku_gpu_box") {
    state.stats.catalogCacheReads += 1;
    const item = catalogCache.get(sku);
    if (!item) return { status: 404, body: { error: "SKU_NOT_FOUND" } };
    return {
      status: 200,
      body: { ...item, approxInStock: state.v1AvailableStock > 0 },
    };
  }

  // v0 Naive Checkout: TOCTOU oversell + leaked stock when payment fails
  async function checkoutNaiveV0({ userId, qty = 1, simulatePaymentFailure = false }) {
    if (state.v0Stock < qty) {
      return { status: 409, body: { ordered: false, reason: "OUT_OF_STOCK", v0Stock: state.v0Stock } };
    }
    await sleep(2); // async payment/network hop before stock decrement
    state.v0Stock -= qty; // Bug 1: goes negative under parallel requests!

    if (simulatePaymentFailure) {
      // Bug 2: forgot compensating rollback -> stock permanently lost!
      state.stats.v0LeakedStockOnPaymentFail += qty;
      return { status: 402, body: { ordered: false, error: "PAYMENT_DECLINED_STOCK_LEAKED" } };
    }

    if (state.v0Stock < 0) {
      state.stats.v0OversoldUnits = Math.abs(state.v0Stock);
    }
    state.v0Orders.push({ userId, qty });
    return { status: 200, body: { ordered: true, mode: "v0-naive", remainingStock: state.v0Stock } };
  }

  // v1 Hardened Checkout: Atomic Reserve -> Payment -> Compensating Saga Rollback or Outbox Commit
  async function checkoutHardenedV1({
    userId,
    sku = "sku_gpu_box",
    qty = 1,
    idempotencyKey,
    simulatePaymentFailure = false,
    simulatePodCrashMidPayment = false,
  }) {
    if (!idempotencyKey) {
      return { status: 400, body: { error: "MISSING_IDEMPOTENCY_KEY" } };
    }
    const existing = state.v1Orders.get(idempotencyKey);
    if (existing) {
      state.stats.v1IdempotentReplays += 1;
      return { status: existing.httpStatus, body: { ...existing.body, idempotentReplay: true } };
    }

    // Step 1: Atomic inventory reservation (`UPDATE inventory SET available = available - qty WHERE available >= qty`)
    const reserved = await withSkuLock(async () => {
      if (state.v1Orders.has(idempotencyKey)) {
        return { replay: state.v1Orders.get(idempotencyKey) };
      }
      if (state.v1AvailableStock < qty) {
        state.stats.v1SoldOutRejects += 1;
        return { soldOut: true };
      }
      state.v1AvailableStock -= qty;
      state.v1ReservedStock += qty;
      state.v1ActiveReservations.set(idempotencyKey, { qty, expiresAt: Date.now() + reservationTtlMs });
      return { soldOut: false };
    });

    if (reserved.replay) {
      state.stats.v1IdempotentReplays += 1;
      return { status: reserved.replay.httpStatus, body: { ...reserved.replay.body, idempotentReplay: true } };
    }

    if (reserved.soldOut) {
      const resp = { httpStatus: 409, body: { ordered: false, error: "SOLD_OUT" } };
      state.v1Orders.set(idempotencyKey, resp);
      return { status: resp.httpStatus, body: resp.body };
    }

    // Step 2: External payment call OUTSIDE the inventory row lock!
    if (simulatePodCrashMidPayment) {
      return {
        status: 500,
        body: { ordered: false, error: "POD_CRASHED_MID_PAYMENT_AWAITING_RESERVATION_TTL_SWEEP" },
      };
    }
    await sleep(1);
    if (simulatePaymentFailure) {
      // Step 2b: COMPENSATING SAGA TRANSACTION — return reserved stock cleanly!
      await withSkuLock(async () => {
        if (state.v1ActiveReservations.delete(idempotencyKey)) {
          state.v1ReservedStock -= qty;
          state.v1AvailableStock += qty;
          state.stats.v1SagaCompensationsOnPaymentFail += 1;
        }
      });
      const failResp = {
        httpStatus: 402,
        body: { ordered: false, error: "PAYMENT_DECLINED_STOCK_RESTORED_BY_SAGA" },
      };
      state.v1Orders.set(idempotencyKey, failResp);
      return { status: failResp.httpStatus, body: failResp.body };
    }

    // Step 3: Confirm order + append Transactional Outbox event (guarding against late zombie pod after TTL sweep)
    let orderId = null;
    const finalized = await withSkuLock(async () => {
      if (!state.v1ActiveReservations.delete(idempotencyKey)) {
        return false;
      }
      orderId = `ord_${state.stats.v1PaidOrders + 1}`;
      state.v1ReservedStock -= qty;
      state.v1SoldStock += qty;
      state.stats.v1PaidOrders += 1;
      state.v1Outbox.push({ event: "ORDER_PAID", orderId, userId, sku, qty });
      return true;
    });

    if (!finalized) {
      const expiredResp = {
        httpStatus: 409,
        body: { ordered: false, error: "RESERVATION_EXPIRED_PAYMENT_REFUNDED" },
      };
      state.v1Orders.set(idempotencyKey, expiredResp);
      return { status: expiredResp.httpStatus, body: expiredResp.body };
    }

    const okResp = {
      httpStatus: 201,
      body: {
        ordered: true,
        mode: "v1-hardened",
        orderId,
        availableStock: state.v1AvailableStock,
        soldStock: state.v1SoldStock,
      },
    };
    state.v1Orders.set(idempotencyKey, okResp);
    return { status: okResp.httpStatus, body: okResp.body };
  }

  function getSnapshot() {
    return {
      initialStock,
      v0Stock: state.v0Stock,
      v0OrdersCount: state.v0Orders.length,
      v1AvailableStock: state.v1AvailableStock,
      v1ReservedStock: state.v1ReservedStock,
      v1SoldStock: state.v1SoldStock,
      v1OutboxEvents: state.v1Outbox.length,
      stats: { ...state.stats },
    };
  }

  // Recovers leaked stock if an API pod crashed mid-payment before running the in-process Saga compensation
  async function sweepExpiredReservations({ now = Date.now() } = {}) {
    let recoveredUnits = 0;
    await withSkuLock(async () => {
      for (const [key, res] of state.v1ActiveReservations.entries()) {
        if (res.expiresAt <= now) {
          state.v1ActiveReservations.delete(key);
          state.v1ReservedStock -= res.qty;
          state.v1AvailableStock += res.qty;
          recoveredUnits += res.qty;
          state.stats.v1PodCrashExpiredReservationsSwept += res.qty;
        }
      }
    });
    return { recoveredUnits };
  }

  return {
    state,
    getCatalogFast,
    checkoutNaiveV0,
    checkoutHardenedV1,
    sweepExpiredReservations,
    getSnapshot,
  };
}
