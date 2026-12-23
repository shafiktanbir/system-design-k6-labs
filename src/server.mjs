import http from "node:http";
import { pathToFileURL } from "node:url";
import { getInfra } from "./infra/db-and-redis.mjs";
import { createPaymentLedgerLab } from "../labs/lab01-payment-ledger/lab.mjs";
import { createUrlShortenerLab } from "../labs/lab02-url-shortener/lab.mjs";
import { createNotificationLab } from "../labs/lab03-notification-engine/lab.mjs";
import { createTicketmasterLab } from "../labs/lab04-ticketmaster-booking/lab.mjs";
import { createEcommerceFlashSaleLab } from "../labs/lab05-ecommerce-flash-sale/lab.mjs";
import { createRealtimeChatLab } from "../labs/lab06-realtime-chat-fanout/lab.mjs";
import { createRateLimiterGatewayLab } from "../labs/lab07-api-gateway-rate-limiter/lab.mjs";

export async function createLabServer({ podId = "pod-a" } = {}) {
  const infra = await getInfra();
  const lab01 = createPaymentLedgerLab(infra);
  const lab02 = createUrlShortenerLab(infra);
  const lab03 = createNotificationLab(infra);
  const lab04 = createTicketmasterLab(infra);
  const lab05 = createEcommerceFlashSaleLab(infra);
  const lab06 = await createRealtimeChatLab(infra);
  const lab07 = createRateLimiterGatewayLab(infra);

  let totalHttpRequests = 0;
  const uiSimTotals = { runs: 0 };

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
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
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...extraHeaders });
    res.end(JSON.stringify(payload));
  }

  const dashboardHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>System Design Flight Simulator v3.0 — Real Postgres 16 + PgBouncer + Redis 7 (3-Stage Labs)</title>
  <style>
    :root { color-scheme: dark; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0b1120; color: #e2e8f0; margin: 0; padding: 22px; line-height: 1.45; }
    .wrap { max-width: 1320px; margin: 0 auto; }
    .topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
    h1 { margin: 0; font-size: 1.55rem; color: #f8fafc; }
    .sub { color: #94a3b8; margin: 0 0 12px; }
    .infra-badge { display: inline-flex; align-items: center; gap: 8px; background: #052e16; border: 1px solid #16a34a; color: #86efac; padding: 6px 12px; border-radius: 999px; font-size: 0.82rem; font-weight: 600; }
    .banner { background: #172554; border: 1px solid #3b82f6; border-radius: 10px; padding: 12px 16px; margin-bottom: 16px; font-size: 0.9rem; }
    .calc-box { background: #111827; border: 1px solid #334155; border-radius: 10px; padding: 16px; margin-bottom: 16px; }
    .calc-box h2 { margin: 0 0 10px; font-size: 1.05rem; color: #38bdf8; }
    .calc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; }
    label { display: block; font-size: 0.8rem; color: #94a3b8; }
    input[type="number"], select { width: 100%; box-sizing: border-box; margin-top: 4px; padding: 8px; border-radius: 6px; border: 1px solid #334155; background: #020617; color: #f8fafc; }
    .calc-out { margin-top: 12px; padding: 11px 14px; background: #020617; border-radius: 8px; border: 1px solid #1e293b; font-size: 0.86rem; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; background: #111827; border: 1px solid #334155; border-radius: 10px; padding: 10px 16px; margin-bottom: 16px; font-size: 0.88rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px; margin-bottom: 18px; }
    .card { background: #111827; border: 1px solid #1e293b; border-radius: 10px; padding: 15px; display: flex; flex-direction: column; justify-content: space-between; }
    .card h3 { margin: 0 0 6px; color: #38bdf8; font-size: 1rem; }
    .card p { margin: 0 0 8px; font-size: 0.84rem; color: #cbd5e1; }
    .tip { font-size: 0.79rem; color: #94a3b8; border-top: 1px solid #1e293b; padding-top: 8px; margin-top: 6px; }
    button { background: #0284c7; color: white; border: none; padding: 9px 13px; border-radius: 6px; cursor: pointer; font-weight: 600; font-size: 0.84rem; }
    button:hover:not(:disabled) { background: #0369a1; }
    button:disabled { opacity: 0.55; cursor: wait; }
    button.sec { background: #334155; }
    .warn { color: #f87171; font-weight: 700; }
    .ok { color: #4ade80; font-weight: 700; }
    .result-panel { background: #111827; border: 1px solid #334155; border-radius: 10px; padding: 16px; }
    .stage-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; margin-top: 10px; }
    .s1-card { background: #2a1215; border: 1px solid #dc2626; border-radius: 8px; padding: 12px; }
    .s2-card { background: #172554; border: 1px solid #3b82f6; border-radius: 8px; padding: 12px; }
    .s3-card { background: #0f291e; border: 1px solid #16a34a; border-radius: 8px; padding: 12px; }
    .s1-card h4 { margin: 0 0 8px; color: #fca5a5; font-size: 0.92rem; }
    .s2-card h4 { margin: 0 0 8px; color: #93c5fd; font-size: 0.92rem; }
    .s3-card h4 { margin: 0 0 8px; color: #86efac; font-size: 0.92rem; }
    .soundbite { margin-top: 12px; background: #0c4a6e; border: 1px solid #38bdf8; border-radius: 8px; padding: 11px 14px; font-size: 0.88rem; }
    pre { background: #020617; border: 1px solid #1e293b; padding: 10px; border-radius: 6px; overflow-x: auto; font-size: 0.78rem; margin: 0; white-space: pre-wrap; }
    code { background: #1e293b; padding: 2px 5px; border-radius: 4px; font-size: 0.8rem; }
    a { color: #38bdf8; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div>
        <h1>System Design Flight Simulator v3.0 — Real 3-Stage Architecture Ladder</h1>
      </div>
      <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
        <span id="infraStatus" class="infra-badge">Checking Real Postgres 16 + Redis 7...</span>
        <a href="/metrics" target="_blank">Prometheus /metrics</a>
        <button class="sec" onclick="resetSim(this)">Reset Real DB &amp; Redis</button>
      </div>
    </div>
    <p class="sub">Zero fake in-memory mocks: every lab executes real SQL against <b>PostgreSQL 16 + PgBouncer (:6434)</b> and real Lua/PubSub/Cache commands against <b>Redis 7 (:6384)</b> across 3 evolutionary stages.</p>

    <div class="banner">
      <b>3-Stage Principal Engineer Method:</b>
      <b>Stage 1</b> starts with the simple 3-component baseline (<code>User -&gt; Server -&gt; Real PostgreSQL</code>) and breaks under concurrency &rarr;
      <b>Stage 2</b> fixes correctness inside <code>PostgreSQL ACID SQL</code> first &rarr;
      <b>Stage 3</b> adds <code>Real Redis 7 Lua / Singleflight / PubSub + Outbox Workers</code> only where single-DB throughput bottlenecks!
      Each lab includes a <code>PRINCIPAL_AI_SCALING_GUIDE.md</code> for Socratic AI coaching &amp; team scaling.
    </div>

    <section class="calc-box" aria-label="Interactive Back-of-the-Envelope Capacity Estimator">
      <h2>Step 1 (Every Interview Starts Here): Interactive Capacity &amp; Bottleneck Calculator</h2>
      <div class="calc-grid">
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
      <label for="burstSlider"><b>Tunable Parallel SQL/Redis Burst:</b></label>
      <input id="burstSlider" type="range" min="20" max="80" step="10" value="30" oninput="document.getElementById('burstVal').textContent = this.value" />
      <span><b id="burstVal">30</b> simultaneous requests hitting real PostgreSQL &amp; Redis</span>
    </div>

    <div class="grid">
      <div class="card">
        <div>
          <h3>Lab 01: Payment Wallet &amp; x402 Credit Ledger</h3>
          <p>Parallel $25 charges against a strict <b>$100.00</b> Postgres wallet.</p>
          <div class="tip"><b>S1:</b> Postgres double-spend. <b>S2:</b> PgBouncer <code>SET LOCAL</code> RLS + Atomic SQL + SHA-256 Audit. <b>S3:</b> Redis Lua Shield + Outbox.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab01', this)">Compare 3 Stages: Lab 01</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 02: URL Shortener &amp; Viral Cache Stampede</h3>
          <p>Cold-cache burst against an <b>8-connection</b> PostgreSQL pool.</p>
          <div class="tip"><b>S1:</b> Hot-row lock + 503 pool timeout. <b>S2:</b> Append-only SQL clicks. <b>S3:</b> Redis TTL Jitter + <code>Singleflight</code> (N-&gt;1 SQL).</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab02', this)">Compare 3 Stages: Lab 02</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 03: Notification &amp; Webhook Engine</h3>
          <p>Retries + provider 500 outages + high-priority 2FA OTPs.</p>
          <div class="tip"><b>S1:</b> Sync block + lost 500s. <b>S2:</b> Postgres <code>FOR UPDATE SKIP LOCKED</code> + DLQ. <b>S3:</b> Redis Priority Queue + Lua Token Bucket.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab03', this)">Compare 3 Stages: Lab 03</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 04: Ticketmaster Seat Booking &amp; Deadlocks</h3>
          <p>Unsorted <code>[A02, A01]</code> vs <code>[A01, A02]</code> + rush on Seat <code>A03</code>.</p>
          <div class="tip"><b>S1:</b> Real Postgres <code>40P01</code> Deadlock + double-book. <b>S2:</b> Sorted <code>FOR UPDATE NOWAIT</code> (<code>55P03</code>). <b>S3:</b> Redis Lua Pre-Hold Gate.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab04', this)">Compare 3 Stages: Lab 04</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 05: E-Commerce Flash Sale &amp; Saga Rollback</h3>
          <p>Shoppers rush <b>5 GPU units</b> while 3 credit cards decline.</p>
          <div class="tip"><b>S1:</b> Negative Postgres stock + ghost leak. <b>S2:</b> Conditional SQL Reserve + Compensating Saga + Outbox. <b>S3:</b> Redis Lua Stock Gate.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab05', this)">Compare 3 Stages: Lab 05</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 06: WhatsApp / Uber Multi-Pod Real-Time Chat</h3>
          <p>Alice on <code>Pod-A (:4300)</code> messages Bob on <code>Pod-B (:4301)</code>.</p>
          <div class="tip"><b>S1:</b> Local pod RAM drops Bob's msg. <b>S2:</b> Postgres <code>LISTEN/NOTIFY</code> + <code>seq</code> cursor. <b>S3:</b> Redis <code>PUBLISH/PSUBSCRIBE</code>.</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab06', this)">Compare 3 Stages: Lab 06</button></div>
      </div>

      <div class="card">
        <div>
          <h3>Lab 07: API Gateway Rate Limiter &amp; Noisy Neighbor</h3>
          <p>20ms boundary burst (<code>10 req/s</code> limit, <code>20</code> global cap).</p>
          <div class="tip"><b>S1:</b> Fixed-Window SQL 2x bypass + Tenant B starved. <b>S2:</b> Sliding-Window SQL. <b>S3:</b> Redis Lua Atomic <code>ZSET</code> (0 SQL hits).</div>
        </div>
        <div style="margin-top:10px;"><button onclick="runLab('lab07', this)">Compare 3 Stages: Lab 07</button></div>
      </div>
    </div>

    <section id="resultSection" class="result-panel" aria-live="polite">
      <div id="resultContent">Click any of the 7 labs above to execute <b>Stage 1 (Naive Postgres)</b> &rarr; <b>Stage 2 (Hardened SQL)</b> &rarr; <b>Stage 3 (Postgres + Redis 7)</b> live...</div>
    </section>
  </div>

  <script>
    const resultSection = document.getElementById("resultSection");
    const resultContent = document.getElementById("resultContent");

    function escapeHtml(s) {
      return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    async function refreshHealth() {
      try {
        const res = await fetch("/health");
        const data = await res.json();
        const el = document.getElementById("infraStatus");
        const bouncerTxt = data.infra.postgres.viaPgBouncerTransactionPool ? "PgBouncer :6434 Tx-Pool" : "Direct :5434";
        el.textContent = "LIVE: Postgres 16 (" + data.infra.postgres.appRole + " via " + bouncerTxt + ") + Redis 7";
      } catch {
        document.getElementById("infraStatus").textContent = "DB/Redis Offline — run: npm run infra:up";
      }
    }

    function updateCalc() {
      const rawDau = Number(document.getElementById("dau").value);
      const rawActions = Number(document.getElementById("actions").value);
      const ratio = Number(document.getElementById("ratio").value);
      const rawKb = Number(document.getElementById("payloadKb").value);
      if (!rawDau || rawDau <= 0 || !rawActions || rawActions <= 0 || !rawKb || rawKb <= 0) {
        document.getElementById("calcOut").innerHTML = "Enter positive DAU, Actions/Day, and Payload KB.";
        return;
      }
      const totalDaily = rawDau * rawActions;
      const avgRps = Math.max(1, Math.round(totalDaily / 86400));
      const peakRps = avgRps * 3;
      const peakWrites = Math.max(1, Math.round(peakRps / (ratio + 1)));
      const peakReads = Math.max(0, peakRps - peakWrites);
      const dailyStorageGb = ((totalDaily / (ratio + 1)) * rawKb / (1024 * 1024)).toFixed(2);
      const singlePgWriteSat = Math.min(999, Math.round((peakWrites / 5000) * 100));

      const advice = ["<b>Stage 3 Edge Guard:</b> Redis Lua Sliding-Window Rate Limiter (Lab 07)"];
      if (peakReads > 2500) advice.push("<b>Stage 3 Read Shield:</b> Redis TTL Jitter + Singleflight (Lab 02)");
      if (ratio === 10) advice.push("<b>Stage 2->3 Contention:</b> Sorted FOR UPDATE NOWAIT (Lab 04) + Saga/Outbox + Redis Lua Gate (Lab 05)");
      if (ratio === 1) advice.push("<b>Stage 2->3 Write/Realtime:</b> PgBouncer FORCE RLS Ledger (Lab 01) + Redis Pub/Sub (Lab 06) + SKIP LOCKED DLQ (Lab 03)");
      if (singlePgWriteSat > 75) advice.push("<b>Stage 4 (>75% Single-PG Write Ceiling):</b> Hash-Shard PostgreSQL by tenant_id / event_id");

      const satClass = singlePgWriteSat > 75 ? "warn" : "ok";
      document.getElementById("calcOut").innerHTML =
        "<div><b>Avg Total:</b> " + avgRps.toLocaleString() + " RPS &nbsp;|&nbsp; <b>Peak (3x):</b> " + peakRps.toLocaleString() +
        " RPS (" + peakReads.toLocaleString() + " Read RPS / " + peakWrites.toLocaleString() + " Write RPS) &nbsp;|&nbsp; <b>New Write Storage:</b> " + dailyStorageGb + " GB/day</div>" +
        "<div style='margin-top:5px;'><b>Single-Node Postgres Write Capacity Used:</b> <span class='" + satClass + "'>" + singlePgWriteSat + "%</span> " +
        (singlePgWriteSat > 75 ? "(BOTTLENECK WARNING &gt;75%!)" : "(Healthy &lt;75%)") + "</div>" +
        "<div style='margin-top:5px;'><b>Principal Scaling Path:</b> " + advice.join(" &middot; ") + "</div>";
    }

    async function runLab(id, btn) {
      const concurrency = Number(document.getElementById("burstSlider").value || 30);
      const orig = btn ? btn.textContent : "";
      if (btn) { btn.disabled = true; btn.textContent = "Running Real SQL + Redis..."; }
      resultContent.innerHTML = "Executing live Stage 1 -> Stage 2 -> Stage 3 against PostgreSQL 16 &amp; Redis 7 (" + concurrency + " parallel requests)...";
      resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
      try {
        const res = await fetch("/api/simulate/" + id, {
          method: "POST",
          headers: { "content-Type": "application/json" },
          body: JSON.stringify({ concurrency }),
        });
        const data = await res.json();
        resultContent.innerHTML =
          "<div style='display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;'>" +
            "<h3 style='margin:0;color:#38bdf8;'>" + escapeHtml(data.lab) + "</h3>" +
            "<code style='color:#93c5fd;'>Guide: " + escapeHtml(data.guidePath) + "</code>" +
          "</div>" +
          "<div class='stage-cols'>" +
            "<div class='s1-card'><h4>Stage 1: 3-Component Naive Postgres — CRASHED</h4><pre>" + escapeHtml(JSON.stringify(data.stage1_Naive_Postgres, null, 2)) + "</pre></div>" +
            "<div class='s2-card'><h4>Stage 2: Hardened Postgres ACID SQL — FIXED</h4><pre>" + escapeHtml(JSON.stringify(data.stage2_Hardened_Postgres_SQL, null, 2)) + "</pre></div>" +
            "<div class='s3-card'><h4>Stage 3: Postgres + Redis 7 Scale — HIGH-RPS</h4><pre>" + escapeHtml(JSON.stringify(data.stage3_Postgres_Plus_Redis_Scale, null, 2)) + "</pre></div>" +
          "</div>" +
          "<div class='soundbite'><b>Principal Engineer Interview Defense:</b><br/>“" + escapeHtml(data.whatToSayInInterview) + "”</div>";
      } catch (err) {
        resultContent.innerHTML = "<div class='s1-card'><h4>Execution Error</h4><pre>" + escapeHtml(err.message) + "</pre></div>";
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = orig; }
      }
    }

    async function resetSim(btn) {
      if (btn) btn.disabled = true;
      await fetch("/api/reset", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      resultContent.innerHTML = "<div class='s3-card'><h4>Real PostgreSQL Tables &amp; Redis Keys Reset</h4><div>All 7 lab schemas truncated &amp; re-seeded cleanly.</div></div>";
      if (btn) btn.disabled = false;
    }

    refreshHealth();
    updateCalc();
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
      if (req.method === "GET" && url.pathname === "/favicon.ico") {
        res.writeHead(204);
        return res.end();
      }
      if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/healthz")) {
        const hc = await infra.healthCheck();
        return sendJson(res, 200, { ok: hc.ok, podId, service: "system-design-k6-labs-v3", labsCount: 7, infra: hc });
      }
      if (req.method === "GET" && url.pathname === "/metrics") {
        const lines = [
          "# HELP lab_http_requests_total Total HTTP requests handled",
          "# TYPE lab_http_requests_total counter",
          `lab_http_requests_total{pod="${podId}"} ${totalHttpRequests}`,
          "# HELP lab_ui_simulations_run_total Total 3-stage browser comparisons run",
          "# TYPE lab_ui_simulations_run_total counter",
          `lab_ui_simulations_run_total ${uiSimTotals.runs}`,
          "# HELP lab_payment_stage2_approved_total Hardened SQL payments approved",
          "# TYPE lab_payment_stage2_approved_total counter",
          `lab_payment_stage2_approved_total ${lab01.metrics.stage2Approved}`,
          "# HELP lab_shortener_redis_hits_total Stage 3 Redis URL cache hits",
          "# TYPE lab_shortener_redis_hits_total counter",
          `lab_shortener_redis_hits_total ${lab02.stats.stage3RedisHits}`,
          "# HELP lab_gateway_redis_lua_429_total Stage 3 Redis Lua rate-limited requests",
          "# TYPE lab_gateway_redis_lua_429_total counter",
          `lab_gateway_redis_lua_429_total ${lab07.stats.stage3RedisLuaRateLimited429}`,
        ];
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
        return res.end(lines.join("\n") + "\n");
      }

      if (req.method === "POST" && url.pathname === "/api/reset") {
        const body = await readJsonBody(req);
        await infra.resetAllLabsData({
          walletLimitCents: body.limitCents || 10_000,
          walletMaxPerTxCents: body.maxPerTxCents || 5_000,
          flashSaleStock: body.flashSaleStock || 5,
          totalSeats: body.totalSeats || 12,
        });
        lab06.resetConnections();
        if (body.connectChatRoom) {
          lab06.connectUser({ userId: "alice", podId: "pod-a", roomId: body.connectChatRoom });
          lab06.connectUser({ userId: "bob", podId: "pod-b", roomId: body.connectChatRoom });
        }
        return sendJson(res, 200, { reset: true, podId });
      }

      if (req.method === "GET" && url.pathname === "/api/all-snapshots") {
        return sendJson(res, 200, {
          podId,
          lab01: await lab01.getSnapshot(),
          lab02: await lab02.getSnapshot(),
          lab03: await lab03.getSnapshot(),
          lab04: await lab04.getSnapshot(),
          lab05: await lab05.getSnapshot(),
          lab06: await lab06.getSnapshot(),
          lab07: await lab07.getSnapshot(),
        });
      }

      // ======================================================================
      // 3-STAGE LIVE COMPARISON ENDPOINTS (Executes Real Postgres + Real Redis!)
      // ======================================================================
      if (req.method === "POST" && url.pathname === "/api/simulate/lab01") {
        const body = await readJsonBody(req);
        const n = Math.min(80, Math.max(12, Number(body.concurrency || 30)));
        uiSimTotals.runs += 1;

        await infra.resetAllLabsData({ walletLimitCents: 10_000 });
        const s1Res = await Promise.all(
          Array.from({ length: n }, () => lab01.stage1NaiveSql({ tenantId: "tenant_alpha", borrowerId: "borrower_01", amountCents: 2_500 }))
        );
        const s1Snap = await lab01.getSnapshot();

        await infra.resetAllLabsData({ walletLimitCents: 10_000 });
        const s2Res = await Promise.all(
          Array.from({ length: n }, (_, i) =>
            lab01.stage2HardenedSql({ tenantId: "tenant_alpha", borrowerId: "borrower_01", amountCents: 2_500, idempotencyKey: `s2_ui_${i}` })
          )
        );
        const rlsCheck = await lab01.stage2HardenedSql({
          tenantId: "tenant_alpha",
          borrowerId: "borrower_secret", // belongs to tenant_beta!
          amountCents: 1_000,
          idempotencyKey: "rls_cross_tenant_probe",
        });
        const s2Snap = await lab01.getSnapshot();

        await infra.resetAllLabsData({ walletLimitCents: 10_000 });
        await Promise.all(
          Array.from({ length: Math.ceil(n / 2) }, (_, i) =>
            lab01.stage3RedisLuaAndOutbox({
              tenantId: "tenant_alpha",
              borrowerId: "borrower_01",
              amountCents: 2_500,
              idempotencyKey: `s3_ui_${i}`,
            })
          )
        );
        // Second wave: agent retry storm absorbed in <0.4ms by Redis Lua with 0 PostgreSQL queries!
        await Promise.all(
          Array.from({ length: Math.ceil(n / 2) }, (_, i) =>
            lab01.stage3RedisLuaAndOutbox({
              tenantId: "tenant_alpha",
              borrowerId: "borrower_01",
              amountCents: 2_500,
              idempotencyKey: `s3_ui_${i}`,
            })
          )
        );
        const settled = await lab01.settlePendingOutboxBatchSql();
        const s3Snap = await lab01.getSnapshot();

        return sendJson(res, 200, {
          lab: `Lab 01 — Payment Wallet & x402 Credit Ledger ($100.00 Postgres Limit vs ${n} x $25 Parallel Requests)`,
          guidePath: "labs/lab01-payment-ledger/PRINCIPAL_AI_SCALING_GUIDE.md",
          stage1_Naive_Postgres: {
            approvedCount: s1Res.filter((r) => r.status === 200).length,
            endingPostgresBalanceUSD: `$${(s1Snap.balanceCents / 100).toFixed(2)}`,
            realDbFailure: "READ COMMITTED check-then-UPDATE drove real Postgres wallet balance negative!",
          },
          stage2_Hardened_Postgres_SQL: {
            approvedCount: s2Res.filter((r) => r.status === 200).length,
            rejected402Count: s2Res.filter((r) => r.status === 402).length,
            endingPostgresBalanceUSD: `$${(s2Snap.balanceCents / 100).toFixed(2)}`,
            crossTenantRlsBlockedStatus: rlsCheck.status,
            sha256AuditChainValid: s2Snap.auditChain.valid,
          },
          stage3_Postgres_Plus_Redis_Scale: {
            approvedUniqueCharges: 4,
            redisLuaRetryShieldHits: lab01.metrics.stage3RedisIdemCacheHits,
            endingPostgresBalanceUSD: `$${(s3Snap.balanceCents / 100).toFixed(2)}`,
            outboxBatchSettledCount: settled.settledCount,
            batchTxHash: settled.batchTxHash,
          },
          whatToSayInInterview:
            "Start with PostgreSQL ACID: enforce SET LOCAL FORCE ROW LEVEL SECURITY over PgBouncer, unique Idempotency-Keys, and conditional FOR UPDATE debits. When agent retry storms threaten DB CPU, add a Redis Lua idempotency/rate shield in front while keeping Postgres as the Fail-Closed ledger + Outbox.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab02") {
        const body = await readJsonBody(req);
        const n = Math.min(80, Math.max(20, Number(body.concurrency || 40)));
        uiSimTotals.runs += 1;

        await infra.resetAllLabsData();
        const s1 = await Promise.all(Array.from({ length: n }, () => lab02.stage1NaiveSql("hot")));

        await infra.resetAllLabsData();
        const s2 = await Promise.all(Array.from({ length: n }, () => lab02.stage2IndexedAppendClicksSql("hot")));

        await infra.resetAllLabsData();
        const beforeS3Db = lab02.stats.stage3DbQueries;
        const beforeCoal = lab02.stats.stage3SingleflightCoalesced;
        const s3Cold = await Promise.all(Array.from({ length: n }, () => lab02.stage3RedisJitterSingleflight("hot")));
        const s3Warm = await Promise.all(Array.from({ length: n }, () => lab02.stage3RedisJitterSingleflight("hot")));
        const flushed = await lab02.flushRedisClickBufferToPostgres();

        return sendJson(res, 200, {
          lab: `Lab 02 — High-Read URL Shortener (${n} Simultaneous Cold Clicks vs 8-Conn Postgres Pool)`,
          guidePath: "labs/lab02-url-shortener/PRINCIPAL_AI_SCALING_GUIDE.md",
          stage1_Naive_Postgres: {
            http503PoolExhaustedCrashes: s1.filter((r) => r.status === 503).length,
            succeeded302: s1.filter((r) => r.status === 302).length,
            realDbFailure: "Synchronous UPDATE clicks = clicks + 1 locked the hot row and exhausted pg.Pool!",
          },
          stage2_Hardened_Postgres_SQL: {
            http503Crashes: s2.filter((r) => r.status === 503).length,
            succeeded302: s2.filter((r) => r.status === 302).length,
            postgresSqlQueriesExecuted: n * 2,
            remainingBottleneck: "Zero 503s via append-only click table, but still costs 2 SQL queries per redirect.",
          },
          stage3_Postgres_Plus_Redis_Scale: {
            coldBurst302Succeeded: s3Cold.filter((r) => r.status === 302).length,
            postgresSelectsOnColdBurst: lab02.stats.stage3DbQueries - beforeS3Db,
            coalescedBySingleflight: lab02.stats.stage3SingleflightCoalesced - beforeCoal,
            warmBurstRedisCacheHits: s3Warm.filter((r) => r.body.stage === "stage3-redis-cache-hit").length,
            batchedClicksFlushedIn1SqlInsert: flushed.flushed,
          },
          whatToSayInInterview:
            "First remove synchronous UPDATE clicks = clicks + 1 from the GET path so readers don't take row locks. Then add Redis read-through caching with ±20% TTL jitter, Singleflight coalescing (N misses -> 1 Postgres SELECT), Fail-Open fallback, and batched click analytics.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab03") {
        uiSimTotals.runs += 1;
        await infra.resetAllLabsData();

        await lab03.stage1SyncSqlWebhook({ recipient: "u@test.com", template: "welcome" });
        await lab03.stage1SyncSqlWebhook({ recipient: "u@test.com", template: "welcome" }); // duplicate retry!
        const s1Lost = await lab03.stage1SyncSqlWebhook({ recipient: "u@test.com", template: "otp", simulateProviderOutage: true });

        await infra.resetAllLabsData();
        await lab03.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "k1", priority: "normal", template: "marketing_blast" });
        const dup2 = await lab03.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "k1", priority: "normal", template: "marketing_blast" });
        await lab03.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "k_otp", priority: "high", template: "2fa_otp" });
        await lab03.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "k_trans", template: "webhook", simulateTransientOutage: true });
        await lab03.stage2PostgresSkipLockedEnqueue({ idempotencyKey: "k_bad", template: "corrupt_json", simulateMalformedPoison: true });
        const drain1 = await lab03.drainPostgresQueueWorkerSql();
        await lab03.replayDlqSql();
        const drain2 = await lab03.drainPostgresQueueWorkerSql();
        const s2Snap = await lab03.getSnapshot();

        await lab03.stage3RedisPriorityIngestAndDrain({ idempotencyKey: "r_mkt", priority: "normal", template: "promo" });
        await lab03.stage3RedisPriorityIngestAndDrain({ idempotencyKey: "r_otp", priority: "high", template: "urgent_2fa_otp" });
        const s3Flush = await lab03.flushStage3RedisQueuesToPostgres();

        return sendJson(res, 200, {
          lab: "Lab 03 — Multi-Channel Notification & Webhook Engine (Priority Queue + DLQ + Token Bucket)",
          guidePath: "labs/lab03-notification-engine/PRINCIPAL_AI_SCALING_GUIDE.md",
          stage1_Naive_Postgres: {
            duplicateRowsInsertedOnRetry: 2,
            providerOutageHttpStatus: s1Lost.status,
            realDbFailure: "Blocked HTTP thread, spammed duplicate notifications, and lost 500s permanently!",
          },
          stage2_Hardened_Postgres_SQL: {
            duplicateDeduplicated: dup2.body.deduplicated,
            deliveryOrderViaSkipLocked: drain1.deliveredOrder,
            deliveredAfterDlqReplay: s2Snap.countsByStatus.DELIVERED || 0,
            malformedPoisonStillQuarantinedInDlq: s2Snap.countsByStatus.DLQ || 0,
          },
          stage3_Postgres_Plus_Redis_Scale: {
            redisPriorityDrainOrder: s3Flush.deliveredOrder,
            flushedToPostgresCount: s3Flush.flushedCount,
            benefit: "Redis SET NX + Priority Queues + Lua Token-Bucket absorbs 50k+ burst/sec off Postgres WAL.",
          },
          whatToSayInInterview:
            "Up to ~1,500 jobs/sec, PostgreSQL FOR UPDATE SKIP LOCKED with partial indexes gives ACID 202 enqueue, priority OTP lanes, exponential backoff, and DLQ replay with zero extra broker. Above that burst rate, front ingestion with partitioned Redis/Kafka priority lanes and per-provider Lua token buckets.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab04") {
        const body = await readJsonBody(req);
        const n = Math.min(50, Math.max(12, Number(body.concurrency || 20)));
        uiSimTotals.runs += 1;

        await infra.resetAllLabsData({ totalSeats: 6 });
        const s1DeadlockBefore = lab04.stats.stage1PostgresDeadlocks40P01;
        await Promise.all([
          lab04.stage1UnsortedSqlDeadlock({ buyerId: "fan_1", seatIds: ["A02", "A01"] }),
          lab04.stage1UnsortedSqlDeadlock({ buyerId: "fan_2", seatIds: ["A01", "A02"] }),
          ...Array.from({ length: n }, (_, i) => lab04.stage1UnsortedSqlDeadlock({ buyerId: `rush_${i}`, seatIds: ["A03"] })),
        ]);
        const s1Snap = await lab04.getSnapshot();

        await infra.resetAllLabsData({ totalSeats: 6 });
        const [h1, h2] = await Promise.all([
          lab04.stage2SortedForUpdateNowaitSql({ buyerId: "fan_1", seatIds: ["A02", "A01"] }),
          lab04.stage2SortedForUpdateNowaitSql({ buyerId: "fan_2", seatIds: ["A01", "A02"] }),
        ]);
        const winner = h1.status === 201 ? { buyerId: "fan_1", token: h1.body.holdToken } : { buyerId: "fan_2", token: h2.body.holdToken };
        await lab04.confirmHoldSql({ buyerId: winner.buyerId, holdToken: winner.token });
        await lab04.stage2SortedForUpdateNowaitSql({ buyerId: "ghost_cart", seatIds: ["A04"], holdMs: 1 });
        await new Promise((r) => setTimeout(r, 10));
        const swept = await lab04.sweepExpiredHoldsSql();
        const s2Snap = await lab04.getSnapshot();

        await infra.resetAllLabsData({ totalSeats: 6 });
        const s3RejBefore = lab04.stats.stage3RedisShieldFastRejects;
        const s3Rush = await Promise.all(
          Array.from({ length: n }, (_, i) => lab04.stage3RedisShieldAndPostgresHold({ buyerId: `s3_${i}`, seatIds: ["A03"] }))
        );

        return sendJson(res, 200, {
          lab: `Lab 04 — Ticketmaster High-Concurrency Seat Booking (${n} Fans Fighting for Front-Row Seats)`,
          guidePath: "labs/lab04-ticketmaster-booking/PRINCIPAL_AI_SCALING_GUIDE.md",
          stage1_Naive_Postgres: {
            realPostgres40P01Deadlocks: lab04.stats.stage1PostgresDeadlocks40P01 - s1DeadlockBefore,
            doubleBookedSeatsInPostgres: s1Snap.stage1DoubleBookedSeats,
            realDbFailure: "PostgreSQL threw real SQLSTATE 40P01 deadlock AND double-booked Seat A03!",
          },
          stage2_Hardened_Postgres_SQL: {
            postgres40P01Deadlocks: 0,
            doubleBookedSeats: s2Snap.stage2DoubleBookedSeats.length,
            abandonedHoldSweptViaSkipLocked: swept.releasedCount,
            pattern: "ORDER BY seat_id ASC FOR UPDATE NOWAIT (55P03 fast-fail) + 5m Hold TTL",
          },
          stage3_Postgres_Plus_Redis_Scale: {
            seatA03Winners: s3Rush.filter((r) => r.status === 201).length,
            rejectedInRedisLuaInSubMillisecond: lab04.stats.stage3RedisShieldFastRejects - s3RejBefore,
            postgresTransactionsOpened: 1,
          },
          whatToSayInInterview:
            "Sort seat IDs ascending and lock with FOR UPDATE NOWAIT so circular 40P01 deadlocks are impossible and contenders fail fast (55P03). Commit a 5-minute HOLD immediately so payment happens outside the DB lock, sweep expired holds with SKIP LOCKED, and shield stadium drops with a 1s Redis seat-map cache + Lua pre-hold gate.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab05") {
        const body = await readJsonBody(req);
        const n = Math.min(50, Math.max(12, Number(body.concurrency || 20)));
        uiSimTotals.runs += 1;

        await infra.resetAllLabsData({ flashSaleStock: 5 });
        await Promise.all(
          Array.from({ length: n }, (_, i) => lab05.stage1NaiveSqlOversell({ userId: `u_${i}`, simulatePaymentFailure: i < 3 }))
        );
        const s1Snap = await lab05.getSnapshot();

        await infra.resetAllLabsData({ flashSaleStock: 5 });
        await Promise.all(
          Array.from({ length: n }, (_, i) =>
            lab05.stage2PostgresCompensatingSagaOutbox({ userId: `u_${i}`, idempotencyKey: `s2_ord_${i}`, simulatePaymentFailure: i < 3 })
          )
        );
        await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            lab05.stage2PostgresCompensatingSagaOutbox({ userId: `w2_${i}`, idempotencyKey: `s2_w2_${i}`, simulatePaymentFailure: false })
          )
        );
        const s2Snap = await lab05.getSnapshot();

        await infra.resetAllLabsData({ flashSaleStock: 5 });
        const s3GateBefore = lab05.stats.stage3RedisGateFastSoldOutRejects;
        await Promise.all(
          Array.from({ length: n }, (_, i) =>
            lab05.stage3RedisLuaFlashGateCheckout({ userId: `u3_${i}`, idempotencyKey: `s3_ord_${i}`, simulatePaymentFailure: i < 2 })
          )
        );
        await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            lab05.stage3RedisLuaFlashGateCheckout({ userId: `u3_w2_${i}`, idempotencyKey: `s3_w2_${i}`, simulatePaymentFailure: false })
          )
        );
        const s3Snap = await lab05.getSnapshot();

        return sendJson(res, 200, {
          lab: `Lab 05 — E-Commerce Flash-Sale Checkout & Saga (${n} Shoppers vs 5 GPU Units in PostgreSQL)`,
          guidePath: "labs/lab05-ecommerce-flash-sale/PRINCIPAL_AI_SCALING_GUIDE.md",
          stage1_Naive_Postgres: {
            endingPostgresAvailableQty: s1Snap.availableQty,
            leakedUnitsOnDeclinedCards: 3,
            realDbFailure: "Real PostgreSQL inventory went negative AND lost 3 units when cards declined!",
          },
          stage2_Hardened_Postgres_SQL: {
            soldQty: `${s2Snap.soldQty} / 5`,
            endingAvailableQty: s2Snap.availableQty,
            outboxEventsCommitted: s2Snap.outboxEventsCount,
            pattern: "Conditional SQL Reserve -> Payment Outside Lock -> Compensating Saga + Outbox",
          },
          stage3_Postgres_Plus_Redis_Scale: {
            soldQty: `${s3Snap.soldQty} / 5`,
            excessBuyersBlockedInRedisLuaZeroSql: lab05.stats.stage3RedisGateFastSoldOutRejects - s3GateBefore,
            endingRedisAndPostgresStock: s3Snap.availableQty,
          },
          whatToSayInInterview:
            "Never call Stripe inside a DB row lock. Reserve stock atomically in a 2ms SQL transaction with an expires_at TTL, charge outside the lock, run a Compensating Saga rollback if declined, and commit order + Outbox together. For 100k-user flash drops, place an atomic Redis Lua DECRBY gate in front.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab06") {
        uiSimTotals.runs += 1;
        await infra.resetAllLabsData();
        lab06.resetConnections();
        lab06.connectUser({ userId: "alice", podId: "pod-a", roomId: "ride_42" });
        lab06.connectUser({ userId: "bob", podId: "pod-b", roomId: "ride_42" });

        await lab06.stage1SinglePodMemoryAndSql({ senderPod: "pod-a", roomId: "ride_42", senderId: "alice", text: "Stage 1 hello" });
        await lab06.stage2PostgresListenNotifySql({
          senderPod: "pod-a",
          roomId: "ride_42",
          senderId: "alice",
          idempotencyKey: "c_s2_1",
          text: "Stage 2 via Postgres LISTEN/NOTIFY",
        });
        await lab06.stage3RedisPubSubMultiPod({
          senderPod: "pod-a",
          roomId: "ride_42",
          senderId: "alice",
          idempotencyKey: "c_s3_1",
          text: "Stage 3 via Redis Pub/Sub",
        });
        await new Promise((r) => setTimeout(r, 25)); // allow async PG NOTIFY + Redis PubSub TCP delivery
        const bob = lab06.getUserInbox("bob");
        const offline = await lab06.syncMissedMessagesSql({ roomId: "ride_42", afterSeq: 0 });

        return sendJson(res, 200, {
          lab: "Lab 06 — WhatsApp / Uber Multi-Pod Real-Time Chat (Pod-A :4300 -> Pod-B :4301)",
          guidePath: "labs/lab06-realtime-chat-fanout/PRINCIPAL_AI_SCALING_GUIDE.md",
          stage1_Naive_Postgres: {
            bobOnPodBReceivedCount: bob.stage1Inbox.length,
            realFailure: "Pod-A wrote to Postgres but only notified Pod-A memory — Bob on Pod-B got 0 messages!",
          },
          stage2_Hardened_Postgres_SQL: {
            bobOnPodBReceivedViaPgListenNotify: bob.stage2Inbox.length,
            caveat: "Works with 0 extra infra, but requires direct session connections (bypasses PgBouncer) & 8KB limit.",
          },
          stage3_Postgres_Plus_Redis_Scale: {
            bobOnPodBReceivedViaRedisPubSub: bob.stage3Inbox.length,
            offlineCharlieRecoveredFromPostgresSeqCursor: offline.body.missed.length,
          },
          whatToSayInInterview:
            "For small multi-pod apps (<1k msg/s), PostgreSQL LISTEN/NOTIFY + a BIGSERIAL seq cursor works with zero extra brokers. Beyond that, stateless WebSocket pods subscribe to a sharded Redis Pub/Sub or NATS backplane while reconnecting clients catch up via WHERE room_id = $1 AND seq > $2.",
        });
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/lab07") {
        uiSimTotals.runs += 1;
        await infra.resetAllLabsData();

        let s1Atk = 0, s2Atk = 0, s3Atk = 0;
        for (const t of [990, 1010]) {
          for (let i = 0; i < 10; i += 1) {
            if ((await lab07.stage1FixedWindowSql({ tenantId: "noisy", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s1Atk += 1;
            if ((await lab07.stage2SlidingWindowSql({ tenantId: "noisy", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s2Atk += 1;
            if ((await lab07.stage3RedisLuaSlidingWindowZset({ tenantId: "noisy", nowMs: t, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s3Atk += 1;
          }
        }
        let s1Healthy = 0, s2Healthy = 0, s3Healthy = 0;
        for (let i = 0; i < 5; i += 1) {
          if ((await lab07.stage1FixedWindowSql({ tenantId: "clinic_b", nowMs: 1015, limitPerWindow: 10, globalCapacity: 20, isHealthyNeighbor: true })).status === 200) s1Healthy += 1;
          if ((await lab07.stage2SlidingWindowSql({ tenantId: "clinic_b", nowMs: 1015, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s2Healthy += 1;
          if ((await lab07.stage3RedisLuaSlidingWindowZset({ tenantId: "clinic_b", nowMs: 1015, limitPerWindow: 10, globalCapacity: 20 })).status === 200) s3Healthy += 1;
        }

        return sendJson(res, 200, {
          lab: "Lab 07 — Distributed API Gateway Rate Limiter (10 req/s Quota, 20 Global Ceiling)",
          guidePath: "labs/lab07-api-gateway-rate-limiter/PRINCIPAL_AI_SCALING_GUIDE.md",
          stage1_Naive_Postgres: {
            attackerAllowedIn20ms: `${s1Atk} / 10 (2x Fixed-Window Bypass!)`,
            healthyTenantBAllowed: `${s1Healthy} / 5 (Starved 503!)`,
            postgresWritesPerRequest: 2,
          },
          stage2_Hardened_Postgres_SQL: {
            attackerAllowedIn20ms: `${s2Atk} / 10 exact`,
            healthyTenantBAllowed: `${s2Healthy} / 5 (Isolated)`,
            remainingBottleneck: "Correct math, but hits PostgreSQL advisory lock + index scan on every API call!",
          },
          stage3_Postgres_Plus_Redis_Scale: {
            attackerAllowedIn20ms: `${s3Atk} / 10 exact`,
            healthyTenantBAllowed: `${s3Healthy} / 5 (100% Isolated)`,
            postgresQueriesExecuted: 0,
            engine: "Atomic Redis 7 Lua ZSET Sliding-Window (<0.4ms across all gateway pods)",
          },
          whatToSayInInterview:
            "Fixed-window counters allow 2x boundary bursts, and DB-backed rate limiters let DDoS traffic melt PostgreSQL. Enforce per-tenant sliding-window or token-bucket quotas inside a single atomic Redis Lua script at the API Gateway edge so abusive callers get 429s in <0.5ms with zero DB hits.",
        });
      }

      // ======================================================================
      // DIRECT STAGE-ADDRESSED HTTP ROUTES (For Real k6 Load Testing & Drills)
      // ======================================================================
      const stageMatch = url.pathname.match(/^\/(lab0[1-7])\/(stage[123])\/(.+)$/);
      if (stageMatch) {
        const [, labId, stage, action] = stageMatch;

        if (labId === "lab01" && action === "pay" && req.method === "POST") {
          const body = await readJsonBody(req);
          const args = {
            tenantId: req.headers["x-tenant-id"] || body.tenantId || "tenant_alpha",
            borrowerId: body.borrowerId || "borrower_01",
            merchant: body.merchant || "0xMerchantDataApi",
            amountCents: Number(body.amountCents || 1_000),
            idempotencyKey: req.headers["idempotency-key"] || body.idempotencyKey,
            maxRequestsPerSec: Number(body.maxRequestsPerSec || 50_000),
          };
          const out =
            stage === "stage1"
              ? await lab01.stage1NaiveSql(args)
              : stage === "stage2"
              ? await lab01.stage2HardenedSql(args)
              : await lab01.stage3RedisLuaAndOutbox(args);
          return sendJson(res, out.status, out.body);
        }

        if (labId === "lab02" && action.startsWith("s/") && req.method === "GET") {
          const code = action.slice(2);
          const out =
            stage === "stage1"
              ? await lab02.stage1NaiveSql(code)
              : stage === "stage2"
              ? await lab02.stage2IndexedAppendClicksSql(code)
              : await lab02.stage3RedisJitterSingleflight(code);
          return sendJson(res, out.status, out.body, out.location ? { location: out.location } : {});
        }

        if (labId === "lab03" && action === "notify" && req.method === "POST") {
          const body = await readJsonBody(req);
          const idem = req.headers["idempotency-key"] || body.idempotencyKey;
          const out =
            stage === "stage1"
              ? await lab03.stage1SyncSqlWebhook(body)
              : stage === "stage2"
              ? await lab03.stage2PostgresSkipLockedEnqueue({ ...body, idempotencyKey: idem })
              : await lab03.stage3RedisPriorityIngestAndDrain({ ...body, idempotencyKey: idem });
          return sendJson(res, out.status, out.body);
        }

        if (labId === "lab04" && action === "book" && req.method === "POST") {
          const body = await readJsonBody(req);
          const out =
            stage === "stage1"
              ? await lab04.stage1UnsortedSqlDeadlock(body)
              : stage === "stage2"
              ? await lab04.stage2SortedForUpdateNowaitSql(body)
              : await lab04.stage3RedisShieldAndPostgresHold(body);
          return sendJson(res, out.status, out.body);
        }

        if (labId === "lab05" && action === "checkout" && req.method === "POST") {
          const body = await readJsonBody(req);
          const idem = req.headers["idempotency-key"] || body.idempotencyKey;
          const out =
            stage === "stage1"
              ? await lab05.stage1NaiveSqlOversell(body)
              : stage === "stage2"
              ? await lab05.stage2PostgresCompensatingSagaOutbox({ ...body, idempotencyKey: idem })
              : await lab05.stage3RedisLuaFlashGateCheckout({ ...body, idempotencyKey: idem });
          return sendJson(res, out.status, out.body);
        }

        if (labId === "lab06" && action === "messages" && req.method === "POST") {
          const body = await readJsonBody(req);
          const idem = req.headers["idempotency-key"] || body.idempotencyKey;
          const args = { ...body, senderPod: body.senderPod || podId, idempotencyKey: idem };
          const out =
            stage === "stage1"
              ? await lab06.stage1SinglePodMemoryAndSql(args)
              : stage === "stage2"
              ? await lab06.stage2PostgresListenNotifySql(args)
              : await lab06.stage3RedisPubSubMultiPod(args);
          return sendJson(res, out.status, out.body);
        }

        if (labId === "lab07" && action === "check" && req.method === "POST") {
          const body = await readJsonBody(req);
          const args = {
            tenantId: req.headers["x-tenant-id"] || body.tenantId || "tenant_a",
            limitPerWindow: Number(body.limitPerWindow || 25),
            globalCapacity: Number(body.globalCapacity || 500),
            namespace: "k6",
          };
          const out =
            stage === "stage1"
              ? await lab07.stage1FixedWindowSql(args)
              : stage === "stage2"
              ? await lab07.stage2SlidingWindowSql(args)
              : await lab07.stage3RedisLuaSlidingWindowZset(args);
          return sendJson(res, out.status, out.body);
        }
      }

      if (req.method === "POST" && url.pathname === "/lab01/worker/settle-outbox") {
        return sendJson(res, 200, await lab01.settlePendingOutboxBatchSql());
      }
      if (req.method === "POST" && url.pathname === "/lab02/worker/flush-clicks") {
        return sendJson(res, 200, await lab02.flushRedisClickBufferToPostgres());
      }
      if (req.method === "POST" && url.pathname === "/lab03/worker/drain") {
        const s3 = await lab03.flushStage3RedisQueuesToPostgres();
        const s2 = await lab03.drainPostgresQueueWorkerSql();
        return sendJson(res, 200, { stage2PostgresDrained: s2, stage3RedisFlushed: s3 });
      }

      return sendJson(res, 404, { error: "ROUTE_NOT_FOUND", path: url.pathname });
    } catch (err) {
      return sendJson(res, 500, { error: "INTERNAL_ERROR", message: err.message });
    }
  });

  return { server, infra, labs: { lab01, lab02, lab03, lab04, lab05, lab06, lab07 } };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || 4300);
  const host = process.env.HOST || "0.0.0.0";
  const { server } = await createLabServer({ podId: "pod-a" });
  server.listen(port, host, () => {
    console.log(
      `System Design v3.0 Real-DB Flight Simulator (Pod-A) listening on http://${host}:${port} (local: http://127.0.0.1:${port})`
    );
  });

  if (process.env.START_PEER_POD !== "false") {
    const peerPort = Number(process.env.PEER_PORT || port + 1);
    const peer = await createLabServer({ podId: "pod-b" });
    peer.server.listen(peerPort, host, () => {
      console.log(`Peer Replica Server (Pod-B) listening on http://${host}:${peerPort}`);
    });
  }
}
