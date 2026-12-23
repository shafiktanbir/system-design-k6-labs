import crypto from "node:crypto";

const { publicKey: VOUCHER_PUB_KEY, privateKey: VOUCHER_PRIV_KEY } = crypto.generateKeyPairSync("ed25519");

// Real Redis 7 Atomic Lua Shield (Stage 3):
//  1) Fast idempotency cache lookup (returns cached JSON immediately if key already committed)
//  2) Per-borrower sliding/fixed-second burst shield before PgBouncer/PostgreSQL
const REDIS_PAYMENT_SHIELD_LUA = `
local idemKey = KEYS[1]
local rateKey = KEYS[2]
local maxPerSec = tonumber(ARGV[1])

local cached = redis.call('GET', idemKey)
if cached then
  return {1, cached}
end

local currentRate = redis.call('INCR', rateKey)
if currentRate == 1 then
  redis.call('PEXPIRE', rateKey, 1000)
end
if currentRate > maxPerSec then
  return {-1, tostring(currentRate)}
end

return {0, tostring(currentRate)}
`;

function sha256(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function signX402Voucher(payload) {
  const canonical = JSON.stringify(payload);
  const signature = crypto.sign(null, Buffer.from(canonical), VOUCHER_PRIV_KEY).toString("base64url");
  return { ...payload, signature };
}

export function verifyX402Voucher(voucher) {
  const { signature, ...payload } = voucher;
  return crypto.verify(
    null,
    Buffer.from(JSON.stringify(payload)),
    VOUCHER_PUB_KEY,
    Buffer.from(signature, "base64url")
  );
}

export function createPaymentLedgerLab(infra) {
  const metrics = {
    stage1DoubleSpendApprovals: 0,
    stage2Approved: 0,
    stage2Rejected402: 0,
    stage2IdempotentReplays: 0,
    stage2RlsBlocked: 0,
    stage3RedisIdemCacheHits: 0,
    stage3RedisRateLimited429: 0,
    stage3OutboxSettled: 0,
  };

  /**
   * STAGE 1 — Simple 3-Component Baseline (User -> Server -> Real PostgreSQL)
   * Flaw: Reads `balance_cents` in SQL without row locking or idempotency, pauses across the network/query hop,
   * and subtracts `amount_cents` unconditionally. Under parallel READ COMMITTED requests, real Postgres goes NEGATIVE!
   */
  async function stage1NaiveSql({ tenantId = "tenant_alpha", borrowerId = "borrower_01", amountCents = 2_500 }) {
    const client = await infra.appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL app.rls_bypass_stage1 = 'on'");

      const { rows } = await client.query(
        `SELECT balance_cents FROM wallets WHERE tenant_id = $1 AND borrower_id = $2`,
        [tenantId, borrowerId]
      );
      if (rows.length === 0) {
        await client.query("ROLLBACK");
        return { status: 404, body: { error: "WALLET_NOT_FOUND" } };
      }

      const currentBalance = Number(rows[0].balance_cents);
      if (currentBalance < amountCents) {
        await client.query("ROLLBACK");
        return { status: 402, body: { approved: false, stage: "stage1-naive-sql", balanceCents: currentBalance } };
      }

      // Small network/validation hop inside transaction lets concurrent READ COMMITTED readers see old balance!
      await client.query("SELECT pg_sleep(0.012)");

      const upd = await client.query(
        `UPDATE wallets
         SET balance_cents = balance_cents - $1, updated_at = now()
         WHERE tenant_id = $2 AND borrower_id = $3
         RETURNING balance_cents`,
        [amountCents, tenantId, borrowerId]
      );
      await client.query("COMMIT");

      metrics.stage1DoubleSpendApprovals += 1;
      return {
        status: 200,
        body: {
          approved: true,
          stage: "stage1-naive-sql",
          remainingBalanceCents: Number(upd.rows[0].balance_cents),
        },
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * STAGE 2 — Hardened Inside Real PostgreSQL (PgBouncer Transaction Pool + SET LOCAL FORCE RLS + Atomic SQL + SHA-256 Chain)
   * Zero Redis required yet: fixes 100% of double-spends, cross-tenant leaks, and retry duplicates using pure ACID SQL.
   */
  async function stage2HardenedSql({
    tenantId = "tenant_alpha",
    borrowerId = "borrower_01",
    merchant = "0xMerchantDataApi",
    amountCents = 2_500,
    idempotencyKey,
  }) {
    if (!idempotencyKey) {
      return { status: 400, body: { error: "MISSING_IDEMPOTENCY_KEY" } };
    }
    const payloadHash = sha256(JSON.stringify({ tenantId, borrowerId, merchant, amountCents }));

    let client;
    try {
      client = await infra.appPool.connect();
    } catch {
      // Fail-Closed (503): Financial ledgers reject safely when DB is unreachable
      return { status: 503, body: { error: "FAIL_CLOSED_DB_UNAVAILABLE" } };
    }

    try {
      await client.query("BEGIN");
      // Serialize concurrent in-flight retries sharing the exact same (tenant_id, idempotency_key)
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1 || ':' || $2))`, [tenantId, idempotencyKey]);
      // Critical PgBouncer Transaction-Pooling + PostgreSQL FORCE ROW LEVEL SECURITY pattern:
      await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [tenantId]);

      // 1. Check Idempotency Table (serialize identical key retries safely)
      const existingIdem = await client.query(
        `SELECT payload_sha256, http_status, response_body
         FROM payment_idempotency_keys
         WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, idempotencyKey]
      );
      if (existingIdem.rows.length > 0) {
        await client.query("ROLLBACK");
        if (existingIdem.rows[0].payload_sha256 !== payloadHash) {
          return { status: 409, body: { error: "IDEMPOTENCY_KEY_PAYLOAD_CONFLICT" } };
        }
        metrics.stage2IdempotentReplays += 1;
        return {
          status: existingIdem.rows[0].http_status,
          body: { ...existingIdem.rows[0].response_body, idempotentReplay: true },
        };
      }

      // 2. Verify wallet visibility under PostgreSQL FORCE ROW LEVEL SECURITY
      const walletLookup = await client.query(
        `SELECT balance_cents, max_per_tx_cents FROM wallets WHERE borrower_id = $1 FOR UPDATE`,
        [borrowerId]
      );
      if (walletLookup.rows.length === 0) {
        await client.query("ROLLBACK");
        metrics.stage2RlsBlocked += 1;
        return { status: 403, body: { error: "RLS_TENANT_ISOLATION_BLOCKED_OR_NOT_FOUND" } };
      }

      const wallet = walletLookup.rows[0];
      let httpStatus;
      let decision;
      let newBalanceCents = Number(wallet.balance_cents);

      if (amountCents > Number(wallet.max_per_tx_cents)) {
        httpStatus = 403;
        decision = "POLICY_MAX_PER_TX_DENIED";
      } else if (newBalanceCents < amountCents) {
        httpStatus = 402;
        decision = "INSUFFICIENT_CREDIT";
        metrics.stage2Rejected402 += 1;
      } else {
        const debitRes = await client.query(
          `UPDATE wallets
           SET balance_cents = balance_cents - $1, updated_at = now()
           WHERE borrower_id = $2 AND balance_cents >= $1
           RETURNING balance_cents`,
          [amountCents, borrowerId]
        );
        newBalanceCents = Number(debitRes.rows[0].balance_cents);
        httpStatus = 200;
        decision = "APPROVED";
        metrics.stage2Approved += 1;
      }

      // 3. Serialize per-tenant SHA-256 tamper-evident audit hash chain inside the exact same ACID transaction
      const headRes = await client.query(
        `SELECT head_hash FROM tenant_audit_heads WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId]
      );
      const prevHash = headRes.rows[0]?.head_hash || "GENESIS";
      const entryHash = sha256(`${prevHash}|${tenantId}|${borrowerId}|${idempotencyKey}|${decision}|${amountCents}`);

      await client.query(
        `INSERT INTO audit_ledger (tenant_id, borrower_id, idempotency_key, decision, amount_cents, prev_hash, entry_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [tenantId, borrowerId, idempotencyKey, decision, amountCents, prevHash, entryHash]
      );
      await client.query(
        `INSERT INTO tenant_audit_heads (tenant_id, head_hash)
         VALUES ($1, $2)
         ON CONFLICT (tenant_id) DO UPDATE SET head_hash = EXCLUDED.head_hash`,
        [tenantId, entryHash]
      );

      let voucher = null;
      if (httpStatus === 200) {
        const voucherId = `vch_${idempotencyKey}`;
        voucher = signX402Voucher({
          voucherId,
          tenantId,
          borrowerId,
          merchant,
          amountCents,
          auditHash: entryHash,
        });
        await client.query(
          `INSERT INTO settlement_outbox (tenant_id, borrower_id, voucher_id, merchant, amount_cents, voucher_json)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [tenantId, borrowerId, voucherId, merchant, amountCents, JSON.stringify(voucher)]
        );
      }

      const responseBody = {
        approved: httpStatus === 200,
        stage: "stage2-hardened-postgres-sql",
        decision,
        remainingBalanceCents: newBalanceCents,
        auditEntryHash: entryHash,
        ...(voucher ? { voucher } : {}),
      };

      const idemInsert = await client.query(
        `INSERT INTO payment_idempotency_keys (tenant_id, idempotency_key, payload_sha256, http_status, response_body)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
         RETURNING idempotency_key`,
        [tenantId, idempotencyKey, payloadHash, httpStatus, JSON.stringify(responseBody)]
      );

      if (idemInsert.rows.length === 0) {
        // Concurrent identical idempotency key won the race cleanly — rollback and replay winner!
        await client.query("ROLLBACK");
        const winner = await infra.appPool.query(
          `SELECT http_status, response_body FROM payment_idempotency_keys WHERE tenant_id = $1 AND idempotency_key = $2`,
          [tenantId, idempotencyKey]
        );
        metrics.stage2IdempotentReplays += 1;
        return { status: winner.rows[0].http_status, body: { ...winner.rows[0].response_body, idempotentReplay: true } };
      }

      await client.query("COMMIT");
      return { status: httpStatus, body: responseBody };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * STAGE 3 — Scale With Real Redis 7 Lua Concurrency/Retry Shield + Hardened Postgres Ledger + Async Outbox Batch Worker
   * Absorbs 10,000+ retry/rate storms in Redis Lua (<0.5ms) so only legitimate net-new debits hit PostgreSQL.
   */
  async function stage3RedisLuaAndOutbox({
    tenantId = "tenant_alpha",
    borrowerId = "borrower_01",
    merchant = "0xMerchantDataApi",
    amountCents = 2_500,
    idempotencyKey,
    maxRequestsPerSec = 500,
  }) {
    if (!idempotencyKey) {
      return { status: 400, body: { error: "MISSING_IDEMPOTENCY_KEY" } };
    }

    const payloadHash = sha256(JSON.stringify({ tenantId, borrowerId, merchant, amountCents }));
    const redisIdemKey = `pay:idem:${tenantId}:${idempotencyKey}`;
    const secBucket = Math.floor(Date.now() / 1000);
    const redisRateKey = `pay:rate:${tenantId}:${borrowerId}:${secBucket}`;

    const [shieldCode, shieldVal] = await infra.redis.eval(
      REDIS_PAYMENT_SHIELD_LUA,
      2,
      redisIdemKey,
      redisRateKey,
      String(maxRequestsPerSec)
    );

    if (Number(shieldCode) === 1) {
      const cached = JSON.parse(shieldVal);
      if (cached.payloadHash !== payloadHash) {
        return { status: 409, body: { error: "IDEMPOTENCY_KEY_PAYLOAD_CONFLICT" } };
      }
      metrics.stage3RedisIdemCacheHits += 1;
      return {
        status: cached.status,
        body: { ...cached.body, stage: "stage3-redis-lua-cache-hit", idempotentReplay: true },
      };
    }

    if (Number(shieldCode) === -1) {
      metrics.stage3RedisRateLimited429 += 1;
      return {
        status: 429,
        body: { approved: false, stage: "stage3-redis-lua-shield", error: "REDIS_LUA_RATE_LIMIT_SHIELD" },
      };
    }

    const durableResult = await stage2HardenedSql({
      tenantId,
      borrowerId,
      merchant,
      amountCents,
      idempotencyKey,
    });

    const stage3Body = { ...durableResult.body, stage: "stage3-redis-lua-plus-postgres-acid" };
    await infra.redis.set(
      redisIdemKey,
      JSON.stringify({ payloadHash, status: durableResult.status, body: stage3Body }),
      "EX",
      300
    );

    return { status: durableResult.status, body: stage3Body };
  }

  /**
   * Async Outbox Settlement Worker (Stage 3): drains `settlement_outbox` using PostgreSQL `FOR UPDATE SKIP LOCKED`
   * and settles vouchers in batches (e.g., Base L2 USDC batch settlement).
   */
  async function settlePendingOutboxBatchSql({ batchSize = 100 } = {}) {
    const client = await infra.appPool.connect();
    try {
      await client.query("BEGIN");
      const pending = await client.query(
        `SELECT id, amount_cents
         FROM settlement_outbox
         WHERE status = 'PENDING'
         ORDER BY id ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize]
      );
      if (pending.rows.length === 0) {
        await client.query("COMMIT");
        return { settledCount: 0, totalSettledCents: 0 };
      }
      const ids = pending.rows.map((r) => r.id);
      const totalCents = pending.rows.reduce((sum, r) => sum + Number(r.amount_cents), 0);
      const batchTxHash = `0xbase_${sha256(ids.join(",") + Date.now()).slice(0, 24)}`;

      await client.query(
        `UPDATE settlement_outbox
         SET status = 'SETTLED', settled_tx_hash = $1
         WHERE id = ANY($2::bigint[])`,
        [batchTxHash, ids]
      );
      await client.query("COMMIT");
      metrics.stage3OutboxSettled += ids.length;
      return { settledCount: ids.length, totalSettledCents: totalCents, batchTxHash };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function verifyAuditChainSql(tenantId = "tenant_alpha") {
    const { rows } = await infra.adminPool.query(
      `SELECT seq, tenant_id, borrower_id, idempotency_key, decision, amount_cents, prev_hash, entry_hash
       FROM audit_ledger
       WHERE tenant_id = $1
       ORDER BY seq ASC`,
      [tenantId]
    );
    let expectedPrev = "GENESIS";
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      if (r.prev_hash !== expectedPrev) {
        return { valid: false, brokenAtSeq: r.seq, checkedRows: rows.length };
      }
      const recomputed = sha256(
        `${r.prev_hash}|${r.tenant_id}|${r.borrower_id}|${r.idempotency_key}|${r.decision}|${r.amount_cents}`
      );
      if (recomputed !== r.entry_hash) {
        return { valid: false, brokenAtSeq: r.seq, checkedRows: rows.length };
      }
      expectedPrev = r.entry_hash;
    }
    return { valid: true, checkedRows: rows.length, headHash: expectedPrev };
  }

  async function getSnapshot({ tenantId = "tenant_alpha", borrowerId = "borrower_01" } = {}) {
    const w = await infra.adminPool.query(
      `SELECT balance_cents, credit_limit_cents FROM wallets WHERE tenant_id = $1 AND borrower_id = $2`,
      [tenantId, borrowerId]
    );
    const outbox = await infra.adminPool.query(
      `SELECT status, COUNT(*)::int AS cnt FROM settlement_outbox GROUP BY status`
    );
    const chain = await verifyAuditChainSql(tenantId);
    const balanceCents = w.rows[0] ? Number(w.rows[0].balance_cents) : 0;
    const limitCents = w.rows[0] ? Number(w.rows[0].credit_limit_cents) : 0;

    return {
      balanceCents,
      creditLimitCents: limitCents,
      totalSpentCents: limitCents - balanceCents,
      auditChain: chain,
      outboxByStatus: Object.fromEntries(outbox.rows.map((r) => [r.status, r.cnt])),
      metrics: { ...metrics },
    };
  }

  return {
    metrics,
    stage1NaiveSql,
    stage2HardenedSql,
    stage3RedisLuaAndOutbox,
    settlePendingOutboxBatchSql,
    verifyAuditChainSql,
    verifyX402Voucher,
    getSnapshot,
  };
}
