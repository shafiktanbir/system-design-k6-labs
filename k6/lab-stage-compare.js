import http from "k6/http";
import { check } from "k6";

/**
 * Interactive Single-Lab Stage-by-Stage k6 Drill Runner
 *
 * Examples:
 *   LAB=lab01 STAGE=stage1 k6 run k6/lab-stage-compare.js   # Watch Stage 1 Naive SQL double-spend!
 *   LAB=lab01 STAGE=stage2 k6 run k6/lab-stage-compare.js   # Watch Stage 2 Hardened Postgres SQL hold 0% overspend!
 *   LAB=lab01 STAGE=stage3 k6 run k6/lab-stage-compare.js   # Watch Stage 3 Redis Lua + Postgres Outbox scale!
 */
const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:4300";
const LAB = (__ENV.LAB || "lab01").toLowerCase();
const STAGE = (__ENV.STAGE || "stage1").toLowerCase();

export const options = {
  vus: Number(__ENV.VUS || 25),
  iterations: Number(__ENV.ITERS || 100),
};

export function setup() {
  http.post(
    `${BASE_URL}/api/reset`,
    JSON.stringify({ limitCents: 10_000, flashSaleStock: 5, totalSeats: 12, connectChatRoom: "drill_room" }),
    { headers: { "Content-Type": "application/json" } }
  );
}

export default function () {
  const idem = `drill_${LAB}_${STAGE}_${__VU}_${__ITER}`;
  const headers = {
    "Content-Type": "application/json",
    "X-Tenant-Id": "tenant_alpha",
    "Idempotency-Key": idem,
  };

  if (LAB === "lab01") {
    const r = http.post(`${BASE_URL}/lab01/${STAGE}/pay`, JSON.stringify({ borrowerId: "borrower_01", amountCents: 2_500 }), { headers });
    check(r, { "lab01 responded": (res) => [200, 402, 429].includes(res.status) });
  } else if (LAB === "lab02") {
    const r = http.get(`${BASE_URL}/lab02/${STAGE}/s/hot`, { redirects: 0 });
    check(r, { "lab02 responded": (res) => [302, 503].includes(res.status) });
  } else if (LAB === "lab03") {
    const r = http.post(
      `${BASE_URL}/lab03/${STAGE}/notify`,
      JSON.stringify({ priority: __ITER % 4 === 0 ? "high" : "normal", recipient: "u@test.com", template: "otp" }),
      { headers }
    );
    check(r, { "lab03 responded": (res) => [200, 202, 502].includes(res.status) });
  } else if (LAB === "lab04") {
    const seats = STAGE === "stage1" && __ITER % 2 === 0 ? (__VU % 2 === 0 ? ["A02", "A01"] : ["A01", "A02"]) : ["A03"];
    const r = http.post(`${BASE_URL}/lab04/${STAGE}/book`, JSON.stringify({ buyerId: `fan_${__VU}_${__ITER}`, seatIds: seats }), { headers });
    check(r, { "lab04 responded": (res) => [200, 201, 409].includes(res.status) });
  } else if (LAB === "lab05") {
    const r = http.post(`${BASE_URL}/lab05/${STAGE}/checkout`, JSON.stringify({ userId: `u_${__VU}`, qty: 1 }), { headers });
    check(r, { "lab05 responded": (res) => [200, 201, 402, 409].includes(res.status) });
  } else if (LAB === "lab06") {
    const r = http.post(`${BASE_URL}/lab06/${STAGE}/messages`, JSON.stringify({ roomId: "drill_room", senderId: "alice", text: "ping" }), { headers });
    check(r, { "lab06 responded": (res) => res.status === 200 });
  } else if (LAB === "lab07") {
    const r = http.post(`${BASE_URL}/lab07/${STAGE}/check`, JSON.stringify({ limitPerWindow: 15, globalCapacity: 100 }), { headers });
    check(r, { "lab07 responded": (res) => [200, 429, 503].includes(res.status) });
  }
}

export function teardown() {
  const snap = http.get(`${BASE_URL}/api/all-snapshots`);
  console.log(`\n=== [${LAB.toUpperCase()} / ${STAGE.toUpperCase()}] REAL POSTGRES + REDIS SNAPSHOT ===`);
  const parsed = JSON.parse(snap.body);
  console.log(JSON.stringify(parsed[LAB] || parsed, null, 2));
}
