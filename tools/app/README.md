# Knecta CLI (`app`)

A cross-platform CLI for managing the Knecta development environment and interacting with the API.

## Features

- **Configuration** - Configure target server URL (works with any deployed instance)
- **Development Environment** - Start, stop, rebuild Docker services
- **Testing** - Run API tests (Jest), Web tests (Vitest), E2E tests
- **Database** - Prisma migrations, seeding, and Prisma Studio
- **Authentication** - Login via device authorization flow (like GitHub CLI)
- **API Commands** - Manage users, allowlist, and settings
- **AI usage** - See and download the tokens used
- **Change history** - Read what changed in a semantic model or a business layer
- **Storage** - Upload, download, and manage cloud storage objects
- **Folder Sync** - Synchronize local folders to cloud storage with change detection
- **Interactive Mode** - Menu-driven interface for easy navigation

## Installation

### From Repository Root

```bash
# Install dependencies
npm install

# Build the CLI
cd tools/app && npm run build

# Run via npm script (from repo root)
npm run app start
npm run app --help
```

### Link Globally (Recommended)

```bash
cd tools/app
npm link

# Now you can use 'app' directly from anywhere
app start
app test api watch
app auth login
```

## Quick Start

```bash
# Start development environment
app start

# Or with OpenTelemetry observability
app start --otel

# Check service status
app status

# Run tests
app test

# Open interactive mode
app
```

## Usage Modes

### Interactive Mode

Run `app` with no arguments to launch the interactive menu. It opens with the
Knecta banner in a frame, the configured server and (when logged in) your
email, then the menu; sub-menus are titled with a breadcrumb
(`Knecta v1.0.0 · Development`):

```
$ app

╭──────────────────────────────────────────────────────╮
│                                                      │
│  Knecta v1.0.0 · Menu                                │
│                                                      │
│  ⣴⣿⣷⡀⠀⠀⠀⠀⣴⣶⣄                                         │
│  ⠙⣿⡟⠀⠀⢀⣠⣼⠿⣿⠟                                         │
│  ⣠⣿⣧⣤⣶⠿⠋⠁      knecta                                │
│  ⣿⣿⣿⣏          Turn your databases into knowledge    │
│  ⠙⣿⡟⠛⠿⣶⣄⡀      your whole team can ask.              │
│  ⣠⣿⣧⠀⠀⠈⠙⢻⣶⣿⣦                                         │
│  ⠻⣿⡿⠁⠀⠀⠀⠀⠻⠿⠋                                         │
│                                                      │
│  Server: http://localhost:8319/api                   │
│                                                      │
╰──────────────────────────────────────────────────────╯

Choose an area
❯ Development     start, stop, rebuild
  Testing         run tests, typecheck
  Database        prisma operations
  Authentication  login, logout
  API             users, allowlist, settings
  Storage         upload, download, list
  Sync folder     sync files to cloud
  Settings        API URL, config
  ──────────────
  Exit

↑↓ move  ·  enter select  ·  ctrl-c exit
```

### Command Mode

Run commands directly:

```bash
app start              # Start all services
app test api watch     # Run API tests in watch mode
app prisma migrate     # Apply database migrations
app auth login         # Authenticate via browser
app allowlist add      # Add email to allowlist
```

![Top of the app --help output: the Knecta banner, the global options and the first commands](../../docs/ux/screenshots/cli-help.png)

*The start of `app --help`.*

## Commands

### Configuration

| Command | Description |
|---------|-------------|
| `app config show` | Show current configuration |
| `app config set-url [url]` | Set App URL (API URL derived automatically) |
| `app config reset` | Reset configuration to defaults |

### Development

| Command | Description |
|---------|-------------|
| `app start [service] [--otel]` | Start all or specific service |
| `app stop [service]` | Stop all or specific service |
| `app restart [service]` | Restart services |
| `app rebuild [service] [--otel]` | Rebuild and restart |
| `app logs [service]` | Follow service logs |
| `app status` | Show service status |
| `app clean` | Stop and remove volumes |

### Testing

| Command | Description |
|---------|-------------|
| `app test` | Run type checks + unit tests |
| `app test all` | Run all tests including E2E |
| `app test typecheck` | Type check only |
| `app test coverage` | API and web tests with coverage |
| `app test api [mode]` | API tests (watch, coverage, unit, e2e) |
| `app test web [mode]` | Web tests (watch, coverage, ui) |
| `app test e2e` | E2E tests |

### Database (Prisma)

| Command | Description |
|---------|-------------|
| `app prisma generate` | Generate Prisma client |
| `app prisma migrate` | Apply migrations |
| `app prisma migrate status` | Check migration status |
| `app prisma push` | Push schema (dev) |
| `app prisma seed` | Seed database |
| `app prisma studio` | Open Prisma Studio |
| `app prisma reset` | Reset database |

### Authentication

| Command | Description |
|---------|-------------|
| `app auth login` | Login via device flow |
| `app auth test-login <email>` | Test login without OAuth (dev only) |
| `app auth logout` | Clear credentials |
| `app auth status` | Show auth status |
| `app auth whoami` | Show current user |
| `app auth token` | Print access token |

#### Test Authentication (Development Only)

For development and E2E testing, you can bypass OAuth using the test login command:

```bash
# Login as test user with default role (viewer)
app auth test-login test@example.com

# Login as admin
app auth test-login admin@test.local --role admin

# Login as contributor
app auth test-login user@test.local -r contributor
```

**Options:**
- `-r, --role <role>` - Role to assign: `admin`, `contributor`, or `viewer` (default: `viewer`)

**Note:** This command only works when the API is running in development mode (`NODE_ENV !== 'production'`). It is designed for automated testing and local development workflows.

### API Commands

| Command | Description |
|---------|-------------|
| `app health` | Check API health |
| `app users list` | List users (admin) |
| `app users get <id>` | Get user by ID |
| `app allowlist list` | List allowlisted emails |
| `app allowlist add [email]` | Add to allowlist |
| `app allowlist remove <id>` | Remove from allowlist |
| `app settings get` | Get user settings |
| `app settings set <key> <value>` | Update setting |
| `app settings system` | Get system settings |

### Storage

| Command | Description |
|---------|-------------|
| `app storage list` | List storage objects (paginated) |
| `app storage get <id>` | Get object metadata |
| `app storage download <id>` | Get signed download URL |
| `app storage upload <file>` | Upload file to storage |
| `app storage delete <id>` | Delete object |

**Options:**
- `--page` - Page number for list
- `--limit` - Items per page
- `--status` - Filter by status (pending, uploading, processing, ready, failed)
- `--json` - Output as JSON
- `--open` - Open download URL in browser
- `--force` - Delete without confirmation

The API refuses a file over its size limit (413) or of a type it does not allow (415). By default it allows JPEG, PNG, GIF, WebP, PDF, CSV and Excel files (`docs/API.md`, "Upload limits").

### Folder Sync

| Command | Description |
|---------|-------------|
| `app sync init <folder>` | Initialize folder for sync |
| `app sync run <folder>` | Synchronize files to cloud |
| `app sync status <folder>` | Show sync status and stats |
| `app sync reset <folder>` | Reset sync tracking |

**Options:**
- `--dry-run` - Preview changes without uploading
- `--verbose` - Show detailed progress
- `--force` - Reset without confirmation

The sync feature uses a local SQLite database (sync.db) to track file state and detect changes.

### Benchmarks

Answer benchmarks and component checks (docs/specs/BENCHMARKS.md). Reading needs `benchmarks:read`; the other commands need `benchmarks:run` (install and restore also `ontologies:write`). The CLI prints what the API returns; it computes no figure.

| Command | Description |
|---------|-------------|
| `app benchmarks suites` | List suites with their install state |
| `app benchmarks install [suite]` | Install a suite (default `knecta-fixture`) |
| `app benchmarks restore [suite]` | Restore factory settings (`--remove-generated` also deletes the generated variant) |
| `app benchmarks uninstall <suite>` | Uninstall a suite: database, connection, semantic model and ontology (benchmark results stay; needs `benchmarks:run`) |
| `app benchmarks checks [suite]` | Run the component checks (no chat-model call); `--latest` shows the last run |
| `app benchmarks list` | List benchmarks with their headline |
| `app benchmarks run --arm <spec>` | Start a benchmark (spends LLM budget); `--estimate` only prints trials, spend and time |
| `app benchmarks show <id>` | Status, progress, spend and scorecard |
| `app benchmarks compare <id>` | Compare with a baseline (`--baseline <id>`, default the stored one) |
| `app benchmarks export <id>` | Download the scorecard (`--format json\|csv`, `-o <file>` or `-o -` for stdout) |
| `app benchmarks cancel <id>` | Cancel a queued or running benchmark |

`install`, `restore`, `uninstall` and `checks` return once the work has started; with `--wait` they print one line per change, such as `Step 2 of 6: load data (12%)`, until it ends (not with `--json`). `checks --latest` shows the step of a running check.

**`run` options:** `--suite <key>`, `--name`, `--arm <spec>` (repeatable; see below), `--control` (a schema-only twin per ontology arm, for the ontology lift), `--agent-mode standard|deep_research` (Data Agent mode of every ontology arm; control arms stay schema-only), `--category`, `--question`, `--trials`, `--budget`, `--timeout`, `--baseline`, `--wait` (poll every `--interval` seconds; exit 1 when the benchmark ends failed or cancelled).

**What an arm can be:**

| `--arm` | Meaning |
|---|---|
| `model:<id>` | The registered model with this id (Administration > LLM providers), with its settings for each step |
| `model:<display name>` | The same by its name; upper and lower case are the same |
| `provider[:model]` | A provider type and a model name at it, for example `openai` or `anthropic:<model>`; a registered model's settings take no part |
| `key=value,…` | `modelId`, or `provider` or `providerId` with `model`; also `mode=ontology\|schema_only`, `semantics=gold\|generated`, `label`, `ref` |

`mode`, `semantics`, `label` and `ref` can also follow `model:…`, for example `--arm "model:Large,label=First"`.

A name of several models, or of none, is refused with the list of models and their ids; nothing starts. With `llm_providers:write` every model is found, those that are off too. Without it, only the models you can ask with are; an id always works. A model that is off can be measured, one whose provider is off cannot.

```bash
app benchmarks run --arm "model:Large" --arm "model:Small" --control --estimate   # compare two registered models; starts nothing
```

A cost is shown as `unknown`, never as 0, when no price is known for the model (`docs/specs/BENCHMARKS.md`, "Cost"). The budget cannot stop such spend.

`install`, `restore`, `uninstall` and `checks` also take `--wait` (exit 1 when the operation fails). Every command except `export` takes `--json`.

### Data Agent diagnostics

The record of what an answer ran with and what happened, from the terminal (`docs/specs/DATA_AGENT.md` §17, `docs/API.md`, "Diagnostics downloads" and "Administrator diagnostics"). Log in first with `app auth login`. The CLI prints or writes what the API returns; it computes, filters and redacts nothing itself.

| Command | Description | Permission |
|---------|-------------|------------|
| `app data-agent diagnostics show <chatId> <messageId>` | Diagnostics of one answer of your own chat: printed as Markdown, or written with `--out` | `data_agent:read` |
| `app data-agent diagnostics show <messageId> --ontology <id>` | One answer of any user on that ontology (a chat id given first is ignored) | `data_agent:diagnostics` |
| `app data-agent diagnostics chat <chatId>` | Every finished answer of one of your chats | `data_agent:read` |
| `app data-agent diagnostics list --ontology <id>` | Summaries of all users' answers on an ontology as a table, newest first | `data_agent:diagnostics` |
| `app data-agent diagnostics export --ontology <id>` | Write the diagnostics of the matching answers to a file | `data_agent:diagnostics` |

![A table of answers with time, user, mode, outcome, tier, duration, model calls, cost, rating, message id and signals](../../docs/ux/screenshots/cli-diagnostics-list.png)

*`app data-agent diagnostics list` (sample data).*

**Options**

| Option | Commands | Meaning and default |
|--------|----------|---------------------|
| `--level <level>` | `show`, `chat`, `export` | `shareable` (redacted, default) or `full` (the stored record, can hold data values) |
| `--format <format>` | `show` | `json` or `md`. Default `md`; `json` when `--out` ends in `.json` |
| `--format <format>` | `chat` | `json`, `jsonl` or `md`. Default: the extension of `--out` when it is one of these, else `md` |
| `--format <format>` | `export` | `jsonl` or `md`. Default `jsonl`; `md` when `--out` ends in `.md` |
| `--out <file>` | `show`, `chat` | Write to this file. Without it, or with `-`, the document is printed |
| `--out <file>` | `export` | File to write. Default: the name the API gives, in the current directory. `-` writes to stdout |
| `--force` | `show`, `chat`, `export` | Overwrite an existing file |
| `--from <when>`, `--to <when>` | `list`, `export` | Answers created at or after `--from` and before `--to` (exclusive) |
| `--outcome <outcome>` | `list`, `export` | `answer`, `clarification`, `cannot_answer`, `error`, `stopped` |
| `--mode <mode>` | `list`, `export` | `standard`, `deep_research` |
| `--rating <rating>` | `list`, `export` | `up`, `down`, `none` (no feedback) |
| `--signal <code>` | `list`, `export` | `repair_used`, `fallback_taken`, `stream_fallback`, `llm_retry`, `llm_timeout`, `degenerate_output`, `slow_call`, `result_truncated`, `guard_fired`, `check_inconclusive`, `clarification_asked`, `cannot_answer`, `budget_exhausted`, `submit_rejected` |
| `--user <id>` | `list`, `export` | Only the chats of this user (user id) |
| `--page <n>`, `--page-size <n>` | `list` | Page (default 1) and answers per page (default 50, at most 100) |
| `--json` | `list` | Print the data the API returned (user ids whole; the table shortens them) |

**Examples**

```bash
# Failed answers of an ontology since 1 December 2026
app data-agent diagnostics list --ontology <ontologyId> --outcome error --from 2026-12-01

# The answers users rated down, as a file (jsonl, shareable)
app data-agent diagnostics export --ontology <ontologyId> --rating down --out rated-down.jsonl

# One of your answers as Markdown in the terminal
app data-agent diagnostics show <chatId> <messageId>

# Pipe an export: stdout carries only the file
app data-agent diagnostics export --ontology <ontologyId> --out - | wc -l
```

**Rules**

- **Level.** The default is `shareable`. `--level full` prints "A full bundle can hold data values. Keep it inside your deployment." and carries on; it never prompts.
- **Dates.** A plain date `YYYY-MM-DD` is midnight UTC of that day, so `--to 2026-12-31` leaves out 31 December. Otherwise give an ISO 8601 date and time with a zone (`2026-12-31T08:00:00Z`).
- **Files.** An existing file is not overwritten without `--force`.
- **Output.** When the document goes to stdout, notices go to stderr. Errors always go to stderr and the exit code is 1.
- **Large exports.** One export holds at most the newest 500 matching answers. When more match, the CLI says "Exported the newest N of M answers. Narrow the filters to get the rest."

**Errors**

| API status | Message |
|------------|---------|
| 404 | "Diagnostics are switched off or the id was not found." (`dataAgent.diagnostics.enabled`, or an unknown id, or a chat that is not yours) |
| 403 | "Not allowed. This needs the `<permission>` permission." |
| 429 | "Too many downloads. Try again in N seconds." (or "Try again later.") |

**Hand diagnostics to an analyst or a coding agent**

```bash
app auth login
app data-agent diagnostics list --ontology <ontologyId> --from 2026-12-01     # see what there is
app data-agent diagnostics export --ontology <ontologyId> --from 2026-12-01 \
  --level shareable --out diagnostics.jsonl
```

`diagnostics.jsonl` holds one answer per line. `shareable` removes SQL literals and values of the data, but it does not prove that none is left (`docs/specs/DATA_AGENT.md` §17, "Residual risk"): read the file before you send it outside your organisation.

### Ontology Doctor

Check from a terminal or a pipeline that an ontology still matches its data (design record: `docs/research/ontology-doctor.md`). The CLI signs in only through `app auth login`; the API routes accept a personal access token, the CLI does not take one. Reading needs `ontologies:read`; `run` needs `ontologies:write`. The CLI prints what the API returns; it works out no verdict and no count.

| Command | Description |
|---------|-------------|
| `app doctor run --ontology <id>` | Start a check-up; with `--wait`, wait for it and print the result |
| `app doctor status --ontology <id>` | Latest completed check-up (verdict, counts, layers), the next one, and a run that is queued or running |
| `app doctor history --ontology <id>` | Table of runs, newest first |
| `app doctor report --ontology <id>` | Write the report of a run, as the API sends it |

**Options**

Every command needs `--ontology <id>`.

| Option | Commands | Meaning and default |
|--------|----------|---------------------|
| `--full` | `run` | Full examination: also tests relationships, metrics and verified queries (up to 2 hours). Without it, a check-up |
| `--wait` | `run` | Poll until the run ends, then print the verdict, the counts, the layers and the open breaking findings (code, subject, treatment action; at most 50), then what each code means. With `--fail-on degraded` the degraded findings follow, also at most 50, so an exit 1 always names a finding. A finding that a check-up kept from the last full examination is marked: the next full examination tests it again |
| `--fail-on <level>` | `run` | With `--wait`, exit 1 on open findings of this level: `breaking` (default), or `degraded` (which includes breaking). Without `--wait` it is a usage error |
| `--interval <seconds>` | `run` | Seconds between two polls with `--wait`, a whole number of 1 or more. Default 5 |
| `--json` | `run`, `status`, `history` | Print JSON. `run` prints the started run, or with `--wait` the ended run (its findings are not included: use `report`) |
| `--limit <n>` | `history` | How many runs to list. Default 20 |
| `--run <id>` | `report` | The run to report. Default: the latest completed run |
| `--format <format>` | `report` | `json` (default) or `md` |
| `--out <file>` | `report` | File to write, byte for byte what the API sends; an existing file is replaced. Without it, or with `-`, the report goes to stdout |

![Result of a check-up with its verdict, finding counts, layer table, an inconclusive warning and the breaking findings with their treatments](../../docs/ux/screenshots/cli-doctor-run.png)

*`app doctor run --wait` (sample data).*

![History table of check-ups with tier, trigger, status, verdict, counts and duration](../../docs/ux/screenshots/cli-doctor-history.png)

*`app doctor history` (sample data).*

**Exit codes**

| Code | Meaning |
|------|---------|
| 0 | Done. With `run --wait`: the run completed and nothing of the `--fail-on` level is open. Without `--wait`, `run` exits 0 as soon as the run has started |
| 1 | `run --wait` only: the `--fail-on` level is open, or the run failed or was cancelled |
| 2 | Usage or API error: a wrong option, not signed in, a refused request, a run already in progress on the ontology, or the wait gave up |
| 130 | Ctrl-C while waiting. The CLI stops waiting; the run goes on on the server |

`status`, `history` and `report` exit 0 or 2: the verdict does not change their exit code. Errors go to stderr. When `report` is refused, for example because the run is not completed or after more than 20 reports in a minute, no file is written and an existing one stays as it was. An empty `--ontology` or `--run` is an error, so an unset variable never reports another run.

**Progress.** While it waits, `run --wait` prints where the run is, when the step changes and at most once a minute within a step, and `status` shows the same for a live run:

```
Step 7 of 10 · Prove relationships · 86 of 200
```

A check-up has 7 steps and a full examination 10. The counts appear only in the steps that count items (relationships, metrics, verified queries).

**Waiting.** A failed poll (network, API restart, rate limit) is tried again, up to 30 in a row. The wait also gives up after 3 hours. In both cases the exit code is 2 and the run is not touched.

**Layer notes.** What a layer left out is printed under the layer table, one sentence per note, with the words of the web page: "Warehouse: 66 column types were not compared." `--json` keeps the codes of the API (`types_not_compared:66`).

**Inconclusive results.** A check that could not run is never a pass. The counts show how many checks were inconclusive, the layer table marks the layer, and a line says so: "Warning: 1 check could not be decided; not fully examined: business ontology. This is not a clean result." Neither `--fail-on` level counts inconclusive checks, so the exit code can be 0 while the warning is shown: read it, or read `counts.inconclusive` and the `layers` of the `--json` output. With `run --wait --json` the warning goes to stderr.

**In a pipeline**

`--fail-on` needs `--wait`: without it there is no result to fail on, so the command is refused with exit code 2 and nothing is started. This step stops the pipeline when the ontology is broken and keeps the report of that run:

```bash
#!/usr/bin/env bash
# The machine has signed in with `app auth login` and the session is still valid.
app doctor run --ontology "$ONTOLOGY_ID" --wait --fail-on degraded --json > doctor-run.json
code=$?

# Keep the report of this run. --run matters: after a failed run,
# the default is the older, latest completed run.
if [ "$code" -le 1 ] && [ "$(jq -r .status doctor-run.json)" = completed ]; then
  app doctor report --ontology "$ONTOLOGY_ID" --run "$(jq -r .id doctor-run.json)" \
    --format md --out doctor-report.md
fi

exit "$code"
```

### AI usage

The tokens Knecta used, from the terminal (`docs/specs/AI-USAGE.md`). Tokens only, never money. Log in first with `app auth login`.

| Command | Description | Permission |
|---------|-------------|------------|
| `app ai-usage me` | Your tokens today against your daily cap (or "No daily limit"), when the count starts again, your totals by token type and your top five features | none |
| `app ai-usage summary` | Totals, the five token types, by feature, by model, and the 25 people with the most tokens, with today's use and cap | `ai_usage:read` |
| `app ai-usage export` | Save the figures as a CSV or JSON file | `ai_usage:read` |

**Options**

| Option | Commands | Meaning and default |
|--------|----------|---------------------|
| `--from <day>`, `--to <day>` | all | UTC days `YYYY-MM-DD`, both included, at most 366. Default: the last 30 days |
| `--user <email or id>` | `summary`, `export` | Only this person. An email must be the whole address, and also needs `users:read`. `summary` then shows that person's budget in place of the list of people |
| `--feature <code>` | `summary`, `export` | Only this feature; `--help` lists the codes |
| `--model <name>` | `summary`, `export` | Only this model (the exact name) |
| `--json` | `me`, `summary` | Print the data the API returned. For `summary` it leaves out the list of people |
| `--detail <detail>` | `export` | One row per person and day (`daily`, default), also per feature and model (`daily_feature_model`), or per model call (`calls`, the newest 100,000) |
| `--format <format>` | `export` | `csv` (default) or `json`; `json` when `--out` ends in `.json` |
| `--out <file>` | `export` | File to write. Default: the name the API gives, in the current directory. `-` writes to stdout |
| `--force` | `export` | Overwrite an existing file |

```bash
# Your own use this month
app ai-usage me --from 2026-12-01

# One person's Deep research tokens
app ai-usage summary --user lucia.vargas@example.com --feature deep_research

# Every model call of December as JSON
app ai-usage export --detail calls --from 2026-12-01 --to 2026-12-31 --out december.json
```

`export` prints the path and the number of rows, and says so when the file was cut. Errors go to stderr and the exit code is 1. Without the permission the CLI prints the sentence of the API, such as "Missing permissions: ai_usage:read".

**When your daily budget is used up**, a command that the API refuses for it prints when you can go on, on two lines. No command starts such work today (benchmarks are never refused), so this is for commands to come:

```
Daily AI budget reached (2,000,000 of 2,000,000 tokens).
You can try again at 12:00 AM UTC, in 2 h 14 min.
```

### Change history

What changed in a semantic model, or in the business layer of an ontology, who changed it and when (`docs/specs/CHANGE-HISTORY.md`). Read-only: restore and pin are done in the web app. Log in first with `app auth login`; the API routes accept a personal access token, the CLI does not take one.

| Command | Description |
|---------|-------------|
| `app history list` | The versions, newest first: time, person, action, elements, and marks such as "Current" or "Before import" |
| `app history show <version>` | One version: the elements it changed, the elements it only affected, which parts of them changed, and what uses them |

**Options**

| Option | Commands | Meaning and default |
|--------|----------|---------------------|
| `--model <id>` | both | A semantic model. Needs `semantic_models:read` |
| `--ontology <id>` | both | The business layer of an ontology. Needs `ontologies:read` |
| `--limit <n>` | `list` | How many versions to list, 1 to 1,000. Default 25 |
| `--json` | both | Print JSON. For `show` the elements are in `items`, each with its state before and after |

Give exactly one of `--model` and `--ontology`. An empty id is an error, so an unset variable never reads something else.

```bash
# The last 25 versions of a semantic model
app history list --model <id>

# What version 48 changed
app history show 48 --model <id>

# The last 100 versions of a business layer, as JSON
app history list --ontology <id> --limit 100 --json > history.json
```

- **Times** are in the time zone of your profile, with the zone named, or in UTC with the global flag `--utc` (see [Times](#times)). In `--json` they are ISO 8601 in UTC, as the API gives them.
- **Renamed domains.** `list` and `show` name the domains that an Excel import renamed, at most 3 and how many more: `Imported; renamed the domain Sales to Selling`.
- **Generation context.** `list` and `show` say what changed in it: `Context updated: 1 note added, 2 files replaced`. A run that updated only what a changed context affects reads `Regenerated: what a changed context affects`.
- **"No person"** means that no person is recorded: Knecta made the version (a baseline, for example), or the account was deleted since.
- **"Unrecorded change before"** means that something changed before that version without being recorded.
- **"(affected)"** after an element in the list means that the version changed no element: only the check result of these ones changed.
- **"Used by"** counts what uses the element today, not at the time of the version. **"Not known"** means that Knecta could not tell. It never means "nothing".
- **Large versions.** `show` includes at most 2,000 elements and says how many there are in all; with `--json` that warning goes to stderr.
- **`--json` can hold your definitions**: descriptions, expressions and dataset queries. Treat the file as you treat the model.

**Exit codes.** 0 done, 2 a wrong option or an error of the API (not signed in, no permission, unknown version). Errors go to stderr.

## Configuration

The CLI can be configured to work with any deployed instance of the application, not just localhost.

### Configuring the Server URL

The CLI needs to know where your application is deployed. You only need to provide the **App URL** - the API URL is automatically derived by appending `/api`.

**Three ways to configure:**

1. **Interactive mode** (Recommended for first-time setup):
   ```bash
   app config set-url
   # Prompts for URL and tests the connection
   ```

2. **Command line**:
   ```bash
   app config set-url https://myapp.com
   ```

3. **Environment variable**:
   ```bash
   export APP_URL=https://myapp.com
   app auth login
   ```

**URL Priority**: Environment variable (`APP_URL`) > Saved config > Default (`http://localhost:8319`)

**Examples:**
```bash
# Configure for production server
app config set-url https://myapp.company.com

# View current configuration
app config show

# Reset to default (localhost)
app config reset
```

### Login Flow URL Prompt

If you try to login without configuring a URL, the CLI shows the default and asks whether to configure it first (the default answer is No):
```bash
$ app auth login
! No App URL configured.
  Default URL: http://localhost:8319

? Would you like to configure the App URL first? Yes
? Enter App URL (e.g., https://myapp.com): https://myapp.company.com
✔ App URL set to: https://myapp.company.com
```

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `APP_URL` | Application URL | `http://localhost:8319` |
| `APP_API_URL` | API base URL (if different from APP_URL/api) | Derived from `APP_URL` |
| `APP_CONFIG_DIR` | Config directory | `~/.config/app` |
| `APP_NO_EMOJI` | Disable emojis in command output | `0` |
| `NO_COLOR` | Turn colour off (any non-empty value) | unset |
| `FORCE_COLOR` | Keep colour when piped (`0` leaves it off) | unset |
| `COLORTERM` | `truecolor` or `24bit` for 24-bit brand colours | unset |

### Times

Times print in the time zone of your profile (`GET /api/auth/me`), else the machine's zone, with the zone named: `2026-12-26 09:14 America/Mexico_City`. A table names the zone once, in the column header.

- The global flag `--utc` prints them in UTC: `2026-12-26 15:14 UTC`.
- `--json` output and report and export files are unchanged: they are as the API sends them, in UTC.
- `app sync status` uses the machine's zone without asking the server; so does `app auth status` once the token has expired.
- The daily AI budget still starts again at 12:00 AM UTC, and is printed so. `--from` and `--to` still mean UTC days.

### Output and colour

The CLI uses Knecta's Petrol & Copper brand (the web UI's dark-scheme
tokens: petrol `#6cb4e8`, light petrol `#9acff2`, copper `#fb923c`); status
lines keep the terminal's own green, yellow and red, with `✔` and `✖` glyphs.

- Colour is on in a terminal and off when output is piped or redirected.
- `NO_COLOR=1`, `TERM=dumb` or `--no-color` turn it off everywhere (banner,
  menus, tables, boxes). `FORCE_COLOR=1` keeps it on in a pipe.
- Brand colours are 24-bit when `COLORTERM` is `truecolor` or `24bit`, and
  the nearest of the xterm 256 colours otherwise.
- `app --help` prints the banner above the help: the large mark and tagline
  at 60 columns or more, the small mark from 26, one line below that.
- `node scripts/demo-output.mjs` (after `npm run build`) prints every piece
  of the look with sample data, without a server or Docker.
- The mark is generated: `node scripts/render-brand-mark.mjs` rewrites
  `src/utils/brand-mark.ts`.

### Configuration Storage

Configuration is stored in `~/.config/app/config.json`:
```json
{
  "appUrl": "https://myapp.company.com"
}
```

### Token Storage

Authentication tokens are stored in `~/.config/app/auth.json` with restricted permissions (owner read/write only).

## Service URLs

After running `app start`:

| Service | URL |
|---------|-----|
| Application | http://localhost:8319 |
| API | http://localhost:8319/api |
| API reference | http://localhost:8319/api/docs |
| API Health | http://localhost:8319/api/health/live |
| Uptrace (with --otel) | http://localhost:14318 |

## Examples

### Working with Remote Servers

```bash
# Configure CLI to connect to staging environment
app config set-url https://staging.myapp.com

# Login to staging
app auth login

# Manage users on staging
app users list
app allowlist add newuser@company.com

# Switch back to local development
app config set-url http://localhost:8319
```

### Complete Development Workflow

```bash
# Start services
app start

# Apply database migrations
app prisma migrate

# Seed initial data
app prisma seed

# Run tests
app test

# View API logs
app logs api

# Stop when done
app stop
```

### Authentication Flow

```bash
# Login (opens browser)
app auth login
# → Opening browser to: http://localhost:8319/activate?code=ABCD-1234
# → Your code: ABCD-1234
# → Waiting for authorization...
# → Successfully authenticated as user@example.com

# Check who you are
app auth whoami
# → { "id": "...", "email": "user@example.com", "roles": ["Admin"] }

# Make API calls
app users list
app allowlist add new@example.com --notes "New team member"

# Logout
app auth logout
```

### Test Authentication (Development)

For automated testing or quick local development without OAuth:

```bash
# Quick admin login for testing
app auth test-login admin@test.local --role admin
# → ℹ Logging in as test user: admin@test.local (admin)
# → ✓ Logged in as admin@test.local with role: admin
# → Email:   admin@test.local
# → Roles:   admin

# Verify login
app auth whoami

# Now run commands as admin
app users list
```

### Interactive Allowlist Management

```bash
$ app allowlist add

? Email address to allowlist: newuser@company.com
? Notes (optional): Added for Q1 onboarding
? Add newuser@company.com to allowlist? Yes
✓ Added newuser@company.com to allowlist
```

### Storage Examples

```bash
# Upload a file
app storage upload ./document.pdf

# List all ready files
app storage list --status ready

# Download a file (opens in browser)
app storage download abc123 --open
```

### Folder Sync Examples

```bash
# Initialize a folder for syncing
app sync init ./my-project

# Preview what would be synced
app sync run ./my-project --dry-run

# Sync files to cloud
app sync run ./my-project --verbose

# Check sync status
app sync status ./my-project
```

## Development

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for information on extending the CLI.

## Troubleshooting

### "API container is not running"

Start the services first:
```bash
app start
```

### "Not authenticated"

Login first:
```bash
app auth login
```

### "Session expired"

Your token has expired. Login again:
```bash
app auth login
```

### "... doesn't exist, or you don't have access to it"

The id is unknown, or the connection, semantic model or ontology is not shared with you: the API gives one answer for both. Check the id, or ask the owner to share the item with you. "You can use this item, but not change it" means that it is shared with you for use only.

### Commands not found after `npm link`

Make sure npm's bin directory is in your PATH:
```bash
# Check where npm installs global binaries
npm config get prefix

# Add to PATH if needed (Windows PowerShell)
$env:PATH += ";$(npm config get prefix)"
```

## License

MIT
