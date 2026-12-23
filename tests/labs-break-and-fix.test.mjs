import test from "node:test";
import assert from "node:assert/strict";
import { createX402CreditRailLab } from "../src/labs/lab01-x402-credit-rail.mjs";
import { createUrlShortenerLab } from "../src/labs/lab02-url-shortener-stampede.mjs";
import { createNotificationPipelineLab } from "../src/labs/lab03-notification-pipeline.mjs";
import { createTicketmasterLab } from "../src/labs/lab04-ticketmaster-seat-booking.mjs";
import { createEcommerceFlashSaleLab } from "../src/labs/lab05-ecommerce-flash-sale-saga.mjs";
import { createRealtimeChatFanoutLab } from "../src/labs/lab06-whatsapp-realtime-chat-fanout.mjs";
import { createRateLimiterGatewayLab } from "../src/labs/lab07-distributed-rate-limiter-gateway.mjs";

test("Lab 01 (Payment & x402 Credit Ledger): v0 Naive overspends under 100 parallel calls, while v1 enforces 0.00% overspend + SHA-256 audit chain", async () => {
  const lab = createX402CreditRailLab();
  lab.seedBorrower({
    tenantId: "tenant_alpha",
    borrowerId: "borrower_race",
    limitCents: 10_000,
    maxPerTxCents: 5_000,
    maxRequestsPerSec: 5_000,
  });

  const v0Results = await Promise.all(
    Array.from({ length: 100 }, () =>
      lab.authorizeNaiveV0({ borrowerId: "borrower_race", amountCents: 2_500 })
    )
  );
  assert.ok(v0Results.filter((r) => r.status === 200).length > 4);

  const v1Results = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      lab.authorizeHardenedV1({
        tenantId: "tenant_alpha",
        agentId: "agent_loop_01",
        borrowerId: "borrower_race",
        merchant: "0xMerchantDataApi",
        amountCents: 2_500,
        idempotencyKey: `parallel_tx_${i}`,
      })
    )
  );

  assert.equal(v1Results.filter((r) => r.status === 200).length, 4);
  assert.equal(v1Results.filter((r) => r.status === 402).length, 96);

  const snap = lab.getSnapshot({ tenantId: "tenant_alpha", borrowerId: "borrower_race" });
  assert.equal(snap.hardenedAvailableCents, 0);
  assert.equal(snap.hardenedTotalSpentCents, 10_000);
  assert.equal(snap.auditChain.valid, true);
  assert.equal(snap.auditChain.checkedRows, 100);
});

test("Lab 01: End-to-end x402 HTTP 402 challenge -> Ed25519 voucher -> anti-replay -> batched Base USDC settlement + Fail-Closed 503", async () => {
  const lab = createX402CreditRailLab();
  const challenge = lab.handleMerchantRequest({ requiredCents: 2_500 });
  assert.equal(challenge.status, 402);

  const retries = await Promise.all(
    Array.from({ length: 5 }, () =>
      lab.authorizeHardenedV1({
        tenantId: "tenant_alpha",
        borrowerId: "borrower_01",
        merchant: challenge.body.merchant,
        amountCents: challenge.body.amountCents,
        nonce: challenge.body.nonce,
        idempotencyKey: "idem_agent_step_01",
      })
    )
  );
  assert.equal(lab.getSnapshot().hardenedTotalSpentCents, 2_500);

  const paid = lab.handleMerchantRequest({ paymentHeader: JSON.stringify(retries[0].body.voucher), requiredCents: 2_500 });
  assert.equal(paid.status, 200);
  const replay = lab.handleMerchantRequest({ paymentHeader: JSON.stringify(retries[0].body.voucher), requiredCents: 2_500 });
  assert.equal(replay.status, 409);

  const batch = lab.settleCapturedVouchersBatch();
  assert.equal(batch.settledCount, 1);

  lab.setStoreDegraded(true);
  const degraded = await lab.authorizeHardenedV1({
    tenantId: "tenant_alpha",
    borrowerId: "borrower_01",
    amountCents: 1_000,
    idempotencyKey: "degraded_1",
  });
  assert.equal(degraded.status, 503);
});

test("Lab 01: Multi-borrower concurrent authorizations & policy denials within the same tenant serialize SHA-256 audit hash chain with zero forks", async () => {
  const lab = createX402CreditRailLab();
  for (const b of ["borrower_m1", "borrower_m2", "borrower_m3"]) {
    lab.seedBorrower({
      tenantId: "tenant_alpha",
      borrowerId: b,
      limitCents: 20_000,
      maxPerTxCents: 5_000,
      maxRequestsPerSec: 5_000,
    });
  }

  await Promise.all(
    Array.from({ length: 45 }, (_, i) =>
      lab.authorizeHardenedV1({
        tenantId: "tenant_alpha",
        borrowerId: `borrower_m${(i % 3) + 1}`,
        merchant: "0xMerchantDataApi",
        // Every 5th request exceeds maxPerTxCents (5_000) to exercise concurrent policy-denial + approved debit audit writes together
        amountCents: i % 5 === 0 ? 9_000 : 1_000,
        idempotencyKey: `multi_b_tx_${i}`,
      })
    )
  );

  const chain = lab.verifyAuditChain("tenant_alpha");
  assert.equal(chain.valid, true, `Expected linear tenant audit chain, got failure at index ${chain.brokenAtIndex}`);
  assert.equal(chain.checkedRows, 45);
});

test("Lab 02 (URL Shortener): v0 exhausts 20-conn DB pool on 150 misses, while v1 Singleflight collapses 150 misses into 1 DB query", async () => {
  const v0Lab = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 12 });
  const v0Responses = await Promise.all(Array.from({ length: 150 }, () => v0Lab.resolveNaiveV0("hot")));
  assert.equal(v0Responses.filter((r) => r.status === 503).length, 130);

  const v1Lab = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 12 });
  const v1Responses = await Promise.all(Array.from({ length: 150 }, () => v1Lab.resolveHardenedV1("hot")));
  assert.ok(v1Responses.every((r) => r.status === 302));
  assert.equal(v1Lab.stats.totalDbQueries, 1);
});

test("Lab 03 (Notification Engine): v0 suffers duplicate spam & outage loss, while v1 deduplicates, prioritizes high-priority OTP, replays transient DLQ, and quarantines malformed poison", async () => {
  const lab = createNotificationPipelineLab({ maxAttempts: 3, providerLatencyMs: 1 });

  // v0 Naive: duplicate retry spams user twice, and provider outage loses message forever
  await lab.sendNaiveV0({ messageKey: "welcome_1", recipient: "dev@example.com", template: "welcome" });
  await lab.sendNaiveV0({ messageKey: "welcome_1", recipient: "dev@example.com", template: "welcome" });
  lab.setProviderFailing(true);
  const lostV0 = await lab.sendNaiveV0({ messageKey: "otp_lost", recipient: "dev@example.com", template: "otp" });
  lab.setProviderFailing(false);
  assert.equal(lostV0.status, 502);
  assert.equal(lab.stats.v0DuplicateSpamCount, 1);
  assert.equal(lab.stats.v0LostOnOutageCount, 1);

  // v1 Hardened: dedup + priority queue (high OTP jumps ahead of normal) + transient vs malformed DLQ
  const first = lab.enqueueHardenedV1({ idempotencyKey: "ntf_01", recipient: "dev@example.com", template: "marketing_blast", priority: "normal" });
  const dup = lab.enqueueHardenedV1({ idempotencyKey: "ntf_01", recipient: "dev@example.com", template: "marketing_blast", priority: "normal" });
  const otp = lab.enqueueHardenedV1({ idempotencyKey: "ntf_otp", recipient: "dev@example.com", template: "2fa_otp", priority: "high" });
  assert.equal(first.body.deduplicated, false);
  assert.equal(dup.body.deduplicated, true);
  assert.equal(otp.status, 202);

  lab.enqueueHardenedV1({ idempotencyKey: "ntf_transient", recipient: "ops@example.com", template: "alert", simulateTransientOutage: true });
  lab.enqueueHardenedV1({ idempotencyKey: "ntf_malformed", recipient: "bad@payload", template: "broken_schema", simulateMalformedPoison: true });

  const firstDrain = lab.drainQueueWorker();
  assert.equal(firstDrain.dlqDepth, 2);
  assert.equal(lab.getSnapshot().recentDeliveries[0].template, "2fa_otp", "High-priority 2FA OTP must drain ahead of normal queue items");

  // Replay DLQ after transient outage heals: transient job succeeds, malformed poison stays quarantined in DLQ!
  lab.replayDlq();
  const afterReplay = lab.drainQueueWorker();
  assert.equal(afterReplay.deliveredCount, 3);
  assert.equal(afterReplay.dlqDepth, 1, "Malformed poison payload must remain quarantined in DLQ");
});

test("Lab 04 (Ticketmaster Seat Booking): v0 suffers circular A-B/B-A deadlocks & double-booking, while v1 sorted NOWAIT holds + sweeper enforce 0 deadlocks & 0 double-bookings", async () => {
  const lab = createTicketmasterLab({ totalSeats: 6, holdTtlMs: 50 });

  // Opposite seat lock order [A02, A01] vs [A01, A02] triggers v0 deadlock + parallel rush on A03 double-sells
  await Promise.all([
    lab.bookSeatsNaiveV0({ buyerId: "b1", seatIds: ["A02", "A01"] }),
    lab.bookSeatsNaiveV0({ buyerId: "b2", seatIds: ["A01", "A02"] }),
    ...Array.from({ length: 15 }, (_, i) => lab.bookSeatsNaiveV0({ buyerId: `rush_${i}`, seatIds: ["A03"] })),
  ]);
  const snap0 = lab.getSnapshot();
  assert.ok(snap0.stats.v0DeadlocksDetected >= 1, "Expected unsorted multi-seat locks to deadlock in v0");
  assert.ok(snap0.v0DoubleBookedSeats >= 1, "Expected Seat A03 to be double-booked in v0");

  // v1 sorts seat IDs ascending -> zero deadlocks, deterministic winner, clean hold expiration sweep
  const h1 = lab.holdSeatsHardenedV1({ buyerId: "b1", seatIds: ["A02", "A01"], now: 1000 });
  const h2 = lab.holdSeatsHardenedV1({ buyerId: "b2", seatIds: ["A01", "A02"], now: 1000 });
  assert.equal(h1.status, 201);
  assert.equal(h2.status, 409);

  const confirmed = lab.confirmHoldHardenedV1({ buyerId: "b1", holdToken: h1.body.holdToken, now: 1010 });
  assert.equal(confirmed.status, 200);

  // Abandoned hold expires and gets released back to AVAILABLE by sweeper
  const abandoned = lab.holdSeatsHardenedV1({ buyerId: "ghost", seatIds: ["A04"], now: 1000 });
  assert.equal(abandoned.status, 201);
  const swept = lab.sweepExpiredHolds({ now: 2000 });
  assert.equal(swept.released, 1);

  const rebookAfterSweep = lab.holdSeatsHardenedV1({ buyerId: "real_fan", seatIds: ["A04"], now: 2010 });
  assert.equal(rebookAfterSweep.status, 201);
});

test("Lab 05 (E-Commerce Flash-Sale Saga): v0 oversells negative & leaks stock on payment failure, while v1 Compensating Saga restores stock cleanly", async () => {
  const lab = createEcommerceFlashSaleLab({ initialStock: 5 });

  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      lab.checkoutNaiveV0({ userId: `u_${i}`, qty: 1, simulatePaymentFailure: i < 3 })
    )
  );
  const snap0 = lab.getSnapshot();
  assert.ok(snap0.v0Stock < 0, "Expected v0 flash sale to oversell into negative inventory");
  assert.equal(snap0.stats.v0LeakedStockOnPaymentFail, 3);

  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      lab.checkoutHardenedV1({
        userId: `u_${i}`,
        qty: 1,
        idempotencyKey: `saga_ord_${i}`,
        simulatePaymentFailure: i < 3,
      })
    )
  );
  // After the 3 declined cards trigger Compensating Saga rollback, 3 units are back in available stock for the next buyers!
  const midSnap = lab.getSnapshot();
  assert.equal(midSnap.v1AvailableStock, 3, "Saga must restore all 3 declined units back to available stock");
  assert.equal(midSnap.v1SoldStock, 2);

  await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      lab.checkoutHardenedV1({
        userId: `wave2_${i}`,
        qty: 1,
        idempotencyKey: `saga_wave2_${i}`,
        simulatePaymentFailure: false,
      })
    )
  );
  const snap1 = lab.getSnapshot();
  assert.equal(snap1.v1SoldStock, 5, "All 5 real units must sell to valid paying buyers after Saga restores declined reservations");
  assert.equal(snap1.v1AvailableStock, 0);
  assert.equal(snap1.v1ReservedStock, 0);
  assert.equal(snap1.stats.v1SagaCompensationsOnPaymentFail, 3);
  assert.equal(snap1.v1OutboxEvents, 5);

  // Pod crash mid-payment recovery drill: sweepExpiredReservations heals abandoned reservation TTLs
  const crashLab = createEcommerceFlashSaleLab({ initialStock: 2, reservationTtlMs: 25 });
  const crashed = await crashLab.checkoutHardenedV1({
    userId: "crash_buyer",
    qty: 2,
    idempotencyKey: "crash_ord_1",
    simulatePodCrashMidPayment: true,
  });
  assert.equal(crashed.status, 500);
  assert.equal(crashLab.getSnapshot().v1AvailableStock, 0);
  assert.equal(crashLab.getSnapshot().v1ReservedStock, 2);

  const swept = await crashLab.sweepExpiredReservations({ now: Date.now() + 100 });
  assert.equal(swept.recoveredUnits, 2);
  assert.equal(crashLab.getSnapshot().v1AvailableStock, 2);
  assert.equal(crashLab.getSnapshot().v1ReservedStock, 0);
});

test("Lab 06 (WhatsApp / Uber Multi-Pod Real-Time Chat): v0 drops cross-pod messages, while v1 Pub/Sub fans out across pods & syncs offline cursors", () => {
  const lab = createRealtimeChatFanoutLab();
  lab.connectUser({ userId: "alice", podId: "pod-a", roomId: "trip_1" });
  lab.connectUser({ userId: "bob", podId: "pod-b", roomId: "trip_1" });

  lab.sendNaiveV0({ senderPod: "pod-a", roomId: "trip_1", senderId: "alice", text: "Hello across pods" });
  assert.equal(lab.getUserInboxes("bob").v0Inbox.length, 0, "v0 local pod broadcast fails to reach Pod-B");

  lab.publishHardenedV1({ idempotencyKey: "chat_1", roomId: "trip_1", senderId: "alice", text: "Hello across pods" });
  lab.publishHardenedV1({ idempotencyKey: "chat_2", roomId: "trip_1", senderId: "alice", text: "Second update" });
  assert.equal(lab.getUserInboxes("bob").v1Inbox.length, 2, "v1 Pub/Sub backplane delivers to Pod-B");

  const offlineCatchup = lab.syncMissedMessagesV1({ roomId: "trip_1", afterSeq: 1 });
  assert.equal(offlineCatchup.body.missed.length, 1);
  assert.equal(offlineCatchup.body.missed[0].seq, 2);
});

test("Lab 07 (Distributed API Gateway Rate Limiter): v0 allows 2x boundary burst & starves healthy neighbors, while v1 enforces sliding-window + tenant bulkhead", () => {
  const lab = createRateLimiterGatewayLab({ limitPerWindow: 10, windowMs: 1_000, globalCapacity: 20 });

  let v0BurstAllowed = 0;
  let v1BurstAllowed = 0;
  for (const ts of [990, 1010]) {
    for (let i = 0; i < 10; i += 1) {
      if (lab.checkNaiveFixedWindowV0({ tenantId: "attacker", now: ts }).status === 200) v0BurstAllowed += 1;
      if (lab.checkHardenedSlidingWindowV1({ tenantId: "attacker", now: ts }).status === 200) v1BurstAllowed += 1;
    }
  }
  assert.equal(v0BurstAllowed, 20, "Fixed-window counter allows 2x limit across 20ms boundary");
  assert.equal(v1BurstAllowed, 10, "Sliding-window enforces exact 10 req/1000ms ceiling");

  // Healthy neighbor sends 5 requests at t=1015ms while attacker flooded window
  let v0Healthy = 0;
  let v1Healthy = 0;
  for (let i = 0; i < 5; i += 1) {
    if (lab.checkNaiveFixedWindowV0({ tenantId: "healthy_tenant", now: 1015, isHealthyNeighbor: true }).status === 200) v0Healthy += 1;
    if (lab.checkHardenedSlidingWindowV1({ tenantId: "healthy_tenant", now: 1015 }).status === 200) v1Healthy += 1;
  }
  assert.ok(v0Healthy < 5, "Expected v0 global pool to starve healthy neighbor");
  assert.equal(v1Healthy, 5, "Expected v1 per-tenant bulkhead to keep healthy neighbor 100% unaffected");
});
