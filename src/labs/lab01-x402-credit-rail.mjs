import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Lab 01 — AI-Agent x402 Credit Rail & Double-Spend Prevention Simulation
 *
 * Compares:
 *  - v0 Naive: Read -> async gap -> check -> subtract (TOCTOU race, no idempotency, fail-open).
 *  - v1 Hardened:
 *      1. Fail-closed gate when state store is degraded (HTTP 503).
 *      2. Fast sliding-window per-agent rate limiter + hot idempotency cache.
 *      3. Deterministic policy interceptor (per-tx cap, merchant allowlist, retry budget).
 *      4. Transaction-scoped tenant context (SET LOCAL equivalent via AsyncLocalStorage).
 *      5. Serialized per-borrower atomic ACID debit + payload-hashed Idempotency-Key.
 *      6. Asymmetric Ed25519 payment voucher signing strictly AFTER durable commit.
 *      7. Canonical SHA-256 hash-chained append-only audit log + batched USDC settlement.
 */

function canonicalStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
}

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createX402CreditRailLab() {
  // Strict key separation: isolated Ed25519 voucher-signing keypair (merchants only receive publicKey)
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const txTenantContext = new AsyncLocalStorage();

  const state = {
    storeDegraded: false,
    // v0 naive credit lines
    naiveBalances: new Map(),
    naiveLedger: [],
    // v1 hardened multi-tenant credit lines
    creditLines: new Map(), // key: `${tenantId}:${borrowerId}` -> { limitCents, availableCents, policy }
    borrowerLocks: new Map(), // per-borrower mutex simulating PostgreSQL row lock (SELECT ... FOR UPDATE)
    tenantAuditLocks: new Map(), // per-tenant mutex ensuring prevHash -> entryHash audit chain never forks across concurrent borrowers
    idempotencyStore: new Map(), // key: `${tenantId}:${idempotencyKey}` -> { requestHash, status, body }
    rateWindows: new Map(), // key: agentId -> number[] timestamps
    ledgerEntries: [],
    outboxEvents: [],
    auditLogs: [], // Object.freeze() append-only rows chained by prevHash -> entryHash
    capturedVouchers: new Map(), // nonce -> voucher
    settledBatches: [],
    metrics: {
      v0ApprovedCount: 0,
      v1ApprovedCount: 0,
      v1IdempotentHits: 0,
      v1RateLimited: 0,
      v1FailClosedRejects: 0,
      v1InsufficientCreditRejects: 0,
      v1PolicyRejects: 0,
    },
  };

  function seedBorrower({
    tenantId = "tenant_alpha",
    borrowerId = "borrower_01",
    limitCents = 10_000, // $100.00
    maxPerTxCents = 5_000, // $50.00
    allowedMerchants = ["0xMerchantDataApi", "0xMerchantSandboxGpu"],
    maxRequestsPerSec = 500,
  } = {}) {
    state.naiveBalances.set(borrowerId, limitCents);
    state.creditLines.set(`${tenantId}:${borrowerId}`, {
      tenantId,
      borrowerId,
      limitCents,
      availableCents: limitCents,
      policy: {
        maxPerTxCents,
        allowedMerchants,
        maxRetries: 5,
        maxRequestsPerSec,
      },
    });
  }

  seedBorrower();

  function setStoreDegraded(degraded) {
    state.storeDegraded = Boolean(degraded);
  }

  // Simulates PgBouncer transaction-mode SET LOCAL app.current_tenant_id
  async function withTenantTransaction(tenantId, fn) {
    if (!tenantId || typeof tenantId !== "string") {
      const err = new Error("FAIL_CLOSED_MISSING_TENANT_CONTEXT");
      err.statusCode = 403;
      throw err;
    }
    return txTenantContext.run({ tenantId }, fn);
  }

  function requireCurrentTenant() {
    const ctx = txTenantContext.getStore();
    if (!ctx || !ctx.tenantId) {
      const err = new Error("RLS_FAIL_CLOSED_NO_ACTIVE_TX_TENANT");
      err.statusCode = 403;
      throw err;
    }
    return ctx.tenantId;
  }

  // Serializes writes on a single borrower row (mirrors PostgreSQL row-level lock)
  async function withBorrowerRowLock(lockKey, fn) {
    const prev = state.borrowerLocks.get(lockKey) ?? Promise.resolve();
    let release;
    const next = new Promise((res) => {
      release = res;
    });
    state.borrowerLocks.set(lockKey, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * v0 NAIVE AUTHORIZATION (Intentional Breakpoint)
   * Demonstrates classic TOCTOU double-spend under parallel AI-agent requests.
   */
  async function authorizeNaiveV0({ borrowerId = "borrower_01", amountCents = 2_500, merchant = "0xMerchantDataApi" }) {
    // Bug 1: Fail-open when state check hiccups
    const current = state.naiveBalances.get(borrowerId) ?? 0;
    if (current < amountCents) {
      return { status: 402, body: { approved: false, reason: "INSUFFICIENT_CREDIT", availableCents: current } };
    }
    // Bug 2: Non-atomic gap between READ and WRITE (simulates 2ms network/DB round-trip)
    await sleep(2);
    const nextAvailable = (state.naiveBalances.get(borrowerId) ?? 0) - amountCents;
    state.naiveBalances.set(borrowerId, nextAvailable);
    state.naiveLedger.push({ borrowerId, amountCents, merchant, remainingAfter: nextAvailable });
    state.metrics.v0ApprovedCount += 1;
    return {
      status: 200,
      body: {
        approved: true,
        mode: "v0-naive",
        amountCents,
        availableCents: nextAvailable,
      },
    };
  }

  function checkSlidingWindowRateLimit(agentId, maxPerSec) {
    const now = Date.now();
    const windowStart = now - 1_000;
    const history = (state.rateWindows.get(agentId) ?? []).filter((t) => t > windowStart);
    if (history.length >= maxPerSec) {
      state.rateWindows.set(agentId, history);
      return false;
    }
    history.push(now);
    state.rateWindows.set(agentId, history);
    return true;
  }

  function signVoucher(voucherPayload) {
    const canonical = canonicalStringify(voucherPayload);
    const signature = crypto.sign(null, Buffer.from(canonical), privateKey).toString("base64url");
    return { ...voucherPayload, signature };
  }

  function verifyVoucherSignature(signedVoucher) {
    if (!signedVoucher || typeof signedVoucher !== "object" || !signedVoucher.signature) {
      return false;
    }
    const { signature, ...payload } = signedVoucher;
    try {
      const canonical = canonicalStringify(payload);
      return crypto.verify(null, Buffer.from(canonical), publicKey, Buffer.from(signature, "base64url"));
    } catch {
      return false;
    }
  }

  // Serializes audit hash-chain appends per tenant so concurrent borrowers in the same tenant never fork prevHash
  async function appendAuditRecord({ tenantId, agentId, borrowerId, merchant, amountCents, decision, reason }) {
    const prev = state.tenantAuditLocks.get(tenantId) ?? Promise.resolve();
    let release;
    const next = new Promise((res) => {
      release = res;
    });
    state.tenantAuditLocks.set(tenantId, prev.then(() => next));
    await prev;
    try {
      const tenantLogs = state.auditLogs.filter((r) => r.tenantId === tenantId);
      const prevHash = tenantLogs.length > 0 ? tenantLogs[tenantLogs.length - 1].entryHash : "GENESIS";
      const index = state.auditLogs.length + 1;
      const payload = {
        index,
        tenantId,
        agentId,
        borrowerId,
        merchant,
        amountCents,
        decision,
        reason,
        prevHash,
      };
      const canonicalPayload = canonicalStringify(payload);
      const entryHash = sha256Hex(canonicalPayload);
      // Append-only immutable seal (Object.freeze mirrors PostgreSQL REVOKE UPDATE, DELETE)
      const frozenRecord = Object.freeze({ ...payload, canonicalPayload, entryHash });
      state.auditLogs.push(frozenRecord);
      return frozenRecord;
    } finally {
      release();
    }
  }

  /**
   * v1 HARDENED AUTHORIZATION
   * Fail-closed + rate shield + deterministic policy middleware + SET LOCAL tenant RLS +
   * synchronous atomic ledger commit + Ed25519 voucher + SHA-256 hash-chained audit trail.
   */
  async function authorizeHardenedV1({
    tenantId,
    agentId = "agent_coder_01",
    borrowerId = "borrower_01",
    merchant = "0xMerchantDataApi",
    amountCents = 2_500,
    nonce,
    idempotencyKey,
    retryCount = 0,
  }) {
    // 1. Fail-Closed Posture for Money
    if (state.storeDegraded) {
      state.metrics.v1FailClosedRejects += 1;
      return {
        status: 503,
        body: { approved: false, error: "FAIL_CLOSED_STATE_UNAVAILABLE" },
      };
    }

    if (!idempotencyKey) {
      return { status: 400, body: { approved: false, error: "MISSING_IDEMPOTENCY_KEY" } };
    }

    return withTenantTransaction(tenantId, async () => {
      const activeTenant = requireCurrentTenant();
      const rowKey = `${activeTenant}:${borrowerId}`;
      const idemCompositeKey = `${activeTenant}:${idempotencyKey}`;
      const requestHash = sha256Hex(
        canonicalStringify({ activeTenant, borrowerId, merchant, amountCents })
      );

      // 2. Fast Hot Idempotency Shield
      const existing = state.idempotencyStore.get(idemCompositeKey);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          return {
            status: 409,
            body: { approved: false, error: "IDEMPOTENCY_KEY_PAYLOAD_CONFLICT" },
          };
        }
        state.metrics.v1IdempotentHits += 1;
        return { status: existing.status, body: { ...existing.body, idempotentReplay: true } };
      }

      const account = state.creditLines.get(rowKey);
      if (!account || account.tenantId !== activeTenant) {
        // RLS fail-closed: cross-tenant lookup sees zero rows
        return { status: 404, body: { approved: false, error: "CREDIT_LINE_NOT_FOUND_IN_TENANT" } };
      }

      // 3. Per-Agent Sliding-Window Rate Limiter
      if (!checkSlidingWindowRateLimit(agentId, account.policy.maxRequestsPerSec)) {
        state.metrics.v1RateLimited += 1;
        return { status: 429, body: { approved: false, error: "AGENT_RATE_LIMIT_EXCEEDED" } };
      }

      // 4. Deterministic Policy Interceptor (outside the LLM prompt)
      if (retryCount > account.policy.maxRetries) {
        state.metrics.v1PolicyRejects += 1;
        await appendAuditRecord({
          tenantId: activeTenant,
          agentId,
          borrowerId,
          merchant,
          amountCents,
          decision: "DENIED",
          reason: "RETRY_BUDGET_EXCEEDED",
        });
        return { status: 429, body: { approved: false, error: "POLICY_RETRY_BUDGET_EXCEEDED" } };
      }

      if (amountCents <= 0 || amountCents > account.policy.maxPerTxCents) {
        state.metrics.v1PolicyRejects += 1;
        await appendAuditRecord({
          tenantId: activeTenant,
          agentId,
          borrowerId,
          merchant,
          amountCents,
          decision: "DENIED",
          reason: "PER_TX_CAP_EXCEEDED",
        });
        return { status: 403, body: { approved: false, error: "POLICY_PER_TX_LIMIT_EXCEEDED" } };
      }

      if (!account.policy.allowedMerchants.includes(merchant)) {
        state.metrics.v1PolicyRejects += 1;
        await appendAuditRecord({
          tenantId: activeTenant,
          agentId,
          borrowerId,
          merchant,
          amountCents,
          decision: "DENIED",
          reason: "MERCHANT_NOT_ALLOWLISTED",
        });
        return { status: 403, body: { approved: false, error: "POLICY_MERCHANT_NOT_ALLOWED" } };
      }

      // 5. Synchronous Atomic PostgreSQL-style Row Lock + Conditional Debit + Audit Seal
      return withBorrowerRowLock(rowKey, async () => {
        // Re-check idempotency inside the lock (serializable double-check)
        const lockedExisting = state.idempotencyStore.get(idemCompositeKey);
        if (lockedExisting) {
          if (lockedExisting.requestHash !== requestHash) {
            return {
              status: 409,
              body: { approved: false, error: "IDEMPOTENCY_KEY_PAYLOAD_CONFLICT" },
            };
          }
          state.metrics.v1IdempotentHits += 1;
          return {
            status: lockedExisting.status,
            body: { ...lockedExisting.body, idempotentReplay: true },
          };
        }

        if (account.availableCents < amountCents) {
          state.metrics.v1InsufficientCreditRejects += 1;
          const deniedAudit = await appendAuditRecord({
            tenantId: activeTenant,
            agentId,
            borrowerId,
            merchant,
            amountCents,
            decision: "DENIED",
            reason: "INSUFFICIENT_AVAILABLE_CREDIT",
          });
          const deniedResp = {
            status: 402,
            body: {
              approved: false,
              error: "CREDIT_LIMIT_EXCEEDED",
              availableCents: account.availableCents,
              auditHash: deniedAudit.entryHash,
            },
          };
          state.idempotencyStore.set(idemCompositeKey, { requestHash, ...deniedResp });
          return deniedResp;
        }

        // Atomic debit
        account.availableCents -= amountCents;
        const voucherNonce = nonce || crypto.randomUUID();

        const ledgerId = `led_${state.ledgerEntries.length + 1}`;
        state.ledgerEntries.push(
          Object.freeze({
            ledgerId,
            tenantId: activeTenant,
            borrowerId,
            agentId,
            merchant,
            debitCents: amountCents,
            balanceAfterCents: account.availableCents,
            voucherNonce,
          })
        );

        const auditRecord = await appendAuditRecord({
          tenantId: activeTenant,
          agentId,
          borrowerId,
          merchant,
          amountCents,
          decision: "APPROVED",
          reason: "ATOMIC_CREDIT_DEBIT_COMMITTED",
        });

        // 6. Sign Ed25519 x402 Voucher ONLY AFTER durable debit + audit seal succeed
        const voucher = signVoucher({
          scheme: "x402-credit-ed25519",
          network: "base-usdc",
          tenantId: activeTenant,
          borrowerId,
          agentId,
          merchant,
          amountCents,
          nonce: voucherNonce,
          expiresAt: Date.now() + 60_000,
        });

        state.outboxEvents.push({
          eventType: "VOUCHER_AUTHORIZED",
          ledgerId,
          voucherNonce,
          amountCents,
          merchant,
        });

        state.metrics.v1ApprovedCount += 1;
        const response = {
          status: 200,
          body: {
            approved: true,
            mode: "v1-hardened",
            ledgerId,
            availableCents: account.availableCents,
            auditHash: auditRecord.entryHash,
            voucher,
          },
        };
        state.idempotencyStore.set(idemCompositeKey, { requestHash, ...response });
        return response;
      });
    });
  }

  /**
   * x402 Merchant Endpoint:
   *  - Without X-PAYMENT header -> returns HTTP 402 Payment Required + invoice terms.
   *  - With X-PAYMENT header -> verifies Ed25519 signature, blocks nonce replay, captures for batch settlement.
   */
  function handleMerchantRequest({ paymentHeader, requiredCents = 2_500, merchant = "0xMerchantDataApi" } = {}) {
    if (!paymentHeader) {
      return {
        status: 402,
        body: {
          protocol: "x402",
          network: "base-usdc",
          merchant,
          amountCents: requiredCents,
          nonce: crypto.randomUUID(),
          message: "HTTP 402 Payment Required: attach signed voucher in X-PAYMENT header",
        },
      };
    }

    let voucher;
    try {
      voucher = typeof paymentHeader === "string" ? JSON.parse(paymentHeader) : paymentHeader;
    } catch {
      return { status: 400, body: { error: "MALFORMED_X_PAYMENT_HEADER" } };
    }

    if (!verifyVoucherSignature(voucher)) {
      return { status: 402, body: { error: "INVALID_VOUCHER_SIGNATURE" } };
    }
    if (voucher.merchant !== merchant || voucher.amountCents < requiredCents) {
      return { status: 402, body: { error: "VOUCHER_TERMS_MISMATCH" } };
    }
    if (voucher.expiresAt < Date.now()) {
      return { status: 402, body: { error: "VOUCHER_EXPIRED" } };
    }
    if (state.capturedVouchers.has(voucher.nonce)) {
      return { status: 409, body: { error: "VOUCHER_NONCE_ALREADY_CAPTURED" } };
    }

    state.capturedVouchers.set(voucher.nonce, { ...voucher, settled: false });
    return {
      status: 200,
      body: {
        ok: true,
        settledMode: "batched-base-usdc",
        capturedNonce: voucher.nonce,
        data: { feed: "premium-market-signal", latencyMs: 1.2 },
      },
    };
  }

  /**
   * Async Post-Commit Settlement Worker:
   * Drains unsettled vouchers into one batched Base USDC settlement transaction.
   */
  function settleCapturedVouchersBatch({ maxBatchSize = 500 } = {}) {
    const unsettled = [];
    for (const v of state.capturedVouchers.values()) {
      if (!v.settled && unsettled.length < maxBatchSize) {
        unsettled.push(v);
      }
    }
    if (unsettled.length === 0) {
      return { settledCount: 0, totalSettledCents: 0, txHash: null };
    }
    let totalSettledCents = 0;
    for (const v of unsettled) {
      v.settled = true;
      totalSettledCents += v.amountCents;
    }
    const txHash = `0xbase_${sha256Hex(unsettled.map((u) => u.nonce).join(":")).slice(0, 32)}`;
    const batchRecord = {
      batchId: `batch_${state.settledBatches.length + 1}`,
      settledCount: unsettled.length,
      totalSettledCents,
      network: "base-usdc",
      contract: "Creditor.sol",
      txHash,
    };
    state.settledBatches.push(batchRecord);
    return batchRecord;
  }

  /**
   * Cryptographically verifies the SHA-256 hash chain for a tenant's audit log.
   */
  function verifyAuditChain(tenantId) {
    const rows = state.auditLogs.filter((r) => r.tenantId === tenantId);
    let expectedPrev = "GENESIS";
    for (const row of rows) {
      if (row.prevHash !== expectedPrev) {
        return { valid: false, brokenAtIndex: row.index, reason: "PREV_HASH_MISMATCH" };
      }
      const recomputed = sha256Hex(
        canonicalStringify({
          index: row.index,
          tenantId: row.tenantId,
          agentId: row.agentId,
          borrowerId: row.borrowerId,
          merchant: row.merchant,
          amountCents: row.amountCents,
          decision: row.decision,
          reason: row.reason,
          prevHash: row.prevHash,
        })
      );
      if (recomputed !== row.entryHash) {
        return { valid: false, brokenAtIndex: row.index, reason: "ENTRY_HASH_TAMPERED" };
      }
      expectedPrev = row.entryHash;
    }
    return { valid: true, checkedRows: rows.length, headHash: expectedPrev };
  }

  function getSnapshot({ tenantId = "tenant_alpha", borrowerId = "borrower_01" } = {}) {
    const acct = state.creditLines.get(`${tenantId}:${borrowerId}`);
    return {
      naiveAvailableCents: state.naiveBalances.get(borrowerId) ?? null,
      naiveTotalSpentCents: state.naiveLedger
        .filter((e) => e.borrowerId === borrowerId)
        .reduce((acc, e) => acc + e.amountCents, 0),
      hardenedAvailableCents: acct ? acct.availableCents : null,
      hardenedLimitCents: acct ? acct.limitCents : null,
      hardenedTotalSpentCents: state.ledgerEntries
        .filter((e) => e.tenantId === tenantId && e.borrowerId === borrowerId)
        .reduce((acc, e) => acc + e.debitCents, 0),
      auditChain: verifyAuditChain(tenantId),
      settledBatches: state.settledBatches.length,
      metrics: { ...state.metrics },
    };
  }

  return {
    state,
    seedBorrower,
    setStoreDegraded,
    authorizeNaiveV0,
    authorizeHardenedV1,
    handleMerchantRequest,
    settleCapturedVouchersBatch,
    verifyAuditChain,
    getSnapshot,
  };
}
