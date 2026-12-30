# Knecta - Update Guide

This document covers how to update a running Knecta installation on the VPS.

For **first-time installation**, see [DEPLOY.md](DEPLOY.md).

---

## Quick Reference

```bash
# Standard update (most common)
cd /opt/infra/apps/knecta
./update.sh

# Force rebuild (if Docker cache is stale)
./update.sh --no-cache

# Rebuild even though the latest commit is already deployed
./update.sh --force

# Skip proxy config update
./update.sh --skip-proxy
```

---

## One-time step for the release that adds the About page

The server runs its own copies of `update.sh`, `rollback.sh` and `compose.yml`, and the old `update.sh` cannot update itself. For this release only:

- **If `/opt/infra` is a git checkout of your infrastructure repo**, update the Knecta deploy files there (from `infra/deploy/` in this repo), `git pull` that checkout, then run `./update.sh`.
- **Otherwise**, copy them once:

  ```bash
  cd /opt/infra/apps/knecta
  git -C repo pull --ff-only
  cp repo/infra/deploy/{update.sh,rollback.sh,compose.yml} .
  ./update.sh
  ```

  From then on `update.sh` keeps these files in sync by itself.

---

## Updating to the release where answers can finish before a stop (#1405)

`compose.yml` changed: `api` has `SHUTDOWN_DRAIN_SECONDS` (default 0, no change in behaviour) and `stop_grace_period: 390s`. `./update.sh` copies it, except when the deployment directory is tracked by git: then take the two over yourself. The migration only adds a column. See [DEPLOY.md](DEPLOY.md#stopping-the-api-without-cutting-off-answers-1405) before you set the variable.

---

## Updating to the release where data imports survive a disconnect

`knecta.conf` changed (#818): re-apply it to the proxy. `./update.sh` does this by itself only when `/opt/infra/apps/knecta` is not tracked by git; see [DEPLOY.md](DEPLOY.md#data-import-streaming-location-818).

---

## Updating to the Deep research release

Deep research (epic #333) is **always available** (#540). After the update, users can choose it per question in the question box, and connected AI clients can ask for it; Standard stays the default. A run can take minutes and spend up to `dataAgent.research.budgetUsd` (default USD 2), so review the limits on the **Deep research** card in Administration.

**What the update does by itself**

- **Migrations.** The database migrations of epics #333 (Deep research) and #381 (password sign-in) apply automatically in step 3 of `update.sh`. They only add tables and columns.
- **Proxy.** `knecta.conf` already has the long-timeout, unbuffered locations for the chat stream and `/api/data-agent/mcp`; nothing changes there. "Answer now" is a normal short request.
- **Memory limit.** `compose.yml` raises the API container limit from 512M to 1536M, caps each DuckDB session at 512MB (`DUCKDB_MEMORY_LIMIT`, 2 threads) and the Node heap at 1024 MB. Without this the API can be killed for running out of memory (exit code 137) while combining results. To check which limit is in force, see [API runs out of memory](#api-runs-out-of-memory-check-the-limit-in-force).

**Check before you update**

- The VPS needs about **1.5 GB of free memory for the API**, on top of Neo4j's 2G and the other containers. Check with `free -h`.
- `compose.yml` is copied by `update.sh` (or update it in your infrastructure repo if `/opt/infra` is a git checkout). `.env` is never touched.

**New optional variables** (all default to the old behaviour; see `.env.example`)

| Variable | Default | Purpose |
|----------|---------|---------|
| `DUCKDB_MEMORY_LIMIT` | `512MB` (deploy) | Memory of each DuckDB session |
| `DUCKDB_THREADS` | `2` | Threads of each DuckDB session |
| `INITIAL_ADMIN_AUTH`, `INITIAL_ADMIN_PASSWORD` | `sso`, unset | First administrator by password (also switches email and password sign-in on); **remove the password line after the first sign-in** |
| `MICROSOFT_*` | unset | Microsoft sign-in |
| `OAUTH_REFRESH_TTL_DAYS`, `OAUTH_PRECONFIGURED_CLIENTS` | `30`, unset | AI app connections (MCP) |
| `BENCHMARK_DB_NAME` | `knecta_benchmark` | Benchmark data database |
| `WAREHOUSE_POOL_*` | see file | Warehouse session pool |

If you raise `DUCKDB_MEMORY_LIMIT`, raise the memory limit in `compose.yml` by the same amount.

### Test Deep research after deploy

1. **Version.** Open Administration, About. The commit must match `git -C repo rev-parse HEAD`. Check `curl https://knecta.marin.cr/api/health/ready`.
2. **Provider.** Administration, LLM providers: make sure one provider is enabled and its test passes.
3. **Ask.** In Data Agent pick an ontology, choose **Deep research** and ask a multi-part question, for example:
   - "Compare revenue by region for the last two years, and say which product categories drove the change."
   - "Which customers ordered less this year than last year, and what did they buy before?"
4. **Progress.** The progress feed shows the plan, then each sub-question and its query. It should keep updating without freezing for minutes.
5. **Answer now.** On a second run, press **Answer now** while it works. It should stop and write a report from what it already found.
6. **Report.** Open the report: summary, findings, evidence and the executed queries. Every number should trace to a query.
7. **Rate it** with thumbs up or down and a reason.
8. **Share.** Create a share link and open it in a private window; the report shows without signing in. Revoke the link afterwards.
9. **MCP.** From a connected AI client, call `ask_question` with `mode: "deep_research"`. It waits up to 230 seconds and returns a report; a longer run returns `partial` with the chat id, and the report appears in that Knecta chat.
10. **Logs.** Run `docker compose logs --tail 200 api`. Lines must hold ids, counts and timings only: no question text, SQL, result rows, tokens or passwords.
11. **Memory.** Run `docker stats --no-stream` during a run: `knecta-api` should stay under 1.5 GiB, and `docker inspect knecta-api --format '{{.State.OOMKilled}}'` should print `false`.

**Rolling back the memory limit.** To go back to the old memory limit, restore `compose.yml` from the previous commit and run `docker compose up -d`.

---

## Updating to the release where Deep research searches again by default (#970)

Deep research now investigates each sub-question with the search-again loop (retrieve, probe, submit) by default: the system setting `dataAgent.research.investigation.mode` defaults to `tools`. See [The default mode](../../docs/specs/DATA_AGENT_RESEARCH.md#the-default-mode). No operator action is required.

- **Migration.** The update runs `20261225190000_default_research_investigation_tools`, which changes a stored `pipeline` to `tools`, once. It does this even where an administrator chose `pipeline` on purpose, because a stored value that nobody chose cannot be told apart. Nothing else in the settings changes.
- **To keep one pass per sub-question.** After the update, open Administration > Deep research and switch off **Let the agent search again and probe**.
- **Rollback.** `rollback.sh` does not reverse this change. After a rollback the stored value stays `tools`.
- **Also affected.** Deep research through MCP `ask_question` (`mode: "deep_research"`) and benchmark arms with `agentMode: deep_research` use the loop too. Standard mode is unchanged.

---

## What the Update Script Does

The `update.sh` script performs 6 steps:

| Step | Action | Details |
|------|--------|---------|
| 1 | **Pull latest code** | `git fetch`, then compares `origin/main` with the commit that was last deployed **successfully** (see below). Exits early only if they match; otherwise `git reset --hard origin/main`. |
| 1b | **Sync deploy files** | If `/opt/infra/apps/knecta` is tracked by git (an infrastructure repo), nothing is copied: the script warns about any of `compose.yml`, `rollback.sh`, `update.sh`, `knecta.conf` that differ from `repo/infra/deploy/` and uses the local copies; update them in the infrastructure repo. Otherwise it copies `compose.yml`, `rollback.sh` and `update.sh` from `repo/infra/deploy/` when they differ, keeping `<file>.bak`, and if `update.sh` changed runs the new copy once in its place (`KNECTA_UPDATE_REEXEC=1` stops a second re-run); it still rebuilds, because `.deployed-commit` has not moved. `.env` is never touched. |
| 2 | **Rebuild images** | Exports `GIT_SHA`, `GIT_REF` and `BUILD_TIME`, then `docker compose build`. Only layers that changed are rebuilt (fast). The commit is baked into both images and shown on the admin **About** page. |
| 3 | **Run migrations** | `docker compose run --rm api npm run prisma:migrate`. Runs in a temporary container before restarting the API. |
| 4 | **Restart services** | `docker compose up -d`. Only recreates containers whose images changed. Dependencies (Neo4j, sandbox) stay running if unchanged. |
| 5 | **Update proxy config** | Compares the source `knecta.conf` with the proxy's copy: the local `/opt/infra/apps/knecta/knecta.conf` when the directory is git-managed, otherwise `repo/infra/deploy/knecta.conf`. If they are equal nothing is done; if changed, copies it, tests the config and reloads nginx, restoring the previous file (backed up to `.knecta.conf.proxy.bak` next to `compose.yml`, never in `conf.d`) if the test fails. |
| 6 | **Verify health** | Checks API (`/health/ready`), web container, container count and that the running API reports the commit just built. Only if all pass is the commit written to `.deployed-commit`; otherwise the script exits with status 1. |

### Key design decisions

- **Migrations run before restart**: A temporary container runs `prisma:migrate` so the database schema is updated before the new API starts. This prevents the API from crashing on startup due to missing tables/columns.
- **"Up to date" means "deployed", not "checked out"**: The script exits early only if `origin/main` equals the commit that was last deployed successfully. That commit is read from, in order:
  1. `.deployed-commit` (next to `compose.yml`), a single full commit SHA written **only after the health checks pass** (by `update.sh`, `install-knecta.sh` and `rollback.sh`);
  2. the commit recorded in the running `api` container (image label `org.opencontainers.image.revision`, or its `KNECTA_GIT_SHA` variable);
  3. if neither is known, the script rebuilds.

  The checkout itself is never trusted: if a build, migration or start fails, the repository is already at the new commit while the old containers keep running. Because `.deployed-commit` was not updated, the next `./update.sh` sees the difference and rebuilds instead of saying "already up to date".
- **Proxy config diffing**: The script only copies and reloads nginx if `knecta.conf` actually changed, avoiding unnecessary proxy restarts.
- **Rollback info**: The script displays the previous commit hash and rollback commands if something goes wrong. `.update-state` records `FROM_COMMIT` as the commit that was actually deployed (not the checkout), so `./rollback.sh` returns to what was really running.

---

## Command-Line Options

| Flag | Description |
|------|-------------|
| `--no-cache` | Passes `--no-cache` to `docker compose build`, forcing a full rebuild from scratch. Use this if you suspect stale Docker layers. Takes longer (3-5 min vs ~30s). |
| `--force` | Rebuilds and restarts even when the latest commit is already deployed. Combine with `--no-cache` for a clean rebuild. |
| `--skip-proxy` | Skips the proxy configuration update step entirely. Useful if you manage the proxy config separately or are testing API-only changes. |
| `--help`, `-h` | Shows usage information. |

---

## Update Workflow

### Standard update (pushed code to GitHub)

```bash
# 1. SSH into VPS
ssh root@your-vps

# 2. Run update
cd /opt/infra/apps/knecta
./update.sh

# 3. Verify
curl https://knecta.marin.cr/api/health/ready
```

### After a database schema change (new Prisma migration)

No extra steps needed. The update script automatically runs `prisma:migrate` which applies any pending migrations. The migration runs in a temporary container before the API restarts, so the schema is ready when the new API comes up.

### After changing environment variables

Environment variables live in `.env` and are **not** in the git repository. Edit them manually:

```bash
cd /opt/infra/apps/knecta
nano .env

# Then restart to pick up the new values
docker compose up -d
```

The update script does not modify `.env`. If a new release adds required variables, check `infra/deploy/.env.example` in the updated code for new entries.

### After changing the nginx proxy config

If the update includes changes to `knecta.conf`, the script automatically:

1. Detects the diff between the repo copy and the deployed copy
2. Copies the new config to `/opt/infra/proxy/nginx/conf.d/`
3. Tests the nginx config (`nginx -t`)
4. Reloads nginx if the test passes

If the config test fails, the script warns you and does **not** reload. Fix the issue and reload manually:

```bash
docker exec proxy-nginx nginx -t
docker exec proxy-nginx nginx -s reload
```

---

## Rollback

If an update breaks something, roll back to the previous version. Prefer `./rollback.sh` (it also reverts migrations and records the rolled-back commit in `.deployed-commit`). To do it by hand:

```bash
cd /opt/infra/apps/knecta

# 1. Reset code to previous commit (shown in update output)
git -C repo reset --hard <previous-commit-hash>

# 2. Rebuild (recording the commit) and restart
export GIT_SHA=$(git -C repo rev-parse HEAD) GIT_REF=main BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ)
docker compose build
docker compose up -d

# 3. Verify, then record the deployed commit
curl https://knecta.marin.cr/api/health/ready
echo "$GIT_SHA" > .deployed-commit
```

**Important**: Rollback does **not** undo database migrations. If the failed update included a migration, you may need to manually revert it:

```bash
# Check current migration status
docker compose run --rm -T api npx prisma migrate status

# If needed, manually revert in psql
# (Prisma does not support automatic rollback)
```

---

## Troubleshooting

### "Already up to date" but I pushed changes

The script compares the last successfully deployed commit (`.deployed-commit`) with `origin/main`. Check:

```bash
# Verify the branch
cd /opt/infra/apps/knecta/repo
git remote -v          # Should point to your repo
git branch             # Should be on main
git fetch origin
git log --oneline origin/main -5   # Check latest commits on remote
```

### The site still shows old code after an update

The commit that is really running is shown on the admin **About** page (Administration → About), and by `GET /api/admin/about` (`data.api.commit`). Compare it with the checkout:

```bash
cd /opt/infra/apps/knecta
git -C repo rev-parse HEAD         # what the checkout holds
cat .deployed-commit               # last commit deployed successfully
docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' knecta-api
```

- **They differ**: a previous update did not finish (build, migration or health check failed). Run `./update.sh` again: it rebuilds because the deployed commit is not `origin/main`. Read the step that fails and fix it.
- **The About page shows no commit**: the images were built without `GIT_SHA` (for example by a manual `docker compose build`). Run `./update.sh --force` so they are rebuilt with the commit recorded.
- **They match but the page still looks old**: the browser cached the old bundle (hard refresh), or Docker reused stale layers. Rebuild from scratch with `./update.sh --force --no-cache`.

### API runs out of memory (check the limit in force)

The file in the repository is not proof of what the container runs with. Check:

```bash
docker inspect knecta-api --format '{{.HostConfig.Memory}}'
# expect 1610612736 (1536M); 536870912 is the old 512M limit
```

**Large data imports:** an import file is read in a process of its own, with its own heap, 35% of the container limit (at least 512 MB, at most 4096 MB), one for a running import and one for a preview, besides the Node heap. A very large workbook can fail with `file_too_complex`, and the API goes on: raise the memory limit of `api` in `compose.yml`, or split the file.

**Symptom of the old limit:** building a large ontology fails, the API log shows `JavaScript heap out of memory`, and the container restarts. Within a few minutes the ontology is marked `failed`; after the fix, open it and choose **Try again**.

**Cause:** if `/opt/infra/apps/knecta` is tracked by git (an infrastructure repository), `update.sh` does not copy `compose.yml`. It only warns that the file differs.

**Fix:** take `compose.yml` from `repo/infra/deploy/` into the infrastructure repository by hand (keep your local changes), then recreate the API and check again:

```bash
cd /opt/infra/apps/knecta
diff compose.yml repo/infra/deploy/compose.yml
docker compose up -d api
```

Take `knecta.conf` the same way if the script warns about it.

### API health check fails after update

```bash
# Check API logs for startup errors
docker compose logs --tail 50 api

# Common causes:
# - New env var required (check .env.example for additions)
# - Migration failed (check step 3 output)
# - Dependency not available (Neo4j, sandbox, PostgreSQL)
```

### Migration fails

```bash
# Check migration status
docker compose run --rm -T api npx prisma migrate status

# If a migration is stuck, check the database directly
# and resolve manually, then re-run:
docker compose run --rm -T api npm run prisma:migrate
```

### Docker build fails

```bash
# Try a clean rebuild
docker compose build --no-cache

# If disk space is an issue
docker system prune -f
docker compose build
```

### Proxy config test fails after update

```bash
# Check what changed
diff /opt/infra/apps/knecta/knecta.conf /opt/infra/proxy/nginx/conf.d/knecta.conf

# Test manually
docker exec proxy-nginx nginx -t

# If the new config is broken, restore the old one
# (the update script does not overwrite on test failure)
```

---

## Monitoring After Update

After a successful update, monitor for a few minutes:

```bash
# Watch API logs for errors
docker compose -f /opt/infra/apps/knecta/compose.yml logs -f api

# Check resource usage
docker stats --no-stream

# Test key endpoints
curl -s https://knecta.marin.cr/api/health/ready | jq .
curl -sI https://knecta.marin.cr/ | head -5
```

---

## Differences from install-knecta.sh

| Concern | install-knecta.sh | update.sh |
|---------|-------------------|-----------|
| Directory creation | Yes | No |
| Git clone | Yes (first time) | No (fetch + reset only) |
| .env validation | Yes | Assumes exists |
| Database seed | Yes | No (seed is idempotent but unnecessary) |
| TLS certificate | Post-install instructions | Not handled |
| Proxy setup | Post-install instructions | Auto-detects changes |
| Early exit if current | No | Yes (if `.deployed-commit` matches `origin/main`) |
| Writes `.deployed-commit` | Yes, after health check | Yes, after health checks |
| Rollback instructions | No | Yes (shows commit hashes) |
