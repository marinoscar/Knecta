# Data Agent deep research: research record

This is the research record behind the deep research mode of the Data Agent (epic [#333](https://github.com/marinoscar/Knecta/issues/333)). It keeps the audit, the desk research, the comparison with other products and the decisions as they were when the epic was opened. It is a record, not a specification. How the agent behaves today is in [DATA_AGENT.md](../specs/DATA_AGENT.md). The target design in this document is a proposal. Nothing in it is built. It follows the shape of [data-agent-v2.md](data-agent-v2.md) and [ontology-landscape-2026-12.md](ontology-landscape-2026-12.md).

**What each date and commit refers to**

| Item | Reference |
|---|---|
| Study date | 2026-12-21 |
| Knecta code audited | commit `23c5e6a` on `main`. File paths below are for that commit. |
| Epic | #333, with children #334 (DA4.1) to #353 (DA4.20) |
| Databricks and Snowflake | public documentation and blogs, read 2026-12-21 |
| NVIDIA Auto Ontology | `github.com/NVIDIA/auto-ontology`, version 1.5.0 in `pyproject.toml`, cloned and read, not run |
| Apache Ossie | `github.com/apache/ossie`, spec `0.3.0.dev0`, cloned and read, not run |
| Benchmark figures | `docs/research/data-agent-v2.md`, "Benchmark results" (Data Agent v2 run) |

## 1. Summary and recommendation

- **Add a second mode, Deep research, next to today's mode, now called Standard.** The user picks the mode per question. The agent never escalates on its own.
- **Deep research works like a research project.** It scopes the question on the business ontology, locates the data through concept mappings, investigates one sub-question at a time, corroborates each finding and reports the answer with evidence per finding.
- **Split the navigation rule by layer.** The agent may navigate the business layer (meaning) in Deep research mode only. Code keeps structure: datasets, fields, joins and SQL. This is the rule change made in issue #334 (`AGENTS.md`, "Data Agent rules").
- **Give Standard mode an evidence receipt built in code.** Today the justification of an answer is prose a model wrote (findings T2 to T4). The receipt is derived from the SQL that ran. It is the cheapest change and helps both modes.
- **Add a compiler from a semantic query to SQL**, so that metric formulas and joins are applied by code. Keep model-written SQL as a fallback.
- **Keep DuckDB** for data lake sources and for combining complete results, under three rules (section 8). Do not make it the centre of the analytical tier.
- **Standard mode does not change.** It stays at 2 model calls and 6.9 s at the median. Research is estimated at 10 to 30 model calls and 1 to 4 minutes. That figure is an estimate, not a measurement.
- **Nothing here is built, and no benchmark was run for this study.** The last accepted Data Agent run is still Data Agent v2.

## 2. The goal and the owner's decisions

The goal, in the owner's words: the user asks a question, and the agent works like a research project to make sure it provides the answer and the evidence. It uses the ontology to traverse the business topics and then the semantics to find the data needed.

Decisions made on 2026-12-21:

| Decision | Detail |
|---|---|
| Two modes | "Standard" (default) and "Deep research", chosen by the user in the UI, per question. |
| No automatic escalation | A router that misroutes would make the whole product feel slow, so the user chooses. |
| Navigation rule | The agent may navigate the business layer (meaning). Code keeps structure (datasets, joins, SQL). |
| DuckDB | Its ability to aggregate several datasets is a core capability and stays. The owner asked for pushback where it is not the right choice. Section 8 gives it. |
| Toggle order | The toggle is built last. It switches nothing until the pipeline exists. |

## 3. Method and limits

**What was done.**

- A code audit of `apps/api/src/data-agent`, `apps/api/src/ontologies/grounding`, `apps/api/src/connections/drivers`, `apps/web/src/components/data-agent` and `docs/specs/DATA_AGENT.md`.
- NVIDIA/auto-ontology and apache/ossie were cloned and read. Nothing was run.
- Databricks and Snowflake: public documentation and blogs only. No product was used hands-on.

**Limits.**

- Items marked "(snippet)" were seen only as a search summary, not on the page itself.
- No benchmark was run for this study. The last accepted Data Agent run is Data Agent v2: 86.8% (66/76), 2 LLM calls and 6.9 s at the median, time to first text 5.5 s. The epic #166 guards and the business ontology switch have no run (issue #174 is open).
- The research latency figure (1 to 4 minutes, 10 to 30 model calls) is an estimate. It is derived from Knecta's own older runs (54.4 s for 7 calls in the v2 baseline, 38.8 s for 4 calls with the fast path off). It is not measured.
- Vendor claims were not verified.

## 4. How the Data Agent works today

### 4.1 Pipeline

A simple question takes this path.

```mermaid
flowchart TD
    Q[Question] --> G["GroundingService.buildContextPack<br/>no LLM: retrieval, joins, values, verified examples"]
    G --> R["Router<br/>1 LLM call: route, and the SQL for a simple question"]
    R --> V["Validate<br/>no LLM: datasets, joins, columns, fan-out class, dry run; one repair"]
    V --> E["Executor<br/>read-only check, dry run, run with row cap"]
    E --> C["Verifier<br/>code checks"]
    C --> X["Explainer<br/>1 LLM call, streamed: narrative, caveats, lineage"]
```

An analytical question goes Router, Planner, grounding per step, SQL Builder, Executor, Verifier, Explainer. The plan and every query are written before any result is seen. Code: `apps/api/src/data-agent/agent/` (`graph.ts`, `agent.service.ts`, `nodes/*.node.ts`, `utils/`, `verification/`) and `apps/api/src/ontologies/grounding/`.

The business ontology (epic #202) holds concepts, relationships with verbalizations, rules and mappings to `dataset.field`, in the Apache Ossie 0.3.0.dev0 shape. Its use at answer time is behind `dataAgent.businessOntology.enabled`, default off (`apps/api/src/common/schemas/settings.schema.ts`, `businessOntologySettingsSchema`).

### 4.2 Measured results

| Measure | Value | Source |
|---|---|---|
| Accuracy, Data Agent v2 run | 86.8% (66/76) | `docs/research/data-agent-v2.md` |
| LLM calls at the median | 2 | same |
| Latency at the median | 6.9 s | same |
| Time to first text | 5.5 s | same |
| Epic #166 guards, business ontology switch | not run (#174 open) | `AGENTS.md`, `docs/specs/DATA_AGENT.md` |

## 5. Findings

### 5.1 Hard questions

| ID | Finding | Evidence |
|---|---|---|
| H1 | A later step receives earlier results as text (the first 100 rows), and a model-written Python script combines them. | `apps/api/src/data-agent/agent/nodes/executor.node.ts` (`priorContext`), `docs/specs/DATA_AGENT.md` section 15 |
| H2 | The benchmark has no hard analytical category. All 83 questions can be answered by one SQL statement. | `apps/api/src/benchmarks/packs/knecta-fixture/questions.yaml` (12 categories) |
| H3 | The plan and every query are written before any result is seen. No loop lets a result inform the next query. | `graph.ts`, `docs/specs/DATA_AGENT.md` section 15 ("no deep-research tier") |
| H4 | No SQL parser. The join check verifies the relationships the model declares, not the joins in the SQL. The empty-result probe, the requirements check and the DuckDB table extractor use tokenizers or a regular expression. | `utils/join-check.ts`, `apps/api/src/connections/drivers/datalake-base.driver.ts` (`extractTableNamesFromSql`) |
| H5 | The double-counting check depends on a reconcile query the model wrote. | `docs/specs/DATA_AGENT.md` section 15 |
| H6 | The business ontology is not used to understand a question. No model call may navigate it, and concepts in grounding are off by default. | `AGENTS.md` (rule changed by #334), `settings.schema.ts` (`businessOntologySettingsSchema`) |

### 5.2 Traceability and justification

| ID | Finding | Evidence |
|---|---|---|
| T1 | The web chat never renders `metadata.caveats`. A caveat reaches the user only if the model repeats it in prose. MCP clients receive the list. | No use of `caveats` under `apps/web/src` outside `types/` and `components/benchmarks/` |
| T2 | `dataLineage` is built from the plan, not from the SQL that ran. Filters and the time window are what the model said it would do. `rowCount` is a sum across steps. No column-level lineage. | `nodes/explainer.node.ts` (the "Build data lineage" block) |
| T3 | The Explainer prompt holds no metric definition, business concept or rule. A definition in an answer is the model's paraphrase. | `prompts/explainer.prompt.ts` |
| T4 | No record of which definition an answer used, beyond the "follows a verified query" label. The label does not say who verified the query or when. | `utils/verified-query-label.ts` |
| T5 | No user feedback on an answer and no review queue. | No feedback code in `apps/api/src/data-agent` or `apps/web/src/components/data-agent` |
| T6 | No audit event when a question is asked or answered in the web chat. MCP calls are audited. | No audit service use in `apps/api/src/data-agent/` |
| T7 | With web search on, the Explainer may add external context to a data answer without marking which sentences came from the web. | `prompts/explainer.prompt.ts` (web search section) |
| T8 | The two checks that protect the answer's content (`requirementsCheck`, `answerNumbers`) are off by default and unmeasured. | `docs/specs/DATA_AGENT.md` sections 1 and 14 |
| T9 | The Insights panel's SQL Queries section is filled from the LLM traces, not from the statements that ran. SQL produced by code (compiled, corroboration, combine) would not appear, and users copy these queries to run on their own database. | `apps/web/src/components/data-agent/traceInsightsParser.ts` (`extractSqlQueriesFromTraces`), `AgentInsightsPanel.tsx` |

### 5.3 DuckDB

| ID | Finding | Evidence |
|---|---|---|
| D1 | DuckDB runs in the API process with no memory or thread limit. | `apps/api/src/connections/drivers/duckdb.util.ts` |
| D2 | Storage credentials are interpolated into `SET` and `CREATE SECRET` statements unescaped. A quote in a value breaks the session set-up. | `duckdb.util.ts` (`configureCredentials`) |
| D3 | An ontology belongs to one connection, so DuckDB joins datasets of one bucket or container only. | `apps/api/prisma/schema.prisma` (`SemanticModel.connectionId`) |

### 5.4 Strengths to keep

- Deterministic grounding: datasets and joins come from code, not from a model.
- Declared joins only: a join in generated SQL must be a relationship the resolver returned.
- Read-only by construction: validator, driver engine layer and a read-only warehouse role.
- Refusal instead of fabrication: the agent says "cannot answer" and gives the reason.
- Deterministic grading. Both vendors below use LLM judges, so Knecta's grader is stricter.
- Charts built in code from the result rows.
- Per-phase models and LLM traces.

## 6. What others do

### 6.1 Databricks Genie

Sources: `docs.databricks.com`, pages updated December 2026.

- **Compound system.** A context selector filters example SQL, metadata and chat history per question. SQL is always read-only and retried. https://docs.databricks.com/aws/en/genie-agents/concepts
- **Knowledge store.** Descriptions, synonyms, join relationships with cardinality, and SQL expressions typed as measures, filters or fields, "applied exactly as written". Limits: 100 instructions and 200 snippets. Entity matching stores distinct values (up to 120 string columns, 1,024 values each) so "Florida" maps to "FL". Tables with row filters or masked columns are excluded. Unity Catalog primary and foreign keys become joins automatically. Thumbs-up and downloads trigger suggested expressions and joins for author review. https://docs.databricks.com/aws/en/genie-agents/tune-quality
- **Trusted label.** Shown only when the exact text of a parameterized example query or a Unity Catalog SQL function produced the answer. Otherwise an example only guides generation. Same page.
- **Inspect (Public Preview).** Reviews its first SQL, runs smaller verification queries on filters, date ranges and joins, regenerates on issues and compares both versions. Concepts page.
- **Agent mode (Beta).** Builds and refines a research plan with hypotheses, runs several queries, iterates on results and returns a report with citations, visualizations and supporting tables. Has "Answer now" and a fast tier. https://docs.databricks.com/aws/en/genie-agents/agent-mode
- **Benchmarks.** Up to 500 questions per agent. An LLM judge grades the response against a reference SQL answer. A human can override. https://docs.databricks.com/aws/en/genie/benchmarks
- **Monitoring.** Users rate a response or request review. A Monitoring tab lists questions and answers (snippet). https://docs.databricks.com/aws/en/genie-agents/monitor
- **Governance.** Unity Catalog evaluates access as the end user. Row filters and column masks apply per user.

### 6.2 Snowflake Cortex Analyst and Cortex Agents

Sources: `docs.snowflake.com`.

- **Analyst response.** One of: `text` (the interpretation of the question); `sql` with `confidence.verified_query_used` (name, question, sql, verified_at, verified_by); or `suggestions` (alternative answerable questions, only when the question is ambiguous, never with SQL). Also non-blocking `warnings`, `response_metadata` with resolved literals and a feedback endpoint. https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst/rest-api
- **Verified Query Repository.** Question and SQL pairs used for similar questions, with `verified_by` and `verified_at`. https://docs.snowflake.com/en/user-guide/views-semantic/verified-query-repository
- **Multi-turn is stateless.** Follow-ups are rewritten from history. Prior results cannot be reused. https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst
- **Cortex Agents.** A plan, tool-use, reflect loop. Reflection can ask a clarifying question. Tools include Analyst, Search, a Python sandbox, data-to-chart, MCP and sub-agents. https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents
- **Agent event stream.** Thinking deltas, `tool_use`, `tool_result` and an analyst delta with `sql`, `sql_explanation`, `query_id` and `verified_query_used`. A truncated result is flagged (`result_set_truncated`) and clients are told to fetch full rows by `query_id`, not from model text. https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents-run
- **Agent evaluations.** Answer correctness by LLM judge, tool selection accuracy deterministic, logical consistency by LLM judge. https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents-evaluations
- **Semantic View Autopilot.** Generates semantic views from query history and BI assets (snippet). https://docs.snowflake.com/en/user-guide/views-semantic/autopilot

**Not found at either vendor:** a calibrated numeric confidence, and explicit lineage from an answer to metric definitions beyond the SQL and verified-query metadata. Absence in the documentation read is not proof that the feature does not exist.

### 6.3 NVIDIA Auto Ontology

Source: https://github.com/NVIDIA/auto-ontology (Apache-2.0, version 1.5.0). Paths are relative to the repository.

- **Single ReAct loop.** The prompt says "You start with no schema. Find what you need with the tools" (`auto_ontology/retrieval/text_to_sql/react/prompts.py`). Limits: 24 tool calls and 10 SQL runs. `retrieve` (`catalog.py`) has no LLM inside. `run_sql` rejects tables no `retrieve` result showed.
- **`submit`** takes `sql`, `response` and `assumptions`.
- **Submit-time checks.** Each sends the query back once: fan-out backed by profiled distinct ratios (`fanout.py`), empty result (`empty_result.py`), requirements (`requirements.py`), evidence conflict for denominators and populations (`evidence_conflict.py`), replayable (`replayable.py`), precision (`precision.py`).
- **Provenance** (`provenance.py`): `custom_analyses_used`, each with a stage `retrieved`, `reference` or `executed`, plus a SHA-256 fingerprint of the definition.
- **Answer synthesis** (`answer_synthesis.py`, `answer_numbers.py`, off by default): prose written after execution from the rows only, and a deterministic number check.
- **Reviewed SQL** is hashed and bound to catalog columns. A query that copies a certified definition whose columns drifted is refused (`dal/sql_attribute_reviews.py`).
- Knecta already ported the empty-result probe, the requirements check, answer numbers, name suggestions and the information route in epic #166.
- **Design difference.** Auto Ontology lets the model navigate the physical catalog. Knecta does not. This epic allows navigation of the business layer only.

### 6.4 Apache Ossie

Source: https://github.com/apache/ossie. The only release is 0.1.1. The current spec is `0.3.0.dev0`, marked "Unreleased... Schema is mutable; do not depend on this version in production".

- **Layers** (`core-spec/spec_layers.md`): model definition; relational query interface (draft); wide table query interface (draft); ontology.
- **Wide table query** (`core-spec/wide_table_semantics.md`): a JSON query of `{dimensions, metrics, filter}`. The engine chooses the joins. Each metric is evaluated in its own branch from its home dataset, and the branches are joined. The guarantee: "No silently wrong answer. An engine returns the defined result or an error." Ordered error codes such as `E_NO_PATH`, `E_AMBIGUOUS_PATH`, `E_PARTIAL_DIMENSION_REACHABILITY` and `E_CROSS_DATASET_FILTER`.
- **Ontology** (`ontology/ontology.md`): concepts (`EntityType` or `ValueType`), `extends`, `derived_by`, `identify_by`, `requires`, and relationships with `roles`, `multiplicity` and a required `verbalizes` (example: "{Store} ships to {Store:destination} in {NrDays}"). Mapping documents have object and link mappings over `DATASET.field`.
- **Gaps.** `ai_context` exists at the ontology root only, not on concepts or relationships. `derived_by` and `requires` expressions are not parsed by the validator. No provenance, certification, ownership or confidence constructs (roadmap only).
- **Consequence for Knecta.** Keep review state, certification and provenance as Knecta annotations. Use verbalizations to render the path of an answer in business language. Follow the query layer's idea (per-metric branches, typed errors) without depending on its draft syntax.

## 7. Today against target

The target is a proposal. Nothing in it is built.

| Stage | Today | Target |
|---|---|---|
| Understanding the question | One model call reads the question and a pre-built pack and picks a route. The interpretation is implicit in the SQL. | A research brief: concepts, population, sub-questions. Shown to the user. Alternatives when ambiguous. |
| Using the ontology | Code retrieves datasets once. No model navigates. Business concepts are off by default. | The agent explores the business layer with bounded read-only tools. Code maps concepts to data. |
| Finding data and joins | Join path resolver, declared relationships only. | Unchanged. New input from concept mappings. |
| Writing the query | The model writes SQL. Code checks the declared joins, columns and a dry run. One repair. | The model writes a semantic query. Code compiles SQL. Model SQL is the fallback. |
| Investigating | One query for most questions. Harder ones are planned entirely up front. | One sub-question at a time. The result is read before the next. Caps and "Answer now". |
| Combining results | Earlier results as text (first 100 rows). Model-written Python. | One statement in the warehouse when possible. Otherwise DuckDB over complete results. Truncated inputs refuse. |
| Checking | Code checks after the run. Two content checks are off. | The same checks per finding, a total check and a second route. A status per finding. |
| The answer | Model-written narrative with numbers. Caveats not listed in the web chat. | A report. Numbers placed by code. Caveats listed. |
| Evidence | Lineage from the plan. SQL in a side panel. | Per finding: concepts, rules, path, mapped fields, SQL, row count, checks. |
| Speed and cost | 2 calls, 6.9 s median. | Standard unchanged. Research estimated at 10 to 30 calls and 1 to 4 minutes (estimate, not measured). |

Target Deep research pipeline:

```mermaid
flowchart TD
    Q[Question, mode = deep_research] --> S["1 Scope<br/>LLM + concept tools: ResearchBrief"]
    S --> L["2 Locate<br/>code: concept, mapping, datasets, fields, metrics, join paths"]
    L --> I["3 Investigate<br/>one sub-question as a Standard-mode sub-run: Finding"]
    I --> RF{"Reflect"}
    RF -->|next sub-question| I
    RF -->|stop, or a cap is reached| C["4 Corroborate<br/>code, bounded probes: status per finding"]
    C --> R["5 Report<br/>LLM writes text around value slots; code places numbers and builds evidence"]
```

## 8. Design decisions and what was rejected

| Decision | Alternative rejected | Why |
|---|---|---|
| Split the navigation rule by layer. The model may navigate the business layer in Deep research mode. Code keeps structure. | Drop the rule. Let the model navigate the physical graph as NVIDIA does. | The rule protects against invented joins and datasets. Meaning is where a model helps. Structure is where code is exact. |
| The user chooses the mode. | Automatic escalation from Standard. | A router that misroutes makes the whole product feel slow. |
| Keep model-written SQL as a fallback. | Drop it once the compiler exists. | Window functions and other shapes the semantic query cannot express. |
| Toggle built last. | Toggle first. | It would switch nothing until the pipeline exists. |
| Evidence built in code from the parsed SQL. | Evidence written by a model. | Today's lineage is the model's plan (T2). |
| Every statement sent to the warehouse or DuckDB for an answer is recorded in `metadata.executedQueries` with the exact text that ran, and stays visible and copyable in the Insights panel (#353). A DuckDB combine query gets a standalone statement runnable on the warehouse where possible. | Keep filling the panel from the LLM traces. | The owner called this critical on 2026-12-21: users copy these queries to run on their own database (T9). Code-produced SQL (compiled, corroboration, combine) never appears in a trace. |

**DuckDB.** The owner likes DuckDB and asked for pushback where it is not right. The role is narrower than "the centre of the analytical tier".

- **Keep it** for data lake sources and for combining complete results.
- **Rejected: making it the centre of the analytical tier.** A warehouse that can answer in one statement should answer there.
- **Rejected: a persistent per-conversation store of result rows.** It stores warehouse data inside Knecta and gives stale answers.
- **Rejected: federation over raw rows.** It means egress, memory in the API process and unconformed keys.

Three rules:

1. **Push down** when one connection can answer. DuckDB is not used then.
2. **Complete inputs or refuse.** A step whose input is truncated or over `research.intermediateRowCap` is refused, not computed on partial rows.
3. **Across sources, only aggregates** (a later epic). Joining across connections is out of scope here.

Findings D1 and D2 are fixed in DA4.12 before DuckDB carries more load.

## 9. Data contracts and settings

These are proposals for DA4.2 (`docs/specs/DATA_AGENT_RESEARCH.md`). The other children assume them.

```ts
type AgentMode = 'standard' | 'deep_research';

interface ResearchBrief {
  interpretation: string;                       // one sentence restating the question
  concepts: Array<{
    name: string; displayName: string;
    role: 'measure' | 'entity' | 'attribute' | 'filter';
    status: 'full' | 'partial' | 'none';        // from deriveStatus, never typed by a model
    definition: string | null;
    source: 'business_model' | 'semantic_model';
  }>;
  population: string | null;                    // what is counted, with the rules that define it
  timeScope: string | null;
  subQuestions: Array<{ id: string; text: string; purpose: string; dependsOn: string[] }>;
  noData: string[];                             // concepts defined with nothing mapped
  assumptions: string[];
  alternatives?: Array<{ label: string; interpretation: string }>;  // when the question is ambiguous
}

interface Evidence {                            // built in code, never by a model
  concepts: Array<{ name: string; definition: string | null; rulesApplied: string[] }>;
  path: string[];                               // business sentences from Ossie verbalizations
  mappings: Array<{ concept: string; dataset: string; fields: string[] }>;
  metrics: Array<{ name: string; expression: string; fingerprint: string; usage: 'verbatim' | 'adapted' }>;
  datasets: string[];
  columns: string[];                            // dataset.field, from the parsed SQL
  joins: Array<{ relationship: string; from: string; to: string; on: string }>;
  filters: Array<{ column: string; operator: string; value: string; resolvedFrom?: string }>;
  timeWindow: string | null;
  grain: string | null;
  queries: Array<{ sql: string; engine: 'warehouse' | 'duckdb'; rowCount: number; truncated: boolean; executedAt: string }>;
  verifiedQuery?: { id: string; question: string; verifiedBy: string | null; verifiedAt: string | null };
  checks: Array<{ name: string; outcome: 'ok' | 'finding' | 'failed' | 'inconclusive' | 'not_applicable' }>;
  caveats: string[];
  source: 'parsed_sql' | 'declared';            // 'declared' when the SQL could not be parsed
}

interface Finding {
  id: string; subQuestionId: string;
  statement: string;                            // text with value slots resolved by code
  status: 'confirmed' | 'inconclusive' | 'not_answerable';
  reason?: string;
  evidence: Evidence;
}
```

Settings (block `dataAgent`, defaults in `apps/api/src/common/schemas/settings.schema.ts`). None exists yet.

| Key | Default | Meaning |
|---|---|---|
| `research.enabled` | `false` | Deep research mode exists. Off hides the toggle and refuses `mode: deep_research` with 409 `RESEARCH_DISABLED`. |
| `research.maxSubQuestions` | 8 | Sub-questions per run |
| `research.maxQueries` | 20 | Warehouse and DuckDB queries per run, probes included |
| `research.maxLlmCalls` | 40 | Model calls per run |
| `research.maxConceptToolCalls` | 15 | Concept tool calls in the scope stage |
| `research.maxDurationSeconds` | 300 | Wall time. Reaching it ends with a partial report. |
| `research.maxParallel` | 3 | Independent sub-questions run at once |
| `research.budgetUsd` | 2 | Spend cap per run, priced with `llm/pricing.ts` |
| `research.intermediateRowCap` | 50000 | Rows of a result that feeds another step. Over it the step is refused. |
| `semanticQuery.enabled` | `false` | The compiler path (DA4.6) |

With `research.enabled` and `semanticQuery.enabled` off, the context pack and every prompt of Standard mode stay byte-identical, and a snapshot test proves it.

## 10. Risks

- **The business layer decides the ceiling.** Concepts are seeded as drafts from the semantic model and largely mirror the tables. Exploring them adds little until people curate concepts, relationships and rules. Epics #308 (semantic model quality) and #167 (business knowledge layer) raise it. A community test of Databricks Unity Ontology, recorded in [ontology-landscape-2026-12.md](ontology-landscape-2026-12.md), points the same way: an auto-derived ontology barely beat none, and curated rules did much better.
- **Latency and cost.** Unmeasured. The 1 to 4 minute and 10 to 30 call figures are estimates. DA4.19 measures them. The caps in section 9 bound the worst case.
- **Unmeasured accuracy.** Nothing since Data Agent v2 has a benchmark run (#174 is open). The same will hold here unless the owner provides for a run.
- **Ossie 0.3.0.dev0 is unreleased and mutable.** The compiler follows its draft query layer in spirit. It does not depend on the draft syntax.
- **A rule change.** Allowing a model to navigate the business layer is a deliberate exception. It is bounded by tool design (names, definitions and sentences only), scope in code, per-run caps, and an architecture test planned in DA4.8.

## 11. Plan

| Issue | Number | Title | Track |
|---|---|---|---|
| DA4.1 | #334 | Record the research and change the navigation rule | docs |
| DA4.2 | #335 | Write the deep research specification | docs |
| DA4.3 | #336 | Parse the SQL that ran: joins, columns and filters from the statement | A |
| DA4.4 | #337 | Build the evidence receipt in code and return it with every data answer | A |
| DA4.5 | #338 | Show caveats and the evidence receipt in the web chat | A |
| DA4.6 | #339 | Compile a semantic query to SQL for single-fact questions | B |
| DA4.7 | #340 | Compile multi-fact questions with one branch per metric | B |
| DA4.8 | #341 | Add bounded read-only concept tools for the research scope | C |
| DA4.9 | #342 | Scope a question on the business ontology into a research brief | C |
| DA4.10 | #343 | Locate the data of each sub-question from concept mappings | C |
| DA4.11 | #344 | Investigate in a bounded loop, one sub-question at a time | C |
| DA4.12 | #345 | Combine findings in SQL: push down, or DuckDB over complete results | C |
| DA4.13 | #346 | Corroborate each finding and give it a status | C |
| DA4.14 | #347 | Write the research report with numbers placed by code | C |
| DA4.15 | #348 | Add the mode to the API, the stream and MCP, and assemble the research graph | C |
| DA4.16 | #349 | Add the Standard and Deep research toggle and the report view | C |
| DA4.17 | #350 | Add research questions to the benchmark | measure |
| DA4.18 | #351 | Record feedback on answers and audit each answer | A |
| DA4.19 | #352 | Measure, decide the defaults and update the documentation | all |
| DA4.20 | #353 | Keep every executed query visible and copyable in the Insights panel | A (built right after DA4.4, #337) |

Order: DA4.1, then DA4.2, then three tracks that can run in parallel sessions. Track A is evidence in Standard mode (DA4.3, DA4.4, DA4.5). Track B is the semantic query compiler (DA4.6, DA4.7). Track C is deep research (DA4.8 to DA4.16). DA4.17 follows DA4.2. DA4.18 follows DA4.4. DA4.19 is last.

## 12. Open questions for the owner

1. **Default caps.** Are the values in section 9 right (8 sub-questions, 20 queries, 40 model calls, 300 s, USD 2)? DA4.19 can tune them once there is a measurement.
2. **The brief.** Does the run wait for the user to confirm the research brief, or does it show the brief and continue?
3. **"Investigate further".** Should a Standard answer offer a button that starts Deep research and reuses the Standard answer as a first finding?
4. **A paid benchmark run.** Will the owner provide an LLM key and budget for the answer benchmark? Without it, every child states "answer benchmark not run" and the effect on accuracy and latency stays unmeasured.

## 13. References

1. Databricks, Genie concepts: https://docs.databricks.com/aws/en/genie-agents/concepts
2. Databricks, Tune quality and knowledge store: https://docs.databricks.com/aws/en/genie-agents/tune-quality
3. Databricks, Agent mode: https://docs.databricks.com/aws/en/genie-agents/agent-mode
4. Databricks, Genie benchmarks: https://docs.databricks.com/aws/en/genie/benchmarks
5. Databricks, Monitor (snippet): https://docs.databricks.com/aws/en/genie-agents/monitor
6. Snowflake, Cortex Analyst REST API: https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst/rest-api
7. Snowflake, Verified Query Repository: https://docs.snowflake.com/en/user-guide/views-semantic/verified-query-repository
8. Snowflake, Cortex Analyst: https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst
9. Snowflake, Cortex Agents: https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents
10. Snowflake, Cortex Agents run (event stream): https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents-run
11. Snowflake, Cortex Agents evaluations: https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents-evaluations
12. Snowflake, Semantic View Autopilot (snippet): https://docs.snowflake.com/en/user-guide/views-semantic/autopilot
13. NVIDIA Auto Ontology (Apache-2.0): https://github.com/NVIDIA/auto-ontology
14. Apache Ossie: https://github.com/apache/ossie (`core-spec/spec_layers.md`, `core-spec/wide_table_semantics.md`, `ontology/ontology.md`)
15. Knecta, `docs/research/data-agent-v2.md`, `docs/research/ontology-landscape-2026-12.md`
16. Knecta, `docs/specs/DATA_AGENT.md`, `docs/specs/ONTOLOGY.md`, `AGENTS.md`
17. Epics #108 (Data Agent v2), #166 (answer-time guards), #167 (knowledge layer), #202 (business ontology), #308 (semantic model quality), #333 (this study)
