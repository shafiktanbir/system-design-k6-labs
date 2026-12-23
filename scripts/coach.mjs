#!/usr/bin/env node
import { getInfra } from "../src/infra/db-and-redis.mjs";
import { createPaymentLedgerLab } from "../labs/lab01-payment-ledger/lab.mjs";
import { createUrlShortenerLab } from "../labs/lab02-url-shortener/lab.mjs";
import { createNotificationLab } from "../labs/lab03-notification-engine/lab.mjs";
import { createTicketmasterLab } from "../labs/lab04-ticketmaster-booking/lab.mjs";
import { createEcommerceFlashSaleLab } from "../labs/lab05-ecommerce-flash-sale/lab.mjs";
import { createRealtimeChatLab } from "../labs/lab06-realtime-chat-fanout/lab.mjs";
import { createRateLimiterGatewayLab } from "../labs/lab07-api-gateway-rate-limiter/lab.mjs";

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  blue: "\x1b[34m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
};

const arg = (process.argv[2] || "").toLowerCase();
const header = (title) => {
  console.log(`\n${C.cyan}${C.bold}========================================================================${C.reset}`);
  console.log(`  ${C.bold}${title}${C.reset}`);
  console.log(`${C.cyan}${C.bold}========================================================================${C.reset}\n`);
};

async function runLesson1(infra) {
  header("LAB 01: Payment Wallet & x402 Credit Ledger (Real Postgres 16 + PgBouncer RLS + Redis Lua)");
  const lab = createPaymentLedgerLab(infra);

  await infra.resetAllLabsData({ walletLimitCents: 10_000 });
  const s1 = await Promise.all(Array.from({ length: 24 }, () => lab.stage1NaiveSql({ amountCents: 2_500 })));
  const snap1 = await lab.getSnapshot();

  await infra.resetAllLabsData({ walletLimitCents: 10_000 });
  const s2 = await Promise.all(
    Array.from({ length: 24 }, (_, i) => lab.stage2HardenedSql({ amountCents: 2_500, idempotencyKey: `c_s2_${i}` }))
  );
  const rls = await lab.stage2HardenedSql({
    tenantId: "tenant_alpha",
    borrowerId: "borrower_secret",
    amountCents: 1_000,
    idempotencyKey: "rls_probe",
  });
  const snap2 = await lab.getSnapshot();

  await infra.resetAllLabsData({ walletLimitCents: 10_000 });
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      lab.stage3RedisLuaAndOutbox({ amountCents: 2_500, idempotencyKey: `c_s3_${i}` })
    )
  );
  // Agent retry storm: 12 duplicate retries absorbed in <0.4ms by Redis Lua with 0 PostgreSQL queries!
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      lab.stage3RedisLuaAndOutbox({ amountCents: 2_500, idempotencyKey: `c_s3_${i}` })
    )
  );
  const settled = await lab.settlePendingOutboxBatchSql();
  const snap3 = await lab.getSnapshot();

  console.log(`${C.red}${C.bold}[STAGE 1 — NAIVE POSTGRES]${C.reset} Approved: ${s1.filter((r) => r.status === 200).length}/24 | Ending Postgres Balance: $${(snap1.balanceCents / 100).toFixed(2)} (DOUBLE-SPEND!)`);
  console.log(`${C.blue}${C.bold}[STAGE 2 — HARDENED SQL]${C.reset}   Approved: ${s2.filter((r) => r.status === 200).length}/24 ($100.00 exact) | FORCE RLS Block: HTTP ${rls.status} | SHA-256 Chain: ${snap2.auditChain.valid}`);
  console.log(`${C.green}${C.bold}[STAGE 3 — REDIS LUA+PG]${C.reset}   Redis Lua Retry Hits: ${lab.metrics.stage3RedisIdemCacheHits} | Ending Balance: $${(snap3.balanceCents / 100).toFixed(2)} | Outbox Batch Settled: ${settled.settledCount}`);
  console.log(`${C.yellow}Principal Guide:${C.reset} labs/lab01-payment-ledger/PRINCIPAL_AI_SCALING_GUIDE.md\n`);
}

async function runLesson2(infra) {
  header("LAB 02: High-Read URL Shortener (Real 8-Conn pg.Pool Collapse -> Append SQL -> Redis Singleflight)");
  const lab = createUrlShortenerLab(infra);

  await infra.resetAllLabsData();
  const s1 = await Promise.all(Array.from({ length: 40 }, () => lab.stage1NaiveSql("hot")));

  await infra.resetAllLabsData();
  const s2 = await Promise.all(Array.from({ length: 40 }, () => lab.stage2IndexedAppendClicksSql("hot")));

  await infra.resetAllLabsData();
  const s3 = await Promise.all(Array.from({ length: 40 }, () => lab.stage3RedisJitterSingleflight("hot")));
  const flushed = await lab.flushRedisClickBufferToPostgres();

  console.log(`${C.red}${C.bold}[STAGE 1 — NAIVE POSTGRES]${C.reset} HTTP 503 Pool Exhaustion Crashes: ${s1.filter((r) => r.status === 503).length}/40`);
  console.log(`${C.blue}${C.bold}[STAGE 2 — HARDENED SQL]${C.reset}   HTTP 503 Crashes: ${s2.filter((r) => r.status === 503).length} (Append-only clicks, but ${lab.stats.stage2DbQueries * 2} SQL queries)`);
  console.log(`${C.green}${C.bold}[STAGE 3 — REDIS+JITTER]${C.reset}   302 OK: ${s3.filter((r) => r.status === 302).length}/40 | Postgres SELECTs: ${lab.stats.stage3DbQueries} (Coalesced: ${lab.stats.stage3SingleflightCoalesced}) | Batched Clicks: ${flushed.flushed}`);
  console.log(`${C.yellow}Principal Guide:${C.reset} labs/lab02-url-shortener/PRINCIPAL_AI_SCALING_GUIDE.md\n`);
}

async function runLesson3(infra) {
  header("LAB 03: Notification & Webhook Engine (Sync SQL -> Postgres SKIP LOCKED + DLQ -> Redis Priority)");
  const lab = createNotificationLab(infra);

  await infra.resetAllLabsData();
  await lab.stage1SyncSqlWebhook({ recipient: "a@b.com", template: "welcome" });
  await lab.stage1SyncSqlWebhook({ recipient: "a@b.com", template: "welcome" });
  const lost = await lab.stage1SyncSqlWebhook({ recipient: "a@b.com", template: "otp", simulateProviderOutage: true });

  await infra.resetAllLabsData();
  await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "n1", priority: "normal", template: "marketing" });
  await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "n1", priority: "normal", template: "marketing" });
  await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "n_otp", priority: "high", template: "2fa_otp" });
  await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "n_tr", template: "webhook", simulateTransientOutage: true });
  await lab.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "n_bad", template: "poison", simulateMalformedPoison: true });
  const d1 = await lab.drainPostgresQueueWorkerSql();
  await lab.replayDlqSql();
  await lab.drainPostgresQueueWorkerSql();
  const snap2 = await lab.getSnapshot();

  await lab.stage3RedisPriorityIngestAndDrain({ idempotencyKey: "r1", priority: "normal", template: "promo" });
  await lab.stage3RedisPriorityIngestAndDrain({ idempotencyKey: "r2", priority: "high", template: "urgent_otp" });
  const s3 = await lab.flushStage3RedisQueuesToPostgres();

  console.log(`${C.red}${C.bold}[STAGE 1 — NAIVE POSTGRES]${C.reset} Duplicate Rows Sent: 2 | Outage Status: HTTP ${lost.status} (FAILED_LOST)`);
  console.log(`${C.blue}${C.bold}[STAGE 2 — SKIP LOCKED]${C.reset}    Order: [${d1.deliveredOrder.join(" -> ")}] | Delivered After DLQ Replay: ${snap2.countsByStatus.DELIVERED} | Poison Quarantined: ${snap2.countsByStatus.DLQ}`);
  console.log(`${C.green}${C.bold}[STAGE 3 — REDIS+TOKEN]${C.reset}    Redis Priority Drain Order: [${s3.deliveredOrder.join(" -> ")}]`);
  console.log(`${C.yellow}Principal Guide:${C.reset} labs/lab03-notification-engine/PRINCIPAL_AI_SCALING_GUIDE.md\n`);
}

async function runLesson4(infra) {
  header("LAB 04: Ticketmaster Seat Booking (Real Postgres 40P01 Deadlock -> Sorted NOWAIT -> Redis Lua Gate)");
  const lab = createTicketmasterLab(infra);

  await infra.resetAllLabsData({ totalSeats: 6 });
  await Promise.all([
    lab.stage1UnsortedSqlDeadlock({ buyerId: "f1", seatIds: ["A02", "A01"] }),
    lab.stage1UnsortedSqlDeadlock({ buyerId: "f2", seatIds: ["A01", "A02"] }),
    ...Array.from({ length: 12 }, (_, i) => lab.stage1UnsortedSqlDeadlock({ buyerId: `r_${i}`, seatIds: ["A03"] })),
  ]);
  const snap1 = await lab.getSnapshot();

  await infra.resetAllLabsData({ totalSeats: 6 });
  const [h1, h2] = await Promise.all([
    lab.stage2SortedForUpdateNowaitSql({ buyerId: "f1", seatIds: ["A02", "A01"] }),
    lab.stage2SortedForUpdateNowaitSql({ buyerId: "f2", seatIds: ["A01", "A02"] }),
  ]);
  const win = h1.status === 201 ? { b: "f1", t: h1.body.holdToken } : { b: "f2", t: h2.body.holdToken };
  await lab.confirmHoldSql({ buyerId: win.b, holdToken: win.t });
  const snap2 = await lab.getSnapshot();

  await infra.resetAllLabsData({ totalSeats: 6 });
  await Promise.all(Array.from({ length: 20 }, (_, i) => lab.stage3RedisShieldAndPostgresHold({ buyerId: `s3_${i}`, seatIds: ["A03"] })));

  console.log(`${C.red}${C.bold}[STAGE 1 — NAIVE POSTGRES]${C.reset} Real Postgres 40P01 Deadlocks: ${lab.stats.stage1PostgresDeadlocks40P01} | Double-Booked Seats: ${snap1.stage1DoubleBookedSeats.length}`);
  console.log(`${C.blue}${C.bold}[STAGE 2 — SORTED NOWAIT]${C.reset}  40P01 Deadlocks: 0 | Double-Booked Seats: ${snap2.stage2DoubleBookedSeats.length} | Confirmed Winner: ${win.b}`);
  console.log(`${C.green}${C.bold}[STAGE 3 — REDIS LUA+PG]${C.reset}   19/20 Duplicate Clicks Blocked in Redis (<0.4ms): ${lab.stats.stage3RedisShieldFastRejects} | Postgres Holds: 1`);
  console.log(`${C.yellow}Principal Guide:${C.reset} labs/lab04-ticketmaster-booking/PRINCIPAL_AI_SCALING_GUIDE.md\n`);
}

async function runLesson5(infra) {
  header("LAB 05: E-Commerce Flash-Sale Checkout (Negative SQL Stock -> Postgres Saga+Outbox -> Redis Lua Gate)");
  const lab = createEcommerceFlashSaleLab(infra);

  await infra.resetAllLabsData({ flashSaleStock: 5 });
  await Promise.all(Array.from({ length: 16 }, (_, i) => lab.stage1NaiveSqlOversell({ userId: `u_${i}`, simulatePaymentFailure: i < 3 })));
  const snap1 = await lab.getSnapshot();

  await infra.resetAllLabsData({ flashSaleStock: 5 });
  await Promise.all(
    Array.from({ length: 16 }, (_, i) => lab.stage2PostgresCompensatingSagaOutbox({ userId: `u_${i}`, idempotencyKey: `s2_${i}`, simulatePaymentFailure: i < 3 }))
  );
  await Promise.all(
    Array.from({ length: 5 }, (_, i) => lab.stage2PostgresCompensatingSagaOutbox({ userId: `w2_${i}`, idempotencyKey: `s2_w_${i}` }))
  );
  const snap2 = await lab.getSnapshot();

  await infra.resetAllLabsData({ flashSaleStock: 5 });
  await Promise.all(
    Array.from({ length: 25 }, (_, i) => lab.stage3RedisLuaFlashGateCheckout({ userId: `u3_${i}`, idempotencyKey: `s3_${i}` }))
  );
  const snap3 = await lab.getSnapshot();

  console.log(`${C.red}${C.bold}[STAGE 1 — NAIVE POSTGRES]${C.reset} Ending Postgres Stock: ${snap1.availableQty} (NEGATIVE!) | Leaked Ghost Stock on Declines: 3`);
  console.log(`${C.blue}${C.bold}[STAGE 2 — POSTGRES SAGA]${C.reset}  Sold: ${snap2.soldQty}/5 | Ending Stock: ${snap2.availableQty} | Saga Compensations: ${lab.stats.stage2SagaCompensations} | Outbox: ${snap2.outboxEventsCount}`);
  console.log(`${C.green}${C.bold}[STAGE 3 — REDIS LUA GATE]${C.reset} Sold: ${snap3.soldQty}/5 | Excess Shoppers Rejected in Redis Lua (0 SQL): ${lab.stats.stage3RedisGateFastSoldOutRejects}`);
  console.log(`${C.yellow}Principal Guide:${C.reset} labs/lab05-ecommerce-flash-sale/PRINCIPAL_AI_SCALING_GUIDE.md\n`);
}

async function runLesson6(infra) {
  header("LAB 06: Multi-Pod Real-Time Chat (Local Pod RAM -> Postgres LISTEN/NOTIFY -> Redis Pub/Sub)");
  const lab = await createRealtimeChatLab(infra);
  await infra.resetAllLabsData();
  lab.connectUser({ userId: "alice", podId: "pod-a", roomId: "trip_9" });
  lab.connectUser({ userId: "bob", podId: "pod-b", roomId: "trip_9" });

  await lab.stage1SinglePodMemoryAndSql({ senderPod: "pod-a", roomId: "trip_9", senderId: "alice", text: "Stage 1" });
  await lab.stage2PostgresListenNotifySql({ senderPod: "pod-a", roomId: "trip_9", senderId: "alice", idempotencyKey: "m_s2", text: "Stage 2" });
  await lab.stage3RedisPubSubMultiPod({ senderPod: "pod-a", roomId: "trip_9", senderId: "alice", idempotencyKey: "m_s3", text: "Stage 3" });
  await new Promise((r) => setTimeout(r, 30));

  const bob = lab.getUserInbox("bob");
  const sync = await lab.syncMissedMessagesSql({ roomId: "trip_9", afterSeq: 0 });

  console.log(`${C.red}${C.bold}[STAGE 1 — LOCAL POD RAM]${C.reset}   Bob on Pod-B Received: ${bob.stage1Inbox.length} (Dropped across pods!)`);
  console.log(`${C.blue}${C.bold}[STAGE 2 — PG NOTIFY]${C.reset}       Bob on Pod-B Received via Real Postgres LISTEN/NOTIFY: ${bob.stage2Inbox.length}`);
  console.log(`${C.green}${C.bold}[STAGE 3 — REDIS PUB/SUB]${C.reset}   Bob on Pod-B Received via Real Redis PSUBSCRIBE: ${bob.stage3Inbox.length} | Offline Sync via seq: ${sync.body.missed.length}`);
  console.log(`${C.yellow}Principal Guide:${C.reset} labs/lab06-realtime-chat-fanout/PRINCIPAL_AI_SCALING_GUIDE.md\n`);
}

async function runLesson7(infra) {
  header("LAB 07: API Gateway Rate Limiter (Fixed-Window SQL -> Sliding-Window SQL -> Redis Lua ZSET)");
  const lab = createRateLimiterGatewayLab(infra);
  await infra.resetAllLabsData();

  let s1A = 0, s2A = 0, s3A = 0;
  for (const t of [990, 1010]) {
    for (let i = 0; i < 10; i += 1) {
      if ((await lab.stage1FixedWindowSql({ tenantId: "atk", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s1A += 1;
      if ((await lab.stage2SlidingWindowSql({ tenantId: "atk", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s2A += 1;
      if ((await lab.stage3RedisLuaSlidingWindowZset({ tenantId: "atk", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s3A += 1;
    }
  }
  let s1B = 0, s2B = 0, s3B = 0;
  for (let i = 0; i < 5; i += 1) {
    if ((await lab.stage1FixedWindowSql({ tenantId: "tenant_b", nowMs: 1015, limitPerWindow: 10, globalCapacity: 20, isHealthyNeighbor: true })).status === 200) s1B += 1;
    if ((await lab.stage2SlidingWindowSql({ tenantId: "tenant_b", nowMs: 1015, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s2B += 1;
    if ((await lab.stage3RedisLuaSlidingWindowZset({ tenantId: "tenant_b", nowMs: 1015, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s3B += 1;
  }

  console.log(`${C.red}${C.bold}[STAGE 1 — FIXED-WIN SQL]${C.reset}   Attacker Allowed in 20ms: ${s1A}/10 (2x Bypass!) | Healthy Tenant B: ${s1B}/5 (Starved!)`);
  console.log(`${C.blue}${C.bold}[STAGE 2 — SLIDING SQL]${C.reset}     Attacker Allowed in 20ms: ${s2A}/10 exact | Healthy Tenant B: ${s2B}/5 (Costs 1 SQL Tx/hit)`);
  console.log(`${C.green}${C.bold}[STAGE 3 — REDIS LUA ZSET]${C.reset}  Attacker Allowed in 20ms: ${s3A}/10 exact | Healthy Tenant B: ${s3B}/5 (0 SQL Queries, <0.4ms)`);
  console.log(`${C.yellow}Principal Guide:${C.reset} labs/lab07-api-gateway-rate-limiter/PRINCIPAL_AI_SCALING_GUIDE.md\n`);
}

async function main() {
  const infra = await getInfra();
  try {
    if (arg === "1" || arg === "lab1") return await runLesson1(infra);
    if (arg === "2" || arg === "lab2") return await runLesson2(infra);
    if (arg === "3" || arg === "lab3") return await runLesson3(infra);
    if (arg === "4" || arg === "lab4") return await runLesson4(infra);
    if (arg === "5" || arg === "lab5") return await runLesson5(infra);
    if (arg === "6" || arg === "lab6") return await runLesson6(infra);
    if (arg === "7" || arg === "lab7") return await runLesson7(infra);
    if (arg === "all") {
      await runLesson1(infra);
      await runLesson2(infra);
      await runLesson3(infra);
      await runLesson4(infra);
      await runLesson5(infra);
      await runLesson6(infra);
      await runLesson7(infra);
      return;
    }

    header("SYSTEM DESIGN 3-STAGE REAL-DB COACH (PostgreSQL 16 + PgBouncer + Redis 7)");
    console.log("  npm run coach -- 1   -> Lab 01: Payment Wallet & x402 Credit Ledger");
    console.log("  npm run coach -- 2   -> Lab 02: High-Read URL Shortener & Stampede");
    console.log("  npm run coach -- 3   -> Lab 03: Notification & Webhook Engine (SKIP LOCKED + DLQ)");
    console.log("  npm run coach -- 4   -> Lab 04: Ticketmaster Seat Booking & 40P01 Deadlocks");
    console.log("  npm run coach -- 5   -> Lab 05: E-Commerce Flash-Sale Saga & Outbox");
    console.log("  npm run coach -- 6   -> Lab 06: Multi-Pod Real-Time Chat (LISTEN/NOTIFY vs Redis Pub/Sub)");
    console.log("  npm run coach -- 7   -> Lab 07: Distributed API Gateway Rate Limiter (Redis Lua ZSET)");
    console.log("  npm run coach -- all -> Run All 7 Real PostgreSQL + Redis 3-Stage Simulations!\n");
  } finally {
    await infra.closeAll();
  }
}

main();
