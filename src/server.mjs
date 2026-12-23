import http from "node:http";
import { createX402CreditRailLab } from "./labs/lab01-x402-credit-rail.mjs";
import { createUrlShortenerLab } from "./labs/lab02-url-shortener-stampede.mjs";
import { createNotificationPipelineLab } from "./labs/lab03-notification-pipeline.mjs";

export function createLabServer() {
  let x402Lab = createX402CreditRailLab();
  let shortenerLab = createUrlShortenerLab();
  let notificationLab = createNotificationPipelineLab();
  let totalHttpRequests = 0;

  function resetAll() {
    x402Lab = createX402CreditRailLab();
    shortenerLab = createUrlShortenerLab();
    notificationLab = createNotificationPipelineLab();
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        if (chunks.length === 0) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (err) {
          reject(err);
        }
      });
      req.on("error", reject);
    });
  }

  function sendJson(res, status, payload, extraHeaders = {}) {
    const raw = JSON.stringify(payload);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(raw),
      ...extraHeaders,
    });
    res.end(raw);
  }

  const dashboardHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>System Design Flight Simulator (Zero to Senior)</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --border: #334155; --text: #f8fafc; --muted: #94a3b8; --ok: #10b981; --bad: #ef4444; --accent: #38bdf8; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); padding: 24px; line-height: 1.55; }
    .wrap { max-width: 1120px; margin: 0 auto; }
    h1 { margin: 0 0 6px; font-size: 1.7rem; }
    p.sub { margin: 0 0 18px; color: var(--muted); }
    .banner { background: #172554; border: 1px solid #1d4ed8; border-radius: 10px; padding: 14px 16px; margin-bottom: 20px; font-size: 0.92rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); gap: 16px; margin-bottom: 20px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 18px; display: flex; flex-direction: column; justify-content: space-between; }
    .card h2 { margin: 0 0 8px; font-size: 1.08rem; color: var(--accent); }
    .card p { margin: 0 0 10px; font-size: 0.9rem; color: #cbd5e1; }
    .tip { font-size: 0.82rem; color: var(--muted); border-top: 1px solid var(--border); padding-top: 8px; margin-top: 8px; }
    button { background: #0284c7; color: #fff; border: 0; border-radius: 6px; padding: 10px 14px; font-weight: 600; cursor: pointer; margin-right: 8px; margin-top: 8px; }
    button.secondary { background: #475569; }
    button:hover { opacity: 0.92; }
    pre { background: #020617; border: 1px solid var(--border); border-radius: 8px; padding: 16px; overflow-x: auto; font-size: 0.85rem; color: #e2e8f0; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>System Design Flight Simulator (Beginner to Senior)</h1>
    <p class="sub">Don't memorize boxes — pull a lever below, watch naive v0 crash under concurrent load, and inspect how hardened v1 fixes it.</p>
    <div class="banner">
      <b>New to System Design?</b> Read <code>docs/00-START-HERE-ZERO-TO-SENIOR.md</code>, run <code>npm run coach</code> in your terminal, or open this repo in your AI editor (<code>AGENTS.md</code> turns your AI into a Socratic Principal-Engineer Mentor).
    </div>
    <div class="grid">
      <div class="card">
        <div>
          <h2>Lesson 1: Money &amp; Race Conditions (Fail-Closed)</h2>
          <p>Fires <b>60 parallel $25 AI-agent payments</b> ($1,500 demand) against a strict <b>$100.00</b> credit line.</p>
          <div class="tip"><b>Teaches:</b> TOCTOU double-spend, <code>Idempotency-Key</code>, atomic row locks, Ed25519 vouchers &amp; SHA-256 audit chains.</div>
        </div>
        <div>
          <button onclick="runX402Simulation()">Simulate 60x Money Race</button>
        </div>
      </div>
      <div class="card">
        <div>
          <h2>Lesson 2: Read Storm &amp; Cache Stampede (Fail-Open)</h2>
          <p>Fires <b>80 simultaneous cold-cache redirects</b> at a viral short URL backed by a <b>20-connection</b> DB pool.</p>
          <div class="tip"><b>Teaches:</b> DB pool exhaustion (503), TTL jitter, and <code>Singleflight</code> request coalescing (80 misses -&gt; 1 DB read).</div>
        </div>
        <div>
          <button onclick="runStampedeSimulation()">Simulate 80x Cache Stampede</button>
        </div>
      </div>
      <div class="card">
        <div>
          <h2>Lesson 3: Async Queues &amp; Dead-Letter Replay</h2>
          <p>Sends duplicate webhook retries + a failing poison job into an async notification pipeline.</p>
          <div class="tip"><b>Teaches:</b> <code>202 Accepted</code> decoupling, producer dedup, 3-retry backoff &amp; DLQ recovery.</div>
        </div>
        <div>
          <button onclick="runDlqSimulation()">Simulate Queue + DLQ Replay</button>
          <button class="secondary" onclick="resetLabs()">Reset All</button>
        </div>
      </div>
    </div>
    <pre id="out">Click any Lesson button above to run a live Break-and-Fix simulation...</pre>
  </div>
  <script>
    const out = document.getElementById("out");
    async function resetLabs() {
      await fetch("/api/reset", { method: "POST" });
      out.textContent = "All lab state reset cleanly.";
    }
    async function runX402Simulation() {
      await fetch("/api/reset", { method: "POST" });
      out.textContent = "Firing 60 parallel $25.00 requests at v0 Naive and v1 Hardened...";
      const v0Calls = Array.from({ length: 60 }, () =>
        fetch("/lab01/v0/authorize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amountCents: 2500 }) }).then(r => r.json())
      );
      const v1Calls = Array.from({ length: 60 }, (_, idx) =>
        fetch("/lab01/v1/authorize", {
          method: "POST",
          headers: { "content-type": "application/json", "x-tenant-id": "tenant_alpha", "idempotency-key": "burst_key_" + idx },
          body: JSON.stringify({ amountCents: 2500, merchant: "0xMerchantDataApi" })
        }).then(r => r.json())
      );
      await Promise.all([...v0Calls, ...v1Calls]);
      const snap = await fetch("/lab01/snapshot").then(r => r.json());
      out.textContent = JSON.stringify({
        lesson: "Lesson 1 — Money, Race Conditions & Fail-Closed Ledger",
        creditLimit: "$100.00 (max 4 x $25 approvals allowed)",
        v0_Naive_CRASH: {
          approvedCount: snap.metrics.v0ApprovedCount,
          totalSpentUSD: "$" + (snap.naiveTotalSpentCents / 100).toFixed(2),
          balanceAfterUSD: "$" + (snap.naiveAvailableCents / 100).toFixed(2),
          whyItBroke: "All 60 parallel requests read $100 before any write finished (TOCTOU race condition)!"
        },
        v1_Hardened_PASS: {
          approvedCount: snap.metrics.v1ApprovedCount,
          rejectedOverLimit402: snap.metrics.v1InsufficientCreditRejects,
          totalSpentUSD: "$" + (snap.hardenedTotalSpentCents / 100).toFixed(2),
          balanceAfterUSD: "$" + (snap.hardenedAvailableCents / 100).toFixed(2),
          sha256AuditChain: snap.auditChain
        },
        whatToSayInInterview: "Naive read-then-write code double-spends under parallel traffic. I enforce a unique Idempotency-Key, run an atomic row-locked balance debit before issuing any payment voucher, and fail closed (503) if the database is unreachable."
      }, null, 2);
    }
    async function runStampedeSimulation() {
      await fetch("/api/reset", { method: "POST" });
      out.textContent = "Firing 80 simultaneous cold-cache redirects...";
      const v0 = await Promise.all(Array.from({ length: 80 }, () => fetch("/lab02/v0/s/hot", { redirect: "manual" }).then(r => r.status)));
      await fetch("/api/reset", { method: "POST" });
      const v1 = await Promise.all(Array.from({ length: 80 }, () => fetch("/lab02/v1/s/hot", { redirect: "manual" }).then(r => r.status)));
      const stats = await fetch("/lab02/stats").then(r => r.json());
      out.textContent = JSON.stringify({
        lesson: "Lesson 2 — Read Storms, DB Connection Pools & Singleflight",
        dbConnectionPoolLimit: 20,
        v0_Naive_CRASH: {
          http503Failures: v0.filter(s => s === 503).length + " / 80 failed!",
          whyItBroke: "80 simultaneous cache misses stampeded the 20-connection database pool."
        },
        v1_Hardened_PASS: {
          http503Failures: v1.filter(s => s === 503).length + " / 80 failed",
          totalDbQueriesFired: stats.totalDbQueries,
          singleflightSharedReads: stats.singleflightCoalescedReads
        },
        whatToSayInInterview: "When a hot cache key expires, hundreds of concurrent misses can exhaust DB connection pools. I add random TTL jitter and Singleflight request coalescing so 80 concurrent misses share 1 single DB query — and fail open to Postgres if Redis goes down."
      }, null, 2);
    }
    async function runDlqSimulation() {
      await fetch("/api/reset", { method: "POST" });
      await fetch("/lab03/v1/notify", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": "welcome_1" }, body: JSON.stringify({ recipient: "user@example.com", template: "receipt" }) });
      const dup = await fetch("/lab03/v1/notify", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": "welcome_1" }, body: JSON.stringify({ recipient: "user@example.com", template: "receipt" }) }).then(r => r.json());
      await fetch("/lab03/v1/notify", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": "poison_99" }, body: JSON.stringify({ recipient: "ops@example.com", template: "alert", simulatePoison: true }) });
      const pass1 = await fetch("/lab03/v1/drain", { method: "POST" }).then(r => r.json());
      await fetch("/lab03/v1/replay-dlq", { method: "POST" });
      const pass2 = await fetch("/lab03/v1/drain", { method: "POST" }).then(r => r.json());
      out.textContent = JSON.stringify({
        lesson: "Lesson 3 — Async Queues, Deduplication & Dead-Letter Queue (DLQ) Replay",
        duplicateRetryBlocked: dup.deduplicated,
        afterOutagePass1: pass1,
        afterDlqReplayPass2: pass2,
        whatToSayInInterview: "Never block user HTTP requests on slow third-party email or webhook providers. Accept into a queue (202), deduplicate by Idempotency-Key, retry 3 times with backoff, and isolate failing jobs in a DLQ so we can replay them cleanly once the provider recovers."
      }, null, 2);
    }
  </script>
</body>
</html>`;

  const server = http.createServer(async (req, res) => {
    totalHttpRequests += 1;
    const url = new URL(req.url || "/", "http://127.0.0.1");

    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(dashboardHtml);
      }

      if (req.method === "GET" && url.pathname === "/health") {
        return sendJson(res, 200, { ok: true, service: "system-design-k6-labs" });
      }

      if (req.method === "GET" && url.pathname === "/metrics") {
        const snap = x402Lab.getSnapshot();
        const lines = [
          `# HELP lab_http_requests_total Total HTTP requests handled`,
          `# TYPE lab_http_requests_total counter`,
          `lab_http_requests_total ${totalHttpRequests}`,
          `lab_x402_v1_approved_total ${snap.metrics.v1ApprovedCount}`,
          `lab_x402_v1_idempotent_hits_total ${snap.metrics.v1IdempotentHits}`,
          `lab_x402_v1_insufficient_credit_total ${snap.metrics.v1InsufficientCreditRejects}`,
          `lab_shortener_singleflight_coalesced_total ${shortenerLab.stats.singleflightCoalescedReads}`,
          `lab_shortener_cache_hits_total ${shortenerLab.stats.cacheHits}`,
          `lab_notifications_delivered_total ${notificationLab.stats.deliveredCount}`,
          `lab_notifications_dlq_total ${notificationLab.stats.dlqCount}`,
        ];
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
        return res.end(lines.join("\n") + "\n");
      }

      if (req.method === "POST" && url.pathname === "/api/reset") {
        const body = await readJsonBody(req);
        resetAll();
        if (body.limitCents) {
          x402Lab.seedBorrower({
            tenantId: body.tenantId || "tenant_alpha",
            borrowerId: body.borrowerId || "borrower_01",
            limitCents: body.limitCents,
            maxPerTxCents: body.maxPerTxCents || 5_000,
            maxRequestsPerSec: body.maxRequestsPerSec || 10_000,
          });
        }
        return sendJson(res, 200, { reset: true });
      }

      // --- Lab 01: x402 Credit Rail ---
      if (req.method === "POST" && url.pathname === "/lab01/v0/authorize") {
        const body = await readJsonBody(req);
        const out = await x402Lab.authorizeNaiveV0(body);
        return sendJson(res, out.status, out.body);
      }

      if (req.method === "POST" && url.pathname === "/lab01/v1/authorize") {
        const body = await readJsonBody(req);
        const out = await x402Lab.authorizeHardenedV1({
          tenantId: req.headers["x-tenant-id"] || body.tenantId,
          idempotencyKey: req.headers["idempotency-key"] || body.idempotencyKey,
          agentId: body.agentId,
          borrowerId: body.borrowerId,
          merchant: body.merchant,
          amountCents: body.amountCents,
          nonce: body.nonce,
          retryCount: body.retryCount,
        });
        return sendJson(res, out.status, out.body);
      }

      if (req.method === "GET" && url.pathname === "/lab01/merchant/data") {
        const out = x402Lab.handleMerchantRequest({
          paymentHeader: req.headers["x-payment"],
          requiredCents: Number(url.searchParams.get("priceCents") || 2_500),
        });
        return sendJson(res, out.status, out.body);
      }

      if (req.method === "POST" && url.pathname === "/lab01/settle-batch") {
        return sendJson(res, 200, x402Lab.settleCapturedVouchersBatch());
      }

      if (req.method === "GET" && url.pathname === "/lab01/snapshot") {
        return sendJson(
          res,
          200,
          x402Lab.getSnapshot({
            tenantId: url.searchParams.get("tenantId") || "tenant_alpha",
            borrowerId: url.searchParams.get("borrowerId") || "borrower_01",
          })
        );
      }

      // --- Lab 02: URL Shortener ---
      if (req.method === "GET" && url.pathname.startsWith("/lab02/v0/s/")) {
        const code = url.pathname.replace("/lab02/v0/s/", "");
        const out = await shortenerLab.resolveNaiveV0(code);
        return sendJson(res, out.status, out.body, out.location ? { location: out.location } : {});
      }

      if (req.method === "GET" && url.pathname.startsWith("/lab02/v1/s/")) {
        const code = url.pathname.replace("/lab02/v1/s/", "");
        const out = await shortenerLab.resolveHardenedV1(code);
        return sendJson(res, out.status, out.body, out.location ? { location: out.location } : {});
      }

      if (req.method === "GET" && url.pathname === "/lab02/stats") {
        return sendJson(res, 200, shortenerLab.stats);
      }

      // --- Lab 03: Notification Pipeline ---
      if (req.method === "POST" && url.pathname === "/lab03/v1/notify") {
        const body = await readJsonBody(req);
        const out = notificationLab.enqueueHardenedV1({
          idempotencyKey: req.headers["idempotency-key"] || body.idempotencyKey,
          channel: body.channel,
          recipient: body.recipient,
          template: body.template,
          simulatePoison: body.simulatePoison,
        });
        return sendJson(res, out.status, out.body);
      }

      if (req.method === "POST" && url.pathname === "/lab03/v1/drain") {
        return sendJson(res, 200, notificationLab.drainQueueWorker());
      }

      if (req.method === "POST" && url.pathname === "/lab03/v1/replay-dlq") {
        return sendJson(res, 200, notificationLab.replayDlq());
      }

      return sendJson(res, 404, { error: "ROUTE_NOT_FOUND" });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message });
    }
  });

  return { server, resetAll };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4300);
  const { server } = createLabServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(`System Design Real-Time Labs listening on http://127.0.0.1:${port}`);
  });
}
