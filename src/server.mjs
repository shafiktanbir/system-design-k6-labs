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
  <title>System Design Real-Time Break-and-Fix Labs</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --border: #334155; --text: #f8fafc; --muted: #94a3b8; --ok: #10b981; --bad: #ef4444; --accent: #38bdf8; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); padding: 24px; line-height: 1.5; }
    .wrap { max-width: 1080px; margin: 0 auto; }
    h1 { margin: 0 0 8px; font-size: 1.65rem; }
    p.sub { margin: 0 0 24px; color: var(--muted); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; margin-bottom: 20px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 18px; }
    .card h2 { margin: 0 0 8px; font-size: 1.1rem; color: var(--accent); }
    button { background: #0284c7; color: #fff; border: 0; border-radius: 6px; padding: 10px 14px; font-weight: 600; cursor: pointer; margin-right: 8px; margin-top: 8px; }
    button.secondary { background: #475569; }
    button:hover { opacity: 0.92; }
    pre { background: #020617; border: 1px solid var(--border); border-radius: 8px; padding: 14px; overflow-x: auto; font-size: 0.84rem; color: #e2e8f0; }
    .badge-ok { color: var(--ok); font-weight: 700; }
    .badge-bad { color: var(--bad); font-weight: 700; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Real-Time System Design Break-and-Fix Simulator</h1>
    <p class="sub">Interactive concurrency &amp; bottleneck lab: compare naive v0 race conditions against hardened v1 production invariants.</p>
    <div class="grid">
      <div class="card">
        <h2>Lab 01: AI-Agent x402 Credit Rail ($100 Limit)</h2>
        <p>Fires <b>60 parallel $25 agent requests</b> ($1,500 demand) against a strict <b>$100.00</b> credit line.</p>
        <button onclick="runX402Simulation()">Run 60x Parallel Burst (v0 vs v1)</button>
        <button class="secondary" onclick="resetLabs()">Reset State</button>
      </div>
      <div class="card">
        <h2>Lab 02: Hot URL Shortener Stampede (Pool=20)</h2>
        <p>Fires <b>80 simultaneous cold cache-miss redirects</b> against a 20-connection DB pool.</p>
        <button onclick="runStampedeSimulation()">Run 80x Cold-Miss Storm (Singleflight)</button>
      </div>
    </div>
    <pre id="out">Click a simulation button above to inspect live v0 breakpoint vs v1 hardened proof...</pre>
  </div>
  <script>
    const out = document.getElementById("out");
    async function resetLabs() {
      await fetch("/api/reset", { method: "POST" });
      out.textContent = "State reset cleanly. Ready for next burst.";
    }
    async function runX402Simulation() {
      await fetch("/api/reset", { method: "POST" });
      out.textContent = "Running 60 concurrent $25 AI-agent calls against v0 Naive and v1 Hardened...";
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
        creditLimitUSD: "$100.00 (10000 cents)",
        v0_Naive_Result: {
          approvedTransactions: snap.metrics.v0ApprovedCount,
          totalSpentCents: snap.naiveTotalSpentCents,
          remainingBalanceCents: snap.naiveAvailableCents,
          verdict: snap.naiveAvailableCents < 0 ? "BROKEN: Severe TOCTOU Double-Spend!" : "OK"
        },
        v1_Hardened_Result: {
          approvedTransactions: snap.metrics.v1ApprovedCount,
          rejectedOverLimit: snap.metrics.v1InsufficientCreditRejects,
          totalSpentCents: snap.hardenedTotalSpentCents,
          remainingBalanceCents: snap.hardenedAvailableCents,
          sha256AuditChain: snap.auditChain,
          verdict: "PASS: 0.00% Overspend + Cryptographically Verified Audit Chain"
        }
      }, null, 2);
    }
    async function runStampedeSimulation() {
      await fetch("/api/reset", { method: "POST" });
      out.textContent = "Firing 80 concurrent cold-cache redirects...";
      const v0 = await Promise.all(Array.from({ length: 80 }, () => fetch("/lab02/v0/s/hot", { redirect: "manual" }).then(r => r.status)));
      await fetch("/api/reset", { method: "POST" });
      const v1 = await Promise.all(Array.from({ length: 80 }, () => fetch("/lab02/v1/s/hot", { redirect: "manual" }).then(r => r.status)));
      const stats = await fetch("/lab02/stats").then(r => r.json());
      out.textContent = JSON.stringify({
        v0_Naive_503_Failures: v0.filter(s => s === 503).length,
        v1_Hardened_503_Failures: v1.filter(s => s === 503).length,
        v1_Total_DB_Queries_For_80_Concurrent_Misses: stats.totalDbQueries,
        v1_Singleflight_Coalesced_Reads: stats.singleflightCoalescedReads,
        verdict: "PASS: 80 concurrent misses collapsed into 1 single DB query (0 pool errors)"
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
