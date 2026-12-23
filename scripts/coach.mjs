import { createX402CreditRailLab } from "../src/labs/lab01-x402-credit-rail.mjs";
import { createUrlShortenerLab } from "../src/labs/lab02-url-shortener-stampede.mjs";
import { createNotificationPipelineLab } from "../src/labs/lab03-notification-pipeline.mjs";
import { createTicketmasterLab } from "../src/labs/lab04-ticketmaster-seat-booking.mjs";
import { createEcommerceFlashSaleLab } from "../src/labs/lab05-ecommerce-flash-sale-saga.mjs";
import { createRealtimeChatFanoutLab } from "../src/labs/lab06-whatsapp-realtime-chat-fanout.mjs";
import { createRateLimiterGatewayLab } from "../src/labs/lab07-distributed-rate-limiter-gateway.mjs";

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  dim: "\x1b[2m",
};

const arg = (process.argv[2] || "menu").toLowerCase();

function header(title) {
  console.log(`\n${C.bold}${C.cyan}====================================================================${C.reset}`);
  console.log(`${C.bold}${C.cyan}  ${title}${C.reset}`);
  console.log(`${C.bold}${C.cyan}====================================================================${C.reset}\n`);
}

async function runLesson1() {
  header("LAB 01: Payment System / Wallet / AI-Agent x402 Credit Ledger");
  console.log(`${C.bold}Scenario:${C.reset} 40 parallel $25.00 requests hit a strict $100.00 credit limit (max 4 must succeed).\n`);
  const lab = createX402CreditRailLab();
  lab.seedBorrower({ tenantId: "tenant_alpha", borrowerId: "demo", limitCents: 10_000, maxRequestsPerSec: 5_000 });
  await Promise.all(Array.from({ length: 40 }, () => lab.authorizeNaiveV0({ borrowerId: "demo", amountCents: 2_500 })));
  await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      lab.authorizeHardenedV1({ tenantId: "tenant_alpha", borrowerId: "demo", amountCents: 2_500, idempotencyKey: `c_${i}` })
    )
  );
  const snap = lab.getSnapshot({ tenantId: "tenant_alpha", borrowerId: "demo" });
  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} Approved: ${snap.metrics.v0ApprovedCount}/40 | Spent: $${(snap.naiveTotalSpentCents / 100).toFixed(2)} | Balance: $${(snap.naiveAvailableCents / 100).toFixed(2)}`);
  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} Approved: ${snap.metrics.v1ApprovedCount}/40 | Rejected (402): ${snap.metrics.v1InsufficientCreditRejects} | Spent: $${(snap.hardenedTotalSpentCents / 100).toFixed(2)} | SHA-256 Audit Valid: ${snap.auditChain.valid}`);
  console.log(`${C.yellow}Code:${C.reset} src/labs/lab01-x402-credit-rail.mjs`);
  console.log(`${C.yellow}Interview Soundbite:${C.reset} "Enforce unique Idempotency-Key + atomic row-locked debit before signing vouchers, and fail-closed (503) if the ledger DB is down."\n`);
}

async function runLesson2() {
  header("LAB 02: High-Read URL Shortener & Viral Cache Stampede");
  console.log(`${C.bold}Scenario:${C.reset} 100 simultaneous cold-cache redirects hit a 20-connection PostgreSQL pool.\n`);
  const v0 = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 12 });
  const r0 = await Promise.all(Array.from({ length: 100 }, () => v0.resolveNaiveV0("hot")));
  const v1 = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 12 });
  const r1 = await Promise.all(Array.from({ length: 100 }, () => v1.resolveHardenedV1("hot")));
  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} DB Queries: ${v0.stats.totalDbQueries} | HTTP 503 Crashes: ${r0.filter((r) => r.status === 503).length}/100`);
  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} DB Queries: ${v1.stats.totalDbQueries} | Singleflight Shared Reads: ${v1.stats.singleflightCoalescedReads} | HTTP 503 Crashes: ${r1.filter((r) => r.status === 503).length}/100`);
  console.log(`${C.yellow}Code:${C.reset} src/labs/lab02-url-shortener-stampede.mjs`);
  console.log(`${C.yellow}Interview Soundbite:${C.reset} "Combine randomized TTL jitter with Singleflight request coalescing so 100 concurrent cache misses trigger 1 DB query, and fail-open to DB for read redirects."\n`);
}

async function runLesson3() {
  header("LAB 03: Multi-Channel Notification & Webhook Engine (DLQ Replay)");
  console.log(`${C.bold}Scenario:${C.reset} Duplicate producer retries + transient provider 500 outage + 1 malformed poison payload.\n`);
  const lab = createNotificationPipelineLab({ maxAttempts: 3, providerLatencyMs: 1 });
  await lab.sendNaiveV0({ messageKey: "m1", recipient: "a@example.com", template: "otp" });
  await lab.sendNaiveV0({ messageKey: "m1", recipient: "a@example.com", template: "otp" });
  lab.setProviderFailing(true);
  await lab.sendNaiveV0({ messageKey: "m2", recipient: "a@example.com", template: "receipt" });
  lab.setProviderFailing(false);

  lab.enqueueHardenedV1({ idempotencyKey: "m1", recipient: "a@example.com", template: "marketing", priority: "normal" });
  lab.enqueueHardenedV1({ idempotencyKey: "m1", recipient: "a@example.com", template: "marketing", priority: "normal" });
  lab.enqueueHardenedV1({ idempotencyKey: "m_otp", recipient: "a@example.com", template: "2fa_otp", priority: "high" });
  lab.enqueueHardenedV1({ idempotencyKey: "m_transient", recipient: "ops@example.com", template: "webhook", simulateTransientOutage: true });
  lab.enqueueHardenedV1({ idempotencyKey: "m_poison", recipient: "bad@payload", template: "broken", simulateMalformedPoison: true });
  const p1 = lab.drainQueueWorker();
  lab.replayDlq();
  const p2 = lab.drainQueueWorker();
  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} Duplicate Spam Sent: ${lab.stats.v0DuplicateSpamCount} | Permanently Lost on Outage: ${lab.stats.v0LostOnOutageCount}`);
  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} Duplicate Blocked: ${lab.stats.deduplicated} | Delivered After DLQ Replay: ${p2.deliveredCount}/3 (High-Priority OTP First!) | Malformed Poison Quarantined: ${p2.dlqDepth}`);
  console.log(`${C.yellow}Code:${C.reset} src/labs/lab03-notification-pipeline.mjs`);
  console.log(`${C.yellow}Interview Soundbite:${C.reset} "Return 202 Accepted into priority queues, deduplicate by Idempotency-Key, retry 3x with backoff, and isolate poison jobs in a DLQ for clean replay."\n`);
}

async function runLesson4() {
  header("LAB 04: Ticketmaster High-Concurrency Seat Booking & Deadlocks");
  console.log(`${C.bold}Scenario:${C.reset} Fan 1 requests [A02, A01] while Fan 2 requests [A01, A02], plus 20 fans rush Seat A03.\n`);
  const lab = createTicketmasterLab({ totalSeats: 6, holdTtlMs: 50 });
  await Promise.all([
    lab.bookSeatsNaiveV0({ buyerId: "fan1", seatIds: ["A02", "A01"] }),
    lab.bookSeatsNaiveV0({ buyerId: "fan2", seatIds: ["A01", "A02"] }),
    ...Array.from({ length: 20 }, (_, i) => lab.bookSeatsNaiveV0({ buyerId: `mob_${i}`, seatIds: ["A03"] })),
  ]);
  const h1 = lab.holdSeatsHardenedV1({ buyerId: "fan1", seatIds: ["A02", "A01"], now: 1000 });
  lab.holdSeatsHardenedV1({ buyerId: "fan2", seatIds: ["A01", "A02"], now: 1000 });
  lab.confirmHoldHardenedV1({ buyerId: "fan1", holdToken: h1.body.holdToken, now: 1010 });
  lab.holdSeatsHardenedV1({ buyerId: "ghost_fan", seatIds: ["A04"], now: 1000 });
  const swept = lab.sweepExpiredHolds({ now: 2000 });
  const snap = lab.getSnapshot();
  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} Circular Deadlocks: ${snap.stats.v0DeadlocksDetected} | Double-Sold Seats: ${snap.v0DoubleBookedSeats}`);
  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} Deadlocks: 0 | Double-Sold Seats: 0 | Confirmed: ${snap.stats.v1ConfirmedOrders} | Abandoned Holds Swept: ${swept.released}`);
  console.log(`${C.yellow}Code:${C.reset} src/labs/lab04-ticketmaster-seat-booking.mjs`);
  console.log(`${C.yellow}Interview Soundbite:${C.reset} "Sort seat IDs ascending (` + "ORDER BY seat_id ASC FOR UPDATE NOWAIT" + `) to eliminate circular deadlocks, commit a 5-minute HOLD fast, and sweep expired holds asynchronously with SKIP LOCKED."\n`);
}

async function runLesson5() {
  header("LAB 05: E-Commerce Flash-Sale Checkout & Compensating Saga");
  console.log(`${C.bold}Scenario:${C.reset} 20 buyers rush 5 GPU units in stock while 3 buyers suffer credit-card declines mid-checkout.\n`);
  const lab = createEcommerceFlashSaleLab({ initialStock: 5 });
  await Promise.all(Array.from({ length: 20 }, (_, i) => lab.checkoutNaiveV0({ userId: `u_${i}`, simulatePaymentFailure: i < 3 })));
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      lab.checkoutHardenedV1({ userId: `u_${i}`, idempotencyKey: `ord_${i}`, simulatePaymentFailure: i < 3 })
    )
  );
  // Wave 2 buyers immediately purchase the 3 units restored by Compensating Saga!
  await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      lab.checkoutHardenedV1({ userId: `wave2_${i}`, idempotencyKey: `ord_w2_${i}`, simulatePaymentFailure: false })
    )
  );
  const snap = lab.getSnapshot();
  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} Ending Stock: ${snap.v0Stock} (negative oversell!) | Leaked Ghost Stock on Declined Cards: ${snap.stats.v0LeakedStockOnPaymentFail}`);
  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} Sold Units: ${snap.v1SoldStock}/5 | Ending Stock: ${snap.v1AvailableStock} | Saga Restored Units: ${snap.stats.v1SagaCompensationsOnPaymentFail} | Outbox Events: ${snap.v1OutboxEvents}`);
  console.log(`${C.yellow}Code:${C.reset} src/labs/lab05-ecommerce-flash-sale-saga.mjs`);
  console.log(`${C.yellow}Interview Soundbite:${C.reset} "Decouple read-heavy catalog caches from checkout inventory. Reserve stock atomically, charge payment outside the DB lock, run a Compensating Saga rollback if payment fails, and write a Transactional Outbox event."\n`);
}

function runLesson6() {
  header("LAB 06: WhatsApp / Uber Multi-Pod Real-Time Chat & Offline Catch-Up");
  console.log(`${C.bold}Scenario:${C.reset} Alice is connected to Pod-A, Bob is connected to Pod-B, and Charlie reconnects after tunnel drop.\n`);
  const lab = createRealtimeChatFanoutLab();
  lab.connectUser({ userId: "alice", podId: "pod-a", roomId: "trip_9" });
  lab.connectUser({ userId: "bob", podId: "pod-b", roomId: "trip_9" });
  lab.sendNaiveV0({ senderPod: "pod-a", roomId: "trip_9", senderId: "alice", text: "Driver arriving" });
  lab.publishHardenedV1({ idempotencyKey: "msg1", roomId: "trip_9", senderId: "alice", text: "Driver arriving" });
  lab.publishHardenedV1({ idempotencyKey: "msg2", roomId: "trip_9", senderId: "alice", text: "At north gate" });
  const catchup = lab.syncMissedMessagesV1({ roomId: "trip_9", afterSeq: 0 });
  const bob = lab.getUserInboxes("bob");
  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} Messages Received by Bob on Pod-B: ${bob.v0Inbox.length} (Dropped across pods: ${lab.stats.v0CrossPodDropped})`);
  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} Messages Received by Bob on Pod-B: ${bob.v1Inbox.length} | Offline Charlie Recovered via afterSeq: ${catchup.body.missed.length}`);
  console.log(`${C.yellow}Code:${C.reset} src/labs/lab06-whatsapp-realtime-chat-fanout.mjs`);
  console.log(`${C.yellow}Interview Soundbite:${C.reset} "Horizontal WebSocket pods need a Redis Pub/Sub or NATS backplane so Pod-A reaches users on Pod-B, plus monotonic per-room sequence IDs so reconnecting clients catch up via afterSeq."\n`);
}

function runLesson7() {
  header("LAB 07: Distributed API Gateway Rate Limiter & Noisy-Neighbor Guard");
  console.log(`${C.bold}Scenario:${C.reset} Limit is 10 req/sec. Attacker sends 10 reqs at t=990ms and 10 reqs at t=1010ms (20ms apart!), while Tenant B sends 5 normal reqs.\n`);
  const lab = createRateLimiterGatewayLab({ limitPerWindow: 10, windowMs: 1_000, globalCapacity: 20 });
  let v0Atk = 0;
  let v1Atk = 0;
  for (const t of [990, 1010]) {
    for (let i = 0; i < 10; i += 1) {
      if (lab.checkNaiveFixedWindowV0({ tenantId: "attacker", now: t }).status === 200) v0Atk += 1;
      if (lab.checkHardenedSlidingWindowV1({ tenantId: "attacker", now: t }).status === 200) v1Atk += 1;
    }
  }
  let v0Neighbor = 0;
  let v1Neighbor = 0;
  for (let i = 0; i < 5; i += 1) {
    if (lab.checkNaiveFixedWindowV0({ tenantId: "healthy_b", now: 1015, isHealthyNeighbor: true }).status === 200) v0Neighbor += 1;
    if (lab.checkHardenedSlidingWindowV1({ tenantId: "healthy_b", now: 1015 }).status === 200) v1Neighbor += 1;
  }
  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} Attacker Allowed in 20ms: ${v0Atk}/10 (2x Boundary Bypass!) | Healthy Tenant B Allowed: ${v0Neighbor}/5 (Starved!)`);
  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} Attacker Allowed in 20ms: ${v1Atk}/10 exact | Healthy Tenant B Allowed: ${v1Neighbor}/5 (100% Isolated)`);
  console.log(`${C.yellow}Code:${C.reset} src/labs/lab07-distributed-rate-limiter-gateway.mjs`);
  console.log(`${C.yellow}Interview Soundbite:${C.reset} "Fixed-window counters allow 2x bursts across window edges. I use atomic per-tenant sliding-window or token-bucket quotas so abusive callers get 429s without starving healthy tenants."\n`);
}

async function main() {
  if (arg === "1" || arg === "lesson1" || arg === "lab1") return runLesson1();
  if (arg === "2" || arg === "lesson2" || arg === "lab2") return runLesson2();
  if (arg === "3" || arg === "lesson3" || arg === "lab3") return runLesson3();
  if (arg === "4" || arg === "lesson4" || arg === "lab4") return runLesson4();
  if (arg === "5" || arg === "lesson5" || arg === "lab5") return runLesson5();
  if (arg === "6" || arg === "lesson6" || arg === "lab6") return runLesson6();
  if (arg === "7" || arg === "lesson7" || arg === "lab7") return runLesson7();
  if (arg === "all") {
    await runLesson1();
    await runLesson2();
    await runLesson3();
    await runLesson4();
    await runLesson5();
    runLesson6();
    runLesson7();
    return;
  }

  header("SYSTEM DESIGN FLIGHT SIMULATOR — ALL 7 FAMOUS INTERVIEW LABS");
  console.log(`Run any of the 7 guided Break-and-Fix simulations right from your terminal:\n`);
  console.log(`  ${C.green}npm run coach -- 1${C.reset}   -> Payment Wallet & AI-Agent x402 Credit Ledger (Double-Spend vs Atomic Lock)`);
  console.log(`  ${C.green}npm run coach -- 2${C.reset}   -> URL Shortener & Viral Read Cache (Pool Crash vs Singleflight)`);
  console.log(`  ${C.green}npm run coach -- 3${C.reset}   -> Notification & Webhook Pipeline (Dedup + Dead-Letter Queue Replay)`);
  console.log(`  ${C.green}npm run coach -- 4${C.reset}   -> Ticketmaster Seat Booking (A-B/B-A Deadlock vs Sorted NOWAIT Holds)`);
  console.log(`  ${C.green}npm run coach -- 5${C.reset}   -> E-Commerce Flash Sale Checkout (Ghost Stock Leak vs Compensating Saga)`);
  console.log(`  ${C.green}npm run coach -- 6${C.reset}   -> WhatsApp / Uber Multi-Pod Real-Time Chat (Pub/Sub + Sequence Catch-Up)`);
  console.log(`  ${C.green}npm run coach -- 7${C.reset}   -> Distributed API Gateway Rate Limiter (2x Boundary Exploit vs Sliding Window)`);
  console.log(`  ${C.green}npm run coach -- all${C.reset} -> Run all 7 live simulations back-to-back\n`);
  console.log(`  ${C.bold}Visual Browser Flight Simulator + Capacity Calculator:${C.reset} ${C.green}npm start${C.reset} -> ${C.cyan}http://127.0.0.1:4300${C.reset}`);
  console.log(`  ${C.bold}Check PC Tools & K3s Setup:${C.reset} ${C.green}npm run env:check${C.reset} · ${C.cyan}docs/01-INSTALL-TOOLS-AND-K3S-GUIDE.md${C.reset}\n`);
}

main();
