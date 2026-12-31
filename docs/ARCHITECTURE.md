# System Architecture

**Enterprise Application Foundation**
**Version:** 1.0
**Last Updated:** December 2026

This document provides a comprehensive architectural overview of the Enterprise Application Foundation designed for AI-assisted development with specialized coding agents.

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [System Overview](#2-system-overview)
3. [Architecture Principles](#3-architecture-principles)
4. [Technology Stack](#4-technology-stack)
5. [Component Architecture](#5-component-architecture)
6. [Data Architecture](#6-data-architecture)
7. [Security Architecture](#7-security-architecture)
8. [API Architecture](#8-api-architecture)
9. [Frontend Architecture](#9-frontend-architecture)
10. [Infrastructure Architecture](#10-infrastructure-architecture)
11. [Observability Architecture](#11-observability-architecture)
12. [Testing Architecture](#12-testing-architecture)
13. [Agent-Based Development Model](#13-agent-based-development-model)
14. [Development Workflows](#14-development-workflows)
15. [Appendices](#15-appendices)

---

## 1. Executive Summary

### Purpose

The Enterprise Application Foundation is a production-grade web application template that establishes:

- **Secure Authentication**: OAuth 2.0 with Google or Microsoft, and optional email and password sign-in
- **Fine-Grained Authorization**: Role-Based Access Control (RBAC) with permissions
- **Flexible Configuration**: JSONB-based settings framework for system and user preferences
- **Enterprise Observability**: OpenTelemetry instrumentation with traces, metrics, and structured logs
- **Agent-Friendly Development**: Modular architecture designed for AI coding agent collaboration

On this foundation Knecta connects to warehouses and data lakes, generates semantic models, builds ontologies from them (or from a description of the business, before any data exists) and answers questions with the Data Agent (sections 5.5 to 5.7).

### Key Characteristics

| Aspect | Description |
|--------|-------------|
| **Architecture Style** | Monorepo with API-first design |
| **Hosting Model** | Same-origin (UI and API share base URL) |
| **Auth Strategy** | OAuth 2.0 or email and password, then JWT with refresh token rotation |
| **Access Control** | Email allowlist + RBAC (Admin/Contributor/Viewer) |
| **Data Storage** | PostgreSQL with Prisma ORM; Neo4j for ontology graphs |
| **Extensibility** | JSONB settings, modular NestJS structure |

### Target Audience

- **AI Coding Agents**: Primary consumers for automated development tasks
- **Backend Developers**: NestJS/Node.js engineers
- **Frontend Developers**: React/TypeScript engineers
- **DevOps Engineers**: Infrastructure and deployment specialists
- **Security Teams**: Security review and compliance

---

## 2. System Overview

### High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              NGINX REVERSE PROXY                             │
│                           (Security Headers, Routing)                        │
│                              http://localhost:8319                           │
├────────────────────────────────────┬────────────────────────────────────────┤
│         /* → Frontend (Web)        │           /api/* → Backend (API)       │
├────────────────────────────────────┼────────────────────────────────────────┤
│                                    │                                        │
│  ┌──────────────────────────────┐  │  ┌──────────────────────────────────┐  │
│  │       REACT FRONTEND         │  │  │       NESTJS + FASTIFY           │  │
│  │                              │  │  │                                  │  │
│  │  ┌────────────────────────┐  │  │  │  ┌────────────────────────────┐  │  │
│  │  │      Pages/Routes      │  │  │  │  │    Controllers/Guards      │  │  │
│  │  │  • Login               │  │  │  │  │  • AuthController          │  │  │
│  │  │  • Home                │  │  │  │  │  • UsersController         │  │  │
│  │  │  • User Settings       │  │  │  │  │  • SettingsController      │  │  │
│  │  │  • System Settings     │  │  │  │  │  • HealthController        │  │  │
│  │  │  • Device Activation   │  │  │  │  └────────────────────────────┘  │  │
│  │  └────────────────────────┘  │  │  │                                  │  │
│  │                              │  │  │  ┌────────────────────────────┐  │  │
│  │  ┌────────────────────────┐  │  │  │  │    Services/Business       │  │  │
│  │  │  Contexts/State        │  │  │  │  │    Logic Layer             │  │  │
│  │  │  • AuthContext         │  │  │  │  │  • AuthService             │  │  │
│  │  │  • ThemeContext        │  │  │  │  │  • UsersService            │  │  │
│  │  │  • SettingsContext     │  │  │  │  │  • SettingsService         │  │  │
│  │  └────────────────────────┘  │  │  │  │  • AllowlistService        │  │  │
│  │                              │  │  │  └────────────────────────────┘  │  │
│  │  ┌────────────────────────┐  │  │  │                                  │  │
│  │  │  Material UI (MUI)     │  │  │  │  ┌────────────────────────────┐  │  │
│  │  │  • Components          │  │  │  │  │    Prisma ORM              │  │  │
│  │  │  • Theming             │  │  │  │  │  • Database Access         │  │  │
│  │  │  • Responsive Design   │  │  │  │  │  • Query Building          │  │  │
│  │  └────────────────────────┘  │  │  │  │  • Migrations              │  │  │
│  │                              │  │  │  └────────────────────────────┘  │  │
│  └──────────────────────────────┘  │  └──────────────────────────────────┘  │
│                                    │                │                       │
│              Port 5173             │                │      Port 3000        │
└────────────────────────────────────┴────────────────┼───────────────────────┘
                                                      │
                                                      ▼
                                     ┌────────────────────────────────┐
                                     │        POSTGRESQL              │
                                     │                                │
                                     │  Core tables (section 6):      │
                                     │  • users, user_identities      │
                                     │  • roles, permissions          │
                                     │  • user_roles, role_permissions│
                                     │  • user_settings               │
                                     │  • system_settings             │
                                     │  • refresh_tokens              │
                                     │  • device_codes                │
                                     │  • allowed_emails              │
                                     │  • audit_events                │
                                     │                                │
                                     │           Port 5432            │
                                     └────────────────────────────────┘
                                                      │
                                                      ▼
                                     ┌────────────────────────────────┐
                                     │    OBSERVABILITY STACK         │
                                     │                                │
                                     │  • OTEL Collector              │
                                     │  • Uptrace (Traces/Metrics)    │
                                     │  • ClickHouse (Storage)        │
                                     │                                │
                                     │        Port 14318 (UI)         │
                                     └────────────────────────────────┘
```

The diagram shows the application foundation. The API also uses **Neo4j** (ontology graphs), **DuckDB** (in process: data lake connections and joins across connections), a **sandbox** container (Python steps of the Data Agent), customer warehouses (read-only) and LLM and embedding providers.

### Request Flow

```
┌──────┐    ┌───────┐    ┌─────────────┐    ┌──────────────┐    ┌────────────┐
│Client│───▶│ Nginx │───▶│ JwtAuthGuard│───▶│ RolesGuard   │───▶│ Controller │
└──────┘    └───────┘    └─────────────┘    └──────────────┘    └────────────┘
                              │                    │                   │
                              ▼                    ▼                   ▼
                         Validate JWT       Check Roles/        Business Logic
                         Load User          Permissions         Response
```

**Time budget (#828).** Nginx waits 65 seconds for `/api`. A route that reaches a warehouse or a model inside its request is marked `@RequestBudget()` and ends by itself after 50 seconds, with 504 `REQUEST_TIMED_OUT`: the caller gets a clear answer instead of the proxy's.

- **How.** The budget follows the request (`AsyncLocalStorage`, `apps/api/src/common/request-budget.ts`). At its end, the statements are cancelled on the warehouse where the driver can, and the model calls are aborted. One statement has at most 45 seconds.
- **Writes.** The 504 says that nothing was changed, so every write of such a route goes through `commitWithinBudget`. It does not start once the budget has ended; once it has started, no 504 is sent and the route answers with what it saved.
- **Shared work.** Work that serves more than one request, such as a catalog listing being cached, runs `outsideRequestBudget` and goes on.
- **Check.** `apps/api/test/architecture/request-budget-routes.spec.ts` fails for a route that reaches a warehouse or a model without a budget. Background work and event streams are listed there with the reason they need none.

---

## 3. Architecture Principles

### 3.1 Separation of Concerns

| Layer | Responsibility | Location |
|-------|---------------|----------|
| **Presentation** | User interaction, rendering, UX | `apps/web/` |
| **API Gateway** | HTTP handling, validation, auth | `apps/api/src/*/controllers/` |
| **Business Logic** | Domain rules, orchestration | `apps/api/src/*/services/` |
| **Data Access** | Database operations, queries | Prisma via services |
| **Infrastructure** | Routing, containers, config | `infra/` |

**Rule**: Frontend handles presentation only. All business logic resides in the API.

### 3.2 Same-Origin Hosting

All components served from the same base URL via Nginx reverse proxy:

| Path | Component | Purpose |
|------|-----------|---------|
| `/` | Frontend (React) | User interface |
| `/api/*` | Backend (NestJS) | REST API |
| `/api/docs` | API reference (Scalar API Reference, served by the API) | API documentation |
| `/api/openapi.json` | OpenAPI spec | Machine-readable API schema |

**Benefits**: No CORS complexity, simplified cookie handling, unified deployment.

### 3.3 Security by Default

- **Authentication Required**: All API endpoints require JWT unless explicitly marked `@Public()`
- **Authorization Enforced**: RBAC guards verify roles/permissions before controller execution
- **Input Validated**: Zod schemas validate all request payloads
- **Secrets Protected**: Environment variables only, never committed to source

### 3.4 API-First Design

- **Contract-Driven**: OpenAPI specification generated from code annotations
- **Versioned**: API paths support future versioning (`/api/v1/`)
- **Consistent**: Standardized response format for success and errors
- **Documented**: Every endpoint documented with Swagger decorators

### 3.5 Observable by Design

- **Traced**: OpenTelemetry auto-instrumentation for all HTTP and DB operations
- **Metered**: Request counts, durations, error rates exposed as metrics
- **Logged**: Structured JSON logging with correlation IDs
- **Health-Checked**: Liveness and readiness endpoints for orchestration

---

## 4. Technology Stack

### 4.1 Core Technologies

| Component | Technology | Version | Purpose |
|-----------|------------|---------|---------|
| **Runtime** | Node.js | 24 (images, CI) | Server runtime |
| **Language** | TypeScript | 5.x | Type safety |
| **Backend Framework** | NestJS | 11.x | API structure |
| **HTTP Adapter** | Fastify (`@nestjs/platform-fastify`) | 11.x | High-performance HTTP |
| **Frontend Framework** | React | 18.x | UI rendering |
| **UI Library** | Material UI (MUI) | 5.x | Component library |
| **Database** | PostgreSQL | 14+ | Data persistence |
| **ORM** | Prisma | 5.x | Database access |
| **Graph Database** | Neo4j | 5 (community) | Ontology graphs and vector search |
| **Analytical Engine** | DuckDB | - | Parquet on S3 or Azure Blob, joins across connections |

### 4.2 Authentication & Security

| Component | Technology | Purpose |
|-----------|------------|---------|
| **OAuth Strategy** | Passport.js | OAuth flow handling |
| **OAuth Providers** | Google OAuth 2.0, Microsoft (Azure AD) | Identity providers, both optional |
| **Password Hashing** | Argon2id | Optional email and password sign-in |
| **Token Format** | JWT (HS256) | Stateless authentication |
| **Validation** | Zod | Runtime schema validation |
| **Security Headers** | Nginx `add_header` | HTTP security headers |

### 4.3 Infrastructure

| Component | Technology | Purpose |
|-----------|------------|---------|
| **Containerization** | Docker | Application packaging |
| **Orchestration** | Docker Compose | Local development environment |
| **Reverse Proxy** | Nginx | Routing, SSL termination, headers |
| **Observability** | OpenTelemetry + Uptrace | Traces, metrics, logs |
| **Logging** | Pino | Structured JSON logging |

### 4.4 Testing

| Component | Technology | Purpose |
|-----------|------------|---------|
| **Backend Unit Tests** | Jest + jest-mock-extended | Service/guard testing with mocked Prisma |
| **Backend Integration** | Jest + Supertest | HTTP endpoint testing with mocked database |
| **Prisma Mocking** | jest-mock-extended (DeepMockProxy) | Type-safe database mocking |
| **Frontend Tests** | Vitest + React Testing Library | Component and context testing |
| **Frontend API Mocking** | MSW (Mock Service Worker) | Network request interception |
| **E2E (Optional)** | Playwright | Full system testing |

**Key Testing Characteristics:**
- Backend tests use **mocked PrismaService** by default (no real database required)
- Integration tests verify full HTTP request/response cycle with mocked data layer
- Frontend tests run in jsdom environment with MSW intercepting API calls
- Coverage thresholds: 70% minimum for frontend (enforced in vitest.config.ts)

---

## 5. Component Architecture

### 5.1 Repository Structure

```
Knecta/
├── apps/
│   ├── api/                          # Backend API (NestJS + Fastify)
│   │   ├── src/                      # One folder per area:
│   │   │   ├── auth/ users/ allowlist/ device-auth/ pat/ test-auth/ auth-status/
│   │   │   ├── oauth/ mcp/           # OAuth server and MCP endpoint
│   │   │   ├── connections/ discovery/ catalog/ data-imports/ storage/
│   │   │   ├── semantic-models/ ontologies/ neo-graph/ embedding/
│   │   │   ├── data-agent/ sandbox/ llm/ benchmarks/
│   │   │   ├── settings/ home/ about/ health/ notifications/
│   │   │   ├── common/ config/ prisma/ cli/
│   │   │   └── main.ts               # Application entry
│   │   ├── prisma/                   # schema.prisma, migrations/, seed.ts
│   │   ├── test/                     # Integration tests
│   │   └── Dockerfile
│   │
│   └── web/                          # Frontend (React + MUI)
│       ├── src/                      # components/, pages/, ui/ (kit), contexts/, hooks/,
│       │                             # services/, config/, theme/, types/, __tests__/
│       └── Dockerfile
│
├── tools/app/                        # `app` command line client
├── scripts/                          # Repository scripts (validate, migrations, checks)
├── docs/                             # Documentation
│   ├── ARCHITECTURE.md               # This document
│   ├── API.md                        # API reference
│   ├── SECURITY-ARCHITECTURE.md      # Security details
│   ├── specs/                        # Feature specifications
│   └── guides/                       # How-to guides
│
├── infra/
│   ├── compose/                      # base, dev, prod, otel and test compose files, .env.example
│   ├── nginx/nginx.conf              # Reverse proxy config
│   ├── otel/                         # Collector and Uptrace config
│   └── deploy/                       # Deployment scripts
│
├── .claude/agents/                   # AI agent configuration
├── AGENTS.md                         # Shared rules for coding agents
├── CLAUDE.md                         # Claude Code specifics
└── README.md                         # Project overview
```

### 5.2 Backend Module Structure

Each NestJS module follows a consistent pattern:

```
module-name/
├── module-name.module.ts         # Module definition
├── module-name.controller.ts     # HTTP endpoints
├── module-name.service.ts        # Business logic
├── dto/                          # Data Transfer Objects
│   ├── create-item.dto.ts
│   └── update-item.dto.ts
├── interfaces/                   # TypeScript interfaces
├── guards/                       # Module-specific guards
└── module-name.controller.spec.ts  # Unit tests
```

### 5.3 Frontend Component Structure

```
components/
├── ComponentName/
│   ├── ComponentName.tsx         # Component implementation
│   ├── ComponentName.test.tsx    # Component tests
│   └── index.ts                  # Barrel export

pages/
├── PageName/
│   ├── PageName.tsx              # Page component
│   ├── PageName.test.tsx         # Page tests
│   └── index.ts                  # Barrel export
```

### 5.4 Storage Subsystem

The storage system provides file upload and management capabilities with support for large files through resumable multipart uploads.

#### Architecture Overview

The storage system uses a provider abstraction pattern to support multiple cloud storage backends while maintaining a consistent API.

```
┌─────────────────────────────────────────────────────────────┐
│                    Storage Module                            │
├─────────────────────────────────────────────────────────────┤
│  Objects Controller                                          │
│  └── Upload/Download/CRUD endpoints                          │
├─────────────────────────────────────────────────────────────┤
│  Objects Service                                             │
│  └── Business logic, ownership validation                    │
├─────────────────────────────────────────────────────────────┤
│  Storage Provider Interface                                  │
│  ├── S3StorageProvider (implemented)                         │
│  └── other providers (not implemented)                       │
├─────────────────────────────────────────────────────────────┤
│  Object Processing Pipeline                                  │
│  └── Async post-upload processing with pluggable processors  │
└─────────────────────────────────────────────────────────────┘
```

#### Upload Flow

**1. Resumable Upload (Large Files)**:
   - Client calls `/api/storage/objects/upload/init` with file metadata
   - Server creates DB record, initializes S3 multipart, returns presigned URLs
   - Client uploads parts directly to S3 (bypasses application server)
   - Client calls `/api/storage/objects/:id/upload/complete` with part ETags
   - Server finalizes upload with S3, triggers processing pipeline

Both upload paths apply the size and type limits ([SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md#upload-validation)).

**2. Simple Upload (Small Files < 100MB)**:
   - Client sends file via multipart/form-data to `/api/storage/objects`
   - Server streams directly to S3
   - Processing pipeline triggered on completion

#### Processing Pipeline

Post-upload processing is handled asynchronously via NestJS EventEmitter:

```
ObjectUploadedEvent (emitted)
         ↓
ObjectProcessingService (orchestrator)
         ↓
Registered Processors (run in priority order)
         ↓
Results aggregated into object metadata
         ↓
Status updated: ready | failed
```

**Key Features:**
- Pluggable processor architecture
- Priority-based execution order
- Processors run asynchronously (non-blocking)
- Results stored in object metadata JSONB field
- Extensible for future processing needs (virus scanning, image resizing, etc.)

#### Database Schema

**storage_objects**:
- File metadata, status, storage key
- Owner reference (user_id)
- Processing results in JSONB metadata field

**storage_object_chunks**:
- Tracks multipart upload progress
- Part number, ETag, upload status
- Enables resume capability

#### Module Structure

```
apps/api/src/storage/
├── storage.module.ts                # Module definition
├── objects/
│   ├── objects.controller.ts        # HTTP endpoints
│   ├── objects.service.ts           # Business logic
│   ├── dto/                         # Data transfer objects
│   └── interfaces/
├── providers/
│   ├── storage-provider.interface.ts
│   └── s3/
└── processing/
    ├── object-processing.service.ts
    └── processors/
        └── base-processor.interface.ts
```

### 5.5 Warehouse Access (Data Agent)

The Data Agent and the semantic model agent reach customer warehouses (PostgreSQL, Snowflake, Parquet on S3 or Azure Blob through DuckDB) only through `DiscoveryService` and the drivers in `apps/api/src/connections/drivers/`. Agent SQL is read-only by construction: the shared validator (`read-only-sql.ts`) runs before any connection is used, and each driver adds an engine layer (read-only transaction, single-statement protocol, locked DuckDB configuration).

```
Executor step ──► runValidatedQuery (data-agent/agent/utils/validated-query.ts)
                    1. DiscoveryService.validateQuery ──► dry run (EXPLAIN)
                    2. on failure: one LLM repair, dry run again (else the step fails)
                    3. DiscoveryService.executeQuery ──► run once, row cap at the warehouse
                                │
                                ▼
                    WarehouseConnectionPool (connections/pool/)
                      key = connection id + hash(type, resolved params, database)
                      ≤ 4 sessions per key, 5 min idle expiry, ping before reuse,
                      evicted on connection update/delete, closed on shutdown
                                │
                                ▼
                    WarehouseSession (driver.openSession): read-only setup + timeout
```

- **Dry run instead of a pilot query.** The warehouse compiles and plans the statement without running it (`EXPLAIN`; `EXPLAIN USING TEXT` on Snowflake), so a SQL error costs one planning round trip, not a second execution.
- **Row cap at the warehouse.** No driver reads more than `maxRows + 1` rows (PostgreSQL cursor fetch, Snowflake streamed rows, DuckDB result stream). `truncated` reports that more rows existed, and the Explainer states it as a caveat.
- **Connection reuse.** Session setup (TCP, TLS, authentication, session settings; for DuckDB, the cloud extension and credentials) is paid once per pooled session instead of twice per step.
- **Timings.** Each query step emits `validateMs`, `connectMs` (0 when reused), `executeMs`, rows and truncation in its `tool_end` event; the benchmark reports warehouse time separately from LLM time.

Details: `docs/specs/DATABASE-CONNECTIONS.md` ("Read-only by construction", "Agent queries: dry run, row cap and connection pool") and `docs/specs/DATA_AGENT.md` (section 6, "Execution").

### 5.6 Data Agent and Ontology

![A Data Agent answer with its result table, limitations and the SQL behind it](ux/screenshots/web-agent-answered-desktop-dark.png)

*An answer in the chat, with the Insights panel showing the SQL that ran.*

The Data Agent answers questions over a warehouse using an ontology: an OSI semantic model projected into Neo4j as a graph, plus a business layer of concepts. An ontology may also have the business layer alone (see **Ontology lifecycle** below). Ontology navigation is **deterministic code**; the LLM maps the question to the objects the code returns and writes SQL around them. The full behaviour is in `docs/specs/DATA_AGENT.md`; the graph model is in `docs/specs/ONTOLOGY.md`. Why it looks like this: `docs/research/data-agent-v2.md`.

```mermaid
flowchart LR
  Web["Web UI / MCP client"] -->|"SSE: POST .../stream"| Ctl["DataAgentController<br/>AgentStreamController"]
  Ctl --> Agent["AgentService<br/>(LangGraph StateGraph)"]
  Agent --> Ground["GroundingService<br/>(no LLM)"]
  Agent --> LLM["LlmService<br/>per-phase model + effort"]
  Agent --> Disc["DiscoveryService"]
  Agent --> Sandbox["SandboxService<br/>(Python steps)"]
  Ground --> Resolver["JoinPathResolverService<br/>cached topology"]
  Ground --> NeoO["NeoOntologyService / NeoVectorService"]
  Ground --> PG[("PostgreSQL<br/>value index, verified queries,<br/>chats, traces")]
  Ground --> Emb["Embedding provider"]
  Resolver --> NeoO
  NeoO --> Neo[("Neo4j<br/>ontology graph v2")]
  Disc --> Pool["WarehouseConnectionPool"]
  Pool --> WH[("Warehouse<br/>read-only")]
  LLM --> Prov["OpenAI / Anthropic / Azure OpenAI /<br/>Snowflake Cortex / Databricks /<br/>a server of your own"]
```

| Component | Location | Role |
|---|---|---|
| Agent graph | `apps/api/src/data-agent/agent/` | LangGraph nodes (router, validate, planner, grounding, SQL builder, executor, verifier, explainer), prompts, charts, conversation context |
| Grounding service | `apps/api/src/ontologies/grounding/` | Builds the context pack for a question: retrieval, join resolution, value matches, verified examples |
| Join path resolver | `apps/api/src/ontologies/join-paths/` | Pure algorithm over a cached topology, plus the service that loads and caches it per ontology |
| Ontology graph | `apps/api/src/ontologies/neo-ontology.service.ts`, `apps/api/src/neo-graph/` | Writes and reads the Neo4j graph; scoped exact vector search |
| Business-only answers | `apps/api/src/data-agent/agent/business-only/` | Answers an ontology without a semantic model from its business concepts: no graph, grounding, connection or SQL ([DATA_AGENT](specs/DATA_AGENT.md#21-business-only-ontologies)) |
| Value index | `apps/api/src/ontologies/value-index/` | Distinct values of low-cardinality text columns, matched to filter words; first and last date of time fields |
| Verified queries | `apps/api/src/ontologies/verified-queries/` | Approved question and SQL pairs, retrieved as examples |
| Warehouse access | `apps/api/src/discovery/`, `apps/api/src/connections/drivers/`, `apps/api/src/connections/pool/` | Read-only validation, dry run, pooled sessions, row cap (section 5.5) |
| Models | `apps/api/src/llm/` | Providers and their registered models; `ModelAccessService` says who may use a model and `ModelChoiceService` which one a question runs on. Both read the database each time ([LLM-PROVIDERS](specs/LLM-PROVIDERS.md#which-model-a-question-runs-on-1393)) |
| AI usage | `apps/api/src/ai-usage/` | One usage row per chat or embedding model call, recorded where `LlmService` builds the chat model and around the embedding provider, with the person and the feature from an async context ([AI-USAGE](specs/AI-USAGE.md)) |
| Benchmark | `apps/api/src/benchmarks/`, `apps/api/test/benchmark/` | The product feature and the developer runner: accuracy, latency and LLM calls ([BENCHMARKS](specs/BENCHMARKS.md)) |

**Data flow for a question**

1. The web UI creates a message pair (`POST /api/data-agent/chats/:id/messages`, with a `modelId` when the person chose a model) and opens the SSE stream for the pending assistant message. The server decides which model answers, checks that the person may use it, and checks it again when the answer starts.
2. For an ontology without a semantic model, `AgentService.executeAgent` hands the question to the business-only module and steps 3 and 4 do not happen. Otherwise it builds the conversation context from earlier turns, loads the user's preferences and calls `GroundingService.buildContextPack`. The question is embedded once; fields, metrics and datasets of the ontology are retrieved by exact cosine similarity fused with a lexical match; the join tree between the candidates (with bridge tables) comes from the resolver. No LLM call is made.
3. The LangGraph runs. With the fast path on (`dataAgent.fastPath.enabled`) it starts at the Router, which writes the query for a simple question; Validate checks it in code and the Planner path is used for analytical questions or when the checks fail twice. Each node emits SSE events (`phase_start`, `llm_call_start`, `step_result`, `message_chunk`, and so on). Each LLM call goes through `DataAgentTracer`, which records provider, model, reasoning effort, tokens and timing into `llm_traces`.
4. The executor sends SQL to the warehouse through `DiscoveryService` (dry run, then run with the row cap at the warehouse).
5. The final message, its metadata (plan, join plan, results, verification report, caveats, lineage, turn summary) and the traces are stored in PostgreSQL.

**Ontology lifecycle.** An ontology is created from a semantic model (`POST /api/ontologies`), which writes the graph and embeddings and schedules a value index build. Without a semantic model it is `ready` at once, holds business concepts only and runs no build; a semantic model can be connected to it later, once (`PUT /api/ontologies/:id/semantic-model`, which builds the graph; [ONTOLOGY](specs/ONTOLOGY.md#ontology-without-a-semantic-model)). Both run in the background in recorded steps, as does deletion. The physical graph changes only when `POST /api/ontologies/:id/rebuild` reloads it from the semantic model, which also clears the join topology and grounding caches and re-validates the ontology's verified queries.

**Related parts.** A `deep_research` message runs a separate research graph ([DATA_AGENT_RESEARCH](specs/DATA_AGENT_RESEARCH.md)). A question over several connections runs one read-only query per connection and joins the results in DuckDB. The business layer (concepts, relationships, mappings) lives in PostgreSQL and is projected into Neo4j ([ONTOLOGY](specs/ONTOLOGY.md)). The semantic model agent builds models from connections ([SEMANTIC-MODELS](specs/SEMANTIC-MODELS.md)), and hosted AI clients reach the agent through MCP with OAuth ([MCP](specs/MCP.md)).

**Design decisions**

- **Neo4j stays the source of truth for structure**, but join resolution runs in process over a cached topology. The tree over several datasets, ambiguity detection and direction labelling are simple in code and awkward in Cypher; the topology is small (names and edges, no YAML).
- **Exact vector search, no vector index per ontology.** Many ontologies are about a thousand nodes, and exact cosine similarity scoped by `ontologyId` is fast at that size. A 2,000-table model gives about 42,000 nodes; the [build scale check](TESTING.md#ontology-build-scale-check-epic-690) builds that size but does not measure this search. The scoped exact search also avoids the shared-index problem where hits from other ontologies crowd out the right one.
- **Embeddings are optional at runtime.** If embedding fails or an ontology was built before field embeddings existed, grounding degrades to dataset-level or lexical retrieval and records a warning, instead of failing.
- **PostgreSQL holds Knecta's own data**; the warehouse is never written to. Value index rows and verified queries are warehouse-derived or user-authored data stored in PostgreSQL, with the access rules in `docs/SECURITY-ARCHITECTURE.md`.

### 5.7 Background Jobs

Work runs inside the API process; there is no job queue or worker container.

| Work | When | Location (`apps/api/src/`) |
|---|---|---|
| Ontology build, rebuild and value index refresh (progress and outcome stored in PostgreSQL) | After the request returns | `ontologies/build/`, `ontologies/value-index/` |
| Data Agent answers | Inside their stream request | `data-agent/` |
| Data imports (the file is read in a process of its own) | After the request returns | `data-imports/` |
| Ontology deletion (resumed after a restart) | After the request returns | `ontologies/deletion/` |
| Semantic model deletion (resumed after a restart) | After the request returns | `semantic-models/deletion/` |
| Bulk synonym suggestions (interrupted, not resumed, after a restart); their rows are deleted hourly, 24 hours after they ended | After the request returns | `semantic-models/suggestions/` |
| Reading an uploaded context file, in a forked process of its own (`common/documents/`); a read lost to a restart ends as unreadable; unsaved files and ended jobs are deleted hourly after 24 hours | After the request returns | `semantic-models/context/`, `common/jobs/` |
| Drafts of new semantic models, deleted 7 days after their last change | Hourly | `semantic-models/model-drafts/` |
| Clean-up of the shared request limits (ended windows and proofs, old unknown-email locks) | Every 15 minutes, in every process | `common/shared-limits/` |
| Excel export, check and import of workbooks (interrupted after a restart); their rows, files and reports are deleted hourly, 24 hours after they ended. Exports, checks and imports of a semantic model and of an ontology start one, as do the check and the creation of a new semantic model from a workbook (`docs/specs/EXCEL-WORKBOOKS.md` §7) | After the request returns | `excel-jobs/` |
| Check and import of YAML and JSON documents of a semantic model or an ontology (rows of the Excel jobs, format `document`; kept as long as they are) | After the request returns | `excel-jobs/` |
| Ontology package export (a row of the Excel jobs, format `package`; the file is kept 24 hours) | After the request returns | `ontologies/package/`, `excel-jobs/` |
| Ontology Doctor check-ups (a background job with named steps; one without a sign of life for 2 minutes is ended by any process) | On request, on a schedule (every 15 minutes), after a rebuild or model change | `ontologies/doctor/`, `common/jobs/` |
| Semantic model generation and regeneration runs | After the request returns; ended as `interrupted` after a restart | `semantic-models/runs/`, `common/jobs/` |
| Answer benchmarks (resumed after a restart; ends `runner_gave_up` after repeated failures) | After the request returns | `benchmarks/runner/` |
| Suite installs and uninstalls, generated semantics, public packs and component checks: jobs with steps; one whose process stopped is ended by any process | After the request returns | `benchmarks/`, `common/jobs/` |
| Sample data install and removal: jobs with steps; one whose process stopped is ended `interrupted` | After the request returns | `sample-data/`, `common/jobs/` |
| Ontology package import: read, check and import jobs on one row; an import whose process stopped is ended `stopped` and can be continued | After the request returns | `ontologies/package/`, `common/jobs/` |
| Cleanup of device codes, refresh tokens, personal access tokens, OAuth rows and storage uploads | Daily | `*/tasks/`, `*-cleanup.task.ts` |
| Expiry of idle MCP sessions | On a timer | `mcp/mcp-sessions.task.ts` |
| LLM trace retention (Data Agent; semantic model suggestions and drafts) | Daily | `data-agent/diagnostics/`, `semantic-models/trace-retention/` |
| Question usage rebuild (interrupted, not resumed, after a restart) | After the request returns | `data-agent/usage/`, `common/jobs/` |
| AI usage retention | Daily | `ai-usage/retention/` |
| Change history retention | Daily | `change-history/retention/` |
| Question usage retention, and rebuilds that ended 30 days ago | Daily | `data-agent/usage/` |

#### Readers in a process of their own

Files from a person are parsed outside the API process: data import files (`data-imports/`), Excel workbooks (`common/excel/`, `WorkbookProcess`) and context documents (`common/documents/`, `DocumentProcess`). The last two share the turns (`common/utils/process-turns.ts`): two at a time per API process, one per person.

#### The job module

`common/jobs/` holds what long-running work shares (#820, epic #812). It stores nothing: each process keeps its own table and its own step keys.

| File | Does |
|---|---|
| `job-steps.ts` | Typed steps, the weighted percentage and the view `JobProgressView` |
| `job-claim.ts` | The claim: a token in the row, a heartbeat every 20 s, stale after 2 minutes (answers: every 5 s, 20 s) |
| `job-recorder.ts` | Writes progress (at most once a second, and on every step change) and the end of the job |
| `job-sweep.ts` | At start-up and every 30 s (answers: every 5 s, `sweepEveryMs`): asks each registered job type to end or resume its abandoned rows |
| `job-runner.ts` | `JobRunner`: starts the work outside the request, cancels it, gives its rows back on shutdown |
| `my-jobs.ts` | What a type gives as `mine` in its registration, so that `GET /api/jobs/mine` (`src/jobs/`, #830) lists a person's own jobs of it |

In the table above, everything runs on it except Data Agent answers, answer benchmarks, and the cleanup, expiry and retention timers. Ontology builds and deletions, semantic model runs and deletions, data imports, synonym suggestions, question usage rebuilds, value index refreshes, context file reads, Excel jobs (which also check and import YAML and JSON documents of semantic models and ontologies, and make ontology packages), the ontology package import, Ontology Doctor check-ups, the suite, pack and check operations of the benchmarks and the sample data install and removal all start through `JobRunner.start`. A Data Agent answer is still written inside its stream request; answers and import runs register through `live-rows.ts` (#819) for the sign of life, the sweep and the shutdown. Answer benchmarks have their own runner.

`test/architecture/background-jobs.spec.ts` lets background work start only through `JobRunner.start`. It lists the few small promises that are no job, each with its reason. It reads code without types, so it misses a promise that is neither awaited, marked `void` nor followed by `.then`, `.catch` or `.finally`.

**The queue (#795)** replaces the inside of `JobRunner.start`. Job types, steps, the view and the web do not change.

#### The life of a job

1. The request writes the row (`running`, steps `waiting`, a claim token), calls `jobs.start(type, job, work)` and answers at once.
2. The work calls `stepStarted`, `advance` and `stepEnded`, and `job.prove()` before each batch. A worker that lost its claim stops there and writes nothing more.
3. The job ends. Work that returns is `completed`, or `partial` if a step never finished. Work that throws is `failed` with the code of `type.errorCode(error)`, else `internal`. A job cancelled before its last step is `cancelled`. A job that needs another outcome, or a write in the same transaction, calls `job.end(...)`. A process that can go on later uses `stopped`.
4. Every client reads progress by polling a `GET`. A stream is optional and never the only record. The three stream routes share `common/sse/sse-stream.ts`.

To cancel, the route writes a flag into the row (202) and calls `jobs.cancel(type, id)`, which stops a job of this process at once. Another process sees the flag at its next heartbeat or `prove()` (hook `isCancelRequested`). Ontology builds and deletions cannot be cancelled.

#### Restart and shutdown

- **Shutdown.** On SIGTERM or SIGINT, `main.ts` calls `JobRunner.shutdown()`: each held job stops and its type's `release` gives back or ends its rows, within 3 s (`common/shutdown.ts`).
- **Shutdown with a drain (#1405).** With `SHUTDOWN_DRAIN_SECONDS` above 0 (default 0), in this order: `GET /api/health/ready` answers 503 (`/live` stays 200); requests are still served; `JobRunner.beginDrain()` gives back the jobs of every type except those marked `drains` (Data Agent answers) and stops every sweep, and no scheduled or triggered check-up starts; the process waits until no answer is being written and every response that carries one (web stream, MCP `ask_question`) is sent, at least 10 s and at most the limit, answers started meanwhile included and benchmark trials not waited for; then `JobRunner.shutdown()` ends what is left as `interrupted`, within 3 s, and the process exits. A second signal changes nothing. A job that a request starts on a draining process runs until that last step. The platform's time before it kills the process must be longer than the limit plus 3 s (`stop_grace_period`).
- **Crash.** A `running` row with no token, or no sign of life for 2 minutes, is abandoned. The sweep of any API process takes it, by a conditional write, so only one wins. A Data Agent answer has its own timing, so that a person who waits learns of it within 30 s: a sign of life every 5 s, stale after 20 s, a sweep every 5 s (`job-timing.ts`). Both are written and compared in the database's time, and only a row marked `heartbeat_fast` has the short limit: the version that runs beside this one during an update keeps 2 minutes. A living process can be stalled for about 15 s before an answer is taken for dead; its own end is then refused.
- **Interrupt or resume.** `onAbandoned: 'interrupt'` ends the work with the code `interrupted` (ontology builds and the #819 rows). `'resume'` takes it over and goes on, for steps that can be repeated (ontology deletions).
- A maintenance command without an HTTP server sweeps nothing.

#### What an API reader gets

`JobSteps.view(row, { cancel, retry })` returns `JobProgressView` (response schema: `JobProgressSchema` in `common/jobs/job-progress.responses.ts`): `kind`, `status` (`queued`, `running`, `completed`, `partial`, `failed`, `stopped`, `cancelled`), `percent`, `stepIndex`, `stepCount`, `steps[]` (`key`, `state`, `done`, `total`, `errorCode`), `startedAt`, `finishedAt`, `updatedAt`, `startedBy` (`{ id, name }`, never an email), `errorCode`, `canCancel` and `canRetry`. `canCancel` and `canRetry` say what the state of the job and its object allows, not what the reader may do: the route checks the permission, and so does the page before it shows a button. Steps hold keys, codes and counts only.

`GET /api/jobs/mine` returns this shape for every type. The data import run routes return it as `progress`, with a few more fields. The [`build`](API.md#the-build-object-ob4) and [`deletion`](API.md#the-deletion-object-744) objects of an ontology keep their own shapes and add `updatedAt`, `canCancel`, `canRetry` and, for `build`, `startedBy`.

#### Adding a job

1. A table with `kind`, `status`, `steps` (JSONB), `error_code`, `claim_token`, `heartbeat_at`, `started_by_user_id`, `started_at`, `finished_at` and `updated_at`. Ids, codes, counts and times only.
2. One `JobSteps` constant: the step keys, their weights and the codes.
3. Register the type once, in the service's constructor. No line in `main.ts`.
4. Start it from the request, and return `STEPS.view(row, ...)` from the `GET`.
5. Give the registration a `mine`: the permission to read its subject, and one bounded query of a person's own jobs. `test/my-jobs.integration.spec.ts` fails for a type without it that is not on its list of exceptions.

```ts
const REFRESH = 'value_refresh'; // illustrative: `prisma.job` is not a real table
const STEPS = new JobSteps([{ key: 'read_fields', weight: 80 }, { key: 'save', weight: 20 }], ['warehouse_unavailable']);
const toRow = ({ steps, ...rest }: JobState) => ({ ...rest, steps: steps as unknown as Prisma.InputJsonValue, heartbeatAt: new Date() });

// constructor(private readonly prisma: PrismaService, private readonly jobs: JobRunner)
jobs.register({
  name: REFRESH,
  noun: 'value refreshes',
  onAbandoned: 'interrupt',
  findAbandoned: () => prisma.job.findMany({ where: abandoned(), select: { id: true, steps: true } }),
  recover: async ({ id, steps }) => {
    const ended = { status: 'failed' as const, steps: interruptSteps(STEPS.parse(steps), 'interrupted') };
    const { count } = await prisma.job.updateMany({
      where: { id, ...abandoned() }, // the condition again: another process may have been faster
      data: { ...toRow(ended), finishedAt: new Date(), errorCode: 'interrupted', claimToken: null },
    });
    return count > 0;
  },
  release: (claims) =>
    prisma.job.updateMany({ where: { status: 'running', claimToken: { in: claims.map((c) => c.token) } }, data: { claimToken: null } }),
});

// in the request
const token = randomUUID();
const state: JobState = { status: 'running', steps: STEPS.initial() };
const { id } = await this.prisma.job.create({ data: { ...toRow(state), kind: 'refresh', claimToken: token, startedByUserId: userId } });
const job = new JobRecorder(
  { id, token },
  state,
  rowHooks({ prisma: this.prisma, token, toRow, update: (db, where, data) => db.job.updateMany({ where: { id, ...where }, data }) }),
);
this.jobs.start(REFRESH, job, async (job, signal) => {
  await job.stepStarted('read_fields', tables.length);
  for (const [i, table] of tables.entries()) {
    await job.prove();
    await this.read(table, signal);
    job.advance('read_fields', i + 1);
  }
  await job.stepEnded('read_fields', 'done');
  await job.stepStarted('save');
  await this.save();
  await job.stepEnded('save', 'done');
});
```

A resumed job does the same from `recover`: it takes the row over with a new token (a conditional update on `abandoned()`), then `await jobs.start(...).done`.

### 5.8 Copies in memory and several servers

API processes share PostgreSQL, Neo4j and file storage, and nothing tells one process what another did (epic #1401). So a copy in memory is either checked against a version in the database before use, or expires. Several servers are not supported for real users yet.

**The graph of an ontology** (#1404). `ontologies.graph_version` is raised by an increment whenever the graph in Neo4j may have changed: with the outcome of a build, successful or failed; after a build that lost its claim or whose process ended; at the end of a retry of later steps; after a refresh of the business projection that wrote; and during a deletion. A process reads the version **before** it loads and keeps the entry under it, so a load that overlaps a change is never kept under the new number. A context pack reads it once and uses it for the catalog, the topology and the joins. There is no time to live: an unchanged ontology is read from Neo4j once, at the cost of one read by primary key per use.

**Writes of the business projection** from several processes run one at a time, on the lock of the `OntologyBuildFence` node. The node also holds the layer version last written: a refresh that read an older one reads PostgreSQL again instead of writing over the newer one. At its end a refresh clears `projection_stale` and sets it again when the layer version changed meanwhile.

| Copy | Kept | How it becomes current on another server | How late it can be |
|---|---|---|---|
| `GroundingService.catalogCache` | Names of datasets, fields, metrics; which nodes have a vector | `graph_version`, checked before use | Not late |
| `JoinPathResolverService.cache` | Datasets and declared relationships, with the ones held back because their check was inconclusive | `graph_version`, checked before use. Whether a held-back one may be joined after all (a person accepted it, or a later check proved it) is not kept: it is read from `semantic_model_elements` on every use, so such a decision raises no `graph_version` | Not late |
| `BusinessSlicesService.cache` | Index, summary and overview of the business layer | Key: layer version, `graph_version` and a per-process generation, all read before the load; nothing is kept while `projection_stale` | Not late |
| `BusinessProjectionService.queues`, `generations`, `isRefreshing` | Order of the refreshes of this process | Not copies of data. Across processes: the lock and the layer version above, and `projection_stale`. `isRefreshing` does not see another process, which the stale mark and `graph_version` cover | Not late |
| `StarterQuestionsService.templateCache` | Starter questions built from names | Key: built model hash, the model's update time, layer version and deny patterns, read on every call | Not late |
| `BusinessItemsReader.entries` | Items of the business model | Layer version, checked before use | Not late |
| `QueryColumnsCache` (`DatasetColumnsService`) | Columns of a query dataset's result | Key: model version and a digest of the dataset's source. A change in the warehouse or in the connection does not change the key | 10 minutes, the same on one server |
| `ClientMetadataDocumentsService.jwksCache` | Public keys of an AI app that signs in with `private_key_jwt` | Expiry only (the cache headers of the keys, 5 minutes to 24 hours). A refreshed client document drops them on that process only; a signature with an unknown key fetches them again | Up to 24 hours: another server can still accept a key the app has withdrawn |
| `LlmProviderService` | Decrypted provider settings; the provider list; registered models read by id (their steps) | Expiry only | 60 seconds: another server can still use a disabled provider that is chosen by name, or a replaced key, and list the old providers. The default provider, the default model and who may use a model are read on every call |
| Password sign-in switch, API reference switch | One flag each | Expiry only | 5 seconds |
| `CatalogListingCache` | Listings, search results and table counts of a connection; the names a context section is matched to come from it too | Key holds the connection's `updated_at`, and the connection row is read on every request: a changed connection has a new key and a deleted one answers 404. After a refresh the web sends its `readAt` as `notBefore`, and no server uses a listing whose read began earlier | Not late for a change of the connection; a change in the warehouse up to 5 minutes, or after a refresh the difference between the servers' clocks |
| `CatalogUsageService.answers`, `QueryHistoryService.accesses` and `summaries` | From the query history of a connection: tables used with counts, that it may be read, counts of queries and people. Never a text or a person | Key: the update times of the connection and of its history settings, read on every call with the switches. A missing permission and an error are not kept | Not late for a change of the connection, its settings or a switch; new queries and a permission taken away in the warehouse up to 15 minutes |
| `SessionTagSwitch.kept` | Whether the query history is switched on, which decides if a new warehouse session is marked as Knecta's | Expiry only | 30 seconds: a session opened then on another server is not marked. The history leaves out the login of the connection all the same |
| Row limit of a dataset query over several connections (`DiscoveryService`) | One number of the settings | Expiry only. All other settings of the semantic model area are read for each request or run | 30 seconds |
| `credential-redaction.inUse` | Credentials this process built a model with, to hide them in error texts | Not a copy that can be old: each process adds the ones it uses itself | Not applicable |
| `WarehouseConnectionPool` | Open sessions | Key holds a hash of the connection settings, credentials included, read on every call | A changed or deleted connection is never reused; its old sessions close when idle |

The turns of the file readers (`ProcessTurns`: workbooks and context files, two at a time) protect the memory of their own process and are not shared; how a job goes is in its row. What the semantic model context and evidence keep: [SEMANTIC-CONTEXT-AND-EVIDENCE.md](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#17-several-servers).

Request limits, unknown-email locks and one-time proofs are counted in PostgreSQL (5.9).

During a rolling update a server of the previous version does not raise `graph_version`: what it builds is seen by the others after the next change by a new server, or a restart.

### 5.9 Shared Request Limits

Request limits, the lock of unknown sign-in emails and the one-time use of client assertions are counted in PostgreSQL (`common/shared-limits/`), because any request can reach any API process. `SharedLimitStore` is the one interface; a route's limit is a `RateLimiter(name, limit, windowMs)` (`oauth/rate-limiter.ts`) whose `await limiter.hit(key)` is one statement. The name keeps limits apart and must be unique and stable. A request fails when the store cannot be reached. Tables, keys and clean-up: [SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md#request-limits-unknown-email-locks-and-one-time-proofs). Limits that protect the memory of one process stay in that process.

### 5.10 Before several servers serve real users

**Several servers are not supported.** Epic #1401 made three things right for more than one process: the copies of an ontology (5.8), answers that finish before a process stops (5.7) and the shared limits (5.9). The list below is what is still missing. It may be incomplete: only the load and failure test can show that.

| Missing | Today |
|---|---|
| Load balancer setup | The compose files run one `api` container, and `infra/deploy/knecta.conf` sends to one address. No setup or operator guide for several servers exists. A balancer needs: the health check on `GET /api/health/ready`; a server taken out within 10 seconds of a 503 (draining); `SHUTDOWN_DRAIN_SECONDS` above 0 (360 covers Deep research at its default limit), 0 by default; a stop grace period longer than it (`stop_grace_period: 390s` in the compose files); the long timeouts, unbuffered streams and body size limits of the provided Nginx configuration. No sticky sessions |
| Neo4j recovery and readiness | A process does not start while Neo4j cannot be reached. `/api/health/ready` checks Neo4j, so while it is down every server answers 503 at once, and a balancer would take all of them out, also for work that needs no graph. Recovery of Neo4j under several servers is neither designed nor tested |
| Load and failure test | None with the planned number of active users, and none that kills a server under load |
| Warehouse sessions | Counted per server: `WAREHOUSE_POOL_MAX_PER_KEY` (default 4) for each connection and its parameters, so N servers can open N times as many on a warehouse |
| Answer benchmarks | A process that starts resumes every live benchmark, and its runner records any trial marked `running` as interrupted, also one that another server is running (`benchmarks/runner/benchmarks.service.ts`). Two servers can then run one benchmark, with trials recorded as errors |
| Device sign-in polling | The `slow_down` answer to a device that polls too often is decided in the memory of each process (`device-auth/device-auth.service.ts`), so it is looser with more servers |

---

## 6. Data Architecture

### 6.1 Entity Relationship Diagram

```
┌────────────────────┐       ┌────────────────────┐
│       users        │       │   user_identities  │
├────────────────────┤       ├────────────────────┤
│ id (PK, UUID)      │──┐    │ id (PK, UUID)      │
│ email (UNIQUE)     │  │    │ user_id (FK)       │──┘
│ display_name       │  └───▶│ provider           │
│ provider_display   │       │ provider_subject   │
│ profile_image_url  │       │ provider_email     │
│ provider_image_url │       │ created_at         │
│ is_active          │       └────────────────────┘
│ created_at         │
│ updated_at         │       ┌────────────────────┐
└────────────────────┘       │    user_settings   │
         │                   ├────────────────────┤
         │                   │ id (PK, UUID)      │
         │                   │ user_id (FK, UNIQUE)│◀─┐
         │                   │ value (JSONB)      │  │
         │                   │ version            │  │
         ▼                   │ updated_at         │  │
┌────────────────────┐       └────────────────────┘  │
│    user_roles      │                               │
├────────────────────┤                               │
│ user_id (FK, PK)   │───────────────────────────────┘
│ role_id (FK, PK)   │──┐
└────────────────────┘  │    ┌────────────────────┐
                        │    │       roles        │
                        │    ├────────────────────┤
                        └───▶│ id (PK, UUID)      │
                             │ name (UNIQUE)      │
                             │ description        │
                             └────────────────────┘
                                       │
                                       ▼
                             ┌────────────────────┐
                             │  role_permissions  │
                             ├────────────────────┤
                             │ role_id (FK, PK)   │
                             │ permission_id (PK) │──┐
                             └────────────────────┘  │
                                                     │
                             ┌────────────────────┐  │
                             │    permissions     │  │
                             ├────────────────────┤  │
                             │ id (PK, UUID)      │◀─┘
                             │ name (UNIQUE)      │
                             │ description        │
                             └────────────────────┘

┌────────────────────┐       ┌────────────────────┐
│  system_settings   │       │   refresh_tokens   │
├────────────────────┤       ├────────────────────┤
│ id (PK, UUID)      │       │ id (PK, UUID)      │
│ key (UNIQUE)       │       │ user_id (FK)       │
│ value (JSONB)      │       │ token_hash (UNIQUE)│
│ version            │       │ expires_at         │
│ updated_by_user_id │       │ created_at         │
│ updated_at         │       │ revoked_at         │
└────────────────────┘       └────────────────────┘

┌────────────────────┐       ┌────────────────────┐
│   allowed_emails   │       │    device_codes    │
├────────────────────┤       ├────────────────────┤
│ id (PK, UUID)      │       │ id (PK, UUID)      │
│ email (UNIQUE)     │       │ device_code_hash   │
│ added_by_id (FK)   │       │ user_code (UNIQUE) │
│ added_at           │       │ user_id (FK)       │
│ claimed_by_id (FK) │       │ client_info (JSONB)│
│ claimed_at         │       │ status             │
│ notes              │       │ expires_at         │
└────────────────────┘       │ last_polled_at     │
                             └────────────────────┘

┌────────────────────┐
│    audit_events    │
├────────────────────┤
│ id (PK, UUID)      │
│ actor_user_id (FK) │
│ action             │
│ target_type        │
│ target_id          │
│ meta (JSONB)       │
│ created_at         │
└────────────────────┘

┌────────────────────┐       ┌────────────────────────┐
│  storage_objects   │       │ storage_object_chunks  │
├────────────────────┤       ├────────────────────────┤
│ id (PK, UUID)      │──┐    │ id (PK, UUID)          │
│ owner_id (FK)      │  │    │ object_id (FK)         │──┘
│ name               │  └───▶│ part_number            │
│ size               │       │ e_tag                  │
│ mime_type          │       │ size                   │
│ storage_key        │       │ status                 │
│ storage_provider   │       │ created_at             │
│ upload_id          │       │ completed_at           │
│ status             │       └────────────────────────┘
│ metadata (JSONB)   │
│ created_at         │
│ updated_at         │
└────────────────────┘
```

The diagram covers the core tables only (columns are a selection). The other tables of `apps/api/prisma/schema.prisma`:

| Area | Tables |
|---|---|
| Sign-in and clients | `user_credentials`, `personal_access_tokens`, `oauth_clients`, `oauth_pending_authorizations`, `oauth_authorization_codes`, `oauth_grants`, `oauth_refresh_tokens`, `mcp_sessions` |
| Connections and imports | `data_connections`, `data_imports`, `data_import_runs` |
| Semantic models | `semantic_models`, `semantic_model_sources`, `semantic_model_runs`, `semantic_model_drafts`, `semantic_model_context_parts`, `semantic_model_context_sections`, `semantic_model_context_file_jobs`, `semantic_model_elements`, `semantic_model_evidence_claims`, `semantic_model_evidence_reads`, `semantic_model_history_watermarks`, `connection_query_history` |
| Change history | `change_versions`, `change_items`, `change_snapshots`, `change_blobs` |
| Ontologies | `ontologies`, `ontology_builds`, `ontology_deletions`, `ontology_field_values`, `ontology_field_value_stats`, `ontology_business_models`, `ontology_concepts`, `ontology_concept_relationships`, `ontology_concept_mappings`, `ontology_doctor_runs`, `ontology_doctor_findings`, `ontology_doctor_acknowledgements`, `ontology_doctor_schedules` |
| Data Agent and LLM | `data_chats`, `data_chat_messages`, `data_chat_shares`, `data_agent_preferences`, `data_agent_verified_queries`, `data_agent_answer_feedback`, `data_agent_answer_reviews`, `data_agent_answer_usage`, `data_agent_answer_usage_elements`, `data_agent_query_suggestion_dismissals`, `data_agent_usage_rebuilds`, `llm_traces`, `llm_providers`, `llm_models` |
| Benchmarks | `benchmark_suite_installs`, `benchmarks`, `benchmark_trials`, `benchmark_check_runs` |
| Sample data | `sample_data_installs` |
| Excel workbooks | `excel_jobs`, `excel_job_contents` |
| Ontology package import | `ontology_package_imports` |

### 6.2 JSONB Schema Definitions

#### User Settings Shape

```json
{
  "theme": "light | dark | system",
  "profile": {
    "displayName": "string | null",
    "useProviderImage": true,
    "customImageUrl": "string | null"
  },
  "notifications": { "browser": true, "email": true, "sms": false },
  "dataAgent": { "activityLogOpen": false }
}
```

#### System Settings Shape

```json
{
  "ui": { "allowUserThemeOverride": true },
  "features": { "exampleFlag": false }
}
```

Optional blocks: `agentConfigs`, `notifications`, `mcp`, `dataAgent`, `benchmarks`, `auth`, `semanticModel`, `ontologyDoctor`, `llm`. Keys and defaults are in [SETTINGS](specs/SETTINGS.md).

### Access control tables

Who may use which connection, semantic model or ontology. The routes and lists of the three items, the catalog, the Data Agent, MCP, home and work in progress check it. A data import has no grants: its creator and administrators see it. Rules: [ACCESS-CONTROL](specs/ACCESS-CONTROL.md).

| Table | Holds |
|---|---|
| `user_groups`, `user_group_members` | Groups of users |
| `access_grants` | `use` or `edit` for everyone, a user or a group, on one connection, semantic model or ontology |
| `owner_user_id` on `data_connections`, `semantic_models`, `ontologies` | The owner of the item |

### 6.3 Database Design Principles

| Principle | Implementation |
|-----------|---------------|
| **UUID Primary Keys** | All tables use UUID v4 for primary keys |
| **Timestamptz** | All timestamps use `timestamptz` for timezone awareness |
| **JSONB for Flexibility** | Settings stored as JSONB for schema-less extensibility |
| **Cascade Deletes** | Foreign keys cascade on user deletion |
| **Soft Deletes** | Users deactivated via `is_active` flag, not hard deleted |
| **Audit Trail** | `audit_events` table logs all security-relevant actions |

---

## 7. Security Architecture

### 7.1 Authentication Flow

```
┌─────────┐          ┌─────────┐          ┌─────────┐          ┌─────────┐
│  User   │          │ Frontend│          │   API   │          │ Google  │
└────┬────┘          └────┬────┘          └────┬────┘          └────┬────┘
     │                    │                    │                    │
     │  1. Click Login    │                    │                    │
     │───────────────────▶│                    │                    │
     │                    │                    │                    │
     │                    │ 2. Redirect to     │                    │
     │                    │    /api/auth/google│                    │
     │                    │───────────────────▶│                    │
     │                    │                    │                    │
     │                    │                    │ 3. Redirect to     │
     │◀───────────────────┼────────────────────┼────────────────────│
     │                    │                    │    Google OAuth    │
     │                    │                    │                    │
     │  4. Grant Consent  │                    │                    │
     │────────────────────┼────────────────────┼───────────────────▶│
     │                    │                    │                    │
     │                    │                    │ 5. Callback with   │
     │                    │                    │◀───────────────────│
     │                    │                    │    auth code       │
     │                    │                    │                    │
     │                    │                    │ 6. Exchange code   │
     │                    │                    │    for tokens      │
     │                    │                    │───────────────────▶│
     │                    │                    │                    │
     │                    │                    │◀───────────────────│
     │                    │                    │    User profile    │
     │                    │                    │                    │
     │                    │                    │ 7. Check allowlist │
     │                    │                    │    Provision user  │
     │                    │                    │    Generate JWT    │
     │                    │                    │    Store refresh   │
     │                    │                    │                    │
     │                    │ 8. Redirect with   │                    │
     │                    │◀───────────────────│                    │
     │                    │    access token    │                    │
     │                    │    + refresh cookie│                    │
     │                    │                    │                    │
     │ 9. Authenticated   │                    │                    │
     │◀───────────────────│                    │                    │
     │                    │                    │                    │
```

### 7.2 Token Strategy

| Token Type | Storage (Client) | Storage (Server) | Lifetime | Purpose |
|------------|-----------------|------------------|----------|---------|
| **Access Token** | Memory only | None (stateless) | 15 min | API authorization |
| **Refresh Token** | HttpOnly cookie | SHA256 hash in DB | 14 days | Obtain new access tokens |

**Security Properties:**
- Access tokens never touch localStorage (XSS protection)
- Refresh tokens in HttpOnly cookies (JavaScript cannot access)
- Refresh token rotation on each use (reuse detection)
- Database allows server-side revocation

### 7.3 RBAC Model

Users get roles (many to many) and roles hold permissions. The seed (`apps/api/prisma/seed.ts`) assigns:

| Permission group | Admin | Contributor | Viewer |
|---|---|---|---|
| `user_settings:read/write` | yes | yes | yes |
| `connections`, `semantic_models`, `ontologies`, `data_imports` | all | read, write, delete (connections also test; semantic models also generate) | read |
| `data_agent` | read, write, delete | read, write, delete | read, write, delete |
| `storage` | read, write, delete_any | read, write | read |
| `llm_providers` | read, write, delete | read | read |
| `system_settings`, `users`, `allowlist`, `rbac:manage`, `oauth_clients`, `benchmarks:read/run`, `data_agent:diagnostics`, `ai_usage:read` | all | none | none |

### 7.4 Access Control Layers

```
Request → Nginx → JwtAuthGuard → RolesGuard → PermissionsGuard → AccessGuard → Controller
            │           │             │              │
            │           │             │              └── Check @Permissions()
            │           │             │                  AND logic (all required)
            │           │             │
            │           │             └── Check @Roles() decorator
            │           │                 OR logic (any role matches)
            │           │
            │           └── Validate JWT, load user+roles+permissions
            │               Check user is active
            │
            └── Security headers, rate limiting (optional)
```

`AccessGuard` is the second lock: the role permission says what a person may do, the level on the item (`use`, `edit`, `owner`) says on which items. It runs on routes that declare `@Auth({ access })`; lists filter in the query, and other services ask `AccessService`.

- No access answers 404, like an unknown id. A level that is too low answers 403 `ACCESS_LEVEL_REQUIRED`.
- Changing who has access needs level `owner` and a web session, never a personal access token or MCP.
- Rights are read from PostgreSQL on each request and are not cached between requests, so every server agrees.
- A public chat link opens only while `access.publicChatLinks.enabled` is on, it is not revoked or expired, and the chat's owner is active and can use the ontology ([rules](specs/ACCESS-CONTROL.md#public-links)).

### 7.5 Email Allowlist

Before OAuth authentication completes:

1. Check if email matches `INITIAL_ADMIN_EMAIL` (bypass check)
2. Check if email exists in `allowed_emails` table
3. If not found, reject with "Email not authorized"
4. If found, proceed with user provisioning
5. Mark allowlist entry as "claimed" with user ID

**Management:**
- Admins add emails via `/api/allowlist` before users can login
- Claimed entries cannot be removed (protects existing users)
- Use user deactivation (`is_active: false`) to revoke access

---

## 8. API Architecture

### 8.1 Endpoint Categories

| Category | Base Path | Auth Required | Description |
|----------|-----------|---------------|-------------|
| **Health** | `/api/health`, `/api/health/*` | No | Liveness/readiness probes |
| **Auth** | `/api/auth/*` | Varies | OAuth, JWT, sessions |
| **Users** | `/api/users/*` | Yes (Admin) | User management |
| **Settings** | `/api/user-settings/*` | Yes | User preferences |
| **System Settings** | `/api/system-settings/*` | Yes (Admin) | App configuration |
| **Allowlist** | `/api/allowlist/*` | Yes (Admin) | Access control |
| **About** | `/api/admin/about` | Yes (`system_settings:read`) | Deployed commit, uptime, latest migration |
| **Data** | `/api/connections/*`, `/api/catalog/*`, `/api/data-imports/*`, `/api/storage/*` | Yes | Warehouses, imports and files |
| **Semantics** | `/api/semantic-models/*`, `/api/ontologies/*` | Yes | Models, ontologies, Doctor |
| **Data Agent** | `/api/data-agent/*` | Yes (share view public) | Chats, streaming, MCP |
| **AI and clients** | `/api/llm/*`, `/api/benchmarks/*`, `/api/oauth/*`, `/api/pat` | Varies | Providers, benchmarks, OAuth, tokens |

### 8.2 Core Endpoint Reference

The foundation endpoints only. Every route is in [API.md](API.md).

#### Authentication Endpoints

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `GET` | `/api/auth/providers` | Public | List enabled OAuth providers |
| `GET` | `/api/auth/google` | Public | Initiate Google OAuth |
| `GET` | `/api/auth/google/callback` | Public | OAuth callback handler |
| `GET` | `/api/auth/microsoft`, `/api/auth/microsoft/callback` | Public | Microsoft OAuth |
| `POST` | `/api/auth/login` | Public | Email and password sign-in (404 while off) |
| `POST` | `/api/auth/password/change` | JWT | Change or set own password |
| `POST` | `/api/auth/logout-others` | JWT | Sign out other sessions |
| `POST` | `/api/auth/refresh` | Cookie | Refresh access token |
| `POST` | `/api/auth/logout` | JWT | Single session logout |
| `POST` | `/api/auth/logout-all` | JWT | All sessions logout |
| `GET` | `/api/auth/me` | JWT | Current user info |
| `POST` | `/api/auth/test/login` | Public | Test login bypass (dev only) |

#### Device Authorization (RFC 8628)

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `POST` | `/api/auth/device/code` | Public | Generate device code |
| `POST` | `/api/auth/device/token` | Public | Poll for authorization |
| `GET` | `/api/auth/device/activate` | JWT | Get activation info |
| `POST` | `/api/auth/device/authorize` | JWT | Approve/deny device |
| `GET` | `/api/auth/device/sessions` | JWT | List device sessions |
| `DELETE` | `/api/auth/device/sessions/:id` | JWT | Revoke device session |

#### User Management (Admin)

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| `GET` | `/api/users` | `users:read` | List users (paginated) |
| `GET` | `/api/users/:id` | `users:read` | Get user details |
| `PATCH` | `/api/users/:id` | `users:write` | Update user |
| `PUT` | `/api/users/:id/roles` | `rbac:manage` | Update user roles |

#### Settings

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| `GET` | `/api/user-settings` | `user_settings:read` | Get user settings |
| `PUT` | `/api/user-settings` | `user_settings:write` | Replace settings |
| `PATCH` | `/api/user-settings` | `user_settings:write` | Partial update |
| `GET` | `/api/system-settings` | `system_settings:read` | Get system settings |
| `PUT` | `/api/system-settings` | `system_settings:write` | Replace settings |
| `PATCH` | `/api/system-settings` | `system_settings:write` | Partial update |

#### Allowlist (Admin)

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| `GET` | `/api/allowlist` | `allowlist:read` | List allowlisted emails |
| `POST` | `/api/allowlist` | `allowlist:write` | Add email |
| `DELETE` | `/api/allowlist/:id` | `allowlist:write` | Remove email (if pending) |

#### Health

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `GET` | `/api/health` | Public | Full health check |
| `GET` | `/api/health/live` | Public | Liveness probe |
| `GET` | `/api/health/ready` | Public | Readiness probe (+ DB and Neo4j) |

#### About

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| `GET` | `/api/admin/about` | `system_settings:read` | Deployed source commit (the git commit is the version), start time, latest migration |

The commit comes from the Docker build args `GIT_SHA`, `GIT_REF` and `BUILD_TIME` (API env `KNECTA_GIT_SHA`, `KNECTA_GIT_REF`, `KNECTA_BUILD_TIME`; web build `VITE_GIT_SHA`, `VITE_GIT_REF`, `VITE_BUILD_TIME`; both images also carry the OCI labels). They are set by `infra/deploy/update.sh` and CI, not at runtime.

### 8.3 Response Format

#### Success Response

```json
{
  "data": {
    // Response payload
  },
  "meta": {
    "timestamp": "2024-01-01T00:00:00.000Z",
    "total": 100,
    "page": 1,
    "pageSize": 20,
    "totalPages": 5
  }
}
```

#### Error Response

```json
{
  "statusCode": 400,
  "code": "BAD_REQUEST",
  "message": "Human readable error message",
  "details": {},
  "timestamp": "2024-01-01T00:00:00.000Z",
  "path": "/api/..."
}
```

---

## 9. Frontend Architecture

### 9.1 Page Structure

| Page | Route | Auth | Role | Purpose |
|------|-------|------|------|---------|
| Login | `/login` | Public | - | Sign in with a provider or email and password |
| Auth Callback | `/auth/callback` | Public | - | Token handling |
| Home | `/` | Required | Any | Ask a question, recent chats, attention items |
| Chats (Data Agent) | `/agent`, `/agent/:chatId` | Required | by permission | Questions and answers |
| Build | `/connections`, `/semantic-models`, `/ontologies`, `/data-imports` | Required | by permission | Data sources, models, ontologies, imports |
| Shared chat | `/share/:shareToken` | Public | - | Read-only shared chat |
| Settings hub | `/settings` | Required | Any | Cards, each its own page (`/settings/profile`, `/settings/appearance`, `/settings/security`, `/settings/tokens`, `/settings/ai-model`, `/settings/connected-apps`) |
| Administration hub | `/admin/settings` | Required | Admin | Cards, each its own page, guarded by its permission (`/admin/settings/users`, `allowlist`, `authentication`, `llm-providers`, `agents` and more; the list is `apps/web/src/config/adminSections.ts`) |
| Device Activation | `/activate` | Required | Any | Device auth approval |
| Test Login | `/testing/login` | Public | - | Test auth bypass (dev only) |

**Navigation and settings UX:** the app shell (`apps/web/src/components/shell`) shows a permanent rail from 600 px and a bottom bar below it; there is no sidebar drawer. Settings and administration are searchable hubs of cards declared in `apps/web/src/config/*Sections.ts`, not tabbed pages. The old addresses `/admin`, `/admin/users`, `/settings#theme` and `/settings#profile` redirect. See [UX Design System](UX-DESIGN-SYSTEM.md).

**Note:** The `/testing/login` route is excluded from production builds via `import.meta.env.PROD` check.

### 9.2 Context Providers

```tsx
<BrowserRouter>              {/* main.tsx */}
  <ThemeContextProvider>     {/* light, dark, system; wraps the MUI ThemeProvider */}
    <AuthProvider>           {/* authentication state */}
      <NotificationProvider> {/* notifications */}
        <Routes />
      </NotificationProvider>
    </AuthProvider>
  </ThemeContextProvider>
</BrowserRouter>
```

### 9.3 Authentication State

`apps/web/src/contexts/AuthContext.tsx` (abridged):

```typescript
interface AuthContextValue {
  user: PasswordAwareUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  providers: AuthProviderType[];
  passwordEnabled: boolean;
  passwordChangeRequired: boolean;
  login: (provider: string) => void;
  loginWithPassword: (email: string, password: string) => Promise<PasswordSignInResult>;
  logout: (redirectTo?: string) => Promise<void>;
  refreshUser: () => Promise<void>;
}
```

### 9.4 Protected Routes

```tsx
<Route element={<ConfirmProvider><ProtectedRoute /></ConfirmProvider>}>
  <Route element={<ShellLayout />}>
    {/* Each administration page is guarded by its card in ADMIN_SECTIONS */}
    <Route element={<RequireSettingsCard sections={ADMIN_SECTIONS} hubPath="/admin/settings" />}>
      <Route path="/admin/settings" element={<AdminSettingsHubPage />} />
      <Route path="/admin/settings/users" element={<UsersPage />} />
      {/* ... one route per card */}
    </Route>
  </Route>
</Route>
```

The guard and the hub read the same card permissions, so a card the viewer may not see is neither listed nor reachable by URL (see [UX Design System, section 7](UX-DESIGN-SYSTEM.md)).

---

## 10. Infrastructure Architecture

### 10.1 Docker Services

```yaml
# Core Services (base.compose.yml)
services:
  nginx:        # Reverse proxy (port 8319)
  api:          # NestJS backend (port 3000)
  web:          # React frontend (port 5173)
  neo4j:        # Graph database for ontologies
  sandbox:      # Python code execution

# Development only (dev.compose.yml): pgadmin (port 5050); Neo4j ports 7474 and 7687

# PostgreSQL is not a compose service: it is an external server,
# reached by the api container through the external Docker network devnet.

# Observability (otel.compose.yml)
services:
  otel-collector:  # OpenTelemetry Collector
  uptrace:         # Trace/metric visualization (port 14318)
  clickhouse:      # Uptrace storage backend
  uptrace-pg:      # Uptrace's own metadata database
```

### 10.2 Network Topology

```
┌─────────────────────────────────────────────────────────────┐
│                    Docker Network                           │
│                                                             │
│  ┌─────────┐    ┌─────────┐    ┌─────────┐                  │
│  │  nginx  │    │   api   │    │   web   │                  │      ┌────────────┐
│  │  :8319  │───▶│  :3000  │    │  :5173  │                  │      │ PostgreSQL │
│  │         │    └─────────┘    └─────────┘                  │      │ (external  │
│  │         │         │ └─────────────── devnet ─────────────┼─────▶│  server)   │
│  │         │         │                                      │      └────────────┘
│  └─────────┘         │                                      │
│       │              ▼                                      │
│       │         ┌─────────┐                                 │
│       │         │  otel   │                                 │
│       │         │collector│                                 │
│       │         └─────────┘                                 │
│       │              │                                      │
│       │              ▼                                      │
│       │         ┌─────────┐    ┌─────────┐                  │
│       │         │ uptrace │───▶│clickhse │                  │
│       │         │ :14318  │    │         │                  │
│       │         └─────────┘    └─────────┘                  │
└───────┼─────────────────────────────────────────────────────┘
        │
        ▼
   External Access
   http://localhost:8319
```

### 10.3 Environment Configuration

Key environment variables (see `infra/compose/.env.example`):

```bash
# Application
NODE_ENV=development
PORT=3000
APP_URL=http://localhost:8319

# Database
POSTGRES_HOST=<your-postgres-server>   # external; required
POSTGRES_PORT=5432
POSTGRES_USER=postgres
POSTGRES_PASSWORD=postgres
POSTGRES_DB=appdb

# JWT
JWT_SECRET=<min-32-character-secret>
JWT_ACCESS_TTL_MINUTES=15
JWT_REFRESH_TTL_DAYS=14

# OAuth
GOOGLE_CLIENT_ID=<from-google-console>
GOOGLE_CLIENT_SECRET=<from-google-console>
GOOGLE_CALLBACK_URL=http://localhost:8319/api/auth/google/callback

# Admin Bootstrap
INITIAL_ADMIN_EMAIL=admin@example.com

# Neo4j and credential encryption
NEO4J_USER=neo4j
NEO4J_PASSWORD=<password>
ENCRYPTION_KEY=<32-byte-key>

# Observability
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
```

---

## 11. Observability Architecture

### 11.1 Signal Types

| Signal | Collection | Storage | Purpose |
|--------|------------|---------|---------|
| **Traces** | OTEL SDK auto-instrumentation | Uptrace/ClickHouse | Request flow tracking |
| **Metrics** | OTEL SDK | Uptrace/ClickHouse | Performance monitoring |
| **Logs** | Pino structured logs | Uptrace/ClickHouse | Debugging, audit |

### 11.2 Trace Propagation

```
Request → Nginx → API → Database
   │         │       │       │
   └─────────┴───────┴───────┴──▶ trace_id: abc123
                                  spans: [nginx, api, db-query]
```

### 11.3 Log Correlation

```json
{
  "level": "info",
  "time": 1704067200000,
  "msg": "User logged in",
  "requestId": "req-123",
  "traceId": "abc123",
  "spanId": "span456",
  "userId": "user-789"
}
```

### 11.4 Health Checks

| Endpoint | Purpose | Checks |
|----------|---------|--------|
| `/api/health/live` | Kubernetes liveness | Process running |
| `/api/health/ready` | Kubernetes readiness | Process + DB and Neo4j connections |

---

## 12. Testing Architecture

### 12.1 Testing Strategy Overview

The project uses a **mocked database approach** by default. This provides fast, isolated tests without requiring a running PostgreSQL instance. Some suites (for example `*.pg.integration.spec.ts`) use real PostgreSQL or Neo4j and are skipped unless their environment variables are set; see [TESTING](TESTING.md).

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         TESTING ARCHITECTURE                            │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│  BACKEND (apps/api/)                    FRONTEND (apps/web/)            │
│  ┌─────────────────────────────┐       ┌─────────────────────────────┐  │
│  │  Jest + Supertest           │       │  Vitest + RTL               │  │
│  │                             │       │                             │  │
│  │  Unit Tests (*.spec.ts)     │       │  Component Tests            │  │
│  │  • Co-located with source   │       │  (*.test.tsx)               │  │
│  │  • Mock all dependencies    │       │  • In __tests__/ folder     │  │
│  │                             │       │  • MSW for API mocking      │  │
│  │  Integration Tests          │       │                             │  │
│  │  (*.integration.spec.ts)    │       │  Context Tests              │  │
│  │  • In test/ directory       │       │  • AuthContext              │  │
│  │  • Full HTTP cycle          │       │  • ThemeContext             │  │
│  │  • Mocked PrismaService     │       │                             │  │
│  │                             │       │                             │  │
│  │  Mocking:                   │       │  Mocking:                   │  │
│  │  • jest-mock-extended       │       │  • MSW (Mock Service Worker)│  │
│  │  • DeepMockProxy<Prisma>    │       │  • vi.fn() for functions    │  │
│  └─────────────────────────────┘       └─────────────────────────────┘  │
│                                                                         │
└─────────────────────────────────────────────────────────────────────────┘
```

### 12.2 Backend Test Structure

A representative selection, not the full list.

```
apps/api/
├── src/
│   ├── auth/
│   │   ├── auth.service.spec.ts          # Unit test (co-located)
│   │   ├── auth.controller.spec.ts
│   │   ├── guards/
│   │   │   ├── jwt-auth.guard.spec.ts
│   │   │   ├── roles.guard.spec.ts
│   │   │   └── permissions.guard.spec.ts
│   │   └── strategies/
│   │       ├── jwt.strategy.spec.ts
│   │       └── google.strategy.spec.ts
│   ├── users/
│   │   └── users.service.spec.ts
│   ├── settings/
│   │   ├── user-settings/
│   │   │   └── user-settings.service.spec.ts
│   │   └── system-settings/
│   │       └── system-settings.service.spec.ts
│   └── common/
│       ├── filters/http-exception.filter.spec.ts
│       └── interceptors/transform.interceptor.spec.ts
│
└── test/
    ├── jest.config.js                    # Jest configuration
    ├── setup.ts                          # Global test setup
    ├── teardown.ts                       # Global cleanup
    ├── helpers/
    │   ├── test-app.helper.ts            # Creates test NestJS app
    │   ├── auth-mock.helper.ts           # Creates mock users with JWTs
    │   └── fixtures.helper.ts            # Test data utilities
    ├── fixtures/
    │   ├── users.fixture.ts              # User test data
    │   ├── roles.fixture.ts              # Role test data
    │   ├── settings.fixture.ts           # Settings test data
    │   ├── test-data.factory.ts          # Factory functions
    │   └── mock-setup.helper.ts          # Base mock configuration
    ├── mocks/
    │   ├── prisma.mock.ts                # Mocked PrismaService
    │   └── google-oauth.mock.ts          # Mocked OAuth strategy
    ├── auth/
    │   ├── auth.integration.spec.ts      # Auth endpoint tests
    │   ├── oauth.integration.spec.ts     # OAuth flow tests
    │   └── allowlist-enforcement.integration.spec.ts
    ├── rbac/
    │   ├── rbac.integration.spec.ts
    │   └── guard-integration.integration.spec.ts
    ├── settings/
    │   ├── user-settings.integration.spec.ts
    │   └── system-settings.integration.spec.ts
    ├── users.integration.spec.ts
    ├── health/
    │   └── health.integration.spec.ts
    └── integration/
        └── device-auth.integration.spec.ts
```

### 12.3 Backend Mocking Strategy

#### Prisma Mocking with jest-mock-extended

All backend tests use a **mocked PrismaService** via `jest-mock-extended`:

```typescript
// test/mocks/prisma.mock.ts
import { DeepMockProxy, mockDeep, mockReset } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';

export type MockPrismaClient = DeepMockProxy<PrismaClient>;
export const prismaMock: MockPrismaClient = mockDeep<PrismaClient>();

export function resetPrismaMock(): void {
  mockReset(prismaMock);
}
```

#### Test App Helper

The `createTestApp()` helper creates a fully configured NestJS application with mocked database:

```typescript
// test/helpers/test-app.helper.ts
export async function createTestApp(
  options: { useMockDatabase?: boolean } = {}
): Promise<TestContext> {
  const shouldUseMock = options.useMockDatabase ?? true;  // Default: MOCKED

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(PrismaService)
    .useValue(prismaMock)  // Inject mock instead of real Prisma
    .compile();

  // ... app configuration
  return { app, prisma, prismaMock, module, isMocked: true };
}
```

#### Integration Test Pattern

```typescript
// test/auth/auth.integration.spec.ts
describe('Auth Controller (Integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();      // Clear all mock calls
    setupBaseMocks();        // Set up default mock responses
  });

  it('should return current user for authenticated request', async () => {
    const user = await createMockTestUser(context);  // Creates user + JWT

    const response = await request(context.app.getHttpServer())
      .get('/api/auth/me')
      .set(authHeader(user.accessToken))
      .expect(200);

    expect(response.body.data).toMatchObject({
      id: user.id,
      email: user.email,
    });
  });
});
```

### 12.4 Frontend Test Structure

A representative selection, not the full list.

```
apps/web/src/
└── __tests__/
    ├── setup.ts                          # Vitest setup (MSW, mocks)
    ├── mocks/
    │   ├── server.ts                     # MSW server instance
    │   ├── handlers.ts                   # API mock handlers
    │   └── data.ts                       # Mock response data
    ├── utils/
    │   ├── test-utils.tsx                # Custom render with providers
    │   ├── mock-providers.tsx            # Test provider wrappers
    │   └── hook-utils.tsx                # Hook testing utilities
    ├── components/
    │   ├── common/
    │   │   ├── LoadingSpinner.test.tsx
    │   │   └── ProtectedRoute.test.tsx
    │   ├── shell/
    │   │   ├── ShellLayout.test.tsx
    │   │   └── ShellUserMenu.test.tsx
    │   └── admin/
    │       ├── UserList.test.tsx
    │       ├── AllowlistTable.test.tsx
    │       └── AddEmailDialog.test.tsx
    ├── contexts/
    │   ├── AuthContext.test.tsx
    │   └── ThemeContext.test.tsx
    ├── pages/
    │   ├── LoginPage.test.tsx
    │   ├── HomePage.test.tsx
    │   └── DataAgentPage.test.tsx
    └── services/
        └── api.test.ts
```

### 12.5 Frontend Mocking Strategy

#### MSW (Mock Service Worker)

API calls are intercepted at the network level using MSW:

```typescript
// __tests__/mocks/handlers.ts
import { http, HttpResponse } from 'msw';

export const handlers = [
  http.get('/api/auth/me', () => {
    return HttpResponse.json({
      data: {
        id: 'user-1',
        email: 'test@example.com',
        roles: [{ name: 'viewer' }],
        permissions: ['user_settings:read'],
      },
    });
  }),

  http.get('/api/auth/providers', () => {
    return HttpResponse.json({
      data: {
        providers: [{ name: 'google', displayName: 'Google' }],
      },
    });
  }),

  http.post('/api/auth/logout', () => {
    return new HttpResponse(null, { status: 204 });
  }),
];
```

#### Test Setup

```typescript
// __tests__/setup.ts
import '@testing-library/jest-dom';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll, afterAll, vi } from 'vitest';
import { server } from './mocks/server';

// Browser API mocks
Object.defineProperty(window, 'matchMedia', { /* ... */ });
global.ResizeObserver = class ResizeObserverMock { /* ... */ };

// MSW lifecycle
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => { cleanup(); server.resetHandlers(); });
afterAll(() => server.close());
```

#### Custom Render with Providers

```typescript
// __tests__/utils/test-utils.tsx
import { render } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { AuthProvider } from '../../contexts/AuthContext';

export function renderWithProviders(ui: React.ReactElement, options = {}) {
  return render(ui, {
    wrapper: ({ children }) => (
      <BrowserRouter>
        <ThemeProvider>
          <AuthProvider>
            {children}
          </AuthProvider>
        </ThemeProvider>
      </BrowserRouter>
    ),
    ...options,
  });
}
```

### 12.6 Test Commands

#### Backend

```bash
cd apps/api

npm test                    # Run all tests (unit + integration)
npm run test:unit           # Unit tests only (excludes e2e pattern)
npm run test:watch          # Watch mode
npm run test:cov            # With coverage report
npm run test:debug          # Debug mode with inspector
npm run test:ci             # CI mode (coverage + JUnit reporter)
```

#### Frontend

```bash
cd apps/web

npm test                    # Run tests in watch mode
npm run test:run            # Run once and exit
npm run test:watch          # Interactive watch mode
npm run test:coverage       # With coverage report
npm run test:ui             # Open Vitest UI (browser-based)
npm run test:ci             # CI mode (coverage + JUnit reporter)
```

### 12.7 Test Configuration

#### Backend (Jest)

```javascript
// apps/api/test/jest.config.js
module.exports = {
  testRegex: '.*\\.spec\\.ts$',
  roots: ['<rootDir>/src/', '<rootDir>/test/'],
  setupFilesAfterEnv: ['<rootDir>/test/setup.ts'],
  testTimeout: 30000,
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
};
```

#### Frontend (Vitest)

```typescript
// apps/web/vitest.config.ts
export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    coverage: {
      thresholds: {
        lines: 70, branches: 70, functions: 70, statements: 70,
      },
    },
    testTimeout: 10000,
  },
});
```

### 12.8 Key Testing Patterns

| Pattern | Backend | Frontend |
|---------|---------|----------|
| **Database** | Mocked via jest-mock-extended | N/A |
| **API Calls** | Direct HTTP via Supertest | MSW network interception |
| **Authentication** | Mock JWT tokens generated | MSW handlers return user |
| **Test Isolation** | `resetPrismaMock()` in beforeEach | `server.resetHandlers()` in afterEach |
| **Async Handling** | `async/await` with Jest | `waitFor()` from RTL |
| **User Interactions** | N/A | `userEvent` from @testing-library |

### 12.9 Important Notes

1. **No Real Database Required by Default**: Tests run with mocked Prisma; the real-database suites are opt-in
2. **Test File Naming**:
   - Backend unit: `*.spec.ts` (co-located with source)
   - Backend integration: `*.integration.spec.ts` (in test/ directory)
   - Frontend: `*.test.tsx` (in __tests__/ directory)
3. **Coverage Thresholds**: Frontend enforces 70% minimum coverage
4. **MSW Strict Mode**: Unhandled API requests fail tests (`onUnhandledRequest: 'error'`)
5. **Type Safety**: Prisma mocks are fully typed via `DeepMockProxy<PrismaClient>`

---

## 13. Agent-Based Development Model

### 13.1 Specialized Agents

This project uses specialized AI coding agents for different domains:

| Agent | File | Domain | Responsibilities |
|-------|------|--------|------------------|
| `backend-dev` | `.claude/agents/backend-dev.md` | API Layer | NestJS controllers, services, guards, OAuth, JWT |
| `frontend-dev` | `.claude/agents/frontend-dev.md` | UI Layer | React components, pages, hooks, MUI theming |
| `database-dev` | `.claude/agents/database-dev.md` | Data Layer | Prisma schema, migrations, seeds, queries |
| `testing-dev` | `.claude/agents/testing-dev.md` | Quality | Jest, Supertest, Vitest, RTL, type checking |
| `docs-dev` | `.claude/agents/docs-dev.md` | Documentation | Architecture, API, security docs |
| `ops-dev` | `.claude/agents/ops-dev.md` | Operations | Container rebuilds, migrations, typecheck (no state-changing git) |

### 13.2 Agent Invocation Rules

**MANDATORY**: All development tasks MUST be delegated to the appropriate agent.

| Task Type | Required Agent | Example |
|-----------|---------------|---------|
| Add API endpoint | `backend-dev` | "Implement user search endpoint" |
| Create component | `frontend-dev` | "Build user avatar component" |
| Schema change | `database-dev` | "Add email verification table" |
| Write tests | `testing-dev` | "Add integration tests for auth" |
| Update docs | `docs-dev` | "Document new endpoint in API.md" |

### 13.3 Multi-Agent Workflow

For features spanning multiple domains, invoke agents sequentially:

```
Feature: "Add user notification preferences"

1. database-dev  → Add preferences to user_settings schema
2. backend-dev   → Implement API endpoints
3. frontend-dev  → Build settings UI
4. testing-dev   → Write tests for all layers
5. docs-dev      → Update documentation
```

### 13.4 Agent Context

Each agent has full context of:
- System specification document
- Technology stack requirements
- Code patterns and conventions
- Security requirements
- Testing standards

### 13.5 Orchestration Responsibilities

The orchestrating agent (Claude) handles:
- Reading files to understand context
- Answering questions about the codebase
- Planning and coordinating between agents
- Running simple commands (git, npm)
- Reviewing agent outputs

**What NOT to do directly:**
- Write NestJS code (use `backend-dev`)
- Create React components (use `frontend-dev`)
- Modify Prisma schema (use `database-dev`)
- Write tests (use `testing-dev`)
- Update documentation (use `docs-dev`)

---

## 14. Development Workflows

### 14.1 Local Development Setup

```bash
# 1. Clone repository
git clone <repository-url>
cd Knecta
npm install

# 2. Configure environment
cp infra/compose/.env.example infra/compose/.env
# Edit .env: external PostgreSQL server (POSTGRES_*), secrets, sign-in method

# 3. Start services
docker network create devnet   # once; the API reaches PostgreSQL through it
cd infra/compose
docker compose -f base.compose.yml -f dev.compose.yml up

# 4. Migrate and seed the database (first time only, in a new terminal)
npm run db:migrate             # from the repository root
cd infra/compose
docker compose -f base.compose.yml -f dev.compose.yml exec api npm run prisma:seed

# 5. Access application
# UI: http://localhost:8319
# API: http://localhost:8319/api
# API reference: http://localhost:8319/api/docs
```

### 14.2 Database Changes

```bash
# 1. Modify schema
# Edit apps/api/prisma/schema.prisma

# 2. Create migration
cd apps/api
npm run prisma:migrate:dev -- --name descriptive_name

# 3. Generate client
npm run prisma:generate

# 4. Update seeds if needed
# Edit apps/api/prisma/seed.ts
```

### 14.3 Adding New Features

1. **Plan**: Identify which agents are needed
2. **Database**: Schema changes via `database-dev`
3. **Backend**: API implementation via `backend-dev`
4. **Frontend**: UI implementation via `frontend-dev`
5. **Testing**: Test coverage via `testing-dev`
6. **Documentation**: Updates via `docs-dev`

### 14.4 Testing

See [Section 12: Testing Architecture](#12-testing-architecture) for comprehensive testing documentation.

```bash
# Backend tests (mocked database by default)
cd apps/api
npm test                    # All tests (unit + integration)
npm run test:watch          # Watch mode
npm run test:cov            # With coverage

# Frontend tests
cd apps/web
npm test                    # Watch mode
npm run test:run            # Run once
npm run test:coverage       # With coverage
npm run test:ui             # Visual Vitest UI

# Type checking
cd apps/api && npm run typecheck
cd apps/web && npm run typecheck
```

---

## 15. Appendices

### 15.1 Quick Reference

#### Service URLs (Development)

| Service | URL |
|---------|-----|
| Application | http://localhost:8319 |
| API reference | http://localhost:8319/api/docs |
| Uptrace | http://localhost:14318 |
| PostgreSQL | External server (`POSTGRES_HOST`, `POSTGRES_PORT`) |

#### Key Commands

```bash
# Start dev environment
cd infra/compose && docker compose -f base.compose.yml -f dev.compose.yml up

# Start with observability
cd infra/compose && docker compose -f base.compose.yml -f dev.compose.yml -f otel.compose.yml up

# Run migrations
cd apps/api && npm run prisma:migrate:dev -- --name <name>

# Generate Prisma client
cd apps/api && npm run prisma:generate

# Run tests
cd apps/api && npm test
cd apps/web && npm test
```

### 15.2 Related Documents

| Document | Purpose |
|----------|---------|
| [SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md) | Detailed security documentation |
| [API.md](API.md) | API endpoint reference |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Development guide |
| [TESTING.md](TESTING.md) | Testing framework guide |
| [DEVICE-AUTH.md](DEVICE-AUTH.md) | Device authorization guide |
| [CLAUDE.md](../CLAUDE.md) | AI assistant guidance |

### 15.3 Specification Index

Feature specs in `docs/specs/`:

| Area | Specs |
|---|---|
| Data sources | [DATABASE-CONNECTIONS](specs/DATABASE-CONNECTIONS.md), [CLOUD-STORAGE-CONNECTIONS](specs/CLOUD-STORAGE-CONNECTIONS.md), [DATA_IMPORT](specs/DATA_IMPORT.md), [SAMPLE-DATA](specs/SAMPLE-DATA.md) |
| Semantics | [SEMANTIC-MODELS](specs/SEMANTIC-MODELS.md), [ONTOLOGY](specs/ONTOLOGY.md), [BUSINESS-FIRST-ONTOLOGY](specs/BUSINESS-FIRST-ONTOLOGY.md), [ONTOLOGY-DOCTOR](specs/ONTOLOGY-DOCTOR.md) |
| Data Agent | [DATA_AGENT](specs/DATA_AGENT.md), [DATA_AGENT_CHARTS](specs/DATA_AGENT_CHARTS.md), [DATA_AGENT_RESEARCH](specs/DATA_AGENT_RESEARCH.md), [BENCHMARKS](specs/BENCHMARKS.md) |
| Platform | [LLM-PROVIDERS](specs/LLM-PROVIDERS.md), [AI-USAGE](specs/AI-USAGE.md), [MCP](specs/MCP.md), [SETTINGS](specs/SETTINGS.md), [NOTIFICATIONS](specs/NOTIFICATIONS.md), [AZURE-AD-AUTH](specs/AZURE-AD-AUTH.md) |

---

## Document History

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | January 2026 | AI Assistant | Initial comprehensive architecture document |
| 1.1 | December 2026 | AI Assistant | Accuracy audit (#779) |
