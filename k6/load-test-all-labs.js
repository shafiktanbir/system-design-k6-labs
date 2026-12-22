import http from "k6/http";
import { check } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:4300";

export const options = {
  scenarios: {
    x402_agent_credit_burst: {
      executor: "per-vu-iterations",
      vus: 40,
      iterations: 10, // 400 concurrent agent authorization calls ($10 each against $1,000 limit -> exact 100 approvals, 300 clean 402s)
      exec: "x402CreditBurst",
    },
    url_shortener_hot_reads: {
      executor: "constant-vus",
      vus: 50,
      duration: "2.5s",
      startTime: "1.2s",
      exec: "shortenerHotReads",
    },
    notification_ingest_burst: {
      executor: "per-vu-iterations",
      vus: 25,
      iterations: 12,
      startTime: "4s",
      exec: "notificationBurst",
    },
  },
  thresholds: {
    checks: ["rate==1.0"],
    http_req_failed: ["rate==0.0"],
    http_req_duration: ["p(95)<150"],
  },
};

export function setup() {
  // Seed $1,000.00 (100,000 cents) credit line so exactly 100 x $10.00 calls approve and 300 reject with 402 (zero 500s, zero oversell)
  const res = http.post(
    `${BASE_URL}/api/reset`,
    JSON.stringify({
      tenantId: "tenant_alpha",
      borrowerId: "borrower_01",
      limitCents: 100_000,
      maxPerTxCents: 5_000,
      maxRequestsPerSec: 50_000,
    }),
    { headers: { "Content-Type": "application/json" } }
  );
  check(res, { "setup reset 200": (r) => r.status === 200 });
}

export function x402CreditBurst() {
  const idemKey = `k6_vu_${__VU}_iter_${__ITER}`;
  const res = http.post(
    `${BASE_URL}/lab01/v1/authorize`,
    JSON.stringify({
      borrowerId: "borrower_01",
      agentId: `agent_${__VU}`,
      merchant: "0xMerchantDataApi",
      amountCents: 1_000,
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Id": "tenant_alpha",
        "Idempotency-Key": idemKey,
      },
      tags: { lab: "x402" },
      responseCallback: http.expectedStatuses(200, 402),
    }
  );
  check(res, {
    "x402 deterministic 200 or 402": (r) => r.status === 200 || r.status === 402,
  });
}

export function shortenerHotReads() {
  const res = http.get(`${BASE_URL}/lab02/v1/s/hot`, {
    redirects: 0,
    tags: { lab: "shortener" },
    responseCallback: http.expectedStatuses(302),
  });
  check(res, {
    "shortener 302 redirect": (r) => r.status === 302,
  });
}

export function notificationBurst() {
  // Every 2nd iteration intentionally reuses key to exercise idempotent producer deduplication under load
  const keySlot = Math.floor(__ITER / 2);
  const res = http.post(
    `${BASE_URL}/lab03/v1/notify`,
    JSON.stringify({
      channel: "webhook",
      recipient: `user_${__VU}@example.com`,
      template: "x402_settlement_receipt",
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `ntf_vu_${__VU}_slot_${keySlot}`,
      },
      tags: { lab: "notify" },
      responseCallback: http.expectedStatuses(202),
    }
  );
  check(res, {
    "notification 202 accepted": (r) => r.status === 202,
  });
}

export function teardown() {
  const snapRes = http.get(`${BASE_URL}/lab01/snapshot?tenantId=tenant_alpha&borrowerId=borrower_01`);
  const snap = JSON.parse(snapRes.body);
  check(snap, {
    "zero oversell invariant (spent == $1,000.00 exact)": (s) => s.hardenedTotalSpentCents === 100_000,
    "available balance never negative (== 0)": (s) => s.hardenedAvailableCents === 0,
    "SHA-256 audit hash chain 100% intact across 400 concurrent tx": (s) =>
      s.auditChain.valid === true && s.auditChain.checkedRows === 400,
  });
}
