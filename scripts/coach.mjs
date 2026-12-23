import { createX402CreditRailLab } from "../src/labs/lab01-x402-credit-rail.mjs";
import { createUrlShortenerLab } from "../src/labs/lab02-url-shortener-stampede.mjs";
import { createNotificationPipelineLab } from "../src/labs/lab03-notification-pipeline.mjs";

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
  header("LESSON 1: Money, Race Conditions & Idempotency (Fail-Closed)");
  console.log(`${C.bold}Real-Life Picture:${C.reset} A customer has a strict ${C.bold}$100.00${C.reset} credit limit.`);
  console.log(`A buggy AI agent gets stuck in a loop and fires ${C.bold}40 parallel $25.00 requests${C.reset} at the exact same millisecond.`);
  console.log(`Only ${C.bold}4${C.reset} requests ($100 total) should ever succeed.\n`);

  const lab = createX402CreditRailLab();
  lab.seedBorrower({ tenantId: "tenant_alpha", borrowerId: "demo", limitCents: 10_000, maxRequestsPerSec: 5_000 });

  await Promise.all(Array.from({ length: 40 }, () => lab.authorizeNaiveV0({ borrowerId: "demo", amountCents: 2_500 })));
  await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      lab.authorizeHardenedV1({
        tenantId: "tenant_alpha",
        borrowerId: "demo",
        amountCents: 2_500,
        idempotencyKey: `coach_tx_${i}`,
      })
    )
  );
  const snap = lab.getSnapshot({ tenantId: "tenant_alpha", borrowerId: "demo" });

  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} Approved: ${snap.metrics.v0ApprovedCount}/40 | Total Spent: $${(snap.naiveTotalSpentCents / 100).toFixed(2)} | Balance: $${(snap.naiveAvailableCents / 100).toFixed(2)}`);
  console.log(`  -> Why it broke: All 40 requests read "$100 available" before any write finished (TOCTOU race condition)!\n`);

  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} Approved: ${snap.metrics.v1ApprovedCount}/40 | Rejected (402): ${snap.metrics.v1InsufficientCreditRejects} | Total Spent: $${(snap.hardenedTotalSpentCents / 100).toFixed(2)} | Balance: $${(snap.hardenedAvailableCents / 100).toFixed(2)}`);
  console.log(`  -> SHA-256 Audit Chain Verified: ${snap.auditChain.valid} (${snap.auditChain.checkedRows} immutable hash-chained rows)\n`);

  console.log(`${C.yellow}${C.bold}Inspect the Code:${C.reset} Open src/labs/lab01-x402-credit-rail.mjs`);
  console.log(`${C.yellow}${C.bold}Practice Speaking Out Loud (30s):${C.reset}`);
  console.log(`  "Naive read-then-write code double-spends under parallel requests. I fix it with a unique Idempotency-Key,`);
  console.log(`   an atomic row-locked balance debit before signing any voucher, and a fail-closed 503 posture if the DB is down."\n`);
}

async function runLesson2() {
  header("LESSON 2: Read Storms, Connection Pools & Singleflight (Fail-Open)");
  console.log(`${C.bold}Real-Life Picture:${C.reset} Your PostgreSQL database only allows ${C.bold}20 active connections${C.reset}.`);
  console.log(`A viral short link expires from Redis cache, and ${C.bold}100 users click it in the exact same millisecond${C.reset}.\n`);

  const v0 = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 15 });
  const v0Res = await Promise.all(Array.from({ length: 100 }, () => v0.resolveNaiveV0("hot")));
  const v0Fails = v0Res.filter((r) => r.status === 503).length;

  const v1 = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 15 });
  const v1Res = await Promise.all(Array.from({ length: 100 }, () => v1.resolveHardenedV1("hot")));
  const v1Fails = v1Res.filter((r) => r.status === 503).length;

  console.log(`${C.red}${C.bold}[v0 NAIVE CRASH]${C.reset} DB Queries Fired: ${v0.stats.totalDbQueries} | HTTP 503 Crashes: ${v0Fails}/100`);
  console.log(`  -> Why it broke: 100 identical cache misses stampeded the 20-connection database pool!\n`);

  console.log(`${C.green}${C.bold}[v1 HARDENED FIX]${C.reset} DB Queries Fired: ${v1.stats.totalDbQueries} | Coalesced Reads: ${v1.stats.singleflightCoalescedReads} | HTTP 503 Crashes: ${v1Fails}/100`);
  console.log(`  -> How it worked: Singleflight let 1 request query Postgres while 99 waited and shared its exact Promise + randomized TTL jitter!\n`);

  console.log(`${C.yellow}${C.bold}Inspect the Code:${C.reset} Open src/labs/lab02-url-shortener-stampede.mjs`);
  console.log(`${C.yellow}${C.bold}Practice Speaking Out Loud (30s):${C.reset}`);
  console.log(`  "On read-heavy systems, synchronized cache expiry causes a stampede that exhausts DB pools. I combine randomized`);
  console.log(`   TTL jitter with Singleflight request coalescing so 100 simultaneous misses trigger only 1 DB query — and fail open to DB if Redis is down."\n`);
}

function runLesson3() {
  header("LESSON 3: Async Queues, Deduplication & Dead-Letter Queues (DLQ)");
  console.log(`${C.bold}Real-Life Picture:${C.reset} Your app sends webhooks/emails via an external provider.`);
  console.log(`Producers retry duplicate messages, and 1 poison job keeps crashing with 500 errors.\n`);

  const lab = createNotificationPipelineLab({ maxAttempts: 3 });
  lab.enqueueHardenedV1({ idempotencyKey: "msg_1", recipient: "alice@example.com", template: "receipt" });
  lab.enqueueHardenedV1({ idempotencyKey: "msg_1", recipient: "alice@example.com", template: "receipt" }); // duplicate retry!
  lab.enqueueHardenedV1({ idempotencyKey: "msg_bad", recipient: "ops@example.com", template: "alert", simulatePoison: true });

  const firstPass = lab.drainQueueWorker();
  console.log(`${C.green}${C.bold}[STEP 1 — QUEUE + DEDUP + DLQ]${C.reset}`);
  console.log(`  Duplicate Retries Blocked: ${lab.stats.deduplicated} | Healthy Delivered: ${firstPass.deliveredCount} | Quarantined in DLQ (after 3 tries): ${firstPass.dlqDepth}\n`);

  lab.replayDlq();
  const secondPass = lab.drainQueueWorker();
  console.log(`${C.green}${C.bold}[STEP 2 — DLQ REPLAY AFTER PROVIDER RECOVERY]${C.reset}`);
  console.log(`  Total Delivered: ${secondPass.deliveredCount}/2 unique messages | Remaining DLQ: ${secondPass.dlqDepth}\n`);

  console.log(`${C.yellow}${C.bold}Inspect the Code:${C.reset} Open src/labs/lab03-notification-pipeline.mjs`);
  console.log(`${C.yellow}${C.bold}Practice Speaking Out Loud (30s):${C.reset}`);
  console.log(`  "Never call slow external email or webhook APIs synchronously inside user requests. I return 202 Accepted into a`);
  console.log(`   queue, deduplicate by Idempotency-Key, retry transient errors 3 times with backoff, and isolate poison jobs in a DLQ for safe replay."\n`);
}

async function main() {
  if (arg === "1" || arg === "lesson1") return runLesson1();
  if (arg === "2" || arg === "lesson2") return runLesson2();
  if (arg === "3" || arg === "lesson3") return runLesson3();
  if (arg === "all") {
    await runLesson1();
    await runLesson2();
    runLesson3();
    return;
  }

  header("SYSTEM DESIGN FLIGHT SIMULATOR — BEGINNER-TO-SENIOR CLI COACH");
  console.log(`Welcome! Run these commands one by one from your terminal:\n`);
  console.log(`  ${C.bold}1. Read the 10-minute Beginner Flight Manual:${C.reset}`);
  console.log(`     Open ${C.cyan}docs/00-START-HERE-ZERO-TO-SENIOR.md${C.reset}\n`);
  console.log(`  ${C.bold}2. Run Interactive Guided Break-and-Fix Lessons:${C.reset}`);
  console.log(`     ${C.green}npm run coach -- 1${C.reset}   -> Money, Double-Spend Race Conditions & Fail-Closed Ledger`);
  console.log(`     ${C.green}npm run coach -- 2${C.reset}   -> Read Storms, DB Pool Exhaustion & Singleflight Cache`);
  console.log(`     ${C.green}npm run coach -- 3${C.reset}   -> Async Queues, Idempotent Dedup & Dead-Letter Queue Replay`);
  console.log(`     ${C.green}npm run coach -- all${C.reset} -> Run all 3 live simulations back-to-back\n`);
  console.log(`  ${C.bold}3. Open the Visual Browser Simulator:${C.reset}`);
  console.log(`     ${C.green}npm start${C.reset}            -> Open ${C.cyan}http://127.0.0.1:4300${C.reset}\n`);
  console.log(`  ${C.bold}4. Run Real Load Tests & Practice With Your AI Mentor:${C.reset}`);
  console.log(`     ${C.green}npm test${C.reset}             -> Automated concurrency & cryptographic checks`);
  console.log(`     ${C.green}npm run bench:k6${C.reset}     -> 115-VU Grafana k6 load benchmark`);
  console.log(`     ${C.dim}Talk to Claude Code / Cursor / Antigravity in this repo — AGENTS.md turns your AI into a Principal-Engineer Mentor!${C.reset}\n`);
}

main();
