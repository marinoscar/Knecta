# Semantic Models Feature Specification

## Table of Contents

1. [Feature Overview](#feature-overview)
2. [Architecture](#architecture)
3. [Database Schema](#database-schema)
4. [API Endpoints](#api-endpoints)
5. [Security](#security)
6. [RBAC Permissions](#rbac-permissions)
7. [LLM Provider Configuration](#llm-provider-configuration)
8. [Agent Architecture](#agent-architecture)
9. [Frontend Components](#frontend-components), and [Authoring by hand](#authoring-by-hand)
10. [Key Patterns for Reuse](#key-patterns-for-reuse)
11. [File Inventory](#file-inventory)
12. [Testing](#testing)
13. [Configuration](#configuration)

---

## Feature Overview

The Semantic Models feature enables users to automatically generate semantic models from their database connections using an AI-powered agent. The generated models follow the **OSI (Open Semantic Interface)** specification, providing a standardized way to describe data structures, relationships, and metrics.

### Core Capabilities

- **AI-Powered Discovery**: LangGraph-based agent explores database schemas, tables, columns, and relationships
- **Data-Driven Relationship Discovery**: Three-tier discovery pipeline: (1) explicit FK constraints from database catalogs, (2) programmatic naming heuristic analysis with type compatibility checking, and (3) value overlap validation via sample-based SQL queries. Includes automatic many-to-many junction table detection. The LLM reviews pre-validated candidates rather than discovering relationships from scratch.
- **Background runs**: a run starts with the request that creates it and works on the server; the screens poll its steps and counts, and an optional stream adds a live log ([Background runs](#background-runs-821))
- **Multi-Provider LLM Support**: OpenAI, Anthropic, Azure OpenAI, Snowflake Cortex and Databricks, configured as [LLM providers](#llm-provider-configuration)
- **OSI Compliance**: Generated models follow the Open Semantic Interface specification
- **Import, export and validate**: Ossie 0.1.1 and 0.3.0.dev0 documents are imported (replace or merge, with a dry run) or become a [new model](#a-new-model-from-a-file-958), exported as YAML or JSON, and validated against Ossie and Knecta's checks on demand (SMQ.15)
- **Run Tracking**: Complete audit trail of agent execution with status, progress, and results
- **Access per model**: each model has an owner and is private until shared; the RBAC permission is needed too ([Access to a model](#access-to-a-model-1379))
- **After generation**: [review](#element-review-state-smq5), [authoring by hand](#authoring-by-hand), [datasets from a query](#query-as-a-dataset-source-668), [several connections](#sources-of-a-model-638), [regeneration and schema drift](#regenerating-part-of-a-model-smq16)

### Use Cases

1. **Data Analysts**: Auto-generate semantic layers for BI tools from existing databases
2. **Data Engineers**: Document database schemas with inferred relationships and business context
3. **Business Users**: Create self-service analytics models without deep SQL knowledge
4. **Data Architects**: Standardize data definitions across organization using OSI spec

### Current Limitations

- **Discovery drivers**: schema discovery is implemented for PostgreSQL, Snowflake, S3 and Azure Blob (`getDiscoveryDriver`, `apps/api/src/connections/drivers/index.ts`). Other connection types (MySQL, SQL Server, Databricks) answer 400 "Schema discovery not yet implemented" and are deferred. The Databricks driver is written and [switched off](DATABASE-CONNECTIONS.md#databricks-discovery-switched-off), not verified on a workspace

---

## Architecture

A run is a background job of the API. The web app polls it; the stream only shows it.

```
┌─────────────────────────────────────────────────────────────┐
│                       Frontend Layer                        │
│  React + Material UI                                        │
│                                                               │
│  NewSemanticModelPage (5-step wizard)                       │
│         ↓                                                    │
│  RunProgressView (progress card, polled)                    │
│         ↓                                                    │
│  SemanticModelDetailPage (8 tabs)                           │
└────────────────────────────┬────────────────────────────────┘
                             │ HTTPS (Nginx)
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                       Backend Layer                         │
│  NestJS + Fastify + TypeScript                              │
│                                                               │
│  SemanticModelsController (starts the run, serves polls)    │
│         ↓                                                   │
│  SemanticRunJobs (background job, common/jobs/)             │
│         ↓                                                   │
│  LangGraph StateGraph (see Agent Graph Flow)                │
│    ├─ Programmatic Discovery (DiscoveryService)            │
│    └─ OSI Model Generation                                  │
│         ↓                                                    │
│  Discovery Service (schema introspection)                   │
│         ↓                                                    │
│  Database Drivers (PostgreSQL, Snowflake, S3, Azure)        │
└────────────────────────────┬────────────────────────────────┘
                             │ Prisma ORM
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                      Database Layer                         │
│  PostgreSQL                                                  │
│                                                               │
│  semantic_models table (JSON OSI models)                    │
│  semantic_model_runs table (agent execution tracking)       │
│  plus sources, elements and context parts tables            │
└─────────────────────────────────────────────────────────────┘
```

### Dynamic OSI Specification Fetching

Before each run the agent fetches the OSI specification of a pinned release from GitHub:

**OsiSpecService** (`apps/api/src/semantic-models/agent/osi/osi-spec.service.ts`):
- Fetches OSI spec YAML and JSON schema from GitHub:
  - Spec YAML: `https://raw.githubusercontent.com/apache/ossie/refs/tags/osi-0.1.1-rc1/core-spec/spec.yaml`
  - JSON Schema: `https://raw.githubusercontent.com/apache/ossie/refs/tags/osi-0.1.1-rc1/core-spec/osi-schema.json`
- **Pinned release**: OSI was renamed Apache Ossie (`apache/ossie`). Knecta pins tag `osi-0.1.1-rc1` (spec 0.1.1) instead of `main`, because `main` holds a 0.3.0.dev0 draft with a different root structure (no `semantic_model` wrapper) that Knecta's structural validator does not accept. Moving to a newer spec means migrating the model format first (issue #163).
- **In-memory caching**: 1-hour TTL to minimize GitHub API calls
- **Fetch timeout**: 10 seconds (AbortController) to prevent blocking
- **Graceful fallback**: Uses bundled static spec if fetch fails
- **Prompt injection**: the spec YAML goes into the relationship selection prompt (`generate_relationships`) as "OSI Specification Reference"
- **Validation**: stored documents are checked against a vendored copy of the schema, not against the fetched one (see [Ossie schema validation](#ossie-schema-validation-smq4))

### Layer Responsibilities

#### Frontend
- **NewSemanticModelPage**: wizard of 5 steps (Name → Context → Connections → Tables → Generate) over tables of any connection, saved as a draft on the server, see [NewSemanticModelPage](#2-newsemanticmodelpage)
- **RunProgressView**: The one view of a run, a progress card fed by polling, with a collapsed Activity log (`AgentLog`) fed by the stream
- **SemanticModelDetailPage**: tabbed view (Overview, Datasets, Domains, Relationships, Metrics, History, Run report, YAML)
- **Review screens** (`components/semantic-models/review/`): metrics (SMQ.11), datasets and fields (SMQ.12)
- **Hooks**: `useSemanticModels`; the wizard is in `components/semantic-models/wizard/`, its draft in `draftSession.ts` there

#### Backend
- **SemanticRunJobs** (`runs/`): runs a generation or regeneration as a background job, see [Background runs](#background-runs-821)
- **AgentStreamController**: SSE view of a run that is already running (POST /api/semantic-models/runs/:runId/stream)
- **SemanticModelsController**: CRUD operations for semantic models
- **DiscoveryController**: Schema introspection endpoints (databases, schemas, tables, columns)
- **LangGraph Agent**: Linear StateGraph (no tool-calling loop)
- **LLM Service**: Multi-provider LLM abstraction (OpenAI, Anthropic, Azure OpenAI, Snowflake Cortex, Databricks)
- **Discovery Service**: Database schema metadata extraction

#### Agent Graph Flow

```
START → read_context → profile_tables → collect_evidence → describe_datasets → discover_relationships → generate_relationships → prove_relationships
      → [cross_source_relationships, only with several sources] → suggest_domains → propose_metrics → check_metrics → assemble_model → verify_model ─┬→ fail_run (fatal issue or no model) → END
                                                                         ├→ persist_model → END (nothing repairable, or verifier off)
                                                                         └→ repair_model ─┬→ verify_model (second pass; no second repair) → persist_model | fail_run
                                                                                          └→ persist_model (nothing applied)
```

0. **read_context** (#1339): reads the generation context part by part and settles [what each call gets](#what-a-model-call-gets), no LLM call. A context that cannot fit ends the run here
1. **profile_tables** (SMQ.6, #314): deterministic evidence per table, no LLM call (see "profile_tables and describe_datasets" below)
2. **collect_evidence** (#1347): reads the view definitions and the SQL files of the context and, when switched on, the [query history](DATABASE-CONNECTIONS.md#query-history-1349) of the run's connections (#1349), and stores what they claim about the run's tables, no LLM call. Step label "Learn from how the data is used". Settings `semanticModel.evidence.enabled`, `evidence.views.enabled` and `evidence.queryHistory.*` (off by default). A source that fails is recorded with a code and the run goes on. No statement text, login or value of query history is kept. The later nodes read the claims (#1348): describe and metric prompts get an observed usage block, and joins become relationship candidates. The step also records which tables each part of the context names, with or without evidence from SQL, for [provenance](SEMANTIC-CONTEXT-AND-EVIDENCE.md#57-provenance). See [Context and evidence](SEMANTIC-CONTEXT-AND-EVIDENCE.md#55-the-run)
3. **describe_datasets** (SMQ.6): structured-output LLM calls that describe each dataset and its columns; code decides structure
4. **discoverRelationships**: Programmatic relationship candidate generation and value overlap validation
5. **generateRelationships** (SMQ.7): the model picks from numbered candidates built in code; it never writes a join from nothing, and proposes no metrics (SMQ.8). The call asks for structured output with every provider that has it; plain text is only the fallback when the structured call fails. A field of the answer that is null or missing reads as its default: an empty list, or no model `ai_context` (the default one is used)
6. **prove_relationships** (SMQ.7, #315): proves every relationship against the data in SQL before it enters the model (see "Relationship proof" below)
7. **suggest_domains** (SMQ.19, #482): a business domain for every dataset, from the database schemas and one model call (see "Domains" below). Skipped when `semanticModel.domains.enabled` is off or the model has fewer than two datasets
8. **propose_metrics** and **check_metrics** (SMQ.8, #316): proven metrics over the relationships that were kept (see "Proven metrics" below)
9. **assemble_model**: Pure programmatic JSON assembly; writes the suggested domains into the Knecta extension
10. **verify_model** (SMQ.9, #317): structural checks, then the Ossie schema check (SMQ.4; each problem becomes a fatal entry `Ossie schema: <pointer> <message>`), then deterministic consistency checks and one structured reviewer call (see "Verifier and one repair pass" below). Anything fatal goes to `fail_run` without a review
11. **repair_model** (SMQ.9): at most one repair pass over findings that carry a suggested fix; a second `verify_model` pass follows and never triggers a second repair
12. **persist_model**: Save model to database with statistics, element rows (with review findings and repair evidence) and the run report
13. **fail_run** (SMQ.2): Reached when validation finds a fatal issue or there is no model. Marks the run `failed` with the issues in `errorMessage` and the run report; **no `ready` model is saved** and the quality review is skipped (`review.skippedReason: fatal_validation_issues`).

#### Fatal structural checks (SMQ.2)

`validateAndFixModel` (`agent/validation/structural-validator.ts`) returns fatal issues, which fail the run (generation) or refuse the save (PATCH, 422). Each also comes with a JSON Pointer into the document (`fatalProblems`, in the order of `fatalIssues`), which the element routes return as `details.problems`. Besides the existing checks it now treats these as fatal: a relationship whose `from` or `to` names a dataset that does not exist; relationship `from_columns`/`to_columns` and dataset `primary_key` entries that name no field of the dataset; duplicate dataset, field, relationship or metric names; a `primary_key` that is not an array. A column that differs from a field only in letter case is auto-fixed (renamed to the field, recorded in `autoFixes`), not fatal. Messages hold names only.

---

## Database Schema

### SemanticModel Model (Prisma)

Located in `apps/api/prisma/schema.prisma`:

```prisma
enum SemanticModelStatus {
  draft
  generating
  ready
  failed
  deleting
}

model SemanticModel {
  id                  String               @id @default(uuid()) @db.Uuid
  name                String
  description         String?
  connectionId        String?              @map("connection_id") @db.Uuid   // deprecated: first source
  databaseName        String?              @map("database_name")            // deprecated: first source
  status              SemanticModelStatus  @default(draft)
  model               Json?                // OSI-compliant JSON model
  modelVersion        Int                  @default(1) @map("model_version")
  tableCount          Int                  @default(0) @map("table_count")
  fieldCount          Int                  @default(0) @map("field_count")
  relationshipCount   Int                  @default(0) @map("relationship_count")
  metricCount         Int                  @default(0) @map("metric_count")
  specVersion         String?              @map("spec_version")
  specValid           Boolean?             @map("spec_valid")
  specProblems        Json?                @map("spec_problems")
  specValidatedAt     DateTime?            @map("spec_validated_at") @db.Timestamptz
  generationContext            String?   @map("generation_context") @db.Text
  generationContextCreatedById String?   @map("generation_context_created_by_id") @db.Uuid
  generationContextUpdatedById String?   @map("generation_context_updated_by_id") @db.Uuid
  generationContextUpdatedAt   DateTime? @map("generation_context_updated_at") @db.Timestamptz
  createdByUserId     String?              @map("created_by_user_id") @db.Uuid
  createdAt           DateTime             @default(now()) @map("created_at") @db.Timestamptz
  updatedAt           DateTime             @updatedAt @map("updated_at") @db.Timestamptz

  // Relations
  connection    DataConnection? @relation("ConnectionSemanticModels", fields: [connectionId], references: [id], onDelete: Restrict)
  sources       SemanticModelSource[]
  createdByUser User?          @relation("UserSemanticModels", fields: [createdByUserId], references: [id], onDelete: SetNull)
  runs          SemanticModelRun[] @relation("SemanticModelRuns")

  @@index([createdByUserId])
  @@index([connectionId])
  @@index([status])
  @@map("semantic_models")
}
```

### Field Definitions (SemanticModel)

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | UUID | Yes | Primary key |
| `name` | String | Yes | User-defined model name |
| `description` | String | No | Optional model description |
| `connectionId` | UUID | No | Deprecated: the connection of the first [source](#sources-of-a-model-638) |
| `databaseName` | String | No | Deprecated: the database of the first source |
| `status` | Enum | Yes | Generation status (draft, generating, ready, failed) |
| `model` | JSONB | No | OSI-compliant semantic model JSON |
| `modelVersion` | Integer | Yes | Version of the stored document, starting at 1 and raised by each write; sent as `If-Match` |
| `tableCount` | Integer | Yes | Number of datasets in model (default: 0) |
| `fieldCount` | Integer | Yes | Number of fields across all datasets (default: 0) |
| `relationshipCount` | Integer | Yes | Number of relationships discovered (default: 0) |
| `metricCount` | Integer | Yes | Number of metrics defined (default: 0) |
| `specVersion` | String | No | Ossie specification version the document was validated against (`0.1.1`); null before the first validation (SMQ.4) |
| `specValid` | Boolean | No | Whether the stored document passed the vendored Ossie JSON Schema at its last validation; null before the first |
| `specProblems` | JSONB | No | `[{ pointer, message }]` (JSON Pointer into the document), capped; messages never carry field values |
| `specValidatedAt` | Timestamp | No | When the last validation ran |
| `generationContext` | Text | No | The joined text of the context parts ([Generation context](#generation-context-sms1)), kept for one release; no length limit; null when none. Never logged or audited, and not returned by the list or detail (`hasGenerationContext` is) |
| `generationContextCreatedById` | UUID | No | Who first wrote the context (users.id, set null on delete) |
| `generationContextUpdatedById` | UUID | No | Who last changed it (users.id, set null on delete) |
| `generationContextUpdatedAt` | Timestamp | No | When it last changed |
| `createdByUserId` | UUID | No | Foreign key to users.id (nullable, for audit tracking) |
| `createdAt` | Timestamp | Yes | Record creation time |
| `updatedAt` | Timestamp | Yes | Last update time |

---

### SemanticModelRun Model (Prisma)

```prisma
enum SemanticModelRunStatus {
  pending
  planning
  executing
  completed
  failed
  cancelled
}

model SemanticModelRun {
  id              String                    @id @default(uuid()) @db.Uuid
  semanticModelId String?                   @map("semantic_model_id") @db.Uuid
  connectionId    String?                   @map("connection_id") @db.Uuid  // deprecated: first source
  databaseName    String?                   @map("database_name")           // deprecated: first source
  selectedSchemas String[]                  @map("selected_schemas")
  selectedTables  String[]                  @map("selected_tables")
  selection       Json?                     // [{ connectionId, database, schema, table }]
  status          SemanticModelRunStatus    @default(pending)
  plan            Json?                     // Agent's discovery plan
  progress        Json?                     // Real-time progress updates
  errorMessage    String?                   @map("error_message")
  report          Json?                     // SMQ.2 run report, null on older runs
  promptTokens     Int?                     @map("prompt_tokens")      // BM.19
  completionTokens Int?                     @map("completion_tokens")
  totalTokens      Int?                     @map("total_tokens")
  llmCalls         Int?                     @map("llm_calls")
  llmProvider      String?                  @map("llm_provider") @db.VarChar(50)
  llmModel         String?                  @map("llm_model") @db.VarChar(200)
  cachedTokens     Int?                     @map("cached_tokens")
  contextParts     Json?                    @map("context_parts")
  startedAt       DateTime?                 @map("started_at") @db.Timestamptz
  completedAt     DateTime?                 @map("completed_at") @db.Timestamptz
  createdByUserId String?                   @map("created_by_user_id") @db.Uuid
  createdAt       DateTime                  @default(now()) @map("created_at") @db.Timestamptz
  updatedAt       DateTime                  @updatedAt @map("updated_at") @db.Timestamptz
  heartbeatAt     DateTime?                 @map("heartbeat_at") @db.Timestamptz
  claimToken      String?                   @map("claim_token") @db.Uuid

  // Relations
  semanticModel SemanticModel? @relation("SemanticModelRuns", fields: [semanticModelId], references: [id], onDelete: SetNull)
  connection    DataConnection? @relation("SemanticModelRunConnection", fields: [connectionId], references: [id], onDelete: Restrict)
  createdByUser User?          @relation("UserSemanticModelRuns", fields: [createdByUserId], references: [id], onDelete: SetNull)

  @@index([createdByUserId])
  @@index([semanticModelId])
  @@index([status])
  @@map("semantic_model_runs")
}
```

### Field Definitions (SemanticModelRun)

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | UUID | Yes | Primary key |
| `semanticModelId` | UUID | No | Foreign key to semantic_models.id (nullable, set after completion) |
| `connectionId` | UUID | No | Deprecated: the connection of the first source of the run |
| `databaseName` | String | No | Deprecated: the database of the first source |
| `selectedSchemas` | String[] | Yes | Schema names of the selected tables, derived from them |
| `selectedTables` | String[] | Yes | The selected tables as `schema.table` |
| `selection` | JSONB | No | `[{ connectionId, database, schema, table }]`, the tables of the run. Null on older runs; the API then derives it from the columns above |
| `status` | Enum | Yes | Run status (pending, planning, executing, completed, failed, cancelled) |
| `plan` | JSONB | No | What the run was asked to do beyond its tables: the scope of a regeneration run, or `{ kind: "generation", description }` when the creator gave a model description. Null otherwise |
| `progress` | JSONB | No | The run's steps (`{ key, state, done, total, errorCode }`), `errorCode`, `errorDetails`, `currentStep`, `failedTables[]`, `tokensUsed`, `relationships[]` (several connections) and, for one release, `profiledTables`, `completedTables`, `totalTables`. Written by the job recorder only. Routes answer it as the [progress view](#progress-of-a-run). Older rows may hold other keys, such as `partialModel` |
| `errorMessage` | String | No | Error details if status is failed |
| `report` | JSONB | No | Run report (SMQ.2), see "Run report". Written when the run ends, whatever the outcome; null on runs recorded before SMQ.2 |
| `promptTokens` | Int | No | Prompt tokens of every LLM call of the run (BM.19). Null on runs recorded before the column existed |
| `completionTokens` | Int | No | Completion tokens of every LLM call of the run |
| `totalTokens` | Int | No | `promptTokens + completionTokens` |
| `llmCalls` | Int | No | Number of chat-model calls of the run |
| `llmProvider` | String | No | Provider type the run used (the default provider unless one was given) |
| `llmModel` | String | No | Model the run used, so its tokens can be priced (`src/llm/pricing.ts`) |
| `cachedTokens` | Int | No | Prompt tokens read from the provider's prompt cache, part of `promptTokens`; null when the provider reports none |
| `contextParts` | JSONB | No | Read only for runs from before drafts (#1340); no longer written. The parts of a run are rows of `semantic_model_context_parts` with `run_id` ([Parts](#parts)) |
| `startedAt` | Timestamp | No | When agent execution began |
| `completedAt` | Timestamp | No | When agent execution finished |
| `createdByUserId` | UUID | No | Foreign key to users.id (nullable, for audit tracking) |
| `createdAt` | Timestamp | Yes | Record creation time |
| `updatedAt` | Timestamp | Yes | Last update time |

### Indexes

- `createdByUserId` - Track models and runs by creator for audit purposes
- `connectionId` - Filter models by connection
- `semanticModelId` - Find runs for a model
- `status` - Filter by generation/run status

---

## Sources of a model (#638)

A **source** is one connection and database that a model reads. A model has a list of sources in `semantic_model_sources`. The design is in [semantic-models-across-connections.md](../research/semantic-models-across-connections.md), and the user guide is [semantic models across several connections](../guides/SEMANTIC-MODELS-ACROSS-CONNECTIONS.md).

| Column | Rules |
|--------|-------|
| `semantic_model_id` | Cascade with the model |
| `connection_id` | Restrict |
| `database_name` | Null means whatever database the dataset's `source` names |
| `key` | Slug of at most 40 characters, `[a-z0-9-]`, unique in the model. It does not change when the connection is renamed |
| `position` | Order of the sources; 0 is the first source |

One connection and database appears once per model. With a null database, one connection appears once.

**Key.** The slug of the connection name (accents removed, lower case, other characters become `-`; `source` when nothing is left). When the key is taken, the database name is added, then a number.

**The first source and the deprecated pair.** `semantic_models.connection_id` and `database_name`, and the same pair on a run, are deprecated and nullable. They are kept filled with the first source for one release. Every writer of a model writes its sources in the same write. The migration gave every existing model one source from its pair.

**Who reads the sources.**

- `SemanticModelSourcesService` (`apps/api/src/semantic-models/sources/`) reads them: `sourcesOf(modelId)`, `sourceOfDataset(model, dataset)` and `connectionFor(model, dataset)`. With several sources, a dataset is matched by the database in its `source`. No match, or more than one, gives no source (`connectionFor` throws 422 `SOURCE_REQUIRED`); it is never guessed.
- No code reads the deprecated pair from a model; only the API response still returns it. A model to be read from with no source is 409 `MODEL_SOURCE_MISSING`. The architecture spec `apps/api/test/architecture/semantic-model-sources.spec.ts` fails on a direct read of the pair, and allows only `semantic-models/sources/` to touch the table. The legacy shim of #638 was removed with #649.
- New code uses the service, never the pair.

**Reading a model.** `GET /semantic-models` and `GET /semantic-models/:id` return `sources: [{ key, connectionId, connectionName, dbType, databaseName }]`, first source first, and keep `connectionId` and `databaseName` (deprecated). The list filter `connectionId` matches any source.

**Tables of a run.** `selection` is a list of `{ connectionId, database, schema, table }`, names as the catalog gives them. Duplicates are dropped. Two databases of one connection are two sources.

| Rule | Error |
|------|-------|
| At most 2,000 tables and 20 connections per run | 422 `SELECTION_TOO_LARGE`, `details: { limit: tables\|connections, max }` |
| Every connection exists | 404 |
| Every connection can list its tables | 422 `SOURCE_NOT_DISCOVERABLE`, `details: { connectionId, reason: "no_discovery" }` |
| Every connection was tested successfully | 422 `SOURCE_NOT_DISCOVERABLE`, `reason: "not_tested"` |

Two kinds of connection need no test: one made by a data import (Knecta writes its files and never tests it), and the suite connection that a benchmark uses to build its generated variant. Both must still be able to list their tables.

**Runs over several sources** produce one model; see [Generation over several sources](#generation-over-several-sources-644).

**Removing a connection.** `DELETE /connections/:id` is refused with 409 `CONNECTION_IN_USE` while a model reads the connection through any source or has a run on it, or while a live run names it anywhere in its `selection`. Ended runs without a model whose first source is the connection are deleted with it. An ended run that names it only further down its `selection` stays. See [DATABASE-CONNECTIONS.md](DATABASE-CONNECTIONS.md).

### Dataset source (#639)

Only `semantic-models/sources/dataset-source.ts` parses or writes a dataset `source`. `apps/api/test/architecture/dataset-source.spec.ts` fails when another file cuts up a `.source` or declares a parser of one; a file that splits some other dotted text is listed there with what it splits.

**Writing.** `source` is `database.schema.table`. A part is bare unless it contains `.` or `"`, starts with a backtick or `[`, or starts or ends with white space. Such a part is in double quotes, with each `"` doubled: `shop.public."order.items"`.

**Reading.**

- A part that **starts** with `"`, a backtick or `[` is quoted: it ends at the matching character, and a doubled closing character is one literal character. A quote character inside a bare part is literal.
- Three parts are database, schema and table. Two are schema and table, and the database is that of the dataset's source.
- More than three bare parts (an older name with a dot in it): when the text starts with the database of one of the model's sources, the next part is the schema and the rest is the table.
- Anything else names no table: one part, an empty part, an unclosed quote, a query. A query is recognised as below; the rest is reported as not checkable, never guessed.

Names keep their letter case and are compared without it.

**Which source a dataset belongs to.** With one source, that one. With several:

1. The Knecta extension value `source_key` of the dataset (`custom_extensions`, `vendor_name: COMMON` in storage, `KNECTA` in the 0.3 export). A key that names no source of the model resolves to none.
2. Without it, the database in `source`: the source with exactly that database, else the source that covers every database of its connection. None, or more than one, is unresolved.

`source_key` is part of the model hash and of an element's content (another source is another table), and it is never merged into `ai_context`. The connection id, host and credentials never enter the document. Replacing a dataset with a fragment that states no `source_key` keeps the stored one, and so does a regeneration. A dataset added from a table gets the key of the source it was read from.

**Access to a connection.** Every way to name a connection in a semantic model route needs level `use` on it, also a connection the model already reads: a run's `selection`, the `sourceMap` and `defaultSource` of imports and workbooks, the `connectionId` of a regeneration, `tables/available`, `from-table` and `datasetSource`. Without it the answer is the 404 of an unknown connection. A `sourceKey` of the model is not checked this way ([ACCESS-CONTROL](ACCESS-CONTROL.md#naming-a-connection)).

**Names of new datasets.** The table name; when taken (letter case ignored), `<schema>_<table>`, then `<source_key>_<table>` (when known), then `<schema>_<table>_2`, `_3`, and so on. A dot in a generated name becomes `_`, because element keys join `dataset.field` with a dot. `source` keeps the real name.

### Which connection a read or check uses (#647)

Every feature that opens the warehouse uses the connection and database of the dataset it works on. A model with no source answers 409 `MODEL_SOURCE_MISSING`.

| Feature | Runs on | When the source cannot be told |
|---------|---------|--------------------------------|
| [Schema drift](#schema-drift) | Every source, each on its own | `inconclusiveTables`, `reasonCode: source_unknown` |
| `elements/check` of a dataset or field | The dataset's | Stored: `inconclusive`, `source_unknown`. Unsaved dataset (also a relationship's `datasetFragment`): 422 `SOURCE_REQUIRED` |
| Relationship check and recheck | One source: its warehouse. Two: [the proof across sources](#relationships-between-connections-645) | `inconclusive`, `unknown_source` |
| Metric check and recheck | The source of the datasets the formula uses. Over several sources: never run, `not_checked` `cross_source_metric` | `inconclusive` |
| Field remap | The dataset's | 503 `CATALOG_UNAVAILABLE`, `details.reason: source_unknown` |
| AI drafts | Call no warehouse; the prompt names each dataset's source and engine when there are several | |
| Import and validate source check | Each dataset on its own | `sources.unchecked`, `reason: source_unknown` |
| `tables/available`, `elements/from-table` | The source the request names, default the first | 400 `UNKNOWN_SOURCE` |
| [Time flag fix](#5a-repair_model-node-smq9-317) | The dataset of the field | Left as it is (`probe_failed`) |
| [Ontology graph](ONTOLOGY.md#neo4j-graph-schema) (no query) | Records each dataset's source | No `sourceKey` or `crossSource` property |
| [Value index](ONTOLOGY.md#value-index-da214) | The dataset's | Skipped, `source_unresolved` |
| [Verified queries](ONTOLOGY.md#verified-queries-and-connections) and the SQL of an answer review | The source of the SQL's tables; over several sources refused | Verified query: 422; review: no dry run |
| [Ontology Doctor](ONTOLOGY-DOCTOR.md) | Each source, on its own | `table_unreadable`, `source_unresolved` |

**Adding a table of a connection the model does not have.** `tables/available` and `elements/from-table` take `connectionId` and `database`, and `POST elements` and `elements/check` take them as `datasetSource` (needs `connections:read` and `use` on the connection; on `check` for a new dataset or a relationship's `datasetFragment`, and nothing is stored). A dataset from a query takes them on other routes ([A query on another connection](#a-query-on-another-connection-1322)). The connection must have been tested successfully and be able to list its tables (`SOURCE_NOT_DISCOVERABLE`). The source row is stored in the same transaction as the dataset, with a key made as above; when it is the model's second source, `source_key` is written on every dataset. A request that states no source for a dataset which names none, in a model with several, is 422 `SOURCE_REQUIRED`.

**Limits per source.** Drift runs at most `SEMANTIC_MODEL_CONCURRENCY` catalog reads at a time on each connection, connections in parallel; a [batch of columns](#schema-drift) is one read. The source check lists at most 20 database and schema pairs for each source.

### The Data Agent

Since #649 the Data Agent answers on a model with several sources, in Standard and Deep research mode ([DATA_AGENT.md](DATA_AGENT.md#18-answers-across-connections)). Nothing reads only the first source any more.

---

## Generation over several sources (#644)

One run reads every source of its tables and produces one document. A run over one source behaves and writes as before: nothing below that names a source appears.

**Scope of a run.** `sources/run-sources.ts` turns the run's `selection` into the run's sources (those the model has, then new ones with their keys) and gives each table its source and database.

**Warehouse reads.** Discovery, profiling, relationship overlap and proofs, and metric dry runs use the connection, database and dialect of the table or dataset concerned. `SEMANTIC_MODEL_CONCURRENCY` applies per connection (two databases of one connection share it), and connections run in parallel. Model calls keep their own limit.

**A source that cannot be read** fails its own tables with `discovery_failed`; the run goes on with the rest. When no listing of a database's catalog can be read, its first table is tried, and if that fails too the others are failed without being tried. The source is still stored with the model, so its tables can be retried.

**Names.** Every dataset carries `source_key`. Two tables of one name become two datasets ([Names of new datasets](#dataset-source-639)).

**Relationships.** Candidates, selection and proof of `generate_relationships` and `prove_relationships` stay inside one source; a pair the model proposes there across two sources is dropped. After them, a run with several sources has one more step, `cross_source_relationships` ([Relationships between connections](#relationships-between-connections-645)).

**Metrics.** A metric over datasets of one source is dry-run there. A metric over several sources is never sent to a warehouse: unless another check rejects it, it is kept with check `not_checked`, reason `cross_source_metric`, review status `needs_review`. `no_join_path` is not checked for it.

**Prompts.** Only with several sources, the describe, relationships, metrics, metric repair and verifier prompts name the source key and SQL engine of each dataset or metric. A dataset whose query reads several connections is shown as `query over <source keys> (DuckDB)` (#676).

**Model hash.** A model that gets a second source has `source_key` written on every dataset, which changes the model hash, so its ontologies become out of date.

**Run report and events.** With several sources:

- `report.sources: [{ sourceKey, tables, failedTables, durationMs }]` for the sources the run read. `durationMs` covers profiling, relationship checks and metric dry runs.
- Failed tables, profiled tables, review findings on datasets and fields, and progress events carry `sourceKey`.

A failed table also carries `database` when its source covers every database of its connection. `report.metrics.notChecked` counts the kept cross-source metrics (absent when none).

An ontology can be built from a model with several sources.

---

## Relationships between connections (#645)

No database holds both sides, so nothing is declared and no join can be run. The step `cross_source_relationships` finds pairs, compares their key values and keeps what holds. A "source" is a connection and a database. Design: [semantic-models-across-connections.md](../research/semantic-models-across-connections.md), section 12. Code: `agent/relationships/cross-source/`, `agent/nodes/cross-source-relationships.ts`, `discovery/key-read-sql.ts`.

The step runs in generation and regeneration with several sources. It is skipped, with no model call and no read, when `semanticModel.crossSource.enabled` is off or `maxCandidates` is 0. `semanticModel.proveRelationships.enabled` does not affect it.

### Candidates

| From | What |
|------|------|
| The generation context | Links that a person wrote ("the client code in one system is the account number in the other"). The text must name both sides, by dataset, table or field; otherwise the pair counts as a model proposal |
| Code | A field and a key of another source whose names, types and value shapes agree (one column each) |
| The model | Proposals that names, descriptions and types support |

- One model call (phase `relationships`) reads the context for links and exclusions and proposes pairs. Its prompt holds datasets, fields, types and keys, never a value. If it fails, only the candidates of code are proven and `selectionFailed` is set.
- Code checks every answered pair: both datasets and every field must exist, a field must be a number or text, the sources must differ and the column lists must pair up. Other pairs are dropped and counted.
- A pair that the context says is not the same key is not proven or added. It is reported with `excluded_by_context`. An exclusion with no columns covers every pair of the two datasets.
- A join in SQL that people wrote between tables of two connections is a candidate of code too (`query_join`, #1348; [rules](SEMANTIC-CONTEXT-AND-EVIDENCE.md#56-how-claims-are-used)).
- At most `maxCandidates` pairs are proven: context links first, then candidates of code (the most used in SQL first, then by score), then model proposals. The rest are counted (`overLimit`).

### Proof

1. A sample of at most `semanticModel.crossSource.sampleKeys` distinct keys of the `from` side, in the order of their MD5, so each read gives the same sample.
2. The keys of the `to` side that are in that sample, looked up by MD5 (10,000 hashes per statement). No value of one connection is written into a statement of the other.
3. Both lists go into one in-memory DuckDB session that is locked down, counts the matches and is closed.

Only the key columns are read, and for the decoy check other columns of the target, which return a count only. Every statement is built in code, has a `LIMIT`, passes `validateReadOnly` and takes the driver's read-only path, with [60 s per statement](#proof-statements-and-time-limit-759). Key values are never stored, logged or audited.

**Coercions**, listed in the evidence: every key is compared as text (`text_cast`); text is trimmed (`trim`) and lower-cased (`case`), and empty text is no key; a number with an empty fraction is written as an integer (`integral_numbers`); the columns of a composite key are joined (`composite_key`). A float with a fraction is `unsupported_type`. A decimal with a fraction keeps its scale in the key text (`0.50` and `0.5000` do not match).

**Zero-padding hint.** When a proof fails, one side is a number, the other is text and every sampled key is digits, `zeroPaddingMatchRate` gives the match rate with leading zeros removed. It is never applied.

### Outcome

The thresholds are those of the proof inside one source ([Relationship proof](#relationship-proof-smq7-315)); the unit is the distinct sampled key, not the row. The first row that applies decides.

| When | Status | Reason code |
|------|--------|-------------|
| A column or dataset does not exist | `failed` | `column_missing` |
| The source of a dataset cannot be told (check and recheck) | `inconclusive` | `unknown_source` |
| A column is not a number or text, or a float key has a fraction | `inconclusive` | `unsupported_type` |
| No sampled key | `inconclusive` | `no_rows` |
| Fewer than 20 sampled keys | `inconclusive` | `sample_too_small` |
| No key matches | `failed` | `join_empty` |
| Less than 0.5 of the sampled keys match | `failed` | `low_containment` |
| The match rate does not beat the best of up to two other columns of the target by 0.2 | `failed` | `no_better_than_chance` |
| The target is not unique | `inconclusive` | `target_not_unique` |
| The target key is one integer column (a decimal with scale 0 counts), the match rate does not beat the density of its range by 0.2, and the context does not link the two keys | `inconclusive` | `dense_integer_keys` |
| No decoy column, or a composite key, and no name evidence and no link in the context | `inconclusive` | `no_decoy_columns` |
| A side cannot be read, or DuckDB fails | `inconclusive` | `timeout`, `permission_denied`, `unsupported_engine`, `query_failed`, `duckdb_failed` |
| Otherwise | `passed` | |

- **Serial numbers.** Two systems number unrelated things 1, 2, 3, so a name is not enough: only a link in the context proves such a pair. The density is the share of the integers between the lowest and highest target key that the column holds.
- A target column used as a decoy can be a dense run of integers itself, such as a surrogate id. An integer decoy that would fail the proof, and whose share does not beat the density of its own range by 0.2, is left out and counted in `decoys.denseLeftOut`. If none is left, the row for no decoy column applies.
- A target column that repeats the key is left out too, by the rule of the proof inside one source ("Copies of the key" in [Relationship proof](#relationship-proof-smq7-315)), and counted in `decoys.copiesLeftOut`. The rows are counted on the connection of the target. A value that differs from the key only in case or spaces counts as different here.
- The scale of a decimal column is read from the catalog, because recorded types leave it out. This is one more catalog read, which every Snowflake integer key needs (listed as `NUMBER`).
- Two connections with the same schema give an `id` to `id` candidate for each pair of same-named tables. One that ends `inconclusive` is kept for review.
- **Limits.** Digits stored as text and `numeric` keys without a stated scale are not recognised as serial numbers. Lower-casing of accented letters follows the collation of the PostgreSQL column or database ("C" lower-cases ASCII only), so such keys can fail to match but never match wrongly.

A `failed` pair is stored `rejected`, outside the model, with its proposal. A `passed` or `inconclusive` one is in the model as `needs_review`; none is accepted automatically. Cardinality is `one_to_one` when the `from` keys are unique, else `many_to_one`.

**Evidence** (counts, ratios and codes, never a key): `kind: "cross_source"`, `engine: "duckdb"`, `origin`, `candidateSource`, `nameEvidence`, `columns`, `sampleLimit`, `sampledKeys`, `matchedKeys`, `matchRate`, `coercions`, `zeroPaddingMatchRate`, `uniqueness`, `fromUnique`, `decoys`, `denseIntegers`, `warehouseQueries`, `ms`, `cardinality`, `fullyMatching`.

**Extension.** The relationship is a normal Ossie relationship. `cross_source: true` in its Knecta extension is for display only: it is not part of the model hash, the element's content or `ai_context`.

### Events, progress and report

- Stream event `relationship_checked` `{ relationship }`, for every checked relationship of a run over several sources, inside a source too: `{ fromDataset, fromColumns, toDataset, toColumns, crossSource, outcome, reasonCode?, engine: "duckdb"|"warehouse", sampledKeys?, matchedKeys?, matchRate? }`. `matchRate` is the share of the distinct keys that were found (`containment.ratio` inside a source), absent when it was not measured; `sampledKeys` and `matchedKeys` are only for a relationship between sources. The run's `progress.relationships` lists the same entries.
- `report.relationships.crossSource`: `{ candidates, fromCode, fromContext, modelProposed, dropped, overLimit, excluded[], rejected[], selectionFailed, checks, reasons }`. `report.relationships.kept` and `rejected` include these relationships; `checks` and `reasons` beside `crossSource` do not.
- The phase is `partial` when the model call failed or a statement could not run.

### Check again

`elements/:elementId/recheck` and `elements/check` run this proof when the two datasets are in different sources, also while `crossSource.enabled` is off. They do not read the generation context: a link counts only when generation recorded it on the relationship (`source: "context_link"`). A new statement in the context takes effect on the next regeneration.

### Query as a dataset source (#668)

Ossie allows a dataset `source` to be a query. The design is in [datasets-from-a-query.md](../research/datasets-from-a-query.md) (sections 6, 7, 9, 10 and 11); it is binding and has the detail.

**Built by #668:** recognising a query, the extension values, the read-only check, the list of tables read, the relation helper and the settings. **Built by #669:** the test of a query ([below](#testing-a-dataset-query-669)). **Built by #671:** the [AI draft](#drafting-a-dataset-query-with-ai-671). **Built by #670:** [creating and checking](#creating-and-checking-a-dataset-from-a-query-670) a query dataset. **Built by #673:** the [other readers of the model](#reading-a-query-dataset-673). **Built by #672:** the web screens. **Built by #674:** the ontology graph and the Data Agent ([DATA_AGENT.md](DATA_AGENT.md#19-query-datasets)). **Built by #675:** the [Ontology Doctor](ONTOLOGY-DOCTOR.md#query-datasets). **Built by #676:** [queries over several connections](#several-connections-676). The sections from #669 to #673 describe a query over one connection; that section says what differs over several.

**How a query is recognised.** `parseDatasetSource(dataset, sources?)` returns `ParsedSource`, with `kind: 'table'`, `'query'` or `'none'`; `datasetTable` gives the table of a table dataset (else null) and `isQueryDataset` answers the question alone. The text is classified before it is split at dots:

1. The extension says `source_kind: "query"`: a query.
2. Else, after comments, spaces and opening parentheses, it starts with `SELECT` or `WITH`: a query, unless it reads as `database.schema.table` of a database of one of the model's sources.
3. Else the table rules above; what names no table is `none`.

**Extension values** (Knecta extension of the dataset). The query text is the `source` string only; the document is valid Ossie with and without the extension.

| Value | Rules |
|-------|-------|
| `source_kind` | `"query"`; absent on a table dataset |
| `source_keys` | The sources the query reads: one, or two or more for a [query over several connections](#several-connections-676). A query dataset has no `source_key` |

`setQuerySources` writes both and removes `source_key`; `setDatasetQuery` also sets the query as the `source`, as written; `statedSourceKeys` reads `source_keys`.

**Read-only rules.** Only `checkDatasetQuery(sql, dialect, options?)` in `semantic-models/sources/dataset-query.ts` decides. The options are `maxQueryLength`, `sources`, `sourceKeys` and `datasets`; `analyzeDatasetQuery` takes the same and also returns the tables read. It returns `{ ok, problems: [{ code, line, column, table?, suggestion?, reason? }] }`; `table`, `suggestion` and `reason` come with `unknown_table` only. `query_too_long`, `not_parsed` and a refusal that only the validator or the parser gives are at line 1, column 1. The query is one `SELECT` or `WITH ... SELECT` that the SQL grammar of the dialect can read, with no write, lock, `SELECT ... INTO`, procedure, session or transaction statement. A statement that cannot be read is refused. Messages never echo the SQL.

| Problem code | When |
|--------------|------|
| `not_a_select` | Does not lead with `SELECT` or `WITH` and holds no write word |
| `multiple_statements` | A second statement |
| `writes_data` | A write, DDL, procedure, session or file word, or a denied function |
| `locks_rows` | A locking clause or hint |
| `not_parsed` | No grammar can read it |
| `query_too_long` | Longer than `semanticModel.queryDatasets.maxQueryLength` ([SETTINGS.md](SETTINGS.md)) |
| `unknown_table` | A table rule below is broken |

**Tables read.** `datasetQueryReads(sql, dialect, sources, options?)` lists `{ sourceKey, database, schema, table }` from the parsed statement. It is derived when needed and never stored.

- It covers joins, subqueries, `UNION ALL` branches and CTE bodies. CTE names are not tables.
- Every table reference names at least a schema.
- A bare name, the name of a dataset included, a table in no source of the model, or a function in `FROM` other than `generate_series` and `unnest` is `unknown_table`. A schema-qualified name is not refused for being the table of a dataset.
- A table is in a source by its database; a name without one needs exactly one source. Whether the table exists is not checked here; the test checks it (below). Without `sources`, only the schema and function rules apply.
- A construct the walk does not know makes the statement `not_parsed`.
- **Read twice (#676).** The SQL parser lists the tables, and a token scan lists what stands in relation positions. The two must agree. Otherwise the problem is `unknown_table` with `reason: not_read_for_certain`.
- A table after a comma that follows `JOIN ... ON` is read.
- A table in a system catalog is refused: `unknown_table` with `reason: system_catalog` (`pg_catalog`, `information_schema`, `pg_toast`, `pg_temp*`, Snowflake's `snowflake` database and `account_usage` family, and DuckDB's `system` and `temp` catalogs).
- A function, a path or a literal in relation position is refused.

**Relation helper.** `datasetRelationSql(dataset, dialect, alias, sources?)` gives what stands after `FROM`, with the alias: the quoted table reference of a table dataset, or `(<query>) AS <alias>` for a query. `datasetCteSql` gives `<name> AS (<query>)`, or null for a table dataset. Code that writes SQL over a dataset uses it and builds no reference of its own. The record's section 11 has the other forms and caveats.

### Testing a dataset query (#669)

`POST /api/semantic-models/:id/dataset-queries/test` with `{ sql, sourceKeys?, datasetSource? }` (`semantic_models:write`; request, response and errors in [API.md](../API.md#test-a-dataset-query-qds3)). It tells whether the query works, which columns it gives and its first rows. It stores nothing and calls no model. Code: `apps/api/src/semantic-models/dataset-queries/` (`dataset-query-test.ts` pure parts, `dataset-query-test.service.ts`, `dataset-query-test.controller.ts`).

![Query step of a new dataset with a passed test, the tables read and the first rows, the email column hidden](../ux/screenshots/web-semantic-model-query-dataset-tested-desktop-dark.png)

*The web query step after a test passed (sample data).*

`sourceKeys` names the sources the query reads. It may be left out when the model has exactly one. Two or more keys make a [query over several connections](#several-connections-676). `datasetSource` names one source instead, which may be a [connection the model does not have](#a-query-on-another-connection-1322).

**Check order.** A later check is `not_run` when an earlier one stops the test.

| Step | Check | What happens |
|------|-------|--------------|
| 1 | `read_only` | `analyzeDatasetQuery`: the rules above, before any connection. A read-only problem fails `read_only`. A table rule problem alone passes `read_only` and fails `tables_exist`. Either way no connection is opened |
| 2 | `tables_exist` | Each table read, against the live catalog. PostgreSQL asks the catalog, whatever the login was granted; other engines list the schema's tables |
| 3 | `column_names` | A zero-row run gives the columns and types. A name that is empty or used twice fails the check; `runs` then counts as passed and no row is read |
| 4 | `runs` | The first rows. Then the row count, which never fails a check |

**Status.** `read_only` failed: `blocked`. Else another check failed: `failed`. Else a check `inconclusive` or `not_run`: `inconclusive`. Else `passed`. Rows, row count and `truncated` are filled only for `passed`.

**Problem codes.** Those of the read-only rules above (with `line` and `column`), plus:

| Code | When |
|------|------|
| `unknown_table` | A table rule, a table missing from the catalog (`table`, `suggestion`, no position), or the database does not know it |
| `unknown_column` | The database does not know a column (`columnName`, and `suggestion` from the columns of the tables read, at most 20 tables) |
| `duplicate_column` | Two result columns have the same name, compared without letter case |
| `unnamed_column` | A result column has no name, or PostgreSQL's `?column?` |
| `query_failed` | The database refused the statement for another reason (`engineCode` when it gives one) |
| `input_type_not_supported` | [Several connections](#several-connections-676): a column that is read has a type that cannot be carried faithfully (`table`, `columnName`). `runs` is `inconclusive` |
| `permission_denied` | Several connections: the login may not read an input (`table`, and `columnName` when known). `runs` is `inconclusive`; never reported as a missing table |
| `write_refused` | The read-only session or the driver's validator refused a statement the rules let through. `read_only` fails, so the status is `blocked` |

A position is given for a database error only when the engine reports one inside the query text. PostgreSQL counts in code points, and Knecta converts that to UTF-16 units, as the editor counts. Accepted limit: on a `SQL_ASCII` database the column after a non-ASCII character can still be off. Snowflake's unit is not verified.

**Unknown column.** The database's message is read for the column name only when the engine's code means undefined column (PostgreSQL `42703`, Snowflake `000904`), or, on an engine without codes, when the message starts in the engine's own form of that error. Otherwise the problem is `query_failed`, with `engineCode` when there is one: another error's message can quote a row value.

**Inconclusive codes** (on a check, never a pass):

| Code | When |
|------|------|
| `connection_unavailable` | No session or catalog answer: connection down, lost, or the warehouse cannot do it now |
| `timeout` | The time limit |
| `permission_denied` | The login may not read the catalog or the table |
| `not_supported` | The engine has no such operation |
| `columns_unknown` | A driver with no column metadata returned no column names (no current driver with a catalog) |
| `database_unknown` | A table names no database and its source has none |

**The three statements.** The query goes between brackets on its own lines, without its trailing semicolon:

1. `SELECT * FROM (<query>) AS q LIMIT 0` (columns and types)
2. `SELECT * FROM (<query>) AS q LIMIT <testRowLimit + 1>` (at most `testRowLimit` rows are returned)
3. `SELECT COUNT(*) AS n FROM (<query>) AS q` (no count: `rowCount: null` and `rowCountReason` `timeout` or `unavailable`)

They run in one session of their own, outside the warehouse pool, each with a time limit of `semanticModel.queryDatasets.testTimeoutSeconds`. In a request the limit is at most 45 s, whatever the setting says ([Time budget of a request](#time-budget-of-a-request-828)). The catalog lookups and the login check are separate calls without that limit; the budget of the request ends them.

**Per engine.**

| Engine | `readOnlySession` | `readOnlyLogin` | Columns | Time limit |
|--------|-------------------|-----------------|---------|------------|
| PostgreSQL | `in_place` | `true` or `false` (table-level `INSERT`, `UPDATE`, `DELETE` or `TRUNCATE` on a table read gives `false`) | Types without modifiers; `fromTable` for a plain column of a table the query reads | Server statement timeout, plus a client limit 5 seconds later |
| Snowflake | `not_offered` | `unknown` | Types from statement metadata, `unknown` if none; no `fromTable` | Session statement timeout, in whole seconds |
| S3, Azure Blob (DuckDB) | `not_offered` | `unknown` | `DESCRIBE`; no `fromTable` | Client timer; the DuckDB process of the session is killed |

`not_offered` does not make a test `inconclusive`. `readOnlySession` is `not_checked` and `readOnlyLogin` `unknown` when no session was opened. `readOnlyLogin` is also `unknown` when its lookup fails or the query reads no table.

**Time limit on file connections.** DuckDB has no statement timeout, so a session with a time limit runs in a process of its own. At the limit the call fails, the process is killed and the session takes no further statement: the statement stops and frees its threads and memory ([#686](https://github.com/marinoscar/knecta/issues/686)). The same holds for the DuckDB session of a query over several connections. Details and measurements: [DATABASE-CONNECTIONS.md](DATABASE-CONNECTIONS.md#optional-driver-capabilities-for-a-dataset-query-669).

Not verified on a real engine: Snowflake's column types, time limit and error positions; DuckDB's zero-row run. PostgreSQL has an integration spec, `apps/api/test/dataset-query-test.pg.integration.spec.ts`.

**Masking.** A sensitive result column has every value replaced by `"[hidden]"` and carries `hidden: true`. A column is sensitive when its name, or any column it derives from, matches `dataAgent.valueIndex.denyPatterns`, whatever its alias (`email AS contact` is hidden). Derivation is proven only for one `SELECT` over tables (also `WITH x AS (...) SELECT * FROM x`). Otherwise, and when a deny-pattern name appears in the query, every result column is hidden. The value index and the profile samples use the same function (`sensitiveColumnsOfQuery`), computed from the stored query each time. The default patterns also hide names such as `full_name` and `customer_name`. It is a safeguard on screen, not access control. A name is tested as written and with each run of spaces, hyphens and dots as one `_`, so `E-Mail`, `Full Name` and `full.name` are hidden too ([#738](https://github.com/marinoscar/knecta/issues/738); [SETTINGS.md](SETTINGS.md#sensitive-column-patterns-dataagentvalueindexdenypatterns-738)). The value index uses the same rule: on an existing ontology it skips more fields from its next refresh, and values stored before stay until then. On PostgreSQL, Snowflake and DuckDB a name in double quotes is always a column, with its table or without (`p."E-Mail"`, `"E-Mail"`). An item that reads the result name of a sensitive item (`ssn AS a, a AS b`) is hidden too, and the derivation is not proven for a `PIVOT` or `UNPIVOT`.

**Result values.** Nested lists and structs are converted at every depth: a bigint becomes a string, a date ISO text and binary data `"[binary]"`. A cycle, or nesting deeper than 32, becomes `"[nested]"`.

**Privacy.** The rows go into the response and nowhere else: never stored, logged, audited, traced or sent to a model. No log line, audit row or error holds the query text, a row value or a database message; a failure is a code, a position and a name of the query. The log line holds the model id, status, check codes, counts and duration. The audit event `semantic_model.dataset_query_tested` holds the source key, status, column count, row count and duration. A request refused with a 4xx writes no audit event.

**Limits.** 20 tests per user per minute, in the API process (429 `RATE_LIMITED`).

**Sensitive columns of other readers.** See **Masking** above: the value index skips such a field with `deny_pattern`, and the profile sends no sample values for it.

### Drafting a dataset query with AI (#671)

`POST /api/semantic-models/:id/dataset-queries/draft` (`semantic_models:write`; request, response and errors in [API.md](../API.md#draft-a-dataset-query-with-ai-qds5)). A person describes a dataset in plain language, and may send the query in the editor to refine it. The answer is a proposed query. No element is created or changed, and no query runs on a warehouse. Code: `apps/api/src/semantic-models/dataset-queries/dataset-query-draft.*.ts` (`catalog` and `prompt` are pure).

It needs `semanticModel.queryDatasets.enabled` and `ai.enabled`. `sourceKeys` may be left out when the model has exactly one source. Two or more keys ask for [DuckDB SQL over several connections](#several-connections-676). `datasetSource` names one source instead, which may be a [connection the model does not have](#a-query-on-another-connection-1322); the catalog in the prompt is then that connection's.

**What the model sees.**

- The request, the current query and the history, as the person typed them. The client sends the history with each request; it is not stored as a conversation.
- The saved generation context, first: whole when it is small, else the notes, the general sections and the sections about the tables shown ([Generation context](#generation-context-sms1)).
- The engine, the database name and the rules of a dataset query.
- The catalog as names only: tables and views, columns, data types, not null, primary, unique and foreign keys, and table and column comments (cut at 300 characters).

**What it never sees:** a data value, a sample, a row, a statistic, a column default, a row estimate or a test result. The draft code calls no query, sample or statistics method (`apps/api/test/architecture/dataset-query-draft.spec.ts`). Comments and the context are free text and are sent as written.

**How tables are chosen**, in code, in this order:

1. The tables the current query reads (read from the text when the query does not pass the check).
2. Tables whose name, comment or column names match words of the request and of the person's earlier turns, best first.
3. Tables one foreign key away from those.
4. The model's own tables, then the others, while there is room.

| Limit | Value |
|-------|-------|
| Schemas listed | 20, those of the current query's and the model's tables first |
| Tables whose columns are read | 80, in the order above |
| Tables in the prompt | 40 |
| Size of the catalog | About 12,000 tokens (characters ÷ 4). A table of the current query enters even over it |
| Columns of one table | 150; the rest are counted |

A table whose columns were not read, or whose read failed, is left out and counted. When no table fits whole, tables are listed shortened: names, keys, column names and types, and "(N more columns not listed)".

**The cut note.** When tables or schemas are left out, or tables are shortened, the prompt says so, and `explanation` of a draft (or of an answer with no query) ends with "The catalog was cut to fit: 40 of 300 tables were considered (...)", the schemas that were not read, and the shortening. The count covers every table of the schemas that were listed.

**The check, in code.** The answer passes `analyzeDatasetQuery` (the [read-only rules](#query-as-a-dataset-source-668) above, for the one source), then every table it reads is looked up in the catalog listings, comparing names as the engine reads them (`datasetQueryNameMatch`): `"Customers"` is not `customers` on PostgreSQL. A missing one is `unknown_table` with the nearest name. A table of a schema that was not listed is not called missing. **Column names are not checked**; the [test](#testing-a-dataset-query-669) runs the query and finds them.

**Retry.** A refused draft is asked for once more with its problems (the refused query cut at 4,000 characters, at most 20 problems). If it is refused again, the response is `sql: null` with `problems`.

**Other outcomes.**

- A request to change data: `sql: null` and the problem `write_requested`, from the model's flag. Any query beside the flag is dropped.
- The model writes no query (for example the catalog does not hold what is asked): `sql: null`, empty `problems`, the reason in `explanation`, no retry.
- `changed` lists the lines of the new query that are new or differ from `currentSql`. Removed lines are not listed.

**What is stored.** One `llm_traces` row per call (`semantic_model_id`, phase `queryDraft`, purpose `draft_dataset_query`). It holds the prompt, so the request, history, query and catalog names, and the answer. Traces are sensitive and never logged. They are deleted after `semanticModel.traces.retentionDays` days ([SETTINGS.md](SETTINGS.md#traces-of-ai-suggestions-and-drafts-semanticmodeltraces-741)). Nothing else is stored.

**Audit.** `semantic_model.dataset_query_drafted`, one entry per request: `semanticModelId`, `sourceKeys`, `tableCount` (in the prompt), `catalogTables`, `refine`, `historyTurns`, `outcome`, `calls`, `problemCodes`, `traceId`. `outcome` is `drafted`, `no_query`, `refused`, `write_requested`, `llm_error`, `invalid_response`, or an error code in lower case (`error` without one); an error ending holds only the fields known by then. No entry for a 400, a 429, a switched-off 403 or a 404 model. Never the request or a query. Column reads write no log line; table listing and foreign key reads log schema names.

**Model.** Phase `queryDraft` of `agentConfigs.semanticModel` ([SETTINGS.md](SETTINGS.md)). The agent configuration page lists it as **Query draft**.

**Limits.** 20 drafts per user per minute, in the API process (429 `RATE_LIMITED`).

**Tests.** No LLM key is provided, so no live model call was made: the tests answer for the model. How good the drafts are has not been measured.

### Creating and checking a dataset from a query (#670)

Routes and error codes: [API.md](../API.md#add-a-dataset-from-a-query-qds4). Code: `dataset-queries/dataset-query-check.ts` (pure) and `dataset-query-check.service.ts`, and the authoring files in `elements/`. All need `semantic_models:write`. `semanticModel.queryDatasets.enabled` gates them: off, a write or check of a query dataset, and a remap or field check on one, answer 403 `QUERY_DATASETS_DISABLED`. Stored datasets keep working.

**Flow of `POST elements/from-query`** (`{ sql, name, primaryKey, sourceKeys?, datasetSource? }`), in this order:

1. The rate limit of the query test (20 per user per minute).
2. `If-Match`, the model, a given primary key, the name and same-source conflicts. Nothing has run yet.
3. The [test of the query](#testing-a-dataset-query-669), on the server. A result held by the client is never taken. Blocked or failed is 422; inconclusive is 503 `CONNECTION_UNAVAILABLE` and nothing is created.
4. The primary key names are matched to the result columns, without letter case when no name matches as written.
5. The fragment is built: a field per result column, the query as `source`, `source_kind` and `source_keys`.
6. The check below runs.
7. The dataset and its fields are stored, with the new source when `datasetSource` names one the model does not have ([below](#a-query-on-another-connection-1322)): origin `user`, `needs_review`. The dataset row holds the check outcome. A key that is not unique or holds a null, or an inconclusive check, does not stop the create; it is returned in `check` and `warnings`.

**Check steps**, for `from-query` and `elements/check`. Every statement runs in the read-only session of the query test, each under `testTimeoutSeconds`. The first step that does not pass ends the check.

| Step | Failed reason code | Evidence keys |
|---|---|---|
| Read-only rules | `QUERY_NOT_READ_ONLY` (`QUERY_TABLE_NOT_FOUND` when only a table rule is broken) | `problems` |
| `elements/check` only: a primary key is stated | `PRIMARY_KEY_REQUIRED` | none |
| Tables exist in the live catalog | `QUERY_TABLE_NOT_FOUND` | `problems` |
| Zero-row run, usable column names | `QUERY_FAILS` | `problems` |
| Every plain field's column is in the result | `QUERY_COLUMN_MISSING` | `fields`, `computedFields`, `resultColumns`, `missingColumns` |
| The stated type fits the result type | `QUERY_TYPE_MISMATCH` | the counts, `mismatched: [{ field, column, expected, actual }]` |
| Every key column is in the result | `QUERY_COLUMN_MISSING` | the counts, `primaryKey`, `missingColumns` |
| The primary key has no null | `KEY_HAS_NULLS` | the counts, `primaryKey` |
| The primary key has no duplicate | `KEY_NOT_UNIQUE` | the counts, `primaryKey` |

A passed check adds `readOnlySession`. A step that cannot run (lost connection, time limit, no permission to read a table) is `inconclusive`, never `passed`, with evidence `step`. A refusal of a key statement by the database's read-only session (SQLSTATE 25006) is `QUERY_NOT_READ_ONLY`. Computed fields have no column to look for. A type nobody stated or the engine does not tell is not compared. Evidence holds names, types, counts, codes and positions: never the query or a value.

**The two key statements**, over the relation of the dataset (`datasetRelationSql`, alias `q`), nulls first because two rows with no key also group as a duplicate:

```sql
SELECT 1 AS n FROM <relation> WHERE "k1" IS NULL OR "k2" IS NULL LIMIT 1
SELECT 1 AS n FROM <relation> GROUP BY "k1", "k2" HAVING COUNT(*) > 1 LIMIT 1
```

A row from the first is `KEY_HAS_NULLS`, a row from the second `KEY_NOT_UNIQUE`.

**Same source.** Two query datasets are the same when they read the same source(s) and their normalised text is equal. The same query on two connections is two datasets. When the sources of one cannot be told, the text decides. The text is compared without comments, white space folded, no trailing semicolon; literals, names and letter case as written (`normalizedDatasetQuery`). A query dataset and a table dataset may read the same table.

**Primary key.** A query declares none, so every write of a query dataset needs one (422 `PRIMARY_KEY_REQUIRED`).

**`POST elements`** takes a query dataset when the read-only rules pass and it has a primary key. It opens no connection and runs no check, so the row is `not_checked`.

**`PUT elements/:elementId`** follows the same rules. When the normalised query changes, the columns of the new result are read first (zero-row run, on a dry run too). A field of the fragment whose column is gone is 409 `QUERY_DROPS_FIELDS` with `details.fields` and `details.dependents`: the relationships that join on such a field and the metrics whose formula names its column. Nothing is rewritten. A field the fragment leaves out may go when its column is gone; one whose column is still there is 422 `FIELDS_REMOVED` as usual. A query that fails is 422; one that cannot be run is 503 and nothing is written. That zero-row run, on a dry run too, counts toward the 20 query tests per user per minute (429 `RATE_LIMITED`); a replace that keeps the query runs nothing and is not counted. A changed query or primary key resets the stored check (see **Review** below).

**`POST elements/check`** answers 200 `valid: false` for a refused query (problem at `/source`, code `query`, no connection opened) and for a missing primary key (`/primary_key`). `run: false` skips the check; a changed query that leaves a stored field out still runs a zero-row run. A field of a query dataset is checked against the query result. For a new dataset, or a relationship's `datasetFragment`, `datasetSource` may also name a [connection the model does not have](#a-query-on-another-connection-1322).

**Remap.** `toColumn` is a column of the query result (409 `COLUMN_NOT_FOUND`; 503 `CATALOG_UNAVAILABLE` when the columns cannot be read).

**Review.** A filtered bulk accept leaves out a dataset whose check failed or is inconclusive. `PATCH` and an accept by ids do not refuse it. The row holds the outcome of the create until a replace changes the normalised query (`evidence: { queryEdited: true }`) or the primary key (`{ primaryKeyEdited: true }`): the check status is then `not_checked` with no reason code, and nothing is proved again. A replace that changes neither keeps the result. `elements/check` stores nothing and `recheck` takes no dataset.

**Origin and audit.** Origin is `user`. `from-query` writes `semantic_model.dataset_query_tested` and `semantic_model.element_created`. The create, replace, check and remap rows carry `sourceKind: "query"`, never the query. Only the authoring routes use `DatasetQueryCheckService`; no MCP tool and no Data Agent code does (`apps/api/test/architecture/semantic-model-authoring.spec.ts`).

**Known limit.** The 429 of a replace is tested at service level, not over HTTP.

**Not exercised:** Snowflake and DuckDB.

**A source that is neither a name nor a query (#676).** `POST elements`, `PUT` and `elements/check` refuse it for a dataset that is not a query dataset: a source starting with a statement word, or holding SQL characters (`; ( ) , ' = < > * --`, `/*`) outside quotes. It is 422 `MODEL_INVALID` at `/source`, and `check` answers `valid: false`. A stored source sent back unchanged is accepted. Import and `PATCH` use their own narrower rule: a source with a space outside quotes that the model does not already store is refused (`QUERY_NOT_READ_ONLY`, inside `IMPORT_INVALID` on import).

**`PATCH /api/semantic-models/:id` (#676).** A query dataset that a `model` body adds or changes (its `source`, sources or `primary_key`) is checked as in an import: rules, `primary_key`, sources and tables by catalog listing, no query run. The feature switch applies. A failure is 422 with the first problem's code (`QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_TOO_LONG`, `PRIMARY_KEY_REQUIRED`, `QUERY_DATASETS_DISABLED`, `SOURCE_REQUIRED`, `SOURCE_NOT_DISCOVERABLE`) and `details { problems, truncated }`. Nothing is saved. A stored dataset sent back unchanged is not judged again. A table listing that fails does not block the write.

### A query on another connection (#1322)

A dataset from a query may read a connection the model does not use yet. The routes take `datasetSource` beside `sourceKeys`: `{ sourceKey }` or `{ connectionId, database }`, as for a table.

| Route | Body |
|---|---|
| `POST dataset-queries/test` | `{ sql, sourceKeys?, datasetSource? }` |
| `POST dataset-queries/draft` | `{ request, currentSql?, history?, sourceKeys?, datasetSource? }` |
| `POST elements/from-query` | `{ sql, name, primaryKey, sourceKeys?, datasetSource? }` |
| `POST elements/check` | `datasetSource`, for a new dataset or a relationship's `datasetFragment` |

**Rules.**

- A non-empty `sourceKeys` and `datasetSource` together are 400.
- `{ connectionId, database }` needs `connections:read` (403) and `use` on the connection (404), checked before anything is read or run.
- The server resolves it as for a table: 404 for an unknown connection or one you cannot use; 422 `SOURCE_NOT_DISCOVERABLE` for one that was never tested successfully or cannot list its tables. A connection and database the model already reads resolve to that source, and nothing is added.
- It is exactly one source. A connection the model does not have is always the query's only one. A query over [several connections](#several-connections-676) names sources of the model in `sourceKeys`.
- Test, draft and check store nothing: no source row, no change of the model version. `reads[].sourceKey` is the key the source would get.
- `from-query` tests the query again on the server. It then stores the dataset, its `source_keys`, the new source row, the source keys of the other datasets (as for a table dataset) and the history version in one transaction. A test that does not pass, or a stale `If-Match`, stores nothing. The audit row `semantic_model.element_created` lists `sourcesAdded`.
- `POST elements` still refuses a connection for a query dataset (422 `QUERY_DATASET_SOURCE_NOT_ALLOWED`): it runs no test. Use `from-query`.

**When the model reads every database of the chosen connection.** The source then names no database, so the query must. Every table is written `database.schema.table`, with the database that `datasetSource` asks for. This rule is for the API: the web names such a connection as the model's own source, never with `datasetSource`, so it does not send this case.

| The query | Test and `elements/check` | `from-query` |
|---|---|---|
| Names no database in front of a table | `inconclusive`, `database_unknown` | 503 `CONNECTION_UNAVAILABLE` |
| Names another database | `unknown_table` | 422 `QUERY_TABLE_NOT_FOUND` |

An AI draft that does not name the database is asked for once more, then refused (`sql: null`, with `unknown_table` problems).

**Datasets the model already has.** When a second source joins, a query dataset without `source_keys` gets the key of the model's first source. In a model with one source, a key that names no source of it is corrected to that source.

**In the Ossie document** the dataset holds the query as `source` and the key in `source_keys`. It never holds a connection id, a connection name or a credential. A key is made from the connection's name, as for any source ([Sources of a model](#sources-of-a-model-638)).

In a body with only `sourceKeys`, or with neither, nothing differs.

### Reading a query dataset (#673)

Design record: [datasets-from-a-query.md](../research/datasets-from-a-query.md), sections 14.1 and 21. Code: `sources/dataset-relation.ts` (pure), `sources/dataset-relation-session.ts`, `discovery/discovery.service.ts` (`relationRefs`), `elements/dataset-columns.service.ts`, `regeneration/query-drift.ts`, `interchange/import-queries.ts`.

Every reader checks the stored query against the [read-only rules](#query-as-a-dataset-source-668) again before anything connects. The length limit is not applied again. A query over several sources is read as [below](#several-connections-676).

**Proofs and dry runs.** Both forms are built in code:

| Reader | Form |
|---|---|
| Relationship proof, recheck and the key reads between two connections | A CTE in front of the statement: `WITH knecta_from_rows AS (<query>) ...` |
| Metric dry run | The query in brackets under the dataset's name, run through `runValidatedQuery` |

The measures and reason codes are those of a table. The rules are checked twice: before the check starts, and again where the statement is built. The whole statement then passes `validateReadOnly` and runs on the driver's read-only path.

| Outcome of `inconclusive` | When |
|---|---|
| `QUERY_NOT_READ_ONLY` | The stored query no longer passes the rules (nothing is sent), or PostgreSQL refuses a write (`25006`) |
| `QUERY_DATASET_NOT_SUPPORTED_YET` | A metric that mixes a dataset over several connections with a dataset of a connection, the proof step of a generation run for such a dataset, or a caller that passes no sources or cannot open connections |
| `unsupported_engine` | The connection runs no dataset query |

**Columns.** The columns of a query dataset are those of its result, read by a zero-row run and used by the remap of a field, the check of a field and `GET .../elements/:elementId/columns`. They are cached in the API process per model version and query, for at most 10 minutes and 200 entries. Limits:

- The tables under a query can change while the model does not, so an answer can be up to 10 minutes old. A column that is not in the cached answer is looked for in a new run.
- Only a successful answer is cached. Only a run counts toward the 20 query tests per user per minute.
- `queryDatasets.enabled` is looked at before the cache: while it is off, the columns route, the remap of a field and the check of a field of a query dataset answer 403 `QUERY_DATASETS_DISABLED`, a cached answer included.

**Read-only session.** Drift, the profile of a regeneration and the value index read a stored query in a session of their own (`withDatasetRelation`), with `testTimeoutSeconds` for each statement (drift runs inside a request, so at most 45 s there). Each statement passes `validateReadOnly`. They work while `queryDatasets.enabled` is off.

**Import.** `POST import` checks each query dataset in code: the rules for the source or sources it names, a `primary_key`, `enabled`, and the tables it reads by catalog listing. No query is run. A failure is a problem in `IMPORT_INVALID`, on a dry run too (codes in [API.md](../API.md#post-semantic-modelsidimport)). Imported query datasets get `source_kind` and `source_keys`. A `source` that is neither a table nor a query and has a space outside quotes is refused unless the model already stores it.

**Export.** Both `spec=0.1.1` and `spec=0.3` write the query as the `source` string. A query over several connections is also [marked as lossy](#several-connections-676). A 0.3 [import](#ossie-03-import) reads it back.

**Prompts.** No prompt of the generation steps, the element drafts or the suggestions holds a dataset's query text. A description prompt names the dataset and the tables the query reads; the others say "a query". The [query draft](#drafting-a-dataset-query-with-ai-671) is the exception by design: it sends the query in the editor.

**Not exercised:** Snowflake, file connections on a real driver, and a model call.

### Several connections (#676)

These are sources the model already has, named in `sourceKeys`. A connection the model does not have is never combined with others: it is chosen with `datasetSource` and is the query's only one ([A query on another connection](#a-query-on-another-connection-1322)).

A query dataset with two or more `source_keys` reads tables of several connections. Knecta runs it itself, in DuckDB. Code: `sources/dataset-query.ts` (rules), `sources/cross-source-relation.ts` (reading and running), `sources/dataset-relation.ts`.

**How to write it.** The query is DuckDB SQL. Each table carries its source in front:

- `<source>.<schema>.<table>`;
- `<source>.<database>.<schema>.<table>` where the source has no fixed database.

`<source>` is the source key with `-` written as `_` (`shop-warehouse` is `shop_warehouse`). A name that is not a plain identifier is written in double quotes. Two databases of one connection are two sources.

**Refused before any connection.**

| Refused | Problem |
|---|---|
| A table with no source, or with a name that is no source of the model | `unknown_table`, `reason: source_missing` |
| A source of the model that the query does not name in `sourceKeys` | `unknown_table`, `reason: source_not_chosen` |
| A file or a path, a function that reads a file or the network, or another function in `FROM` | `unknown_table`, `reason: not_a_table` or `source_missing` |
| A system catalog | `unknown_table`, `reason: system_catalog` |
| Tables that the parser and the token scan do not read the same way | `unknown_table`, `reason: not_read_for_certain` |
| A table name used as a column | `unknown_table`, `reason: table_as_column` |
| `ATTACH`, any write, a second statement | The [read-only rules](#query-as-a-dataset-source-668) |

A key in `sourceKeys` that the model does not have is 422 `SOURCE_NOT_FOUND`. Every source must be on an engine that runs dataset queries.

**How it runs.**

1. For each table, code builds one read-only `SELECT` of the columns the query names. It takes all columns when the select list cannot be attributed to a table with certainty (`*`, `NATURAL`, `EXCLUDE`, `PIVOT`, `UNPIVOT`, `COLUMNS`, `SUMMARIZE`, a column alias list, a whole row). The statement is checked again and runs on the read-only path of that table's connection.
2. It reads at most `dataAgent.research.intermediateRowCap` rows (default 10000). A table over the cap ends the read with `input_too_large`, naming the source and the table. No result over part of the rows is ever computed.
3. The connections are closed. The rows are loaded into an in-memory DuckDB session, which is then locked (`DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS`).
4. The query runs there, with each table name replaced by the name of its loaded input.

**Types: faithful or refused.** On PostgreSQL only the types below are read. A column of any other type (interval, `timetz`, money, enums, geometry, other arrays, user types) is refused before any row is read. Snowflake and file connections are read as before: by the catalog type where it is plain, else by the values.

| PostgreSQL type | Loaded as |
|---|---|
| `boolean` | `BOOLEAN` |
| `smallint`, `integer`, `bigint` | `BIGINT` |
| `real` | `FLOAT` |
| `double precision` | `DOUBLE` (`NaN` and `Infinity` kept) |
| `numeric`, `decimal` | read as text; `DECIMAL(p,s)` when the declared precision and scale fit, else `DECIMAL(38,scale)` (the declared scale or the widest of the values; 9 with neither). Over 38 digits is refused. With `NaN` or `Infinity`: `DOUBLE` only if every finite number is exact, else refused |
| `date` | read as text; `DATE` |
| `timestamp` | read as text; `TIMESTAMP`, microseconds kept |
| `timestamptz` | read in UTC; `TIMESTAMPTZ` |
| `time` without time zone | read as text; `TIME` |
| `varchar`, `text` | `VARCHAR` |
| `char(n)` | `VARCHAR`, trailing spaces removed |
| `uuid` | `UUID` |
| `bytea` | read as hex; `BLOB` |
| `json`, `jsonb` | read as text; `VARCHAR` |
| `smallint[]`, `integer[]`, `bigint[]` | `BIGINT[]` |
| `text[]`, `varchar[]` | `VARCHAR[]` |
| `boolean[]` | `BOOLEAN[]` |

Arrays must be one-dimensional with lower bound 1. A value that does not match the expected form (an `infinity` date, for example) is refused. A refusal is `input_type_not_supported`, naming source, table and column. It is `inconclusive` everywhere, like `input_too_large`: test, checks, proofs, metric dry runs, value index, Doctor. The Data Agent refuses the answer (`dataset_query_refused`). A date or a timestamp does not depend on the time zone of the API process.

**Permissions and cancel.** A login that lost the right to read a table or column is `inconclusive` with `permission_denied`, naming source and table. It is never reported as a missing table. A cancel returns promptly, without waiting for a slow read. A DuckDB statement that is already running is stopped ([#686](https://github.com/marinoscar/knecta/issues/686)).

Nothing is attached. No connection sees the tables of another. The rows are read again for each run; nothing is cached.

**Test.** The response adds `inputs: [{ sourceKey, table, rows, durationMs }]`, `joinMs` (time in DuckDB) and `inputRowCap`. A table over the cap is the problem `input_too_large`, and `runs` is `inconclusive`. `readOnlySession` is `in_place` only when every connection's session is read-only.

**Draft.** The model gets the catalog of each chosen source, with the prefixed names, and is asked for DuckDB SQL. The table and size limits are shared between the sources.

**Create, replace, check, columns.** The routes take several `sourceKeys`. The dataset stores them all. The key proof runs in DuckDB over the same inputs. A create whose test hits the cap is 503 `CONNECTION_UNAVAILABLE` (`details.reason: input_too_large`) and stores nothing.

**Other readers.**

| Reader | Behaviour |
|---|---|
| Relationship check and recheck | Proven on sampled keys, as a [relationship between connections](#relationships-between-connections-645), with the keys read through the dataset's query. `input_too_large` is `inconclusive` |
| Proof step of a generation run | Does not read such a dataset: `inconclusive`, `QUERY_DATASET_NOT_SUPPORTED_YET`. A recheck proves it |
| AI drafts | The prompt shows `query over <source keys> (DuckDB)`. A drafted relationship with such a dataset at either end is marked `cross_source` |
| Formulas | Formulas over such a dataset are written, checked and rewritten (field remap, replace) in the DuckDB dialect |
| Metric dry run | Runs in DuckDB when every dataset of the metric is of this kind. A metric that mixes one with a dataset of a connection is `inconclusive` with `QUERY_DATASET_NOT_SUPPORTED_YET` |
| Drift | Columns are compared by name and by kind of type (number, text, time, other), because DuckDB types them. An entry carries `sourceKeys`; a removed or unreadable table carries its `sourceKey` |
| Value index | Read through DuckDB. A field whose input is over the cap is skipped with `input_too_large` |
| Ontology graph | The Dataset node carries `sourceKeys`. A relationship with it has `crossSource: true` |
| Data Agent | [DATA_AGENT.md](DATA_AGENT.md#19-query-datasets) |
| Ontology Doctor | [ONTOLOGY-DOCTOR.md](ONTOLOGY-DOCTOR.md#query-datasets) |

**Export and import.** The export keeps the query as the `source` string in both versions. Another tool cannot run it, so the export marks it: the dataset counts in `X-Ossie-Lossy-Mappings` (then sent for 0.1.1 too) and is named in `X-Ossie-Lossy-Datasets`. Import checks the rules in code and looks each table up on its own source. It never runs the query.

**Web.** In the query step, "+ Connection" adds a second connection, and a note explains the change. "Insert a table" asks which connection and inserts the prefixed name. A test shows the rows read on each connection and the join time. The connections of a stored dataset cannot be changed with "Edit query". For a source with no fixed database whose database the model cannot tell yet, the person types the database.

**Limits.**

Not supported yet:

- The proof step of a generation run does not read such a dataset (`inconclusive`, `QUERY_DATASET_NOT_SUPPORTED_YET`). A recheck proves it.
- A metric that mixes such a dataset with a table of a connection is not run.
- No relationship candidate is proposed for such a dataset. A person adds one.
- A verified query that reads such a dataset together with a table of a connection is refused: 422 on create and validate. The Ontology Doctor reports `query_dataset_not_supported_yet`.

Also:

- In the Ontology Doctor's dependency index, the impact of a source table is on such a dataset as a whole, not on single fields.
- Nothing is cached. The inputs are read again for every statement, so each test, answer and check-up reads the tables again.
- The query is valid inside Knecta only.

**Tests.** `apps/api/test/dataset-query-cross-source.pg.integration.spec.ts` uses real PostgreSQL databases. Its data lake side is a stand-in DuckDB session. No real file connection, Snowflake or model call was exercised.

---
## API Endpoints

### Time budget of a request (#828)

A route of a semantic model that reaches a data source or a model inside its request has 50 seconds (`@RequestBudget()`, [ARCHITECTURE.md](../ARCHITECTURE.md#request-flow)). Then it answers 504 `REQUEST_TIMED_OUT`, the statements and model calls are stopped, and nothing was changed.

- One statement of a query test, a check, a metric recheck or drift has at most 45 s, so it normally ends first, with its own reason (`timeout`, `inconclusive`).
- One model call of a suggestion or a draft has `semanticModel.llm.callTimeoutSeconds` (120), but never longer than the request.
- A write that has started is finished and answered as usual (`commitWithinBudget`).
- `PATCH .../elements/:elementId`, `POST .../elements/bulk`, `POST .../elements/:elementId/proposal`, `POST .../elements/:elementId/recheck`, `POST .../elements/:elementId/remap`, `PUT .../domains`, `PUT .../context` and `POST .../runs` (with `saveContext`) also answer 503 `BULK_TIMEOUT` when the write itself takes too long ([Review](#review)). Nothing is changed then, and `POST .../runs` creates no run, as after a 504.
- Generation runs work in the background and have no such budget.

All endpoints require authentication. Base path: `/api/semantic-models`

### Semantic Model CRUD

#### 1. List Semantic Models

```http
GET /api/semantic-models
```

**Query Parameters:**
- `page` (number, default: 1) - Page number
- `pageSize` (number, default: 20, at most 100) - Items per page
- `search` (string, optional) - Search in name/description
- `status` (enum, optional) - Filter by status (draft, generating, ready, failed)
- `connectionId` (UUID, optional) - Models with any [source](#sources-of-a-model-638) on this connection
- `sortBy` (enum, default: 'createdAt') - Sort field (name, status, createdAt, updatedAt)
- `sortOrder` (enum, default: 'desc') - Sort direction (asc, desc)

**Permission:** `semantic_models:read`

**Response (200):**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "name": "Sales Analytics Model",
        "description": "Semantic model for sales data",
        "connectionId": "uuid",
        "databaseName": "sales_db",
        "sources": [
          { "key": "sales", "connectionId": "uuid", "connectionName": "Sales", "dbType": "postgresql", "databaseName": "sales_db" }
        ],
        "status": "ready",
        "modelVersion": 1,
        "tableCount": 8,
        "fieldCount": 45,
        "relationshipCount": 12,
        "metricCount": 5,
        "createdByUserId": "uuid",
        "createdAt": "2024-01-01T00:00:00Z",
        "updatedAt": "2024-01-15T10:30:00Z"
      }
    ],
    "total": 25,
    "page": 1,
    "pageSize": 20,
    "totalPages": 2
  }
}
```

---

#### 2. Get Semantic Model by ID

```http
GET /api/semantic-models/:id
```

**Parameters:**
- `id` (UUID, path) - Semantic model ID

**Permission:** `semantic_models:read`

**Response (200):** Single semantic model object including full OSI model JSON and `lastRun: { id, outcome, failedTables } | null` (SMQ.2): the newest run of the model, its report `outcome` (`completed`, `completed_with_warnings`, `failed`, `interrupted`, `abandoned`, or `null` for a run with no report) and `failedTables` (`[{ table, reasonCode, message }]`, empty when none). `null` when the model has no run. Also `failedTables: [{ table, reasonCode, message, runId }]` (SMQ.16): the outstanding failed tables of every completed run, see [Regenerating part of a model](#regenerating-part-of-a-model-smq16).

**Response (404):** Model not found

---

#### 3. Update Semantic Model

```http
PATCH /api/semantic-models/:id
```

**Permission:** `semantic_models:write`

**Request Body:** Partial update: `name` (at most 200 characters), `description` (at most 1,000) and `model` (a whole Ossie document). An optional `If-Match` header with the model version gives 409 `MODEL_VERSION_STALE` when it is no longer current.
```json
{
  "name": "Updated Model Name",
  "description": "Updated description"
}
```

**Response (200):** Updated semantic model object. With a `model` it also has `validation`, `ontologiesOutOfDateHidden` and `ontologiesOutOfDate` (see [`docs/API.md`](../API.md); absent means unknown).

**Response (404):** Model not found

**Response (422):** When the body carries a `model` that fails the structural checks (see "Fatal structural checks"): `{ message: "Semantic model validation failed", details: { fatalIssues, warnings } }`. Nothing is saved.

**Ossie conformance (SMQ.4):** when `model` is sent and passes the structural checks, the document is normalized (see [Ossie schema validation](#ossie-schema-validation-smq4)) and checked against the official Ossie 0.1.1 JSON Schema. A document that does not conform is refused with **422** `OSSIE_SCHEMA_INVALID` and `details.problems = [{ pointer, message }]` (plus `specVersion`, `truncated`, `warnings`); nothing is saved. On success the normalized document is stored and `spec_*` columns are refreshed.

---

#### 4. Delete Semantic Model

```http
DELETE /api/semantic-models/:id
POST   /api/semantic-models/:id/deletion/continue
```

**Permission:** `semantic_models:delete`, level `owner`

A model is deleted in the background (`semantic-models/deletion/`, #826). The request sets the status to `deleting`, records the deletion in `semantic_model_deletions` and answers **202** with the model and its `deletion`. The list and detail carry `deletion` (null unless `deleting`); `GET /:id` answers 404 once the model is gone. It cannot be cancelled or undone.

**Refused, nothing deleted:** 404 unknown model; 409 `SEMANTIC_MODEL_IN_USE` while an ontology of any status uses it (`details: { ontologies: [{ id, name }], hidden }`, only ontologies the caller reaches; `ontologies.semantic_model_id` is `ON DELETE RESTRICT`, #746); 409 `RUN_IN_PROGRESS` while a run of it is pending or running (`details.runId`); 409 `SEMANTIC_MODEL_DELETING`.

**Steps**, in order. Each deletes what is there now, in batches, one transaction per batch, so it can run again safely.

| Step | Deletes |
|---|---|
| `take_out_of_use` | Nothing: the model becomes `deleting` (done by the request) |
| `delete_review` | Element review state (`semantic_model_elements`), then the change history: `change_items`, `change_snapshots`, `change_versions` and `change_blobs` |
| `delete_runs` | The traces of its runs, the runs, and the traces of suggestions and drafts |
| `delete_model` | Context parts, then the model row, with its sources, its synonym suggestion jobs and the deletion record |

Unlike before, **the runs of a model and their traces are deleted with it**.

**Locks.** Every write of a model, its elements, context or runs, and the creation of an ontology on it, first locks the model's row and refuses a `deleting` model (`deletion/model-deletion-guard.ts`), and the request takes the same row before its checks, so a write either commits first and is deleted, or is refused.

**Synonym suggestions that are being made** (#827) do not refuse a deletion. The request asks their jobs to stop: each ends as `cancelled` before its next model call, or simply goes with the model when that is gone first. No new job starts on a `deleting` model.

**Other writers** answer 409 `SEMANTIC_MODEL_DELETING`: update, import, validating the stored model, context, elements and their checks, domains, suggestions, drafts, dataset query test and draft, regeneration, `POST /api/ontologies` on the model and `PUT /api/ontologies/:id/semantic-model` with it. Reads still answer, and the model's name is free for a new model. The `backfill-extensions` and `fix-time-flags` maintenance runs skip it, and Home does not count it. Its connections stay in use until it is gone.

**Stopped and continue.** A step that fails for a passing reason is tried 3 times (waits of 2 s and 8 s). After that, or on another failure, the deletion is `stopped` (`errorCode` `database_error` or `internal`) and the model stays `deleting`. `POST .../deletion/continue` (202, the model with its `deletion`) goes on at the first step that is not done; 404 without a deletion, 409 `DELETION_RUNNING` while it runs.

**Take-over.** A deletion whose API process ended is resumed by any API process: at once after a clean shutdown, else after 2 minutes without a heartbeat, checked at start-up and every 30 seconds. A stopped one waits for a person.

**Benchmark suites** delete their own models through the same service and wait for the end (`removeSemanticModelAndWait`); 503 `SEMANTIC_MODEL_DELETION_STOPPED` when it stops.

**Audit:** `semantic_model.deletion_started`, `_stopped` (step and code), `_continued` (step) and `semantic_model.deleted` (name and counts per step).

---

#### 5. Export Semantic Model as YAML

```http
GET /api/semantic-models/:id/yaml
```

**Permission:** `semantic_models:read`

**Response (200):** `{ yaml, name, specVersion, specValid, problems }`: the YAML editor's read. It delegates to the export code (`SemanticModelsService.exportDocument`, `format=yaml`, `spec=0.1.1`), so the YAML is byte for byte the downloaded file: the normalized document (root `version: "0.1.1"`, Knecta values in `custom_extensions`). An export is not refused when the stored model does not conform: the web editor loads a model through it to fix it, so `specValid: false` and `problems` say so instead. Not audited (downloads use `GET /:id/export`, audited `semantic_model.exported`).

**Response (404):** Model not found. **Response (400):** the model has no document.

---

#### 6. List Runs for Semantic Model

```http
GET /api/semantic-models/:id/runs
```

**Permission:** `semantic_models:read`

**Response (200):** every run of the model, newest first, not paged. Each has the fields of [Get Run Status](#8-get-run-status) without `contextParts`.

```json
{
  "data": [
    {
      "id": "uuid",
      "status": "completed",
      "startedAt": "2024-01-15T10:00:00Z",
      "completedAt": "2024-01-15T10:05:32Z",
      "sources": [],
      "contextSummary": { "parts": 0, "files": 0, "characters": 0 }
    }
  ]
}
```

**Response (404):** Model not found

---

### Ontologies on a model (OSL.1)

```http
GET /api/semantic-models/:id/ontologies
```

**Permission:** `semantic_models:read`, level `use` on the model (no access is the 404 of an unknown id).

**Response (200):** `{ items: [{ id, name, status, graph, canEdit, dataAgentEnabled, concepts: { total, withData } }], hidden, tables: [{ dataset, concepts: [{ ontologyId, name, displayName }] }] }`. `items` are the ontologies on the model that you can reach and `hidden` counts the others; `tables` has every dataset of the stored model. Without `ontologies:read`, `items` and `tables` are empty. The route is served by the ontologies code: [`ONTOLOGY.md`](ONTOLOGY.md#5b-data-link-and-the-ontologies-of-a-model-osl1) and [`docs/API.md`](../API.md), "GET /semantic-models/:id/ontologies".

---

### Ossie 0.3 export (SMQ.17)

Issue [#325](https://github.com/marinoscar/knecta/issues/325), epic #308. Knecta stores Ossie **0.1.1**. Ossie `main` is **0.3.0.dev0**: unreleased, declared mutable upstream, and it rejects the 0.1.1 shape. Storage does not move; Knecta **exports** the 0.3 shape and [**imports**](#ossie-03-import) it, both through pure adapters, so the day a 0.3 release is tagged the migration is a known quantity.

```
GET /api/semantic-models/:id/export?format=yaml|json&spec=0.1.1|0.3     (semantic_models:read, attachment)
```

Headers: `X-Ossie-Spec-Version`, `X-Ossie-Spec-Status` (`development` for 0.3, `released` for 0.1.1), `X-Ossie-Schema-Valid` (against the pinned schema), `X-Ossie-Lossy-Mappings` (count of findings that lose information; sent for 0.3, and for 0.1.1 when a dataset query reads several connections, which also sends `X-Ossie-Lossy-Datasets`). An invalid document is still sent, so the owner can inspect it; the header says it fails the schema.

**Code.** `apps/api/src/semantic-models/agent/osi/ossie-03/`: `exportToOssie03(model)` is pure (no I/O, input never mutated) and returns `{ document, findings, summary }`. Every mapping that cannot carry information portably is a **finding** with a reason code (element key and code only, never an expression, description or value). `portable-sql.ts` is a conservative check of the portable Ossie SQL subset; `datatype.ts` maps types; `schema-validator.ts` pins and runs the schema.

| 0.1.1 (stored) | 0.3.0.dev0 (export) | Findings |
|---|---|---|
| dataset `source` (`database.schema.table`) | `source: { kind: "table", identifier: [database, schema, table] }`, names without quoting; a `source` that names no table stays a string | none |
| `semantic_model[0]` wrapper | flat root with `version: "0.3.0.dev0"` | `extra_semantic_model_dropped` |
| `custom_extensions` (data as a JSON string) | `nonportable_extensions` (data as an object); Knecta's entry under `vendor_name: "KNECTA"` | `extension_data_not_json`, `extension_data_not_object` |
| expression `dialects[ANSI_SQL]` | `expression.sql` only when it passes the portable SQL check; otherwise `nonportable_dialects`, never silently in `sql`. Other dialects go to `nonportable_dialects` unchanged | `expression_not_portable`, `expression_no_ansi_sql`, `expression_missing` |
| Knecta `data_type` | `datatype` enum | `datatype_opaque`, `datatype_unrecognised`, `is_time_made_explicit` (the added `dimension.is_time: false` is marked `is_time_implicit: true` in Knecta's entry of the field) |
| relationship `cardinality` (Knecta extension, SMQ.7) | `cardinality` (`ManyToOne`, `OneToOne`, `OneToMany`) when present | `cardinality_not_representable` (many-to-many), `cardinality_unrecognised` |
| field `label` | `display_name` | none |
| metric label (Knecta `label`) | `metrics[].display_name`; no longer repeated in Knecta's entry | none |
| field `default_aggregation` (Knecta extension, SMQ.8) | `extended_metadata.default_aggregation` when present | `default_aggregation_unrecognised` |
| dataset `label` | no 0.3 home; stays in the Knecta extension | `dataset_label_nonportable` |
| model `domains`, dataset `domain` and `domain_reason` (SMQ.19, Knecta extension) | stay in the Knecta extension, so they leave under `nonportable_extensions` with `vendor_name: "KNECTA"`, on the root and on the dataset. 0.3 has no domain concept (`group_labels` groups fields, not datasets) | none: the exporter does not read them |
| other keys | dropped | `unknown_property_dropped`, `empty_key_dropped` |

**Conformance.** One upstream commit, `5c13e62a31513dc7dd44e9b5e241878016a282b3`, pins the 0.3 core schema (SHA-256 `b19c09a4f917130f0027e97904497cf72fd643e6c88d4d7631c7f36f0862e244`), the ontology and mapping schemas, the vendored examples and the official validator CI runs (details in `apps/api/src/semantic-models/agent/osi/schema/README.md` and `apps/api/src/ontologies/business/spec/README.md`). `ossie-03-conformance.spec.ts` validates the examples, the exported fixture gold model and the replayed generated model against the schema, and fails on a deliberately broken document (the "Ossie 0.3 conformance" step of the `api` job). The Ossie step of the CI job "Script, CLI and Ossie Checks" runs the upstream validator, schema and semantic checks, on every 0.3 document Knecta writes ([TESTING.md](../TESTING.md#official-ossie-validator)). Updating the pin is a deliberate PR.

**Tracking upstream.** What to watch in `apache/ossie`: the dated list of spec changes (changelog) and the roadmap in the repository, tags (the next release is `0.3.0-incubating`; no tag carries `0.3.0.dev0`), and any change to `core-spec/ossie-schema.json`, `ontology/` or `validation/` on `main`. Because 0.3.0.dev0 is mutable, a newer draft can make a document invalid without any Knecta change; the pin keeps CI stable and a re-pin shows the difference.

**Rule.** Storage moves to 0.3 only after a **tagged release**, in its own epic (migration of stored models, validator and generation agent).

### Ossie 0.3 import

Issue [#768](https://github.com/marinoscar/knecta/issues/768), epic [#763](https://github.com/marinoscar/knecta/issues/763). [Import and validate](#import-export-and-validate-smq15) also take a document whose root `version` is `0.3.0.dev0`. It is checked against the pinned 0.3 schema, read into the 0.1.1 shape by the pure `agent/osi/ossie-03/import-0.3.ts` (the inverse of the export), and then goes through the same path as a 0.1.1 document. Only 0.1.1 is stored.

| 0.3.0.dev0 | 0.1.1 (stored) |
|---|---|
| flat root | `semantic_model[0]` wrapper, `version: "0.1.1"` |
| `nonportable_extensions` | `custom_extensions` (data as a JSON string); the `KNECTA` entry back under `COMMON`, key `knecta` |
| `expression.sql`, `nonportable_dialects` | `dialects`: `sql` as `ANSI_SQL`, the others unchanged |
| `source: { kind: table, identifier }` | `database.schema.table`, quoted where needed (`sources/dataset-source.ts`); a string `source` stays |
| `datatype` | Knecta `data_type`, only when Knecta's entry has none |
| `cardinality` | Knecta relationship `cardinality` |
| field `display_name` (else `label`), metric `display_name` | field `label`, Knecta metric label |
| `extended_metadata.default_aggregation` | Knecta `default_aggregation`, only when Knecta's entry has none |
| Knecta `is_time_implicit` | removed, with the `is_time: false` the export added |

What 0.1.1 has no place for is left out and listed in `lossy` (`{ pointer, code, element, detail? }`, `element` null for the model itself; `detail` names a dialect, vendor, type or property, never a value or an expression):

| Code | Left out or kept |
|---|---|
| `dialect_dropped` | A dialect 0.1.1 has no name for |
| `ansi_sql_dialect_dropped` | A second `ANSI_SQL` expression beside `sql` |
| `vendor_extension_dropped` | An extension of a vendor 0.1.1 has no name for |
| `label_dropped` | A field `label` beside another `display_name`; on a metric, `display_name` replaces another label of Knecta's entry |
| `datatype_opaque` | `Opaque`, with no type in Knecta's entry: the field gets no type |
| `metric_datatype_dropped` | The `datatype` of a metric |
| `extension_value_kept` | Knecta's entry has another `datatype`, `default_aggregation` or `cardinality`: the entry wins |
| `dataset_metric_dropped` | A metric of a dataset |
| `metric_agg_dropped` | A metric that uses another through `AGG(...)` (the whole metric) |
| `hidden_dropped`, `group_labels_dropped`, `desired_direction_dropped`, `default_time_granularity_dropped` | The extended metadata of that name |

A temporal field that leaves `is_time` unset is a time dimension in 0.3 and is stored as one; this loses nothing and is not listed.

Two things block the import, as problems (422 `IMPORT_INVALID`; on a dry run `valid: false`): `EXPRESSION_NOT_REPRESENTABLE` (no `sql` and no dialect 0.1.1 knows) and `SOURCE_IDENTIFIER_TOO_LONG` (more than three names). A document that fails the 0.3 schema is refused the same way. Pointers, of problems, warnings, `lossy` and the source check, go into the document as given (in a merge, those marked `document: "result"` go into the merged result).

**Round trip.** The export leaves some of the stored wording out, such as the order of dialects or a database a `source` omits. `keepStoredWording` (`interchange/import-ossie-03.ts`) keeps the stored property wherever the stored model, exported and read back, says the same, and the stored `source` for the same table (letter case included). So the 0.3 export of a model, imported back with `mode: replace`, changes nothing. The data of an extension is compared as JSON, not as text. The stored wording is not kept if the result would fail the 0.1.1 schema.

### Number format of a field or metric (NF.4)

The Knecta extension value `number_format` of a field or metric states how its numbers are shown, for example `{"knecta":{"number_format":{"kind":"amount","decimals":2,"currency":"USD"}}}`. Keys, rules, what it does not touch and how answers use it: [NUMBER-FORMATS.md](NUMBER-FORMATS.md), "In the semantic model". A broken value is 422 `MODEL_INVALID` on every write (`IMPORT_INVALID` for a file), and `PATCH /api/semantic-models/:id` then also answers `details.problems`. Element summaries carry `numberFormat` when set.

### Domains (SMQ.19)

Issue [#482](https://github.com/marinoscar/knecta/issues/482), epic #308. Design: `docs/research/semantic-model-quality.md`, section 5.8.

A **domain** is an area of the business that people name when they ask a question: Sales, Purchasing, Human resources. It groups datasets on screen. Ossie has no domain concept (0.3 has `group_labels` for fields, which is something else), so Knecta stores domains as extension data of the document.

**Storage.** In the Knecta extension (`custom_extensions`, vendor `COMMON`, key `knecta`), read and written only by `apps/api/src/semantic-models/domains/domain-document.ts` (`readDomains`, `writeDomains`):

| Where | Key | Value |
|---|---|---|
| `semantic_model[0]` | `domains` | `[{ name, description, origin: schema\|ai\|user, status: suggested\|accepted\|edited }]` |
| dataset | `domain` | The domain name, a string. `null` is stored as no key |
| dataset | `domain_reason` | One sentence, at most 200 characters |

A domain is identified by its name, unique without regard to letter case, at most 60 characters. A description has at most 300 characters. `readDomains` is tolerant of a hand-edited document: an entry with no name is skipped, a duplicate name keeps the first, and a dataset that names a domain missing from the list gets an entry for it (origin `user`, status `edited`).

**Display only.** These keys are listed in `KNECTA_DISPLAY_ONLY_KEYS` (`agent/osi/knecta-extensions.ts`) and are left out of the inline shape (`withKnectaInline`, `inlineKnectaDocument`). So they are not part of:
- the model hash (`hashSemanticModel`): moving a dataset to another domain never makes an ontology "out of date";
- the element content: a domain change never marks a dataset element as edited by a person, and no element row changes;
- the ontology graph, grounding and every Data Agent prompt: a domain never reaches Neo4j or a model that answers a question.

`inlineKnectaDocument` and `withKnectaInline` take `keepDisplayOnly` for the one caller that stores a document again after a merge (a regeneration). `replaceElementFragment` and the regeneration merge copy a dataset's display-only values onto the new version (`copyKnectaDisplayOnly`), because the domain is not part of the version.

**Suggestion, in two steps** (`domains/suggest-domains.ts`, used by the node and by `POST /domains/suggest`):
1. **Schemas, in code** (`domains/schema-domains.ts`). When the datasets span more than one schema, each schema is a candidate domain, its name turned into words (`HumanResources` becomes "Human resources"). A default schema (`dbo`, `public`) is never a candidate while other schemas exist. One schema alone gives no candidate. A **technical table** is left unassigned: by name `log`, `logs`, `errorlog`, `databaselog`, `audit`, `audit_log`, `migrations`, `schema_migrations`, `__efmigrationshistory`, `sysdiagrams`, `buildversion`, `awbuildversion`, `flyway_schema_history`; and, in a default schema only, a name ending in `_log`, `_audit` or `_history`. Candidates have origin `schema` and the reason "It is in the <schema> schema."
2. **One structured-output call** in the phase `domains`. The prompt holds the dataset names, labels, schemas, the schema candidate of each, the first sentence of each description (at most 160 characters), the proven relationships as `from -> to` pairs, the user's generation instructions, and the limit. It holds no field name, sample value or other warehouse value. The model may keep a schema domain, rename it, split it, merge two or leave a dataset unassigned, and gives one reason per dataset.

**Sanitising** (`domains/suggest-domains-output.ts`, pure). A dataset name the model does not hold is dropped and counted (letter case is forgiven). A dataset named twice keeps its first domain. Names are trimmed, cut to 60 characters and merged without regard to letter case. A domain with no dataset is removed. Over `semanticModel.domains.max`, the smallest domains are dissolved and their datasets become unassigned. Every dataset ends in one domain or in none. A schema candidate kept with the same name and the same datasets keeps origin `schema`; every other suggestion has origin `ai`. All suggestions have status `suggested`.

**Fallback.** A call that throws, or an answer that does not match the schema, is tried once more (the validation error is fed back for a bad answer). A second failure uses the schema candidates of step 1 and is recorded: report `answer: schema_only` and `fallback` `llm_error` or `invalid_response`; with no schema candidate to use, `answer: failed` and no dataset gets a domain. The run outcome becomes `completed_with_warnings` on a fallback.

**Statuses and origins.**
- `origin`: `schema` (kept from the database schemas), `ai` (named, split or merged by the model), `user` (added by a person).
- `status`: `suggested` (a run proposed it), `accepted` (a person accepted it unchanged), `edited` (a person added or changed it).

**In a run.** `suggest_domains` runs after `prove_relationships`, so it sees only the relationships that were kept. `assemble_model` writes the result (when at least one domain was suggested). It adds no element row.

**Regeneration** (SMQ.16). The node places only the datasets in scope that have no domain yet, preferring the domains the model already has (the prompt lists their names and datasets, and a suggestion with the same name reuses that entry). It is skipped, with the reason recorded, when every dataset in scope has a domain (`nothing_to_assign`) or when the model has no domains at all (`model_has_no_domains`; `POST /domains/suggest` suggests for the whole model). The merge (`mergeDomains` in `regeneration/merge-regeneration.ts`) never changes a domain entry or an assignment the model already has, whatever its status. A replaced dataset keeps the domain it had. A dataset without one takes the suggested domain, in the existing entry of that name or in a new `suggested` one.

**Endpoints** (`domains/semantic-model-domains.controller.ts`; request and response examples in [`docs/API.md`](../API.md#domains-smq19)):

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/semantic-models/:id/domains` | `semantic_models:read` | Domains with `datasetCount`, `unassignedCount`, and every dataset with its domain and reason |
| PUT | `/api/semantic-models/:id/domains` | `semantic_models:write` | The whole wanted state in one validated write; `If-Match` model version required |
| POST | `/api/semantic-models/:id/domains/suggest` | `semantic_models:generate` | Suggests with the `domains` model and writes nothing; 10 per user per minute |

The suggestion call reads the model's saved generation context, first in its prompt.

Errors: 404 unknown model; 428 `PRECONDITION_REQUIRED` (no `If-Match` on `PUT`); 409 `MODEL_VERSION_STALE`, `MODEL_EMPTY` (no document, `PUT` and `suggest`), `LLM_NOT_CONFIGURED` (`suggest`); 422 `CONTEXT_EXCEEDS_MODEL_WINDOW` (`suggest`); 422 `DOMAINS_INVALID` with `problems` (`[{ pointer, message }]`) or `OSSIE_SCHEMA_INVALID`; 429 `RATE_LIMITED` with `details.retryAfterSeconds` (`suggest`); 400 for a bad body.

`PUT` replaces the whole state: a domain of the model that the body does not list is removed (its datasets become unassigned unless the body reassigns them, which is how two domains merge), and `previousName` renames a domain (its datasets follow). A dataset the body does not list keeps its domain. A new domain gets origin `user` and status `edited`, or, sent with `origin: "ai"` (a suggestion the user applies), origin `ai` and status `accepted`; no other origin is accepted from a client, and the origin of an existing domain cannot be changed (422 `DOMAINS_INVALID`). A changed domain becomes `edited`; `status: "accepted"` accepts an unchanged `suggested` domain. An assignment may carry a `reason` (trimmed, at most 200 characters, `MAX_DOMAIN_REASON`, longer is a 422 problem): when it sets a domain the reason is stored as `domain_reason`; without one, a moved dataset keeps no reason. A body that changes nothing writes nothing and keeps the version. A write bumps `modelVersion` and re-checks the document against the Ossie schema (a document that was valid must stay valid), but it changes no element row and no ontology hash.

**Audit and logs.** `semantic_model.domains_changed` (counts: domains, added, renamed, removed, accepted, edited, datasetsMoved, and the new model version) and `semantic_model.domains_suggested` (the report counts, calls and tokens). Never a domain name, description, reason or prompt; logs hold ids, counts and reason codes too.

**Settings.** `semanticModel.domains.enabled` (true) and `semanticModel.domains.max` (12, 2-30), and the phase `domains` under `agentConfigs.semanticModel` (`docs/specs/SETTINGS.md`).

**Tests.** `apps/api/src/semantic-models/domains/` (`*.spec.ts`), the graph and tracer specs under `agent/__tests__/`, and `regeneration/` merge specs.

### Import, export and validate (SMQ.15)

Issue [#323](https://github.com/marinoscar/knecta/issues/323), epic #308. The semantic model is an Ossie 0.1.1 document that can be brought in safely (a 0.3.0.dev0 one too, [read as 0.1.1](#ossie-03-import)), taken out as YAML or JSON, and checked on demand. Request and response shapes: [`docs/API.md`](../API.md#post-semantic-modelsidimport).

```
POST /api/semantic-models/:id/import      (semantic_models:write; If-Match to apply)
POST /api/semantic-models/:id/validate    (semantic_models:write)
GET  /api/semantic-models/:id/export      (semantic_models:read; audited semantic_model.exported)
```

**Code.** `apps/api/src/semantic-models/interchange/`: `import-document.ts` is pure (parse, locate problems, map sources, merge, diff), `import-impact.ts` reads what the file takes from ontologies, and `semantic-model-interchange.service.ts` reads and writes. Export stays in `SemanticModelsService.exportDocument`; `GET /:id/yaml` delegates to it.

**Import pipeline.**
1. **Parse.** Text is read as YAML with the core schema (a date-like value stays a string) or, with `format: json`, as strict JSON; an object is taken as is. A parse error gives a line and column, never a snippet. A document that expands past 200,000 values (YAML aliases) is refused. A root `version` other than `0.1.1` or `0.3.0.dev0` is refused with `OSSIE_VERSION_UNSUPPORTED`; a 0.3 document is first [read as 0.1.1](#ossie-03-import).
2. **Check.** The same steps as a PATCH: the structural validator on a copy (auto-fixes recorded in `fixedIssues`), normalization, then the pinned Ossie 0.1.1 schema. Structural messages are turned into JSON Pointers (`Dataset[i].fields[j]` → `/semantic_model/0/datasets/i/fields/j`); every problem carries the element it falls in, so a screen can jump to it.
   **Map sources** (both modes, before the merge). Each dataset of the imported document goes to a source of the model: by its `source_key`, else by the database its `source` names, both looked up in the request's `sourceMap` (`{ "<database or source_key>": "<source key of the model>" }`, letter case ignored) first. With one source, a database that the stored document already names is that source's, and a dataset with no database and no key goes to it. A dataset that no source covers, or more than one, is 422 `IMPORT_SOURCE_UNMAPPED` with `details.unmapped: [{ dataset, source }]`, on a dry run too (other problems are reported first). `source_key` is rewritten to the model's key: on every dataset of a model with several sources, and with one source only where the document states a key. The text of `source` does not change. A dry run returns `sourceMapping: [{ dataset, sourceKey }]` (#639).
3. **Merge** (mode `merge`). The imported document must pass the schema on its own; it is merged into the stored (normalized) document by name and the result must pass both checks. Merge never removes an element: model-level and dataset properties given replace the stored ones and those left out stay (this includes `ai_context`: one the document leaves out keeps the stored synonyms and instructions, an empty one given in the document clears them, and a new dataset gets the default); fields, dataset metrics, relationships and model metrics are replaced whole by name; new names are appended in import order.
4. **Diff.** Per kind (`dataset`, `field`, `relationship`, `metric`) the added, changed and removed element keys, with the same keys and content comparison as the element rows (SMQ.5; Knecta values compared in one shape, key order ignored), plus `modelChanged` (model-level properties) and `documentChanged`.
5. **Source check.** Each dataset `source` is looked up on the connection of its own source through the discovery service (catalog listing, read-only, one call per database and schema, at most 20 for each source, sources in parallel). The result is `sources`, in a dry run too. Missing: warning `SOURCE_NOT_FOUND`. A lookup that cannot run: `inconclusive`, never passed.
6. **Apply** (not on a dry run; `If-Match` required). In one transaction the version is compared and set (409 when another write came first), the document, stats and Ossie columns are stored, and `syncElements` reconciles the rows (origin `imported` for new rows; renames keep their row). Rows of added and changed elements are then reset to `origin: imported`, `needs_review`, `not_checked`, with evidence and decision cleared. A no-op import writes nothing and keeps the version.

**In the background (OSL.14, #1536).** `POST :id/document/check` and `document/import`, and their forms for a new model, run the same pipeline as jobs, with a larger limit (1,500,000 values), for files up to 10 MB: [`EXCEL-WORKBOOKS.md`](EXCEL-WORKBOOKS.md#yaml-and-json-documents-of-a-semantic-model-osl14-1536). The two routes above keep their request budget.

#### Impact on the ontologies (OSL.9)

Issue [#1512](https://github.com/marinoscar/knecta/issues/1512). Every import answer, dry run or applied, has `impact`: what the file takes from the ontologies on the model ([shape](../API.md#post-semantic-modelsidimport)). It is read in code (`interchange/import-impact.ts`) before anything is written, so a dry run and the apply of the same file say the same. A workbook's report has the [same field](EXCEL-WORKBOOKS.md#the-report-of-a-check).

- **Concepts** are those whose mapping names a dataset or field that the model has now and would not have after the import, by the rules a restore uses (`readUsersOfChange`, `ontologies/field-dependents.ts`; names compared without case; a removed query dataset counts like a table). Each is listed once, with the first of `table_removed`, `table_renamed`, `field_removed`, `field_renamed` that holds for it, sorted by ontology and display name, at most 200. `table` is the dataset's name now.
- **A rename is known only from a workbook**, by the hidden ID of its row: then `renamedTo` is the new name of the dataset or field. In YAML and JSON a new name is a removal; nothing is guessed from similar names.
- **`verifiedQueries`** counts the active verified queries that use a dataset or field that goes (changed types or expressions are not counted). **`ontologiesToRebuild`** are the ontologies whose graph would no longer match the model (`ontologiesOutOfDate`), also one that was out of date already.
- **Access:** names are of ontologies the person reaches (`visibleUsers`); the rest is counted in `hidden`.
- **Empty** (no concepts, zeros) when the import changes nothing or cannot be applied. `merge` removes nothing, so it takes no data from a concept.
- **Nothing is changed in an ontology**: no mapping is rewritten. After a rebuild a person links the concept to its data again.
- Names are in the answer only, never in a log line or the audit.

**Validate.** Without a body the stored model is checked and its Ossie columns (`spec_*`) are updated; with a document, that document is checked and nothing is stored. The answer separates `ossie` (the schema of the document's version) and `knecta` (structural and reference checks and the sources), and lists in `lossy` what an import of a 0.3 document would leave out.

![Import window showing the check of a 0.3 file, the items that will be left out and the changes](../ux/screenshots/web-semantic-model-import-ossie-03-desktop-dark.png)

*The check of an Ossie 0.3.0.dev0 file.*

**Audit and logs.** `semantic_model.imported` (applied imports only) and `semantic_model.exported` (downloads) hold ids, mode, format, spec (an import: `specVersion` and the count `lossyMappings`), counts per kind, warning counts and the source check outcome. Never a document, a description, an expression or a source name: logs carry ids and counts too.

**Web** (`apps/web/src/components/semantic-models/interchange/`, service `apps/web/src/services/semanticModelInterchange.ts`):
- **Import** (#1536): **Import**, then **Excel workbook** or **YAML or JSON**, both in the window of the workbook (`components/excel/`, `modelFileSubject`; full screen below `sm`). One `.yaml`, `.yml` or `.json` file of at most 10 MB, **Merge** (the default, removes nothing) or **Replace**, **Check the file**. The check and the import are [background jobs](EXCEL-WORKBOOKS.md#yaml-and-json-documents-of-a-semantic-model-osl14-1536): the step card, **Stop** and **Close**, the reminder on the page (**See progress**, **See the result**), work in progress and `?document=<jobId>` behave as for a workbook. The result shows the counts and changes, the concepts that lose their data (**Import and affect N concepts**), for a 0.3 document what is left out (`Ossie03Notice`; the Validate dialog shows the same), the source check, the automatic fixes and the problems. A file that was checked before the model changed cannot be imported: check it again. The web no longer pastes text and no longer calls `POST :id/import`, which stays for scripts.
  - **Which connection is each source?** (#647, `ImportSourceStep`, `importSources.ts`). A check that finds databases or source keys the model does not have (`report.unmapped`) lists each with its datasets and a connection to choose among the model's sources, then **Check again**. The browser uploads the file again with `sourceMap`; after a reload it asks for the file first. A dataset that states neither a source key nor a database cannot be placed here: its `source` must be written as `database.schema.table` in the file. With several sources the result also shows **Datasets per connection** and groups the datasets not found or not looked up by connection (**Connection not known** when it cannot be told).
- **Problems** (`ProblemList`) show the check that found each one (Ossie schema, Knecta, parse), the pointer and, where the element is on the model page, a link to its tab: `/semantic-models/:id/<datasets|relationships|metrics>?element=<key>`; in the import window an element the import would add has no link, and a line number is shown when the report has one.
- **YAML tab**: text that says it is 0.3 cannot be saved there; Validate checks it and Import brings it in.
- **Validate against Ossie** (`OssieValidationDialog`) calls `POST /validate` without a body, shows the two results (Ossie schema with its version; Knecta problems, warnings, auto-fixes and the source check), and the page reloads so the header chips show the stored result.
- **Export** is a header menu: YAML or JSON, Ossie 0.1.1 or Ossie 0.3 (marked development). It downloads `GET /export?format=&spec=` and reads its headers: a development version, `X-Ossie-Lossy-Mappings` above 0 or `X-Ossie-Schema-Valid: false` turn the confirmation into a warning that says so.
- Tests: `components/excel/__tests__/modelFile.test.tsx`, `interchange/__tests__/` (words), `src/__tests__/pages/SemanticModelDetailPage.test.tsx`, `src/__tests__/components/semantic-models/YamlEditor.test.tsx`. Screenshots: `semantic-model-import`, `-pick`, `-checking`, `-impact`, `-problems`, `semantic-model-imported`, `semantic-model-import-connections`, `semantic-model-import-connections-checked`, `semantic-model-import-ossie-03` and `semantic-model-validate` in `scripts/ux-screens/web.mjs`.

**Tests.** `src/semantic-models/interchange/import-document.spec.ts` (parse, pointers, merge, diff, sources), the `ossie-03` import specs, `test/semantic-model-import.integration.spec.ts` (RBAC, status codes, audit) and `test/semantic-model-import.pg.integration.spec.ts` (opt-in with `IMPORT_IT_DATABASE`: export then import is a no-op, a dry run changes nothing, merge never removes, element rows, validate).

---

### A new model from a file (#958)

`POST /api/semantic-models/import` makes a model from an Ossie 0.1.1 or 0.3.0.dev0 document without a generation run. It needs `semantic_models:write` and `connections:read`. Body, response, codes and the order of the checks: [`docs/API.md`](../API.md#post-semantic-modelsimport).

**Code.** `interchange/model-from-file.service.ts` (the flow), `file-sources.ts` (pure: which connection each source is), `import-checks.ts` (shared with the import). The document checks are those of an import that replaces a model. Only a person reaches the service: no MCP tool and no Data Agent code (`apps/api/test/architecture/semantic-model-authoring.spec.ts`). Nothing runs on a warehouse, only listings. No AI model is called.

**Sources by name.** A document names its sources by `source_key` or by the database in a dataset's `source`. The person says which connection and database each name is (`sourceMap`); nothing is guessed. A dataset that names nothing goes to `defaultSource`, else to the only source. `database: null` keeps the databases the document names, and the source is stored with no database. A name whose datasets name several databases cannot be given one database (422 `SOURCE_SEVERAL_DATABASES`); nothing is merged silently.

**Sources of the model.** Equal connection and database targets are one source. Its key is the first `source_key` the document states for it, when that is a valid key and free. Else it is made from the connection name. So a file exported from Knecta keeps its keys.

**What changes in the document.** The export of the new model can differ from the file:

- **Database.** A table dataset whose `source` names another database than the chosen one is rewritten to the chosen one. A `source` without a database gets none.
- **Quotes.** A name with a space that stood without quotes gets them.
- **`source_key`.** A key that is not a valid slug is replaced. Datasets get the key of their source when the model has several sources; with one source, only those that stated a key. A query dataset's `source_keys` are the model's keys.
- **Key order** can differ, and the fixes and normalization of any import apply (`fixedIssues`, `normalization`).

A dataset query is never rewritten. A query that names another database than the chosen one fails the table lookup by name (`QUERY_TABLE_NOT_FOUND`).

**The model.** Status `ready`, the description of the document, element rows `imported`, `needs_review`, `not_checked`. All or nothing, in one transaction. The audit event `semantic_model.created_from_file` holds ids, codes and counts only; a dry run is not audited.

**Web.** **From a file** is on the Semantic Models page, in the header and in the empty list. It needs `semantic_models:write` and `connections:read`. **From a file** takes an **Excel workbook** or **YAML or JSON** in one window (`NewModelExcelDialog`, `newModelFileSubject`; full screen below `sm`), checked and imported in the background (#1536; `POST document/check` and `document/import`):

1. Choose a file or drop one. The name is filled in from the document, else from the file name; a name the person types is kept. **Check the file**.
2. When a source has no connection, **Which connection is each source?** asks, per name, for a connection and a database. Datasets that name no source are one more question. Only connections whose tables Knecta can list are offered. Then **Check again**, with no second upload.
3. The result shows the counts and changes, datasets per connection, the databases that change, the source check, what a 0.3 document loses, automatic fixes and problems.
4. The import button creates the model. The window can be closed: the job goes on, the list page and work in progress (`?document=<jobId>`) show it, and the model opens when it is made. A taken name is reported at the name field.

What the window preselects (`newModelSources.ts`), always changeable:

- **Connection.** The only one whose name, as a slug, is the source name. Else the only one saved on the database of the source. The first choice is also set for every other source without one.
- **Database.** The one the document names when the connection has it, else the saved one, else the only one. A source over several databases keeps them.
- **A source with no database of its own** (only queries name it, or its datasets name none) follows the other source on the same connection: the same database, or the databases of the document. When those sources use several databases, the person chooses.

A source over several databases cannot be given one (`severalDatabases` of the report): it keeps them, and the person checks again.

![The check of a new semantic model from a file](../ux/screenshots/web-semantic-model-from-file-checked-desktop-dark.png)

*A checked file before the model is created.*

**Tests.** `apps/api/test/semantic-model-from-file.integration.spec.ts`, `apps/api/test/semantic-model-sources-from-file.pg.integration.spec.ts`, `apps/api/test/architecture/semantic-model-authoring.spec.ts` and the specs under `interchange/`; `apps/web/src/components/excel/__tests__/modelFile.test.tsx`. Screenshots: `semantic-model-from-file-sources`, `-checked`, `-problems` and `semantic-models-empty` in `scripts/ux-screens/web.mjs`.

---

### Agent Runs

#### 7. Create Agent Run

```http
POST /api/semantic-models/runs
```

**Permissions:** `semantic_models:generate` and `connections:read`, and `use` on every connection of the selection (404)

**Request Body:** `{ "draftId": "uuid" }` alone starts from a [draft](#drafts-of-the-wizard), or:
```json
{
  "name": "Sales Analytics Model",
  "description": "Orders and customers",
  "selection": [
    { "connectionId": "uuid", "database": "sales_db", "schema": "public", "table": "orders" }
  ],
  "instructions": "Amounts are in euros"
}
```

**Validation Rules:**
- `name`: Required without `draftId`, at most 255 characters. No semantic model may already have it, compared trimmed and without case (409 `SEMANTIC_MODEL_NAME_TAKEN`). Checked at run creation only, with no database constraint: renames and existing duplicates are not affected, and two runs started at the same time can still end with one name. The benchmark's generated variant is exempt, since it is built next to the one of the same name it replaces
- `selection`: The tables, see [Sources of a model](#sources-of-a-model-638)
- `description`: Optional, at most 1,000 characters. It becomes the model's description; without one the generated description is stored
- The generation context: optional, at most one of `contextParts` (`[{ kind: text|file|sql, title, text }]`), `context` and `instructions` (the older name). No length limit (see [Generation context](#generation-context-sms1))
- `dataImportId`: Optional. The import must be `ready` and its connection must be one of the selected ones (400)

The older body (`connectionId`, `databaseName`, `selectedSchemas`, `selectedTables` as `schema.table`, all four required) is deprecated, still accepted and converted to a `selection`. Each table name splits at its first dot. A body with `selection` and any of the four is 400.

**Response (201):** the run, already started, with `selection`, `description` (null when none was given), `status: "executing"`, `progress` ([progress view](#progress-of-a-run)) and the deprecated `connectionId` and `databaseName` of its first source.

**Errors:** 400 invalid body or `DRAFT_INCOMPLETE`; 403 missing permission; 404 connection, data import or draft (`DRAFT_NOT_FOUND`) not found; 409 `SEMANTIC_MODEL_NAME_TAKEN`, `CONTEXT_FILE_READING`, `DRAFT_CHANGED`, `LLM_NOT_CONFIGURED` or `RUN_IN_PROGRESS` (`details.runId`, see [One live run per new model](#background-runs-821)); no run is created; 413 `PAYLOAD_TOO_LARGE` over 20 MB; 422 `SELECTION_TOO_LARGE` or `SOURCE_NOT_DISCOVERABLE`.

**Side Effects:**
- Creates a `SemanticModelRun` record and starts it as a [background job](#background-runs-821). No stream request is needed
- The model the run creates stores the run's context (`contextParts`, `context` or `instructions`) as its generation context (see [Generation context](#generation-context-sms1))

---

#### 8. Get Run Status

```http
GET /api/semantic-models/runs/:runId
```

**Permission:** `semantic_models:read`

**Response (200):**
```json
{
  "data": {
    "id": "uuid",
    "status": "executing",
    "plan": null,
    "progress": {
      "kind": "generate",
      "status": "running",
      "percent": 41,
      "stepIndex": 2,
      "stepCount": 7,
      "steps": [{ "key": "profile_tables", "state": "done", "done": 4, "total": 4, "errorCode": null }]
    },
    "startedAt": "2026-01-15T10:00:00Z"
  }
}
```

`progress` is shortened here; see [Progress of a run](#progress-of-a-run).

Every run response carries `selection` (derived for runs that stored none) and `description`.

**Sources and context size (#646).** This route and both run lists add two fields:

```json
"sources": [
  { "key": null, "connectionId": "uuid", "connectionName": "Sales", "dbType": "postgresql", "databaseName": "shop" }
],
"contextSummary": { "parts": 2, "files": 1, "characters": 18240 }
```

- `sources` (`sources/run-source-views.ts`): one per connection and database, in the order of the run's tables. `key` is that of the source of the run's model, `null` without a model or a matching source. `connectionName` and `dbType` are `null` for a deleted connection, and for one that the model of the run does not have and the caller may not use ([rules](ACCESS-CONTROL.md#runs)). Names only, like the `sources` of a model.
- `contextSummary` (`context/run-context-summary.ts`): counts, never the text. Zeros without a context. The counts are recorded in the run's `plan` at the start, so they stay when the parts move to the model. `parts` and `files` are `null` for a run that recorded one text only (a regeneration, or a run from before #642). The lists count the parts in the database and do not read them.
- A list reads the connections of all its runs with one query, and the sources of their models with one more.

This route also returns the context, as one text in `instructions` and as `contextParts` (`[{ id, kind: text|file|sql, title, text, fileName, mime, bytes, pages, pagesWithoutText, chars, readStatus, readCode }]`; `id` is null on an older run; a file that could not be read is listed with its `readCode`). A run that saved its model answers the model's parts while the model's context is still what the run read, else `null`; `null` also when the run stored none. The run lists and the creation answer leave `contextParts` out.

Once the run has ended it also carries `report` (the run report, `null` on runs recorded before SMQ.2). The same field is returned by the run list of a model (`GET /semantic-models/:id/runs`).

The run also carries its token usage once it has ended (completed or failed): `promptTokens`, `completionTokens`, `totalTokens`, `llmCalls`, `llmProvider` and `llmModel` (all null while it runs, and on runs recorded before BM.19).

**Response (404):** Run not found

---

#### 9. Cancel Run

```http
POST /api/semantic-models/runs/:runId/cancel
```

**Permission:** `semantic_models:generate`

**Response (202):** the run as `GET /runs/:runId` answers it, with `status: "cancelled"`.

**Response (404):** Run not found

**Response (409 `RUN_ENDED`):** The run has already ended (completed, failed or cancelled); it stays as it is

**What cancel does (SMQ.14).** The row becomes `cancelled` at once, by an update conditional on the run being live, so a run that has just completed is not overwritten. The API process that runs it aborts the graph (in-flight model calls stop too); a process that does not learns it from its next write or sign of life (20 s). The end nodes check again: `persist_model` reads the status inside its transaction and saves no model when the run is cancelled (`RunCancelledError` rolls it back), and `fail_run` does not overwrite it. Token usage is still recorded. A cancelled run has no report.

#### Other run and check routes

| Route | Permission | Does |
|---|---|---|
| `GET /api/semantic-models/runs?page=&pageSize=&status=` | `semantic_models:read` | Every run, newest first: `{ items, total, page, pageSize, totalPages }`, each with its `semanticModel` (`id`, `name`). `runs` holds the same list as `items` and is deprecated |
| `DELETE /api/semantic-models/runs/:runId` | `semantic_models:delete` | Delete a failed or cancelled run (204; 400 otherwise) |
| `POST /api/semantic-models/validate` | `semantic_models:write` | Check a `{ model }` document that is sent in the body; nothing is saved |

---

### Discovery Endpoints

Discovery endpoints are nested under `/api/connections` to reflect their relationship with database connections.

#### 10. List Databases

```http
GET /api/connections/:id/databases
```

**Permission:** `connections:read`

**Response (200):**
```json
{
  "data": {
    "databases": [
      { "name": "sales_db" },
      { "name": "inventory_db" },
      { "name": "analytics_db" }
    ]
  }
}
```

**Response (404):** Connection not found or not accessible

---

#### 11. List Schemas

```http
GET /api/connections/:id/databases/:db/schemas
```

**Parameters:**
- `id` (UUID, path) - Connection ID
- `db` (string, path) - Database name

**Permission:** `connections:read`

**Response (200):**
```json
{
  "data": {
    "schemas": [
      { "name": "public" },
      { "name": "sales" },
      { "name": "analytics" }
    ]
  }
}
```

---

#### 12. List Tables

```http
GET /api/connections/:id/databases/:db/schemas/:schema/tables
```

**Parameters:**
- `id` (UUID, path) - Connection ID
- `db` (string, path) - Database name
- `schema` (string, path) - Schema name

**Permission:** `connections:read`

**Response (200):**
```json
{
  "data": {
    "tables": [
      {
        "name": "customers",
        "type": "table",
        "rowCount": 15234
      },
      {
        "name": "orders",
        "type": "table",
        "rowCount": 45678
      },
      {
        "name": "customer_summary",
        "type": "view",
        "rowCount": null
      }
    ]
  }
}
```

---

#### 13. List Columns

```http
GET /api/connections/:id/databases/:db/schemas/:schema/tables/:table/columns
```

**Parameters:**
- `id` (UUID, path) - Connection ID
- `db` (string, path) - Database name
- `schema` (string, path) - Schema name
- `table` (string, path) - Table name

**Permission:** `connections:read`

**Response (200):**
```json
{
  "data": {
    "columns": [
      {
        "name": "customer_id",
        "type": "integer",
        "nullable": false,
        "primaryKey": true,
        "defaultValue": null
      },
      {
        "name": "email",
        "type": "varchar(255)",
        "nullable": false,
        "primaryKey": false,
        "defaultValue": null
      },
      {
        "name": "created_at",
        "type": "timestamp",
        "nullable": false,
        "primaryKey": false,
        "defaultValue": "now()"
      }
    ]
  }
}
```

---

### LLM Provider Endpoint

#### 14. List Enabled LLM Providers

```http
GET /api/llm/providers
```

**Permission:** `llm_providers:read`

**Response (200):** the providers that are enabled, as configured in Administration > LLM providers. `type` is `openai`, `anthropic`, `azure_openai`, `snowflake_cortex` or `databricks`.

```json
{
  "data": {
    "providers": [
      {
        "id": "uuid",
        "type": "anthropic",
        "name": "Anthropic",
        "enabled": true,
        "isDefault": true,
        "model": "claude-sonnet-5-6"
      }
    ]
  }
}
```

---

### Agent SSE Streaming

#### 15. Agent SSE Streaming Endpoint

```http
POST /api/semantic-models/runs/:runId/stream
```

**Permission:** `semantic_models:generate`

**Parameters:**
- `runId` (UUID, path) - Run ID from POST /api/semantic-models/runs

**It starts nothing.** The run works whether or not anyone follows it; any number of clients may attach and leave.

**Mechanism:**
- Sends `run_start`, then `run_progress` with the progress view as it is now, and again whenever it changes (the row is read every 2 seconds)
- The events of the nodes (the rest of the table below) are sent only by the API process that runs the run, from the moment of attaching; nothing is replayed
- Ends with one of `run_complete`, `run_error` or `run_cancelled`, built from the stored run. A run that has already ended gets `run_start`, `run_progress` and its final event, and the stream closes
- SSE over a hijacked Fastify reply (`common/sse/sse-stream.ts`), with a keep-alive every 30 seconds from the first byte

**Response:** Server-Sent Events (SSE) stream

**Content-Type:** `text/event-stream`

**SSE Event Types:**

| Event | Payload | Description |
|-------|---------|-------------|
| `run_start` | `{}` | The stream is open |
| `run_progress` | `{ status, progress }` | The run's status and [progress view](#progress-of-a-run): on attaching and on every change |
| `step_start` | `{ step, label }` | Node execution started |
| `step_end` | `{ step }` | Node execution completed |
| `progress` | `{ currentTable, totalTables, tableName, sourceKey?, phase, percentComplete }` | Per-table progress update (`sourceKey` on this and the next three: several sources only) |
| `table_profiled` | `{ tableName, sourceKey?, profiledTables, totalTables, percentComplete }` | A table was profiled, or failed to be: `profiledTables` of `totalTables` have ended (#755) |
| `table_complete` | `{ tableName, sourceKey?, tableIndex, totalTables, datasetName }` | Table processing completed |
| `table_error` | `{ tableName, sourceKey?, error }` | Table processing failed |
| `text` | `{ content }` | Step description or LLM-generated text |
| `relationship_checked` | `{ relationship }` | Several sources only: a relationship was checked ([Relationships between connections](#relationships-between-connections-645)) |
| `token_update` | `{ tokensUsed: { prompt, completion, total } }` | Cumulative token usage, after each model call |
| `run_complete` | `{ semanticModelId, tokensUsed, failedTables, report, duration }` | The run completed (with or without warnings); `failedTables` lists table names, `report` is the run report |
| `run_error` | `{ message, report, code, details? }` | The run failed; `code` is `progress.errorCode` (see [codes](#progress-of-a-run)) and `details` goes with `context_exceeds_model_window` (see [Context size and the model window](#context-size-and-the-model-window)) |
| `run_cancelled` | `{ message }` | The run was cancelled (SMQ.14); no model was saved |

**Error Responses:**
- **401 / 403** - Not signed in, or without `semantic_models:generate`
- **404 Not Found** - Run not found

**Note:** No `tool_start` or `tool_result` events — discovery is programmatic via DiscoveryService methods, not LLM-driven tool calls.

---

### Background runs (#821)

`POST /api/semantic-models/runs` and `POST /api/semantic-models/:id/runs` create the run **and start it**. It works in the API process that took the request, on the shared job module (`common/jobs/`), and needs no reader. `SemanticRunJobs` (`runs/semantic-run-jobs.service.ts`) starts it; one writer, the job recorder, writes its progress; nodes report counts and events to it. A run is `executing` from the start; `pending` and `planning` are only on runs of earlier versions.

**Access (#1379).** A run is read with `use` on its model; a run without a model yet by its starter and administrators. A regeneration needs `use` on every connection the model reads, checked at the start: a running one finishes. A run that failed unexpectedly shows one fixed sentence, never the text of the failure.

**One live run.** A regeneration is refused while the model has a live run. A new model is refused while the same person has a live run with the same name, compared trimmed and without case. Both are 409 `RUN_IN_PROGRESS` with `details.runId`, checked under an advisory lock, so a request whose answer was lost can be sent again and the client follows the run it names. The benchmark's generated semantics are exempt from the name rule.

**An AI provider (#1370).** Both routes answer 409 `LLM_NOT_CONFIGURED` when there is no provider, or a setting of the default one is missing. This comes before anything is stored: no run, no audit row, no saved context, and a draft stays. Only settings are read. A key the provider refuses is found by the first model call.

#### Progress of a run

`progress` of a run is the progress view every background job has (`kind` `generate` or `regenerate`, `status`, `percent`, `stepIndex`, `stepCount`, `steps[]`, `startedAt`, `finishedAt`, `updatedAt`, `startedBy`, `errorCode`, `canCancel`, `canRetry`), plus `errorDetails`, `failedTables`, `tokensUsed` and, with several connections, `relationships` (checked so far). `status` is `queued`, `running`, `completed`, `partial` (the model was saved, but a step failed; the run's own `status` is `completed`), `failed` or `cancelled`. `percent` is weighted, never goes down, and is 100 only when the run completed. `canRetry` is false.

| Step `key` | `done` of `total` | Weight |
|---|---|---|
| `read_context` | sources of the context read, of all ([#1339](#what-a-model-call-gets)); `skipped` `nothing_to_do` without a context | 2 |
| `profile_tables` | tables profiled, failed ones included | 15 |
| `collect_evidence` | statements of views, SQL files and query history read ([#1347](SEMANTIC-CONTEXT-AND-EVIDENCE.md#55-the-run)) | 5 |
| `describe_datasets` | tables described | 38 |
| `prove_relationships` | relationships checked of candidates | 12 |
| `cross_source_relationships` | pairs proven of candidates; absent with one connection | 10 |
| `suggest_domains` | none | 3 |
| `check_metrics` | metrics checked of proposed | 7 |
| `verify_and_save` | none | 8 |

A step's `state` is `waiting`, `running`, `done`, `failed` or `skipped`. Its `errorCode` says why:

| Code | Meaning |
|---|---|
| `switched_off` | Skipped: a setting switches the step off |
| `nothing_to_do` | Skipped: nothing for it in these tables |
| `not_requested` | Skipped: a regeneration without metrics |
| `no_tables_read` | No table could be read from the data source |
| `no_tables_described` | Tables were read, and no answer of the AI model could be used |
| `llm_error` | The model call failed: the provider could not be reached, or answered with an error |
| `llm_key_refused` | The provider refused the key (HTTP 401 or 403) |
| `llm_not_configured` | There was no provider any more when the run began to work |
| `model_invalid` | The generated model failed validation and was not saved |
| `merge_failed` | The regenerated part no longer fits the model, which is unchanged |
| `model_not_found` | The model being regenerated is gone |
| `context_exceeds_model_window` | The generation context does not fit; the numbers are in `errorDetails` |
| `TOKEN_BUDGET_EXCEEDED` | The person who started the run reached their daily token cap before its next model call ([AI-USAGE.md](AI-USAGE.md#daily-caps)) |
| `interrupted`, `abandoned` | Ended by the API, see below |
| `internal` | Anything else. `errorMessage` and `report.validation.fatal` then hold a fixed sentence, never the text of the error |

**No table read or described (#1370).** When no table of the run could be read, or the AI model described none, the run ends there, `failed`: with `no_tables_read`, or with `llm_key_refused` if a call was refused, else `llm_error` if a call failed, else `no_tables_described` (`describeFailure`, `agent/describe/describe-failure.ts`). So does a regeneration: its model and model version are unchanged. `errorMessage` is a fixed sentence for each, never the text of the provider, which can quote the key.

The fields `currentStep`, `currentStepLabel`, `profiledTables`, `completedTables`, `totalTables` and `percentComplete` are deprecated, derived from the steps and kept for one release.

#### Interrupted and abandoned runs (#819)

While a run works, its process renews `heartbeat_at` every 20 s. Every API process sweeps at start-up and every 30 s:

- A `planning` or `executing` run without a heartbeat for 2 minutes ends `failed` with `report.outcome: "interrupted"`. A run with no heartbeat at all (started by an earlier version) ends the same way after 60 minutes without an update.
- A `pending` run, left by an earlier version that waited for a stream to start it, ends `failed` with `report.outcome: "abandoned"` 10 minutes after creation.

On SIGTERM or SIGINT a process ends its own runs as `interrupted` at once, so a run does not survive a restart. A maintenance command, which has no server, sweeps nothing. The code is also `progress.errorCode`. A stream open on an ended run sends `run_error`; no model is saved or changed, and the model can be regenerated again. The work is not resumed: start a new run (scope `failed_tables` continues the tables of a completed one). Each ended run is audited as `semantic_model.run_interrupted` with no actor (`runId`, `semanticModelId`, `code`).

### Run report (SMQ.2)

Every ended run stores a report in `semantic_model_runs.report` (version 1; `apps/api/src/semantic-models/agent/report/run-report.ts`; design in `docs/research/semantic-model-quality.md` §5.4). A run that failed before the graph wrote one gets a minimal `failed` report. The report holds counts, names, reason codes and short messages, never a prompt, SQL or warehouse value.

```json
{
  "version": 1,
  "outcome": "completed | completed_with_warnings | failed | interrupted | abandoned",
  "datasets": { "selected": 12, "generated": 11, "failed": [{ "table": "public.orders", "reasonCode": "llm_error", "message": "..." }] },
  "relationships": { "kept": 14, "rejected": 1, "proofEnabled": true, "candidates": 31, "declared": 9, "picked": 8, "modelProposed": 1, "unknownIds": 0, "droppedNames": 0, "notPicked": 22, "retried": false, "selectionFailed": false, "checks": { "passed": 12, "inconclusive": 2, "failed": 1, "notChecked": 0 }, "reasons": { "no_better_than_chance": 1, "timeout": 2 }, "junctionDatasets": 1 },
  "metrics": { "kept": 5, "rejected": 2, "proposed": 7, "answer": "proposed", "checks": { "passed": 4, "inconclusive": 1, "failed": 2, "notChecked": 0 }, "ran": 6, "dropped": 0, "truncated": 0, "inconclusive": 0, "dryRunEnabled": true, "repairAttempted": 2, "repaired": 1, "rejectedByReason": { "plain_aggregate": 1, "no_join_path": 1 }, "defaultAggregations": ["order_items.quantity"], "items": [{ "name": "net_revenue", "status": "kept", "checkStatus": "passed" }] },
  "validation": { "fatal": [], "warnings": [], "autoFixes": [] },
  "review": { "ran": true, "skippedReason": null, "findings": [{ "elementKey": "orders.status", "elementKind": "field", "source": "reviewer", "kind": "wrong_description", "message": "...", "status": "open", "hasSuggestedFix": true }], "passes": [{ "pass": 1, "reviewer": "ran", "calls": 1, "groups": 1, "groupsSkipped": 0, "failedCalls": 0, "consistencyFindings": 2, "reviewerFindings": 1, "droppedFindings": 0, "invalidFindings": 0, "inconclusiveChecks": 0 }] },
  "repairs": { "attempted": true, "ran": true, "applied": 2, "notApplied": 1, "dropped": 0, "items": [{ "elementKey": "orders.status", "elementKind": "field", "status": "applied", "fields": ["description"] }] },
  "profile": { "sampleRows": 1000, "tables": [{ "table": "public.orders", "status": "profiled", "rowCountEstimate": 5200, "sampledRows": 1000, "columns": 14, "inconclusiveColumns": 0, "hasComment": true, "commentedColumns": 3, "uniqueColumns": ["id"], "allEmptyColumns": [], "dateFormatColumns": [], "uniqueKeys": [{ "columns": ["order_no"], "basis": "declared" }, { "columns": ["invoice_id"], "basis": "full" }], "uniqueKeysLeftOut": [{ "column": "parent_id", "reason": "not_unique" }] }] },
  "domains": { "answer": "suggested", "suggested": 5, "fromSchema": 3, "fromAi": 2, "unassignedDatasets": 1, "droppedNames": 0 },
  "describe": { "calls": 14, "batches": 14, "retries": 1, "droppedNames": 0, "needsReview": [{ "elementKey": "orders.legacy_flag", "reasonCode": "all_empty" }], "fieldsWithoutSynonyms": 12, "fieldsWithInstructions": 3 },
  "numberFormats": { "fields": 9, "metrics": 3, "dropped": 1 },
  "evidence": { "statementsRead": 9, "statementsParsed": 8, "claims": { "table_use": 6, "join": 3, "filter": 2 }, "sources": [{ "sourceKind": "view", "sourceKey": "shop", "partId": null, "status": "partial", "code": "permission_denied", "read": 4, "parsed": 4, "failed": {}, "claims": { "join": 2 }, "claimsLeftOut": 0, "unreadable": 1, "leftOut": 0, "databasesFailed": 0, "durationMs": 120 }] },
  "phases": [{ "name": "profile_tables", "status": "done|partial|skipped|failed", "llmCalls": 12, "promptTokens": 0, "completionTokens": 0, "warehouseQueries": 0, "ms": 0 }]
}
```

- **outcome**: `failed` when validation found a fatal issue or no model was produced (the run is `failed`, no `ready` model is saved); `completed_with_warnings` when the model was saved but a table failed, a check warned or the review did not run; otherwise `completed`. `interrupted` and `abandoned` are written by the [sweep](#interrupted-and-abandoned-runs-819) on a `failed` run.
- **failed table reason codes**: `discovery_failed` (a warehouse query failed), `llm_error` (provider error or timeout, after one retry), `llm_key_refused` (the provider refused the key), `invalid_response` (the answer did not match the output schema, after one retry with the error fed back), `unknown_error`.
- **profile** (SMQ.6): present when tables were profiled. Counts, flags and column names only, never a sample value. Each table has `sampleKind` `random` or `first_rows` (#1345; absent in older reports, which read the first rows). Table `status` is `profiled`, `inconclusive` or `failed`; `reasonCode` is `query_failed`, `no_rows` or `timeout` (#756: a statement on the table ran out of time and nothing more was read of it). `uniqueKeys` gives each key its basis, and `uniqueKeysLeftOut` (absent when empty) names the columns that were unique in the sample and are no key, with a reason ([unique keys](#unique-keys-775)); neither changes the table `status`. Phases are named `profile_tables` and `describe_datasets` (the latter maps to the `describe` model phase).
- **describe** (SMQ.6): `calls`, `batches`, `retries`, `droppedNames` (invented names removed), `needsReview` (`all_empty` or `not_described`), capped like the validation lists, and `fieldsWithoutSynonyms` (fields of the described datasets left with no synonym after sanitizing; SMS.5, absent in older reports) and `fieldsWithInstructions` (fields of the described datasets with an [instruction](#field-instructions-1556), a number only; #1556, absent in older reports).
- **relationships** (SMQ.7): `kept` and `rejected` as before, plus the selection and proof counts: `candidates` built in code, `declared` keys, `picked` and `modelProposed` relationships, `unknownIds` and `droppedNames` (invented ids or names removed), `duplicateProposals`, `notPicked`, `retried`, `selectionFailed`, `proofEnabled`, `checks` (`passed`, `inconclusive`, `failed`, `notChecked`), `reasons` (count per reason code) and `junctionDatasets`. Counts only, never a value. The phase `prove_relationships` is `skipped` when the setting is off or there is nothing to prove, `partial` when a statement could not run.
- **metrics** (SMQ.8): `kept` and `rejected` as before, plus `proposed` (entries after dropping unusable ones and truncating), `answer` (`proposed`, `empty`, `failed`, `skipped`), `answerReason` (`llm_error`, `invalid_response`, `no_datasets`), `dropped` (no usable name, expression or question), `truncated` (over `maxPerModel`), `inconclusive` (kept metrics whose dry run could not run), `dryRunEnabled`, `checks` (#1350: every checked metric by check status, kept or not: `passed`, `inconclusive`, `failed`, `notChecked`) and `ran` (how many of them the warehouse dry run passed or refused; both absent in older reports), `repairAttempted` and `repaired` (#563: metrics sent to the one repair call and how many it repaired; absent without a call), `rejectedByReason` (counts per reason code), `defaultAggregations` (`dataset.field` names) and `items` (name, kept or rejected, check status, reason code; capped). Names and codes only, never an expression, SQL, warehouse value or error text. A failed answer leaves a valid model with no metrics and outcome `completed_with_warnings`.
- **domains** (SMQ.19): `answer` (`suggested`, `schema_only`, `failed`, `skipped`), `suggested` (domains this run suggested), `fromSchema` (schema domains kept as they were), `fromAi` (named, split or merged by the model), `unassignedDatasets`, `droppedNames` (dataset names the model does not hold, removed), `fallback` (`llm_error` or `invalid_response`, when the schema domains were used instead of the answer) and `skippedReason` (`domains_disabled`, `fewer_than_two_datasets`, `nothing_to_assign`, `model_has_no_domains`). Counts and codes only, never a domain name, description or reason. The phase `suggest_domains` is `skipped`, `partial` (schema fallback), `failed` or `done`; a fallback lowers the outcome to `completed_with_warnings`, a skip does not.
- **numberFormats** (NF.6): number formats the run proposed and kept on fields and metrics, and proposals dropped whole. Counts only; absent in older reports.
- **context** (#1339): what the run read of the generation context; absent without one and in older runs. `{ mode: "whole" | "selected", estimatedTokens, windowTokens (smallest known window of the phases that ran, or null), notes: { parts }, files: { total, read, notRead: [{ partId, code }] }, sections: { total, general, targeted } (null in whole mode), steps: [{ step, calls, sent, heldBack }] (selected mode), notInRun: { sections, partIds, namesCode } }`. `sent` and `heldBack` count distinct targeted sections of a step: held back means left out of a call and sent to none. A file read in part counts as read. `notInRun` counts targeted sections about tables that are not in the run; `namesCode` is null, or why the other tables of its schemas are not all known (`permission_denied`, `discovery_failed`, `no_warehouse`, `unity_catalog_required` or `timed_out`), and a section about one of them was then sent as a general one. Ids, codes and counts only.
- **evidence** (#1347): what `collect_evidence` read from views, SQL files and query history (#1349; a `query_history` source also has `people`, `since`, `until`), per source; absent when the step was skipped. A SQL file that was read also has `sourceKeys` (#1350): the connections whose tables its claims name. Ids, codes and counts only, never a view name or SQL. A `partial` or `failed` source makes its phase `partial` and does not lower the outcome. The run uses the claims ([spec](SEMANTIC-CONTEXT-AND-EVIDENCE.md#56-how-claims-are-used)). `GET /semantic-models/:id/evidence/summary` answers the same counts for the model.
- **review.skippedReason**: `fatal_validation_issues`, `model_too_large`, `review_error`, `no_model`, `run_failed`, `verifier_disabled` (SMQ.9: `semanticModel.verifier.enabled` is off).
- **review** (SMQ.9): `findings[]` holds `elementKey`, `elementKind`, `source` (`consistency` or `reviewer`), `kind`, a short `message`, `status` (`open` or `repaired`), `pass` and `hasSuggestedFix`. The suggested fix text is never stored. `passes[]` has one entry per verify pass (at most two): `reviewer` (`ran`, `partial`, `skipped`), `skippedReason`, `calls`, `groups`, `groupsSkipped`, `failedCalls`, finding counts, `droppedFindings` (a key not in the document), `invalidFindings` (did not match the finding schema) and `inconclusiveChecks` (a consistency check that could not run for want of a profile). Older reports have `{ message }` only.
- **repairs** (SMQ.9): top-level block, present when a repair was attempted: `attempted`, `ran` (the call answered), `skippedReason`, `applied`, `notApplied`, `dropped` and `items[]` (`elementKey`, `elementKind`, `status`, the property names changed, a refusal `reason` code, `notAppliedFields` for the refused properties of an edit that was otherwise applied). Property names, keys and reason codes only, never a description or fix text. Phases `verify_model` and `repair_model` appear in `phases` (`skipped` when the verifier is off or nothing was repairable).
- **outcome and the verifier**: a reviewer error or an over-budget skip lowers the outcome to `completed_with_warnings`. Open findings do not change the outcome; they mark elements `needs_review`. With the verifier off the outcome is not lowered.
- Validation lists are capped at 200 entries with a closing count line; messages at 500 characters.
- Later issues add fields; a rewrite keeps the fields it does not know.

### Token usage of a run (BM.19)

Every run records the tokens it spent on its `semantic_model_runs` row, so its cost is real rather than estimated.

- `RunUsageCounter` (`apps/api/src/semantic-models/utils/run-usage.ts`) is a LangChain callback passed in the graph's `callbacks`. It sees every chat-model call of the run (per-table generation, relationship generation with its structured-output path and retry, and the quality review) and keeps one entry per call: prompt and completion tokens and the time. It reads `usage_metadata` of each generation first, then `llmOutput.tokenUsage` (OpenAI) or `llmOutput.usage` (Anthropic).
- `SemanticRunJobs` writes the totals, the call count, and the provider type and model of the run (`AgentService.describeLlm()`, which resolves them as `createAgentGraph` does: the default provider and its configured model unless one is given) with the end of the run, whether it completed, failed or was cancelled.
- The benchmark's generated-semantics mode (`apps/api/src/benchmarks/generated/`, `docs/specs/BENCHMARKS.md` §4.3) starts the same job, so its runs record usage the same way; it prices the run call by call with `costOfAnswer`.
- The agent's prompts and steps are unchanged. The `tokensUsed` sent as `token_update` events come from the same counter; the run row's columns are the figures to price.

### Per-phase models and LLM traces (SMQ.3, #311)

- **Models per phase.** `LlmService.getSemanticModelPhaseModels` builds one chat model per phase from `agentConfigs.semanticModel[provider].phases` (`describe`, `relationships`, `metrics`, `verifier`, `repair`, `domains`, and `suggest` for the suggestion endpoint, SMS.2; [AI drafts](#ai-drafts-sma4) use `describe`, `relationships` and `metrics` too; `docs/specs/SETTINGS.md`). `agent/phase-models.ts` maps nodes to phases: `describe_datasets` to `describe`, `generate_relationships` to `relationships`, `verify_model` to `verifier`, `repair_model` to `repair` (SMQ.9), `suggest_domains` to `domains` (SMQ.19). A phase override wins over the provider-level model, effort and temperature; no default effort is set. On Anthropic models without structured outputs, `relationships`, `domains` and `suggest` get no reasoning level ([LLM-PROVIDERS.md](LLM-PROVIDERS.md#anthropic)).
- **One trace per LLM call.** A LangChain callback (`agent/utils/semantic-model-tracer.ts`) writes one `llm_traces` row per call of a generation run: phase, purpose, provider, model, reasoning effort, prompts, response, tokens and timing. `llm_traces.message_id` is nullable and `semantic_model_run_id` (FK to `semantic_model_runs`, cascade) is new; a check constraint requires exactly one of the two owners (since SMS.2 one of three: suggestion and draft calls outside a run set `semantic_model_id`, see [Suggestions](#suggestions-sms2)). `error` keeps the provider's message with its status, and anything that is or may be a credential reads `[hidden]` (`llm/credential-redaction.ts`, #1370; Data Agent traces too).
- **Read them** with `GET /api/semantic-models/runs/:runId/traces` (`semantic_models:read`; `{ "data": [...] }` in call order; 404 for an unknown run). Prompts hold dataset samples and column values from the warehouse: the response is sensitive and traces are never logged or audited.

### Use by the benchmark (generated semantics)

The benchmark can measure the whole pipeline: it starts an ordinary run on a suite's read-only connection (`SemanticModelsService.startRun`), waits for its end, builds an ontology from the resulting model (switched off in the Data Agent), and scores the model against the suite's hand-written gold model. The generated model is an ordinary `semantic_models` row named `Benchmark (generated): <suite>`, and its run an ordinary `semantic_model_runs` row with its tokens. The suite manages both: regenerating replaces them, and removing the variant, restoring with `removeGenerated` or uninstalling the suite deletes the model and its ontology (the run row stays, with its tokens). See `docs/specs/BENCHMARKS.md` §4.3.

## Security

### Encryption and Data Protection

Semantic models contain database metadata (table/column names, relationships) but **NOT** actual data or credentials:

- **No Credential Storage**: Models reference connections via `connectionId` but don't duplicate credentials
- **Metadata Only**: Models contain schema names, table structures, relationships (not row data)
- **Two locks**: a model needs the RBAC permission and a level on the model ([Access to a model](#access-to-a-model-1379))

### Agent Safety

The agent has read-only access to databases with multiple safety layers:

1. **Read-Only Queries**: DiscoveryService methods only execute SELECT queries; write keywords are blocked
2. **Query Timeout**: 30-second timeout prevents long-running queries
3. **Row Limit**: profiling reads at most `semanticModel.profiling.sampleRows` rows per table (default 1,000)
4. **Connection Validation**: Agent validates connection exists and is accessible
5. **Error Handling**: All discovery errors are caught and logged without exposing sensitive info
6. **Run claims**: a run is started once, by the request that creates it, and the row holds the claim of the process that works on it

### LLM API Key Security

LLM provider API keys are stored encrypted with the provider configuration (`llm_providers`). When no provider is configured there, these environment variables are the fallback:

- **OpenAI**: `OPENAI_API_KEY`
- **Anthropic**: `ANTHROPIC_API_KEY`
- **Azure**: `AZURE_OPENAI_API_KEY`

Keys are **never** exposed to frontend or logged.

### Autonomous Execution with Safety Guardrails

The agent executes autonomously with read-only access and safety guardrails:

1. User gives a name, context, connections and tables in the 5-step wizard and starts the run
2. Agent executes table-by-table discovery and generation automatically
3. All queries are read-only with timeouts, row limits, and keyword blocking
4. The web polls the run for its progress; the event stream only feeds the activity log

This prevents unexpected database modifications while allowing autonomous discovery.

---

## RBAC Permissions

Defined in `apps/api/src/common/constants/roles.constants.ts`:

```typescript
export const PERMISSIONS = {
  SEMANTIC_MODELS_READ: 'semantic_models:read',
  SEMANTIC_MODELS_WRITE: 'semantic_models:write',
  SEMANTIC_MODELS_DELETE: 'semantic_models:delete',
  SEMANTIC_MODELS_GENERATE: 'semantic_models:generate',
} as const;
```

### Permission Matrix

| Role | semantic_models:read | semantic_models:write | semantic_models:delete | semantic_models:generate |
|------|---------------------|----------------------|------------------------|-------------------------|
| **Admin** | ✅ | ✅ | ✅ | ✅ |
| **Contributor** | ✅ | ✅ | ✅ | ✅ |
| **Viewer** | ✅ | ❌ | ❌ | ❌ |

**Note:** Viewers can view semantic models but cannot create, edit, delete, or generate new models.

### Access to a model (#1379)

The role permission and a level on the model are both needed. Reads and drift need `use`; writes, LLM traces and run cancel, stream and delete need `edit`; deletion needs `owner`. The creator owns a new model. No access is 404 as an unknown id; the list is filtered. "Can edit" never opens a connection: without `use` on a connection the model reads, a person changes texts and review decisions only (403 `CONNECTION_ACCESS_REQUIRED`). Code: `semantic-models/access/`. Rules: [ACCESS-CONTROL, semantic models](ACCESS-CONTROL.md#7-semantic-models).

### Controller Usage

Permissions are enforced via `@Auth` decorator:

```typescript
@Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
```

A route without the model in its path declares `access: 'in-service'` and asks `AccessService` itself.

---

## LLM Provider Configuration

The feature uses a pluggable multi-provider architecture for LLM access. Providers are configured in Administration > LLM providers (`/admin/settings/llm-providers`) and stored encrypted; Snowflake Cortex and Databricks are configured only there. The environment variables below apply to OpenAI, Anthropic and Azure OpenAI when no provider is configured.

### Supported Providers

#### 1. OpenAI

**Environment Variables:**
```bash
OPENAI_API_KEY=sk-proj-...
OPENAI_MODEL=gpt-6.1-terra  # Optional, defaults to gpt-6.1-terra
```

**Supported Models:**
- `gpt-6.1-terra` (default, recommended)
- `gpt-4o`
- `gpt-4-turbo`
- `gpt-3.5-turbo`

---

#### 2. Anthropic

**Environment Variables:**
```bash
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-sonnet-5-6  # Optional
```

**Supported Models:**
- `claude-sonnet-5-6` (default)
- `claude-opus-5-6` (requires 30-day data retention at Anthropic for most organizations)
- Other Claude models: see [LLM-PROVIDERS.md](LLM-PROVIDERS.md#anthropic)

---

#### 3. Azure OpenAI

**Environment Variables:**
```bash
AZURE_OPENAI_API_KEY=...
AZURE_OPENAI_ENDPOINT=https://your-resource.openai.azure.com
AZURE_OPENAI_DEPLOYMENT=gpt-4o
AZURE_OPENAI_API_VERSION=2024-02-01
```

**Note:** Azure requires deployment name instead of model name.

---

### Default Provider Selection

The `LLM_DEFAULT_PROVIDER` environment variable sets the default:

```bash
LLM_DEFAULT_PROVIDER=openai  # Options: openai, anthropic, azure
LLM_MAX_RETRIES=3            # Retry attempts for transient failures (default: 3, 0 to disable)
```

**Provider Selection Logic:**
1. The provider marked as default in Administration > LLM providers
2. Else `LLM_DEFAULT_PROVIDER` (`openai` when unset), configured by the environment variables above

A missing provider does not stop the application from starting; the AI steps fail (`LLM_NOT_CONFIGURED` where a route says so) until one is configured.

---

## Agent Architecture

The semantic model generation uses **LangGraph.js** for agent orchestration with a table-by-table pipeline architecture.

### Agent Pattern: Table-by-Table Pipeline with Parallel Processing

The agent is a LangGraph state graph (`agent/graph.ts`, see "Agent Graph Flow" above). Code gathers evidence and decides structure; the model describes, selects and reviews:

1. **Profile and describe**: `profile_tables` (no LLM), then `describe_datasets` (one call per batch of columns per table)
2. **Relate**: `discover_relationships` builds numbered candidates (no LLM), `generate_relationships` picks among them, `prove_relationships` checks each in SQL (no LLM)
3. **Metrics**: `propose_metrics` (one call, or one per connected group when large), then `check_metrics` (rules and a dry run)
4. **Assemble and verify**: `assemble_model` (code), then `verify_model` (deterministic checks and a reviewer call)
5. **Finish**: at most one `repair_model` pass, then `persist_model`, or `fail_run` on a fatal issue

A table that fails to profile or describe does not stop the others. Table work runs in parallel (`SEMANTIC_MODEL_CONCURRENCY`, below).

### Parallel Table Processing

Warehouse reads and model calls run in parallel, up to `SEMANTIC_MODEL_CONCURRENCY` at a time (`agent/utils/concurrency.ts`, `agent/utils/source-reads.ts`). Warehouse reads have this limit for each connection, and connections run in parallel. Tables are independent: one that fails does not stop the others, and progress events can arrive out of order.

#### Configuration

```bash
SEMANTIC_MODEL_CONCURRENCY=5  # Default: 5, Range: 1-20
```

The value is clamped to 1-20; one that is not a number counts as 5. It is listed in `infra/compose/.env.example`. `base.compose.yml` does not pass it to the API container, so add it to the `api` environment to set it in Docker.

---

### Field Data Type Injection

To ensure 100% accuracy of database field metadata, the agent uses a hybrid approach combining LLM-generated descriptions with programmatic data type injection:

**Approach:**
1. **LLM Phase**: Generate semantic field names and business descriptions
2. **Programmatic Enrichment**: Inject precise technical metadata from database discovery

**Two-Stage Injection Process:**

#### Stage 1: Field-Level Data Types
`injectFieldDataTypes()` utility (`apps/api/src/semantic-models/agent/utils/inject-field-data-types.ts`):
- Runs after each table's description in `describe_datasets`
- Matches each field to discovered `ColumnInfo` (case-insensitive)
- Injects into field's `ai_context` object (until SMQ.4 stores them in `custom_extensions`; see [Ossie schema validation](#ossie-schema-validation-smq4)):
  - `data_type` — Generic type (e.g., "integer", "varchar", "timestamp")
  - `is_primary_key` — Boolean from schema
  - `sample_data` — Short representative values (eligible columns only, see rules below)
- Handles string → object conversion, null creation, preserves existing properties
- Skips calculated/expression fields that don't match columns

##### Sample Data Injection

`sample_data` is injected for text/string and enum columns. The `isEligibleForSampleData()` function determines eligibility:

**Eligible column types:**
- Text/string types: `varchar`, `character varying`, `text`, `char`, `character`, `nvarchar`, `nchar`, `ntext`, `string`
- PostgreSQL enum types (reported as `USER-DEFINED` in `data_type`)

The declared length of a column (`maxLength`) is not looked at (#1555): Snowflake reports 16,777,216 or more for a plain `VARCHAR`. Whether values are shown is decided by the distinct count of the profile (at most `LOW_CARDINALITY_MAX`, 50).

**Ineligible column types (never injected):**
- Primary key columns (regardless of data type)
- Numbers (`integer`, `bigint`, `numeric`, `decimal`, `float`, etc.)
- Boolean / bit
- Date / time / timestamp types
- JSON / JSONB / XML / VARIANT / OBJECT / ARRAY
- UUID / UNIQUEIDENTIFIER
- Binary (bytea, blob, binary, varbinary, image)
- Network, geometric, spatial, and full-text search types

**Collection rules:**
- Values come from the profile (`profile_tables`), so no extra query runs: only low-cardinality text columns outside the value deny patterns have any
- At most `semanticModel.profiling.maxSampleValues` values per column (default 5), each cut to 25 characters
- A long value never travels whole: the statement that reads the values groups on the full value and returns at most its first 500 characters

#### Stage 2: Relationship Column Types
`injectRelationshipDataTypes()` utility (same file):
- Runs in `assemble-model` node after model assembly
- Enriches each relationship's `ai_context` with join column types
- Uses already-enriched field metadata as source
- Creates `column_types` structure:
  ```yaml
  ai_context:
    column_types:
      from_columns:
        customer_id: { data_type: "integer" }
      to_columns:
        id: { data_type: "integer" }
  ```

**Benefits:**
- **Zero LLM hallucination** on data types
- **Zero additional tokens** (programmatic)
- **100% accuracy** from database system catalogs
- **Preserves LLM-generated** semantic context
- **Downstream SQL correctness** (Data Agent sees accurate types)
- **Improved column understanding** (Data Agent sees real sample values for text columns with few values, improving filter and WHERE clause generation)

### Ossie schema validation (SMQ.4)

Issue #312, epic #308. Every write of a semantic model is checked against the official Ossie JSON Schema.

**Schema source.** The pinned schema `osi-0.1.1-rc1` (no final `0.1.1` tag exists; the repository lists only this one) is vendored at `apps/api/src/semantic-models/agent/osi/schema/osi-schema-0.1.1.json` with its tag, commit and SHA-256 recorded in the `README.md` beside it and in `OSSIE_SCHEMA_SOURCE` (`ossie-schema-validator.ts`); a test fails if the file changes without them. Nothing fetches it at validation time (`OsiSpecService` still fetches the spec text for prompts only). Ossie `main` (0.3.0.dev0) has a different shape; it is read and written through adapters ([export](#ossie-03-export-smq17), [import](#ossie-03-import)).

**Validator.** `OssieSchemaValidator` (ajv, draft 2020-12) returns `{ valid, specVersion, problems: [{ pointer, message }], truncated }`. Problems are capped; messages never include a value from the document.

**Normalization** (`agent/osi/knecta-extensions.ts`, `ossie-document.ts`) runs before every write and before validation:
- adds the root `version: "0.1.1"`;
- moves Knecta-only values out of `ai_context` into `custom_extensions`: field `data_type`, `is_primary_key`, `sample_data`; relationship `column_types`, `source`, `confidence`, `overlap_ratio`; and the dataset `label` (0.1.1 has no key for it). The entry is `{ vendor_name: "COMMON", data: '{"knecta":{...}}' }`. The vendor name is `COMMON` because 0.1.1 accepts only its list (COMMON, SNOWFLAKE, SALESFORCE, DBT, DATABRICKS, GOODDATA); the `knecta` key inside `data` marks the entry as Knecta's.

**Where it runs:**

| Place | On a non-conforming document |
|-------|------------------------------|
| End of generation (`validateModel` node) | No throw: each problem becomes a `validation.fatal` entry `Ossie schema: <pointer> <message>` (capped like the other report lists), the run goes to `failRun` and ends `failed` with its report; no `ready` model is saved. On success the normalized document and the spec columns are saved with the run report |
| `PATCH /api/semantic-models/:id` with `model` | 422 `OSSIE_SCHEMA_INVALID`, `details.problems` |
| `POST /api/semantic-models/validate` | 200 with `specVersion`, `specValid`, `problems`, `truncated`, `normalization`; saves nothing |
| `GET /api/semantic-models/:id/yaml` | Exports the normalized document and reports `specValid`; does not refuse |
| Benchmark suite install and restore | The suite's gold model is normalized and validated before it is stored |

The result is stored in `spec_version`, `spec_valid`, `spec_problems` and `spec_validated_at` and returned by `GET /api/semantic-models` and `GET /api/semantic-models/:id`.

**Readers accept both places.** Models stored before SMQ.4 keep the Knecta values inside `ai_context`. Readers use `knectaValue` / `withKnectaInline` (extension first, inline second): the business seed, the value index field selection, the structural validator, the MCP tools (which also strip `sample_data` from what they return) and the ontology graph builder. The graph builder writes the pre-SMQ.4 inline shape to Neo4j, so grounding and the Data Agent prompts are unchanged. The model hash (`semantic-model-hash.ts`) and the benchmark diff compare the pre-SMQ.4 shape, so stored factory hashes stay valid.

**Backfill.** `node scripts/backfill-semantic-model-extensions.mjs [--dry-run]` normalizes and validates stored models once, moving the Knecta values into the extension and filling the `spec_*` columns. It is idempotent; `--dry-run` reports without writing.

### LangGraph State Graph

```typescript
const graph = new StateGraph<AgentState>()
  .addNode('read_context', readContextNode)     // #1339
  .addNode('profile_tables', profileTablesNode)
  .addNode('describe_datasets', describeDatasetsNode)
  .addNode('discoverRelationships', discoverRelationshipsNode)
  .addNode('generateRelationships', generateRelationshipsNode)
  .addNode('prove_relationships', proveRelationshipsNode)
  .addNode('propose_metrics', proposeMetricsNode)
  .addNode('check_metrics', checkMetricsNode)
  .addNode('assembleModel', assembleModelNode)
  .addNode('verify_model', verifyModelNode)       // SMQ.9 (was validateModel)
  .addNode('repair_model', repairModelNode)       // SMQ.9
  .addNode('persistModel', persistModelNode)
  .addNode('fail_run', failRunNode)
  .addEdge(START, 'read_context')
  .addEdge('read_context', 'profile_tables')
  .addEdge('profile_tables', 'describe_datasets')
  .addEdge('describe_datasets', 'discoverRelationships')
  .addEdge('discoverRelationships', 'generateRelationships')
  .addEdge('generateRelationships', 'prove_relationships')
  // with several sources, cross_source_relationships runs here (#644)
  .addEdge('prove_relationships', 'propose_metrics')
  .addEdge('propose_metrics', 'check_metrics')
  .addEdge('check_metrics', 'assembleModel')
  .addEdge('assembleModel', 'verify_model')
  .addConditionalEdges('verify_model', routeAfterVerify, ['repair_model', 'persistModel', 'fail_run'])
  .addConditionalEdges('repair_model', routeAfterRepair, ['verify_model', 'persistModel'])
  .addEdge('persistModel', END)
  .addEdge('fail_run', END);
// Node names in graph.ts are snake_case (assemble_model, persist_model); shown loosely here.
```

#### profile_tables and describe_datasets (SMQ.6, #314)

These two nodes replace `discover_and_generate`. Design: `docs/research/semantic-model-quality.md` section 5.

**profile_tables** (`agent/nodes/profile-tables.ts`, `agent/profile/table-profile.ts`, `discovery/table-profile-sql.ts`; 0 LLM calls). Per selected table, deterministic and read-only:
- Per column: distinct count, empty share, `isUnique`, `allEmpty`, min and max, a rule-based date format for text dates, and up to `maxSampleValues` sample values of at most 25 characters, only for low-cardinality text columns (at most 50 distinct values, whatever length the type declares, #1555). For the describe prompt only, it keeps up to 50 values of such a column ([field instructions](#field-instructions-1556)). Columns matching `dataAgent.valueIndex.denyPatterns` get no sample values.
- Table and column comments (`getTableComment`) and declared UNIQUE constraints (`listUniqueConstraints`) from the driver. Both are implemented for PostgreSQL; Snowflake and data lake drivers return `null` and `[]`.
- Statistics come from one query per 50 columns over a sample of about `sampleRows` rows ([random where the engine can](#random-profile-sample-1345)), with a per-column fallback when the batch fails. A column whose query fails is `inconclusive` with `query_failed`; an empty table is `no_rows`. Sample-value omissions carry a reason (`deny_pattern`, `not_text`, `high_cardinality`, `values_query_failed`, `timeout`, or that of the statistics).
- Sample values come from one query per 50 eligible columns (#756; `buildTopValuesOfColumnsSql`), not one per column: a view with heavy joins takes as long to read for one column as for all. The query names the relation once and selects only the eligible columns, so a denied column is nowhere in it. If it fails, each of its columns is read with a query of its own, and only the column at fault gets `values_query_failed`.
- Both forms of the statement (`buildTopValuesSql`, `buildTopValuesOfColumnsSql`), on PostgreSQL, Snowflake, Databricks and DuckDB, group on the full value and return at most its first 500 characters (#1555). So two values that differ only after character 500 stay two values.
- All columns share one sample, the rows the statistics read. Before #756 each column had its own first `sampleRows` non-null rows, so a mostly empty column can now give fewer sample values, or no date format. The time flag probe (`time-flags/time-flag-probe.ts`) still reads one column that way.
- After a statement that runs out of time, no further statement on the table's data is sent (#756). Columns with no statistics yet are `inconclusive` with `timeout`; columns that have them keep them; text columns with no values read yet get none, reason `timeout`. The table continues to `describe_datasets`. `isWarehouseTimeout` (`connections/drivers/warehouse-error.ts`) decides what a time limit is, for the profile and for relationship proofs.
- Statements run on pooled sessions kept for profiling ([DATABASE-CONNECTIONS.md](DATABASE-CONNECTIONS.md), "Lanes"), with a limit of 60 s each on PostgreSQL and Snowflake (`PROFILE_STATEMENT_TIMEOUT_MS`) and the driver's 120 s on a data lake. A dataset from a query is profiled with the same statements on its own read-only session, limited by `semanticModel.queryDatasets.testTimeoutSeconds`.
- `DiscoveryService.profileColumnStats`, `getTopValuesOfColumns`, `getTopColumnValues` and `countUniqueColumns` call `validateReadOnly` before any connection.

<a id="unique-keys-775"></a>**Unique keys (#775).** A column that is not declared unique enters `unique_keys` only when it is unique over the whole table or view, not over the sample.

- *Candidates*, from the sample: no repeat and no empty value over at least 50 sampled rows; a text or integer type; not the primary key on its own, not the source of a foreign key, not declared already. A number also needs a name that reads like a key (`isKeyLikeName`): its last word is `id`, `key`, `code`, `no`, `number`, `num`, `nr`, `seq`, `sk`, `pk`, `uuid` or similar (`order_id`, `orderId`, `CUSTOMER_NO`, `custkey`), or its first word is `id`, `sk`, `pk` or `uuid`. So an amount that differs in every row is no key. An `id` written without a separator (`ORDERID`) is not recognised, since it cannot be told from `PAID`. Declared constraints are never dropped.
- *The sample held the whole table* (first rows, and fewer of them than `sampleRows`): the candidates are keys, basis `sample`, and nothing more is read.
- *Otherwise* one statement counts, over the whole table, the rows and the distinct and non-null values of each candidate (`buildUniqueColumnsSql`, `countUniqueColumns`), on the same sessions and time limit as the rest of the profile, or on the session of a query dataset. A column is a key, basis `full`, when both counts equal the row count.
- *Left out*, with a reason in `uniqueKeysLeftOut`: `not_unique`, `has_nulls`, `timeout` (this statement ran out of time, or an earlier one did and this one was not sent), `check_failed`, `too_many_candidates` (more than the 50 one statement takes). There is no retry per column. The table is described as usual.
- A column that repeats in the table also loses the flag `isUnique`, which otherwise speaks for the sample: no prompt and no candidate between sources then takes it for unique. A column that was only not checked keeps it. The metric check still refuses `SUM` and `AVG` of every column in `uniqueKeysLeftOut` (`aggregates_key`, basis `profiled_unique`): a ticket number that repeats is still no amount.

| Basis | Meaning |
|---|---|
| `declared` | A UNIQUE constraint of the catalog |
| `full` | Checked over the whole table |
| `sample` | The sample held the whole table. In runs before #775: unique in the sample only, whatever the size of the table |

<a id="random-profile-sample-1345"></a>**Random sample (#1345).** The first rows of a table are often its oldest, or all of one kind. With `semanticModel.profiling.randomSample` (default true) the statistics and sample values read random rows (`randomSampleOf`, `discovery/table-profile-sql.ts`). The seed is fixed, so the statements on one table read the same rows.

| Engine | Clause | Needs a row estimate |
|---|---|---|
| PostgreSQL | `TABLESAMPLE BERNOULLI` up to 100,000 estimated rows (by row; reads the whole table), else `TABLESAMPLE SYSTEM` (by page) | Yes |
| Snowflake | `SAMPLE BERNOULLI (p) SEED (n)`. Not verified on a Snowflake account | Yes |
| DuckDB (data lake) | `TABLESAMPLE reservoir(n ROWS)`: exactly `sampleRows` rows; reads the whole file | No |

The share asked for is `sampleRows` of the estimate, and at most three times `sampleRows` rows are taken. So a sample can hold somewhat more or fewer rows than `sampleRows`. The first rows are read instead when:

- the setting is off, or the estimate says the table is no larger than the sample (it is then read whole);
- the engine needs an estimate and there is none (a view, a table never analysed);
- the first statistics statement over the random sample fails or runs out of time, or returns fewer than half of `sampleRows` (a stale estimate). The whole table is then profiled from its first rows.

Each profiled table records `sampleKind`: `random` or `first_rows`.

**describe_datasets** (`agent/nodes/describe-datasets.ts`, `agent/describe/`, `agent/prompts/describe-dataset-prompt.ts`; phase `describe`):
- One structured-output call per batch of `describe.columnsPerCall` columns per table (default 40). The Zod schema is read from the tool-call arguments, not from free text. Each call gets one retry with the validation error fed back; a table that still fails is `llm_error` or `invalid_response` in the run report.
- The model returns descriptions, synonyms and per-column hints. It never decides structure: code builds the dataset, fields, primary key, and unique keys. A column the model did not describe is filled by code and listed as `not_described` (needs review); names the model invented are dropped and counted. An all-empty column is listed as `all_empty`.
- `unique_keys` holds the declared constraints, then the columns the profile proved unique ([unique keys](#unique-keys-775)).
- #1348: an **Observed usage** block says how many statements that people wrote read the table and, per column of the call, filter or group by it, with the stored counts ([rules](SEMANTIC-CONTEXT-AND-EVIDENCE.md#56-how-claims-are-used)). It is reference material, not an instruction.
- The prompt says "do not guess, return null" and carries no OSI spec text. Metrics are no longer produced here (SMQ.8).
- Synonyms (SMS.5, #464): the prompt asks for 0 to 5 words a business user would type for each column or table: common alternate business terms, the expanded form of an abbreviation (`ord_dt` → "order date") and domain words (`net_amt` → "net revenue"). It still forbids a meaning the name, a comment, the profile or the instructions do not support, and a synonym that belongs to a different column; an unknown meaning gives an empty list. `sanitizeSynonyms` (`agent/describe/describe-output.ts`) drops only a synonym equal to the raw column or table name (case, spaces, underscores and hyphens ignored) and duplicates, and caps the list at 10; a synonym equal to the label is kept.
- Number formats (NF.6, #1490): each column of the answer also has `number_format`, or null. Code keeps what the profile and the context bear out ([NUMBER-FORMATS.md](NUMBER-FORMATS.md#proposed-at-generation)); a bad proposal is dropped without a retry.
- Progress events and the per-table failure isolation of the old node are unchanged (`table_complete`, `table_error`).

<a id="field-instructions-1556"></a>**Field instructions (#1556).** One meaning is sometimes stored in several forms (codes and names, upper and lower case, abbreviations, spelling variants). The describe step then writes a short instruction on the field, in `ai_context.instructions`, which the Data Agent already reads. Design: [mixed values in semantic models](../research/mixed-values-in-semantic-models.md).

- For a low-cardinality text column the describe prompt shows up to 50 values (`LOW_CARDINALITY_MAX`), 25 characters each, from the same statement as the sample values. These are for the describe call only.
- `sample_data`, the metric step and everything else keep at most `semanticModel.profiling.maxSampleValues` values. With 0, no value is read into a prompt, the 50 included. A column matching `dataAgent.valueIndex.denyPatterns` and a sensitive column have none.
- The prompt asks for an instruction only when the values show the problem: that it exists, one example and what to do, in at most two sentences, with no full list of values. A description must not state one format when the values show several.
- Code drops an instruction that is wrong, over 500 characters, or for a column whose values the model was not shown. It is dropped without a retry, and the call does not fail.
- An instruction is advice. It guarantees nothing: a form can still be missed.

### Proven metrics (SMQ.8, #316)

Metrics are no longer produced by `describe_datasets` or `generate_relationships`. Two nodes run after `prove_relationships` (SMQ.7), before `assemble_model`, so they see only the relationships that were kept: `no_join_path` uses only proven (or, with the proof off, `not_checked`) relationships. Design: `docs/research/semantic-model-quality.md` section 5.

**propose_metrics** (`agent/nodes/propose-metrics.ts`, `agent/prompts/propose-metrics-prompt.ts`, `agent/metrics/propose-metrics-output.ts`; phase `metrics`):
- One structured-output call per model, over the described datasets, their relationships and the profile evidence. A prompt above about 30k estimated tokens, the generation context not counted, is split per connected group of datasets (one call per group).
- #1348: an **Observed usage** block lists at most 20 formulas that people compute over the datasets of the prompt, with their counts, aliases and filters, inside the token budget. A kept or rejected metric whose formula is one of them records its source in its [provenance](SEMANTIC-CONTEXT-AND-EVIDENCE.md#57-provenance); every metric is checked the same.
- At most `semanticModel.metrics.maxPerModel` metrics (default 15; 0 turns proposing off; excess entries are counted as `truncated`). Zero metrics is a valid answer.
- The prompt names the source engine (from the connection's `dbType`, `agent/metrics/warehouse-engine.ts`; data lakes are DuckDB), asks for SQL that it runs, and forbids `FILTER (WHERE ...)`; a condition goes inside the aggregate as `CASE WHEN` (#563).
- #1345: a text column with few values is listed with the sample values the profile kept (at most `profiling.maxSampleValues`), and the prompt asks to take a filter's text from them and never to guess one. Columns matching `dataAgent.valueIndex.denyPatterns` have none; a value that may have been cut at 25 characters is left out. No model key was available, so the effect of this prompt change on real metrics and answers is not measured.
- Each metric carries a name, a description, an expression and a business question, stored in `ai_context.examples`. Entries without a usable name, expression or question are dropped and counted. Names are made snake_case and unique.
- Number formats (NF.6, #1490): each metric may also carry `number_format`, cleaned as for a field ([NUMBER-FORMATS.md](NUMBER-FORMATS.md#proposed-at-generation)); a bad one never drops the metric.
- A failed call (`llm_error`, `invalid_response`) is not fatal: the model is valid with no metrics, the report says why, and the outcome is `completed_with_warnings`.

**check_metrics** (`agent/nodes/check-metrics.ts`, `agent/metrics/metric-checks.ts`, `agent/metrics/metric-expression.ts`). Each expression is first rewritten to its portable form (see "Portable form and repair" below); the checks, the dry run and the stored metric use that text. Checks run in order; the first failure rejects the metric with its reason code. One exception (SMA.2): for a metric a person wrote or edited, `plain_aggregate` is a warning (outcome `warning`, `evidence.warnings`), and the later checks and the dry run still run:

| Reason code | Meaning |
|-------------|---------|
| `parse_error` | The expression is not one aggregate expression. The small parser refuses subqueries, window functions, comments, `;` and nested aggregates |
| `column_missing` | A referenced `dataset.field` does not exist |
| `no_join_path` | The datasets used cannot be joined through declared relationships |
| `aggregates_key` | Sums or averages a primary or foreign key |
| `aggregates_code` | Sums or averages an identifier-like or code column |
| `plain_aggregate` | A bare `SUM`, `AVG` or `COUNT DISTINCT` of one column adds nothing a field does not already say. `COUNT(*)` and `COUNT` or `COUNT DISTINCT` of a key are kept as metrics. For the rest the metric is rejected and the aggregate is recorded as the field's `default_aggregation` (`SUM` to `sum`, `AVG` to `avg`, `COUNT DISTINCT` to `count_distinct`) in the Knecta extension |
| `duplicate` | Same expression as a kept metric |
| `dry_run_failed` | The dry run raised an error |
| `returns_null` | The dry run returned one row with a NULL value |
| `fan_out` | The joins of the formula repeat rows of the dataset it measures ([below](#metric-checks-that-count-rows-1345)) |
| `filter_value_unknown` | The formula filters on a text its column does not hold. It fails the metric only when the dry run also returned no value; otherwise the metric is kept, `inconclusive` |

The dry run (last) builds the SQL with `buildMetricSql` and runs it through `runValidatedQuery` (read-only validator, one row, no per-query repair). A timeout, a permission error or the dry run being off makes the check `inconclusive`, never `passed`; the metric is kept and marked needs review. `semanticModel.metrics.dryRun.enabled` (default true) switches the dry run.

<a id="metric-checks-that-count-rows-1345"></a>**Checks that count rows (#1345).** A dry run proves that a metric runs, not that its number is right. After it, two more checks send one statement each, read-only, through the same path as the dry run.

*Fan-out* (`fan_out`; after a dry run that passed, formula over several datasets). A metric whose join repeats the rows it measures is not kept: generation rejects it, with `measuredRows` and `joinedRows` as evidence. For each measured dataset the statement (`buildFanOutSql`, `benchmarks/generated/semantic-model-score.ts`) joins the other datasets to it with `LEFT JOIN`, along the metric's joins, and compares the joined rows (`joinedRows`) with the dataset's own rows (`measuredRows`). No row is dropped, so a join that drops some rows and repeats others is still found. One limit remains: a row is flagged even when the metric's inner join would then drop every copy of it (rare). `measuredDatasets` (`metric-data-reads.ts`) says which datasets an aggregate measures. An aggregate that a repeated row does not change (`MIN`, `MAX`, `COUNT(DISTINCT ...)`) is left out.

*Filter values* (`filter_values`; after a dry run that passed or returned no value). The texts the formula compares a column with by `=`, `<>`, `!=`, `IN` or `CASE column WHEN` (also inside `lower`, `upper`, `trim`) are counted over the whole table, not the sample. A missing value is no proof of a mistake, since the data may not hold it yet, so the metric stays `inconclusive`. Limits:

- At most 40 different values of one metric are looked up.
- Not looked up (`notChecked`): a column matching `dataAgent.valueIndex.denyPatterns` (all columns when no patterns are given), a column that is not text, a column of a query dataset, a value holding a backslash, and values over the limit.
- `LIKE`, ranges and comparisons between columns are not looked at.

A statement that cannot run makes the check and the metric `inconclusive` (`fan_out_not_checked`, `filter_values_not_checked`), never `passed`. A metric over several connections is not run, so neither check is made. The same checks run for `elements/check` and `recheck`; the Ontology Doctor runs the dry run only.

| Evidence key | Shape |
|---|---|
| `checks.fan_out`, `checks.filter_values` | `passed`, `failed` (fan-out only), `inconclusive` or `not_run` |
| `fanOut` (only when a statement was needed, or for several datasets) | `{ outcome, reason?, dataset?, measuredRows?, joinedRows?, ms? }` |
| `filterValues` (only when the formula filters on a text) | `{ outcome, reason?, checked, unknown, fields?: ["dataset.field"], notChecked?, ms? }`; never a value |

A failed `fan_out` does not block a person's **Accept**: only `dry_run_failed` does ([accept rules](#element-review-state-smq5)).

**Portable form and repair** (#563).

- `portableMetricExpression` (`agent/metrics/portable-expression.ts`, code, no model) rewrites `AGG(x) FILTER (WHERE c)` to `AGG(CASE WHEN c THEN x END)` on every warehouse (`COUNT(*)` to `COUNT(CASE WHEN c THEN 1 END)`; `DISTINCT` stays; `count_if(x)` takes both conditions joined with `AND`). Nothing else in the text changes. The text is left as it is when it does not parse or a filter has no exact form (several arguments, a function that is not a known aggregate). `pickExpression` (`ontologies/utils/graph-v2.util.ts`) and the earlier-turn metric definitions in the Data Agent's conversation context apply the same rewrite, so existing ontologies need no rebuild; what is stored does not change.
- Metrics that fail only because the warehouse refused the formula (not a transient error) then get **one** structured call together (`agent/metrics/repair-metrics.ts`, `agent/prompts/repair-metrics-prompt.ts`; phase `metrics`), each with its warehouse error (at most 500 characters; for a metric whose dry run read a query dataset, only the kind and the code of the error, such as `undefined column (SQLSTATE 42703)`, never the message, which can quote the query). A repaired formula is taken only when it uses the same columns and passes every check and the dry run again; otherwise the metric stays `dry_run_failed`. A failed call changes nothing and never fails the run. The error text goes into the prompt only (and so the LLM trace), never into evidence, state, the report or a log.
- `evidence.repaired` is `true` when the formula that passed is not the one written (portable form or repair), `false` when a repair was tried and the metric stays rejected.

**Element rows** (`elements/metric-elements.ts`): a kept metric gets an element with check status `passed`, `inconclusive` or `not_checked` ([cross-source](#generation-over-several-sources-644)) and review status `needs_review`. A rejected metric gets an element with its `proposal`, review status `rejected`, check status `failed` and the reason code. Evidence holds names and codes only: never a value, the SQL or a warehouse error text.

Note: the gold `knecta-fixture` model has three plain-aggregate metrics (`gross_revenue`, `units_sold`, `units_on_hand`) that these checks reject by design (they become default aggregations). How the benchmark scores that is decided in SMQ.10.

### Graph Flow Explanation

#### 1. profile_tables and describe_datasets (SMQ.6)

See "profile_tables and describe_datasets" above. The text below describes the node they replaced and is kept for the unchanged steps (pre-fetch of foreign keys, concurrency, field data type injection).

#### 1a. discoverAndGenerate Node (replaced)

**Purpose:** Parallel table processing with programmatic discovery + focused LLM generation

**Actions:**
- **Pre-fetch phase:** Fetch foreign keys for all unique schemas upfront (prevents duplicate fetches)
- **Parallel processing:** Process tables in batches with configurable concurrency
  - For each table (in parallel):
    1. Call DiscoveryService to get columns, FKs (from cache), sample data, stats (programmatic)
    2. Make ONE focused LLM call to generate dataset metadata (name, description, field descriptions)
       - Prompt includes dynamically-fetched OSI spec text
    3. Parse LLM response into OSIDataset JSON
    4. **Inject field data types** via `injectFieldDataTypes()` — adds `data_type`, `native_type`, `is_nullable`, `is_primary_key` to each field's `ai_context`
    5. Persist progress to `semantic_model_runs.progress` after each table
    6. Emit SSE progress events (table_complete, table_error)
- **Concurrency control:** `SEMANTIC_MODEL_CONCURRENCY` env var (default: 5, range: 1-20)
- **Error isolation:** `Promise.allSettled()` ensures one table's failure doesn't cancel other tables

**LLM Calls:** 1 per table (total: N tables, executed in parallel batches)

**Output:** Array of datasets with rich metadata, FK data, metrics, and accurate field data types

**Performance:** ~5x speedup with default concurrency=5, ~10x with concurrency=10 (no quality impact)

---

#### 2. discoverRelationships Node

**Purpose:** Programmatic relationship candidate generation and validation (0 LLM calls)

**Four-Phase Algorithm:**

**Phase 1 — Candidate Generation:**
- Converts explicit FK constraints to `RelationshipCandidate` objects
- Generates naming-based candidates via `generateFKCandidates()`:
  - Recognizes FK suffixes: `_id`, `_code`, `_key`, `_ref`, `_num`, `_no`, `_fk`, `id` (no separator)
  - Matches column prefixes to table names via exact, plural, and abbreviation matching
  - Common abbreviation support: `cust`→customers, `usr`→users, `prod`→products, etc.
  - Type compatibility filtering (int↔int, uuid↔uuid, varchar↔varchar, numeric↔numeric)
  - Naming score: 0.9 (exact+_id), 0.85 (plural+_id), 0.7 (other suffix), 0.5 (abbreviation), 0.3 (type-only)
- Deduplicates: explicit FK candidates take priority over naming candidates

**Phase 2 — Value Overlap Validation (parallel):**
- Runs `getColumnValueOverlap()` SQL query for ALL candidates (including explicit FKs)
- Uses existing concurrency limiter (`SEMANTIC_MODEL_CONCURRENCY` env var)
- Single query per candidate pair — samples up to 1000 rows from each table
- Computes overlap ratio, null ratio, and cardinality for each candidate
- Confidence assignment:
  - Explicit FK: always `high` (validated, constraint is authoritative)
  - Inferred + overlap > 80%: `high`
  - Inferred + overlap 50-80%: `medium`
  - Inferred + overlap 20-50%: `low`
  - Inferred + overlap < 20%: `rejected` (filtered out)

**Phase 3 — Junction Table Detection (M:N):**
- Identifies tables with ≥2 validated FK relationships and ≤3 "own" columns (non-FK, non-audit)
- Creates many-to-many relationship candidates between the referenced tables
- Junction table name stored in candidate metadata

**Phase 4 — Summary & Progress:**
- Emits SSE progress events with validation results
- Persists progress to run record
- Returns `relationshipCandidates[]` to graph state

**LLM Calls:** 0

**Output:** Array of `RelationshipCandidate` objects with confidence scores, overlap evidence, and cardinality

**Performance:** ~2-5 seconds for 20-50 candidates at concurrency=5

---

#### 3. generateRelationships Node

**Purpose:** Selection among numbered relationship candidates (SMQ.7: pick ids or propose exact name pairs; proof follows in `prove_relationships`) + model-level metadata generation

**Input:** Receives `relationshipCandidates[]` from discoverRelationships node, grouped by confidence level

**Actions:**
- Presents candidates to LLM grouped by confidence (high/medium/low/M:N) with overlap evidence
- LLM accepts or rejects each candidate based on semantic understanding
- LLM adds relationship names, descriptions, and ai_context for accepted candidates
- LLM may suggest additional relationships missed by programmatic analysis
- Generates model-level ai_context. It no longer produces metrics (SMQ.8: `propose_metrics` does)

**Key Design Change:** The LLM moved from "relationship discoverer" to "relationship reviewer" — same pattern shift used when moving from ReAct to table-by-table pipeline for dataset generation.

**LLM Calls:** 1 total

**Output:** Relationships array, model-level AI context

---

#### Candidates onto proven unique columns (#1345)

A warehouse often declares no keys, and the name rules need a primary key. So a column the profile [proved unique](#unique-keys-775) over its whole table is also a target, when the table declares no key (`agent/utils/proven-unique-candidates.ts`; `CandidateSource` `proven_unique_column`).

- A column refers to it when their names say the same: the same words (`account_no`, `AccountNo`), the words with the table name in front (`region_code`, `regions.code`), or either of them behind a role (`origin_location_id`, `location_id`). The types must be compatible, and both tables in the same source.
- Of several targets only the best named are kept, and at most 20 such candidates per table.
- An older copy of a table (its name with a suffix such as `_old` or `_2024`, mostly the same columns) takes no part in these candidates. The name rules can still give it one.
- A candidate is proven like any other, and counts as having name evidence. It waits for nothing else: the model may leave it out.

A join whose names say nothing alike (`bill_to` to `AccountNo`, `booked_by` to `badge`) is not found this way; it is found when SQL that people wrote joins it.

<a id="candidates-from-sql-1348"></a>**Candidates from SQL (#1348).** A join in a view or a SQL file, or in at least `semanticModel.evidence.minFingerprints` distinct statements of a query history, is a candidate (`query_join`), also with no declared key ([rules](SEMANTIC-CONTEXT-AND-EVIDENCE.md#56-how-claims-are-used)). Candidates are numbered most used first. Each is proven like any other; the count changes no check.

#### Relationship proof (SMQ.7, #315)

`generate_relationships` and `prove_relationships` replace the old overlap-only review. Code builds the numbered candidates (declared foreign keys, naming matches, joins in SQL that people wrote, type-only matches only when the target is a declared unique key). The model may only pick candidate ids or propose a relationship as an exact pair of dataset and column names; an invented id or name is dropped and counted (`unknownIds`, `droppedNames`). An empty answer is retried once; if the call fails, only declared keys continue and `selectionFailed` is set. Declared foreign keys are always kept and proven.

`prove_relationships` runs read-only SQL (`discovery/relationship-proof-sql.ts`, [60 s per statement](#proof-statements-and-time-limit-759)) for every column of a composite key:

| Step | Failing reason code |
|------|---------------------|
| Target is unique | `target_not_unique` |
| Containment of source values in the target is at least 0.5 | `low_containment` |
| A join probe returns rows (one retry with `CAST AS VARCHAR`) | `join_empty` |
| The join beats the better of two same-type decoy columns by an absolute margin of 0.2 | `no_better_than_chance` |
| Integer keys that are at least 90% dense with a span of at most 100000 (a counter, not a key) | `dense_integer_keys` |

Declared or name evidence waives the dense-integer guard. When no decoy column exists the step is `inconclusive` (`no_decoy_columns`) unless declared or name evidence exists. Orphans (source values with no target) are counted and reported. A statement that times out, is denied, runs on an engine without support or fails is `inconclusive` (`timeout`, `permission_denied`, `unsupported_engine`, `query_failed`); a failed step outranks an inconclusive one.

**Copies of the key (#758).** A column that repeats the key, such as a natural key beside it, matches as well as the key does and says nothing about chance. So when a decoy would fail the join, one more statement counts, in the target, the rows with a key and those where the decoy equals the key in the same row (counts only; an empty value differs). The decoy is a copy when at least 2 rows are equal and at most 5% of the rows, or 1 row in a small table, differ. A copy is left out, counted in `evidence.decoys.copiesLeftOut`, and the next column of the same type takes its place, for at most 6 columns in all. When no decoy is left, the rule for no decoy column applies. A decoy that matches as well and is not a copy fails the join, and no further column is read. When the count cannot run, the proof is `inconclusive` with the reason (`timeout`, for example). Relationships stored before this rule keep their result until a person runs the proof again.

Result: `passed` is stored `accepted` only when the relationship is declared, fully matching and has no orphans, otherwise `needs_review`; `inconclusive` is kept as `needs_review` and [held back from answers](DATA_AGENT.md#relationships-held-back-from-answers-1345) until a person accepts it; `failed` is stored `rejected`, outside the model, with its proposal so a person can review it. Cardinality (`one_to_one`, `many_to_one`) is stored in the Knecta extension. A junction table becomes two many-to-one relationships and its dataset is marked `junction: true`. With `semanticModel.proveRelationships.enabled` off, the old overlap path runs, every relationship inside a source is `not_checked` and the phase is `skipped`. Relationships between connections have [their own proof](#relationships-between-connections-645).

##### Proof statements and time limit (#759)

**Each relation is read once.** A relation can be a view that is expensive to compute, so the uniqueness and containment statements name each side once.

- Uniqueness groups the non-null keys: the number of groups is the distinct count, the sum of their sizes the row count.
- Containment groups the non-null `from` keys with their row count, left joins the distinct non-null `to` keys, and derives the four counts (rows, distinct keys, matched keys, orphan rows).
- With the text cast, `from` keys are still counted on their own values; only the comparison is on text.
- When types differ, one `from` key can equal several distinct `to` keys (the number 1 and the texts `1` and `01` in Snowflake). The join is grouped by the `from` key again, so each key counts once.
- The statements hold no `WITH` of their own: the one of a query dataset goes in front.

**Time limit.** The engine stops a statement of the proof, or a key read of the proof across sources, after 60 s (`PROOF_STATEMENT_TIMEOUT_MS`, passed to the driver as `statementTimeoutMs`). The caller waits 20 s longer (`DEFAULT_PROOF_TIMEOUT_MS`, 80 s), because its wait includes connecting (at most 15 s in Snowflake). So the engine stops the statement itself, and it does not keep running next to the following ones. Both give `timeout`. A recheck runs inside a request, so [its budget](#time-budget-of-a-request-828) stops the proof after 50 s: 504 `REQUEST_TIMED_OUT`, and the stored check stays as it was. In DuckDB [the process of the session is killed](DATABASE-CONNECTIONS.md#optional-driver-capabilities-for-a-dataset-query-669) at the limit. The comparison of the keys of two sources in memory has 60 s per statement and gives `timeout` too. Profiling, metric dry runs and agent SQL keep the driver's default (30 s; 120 s in DuckDB).

Evidence on the fixture: all 18 gold relationships passed and the planted wrong join failed `no_better_than_chance`; F1 of what enters the model was 0.947.

#### 4. assembleModel Node

**Purpose:** Pure programmatic JSON assembly

**Actions:**
- Combine datasets + relationships + metrics into OSI JSON structure
- **Inject relationship column types** via `injectRelationshipDataTypes()` — enriches relationship `ai_context` with join column data types
- Calculate statistics (table count, field count, relationship count, metric count)
- No LLM calls

**LLM Calls:** 0

**Output:** Complete OSI-compliant JSON model with enriched field and relationship metadata

---

#### 5. verify_model Node (SMQ.9, #317)

**Purpose:** Fatal checks, deterministic consistency checks and one reviewer call

**Order:** structural checks and the Ossie schema check first (any fatal issue goes to `fail_run`, no review), then the deterministic checks, then one structured reviewer call (phase `verifier`). Findings are tied to element keys (`orders`, `orders.order_date`, a relationship or metric name).

**Deterministic checks** (`agent/verify/verify-findings.ts`, no model call): a dataset or field with no description (`missing_description`); a field description that only repeats its name (`description_repeats_name`); two datasets with the same description (`duplicate_description`); a time field whose profile shows no date (`time_without_date`); a dataset with no key and no unique column (`no_key`); a dataset connected to no relationship (`isolated_dataset`, reported only, never repaired). Without a profile the check is `inconclusive` (counted in `inconclusiveChecks`), never passed.

**Reviewer call:** one structured-output call over the model; findings the model returns for an element key that is not in the document are dropped and counted (`droppedFindings`); entries that do not fit the schema are counted (`invalidFindings`). Above `semanticModel.verifier.tokenBudget` (the generation context not counted) the call is made once per connected group of datasets; if a group is still over budget the review is skipped (`model_too_large`). A provider error is `review_error`; a malformed answer is `invalid_response`. With `semanticModel.verifier.enabled` off only the structural and Ossie checks run and the review is recorded as `verifier_disabled`.

**Routing** (`routeAfterVerify`): fatal or no model, `fail_run`; first pass with at least one open finding that is repairable (element kind dataset, field or metric, a suggested fix, not informational), `repair_model`; otherwise `persist_model`.

**LLM Calls:** 0-1 per connected group per pass

**Output:** The model unchanged plus `review.findings`, `review.passes` and the validation lists

---

#### 5a. repair_model Node (SMQ.9, #317)

**Purpose:** One bounded repair pass; the model proposes edits, code applies them

**Whitelist** (`agent/verify/repair-edits.ts`): `description`, `label` (datasets and fields), `synonyms`, `instructions`, and `is_time` (fields). Relationships are never repaired (`not_repairable`); keys, names, expressions, sources, columns and metric expressions cannot be edited. Edits are applied in code to a copy of the document, then the structural and Ossie checks run on the copy; a refused edit leaves its finding open.

**Time flag** (`agent/utils/time-flag.ts`, #511): describe and repair share one rule (`resolveTimeFlag`). A repair applies `is_time` only when it agrees with the column: `true` needs a date or time data type, or a text column with a detected date format; `false` is refused on a date-typed column. Without a profile of the table, only the recorded data type counts. A refused `is_time` does not stop the other properties of the same edit: the item is `applied`, with `notAppliedFields: ['is_time']` and reason `not_supported_by_evidence`. An edit with only an unsupported `is_time` is `not_applied` with that reason, and its finding stays open. The repair prompt says `is_time` stays null unless the finding is about the time flag.

**Fixing stored flags (#561):** a model generated before #511 can hold `is_time` on a number or on plain text. A one-off command fixes the stored models (`semantic-models/time-flags/`, `agent/utils/time-flag-plan.ts`); it is not a migration and calls no LLM.

- Run it as `node scripts/fix-time-flags.mjs [--model <id>] [--dry-run]` from the repository root, as `npm run semantic-models:fix-time-flags` in `apps/api`, or as `node dist/cli/fix-time-flags.js` in the production image.
- A date or time data type keeps the flag. Any other type that is not text loses it.
- A text column is read through its connection, read-only. It keeps the flag only when its values follow a date format. The flag is cleared when they do not, or when the column is empty.
- Some fields are left unchanged, with a reason: `unknown_type` (no recorded data type), `deny_pattern` (the column is never read) and `probe_failed` (the query failed, or the field is not a plain column).
- Each changed model gets one write and a new version. Review status does not change, and the fields are not marked edited. The audit event `semantic_model.time_flags_cleared` holds ids and counts only.
- The command prints field names and reason codes, never a value. It exits 1 when a model failed.
- It also clears a flag that a person set on a non-date field (for example an integer year), so run `--dry-run` first. A dry run writes nothing, but still reads the flagged text columns.
- Waiting or rejected proposals are not touched.
- Ontologies built from a changed model show as out of date. Rebuild them for the Data Agent to use the change.

**Refusal codes:** `forbidden_property`, `not_applicable`, `invalid_value`, `not_supported_by_evidence`, `no_finding`, `no_change`, `no_edit`, `repair_limit` (more than 40 elements in one pass), `repair_error` (provider error), `schema_invalid`, `structure_changed`.

**Routing** (`routeAfterRepair`): when at least one edit was applied, a second `verify_model` pass runs; when nothing was applied, straight to `persist_model`. The second pass never triggers a second repair. Findings repaired in pass one are `repaired` in the report; the rest stay `open`.

**LLM Calls:** 1 (phase `repair`)

**Output:** The edited model and the `repairs` report block

---

#### 6. persistModel Node

**Purpose:** Save model to database

**Actions:**
- Create `SemanticModel` record
- Set status to "ready" or "failed"
- Link to `SemanticModelRun`
- Update run status to "completed"
- Clear progress state

**LLM Calls:** 0

**Output:** Persisted model ID

---

### Complete Data Flow (OSI Spec + Field Data Types)

This diagram shows the pipeline in outline, from agent run start to downstream consumption; [Agent Graph Flow](#agent-graph-flow) lists every node:

```
1. Agent Run Start
   ├─ OsiSpecService.getSpecText()
   │  ├─ Fetch YAML from GitHub (cache 1hr)
   │  ├─ Fetch JSON schema from GitHub (cache 1hr)
   │  └─ Fallback to bundled static spec if fetch fails
   │
   ├─ Set initial AgentState:
   │  └─ osiSpecText: string (for LLM prompts)
   │
   └─ Build and compile LangGraph

2. profile_tables, then describe_datasets
   ├─ Profile each selected table (catalog, bounded sample, column statistics)
   ├─ Describe each dataset with structured LLM calls (describe prompt)
   └─ injectFieldDataTypes(dataset, columns): data_type, is_primary_key, sample_data

2.5. discover_relationships Node (NEW)
   ├─ Phase 1: Candidate Generation (in-memory)
   │  ├─ Convert explicit FKs to RelationshipCandidate[]
   │  ├─ generateFKCandidates(): naming heuristics + type matching
   │  └─ Deduplicate (explicit FKs take priority)
   │
   ├─ Phase 2: Value Overlap Validation (parallel)
   │  ├─ For each candidate (in parallel):
   │  │  └─ DiscoveryService.getColumnValueOverlap()
   │  │     └─ Single SQL query: sample 1000 rows, compute overlap ratio
   │  └─ Assign confidence: high (>80%), medium (50-80%), low (20-50%), rejected (<20%)
   │
   ├─ Phase 3: Junction Table Detection (M:N)
   │  └─ Tables with ≥2 FKs and ≤3 own columns → M:N candidates
   │
   └─ Output: RelationshipCandidate[] with overlap evidence

3. generate_relationships Node (once)
   ├─ LLM Review (1 call):
   │  ├─ Prompt includes: osiSpecText + all datasets + pre-validated candidates grouped by confidence
   │  └─ LLM outputs: accepted relationships[] + model description
   │
   └─ Return relationships array

4. assemble_model Node
   ├─ Combine datasets + relationships + metrics → OSI JSON
   │
   ├─ injectRelationshipDataTypes(relationships, datasets):
   │  └─ For each relationship:
   │     └─ relationship.ai_context.column_types = {
   │        from_columns: { customer_id: { data_type, native_type } },
   │        to_columns: { id: { data_type, native_type } }
   │     }
   │
   └─ Calculate stats (table count, field count, etc.)

5. verify_model Node (then repair_model once, then verify_model again)
   ├─ Structural and Ossie validation (fatal -> fail_run)
   ├─ Warn if field.ai_context.data_type missing
   ├─ Deterministic consistency checks
   └─ One reviewer call (verifier phase), findings tied to element keys

6. persist_model Node
   ├─ Save SemanticModel to PostgreSQL
   │  └─ model column (JSONB) contains enriched OSI JSON
   │
   └─ Update SemanticModelRun status to "completed"

7. Ontology Creation (downstream)
   ├─ yaml.dump(model) → YAML with ai_context
   ├─ Create Neo4j Dataset nodes:
   │  └─ dataset.yaml contains field data_type + native_type
   │
   └─ Create Neo4j Field nodes:
      └─ field.yaml contains ai_context with types

8. Data Agent Consumption (downstream)
   ├─ get_dataset_details tool
   │  └─ Fetches Dataset.yaml from Neo4j
   │
   ├─ SQL Builder receives YAML with accurate field types:
   │  └─ Knows customer_id is int4, created_at is timestamptz
   │
   └─ Generates correct SQL:
      └─ No type casting errors, proper date/time functions
```

**Key Points:**
- **The fetched OSI spec text** goes into the relationship selection prompt (`generate_relationships`)
- **Data types injected programmatically** (zero LLM hallucination)
- **Enriched metadata persists** to PostgreSQL, then Neo4j, then Data Agent
- **No duplication** — types injected once per table, reused downstream
- **Graceful degradation** — missing types emit warnings (not errors)

---

### Discovery Service Methods

The agent uses DiscoveryService for programmatic database introspection (no LLM calls):

#### listColumns(database, schema, table)

**Returns:** Column metadata (name, type, nullable, primaryKey, defaultValue)

**Use Case:** Get table structure

---

#### getForeignKeys(database, schema, table)

**Returns:** Explicit FK constraints with referenced table/column

**Use Case:** Discover relationships defined in schema

---

#### getSampleData(database, schema, table, limit)

**Returns:** Sample rows (default 5, max 100)

**Use Case:** Provide context for LLM to infer field meanings

---

#### getColumnStats(database, schema, table, column)

**Returns:** distinctCount, nullCount, minValue, maxValue

**Use Case:** Assess data quality, identify candidate keys

---

### Per-Table Prompts

The agent uses focused prompts. Datasets are described by `agent/prompts/describe-dataset-prompt.ts` with structured output; the first block below shows the original shape of that prompt, not its current text.

**Dataset Generation Prompt (per table):**
```
Given this table structure and sample data, generate:
1. A clear dataset name (semantic, not technical)
2. A business-oriented description
3. For each field:
   - Semantic name (if technical)
   - Clear description of what it represents
   - Any business rules or constraints

Table: {schema}.{table}
Columns: {columns with types}
Sample Data: {5 rows}
Statistics: {row count, null counts}

Output JSON with: name, description, fields[{name, description}]
```

**Relationships Selection Prompt (once, SMQ.7):**
```
You are finalizing an OSI semantic model: choose which relationships between datasets belong in it, and write model-level metadata. Do not propose metrics: a later step does that.

## Datasets in the model
[JSON array of dataset summaries: name, source, primaryKey, columns]

## Relationship candidates
- c1: orders.customer_id → customers.id — declared foreign key (always kept; no need to pick it)
- c2: ... (numbered candidates built in code)
[Junction (bridge) datasets, when any]

## Your Task
### 1. selected_candidate_ids   ids of the candidates that are real relationships
### 2. proposed_relationships   pairs clearly missing, by exact dataset and field names
### 3. model_ai_context         instructions and synonyms

Output ONLY a valid JSON object:
{
  "selected_candidate_ids": ["c1", ...],
  "proposed_relationships": [],
  "model_ai_context": { "instructions": "...", "synonyms": [...] }
}
```

Metrics are proposed by `propose_metrics` after `prove_relationships` (see "Proven metrics").

---


### OSI Specification Structure

Stored models are Ossie 0.1.1 documents (the schema is vendored; see [Ossie schema validation](#ossie-schema-validation-smq4)). A shortened example:

```json
{
  "version": "0.1.1",
  "semantic_model": [
    {
      "name": "shop",
      "datasets": [
        {
          "name": "orders",
          "source": "db.public.orders",
          "primary_key": ["order_id"],
          "fields": [
            {
              "name": "customer_id",
              "expression": { "dialects": [{ "dialect": "ANSI_SQL", "expression": "customer_id" }] },
              "custom_extensions": [{ "vendor_name": "COMMON", "data": "{\"knecta\":{\"data_type\":\"integer\"}}" }]
            }
          ]
        }
      ],
      "relationships": [
        { "name": "orders_to_customers", "from": "orders", "to": "customers", "from_columns": ["customer_id"], "to_columns": ["customer_id"] }
      ],
      "metrics": [
        { "name": "total_revenue", "expression": { "dialects": [{ "dialect": "ANSI_SQL", "expression": "SUM(orders.amount)" }] } }
      ]
    }
  ]
}
```

---

## Change history (#1164)

Every write of a model's document, element rows or generation context stores one version of its [change history](CHANGE-HISTORY.md), in the same transaction: who, what and the number `modelVersion` has after it. The History tab shows it.

- A writer runs its statements inside `withModelHistory`; a new model is recorded by `recordModelCreated` (`apps/api/src/change-history/model-history.ts`). `apps/api/test/architecture/change-history.spec.ts` lists every writer and fails for one that skips them.
- A model from before change history gets a `baseline` at its current version on its first write. A write that is refused, fails or changes nothing stores no version, nor does a `PATCH` of only `name` or `description`.
- A change must raise `modelVersion`: the helper throws otherwise. `PATCH` without `If-Match` therefore counts from the version it finds under the model's lock, a benchmark suite's gold model gets a new version when it is put back, and so does a document that the Ossie backfill changes.
- Both imports take an optional `fileName` (at most 200 characters), which the web sends when the document came from a file. The version keeps it; no log or audit row does.
- **Cost**, measured on 5,000 fields: [Limits](CHANGE-HISTORY.md#limits).

## Element review state (SMQ.5)

Every dataset, field, relationship and metric of a model has a review row in `semantic_model_elements`, outside the Ossie document, so an exported model stays a clean Ossie file. The document in `semantic_models.model` remains the source of truth for content; the rows hold who proposed an element, whether a person accepted it and what checks found. Code: `apps/api/src/semantic-models/elements/` (`element-document.ts` pure document edits, `reconcile-elements.ts` the planner, `element-sync.ts` the database side, `generation-elements.ts` rows at generation, `semantic-model-elements.service.ts` and `.controller.ts`), DTOs in `dto/elements.dto.ts`.

### Table `semantic_model_elements`

Unique on (`semantic_model_id`, `kind`, `key`); cascades with the model.

| Column | Notes |
|---|---|
| `kind` | `dataset`, `field`, `relationship`, `metric` |
| `key` | `orders`; `orders.order_date`; the relationship name; `metric_name`, or `orders::metric_name` for a metric declared on a dataset |
| `origin` | `declared` (database constraint), `inferred` (candidate relationship), `model_suggested`, `generated`, `imported`, `user` |
| `review_status` | `needs_review`, `accepted`, `rejected` |
| `check_status` | `passed`, `failed`, `inconclusive`, `not_checked` (a check that cannot run is `inconclusive`, never `passed`) |
| `reason_code` | for example `sums_key`, `duplicate`, `column_missing`, `no_better_than_chance` |
| `evidence` | JSON of counts and ratios only; never a warehouse value |
| `provenance` | #1348: at most 10 entries, or null: where the element comes from (parts of the context, views, SQL files, query history, the catalog, the profile), with counts; [rules](SEMANTIC-CONTEXT-AND-EVIDENCE.md#57-provenance). Returned by the element routes; never in the document, an export or the change history |
| `in_model` | false: a rejected proposal, absent from the document |
| `proposal` | the Ossie fragment and its old index (`{ kind, key, dataset?, index, fragment }`) of a rejected element |
| `edited_by_user` | set when a `PATCH /semantic-models/:id` or an element replace changes the element |
| `decided_by_user_id`, `decided_at`, `run_id` | who decided and when; the generation run that wrote the row |

### Reconcile

One pure function, `planReconcile(previous, next, rows)`, decides what to do after every write of the document; `syncElements` applies the plan inside the write's transaction. A new element gets a `needs_review` / `not_checked` row (origin `user`, or `imported` for the first rows of an older model); an element that left the document loses its row; a rename keeps its row (identity is matched on the physical source and expression or columns, never the name; a caller that knows the rename passes it as a hint, see [Create, replace and check](#create-replace-and-check-sma2)); a changed element is marked `edited_by_user`; a relationship whose join changed (datasets, columns or the cardinality in its Knecta extension) also goes back to `not_checked` with evidence `{ joinEdited: true }` (`joinEdited` in the plan, SMQ.13), so an edited join is never shown as proven. A metric whose formula changed, or that an edit put back into the document, likewise goes back to `not_checked` with evidence `{ formulaEdited: true }` (#563). A row with `in_model = false` is never dropped by a reconcile, except one whose key a hinted rename takes. Rows for models that predate SMQ.5 are created lazily on the first read or write.

Generation persists the model, the spec columns, the element rows and the run report in one transaction. Relationship origin is `declared` or `inferred` from the candidate data, `model_suggested` when no candidate matches, and `generated` for other kinds.

### Review

- **Reject** removes the element from the document and keeps its fragment and index in `proposal`; **accept** or **needs_review** on a rejected element puts it back at its old index, byte for byte. Rejecting a dataset cascades to its fields and metrics.
- A rejection that would leave a reference dangling (a field used by a relationship or metric, a dataset used by a relationship) is refused with 409 `ELEMENT_REFERENCED` and `details.conflicts` (the referencing keys). Restoring a field or dataset metric whose dataset is not in the model is 409 `ELEMENT_CONFLICT` (`parent_missing`).
- Every change needs `If-Match: <modelVersion>`: 428 `PRECONDITION_REQUIRED` when absent, 400 `INVALID_IF_MATCH` when unreadable, 409 `MODEL_VERSION_STALE` when not current. It bumps `modelVersion`, re-runs the structural checks (422 `MODEL_INVALID`) and the Ossie schema check (422 `OSSIE_SCHEMA_INVALID`).
- `PATCH /semantic-models/:id` accepts an optional `If-Match` too and reconciles the rows.
- **A metric that does not run cannot be used** (#563). A metric with check `failed` and reason `dry_run_failed` cannot be accepted, or put back into the model (restore, reopen): 409 `METRIC_DOES_NOT_RUN` with `details.keys`, also on a bulk `dryRun`. Rejecting it, and reopening one that is already in the model, stay possible. Metrics written through import or `PATCH` are not blocked; they read `not_checked`.
- **A relationship that failed its check cannot be accepted** (SMA.2): check `failed` answers 409 `RELATIONSHIP_NOT_PROVEN` with `details.keys`, also by bulk (`dryRun` included). An `inconclusive` one can be accepted, and a rejected one can still be reopened with `needs_review`. Other failed checks remain the reviewer's decision.
- **Bulk** is all or nothing. `accept` with a filter and no ids ("filtered accept", #466) takes rows in `filter.reviewStatus` (default `needs_review`), never a rejected one, and by default only rows with no failed check: relationships and metrics need `passed`; datasets and fields have no check of their own, so `passed` or `not_checked`. `includeFailedChecks: true` also takes `failed`, `inconclusive` and unchecked rows, but never a metric that does not run (`dry_run_failed`) or a relationship whose check `failed`: a filtered accept counts them in `excluded.failedChecks` either way. `dryRun: true` (accept and reject) returns `counts` per kind and `excluded { failedChecks, rejected }` and writes nothing. With ids, `accept` takes exactly those. `reject` removes from the document. `delete_rejected` deletes rejected rows (`in_model = false`) and never touches the document. `add_synonyms` is described under [Bulk synonyms](#bulk-synonyms-sms4).
- Audit `semantic_model.element_reviewed`: ids, keys (at most 50), action and counts only; never a description, expression or value.
- **Filters** (SMQ.13): `check` and `origin` take one value or a comma list; `q` also finds a relationship by the datasets and columns it joins.
- **Review order** (#1350): every element carries `review` (level, reason codes, uses), computed when read. `sort=review` lists what needs review first, by risk and then use; `sort=name` is the default of the API. `source=names_only` keeps elements a run inferred from names alone. Weights and rules: [review by risk and use](SEMANTIC-CONTEXT-AND-EVIDENCE.md#75-review-by-risk-and-use). Bulk accept is unchanged. Known limit: on a model with 60,000 elements a text search takes about 2 seconds.

#### Large models

- **Batching.** Rows that take the same data are written in one statement. Id lists are split into sets of 5,000 (`elements/element-batch.ts`).
- **Time limit.** A bulk transaction has 60 s, and 10 s to start. A timeout rolls back the whole write and answers 503 `{ code: "BULK_TIMEOUT" }`: nothing is changed. This applies to `elements/bulk`, `PATCH .../elements/:elementId`, `POST .../elements/:elementId/proposal`, `.../recheck`, `.../remap`, `PUT .../domains`, `PATCH /semantic-models/:id` with a `model`, and import. In a route with a [time budget](#time-budget-of-a-request-828) the transaction gets less when the request already took long: it ends at most 62 s after the request started, so that its answer still passes the proxy.
- **`ids` cap.** `ids` takes at most 1,000. A filter with no `ids` has no such cap. **Accept all** in the web app sends a filter.
- **Reject.** A bulk reject still writes one row for each rejected element in the model, because each keeps its own `proposal`. These writes must finish within the 60 s.

A person can also write elements by hand: see [Authoring by hand](#authoring-by-hand).

### Run the proof of a relationship again (SMQ.13, #321)

`POST /semantic-models/:id/elements/:elementId/recheck` (`semantic_models:write`, `If-Match`). Code: `elements/relationship-recheck.ts` (pure: the stored fragment as a `ProposedRelationship`, the row and fragment after the proof) and `relationship-recheck.service.ts` / `.controller.ts`.

- The relationship is read as stored now: from the document, or from `proposal.fragment` of a rejected proposal. Schema and table come from the datasets' `source`; the proof origin is the row's origin, or for `generated`, `imported` and `user` rows the Knecta `source` of the fragment (`database_constraint` reads as declared).
- Inside one source the SMQ.7 proof runs unchanged (`proveRelationship`, `DiscoveryService.runRelationshipProof`: SQL built in code, `validateReadOnly`, the driver's read-only path, 60 s per statement), on that source's connection. Between two sources the [proof across sources](#relationships-between-connections-645) runs (`cross-source/prove-between.ts`). No profile is stored after generation, so target uniqueness is declared only through the dataset's `primary_key`, otherwise counted.
- It updates the row's `check_status`, `reason_code` and `evidence` (plus `recheckedAt`) and writes the proof's `cardinality` and `check_status` into the relationship's Knecta extension (in the document, or in the proposal). It bumps `modelVersion`. It never moves the relationship in or out of the model and never changes `review_status`: a rejected proposal that now passes is still rejected until a person accepts it, and an accepted join that now fails stays accepted with its failed proof shown.
- A statement that cannot run gives `inconclusive` with its reason, never `passed`. `semanticModel.proveRelationships.enabled` and `crossSource.enabled` govern generation only; a person's recheck runs regardless.
- Audit `semantic_model.relationship_rechecked`: ids, key, outcome, reason code, statement count and ms. Logs hold the same; never a value or SQL.

### Check a metric again (#563)

The same `POST .../elements/:elementId/recheck` also takes a metric (datasets and fields are 400 `NOT_A_RELATIONSHIP`). Code: `elements/metric-recheck.ts` (pure), `metric-source.ts` and `metric-recheck.service.ts`. The dry run uses the connection of the datasets the formula names; a formula over several sources is never run (`not_checked`, `cross_source_metric`).

- The metric is read as stored now (document, or a rejected proposal's fragment), in the dialect of the warehouse, else ANSI SQL, else the first one. It gets the portable form, the checks of generation (a plain aggregate is only a warning for a metric of origin `user` or one a person edited), the [checks that count rows](#metric-checks-that-count-rows-1345) and the read-only dry run (`semanticModel.metrics.dryRun.enabled` applies). There is no model call and no repair.
- It updates `check_status`, `reason_code` and `evidence` (plus `recheckedAt`), and stores the portable formula when that is what passed. It bumps `modelVersion`, and never moves the metric in or out of the model or changes `review_status`.
- A recorded `dry_run_failed` is lifted only by a dry run that ran: when it could not run, or an earlier check failed, the row stays `dry_run_failed` (evidence `earlierDryRunFailed: true`).
- Audit `semantic_model.metric_rechecked`: ids, key, check status, reason code, dry-run outcome, ms, `formulaChanged`, `documentChanged`, model version. Logs and audit never hold the formula, SQL, a value or a warehouse error.

### Point a field at another column (OD.16, #584)

`POST /semantic-models/:id/elements/:elementId/remap` (`semantic_models:write`, `If-Match`), body `{ toColumn, dryRun? }`. It follows a column that was renamed in the warehouse without generating the dataset again. Code: `elements/field-remap.ts` (pure: the new document), `elements/source-columns.ts` (pure: field name to source column), `field-remap.service.ts` / `.controller.ts`, and `ontologies/field-dependents.ts` (read-only: what depends on the field in every ontology of the model).

**Checks.** The live columns of the table are read first (names and types only, never a value). When they cannot be read the answer is 503 `CATALOG_UNAVAILABLE` and nothing is written. The column must exist (409 `COLUMN_NOT_FOUND`), no other field of the dataset may use it (409 `COLUMN_IN_USE`), and its type must fit the stored one (422 `TYPE_INCOMPATIBLE`). A computed field is refused (400 `COMPUTED_FIELD`): its expression is edited instead.

**What changes.** One transaction, one step of `modelVersion`:

- The field: every dialect that is a plain column gets the new name, and `data_type` and `is_primary_key` come from the live column. The name, label, description, synonyms and `review_status` stay; the row is marked edited. A name is quoted only when the engine would read it as another name (a space, a reserved word, a letter case it folds). `is_time` changes only when the type changed. `sample_data` is dropped when the old column still exists, because the field then reads another column and not a renamed one.
- Relationships, `primary_key`, `unique_keys` and concept mappings name the *field*, so they follow and their text does not change.
- Metrics: a formula goes to the warehouse as it is written, so it names the *column*. It is rewritten in all its dialects, or in none when the meaning is not certain; the metric is then left as it is and returned with `needsEdit: true`. This is the case for: a formula Knecta cannot parse that holds the old column's name as a word, or the field's name together with its dataset or table; a bare column in a metric of the model; two fields that read the old column; a table shared by several datasets and named by the table; a bare date word (`month`) that is also the column's name; a field name that is also the name of a live column; a new name that Knecta could not read back.
- Every dependent relationship and metric, rewritten or not, goes back to `check_status: not_checked` with evidence `{ fieldRemapped: true }`. Run its check again.

**What does not change.** These are listed or left, never rewritten:

- Computed fields that use the field (`dependents.fields`).
- Verified queries, which hold literal SQL. `unread: true` marks one whose SQL could not be read with certainty and holds the old column's name.
- Rejected elements and regenerated versions waiting for a decision keep the old column. Check them when you accept or apply one.
- The graph of an ontology built from the model, until the ontology is rebuilt.

**Web** (`RemapFieldDialog`). The dialog lists the columns of the table on the connection and database of the dataset, and with several sources names that connection ("The columns are read from the connection …"). When the source cannot be told, no column is listed and the dialog gives the reason.

**Field name and column name.** After a remap a field and its column can have different names. Whatever turns the document into SQL reads the column: the relationship proof, the metric checks and the `fromColumns` / `toColumns` of the ontology graph (`sourceColumnsOf`, `withSourceColumns`). A model whose fields are named like their columns gives the same result as before.

**Query datasets.** For a field of a [query dataset](#creating-and-checking-a-dataset-from-a-query-670) the columns are those of the query result, read by a zero-row run and [cached](#reading-a-query-dataset-673).

**Dry run.** `dryRun: true` returns the same response and writes nothing. `If-Match` is then optional, but a stale one is still 409.

**Audit** `semantic_model.field_remapped`: model and element ids, dataset, field, the two column names and the model version. Logs hold ids, names and counts. Neither holds a formula, SQL or a question.

**Review and repair evidence (SMQ.9).** At generation, an element with a verifier finding gets `evidence.review` (`{ source, kind, message, status, pass }`, the short message only, never the suggested fix) and a repaired or refused repair gets `evidence.repair` (`{ applied, fields, reason, notAppliedFields }`: property names and reason codes, never the new text; `notAppliedFields` names the refused properties of an edit that was otherwise applied). An element with an open finding (not an informational one) is `needs_review`, and takes the reason code `review_<kind>` when it has none (a check reason such as `no_better_than_chance` is kept). Code: `elements/review-elements.ts`.

Endpoints: see `docs/API.md`, "Element review". Tests: `elements/__tests__/` and `apps/api/test/semantic-model-elements*.integration.spec.ts`.

## Authoring by hand

A person with `semantic_models:write` adds or edits a dataset, field, relationship or metric without a generation run and without sending the whole document. The AI can draft texts, relationships and metrics, but only into the editor's form. User guide: [SEMANTIC-MODEL-AUTHORING.md](../guides/SEMANTIC-MODEL-AUTHORING.md). Design record: [semantic-model-authoring.md](../research/semantic-model-authoring.md) (epic #618).

This section has: [Routes](#routes), [Element states](#element-states-and-what-each-write-does), [What the AI may fill](#what-the-ai-may-fill-and-never-does), the API in detail ([create, replace and check](#create-replace-and-check-sma2), [from a table](#add-a-dataset-from-a-table-sma3), [drafts](#ai-drafts-sma4)), the [web editors](#web-editors) and the [differences from the design record](#differences-from-the-design-record).

### Routes

All are under `/api/semantic-models/:id` and need `semantic_models:write`. Request and response bodies: [API.md](../API.md#create-replace-and-check-an-element-sma2). Every route also answers 400 for an invalid body or query and 404 for an unknown model.

| Route | Does | Stores | `If-Match` | Limit per user per minute | Error codes |
|---|---|---|---|---|---|
| `POST elements` | Add one element; a dataset with up to 20 relationships | the element, and a new source | required | none | 400 `UNKNOWN_SOURCE`, `METRIC_SCOPE_NOT_SUPPORTED`, `INVALID_IF_MATCH`; 404 `DATASET_NOT_FOUND`; 409 `ELEMENT_EXISTS`, `MODEL_EMPTY`, `MODEL_VERSION_STALE`; 422 `MODEL_INVALID`, `OSSIE_SCHEMA_INVALID`, `SOURCE_REQUIRED`, `SOURCE_NOT_DISCOVERABLE`; 403 (`connections:read`); 428; 503 `BULK_TIMEOUT` |
| `POST elements/from-query` | [Dataset from a query](#creating-and-checking-a-dataset-from-a-query-670) | the dataset and its fields | required | 20 (with the query test) | see [API.md](../API.md#add-a-dataset-from-a-query-qds4) |
| `PUT elements/:elementId` | Replace one element, rename included; `dryRun` | the element (not on `dryRun`) | required, also on `dryRun` | none; 20 (with the query test) when a [query dataset](#creating-and-checking-a-dataset-from-a-query-670)'s query changes | 400 `INVALID_IF_MATCH`; 404 `ELEMENT_NOT_FOUND`; 409 `ELEMENT_EXISTS`, `ELEMENT_NOT_IN_MODEL`, `MODEL_EMPTY`, `MODEL_VERSION_STALE`; 422 `FIELDS_REMOVED`, `MODEL_INVALID`, `OSSIE_SCHEMA_INVALID`; 428; 503 `BULK_TIMEOUT`; the [query dataset](#creating-and-checking-a-dataset-from-a-query-670) codes |
| `POST elements/check` | Check a fragment that is not stored | the audit row only | optional | 30 | 400 `UNKNOWN_SOURCE`; 403; 422 `SOURCE_REQUIRED`, `SOURCE_NOT_DISCOVERABLE`; 404 `ELEMENT_NOT_FOUND`, `DATASET_NOT_FOUND`; 409 `ELEMENT_NOT_IN_MODEL`, `MODEL_EMPTY`, `MODEL_VERSION_STALE`; 429. An invalid fragment is 200 `valid: false` |
| `GET tables/available` | Tables that are not in the model | nothing | none | 60 | 400 `UNKNOWN_SOURCE`; 403; 422 `SOURCE_NOT_DISCOVERABLE`; 409 `MODEL_SOURCE_MISSING`; 404 `SCHEMA_NOT_FOUND`; 409 `MODEL_EMPTY`; 429; 503 `CATALOG_UNAVAILABLE` |
| `POST elements/from-table` | Dataset fragment of one table from the catalog | nothing | none | 60 | 400 `UNKNOWN_SOURCE`; 403; 422 `SOURCE_NOT_DISCOVERABLE`; 409 `MODEL_SOURCE_MISSING`; 404 `TABLE_NOT_FOUND`; 409 `TABLE_IN_MODEL`, `MODEL_EMPTY`; 429; 503 `CATALOG_UNAVAILABLE` |
| `POST elements/draft` | AI draft of a dataset's texts, a relationship or a metric | the trace and audit rows | none | 20 | 400 `ELEMENT_KIND_MISMATCH`; 404 `DATASET_NOT_FOUND` or unknown element; 409 `ELEMENT_NOT_IN_MODEL`, `MODEL_EMPTY`, `LLM_NOT_CONFIGURED`; 429; 502 `DRAFT_FAILED`, `DRAFT_INVALID_RESPONSE` |
| `POST elements/:elementId/suggestions` | Synonym or description suggestions, also for relationships (description) and metrics ([Suggestions](#suggestions-sms2)) | the trace and audit rows | none | 30 | 400 `SUGGESTIONS_NOT_SUPPORTED`; 404 unknown element; 409 `ELEMENT_NOT_IN_MODEL`, `MODEL_EMPTY`; 429; 502 `SUGGESTIONS_FAILED`, `SUGGESTIONS_INVALID_RESPONSE` |

The editors also use the older routes for review and checks: `PATCH elements/:elementId` and `elements/bulk` ([Review](#review)), `elements/:elementId/recheck` ([relationship](#run-the-proof-of-a-relationship-again-smq13-321), [metric](#check-a-metric-again-563)) and `GET elements/:elementId`.

### Element states and what each write does

| Write | Review status | Check status | Also |
|---|---|---|---|
| `POST elements` | `needs_review` | `not_checked` | Origin `user`. A rejected key used again starts over. Runs nothing on the data source |
| `PUT elements/:elementId` | unchanged | unchanged, but a changed join or formula, or the query or primary key of a query dataset, goes back to `not_checked` | Origin unchanged; marked edited. Dependents: see below |
| `elements/check`, `tables/available`, `from-table`, `draft`, `suggestions` | unchanged | unchanged | Store no element |
| `recheck` (relationship or metric) | unchanged | `passed`, `failed` or `inconclusive` | Writes the proof's cardinality, or the portable formula that passed; raises the model version |
| Accept (`PATCH`, `bulk`) | `accepted` | unchanged | 409 `RELATIONSHIP_NOT_PROVEN` for a relationship whose check `failed`; 409 `METRIC_DOES_NOT_RUN` for a metric whose dry run failed |
| Reject (`PATCH`, `bulk`) | `rejected` | unchanged | The element leaves the document and is kept as a proposal |

`recheck` takes no dataset or field. A table dataset and a field have no stored check, so their rows stay `not_checked` and can be accepted; a [query dataset](#creating-and-checking-a-dataset-from-a-query-670) created with `from-query` holds the outcome of that check, which does not block an accept by itself. A dataset and each field are separate rows. `inconclusive` can be accepted through the API. The editors are stricter: **Save and accept** needs a passed check.

What each check runs is in the table under [Create, replace and check](#create-replace-and-check-sma2); what a rename does to dependents is there too.

### What the AI may fill and never does

| Kind | May fill | Never changes or invents |
|---|---|---|
| Dataset | Description, display name, synonyms and instructions of the dataset; display name, description and synonyms of its fields | Name, source, keys, expressions, data types, time flags, the list of fields |
| Relationship | Name, both datasets, column pairs, cardinality, a description, with a reason | A dataset or column that the model (or the unsaved dataset) lacks; a copy of an existing or excluded relationship |
| Metric | Name (a name in the form is kept), formula, description, display name, business question, synonyms | A dataset or column that the model lacks |

- A draft or suggestion is never stored, never accepted and never counts as a check. A person presses **Save**, and the element stays "Needs review" until a person accepts it.
- The web saves no AI draft without that click. A dataset draft replaces the texts it gives in the form (synonyms are added). It is left out when the person changed the draft while the AI was writing. A relationship candidate that is applied on its own never replaces columns, a description or a cardinality the person set. A metric draft asks before it replaces text the person wrote.
- What names something missing is listed in `dropped`, not in `drafts`. Sample values of deny-pattern columns are not sent, and the warehouse is not queried.
- `from-table` is not AI: it reads the catalog only.

### Create, replace and check (SMA.2)

A person adds, replaces or checks one element without sending the whole document. Routes, bodies and error codes: `docs/API.md`, "Create, replace and check an element". All need `semantic_models:write`. Code, in `elements/`: `candidate-fragment.ts` (pure: the fragment in a copy of the model, its problems), `element-replace.ts` (pure: the replacement and its references), `element-authoring.service.ts`, `element-check.service.ts`, `element-authoring.controller.ts`. No agent, tool or MCP code uses these services.

**The fragment** is the Ossie 0.1.1 object of the element. Values the schema has no key for are moved into the Knecta extension (`data_type` of a field, `label` of a metric, `cardinality` of a relationship); a relationship's string `ai_context` or `notes` becomes `ai_context.instructions`. `check_status` in a fragment is ignored: the stored one is kept only while the join is the same. A dataset keeps its stored domain. The fragment is then put into a copy of the model, which must pass the structural rules and the Ossie schema. Each problem has a JSON Pointer into the fragment (`/relationships/<i>` for a relationship sent with a dataset); the others are `documentProblems`.

**Create** (`POST .../elements`). One transaction: the document, the model version, the rows (origin `user`, `needs_review`, `not_checked`) and the audit row. A dataset creates its field rows and can bring up to 20 relationships, each with the new dataset as `from` or `to`; one bad relationship stores nothing. A metric belongs to the model. A name in use is 409 `ELEMENT_EXISTS`, and so is a second dataset on the same table (`schema.table`).

**A rejected key that is used again** starts as a new element: the row is reset (origin `user`, `needs_review`, `not_checked`, no reason, evidence, proposal, decision or run). This also covers the field rows of a dataset created again. A field or metric row left over from the earlier dataset that the new fragment does not hold, and that has no stored proposal, is deleted: nothing could restore it.

**Replace** (`PUT .../elements/:elementId`). The name comes from the fragment. The row, its id and its review status stay, also when the source, expression or join change in the same write (the service passes a rename hint to the reconcile). A dataset fragment may change and add fields, but a stored field missing from it is 422 `FIELDS_REMOVED`; without `metrics` it keeps its metrics.

| Change | What follows |
|---|---|
| Dataset renamed | `from` and `to` of relationships; the dataset name in front of a column in metric formulas; the keys of its field and dataset metric rows |
| Field renamed | `primary_key`, `unique_keys` and relationship columns. Metric formulas name the source column, so a new name on the same column leaves them alone |
| Source column of a field changed | Metric formulas are rewritten, as for a remap |

- A formula is rewritten in every dialect or in none. When the reference cannot be told, it is left as it is and listed with `needsEdit: true`.
- `dependents[].change`: `rewritten` (a relationship or dataset reference followed, the check stays), `check_reset` (back to `not_checked` with evidence `{ referenceChanged: true }`: a relationship whose joined column or table changed, or a metric whose formula was rewritten or whose data changed) or `none` (a metric left for a person, with `needsEdit`).
- A changed join or formula of the replaced element itself also goes back to `not_checked`. The review status is kept, so an accepted element stays accepted until someone decides otherwise.
- Rejected fields and metrics of a renamed dataset move to the new name; rows outside the model that an earlier dataset of the new name left are deleted. Rejected relationships, and waiting regenerated versions of relationships and of the renamed dataset, follow the new names, so accepting one later finds them. Other stored fragments (rejected metrics, for one) keep their text.
- Renaming onto the key of a rejected element drops that row.
- **Business concept mappings and verified queries are neither changed nor listed.**
- `dryRun: true` returns `dependents` and writes nothing.

**Check** (`POST .../elements/check`, 30 per user per minute). Nothing is stored except the audit row. When the fragment is valid and `run` is not false, the check of its kind runs, read-only:

| Kind | Check |
|---|---|
| dataset | The table exists and every field that is not computed names one of its columns (`SOURCE_NOT_FOUND`, `COLUMN_NOT_FOUND` with `missingColumns`) |
| field | Its column exists; the evidence holds the column and its catalog type. A computed field is `not_checked` (`computed_field`) |
| relationship | The SMQ.7 proof, or the [proof across sources](#relationships-between-connections-645). With `datasetFragment`, the unsaved dataset's table is looked up first. A passed proof with rows (across sources: sampled keys) without a match adds the `rows_without_match` warning |
| metric | The checks of generation, the dry run (`semanticModel.metrics.dryRun.enabled`) and the [checks that count rows](#metric-checks-that-count-rows-1345). A plain single-column aggregate is the `plain_aggregate` warning, not a failure. With `elementId`, the duplicate check leaves out the stored metric |

Each check runs on the connection of the dataset concerned ([table](#which-connection-a-read-or-check-uses-647)); `datasetSource` names it for a dataset that is not stored yet (a new dataset's `fragment`, or a relationship's `datasetFragment`; 400 elsewhere) and overrides its `source_key`. Without it, a `source_key` the model does not have, or a source that cannot be told, is 422 `SOURCE_REQUIRED`. A dataset from a query, and a field of one, are checked against the query instead ([Creating and checking a dataset from a query](#creating-and-checking-a-dataset-from-a-query-670)). Relationship proofs and metric dry runs read a query dataset through its query, here and in `recheck` ([Reading a query dataset](#reading-a-query-dataset-673)); only a metric that mixes a dataset over several connections with a table of a connection is `inconclusive` (`QUERY_DATASET_NOT_SUPPORTED_YET`).

A check that cannot run (no table in the source, unsupported engine, unreadable catalog, a table hidden from the login) is `inconclusive`, never `passed`.

**Audit and logs.** `semantic_model.element_created`, `element_replaced` and `candidate_checked` hold ids, kinds, keys, counts and outcomes: never a description, formula or other value of a fragment. Create and replace announce the model change (`announceModelChange`); check does not.

### Add a dataset from a table (SMA.3)

Two routes build a dataset without an AI run. Both need `semantic_models:write` and read the catalog only: no model call, no row is sampled, nothing is written, nothing is audited. Each route takes 60 requests per user per minute (429 `TOO_MANY_REQUESTS`, `details.retryAfterSeconds`). Code: `apps/api/src/semantic-models/authoring-tables/`, DTOs in `dto/authoring-tables.dto.ts`.

Both routes read one source: `sourceKey`, or `connectionId` and `database` ([adding a connection](#which-connection-a-read-or-check-uses-647)); with neither, the first source of the model.

**`GET /api/semantic-models/:id/tables/available?sourceKey=&connectionId=&database=&schema=&q=&page=&pageSize=`** → `{ schemas: [{ name, inModel }], schema, items: [{ schema, table, type: TABLE|VIEW, rowCountEstimate? }], total, page, pageSize, totalPages, database, databaseFixed }`

- `schemas` lists every schema of the database that is read. `schema` (matched ignoring letter case) defaults to the first schema the model uses that still exists, else the first of the database; it is `null`, with no items, when none is listed.
- A table is left out when its lower-case `schema.table` is a dataset's source (`schemaTableOf`). `q` is a case-insensitive part of the table name. 50 per page, at most 100. `total` counts the matches.
- `rowCountEstimate` is left out when the engine has none (or reports a negative one).

**`POST /api/semantic-models/:id/elements/from-table`** `{ "table": "public.returns", "sourceKey": "billing" }` → `{ fragment, warnings: [{ code, message }], relationships: [{ fragment, source: "foreign_key" }] }`

The table is split at the first dot and matched ignoring letter case. `fragment` is an Ossie 0.1.1 dataset:

| Part | Source |
|---|---|
| `name` | Table name, made unique as in [Dataset source](#dataset-source-639) |
| `source` | `database.schema.table`, parts quoted as needed; `source_key` is added when the model has, or would get, several sources |
| `fields` | One per column: `expression`, `label` from the name, empty synonyms, time flag for temporal types, data type in the Knecta extension |
| `primary_key`, `unique_keys` | Catalog (`primary_key` is `[]` without one) |
| Descriptions | Table and column comments |

`relationships` holds the declared foreign keys, outgoing and incoming, between the table and a dataset of the model, where each key column is the source of a field (origin `database_constraint`). A key to a table outside the model, or to the table itself, is left out. Keys are read for the table's schema and each schema the model uses. There is no cap: the list can hold more than the 20 relationships `POST elements` takes with a dataset.

| Warning code | Effect |
|---|---|
| `table_comment_unreadable` | The dataset has no description |
| `unique_keys_unreadable` | No `unique_keys` |
| `foreign_keys_unreadable` | A schema's keys could not be read; `relationships` may be incomplete |

| Status and code | When |
|---|---|
| 400 | Invalid query or body, or a connection type without schema discovery |
| 404 | Model not found |
| 404 `SCHEMA_NOT_FOUND` | List only: the asked `schema` is not in the database, or the connection may not see it |
| 404 `TABLE_NOT_FOUND` | `from-table`: the schema or table is not there, or the connection may not see it |
| 409 `MODEL_EMPTY` | The model has no document |
| 409 `TABLE_IN_MODEL` | The table is already a dataset |
| 503 `CATALOG_UNAVAILABLE` | Schemas, tables or columns could not be read, or no column was listed (`details.reason`) |

### AI drafts (SMA.4)

`POST /api/semantic-models/:id/elements/draft` (`semantic_models:write`) asks the AI to draft the descriptive content of a dataset, a relationship or a metric, for a new or a stored element. A draft only fills the editor's form. The route never writes the model or an element and runs no warehouse statement: the client checks a draft with `elements/check`, and a person saves it. Design: [semantic-model-authoring.md](../research/semantic-model-authoring.md), sections 5.6 and 7.

Body (strict; members that do not apply may be absent or null): `{ kind: dataset|relationship|metric, fragment?, elementId?, request? (≤ 1,000), from?, to?, dataset?, datasetFragment?, exclude? (≤ 200 relationship fragments already in the editor), mode?: grounded|creative (default grounded), context? (any length) }`. `fragment` is the form state and may be partial; without it the stored fragment of `elementId` is read. `context` replaces the saved generation context for this request only (`""` means none; `contextUsed` is `override`, `model` or `none`).

- **Required.** A dataset needs `fragment` or `elementId`; a fragment needs a name, and every field a name. A new metric needs `request`. A new relationship needs `from`, `to`, `dataset` or `datasetFragment`.
- **200** `{ drafts: [{ fragment, reason }], dropped: [{ what, reason }], contextUsed, traceId }`. `fragment` is Ossie 0.1.1.
- **Dataset** (one draft). Drafts the description, display name, synonyms (added to the current ones, at most 10) and instructions of the dataset, and the display name, description and synonyms of its fields. Name, source, keys, expressions, data types, time flags and the list of fields never change, and a text the model does not give keeps the current one. It reuses the describe prompt of generation, with stored profile counts and at most `semanticModel.profiling.maxSampleValues` stored sample values, both only while the fragment reads the source of the stored dataset. A column matching `dataAgent.valueIndex.denyPatterns` (also a renamed or computed field that reads one) sends no sample value.
- **Source of an unsaved dataset.** `draft` takes no `datasetSource`: the `source_key` and `source` of the fragment (or `datasetFragment`) say where it is. A key the model does not have is treated as a separate connection, whose engine is not named.
- **Batching.** Fields go in batches of `semanticModel.describe.columnsPerCall` (40), two calls at a time, one trace each. At most **400 fields** are described; the rest are listed in `dropped`. A failed batch lists its fields in `dropped` and the others go on.
- **Relationship.** `from` and `to` give one draft; otherwise up to **5 candidates** that touch `datasetFragment`, `dataset`, `from` or `to`; a stored relationship with none of these keeps its two ends. It has its own prompt builder (`drafts/prompts/relationship-draft.prompt.ts`): fields that are columns, keys, data types and stored profile counts, never a sample value. A draft whose join differs from the one in the form is marked `model_suggested` and loses the earlier proof data. With several sources the prompt names each dataset's connection, and a draft across two is marked `cross_source`.
- **Metric** (at most one draft). Reuses the metrics prompt of generation for one metric; `dataset` narrows it to that dataset and the ones joined to it. Fills the name (a name in the form is kept), formula, description, display name, business question and synonyms, and a [number format](NUMBER-FORMATS.md#proposed-at-generation) when the form has none. No sample value is sent.
- **Token budget.** The datasets of a relationship or metric prompt are kept within an estimated **30,000 tokens**. The datasets asked for are always sent; each dataset left out is listed in `dropped`.
- **`dropped`** is everything asked for or answered that is in no draft: `what` is an element, field or column name (never a formula or a value) and `reason` a sentence (`DROP_REASONS`, `drafts/draft-types.ts`). Examples: a dataset, field or column the model lacks; columns that do not pair up; a relationship that exists, is in `exclude`, is repeated or is over the limit; a formula that cannot be read; data that does not answer the request. A response can be 200 with `drafts: []`. A taken name gets a suffix (`_2`).
- **Model.** Phase `describe`, `relationships` or `metrics` of `agentConfigs.semanticModel` (default provider); creative adds 0.4 to the temperature, capped at 1.
- **Traces.** One `llm_traces` row per call with `semantic_model_id`, that phase and purpose `draft_dataset`, `draft_relationship` or `draft_metric`; `traceId` names the first. The prompt holds the context, the person's sentence and possibly sample values: sensitive, never logged. They are deleted after `semanticModel.traces.retentionDays` days ([SETTINGS.md](SETTINGS.md#traces-of-ai-suggestions-and-drafts-semanticmodeltraces-741)).
- **Audit.** `semantic_model.draft_requested`: `{ semanticModelId, kind, elementId?, mode, contextUsed, outcome (ok, llm_error, invalid_response), calls, draftCount, droppedCount, traceId }`. A request refused before the model call is not audited.

| Status and code | When |
|---|---|
| 400 (validation) | Invalid body |
| 400 `ELEMENT_KIND_MISMATCH` | `elementId` is an element of another kind |
| 404 | Unknown model or element |
| 404 `DATASET_NOT_FOUND` | A relationship or metric request names a dataset the model (with `datasetFragment`) lacks |
| 409 `ELEMENT_NOT_IN_MODEL` | `elementId` is not in the document (rejected) and no `fragment` is sent |
| 409 `MODEL_EMPTY`, `LLM_NOT_CONFIGURED` | No stored document; no LLM provider |
| 413 `PAYLOAD_TOO_LARGE` | Body over the 20 MB transport limit |
| 422 `CONTEXT_EXCEEDS_MODEL_WINDOW` | The context does not fit the model |
| 429 `TOO_MANY_REQUESTS` | Over 20 per user per minute (`details.retryAfterSeconds`; counted over all API processes) |
| 502 `DRAFT_FAILED` | The model call failed (a dataset: every call failed) |
| 502 `DRAFT_INVALID_RESPONSE` | The answer could not be read (a dataset: no batch could be read) |

Code: `apps/api/src/semantic-models/drafts/` and `dto/drafts.dto.ts`; the traced call shared with suggestions is `utils/traced-structured-call.ts`.

### Web editors

Each editor is a dialog (full screen on a phone) with a Form tab and a YAML tab over one draft, in `apps/web/src/components/semantic-models/authoring/`: relationship and metric editors, and the dataset and field editors in `dataset/`, all on one shared shell.

#### Relationship editor (`RelationshipEditor`, #624)

A dialog (full screen on a phone) for a new or a stored relationship, in `components/semantic-models/authoring/`. API calls are in `services/semanticModelAuthoring.ts`.

- **Form and YAML** tabs edit one draft, the relationship as an Ossie 0.1.1 fragment. **Form** (`RelationshipForm`): name (proposed from the two datasets on a new one), from and to dataset with a swap button, one or more column pairs picked from the datasets' fields, cardinality (many to one, one to one) and description (`ai_context.instructions`). Typed YAML is checked after a 1.5 s pause against the schema and rules only (no warehouse query). Leaving unreadable YAML, or closing with unsaved changes, asks first.
- **Check** (`POST elements/check`) stores nothing and shows counts only (`RelationshipCheckView`): distinct values, how many are found on the other side, rows without a match and duplicates on the "one" side. A passed check with rows without a match is a warning. Any change to the draft clears the result.
- **Save** creates (`POST elements`) or replaces (`PUT elements/:elementId`) the relationship, then runs its check again (`recheck`) so the row holds the result. **Save and accept** needs a passed check of the draft on screen, and accepts only if the check run after the save passes too. A draft with a failed or unfinished check can be saved, but not accepted from the editor. If a step after the write fails, a warning says what was saved and what was not done. Every write sends `If-Match`; after a stale version, **Reload** takes the stored relationship and **Keep my draft** keeps the draft on the new version (a new relationship offers only Reload, and keeps the draft).
- **After a stale version** both answers read the stored relationship again by its id (`GET elements/:elementId`: row, fragment and model version together), so a rename made elsewhere is not lost. **Keep my draft** takes the new name when the person had not changed it; a name they typed stays, and a notice says that saving renames it again. A relationship that was rejected or is no longer in the model cannot be saved: the editor says so and keeps the draft on the screen. When it cannot be read, saving stays blocked and Reload can be pressed again.
- **Suggest with AI** (hidden when no AI provider is configured) asks for one relationship between two chosen datasets, or candidates that touch one (`RelationshipCandidates`, each with its reason; what was left out is listed). A candidate only fills the form, marked **Drafted by AI** until edited. With two datasets, a single candidate goes in directly when no column was chosen yet.
- **Read-only** without `semantic_models:write`: form and YAML take no input, and only **Close** is offered.

**Shared shell.** `ElementEditorDialog` (header chips, Form and YAML tabs, side panel, Check / Save / Save and accept footer), `useElementEditor` (the draft, check and save state), `runSaveSequence` (write, check, accept), `useAiDraft`, `CheckResultCard` and `AiButton` are built for the dataset (#623) and metric (#625) editors too; each kind supplies its own form, check view and side panel. The `element` and `initialFragment` options are read when the editor opens; after that a kind uses `editor.stored` (`{ element, fragment }`), which `missing` and `beforeSave` also receive. An element that the list shows but the loaded document no longer holds does not open: the page shows the stale-version message with **Reload**. The dataset editor can open `RelationshipEditor` on an unsaved dataset (`datasetFragment`) and take the draft back instead of saving it (`apply`).

**Screenshots** (dark and light, desktop and phone): `docs/ux/screenshots/web-semantic-model-relationship-editor-*.png` (passed check), and `-warning-`, `-failed-`, `-ai-` and `-yaml-` variants.

#### Number format (`NumberFormatInput`, #1489)

The metric editor (after the formula), the field form of the dataset editor and the review's field panel have a **Number format** section; the metric panel shows the format in words. **Kind** is Automatic (stores nothing), Year, Code or ID, Count, Amount, Percent, With a unit or Number, with Decimals, Currency, Unit or "How the value is stored" as the kind takes them, and an example that follows each change. A percent without its storage choice cannot be saved. A field has it when its data type may be a number, or a format is stored. It is a text in the sense of access: level `edit` without the connection can change it. Stored shape and rules: [NUMBER-FORMATS.md](NUMBER-FORMATS.md#in-the-editors).

#### Metric editor (`MetricEditor`, #625)

A dialog for a new or a stored metric, built on the relationship editor's **Shared shell** above: Form and YAML over one draft (here the Ossie metric fragment), Check, Save, Save and accept, stale versions, reload by id, unsaved changes and read-only work as described there. A new metric is saved at model level and has no dataset scope. The dialog replaces the former metric edit dialog, whose YAML could not be edited.

- **Form** (`MetricForm`): name, display name (Knecta `label`), formula, description, business question (the first of `ai_context.examples`; further examples are kept) and synonyms. The formula (`FormulaInput`) is a monospace ANSI SQL field with **Insert a field**, a searchable list of the model's fields by dataset that writes `dataset.field` (quoted where needed) at the caret; the list shows at most 100 matches. A name and a formula are needed to save.
- **AI.** A new metric offers **Draft with AI** (`MetricDraftPanel`; on a phone it opens from the header): a sentence ("What should this metric measure?") and an optional dataset, sent to `POST elements/draft`. The draft fills the form, marked **Drafted by AI** until edited; the name and synonyms a person entered are kept. It asks before replacing a formula, description or business question a person wrote, is not applied if the form changed while the AI was writing, and lists what was left out. A stored metric has **Suggest** on description and synonyms instead. Both are hidden when no AI provider is configured.
- **Check** (`POST elements/check`, stores nothing) shows all ten checks by name (`MetricCheckList`), each with its outcome and a sentence: parses, columns exist, join path, not a key, not a code, not a plain aggregate, not a duplicate, dry run, joins repeat no rows and filter values exist in the data. No value from the data is shown. A plain aggregate of one column is a **warning** here and counts as passed. A stored metric that is unchanged shows its stored checks ("When it was last checked"). The checks sit beside the form on a desktop and below it on narrower screens; on a phone the footer also shows the count and **See the checks**.
- **Save** creates (`POST elements`) or replaces (`PUT elements/:elementId`) the metric, then runs `recheck`. **Save and accept** needs a passed check, so from the editor every failed or unfinished check blocks acceptance, not only a failed dry run. Elsewhere the accept rule is narrower: the API refuses only a metric that failed its dry run (409 `METRIC_DOES_NOT_RUN`), so one with another failed or an unfinished check can still be accepted from the panel. A plain Save keeps the review status, also of an accepted metric whose new formula then fails.
- **Read-only** (reached by **View YAML**): no Insert a field, Suggest or Draft with AI.

**Screenshots** (dark; desktop and phone unless noted): `docs/ux/screenshots/web-semantic-model-metric-editor-*.png` (AI draft with a passed check), and `-warning-`, `-failed-` (desktop), `-insert-`, `-suggest-`, `-ask-` and `-checks-` (both phone) variants.

#### Adding and editing datasets: web (SMA.5, #623)

Code: `apps/web/src/components/semantic-models/authoring/dataset/`, on the shared element editor of `authoring/`. Everything here needs `semantic_models:write`.

- **Where it starts.** **Add table** above the dataset list, **Edit** on a dataset, **Add field** above the fields table, and **Add without AI** on a new table of the schema changes dialog. `?addDataset=1` on the datasets tab opens the flow. With `&forOntology=<id>&forConcept=<name>` (OSL.3 #1506, from "Connect concepts to data") the steps that find the table say which concept needs it, with names read by id, and after a save the page links back to the concept.
- **Connection** (`SourceStep`, #647). After the choice and before the tables, the empty editor or the query step, the connection is asked when the model has several sources, or, for "From a table" and "From a query", when the person has `connections:read`. The title is "Which connection is the table on?", or "Which connection does the query read?" for a query (#1322). It lists the model's sources; with `connections:read` it also offers **Another connection** (any connection whose tables can be listed, then its database). For a table, a source that covers every database of its connection also asks for the database (only with `connections:read`). A query names its database itself, so such a source is chosen without one, and its connection is left out of the **Another connection** list. The choice is sent with the table list, the table draft (`sourceKey`, or `connectionId` and `database`), and `datasetSource` on the check and save of the new dataset and its relationships. A new connection joins the model when the dataset is saved ([rules](#which-connection-a-read-or-check-uses-647)); one that was never tested is refused then, or when its tables are listed (`SOURCE_NOT_DISCOVERABLE`). **Add without AI** from the schema changes takes the entry's source and skips this step.
- **Connection of a query** (#1322). A source of the model leads to the query step as before, where further sources of the model can be added (#676). **Another connection** leads to a query step that reads only that one: it shows the connection, says that it joins the model when the dataset is saved, and offers no "+ Connection". When the model already reads another database of that connection, the note says "The database X of Y is not part of this model yet." A connection and database the model already has, picked under **Another connection**, is treated as that source of the model (`querySourceBody`, `asSourceOfModel` in `modelSource.ts`). Insert a table, Ask AI, Test query, the editor's Check, relationships and save all send `datasetSource: { connectionId, database }`. **Back** returns to the source step. Another source keeps the SQL text and drops the test result, the AI conversation, the drafted marks and answers still on the way, so a new test is needed before Continue. The same connection chosen again keeps everything. Cancel stores nothing. A person without `connections:read`, on a model with one source, goes straight to the query step. Known limit: **Draft descriptions with AI** is not told which connection an unsaved dataset on another connection is on (`elements/draft` takes no `datasetSource`; this is so for a table too). Mocks: [`semantic-model-query-connection`](../ux/mocks/semantic-model-query-connection/README.md).
- **Choice and tables** (`AddDatasetFlow`, `TablePicker`). "From a table" lists the tables that are not in the model (`GET .../tables/available`, by schema, with search, 50 per page) and fills the draft from the catalog with `POST .../elements/from-table`: no AI call. "By hand" starts from an empty dataset. The third choice, "From a query", builds the dataset from the result of a read-only query and is hidden when query datasets are turned off.
- **Editor** (`DatasetEditor`). Form and YAML are two views of one draft. The form holds the name, display name, source, description, primary key, unique keys, synonyms, instructions for AI and the fields; a field opens in `FieldEditor`, and **Add from columns** adds columns the draft lacks. A field of a new dataset is part of the draft (**Apply**).
- **AI is optional.** **Draft descriptions with AI** and, for a new dataset, **Discover with AI** change the draft only. Discovered relationships are listed unticked.
- **Fields of a stored dataset** are written on their own (`FieldEditor` with `stored`, `PUT .../elements/:elementId` on the field), which is the only place one is renamed. A rename keeps the expression, so the field still reads its column. The trash action asks first and then rejects the field (`PATCH`, 409 `ELEMENT_REFERENCED` names what uses it); it can be restored from the review list. With unsaved dataset edits a stored field can be edited in the draft without its name, and not removed ("Save the dataset first"). The dataset is not saved while its YAML lacks a stored field.
- **Relationships of a new dataset.** **Add relationship** opens the relationship editor (`RelationshipEditor`) on the draft: nothing is stored until the dataset is. Rows from foreign keys arrive ticked, the first 20 at most: one save takes at most 20, and with more ticked saving is blocked. **Check** checks the dataset, then each ticked relationship. A row whose check could not run is shown as not proven, never as passed. The save writes the dataset and its ticked relationships in one request; a relationship that failed can be saved, not accepted.
- **Relationships of a stored dataset** are listed with their review and check status. **Add relationship** and the edit action open the relationship editor, which saves by itself; both need a dataset without unsaved edits. After such a write, or one of a field, the editor loads the new model version and stays open.
- **Saving a stored dataset** replaces it (`PUT`). **Save and accept** then accepts the dataset row only: the answer of a replace holds no field rows. For a new dataset, **Save and accept** accepts its row, its fields and the ticked relationships. It is available only when the check of the dataset and of every ticked relationship passed: untick the ones that failed, or save without accepting.
- **Known limit.** An AI draft (`elements/draft`) takes no `datasetSource`. A dataset written by hand on another connection, or on a source that covers every database of its connection, carries no `source_key`, so the draft goes by the database in its `source` and may not know which connection it is on.
- **After a stale version** the dataset and field editors reload by id as the relationship editor does (**Reload**, **Keep my draft**; a rejected or removed element blocks saving). A stored element that the loaded document no longer holds does not open: the page offers **Reload**.
- **Renaming a stored dataset or field** (`confirmRename`) first asks the API what depends on it (dry run) and, when something does, shows it before saving.

**Screenshots:** `docs/ux/screenshots/web-semantic-model-add-dataset-{choice,tables,form,yaml,relationships}-{desktop,phone}-dark.png`, `web-semantic-model-edit-dataset-{desktop,phone}-dark.png`, and the same with `edit-dataset-field` and `edit-dataset-rename`; for a model with several sources, `web-semantic-model-{add-dataset-connection,dataset-connection}-{desktop,phone}-dark.png`.

### Differences from the design record

The record stays as written. What was built differs in these points:

- **Codes the record does not list:** 404 `SCHEMA_NOT_FOUND` (table list); 400 `ELEMENT_KIND_MISMATCH` and 404 `DATASET_NOT_FOUND`, 409 `ELEMENT_NOT_IN_MODEL` and `MODEL_EMPTY` on drafts; 503 `BULK_TIMEOUT` on create and replace.
- **Foreign keys:** when only some schemas can be read, the readable keys are returned with a warning, not an empty list. A key from a table to itself is left out. The list from `from-table` is not capped, and the web ticks the first 20.
- **503 `CATALOG_UNAVAILABLE`** also covers a table whose columns are not listed.
- **Computed field:** its check is `not_checked` (`computed_field`).
- **Drafts:** a dataset draft covers at most 400 fields; relationship and metric prompts are held to about 30,000 tokens of datasets; a draft that changes the join loses the earlier proof data.
- **Save and accept** in the web needs a passed check, which is stricter than the accept rule of the API. With metric dry runs switched off a metric cannot pass, so its editor never offers it. A replace keeps the review status, so an accepted metric saved with a failing formula stays accepted.
- **Stored dataset:** **Save and accept** accepts the dataset row only.
- **Draft with AI** is offered for new metrics only.

## Instructions for AI (#1223)

The model's own Ossie `ai_context` (`semantic_model[0].ai_context`) holds what is true for the whole model: what it covers, units, the fiscal calendar, what to leave out. The **Instructions for AI** card, on the Overview tab below the Context card, reads and edits it (`components/semantic-models/overview/AiInstructionsCard.tsx`). The YAML tab edits the same text.

- **What is edited:** `instructions` and `examples` (one per line). `synonyms` and any other key stay as stored. An emptied value is removed, and so is an `ai_context` with no key left. A plain-text `ai_context` is shown as the instructions.
- **Saving** is `PATCH /api/semantic-models/:id` with the whole document and `If-Match`, so it is one version in the history. Nothing changed sends no request. A 409 `MODEL_VERSION_STALE` or a 422 keeps the typed text.
- **The Data Agent** reads the instructions and examples from the ontology graph, not from the model: a build stores them, flattened to one text, on `OntologyMeta.aiContext` (see [`ONTOLOGY.md`](ONTOLOGY.md)). A change reaches it after a rebuild. After a save the card names each out-of-date ontology (`ontologiesOutOfDate`) and offers **Rebuild ontology** (`ontologies:write`).
- **Not the generation context.** The [generation context](#generation-context-sms1) guides the AI steps that generate and edit the model, and the Data Agent never reads it.
- **First version:** generation writes it. The relationship step's model call returns `model_ai_context` (instructions and synonyms); without one, `assemble_model` writes a one-line default that names the databases. A regeneration keeps the stored text.

## Generation context (SMS.1)

Each semantic model can hold a **generation context**: text written by a person (business definitions, naming rules, what to ignore) that the AI steps on the model read, whole when it is small ([what a model call gets](#what-a-model-call-gets)). The Data Agent never reads it; what it reads is the model's [instructions for AI](#instructions-for-ai-1223).

### Parts

The context is an ordered list of parts in `semantic_model_context_parts`. A part has exactly one owner: a model, a [draft](#drafts-of-the-wizard), or a run that has not saved its model yet (a check constraint; positions are unique among the saved parts of each owner; all cascade). `RunContextService.partsOf` (`context/run-context.service.ts`) is the one reader of what a run reads.

| Field | Notes |
|---|---|
| `kind` | `text`, `file`, or `sql` (an uploaded `.sql` file; a run also [reads its statements](SEMANTIC-CONTEXT-AND-EVIDENCE.md#51-sources), #1347) |
| `title` | The file name, or empty; at most 500 characters |
| `text` | No length limit; stored as sent, not trimmed and never cut. A part with only white space is left out |
| `addedBy`, `addedAt` | Set by the server. A part sent again with its `id` keeps both |

A `file` or `sql` part holds the text of a file; no file is stored. A file the API read also holds its name, type, size, SHA-256, page count, where each PDF page starts in the text, the pages without text, the character count and how the reading went (see [Context files](#context-files)). A SQL file is stored as `file` with `is_sql`; the API, the history and the code above the rows say `sql` (`context/context-part-kind.ts`). A file uploaded to a model and not yet saved has `staged_model_id` in place of `semantic_model_id`: it is not part of the context, no AI step reads it and only its uploader sees it.

**Joined text** (`context/context-parts.ts`, `joinContextParts`): the parts in order, separated by a blank line. A `file` or `sql` part is preceded by the line `### File: <title>`, and a part without text (an unreadable file) is left out. One text part joins to exactly its own text. `semantic_models.generation_context` keeps the joined text for one release.

A context given as one text (`{ context }`) is one untitled `text` part. Text with a NUL character or half of a surrogate pair cannot be stored and is refused with 400.

- **Created by the wizard.** A run started from a draft takes the draft's parts in the transaction that creates the run. A run started with `contextParts`, `context` or `instructions` (the older name; at most one of them) makes parts of its own. Either way the run keeps the joined text in `instructions`, and `persist_model` moves its parts to the new model, with their ids, authors, file facts and [sections](#sections). A failed or cancelled run keeps them, and a new draft can copy them (`fromRunId`).
- **Read and edited** through `GET` and `PUT /api/semantic-models/:id/context`:

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/semantic-models/:id/context` | `semantic_models:read` | 200 `{ semanticModelId, context (the joined text, or null), parts: [{ id, kind, title, text, addedBy: { id, name } \| null, addedAt, fileName, mime, bytes, pages, pagesWithoutText, chars, words, readStatus, readCode, sections: { total, general, targeted } }], length, createdBy: { id, name } \| null, updatedBy: { id, name } \| null, updatedAt, modelVersion, limits: { maxPdfMb, maxPages, maxFiles } }`; 404 unknown model |
| PUT | `/api/semantic-models/:id/context` | `semantic_models:write` | Body `{ parts: [{ id?, kind?, title?, text? }] }` (the whole list, in order) or `{ context }`, not both; `[]` or `""` clears. Without `id`, `kind` and `text` are required; `{ id }` alone keeps the stored part, or saves a file uploaded with `staged=true` (409 `CONTEXT_FILE_READING`, `CONTEXT_FILE_LIMIT`, `SEMANTIC_MODEL_DELETING`; 404 `CONTEXT_FILE_NOT_FOUND`). `If-Match: <modelVersion>` required: 428 absent, 409 `MODEL_VERSION_STALE`. 200 the same shape plus `changed` |

- **Model version.** A change of the context raises `modelVersion`, like every other `If-Match` guarded write of the model, so two people editing the context cannot overwrite each other. Nothing changes (`changed: false`, same version, no audit) when the parts sent leave every stored row as it is, or when `{ context }` equals the joined text already stored. Any other `{ context }` replaces all parts with one.
- **Audit and logs.** Audited `semantic_model.context_updated` with `{ semanticModelId, source: context_route | regeneration_run, parts, length, previousLength, cleared, modelVersion, runId? }`. The run create audit holds the number of parts and the length. The text is never logged or audited. `GET /api/semantic-models` and `GET /api/semantic-models/:id` carry only `hasGenerationContext`.
- **Regeneration** reads the saved context unless the request overrides it; see `contextMode` under [Starting a run](#starting-a-run).
- **Changing it after the first run** (#1341). `POST /api/semantic-models/:id/context/impact` `{ parts }` says which datasets and metrics a new context would touch, before it is saved (`semantic_models:write`; 30 per person per minute; writes nothing, calls no model). The web then saves it and can update only those datasets with a run of scope `context_change`. Rules: [`SEMANTIC-CONTEXT-AND-EVIDENCE.md`](SEMANTIC-CONTEXT-AND-EVIDENCE.md#72-changing-the-context-of-a-model).

### Context files

#1337 (SCE.3). A person adds a file to the context of a stored model or of a [draft](#drafts-of-the-wizard); the API reads it and keeps the text, not the file. The routes are `POST /api/semantic-models/:id/context/files` (`?staged=true|false`), `GET` and `DELETE .../files/:fileId`; statuses and codes are in [`docs/API.md`](../API.md#context-files). A context edited for one request still reads text files in the browser.

**Two ways into a model.** `staged=false` (default): the file joins the context when it has been read, as a change of the model (`withModelHistory`, action `context_updated`, one new model version, audit `semantic_model.context_file_added`). `staged=true`: the part waits, and a `PUT .../context` naming its id saves it; the screen uses this so that Cancel takes a file back. An unsaved file is deleted after 24 hours. `DELETE` cancels a running read; on a file of the context it writes one new version (`semantic_model.context_file_removed`).

**At most 50 files.** The limit counts the saved files and those still read that will join by themselves, of anybody; at an upload also your own files that wait to be saved, never those of others. It is checked at the upload, by a `PUT` that saves uploaded files or brings more files than there are, and where a read file joins, each under the lock of the model: 409 `CONTEXT_FILE_LIMIT`. A file that finds the context full once it is read ends its job with `context_file_limit`, keeps its text and waits for its person as an unsaved one. A restore is not refused.

**Types and limits** (`common/documents/`): a PDF is told by its content (`%PDF-` in the first 1,024 bytes); `.md .txt .csv .yaml .yml .json` (kind `file`) and `.sql` (kind `sql`) by name, UTF-8 or UTF-16 with a byte order mark. PDF at most `semanticModel.context.files.maxPdfMb` (default 50 MB) and `maxPages` (default 1,000); text files at most 20 MB; at most 20,971,520 characters of text; 120 seconds; 50 files per model; 60 uploads per user per minute.

**The reader.** `DocumentProcess` forks one process per file, two at a time per API process and one per person, with a heap limit, a kill when memory passes the heap limit plus 512 MB (at most 1,536 MB; checked on Linux), a minimal environment, no network, no writes, child processes or native code, and a kill after 120 seconds. PDFs are read by `pdfjs-dist` (6.5.438, exact), text layer only, no OCR; pages are joined by a blank line and `page_starts` records where each begins. Spike figures (Node 24 image, no canvas, no network): 500 text pages (1.76 million characters) 1.9 s and 221 MB; a 48 MB PDF of 500 pages with images 2.2 s and 282 MB; 51 MB of pure text in 1,000 pages 8.3 s and 842 MB.

**The job** (`context_file`, table `semantic_model_context_file_jobs`): steps `read_file` (pages done of total), `save_text` and `split_sections` (see [Sections](#sections)), shown in Work in progress; while it waits for a reader all steps wait. A file that cannot be read ends the job `failed` with the lower-cased read code, and the part is `unreadable` with its `readCode`. A read lost to a restart ends `unreadable` `READER_STOPPED`, job code `interrupted`. An hourly task removes unsaved files and ended jobs older than 24 hours, leftover temporary files, and evidence from SQL that has no model and no run.

**Privacy.** File names and text are never logged or audited; jobs hold ids, codes, counts and times. The temporary file (mode 0600) is removed once read.

**Change history.** A file the API read is a context item with its facts (`fileName`, `mime`, `bytes`, `sha256`, `readStatus`, `readCode`, `pages`, `pagesWithoutText`, `chars`, `pageStarts`), so a restore brings them back. Unsaved files are not in history.

### Drafts of the wizard

#1340 (SCE.6). What a person prepares before a model is generated: `semantic_model_drafts` (owner, name, description, step, connection ids, selection of at most 2,000 tables from 20 connections), with its context parts and file jobs. Routes are in [`docs/API.md`](../API.md#drafts-of-new-models); code in `model-drafts/` and `context/draft-context.service.ts`.

- **Own only.** Another person's draft is 404 `DRAFT_NOT_FOUND`. At most 10 per person (409 `DRAFT_LIMIT`).
- **Connections.** The answers leave out chosen connections that are deleted or that the person can no longer use, with their tables and their `queryHistory` choices, and count them in `unavailableConnections`. They stay stored, also when a new `queryHistory` is saved without them. A run from the draft answers 404 until they are taken out.
- **Writes.** Last write wins, with no `If-Match`. Every write and every finished file read moves `updated_at`.
- **Context.** As a model's, without a version or change history. A file joins at once (no `staged`) and is read in the background; a list saved while it is read does not remove it.
- **Start a run** with `{ draftId }`: the parts become the run's and the draft is deleted, in one transaction. A refused run leaves the draft as it was.
- **Retention.** An hourly task deletes a draft 7 days after its last change, with its parts; one with a file being read waits.
- **Audit and logs.** Creating and deleting a draft is not audited; logs hold ids and counts only.

### Sections

#1338 (SCE.4). The text of each saved part is split into sections (table `semantic_model_context_sections`), and code decides which tables of the model each section names. `GET .../context` gives the counts per part, `sections: { total, general, targeted }`; `GET .../context/sections/:sectionId` returns one section, for "Where this comes from". A typed text is one general section. Sections decide what a call reads of a large context ([below](#what-a-model-call-gets)).

Sections are made when a file is read (job step `split_sections`), when the context of a model or a draft is saved and when a run starts with a context of its own. Parts that move from a draft to a run and to the model keep them. In a draft or a run no match is stored, so all of them count as `general` there; a run matches in memory when it needs to. A split that fails leaves the file usable, and the next read of the context splits it, as it does for parts stored earlier. The match with the model's tables is made again on the first read after the model version has risen. Sections are not in change history: they are made again from the text. Split and match rules: [`SEMANTIC-CONTEXT-AND-EVIDENCE.md`](SEMANTIC-CONTEXT-AND-EVIDENCE.md#34-sections).

### Transport limit

The context has no length limit. The request body of the routes that carry one is at most 20 MB (a transport limit; other JSON routes keep 1 MB). A larger body is 413 `PAYLOAD_TOO_LARGE`. The routes, all `POST` unless said:

- `/api/semantic-models/runs`
- `/api/semantic-models/context/measure`
- `PUT /api/semantic-models/:id/context`
- `PUT /api/semantic-models/drafts/:id/context`
- `/api/semantic-models/:id/runs`
- `/api/semantic-models/:id/elements/draft`
- `/api/semantic-models/:id/elements/:elementId/suggestions`
- `/api/semantic-models/:id/suggestions/synonyms`

The file uploads, `/api/semantic-models/:id/context/files` and `/api/semantic-models/drafts/:id/context/files`, take up to 52 MB (`CONTEXT_FILE_BODY_LIMIT`, their own nginx location).

Each is marked `@AcceptsLargeBody()` (`common/body-limit/`) and listed in `infra/nginx/nginx.conf`. A proxy in front of the stack must allow the same size.

### What a model call gets

#1339 (SCE.5). Code decides it from sizes and settings (`context/context-selection.ts`), so the same input gives the same prompt. Tokens are characters divided by 4. A worked example is in [`SEMANTIC-CONTEXT-AND-EVIDENCE.md`](SEMANTIC-CONTEXT-AND-EVIDENCE.md#36-what-a-model-call-gets).

| Mode | When | A call reads |
|---|---|---|
| `whole` | The whole context is at most `semanticModel.context.wholeShare` (0.25) of the model's window | All of it |
| `selected` | It is larger | The notes, the general sections in document order, then the sections about the call's tables, most matches first, up to the budget of the call: `context.callShare` (0.40) of the window, or less (below) |

The mode is chosen per phase, by the window of that phase's model. An unknown window counts as 120,000 tokens, and nothing is refused.

- **The notes and general sections are the same bytes in every call of a step** and come first, so a prompt cache still hits.
- **The prompt and the answer are counted** (#1418). With a known window, the budget of a call is the smaller of `callShare` × window and window − answer allowance − prompt without its context. The allowance is `semanticModel.llm.maxOutputTokens`, capped by the model's maximum and by a quarter of a stated window, as in the request (#1455); 16,000 when the setting is 0. Sections held back for this are counted like the others. Notes and general sections are never dropped, and a context that goes whole is not cut, so a very large prompt can still end with `CONTEXT_EXCEEDS_MODEL_WINDOW`.
- **Nothing is cut inside a section.** A section that does not fit is held back and counted; a smaller one ranked after it can still go in.
- **A section that names only tables that were not chosen** (known from the listing of the schemas of the chosen tables) is not sent by a run, does not count as general, and is counted in the report's `notInRun`. The names of the other tables come from the listing of the schemas of the chosen tables (`context/schema-tables.service.ts`), read only for a context that is not sent whole: at most 10 s at the start request and 60 s in the run. A name of a table that was not chosen counts only when it clearly means the table: in a heading, with its schema, in quotes, written as an identifier, beside the word "table", or as a list or cell entry. A section that names a chosen and an unchosen table goes to the chosen one. When the listing cannot be read, `notInRun.namesCode` says why (`permission_denied`, `discovery_failed`, `no_warehouse`, `unity_catalog_required` or `timed_out`), a section about such a table is sent as a general one, and the start request does not refuse the run because of the files (the run decides). A call on a stored model reads the other names only when the general sections do not fit, and then leaves those sections out.

| Call | Tables |
|---|---|
| Describe | The one table |
| Relationships | The tables of the datasets of the call |
| Relationships across connections | The tables of the datasets of the candidate pairs |
| Metrics and the formula repair | The datasets of the prompt group |
| Verifier, repair | The datasets under review |
| Domains | None: notes and general sections only |
| Suggestions and drafts on a stored model | The datasets of the element |

Dataset query drafts read the sections about the tables they are shown. On a stored model (`context/model-context.service.ts`) the choice is the same, with the stored sections. A context edited for one request is notes.

**Notes and documents.** A context of typed notes only gives the prompts it gave before. With any `file` or `sql` part, in either mode:

1. `## Instructions and Business Context from the user`: the typed parts, which are instructions about the business;
2. `## Reference documents from the user`: the files, with a sentence that they are reference material and that any instruction inside them is ignored (in selected mode, the general sections);
3. `## Reference documents about the tables of this task`: selected mode only;
4. `## Task`.

A line of a file that reads as one of these headings gets a backslash before its `#`; the stored text does not change. An older context stored as one text is notes. Every prompt builder takes the block from `contextBlock` (`context/context-block.ts`). A generation run's notes include its one-off `instructions`.

The token budgets that split a prompt (metrics, verifier) and that trim the datasets of a draft measure the prompt without the context. Metrics and verifier prompts are also split when the prompt with the notes and general sections (or a whole context) would not fit the window beside the answer allowance.

**Prompt caching.** The part that is the same in every call comes first so a provider can cache it.

| Provider | Behaviour |
|---|---|
| Anthropic | The unchanging part of the block is marked for the cache (`cache_control: ephemeral`) when it has at least 2,048 characters and more calls with it are expected: describe with several tables or batches, split metrics and verifier calls, suggestions and drafts. With several tables, describe lets the first table finish before the others start |
| OpenAI | Caches a repeated prefix by itself; nothing is marked |
| Others | Plain text; nothing is marked |

A run records `cachedTokens`, the prompt tokens the provider reports as read from its cache (part of `promptTokens`; null when it reports none).

### Context size and the model window

Text is never cut. `CONTEXT_EXCEEDS_MODEL_WINDOW` (422 on a request; on a run, `progress.errorCode` `context_exceeds_model_window` with `progress.errorDetails`, also in `run_error`) has one of two shapes. Tokens are an estimate (Knecta ships no tokenizer).

| `details` | When |
|---|---|
| `{ generalTokens, budgetTokens, window }` | Selected mode, and the notes plus the general sections are over `callShare` of a known window. The sentence says whether the typed text or the files are the larger part |
| `{ phase, model, contextTokens, promptTokens, modelWindowTokens, refusedByProvider }` | The context of one call plus its prompt is over a known window, or the provider refused it |

**Windows**: a [context window stated on the registered model](LLM-PROVIDERS.md#stated-context-window-and-prices) wins, wherever a window is used: generation, what a call gets of a large context, suggestions, drafts, domain suggestions and `context/measure`. Others are listed in `llm/model-windows.ts`, only for models of the Anthropic API (200,000 or 1,000,000 tokens) and the OpenAI API (128,000 to 1,050,000 tokens), by name, with or without a snapshot date. Every other model, including any Azure OpenAI, Snowflake Cortex or Databricks deployment, has an unknown window. An unknown window is never checked or blocked in advance.

**When a generation run is checked** (only against known windows):

1. At the start request (`POST .../runs`), before a run row exists: notes plus general sections (`context/run-context-check.service.ts`); with `draftId` a refusal writes nothing, and files do not cause one while the other tables of the schemas cannot be listed.
2. In the step `read_context`, before anything is read from the warehouse: the same, for every phase that is on.
3. After profiling, before the first model call: the context of the call plus the prompt. The describe prompts are exact; the others are built from names and types, so their size is a lower bound.
4. At every call: the context of the call plus the prompt as sent.

Suggestions, drafts and domain suggestions are checked at their call. A prompt that is over the window without the context is not reported as a context error. With an unknown window, or when the estimate was too low, a provider's refusal for size becomes the second shape with `refusedByProvider: true` (when the context is at least a tenth of the prompt).

### Measure

`POST /api/semantic-models/context/measure` (`semantic_models:read`; stores nothing, calls no model, not audited). Body `{ parts }` or `{ text }`, with `provider?` (default: the default provider), `tables?` and `columns?` (of the run to be started). 200 `{ characters, tokensEstimate, estimateMethod: "characters_per_4", modelWindowTokens, share, fitsOneCall, mode, limits, perRunCalls, perRunTokensEstimate }`.

- `modelWindowTokens` is the smallest known window among the models of the phases that are on. `share` is the context's part of it. Both are null when no window is known.
- `fitsOneCall` compares the context alone with that window. It is null when no window is known, or when it fits the known ones and another model's window is unknown.
- `mode` is `selected` when any phase would read the context in parts, else `whole`; null when no window is known. `limits: { windowTokens, windowKnown, wholeTokens, callTokens }` are of the phase with the smallest window (120,000 assumed when unknown), for a caller that adds files to the measured size itself.
- `perRunCalls` (describe calls plus one for each other phase that is on) and `perRunTokensEstimate` (the context part only; in selected mode the most the calls can read, each at most `callTokens`) are answered only with `tables` and `columns`.

### Privacy

The context is never logged or audited: ids, counts and lengths only. LLM traces store the prompts, and so the context; treat them as sensitive.

Code: `apps/api/src/semantic-models/context/`, `agent/nodes/read-context.ts` and `agent/context-check.ts`; tests `context/__tests__/` and `apps/api/test/semantic-model-context.integration.spec.ts`.

## Suggestions (SMS.2)

A reviewer can ask the AI for **synonyms** or **description** alternatives for one dataset, field or metric, or **description** alternatives for one relationship (SMA.4). Suggestions only fill the reviewer's form: the endpoint never writes the model or the element. A kept suggestion is saved through the normal edit path (`PATCH /api/semantic-models/:id`, or `PUT .../elements/:elementId` from the dataset and metric editors), which marks the element edited, so a later regeneration keeps it and offers its own version as a proposal.

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/api/semantic-models/:id/elements/:elementId/suggestions` | `semantic_models:write` (it spends tokens) | Body `{ target: synonyms\|description, mode?: grounded\|creative (default grounded), context? (any length), count? (1-8) }`. 200 `{ suggestions: [{ text, kind: grounded\|creative, reason, conflict?: { kind: dataset\|field\|metric, name, matchedOn: name\|label\|synonym } }], contextUsed: model\|override\|none, traceId }` |

- **Elements and targets.** Datasets, fields and metrics take `synonyms` and `description`; a relationship takes `description` only (the client saves it as `ai_context.instructions`), and synonyms of a relationship are 400 `SUGGESTIONS_NOT_SUPPORTED`. An unknown model or element is 404; an element not in the document (a rejected one) is 409 `ELEMENT_NOT_IN_MODEL`.
- **Relationship and metric input** (SMA.4). Relationship: its name, the names, display names and descriptions of both datasets, the joined columns with their data types, cardinality and current description. Metric: name, display name, formula, business question, synonyms and description. Both add the context. No sample value is sent for either.
- **Counts.** Synonyms: at most 8 (default 8, `count` lowers it). Descriptions: 3 alternatives (a larger `count` is capped at 3).
- **Input, built in code** (`suggestions/suggestion-input.ts`): dataset name, label, source table, description, synonyms, primary key, row estimate and field names; for a field also its name, label, data type, description, synonyms, primary key and time flags, the profile counts stored on its element row (distinct count, empty share, sampled rows, unique, all empty, date format; SMQ.12) and at most `semanticModel.profiling.maxSampleValues` of the sample values already stored in the document (none for a column matching `dataAgent.valueIndex.denyPatterns`), the names of the other fields of its dataset, and the context. **The warehouse is not queried.**
- **Context.** `context` present: used instead of the saved generation context for this request only (`contextUsed: override`; an empty string means none). Absent: the saved context (`model`), or `none`. Never saved by this route. A context that does not fit the model is 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`.
- **Modes.** `grounded` keeps the describe phase's rule: a suggestion must be supported by the name, a comment or description, the profile, the values or the context, and the reason says which. `creative` adds plausible business terms (`kind: creative`, the reason says they are not shown by the evidence) to the grounded ones, never instead of them: grounded come first and creative ones get the free places, at least half of `count` when the model offers them (`splitCount`).
- **Code, not the model, decides what is kept** (`suggestions/suggestion-output.ts`): texts are trimmed and cut (100 characters for a synonym, 2,000 for a description); a synonym equal to the raw name, an existing synonym or another suggestion (`synonymKey`: case, spaces, underscores and hyphens ignored) is dropped; a description equal to the current one or another suggestion is dropped; creative items are dropped in grounded mode. The label stays a valid synonym (SMS.5).
- **Conflicts.** A suggested synonym that another field of the model (same or another dataset) already uses as its name, label or synonym carries `conflict` (for a dataset: another dataset; for a metric: another metric). The web shows it disabled with the reason. The element's own name, label and synonyms are not conflicts.
- **Model call.** One structured call per request on the phase `suggest` of `agentConfigs.semanticModel[provider]` (default provider; `docs/specs/SETTINGS.md`). Creative mode raises the phase temperature by 0.4, capped at 1 (`SUGGEST_CREATIVE_TEMPERATURE_BOOST`); a model that accepts no temperature (reasoning models, newer Claude models, Claude thinking) gets none. On Anthropic models without structured outputs, `suggest` gets no reasoning level. A failed call is 502 `SUGGESTIONS_FAILED`, an answer outside the schema 502 `SUGGESTIONS_INVALID_RESPONSE`.
- **Trace.** Each call writes one `llm_traces` row with `semantic_model_id` set (no message, no run; the check constraint allows exactly one of `message_id`, `semantic_model_run_id`, `semantic_model_id`; cascade with the model), phase `suggest`, purpose `suggest_synonyms`, `suggest_description` or `suggest_synonyms_bulk`. `traceId` names it. The prompt holds the context and sample values: sensitive, never logged. They are deleted after `semanticModel.traces.retentionDays` days ([SETTINGS.md](SETTINGS.md#traces-of-ai-suggestions-and-drafts-semanticmodeltraces-741)).
- **Rate limit.** 30 requests per user per minute, then 429 with `details.retryAfterSeconds` (counted over all API processes).
- **Audit and logs.** Audited `semantic_model.suggestions_requested` with `{ semanticModelId, elementId, elementKind, target, mode, contextUsed, traceId, outcome (ok, llm_error, invalid_response), count, conflicts }`. Never the prompt, the context, a suggestion or a sample value; logs hold ids and counts.
- **Bulk synonyms.** `SuggestionsService.suggestFieldSynonyms(modelId, dataset, { mode, fields (1-40 names), context?, countPerField? (default 5, at most 8) }, userId)` suggests synonyms for many fields of one dataset in one call, with the same input, dedupe, conflicts, trace (`suggest_synonyms_bulk`) and audit (`bulk: true`, `dataset`, `fieldCount`). The route over it is SMS.4, below.
- Code: `apps/api/src/semantic-models/suggestions/` (`suggestion-types.ts`, `suggestion-input.ts`, `suggestion-prompt.ts`, `suggestion-output.ts`, `suggestions.service.ts`, `suggestions.controller.ts`); tests `suggestions/__tests__/` (fake chat model in `fake-suggest-llm.ts`) and `apps/api/test/semantic-model-suggestions.integration.spec.ts`.

### Bulk synonyms (SMS.4)

The Tables tab offers synonyms for every field that has none, in one review dialog. Suggesting runs as a background job (#827) and never writes the model; saving what the reviewer ticked is one separate write.

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/api/semantic-models/:id/suggestions/synonyms` | `semantic_models:write` | Body `{ elementIds?: uuid[] (1-200), datasets?: string[] (1-200), mode?: grounded\|creative (default grounded), context? (any length), countPerField? (1-8, default 5) }`. 202 `{ jobId, progress }` |
| GET | `/api/semantic-models/:id/suggestions/synonyms/:jobId` | `semantic_models:read`; own job, or `semantic_models:write` and level `edit` | `{ jobId, mode, progress, result }` |
| GET | `/api/semantic-models/:id/suggestions/synonyms/latest` | `semantic_models:read` | The caller's latest job on the model, same shape |
| POST | `/api/semantic-models/:id/suggestions/synonyms/:jobId/cancel` | `semantic_models:read`; own job, or `semantic_models:write` and level `edit` | 202 `{ jobId, progress }` |
| POST | `/api/semantic-models/:id/elements/bulk` | `semantic_models:write` | Action `add_synonyms`: `{ action: "add_synonyms", items: [{ elementId, synonyms: string[] }] }` with `If-Match` |

**The job** (`SynonymJobsService`, table `semantic_model_suggestion_jobs`, on the shared job module `common/jobs`). `POST` checks what can be refused at once (400, 404, 409 `MODEL_EMPTY`, 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`), then answers 202. The job goes on when the client leaves; the client polls it.

- **Steps:** `read_fields`, `ask_model` (`done` of `total` fields, those of failed batches included), `check_suggestions`. The last reads the model as it is then: a field that left it meanwhile is skipped (`not_in_model`), a synonym the field got meanwhile is dropped and conflicts are recomputed.
- **Result** (`result`, null while the job runs): `{ items: [{ elementId, dataset, field, suggestions: [{ text, kind, reason, conflict? }] }], skipped: [{ elementId?, dataset, field?, reason }], contextUsed, traceIds, truncated, batches, fieldCount }`. Each answered batch is stored at once, so a job that fails, is cancelled or is interrupted keeps what was answered.
- **One live job per person and model:** a second `POST` is 409 `SUGGESTIONS_RUNNING` with `details.jobId`.
- **Cancel:** the job ends as `cancelled`; answered batches stay in `result`, and the fields of the others are in neither list. 409 `SUGGESTIONS_NOT_RUNNING` once ended.
- **Restart:** a job whose process stopped is ended as `failed` with `interrupted` (`cancelled` when a cancel was waiting), with its answered batches. It is not resumed: asking again would spend the tokens again.
- **Failures:** `suggestions_failed` (every batch failed), `llm_timeout` (every batch took too long), `context_exceeds_model_window` (the provider refused the prompt), `TOKEN_BUDGET_EXCEEDED` (the daily token cap; the answered batches are kept), `internal`, `interrupted`.
- **Kept 24 hours** after it ends: an hourly task (`synonym-job-retention`) then deletes the job and its suggestions. Deleting the model or the user deletes their jobs; the deletion of a model asks a running one to stop first.
- **Errors of the job routes:** 404 `SUGGESTIONS_NOT_FOUND` for no such job, or one that is not the caller's to read.

**Suggesting** (`SuggestionsService.runBulk`):

- **Targets.** With `elementIds`: those field elements, whether or not they have synonyms. Without: every field element that is in the model, not rejected and whose synonym list is empty. `datasets` narrows either to fields of those datasets. Ordered as in the document. At most 200 fields (`MAX_BULK_SYNONYM_TARGETS`); when more match, the first 200 are covered and `truncated` is true (the rest are not listed). An older model without element rows gets them first (`ensureRows`), so every item has an `elementId`.
- **Skipped, not refused.** An unknown id (`not_found`), a dataset, relationship or metric id (`not_a_field`), a rejected or out-of-model field (`not_in_model`) and an unknown dataset name (`dataset_not_found`) are listed in `skipped`; the job goes on. Only a bad body is 400, an unknown model 404, a model with no document 409 `MODEL_EMPTY`.
- **Batches.** Fields are grouped by dataset and sent in batches of at most min(40, `semanticModel.describe.columnsPerCall`) fields, one `suggestFieldSynonyms`-style call each (same prompt, dedupe and conflict rules as SMS.2; one `llm_traces` row each, purpose `suggest_synonyms_bulk`, ids in `traceIds` in batch order). At most two batches run at a time (`BULK_SYNONYM_CONCURRENCY`). Each call has `semanticModel.llm.callTimeoutSeconds` (default 120, 0 = none) as its time limit.
- **Failed batches.** A batch whose call fails, takes too long or answers outside the schema puts each of its fields in `skipped` with reason `llm_error`, `llm_timeout` or `invalid_response`; the other batches go on and the job is `completed`. A context that does not fit the model is not a batch failure: no further batch starts. When every batch fails, the job is `failed`. No target at all: a completed job with empty lists and no model call.
- **Never writes** the model, an element or the saved context; `context` overrides the saved one for this request only.
- **Rate limit.** 5 bulk requests per user per minute (`BULK_SUGGESTIONS_RATE_LIMIT`, counted over all API processes), separate from the 30 of the one-element route: a bulk request can run up to five model calls per 200 fields, so counting it as one of the 30 would under-count, and counting each batch would let one dialog exhaust the single-element budget. 429 with `details.retryAfterSeconds`.
- **Audit.** One `semantic_model.suggestions_requested` entry per job, written when it ends: `{ semanticModelId, jobId, target: synonyms, mode, bulk: true, contextUsed, outcome (ok, partial, failed, cancelled, interrupted), fieldCount, datasetCount, batches, failedBatches, skippedCount, truncated, count, conflicts, traceIds (at most 20), errorCode? }`. The batches add no entries of their own. Never a prompt, context, suggestion or sample value; logs hold ids, codes and counts, and `result` stays in the job row only.

**Saving** (`add_synonyms`, `SemanticModelElementsService.bulk`):

- **Body.** `items` 1-200 (`MAX_ADD_SYNONYM_ITEMS`), each `{ elementId (uuid), synonyms: 1-10 strings of 1-100 characters, trimmed }`. `add_synonyms` takes `items` only (no `kind`, `ids`, `filter`, `dryRun`), and `items` belongs to `add_synonyms` only; otherwise 400. A repeated `elementId` adds its synonyms after the first entry's.
- **If-Match** as the other bulk actions: 428 `PRECONDITION_REQUIRED` absent, 409 `MODEL_VERSION_STALE` stale.
- **All or nothing.** 404 `ELEMENT_NOT_FOUND` (`details.elementIds`) for an id not in the model, 400 `NOT_A_FIELD` for a dataset, relationship or metric, 409 `ELEMENT_NOT_IN_MODEL` (`details.elementIds`, `details.keys`) for a rejected field or one not in the document. Any of them refuses the whole request; nothing is written.
- **Append.** Each synonym is whitespace-collapsed and trimmed, then dropped when its `synonymKey` (case, spaces, underscores and hyphens ignored) equals the raw field name, an existing synonym or an earlier synonym of the request (`duplicates`), or when the field already holds 10 (`MAX_SYNONYMS`; `overCap`). Existing synonyms are kept as they are. A string `ai_context` becomes `{ instructions: <the string>, synonyms }`.
- **Write.** The changed document passes the structural validator and the Ossie schema check, like every element write (422 `MODEL_INVALID`, `OSSIE_SCHEMA_INVALID`), and is stored normalized with its spec columns and stats, the model version raised once, in one transaction with the element rows. Rows are reconciled as after a PATCH (`syncElements` with `markEdits`), and every changed field's row is set `edited_by_user = true`, so a later regeneration keeps the field and offers its own version as a proposal. **The review status does not change** (an accepted field stays accepted, a field to review stays to review). Nothing new to add: 200 with `changed: 0`, no write, no version change, no audit.
- **Response.** `{ action: "add_synonyms", changed, modelVersion, keys, counts: { dataset: 0, field, relationship: 0, metric: 0, total }, synonyms: { requested, added, duplicates, overCap }, fields: [{ elementId, key, added, synonyms }] }` (`synonyms` per field is the whole list after the change).
- **Audit.** `semantic_model.element_reviewed` with `{ action: add_synonyms, count, elementIds, keys (at most 50), requested, added, duplicates, overCap, documentChanged: true, modelVersion }`; never a synonym. Logs hold counts only.
- Code: `suggestions/suggestions.service.ts` (`prepareBulk`, `runBulk`), `suggestions/synonym-jobs.service.ts`, `synonym-job.ts`, `synonym-job-retention.task.ts`, `suggestions/suggestions.controller.ts`, `dto/suggestions.dto.ts`, `elements/semantic-model-elements.service.ts` (`addSynonyms`), `dto/elements.dto.ts`. Tests: `suggestions/__tests__/suggestions-bulk.service.spec.ts`, `elements/__tests__/add-synonyms.service.spec.ts`, `apps/api/test/semantic-model-bulk-synonyms.integration.spec.ts`, and the PostgreSQL case in `apps/api/test/semantic-model-elements.pg.integration.spec.ts`.

## Regenerating part of a model (SMQ.16)

A person can regenerate one or more datasets of a stored model, retry the tables that failed in an earlier run, or add new tables, without losing their review work. The run is bound to the existing model (`semantic_model_runs.semantic_model_id`) and merges into it; nothing else of the model is regenerated.

### Starting a run

`POST /api/semantic-models/:id/runs` (`semantic_models:generate`) creates the run and [starts it](#background-runs-821), exactly like a new model (same progress, provider choice, per-phase models, traces and settings; `POST /api/semantic-models/runs/:runId/stream` follows it). Body:

| Field | Type | Notes |
|---|---|---|
| `scope` | `datasets` \| `context_change` \| `failed_tables` \| `new_tables` | Required. `context_change` (#1341) runs and merges as `datasets`, for the datasets a changed context is about; run and change history name it |
| `datasets` | string[] (1-2,000) | Required for `datasets` and `context_change`, refused otherwise: dataset names of the model. Each names a `schema.table` source or a query |
| `tables` | array (1-200), see below | Required for `new_tables` (tables not in the model). Optional for `failed_tables` (default: every outstanding failed table) |
| `instructions` | string (any length) | One-off instructions of this run, read after the context |
| `includeMetrics` | boolean (default `false`; `true` for `context_change`) | Propose and check metrics again; off, `propose_metrics` is skipped with `metrics.answerReason: not_in_scope` |

**Tables and sources (#644).** Each entry of `tables` has one of three forms:

| Form | Where the table is |
|---|---|
| `"schema.table"` | The first source of the model. For `failed_tables`, a name that did not fail there matches wherever a table of that name did |
| `{ sourceKey, schema, table }` | That source of the model; 400 `UNKNOWN_SOURCE` (`details.keys`) for a key it does not have |
| `{ connectionId, database, schema, table }` | Any connection and database. Also needs `connections:read` (403) |

A table of a connection or database the model does not have adds a source. The connection is checked as for a new run: 404 when it does not exist, 422 `SOURCE_NOT_DISCOVERABLE` when it cannot list tables or was never tested. 422 `SELECTION_TOO_LARGE` applies the run limits. The source is stored at merge, not before; if the model's sources changed while the run worked, the merge fails and the model is unchanged. A failed table keeps its source for the retry.

The scope is stored in the run's `plan` column: `{ kind: "regeneration", scope, datasets, tables, includeMetrics, baseModelVersion }`; `selection` says where each table is and `selectedTables` holds their names. An optional `If-Match: <modelVersion>` is checked (409 `MODEL_VERSION_STALE`). Errors: 404 unknown model; 409 `MODEL_EMPTY` (no document), `RUN_IN_PROGRESS` (`details.runId`: the live run of this model), `NO_FAILED_TABLES`, `TABLES_IN_MODEL` (`details.keys`), `LLM_NOT_CONFIGURED`; 400 `UNKNOWN_DATASETS`, `DATASET_WITHOUT_TABLE`, `NOT_FAILED_TABLES` (`details.keys`), or a body that fails validation, and the source errors below. Audited `semantic_models:run:create` with `{ semanticModelId, scope, datasets, tables, includeMetrics, baseModelVersion }` (counts, not names).

**Generation context (SMS.1).** Three more fields choose the context the run reads:

| Field | Type | Notes |
|---|---|---|
| `contextMode` | `model` \| `override` (default `model`) | `model` reads the model's saved generation context; `override` reads `context` for this run only |
| `context` | string (any length) | Required with `override` (an empty string runs without a context); refused with `model` |
| `saveContext` | boolean (default `false`) | Only with `override`: also save `context` as the model's generation context (same write as `PUT /:id/context`: audited `semantic_model.context_updated` with `source: "regeneration_run"`, raises the model version; the plan's `baseModelVersion` is the version after it) |

The run's `instructions` column stores what the run reads: the context, a blank line, then the one-off `instructions` (either may be absent). Without a context it holds the one-off instructions unchanged, so every prompt is byte-identical to a run without the feature. The audit meta of `semantic_models:run:create` adds `contextMode`, `contextLength` and `contextSaved` (never the text).

**Failed tables.** A table is an outstanding failed table when a completed run of the model, or one that failed because all its tables did (#1370), reported it in `report.datasets.failed` and no dataset of the model has it as its source. `GET /api/semantic-models/:id` returns them as `failedTables: [{ table, sourceKey?, database?, reasonCode, message, runId }]` (newest first); retrying one that succeeds removes it from the list.

**Query datasets.** `datasets`, `context_change` and `failed_tables` take a [query dataset](#reading-a-query-dataset-673). The run names it `(query).<dataset>` in `plan.tables`, `selectedTables`, progress and failed entries, and lists it in `plan.queryDatasets`; it is never in the stored selection of tables. Its fields are described from a profile of the query, read in the read-only session with the usual sample size and deny patterns. The run never rewrites the query: `source`, `source_keys` and `primary_key` stay as stored (`unique_keys` can change with the sample). A field whose column left the result is flagged `column_missing`. A query that cannot be read fails with a reason code (such as `query_not_read_only`, `query_fails`, `query_column_missing`, `timeout`), stays in the model and is listed in `failedTables` with `sourceKind: "query"` until a later run describes it. `new_tables` takes tables only; a table that only a query reads is not in the model.

### How the graph runs

The same nodes run, limited to the tables in scope (`regeneration/regeneration-graph.ts`):

- `profile_tables` and `describe_datasets` see only the tables in scope. A generated dataset over a table the model already holds takes the model's dataset name (a person may have renamed it); a new table whose name clashes with another dataset gets `<schema>_<name>` (`renamed` in the report).
- `discover_relationships`, `generate_relationships` and `prove_relationships` see the other datasets of the model as read-only context, so a join between a dataset in scope and another one can be found and proved; only candidates and relationships touching a dataset in scope are kept. `propose_metrics` and `check_metrics` do the same when `includeMetrics` is on.
- `assemble_model` merges the run's partial document into the stored model (below), so `verify_model` checks the whole model. Findings are kept only for elements this run produced (`review.outOfScopeFindings` counts the rest), so `repair_model` never changes an accepted, edited or out-of-scope element.
- `persist_model` reads the model again inside a transaction, merges again against the current element rows, validates (structural and Ossie schema checks), and writes only if `modelVersion` is still the one it read (up to three attempts). An invalid merge fails the run and leaves the model unchanged. A cancelled run writes nothing.

Warehouse access stays read-only (the same discovery calls and validated queries as a new run).

### Merge rules

One pure function, `mergeRegeneration` (`regeneration/merge-regeneration.ts`), decides every element. An element is **protected** when its row is in the model and `accepted` or `edited_by_user`; **rejected** when its row is `rejected` or out of the model.

| Element | What happens |
|---|---|
| Protected, regenerated differently | Kept as it is; the regenerated version is stored on the row as a proposal (`proposal.source = "regeneration"`, `evidence.regeneration.status = "proposal"`), shown as `regeneratedProposal` |
| Protected, regenerated identically | Kept; any older regenerated proposal is cleared |
| Unedited `needs_review` element | Replaced by the regenerated version (`replaced`, or `unchanged` when identical); its row gets the run's checks, evidence and `needs_review` |
| Rejected element regenerated | Stays rejected and out of the document (`keptRejected`) |
| New element | Added as `needs_review` (`added`) |
| Field of a dataset in scope not produced again | Kept and flagged `evidence.regeneration.status = "no_longer_generated"` (a user-made field is not flagged) |
| Field whose column is gone from the live table | Kept and flagged `check_status: failed`, `reason_code: column_missing` (`needs_review` unless protected) |
| Relationship touching a dataset in scope | Same rules; the same join under another name keeps the model's name. A relationship not produced again is flagged `no_longer_generated` |
| Element of a dataset not in scope, and relationships between such datasets | Never changed, and their rows are not touched |
| Metrics | Only with `includeMetrics`, and only metrics whose expression uses a dataset in scope |
| Dataset in scope the run produced nothing for (the table failed again) | Left as it is (`notRegenerated`; outcome `completed_with_warnings`) |

A dataset proposal holds the dataset's own properties only; its fields are merged one by one.

### Applying or dismissing a regenerated version

- `GET /api/semantic-models/:id/elements/:elementId` (`semantic_models:read`): the element row with `fragment` (the element as it is in the model, or a rejected element's stored fragment), `regeneratedProposal: { runId, fragment } | null` and `modelVersion`. List items carry `regeneratedProposal: { runId, summary } | null`.
- `POST /api/semantic-models/:id/elements/:elementId/proposal` (`semantic_models:write`, `If-Match` required: 428 / 409 `MODEL_VERSION_STALE`), body `{ action: "apply" | "dismiss" }`, 200 `{ action, modelVersion, element }`. `apply` replaces the element with the regenerated version (a dataset keeps its fields and metrics), clears the row's `provenance` (it was of the replaced version), validates (422 `MODEL_INVALID` / `OSSIE_SCHEMA_INVALID`), and sets the row `accepted`, `edited_by_user = false`, origin `generated`; `dismiss` keeps the document. Both clear the proposal, record `evidence.regeneration.status` (`proposal_applied` / `proposal_dismissed`) and bump `modelVersion`. A regenerated metric's proposal carries the run's check, which becomes the row's check on `apply` (`not_checked` for an older proposal without one, #563). 409 `NO_PROPOSAL` when there is none, `ELEMENT_CONFLICT` when the element can no longer be replaced. Audited `semantic_model.element_reviewed` with action `apply_proposal` or `dismiss_proposal` (ids, keys, run id).
- **A regenerated relationship follows the proof rule** (SMA.2). The row's check is about the join it has now. When the new version joins the same (`from`, `to` and columns; cardinality does not count) and that check is `failed`, `apply` is 409 `RELATIONSHIP_NOT_PROVEN` with `details.keys` and nothing changes. When it joins differently, it is applied and accepted, and its check goes back to `not_checked` with no reason or evidence from the old join: run the proof again.

### Run report

A regeneration run's report adds a `regeneration` block: `semanticModelId`, `scope`, `datasets`, `tables`, `includeMetrics`, `baseModelVersion`, `modelVersion` (after the merge), `merge` (counts: `replaced`, `unchanged`, `added`, `keptProtected`, `proposals`, `keptRejected`, `noLongerGenerated`, `columnMissing`, `notRegenerated`, `renamed`), `items` (element ids `kind:key` per outcome, capped like the other report lists), `renamed` and `outOfDateOntologies: [{ id, name }]`. The stored report names every such ontology; an answer names those its reader has access to and counts the others in `outOfDateOntologiesHidden` (`runs/report-ontologies.ts`). `relationships.kept` and `metrics.kept` count what the run produced. The merge is audited `semantic_models:run:merge` with ids and counts only.

**Ontologies.** An ontology built from the model (`source_model_hash` set) whose hash no longer matches the merged model is out of date; the report names it. Rebuild it with `POST /api/ontologies/:id/rebuild`.

### Schema drift

`GET /api/semantic-models/:id/drift` (`semantic_models:read`; 20 per user per minute, 429 `TOO_MANY_REQUESTS` with `details.retryAfterSeconds`) compares the model with the live catalog: read-only, no model call, no warehouse values. It lists the tables of each schema the model uses (and the schemas its runs selected) and the columns of each table in the model. Each source is read on its own connection, sources in parallel, and compared on its own. Response:

```json
{
  "semanticModelId": "…", "modelVersion": 3, "checkedAt": "2026-…",
  "status": "checked | partial | inconclusive",
  "schemas": [{ "schema": "knecta_bench", "status": "checked" }],
  "newTables": [{ "table": "knecta_bench.returns", "type": "TABLE", "previouslyFailed": true }],
  "removedTables": [{ "dataset": "old", "table": "knecta_bench.old" }],
  "newColumns": [{ "dataset": "orders", "table": "knecta_bench.orders", "column": "channel", "dataType": "character varying" }],
  "removedColumns": [{ "dataset": "orders", "table": "knecta_bench.orders", "field": "orders.employee_id", "column": "employee_id" }],
  "changedTypes": [{ "dataset": "orders", "table": "knecta_bench.orders", "field": "orders.status", "column": "status", "modelType": "character varying", "liveType": "text" }],
  "inconclusiveTables": [{ "dataset": "…", "table": "…", "reasonCode": "discovery_failed | permission_denied | source_unknown" }],
  "uncheckedFields": 2,
  "counts": { "newTables": 1, "removedTables": 0, "newColumns": 1, "removedColumns": 1, "changedTypes": 1 },
  "failedTables": [{ "table": "knecta_bench.returns", "reasonCode": "llm_error", "message": "…", "runId": "…" }]
}
```

A catalog read that fails makes that schema (`schemas[].status: inconclusive` with `reasonCode`) or table inconclusive (never "no drift"); `status` is `partial` when some reads failed and `inconclusive` when none succeeded. A field with a computed expression is counted in `uncheckedFields`.

**Nothing that is still there is removed** (#1135).

- **Letter case.** A schema or table is matched to the listing without letter case, the exact name first, and its columns are read by the names the warehouse lists. A schema that lists nothing under the stored name is looked up in the schema list and listed again. The Ontology Doctor, the element check and a remap read the columns the same way.
- **Grants.** The catalog lists only what the login has a privilege on. On PostgreSQL the drift also asks what exists (`listTableAccess`): a table that exists and the login may not read, or a column of a field without a `SELECT` grant, is in `inconclusiveTables` with `permission_denied` (the column in `column`), never in `removedTables` or `removedColumns`; `status` is then `partial`. A table the login may read but the listing leaves out (a materialized view) is `discovery_failed`. When the question itself fails, nothing of that source is reported removed (`discovery_failed`). The element check answers `inconclusive` `permission_denied` for such a column, not `COLUMN_NOT_FOUND`.
- **Other engines** cannot tell a table or column that is gone from one the login may not see, so there it is still reported as removed.

**Column reads.** The names and types of the columns are read for up to 500 tables of a schema in one batch: one statement on PostgreSQL and Snowflake, a few DuckDB sessions on a data lake ([Columns of many tables](CLOUD-STORAGE-CONNECTIONS.md#columns-of-many-tables-1136)). A table that the batch does not answer for, or that is in a failed batch, is read on its own, so it gets its own columns or its own reason code. On a local PostgreSQL 16, a model of 2,000 tables with 40,000 columns took about 1 s, against about 13.5 s table by table. A data lake needs two requests per table, so a large enough model or a slow store can still pass the [time budget](#time-budget-of-a-request-828) and end with 504 `REQUEST_TIMED_OUT`.

**Several sources.** The response adds `sources: [{ key, status, reasonCode? }]`, and every entry of `schemas`, `newTables`, `removedTables`, `newColumns`, `removedColumns`, `changedTypes` and `inconclusiveTables` carries `sourceKey`, and `database` when the source has several databases. A source's `status` is `checked`; `partial` when some of its reads failed; `unavailable` when none answered. A source with nothing to read (no dataset in the model and no schema from a run) is left out of `sources`. The datasets of an unavailable source are in `inconclusiveTables`: nothing is said about their changes. A dataset whose source cannot be told is there with `source_unknown`, and makes the overall status `partial` (or `inconclusive` when nothing was read). With one source there is no `sources` and no `sourceKey`. Type comparison uses the field's stored `data_type` (compared case-insensitively); a field with no stored type is not compared. 409 `MODEL_EMPTY` when the model has no document.

**Query datasets.** A [query dataset](#reading-a-query-dataset-673) is compared through its query: a table it reads that the listing no longer has (`removedTables`), and its result columns, read by a zero-row run, against its fields (`newColumns`, `removedColumns`, `changedTypes`). Its entries have `sourceKind: "query"`, and the column entries an empty `table`. It never adds a `newTables` entry. When it cannot be compared it is in `inconclusiveTables` with a reason code, never "no drift": `query_not_read_only` or `query_table_not_in_model` (nothing is sent), `multi_source_not_supported`, `source_unresolved`, `engine_not_supported`, `query_table_missing`, `query_column_missing`, `query_fails`, `timeout`, `permission_denied`, `not_supported`, `connection_unavailable`, or the reason of a listing that failed. Limits: a query that names a dropped column fails as `query_column_missing` and is not in `removedColumns` (only a `SELECT *` style query is). A table the listing leaves out is removed only when it does not exist: on PostgreSQL one the login may not read is `permission_denied`; on other engines it looks removed. The web drift dialog shows these entries in their own group, with a sentence for each reason code. For a query over several connections, an `inconclusiveTables` entry names the table the reason is about (`table`, `sourceKey`) and, for `input_type_not_supported`, its `column`. Names only.

Code: `apps/api/src/semantic-models/regeneration/`. Tests: `regeneration/__tests__/` (merge rules, drift, proposals), `apps/api/test/benchmark/__tests__/generation-regeneration-replay.spec.ts` (a stubbed regeneration of one dataset and a failed-table retry through the real graph on the fixture suite) and `apps/api/test/semantic-model-regeneration.pg.integration.spec.ts` (drift and run creation on PostgreSQL, opt-in with `SMQ_REGEN_IT_DATABASE`).

## Frontend Components

### 1. SemanticModelsPage

File: `apps/web/src/pages/SemanticModelsPage.tsx`

**Purpose:** Main list page for semantic models

**Key Features:**
- Two tabs, **Models** and **Runs** (see [Reopening a run](#reopening-a-run-smq14))
- Models columns: Name (with description), Connection, Database, Status, Tables, Fields, Updated, Actions
- Search by name or description, and a status filter
- Pagination
- Action buttons: View, Export YAML (ready models), Delete (needs `semantic_models:delete`; see [Deleting a semantic model in the web](#deleting-a-semantic-model-in-the-web-826))
- "New semantic model" button (permission-aware)

**State Management:**
```typescript
const {
  models,
  total,
  page,
  pageSize,
  isLoading,
  error,
  fetchModels,
  replaceModel,
  exportYaml,
} = useSemanticModels(); // also totalPages
```

---

### 2. NewSemanticModelPage

File: `apps/web/src/pages/NewSemanticModelPage.tsx` (the permission gate, `semantic_models:generate`); the wizard is `components/semantic-models/wizard/NewSemanticModelWizard.tsx`.

**Purpose:** create a semantic model from tables of one or several connections, data imports included, in five steps: **Name, Context, Connections, Tables, Generate**. The title, the stepper, the main column, the side cards and Back and Next are the same on every step.

**The draft.** Leaving Name creates a [draft](#drafts-of-the-wizard) on the server, and the address holds it (`?draft=<id>`), so a reload or another device shows the same one. Changes are saved as the person makes them (`draftSession.ts`; "Saving the draft..." then "Draft saved"), a failed save offers **Save again**, and leaving the page with something unsaved asks first. Nothing is put in browser storage. Opening `/semantic-models/new` with drafts offers **Continue your draft** or **Start again** (the drafts stay). At 10 drafts the wizard asks to delete the oldest.

A run over more than one source (a connection and database, so also two databases of one connection) produces one model, with each table read on its own connection; see [Generation over several sources](#generation-over-several-sources-644).

#### Step 1: Name

`NameStep`: model name (required, at most 255 characters) and short description (optional, at most 1,000; without one the generated description is stored). The name is checked on blur and on **Next** with `GET /semantic-models?search=`; a taken one is marked and blocks **Next**. The check is advisory: the run creation decides.

![Name: the model name and short description](../ux/screenshots/web-semantic-model-wizard-name-desktop-dark.png)

#### Step 2: Context

`ContextStep`: the shared `GenerationContextEditor` (notes and files of the draft) and `ContextSizeMeter` (see [Web: suggestions, context, bulk synonyms and Accept all](#web-suggestions-context-bulk-synonyms-and-accept-all-sms3-sms4-466)), with the side panels **Context is optional** and **What to write**. **Skip for now** goes on; what was added stays. **Next** is disabled while the context is larger than the model's known window; it is not blocked when the window is unknown or the size cannot be checked.

#### Step 3: Connections

`ConnectionsStep`: one card with a checkbox per connection, at most 20, with a search box from 10 connections. A chosen connection that was never tested, or failed its last test, says so and offers the test (`connections:test`); a type without discovery cannot be ticked. Taking out a connection with chosen tables asks first and removes them. Each card also says what Knecta can learn from the connection's query history (#1349): a switch with the counts, what to ask an administrator for, **Add SQL files**, or why there is none; it never blocks Next ([the states](SEMANTIC-CONTEXT-AND-EVIDENCE.md#query-history-on-the-cards-sce15)). Switching it on there switches it on for every model that uses the connection; the draft keeps the choice in `queryHistory`. With `connections:write`, **New connection** opens the [New connection page](DATABASE-CONNECTIONS.md#2-new-connection-page); after **Save and go back** the wizard returns to the draft with that connection picked.

#### Step 4: Tables

![Step 4 as designed: search, scope, results, browse and the selection tray](../ux/mocks/semantic-model-context-and-evidence/04-tables.png)

*The approved mock.*

`ChooseTablesStep` (#1343): one screen for warehouses with hundreds of databases. Search first, or browse one level at a time, and select many tables at once. Every list is one page of the server's. The buttons below the step are **Back** and **Next: generate**. When none of the chosen connections can be listed, the step reads **No chosen connection can be listed** and offers **Choose connections**.

- **Top line.** Search is run by the warehouse on its own catalog, the number of connections (and of databases, once every connection has listed them), and that Knecta stores no copy of the catalog.
- **Search.** By table, schema or database name, from 2 characters, after a short pause in typing. A single schema chosen in the scope is listed without a search text.
- **Scope** (`ScopeBar`): **Connection** (any of the chosen ones, or one), **Database** and **Schema** (filterable, paged lists; a database needs a connection, a schema a database), **Type** (tables, views, files) and **In your documents**. The Database filter and **In your documents** are always shown.
- **Results** (`TableResults`): 25 a page, each with a checkbox, `database › schema` and type; the columns button opens `ColumnPreviewDrawer` (names and types, never a value). Without a chosen database, a PostgreSQL connection with a saved database is searched in that one only, and the list says so. A search answered in part shows the reason and **Try again**, and never reads as complete.
- **Queried in 90 days** (#1349) lists the tables people query, the most queried first, with how often; the search, **Connection**, **Database** and **Schema** count, **Type** is hidden. It is shown only when a connection in scope has its query history on and readable; the days are those of the connection. A table the catalog no longer has cannot be chosen ([how it works](SEMANTIC-CONTEXT-AND-EVIDENCE.md#64-usage-and-documents-filters)).
- **In your documents** lists the tables that the notes and files of the draft name, the most named first, from all chosen connections ([route and limits](../API.md#tables-named-in-the-documents)). The search and its filters do not count there. With nothing found, it says that no table is named in your documents, and why that can be.
- **Browse** (`BrowseLevels`): databases and schemas of one connection, each with a filter, 50 a page, with table counts when known. A schema offers **Add the whole schema** (not above 2,000 tables) and **Open the n tables**, which lists them in the results. For file storage the levels are buckets or containers and folders. When the databases cannot be listed, only the saved one is offered, with the reason.

**Selecting many.** **Select all N** sends the search to `POST /catalog/tables/resolve` and adds every match; N shows only when the total is exact. Above 2,000 matches it reads **Narrow the search to select all** (in **In your documents**: **Too many to select at once**). **Add the whole schema** adds the tables the schema has now, as a list: a table added to the schema later does not join by itself. A schema that could not be read as a whole adds nothing.

**Selection.** The tray under the lists (`SelectionTray`) shows the total against 2,000 and one chip per way the selection was built: each whole schema, each search text, the documents, and "n picked one by one". A table ticked by itself, also in a search or in the documents results, counts as picked one by one. So do the tables of **Select all** on a schema listed with a **Type** filter, because that is not the whole schema. Removing a chip removes its tables only and can be undone. A table keeps the way that added it first. **See the n tables** opens a sheet (`SelectedPanel`) with remove, **Remove all** per connection, **Clear all** (can be undone), the connections used, the columns to profile and the estimated time. On a phone the tray is a bar at the bottom that opens the same sheet, with the chips in it. How each table was added is saved in the draft (`via`, `q`), so a reload shows the same chips.

**Limits.** A selection holds at most 2,000 tables from 20 connections. An addition that would pass a limit adds nothing and says why. A table is identified by `[connectionId, database, schema, table]`, never by a dotted name.

**Untested and unreadable connections.** A table of a connection that was never tested can be selected (data imports need no test), but the run is refused (`SOURCE_NOT_DISCOVERABLE`). A selected connection that no longer exists or cannot list its tables (possible on a retry) blocks **Next** until its tables are removed.

**Estimate.** The columns reported for the selected tables, divided by the columns per AI call, at **about one minute per call**, shown as a range of ±20%. The minute per call is an assumption, not a measurement. The columns per call is `semanticModel.describe.columnsPerCall` for a user with `system_settings:read`, else the default 40. Tables whose source reports no column count are left out, and the panel says "more than".

#### Step 5: Generate

`GenerateStep`: a summary (name, context, connections, tables, SQL files, the estimated tokens of the context and the estimated time), a warning for each file that will not be used, then **Generate**, which waits while a file is read or the context is over the window. It saves the draft and creates the run with `{ draftId }` (see [Drafts](#drafts-of-the-wizard)), then opens the [run view](#run-view-over-connections-646) (`RunProgressView`, fed by the [polled run](#following-a-run-816)), which says that the page can be left.

**The address holds the run** (`?run=<id>`, #816). A reload, or coming back to that address, reads the run and shows the same one; no new run is created. A completed run with a model goes to that model's **Run report** tab instead. A run that cannot be read shows the error with **Try again**.

If the run cannot be created, the step says why and offers **Test the connection** or the step that can solve it (the name, context, connections or tables). A 409 `RUN_IN_PROGRESS` is not an error: the wizard follows the run named in `details.runId`, as the regeneration dialog does.

**Retry (SMQ.14).** Retry on the Runs list, and **Start again** on a run page or in the wizard, open the wizard with router state `{ fromRunId }` (`fromRunState` in `services/semanticModelRuns.ts`): it creates a draft with `fromRunId`, so the name, description, tables and context parts of the run come back, at step Generate.
**Shared table parts** (`components/semantic-models/tables/`): `TableList`, `TablePager`, `TableSearchField` and `ColumnPreviewDrawer`. The wizard and the dataset editor's table picker (`authoring/dataset/TablePicker.tsx`) use them; the editor's picker chooses one table of one [chosen connection](#adding-and-editing-datasets-web-sma5-623).

**Screenshots** (dark and light, from `scripts/ux-screens/web.mjs`), `docs/ux/screenshots/web-semantic-model-wizard-*.png`: `name`, `name-taken`, `context`, `context-empty`, `context-over`, `connections`, `generate`, `generate-reading`, `resume`, and of step Tables (not committed yet: the screenshots are regenerated in SCE.17) `tables-search`, `tables-browse`, `tables-tray`, `tables-partial`, `tables-over-limit`, `tables-documents`, `tables-lake`, `tables-added`, `tables-selection`, `tables-scope` and `tables-columns`. `web-connection-new-*.png` and `web-connection-new-from-wizard-*.png` are the New connection page; `web-semantic-model-run-connections-*.png` is the run view. Tests: `src/__tests__/components/semantic-models/wizard/` and `src/__tests__/pages/NewSemanticModelPage.test.tsx`.

#### Run view over connections (#646)

`RunProgressView` (`components/semantic-models/runs/`, #822) is the one view of a run: the same in the wizard after **Generate**, on the [run page](#reopening-a-run-smq14) and Run report tab, and in the dialog of a [regeneration](#regenerating-part-of-a-model-web-smq16-324). It reads the run's `progress`; every word is in `runs/runText.ts`.

- **Status line** (`RunStatusLine`; in the page header on the run page): the chip, "Started by … at …" and "Running for …" (`Elapsed`, on a phone the time only), counted from the start the server recorded.
- **Card** (`RunProgressCard`, the `StepProgressCard` of `docs/UX-DESIGN-SYSTEM.md`, "Long-running work"): "Step 2 of 6", the percentage, and the steps with their counts ("46 of 120, 2 failed") as Done, Working, Waiting, Skipped, Stopped or Failed. With several sources the steps are seven: **Relationships inside each connection** and the separate step **Relationships across connections**. The foot says that the page can be left and the browser closed; it promises nothing about a restart of Knecta.
- **Stop the run** while the API says it can be cancelled (needs `semantic_models:generate`): asks first, then `POST /semantic-models/runs/:runId/cancel`; the polls go on until the run has ended, and a 409 `RUN_ENDED` reads how it ended.
- **A run that failed or was cancelled**: the step where it stopped, the reason in words (never a code) and what is kept, with **Start again** (wizard and run page; not for a regeneration, which starts from the model's page).
- **Activity**: collapsed under the card, only while the stream has something to say (`AgentLog`).
- **What the run covers** (`RunOverview`; not in the dialog): the tables (and in how many connections or databases), the context size in estimated tokens (characters ÷ 4) and files, never its text, the tokens, and the tables of each connection.
- **With several sources** also **Relationships found so far** (from, to, kind **Across connections** or **Same connection**, and the proof or why it was not added; the ones across come first, and more than 3 inside a connection wait behind a button), and three steps that explain how links across connections are found.

When the run saved its model, the wizard and the run page go to the model's **Run report** tab (`/semantic-models/:id/run-report`).

![A generation run over two connections: the card with its steps, what the run covers, and the relationships found so far](../ux/screenshots/web-semantic-model-run-connections-desktop-dark.png)

*A generation run over two connections.*

---

### 3. AgentLog Component

File: `apps/web/src/components/semantic-models/AgentLog.tsx`

**Purpose:** The collapsed "Activity" section under the card of a run (#822)

**Key Features:**
- One section per step the stream tells, with the time it began; a view opened in the middle of a step names it from the first `run_progress`
- One line per table: Discovering, Generating, Complete, or Failed with the reason
- The text of the AI model as markdown, code blocks highlighted
- Keeps the newest line in view, inside the section only
- Not shown while the stream is not connected and said nothing. It never shows progress, an error or the end of a run: the card does

#### Following a run (#816)

The polled run (`GET /semantic-models/runs/:runId`, `useFollowRun`) decides whether a run is live and how it ended. A run starts with its `POST`, so nothing depends on the stream: it adds log lines, and when it ends the run is read at once. The end is told once.

- **Interval:** every 3 seconds (`RUN_POLL_MS`).
- **Not an error:** a failed or refused stream request, and a stream that ends with no `run_complete`, `run_error` or `run_cancelled`, leave the run shown from the polls, and show nothing. After 3 failed polls in a row the connection notice shows (`docs/UX-DESIGN-SYSTEM.md`, "Long-running work").
- **The end:** `completed`, `failed` or `cancelled` from the run; a 404 says the run was deleted.
- **Start again** shows only for a `failed` or `cancelled` run, where the caller offers one.

**SSE Connection:**
```typescript
// fetch() + ReadableStream for SSE with POST; fetchWithSession adds auth and refreshes on 401
const response = await fetchWithSession(api, `/semantic-models/runs/${runId}/stream`, {
  method: 'POST',
  signal: abortController.signal,
});

const reader = response.body.getReader();
// Parse data: <json>\n\n format manually
```

---

### 4. SemanticModelDetailPage (SMQ.11, #319)

File: `apps/web/src/pages/SemanticModelDetailPage.tsx`; review components in `apps/web/src/components/semantic-models/review/`.

**Purpose:** Open a generated model, see how far its review is, and review its metrics.

**Route.** `/semantic-models/:id/:tab` with `tab` one of `overview` (the bare address `/semantic-models/:id`), `datasets`, `domains`, `relationships`, `metrics`, `history`, `run-report`, `yaml`. Tabs are route segments, so a link opens one; an unknown segment shows Overview.

**Header.** Model name and description, then chips: status, Ossie version (`specVersion`), schema validity and the model version, and a **Context** button among them (see [Generation context](#generation-context-sms1)), and under them a **Source:** or **Sources:** line with each connection's name and type. Actions: **Validate against Ossie**, **Import**, **Schema changes** (SMQ.16, opens the drift dialog), **Export** (a menu), **Delete** (Validate and Import need `semantic_models:write`, Delete `semantic_models:delete`). While the model is being deleted the page shows only its [deletion card](#deleting-a-semantic-model-in-the-web-826). See [Import, export and validate (SMQ.15)](#import-export-and-validate-smq15), "Web".

**Review progress card** (`ReviewProgressCard`). Counts from `GET /semantic-models/:id/elements/summary`: elements accepted, needing review and rejected, and the check totals.

**Tabs.**
- **Overview**: first, the **Context** card (#1341, `components/semantic-models/context/ContextCard.tsx`): the generation context with its files, who edited it last and **Edit context**, or "No context yet" with **Add context** and **Add files**; after an update from a changed context, the new versions that wait to be compared ([states](SEMANTIC-CONTEXT-AND-EVIDENCE.md#71-the-context-card)). Then the [Instructions for AI](#instructions-for-ai-1223) card; then **Review first** (`ReviewFirstCard`, #1350): at most five elements that need review, in review order, each with where it comes from and why, and **Start the review**; then connection and database (with several [sources](#sources-of-a-model-638), a **Connections** list instead: name, type and database or "All databases" of each), counts, a **Domains** figure (the number of domains, with a link to the tab that reads "N to review" while any is still suggested, else "Open domains"), timestamps, and **Keep the model up to date** (SMQ.16): the outstanding failed tables with their reason sentences, **Retry failed tables** and **Check for schema changes**.
- **Datasets**: the dataset and field editor below (SMQ.12).
- **Domains** (SMQ.21, #484): see "Domains tab" below.
- **Relationships**: the review screen of SMQ.13 below.
- **Metrics**: the review screen below.

  The Datasets, Relationships and Metrics tabs (#1350) start in review order: **Order** (Review first or Name) and **No source beyond names** are kept in the address (`?sort=name`, `?source=names_only`; `fieldSource` for the list of fields), and each row says where the element comes from. See [review by risk and use](SEMANTIC-CONTEXT-AND-EVIDENCE.md#75-review-by-risk-and-use).
- **History** (`HistoryList`, #1173): the recorded versions of the model with filters, for `semantic_models:read`, with a page for one version, for two compared and for one element (#1174; `pages/SemanticModelHistoryPages.tsx`). The panels of datasets, fields, relationships and metrics link to the history of their element. With `semantic_models:write` an element or the whole model can be restored, after a preview (#1175); see [`CHANGE-HISTORY.md`](CHANGE-HISTORY.md), "The screens".
- **Run report** (`RunReportTab`, SMQ.14): see "Run report tab" below.
- **YAML**: the editor (`YamlCodeEditor`). It is read-only without `semantic_models:write`. Saving sends `PATCH /semantic-models/:id` with `If-Match: <modelVersion>`; a 409 `MODEL_VERSION_STALE` asks the person to reload, and a 422 (`MODEL_INVALID`, `OSSIE_SCHEMA_INVALID`) lists the problems (`details.problems`) beside the editor and saves nothing. **Validate** checks the unsaved text with `POST /semantic-models/:id/validate` and `{ document, format: 'yaml' }` (nothing is stored): the Ossie and Knecta results are shown under the editor, and each problem is marked on its line (`yamlPointer.ts` turns the JSON Pointer into a line; a parse error carries its own line and column).

#### Domains tab (SMQ.21, #484)

Files: `apps/web/src/components/semantic-models/domains/` (`DomainsTab`, `DomainCard`, `DomainEditDialog`, `PickDomainDialog`, `SuggestReviewDialog`, `domainChanges.ts`), client `services/semanticModelDomains.ts`. The tab shows the domains that group the datasets (see "Domains (SMQ.19)" for the API). Domains only change how the model is shown: they never reach the model hash, the ontology graph or a prompt.

![Domains tab, desktop, dark](../ux/screenshots/web-semantic-model-domains-desktop-dark.png)

- **Banner.** With suggested domains it reads "AI suggested N domains for M datasets" and offers **Accept all**. Otherwise it counts the domains and says how many datasets have none. **Suggest again** and **New domain** sit in the banner.
- **Cards.** One card per domain: name, a status chip (Suggested, Accepted, Edited), description, a dataset count that filters the table below, and where it came from (database schema, AI or a person). With `semantic_models:write` a card has **Accept** (only while Suggested), **Edit** (name and description) and a menu with **Merge into…** (pick another domain) and **Remove** (asks first; its datasets become unassigned). An **Unassigned** card counts the datasets with no domain.
- **Datasets table.** Dataset, schema (hidden below the `lg` breakpoint), "Why it is here" (the reason stored with the dataset) and a domain picker per row. Choosing a domain moves that dataset at once. Filter chips (All, each domain, Unassigned) and a name search sit above it; 50 rows a page; on a phone each row is a card. The filter lives in the address: `?domain=<name>` and `?unassigned=1`. A domain that no longer exists falls back to All.
- **Bulk move.** With write permission each row has a checkbox; **Move selected to…** opens a picker (a domain or Unassigned) and moves them in one write.
- **Suggest again.** It asks first ("This uses AI tokens. Nothing changes until you apply what you want to keep."), then calls `POST /domains/suggest`, which saves nothing. The result opens **Review the suggested domains**: one block per proposed domain (marked "New domain" or "Already in the model") with a checkbox per dataset change (current domain, proposed domain, the AI's reason) and a checkbox per block. Datasets with no domain, or in a domain still Suggested, are ticked. A dataset in a domain a person accepted or edited reads "Kept" and is not ticked. **Apply selected** sends one `PUT /domains`: every existing domain stays, a new domain the AI proposed is sent with `origin: "ai"`, and each move carries the AI's `reason`. When the AI failed and the database schemas were used, a warning says so; when it matches the model, the dialog says there is nothing to change. A suggestion with nothing to do, or a failed one, shows a notice on the tab instead of the dialog; with no AI provider the notice links to LLM providers for people who may manage them.

![Review the suggested domains, desktop, dark](../ux/screenshots/web-semantic-model-domains-suggest-desktop-dark.png)

- **Every change is one `PUT`** with `If-Match` set to the version the tab loaded. A stale version (409) shows "Reload"; the tab loads again when another tab changed the model.
- **Permissions.** Reading needs `semantic_models:read`. Accept, Edit, New domain, Merge, Remove, the pickers and bulk move need `semantic_models:write`. **Suggest again** and **Suggest domains** also need `semantic_models:generate`. Without write permission the cards and the table are read-only text.
- **Empty state.** With no domains: "No domains yet", with **Suggest domains** and **New domain** where permitted. With no datasets, neither is offered.
- **Tables tab.** Each dataset in the list shows a small chip with its domain. The detail panel shows a **Domain: <name>** chip that links to the Domains tab on that domain; the domain is changed there, not in the dataset editor.
- **Run report.** A **Domains** section lists the counts of the run (suggested, from the database schema, suggested by AI, left unassigned) and a link **Open domains** on the latest run. When the schemas were used because the AI failed, a banner above the report says so with an **Open domains** button.
- **Settings.** Administration > Semantic models (`/admin/settings/semantic-models`) has the switch "Suggest domains with AI" (`semanticModel.domains.enabled`) and "Most domains per model" (`.max`, 2 to 30). "Keep AI suggestion and draft traces for (days)" sets `semanticModel.traces.retentionDays` (0, or 7-3650; #741). "Model call time limit (s)" sets `semanticModel.llm.callTimeoutSeconds` (0, or 10-1800; #828). "Maximum output tokens per model call" sets `semanticModel.llm.maxOutputTokens` (0, or 1000-128000; #845).

#### Run report tab (`RunReportTab`, SMQ.14, #322)

Components in `apps/web/src/components/semantic-models/runs/`. It reads the model's runs (`GET /semantic-models/:id/runs`, newest first, each with its `report`) and shows the newest, or the run named by `?run=<id>`; a **Run** selector lists older runs when there are more than one. A run that is still going shows its live progress instead (see "Reopening a run").

`RunReportView`, in the order of mock 4:
- **Header**: "Run of <day month, time>", duration, tables selected, "Kept with the model, so you can open it again at any time." and the outcome chip (`Completed`, `Finished with warnings`, `Failed`).
- **Merge report** (SMQ.16): a regeneration run's report carries a `regeneration` block, shown under the header as `RegenerationSummary` (see "Regenerating part of a model: web"). A first generation run has none and shows nothing here.
- **Several connections** (#646): a section **Relationships across connections** (`report.relationships.crossSource`: pairs compared, proved, not proven, not added, left out by the context, over the limit, and at most 10 of the pairs not in the model with the reason) and a section **Connections of the run** (`report.sources`: tables, failed tables and reading time of each). A connection is named from the model's sources, or without a model page from the keys in the run's `sources`; a run without a saved model has `key: null` there, so its report shows the source key.
- **Four tiles**: Datasets (generated of selected; failed count), Relationships (kept; proven, not proven, not checked, rejected from `relationships.checks` plus `relationships.crossSource.checks`), Metrics (kept; rejected by checks and, when `metrics.notChecked` is set, not checked; or "No usable answer from the model"), Ossie schema (Valid or the problem count, and Not checked for a run that saved no model; spec version of the stored model on the newest run, errors and warnings of the report).
- **Review these first**: the fatal issues of a failed run; one row per failed table (reason sentence; **Retry this table** opens the page's regeneration flow with `{ scope: 'failed_tables', tables: [table] }` (the table named [by source](#regenerating-part-of-a-model-web-smq16-324); with several sources the row also says which connection it is on), and is hidden without `semantic_models:generate` or once a later run recovered the table, that is when it is no longer in the model's outstanding `failedTables`); the unproven relationships (`checks.inconclusive`, up to three named from `GET /elements?kind=relationship&check=inconclusive&status=needs_review`) with "Open relationships" (`/relationships?check=inconclusive`); a row for the metrics over several connections that could not be checked (`metrics.notChecked`); metrics waiting for a decision with "Review metrics" (`/metrics?status=needs_review`), or "No metrics were proposed" when the metrics answer failed.
- **What the agent read**, **What it built and checked**, **What it could not use** (#1350, `RunReportBlocks`, `EvidenceReport`): the tables and connections, the notes and files of the context and how the steps read them (#1339), the query history, views and SQL files with what was found; the outcome of the checks of datasets, relationships and metrics; and, only when there is something to say, what was not used of the context, then of the query history, views and SQL files ([as built](SEMANTIC-CONTEXT-AND-EVIDENCE.md#74-history-run-report-yaml)).
- **Rejected by checks**: Kind, Element, Reason, 10 per page. For the newest run the rows are the model's elements rejected by a check (`GET /elements?status=rejected&check=failed`, paged by the API); for an older run, the rejected metrics of its report (its rejected relationships are only counted). A table on desktop, cards on a phone.
- **Steps of the run**: the report phases grouped as a person reads them (Profile the tables; Describe datasets and fields; Find and prove relationships, which with several connections reads "Relationships inside each connection" and is followed by "Relationships across connections"; Suggest domains when the run had that step; Propose and check metrics; Assemble the model; Verify and validate against Ossie), each `Done`, `Partly done` (`12 of 13` for profile and describe), `Skipped`, `Failed` or `Not reached`. An unknown phase is listed by its name, never dropped.
- **Cost of the run**: model calls, tokens in and out, warehouse queries ("all read-only"), and "Open the trace of each model call" (`RunTracesDialog`, `GET /semantic-models/runs/:runId/traces`, full screen on a phone) for a person with `semantic_models:read`.
- A run recorded before reports existed shows the empty state "No report for this run"; a cancelled run shows "This run was cancelled".

![Run report tab with tiles for datasets, relationships, metrics and schema, the items to review first and the steps of the run](../ux/screenshots/web-semantic-model-run-report-desktop-dark.png)

*The run report of a run that finished with warnings.*

#### Reopening a run (SMQ.14)

- **Runs list** (`SemanticModelsPage`, Runs tab): the **Connections** column and **Tables** count come from the run's own `sources` and `selection` (names are looked up in the catalog, with `connections:read`, only for a response without `sources`). A live run shows how far it is (`JobStatusCompact`: chip, percentage, step) with **See progress**; a failed one shows the step where it stopped. While the tab is open and a listed run is live, the list is read again every 3 seconds, without a loading state; repeated failures show the connection notice. Every run has an open action (and a row click on desktop). A completed run with a model opens `/semantic-models/:id/run-report?run=<runId>`; any other run opens the run page `/semantic-models/runs/:runId` (`SemanticModelRunPage`).
- **Models list** (Models tab): the row of a model with a live regeneration shows its progress in place of the status, and a first run, which has no model yet, has a row of its own above the models; both have **See progress**. The live runs are read once (`?status=executing`) and again every 3 seconds while there is one; when one ends, the models are read again, silently, until an answer comes. A model that is being deleted shows its deletion, never a run. One connection notice covers both reads.
- **Run page**: shows `RunProgressView`, the [run view](#run-view-over-connections-646), with the chip and the times in the page header. A failed poll keeps the last state and, after 3 in a row, shows the connection notice (`docs/UX-DESIGN-SYSTEM.md`, "Long-running work"); a run deleted meanwhile (404) ends the polling with a message. When the run completes with a model the page moves to that model's Run report tab; a failed or cancelled run keeps its card, with **Start again**, and its report below when there is one.

**Endpoints used:** `GET /semantic-models/:id/runs`, `GET /semantic-models/runs/:runId`, `POST /semantic-models/runs/:runId/cancel`, `GET /semantic-models/runs/:runId/traces`, `GET /semantic-models/:id/elements` (rejected and unproven elements of the newest run).

**Screenshots** (dark and light, desktop and phone, from `scripts/ux-screens/web.mjs`): `docs/ux/screenshots/web-semantic-model-run-report-*.png` (the tab, mock 4), `web-semantic-model-run-running-*.png`, `run-connection-lost` and `run-stopped` (the run page), `web-semantic-model-regeneration-running-*.png` (the dialog of a regeneration), `web-semantic-model-runs-*.png` (the Runs list), `web-semantic-model-wizard-tables-*.png` (the wizard's Tables step). Over two connections (dark): `web-semantic-model-run-connections-*.png`, `runs-connections`, `run-report-connections` and `overview-connections`.

#### Metrics review screen (`MetricsReviewTab`)

- **Filters with counts**: All, Needs review, Rejected by checks, Accepted (counts from `elements/summary`; the choice is in the address, `?status=needs_review`, `?check=failed`, `?status=accepted`), plus a search over name and question (`q`). The list is paged (50) and sorted by the API; on a phone it is a list of cards, on desktop a table with a status chip (`ReviewStatusChip`: review status and check status).
- **Accept all that passed**: `POST .../elements/bulk` with `action: accept`, `kind: metric` and a filter and no ids, so only metrics whose checks `passed` are accepted. **Delete rejected**: `action: delete_rejected`. Each asks for confirmation with the count (`useConfirm`).
- **Metric panel** (`MetricPanel`; beside the list from `lg`, where the table then leaves out the question, a drawer below, full screen on a phone): name and status, **expression** (with "Formula corrected for the data source" when `evidence.repaired`), **number format** (in words, or Automatic), **question it answers**, **dry run on the warehouse**, the **checks list** (each check `Passed`, `Warning`, `Failed` or `Not checked`; a plain aggregate a person wrote is a warning and counts as passed; `metricEvidence.ts` reads the evidence), the **reason sentence**, **synonyms** (`ai_context.synonyms`), and the buttons **Accept**, **Reject**, **Check again** (#563, the recheck endpoint), **Edit** and **View YAML** (both open the [metric editor](#metric-editor-metriceditor-625), on its Form or its YAML tab; both are off for a metric that is not in the model, and without `semantic_models:write` only View YAML is shown, read-only). **Add metric** above the list (writers only) opens the same editor on a new one. For a metric that does not run, Accept and restoring a rejected one are disabled and a note says why.
- **Reason sentences** come from one map, `reasonSentences.ts`, shared by every review screen. An unknown code reads "Reason: <code in words>", never hidden. Evidence holds names and counts only; the screen never shows a warehouse value.

#### Dataset and field editor (`DatasetsReviewTab`, SMQ.12, #320)

Every Ossie property of a dataset and its fields, visible and editable through forms, with YAML as a second tab. Mock: `docs/semantic-models/screens/02-dataset-field-editor.png`.

![Tables tab with the dataset list, the orders dataset and its fields, and the field panel of order_date](../ux/screenshots/web-semantic-model-datasets-desktop-dark.png)

*The dataset and field editor.*

- **Layout.** Three columns from `lg` (1200 px): the dataset list, the dataset detail with its fields, the field panel. Below `lg` the field panel is a drawer (full screen on a phone). On a phone the dataset list and the dataset are one screen at a time ("All datasets" goes back). The open dataset and field are in the address (`?dataset=orders&field=orders.order_date`).
- **Dataset list.** `GET .../elements?kind=dataset&q=&page=`, one page of 50. The search runs on the server over dataset and field names, display names, descriptions and synonyms (a matching field finds its dataset). A chip per dataset from `reviewCounts` (the dataset and its fields together): "N to review" or "Reviewed"; "Failed" for a table of the last run's failed list (`lastRun.failedTables`). A failed table that has no dataset is listed under the datasets (first page, no search) and opens its reason sentence. With several sources, each dataset and failed table also shows its connection under the name (`modelSources.ts`: the source's connection name, with the database when two sources share the name; **Not known** for a dataset whose source cannot be told).
- **Connection filter** (#646, several sources only): **All connections**, one choice per source, and **Not known** when a dataset cannot be placed. `GET /elements` has no source filter, so the web reads every page of the search (100 each) and filters them (`filterElements.ts`). It narrows the list only: **Accept all** and **Retry N failed tables** still act on the whole model. Screenshot: `web-semantic-model-datasets-connection-filter-*.png`.
- **Dataset detail** (`DatasetDetail`): name and display name, description, source (with **Connection** under it when the model has several), primary key, unique keys with **Proven unique** (a declared unique constraint) or **Unique in sampled rows** (only the sample says so) from the dataset element's evidence, synonyms, instructions for AI. **Edit** opens the dataset editor ([Adding and editing datasets: web](#adding-and-editing-datasets-web-sma5-623)). **Regenerate this dataset** (needs `semantic_models:generate`, shown only for a dataset with a `schema.table` source) starts a regeneration of that dataset; a failed table shows **Retry this table**, and the list column ends with **Retry N failed tables** (see "Regenerating part of a model: web" below). The "Failed" chips use the model's outstanding `failedTables` (SMQ.16), falling back to `lastRun.failedTables`.
- **Where this comes from** (#1348, `review/WhereFrom.tsx`, words in `provenanceText.ts`): in the dataset detail, the field panel (Form tab, and a field not in the model), the relationship panel and the metric panel, one line per `provenance` entry: the note or the document with its pages, the view, the SQL file or past queries with "seen in N", **Declared in the database**, **The data itself**. A part removed from the context is said to be gone. A line with a section opens its passage (`ContextSectionDialog`, plain text; full screen on a phone). Nothing is shown when nothing is known. In the Relationships tab a join that SQL proposed reads **Seen in existing SQL**, and the run report's "Review these first" puts one short line under an unproven relationship.
- **Fields table:** Field (with **Key** and **Time** chips), Datatype, Description, Status; `GET .../elements?kind=field&dataset=`, one page of 50; cards on a phone.
- **Field panel** (`FieldPanel`), tabs **Form** and **YAML**.
  - Form: display name (`label`), description, datatype (Knecta `data_type`; read-only when the catalog gave it, editable only when none is recorded), time dimension (`dimension.is_time`), expression (ANSI_SQL dialect), synonyms as chips with Add and remove (`ai_context.synonyms`), instructions for AI (`ai_context.instructions`), examples (`ai_context.examples`, one per line), and **Evidence from the data**: distinct values, empty share, unique on the sample, a detected date format and the rows profiled, from the field element's evidence, plus the sample data the document already stores. No minimum, maximum or other profile value is shown or stored.
  - YAML: the field's fragment in `YamlDocumentEditor`, checked as you type with `POST /semantic-models/validate` on the whole document; a schema problem whose pointer falls inside the field is marked on its line, others are listed with their pointer.
  - Buttons: **Save and accept**, **Save**, **Reject** (a rejected field shows **Accept** to put it back).
- **Saving.** Every edit writes a copy of the document with `PATCH /semantic-models/:id` and `If-Match`; "Save and accept" then sends `PATCH .../elements/:id` with the new version. A 409 says the model changed and offers Reload; a 422 lists the problems. Unsaved changes ask before another field or dataset opens, the panel closes, the Form/YAML tab changes or the window unloads (a change of model tab is not caught: the app uses `BrowserRouter`, which has no navigation blocker).
- **Read-only** without `semantic_models:write`: the form fields are read-only, the YAML editor is read-only, and no write button is shown.

**Evidence of datasets and fields (API).** A generation run stores the profile's counts on the element rows (`generation-elements.ts`, `datasetEvidence` and `fieldEvidence`): a dataset gets `profileStatus`, `rowCountEstimate`, `sampledRows` and `uniqueKeys` (`{ columns, basis: declared | full | sample }`), with `uniqueKeysLeftOut` (`{ column, reason }`) when there are any ([unique keys](#unique-keys-775)); a field gets `profileStatus`, `sampledRows`, `distinctCount`, `emptyCount`, `emptyShare`, `isUnique`, `allEmpty` and `dateFormat`. Never a value: no minimum, maximum or sample value. Models generated before SMQ.12 have empty evidence, and the panel says so.

**Screenshots:** `docs/ux/screenshots/web-semantic-model-datasets-desktop-{light,dark}.png` (three columns), `web-semantic-model-datasets-phone-*.png` (a dataset and its fields on a phone) and `web-semantic-model-datasets-field-phone-*.png` (the field panel full screen).

#### Relationships review screen (`RelationshipsReviewTab`, SMQ.13, #321)

![Relationships tab with filters, a table of joins with their proofs and statuses, and the panel of one relationship](../ux/screenshots/web-semantic-model-relationships-desktop-dark.png)

*The relationships review screen with one relationship open.*


- **Filters with counts**: All and Not proven (check not `passed`: `inconclusive`, `failed` or `not_checked`) from `elements/summary`; Declared in the database (`origin=declared`) and Inferred (`origin=inferred,model_suggested`) from two one-row list requests. The choice is in the address: `?origin=declared|inferred|across`, or `?check=inconclusive`, `failed` or `not_checked`, which all open Not proven (`useAddressFilter`). Search by dataset or column (`q`). Paged (50).
- **Table** (cards on a phone): From and to (`dataset.column → dataset.column`, every column of a composite key), Cardinality, How it was found (`Declared key`, `Inferred from names`, `Suggested by the model`, and words of their own for `generated`, `imported` and `user`), Proof (one sentence from the evidence: "Join returned rows. 98.9% match", "Not proven: target is not unique", "Match no better than chance"), Status (`RelationshipStatusChip`: Accepted, Rejected by checks, Rejected, Needs review, Not proven, Proof failed, Not checked; each with an icon and words, never colour alone). Words live in `relationshipEvidence.ts`; reason sentences in `reasonSentences.ts`.
- **Across connections** (#646): a relationship between two sources carries an **Across connections** chip in the row and the panel, and a filter of that name appears (when the model has several sources or a stored relationship is marked `cross_source`). Its count shows once the filter has been chosen. As for datasets, `GET /elements` has no such filter: the web reads every page (100 each) and filters them, and **Accept all proven** still acts on the whole model. The proof is worded from the sampled keys ("4,935 of 5,000 sampled keys (98.7%) match"), in the panel and the editor's check result too (`crossSourceProof.ts`). Screenshots: `web-semantic-model-relationships-across-*.png`.
- **Rejected proposals** (failed proofs) are listed as "Rejected by checks". They are not in the model; **Reopen** puts one back as needing review.
- **A failed check blocks acceptance.** The panel's **Accept** is off while the check is `failed` (the verdict says why); the API answers 409 `RELATIONSHIP_NOT_PROVEN`. A check that could not be finished (`inconclusive`) does not block it.
- **Panel** (`RelationshipPanel`; beside the list from `lg`, where the table then leaves out Cardinality and How it was found; a drawer below, full screen on a phone): the join (`from_columns`, `to_columns`), cardinality, how it was found, the proof list (values found in the target, join probe, better than a decoy column, target unique, the dense-integer guard when it applied, rows with no match; a step that did not run says "Not run" or "Not checked"), a plain sentence that explains the verdict, the note for AI (`ai_context`), and **Accept**, **Reject**, **Reopen**, **Run the proof again** and **Edit** (off for a relationship that is not in the model).
- **Run the proof again** calls the recheck endpoint and puts the returned element in the panel and the row at once; the list and counts follow the new model version.
- **Add relationship** (above the list, writers only) and **Edit** (in the panel) open the [relationship editor](#relationship-editor-relationshipeditor-624).
- **Accept all proven**: `bulk` `accept` with `kind: relationship`, `filter: { status: needs_review }` (only `passed` checks are accepted), behind a confirmation with the count.

**Screenshots**: `docs/ux/screenshots/web-semantic-model-relationships-desktop-*.png`, `web-semantic-model-relationships-phone-*.png` (the panel full screen) and `web-semantic-model-relationships-list-phone-*.png`.

#### Regenerating part of a model: web (SMQ.16, #324)

Components in `apps/web/src/components/semantic-models/regeneration/`; API calls in `apps/web/src/services/semanticModelRegeneration.ts`.

- **One flow** (`useRegenerationFlow`), owned by the page: every entry point (Regenerate this dataset, Retry this table, Retry failed tables, Add the new tables, Regenerate the datasets whose columns changed) opens the same confirm dialog.
- **Confirm dialog** (`RegenerateDialog`; full screen on a phone): what the run covers, and what happens to the review: accepted or edited elements are kept and a different new version waits as a proposal; unedited elements still waiting for review are replaced; rejected elements stay rejected; nothing is deleted (an element no longer generated, or a field whose column is gone, stays flagged). Optional instructions (no length limit) and **Propose metrics again** (`includeMetrics`, off by default). For failed tables, each outstanding table with its reason sentence and a checkbox (all ticked). It sends `POST /semantic-models/:id/runs` with `If-Match: <modelVersion>`; a refusal is shown in words by code (`RUN_IN_PROGRESS`, `MODEL_VERSION_STALE`, `NO_FAILED_TABLES`, `TABLES_IN_MODEL`, `UNKNOWN_DATASETS`, `DATASET_WITHOUT_TABLE`, `NOT_FAILED_TABLES`, `MODEL_EMPTY`) and the dialog stays open.
- **Tables by source** (#647, `modelSources.ts`). With one source a table is sent as `"schema.table"`; with several as `{ sourceKey, schema, table }`, and the dialog names each table with its connection. A table of a source that covers every database, with a database reported for it, is sent as `{ connectionId, database, schema, table }`, which the API allows only with `connections:read`. **Keep the model up to date** and the failed tables of the dialog say which connection each one is on.
- **Links that add tables** (`?addTables=<schema.table>`, used by the Ontology Doctor; #648). With several sources the link also has `&source=<key>`, and `&database=<name>` when that source covers several databases. When the source or database cannot be told, the page opens **Schema changes** instead.
- **Run view** (`RegenerationRunDialog`): the same [`RunProgressView`](#run-view-over-connections-646) as the wizard, without what the run covers; the dialog stays on the model page. When the run ends, the `regeneration` block of its report is shown as `RegenerationSummary`. Before the end the button is **Hide**, after it **Close**. Closing after the end reloads the model and the counts.
- **Status card** (`RegenerationStatus`, #816): after the dialog is closed while the run works, the model page shows a card with the status, the title and current step, the percentage and **See progress** (opens the dialog again); it polls the run every 3 seconds. When the run ends, the card goes, the model is reloaded and a snackbar says how it ended. When the page opens it reads the model's runs once, and a regeneration that is still live shows this card again (#822), also one that somebody else started.
- **Merge report** (`RegenerationSummary`): scope and version (`base → new`), counts per outcome (added, replaced, unchanged, new versions to compare, kept rejected, no longer generated, column missing, not regenerated), a "Needs your attention" list for the outcomes that ask for it, renamed datasets, the ontologies now out of date (links), and the element ids of each outcome on demand. The Run report tab renders the same component for a regeneration run.
- **Schema changes** (`SchemaDriftDialog`, from the header and the Overview card): `GET /semantic-models/:id/drift`. A headline that never says "No changes found" unless `status` is `checked`; `inconclusive` reads "Could not check the database", `partial` says the changes cover only what was read; a **Not checked** list names each schema or table that could not be read with its reason sentence. Then new tables (checkboxes, "Failed in an earlier run" chip, **Add the new tables** → scope `new_tables`), tables no longer in the database, column changes (new, removed, changed type) with **Regenerate** for the datasets they touch (scope `datasets`), and the count of computed fields not compared. Add and Regenerate need `semantic_models:generate`.
  - **Several sources** (#647). One group per connection, each with its own verdict and lists; **Add the new tables** and **Regenerate** stand above the groups, because one run can take tables and datasets of all of them. A group whose source is `unavailable` reads "This connection could not be checked, so its changes are not known." and a `partial` one "Only part of this connection was checked."; only a `checked` group reads "No changes found.". The headline reads "Could not check any of the connections" or "part of the model was not checked". Datasets whose source cannot be told are under **Connection not known**. With one source the dialog is as above.
- **Proposals**: a list row whose element has `regeneratedProposal` carries the chip **New version available** (dataset list, fields, relationships, metrics). The dataset detail, the field panel, the relationship panel and the metric panel show a notice with **Compare** (`ProposalNotice`). The compare dialog (`ProposalCompareDialog`; full screen on a phone) reads `GET /elements/:elementId` and shows the current fragment and the regenerated one as YAML side by side from `md` (one under the other on a phone); changed lines carry a sign (− / +), a tint and screen-reader words, never colour alone (`fragmentDiff.ts`, a line LCS). **Apply new version** / **Keep current** send `POST .../proposal` with `If-Match` set to the version the compare view was read at; 409 `MODEL_VERSION_STALE` or `NO_PROPOSAL` offers Reload, 422 lists the problems, `ELEMENT_CONFLICT` says to edit by hand. Without `semantic_models:write` the compare is read-only.

![Schema changes dialog with parts not checked, new tables and column changes](../ux/screenshots/web-semantic-model-drift-desktop-dark.png)

*Schema changes after a partial check.*

**Screenshots** (dark and light, desktop and phone): `docs/ux/screenshots/web-semantic-model-regenerate-*.png` (the confirm dialog), `web-semantic-model-drift-*.png` (a partial drift check; `drift-connections` has two sources) and `web-semantic-model-proposal-*.png` (the compare view); a running one in `web-semantic-model-regeneration-*.png` (`status` on the model's page, `running`, `connection-lost`, `stopped`, `done`).

**Permissions.** Reading needs `semantic_models:read`. Accept, Reject, Reopen, Edit, Run the proof again, the bulk buttons, Delete and the YAML save need `semantic_models:write`; without it those controls are not shown (YAML is read-only) and the API answers 403.

**Endpoints used:** `GET /semantic-models/:id`, `GET /semantic-models/:id/elements`, `GET /semantic-models/:id/elements/summary`, `PATCH /semantic-models/:id/elements/:elementId` (`{ reviewStatus }`), `POST /semantic-models/:id/elements/bulk`, `GET /semantic-models/:id/elements/:elementId`, `POST /semantic-models/:id/elements`, `PUT /semantic-models/:id/elements/:elementId`, `POST /semantic-models/:id/elements/check`, `POST /semantic-models/:id/elements/draft`, `POST /semantic-models/:id/elements/:elementId/suggestions`, `GET /semantic-models/:id/tables/available`, `POST /semantic-models/:id/elements/from-table`, `POST /semantic-models/:id/elements/:elementId/recheck`, `PATCH /semantic-models/:id`, `GET /semantic-models/:id/yaml`. Every change sends `If-Match` (see "Element review state"). Spec of the endpoints: `docs/API.md`, "Element review".

**Screenshots** (dark and light, from `scripts/ux-screens/web.mjs`): `docs/ux/screenshots/web-semantic-model-metrics-desktop-dark.png`, `web-semantic-model-metrics-desktop-light.png`, `web-semantic-model-metrics-list-phone-*.png` (list on a phone) and `web-semantic-model-metrics-phone-*.png` (the panel full screen).

#### Deleting a semantic model in the web (#826)

`useDeleteSemanticModel` (`apps/web/src/hooks/`) holds the confirmation, the request (`deleteSemanticModel`) and the refusals for both the list and the model's page; the words are in `components/semantic-models/deletion/deletionText.ts`.

- **Start.** **Delete** (`semantic_models:delete`) asks first. The API answers with the model in `deleting`, which the screen shows at once.
- **Refused.** `SEMANTIC_MODEL_IN_USE` opens a dialog that names the ontologies (links with `ontologies:read`). A live run, a deletion that runs already and a model that is gone each have their own message, and the screen reads the API again.
- **List.** The status column shows the step and the percentage, or that the deletion stopped; the only action of the row is **See progress**. The list is refreshed silently every 3 seconds, every 15 when all that is left is a stopped deletion. A row that is missing afterwards is asked for by its id (`useFinishedDeletions`): only a 404 counts as deleted and gives the message.
- **Model's page.** Only `SemanticModelDeletionCard`: the four steps, who started it and when, and `ConnectionNotice` while Knecta cannot be reached. The page can be left. When the model is gone, the page goes back to the list, which says that it was deleted.
- **Stopped.** The card gives the reason in words. **Continue deleting** needs `semantic_models:delete`; others are told to ask someone who has it. If someone else continued it first, the page says so and follows it.

![A semantic model being deleted: step 2 of 4 with the percentage, the four steps and who started it](../ux/screenshots/web-semantic-model-delete-running-desktop-dark.png)

**Screenshots** (dark and light, desktop and phone): `docs/ux/screenshots/web-semantic-model-delete-*.png` (`running`, `connection-lost`, `stopped`), `web-semantic-models-deleting-*.png` and `web-semantic-models-deleted-*.png`.

### Web: suggestions, context, bulk synonyms and Accept all (SMS.3, SMS.4, #466)

How a reviewer uses these is in [docs/guides/SEMANTIC-MODEL-REVIEW.md](../guides/SEMANTIC-MODEL-REVIEW.md). Design mocks: [docs/ux/mocks/semantic-model-suggestions/](../ux/mocks/semantic-model-suggestions/README.md). Components are in `apps/web/src/components/semantic-models/` (`suggestions/`, `context/`, `review/`); API calls in `services/semanticModelSuggestions.ts`, `semanticModelBulkSynonyms.ts` and `semanticModelElements.ts`.

- **Suggest** (`SuggestButton`, `SuggestionPanel`): next to Description and Synonyms in the field panel (hidden when read-only), in the dataset editor for a stored dataset and in the metric editor for a stored metric. It asks at once, and again on **Again** or a change of Grounded/Creative or context. Synonyms: one checkbox each, none ticked at first; a conflict or a synonym already in the form is disabled. Descriptions: three cards, the chosen one editable (2,000 characters). The result only fills the form; the form's Save writes the model (`PATCH`, or `PUT elements/:elementId` from the dataset and metric editors; the element is marked edited, its review status unchanged). Bottom sheet on a phone.
- **Context editor** (`GenerationContextEditor`, `contextDraft.ts`): one editor for the wizard's step Context and the Context dialog, in two sections. **Your notes**: a plain text area with **Write** and **Preview** (Markdown; raw HTML stays text and images are not loaded; a long text is shown in pieces) and **Insert outline**, which adds the headings Business, How the connections relate, Rules and Ignore that the text lacks; other typed parts are listed under it with **Remove**. **Your files**: a drop area with **Add files** and one row per file (name, pages for a PDF or words, who added it, state, **Remove**). On a stored model the files are [uploaded](#context-files) with `staged=true`, in the wizard to the [draft](#drafts-of-the-wizard) (at most 3 at a time), each row shows upload percent, "Reading page n of m", and **Read**, **Read in part** or **Cannot be read** with a sentence per code; the file types are PDF, Markdown, text, CSV, YAML, JSON and SQL. For a request-only edit, Markdown, text, CSV, YAML and JSON files (20 MB) are read in the browser. There is no character counter or limit while editing.
- **Size meter** (`ContextSizeMeter`, `useContextMeasure`): calls `POST /semantic-models/context/measure` when typing rests, and shows the estimated tokens, the share of the model's window as a bar and, when the tables are known (the wizard), the calls and context tokens of a run. Over the window it shows an error banner with the numbers. An unknown window or a failed check blocks nothing.
- **Context dialog** (`ContextButton`, `GenerationContextDialog`): in the model header (`ModelContextButton`), the suggestion panel, the regenerate dialog and the bulk dialog. It opens read-only with the text (parts joined), its authors and the character count; **Edit** shows the editor and meter. In the header and from the Context card, **Save** waits until every file is read, asks `context/impact` and shows what the change affects, with three choices: **Update only what it affects** (scope `context_change`), **Save only** and **Rebuild the whole model** (#1341, `ContextImpactStep`); it then sends `PUT .../context` with `{ parts }` and `If-Match` (files by `id` alone) and, for an update, starts the run with the new version and opens its view without the Regenerate dialog. A run that cannot start leaves a notice on the page with **Start the update**, which a reload loses (`useContextUpdate`); **Cancel**, closing or leaving takes the unsaved uploads back. A context over the window can still be saved. The read view warns when a file of the context cannot be read. In a request it offers **Use for this request only** (the parts, files included, are joined into one text) or **Save as the model's context**. Suggestions (single and bulk) save at once with `{ parts }`. A regeneration sends `contextMode: override`, `context` and `saveContext` with the run, which carries one text, so it offers the save only when neither the saved context nor the edit has files or several parts. A copper dot marks an override. A context write raises the model version without reloading the document, so unsaved form edits are kept (`modelContextInfo.tsx`).
- **Regenerate dialog**: one line names the context the run reads (`contextSummary`), next to the Context button.
- **Bulk synonyms** (`SynonymBanner`, `BulkSynonymsDialog`, `SynonymJobCard`; the job is held by `DatasetsReviewTab` through `review/useSynonymJob.ts`; words and rules in `review/synonymJob.ts`), with write access:
  - **Banner** on the Tables tab, from the person's latest job (`latest`, read when the tab opens). While a job runs: its step and percentage, with **See progress**. Suggestions waiting: "Synonyms for N fields are waiting for your review", with **Review suggestions**; N counts the fields with a usable suggestion that are in the model document and still have no synonym. A job that failed with nothing: the reason, with **Open**. Otherwise the number of fields with no synonym (`review/synonymCoverage.ts`), with **Suggest synonyms**. **Hide for now** (not offered while a job runs) lasts for the visit; for a job, this browser also remembers its id, so its banner stays away while the suggestions stay available.
  - **Opening the dialog** reads `latest` and shows the job that runs, the suggestions that wait, or why it failed. It asks for new suggestions only when there is none of these, or the suggestions were saved. A 409 `SUGGESTIONS_RUNNING` follows the running job and never cancels it. After a request that got no answer, **Retry** looks for its job before asking again.
  - **While it runs** the dialog shows the step card, polled with `usePolling`, and `ConnectionNotice` after three failed polls. Closing the window leaves the job running. **Stop** asks first (`useConfirm`), then cancels.
  - **Suggestions.** Grounded ones start ticked unless the field got a synonym meanwhile, creative ones unticked. **Ask again**, Grounded/Creative and another context start a new job and keep the choices; if the request is refused, the suggestions on screen stay. A job that failed or was stopped shows the suggestions of the answered batches, the reason and how many fields were not asked about. A field no longer in the document under its name is listed as not covered and is not saved.
  - **Save N synonyms** sends one `add_synonyms` request (at most 10 per field). Full screen on a phone.
- **Accept all** (`AcceptAllDialog`): **Accept all (N)** above the dataset list and **Accept all in this table (N)** on a dataset, both asking for unsaved changes first. The dialog shows the counts of a `dryRun`, with **Include elements whose checks failed** off by default, then applies with `If-Match`. It covers datasets and fields only.
- **Reopen** (SMS.7, `ReopenButton` in `review/ReviewParts.tsx`): an accepted or rejected dataset (`DatasetDetail`), field (`FieldPanel`), relationship (`RelationshipPanel`) or metric (`MetricPanel`) shows **Reopen** next to its decision, for writers only. It sends `PATCH .../elements/:elementId` with `{ reviewStatus: 'needs_review' }` and `If-Match`; a rejected element goes back into the document. A 409 `MODEL_VERSION_STALE` shows the stale message with **Reload**, `ELEMENT_REFERENCED` and `ELEMENT_NOT_IN_MODEL` the usual messages (`writeErrorMessage`); after success the counts and lists reload (`onChanged`). The Accept all dialog points to it for undo.

**Screenshots** (dark and light, desktop and phone): `docs/ux/screenshots/web-semantic-model-suggest-synonyms-*`, `-suggest-description-*`, `-context-*`, `-context-edit-*`, `-regenerate-context-*`, `-regenerate-context-override-*`, `-synonyms-banner-*`, `-bulk-synonyms-*`, `-accept-all-*`, `-accept-all-dataset-*`, `-reopen-*` (an accepted field with **Reopen**).

---

### 7. useSemanticModels Hook

File: `apps/web/src/hooks/useSemanticModels.ts`

**Purpose:** State management for semantic models

**State:**
```typescript
const [models, setModels] = useState<SemanticModel[]>([]);
const [total, setTotal] = useState(0);
const [page, setPage] = useState(1);
const [pageSize, setPageSize] = useState(20);
const [isLoading, setIsLoading] = useState(false);
const [error, setError] = useState<string | null>(null);
```

**Methods:**
```typescript
fetchModels({ page?, pageSize?, search?, status?, connectionId?, sortBy?, sortOrder? }, { silent? })
replaceModel(updated: SemanticModel)
exportYaml(id: string) → string
```

`fetchModels` with `silent` keeps the rows on screen and rejects when it fails; the list uses it to follow a deletion. `replaceModel` puts a model the API returned in place in the list. A model is deleted through `useDeleteSemanticModel`, not through this hook. Runs are read and cancelled through `services/semanticModelRuns.ts` and `services/api.ts`, not through this hook.

---

### 8. Routing and Navigation

**Route Definitions:**

File: `apps/web/src/App.tsx`

```tsx
<Route path="/semantic-models" element={<SemanticModelsPage />} />
<Route path="/semantic-models/new" element={<NewSemanticModelPage />} />
<Route path="/semantic-models/:id" element={<SemanticModelDetailPage />} />
<Route path="/semantic-models/runs/:runId" element={<SemanticModelRunPage />} />
<Route path="/semantic-models/:id/:tab" element={<SemanticModelDetailPage />} />
```

**Navigation:** the "Semantic models" destination in `NAVIGATION` (`apps/web/src/components/shell/navigation.ts`), shown with `semantic_models:read`.

---

## Key Patterns for Reuse

The code below is illustrative: it shows the pattern, not the current source.

### 1. Implementing an AI Agent with LangGraph

**Pattern:** State-based graph with nodes, edges, and conditional routing

**Steps:**

1. **Define agent state:**

```typescript
interface AgentState {
  runId: string;
  connectionId: string;
  selectedTables: string[];
  plan?: Plan;
  approved?: boolean;
  discoveries: Discovery[];
  model?: OSIModel;
  error?: string;
}
```

2. **Create graph nodes:**

```typescript
const planNode = async (state: AgentState): Promise<Partial<AgentState>> => {
  const plan = await llm.invoke('Create discovery plan for: ' + state.selectedTables);
  return { plan };
};

const executeNode = async (state: AgentState): Promise<Partial<AgentState>> => {
  const discoveries = await executeTools(state.plan);
  return { discoveries };
};
```

3. **Build graph:**

```typescript
const graph = new StateGraph<AgentState>()
  .addNode('plan', planNode)
  .addNode('execute', executeNode)
  .addEdge(START, 'plan')
  .addConditionalEdges('plan', (state) => state.approved ? 'execute' : END)
  .addEdge('execute', END);

const app = graph.compile();
```

4. **Execute with streaming:**

```typescript
const stream = await app.stream(initialState);
for await (const update of stream) {
  console.log('State update:', update);
  // Emit SSE event to frontend
}
```

---

### 2. SSE Streaming with Fastify Hijack

**Pattern:** Direct SSE streaming via Fastify hijack + fetch() + ReadableStream

**Backend Setup:** the run already works as a [background job](#background-runs-821), so the handler only shows it. `openSseStream` (`common/sse/sse-stream.ts`) hijacks the reply, writes the headers and sends the keep-alive; the handler follows the run and reads its row until it has ended (`agent-stream.controller.ts`).

```typescript
const { emit, end } = openSseStream(res);
const unfollow = this.runs.follow(runId, { event: emit, ended: wakeUp });
// emit run_start, then run_progress on every change, then the final event
// finally: unfollow(); end();
```

**Frontend Setup** (`AgentLog.tsx`): the request goes through `fetchWithSession`, never raw `fetch`, so a 401 refreshes the session. What goes wrong with the stream is not shown: the run works without it, and the polls follow it.

```typescript
useEffect(() => {
  if (!live) return undefined;
  const abort = new AbortController();
  const follow = async () => {
    try {
      // React StrictMode mounts twice: the first mount is gone before it asks
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (abort.signal.aborted) return;
      const response = await fetchWithSession(api, `/semantic-models/runs/${runId}/stream`, { method: 'POST', signal: abort.signal });
      if (!response.ok || !response.body) throw await errorFromResponse(response);
      const reader = response.body.getReader();
      // readBody(() => reader.read()) until done; split at '\n\n', parse each `data: <json>`, stop at the final event
    } catch {
      // The run works without its log
    }
    if (!abort.signal.aborted) onStreamEnded(); // reads the run now
  };
  void follow();
  return () => abort.abort();
}, [runId, live]);
```

**Key Points:**
- `res.hijack()` is **mandatory** for Fastify — prevents automatic `res.end()` when controller returns
- 100ms delay before fetch handles React StrictMode double-firing (cleanup aborts before request starts)
- Keep-alive heartbeat every 30s prevents proxy/CDN timeouts
- Use `fetchWithSession` + `ReadableStream` (not EventSource) for POST method + auth headers

---

### 3. Multi-Provider LLM Abstraction

**Pattern:** Factory with provider-specific implementations

**Interface:**

```typescript
interface LLMProvider {
  invoke(prompt: string): Promise<string>;
  stream(prompt: string): AsyncGenerator<string>;
}
```

**Factory:**

```typescript
class LLMService {
  private providers: Map<string, LLMProvider> = new Map();

  constructor() {
    if (process.env.OPENAI_API_KEY) {
      this.providers.set('openai', new OpenAIProvider());
    }
    if (process.env.ANTHROPIC_API_KEY) {
      this.providers.set('anthropic', new AnthropicProvider());
    }
  }

  getProvider(name?: string): LLMProvider {
    const providerName = name || process.env.LLM_DEFAULT_PROVIDER || 'openai';
    const provider = this.providers.get(providerName);
    if (!provider) {
      throw new Error(`LLM provider ${providerName} not configured`);
    }
    return provider;
  }
}
```

**Usage:**

```typescript
const llm = llmService.getProvider('openai');
const response = await llm.invoke('Generate semantic model for...');
```

---

### 4. Discovery Driver Pattern (Multi-Database Support)

**Pattern:** Interface + factory for database-specific implementations

**Discovery Interface:**

```typescript
interface DiscoveryDriver {
  listDatabases(): Promise<string[]>;
  listSchemas(database: string): Promise<Schema[]>;
  listTables(database: string, schema: string): Promise<Table[]>;
  listColumns(database: string, schema: string, table: string): Promise<Column[]>;
  getForeignKeys(database: string, schema: string, table: string): Promise<ForeignKey[]>;
  getSampleData(database: string, schema: string, table: string, limit: number): Promise<any[]>;
  getColumnStats(database: string, schema: string, table: string, column: string): Promise<ColumnStats>;
  runQuery(sql: string): Promise<QueryResult>;
}
```

**Factory Extension:**

```typescript
export function getDiscoveryDriver(dbType: string, connection: DataConnection): DiscoveryDriver {
  const driver = getDriver(dbType); // Get connection driver

  switch (dbType) {
    case 'postgresql':
      return new PostgreSQLDiscoveryDriver(driver, connection);
    case 'mysql':
      return new MySQLDiscoveryDriver(driver, connection);
    // Add more as implemented
    default:
      throw new BadRequestException(`Discovery not supported for ${dbType}`);
  }
}
```

**Implementation Example (PostgreSQL):**

```typescript
class PostgreSQLDiscoveryDriver implements DiscoveryDriver {
  async listSchemas(database: string): Promise<Schema[]> {
    const result = await this.runQuery(`
      SELECT schema_name
      FROM information_schema.schemata
      WHERE catalog_name = $1
      AND schema_name NOT IN ('pg_catalog', 'information_schema')
    `, [database]);

    return result.rows.map(r => ({ name: r.schema_name }));
  }

  async getForeignKeys(database: string, schema: string, table: string): Promise<ForeignKey[]> {
    const result = await this.runQuery(`
      SELECT
        tc.constraint_name,
        kcu.column_name,
        ccu.table_schema AS foreign_schema,
        ccu.table_name AS foreign_table,
        ccu.column_name AS foreign_column
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_schema = $1
        AND tc.table_name = $2
    `, [schema, table]);

    return result.rows.map(r => ({
      constraintName: r.constraint_name,
      column: r.column_name,
      referencedSchema: r.foreign_schema,
      referencedTable: r.foreign_table,
      referencedColumn: r.foreign_column,
    }));
  }
}
```

---

### 5. OSI Model Generation

**Pattern:** Builder pattern to construct OSI-compliant JSON

**Builder:**

```typescript
class OSIModelBuilder {
  private datasets: Dataset[] = [];
  private relationships: Relationship[] = [];
  private metrics: Metric[] = [];

  addDataset(table: Table, columns: Column[]): this {
    this.datasets.push({
      name: this.normalizeTableName(table.name),
      description: table.description,
      table: `${table.schema}.${table.name}`,
      fields: columns.map(col => ({
        name: col.name,
        type: this.mapDataType(col.type),
        description: col.description,
        primary_key: col.primaryKey,
        nullable: col.nullable,
        default_value: col.defaultValue,
      })),
    });
    return this;
  }

  addRelationship(fk: ForeignKey, implicit: boolean = false): this {
    this.relationships.push({
      name: fk.constraintName || `${fk.fromTable}_${fk.toTable}`,
      type: 'many-to-one',
      from: {
        dataset: this.normalizeTableName(fk.fromTable),
        field: fk.column,
      },
      to: {
        dataset: this.normalizeTableName(fk.toTable),
        field: fk.referencedColumn,
      },
      implicit,
    });
    return this;
  }

  addMetric(name: string, dataset: string, field: string, aggregation: string): this {
    this.metrics.push({ name, dataset, field, aggregation });
    return this;
  }

  build(): OSIModel {
    return {
      version: '1.0',
      datasets: this.datasets,
      relationships: this.relationships,
      metrics: this.metrics,
    };
  }

  private normalizeTableName(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  }

  private mapDataType(dbType: string): string {
    // Map database types to OSI types
    const typeMap: Record<string, string> = {
      'integer': 'integer',
      'bigint': 'integer',
      'varchar': 'string',
      'text': 'string',
      'timestamp': 'datetime',
      'boolean': 'boolean',
      'decimal': 'number',
      'numeric': 'number',
    };
    return typeMap[dbType.toLowerCase()] || 'string';
  }
}
```

**Usage:**

```typescript
const builder = new OSIModelBuilder();

for (const table of tables) {
  const columns = await discoveryDriver.listColumns(db, schema, table.name);
  builder.addDataset(table, columns);

  const fks = await discoveryDriver.getForeignKeys(db, schema, table.name);
  for (const fk of fks) {
    builder.addRelationship(fk, false);
  }
}

// Infer implicit relationships
const implicitRels = await inferRelationships(tables);
for (const rel of implicitRels) {
  builder.addRelationship(rel, true);
}

const osiModel = builder.build();
```

---

### 6. YAML Export

**Pattern:** JSON to YAML conversion with js-yaml

```typescript
import * as yaml from 'js-yaml';

async function exportModelAsYaml(modelId: string): Promise<string> {
  const model = await prisma.semanticModel.findUnique({
    where: { id: modelId },
  });

  if (!model || !model.model) {
    throw new NotFoundException('Model not found or has no content');
  }

  const yamlString = yaml.dump(model.model, {
    indent: 2,
    lineWidth: 120,
    noRefs: true,
  });

  return yamlString;
}
```

**Controller:**

```typescript
@Get(':id/yaml')
@Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
@Header('Content-Type', 'application/x-yaml')
@Header('Content-Disposition', 'attachment; filename="semantic-model.yaml"')
async exportYaml(
  @Param('id') id: string,
): Promise<string> {
  return this.semanticModelsService.exportYaml(id);
}
```

---

## File Inventory

The files of the first version of the feature. Later work added `sources/`, `elements/`, `drafts/`, `dataset-queries/`, `context/`, `domains/`, `interchange/`, `regeneration/`, `suggestions/` and others, named in their sections.

### Backend Files (Created)

```
apps/api/
├── prisma/
│   ├── schema.prisma                           # SemanticModel + SemanticModelRun models
│   └── migrations/
│       └── YYYYMMDDHHMMSS_add_semantic_models/
│           └── migration.sql                   # SQL migration
├── src/
│   ├── common/
│   │   └── constants/
│   │       └── roles.constants.ts              # PERMISSIONS.SEMANTIC_MODELS_* added
│   ├── semantic-models/
│   │   ├── semantic-models.module.ts           # NestJS module
│   │   ├── semantic-models.controller.ts       # CRUD endpoints
│   │   ├── semantic-models.service.ts          # Business logic
│   │   ├── agent-stream.controller.ts          # SSE streaming endpoint (Fastify hijack)
│   │   ├── dto/
│   │   │   ├── create-run.dto.ts               # Create run validation (Zod)
│   │   │   ├── update-semantic-model.dto.ts    # Update validation (Zod)
│   │   │   └── semantic-model-query.dto.ts     # List query validation (Zod)
│   │   └── agent/
│   │       ├── agent.service.ts                # Agent orchestration and graph configuration
│   │       ├── graph.ts                        # LangGraph StateGraph
│   │       ├── state.ts                        # Agent state (LangGraph Annotation.Root)
│   │       ├── utils.ts                        # JSON extraction, token tracking utilities
│   │       ├── nodes/                          # Graph nodes, one per step (see Agent Graph Flow)
│   │       ├── validation/
│   │       │   └── structural-validator.ts     # Programmatic OSI model validation
│   │       ├── prompts/                        # describe, relationships, metrics, repair and verify prompts
│   │       ├── osi/
│   │       │   ├── osi-spec.service.ts         # Dynamic OSI spec fetcher
│   │       │   ├── spec.ts                     # Static fallback spec
│   │       │   └── __tests__/
│   │       │       └── osi-spec.service.spec.ts  # 10 tests for spec service
│   │       ├── utils/
│   │       │   ├── inject-field-data-types.ts  # Programmatic data type injection
│   │       │   ├── concurrency.ts              # Lightweight concurrency limiter for parallel processing
│   │       │   ├── naming-heuristics.ts        # FK candidate generation from naming patterns
│   │       │   └── __tests__/
│   │       │       └── inject-field-data-types.spec.ts  # 16 tests for injection utils
│   │       └── types/
│   │           ├── osi.types.ts                # OSI model TypeScript types
│   │           └── relationship-candidate.ts   # Types for relationship candidates
│   ├── discovery/
│   │   ├── discovery.module.ts                 # NestJS module
│   │   ├── discovery.controller.ts             # Schema introspection endpoints
│   │   ├── discovery.service.ts                # Discovery business logic
│   │   └── dto/
│   │       └── discovery-params.dto.ts         # Validation DTOs
│   ├── llm/
│   │   ├── llm.module.ts                       # NestJS module
│   │   ├── llm.service.ts                      # Multi-provider LLM service
│   │   ├── llm-providers.controller.ts         # Provider configuration and listing endpoints
│   │   └── llm-provider.service.ts             # Stored providers
│   └── connections/
│       └── drivers/
│           ├── driver.interface.ts             # DiscoveryDriver interface added
│           ├── postgresql.driver.ts            # PostgreSQL discovery implementation
│           └── index.ts                        # getDiscoveryDriver factory (PostgreSQL, Snowflake, S3, Azure Blob, ...)
└── test/
    ├── semantic-models.integration.spec.ts     # integration tests
    ├── discovery.integration.spec.ts           # integration tests
    └── fixtures/
        └── test-data.factory.ts                # createMockSemanticModel helper
```

### Frontend Files (Created)

```
apps/web/
└── src/
    ├── components/
    │   └── semantic-models/
    │       ├── AgentLog.tsx                    # The Activity section under a run, fed by the stream
    │       ├── runs/                           # The view of a run (RunProgressView, RunProgressCard, runText) and the run report
    │       ├── wizard/                         # New semantic model: the five steps and the draft
    │       ├── tables/                         # Table list, search, pager, column preview (shared)
    │       ├── authoring/                      # Editors of one element: shared shell, relationship, metric, dataset and field editors
    │       └── review/                         # Review screens: metrics (SMQ.11), datasets and fields (SMQ.12), relationships (SMQ.13)
    ├── hooks/
    │   └── useSemanticModels.ts                # State + API integration
    ├── pages/
    │   ├── SemanticModelsPage.tsx              # List page
    │   ├── NewSemanticModelPage.tsx            # 5-step wizard (permission gate)
    │   └── SemanticModelDetailPage.tsx         # 8-tab detail view
    ├── services/
    │   ├── catalog.ts                          # Catalog API client
    │   └── api.ts                              # API functions (modified)
    ├── types/
    │   └── index.ts                            # TypeScript types (modified)
    └── __tests__/
        └── pages/
            └── SemanticModelsPage.test.tsx     # frontend tests
```

### Configuration Files (Modified)

```
apps/api/
├── package.json                                # Added: @langchain/langgraph, @langchain/openai, @langchain/anthropic, js-yaml
└── src/
    └── app.module.ts                           # Imported SemanticModelsModule, DiscoveryModule, LLMModule

apps/web/
├── package.json                                # Added: react-markdown, react-syntax-highlighter
└── src/
    ├── App.tsx                                 # Added routes: /semantic-models, /semantic-models/new, /semantic-models/:id
    └── components/
        └── shell/
            └── navigation.ts                   # The "Semantic models" destination
```

---

## Testing

### Backend Tests

#### Integration Tests: Semantic Models API

File: `apps/api/test/semantic-models.integration.spec.ts`

**Coverage (main cases):**

**GET /api/semantic-models**
- ✅ 401 if not authenticated
- ✅ 403 for viewer (no permission)
- ✅ Empty list when no models
- ✅ Paginated results
- ✅ Returns the models the caller has access to
- ✅ Search by name/description
- ✅ Filter by status
- ✅ Filter by connectionId
- ✅ Sort by name, status, createdAt, tableCount

**GET /api/semantic-models/:id**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 200 with full model JSON
- ✅ 404 for non-existent

**PATCH /api/semantic-models/:id**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 200 with updated model
- ✅ Only name/description updatable
- ✅ 404 for non-existent

**DELETE /api/semantic-models/:id**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 202 with the model in `deleting`
- ✅ 404 for non-existent
- ✅ The deletion removes the model's runs and their traces

**GET /api/semantic-models/:id/yaml**
- ✅ 401 if not authenticated
- ✅ 200 with YAML content
- ✅ Correct Content-Type header
- ✅ 404 for model with no content

**GET /api/semantic-models/:id/runs**
- ✅ 401 if not authenticated
- ✅ 200 with runs list
- ✅ Paginated results

**POST /api/semantic-models/runs**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 201 with created run
- ✅ 409 `RUN_IN_PROGRESS`
- ✅ Validation errors (400)

**GET /api/semantic-models/runs/:runId**
- ✅ 401 if not authenticated
- ✅ 200 with run status
- ✅ 404 for non-existent

**POST /api/semantic-models/runs/:runId/cancel**
- ✅ 401 if not authenticated
- ✅ 202 with cancelled status
- ✅ 409 `RUN_ENDED` if already ended

**Run:**
```bash
cd apps/api && npm test -- semantic-models.integration
```

---

#### Integration Tests: Discovery API

File: `apps/api/test/discovery.integration.spec.ts`

**Coverage (main cases):**

**GET /api/connections/:id/databases**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 200 with database list
- ✅ 404 for non-existent connection
- ✅ 404 for other user's connection

**GET /api/connections/:id/databases/:db/schemas**
- ✅ 401 if not authenticated
- ✅ 200 with schema list
- ✅ Filters out system schemas (pg_catalog, information_schema)

**GET /api/connections/:id/databases/:db/schemas/:schema/tables**
- ✅ 401 if not authenticated
- ✅ 200 with table list
- ✅ Includes row counts
- ✅ Distinguishes tables from views

**GET /api/connections/:id/databases/:db/schemas/:schema/tables/:table/columns**
- ✅ 401 if not authenticated
- ✅ 200 with column list
- ✅ Includes data types, nullability, primary keys
- ✅ Includes default values

**Discovery Driver Tests**
- ✅ PostgreSQL driver returns accurate metadata
- ✅ Foreign keys discovered correctly
- ✅ Unsupported database types return 400

**Run:**
```bash
cd apps/api && npm test -- discovery.integration
```

---

#### Unit Tests: OSI Spec Service

File: `apps/api/src/semantic-models/agent/osi/__tests__/osi-spec.service.spec.ts`

**Coverage (main cases):**

**Spec Fetching**
- ✅ Fetches spec YAML from GitHub on first call
- ✅ Fetches JSON schema from GitHub on first call
- ✅ Uses cached spec YAML on subsequent calls (within 1hr TTL)
- ✅ Uses cached JSON schema on subsequent calls
- ✅ Respects cache expiration after 1 hour

**Error Handling**
- ✅ Falls back to static spec YAML if GitHub fetch fails
- ✅ Falls back to static JSON schema if GitHub fetch fails
- ✅ Handles fetch timeout (10 seconds)

**Cache Management**
- ✅ clearCache() invalidates cached spec and schema
- ✅ getSchemaJson() returns parsed JSON schema

**Run:**
```bash
cd apps/api && npm test -- osi-spec.service
```

---

#### Unit Tests: Field Data Type Injection

File: `apps/api/src/semantic-models/agent/utils/__tests__/inject-field-data-types.spec.ts`

**Coverage (main cases):**

**injectFieldDataTypes()**
- ✅ Injects data_type, native_type, is_nullable, is_primary_key into field ai_context
- ✅ Converts string ai_context to object before injection
- ✅ Creates ai_context object if null or undefined
- ✅ Preserves existing ai_context properties
- ✅ Matches fields case-insensitively
- ✅ Skips fields that don't match any column (calculated fields)
- ✅ Handles fields with no ai_context initially
- ✅ Does not mutate original dataset
- ✅ Works with multiple fields per dataset

**injectRelationshipDataTypes()**
- ✅ Injects column_types into relationship ai_context
- ✅ Creates ai_context object if it doesn't exist
- ✅ Creates column_types with from_columns and to_columns
- ✅ Uses data_type and native_type from enriched fields
- ✅ Preserves existing ai_context properties
- ✅ Skips relationships where field not found in dataset
- ✅ Handles multi-column join keys

**Run:**
```bash
cd apps/api && npm test -- inject-field-data-types
```

---

#### Integration Tests: Table-by-Table Agent

File: `apps/api/src/semantic-models/agent/__tests__/table-by-table-agent.spec.ts`

**Coverage (main cases):**

**OSI Spec Integration**
- ✅ osiSpecText is set in initial agent state
- ✅ OSI spec YAML is included in relationships generation prompt

**Field Data Type Validation**
- ✅ Validator emits warning if field ai_context lacks data_type
- ✅ osiSpecText is available in assemble model state

**Existing tests (coverage for full agent pipeline):**
- ✅ Complete agent run generates valid semantic model
- ✅ Per-table progress tracking works correctly
- ✅ Failed tables don't block overall completion
- ✅ Partial models saved on error

**Run:**
```bash
cd apps/api && npm test -- table-by-table-agent
```

---

### Frontend Tests

File: `apps/web/src/__tests__/pages/SemanticModelsPage.test.tsx`

**Coverage (main cases):**

**Page Layout**
- ✅ Renders page title
- ✅ Renders page description
- ✅ Shows loading state

**Semantic Models Table**
- ✅ Renders table after loading
- ✅ Displays model data correctly
- ✅ Shows status chip with color (draft/generating/ready/failed)
- ✅ Displays statistics (tables, fields, relationships, metrics)

**Empty State**
- ✅ Shows empty state when no models
- ✅ Shows filtered empty state message

**Permissions**
- ✅ Shows "New Semantic Model" button with write permission
- ✅ Hides button without permission

**Search and Filters**
- ✅ Renders search input
- ✅ Renders status filter dropdown
- ✅ Renders connection filter dropdown
- ✅ Allows typing in search box
- ✅ Calls fetchModels with search param

**Actions**
- ✅ Shows View, Export YAML, Delete buttons
- ✅ Opens detail page on View click
- ✅ Downloads YAML on Export click
- ✅ Shows confirmation dialog on Delete click
- ✅ Calls `deleteSemanticModel` on confirm

**Error Handling**
- ✅ Displays error message when fetch fails
- ✅ Shows error alert

**Pagination**
- ✅ Renders pagination controls
- ✅ Shows correct rows per page options
- ✅ Calls fetchModels with page change
- ✅ Calls fetchModels with pageSize change

**Status Chips**
- ✅ Draft status shows gray chip
- ✅ Generating status shows blue chip with spinner
- ✅ Ready status shows green chip
- ✅ Failed status shows red chip

**Uses MSW (Mock Service Worker)** to mock API responses.

**Run:**
```bash
cd apps/web && npm test -- SemanticModelsPage
```

---

## Configuration

### Environment Variables

Required in `infra/compose/.env`:

```bash
# LLM Provider Configuration (at least one required)

# Default provider (openai | anthropic | azure)
LLM_DEFAULT_PROVIDER=openai
LLM_MAX_RETRIES=3  # Retry attempts for transient failures (default: 3, 0 to disable)

# OpenAI
OPENAI_API_KEY=sk-proj-...
OPENAI_MODEL=gpt-6.1-terra  # Optional, defaults to gpt-6.1-terra

# Anthropic
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-sonnet-5-6  # Optional

# Azure OpenAI
AZURE_OPENAI_API_KEY=...
AZURE_OPENAI_ENDPOINT=https://your-resource.openai.azure.com
AZURE_OPENAI_DEPLOYMENT=gpt-4o
AZURE_OPENAI_API_VERSION=2024-02-01

# Semantic Model Generation
SEMANTIC_MODEL_CONCURRENCY=5  # Default: 5, Range: 1-20 (parallel table processing)
```

**Validation:**
- Generation needs an LLM provider: one stored in Administration > LLM providers, else these variables
- Missing LLM configuration will cause semantic model generation to fail
- Other features (connections, storage, etc.) work without LLM config
- `SEMANTIC_MODEL_CONCURRENCY` is optional (defaults to 5 if not set, clamped to 1-20 range)

---

### NPM Packages

Added to `apps/api/package.json`:

```json
{
  "dependencies": {
    "@langchain/langgraph": "^1.1.4",
    "@langchain/core": "^1.1.19",
    "@langchain/openai": "^1.2.5",
    "@langchain/anthropic": "^1.3.15",
    "js-yaml": "^4.1.1"
  },
  "devDependencies": {
    "@types/js-yaml": "^4.0.9"
  }
}
```

Added to `apps/web/package.json`:

```json
{
  "dependencies": {
    "react-markdown": "^8.0.7",
    "react-syntax-highlighter": "^15.6.6"
  },
  "devDependencies": {
    "@types/react-syntax-highlighter": "^15.5.13"
  }
}
```

**Install:**
```bash
cd apps/api && npm install
cd apps/web && npm install
```

---

### Database Migration

Run migration to create `semantic_models` and `semantic_model_runs` tables:

```bash
cd apps/api && npm run prisma:migrate:dev
```

Or in production:

```bash
cd apps/api && npm run prisma:migrate
```

---

### Seed Permissions

The permissions are automatically seeded when running:

```bash
cd apps/api && npm run prisma:seed
```

This creates:
- `semantic_models:read` → Admin, Contributor, Viewer
- `semantic_models:write` → Admin, Contributor
- `semantic_models:delete` → Admin, Contributor
- `semantic_models:generate` → Admin, Contributor

---

## Summary

The Semantic Models feature provides an AI-powered, autonomous way to generate semantic models from database connections. It demonstrates:

- **Advanced agent architecture** using LangGraph with table-by-table pipeline
- **Real-time progress streaming** via direct SSE with Fastify hijack
- **Multi-provider LLM support** with pluggable architecture
- **Pinned OSI specification fetching** with a bundled fallback
- **Hybrid metadata enrichment** combining LLM descriptions with programmatic data type injection
- **Zero hallucination on technical metadata** through programmatic field data type injection
- **Intelligent relationship inference** beyond explicit foreign keys
- **Discovery** for PostgreSQL, Snowflake, S3 and Azure Blob (extensible to other DBs)
- **Security and safety** with read-only queries, timeouts, and row limits
- **RBAC enforcement** at API and UI levels
- **Type safety** with TypeScript and Zod validation
- **Testability** with unit and integration tests
- **Downstream correctness** enabling accurate SQL generation in Data Agent

**Key Innovations:**

1. **Spec Fetching**: Uses the pinned OSI release from GitHub with graceful fallback
2. **Programmatic Type Injection**: Zero LLM hallucination on data types by injecting from database system catalogs
3. **Table-by-Table Pipeline**: ~80% token reduction vs ReAct while improving quality
4. **Parallel Table Processing**: 5-10x speedup with configurable concurrency (no quality degradation)
5. **Enriched ai_context**: Field and relationship metadata flows to Neo4j ontology and Data Agent for correct SQL generation

This specification serves as both documentation and a blueprint for building AI-powered features with agent-based workflows that balance LLM creativity with programmatic precision.
