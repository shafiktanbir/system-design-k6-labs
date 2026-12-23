export async function createRealtimeChatLab(infra) {
  // Real per-pod in-memory WebSocket/SSE client registries representing TWO distinct stateless API servers (pod-a & pod-b)
  const podConnections = {
    "pod-a": new Map(), // userId -> { roomId, stage1Inbox: [], stage2Inbox: [], stage3Inbox: [] }
    "pod-b": new Map(),
  };

  const stats = {
    stage1Published: 0,
    stage1CrossPodMissed: 0,
    stage2PgNotifyPublished: 0,
    stage2PgNotifyCrossPodDelivered: 0,
    stage3RedisPubSubPublished: 0,
    stage3RedisPubSubCrossPodDelivered: 0,
    offlineCursorSyncedCount: 0,
  };

  function connectUser({ userId, podId = "pod-a", roomId = "global_ops" }) {
    const pod = podConnections[podId];
    if (!pod) throw new Error(`Unknown podId: ${podId}`);
    pod.set(userId, {
      userId,
      podId,
      roomId,
      stage1Inbox: [],
      stage2Inbox: [],
      stage3Inbox: [],
    });
  }

  function resetConnections() {
    podConnections["pod-a"].clear();
    podConnections["pod-b"].clear();
  }

  // --- Wire REAL PostgreSQL `LISTEN / NOTIFY` sessions for Stage 2 (1 session per server pod!) ---
  const pgListenerPodA = await infra.createPgListenClient();
  const pgListenerPodB = await infra.createPgListenClient();
  await pgListenerPodA.query("LISTEN sd_chat_stage2");
  await pgListenerPodB.query("LISTEN sd_chat_stage2");

  const handlePgNotify = (podId) => (msg) => {
    const event = JSON.parse(msg.payload);
    for (const client of podConnections[podId].values()) {
      if (client.roomId === event.roomId) {
        client.stage2Inbox.push(event);
        if (podId !== event.senderPod) {
          stats.stage2PgNotifyCrossPodDelivered += 1;
        }
      }
    }
  };
  pgListenerPodA.on("notification", handlePgNotify("pod-a"));
  pgListenerPodB.on("notification", handlePgNotify("pod-b"));

  // --- Wire REAL Redis 7 `SUBSCRIBE / PUBLISH` connections for Stage 3 (1 subscriber per server pod!) ---
  const redisSubPodA = infra.createRedisSubscriber();
  const redisSubPodB = infra.createRedisSubscriber();
  await redisSubPodA.psubscribe("chat:stage3:room:*");
  await redisSubPodB.psubscribe("chat:stage3:room:*");

  const handleRedisPubSub = (podId) => (_pattern, _channel, rawMessage) => {
    const event = JSON.parse(rawMessage);
    for (const client of podConnections[podId].values()) {
      if (client.roomId === event.roomId) {
        client.stage3Inbox.push(event);
        if (podId !== event.senderPod) {
          stats.stage3RedisPubSubCrossPodDelivered += 1;
        }
      }
    }
  };
  redisSubPodA.on("pmessage", handleRedisPubSub("pod-a"));
  redisSubPodB.on("pmessage", handleRedisPubSub("pod-b"));

  /**
   * STAGE 1 — Simple 3-Component Baseline (User -> Pod-A Server -> Real PostgreSQL, Local-RAM Broadcast Only)
   * Flaw: Writes row to PostgreSQL `chat_messages`, then loops ONLY over sockets in `pod-a`'s Node.js memory!
   * Bob connected to `pod-b` receives ZERO live messages!
   */
  async function stage1SinglePodMemoryAndSql({
    senderPod = "pod-a",
    roomId = "global_ops",
    senderId = "alice",
    text = "Hello",
  }) {
    const { rows } = await infra.appPool.query(
      `INSERT INTO chat_messages (room_id, sender_id, sender_pod, stage, body)
       VALUES ($1, $2, $3, 'stage1', $4)
       RETURNING seq`,
      [roomId, senderId, senderPod, text]
    );
    const seq = Number(rows[0].seq);
    const event = { seq, roomId, senderId, senderPod, text };

    // Only broadcasts to local pod memory!
    for (const client of podConnections[senderPod].values()) {
      if (client.roomId === roomId) client.stage1Inbox.push(event);
    }
    const otherPod = senderPod === "pod-a" ? "pod-b" : "pod-a";
    for (const client of podConnections[otherPod].values()) {
      if (client.roomId === roomId) stats.stage1CrossPodMissed += 1;
    }

    stats.stage1Published += 1;
    return { status: 200, body: { published: true, stage: "stage1-local-pod-only", seq } };
  }

  /**
   * STAGE 2 — Hardened Inside Real PostgreSQL (`INSERT` + `pg_notify('sd_chat_stage2', ...)` + `BIGSERIAL seq` Cursor)
   * Connects `pod-a` and `pod-b` using pure PostgreSQL `LISTEN/NOTIFY`!
   * Remaining Scale Limit at 50k msg/s: Postgres `NOTIFY` caps payloads at 8KB, requires direct session connections
   * (cannot traverse PgBouncer transaction pooling), and serializes notifications on the primary DB commit log.
   */
  async function stage2PostgresListenNotifySql({
    senderPod = "pod-a",
    roomId = "global_ops",
    senderId = "alice",
    idempotencyKey,
    text = "Hello via PG NOTIFY",
  }) {
    if (!idempotencyKey) return { status: 400, body: { error: "MISSING_IDEMPOTENCY_KEY" } };

    const { rows } = await infra.appPool.query(
      `INSERT INTO chat_messages (room_id, idempotency_key, sender_id, sender_pod, stage, body)
       VALUES ($1, $2, $3, $4, 'stage2', $5)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING seq`,
      [roomId, idempotencyKey, senderId, senderPod, text]
    );
    if (rows.length === 0) {
      return { status: 200, body: { published: true, deduplicated: true, stage: "stage2-postgres-listen-notify" } };
    }

    const seq = Number(rows[0].seq);
    const payload = JSON.stringify({ seq, roomId, senderId, senderPod, text });
    await infra.appPool.query(`SELECT pg_notify('sd_chat_stage2', $1)`, [payload]);

    stats.stage2PgNotifyPublished += 1;
    return { status: 200, body: { published: true, stage: "stage2-postgres-listen-notify", seq } };
  }

  /**
   * STAGE 3 — Scale With Real Redis 7 `PUBLISH / PSUBSCRIBE` Multi-Pod Backplane + `INCR` Sequence + Durable Postgres History
   * Fans out across 50+ stateless WebSocket pods in <1ms without primary DB global notification lock contention,
   * while storing durable history in PostgreSQL for `afterSeq` offline mobile catch-up!
   */
  async function stage3RedisPubSubMultiPod({
    senderPod = "pod-a",
    roomId = "global_ops",
    senderId = "alice",
    idempotencyKey,
    text = "Hello via Redis Pub/Sub",
  }) {
    if (!idempotencyKey) return { status: 400, body: { error: "MISSING_IDEMPOTENCY_KEY" } };

    const isNew = await infra.redis.set(`chat:idem:${idempotencyKey}`, "1", "EX", 3600, "NX");
    if (!isNew) {
      return { status: 200, body: { published: true, deduplicated: true, stage: "stage3-redis-pubsub" } };
    }

    const { rows } = await infra.appPool.query(
      `INSERT INTO chat_messages (room_id, idempotency_key, sender_id, sender_pod, stage, body)
       VALUES ($1, $2, $3, $4, 'stage3', $5)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING seq`,
      [roomId, idempotencyKey, senderId, senderPod, text]
    );
    const seq = Number(rows[0].seq);

    const event = { seq, roomId, senderId, senderPod, text };
    await infra.redis.publish(`chat:stage3:room:${roomId}`, JSON.stringify(event));

    stats.stage3RedisPubSubPublished += 1;
    return { status: 200, body: { published: true, stage: "stage3-redis-pubsub", seq } };
  }

  /**
   * Offline Reconnect Cursor Catch-Up (`afterSeq`): queries PostgreSQL `WHERE room_id = $1 AND seq > $2 ORDER BY seq ASC`.
   */
  async function syncMissedMessagesSql({ roomId = "global_ops", afterSeq = 0, stage = null }) {
    const query = stage
      ? `SELECT seq::int, room_id, sender_id, sender_pod, stage, body FROM chat_messages WHERE room_id = $1 AND seq > $2 AND stage = $3 ORDER BY seq ASC`
      : `SELECT seq::int, room_id, sender_id, sender_pod, stage, body FROM chat_messages WHERE room_id = $1 AND seq > $2 ORDER BY seq ASC`;
    const params = stage ? [roomId, Number(afterSeq), stage] : [roomId, Number(afterSeq)];
    const { rows } = await infra.appPool.query(query, params);
    stats.offlineCursorSyncedCount += rows.length;
    return { status: 200, body: { roomId, afterSeq: Number(afterSeq), missed: rows } };
  }

  function getUserInbox(userId) {
    for (const podId of ["pod-a", "pod-b"]) {
      if (podConnections[podId].has(userId)) {
        return podConnections[podId].get(userId);
      }
    }
    return { stage1Inbox: [], stage2Inbox: [], stage3Inbox: [] };
  }

  async function getSnapshot() {
    const countRes = await infra.adminPool.query(
      `SELECT stage, COUNT(*)::int AS cnt FROM chat_messages GROUP BY stage`
    );
    return {
      persistedByStage: Object.fromEntries(countRes.rows.map((r) => [r.stage, r.cnt])),
      connectedPodA: [...podConnections["pod-a"].keys()],
      connectedPodB: [...podConnections["pod-b"].keys()],
      stats: { ...stats },
    };
  }

  return {
    stats,
    connectUser,
    resetConnections,
    getUserInbox,
    stage1SinglePodMemoryAndSql,
    stage2PostgresListenNotifySql,
    stage3RedisPubSubMultiPod,
    syncMissedMessagesSql,
    getSnapshot,
  };
}
