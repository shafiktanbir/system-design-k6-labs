import http from "k6/http";
import { check } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:4300";

export const options = {
  scenarios: {
    x402_agent_credit_burst: {
      executor: "per-vu-iterations",
      vus: 40,
      iterations: 10,
      exec: "x402CreditBurst",
    },
    url_shortener_hot_reads: {
      executor: "constant-vus",
      vus: 45,
      duration: "2s",
      startTime: "1s",
      exec: "shortenerHotReads",
    },
    ticket_and_flashsale_contention: {
      executor: "per-vu-iterations",
      vus: 25,
      iterations: 8,
      startTime: "3.2s",
      exec: "ticketAndFlashSaleBurst",
    },
    notify_chat_gateway_burst: {
      executor: "per-vu-iterations",
      vus: 25,
      iterations: 8,
      startTime: "4.2s",
      exec: "notifyChatGatewayBurst",
    },
  },
  thresholds: {
    checks: ["rate==1.0"],
    http_req_failed: ["rate==0.0"],
    http_req_duration: ["p(95)<150"],
  },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/api/reset`,
    JSON.stringify({
      tenantId: "tenant_alpha",
      borrowerId: "borrower_01",
      limitCents: 100_000,
      maxPerTxCents: 5_000,
      maxRequestsPerSec: 50_000,
      connectChatRoom: "global_ops",
    }),
    { headers: { "Content-Type": "application/json" } }
  );
  check(res, { "setup reset 200": (r) => r.status === 200 });
}

export function x402CreditBurst() {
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
        "Idempotency-Key": `k6_x402_${__VU}_${__ITER}`,
      },
      responseCallback: http.expectedStatuses(200, 402),
    }
  );
  check(res, { "lab01 deterministic 200/402": (r) => r.status === 200 || r.status === 402 });
}

export function shortenerHotReads() {
  const res = http.get(`${BASE_URL}/lab02/v1/s/hot`, {
    redirects: 0,
    responseCallback: http.expectedStatuses(302),
  });
  check(res, { "lab02 shortener 302": (r) => r.status === 302 });
}

export function ticketAndFlashSaleBurst() {
  const seatId = `A${String(((__VU + __ITER) % 12) + 1).padStart(2, "0")}`;
  const holdRes = http.post(
    `${BASE_URL}/lab04/v1/hold`,
    JSON.stringify({ buyerId: `fan_${__VU}_${__ITER}`, seatIds: [seatId] }),
    {
      headers: { "Content-Type": "application/json" },
      responseCallback: http.expectedStatuses(201, 409),
    }
  );
  check(holdRes, { "lab04 seat hold 201/409": (r) => r.status === 201 || r.status === 409 });

  const shopRes = http.post(
    `${BASE_URL}/lab05/v1/checkout`,
    JSON.stringify({ userId: `shopper_${__VU}`, qty: 1 }),
    {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `k6_shop_${__VU}_${__ITER}`,
      },
      responseCallback: http.expectedStatuses(201, 409),
    }
  );
  check(shopRes, { "lab05 flash-sale 201/409": (r) => r.status === 201 || r.status === 409 });
}

export function notifyChatGatewayBurst() {
  const ntf = http.post(
    `${BASE_URL}/lab03/v1/notify`,
    JSON.stringify({ channel: "webhook", recipient: `u_${__VU}@test.com`, template: "receipt" }),
    {
      headers: { "Content-Type": "application/json", "Idempotency-Key": `ntf_${__VU}_${Math.floor(__ITER / 2)}` },
      responseCallback: http.expectedStatuses(202),
    }
  );
  check(ntf, { "lab03 notify 202": (r) => r.status === 202 });

  const chat = http.post(
    `${BASE_URL}/lab06/v1/publish`,
    JSON.stringify({ roomId: "global_ops", senderId: `u_${__VU}`, text: "ping" }),
    {
      headers: { "Content-Type": "application/json", "Idempotency-Key": `chat_${__VU}_${__ITER}` },
      responseCallback: http.expectedStatuses(200),
    }
  );
  check(chat, { "lab06 chat 200": (r) => r.status === 200 });

  const gw = http.post(
    `${BASE_URL}/lab07/v1/check`,
    JSON.stringify({}),
    {
      headers: { "Content-Type": "application/json", "X-Tenant-Id": `tenant_${__VU % 3}` },
      responseCallback: http.expectedStatuses(200, 429),
    }
  );
  check(gw, { "lab07 gateway 200/429": (r) => r.status === 200 || r.status === 429 });
}

export function teardown() {
  // Drain async notification worker queue before asserting all 7 lab invariants
  const drainRes = http.post(`${BASE_URL}/lab03/v1/drain`, JSON.stringify({}));
  check(drainRes, { "lab03 worker drain 200": (r) => r.status === 200 });

  const snapRes = http.get(`${BASE_URL}/api/all-snapshots`);
  const all = JSON.parse(snapRes.body);

  check(all, {
    "lab01 zero oversell ($1,000.00 exact, balance == 0)": (s) =>
      s.x402Ledger.hardenedTotalSpentCents === 100_000 && s.x402Ledger.hardenedAvailableCents === 0,
    "lab01 SHA-256 audit hash chain 100% intact (400 rows)": (s) =>
      s.x402Ledger.auditChain.valid === true && s.x402Ledger.auditChain.checkedRows === 400,
    "lab02 Singleflight zero DB pool exhaustion (1 DB query)": (s) =>
      s.urlShortener.poolExhaustedErrors === 0 && s.urlShortener.totalDbQueries === 1,
    "lab03 notifications deduplicated & 100% drained": (s) =>
      s.notifications.deduplicated === 100 && s.notifications.deliveredCount === 100,
    "lab04 Ticketmaster holds capped cleanly at 12 seats": (s) =>
      s.ticketmaster.v1HoldsCreated === 12,
    "lab05 E-Commerce flash sale sold exact 25/25 stock (0 negative)": (s) =>
      s.ecommerce.v1SoldStock === 25 && s.ecommerce.v1AvailableStock === 0,
    "lab06 Multi-pod chat fan-out delivered across pods": (s) =>
      s.realtimeChat.v1Published === 200 && s.realtimeChat.v1CrossPodDelivered === 400,
    "lab07 Sliding-window rate limiter blocked overflow bursts": (s) =>
      s.rateLimiterGateway.v1Allowed === 75 && s.rateLimiterGateway.v1RateLimited429 === 125,
  });
}
