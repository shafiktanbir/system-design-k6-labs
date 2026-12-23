#!/usr/bin/env bash
set -euo pipefail

# Syncs `main` cleanly across all 7 dedicated per-lab GitHub branches so each lab branch
# stays 100% up-to-date with shared Docker/SQL/k6 upgrades while spotlighting its specific lab!

SPECS=(
  "lab-01-payment-ledger|labs/lab01-payment-ledger|Lab 01: Payment Wallet & x402 Credit Ledger|lab01"
  "lab-02-url-shortener|labs/lab02-url-shortener|Lab 02: High-Read URL Shortener & Cache Stampede|lab02"
  "lab-03-notification-engine|labs/lab03-notification-engine|Lab 03: Multi-Channel Notification & Webhook Engine|lab03"
  "lab-04-ticketmaster-booking|labs/lab04-ticketmaster-booking|Lab 04: Ticketmaster Seat Booking & Deadlock Elimination|lab04"
  "lab-05-ecommerce-flash-sale|labs/lab05-ecommerce-flash-sale|Lab 05: E-Commerce Flash-Sale Checkout, Compensating Saga & Outbox|lab05"
  "lab-06-realtime-chat-fanout|labs/lab06-realtime-chat-fanout|Lab 06: WhatsApp / Uber Multi-Pod Real-Time Chat & Fan-Out|lab06"
  "lab-07-api-gateway-rate-limiter|labs/lab07-api-gateway-rate-limiter|Lab 07: Distributed API Gateway & Redis Lua Rate Limiter|lab07"
)

START_BRANCH=$(git rev-parse --abbrev-ref HEAD)
if [ "$START_BRANCH" != "main" ]; then
  echo "Please run sync-lab-branches.sh from clean 'main' branch (current: $START_BRANCH)."
  exit 1
fi

for entry in "${SPECS[@]}"; do
  IFS='|' read -r BRANCH FOLDER TITLE CODE <<< "$entry"
  NUM="${CODE#lab0}"

  if git show-ref --verify --quiet "refs/heads/$BRANCH"; then
    git checkout "$BRANCH"
    git merge --no-edit main
  else
    git checkout -b "$BRANCH" main
  fi

  cat > ACTIVE_LAB.md <<EOF
# Active Focus Branch: \`$BRANCH\` — $TITLE

You are on the dedicated practice branch for **$TITLE** (synced cleanly from \`main\`).

## Quick 3-Stage Hands-On Commands for This Lab
\`\`\`bash
# 1. Boot Real PostgreSQL 16 (:5434), PgBouncer (:6434), and Redis 7 (:6384)
npm run infra:up

# 2. Run Stage 1 -> Stage 2 -> Stage 3 Guided CLI Simulation for Lab 0$NUM
npm run coach -- $NUM

# 3. Load-test each evolutionary stage directly with Grafana k6!
npm start &
LAB=$CODE STAGE=stage1 k6 run k6/lab-stage-compare.js   # Simple 3-Component Naive Postgres (Breaks!)
LAB=$CODE STAGE=stage2 k6 run k6/lab-stage-compare.js   # Hardened PostgreSQL ACID SQL
LAB=$CODE STAGE=stage3 k6 run k6/lab-stage-compare.js   # PostgreSQL + Redis 7 High-Scale Architecture
\`\`\`

## Key Files for This Branch
- **3-Stage Runnable Code (\`Stage 1 -> Stage 2 -> Stage 3\`):** [\`$FOLDER/lab.mjs\`](./$FOLDER/lab.mjs)
- **Principal Engineer AI & Team Scaling Guide:** [\`$FOLDER/PRINCIPAL_AI_SCALING_GUIDE.md\`](./$FOLDER/PRINCIPAL_AI_SCALING_GUIDE.md)
- **PostgreSQL 16 Schema & RLS Policies:** [\`sql/init.sql\`](./sql/init.sql)
EOF

  git add ACTIVE_LAB.md
  if ! git diff --cached --quiet; then
    git commit -m "chore($BRANCH): update ACTIVE_LAB focus guide synced with main"
  fi
  git push -u origin "$BRANCH"
done

git checkout main
echo "All 7 per-lab branches synced and pushed cleanly to origin!"
