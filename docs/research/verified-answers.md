# Verified answers and usage analytics: answering repeated questions from approved patterns

This is a research record (issue #1033). It asks whether Knecta should count what people ask about each ontology, and answer a repeated question from a pattern that a person approved: compiled to SQL in code and run on live data. It says what other products do, what published evidence supports the idea and what speaks against it, what Knecta already has, and how the feature could be built. It is a record, not a specification: how the Data Agent behaves today is in [DATA_AGENT.md](../specs/DATA_AGENT.md), and everything proposed here is a proposal, not a filed issue. The pattern, the compiler and the new analytics are not built. It builds on epic #971 "Answers" ([ANSWERS.md](../specs/ANSWERS.md)) and on [the ontology landscape record](ontology-landscape-2026-12.md), which already covers NVIDIA Auto Ontology in depth.

**Status note (2026-12-26).** The record was first written at `00263f4`, before Answers (#971, PR #1006) and AI usage (#984, PR #1018) merged. It was updated after those merges.

**What each date and commit refers to**

| Item | Reference |
|---|---|
| Knecta | Read at commit `89088ff` on `main` (2026-12-26). |
| Answers, epic #971 | Closed as completed on 2026-12-26 and merged (PR #1006). |
| AI usage, epic #984 | Merged (PR #1018). [AI-USAGE.md](../specs/AI-USAGE.md). |
| Web sources | Read on 2026-12-25 and 2026-12-26 (section 12). |

## 1. Summary and recommendation

- **Knecta can still extend what it has into two things.** Usage analytics per ontology, and "verified answers": a repeated question is answered from a pattern a person approved, compiled to SQL in code, run on live data.
- **The remaining proposal is smaller than when first written.** Answers and AI usage now provide reading what was asked, reviewing it, quality by dataset and model, unanswered demand and tokens per answer. What is left: patterns; usage by metric, dimension, concept and join; grouping of repeated questions; ranked suggestions; and the path that answers with no model writing SQL.
- **The foundation is strong** (section 6). The main missing pieces are a typed query (the "pattern"), a compiler for it, and a usage table.
- **Build in this order:** a usage table with patterns derived from each answer's evidence; the usage views Insights lacks; suggested verified queries; shadow comparison; then verified answers behind switches that are off by default.
- **Cache the understanding of the question, never the result rows.**
- **Base the pattern format on the Apache Ossie Wide Table Query Interface draft**, with Knecta extensions.
- **Published evidence supports the direction but does not prove this step.** Studies report that curated definitions add roughly 15 to 30 points of accuracy. Most are vendor-run. No source found isolates the value of a deterministic path, or reports the share of repeated questions. Knecta's own usage data should decide the expensive step.
- **No separate knowledge graph is needed.**

## 2. Method and limits

**What was read.**

- Knecta code and specs: the paths in section 6, re-read at `89088ff`. Each path was checked to exist there.
- Read in full: the NVIDIA Auto Ontology README; Cube's documentation files from its GitHub repository (branch `master`, `docs-mintlify/`); dbt's documentation files from the `docs.getdbt.com` repository and the MetricFlow README; the Apache Ossie Wide Table Query Interface draft.
- Everything else from the web was read **mostly as search summaries**, not as full pages. Treat those statements as leads to confirm before relying on them.

**What was not done.**

- No product was run. No question was asked of any of them.
- Vendor figures are not verified. They are marked "vendor" in section 5.
- The `pondhouse-data.com` review of NVIDIA Auto Ontology could not be reached. The `cube.dev` and `docs.getdbt.com` sites could not be reached either, so the same documentation was read from the GitHub repositories.
- The share of repeated questions in any Knecta deployment is unknown.
- Effort is not estimated.
- No Knecta benchmark was run.

## 3. The problem

**What is now possible.** With the Answers page an administrator reads each question and its answer, filters by outcome, rating, mode, model and whether it is verified, and saves a good answer as a verified query. Insights shows helpful rate, ratings per week, reasons for "not right", quality by dataset and by model, and what could not be answered ([ANSWERS.md](../specs/ANSWERS.md)). AI usage records the tokens of each model call, by person, feature and model, and can cap a person's tokens per day ([AI-USAGE.md](../specs/AI-USAGE.md)).

**What is still not.** Nobody can yet say which questions users repeat per ontology, or which metrics, dimensions, concepts and joins carry the work. There are no top questions, no grouping of similar questions and no list of definitions nobody uses. Free-text search over questions is out of scope for Answers. A rating still changes nothing in the agent: only a verified query does, as an example in a prompt.

**Repeated work.** The same question can produce different SQL on different days. Every answer pays several model calls, also when the same question was answered and approved before.

## 4. What other products and projects do

| Product | Sees what is asked | Suggests from use | A person approves | Reuses an approved answer |
|---|---|---|---|---|
| Snowflake Cortex Analyst | Monitoring tables of questions | Suggests verified queries | Yes | Verified query repository |
| Databricks Genie | Monitoring tab | Not found | Yes | Trusted assets, labelled "Trusted" |
| TextQL | Observability tab | Suggests ontology changes | Yes | Governed metrics compiled to SQL |
| Power BI Copilot | Not read | Not read | Yes | "Verified answers" |
| Google BigQuery and Looker agents | Not read | Not read | Yes | "Verified queries" |
| Cube | Query History (commercial) | Not read | Yes | "Certified queries" as examples |
| NVIDIA Auto Ontology | "Analytics" screen, not described | Not found | Experts certify | No answer cache |
| Vanna, WrenAI, Dataherald | Not per ontology | No | Varies | Question and SQL pairs as examples |

**Snowflake Cortex Analyst** keeps monitoring tables of the questions asked and a verified query repository (reference 2). It suggests up to 10 new verified queries from frequent questions and query history. Each must be novel. A person accepts, edits or dismisses it; none is applied automatically (reference 1).

**Databricks Genie** has a Monitoring tab with all questions, ratings and review requests, filters and a weekly digest (reference 6). Feedback alone does not change the agent: a person saves the corrected SQL as an instruction. Trusted assets are parameterised example queries and Unity Catalog SQL functions (references 7, 8). An answer is labelled "Trusted" only when the exact parameterised query is used. A community write-up says a different parameter value keeps the label; this is anecdotal (reference 11). Benchmarks hold up to 500 questions, some suggested from context (reference 9). Usage mined to suggest trusted assets was not found.

**TextQL** has an Observability tab: users, connector activity, signals per thread, an ontology health score and evaluation sets (references 12, 13). It suggests ontology changes from usage and an administrator approves them. Governed metrics and joins live in `.tql` ontology files that compile to SQL (reference 14). These are vendor pages, not verified.

**Power BI Copilot** has "verified answers": human-approved responses triggered by matching phrases (reference 15). **Google's** BigQuery and Looker data agents have "verified queries", earlier called "golden queries" (reference 16). **Cube** has "certified queries" used as trusted examples (reference 17).

**NVIDIA Auto Ontology** builds from schemas, keys, sampled values and query history. Experts certify. The model writes the SQL through retrieve, run_sql and submit tools. It imports and exports Ossie and stores in PostgreSQL with pgvector. There is no answer cache. An "analytics" screen is listed in the README but not described. Query history is an input at build time only (reference 18, and the landscape record).

**Open source text-to-SQL.** Vanna stores question and SQL pairs and can add successful pairs automatically; sources disagree on whether its repository was archived in March 2026, and this was not checked. WrenAI keeps confirmed pairs in a versioned `queries.yml` with a memory index, Apache-2.0 (reference 19). Dataherald uses golden SQL and is reported inactive since July 2024 (references 20, 21). None offers usage analytics per ontology. Adding pairs automatically, without a person, is the opposite of Knecta's rule.

### 4.1 How semantic layers express and reuse a query

**Cube** (reference 22) takes a structured JSON query: measures, dimensions, time dimensions with a date range and a granularity, filters with member, operator and values, order and limit.

- Every result is cached until a refresh key changes: by default 10 seconds, and 2 minutes on Snowflake, Databricks, BigQuery and others.
- Pre-aggregations (rollups) are built by a refresh worker and stored as Parquet in Cube Store.
- A rollup matches only if it holds every member; leaf measures must be additive (count, sum, min, max, approximate distinct count; not average or exact distinct count); no measure may be multiplied by a one-to-many join; the granularity must divide evenly. The first match wins.
- Query History is commercial only. Cube's agent and MCP server run SQL against governed views rather than the JSON query.

**dbt MetricFlow** (reference 23) takes metrics, `group_by` (such as `metric_time__month`), `where`, `order_by` and `limit`, and compiles them through a dataflow plan to engine SQL. No model call is described.

- Metric types are simple, ratio, cumulative, derived and conversion. Joins follow entity types; fan-out joins are not allowed; at most two hops.
- Saved queries are YAML with query parameters, exported as a table or view.
- The result cache relies on the warehouse's own cache. The declarative cache builds a table from a saved query and is invalidated when upstream data is newer. The documentation states that cached data skips row-level access controls. Caching needs a paid tier.
- Apache-2.0, Python, and needs a dbt project.

**Warehouses** express metric queries in SQL: Snowflake with `SEMANTIC_VIEW(... METRICS ... DIMENSIONS ...)` or `AGG(metric)` (reference 3), Databricks with `MEASURE(metric)` and `GROUP BY` (reference 10).

**Published patterns.** AWS describes parameterised SQL templates filled from the question and executed directly, and argues that a cached answer goes stale while cached SQL does not (reference 27). A survey summarises a LinkedIn-style knowledge graph that links example queries to execution traces (reference 31). Papers separate model planning from deterministic compilation (reference 29). Work on semantic caching warns that similarity alone is not enough for reuse: permissions, filters and freshness matter (references 28, 30).

### 4.2 The common pattern

1. See what is asked.
2. Suggest what is worth keeping.
3. A person approves it.
4. Reuse it exactly.

## 5. Published evidence of value

**For.**

| Source | What was measured | Result | Run by |
|---|---|---|---|
| Cube semantic-layer benchmark report (reference 32) | Raw schema against a 4 KB written description of the semantic layer | Baseline about 46 to 51% correct; the description added 17 to 23 points (p < 0.002) and mattered more than which frontier model was used | Vendor |
| AtScale (reference 33) | Seven models, 410 BIRD-Interact business questions | 21.5 to 36.1% without a layer, 44.6 to 62.2% with: 20 to 31 points, more than switching models | Vendor |
| Cloud Summit 2026 paper (reference 34) | With and without a semantic layer | 15.0 to 18.3 points; weaker models gain more | Academic |
| dbt Labs benchmark, April 2026, as summarised by a third-party wiki (reference 36) | 11 questions, each run 20 times | Once all questions were modelled: 98.2% through the semantic layer against 90.0% writing SQL. On the original schema: 72.7% against 64.5% | Vendor; small sample |
| Snowflake engineering posts (references 4, 5) | Against single-shot generation, and with a proper semantic model across four datasets | About 2x more accurate; about 20% better | Vendor; verified queries not isolated |

The dbt Labs figures are the only direct comparison found of "compile from metrics" with "the model writes SQL".

Practitioners report that the same question giving different numbers is a core trust problem, and that fixed definitions are the usual fix (references 41, 42). Agreement across repeated runs is used as a confidence signal, but it costs a full generation each time (reference 43). One experiment concluded that question and answer pairs are the durable record of expected business behaviour, while a semantic layer is cheap to regenerate (reference 39).

**Against, and limits.**

| Point | Detail | Kind |
|---|---|---|
| Coverage shrinks | In one benchmark, as summarised by Atlan (reference 37), questions that needed joins beyond the modelled tables scored 0% through the layer against 70 to 100% for plain text-to-SQL. The layer refused; it did not answer wrongly | Measured, read second hand |
| Long tail | Exploratory questions are not modelled | Opinion |
| Maintenance | A semantic layer is a burden to keep. A rebuttal says the layer makes the burden visible rather than creating it (reference 40) | Opinion |
| Tuning to an evaluation set | It can raise scores and hurt unseen questions (reference 38) | Paper |
| Complex analysis | Multi-step analysis still fails | Reported |

**Not found.**

- An isolated measurement of what verified queries add. Vendors advise 10 to 20 of them with no study.
- A customer case with measured gains from monitoring and review.
- The share of repeated questions in production use.

**What this means for Knecta.** These studies measure the semantic layer as a whole, and Knecta already has one. The case for verified answers rests on consistency and governance more than on a proven accuracy gain. The coverage finding is the reason the agent must stay as the fallback. Shadow mode (section 7) would give Knecta a measurement that no public source found here offers.

## 6. What Knecta already has

This is why the work is an extension and not a new system. Knecta now records what each answer read, lets a person review and verify it, measures its quality and counts its tokens. Paths are under `apps/api/src/` unless they start with another folder.

| Need | What exists | Where |
|---|---|---|
| Lineage per answer | `metadata.evidence`: concepts, mappings, metrics, datasets, columns (`dataset.field`), joins, structured filters, queries, verified query; time window and grain as strings | `data-agent/agent/evidence/types.ts`, `data-agent/agent/evidence/build-evidence.ts`, `data-agent/agent/types.ts` |
| Run facts per answer | `executedQueries`, `routing` (tier), `tokensUsed`, `durationMs`, `llmCallCount`, `verifiedExamples`, `verifiedQueryUsed`, `cannotAnswer` with missing concepts, `discovery.decisions` with reasons `concept:<name>` | `data-agent/agent/types.ts`, `ontologies/grounding/decisions.ts` |
| Reading answers | Answers page: list, one answer, spreadsheet downloads; for administrators (`data_agent:diagnostics`) at `/admin/settings/answers`, routes under `ontologies/:id/answers` | `data-agent/answers/`, `apps/web/src/components/answers/`, [ANSWERS.md](../specs/ANSWERS.md) |
| Insights | Totals (with answers to verify, median duration, tokens per answer), outcomes, ratings per week, reasons, quality by evidence dataset and by model, refusals by missing concept or reason code | `data-agent/answers/insights.ts` |
| Verified label | `verified` on each answer: `saved` (an active verified query was saved from it) or `matched` (its SQL equalled a retrieved example after normalisation). A label only | `data-agent/answers/answers.sql.ts`, [ANSWERS.md](../specs/ANSWERS.md) |
| Review flow | "Save as verified query" in chat, on the answer page and in the Review tab; the question behind a clarification reply is put together | `data-agent/answer-question.ts`, `apps/web/src/components/answers/AnswerDetail.tsx` |
| Token ledger | One `ai_usage_events` row per model call: tokens by type, user, feature, provider, model, `estimated`, source. For an answer the source id is the message id | `ai-usage/`, [AI-USAGE.md](../specs/AI-USAGE.md) |
| Token budget | Optional daily cap per user; a new answer is refused with 429 `TOKEN_BUDGET_EXCEEDED` before the stream opens | `ai-usage/token-budget.service.ts`, `data-agent/agent-stream.controller.ts` |
| Question embedding | Computed for the question in grounding; not stored | `ontologies/grounding/grounding.service.ts` |
| Approved questions | Verified queries with embeddings, re-validated at rebuild, written only by a person; indexed by source answer | `ontologies/verified-queries/verified-queries.service.ts` (`findSimilar`, `revalidateForOntology`), `apps/api/test/architecture/verified-queries.spec.ts` |
| Similarity settings | Threshold 0.75, at most 3 examples; used only as prompt examples, never run as the answer | `common/schemas/settings.schema.ts` |
| SQL fingerprint | `normalizeSql` replaces every literal: good for grouping, unsafe as a result-cache key | `ontologies/verified-queries/verified-query-match.ts`, `data-agent/agent/utils/verified-query-label.ts` |
| Join tree and fan-out | Joins in join order; detection of joins that multiply a measure | `ontologies/join-paths/join-path-resolver.ts` (`resolveJoinTree`, `labelDirections`) |
| A first SQL builder from a metric | Used for metric dry runs during generation | `benchmarks/generated/semantic-model-score.ts` (`buildMetricSql`), `semantic-models/agent/metrics/metric-checks.ts` |
| Other SQL built in code | Relationship proofs; corroboration queries | `discovery/relationship-proof-sql.ts`, `data-agent/agent/research/corroboration-sql.ts` |
| Read-only execution with no model | `runValidatedQuery` accepts a repair that does nothing, as the metric dry runs use it; statements read datasets only | `data-agent/agent/utils/validated-query.ts`, `semantic-models/sources/datasets-only.ts` |
| Binding values | Exact, prefix and trigram match of a phrase against stored values | `ontologies/value-index/value-index.service.ts` (`matchQuestion`) |
| Date arithmetic in code | Date expressions, detection of a named period, period coverage | `data-agent/agent/utils/date-expression.ts`, `question-period.ts`, `period-coverage.ts` |
| Metric definitions | Expressions per SQL dialect in the Ossie model | `semantic-models/agent/osi/types.ts`, `examples/adventure-works/semantic-model.yaml` |
| Comparing rows with reference SQL | Own-ontology benchmark suites compare results without storing rows | `benchmarks/own-ontology/`, [BENCHMARKS.md](../specs/BENCHMARKS.md) |
| "{Metric} by {dimension}" templates | Starter questions and follow-ups built in code | `ontologies/suggestions/starter-questions.ts`, `data-agent/agent/suggestions/follow-ups.ts` |
| A runner for a rollup job | Background jobs on PostgreSQL | `common/jobs/` |
| Switches | Guards have `dataAgent.guards.<name>.enabled`; each ontology has "Available in the Data Agent" | `common/schemas/settings.schema.ts` |
| A standard format | The semantic model is Apache Ossie 0.1.1, the business ontology 0.3.0.dev0 | `semantic-models/agent/osi/`, `ontologies/business/` |
| Joins across connections | DuckDB sessions | `data-agent/agent/research/combine.ts`, `data-agent/agent/nodes/executor.node.ts` |

**Gaps.**

| Gap | Detail |
|---|---|
| Insights is computed on read | Raw SQL over `data_chat_messages.metadata`, the newest 50,000 answers (one more is read to say it was cut), aggregated in the API process. No rollup, no cache, no index on the metadata. This is the main argument for a usage table |
| No usage history of its own | Deleting a chat removes its answers from Insights, and `dataAgent.diagnostics.retentionDays` (default 90) limits the history shown |
| No ontology on the AI usage ledger | A row has no ontology id and no agent phase. Tokens per ontology need a join from message to chat, which no API does and which breaks when the chat is deleted |
| Not in Insights | Top questions, grouping of similar questions, usage by metric, dimension, concept or join, unused elements |
| `datasetsUsed` is not usage | In Standard mode it lists the whole context pack. Prefer `evidence.datasets`, as Insights does |
| Business rules are not enforced | A concept's rules (`requires`) are never applied in SQL by code, and the SQL prompts' "Business terms" block leaves them out. They are rendered for the information route and returned by Deep research concept tools. `evidence.rulesApplied` copies the rules of the cited concepts and does not prove they were applied (`ontologies/grounding/business-terms.reader.ts`, `data-agent/agent/prompts/metrics.prompt.ts`, `data-agent/agent/utils/information.ts`, `data-agent/agent/evidence/build-evidence.ts`) |
| Verified-query matching is in process | Embeddings are `Float[]`, compared in code; there is no pgvector |
| No typed query | The Router emits finished SQL (`data-agent/agent/nodes/router.node.ts`); the Planner's metrics, dimensions, filters, time window and grain are free text (`planner.node.ts`) |
| Relative dates | Resolved by the model from a "today" line in the prompt, not bound in code |
| The metric builder is small | It joins by the shortest path with inner joins, not through the join path resolver, and quotes identifiers with double quotes only, like the other builders |
| Fields have no additivity | No measure flag and no additive marker |
| Verified queries are plain | No parameters and no usage counter |
| No cache | No result, answer or context-pack cache was found; no Redis, queue or distributed cache |

## 7. The proposal

### 7.1 Names

| Thing | Name |
|---|---|
| The feature | Verified answers |
| The reusable form of a verified query | Pattern |
| The technical format | Ossie query |
| The analytics screen | Usage tab (or more blocks on Insights) |

"Verified" is the term the market uses and Knecta now ships. "Cache" is ruled out, because rows are always read live. "Usage" now also names the token screens (AI usage), so the tab may need another name.

**The label collides.** Answers already shows "Verified", with two values: `saved` and `matched`. In chat a match is shown as "Based on a verified query". Two options:

- **(a)** Keep the feature name "Verified answers" and add a third value for an answer built from a pattern.
- **(b)** Name the feature differently; the runner-up was "Direct answers".

(a) is recommended, with a distinct value (for example `pattern`) and distinct wording, so the three cases are told apart:

| Value | Meaning | Wording |
|---|---|---|
| `saved` | A person saved a verified query from this answer | "Verified" (as today) |
| `matched` | The model wrote SQL that equals a retrieved example | "Based on a verified query" (as in chat today) |
| `pattern` (proposed) | Code compiled an approved pattern; no model wrote SQL | "Answered from a verified pattern" |

This is the owner's decision (section 11).

### 7.2 The pattern

A pattern is not pseudo-SQL. It states what is wanted in business terms: metric names, dimensions, a named period and filters. It holds no joins, no formulas and no dialect.

| | An engine-neutral SQL form | A pattern |
|---|---|---|
| Speaks in | Tables and columns | Metrics, dimensions, periods |
| Joins | Written out | Chosen by code from declared relationships |
| Formulas | Written out | Taken from the metric definition |
| Dates | Literals or date functions | A named period |
| Can express | Almost anything | Only what the model defines |
| Can be wrong about | Joins, formulas, dates | Which metric, filter or period was meant |

An example:

```json
{
  "metrics": ["net_sales_revenue"],
  "groupBy": ["product.category"],
  "time": { "field": "salesorderheader.orderdate", "grain": "month", "period": "last_quarter" },
  "filters": [{ "field": "customer.region", "op": "equals", "values": ["West"] }],
  "limit": 100
}
```

The compiler adds from the semantic model: the metric's formula in the connection's dialect; the tables; the declared join path, refused when it would multiply the measure; concrete dates counted from today; dialect quoting and date functions.

It cannot express a calculation that no metric defines, a list of rows, multi-step logic or a comparison of periods. Those questions fall back to the agent.

### 7.3 The standard

The base is the **Apache Ossie Wide Table Query Interface**, `core-spec/wide_table_semantics.md`: a draft, `0.3.0.dev0`, Layer 3 (references 25, 26).

- A JSON object with optional `dimensions`, `metrics` and `filters`.
- References are `dataset.field`, `dataset.metric` or a model-scoped metric.
- The engine chooses joins along relationships, with a `LEFT JOIN` from each home dataset. Two paths are the error `E_AMBIGUOUS_PATH`.
- Metrics are computed per dataset and combined on the full key, to avoid fan-out.
- A filter is one expression string on fields of one dataset.
- It has no sorting, limits, `HAVING`, one-to-many paths or expressions across datasets. Time grain and date ranges are not addressed.

Its example:

```json
{"dimensions": ["customers.region"], "metrics": [{"metric": "orders.total_amount", "alias": "order_amount"}], "filters": ["customers.segment = 'SMB'"]}
```

| Gap in the draft | Knecta extension |
|---|---|
| No time grain | A grain on a time field |
| No relative period | A named period, resolved in code |
| No parameters | Named places for the period and filter values |
| Filter is a string | A structured filter, written out as the Ossie string on export |
| No order or limit | Order and limit |

Cube's time dimension and structured filter are the reference for those shapes. The format should stay internal until the draft settles.

| Alternative | Why it is not the base |
|---|---|
| Cube query | One product's format; Knecta does not run Cube |
| MetricFlow query | Tied to dbt's model and a dbt project |
| Snowflake `SEMANTIC_VIEW`, Databricks `MEASURE` | One warehouse each, and written as SQL |

### 7.4 How an answer is produced

**First time (a miss).**

1. Grounding and the agent answer as today.
2. When the answer ends, a pattern is derived from its evidence where code can (7.7).
3. A person may save the answer as a verified query, with its pattern.

**Later (a hit).**

1. The embedding match supplies only the shape of the pattern.
2. Code binds the period from the date words, and filter values through the value index.
3. If any part of the question is not accounted for, or a value is ambiguous, it is a miss.
4. Code compiles the pattern.
5. `runValidatedQuery` runs it.
6. The answer is labelled as built from a verified pattern (7.1) and states the metric, period and filters used.

| What | Reused? |
|---|---|
| The shape | Yes |
| The period and values | No: bound from this question |
| The SQL | No: compiled again |
| The rows | No: read live |

"Revenue by region last quarter" and "revenue by region last year" are almost identical by similarity. That is why parameters are bound in code.

### 7.5 Trust

| State of an answer or query | Reused as a verified answer? |
|---|---|
| Verified query approved by a person | Yes |
| Thumbs up | No. It is a candidate in the suggestion list |
| Not rated | No |
| Thumbs down | Never. On a reused pattern it takes the pattern out of use until a person reviews it |

Epic #971 records the reason: "One mistaken thumbs up must not teach the agent a wrong answer." A later option, off by default: automatic trust after several different people rate an answer helpful.

### 7.6 Storage

- The pattern and its parameters are new fields on `data_agent_verified_queries`, beside the SQL: the same permission, lifecycle, re-validation and deletion.
- The pattern of each answer goes in message metadata.
- A usage table is written when an answer ends: ontology id, message id, names of metrics, dimensions, datasets, concepts and joins, and counts. No question text and no filter values.
- Compiled SQL is stored nowhere.
- Nothing goes into the business ontology document or Neo4j.

A verified query keeps its real SQL in the connection's dialect (for example Snowflake SQL) as the reference a person approved. At save time and at each re-validation, the compiled pattern and the approved SQL are both run and their rows compared. A mismatch leaves the query SQL-only, or disables the pattern.

| Form of verified query | Use |
|---|---|
| With a pattern | Reusable exactly |
| SQL only | Prompt example, as today |

Patterns do not travel with the Ossie export. A pattern depends on metric and field names, so a rename must update it or disable it.

### 7.7 Usage analytics

**Most of a pattern is already in `metadata.evidence`.** Metrics (and whether the definition was applied as written), datasets, `dataset.field` columns, joins and structured filters need no new capture; the grouping columns are in the grain string. The missing part is a typed time grain and period: both are strings, and the time window is the Planner's free text. Order and limit are not in the evidence. An answer whose SQL could not be parsed (`source: declared`) gets no pattern.

With a pattern per answer, "top questions" is a count by metric and dimension per ontology. It needs no text clustering and no question text. Answers with no pattern must be shown as their own share, or the list would mislead.

**The usage table** is fed at answer end. The new blocks read it instead of scanning message metadata. Insights' existing blocks could move onto it later, as an option, not a requirement. It holds the ontology id and the message id, so tokens per ontology can be summed from the AI usage ledger.

The new views would show:

- Top patterns.
- Most used metrics, dimensions, concepts and joins (Insights already counts answers per dataset).
- Metrics, dimensions and datasets nobody uses.
- Share of verified answers, and tokens per answer by path.
- The shadow agreement rate.

### 7.8 Switches

| Switch | Default | What it changes |
|---|---|---|
| Record patterns | On | Changes no answer |
| Shadow comparison | Off | Compiles and compares on a hit; the user gets the agent's answer |
| Answer from verified patterns | Off | Two levels: system-wide (Administration, Agent configuration) and per ontology |
| One verified query | As saved | Can be disabled, as today |

Off means the agent behaves exactly as today. Nothing is deleted.

### 7.9 Screens

| Screen | Change |
|---|---|
| Answers page | One new tab, or more blocks on Insights |
| One answer | Shows the pattern; "Save as verified query" keeps it |
| Ontology's verified queries | Shows which have a pattern, and its state |
| Agent configuration | The system-wide switch |
| Ontology page | The per-ontology switch |
| Chat | One chip for a pattern answer |

No new administration card and no new navigation entry.

"Verified" must keep one exact meaning per value (7.1). For a pattern answer it is: **the query behind this answer has a shape a person approved.** It does not mean a person checked these rows. A reused pattern binds a new period and new values, so the chip must show them. Today's "Based on a verified query" already ignores literals when it compares SQL.

### 7.10 What is not proposed

- **A result cache.** A warehouse with its own result cache can already serve identical SQL from it (not checked for each warehouse Knecta connects to). Add a short-lived cache later only if needed.
- **DuckDB or Parquet rollups.** Possible later, with Cube's additive-only matching rules. They need a refresh job and a freshness rule.
- A separate knowledge graph.
- Embedding MetricFlow or Cube.
- Automatic verified queries.
- A form for building patterns.

## 8. Value

| Area | Today | With this |
|---|---|---|
| Consistency | The same question can get different SQL | A hit compiles the same shape the same way |
| Join and formula errors | The model writes joins and formulas; guards check them | On a hit, code takes both from the semantic model |
| Speed and tokens | Several model calls per answer | On a hit, no Router, Planner, SQL or repair call. The embedding call remains; the written explanation is optional |
| Explaining an answer | Evidence read from the SQL | The metric, period and filters are the query itself |
| Knowing what is asked | Each question in Answers; quality by dataset and model; refusals by missing concept | Top patterns, usage by metric, dimension, concept and join, unused definitions |
| Creating verified queries | From any answer; a count of helpful answers "to verify" | Suggestions ranked by how often a shape is asked |
| Other clients | MCP asks a question in words | A tool could request a metric by name |

**Tokens saved can be measured.** The AI usage ledger holds a row per model call with the answer's message id, so the tokens of a hit and of an agent answer can be summed and compared per answer (estimated where a provider reports none). Where a daily token cap is set, fewer calls per answer means more answers before a capped user is refused.

**Where it does not help.** New or unusual questions. Deep research. A thin semantic model with few metrics.

**Who benefits most.** Business audiences that need the same number every time, deployments with many routine users, and clients other than the chat.

The size of the saving depends on the share of repeated questions. That is still unknown: the Answers list shows questions but does not group them. The owner's main goal for the Data Agent, research-style answers with evidence, is served by Deep research. Verified answers serve the routine end.

## 9. Risks and how they are contained

| Risk | Containment |
|---|---|
| Wrong hit | A strict threshold; verified patterns only; every phrase of the question accounted for |
| Wrong parameter binding | Ambiguous is a miss; the answer states period and filters |
| Compiler fault in one dialect | Rows compared at save and at each re-validation |
| Changing what the simple tier's model emits | It changes an existing prompt: a separate, later decision with its own switch |
| A clean-looking wrong answer is harder to spot than today's caveated one | Shadow mode first; the chip shows what was bound; thumbs down disables |
| Question embeddings are sensitive, like question text | Same access and retention rules; never logged |
| Reuse that ignores access rules | Every hit runs on the same connection with the same checks. dbt documents this caveat for its own cache (reference 23) |
| The draft standard changes | Keep the format internal and versioned |
| A business rule is missed. A rule such as "exclude test accounts" is free text on a concept; a compiled query skips it unless it is also in a metric formula or a filter, and a "verified" answer would suggest it was applied | Allow a pattern only when every rule of the concepts it touches is expressed in a metric or filter definition, confirmed by the person who approves it; otherwise the query stays SQL-only. Or first give rules a structured, enforceable form. A prerequisite to decide before the compiler |
| More blocks on the on-read scan make Insights slow | Build new blocks on the usage table, not on message metadata |

**Measurement.** `AGENTS.md` requires that a change to routing is measured before merge. The compiler can be proven with no model call, by comparing its rows with reference SQL. Shadow mode measures agreement on real questions at the cost of one read-only warehouse query per hit. It shows agreement, not which side is right.

## 10. Proposed order of work

Epics #971 and #984 are done.

1. A usage table, fed at answer end, with patterns derived from the evidence.
2. The usage views Insights lacks: top patterns, usage by metric, dimension, concept and join, unused definitions.
3. Suggested verified queries, ranked. The "to verify" count exists; the ranking does not.
4. A pattern on verified queries, with a typed grain and period, the compiler and the row comparison. Decide the business-rules question first.
5. Shadow comparison.
6. Verified answers behind the switches, on one ontology first.
7. A separate decision: the simple tier emits a pattern.

Later options: mining query history at generation time (already noted in the landscape record), pgvector for matching, rollups.

Steps 1 to 3 change no answer and are worth building regardless. Step 6 is decided from the repetition rate that step 2 shows.

## 11. Open questions

- Name and label: keep "Verified answers" with a third `verified` value (recommended), or rename the feature, for example "Direct answers"?
- Business rules: only patterns whose rules are in a metric or filter definition, or a structured, enforceable rule form first?
- Is the pattern format internal only, or also an API and MCP input?
- Should usage counts outlive a deleted chat?
- Is the written explanation kept on a hit?
- What are the threshold values?
- Who may see the usage views: administrators, as for Answers, or also Contributors?

## 12. References

Unless "read in full" is stated, a web reference was read as a search summary.

**Products**

1. Snowflake, verified query suggestions, `https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst/verified-query-suggestions`.
2. Snowflake, verified query repository, `https://docs.snowflake.com/user-guide/snowflake-cortex/cortex-analyst/verified-query-repository`.
3. Snowflake, querying semantic views, `https://docs.snowflake.com/en/user-guide/views-semantic/querying`.
4. Snowflake engineering, Cortex Analyst behind the scenes, `https://www.snowflake.com/en/engineering-blog/snowflake-cortex-analyst-behind-the-scenes/`.
5. Snowflake engineering, agentic semantic model for text-to-SQL, `https://www.snowflake.com/en/blog/engineering/agentic-semantic-model-text-to-sql/`.
6. Databricks, monitoring a Genie agent, `https://docs.databricks.com/aws/en/genie-agents/monitor.md`.
7. Databricks, trusted assets, `https://docs.databricks.com/aws/en/genie/trusted-assets`.
8. Databricks, tuning quality, `https://docs.databricks.com/aws/en/genie-agents/tune-quality`.
9. Databricks, Genie benchmarks, `https://docs.databricks.com/en/genie/benchmarks`.
10. Databricks, querying metric views, `https://docs.databricks.com/gcp/en/business-semantics/metric-views/query`.
11. Community write-up on Genie for business users (parameter swap), `https://answers.databricks.com/we-turned-200-business-users-into-analysts-ai-bi-genie-wCzoHFMv2uo`.
12. TextQL observability, `https://www.textql.com/products/observability`.
13. TextQL observability launch, `https://textql.com/blog/observability-launch`.
14. TextQL ontology file reference, `https://docs.textql.com/core/ontology/tql-reference`.
15. Power BI, Copilot verified answers, `https://learn.microsoft.com/power-bi/create-reports/copilot-prepare-data-ai-verified-answers`.
16. Google Cloud, conversational analytics in BigQuery, `https://docs.cloud.google.com/gemini/data-agents/conversational-analytics/bigquery`.
17. Cube, certified queries, `https://docs.cube.dev/admin/ai/certified-queries`.

**Open source**

18. NVIDIA Auto Ontology, `https://github.com/NVIDIA/auto-ontology/blob/main/README.md` (read in full).
19. WrenAI, `https://github.com/Canner/WrenAI`.
20. Comparison of Wren AI, DB-GPT, Vanna and Dataherald, `https://menuagentic.com/blogs/wren-ai-vs-db-gpt-vs-vanna-vs-dataherald/`.
21. Dissecting open source NL2SQL, `https://sudiptapathak.com/blog/dissecting-open-source-nl2sql/`.
22. Cube, `https://github.com/cube-js/cube`; documentation read in full, each under `https://github.com/cube-js/cube/blob/master/`: `docs-mintlify/docs/pre-aggregations/index.mdx`, `docs-mintlify/docs/pre-aggregations/matching-pre-aggregations.mdx`, `docs-mintlify/reference/core-data-apis/rest-api/query-format.mdx`, `docs-mintlify/docs/integrations/mcp-server.mdx`.
23. dbt MetricFlow, `https://github.com/dbt-labs/metricflow`; dbt documentation read in full, each under `https://github.com/dbt-labs/docs.getdbt.com/blob/current/website/docs/docs/`: `build/saved-queries.md`, `use-dbt-semantic-layer/sl-cache.md`, `build/join-logic.md`, `build/metricflow-commands.md`, `build/metrics-overview.md`.

**Standards**

24. Apache Ossie, `https://github.com/apache/ossie`.
25. Wide Table Query Interface draft, `https://github.com/apache/ossie/blob/main/core-spec/wide_table_semantics.md` (read in full).
26. Ossie specification layers, `https://github.com/apache/ossie/blob/main/core-spec/spec_layers.md`.

**Patterns and papers**

27. AWS, parameterised query templates, `https://aws.amazon.com/blogs/architecture/reducing-text2sql-latency-with-parameterized-query-templates/`.
28. AWS, self-correcting text-to-SQL with semantic caching, `https://aws.amazon.com/blogs/machine-learning/build-a-self-correcting-text-to-sql-agent-with-semantic-caching-on-amazon-bedrock/`.
29. "Bounded Semantic Planning and Deterministic Compilation for Reliable Enterprise Text-to-SQL", `https://arxiv.org/pdf/2608.16663`.
30. "Semantic Caching and Intent-Driven Context Optimization", `https://arxiv.org/html/2601.11687v1`.
31. Survey (source of the LinkedIn knowledge graph note), `https://arxiv.org/pdf/2611.00171`.

**Evidence**

32. Cube semantic layer benchmark report, `https://github.com/cubedevinc/semantic-layer-benchmark/blob/master/REPORT.md`.
33. AtScale, semantic layer and text-to-SQL accuracy, `https://www.atscale.com/blog/semantic-layer-text-to-sql-accuracy/`.
34. Cloud Summit 2026 paper, `https://www.computer.org/csdl/proceedings-article/cloud-summit/2026/819500a248/2izmtoL5H1e`.
35. Paired benchmark across three frontier models, `https://arxiv.org/pdf/2604.25149` (listed for follow-up; no figure from it is used here).
36. Summary of the dbt Labs benchmark, `https://github.com/hong-chu/dbt-semantic-wiki/blob/main/sources/03-ai-mcp-benchmark-sl-vs-text2sql.md`.

**Critiques and practice**

37. Atlan, semantic layer for text-to-SQL, `https://atlan.com/know/ai-agent/semantic-layer/semantic-layer-for-text-to-sql/`.
38. Paper on tuning against evaluation sets, `https://arxiv.org/pdf/2606.31041`.
39. MotherDuck, AI writes the semantic layer, `https://motherduck.com/blog/AI-writes-the-semantic-layer/`.
40. Coginiti, semantic layers and agents, `https://coginiti.co/blog/semantic-layers-agents-fud/`.
41. Connecting an AI agent to a data warehouse, `https://dev.to/maxbonnard/how-to-connect-an-ai-agent-to-your-data-warehouse-ack`.
42. Testing a text-to-SQL agent, `https://agentic-analytics.io/blog/how-to-test-a-text-to-sql-agent/`.
43. Execution-consistency convergence, `https://arxiv.org/pdf/2607.03991`.

**Knecta**: `docs/specs/ANSWERS.md`, `docs/specs/AI-USAGE.md`, `docs/specs/DATA_AGENT.md`, `docs/specs/BENCHMARKS.md`, `docs/research/ontology-landscape-2026-12.md`, `AGENTS.md` (Data Agent rules); issues #971, #984 and #1033; PRs #1006 and #1018.
