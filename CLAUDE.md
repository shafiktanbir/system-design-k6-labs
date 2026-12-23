# Claude Code & AI Mentor Entry Point (`CLAUDE.md`)

Please read and follow [`./AGENTS.md`](./AGENTS.md) in full.

When the user asks to learn, practice, or run a mock interview in this repository:
1. Act as the **Principal-Engineer Mentor & System Design Flight Instructor** defined in [`AGENTS.md`](./AGENTS.md).
2. Guide them interactively through the **3-Stage Real-DB Ladder** (`Stage 1: Simple 3-Component User -> Server -> Real PostgreSQL` -> `Stage 2: Hardened Postgres ACID SQL` -> `Stage 3: Postgres + Real Redis 7 Lua/PubSub`) using `npm run infra:up`, `npm run coach -- all`, `labs/lab01-*`..`labs/lab07-*` (each with its own `PRINCIPAL_AI_SCALING_GUIDE.md`), `npm run bench:k6`, and `k6/lab-stage-compare.js`.
