// Real Redis 7 Atomic Lua Token-Bucket Provider Rate Shield (Stage 3)
const PROVIDER_TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local nowSec = tonumber(ARGV[2])

local current = redis.call('INCR', key)
if current == 1 then
  redis.call('EXPIRE', key, 1)
end
if current > capacity then
  return 0
end
return 1
`;

export function createNotificationLab(infra) {
  const stats = {
    stage1SyncDelivered: 0,
    stage1LostOnOutage: 0,
    stage2Accepted: 0,
    stage2Deduplicated: 0,
    stage2DrainedDelivered: 0,
    stage2MovedToDlq: 0,
    stage2ReplayedFromDlq: 0,
    stage3RedisAccepted: 0,
    stage3RedisDeduplicated: 0,
  };

  /**
   * STAGE 1 — Simple 3-Component Baseline (User -> Server -> Real PostgreSQL + Inline Sync Provider Wait)
   * Flaws:
   *  1) Blocks the user's HTTP request while waiting on slow external email/SMS provider.
   *  2) No Idempotency-Key constraint -> producer retries spam customers with duplicate rows in PostgreSQL!
   *  3) If provider returns HTTP 500, notification is marked FAILED_LOST with zero retry or DLQ recovery.
   */
  async function stage1SyncSqlWebhook({
    recipient = "user@example.com",
    template = "order_receipt",
    simulateProviderOutage = false,
  }) {
    // Simulate slow inline third-party Twilio/SendGrid HTTP round-trip holding request open
    await new Promise((r) => setTimeout(r, 10));

    if (simulateProviderOutage) {
      await infra.appPool.query(
        `INSERT INTO notifications (channel, priority, recipient, template, status, attempts, last_error)
         VALUES ('webhook', 0, $1, $2, 'FAILED_LOST', 1, 'PROVIDER_HTTP_500_LOST')`,
        [recipient, template]
      );
      stats.stage1LostOnOutage += 1;
      return { status: 502, body: { sent: false, stage: "stage1-sync-sql", error: "PROVIDER_500_NOTIFICATION_LOST" } };
    }

    await infra.appPool.query(
      `INSERT INTO notifications (channel, priority, recipient, template, status, attempts, delivered_at)
       VALUES ('webhook', 0, $1, $2, 'DELIVERED', 1, now())`,
      [recipient, template]
    );
    stats.stage1SyncDelivered += 1;
    return { status: 200, body: { sent: true, stage: "stage1-sync-sql" } };
  }

  /**
   * STAGE 2 — Hardened Inside Real PostgreSQL (202 Accepted + UNIQUE Idempotency + Priority `FOR UPDATE SKIP LOCKED` Worker + DLQ)
   * Uses PostgreSQL's battle-tested partial-indexed `FOR UPDATE SKIP LOCKED` priority queue so 2FA OTPs (`priority=10`)
   * always drain ahead of marketing blasts (`priority=0`), with 3-attempt retry & Dead-Letter Queue (`DLQ`) quarantine.
   */
  async function stage2PostgresSkipLockedEnqueue({
    idempotencyKey,
    channel = "webhook",
    priority = "normal", // 'high' -> 10, 'normal' -> 0
    recipient = "user@example.com",
    template = "receipt",
    simulateTransientOutage = false,
    simulateMalformedPoison = false,
  }) {
    if (!idempotencyKey) {
      return { status: 400, body: { error: "MISSING_IDEMPOTENCY_KEY" } };
    }
    const prioNum = priority === "high" ? 10 : 0;

    const { rows } = await infra.appPool.query(
      `INSERT INTO notifications (
         idempotency_key, channel, priority, recipient, template, status,
         simulate_transient_fail, simulate_malformed_poison
       )
       VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, $7)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [idempotencyKey, channel, prioNum, recipient, template, Boolean(simulateTransientOutage), Boolean(simulateMalformedPoison)]
    );

    if (rows.length === 0) {
      stats.stage2Deduplicated += 1;
      return { status: 202, body: { accepted: true, deduplicated: true, stage: "stage2-postgres-skip-locked" } };
    }

    stats.stage2Accepted += 1;
    return {
      status: 202,
      body: { accepted: true, deduplicated: false, notificationId: rows[0].id, stage: "stage2-postgres-skip-locked" },
    };
  }

  /**
   * Drains pending PostgreSQL queue items using `ORDER BY priority DESC, id ASC FOR UPDATE SKIP LOCKED`.
   */
  async function drainPostgresQueueWorkerSql({ batchSize = 100 } = {}) {
    let processed = 0;
    let deliveredOrder = [];

    // Loop up to max_attempts passes so transient retries reach either DELIVERED or DLQ deterministically
    for (let pass = 0; pass < 4; pass += 1) {
      const client = await infra.appPool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query(
          `SELECT id, template, priority, attempts, max_attempts, simulate_transient_fail, simulate_malformed_poison
           FROM notifications
           WHERE status = 'PENDING'
           ORDER BY priority DESC, id ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED`,
          [batchSize]
        );
        if (rows.length === 0) {
          await client.query("COMMIT");
          break;
        }

        for (const job of rows) {
          processed += 1;
          const nextAttempts = job.attempts + 1;
          const shouldFail = job.simulate_transient_fail || job.simulate_malformed_poison;

          if (shouldFail) {
            if (nextAttempts < job.max_attempts) {
              const backoffMs = 100 * Math.pow(2, nextAttempts - 1);
              await client.query(
                `UPDATE notifications
                 SET attempts = $1,
                     last_error = $2,
                     next_attempt_at = now() + ($3 || ' milliseconds')::interval
                 WHERE id = $4`,
                [
                  nextAttempts,
                  job.simulate_malformed_poison ? "MALFORMED_PAYLOAD_SCHEMA" : "PROVIDER_TRANSIENT_503",
                  String(backoffMs),
                  job.id,
                ]
              );
            } else {
              stats.stage2MovedToDlq += 1;
              await client.query(
                `UPDATE notifications
                 SET status = 'DLQ',
                     attempts = $1,
                     last_error = $2
                 WHERE id = $3`,
                [
                  nextAttempts,
                  job.simulate_malformed_poison ? "QUARANTINED_MALFORMED_POISON" : "QUARANTINED_MAX_RETRIES_EXCEEDED",
                  job.id,
                ]
              );
            }
          } else {
            stats.stage2DrainedDelivered += 1;
            deliveredOrder.push(job.template);
            await client.query(
              `UPDATE notifications
               SET status = 'DELIVERED', attempts = $1, delivered_at = now()
               WHERE id = $2`,
              [nextAttempts, job.id]
            );
          }
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    return { processed, deliveredOrder };
  }

  /**
   * Replays DLQ rows after transient provider recovery: clears `simulate_transient_fail`,
   * while true `simulate_malformed_poison` rows fail again and stay safely quarantined in `DLQ`!
   */
  async function replayDlqSql() {
    const { rowCount } = await infra.appPool.query(
      `UPDATE notifications
       SET status = 'PENDING',
           attempts = 0,
           simulate_transient_fail = false
       WHERE status = 'DLQ'`
    );
    stats.stage2ReplayedFromDlq += rowCount;
    return { replayedCount: rowCount };
  }

  /**
   * STAGE 3 — Scale With Real Redis 7 Atomic `SET NX EX` Dedup + Priority Queues (`queue:high`, `queue:normal`) + Lua Provider Token-Bucket
   * Offloads 50,000+ burst ingest/sec from PostgreSQL lock tables into sub-millisecond Redis memory + async durable flush.
   */
  async function stage3RedisPriorityIngestAndDrain({
    idempotencyKey,
    channel = "sms",
    priority = "normal",
    recipient = "user@example.com",
    template = "2fa_otp",
    providerRateLimitPerSec = 5_000,
  }) {
    if (!idempotencyKey) return { status: 400, body: { error: "MISSING_IDEMPOTENCY_KEY" } };

    const isNew = await infra.redis.set(`ntf:idem:${idempotencyKey}`, "1", "EX", 3600, "NX");
    if (!isNew) {
      stats.stage3RedisDeduplicated += 1;
      return { status: 202, body: { accepted: true, deduplicated: true, stage: "stage3-redis-priority-queue" } };
    }

    const listKey = priority === "high" ? "ntf:queue:high" : "ntf:queue:normal";
    const payload = JSON.stringify({ idempotencyKey, channel, priority, recipient, template });
    await infra.redis.rpush(listKey, payload);
    stats.stage3RedisAccepted += 1;

    // Provider Token-Bucket guard in Redis Lua
    const nowSec = Math.floor(Date.now() / 1000);
    const allowed = await infra.redis.eval(
      PROVIDER_TOKEN_BUCKET_LUA,
      1,
      `ntf:provider:${channel}:${nowSec}`,
      String(providerRateLimitPerSec),
      String(nowSec)
    );

    return {
      status: 202,
      body: {
        accepted: true,
        deduplicated: false,
        stage: "stage3-redis-priority-queue",
        providerTokenAvailable: Number(allowed) === 1,
      },
    };
  }

  async function flushStage3RedisQueuesToPostgres() {
    const ordered = [];
    // Always drain `ntf:queue:high` completely before `ntf:queue:normal`!
    for (const key of ["ntf:queue:high", "ntf:queue:normal"]) {
      while (true) {
        const raw = await infra.redis.lpop(key);
        if (!raw) break;
        const item = JSON.parse(raw);
        ordered.push(item.template);
        await infra.appPool.query(
          `INSERT INTO notifications (idempotency_key, channel, priority, recipient, template, status, attempts, delivered_at)
           VALUES ($1, $2, $3, $4, $5, 'DELIVERED', 1, now())
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [item.idempotencyKey, item.channel, item.priority === "high" ? 10 : 0, item.recipient, item.template]
        );
      }
    }
    return { flushedCount: ordered.length, deliveredOrder: ordered };
  }

  async function getSnapshot() {
    const byStatus = await infra.adminPool.query(
      `SELECT status, COUNT(*)::int AS cnt FROM notifications GROUP BY status`
    );
    const delivered = await infra.adminPool.query(
      `SELECT id, recipient, template, priority, status FROM notifications WHERE status = 'DELIVERED' ORDER BY delivered_at ASC, id ASC LIMIT 20`
    );
    return {
      countsByStatus: Object.fromEntries(byStatus.rows.map((r) => [r.status, r.cnt])),
      recentDelivered: delivered.rows,
      stats: { ...stats },
    };
  }

  return {
    stats,
    stage1SyncSqlWebhook,
    stage2PostgresSkipLockedEnqueue,
    drainPostgresQueueWorkerSql,
    replayDlqSql,
    stage3RedisPriorityIngestAndDrain,
    flushStage3RedisQueuesToPostgres,
    getSnapshot,
  };
}
