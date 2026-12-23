# Principal Engineer AI & Team Scaling Guide — Lab 06: WhatsApp / Uber Multi-Pod Real-Time Chat & Fan-Out

## 1. Instructions for AI Coding Agents (Teaching a Junior Engineer From Zero)

Guide the learner through [`lab.mjs`](./lab.mjs) in **4 Socratic Turns**:

1. **Turn 1 — Break Stage 1 (`Single-Pod RAM Broadcast Trap`):**
   - Run `npm run coach -- 6`. Point to `stage1SinglePodMemoryAndSql`: Alice connects to `pod-a` (`:4300`) and Bob connects to `pod-b` (`:4301`).
   - Ask: *"Why did chat work fine on the developer's laptop with 1 server, then silently drop 50% of messages the moment DevOps scaled Kubernetes `replicas: 2`?"* (Answer: `pod-a`'s Node.js memory only holds Alice's WebSocket — `pod-b` is a separate OS process!).
2. **Turn 2 — Connect Multi-Pod Servers Using PostgreSQL Alone (`Stage 2` — `LISTEN / NOTIFY` + `BIGSERIAL seq`):**
   - Show `stage2PostgresListenNotifySql`: `INSERT INTO chat_messages ... RETURNING seq` + `SELECT pg_notify('sd_chat_stage2', payload)`. Both `pod-a` and `pod-b` hold a direct `LISTEN` session and immediately deliver the message across pods!
   - Also show `syncMissedMessagesSql(afterSeq)`: when Charlie's phone exits a subway tunnel, `WHERE room_id = $1 AND seq > $2 ORDER BY seq ASC` recovers every missed message with zero gaps!
   - Now ask the **Staff Engineer Trap Question**: *"Why did we have to connect `pgListenerPodA` directly to Postgres `:5434` instead of PgBouncer `:6434`, and where does Postgres `NOTIFY` break at 50,000 msgs/sec?"* (Answer: `LISTEN/NOTIFY` requires persistent session state — incompatible with PgBouncer transaction pooling — has an `8,000-byte` payload limit, and serializes on a global commit notification lock!).
3. **Turn 3 — Scale to 100+ Stateless Gateway Pods (`Stage 3` — Real Redis 7 `PUBLISH / PSUBSCRIBE` Backplane):**
   - Show `stage3RedisPubSubMultiPod`: Redis `PSUBSCRIBE chat:stage3:room:*` fans messages across 50+ stateless WebSocket pods in `<1ms` without touching Postgres's global notification lock, while Postgres stores durable history for `afterSeq` sync!
4. **Turn 4 — 45-Second Verbal Defense:**
   - Ask: *"How do you handle a 500,000-viewer live celebrity stream room vs. a 10-person WhatsApp group chat?"* (Small group: push fan-out on write; massive 500k room: hierarchical edge pub/sub tree or client-paced `1s` micro-batched SSE/HLS chunks!).

---

## 2. Engineering Team Production Scaling Playbook

| Traffic / Scale Tier | Recommended Architecture | Trigger to Upgrade to Next Stage |
| :--- | :--- | :--- |
| **`< 1,000 msgs/sec` & `< 10` pods** | **Stage 2 (`PostgreSQL LISTEN/NOTIFY` + `chat_messages` cursor)** — zero extra broker needed for internal dashboards / B2B collab! | Payload `> 8KB`, pod count `> 15`, or `> 2,000 msgs/sec` causing Postgres `AsyncQueueLock` waits. |
| **`1,000 – 100,000 msgs/sec`** | **Stage 3 (`Redis 7 Sharded Pub/Sub` `SPUBLISH` + Stateless WebSocket Pods + Batched Postgres/Scylla Persistence)** | Single Node.js pod hits `~50,000` open TCP WebSockets (`ulimit -n` + kernel TCP memory) or message retention hits billions of rows. |
| **`100k – 5M+ msgs/sec`** (Stage 4 WhatsApp / Discord Scale) | **Consistent-Hash Routing / NATS JetStream / Erlang-Elixir Gateway Fleet** + **Partitioned ScyllaDB/Cassandra (`PRIMARY KEY ((room_id, bucket_day), seq)`)** | Ephemeral GPS telemetry (Uber driver pings every `3s`) stays in Redis Geospatial/TTL memory and batch-flushes to TimescaleDB/ClickHouse off the hot path. |
