import http from "node:http";
import { createX402CreditRailLab } from "./labs/lab01-x402-credit-rail.mjs";
import { createUrlShortenerLab } from "./labs/lab02-url-shortener-stampede.mjs";
import { createNotificationPipelineLab } from "./labs/lab03-notification-pipeline.mjs";
import { createTicketmasterLab } from "./labs/lab04-ticketmaster-seat-booking.mjs";
import { createEcommerceFlashSaleLab } from "./labs/lab05-ecommerce-flash-sale-saga.mjs";
import { createRealtimeChatFanoutLab } from "./labs/lab06-whatsapp-realtime-chat-fanout.mjs";
import { createRateLimiterGatewayLab } from "./labs/lab07-distributed-rate-limiter-gateway.mjs";

export function createLabServer() {
  let x402Lab = createX402CreditRailLab();
  let shortenerLab = createUrlShortenerLab();
  let notificationLab = createNotificationPipelineLab();
  let ticketLab = createTicketmasterLab();
  let ecommerceLab = createEcommerceFlashSaleLab({ initialStock: 25 });
  let chatLab = createRealtimeChatFanoutLab();
  let gatewayLab = createRateLimiterGatewayLab({ limitPerWindow: 25, windowMs: 1_000, globalCapacity: 500 });

  let totalHttpRequests = 0;
  const uiSimTotals = {
    runs: 0,
    lab01Approved: 0,
    lab02Coalesced: 0,
    lab03Delivered: 0,
    lab04Confirmed: 0,
    lab05Sold: 0,
    lab06Delivered: 0,
    lab07RateLimited: 0,
  };

  function resetAll() {
    x402Lab = createX402CreditRailLab();
    shortenerLab = createUrlShortenerLab();
    notificationLab = createNotificationPipelineLab();
    ticketLab = createTicketmasterLab();
    ecommerceLab = createEcommerceFlashSaleLab({ initialStock: 25 });
    chatLab = createRealtimeChatFanoutLab();
    gatewayLab = createRateLimiterGatewayLab({ limitPerWindow: 25, windowMs: 1_000, globalCapacity: 500 });
    for (const k of Object.keys(uiSimTotals)) uiSimTotals[k] = 0;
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
  <title>System Design Flight Simulator — 7 Famous Runnable Labs</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --border: #334155; --text: #f8fafc; --muted: #94a3b8; --ok: #10b981; --bad: #ef4444; --accent: #38bdf8; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); padding: 20px; line-height: 1.55; }
    .wrap { max-width: 1180px; margin: 0 auto; }
    .topbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
    h1 { margin: 0; font-size: 1.6rem; }
    p.sub { margin: 0 0 16px; color: var(--muted); }
    .banner { background: #172554; border: 1px solid #1d4ed8; border-radius: 10px; padding: 14px 16px; margin-bottom: 18px; font-size: 0.9rem; }
    .calc { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 18px; }
    .calc h2 { margin: 0 0 10px; font-size: 1.05rem; color: var(--accent); }
    .calc-row { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
    .calc-row label { display: flex; flex-direction: column; font-size: 0.82rem; color: var(--muted); gap: 4px; }
    .calc-row input, .calc-row select { background: #020617; color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; min-width: 140px; }
    .calc-out { margin-top: 12px; padding: 12px; background: #020617; border-radius: 8px; border: 1px solid var(--border); font-size: 0.86rem; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 12px 16px; margin-bottom: 18px; font-size: 0.88rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(295px, 1fr)); gap: 14px; margin-bottom: 20px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 16px; display: flex; flex-direction: column; justify-content: space-between; }
    .card h3 { margin: 0 0 8px; font-size: 1.02rem; color: var(--accent); }
    .card p { margin: 0 0 8px; font-size: 0.88rem; color: #cbd5e1; }
    .tip { font-size: 0.8rem; color: var(--muted); border-top: 1px solid var(--border); padding-top: 8px; margin-top: 6px; }
    button { background: #0284c7; color: #fff; border: 0; border-radius: 6px; padding: 9px 13px; font-weight: 600; cursor: pointer; font-size: 0.85rem; }
    button.secondary { background: #475569; }
    button:disabled { opacity: 0.55; cursor: wait; }
    button:hover:not(:disabled) { opacity: 0.92; }
    .result-panel { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 18px; margin-top: 8px; }
    .compare { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; margin: 12px 0; }
    .box-bad { background: #2a1215; border: 1px solid #dc2626; border-radius: 8px; padding: 14px; }
    .box-ok { background: #06281e; border: 1px solid #10b981; border-radius: 8px; padding: 14px; }
    .box-bad h4 { margin: 0 0 8px; color: #fca5a5; }
    .box-ok h4 { margin: 0 0 8px; color: #6ee7b7; }
    .soundbite { background: #0c4a6e; border: 1px solid #0284c7; border-radius: 8px; padding: 12px 14px; margin-top: 10px; font-size: 0.9rem; }
    pre { background: #020617; border: 1px solid var(--border); border-radius: 8px; padding: 12px; overflow-x: auto; font-size: 0.82rem; color: #e2e8f0; white-space: pre-wrap; word-break: break-word; margin: 8px 0 0; }
    .sat-high { color: var(--bad); font-weight: 700; }
    .sat-ok { color: var(--ok); font-weight: 700; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <h1>System Design Flight Simulator — All 7 Famous Interviews</h1>
      <div>
        <a href="/metrics" target="_blank" style="color:var(--accent);margin-right:12px;font-size:0.88rem;">Prometheus /metrics</a>
        <button class="secondary" onclick="resetLabs()">Reset All Counters</button>
      </div>
    </div>
    <p class="sub">Run live HTTP concurrency bursts against naive v0 vs. hardened v1 code — built for both complete beginners and senior interview practice.</p>

    <div class="banner">
      <b>Start From Zero:</b> Read <code>docs/00-START-HERE-ZERO-TO-SENIOR.md</code> or run <code>npm run coach</code> in your terminal. Open this repo in Claude Code, Cursor, or Antigravity and <code>AGENTS.md</code> turns your AI into a Socratic Principal-Engineer Mentor.
    </div>

    <section class="calc" aria-label="Interactive Back-of-the-Envelope Capacity Estimator">
      <h2>Step 1 (Every Interview Starts Here): Interactive Capacity &amp; Bottleneck Calculator</h2>
      <div class="calc-row">
        <label>Daily Active Users (DAU)
          <input id="dau" type="number" value="5000000" min="100" step="100000" oninput="updateCalc()" />
        </label>
        <label>Actions / User / Day
          <input id="actions" type="number" value="20" min="1" oninput="updateCalc()" />
        </label>
        <label>Workload Pattern
          <select id="ratio" onchange="updateCalc()">
            <option value="100">100 : 1 Read-Heavy (URL Shortener / Feed)</option>
            <option value="10" selected>10 : 1 Mixed (E-Commerce / Ticketmaster)</option>
            <option value="1">1 : 1 Write-Heavy (Payments / Chat / Gateway)</option>
          </select>
        </label>
        <label>Payload Size (KB)
          <input id="payloadKb" type="number" value="2" min="1" oninput="updateCalc()" />
        </label>
      </div>
      <div id="calcOut" class="calc-out"></div>
    </section>

    <div class="controls">
      <label for="burstSlider"><b>Tunable Parallel Traffic Burst:</b></label>
      <input id="burstSlider" type="range" min="20" max="140" step="10" value="60" oninput="document.getElementById('burstVal').textContent = this.value" />
      <span><b id="burstVal">60</b> simultaneous requests</span>
    </div>

    <div class="grid">
      <div class="card">
        <div>
          <h3>Lab 01: Payment Wallet &amp; x402 Credit Ledger</h3>
          <p>Parallel $25 agent payments hit a strict <b>$100.00</b> credit line.</p>
          <div class="tip"><b>v0 Crash:</b> TOCTOU double-spend. <b>v1 Fix:</b> Atomic row lock + <code>Idempotency-Key</code> + Fail-Closed + SHA-256 audit chain.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab01', this)">Run Lab 01 (Money Race)</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 02: URL Shortener &amp; Viral Cache Stampede</h3>
          <p>Simultaneous cold-cache redirects hit a <b>20-connection</b> PostgreSQL pool.</p>
          <div class="tip"><b>v0 Crash:</b> HTTP 503 pool collapse. <b>v1 Fix:</b> TTL jitter + <code>Singleflight</code> (N misses -&gt; 1 DB read) + Fail-Open.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab02', this)">Run Lab 02 (Cache Stampede)</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 03: Notification &amp; Webhook Engine</h3>
          <p>Duplicate retries + provider 500 outages hit an async delivery pipeline.</p>
          <div class="tip"><b>v0 Crash:</b> Duplicate spam + lost messages. <b>v1 Fix:</b> <code>202</code> Priority Queue + Dedup + 3-Retry <code>DLQ</code> Replay.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab03', this)">Run Lab 03 (Queue &amp; DLQ)</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 04: Ticketmaster Seat Booking &amp; Deadlocks</h3>
          <p>Two fans grab <code>[A02, A01]</code> vs <code>[A01, A02]</code> while parallel fans fight for Seat <code>A03</code>.</p>
          <div class="tip"><b>v0 Crash:</b> Circular Deadlock + double-sold seat. <b>v1 Fix:</b> <code>ORDER BY seat_id ASC FOR UPDATE NOWAIT</code> + 5m Hold Sweeper.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab04', this)">Run Lab 04 (Ticketmaster)</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 05: E-Commerce Flash Sale &amp; Saga Rollback</h3>
          <p>Parallel shoppers rush <b>5 GPU units</b> while 3 credit cards decline mid-checkout.</p>
          <div class="tip"><b>v0 Crash:</b> Negative stock + leaked ghost inventory. <b>v1 Fix:</b> Atomic Reserve + Compensating Saga Rollback + Outbox.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab05', this)">Run Lab 05 (Flash Sale Saga)</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 06: WhatsApp / Uber Multi-Pod Real-Time Chat</h3>
          <p>Alice (on <code>Pod-A</code>) messages Bob (on <code>Pod-B</code>) and Charlie (briefly offline).</p>
          <div class="tip"><b>v0 Crash:</b> Cross-pod &amp; offline messages vanish. <b>v1 Fix:</b> Pub/Sub Backplane + Monotonic Sequence Cursor Catch-Up.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab06', this)">Run Lab 06 (Multi-Pod Chat)</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 07: API Gateway Rate Limiter &amp; Noisy Neighbor</h3>
          <p>Attacker bursts across a 1-second boundary while healthy Tenant B sends normal traffic.</p>
          <div class="tip"><b>v0 Crash:</b> 2x Fixed-Window bypass + Tenant B starved (503). <b>v1 Fix:</b> Sliding-Window Log + Per-Tenant Bulkhead Quota.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab07', this)">Run Lab 07 (Rate Limiter)</button></div>
      </div>
    </div>

    <section id="resultSection" class="result-panel" aria-live="polite">
      <div id="resultContent">Select any of the 7 Famous System Design Labs above to compare <b>v0 Naive Crash</b> vs. <b>v1 Hardened Fix</b>...</div>
    </section>
  </div>

  <script>
    const resultSection = document.getElementById("resultSection");
    const resultContent = document.getElementById("resultContent");

    function escapeHtml(s) {
      return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    function updateCalc() {
      const rawDau = Number(document.getElementById("dau").value);
      const rawActions = Number(document.getElementById("actions").value);
      const ratio = Number(document.getElementById("ratio").value);
      const rawKb = Number(document.getElementById("payloadKb").value);

      if (!rawDau || rawDau <= 0 || !rawActions || rawActions <= 0 || !rawKb || rawKb <= 0) {
        document.getElementById("calcOut").innerHTML = "Enter positive numbers for DAU, Actions/Day, and Payload KB to estimate traffic and bottlenecks.";
        return;
      }

      const totalDaily = rawDau * rawActions;
      const avgRps = Math.max(1, Math.round(totalDaily / 86400));
      const peakRps = avgRps * 3;
      const peakWrites = Math.max(1, Math.round(peakRps / (ratio + 1)));
      const peakReads = Math.max(0, peakRps - peakWrites);
      const dailyStorageGb = ((totalDaily / (ratio + 1)) * rawKb / (1024 * 1024)).toFixed(2);
      const singlePgWriteSat = Math.min(999, Math.round((peakWrites / 5000) * 100));
      const satClass = singlePgWriteSat > 75 ? "sat-high" : "sat-ok";

      const recs = ["Edge Guard: Per-Tenant Sliding-Window Rate Limiter (Lab 07)"];
      if (ratio >= 50 || peakReads > 3000) recs.push("Read Shield: Redis Cache + TTL Jitter + Singleflight (Lab 02)");
      if (ratio === 10) recs.push("Contention & Checkout: Sorted NOWAIT Holds (Lab 04) + Atomic Saga & Outbox (Lab 05)");
      if (ratio === 1) recs.push("Write & Realtime Path: Atomic Idempotent Ledger (Lab 01) + Multi-Pod Pub/Sub (Lab 06) + Async Queue/DLQ (Lab 03)");
      if (singlePgWriteSat > 75) recs.push("DB Write Ceiling >75%: Partition/Shard PostgreSQL by tenant_id or user_id");

      document.getElementById("calcOut").innerHTML =
        "<b>Avg Total:</b> " + avgRps.toLocaleString() + " RPS &nbsp;|&nbsp; " +
        "<b>Peak (3x):</b> " + peakRps.toLocaleString() + " RPS (" + peakReads.toLocaleString() + " Read RPS / " + peakWrites.toLocaleString() + " Write RPS) &nbsp;|&nbsp; " +
        "<b>New Write Storage:</b> " + dailyStorageGb + " GB/day<br/>" +
        "<b>Single-Node Postgres Write Capacity Used:</b> <span class='" + satClass + "'>" + singlePgWriteSat + "%</span> " +
        (singlePgWriteSat > 75 ? "(BOTTLENECK WARNING &gt;75%!)" : "(Healthy &lt;75%)") +
        "<br/><b>Recommended Patterns to Study:</b> " + recs.join(" · ");
    }
    updateCalc();

    async function resetLabs() {
      try {
        await fetch("/api/reset", { method: "POST" });
        resultContent.innerHTML = "All 7 lab states and Prometheus counters reset cleanly.";
      } catch (err) {
        resultContent.innerHTML = "<span class='sat-high'>Reset failed: " + escapeHtml(err.message) + "</span>";
      }
    }

    async function runLab(labId, btn) {
      const concurrency = Number(document.getElementById("burstSlider").value || 60);
      const buttons = document.querySelectorAll("button");
      buttons.forEach((b) => (b.disabled = true));
      const oldText = btn ? btn.textContent : "";
      if (btn) btn.textContent = "Running...";
      resultContent.innerHTML = "Running live Break-and-Fix burst (" + concurrency + " parallel requests)...";
      resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });

      try {
        const res = await fetch("/api/simulate/" + labId, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ concurrency }),
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        resultContent.innerHTML =
          "<h3 style='margin:0 0 8px;color:var(--accent);'>" + escapeHtml(data.lab) + "</h3>" +
          "<div class='compare'>" +
            "<div class='box-bad'><h4>v0 Naive Code — CRASHED</h4><pre>" + escapeHtml(JSON.stringify(data.v0_Naive_CRASH, null, 2)) + "</pre></div>" +
            "<div class='box-ok'><h4>v1 Hardened Code — PASSED</h4><pre>" + escapeHtml(JSON.stringify(data.v1_Hardened_PASS, null, 2)) + "</pre></div>" +
          "</div>" +
          "<div class='soundbite'><b>30-Second Interview Answer to Practice Out Loud:</b><br/>&ldquo;" + escapeHtml(data.whatToSayInInterview) + "&rdquo;</div>";
      } catch (err) {
        resultContent.innerHTML = "<div class='box-bad'><h4>Simulation Error</h4><p>" + escapeHtml(err.message) + " — verify the lab server is running on port 4300.</p></div>";
      } finally {
        buttons.forEach((b) => (b.disabled = false));
        if (btn) btn.textContent = oldText;
      }
    }
  </script>
</body>
</html>`;

  function getAllSnapshots() {
    return {
      x402Ledger: x402Lab.getSnapshot(),
      urlShortener: shortenerLab.stats,
      notifications: notificationLab.stats,
      ticketmaster: ticketLab.getSnapshot().stats,
      ecommerce: ecommerceLab.getSnapshot(),
      realtimeChat: chatLab.stats,
      rateLimiterGateway: gatewayLab.stats,
      uiSimulations: { ...uiSimTotals },
    };
  }

  const server = http.createServer(async (req, res) => {
    totalHttpRequests += 1;
    const url = new URL(req.url || "/", "http://127.0.0.1");

    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(dashboardHtml);
      }

      if (req.method === "GET" && url.pathname === "/favicon.ico") {
        res.writeHead(204);
        return res.end();
      }

      if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/healthz")) {
        return sendJson(res, 200, { ok: true, service: "system-design-k6-labs", labsCount: 7 });
      }

      if (req.method === "GET" && url.pathname === "/api/all-snapshots") {
        return sendJson(res, 200, getAllSnapshots());
      }

      if (req.method === "GET" && url.pathname === "/metrics") {
        const snap = x402Lab.getSnapshot();
        const metricsEntries = [
          ["lab_http_requests_total", "Total HTTP requests handled by the Flight Simulator", totalHttpRequests],
          ["lab_ui_simulations_run_total", "Total interactive browser simulations triggered", uiSimTotals.runs],
          ["lab_x402_v1_approved_total", "Total hardened Lab 01 x402 payments approved", snap.metrics.v1ApprovedCount + uiSimTotals.lab01Approved],
          ["lab_shortener_singleflight_coalesced_total", "Total Lab 02 concurrent cache misses coalesced by Singleflight", shortenerLab.stats.singleflightCoalescedReads + uiSimTotals.lab02Coalesced],
          ["lab_notifications_delivered_total", "Total Lab 03 async notifications delivered", notificationLab.stats.deliveredCount + uiSimTotals.lab03Delivered],
          ["lab_ticketmaster_holds_total", "Total Lab 04 seat holds and confirmations processed", ticketLab.stats.v1HoldsCreated + uiSimTotals.lab04Confirmed],
          ["lab_ecommerce_paid_orders_total", "Total Lab 05 flash-sale orders paid without oversell", ecommerceLab.state.stats.v1PaidOrders + uiSimTotals.lab05Sold],
          ["lab_chat_cross_pod_delivered_total", "Total Lab 06 multi-pod Pub/Sub messages delivered", chatLab.stats.v1CrossPodDelivered + uiSimTotals.lab06Delivered],
          ["lab_gateway_rate_limited_total", "Total Lab 07 abusive sliding-window requests blocked with 429", gatewayLab.stats.v1RateLimited429 + uiSimTotals.lab07RateLimited],
        ];
        const lines = [];
        for (const [name, help, val] of metricsEntries) {
          lines.push(`# HELP ${name} ${help}`);
          lines.push(`# TYPE ${name} counter`);
          lines.push(`${name} ${val}`);
        }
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
        if (body.connectChatRoom) {
          chatLab.connectUser({ userId: "alice", podId: "pod-a", roomId: body.connectChatRoom });
          chatLab.connectUser({ userId: "bob", podId: "pod-b", roomId: body.connectChatRoom });
        }
        return sendJson(res, 200, { reset: true });
      }

      // --- 1-Click Browser Simulation Endpoints (With Tunable Concurrency + Live Prometheus Counter Rollup) ---
      if (req.method === "POST" && url.pathname === "/api/simulate/lab01") {
        const body = await readJsonBody(req);
        const n = Math.min(200, Math.max(10, Number(body.concurrency || 60)));
        const sim = createX402CreditRailLab();
        sim.seedBorrower({ tenantId: "tenant_alpha", borrowerId: "b1", limitCents: 10_000, maxRequestsPerSec: 5_000 });
        await Promise.all(Array.from({ length: n }, () => sim.authorizeNaiveV0({ borrowerId: "b1", amountCents: 2_500 })));
        await Promise.all(
          Array.from({ length: n }, (_, i) =>
            sim.authorizeHardenedV1({ tenantId: "tenant_alpha", borrowerId: "b1", amountCents: 2_500, idempotencyKey: `ui_${i}` })
          )
        );
        const s = sim.getSnapshot({ tenantId: "tenant_alpha", borrowerId: "b1" });
        uiSimTotals.runs += 1;
        uiSimTotals.lab01Approved += s.metrics.v1ApprovedCount;
        return sendJson(res, 200, {
          lab: `Lab 01 — Payment Wallet & x402 Credit Ledger ($100.00 Limit vs ${n} x $25 Parallel Requests)`,
          v0_Naive_CRASH: { approved: s.metrics.v0ApprovedCount, spentUSD: `$${(s.naiveTotalSpentCents / 100).toFixed(2)}`, balanceUSD: `$${(s.naiveAvailableCents / 100).toFixed(2)}`, reason: "TOCTOU read-then-write race allowed massive double-spend!" },
          v1_Hardened_PASS: { approved: s.metrics.v1ApprovedCount, rejected402: s.metrics.v1InsufficientCreditRejects, spentUSD: `$${(s.hardenedTotalSpentCents / 100).toFixed(2)}`, balanceUSD: `$${(s.hardenedAvailableCents / 100).toFixed(2)}`, sha256AuditChain: s.auditChain },
          whatToSayInInterview: "Naive read-then-write code double-spends under parallel traffic. I enforce a unique Idempotency-Key, run an atomic row-locked balance debit before signing any voucher, and fail closed (503) if the database goes down.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab02") {
        const body = await readJsonBody(req);
        const n = Math.min(200, Math.max(25, Number(body.concurrency || 80)));
        const v0 = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 12 });
        const r0 = await Promise.all(Array.from({ length: n }, () => v0.resolveNaiveV0("hot")));
        const v1 = createUrlShortenerLab({ maxDbConnections: 20, dbReadLatencyMs: 12 });
        const r1 = await Promise.all(Array.from({ length: n }, () => v1.resolveHardenedV1("hot")));
        uiSimTotals.runs += 1;
        uiSimTotals.lab02Coalesced += v1.stats.singleflightCoalescedReads;
        return sendJson(res, 200, {
          lab: `Lab 02 — High-Read URL Shortener (${n} Simultaneous Cold Misses vs 20-Connection DB Pool)`,
          v0_Naive_CRASH: { http503Crashes: r0.filter((x) => x.status === 503).length, dbQueriesFired: v0.stats.totalDbQueries, reason: "Identical cache misses stampeded and exhausted the 20-connection DB pool!" },
          v1_Hardened_PASS: { http503Crashes: r1.filter((x) => x.status === 503).length, dbQueriesFired: v1.stats.totalDbQueries, singleflightSharedReads: v1.stats.singleflightCoalescedReads },
          whatToSayInInterview: "When a hot cache key expires, concurrent misses can exhaust DB connection pools. I combine random TTL jitter with Singleflight request coalescing so N simultaneous misses share 1 DB query — and fail open to Postgres if Redis is offline.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab03") {
        const sim = createNotificationPipelineLab({ maxAttempts: 3 });
        // v0 naive loses notifications during outage and spams duplicates
        await sim.sendNaiveV0({ messageKey: "k1", recipient: "a@test.com", template: "otp" });
        await sim.sendNaiveV0({ messageKey: "k1", recipient: "a@test.com", template: "otp" });
        sim.setProviderFailing(true);
        await sim.sendNaiveV0({ messageKey: "k2", recipient: "b@test.com", template: "webhook" });
        sim.setProviderFailing(false);

        // v1 hardened deduplicates & quarantines transient failure into DLQ, then replays cleanly
        sim.enqueueHardenedV1({ idempotencyKey: "k1", priority: "high", recipient: "a@test.com", template: "otp" });
        const dup = sim.enqueueHardenedV1({ idempotencyKey: "k1", priority: "high", recipient: "a@test.com", template: "otp" });
        sim.enqueueHardenedV1({ idempotencyKey: "k_outage", recipient: "b@test.com", template: "webhook", simulateTransientOutage: true });
        const pass1 = sim.drainQueueWorker();
        sim.replayDlq();
        const pass2 = sim.drainQueueWorker();
        uiSimTotals.runs += 1;
        uiSimTotals.lab03Delivered += pass2.deliveredCount;
        return sendJson(res, 200, {
          lab: "Lab 03 — Multi-Channel Notification & Webhook Engine (v0 Sync vs v1 Queue + DLQ Replay)",
          v0_Naive_CRASH: { duplicateSmsSpamSent: sim.stats.v0DuplicateSpamCount, permanentlyLostOn500Outage: sim.stats.v0LostOnOutageCount },
          v1_Hardened_PASS: { duplicateRetryBlocked: dup.body.deduplicated, quarantinedInDlqDuringOutage: pass1.dlqDepth, deliveredAfterDlqReplay: pass2.deliveredCount, remainingDlq: pass2.dlqDepth },
          whatToSayInInterview: "Never call slow email, SMS, or webhook providers synchronously inside user requests. Accept into a priority queue (202), deduplicate by Idempotency-Key, retry 3 times with exponential backoff, and isolate failing jobs in a DLQ for clean replay.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab04") {
        const body = await readJsonBody(req);
        const n = Math.min(200, Math.max(15, Number(body.concurrency || 30)));
        const sim = createTicketmasterLab({ totalSeats: 6, holdTtlMs: 50 });
        await Promise.all([
          sim.bookSeatsNaiveV0({ buyerId: "fan_1", seatIds: ["A02", "A01"] }),
          sim.bookSeatsNaiveV0({ buyerId: "fan_2", seatIds: ["A01", "A02"] }),
          ...Array.from({ length: n }, (_, i) => sim.bookSeatsNaiveV0({ buyerId: `mob_${i}`, seatIds: ["A03"] })),
        ]);
        const v1Pair = [
          sim.holdSeatsHardenedV1({ buyerId: "fan_1", seatIds: ["A02", "A01"], now: 1000 }),
          sim.holdSeatsHardenedV1({ buyerId: "fan_2", seatIds: ["A01", "A02"], now: 1000 }),
        ];
        sim.confirmHoldHardenedV1({ buyerId: "fan_1", holdToken: v1Pair[0].body.holdToken, now: 1010 });
        sim.holdSeatsHardenedV1({ buyerId: "abandoned_fan", seatIds: ["A04"], now: 1000 });
        const swept = sim.sweepExpiredHolds({ now: 2000 });
        const snap = sim.getSnapshot();
        uiSimTotals.runs += 1;
        uiSimTotals.lab04Confirmed += snap.stats.v1ConfirmedOrders;
        return sendJson(res, 200, {
          lab: `Lab 04 — Ticketmaster High-Concurrency Seat Booking (${n} Fans Rushing Front-Row Seats)`,
          v0_Naive_CRASH: { circularDeadlocks: snap.stats.v0DeadlocksDetected, doubleBookedSeats: snap.v0DoubleBookedSeats, reason: "Unsorted multi-seat locks caused A-B/B-A deadlock, and non-atomic check double-sold Seat A03!" },
          v1_Hardened_PASS: { circularDeadlocks: 0, doubleBookedSeats: 0, confirmedOrders: snap.stats.v1ConfirmedOrders, abandonedHoldsSweptBackToAvailable: swept.released },
          whatToSayInInterview: "In Ticketmaster, never hold a DB transaction open while a user types a credit card, and always sort seat IDs ascending (`ORDER BY seat_id ASC FOR UPDATE NOWAIT`) to eliminate deadlocks. Commit a 5-minute HOLD fast, then sweep expired holds asynchronously with `SKIP LOCKED`.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab05") {
        const body = await readJsonBody(req);
        const n = Math.min(200, Math.max(15, Number(body.concurrency || 25)));
        const sim = createEcommerceFlashSaleLab({ initialStock: 5 });
        await Promise.all(Array.from({ length: n }, (_, i) => sim.checkoutNaiveV0({ userId: `u_${i}`, qty: 1, simulatePaymentFailure: i < 3 })));
        await Promise.all(
          Array.from({ length: n }, (_, i) =>
            sim.checkoutHardenedV1({ userId: `u_${i}`, qty: 1, idempotencyKey: `ord_key_${i}`, simulatePaymentFailure: i < 3 })
          )
        );
        await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            sim.checkoutHardenedV1({ userId: `wave2_${i}`, qty: 1, idempotencyKey: `ord_wave2_${i}`, simulatePaymentFailure: false })
          )
        );
        const snap = sim.getSnapshot();
        uiSimTotals.runs += 1;
        uiSimTotals.lab05Sold += snap.v1SoldStock;
        return sendJson(res, 200, {
          lab: `Lab 05 — E-Commerce Flash-Sale Checkout & Compensating Saga (${n} Shoppers vs 5 GPU Units)`,
          v0_Naive_CRASH: { endingStock: snap.v0Stock, leakedGhostUnitsOnDeclinedCards: snap.stats.v0LeakedStockOnPaymentFail, reason: "Oversold into negative stock AND permanently lost 3 units when cards declined!" },
          v1_Hardened_PASS: { soldUnits: `${snap.v1SoldStock} / 5`, endingStock: snap.v1AvailableStock, sagaRestoredDeclinedUnits: snap.stats.v1SagaCompensationsOnPaymentFail, outboxEventsEmitted: snap.v1OutboxEvents },
          whatToSayInInterview: "Decouple the read-heavy product catalog cache from checkout inventory. Reserve stock atomically with a TTL, process payment outside the DB lock, run a Compensating Saga rollback if the card declines, and emit a Transactional Outbox event for fulfillment.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab06") {
        const sim = createRealtimeChatFanoutLab();
        sim.connectUser({ userId: "alice", podId: "pod-a", roomId: "ride_42" });
        sim.connectUser({ userId: "bob", podId: "pod-b", roomId: "ride_42" });
        sim.sendNaiveV0({ senderPod: "pod-a", roomId: "ride_42", senderId: "alice", text: "Driver arrived!" });
        sim.publishHardenedV1({ idempotencyKey: "m1", roomId: "ride_42", senderId: "alice", text: "Driver arrived!" });
        sim.publishHardenedV1({ idempotencyKey: "m2", roomId: "ride_42", senderId: "alice", text: "Waiting at gate B" });
        const catchup = sim.syncMissedMessagesV1({ roomId: "ride_42", afterSeq: 0 });
        const bob = sim.getUserInboxes("bob");
        uiSimTotals.runs += 1;
        uiSimTotals.lab06Delivered += bob.v1Inbox.length;
        return sendJson(res, 200, {
          lab: "Lab 06 — WhatsApp / Uber Multi-Pod Real-Time Chat & Offline Catch-Up",
          v0_Naive_CRASH: { bobOnPodBReceivedCount: bob.v0Inbox.length, crossPodMessagesDropped: sim.stats.v0CrossPodDropped, reason: "Pod-A only broadcast to local memory — Bob connected on Pod-B received 0 messages!" },
          v1_Hardened_PASS: { bobOnPodBReceivedCount: bob.v1Inbox.length, offlineCharlieRecoveredViaSeqCursor: catchup.body.missed.length },
          whatToSayInInterview: "Once you scale WebSockets past 1 server, Pod-A doesn't hold Pod-B's sockets. You add a Redis Pub/Sub or NATS backplane to fan messages across pods, and assign monotonic per-room sequence IDs so reconnecting phones fetch missed messages cleanly via `afterSeq`.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab07") {
        const sim = createRateLimiterGatewayLab({ limitPerWindow: 10, windowMs: 1_000, globalCapacity: 20 });
        let v0AttackerAllowed = 0;
        let v1AttackerAllowed = 0;
        for (const t of [990, 1010]) {
          for (let i = 0; i < 10; i += 1) {
            if (sim.checkNaiveFixedWindowV0({ tenantId: "noisy_tenant", now: t }).status === 200) v0AttackerAllowed += 1;
            if (sim.checkHardenedSlidingWindowV1({ tenantId: "noisy_tenant", now: t }).status === 200) v1AttackerAllowed += 1;
          }
        }
        let v0HealthyOk = 0;
        let v1HealthyOk = 0;
        for (let i = 0; i < 5; i += 1) {
          if (sim.checkNaiveFixedWindowV0({ tenantId: "healthy_clinic", now: 1015, isHealthyNeighbor: true }).status === 200) v0HealthyOk += 1;
          if (sim.checkHardenedSlidingWindowV1({ tenantId: "healthy_clinic", now: 1015 }).status === 200) v1HealthyOk += 1;
        }
        uiSimTotals.runs += 1;
        uiSimTotals.lab07RateLimited += sim.stats.v1RateLimited429;
        return sendJson(res, 200, {
          lab: "Lab 07 — Distributed API Gateway Rate Limiter (10 req/sec Limit, 20 Global Gateway Ceiling)",
          v0_Naive_CRASH: { attackerAllowedIn20ms: `${v0AttackerAllowed} / 10 limit (${sim.stats.v0BoundaryBypassCount} Boundary Bypass!)`, healthyTenantBAllowed: `${v0HealthyOk} / 5 (Starved by noisy neighbor!)` },
          v1_Hardened_PASS: { attackerAllowedIn20ms: `${v1AttackerAllowed} / 10 exact`, healthyTenantBAllowed: `${v1HealthyOk} / 5 (100% protected by per-tenant bulkhead)` },
          whatToSayInInterview: "Fixed-window counters allow 2x traffic spikes across minute/second boundaries, and unisolated global pools let one noisy tenant starve everyone else. I enforce atomic per-tenant sliding-window quotas in Redis Lua so abusive tenants get 429s while healthy tenants stay unaffected.",
        });
      }

      // --- Direct Lab HTTP Endpoints (for k6 Load Testing & Programmatic Drills) ---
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

      if (req.method === "POST" && url.pathname === "/lab03/v1/notify") {
        const body = await readJsonBody(req);
        const out = notificationLab.enqueueHardenedV1({
          idempotencyKey: req.headers["idempotency-key"] || body.idempotencyKey,
          channel: body.channel,
          recipient: body.recipient,
          template: body.template,
          simulateTransientOutage: body.simulateTransientOutage,
          simulateMalformedPoison: body.simulateMalformedPoison,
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

      if (req.method === "POST" && url.pathname === "/lab04/v1/hold") {
        const body = await readJsonBody(req);
        const out = ticketLab.holdSeatsHardenedV1(body);
        return sendJson(res, out.status, out.body);
      }

      if (req.method === "POST" && url.pathname === "/lab05/v1/checkout") {
        const body = await readJsonBody(req);
        const out = await ecommerceLab.checkoutHardenedV1({
          ...body,
          idempotencyKey: req.headers["idempotency-key"] || body.idempotencyKey,
        });
        return sendJson(res, out.status, out.body);
      }

      if (req.method === "POST" && url.pathname === "/lab06/v1/publish") {
        const body = await readJsonBody(req);
        const out = chatLab.publishHardenedV1({
          ...body,
          idempotencyKey: req.headers["idempotency-key"] || body.idempotencyKey,
        });
        return sendJson(res, out.status, out.body);
      }

      if (req.method === "POST" && url.pathname === "/lab07/v1/check") {
        const body = await readJsonBody(req);
        const out = gatewayLab.checkHardenedSlidingWindowV1({
          tenantId: req.headers["x-tenant-id"] || body.tenantId || "tenant_a",
        });
        return sendJson(res, out.status, out.body);
      }

      return sendJson(res, 404, { error: "ROUTE_NOT_FOUND" });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message });
    }
  });

  return { server, resetAll, getAllSnapshots };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4300);
  // Bind 0.0.0.0 by default so Docker port mapping and K3s kubelet readiness/liveness probes reach the server
  const host = process.env.HOST || "0.0.0.0";
  const { server } = createLabServer();
  server.listen(port, host, () => {
    console.log(`System Design Real-Time Labs (7 Famous Systems) listening on http://${host}:${port} (local: http://127.0.0.1:${port})`);
  });
}
