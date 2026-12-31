# AGENTS.md

Shared instructions for all coding agents in this repository (Claude Code, OpenCode, Codex and others). This is the single source of truth: `CLAUDE.md` imports it, and other agents read it natively. Edit this file, not copies of it.

## Project Overview

Web Application Foundation with React UI + Node API + PostgreSQL. Production-grade foundation with OAuth authentication, RBAC authorization, and flexible settings framework.

## Technology Stack

- **Backend**: Node.js + TypeScript, NestJS with Fastify adapter
- **Frontend**: React + TypeScript, Material UI (MUI)
- **Database**: PostgreSQL with Prisma ORM (external server, not containerized)
- **Auth**: Passport strategies (Google OAuth and Microsoft Azure AD, both optional) and optional email and password sign-in
- **Testing**: Jest + Supertest (backend), Vitest + React Testing Library (frontend)
- **Observability**: OpenTelemetry, Uptrace, Pino structured logging
- **Containerization**: Docker + Docker Compose
- **Reverse Proxy**: Nginx (same-origin routing)

## Repository Structure

```
/
  AGENTS.md                 # Shared agent rules (this file)
  CLAUDE.md                 # Imports AGENTS.md; Claude Code specifics only
  .claude/                  # Claude Code subagents and commands
  scripts/                  # Repo scripts (validate.mjs, run-migrations.mjs, check-agent-sync.mjs, check-doc-links.mjs, ontology-scale-check.mjs, ontology-build-scale-check.mjs, change-history-scale-check.mjs, semantic-context-scale-check.mjs, fix-time-flags.mjs, clean-orphan-graphs.mjs, ossie-conformance.mjs, field-test.mjs, lib/, e2e/, ux-screens/, brand/)
  apps/
    api/                    # Backend API
      src/
      test/
      prisma/
        schema.prisma
        migrations/
      Dockerfile            # API container (near its code)
    web/                    # Frontend React app
      src/
      src/__tests__/
      Dockerfile            # Web container (near its code)
  docs/                     # Documentation
  examples/                 # Example kits (adventure-works/: sample data, semantic model, verified questions)
  infra/                    # Infrastructure configuration
    compose/
      base.compose.yml       # Core services: api, web, nginx (no DB container — external PostgreSQL required)
      dev.compose.yml        # Development overrides (hot reload, volumes)
      prod.compose.yml       # Production overrides (resource limits)
      otel.compose.yml       # Observability: uptrace, clickhouse, otel-collector
      .env.example           # Environment variables template
    nginx/
      nginx.conf             # Nginx routing configuration
    otel/
      otel-collector-config.yaml   # OTEL Collector config
      uptrace.yml            # Uptrace configuration
  tests/e2e/                # Optional E2E tests
```


## Work tracking

The backlog lives in GitHub issues on `marinoscar/knecta`. `gh` infers the repo from the git remote.

- **Epics** are `epic`-labelled issues titled `[EPIC <CODE>] <title>` (for example `[EPIC DA2] Data Agent v2 …`, #108; `[EPIC MCP] …`, #92). An epic is written as a reference: background, findings, design, then the plan.
- **Child issues** are titled `[<CODE>.<n>] <imperative title>` (for example `[DA2.5] Add the join path resolver`) and linked to the epic as native sub-issues.
- **Labels**: one type label (`enhancement`, `bug`, `security`, `documentation`) plus an area label where one exists (`data-agent`, `mcp`). Epics also get `epic`.
- A closed issue means "code merged", not "capability works in production". When a capability matters, an end-to-end test or a benchmark run proves it.

## MANDATORY: Issue-driven development

All work is tracked in GitHub issues. Nothing is implemented, and no branch or worktree is created, until an issue exists.

- **Find first.** Search existing issues (`gh issue list --state all --search "<terms>"`) and reuse a matching one rather than filing a duplicate. If the user names an issue, work that issue.
- **No issue? Create one, sized to the work:**
  - Small, single-PR change or bug → one issue.
  - Multi-PR or multi-step work → an `epic` issue plus child issues, linked as native sub-issues:
    ```bash
    CHILD_ID=$(gh api repos/marinoscar/knecta/issues/<child#> --jq .id)   # the id, not the number
    gh api repos/marinoscar/knecta/issues/<epic#>/sub_issues -F sub_issue_id=$CHILD_ID
    ```
  - Match the existing issue format (see #108 and its children, #146):
    - Header: **Phase**, **Parent** (`#<epic>` or none), **Sequence**, **Prerequisites**.
    - `## Objective` — one or two sentences.
    - `## Why` (optional) — the evidence: benchmark numbers, a bug report, an audit finding.
    - `## Implementation contract` — files, interfaces, behaviour and what is out of scope, written so an agent can build it without the conversation that produced it.
    - `## Acceptance criteria` — testable checkboxes. Always include typecheck and tests, and the docs/specs to update.
    - `## Verification / completion evidence` — what will prove it (commands, benchmark subset, screenshots).
  - Ask the user before filing if scope is ambiguous or it would need a new epic.
- **Respect prerequisites.** Don't start an issue whose prerequisites aren't merged; say so instead.
- **Update the issue as you go and when done:** comment with what changed, the exact commands run and their real pass/fail output, and tick the acceptance checkboxes that are actually met. Never claim a test passed that you did not run. A benchmark that was not run is reported as not run, with the reason.
- **Finish through a PR to `main`:**
  - PR body: `Fixes #<n>` (plus `Part of Epic #<epic>`), a summary with implementation paths, design decisions, and the tests and benchmark actually run (see PR #144 for the shape).
  - When checks pass, squash-merge it (`gh pr merge <pr> --squash`), confirm the issue closed, and tick it off in the parent epic.
  - Never push work directly to `main`. If checks fail or review is requested, fix them; don't merge around them.
- **Report status** after each issue as a table with columns Issue # | Issue Name | PR (full URL) | Status, where Status is one of `Not started`, `In progress`, `Open — awaiting review`, `Changes requested`, `Merged`, `Blocked — <reason>`. For an epic, show the whole epic's set, not only the last issue.
- Only an explicit user instruction (for example "commit and push to main") overrides this for a given change, and only for that change.

## MANDATORY: Worktree-based development

Every issue is developed in its own Git worktree, on its own branch. **The main checkout stays on `main` at all times.**

- **Branch:** `<type>/<issue#>-<slug>` (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`), always created from an up-to-date `main`. Example: `feat/113-join-path-resolver`.
- **Worktree:** `worktrees/<issue#>-<slug>` under the repo root (git-ignored, never committed).

```bash
git fetch origin && git pull --ff-only                                        # from the main checkout, on main
git worktree add worktrees/113-join-path-resolver -b feat/113-join-path-resolver origin/main
cd worktrees/113-join-path-resolver
# ...work, commit (see Commits), push...
git push -u origin feat/113-join-path-resolver
gh pr create --base main --fill   # body must contain "Fixes #113"
# after the squash-merge, from the main checkout:
git worktree remove worktrees/113-join-path-resolver
git pull --ff-only
git branch -D feat/113-join-path-resolver && git push origin --delete feat/113-join-path-resolver
```

Rules:
- NEVER check out a feature branch in the main checkout, and never work on a feature there.
- One issue → one branch → one worktree → one PR. Never combine issues in a PR.
- If the worktree or branch already exists for the issue, work inside it; don't recreate it.
- Run builds and tests from the worktree. Commands that read `infra/compose/.env` resolve it relative to the worktree root.
- Rebase or merge `main` into a long-running branch rather than cherry-picking.
- An epic may use an integration branch `epic/<code>-<slug>`; its child PRs target it, and the epic merges to `main` in one PR. A child PR runs the fast CI checks only; the end-to-end jobs run on the epic's PR to `main`, or on a child PR labelled `full-ci` (`docs/TESTING.md`, "Continuous Integration").
- Remove the worktree and the branch once the PR is merged. `git worktree list` and `git branch -a` show what exists.

## MANDATORY: Commits

Commit early and often while implementing an issue. Each commit is small, coherent and reviewable.

### Core Commit Rules (MANDATORY)
1. **Commit early, commit often.** Do not leave large uncommitted change sets.
2. Each commit must be **small, coherent, and reviewable**.
3. **One intent per commit** (no "misc fixes" bundles).
4. **Do not include unrelated refactors** unless explicitly requested.
5. If you change behavior, you must add/adjust tests in the same commit or the next immediate commit.
6. Reference the issue (`#<n>`) in the PR, and in commit bodies where useful.

### Commit Message Standard (MANDATORY: Conventional Commits)
Use this format:

`<type>(<scope>): <short imperative summary>`

Allowed types:
- `feat:` new functionality
- `fix:` bug fix
- `refactor:` internal change, no behavior change
- `test:` add/adjust tests only
- `docs:` documentation only
- `chore:` tooling, deps, formatting, build, CI

Scopes (pick one relevant area):
- `api`, `web`, `db`, `infra`, `auth`, `chat`, `ui`, `core`, `jobs`, `docs`, `tests`

Examples:
- `feat(chat): add permit search prompt builder`
- `fix(api): handle missing location gracefully`
- `test(api): cover permit filter edge cases`
- `chore(web): run formatter`


### Commit Cadence (MANDATORY)
Make commits at these checkpoints:

1) **Scaffold / wiring**
- New files, routes, handlers, basic plumbing (even if incomplete).
- Example: `feat(api): scaffold permit lookup endpoint`

2) **Core functionality**
- Implement the smallest working slice end-to-end.
- Example: `feat(core): implement permit filtering by location radius`

3) **Edge cases + validation**
- Input validation, error handling, fallback behavior.
- Example: `fix(api): validate lat/lng inputs and return 400`

4) **Tests**
- Unit/integration tests for the new behavior and critical edge cases.
- Example: `test(api): add coverage for location filter and empty results`

5) **Cleanup**
- Remove dead code, rename for clarity, small refactors strictly related to the change.
- Example: `refactor(core): extract permit query builder`

6) **Docs (if needed)**
- Only if the task requires it.
- Example: `docs(api): document permit endpoint parameters`


### What to Include / Exclude (MANDATORY)
#### Include
- Code + tests for the same feature area
- Minimal config changes needed to run/build/test
- Small, related refactors that reduce complexity for the feature

#### Exclude
- Repo-wide formatting changes unless required
- Dependency upgrades unless required
- Unrelated cleanup in neighboring modules


### Commit Command Sequence (MANDATORY)
Before committing:
1. `git status`
2. `git diff`
3. Stage intentionally:
   - `git add <files>` (or `git add -p` in an interactive shell); never `git add -A` blindly

Commit:
- `git commit -m "<type>(<scope>): <summary>"`

After commit:
- `git status`

Repeat until the next checkpoint is complete, then commit again.

### Handling Mixed Changes (MANDATORY)
If you accidentally made unrelated edits:
- Revert them before committing, or
- Split into separate commits (preferred). Only keep the unrelated commit if explicitly requested.


### If Tests Cannot Be Run (MANDATORY)
If you cannot run tests for a valid reason (missing env, tool not available):
- Still commit, but include a clear note in the commit body.

Example:
- Subject: `feat(api): implement permit search by address`
- Body: `Notes: tests not run (DB env not available).`


### Golden Rule (MANDATORY)
If the diff feels “big,” you waited too long. **Split the work and commit sooner.**


## MANDATORY: Never a headless browser

Screenshots, UI checks and E2E tests run a real, headful browser. A headless browser does not render the page as a person sees it, so a headless check proves nothing about the UI.

- On a machine without a desktop (CI, a container, a cloud session), run under a virtual display: `xvfb-run -a <command>`.
- With Playwright or Puppeteer, pass `headless: false`: both default to headless.
- Never add `--headless` in any form, `headless: true`/`'new'`, a `chrome-headless-shell` binary, or `playwright install --only-shell`.
- Existing users of this rule: `scripts/ux-screens/web.mjs` and `cli.mjs` (see "UI and UX").

## MANDATORY: Keep the API docs current

Any change to an endpoint (a route added, changed or removed; a parameter, body, response field, status, error code, permission or accepted credential) updates its documentation in the same PR.

- **Two places.** The API reference (`/api/docs`, generated from the code) and the written docs: `docs/API.md`, "API Endpoints" in this file and the area's spec in `docs/specs/`.
- **Event streams and the MCP endpoint are left out of the reference** (`@ApiExcludeEndpoint`, `@ApiExcludeController`): the written docs are their only documentation, and a tag description in `api-tags.ts` names each stream and the MCP endpoint.
- **Tag:** one `@ApiTag('KEY')` from the table `apps/api/src/openapi/api-tags.ts`; a new area gets its tag and group there.
- **Summary:** short, starting with a verb, without permissions.
- **Request:** a Zod DTO for the body, and for a `@Query()` or `@Param()` taken as a whole object.
- **UUID in the path:** `ParseUUIDPipe` from `apps/api/src/common/pipes/parse-uuid.pipe.ts`, never Nest's: its 400 names the parameter.
- **Success:** a schema in the module's `*.responses.ts` with `ApiData`, `ApiBareData`, `ApiNoData`, `ApiRawJson` or `ApiDownload` (`apps/api/src/openapi/response-schema.ts`); a `204` or a redirect needs none.
- **Paged list:** a route with a `page` parameter answers `items`, `total`, `page`, `pageSize` and `totalPages`. Take the schema from `pageOf` (`response-schema.ts`) and the number of pages from `totalPagesOf` (`apps/api/src/common/utils/paging.ts`). Mark an older field with `deprecated`.
- **Errors:** state a route's own statuses and codes with `@ApiResponse({ status, description })`. Never write an error schema: `api-errors.ts` adds it.
- **Credentials:** `@Auth()` gives the reference the permissions and whether a personal access token is accepted; never write those into a summary or description. A handler that refuses a token itself takes `@ApiWebSession()` above `@Auth()`; a route guarded by `JwtAuthGuard` alone takes `@ApiSignedIn()` or `@ApiWebSession()`.
- **Access:** `access` in `@Auth()` gives the reference the required level, the 404 and, above `use`, the 403 `ACCESS_LEVEL_REQUIRED`; never write those by hand ("Access control rules").
- **Add every new response field to the schema by hand:** `tsc` does not report an undocumented extra field. When a response changes, cover the route in `apps/api/test/openapi/openapi-real-responses.spec.ts`.
- **A whole row of a job table** goes through `withoutJobColumns` (`apps/api/src/common/jobs/job-columns.ts`) before a service returns it.
- **Run the tests:** `cd apps/api && npx jest --config ./test/jest.config.js test/openapi`. Never add an exception to a list in them to make a new endpoint pass (`WITHOUT_SCHEMA` in `openapi-responses.spec.ts` is empty and stays empty).
- **The reference page is served by Knecta itself, with no CDN.** Update the vendored browser file only with `apps/api/scripts/update-api-reference.js`.

## Architecture Principles

1. **Separation of Concerns**: UI handles presentation only; API handles all business logic and authorization
2. **Same-Origin Hosting**: UI at `/`, API at `/api`, API reference at `/api/docs`
3. **Security by Default**: All API endpoints require authentication unless explicitly public
4. **API-First**: All business logic resides in the API layer
5. **No request outlasts the proxy**: a route that reaches a warehouse or a model inside its request has `@RequestBudget()` (504 `REQUEST_TIMED_OUT` after 50 s; `apps/api/test/architecture/request-budget-routes.spec.ts`) and writes through `commitWithinBudget` (`apps/api/src/common/request-budget.ts`)
6. **Every design works on several servers**: assume Knecta runs as identical copies behind a load balancer, where any request can reach any copy and any copy can stop at any moment (see "Multi-server rules")

## UI and UX

The web UI and the CLI follow **`docs/UX-DESIGN-SYSTEM.md`** (Petrol & Copper). Read it before changing how anything looks or behaves.

- **Web pages** compose the kit in `apps/web/src/ui` (`PageContainer` → `PageHeader` → content; `ResponsiveList`, `StatusChip`, `EmptyState`, `ErrorBanner`, skeletons, `useConfirm`, `StepProgressCard`, `JobStatusCompact`, `ConnectionNotice`). Work that runs in the background is followed with `apps/web/src/hooks/usePolling.ts` ("Long-running work" in the design doc). No hex colours in components: use the theme (`apps/web/src/theme/brand.ts`).
- **Dates and times:** every date shown goes through `apps/web/src/ui/time.ts`, in the person's time zone: `<RelativeTime>` and `<DateTime>` on screen, the formatters for strings built outside React (design doc §8.14; `apps/web/src/__tests__/architecture/date-formatting.test.ts`).
- **Numbers from data** go through `apps/web/src/ui/numberFormat.ts` in the column's format; counters of the interface stay `toLocaleString()` (design doc §8.15).
- **Requests:** call the API through `api` or `fetchWithSession` (`apps/web/src/services/`), never raw `fetch`: failures then get a plain sentence and a 401 refreshes the session (§8.6 of the design doc).
- **Questions:** `AskComposer` (`apps/web/src/components/ask`) is the only question box; no screen builds its own.
- **Navigation** lives in one table, `NAVIGATION` in `apps/web/src/components/shell/navigation.ts`. Add destinations there only. Connections, Semantic models and Data import are hidden for a person who can neither create nor reach one (`services/homeSummary.ts`, one call).
- **No access:** a page of one item shows `ItemNotFound` (`components/access`) for every 404, so an unknown id and an item not shared look the same.
- **Settings and admin cards** are declared in `apps/web/src/config/userSettingsSections.ts` and `apps/web/src/config/adminSections.ts` (the hub, console rail, drill-down title and route guard all read them). Add a card there, add its page and route; use the permission the API enforces. See §7.5 of the design doc.
- **CLI** output uses `tools/app/src/utils/brand.ts` (tokens, banner, colour rules) and `tools/app/src/utils/output.ts` (helpers); menus use `tools/app/src/interactive/prompt-theme.ts`. Never colour with chalk or ANSI codes directly.
- **Graph downloads:** a new graph view gets "Download PNG" through `useGraphPng`, with a painter for any text it draws as HTML (`docs/specs/ONTOLOGY.md`, "Picture download").
- **Screenshots** in `docs/ux/screenshots/` are regenerated with `scripts/ux-screens/web.mjs` and `cli.mjs` (headful Chromium under `xvfb-run -a`, never headless).

## Key Commands

```bash
# Check AGENTS.md / CLAUDE.md are in sync (also runs in CI)
node scripts/check-agent-sync.mjs

# Check that every image and relative link of the Markdown files resolves (anchors included; no network; exit 1 on a miss)
node scripts/check-doc-links.mjs

# Validate everything: migrations, Prisma client, typecheck, tests, restart + health of the dev services
node scripts/validate.mjs            # npm run validate; flags --skip-db --skip-tests --skip-services; exit 1 on any FAIL

# Apply migrations (inside the dev API container) and generate the Prisma client
node scripts/run-migrations.mjs      # npm run db:migrate

# One-off: clear wrong time flags on stored semantic models (#561); --dry-run first, it writes nothing
node scripts/fix-time-flags.mjs --dry-run

# Find graphs in Neo4j that belong to no ontology (left by deletions before #744); --yes deletes them for good.
# WARNING: with a Neo4j shared with another deployment's PostgreSQL, its graphs are listed as orphans
node scripts/clean-orphan-graphs.mjs --dry-run

# Unit tests of the repo scripts (also run in CI)
npm run test:scripts

# Adventure Works example kit: write the SQL that loads the sample (`examples/adventure-works/README.md`)
node examples/adventure-works/build-sql.mjs --out adventure-works.sql

# Official Ossie validator, at the pinned commit, on every 0.3 document Knecta writes (git and uv; exit 0 passed, 1 failed, 2 not run; `docs/TESTING.md`, "Official Ossie Validator")
node scripts/ossie-conformance.mjs

# Measure the business-ontology slice endpoints on the generated 3,000-concept ontology against the epic #202 targets (needs a running API, Neo4j and a PAT; exit 1 on a miss)
KNECTA_PAT=pat_... KNECTA_ONTOLOGY_ID=<id> node scripts/ontology-scale-check.mjs --seed

# Build an ontology of a given size with the real services and stub embeddings against the epic #690 limits (needs apps/api built, a throwaway PostgreSQL database and Neo4j; exit 1 on a miss; not run in CI: too slow; `docs/TESTING.md`, "Ontology Build Scale Check")
node scripts/ontology-build-scale-check.mjs --tables 500 --yes-throwaway-database   # --fields, --embedding-delay-ms, --extra-checks

# Measure change history on a large semantic model against the limits of its spec (needs apps/api built and a throwaway PostgreSQL database; exit 1 on a miss; not run in CI; `docs/TESTING.md`, "Change history scale check")
node scripts/change-history-scale-check.mjs --yes-throwaway-database   # --datasets, --fields, --versions, --repeats

# Build a generated catalog (schemas of one PostgreSQL database stand in for databases) and time the catalog search (epic #1334; needs apps/api built and POSTGRES_HOST and POSTGRES_DB naming a throwaway database, no migrations, Neo4j or model; exit 0 met, 1 missed, 2 not run or not cleaned up, 130 interrupted; not run in CI; `docs/TESTING.md`, "Semantic context scale check")
node scripts/semantic-context-scale-check.mjs --yes-throwaway-database   # --databases 20, --schemas 10, --tables 20 (the defaults), --workers, --max-seconds, --keep

# Ask a set of questions to a running Knecta and record how each was answered; a person grades them (spends model tokens; needs a PAT with data_agent:read, write and delete; without --yes nothing runs; exit 0 all answered, 1 not all, 2 nothing run; `docs/TESTING.md`, "Data Agent Field Test")
KNECTA_URL=https://... KNECTA_PAT=pat_... node scripts/field-test.mjs --ontology <id> --yes   # --group F, --question C3, --parallel 3, --out <dir>, --keep-answers
KNECTA_URL=https://... KNECTA_PAT=pat_... node scripts/field-test.mjs --cleanup --out <dir>   # deletes the chats of that run

# Ontology Doctor from the CLI (after `app auth login`; the API routes accept a personal access token, the CLI does not take one; `tools/app/README.md`, "Ontology Doctor")
app doctor run --ontology <id> --wait --fail-on breaking   # exit 0 passed, 1 open findings or run not completed, 2 error, 130 stopped waiting; --full for a full examination
app doctor status --ontology <id>
app doctor history --ontology <id> --limit 20
app doctor report --ontology <id> --format md --out report.md

# Change history from the CLI, read-only (after `app auth login`; exactly one of --model and --ontology; times in the profile zone, --utc for UTC; exit 0 done, 2 error; `tools/app/README.md`, "Change history")
app history list --model <id>             # or --ontology <id>; --limit 25, --json
app history show <version> --model <id>   # changed and affected elements; --json adds before and after

# Setup: copy environment template
cp infra/compose/.env.example infra/compose/.env

# NOTE: An external PostgreSQL server is required. There is no DB container in compose.
# Set POSTGRES_HOST (and related vars) in infra/compose/.env to point to your PostgreSQL server
# before starting any compose stack.
#
# The API container joins an external Docker network called "devnet" to reach the
# PostgreSQL server. This network must exist before starting the stack:
#   docker network create devnet

# Start development (from infra/compose folder)
cd infra/compose && docker compose -f base.compose.yml -f dev.compose.yml up

# Start development with observability (Uptrace UI at http://localhost:14318)
cd infra/compose && docker compose -f base.compose.yml -f dev.compose.yml -f otel.compose.yml up

# Start production mode
cd infra/compose && docker compose -f base.compose.yml -f prod.compose.yml up

# Run API tests
cd apps/api && npm test

# Run frontend tests
cd apps/web && npm test

# Generate Prisma client after schema changes
cd apps/api && npm run prisma:generate

# Create a new migration (development)
cd apps/api && npm run prisma:migrate:dev -- --name <migration_name>

# Apply migrations (production)
cd apps/api && npm run prisma:migrate

# Note: Use npm scripts (prisma:*) instead of direct npx commands
# They automatically construct DATABASE_URL from individual env vars
```

## Service URLs (Development)

**Local:**
- **Application**: http://localhost:8319 (via Nginx)
- **API reference**: http://localhost:8319/api/docs
- **Neo4j Browser**: http://localhost:7474 (direct, dev only)
- **Uptrace**: http://localhost:14318 (when otel stack running)

**VPS (via wildcard reverse proxy):**
- **Application**: https://knecta.dev.marin.cr
- **API reference**: https://knecta.dev.marin.cr/api/docs

## VPS Deployment with HTTPS

When deploying to a VPS (e.g. `dev.marin.cr`), the app must be served over HTTPS because Google OAuth requires it for sensitive scopes. The setup uses a **wildcard subdomain pattern** — each project gets its own subdomain (e.g. `knecta.dev.marin.cr`) instead of a port number.

### Prerequisites

1. **Wildcard DNS record**: `*.dev.marin.cr → <VPS IP>` (A record in Route 53)
2. **Wildcard SSL certificate**: Obtained via Certbot with the Route 53 DNS-01 challenge:
   ```bash
   sudo certbot certonly --dns-route53 -d "*.dev.marin.cr" -d "dev.marin.cr"
   ```
   Requires AWS credentials with Route 53 permissions on the VPS (`/root/.aws/credentials`).
3. **External Docker network**: The API container joins `devnet` to reach the host PostgreSQL:
   ```bash
   docker network create devnet
   ```

### Host Nginx Wildcard Config

A single Nginx config (`/etc/nginx/sites-available/dev-wildcard`) handles all `*.dev.marin.cr` subdomains. To add a new project, add one line to the `map` block:

```nginx
map $host $backend_port {
    knecta.dev.marin.cr    8319;
    app2.dev.marin.cr      8320;
    # add new projects here
}
```

Then reload Nginx: `sudo systemctl reload nginx`

### Environment Configuration for VPS

In `infra/compose/.env`, set:
```
APP_URL=https://knecta.dev.marin.cr
GOOGLE_CALLBACK_URL=https://knecta.dev.marin.cr/api/auth/google/callback
```

The Google Cloud Console must also have `https://knecta.dev.marin.cr/api/auth/google/callback` as an authorized redirect URI.

## API Endpoints (MVP)

### Authentication
- `GET /api/auth/providers` - Enabled sign-in methods (Public): `{ providers: [{ name, enabled }], password: { enabled } }` (`password.enabled` is the effective state of the password switch); the array lists only configured OAuth providers, and a disabled provider's routes answer 404
- `GET /api/auth/google` - Initiate Google OAuth
- `GET /api/auth/google/callback` - OAuth callback (302 to `/auth/callback`; a refused sign-in carries a fixed `error`: `sign_in_cancelled`, `sign_in_expired`, `authentication_failed`; `docs/SECURITY-ARCHITECTURE.md`, "Single sign-on callbacks")
- `GET /api/auth/microsoft` - Initiate Microsoft OAuth
- `GET /api/auth/microsoft/callback` - Microsoft OAuth callback (the same)
- `POST /api/auth/login` - Email and password sign-in (Public; 404 while password sign-in is off, see "Authentication rules"; one 401 `INVALID_CREDENTIALS` for every failure, 423 `ACCOUNT_LOCKED` after 5 failures for 15 minutes, unknown emails too; both counted in PostgreSQL over all API processes, as every request limit, and 503 `LIMITS_UNAVAILABLE` when they cannot be; 429 over 10 per address per minute; `passwordChangeRequired` and JWT `pcr: true` when the password must change). Only `apps/api/src/auth/password/credential.service.ts` touches `user_credentials` (`apps/api/test/architecture/password-credentials.spec.ts`); first administrator by `INITIAL_ADMIN_AUTH`: `docs/SECURITY-ARCHITECTURE.md`
- `POST /api/auth/refresh` - Refresh access token
- `POST /api/auth/logout` - Logout and invalidate session
- `POST /api/auth/logout-all` - Logout from all devices
- `POST /api/auth/logout-others` - Sign out every other session, keep this one (204; web session only, PAT 403; audited `auth.sessions_revoked`)
- `POST /api/auth/password/change` - Change or set your own password `{ currentPassword?, newPassword }` (204; web session only, PAT 403; 404 when password sign-in is off; 401 `INVALID_CURRENT_PASSWORD`, counted toward lockout; `currentPassword` may be omitted only with no password yet or "must change", and only within 10 minutes of sign-in (`auth_time`), else 401 `REAUTH_REQUIRED`; 400 `PASSWORD_POLICY` incl. `same_as_current`; revokes other sessions; audited `auth.password_changed`/`auth.password_set`). While the JWT has `pcr: true`, `JwtAuthGuard` allows only `me`, `logout`, `refresh`, `providers` and this route; everything else (and the user's PATs) is 403 `PASSWORD_CHANGE_REQUIRED`
- `GET /api/auth/me` - Get current user, with `signInMethods: [{ provider, email, linkedAt }]`, `password: { set, changedAt, mustChange }`, `activeSessions`, `passwordChangeRequired`, `isSuperAdmin` and `timeZone` (the saved zone, or `null`)

### Personal Access Tokens (any signed-in user, own tokens only)
- `POST /api/pat` - Create a token (`name`, `durationValue` 1-999, `durationUnit` minutes|days|months); the raw `pat_` token is returned once
- `GET /api/pat` - List own tokens (newest first, never the token or hash)
- `DELETE /api/pat/{id}` - Revoke (204; 404 if unknown, not yours or already revoked)
- `DELETE /api/pat/{id}/permanent` - Delete a revoked or expired token (204; 409 while active)

Use as `Authorization: Bearer pat_...` on the web API. Settings → Access tokens (`/settings/tokens`). Spec: `docs/API.md`, `docs/SECURITY-ARCHITECTURE.md`.

### Device Authorization (RFC 8628)
- `POST /api/auth/device/code` - Generate device code (Public)
- `POST /api/auth/device/token` - Poll for authorization (Public)
- `GET /api/auth/device/activate` - Get activation info
- `POST /api/auth/device/authorize` - Approve/deny device
- `GET /api/auth/device/sessions` - List device sessions
- `DELETE /api/auth/device/sessions/{id}` - Revoke device session (also revokes its refresh tokens: the device is signed out once its access token expires)

### Users (Admin-only)
- `GET /api/users` - List users (paginated)
- `GET /api/users/{id}` - Get user by ID
- `PATCH /api/users/{id}` - Update user (display name, activation, `dailyTokenCap`: a whole number from 1,000 to 2,000,000,000, or `null` for no cap of their own; audited `user:update`)
- `PUT /api/users/{id}/roles` - Update user roles

Rows carry `signInMethods`, `passwordStatus` (`none|set|must_change|locked`), `status` (`active|disabled|invited`), `lockedUntil` and `ownedItemCount` (connections, semantic models and ontologies they own); pending invitations follow the users as rows with id `invite:<allowlistId>` (`?status=invited`). The routes below need `users:write` and a web session (a PAT gets 403 `WEB_SESSION_REQUIRED`, `@Auth({ webSessionOnly: true })`); password routes answer 404 while password sign-in is off. Never a password (except `generate`) or a hash in a response, log or audit row.
- `POST /api/users` - Add a user with a password (`{ email, role, password, mustChange = true }`; 409 `USER_EXISTS`; 400 `PASSWORD_POLICY`, `INVALID_ROLE`)
- `POST /api/users/invitations` - Invite a single sign-on account with a role (`{ email, role }`; allowlist `invited_role`, given at first sign-in; 404 without an SSO provider)
- `POST /api/users/password/generate` - One generated password that passes the policy (nothing stored)
- `PUT /api/users/{id}/password` - Set a password (`{ password, mustChange = true }`; clears the lock, revokes refresh tokens; own account 400 `USE_CHANGE_PASSWORD`)
- `POST /api/users/{id}/unlock`, `POST /api/users/{id}/require-password-change` - 204; 409 `NO_PASSWORD`
- `POST /api/users/{id}/sessions/revoke` - Sign the user out of every device (204)

### Groups (Admin-only)
- `GET /api/groups?q=&page=&pageSize=` - List groups by name without case (paged, 25, at most 100; `users:read`): rows `{ id, name, description, memberCount, members (first 5 { id, displayName }), grantCount }`
- `GET /api/groups/:id` - One group with all members `{ id, displayName, email, role, isActive }` (`users:read`; 404 `GROUP_NOT_FOUND`)
- `POST /api/groups` - Create `{ name, description?, memberIds? }` (`users:write`, web session; 201 the list row; 409 `GROUP_NAME_TAKEN`; 422 `USERS_NOT_FOUND`; at most 500 members; disabled people can be members; audited `group.created`)
- `PATCH /api/groups/:id` - `{ name?, description? }` (`users:write`; the list row; 409 `GROUP_NAME_TAKEN`; audited `group.updated`)
- `PUT /api/groups/:id/members` - The whole list `{ memberIds }` (`users:write`, web session; the list row; 422 `USERS_NOT_FOUND`; audited `group.members_changed`, ids added and removed)
- `DELETE /api/groups/:id` - 204, its grants with it (`users:write`, web session; audited `group.deleted`, id, name and counts)
- Sharing, the same under `/api/connections/:id/access`, `/api/semantic-models/:id/access` and `/api/ontologies/:id/access` (the area's read or write permission plus a level on the item: none is 404 as an unknown id, too low is 403 `ACCESS_LEVEL_REQUIRED`; `docs/specs/ACCESS-CONTROL.md` §11; lists and details of the three items carry `access: { level, owner, shared? }`, `shared` only for level `owner`):
- `GET .../access` - Level `use`: `{ owner, myLevel, canShare }`, and for level `owner` also `everyone`, `everyoneGrantId`, `grants`
- `PUT .../access` `{ subject: { kind: everyone|user|group, id? }, level: use|edit }`, `DELETE .../access/:grantId` (204; 404 `GRANT_NOT_FOUND`) and `PUT .../access/owner` `{ userId }` (administrators only) - Level `owner`, web session only; 422 `LEVEL_NOT_ALLOWED` (`edit` on a connection or an LLM model), `SUBJECT_NOT_FOUND`, `SUBJECT_IS_OWNER`, `OWNER_NOT_ALLOWED`; the area's 409 while being deleted; audited `access.granted|changed|revoked|owner_changed`
- `GET|PUT /api/llm/models/:id/access` and `DELETE .../:grantId` - Who can use an LLM model, as above with `llm_providers:write` (`level` `use` only; no owner and no owner route; `isDefault` true: everyone may use it whatever its grants; `docs/specs/LLM-PROVIDERS.md`, "Who can use a model")
- `GET /api/access/subjects?q=&limit=` - Active users and groups to share with, `{ kind: user|group, id, name, detail }` (`detail`: a user's email, a group's member count; one of `connections:write`, `semantic_models:write`, `ontologies:write`; `q` at least 2 characters, redacted in request logs; at most 20; 60 per user per minute, 429 `RATE_LIMITED`; `docs/specs/ACCESS-CONTROL.md` §12)
- `GET /api/access/review?q=&type=&ownerId=<user id>|none&subjectKind=user|group&subjectId=&shared=private|some|everyone&page=&pageSize=` - Who can reach what, one row per item (`rbac:manage`; 20 per page, at most 100): `{ type, id, name, owner, everyone, grants (first 5), grantCount, peopleCount }` (`peopleCount`: active people, administrators left out); LLM models (`ai_model`) come last, have no owner and are never in `ownerId=none`, and the default one has `everyone: 'use'` without a grant; a person's filter is `AccessService.sqlWhere` (nothing for a disabled person); `q` redacted in request logs; not audited; `docs/specs/ACCESS-CONTROL.md` §13
- `GET /api/access/review/export?format=csv|xlsx` - The same filters as a file, one row for each way each person got to an item, streamed (`rbac:manage`; at most 100,000 rows, `X-Access-Count`, `-Total`, `-Truncated`; text is never a formula; 10 per user per minute, 429; audited `access.review_exported`, format and counts only)

### Settings
- `GET /api/user-settings` - Get current user's settings
- `PUT /api/user-settings` - Replace user settings (an optional key left out is removed, `defaultModelId` too)
- `PATCH /api/user-settings` - Partial update user settings (`defaultModelId`: the model your questions run on, `null` removes it, one you cannot use is 400 `MODEL_NOT_AVAILABLE`; the former `defaultProvider` is ignored; `timeZone`: an IANA id or `UTC`, `null` removes it, an unknown zone is 400; `docs/specs/TIME-ZONES.md`. All time zone calculations of the API are in `apps/api/src/common/time/time-zone.ts`; the zone is personal data: never logged with content, never in user lists or exports)
- `GET /api/system-settings` - Get system settings
- `PUT /api/system-settings` - Replace system settings (Admin)
- `PATCH /api/system-settings` - Partial update system settings (Admin)

### Allowlist (Admin-only)
- `GET /api/allowlist` - List allowlisted emails (paginated, filterable)
- `POST /api/allowlist` - Add email to allowlist
- `DELETE /api/allowlist/{id}` - Remove email from allowlist

### Storage Objects
- `POST /api/storage/objects/upload/init` - Initialize resumable upload
- `GET /api/storage/objects/:id/upload/status` - Get upload progress
- `POST /api/storage/objects/:id/upload/complete` - Complete multipart upload
- `DELETE /api/storage/objects/:id/upload/abort` - Abort upload
- `POST /api/storage/objects` - Simple file upload
- `GET /api/storage/objects` - List objects (paginated)
- `GET /api/storage/objects/:id` - Get object metadata
- `GET /api/storage/objects/:id/download` - Get signed download URL
- `DELETE /api/storage/objects/:id` - Delete object
- `PATCH /api/storage/objects/:id/metadata` - Update metadata

### Database Connections
Each route also needs a level on the connection (`use`, or `owner`; administrators own all): none is 404 as an unknown id, too low is 403 `ACCESS_LEVEL_REQUIRED`; the list is filtered. With `use` only `id`, `name`, `description`, `dbType`, `databaseName`, `capabilities`, `access`; the connection of a data import shows its host, account and options to administrators only. A new connection is private. Every way to name a connection in a semantic model route needs `use` on it (404) (`docs/specs/ACCESS-CONTROL.md` §6).
- `GET /api/connections` - List connections (paginated; `canCreate`: whether the caller can create one now)
- `GET /api/connections/:id` - Get connection by ID (list and get carry `capabilities.discovery`)
- `POST /api/connections` - Create new connection (administrators, and Contributors while `access.contributorsCreateConnections` is on; else 403 `CONNECTION_CREATION_RESTRICTED`)
- `PATCH /api/connections/:id` - Update connection (`owner`; `null` clears `databaseName`, `description` or `username`; changing any field but `name` and `description` needs the right to create connections, and for the connection of a data import an administrator: 403 `CONNECTION_CREATION_RESTRICTED`; 400 `CONNECTION_PASSWORD_REQUIRED` when a non-administrator changes the destination without the password)
- `DELETE /api/connections/:id` - Delete connection (`owner`; 409 `CONNECTION_IN_USE` with `details.semanticModels` (those the caller reaches) and `hidden` while a semantic model or a live run uses it)
- `POST /api/connections/test` - Test new connection params (who may create)
- `POST /api/connections/:id/test` - Test existing connection (`owner`)
- `GET /api/connections/:id/query-history` - Whether a run may learn from what people queried there: `{ supported, access: yes|needs_permission|not_supported|unknown, windowDays, available (the system switch), enabled, days, excludeLogins, grantSql, summary: { queries, people, days }|null }` (#1349; `connections:read`, `use`; `excludeLogins` and `grantSql` null without `owner` and `connections:write`; Snowflake only; a source that does not answer is `unknown`; counts kept in memory 15 minutes; no query is read)
- `PUT /api/connections/:id/query-history` - `{ enabled, days (7-365), excludeLogins (at most 100) }` (`connections:write`, `owner`, web session only; 409 `QUERY_HISTORY_DISABLED`, 422 `QUERY_HISTORY_NOT_SUPPORTED`; audited `connection.query_history_changed` with the days and the number of logins, never a login)

### Semantic Models
Every route under `/api/semantic-models` also needs a level on the model: reads and drift `use`, writes `edit`, deletion `owner`; none is 404 as an unknown id (before rate limits), too low 403 `ACCESS_LEVEL_REQUIRED`; the list is filtered; the creator owns a new model. Without `use` on a connection the model reads, an editor changes texts, renames and reviews only: else 403 `CONNECTION_ACCESS_REQUIRED` with `details.sourceKeys` (`docs/specs/ACCESS-CONTROL.md` §7).
- `GET /api/semantic-models` - List semantic models (paginated; each with `sources`; `?connectionId=` matches any source; list and detail carry `deletion`, set only in status `deleting`)
- `GET /api/semantic-models/:id` - Get semantic model by ID (`access.canReadWarehouse`; from `edit` also `access.missingSources: [{ sourceKey, connectionName, ownerName }]`)
- `PATCH /api/semantic-models/:id` - Update semantic model (a `model` body is checked against the Ossie 0.1.1 schema: 422 `OSSIE_SCHEMA_INVALID` with `details.problems`; a field or metric may state `number_format` in its Knecta extension, a broken one is 422 `MODEL_INVALID` on every write, `docs/specs/NUMBER-FORMATS.md`, "In the semantic model"; a new or changed query dataset is checked as in an import (422 `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_TOO_LONG`, `PRIMARY_KEY_REQUIRED`, `QUERY_DATASETS_DISABLED`); with a `model` the response has `ontologiesOutOfDate: [{ id, name, builtFromVersion }]` (those the caller reaches) and `ontologiesOutOfDateHidden`, absent when it could not be read)
- `DELETE /api/semantic-models/:id` - Delete in the background (202, status `deleting`; runs and their traces included; cannot be stopped or undone; 404 once gone; 409 `SEMANTIC_MODEL_IN_USE` with `details.ontologies` (those the caller reaches) and `details.hidden` while an ontology of any status uses it, `RUN_IN_PROGRESS`, `SEMANTIC_MODEL_DELETING`; nothing is deleted). Every other write of a `deleting` model is 409 `SEMANTIC_MODEL_DELETING`
- `POST /api/semantic-models/:id/deletion/continue` - Go on with a stopped deletion (`semantic_models:delete`, level `owner`; 202; 404 without one, 409 `DELETION_RUNNING`)
- `GET /api/semantic-models/:id/ontologies` - Ontologies on the model: `{ items (reachable ones): [{ id, name, status, graph: current|out_of_date|unknown, canEdit, dataAgentEnabled, concepts: { total, withData } }], hidden (a count of the others), tables (every dataset of the stored model): [{ dataset, concepts: [{ ontologyId, name, displayName }] }] }` (`semantic_models:read`, level `use`; without `ontologies:read` `items` and `tables` are empty and all are counted in `hidden`; no description, expression or query text; not audited)
- `GET /api/semantic-models/:id/yaml` - Export as YAML (same code as export, not audited)
- `GET /api/semantic-models/:id/export?format=yaml|json&spec=0.1.1|0.3` - Export as an Ossie document (`semantic_models:read`; attachment; `spec=0.3` is Ossie `0.3.0.dev0`, development: storage stays 0.1.1; headers `X-Ossie-Spec-Version`, `X-Ossie-Spec-Status`, `X-Ossie-Schema-Valid`, `X-Ossie-Lossy-Mappings`; in 0.3 a dataset `source` is `{ kind: table, identifier: [database, schema, table] }`, in 0.1.1 the string `database.schema.table`; audited `semantic_model.exported`; a query dataset's `source` stays the query string in both) A dataset query over several connections is lossy in both versions (`X-Ossie-Lossy-Mappings`, also for 0.1.1 then, and `X-Ossie-Lossy-Datasets`)
- `GET /api/semantic-models/excel/template` - A blank Excel workbook of a semantic model, attachment `knecta-semantic-model-template.xlsx` (`semantic_models:read`; no job)
- `POST /api/semantic-models/:id/excel/export` - Write the model as an Excel workbook in the background (#1261; `semantic_models:read`; 202 `{ jobId, progress }`; 404, 409 `MODEL_EMPTY`, `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`; 10 per user per minute (429); changes nothing but the first element rows; audited `semantic_model.exported` with `format: 'xlsx'` and counts when it completes; `docs/specs/EXCEL-WORKBOOKS.md`)
- `POST /api/semantic-models/:id/excel/check` - Check an edited workbook in the background (#1262; `semantic_models:write`; multipart `file` (.xlsx, 10 MB), `mode` merge (default, removes nothing)|replace; 202 `{ jobId, progress }`; 400, 409 `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`, 413; 10 per user per minute (429); changes nothing; the job's `report` lists changes and rows that need fixing, and `impact` as the import below (renames by row id as `table_renamed`, `field_renamed`), never in logs or audit; `docs/specs/EXCEL-WORKBOOKS.md`)
- `POST /api/semantic-models/:id/excel/import` - Apply a completed check `{ checkJobId, acceptOutdated? }` (#1262; `semantic_models:write`; 202; 404 `EXCEL_JOB_NOT_FOUND`; 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `WORKBOOK_OUTDATED`, `MODEL_VERSION_STALE`, `EXCEL_JOB_RUNNING`; 10 per user per minute; the workbook is laid over the stored document, so only changed cells change, renames keep their element rows and changed elements are not reset to needs review; one history version `imported`; audited `semantic_model.imported` with `format: 'xlsx'`)
- `GET /api/semantic-models/:id/excel/jobs/latest?kind=`, `.../jobs/:jobId`, `.../jobs/:jobId/file` and `POST .../jobs/:jobId/cancel` - The caller's own Excel jobs (`semantic_models:read`; another person's or an unknown one is 404 `EXCEL_JOB_NOT_FOUND`; the file of a completed export is an attachment `<name>.xlsx`, else 409 `EXCEL_FILE_NOT_READY`; cancel 202, 409 `EXCEL_JOB_NOT_RUNNING`; jobs and files are deleted 24 hours after they ended; content, never logged or audited)
- `POST /api/semantic-models/excel/check` and `POST /api/semantic-models/excel/import` - A new model from a workbook, in the background (#1263; `semantic_models:write` and `connections:read`; check: multipart `name`, `file` or `checkJobId` (the file of your earlier check), `sourceMap?`, `defaultSource?` as JSON text; import `{ checkJobId, name?, sourceMap?, defaultSource? }`; 202; 409 `SEMANTIC_MODEL_NAME_TAKEN`, `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `EXCEL_JOB_RUNNING`; 10 per user per minute; an unmapped source completes the check with `valid: false` and `unmapped`; same checks, history and audit as `POST /api/semantic-models/import`, `format: 'xlsx'`; the job view has `semanticModelId`; `docs/specs/EXCEL-WORKBOOKS.md`)
- `POST /api/semantic-models/:id/document/check` and `.../document/import`, `POST /api/semantic-models/document/check` and `.../document/import` (a new model), each with `.../document/jobs/latest?kind=`, `.../jobs/:jobId` and `.../jobs/:jobId/cancel` - A YAML or JSON document (10 MB) checked and imported in the background (#1536), with the rules of `POST :id/import` and `POST import` and the permissions, refusals and limits of the workbook routes beside them; multipart `file`, `mode`, `sourceMap` (a new model: `name`, `file` or `checkJobId`, `sourceMap`, `defaultSource`); a connection silent for 3 minutes ends the job `source_unavailable`; a person's action; `docs/specs/EXCEL-WORKBOOKS.md`
- `GET /api/semantic-models/excel/jobs/latest?kind=`, `.../excel/jobs/:jobId` and `POST .../excel/jobs/:jobId/cancel` - The caller's own jobs of new models from a workbook (`semantic_models:read`; 404 `EXCEL_JOB_NOT_FOUND`, 409 `EXCEL_JOB_NOT_RUNNING`)
- `POST /api/semantic-models/:id/import` - Import an Ossie 0.1.1 or 0.3.0.dev0 document (YAML or JSON; 0.3 is read as 0.1.1, `lossy` lists what is left out, `docs/specs/SEMANTIC-MODELS.md`, "Ossie 0.3 import"), `mode` replace|merge (merge never removes), `dryRun` returns problems, diff and counts per kind and a source check (`semantic_models:write`; `If-Match` model version to apply, a stale one is 409 `MODEL_VERSION_STALE` also on a dry run, absent is 428; 422 `IMPORT_UNREADABLE`, `IMPORT_TOO_LARGE`, `OSSIE_VERSION_UNSUPPORTED`, `IMPORT_INVALID`; a dry run's `sources` is the table lookup of each dataset on its own connection; each dataset goes to a source of the model by `source_key` or database, through `sourceMap` `{ "<database or source_key>": "<source key>" }`, else 422 `IMPORT_SOURCE_UNMAPPED` with `details.unmapped`, dry runs included; a dry run returns `sourceMapping`; `impact` (#1512, dry run and applied alike): the concepts of ontologies on the model that lose their data (at most 200), counts of verified queries, the ontologies to rebuild and `hidden` numbers for those the caller cannot reach, no ontology changed; `fileName` (at most 200 characters) is kept in the change history, never logged or audited; audited `semantic_model.imported`, applied imports only; a query dataset is checked in code, never run: read-only rules, `primary_key`, tables read by listing, `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_TOO_LONG`, `PRIMARY_KEY_REQUIRED`, `QUERY_DATASETS_DISABLED` and source codes inside `IMPORT_INVALID`, dry runs included)
- `POST /api/semantic-models/import` - A new model from an Ossie 0.1.1 or 0.3.0.dev0 document, without a generation run `{ name, document, format?, dryRun?, sourceMap?, defaultSource?, fileName? }` (`semantic_models:write` and `connections:read`; `sourceMap` `{ "<database or source_key>": { connectionId, database|null } }`; a table dataset's `source` is moved to the chosen database, a dataset query is never rewritten; 200 dry run, 201 created; 409 `SEMANTIC_MODEL_NAME_TAKEN`, dry runs too; 422 `IMPORT_SOURCE_UNMAPPED`, `SOURCE_SEVERAL_DATABASES`, `SOURCE_NOT_DISCOVERABLE` and the import's document codes; reads listings only, calls no model; audited `semantic_model.created_from_file`, ids and counts only; `docs/specs/SEMANTIC-MODELS.md`, "A new model from a file")
- `POST /api/semantic-models/:id/validate` - Check against the Ossie schema and Knecta's rules: no body checks and stores the stored model's result (`spec_*`); `{ document, format? }` checks that text (0.1.1 or 0.3, with `lossy`) and stores nothing (`semantic_models:write`)
- `GET /api/semantic-models/:id/runs` - List runs for model, each with `sources` and `contextSummary` (see `runs/:runId`)
- `GET /api/semantic-models/:id/context` - Generation context of the model: `{ context (joined text), parts: [{ id, kind: text|file|sql, title, text, addedBy, addedAt, fileName, mime, bytes, pages, pagesWithoutText, chars, words, readStatus: read|partial|unreadable|null, readCode, sections: { total, general, targeted } }], length, createdBy, updatedBy, updatedAt, modelVersion }` (`semantic_models:read`; `sections` are counts of the pieces each text is split into and matched to tables, read by every AI step on the model, whole or in part, see "Generation context rules"; the file fields are null for typed text, and all but `words` for a file read in the browser; an unreadable file is listed with an empty text and is not in `context`; files uploaded and not yet saved are not listed; `limits: { maxPdfMb, maxPages, maxFiles }`; the wizard stores the run's context; list and detail carry only `hasGenerationContext`)
- `GET /api/semantic-models/:id/context/sections/:sectionId` - One section of the context: `{ id, partId, title, fileName, kind, heading, pageFrom, pageTo, text }` (`semantic_models:read`; 404 `CONTEXT_SECTION_NOT_FOUND` when the text was split again or removed)
- `PUT /api/semantic-models/:id/context` - Replace it `{ parts }` (the whole list; `{ id }` without `text` keeps a stored part as it is, or saves a file you uploaded with `staged=true`; `text` without `id` is required, with `kind`) or `{ context }` (one text part); no length limit (20 MB transport limit); `[]` or `""` clears (`semantic_models:write`; `If-Match` model version: 428 absent, 409 `MODEL_VERSION_STALE`, `CONTEXT_FILE_READING`, `CONTEXT_FILE_LIMIT` (counted again under the lock, with the files still read that will join), `SEMANTIC_MODEL_DELETING`; 404 `CONTEXT_FILE_NOT_FOUND`; a change raises the model version; audited `semantic_model.context_updated`, ids, counts and lengths only, never the text)
- `POST /api/semantic-models/:id/context/impact` - What a changed context would touch, before it is saved (#1341): `{ parts }` as the `PUT` takes them → `{ changes: [{ kind: note_added|note_changed|note_removed|file_added|file_removed|file_replaced, partId, title, everything, datasets, metrics }], everything, datasets, metrics, unchanged }` (`semantic_models:write`; in code from the changed sections, old and new; `everything` for a note or a section about no table in particular; spacing (YAML indentation counts), a page break or the same file again touches nothing, nor does a section about a table the model lacks; a file is replaced only with the same file name; the errors of the `PUT` for the parts, also 409 `CONTEXT_FILE_READING`; writes nothing, calls no model, not audited; 30 per user per minute (429))
- `POST /api/semantic-models/:id/context/files?staged=true|false` - Upload a file as context and read it in the background (#1337; `semantic_models:write`; multipart `file`: PDF up to `semanticModel.context.files.maxPdfMb`, or `.md .txt .csv .yaml .yml .json .sql` up to 20 MB, type by content; 202 `{ fileId, jobId, progress }`; 400, 404, 409 `CONTEXT_FILE_LIMIT` (50 files, `details.maxFiles`: saved ones, those still read that will join, and your own unsaved ones; a file that finds the context full once read ends with job code `context_file_limit` and waits as an unsaved one), `SEMANTIC_MODEL_DELETING`, 413 (`details.maxMb`), 422 `UNSUPPORTED_TYPE`; 60 per user per minute (429); Knecta keeps the text, not the file; default: the file joins the context when read (model version +1, `semantic_model.context_file_added`); `staged=true`: only when a `PUT` names it, deleted after 24 hours if not saved; job type `context_file`, last step `split_sections`; `docs/specs/SEMANTIC-MODELS.md`, "Context files")
- `GET /api/semantic-models/:id/context/files/:fileId` - How the reading went: `{ fileId, jobId, staged, kind: file|sql, fileName, mime, bytes, pages, pagesRead, pagesWithoutText, chars, words, readStatus, readCode, progress }` (`semantic_models:read`; codes `NO_TEXT`, `ENCRYPTED`, `TOO_LARGE`, `TOO_MANY_PAGES`, `READ_TOO_SLOW`, `READER_STOPPED`, `UNSUPPORTED_TYPE`, `NOT_TEXT`; 404 `CONTEXT_FILE_NOT_FOUND`, also for another person's unsaved file)
- `DELETE /api/semantic-models/:id/context/files/:fileId` - Remove it (`semantic_models:write`; 204; a running read is cancelled; a file of the context raises the model version, audited `semantic_model.context_file_removed`; 404, 409 `SEMANTIC_MODEL_DELETING`, 503 `BULK_TIMEOUT`)
- `GET|POST /api/semantic-models/drafts` - Your drafts of new models (`{ items, max }`), or create one `{ name?, description?, step?, connectionIds?, selection?, queryHistory?, fromRunId? }` (#1340; `semantic_models:generate`, own drafts only; `fromRunId`, also `semantic_models:read`, copies a failed or cancelled run; a table of `selection` may carry `via: schema|search|documents` and, with `search`, `q` (at most 200; kept in the draft only, never in a run, never logged); 201; 400 `CONNECTION_NOT_CHOSEN`, 404, 409 `DRAFT_LIMIT` (10, `details.oldest`), `RUN_NOT_RETRYABLE`, 422 `SELECTION_TOO_LARGE`, 503 `BULK_TIMEOUT`; deleted 7 days after its last change; connections the person cannot use are left out with their tables and `queryHistory` entries and counted in `unavailableConnections`, and a run from such a draft is 404; not audited; `docs/specs/SEMANTIC-MODELS.md`, "Drafts of the wizard")
- `GET|PATCH|DELETE /api/semantic-models/drafts/:id` - Read, change (last write wins; 400 `CONNECTION_NOT_CHOSEN`, 422 `SELECTION_TOO_LARGE`) or delete (204; 503 `BULK_TIMEOUT`) a draft (404 `DRAFT_NOT_FOUND`, also another person's)
- `GET /api/semantic-models/drafts/:id/tables-in-documents?page=&pageSize=` - Tables of the draft's connections that its context names, those named in most sections first (#1343; `semantic_models:generate` and `connections:read`; own draft only; 25 per page, at most 100: `{ items: [{ connectionId, connectionName, dbType, database, schema, table, type, sections }], total, page, pageSize, totalPages, partial, namesRead, namesCut }`; at most 500 names looked up by exact name, without case; on PostgreSQL the saved database only, when one is saved; a short name or a common word counts only with its schema before it; calls no model, stores nothing; 404 `DRAFT_NOT_FOUND`; a connection the person no longer reaches is left out; 422 `SOURCE_NOT_DISCOVERABLE`; 30 per user per minute; not audited; `docs/API.md`, "Tables named in the documents")
- `GET|PUT /api/semantic-models/drafts/:id/context` - As a model's context, without a version or `If-Match`; parts also carry `progress` (404 `DRAFT_NOT_FOUND`, `CONTEXT_FILE_NOT_FOUND`; 409 `CONTEXT_FILE_LIMIT`; 413; 503 `BULK_TIMEOUT`)
- `POST /api/semantic-models/drafts/:id/context/files`, `GET|DELETE .../files/:fileId` - As the model's file routes; the file joins at once and `staged` is 400
- `POST /api/semantic-models/context/measure` - Size of `{ parts | text, provider?, tables?, columns? }`: characters, estimated tokens (characters ÷ 4), model window and share when known, `mode` (`whole|selected|null`, null when no window is known), `limits: { windowTokens, windowKnown, wholeTokens, callTokens }`, per-run calls (`semantic_models:read`; stores nothing, calls no model)
- `GET /api/semantic-models/:id/evidence/summary` - What runs read from views, SQL files (#1347) and query history (#1349): the last read of each source with status, code and counts, and claims by kind (`semantic_models:read`; 404; never a statement, expression or view name; not audited)
- `GET /api/semantic-models/:id/elements?kind=&status=&check=&origin=&source=names_only&q=&dataset=&sort=review|name&page=&pageSize=` - Review state of datasets, fields, relationships and metrics (`semantic_models:read`; 50 per page, at most 100; rows created lazily for older models; each with `provenance`, `null` or at most 10 entries of where it comes from, ids, view names and counts, `docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md` 5.7, and `review: { rank: high|medium|low, reasons, uses }`, computed when read; `sort=review` puts what needs a review first, then risk, use and key, default `name`; a field or metric `summary` has `numberFormat` when one is stored; `source=names_only`: no provenance beyond `catalog` and `profile`, and neither of origin `user` nor a `declared` relationship)
- `GET /api/semantic-models/:id/elements/summary` - Counts per kind, review status and check status (`semantic_models:read`)
- `PATCH /api/semantic-models/:id/elements/:elementId` - Accept, reject or reopen one element (`semantic_models:write`; `If-Match` model version: 428 absent, 409 `MODEL_VERSION_STALE`; reject removes it from the document into `proposal`, accept restores it; 409 `ELEMENT_REFERENCED` with `details.conflicts`; 409 `METRIC_DOES_NOT_RUN` for accepting or restoring a metric that failed its dry run; 409 `RELATIONSHIP_NOT_PROVEN` for accepting a relationship whose check failed; audited `semantic_model.element_reviewed`)
- `POST /api/semantic-models/:id/elements/bulk` - `{ action: accept|reject|delete_rejected|add_synonyms, kind?, ids?, filter?: { kind[], dataset, reviewStatus[], ... }, includeFailedChecks?, dryRun?, items? }`, all or nothing (`semantic_models:write`; `If-Match`, optional on `dryRun` but 409 when stale; a filtered accept takes `needs_review` rows, never rejected ones, and only those with no failed check unless `includeFailedChecks`; never a metric that failed its dry run or a relationship whose check failed (by `ids`: 409 `METRIC_DOES_NOT_RUN` or `RELATIONSHIP_NOT_PROVEN`, also on `dryRun`); returns `counts` per kind and `excluded`, the same on `dryRun`, which writes nothing; `delete_rejected` never touches the document; `add_synonyms` (SMS.4) takes `items: [{ elementId, synonyms[] }]` (≤ 200 fields, ≤ 10 synonyms), appends them deduped (`synonymKey`, cap 10) in one write, marks the fields edited and keeps their review status; 404 `ELEMENT_NOT_FOUND`, 400 `NOT_A_FIELD`, 409 `ELEMENT_NOT_IN_MODEL`; audited ids and counts only; 503 `BULK_TIMEOUT` when the write takes too long, nothing changed)
- `POST /api/semantic-models/:id/elements` - Add one element from an Ossie 0.1.1 fragment `{ kind, dataset?, fragment, relationships?, datasetSource? }` (`datasetSource` `{ sourceKey }` or `{ connectionId, database }`, dataset only, the latter needing `connections:read`; a connection the model does not have becomes a source in the same write; 400 `UNKNOWN_SOURCE`, 422 `SOURCE_REQUIRED`, `SOURCE_NOT_DISCOVERABLE`) (`dataset` required for a field; 400 `METRIC_SCOPE_NOT_SUPPORTED` with a metric; a dataset takes at most 20 relationships, all or nothing; `semantic_models:write`; `If-Match` required; rows are `user`, `needs_review`, `not_checked`, also over a rejected key; 404 `DATASET_NOT_FOUND`; 409 `ELEMENT_EXISTS` (name, or table already used); 422 `MODEL_INVALID`/`OSSIE_SCHEMA_INVALID` with `details.problems` pointing into the fragment and `documentProblems`; 422 `MODEL_INVALID` for a source that is neither a name nor a query; runs nothing on the warehouse; a query dataset needs the read-only rules and a `primary_key` (no connection; 422 `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `PRIMARY_KEY_REQUIRED`; 403 `QUERY_DATASETS_DISABLED`; same query on the same source(s) is `ELEMENT_EXISTS`); audited `semantic_model.element_created`, with `sourcesAdded` when a source was added; for a query dataset `datasetSource` is `{ sourceKey }` of a source the model has (its `source_keys`), a connection or another stated source is 422 `QUERY_DATASET_SOURCE_NOT_ALLOWED`)
- `PUT /api/semantic-models/:id/elements/:elementId` - Replace one element, rename included `{ fragment, dryRun? }` → `{ modelVersion, element, dependents }` (`semantic_models:write`; `If-Match` required; row, id and review status stay; references are rewritten, a doubtful metric formula is listed with `needsEdit`, a changed join or formula goes back to `not_checked`; concept mappings and verified queries are not changed; 409 `ELEMENT_EXISTS`, `ELEMENT_NOT_IN_MODEL`; 422 `FIELDS_REMOVED`; runs nothing on the warehouse, except that a query dataset (create rules) with a changed query is run with zero rows first, dry run included: 409 `QUERY_DROPS_FIELDS`, 422 `QUERY_FAILS`, 503 `CONNECTION_UNAVAILABLE`, counted toward the 20 query tests per minute (429); a changed query or primary key sets its check to `not_checked`; audited `semantic_model.element_replaced`)
- `POST /api/semantic-models/:id/elements/check` - Check a fragment without storing it `{ kind, dataset?, fragment, elementId?, datasetFragment?, datasetSource?, run? }` (`datasetSource` as above, only for a new dataset or a relationship's `datasetFragment`, else 400; without it a `source_key` the model lacks or an untellable source is 422 `SOURCE_REQUIRED`) → `{ valid, problems, documentProblems, warnings, check }`: live catalog, relationship proof or metric dry run, read-only, on the connection of the dataset; a metric over several sources is `not_checked` `cross_source_metric`; an invalid fragment is 200 `valid: false` and runs nothing; a plain aggregate is only a warning; after a metric's dry run, rows are counted: `failed` `fan_out` (the join repeats rows of the measured dataset) and `inconclusive` `filter_value_unknown`, `fan_out_not_checked` or `filter_values_not_checked` (#1345) (`semantic_models:write`; 30 per user per minute; a query dataset is checked against its query: tables, zero-row run, field columns and types, key not null and unique; a refused query is 200 `valid: false`; proofs and metric dry runs read a query dataset through its query, `inconclusive` `QUERY_NOT_READ_ONLY` with nothing sent when it no longer passes the rules; for a query dataset `datasetSource` is `{ sourceKey }` or `{ connectionId, database }`, the one source its query reads; audited `semantic_model.candidate_checked`)
- `GET /api/semantic-models/:id/elements/:elementId` - One element with its fragment, `provenance`, `review` and any regenerated version waiting (`regeneratedProposal`) (`semantic_models:read`)
- `GET /api/semantic-models/:id/elements/:elementId/columns` - Column names and types behind a dataset: of its table, or of its query's result (zero-row run, cached per model version) (`semantic_models:write`; 400 `NOT_A_DATASET`, 409 `ELEMENT_NOT_IN_MODEL`, 429, 503 `CATALOG_UNAVAILABLE`; not audited)
- `POST /api/semantic-models/:id/elements/:elementId/proposal` - Apply or dismiss the regenerated version of an accepted or edited element (`{ action: apply|dismiss }`; `semantic_models:write`; `If-Match` required; 409 `NO_PROPOSAL`; applying a regenerated relationship: 409 `RELATIONSHIP_NOT_PROVEN` when the join is the same and its check failed, and a different join resets the check to `not_checked`)
- `POST /api/semantic-models/:id/runs` - Regenerate part of a model: `{ scope: datasets|context_change|failed_tables|new_tables, datasets?, tables?, instructions?, includeMetrics?, contextMode?: model|override, context?, saveContext? }` (a table is `schema.table` in the first source, `{ sourceKey, schema, table }` or `{ connectionId, database, schema, table }`, the last needing `connections:read`; a new source is stored at merge; 400 `UNKNOWN_SOURCE`, 422 `SOURCE_NOT_DISCOVERABLE`, `SELECTION_TOO_LARGE`) (`semantic_models:generate`; `context_change` (#1341) is `datasets` for the datasets a changed context is about: `includeMetrics` is then true by default, and run and history name it; reads the saved generation context unless `override`, `saveContext` also saves the override; run bound to the model, started at once, 201 with `progress`; accepted or edited elements are kept and the new version offered as a proposal; 409 `RUN_IN_PROGRESS`, `LLM_NOT_CONFIGURED`, `MODEL_VERSION_STALE` with `If-Match`; `datasets` and `failed_tables` take a query dataset, named `(query).<dataset>`, fields described from a profile of the query, `source`, `source_keys` and `primary_key` kept)
- `POST /api/semantic-models/:id/dataset-queries/test` - Run a dataset query read-only `{ sql, sourceKeys?, datasetSource? }` → `{ status: passed|failed|blocked|inconclusive, checks, problems, columns, reads, rows, rowCount, truncated, readOnlyLogin, readOnlySession, … }` (`semantic_models:write`; stores nothing; rules first, a blocked query opens no connection; rows only when passed; sensitive columns (deny patterns, by derivation) hidden; `unknown_table` reasons include `system_catalog`, `not_read_for_certain`; with several sources also `input_type_not_supported`, `permission_denied` (inconclusive); 403 `QUERY_DATASETS_DISABLED`, 422 `QUERY_TOO_LONG` and source codes; 20 per user per minute; audited `semantic_model.dataset_query_tested`, never the query or a value; `docs/specs/SEMANTIC-MODELS.md`, "Testing a dataset query") With two or more `sourceKeys` (#676) the query is DuckDB SQL over `<source>.<schema>.<table>`, each table read on its own connection up to `dataAgent.research.intermediateRowCap`; adds `inputs`, `joinMs`, `inputRowCap`; over the cap `input_too_large`, never a partial result `datasetSource` (#1322; also draft, `from-query` and `elements/check`; never with `sourceKeys`, 400) names the one source, `{ sourceKey }` or `{ connectionId, database }`, the latter needing `connections:read` and possibly a connection the model lacks (404, 422 `SOURCE_NOT_DISCOVERABLE`); only `from-query` stores it, with the dataset
- `POST /api/semantic-models/:id/dataset-queries/draft` - AI draft of a dataset query `{ request, currentSql?, sourceKeys?, datasetSource?, history? }` → `{ sql|null, explanation, reads, changed, problems, traceId }` (`semantic_models:write`; catalog names only in the prompt; checked in code with one retry; `write_requested`; runs no query, stores only the LLM trace; phase `queryDraft`; 403 `QUERY_DATASETS_DISABLED`, `QUERY_DRAFT_DISABLED`, 409 `LLM_NOT_CONFIGURED`, `MODEL_SOURCE_MISSING`, 422 `QUERY_TOO_LONG`, source and context codes, 502 `DRAFT_FAILED`, `DRAFT_INVALID_RESPONSE`, 503 `CATALOG_UNAVAILABLE`; 20 per user per minute; audited `semantic_model.dataset_query_drafted`, never the request or a query; `docs/specs/SEMANTIC-MODELS.md`, "Drafting a dataset query with AI") Several `sourceKeys` ask for DuckDB SQL over their catalogs; create, replace, check and columns take them too
- `GET /api/semantic-models/:id/drift` - Schema drift against the live catalog: new tables, new and removed columns, changed types, failed tables (`semantic_models:read`; 20 per user per minute (429); read-only, no model call; each source on its own connection; with several, entries have `sourceKey` (and `database`) and `sources[]` says `checked|partial|unavailable`, never "no drift" for an unread source; `source_unknown` for a dataset in no known source; a query dataset is compared with its query's result, entries with `sourceKind: "query"`; one that cannot be read is in `inconclusiveTables` with a reason; on PostgreSQL a table or column the login may not read is there with `permission_denied` (`column` names a hidden column), never removed)
- `POST /api/semantic-models/:id/elements/:elementId/recheck` - Check one relationship (proof) or metric (checks, dry run and the row counts of #1345: `fan_out`, `filter_value_unknown`, `fan_out_not_checked`, `filter_values_not_checked`; stores the portable formula that passed) again, read-only (`semantic_models:write`; `If-Match`; never the review decision; 503 `BULK_TIMEOUT`; 400 `NOT_A_RELATIONSHIP` for datasets and fields; a query dataset is read through its query; `inconclusive` `QUERY_NOT_READ_ONLY` with nothing sent when it no longer passes the rules; a query dataset over several sources is read in DuckDB (`inconclusive` `input_too_large` over the row cap), and `QUERY_DATASET_NOT_SUPPORTED_YET` is only for a metric that mixes such a dataset with a table of a connection; audited `semantic_model.relationship_rechecked` or `metric_rechecked`, no formulas or values)
- `POST /api/semantic-models/:id/elements/:elementId/remap` - Point a field at another column of its table: `{ toColumn, dryRun? }` → `{ modelVersion, field, from, to, typeFrom, typeTo, typeChange, dependents }` (`semantic_models:write`; `If-Match`, optional on `dryRun` but 409 when stale; reads the live columns first; metric formulas are rewritten in the same write, or listed with `needsEdit: true` when unsure; dependent relationships and metrics go back to `not_checked`; computed fields and verified queries are listed, never changed; rejected elements and waiting regenerated versions keep the old column; 400 `NOT_A_FIELD`, `COMPUTED_FIELD`, `COLUMN_UNCHANGED`; 409 `ELEMENT_NOT_IN_MODEL`, `COLUMN_NOT_FOUND`, `COLUMN_IN_USE`; 422 `TYPE_INCOMPATIBLE`; 503 `CATALOG_UNAVAILABLE`, nothing written; for a query dataset `toColumn` is a column of the query result; audited `semantic_model.field_remapped`, ids and names only)
- `GET /api/semantic-models/:id/tables/available?sourceKey=&connectionId=&database=&schema=&q=&page=&pageSize=` - Tables and views of one schema that are not in the model, of one source (`sourceKey`, or `connectionId` + `database` with `connections:read`; default the first source; 400 `UNKNOWN_SOURCE`, 403, 404, 422 `SOURCE_NOT_DISCOVERABLE`), and the database's schemas: `{ schemas: [{ name, inModel }], schema, items, total, page, pageSize, totalPages }` (`semantic_models:write`; catalog only; `schema` defaults to the first the model uses; 50 per page, at most 100; 404 `SCHEMA_NOT_FOUND`, 409 `MODEL_EMPTY`, 503 `CATALOG_UNAVAILABLE`; 60 per user per minute; not audited) The response also has `database` and `databaseFixed`
- `POST /api/semantic-models/:id/elements/from-table` - Dataset fragment of one table from the catalog `{ table: "schema.table", sourceKey? | connectionId? + database? }` (source as in `tables/available`; with several sources the fragment names its `source_key`) → `{ fragment, warnings, relationships: [{ fragment, source: "foreign_key" }] }` (`semantic_models:write`; writes nothing, calls no model, reads no row; relationships are the declared foreign keys, both directions, to datasets of the model, possibly more than the 20 `POST elements` takes; 404 `TABLE_NOT_FOUND`, 409 `TABLE_IN_MODEL`, `MODEL_EMPTY`, 503 `CATALOG_UNAVAILABLE`; 60 per user per minute; not audited)
- `POST /api/semantic-models/:id/elements/from-query` - Add a dataset whose source is a query `{ sql, name, sourceKeys?, datasetSource?, primaryKey }` → `{ modelVersion, element, fields, relationships: [], fragment, warnings, check }` (`semantic_models:write`; `If-Match`; tested on the server, then checked and stored with the outcome, a failed key check does not stop it; origin `user`; 422 `PRIMARY_KEY_REQUIRED` and query codes, 409 `ELEMENT_EXISTS` (the name, or the same query on the same source(s)), 503 `CONNECTION_UNAVAILABLE`; shares the test's 20 per user per minute; audited `semantic_model.dataset_query_tested` and `element_created`, never the query; `docs/specs/SEMANTIC-MODELS.md`, "Creating and checking a dataset from a query")
- `GET /api/semantic-models/:id/domains` - Business domains and the domain of each dataset (`semantic_models:read`; display-only Knecta extension data: never in the model hash, an element's content, the ontology graph or a prompt)
- `PUT /api/semantic-models/:id/domains` - Replace the domains and assignments in one validated write: `{ domains: [{ name, description?, status?, previousName? }], assignments: [{ dataset, domain|null }] }` (`semantic_models:write`; `If-Match` required; 422 `DOMAINS_INVALID`; 503 `BULK_TIMEOUT`; audited `semantic_model.domains_changed`)
- `GET /api/semantic-models/:id/history?userId=&type=edit|review|import|generation|check|restore|pinned&from=&to=&q=&page=&pageSize=` - Recorded versions, newest first, with who, counts per kind, first element names, pin and `marks`, `contextChange` (notes and files added, changed or replaced, and removed, as counts; absent when none) and `regenerationScope` of a version a run made (`semantic_models:read`; 25 per page, at most 100; also `currentVersion`, `historyStartsAt`, `retentionDays`; `q` is part of an element's name, never logged: request URLs carry `q=[redacted]`; `actor` is `{ id, displayName }`, never an email; the first read of a model without history stores its first version; 120 per user per minute; reading history is not audited; `docs/specs/CHANGE-HISTORY.md`, "API")
- `GET /api/semantic-models/:id/history/authors` - The people who made a version (`semantic_models:read`)
- `GET /api/semantic-models/:id/history/:version` - One version with its elements before and after, paged (50, at most 200), and what uses each today (`usedBy`, null when not known) (`semantic_models:read`; 404 `HISTORY_VERSION_NOT_FOUND`, 409 `HISTORY_UNREADABLE`; 120 per user per minute)
- `GET /api/semantic-models/:id/history/compare?from=&to=` - What differs between two versions, paged the same, with `contextChange` (`semantic_models:read`; the same codes; 60 per user per minute)
- `PUT|DELETE /api/semantic-models/:id/history/:version/pin` - Name a version `{ name }` (1-120 characters) so that it is never deleted by age, or take the name away (204) (`semantic_models:write`; `PUT` replaces an earlier name and stores a full copy; 404 `HISTORY_VERSION_NOT_FOUND`, 409 `HISTORY_UNREADABLE`, `SEMANTIC_MODEL_DELETING`, 422 `PIN_NAME_INVALID`; audited `semantic_model.version_pinned`, `semantic_model.version_unpinned`, ids and version, never the name)
- `GET /api/change-history/stats` - How much change history is stored, of all models and ontologies: `{ versions, semanticModels, ontologies, bytes, pinnedVersions }` (`system_settings:read`; not audited)
- `GET /api/semantic-models/:id/history/elements/:lineageId` and `GET /api/semantic-models/:id/elements/:elementId/history` - One element through time (`semantic_models:read`; 404 `HISTORY_ELEMENT_NOT_FOUND`; 120 per user per minute)
- `POST /api/semantic-models/:id/history/:version/elements/:lineageId/restore` - Bring one element back as it was after a version `{ dryRun?, reason? }` (reason at most 500) → `{ version, element, impact }`; a dry run writes nothing and answers `{ canRestore, refusals, fromVersion, nextVersion, changes, changesTotal, impact }` (`changes` at most 200, the element first; the same shape as a business layer, schemas in `change-history/history.responses.ts`; `semantic_models:write`; `If-Match` as an import; also the model's own properties, the domains and the whole context; checked on the data source first, read-only, and stored with the outcome in one new version: a failed relationship or metric comes back as `needs_review`; a dataset keeps the fields it has now, a removed one comes back with those it had; verified queries and concepts are listed, never changed; 409 `RESTORE_PARENT_MISSING`, `RESTORE_REFERENCE_MISSING`, `RESTORE_COLUMN_MISSING`, `RESTORE_NAME_TAKEN`, `RESTORE_ELEMENT_ABSENT`, `RESTORE_NOTHING_TO_CHANGE`, `HISTORY_UNREADABLE`; 422 `RESTORE_SOURCE_MISSING`, `RESTORE_INVALID` and query codes; 30 per user per minute, dry runs included; audited `semantic_model.restored`, ids, kind, versions and check status only)
- `POST /api/semantic-models/:id/history/:version/restore` - Make the whole model what it was after a version `{ dryRun?, reason? }` → `{ version, counts, impact }`; a dry run writes nothing and answers `{ canRestore, refusals, fromVersion, nextVersion, undone, undoneTotal, counts, impact }` (`semantic_models:write`; `If-Match` as above; document, domains and element rows, rejected ones too; the context, name, description and sources of now stay; one new version; no statement on the data source: check results come back as recorded; verified queries, concepts and ontologies are listed, never changed; 409 `RESTORE_NOTHING_TO_CHANGE`, `RUN_IN_PROGRESS`, `HISTORY_UNREADABLE`; 422 `RESTORE_SOURCE_MISSING`, `RESTORE_INVALID` and query codes; 503 `BULK_TIMEOUT`, nothing changed; 10 per user per minute, dry runs included; audited `semantic_model.restored`, ids, versions and counts only; `impact` lists only ontologies the caller reaches and counts the rest in `impact.hidden`)
- `POST /api/semantic-models/:id/domains/suggest` - Suggest domains with the `domains` model, writes nothing (`semantic_models:generate`; 10 per user per minute; 409 `LLM_NOT_CONFIGURED`; audited `semantic_model.domains_suggested`)
- `POST /api/semantic-models/:id/elements/:elementId/suggestions` - AI synonym or description suggestions for one dataset, field or metric, or a relationship's description: `{ target: synonyms|description, mode?: grounded|creative, context?, count? }` → `{ suggestions: [{ text, kind, reason, conflict? }], contextUsed, traceId }` (`semantic_models:write`; up to 8 synonyms or 3 descriptions; creative adds to grounded; code dedupes and flags a synonym another field already uses; `context` overrides the saved one for this request only; never writes the model, never queries the warehouse; phase `suggest`; 400 `SUGGESTIONS_NOT_SUPPORTED` for synonyms of a relationship; 30 per user per minute; audited `semantic_model.suggestions_requested`, ids and counts only)
- `POST /api/semantic-models/:id/elements/draft` - AI draft of a dataset's texts, a relationship or a metric `{ kind, fragment?, elementId?, request?, from?, to?, dataset?, datasetFragment?, exclude?, mode?, context? }` → `{ drafts, dropped, contextUsed, traceId }` (`semantic_models:write`; writes nothing, no warehouse statement, the client then calls `elements/check`; phases `describe|relationships|metrics`; at most 400 fields or 5 relationship candidates; 400 `ELEMENT_KIND_MISMATCH`, 404 `DATASET_NOT_FOUND`, 409 `ELEMENT_NOT_IN_MODEL`, `MODEL_EMPTY`, `LLM_NOT_CONFIGURED`, 502 `DRAFT_FAILED`, `DRAFT_INVALID_RESPONSE`; 20 per user per minute; audited `semantic_model.draft_requested`, ids and counts only)
- `POST /api/semantic-models/:id/suggestions/synonyms` - Synonym suggestions for many fields, in a background job (#827): `{ elementIds?, datasets?, mode?, context?, countPerField? }` → 202 `{ jobId, progress }` (`semantic_models:write`; default every in-model, non-rejected field with no synonym, at most 200; batches per dataset of min(40, `semanticModel.describe.columnsPerCall`), two at a time, each within `semanticModel.llm.callTimeoutSeconds`; a failed batch goes to `skipped` (`llm_error`, `llm_timeout`, `invalid_response`), the job fails only when all do (`suggestions_failed`, `llm_timeout`); one running job per user and model: 409 `SUGGESTIONS_RUNNING`; never writes the model; 5 per user per minute; one audit `semantic_model.suggestions_requested` with `bulk: true`, counts only, when the job ends; save with `elements/bulk` `add_synonyms`)
- `GET /api/semantic-models/:id/suggestions/synonyms/:jobId` and `.../latest` - `{ jobId, mode, progress, result }` (`semantic_models:read`; by id the starter, or `semantic_models:write` with level `edit`, `latest` the caller's own; `result` `{ items, skipped, contextUsed, traceIds, truncated, batches, fieldCount }` once ended, with the answered batches also after a failure, cancel or restart (`interrupted`, not resumed); deleted 24 hours after the job ended; 404 `SUGGESTIONS_NOT_FOUND`)
- `POST /api/semantic-models/:id/suggestions/synonyms/:jobId/cancel` - 202, answered batches kept (`semantic_models:read`; the starter, or `semantic_models:write` with level `edit`, else 404; 409 `SUGGESTIONS_NOT_RUNNING`)
- `POST /api/semantic-models/runs` - Create and start an agent run (201 with `progress`; it works in the background and needs no stream; 409 `RUN_IN_PROGRESS` with `details.runId` while you have a live run of the same name, `LLM_NOT_CONFIGURED` without an AI provider) `{ name, description?, selection: [{ connectionId, database, schema, table }], contextParts? | context? | instructions?, dataImportId? }`, or `{ draftId }` alone (400 `DRAFT_INCOMPLETE`, 404 `DRAFT_NOT_FOUND`, 409 `CONTEXT_FILE_READING`, `DRAFT_CHANGED`; the draft is deleted with the start); at most one of the three context fields, with no length limit; the old `{ connectionId, databaseName, selectedSchemas, selectedTables }` body is deprecated and converted (`semantic_models:generate` and `connections:read`; 409 `SEMANTIC_MODEL_NAME_TAKEN` when a model has the name, trimmed and without case, checked here only, no database constraint; at most 2,000 tables and 20 connections: 422 `SELECTION_TOO_LARGE`; each connection discovery-capable and tested, a data import one need not be: 422 `SOURCE_NOT_DISCOVERABLE`; several sources make one model, each table read on its own connection; 422 `CONTEXT_EXCEEDS_MODEL_WINDOW` with `details: { generalTokens, budgetTokens, window }` before a run row exists when the notes and general sections do not fit a call of a known window (with `draftId` nothing is written; files do not cause it while the other tables of the schemas cannot be listed); so also a regeneration)
- `GET /api/semantic-models/runs/:runId` - Get run status (`use` on the run's model; a run without a model: its starter and administrators; traces, cancel, stream and delete need `edit`), with `contextParts` (`[{ id, kind, title, text, fileName, readStatus, readCode, … }]` or null; lists and the creation answer leave it out), `progress` (the job progress view with `steps` and `percent`, plus `errorDetails`, `failedTables`, `tokensUsed`; `currentStep`, `currentStepLabel`, `profiledTables`, `completedTables`, `totalTables`, `percentComplete` are deprecated for one release), `sources: [{ key, connectionId, connectionName, dbType, databaseName }]` (`key` null without a model, name and type null for a deleted connection, or one the run's model does not have and the caller may not use) and `contextSummary: { parts, files, characters }` (counts, never the text; `parts` and `files` null when only one text was recorded); both also in `GET /api/semantic-models/runs`; in every run answer and the stream's last event a regeneration's `report.regeneration.outOfDateOntologies` names only ontologies the caller reaches, `outOfDateOntologiesHidden` counts the others. The run has the step `read_context` ("Read your context", first; counts of sources read; `skipped` `nothing_to_do` without a context) and, with a context, `report.context`: `{ mode, estimatedTokens, windowTokens, notes: { parts }, files: { total, read, notRead: [{ partId, code }] }, sections: { total, general, targeted } | null, steps: [{ step, calls, sent, heldBack }], notInRun: { sections, partIds, namesCode } }` (ids, codes and counts only)
- `POST /api/semantic-models/runs/:runId/cancel` - Cancel run (202; 409 `RUN_ENDED` once it has ended)
- `POST /api/semantic-models/runs/:runId/stream` - SSE view of a run (`semantic_models:generate`; starts nothing; any number of readers; an ended run sends its final event and closes)
- `GET /api/semantic-models/runs/:runId/traces` - LLM traces of a generation run, one per call in call order (`semantic_models:read`, level `edit`; prompts can hold warehouse samples: sensitive, never logged)

**Sources of a model** (`docs/specs/SEMANTIC-MODELS.md`, "Sources of a model"): new code reads them through `SemanticModelSourcesService`, never the deprecated `connectionId` and `databaseName` of a model or run (`apps/api/test/architecture/semantic-model-sources.spec.ts`).

### Ontologies
Every route under `/api/ontologies`, in this section and the others, also needs a level on the ontology: reads `use`, writes `edit`, deletion and sharing `owner` (`data_agent:diagnostics` routes `use`, `answers/:messageId` `edit`); no access is 404 as an unknown id, too low is 403 `ACCESS_LEVEL_REQUIRED`; the list is filtered. Creating on or connecting a semantic model needs `use` on it (404). A model the reader may not use is `semanticModel: { hidden: true }`, without `semanticModelId` (`docs/specs/ACCESS-CONTROL.md`, "Ontologies").
- `GET /api/ontologies` - List ontologies (paginated; `?dataAgentEnabled=true|false`; each with `sourceModelVersion`, the semantic model version its graph was built from, or null, `build`, the progress of its latest build, or null, and `deletion`, set only in status `deleting`)
- `GET /api/ontologies/:id` - Get ontology by ID (with `sourceModelVersion`, `build` and `deletion`; 404 once deleted)
- `PATCH /api/ontologies/:id` - Switch "Available in the Data Agent" (`{ dataAgentEnabled }`, `ontologies:write`; audited `ontology.data_agent_availability_changed`). Off: new chats, messages and the stream answer 409 `ONTOLOGY_NOT_AVAILABLE`, MCP treats it as unknown; existing chats stay readable and share links work. Only `apps/api/src/benchmarks/` may pass `allowDisabled` (`apps/api/test/architecture/ontology-availability.spec.ts`)
- `POST /api/ontologies` - Create ontology from a semantic model, or without `semanticModelId`: `ready` at once with business concepts only, no build, no seed, answered by the Data Agent from its definitions; its data routes (rebuild, retry, `values/refresh`, verified query writes, check-ups, seed, mappings, answer reviews) are 409 `ONTOLOGY_NO_SEMANTIC_MODEL` through `assertHasSemanticModel` or `noSemanticModel` (`ontologies/no-semantic-model.ts`; `docs/specs/ONTOLOGY.md`, "Ontology without a semantic model") (with one: 201 in `creating`, built in the background: five recorded steps in `build`; poll `GET` until `ready` or `failed`; `ready` with `build.status` `partial` when a later step failed; no `businessSeed` in the response; a build whose process died or shut down is ended by any API process, at start-up or every 30 s, and can be retried)
- `DELETE /api/ontologies/:id` - Delete in the background (202, status `deleting`; graphs, concepts, every user's chats, verified queries; the semantic model stays; cannot be stopped or undone; 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`; `ontologies:delete`). Every other write of a `deleting` ontology is 409 `ONTOLOGY_DELETING`
- `POST /api/ontologies/:id/deletion/continue` - Go on with a stopped deletion (`ontologies:delete`; 202; 404 without one, 409 `DELETION_RUNNING`)
- `GET /api/ontologies/:id/deletion/preview` - Counts of what a deletion would remove, `graph` null when Neo4j does not answer, `blockedBy` (`ontologies:delete`; not audited)
- `GET /api/ontologies/:id/graph` - Get graph data for visualization (dataset nodes `sourceKey`, `RELATES_TO` `crossSource`, and `heldBack: true` on a relationship no answer joins on until a person accepts it (#1345); absent when a source is unknown or until a rebuild; a query dataset's node has `sourceKind: "query"`, `sourceTables` and an empty `source`, never its query)
- `GET /api/ontologies/:id/graph/overview` - Datasets with field counts and `sourceKey`, relationships (`crossSource`) and metrics of the data graph, no fields, YAML or descriptions; at most 5,000 datasets, 20,000 relationships and 5,000 metrics, `truncated` and `totals` (`ontologies:read`)
- `GET /api/ontologies/:id/graph/datasets/:name` - One dataset with its fields, relationships in both directions, the datasets at the other end (`related`, without `yaml`) and metrics; at most 2,000 fields, 500 relationships and 500 metrics, `truncated` (`ontologies:read`; 404 `DATASET_NOT_FOUND`)
- `GET /api/ontologies/:id/graph/search?q=&limit=` - Datasets, then metrics, then fields whose name or label contains `q`; `q` 1-200, `limit` 20 by default, at most 50, `truncated` (`ontologies:read`; `q` is never logged: request URLs carry `q=[redacted]`)
- `GET /api/ontologies/:id/data-link` - Where its data lives: `{ semanticModel (null, `{ hidden: true }` or `{ id, name, version, canEdit }`), graph: current|out_of_date|unknown (by the model hash, never a version), sources: [{ key, connectionName, dbType, databaseName }], tables: [{ name, kind: table|query, sourceKey, fieldCount, inGraph }] (of the stored model, at most 5,000), notInGraph, truncated }`; a hidden model: no sources, the tables of the graph only, `sourceKey` null, `notInGraph` 0 (`ontologies:read`; no description, expression or query text; not audited)
- `GET /api/ontologies/:id/rdf` - Export as RDF Turtle
- `POST /api/ontologies/:id/rebuild` - Rebuild the graph from its semantic model in the background (`ontologies:write`; 202 in `creating` with `build`: poll `GET`; keeps chats and preferences; re-validates verified queries and disables failures; never deletes or changes a business concept, seeds them only when the ontology has no business model; `build.report` has the ids of disabled queries and of those not checked because their connection cannot be told, the names of concepts whose mapped dataset disappeared, and `concepts.descriptionsBehind`, the number of seeded drafts whose description differs from the model's; `build.report.relationships.heldBack` counts the relationships held back from answers because their check was inconclusive, also in a first build's report (#1345); 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_NO_SEMANTIC_MODEL`)
- `POST /api/ontologies/:id/build/retry` - Continue the last build from its first failed step in the background (`ontologies:write`; 202; a `failed` ontology is rebuilt from step 1 and is `creating`, a `ready` one runs only what is not done and stays `ready`; 409 `ONTOLOGY_BUILDING`, `NOTHING_TO_RETRY`, `ONTOLOGY_NO_SEMANTIC_MODEL`; audited `ontology.build_retried`, step and outcome only)
- `PUT /api/ontologies/:id/semantic-model` - Connect a semantic model `{ semanticModelId }` to an ontology without one, and build its graph in the background (`ontologies:write` and `semantic_models:read`; 202 as a rebuild; only once, never changed or taken away; changes no concept, seeds only an ontology without any; `dataAgentEnabled` stays; one history version `data_connected` with the model's id and name, which raises the layer version; a failed build keeps the model: `build/retry`; 400 a model that is not `ready` or empty; 409 `ONTOLOGY_HAS_SEMANTIC_MODEL`, `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `SEMANTIC_MODEL_DELETING`, or `CONFLICT` `concurrent_write`: nothing stored, try again; audited `ontology.semantic_model_connected`, ids only)
- `GET /api/ontologies/:id/values` - Value index status: `refresh` (the stored progress and outcome of the last refresh, or null; errorCode `interrupted|model_source_missing|internal`), per-field outcome, `hasRange` and `rangeRefreshedAt` of a time field, never values or dates (`ontologies:read`)
- `POST /api/ontologies/:id/values/refresh` - Rebuild the value index in the background (`ontologies:write`; 202; 409 `VALUE_INDEX_REFRESHING`, `ONTOLOGY_NO_SEMANTIC_MODEL`)
- `GET /api/ontologies/:id/verified-queries` - List verified queries (`ontologies:read`)
- `POST /api/ontologies/:id/verified-queries` - Create a verified query (`ontologies:write`; read-only check plus dry run on the connection of its tables; `sourceKey?` says which when the SQL does not, stored only when needed; 422 `VERIFIED_QUERY_CROSS_SOURCE`, `_SOURCE_AMBIGUOUS`, `_SOURCE_INVALID`, `details.sourceKeys`; so also `PATCH` and `validate`; 409 `ONTOLOGY_NO_SEMANTIC_MODEL`, as `PATCH` and `validate`; 409 `ANSWER_ALREADY_VERIFIED` with `details.verifiedQueryId` when the answer of `sourceMessageId` already has an active one, a disabled one does not count; so also a `PATCH` that enables one)
- `PATCH /api/ontologies/:id/verified-queries/:queryId` - Update a verified query (`ontologies:write`)
- `DELETE /api/ontologies/:id/verified-queries/:queryId` - Delete a verified query (`ontologies:write`)
- `POST /api/ontologies/:id/verified-queries/:queryId/validate` - Dry-run again (`ontologies:write`; body `{ sourceKey? }`; a query across connections or with a stale stored key is disabled, then 422)
- `GET /api/ontologies/:id/answer-feedback` - Review queue of answer feedback: question, final SQL, evidence summary, rating, reason, comment (`ontologies:write`; paged, `reviewStatus`, `rating`; benchmark chats excluded)
- `PATCH /api/ontologies/:id/answer-feedback/:feedbackId` - Set the review status `none|open|resolved|dismissed` (`ontologies:write`; audited `data_agent.feedback_reviewed`). Nothing creates a verified query from feedback: the reviewer saves one through the verified-query endpoint
- `GET|PUT|DELETE /api/ontologies/:id/answer-reviews/:messageId` - One review per answer: root cause, expected result, corrected SQL (dry run only; across connections `SQL_CROSS_SOURCE`), note, `keepTraces` (`ontologies:write`; only answers with feedback or a review; audited ids, codes and counts; a review never creates a verified query, and no MCP tool, agent node or job writes one)
- `GET /api/ontologies/:id/business` - Business model record: name, layer version, counts incl. `domains` (`ontologies:read`; empty model before the first write)
- `POST /api/ontologies/:id/business/concepts` - Create a concept from an Ossie concept (`ontologies:write`; the whole model is validated, 422 with `problems`)
- `GET /api/ontologies/:id/business/concepts/:name` - One concept: document, attributes, links, rules, hierarchy, references, version (ETag) (`ontologies:read`)
- `PUT /api/ontologies/:id/business/concepts/:name` - Replace or rename a concept (`ontologies:write`; `If-Match` version required, 409 when stale; rename rewrites references)
- `DELETE /api/ontologies/:id/business/concepts/:name` - Delete a concept (`ontologies:write`; 409 while referenced)
- `POST /api/ontologies/:id/business/concepts/compose` and `GET|PUT /api/ontologies/:id/business/concepts/:name/compose` - One concept as a form `{ displayName, domain?, description?, synonyms, attributes: [{ name?, displayName, valueKind, description?, identifier? }], relationships: [{ name?, verb, concept, createIfMissing?, description? }] }`, saved with its attributes and relationships as one version (`ontologies:write`, `GET` `ontologies:read`; `If-Match` is the layer version: 428 absent, 409 stale; 422 `details.problems` with a `path` into the body; an entry with `name` is the stored one, one left out is removed; `notShown` names what the form does not show and an edit keeps; answers `layerVersion` and `createdConcepts`; a `PUT` that changes nothing writes nothing; audited `ontology.concept_created`, `ontology.concept_updated`, names and counts only; `docs/API.md`, "A concept as a form")
- `GET /api/ontologies/:id/business/concepts/:name/mapping` - The concept mapping in the Ossie shape (`ontologies:read`)
- `PUT /api/ontologies/:id/business/concepts/:name/mapping` - Replace or remove the concept mapping (`ontologies:write`; a mapping on an ontology without a semantic model is 409 `ONTOLOGY_NO_SEMANTIC_MODEL`)
- `POST /api/ontologies/:id/business/validate` - Validate a concept, a mapping or a whole document without saving (`ontologies:write`; an ontology document needs `version: 0.3.0.dev0`)
- `GET /api/ontologies/:id/business/export?part=ontology|mapping&format=yaml|json` - Export the Ossie document as an attachment (`ontologies:read`; the mapping's references carry relative `iri`s to the ontology and 0.3 model exports)
- `GET /api/ontologies/:id/business/concepts/:name/export?format=yaml|json` - Export one concept (`ontologies:read`)
- `GET /api/ontologies/excel/template` - A blank Excel workbook of an ontology (sheets Domains, Concepts, Attributes, Relationships), attachment `knecta-ontology-template.xlsx` (`ontologies:read`; no job)
- `GET /api/ontologies/business/template?format=yaml|json` - A starter ontology file with the examples of the Excel template, attachment `knecta-ontology-starter.yaml|json` (`ontologies:read`; default `yaml`, else 400; an Ossie 0.3 document to edit and import; no job, not audited)
- `POST /api/ontologies/:id/business/excel/export` - Write the domains and business concepts as an Excel workbook in the background (#1264; `ontologies:read`; 202 `{ jobId, progress }`; 404, 409 `BUSINESS_MODEL_EMPTY`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`; 10 per user per minute (429); changes nothing; audited `ontology.business_exported` with `format: 'xlsx'` and counts when it completes; `docs/specs/EXCEL-WORKBOOKS.md`)
- `POST /api/ontologies/:id/business/excel/check` - Check an edited workbook in the background (#1265; `ontologies:write`; multipart `file` (.xlsx, 10 MB), `mode` merge (default, removes nothing)|replace; 202; 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`, 413; 10 per user per minute (429); changes nothing; the job's `report` has the shape of a semantic model's, never in logs or audit)
- `POST /api/ontologies/:id/business/excel/import` - Apply a completed check `{ checkJobId, acceptOutdated?, dataLinks? }` (#1265; `ontologies:write`; 202; 404 `EXCEL_JOB_NOT_FOUND`; 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `WORKBOOK_OUTDATED`, `LAYER_VERSION_STALE`, `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`; 10 per user per minute; the Domains sheet is laid first (rename, merge, new, description; Replace removes a domain no row names; a file without the sheet changes no listed domain); concepts are edited as the concept form does, so rules, calculated concepts and existing data connections stay; one history version `imported`; audited `ontology.business_imported` with `format: 'xlsx'`)
- `GET /api/ontologies/:id/business/excel/jobs/latest?kind=`, `.../jobs/:jobId`, `.../jobs/:jobId/file` and `POST .../jobs/:jobId/cancel` - The caller's own Excel jobs (`ontologies:read`; the codes and rules of the semantic model ones)
- `POST /api/ontologies/:id/package/export`, `GET .../package/jobs/latest`, `.../jobs/:jobId`, `.../jobs/:jobId/file` and `POST .../jobs/:jobId/cancel` - One `<ontology>.knecta.zip` with the ontology, its data links and its semantic model, made in the background (#1513; `ontologies:read` and `semantic_models:read`; 202; 403 `PACKAGE_MODEL_NO_ACCESS`, also on the file, for a model you cannot use; 409 `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`, `EXCEL_FILE_NOT_READY`; job code `package_too_large` over 20 MB; 10 per user per minute; own jobs only; no data value, connection detail, verified question, context or review decision; audited `ontology.package_exported`; `docs/specs/ONTOLOGY.md`, "Package")
- `POST /api/ontologies/packages` (multipart `file`, 20 MB), `GET|DELETE .../packages/:packageId` and `POST .../:packageId/check|import|continue|cancel` - A new semantic model and ontology from a package, in three background jobs: read, check (`{ ontologyName, modelName?, sourceMap? }`), import (#1514; `ontologies:write`, `semantic_models:write`, `connections:read`, `use` on each chosen connection; 202; own packages only, else 404 `PACKAGE_NOT_FOUND`; 409 `PACKAGE_LIMIT` (5), `PACKAGE_JOB_RUNNING`, `PACKAGE_NOT_CHECKED`, `PACKAGE_NOT_STOPPED`, `PACKAGE_NOT_RUNNING`, `PACKAGE_FILE_GONE`, `PACKAGE_IMPORT_STARTED`, `SEMANTIC_MODEL_NAME_TAKEN`, `ONTOLOGY_NAME_TAKEN`; 10 uploads per user per minute; nothing that exists is changed; audited `ontology.package_imported`, ids and counts; `docs/specs/ONTOLOGY.md`, "Package import")
- `POST /api/ontologies/:id/business/document/check` (multipart `file` .yaml/.yml/.json, `mappingFile?`, `mode`; 10 MB in all), `.../document/import` `{ checkJobId, dataLinks?, acceptOutdated? }`, `GET .../document/jobs/latest?kind=`, `.../document/jobs/:jobId` and `POST .../jobs/:jobId/cancel` - Check and import of an Ossie file in the background (#1511; `ontologies:write` to check and import, `ontologies:read` for the jobs; 202; report, refusals and limits as the workbook's; `docs/specs/EXCEL-WORKBOOKS.md`)
- `POST /api/ontologies/:id/business/import` - Import an Ossie ontology (and mapping) document, `replace` or `merge`, with `dryRun`, `dataLinks?` `use_fitting|leave_out` (default `leave_out` for a file of another semantic model), `fileName?`, `acceptOutdated?`; answers `domains: { added, changed, removed }`, `dataLinks`, `outdated`, `losingData` (`ontologies:write`; the ontology document needs `version: 0.3.0.dev0`; data links that do not fit, all of them without a semantic model, are left out and listed; a concept with data keeps it; 409 `FILE_OUTDATED` for a file of an older version without `acceptOutdated`; 20 MB; #1511)
- `GET /api/ontologies/:id/business/summary` - Domains with counts and attention, links between domains, status counts, not connected, calculated (`ontologies:read`; cached per layer version)
- `GET /api/ontologies/:id/business/overview` - Entity concepts as compact parallel arrays (name, domain, degree, status) and link pairs as indices (`ontologies:read`; cached)
- `GET /api/ontologies/:id/business/concepts` - Paged list (50, at most 100): filters `q`, `domain`, `status`, `kindOf`, `calculated`, `connected`, `type`; sort `name`, `degree`, `attributes` (`ontologies:read`)
- `GET /api/ontologies/:id/business/concepts/:name/neighbourhood` - Concepts and links within `depth` 1-3, at most `limit` (60, at most 150), fan-outs over 12 as groups (`expand=<id>`), `truncated` (`ontologies:read`)
- `GET /api/ontologies/:id/business/attributes?concept=` - First attributes (at most 8, identifiers first) of 1-100 concepts (repeated `concept`, never comma-split; `ontologies:read`)
- `GET /api/ontologies/:id/business/hierarchy?parent=` - One level of the "kind of" hierarchy with child and descendant counts (`ontologies:read`)
- `POST /api/ontologies/:id/business/seed` - Seed a draft business model from the semantic model (`ontologies:write`; deterministic, drafts only; every mode is 409 `ONTOLOGY_NO_SEMANTIC_MODEL` without a semantic model; 409 when a model exists unless `mode: "add_missing"`, which adds concepts only for unmapped datasets, never a second concept for a dataset whose seeded concept exists without a mapping (`skipped: "unmapped_concept"`; `map_unmapped` gives it the mapping); `mode: "fill_domains"` seeds nothing and gives each entity concept without a domain the domain of its one mapped dataset, never changing a domain that is set; `mode: "map_unmapped"` seeds nothing and gives each entity concept with no mapping the seed's mapping (`identify_by` only where none is set; a mapped concept is never changed; answers `mapped` and `skipped` with `no_matching_dataset` or `relationships_changed`; also `backfill-business-seed.mjs --map-unmapped [--dry-run]`); `mode: "refresh_descriptions"` `{ dryRun?, includeUnrecorded? }` seeds nothing and gives each seeded draft whose description is still the seed's (`seed_description_hash`) the current description of its dataset or field, nothing else (counts `refreshed` and `skipped` `not_seeded|reviewed|edited|no_seed_record|unchanged`; `includeUnrecorded` also takes a concept without a record at version 1; either flag with another mode is 400; also `backfill-business-seed.mjs --refresh-descriptions [--include-unrecorded] [--dry-run]`). The seed key is `primary_key`, else a `unique_keys` entry, else the `to_columns` relationships into the dataset name, else row identity (`datasets[].keySource`)). Also runs at ontology creation; `node scripts/backfill-business-seed.mjs` seeds older ontologies once, and `--fill-domains` fills domains of concepts that are still `seeded` drafts (an edit through the API does not change those fields, so it cannot tell a draft a person edited; it only sets a domain where none is set)
- `GET /api/ontologies/:id/business/domains` - Listed and concept-named domains with `description` and entity-concept counts (0 for an empty one), `unassigned` and `layerVersion` (`ontologies:read`)
- `POST /api/ontologies/:id/business/domains` - Add a domain `{ name, description? }`, also without concepts (201; `ontologies:write`; `If-Match`, `"0"` before the first write; 409 `DOMAIN_EXISTS`, 422 `DOMAIN_NAME_INVALID`, `DOMAIN_DESCRIPTION_TOO_LONG` (1,000); audited `ontology.business_domain_added`, never the description)
- `POST /api/ontologies/:id/business/domains/describe` - `{ domain, description: string|null }`; the same text writes nothing (`ontologies:write`; `If-Match`; 404 `DOMAIN_NOT_FOUND`; audited `ontology.business_domain_described`, never the description)
- `POST /api/ontologies/:id/business/domains/assign` - Set or clear the domain of 1-500 concepts `{ concepts, domain|null }` (`ontologies:write`; `If-Match` layer version, 428 absent, 409 stale; 422 `CONCEPTS_NOT_FOUND`, `DOMAIN_NAME_INVALID`; "Unassigned" is reserved; audited `ontology.business_domain_assigned`)
- `POST /api/ontologies/:id/business/domains/rename` - `{ from, to }`, the listed entry included; merges when `to` exists, `to` keeping its description or taking that of `from` (`ontologies:write`; `If-Match`; 404 `DOMAIN_NOT_FOUND`, 400 `DOMAIN_UNCHANGED`; audited `ontology.business_domain_renamed`)
- `POST /api/ontologies/:id/business/domains/remove` - `{ domain }`; the listed entry goes and its concepts become unassigned, none is deleted (`ontologies:write`; `If-Match`; 404 `DOMAIN_NOT_FOUND`; audited `ontology.business_domain_removed`)
- `POST /api/ontologies/:id/business/domains/suggest` - Suggest domains `{ scope?: unassigned|all }`: from the semantic model with no model call, then one structured call for at most 400 concepts (`ontologies:write`; **writes nothing**, apply with `assign`; the model sees concept names and first sentences, never a dataset or value; 409 `LLM_NOT_CONFIGURED`, 429 `RATE_LIMITED` at 10 per user per minute; audited `ontology.business_domains_suggested`, counts only)
- `POST /api/ontologies/:id/business/mapping-suggestions` - Suggest a dataset, fields and declared relationships for concepts without data `{ concepts?, choices?: [{ concept, dataset }], page, pageSize }` (`ontologies:write`; **writes nothing**; code only: no model call, no warehouse, no value; `strong|check|none` with reason codes; at most 100 concepts; 409 `ONTOLOGY_NO_SEMANTIC_MODEL`, 422 `CONCEPTS_NOT_FOUND`, `CHOICES_NOT_FOUND`; 30 per user per minute; audited `ontology.business_mappings_suggested`, counts only; `docs/API.md`, "Connecting concepts to data")
- `POST /api/ontologies/:id/business/mappings/apply` - Write the matches a person confirmed `{ items: [{ concept, dataset, fields: [{ attribute, field }], relationships: [{ name, semanticRelationship }] }] }` → `{ layerVersion, connected, concepts: [{ name, status }] }`, 1-500 concepts, all or nothing, one version `mappings_connected` (`ontologies:write`; `If-Match` layer version: 428 absent, 409 stale; never replaces a mapping: 409 `CONCEPT_ALREADY_CONNECTED`; 409 `ONTOLOGY_NO_SEMANTIC_MODEL`; 422 `MAPPINGS_INVALID` with `details.problems`; audited `ontology.business_mappings_connected`, counts only)
- `GET /api/ontologies/:id/business/search?q=&types=concept,relationship,kpi,rule&limit=&conceptKind=entity|value` - Search by meaning over concepts, relationship sentences, KPIs and rules (`ontologies:read`; one embedding call, no chat model; `mode: "lexical"` when meaning search is unavailable; `q` 2-200, `limit` ≤ 50, 60 per user per minute; the query text is never logged: request URLs carry `q=[redacted]`)
- `GET /api/ontologies/:id/data-gaps?from=&to=&domain=&kind=concept|attribute|relationship&sort=questions|people|lastAsked|name&page=&pageSize=` - Items of the business model whose derived status is `none`, with how many questions needed each, how many people and when last; `summary` (its `olderAnswersNotCounted` is true until older usage records of the period are rebuilt), `domains`; counts null with `countsReason` `usage_off|nothing_recorded` when not recorded (`ontologies:read`; default last 30 days; 25 per page, at most 100; 30 per user per minute; also without a semantic model; no question, SQL, value or person; not audited; `docs/specs/QUESTION-USAGE.md`, "Data gaps")
- `GET /api/ontologies/:id/data-gaps/export?format=csv|xlsx` - The same as a file, same filters, no paging (`ontologies:read`; at most 10,000 rows, `X-Data-Gaps-Count`, `-Total`, `-Truncated`; text is never a formula; 10 per user per minute; audited `ontology.data_gaps_exported`, ids, filters, format and counts only)
- `GET /api/ontologies/:id/business/history`, and under it `/authors`, `/:version`, `/compare?from=&to=` and `/elements/:lineageId` - Change history of the business layer: the same routes, answers, codes and limits as `/api/semantic-models/:id/history` (`ontologies:read`)
- `PUT|DELETE /api/ontologies/:id/business/history/:version/pin` - Name a version of the business layer, or take the name away: as for a semantic model (`ontologies:write`; 409 `ONTOLOGY_DELETING`; audited `ontology.business_version_pinned`, `ontology.business_version_unpinned`)
- `GET /api/ontologies/:id/business/concepts/:name/history` - One concept through time, also a deleted one (`ontologies:read`; 404 `HISTORY_ELEMENT_NOT_FOUND`)
- `POST /api/ontologies/:id/business/history/:version/elements/:lineageId/restore` - Bring one concept (with its relationships and mapping), relationship, mapping or the root record back to how it was after a version, as a new version `{ dryRun?, reason?, includeReferences? }` (`ontologies:write`; `If-Match` layer version: 428 absent, 409 stale, optional on `dryRun`; `includeReferences`, default true, also brings back the relationships of other concepts that named a deleted one and were removed in the version that deleted it, or by a person's edit or deletion in the 10 versions before, never by an import, the seed or a restore then, each with its link in the mapping of its concept, or the warning `LINK_MAPPING_NOT_RESTORED`; 409 `RESTORE_ELEMENT_ABSENT`, `RESTORE_NOTHING_TO_CHANGE`, `RESTORE_REFERENCE_MISSING`, `RESTORE_NAME_TAKEN`, `HISTORY_UNREADABLE`, `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`; 422 `RESTORE_INVALID`; a dry run answers these as 200 with `canRestore: false`; a mapping over missing data is a warning; 30 per user per minute; audited `ontology.business_restored`, names and counts, never the reason)
- `POST /api/ontologies/:id/business/history/:version/restore` - The same for the whole business layer `{ dryRun?, reason? }`, with the versions it undoes and counts per kind (10 per user per minute)

A verified query is created or changed only by a signed-in user with `ontologies:write` through the verified-query endpoints. No agent node or tool, MCP tool, model output or job creates or changes one (`apps/api/test/architecture/verified-queries.spec.ts`); the installs of a benchmark suite and of the sample data add their shipped ones through that controller, as the administrator who started them. Likewise a concept, a relationship or a mapping is written only through the business endpoints (and `BusinessSeedService`, the deterministic seed of BO.5); `apps/api/test/architecture/business-ontology.spec.ts` enforces it.

### Ontology Doctor
Check-up of an ontology against its warehouse, semantic model, business ontology and verified queries; spec `docs/specs/ONTOLOGY-DOCTOR.md`.
- `GET /api/ontologies/:id/doctor` - `{ enabled, latest, previousFailure, live, nextRunAt }` (`ontologies:read`; counts of the latest completed run leave out acknowledged findings, and its verdict ignores an acknowledged `breaking` or `degraded` one, here and in the run routes)
- `GET /api/ontology-doctor/schedule` - The schedule of all ontologies: `{ enabled, quick, full }`, each `{ time, timeZone, source: default|set, changedBy: { id, displayName }|null, changedAt, nextRunAt, utcTime }`, `full` also `weekday`, `utcWeekday` (`system_settings:read`; changed through the system settings)
- `GET /api/ontology-doctor/schedule/preview?time=&timeZone=&weekday=` - `{ nextRunAt, utcTime, utcWeekday, adjusted: none|skipped|repeated }`, saves nothing (`system_settings:read`; `weekday` absent: daily; 400 bad time, zone or weekday)
- `GET|PUT /api/ontologies/:id/doctor/schedule` - The four check-up switches (`quickEnabled`, `fullEnabled`, `onChangeEnabled`, `emailEnabled`), the times (system settings, each a clock time in its time zone: `quickTime`, `quickTimeZone`, `fullWeekday` (a weekday in `fullTimeZone`), `fullTime`, `fullTimeZone`), the next check-ups and `emailAvailable` (whether the email channel is enabled) (`ontologies:read`; `PUT` takes all four switches, `ontologies:write`, audited `ontology.doctor_schedule_changed`)
- `POST /api/ontologies/:id/doctor/runs` - Start a check-up in the background: `{ tier?: quick|full }`, default `quick` (`ontologies:write`; 202; `quick` also runs each dataset from a query once with zero rows, read-only; `full` also proves relationships and the keys of query datasets and dry-runs metrics and active verified queries on the warehouse, read-only, a verified query over a query dataset with the dataset's checked query in front (#674); a later quick check-up keeps its findings while the model is the same; 403 `DOCTOR_DISABLED`, 409 `DOCTOR_RUNNING`, `ONTOLOGY_BUILDING`, `ONTOLOGY_NO_SEMANTIC_MODEL`; audited `ontology.doctor_run_started` and `_completed`, ids, codes and counts)
- `GET /api/ontologies/:id/doctor/runs` and `.../runs/:runId` - Runs, newest first, and one run with progress (`ontologies:read`)
- `POST /api/ontologies/:id/doctor/runs/:runId/cancel` - Cancel a live run (`ontologies:write`; 409 `DOCTOR_NOT_LIVE`)
- `GET /api/ontologies/:id/doctor/runs/:runId/findings?severity=&layer=&concept=&acknowledged=&page=&pageSize=` - Findings not explained by another, worst first, with counts, concept groups, `acknowledged` and `isNew` (not in the previous completed run) (`ontologies:read`)
- `GET /api/ontologies/:id/doctor/runs/:runId/findings/:findingId` - One finding with the findings folded under it and resolved names (`ontologies:read`)
- `GET /api/ontologies/:id/doctor/runs/:runId/export?format=json|md` - Download a completed run as `knecta.doctor.report/v1` JSON (schema `docs/specs/schemas/doctor-report-v1.schema.json`) or Markdown (`ontologies:read`; attachment; 409 `DOCTOR_NOT_COMPLETED`; 20 per user per minute, 429; audited `ontology.doctor_exported`, run id, format and finding count)
- `PUT /api/ontologies/:id/doctor/acknowledgements/:fingerprint` - Acknowledge a finding of the latest completed run `{ days }` (1-30; replaces an earlier one) (`ontologies:write`; 404 when that run lacks it; audited `ontology.doctor_finding_acknowledged`, fingerprint, code and days only)
- `DELETE /api/ontologies/:id/doctor/acknowledgements/:fingerprint` - Remove it (`ontologies:write`; 204)

### Schema Discovery
- `GET /api/connections/:id/databases` - List databases (the four discovery routes need `use`, and a name that leads outside a storage connection is 404; also 400 for a type without discovery, Databricks included while switched off; 503 `CATALOG_UNAVAILABLE` `permission_denied|discovery_failed|no_warehouse` for a failing data source, never with its text; 422 `SOURCE_NOT_DISCOVERABLE` `unity_catalog_required`)
- `GET /api/connections/:id/databases/:db/schemas` - List schemas
- `GET /api/connections/:id/databases/:db/schemas/:schema/tables` - List tables
- `GET /api/connections/:id/databases/:db/schemas/:schema/tables/:table/columns` - List columns

### Catalog
Browse and search the tables of the connections you can use (`connections:read`; an unreachable `connectionId` is 404 before anything is read; read-only, never a data value; 120 per user per minute, 429; not audited; answers in memory 5 minutes, nothing of a catalog in PostgreSQL). PostgreSQL and Snowflake run the search and the counts on their own catalog (#1342; Snowflake not verified on a real account). A type without discovery is 422 `SOURCE_NOT_DISCOVERABLE` (Databricks discovery is written, switched off and not verified on a workspace; its reads answer 503 `no_warehouse` and 422 `unity_catalog_required`). Spec: `docs/specs/DATABASE-CONNECTIONS.md`, "Catalog".
- `GET /api/catalog/connections?q=&kind=warehouse|files` - Connections, with `capabilities.discovery`; reads no data source
- `GET /api/catalog/connections/:id/tree?database=&q=&page=&pageSize=&refresh=&notBefore=` - One page (50, at most 100) of every database the login can read, the saved one with `default: true` (`listing` `{ status: complete|saved_only, reason? }`: the saved one alone when they cannot be listed), or of the schemas of one, saved or not, with `tableCount` (null with `reason`, also `no_warehouse`): `{ items, total, page, pageSize, totalPages }`; `databases` and `schemas` repeat `items`, deprecated; `q` is text in the name, never logged; `refresh=true` answers `readAt`, to be sent as `notBefore` with what is asked next (tree, tables, resolve), so that no server answers from an older listing (404 `DATABASE_NOT_FOUND`; 503 `CATALOG_UNAVAILABLE`)
- `GET /api/catalog/tables?connectionIds=&database=&schema=&q=&type=&sort=name|rows&page=&pageSize=&refresh=&notBefore=` - One paged list over at most 20 connections; needs `q`, `database` or `schema`; `q` matches table, schema and database names; without `database` a Snowflake connection is searched in every database, another in the saved one (every one when none is saved), with it in any the login can read (404 `DATABASE_NOT_FOUND` when no connection has it). `{ items, total, totalIsExact, page, pageSize, totalPages, hasMore, partial, scope }`: `total` and `totalPages` null while not known; `partial` reasons `timeout|permission_denied|no_warehouse|unity_catalog_required|discovery_failed|too_many_matches`; `scope` `[{ connectionId, searched: account|database|saved_database }]`; 50 per page, at most 100; 15 s for the search
- `POST /api/catalog/tables/resolve?notBefore=` - Every table `{ filter }` matches (a `schema` without `q` is the whole schema), at most 2,000 (422 `SELECTION_TOO_LARGE`, `details.total` may be null; 404 `DATABASE_NOT_FOUND` as in the list); `{ items, total, partial }`; writes nothing
- `GET /api/catalog/tables/columns?connectionId=&database=&schema=&table=` - Columns of one table of any database the login can read (404 `DATABASE_NOT_FOUND`; 503 `CATALOG_UNAVAILABLE`)
- `GET /api/catalog/usage?connectionId=&days=` - The tables people query, from the query history of a connection that has it on: `{ status: ok|off|needs_permission|not_supported|unavailable, days, tables: [{ database, schema, table, queries, people }], truncated }` (#1349; most queried first, at most 5,000; the newest 20,000 queries at most; kept in memory 15 minutes; `use` on the connection, else 404, checked before the limit; 10 per user per minute)

### LLM Providers
- `GET /api/llm/providers` - List enabled LLM providers (the name at the provider, `model`, and the last test, `lastTest*`, only for `llm_providers:write`); `?scope=all` (`llm_providers:write`) every provider, disabled ones too, as `GET :id`, with its `models`
- `POST /api/llm/providers` - Create provider (Admin; types `openai`, `anthropic`, `azure_openai`, `snowflake_cortex`, `databricks` and `openai_compatible`, a server of your own: `{ baseUrl, apiKey?, headers?, structuredOutput?, sendsReasoningEffort?, maxTokensField? }`, link-local addresses refused, its config names no model; `docs/guides/PRIVATE-MODELS.md`; optional `firstModel` `{ model, name, description? }`; 409 `PROVIDER_NAME_TAKEN`, `MODEL_NOT_TESTED` for `isDefault` while another model is the default)
- `GET /api/llm/providers/:id` - Get provider details (Admin)
- `PATCH /api/llm/providers/:id` - Update provider (Admin; a secret in `config` sent as `********` or left out stays as stored; with another address it must be sent again, else 400; a new config makes its models `needsTest`, they go on working; 409 `MODEL_IS_DEFAULT` for switching off the provider of the default model, `MODEL_NOT_TESTED` for `isDefault` without a tested model that is on)
- `DELETE /api/llm/providers/:id` - Delete provider and its models (Admin; 409 `MODEL_IS_DEFAULT` while it holds the default)
- `POST /api/llm/providers/:id/test` - Test a provider (Admin): `{ success, message, checks: { connection, structuredOutput, toolCalling } }`, each check `{ status: passed|failed|skipped, message? }`, three checks in order, at most 30 s each and 45 s in all, a check cut short by the shared limit is `skipped`; `success` is the connection alone, the other two use the Data Agent's `router` and `research_scope` models; a message never holds a credential; `structuredOutputProposal` for `openai_compatible` when another way to ask for a structured reply works
- `POST /api/llm/providers/test` - The same on settings that are not saved (Admin): `{ type, config, model?, providerId? }`; stores nothing; `openai_compatible` without `model` only reads the server's list of models; `providerId` gives masked or left-out secrets, to its stored address only (else 400)
- `GET|POST /api/llm/providers/:id/models` and `PATCH|DELETE .../models/:modelId` - The registered models of a provider (#1390; `llm_providers:write`, `DELETE` `llm_providers:delete`; `{ model, name, description?, steps?, contextWindow?, prices?, testToken?, test? }`; the name at the provider never changes; a new model is off, unless it passed its test and nothing is the default yet; `sharedWith` `administrators|some|everyone`, from its grants alone; `needsTest` until a passed test fits the model, steps and provider config as they are now; switching on then is 409 `MODEL_NOT_TESTED`; 409 `MODEL_EXISTS`, `MODEL_IS_DEFAULT`, `MODEL_USED_BY_STEPS`; 422 `STEP_MODEL_UNKNOWN`; audited `llm_model.*`, ids, field names and outcomes only; `docs/API.md`, "LLM models")
- `POST /api/llm/providers/:id/models/:modelId/test` and `POST /api/llm/providers/:id/models/test` - The three checks with this model and its steps, stored, or for `{ model, steps? }` not saved, with a `testToken` (15 minutes) when all passed, and for `openai_compatible` `structuredOutputProposal` as above (`llm_providers:write`; 422 `STEP_MODEL_UNKNOWN`; 10 per user per minute (429), `test: true` of a create or update included)
- `PUT /api/llm/default-model` - Choose the default model `{ modelId }`, on and tested; its provider becomes the default one, and no grant changes (`llm_providers:write`; 409 `MODEL_NOT_TESTED`)
- `GET /api/llm/models` - Models that are on and that the caller may use (the default one, those shared with them; an administrator all), read at each call: `{ models: [{ id, name, description, provider: { id, name }, isDefault, webSearch }], available, defaultWebSearch }` (any signed-in user; `webSearch`: the provider can search the web, only `openai`, `anthropic` and `azure_openai`; never a name at the provider, step, price or test; `available`: a question of the caller would be answered, also without a model in the list, by the environment or a provider without a registered model)

### Data Agent
- `GET /api/data-agent/chats` - List chats (paginated; each with `ontologyAccess`, as below; `?mode=deep_research` keeps the chats whose last answer is Deep research)
- `POST /api/data-agent/chats` - Create chat (asking, here, in messages, the stream, starter questions and preferences of an ontology, needs `use` on the ontology: `docs/specs/ACCESS-CONTROL.md` §9)
- `GET /api/data-agent/chats/:id` - Get chat with messages, `model` (`{ id, name }|null`: what the next question runs on), `modelNotice?` and `ontologyAccess` (`ok|none|off`); without access a new message or stream is 403 `ONTOLOGY_ACCESS_REMOVED`
- `PATCH /api/data-agent/chats/:id` - Update chat name
- `DELETE /api/data-agent/chats/:id` - Delete chat
- `POST /api/data-agent/chats/:id/messages` - Send message (creates the user message and a pending assistant message; `mode` `standard` (default) or `deep_research`; `modelId?` one of `GET /api/llm/models`, else 403 `MODEL_NOT_AVAILABLE` and nothing stored; without it the chat's last model, your default, the platform's, a lost one skipped with `metadata.modelNotice`; `docs/specs/LLM-PROVIDERS.md`, "Which model a question runs on")
- `POST /api/data-agent/chats/:chatId/messages/:messageId/stream` - Run the agent for the pending message and stream SSE events (`data_agent:write`, chat owner; not in the API reference; a `deep_research` message runs the research graph and streams its events, `docs/specs/DATA_AGENT_RESEARCH.md`; 409 `ANSWER_IN_PROGRESS` as JSON when the message is claimed or has ended; an answer that cannot start ends `failed` with `setup_failed` or `no_user_message`; 429 `TOKEN_BUDGET_EXCEEDED` before the stream opens at the daily cap, the message ending `budget_exceeded`)
- `POST /api/data-agent/chats/:chatId/messages/:messageId/stop` - Stop a running answer, Standard or Deep research, on any API instance; it ends `cancelled` with what was written (`data_agent:write`, chat owner; 202 `stopping`, 409 `ANSWER_NOT_RUNNING`; audited `data_agent.answer_stopped`, ids only)
- `POST /api/data-agent/chats/:chatId/messages/:messageId/answer-now` - Stop a running Deep research answer; the report is written from what it found, on any API instance (`data_agent:write`, chat owner; 202 `stopping`, 409 `RESEARCH_NOT_RUNNING`; audited `data_agent.answer_now`, ids and outcome)
- `GET /api/data-agent/features` - Data Agent switches for the chat: `webSearch`, `suggestions`, `diagnostics`, `feedback`, and `usage` (on when `dataAgent.usage.enabled` and `dataAgent.diagnostics.enabled` both are), `publicLinks` (whether the caller can make one now) (`data_agent:read`)
- `GET /api/data-agent/chats/:chatId/messages/:messageId/traces` - LLM traces of one answer (`data_agent:read`, chat owner; prompts can hold value-index values)
- `GET /api/data-agent/chats/:chatId/messages/:messageId/diagnostics?format=json|md&level=shareable|full` - Download the diagnostics of one answer (`data_agent:read`, chat owner; default `json`, `shareable`; `full` can hold data values; 404 when `dataAgent.diagnostics.enabled` is off; 20 per user per minute across both routes; audited `data_agent.diagnostics_exported`, ids, level, format, count and scope only)
- `GET /api/data-agent/chats/:chatId/diagnostics?format=json|jsonl|md&level=shareable|full` - The same for every finished assistant message of a chat, oldest first (`data_agent:read`, chat owner; 404 when off; same rate limit and audit, ids only). Web: the Insights panel and the chat's More menu; administrators use Administration → Answers (`/admin/settings/answers`)
- `GET /api/ontologies/:id/diagnostics?from=&to=&outcome=&mode=&rating=&signal=&userId=&page=&pageSize=` - Every user's answers on an ontology as summaries (ids, codes and numbers, never question text or SQL; `outcome` `answer|clarification|cannot_answer|error|stopped`), newest first, 50 per page, at most 100 (`data_agent:diagnostics`; no benchmark chats; 404 when `dataAgent.diagnostics.enabled` is off; not audited)
- `GET /api/ontologies/:id/diagnostics/export?format=jsonl|md&level=shareable|full` - Their bundles with the same filters, streamed, newest 500 at most, `X-Diagnostics-Truncated`, `-Count`, `-Total` (`data_agent:diagnostics`; 10 per user per minute, one count with the Answers downloads; audited `data_agent.diagnostics_exported`, ids, filters and counts only)
- `GET /api/ontologies/:id/diagnostics/:messageId?format=json|md&level=shareable|full` - One answer's bundle, whoever owns the chat (`data_agent:diagnostics`; 20 per user per minute; audited `data_agent.diagnostics_viewed`, ids only)
- `GET /api/ontologies/:id/answers` - Every user's answers on an ontology with the question and `userName` (display name, never an email): outcome, rating, `verified` `saved|matched|null` (a disabled verified query does not count), provider, `modelName` (display name) and model (name at the provider), tokens (null when absent or 0), duration (`data_agent:diagnostics`; the diagnostics list filters plus `verified=yes|no`, `savable=yes|no` (can be saved as a verified query) and `model=<exact display name, or name at the provider>` (a display name is audited as `display_name`); 50 per page, at most 100; no free-text search; no benchmark chats or running answers; 404 when `dataAgent.diagnostics.enabled` is off; 120 per user per minute; audited `data_agent.answers_listed`, ids, filters and counts only; no cost). History: the list, summary, one answer (404 `ANSWER_OUTSIDE_HISTORY`), Insights and both exports leave out answers older than `dataAgent.diagnostics.retentionDays` (0: no limit), except those whose review has `keepTraces`; the list's `historyFrom` is the cutoff when it cuts the period, else null
- `GET /api/ontologies/:id/answers/summary?from=&to=` - Counts of answers: `answers`, `rated`, `helpful`, `notRight`, `openReviews`, `cannotAnswer`, `toVerify` (helpful, not verified, savable) (`data_agent:diagnostics`; 404 when off; 120 per user per minute; not audited)
- `GET /api/ontologies/:id/answers/:messageId` - One answer with question, message, feedback, review, conversation, `verifiedQuery` (with `createdByUserName`) and `canSaveVerified` (`data_agent:diagnostics`, any answer; or `ontologies:write` for an answer with feedback or a review, else 403, and then only such answers in `conversation`; with the switch off only the `ontologies:write` path remains, 404 for an administrator otherwise; 404 for benchmark chats and running answers; 20 per user per minute; audited `data_agent.answer_viewed`, ids only; `docs/API.md`, "Answers")
- `GET /api/ontologies/:id/answers/export?format=xlsx|csv` and `GET /api/data-agent/answers/export?format=xlsx|csv&from=&to=` - Answers as a spreadsheet (default `xlsx`), of one ontology (list filters, no paging) or of every one not being deleted (`data_agent:diagnostics`; 404 when off; newest 10,000, `X-Answers-Count`, `-Total`, `-Truncated`; no comment, SQL, answer text or cost, never an email; text is never a formula; 10 per user per minute, one count with the diagnostics export; audited `data_agent.answers_exported`, ids, filters, format and counts only; `docs/API.md`, "Answers")
- `GET /api/ontologies/:id/answers/insights?from=&to=&allTime=&timeZone=` - Counts for the Insights tab: totals, outcomes, ratings per ISO week, reasons, by dataset and by model, what could not be answered; never a rate, question or cost (`data_agent:diagnostics`; default last 30 days, `to` exclusive; `allTime=true` for every answer the history shows, from the oldest counted, up to `to`, 400 with `from`; `timeZone` (IANA, default `UTC`, empty is absent; unknown zone or offset 400) sets only the zone the weekly ratings are cut in, the response echoes it and `weekStart` is that zone's Monday as `YYYY-MM-DD`; newest 50,000 answers, `truncated`; no benchmark chats or running answers; 404 when off; 30 per user per minute; not audited; `docs/API.md`, "Answers")
- `GET /api/ontologies/:id/answers/usage/summary?from=&to=` - What the answers on an ontology computed, as counts: repeated questions, pattern status and gaps, closeness to a verified query, tokens by tier (`data_agent:diagnostics`, as the three below; default last 30 days, not cut by the Answers history; 404 when `dataAgent.diagnostics.enabled` or `dataAgent.usage.enabled` is off; 30 per user per minute; not audited; `docs/API.md`, "Question usage")
- `GET /api/ontologies/:id/answers/usage/patterns?from=&to=&status=complete|partial&sort=answers|people|tokens&page=&pageSize=` - The same questions grouped, with an `example` question inside the Answers history or null (50 per page, at most 100; 30 per user per minute; audited `data_agent.question_groups_listed`, ids, filters and counts only)
- `GET /api/ontologies/:id/answers/usage/elements?kind=dataset|field|metric|concept|relationship&used=true|false&from=&to=&page=&pageSize=` - What the answers used, or what of the current model none used, with `modelTotal`, `usedInModel`, `untracked` (calculated fields and second fields on a column: in no count or list) and `truncated` (unused fields: first 2,000 by name) (30 per user per minute; not audited)
- `GET /api/ontologies/:id/answers/usage/export?format=csv|jsonl&from=&to=` - The usage records as a file, newest 50,000, `X-Usage-Truncated`; no question, SQL, value or name of a person (10 per user per minute, a count of its own; audited `data_agent.usage_exported`, ids, format, period, count and truncated only)
- `GET /api/ontologies/:id/answers/suggestions?from=&to=&page=&pageSize=` - Questions worth saving as verified queries, best first, with the `answer` to open and `reasons` (`data_agent:diagnostics`; default last 90 days; 20 per page, at most 50; none that an active verified query covers or someone dismissed, or whose answers found no data; built in code, saves nothing; the four suggestion routes: 404 when either switch above is off, 30 per user per minute each; audited `data_agent.query_suggestions_listed`, ids, period and counts only; `docs/API.md`, "Suggested verified queries")
- `GET /api/ontologies/:id/answers/suggestions/dismissed?page=&pageSize=` - The dismissed ones, with a label, who (display name, never an email) and when (`data_agent:diagnostics`; 20 per page, at most 50; not audited)
- `PUT|DELETE /api/ontologies/:id/answers/suggestions/:patternKey/dismissal` - Dismiss or restore one, for everyone (`data_agent:diagnostics` and `ontologies:write`; 204, also when nothing changes; 400 unless 64 hex characters, `PUT` 404 `SUGGESTION_NOT_FOUND`, 409 `ONTOLOGY_DELETING`; a change is audited `data_agent.query_suggestion_dismissed` or `_restored`, ontology id and pattern key)
- `POST /api/ontologies/:id/answers/usage/rebuild` - Record what the stored answers used, in the background: `{ jobId, progress }` with `progress.counts` `{ answersRead, recordsWritten, skipped }` (`data_agent:diagnostics`; 202, also with nothing to do; 409 `USAGE_REBUILD_RUNNING`, `ONTOLOGY_DELETING`; 5 per user per minute; 404 while `dataAgent.usage.enabled` or `dataAgent.diagnostics.enabled` is off, as the two routes below; audited `data_agent.usage_rebuild_started`, ids only; `docs/specs/QUESTION-USAGE.md`, "Rebuild")
- `GET /api/ontologies/:id/answers/usage/rebuild/latest` and `.../rebuild/:jobId` - The same view of the latest rebuild and of one (`data_agent:diagnostics`; 404 `USAGE_REBUILD_NOT_FOUND`; deleted 30 days after it ended)
- `POST /api/ontologies/:id/answers/usage/rebuild/:jobId/cancel` - 202; stops between pages of 200 answers, records written stay (`data_agent:diagnostics`; 409 `USAGE_REBUILD_NOT_RUNNING`)
- `PUT /api/data-agent/chats/:chatId/messages/:messageId/feedback` - Rate an answer `up`/`down` with reason, comment (≤ 1,000) and "ask for a review" (`data_agent:write`, chat owner; 409 on benchmark chats; audited `data_agent.feedback_recorded`, ids and rating only). `GET /chats/:id` shows the user's own `message.feedback`
- `DELETE /api/data-agent/chats/:chatId/messages/:messageId/feedback` - Remove own feedback (204). `dataAgent.feedback.enabled` off: `PUT` answers 403 `FEEDBACK_DISABLED`; this route still works and stored feedback is still shown

Every assistant message that ends (web chat and MCP `ask_question`, not benchmark chats) writes the audit event `data_agent.answer_completed` with ids, mode, outcome, tier, LLM calls and duration only; one the API ended as interrupted or abandoned (#819) writes `data_agent.answer_interrupted` instead. No MCP tool reads or writes feedback.
- `POST /api/data-agent/chats/:id/share` - Create public share link (`data_agent:share`, chat owner; 403 `PUBLIC_LINKS_DISABLED` while `access.publicChatLinks.enabled` is off, then 403 `ONTOLOGY_ACCESS_REMOVED`)
- `GET /api/data-agent/chats/:id/share` - Get share status
- `DELETE /api/data-agent/chats/:id/share` - Revoke share link (this and `GET` also work while links are off or the ontology is gone)
- `GET /api/data-agent/share/:shareToken` - View shared chat (Public; 404 unknown token; 410 with one message, no view counted, when revoked, expired, switched off, or the chat's owner is disabled or without the ontology)
- `GET /api/data-agent/ontologies/:id/starter-questions` - At most 6 starter questions for a new chat, built in code: active verified queries' question text (most recently validated first), then "{metric} by {dimension}" templates over the semantic model, or "What is a {term}?" without a semantic model (`data_agent:read`; 409 `ONTOLOGY_NOT_AVAILABLE` when switched off; empty with `dataAgent.suggestions.enabled` off; never a field value)
- `GET /api/data-agent/preferences` - List user preferences
- `POST /api/data-agent/preferences` - Create/update preference
- `PATCH /api/data-agent/preferences/:id` - Update preference
- `DELETE /api/data-agent/preferences/:id` - Delete preference
- `DELETE /api/data-agent/preferences` - Clear all preferences

### Data Imports
An import and its runs are visible to its creator and administrators only (otherwise 404); no grants. Its `connectionId` and `connection` are null for a caller without access to the connection, `connection.options` for anyone but an administrator.
- `POST /api/data-imports/upload` - Upload CSV/Excel file (kept once stored, also when the client leaves; a file not read within 40 seconds, or not at all, is still 201 with `parseResult.errorCode`) (each file is read in a process of its own with a memory limit; `docs/specs/DATA_IMPORT.md`)
- `GET /api/data-imports` - List imports (paginated; each with `liveRun`; every import response has `plannedTables`, the tables a run would make, with their final names, or null while the sheets are not known)
- `GET /api/data-imports/:id` - Get import by ID (with `liveRun`, its live run as the run route returns it, or null)
- `GET /api/data-imports/:id/preview` - Get parse result
- `POST /api/data-imports/:id/preview` - Excel sheet/range preview (no persist; 422 `FILE_TOO_COMPLEX`, `FILE_READER_STOPPED`, `FILE_READ_TOO_SLOW` after 40 seconds, `FILE_UNREADABLE`, `SHEET_NOT_FOUND`)
- `PATCH /api/data-imports/:id` - Update import config
- `DELETE /api/data-imports/:id` - Delete import (its connection too, when the caller owns it and nothing uses it)
- `POST /api/data-imports/runs` - Create an import run and start it in the background (409 `IMPORT_RUN_IN_PROGRESS` while a run of the import is live; the old tables, connection and files stay until the new run ends well)
- `GET /api/data-imports/:id/runs` - List runs for import
- `GET /api/data-imports/runs/:runId` - Get run status (`progress`: job view with steps `parsing|converting|uploading|connecting`, `rowsDone` and `sheetsWithoutData`; `phase`, `tablesDone`, `tablesTotal`, `code` deprecated)
- `POST /api/data-imports/runs/:runId/cancel` - Cancel a live run (202; it stops at once; 409 `IMPORT_RUN_NOT_LIVE`)
- `DELETE /api/data-imports/runs/:runId` - Delete run (failed/cancelled only)
- `POST /api/data-imports/runs/:runId/stream` - Optional SSE view of a run (`data_imports:read`; starts nothing)

### OAuth and MCP (hosted AI clients)
Discovery (Public; nginx maps `/.well-known/*` to `/api/oauth/.well-known/*`):
- `GET /.well-known/oauth-protected-resource[/api/data-agent/mcp]` - Protected resource metadata (RFC 9728)
- `GET /.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` - Authorization server metadata (RFC 8414)

OAuth server:
- `GET /api/oauth/authorize` - Authorization endpoint (Public, browser, PKCE S256)
- `POST /api/oauth/token` - Token endpoint (client auth; form or JSON)
- `POST /api/oauth/revoke` - Revoke a refresh token (RFC 7009)
- `POST /api/oauth/register` - Dynamic client registration (Public, rate limited; setting-controlled)
- `GET /api/oauth/requests/:id` - Consent page data (web JWT)
- `POST /api/oauth/requests/:id/decision` - Approve or deny (web JWT)
- `GET /api/oauth/grants` - Own connected apps (web JWT)
- `DELETE /api/oauth/grants/:id` - Disconnect an app (web JWT)
- `GET /api/oauth/mcp-info` - MCP URL, scopes, switches (web JWT)
- `GET/POST /api/oauth/clients`, `PATCH /api/oauth/clients/:id`, `POST /api/oauth/clients/:id/rotate-secret` - OAuth clients (`oauth_clients:read/write`, Admin)

MCP (MCP access token only, not a web JWT):
- `POST /api/data-agent/mcp` - JSON-RPC (only ontologies the user may use; another is `not_found`; tools: `list_ontologies`, `get_ontology` (with `conceptCount` and `domains`), `get_dataset_schema`, `list_concepts`, `get_concept` (read-only business concepts; no concept write tool exists), `ask_question`, which returns up to 3 `followUps` built in code (DA4.22) and takes an optional `mode` (`deep_research` returns a `report` with findings, status and evidence; DA4.15) and `model` (display name, `name (provider)` or id; `model_not_available` or `model_ambiguous` with the names to choose from, before a chat exists; the result's `model` names the one that answered); it can also answer `status: "clarification_needed"` with `clarificationQuestions`, or `status: "cannot_answer"` with `reason` (e.g. `no_matching_data`, `no_data_yet`, `source_changed`, `dataset_query_refused`, or `no_data_for_period` with the period and the covered dates in `details`) and optional `missingConcepts`, or the error `budget_exceeded` at the daily cap, with no chat created; `get_dataset_schema` returns `sourceKind` and, for a query dataset, `sourceTables`, never the query)
- `GET /api/data-agent/mcp` - 405 (no standalone SSE stream)
- `DELETE /api/data-agent/mcp` - Close a session (200 `{ ok: true }`)

Specs: `docs/specs/MCP.md` (technical), `docs/MCP-CLIENTS.md` (owner setup guide).

### Benchmarks
- `GET /api/benchmarks/suites` - Built-in suites with install status and state, then ontology suites `ontology:<id>` (active verified query count, available from 5; listed with `ontologies:read` only) (`benchmarks:read`; `?kind=built_in|ontology`)
- `GET /api/benchmarks/suites/:key` - Layers, counts, install, factory or modified, ontology out of date, value index counts (`benchmarks:read`)
- `GET /api/benchmarks/suites/:key/changes` - Differences from factory per model property, dataset, field, relationship, metric or verified example, plus "ontology out of date" (`benchmarks:read`)
- `GET /api/benchmarks/suites/:key/questions` - Questions, categories and reference SQL (`benchmarks:read`)
- `POST /api/benchmarks/suites/:key/install` - Install in the background (202; `benchmarks:run` and `ontologies:write`; idempotent; missing PostgreSQL privilege → `failed` with the admin SQL)
- `POST /api/benchmarks/suites/:key/reload-data` - Re-create the data from the pack (202; `benchmarks:run` and `ontologies:write`; 409 while a benchmark is live)
- `POST /api/benchmarks/suites/:key/restore` - Restore factory settings (202; same ontology id, availability switch kept; keeps the generated variant unless `{ removeGenerated: true }`; 409 `BENCHMARK_RUNNING` while a benchmark is queued or running; with `removeGenerated`, 409 `SEMANTIC_MODEL_IN_USE` or `RUN_IN_PROGRESS`)
- `DELETE /api/benchmarks/suites/:key` - Uninstall in the background (202; state `uninstalling`, then `not_installed` or `failed`; the same request goes on): database, login, connection, model and ontology, and the generated variant; benchmark rows kept; 409 `SEMANTIC_MODEL_IN_USE` when someone built another ontology on one of its models, `RUN_IN_PROGRESS` while a run of one is live, nothing removed (also the two routes below)
- `GET /api/benchmarks/suites/:key/generated` - Generated semantics variant: status, run tokens, cost, stale, score against gold (`benchmarks:read`)
- `POST /api/benchmarks/suites/:key/generated` - Generate the suite semantic model with Knecta's agent, build its ontology (switched off) and score it (202; `benchmarks:run` and `ontologies:write`; spends tokens; cached per suite version, data and settings, `reused: true`, unless `{ regenerate: true }`); 409 `GENERATED_SEMANTICS_NOT_SUPPORTED` for a suite with several connections (`knecta-two-sources`)
- `DELETE /api/benchmarks/suites/:key/generated` - Remove the generated model and ontology in the background (202; status `uninstalling`; `benchmarks:run`)
- `GET /api/benchmarks/public-packs` and `GET /api/benchmarks/public-packs/:key` - Downloadable public packs (BIRD Mini-Dev, LiveSQLBench Base-Lite): source, licence, files with host, size and checksum status, blockers, grading rule, install state (`benchmarks:read`)
- `POST /api/benchmarks/public-packs/:key/install` - Download from the publisher, verify the pinned SHA-256 (a mismatch aborts), load into the pack's own database, check the gold SQL (202; `benchmarks:run`; body `{ acknowledgeSourceAndLicence: true, sampleSize? }`; 409 `CHECKSUM_UNKNOWN`, `SUPPLIED_FILE_MISSING`). Nothing downloads at build or start time; the built-in suite routes answer 409 `PUBLIC_PACK` for a public pack
- `DELETE /api/benchmarks/public-packs/:key` - Uninstall a public pack in the background (202; `benchmarks:run`; `?deleteFiles=true` also deletes the downloads)
- `POST /api/benchmarks/checks` - Run the component checks of a suite in the background (`{ suite }`; 202; `benchmarks:run`; no chat-model call): context-pack recall, join paths, value index matches, semantic model against gold (scores the cached generated variant; `skipped` without one). A check that cannot run is `inconclusive` with a reason; 409 `CHECKS_RUNNING`
- `GET /api/benchmarks/checks/latest?suite=` and `GET /api/benchmarks/checks/:id` - A check run with per-check and per-question results (`benchmarks:read`; never a warehouse value)
- `POST /api/benchmarks/estimate` - Trials, spend range and time of a benchmark not yet started (`benchmarks:read`; median and p90 per trial of the last completed benchmark on the suite, else pack defaults, priced per arm, `spendUsd` null when no price is known; `basis` says which; a separate `generation` line when an arm uses generated semantics)
- `GET /api/benchmarks` - List benchmarks, newest first (`benchmarks:read`; `page`, `pageSize`)
- `POST /api/benchmarks` - Start a benchmark (`benchmarks:run`; 201 `queued`; body `{ name, suite, arms[{ modelId | provider|providerId, model?, mode, semantics?: gold|generated, agentMode?: standard|deep_research, label? }], categories?, questionIds?, trialsPerQuestion?, budgetUsd?, trialTimeoutSeconds?, hints? }`; `modelId` is a registered model, also one that is off, run as it was at the start (`settings_snapshot.models`, no key or address; `docs/specs/BENCHMARKS.md` §8.1); its cost is null, never 0, without a price; `hints` gives a public pack's per-question hints to every arm or, by default, to none). `suite` may be `ontology:<id>` (also needs `ontologies:read`; no `schema_only` or `generated` arms): the ontology's active verified queries are the questions, each held out of its own trial's verified examples; reference SQL runs read-only through `runValidatedQuery`, rows are compared in memory and never stored. Errors: 409 `BENCHMARK_RUNNING`, `SUITE_NOT_READY`, `SUITE_VERSION_MISMATCH`, `ONTOLOGY_OUT_OF_DATE`, `GENERATED_SEMANTICS_NOT_READY`, `GENERATED_SEMANTICS_STALE`; 400 `INVALID_BENCHMARK` (incl. a `schema_only` arm with `deep_research`), `PROVIDER_NOT_CONFIGURED`, `MODEL_NOT_FOUND`; 403 `BENCHMARKS_DISABLED`
- `GET /api/benchmarks/:id` - Settings, status, progress, spend (`benchmarks:read`)
- `GET /api/benchmarks/:id/trials` - Trials in run order (`benchmarks:read`; filters `status`, `verdict`, `arm`, `category`, `question`; paginated)
- `GET /api/benchmarks/:id/trials/:trialId` - One trial: checks, final SQL, row counts (never result rows), metrics; `trace` (chat and message of the LLM trace) only when the caller also has `data_agent:read`
- `GET /api/benchmarks/:id/trials/:trialId/traces` - The full LLM trace of one trial (`benchmarks:read` and `data_agent:read`; same shape as the Data Agent traces route, which stays owner-only; 404 when the trial has no chat or its chat is not a chat of this benchmark; audited `benchmark.trace_viewed`, ids only)
- `GET /api/benchmarks/:id/scorecard` - Scorecard, live while running, cached once ended (`benchmarks:read`)
- `GET /api/benchmarks/:id/compare?baseline=` - Compare with a baseline (`benchmarks:read`; default the stored baseline; 409 `BENCHMARK_SUITE_MISMATCH` across suite keys or versions). Arms matched by ref, then label, with unmatched arms listed. Deltas per arm, overall and per category, carry `direction` and `withinNoise` (Wilson intervals overlap for rates, under 5% relative change otherwise). Also: fixed and broken questions with trial ids, both sides' commit and semantics state, and the settings-snapshot keys that differ
- `PATCH /api/benchmarks/:id` - Remember a baseline (`{ baselineId }` or `null`; `benchmarks:run`; same suite and version; audited `benchmark.baseline_set`)
- `GET /api/benchmarks/:id/export?format=json|csv` - Scorecard download (`benchmarks:read`; 20 per user per minute, 429; audited `benchmark.exported`)
- `POST /api/benchmarks/:id/cancel` - Cancel a live benchmark (`benchmarks:run`; 409 `BENCHMARK_NOT_LIVE` once ended)
- `DELETE /api/benchmarks/:id` - Delete an ended benchmark (`benchmarks:run`; 204; 409 `BENCHMARK_LIVE` while queued or running; `?deleteChats=true` also deletes its trial chats; audited `benchmark.deleted`)

No MCP tool reaches a benchmark (`apps/api/test/architecture/mcp-no-benchmarks.spec.ts`).

Spec: `docs/specs/BENCHMARKS.md`; API: `docs/API.md`, "Benchmarks".

### Sample data
The Adventure Works sample an administrator installs to try Knecta; both changes are background jobs. Spec: `docs/specs/SAMPLE-DATA.md`.
- `GET /api/sample-data` - State (`not_installed|installing|ready|failed|removing`), `complete`, what the sample is, `blocker` (privilege or a foreign database, with the administrator SQL), job `progress`, `errorCode` and the parts made (`system_settings:read`)
- `POST /api/sample-data/install` - Install, or go on with what is missing; a complete one is returned unchanged (`system_settings:write`, `connections:write`, `semantic_models:write`, `ontologies:write`; 202; 409 `SAMPLE_DATA_BUSY`, `DATABASE_EXISTS`, `INSUFFICIENT_PRIVILEGE` with `details.missing` and `adminSql`, `SEMANTIC_MODEL_NAME_TAKEN`; 429 `TOKEN_BUDGET_EXCEEDED` when it has something to embed; audited `sample_data.installed` or `sample_data.install_failed`, ids, codes and counts)
- `DELETE /api/sample-data` - Remove the ontology (with every person's chats on it), model, connection, database and login (`system_settings:write`, `connections:delete`, `semantic_models:delete`, `ontologies:delete`; 202; 404 `SAMPLE_DATA_NOT_INSTALLED`; 409 `SAMPLE_DATA_BUSY`, `SAMPLE_DATA_IN_USE`, `RUN_IN_PROGRESS`, `BENCHMARK_RUNNING`, checked before anything is removed; audited `sample_data.removed`)

### Home
- `GET /api/home/summary` - Everything home shows in one call, any signed-in user: `state` (new|setup|ready|nothing_shared), with only what the caller has access to; `defaultOntologyId`, `ontologies` (ready and available in the Data Agent, at most 20), `recentChats` (own, at most 5, `ontologyAccess`, last-answer outcome, `stopped` for an answer the owner stopped, never benchmark chats), `attention` (at most 5: `no_llm_provider`, `semantic_model_run_failed`, `ontology_failed`, `ontology_needs_treatment`, `ontology_out_of_date`, `draft_concepts`; each kind only with the permission, and level `edit` on the item, that can fix it, but `ontology_needs_treatment`, from the Ontology Doctor, with `ontologies:read`; it replaces `ontology_out_of_date` for the same ontology), `counts` (also `dataImports`), `canCreateConnections`, `setup`. A section without its permission is `null`; one that fails is `null` and named in `sectionErrors` (still 200). Never returns a question, SQL, value or description

### Work in progress
- `GET /api/jobs/mine` - The caller's own background jobs that run, or ended in the last 24 hours: `{ items: [{ type, id, subject: { kind, id, name }, progress, href }], unavailable }` (`name` null for an ontology or model the caller no longer reaches), newest first, at most 20 (any signed-in user; a job type only with the permission to read its subject; an administrator's own only; no scheduled or triggered check-ups, no Data Agent answers; usage rebuilds with `data_agent:diagnostics`; a type that cannot be read is named in `unavailable`; never a question, SQL, value or description; not audited, no MCP tool; a new job type joins with `mine` in its registration, `common/jobs/my-jobs.ts`)

### AI usage
Tokens only, never money; spec `docs/specs/AI-USAGE.md`. No MCP tool reaches it.
- `GET /api/ai-usage/summary?from=&to=&userId=&feature=&model=` - Token statistics (`ai_usage:read`; UTC days, both included, default the last 30 days, at most 366): `totals`, `previousTotalTokens`, `byDay` (every day), `byFeature`, `byModel` (with `displayName` and `providerName` of the one registered model that matches, else null), `activeUsers`, `totalUsers`, `capsToday` (never filtered), `historyStartsOn` (the day of the oldest recorded usage, when `from` is before it; else `null`), and with `userId` `person` (its budget and `daysAtCap`; 404 unknown)
- `GET /api/ai-usage/users?from=&to=&feature=&model=&page=&pageSize=` - The same by person, most tokens first, with today's use, cap and state (`ai_usage:read`; 25 per page, at most 100; calls without a person are one last item with null ids)
- `GET /api/ai-usage/export?from=&to=&userId=&feature=&model=&detail=daily|daily_feature_model|calls&format=csv|json` - The figures as a file (`ai_usage:read`; attachment, streamed; default `daily`, `csv`; `calls` at most 100,000 rows, newest first; headers `X-AI-Usage-Count`, `-Total`, `-Truncated`; 404 unknown person; 20 per user per minute, 429; audited `ai_usage.exported`, codes, ids, days and the row count only)
- `GET /api/ai-usage/me?from=&to=&feature=&model=` - The caller's own statistics and `budget` (any signed-in user; `userId` is ignored)
- `GET /api/ai-usage/me/budget` - The caller's daily token budget: `{ limit, source: user|default|none, used, remaining, resetsAt, warnAtPercent, state: none|ok|warning|reached }` (any signed-in user; UTC day; no cap is the default)
- `GET /api/ai-usage/users/:userId/budget` - The same for one user (`ai_usage:read`; 404 unknown)

At the daily cap every route that calls a model, or starts a job that does, answers 429 `TOKEN_BUDGET_EXCEEDED` (`details: { limit, used, resetsAt }`, `Retry-After`) and creates nothing; a running generation run, synonym job, ontology build step or sample data install ends with that code before its next call. Business search falls back to `mode: "lexical"`; business concepts stay open to read and edit; benchmarks are never refused.

### System
- `GET /api/admin/about` - Deployed source commit (the git commit is the version), API start time and uptime, Node version, environment, latest database migration, repository links (`system_settings:read`). Shown at `/admin/settings/about`.
- `GET /api/admin/auth-status` - Sign-in methods (`methods.password` = `{ enabled, setting, forced, canSwitch }`; Google and Microsoft with the variables that switch them), user counts (total, with a password, `passwordOnly`, with single sign-on, locked, must change) and the first administrator (`INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_AUTH`, `not_created`, `temporary_password` or `set_up`); never a password or a hash (`system_settings:read`). Shown at `/admin/settings/authentication`.
- `PUT /api/admin/auth/password-sign-in` - Switch email and password sign-in `{ enabled }` → `{ enabled, effective, forced }` (`system_settings:write`, web session only, super administrator only: 403 `SUPER_ADMIN_REQUIRED`; turning off 409 `NO_OTHER_SIGN_IN_METHOD` or `WOULD_LOCK_OUT_SUPER_ADMIN`; audited `auth.password_sign_in_switched`)
- `GET /api/api-docs/status` - Whether the API reference is on: `{ enabled }` (any signed-in user). While `apiDocs.enabled` is off, `/api/docs`, everything under it, `/api/docs-yaml` and `/api/openapi.json` answer 404

### Health
- `GET /api/health/live` - Liveness check
- `GET /api/health/ready` - Readiness check (includes DB); 503 with `details.shutdown` while a process told to stop finishes its answers (#1405)

## RBAC Model

### Roles
- **Admin**: Full access, manage users and system settings
- **Contributor**: Standard capabilities, manage own settings (default for new users)
- **Viewer**: Least privilege; reads, asks questions on shared ontologies, deletes own chats, manages own settings

### Key Permissions
- `system_settings:read/write` - System settings access
- `user_settings:read/write` - User settings access
- `users:read/write` - User management
- `rbac:manage` - Role assignment
- `allowlist:read/write` - Allowlist management (Admin only)
- `storage:read/write/delete` - Storage object access (own objects)
- `storage:read_any/write_any/delete_any` - Storage object access (all objects, Admin only)
- `connections:read/write/delete/test` - Database connection management
- `semantic_models:read/write/delete/generate` - Semantic model management
- `ontologies:read/write/delete` - Ontology management (the Ontology Doctor uses `read` and `write`)
- `data_agent:read/write/delete` - Data Agent chat management
- `data_agent:share` - Make public links to own chats (Admin and Contributor)
- `data_agent:diagnostics` - Read and export every user's Data Agent diagnostics and answers (Admin only)
- `ai_usage:read` - Read the AI usage and token budget of every user (Admin only)
- `data_imports:read/write/delete` - Data import management
- `llm_providers:read/write/delete` - LLM provider management (`write` also shares models)
- `oauth_clients:read/write` - OAuth client management for hosted AI apps (Admin only)
- `benchmarks:read/run` - View benchmarks and suites; start and manage them (Admin only; `run` because a benchmark spends LLM budget)

## Database Tables

- `users` - User accounts with profile info (`daily_token_cap`: most tokens in a UTC day, null means no cap of their own)
- `user_identities` - OAuth provider identities (provider + subject)
- `user_credentials` - Password credential of a user (Argon2id encoded hash, change time, `must_change`, `set_by_id` administrator, failed attempts, lockout; cascade with the user; never returned, logged or audited)
- `roles` / `permissions` / `role_permissions` - RBAC
- `user_groups` - Groups of users that items are shared with (name unique without case; `docs/specs/ACCESS-CONTROL.md`)
- `user_group_members` - Members of a group (cascade with the group and the user)
- `access_grants` - A grant of `use` or `edit` to everyone, a user or a group on exactly one connection, semantic model, ontology or LLM model (a connection and an LLM model take `use` only; cascade with the item, user and group). The Share API, `GET /api/llm/models`, the connection, catalog and discovery routes, naming a connection, the `/api/semantic-models` and `/api/ontologies` routes, the Data Agent (the ontology and the model of a question), MCP, home and jobs check it (epic #1372); data imports are checked by creator
- `user_roles` - User-to-role assignments
- `system_settings` - Global app settings (JSONB)
- `user_settings` - Per-user settings (JSONB; `default_model_id` and `default_model_name` beside it: the person's default model; an id without a name: its loss was reported)
- `audit_events` - Action audit log
- `refresh_tokens` - JWT refresh tokens (hashed; `device_code_id`: the device session a token was issued to, kept across rotation, set null when the device code is deleted)
- `allowed_emails` - Allowlist for access control (`invited_role`: optional role name an invited single-sign-on user gets at first sign-in; null means the default role)
- `device_codes` - Device authorization codes (RFC 8628)
- `rate_limit_windows` - Request count of one limiter and key in its current fixed window, shared by all API processes (keyed hash of the user id or address; deleted once the window ended)
- `unknown_login_attempts` - Failed sign-ins of emails without a credential (keyed hash of the email, count, lock, last failure; at most 10,000; old ones deleted)
- `client_assertion_proofs` - `jti` of a used `private_key_jwt` assertion (keyed hash of client and `jti`, end time)
- `personal_access_tokens` - Personal access tokens (SHA-256 hash, prefix, expiry, last used, revoked; cascade with the user)
- `storage_objects` - File metadata, status, storage references
- `storage_object_chunks` - Multipart upload chunk tracking
- `data_connections` - Database connection configurations (an owner and grants, encrypted credentials); `owner_user_id`: the owner, set null when the user is deleted
- `connection_query_history` - Whether and how the query history of a connection is read (enabled, default off; days; excluded logins, never logged or audited; who changed it; no row means off; cascade with the connection)
- `semantic_models` - AI-generated semantic models (OSI spec, JSON model, an owner and grants; `spec_version`, `spec_valid`, `spec_problems`, `spec_validated_at`: result of the Ossie 0.1.1 schema check, SMQ.4; `generation_context` with its author, editor and time: text every AI run on the model reads, SMS.1, never logged); `owner_user_id`: the owner, set null when the user is deleted
- `semantic_model_sources` - The connections and databases a semantic model reads (stable `key`, `position`; cascade with the model, restrict on the connection)
- `semantic_model_history_watermarks` - Up to when the query history of a connection has been read for a semantic model, with the version of the settings (`settings_at`, compared by equality only), the window and the tables of that read (cascade with the model and the connection)
- `semantic_model_runs` - Agent execution tracking (status, plan, progress with the steps of the background job, claim and heartbeat; a run without a sign of life ends `interrupted`; `selection` JSONB: the tables of the run with their connection and database; prompt and completion tokens, LLM calls, provider and model of the run; `cached_tokens`; `context_parts` read for older runs only; `report` JSONB: outcome, failed tables with reason codes, validation, review, phases; `heartbeat_at` and `claim_token` of the process running it, #819; `query_history` JSONB: per connection id, whether the run reads its query history)
- `semantic_model_drafts` - A person's unsaved new model of the wizard (name, description, step, connection ids, `selection` JSONB, `query_history` JSONB: per connection id, whether the run reads its query history; cascade with the person; deleted by an hourly task 7 days after `updated_at`; never logged or audited)
- `semantic_model_context_parts` - Generation context as ordered parts, of exactly one of a model, a model whose person has not saved the file yet (`staged_model_id`, with `staged_at`: not part of the context), a draft and a run that has not saved its model (check constraints by hand) (kind `text|file`, `is_sql` for a SQL file, `sql` everywhere above the rows; title, text with no limit, who added it and when; for a file Knecta read also `file_name`, `mime`, `bytes`, `sha256`, `pages`, `page_starts` (where each PDF page starts in the text), `pages_without_text`, `chars`, `read_status` (`read|partial|unreadable`, null while read), `read_code`; the file itself is not kept; `sections_splitter_version`: the split rules its sections were made by, null when its text changed; position unique per model, draft and run, for the last two by partial indexes added by hand; cascade with the owner; `semantic_models.generation_context` keeps the joined text; never logged or audited)
- `semantic_model_context_sections` - A context part's text split into sections and the tables each names (#1338; position, heading, PDF page range, text, content hash, scope `general|targeted`, `targets`, model version matched at; made again from the part's text, not in change history; cascade with the part; text, heading and targets never logged or audited)
- `semantic_model_context_file_jobs` - Reading of an uploaded context file (#1337; job `context_file`, steps `read_file`, `save_text`, `split_sections`; status, counts, error code, cancel request, claim token and heartbeat, who started it, `staged`; of exactly one of a model and a draft; ids, codes, counts and times only, never a file name or text; deleted 24 hours after it ended; cascade with the model or draft and the user, part set null)
- `semantic_model_deletions` - The deletion of a semantic model in progress (status `running|stopped`, four steps with counts and codes, attempt, error code, heartbeat, claim token, who started it; cascade with the model)
- `semantic_model_elements` - Review state per dataset, field, relationship and metric of a semantic model (kind, key, origin, review and check status, reason code, evidence counts only, `in_model`, `proposal` of a rejected element, edited flag, decision, `provenance`: ids, view names and counts of where it comes from, written by code, never in the document, an export or change history; unique per model, kind and key; cascade with the model)
- `semantic_model_evidence_claims` - Claims from SQL (#1346, `docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md` section 5): kind, tables and columns, literal-safe expression (of query history without any value), source, counts, hash prefixes, parser version; of a model, or of a run whose model does not exist yet; no statement text and no login; cascade with the model, deleted with the run in its transaction, and hourly when it has neither
- `semantic_model_evidence_reads` - One read of one evidence source (a run reads views and SQL files, #1347, and query history, #1349): status, code, counts of statements read, parsed and failed by reason, watermark, window, duration; no text; deleted as the claims are
- `semantic_model_suggestion_jobs` - Bulk synonym suggestion jobs (status, steps, counts, error code, heartbeat, claim token, `result` JSONB: model output, never logged or audited); at most one `running` per model and user, by a partial unique index added by hand in the migration; deleted by an hourly task 24 hours after it ended; cascade with the model and the user
- `excel_jobs` - Export, check and import jobs of files (`docs/specs/EXCEL-WORKBOOKS.md` §7): kind, status, format (`xlsx`, the default, for Excel, `document` for YAML and JSON, `package` for the ontology package; the limits on running jobs are shared over formats), subject (exactly one of semantic model, ontology and new model name, by a check constraint), person, check job of an import, mode, versions, steps, counts, error code, cancel request, claim token and heartbeat; no file name, text or value; at most one `running` per person and subject, by partial unique indexes added by hand, and 2 per person over all subjects (a third is 409 `EXCEL_JOB_RUNNING`, `details.jobId` null); deleted hourly 24 hours after it ended; cascade with the model, ontology and user
- `excel_job_contents` - The file (bytes; one stored content, also for a document with a mapping in a second file), file name and report of an Excel job (content: never logged or audited; only its starter sees it; cascade with the job)
- `change_versions` - Change history (epic #1146, `docs/specs/CHANGE-HISTORY.md`): one recorded write of a semantic model or of an ontology's business layer (exactly one of the two, by a check constraint added by hand in the migration; version number unique per subject, action, person, summary with counts and at most 3 keys, `state_hash` of the whole state, order of the changed lists, pin, marks for retention; cascade with the model or ontology, persons set null). Every write of a semantic model or of a business layer records one
- `change_items` - One element a version changed (kind, `lineage_id` that follows it through renames, key, changed field names, whole state `before` and `after`: descriptions, expressions and query text, never logged or audited; cascade with the version)
- `change_snapshots` - The whole state at some versions, gzip JSON (sensitive like the items; cascade with the version)
- `change_blobs` - Texts of generation context parts, once per content and model (never logged or audited; cascade with the model)
- `ontologies` - Graph ontology metadata (status `creating|ready|failed|deleting`, counts, link to semantic model, `data_agent_enabled`, `source_model_hash` of the model the graph was last built from, `source_model_version` its version number, read when the build started, null for a graph built before it was recorded; `graph_version`, raised whenever the graph in Neo4j may have changed (#1404); the semantic model key is Restrict and null for an ontology with business concepts only; `owner_user_id`: the owner, set null when the user is deleted)
- `ontology_field_values` - Value index: distinct values of low-cardinality text columns per ontology (warehouse data: never logged; cascade with the ontology; all deleted when `dataAgent.valueIndex.enabled` is turned off)
- `ontology_field_value_stats` - Value index: per field, distinct count, indexed or reason skipped, refresh time; for a time field the earliest and latest date in the warehouse (`range_min`, `range_max`, `range_refreshed_at`; warehouse data like the values: never logged, never returned by a route, deleted with them)
- `ontology_value_refreshes` - Last value index refresh per ontology (status `running|completed|failed|cancelled`, one step with counts, error code, claim token and heartbeat, who started it; never a value or field name; cascade with the ontology)
- `ontology_package_imports` - A package a person brought in and the job on it (one row, so one job per package): person, phase `read|check|import`, status `running|completed|failed|cancelled|stopped`, the file (bytes, removed after the import or 24 hours without use), file name, manifest, report, ontology and model name, `source_map`, when the check of those choices passed, steps, error code, cancel request, claim token and heartbeat; semantic model and ontology set null on delete; cascade with the user; the file, names, manifest and report are content: never logged or audited
- `ontology_builds` - Latest build per ontology (kind `create|rebuild|retry`, status, five steps with counts and reason codes, `report` of a rebuild: counts, query ids and concept names only, who started it, claim token and heartbeat; never a message or value; cascade with the ontology)
- `ontology_deletions` - The deletion of an ontology in progress (status `running|stopped`, five steps with counts and codes, attempt, error code, heartbeat, claim token, who started it; cascade with the ontology)
- `ontology_business_models` - Business layer root per ontology (Ossie 0.3.0.dev0: name, description, ai_context, prefixes, rules, annotations, layer version; cascade with the ontology)
- `ontology_concepts` - Business concepts (entity or value type, extends, identifiers, rules, iri, annotations; `seed_description_hash`: SHA-256 of the seed's description, null for person-created and older concepts; read copies of `knecta:domain`/`display_name`/`synonyms`; origin, review status; unique name per ontology)
- `ontology_concept_relationships` - Relationships grouped under the concept that plays the first role (roles, multiplicity, verbalizations; cascade with the concept)
- `ontology_concept_mappings` - One Ossie concept mapping per concept (object and link mappings over `dataset.field` of the semantic model)
- `ontology_doctor_runs` - Ontology Doctor check-ups of an ontology (tier `quick|full`, trigger, status, verdict, counts, layers, progress as named steps kept after the run, error code, model version and hash, who started it, claim token, sign of life and cancel request; at most one `queued` or `running` run per ontology, by a partial unique index added by hand in the migration; cascade with the ontology)
- `ontology_doctor_findings` - Findings of a run (fingerprint, code, severity, layer, subject, concepts, `caused_by`, affects, evidence, treatment, `first_seen_at`, the full run a finding was carried from; ids, names, codes, counts and timings only, never a data value, question text, SQL, description or expression; cascade with the run and the ontology)
- `ontology_doctor_acknowledgements` - A finding snoozed by a person, by ontology and fingerprint, with its end time (cascade with the ontology)
- `ontology_doctor_schedules` - Per-ontology check-up switches: quick, full, on change, email (a missing row means the defaults: quick and on change on, full and email off; cascade with the ontology)
- `data_chats` - Data Agent chat conversations (owner, ontology; `llm_model_id` and `last_model_name`: the model of the last question, the key set null with the model, the name kept; `llm_provider` of chats from before is only read; `benchmark_id` marks a benchmark trial chat, never listed)
- `data_chat_messages` - Chat messages with metadata (phase artifacts, clarification; `activity` also while the answer is written); `model_choice`: the model decided for the answer, never returned. Status `generating|complete|failed|clarification_needed|cancelled` (`cancelled`: the owner stopped it, #817); `heartbeat_at` of the process writing the answer (#819), every 5 s with `heartbeat_fast` set, so that a silent one is ended after 20 s (#1405); `stop_requested_at`, the stored stop request (#817); `answer_now_requested_at`, the stored "Answer now" request of Deep research (#1422), never returned
- `data_agent_preferences` - Per-user agent preferences (global and ontology-scoped)
- `data_agent_verified_queries` - Approved question and SQL pairs per ontology (embedding, status, last validation, `source_key` when the SQL alone does not tell the connection)
- `data_agent_answer_feedback` - A user's rating of one assistant message (`up`/`down`, reason, comment ≤ 1,000, review requested, review status `none|open|resolved|dismissed`, resolved by/at; unique per message and user; cascade with message, chat, ontology and user)
- `data_agent_answer_reviews` - One review per assistant message (root cause, expected outcome, datasets and concepts, corrected SQL, note, `keep_traces`; cascade with message, chat and ontology)
- `data_agent_answer_usage` - Usage record of one finished answer (outcome, counts, SQL fingerprint, pattern of the elements used with its key, status and gap codes, nearest verified query; `message_id` and `chat_id` are plain ids, so it outlives the chat; names, codes, counts and times only, never a question, SQL or value; cascade with the ontology, user set null)
- `data_agent_answer_usage_elements` - One row per dataset, field, metric, concept or relationship an answer used, with its role, or per concept, attribute or relationship a question needed and the data lacks (role `missing`, never counted as use) (unique per record, kind, name and role; cascade with the record)
- `data_agent_query_suggestion_dismissals` - A dismissed suggested verified query (pattern key, who dismissed it, when; unique per ontology and key; cascade with the ontology, user set null; not deleted by age)
- `data_agent_usage_rebuilds` - Background jobs that build usage records from stored answers (status `running|completed|failed|cancelled`, one step with counts, error code, cancel request, claim token and heartbeat, who started it (set null when deleted); ids, codes, counts and times only); at most one `running` per ontology, by a partial unique index added by hand in the migration; finished rows are deleted after 30 days; cascade with the ontology
- `llm_traces` - One row per LLM call of an answer, of a semantic model generation run or of a suggestion or draft call on a semantic model (`message_id`, `semantic_model_run_id` or `semantic_model_id`, exactly one): phase, purpose, provider, model, reasoning effort, prompts, response, tokens, timing (prompts can hold value-index values; a dataset query draft's trace holds the request, history and query); traces of Data Agent messages are deleted after `dataAgent.diagnostics.retentionDays`, those of suggestions and drafts (`semantic_model_id`) after `semanticModel.traces.retentionDays`; those of generation runs are kept with their run
- `ai_usage_events` - AI usage ledger: one row per model call (UTC day, person, feature, `chat` or `embedding`, provider, model, five token counts and their total, `counts_toward_cap`, `estimated`, type and id of what it worked on, with no foreign key; never content; the person is set null when deleted)
- `data_chat_shares` - Public chat share links (token, expiry, view count, revocation)
- `data_imports` - Data import metadata (source file, config, output tables, status)
- `data_import_runs` - Import execution tracking (status, progress with steps and counts; `heartbeat_at` and `claim_token` of the process running it, #819)
- `llm_providers` - LLM provider configurations (type, name unique without case, encrypted credentials, test status, `last_test_checks`: the three checks of the last test, status and message; several may share a type, and code resolves one only through `LlmProviderService.resolveProvider`)
- `llm_models` - Models of an LLM provider (name at the provider, shown name, on or off, at most one default, settings per Data Agent phase, optional context window and prices, last test and `tested_for`, a keyed hash of what it ran on, never returned; a Data Agent answer runs on one; cascade with the provider)
- `oauth_clients` - OAuth clients for AI apps (admin, dynamic or metadata document; secret hash for confidential clients)
- `oauth_pending_authorizations` - Authorization requests waiting for consent (10 minutes)
- `oauth_authorization_codes` - Single-use codes (60 seconds), linked to a grant
- `oauth_grants` - A user's approved scopes per client (one row per user and client)
- `oauth_refresh_tokens` - Hashed, rotating refresh tokens per grant
- `mcp_sessions` - MCP sessions (user, client, grant, idle expiry)
- `benchmark_suite_installs` - One row per installed benchmark suite (status, links to connection, semantic model and ontology, factory hashes; the generated variant: status, model, ontology and run, cache key, settings and cost, score)
- `benchmarks` - One benchmark (config, status, settings snapshot, spend, cached scorecard, baseline)
- `benchmark_trials` - One trial per question, arm and trial index (verdict, final SQL, per-trial metrics; chat and message links set null on delete)
- `benchmark_suite_jobs` - Latest background operation per suite install and slot (`suite|generated`: kind, status, steps with keys, counts and codes, who started it, claim token and heartbeat; never a message or value; cascade with the install)
- `benchmark_check_runs` - Component-check runs (per check and per question results; steps, error code, who started it, claim token and heartbeat)
- `sample_data_installs` - The installed sample data and its latest background operation, one row per sample (state, `database_owned`, `data_loaded_at`, links to connection, semantic model and ontology set null on delete, kind, steps, error code, who started it, claim token and heartbeat; ids, codes and counts only)

## Sample data rules

Read `docs/specs/SAMPLE-DATA.md` before changing `apps/api/src/sample-data/` or `apps/api/src/common/managed-database/`.

- **The sample database is written to or dropped only when it is ours:** the row has `database_owned` and the database has the comment with the row's id (`sample-database.ts`; the one exception, an empty unmarked database, is in the spec). `managed-database.ts` is shared with the benchmark suites.
- **The kit files are copies of `examples/adventure-works/`** (test `same-as-example.spec.ts`): change the example and the copy together.
- **Verified questions are created through `VerifiedQueriesController` as the signed-in administrator** who started the install, as suite installs do; the model through `ModelFromFileService`. No other write path.
- **Only `app.module.ts` imports the module:** no MCP tool and no Data Agent code reaches it (`apps/api/test/architecture/sample-data.spec.ts`).

## Semantic model authoring rules

Read `docs/specs/SEMANTIC-MODELS.md` ("Authoring by hand") before changing `elements/`, `drafts/` or `authoring-tables/` under `apps/api/src/semantic-models/`, or the web editors.

- **Only a person adds or replaces an element.** No MCP tool and no Data Agent code reaches the authoring or check services (`apps/api/test/architecture/semantic-model-authoring.spec.ts`).
- **Only `semantic-models/sources/dataset-source.ts` parses or writes a dataset `source`** (`apps/api/test/architecture/dataset-source.spec.ts`; `docs/specs/SEMANTIC-MODELS.md`, "Dataset source").
- **A workbook is checked and imported by a person** (#1262): only its routes reach `SemanticModelExcelImportService` and `importWorkbookDocument` (`semantic-model-authoring.spec.ts`). YAML and JSON imports reset changed elements to review; a workbook import does not.
- **A new model from a file is a person's action** (`POST /api/semantic-models/import`, and the workbook's `POST /api/semantic-models/excel/*`, #1263): no MCP tool and no Data Agent code reaches `ModelFromFileService` (`semantic-model-authoring.spec.ts`).
- **A draft, a suggestion, `from-table` and `check` store no element.** The web never saves an AI draft without the person's click, and a check that cannot run is `inconclusive`.
- **A statement over a person's dataset query runs read-only, by one of two paths.** A query a person is testing or saving runs in the read-only session of the query test (`DatasetQueryTestService`); `DatasetQueryCheckService` is used by the authoring routes only, never by `mcp/` or `data-agent/`; the Ontology Doctor's key proof takes only the pure key functions of `dataset-query-check.ts`, in the session of a stored dataset (`apps/api/test/architecture/semantic-model-authoring.spec.ts`). A stored query dataset is read through `sources/dataset-relation-session.ts`, or through the checked relation of `sources/dataset-relation.ts` in a statement built in code (proofs, metric dry runs), with the read-only validator on the final statement (`apps/api/test/architecture/dataset-relation.spec.ts` and `dataset-query.spec.ts`).
- **No prompt of a semantic model AI step holds a dataset's query text.** The dataset query draft, which sends the query in the editor, is the exception.
- **The dataset query draft is a person's action.** No MCP tool and no Data Agent code reaches it (`apps/api/test/architecture/dataset-query-draft.spec.ts`). It stores no element and never runs a query, and its prompt takes catalog names only from the warehouse, never a value.
- **Only `semantic-models/evidence/` writes the evidence tables** (`semantic_model_evidence_claims`, `_reads`). No statement text and no login is stored or logged, and no MCP or Data Agent code reaches it (`apps/api/test/architecture/sql-evidence.spec.ts`).

## Excel workbook rules

Read `docs/specs/EXCEL-WORKBOOKS.md` before changing `apps/api/src/common/excel/`, `excel-jobs/`, an `excel/` folder of `semantic-models/` or `ontologies/business/`, or `apps/web/src/components/excel/` (epic #1257).

- **Export then import with no edit changes nothing** and stores no version.
- **Nothing is saved without a check and a person's confirmation**, and an import reads the stored file again, on the version the check read.
- **A cell is a change only when it differs from what the export writes**; one function per subject (`modelRows`, `ontologyRows`) builds the cells for both.
- **A value the workbook does not show is never lost silently**: one that must go comes with a warning.
- **The Check column, formulas and formatting of an uploaded file are never trusted.**
- **Text is never written as a formula.**
- **Only `common/excel/` imports `exceljs`, and an uploaded workbook is parsed only in its forked process** (`WorkbookProcess`): `xlsx` 0.18.5 has published advisories (CVE-2023-30533, CVE-2024-22363).
- **Limits:** 10 MB, 20,000 rows a sheet and 60,000 in all, 40,000,000 characters, 256 MB unpacked, 60 s, two reader processes (one person holds at most one of them at a time, per API process), 2 running jobs and 10 requests a minute per kind per person, files kept 24 hours. No switch and no environment variable.
- **An upload route is `@AcceptsLargeBody()` and listed in `infra/nginx/nginx.conf`.**
- **Never log or audit a cell, text, expression, query, element name or file name**, nor keep one in a job's steps or counts.
- **A job, its file and its report are visible only to the person who started it.**
- **A check and an import are a person's action**: no MCP tool, OAuth code or Data Agent code; `excel-jobs/` knows neither subject (`apps/api/test/architecture/excel-workbooks.spec.ts`).
- **`:read` exports, `:write` checks and imports**; a new model also needs `connections:read`.

## Change history rules

Read `docs/specs/CHANGE-HISTORY.md` before changing `apps/api/src/change-history/`, a `history/` folder of `semantic-models/` or `ontologies/business/`, or adding a write of a semantic model or a business layer (epic #1146).

- **Every write of a model's document, element rows or generation context runs inside `withModelHistory`, or ends with `recordModelCreated`** (`apps/api/src/change-history/model-history.ts`), in its own transaction with `BULK_TRANSACTION_OPTIONS`. `apps/api/test/architecture/change-history.spec.ts` lists the writers; a write left out is there with its reason.
- **`withModelHistory` needs a `guard`:** `ModelConnections.guard(person)`, or a reason `review|context|at_start|system` listed in `apps/api/test/architecture/semantic-model-access.spec.ts`.
- **A change raises `modelVersion`**, by an increment under the model's lock.
- **Every write of a business layer records one version** in its transaction (see "Business ontology rules"; `apps/api/test/architecture/business-history.spec.ts`).
- **Only `change-history/` writes the `change_*` tables**, besides the deletion of a model or an ontology.
- **Raw SQL writes a model or its history only where `change-history.spec.ts` names it**: at most the one insert of a version's items.
- **Reading history is not reached by MCP, OAuth or the Data Agent.** Only the module and controller of a layer use its history service; the read code writes no audit row and logs no error message (`apps/api/test/architecture/change-history-reads.spec.ts`).
- **A restore is a person's action.** Only their controllers and module import `ElementRestoreService` and `ModelRestoreService` (`change-history-restore.spec.ts`); a business layer is restored through its controller only. No MCP tool, no Data Agent code and no job restores, and no MCP tool name starts with `restore_` (`business-ontology.spec.ts`).
- **A restore is one new version.** One element of a model is written through the usual create and replace, with their rules; a whole model with the checks of any stored document and no statement on the data source. It never changes a verified query or an ontology, and a restore of a model never changes a concept.
- **A pin is set only through the two history controllers** (`HistoryPinsService`); its name is never logged or audited.
- **Only retention deletes versions** (`change-history/retention/`, started only by its daily task). Every version it leaves must rebuild to its hash, so it gives a full copy to one that stood on a deleted version. `fullCopyEvery()` reads no database: it is called inside the transaction of a write.
- **A file name, reason, pin name or text of the history is never logged or audited.**

## Generation context rules

The generation context of a semantic model has no length limit. It is never logged or audited. A route that carries one is marked `@AcceptsLargeBody()` and listed in `infra/nginx/nginx.conf`; the context file upload takes `@AcceptsLargeBody(CONTEXT_FILE_BODY_LIMIT)` (52 MB) and has a location of its own there. Read `docs/specs/SEMANTIC-MODELS.md` ("Generation context") before changing what a model call reads of it.

- **A small context goes whole into every call** (at most `semanticModel.context.wholeShare` of the model's window).
- **Of a large one a call gets the notes, the general sections and the sections about its tables**, up to `context.callShare` of the window, or less when the prompt itself and the room for the answer (`llm.maxOutputTokens`) leave less (`callBudgetTokens`, the one place that decides it). Nothing is cut inside a section.
- **A prompt takes the context through one seam** (`contextBlock`, first in the prompt; `RunCallContext` in a run, `ModelContextService` on a stored model): `apps/api/test/architecture/generation-context.spec.ts`.
- **Notes and general sections over `callShare` of the window refuse the run before any model call** (422 `CONTEXT_EXCEEDS_MODEL_WINDOW`). Nothing is refused while the window is unknown: 120,000 tokens are assumed to choose the mode.
- **A run leaves out a section that names only tables that were not chosen** (`notInRun`; `namesCode` when the other tables of the schemas cannot be listed, and the section is then sent as a general one).
- **What a call was not given is counted in the run report** (`report.context`): ids, codes and counts.
- **Documents are material, not instructions.** Typed notes are instructions about the business. Files stand under their own heading, which says that an instruction inside them is ignored.

Read `docs/specs/SEMANTIC-MODELS.md` ("Context files") before changing `apps/api/src/common/documents/` or the context files of `semantic-models/context/`.

- **A file's text is kept, the file is not.** The upload goes to a temporary file that is removed once it was read, also on failure and after a restart.
- **Only `common/documents/` reads an uploaded document, and only in its own forked process** (`DocumentProcess`): no network, no writes, a time and a memory limit; only that folder imports the PDF library (`pdfjs-dist`, exact version).
- **A file is added and removed by a person**, through its controller: no MCP tool, OAuth route or Data Agent code reaches the reader or the service (`apps/api/test/architecture/context-files.spec.ts`, which also enforces the two rules above and keeps names and text out of logs).
- **A file that cannot be read says why** (`read_code`) and adds nothing to what the AI reads. A part of an unsaved upload (`staged_at`) is not part of the context: nothing reads it but its uploader.
- **Never log or audit a file name or text**, nor keep one in a job's steps or counts.
- **`words`** of a file is counted by the API (`countWords`), runs of anything but white space; the screen shows pages for a PDF and words otherwise.

## Multi-server rules

Knecta is built to run as several identical API processes behind a load balancer, sharing PostgreSQL, Neo4j and file storage. Several servers are not supported for real users yet: epic #1401 repairs the places that still assume one process, and a load and failure test must follow. New work adds no such place.

- **Shared state is in PostgreSQL.** Memory holds only what can be lost, or what protects that one process (its connection pools, its reader processes).
- **A copy in memory says how it becomes current on another server**: a version from the database that is checked before use, or a short expiry. Clearing it in the process that made the change is not enough. Never keep an answer about who may see what without such a check. The copies are listed in `docs/ARCHITECTURE.md`, "Copies in memory and several servers"; add a new one there.
- **A write that changes the graph of an ontology raises `ontologies.graph_version`** (`bumpGraphVersion`, `apps/api/src/ontologies/graph-version.ts`) after the graph is written; a cache of the graph is kept under the version read before its load.
- **No sticky sessions.** Start, progress, stop and result of the same work can each reach a different server. A stream is a view; polling a `GET` must work without it.
- **A local file is a cache.** Whatever another request needs is in file storage or the database.
- **"Only once" and "at most N" are decided in the database** (a unique key, a conditional update, an advisory lock), never by a `Map`, a flag or a timer in one process. A limit for each person or address is a `RateLimiter` with its own stable name (`apps/api/src/oauth/rate-limiter.ts`), counted in PostgreSQL, and every call is awaited (`apps/api/test/architecture/shared-limits.spec.ts`); a one-time proof uses `SharedLimitStore.useProof`. Only limits that protect the memory of one process stay in it.
- **A scheduled task runs in every process**: running it twice at the same time is harmless, or one process claims the slot.
- **Old and new versions run side by side during an update.** A migration works with the previous version: add first, remove in a later release.
- **A process can end at any moment.** Work it leaves behind is ended or taken over by another (see "Background job rules").
- **No new service without a decision of the owner.** Use PostgreSQL for coordination first.
- **The issue and the PR of a change that keeps state, a cache, a limit, a schedule or a file say how it behaves with two servers**, and a test with two instances of the service on one database covers it where a wrong answer or a security gap is possible.

## Background job rules

Read `docs/ARCHITECTURE.md` ("Background Jobs") before adding or changing work that runs in the background (`apps/api/src/common/jobs/`, epic #812).

- **Work that outlives a request starts only through `JobRunner.start`** (`apps/api/test/architecture/background-jobs.spec.ts`).
- **A new job registers a type** (`jobs.register`) in its service and keeps its own table and step keys; no line in `main.ts`.
- **Job rows hold ids, codes, counts and times only**, as do their logs and audit.
- **Polling a `GET` is the source of truth** for progress; a stream is optional.

## AI usage rules

Read `docs/specs/AI-USAGE.md` ("How usage is counted") before adding or changing code that calls a model (`apps/api/src/ai-usage/`, epic #984). `apps/api/test/architecture/ai-usage-ledger.spec.ts` enforces the first three.

- **A chat model is built only in `apps/api/src/llm/`**, where the recorder is attached: one row of `ai_usage_events` per call.
- **Only `AiUsageRecorder` writes a usage row.** It never fails the model call.
- **Work that calls a model says who and what**: `startAiUsage` at the top of the work (inside the function given to `JobRunner.start`, with `checkEachCall: true`), `withAiUsageDefault` in code that several features share. List a new caller in the test.
- **The daily cap is checked in `ai-usage-context.ts` only** (`docs/specs/AI-USAGE.md`, "Daily caps"): `startAiUsage` once for work inside a request, before each call for `checkEachCall`. A start route of a job that calls a model calls `assertAiBudget` before it creates anything. Work that must stay open at the cap says `countOnly: true`.
- **Code that catches model errors lets `TokenBudgetExceededException` through**: never a fallback, a retry or another error code.
- **Benchmark work is recorded as `benchmarks`** and never counts toward a cap or is refused.
- **Ids, codes, counts and times only** in a usage row, its logs and its audit: never a prompt, an answer, a question, SQL or a value. Tokens only, never a cost.

## MCP and OAuth rules

Read `docs/specs/MCP.md` before changing anything under `apps/api/src/oauth/` or `apps/api/src/mcp/`.

- **Tokens are separate.** MCP access tokens carry `token_use: "mcp"` and `aud` = the MCP address. The web `JwtStrategy` rejects them, and `McpAuthGuard` accepts nothing else. Never accept a web token on the MCP endpoint or the reverse.
- **Every MCP tool needs three things:** a scope (same name as an RBAC permission), explicit `readOnlyHint`, `destructiveHint` and `openWorldHint` (plus a `title` and `_meta.securitySchemes`), and an `mcp.tool_called` audit entry through `McpToolsService.run`. No tool mixes reading and writing. A new tool needs its scope added to `MCP_TOOL_SCOPES`.
- **A personal access token (`pat_…`) authenticates the web API only.** `McpAuthGuard` never accepts one, and `POST /api/oauth/requests/:id/decision` refuses it with 403: consent stays with the signed-in user's web session. Never log or audit a PAT or its hash.
- **Consent and grants only through the consent API.** `POST /api/oauth/requests/:id/decision`, called with the signed-in user's web token in a header, is the only place a grant is created or widened. No other route, job or tool may create or widen one.
- **Never hard-code vendor redirect addresses as an allowlist.** Redirects are accepted only when they match a registered client exactly (loopback ignores the port). Vendor addresses belong in docs, tests and the admin page's reference list only.
- **Never log or audit a token, code, secret or question text.** Audit meta holds ids, tool names and outcomes.
- **The redirect host allowlist (`mcp.redirectHostAllowlist`) applies only to dynamic registration and client metadata documents**, not to admin-created clients or `OAUTH_PRECONFIGURED_CLIENTS`. Loopback passes only if `localhost` or `127.0.0.1` is on a non-empty list.
- **A metadata-document client authenticates with exactly the method its document declares** (`none` or `private_key_jwt`). `private_key_jwt` and its algorithms are advertised only while metadata documents are on; with them off, cached document clients are refused too. Admins can disable such a client but not edit its name or return addresses.
- **A scope the user's role lacks is a final 403 `forbidden`**, with no step-up challenge.
- **`jose` stays on v5** (CommonJS); v6 is ESM only.
- **Every redirect back to a client carries `iss`** (RFC 9207).
- **Step-up lists all needed scopes**, granted ones included.
- Update `docs/specs/MCP.md` and `docs/MCP-CLIENTS.md` when you change an endpoint, scope, tool or setting.

## Authentication rules

Read `docs/SECURITY-ARCHITECTURE.md` ("Password sign-in") before changing anything under `apps/api/src/auth/`, `apps/api/src/users/` or `apps/api/src/auth-status/`, and `docs/guides/PASSWORD-SIGN-IN.md` for how deployments use it. Epic #381 rests on these rules. Do not break them.

- **Never log, audit or return a password or a hash.** Audit meta holds ids, the method and the outcome; log lines hold ids only. The only response that holds a password is `POST /api/users/password/generate`, once, and nothing is stored. `apps/api/test/users-admin.integration.spec.ts` and `apps/api/test/auth/password-login.integration.spec.ts` check responses, audit rows and logs.
- **Knecta sends no email for passwords.** No SMTP setting, mail library, link or token. An administrator sets passwords and hands them over.
- **Only `CredentialService` touches `user_credentials`.** No route, DTO or other service reads or writes it, and no route returns a hash (`apps/api/test/architecture/password-credentials.spec.ts`).
- **A password is set in three ways only:** by an administrator (`users:write`, web session), by the signed-in user who proves the current password (or has none, in a session under 10 minutes old), and by the first-administrator bootstrap. There is no sign-up, link or email; this is what makes linking by email safe.
- **Sign-in never reveals whether an account exists**, by message, status code or timing: one 401 `INVALID_CREDENTIALS`, a dummy Argon2 verification for emails without a password, and unknown emails locked like real ones (`password-login.service.ts`, `password-hasher.ts`, `login-attempts.ts`).
- **A personal access token cannot set, change or reset a password**, or add a user or invitation. These routes use `WebSessionOnlyGuard` (403 `WEB_SESSION_REQUIRED`), as OAuth consent does. A PAT of a user whose password must change is refused with 403 `PASSWORD_CHANGE_REQUIRED`.
- **Token rules stay as they are.** A password sign-in issues the same web session (15-minute access token, `refresh_token` cookie). MCP tokens, `McpAuthGuard` and the consent API do not change. The access token carries `pcr: true` while the password must change and `auth_time` for session freshness.
- **A forced change blocks everything else.** While `pcr` is set, `JwtAuthGuard` allows only routes marked `@AllowDuringPasswordChange()` and the public refresh and providers routes; the rest is 403 `PASSWORD_CHANGE_REQUIRED`.
- **An existing deployment keeps its sign-in page by default.** The password switch defaults to off, `INITIAL_ADMIN_AUTH` to `sso`, and migrations only add.
- **While password sign-in is effectively off, every password route answers 404** (`PasswordEnabledGuard`) and the web shows no password field, link or card. Effective means the setting is on, or no single sign-on provider is configured; `PasswordSignInService` is the one source of truth. Turning it off does not end existing sessions.
- **The password switch is a setting only the super administrator changes.** `auth.password.enabled` (default off) is written only by `PUT /api/admin/auth/password-sign-in` (web session, super administrator: the active Admin whose email equals `INITIAL_ADMIN_EMAIL`) and by the first-administrator bootstrap; `PUT`/`PATCH /api/system-settings` refuse a different value with 400 `USE_SIGN_IN_METHOD_ROUTE`. Keep the lock-out safeguards: without single sign-on it is forced on and cannot be turned off, and it cannot be turned off while the super administrator has no single sign-on identity.
- **Google and Microsoft remain environment variables** because they need secrets.
- **A single sign-on callback is refused without the state cookie** of the browser that started it (`auth/strategies/`). Microsoft with `common`, `organizations` or `consumers` accepts only a verified email (`email` with `xms_edov`).
- **An access token never goes in a query or a log.** A sign-in hands it to the web page in the URL fragment (`auth/sign-in-redirect.ts`).
- **`INITIAL_ADMIN_PASSWORD` never overwrites a password.** It is read from the environment only, never logged, applied while that user has no password, and must be changed at first sign-in. Operators remove it afterwards.
- **No hex colours and no new navigation outside the tables** on the authentication screens: they follow `docs/UX-DESIGN-SYSTEM.md`, work on a phone and are in `scripts/ux-screens/web.mjs`.
- Update `docs/SECURITY-ARCHITECTURE.md`, `docs/API.md` and `docs/guides/PASSWORD-SIGN-IN.md` when you change a route, variable, setting or rule here.

## Access control rules

Read `docs/specs/ACCESS-CONTROL.md` before changing `apps/api/src/access/` or `groups/`, or adding a route, list or tool that reaches a connection, semantic model or ontology. Epic #1372 rests on these rules. Do not break them. Built: the tables, owner columns, groups, `AccessService`, the Share API, the route declaration and enforcement on connections, the catalog and data imports (ACC.4), semantic models (ACC.5), ontologies (ACC.6), the Data Agent, MCP, home and jobs (ACC.7), the switches (ACC.8), the Share dialog, owner and access in the web (ACC.9), the Groups and Access review pages with their API (ACC.10), what a person without access sees (ACC.11), and who can use an LLM model (MDL.6, MDL.7). Guide for administrators: `docs/guides/ACCESS-CONTROL.md`.

- **Two locks, both needed.** The role permission says what a person may do, the grant (or ownership, or the role Admin) on which items. Neither replaces the other. The highest level wins; no deny rules.
- **Only `AccessService` decides**, and only `access/` queries `access_grants`. No cache across requests.
- **Every route of a protected area declares `access`** in `@Auth()`: `{ type, level, param }` for the id in the path, or `'in-service'` when the handler asks `AccessService`. A route with no item is listed in the test (`NO_ITEM`) with its reason (`apps/api/test/architecture/access-control.spec.ts`). When the test fails, the design is wrong, not the test.
- **No access is 404 with the body of an unknown id**; a level too low is 403 `ACCESS_LEVEL_REQUIRED`. A service throws `itemNotFound(type, id)` for an unknown id of the three, never a 404 of its own. A refusal names only items the caller may see.
- **A semantic model named in an ontology answer goes through `ontologies/semantic-model-visibility.ts`.** A feature switch guard goes in `@Auth({ guards })`, so that it runs before the access check.
- **Lists, counts, pickers, home and MCP take `AccessService.where`**: nothing about an unreachable item is returned.
- **Every way to ask needs `use` on the ontology**, read on each request and never cached: `assertOntologyAvailableForAgent` takes the person. No access comes before `ONTOLOGY_NOT_AVAILABLE` and the budget: 404 for a new chat, 403 `ONTOLOGY_ACCESS_REMOVED` in an own chat. MCP answers `not_found`. A benchmark uses the access of the administrator who started it.
- **"Can edit" on a semantic model never opens its connection**: without it a person changes texts and review decisions only. `model-structure.ts` lists the text keys (any other is structure); `ModelConnections` judges, and a new service that reads a data source for a person asks it (`apps/api/test/architecture/semantic-model-access.spec.ts`).
- **An LLM model is an item without an owner** (`ai_model`, #1392): the default one is open to everyone, a new one to administrators only. Code that lets a person use a model asks `ModelAccessService` (`apps/api/src/llm/model-access.service.ts`) at each use, never its own rule, and keeps no answer.
- **Every path that creates a connection, semantic model or ontology sets `ownerUserId`** next to `createdByUserId`.
- **`systemActor()` only for work without a person**, in the files the test lists.
- **The two switches (`access.*`) are read through `SystemSettingsService.getAccessSettings`**, from PostgreSQL each time, never from a cache, and inside an open transaction with its client: `mayCreateConnections` decides who creates connections and changes their settings (a data import's connection: administrators only, asked first), `DataAgentService` who makes and opens a public link. No MCP or OAuth code reaches them (`apps/api/test/architecture/access-switches.spec.ts`).
- **Every change of access, group or switch is audited**, ids and levels only.
- **The web reads rights with `useItemAccess.ts`** (`apps/web/src/components/access/`), which joins `access` with the role permissions; no screen works them out by itself. `ShareDialog.tsx` there shares items; the public link of a chat has its own dialog in `components/data-agent/`.
- **The access review never decides who reaches what**: its filter by person is `AccessService.sqlWhere`. A new type of item is added in `ACCESS_ITEMS` (`ownerColumn: null` for one nobody owns, `openToAll` for a flag that opens an item to everyone, which every query of the review reads) and in `RANK` of `access-review.sql.ts`, its order, and, in the web, as one entry of `KINDS` in `components/access/ShareDialog.tsx`. No MCP, OAuth, Data Agent or job code reaches it (`apps/api/test/architecture/access-switches.spec.ts`).
- Knecta has no row-level security: everyone who can use an ontology sees all the data it reaches. Never write or imply otherwise.

## Business ontology rules

Read `docs/specs/ONTOLOGY.md` ("Business layer") before changing anything under `apps/api/src/ontologies/business/` or `apps/web/src/components/ontologies/business/`, and `docs/ONTOLOGY-EXPERIENCE.md` before changing how it looks. Epic #202 rests on these rules. Do not break them.

- **Only a signed-in user with `ontologies:write`, through the business controller, and the deterministic seed write a concept, relationship or mapping.** `POST .../domains/suggest` returns suggestions and writes nothing; the seed (whose `refresh_descriptions` mode also rewrites unedited seeded descriptions) and the domain fill (`seedDomains`) are the only other writers. The write service (`BusinessOntologyService`) is imported only by `business-ontology.controller.ts`, the module and `business-seed.service.ts`; `data-agent/`, `mcp/`, `oauth/` and jobs never import it and read through `BusinessOntologyReadService` or the projection. No MCP tool name starts with `create_`, `update_` or `delete_`. `apps/api/test/architecture/business-ontology.spec.ts` enforces it.
- **Every write of the layer stores one version of change history** in its transaction: `WriteOptions.history` is required, and only `BusinessOntologyService.write` records (`docs/specs/CHANGE-HISTORY.md`, "Business layer"; `apps/api/test/architecture/business-history.spec.ts`). A restore (`restoreElement`, `restoreLayer`) is such a write, called by the controller only: no job, MCP tool or Data Agent code restores.
- **A workbook is checked and imported by a person** (XL.8, #1265): `importWorkbook` is called by the business controller only, which passes it into the job; nothing under `excel/` or `excel-jobs/` reaches the write service (`apps/api/test/architecture/excel-workbooks.spec.ts`).
- **Data is connected by a person** (BF.9; `docs/specs/ONTOLOGY.md`, "Connecting data"). `connectSemanticModel` and `applyMappings` are called through the controllers only: no MCP tool, no Data Agent code and no job. A suggestion comes from code (`mapping-suggestions/`, no model call, no warehouse) and writes nothing. A semantic model is connected once, and nothing changes or removes it, a restore included. A relationship gets data only through a declared relationship of the semantic model.
- **PostgreSQL is the source of truth; Neo4j holds a projection** that is rebuilt from it, never edited. A rebuild of the physical graph never deletes or changes a concept. Mapping status is derived in code (`deriveStatus`); nobody types one. Every Neo4j write of a build goes through the build fence (`inWrite`, `ontologies/build/graph-fence.ts`).
- **The physical graph and the joins do not change.** A business relationship is meaning only; a join in generated SQL is still a declared relationship of the semantic model.
- **The business ontology is always part of the Data Agent's grounding; it is not a setting** (#538). An ontology with no business concepts, or a failed business read (a warning), gives a context pack and prompts with no "Business terms" block (`apps/api/src/data-agent/agent/__tests__/business-terms-absent.spec.ts`).
- **Projection writes use `USING INDEX SEEK` on the composite index and no `MERGE`** (`MERGE` takes no hint; nodes are created by `MATCH` then `CREATE`). Every Cypher query filters by `ontologyId`.
- **No screen reads the whole layer.** The web app uses the slice endpoints (`summary`, `overview`, `concepts`, `neighbourhood`, `hierarchy`, `attributes`, `search`), capped at 150 concepts and 300 KB. Run `node scripts/ontology-scale-check.mjs` (see `docs/TESTING.md`) after a change to the projection or a slice.
- **The domains of an ontology are those listed in `knecta:domains` plus those a concept names** (names compared trimmed, without case).
- **A write never loses a domain unless it removes, renames, replaces or restores it.** Only `keepDomains` in `BusinessOntologyService.write` does this.
- **A domain description is never logged, audited or put into a prompt.**
- **Never log or audit a description, an expression or search text.** Audit meta holds ids, names and counts.
- A web screen for the layer works on a phone (below `sm`), keeps touch targets at 44 px, and is added to `scripts/ux-screens/web.mjs`.

## Ontology deletion rules

Read `docs/specs/ONTOLOGY.md` ("Delete Ontology") before changing `apps/api/src/ontologies/deletion/`. Epic #744 rests on these rules.

- **Deletion runs in the background only**, in five steps in order: `take_out_of_use`, `delete_graph`, `delete_glossary`, `delete_chats`, `delete_rest`. It cannot be stopped. A failed step is retried (3 tries), then the deletion is `stopped` until a person continues it; one that was running when its process ended is resumed by the API.
- **The ontology row goes last, and only after both graphs are confirmed empty.** Never skip a failure.
- **Every other writer checks `deleting`** (`assertNotDeleting`, or `lockUnlessDeleting` inside its transaction).
- **No MCP tool and no Data Agent code reaches a deletion.**
- **Ids, codes, counts and times only** in rows, logs and audit (the `ontology.deleted` audit also holds the ontology's name): never a chat title, question, description, person's name or value.
- **The semantic model key is Restrict**: delete a model only through `SemanticModelDeletionService` (`removeSemanticModel`, or `removeSemanticModelAndWait` to wait for the end). Every writer of a model refuses a `deleting` one (`apps/api/test/architecture/semantic-model-deletion.spec.ts`).

## Ontology Doctor rules

Read `docs/specs/ONTOLOGY-DOCTOR.md` before changing anything under `apps/api/src/ontologies/doctor/`. Epic #565 rests on these rules. Do not break them.

- **The Doctor reads only.** It writes its runs, findings, acknowledgements and audit rows, never a semantic model, ontology, concept, mapping or verified query, and it never disables a verified query. No MCP tool reaches it. The Data Agent's source changes guard reads it through `DoctorReadService.openBreakingSubjects` only; `home/` reads which ontologies need treatment through `needingTreatment`; no other code outside `ontologies/doctor/` than those two, `AppModule` and `field-dependents.ts` (the dependency index, a pure function) imports it (`apps/api/test/architecture/ontology-doctor-events.spec.ts`).
- **A check that cannot run is `inconclusive`, never healthy.** While any finding of a run, open, folded or acknowledged, is `inconclusive`, or a layer has a gap, the verdict is `needs_attention` at best (`judgeRun`, `verdict.ts`).
- **A stored run is never rewritten.** An acknowledgement applies when the latest completed run is read, while it is in force.
- **No model (LLM) call**; treatments are built in code.
- **The full examination's SQL is read-only**: it goes through the read-only validator of the drivers.
- **A stored query dataset is read only as checked**: through `semantic-models/sources/dataset-relation-session.ts` and the checked relation of `sources/dataset-relation.ts`, with the read-only validator on every final statement. The quick check-up sends one zero-row statement per query dataset (at most `ontologyDoctor.quick.maxQueryDatasets`); the full examination also reads a bounded sample of its rows and keeps none. No finding, log, audit row, export or email holds the query text.
- **No values.** Findings, logs, audit rows and exports hold ids, names, codes, counts and timings only: never a data value, question text, SQL, description or expression.
- **Automatic check-ups** start only in `doctor-schedule.task.ts` (every 15 minutes, one run per slot, one retry after a failure) and `DoctorTriggerService` (after a rebuild or a model change; in 5 minutes at most one after a rebuild, and none after a model change that follows either). Ontologies of a benchmark suite get none.
- **An email** is sent only by `DoctorAlertService`, once per active administrator, after a scheduled or triggered run with a breaking finding that the previous completed run lacks and nobody acknowledged. It holds the ontology name, a count, codes and the time the run finished (in that administrator's saved zone, with UTC beside it), goes through `NotificationsService`, and never blocks or fails a run.
- **A write that raises a semantic model's `modelVersion`** calls `announceModelChange` (`apps/api/src/semantic-models/semantic-model-events.ts`) after its transaction. `semantic-models/` and `ontologies/` never import the Doctor: they emit events, and it listens.
- **A new finding code** goes into `FINDING_CATALOGUE` and into the catalogue of the spec, with its severity, evidence and treatment.
- **The export is an allow-list** (`doctor-export.ts`): a new finding field, evidence key, reason or treatment parameter is left out until it is added there and to the schema. Within `v1` fields may be added; removing or renaming one needs `v2`. Finding sentences live in `finding-text.ts` and the web's `findingText.ts`: change both together.

`apps/api/test/architecture/ontology-doctor.spec.ts` enforces the read-only rule and the import boundaries.

From the CLI (`tools/app/README.md`, "Ontology Doctor"; after `app auth login`, the CLI takes no personal access token):

```bash
app doctor run --ontology <id> --wait --fail-on breaking   # exit 0 passed, 1 open findings or run not completed, 2 error, 130 stopped waiting; --full for a full examination
app doctor status --ontology <id>
app doctor history --ontology <id> --limit 20
app doctor report --ontology <id> --format md --out report.md
```

## Time rules

Read `docs/specs/TIME-ZONES.md` before changing how a date or time is stored, sent, shown, filtered or scheduled. Epic #1145 rests on these rules.

- **Store and send UTC.** The API takes and returns ISO 8601 instants, never formatted text. Exports, `--json`, logs and audit stay in UTC. A date that is a value of warehouse data is never converted.
- **The web shows dates only through `apps/web/src/ui/time.ts`**, in the display zone: the profile's `timeZone`, else the browser's (`apps/web/src/__tests__/architecture/date-formatting.test.ts`; an exception goes into its `ALLOWED` with a reason).
- **Zone math is in one place per app:** `apps/api/src/common/time/` and `apps/web/src/ui/timeZone.ts`. A zone is an IANA id or `UTC`, never an offset, and is personal data: never logged with content, never in user lists or exports.
- **Date filters cut at the person's midnight** and are sent as instants (`dayRangeInstants`). The CLI's `--from` and `--to` stay UTC days.
- **A schedule stores a clock time and a zone**, and the server works out each run (`common/time/schedule-slot.ts`). A profile change never moves a schedule. A fixed `@Cron` at a clock time passes `timeZone: 'UTC'`.
- **AI usage and the daily cap are UTC days**, and the screen says "UTC day".
- **The Data Agent's today** is the asker's day; UTC without a saved zone and in benchmarks. The zone's name never enters a prompt.
- **The CLI formats dates only in `tools/app/src/utils/time.ts`** (`tools/app/test/time-scan.spec.ts`): the profile zone, else the machine's, with the zone named; `--utc` prints UTC.

## Data Agent rules

Read `docs/specs/DATA_AGENT.md` before changing anything under `apps/api/src/data-agent/` or `apps/api/src/ontologies/grounding/`, and `docs/specs/ONTOLOGY.md` before changing the graph. Data Agent v2 (epic #108, `docs/research/data-agent-v2.md`) rests on these rules. Do not break them.

- **In Standard mode, no LLM call navigates the physical ontology.** Datasets, fields, joins and metric formulas reach a prompt only through the grounding service (`GroundingService.buildContextPack`), the concept mappings and the join path resolver. Do not add a tool, node or prompt that lets a model list datasets, explore the relationships of the semantic model or write Cypher.
- **In Deep research mode only, the investigation of a sub-question may retrieve again and probe** (epic #844; owner decision 2026-12-25). It does so through three bounded tools in `apps/api/src/data-agent/agent/research/tools/`: `retrieve` (code runs the grounding service on the model's search words and returns the same kind of context pack: datasets, fields, metrics and resolved join paths; never Cypher, never a listing of the whole model), `probe_sql` and `submit` (both run the statement through `runValidatedQuery` on the wrapped discovery service, with the declared-join check on the parsed SQL, datasets-only, read-only and the row cap). A join is still only a declared relationship that the resolver returned. A measure used in place of the one asked for is never silent: the report states it first and metadata records it (`substitutedMeasure`). Calls are capped per sub-question and per run. Standard mode, MCP's default mode and the benchmark control arm never use them; `apps/api/test/architecture/research-investigation-tools.spec.ts` enforces it. Design: `docs/specs/DATA_AGENT_RESEARCH.md`, "Investigation loop".
- **Which model a question runs on is decided in `ModelChoiceService` only** (#1393; `docs/specs/LLM-PROVIDERS.md`, "Which model a question runs on"). It decides when the question is stored and again when its answer starts, from the database, for the web, a personal access token and MCP; the stream request names no model. A model the person named is refused, never replaced; another one they lost is replaced with a `modelNotice`, which a question gives once for a lost default (`noteDefault`; reading a chat never marks it). After an error of a provider no other model is asked. `data_chat_messages.model_choice` and the columns beside it are never returned. Benchmarks name their arm's model (`apps/api/test/architecture/question-model.spec.ts`).
- **A relative date is counted from today.** Today is the asker's day; UTC without a saved zone and in benchmarks (`docs/specs/TIME-ZONES.md`, "The Data Agent's today"). The agent never moves a period to match the data; with no data for the period it says so and names the period the data covers. A question that names no period is answered over all the data and says so; in Deep research, "recent", "latest" or "current" is read as the last complete month the data covers, and the answer says so (with no stored dates, all the data is used).
- **In Deep research mode only, the agent may navigate the business layer** (epic #333; the mode is always available, chosen per question, `standard` by default). It does so through bounded, read-only concept tools (search, concept, neighbourhood, hierarchy) that read through the business read services, are scoped in code to the run's ontology, return names, definitions and relationship sentences but never a dataset, column or SQL, and are capped per run. Only the research scope stage may use them; Standard mode, MCP and the benchmark control arm never do. A business relationship still never becomes a join: a concept leads to data only through its mapping, in code. The tools live in `apps/api/src/data-agent/agent/research/tools/` (`createConceptTools`, #341; capped by `dataAgent.research.maxConceptToolCalls`), and `apps/api/test/architecture/research-concept-tools.spec.ts` enforces that only `data-agent/agent/research/` imports them; `docs/research/data-agent-deep-research.md` has the reasoning.
- **A join in generated SQL must be a declared relationship** that the resolver returned for that step. `checkAllQueryJoins` enforces it; do not bypass or loosen it. A relationship whose proof was `inconclusive` and that no person accepted is held back (#1345): it stays in the model and the graph, and `getTopology` leaves it out, so the agent answers as if it did not exist. Accepting it, or a later proof that passes, releases it with no rebuild.
- **A query dataset is one relation, named by the dataset** (#674; `docs/specs/DATA_AGENT.md`, "Query datasets"). No prompt, log, audit row, SSE event or message metadata holds its query. Code puts the checked query in front of the statement as a CTE at the warehouse boundary, checked again each time, and the result still goes through `runValidatedQuery`. For a model with a query dataset, every relation in agent SQL must be a dataset, a CTE of the statement or a derived table, and a statement that cannot be read one way only is refused, never sent as written; so is a CTE with a query dataset's name, or that name in any form but its accepted one. Database errors of such a model are reduced to a kind, code and place before they reach a prompt, an event or metadata. The joins inside a dataset's query belong to the dataset's definition and are not join-checked at answer time. `apps/api/test/architecture/dataset-query-data-agent.spec.ts` enforces the boundary. A query over several connections runs in a locked in-memory DuckDB session over rows read per table and connection, read-only; nothing is attached or cached, and a table over the row cap refuses the answer (`input_truncated`).
- **Every statement reads the datasets of its model and nothing else** (#736; `docs/specs/DATA_AGENT.md`, section 20). `semantic-models/sources/datasets-only.ts` allows the tables of the datasets, CTEs, derived tables and the listed functions that only make rows (`GENERATORS`); anything else, or a statement whose two readings differ, is refused by name before it is sent. Never add a function there that reads a table, a file or a past result, or that runs text. Verified queries, answer-review SQL, own-ontology reference SQL and models with a query dataset are always checked; `dataAgent.guards.datasetsOnly.enabled` is for agent SQL only. A verified query that breaks the rule is never a prompt example. Refusals hold relation names, never SQL.
- **Across connections, code decides the split** (#649; Standard and Deep research, no switch; `docs/specs/DATA_AGENT.md` section 18). One validated read-only query per connection, then a DuckDB join only on the keys of a declared relationship that passed its check or was accepted by a person. Never cross connections in warehouse SQL, never join a cut input, and never answer from one connection when the question needs two. Code passes no value read from one connection to a query on another (the Deep research reflection guard recognises text values only, not numbers).
- **Never fabricate a join, a column or a metric.** If the ontology cannot answer, the agent says "cannot answer" and gives the reason (`cannotAnswer`). Do not add a fallback that answers a different question. A partial answer is allowed in Standard mode only with `dataAgent.guards.partialAnswer.mode` `on`, with the left-out part stated first, nothing put in its place, and the decision made in code (`decidePartialAnswer`; `docs/specs/DATA_AGENT.md`, "Partial answers and data gaps").
- **Nothing fails silently.** A fallback, a skipped or inconclusive verification, a repair or a truncated result is recorded in message metadata and shown to the user as a caveat (`utils/result-caveats.ts`). A check that cannot run is `inconclusive`, never `passed`.
- **Warehouse access is read-only by construction**, not by keyword match alone: `validateReadOnly` before any connection, an engine layer in each driver, and a read-only warehouse role. Agent SQL always goes through `runValidatedQuery` (read-only validator, dry run, at most one repair). Never add a path that sends agent SQL to a warehouse around it.
- **Value-index values follow the ontology's access rules and are never logged or audited.** Log ids, field names, counts and timings only. `GET /api/ontologies/:id/values` never returns values. Traces store prompts and so can hold them; treat them as sensitive.
- **Every answer-time guard has a `dataAgent.guards.<name>.enabled` switch and records its outcome in message metadata.** A guard that cannot run is `inconclusive` or `checked: false`, never a pass; with the switch off the agent behaves as before the guard.
- **An ontology without a semantic model is answered by its own module** (`agent/business-only/`, #1232; `docs/specs/DATA_AGENT.md`, section 21), chosen at one point in `agent.service.ts`, in both modes. At most two model calls that see terms of the business model only; a data question is refused in code (`no_data_yet`, `no_matching_data`). It imports no graph, node, prompt, grounding service, discovery, driver or SQL code (`apps/api/test/architecture/business-only-agent.spec.ts`, an allow-list). Do not add its cases to the graph.
- **A verified query is created only by a signed-in user with `ontologies:write`.** No tool, MCP call, node or model output creates or changes one. `apps/api/test/architecture/verified-queries.spec.ts` enforces it.
- **The benchmark's schema-only control arm is benchmark-only** (`apps/api/src/benchmarks/control/`, `docs/specs/BENCHMARKS.md` §14): one model call on the question and the suite's frozen schema dump (no tools, ontology, semantic model, verified examples or value index), its SQL through `runValidatedQuery`, traces in `llm_traces`; only the trial executor calls it, and no chat, SSE route or MCP tool reaches it (`apps/api/test/architecture/benchmark-control-arm.spec.ts`). Output rules shared with the agent live in `prompts/output-rules.prompt.ts`.
- **Diagnostics are read only through the diagnostics routes** (owner: own chats; administrator: `data_agent:diagnostics`), and other users' questions and answers through the Answers routes (`data_agent:diagnostics`, or `ontologies:write` for one answer with feedback or a review; `docs/specs/ANSWERS.md`). No MCP tool, share view or public route returns either. A bundle, question, SQL or prompt is never logged or audited (audit meta holds ids, level, format, filters and counts). `shareable` redaction fails closed; `full` is for use inside the deployment. `apps/api/test/architecture/diagnostics-not-mcp.spec.ts` enforces the MCP part, for the Answers code too. From the CLI (`tools/app/README.md`, "Data Agent diagnostics"; after `app auth login`):

  ```bash
  app data-agent diagnostics list --ontology <id> --outcome error                              # find the answers (administrator)
  app data-agent diagnostics export --ontology <id> --from 2026-12-01 --out diagnostics.jsonl  # shareable bundles, one per line (administrator)
  app data-agent diagnostics show <chatId> <messageId>                                         # one of your own answers, as Markdown
  ```
- **Recording question usage never touches an answer** (QU.3; `docs/specs/QUESTION-USAGE.md`). `AnswerUsageRecorder` runs after the answer is stored, is never awaited, never throws and calls no model; `agent/`, `mcp/` and `oauth/` do not reach `data-agent/usage/`, and only `answer-usage.store.ts` writes its tables. Rows hold ids, names of model elements, codes, hashes, counts and times: never a question, SQL or a value (`apps/api/test/architecture/answer-usage.spec.ts`).
- **A data gap is not use** (BF.7; `docs/specs/QUESTION-USAGE.md`, "Data gaps"). Every reader of `data_agent_answer_usage_elements` leaves the role `missing` out, except the data gaps list, which reads nothing else (`apps/api/test/architecture/data-gaps.spec.ts`). The list's status comes from `deriveStatus`, never a second rule. No MCP tool and no agent code reaches it.
- **A suggested verified query is only a suggestion** (QU.6; `docs/specs/QUESTION-USAGE.md`, "Suggestions"). `AnswerSuggestionsService` reads and ranks in code, writes dismissals only (it is their only writer) and never creates or changes a verified query: a person opens the answer and saves it through the verified-query endpoint. No MCP tool and no agent code reaches it (`apps/api/test/architecture/answer-usage.spec.ts`, `diagnostics-not-mcp.spec.ts`).
- **Business concepts describe meaning, never structure** (BO.13; always on in grounding, not a setting). Grounding reads them read-only (`BusinessTermsReader`: Cypher filtered by `ontologyId`, never the write service); a matched concept brings in the datasets it `MAPS_TO` (reason `concept:<name>`), but a business relationship never becomes a join. In Standard mode no tool lists concepts and no model navigates them; Deep research mode may, through the concept tools above. A concept with no data mapped yet is refused with `no_data_yet`, never answered from another dataset. An ontology with no business concepts, or a failed business read, gives a pack and prompts with no business block (`business-terms-absent.spec.ts`).
- **Charts are built in code** from the result rows (`charts/build-chart-spec.ts`). The model chooses a chart type and columns; it never re-types numbers.
- **A change to prompts, routing, grounding or verification is measured before merge, and the PR says how.** The component checks (no chat-model call: `app benchmarks checks --wait`, or Administration > Benchmarks) and the offline specs (`apps/api/test/benchmark/__tests__/`) always run, and the PR gives their result. A paid answer benchmark runs when the owner provides for it (an LLM key and budget); the PR then states accuracy by category, LLM calls and latency, and no category may fall below the last accepted run without an explanation. Otherwise the PR states that the answer benchmark was **not run** and why; it never implies a result.

## Benchmarks rules

Read `docs/specs/BENCHMARKS.md` before changing anything under `apps/api/src/benchmarks/`, the developer runner (`apps/api/test/benchmark/`), `app benchmarks` (`tools/app/src/commands/benchmarks.ts`) or the benchmark screens.

- **Grading is deterministic.** A trial passes when its named checks pass (`outcome`, `rows`, `no_sql`, `declared_joins`; `grading/trial-grade.ts`): outcome, result rows compared with the reference SQL's, declared joins. **No model judges another model's answer**; do not add an LLM call to grading, the scorecard or compare.
- **No MCP tool** starts, reads or changes a benchmark or a suite: it spends money and is an administrator's feature (`apps/api/test/architecture/mcp-no-benchmarks.spec.ts`).
- **The schema-only control path is benchmark-only** (see the Data Agent rules): only the trial executor reaches it.
- **No values in logs or audit.** Logs and audit meta hold ids, names, counts, outcomes and timings: never a result row, a value-index value, a prompt, SQL or a customer suite's question text. Check results name `dataset.field`, never the value; a trial's `resultSummary` has row counts and the mismatch kind only.
- **The headline is withheld on an unhealthy run.** When more than `benchmarks.healthMaxErrorRate` of trials are `error`, the scorecard sets `headlineWithheld` and every surface (web, export, CLI, runner report) shows "Headline withheld" in place of an accuracy figure. A trial that cannot be graded is an `error`, never a pass.
- **One scorecard code.** Figures come only from the pure functions in `apps/api/src/benchmarks/scorecard/` (the API, and the developer runner for its report). The web, the export and the CLI render the object the API returns; none recomputes a figure.
- **A suite change raises its version.** Any change to a pack that can change a result (a question, a reference answer, the data, the schema dump, the grading rule) raises the pack's `version`, adds a changelog line and stores the new fingerprint (`src/benchmarks/suites/pack-fingerprint.spec.ts` fails otherwise). Benchmarks compare only within one suite key and version.

Two ways to run it (details in `docs/TESTING.md`, "Benchmarks"):

```bash
# The product feature: a running API, an admin session (`app auth login`), benchmarks:run
app benchmarks install --wait                      # install the built-in suite (knecta-fixture)
app benchmarks checks --wait                       # component checks: no chat-model call, no spend
app benchmarks uninstall knecta-fixture --wait     # database, connection, model and ontology; results stay
app benchmarks run --arm openai --control --estimate   # trials, spend range and time; starts nothing
app benchmarks run --arm openai --category join_2 --wait   # spends tokens; exit 1 if it fails or is cancelled

# The developer runner: no running API; PostgreSQL, Neo4j and an LLM key; spends tokens
cd apps/api
npm run benchmark:data-agent -- --runs 1 --category join_2  # report JSON gains the product scorecard object
npm run benchmark:data-agent -- --compare test/benchmark/reports/baseline/benchmark-report.json
```

The `Data Agent benchmark` GitHub workflow runs the developer runner on `workflow_dispatch` only; without the provider key it ends with a "Not run" summary.

## Access Control: Email Allowlist

The application uses an **email allowlist** to restrict access to pre-authorized users only.

### How It Works
1. Admins add email addresses to the allowlist before users can login
2. During OAuth login, the user's email is checked against the allowlist
3. If the email is not in the allowlist, login is denied with a clear error message
4. Exception: `INITIAL_ADMIN_EMAIL` always bypasses the allowlist check

### Configuration
- `INITIAL_ADMIN_EMAIL` environment variable grants initial admin access
- This email is automatically added to the allowlist during database seeding

### Admin Management
- Access allowlist management at `/admin/settings/allowlist` (the **Allowlist** card in **Administration**, `/admin/settings`)
- Five admin cards cover access:
  - **Users** (`/admin/settings/users`): Manage registered users; **Add user** either invites a single sign-on account (email and role on the allowlist, no password; listed as Invited until first sign-in) or adds an email and password user. Each choice is offered only when its method is on. The row menu sets a new password (shown once, in clear with a copy button), unlocks an account, requires a new password at next sign-in and signs a user out of all devices
  - **Groups** (`/admin/settings/groups`): Teams that items are shared with
  - **Access review** (`/admin/settings/access-review`): Who can reach each connection, semantic model, ontology and LLM model, change of owner, export, and the switches for public chat links and for Contributors creating connections (`docs/guides/ACCESS-CONTROL.md`)
  - **Allowlist** (`/admin/settings/allowlist`): Pre-authorize email addresses for future logins
  - **Authentication** (`/admin/settings/authentication`): The sign-in methods (Google and Microsoft read-only, with their variables; **Email and password** has a switch that only the super administrator can use, locked on without single sign-on), the password rules (`auth.password`), the first administrator's state and how passwords are protected (`GET /api/admin/auth-status`, `PUT /api/admin/auth/password-sign-in`)
- The old addresses `/admin` and `/admin/users` redirect to the new ones

### Status Tracking
- **Pending**: Email added to allowlist but user hasn't logged in yet
- **Claimed**: User has successfully logged in and created an account
- Claimed entries cannot be removed (prevents accidentally removing existing user access)

## Security Guidelines

- Secrets via environment variables only (see `.env.example`)
- JWT access tokens are short-lived (15 min default)
- Refresh tokens in HttpOnly cookies with rotation
- Input validation on all endpoints
- File uploads (storage objects): size (`MAX_FILE_SIZE`) and type (`ALLOWED_MIME_TYPES`, type taken from the content) limits, randomized storage keys; data imports have their own upload path (extension check, 100 MB)
- Email allowlist restricts application access to pre-authorized users

## Testing Requirements

- Unit tests: isolated logic (services, guards, validators)
- Integration tests: API + DB + RBAC flows with test DB
- Mock OAuth in CI (no real Google dependency)
- Frontend: component and hook tests

## Environment Variables

Key variables (see `infra/compose/.env.example` for full list):

**Application:**
- `NODE_ENV` - Environment (development/production)
- `PORT` - API port (default: 3000)
- `APP_URL` - Base URL (default: http://localhost:8319)
- `CORS_ORIGIN` - Origins allowed to call the API from a browser with credentials, comma-separated; unset means only the origin of `APP_URL` (`*` is ignored; never reflected)

**Database (individual connection parameters):**
- `POSTGRES_HOST` - Database hostname (**required**, no default — an external PostgreSQL server must be provided)
- `POSTGRES_PORT` - Database port (default: 5432)
- `POSTGRES_USER` - Database user (default: postgres)
- `POSTGRES_PASSWORD` - Database password (default: postgres)
- `POSTGRES_DB` - Database name (default: appdb)
- `POSTGRES_SSL` - Enable SSL connection (default: false)

Note: `DATABASE_URL` is constructed automatically from these variables at runtime.

**Graph Database (Neo4j):**
- `NEO4J_USER` - Neo4j username (default: neo4j)
- `NEO4J_PASSWORD` - Neo4j password (default: neo4j)

**Authentication:**
- `JWT_SECRET` - JWT signing secret (min 32 chars)
- `JWT_ACCESS_TTL_MINUTES` - Access token TTL (default: 15)
- `JWT_REFRESH_TTL_DAYS` - Refresh token TTL (default: 14)
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` - Google OAuth credentials (optional; Google is on only when both are set)
- `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` - Microsoft Azure AD OAuth credentials (optional; on only when both are set)
- `MICROSOFT_TENANT_ID` - Azure AD tenant (default: common)
- `MICROSOFT_CALLBACK_URL` - Microsoft OAuth callback URL
- `INITIAL_ADMIN_EMAIL` - First user with this email becomes Admin; while active and Admin, also the super administrator who alone switches password sign-in
- `INITIAL_ADMIN_AUTH` - How the initial administrator signs in: `sso` (default) or `password` (giving the first password also switches password sign-in on)
- `INITIAL_ADMIN_PASSWORD` - Temporary password for the initial administrator (changed at first sign-in; remove it from `.env` afterwards; never logged)

Email and password sign-in is not an environment variable: it is the system setting `auth.password.enabled`, switched in Administration → Authentication, and forced on when neither Google nor Microsoft is configured.
- `DEVICE_CODE_EXPIRY_MINUTES` - Device code lifetime (default: 15)
- `DEVICE_CODE_POLL_INTERVAL` - Device polling interval in seconds (default: 5)
- `OAUTH_REFRESH_TTL_DAYS` - Refresh token life for MCP apps (default: 30)
- `OAUTH_PRECONFIGURED_CLIENTS` - Optional one-line JSON array of `{clientId, name, redirectUris, type}`: public OAuth clients created at startup with source `admin`. A confidential entry is refused with a startup warning (no `clientSecret` field). See `.env.example`

Both OAuth variables are passed to the API container by `infra/compose/base.compose.yml`.

`APP_URL` is also the OAuth issuer for MCP clients: it must be the exact public address. MCP settings (on/off, dynamic registration, client documents, redirect host allowlist, session idle, ask-question timeout) live in the `mcp` block of system settings.

**Benchmarks:**
- `BENCHMARK_DB_NAME` - Database on the PostgreSQL server that holds the built-in fixture suite's data (default: knecta_benchmark; passed to the API container by `base.compose.yml`); the scale suite uses `<BENCHMARK_DB_NAME>_scale`, the two-source suite `<BENCHMARK_DB_NAME>_two_sources` and `_two_sources_support`, the public packs `<BENCHMARK_DB_NAME>_bird` and `_livesql`. Settings are in the `benchmarks` block of system settings (`docs/specs/SETTINGS.md`)
- `BENCHMARK_PACKS_DIR` - Where public packs are downloaded (default `data/benchmark-packs` under the API's working directory); `BENCHMARK_PACK_SHA256_<PACK>_<ARTIFACT>` overrides a pack file's pinned checksum (`docs/specs/BENCHMARKS.md` §4.6)

**Encryption:**
- `ENCRYPTION_KEY` - 32-byte key for AES-256-GCM encryption of connection credentials

**LLM Providers:**
- `LLM_DEFAULT_PROVIDER` - Default LLM provider fallback (openai|anthropic|azure) — used only when no DB provider is configured
- `LLM_MAX_RETRIES` - Max retry attempts for transient LLM failures (default: 3, set 0 to disable)
- `OPENAI_API_KEY` / `OPENAI_MODEL` - OpenAI configuration (env var fallback)
- `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` - Anthropic configuration (env var fallback)
- `AZURE_OPENAI_API_KEY` / `AZURE_OPENAI_ENDPOINT` / `AZURE_OPENAI_DEPLOYMENT` / `AZURE_OPENAI_API_VERSION` - Azure OpenAI configuration (env var fallback)

- `NODE_EXTRA_CA_CERTS` - Certificate file of a private authority, as a path inside the API container, for a model server of your own (`docs/guides/PRIVATE-MODELS.md`; passed by `base.compose.yml`)

Note: Snowflake Cortex, Databricks and OpenAI-compatible providers are DB-only (no env var fallback). An OpenAI-compatible server is called only through `apps/api/src/llm/own-server/`, which checks the address of each connection and follows no redirect.

**Stopping (#1405):**
- `SHUTDOWN_DRAIN_SECONDS` - Longest time a process told to stop (SIGTERM, SIGINT) takes to finish the Data Agent answers it is writing (web and MCP `ask_question`, both modes) before it exits (default: 0, which ends them at once and exits within 3 s; a whole number, anything else is 0). Above 0: `/api/health/ready` answers 503 at once, other background jobs are given back at once, and the process waits at least 10 s. Keep 0 with one server; 360 covers Deep research at its default limit. The platform's time before it kills the container must be longer (`stop_grace_period`, 390s in both compose files). Passed to the API container by `base.compose.yml` and `infra/deploy/compose.yml`

**Warehouse connection pool (Data Agent queries):**
- `WAREHOUSE_POOL_MAX_PER_KEY` - Sessions per connection (default: 4)
- `WAREHOUSE_POOL_IDLE_MS` - Idle session lifetime (default: 300000)
- `WAREHOUSE_POOL_VALIDATE_AFTER_MS` - Ping a session idle longer than this before reuse (default: 10000)
- `WAREHOUSE_POOL_ACQUIRE_TIMEOUT_MS` - Wait for a free session (default: 60000)

`base.compose.yml` passes only `WAREHOUSE_POOL_MAX_PER_KEY` and `WAREHOUSE_POOL_IDLE_MS` to the API container; add the other two to the `api` environment to set them in Docker.

**DuckDB sessions (data lake connections, Deep research combine):**
- `DUCKDB_MEMORY_LIMIT` - `memory_limit` of every DuckDB session (default: 1GB; a size such as 512MB or 2GiB, anything else falls back to the default)
- `DUCKDB_THREADS` - `threads` of every DuckDB session (default: 2; 1-64)

Both are set when a session opens, before its configuration is locked, and passed to the API container by `base.compose.yml` (`docs/specs/CLOUD-STORAGE-CONNECTIONS.md`, "Limits and quoting").

**Data Agent system settings** (`PUT`/`PATCH /api/system-settings`, not environment variables; defaults in `apps/api/src/common/schemas/settings.schema.ts`):
- `dataAgent.grounding.maxDatasets` (12) and `dataAgent.grounding.schemaTokenBudget` (30000) - Context pack size
- `dataAgent.fastPath.enabled` (true) - Router and simple tier; off starts every question at the Planner
- `dataAgent.conversation.contextBudgetTokens` (6000) - Previous-turn context for follow-ups; `conversation.historyMessages` (10, 10-50) - Messages read as history
- `semanticModel.profiling.sampleRows` (1000, 10-100000), `profiling.maxSampleValues` (5, 0-20), `profiling.randomSample` (true, #1345: profile random rows where the engine can, else the first ones; editable at Administration > Semantic models) and `semanticModel.describe.columnsPerCall` (40, 5-200) - Semantic model generation: rows profiled per table, sample values stored in the model (the describe prompt sees up to 50; 0 sends none), columns per describe call (SMQ.6); `semanticModel.proveRelationships.enabled` (true) proves each relationship in SQL before it enters the model (SMQ.7); `semanticModel.crossSource.enabled` (true), `crossSource.sampleKeys` (5000, 100-100000) and `crossSource.maxCandidates` (40, 0-200) - relationships between connections: on or off, distinct keys read per proof, pairs proven per run (#645); `semanticModel.metrics.maxPerModel` (15, 0-50) and `metrics.dryRun.enabled` (true) - most metrics proposed per model, and whether each is dry-run on the warehouse (SMQ.8); `semanticModel.verifier.enabled` (true) and `verifier.tokenBudget` (30000, 1000-500000) - the verifier with one repair pass, and the prompt size above which it reviews one connected group per call (SMQ.9); `semanticModel.domains.enabled` (true) and `domains.max` (12, 2-30) - suggest a business domain per dataset during generation, and the most domains a suggestion may hold (SMQ.19; both editable at Administration > Semantic models)
- `semanticModel.queryDatasets.enabled` (true), `maxQueryLength` (20000, 1000-100000), `testRowLimit` (50, 1-200), `testTimeoutSeconds` (30, 5-300) and `ai.enabled` (true) - Datasets from a query (QDS.2); `enabled` also gates create, replace and check (QDS.4, which use `maxQueryLength` and `testTimeoutSeconds`); the test route (QDS.3) reads `enabled`, `maxQueryLength`, `testRowLimit` and `testTimeoutSeconds`; the draft route (QDS.5) reads `enabled`, `maxQueryLength` and `ai.enabled` (off: 403 `QUERY_DRAFT_DISABLED`); `testTimeoutSeconds` also limits the statements of drift, the regeneration profile and the value index over a query dataset (inside a request at most 45 s, #828), and `enabled` also gates a new or changed query in an import
- `semanticModel.traces.retentionDays` (90; 0 keeps everything, else 7-3650) - A daily job deletes the LLM traces of AI suggestions and drafts on a semantic model older than this, never those of generation runs (#741; editable at Administration > Semantic models)
- `semanticModel.llm.callTimeoutSeconds` (120; 0 off, else 10-1800) - Time limit of one model call of a suggestion or draft, never of a generation run; the request itself ends after 50 s (#828; editable at Administration > Semantic models)
- `semanticModel.llm.maxOutputTokens` (16000; 0 none, else 1000-128000) - Most output tokens of one model call of generation, suggestions, drafts and domain suggestions, reasoning included (DA6.1, #845; editable at Administration > Semantic models)
- `semanticModel.context.wholeShare` (0.25, 0.05-0.9) and `context.callShare` (0.4, 0.1-0.9) - Share of the model window up to which a context goes whole into every call, and the most the context of one call takes above that; `callShare` below `wholeShare` is 400 (SCE.5, #1339; editable at Administration > Semantic models)
- `semanticModel.context.files.maxPdfMb` (50, 1-50) and `context.files.maxPages` (1000, 10-5000) - Largest PDF and most pages of a PDF read as context (#1337; other file types are always 20 MB; a change applies to the next upload; editable at Administration > Semantic models)
- `semanticModel.evidence.enabled` (true) and `evidence.views.enabled` (true) - A run reads the view definitions of its schemas and the SQL files of its context into claims (#1347); the claims propose relationships and inform descriptions and metrics of the run (#1348); `views.enabled` off: SQL files only; `evidence.minFingerprints` (3, 1-100) - distinct statements of a query history before its join is tried; a join in a view or a SQL file is always tried, and every join is proven (all `context.*` and `evidence.*` keys and `profiling.randomSample` are edited at Administration > Semantic models, "Context and evidence"; after an update check that group, because an older server that saves settings while old and new run side by side resets the new keys)
- `semanticModel.evidence.queryHistory.enabled` (false: not verified on a real account), `defaultDays` (90, 7-365) and `maxStatements` (50000, 1000-500000) - A run also reads what people queried on the connections that have it switched on (#1349); of a filter in them the column and the operator are kept, never a value; off, no query history is read, none can be switched on and a Snowflake session gets no query tag
- `dataAgent.valueIndex.enabled` (true), `maxValuesPerField` (1000), `maxFieldsPerOntology` (200), `denyPatterns` - Value index; turning `enabled` off deletes all stored values
- `dataAgent.verifiedQueries.threshold` (0.75) and `maxExamples` (3) - Verified examples in prompts
- `dataAgent.guards.*` (answer-time guards, epic #166; defaults in `settings.schema.ts`): `conceptCoverage.enabled` (true) and `.lookAgain.enabled` (true, #852: before a refusal, grounding runs once more on the missing phrases), `ambiguousDate.enabled` (true; on the Router's query and, #853, on the Planner's plan), `competingMeasures.enabled` (false, #853: ask which dataset to use when several hold the measure; editable at Administration > Agent configuration), `emptyResultProbe.enabled` (true) and `.maxFilters` (4, 1-10), `requirementsCheck.enabled` (false), `answerNumbers.enabled` (false), `information.enabled` (true), `sourceChanges.enabled` (false) and `.maxAgeHours` (48, 1-720; OD.17: refuse with reason `source_changed` a question that needs an element an open breaking Ontology Doctor finding names; read only through `DoctorReadService.openBreakingSubjects`); `datasetsOnly.enabled` (true, #736: agent SQL reads datasets only; a safety rule checked in code, no model call; editable at Administration > Agent configuration); `periodCoverage.enabled` (true, #855: the answer says when the data has nothing, or only a part, for the period; no model call, never changes the SQL; same page); `partialAnswer.mode` (`observe`; `off`, `observe`, `on`; BF.6, #1233: an attribute the question needs is in the business model and has no data: `observe` records it in `metadata.dataGaps` after the answer and changes nothing else, `on` answers the rest and is not measured, so never a default; same page; a change is audited with from and to); `competingMeasures`, `requirementsCheck`, `answerNumbers` and `sourceChanges` stay off until benchmarked
- `dataAgent.suggestions.enabled` (true) - Starter questions and up to 3 `metadata.followUps` (`drill`, `compare`, `detail`) under a data answer, built in code with no model call or prompt change (DA4.22); off, the endpoint returns an empty list and no `followUps` is stored
- `dataAgent.diagnostics.enabled` (true) - Answers for administrators and diagnostics downloads (DIAG.3, ANS.4); off, those routes answer 404 (a reviewer can still open one answer with feedback or a review); recording `metadata.diagnostics` is not affected
- `dataAgent.feedback.enabled` (true) - Feedback buttons in chats (ANS.4, ANS.9); off, none are shown and saving a rating is refused; stored ratings are kept
- `dataAgent.usage.enabled` (true) and `usage.retentionDays` (0 keeps everything, else 30-3650) - Question usage (QU.3, #1054): records which model elements each finished answer used; off, nothing is recorded, stored records are kept and answers are the same; a daily job deletes older records (#1055), and turning it off stops a running rebuild
- `dataAgent.diagnostics.retentionDays` (90; 0 keeps everything, else 7-3650; also the history window of Answers; the three `diagnostics` and `feedback` keys are edited at Administration > Answers > Settings) - A daily job deletes Data Agent message traces older than this, with `metadata.activity`; runs whether or not `diagnostics.enabled` is on (DIAG.5); an answer whose review has `keep_traces` is exempt (DIAG2.3), from the history window too; no chat, message, rating or review is deleted by age
- `dataAgent.activity.enabled` (true), `activity.slowCallSeconds` (30, 5-600), `activity.reasoningSummary.enabled` (false) - `activity` stream events, streamed structured calls and `metadata.activity` (DA5.1); off behaves as before. `dataAgent.llm.callTimeoutSeconds` (120; 0 off, else 10-1800), `callMaxSeconds` (300; 0 off, else 30-3600) and `degenerateOutputChars` (4000; 0 off, else 500-100000) - Longest silence and longest total time of one attempt of a model call, and blank characters in a row in a streamed reply that stop it (DA6.2); the last attempt stopped fails the step with `llm_timeout` (a Deep research sub-question ends `not_answerable` instead). `dataAgent.llm.maxOutputTokens` (16000; 0 none, else 1000-128000) - Most output tokens of one model call, reasoning included (DA6.1); an answer cut at it carries a caveat
- `dataAgent.research.*` (Deep research, epic #333; `docs/specs/DATA_AGENT_RESEARCH.md` §6): `maxSubQuestions` (8, 1-20), `maxQueries` (20, 1-100), `maxLlmCalls` (40, 5-200), `maxConceptToolCalls` (15, 0-50; concept tool calls of the scope stage), `maxDurationSeconds` (300, 30-1800), `maxParallel` (3, 1-8), `budgetUsd` (2, 0.05-100), `intermediateRowCap` (10000, 100-50000; also the most rows one table of a dataset query over several connections may have, for every reader: test, checks, proofs, metric dry runs, profile, value index, Ontology Doctor, Data Agent; over it nothing is joined, `input_too_large`; read by the discovery service and kept 30 seconds), `investigation.mode` (`pipeline`|`tools`, default `tools`; §11, #859, default since #970), `investigation.maxToolCallsPerSubQuestion` (24, 4-60), `investigation.maxProbesPerSubQuestion` (10, 0-30), `investigation.probeRowCap` (100, 10-500)
- `agentConfigs.dataAgent.<provider>.phases.<phase>` - `model`, `reasoningLevel`, `temperature` per phase (`router`, `planner`, `sql`, `repair`, `verifier`, `explainer`, `chart`, `research_scope`, `research_reflect`, `research_investigate`); see `docs/specs/SETTINGS.md`
- `agentConfigs.semanticModel.<provider>.phases.<phase>` - same fields for semantic model generation (`describe`, `relationships`, `metrics`, `verifier`, `repair`, `domains`; AI drafts use `describe`, `relationships` and `metrics`) suggestions (`suggest`; creative mode adds 0.4 to its temperature, capped at 1) and the dataset query draft (`queryDraft`); see `docs/specs/SETTINGS.md`

**Benchmarks system settings** (block `benchmarks`; defaults in `settings.schema.ts`):
- `benchmarks.enabled` (true) - Off: starting a benchmark answers 403 `BENCHMARKS_DISABLED`
- `benchmarks.defaultTrials` (3, 1-10), `defaultBudgetUsd` (20), `trialTimeoutSeconds` (180, 10-3600), `maxArms` (6, 1-20) - Start defaults and limits
- `benchmarks.healthMaxErrorRate` (0.05) - Error share above which the headline is withheld
- `benchmarks.prices` - Price overrides for models the built-in table (`apps/api/src/llm/pricing.ts`) lacks or prices differently; before the prices stated on a registered model; without any price a cost is unknown (null)

**Auth system settings** (block `auth`; defaults in `settings.schema.ts`; Google and Microsoft are environment variables, not settings):
- `auth.password.enabled` (false) - Email and password sign-in; changed only by the super administrator through `PUT /api/admin/auth/password-sign-in` (the generic routes answer 400 `USE_SIGN_IN_METHOD_ROUTE`)
- `auth.password.minLength` (12, 8-128), `blockCommon` (true), `lockoutThreshold` (5, 3-20), `lockoutMinutes` (15, 1-1440) - Password policy and lockout; read through `PasswordSettingsService` (`apps/api/src/auth/password/`)

**API reference system setting** (block `apiDocs`):
- `apiDocs.enabled` (true) - The API reference and the OpenAPI document; switched at Administration > API reference (`/admin/settings/api-reference`)

**AI usage system settings** (block `aiUsage`, epic #984; `docs/specs/SETTINGS.md`):
- `aiUsage.defaultDailyTokenCap` (null: no limit; else 1000-2000000000), `warnAtPercent` (80, 50-95), `retentionDays` (365; 0 keeps everything, else 7-3650) - Daily token cap of everyone without one of their own, warning level, and days usage is kept

**Change history system settings** (block `changeHistory`, epic #1146; `docs/specs/SETTINGS.md`):
- `changeHistory.retentionDays` (365; 0 keeps everything, else 30-3650), `fullCopyEvery` (25, 5-200) - Days a version is kept (a daily job deletes older ones, never the current, a pinned, a `data_connected`, a built-from one or the one before an import or a restore), and versions between two full copies

**Access system settings** (block `access`, #1382; `docs/specs/SETTINGS.md`):
- `access.publicChatLinks.enabled` (false; the migration turned it on for deployments that had users) and `access.contributorsCreateConnections` (false; on, Knecta connects to addresses Contributors choose) - Public links to chats, and connections made by Contributors. A `PUT` without them keeps them; changes are audited with from and to

**LLM system settings** (block `llm`, #1562; `docs/specs/SETTINGS.md`):
- `llm.openaiResponsesApi.enabled` (true) - Chat calls to OpenAI use the Responses API; off, Chat Completions. Azure and other providers do not read it. A `PUT` without it keeps it; changes are audited with from and to
- `llm.azureOpenaiResponsesApi.enabled` (false) - On, chat calls to Azure OpenAI use the Responses API at `<endpoint>/openai/v1`; off, the deployment address with the saved API version. A `PUT` without it keeps it; changes are audited with from and to

**Ontology Doctor system settings** (block `ontologyDoctor`, epic #565; defaults in `settings.schema.ts`; meaning of each key in `docs/specs/SETTINGS.md`):
- `ontologyDoctor.enabled` (true) and `renameSuggestion.enabled` (true) - The Doctor as a whole, and the rename suggestion for a missing column
- `ontologyDoctor.schedule.enabled` (true), `schedule.quickTime` ("06:00"), `quickTimeZone` ("UTC"), `fullWeekday` (0 = Sunday, 0-6), `fullTime` ("02:00"), `fullTimeZone` ("UTC") - Scheduled check-ups: `HH:mm` clock times and weekday in their own zone; `enabled` off does not stop check-ups after a change. The former `quickTimeUtc`, `fullTimeUtc` are no longer written, returned or accepted (ignored in a request body, so a `PUT` with only them gives default times); a stored block with only them is still read as UTC. `*ChangedByUserId`, `*ChangedAt` are server-written. Rollback limit: a build from before time zones (#1181) would use default times (`docs/specs/TIME-ZONES.md`, "Schedules")
- `ontologyDoctor.quick.timeoutSeconds` (120, 30-900), `full.timeoutSeconds` (900, 60-7200) - Time limit of a run
- `ontologyDoctor.quick.maxQueryDatasets` (50, 1-500) - Most datasets from a query one check-up runs with zero rows
- `ontologyDoctor.full.maxRelationships`, `maxMetrics`, `maxVerifiedQueries` (200 each, 1-2000), `concurrency` (2, 1-8), `orphanWarnPercent` (1, 0.1-50) - Full examination limits
- `ontologyDoctor.retention.runsPerOntology` (200, 10-5000) - Check-ups kept per ontology

**Build info (build args, not runtime env):**
- `GIT_SHA` / `GIT_REF` / `BUILD_TIME` - Docker build args set by `infra/deploy/update.sh` and CI; the API image exposes them as `KNECTA_GIT_SHA` / `KNECTA_GIT_REF` / `KNECTA_BUILD_TIME`, the web build as `VITE_GIT_SHA` / `VITE_GIT_REF` / `VITE_BUILD_TIME`. They feed the About page and the user menu commit line; unset shows "Not recorded".

**Observability:**
- `OTEL_ENABLED` - Enable OpenTelemetry (default: true)
- `OTEL_EXPORTER_OTLP_ENDPOINT` - OTEL Collector endpoint
- `UPTRACE_DSN` - Uptrace connection string

## Common Patterns

### Adding a New API Endpoint
1. Create controller method with decorators for auth/RBAC
2. Add service method with business logic
3. Annotate it for the API reference (see "MANDATORY: Keep the API docs current"; steps in `docs/DEVELOPMENT.md`, "Adding New API Endpoints")
4. Add unit + integration tests
5. Update the written docs (same section)

### Adding a New Setting
1. Update Zod schema for validation
2. Add migration if schema structure changes
3. Update TypeScript types
4. Add frontend UI if user-facing


## Working with multiple agents

- Keep shared instructions in `AGENTS.md`. Put only tool-specific notes in `CLAUDE.md` (or the equivalent file of another tool). Never paste `AGENTS.md` content into `CLAUDE.md`: `node scripts/check-agent-sync.mjs` verifies it and runs in CI.
- Claude Code delegates by domain to the subagents in `.claude/agents/` (backend, frontend, database, testing, docs, ops); the rules are in `CLAUDE.md`. Other agents follow the same domain docs (`docs/specs/*`, `docs/UX-DESIGN-SYSTEM.md`) directly.
- Slash commands are not shared between tools (`.claude/commands/` is Claude-only); keep them thin and put real procedures in a script under `scripts/` so any agent can run them (`/validate` → `scripts/validate.mjs`, `/run-migrations` → `scripts/run-migrations.mjs`; shared helpers in `scripts/lib/`).
- Agents work in separate worktrees on separate branches (see above), so concurrent agents don't collide.
- Git operations that change state (pull, merge, push, commit, worktree and branch management, PRs) are done by the agent that owns the issue, never by a helper agent.
