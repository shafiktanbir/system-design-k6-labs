/**
 * Lab 06 — WhatsApp / Uber Real-Time Chat & Live GPS Multi-Pod Fan-Out
 *
 * Compares:
 *  - v0 Naive:
 *      1. Stores WebSocket connections only in local Pod memory (`Pod-A` vs `Pod-B`).
 *         When Alice connects to `Pod-A` and Bob connects to `Pod-B`, Alice's message NEVER reaches Bob!
 *      2. Offline or briefly disconnected clients lose real-time messages permanently.
 *  - v1 Hardened:
 *      1. Shared Pub/Sub Backplane (Redis Pub/Sub / NATS equivalent) fanning messages across ALL horizontal gateway pods.
 *      2. Monotonic per-room sequence IDs (`seq = 1, 2, 3...`) persisted in an ordered ring/log so reconnecting clients catch up via `afterSeq` with zero gaps or out-of-order messages!
 */

export function createRealtimeChatFanoutLab() {
  // Simulates 3 horizontal Kubernetes WebSocket gateway pods: pod-a, pod-b, pod-c
  const v0PodSockets = new Map([
    ["pod-a", new Map()], // userId -> receivedMessages[]
    ["pod-b", new Map()],
    ["pod-c", new Map()],
  ]);

  const v1PodSockets = new Map([
    ["pod-a", new Map()],
    ["pod-b", new Map()],
    ["pod-c", new Map()],
  ]);

  const roomLogs = new Map(); // roomId -> Array<{ seq, roomId, senderId, payload }>
  const seenMsgKeys = new Map(); // idempotencyKey -> message

  const stats = {
    v0Sent: 0,
    v0CrossPodDropped: 0,
    v1Published: 0,
    v1CrossPodDelivered: 0,
    v1CatchUpRecovered: 0,
  };

  function connectUser({ userId, podId = "pod-a", roomId = "room_ops" }) {
    if (!v0PodSockets.has(podId)) throw new Error(`Unknown pod ${podId}`);
    v0PodSockets.get(podId).set(userId, { roomId, inbox: [] });
    v1PodSockets.get(podId).set(userId, { roomId, inbox: [] });
    return { connected: true, userId, podId, roomId };
  }

  function disconnectUser({ userId, podId }) {
    v0PodSockets.get(podId)?.delete(userId);
    v1PodSockets.get(podId)?.delete(userId);
  }

  // v0 Naive: broadcasts ONLY inside the sender's local pod -> cross-pod users miss messages!
  function sendNaiveV0({ senderPod = "pod-a", roomId = "room_ops", senderId, text }) {
    stats.v0Sent += 1;
    const localSockets = v0PodSockets.get(senderPod);
    let delivered = 0;
    for (const [uid, client] of localSockets.entries()) {
      if (client.roomId === roomId && uid !== senderId) {
        client.inbox.push({ roomId, senderId, text });
        delivered += 1;
      }
    }

    // Count how many connected room members on OTHER pods silently missed this message!
    for (const [podId, podMap] of v0PodSockets.entries()) {
      if (podId === senderPod) continue;
      for (const [uid, client] of podMap.entries()) {
        if (client.roomId === roomId && uid !== senderId) {
          stats.v0CrossPodDropped += 1;
        }
      }
    }
    return { status: 200, body: { mode: "v0-naive", deliveredLocalOnly: delivered } };
  }

  // v1 Hardened: Monotonic sequence log + Pub/Sub fan-out across ALL gateway pods + reconnect catch-up
  // Note (Multi-Pod Production): Across real Kubernetes pods, `seq` MUST be assigned via an atomic shared sequence
  // (`Redis INCR room:{id}:seq` or single-partition Kafka/PostgreSQL log) and persisted BEFORE fire-and-forget Pub/Sub broadcast.
  function publishHardenedV1({ idempotencyKey, roomId = "room_ops", senderId, text }) {
    if (idempotencyKey && seenMsgKeys.has(idempotencyKey)) {
      return { status: 200, body: { ...seenMsgKeys.get(idempotencyKey), deduplicated: true } };
    }

    const log = roomLogs.get(roomId) ?? [];
    const seq = log.length + 1;
    const message = Object.freeze({ seq, roomId, senderId, text });
    log.push(message);
    roomLogs.set(roomId, log);
    stats.v1Published += 1;

    // Pub/Sub fan-out across ALL pods (pod-a, pod-b, pod-c)
    let delivered = 0;
    for (const podMap of v1PodSockets.values()) {
      for (const [uid, client] of podMap.entries()) {
        if (client.roomId === roomId && uid !== senderId) {
          client.inbox.push(message);
          delivered += 1;
          stats.v1CrossPodDelivered += 1;
        }
      }
    }

    const result = { mode: "v1-hardened", seq, deliveredAcrossAllPods: delivered };
    if (idempotencyKey) seenMsgKeys.set(idempotencyKey, result);
    return { status: 200, body: result };
  }

  // Reconnecting client requests missed messages since their last seen sequence cursor
  function syncMissedMessagesV1({ roomId = "room_ops", afterSeq = 0 }) {
    const log = roomLogs.get(roomId) ?? [];
    const missed = log.filter((m) => m.seq > afterSeq);
    stats.v1CatchUpRecovered += missed.length;
    return { status: 200, body: { roomId, afterSeq, missed } };
  }

  function getUserInboxes(userId) {
    let v0Inbox = [];
    let v1Inbox = [];
    for (const podMap of v0PodSockets.values()) {
      if (podMap.has(userId)) v0Inbox = podMap.get(userId).inbox;
    }
    for (const podMap of v1PodSockets.values()) {
      if (podMap.has(userId)) v1Inbox = podMap.get(userId).inbox;
    }
    return { userId, v0Inbox, v1Inbox };
  }

  return {
    stats,
    connectUser,
    disconnectUser,
    sendNaiveV0,
    publishHardenedV1,
    syncMissedMessagesV1,
    getUserInboxes,
  };
}
