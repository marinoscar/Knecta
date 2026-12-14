# Data Agent v2: research and audit record

This is the research record behind Data Agent v2 (epic [#108](https://github.com/marinoscar/Knecta/issues/108)). It keeps the audit, the desk research, the gap analysis and the decisions as they were written when the epic was opened, so that a reader can see why the design in [DATA_AGENT.md](../specs/DATA_AGENT.md) looks the way it does. It is a record, not a specification: for how the agent behaves now, read the specification.

**What each date and commit refers to**

| Item | Reference |
|---|---|
| Code audit (Parts 1 to 3) | commit `dd5d591`, the last commit before any v2 change. File and line references are for that commit. |
| Desk research (Part 4) | December 2026 |
| Baseline benchmark | commit `0cb248894737c22162adf2c2b580181c0dcc080b`, reports in `apps/api/test/benchmark/reports/baseline/` (PR #141) |
| Final benchmark | see "Benchmark results" at the end of this document |

The epic's Part 6 (the design) is not copied here. It is superseded by [DATA_AGENT.md](../specs/DATA_AGENT.md), which describes what was built, and it differs from the original design in places (for example, the `Field` node has no `dataType`). Parts 8 to 10 (plan, success measures, risks) are tracked in the epic itself.

## How findings were fixed

Each finding below has a "Fixed in" column naming the child issue. This table maps the child issues to the pull requests that merged them into `epic/108-data-agent-v2`.

| Issue | Child | Pull request | State when this document was written |
|---|---|---|---|
| #109 | DA2.1 benchmark harness | #129 (harness), #141 (baseline report) | merged |
| #110 | DA2.2 stop silent wrong answers | #134 | merged |
| #111 | DA2.3 read-only by construction | #132 | merged |
| #112 | DA2.4 metrics and model context | #131 | merged |
| #113 | DA2.5 join path resolver | #128 | merged |
| #114 | DA2.6 scoped retrieval and context pack | #137 | merged |
| #115 | DA2.7 deterministic grounding | #142 | merged |
| #116 | DA2.8 fan-out guard and code checks | #143 | merged |
| #117 | DA2.9 model and effort per phase | #133 | merged |
| #118 | DA2.10 stream the answer | #135 | merged |
| #119 | DA2.11 connection reuse, row cap, dry run | #136 | merged |
| #120 | DA2.12 charts in code | #130 | merged |
| #121 | DA2.13 fast path | #144 | merged |
| #122 | DA2.14 value index | #139 | merged |
| #123 | DA2.15 verified queries | #140 | merged |
| #124 | DA2.16 follow-up context | #138 | merged |
| #125 | DA2.17 documentation | this change | in progress |

A finding is fixed when every issue in its "Fixed in" column is merged. Every child pull request is merged; the exceptions to "fixed" are the benchmark regressions below.

## Abstract

The Data Agent answers natural-language questions over a warehouse by grounding an LLM in an ontology (an OSI semantic model stored in Neo4j). A code audit at commit `dd5d591` and a review of comparable products (Databricks Genie, Snowflake Cortex Analyst and CoWork, Microsoft Fabric data agent, Looker, dbt Semantic Layer and others) lead to three conclusions:

1. **The approach is right.** Every strong product grounds SQL generation in a semantic layer with declared relationships. Knecta already has this.
2. **The ontology is under-used.** The graph is stored in Neo4j but never traversed. Join paths are found by an LLM tool loop whose output is discarded, multi-hop joins lose their middle tables, and metrics defined in the semantic model never reach the agent.
3. **The latency is structural.** A typical question makes 6–9 LLM calls one after another, on reasoning models, and no answer text is streamed. Comparable products run one SQL query by default and reserve multi-step reasoning for an explicit deep tier.

The same change fixes accuracy and speed: move ontology navigation out of the LLM and into deterministic graph code, give the LLM a small, complete context pack, and keep the multi-step pipeline only for questions that need it.

**Assumption for this epic (owner's instruction):** the ontology and the semantic model are accurate. The work here is about using them fully, not about improving how they are generated.

**Deployment facts used (from the owner):** OpenAI GPT-5 and later models; ontologies of about 1,000 nodes (datasets plus fields); joins 2 to 4 tables deep.

## 1. Background: what the Data Agent does today

Code: `apps/api/src/data-agent/agent/` (LangGraph `StateGraph`, `graph.ts`). Ontology: `apps/api/src/ontologies/neo-ontology.service.ts`, `apps/api/src/neo-graph/neo-vector.service.ts`.

```
question
  → embed question → vector search top 10 Dataset nodes → load their YAML     (agent.service.ts)
  → Planner      1 LLM call, structured output, sees the 10 YAML schemas
  → Navigator    2–8 LLM calls, tool loop: list_datasets, get_dataset_details, get_relationships
  → SQL Builder  1 LLM call, writes a pilot query and a full query per step
  → Executor     pilot query, full query; +1 LLM call per chart; +1 per SQL repair; +1 per Python step
  → Verifier     0–1 LLM call that writes Python, run in the sandbox (skipped for simple questions)
  → Explainer    1 LLM call, returned as one block
  (Verifier failure loops back to Navigator or SQL Builder, up to 3 times)
```

The graph holds `Dataset` nodes (name, source, description, the dataset's full YAML, an embedding), `Field` nodes (no embedding) linked by `HAS_FIELD`, and `RELATES_TO` edges between datasets (`fromColumns`, `toColumns`; `from` is the many side, `to` is the one side).

What already works well and must be kept: the clarification framework with a round limit, user preferences and auto-capture, the "ontology is the source of truth" guardrails, data lineage on every answer, per-call LLM traces, read-only execution, chat sharing, and the MCP `ask_question` tool.

## 2. Method

- **Code audit.** Every file under `data-agent/agent/` (graph, state, six nodes, prompts, tools), the ontology and vector services, the stream controller, the LLM service and the PostgreSQL and Snowflake drivers were read at commit `dd5d591`. File and line references below are for that commit.
- **Desk research (December 2026).** Vendor documentation, engineering blogs and papers for comparable systems. Sources are listed in Part 11. Databricks and Snowflake documentation pages were read directly. Snowflake blog pages blocked direct fetch, so those facts come from search summaries of the pages.
- **Not done.** The agent was not run and no latency was measured. No vendor publishes latency in seconds, so "Genie feels faster" is the owner's observation. DA2.1 exists to replace these gaps with numbers.

## 3. Findings from the code audit

### 3.1 Ontology use and traversal

| ID | Finding | Evidence | Effect | Fixed in |
|---|---|---|---|---|
| F1 | The Navigator's findings are discarded. Its final text and the "do not fabricate this join" warning go into `joinPlan.notes`, which no prompt reads. | `navigator.node.ts` (notes written near lines 205–210); `sql-builder.prompt.ts` builds its prompt from `relevantDatasets` and `joinPaths` only | 2–8 LLM calls buy nothing. The warning never reaches the SQL Builder. | DA2.7 |
| F2 | The graph is never traversed. `findJoinPaths` (Neo4j `shortestPath`) and `getDatasetRelationships` have no caller. The agent loads every relationship and filters in JavaScript. | `neo-ontology.service.ts:434`, `:496`; `navigator.node.ts` post-loop block | Neo4j is used as a document store. | DA2.5 |
| F3 | Multi-hop joins break. Only edges that touch a planned dataset are kept, bridge tables' schemas are never loaded, and any planned pair without a direct edge is reported as a missing join even when a path exists. | `navigator.node.ts`: `relevantRelationships` filter and the `missingJoins` loop | For A→B→C→D with A and D planned, edge B–C is lost and B and C have no schema. With joins 2–4 deep this is the normal case. | DA2.5, DA2.7 |
| F4 | The dataset list is fixed by the Planner, which sees only the top 10 vector matches. Datasets the Navigator finds are not added to `plan.steps[].datasets`. | `agent.service.ts` (top-K 10); `navigator.node.ts` builds `planDatasets` from the plan only | A needed table outside the top 10 cannot be used. Bridge tables rarely resemble the question. | DA2.6, DA2.7 |
| F5 | Metrics never reach the agent. `createGraph` loads datasets, fields and relationships. Model-level `metrics` and model-level `ai_context` are skipped. | `neo-ontology.service.ts` `createGraph`; `semantic-models/agent/osi/types.ts` (`OSIMetric`) | The LLM re-invents each metric formula on every question. Two questions can use two formulas. | DA2.4 |
| F6 | `Field` nodes are not used. They have no embedding and no query reads them. Retrieval embeds each dataset's whole YAML. | `generateAndStoreEmbeddings` | Wide datasets blur in the embedding. A question about one column may not find its table. | DA2.6 |
| F7 | Vector search is not scoped to the ontology. One shared index is queried for at most 40 hits, then filtered by `ontologyId`. | `neo-vector.service.ts` `searchSimilar` (`internalTopK = min(topK*4, 50)`) | With several ontologies the right one can return few or no hits. | DA2.6 |
| F8 | Relationship direction is not used. Nothing checks for row multiplication before an aggregate. The only guard is LLM-written Python that sees 10 rows. | `verifier.prompt.ts`, `verifier.node.ts` | Double counting on one-to-many joins goes undetected. | DA2.8 |

### 3.2 Answer correctness

| ID | Finding | Evidence | Effect | Fixed in |
|---|---|---|---|---|
| F9 | SQL repair replaces the full query with a repaired pilot query. The repair prompt is given `pilotSql`, which carries `LIMIT 10`. | `executor.node.ts`, pilot `catch` block (`fullSql = repairedSql`) | An answer can silently be based on 10 rows. | DA2.2 |
| F10 | Silent fallbacks. A failed Planner returns a one-step plan; a failed SQL Builder returns `SELECT * … LIMIT 100`, which is executed and explained. | `planner.node.ts` catch; `sql-builder.node.ts` `generateFallbackSpecs` | The user gets an answer to a different question. | DA2.2 |
| F11 | Verification passes when it fails. Unparseable output, no code, or an exception all count as passed. | `verifier.node.ts` (`parse_warning`, `no_code`, `error_bypass`) | "Verified" does not mean verified. | DA2.2, DA2.8 |
| F12 | The LLM re-types result numbers into the chart specification. | `executor.node.ts` chart block, `ChartSpecSchema` | Slow, and values can change between the table and the chart. | DA2.12 |
| F13 | No literal value matching. "California" against a column holding `CA` is left to chance. `get_sample_data` exists but is not wired into any node. | `tools/get-sample-data.tool.ts` has no caller | Filters return empty or wrong results. | DA2.14 |
| F14 | No verified examples and no benchmark set. | no such code or data | Nothing anchors known-good answers; regressions are invisible. | DA2.1, DA2.15 |
| F15 | Follow-up context is thin: 500 characters of each prior answer and 200 of each tool argument. | `agent.service.ts` conversation context | "Now by region" loses the previous SQL. | DA2.16 |
| F16 | The app-level read-only guard is a keyword list (`INSERT, UPDATE, DELETE, DROP, ALTER, TRUNCATE, CREATE, GRANT, REVOKE`). The PostgreSQL driver also opens a read-only transaction; the Snowflake driver does not. | `postgresql.driver.ts:377`, `snowflake.driver.ts:546` | Statements such as `MERGE`, `CALL` or `COPY` are not on the list; protection then rests on the warehouse role. Other drivers were not checked. | DA2.3 |

### 3.3 Latency

| ID | Finding | Evidence | Effect | Fixed in |
|---|---|---|---|---|
| F17 | 6–9 sequential LLM calls for a typical question, all on the same model. | pipeline above | Each call is a reasoning call on GPT-5 class models. | DA2.7, DA2.9, DA2.13 |
| F18 | No answer text is streamed. The Explainer uses `invoke` and emits one `text` event. `message_chunk` is declared and never sent. | `explainer.node.ts`; `types.ts` | The user watches phase labels until the whole answer appears. | DA2.10 |
| F19 | The "no reasoning" model still reasons on OpenAI. It is built by omitting `reasoningLevel`, which omits the `reasoning` parameter, so the model's default effort applies. The admin setting has no effect on the Planner, SQL Builder or chart calls. | `agent.service.ts` (`structuredLlm`), `llm.service.ts` `createModelFromDbConfig` | Effort cannot be tuned per phase. | DA2.9 |
| F20 | Every query runs twice (pilot, then full), each on a new warehouse connection. | `executor.node.ts`; drivers create and destroy a connection per call | Connection setup alone can cost seconds on cloud warehouses. | DA2.11 |
| F21 | The row limit is applied in memory after the warehouse returns every row. | `postgresql.driver.ts` and `snowflake.driver.ts` (`rows.slice(0, maxRows)`) | A full query without `LIMIT` transfers the whole result. | DA2.11 |
| F22 | One LLM call per chart and one per verification, where code would do. | `executor.node.ts`, `verifier.node.ts` | Extra calls on the critical path. | DA2.8, DA2.12 |

To verify during DA2.9: with no reasoning level set, the code sends `temperature: 0`. GPT-5 class models restrict temperature. It was not run, so it is not known whether the library drops the parameter or the call fails into the F10 fallback.

## 4. Research: how comparable systems work

All accuracy figures are the vendors' own unless stated.

### 4.1 Databricks Genie
- A compound system: per request it filters table and column metadata, example SQL and chat history for relevance, then generates one read-only query with automatic retries [1].
- A knowledge store holds declared join relationships (Unity Catalog keys are imported) and SQL expressions for measures, filters and fields [2].
- Value matching is on by default: sampled values for format, and stored distinct values (up to 120 columns, 1,024 values each) so that "Florida" becomes `state = 'FL'` [2].
- Trusted assets: parameterized example queries and functions; an answer that uses one is labeled Trusted [3].
- Benchmarks are an evaluation feature, not context [1].
- Three tiers: Chat (one query), Flash (agent mode with less reasoning) and Agent mode (plans, runs several queries, writes a report, "takes longer"). An optional Inspect pass runs small verification queries [4].
- Agent mode uses parallel search indices and a different model per sub-agent [5].

### 4.2 Snowflake Cortex Analyst, Cortex Agents, CoWork
- Original pipeline: a classifier that rejects ambiguous or non-data questions, context enrichment, several SQL generation agents, an error-correction agent that uses the SQL compiler, and a synthesizer. Snowflake claims 90%+ on its own use cases, about twice single-shot GPT-4o [6].
- The model sees only semantic metadata, not data. Semantic views are the recommended form [7].
- Joins are declared, not discovered. No join happens without a defined relationship; indirect relationships are derived by the system; many-to-many is not supported [8][9].
- A verified query repository: similar verified question and SQL pairs are retrieved per question, and the response reports when one was used [10].
- Literal values: sample values are searched before SQL generation; high-cardinality columns use a search service [11].
- Streaming: status events (`interpreting_question`, `generating_sql`, `validating_sql`) and text deltas [10].
- April 2026: Cortex Agents write SQL inline instead of calling a separate service, "improving accuracy and reducing latency" [12].
- A fast path for questions close to a verified query, with a smaller specialized model reported as up to 3 times faster on those patterns [13].
- Snowflake Intelligence was renamed Snowflake CoWork in June 2026 and added a parallel deep-research mode [14].

### 4.3 Others
- **Microsoft Fabric data agent:** separate generators per language, read-only, example queries as context, best with 25 or fewer tables. The standard generator is recommended for production; the exploring one is preview [15][16].
- **Looker Conversational Analytics:** the model picks semantic fields and Looker compiles joins and aggregations. Google reports up to two thirds fewer errors [17].
- **dbt Semantic Layer:** the model picks metrics and dimensions; SQL is compiled. dbt's 2026 test (11 questions, 20 runs each) reports 98.2% through the layer against 90.0% for written SQL [18]. An independent paper reports a 17–23 point gain from a semantic-layer document [19].
- **Knowledge graphs:** Sequeda et al. report 16.7% (SQL only) against 54.2% (with a knowledge graph) for GPT-4 on 43 enterprise questions [20].
- **Research systems:** CHASE-SQL combines value retrieval, several candidate generators, a fixer and a selector for 73.0% on BIRD [21]. The best Spider 2.0 system at the time scored about 36%, which shows enterprise text-to-SQL without a semantic layer is weak [22].
- AtScale, Wren AI, Cube and Timbr describe the same pattern (the model selects governed objects, a compiler or model definition produces the SQL) with vendor claims only [23][24][25][26].

### 4.4 Patterns that recur

**For speed**
1. One query by default; multi-step reasoning is a separate, routed tier.
2. Join paths come from declared relationships and code, never from LLM exploration at question time.
3. Retrieval prunes context before generation (relevant columns, a fixed set of sample values).
4. Verified questions are reused as examples or near-direct matches.
5. Smaller or cheaper models on the hot path, different models per sub-task.
6. Fewer hops between services.
7. Status events and text deltas are streamed.
8. Parallelism costs latency and is kept for the deep tier.

**For accuracy**
1. A semantic layer with explicit measures and filters.
2. A value dictionary or value search for literals.
3. Verified examples.
4. Validation by the SQL compiler or a dry run, with one repair pass.
5. An early ambiguity check that asks a question.
6. A benchmark set for regression.

**Could not be verified:** latency in seconds for any product; the size and method of Snowflake's 90% test; details for Vanna, Stardog and Cube's own documentation.

## 5. Gap analysis

| Pattern | Genie / Cortex Analyst | Knecta today | After this epic |
|---|---|---|---|
| Default path | One SQL query | Full six-phase pipeline for every question | Fast path for single-query questions (DA2.13) |
| Join paths | Declared, resolved by the system | Declared, explored by an LLM, filtered to one hop | Resolved by graph code, any depth (DA2.5, DA2.7) |
| Measures | Stored expressions | Defined in OSI, dropped at load | Metric nodes in the graph and in prompts (DA2.4) |
| Retrieval | Column-level, pruned | Dataset-level, top 10, shared index | Field and metric level, scoped (DA2.6) |
| Literal values | Value dictionary or search | None | Value index (DA2.14) |
| Verified examples | Retrieved, labeled | None | Verified queries (DA2.15) |
| Validation | Compiler or dry run, one repair | Pilot query, repair bug, LLM-written Python | Dry run, fan-out guard, code checks (DA2.8, DA2.11) |
| Streaming | Status and text deltas | Status only | Text deltas (DA2.10) |
| Model use | Per sub-task | One model, effort not controllable | Per-phase model and effort (DA2.9) |
| Regression safety | Benchmarks | None | Benchmark harness (DA2.1) |
| Clarification | Early classifier | Present and well designed | Kept |


## 7. Decisions and alternatives

| Decision | Alternative considered | Why not |
|---|---|---|
| Keep LLM-written SQL, grounded and validated | Compile SQL from selected metrics and dimensions (dbt, Looker style) | Most accurate for covered questions, but it needs a complete metric layer and a SQL compiler for six dialects. It can follow once metrics are first-class (DA2.4) and the benchmark shows where written SQL fails. |
| Deterministic resolver over a cached topology | Let the LLM write Cypher to explore the graph | Adds LLM calls and a new failure mode to a problem graph algorithms solve exactly. |
| Exact scoped vector search | One vector index per ontology, or filtered approximate search | Not needed at about 1,000 nodes; exact search is simpler and correct. Revisit if ontologies grow past tens of thousands of nodes. |
| Route and write simple SQL in one call | Separate router call, then SQL call | One call is faster. DA2.13 must show on the benchmark that accuracy is not lower; otherwise it splits into two calls. |
| Keep LangGraph and the six-node graph for the analytical tier | Rewrite the pipeline | The analytical tier's structure is sound once it is fed by grounding. |
| Keep Neo4j | Move the ontology to PostgreSQL | Neo4j is the product's ontology store, it serves the graph view and RDF export, and the resolver reads from it. |

## 11. References

1. Databricks, Genie concepts — https://docs.databricks.com/aws/en/genie-agents/concepts.md
2. Databricks, Genie knowledge store — https://docs.databricks.com/aws/en/genie/knowledge-store
3. Databricks, Trusted assets — https://docs.databricks.com/aws/en/genie/trusted-assets
4. Databricks, Agent mode — https://docs.databricks.com/aws/en/genie-agents/agent-mode
5. Databricks blog, Pushing the frontier of data agents with Genie — https://www.databricks.com/blog/pushing-frontier-data-agents-genie
6. Snowflake engineering blog, Cortex Analyst behind the scenes — https://www.snowflake.com/en/blog/engineering/snowflake-cortex-analyst-behind-the-scenes/
7. Snowflake docs, Cortex Analyst — https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst
8. Snowflake, Best practices for semantic views — https://www.snowflake.com/en/developers/guides/best-practices-semantic-views-cortex-analyst/
9. Snowflake docs, Semantic view validation rules — https://docs.snowflake.com/en/user-guide/views-semantic/validation-rules
10. Snowflake docs, Cortex Analyst REST API — https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst/rest-api
11. Snowflake docs, Cortex Search integration — https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst/cortex-analyst-search-integration
12. Snowflake release note, 2026-04-13 — https://docs.snowflake.com/en/release-notes/2026/other/2026-04-13-cortex-agents-agentic-analyst
13. Snowflake engineering blog, Real-time text-to-SQL — https://www.snowflake.com/en/blog/engineering/real-time-text-to-sql-snowflake-intelligence/
14. Snowflake blog, Snowflake CoWork — https://www.snowflake.com/en/blog/snowflake-cowork-personal-work-agent/
15. Microsoft, Fabric data agent concepts — https://learn.microsoft.com/fabric/data-science/concept-data-agent
16. Microsoft, Fabric data agent SQL sources — https://learn.microsoft.com/fabric/data-science/data-agent-sql-sources
17. Google Cloud blog, Gemini in Looker deep dive — https://cloud.google.com/blog/products/data-analytics/gemini-in-looker-deep-dive
18. dbt, Semantic layer vs text-to-SQL (2026) — https://docs.getdbt.com/blog/semantic-layer-vs-text-to-sql-2026
19. arXiv 2604.25149 — https://arxiv.org/abs/2604.25149
20. Sequeda, Allemang, Jacob, A benchmark to understand the role of knowledge graphs on LLM accuracy for question answering on enterprise SQL databases — https://arxiv.org/abs/2311.07509
21. CHASE-SQL — https://arxiv.org/abs/2410.01943
22. ReFoRCE (Spider 2.0) — https://arxiv.org/abs/2502.00675
23. AtScale — https://www.hpcwire.com/bigdatawire/2024/08/15/atscale-claims-text-to-sql-breakthrough-with-semantic-layer/
24. Wren AI — `` https://getwren.ai/post/why-the-semantic-layer-is-essential-for-reliable-text-to-sql-and-how-wren-ai-brings-it-to-life ``
25. Cube (secondary source) — https://venturebeat.com/data-infrastructure/headless-vs-native-semantic-layer-the-architectural-key-to-unlocking-90-text
26. Timbr — https://www.timbr.ai/platform


## Benchmark results

### Baseline (before any v2 change)

The first live run of the benchmark, against the Data Agent **before any v2 change**. Agent code under `apps/api/src` was untouched.

- **Setup:** 76 questions, 1 run each, `gpt-5.5` with the app's default reasoning settings, local PostgreSQL 16 and Neo4j 5.26.
- **Temperature:** set to 1, because gpt-5.5 rejects 0.
- **Reports:** `apps/api/test/benchmark/reports/baseline/` (PR #141).

**Accuracy: 71.1% (54/76).** Median time per answer is 54 s, with 7 LLM calls per question.

| Category | Accuracy | Duration p50 / p90 (s) | Time to first text p50 (s) | LLM calls p50 / p90 |
|---|---|---|---|---|
| single_table | 100% (8/8) | 19.5 / 37.4 | 19.1 | 6 / 7 |
| join_2 | 57.1% | 70.8 / 76.5 | 70.8 | 7 / 8 |
| join_3_4 | 62.5% | 72.5 / 356.1 | 72.5 | 7 / 8 |
| metric | 87.5% | 57.0 / 68.7 | 57.0 | 6 / 7 |
| filter_literal | 87.5% | 33.8 / 86.2 | 33.8 | 5.5 / 6 |
| time | 87.5% | 50.1 / 88.8 | 50.1 | 6.5 / 8 |
| fan_out | 42.9% | 67.4 / 75.0 | 68.8 | 7 / 8 |
| ambiguous_join | 75.0% | 54.7 / 76.4 | 54.7 | 7 / 8 |
| follow_up | 85.7% | 39.2 / 60.4 | 39.2 | 6 / 8 |
| cannot_answer | 14.3% (1/7) | 59.0 / 77.5 | 63.1 | 8 / 8 |
| **overall** | **71.1%** | **54.4 / 77.5** | **57.0** | **7 / 8** |

**Where the time goes.** Median time per phase:

| Phase | Median |
|---|---|
| Verifier | 24.7 s |
| Navigator | 8.4 s |
| SQL Builder | 6.8 s |
| Planner | 6.8 s |
| Explainer | 2.3 s |
| Executor | 1.4 s |
| Discovery | 0.4 s |

The verifier was bypassed in 94.7% of runs and is still the slowest phase. Time to first text is about equal to total time, because nothing is streamed.

**What fails (22 questions).**
- **cannot_answer:** 6 of 7 questions got an answer or a clarification instead of a refusal.
- **fan_out:** 42.9% accuracy, including 2 questions that got a clarification where an answer was expected.
- **ambiguous_join:** 2 questions got an answer where a clarification was expected.
- **join_2 and join_3_4:** result mismatches (57.1% and 62.5%). For example, `j2_revenue_by_status` ignored the model's `line_total` metric and re-derived it.
- **metric:** 1 of 76 runs fell back after a planner LLM error.

**Targets.** These are the epic's §9 targets, set against this baseline:
- **Time to first text, simple questions:** at most half the baseline median, which is about 9.5 s for `single_table`.
- **LLM calls:** 2 (or 3 with a repair) for a simple question, down from 6.
- **Accuracy:** never below this baseline in any category. `join_3_4`, `fan_out` and `cannot_answer` are expected to improve most.

The after-run is reported below.


### Final (after Data Agent v2)

Measured at commit `1473ff3bed13688b758a2970458b42030c9a82f3` (2026-12-14), gpt-5.5, temperature 1, one run per question, no verified queries, fast path on (`apps/api/test/benchmark/reports/da2-13-fast-path-on/`), against the baseline in `reports/baseline/`.

| | Baseline | Final |
|---|---|---|
| Accuracy | 71.1% (54/76) | 86.8% (66/76) |
| Total time, p50 / p90 | 54.4 s / 77.5 s | 6.9 s / 34.8 s |
| Time to first text, p50 | 57.0 s | 5.5 s |
| LLM calls, p50 / p90 | 7 / 8 | 2 / 2 |

| Category | Baseline | Final |
|---|---|---|
| `single_table` | 100% | 100% |
| `join_2` | 57.1% | 100% |
| `join_3_4` | 62.5% | 100% |
| `metric` | 87.5% | 100% |
| `filter_literal` | 87.5% | 100% |
| `time` | 87.5% | 100% |
| `fan_out` | 42.9% | 100% |
| `ambiguous_join` | 75.0% | 62.5% |
| `follow_up` | 85.7% | 100% |
| `cannot_answer` | 14.3% | 0.0% |

Against the targets: time to first text for a simple question and LLM calls (2, or 3 with a repair; 74 of 76 questions took 2) are met; `join_3_4`, `fan_out` and `cannot_answer` were expected to improve most, and the first two did. **The accuracy target is not met:** `ambiguous_join` (62.5%) and `cannot_answer` (0.0%) are below the baseline. The failures are questions that expect a clarification or a refusal and got an answer (`aj_orders_per_month_unspecified`, `aj_revenue_by_weekday_unspecified` and the `cannot_answer` questions) and one result mismatch (`aj_orders_shipped_by_month_2024`). These need a follow-up.

The comparison with the fast path off (`reports/da2-13-comparison.md`) covers only the 50 questions that run completed (it was stopped to control cost): 98.0% off against 100% on, median 4 against 2 LLM calls, 38.8 s against 6.2 s total, 37.4 s against 5.4 s to first text. The p90 durations include runs that stalled on the network for over 290 s (6 with the fast path off, 2 on). Fixed audit findings are those whose child issues are merged; the benchmark does not show a regression in them except in the two categories above.
