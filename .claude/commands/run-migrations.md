---
description: Run database migrations and generate Prisma client
allowed-tools: Bash, Read
model: haiku
---

# Run Migrations & Generate Prisma Client

The procedure lives in `scripts/run-migrations.mjs` (shared by all agents; see `AGENTS.md`, "Key Commands"). Run it from the root of the checkout you are working in (the worktree root inside a worktree):

```bash
node scripts/run-migrations.mjs
```

What it does: reads `infra/compose/.env`, builds `DATABASE_URL`, runs `prisma migrate deploy` inside the dev API container (the database host resolves only there), then `prisma generate` on the host. Without Docker, the running stack or `.env`, migrations are `SKIP`.

Report the summary table it prints (PASS, SKIP or FAIL per step). If a step fails, show the error from its output; do not change code or the database by hand.
