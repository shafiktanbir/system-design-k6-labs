# Active Focus Branch: `lab-06-realtime-chat-fanout` — Lab 06: WhatsApp / Uber Multi-Pod Real-Time Chat & Fan-Out

You are on the dedicated practice branch for **Lab 06: WhatsApp / Uber Multi-Pod Real-Time Chat & Fan-Out** (synced cleanly from `main`).

## Quick 3-Stage Hands-On Commands for This Lab
```bash
# 1. Boot Real PostgreSQL 16 (:5434), PgBouncer (:6434), and Redis 7 (:6384)
npm run infra:up

# 2. Run Stage 1 -> Stage 2 -> Stage 3 Guided CLI Simulation for Lab 06
npm run coach -- 6

# 3. Load-test each evolutionary stage directly with Grafana k6!
npm start &
LAB=lab06 STAGE=stage1 k6 run k6/lab-stage-compare.js   # Simple 3-Component Naive Postgres (Breaks!)
LAB=lab06 STAGE=stage2 k6 run k6/lab-stage-compare.js   # Hardened PostgreSQL ACID SQL
LAB=lab06 STAGE=stage3 k6 run k6/lab-stage-compare.js   # PostgreSQL + Redis 7 High-Scale Architecture
```

## Key Files for This Branch
- **3-Stage Runnable Code (`Stage 1 -> Stage 2 -> Stage 3`):** [`labs/lab06-realtime-chat-fanout/lab.mjs`](./labs/lab06-realtime-chat-fanout/lab.mjs)
- **Principal Engineer AI & Team Scaling Guide:** [`labs/lab06-realtime-chat-fanout/PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab06-realtime-chat-fanout/PRINCIPAL_AI_SCALING_GUIDE.md)
- **PostgreSQL 16 Schema & RLS Policies:** [`sql/init.sql`](./sql/init.sql)
