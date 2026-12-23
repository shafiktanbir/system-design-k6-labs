/**
 * Lab 03 — Resilient Multi-Channel Notification Pipeline (Queue, Idempotency & DLQ)
 *
 * Compares:
 *  - v0 Naive (`sendNaiveV0`):
 *      1. Calls external email/SMS/webhook provider synchronously inside the user's HTTP request (slow P99).
 *      2. No Idempotency-Key deduplication -> upstream retries spam customers with duplicate notifications!
 *      3. No queue or DLQ -> if the provider returns HTTP 500 during an outage, the notification is lost forever.
 *  - v1 Hardened (`enqueueHardenedV1` + `drainQueueWorker` + `replayDlq`):
 *      1. Fast HTTP 202 Accepted ingestion into an async queue.
 *      2. Idempotency-Key deduplication so producer retries never double-notify users.
 *      3. Bounded retry attempts with exponential-backoff scheduling (`nextAttemptAt`) and quarantine into a
 *         Dead-Letter Queue (DLQ): transient provider outages succeed cleanly on `replayDlq()` once the provider
 *         recovers (`setProviderFailing(false)`), while permanently malformed poison payloads stay quarantined!
 *
 * In Real Multi-Pod Production:
 *  - Queue = RabbitMQ (with Publisher Confirms + DLX) or Kafka partitioned by `recipient_id`, with separate priority
 *    topics so a 1M marketing blast never delays 2FA OTP SMS codes.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createNotificationPipelineLab({ maxAttempts = 3, providerLatencyMs = 8 } = {}) {
  const seenKeys = new Map(); // idempotencyKey -> jobId
  const queue = [];
  const delivered = [];
  const v0Delivered = [];
  const dlq = [];
  let providerFailing = false;

  const stats = {
    v0SentCount: 0,
    v0DuplicateSpamCount: 0,
    v0LostOnOutageCount: 0,
    ingested: 0,
    deduplicated: 0,
    deliveredCount: 0,
    retriedCount: 0,
    dlqCount: 0,
    replayedFromDlq: 0,
  };

  function setProviderFailing(failing) {
    providerFailing = Boolean(failing);
  }

  // v0 Naive: synchronous blocking call, zero deduplication, permanent loss on provider 500 outage
  const v0RecipientsSeen = new Set();
  async function sendNaiveV0({ messageKey, recipient, template }) {
    await sleep(providerLatencyMs); // user's HTTP request hangs waiting for external provider!
    if (providerFailing) {
      stats.v0LostOnOutageCount += 1;
      return { status: 502, body: { sent: false, error: "PROVIDER_500_NOTIFICATION_LOST_FOREVER" } };
    }
    if (messageKey && v0RecipientsSeen.has(messageKey)) {
      stats.v0DuplicateSpamCount += 1;
    }
    if (messageKey) v0RecipientsSeen.add(messageKey);
    stats.v0SentCount += 1;
    v0Delivered.push({ recipient, template });
    return { status: 200, body: { sent: true, mode: "v0-naive" } };
  }

  function enqueueHardenedV1({
    idempotencyKey,
    channel = "webhook",
    priority = "normal",
    recipient,
    template,
    simulateTransientOutage = false,
    simulateMalformedPoison = false,
    simulatePoison = false, // backward-compat alias for transient provider failure drill
  }) {
    if (!idempotencyKey) {
      return { status: 400, body: { error: "MISSING_IDEMPOTENCY_KEY" } };
    }
    if (seenKeys.has(idempotencyKey)) {
      stats.deduplicated += 1;
      return {
        status: 202,
        body: { accepted: true, deduplicated: true, jobId: seenKeys.get(idempotencyKey) },
      };
    }

    const jobId = `ntf_${stats.ingested + 1}`;
    seenKeys.set(idempotencyKey, jobId);
    stats.ingested += 1;
    const job = {
      jobId,
      idempotencyKey,
      channel,
      priority,
      recipient,
      template,
      attempts: 0,
      backoffMs: 0,
      transientFailUntilReplay: Boolean(simulateTransientOutage || simulatePoison),
      malformedPoison: Boolean(simulateMalformedPoison),
    };
    // High-priority OTP messages jump ahead of normal/marketing messages
    if (priority === "high") {
      queue.unshift(job);
    } else {
      queue.push(job);
    }
    return { status: 202, body: { accepted: true, deduplicated: false, jobId } };
  }

  function drainQueueWorker({ batchSize = 500 } = {}) {
    let processed = 0;
    while (queue.length > 0 && processed < batchSize) {
      const job = queue.shift();
      processed += 1;
      job.attempts += 1;

      const shouldFail = providerFailing || job.transientFailUntilReplay || job.malformedPoison;
      if (shouldFail) {
        if (job.attempts < maxAttempts) {
          stats.retriedCount += 1;
          // Exponential backoff calculation: 100ms, 200ms, 400ms...
          job.backoffMs = 100 * Math.pow(2, job.attempts - 1);
          queue.push(job);
        } else {
          stats.dlqCount += 1;
          dlq.push({
            ...job,
            quarantinedReason: job.malformedPoison ? "MALFORMED_PAYLOAD_POISON" : "PROVIDER_OUTAGE_MAX_RETRIES",
          });
        }
      } else {
        stats.deliveredCount += 1;
        delivered.push({ ...job, deliveredAt: Date.now() });
      }
    }
    return {
      processed,
      queueDepth: queue.length,
      deliveredCount: delivered.length,
      dlqDepth: dlq.length,
    };
  }

  // Replays DLQ after transient provider outage recovers (note: true malformed payloads will still quarantine cleanly!)
  function replayDlq() {
    let moved = 0;
    while (dlq.length > 0) {
      const item = dlq.shift();
      queue.push({
        ...item,
        attempts: 0,
        transientFailUntilReplay: false, // provider recovered; malformedPoison remains untouched!
      });
      moved += 1;
    }
    stats.replayedFromDlq += moved;
    return { replayed: moved, queueDepth: queue.length };
  }

  function getSnapshot() {
    return {
      stats: { ...stats },
      queueDepth: queue.length,
      dlqDepth: dlq.length,
      recentDeliveries: [...delivered],
    };
  }

  return {
    stats,
    delivered,
    v0Delivered,
    dlq,
    setProviderFailing,
    sendNaiveV0,
    enqueueHardenedV1,
    drainQueueWorker,
    replayDlq,
    getSnapshot,
  };
}
