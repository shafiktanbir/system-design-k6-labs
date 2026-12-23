import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { getInfra } from "../src/infra/db-and-redis.mjs";
import { createPaymentLedgerLab, verifyX402Voucher } from "../labs/lab01-payment-ledger/lab.mjs";
import { createUrlShortenerLab } from "../labs/lab02-url-shortener/lab.mjs";
import { createNotificationLab } from "../labs/lab03-notification-engine/lab.mjs";
import { createTicketmasterLab } from "../labs/lab04-ticketmaster-booking/lab.mjs";
import { createEcommerceFlashSaleLab } from "../labs/lab05-ecommerce-flash-sale/lab.mjs";
import { createRealtimeChatLab } from "../labs/lab06-realtime-chat-fanout/lab.mjs";
import { createRateLimiterGatewayLab } from "../labs/lab07-api-gateway-rate-limiter/lab.mjs";

let infra;

before(async () => {
  infra = await getInfra();
});

after(async () => {
  if (infra) await infra.closeAll();
});

test("Lab 01 (Payment & x402 Credit Ledger): Stage 1 double-spends real PostgreSQL negative, while Stage 2/3 enforce 0% overspend, FORCE RLS, immutable audit permissions, and Redis Lua retry shield", async () => {
  const lab = createPaymentLedgerLab(infra);

  // Stage 1: Real Postgres READ COMMITTED check-then-UPDATE double-spends negative
  await infra.resetAllLabsData({ walletLimitCents: 10_000 });
  const s1 = await Promise.all(
    Array.from({ length: 20 }, () => lab.stage1NaiveSql({ tenantId: "tenant_alpha", borrowerId: "borrower_01", amountCents: 2_500 }))
  );
  assert.ok(s1.filter((r) => r.status === 200).length > 4, "Expected Stage 1 naive SQL to double-spend");
  assert.ok((await lab.getSnapshot()).balanceCents < 0, "Expected Stage 1 real PostgreSQL balance to go negative");

  // Stage 2: Hardened SQL + PgBouncer SET LOCAL FORCE RLS + SHA-256 chain
  await infra.resetAllLabsData({ walletLimitCents: 10_000 });
  const s2 = await Promise.all(
    Array.from({ length: 25 }, (_, i) =>
      lab.stage2HardenedSql({
        tenantId: "tenant_alpha",
        borrowerId: "borrower_01",
        amountCents: 2_500,
        idempotencyKey: `s2_tx_${i}`,
      })
    )
  );
  assert.equal(s2.filter((r) => r.status === 200).length, 4);
  assert.equal(s2.filter((r) => r.status === 402).length, 21);

  const approvedWithVoucher = s2.find((r) => r.status === 200);
  assert.equal(verifyX402Voucher(approvedWithVoucher.body.voucher), true);

  // Verify PostgreSQL FORCE ROW LEVEL SECURITY blocks cross-tenant access to tenant_beta's wallet!
  const crossTenantAttempt = await lab.stage2HardenedSql({
    tenantId: "tenant_alpha",
    borrowerId: "borrower_secret",
    amountCents: 1_000,
    idempotencyKey: "cross_tenant_rls_test",
  });
  assert.equal(crossTenantAttempt.status, 403);

  // Verify PostgreSQL REVOKE UPDATE, DELETE on audit_ledger enforces append-only immutability (SQLSTATE 42501)!
  await assert.rejects(
    () => infra.appPool.query(`DELETE FROM audit_ledger`),
    (err) => err.code === "42501",
    "Expected PostgreSQL permission denied (42501) when app role attempts to delete audit_ledger rows"
  );

  // Stage 3: Redis Lua retry shield + Outbox batch settlement
  await infra.resetAllLabsData({ walletLimitCents: 10_000 });
  await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      lab.stage3RedisLuaAndOutbox({ tenantId: "tenant_alpha", borrowerId: "borrower_01", amountCents: 2_500, idempotencyKey: `s3_${i}` })
    )
  );
  const retries = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      lab.stage3RedisLuaAndOutbox({ tenantId: "tenant_alpha", borrowerId: "borrower_01", amountCents: 2_500, idempotencyKey: `s3_${i}` })
    )
  );
  assert.ok(retries.every((r) => r.body.idempotentReplay === true));
  assert.equal(lab.metrics.stage3RedisIdemCacheHits, 8);

  const batch = await lab.settlePendingOutboxBatchSql();
  assert.equal(batch.settledCount, 4);
  const snap3 = await lab.getSnapshot();
  assert.equal(snap3.balanceCents, 0);
  assert.equal(snap3.auditChain.valid, true);
});

test("Lab 01: Multi-borrower concurrent authorizations & policy denials within the same tenant serialize PostgreSQL SHA-256 audit hash chain with zero forks", async () => {
  const lab = createPaymentLedgerLab(infra);
  await infra.resetAllLabsData({ walletLimitCents: 20_000, walletMaxPerTxCents: 5_000 });

  await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      lab.stage2HardenedSql({
        tenantId: "tenant_alpha",
        borrowerId: i % 2 === 0 ? "borrower_01" : "borrower_02",
        amountCents: i % 5 === 0 ? 9_000 : 1_000, // exercises concurrent policy denials + approved debits
        idempotencyKey: `mb_sql_${i}`,
      })
    )
  );

  const chain = await lab.verifyAuditChainSql("tenant_alpha");
  assert.equal(chain.valid, true);
  assert.equal(chain.checkedRows, 30);
});

test("Lab 02 (URL Shortener): Stage 1 exhausts 8-conn PostgreSQL pool (503), Stage 2 removes hot-row lock, and Stage 3 Redis Singleflight collapses 60 misses into 1 SQL SELECT", async () => {
  const lab = createUrlShortenerLab(infra);
  await infra.resetAllLabsData();

  const s1 = await Promise.all(Array.from({ length: 45 }, () => lab.stage1NaiveSql("hot")));
  assert.ok(s1.filter((r) => r.status === 503).length > 0, "Expected Stage 1 constrained pg.Pool to throw 503 timeouts");

  const s2 = await Promise.all(Array.from({ length: 45 }, () => lab.stage2IndexedAppendClicksSql("hot")));
  assert.ok(s2.every((r) => r.status === 302));

  await infra.resetAllLabsData();
  const s3 = await Promise.all(Array.from({ length: 60 }, () => lab.stage3RedisJitterSingleflight("hot")));
  assert.ok(s3.every((r) => r.status === 302));
  assert.equal(lab.stats.stage3DbQueries, 1, "Singleflight must collapse 60 cold Redis misses into 1 PostgreSQL SELECT");

  const flushed = await lab.flushRedisClickBufferToPostgres();
  assert.equal(flushed.flushed, 60);
});

test("Lab 03 (Notification Engine): Stage 1 loses 500s, Stage 2 PostgreSQL FOR UPDATE SKIP LOCKED prioritizes 2FA OTP & isolates poison in DLQ, and Stage 3 drains Redis priority queues", async () => {
  const lab = createNotificationLab(infra);
  await infra.resetAllLabsData();

  const lost = await lab.stage1SyncSqlWebhook({ recipient: "dev@example.com", template: "otp", simulateProviderOutage: true });
  assert.equal(lost.status, 502);

  await infra.resetAllLabsData();
  const n1 = await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "ntf_1", priority: "normal", template: "marketing" });
  const dup = await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "ntf_1", priority: "normal", template: "marketing" });
  await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "ntf_otp", priority: "high", template: "2fa_otp" });
  await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "ntf_tr", template: "alert", simulateTransientOutage: true });
  await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "ntf_bad", template: "corrupt", simulateMalformedPoison: true });

  assert.equal(n1.body.deduplicated, false);
  assert.equal(dup.body.deduplicated, true);

  const firstDrain = await lab.drainPostgresQueueWorkerSql();
  assert.equal(firstDrain.deliveredOrder[0], "2fa_otp", "High-priority OTP must drain ahead of normal items via SKIP LOCKED");

  await lab.replayDlqSql();
  await lab.drainPostgresQueueWorkerSql();
  const snap = await lab.getSnapshot();
  assert.equal(snap.countsByStatus.DELIVERED, 3);
  assert.equal(snap.countsByStatus.DLQ, 1, "Malformed poison row must remain quarantined in PostgreSQL DLQ");

  await lab.stage3RedisPriorityIngestAndDrain({ idempotencyKey: "r_low", priority: "normal", template: "newsletter" });
  await lab.stage3RedisPriorityIngestAndDrain({ idempotencyKey: "r_high", priority: "high", template: "login_otp" });
  const s3 = await lab.flushStage3RedisQueuesToPostgres();
  assert.deepEqual(s3.deliveredOrder, ["login_otp", "newsletter"]);
});

test("Lab 04 (Ticketmaster Seat Booking): Stage 1 triggers REAL PostgreSQL 40P01 deadlock & double-booking, while Stage 2/3 enforce 0 deadlocks, 0 double-bookings, and Redis Lua pre-hold shield", async () => {
  const lab = createTicketmasterLab(infra);
  await infra.resetAllLabsData({ totalSeats: 6 });

  await Promise.all([
    lab.stage1UnsortedSqlDeadlock({ buyerId: "b1", seatIds: ["A02", "A01"] }),
    lab.stage1UnsortedSqlDeadlock({ buyerId: "b2", seatIds: ["A01", "A02"] }),
    ...Array.from({ length: 12 }, (_, i) => lab.stage1UnsortedSqlDeadlock({ buyerId: `rush_${i}`, seatIds: ["A03"] })),
  ]);
  const snap1 = await lab.getSnapshot();
  assert.ok(lab.stats.stage1PostgresDeadlocks40P01 >= 1, "Expected REAL PostgreSQL SQLSTATE 40P01 deadlock in Stage 1");
  assert.ok(snap1.stage1DoubleBookedSeats.length >= 1, "Expected Seat A03 double-booking in Stage 1");

  await infra.resetAllLabsData({ totalSeats: 6 });
  const [h1, h2] = await Promise.all([
    lab.stage2SortedForUpdateNowaitSql({ buyerId: "b1", seatIds: ["A02", "A01"] }),
    lab.stage2SortedForUpdateNowaitSql({ buyerId: "b2", seatIds: ["A01", "A02"] }),
  ]);
  assert.equal([h1.status, h2.status].sort().join(","), "201,409");

  const winner = h1.status === 201 ? { b: "b1", t: h1.body.holdToken } : { b: "b2", t: h2.body.holdToken };
  const conf = await lab.confirmHoldSql({ buyerId: winner.b, holdToken: winner.t });
  assert.equal(conf.status, 200);

  // Abandoned hold TTL sweep via FOR UPDATE SKIP LOCKED
  await lab.stage2SortedForUpdateNowaitSql({ buyerId: "ghost", seatIds: ["A04"], holdMs: 1 });
  await new Promise((r) => setTimeout(r, 12));
  const swept = await lab.sweepExpiredHoldsSql();
  assert.equal(swept.releasedCount, 1);

  // Stage 3 Redis Lua shield blocks 19/20 duplicate clicks before PostgreSQL
  const s3 = await Promise.all(
    Array.from({ length: 20 }, (_, i) => lab.stage3RedisShieldAndPostgresHold({ buyerId: `fan3_${i}`, seatIds: ["A05"] }))
  );
  assert.equal(s3.filter((r) => r.status === 201).length, 1);
  assert.equal(lab.stats.stage3RedisShieldFastRejects, 19);
});

test("Lab 05 (E-Commerce Flash-Sale Saga): Stage 1 drives PostgreSQL inventory negative, Stage 2 Compensating Saga + pod-crash TTL sweeper restore stock, and Stage 3 Redis Lua gate shields Postgres", async () => {
  const lab = createEcommerceFlashSaleLab(infra);
  await infra.resetAllLabsData({ flashSaleStock: 5 });

  await Promise.all(
    Array.from({ length: 16 }, (_, i) => lab.stage1NaiveSqlOversell({ userId: `u_${i}`, simulatePaymentFailure: i < 3 }))
  );
  assert.ok((await lab.getSnapshot()).availableQty < 0, "Expected Stage 1 PostgreSQL stock to drop negative");

  // Stage 2 Compensating Saga + mid-payment pod crash TTL recovery
  await infra.resetAllLabsData({ flashSaleStock: 5 });
  await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      lab.stage2PostgresCompensatingSagaOutbox({
        userId: `u_${i}`,
        idempotencyKey: `s2_ord_${i}`,
        simulatePaymentFailure: i < 2,
      })
    )
  );
  // 3 valid cards paid, 2 cards declined -> Compensating Saga restored 2 units back to available_qty!
  assert.equal((await lab.getSnapshot()).availableQty, 2);
  assert.equal(lab.stats.stage2SagaCompensations, 2);

  // Simulate pod crash mid-payment on the remaining 2 units -> sweepExpiredReservationsSql recovers both!
  const crashed = await lab.stage2PostgresCompensatingSagaOutbox({
    userId: "crash_u",
    qty: 2,
    idempotencyKey: "crash_saga_1",
    simulatePodCrashMidPayment: true,
    reservationTtlMs: 1,
  });
  assert.equal(crashed.status, 500);
  await new Promise((r) => setTimeout(r, 12));
  const swept = await lab.sweepExpiredReservationsSql();
  assert.equal(swept.recoveredUnits, 2);

  // Wave 2 buys the remaining 2 units -> exact 5/5 sold + 5 Outbox events!
  await Promise.all(
    Array.from({ length: 4 }, (_, i) =>
      lab.stage2PostgresCompensatingSagaOutbox({ userId: `w2_${i}`, idempotencyKey: `s2_w2_${i}` })
    )
  );
  const snap2 = await lab.getSnapshot();
  assert.equal(snap2.soldQty, 5);
  assert.equal(snap2.availableQty, 0);
  assert.equal(snap2.outboxEventsCount, 5);

  // Stage 3 Redis Lua Flash Gate
  await infra.resetAllLabsData({ flashSaleStock: 5 });
  const s3 = await Promise.all(
    Array.from({ length: 25 }, (_, i) => lab.stage3RedisLuaFlashGateCheckout({ userId: `r3_${i}`, idempotencyKey: `r3_k_${i}` }))
  );
  assert.equal(s3.filter((r) => r.status === 201).length, 5);
  assert.equal(lab.stats.stage3RedisGateFastSoldOutRejects, 20);
});

test("Lab 06 (Multi-Pod Real-Time Chat): Stage 1 drops cross-pod messages, Stage 2 fans out via real PostgreSQL LISTEN/NOTIFY, and Stage 3 fans out via real Redis PSUBSCRIBE + SQL afterSeq sync", async () => {
  const lab = await createRealtimeChatLab(infra);
  await infra.resetAllLabsData();
  lab.connectUser({ userId: "alice", podId: "pod-a", roomId: "room_x" });
  lab.connectUser({ userId: "bob", podId: "pod-b", roomId: "room_x" });

  await lab.stage1SinglePodMemoryAndSql({ senderPod: "pod-a", roomId: "room_x", senderId: "alice", text: "s1" });
  await lab.stage2PostgresListenNotifySql({ senderPod: "pod-a", roomId: "room_x", senderId: "alice", idempotencyKey: "k_s2", text: "s2" });
  await lab.stage3RedisPubSubMultiPod({ senderPod: "pod-a", roomId: "room_x", senderId: "alice", idempotencyKey: "k_s3", text: "s3" });
  await new Promise((r) => setTimeout(r, 35));

  const bob = lab.getUserInbox("bob");
  assert.equal(bob.stage1Inbox.length, 0);
  assert.equal(bob.stage2Inbox.length, 1);
  assert.equal(bob.stage3Inbox.length, 1);

  const catchup = await lab.syncMissedMessagesSql({ roomId: "room_x", afterSeq: 1 });
  assert.equal(catchup.body.missed.length, 2);
});

test("Lab 07 (Distributed API Gateway Rate Limiter): Stage 1 SQL Fixed-Window allows 2x boundary burst & starves neighbor, while Stage 2 SQL & Stage 3 Redis Lua ZSET enforce exact sliding-window + bulkhead", async () => {
  const lab = createRateLimiterGatewayLab(infra);
  await infra.resetAllLabsData();

  let s1Atk = 0, s2Atk = 0, s3Atk = 0;
  for (const t of [990, 1010]) {
    for (let i = 0; i < 10; i += 1) {
      if ((await lab.stage1FixedWindowSql({ tenantId: "atk", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s1Atk += 1;
      if ((await lab.stage2SlidingWindowSql({ tenantId: "atk", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s2Atk += 1;
      if ((await lab.stage3RedisLuaSlidingWindowZset({ tenantId: "atk", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s3Atk += 1;
    }
  }
  assert.equal(s1Atk, 20);
  assert.equal(s2Atk, 10);
  assert.equal(s3Atk, 10);

  let s1Healthy = 0, s3Healthy = 0;
  for (let i = 0; i < 5; i += 1) {
    if ((await lab.stage1FixedWindowSql({ tenantId: "healthy", nowMs: 1015, limitPerWindow: 10, globalCapacity: 20, isHealthyNeighbor: true })).status === 200) s1Healthy += 1;
    if ((await lab.stage3RedisLuaSlidingWindowZset({ tenantId: "healthy", nowMs: 1015, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s3Healthy += 1;
  }
  assert.equal(s1Healthy, 0);
  assert.equal(s3Healthy, 5);
});
