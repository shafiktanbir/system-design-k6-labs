/**
 * Lab 03 — Resilient Multi-Channel Notification Pipeline (Queue, Idempotency & DLQ)
 *
 * Compares:
 *  - v0 Naive: Synchronous provider call inside HTTP handler (slow P99, duplicates on retry, data loss on 500).
 *  - v1 Hardened:
 *      1. Fast HTTP 202 Accepted ingestion into partitioned queue.
 *      2. Idempotency-Key deduplication so producer retries never double-notify users.
 *      3. Bounded retry attempts with quarantine into Dead-Letter Queue (DLQ) + clean DLQ replay once provider recovers.
 */

export function createNotificationPipelineLab({ maxAttempts = 3 } = {}) {
  const seenKeys = new Map(); // idempotencyKey -> jobId
  const queue = [];
  const delivered = [];
  const dlq = [];
  let providerFailing = false;

  const stats = {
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

  function enqueueHardenedV1({ idempotencyKey, channel = "webhook", recipient, template, simulatePoison = false }) {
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
    queue.push({
      jobId,
      idempotencyKey,
      channel,
      recipient,
      template,
      attempts: 0,
      simulatePoison,
    });
    return { status: 202, body: { accepted: true, deduplicated: false, jobId } };
  }

  function drainQueueWorker({ batchSize = 200 } = {}) {
    let processed = 0;
    while (queue.length > 0 && processed < batchSize) {
      const job = queue.shift();
      processed += 1;
      job.attempts += 1;

      if (providerFailing || job.simulatePoison) {
        if (job.attempts < maxAttempts) {
          stats.retriedCount += 1;
          queue.push(job);
        } else {
          stats.dlqCount += 1;
          dlq.push({ ...job, quarantinedReason: "MAX_ATTEMPTS_EXCEEDED" });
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

  function replayDlq() {
    let moved = 0;
    while (dlq.length > 0) {
      const item = dlq.shift();
      queue.push({ ...item, attempts: 0, simulatePoison: false });
      moved += 1;
    }
    stats.replayedFromDlq += moved;
    return { replayed: moved, queueDepth: queue.length };
  }

  return {
    stats,
    delivered,
    dlq,
    setProviderFailing,
    enqueueHardenedV1,
    drainQueueWorker,
    replayDlq,
  };
}
