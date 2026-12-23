import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import Redis from "ioredis";

const { Pool, Client } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INIT_SQL_PATH = path.resolve(__dirname, "../../sql/init.sql");

const PG_HOST = process.env.PG_HOST || "127.0.0.1";
const PG_ADMIN_PORT = Number(process.env.PG_ADMIN_PORT || 5434);
const PG_BOUNCER_PORT = Number(process.env.PG_BOUNCER_PORT || 6434);
const PG_DB = process.env.PG_DB || "sd_labs";
const PG_ADMIN_USER = process.env.PG_ADMIN_USER || "lab_admin";
const PG_ADMIN_PASSWORD = process.env.PG_ADMIN_PASSWORD || "lab_admin_pass";
const PG_APP_USER = process.env.PG_APP_USER || "lab_app";
const PG_APP_PASSWORD = process.env.PG_APP_PASSWORD || "lab_app_pass";
const REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:6384";

function checkTcpOpen(host, port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });
}

let infraInstance = null;

export async function getInfra() {
  if (infraInstance) return infraInstance;

  const adminPool = new Pool({
    host: PG_HOST,
    port: PG_ADMIN_PORT,
    database: PG_DB,
    user: PG_ADMIN_USER,
    password: PG_ADMIN_PASSWORD,
    max: 5,
  });

  // Ensure sql/init.sql is applied (idempotent for fresh CI Postgres containers & local upgrades)
  const initSql = fs.readFileSync(INIT_SQL_PATH, "utf8");
  await adminPool.query(initSql);

  // Use PgBouncer (:6434 transaction pooling) when running via docker-compose; fallback to direct (:5434) in CI
  const bouncerUp = await checkTcpOpen(PG_HOST, PG_BOUNCER_PORT);
  let activeAppPort = PG_ADMIN_PORT;
  let usingPgBouncer = false;

  if (bouncerUp) {
    const probe = new Client({
      host: PG_HOST,
      port: PG_BOUNCER_PORT,
      database: PG_DB,
      user: PG_APP_USER,
      password: PG_APP_PASSWORD,
      connectionTimeoutMillis: 1_500,
    });
    try {
      await probe.connect();
      await probe.query("SELECT 1");
      activeAppPort = PG_BOUNCER_PORT;
      usingPgBouncer = true;
    } catch {
      activeAppPort = PG_ADMIN_PORT;
      usingPgBouncer = false;
    } finally {
      await probe.end().catch(() => {});
    }
  }

  const appPool = new Pool({
    host: PG_HOST,
    port: activeAppPort,
    database: PG_DB,
    user: PG_APP_USER,
    password: PG_APP_PASSWORD,
    max: 35,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 3_000,
  });

  // Constrained pool (max 8 connections, 90ms acquire timeout) to demonstrate real PostgreSQL pool exhaustion in Lab 02 Stage 1
  const shortenerStage1Pool = new Pool({
    host: PG_HOST,
    port: PG_ADMIN_PORT,
    database: PG_DB,
    user: PG_APP_USER,
    password: PG_APP_PASSWORD,
    max: 8,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 90,
  });

  const redis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
  });
  await redis.ping();

  const extraClients = [];

  function createRedisSubscriber() {
    const sub = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
    extraClients.push({ close: () => sub.quit().catch(() => sub.disconnect()) });
    return sub;
  }

  // Note: PostgreSQL LISTEN/NOTIFY requires a persistent session connection directly to Postgres (:5434),
  // NOT transaction-pooled PgBouncer (:6434) — a critical real-world production rule taught in Lab 06 Stage 2!
  async function createPgListenClient() {
    const client = new Client({
      host: PG_HOST,
      port: PG_ADMIN_PORT,
      database: PG_DB,
      user: PG_APP_USER,
      password: PG_APP_PASSWORD,
    });
    await client.connect();
    extraClients.push({ close: () => client.end().catch(() => {}) });
    return client;
  }

  async function resetAllLabsData({
    walletLimitCents = 10_000,
    walletMaxPerTxCents = 5_000,
    flashSaleStock = 5,
    totalSeats = 12,
  } = {}) {
    await adminPool.query(`
      TRUNCATE TABLE
        wallets,
        payment_idempotency_keys,
        audit_ledger,
        tenant_audit_heads,
        settlement_outbox,
        short_urls,
        url_click_events,
        notifications,
        seats,
        seat_bookings,
        products_inventory,
        inventory_reservations,
        ecommerce_orders,
        ecommerce_outbox,
        chat_messages,
        gateway_fixed_buckets,
        gateway_sliding_logs
      RESTART IDENTITY CASCADE;
    `);

    await redis.flushdb();

    // Seed Lab 01 Wallets (tenant_alpha + tenant_beta to prove multi-tenant FORCE RLS isolation!)
    await adminPool.query(
      `INSERT INTO wallets (tenant_id, borrower_id, balance_cents, credit_limit_cents, max_per_tx_cents)
       VALUES
         ('tenant_alpha', 'borrower_01', $1, $1, $2),
         ('tenant_alpha', 'borrower_02', $1, $1, $2),
         ('tenant_beta',  'borrower_secret', 999900, 999900, 50000)`,
      [walletLimitCents, walletMaxPerTxCents]
    );
    await adminPool.query(
      `INSERT INTO tenant_audit_heads (tenant_id, head_hash)
       VALUES ('tenant_alpha', 'GENESIS'), ('tenant_beta', 'GENESIS')`
    );

    // Seed Lab 02 Short URLs
    await adminPool.query(
      `INSERT INTO short_urls (code, long_url, clicks)
       VALUES
         ('hot', 'https://shafiktanbir.com/architecture/high-concurrency-patterns', 0),
         ('docs', 'https://github.com/shafiktanbir/system-design-k6-labs', 0)`
    );

    // Seed Lab 04 Ticketmaster Seats (A01 .. A<totalSeats>)
    const seatValues = [];
    const params = [];
    for (let i = 1; i <= totalSeats; i += 1) {
      params.push(`A${String(i).padStart(2, "0")}`);
      seatValues.push(`($${params.length}, 'AVAILABLE')`);
    }
    await adminPool.query(`INSERT INTO seats (seat_id, status) VALUES ${seatValues.join(", ")}`, params);

    // Seed Lab 05 E-Commerce Flash Sale Product + Redis Stage-3 Flash Gate Counter
    await adminPool.query(
      `INSERT INTO products_inventory (sku, title, price_cents, available_qty, reserved_qty, sold_qty)
       VALUES ('sku_gpu_box', 'AI Workstation GPU Unit', 49900, $1, 0, 0)`,
      [flashSaleStock]
    );
    await redis.set("flash:stock:sku_gpu_box", String(flashSaleStock));
  }

  async function healthCheck() {
    const pgRes = await appPool.query("SELECT current_user AS role, version() AS version");
    const pong = await redis.ping();
    return {
      ok: pong === "PONG",
      postgres: {
        connected: true,
        appRole: pgRes.rows[0].role,
        viaPgBouncerTransactionPool: usingPgBouncer,
        port: activeAppPort,
      },
      redis: {
        connected: pong === "PONG",
        url: REDIS_URL,
      },
    };
  }

  async function closeAll() {
    for (const c of extraClients) await c.close();
    await redis.quit().catch(() => redis.disconnect());
    await shortenerStage1Pool.end().catch(() => {});
    await appPool.end().catch(() => {});
    await adminPool.end().catch(() => {});
    infraInstance = null;
  }

  infraInstance = {
    adminPool,
    appPool,
    shortenerStage1Pool,
    redis,
    usingPgBouncer,
    activeAppPort,
    createRedisSubscriber,
    createPgListenClient,
    resetAllLabsData,
    healthCheck,
    closeAll,
  };
  await resetAllLabsData();
  return infraInstance;
}
