<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/knecta-banner-dark.png">
    <img src="docs/brand/knecta-banner.png" alt="knecta: Ask your databases in plain English. Get answers you can trace." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/marinoscar/knecta/actions/workflows/ci.yml"><img src="https://github.com/marinoscar/knecta/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

**Knecta** (pronounced *"connect-a"*) is an open platform that connects your databases and turns them into an askable knowledge layer. Ask questions in plain English, get trusted answers backed by traceable SQL and full data lineage.

<p align="center">
  <a href="docs/UX-DESIGN-SYSTEM.md"><img src="docs/ux/screenshots/web-home-desktop-dark.png" alt="Knecta home, desktop" width="32%"></a>
  <a href="docs/UX-DESIGN-SYSTEM.md"><img src="docs/ux/screenshots/web-agent-desktop-dark.png" alt="The data agent answering a question, desktop" width="32%"></a>
  <a href="docs/UX-DESIGN-SYSTEM.md"><img src="docs/ux/screenshots/web-ontology-detail-desktop-dark.png" alt="An ontology graph, desktop" width="32%"></a>
  <br>
  <a href="docs/UX-DESIGN-SYSTEM.md"><img src="docs/ux/screenshots/web-agent-phone-dark.png" alt="The data agent on a phone" width="160"></a>
  <br>
  <sub>The web app on desktop and phone. More in the <a href="docs/UX-DESIGN-SYSTEM.md">UX design system</a>.</sub>
</p>

- **Connect.** PostgreSQL, MySQL, SQL Server, Databricks and Snowflake, with credentials encrypted (AES-256-GCM) and validated before saving.
- **Understand.** An AI agent introspects tables, columns, foreign keys and sample data into a semantic model that captures meaning, not just structure.
- **Model.** Datasets become nodes and relationships become edges in a Neo4j ontology, the single source of truth for how your data connects.
- **Ask.** Plain-English questions go through an agent that finds the datasets, joins and metrics in the ontology with code, not with the LLM, and can only use columns and joins the ontology contains. The answer streams as it is written.
- **Trace.** Every answer shows the datasets, joins, filters and time windows behind it, and every result is checked before you see it, and anything the agent could not verify, repaired or truncated is shown as a caveat.
- **Every surface.** A web app that works on phone and desktop, and a CLI.


---

## The Problem

Getting answers from structured data shouldn't require writing SQL. But today, non-technical users depend on analysts and engineers to query databases, wait for reports, and hope they asked the right question. Even technical users waste time reverse-engineering unfamiliar schemas, guessing column meanings, and validating join logic by hand.

Traditional text-to-SQL tools attempt to solve this but fall short: they hallucinate column names, produce incorrect joins, and have no way to verify their own output. The result is answers that look right but can't be trusted.

## How Knecta Solves It

Knecta takes an **ontology-based approach** that provides proper guardrails at every step, ensuring queries are structurally correct before they ever touch your database.

### The Pipeline

```
Connect  ──>  Understand  ──>  Model  ──>  Ask
```

1. **Connect** your databases (PostgreSQL, MySQL, SQL Server, Databricks, Snowflake). Credentials are stored with AES-256-GCM encryption and validated before saving.

2. **Understand** the schema automatically. An AI agent introspects tables, columns, data types, foreign keys, and sample data, building a rich [semantic model](https://en.wikipedia.org/wiki/Semantic_data_model) that captures not just structure, but meaning and relationships.

3. **Model** the data as a graph ontology (Neo4j). Datasets become nodes, relationships become edges. This graph is the single source of truth for how your data connects, eliminating guesswork and hallucinated joins.

4. **Ask** questions in plain English. The agent grounds your question in the ontology (matching fields, metrics, joins and filter values with code), writes SQL against that context, checks it against the ontology and a warehouse dry run, executes it read-only, verifies the result, and streams an explanation with full data lineage.

### Why Ontology-Based?

The ontology is what makes Knecta different from naive text-to-SQL:

- **No hallucinated columns or joins.** The agent can only reference columns and relationships that exist in the ontology. If the data isn't there, it tells you instead of guessing.
- **Verified results.** A verification phase checks the result against the question's expected shape, and joins are checked for row multiplication (fan-out) before and after the query runs. Failures trigger a revision or a visible caveat, never a silent error.
- **Scale through structure.** Join paths are resolved by graph code over the ontology, across any number of intermediate tables, in milliseconds. No LLM call explores the schema.
- **Consistent answers.** The semantic model defines canonical column names, types, and expressions. Every query is built against this authoritative definition, so the same question always produces the same query structure.

### The Data Agent: Grounded in Code, Measured on a Benchmark

Unlike simple text-to-SQL that sends one prompt and hopes for the best, Knecta's data agent separates what code can decide from what only a language model can. The stages below are described in full in [docs/specs/DATA_AGENT.md](docs/specs/DATA_AGENT.md).

| Stage | Done by | What it does |
|-------|---------|--------------|
| **Route** | LLM | Reads the grounded context, asks a clarifying question when it is critically ambiguous, and for a simple question writes the single query. A simple question takes 2 LLM calls in total. Switch off with `dataAgent.fastPath.enabled`. |
| **Check** | Code | Checks the simple query (datasets, declared joins, columns, fan-out, dry run) and repairs it once; otherwise the question goes to the Planner. |
| **Plan** | LLM | For analytical questions (several queries, Python or statistics): decides the steps. |
| **Ground** | Code, no LLM call | Retrieves the matching fields, metrics and datasets for this ontology, resolves the join tree (including bridge tables) between them, matches filter words to stored values, and finds similar verified queries. The result is a small context pack. |
| **SQL Builder** | LLM | Writes SQL using only the pack's columns and declared joins. A join that is not a declared relationship is rejected and regenerated once. |
| **Executor** | Code | Validates the SQL read-only, dry-runs it on the warehouse, repairs it once if the dry run fails, then runs it on a pooled connection with the row cap applied at the warehouse. Charts are built from the result rows. |
| **Verifier** | Code on every question; LLM-written checks only for analytical questions | Checks row count, grain, null keys, truncation and, for joins that can multiply a measure, that totals reconcile. Reports `passed`, `failed` or `inconclusive`; a failure sends the question back to the SQL Builder. |
| **Explainer** | LLM, streamed | Writes the answer token by token, with caveats first and full data lineage. |

Benchmarks measure the agent on a built-in suite of 83 questions: in Administration > Benchmarks, with `app benchmarks`, or with the developer runner (`cd apps/api && npm run benchmark:data-agent`). See [docs/TESTING.md](docs/TESTING.md#benchmarks).

## Features

- **Multi-database support** - PostgreSQL, MySQL, SQL Server, Databricks, Snowflake
- **AI-powered semantic modeling** - Automatically discovers schema, relationships, and business context
- **Graph ontology** - Neo4j-backed knowledge graph with interactive visualization
- **Natural language querying** - Ask questions in English, get SQL-backed answers, with metrics, value matching and verified queries from the ontology
- **Interactive charts** - Bar, line, pie, and scatter charts built in code from the result rows via MUI X Charts
- **Verification and caveats** - Result checks run on every answer; skipped checks, repairs and truncated results are always shown
- **Data lineage** - Every answer traces back to specific datasets, joins, and filters
- **Clarifying questions** - The agent asks for clarification when the question is ambiguous, saving compute and improving accuracy
- **User preferences** - The agent learns your terminology and conventions over time
- **Real-time progress** - SSE streaming shows each phase as it runs and the answer as it is written
- **Multi-provider LLM support** - OpenAI, Anthropic, and Azure OpenAI with per-chat selection
- **Enterprise auth** - Google or Microsoft single sign-on and/or email and password (an administrator sets passwords; no email needed, works air-gapped), JWT tokens, role-based access control (Admin / Contributor / Viewer). See [the sign-in guide](docs/guides/PASSWORD-SIGN-IN.md)
- **Encrypted credentials** - AES-256-GCM encryption for all stored database credentials
- **Audit trail** - All actions logged for compliance
- **About page** - Administration shows which source commit is deployed (web and API), when it started and the latest migration
- **MCP for AI apps** - Use Knecta from ChatGPT, Claude and Microsoft Copilot with OAuth consent and scoped access

## Use Knecta from ChatGPT, Claude and Copilot

Knecta is a remote MCP server. Connect an AI app and ask your data questions from it. The app signs in with OAuth, you approve what it may do on a Knecta consent page, and you can disconnect it at any time under **Settings** → **Connected apps**.

- **Address to give the app:** `<APP_URL>/api/data-agent/mcp` (HTTPS, and `APP_URL` must be that exact address).
- **Tools:** `list_ontologies`, `get_ontology`, `get_dataset_schema`, `list_concepts`, `get_concept` (read-only business concepts) and `ask_question`.
- **Clients:** ChatGPT, Claude (web, desktop, Claude Code), Microsoft Copilot Studio, Microsoft 365 Copilot agents and any other MCP client.

Optional settings in `infra/compose/.env`: `OAUTH_REFRESH_TTL_DAYS` (default 30) and `OAUTH_PRECONFIGURED_CLIENTS` (public clients created at startup). Admins manage the rest under **Administration** → **AI clients (MCP)**.

Setup steps, a preflight check and troubleshooting are in [docs/MCP-CLIENTS.md](docs/MCP-CLIENTS.md). The technical spec is [docs/specs/MCP.md](docs/specs/MCP.md).

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React, TypeScript, Material UI, MUI X Charts |
| Backend | NestJS, Fastify, TypeScript |
| Database | PostgreSQL (Prisma ORM) |
| Graph DB | Neo4j |
| AI/Agent | LangGraph, LangChain, OpenAI / Anthropic / Azure |
| Auth | Passport (Google OAuth), JWT |
| Infrastructure | Docker, Nginx, OpenTelemetry |

## Getting Started

### Prerequisites

- Docker and Docker Compose
- A sign-in method: Google or Microsoft OAuth credentials, or email and password (see [docs/guides/PASSWORD-SIGN-IN.md](docs/guides/PASSWORD-SIGN-IN.md))
- At least one LLM provider API key (OpenAI, Anthropic, or Azure OpenAI)

### Quick Start

```bash
# 1. Clone the repository
git clone <repo-url> && cd Knecta

# 2. Copy and configure environment variables
cp infra/compose/.env.example infra/compose/.env
# Edit .env with your Google OAuth credentials, LLM API keys, etc.

# 3. Start the development stack
cd infra/compose
docker compose -f base.compose.yml -f dev.compose.yml up
```

The application will be available at **http://localhost:8319**.

### Service URLs

| Service | URL |
|---------|-----|
| Application | http://localhost:8319 |
| API Docs (Swagger) | http://localhost:8319/api/docs |
| Neo4j Browser | http://localhost:7474 |

## Repository Structure

```
Knecta/
  apps/
    api/          # NestJS backend (Fastify adapter)
    web/          # React frontend (Vite)
  docs/           # Specifications and documentation (UI/UX: docs/UX-DESIGN-SYSTEM.md)
    brand/        # Logo masters, PNG exports, banners (docs/brand/README.md)
    ux/           # UI/UX screenshots
  infra/          # Docker Compose, Nginx, observability config
  scripts/
    brand/        # render-icons.mjs: regenerates every raster brand asset
  tools/app/      # The CLI
```

## Running Tests

```bash
# Backend tests (Jest + Supertest)
cd apps/api && npm test

# Frontend tests (Vitest + React Testing Library)
cd apps/web && npm test
```

## Data Agent documentation

- [Data Agent specification](docs/specs/DATA_AGENT.md): pipeline, grounding, joins, verification, events and limits.
- [Ontology specification](docs/specs/ONTOLOGY.md): the graph model, embeddings, rebuild and the value index.
- [Ontology experience](docs/ONTOLOGY-EXPERIENCE.md): the planned business view of an ontology (epic #202), with design mocks.
- [Research record](docs/research/data-agent-v2.md): the audit, the comparison with other products and the benchmark numbers behind Data Agent v2.
- [Semantic model quality](docs/research/semantic-model-quality.md): the review of the semantic model generation agent, the target design, the Ossie conformance plan and the UI mocks (epic #308).

## Design and brand

<img src="docs/brand/knecta-app-icon-512.png" alt="knecta app icon" width="96" align="left">

The **Graph K** mark is the letter K drawn as a knowledge graph: four petrol nodes on two edges that meet at a copper hub. The wordmark is always lowercase **knecta**. The colors are Petrol & Copper.

- [UX design system](docs/UX-DESIGN-SYSTEM.md): colors, typography, the page kit, accessibility and the CLI.
- [Brand kit](docs/brand/README.md): logos, PNG exports, color tokens, regenerating icons (`scripts/brand/`) and usage rules.

<br clear="left">
