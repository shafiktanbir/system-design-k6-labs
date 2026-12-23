import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:4300";

export const options = {
  scenarios: {
    payment_x402_credit_burst: {
      executor: "per-vu-iterations",
      vus: 30,
      iterations: 6,
      exec: "paymentBurst",
    },
    url_shortener_hot_reads: {
      executor: "constant-vus",
      vus: 40,
      duration: "2s",
      startTime: "1.2s",
      exec: "shortenerHotReads",
    },
    ticket_and_flashsale_contention: {
      executor: "per-vu-iterations",
      vus: 25,
      iterations: 6,
      startTime: "3.4s",
      exec: "ticketAndFlashSaleBurst",
    },
    notify_chat_gateway_burst: {
      executor: "per-vu-iterations",
      vus: 25,
      iterations: 6,
      startTime: "4.6s",
      exec: "notifyChatGatewayBurst",
    },
  },
  thresholds: {
    checks: ["rate==1.0"],
    http_req_failed: ["rate==0.0"],
    http_req_duration: ["p(95)<350"],
  },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/api/reset`,
    JSON.stringify({
      limitCents: 100_000, // $1,000.00 real PostgreSQL wallet
      maxPerTxCents: 5_000,
      flashSaleStock: 25,
      totalSeats: 12,
      connectChatRoom: "global_ops",
    }),
    { headers: { "Content-Type": "application/json" } }
  );
  check(res, { "setup real Postgres + Redis reset 200": (r) => r.status === 200 });
}

export function paymentBurst() {
  // 30 VUs x 6 iters = 180 $10.00 payments against $1,000.00 real Postgres wallet -> exact 100 succeed, 80 reject 402
  const res = http.post(
    `${BASE_URL}/lab01/stage3/pay`,
    JSON.stringify({
      borrowerId: "borrower_01",
      merchant: "0xMerchantDataApi",
      amountCents: 1_000,
      maxRequestsPerSec: 50_000,
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Id": "tenant_alpha",
        "Idempotency-Key": `k6_pay_${__VU}_${__ITER}`,
      },
      responseCallback: http.expectedStatuses(200, 402),
    }
  );
  check(res, { "lab01 real Postgres+Redis 200/402": (r) => r.status === 200 || r.status === 402 });
}

export function shortenerHotReads() {
  const res = http.get(`${BASE_URL}/lab02/stage3/s/hot`, {
    redirects: 0,
    responseCallback: http.expectedStatuses(302),
  });
  check(res, { "lab02 Redis+Singleflight 302": (r) => r.status === 302 });
}

export function ticketAndFlashSaleBurst() {
  const seatId = `A${String(((__VU + __ITER) % 12) + 1).padStart(2, "0")}`;
  const holdRes = http.post(
    `${BASE_URL}/lab04/stage3/book`,
    JSON.stringify({ buyerId: `fan_${__VU}_${__ITER}`, seatIds: [seatId] }),
    {
      headers: { "Content-Type": "application/json" },
      responseCallback: http.expectedStatuses(201, 409),
    }
  );
  check(holdRes, { "lab04 seat hold 201/409": (r) => r.status === 201 || r.status === 409 });

  const shopRes = http.post(
    `${BASE_URL}/lab05/stage3/checkout`,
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
    `${BASE_URL}/lab03/stage3/notify`,
    JSON.stringify({ channel: "webhook", priority: __ITER === 0 ? "high" : "normal", recipient: `u_${__VU}@test.com`, template: "receipt" }),
    {
      headers: { "Content-Type": "application/json", "Idempotency-Key": `ntf_${__VU}_${Math.floor(__ITER / 2)}` },
      responseCallback: http.expectedStatuses(202),
    }
  );
  check(ntf, { "lab03 notify 202": (r) => r.status === 202 });

  const chat = http.post(
    `${BASE_URL}/lab06/stage3/messages`,
    JSON.stringify({ roomId: "global_ops", senderId: `u_${__VU}`, text: "ping" }),
    {
      headers: { "Content-Type": "application/json", "Idempotency-Key": `chat_${__VU}_${__ITER}` },
      responseCallback: http.expectedStatuses(200),
    }
  );
  check(chat, { "lab06 chat 200": (r) => r.status === 200 });

  const gw = http.post(
    `${BASE_URL}/lab07/stage3/check`,
    JSON.stringify({ limitPerWindow: 20, globalCapacity: 500 }),
    {
      headers: { "Content-Type": "application/json", "X-Tenant-Id": `tenant_${__VU % 3}` },
      responseCallback: http.expectedStatuses(200, 429),
    }
  );
  check(gw, { "lab07 Redis Lua gateway 200/429": (r) => r.status === 200 || r.status === 429 });
}

export function teardown() {
  sleep(0.1);
  const outboxRes = http.post(`${BASE_URL}/lab01/worker/settle-outbox`, "{}");
  const clickFlushRes = http.post(`${BASE_URL}/lab02/worker/flush-clicks`, "{}");
  const ntfDrainRes = http.post(`${BASE_URL}/lab03/worker/drain`, "{}");
  check(outboxRes, { "lab01 outbox batch worker 200": (r) => r.status === 200 });
  check(clickFlushRes, { "lab02 click batch flush 200": (r) => r.status === 200 });
  check(ntfDrainRes, { "lab03 notification flush 200": (r) => r.status === 200 });

  const snapRes = http.get(`${BASE_URL}/api/all-snapshots`);
  const s = JSON.parse(snapRes.body);

  check(s, {
    "lab01 real Postgres balance == 0 & $1,000.00 exact spent": (x) =>
      x.lab01.balanceCents === 0 && x.lab01.totalSpentCents === 100_000,
    "lab01 real Postgres SHA-256 audit hash chain 100% intact (180 rows)": (x) =>
      x.lab01.auditChain.valid === true && x.lab01.auditChain.checkedRows === 180,
    "lab01 outbox settled all 100 vouchers": (x) => x.lab01.outboxByStatus.SETTLED === 100,
    "lab02 Singleflight collapsed cold misses into 1 Postgres SELECT": (x) =>
      x.lab02.stats.stage3DbQueries === 1 && x.lab02.stats.stage3RedisHits > 100,
    "lab03 Redis SET NX deduplicated retries & flushed to Postgres": (x) =>
      x.lab03.stats.stage3RedisDeduplicated === 75 && x.lab03.countsByStatus.DELIVERED === 75,
    "lab04 Ticketmaster held exact 12/12 Postgres seats (0 double-booked)": (x) =>
      x.lab04.stats.stage2HoldsCreated === 12 && x.lab04.stage2DoubleBookedSeats.length === 0,
    "lab05 E-Commerce sold exact 25/25 Postgres units + 25 Outbox events": (x) =>
      x.lab05.soldQty === 25 && x.lab05.availableQty === 0 && x.lab05.outboxEventsCount === 25,
    "lab06 Redis Pub/Sub delivered across Pod-A & Pod-B + persisted in Postgres": (x) =>
      x.lab06.persistedByStage.stage3 === 150 && x.lab06.stats.stage3RedisPubSubCrossPodDelivered >= 150,
    "lab07 Redis Lua ZSET capped 3 tenants at 20 reqs each (60 allowed, 90 429s, 0 SQL rows)": (x) =>
      x.lab07.stats.stage3RedisLuaAllowed === 60 &&
      x.lab07.stats.stage3RedisLuaRateLimited429 === 90 &&
      x.lab07.postgresSlidingLogRows === 0,
  });
}
