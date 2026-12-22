# Semantic model quality: review of the generation agent, target design and review experience

**Date:** 2026-12-21. **Status:** research and plan (epic [#308](https://github.com/marinoscar/knecta/issues/308)). Nothing here was built when it was written.

**Status note (2026-12-21).** Epic #308 has since been merged ([#329](https://github.com/marinoscar/knecta/pull/329)): run reports and a fail path, per-phase models and traces, Ossie schema validation and 0.3 export, table profiling, relationship proof, fewer and checked metrics, a verifier with one repair, element review, the new model page, import, partial regeneration, and offline measurement against gold. Current behaviour is specified in [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md). The text below is kept as the record of the review and plan, so its findings and "today" describe the code before the epic.

This is the reference for epic #308. It records what a review of the semantic model generation agent found, what other systems do, the design the epic will build, the five UI mocks, the order of work, and the decisions the owner still has to confirm. It is a record and a plan, not a specification: how the agent behaves today is in [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md). It follows the shape of [data-agent-v2.md](data-agent-v2.md). It extends [ontology-landscape-2026-12.md](ontology-landscape-2026-12.md), which sketched a smaller "SMQ" epic (its section 12, row 4) and read an open-source ontology builder at an earlier commit; where the two differ, this document wins.

**Summary.** The generation agent needs improvement, and the owner's three observations hold. Generation is a straight line of six steps with no loop and no proof: a model with fatal validation issues is still saved as `ready`, joins and metrics are never checked against the data, and the quality review is logged and thrown away. The "useless metrics" come straight from the prompt, which orders an aggregate for every numeric, categorical and status column and never allows zero. Ossie conformance is unproven: the official JSON Schema is fetched by one method that nothing calls. The web page shows a fraction of the Ossie content and edits only through raw YAML. The fix is the approach the Data Agent already uses: evidence first, deterministic proof before an element enters the model, one bounded repair, a measured score, and a review workflow where a person has the last word. **Domains were added to the scope on 2026-12-21**, after the owner generated a model from the AdventureWorks sample database and saw no domains. Ossie has no domain concept; in Knecta a domain is an annotation on a business concept, nothing sets it at generation time, and the web app cannot edit it. Generation will now suggest domains, and the UI will let a person edit them (section 3.5, section 5.8, section 6.5). The epic has 21 issues in 10 phases. No paid benchmark run is needed to accept any of them.

**What each date and commit refers to**

| Item | Reference |
|---|---|
| Knecta code review | Branch `claude/nifty-bell-vu65fc`, 2026-12-21. File paths below are for that checkout. |
| Apache Ossie | `github.com/apache/ossie`, commit `ac32edb`, read 2026-12-21. |
| Open-source ontology builder | One public repository, read 2026-12-21 (section 4.2). |
| Other published work and tools | Search snippets only (section 4.3). |
| Mocks | `docs/semantic-models/mocks/` and `docs/semantic-models/screens/`. Mocks 1 to 4 use an invented model `retail_sales`; mock 5 uses the AdventureWorks sample database. All numbers and statuses are invented. |

## 1. How this was done and what was not verified

- **Code review.** The generation agent (`apps/api/src/semantic-models/agent/`: `graph.ts`, `nodes/`, `prompts/`, `validation/`, `osi/`, `agent.service.ts`), the gold score (`apps/api/src/benchmarks/generated/semantic-model-score.ts`) and the web page (`apps/web/src/pages/SemanticModelDetailPage.tsx`, `apps/web/src/components/semantic-models/`) were read, and the claims below were checked against them.
- **External reading.** The two outside repositories were read on the date above. Ossie `main` is `0.3.0.dev0`; the Ossie claims here are about that commit, not about a release.
- **Not done.**
  - The agent was **not run**. No generation run happened and no model was produced for this review.
  - No benchmark was executed, and no figure in this document is a measured result. Quality numbers appear only as thresholds to be set (section 8).
  - The mocks show invented numbers and statuses. They show layout and wording, not output.
  - The outside repository's popularity figures and leaderboard claims were not verified.
- **Trigger.** The owner reported that generation felt less rigorous than the Data Agent, that it produced "a bunch of useless metrics", and that Ossie conformance was unproven.

## 2. Why the semantic model matters

The semantic model is the root of everything downstream. The ontology graph is built from it, the Data Agent resolves joins and metrics from that graph, and the business ontology is seeded from it by a deterministic step (`apps/api/src/ontologies/business/business-seed.ts`). A wrong key, join or metric in the model flows into all three. The Data Agent work assumed the model was accurate ([data-agent-v2.md](data-agent-v2.md), abstract); this epic is where that assumption is earned.

## 3. Findings

### 3.1 The generation agent

The graph is a straight line with no conditional edge and no loop (`apps/api/src/semantic-models/agent/graph.ts`):

```
START → discover_and_generate → discover_relationships → generate_relationships
      → assemble_model → validate_model → persist_model → END
```

| # | Finding | Where | Fixed in |
|---|---|---|---|
| 1 | A model with fatal validation issues is still saved as `ready`. `validate_model` returns the model plus an `error`; the edge to `persist_model` is unconditional; `persist_model` checks only that a model exists, then writes `status: 'ready'` and the run as `completed`. | `graph.ts`, `nodes/validate-model.ts` (lines 33 to 40, "Still persist"), `nodes/persist-model.ts` (line 25) | SMQ.2 |
| 2 | The LLM quality review is logged and discarded: no score, no repair, nothing stored. The code comment says "Log but don't block". It is skipped when the model JSON is over 100,000 characters, and the skip is only logged. | `nodes/validate-model.ts` (lines 50 to 75), `prompts/validate-prompt.ts` | SMQ.9 |
| 3 | The `agentConfigs.semanticModel` settings are read with an empty key when no provider is passed, and both callers pass none, so the configured model, temperature and reasoning level are never applied. | `agent.service.ts` (lines 28 and 49), `agent-stream.controller.ts` (line 242) | SMQ.3 |
| 4 | The official Ossie JSON Schema is fetched by `getSchemaJson()` and never used. Only the spec text (`getSpecText()`) reaches a prompt. | `osi/osi-spec.service.ts` (line 85) | SMQ.4 |
| 5 | Inferred joins get a value-overlap check on the first column only, on 1,000 rows taken with `LIMIT 1000` and no ordering. Joins the model adds are not checked at all (the prompt invites them: "suggest additional relationships if you see patterns the programmatic analysis may have missed"). Cardinality is guessed from the sample: the child's distinct count over the sample size, above 0.9 is one-to-one. | `nodes/discover-relationships.ts` (lines 118 to 128, 279 to 290), `prompts/generate-relationships-prompt.ts` (line 121), `apps/api/src/connections/drivers/postgresql.driver.ts` (line 311) | SMQ.7 |
| 6 | Metric SQL is never parsed or run during generation. | `nodes/discover-and-generate.ts`, `nodes/generate-relationships.ts` | SMQ.8 |
| 7 | The prompt orders a metric per column type (SUM and AVG for amounts and quantities, COUNT DISTINCT for categorical and identifier columns, COUNT with filters for status columns) and never says that zero is acceptable. | `prompts/generate-dataset-prompt.ts` (lines 77 to 84) | SMQ.8 |
| 8 | Thin evidence: 5 sample rows, statistics for at most 10 columns, sample values for at most 30 text columns, no uniqueness test beyond the declared key, no empty-column flag, no date-format detection, no table comments. | `nodes/discover-and-generate.ts` (lines 29 to 71, 201, 218) | SMQ.6 |
| 9 | Prompts demand volume: "At least 3 synonyms per field, 5 per dataset". A model asked for a count invents to reach it. | `prompts/generate-dataset-prompt.ts` (lines 59, 69, 75) | SMQ.6 |
| 10 | The per-table call parses JSON out of free text (`extractJson`). Only the relationships call uses `withStructuredOutput`, and it falls back to plain parsing if that fails. The whole spec text is injected into every per-table call. There is no token budget. | `utils.ts`, `nodes/discover-and-generate.ts` (lines 280 to 287), `nodes/generate-relationships.ts` (lines 46 to 54) | SMQ.6 |
| 11 | A failed table is skipped with no retry. It is pushed to `failedTables`, which lives in run progress, and leaves no mark on the saved model. | `nodes/discover-and-generate.ts` (lines 333 to 340) | SMQ.2, SMQ.6 |
| 12 | One chat model serves every step. There are no per-phase models and no LLM traces, only token totals. | `agent.service.ts`, `agent/utils/` | SMQ.3 |
| 13 | The structural validator treats a relationship to a missing dataset as a warning and never checks that relationship or metric columns exist. | `validation/structural-validator.ts` (lines 157 to 163) | SMQ.2 |
| 14 | No incremental generation: a regeneration is a whole new model and human edits are lost. | `semantic-models.service.ts` | SMQ.16 |
| 15 | A gold-score function exists (relationships, primary keys, metrics matched by evaluated value) but no result is recorded and nothing gates on it. | `apps/api/src/benchmarks/generated/semantic-model-score.ts` | SMQ.10 |

Two things in the code are better than the issue text assumed and should be kept: the relationships call already retries once at temperature 0.2 and warns when it returns nothing despite candidates (`nodes/generate-relationships.ts`, lines 133 and 153), and discovery already detects many-to-many junction tables (`nodes/discover-relationships.ts`, lines 350 to 364). Ossie 0.3 does not support many-to-many relationships (section 3.3), so the junction output needs a decision in SMQ.7 (section 9).

**Compared with the Data Agent.** The Data Agent graph (`apps/api/src/data-agent/agent/graph.ts`) has a router, a planner, deterministic grounding, a SQL builder, a validated executor with repair, a verifier with inconclusive states, an explainer, guards, per-phase models, traces and a benchmark. Generation lacks validated execution, a verifier that can block or repair, recorded inconclusive states, per-phase models, traces and a regression gate.

### 3.2 Why useless metrics appear

The cause is the prompt, not the model. The per-table prompt tells the model what to produce for every table (`prompts/generate-dataset-prompt.ts`, lines 77 to 84):

```
### Metrics Requirements:
Generate useful metrics for this table:
- **SUM** and **AVG** for numeric columns that represent amounts/quantities
- **COUNT DISTINCT** for categorical/identifier columns
- **COUNT** with filters for status/boolean columns
...
- Only generate metrics that make business sense for this table
```

The first three lines are a quota by column type. The last line is the only brake, and it is weak. Four consequences follow:

1. A table with 6 numeric columns gets about 12 metrics (SUM and AVG each), many of them a plain aggregate of one column that the Data Agent can write itself (`SUM(amount)`).
2. Identifiers and keys get `COUNT DISTINCT`, and numeric codes (postcodes, years, phone numbers) get `SUM` and `AVG`, which have no meaning.
3. Metrics are generated per table, so a measure that needs two tables (revenue per customer) is never proposed, and per-table duplicates of the same idea are.
4. Nothing checks the expression. It is not parsed, its columns are not checked, and it is not run (finding 6). The gold score matches metrics by evaluated value, so extra metrics only lower precision, and nothing gates on that.

The fix is not a better sentence in the prompt. It is a different structure (section 5): metrics are proposed once per model after the joins are proven, each with the business question it answers, zero is a valid answer, and a deterministic check rejects the rest.

### 3.3 Ossie conformance

**Where Knecta stands.**

- The semantic model is stored in the Ossie 0.1.1 shape, the only released version (2025-12-11). `OSI_SPEC_TAG` pins `osi-0.1.1-rc1` (`osi/osi-spec.service.ts`, line 14). The model has never been validated against the official schema (finding 4).
- Ossie `main` is `0.3.0.dev0`, "unreleased and mutable". There is no 0.2.0; the next release is `0.3.0-incubating`. Schemas pin `version` with a constant, so a document that declares another version fails.
- The business ontology layer already follows `0.3.0.dev0`, so the two halves of the product are on different versions of the standard (`docs/specs/ONTOLOGY.md`, "Business layer").
- Knecta-only values `data_type` and `sample_data` are written inside each field's `ai_context` (`agent/utils/inject-field-data-types.ts`), not in the block the spec provides for vendor data. The relationships prompt also asks the model for a `confidence` level and, for junctions, `relationship_type: many_to_many` with a `junction_table` (`prompts/generate-relationships-prompt.ts`, lines 116 to 119), neither of which is an Ossie 0.1.1 or 0.3 property.

**0.1.1 against 0.3.0.dev0.**

| | 0.1.1 (stored today) | 0.3.0.dev0 (`main`) |
|---|---|---|
| Root | `semantic_model` array wrapper | Flat root: `version`, `name`, `datasets` required. The wrapper is rejected. |
| Vendor data | `custom_extensions`, data is a JSON string | `nonportable_extensions`, data is an object |
| Expression | `dialects[]` of `{dialect, expression}` | `{sql, nonportable_dialects[]}`; portable dialect `OSSIE_SQL_2026` |
| Field type | none (Knecta writes `data_type` in `ai_context`) | `datatype` enum: String, Integer, Decimal, Float, Boolean, Date, Time, DateTime, DateTimeTz, Opaque |
| Display name | `label` | `label` and `display_name` |
| Relationship | `from`, `to`, `from_columns`, `to_columns` | the same, plus `cardinality` (ManyToOne default, OneToOne, OneToMany; many-to-many unsupported; informational) |
| Field extras | none | `extended_metadata`: `default_aggregation`, `default_time_granularity`, `hidden`, `group_labels` |
| Metrics | model root | model root (qualified `dataset.field`) and under a dataset (unqualified) |
| `ai_context` | string or object | string, or object with `instructions`, `synonyms[]`, `examples[]` |
| Strictness | | every object has `additionalProperties: false` |

**Vendor data placement.** Ossie gives vendor data one home, the extensions block. Knecta values belong there (SMQ.4) as `vendor_name: "COMMON"` with `data: '{"knecta":{...}}'`: the 0.1.1 schema accepts only its vendor list (COMMON, SNOWFLAKE, SALESFORCE, DBT, DATABRICKS, GOODDATA), so a `knecta` vendor name would fail it and the `knecta` key sits inside the data string. They do not belong inside `ai_context`, which is read by AI consumers as instructions. Review state and evidence do not belong in the Ossie document at all: they live in a table beside it (section 5.4), so an exported model stays a clean Ossie file.

**What Ossie offers for conformance.**

- JSON Schemas: `core-spec/ossie-schema.json`, `ontology/ontology.json`, `ontology/mapping.json`.
- A validator, `validation/validate.py`, that goes beyond the schema: unique names, key declarations, references, relationship column arity, metric references and scoping, and portable SQL parsing. `--report` prints a portability report.
- A Python SDK, compliance suites and examples (`minimal`, `tpcds`, and people, flights and SAP triples). Converters live in a sibling repository.
- No authoring or best-practices guide. The roadmap lists "usage guidelines for `ai_context`" and `verified_queries` as open items. Track upstream `docs/spec_changes.md` and `ROADMAP.md`.

### 3.4 The web UI

`apps/web/src/pages/SemanticModelDetailPage.tsx` has five tabs (Overview, Datasets, Relationships, Metrics, YAML). What each Ossie object shows today:

| Ossie object | Shown today | Hidden |
|---|---|---|
| Model | counts, dates, edit counter | `description`, `ai_context`, spec version |
| Dataset | name, field count | `source`, `description`, `unique_keys`, `ai_context` |
| Field | name, label, first expression, key and time chips | `description`, datatype, synonyms, instructions, examples, sample values |
| Relationship | name, from and to columns | cardinality, declared or inferred, confidence, overlap, notes |
| Metric | name, first expression, description | `ai_context`, and every metric defined inside a dataset |

(Source: `components/semantic-models/ModelViewer.tsx` and the page; the Relationships table reads a non-standard `rel.type`.)

Gaps:

- **Editing is raw YAML only.** No forms, no add or delete, no bulk actions. Removing 20 unwanted metrics means editing text.
- **No review workflow.** Nothing is accepted or rejected, and one table cannot be regenerated.
- **A run ends with "Model generated successfully"** (`components/semantic-models/AgentLog.tsx`, line 512) and no quality or validation summary. Failed tables are named once in the live view and then lost. There is no Cancel button, although `cancelSemanticModelRun` exists in `apps/web/src/services/api.ts` (line 466) and nothing in `AgentLog.tsx` calls it.
- **No Ossie signal.** No spec version, no validation against the standard, no import, no JSON export.
- **Nothing is paged or searchable** inside a model.
- **The YAML editor stays editable without write permission.** `YamlEditor` has a `readOnly` prop; the detail page does not pass it, so the control is enabled and the API refuses the save. There is no stale-version check on save.
- **Dead code.** `components/semantic-models/YamlPreview.tsx` is imported nowhere.

The business ontology screens already have import, export and dry-run (`ImportBusinessDialog.tsx`, `DownloadMenu.tsx`, the `business/import` and `business/export` endpoints). The semantic model page has none of them, so SMQ.15 follows the pattern that exists.

### 3.5 Domains

**What Ossie says.** Ossie has no domain concept, in the semantic model spec or in the ontology layer. Version 0.3 has `group_labels` on fields and metrics, which groups fields for display. It is not a domain, and Knecta does not use it for this.

**What Knecta does today.** A domain is the annotation `knecta:domain` on a business concept (`KNECTA_ANNOTATION.domain`, `apps/api/src/ontologies/business/business.types.ts`, line 151; read by `knectaAnnotations` in `business-validator.ts`, line 1003). It flows like this:

| Step | Where |
|---|---|
| Annotation `knecta:domain` on the concept | `ontology_concepts.annotations` (JSON) |
| Read copy | `ontology_concepts.domain`, indexed with `ontology_id` |
| Projection | `(:Concept).domain` in Neo4j |
| Slice endpoints | `GET /business/summary` (domains with counts and attention, links between domains) and `GET /business/overview` (domain index per concept) (`business-slices.ts`) |
| Screens | Domains view, Overview, Browse and the concept drawer. A concept with no domain is shown as "Unassigned" (`UNASSIGNED_DOMAIN`). |

Annotations are stored whole, so `knecta:domain` survives Ossie export and import. The spec is `docs/specs/ONTOLOGY.md` ("Business layer", the `ontology_concepts` row and the annotations paragraph).

**Two gaps.**

1. **The seed assigns no domain.** `business-seed.ts` (lines 456 to 474) writes only `knecta:display_name` and `knecta:synonyms`. A model generated from a sample database such as AdventureWorks therefore has every concept under "Unassigned", and the Domains view is a single bubble. This is what the owner saw.
2. **The web app shows the domain read-only.** `ConceptDrawer.tsx` (line 320) and `ConceptOverviewTab.tsx` (line 86) display it. The only way to set one is to edit the concept YAML.

## 4. What others do

### 4.1 Apache Ossie (reference A)

What it is: the interchange specification Knecta follows, formerly "Open Semantic Interchange (OSI)". Repository layout: `core-spec/` (spec, schema, expression grammar), `ontology/`, `validation/`, `python/`, `compliance/`, `examples/`.

| What we adopt | What we do not |
|---|---|
| The JSON Schema as the conformance gate on every write (SMQ.4). | Storage in the 0.3 shape. It is unreleased and mutable; Knecta stays on 0.1.1 and exports 0.3 (SMQ.17). |
| The validator's extra checks (references, key declarations, relationship arity, metric scoping) as the model for Knecta's structural checks (SMQ.2). | Tracking `main` as it moves. The pin is updated by a deliberate PR. |
| The 0.3 concepts that give our new data a home: `datatype`, `cardinality`, `display_name`, `default_aggregation`, `nonportable_extensions` (SMQ.17 export mapping). | Vendor data inside `ai_context` (moved out in SMQ.4). |

### 4.2 An open-source ontology builder (reference B)

What it is: a Python and FastAPI service under a permissive licence. It is **not multi-agent**: it runs thread pools of single structured-output calls at temperature 0. It drafts an ontology from a database and exports three Ossie files. It does several things well, and Knecta adopts them as techniques, not code.

| What it does | Knecta adopts | Issue |
|---|---|---|
| SQL profiling on a 1,000-row sample: unique at 95% distinct or more, all-NULL columns, rule-based date formats | The same profile as a deterministic step before any model call | SMQ.6 |
| Foreign-key inference where the model picks from candidates and the pick is confirmed in SQL: containment of distinct values, a join probe that must return a row (retry with both sides cast to text), a "beats chance" test against decoy columns, a guard for dense integer keys | The same proof steps, run on every relationship whatever its origin | SMQ.7 |
| Deterministic sanitising of every model output: columns must exist, no invented fields | Same, for every structured answer | SMQ.6 to SMQ.9 |
| Prompt discipline: "Do NOT guess. If unsure, return null", synonyms only when written in the source, "it is perfectly fine to return zero metrics", each metric needs an example question | Same wording rules; the example question becomes the stored `question` of a metric | SMQ.6, SMQ.8 |
| Incremental compile that keeps human edits | Merge rules for regeneration | SMQ.16 |
| Export as three Ossie files | Not adopted. Knecta exports one semantic model document, and the business layer already has its own export | n/a |

What it lacks, and where Knecta intends to go further: no critic or reflection loop, no confidence scores, no gold comparison of the model itself, essentially one term per table, term extraction truncated at 40 columns, and no aggregate metrics. Its approach to metrics (few, each tied to a question) is the part to copy; its lack of a verifier and a score is the part not to.

Unverified: its popularity figures and leaderboard claims.

### 4.3 Other references (search snippets only)

These were not read in full; each row rests on a search snippet and should be read before it is relied on. Sources are not named, by project rule.

| Source | Idea | Adopt | Do not adopt |
|---|---|---|---|
| Published work on metadata extraction for text-to-SQL | Profile statistics in the prompt | Profile statistics as prompt evidence (SMQ.6) | n/a |
| A cloud data warehouse vendor's semantic-view tooling | Mining query history for relationships and verified queries | Noted for a later epic | Query-history mining now: it needs a SQL parser and access to warehouse logs (out of scope) |
| Published work on database description generation for text-to-SQL | Coarse-to-fine description | Table summary first, then fields in batches (SMQ.6) | n/a |
| Published work on synthetic column descriptions | Descriptions help most for uninformative column names; an LLM judge aligned poorly with humans | Spend description effort on opaque names; grade deterministically, which matches the repository rule that no model judges another model's answer | An LLM judge for description quality |

## 5. Target design

### 5.1 Principles

1. **Evidence before generation.** Profile the data first; the model describes what the evidence shows.
2. **Proof before admission.** A join or a metric enters the model only after a deterministic check against the warehouse. What cannot be checked is `inconclusive`, never `passed`.
3. **The model proposes, code decides.** Model output is structured, validated against a schema, and sanitised: every name it returns must exist.
4. **Fewer, better elements.** Zero metrics and zero synonyms are valid answers.
5. **Nothing fails silently.** Every rejection, skip, fallback and repair is on the run report and on the element.
6. **A person has the last word.** Every element has a review status; an accepted or edited element is never overwritten.
7. **Ossie in, Ossie out.** The stored document validates against the pinned official schema on every write; review state and evidence live beside it, not inside it.
8. **Measured without a paid run.** Deterministic steps are tested on the fixture database; model steps with stubbed or replayed answers. A paid benchmark is reported as run or "not run".

These follow the repository rules for the Data Agent ([AGENTS.md](../../AGENTS.md), "Data Agent rules"): nothing fails silently, a check that cannot run is `inconclusive`, never fabricate, and warehouse access is read-only.

### 5.2 Target graph

```mermaid
flowchart TD
    A[profile_tables<br/>deterministic] --> B[describe_datasets<br/>LLM: describe]
    B --> C[propose_relationships<br/>code + LLM: relationships]
    C --> D[prove_relationships<br/>deterministic SQL]
    D --> E[propose_metrics<br/>LLM: metrics]
    E --> F[check_metrics<br/>deterministic + dry run]
    F --> G[assemble_model<br/>deterministic]
    G --> H[verify_model<br/>code + LLM: verifier]
    H -->|findings with a fix, first pass| I[repair_model<br/>LLM: repair]
    I --> H
    H -->|fatal issue| X[fail_run]
    H -->|ok, or findings left open| P[persist_model]
```

The run ends in `persist_model` or `fail_run`. A second pass through `verify_model` never triggers a second repair.

### 5.3 Per-node contract

| Node | Inputs | Outputs | Deterministic or model | On failure |
|---|---|---|---|---|
| `profile_tables` | Selected tables; connection | Per column: distinct count, empty share, `isUnique`, `allEmpty`, min and max, date format, up to 5 sample values (25 characters each, low-cardinality text only, deny patterns respected); table and column comments | Deterministic | A query that cannot run leaves that column's evidence `inconclusive`; the table continues |
| `describe_datasets` | Profile, comments, user instructions | Dataset and field names, labels, descriptions, `is_time`, synonyms, instructions, as a Zod-validated structured answer; wide tables in batches of 40 columns | Model (`describe`) | One retry with the validation error fed back; then the table is failed with a reason code and listed on the run report |
| `propose_relationships` | Declared keys, name and type heuristics, profile | Candidate list; one structured call where the model may only pick candidate ids or propose a pair by exact dataset and field names | Code, then model (`relationships`) | A call that fails leaves candidates unreviewed; declared keys still proceed to proof |
| `prove_relationships` | Candidates | Each: `passed`, `inconclusive` or `failed`, with evidence (section 5.7) | Deterministic | A timeout or permission error is `inconclusive` with the reason |
| `propose_metrics` | Datasets with labels, datatypes and profile flags; proven relationships; instructions | At most 15 metrics: `name`, `expression`, `description`, `question`, datasets used, synonyms | Model (`metrics`) | An empty or failed answer gives a valid model with no metrics, and the run report says which |
| `check_metrics` | Proposed metrics | Each: kept or rejected with a reason code and evidence (section 5.6) | Deterministic | A dry run that cannot run is `inconclusive` |
| `assemble_model` | Everything above | The Ossie document | Deterministic | n/a |
| `verify_model` | The document | Structural and Ossie schema result; deterministic consistency findings; reviewer findings tied to `elementKey` | Code, then one model call (`verifier`) | A fatal issue goes to `fail_run`. A reviewer error or an oversized model is recorded as skipped, with the reason |
| `repair_model` | Findings with a `suggestedFix` | Edits to description, label, synonyms, instructions and `is_time` only; keys, relationships and metric expressions are never changed | Model (`repair`), applied in code after schema validation | Not applied; the finding stays open and the element stays `needs_review` |
| `persist_model` / `fail_run` | Verified document | A `ready` model and a completed run, or a `failed` run and no `ready` model | Deterministic | n/a |

### 5.4 Data contracts

**Element table `semantic_model_elements`** (SMQ.5). One row per dataset, field, relationship and metric. The Ossie document in `semantic_models.model` stays the source of truth for content; this table holds state beside it.

| Column | Meaning |
|---|---|
| `kind` | `dataset`, `field`, `relationship`, `metric` |
| `key` | `orders`; `orders.order_date`; the relationship name; `metric_name` or `orders::metric_name` for a dataset metric |
| `origin` | `declared`, `inferred`, `model_suggested`, `generated`, `imported`, `user` |
| `review_status` | `needs_review`, `accepted`, `rejected` |
| `check_status` | `passed`, `failed`, `inconclusive`, `not_checked` |
| `reason_code` | For example `aggregates_key`, `duplicate`, `column_missing`, `no_better_than_chance` |
| `evidence` | JSON: counts, ratios and check outcomes. Never a warehouse value. |
| `in_model`, `proposal` | `in_model` false means a rejected proposal absent from the Ossie document. `proposal` holds its Ossie fragment so that accepting restores it. |
| `edited_by_user` | Set when a person changes the element |

Unique on (`semantic_model_id`, `kind`, `key`). The document and the rows are reconciled after every write (add, delete, rename) by one tested function.

**Run report** (SMQ.2). A `report` JSON column on `semantic_model_runs`, version 1:

```ts
interface SemanticModelRunReport {
  version: 1;
  outcome: 'completed' | 'completed_with_warnings' | 'failed';
  datasets: { selected: number; generated: number; failed: { table: string; reasonCode: string; message: string }[] };
  relationships: { kept: number; rejected: number };
  metrics: { kept: number; rejected: number };
  validation: { fatal: string[]; warnings: string[]; autoFixes: string[] };
  review: { ran: boolean; skippedReason?: string; findings: { elementKey?: string; message: string }[] };
  phases: { name: string; status: 'done' | 'partial' | 'skipped' | 'failed'; llmCalls: number;
            promptTokens: number; completionTokens: number; warehouseQueries: number; ms: number }[];
}
```

Later issues add fields (for example `repairs`, SMQ.9); unknown fields are kept when a report is rewritten.

**Settings.** A `semanticModel` block in system settings, and per-phase models under `agentConfigs.semanticModel.<provider>.phases.<describe|relationships|metrics|verifier|repair|domains>`.

| Setting | Default | Issue |
|---|---|---|
| `semanticModel.profiling.sampleRows` | 1000 | SMQ.6 |
| `semanticModel.profiling.maxSampleValues` | 5 | SMQ.6 |
| `semanticModel.describe.columnsPerCall` | 40 | SMQ.6 |
| `semanticModel.proveRelationships.enabled` | true | SMQ.7 |
| `semanticModel.metrics.maxPerModel` | 15 | SMQ.8 |
| `semanticModel.metrics.dryRun.enabled` | true | SMQ.8 |
| `semanticModel.verifier.enabled` | true | SMQ.9 |
| `semanticModel.verifier.tokenBudget` | 30000 | SMQ.9 |
| `semanticModel.domains.enabled` | true | SMQ.19 |
| `semanticModel.domains.max` | 12 | SMQ.19 |

The per-phase keys need a schema change that the epic text did not name: `agentPhasesSchema` is built from `DATA_AGENT_PHASES` (`router`, `planner`, `sql`, `repair`, `verifier`, `explainer`, `chart`; `apps/api/src/common/types/agent-phases.ts`), so `describe`, `relationships`, `metrics` and `domains` do not validate today. SMQ.3 extends the schema for the semantic model block (section 9, open point 5).

### 5.5 Where traces and tokens go

One `llm_traces` row per LLM call, with phase, purpose, provider, model, reasoning effort, prompts, response, tokens and timing (SMQ.3). Prompts can hold sample values, so traces are sensitive: never logged, shown only to users who may read them. Logs and audit meta hold ids, element keys, counts, reason codes and timings.

### 5.6 Metric checks

Each check is deterministic, recorded in the element's evidence, and has a reason code on failure (SMQ.8).

| Check | Reason code on failure |
|---|---|
| Expression parses | `parse_error` |
| Every `dataset.field` exists | `column_missing` |
| The datasets it uses are connected by proven relationships | `no_join_path` |
| Not SUM or AVG of a key, a foreign key or a column profiled as unique | `aggregates_key` |
| Not AVG or SUM of a code-like column (postcode, year, phone, identifier by name or by profile) | `aggregates_code` |
| Not a plain single-column SUM, AVG, MIN, MAX or COUNT | `plain_aggregate` |
| Not the same normalised expression as another metric | `duplicate` |
| A dry run through the read-only validated path returns one non-null value | `dry_run_failed`, `returns_null` |

A `plain_aggregate` rejection is not wasted: it records the field's default aggregation (`sum`, `avg` or `count_distinct`) in Knecta extension data, so the information is kept without a metric. In the 0.3 export it becomes `extended_metadata.default_aggregation`. The SELECT builder in `semantic-model-score.ts` (`buildMetricSql`) turns an expression into a runnable query and is reused for the dry run.

### 5.7 Relationship proof steps

Each step runs on all columns of a composite key (SMQ.7).

1. **Target uniqueness.** The `to` columns are unique in the profile or by a count query. Not unique: `inconclusive`, reason `target_not_unique`.
2. **Containment.** The share of distinct `from` values present in `to`.
3. **Join probe.** The join returns at least one row. When the types differ, retry with both sides cast to text.
4. **Better than chance.** Containment against two decoy columns of the same type in the target dataset; the candidate must be clearly better. The margin is set in the PR and documented.
5. **Dense integer guard.** When both sides are small dense integer ranges, containment proves nothing: `inconclusive`, reason `dense_integer_keys`, unless a declared key or the name evidence supports the join.
6. **Orphans.** The count of `from` rows with no match is reported, not treated as a failure.

Outcome: `passed` is kept (as `accepted` only if declared and fully matching, otherwise `needs_review`), `inconclusive` is kept as `needs_review` with the reason, `failed` is not in the model and is stored as a rejected proposal. Cardinality comes from the proof: `from` unique gives one-to-one, otherwise many-to-one. A check that cannot run is `inconclusive`, never `passed`.

### 5.8 Domains

Added on 2026-12-21 (issues SMQ.19 to SMQ.21). The aim: generation suggests a domain for every dataset, a person can edit them, and the existing business ontology machinery shows them.

**Suggestion at generation (SMQ.19).**

1. **Step 1, deterministic.** Each business schema of the database is a candidate domain. Technical tables (migrations, audit, logs, version stamps; matched by name) are left unassigned.
2. **Step 2, one structured-output call** in a phase named `domains`. The model may keep a schema domain, rename it, split it by meaning, merge two, or leave a dataset unassigned. The result has from 2 to `semanticModel.domains.max` (12) domains and a short reason per dataset. The prompt carries dataset names, labels, schemas, the first sentence of each description and the proven relationships, never field names or sample values. Code sanitises the output: every dataset must exist, names are trimmed and de-duplicated, and the count is capped. When the call fails or returns nothing valid, the schema domains from step 1 are used and the fallback is recorded on the run report.

**Storage.** In the semantic model's Knecta extension data, so the Ossie document stays valid:

- Model level: `domains: [{ name, description, origin: schema|ai|user, status: suggested|accepted|edited }]`.
- Dataset level: `domain` (the domain name, a string) and `domain_reason` (one sentence). There is no confidence value.

These keys are display-only (`KNECTA_DISPLAY_ONLY_KEYS`): they are left out of the model hash, the element content and the inline shape, so they never reach the ontology graph or a prompt, and a domain change never makes an ontology out of date.

An accepted or edited domain is never overwritten by regeneration.

**Into the business ontology (SMQ.20).**

- The deterministic seed copies the dataset's domain to `knecta:domain` on the seeded entity concept. There is no model call in the seed. A backfill does the same for concepts that are still seeded drafts (`origin` `seeded`, `review_status` `draft`); an edit through the API does not change those fields today, so it cannot tell a draft a person edited, and it only sets a domain where none is set.
- New business endpoints: list domains; `domains/assign` (set or clear the domain of many concepts); `domains/rename` (a merge when the target name exists); and `domains/suggest`, which returns suggestions and writes nothing.
- The rule stays: no model output writes a concept or a domain. Only a signed-in user with `ontologies:write` through the business controller, and the deterministic seed, do (`apps/api/test/architecture/business-ontology.spec.ts`).

**As built (SMQ.20, #483).** The endpoints differ from the list above in these ways. Full behaviour is in [`ONTOLOGY.md`](../specs/ONTOLOGY.md#domains-smq20).

- There is a fourth write route, `domains/remove` (the concepts of a domain become unassigned; none is deleted), and a read route, `GET /business/domains`.
- The three writes need the layer version in `If-Match` (428 without it, 409 when stale), not a concept version.
- `domains/rename` merges when the target exists. Names are 1 to 60 characters and `Unassigned` is reserved.
- A deterministic fill, `POST /business/seed` with `mode: "fill_domains"`, gives the domain of its one mapped dataset to each entity concept that has none. It never changes a domain that is set. The `seedDomains` method, called only by the seed service, is its write path, so the seed has two methods (`seed`, `seedDomains`) in the architecture test.
- `domains/suggest` works in two steps: concepts that map to one dataset take its domain with no model call, then one structured call places the rest, at most 400 at a time. It sends concept names, display names, the first sentence of the description, parents and links, and nothing about data. It is rate limited (10 per user per minute). It writes nothing.
- The backfill is `node scripts/backfill-business-seed.mjs --fill-domains`. It is stricter than the endpoint: it skips concepts whose `origin` is not `seeded` or whose `review_status` is not `draft`. An edit through the API does not change those fields today, so it cannot detect a seeded draft that a person edited. It only sets a domain where none is set.

**Semantic model API (SMQ.19).** `GET /api/semantic-models/:id/domains` and `PUT /api/semantic-models/:id/domains`.

**Web (SMQ.21).** A Domains tab on the semantic model page (mock 5), a domain picker in the concept drawer, bulk "Assign domain" in Browse, rename and merge in the Domains view, and a "Suggest domains" dialog where a person reviews each suggestion before anything is saved.

## 6. Review experience

The mocks are static dark-theme HTML, with screenshots at 2x. Mocks 1 to 4 use an invented model, `retail_sales`; mock 5 uses the AdventureWorks sample database. All numbers and statuses are invented; layout and wording are what count. Real pages compose the UI kit (`apps/web/src/ui`) and the theme, per [UX-DESIGN-SYSTEM.md](../UX-DESIGN-SYSTEM.md); they must work on a phone, keep 44 px touch targets, hide write controls without `semantic_models:write`, and never load more than one page of elements at a time.

All five share one shell, built in SMQ.11: header with model name, spec version chip, "Valid against the Ossie schema" or "N schema problems", the edit version and the description; actions "Validate against Ossie", "Import" and "Export"; a review progress card; and tabs Overview, Datasets, Relationships, Metrics, Run report and YAML, each a route segment so a link opens it.

### 6.1 Mock 1: metrics review (SMQ.11)

![Mock 1: metrics review](../semantic-models/screens/01-metrics-review.png)

Every metric with the question it answers, its checks and a status. Filters with live counts (All, Needs review, Rejected by checks, Accepted) and search. Selecting a row opens a side panel with the expression, the question, the dry-run result, each check as Passed, Failed or Inconclusive with a plain sentence, synonyms, and Accept, Reject, Edit and View YAML. "Accept all that passed" and "Delete rejected" are bulk actions behind a confirmation with the count. Metrics of every scope (model and dataset) are listed, which fixes the hidden dataset metrics. Reason sentences come from one map shared with the other tabs. Open the HTML: [01-metrics-review.html](../semantic-models/mocks/01-metrics-review.html).

### 6.2 Mock 2: dataset and field editor (SMQ.12)

![Mock 2: dataset and field editor](../semantic-models/screens/02-dataset-field-editor.png)

Every Ossie property visible, forms first, YAML second, searchable and paged. Three columns on desktop: dataset list with status chips, dataset detail with unique keys (a "Proven unique" chip when the evidence says so) and the fields table, and a field panel. The field panel has a Form tab (display name, description, datatype, time dimension, expression, synonyms as chips, instructions for AI, examples, and an "Evidence from the data" box) and a YAML tab with problems marked on lines. Buttons: "Save and accept", "Save", "Reject". "Regenerate this dataset" is disabled until SMQ.16. Open the HTML: [02-dataset-field-editor.html](../semantic-models/mocks/02-dataset-field-editor.html).

### 6.3 Mock 3: relationships with evidence (SMQ.13)

![Mock 3: relationships with evidence](../semantic-models/screens/03-relationships-evidence.png)

How each join was found and the proof behind it. Filters: All, Declared in the database, Inferred, Not proven. Columns: from and to, cardinality, how it was found ("Declared key", "Inferred from names", "Suggested by the model"), proof as one sentence, and status. The side panel lists the proof steps (values found in the target, join probe, better than a decoy column, target unique, rows with no match), a plain explanation of the verdict, a note for AI, and Accept, Reject and "Run the proof again". Nothing is conveyed by colour alone. Open the HTML: [03-relationships-evidence.html](../semantic-models/mocks/03-relationships-evidence.html).

### 6.4 Mock 4: run report (SMQ.14)

![Mock 4: run report](../semantic-models/screens/04-run-report.png)

What was kept, what was rejected and why, the failed table, and the cost. Four tiles (Datasets, Relationships, Metrics, Ossie schema), a "Review these first" list (a failed table with "Retry this table", unproven relationship groups, metrics waiting), a "Rejected by checks" table, the steps of the run, and the cost (model calls, tokens in and out, warehouse queries, a link to traces). A run recorded before reports existed shows an empty state that says so. The same issue adds Cancel to the live run view and lets a person reopen a running or past run. Open the HTML: [04-run-report.html](../semantic-models/mocks/04-run-report.html).

### 6.5 Mock 5: domains with AI suggestions (SMQ.21)

![Mock 5: domains with AI suggestions](../semantic-models/screens/05-domains-suggestions.png)

The Domains tab of the semantic model page. It uses the AdventureWorks sample database, with invented counts and statuses. Each domain shows its datasets, a description, its origin (from the database schema, suggested by the model, or set by a person) and a status (suggested, accepted, edited). A person can accept, rename, merge, move a dataset to another domain, or leave it unassigned. Every suggestion shows its reason. The "Suggest domains" dialog lists the proposed changes with a checkbox each and applies only the ones a person ticks. Open the HTML: [05-domains-suggestions.html](../semantic-models/mocks/05-domains-suggestions.html).

**As built (SMQ.21, #484).** The built screen differs from the mock in three ways. The actions are on each card (Accept, Edit, and a menu with Merge into and Remove) instead of a left and right split. A confirmation comes before the AI call, because it uses tokens. The suggestion opens a review dialog ("Review the suggested domains") where each change has a checkbox and one **Apply selected** writes them. Behaviour: [`SEMANTIC-MODELS.md`](../specs/SEMANTIC-MODELS.md#domains-tab-smq21-484).

![The Domains tab as built, desktop, dark](../ux/screenshots/web-semantic-model-domains-desktop-dark.png)

## 7. The approach

### 7.1 Phases and order

Phase 10 (domains) starts when SMQ.4 and SMQ.6 are merged for its backend issues, and its web issue after SMQ.11. Phases 1 to 5 are backend and can start at once: SMQ.2, SMQ.3 and SMQ.4 have no prerequisite and can run in parallel. Phase 6 (the web screens) starts when SMQ.5 is merged. Each child issue is one branch, one worktree and one PR; the rules are in [AGENTS.md](../../AGENTS.md) ("Issue-driven development", "Worktree-based development").

| Phase | Purpose | Issues |
|---|---|---|
| 0 Reference | This document, the mocks, and the domains addendum | SMQ.1, SMQ.18 |
| 1 Stop the bleeding | A broken model cannot be saved; settings work; every write is validated against Ossie | SMQ.2, SMQ.3, SMQ.4 |
| 2 Review foundation | Element state, evidence and the review API | SMQ.5 |
| 3 Evidence | Profile before describing; grounded descriptions | SMQ.6 |
| 4 Prove | Proven relationships, proven metrics, verifier with one repair | SMQ.7, SMQ.8, SMQ.9 |
| 5 Measure | Gold score, thresholds and replay specs | SMQ.10 |
| 6 Review experience | The four screens and the shell | SMQ.11 to SMQ.14 |
| 7 Interchange | Import with dry run, export, validate | SMQ.15 |
| 8 Incremental | Regenerate one dataset without losing edits | SMQ.16 |
| 9 Spec migration | Ossie 0.3 export and conformance in CI | SMQ.17 |
| 10 Domains | Suggested, editable domains from semantic model to business concept | SMQ.19 to SMQ.21 |

### 7.2 The 21 issues

Domain is the main area of work; many issues also update docs.

| Issue | Title | Phase | Prerequisites | Domain |
|---|---|---|---|---|
| [#309](https://github.com/marinoscar/knecta/issues/309) SMQ.1 | Add the semantic model quality reference document and the UI mocks | 0 | none | docs |
| [#310](https://github.com/marinoscar/knecta/issues/310) SMQ.2 | Stop saving a broken model: block persist on fatal issues and store a run report | 1 | none | backend, database |
| [#311](https://github.com/marinoscar/knecta/issues/311) SMQ.3 | Fix the provider settings lookup and add per-phase models and LLM traces to generation | 1 | none | backend, database |
| [#312](https://github.com/marinoscar/knecta/issues/312) SMQ.4 | Validate every semantic model against the official Ossie JSON Schema and expose the spec version | 1 | none | backend |
| [#313](https://github.com/marinoscar/knecta/issues/313) SMQ.5 | Add element review state and evidence: table, API and bulk actions | 2 | SMQ.2 | database, backend |
| [#314](https://github.com/marinoscar/knecta/issues/314) SMQ.6 | Profile tables before describing them and make dataset descriptions grounded | 3 | SMQ.3 | backend |
| [#315](https://github.com/marinoscar/knecta/issues/315) SMQ.7 | Prove every relationship against the data before it enters the model | 4 | SMQ.5, SMQ.6 | backend |
| [#316](https://github.com/marinoscar/knecta/issues/316) SMQ.8 | Generate fewer, proven metrics: one metrics phase, deterministic checks and a dry run | 4 | SMQ.5, SMQ.6 | backend |
| [#317](https://github.com/marinoscar/knecta/issues/317) SMQ.9 | Add a verifier with one repair pass to the generation graph | 4 | SMQ.7, SMQ.8 | backend |
| [#318](https://github.com/marinoscar/knecta/issues/318) SMQ.10 | Measure generation: score against gold with thresholds and offline specs | 5 | SMQ.7, SMQ.8 | backend |
| [#319](https://github.com/marinoscar/knecta/issues/319) SMQ.11 | Rebuild the semantic model page shell and add the metrics review screen | 6 | SMQ.4, SMQ.5 | web |
| [#320](https://github.com/marinoscar/knecta/issues/320) SMQ.12 | Dataset and field editor: show every Ossie property and edit through forms | 6 | SMQ.11 | web |
| [#321](https://github.com/marinoscar/knecta/issues/321) SMQ.13 | Relationships tab: show how each join was found and the proof behind it | 6 | SMQ.7, SMQ.11 | web, backend |
| [#322](https://github.com/marinoscar/knecta/issues/322) SMQ.14 | Run report tab, cancel a run, and reopen a running or past run | 6 | SMQ.2, SMQ.11 | web |
| [#323](https://github.com/marinoscar/knecta/issues/323) SMQ.15 | Import with dry run, YAML or JSON export, and Validate against Ossie | 7 | SMQ.4, SMQ.11 | backend, web |
| [#324](https://github.com/marinoscar/knecta/issues/324) SMQ.16 | Regenerate one dataset or retry a failed table without losing human edits | 8 | SMQ.5, SMQ.9 | backend, web |
| [#325](https://github.com/marinoscar/knecta/issues/325) SMQ.17 | Ossie 0.3 export adapter and a conformance check in CI | 9 | SMQ.4 | backend |
| [#481](https://github.com/marinoscar/knecta/issues/481) SMQ.18 | Document domains, add the domains mock and remove product names from the reference document | 0 · Reference | none | docs |
| [#482](https://github.com/marinoscar/knecta/issues/482) SMQ.19 | Suggest domains during generation and store them in the semantic model | 10 · Domains | SMQ.4 (#312), SMQ.6 (#314) | backend |
| [#483](https://github.com/marinoscar/knecta/issues/483) SMQ.20 | Domains in the business ontology: seed from the semantic model, assign, rename, suggest | 10 · Domains | SMQ.19 (#482) | backend |
| [#484](https://github.com/marinoscar/knecta/issues/484) SMQ.21 | Domains in the web app: Domains tab, concept picker, bulk assign, rename and suggest review | 10 · Domains | SMQ.11 (#319), SMQ.19 (#482), SMQ.20 (#483) | web |

Notes on order:

- SMQ.2 adds the `report` column and SMQ.5 adds the elements table, so there are two migrations; SMQ.3 may add a third for traces (decided in its PR).
- SMQ.7 and SMQ.8 are independent of each other and can run in parallel once SMQ.5 and SMQ.6 are merged.
- SMQ.13 includes a small backend part (`POST .../elements/:elementId/recheck`), so it needs the backend and frontend agents in sequence.
- SMQ.19 stores domains in the semantic model; SMQ.20 copies them to concepts and adds the business endpoints; SMQ.21 is the web part. They run in that order.
- Under [CLAUDE.md](../../CLAUDE.md) the main session files issues and creates worktrees; subagents do the domain work.

### 7.3 What each phase changes for a user

After phase 1 a bad model can no longer appear as `ready`, and settings work. After phase 4 every join and metric has a status and a stored proof, and there are far fewer metrics. After phase 6 a reviewer sees all of it and can accept, reject, edit and bulk-delete. Phases 7 to 9 add interchange, incremental regeneration and the 0.3 export.

## 8. How it is measured

No issue needs a paid run. The repository rule is explicit: a change to prompts, routing, grounding or verification is measured before merge and the PR says how, and a paid benchmark that was not run is reported as "not run" with the reason ([AGENTS.md](../../AGENTS.md), "Data Agent rules"). No paid benchmark run is planned for this epic, so the plan does not depend on one.

| Layer | How | Needs a model key |
|---|---|---|
| Deterministic steps (profiling, relationship proof, metric checks, validators, merge rules) | Unit and integration tests on the built-in fixture suite database (`knecta-fixture`, [BENCHMARKS.md](../specs/BENCHMARKS.md)) | No |
| Model steps | Graph tests with a stubbed chat model; SMQ.10 adds a replay spec that runs the whole graph on the fixture with recorded answers checked into the repo | No (re-recording the answers needs one) |
| Score against gold | Pure functions extending `semantic-model-score.ts`: relationships, primary keys, unique keys, time dimensions, datatype accuracy, metric precision by evaluated value, count of rejected proposals by reason code | No |
| Component check | `semantic_model_vs_gold` reports the new figures; `app benchmarks checks --wait` | No |
| Paid generation run | Reported as run or "not run" | Yes, optional |

**Thresholds** for the replayed run, set in SMQ.10: relationships F1 at least 0.95, primary keys F1 at least 0.95, metric precision at least 0.8, no fatal validation issue. Extra floors are set at the first measured values (below). A threshold is never lowered silently later.

**First measured baseline (SMQ.10, #318).** Measured on the fixture suite with **hand-recorded stub answers** (`answers/knecta-fixture.json`, `source: hand_recorded_stub`). It measures the deterministic pipeline, not model quality: the answers were written by hand, so these figures say nothing about how a real model performs. Command: see [TESTING.md](../TESTING.md), "Generation replay".

| Element | Result |
|---|---|
| Relationships | precision 1.0, recall 1.0, F1 1.0 (18 of 18) |
| Primary keys | F1 1.0 |
| Metrics | precision 0.80, recall 1.0, F1 0.8889 (3 gold metrics matched through default aggregation) |
| Unique keys | precision 0.5, recall 1.0, F1 0.6667 (`customers(email)` is unique in the data but not in gold) |
| Time dimensions | F1 1.0 (9 of 9) |
| Datatype accuracy | 1.0 (66 of 66) |
| Rejected proposals | 6 (`plain_aggregate` 5, `duplicate` 1) |
| Fatal validation issue | none |

All thresholds above are met. The floors for unique keys, time dimensions, datatype accuracy and metric recall are set at these values. **A recording from a real model was not run**: no LLM key was provided by the owner. Until one is, this baseline guards against regressions in the pipeline only.

Grading stays deterministic: no model judges another model's output. The grading code stays pure and shared, in line with the one-scorecard rule for benchmarks.

**Acceptance of the epic**

- [ ] No run can save a model with a fatal issue.
- [ ] Every stored model validates against the pinned Ossie schema.
- [ ] Every relationship and metric in a generated model has a check status and evidence.
- [ ] On the fixture suite, with replayed answers: relationships F1 at least 0.95, primary keys F1 at least 0.95, metric precision at least 0.8 (or the thresholds SMQ.10 records, with the reason).
- [ ] A reviewer can accept, reject and bulk-delete elements, edit through forms, and see a run report, on desktop and on a phone.
- [ ] A dataset can be regenerated without losing accepted or edited elements.
- [ ] A model exports in the Ossie 0.3 shape and passes the pinned 0.3 schema in CI.

## 9. Decisions taken and open questions

### 9.1 Decisions taken

These are the choices written into the epic. The owner can change them here before the affected issue starts.

| Decision | Choice | Reason |
|---|---|---|
| Stored spec version | Stay on Ossie 0.1.1; add a 0.3 export adapter (SMQ.17) | 0.3 is unreleased and mutable. Storage moves only after a tagged release, in its own epic. |
| Review states | Three (`needs_review`, `accepted`, `rejected`) plus an `edited_by_user` flag | A fourth state would duplicate the flag. |
| Rejected elements | Kept as proposals outside the document until "Delete rejected" | The export stays clean and a rejection can be undone. |
| Plain single-column aggregates | Not metrics; recorded as the field's default aggregation | The Data Agent can write `SUM(amount)` itself. |
| Where metrics are generated | Once per model, after relationships are proven | A metric is a business measure, not a property of one table. |
| Paid benchmark | Not required for any child issue | Deterministic and replayed tests carry the proof. |
| Many-to-many junctions | Two many-to-one relationships through the junction dataset, junction flag in Knecta extension data (SMQ.7) | Ossie 0.3 has no many-to-many. Decided in the issues; the owner can still change it. |
| Per-phase settings schema | The semantic model block gets its own phase list (SMQ.3) | The Data Agent list does not fit. Decided in the issues. |
| Spec version pin | Vendor the schema from the final 0.1.1 tag when one exists and is identical, else from the pinned tag, and record which (SMQ.4) | Decided in the issues. |
| Domain storage | In the semantic model's Knecta extension data, copied to `knecta:domain` by the deterministic seed (SMQ.19, SMQ.20) | The Ossie document stays valid and no model call enters the seed. |
| Domain suggestions | Suggest only; a model never writes a concept or a domain | Keeps the business ontology write rule. |

### 9.2 Open questions for the owner

1. **Confirm the three-state review model** and the rule that a rejected element stays a proposal until deleted.
2. **Confirm "stay on 0.1.1, export 0.3".** The alternative is to migrate storage now and accept that the standard can change under us.
3. **Many-to-many junctions** (decided in SMQ.7, confirm). Discovery already detects them. Ossie 0.3 has no many-to-many cardinality. SMQ.7 keeps a junction as two many-to-one relationships through the junction dataset, each proven on its own, and records the junction flag in Knecta extension data. Confirm, or say that junction output should be dropped.
4. **Metric cap.** The default of 15 per model is a starting point with no measurement behind it. Confirm or give a number.
5. **Per-phase settings schema** (decided in SMQ.3, confirm). Phase names `describe`, `relationships`, `metrics` and `domains` are new and need a schema extension (section 5.4). SMQ.3 gives the semantic model block its own phase list. Confirm, or ask for the Data Agent list to be reused.
6. **Spec version pin** (decided in SMQ.4, confirm). The code pins the tag `osi-0.1.1-rc1`; its content is spec version 0.1.1. SMQ.4 vendors the schema from the final 0.1.1 release tag when one exists and its schema is identical, and otherwise from the pinned tag, and records which.
7. **Domains on an existing ontology.** Should domains suggested for the semantic model also be applied to an ontology that already exists, or only at seed time and on request? Default taken: only at seed time, by backfill for concepts that are still seeded drafts, and on request through Suggest domains. Nothing overwrites a domain that is set. **Answered in SMQ.20:** an existing ontology gets domains on request only: the fill (`mode: "fill_domains"`) for concepts without one, the `--fill-domains` backfill for concepts that are still seeded drafts (it cannot detect a draft a person edited, because an API edit does not change `origin` or `review_status`), and Suggest domains. Nothing runs automatically after the first seed, and the fill never changes a domain that is set.

## 10. Out of scope

- Mining query history for joins and metrics. Worth a later epic; it needs a SQL parser and access to warehouse query logs.
- Moving stored models to Ossie 0.3. After a tagged release, in its own epic.
- Changing the Data Agent, the ontology graph or the business ontology beyond the readers named in SMQ.4 and SMQ.8.
- PII tagging and table-family detection (copies of a schema such as `OLD_` and `NEW_`). The earlier SMQ sketch in [ontology-landscape-2026-12.md](ontology-landscape-2026-12.md) proposed these; they are deferred here, not dropped.
- A paid benchmark run, and public packs (they have no gold model).
- Provider or model choice in the generation wizard.

## 11. References

Repository files cited:

- [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md), [DATA_AGENT.md](../specs/DATA_AGENT.md), [ONTOLOGY.md](../specs/ONTOLOGY.md), [BENCHMARKS.md](../specs/BENCHMARKS.md), [SETTINGS.md](../specs/SETTINGS.md), [UX-DESIGN-SYSTEM.md](../UX-DESIGN-SYSTEM.md)
- [data-agent-v2.md](data-agent-v2.md), [ontology-landscape-2026-12.md](ontology-landscape-2026-12.md)
- Mocks: [01-metrics-review.html](../semantic-models/mocks/01-metrics-review.html), [02-dataset-field-editor.html](../semantic-models/mocks/02-dataset-field-editor.html), [03-relationships-evidence.html](../semantic-models/mocks/03-relationships-evidence.html), [04-run-report.html](../semantic-models/mocks/04-run-report.html), [05-domains-suggestions.html](../semantic-models/mocks/05-domains-suggestions.html)
- Domains code: `apps/api/src/ontologies/business/` (`business-seed.ts`, `business-seed.service.ts`, `business.types.ts`, `business-validator.ts`, `business-slices.ts`), `apps/web/src/components/ontologies/business/` (`ConceptDrawer.tsx`, `ConceptOverviewTab.tsx`, `domainsModel.ts`)

External:

1. Apache Ossie: <https://github.com/apache/ossie> (commit `ac32edb`, read 2026-12-21). Upstream to track: `docs/spec_changes.md`, `ROADMAP.md`.
