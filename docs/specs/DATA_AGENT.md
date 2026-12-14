# Data Agent Feature Specification

## Table of Contents

1. [Feature Overview](#feature-overview)
2. [Architecture](#architecture)
3. [Dataset Discovery Pipeline](#dataset-discovery-pipeline)
4. [Multi-Phase Agent Architecture](#multi-phase-agent-architecture)
5. [Phase Descriptions](#phase-descriptions)
6. [Sub-Task Decomposition](#sub-task-decomposition)
7. [Conditional Routing](#conditional-routing)
8. [Clarifying Questions](#clarifying-questions)
8. [Follow-up Questions and Conversation Context](#follow-up-questions-and-conversation-context)
9. [User Preferences / Memory](#user-preferences--memory)
10. [Chat Sharing](#chat-sharing)
11. [State Schema](#state-schema)
12. [Tool Definitions](#tool-definitions)
13. [SSE Streaming](#sse-streaming)
14. [Message Metadata](#message-metadata)
15. [Database Schema](#database-schema)
16. [API Endpoints](#api-endpoints)
17. [Security](#security)
18. [RBAC Permissions](#rbac-permissions)
19. [Embedding Service](#embedding-service)
20. [Neo4j Vector Search](#neo4j-vector-search)
21. [Docker Python Sandbox](#docker-python-sandbox)
22. [Frontend Components](#frontend-components)
23. [Model Selection](#model-selection)
24. [Configuration](#configuration)
25. [Token Usage Tracking](#token-usage-tracking)
26. [LLM Interaction Tracing](#llm-interaction-tracing)
27. [File Inventory](#file-inventory)
28. [Testing](#testing)
29. [Packages](#packages)
30. [Web Search](#web-search)

---

## Feature Overview

The Data Agent feature enables natural language querying and analysis of data through ontology graphs. Users interact with a ChatGPT-style interface where a multi-phase AI agent decomposes complex questions, discovers datasets, builds validated SQL, executes queries, verifies results with mandatory Python checks, and synthesizes narrative answers with data lineage.

### Core Capabilities

- **Multi-Phase Analytical Pipeline**: 6 specialized phases (Planner, Grounding, SQL Builder, Executor, Verifier, Explainer); Grounding makes no LLM call with structured artifacts
- **Sub-Task Decomposition**: Complex questions automatically broken into ordered execution steps with dependencies
- **Clarifying Questions**: Planner detects critical ambiguities and requests user clarification before running the expensive pipeline, saving compute and improving accuracy
- **User Preferences / Memory**: Persistent per-user preferences (global and ontology-scoped) injected into prompts, reducing repeated clarifications and tailoring responses over time
- **Intelligent Dataset Discovery**: Vector similarity search + graph relationship navigation for join path discovery
- **Semantic Model as Source of Truth**: Full YAML schemas from the semantic model are injected into every phase, ensuring column names, types, and expressions match the authoritative model
- **Mandatory Verification Gate**: Python-based validation of SQL results with automatic revision loops
- **Validate then execute**: each query is checked with a warehouse dry run (`EXPLAIN`), repaired once if it fails, then run once on a pooled connection with the row cap pushed to the warehouse (DA2.11)
- **Python Analysis Sandbox**: Isolated Docker environment for data analysis and chart generation
- **Conversational History**: Persistent chat threads with full context retrieval and metadata
- **Real-Time Phase Progress**: SSE streaming of phase transitions, sub-task execution, and tool calls
- **ChatGPT-Style UI**: Modern chat interface with phase indicators, verification badges, and data lineage

### Use Cases

1. **Complex Analytical Questions**: "Why is Houston underperforming?" → Multi-step decomposition with variance analysis
2. **Cross-Dataset Joins**: Automatic discovery of join paths through ontology graph relationships
3. **Data Quality Validation**: Verifier catches grain issues, duplicate joins, and incorrect aggregations
4. **Exploratory Analysis**: Progressive execution with Python-based statistical analysis and charts
5. **Auditable Results**: Full data lineage tracking datasets, joins, filters, time windows, and grain

### Current Limitations

- **PostgreSQL Only**: Agent currently supports PostgreSQL databases (discovery limitations)
- **Read-Only Access**: No data modification capabilities (safety constraint)
- **Single Ontology per Chat**: Each conversation scoped to one ontology
- **30s Query Timeout**: Long-running queries will timeout
- **512MB Sandbox Memory**: Large dataset processing may hit memory limits
- **3 Revision Cycles**: Verifier allows maximum 3 revision attempts before returning with caveats
- **No External Network**: Python sandbox cannot access external APIs or packages beyond pre-installed

---

## Architecture

The Data Agent uses a multi-service architecture combining NestJS backend, Neo4j vector search + graph navigation, LangGraph StateGraph with 6 phases, and Docker-isolated Python execution:

```
┌──────────────────────────────────────────────────────────────────────┐
│                          Frontend Layer                              │
│  React + Material UI + SSE Streaming                                 │
│                                                                       │
│  ChatSidebar (conversation list)                                     │
│  ChatView (message display + PhaseIndicator)                         │
│  ChatInput (textarea with Enter to send)                             │
│  ChatMessage (verification badge + data lineage)                     │
│  ToolCallAccordion (grouped by phase + step)                         │
│  WelcomeScreen (empty state with suggestions)                        │
│  NewChatDialog (ontology selection)                                  │
└────────────────────────────┬─────────────────────────────────────────┘
                             │ HTTPS (Nginx)
                             │ REST API + SSE
                             ▼
┌──────────────────────────────────────────────────────────────────────┐
│                          Backend Layer                               │
│  NestJS + Fastify + TypeScript                                       │
│                                                                       │
│  DataAgentController (CRUD REST API)                                 │
│           ↓                                                           │
│  DataAgentService (Business Logic, PostgreSQL CRUD)                  │
│           ↓                                                           │
│  AgentStreamController (SSE streaming endpoint)                      │
│           ↓                                                           │
│  DataAgentAgentService (StateGraph orchestration)                    │
│           ↓                                                           │
│  ┌───────────────────────────────────────────────────────────────┐  │
│  │ Dataset Discovery Pipeline (pre-graph)                        │  │
│  │   1. Embed question (OpenAI) → 2. Vector search (Neo4j)      │  │
│  │   3. Fetch YAML schemas (Neo4j) → 4. Load preferences (PG)   │  │
│  └───────────────────────────────────────────────────────────────┘  │
│           ↓                                                           │
│  ┌───────────────────────────────────────────────────────────────┐  │
│  │ Multi-Phase StateGraph (LangGraph)                            │  │
│  │                                                                │  │
│  │  START → [Planner] ──────────→ [Grounding] ──→ [SQL Builder] │  │
│  │              │                       │              │         │  │
│  │              │ (simple)              │              │         │  │
│  │              ↓                       │              │         │  │
│  │          [Executor] ←────────────────┴──────────────┘         │  │
│  │              │                                                 │  │
│  │              ↓                                                 │  │
│  │          [Verifier] ─────→ [Explainer] → END                  │  │
│  │              │                                                 │  │
│  │              │ (fail, revisions < 3)                          │  │
│  │              ↓                                                 │  │
│  │          [SQL Builder] (revision loop)                        │  │
│  │                                                                │  │
│  │  Tools per Phase:                                             │  │
│  │  - Planner: none (structured output)                          │  │
│  │  - Grounding: none (no LLM; join path resolver)               │  │
│  │  - SQL Builder: none (structured output + join check)         │  │
│  │  - Executor: query_database, run_python                      │  │
│  │  - Verifier: run_python (validation checks)                  │  │
│  │  - Explainer: run_python (charts)                            │  │
│  └───────────────────────────────────────────────────────────────┘  │
│                                                                       │
│  EmbeddingService (OpenAI text-embedding-3-small)                    │
│           ↓                                                           │
│  NeoVectorService (vector similarity search in Neo4j)                │
│  NeoOntologyService (relationship navigation + join paths)           │
└─────────────┬────────────────┬────────────────┬────────────────────┘
              │                │                │
              ▼                ▼                ▼
┌──────────────────┐  ┌─────────────────┐  ┌──────────────────────┐
│   PostgreSQL     │  │   Neo4j Graph   │  │  Python Sandbox      │
│                  │  │                 │  │  (Docker Container)  │
│ - data_chats     │  │ - Dataset nodes │  │                      │
│ - data_chat_     │  │   with vector   │  │ - Flask server       │
│   messages       │  │   embeddings    │  │ - pandas, numpy      │
│                  │  │ - YAML schemas  │  │ - matplotlib         │
│ - Conversation   │  │   (field-level) │  │ - 512MB memory       │
│   history        │  │ - RELATES_TO    │  │ - Read-only FS       │
│ - Metadata with  │  │   edges (joins) │  │ - No network         │
│   phase artifacts│  │ - Vector index  │  │                      │
│                  │  │ - Join path     │  │                      │
│                  │  │   discovery     │  │                      │
└──────────────────┘  └─────────────────┘  └──────────────────────┘
```

### System Components

#### Backend Modules
- **DataAgentModule**: Main feature module
- **DataAgentService**: CRUD operations for chats and messages
- **DataAgentAgentService**: StateGraph creation and execution (replaces ReAct agent)
- **AgentStreamController**: SSE streaming endpoint
- **PreferencesService**: CRUD and effective preference resolution for user preferences
- **EmbeddingService**: Multi-provider embedding generation (OpenAI)
- **NeoVectorService**: Vector index management and similarity search
- **NeoOntologyService**: Relationship navigation and join path discovery (NEW methods)
- **SandboxService**: Python code execution client
- **DiscoveryService**: Database schema discovery and query execution

#### Frontend Components
- **DataAgentPage**: Full-page layout with sidebar + chat area
- **ChatSidebar**: Conversation list with search, grouping, rename/delete
- **ChatView**: Message display with PhaseIndicator showing 6-phase progress; Tune icon for PreferencesDialog
- **ChatMessage**: Individual message bubble with verification badge, data lineage, and inline ClarificationCard
- **PhaseIndicator**: MUI Stepper showing current phase (NEW)
- **ToolCallAccordion**: Collapsible tool execution display grouped by phase + step (UPDATED)
- **ChatInput**: Auto-resize textarea with Enter to send, ModelSelector for provider selection
- **ModelSelector**: Compact MUI Select showing enabled providers
- **ClarificationCard**: Inline card for clarifying questions with Answer / Proceed options (NEW)
- **PreferencesDialog**: Two-tab dialog for managing global and ontology-scoped preferences (NEW)
- **PreferenceSuggestionBanner**: Per-suggestion save/dismiss banner for ask-mode auto-capture (NEW)
- **WelcomeScreen**: Empty state with suggestion cards
- **NewChatDialog**: Ontology selection for new chats

#### External Services
- **Neo4j**: Vector index on Dataset nodes + RELATES_TO edges for join paths
- **PostgreSQL**: Chat and message persistence
- **Docker Sandbox**: Isolated Python execution environment
- **OpenAI API**: Embedding generation (text-embedding-3-small)
- **LLM Provider**: Chat completion (OpenAI, Anthropic, or Azure)

---

## Dataset Discovery Pipeline

Before the multi-phase LangGraph StateGraph is invoked, the `DataAgentAgentService` grounds the question: it calls `GroundingService.buildContextPack` (`apps/api/src/ontologies/grounding/`, DA2.6), which returns one **context pack** that the LLM phases read. Grounding runs on **every user question** and makes **no LLM call**.

### Pipeline Steps

```
User Question
      |
      v
[1. History + preferences]  ── last 10 messages (PostgreSQL), effective preferences
      |
      v
[2. Embed the question]     ── 1 embedding call (OpenAI text-embedding-3-small)
      |                        on failure: lexical match only (warning question_embedding_failed)
      v
[3. Scoped retrieval]       ── this ontology only:
      |                        - exact cosine over Field, Metric, Dataset embeddings
      |                          (NeoVectorService.searchScoped, vector.similarity.cosine)
      |                        - lexical match of words and 2-3 word phrases against
      |                          names, labels and synonyms (cached name list)
      |                        - reciprocal rank fusion per node type
      |                        - field and metric hits roll up to datasets
      v
[4. Candidates]             ── top datasets (dataAgent.grounding.maxDatasets, default 12)
      |                        + datasets USES-linked from matched metrics
      |                        + datasets in the previous answer's lineage
      v
[5. Join resolution]        ── JoinPathResolverService over the candidates;
      |                        bridge datasets added with role "bridge"
      v
[6. YAML fetch + trimming]  ── schemas of candidates and bridges; trimmed to matched
      |                        fields, keys, time fields and join columns when over
      |                        dataAgent.grounding.schemaTokenBudget (default 30,000)
      v
 Context pack → graph.invoke()
```

### The context pack

```typescript
interface ContextPack {
  datasets: Array<{ name, source, description, yaml, role: 'candidate' | 'bridge',
                    matchedFields: string[], score, reasons, trimmed }>;
  joins: { status: 'ok' | 'ambiguous' | 'not_connected' | 'unknown_dataset' | 'single',
           tree?, alternatives?, disconnected?, groups? };
  relationships: TopologyEdge[];   // every declared edge among pack datasets; from = many side
  metrics: Array<OntologyMetric & { expression: string; matched: boolean }>;
  modelContext: string | null;     // model description + ai_context (graph v2)
  model: OntologyModelContext | null;
  valueMatches: [];                // filled by DA2.14
  verifiedExamples: Array<{ id, question, sql, notes, score, datasets }>;  // DA2.15, active only, score >= threshold
  preferences;                     // passed through
  timings: { embeddingMs, retrievalMs, resolveMs, yamlFetchMs, totalMs };
  retrieval: Array<{ node, type: 'dataset' | 'field' | 'metric', score, source: 'vector' | 'lexical' | 'both' }>;
  retrievalMode: 'fields' | 'datasets' | 'lexical';
  trimming: { applied, budgetTokens, estimatedTokensBefore, estimatedTokensAfter, trimmedDatasets };
  ontologyDatasetCount: number;
  warnings: string[];              // question_embedding_failed, field_embeddings_missing,
                                   // vector_search_failed, schemas_trimmed, verified_queries_failed
}
```

Types: `apps/api/src/ontologies/grounding/grounding.types.ts`.

### Key Points

- **Scoped, exact retrieval.** Each search matches nodes by label and `ontologyId` and scores them with `vector.similarity.cosine` (Neo4j 5.18+). No approximate index is used, so another ontology's nodes can never crowd out or leak into the result (the old shared-index `searchSimilar` returned at most 40 hits for all ontologies, then filtered).
- **Columns are searchable.** `Field` and `Metric` nodes have embeddings, so a question about one column of a wide table finds that table.
- **Fusion and roll-up.** Reciprocal rank fusion (k = 60) combines the vector and lexical rankings per node type. A dataset's score is its best hit (its own, one of its fields, or a matched metric) plus a small bonus per extra hit (at most 5).
- **Matched metrics** are those that matched lexically or are among the two best vector hits. The datasets they use join the candidates beyond the cap. The pack's `metrics` lists matched metrics first, then metrics whose datasets are all in the pack, with the expression for the connection's dialect.
- **Bridges.** The resolver adds intermediate datasets needed to join the candidates; they enter the pack with `role: 'bridge'` and their YAML. Candidates that cannot be joined stay in the pack; `joins.status` is `not_connected` and `joins.groups` gives each connected group's own resolution.
- **Fallback for version 1 graphs.** An ontology without field embeddings (graph version 1, or not embedded) uses dataset-level scoped search and logs a hint to rebuild the ontology (`POST /api/ontologies/:id/rebuild`).
- **Caching.** The name catalog (datasets, fields, metrics, model context; no YAML) and the join topology are cached per ontology and dropped on rebuild and delete.
- **Wiring.** The Planner receives the pack's datasets (`relevantDatasets`, `relevantDatasetDetails`), metrics and model context (`semanticContext`). The Planner also gets the declared relationships among the pack's datasets (`contextPack.relationships`) and, by name only, the other datasets of the ontology (`ontologyDatasetNames`, from the resolver's cached topology). The whole pack is in the graph state as `contextPack`; the Grounding phase validates the Planner's dataset names against the ontology and resolves each step's join tree (DA2.7).
- If the ontology has no datasets the agent answers with the `no_datasets` error. If it has datasets but nothing matched, the graph still runs; the Planner sees the other datasets by name.
- **Preferences** include both global and ontology-scoped user preferences, resolved via override logic (ontology-scoped overrides global for same key).

### Settings

`dataAgent.grounding` in system settings (`PATCH /api/system-settings`):

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `maxDatasets` | 12 | 1-50 | Retrieved datasets that become candidates (metric-linked, lineage and bridge datasets are added on top) |
| `schemaTokenBudget` | 30000 | 1000-200000 | Estimated tokens (characters / 4) of dataset YAML before trimming starts |

`dataAgent.conversation` (DA2.16):

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `contextBudgetTokens` | 6000 | 1000-50000 | Estimated tokens (characters / 4) of the conversation context (previous turn summaries and messages); the oldest content is dropped first. See [Follow-up Questions](#follow-up-questions-and-conversation-context) |

**Lineage datasets.** The datasets of the most recent data answer join the candidate set: `metadata.turnSummary.datasets` when present (DA2.16), else `metadata.dataLineage.datasets`.

`dataAgent.fastPath` (DA2.13):

| Setting | Default | Meaning |
|---|---|---|
| `enabled` | true | Route each question with one router call and answer simple questions with one checked query. Off: every question starts at the Planner. See [Fast path](#fast-path-router-and-simple-tier-da213) |

`dataAgent.verifiedQueries` (DA2.15):

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `threshold` | 0.75 | 0-1 | Minimum cosine similarity between the question and a verified query's question |
| `maxExamples` | 3 | 0-10 | Verified examples put in the context pack (0 turns retrieval off) |

### Verified queries (DA2.15)

A verified query is a question and the SQL that answers it, approved by a person for one ontology (table `data_agent_verified_queries`).

- **Who creates them.** Only a signed-in user with `ontologies:write`, through `POST/PATCH/DELETE /api/ontologies/:id/verified-queries[/:queryId]` and `POST …/:queryId/validate` (listing needs `ontologies:read`). No agent node, tool, MCP call, job or model output creates or changes one; `test/architecture/verified-queries.spec.ts` checks that the write methods are called only from the controller and that the data agent, MCP and OAuth code cannot reach the service. The web offers "Mark as verified" on an answer (the executed SQL, the message as `sourceMessageId`) and a "Verified queries" tab on the ontology page.
- **Saving.** The SQL goes through the read-only validator for the connection's dialect, then a dry run on the connection (`DiscoveryService.validateQuery`, DA2.11: EXPLAIN or the engine's equivalent; a driver that cannot dry-run reports `skipped`). A query that fails either step cannot be saved as active (400 with `details: { stage, error }`); it may be saved as `disabled`. The question is embedded on save and when it changes. Audit events `verified_query.created`, `verified_query.updated` and `verified_query.deleted` carry ids and field names only, never the question or SQL.
- **Retrieval.** `GroundingService` compares the question embedding with the ontology's active verified queries (cosine similarity), keeps those at or above `threshold`, best first, at most `maxExamples`, and returns them with their scores in `contextPack.verifiedExamples`. Datasets the example SQL references join the candidates with the reason `verified`. A failure only adds the `verified_queries_failed` warning.
- **Use.** The Planner and SQL Builder prompts get a separate section, "Verified question and SQL pairs for this ontology" (`buildVerifiedExamplesSection`), with the rule: follow the example's structure, change only literals and the time window, and do not copy an example that does not answer the question.
- **Label.** When a generated or repaired SQL statement matches an example after normalisation (comments, literals, quoting, case and whitespace ignored), the assistant message metadata gets `verifiedQueryUsed: { id, question }`; `verifiedExamples: [{ id, score }]` lists what was offered. The web shows the chip "Based on a verified query"; the MCP `ask_question` result carries `verifiedQueryUsed`.
- **Staleness.** A successful rebuild (`POST /api/ontologies/:id/rebuild`) dry-runs every active verified query again, disables the ones that fail (with `lastValidationError`) and returns `verifiedQueries: { checked, disabled: [{ id, question, error }] }`; the web lists them after the rebuild and on the Verified queries tab.

### SSE Events

The pipeline emits two SSE events to enable frontend progress display:

| Event Type | Payload | Description |
|------------|---------|-------------|
| `discovery_start` | `{}` | Pre-fetch pipeline started |
| `discovery_complete` | `{ embeddingDurationMs, vectorSearchDurationMs, yamlFetchDurationMs, matchedDatasets, datasetsWithYaml, preferencesLoaded, timings, retrieval, retrievalMode, packDatasets, joinStatus, trimmed, warnings }` | Grounding complete. The first six fields are kept for the web panel: `vectorSearchDurationMs` is retrieval time, `matchedDatasets` the candidates with their rolled-up score, `datasetsWithYaml` the number of pack datasets |

**Example events**:

```typescript
// Discovery start
event: discovery_start
data: {}

// Discovery complete
event: discovery_complete
data: {"embeddingDurationMs":342,"vectorSearchDurationMs":89,"yamlFetchDurationMs":67,"matchedDatasets":[{"name":"og_field_dw","score":0.92},{"name":"og_well_dw","score":0.87},{"name":"og_district_dw","score":0.83}],"datasetsWithYaml":3,"preferencesLoaded":2}
```

### Message Metadata

The discovery results are persisted in the `discovery` field of message metadata for historical display:

```typescript
discovery?: {
  embeddingDurationMs: number;
  vectorSearchDurationMs: number;
  yamlFetchDurationMs: number;
  matchedDatasets: Array<{ name: string; score: number }>;
  datasetsWithYaml: number;
  preferencesLoaded: number;
  // DA2.6 (optional; absent on older messages)
  timings?: { embeddingMs; retrievalMs; resolveMs; yamlFetchMs; totalMs };
  retrieval?: Array<{ node; type; score; source }>;
  retrievalMode?: 'fields' | 'datasets' | 'lexical';
  packDatasets?: Array<{ name; source; role: 'candidate' | 'bridge'; trimmed: boolean }>;
  joinStatus?: string;
  trimmed?: boolean;
  warnings?: string[];
}
// DA2.15 (top-level metadata, optional)
verifiedQueryUsed?: { id: string; question: string };
verifiedExamples?: Array<{ id: string; score: number }>;
```

### Frontend Display

The `AgentInsightsPanel` displays a "Dataset Discovery" section at the top of the panel showing:
- Candidate datasets with their retrieval score (a reciprocal rank fusion score since DA2.6, not a cosine similarity)
- Number of YAML schemas loaded
- Number of user preferences applied
- Timing breakdown for each pipeline step (embedding, vector search, YAML fetch)

Both live mode (from SSE stream events) and history mode (from persisted message metadata) are supported.

---

## Multi-Phase Agent Architecture

The Data Agent uses a custom LangGraph StateGraph with 6 specialized phase nodes. Each phase produces a structured artifact consumed by the next phase. A mandatory verification gate blocks incorrect answers with automatic revision loops (up to 3 cycles).

### Phase Pipeline Diagram

```
START
  |
  v
[Planner] ─────────────────────────────────────────────────────┐
  |                                       |                     |
  | (data: simple                        | (clarify)           | (conversational)
  |  or analytical)                      v                     v
  |                                    [END]               [Explainer] ──> END
  |                               clarification_needed     (direct answer)
  v
[Grounding] (no LLM) ───────────────────────────────┐
  |                                                  |
  | (cannotAnswer=null)                            | (cannotAnswer set:
  |                                                  |  missing dataset or
  |                                                  |  no declared join path)
  v                                                  v
[SQL Builder] ───> [Executor]                   [Explainer] ──> END
                       |                        (helpful refusal)
                       v
                  [Verifier]
                       |
      ┌────────────────┼────────────────────┐
      |                |                    |
  (pass)        (fail,             (fail,
      |         revisions<3)       revisions>=3)
      v                |                    |
 [Explainer] ──> END   |                    |
                       v                    v
            [SQL Builder]           [Explainer]
           (revision loop)       (with caveats)
```

### Key Architectural Decisions

1. **Structured Artifacts**: Each phase emits a typed artifact (PlanArtifact, JoinPlanArtifact, QuerySpec[], etc.) stored in state
2. **Sub-Task Decomposition**: Planner ALWAYS decomposes questions into ordered steps with strategies (sql, python, sql_then_python)
3. **Grounding is the Ontology Gatekeeper, in code**: ALL data-touching queries go through the Grounding phase, which validates every dataset the Planner named against the ontology's topology and resolves each SQL step's join tree with `JoinPathResolverService`. Only Grounding (and the SQL Builder's join check) can determine that the ontology cannot answer a query (via `cannotAnswer`). No LLM call navigates the ontology.
4. **Clarification Early Exit**: When the Planner detects critical unresolvable ambiguity, it returns `__end__` before running any expensive phases; conversation resumes with context on the next invocation
5. **User Preferences Injection**: Global and ontology-scoped preferences are loaded before graph execution and injected into Planner and Explainer prompts; ontology-scoped overrides global for the same key
6. **Mandatory Verification**: All analytical queries require Python validation; failures trigger a SQL Builder revision
7. **Validate then execute**: SQL steps are dry-run (`EXPLAIN`) before the single full execution; a failed dry run gets one repair
8. **Join Path Resolution**: Grounding resolves the join tree per plan step, over that step's datasets only (not over all context pack candidates, which are often ambiguous together), with bridge datasets, alternatives when ambiguous, and "not connected" when no declared path exists (`docs/specs/ONTOLOGIES.md`, join path resolver)
9. **No ReAct Loop**: Every LLM phase is a single call (structured output where needed); the Navigator's tool loop was removed in DA2.7
10. **Semantic Model YAML as First-Class Data**: The YAML from the semantic model (stored on Neo4j Dataset nodes) is the authoritative schema. It flows through the entire pipeline: in the context pack for the Planner, carried in JoinPlanArtifact (step datasets and bridge tables) for the SQL Builder, and passed to Executor repair and Python generation prompts. No phase guesses column names.
11. **Conversational Short-Circuit**: Purely conversational questions (no data needed) route directly from Planner to Explainer, bypassing all data phases. These include schema questions, explanations, and conceptual questions.
12. **Model and effort per phase (DA2.9)**: `DataAgentAgentService` calls `LlmService.getPhaseModels(provider, providerConfig)` once per message and passes the map into the graph as `phaseModels` (`DataAgentGraphDeps`). Each node takes its phase's model; there is no longer a separate "structured model without reasoning".

### Model per phase

| Graph node / call | Phase key | Default effort (OpenAI) |
|---|---|---|
| Router (DA2.13) | `router` | lowest the model accepts |
| Validate: simple query repair (DA2.13) | `repair` | lowest |
| Planner | `planner` | provider-level, else `medium` |
| Grounding | none (no LLM call) | n/a |
| SQL Builder | `sql` | provider-level, else `medium` |
| Executor: analysis Python | `sql` | provider-level, else `medium` |
| Executor: SQL repair | `repair` | lowest |
| Executor: chart spec | `chart` | lowest |
| Verifier | `verifier` | `low` |
| Explainer | `explainer` | lowest |

Settings: `agentConfigs.dataAgent[provider].phases` (`docs/specs/SETTINGS.md`). Effort values, the model capability table and the temperature rules: `docs/specs/LLM-PROVIDERS.md`. On Anthropic, thinking stays off for `router`, `planner`, `sql` and `chart` (forced tool calls). The map and the trace-to-phase mapping live in `apps/api/src/data-agent/agent/phase-models.ts`; without a phase map (older callers, tests) the graph keeps the previous `llm` / `structuredLlm` wiring.

### Fast path: router and simple tier (DA2.13)

With `dataAgent.fastPath.enabled` on (the default), the graph starts at the **Router** instead of the Planner. One structured LLM call (phase `router`, purpose `route`, schema `route_question`) gets the whole context pack and returns the route, the intent, the ambiguities, the clarification questions and, for a simple question, the SQL:

| Route | What happens next |
|---|---|
| `simple` (with a query) | **Validate** (no LLM unless a repair is needed), then Executor, Verifier (code checks only), Explainer |
| `analytical` | Planner, then the full pipeline as before |
| `conversational` | Explainer (direct answer), as before |
| `clarify` | END with `clarification_needed`, as before (the Planner's clarification rules, shared through `prompts/clarification.prompt.ts`; at round 3 the router does not ask again) |

A simple question therefore makes **2 LLM calls** (`route`, `narrative`); 3 when the query needs one repair. The Verifier's code checks (#116) run on every tier, so a simple-tier answer is checked for grain, join fan-out and the reconcile query like any other.

**Validate** (`nodes/validate.node.ts`, `utils/simple-query-check.ts`) checks the router's query in code before anything runs:

- every dataset in `datasetsUsed` belongs to the ontology, and every table the SQL names is listed;
- every join in `relationshipsUsed` is a declared relationship, and the datasets are connected by them (a missing bridge dataset is named, with the resolver's path);
- every quoted column exists in the dataset YAML (conservative: unquoted names are left to the dry run);
- the join tree is classified with `classifyFanOut` over `measureDatasets`; a fan-out or multi-fact tree needs a `reconcileSql`, which the Executor runs and the Verifier compares;
- the dry run (`DiscoveryService.validateQuery`) passes; the Executor then skips its own dry run (`QuerySpec.dryRunPassed`).

On a failure Validate emits `simple_check_failed` and makes **one** repair call (phase `validate`, model of the `repair` phase, purpose `simple_query_repair`; the router's system prompt is reused, so the cached prefix is the same). If the repaired query still fails, the question is **escalated**: `route_escalated` is emitted, the Planner runs with an "Escalated from the Fast Path" section that names the violations, and the answer carries the caveat that the multi-step pipeline answered it. A router call that fails twice (purpose `route_retry`) escalates the same way instead of failing the message. A failure found by the Verifier on the simple tier goes to one SQL Builder revision, as on the analytical tier.

With the setting off the graph is the previous one (START goes to the Planner); no router or validate node is added.

`metadata.routing` (every new assistant message; absent on older ones):

```typescript
routing?: {
  fastPath: boolean;           // false when the setting was off
  route: 'simple' | 'analytical' | 'conversational' | 'clarify' | null;  // null: router failed or fast path off
  tier: 'simple' | 'analytical' | 'conversational';
  escalated: boolean;
  escalationReason?: string;
  repairs: number;             // 0 or 1
  violations?: string[];       // first attempt's check failures
  fanOut?: string;             // classification of the simple query's join tree
}
```

The web shows a "Route" section in the insights panel (tier, escalation reason, first-attempt violations), the phases `Route` and `Check` in the progress indicator, and the plan, lineage and SQL of a simple-tier message from the router and validate artifacts (or, on reload, their traces). The MCP `ask_question` tool runs the same graph; its progress messages come from `phase_start` descriptions ("Routing the question", "Checking the query against the ontology").

---

## Phase Descriptions

### Phase 1: Planner

**Purpose**: Decompose user question into ordered sub-tasks with execution strategies.

**Inputs**:
- `userQuestion`: Raw user query
- `conversationContext`: Conversation context v2 (DA2.16): the last 3 data turns as structured summaries with the full SQL of the most recent one, plus recent message text, within a token budget (see [Follow-up Questions](#follow-up-questions-and-conversation-context))
- `previousTurn`: The most recent data turn's `TurnSummary`, or null; drives the follow-up prompt section
- `relevantDatasets`: Names of the context pack's datasets (candidates and bridges)
- `relevantDatasetDetails`: The context pack's dataset schemas (YAML, possibly trimmed)

**Output**: `PlanArtifact`
```typescript
{
  complexity: 'simple' | 'analytical' | 'conversational',
  intent: string,
  metrics: string[],
  dimensions: string[],
  timeWindow: string | null,
  filters: string[],
  grain: string,
  ambiguities: Array<{ question: string; assumption: string }>,
  acceptanceChecks: string[],
  followUpOf: 'previous' | null,   // DA2.16: the question builds on the previous data answer
  steps: Array<{
    id: number,
    description: string,
    strategy: 'sql' | 'python' | 'sql_then_python',
    dependsOn: number[],
    datasets: string[],
    expectedOutput: string,
  }>,
}
```

**Tools**: None (pure structured output)

**Failure handling** (DA2.2, #110): if structured output throws or returns no plan, the Planner retries once. If the retry also fails, it returns `plan: null` and `error: 'Planning failed: <reason>'`; `routeAfterPlanner` ends the graph, and the service stores the message with status `failed`, a clear error text and `metadata.error: 'planning_failed'`, and emits `message_error` with `code: 'planning_failed'`. No plan is invented and no data is queried.

**Key Behavior**:
- ALWAYS produces sub-task list (even for simple questions, may be single step)
- `complexity: 'simple'` triggers short-circuit to Executor (skip Navigator/SQL Builder/Verifier)
- `complexity: 'analytical'` triggers full pipeline
- Each step specifies:
  - `strategy: 'sql'` → query database only
  - `strategy: 'python'` → analysis/visualization only (uses prior step results)
  - `strategy: 'sql_then_python'` → query then analyze
- `dependsOn` creates execution order (e.g., step 3 needs results from steps 1 and 2)
- When `relevantDatasetDetails` is available, the Planner prompt includes full YAML schema blocks for each dataset, enabling informed step decomposition with knowledge of available columns and types

**Example**:
Question: "Why is Houston underperforming?"
```typescript
{
  complexity: 'analytical',
  intent: 'Identify revenue drivers for Houston vs peer stores',
  metrics: ['revenue', 'order_count', 'avg_order_value'],
  dimensions: ['store_city', 'time_period'],
  timeWindow: 'last 6 months',
  filters: [],
  grain: 'store-month',
  steps: [
    { id: 1, description: "Get monthly revenue per store", strategy: "sql", dependsOn: [], datasets: ["orders", "stores"] },
    { id: 2, description: "Compare Houston vs peer stores", strategy: "sql", dependsOn: [1], datasets: ["orders", "stores"] },
    { id: 3, description: "Decompose variance into volume/price/mix", strategy: "sql_then_python", dependsOn: [1, 2], datasets: ["order_items", "products"] },
    { id: 4, description: "Visualize the comparison chart", strategy: "python", dependsOn: [2, 3], datasets: [] },
  ],
}
```

---

### Phase 2: Grounding

**Purpose**: Decide, without any LLM call, which datasets each SQL step reads and how they join (DA2.7, #115). Replaces the Navigator, whose LLM tool loop (up to 8 calls) wrote findings that no later prompt read.

**Code**: `apps/api/src/data-agent/agent/nodes/grounding.node.ts` (uses `JoinPathResolverService`, `apps/api/src/ontologies/join-paths/`).

**Inputs**:
- `plan.steps[].datasets`: the datasets the Planner chose per step
- `contextPack`: datasets with YAML (candidates and bridges)
- the ontology topology (dataset names and RELATES_TO edges, cached per ontology)

**Behaviour**:
1. Each step's dataset names are validated against the ontology: exact name, then case-insensitive, then the dataset's `source` table. A name that is not in the ontology is dropped and recorded (`droppedDatasets` and a warning). The plan's step datasets become the canonical names.
2. For each SQL step (`sql`, `sql_then_python`), `JoinPathResolverService.resolve` runs on that step's datasets only:
   - one dataset: status `single` (no join allowed);
   - `ok`: the join tree is stored and its bridge datasets are added to the step, with their YAML;
   - `ambiguous`: every alternative is stored with relationship names and `aiContext`; the SQL Builder chooses;
   - `not_connected`, or no valid dataset: `cannotAnswer` is set with the pairs (`missingJoins`) or names (`missingDatasets`) and the available datasets; the run goes to the Explainer and nothing is queried.
3. Python-only steps are validated but not resolved (status `not_resolved`).
4. A failure to load the topology sets `cannotAnswer` (no silent fallback).

Resolving per step, not over all context pack candidates, matters: retrieval usually returns about 12 candidates, and a join tree over all of them is often ambiguous or disconnected even when each step's own datasets join cleanly.

**Events**: `phase_start`, `phase_artifact` (the join plan, or `{ cannotAnswer }`), `phase_complete`, all with phase `grounding`. Stored messages and the web still accept `navigator`.

**Output**: `JoinPlanArtifact` version 2
```typescript
{
  version: 2,
  relevantDatasets: Array<{ name; description; source; yaml }>, // step datasets and bridge tables
  joinPaths: JoinPath[],     // version 1 field: trees and alternatives; after the SQL Builder, the edges actually used
  notes: string,
  steps: Array<{
    stepId: number,
    strategy: 'sql' | 'python' | 'sql_then_python',
    datasets: string[],           // validated Planner datasets
    bridgeDatasets: string[],
    status: 'ok' | 'ambiguous' | 'single' | 'not_connected' | 'no_datasets' | 'not_resolved',
    tree: { datasets, bridgeDatasets, edges: JoinTreeEdge[] } | null, // edges in join order; fromDataset = many side
    alternatives: Array<{ datasets, bridgeDatasets, edges }>,
    alternativesTruncated?: boolean,
    disconnected?: Array<[string, string]>,
    droppedDatasets: string[],
    warnings: string[],
    relationshipsUsed?: string[],  // set by the SQL Builder's join check
  }>,
  warnings: string[],
  timings: { resolveMs: number, totalMs: number },
}
```

The version 1 fields stay populated for `JoinGraphDialog`, the Executor's repair and Python prompts (schemas) and the Explainer's lineage (edges).

---

### Phase 3: SQL Builder

**Purpose**: Generate the SQL for each SQL-involving sub-task (one query per step; `pilotSql` was removed in DA2.11).

**Inputs**:
- `plan.steps`: Sub-task list (filters for `strategy: 'sql'` or `'sql_then_python'`)
- `joinPlan`: Dataset schemas and join paths
- `databaseType`: PostgreSQL

**Output**: `QuerySpec[]`
```typescript
[
  {
    stepId: number,
    description: string,
    fullSql: string,   // Full query (no artificial LIMIT)
    expectedColumns: string[],
    notes: string,
    relationshipsUsed: string[], // relationship names joined through (DA2.7)
    datasetsUsed: string[],      // every dataset read, bridge tables included (DA2.7)
  },
]
```

**Tools**: none (one structured-output call; web search is not bound).

**Prompt (DA2.7)**: per step, the datasets, the bridge tables, the join tree as ordered edges (`a JOIN b ON a.x = b.y [relationship "name"; a many → b one]`, with `aiContext`), or the alternatives with the instruction to choose one by relationship name and context and to state the choice in `notes`, and the step's warnings (dropped datasets, bridges, one-dataset steps). Bridge table schemas are in the schema section, marked `(bridge table)`. Older join plans (no `steps`) keep the "Join Paths" section.

**Join check (DA2.7)**: after generation, each query's `relationshipsUsed` must be names from its step's tree or alternatives (from one alternative only), `datasetsUsed` must be in the step's datasets and bridges, and the relationships used must connect all datasets used. On a violation the SQL Builder regenerates once, stating the violations (trace purpose `query_generation_join_check_retry`, event `join_check_failed`). A second violation fails the run with `cannotAnswer` (detail `join_check_failed: ...`): no query runs and no free-form join is executed. On success the join plan records `relationshipsUsed` per step and its `joinPaths` become the edges actually used.

**Key Behavior**:
- Generates SQL per sub-task in `plan.steps` order
- Joins only through the relationships listed for each step
- Full SQL has no artificial LIMIT: the executor dry-runs it and the driver caps the rows at the warehouse (500 rows, `truncated` when more exist)
- Validates expected columns match plan requirements
- Receives full YAML schema via `joinPlan.relevantDatasets[].yaml` — prompts instruct the LLM to use ONLY column names from the semantic model YAML
- On revision (from Verifier failure) the same grounded steps are used; the diagnosis is added to the prompt
- A plan with no `sql` / `sql_then_python` step needs no query: the node returns `querySpecs: []` without an LLM call

**Failure handling** (DA2.2, #110): there is no fallback query. If structured output throws or returns no queries, the SQL Builder retries once. If the retry also fails, it returns `querySpecs: []`, `cannotAnswer: { reason: 'sql_generation_failed', detail }` and an `error`. `routeAfterSqlBuilder` (in `graph.ts`) sends the run to the Explainer, which answers that no query could be generated and no data was queried. The Executor does not run.

```typescript
function routeAfterSqlBuilder(state: DataAgentStateType): 'executor' | 'explainer' {
  if (state.cannotAnswer) return 'explainer';
  return 'executor';
}
```

**Example Output**:
```typescript
[
  {
    stepId: 1,
    description: "Get monthly revenue per store",
    fullSql: "SELECT s.store_id, s.city, DATE_TRUNC('month', o.order_date) AS month, SUM(o.total_amount) AS revenue FROM stores s JOIN orders o ON s.store_id = o.store_id WHERE o.order_date >= CURRENT_DATE - INTERVAL '6 months' GROUP BY s.store_id, s.city, month",
    expectedColumns: ["store_id", "city", "month", "revenue"],
    notes: "Join stores → orders via store_id FK",
  },
]
```

---

### Phase 4: Executor

**Purpose**: Iterate through sub-tasks in dependency order, executing SQL and/or Python.

**Inputs**:
- `plan.steps`: Ordered sub-task list
- `querySpecs`: SQL for each SQL-involving step
- `joinPlan`: YAML schemas used to provide schema context to repair and Python prompts

**Output**: `StepResult[]`
```typescript
[
  {
    stepId: number,
    description: string,
    strategy: 'sql' | 'python' | 'sql_then_python',
    sqlResult?: {
      rowCount: number,
      columns: string[],
      data: string,  // Truncated to first 100 rows for metadata storage
      truncated?: boolean,  // more rows existed than the 500-row cap (reported by the driver, DA2.11)
      rowCap?: number,      // the cap the full query ran with (500)
    },
    pythonResult?: {
      stdout: string,
      charts: string[],  // base64-encoded PNG images
    },
    error?: string,
    repaired?: boolean,    // the dry run failed and the full query was repaired
    originalSql?: string,  // the SQL Builder's fullSql (when repaired)
    repairedSql?: string,  // the repaired full SQL that ran (when repaired)
  },
]
```

**Tools**:
- `query_database`: Dry-run, then execute SQL queries
- `run_python`: Execute Python analysis code with prior step results as data
- `get_sample_data`: Inspect schemas if SQL errors occur
- `get_dataset_details`: Schema lookup for error recovery

**Key Behavior**:
- Iterates `plan.steps` in dependency order (respects `dependsOn`)
- For `strategy: 'sql'`:
  1. Dry-run `fullSql` (`DiscoveryService.validateQuery`: `EXPLAIN`, `EXPLAIN USING TEXT` on Snowflake; the read-only validator runs first)
  2. If the dry run fails, attempt ONE repair of the full query (DA2.2 rules): the repair prompt gets `fullSql` and the warehouse error and is told not to reduce the result set; a trailing `LIMIT` the repair adds is removed. The repaired SQL is dry-run again; if that fails too (or the repair call fails or returns nothing), the step fails with the warehouse error and nothing runs unvalidated. The step records `repaired`, `originalSql` and `repairedSql`.
  3. Run the SQL once (`DiscoveryService.executeQuery`, 500-row cap pushed to the warehouse, pooled connection)
  4. Store result in `stepResults[stepId]`; `sqlResult.truncated` (from the driver) becomes a caveat ("showing the first 500 rows")
  The flow lives in `runValidatedQuery` (`apps/api/src/data-agent/agent/utils/validated-query.ts`).
- For `strategy: 'python'`:
  1. Build Python script that references prior step results (e.g., `step_1_data`, `step_2_data`)
  2. Run via `run_python` sandbox
  3. Store stdout + charts
- For `strategy: 'sql_then_python'`:
  1. Run SQL first (dry run → full)
  2. Pass SQL result to Python as `current_data`
  3. Run Python analysis
- Each step result is available to subsequent steps with `dependsOn` dependency
- SQL repair prompt receives dataset YAML schemas so the LLM can fix column name/type errors using authoritative schema
- Python generation prompt receives dataset YAML schemas for reference when generating analysis code

**Validate then full** (DA2.11):
```
Dry run (EXPLAIN) → OK → Full query, once (row cap at the warehouse)
                  ↓ Failure
            LLM Repair (1 attempt) → Dry run → OK → Full query, once
                                             ↓ Failure
                                       step fails with the warehouse error
```

**Emits SSE Events**:
- `step_start`: `{ stepId, description, strategy }`
- `step_complete`: `{ stepId }`
- `tool_start`: `{ phase: 'executor', stepId, name, args }`
- `tool_end`: `{ phase: 'executor', stepId, name, result, warehouse? }`. For `query_database`, `warehouse` is `{ validateMs, connectMs, executeMs, rows, truncated, reused, validateSkipped, repaired }`: dry-run time, time opening sessions (0 when pooled sessions were reused, null without a pool), execution time, rows returned and truncation. `tool_error` carries it too when a step fails. The benchmark reports it as the `warehouse` pseudo-phase, apart from LLM time
- `step_result`: `{ stepId, columns, rows (first 50), rowCount, truncated }` right after a successful SQL query (DA2.10)

---

### Phase 5: Verifier

**Purpose**: Check the results in code for every question, and with LLM-written Python only where code cannot decide. Block on failure with revision routing.

**Inputs**:
- `plan`: Original plan with acceptance checks and complexity tier
- `stepResults`: All execution results (with each risky step's reconcile row)
- `resultData`: each SQL step's columns and rows up to the row cap (DA2.8), held by the Executor in state; not stored in message metadata
- `querySpecs`: each query's declared `groupByColumns`
- `joinPlan`: each step's fan-out classification (`steps[].fanOut`)
- `revisionCount`: Current revision cycle count

**Output**: `VerificationReport`
```typescript
{
  status: 'passed' | 'failed' | 'skipped' | 'inconclusive',
  passed: boolean,  // kept for stored messages: passed === (status === 'passed')
  checks: Array<{
    name: string,
    passed: boolean,
    message: string,
    stepId?: number,                                    // code checks
    outcome?: 'ok' | 'finding' | 'failed' | 'not_applicable', // code checks
    source?: 'code' | 'llm',
  }>,
  diagnosis: string,
  recommendedTarget: 'sql_builder' | null, // stored reports may still say 'navigator'; it is ignored
}
```

**Fan-out guard (DA2.8, before SQL generation)**: the Planner names, per step, `measureDatasets` (datasets whose columns are aggregated) and `groupByDatasets`. Grounding calls `labelDirections(tree, measureDataset)` for each measure dataset (`utils/fan-out.ts`, `classifyFanOut`) and classifies the step:
- `safe`: every join outward from each measure dataset is many-to-one
- `fan_out`: a one-to-many join exists (the measure's rows are repeated)
- `multi_fact`: two or more measure datasets that are not on a single many-to-one chain (for example two facts sharing a dimension)

With join alternatives the most dangerous classification wins. The classification is stored in `joinPlan.steps[].fanOut` and in the message metadata (`fanOut`). For `fan_out` and `multi_fact` the SQL Builder prompt requires the pre-aggregation pattern (one CTE per measure dataset at the join grain, then join the CTEs), with a worked example, and asks for `reconcileSql`: one row with each additive measure column of the main query, aggregated on its own dataset with the same filters. Every query also declares `measureDatasets` and `groupByColumns`.

**Code checks** (`verification/checks.ts`, `runCodeChecks`; pure functions over the full result, no LLM call, every tier):

| Check | Fails when | Otherwise |
|---|---|---|
| `row_count` | never | zero rows is a `finding` reported to the Explainer |
| `grain` | a combination of the declared `groupByColumns` appears more than once | `not_applicable` without declared columns; `finding` when a declared column is not in the result |
| `null_keys` | never | `finding` when more than 20% of a group-by column is null |
| `fan_out_reconcile` | classification is not `safe` and the sum of a result column differs from the reconcile query's total by more than 0.5% | `not_applicable` for safe steps, without a reconcile row, or when the result was truncated |
| `truncated` | never | `finding` when the result hit the row cap |

The Executor runs `reconcileSql` once (dry run, no repair) after the step's main query, only for risky steps; a failed reconcile query only makes the check not applicable.

**Key Behavior**:
- The simple-query bypass is removed (DA2.8): the code checks always run.
- A failed `grain` or `fan_out_reconcile` check makes the report `failed`, with the check messages as the diagnosis (for example "the total of shipping_total in the result is 2400 but ... 1200 (2.00x) ... aggregate each measure dataset in its own CTE"), and routes to the SQL Builder.
- LLM-written Python runs only on the `analytical` tier, only when no code check failed, and only for the plan's `acceptanceChecks` the code checks do not cover (row count, grain or uniqueness, null keys, double counting and truncation are filtered out). The sandbox receives every step's full result (up to the row cap) as a JSON file (`RESULT_FILES[stepId]`), not 10 text rows. With nothing left to check there is no LLM call.
- Findings (zero rows, many null keys, an undeclared grain) become caveats for the Explainer.
- Statuses (DA2.2, #110):
  - `passed`: code checks ran (and the LLM checks, when they ran) and none failed
  - `failed`: a code check or an LLM check failed, or no step produced results; triggers a revision
  - `skipped`: no longer produced (kept for stored messages)
  - `inconclusive`: no query result to check, or the LLM checks produced no code, unparseable output (or no `passed` field), or an error; no revision
- Only `failed` triggers a revision. Inconclusive reports are never reported as passed; the Explainer states them as caveats.
- If `status: 'failed'` and `revisionCount < 3`:
  - `recommendedTarget: 'sql_builder'` (grounding is deterministic, so re-running it would give the same join trees)
  - Graph routes to the SQL Builder (revision loop) with the diagnosis
  - Increments `revisionCount` and sets `revisionDiagnosis`
- If `status: 'failed'` and `revisionCount >= 3`:
  - Graph routes to Explainer with caveats mode (stop trying)

**Revision Routing Logic** (in `graph.ts`):
```typescript
function routeAfterVerification(state: DataAgentStateType): 'explainer' | 'sql_builder' {
  const report = state.verificationReport;

  // Only failed revises; reports without a status (stored) fall back to the boolean
  const failed = report ? (report.status ? report.status === 'failed' : !report.passed) : false;
  if (!failed) return 'explainer';
  if (state.revisionCount >= 3) return 'explainer';  // Max retries, give up with caveats
  return 'sql_builder';
}
```

---

### Phase 6: Explainer

**Purpose**: Synthesize all sub-task results into narrative answer with data lineage.

**Inputs**:
- `userQuestion`: Original question
- `plan`: Question decomposition
- `stepResults`: All execution results
- `verificationReport`: Validation status
- `revisionCount`: Number of revision cycles

**Output**: `ExplainerOutput`
```typescript
{
  narrative: string,  // Markdown-formatted answer
  dataLineage: {
    datasets: string[],
    joins: Array<{ from: string; to: string; on: string }>,
    timeWindow: string | null,
    filters: string[],
    grain: string,
    rowCount: number | null,
  },
  caveats: string[],
  charts: string[],  // base64 PNG images
}
```

**Tools**:
- `run_python`: Optional chart generation (if not already in stepResults)

**Key Behavior**:
- Synthesizes narrative that:
  - Answers the original question
  - References specific data points from stepResults
  - Explains any ambiguities and assumptions made (from plan.ambiguities)
  - Notes verification status (passed / failed with caveats)
- Builds data lineage summary:
  - All datasets accessed
  - All joins performed
  - Time window applied
  - Filters applied
  - Final grain level
  - Total row count
- Result caveats (`buildResultCaveats`, `utils/result-caveats.ts`, DA2.2 #110) state what was changed or not checked:
  - a step's SQL was repaired automatically
  - verification failed, was skipped or was inconclusive
  - a result reached the 500-row cap, or only the first 100 rows were shown to the Explainer
  The Explainer prompt receives them under "Limitations (you MUST state these in your answer)" and is told not to call results verified unless verification passed. They lead `caveats`, followed by plan assumptions and step errors. `caveats` is stored in `metadata.caveats`, shown in the shared chat view, and returned by MCP `ask_question`.
- If `cannotAnswer.reason === 'sql_generation_failed'`, answers without an LLM call that no query could be generated and no data was queried
- If stepResults contain charts, includes them in output
- Optionally generates additional summary charts via `run_python`

**Stored in Message Content**:
The `narrative` field becomes the message `content` (markdown). The full `ExplainerOutput` is stored in `metadata.explainerOutput`.

---

## Token Usage Tracking

All 6 agent phase nodes capture LLM token usage and emit it via SSE for real-time monitoring and historical analysis.

### Backend Token Tracking

**Token Tracker Utility**: `apps/api/src/data-agent/agent/utils/token-tracker.ts`

Two utility functions for token tracking:

1. **`extractTokenUsage(response: AIMessage): TokenUsage`**
   - Extracts token counts from LangChain AIMessage
   - Supports OpenAI format: `response_metadata.usage.{prompt_tokens, completion_tokens}`
   - Supports Anthropic format: `usage_metadata.{input_tokens, output_tokens}`
   - Returns: `{ prompt: number, completion: number, total: number }`

2. **`mergeTokenUsage(a: TokenUsage, b: TokenUsage): TokenUsage`**
   - Sums two token usage objects
   - Used for accumulating tokens across multiple LLM calls (e.g., Navigator mini-ReAct loop)

**State Reducer**: The `tokensUsed` field in state uses an **accumulating reducer** instead of a replace reducer:

```typescript
tokensUsed: Annotation<{ prompt: number; completion: number; total: number }>({
  reducer: (prev, next) => ({
    prompt: prev.prompt + next.prompt,
    completion: prev.completion + next.completion,
    total: prev.total + next.total,
  }),
  default: () => ({ prompt: 0, completion: 0, total: 0 }),
}),
```

This ensures each node's token contribution is automatically summed without manual accumulation logic.

### Node-Level Token Tracking

Each phase node captures tokens from every `llm.invoke()` call:

1. **Planner**:
   - Uses `includeRaw: true` on `withStructuredOutput` to get raw AIMessage
   - Extracts tokens from structured output response
   - Emits `token_update` SSE event with phase='planner'

2. **Navigator**:
   - Accumulates tokens across all mini-ReAct iterations
   - Uses `mergeTokenUsage` to sum tokens from multiple LLM calls
   - Emits single `token_update` with total after completion

3. **SQL Builder**:
   - Uses `includeRaw: true` on `withStructuredOutput`
   - Extracts tokens from structured SQL generation response
   - Emits `token_update` with phase='sql_builder'

4. **Executor**:
   - Accumulates tokens from:
     - SQL repair LLM calls (when the dry run fails)
     - Python code generation calls (for python/sql_then_python strategies)
   - Emits `token_update` with phase='executor'

5. **Verifier**:
   - Extracts tokens from single LLM verification code generation call
   - Emits `token_update` with phase='verifier'

6. **Explainer**:
   - Extracts tokens from single LLM narrative generation call
   - Emits `token_update` with phase='explainer'

**SSE Event Format**:
```typescript
{
  type: 'token_update',
  phase: 'planner' | 'navigator' | 'sql_builder' | 'executor' | 'verifier' | 'explainer',
  tokensUsed: {
    prompt: number,
    completion: number,
    total: number,
  },
}
```

### Frontend Live Token Display

The `AgentInsightsPanel` component displays token usage in both live and history modes:

**Live Mode** (during streaming):
- `extractLiveTokens(streamEvents)` sums all `token_update` events
- Updates in real-time as each phase completes
- Shows cumulative totals across all phases

**History Mode** (after completion):
- Reads `metadata.tokensUsed` from completed message
- Displays final token counts

**Duration Tracking**:
- Live mode: Reads `startedAt` from `message_start` stream event
- History mode: Reads `metadata.startedAt` and `metadata.durationMs`
- `useElapsedTimer` hook provides live-ticking timer during streaming

---

## LLM Interaction Tracing

All LLM interactions across the 6-phase pipeline are traced and persisted to the database for debugging, cost analysis, and performance optimization. Each `llm.invoke()` call is wrapped by the `DataAgentTracer` utility, which captures full prompt messages, response content, tool calls, token usage, timing, and errors.

### Database Schema

**Table**: `llm_traces`

```sql
CREATE TABLE llm_traces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES data_chat_messages(id) ON DELETE CASCADE,
  phase VARCHAR(50) NOT NULL,  -- 'planner', 'navigator', 'sql_builder', 'executor', 'verifier', 'explainer'
  call_index INTEGER NOT NULL,  -- Sequential index within message (0, 1, 2, ...)
  step_id INTEGER,              -- Executor step ID (null for other phases)
  purpose VARCHAR(100) NOT NULL, -- e.g., 'plan_generation', 'tool_exploration_1', 'query_generation'
  provider VARCHAR(50) NOT NULL, -- 'openai', 'anthropic', 'azure'
  model VARCHAR(100) NOT NULL,   -- e.g., 'gpt-4o', 'claude-3-7-sonnet-20250219'
  temperature DECIMAL(3, 2),     -- null when no temperature was sent
  reasoning_effort VARCHAR(30),  -- effort sent (OpenAI) or thinking setting (Anthropic); null when none (DA2.9)
  structured_output BOOLEAN NOT NULL DEFAULT false,
  prompt_messages JSONB NOT NULL, -- Array of LangChain message objects
  response_content TEXT,         -- Full AI response text
  tool_calls JSONB,              -- Array of tool call objects (if any)
  prompt_tokens INTEGER NOT NULL,
  completion_tokens INTEGER NOT NULL,
  total_tokens INTEGER NOT NULL,
  started_at TIMESTAMP NOT NULL,
  completed_at TIMESTAMP NOT NULL,
  duration_ms INTEGER NOT NULL,
  time_to_first_token_ms INTEGER, -- Streamed calls only (the Explainer): ms to the first text delta
  error TEXT,                    -- Error message if call failed
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_llm_traces_message_id ON llm_traces(message_id);
CREATE INDEX idx_llm_traces_message_phase ON llm_traces(message_id, phase);
```

**Key Fields**:
- **message_id**: Foreign key to `data_chat_messages` with cascade delete
- **phase**: Which agent phase made the call
- **call_index**: Unique sequential index per message (0, 1, 2, ...) for ordering
- **step_id**: Only populated for Executor phase calls (matches sub-task ID)
- **purpose**: Human-readable label describing why the LLM was called
- **model**, **temperature**, **reasoning_effort**: what the call was actually sent with, taken from the phase model that made it (DA2.9). The tracer maps a call to its phase with `phaseForTrace` (Executor repair calls → `repair`, chart calls → `chart`, analysis Python → `sql`).
- **structured_output**: True if `withStructuredOutput()` was used
- **prompt_messages**: Full array of LangChain message objects (system, human, ai, tool)
- **response_content**: Complete AI response text (or structured output JSON)
- **tool_calls**: Array of tool calls if the LLM requested them (Navigator mini-ReAct)

### DataAgentTracer Utility

**Location**: `apps/api/src/data-agent/agent/utils/data-agent-tracer.ts`

The `DataAgentTracer` class wraps every LLM invocation to capture trace data in-memory during graph execution. Traces are batched and persisted to PostgreSQL after the agent completes.

**Usage Pattern**:
```typescript
// In any phase node
const tracer = new DataAgentTracer(state.messageId);

const response = await tracer.trace({
  phase: 'planner',
  stepId: undefined,
  purpose: 'plan_generation',
  invoke: async () => {
    return await llm.withStructuredOutput(PlanSchema, { name: 'generate_plan' }).invoke([
      new SystemMessage(PLANNER_PROMPT),
      new HumanMessage(state.userQuestion),
    ]);
  },
  streamManager,
});

// Later, after graph completes
await tracer.persistTraces(prisma);
```

**Core Methods**:

1. **`trace(options: TraceOptions): Promise<T>`**
   - Wraps an LLM invocation with timing, error handling, and metadata capture
   - Emits `llm_call_start` and `llm_call_end` SSE events
   - Stores trace in-memory array
   - Returns the LLM response

2. **`persistTraces(prisma: PrismaService): Promise<void>`**
   - Batch inserts all collected traces to database
   - Called once after agent graph completes successfully
   - Traces are NOT persisted if the agent fails (no message created)

**TraceOptions**:
```typescript
interface TraceOptions<T> {
  phase: string;
  stepId?: number;
  purpose: string;
  invoke: () => Promise<T>;
  streamManager: StreamManager;
}
```

### Purpose Labels by Phase

Each phase uses descriptive purpose labels to identify why the LLM was called:

| Phase | Purpose Labels | Description |
|-------|---------------|-------------|
| **Router** (DA2.13) | `route`, `route_retry` | Route plus the simple-tier SQL in one structured call |
| **Validate** (DA2.13) | `simple_query_repair` | One repair of the router's query after a failed check |
| **Planner** | `plan_generation` | Structured sub-task decomposition |
| **Navigator** (removed in DA2.7; stored traces only) | `tool_exploration_1`, `tool_exploration_2`, ... | ReAct loop iterations (up to 8) |
| **Grounding** | none | No LLM call (DA2.7) |
| **SQL Builder** | `query_generation`, `query_generation_retry`, `query_generation_join_check_retry` | Structured SQL generation for all steps; retry on empty output; one regeneration after a join check violation |
| **Executor** | `sql_repair_step_{id}`, `python_gen_step_{id}` | SQL repair or Python code generation per step |
| **Verifier** | `verification_code` | Python validation code generation |
| **Explainer** | `narrative` | Final narrative synthesis |

### SSE Events for Live Tracing

The tracer emits two SSE events for real-time monitoring in the frontend:

**`llm_call_start`**:
```typescript
{
  type: 'llm_call_start',
  phase: 'planner',
  callIndex: 0,
  stepId?: number,
  purpose: 'plan_generation',
  provider: 'openai',
  model: 'gpt-4o',
  reasoningEffort?: 'medium', // present when an effort was sent (DA2.9)
  structuredOutput: true,
  promptSummary: {
    messageCount: 2,
    totalChars: 1523,
  },
}
```

**`llm_call_end`**:
```typescript
{
  type: 'llm_call_end',
  phase: 'planner',
  callIndex: 0,
  stepId?: number,
  purpose: 'plan_generation',
  durationMs: 2341,
  promptTokens: 1205,
  completionTokens: 312,
  totalTokens: 1517,
  responsePreview: 'This question requires analyzing store performance...', // First 200 chars
  toolCallCount: 0,
}
```

**Event Usage**:
- `llm_call_start`: Displayed immediately when LLM call begins (shows "Generating..." state)
- `llm_call_end`: Updates with final timing, tokens, and response preview
- Events appear in `LlmTracesSection` component in real-time during streaming

### REST API Endpoint

**Endpoint**: `GET /api/data-agent/chats/:chatId/messages/:messageId/traces`

**Permission**: `data_agent:read`

**Query Parameters**: None

**Response**:
```typescript
{
  data: LlmTrace[],
  meta: { timestamp: string }
}

interface LlmTrace {
  id: string;
  messageId: string;
  phase: string;
  callIndex: number;
  stepId?: number;
  purpose: string;
  provider: string;
  model: string;
  temperature?: number;
  reasoningEffort?: string | null;
  structuredOutput: boolean;
  promptMessages: any[];  // LangChain message objects
  responseContent: string;
  toolCalls?: any[];
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  error?: string;
  createdAt: string;
}
```

**Authorization**:
- Verifies user owns the chat (via chatId → ownerId check)
- Returns 404 if chat or message doesn't exist
- Returns 403 if user doesn't own the chat

**Ordering**: Traces ordered by `call_index ASC` (chronological order)

### Frontend Components

#### LlmTracesSection (NEW)

**Location**: `apps/web/src/components/data-agent/LlmTracesSection.tsx`

Displays LLM interaction traces in the `AgentInsightsPanel`, positioned between "Phase Details" and "Join Graph" sections.

**Features**:
- **Dual-mode rendering**: Live mode (reads from SSE events), History mode (reads from REST API)
- **Compact trace cards**: Shows phase, purpose, provider/model, tokens, duration
- **Click to expand**: Opens `LlmTraceDialog` with full trace details
- **Live updates**: New traces appear as `llm_call_end` events arrive
- **Color-coded phases**: Different background colors per phase (planner=blue, navigator=purple, etc.)

**Props**:
```typescript
interface LlmTracesSectionProps {
  chatId: string;
  messageId: string;
  streamEvents: DataAgentStreamEvent[];
  isStreaming: boolean;
}
```

**Live Mode** (during streaming):
- Filters `streamEvents` for `llm_call_start` and `llm_call_end` events
- Displays compact cards with live status indicator
- Shows "In progress..." for calls that started but haven't completed

**History Mode** (after completion):
- Fetches traces from `GET /api/data-agent/chats/:chatId/messages/:messageId/traces`
- Displays all traces with full metadata
- No loading state (data already persisted)

#### LlmTraceDialog (NEW)

**Location**: `apps/web/src/components/data-agent/LlmTraceDialog.tsx`

Full-screen dialog showing complete trace details when a trace card is clicked.

**Features**:
- **Metadata section**: Phase, purpose, provider, model, reasoning effort, temperature, structured output flag
- **Timing section**: Start time, end time, duration (ms)
- **Token usage**: Prompt tokens, completion tokens, total tokens
- **Prompt messages**: Syntax-highlighted JSON display of all LangChain messages
- **Response content**: Syntax-highlighted response (JSON for structured output, text otherwise)
- **Tool calls**: Displays tool call array if present (Navigator mini-ReAct)
- **Error display**: Shows error message with red background if call failed

**Props**:
```typescript
interface LlmTraceDialogProps {
  trace: LlmTrace;
  open: boolean;
  onClose: () => void;
}
```

**Syntax Highlighting**: Uses `react-syntax-highlighter` with `tomorrow` theme for JSON/text display.

### Use Cases

1. **Debugging prompt issues**: Inspect exact prompt messages sent to LLM for each phase
2. **Cost analysis**: Track token usage per phase, per provider, across conversations
3. **Performance optimization**: Identify slow LLM calls, optimize prompts to reduce tokens
4. **Quality assurance**: Review LLM responses to understand decision-making
5. **Audit trail**: Full trace of all LLM interactions for compliance/debugging
6. **Provider comparison**: Compare token efficiency across OpenAI, Anthropic, Azure

### Integration with AgentInsightsPanel

The `LlmTracesSection` is integrated into `AgentInsightsPanel` as a collapsible accordion section:

**Position**: After "Phase Details", before "Join Graph"

**Layout**:
```
AgentInsightsPanel
├─ Stats Row (duration, tokens)
├─ Execution Plan
├─ Phase Details
├─ LLM Traces ← NEW
├─ Join Graph
├─ Verification Summary
└─ Data Lineage
```

**Visibility**: Always visible (both live and history modes), but empty until first LLM call completes.

---

## Sub-Task Decomposition

The Planner phase ALWAYS decomposes questions into ordered sub-tasks. This enables:

1. **Complex Multi-Step Analysis**: Break "Why is Houston underperforming?" into revenue calculation → comparison → variance decomposition → visualization
2. **Dependency Management**: Later steps depend on results from earlier steps (e.g., step 3 needs output from steps 1 and 2)
3. **Mixed Strategies**: Combine SQL queries with Python analysis in a coherent pipeline
4. **Incremental Progress**: SSE events show completion of individual steps
5. **Targeted Revisions**: Verifier can identify which step failed and route to appropriate phase

### Strategy Types

| Strategy | Description | Tool Usage | Example |
|----------|-------------|------------|---------|
| `sql` | Query database only | `query_database` | "Get monthly revenue per store" |
| `python` | Analyze/visualize using prior step results | `run_python` | "Create comparison chart from steps 1 and 2" |
| `sql_then_python` | Query then analyze | `query_database` → `run_python` | "Get revenue breakdown, then calculate variance drivers" |

### Dependency Resolution

The Executor respects `dependsOn` to ensure correct execution order:

```typescript
// Example sub-task list
steps: [
  { id: 1, dependsOn: [] },        // Execute first
  { id: 2, dependsOn: [1] },       // Execute after step 1 completes
  { id: 3, dependsOn: [1, 2] },    // Execute after steps 1 and 2 complete
  { id: 4, dependsOn: [3] },       // Execute after step 3 completes
]
```

Executor builds a dependency graph and processes steps in topological order, injecting prior step results as variables:

```python
# Inside Python sandbox for step 3 (depends on steps 1 and 2)
import pandas as pd
import json

step_1_data = pd.read_json(json.loads('''<step 1 result JSON>'''))
step_2_data = pd.read_json(json.loads('''<step 2 result JSON>'''))

# Now step 3 analysis code can reference step_1_data and step_2_data
```

---

## Conditional Routing

The graph has four conditional routing points, plus two on the fast path (DA2.13): `routeAfterRouter` (clarify to END, conversational to the Explainer, simple with SQL to Validate, otherwise the Planner) and `routeAfterValidate` (Executor when the query passed, otherwise the Planner). See [Fast path](#fast-path-router-and-simple-tier-da213).

### 1. Planner Routing

After Planner phase, route based on question type:

```typescript
function routeAfterPlanner(state: DataAgentStateType): 'grounding' | 'explainer' | '__end__' {
  // Planner failed (after its retry) — end the run
  if (!state.plan && state.error) return '__end__';
  // Clarification needed — terminate graph early
  if (state.plan?.shouldClarify && state.plan.clarificationQuestions?.length > 0) return '__end__';
  // Conversational — no data needed, answer directly
  if (state.plan?.complexity === 'conversational') return 'explainer';
  // Every data question is grounded (no LLM call) before SQL is generated
  return 'grounding';
}
```

**Conversational examples**:
- "What does grain mean?"
- "Explain your last answer"
- "How should I interpret this metric?"

### 2. Grounding Gatekeeper

After the Grounding phase, validate ontology coverage:

```typescript
function routeAfterGrounding(state: DataAgentStateType): 'sql_builder' | 'explainer' {
  if (state.cannotAnswer) return 'explainer';  // missing dataset or no declared join path
  return 'sql_builder';
}
```

Grounding sets `cannotAnswer` when a SQL step has no dataset of the ontology, when a step's datasets are not connected by declared relationships (within 6 joins), or when the topology cannot be loaded. Unknown dataset names next to valid ones are dropped with a warning.

### 3. SQL Builder Routing

`routeAfterSqlBuilder` sends the run to the Explainer when no query could be generated (`sql_generation_failed`) or the join check failed twice (`join_check_failed`); otherwise to the Executor.

### 4. Verifier Revision Loop

After Verifier phase, route based on validation result:

```typescript
function routeAfterVerification(state: DataAgentStateType): 'explainer' | 'sql_builder' {
  const report = state.verificationReport;

  // Only a failed verification revises; passed, skipped and inconclusive go to the explainer
  const failed = report ? (report.status ? report.status === 'failed' : !report.passed) : false;
  if (!failed) return 'explainer';

  // Fail but max revisions reached → explainer with caveats
  if (state.revisionCount >= 3) return 'explainer';

  // Fail → regenerate the SQL (grounding is deterministic)
  return 'sql_builder';
}
```

**Revision scenarios** (all regenerate SQL with the diagnosis, over the same grounded join trees):

| Issue Detected | Action |
|----------------|--------|
| Grain validation failed (duplicates) | Regenerate SQL with corrected GROUP BY |
| Join cardinality explosion | Regenerate SQL (aggregate before joining); DA2.8 adds the fan-out guard |
| NULL critical fields | Add COALESCE or adjust WHERE clause |
| Empty result set | Revisit filters |
| Row count suspiciously high | Add DISTINCT or adjust aggregation |

**Revision state tracking**:
- `revisionCount`: Incremented each time the Verifier routes to the SQL Builder
- `revisionDiagnosis`: Human-readable explanation of what failed
- `revisionTarget`: Always `'sql_builder'`

---

## Ontology Guardrails

The Data Agent enforces the ontology as the absolute source of truth for all data queries. Multiple layers of guardrails ensure the agent never fabricates datasets, columns, or join paths.

### Core Principle

No LLM call navigates the ontology. Datasets and joins reach a prompt only through the context pack and the Grounding phase, both built in code from Neo4j. A join in generated SQL must be a declared relationship returned by the join path resolver; missing means "cannot answer", with the reason.

### Guardrail Chain

| Phase | Guardrail | Type | Blocks? |
|-------|-----------|------|---------|
| **Grounding** | A SQL step with no dataset of the ontology → `cannotAnswer` | Programmatic | **YES** — routes to Explainer |
| **Grounding** | A step's datasets not connected by declared relationships → `cannotAnswer` with the pairs | Programmatic | **YES** — routes to Explainer |
| **Grounding** | Unknown dataset names dropped and recorded | Programmatic | No — warning in the prompt and metadata |
| **Planner** | Prompt: name datasets exactly as listed; no join is ever invented | Prompt-level | No |
| **SQL Builder** | Prompt: use ONLY YAML column names and the step's listed joins | Prompt-level | No |
| **SQL Builder** | Join check: `relationshipsUsed` from the step's tree or one alternative, connecting `datasetsUsed`; one regeneration, then `cannotAnswer` | Programmatic | **YES** — routes to Explainer |
| **SQL Builder** | Column validation: `expectedColumns` vs YAML | Programmatic | No — warning in notes |
| **Executor** | Repair prompt: "use ONLY schema columns" | Prompt-level | No |

### CannotAnswer State

```typescript
interface CannotAnswerArtifact {
  reason: string;
  detail?: string;
  missingDatasets?: string[];
  missingJoins?: string[];
  availableDatasets?: string[];
}
```

When Grounding or the SQL Builder sets `cannotAnswer`, the graph routes to Explainer which generates a helpful refusal:
- Explains why the question can't be answered
- Lists available datasets in the ontology
- Suggests adding more tables to the semantic model

### Prompt Guardrails

Every phase prompt includes a mandatory "Ontology as Source of Truth" section:
- Planner: name datasets exactly as listed; the grounding phase resolves joins and drops unknown names
- SQL Builder: Must use ONLY YAML column names and the step's listed joins, and report `relationshipsUsed` and `datasetsUsed`
- Executor: SQL repair must use ONLY columns from the schemas

### Web search

Web search is bound only to calls that use plain `invoke`: the Executor's Python generation, the Verifier and the Explainer. The Planner and SQL Builder (structured output) never have it; the Navigator, which had it, is gone.

---

## Clarifying Questions

### Overview

Before running the expensive multi-phase pipeline (Navigator, SQL Builder, Executor, Verifier), the Planner can decide to ask the user for clarification. This avoids wasting compute on queries where the intent is genuinely ambiguous, and produces better answers by gathering critical information upfront.

Clarification is only requested for true ambiguities that would significantly change the result. When reasonable defaults, prior conversation context, or stored user preferences can resolve uncertainty, the Planner proceeds without asking.

### How It Works

1. The Planner's structured output includes two new fields: `shouldClarify: boolean` and `clarificationQuestions: Array<{ question: string; assumption: string }>` (maximum 3 questions)
2. When `shouldClarify === true` and at least one question is present, the `routeAfterPlanner` function returns `__end__`, terminating the graph early without executing any further phases
3. The agent service emits a `clarification_requested` SSE event containing the questions array, then finalizes the assistant message with `status: 'clarification_needed'`
4. The frontend renders a `ClarificationCard` inline in the chat, displaying each question alongside its default assumption
5. The user responds via one of two actions:
   - **Answer**: Sends a new message composed of the original question plus the user's answers to each clarifying question
   - **Proceed with assumptions**: Sends a new message composed of the original question plus the list of default assumptions
6. On the next invocation, the Planner receives the clarification as part of its conversation context and proceeds through the full pipeline normally

### Planner Prompt Policy

The Planner system prompt instructs the LLM to ask for clarification ONLY when:
- There is a critical ambiguity that would materially change which datasets are queried, which metrics are computed, or how results are interpreted
- The ambiguity cannot be resolved from conversation history, dataset schemas, or stored user preferences
- The question is genuinely open-ended (not resolvable by a reasonable default assumption)

Examples of ambiguities that warrant clarification:
- "Analyze sales" — unclear time window when no prior context exists and multiple plausible windows exist
- "Compare regions" — unclear which regions are relevant when the dataset contains dozens

Examples that do NOT warrant clarification:
- "Show me top customers" — reasonable to default to revenue, last 12 months
- "Why is Houston underperforming?" — reasonable to default to revenue vs. peer stores comparison

### Updated PlanArtifact Fields

The `PlanArtifact` produced by the Planner gains two new optional fields:

```typescript
{
  complexity: 'simple' | 'analytical' | 'conversational',
  intent: string,
  metrics: string[],
  dimensions: string[],
  timeWindow: string | null,
  filters: string[],
  grain: string,
  ambiguities: Array<{ question: string; assumption: string }>,
  acceptanceChecks: string[],
  steps: Array<{
    id: number,
    description: string,
    strategy: 'sql' | 'python' | 'sql_then_python',
    dependsOn: number[],
    datasets: string[],
    expectedOutput: string,
  }>,
  // NEW FIELDS:
  shouldClarify: boolean,                           // true = terminate early and ask user
  clarificationQuestions: Array<{                   // max 3 questions
    question: string,                               // The question to ask the user
    assumption: string,                             // The default assumption if user proceeds without answering
  }>,
}
```

### Updated routeAfterPlanner Logic

```typescript
function routeAfterPlanner(state: DataAgentStateType): 'navigator' | 'executor' | '__end__' {
  const plan = state.plan;

  // Early termination: ask for clarification before running expensive pipeline
  if (plan?.shouldClarify && plan.clarificationQuestions?.length > 0) {
    return '__end__';
  }

  if (plan?.complexity === 'simple') {
    return 'executor';  // Skip Navigator, SQL Builder, Verifier
  }
  return 'navigator';   // Full analytical pipeline
}
```

### New Message Status

| Status | Description |
|--------|-------------|
| `clarification_needed` | The agent has paused and is waiting for user clarification before proceeding |

The assistant message is stored in the database with `status: 'clarification_needed'` and `content` set to a formatted representation of the questions. This allows the conversation history to reflect the clarification exchange.

### New SSE Event

```typescript
// Emitted when the Planner decides clarification is needed
event: clarification_requested
data: {
  type: 'clarification_requested',
  questions: Array<{
    question: string,   // The question for the user
    assumption: string, // Default assumption if user proceeds without answering
  }>
}
```

### Frontend: ClarificationCard

**Location**: `apps/web/src/components/data-agent/ClarificationCard.tsx`

Rendered inline within the chat message area when a `clarification_needed` message is received.

**Features**:
- Displays each question with its default assumption below
- "Answer" button: Opens a response textarea pre-populated with the original question, allowing the user to type answers before sending
- "Proceed with assumptions" button: Immediately sends a new message that includes the original question plus all default assumptions listed
- Visually distinct from regular assistant messages (uses an info-style card with a question mark icon)

**Props**:
```typescript
interface ClarificationCardProps {
  questions: Array<{ question: string; assumption: string }>;
  originalQuestion: string;
  onAnswer: (combinedMessage: string) => void;
  onProceed: (combinedMessage: string) => void;
  disabled?: boolean;  // True while a new response is generating
}
```

---

## Follow-up Questions and Conversation Context

Follow-up questions ("now by region", "only last year", "what about New York?") build on the previous query instead of starting over (DA2.16, #124).

### Turn summary

When an answer completes, `agent.service.ts` stores a compact `turnSummary` in the assistant message metadata (`agent/conversation/turn-summary.ts`, built from `plan`, `joinPlan`, `querySpecs`, `stepResults`, `dataLineage` and the context pack's metrics):

```typescript
interface TurnSummary {
  version: 1;
  question: string;
  route: 'simple' | 'analytical' | 'conversational' | null;   // plan.complexity
  followUpOf: 'previous' | null;
  datasets: string[];
  relationshipsUsed: string[];
  metrics: string[];
  metricDefinitions: Array<{ name: string; expression: string }>;  // ontology metrics the turn used
  filters: string[];
  timeWindow: string | null;
  grain: string | null;
  sql: string[];               // executed SQL per step (repaired SQL when repaired), each capped at 4,000 characters
  resultShape: { columns: string[]; rowCount: number | null };
  assumptions: string[];       // plan.ambiguities[].assumption
  verifiedQueryId?: string;
  derived?: boolean;           // rebuilt from older metadata on read
}
```

A conversational answer, a clarification or a turn with neither datasets nor SQL has no summary. **Privacy:** the summary holds SQL, dataset and column names, never result rows.

**Old chats.** A message without `turnSummary` gets one rebuilt on read from `plan`, `stepResults`, `dataLineage` and the executor's tracked `query_database` calls (the last non-pilot call per step). If that is not possible, only the message text is used.

### Conversation context, version 2

`buildConversationContext` (`agent/conversation/conversation-context.ts`) replaces the old string (500 characters per message, 200 per tool call's arguments and result). From the last 10 complete or clarification messages it builds:

- **the last 3 data turns** as summary blocks: question, route, datasets, relationships, metrics and their definitions, filters, time window, grain, result shape, assumptions and SQL. The most recent turn always carries its full SQL;
- **the messages' text**, each capped at 500 characters;
- **clarification questions and the answers to them, in full**;
- a **total budget** (`dataAgent.conversation.contextBudgetTokens`, default 6,000 estimated tokens). Over budget, content is dropped in this order: the SQL of older turns (oldest first), the oldest messages, older turn summaries (oldest first). Only as a last resort is the most recent turn's SQL cut, earliest steps first, with a marker.

It returns the text (the Planner's and Explainer's `conversationContext`) and the most recent summary (`previousTurn` in the graph state).

### Prompt rules

The follow-up sections live in `agent/prompts/follow-up.prompt.ts` and are appended by the nodes:

- **Planner** (the router until DA2.13): when the question refers to the previous result, set `followUpOf: 'previous'`, start from the previous query and change only what the user asked to change; keep metric definitions, filters, time window and datasets unless told otherwise (a replaced value replaces its filter); list each change in `ambiguities` ("What changed from the previous query?"). For a new topic, set `followUpOf: null` and ignore the previous SQL. Without a previous data turn the node forces `followUpOf` to null.
- **SQL Builder**: only when `plan.followUpOf === 'previous'` and the previous turn has SQL, the prompt adds a "Previous Query" section with the previous question, filters, time window, metric definitions and full SQL, and tells the model to keep the metric expressions, joins, filters and time window unless the plan changes them and to state its changes in `notes`.

`plan.followUpOf` is stored in message metadata and in the next turn's summary, so the behaviour is visible and testable. The benchmark's `follow_up` category measures it.

---

## User Preferences / Memory

### Overview

Users can store persistent preferences that are injected into the Planner and Explainer prompts on every invocation. Preferences accumulate over time, improving response quality and reducing the frequency of clarifying questions. Two scopes are supported:

- **Global preferences** (`ontology_id = NULL`): Apply across all conversations regardless of ontology
- **Ontology-scoped preferences** (`ontology_id = <uuid>`): Apply only to conversations using that specific ontology

When both a global and an ontology-scoped preference share the same key, the ontology-scoped value takes precedence.

### Database Table

**Table**: `data_agent_preferences`

```sql
CREATE TABLE data_agent_preferences (
  id           UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ontology_id  UUID          REFERENCES ontologies(id) ON DELETE CASCADE,  -- NULL = global
  key          VARCHAR(255)  NOT NULL,
  value        TEXT          NOT NULL,
  source       VARCHAR(20)   NOT NULL DEFAULT 'manual',  -- 'manual' or 'auto_captured'
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  UNIQUE (user_id, ontology_id, key)
);

CREATE INDEX idx_data_agent_preferences_user_id ON data_agent_preferences(user_id);
CREATE INDEX idx_data_agent_preferences_ontology_id ON data_agent_preferences(ontology_id);
```

**Columns**:

| Column | Type | Notes |
|--------|------|-------|
| `id` | UUID | Primary key |
| `user_id` | UUID | FK to `users`, CASCADE delete |
| `ontology_id` | UUID (nullable) | FK to `ontologies`, CASCADE delete. NULL = global scope |
| `key` | VARCHAR(255) | Preference name (e.g., `default_time_window`, `preferred_output_format`) |
| `value` | TEXT | Preference value (e.g., `last 12 months`, `bullet points`) |
| `source` | VARCHAR(20) | `manual` (user-created) or `auto_captured` (saved from clarification answer) |
| `created_at` | TIMESTAMPTZ | Creation timestamp |
| `updated_at` | TIMESTAMPTZ | Last update timestamp |

**Unique constraint**: `(user_id, ontology_id, key)` — one value per key per user per scope. NULL ontology_id is treated as a distinct value by PostgreSQL, so a user can have both a global and an ontology-scoped preference with the same key.

### Effective Preference Resolution

When the agent executes, it loads all preferences for the current user and combines them:

```typescript
// 1. Load global preferences (ontologyId = null)
const globalPrefs = await prisma.dataAgentPreference.findMany({
  where: { userId, ontologyId: null },
});

// 2. Load ontology-scoped preferences
const ontologyPrefs = await prisma.dataAgentPreference.findMany({
  where: { userId, ontologyId },
});

// 3. Merge: ontology-scoped overrides global for same key
const effectivePrefs = new Map(globalPrefs.map(p => [p.key, p.value]));
for (const pref of ontologyPrefs) {
  effectivePrefs.set(pref.key, pref.value);
}
```

The resulting merged map is passed to both `buildPlannerPrompt()` and `buildExplainerPrompt()`.

### Prompt Injection

Preferences are injected as a "User Preferences" section in the system prompts for two phases:

**Planner prompt injection**:
```
## User Preferences

The following preferences have been stored by the user. Use them to:
- Avoid unnecessary clarifying questions (treat these as resolved ambiguities)
- Inform which datasets, time windows, or metrics to prioritize
- Apply any formatting or output preferences to your plan

Preferences:
- default_time_window: last 12 months
- preferred_grain: monthly
- currency_format: USD millions
```

**Explainer prompt injection**:
```
## User Preferences

Apply the following user preferences when formatting your narrative response:
- preferred_output_format: bullet points with a summary table
- chart_preference: bar charts for comparisons, line charts for trends
```

### API Endpoints

All endpoints are under `/api/data-agent/preferences` and require `data_agent:read` or `data_agent:write` permission.

#### GET /api/data-agent/preferences

List preferences for the current user.

**Query Parameters**:
- `ontologyId` (UUID, optional): Filter by ontology. Omit to include all scopes.
- `scope` (enum: `global` | `ontology` | `all`, default: `all`): Filter by scope. `global` returns only null-ontologyId preferences; `ontology` requires `ontologyId` parameter.

**Response (200)**:
```json
{
  "data": [
    {
      "id": "uuid",
      "userId": "uuid",
      "ontologyId": null,
      "key": "default_time_window",
      "value": "last 12 months",
      "source": "manual",
      "createdAt": "2026-02-01T10:00:00Z",
      "updatedAt": "2026-02-01T10:00:00Z"
    },
    {
      "id": "uuid",
      "userId": "uuid",
      "ontologyId": "uuid",
      "key": "preferred_grain",
      "value": "monthly",
      "source": "auto_captured",
      "createdAt": "2026-02-05T14:30:00Z",
      "updatedAt": "2026-02-05T14:30:00Z"
    }
  ]
}
```

#### POST /api/data-agent/preferences

Create or upsert a preference. If a preference with the same `(userId, ontologyId, key)` already exists, its value is updated (upsert behavior).

**Permission**: `data_agent:write`

**Request Body**:
```json
{
  "ontologyId": "uuid",       // Optional: null or omit for global scope
  "key": "default_time_window",
  "value": "last 12 months",
  "source": "manual"          // Optional: defaults to 'manual'
}
```

**Response (201)**:
```json
{
  "data": {
    "id": "uuid",
    "userId": "uuid",
    "ontologyId": "uuid",
    "key": "default_time_window",
    "value": "last 12 months",
    "source": "manual",
    "createdAt": "2026-02-01T10:00:00Z",
    "updatedAt": "2026-02-01T10:00:00Z"
  }
}
```

#### PATCH /api/data-agent/preferences/:id

Update the value of a specific preference.

**Permission**: `data_agent:write` (owner only)

**Request Body**:
```json
{
  "value": "last 6 months"
}
```

**Response (200)**: Updated preference object.

#### DELETE /api/data-agent/preferences/:id

Delete a single preference by ID.

**Permission**: `data_agent:write` (owner only)

**Response (204)**: No content.

#### DELETE /api/data-agent/preferences

Clear preferences in bulk.

**Permission**: `data_agent:write`

**Query Parameters**:
- `ontologyId` (UUID, optional): Clear only preferences scoped to this ontology. Omit to clear ALL preferences for the current user (global + all ontology-scoped).

**Response (204)**: No content.

### Auto-Capture from Clarifications

When the user answers a clarifying question, the agent can automatically save that answer as an ontology-scoped preference to avoid asking the same question in future conversations. This behavior is controlled by the `auto_capture_mode` global preference (stored with key `auto_capture_mode`):

| Value | Behavior |
|-------|----------|
| `off` | Never auto-capture. Clarification answers are used only for the current query. |
| `auto` (default) | Automatically save clarification answers as ontology-scoped preferences with `source: 'auto_captured'`. Emits `preference_auto_saved` SSE event so the user sees a snackbar notification. |
| `ask` | Emit `preference_suggested` SSE event for each potential preference. The frontend shows a `PreferenceSuggestionBanner` with per-suggestion Save/Dismiss actions. |

**Auto-capture key naming**: The agent derives a preference key from the clarifying question using a simple slug (e.g., "What time window should I use for analysis?" → `default_time_window`). The Planner prompt provides the mapping from clarification question to preference key.

### Cascade Delete Behavior

- When an **ontology is deleted**, all preferences scoped to that ontology (`ontology_id = <ontology_uuid>`) are automatically removed via the database `ON DELETE CASCADE` constraint.
- When a **user is deleted**, all preferences belonging to that user are automatically removed.
- **Global preferences are never affected** by ontology deletion.

### New SSE Events

Three new SSE events are added to support the preferences feature:

```typescript
// Emitted in 'ask' mode when clarification answers could be saved as preferences
event: preference_suggested
data: {
  type: 'preference_suggested',
  suggestions: Array<{
    key: string,       // Preference key (e.g., 'default_time_window')
    value: string,     // Suggested preference value (user's answer)
    question: string,  // The original clarifying question this answers
  }>
}

// Emitted in 'auto' mode when preferences have been automatically saved
event: preference_auto_saved
data: {
  type: 'preference_auto_saved',
  preferences: Array<{
    key: string,    // Saved preference key
    value: string,  // Saved preference value
  }>
}
```

### Frontend UI

#### PreferencesDialog

**Location**: `apps/web/src/components/data-agent/PreferencesDialog.tsx`

Accessible via a Tune icon button in the chat header area (next to the ModelSelector or chat name).

**Features**:
- **Two tabs**: Global and Ontology (the ontology tab is only shown when a chat with an associated ontology is active)
- **Auto-capture mode toggle**: Switch between `off`, `auto`, and `ask` modes. Displayed as a labeled toggle group at the top of the dialog.
- **Preference list**: Each preference shown as a row with key, value, source badge (`manual` or `auto`), and Delete action
- **Add preference form**: Inline form with key and value text fields + Save button
- **Edit preference**: Click on a preference value to edit it inline

**Props**:
```typescript
interface PreferencesDialogProps {
  open: boolean;
  onClose: () => void;
  ontologyId: string | null;  // null when no active ontology
}
```

#### PreferenceSuggestionBanner

**Location**: `apps/web/src/components/data-agent/PreferenceSuggestionBanner.tsx`

Shown below a completed assistant message when a `preference_suggested` SSE event is received (only in `ask` mode).

**Features**:
- Displays a compact banner with each suggested preference key and value
- Per-suggestion **Save** and **Dismiss** buttons
- Dismissed suggestions are removed from the banner; saved suggestions trigger a `POST /api/data-agent/preferences` call
- The banner disappears when all suggestions are either saved or dismissed

**Props**:
```typescript
interface PreferenceSuggestionBannerProps {
  suggestions: Array<{ key: string; value: string; question: string }>;
  ontologyId: string;
  onSave: (key: string, value: string) => Promise<void>;
  onDismiss: (key: string) => void;
}
```

#### Snackbar Notification (preference_auto_saved)

When `preference_auto_saved` is received in `auto` mode, the `useDataChat` hook triggers a snackbar notification (via MUI `Snackbar` + `Alert`) listing the keys that were saved. The snackbar auto-dismisses after 5 seconds.

**Example notification text**: "2 preferences saved: default_time_window, preferred_grain"

---

## Chat Sharing

Public sharing of Data Agent conversations with zero-trust security model. Chat owners can generate cryptographically secure share links that provide read-only access to chat messages and insights without requiring authentication.

### Architecture

- **Opaque tokens**: 256-bit crypto-random via `crypto.randomBytes(32).toString('base64url')` — 43-char URL-safe string
- **Per-request validation**: Token checked against DB on every access (`isActive` + `expiresAt`)
- **Instant revocation**: Setting `isActive=false` takes effect on next request
- **Response sanitization**: Public endpoint strips all internal IDs, tool calls, token usage, and discovery internals
- **Cascade cleanup**: Chat deletion auto-deletes shares (Prisma `onDelete: Cascade`)
- **Owner-only management**: Only chat owner can create/view/revoke shares
- **No session leakage**: Public page uses `skipAuth`, never touches JWT or cookies

### Share URL Format

```
{APP_URL}/share/{shareToken}
Example: http://localhost:8319/share/k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z
```

### Sanitization Rules

The public `getSharedChat` response includes ONLY:
- `chatName`, `ontologyName`, `sharedAt`
- Messages: `role`, `content`, `status`, `createdAt`
- Message metadata subset: `plan`, `stepResults`, `verificationReport`, `dataLineage`, `joinPlan` (without YAML), `cannotAnswer`, `durationMs`, `revisionsUsed`

Explicitly STRIPPED: all UUIDs (message/chat/owner/ontology IDs), `toolCalls`, `tokensUsed`, `discovery` internals, `claimed` flag, `llmProvider`.

### Frontend

- **ShareDialog**: MUI Dialog with generate/copy/revoke states. Expiry options: 7 days, 30 days, Never.
- **SharedChatPage**: Standalone public page at `/share/:shareToken` — no auth, no Layout, no sidebar. Reuses `ChatMessage` component with synthetic IDs.
- **Share button**: In ChatView header bar, between Insights toggle and Delete button.

---

## State Schema

The agent uses LangGraph `Annotation.Root` state following the pattern from `apps/api/src/semantic-models/agent/state.ts`:

```typescript
import { Annotation } from '@langchain/langgraph';
import { BaseMessage } from '@langchain/core/messages';

export const DataAgentState = Annotation.Root({
  // ─── Inputs (set once at invocation) ───
  userQuestion: Annotation<string>,
  chatId: Annotation<string>,
  messageId: Annotation<string>,
  userId: Annotation<string>,
  ontologyId: Annotation<string>,
  connectionId: Annotation<string>,
  databaseType: Annotation<string>,
  conversationContext: Annotation<string>({
    reducer: (_, next) => next,
    default: () => '',
  }),
  relevantDatasets: Annotation<string[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // ─── Pre-fetched Dataset Details (with YAML) ───
  relevantDatasetDetails: Annotation<Array<{ name: string; description: string; source: string; yaml: string }>>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // ─── Phase Artifacts ───
  plan: Annotation<PlanArtifact | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  joinPlan: Annotation<JoinPlanArtifact | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  querySpecs: Annotation<QuerySpec[] | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  stepResults: Annotation<StepResult[] | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  verificationReport: Annotation<VerificationReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  explainerOutput: Annotation<ExplainerOutput | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Control Flow ───
  currentPhase: Annotation<DataAgentPhase | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  revisionCount: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 0,
  }),
  revisionDiagnosis: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  revisionTarget: Annotation<'sql_builder' | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Tracking ───
  toolCalls: Annotation<TrackedToolCall[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  tokensUsed: Annotation<{ prompt: number; completion: number; total: number }>({
    reducer: (prev, next) => ({
      prompt: prev.prompt + next.prompt,
      completion: prev.completion + next.completion,
      total: prev.total + next.total,
    }),
    default: () => ({ prompt: 0, completion: 0, total: 0 }),
  }),
  error: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Navigator Messages (for mini-ReAct loop) ───
  messages: Annotation<BaseMessage[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
});

export type DataAgentStateType = typeof DataAgentState.State;
```

### Key State Fields

| Field | Type | Purpose |
|-------|------|---------|
| `plan` | `PlanArtifact` | Planner output: sub-task decomposition |
| `relevantDatasetDetails` | `Array<{name, description, source, yaml}>` | Schemas of the context pack's datasets |
| `contextPack` | `ContextPack \| null` | The full context pack from `GroundingService` (DA2.6) |
| `joinPlan` | `JoinPlanArtifact` | Navigator output: datasets + join paths |
| `querySpecs` | `QuerySpec[]` | SQL Builder output: SQL per sub-task |
| `stepResults` | `StepResult[]` | Executor output: results per sub-task |
| `verificationReport` | `VerificationReport` | Verifier output: pass/fail + diagnosis |
| `explainerOutput` | `ExplainerOutput` | Explainer output: narrative + lineage |
| `revisionCount` | `number` | Tracks revision loop iterations |
| `revisionDiagnosis` | `string` | Why verification failed |
| `revisionTarget` | `'sql_builder'` | Which phase to retry |
| `toolCalls` | `TrackedToolCall[]` | Accumulator: all tool calls with phase + stepId |
| `messages` | `BaseMessage[]` | Accumulator: Navigator mini-ReAct messages |

---

## Tool Definitions

All tools rebuilt from scratch for multi-phase architecture. Each tool is allocated to specific phases.

### Tool 1: `list_datasets`

**Phase**: Navigator

**Purpose**: Discover available datasets in the ontology.

**Arguments**:
```typescript
{
  ontologyId: string,
}
```

**Returns**: List of dataset names.

**Implementation**:
```typescript
// Calls NeoOntologyService.listDatasets(ontologyId)
// Cypher: MATCH (d:Dataset {ontologyId: $ontologyId}) RETURN d.name
```

---

### Tool 2: `get_dataset_details`

**Phases**: Navigator, SQL Builder

**Purpose**: Get full schema (fields, descriptions, sample values) for a dataset.

**Arguments**:
```typescript
{
  datasetName: string,
  ontologyId: string,
}
```

**Returns**: YAML-formatted schema with field names, descriptions, types, sample values.

**Implementation**:
```typescript
// Calls NeoOntologyService.getDatasetAsYaml(ontologyId, datasetName)
// Returns OSI-format dataset definition
```

---

### Tool 3: `get_relationships`

**Phase**: Navigator

**Purpose**: Get ALL RELATES_TO edges in the ontology (for join path discovery).

**Arguments**:
```typescript
{
  ontologyId: string,
}
```

**Returns**: List of relationship edges with from/to dataset names and column mappings.

**Implementation**:
```typescript
// NEW tool, calls NeoOntologyService.getAllRelationships(ontologyId)
// Cypher:
// MATCH (from:Dataset {ontologyId: $ontologyId})-[r:RELATES_TO]->(to:Dataset {ontologyId: $ontologyId})
// RETURN from.name, to.name, r.name, r.fromColumns, r.toColumns
```

---

### Tool 4: `get_sample_data`

**Phases**: SQL Builder, Executor

**Purpose**: Fetch sample rows (LIMIT 10) from a table.

**Arguments**:
```typescript
{
  tableName: string,
  connectionId: string,
  limit?: number,  // default: 10
}
```

**Returns**: JSON array of sample rows.

**Implementation**:
```typescript
// Calls DiscoveryService.executeSampleQuery(connectionId, tableName, limit)
// Executes: SELECT * FROM <schema>.<table> LIMIT 10
```

---

### Tool 5: `query_database`

**Phase**: Executor

**Purpose**: Execute SQL query with 30s timeout and SELECT-only enforcement (read-only by construction).

**Arguments**:
```typescript
{
  sql: string,
  connectionId: string,
  maxRows?: number,  // default: 1000
}
```

**Returns**: `{ rows: any[], rowCount: number, columns: string[] }`

**Implementation**:
```typescript
// Calls DiscoveryService.executeQuery(connectionId, sql, maxRows, timeout: 30000)
// Validates SQL is SELECT-only (no INSERT/UPDATE/DELETE/DROP)
// Enforces 30s timeout
// Truncates result to maxRows
```

**Safety**:
- Read-only enforcement via SQL regex validation
- Connection pool isolation (cannot access other users' connections)
- Query timeout (30s hard limit)
- Result size limit (maxRows parameter)

---

### Tool 6: `run_python`

**Phases**: Executor, Verifier, Explainer

**Purpose**: Execute Python code in isolated Docker sandbox with data injection.

**Arguments**:
```typescript
{
  code: string,
  data?: Record<string, any>,  // Injected as variables
  timeout?: number,  // default: 30s
}
```

**Returns**: `{ stdout: string, stderr: string, charts: string[], error?: string }`

**Implementation**:
```typescript
// Calls SandboxService.executeCode(code, data, timeout)
// POSTs to Docker sandbox Flask API: http://sandbox:5000/execute
// Sandbox runs code in isolated process with 512MB memory limit
// Pre-installed packages: pandas, numpy, matplotlib, seaborn, scipy, scikit-learn
// Charts saved to /tmp/*.png and returned as base64-encoded strings
```

**Safety**:
- No network access (--network none in Docker)
- Read-only filesystem except /tmp
- 512MB memory limit
- 30s execution timeout
- No file system access beyond /tmp
- Cannot access environment variables or secrets

---

## SSE Streaming

The agent streams execution progress via Server-Sent Events (SSE) using the same `AgentStreamController` pattern as semantic models.

### SSE Event Types

| Event Type | Payload | Emitted By | Description |
|------------|---------|------------|-------------|
| `message_start` | `{ messageId, chatId }` | Stream controller | Message generation started |
| `discovery_start` | `{}` | Agent service | Dataset discovery pipeline started |
| `discovery_complete` | `{ embeddingDurationMs, vectorSearchDurationMs, yamlFetchDurationMs, matchedDatasets, datasetsWithYaml, preferencesLoaded, timings, retrieval, retrievalMode, packDatasets, joinStatus, trimmed, warnings }` | Agent service | Grounding (context pack) complete with timing and results |
| `message_chunk` | `{ content: string }` | Explainer | A text delta of the answer (data narrative and conversational answer). Only text blocks are forwarded (no reasoning or web search blocks). Concatenated in order, the deltas equal the `text` event that follows. |
| `text` | `{ content: string }` | Explainer | The full answer, always sent after the deltas. If the stream fails mid-way the Explainer falls back to one non-streaming call and this event carries its answer; clients replace any partial text with it. |
| `step_result` | `{ stepId, columns, rows, rowCount, truncated }` | Executor | Early result: sent as soon as a SQL step's full query returns. `rows` is the first 50 rows (JSON-safe values), `rowCount` the full count. The web client shows it as a table under the phase indicator until `message_complete`. |
| `message_complete` | `{ messageId, metadata }` | Stream controller | Message generation complete |
| `message_error` | `{ error: string, code: string }` | Stream controller | Fatal error occurred |
| `phase_start` | `{ phase: string, description: string }` | All phase nodes | Phase execution started |
| `phase_complete` | `{ phase: string }` | All phase nodes | Phase execution complete |
| `phase_artifact` | `{ phase: string, artifact: object }` | All phase nodes | Structured phase output |
| `step_start` | `{ stepId: number, description: string, strategy: string }` | Executor | Sub-task execution started |
| `step_complete` | `{ stepId: number }` | Executor | Sub-task execution complete |
| `tool_start` | `{ phase: string, stepId?: number, name: string, args: object }` | All phases | Tool call started |
| `tool_end` | `{ phase: string, stepId?: number, name: string, result: string }` | All phases | Tool call complete |
| `tool_error` | `{ phase: string, stepId?: number, name: string, error: string }` | All phases | Tool call failed |
| `token_update` | `{ phase: string, tokensUsed: { prompt: number, completion: number, total: number } }` | All phase nodes | Per-phase token usage report |
| `llm_call_start` | `{ phase, callIndex, stepId?, purpose, provider, model, structuredOutput, promptSummary, streaming? }` | All phase nodes | LLM call started (`streaming: true` for the Explainer's streamed call) |
| `llm_call_end` | `{ phase, callIndex, stepId?, purpose, durationMs, timeToFirstTokenMs?, promptTokens, completionTokens, totalTokens, responsePreview, toolCallCount }` | All phase nodes | LLM call completed (`timeToFirstTokenMs` on streamed calls) |
| `clarification_requested` | `{ questions: Array<{ question: string, assumption: string }> }` | Planner (via agent service) | Agent needs user clarification before proceeding |
| `preference_suggested` | `{ suggestions: Array<{ key: string, value: string, question: string }> }` | Agent service (ask mode) | Preferences suggested for user to save |
| `preference_auto_saved` | `{ preferences: Array<{ key: string, value: string }> }` | Agent service (auto mode) | Preferences automatically saved from clarification |

### SSE Event Examples

```typescript
// Phase start
event: phase_start
data: {"phase":"planner","description":"Decomposing question into sub-tasks"}

// Phase artifact (structured output)
event: phase_artifact
data: {"phase":"planner","artifact":{"complexity":"analytical","intent":"...","steps":[...]}}

// Phase complete
event: phase_complete
data: {"phase":"planner"}

// Step start (from executor)
event: step_start
data: {"stepId":1,"description":"Get monthly revenue per store","strategy":"sql"}

// Tool call (with phase and stepId)
event: tool_start
data: {"phase":"executor","stepId":1,"name":"query_database","args":{"sql":"SELECT ...","connectionId":"..."}}

event: tool_end
data: {"phase":"executor","stepId":1,"name":"query_database","result":"100 rows returned"}

// Early result (first 50 rows), right after the query returns
data: {"type":"step_result","stepId":1,"columns":["store","revenue"],"rows":[["S1",1200.5]],"rowCount":100,"truncated":true}

// Step complete
event: step_complete
data: {"stepId":1}

// Answer text, streamed by the Explainer, then the full text
data: {"type":"message_chunk","content":"Store S1 "}
data: {"type":"message_chunk","content":"led revenue."}
data: {"type":"text","content":"Store S1 led revenue."}

// Verification event
event: phase_artifact
data: {"phase":"verifier","artifact":{"passed":true,"checks":[{"name":"Grain validation","passed":true,"message":"No duplicates at store-month level"}]}}

// Final message complete
event: message_complete
data: {"messageId":"uuid","metadata":{"toolCalls":[...],"tokensUsed":{...},"plan":{...},"verificationReport":{...},"dataLineage":{...}}}
```

### Streaming the answer (DA2.10)

- **Server.** The Explainer calls the model's `stream()` through `DataAgentTracer.traceStream`, which forwards each text delta as `message_chunk`, aggregates the chunks into the final message, and records token usage (from the stream's `usage_metadata`; `@langchain/openai` requests it by default with `streamUsage`) and `timeToFirstTokenMs` in the trace. A stream error is recorded as an error trace and the Explainer falls back to one `invoke`. A model without `stream()` uses `invoke` directly.
- **Client.** `useDataChat` buffers `message_chunk` deltas and appends them every 50 ms (one state update per batch; chunks are not added to `streamEvents`). The `text` and `message_complete` events replace the streamed text. `step_result` tables render under the phase indicator (`StepResultPreview`) until `message_complete`. While streaming, the thread jumps to the bottom instead of smooth-scrolling, unless the person scrolled up. The composer's send button becomes Stop; Stop keeps the partial text and marks it "Stopped. This answer is incomplete." (client-side only).
- **Unchanged.** The stored message, shared chats, reloads and MCP `ask_question` use the final content only.

### Frontend SSE Parsing

The `useDataChat.ts` hook parses SSE events using `fetch()` + `ReadableStream`:

```typescript
const response = await fetch(`/api/data-agent/stream/${messageId}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ chatId, question }),
});

const reader = response.body.getReader();
const decoder = new TextDecoder();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;

  const chunk = decoder.decode(value);
  const lines = chunk.split('\n');

  for (const line of lines) {
    if (line.startsWith('data: ')) {
      const data = JSON.parse(line.slice(6));
      handleEvent(data);  // Dispatch to state reducers
    }
  }
}
```

### Phase Progress Tracking

The frontend maintains phase progress state:

```typescript
const [phaseProgress, setPhaseProgress] = useState({
  current: null,
  completed: [],
  phases: ['planner', 'navigator', 'sql_builder', 'executor', 'verifier', 'explainer'],
});

function handleEvent(event: DataAgentStreamEvent) {
  if (event.type === 'phase_start') {
    setPhaseProgress(prev => ({ ...prev, current: event.phase }));
  }
  if (event.type === 'phase_complete') {
    setPhaseProgress(prev => ({
      ...prev,
      current: null,
      completed: [...prev.completed, event.phase],
    }));
  }
}
```

---

## Message Metadata

All phase artifacts and tracking data are stored in `data_chat_messages.metadata` JSONB column:

```typescript
interface DataAgentMessageMetadata {
  // Tool execution tracking (extended with phase + stepId)
  toolCalls: Array<{
    phase: string,              // 'planner' | 'navigator' | 'sql_builder' | 'executor' | 'verifier' | 'explainer'
    stepId?: number,            // Only for executor tools
    name: string,
    args: Record<string, any>,
    result?: string,            // Truncated to 2000 chars
  }>;

  // Token usage
  tokensUsed: {
    prompt: number;
    completion: number;
    total: number;
  };

  // Timing
  startedAt?: number;   // Timestamp (ms) when generation started
  durationMs?: number;  // Total elapsed time in milliseconds

  // Dataset references
  datasetsUsed: string[];

  // Phase artifacts (NEW)
  plan?: PlanArtifact;                      // Sub-task decomposition
  joinPlan?: JoinPlanArtifact;              // Discovered join paths
  stepResults?: StepResult[];               // Execution results per sub-task
  verificationReport?: {                    // Validation status
    passed: boolean;
    checks: Array<{ name: string; passed: boolean; message: string }>;
  };
  dataLineage?: {                           // Final data lineage
    datasets: string[];
    joins: Array<{ from: string; to: string; on: string }>;
    timeWindow: string | null;
    filters: string[];
    grain: string;
    rowCount: number | null;
  };

  // Revision tracking (NEW)
  revisionsUsed: number;

  // Error tracking
  error?: {
    message: string;
    code: string;
    timestamp: string;
  };

  // Execution state
  claimed?: boolean;

  // Clarification state (when status = 'clarification_needed')
  clarificationQuestions?: Array<{
    question: string;
    assumption: string;
  }>;

  // Structured summary of this data turn for the next question (DA2.16)
  turnSummary?: TurnSummary;   // see "Follow-up Questions and Conversation Context"

  // Dataset discovery results (NEW)
  discovery?: {
    embeddingDurationMs: number;
    vectorSearchDurationMs: number;
    yamlFetchDurationMs: number;
    matchedDatasets: Array<{ name: string; score: number }>;
    datasetsWithYaml: number;
    preferencesLoaded: number;
  };
}
```

### Metadata Usage

1. **Conversation Context**: Last 10 messages' `turnSummary` (or a summary rebuilt from older metadata) and text build the context for the Planner and Explainer (DA2.16)
2. **Data Lineage Display**: Frontend shows `dataLineage` in message footer
3. **Verification Badge**: Frontend shows checkmark or warning icon based on `verificationReport.passed`
4. **Tool Call Inspection**: ToolCallAccordion groups tools by `phase` and `stepId`
5. **Debugging**: Full execution trace available in metadata for troubleshooting

---

## Database Schema

### Prisma Models

Located in `apps/api/prisma/schema.prisma`:

```prisma
model DataChat {
  id          String            @id @default(uuid()) @db.Uuid
  name        String            @db.VarChar(255)
  ontologyId  String            @map("ontology_id") @db.Uuid
  ownerId     String            @map("owner_id") @db.Uuid
  llmProvider String?           @map("llm_provider") @db.VarChar(50)  // Selected LLM provider (openai, anthropic, azure). Null = system default.
  createdAt   DateTime          @default(now()) @map("created_at") @db.Timestamptz
  updatedAt   DateTime          @updatedAt @map("updated_at") @db.Timestamptz

  // Relations
  ontology Ontology          @relation("DataChatOntology", fields: [ontologyId], references: [id], onDelete: Cascade)
  owner    User              @relation("UserDataChats", fields: [ownerId], references: [id], onDelete: Cascade)
  messages DataChatMessage[] @relation("ChatMessages")
  shares   DataChatShare[]   @relation("ChatShares")

  @@index([ownerId])
  @@index([ontologyId])
  @@index([updatedAt])
  @@map("data_chats")
}

model DataChatMessage {
  id        String   @id @default(uuid()) @db.Uuid
  chatId    String   @map("chat_id") @db.Uuid
  role      String   @db.VarChar(20)  // 'user' or 'assistant'
  content   String   @db.Text
  metadata  Json?    // Extended with phase artifacts and clarification questions
  status    String   @default("complete") @db.VarChar(20)  // 'generating', 'complete', 'failed', 'clarification_needed'
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz

  // Relations
  chat DataChat @relation("ChatMessages", fields: [chatId], references: [id], onDelete: Cascade)

  @@index([chatId])
  @@index([createdAt])
  @@map("data_chat_messages")
}

model DataAgentPreference {
  id         String    @id @default(uuid()) @db.Uuid
  userId     String    @map("user_id") @db.Uuid
  ontologyId String?   @map("ontology_id") @db.Uuid  // null = global scope
  key        String    @db.VarChar(255)
  value      String    @db.Text
  source     String    @default("manual") @db.VarChar(20)  // 'manual' or 'auto_captured'
  createdAt  DateTime  @default(now()) @map("created_at") @db.Timestamptz
  updatedAt  DateTime  @updatedAt @map("updated_at") @db.Timestamptz

  // Relations
  user     User      @relation("UserDataAgentPreferences", fields: [userId], references: [id], onDelete: Cascade)
  ontology Ontology? @relation("OntologyDataAgentPreferences", fields: [ontologyId], references: [id], onDelete: Cascade)

  @@unique([userId, ontologyId, key])
  @@index([userId])
  @@index([ontologyId])
  @@map("data_agent_preferences")
}

model DataChatShare {
  id          String    @id @default(uuid()) @db.Uuid
  chatId      String    @map("chat_id") @db.Uuid
  shareToken  String    @unique @map("share_token") @db.VarChar(64)
  createdById String    @map("created_by_id") @db.Uuid
  expiresAt   DateTime? @map("expires_at") @db.Timestamptz
  isActive    Boolean   @default(true) @map("is_active")
  viewCount   Int       @default(0) @map("view_count")
  createdAt   DateTime  @default(now()) @map("created_at") @db.Timestamptz
  updatedAt   DateTime  @updatedAt @map("updated_at") @db.Timestamptz

  // Relations
  chat      DataChat @relation("ChatShares", fields: [chatId], references: [id], onDelete: Cascade)
  createdBy User     @relation("UserDataChatShares", fields: [createdById], references: [id], onDelete: Cascade)

  @@index([chatId])
  @@index([shareToken])
  @@index([createdById])
  @@map("data_chat_shares")
}
```

The `DataAgentPreference` model requires a new migration. The `DataChatMessage.status` column gains the `clarification_needed` value (no migration required — the column is a plain VARCHAR with no database-level enum constraint).

---

## API Endpoints

All endpoints require authentication. Base path: `/api/data-agent`

### 1. List Data Chats

```http
GET /api/data-agent/chats
```

**Query Parameters:**
- `page` (number, default: 1)
- `pageSize` (number, default: 20)
- `search` (string, optional)
- `ontologyId` (UUID, optional)
- `sortBy` (enum, default: 'updatedAt')
- `sortOrder` (enum, default: 'desc')

**Permission:** `data_agent:read`

**Response (200):**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "name": "Sales Analysis Q4 2025",
        "ontologyId": "uuid",
        "ownerId": "uuid",
        "createdAt": "2025-01-15T10:00:00Z",
        "updatedAt": "2025-01-15T14:30:00Z",
        "messageCount": 12
      }
    ],
    "pagination": {
      "page": 1,
      "pageSize": 20,
      "totalItems": 45,
      "totalPages": 3
    }
  }
}
```

---

### 2. Create Data Chat

```http
POST /api/data-agent/chats
```

**Permission:** `data_agent:write`

**Request Body:**
```json
{
  "name": "Sales Analysis Q4 2025",
  "ontologyId": "uuid",
  "llmProvider": "openai"  // Optional: openai | anthropic | azure. Null = system default.
}
```

**Response (201):**
```json
{
  "data": {
    "id": "uuid",
    "name": "Sales Analysis Q4 2025",
    "ontologyId": "uuid",
    "ownerId": "uuid",
    "llmProvider": "openai",
    "createdAt": "2025-01-15T10:00:00Z",
    "updatedAt": "2025-01-15T10:00:00Z"
  }
}
```

---

### 3. Get Data Chat

```http
GET /api/data-agent/chats/:chatId
```

**Permission:** `data_agent:read` (owner only)

**Response (200):**
```json
{
  "data": {
    "id": "uuid",
    "name": "Sales Analysis Q4 2025",
    "ontologyId": "uuid",
    "ownerId": "uuid",
    "createdAt": "2025-01-15T10:00:00Z",
    "updatedAt": "2025-01-15T14:30:00Z",
    "messageCount": 12
  }
}
```

---

### 4. Update Data Chat

```http
PATCH /api/data-agent/chats/:chatId
```

**Permission:** `data_agent:write` (owner only)

**Request Body:**
```json
{
  "name": "Updated Chat Name",
  "llmProvider": "anthropic"  // Optional: change provider mid-conversation. Null = clear and use system default.
}
```

**Response (200):**
```json
{
  "data": {
    "id": "uuid",
    "name": "Updated Chat Name",
    "ontologyId": "uuid",
    "ownerId": "uuid",
    "llmProvider": "anthropic",
    "createdAt": "2025-01-15T10:00:00Z",
    "updatedAt": "2025-01-15T15:00:00Z"
  }
}
```

---

### 5. Delete Data Chat

```http
DELETE /api/data-agent/chats/:chatId
```

**Permission:** `data_agent:delete` (owner only)

**Response (204):** No content

---

### 6. List Messages

```http
GET /api/data-agent/chats/:chatId/messages
```

**Query Parameters:**
- `page` (number, default: 1)
- `pageSize` (number, default: 50)

**Permission:** `data_agent:read` (owner only)

**Response (200):**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "chatId": "uuid",
        "role": "user",
        "content": "What were the top selling products last month?",
        "metadata": null,
        "status": "complete",
        "createdAt": "2025-01-15T10:00:00Z"
      },
      {
        "id": "uuid",
        "chatId": "uuid",
        "role": "assistant",
        "content": "Based on the analysis...",
        "metadata": {
          "toolCalls": [...],
          "tokensUsed": {...},
          "datasetsUsed": ["orders", "products"],
          "plan": {...},
          "verificationReport": { "passed": true, "checks": [...] },
          "dataLineage": {...},
          "revisionsUsed": 0
        },
        "status": "complete",
        "createdAt": "2025-01-15T10:01:30Z"
      }
    ],
    "pagination": {
      "page": 1,
      "pageSize": 50,
      "totalItems": 12,
      "totalPages": 1
    }
  }
}
```

---

### 7. Send Message (SSE Streaming)

```http
POST /api/data-agent/stream/:messageId
```

**Permission:** `data_agent:write` (owner only)

**Request Body:**
```json
{
  "chatId": "uuid",
  "question": "What were the top selling products last month?"
}
```

**Response (200):** SSE stream (see SSE Streaming section for event types)

**Flow:**
1. Frontend creates message with status='generating'
2. POST to `/api/data-agent/stream/:messageId`
3. Backend executes StateGraph and streams phase/step/tool events
4. Frontend updates UI in real-time
5. On completion, message status set to 'complete' with full metadata. If clarification is needed, status is set to 'clarification_needed' and the stream ends after emitting `clarification_requested`

---

### 8. List Preferences

```http
GET /api/data-agent/preferences
```

**Permission:** `data_agent:read`

**Query Parameters:**
- `ontologyId` (UUID, optional): Filter to a specific ontology scope
- `scope` (enum: `global` | `ontology` | `all`, default: `all`): Scope filter. `ontology` requires `ontologyId`.

**Response (200):**
```json
{
  "data": [
    {
      "id": "uuid",
      "userId": "uuid",
      "ontologyId": null,
      "key": "default_time_window",
      "value": "last 12 months",
      "source": "manual",
      "createdAt": "2026-02-01T10:00:00Z",
      "updatedAt": "2026-02-01T10:00:00Z"
    }
  ]
}
```

---

### 9. Create or Upsert Preference

```http
POST /api/data-agent/preferences
```

**Permission:** `data_agent:write`

**Request Body:**
```json
{
  "ontologyId": "uuid",
  "key": "default_time_window",
  "value": "last 12 months",
  "source": "manual"
}
```

**Response (201):** Created or updated preference object.

---

### 10. Update Preference

```http
PATCH /api/data-agent/preferences/:id
```

**Permission:** `data_agent:write` (owner only)

**Request Body:**
```json
{
  "value": "last 6 months"
}
```

**Response (200):** Updated preference object.

---

### 11. Delete Preference

```http
DELETE /api/data-agent/preferences/:id
```

**Permission:** `data_agent:write` (owner only)

**Response (204):** No content.

---

### 12. Clear Preferences (Bulk)

```http
DELETE /api/data-agent/preferences
```

**Permission:** `data_agent:write`

**Query Parameters:**
- `ontologyId` (UUID, optional): Clear only preferences for this ontology. Omit to clear ALL preferences (global + all ontology-scoped) for the current user.

**Response (204):** No content.

---

### 13. Create Chat Share

```http
POST /api/data-agent/chats/:id/share
```

**Permission:** `data_agent:write` (owner only)

Creates a public share link. Idempotent — returns existing active share if one exists.

**Request Body:**
```json
{
  "expiresInDays": 30
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `expiresInDays` | number | No | Days until link expires (1-365). Omit for no expiration. |

**Response (201):**
```json
{
  "id": "uuid",
  "shareToken": "k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z",
  "shareUrl": "http://localhost:8319/share/k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z",
  "expiresAt": "2026-03-24T00:00:00.000Z",
  "isActive": true,
  "viewCount": 0,
  "createdAt": "2026-02-22T12:00:00.000Z"
}
```

**Error Cases:**
- 404 Not Found - Chat not found or not owned by user

---

### 14. Get Chat Share Status

```http
GET /api/data-agent/chats/:id/share
```

**Permission:** `data_agent:read` (owner only)

Returns the active share info for a chat, or 404 if no active share exists.

**Response (200):**
```json
{
  "id": "uuid",
  "shareToken": "k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z",
  "shareUrl": "http://localhost:8319/share/k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z",
  "expiresAt": "2026-03-24T00:00:00.000Z",
  "isActive": true,
  "viewCount": 42,
  "createdAt": "2026-02-22T12:00:00.000Z"
}
```

**Error Cases:**
- 404 Not Found - Chat not found, not owned by user, or no active share

---

### 15. Revoke Chat Share

```http
DELETE /api/data-agent/chats/:id/share
```

**Permission:** `data_agent:write` (owner only)

Soft-revokes the share by setting `isActive=false`. Takes effect immediately on next access.

**Response:** 204 No Content

**Error Cases:**
- 404 Not Found - Chat not found, not owned by user, or no active share

---

### 16. View Shared Chat (Public)

```http
GET /api/data-agent/share/:shareToken
```

**Public endpoint** — No authentication required. Decorated with `@Public()`.

Returns sanitized chat data. Increments `viewCount` on each access (fire-and-forget).

**Route ordering note:** This route is placed BEFORE `chats/:id` routes in the controller to prevent Fastify from treating "share" as a UUID parameter.

**Response (200):**
```json
{
  "chatName": "Sales Analysis Q4 2025",
  "ontologyName": "E-Commerce Ontology",
  "sharedAt": "2026-02-22T12:00:00.000Z",
  "messages": [
    {
      "role": "user",
      "content": "What were total sales last quarter?",
      "status": "complete",
      "createdAt": "2026-02-22T12:00:00.000Z",
      "metadata": null
    },
    {
      "role": "assistant",
      "content": "Based on the analysis...",
      "status": "complete",
      "createdAt": "2026-02-22T12:00:05.000Z",
      "metadata": {
        "plan": { "..." },
        "stepResults": ["..."],
        "verificationReport": { "..." },
        "dataLineage": { "..." }
      }
    }
  ]
}
```

**Error Cases:**
- 404 Not Found - Share token does not exist
- 410 Gone - Share link has been revoked or has expired

---

## Security

### Authentication & Authorization

- All endpoints require JWT authentication
- Chat ownership enforced (users can only access their own chats)
- RBAC permissions: `data_agent:read`, `data_agent:write`, `data_agent:delete`
- Ontology access validated (user must have `ontologies:read` permission for ontologyId)
- **Public share endpoint**: `GET /api/data-agent/share/:shareToken` uses `@Public()` decorator (no JWT required)
- **Share response sanitization**: All internal IDs, tool calls, token usage, and discovery internals stripped from public responses

### SQL Injection Prevention

- All SQL queries executed via parameterized queries (Prisma, pg driver)
- User-provided SQL is NOT parameterized (agent generates raw SQL)
- SQL validation enforces SELECT-only (regex check for INSERT/UPDATE/DELETE/DROP)
- Connection pool isolation (agent can only access connectionId owned by userId)

### Python Sandbox Security

- Isolated Docker container with no network access (`--network none`)
- Read-only filesystem except `/tmp`
- 512MB memory limit
- 30s execution timeout
- No environment variables or secrets passed to sandbox
- Pre-installed packages only (no pip install)

### Neo4j Security

- All Cypher queries scoped to `ontologyId` (namespace isolation)
- No WRITE operations (read-only graph access)
- Graph access validated (user must own ontology)

### Rate Limiting

- SSE streaming endpoint limited to 1 concurrent request per user
- Atomic claim check prevents duplicate agent execution for same messageId
- Tool execution timeouts prevent infinite loops

---

## RBAC Permissions

### Data Agent Permissions

| Permission | Roles | Description |
|------------|-------|-------------|
| `data_agent:read` | Viewer, Contributor, Admin | View own chats, messages, and preferences |
| `data_agent:write` | Contributor, Admin | Create chats, send messages, manage preferences |
| `data_agent:delete` | Contributor, Admin | Delete own chats |

### Dependency Permissions

Data Agent requires access to related resources:

| Permission | Required For |
|------------|--------------|
| `ontologies:read` | Load ontology for chat creation |
| `connections:read` | Access database connection for query execution |
| `semantic_models:read` | Optional: view source semantic model |

---

## Embedding Service

The `EmbeddingService` generates vector embeddings for dataset descriptions to enable semantic search.

### Provider Support

Currently supports **OpenAI** only:
- Model: `text-embedding-3-small` (1536 dimensions)
- Configuration: `OPENAI_API_KEY` environment variable

### Usage

```typescript
const embedding = await embeddingService.generateEmbedding(text);
// Returns: number[] (1536 dimensions)
```

### Integration

1. **Ontology creation and rebuild**: every `Dataset`, `Field` and `Metric` node gets an embedding of a short text (batched, 256 texts per request; see `docs/specs/ONTOLOGY.md`, "Embeddings")
2. **Query time**: the user question is embedded once and `GroundingService` searches the ontology's own nodes (see "Dataset Discovery Pipeline")
3. **Context injection**: the context pack's datasets, metrics and model context are passed to the Planner (`relevantDatasets`, `relevantDatasetDetails`, `semanticContext`)

---

## Neo4j Vector Search

The `NeoVectorService` performs similarity search on ontology graphs.

### Scoped search (DA2.6)

`searchScoped(ontologyId, label, queryEmbedding, topK)` scores every node of one label (`Dataset`, `Field` or `Metric`) in one ontology exactly; no index is involved:

```cypher
MATCH (n:Field {ontologyId: $ontologyId})
WHERE n.embedding IS NOT NULL AND size(n.embedding) = size($queryEmbedding)
WITH n, vector.similarity.cosine(n.embedding, $queryEmbedding) AS score
RETURN n.name AS name, n.datasetName AS datasetName, score
ORDER BY score DESC, name ASC
LIMIT $topK
```

An ontology has on the order of a thousand nodes, so exact scoring takes milliseconds and never returns another ontology's nodes.

### Deprecated: index search

`searchSimilar` queries the `dataset_embedding` vector index shared by all ontologies and filters by `ontologyId` afterwards, so an ontology can get few or no hits. It has no callers in the agent any more and is kept until removed. The index is still created on ontology creation (1536 dimensions, cosine).

### Relationship Navigation (NEW)

Multi-phase architecture adds graph navigation for join path discovery:

```cypher
-- Get all RELATES_TO edges (for Navigator)
MATCH (from:Dataset {ontologyId: $ontologyId})-[r:RELATES_TO]->(to:Dataset {ontologyId: $ontologyId})
RETURN from.name, to.name, r.name, r.fromColumns, r.toColumns

-- Find shortest join path between two datasets (for Navigator)
MATCH (start:Dataset {ontologyId: $ontologyId, name: $fromDataset}),
      (end:Dataset {ontologyId: $ontologyId, name: $toDataset}),
      path = shortestPath((start)-[:RELATES_TO*..5]-(end))
RETURN [n IN nodes(path) | n.name] AS pathNames,
       [r IN relationships(path) | {
         from: startNode(r).name,
         to: endNode(r).name,
         fromColumns: r.fromColumns,
         toColumns: r.toColumns,
         name: r.name
       }] AS rels
LIMIT 3
```

---

## Docker Python Sandbox

The `SandboxService` executes Python code in an isolated Docker container for data analysis and visualization.

### Sandbox Architecture

- **Image**: `knecta-data-agent-sandbox` (Flask-based)
- **Runtime**: Docker container with 512MB memory limit
- **Network**: No network access (`--network none`)
- **Filesystem**: Read-only except `/tmp`
- **Process Isolation**: Each execution runs in a separate subprocess

### Pre-installed Packages

- `pandas`, `numpy` - Data manipulation
- `matplotlib`, `seaborn` - Visualization
- `scipy`, `scikit-learn` - Statistical analysis
- `json`, `base64` - Serialization

### API Endpoint

```http
POST http://sandbox:5000/execute
Content-Type: application/json

{
  "code": "import pandas as pd\nprint(df.head())",
  "data": {
    "df": [{"col1": 1, "col2": 2}]
  },
  "timeout": 30
}
```

**Response:**
```json
{
  "stdout": "   col1  col2\n0     1     2",
  "stderr": "",
  "charts": [],  // base64-encoded PNG strings
  "error": null
}
```

### Chart Generation

Code can generate charts by saving to `/tmp/*.png`:

```python
import matplotlib.pyplot as plt
import pandas as pd

df = pd.DataFrame(data)
df.plot(kind='bar')
plt.savefig('/tmp/chart.png')
```

The sandbox Flask app scans `/tmp/` after execution and returns all `.png` files as base64-encoded strings.

### Security

- No access to host filesystem
- No environment variables
- No network access (cannot download packages or call APIs)
- Memory limit enforced by Docker (`--memory=512m`)
- Execution timeout (default 30s, configurable)

---

## Frontend Components

### PhaseIndicator (NEW)

MUI Stepper component showing 6-phase progress.

**Location**: `apps/web/src/components/data-agent/PhaseIndicator.tsx`

**Props**:
```typescript
{
  currentPhase: string | null,
  completedPhases: string[],
  phases: string[],  // ['planner', 'navigator', 'sql_builder', 'executor', 'verifier', 'explainer']
}
```

**Rendering**:
- Active step: `currentPhase`
- Completed steps: checkmark icon
- Pending steps: gray
- Updates in real-time as SSE events arrive

---

### AgentInsightsPanel (NEW)

Right-side panel showing real-time and historical agent execution details.

**Location**: `apps/web/src/components/data-agent/AgentInsightsPanel.tsx`

**Props**:
```typescript
interface AgentInsightsPanelProps {
  messages: DataChatMessage[];
  streamEvents: DataAgentStreamEvent[];
  isStreaming: boolean;
  onClose: () => void;
}
```

**Features**:
- **Dual-mode rendering**: Live mode (during streaming, reads from `streamEvents[]`) and History mode (after completion, reads from message `metadata`)
- **Stats Row**: Duration (live-ticking timer), Input tokens, Output tokens, Total tokens — displayed as 2x2 grid cards
- **Execution Plan**: Shows planner's sub-task list with real-time status icons (pending: gray circle, running: spinning loop, complete: green check, failed: red error)
- **Phase Details**: Collapsible accordion per phase (Planner, Navigator, SQL Builder, Executor, Verifier, Explainer) with status dot (pulsing blue for active, green for complete), tool calls listed inside
- **Verification Summary**: Shows pass/fail badge and individual check results (only in history mode from metadata)
- **Data Lineage**: Datasets as chips, grain, row count (only in history mode from metadata)

**Layout Integration** (in `DataAgentPage.tsx`):
- Desktop (lg+): Fixed 360px right pane, opens automatically when streaming starts
- Tablet (md-lg): Drawer from right, 360px
- Mobile: Full-screen drawer
- Toggle via Analytics icon button in ChatView header

**Utility Functions** (`insightsUtils.ts`):

**Location**: `apps/web/src/components/data-agent/insightsUtils.ts`

Helper functions for the insights panel:
- `extractPlan()`: Gets plan from stream events (live) or metadata (history)
- `extractStepStatuses()`: Gets per-step status (pending/running/complete/failed) with result summaries
- `extractPhaseDetails()`: Gets per-phase status + tool call lists from events or metadata
- `extractLiveTokens()`: Sums `token_update` stream events to get cumulative token counts during streaming
- `formatDuration()`: Formats ms as `m:ss`
- `formatTokenCount()`: Formats number with locale commas

**Custom Hook** (`useElapsedTimer.ts`):

**Location**: `apps/web/src/hooks/useElapsedTimer.ts`

Custom hook that provides a live elapsed timer string. Takes `startedAt` (timestamp ms) and `isActive` (boolean). Updates every 1 second via `setInterval` when active. Returns formatted duration string.

---

### LlmTracesSection (NEW)

Displays LLM interaction traces within the `AgentInsightsPanel`.

**Location**: `apps/web/src/components/data-agent/LlmTracesSection.tsx`

**Props**:
```typescript
interface LlmTracesSectionProps {
  chatId: string;
  messageId: string;
  streamEvents: DataAgentStreamEvent[];
  isStreaming: boolean;
}
```

**Features**:
- **Dual-mode rendering**: Live mode (reads from SSE events), History mode (fetches from REST API)
- **Compact trace cards**: Phase, purpose, provider/model, tokens, duration
- **Click to expand**: Opens `LlmTraceDialog` with full trace details
- **Live updates**: New traces appear as `llm_call_end` events arrive during streaming
- **Color-coded phases**: Different background colors per phase for visual grouping

**Live Mode** (during streaming):
- Filters `streamEvents` for `llm_call_start` and `llm_call_end` events
- Shows "In progress..." status for calls that started but haven't completed
- Updates in real-time as events arrive

**History Mode** (after completion):
- Fetches traces from `GET /api/data-agent/chats/:chatId/messages/:messageId/traces`
- Displays all persisted traces with full metadata
- No loading spinner (data already available)

**Integration**: Rendered within `AgentInsightsPanel` as a collapsible accordion section, positioned after "Phase Details" and before "Join Graph".

---

### LlmTraceDialog (NEW)

Full-screen dialog showing complete trace details when a trace card is clicked.

**Location**: `apps/web/src/components/data-agent/LlmTraceDialog.tsx`

**Props**:
```typescript
interface LlmTraceDialogProps {
  trace: LlmTrace;
  open: boolean;
  onClose: () => void;
}
```

**Sections**:
1. **Metadata**: Phase, purpose, provider, model, temperature (if applicable), structured output flag
2. **Timing**: Start time, end time, duration (milliseconds)
3. **Token Usage**: Prompt tokens, completion tokens, total tokens with formatted numbers
4. **Prompt Messages**: Syntax-highlighted JSON display of LangChain message array (system, human, ai, tool messages)
5. **Response Content**: Syntax-highlighted response (JSON for structured output, plain text otherwise)
6. **Tool Calls**: Displays tool call array if present (Navigator mini-ReAct iterations)
7. **Error Display**: Shows error message with red background if LLM call failed

**Syntax Highlighting**: Uses `react-syntax-highlighter` with `tomorrow` theme for code/JSON display.

---

### ClarificationCard (NEW)

Inline card component rendered in the chat when a `clarification_needed` message is received.

**Location**: `apps/web/src/components/data-agent/ClarificationCard.tsx`

**Features**:
- Displays each clarifying question with its default assumption below in a styled list
- "Answer" button: Opens a response area pre-populated with the original question; user types answers then sends
- "Proceed with assumptions" button: Immediately sends a combined message with the original question and all default assumptions appended
- Visually distinct from regular assistant messages (info-style card, question mark icon)
- Disabled while a response is being generated

**Props**:
```typescript
interface ClarificationCardProps {
  questions: Array<{ question: string; assumption: string }>;
  originalQuestion: string;
  onAnswer: (combinedMessage: string) => void;
  onProceed: (combinedMessage: string) => void;
  disabled?: boolean;
}
```

---

### PreferencesDialog (NEW)

Dialog for managing user preferences, accessible via a Tune icon button in the chat header.

**Location**: `apps/web/src/components/data-agent/PreferencesDialog.tsx`

**Features**:
- Two tabs: "Global" and "Ontology" (ontology tab visible only when a chat with an ontology is active)
- Auto-capture mode toggle group (`off` / `auto` / `ask`) at the top of the dialog
- List of existing preferences with key, value, source badge, and Delete action
- Inline add form with key and value fields
- Inline edit by clicking a preference value
- Calls `POST /api/data-agent/preferences` for add/upsert, `PATCH` for edit, `DELETE` for removal

**Props**:
```typescript
interface PreferencesDialogProps {
  open: boolean;
  onClose: () => void;
  ontologyId: string | null;
}
```

---

### PreferenceSuggestionBanner (NEW)

Banner shown below a completed assistant message when `preference_suggested` is received in `ask` mode.

**Location**: `apps/web/src/components/data-agent/PreferenceSuggestionBanner.tsx`

**Features**:
- Compact banner with each suggested preference key and value
- Per-suggestion Save (calls `POST /api/data-agent/preferences`) and Dismiss actions
- Disappears when all suggestions are saved or dismissed

**Props**:
```typescript
interface PreferenceSuggestionBannerProps {
  suggestions: Array<{ key: string; value: string; question: string }>;
  ontologyId: string;
  onSave: (key: string, value: string) => Promise<void>;
  onDismiss: (key: string) => void;
}
```

---

### ChatMessage (UPDATED)

Message bubble component with verification badge and data lineage.

**Location**: `apps/web/src/components/data-agent/ChatMessage.tsx`

**New Features**:
- Verification badge: checkmark (passed) or warning icon (failed with caveats)
- Data lineage footer: datasets, joins, grain, row count
- Expandable metadata inspector (toolCalls, plan, stepResults)

**Verification Badge**:
```tsx
{metadata?.verificationReport && (
  <Chip
    size="small"
    icon={metadata.verificationReport.passed ? <CheckCircleIcon /> : <WarningIcon />}
    label={metadata.verificationReport.passed ? 'Verified' : 'Unverified (see caveats)'}
    color={metadata.verificationReport.passed ? 'success' : 'warning'}
  />
)}
```

**Data Lineage**:
```tsx
{metadata?.dataLineage && (
  <Box sx={{ mt: 2, p: 2, bgcolor: 'grey.50', borderRadius: 1 }}>
    <Typography variant="caption" color="text.secondary">
      Data: {metadata.dataLineage.datasets.join(', ')} |
      Grain: {metadata.dataLineage.grain} |
      Rows: {metadata.dataLineage.rowCount?.toLocaleString()} |
      {metadata.dataLineage.joins.length} joins
    </Typography>
  </Box>
)}
```

---

### ToolCallAccordion (UPDATED)

Collapsible tool execution display grouped by phase and step.

**Location**: `apps/web/src/components/data-agent/ToolCallAccordion.tsx`

**New Features**:
- Group tool calls by `phase`
- Within Executor phase, group by `stepId`
- Show phase name and step description
- Syntax highlighting for SQL and Python code

**Structure**:
```
📋 Navigator
  └─ list_datasets → [...]
  └─ get_relationships → [...]
  └─ get_dataset_details → [...]

🔧 Executor
  └─ Step 1: Get monthly revenue per store
      └─ query_database → 100 rows
  └─ Step 2: Compare Houston vs peers
      └─ query_database → 50 rows
  └─ Step 3: Decompose variance
      └─ query_database → 200 rows
      └─ run_python → [chart]

✅ Verifier
  └─ run_python → Verification checks passed
```

---

### ChatView (UPDATED)

Main chat display with PhaseIndicator integration.

**Location**: `apps/web/src/components/data-agent/ChatView.tsx`

**Changes**:
- Render `<PhaseIndicator />` above message list during generation
- Show elapsed time during generation
- Auto-scroll to bottom on new phase/step events

---

### WelcomeScreen

Empty state when no chat is selected.

**Location**: `apps/web/src/components/data-agent/WelcomeScreen.tsx`

**Features**:
- Suggestion cards: "Analyze sales trends", "Compare regional performance", "Find top customers"
- Click card → populate ChatInput with question

---

### ChatInput

Auto-resize textarea with Enter to send and model provider selection.

**Location**: `apps/web/src/components/data-agent/ChatInput.tsx`

**Features**:
- Enter to send (Shift+Enter for new line)
- Auto-resize up to 5 rows
- Disabled during message generation
- Integrated ModelSelector for changing provider mid-conversation

---

### NewChatDialog

Ontology selection dialog for creating new chats.

**Location**: `apps/web/src/components/data-agent/NewChatDialog.tsx`

**Features**:
- List available ontologies (requires `ontologies:read` permission)
- Filter by semantic model or connection
- Automatically generate chat name based on first message
- Pre-select user's default provider preference

---

### ModelSelector

Compact MUI Select component for choosing LLM provider.

**Location**: `apps/web/src/components/data-agent/ModelSelector.tsx`

**Features**:
- Shows enabled LLM providers (OpenAI, Anthropic, Azure OpenAI)
- Pre-selects user's default provider preference from User Settings
- Displays provider-specific model name (from admin config)
- Updates chat's `llm_provider` when changed

**Props**:
```typescript
interface ModelSelectorProps {
  value: string | null;  // Current provider (openai | anthropic | azure | null)
  onChange: (provider: string | null) => void;
  disabled?: boolean;
}
```

**Usage in ChatInput**:
```tsx
<ModelSelector
  value={chat.llmProvider}
  onChange={handleProviderChange}
  disabled={isStreaming}
/>
```

**Usage in NewChatDialog**:
```tsx
<ModelSelector
  value={selectedProvider}
  onChange={setSelectedProvider}
/>
```

---

### Frontend Hooks

#### useLlmProviders

Custom hook for fetching enabled LLM providers and resolving user's default provider.

**Location**: `apps/web/src/hooks/useLlmProviders.ts`

**Returns**:
```typescript
{
  providers: Array<{ id: string; name: string; model: string }>;  // Enabled providers with admin-configured models
  defaultProvider: string | null;  // User's preferred default from User Settings
  isLoading: boolean;
  error: Error | null;
}
```

**Usage**:
```tsx
const { providers, defaultProvider, isLoading } = useLlmProviders();
```

---

## Model Selection

The Data Agent supports per-chat LLM provider selection with admin-configured model settings including reasoning capabilities.

### Per-Chat Provider Selection

Users can select an LLM provider when creating a chat or change it mid-conversation:

- **OpenAI**: Standard GPT-4o or reasoning models (o1, o3) with configurable reasoning effort
- **Anthropic**: Claude models with adaptive thinking mode or custom thinking token budgets
- **Azure OpenAI**: Azure-hosted OpenAI models with same capabilities

Provider selection is stored in the `data_chats.llm_provider` column and persists for the entire conversation. Users can switch providers at any time to compare results or use specialized model capabilities.

### Admin Configuration

Admins configure per-provider settings in System Settings → "Data Agent" tab:

**Configuration Fields**:
- **Model Name**: Specific model to use (e.g., `gpt-4o`, `o1-preview`, `claude-3-5-sonnet-20241022`)
- **Temperature**: Sampling temperature (0-2, default: 0.7)
- **Reasoning Level**: Provider-specific reasoning configuration

**Reasoning Level by Provider**:

| Provider | Parameter | Values | Description |
|----------|-----------|--------|-------------|
| OpenAI / Azure | `reasoning_effort` | `low`, `medium`, `high` | For o1/o3 reasoning models. Controls depth of internal reasoning. Not applicable to standard GPT models. |
| Anthropic | `thinking` | `adaptive` or `1024-128000` | Adaptive mode (default) or custom thinking token budget. Enables extended thinking for complex queries. |

**Example Configuration**:
```json
{
  "dataAgent": {
    "openai": {
      "model": "o1-preview",
      "temperature": 0.7,
      "reasoningLevel": "high"
    },
    "anthropic": {
      "model": "claude-3-5-sonnet-20241022",
      "temperature": 0.7,
      "reasoningLevel": "adaptive"
    },
    "azure": {
      "model": "gpt-4o",
      "temperature": 0.7,
      "reasoningLevel": "medium"
    }
  }
}
```

### Resolution Flow

When a message is sent, the agent resolves which LLM to use:

1. **Read Chat Provider**: Check `data_chats.llm_provider` for the chat's selected provider
2. **Fall Back to System Default**: If not set, use `LLM_DEFAULT_PROVIDER` environment variable
3. **Fetch Admin Config**: Load provider-specific settings from system settings `dataAgent[provider]`
4. **Instantiate Model**: Pass provider name + config to `LlmService.getChatModel(provider, config)`

**Example Flow**:
```typescript
// 1. Read chat's selected provider
const chat = await prisma.dataChat.findUnique({ where: { id: chatId } });
const provider = chat.llm_provider || process.env.LLM_DEFAULT_PROVIDER;

// 2. Fetch admin config
const systemSettings = await settingsService.getSystemSettings();
const config = systemSettings.dataAgent[provider];

// 3. Get configured model
const llm = llmService.getChatModel(provider, config);
```

### Default Provider (User Preference)

Users can set a preferred default provider in User Settings, which:
- Pre-selects the provider in the "New Chat" dialog
- Pre-selects the provider in the ChatInput model selector
- Does NOT affect existing chats (stored in `data_chats.llm_provider`)
- Falls back to system default if user preference is not set

---

## Configuration

### Required Environment Variables

**LLM Providers** (one required):
```bash
# OpenAI
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o  # default: gpt-4o (can be overridden by admin config)

# Anthropic
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-3-5-sonnet-20241022  # default (can be overridden by admin config)

# Azure OpenAI
AZURE_OPENAI_API_KEY=...
AZURE_OPENAI_ENDPOINT=https://....openai.azure.com
AZURE_OPENAI_DEPLOYMENT=gpt-4o
AZURE_OPENAI_API_VERSION=2024-02-15-preview
```

**Default Provider**:
```bash
LLM_DEFAULT_PROVIDER=openai  # openai | anthropic | azure
LLM_MAX_RETRIES=3            # Retry attempts for transient failures (default: 3, 0 to disable)
```

**Admin Model Configuration**:

Admins configure per-provider model settings in System Settings → "Data Agent" tab. This configuration overrides environment variable defaults.

Example system settings structure:
```json
{
  "dataAgent": {
    "openai": {
      "model": "o1-preview",
      "temperature": 0.7,
      "reasoningLevel": "high"
    },
    "anthropic": {
      "model": "claude-3-5-sonnet-20241022",
      "temperature": 0.7,
      "reasoningLevel": "adaptive"
    },
    "azure": {
      "model": "gpt-4o",
      "temperature": 0.7,
      "reasoningLevel": "medium"
    }
  }
}
```

**Embedding Provider** (OpenAI only):
```bash
OPENAI_API_KEY=sk-...  # Same key used for embeddings
```

**Neo4j**:
```bash
NEO4J_USER=neo4j
NEO4J_PASSWORD=password
```

**Python Sandbox**:
```bash
SANDBOX_URL=http://sandbox:5000  # Docker service name
```

### Optional Configuration

```bash
# Query execution limits
SQL_QUERY_TIMEOUT_MS=30000  # 30s
SQL_MAX_ROWS=1000

# Python sandbox limits
PYTHON_TIMEOUT_MS=30000  # 30s
PYTHON_MEMORY_LIMIT_MB=512

# Vector search
VECTOR_SEARCH_TOP_K=10  # Number of relevant datasets

# Conversation context
CONVERSATION_HISTORY_LIMIT=10  # Last N messages for context
```

---

## File Inventory

### New Backend Files

| File | Purpose |
|------|---------|
| `apps/api/src/data-agent/agent/types.ts` | TypeScript interfaces for all phase artifacts |
| `apps/api/src/data-agent/agent/state.ts` | LangGraph state definition with Annotation |
| `apps/api/src/data-agent/agent/graph.ts` | StateGraph builder with 6 nodes + conditional routing |
| `apps/api/src/data-agent/agent/nodes/planner.node.ts` | Planner phase: sub-task decomposition |
| `apps/api/src/data-agent/agent/nodes/grounding.node.ts` | Grounding phase: dataset validation and join tree per step (no LLM) |
| `apps/api/src/data-agent/agent/utils/join-check.ts` | SQL Builder join check (`relationshipsUsed`, `datasetsUsed`) |
| `apps/api/src/data-agent/agent/nodes/sql-builder.node.ts` | SQL Builder phase: per-step SQL generation |
| `apps/api/src/data-agent/agent/nodes/executor.node.ts` | Executor phase: progressive SQL + Python execution |
| `apps/api/src/data-agent/agent/nodes/verifier.node.ts` | Verifier phase: Python validation + revision routing |
| `apps/api/src/data-agent/agent/nodes/explainer.node.ts` | Explainer phase: narrative + lineage synthesis |
| `apps/api/src/data-agent/agent/nodes/index.ts` | Barrel export for nodes |
| `apps/api/src/data-agent/agent/prompts/planner.prompt.ts` | Planner system prompt |
| `apps/api/src/data-agent/agent/prompts/sql-builder.prompt.ts` | SQL Builder system prompt |
| `apps/api/src/data-agent/agent/prompts/executor.prompt.ts` | Executor repair prompt |
| `apps/api/src/data-agent/agent/prompts/verifier.prompt.ts` | Verifier system prompt |
| `apps/api/src/data-agent/agent/prompts/explainer.prompt.ts` | Explainer system prompt |
| `apps/api/src/data-agent/agent/prompts/index.ts` | Barrel export for prompts |
| `apps/api/src/data-agent/agent/tools/query-database.tool.ts` | Rebuilt: SQL execution |
| `apps/api/src/data-agent/agent/tools/get-dataset-details.tool.ts` | Rebuilt: YAML schema lookup |
| `apps/api/src/data-agent/agent/tools/get-sample-data.tool.ts` | Rebuilt: Sample rows |
| `apps/api/src/data-agent/agent/tools/run-python.tool.ts` | Rebuilt: Python sandbox execution |
| `apps/api/src/data-agent/agent/tools/list-datasets.tool.ts` | Rebuilt: Dataset discovery |
| `apps/api/src/data-agent/agent/tools/get-relationships.tool.ts` | NEW: wraps `getAllRelationships()` |
| `apps/api/src/data-agent/agent/tools/index.ts` | Rebuilt: barrel export for 6 tools |
| `apps/api/src/data-agent/agent/utils/token-tracker.ts` | Token usage extraction from LangChain responses |
| `apps/api/src/data-agent/agent/utils/data-agent-tracer.ts` | DataAgentTracer class for LLM interaction tracing |
| `apps/api/src/data-agent/preferences/preferences.controller.ts` | REST controller for user preferences CRUD |
| `apps/api/src/data-agent/preferences/preferences.service.ts` | Business logic for preference management and effective resolution |
| `apps/api/src/data-agent/preferences/preferences.dto.ts` | Zod-based DTOs for preferences API |
| `apps/api/src/data-agent/preferences/preferences.service.spec.ts` | Unit tests for preferences service |

### Modified Backend Files

| File | Change |
|------|--------|
| `apps/api/src/ontologies/neo-ontology.service.ts` | Add `getAllRelationships()` and `findJoinPaths()` methods |
| `apps/api/src/ontologies/neo-ontology.service.spec.ts` | Add tests for new methods |
| `apps/api/src/data-agent/agent/agent.service.ts` | Rewrite: replace `createReactAgent` with `buildDataAgentGraph()` |
| `apps/api/src/data-agent/agent/agent.service.spec.ts` | Rewrite tests for StateGraph-based agent |

### New Frontend Files

| File | Purpose |
|------|---------|
| `apps/web/src/components/data-agent/PhaseIndicator.tsx` | MUI Stepper showing phase progress |
| `apps/web/src/components/data-agent/AgentInsightsPanel.tsx` | Agent insights right-side panel |
| `apps/web/src/components/data-agent/insightsUtils.ts` | Utility functions for insights data extraction |
| `apps/web/src/components/data-agent/ModelSelector.tsx` | LLM provider selection component |
| `apps/web/src/components/data-agent/LlmTracesSection.tsx` | LLM traces section in insights panel |
| `apps/web/src/components/data-agent/LlmTraceDialog.tsx` | Full trace detail dialog |
| `apps/web/src/components/admin/DataAgentSettings.tsx` | Admin UI for per-provider model configuration |
| `apps/web/src/components/settings/DefaultProviderSettings.tsx` | User UI for default provider preference |
| `apps/web/src/hooks/useElapsedTimer.ts` | Live elapsed timer hook |
| `apps/web/src/hooks/useLlmProviders.ts` | Hook for fetching enabled providers and user default |
| `apps/web/src/components/data-agent/ClarificationCard.tsx` | Inline card for asking clarifying questions |
| `apps/web/src/components/data-agent/PreferencesDialog.tsx` | Dialog for managing user preferences (global + ontology scoped) |
| `apps/web/src/components/data-agent/PreferenceSuggestionBanner.tsx` | Banner for saving suggested preferences in ask mode |
| `apps/web/src/hooks/useDataAgentPreferences.ts` | Hook for preferences CRUD and effective resolution |

### Modified Frontend Files

| File | Change |
|------|--------|
| `apps/web/src/types/index.ts` | Extend `DataAgentStreamEvent` with phase/step events; extend metadata types |
| `apps/web/src/hooks/useDataChat.ts` | Handle new SSE event types in parser |
| `apps/web/src/pages/DataAgentPage.tsx` | Integrate AgentInsightsPanel with responsive layout |
| `apps/web/src/components/data-agent/ChatView.tsx` | Integrate PhaseIndicator above message list, add insights panel toggle button (Analytics icon) |
| `apps/web/src/components/data-agent/ChatInput.tsx` | Integrate ModelSelector for provider selection |
| `apps/web/src/components/data-agent/NewChatDialog.tsx` | Integrate ModelSelector with user default pre-selection |
| `apps/web/src/components/data-agent/ToolCallAccordion.tsx` | Group tool calls by phase + stepId |
| `apps/web/src/components/data-agent/ChatMessage.tsx` | Show verification badge, data lineage footer, and inline ClarificationCard for clarification_needed messages |
| `apps/api/src/llm/llm.service.ts` | Updated with `LlmModelConfig` for per-provider config with reasoning levels |
| `apps/web/src/hooks/useDataChat.ts` | Handle clarification_requested, preference_suggested, preference_auto_saved SSE events |
| `apps/web/src/components/data-agent/ChatView.tsx` | Add Tune icon button for PreferencesDialog; show PreferenceSuggestionBanner after preference_suggested event |
| `apps/web/src/types/index.ts` | Extend DataAgentStreamEvent with clarification and preference event types; add clarification_needed status |

### Deleted Files

All existing agent implementation files deleted and rebuilt from scratch:

| File | Action |
|------|--------|
| `apps/api/src/data-agent/agent/agent.service.ts` | DELETE (replaced by new StateGraph version) |
| `apps/api/src/data-agent/agent/agent.service.spec.ts` | DELETE (replaced by new tests) |
| `apps/api/src/data-agent/agent/prompts.ts` | DELETE (replaced by per-phase prompts/) |
| `apps/api/src/data-agent/agent/prompts.spec.ts` | DELETE (replaced by per-phase prompt tests) |
| All existing tool files | DELETE (rebuilt fresh) |

---

## Testing

### Backend Tests

#### Unit Tests

Each phase node tested in isolation:

```typescript
// planner.node.spec.ts
describe('PlannerNode', () => {
  it('should decompose complex question into sub-tasks', async () => {
    const state = { userQuestion: 'Why is Houston underperforming?', ... };
    const result = await plannerNode(state);
    expect(result.plan.steps.length).toBeGreaterThan(1);
    expect(result.plan.complexity).toBe('analytical');
  });
});

// navigator.node.spec.ts
describe('NavigatorNode', () => {
  it('should find join paths between datasets', async () => {
    const state = { plan: {...}, ontologyId: '...' };
    const result = await navigatorNode(state);
    expect(result.joinPlan.joinPaths.length).toBeGreaterThan(0);
  });
});
```

#### Token Tracker Tests

14 tests for `token-tracker.ts` covering:
- `extractTokenUsage()`: Extracts token counts from LangChain AIMessage (OpenAI and Anthropic formats)
- `mergeTokenUsage()`: Sums two token usage objects
- Handles missing/undefined usage metadata gracefully

```typescript
// token-tracker.spec.ts
describe('TokenTracker', () => {
  it('should extract OpenAI token usage', () => {
    const message = { response_metadata: { usage: { prompt_tokens: 100, completion_tokens: 50 } } };
    const tokens = extractTokenUsage(message);
    expect(tokens).toEqual({ prompt: 100, completion: 50, total: 150 });
  });

  it('should extract Anthropic token usage', () => {
    const message = { usage_metadata: { input_tokens: 100, output_tokens: 50 } };
    const tokens = extractTokenUsage(message);
    expect(tokens).toEqual({ prompt: 100, completion: 50, total: 150 });
  });

  it('should merge token usage objects', () => {
    const a = { prompt: 100, completion: 50, total: 150 };
    const b = { prompt: 200, completion: 75, total: 275 };
    const merged = mergeTokenUsage(a, b);
    expect(merged).toEqual({ prompt: 300, completion: 125, total: 425 });
  });
});
```

#### Integration Tests

Full graph execution with mocked LLM + services:

```typescript
// agent.service.spec.ts
describe('DataAgentAgentService (StateGraph)', () => {
  it('should execute full pipeline for analytical question', async () => {
    const result = await agentService.executeAgent({
      userQuestion: 'What are the top products?',
      chatId: '...',
      messageId: '...',
      ontologyId: '...',
    });

    expect(result.plan).toBeDefined();
    expect(result.joinPlan).toBeDefined();
    expect(result.querySpecs).toBeDefined();
    expect(result.stepResults).toBeDefined();
    expect(result.verificationReport?.passed).toBe(true);
    expect(result.explainerOutput).toBeDefined();
  });
});
```

#### Neo4j Tests

Test new relationship navigation methods:

```typescript
// neo-ontology.service.spec.ts
describe('NeoOntologyService', () => {
  it('should return all RELATES_TO edges', async () => {
    const edges = await service.getAllRelationships(ontologyId);
    expect(edges.length).toBeGreaterThan(0);
    expect(edges[0]).toHaveProperty('fromDataset');
    expect(edges[0]).toHaveProperty('toDataset');
  });

  it('should find shortest join path', async () => {
    const paths = await service.findJoinPaths(ontologyId, 'orders', 'customers');
    expect(paths.length).toBeGreaterThan(0);
    expect(paths[0].datasets).toContain('orders');
    expect(paths[0].datasets).toContain('customers');
  });
});
```

### Frontend Tests

#### Component Tests

Test PhaseIndicator rendering:

```typescript
// PhaseIndicator.spec.tsx
describe('PhaseIndicator', () => {
  it('should show active phase', () => {
    render(<PhaseIndicator currentPhase="navigator" completedPhases={['planner']} />);
    expect(screen.getByText('Navigator')).toBeInTheDocument();
  });

  it('should mark completed phases', () => {
    render(<PhaseIndicator currentPhase="executor" completedPhases={['planner', 'navigator']} />);
    const plannerStep = screen.getByText('Planner').closest('.MuiStepLabel-root');
    expect(plannerStep).toHaveClass('Mui-completed');
  });
});
```

Test AgentInsightsPanel (9 tests):

```typescript
// AgentInsightsPanel.spec.tsx
describe('AgentInsightsPanel', () => {
  it('should display live duration timer during streaming', () => {
    const events = [{ type: 'message_start', startedAt: Date.now() - 5000 }];
    render(<AgentInsightsPanel streamEvents={events} isStreaming={true} />);
    expect(screen.getByText(/0:0[5-6]/)).toBeInTheDocument(); // 5-6 seconds
  });

  it('should display token counts from stream events', () => {
    const events = [
      { type: 'token_update', phase: 'planner', tokensUsed: { prompt: 100, completion: 50, total: 150 } },
      { type: 'token_update', phase: 'executor', tokensUsed: { prompt: 200, completion: 75, total: 275 } },
    ];
    render(<AgentInsightsPanel streamEvents={events} isStreaming={true} />);
    expect(screen.getByText('300')).toBeInTheDocument(); // prompt tokens
    expect(screen.getByText('125')).toBeInTheDocument(); // completion tokens
  });

  it('should fall back to metadata in history mode', () => {
    const messages = [{
      role: 'assistant',
      metadata: {
        startedAt: Date.now() - 30000,
        durationMs: 28500,
        tokensUsed: { prompt: 500, completion: 200, total: 700 },
      },
    }];
    render(<AgentInsightsPanel messages={messages} isStreaming={false} />);
    expect(screen.getByText('0:28')).toBeInTheDocument(); // duration
    expect(screen.getByText('500')).toBeInTheDocument(); // prompt tokens
  });
});
```

Test insightsUtils:

```typescript
// insightsUtils.spec.ts
describe('insightsUtils', () => {
  it('should extract live tokens from stream events', () => {
    const events = [
      { type: 'token_update', tokensUsed: { prompt: 100, completion: 50, total: 150 } },
      { type: 'token_update', tokensUsed: { prompt: 200, completion: 75, total: 275 } },
    ];
    const tokens = extractLiveTokens(events);
    expect(tokens).toEqual({ prompt: 300, completion: 125, total: 425 });
  });

  it('should extract plan from stream events', () => {
    const events = [
      { type: 'phase_artifact', phase: 'planner', artifact: { steps: [...] } },
    ];
    const plan = extractPlan(events, []);
    expect(plan?.steps).toBeDefined();
  });
});
```

Test ChatMessage with verification badge:

```typescript
// ChatMessage.spec.tsx
describe('ChatMessage', () => {
  it('should show verification badge when passed', () => {
    const metadata = {
      verificationReport: { passed: true, checks: [...] },
    };
    render(<ChatMessage role="assistant" content="..." metadata={metadata} />);
    expect(screen.getByText('Verified')).toBeInTheDocument();
  });

  it('should show data lineage', () => {
    const metadata = {
      dataLineage: {
        datasets: ['orders', 'products'],
        grain: 'order-line',
        rowCount: 1000,
      },
    };
    render(<ChatMessage role="assistant" content="..." metadata={metadata} />);
    expect(screen.getByText(/orders, products/)).toBeInTheDocument();
    expect(screen.getByText(/1,000/)).toBeInTheDocument();
  });
});
```

#### Hook Tests

Test SSE event handling:

```typescript
// useDataChat.spec.ts
describe('useDataChat', () => {
  it('should update phase progress on phase_start event', () => {
    const { result } = renderHook(() => useDataChat());
    act(() => {
      result.current.handleEvent({ type: 'phase_start', phase: 'navigator' });
    });
    expect(result.current.phaseProgress.current).toBe('navigator');
  });
});
```

Test useElapsedTimer hook:

```typescript
// useElapsedTimer.spec.ts
describe('useElapsedTimer', () => {
  it('should update timer every second when active', () => {
    const startedAt = Date.now() - 5000;
    const { result } = renderHook(() => useElapsedTimer(startedAt, true));
    expect(result.current).toMatch(/0:0[5-6]/);
  });

  it('should stop updating when inactive', () => {
    const startedAt = Date.now() - 5000;
    const { result } = renderHook(() => useElapsedTimer(startedAt, false));
    expect(result.current).toBe('0:05');
  });
});
```

### Manual E2E Testing

1. Create ontology with PostgreSQL + Neo4j
2. Start new chat, ask complex question: "Why is Houston underperforming?"
3. Verify:
   - PhaseIndicator shows all 6 phases
   - ToolCallAccordion groups tools by phase + step
   - Verification badge shows checkmark
   - Data lineage appears in message footer
   - Follow-up question uses metadata context

---

## Packages

### Backend Dependencies

```json
{
  "@langchain/langgraph": "^0.2.31",
  "@langchain/core": "^0.3.28",
  "@langchain/openai": "^0.3.24",
  "@langchain/anthropic": "^0.3.24"
}
```

### Frontend Dependencies

No new dependencies (PhaseIndicator uses existing MUI components).

---

## Web Search

The Data Agent supports real-time web search via provider-specific server-side tools. When enabled, the LLM can autonomously decide to search the web during any phase of execution.

### Provider Support

| Provider | Tool | API |
|----------|------|-----|
| OpenAI | `tools.webSearch()` → `{ type: "web_search" }` | Responses API (auto-routed) |
| Anthropic | `tools.webSearch_20250305()` → `{ type: "web_search_20250305" }` | Server-side tool |
| Azure OpenAI | Same as OpenAI | Responses API |

Server-side tools are transparent to the agent's execution loop — results are embedded in `response.content`, not in `response.tool_calls`. No client-side tool execution is needed.

### Configuration

**Global toggle**: `features.webSearchEnabled` in system settings (admin-only). Acts as a master kill switch.

**Per-chat toggle**: `data_chats.web_search_enabled` column (nullable boolean). Users toggle via the globe icon on the chat input bar.

**Resolution logic**:
- Global OFF → web search always disabled (regardless of per-chat setting)
- Global ON + per-chat null → web search enabled (default when global is on)
- Global ON + per-chat true → web search enabled (explicit)
- Global ON + per-chat false → web search disabled (user opted out)

### Phase Integration

| Phase | Web Search Use | Guidance |
|-------|---------------|----------|
| Planner | Resolve ambiguous terms, acronyms, external standards | Keep decomposition focused on ontology data |
| Navigator | Domain terminology, industry context | MUST NOT replace ontology tools for schema discovery |
| SQL Builder | Domain-specific calculations/formulas only | WARNING: MUST NOT look up columns/tables via web |
| Executor | Avoid | Focus on executing provided queries |
| Verifier | Expected data ranges, industry benchmarks | Enhance reasonableness checks |
| Explainer | External context, definitions, benchmarks | Enrich explanations for user understanding |

### Cost Implications

Web search incurs additional per-search charges from the LLM provider:
- Anthropic: ~$10 per 1,000 searches + token costs for search content
- OpenAI: Per-search pricing (varies by model)

The `maxUses: 5` limit on Anthropic prevents runaway search costs per request.

### Key Files

- `apps/api/src/data-agent/agent/tools/web-search.tool.ts` — Provider-specific tool factory
- `apps/api/src/data-agent/agent/graph.ts` — `webSearchTool` in graph dependencies
- `apps/api/src/data-agent/agent-stream.controller.ts` — Toggle resolution logic
- `apps/web/src/components/data-agent/ChatInput.tsx` — Globe toggle on input bar
- `apps/web/src/components/admin/FeatureFlagsList.tsx` — Admin toggle

### UI

- **Chat input**: Globe icon (MUI `Language`) to the left of the text field. Primary color when ON, grey when OFF. Only visible when global flag is enabled.
- **System settings**: "Web Search" toggle in the Feature Flags / Built-in Features section.

---

## Appendix: Architecture Evolution

### Previous Architecture (ReAct Agent)

- Single flat `createReactAgent` with 5 tools
- No structured decomposition
- No join path validation
- No result verification
- Limited observability (tool calls only)

### New Architecture (Multi-Phase StateGraph)

- 6 specialized phase nodes with structured artifacts
- Sub-task decomposition with dependency management
- Graph-based join path discovery
- Mandatory Python verification with revision loops
- Rich observability (phase/step/tool events + metadata)
- Validate then execute (dry run → full, row cap at the warehouse, pooled connections)
- Data lineage tracking

### Migration Impact

- **No API changes**: Endpoints, permissions, and database schema unchanged
- **Backward compatible SSE events**: New events are additive
- **Enhanced metadata**: Existing metadata fields extended but not breaking
- **Improved accuracy**: Verification gate catches grain issues, bad joins, and incorrect aggregations
- **Better debugging**: Full execution trace available in metadata

---

**End of Specification**
