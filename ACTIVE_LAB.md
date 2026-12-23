# Active Focus Branch: `lab-02-url-shortener` — Lab 02: High-Read URL Shortener & Cache Stampede

You are on the dedicated practice branch for **Lab 02: High-Read URL Shortener & Cache Stampede** (synced cleanly from `main`).

## Quick 3-Stage Hands-On Commands for This Lab
```bash
# 1. Boot Real PostgreSQL 16 (:5434), PgBouncer (:6434), and Redis 7 (:6384)
npm run infra:up

# 2. Run Stage 1 -> Stage 2 -> Stage 3 Guided CLI Simulation for Lab 02
npm run coach -- 2

# 3. Load-test each evolutionary stage directly with Grafana k6!
npm start &
LAB=lab02 STAGE=stage1 k6 run k6/lab-stage-compare.js   # Simple 3-Component Naive Postgres (Breaks!)
LAB=lab02 STAGE=stage2 k6 run k6/lab-stage-compare.js   # Hardened PostgreSQL ACID SQL
LAB=lab02 STAGE=stage3 k6 run k6/lab-stage-compare.js   # PostgreSQL + Redis 7 High-Scale Architecture
```

## Key Files for This Branch
- **3-Stage Runnable Code (`Stage 1 -> Stage 2 -> Stage 3`):** [`labs/lab02-url-shortener/lab.mjs`](./labs/lab02-url-shortener/lab.mjs)
- **Principal Engineer AI & Team Scaling Guide:** [`labs/lab02-url-shortener/PRINCIPAL_AI_SCALING_GUIDE.md`](./labs/lab02-url-shortener/PRINCIPAL_AI_SCALING_GUIDE.md)
- **PostgreSQL 16 Schema & RLS Policies:** [`sql/init.sql`](./sql/init.sql)
