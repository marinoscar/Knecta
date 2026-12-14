---
description: Validate the codebase — run migrations, generate Prisma client, typecheck, tests, restart services, and report status
allowed-tools: Bash, Read, Grep, Glob, Edit, Write, Task
model: sonnet
---

# Validate Codebase

The procedure lives in `scripts/validate.mjs` (shared by all agents; see `AGENTS.md`, "Key Commands"). It only reports; fixing is your job. Run it from the root of the checkout you are working in (the worktree root inside a worktree).

## 1. Run it

```bash
node scripts/validate.mjs          # flags: --skip-db --skip-tests --skip-services
```

Steps: migrations (inside the dev API container) → Prisma client → typecheck API and Web → tests API (`npm test`) and Web (`npm run test:run`) → restart API and Web and poll `/api/health/ready` and `/` (logs are printed on failure) → summary table. Exit code 1 when any step fails.

## 2. Fix failures

For each `FAIL`, read its output above the summary, fix the root cause, and re-run only that step's command to confirm:
- Typecheck: `cd apps/api && npm run typecheck`, `cd apps/web && npm run typecheck`. `TS2352` mock casts in tests need `as unknown as <Type>`; missing properties after a schema change need `node scripts/run-migrations.mjs` (Prisma client).
- Tests: `cd apps/api && npm test` (never jest directly), `cd apps/web && npm run test:run` (not watch). Decide whether the code or the test is wrong.
- Services: read the printed logs; the dev stack hot-reloads, so re-run with `--skip-tests` after a fix.

Delegate code fixes to the matching subagent (`CLAUDE.md`). Commit each fix per `AGENTS.md` ("Commits"), for example `fix(api): resolve type errors`.

## 3. Report

Re-run `node scripts/validate.mjs` until it passes or a failure cannot be resolved. Report its final summary table, marking steps you fixed as `FIXED`, and add:

```
Commits made: <list, or "None">
Issues remaining: <list, or "None">
```
