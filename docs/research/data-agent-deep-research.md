# Data Agent deep research: research record

This is the research record behind the deep research mode of the Data Agent (epic [#333](https://github.com/marinoscar/Knecta/issues/333)). It keeps the audit, the desk research, the comparison with other products and the decisions as they were when the epic was opened. It is a record, not a specification. How the agent behaves today is in [DATA_AGENT.md](../specs/DATA_AGENT.md). The target design in this document is a proposal. Nothing in it is built. It follows the shape of [data-agent-v2.md](data-agent-v2.md) and [ontology-landscape-2026-12.md](ontology-landscape-2026-12.md).

**Note (2026-12-24).** The statement above that nothing is built describes the study date. The epic has since been built: see [Results (#352)](#results-352) and [DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md).

**Note (2026-12-22).** The setting `dataAgent.businessOntology.enabled` was removed in #538. The Data Agent now always grounds on business concepts. What this record says about that switch describes the state at the study date.

**Note (2026-12-22, #540).** The setting `dataAgent.research.enabled` and the refusal `RESEARCH_DISABLED` were removed by owner decision. Deep research is always available; `standard` is still the default mode, and the caps and `budgetUsd` still apply. What this record says about that switch, including the defaults and conditions under "Results (#352)", is history. The mode was still unmeasured when the switch was removed: the conditions below were not met by a run.

This file is the single record for epic #333 (https://github.com/marinoscar/knecta/issues/333). The epic is the plan, this file is the reasoning. Rules live in `AGENTS.md` and the specs.

**What each date and commit refers to**

| Item | Reference |
|---|---|
| Study date | 2026-12-21 |
| Knecta code audited | commit `23c5e6a` on `main`. File paths below are for that commit. |
| Epic | #333, with children #334 (DA4.1) to #357 (DA4.23), and #363 (DA4.24) |
| Comparable data agents and research assistants | public documentation, read 2026-12-21; no product was used hands-on |
| One open-source ontology agent project | source read, not run |
| Apache Ossie | `github.com/apache/ossie`, spec `0.3.0.dev0`, cloned and read, not run |
| Benchmark figures | `docs/research/data-agent-v2.md`, "Benchmark results" (Data Agent v2 run) |

## 1. Summary and recommendation

- **Add a second mode, Deep research, next to today's mode, now called Standard.** The user picks the mode per question. The agent never escalates on its own.
- **Deep research works like a research project.** It scopes the question on the business ontology, locates the data through concept mappings, investigates one sub-question at a time, corroborates each finding and reports the answer with evidence per finding.
- **Split the navigation rule by layer.** The agent may navigate the business layer (meaning) in Deep research mode only. Code keeps structure: datasets, fields, joins and SQL. This is the rule change made in issue #334 (`AGENTS.md`, "Data Agent rules").
- **Give Standard mode an evidence receipt built in code.** Today the justification of an answer is prose a model wrote (findings T2 to T4). The receipt is derived from the SQL that ran. It is the cheapest change and helps both modes.
- **Keep model-written SQL, grounded and validated.** Check each metric against its definition in the evidence receipt (#337). The semantic query compiler is deferred (section 9).
- **Keep DuckDB** for data lake sources and for combining complete results, under three rules (section 8). Do not make it the centre of the analytical tier.
- **Standard mode does not change.** It stays at 2 model calls and 6.9 s at the median. Research is estimated at 10 to 30 model calls and 1 to 4 minutes. That figure is an estimate, not a measurement.
- **Experience audit result.** The Insights panel and the charts stay. The answer itself, the progress feed, suggested questions and the phone layout are rebuilt in #355 to #357 (section 5.4).
- **Design mocks exist.** Dark-theme mocks of the target screens are in `docs/ux/mocks/data-agent/` and are shown in section 7.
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
| Compiler deferred | Model-written SQL stays, grounded and validated, as Data Agent v2 decided. The receipt checks each metric against its definition (#337). #339 and #340 are deferred. |
| Order | Trust and experience in Standard mode first, then deep research. |
| Toggle order | The toggle is built last. It switches nothing until the pipeline exists. |
| Mode behaviour | Standard is the default and the selection returns to Standard after each question. The control sits in the question box. Each answer shows which mode produced it. A Standard answer offers "Investigate further", which reruns the question in Deep research. With `dataAgent.research.enabled` off the control is not shown. MCP `ask_question` and a benchmark arm take the same `mode`. |
| Queries stay copyable | Users rely on the Insights panel to copy each query and run it on their own database. Every executed query stays visible and copyable in both modes (#353). |
| Experience | Users like the Insights panel and the charts; both stay. The answer layout, progress, suggestions and phone layout are rebuilt (#355, #356, #357). |
| Mocks and images | Made in the dark theme. |
| No product names | Researched products are not named in this record, the epic or the issues. |
| Benchmark | The owner does not provide an LLM key for paid benchmark runs. Changes are validated offline and by the component checks; behaviour that changes answers ships behind switches that default off and is reported as not measured. |

## 3. Method and limits

**What was done.**

- A code audit of `apps/api/src/data-agent`, `apps/api/src/ontologies/grounding`, `apps/api/src/connections/drivers`, `apps/web/src/components/data-agent` and `docs/specs/DATA_AGENT.md`.
- One open-source ontology agent project and apache/ossie were cloned and read. Nothing was run.
- Comparable data agents and research assistants: public documentation only. No product was used hands-on.
- The experience audit of the web chat (section 5.4) read `apps/web/src/components/data-agent/` and the screenshots in `docs/ux/screenshots/web-agent-*`.

**Limits.**

- Items marked "(snippet)" were seen only as a search summary, not on the page itself.
- No benchmark was run for this study. The last accepted Data Agent run is Data Agent v2: 86.8% (66/76), 2 LLM calls and 6.9 s at the median, time to first text 5.5 s. The epic #166 guards and the business ontology switch have no run (issue #174 is open).
- The research latency figure (1 to 4 minutes, 10 to 30 model calls) is an estimate. It is derived from Knecta's own older runs (54.4 s for 7 calls in the v2 baseline, 38.8 s for 4 calls with the fast path off). It is not measured.
- Vendor claims were not verified. The experience patterns in section 6.5 come almost entirely from vendor documentation. No independent hands-on review was found.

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

The business ontology (epic #202) holds concepts, relationships with verbalizations, rules and mappings to `dataset.field`, in the Apache Ossie 0.3.0.dev0 shape. Its use at answer time is behind `dataAgent.businessOntology.enabled`, default off (`apps/api/src/common/schemas/settings.schema.ts`, `businessOntologySettingsSchema`). (2026-12-22: the switch was removed in #538.)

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
| T9 | The Insights panel's SQL Queries section is filled from the LLM traces, not from the statements that ran. SQL produced by code (corroboration, combination; and a later compiler) would not appear, and users copy these queries to run on their own database. | `apps/web/src/components/data-agent/traceInsightsParser.ts` (`extractSqlQueriesFromTraces`), `AgentInsightsPanel.tsx` |

### 5.3 DuckDB

| ID | Finding | Evidence |
|---|---|---|
| D1 | DuckDB runs in the API process with no memory or thread limit. | `apps/api/src/connections/drivers/duckdb.util.ts` |
| D2 | Storage credentials are interpolated into `SET` and `CREATE SECRET` statements unescaped. A quote in a value breaks the session set-up. | `duckdb.util.ts` (`configureCredentials`) |
| D3 | An ontology belongs to one connection, so DuckDB joins datasets of one bucket or container only. | `apps/api/prisma/schema.prisma` (`SemanticModel.connectionId`) |

### 5.4 Experience (web chat)

Audit of 2026-12-21 of `apps/web/src/components/data-agent/` and `docs/ux/screenshots/web-agent-*`. Users like the Insights panel and the charts. Both stay.

| ID | Finding | Evidence | Issue |
|---|---|---|---|
| U1 | An answer is a chat bubble: a sentence, a monospace table, prose, then the chart. No fixed order a reader can learn. | `ChatMessage.tsx` | #355 |
| U2 | Nothing states how the question was read: measure, period, filters. | `ChatMessage.tsx` | #355 |
| U3 | Caveats are stored and never shown in the web chat. | finding T1 | #338 |
| U4 | SQL sits in a collapsed accordion with no Copy button and is read from model traces. | `AgentInsightsPanel.tsx` | #353 |
| U5 | Result tables show raw column names and cannot be sorted, copied or downloaded. | `DataTable.tsx` | #355 |
| U6 | The chart type is fixed and a chart cannot be downloaded. | `ChartRenderer.tsx` | #355 |
| U7 | No feedback on an answer and no way to ask for a review. | finding T6 | #351 |
| U8 | No starter questions and no follow-up suggestions; the welcome screen shows node and link counts. | `WelcomeScreen.tsx` | #356 |
| U9 | The progress stepper shows "Navigate", a stage that no longer exists, and no time per step. | `PhaseIndicator.tsx` | #357 |
| U10 | The Insights panel leads with token tiles and model traces; a simple answer shows "Execution Plan: No plan data". | `AgentInsightsPanel.tsx` | #357 |
| U11 | On a phone a three-column table is clipped and the chat title is cut. | `docs/ux/screenshots/web-agent-streaming-w360-light.png` | #357 |
| U12 | No mode selector, research progress or report view. | goal | #349 |

### 5.5 Strengths to keep

- Deterministic grounding: datasets and joins come from code, not from a model.
- Declared joins only: a join in generated SQL must be a relationship the resolver returned.
- Read-only by construction: validator, driver engine layer and a read-only warehouse role.
- Refusal instead of fabrication: the agent says "cannot answer" and gives the reason.
- Deterministic grading. Other data agents use LLM judges, so Knecta's grader is stricter.
- Charts built in code from the result rows.
- Per-phase models and LLM traces.
- The Insights panel: evidence beside the chat.
- The "Based on a verified query" badge.
- The Stop button with streamed phases.

## 6. What others do

### 6.1 Governed definitions and trusted answers

Source: public documentation of comparable data agents, read 2026-12-21. No product was used.

- **Compound system.** A context selector filters example SQL, metadata and chat history per question. SQL is always read-only and retried.
- **Governed definitions.** Descriptions, synonyms, join relationships with cardinality, and SQL expressions typed as measures, filters or fields are "applied exactly as written". The number of instructions and snippets is capped. Entity matching stores distinct values so "Florida" maps to "FL". Tables with row filters or masked columns are excluded. Declared primary and foreign keys become joins automatically. Positive feedback triggers suggested expressions and joins for author review.
- **Trusted label.** Shown only when the exact text of an approved, parameterized example query or a saved SQL function produced the answer. Otherwise an example only guides generation.
- **Self-verification.** The agent reviews its first SQL, runs smaller verification queries on filters, date ranges and joins, regenerates on issues and compares both versions.
- **Research mode.** Builds and refines a research plan with hypotheses, runs several queries, iterates on results and returns a report with citations, visualizations and supporting tables. Offers an "Answer now" action and a fast tier.
- **Verified-query repository.** Question and SQL pairs are used for similar questions. Each records who verified it and when.
- **Evaluation.** Up to 500 questions per agent. An LLM judge grades the response against a reference SQL answer, and a human can override. Knecta's grader is deterministic.
- **Monitoring.** Users rate a response or request review. A monitoring view lists questions and answers (seen only as a search summary).
- **Governance.** Access is evaluated as the end user. Row filters and column masks apply per user.

### 6.2 Stated interpretation and agent loops

- **Response types.** A response is one of: text that gives the interpretation of the question; SQL with a record of whether a verified query was used (name, question, SQL, who, when); or suggestions of alternative answerable questions, only when the question is ambiguous and never with SQL. Non-blocking warnings, the literals the system resolved and a feedback endpoint come with it.
- **Multi-turn is stateless.** Follow-ups are rewritten from history. Prior results cannot be reused.
- **Plan, tool-use, reflect loop.** Reflection can ask a clarifying question. Tools include a text-to-SQL tool, search, a Python sandbox, data-to-chart, MCP and sub-agents.
- **Event stream.** Thinking deltas, tool use and tool results arrive as events. An analyst event carries the SQL, an explanation of it, a query id and the verified query used. A truncated result is flagged and clients are told to fetch full rows by query id, not from model text.
- **Agent evaluation.** Answer correctness and logical consistency by LLM judge, tool selection accuracy deterministic.
- **Generated semantic models.** One product generates semantic models from query history and BI assets (seen only as a search summary).

**Not found in the documentation read:** a calibrated numeric confidence, and explicit lineage from an answer to metric definitions beyond the SQL and verified-query metadata. Absence in the documentation read is not proof that the feature does not exist.

### 6.3 Bounded navigation and provenance

Source: one open-source ontology agent project (Apache-2.0), cloned and read, not run.

- **Single ReAct loop.** The prompt says "You start with no schema. Find what you need with the tools". Limits: 24 tool calls and 10 SQL runs. One bounded retrieval tool navigates the catalog and has no LLM inside. The SQL tool rejects tables no retrieval result showed.
- **Submit.** The final tool takes `sql`, `response` and `assumptions`.
- **Submit-time checks.** Each sends the query back once: fan-out backed by profiled distinct ratios, empty result, requirements, evidence conflict for denominators and populations, replayable, precision.
- **Provenance record.** It lists the saved definitions used, each with a stage (`retrieved`, `reference` or `executed`, meaning retrieved, referenced or executed whole), plus a SHA-256 fingerprint of the definition.
- **Answer synthesis** (off by default): prose written after execution from the rows only, and a deterministic number check.
- **Reviewed SQL** is hashed and bound to catalog columns. A query that copies a certified definition whose columns drifted is refused.
- Knecta already ported the empty-result probe, the requirements check, answer numbers, name suggestions and the information route in epic #166.
- **Design difference.** That project lets the model navigate the physical catalog. Knecta does not. This epic allows navigation of the business layer only.

### 6.4 Apache Ossie

Source: https://github.com/apache/ossie. The only release is 0.1.1. The current spec is `0.3.0.dev0`, marked "Unreleased... Schema is mutable; do not depend on this version in production".

- **Layers** (`core-spec/spec_layers.md`): model definition; relational query interface (draft); wide table query interface (draft); ontology.
- **Wide table query** (`core-spec/wide_table_semantics.md`): a JSON query of `{dimensions, metrics, filter}`. The engine chooses the joins. Each metric is evaluated in its own branch from its home dataset, and the branches are joined. The guarantee: "No silently wrong answer. An engine returns the defined result or an error." Ordered error codes such as `E_NO_PATH`, `E_AMBIGUOUS_PATH`, `E_PARTIAL_DIMENSION_REACHABILITY` and `E_CROSS_DATASET_FILTER`.
- **Ontology** (`ontology/ontology.md`): concepts (`EntityType` or `ValueType`), `extends`, `derived_by`, `identify_by`, `requires`, and relationships with `roles`, `multiplicity` and a required `verbalizes` (example: "{Store} ships to {Store:destination} in {NrDays}"). Mapping documents have object and link mappings over `DATASET.field`.
- **Gaps.** `ai_context` exists at the ontology root only, not on concepts or relationships. `derived_by` and `requires` expressions are not parsed by the validator. No provenance, certification, ownership or confidence constructs (roadmap only).
- **Consequence for Knecta.** Keep review state, certification and provenance as Knecta annotations. Use verbalizations to render the path of an answer in business language. Follow the query layer's idea (per-metric branches, typed errors) without depending on its draft syntax.

### 6.5 Experience patterns

Patterns seen across comparable products, and where Knecta stands today.

| Pattern | Why it helps | Knecta today |
|---|---|---|
| Mode selector in the question box (quick vs deep) | Sets the time expectation | Missing (#349) |
| Starter questions and follow-up suggestions | Cold start; guides a line of enquiry | Missing (#356) |
| Clarifying question or explicit refusal instead of a guess | Avoids answering the wrong question | Present |
| Live step feed with time per step that collapses when done | Waiting is legible, no clutter | Partial: stepper with a stale label, no timing (#357) |
| Stop and "Answer now" | Partial value instead of abandonment | Stop present; Answer now missing (#348, #349) |
| Plain-language statement of how the question was read | Non-SQL users can check | Missing (#355) |
| SQL one click away, copyable, in the warehouse dialect | Verifiable and portable | Shown, not copyable, read from traces (#353) |
| Trusted badge when human-approved logic was used | Marks approved logic | Present |
| Claim-level citation from a number to its query | Each number is traceable | Missing (#347) |
| Summary first, then table and chart | Answer before evidence | Partial (#355) |
| Chart type control, table sort, CSV/PNG/clipboard export | Fix or take away without re-asking | Missing (#355) |
| Helpful / not right / request review | Feedback that reaches a data owner | Missing (#351) |
| Evidence in a side panel beside the chat | Chat stays readable | Present (Insights panel) |
| Research report with contents, citations and export | Shareable deliverable | Missing (#349) |

No product reviewed shows a numeric confidence score. Trust is signalled through provenance.

Limits: this came almost entirely from vendor documentation. No independent hands-on review was found.

## 7. Today against target

The target is a proposal. Nothing in it is built.

| Stage | Today | Target |
|---|---|---|
| Understanding the question | One model call reads the question and a pre-built pack and picks a route. The interpretation is implicit in the SQL. | A research brief: concepts, population, sub-questions. Shown to the user. Alternatives when ambiguous. |
| Using the ontology | Code retrieves datasets once. No model navigates. Business concepts are off by default. | The agent explores the business layer with bounded read-only tools. Code maps concepts to data. |
| Finding data and joins | Join path resolver, declared relationships only. | Unchanged. New input from concept mappings. |
| Writing the query | The model writes SQL. Code checks the declared joins, columns and a dry run. One repair. | Unchanged: the model writes SQL, code checks it. New: the receipt checks each metric against its definition (#337). |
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

Guardrails in the stages:

- **Scope.** Code proposes the starting concepts by business search (one embedding call, no chat model). The model only expands from them, and tool calls are capped (#342).
- **Locate.** Every part of the brief is consumed by a later stage, and a test asserts it (#343).
- **Combine.** Aggregate in the warehouse first. `research.intermediateRowCap` defaults to 10000 (#345).

### Speed and cost

| Question | Today | Target |
|---|---|---|
| Standard | 6.9 s median, 2 model calls (measured, Data Agent v2) | Unchanged. It stays on the Standard path. |
| Deep research | Not supported today | Roughly 1 to 4 minutes and 10 to 30 model calls. An estimate, not a measurement. |

- **Basis of the estimate.** Knecta's own earlier measurements: 54 s for 7 model calls in the old pipeline and 39 s for 4 on the planner-first path. That is about 8 to 10 s per reasoning-heavy call run one after another.
- **Cost.** A research run costs roughly 5 to 15 times a Standard answer in model calls (estimate). A per-run budget ships with it (`dataAgent.research.budgetUsd`, `maxQueries`, `maxLlmCalls`, `maxDurationSeconds`).
- **Keeping it from feeling slow.** Independent sub-questions run in parallel (`maxParallel`). Each finding streams as it lands. "Answer now" and hard caps end a run early. Cheaper and faster models serve small steps through the per-phase model settings. The Standard answer comes first and "Investigate further" deepens it.
- **Why the user chooses the mode.** A router that sent simple questions to research would make the whole product feel slow.

### Design mocks

These are dark-theme design mocks, not product screenshots. The content is invented (an asset maintenance ontology). Product screenshots live in `docs/ux/screenshots` and are regenerated by `scripts/ux-screens`. The mocks were captured at 2x in a headful browser under `xvfb-run`. Each element is labelled Kept, Changed or New. The files are in `docs/ux/mocks/data-agent/`. The headings below name the issues each image informs. In the epic and issues some mocks appear as links to these files rather than inline images; this file shows all four.

**Standard answer (#355, #356, #357, #338, #351, #353)**

![Standard answer, dark theme](../ux/mocks/data-agent/01-standard-answer-dark.png)

**Deep research, running (#342, #344, #349)**

![Deep research running, dark theme](../ux/mocks/data-agent/02-deep-research-running-dark.png)

**Research report (#347, #349)**

![Research report, dark theme](../ux/mocks/data-agent/03-research-report-dark.png)

**Standard answer on a phone (#355, #357)**

![Standard answer on a phone, dark theme](../ux/mocks/data-agent/04-standard-answer-phone-dark.png)

## 8. Design decisions and what was rejected

| Decision | Alternative rejected | Why |
|---|---|---|
| Split the navigation rule by layer. The model may navigate the business layer in Deep research mode. Code keeps structure. | Drop the rule. Let the model navigate the physical graph as another open-source agent does. | The rule protects against invented joins and datasets. Meaning is where a model helps. Structure is where code is exact. |
| The user chooses the mode. | Automatic escalation from Standard. | A router that misroutes makes the whole product feel slow. |
| Keep model-written SQL, grounded and validated; defer the compiler. | Build the compiler now. | No benchmark evidence that written SQL fails; six dialects; benefits covered by the metric check and by split-and-combine. |
| Toggle built last. | Toggle first. | It would switch nothing until the pipeline exists. |
| Evidence built in code from the parsed SQL. | Evidence written by a model. | Today's lineage is the model's plan (T2). |
| Every statement sent to the warehouse or DuckDB for an answer is recorded in `metadata.executedQueries` with the exact text that ran, and stays visible and copyable in the Insights panel (#353). A DuckDB combine query gets a standalone statement runnable on the warehouse where possible. | Keep filling the panel from the LLM traces. | The owner called this critical on 2026-12-21: users copy these queries to run on their own database (T9). Code-produced SQL (corroboration, combine) never appears in a trace. |

**DuckDB.** The owner likes DuckDB and asked for pushback where it is not right. The role is narrower than "the centre of the analytical tier".

- **Keep it** for data lake sources and for combining complete results.
- **Rejected: making it the centre of the analytical tier.** A warehouse that can answer in one statement should answer there.
- **Rejected: a persistent per-conversation store of result rows.** It stores warehouse data inside Knecta and gives stale answers.
- **Rejected: federation over raw rows.** It means egress, memory in the API process and unconformed keys.

Three rules:

1. **Push down** when one connection can answer. DuckDB is not used then.
2. **Complete inputs or refuse.** A step whose input is truncated or over `research.intermediateRowCap` is refused, not computed on partial rows.
3. **Across sources, only aggregates** (a later epic). Joining across connections is out of scope here.

DuckDB runs in the API process, so it needs memory and thread limits (`DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS`). Inputs are capped at 10000 rows (`research.intermediateRowCap`). It is plumbing, not what makes hard questions accurate. Accuracy comes from the business layer, the mappings and the checks.

Findings D1 and D2 are fixed in DA4.12 before DuckDB carries more load.

## 9. Relation to Data Agent v2

Decision of the owner, 2026-12-21: the semantic query compiler (DA4.6, #339 and DA4.7, #340) is **deferred**. Model-written SQL stays, grounded and validated, as [data-agent-v2.md](data-agent-v2.md) decided. Trust and experience work in Standard mode is built first, then deep research.

**What agrees with v2**

- One query by default, with multi-step work as a separate tier.
- Joins come from declared relationships and are resolved in code.
- Charts and checks are built in code.
- What v2 said must be kept stays: clarification, preferences, lineage, traces, read-only execution, sharing and MCP `ask_question`.
- LangGraph and Neo4j stay. The Standard pipeline is unchanged.

**Three tensions**

| v2 decision or finding | What epic #333 planned | Resolution |
|---|---|---|
| "Keep LLM-written SQL". A compiler can follow once metrics are first-class and "the benchmark shows where written SQL fails". | A compiler (DA4.6, DA4.7). | **Deferred.** The final v2 run scored 100% in every SQL category (`single_table`, `join_2`, `join_3_4`, `metric`, `filter_literal`, `time`, `fan_out`, `follow_up`). Its failures were `ambiguous_join` (62.5%) and `cannot_answer` (0%). The benchmark gives no evidence that a compiler raises accuracy, and it is the most expensive item (six SQL dialects). Its two benefits are covered at lower cost: the evidence receipt checks that each metric was applied as defined (#337), and Deep research answers a multi-fact question by splitting it into single-fact sub-questions and combining the results (#344, #345). |
| v2 removed the Navigator: 2 to 8 model calls whose output no prompt read (finding F1), 8.4 s at the median in the baseline. | A model explores again, the business layer only, Deep research only, capped. | Code proposes the starting concepts by business search (one embedding call, no chat model). The model only expands from them. Tool calls are capped. A test asserts every part of the brief is consumed by a later stage (#342, #343). |
| v2 pushed the row limit into the warehouse because whole results were transferred (finding F21). | A combine step with a large input cap (fifty thousand rows). | Aggregate in the warehouse first. `research.intermediateRowCap` defaults to 10000. DuckDB gets memory and thread limits (#345). |

**Conditions to revive the compiler**

- The receipt's count of metrics "not applied as defined" is material in real use (reported in #352), or
- a benchmark run shows model-written SQL failing in a category.

**A correction.** Offline specs use stubbed model output. They test Knecta's code and cannot show whether model-written SQL fails on hard questions. Only a paid run can.

**Metric conformance.** The receipt marks each metric a query uses as `verbatim` or `adapted` (#337). The guard `dataAgent.guards.metricConformance.enabled` (default true) is detection only: no model call, no change to the SQL. It adds the caveat "<metric> was not applied as defined" and records the outcome in message metadata. An unparsed statement is `checked: false`, never a pass. `dataAgent.guards.metricConformance.repair` (default false, because it changes answers and is unmeasured) sends such a query back once. The trade-off: a metric is checked after the query is written, not enforced by construction.

**Known gap this epic does not close.** In the v2 final run the agent's weak spot was knowing when to refuse or ask (`cannot_answer` 0%, `ambiguous_join` 62.5%). The epic #166 guards target it and are unmeasured (#174 is open). Evidence on a wrong answer does not make it right. A paid run limited to those two categories is about 15 questions. #352 estimates it first and the owner decides.

## 10. Data contracts and settings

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
| `research.intermediateRowCap` | 10000 | Rows of a result that feeds another step. Over it the step is refused. |
| `guards.metricConformance.enabled` | `true` | Detection only, no model call, no change to the SQL. Adds the caveat "<metric> was not applied as defined" and records the outcome in message metadata. An unparsed statement is `checked: false`, never a pass. |
| `guards.metricConformance.repair` | `false` | Sends such a query back once. Off because it changes answers and is unmeasured. |

With `research.enabled` off, the context pack and every prompt of Standard mode stay byte-identical, and a snapshot test proves it.

## 11. Risks

- **The business layer decides the ceiling.** Concepts are seeded as drafts from the semantic model and largely mirror the tables. Exploring them adds little until people curate concepts, relationships and rules. Epics #308 (semantic model quality) and #167 (business knowledge layer) raise it, so they are prerequisites in practice. `dataAgent.businessOntology.enabled` is off and unmeasured (2026-12-22: the switch was removed in #538; it is still unmeasured). A community test of a vendor's auto-derived ontology, recorded in [ontology-landscape-2026-12.md](ontology-landscape-2026-12.md), points the same way: an auto-derived ontology barely beat none, and curated rules did much better.
- **Latency and cost.** Unmeasured. The 1 to 4 minute and 10 to 30 call figures are estimates. DA4.19 measures them. The caps in section 10 bound the worst case.
- **Unmeasured accuracy.** Nothing since Data Agent v2 has a benchmark run (#174 is open). The same will hold here unless the owner provides for a run.
- **Ossie 0.3.0.dev0 is unreleased and mutable.** Nothing in the active plan depends on its draft query layer. The deferred compiler would follow it in spirit only.
- **A metric is checked, not enforced.** The receipt checks a metric after the query is written; it does not enforce it by construction. A wrong metric is flagged, and fixed only if `guards.metricConformance.repair` is on.
- **Known gap.** The weak spot of the v2 final run was knowing when to refuse or ask (section 9). The epic #166 guards target it and are unmeasured.
- **A rule change.** Allowing a model to navigate the business layer is a deliberate exception. It is bounded by tool design (names, definitions and sentences only), scope in code, per-run caps, and an architecture test planned in DA4.8.

## 12. Plan

| Issue | Number | Title | Track |
|---|---|---|---|
| DA4.1 | #334 | Record the research and change the navigation rule | docs |
| DA4.2 | #335 | Write the deep research specification | docs |
| DA4.3 | #336 | Parse the SQL that ran: joins, columns and filters from the statement | A |
| DA4.4 | #337 | Build the evidence receipt in code and return it with every data answer | A |
| DA4.5 | #338 | Show caveats and the evidence receipt in the web chat | A |
| DA4.6 | #339 | Compile a semantic query to SQL for single-fact questions | deferred |
| DA4.7 | #340 | Compile multi-fact questions with one branch per metric | deferred |
| DA4.8 | #341 | Add bounded read-only concept tools for the research scope | C |
| DA4.9 | #342 | Scope a question on the business ontology into a research brief | C |
| DA4.10 | #343 | Locate the data of each sub-question from concept mappings | C |
| DA4.11 | #344 | Investigate in a bounded loop, one sub-question at a time | C |
| DA4.12 | #345 | Combine findings in SQL: push down, or DuckDB over complete results | C |
| DA4.13 | #346 | Corroborate each finding and give it a status | C |
| DA4.14 | #347 | Write the research report with numbers placed by code | C |
| DA4.15 | #348 | Add the mode to the API, the stream and MCP, and assemble the research graph | C |
| DA4.16 | #349 | Add the Standard and Deep research toggle and the report view | C |
| DA4.17 | #350 | Add research questions to the benchmark | measure. Build before DA4.11 |
| DA4.18 | #351 | Record feedback on answers and audit each answer | A |
| DA4.19 | #352 | Measure, decide the defaults and update the documentation | all |
| DA4.20 | #353 | Keep every executed query visible and copyable in the Insights panel | A (built right after DA4.4, #337) |
| DA4.21 | #355 | Rebuild the answer as a card: headline, how the question was read, chart, table, actions | A. Findings U1, U2, U5, U6. Prerequisites #337, #338 |
| DA4.22 | #356 | Suggest starter questions and follow-up questions built in code | A. Finding U8. Prerequisite #337. No model call, no prompt change |
| DA4.23 | #357 | Fix the progress feed, reorder the Insights panel and fix the phone layout | A. Findings U9, U10, U11. Prerequisite #353 |
| DA4.24 | #363 | Record the deferral of the semantic query compiler and the relation to Data Agent v2 | docs |

Order: DA4.1, then DA4.2. Then track A, trust and experience in Standard mode, first: DA4.3, DA4.4, DA4.20, DA4.5, DA4.21, DA4.23, DA4.22, DA4.18. None of it changes an answer, so none needs a benchmark. Then track C, deep research: DA4.8, DA4.9, DA4.10, DA4.17, DA4.11, DA4.12, DA4.13, DA4.14, DA4.15, DA4.16. DA4.19 (#352) is last. DA4.6 and DA4.7 are deferred.

## 13. Open questions for the owner

1. **Default caps.** Are the values in section 10 right (8 sub-questions, 20 queries, 40 model calls, 300 s, USD 2)? DA4.19 can tune them once there is a measurement.
2. **The brief.** Does the run wait for the user to confirm the research brief, or does it show the brief and continue?
3. **"Investigate further".** Should a Standard answer offer a button that starts Deep research and reuses the Standard answer as a first finding?
4. **A paid benchmark run.** Will the owner provide an LLM key and budget for the answer benchmark? Without it, every child states "answer benchmark not run" and the effect on accuracy and latency stays unmeasured.

## 14. References

1. Apache Ossie: https://github.com/apache/ossie (`core-spec/spec_layers.md`, `core-spec/wide_table_semantics.md`, `ontology/ontology.md`)
2. Knecta, `docs/research/data-agent-v2.md`, `docs/research/ontology-landscape-2026-12.md`
3. Knecta, `docs/specs/DATA_AGENT.md`, `docs/specs/ONTOLOGY.md`, `AGENTS.md`
4. Epics #108 (Data Agent v2), #166 (answer-time guards), #167 (knowledge layer), #202 (business ontology), #308 (semantic model quality), #333 (this study)

## Results (#352)

Written by issue #352 (DA4.19, 2026-12-21). Short version: the epic is built and covered by offline tests; **none of it is measured on answers**, and every switch that changes answers ships at its safe default.

### What was built, by issue

| Issue | What |
|---|---|
| #335 (DA4.1) | The specification, `docs/specs/DATA_AGENT_RESEARCH.md` |
| #336 (DA4.3) | SQL analysis: tables, joins, filters and group-by read from the parsed statement |
| #337 (DA4.4) | The evidence receipt (`metadata.evidence`), the metric conformance guard and `evidence.inPrompt` |
| #353 (DA4.20) | `metadata.executedQueries`, every executed query visible and copyable |
| #355 (DA4.21), #357 (DA4.23), #356 (DA4.22), #351 (DA4.18) | Answer card, progress feed and phone layout fixes, suggested questions, answer feedback and audit |
| #341 (DA4.8) | The bounded read-only concept tools and the `dataAgent.research` settings |
| #342 to #347 (DA4.9 to DA4.14) | The stages: scope, locate, investigate, combine, corroborate, report |
| #348 (DA4.15) | The mode on the API, the stream, MCP and benchmark arms, and the research graph |
| #350 (DA4.17) | 18 research questions and a curated business layer in the fixture pack (version 4) |
| #349 (DA4.16) | The Standard and Deep research toggle, the live run view with "Answer now", the report with evidence per finding, "Investigate further" and the shared view (Frontend section of `docs/specs/DATA_AGENT.md`) |
| #363 (DA4.24) | The record that the semantic query compiler (#339, #340) is deferred |

### What was measured

Offline only (no database, Neo4j, LLM key or running API). The API specs ran from `apps/api` on the epic branch before #349 merged; #349 changed only the web app, whose suite ran on its own branch (`npx vitest run`: 186 files, 3273 tests passed):

| Command | Result |
|---|---|
| `npx jest --config ./test/jest.config.js test/benchmark/__tests__ --silent` | 8 suites, 464 tests passed |
| `npx jest --config ./test/jest.config.js src/data-agent src/benchmarks --silent` | 113 suites, 1638 tests passed, 8 snapshots passed |
| `npx jest --config ./test/jest.config.js --testPathIgnorePatterns='e2e' --silent` | 313 suites passed (13 skipped), 5488 tests passed (50 skipped), 8 snapshots passed |

These prove behaviour with stubbed models: the stages and the research graph, the caps and partial reports, the concept-tool architecture rules, grading and the scorecard of research reports, the research reference SQL on DuckDB, and that Standard mode is byte-identical with research off. They say nothing about whether the answers are right.

### What was not measured, and why

- **The paid answer benchmark: not run.** The owner does not provide an LLM key for benchmark runs (an earlier run cost about USD 70). No accuracy, LLM-call, latency or cost figure exists for the `research` category, for Deep research mode, for `evidence.inPrompt` or for `metricConformance.repair`. The `cannot_answer` and `ambiguous_join` categories, below baseline since the fast path (62.5% against 75.0% and 0.0% against 14.3%), are also unmeasured since the epic #166 guards (#174 stays open).
- **Component checks (`app benchmarks checks --wait`): not run.** They need a running API and an administrator session; the cloud container that did #352 had neither.
- **The estimate (`app benchmarks run --estimate`): not run**, for the same reason. A rough count from the pack: the full suite is 101 questions, `cannot_answer` plus `ambiguous_join` 15 and `research` 18, so one trial each is 101, 15 and 18 trials per arm. Time and spend are not stated: the pack defaults of the estimate are the pre-v2 baseline profile (median 7 model calls, 52 s per trial), which overstates a Standard trial (2 calls, 6.9 s at the v2 median) and does not describe a research trial at all.
- **How often a metric is "not applied as defined"** (`metadata.guards.metricConformance.adapted`): unknown. There are no fixture runs and no production figures. Recommendation: keep the semantic query compiler (#339, #340) deferred until a run, or a sample of production answers, gives that rate. The reason: a compiler adds a second SQL path, which is worth it only if the rate is high; today there is no number to say so.

### Defaults

| Setting | Default | Decision |
|---|---|---|
| `dataAgent.research.enabled` | `false` | Stays off: effect on answers unmeasured |
| `dataAgent.guards.metricConformance.enabled` | `true` | Unchanged: detection only, no model call, no change to the SQL or prompt |
| `dataAgent.guards.metricConformance.repair` | `false` | Stays off: changes answers, unmeasured |
| `dataAgent.evidence.inPrompt` | `false` | Stays off: changes the prompt, unmeasured |
| `dataAgent.suggestions.enabled` | `true` | Unchanged: built in code, no model call |
| Research caps | 8 / 20 / 40 / 15 / 300 s / 3 / USD 2 / 10000 | Unchanged: nothing to tune them from |

### Conditions to turn research on

1. A run of the `research` category with a research arm and a Standard arm of the same provider and model, with a `budgetUsd` set, stored under `apps/api/test/benchmark/reports/da4-final/`.
2. No category of the Standard arm below `reports/da2-13-fast-path-on/` without an explanation (the Standard arm is the check that research did not change Standard).
3. The research arm's accuracy on `research` clearly above the Standard arm's on the same questions, with its median cost and duration inside the caps and the share of runs stopped by a cap reported. If most runs hit a cap, tune the caps from that run, not before.
4. `app benchmarks checks --wait` green on a running API.
5. The owner decides, then sets `dataAgent.research.enabled` to `true` in system settings (the web toggle appears and the API stops answering 409 `RESEARCH_DISABLED`).
