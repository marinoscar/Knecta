# Ontology landscape, December 2026: NVIDIA Auto Ontology, Databricks Unity Ontology, and what Knecta should take from them

This is a research record. It compares two products released in December 2026 with Knecta: NVIDIA Auto Ontology (an open-source system that drafts an ontology from a database and answers questions with it) and Databricks Unity Ontology (a governed store of business knowledge, partly open source). It says what each one does, where it overlaps with Knecta, which ideas Knecta can apply, what Knecta should not copy, and where Knecta is weakest. It is a record, not a specification: how the Data Agent behaves today is in [DATA_AGENT.md](../specs/DATA_AGENT.md), and the epics proposed here are proposals, not filed issues. It follows the shape of [data-agent-v2.md](data-agent-v2.md).

**Status note (2026-12-24).** Since this was written, the DA3 proposal was filed and built as epic #166 ([Results](#15-results)).

**What each date and commit refers to**

| Item | Reference |
|---|---|
| NVIDIA Auto Ontology | `github.com/NVIDIA/auto-ontology`, commit `6fd52f0a1b85e9a9842b9eb4d3eb76480536f51b` (committed 2026-12-20, read on 2026-12-20). File paths below are for that commit. |
| Unity Catalog OSS, `ontology` branch | `github.com/unitycatalog/unitycatalog`, branch `ontology`, commit `b71d00c6a4ce56a24d05c8c3d056de25d1f749cf` (2026-12-16). File paths below are for that commit. |
| Databricks announcement (blog) | "Introducing Unity Ontology", published 2026-12-16 (reference 3). |
| Databricks documentation | `docs.databricks.com/aws/en/unity-ontology`, "Last updated on Dec 15, 2026" (reference 4). |
| Databricks press release | Reference 5, read as downloaded text. |
| Apache Ossie spec | `apache/ossie` tag `osi-0.1.1-rc1` (spec 0.1.1) and `main` (spec `0.3.0.dev0`), both fetched 2026-12-20 (reference 7). |
| Community test of the Unity branch | `github.com/Angel-Shresth/unity-ontology-lab`, run against the OSS branch at commit `b71d00c` (reference 8). |
| Knecta | Read at commit `4e355fa` on `main`, plus the fix for issue #163 delivered in the same pull request (`apps/api/src/semantic-models/agent/osi/`). |
| Knecta benchmark figures | `docs/research/data-agent-v2.md`, "Benchmark results": baseline commit `0cb248894737c22162adf2c2b580181c0dcc080b`, final commit `1473ff3bed13688b758a2970458b42030c9a82f3` (2026-12-14), 76 questions, 1 run each, `gpt-5.5`. |
| Issues cited | #108 (epic Data Agent v2), #146 (say the data does not exist instead of asking a clarifying question), #147 (fast path: ask which date field to use), #148 (v2 cleanup), #163 (OSI spec URLs and spec drift), #164 (this research). Titles of #146 to #148 are as given in the research brief; the GitHub API was not reachable from this session to re-read them. |

## 1. Summary and recommendation

- **Do not adopt NVIDIA's code or its agent loop.** It does the same job as Knecta end to end, in Python, with a ReAct loop in which the model chooses tools. That breaks the Data Agent rule "No LLM call navigates the ontology" (`AGENTS.md`). Port about six techniques instead.
- **Build the answer-time guards first (proposed epic DA3).** The two benchmark categories below baseline are `cannot_answer` (0.0%, baseline 14.3%) and `ambiguous_join` (62.5%, baseline 75.0%). NVIDIA's deterministic checks (missing-term refusal, empty-result probe, question-requirements check, answer-number check, closest-name suggestions) target exactly the silent-wrong-answer class. Benchmark gate: neither category below baseline, no category down.
- **Add a governed business-knowledge layer (proposed epic KB), design first.** This is Knecta's largest gap and the one thing Unity Ontology does that Knecta cannot do at all: store rules, definitions and policies that no schema holds ("test accounts are excluded", "amounts are in cents"). The community test of the Unity branch suggests the value is in curated rule pages, not in auto-derived structure (section 5.9).
- **Keep the human approval step.** Both vendors let agents propose and humans publish. Knecta already applies this to verified queries (`apps/api/test/architecture/verified-queries.spec.ts`); knowledge pages must follow the same rule. No tool, MCP call or model output publishes a page.
- **Improve semantic-model generation with three small ports from NVIDIA:** prove an inferred join by running it, date-format inference by rules, and table families so joins never cross copies of a schema. Query-history mining is valuable but large; schedule it last.
- **Follow Apache Ossie deliberately, and pin releases.** Both vendors name Ossie as the interchange format. Knecta builds on OSI 0.1.x, which is the only tagged release. Do not track Ossie `main` (a `0.3.0.dev0` draft with a different root structure). Plan Ossie import and export and RDF/OWL interoperability (epic IOP) after Ossie 0.3 is released; issue #163 is the first step and is fixed in the same pull request as this record.
- **Do not run Unity Catalog OSS as a dependency, and do not move the ontology store to Postgres/pgvector.** The Unity branch is a prototype ("coming in 1.0") on a Java server with its own permission model. The Neo4j decision stands (`data-agent-v2.md` section 7).
- **Treat every vendor accuracy number as unverified.** NVIDIA's leaderboard badges and Databricks' 91% have no methodology Knecta can reproduce. Compare by running Knecta's own 83-question benchmark, not by quoting theirs.

## 2. Method and limits

**What was read.**

- NVIDIA `auto-ontology` at `6fd52f0`: `README.md`, `docs/architecture.md`, `docs/mcp.md`, `.env.example`, and the docstrings, constants and flags of the modules named in section 4 under `auto_ontology/semantic/` and `auto_ontology/retrieval/text_to_sql/react/`.
- Unity Catalog OSS branch `ontology` at `b71d00c`: `README.md`, `docs/usage/ontology.md`, `api/knowledge-vocabulary.ttl`, `ai/knowledge/` (connectors, `generators/derive_ontology.py`, `generators/catalog_metadata.py`), `examples/knowledge-demo/` (README, eval folder).
- Databricks blog, documentation page and press release, as downloaded text.
- Apache Ossie `core-spec/spec.yaml` at the `osi-0.1.1-rc1` tag and on `main`.
- Knecta code and specs: the paths cited in section 7, `docs/research/data-agent-v2.md`, `docs/specs/DATA_AGENT.md`, `ONTOLOGY.md`, `SEMANTIC-MODELS.md`, `MCP.md`.

**What was not done.**

- Neither product was run. No NVIDIA pipeline was compiled, no Unity server was started, and no question was asked of either. Statements about how a module works come from reading its docstring, constants and flags, not from running it. Where only a docstring was read, the text says "documented".
- The NVIDIA leaderboard ranks (BIRD-Interact, BEAVER) and the Databricks 91% figure are vendor claims. They are not verified here.
- Databricks managed features (OntoRank, Ontology Manager, learned knowledge from queries, dashboards and BI tools, Genie Code authoring) come from the blog and documentation, not from code. The open-source branch does not contain them.
- The Apache Ossie repository itself was not cloned. Its four-layer structure and the rename come from the research brief (README read by the main session). The two `spec.yaml` files were read directly.
- "OKF" appears in the Databricks blog and the Unity README. No source read expands it. It is left unexpanded here.
- Effort sizes in section 9 are estimates: S is about one PR, M is two to four PRs, L is an epic.
- No Knecta benchmark was run for this document.

## 3. Positioning in one table

| | Knecta | NVIDIA Auto Ontology | Databricks Unity Ontology |
|---|---|---|---|
| What it is | Text-to-SQL agent over a Neo4j ontology generated from a warehouse | Open library that drafts an ontology from a warehouse and answers questions with it | A governed store of business knowledge (pages, snippets) inside Unity Catalog, served over MCP |
| Generates the model from the database | Yes (LLM agent) | Yes (LLM pipeline plus SQL profiling) | Only structure from naming rules; no LLM |
| Answers questions with SQL | Yes | Yes | No (Genie does, in the managed product) |
| Overlap with Knecta | n/a | High | Low |
| Licence | Not assessed here | Apache-2.0 | Apache-2.0 (OSS branch, LF AI & Data) |

## 4. NVIDIA Auto Ontology

Repository: `github.com/NVIDIA/auto-ontology`, Apache-2.0, commit `6fd52f0`. Stack: Python, FastAPI, LangChain, Postgres with pgvector, Next.js.

### 4.1 Positioning

The README describes it as an open library that "drafts an ontology from existing context (schemas, metadata, query history), reconciles definitions across systems, and serves it to any agent harness through MCP, CLI, and API". "Auto" covers the first draft. Experts review and certify it.

The README says to judge an ontology by lift: higher accuracy with fewer tool calls and tokens than the same agent without it. It also says that measuring lift needs evals with questions users actually ask and answers a domain expert verified. It shows two badges, "#1 on the BEAVER leaderboard" and "#1 on the BIRD-Interact leaderboard". These are vendor claims, not verified here.

### 4.2 Ontology elements

| Element | What it holds (README table) | Closest Knecta element |
|---|---|---|
| Concept | A term with a description and synonyms | Dataset and Field `ai_context` synonyms in the OSI model |
| Mapping | Column attributes tie a term to tables and columns | Field nodes linked to Dataset nodes |
| Relationship | Joins, including bridge tables: declared keys plus inferred links confirmed against data | `RELATES_TO` edges between Dataset nodes |
| Metric ("SQL attributes") | Reviewed SQL stored under a term | Metric nodes (from OSI metrics) |
| Lineage | Where a definition came from | None |
| Certification | A reviewed flag shown in the UI and in search | Verified queries (a different object: question and SQL pairs) |

### 4.3 Services and stack

| Service | Port | Role |
|---|---|---|
| Next.js web app (Better Auth, Prisma) | 3000 | UI and public API gateway |
| FastAPI backend | 3001 | Text-to-SQL agent, catalog and ontology APIs |
| FastAPI ingestion service | 3002 | Catalog ingest and semantic compilation |
| FastMCP server | 3003 | Read-only MCP tools; an HTTP client of the public API |
| Postgres 17 with pgvector | n/a | Catalog, ontology, vectors |
| HashiCorp Vault | n/a | Optional secrets |
| KumoRFM | n/a | Optional predictions, outside the product |

```mermaid
flowchart LR
  C["Browser, scripts, MCP clients"] --> W["Next.js :3000 (auth, gateway)"]
  W --> B["FastAPI backend :3001 (text-to-SQL, ontology APIs)"]
  W --> I["FastAPI ingestion :3002 (ingest, compile)"]
  M["FastMCP :3003"] --> W
  B --> P[("Postgres 17 + pgvector")]
  I --> P
  B --> D[("Customer warehouse")]
  I --> D
```

Trust boundary, as NVIDIA documents it (`docs/architecture.md`): the backend trusts the identity header `x-auto-ontology-user-id` that the web app forwards, and the ingestion service has no authentication of its own, so ports 3001 and 3002 must stay on a private network. The MCP server holds no database credentials; a session can do what the signed-in person can do (`docs/mcp.md`).

Connectors: PostgreSQL, MySQL, Oracle, Databricks, Snowflake, ClickHouse, Trino, BigQuery, Kyuubi, HeavyDB, Microsoft Fabric, DuckDB, SQLite.

### 4.4 Generation pipeline

All LLM calls in compilation use the `REASONING` model and are capped at `SEMANTIC_LLM_MAX_INFLIGHT` (6) concurrent requests. Source: `docs/architecture.md`.

**Catalog ingest** (`auto_ontology/ingestion_service/ingest.py`)

| Step | Kind | Default |
|---|---|---|
| Extract tables, columns, keys, views, query history | SQL | On |
| Detect PII and tag columns (rules first, LLM for columns the rules cannot decide) | Rules, then LLM | Off |
| Embed tables and columns into pgvector | EMBED | On |

**Per-table pass** (`auto_ontology/semantic/visit_enter.py`, `process_table`, three tables at a time)

| Step | Kind | Default | File |
|---|---|---|---|
| Sample up to 1,000 rows; mark a column unique when at least 95% of sampled values are distinct | SQL | On | `semantic/visit_enter.py` (`_PROFILING_SAMPLE_LIMIT = 1000`, `_UNIQUE_RATIO = 0.95`) |
| Distinct values of low-cardinality columns | SQL | On | `semantic/visit_enter.py` |
| Find columns that are NULL in every sampled row, confirmed with one `COUNT` per 500 columns | SQL | On | `semantic/visit_enter.py` |
| Infer date formats | Rules | On | `semantic/date_format.py` |
| Foreign key candidates and junction tables | LLM, merged with declared keys | On | `semantic/fk_suggester.py` |
| Column descriptions | LLM | On | `semantic/deterministic.py` |
| Name terms with descriptions, synonyms, display names | LLM | On | `semantic/term_extractor.py` |
| Embed terms | EMBED | On | `semantic/embed.py` |
| Derived-metric SQL attributes from a term's columns | LLM and rules | Off | `semantic/sql_attribute_extractor.py` |

**Cross-table pass** (`auto_ontology/semantic/compile.py`, `run_semantic_compilation`)

| Step | Kind | Default | File |
|---|---|---|---|
| Term families: copies of one schema told apart by a name prefix | Rules (plus EMBED to re-index) | On | `semantic/term_families.py` |
| Semantic foreign keys: link each key column to the attribute it references | Declared key, else EMBED search and LLM pick, confirmed by data | On | `semantic/semantic_fk.py` |
| Choose one default join per group of alternative links | LLM, deterministic fallback | On | `semantic/semantic_fk.py` (`select_semantic_fk_join_defaults`) |
| Attach key columns no link was found for | LLM and EMBED | On | `semantic/unmatched_fks.py` |
| Suggest SQL attributes from query history | Parse (rules) and LLM | On | `semantic/sql_attribute_suggester.py` |
| SQL attributes for bridge tables | LLM and RERANK | On | `semantic/bridge_tables.py` |
| One-sentence description of each column attribute | LLM | On | `semantic/attribute_descriptions.py` |

How the main modules work, as documented in their docstrings and constants:

- **`semantic/visit_enter.py` (1,692 lines).** Profiles each table from a live sample (`SELECT * ... LIMIT 1000`). The sample feeds uniqueness, distinct values of low-cardinality columns and the all-NULL test. The per-table LLM steps then run on that evidence: foreign key candidates, column descriptions, term names.
- **`semantic/date_format.py`.** Date columns are kept out of sample-value profiling, but a query must match the stored form: `950324` and `1995-03-24` are the same day with no common predicate. The module tries each candidate format with `datetime.strptime` against every sampled value and reports a format only if it parses all of them. A mixed column yields no claim rather than a wrong one.
- **`semantic/term_families.py` (339 lines).** For each pair of prefixes (`OLD_` and `NEW_`), it looks for mirrored edges (a declared or customer-SQL join in one family whose counterpart exists in the other), then twins (same base name, prefix-stripped column sets overlapping by Jaccard at least 0.8, or 0.5 when the table is an endpoint of a mirrored edge; `*_HIST` tables are never twins), then requires a minimum amount of pair evidence. A confirmed family expands transitively only through tables with the same prefix, so a shared `DIM_DATE` cannot carry it across. Joins never cross a family.
- **`semantic/semantic_fk.py` (1,743 lines).** For a key column with no link: use the declared foreign key if one exists (a self-targeting key is rejected, a reference to another column of the same table is kept as a self-reference). Otherwise search the semantic vector index for attributes whose names and descriptions resemble the column, let the LLM pick one, and confirm by comparing the two columns' ascending distinct values; other hits are tried in distance order. When nothing is confirmed, every key column whose stored values contain the foreign key's values is shortlisted and the LLM picks from that list. Per NVIDIA's architecture document, an inferred link is stored only if joining the two columns returns a row, with a retry that casts both sides to text.
- **`semantic/sql_attribute_suggester.py` (763 lines).** For each term, fetch the queries linked to its tables, extract expressions (filters, aggregations, functions), score them by 3-month usage counters, send the top 10 per term to an LLM that decides which become named SQL attributes, and embed only the new ones. Limit: `docs/architecture.md` states "Usage ranking isn't active yet, so these are the first 10 found, not the most used."
- **`semantic/bridge_tables.py` and `semantic/unmatched_fks.py`.** A table whose columns are all foreign keys is a bridge: the LLM writes a structural join as a SQL attribute and a reranker picks which of the two target terms owns it. Key columns that no link was found for are attached to their table's term, or to a new term when the table is a junction.
- **`semantic/term_extractor.py`.** Names terms only. If naming fails, a placeholder is stored with status `fallback` rather than passed off as the model's proposal.
- **Incremental compilation.** Each compilation only processes tables that have no term, so human edits are kept.
- **Certify.** Marks a term reviewed in the UI and in search. NVIDIA says it "doesn't change how the agent retrieves".
- **Interchange.** Import and export of Ossie YAML through `apache/ossie-converters` (the `nvidia` subdirectory).

### 4.5 Answering loop

Code: `auto_ontology/retrieval/text_to_sql/react/` (`loop.py`, 920 lines). The docstring states the principle: "The model alone decides what to search, what to run and when it is done. The loop only enforces the budget, refuses repeated calls, and turns a submission into an answer once it runs cleanly."

The model starts with no schema and calls tools.

| Tool | What it does | Notes |
|---|---|---|
| `retrieve` | Searches terms, attributes and definitions by pgvector and substring match; returns tables, columns, descriptions, stored values, join paths (via `find_join_path`) and near-copy tables | Calls no LLM. `purpose=information` gives a different rendering for questions about the data itself |
| `run_sql` | Checks table and column names against the catalog first, then runs read-only | Unknown names are answered with the closest real ones (`difflib.get_close_matches`, 3 suggestions) without touching the database. Rejects tables no `retrieve` showed. 100 rows |
| `submit` | Final answer; same checks as `run_sql`, plus the guards in section 4.6 | |
| `grep` | Search a `run_sql` result too long to show (saved as a page) | Off by default (`TEXT_TO_SQL_REACT_GREP`) |
| `ask_user` | Ask a clarifying question | Off by default (`TEXT_TO_SQL_REACT_ASK_USER`) |
| `predict` | KumoRFM forecast or score | Optional, outside the product |

Limits (`react/config.py`): 24 tool calls (`TEXT_TO_SQL_REACT_MAX_TOOL_CALLS`), 10 SQL runs (`..._MAX_SQL_RUNS`), 8,000 characters per observation (`..._MAX_OBSERVATION_CHARS`), 100 result rows, 6 tables per `retrieve`, 25 columns per table. A repeated identical tool call is not run again but still counts against the budget.

Stop conditions (`docs/architecture.md`):

| End | Result |
|---|---|
| `submit` runs cleanly | Answer, SQL, rows |
| `submit` with no SQL, for an information question | Answer in words |
| `predict` runs | Forecast or score |
| Tool budget used up | Refusal; on the last turn only the answering tool is offered |
| No tool call after two nudges | Refusal |
| The model endpoint keeps failing | Refusal |

There is no intent classifier, SQL judge or repair model. The documented design is "the ReAct agent doesn't ask clarifying questions" unless `ask_user` is turned on.

### 4.6 Deterministic answer-time checks

These sit around `submit`. Which are on by default matters: from `react/config.py`, the fan-out check and the empty-result check are on by default; the requirements check and answer synthesis are off by default.

**Empty-result probe** (`react/empty_result.py`, 558 lines; on by default via `TEXT_TO_SQL_REACT_EMPTY_RESULT_CHECK`)

- When a final query with a WHERE or HAVING clause returns no rows, each filter that compares a table's column with a literal is run alone against that table through a probe executor (`db_probe.ProbeExecutor`). At most 4 filters and 12 probes (`_MAX_FILTERS`, `_MAX_PROBES`).
- A filter that matches nothing gets evidence: the stored values equal to the literal as text ignoring case, or a sample of up to 10 values (each clipped to 60 characters), or the stored range for range filters. The query goes back to the model once as a rejected submission.
- It also covers aggregates over no rows (`SUM` returns NULL, `COUNT` returns 0) but holds them back only when a filter matches no row on its own, the shape of a wrong literal. A grouped query that returns only aggregates and no rows gets its own message.
- It happens once per query. The model that sees the evidence and submits the same query again is believed. The episode's last attempt is accepted without probing. When the evidence cannot be gathered, the rejection says so.

**Fan-out check** (`react/fanout.py`, 534 lines; on by default via `TEXT_TO_SQL_REACT_FANOUT_CHECK`)

- Reports an aggregate (`SUM`, `AVG`, `COUNT`) when the query also joins a table that is not among the ones the aggregate reads, and that table's only join column has repeating values, so each row is counted once per match.
- It reports only what profiling proves: the column's sampled `distinct_ratio` is below 1.0 and the column is not a declared single-column key. It leaves alone joins on several columns, derived tables, `COUNT(DISTINCT ...)`, `COUNT(*)`, window aggregates, a `GROUP BY` holding a unique key of the joined table, and a joined table provably narrowed to one row per key by a literal condition.
- A false report costs a turn, not the answer: a given SQL text is refused once and accepted unchanged the second time.

**Question-requirements check** (`react/requirements.py`, 465 lines; off by default, `TEXT_TO_SQL_REACT_REQUIREMENTS_CHECK=true` turns it on)

- One structured-output call, on the first SQL submission of an episode, extracts the question's explicit requirements: filter values, absolute years and dates, relative windows, top-N, distinctness, ordering, named outputs, a share or ratio, a scale ("in thousands"), and quantified conditions ("every", "none", "at least N").
- A requirement is kept only when its phrase is in the question and its value is in its phrase, so the call cannot invent one.
- The check against the SQL is deterministic and lenient: a value or year must appear in some literal, a relative window needs a date function or interval, top-N its number, distinctness a `DISTINCT` or `GROUP BY`, ordering an `ORDER BY`, a share a division or average, "every" or "none" a construct that can express it (`EXISTS`, `HAVING`, `NOT IN`, `EXCEPT`, `IS NULL`). The docstring states the limit: "Showing a requirement is not meeting it; this catches a query that cannot meet it."
- A query missing one is held back once, before it runs. The same query submitted again is accepted.

**Answer-number check** (`react/answer_numbers.py`, 348 lines, and `react/answer_synthesis.py`; off by default, `TEXT_TO_SQL_REACT_ANSWER_SYNTHESIS=true`)

- Checks that the prose answer cites numbers its own rows support. A cited number is supported when, rounded to the precision it is written with or within about 1%, it equals a cell, the row count, a column sum, or (for short results) a difference, ratio or share of cells. Thousands separators, currency signs, K/M/B and percentages are understood.
- It is deliberately narrow because an earlier, stricter version was withdrawn for false positives. It fires only when the rows hold numbers, no cited number is supported and the answer cites none of the rows' own values (an answer describing a different query), or when a cited number is stated only by unverified text such as pre-execution assumptions. The docstring: "this check catches stale prose and does not prove every figure in a passing answer."
- On a hit, the answer is rewritten once by a model that sees only the executed rows; otherwise a deterministic `column = value` fallback is used.

**Name suggestions** (`react/run_sql.py`)

- Before any query runs, unknown tables and columns are reported with up to three closest real names. This is a catalog lookup and `difflib`, with no LLM.

**Information answers** (`react/information.py`, 390 lines)

- A question about the data itself ("what does X mean", "which tables exist") is rendered as terms with descriptions, synonyms, attributes and definitions, or as the full list of tables or terms, and answered in words without SQL. It uses the same searches and database scope as SQL retrieval, with a different rendering. It can be turned off for graded or calculation-only runs.

**Provenance** (`react/provenance.py`, 303 lines)

- `custom_analyses_used` lists each saved analysis `retrieve` showed the model, with the furthest stage that can be established: `retrieved` (shown), `reference` (the SQL reads the same table and keeps every WHERE/HAVING condition), `executed` (the submitted SQL is the analysis, or contains it whole). Each entry has an id and a SHA-256 `fingerprint` of the normalised SQL. The module says `reference` is "a heuristic, not proof the model followed the definition".

**Precision question** (`react/precision.py`, 74 lines): when the caller grades and the user can be asked, a submission returning an average or ratio is sent back once until a question about rounding has been asked. It exists for graded benchmarks and is not a candidate for Knecta.

### 4.7 MCP tools

All tools are read-only and run as the signed-in person (`docs/mcp.md`). The ReAct tools are not MCP tools; `retrieve` covers what the term and table tools expose.

| Tool | Purpose |
|---|---|
| `check_readiness` | Whether this deployment can answer anything; reports every blocker |
| `search_terms` | Find terms |
| `get_term` | One term with its description |
| `get_term_columns` | Columns mapped to a term |
| `get_term_sql_attributes` | SQL attributes of a term |
| `get_sql_attribute` | One SQL attribute |
| `describe_table` | A table |
| `ask_question` | The primary tool: answer, the SQL that ran, and the rows |

README example: when `search_terms "ad spend"` finds no term, the agent tells the user the data has no advertising spend. The MCP document says there is deliberately no tool for browsing databases, schemas or raw columns.

### 4.8 Models

Four roles: `REASONING`, `NON_REASONING`, `EMBED`, `RERANK`. Defaults in `.env.example` point at an NVIDIA-hosted endpoint (`https://integrate.api.nvidia.com/v1`): `nvidia/nemotron-3.5-lightning-30b-a3b` for the reasoning and non-reasoning roles and `nvidia/nemotron-3.5-embed-1b` for embeddings. Any OpenAI-compatible endpoint works. `RERANK` is used only in the bridge-table step; answering does not call it.

### 4.9 Evaluation

A separate repository, `NVIDIA/auto-ontology-eval`, measures lift with and without the ontology on NeMo Gym and supports a team's own questions with gold SQL. Public benchmark standing (BIRD-Interact, BEAVER) is a vendor claim. Not run here.

### 4.10 Agent skills

The repository ships three skills under `skills/`: `nvidia-ontology-setup`, `nvidia-ontology-management`, `nvidia-ontology-query`.

### 4.11 Licence

Apache-2.0 (`LICENSE`, SPDX headers in the files read). Code can be read and ideas ported freely; copying code into Knecta would need its notice kept. Porting techniques, as proposed here, copies no code.

### 4.12 Weaknesses

| Weakness | Evidence |
|---|---|
| Model-driven navigation: the model chooses tools, up to 24 calls and 10 SQL runs, so cost and latency are unbounded within that budget | `react/config.py`, `docs/architecture.md` |
| Weak internal trust boundary: header-based identity, unauthenticated ingestion service | `docs/architecture.md` (self-documented) |
| Two of its best guards are off by default (requirements check, answer synthesis) | `react/config.py` |
| Usage ranking in query-history mining is not active | `docs/architecture.md` |
| Certification does not change retrieval | `docs/architecture.md` |
| No clarifying questions by default | `docs/architecture.md` |
| Inferred joins depend on an LLM pick, then data confirmation | `semantic/semantic_fk.py` |
| Large, hard-to-review modules (`semantic_fk.py` 1,743 lines, `visit_enter.py` 1,692 lines, `prompts.py` 1,460 lines) | line counts |
| Everything runs on Postgres/pgvector; no graph store; no join resolver that the agent cannot override | architecture |

## 5. Databricks Unity Ontology

### 5.1 Announcement facts

Announced 2026-12-16. Genie Ontology was renamed Unity Ontology and is built into Unity Catalog. Short quotes from the blog (reference 3):

- "Today, we are releasing an initial open-source implementation of Unity Ontology on a branch in Unity Catalog OSS."
- The release includes "Core ontology data model and APIs: Domains, Pages (with full CRUD APIs) and a streamlined model for Ontology Snippets", a "Bulk ingestion API", "Ontology MCP" and "Ontology Manager UI: A lightweight UI".
- "We did not release Unity Ontology as a standalone project, and that is deliberate." The stated reason is that an ontology apart from the catalog recreates "context governed separately from data".
- On standards: "import and export using open standards and formats, including RDF, OWL, OKF and Ossie (coming soon)".
- Accuracy (vendor claim, no methodology): Genie with Genie Ontology "answered 91% of business questions correctly in an enterprise benchmark built with Turing, versus 45% and 58% for two leading frontier agents, while using less than half the tokens".

### 5.2 Open source and managed-only

| Capability | Open source (`ontology` branch) | Managed Databricks only |
|---|---|---|
| Domains, pages, typed pages, snippets, CRUD APIs | Yes | Yes (plus subdomains) |
| Bulk ingestion API and connectors (`markdown_folder`, `csv_glossary`, `rdf`) | Yes | Yes |
| MCP endpoint, five tools | Yes | Yes (documented tools page) |
| Ontology Manager UI | Lightweight | Generally available, with domain view, agent-assisted authoring (Genie Code), draft review queue, health metrics, insights and recommendations, source management |
| Learned knowledge from metric views, dashboards, SQL query history (including dbt runs), Power BI | No | Yes |
| OntoRank authority score | No | Yes |
| Metric Views and certification as modeled knowledge | No | Yes |
| Unity Search, Unity Gateway, `/api/2.0/knowledge/pages` Ontology Management API | No | Yes |
| RDF and OWL import and export | Yes | Yes |
| Ossie and OKF import and export | Planned | "coming soon" |

The managed column is from the blog and documentation, not code.

### 5.3 Data model

Source: `docs/usage/ontology.md` and `api/knowledge-vocabulary.ttl` at `b71d00c`.

| Object | What it is | Rules |
|---|---|---|
| Domain | A business area, the knowledge container. Has an ID and a tag key | Flat in the OSS branch (the managed product has subdomains). An asset belongs to a domain when it carries a tag with the domain's tag key (value does not matter; a tag on a schema counts for its tables). A table can be in several domains |
| Page ("modeled knowledge, the gold layer") | A governed definition of one business concept: title, description, Markdown body, synonyms, owners | State `DRAFT` or `PUBLISHED`. Any signed-in user can write a draft they own; curators (`MODIFY` or `MANAGE` on the domain) publish |
| Typed page | A page in formal-ontology shape | **Class** maps to a table; **Property** maps to a column; **Relationship** links two classes with a cardinality (`MANY_TO_ONE`, `ONE_TO_MANY`, `ONE_TO_ONE`, `MANY_TO_MANY`) |
| Snippet ("learned knowledge, the bronze layer") | Short knowledge a connector reads from a wiki, glossary or Markdown folder | Never edited by hand. Title, body, synonyms, links to tables or URLs |

Vocabulary (`api/knowledge-vocabulary.ttl`): `uc:mapsTo`, `uc:mapsToColumn`, `uc:cardinality`, `uc:state`, `uc:pageType`, link categories `SourceLink`, `RelatedAssets`, `DataMapping`, `ChildOf`, `EquivalentTo`, `Replaces`, `ChildRelationshipOf`, `EquivalentRelationship`.

The demo shows what a page is for: the *Churn* page body reads "Measured on the first of each month against the last order date; test accounts are excluded." with the synonym *attrition*; a wiki snippet "Amounts in cents" states that amount columns hold integer cents. Neither fact exists in any table schema.

### 5.4 Knowledge flow

```mermaid
flowchart LR
  W["Wiki, glossary, Markdown folder"] -->|connector and sync| S["Snippets (learned)"]
  S -->|admin promotes by hand| D["Draft page"]
  F["RDF or OWL file"] -->|import| D
  D -->|curator publishes| P["Published page (modeled)"]
  P -->|export| T["Turtle, with OWL for typed pages"]
  S -->|search| A["Agents and readers"]
  P -->|search and read| A
```

Automatic promotion of snippets to pages is "planned". Agents are told to prefer a published page when a snippet disagrees.

### 5.5 Access rules

| Object | Who can read |
|---|---|
| Domain | Anyone, except a draft domain (metastore admins only) |
| Published page | Any signed-in user who can see its domain. A page is not hidden by table permissions |
| Draft page | Its owner, the domain's curators, metastore admins |
| Links on a page | Filtered per reader: a table link is hidden from a reader who cannot read the table; a URL link always shows |
| Snippet | Only metastore admins directly. Through MCP search, only a caller who can read every table the snippet links. A snippet with no table links shows to any signed-in user |
| Sources, syncs, export | Metastore admins |
| Agents | Every MCP tool runs as the caller. "No tool changes or publishes an existing page" |

With authorization off (the default for the demo) every call is allowed.

### 5.6 MCP tools

Endpoint `/api/2.1/unity-catalog/mcp/ontology`, Streamable HTTP, bearer token.

| Tool | What it does |
|---|---|
| `ontology_search` | Keyword search over pages and snippets for the caller. One to three keywords, and every keyword must match |
| `ontology_get_asset_info` | Reads a catalog asset (a table with its columns, or a catalog or schema with children, tags, domains) or a page's full body and links |
| `ontology_list_domains` | Domains the caller can see |
| `ontology_create_page` | Saves a draft page; never publishes |
| `ontology_submit_feedback` | Records which results helped; the server logs it and stores nothing |

The tool descriptions ask agents to prefer published pages when sources disagree, to cite what they use, and to send feedback once. The documented worked session: search `churn`, read the page, search `test account`, find the property mapped to `is_test`, search `orders customers` for the join snippet, write SQL with the agent's own SQL tool, send feedback, and save a draft page if the user states a rule the ontology lacks.

### 5.7 The derive-ontology generator

`ai/knowledge/src/unitycatalog/knowledge/generators/derive_ontology.py`, 528 lines. It derives typed pages from catalog tables and column naming conventions and imports them through the pages API as Turtle (class per table, property per column, relationship per key-like column).

- **Rules only.** No LLM and no data profiling.
- **Class naming.** Table name singularised with an irregular-word table (`people`, `children`, `analyses`, `indices`, ...) and suffix rules.
- **Type mapping.** Catalog type to XSD (`BOOLEAN` to `boolean`, `INT`/`LONG` to `integer`, `DECIMAL` to `decimal`, `TIMESTAMP` to `dateTime`, `STRING` to `string`, and so on).
- **Keys.** A primary key is a column named `id` or `<singular>_id`. A foreign key is a column ending in `_id` (longer than 3 characters, not the primary key) whose prefix matches a table name; each becomes a `MANY_TO_ONE` relationship (`foreign_key_target`, `derive`).
- **Refusals and flags.** It refuses the evaluation catalog, reports name collisions with existing pages, and supports `--dry-run`, `--publish`, `--schema`, `--domain` and `--emit-ttl`.

A second generator, `generators/catalog_metadata.py` (639 lines), was not in the research brief. It creates one snippet per table or view comment, per column comment, and per metric-view measure (with the measure's SQL expression in a fenced block), links each to its source table and to the tables its SQL depends on, and returns `UNCHANGED` when run again over unchanged metadata.

### 5.8 Connectors and the sync fail-safe

| Connector | File | What it does |
|---|---|---|
| `markdown_folder` | `connectors/markdown_folder.py` (480 lines) | Each `##` section of a Markdown file becomes a snippet; TOML front matter sets title, tables and synonyms; `base_url` links back to the page |
| `csv_glossary` | `connectors/csv_glossary.py` (132 lines) | One snippet per glossary row |
| `rdf` | `connectors/rdf.py` (2,085 lines) | Imports Turtle, N-Triples, RDF/XML or JSON-LD. OWL classes and properties become typed pages; SKOS concepts become default pages; new pages are drafts unless `--publish` |
| `template.py` | `connectors/template.py` | Starting point for a custom connector (`CONTRIBUTING-connectors.md`) |

Sync semantics: a sync replaces everything the source sent before, and an item the source stops sending is removed. **Fail-safe:** a sync that would remove more than 10 of a source's snippets and more than 75% of them is refused (a 400 `FAILED_PRECONDITION`) unless `--force` is passed; the server settings include `server.knowledge.fail-safe-share`. Snippets created from external knowledge sources in the managed product are visible to all users in the account regardless of their access in the source tool (documentation); that is the opposite of the OSS snippet rule and worth remembering.

### 5.9 Standards

RDF and OWL import (Turtle, N-Triples, RDF/XML, JSON-LD) and Turtle/OWL export work in the branch today. Apache Ossie and OKF are "planned" in the README and "coming soon" in the blog. OKF is not expanded by any source read.

### 5.10 Managed features

From the blog and documentation (reference 3 and 4); none is in the OSS code.

- **Learned knowledge** is built automatically from metric views, dashboards and SQL query history, including queries run by external tools such as dbt, and from external BI tools such as Power BI. Examples of snippets: metric definitions, authoritative sources, business rules.
- **OntoRank** gives each snippet "an authority score based on where it was generated from, how often it is used, and how fresh it is". It resolves conflicts using certification, popularity and author; modeled knowledge, certified assets and curated Genie Agents "generally rank above learned knowledge". If a conflict cannot be resolved "an agent might ask you for clarification".
- **Ontology Manager** (generally available): domain view, agent-assisted authoring with Genie Code, a draft review queue, health metrics, insights and recommendations, source management.
- **Permissions:** snippets are gated by Unity Catalog permissions; a user who cannot access a dashboard cannot see snippets derived from it.
- **Limitation:** snippets do not support customer-managed keys.

### 5.11 Accuracy claim and the community test

Databricks' own figure is 91% versus 45% and 58% (section 5.1). It is a vendor claim with no published method or dataset.

An unofficial community test (reference 8, OSS branch commit `b71d00c`, 8 questions, 1 run each, Nepali and English) gives a small, different picture:

| Setup | Correct (two models) |
|---|---|
| No ontology | 3/8 and 2/8 |
| Auto-derived ontology only | 3/8 and 3/8 |
| With 11 curated rule pages | 5/8 and 6/8 |
| All rules pasted in the prompt | 8/8 and 8/8 |

Reading, with the caveat that 8 questions and one run prove little: auto-derived structure added almost nothing; curated rules helped; pasting every rule in the prompt beat retrieval over those rules. That points at keyword search as the weak link, and at curated rules as the valuable content. It is evidence for building a rule store, and for retrieving it better than keyword search.

The demo's own eval (`examples/knowledge-demo/eval/run_eval.py`, `questions.toml`) has eight questions and three arms (`baseline`, `knowledge`, `knowledge-nohint`), with a read-only DuckDB SQL tool. No published results were read.

### 5.12 Weaknesses

| Weakness | Evidence |
|---|---|
| Prototype ("coming in 1.0"); not a standalone project by design | README, blog |
| No SQL generation or question answering in the open-source part | `docs/usage/ontology.md` |
| Search is keyword only; 1 to 3 keywords and all must match | MCP tool table, community test |
| Auto-derived ontology is rules on names only; no profiling, no value checks | `derive_ontology.py` |
| Feedback is logged and stores nothing in OSS | MCP tool table |
| The most useful features (learned knowledge, OntoRank, authoring) are managed only | blog, docs |
| Snippets are not editable; promotion to pages is manual | `docs/usage/ontology.md` |
| Needs Unity Catalog's server and permission model | architecture |

## 6. Apache Ossie

**Rename.** `github.com/apache/ossie` (incubating): "Apache Ossie was formerly known as Open Semantic Interchange (OSI)." Both vendors point at it as the interchange format (Databricks "coming soon", NVIDIA through `apache/ossie-converters`).

**Four layers** (from the README, per the research brief; not re-read for this document): (1) Model Definition with a portable SQL expression subset; (2) Relational Query Interface (draft); (3) Wide Table Query Interface (draft: a query names dimensions, metrics and a filter, and the engine chooses the joins); (4) Ontology (`ontology/ontology.md`, `ontology.json`, `mapping.json`: concepts and mappings).

**Releases.** The only release tag is `osi-0.1.1-rc1` (spec `version: 0.1.1`). `main` is `0.3.0.dev0`, marked "DRAFT version - in development, schema may change before 0.3.0 is released".

**0.1.1 versus 0.3.0.dev0** (read from the two `spec.yaml` files):

| | 0.1.1 (tag `osi-0.1.1-rc1`) | 0.3.0.dev0 (`main`) |
|---|---|---|
| Root | `semantic_model:` array wrapper | No `semantic_model` wrapper; `name`, `description`, `ai_context`, `datasets`, `relationships`, `metrics` at top level |
| Data types | No enum in the file read | `datatypes` enum: String, Integer, Decimal, Float, Boolean, Date, Time, DateTime, DateTimeTz, Opaque |
| Cardinality | Not present in the file read | `cardinalities` enum: ManyToOne (default), OneToOne, OneToMany |
| Portable SQL | `dialects` list | Top-level `sql` in the portable form `OSSIE_SQL_2026`; `nonportable_dialects` and `nonportable_extensions` |
| Other additions | | `display_name`, `default_aggregation`, `hidden` and similar field options (named in the research brief) |
| Schema file | `core-spec/osi-schema.json` at the tag | Renamed `ossie-schema.json`; a fetch of `tag-ossie-schema.json` returned a 14-byte error body, consistent with the file not existing at the tag |

**Converters.** `apache/ossie-converters` covers dbt, GoodData, Polaris, Salesforce and NVIDIA (per the brief).

**What it means for Knecta.**

- Knecta's output format is the 0.1.x `semantic_model` root. `structural-validator.ts` requires it (`semanticModel.semantic_model` must be a non-empty array), and `apps/api/src/semantic-models/agent/osi/` embeds the spec in prompts.
- Knecta is well placed: it uses the only released format, and the converters and both vendors target it.
- Moving to 0.3 is a model-format migration (root, data types, cardinality, SQL form), not a URL change. It must be a deliberate epic after 0.3 is released, with a migration for stored models in `semantic_models`.
- Layer 4 (ontology: concepts and mappings) overlaps with Knecta's Neo4j graph and with Unity's typed pages. It is the natural export target for the business knowledge layer in section 9, group C and D.

**The #163 bug.** `osi-spec.service.ts` fetched `osi-schema.json` from the old `open-semantic-interchange/OSI` repository path on `main` (a 404 after the rename) and `spec.yaml` from `main`, which is now the 0.3 draft and contradicts `structural-validator.ts`. The fix pins both URLs to tag `osi-0.1.1-rc1` in `apache/ossie` (`OSI_SPEC_TAG`, `OSI_SPEC_BASE_URL` in `osi-spec.service.ts`) and records the reason in `docs/specs/SEMANTIC-MODELS.md`.

## 7. Knecta today

Verified against the code at commit `4e355fa` plus the #163 fix.

| Area | What exists | Where |
|---|---|---|
| Semantic model generation | LangGraph agent with nodes `discover-and-generate`, `discover-relationships`, `generate-relationships`, `assemble-model`, `validate-model`, `persist-model`. Output is an OSI 0.1.x model with `ai_context` synonyms | `apps/api/src/semantic-models/agent/nodes/`, `agent/graph.ts` |
| Relationship discovery | Declared foreign keys are always `high`. Inferred candidates get confidence from a value-overlap ratio: above 0.8 `high`, at least 0.5 `medium`, at least 0.2 `low`, otherwise `rejected` | `apps/api/src/semantic-models/agent/nodes/discover-relationships.ts` (`assignConfidence`); overlap from `DiscoveryService.getColumnValueOverlap` (sample size 1,000 by default) |
| Ontology store | Neo4j graph: `Dataset`, `Field`, `Metric` nodes and `RELATES_TO` edges; graph view; RDF Turtle export; rebuild | `apps/api/src/ontologies/neo-ontology.service.ts`, `ontologies/utils/rdf-exporter.util.ts`, `docs/specs/ONTOLOGY.md` |
| Grounding | Grounding service builds a context pack (lexical and vector fusion, trimming) from datasets, joins and metrics | `apps/api/src/ontologies/grounding/` (`grounding.service.ts`, `fusion.ts`, `lexical.ts`, `trim.ts`) |
| Join resolution | Deterministic join path resolver; `checkAllQueryJoins` enforces that every join in generated SQL is a declared relationship | `apps/api/src/ontologies/join-paths/`, `data-agent/agent/utils/join-check.ts` |
| Pipeline | Router and fast path (2 LLM calls at p50), planner, grounding, SQL builder, executor, verifier, explainer; per-phase models; streaming; LLM traces | `apps/api/src/data-agent/agent/graph.ts`, `agent/nodes/` |
| Cannot answer (dataset level) | When a plan step names no dataset of the ontology, or datasets are not connected, the graph ends with a `cannotAnswer` artifact and a reason | `data-agent/agent/nodes/grounding.node.ts` (`cannotAnswerFromSteps`), `graph.ts` |
| Fan-out guard | Classifies a step as `safe`, `fan_out` or `multi_fact` from relationship cardinality before SQL is written | `data-agent/agent/utils/fan-out.ts` |
| Value index | Distinct values of low-cardinality text fields, with deny patterns | `apps/api/src/ontologies/value-index/`, `settings.schema.ts` (`denyPatterns`) |
| Verified queries | Approved question and SQL pairs; created only by a signed-in user with `ontologies:write` | `apps/api/src/ontologies/verified-queries/`, `apps/api/test/architecture/verified-queries.spec.ts` |
| Read-only execution | `validateReadOnly`, dry run, at most one repair | `data-agent/agent/utils/validated-query.ts` |
| Caveats | Fallbacks and inconclusive checks are recorded and shown | `data-agent/agent/utils/result-caveats.ts` |
| Empty results | `verification/checks.ts` records "The query returned no rows." as a finding; no filter probing | `data-agent/agent/verification/checks.ts` |
| Preferences | Per-user preferences with an `auto_capture_mode` (`auto` or `ask`) | `data-agent/agent/agent.service.ts` |
| MCP | OAuth 2.1, scopes; tools `list_ontologies`, `get_ontology`, `get_dataset_schema`, `ask_question` (can return `status: "clarification_needed"`) | `apps/api/src/mcp/`, `docs/specs/MCP.md` |
| Benchmark | 83 questions in 12 categories (the built-in `knecta-fixture` suite) | `apps/api/src/benchmarks/packs/knecta-fixture/`, runner in `apps/api/test/benchmark/`, `docs/TESTING.md` |

Benchmark figures (`docs/research/data-agent-v2.md`): accuracy 71.1% (54/76) to 86.8% (66/76); total time p50 54.4 s to 6.9 s; LLM calls p50 7 to 2. Every category reached 100% except `ambiguous_join` (baseline 75.0%, final 62.5%) and `cannot_answer` (baseline 14.3%, final 0.0%). Open follow-ups: #146, #147, #148.

**Not present in Knecta** (checked against the directories above): query-history ingestion; PII tagging of catalog metadata (only value-index deny patterns); a store for business rules, definitions or glossary pages; draft and publish beyond verified queries; domains; RDF/OWL import; export of the Ossie ontology layer; term families; answers to metadata questions without SQL; a filter probe or requirements check at answer time.

## 8. Three-way comparison

| Capability | Knecta | NVIDIA Auto Ontology | Databricks Unity Ontology |
|---|---|---|---|
| Generate the model from the database | LLM agent; joins scored by value overlap | LLM pipeline; joins proven by a join returning a row | OSS: naming rules only (`derive_ontology.py`) |
| Text-to-SQL agent | Fixed pipeline with fast path | ReAct loop, model picks tools | None in OSS (Genie in the managed product) |
| Join selection at answer time | Deterministic resolver, enforced (`checkAllQueryJoins`) | Model reads join paths from `retrieve`; tables must have been retrieved | n/a |
| Fan-out protection | Cardinality-based, before SQL is written | Profile-based, on the final SQL | n/a |
| Metrics | OSI metrics as `Metric` nodes | SQL attributes, also mined from query history | Metric Views (managed); none in OSS |
| Value lookup | Value index | Distinct-value probing plus empty-result probe | None |
| Business rules and glossary as governed content | None | Partial: glossary definitions, custom prompts, certified terms | Core feature (pages) |
| Human review | Verified queries | Certify flag | Draft and publish on every page; curators per domain |
| Learning from usage | None (preference auto-capture only) | Query history to SQL attributes (first 10 found, not ranked) | Managed: snippets from queries, dashboards, BI; OSS: connectors only |
| Ingest documents and wikis | None | None | Connectors and a bulk ingestion API |
| Refusal when data does not exist | Dataset-level `cannotAnswer`; concept-level gap (#146) | Missing-term answer through MCP search; documented refusal on tool budget | n/a |
| Clarifying questions | Yes (router and planner) | No by default (`ask_user` off) | n/a |
| Metadata questions without SQL | No | Yes (`purpose=information`) | n/a (search tools) |
| MCP | 4 tools including `ask_question`, OAuth scopes | 8 read-only tools including `ask_question` | 5 tools including draft page and feedback, no SQL |
| Permissions on knowledge | Ontology-level RBAC | User identity forwarded; weak internal boundary | Per-reader link filtering tied to table grants |
| Standards | OSI 0.1.x model, RDF export | Ossie YAML import and export | RDF and OWL now; Ossie and OKF planned |
| Evaluation | 83-question harness, per category | Separate eval repo; public leaderboards (vendor claim) | Demo eval with and without ontology (8 questions) |
| Stack | NestJS and TypeScript, Postgres, Neo4j | Python, FastAPI, Postgres with pgvector | Java server, Python tooling |
| Overlap with Knecta | n/a | High | Low |
| Licence | n/a | Apache-2.0 | Apache-2.0 (OSS branch) |

## 9. What Knecta can apply

Effort: S about one PR, M two to four PRs, L an epic. Risk: what could go wrong if built badly. Rules referred to are the Data Agent rules in `AGENTS.md`.

### 9.1 Group A: answer-time guards (from NVIDIA), proposed epic DA3

| # | Idea | Source | Knecta gap it closes | How it fits Knecta (service or node; rule to respect) | Effort | Risk |
|---|---|---|---|---|---|---|
| 1 | Missing-term refusal: detect question concepts that have no ontology term and route to `cannotAnswer` in code | NVIDIA: `search_terms "ad spend"` README example; `react/information.py` | `cannot_answer` 0.0% (baseline 14.3%); #146. Today `cannotAnswerFromSteps` (`grounding.node.ts`) only fires when a plan names no ontology dataset | Grounding node after `GroundingService.buildContextPack`: a concept with no lexical or vector hit above a threshold becomes `cannotAnswer` with a reason. Rules: never fabricate; no fallback that answers a different question; "nothing fails silently" | S to M | False refusals on valid questions (must not drop other categories) |
| 2 | Empty-result filter probe | NVIDIA: `react/empty_result.py` | Zero rows is only recorded as a finding in `verification/checks.ts` | New check after execution in the verifier or `validate` path: run each literal filter alone, offer value-index candidates, send the query back once. Probes must go through `runValidatedQuery`. Value-index values are never logged | S to M | Extra warehouse load; value leakage in logs or traces; extra latency on the fast path |
| 3 | Question-requirements check | NVIDIA: `react/requirements.py` | Dropped conditions; gives a handle on ambiguity (#147, `ambiguous_join` 62.5%) | Extract requirements in the router output or only on the analytical tier, then a deterministic lenient check on the SQL. Rules: record the outcome in message metadata; a check that cannot run is `inconclusive` | M | One extra structured call; must not lengthen the 2-call fast path; false alarms cost a turn |
| 4 | Answer-number check on Explainer prose | NVIDIA: `react/answer_numbers.py` | Prose numbers are unchecked | After the Explainer node: deterministic check that cited numbers are supported by the rows; one rewrite, else a row-based fallback. Rule: "nothing fails silently" (show a caveat) | S | False positives; keep it as narrow as NVIDIA's |
| 5 | Closest-name suggestions on unknown table or column, in the single repair pass | NVIDIA: `react/run_sql.py` (`_suggest`) | Repair prompt does not get suggestions | Dry-run failure path in `validated-query.ts`: add up to three closest ontology names to the repair prompt. Rule: at most one repair; read-only path unchanged | S | Low |
| 6 | Metadata questions answered from the graph without SQL | NVIDIA: `react/information.py` | "What does X mean?" starts a SQL pipeline | Router tier `information`: answer from the context pack (descriptions, synonyms, metrics). Rule: no LLM navigates the ontology, so use the grounding service only | S to M | Router misroutes a data question |

### 9.2 Group B: semantic-model generation quality (from NVIDIA)

| # | Idea | Source | Knecta gap it closes | How it fits | Effort | Risk |
|---|---|---|---|---|---|---|
| 7 | Prove an inferred join by running it (a row returns; retry with both sides cast to text) before storing | NVIDIA: `semantic/semantic_fk.py` | Inferred joins are scored by overlap on a 1,000-value sample (`discover-relationships.ts`), not proven | `discover-relationships` node, after overlap: run a limited join through the discovery driver; cast retry per dialect. Rule: the join must stay a declared relationship | S | Warehouse cost on large tables; needs a `LIMIT` and a timeout |
| 8 | Term and table families so joins never cross copies | NVIDIA: `semantic/term_families.py` | No handling of `OLD_` and `NEW_` copies | `discover-relationships` and `generate-relationships`: detect prefix families (Jaccard 0.8 or 0.5 with mirrored edges), block cross-family inferred joins | M | Over-grouping on legitimate prefixes |
| 9 | Query-history mining for metric candidates, saved as drafts for human approval | NVIDIA: `semantic/sql_attribute_suggester.py` (rank not active in NVIDIA either) | No metrics learned from usage | New ingest step per connector (history access differs per warehouse), a TypeScript SQL parser, drafts only. Rule: a human approves; same principle as verified queries | L | Per-connector history access; parser coverage; sensitive SQL text in storage |
| 10 | Catalog PII tagging, rules first | NVIDIA: `pii_detection/` (off by default) | Only value-index deny patterns exist | Tag fields in the semantic model; value index and prompts honour tags. Rule: value-index values never logged | M | False negatives give false comfort |
| 11 | Date-format inference by rules; all-NULL column detection | NVIDIA: `semantic/date_format.py`, `visit_enter.py` | Text dates stored as `950324` give SQL that runs and returns nothing | `discover-and-generate`: record format in `ai_context`; SQL builder prompt shows it | S | Low |
| 12 | Incremental recompilation that keeps human edits | NVIDIA: compile only tables without a term | Rebuild regenerates the graph (`POST /api/ontologies/:id/rebuild` keeps chats and preferences but not model edits) | Semantic model regeneration per table, keyed on dataset | M | Merge conflicts between edits and regenerated text |

### 9.3 Group C: business knowledge layer (from Unity Ontology), proposed epic KB

| # | Idea | Source | Knecta gap it closes | How it fits | Effort | Risk |
|---|---|---|---|---|---|---|
| 13 | Knowledge pages attached to an ontology: definition, rule, synonyms, links to datasets, fields and metrics; retrieved by the grounding service into the context pack | Unity: pages, typed pages (`docs/usage/ontology.md`) | No place for rules no schema holds (gap 1) | New Postgres tables (`ontology_knowledge_pages` is a placeholder name) and a lexical plus vector retrieval path in `apps/api/src/ontologies/grounding/`; pages reach the SQL builder only through the context pack. Rule: no LLM call lists or explores pages | L | Context-pack token budget (`dataAgent.grounding.schemaTokenBudget`); stale rules; benchmark regression from noisy pages |
| 14 | Draft and publish; an agent may draft through MCP but never publishes | Unity: `ontology_create_page`; "No tool changes or publishes an existing page" | No draft or publish beyond verified queries | Page state `draft` or `published`; `ontologies:write` publishes; extend `apps/api/test/architecture/` with a spec like `verified-queries.spec.ts`. New MCP tool needs a scope, annotations and an audit entry | M | Spam drafts; an MCP path that bypasses the user |
| 15 | Authority ranking in the context pack: verified and curated above generated; then usage and freshness | Unity (managed): OntoRank | Context pack treats all items alike | Ranking in `grounding/fusion.ts` and `trim.ts`. Rule: ranking is deterministic and logged by id | M | Hidden ranking surprises; tune with the benchmark |
| 16 | Usage feedback and knowledge-gap report from `cannotAnswer` and clarification logs and context-pack item usage | Unity: `ontology_submit_feedback`, Manager insights (managed) | No learning from usage (gap 4) | Aggregate message metadata (no question text stored in audit; use ids and counts). Rule: never log question text in audit | M | Privacy of question text |
| 17 | Domains to scope retrieval in large ontologies | Unity: domains and tag keys | No scoping as ontologies grow (gap 7) | Optional domain property on datasets and pages; filter in grounding | M | Premature at about 1,000 nodes (`data-agent-v2.md`) |
| 18 | Connectors for glossary CSV and Markdown, with the 75% delete fail-safe | Unity: `csv_glossary`, `markdown_folder`, sync fail-safe | No way to bring rules in from wikis | Import endpoint that creates draft pages, never published automatically; refuse a sync that removes more than 10 items and more than 75% of a source's | M | Bulk import floods the review queue |

### 9.4 Group D: interoperability

| # | Idea | Source | Knecta gap it closes | How it fits | Effort | Risk |
|---|---|---|---|---|---|---|
| 19 | Ossie import and export, including the ontology layer; migration path from 0.1.x to 0.3 when released | Ossie spec; `apache/ossie-converters` | Spec drift (#163); no import of external models | Semantic models service: converter module with a version switch; keep pinned releases. Rule: do not follow `main` | M to L | Spec changes before 0.3 release |
| 20 | RDF and OWL import and export, aligned to OWL classes and properties with table and column mappings so a Knecta ontology loads into Unity Catalog and back | Unity: `knowledge-vocabulary.ttl`, `connectors/rdf.py` | Export exists but is not aligned to a standard vocabulary; no import | Extend `ontologies/utils/rdf-exporter.util.ts`; add an importer creating draft pages (group C). Rule: imports are drafts | M | Vocabulary may change before Unity 1.0 |

### 9.5 Implementation sketches for the top six

Ideas are ordered by the recommended build order (section 12): 1, 2, 3, 4 in epic DA3, then 13 and 7. For every sketch the benchmark gate is the one in `AGENTS.md`: run `npm run benchmark:data-agent -- --runs 1` (or the affected categories), state accuracy by category, LLM calls and latency in the PR, and no category below the last accepted run without explanation. Reference: the final run at `apps/api/test/benchmark/reports/da2-13-fast-path-on/`.

**Idea 1: missing-term refusal**

- *Scope.* After grounding, compare the question's key concepts (nouns the planner extracts) with the context pack. A concept with no term, synonym or value-index hit becomes a `cannotAnswer` that names the missing concept. Includes the work already described in #146.
- *Where.* `apps/api/src/data-agent/agent/nodes/grounding.node.ts` (next to `cannotAnswerFromSteps`), `utils/result-caveats.ts`, `docs/specs/DATA_AGENT.md`.
- *Acceptance criteria.*
  - A question about a concept absent from the ontology returns `cannotAnswer` with the concept named and no SQL run (unit test on the grounding node).
  - A question using a synonym of an existing term is not refused (unit test).
  - The refusal is recorded in message metadata and shown as a caveat (test on `result-caveats.ts`).
  - Typecheck and tests pass; `DATA_AGENT.md` updated.
- *Benchmark gate.* `cannot_answer` above 0.0% and at least baseline 14.3%; no other category below its final-run value; LLM calls p50 stays at 2.

**Idea 2: empty-result filter probe**

- *Scope.* When a filtered query returns zero rows, run each literal filter alone (at most 4 filters), collect stored-value candidates (from the value index when the field is indexed), and send the query back once to the repair pass with the evidence, or mark it `inconclusive`.
- *Where.* `data-agent/agent/verification/checks.ts`, `data-agent/agent/nodes/verifier.node.ts` or `validate.node.ts`, `utils/validated-query.ts` (probes use `runValidatedQuery`).
- *Acceptance criteria.*
  - A query with a literal that does not match the stored form (for example `'1'` versus integer 1) is retried once with the evidence (unit test with a fake warehouse).
  - Probe SQL passes `validateReadOnly` and a dry run (test).
  - No probe value appears in logs or audit entries (test on logger output).
  - A filter that matches rows alone is accepted without retry, and a genuine empty answer is reported, not hidden.
  - Typecheck and tests pass.
- *Benchmark gate.* `filter_literal` stays at 100%; LLM calls p50 stays at 2 for non-empty results.

**Idea 3: question-requirements check**

- *Scope.* Extract explicit requirements (filter values, years, top-N, ordering, ratio, "every") from the question, keep only those whose phrase is in the question, and check the SQL deterministically and leniently. Hold back once.
- *Where.* New `data-agent/agent/utils/question-requirements.ts` called from the router output (so it adds no call on the fast path) or only on the analytical tier; `result-caveats.ts`.
- *Acceptance criteria.*
  - A requirement not in the question text is dropped (unit test).
  - A query missing a stated top-N or year is sent back once; the same query again is accepted (test).
  - Fast-path questions make no additional LLM call (graph test with a call counter).
  - Typecheck and tests pass.
- *Benchmark gate.* `ambiguous_join` at least baseline 75.0%; `time` and `follow_up` stay at 100%; LLM calls p50 stays at 2. Relates to #147.

**Idea 4: answer-number check**

- *Scope.* After the Explainer, check that cited numbers are supported by the rows (rounded to written precision or within about 1%, row count, column sums, short-result differences and ratios). On a miss, rewrite once; else fall back to a row-based sentence and add a caveat.
- *Where.* `data-agent/agent/nodes/explainer.node.ts`, a new `utils/answer-numbers.ts`.
- *Acceptance criteria.*
  - An answer citing numbers none of its rows support is flagged; an answer citing its rows plus an extra figure passes (unit tests mirroring NVIDIA's documented trade).
  - Years, dates, numbers in the question and small integers are ignored.
  - Typecheck and tests pass.
- *Benchmark gate.* No category below its final-run value; time to first text p50 not worse than 5.5 s.

**Idea 13: knowledge pages**

- *Scope.* Design first, as its own document under `docs/specs/`. Pages belong to one ontology; fields: title, description, Markdown body, synonyms, links to datasets, fields and metrics, state (`draft`, `published`). Retrieval joins the grounding service's lexical and vector search; selected pages enter the context pack under a token budget and are labelled in the prompt as business rules.
- *Where.* New Prisma migration (use `database-dev`), new module under `apps/api/src/ontologies/`, `grounding/grounding.service.ts`, `fusion.ts`, `trim.ts`, SQL builder and Explainer prompts, `docs/specs/DATA_AGENT.md`, `ONTOLOGY.md`, `docs/API.md`.
- *Acceptance criteria.*
  - A published page about "test accounts are excluded" reaches the SQL builder prompt for a churn question and a draft page does not (grounding test).
  - A page cannot be created, published or edited by any agent node, tool or MCP call without a signed-in user with `ontologies:write` (architecture test like `verified-queries.spec.ts`).
  - Page text is not written to audit entries or logs.
  - Pages respect ontology-level RBAC.
  - Typecheck and tests pass; specs and API doc updated.
- *Benchmark gate.* Add a new benchmark category (for example `business_rule`) with questions that cannot be answered without a rule; run the full benchmark with the page set loaded and empty; no category below its final-run value in either case; prompt tokens reported.

**Idea 7: prove an inferred join**

- *Scope.* After the overlap check, run a limited join between the two columns and store the relationship only if a row returns; retry once with both sides cast to text; record which test confirmed it.
- *Where.* `semantic-models/agent/nodes/discover-relationships.ts`, `discovery/discovery.service.ts` and the drivers under `connections/drivers/`.
- *Acceptance criteria.*
  - An inferred pair with high overlap ratio but a type mismatch is confirmed by the cast retry (driver test per dialect that supports it).
  - A pair whose join returns no row is demoted and the reason is recorded.
  - The query has a `LIMIT` and a timeout, and uses the read-only connection.
  - Typecheck and tests pass; `SEMANTIC-MODELS.md` updated.
- *Benchmark gate.* Regenerate the fixture semantic model; the relationship set is equal or better; run the Data Agent benchmark on the regenerated model and report no category below the last run.

## 10. What not to adopt

| Item | Reason |
|---|---|
| NVIDIA's model-driven ReAct loop (up to 24 tool calls) | Conflicts with the Data Agent rule "No LLM call navigates the ontology" and with the 2-call fast path (p50 2 calls, 6.9 s) |
| Postgres with pgvector as the ontology store | The Neo4j decision stands: it serves the graph view, the RDF export and the join resolver (`data-agent-v2.md` section 7) |
| NVIDIA's header-trust internal boundary and unauthenticated ingestion service | Knecta authenticates every endpoint and uses OAuth scopes on MCP (`AGENTS.md`) |
| KumoRFM predictions | Out of scope for Knecta |
| NVIDIA's `precision.py` rounding question | Exists to satisfy exact-match grading; not a user need |
| Running Unity Catalog OSS as a dependency | Prototype ("coming in 1.0"), Java server, its own permission model |
| Unity's keyword-only search with 1 to 3 required keywords | The community test shows it is the weak link; Knecta's grounding already fuses lexical and vector retrieval |
| Auto-publishing learned knowledge | Both vendors keep a human approval step; Knecta must too |
| Making snippets visible to all users of an account regardless of source permissions | Databricks' managed external-source behaviour; Knecta's knowledge must follow ontology RBAC |
| Tracking Ossie `main` | It is a `0.3.0.dev0` draft; pin released tags |
| Quoting vendor accuracy numbers as targets | No method or dataset; Knecta measures itself |

## 11. Knecta's main gaps

| # | Gap | Evidence | Ideas that close it |
|---|---|---|---|
| 1 | No governed business-knowledge layer (rules, definitions, policies that no schema holds) | Section 7 "Not present"; Unity demo facts such as "amounts in cents"; community test (curated rules 5/8 and 6/8 versus auto-derived 3/8) | 13, 14, 15, 17, 18 |
| 2 | Refusals and ambiguity: `cannot_answer` 0.0%, `ambiguous_join` 62.5% | `data-agent-v2.md` final benchmark; open #146, #147 | 1, 3, 6 |
| 3 | Silent wrong answers on empty results and dropped conditions; prose numbers unchecked | `verification/checks.ts` records "no rows" only; no requirements check | 2, 3, 4, 5 |
| 4 | No learning from usage (query history, accepted answers, feedback, gap reports) | Only preference auto-capture exists | 9, 16 |
| 5 | Inferred joins are scored, not proven; no handling of table copies | `discover-relationships.ts` thresholds 0.8, 0.5, 0.2 | 7, 8, 12 |
| 6 | Interoperability: Ossie spec drift (#163), no import of external ontologies, export not aligned to standard vocabularies | `osi-spec.service.ts`, `rdf-exporter.util.ts` | 19, 20 |
| 7 | No domains or authority ranking as ontologies grow | Ontologies of about 1,000 nodes today (`data-agent-v2.md`) | 15, 17 |
| 8 | No PII tagging of catalog metadata | Only value-index deny patterns | 10 |
| 9 | No comparability with public benchmarks (BIRD, BEAVER) | Own 83-question harness only; optional | none proposed |

## 12. Proposed epics and order

These are proposals. No issue below has been filed. Titles follow `[EPIC <CODE>] <title>` and `[<CODE>.<n>] <imperative title>` as in `AGENTS.md`. Each child needs the standard issue format (Objective, Implementation contract, Acceptance criteria, Verification) when it is filed.

| Order | Epic | Children | Prerequisites | Benchmark gate |
|---|---|---|---|---|
| 1 | Issue #163 | Pin the OSI spec URLs to the release tag | none | Not applicable (no prompt or routing change) |
| 2 | `[EPIC DA3] Data Agent answer-time guards` | `[DA3.1] Refuse questions whose concept has no ontology term` (absorbs the code part of #146); `[DA3.2] Probe filters when a query returns no rows`; `[DA3.3] Check the question's explicit requirements against the SQL` (relates to #147); `[DA3.4] Check that answer numbers are supported by the rows`; `[DA3.5] Suggest the closest names in the SQL repair pass`; `[DA3.6] Answer metadata questions from the context pack without SQL` | #148 (v2 cleanup) merged (a proposed ordering, not a hard dependency) | `cannot_answer` and `ambiguous_join` at or above baseline; no category down; LLM calls p50 2 |
| 3 | `[EPIC KB] Business knowledge layer` | `[KB.1] Write the knowledge page design specification` (design only); `[KB.2] Add knowledge page tables and API`; `[KB.3] Retrieve published pages in the grounding context pack`; `[KB.4] Add draft and publish with an architecture test`; `[KB.5] Add a drafting MCP tool that never publishes`; `[KB.6] Rank curated pages above generated items`; `[KB.7] Add a business-rule benchmark category` | KB.1 before all; DA3 benchmark accepted | Full benchmark with pages loaded and empty; new `business_rule` category; no category down |
| 4 | `[EPIC SMQ] Semantic model generation quality` | `[SMQ.1] Prove inferred joins by running them`; `[SMQ.2] Infer date formats by rules`; `[SMQ.3] Detect table families and block cross-family joins`; `[SMQ.4] Tag PII in catalog metadata`; `[SMQ.5] Recompile incrementally and keep human edits` | #163 merged | Regenerate the fixture model; the Data Agent benchmark on it, no category down |
| 5 | `[EPIC IOP] Interoperability: Ossie and RDF/OWL` | `[IOP.1] Plan the 0.1.x to 0.3 Ossie migration`; `[IOP.2] Export a model as Ossie YAML`; `[IOP.3] Import an Ossie model`; `[IOP.4] Align the RDF export to OWL classes and properties`; `[IOP.5] Import RDF/OWL as draft knowledge pages` | Ossie 0.3 released; KB.2 for IOP.5 | Round trip test on the fixture model; no benchmark change expected |
| 6 | `[EPIC UL] Usage learning` | `[UL.1] Report knowledge gaps from refusals and clarifications`; `[UL.2] Mine query history for metric candidates as drafts` | KB merged | Report counts checked against the benchmark's `cannot_answer` set |

## 13. Open questions for the owner

1. Should the business knowledge layer (KB) come before DA3? This record recommends DA3 first because it is smaller and it targets the two categories below baseline. KB is the larger strategic gap.
2. Which warehouses must support query-history mining, and does Knecta's read-only role have access to the history views? Without this, idea 9 cannot be sized.
3. Are business rules acceptable as free text in Postgres, or must they be stored in Neo4j next to datasets? This record assumes Postgres plus graph links.
4. Should knowledge pages be per ontology, or shared across ontologies on the same warehouse? Domains (idea 17) depend on the answer.
5. How much extra warehouse load is acceptable for the empty-result probe and the join proof (ideas 2 and 7)?
6. Who curates pages? The `ontologies:write` permission today is granted to the Admin and Contributor roles (`apps/api/prisma/seed.ts`); Unity uses per-domain curators.
7. Is a public benchmark (BIRD-Interact, BEAVER) comparison wanted, given the cost and the fact that vendor ranks are unverified here?
8. When Ossie 0.3 is released, should Knecta migrate stored models or keep reading 0.1.x?
9. Is an NVIDIA or Databricks account available to run each product once, so the claims in sections 4 and 5 can be tested instead of read?
10. What does OKF stand for in the Databricks announcement? No source read says.

## 14. References

1. NVIDIA Auto Ontology, `https://github.com/NVIDIA/auto-ontology`, commit `6fd52f0a1b85e9a9842b9eb4d3eb76480536f51b` (2026-12-20). Files: `README.md`, `docs/architecture.md`, `docs/mcp.md`, `.env.example`, `auto_ontology/semantic/*.py`, `auto_ontology/retrieval/text_to_sql/react/*.py`.
2. Unity Catalog OSS, `ontology` branch, `https://github.com/unitycatalog/unitycatalog`, commit `b71d00c6a4ce56a24d05c8c3d056de25d1f749cf` (2026-12-16). Files: `README.md`, `docs/usage/ontology.md`, `api/knowledge-vocabulary.ttl`, `ai/knowledge/`, `examples/knowledge-demo/`.
3. Databricks blog, "Introducing Unity Ontology: an open, governed context layer for enterprise AI", `https://www.databricks.com/blog/introducing-unity-ontology-open-governed-context-layer-enterprise-ai` (2026-12-16).
4. Databricks documentation, "Unity Ontology", `https://docs.databricks.com/aws/en/unity-ontology` (last updated 2026-12-15).
5. Databricks press release on Unity Ontology (downloaded text; not otherwise cited).
6. NVIDIA Auto Ontology evaluation, `https://github.com/NVIDIA/auto-ontology-eval` (named in reference 1; not read).
7. Apache Ossie, `https://github.com/apache/ossie`, tag `osi-0.1.1-rc1` and `main` (`core-spec/spec.yaml`, 2026-12-20); converters at `https://github.com/apache/ossie-converters` (named in the brief; not read).
8. Community test of the Unity branch, `https://github.com/Angel-Shresth/unity-ontology-lab` (OSS branch commit `b71d00c`; unofficial; 8 questions, 1 run each).
9. Knecta, `docs/research/data-agent-v2.md` (benchmark baseline and final figures, section 7 decisions); `docs/specs/DATA_AGENT.md`, `ONTOLOGY.md`, `SEMANTIC-MODELS.md`, `MCP.md`; `AGENTS.md` (Data Agent rules, issue conventions).
10. Knecta issues: #108, #146, #147, #148, #163, #164 (`github.com/marinoscar/knecta`).

## 15. Results

Epic #166 (DA3, answer-time guards) built the NVIDIA ideas of section 9.1 and the ambiguous-date rule of #147. The code is described in [DATA_AGENT.md](../specs/DATA_AGENT.md#answer-time-guards-epic-166) and the switches in [SETTINGS.md](../specs/SETTINGS.md#data-agent-answer-time-guards-dataagentguards-epic-166).

| Issue | Idea built | Switch | Default |
|---|---|---|---|
| #168 (DA3.1) | Concept coverage: refuse when the ontology has nothing for a measure or entity | `conceptCoverage.enabled` | on |
| #169 (DA3.2) | Empty-result probe: test each filter alone and repair a literal that matches nothing | `emptyResultProbe.enabled`, `maxFilters` 4 | on |
| #170 (DA3.3) | Requirements check: year, top N, order, ratio and similar are present in the SQL | `requirementsCheck.enabled` | off |
| #171 (DA3.4) | Answer numbers: figures in the text come from the result rows | `answerNumbers.enabled` | off |
| #172 (DA3.5) | Name suggestions in the SQL repair prompt (from `run_sql.py`) | none | always on |
| #173 (DA3.6) | Information route: answer about the data from the ontology, no query | `information.enabled` | on |
| #147 | Ambiguous date or join: one clarification | `ambiguousDate.enabled` | on |

**Measurement: pending.** The full benchmark run (issue #174) was not made. The repository's benchmark workflow has no LLM API secret, and run 50708492909 failed with "OPENAI_API_KEY is not set". No accuracy, call-count or latency figure exists for DA3. Until a run is made with the owner's approval of the token budget, the v2 final figures in `data-agent-v2.md` remain the last accepted result, the defaults above are proposals, and `requirementsCheck` and `answerNumbers` stay off. The new benchmark categories `empty_result` and `information` and an offline ambiguous-date regression are in place for that run.
