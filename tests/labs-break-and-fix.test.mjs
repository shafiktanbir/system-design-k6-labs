import test from "node:test";
import assert from "node:assert/strict";
import { createX402CreditRailLab } from "../src/labs/lab01-x402-credit-rail.mjs";
import { createUrlShortenerLab } from "../src/labs/lab02-url-shortener-stampede.mjs";
import { createNotificationPipelineLab } from "../src/labs/lab03-notification-pipeline.mjs";

test("Lab 01 (Breakpoint vs Fix): v0 Naive overspends massively under 100 parallel agent calls, while v1 Hardened enforces 0.00% overspend", async () => {
  const lab = createX402CreditRailLab();
  // $100.00 limit (10,000 cents), $25.00 per call -> strictly max 4 approvals allowed!
  lab.seedBorrower({
    tenantId: "tenant_alpha",
    borrowerId: "borrower_race",
    limitCents: 10_000,
    maxPerTxCents: 5_000,
    maxRequestsPerSec: 5_000,
  });

  // 1) Prove v0 Naive breaks due to TOCTOU gap
  const v0Results = await Promise.all(
    Array.from({ length: 100 }, () =>
      lab.authorizeNaiveV0({ borrowerId: "borrower_race", amountCents: 2_500 })
    )
  );
  const v0Approved = v0Results.filter((r) => r.status === 200).length;
  assert.ok(v0Approved > 4, `Expected v0 naive to overspend (>4 approvals), got ${v0Approved}`);

  // 2) Prove v1 Hardened enforces exact $100.00 ceiling across 100 parallel agent requests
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

  const v1Approved = v1Results.filter((r) => r.status === 200);
  const v1Denied = v1Results.filter((r) => r.status === 402);
  assert.equal(v1Approved.length, 4, "Exactly 4 x $25 transactions must succeed on a $100 credit limit");
  assert.equal(v1Denied.length, 96, "Remaining 96 parallel calls must be deterministically rejected with HTTP 402");

  const snap = lab.getSnapshot({ tenantId: "tenant_alpha", borrowerId: "borrower_race" });
  assert.equal(snap.hardenedAvailableCents, 0);
  assert.equal(snap.hardenedTotalSpentCents, 10_000);
  assert.equal(snap.auditChain.valid, true);
  assert.equal(snap.auditChain.checkedRows, 100);
});

test("Lab 01: End-to-end x402 HTTP 402 challenge -> Ed25519 signed voucher -> anti-replay -> batched Base USDC settlement", async () => {
  const lab = createX402CreditRailLab();

  // Step 1: Agent calls merchant without voucher -> HTTP 402 challenge
  const challenge = lab.handleMerchantRequest({ requiredCents: 2_500 });
  assert.equal(challenge.status, 402);
  assert.equal(challenge.body.protocol, "x402");

  // Step 2: Agent requests credit authorization (with 5 duplicate retries using same Idempotency-Key)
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
  for (const r of retries) {
    assert.equal(r.status, 200);
  }
  const snapAfterRetries = lab.getSnapshot({ tenantId: "tenant_alpha", borrowerId: "borrower_01" });
  assert.equal(snapAfterRetries.hardenedTotalSpentCents, 2_500, "5 retries must debit $25 only once");

  // Payload mismatch on same Idempotency-Key must return HTTP 409 Conflict
  const conflict = await lab.authorizeHardenedV1({
    tenantId: "tenant_alpha",
    borrowerId: "borrower_01",
    merchant: challenge.body.merchant,
    amountCents: 1_000,
    idempotencyKey: "idem_agent_step_01",
  });
  assert.equal(conflict.status, 409);

  // Step 3: Agent presents signed Ed25519 voucher to merchant -> HTTP 200 OK
  const voucher = retries[0].body.voucher;
  const paidResponse = lab.handleMerchantRequest({
    paymentHeader: JSON.stringify(voucher),
    requiredCents: 2_500,
  });
  assert.equal(paidResponse.status, 200);
  assert.equal(paidResponse.body.ok, true);

  // Replaying the exact same voucher nonce at merchant must be blocked (HTTP 409)
  const replayAttempt = lab.handleMerchantRequest({
    paymentHeader: JSON.stringify(voucher),
    requiredCents: 2_500,
  });
  assert.equal(replayAttempt.status, 409);

  // Step 4: Async worker settles captured vouchers in one Base USDC batch
  const batch = lab.settleCapturedVouchersBatch();
  assert.equal(batch.settledCount, 1);
  assert.equal(batch.totalSettledCents, 2_500);
  assert.ok(batch.txHash.startsWith("0xbase_"));
});

test("Lab 01: Fail-Closed money posture + Tenant RLS isolation + Policy Interceptor", async () => {
  const lab = createX402CreditRailLab();

  // Cross-tenant access attempt sees zero credit lines (RLS isolation)
  const crossTenant = await lab.authorizeHardenedV1({
    tenantId: "tenant_intruder",
    borrowerId: "borrower_01",
    amountCents: 1_000,
    idempotencyKey: "intruder_1",
  });
  assert.equal(crossTenant.status, 404);

  // Unlisted merchant blocked by deterministic policy middleware before DB lock
  const badMerchant = await lab.authorizeHardenedV1({
    tenantId: "tenant_alpha",
    borrowerId: "borrower_01",
    merchant: "0xEvilDrainer",
    amountCents: 1_000,
    idempotencyKey: "policy_merchant_1",
  });
  assert.equal(badMerchant.status, 403);

  // Fail-closed when state store is degraded (HTTP 503)
  lab.setStoreDegraded(true);
  const degraded = await lab.authorizeHardenedV1({
    tenantId: "tenant_alpha",
    borrowerId: "borrower_01",
    amountCents: 1_000,
    idempotencyKey: "degraded_1",
  });
  assert.equal(degraded.status, 503);
});

test("Lab 02 (Breakpoint vs Fix): v0 URL Shortener exhausts 20-conn DB pool on 150 cold misses, while v1 Singleflight collapses 150 misses into 1 DB query", async () => {
  const v0Lab = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 15 });
  const v0Responses = await Promise.all(
    Array.from({ length: 150 }, () => v0Lab.resolveNaiveV0("hot"))
  );
  const v0Failures = v0Responses.filter((r) => r.status === 503).length;
  assert.equal(v0Failures, 130, "130 of 150 concurrent cold requests must fail when DB pool cap is 20");

  const v1Lab = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 15 });
  const v1Responses = await Promise.all(
    Array.from({ length: 150 }, () => v1Lab.resolveHardenedV1("hot"))
  );
  assert.ok(v1Responses.every((r) => r.status === 302), "All 150 concurrent redirects must succeed under Singleflight");
  assert.equal(v1Lab.stats.totalDbQueries, 1, "Singleflight must collapse 150 concurrent cold misses into 1 DB read");
  assert.equal(v1Lab.stats.poolExhaustedErrors, 0);

  // Fail-open verification: if read cache goes offline, redirects fall back to DB gracefully
  v1Lab.stats.cacheOffline = true;
  const fallbackResp = await v1Lab.resolveHardenedV1("hot");
  assert.equal(fallbackResp.status, 302);
});

test("Lab 03: Notification Pipeline deduplicates producer retries, quarantines poison jobs in DLQ after 3 attempts, and replays cleanly", () => {
  const lab = createNotificationPipelineLab({ maxAttempts: 3 });

  // Duplicate producer retry -> deduplicated
  const first = lab.enqueueHardenedV1({
    idempotencyKey: "ntf_welcome_01",
    recipient: "dev@example.com",
    template: "voucher_settled",
  });
  const duplicate = lab.enqueueHardenedV1({
    idempotencyKey: "ntf_welcome_01",
    recipient: "dev@example.com",
    template: "voucher_settled",
  });
  assert.equal(first.body.deduplicated, false);
  assert.equal(duplicate.body.deduplicated, true);

  // Enqueue a failing job during downstream provider outage
  lab.enqueueHardenedV1({
    idempotencyKey: "ntf_poison_02",
    recipient: "ops@example.com",
    template: "alert",
    simulatePoison: true,
  });

  const drain1 = lab.drainQueueWorker();
  assert.equal(drain1.deliveredCount, 1);
  assert.equal(drain1.dlqDepth, 1, "Failing job must quarantine into DLQ after 3 bounded attempts");

  // Once downstream issue is fixed, DLQ replay delivers cleanly
  const replay = lab.replayDlq();
  assert.equal(replay.replayed, 1);
  const drain2 = lab.drainQueueWorker();
  assert.equal(drain2.deliveredCount, 2);
  assert.equal(drain2.dlqDepth, 0);
});
