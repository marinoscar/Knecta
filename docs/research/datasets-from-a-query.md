# Datasets from a query

**Date:** 2026-12-23. **Status:** design record of epic [#666](https://github.com/marinoscar/knecta/issues/666). Routes and changes are described as **planned**, unless a section says it is built. How the product behaves today is in the specs. What was delivered is listed at the end ([As delivered](#as-delivered)).

This is the reference for child issues [#667](https://github.com/marinoscar/knecta/issues/667) to [#677](https://github.com/marinoscar/knecta/issues/677). It is binding: build from it. Where an issue or a mock differs from this document, this document wins; section 21 lists the points where it does. The owner decided the two points that changed something approved or told (section 21, points 1 and 13), and the branch the epic is built on (section 19), on 2026-12-23.

**Mocks:** [gallery](../ux/mocks/semantic-model-query-datasets/README.md), seven screens in the dark theme. The data in them is invented.

| # | Mock | Issue |
|---|---|---|
| 01 | [Add dataset: the third choice](../ux/mocks/semantic-model-query-datasets/01-add-dataset-choice.png) | #672 |
| 02 | [Ask AI](../ux/mocks/semantic-model-query-datasets/02-query-ask-ai.png) | #671, #672 |
| 03 | [Test query](../ux/mocks/semantic-model-query-datasets/03-query-tested.png) | #669, #672 |
| 04 | [A write is blocked](../ux/mocks/semantic-model-query-datasets/04-write-blocked.png) | #669, #672 |
| 05 | [Two connections](../ux/mocks/semantic-model-query-datasets/05-two-connections.png) | #676 |
| 06 | [Dataset editor with a query](../ux/mocks/semantic-model-query-datasets/06-dataset-editor-form.png) | #672 |
| 07 | [Phone: the query step](../ux/mocks/semantic-model-query-datasets/07-phone-query.png) | #672 |

## 1. Background

### 1.1 What is asked

A person defines one dataset over two or more tables by writing, or asking AI for, one read-only query; tests it in the editor; and relies on Knecta to refuse anything that changes data and to report when the query stops working.

The owner's words:

- "How does the editor can handle having an dataset that requires two or more tables for the Semantics?"
- "What about tables from different databases or even connections?? Is that supported by the spec?"
- "we need to have an AI assistant that we can ask in natural language and will help to create the query"
- "we need to have a way to test it from the editor and make sure it is only read online no edit, no delete, no insert only read"
- "make sure to include the validation for this queries in the Doctor feature we have to make sure that we can spot if anything breaks at any point"

### 1.2 The state at the start of the epic

Paths are under `apps/api/src/` unless noted. Read from `main` before #639 of [epic #635](https://github.com/marinoscar/knecta/issues/635) was merged; the branch this epic is built on has it since 2026-12-23 (section 19). #647, #648 and #649 are not merged.

- A dataset `source` is the string `database.schema.table` (`semantic-models/agent/describe/describe-output.ts`).
- The 0.1.1 schema describes `source` as "table/view (database.schema.table) or query". The editor (`apps/web/src/components/semantic-models/authoring/dataset/DatasetForm.tsx`, `datasetDraft.ts`) only requires a non-empty Source, so a query can be saved today and is then misread.
- Code that reads `source` as a table: `splitSource` (`semantic-models/regeneration/regeneration-types.ts`), `catalogTable` (`semantic-models/elements/element-check.service.ts`), `sameSource` (`semantic-models/elements/candidate-fragment.ts`), `ontologies/value-index/field-selection.ts`, `semantic-models/interchange/import-document.ts`, `datasetOfTable` (`data-agent/agent/sql/sql-analysis.ts`) and its callers, the prompts that print `Source:`, the graph builders in `ontologies/utils/`, and the Doctor's `checks/warehouse-checks.ts`, `checks/model-checks.ts` and `dependency-index.ts`. #639 replaces the parsing copies with one module, `semantic-models/sources/dataset-source.ts`.
- Read-only machinery: `validateReadOnly` (`connections/drivers/read-only-sql.ts`), an engine layer in each driver, `DiscoveryService.executeQuery` and `validateQuery` (`discovery/discovery.service.ts`), and `runValidatedQuery` (`data-agent/agent/utils/validated-query.ts`) for agent SQL.
- The Doctor checks tables and columns against the catalog in its quick check-up and runs SQL only in its full examination.
- Workaround today: a database view added with "From a table". It needs someone who can create views, and cannot span two systems.

## 2. What Ossie says

Read from `core-spec/spec.md` of [Apache Ossie](https://github.com/apache/ossie) ("Source", "Name Resolution") and the vendored schemas (`apps/api/src/semantic-models/agent/osi/schema/`). Knecta stores 0.1.1 and exports 0.1.1 or 0.3.0.dev0.

- `source` is "a reference to a table or view, or a query". "A string `source` can name a table or view, or contain a query. Its interpretation is consumer-specific." So a dataset from a query is valid Ossie, and what a query may contain is Knecta's decision.
- The structured form of 0.3.0.dev0 (`kind: table`, `identifier`) names one table or view. A query stays a string in both versions.
- A field expression refers to a column of the dataset's source; keys and relationship columns refer to fields. This holds for the result columns of a query.
- Not supported: "a dataset that uses another dataset as its `source`". A dataset query names real tables, never a dataset of the model.
- Relationships and model-scoped metrics name datasets and fields, wherever the datasets live. The specification has no connection object and says nothing about how anything runs. Running a query over two connections is Knecta's design.
- "Core semantics MUST NOT depend on extensions." The query text is the `source` string; the Knecta extension only marks the kind and the sources.

## 3. Principles

Binding for every child issue.

1. **Valid Ossie.** The query is the dataset's `source` string. The stored document validates against the schema of its version, with and without Knecta's extension.
2. **Read-only by construction, in layers.** Knecta parses the query and refuses anything that is not one `SELECT` before a connection opens; the query runs with the strongest read-only protection the engine offers, a time limit and a row limit; the connection's login should only be able to read. A statement that cannot be parsed is refused, never run on a guess. What each engine gives for the second layer is in section 9.3.
3. **One query, real tables.** One statement. It reads tables and views of the model's sources. It never names a dataset.
4. **A person saves; AI drafts.** AI returns text into the editor. Nothing is stored in the model until a person with `semantic_models:write` saves. No MCP tool, Data Agent node or job creates or changes a dataset query.
5. **AI sees names, never data.** The draft prompt holds table and column names, types, keys, comments and the saved generation context. Knecta never adds a value, a sample or a test result.
6. **Test rows are for the person only.** Returned to the caller; never stored, logged, audited, traced or sent to a model.
7. **The Data Agent rules hold.** The model never writes or sees a dataset's query; code supplies it as a named relation. A join between datasets is a declared relationship. Agent SQL goes through `runValidatedQuery`.
8. **The Doctor rules hold.** It reads only, makes no model call and holds no values or SQL. A check that cannot run is `inconclusive`, never healthy.
9. **Nothing fails silently.** A step that cannot run is `inconclusive` or `not_checked` with a reason code.
10. **Table datasets are unchanged.** Models without a query dataset behave, export and prompt exactly as before.
11. **Nothing sensitive in logs or audit:** no query text, request text, row or value. Ids, names, codes, counts and timings only.
12. **A change to Data Agent prompts, routing, grounding or verification is measured** by the component checks and the offline specs. A paid answer benchmark runs only when the owner provides a key and budget, and is otherwise reported as not run.

## 4. Decisions

1. A query dataset is built in the product, next to database views, not instead of them. The choice screen still steers different entities to one dataset each with relationships (owner approved the mock).
2. Two steps, not one form: the query must run before fields exist.
3. A passed test of the current text is required before the dataset step, and the server tests again on create. It never trusts the client's result.
4. A primary key is required for a query dataset, and the check proves it unique.
5. Test shows real rows to the person testing (50 by default). Columns that match `dataAgent.valueIndex.denyPatterns` are hidden. The owner approved the mock with rows; the masking is an addition of this epic, which the owner kept on 2026-12-23, `email` included (section 21, point 13).
6. The AI assistant is a conversation that edits one query. The history is sent by the client; there is no conversation store.
7. AI never runs a query, and its output passes the same read-only check before it is shown.
8. One statement, `SELECT` or `WITH … SELECT`. No procedure call, no locking clause, no `SELECT … INTO`.
9. The query is written in the SQL of its database for one source, and in DuckDB SQL over several. It is not translated.
10. The model in the Data Agent never sees the dataset's query; prompts show the dataset and its fields.
11. Joins inside a dataset's query are not join-checked at answer time. They are the dataset's definition, written by a person and checked at authoring time. #674 adds this sentence to the Data Agent rules of `AGENTS.md`.
12. A query dataset and a table dataset may read the same table. Two query datasets with the same normalised text may not.
13. Changing a query so that a field's column disappears is refused until the field is removed or remapped.
14. The Doctor's quick check-up runs a zero-row dry run per query dataset (confirmed against the Doctor spec, section 15.1).
15. Feature switches are system settings in the admin panel, on by default.
16. Over several sources, an input over the row cap is `inconclusive`, never a result over part of the rows.
17. Exports keep the query as a string. A cross-source query is listed as a lossy mapping, because it runs only inside Knecta.

## 5. Terms

| Term | Meaning |
|---|---|
| Table dataset | A dataset whose `source` names one table or view |
| Query dataset | A dataset whose `source` is a query |
| Dataset query | That query |
| Source, source key | As in [semantic-models-across-connections](https://github.com/marinoscar/knecta/issues/635): one `(connection, database)` of a model and its stable slug. The record is [semantic-models-across-connections.md](semantic-models-across-connections.md), from epic #635's branch |
| Reads | The tables a query reads, derived by parsing, never stored |
| Relation | What stands after `FROM` for a dataset in generated SQL |
| Cross-source query | A query that reads tables of two or more sources |

## 6. Data model

**No new table and no migration.** The query lives in the model document, the extension values beside it, and the element rows of `semantic_model_elements` already hold the review and check state of a dataset. The sources are epic #635's `semantic_model_sources`.

```yaml
datasets:
  - name: customers
    source: |
      SELECT c.customer_id, c.full_name, d.segment
      FROM shop.public.customers c
      JOIN shop.public.customer_details d ON d.customer_id = c.customer_id
    primary_key: [customer_id]
    custom_extensions:
      - vendor_name: COMMON
        data: '{"knecta":{"source_kind":"query","source_keys":["shop-warehouse"]}}'
    fields:
      - name: customer_id
        expression: { dialects: [ { dialect: ANSI_SQL, expression: customer_id } ] }
```

| Extension value | Rules |
|---|---|
| `source_kind` | `"query"`. Absent on a table dataset |
| `source_keys` | Every source the query reads. One entry until #676. A query dataset has `source_keys` and no `source_key` |

Both are written through `agent/osi/knecta-extensions.ts`, are part of the model hash (another source is other data), are never merged into `ai_context` and never reach a prompt. The query text is never copied into the extension. `engine` (`connection` or `duckdb`) is derived from the number of sources and not stored.

### 6.1 The parser result (#668)

`parseDatasetSource(dataset, sources = [])` comes from #639, in `semantic-models/sources/dataset-source.ts`. Before #668 it returned `DatasetSource | null`:

```ts
interface DatasetSource {
  sourceKey: string | null;    // null: it cannot be told which source
  connectionId: string | null;
  database: string | null;     // from `source`, else from the source of the model
  schema: string;
  table: string;
}
```

Null meant the text names no table, a query included: a text that starts with `(`, `select` or `with` was not split, unless it starts with the database of one of the model's sources. #668 made the result a tagged one, `ParsedSource`:

```ts
type ParsedSource =
  | { kind: 'table'; sourceKey: string | null; connectionId: string | null; database: string | null; schema: string; table: string }
  | { kind: 'query'; sourceKeys: string[]; engine: 'connection' | 'duckdb'; sql: string }
  | { kind: 'none' }; // names no table and is not a query: not checkable, never guessed
```

A query is never split at dots. The text is classified **before** it is split, in this order:

1. The extension says `source_kind: "query"`: a query.
2. After comments, spaces and opening parentheses, the text starts with the word `SELECT` or `WITH`: a query, unless it reads as `database.schema.table` of a database of one of the model's sources.
3. Otherwise #639's table rules; what names no table is `none`.

Beside it: `datasetTable` (the table of a table dataset, else null), `isQueryDataset`, `statedSourceKeys` (the stated `source_keys`) and `setQuerySources` (writes `source_kind` and `source_keys` and removes `source_key`; `setSourceKey` skips a query dataset). A query dataset that states no keys, in a model with one source, has that source.

A query found by rule 2 that does not parse is refused with `not_parsed`; it is not run.

## 7. Settings and limits

New block `semanticModel.queryDatasets` in `common/schemas/settings.schema.ts`, settable through the system settings API since #668; the card at Administration > Semantic models comes with #672.

| Key | Default | Range | Effect |
|---|---|---|---|
| `enabled` | `true` | | Off: no route creates, changes, tests or drafts a query dataset (403 `QUERY_DATASETS_DISABLED`). Stored ones keep working |
| `maxQueryLength` | 20,000 characters | 1,000 to 100,000 | Longer is `query_too_long` |
| `testRowLimit` | 50 | 1 to 200 | Rows a test returns |
| `testTimeoutSeconds` | 30 | 5 to 300 | Time limit of each statement of a test or check |
| `ai.enabled` | `true` | | Off: no AI draft (403 `QUERY_DRAFT_DISABLED`); the web hides Ask AI |

Also new: `ontologyDoctor.quick.maxQueryDatasets` (50; 1 to 500), and the phase `queryDraft` in `SEMANTIC_MODEL_PHASES` (`common/types/agent-phases.ts`).

| Other limit | Value |
|---|---|
| Draft request | 2,000 characters |
| Draft history | 10 turns |
| Draft catalog | at most 40 tables and about 12,000 tokens (characters ÷ 4), constants in code |
| Test and draft rate | 20 per user per minute each (429 `RATE_LIMITED`) |
| Cross-source input rows | `dataAgent.research.intermediateRowCap` (10,000), as #649 applies it |
| DuckDB memory and threads | `DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS` |

## 8. Routes

All under `/api/semantic-models/:id`, `semantic_models:write` unless said otherwise. The test route (8.1) and the draft route (8.2) are built; the others are planned.

### 8.1 Test (#669)

Built. `POST /dataset-queries/test`. Body `{ sql, sourceKeys? }`. Stores nothing. The code is `semantic-models/dataset-queries/`; the spec is [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md), "Testing a dataset query".

Order of work:

1. `analyzeDatasetQuery` (section 9). Any problem stops here and **no connection is opened**. A read-only problem answers `blocked`. A table rule problem (`unknown_table` only) answers `failed`: `read_only` passes and `tables_exist` fails.
2. The tables against the live catalog. A missing one: `failed`, `unknown_table`.
3. Columns and types by a zero-row run (section 12.2). A column name that is empty or used twice: `failed`, and no row is read.
4. `SELECT * FROM (<sql>) AS q LIMIT <testRowLimit + 1>`; at most `testRowLimit` rows are returned.
5. `SELECT COUNT(*) AS n FROM (<sql>) AS q`. When it gives no count: `rowCount: null`, `rowCountReason` `"timeout"` or `"unavailable"`.

Steps 3 to 5 run in one session of their own, outside the pool, with `testTimeoutSeconds` on each statement.

```json
{ "status": "passed",
  "checks": [ { "name": "read_only", "outcome": "passed" },
              { "name": "tables_exist", "outcome": "passed" },
              { "name": "runs", "outcome": "passed" },
              { "name": "column_names", "outcome": "passed" } ],
  "problems": [],
  "columns": [ { "name": "customer_id", "dataType": "integer", "fromTable": "shop.public.customers" },
               { "name": "email", "dataType": "character varying", "hidden": true } ],
  "reads": [ { "sourceKey": "shop-warehouse", "database": "shop", "schema": "public", "table": "customers" } ],
  "rows": [ [1042, "[hidden]"] ],
  "rowCount": 1284, "rowCountReason": null, "truncated": true, "durationMs": 412,
  "readOnlyLogin": true, "readOnlySession": "in_place" }
```

| Field | Rules |
|---|---|
| `status` | `read_only` failed: `blocked`. Else another check failed: `failed`. Else a check `inconclusive` or `not_run`: `inconclusive`. Else `passed` |
| `checks[].outcome` | `passed`, `failed`, `not_run`, `inconclusive`, with `code` when failed or inconclusive |
| `problems[]` | `{ code, line?, column?, table?, columnName?, suggestion?, engineCode? }`. `column` is the position in the line; `columnName` a result or table column. Codes: those of section 9.2 except `write_requested`, plus `duplicate_column`, `unnamed_column`, `unknown_column`, `query_failed`, `write_refused` |
| `suggestion` | The nearest name by edit distance from the catalog; names only |
| `columns[]` | `{ name, dataType, fromTable?, hidden? }`. `fromTable` only when the engine traces the column to one table the query reads; never guessed |
| `rows`, `rowCount`, `rowCountReason`, `truncated` | Filled only when `status` is `passed` |
| `readOnlyLogin` | `true`, `false`, `"unknown"` (section 9.3) |
| `readOnlySession` | `in_place`, `not_offered`, `not_checked` (section 9.3) |

A check that cannot run is `inconclusive`, never `passed`, with the code `connection_unavailable`, `timeout`, `permission_denied`, `not_supported`, `columns_unknown` or `database_unknown`. Database error text is reduced to a code, a position and a name of the query; it is never returned or logged.

| Status and code | When |
|---|---|
| 403 `QUERY_DATASETS_DISABLED` | Switched off |
| 404 | Unknown model |
| 422 `QUERY_TOO_LONG` | Over `maxQueryLength` |
| 422 `SOURCE_REQUIRED` | `sourceKeys` is absent and the model has several sources, or none |
| 422 `SOURCE_NOT_FOUND` | No source of the model has that key |
| 422 `MULTI_SOURCE_NOT_SUPPORTED` | More than one source key, until #676 |
| 422 `SOURCE_NOT_DISCOVERABLE` | The source's type has no catalog Knecta can read |
| 429 `RATE_LIMITED` | Over 20 per minute |

The route never answers 503: a connection that is down is a 200 `inconclusive`. `from-query` (#670) maps that to 503 itself (section 8.3).

Audit `semantic_model.dataset_query_tested`: model id, source keys, status, column count, row count, duration.

#676 adds `inputs: [{ sourceKey, table, rows, durationMs }]` and `joinMs`.

### 8.2 Draft (#671)

Built. `POST /dataset-queries/draft`. The code is `semantic-models/dataset-queries/dataset-query-draft.*.ts`; the spec is [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md), "Drafting a dataset query with AI".

Body, no other key: `{ request (1 to 2,000 characters), currentSql?, sourceKeys?, history?: [{ role: "user"|"assistant", text }] }`. History is at most 10 turns of at most 4,000 characters each.

Response `{ sql, explanation, reads, changed: [{ line }], problems: [{ code, line, column, table?, suggestion? }], traceId }`. `sql` is null when no acceptable query was produced. A request to change data gives `sql: null` and the problem `write_requested`. `problems` is empty when the model wrote no query and did not say the request was a write.

Order of work: rate limit, switches, model, `currentSql` length, source, chat model (before any catalog read), catalog, model call, check, one retry.

| Status and code | When |
|---|---|
| 400 | Invalid body |
| 403 `QUERY_DATASETS_DISABLED`, `QUERY_DRAFT_DISABLED` | Switched off |
| 404 | Unknown model |
| 409 `MODEL_SOURCE_MISSING` | The model has no source |
| 409 `LLM_NOT_CONFIGURED` | No chat model can be built |
| 422 `QUERY_TOO_LONG` | `currentSql` over `maxQueryLength` |
| 422 `SOURCE_REQUIRED`, `MULTI_SOURCE_NOT_SUPPORTED`, `SOURCE_NOT_FOUND` | As the test |
| 422 `CONTEXT_EXCEEDS_MODEL_WINDOW` | The context does not fit the model |
| 429 `RATE_LIMITED` | Over 20 per minute |
| 502 `DRAFT_FAILED`, `DRAFT_INVALID_RESPONSE` | The model call failed, or its answer could not be read |
| 503 `CATALOG_UNAVAILABLE` | The catalog cannot be read, or the source's type or engine is not supported (`details.reason`) |

Audit `semantic_model.dataset_query_drafted`: model id, source keys, table counts, refine, history turns, outcome, calls, problem codes, trace id. Never the request or a query.

### 8.3 Create (#670)

Built. `POST /elements/from-query`, `semantic_models:write`, `If-Match` model version. Body `{ sql (1-100,000), name (1-500), sourceKeys? (at most 20), primaryKey (result columns, at most 50) }`, no other key.

Order: the rate limit (the 20 per user per minute of the test); `If-Match`; the model; a given primary key; the name and same-query conflicts. Nothing runs before these pass. Then the test of 8.1 runs on the server. A client result is never taken. Then the primary key is matched to the result columns, the dataset is built (one field per result column: name, data type, expression = the column; `source` = the query text; the extension values), checked (8.4) and stored: origin `user`, `needs_review`, with the outcome of the check on its row.

201 `{ modelVersion, element, fields, relationships: [], fragment, warnings: [{ code, message }], check: { status, reasonCode, evidence } }`.

| Status and code | When |
|---|---|
| 400 | Invalid body |
| 403 `QUERY_DATASETS_DISABLED` | Switched off (or no permission) |
| 404 | Unknown model |
| 409 `MODEL_VERSION_STALE` / 428 | Stale or absent `If-Match` |
| 409 `MODEL_EMPTY` | The model has no document |
| 409 `ELEMENT_EXISTS` | The name is taken, or a query dataset has the same normalised text |
| 422 `PRIMARY_KEY_REQUIRED` | No primary key, or a name that is not a result column (`details.unknownColumns`) |
| 422 `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_FAILS` | The server-side test is `blocked` or `failed` (`details.problems`) |
| 422 `QUERY_TOO_LONG`, `SOURCE_REQUIRED`, `SOURCE_NOT_FOUND`, `MULTI_SOURCE_NOT_SUPPORTED`, `SOURCE_NOT_DISCOVERABLE` | As for the test |
| 422 `MODEL_INVALID`, `OSSIE_SCHEMA_INVALID` | The model with the dataset is not valid |
| 429 `RATE_LIMITED` | Over the limit |
| 503 `CONNECTION_UNAVAILABLE` | The test is `inconclusive` (`details.reason`): nothing is created |

A check that does not pass does not stop the create: a key that is not unique or holds a null, and a check that is `inconclusive`, are stored as such and named in `warnings`. Only an inconclusive test answers 503.

The normalised text is the query without comments, with runs of white space as one space and no trailing semicolon; string literals are kept as written.

Audit: `semantic_model.dataset_query_tested` and `semantic_model.element_created` (with `sourceKind: "query"` and the check status). Never the query.

### 8.4 Replace and check (#670)

Built.

**Writes.** `POST elements` and `PUT elements/:elementId` accept a query dataset when the read-only rules pass and it has a `primary_key`. No connection is opened for this. Refusals: 422 `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND` (a table rule: a table in no source of the model) or `PRIMARY_KEY_REQUIRED`; 403 `QUERY_DATASETS_DISABLED`; 422 `QUERY_TOO_LONG` and the source codes; 409 `ELEMENT_EXISTS` also for the same query. `POST elements` runs nothing on the warehouse.

**Replace with another query.** When the normalised text changes, the columns of the new result are read first by a zero-row run, on a dry run too. A field of the fragment whose column is gone is 409 `QUERY_DROPS_FIELDS` (`details.fields`, `details.dependents`), unless the fragment leaves the field out. A query that fails is 422 `QUERY_FAILS` or `QUERY_TABLE_NOT_FOUND`; one that cannot be run is 503 `CONNECTION_UNAVAILABLE`. Nothing is written in either case. A replace that keeps the query runs nothing on the warehouse. The zero-row run counts toward the 20 query tests per user per minute. A changed query or primary key sets the dataset's stored check to `not_checked` and proves nothing.

**Check.** `POST elements/check` takes a query dataset. In place of the catalog lookup it runs these steps in order:

| Step | Reason code |
|---|---|
| Read-only rules | `QUERY_NOT_READ_ONLY` |
| A primary key is stated | `PRIMARY_KEY_REQUIRED` |
| Tables exist | `QUERY_TABLE_NOT_FOUND` |
| The query runs with zero rows, with usable column names | `QUERY_FAILS` |
| Every field's column, and every key column, is a result column | `QUERY_COLUMN_MISSING` |
| With a compatible data type | `QUERY_TYPE_MISMATCH` |
| The primary key has no null | `KEY_HAS_NULLS` |
| The primary key has no duplicate | `KEY_NOT_UNIQUE` |

A step that cannot run is `inconclusive`. A refused query is 200 `valid: false` with a problem at `/source` and opens no connection; a missing primary key is 200 `valid: false` with a problem at `/primary_key`. A field of a query dataset is checked against the query result.

**Proofs and dry runs (built, #673).** Both read a query dataset through its query (section 14.1). Since #676 a query over several sources is read in DuckDB; a metric that mixes it with a dataset of a connection stays `inconclusive` with `QUERY_DATASET_NOT_SUPPORTED_YET`, and so does a caller that passes no sources. The Ontology Doctor passes them since #675.

**Remap.** `POST elements/:elementId/remap` on a field of a query dataset takes a column of the query result (`field-remap.service.ts`). 503 `CATALOG_UNAVAILABLE` when the result columns cannot be read.

Every write that raises `modelVersion` calls `announceModelChange` after its transaction. The audit events gain `sourceKind: "query"`, never the text.

## 9. Read-only rules (#668)

One function decides: `checkDatasetQuery(sql, dialect, options?) → { ok, problems: [{ code, line, column, table?, suggestion? }] }` in `semantic-models/sources/dataset-query.ts` (the folder comes from epic #635). An architecture spec keeps it the only decider. The options are `maxQueryLength` (20,000 when absent), `sources`, `sourceKeys` (the sources the query may read) and `datasets` (for suggestions). `analyzeDatasetQuery` takes the same and also returns the tables read.

### 9.1 What `validateReadOnly` does today

`validateReadOnly(sql, { dialect })` (`connections/drivers/read-only-sql.ts`; dialects `postgresql`, `snowflake`, `duckdb`, `mysql`, `sqlserver`, `databricks`, `generic`) tokenizes the text, under every ambiguous lexical rule, and throws `ReadOnlyViolationError` on the first violation. Its only option is `dialect`.

| It already refuses | It accepts, and a dataset query must not |
|---|---|
| Empty text, more than one statement | A leading `EXPLAIN`, `SHOW`, `DESCRIBE`, `DESC`, `SUMMARIZE` (per dialect) |
| A leading word that is not `SELECT`, `WITH` or a listed discovery word | DuckDB's leading `FROM` |
| `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `UPSERT`, `REPLACE`, `DROP`, `CREATE`, `ALTER`, `TRUNCATE`, `GRANT`, `REVOKE`, `COPY`, `CALL`, `EXEC`, `EXECUTE`, `ATTACH`, `PRAGMA`, `COMMIT`, `ROLLBACK` and others, anywhere outside literals and comments, unless a call or a qualified column | MySQL `LOCK IN SHARE MODE` and SQL Server table lock hints |
| `INTO`, so `SELECT … INTO` | |
| `FOR UPDATE`, `FOR SHARE`, `FOR NO KEY UPDATE`, `FOR KEY SHARE` | |
| A `WITH` whose main statement is not a `SELECT` (data-modifying CTE) | |
| Listed functions with side effects (`pg_terminate_backend`, `set_config`, `dblink`, `lo_export`, file reads and more) | |
| Nested and executable comments, unterminated literals | |

`SET` and transaction statements are refused because they do not lead with `SELECT` or `WITH`. A column named like a refused word (`copy`, `call`, `grant`) must be quoted.

### 9.2 What `checkDatasetQuery` adds

1. The statement starts with `SELECT` or `WITH`, after parentheses, in every dialect. Discovery words and `FROM` are `not_a_select`.
2. Locking forms the validator lacks: `LOCK IN SHARE MODE`, SQL Server lock hints.
3. All violations with `line` and `column`, found on `tokenizeSqlSpans`, not only the first. `validateReadOnly` stays the final gate on every dialect.
4. The statement must parse: `parseSelect` (`data-agent/agent/sql/sql-analysis.ts`, library `node-sql-parser`). Otherwise `not_parsed`. The order is token rules first, so a locking clause is `locks_rows` and not `not_parsed`.
5. The length limit.
6. The table rules of section 10.

| Problem code | When |
|---|---|
| `not_a_select` | Does not lead with `SELECT` or `WITH` and holds no write word |
| `multiple_statements` | A second statement |
| `writes_data` | A write, DDL, procedure, session or file word, or a denied function |
| `locks_rows` | A locking clause or hint |
| `not_parsed` | No grammar can read it |
| `query_too_long` | Over the limit |
| `unknown_table` | A table rule of section 10 is broken |
| `write_requested` | Draft route only: the person asked to change data |

`table` and `suggestion` come with `unknown_table` only. Token rule problems carry their position; section 21, point 32 says which problems are at line 1, column 1.

The error messages never echo the SQL.

### 9.3 The engine layers

| Connection | Layer 2: how the query runs | Time limit today |
|---|---|---|
| PostgreSQL (`postgresql.driver.ts`) | Session `default_transaction_read_only`, `BEGIN TRANSACTION READ ONLY`, extended protocol (one statement), capped cursor | 30 s, fixed |
| Snowflake (`snowflake.driver.ts`) | **No read-only session exists.** One statement (`MULTI_STATEMENT_COUNT = 1`), capped stream | 30 s, fixed |
| S3, Azure Blob, and every cross-source query (`datalake-base.driver.ts`, `duckdb.util.ts`) | In-memory DuckDB with `lockDown()`: local files off, extensions frozen, configuration locked. No read-only transaction | none |

- **Snowflake:** accepted by the owner on 2026-12-23. Layer 2 is one statement and a time limit; layer 1 and the login's own privileges are the protection that stops a write. The editor shows the layer's real state, "Not offered by this database", never "In place". A Snowflake test is not `inconclusive` for this reason.
- **DuckDB:** `lockDown` still allows cloud reads, so a table function or a quoted file name could read outside the model. The table rules of section 10 are what stop it. A cross-source session loads no cloud extension and reads only the tables code loaded into it.
- **Time limit (built, #669):** `openSession` takes `statementTimeoutMs`, so `testTimeoutSeconds` can exceed 30 s. DuckDB has no statement timeout: at the limit Knecta kills the process the session runs in, since #686 (section 12.1).
- **Layer 3, `readOnlyLogin` (built, #669):** answered on PostgreSQL only (`has_table_privilege` for insert, update, delete and truncate on the tables read: any one true gives `false`). `unknown` elsewhere, when the lookup fails, when the query reads no table and when no session was opened. It speaks only of table-level privileges on the tables read.
- **`readOnlySession` (built, #669):** the real state of layer 2 in the response: `in_place` (PostgreSQL), `not_offered` (Snowflake, file connections) or `not_checked` (no session was opened).

### 9.4 Accepted limits

The rules refuse some valid SQL. This is accepted: a statement that cannot be judged is not run.

- DuckDB: `QUALIFY`, `FROM`-first and `* EXCLUDE`.
- `TABLE x`; a bracketed first branch after `WITH`; T-SQL bracketed CTE names.
- Hexadecimal and underscore number literals on the PostgreSQL grammar.
- SQL Server: `OPTION (USE HINT …)`, and columns named like a statement word unless bracketed or qualified.
- MySQL: an identifier that starts with a digit before a keyword; `--` followed by a control character.
- A CTE referenced in another letter case (MySQL and SQL Server).
- `U&"…"` identifiers; `/*M! … */` comments.
- A table whose schema or name contains `/` or a backslash; a table named by a string literal.
- Denied calls: among them `nextval`, `setval`, `pg_sleep`, advisory locks, `lo_*`, `pg_ls_*`, `query_to_xml` and every Snowflake `SYSTEM$` function.

Not denied by name:

- `pg_switch_wal`, `pg_promote` and the replication slot functions. Only the privileges of the login stop them.
- SQL Server `OPENROWSET` in agent SQL. In a dataset query it is refused as a function in `FROM` (section 10).

## 10. The tables a query reads (#668)

`datasetQueryReads(sql, dialect, sources, options?) → [{ sourceKey, database, schema, table }]`, from the AST of `parseSelect`. It is derived when needed and never stored.

`analyzeSql` in `sql-analysis.ts` already lists base tables through subqueries, CTE bodies and set-operation branches, but it cannot be used as it is:

- a CTE declared before a `UNION` is not in scope in the later branches, so its name is reported as a table;
- a recursive CTE reports its own name as a table;
- a table function in `FROM` is left out without a word;
- a quoted file name (`FROM 'file.csv'`) is reported as a table.

So #668 walks the AST itself (or fixes the analyzer and shares the walk), with these rules:

- CTE names are not tables, in every branch and in the CTE's own body when recursive.
- Every table reference has at least a schema. An unqualified name, the name of a dataset included, is `unknown_table`, with the qualified name as suggestion when exactly one table dataset matches.
- A table that is in no source of the model is `unknown_table` (section 21, points 30 and 31).
- A function in `FROM` other than `generate_series` and `unnest` is `unknown_table`.
- A node the walk does not know makes the whole statement `not_parsed`.

A query can still reach data inside a function that takes SQL as text; the read-only layers apply to it, the table list does not.

**Grammar limits.** Parsing uses the grammar of the dialect (`SQL_PARSER_GRAMMARS`); DuckDB uses the PostgreSQL grammar. `QUALIFY`, `FROM`-first and `* EXCLUDE` do not parse there and are refused as `not_parsed`.

## 11. The relation in generated SQL

`datasetRelationSql(dataset, dialect, alias, sources?)` is the only way SQL over a dataset is written. `datasetCteSql(dataset, dialect, name, sources?)` gives the CTE form, `<name> AS (<query>)`, and null for a table dataset.

| Case | Result |
|---|---|
| Table dataset | The quoted table reference, as today, with the alias |
| Query dataset, profiling, metric dry runs, value index, Doctor | `(\n<query>\n) AS <alias>` |
| Query dataset, relationship proofs and the key reads between sources (built, #673) | A CTE in front of the statement built in code: `WITH knecta_from_rows AS (\n<query>\n)` |
| Query dataset, Data Agent and verified queries | A CTE in front of the statement: `WITH <dataset> AS (\n<query>\n)` |

Caveats:

- The trailing semicolon is removed (by token, not by text), and line breaks surround the query so that a trailing comment cannot swallow the bracket.
- `ORDER BY` inside the query does not order the outer result.
- A query that starts with `WITH` is valid inside brackets and inside a CTE body on PostgreSQL, Snowflake and DuckDB.
- **Snowflake case:** an alias that is a plain identifier is written without quotes, so that it folds like the model's own references; any other name is quoted, and prompts show it quoted.
- **Name capture:** later CTE bodies can resolve an unqualified name to an earlier CTE. The schema rule of section 10 prevents it inside dataset queries.
- **File connections:** views are registered under bare table names, and whether the database and schema of a source are honoured there is not verified (epic #635, #650). #669 and #674 verify a query dataset, including one named like a table it reads, on a real file connection.

## 12. Test and columns

### 12.1 Runner

Data Agent answers keep `runValidatedQuery`. The test, the checks and the Doctor do not use it: it exists to repair agent SQL with a model, and a person's query is never repaired. The shared validator runs before any connection, then the driver's read-only session.

The test (#669, built) opens a session of its own with `DiscoveryService.openReadOnlySession`, outside the pool, so that each statement has `testTimeoutSeconds`. Pooled sessions keep their fixed limit. The catalog lookups and the login check are separate calls and do not take that limit. Whether the later checks and the Doctor use this session or `validateQuery` and `executeQuery` is settled in #670 and #675.

On a file connection the first version of the limit did not stop the statement. Measured on `duckdb` 1.4.4 (an 8-second statement with a 1-second limit): `Database.interrupt()` and `Database.close()` are queued behind the running statement, and `Connection.interrupt` does not exist. Since #686 a session with a time limit runs in a process of its own, which is killed at the limit ([DATABASE-CONNECTIONS.md](../specs/DATABASE-CONNECTIONS.md#optional-driver-capabilities-for-a-dataset-query-669)).

### 12.2 Column names and types

`QueryResult` has column names only, no types. #669 added `WarehouseSession.describe(sql) → [{ name, dataType, fromTable? }]`, an optional driver capability. The caller passes a statement that returns no row (`… LIMIT 0`); only the result metadata is read. PostgreSQL type names have no modifiers (`character varying`, `numeric`). `source-columns.ts`, drift, the checks and the Doctor are planned to use it, cached per model version.

Each column becomes a field, so a name that is empty (or PostgreSQL's `?column?`) is `unnamed_column` and a name used twice, compared without letter case, is `duplicate_column`.

### 12.3 Rows

Rows go to the caller only. A result column whose name matches a deny pattern has every value replaced by `"[hidden]"` and `hidden: true`. The match is on the result column's name, so an alias with another name (`email AS contact`) is not hidden. The default patterns also hide names such as `full_name` and `customer_name`. The mask is a safeguard on screen, not access control. The person testing already holds `semantic_models:write`. The web drops the rows when the dialog closes.

Nested lists and structs are converted at every depth (bigint to string, date to ISO text, binary to `[binary]`); a cycle or nesting deeper than 32 becomes `[nested]`.

Known limit, awaiting the owner's decision (asked 2026-12-23): where a default pattern joins words it allows no space or hyphen, so names such as `E-Mail` or `Full Name` are not matched. The patterns are shared with the value index. Done since [#738](https://github.com/marinoscar/knecta/issues/738): such names are matched ([SETTINGS.md, "Sensitive-column patterns"](../specs/SETTINGS.md#sensitive-column-patterns-dataagentvalueindexdenypatterns-738)).

## 13. The AI assistant (#671)

Built in #671, except what the web does (#672).

- **Sees:** the request; the current query; the history; the saved generation context, whole; and, for the one chosen source, schema and table names, column names, data types, not null, declared primary, unique and foreign keys, and table and column comments. Knecta never adds a data value, a sample, a row or a test result. What a person types into the request, the query or the context is sent as typed, and a catalog comment is sent as written (cut at 300 characters).
- **Tables sent**, chosen in code, in this order: the tables the current query reads; tables whose name, comment or column names match words of the request and of the person's earlier turns; tables one foreign key away from those; the model's own tables; then others while there is room. At most 40 tables and about 12,000 tokens. When the catalog is cut, `explanation` says how many tables were considered and names them.
- **One structured call** per request, phase `queryDraft` under `agentConfigs.semanticModel.<provider>.phases`, and one retry when the draft is refused.
- **Checked in code** before return: `analyzeDatasetQuery` (the decider of #668), then each table read against the catalog listings. Column names are not checked. A failing draft is retried once with the problems named; then `sql: null` with `problems`. The route never runs a query.
- **Traces:** each call is stored in `llm_traces` with `semantic_model_id`, as every model call is. The trace holds the prompt, so the request, history and query text are in it; "not stored" means there is no conversation store and nothing enters the model. Traces of semantic model calls are not deleted by the retention job, and they are sensitive. Done since [#741](https://github.com/marinoscar/knecta/issues/741): a second job deletes the traces of suggestions and drafts ([SETTINGS.md, "Traces of AI suggestions and drafts"](../specs/SETTINGS.md#traces-of-ai-suggestions-and-drafts-semanticmodeltraces-741)).
- No MCP tool and no Data Agent code reaches the route (`apps/api/test/architecture/dataset-query-draft.spec.ts`).

The web (#672) states under the input what AI sees. A draft marks "Drafted by AI" until the person edits or tests; each answer offers Undo.

## 14. Readers of the model, ontology and Data Agent

### 14.1 Readers (#673)

**Built.** Since #675 the Ontology Doctor reads query datasets too. Since #676 a query over several sources is read too. Before anything connects, every reader checks the stored query against the read-only rules again. The detail is in [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md#reading-a-query-dataset-673).

| Reader | With a query dataset, as built |
|---|---|
| Relationship proof and recheck, within and between connections | The query is a CTE in front of the statement built in code. Same measures and reason codes. A query that no longer passes: `inconclusive`, `QUERY_NOT_READ_ONLY`, nothing sent |
| Metric checks and dry run | The query in brackets under the dataset's name, through `runValidatedQuery` |
| Columns | A zero-row run, cached per model version. New route `GET .../elements/:elementId/columns` |
| Drift | A table read is gone, a field's column left the result, a changed type, a new column, with `sourceKind: "query"`. Never a "new tables" entry. A query that cannot be read is in `inconclusiveTables` with a reason |
| Regeneration | Scopes `datasets` and `failed_tables` accept it, as `(query).<dataset>`; fields are described from a profile of the query; `source`, `source_keys` and `primary_key` stay as stored. `new_tables` takes tables only |
| Tables available | A table read only by a query is still "not in the model" |
| Value index | Through the query, same limits and deny patterns |
| Import | Read-only rules in code and the tables read by catalog listing; problems are `IMPORT_INVALID` entries, on a dry run too. Nothing is run |
| Export | 0.1.1 and 0.3 write the query as the `source` string. A cross-source lossy mapping is #676 |
| Prompts of semantic model generation, drafts and suggestions | Never the query text |

An architecture spec (`apps/api/test/architecture/dataset-relation.spec.ts`) finds no other code under `semantic-models/` or `ontologies/` that builds a table reference of its own from a dataset.

### 14.2 Ontology and Data Agent (#674)

Built. The detail is in [DATA_AGENT.md](../specs/DATA_AGENT.md#19-query-datasets) and [ONTOLOGY.md](../specs/ONTOLOGY.md).

**Data Agent**

- Prompts show a query dataset by name and fields, with a `Relation:` line in place of `Source:`. Generated SQL names the dataset (`FROM customers c`).
- Code puts one CTE per query dataset the statement names in front of it at the warehouse boundary, merged with the statement's own CTEs, after checking the stored query again (`sources/dataset-statement.ts`, `dataset-statement-discovery.ts`). A statement that declares a CTE with a dataset's name is refused.
- For a model with a query dataset, every relation a statement reads is a dataset, a CTE of the statement or a derived table. A statement that cannot be read one way only is refused.
- The stored and streamed SQL is the statement as the model wrote it, with the dataset names in `executedQueries[].queryDatasets`. A repair never changes a prepended CTE.
- `checkAllQueryJoins` runs on the statement as written. A statement that reads the tables behind a query dataset in place of naming it is refused.
- A relation name without a schema that equals a query dataset's name resolves to it **first**. A schema in front of that name never reads the query dataset: it is a table dataset's table, or the statement is refused.
- A dataset whose query cannot be read ends in `cannotAnswer` with reason `dataset_query_refused`, and nothing is sent. The same reason ends an answer whose statement was sent and failed inside the dataset's query.
- MCP `get_dataset_schema` returns `sourceKind` and `sourceTables`, never the text. A diagnostics bundle never holds it.
- The schema-only control arm is untouched.

**Ontology**

- The graph has a Dataset node with `sourceKind: "query"`, `sourceTables`, an empty `source` and no `source` in its YAML; the join path resolver is unchanged. Readers remove the query from graphs built earlier. RDF has `knecta:sourceKind` and `knecta:readsTable`.
- Verified queries and a review's corrected SQL may name a query dataset; their dry runs, and the own-ontology benchmark, add the CTEs the same way. So they read datasets only (points 124 to 128).

## 15. Ontology Doctor (#675)

### 15.1 The quick check-up may run a zero-row dry run

`docs/specs/ONTOLOGY-DOCTOR.md` says the quick check-up "reads catalogs and stored state and runs no query on warehouse data" (and decision D5 of `docs/research/ontology-doctor.md` says the same). Today no quick stage runs SQL over a user table. No rule of `AGENTS.md` and no architecture spec forbids it: the rules require that the Doctor reads only, that its SQL passes the read-only validator, and that no values are kept. A zero-row run of a query reads no row; it is the only way to know a query still compiles, because a query has no catalog entry. Decision 14 stands. #675 changes the spec:

- "quick check-up" paragraph: "reads catalogs and stored state, and runs no query that returns warehouse data; for each query dataset it runs the query with a limit of zero rows".
- Section 2: the `catalog` stage gains the dry runs; layer counts and the `dataset_without_table` note no longer count query datasets as datasets without a table.
- Sections 3 to 8: the codes below, the folding rule, the setting and the carried codes.

On Snowflake the dry run can resume a suspended warehouse; the spec says so.

### 15.2 Finding catalogue

Add to `FINDING_CATALOGUE` (`doctor.types.ts`), `finding-text.ts`, the web's `findingText.ts` and the spec together.

| Code | Layer | Severity | Tier | Subject (one finding per) | Found when | Evidence | Treatment |
|---|---|---|---|---|---|---|---|
| `query_not_read_only` | semantic_model | breaking | quick | dataset | The stored query fails `checkDatasetQuery` | `reason` (problem code) | `edit_query` |
| `query_unreadable` | semantic_model | inconclusive | quick | dataset | No grammar reads it, so its tables are unknown | `reason` | `edit_query` |
| `query_table_removed` | warehouse | breaking | quick | dataset | A table it reads is not in the catalog | `tables`, `count`, `existenceConfirmed` | `edit_query` (restore the table or change the query) |
| `query_dry_run_failed` | warehouse | breaking | quick | dataset | The database refuses the zero-row run | `reason`, `engineCode?` | `edit_query` |
| `query_dry_run_inconclusive` | warehouse | inconclusive | quick | dataset | Connection down, time limit, permission refused | `reason` | `test_connection` or `rerun_checkup` |
| `query_column_missing` | semantic_model | breaking | quick | column | A field's column is not in the result | `fields`, `renameCandidates?` | `remap_field` for one candidate, else `edit_query` |
| `query_column_type_changed` | semantic_model | degraded | quick | column | A field's type no longer matches | `fields`, `storedType`, `liveType` | `edit_model` |
| `query_new_column` | semantic_model | info | quick | dataset | A result column no field uses | `columns`, `count` | `edit_model` |
| `query_key_not_unique` | semantic_model | degraded | full | dataset | The primary key has duplicates or nulls | `columns`, `reason` | `choose_key` |
| `query_key_inconclusive` | semantic_model | inconclusive | full | dataset | The proof could not run | `reason` | `rerun_checkup` |

`edit_query` and `choose_key` are new treatment actions.

- **Order and folding:** `query_table_removed` explains `query_dry_run_failed` and `query_column_missing` of the same dataset. `fold-findings.ts` today never folds a breaking warehouse finding, so it gains this one exception for `query_dry_run_failed`, adds the dataset of `query_table_removed` to the removed datasets, and adds the code to `ROOT_ORDER`. `table_removed` and `query_table_removed` are both shown.
- **Query not read-only:** nothing is sent to the warehouse for that dataset.
- **Impact:** `dependency-index.ts` (and `ontologies/field-dependents.ts`) link table → query dataset → fields → relationships, metrics, concepts and verified queries. The verified query checks treat a query dataset's name as a known relation.
- **Guard:** a dataset or column subject already reaches `DoctorReadService.openBreakingSubjects`, so the source-changes guard refuses the question with no change.
- **Limits:** `ontologyDoctor.quick.maxQueryDatasets` and `ontologyDoctor.full.concurrency`. Datasets over the limit give `examination_incomplete`, which quick check-ups can now raise too.
- **Full tier:** the key proof; its two codes are carried into quick check-ups.
- Schedule, triggers, alerts, export (`doctor-export.ts` allow-list and `docs/specs/schemas/doctor-report-v1.schema.json`, additions only) and CLI work as for other codes. No finding, log, audit row or export holds query text, a row or a value; database messages become codes.

### 15.3 As built (#675, 2026-12-24)

Sections 15.1 and 15.2 are the plan. The behaviour as built is in [ONTOLOGY-DOCTOR.md](../specs/ONTOLOGY-DOCTOR.md#query-datasets). The ten codes and the two treatment actions are as planned. The quick check-up runs each query once with zero rows, within the check-up's own time; the full examination reads at most 1000 rows of each, proves the key, and proves and dry-runs the relationships and metrics over a query dataset. A finding about a dataset as a whole is one per dataset (not one per table), with a cause in its subject that is part of its identity. Where it differs, see points 130 and later in section 21.

## 16. Several sources (#676)

**Built by #676 (2026-12-24).** What was decided while building is in section 21, "Found while building #676".

- **Naming.** Each table is written `<source>.<schema>.<table>` (`<source>.<database>.<schema>.<table>` where the source has several databases), where `<source>` is the source key with `-` written as `_` (`shop-warehouse` is `shop_warehouse`): a hyphen is not valid in an unquoted name. Keys hold no `_`, so the mapping is exact. A key that starts with a digit is quoted.
- **Sources.** Two databases of one connection are two sources, so a query over both is cross-source.
- **Running.** For each table, code builds one read-only `SELECT` of the columns used (all when that cannot be told), checks it again, runs it on that connection's read-only path, loads the rows into one DuckDB session and runs the query there. No `ATTACH`, no federation inside a warehouse.
- **Cap.** An input over the row cap makes the test, check, answer or Doctor step `inconclusive` with `input_too_large` and the table named.
- **Dialect.** DuckDB SQL as far as section 10 parses it.
- **Elsewhere.** The dataset is a DuckDB relation; questions run through the cross-source path of #649; the Doctor names the source; the AI catalog uses the names above.

## 17. Web (#672)

The flow and the states are those of mocks 01 to 07: the third choice (hidden when `enabled` is off), step 1 with editor, Ask AI panel (a sheet on a phone), Test query with Result, Checks and Columns tabs, the blocked state, and step 2 as the existing dataset editor. "Continue to the dataset" is on only after a passed test of the current text. Kit components from `apps/web/src/ui`, no hex colours, 44 px targets, screens in `scripts/ux-screens/web.mjs`, captured headful under `xvfb-run -a`.

The admin settings page is written by hand (`apps/web/src/components/admin/SemanticModelSettingsForm.tsx`), so #672 also builds the card for `semanticModel.queryDatasets` (section 7).

## 18. Privacy

| Data | Where it may be |
|---|---|
| Query text | The model document, its exports, the element rows, LLM traces of drafts, stored final SQL of answers. Never logs, audit, Doctor rows or `shareable` diagnostics |
| Request text and history | The request body and the LLM trace |
| Test rows | The response and the open dialog only |
| Warehouse error text | Reduced to a code |

## 19. Ordering with epic #635

**Decided by the owner on 2026-12-23:** epic #666 is built on epic #635's branch, not on `main`.

- The integration branch `epic/666-datasets-from-a-query` has merged `epic/635-semantic-models-across-connections`, which holds #636, #637, #638, #639, #640 and #642.
- The epic's pull request into `main` can merge only after epic #635's pull request. Until then its diff includes #635's work.
- #668 starts from the `dataset-source.ts` of #639 (section 6.1). It does not wait for #639 to reach `main`.
- #673 waits for #647, #674 for #649, #675 for #648, #676 for #645 and #649. None of these is in the branch yet.

## 20. Plan and out of scope

| Phase | Issues | Waits for |
|---|---|---|
| 0 Reference | #667 | nothing |
| 1 Source | #668 | #639 (in the epic branch, section 19) |
| 2 API | #669, #671, then #670 | #668 |
| 3 Web | #672 | #669 to #671 |
| 4 Readers | #673 | #670, #647 |
| 5 Ontology, Data Agent, Doctor | #674, #675 | #673, #649, #648 |
| 6 Several connections | #676 | #672, #674, #675, #645 |
| 7 Close | #677 | all |

Out of scope:

- A dataset that uses another dataset as its source.
- Materialising, scheduling or caching a query's result.
- Translating a query between SQL dialects.
- Query datasets on engines that cannot list tables yet (MySQL, SQL Server, Databricks).
- A visual query builder.
- Creating views in the customer's database.
- A paid answer benchmark, unless the owner provides for it.

## 21. Decisions on points found while writing

Each changes or sharpens the epic or a sibling issue. The owner decided points 1 and 13 on 2026-12-23.

1. **Snowflake has no read-only session.** Decided by the owner on 2026-12-23: accepted. Layer 2 there is one statement and a time limit, the test is not `inconclusive` for that reason, and the editor shows the layer's real state. Principle 2 of the epic and mock 04 speak of three layers that each refuse by themselves; on Snowflake layer 2 is only one statement and a time limit. #669's "engine without a read-only session is `inconclusive`" would block every Snowflake query dataset, so it does not apply; nor does the same wording in #675 (section 9.3).
2. **File and cross-source queries have no read-only transaction, and can read files and URLs through table functions.** The table rules refuse them (sections 9.3, 10).
3. **Functions in `FROM` are refused**, except `generate_series` and `unnest`, as `unknown_table`.
4. **Table references must be schema-qualified**, so that a name cannot resolve to a CTE.
5. **`analyzeSql` cannot list the tables as it is** (four gaps, section 10).
6. **Some DuckDB and Snowflake syntax does not parse** and is refused; `QUALIFY` parses on Snowflake, not on DuckDB (section 10).
7. **`validateReadOnly` alone is not enough:** it accepts discovery statements and `FROM`, reports one violation and no position (section 9).
8. **A query is classified before it is split at dots** (section 6.1); #668's "does not parse as a table name" is not reliable, since `SELECT a.b FROM t` splits into two parts.
9. **Query results carry no column types:** a `describeQuery` driver method is needed (section 12.2).
10. **Driver time limits are fixed at 30 s, and DuckDB has none:** a per-call limit is needed.
11. **The test does not use `runValidatedQuery`** (section 12.1). The epic's principle 7 holds for agent SQL.
12. **No driver knows whether a login is read-only.** PostgreSQL is added; others are `unknown`. A blocked query shows "Not checked", not "In place" as in mock 04.
13. **The default deny patterns hide `email`.** Decided by the owner on 2026-12-23: test results keep hiding columns that match the deny patterns, `email` included. The addresses in mocks 03 and 05 are examples only; as built they show `[hidden]`. A renamed column is not hidden.
14. **Source keys hold hyphens**, so SQL names use `_` (section 16), as mock 05 already shows.
15. **A query dataset carries `source_keys` and no `source_key`.** The writers of #639 and #644 that fill `source_key` skip query datasets.
16. **Snowflake folds unquoted names:** the CTE alias is unquoted where it can be (section 11).
17. **Dataset names resolve before table names** in the agent and the Doctor's verified query checks (sections 14.2, 15.2).
18. **The Doctor spec changes** to allow the zero-row run (section 15.1). Decision 14 is kept.
19. **The folding rule gains an exception** for `query_dry_run_failed`.
20. **Doctor subjects** are per dataset or per column as in section 15.2, so that two findings never share a fingerprint. #675 said "the dataset, with the table or field as detail".
21. **`examination_incomplete` can come from a quick check-up.**
22. **A permission refusal in a dry run is `inconclusive`**, not `query_dry_run_failed`, as for unreadable tables.
23. **Create and source errors the issues leave open** are set in section 8 (`QUERY_FAILS` and others, 503 on an inconclusive test, `SOURCE_REQUIRED`, `MULTI_SOURCE_NOT_SUPPORTED`).
24. **A draft's LLM trace holds the request, history and query** (section 13); "history is not stored" means no conversation store.
25. **The draft catalog budget** is 40 tables and about 12,000 tokens.
26. **File connections are unverified** for queries and for CTE name capture (section 11).
27. **Paths:** `field-dependents.ts` is in `ontologies/`, not `ontologies/doctor/`; the web editor files are under `components/semantic-models/authoring/`.

### Found while building #668 (2026-12-23)

28. **The check takes an options argument:** the length limit, the sources, the source keys the query may read and the datasets (section 9). Without `sources`, only the structural table rules apply: a schema on every table, no function and no file.
29. **A `table` result keeps `sourceKey` and `connectionId` nullable** (section 6.1): it cannot always be told which source a dataset belongs to.
30. **"In no source" is decided by database, not by catalog.** A reference with a database needs one allowed source that covers it; one without needs exactly one allowed source, so with several it is `unknown_table`. Whether the table exists is the catalog step of #669.
31. **A bare table name is always `unknown_table`,** with a suggestion when exactly one table dataset matches. A schema-qualified name is never refused for equalling a dataset's table (decision 12).
32. **Positions:** `unknown_table` takes its place from the token stream. `query_too_long`, `not_parsed` and a refusal that only `validateReadOnly` or the parser gives are at line 1, column 1.
33. **Table reference quoting in `datasetRelationSql` follows the profiling helper:** the table alone on DuckDB, database, schema and table on Snowflake, else schema and table. The Data Agent's own quoting is settled in #674.
34. **`setSourceKey` tells a query from the document alone:** it gets no sources.
35. **Readers of the names in a `source` (`sourceNames`) in `data-agent/` and `ontologies/` are unchanged** and get no names for a query. They change in #673 and #674, those of the Ontology Doctor in #675. (#673 changed the value index; see points 95 and later.)
36. **The admin settings page is written by hand,** so the card for `semanticModel.queryDatasets` is built in the web issue #672 (section 17).

### Found while building #669 (2026-12-23)

Where this section and an earlier point differ, this section says what was built.

37. **The response has more fields** than the first design: `readOnlySession`, `rowCountReason` (`timeout`, `unavailable` or null), `engineCode` on a `query_failed` problem and `hidden` on a masked column.
38. **New problem code `write_refused`:** the read-only session or the driver's validator refused a statement the rules let through. The status is `blocked`, although a connection was opened.
39. **A table rule problem alone is `failed`, not `blocked`:** `read_only` passes, `tables_exist` fails, and no connection is opened.
40. **The route never answers 503:** a connection that is down is a 200 `inconclusive`. `from-query` (#670) maps that to 503 itself.
41. **Two more 422 codes:** `SOURCE_NOT_FOUND` and `SOURCE_NOT_DISCOVERABLE`. `SOURCE_REQUIRED` also covers a model with no source.
42. **The rate limit code is `RATE_LIMITED`.**
43. **An `unknown_table` found in the catalog** carries `table` and `suggestion`, and no line or column.
44. **`rows`, `rowCount` and `truncated` are filled only when the status is `passed`.**
45. **Column names:** `unnamed_column` is an empty name or PostgreSQL's `?column?`; duplicates are compared without letter case.
46. **PostgreSQL `dataType` has no modifiers** (`character varying`, `numeric`).
47. **`readOnlyLogin` is real only on PostgreSQL.** It is `unknown` elsewhere, on error and with no session.
48. **Deny patterns match the result column's name:** an alias is not hidden, and the default patterns also hide `full_name`, `customer_name` and similar.
49. **The test session is outside the warehouse pool.** One session runs the zero-row run, the rows and the count, each with `testTimeoutSeconds`. On file connections the limit is a client timer that does not stop the statement (point 52). Done since #686: the statement is stopped.
50. **PostgreSQL sessions, pooled ones included, gain a client-side query timeout** of the statement timeout plus 5 seconds.
51. **Not verified on a real engine:** Snowflake's column types, time limit and error positions; DuckDB's zero-row run.
52. **The DuckDB time limit does not stop the statement** (measured on `duckdb` 1.4.4, section 12.1). The call failed at the limit and the session was closed, but the statement ran to its end. Fixed by #686: such a session runs in a process of its own, which is killed.
53. **Nested result values are converted at every depth;** a cycle or more than 32 levels is `[nested]` (section 12.3).
54. **The database's message is trusted for an unknown column only** under an undefined-column code (PostgreSQL `42703`, Snowflake `000904`) or, without codes, when it starts in the engine's own form; otherwise `query_failed` with `engineCode`.
55. **PostgreSQL error positions are converted from code points to UTF-16 units.** Accepted limit: on a `SQL_ASCII` database the column after a non-ASCII character can still be off. Snowflake's unit is not verified.
56. **The default deny patterns miss multi-word names written with a space or hyphen** (`E-Mail`, `Full Name`). Known limit, shared with the value index, awaiting the owner's decision (asked 2026-12-23). Done since #738 ([SETTINGS.md, "Sensitive-column patterns"](../specs/SETTINGS.md#sensitive-column-patterns-dataagentvalueindexdenypatterns-738)).

### Found while building #671 (2026-12-23)

57. **The model's own tables, then the rest of the catalog, fill the room left** after the current query's tables, the request matches and their foreign key neighbours.
58. **The catalog reads are capped:** 20 schemas (those of the current query's and the model's tables first) and the columns of 80 tables, 150 columns of one table in the prompt. A table the current query reads is listed even over the token budget, never over 40 tables.
59. **Every table of the listed schemas is counted** in the cut note ("40 of 300"). A table whose columns were not read, or whose column read failed, is not listed and is counted among those left out.
60. **Schemas beyond the 20th, or whose listing failed, are counted** and the prompt and the explanation say how many. A table of such a schema is not called missing.
61. **When no table fits whole, tables are shown shortened** (names, keys, column names and types, "(N more columns not listed)"), and the note says so.
62. **Table names are compared as the engine reads them** (`datasetQueryNameMatch` in `sources/dataset-query.ts`): on PostgreSQL and Snowflake a quoted name must match letter for letter.
63. **Tables of a `currentSql` that does not pass the check still come first:** they are read from the text without a grammar (`tableNamesIn`).
64. **Status codes beyond the first design:** 409 `MODEL_SOURCE_MISSING`, 422 `SOURCE_NOT_FOUND`, `QUERY_TOO_LONG` and `CONTEXT_EXCEEDS_MODEL_WINDOW`, 502 `DRAFT_FAILED` and `DRAFT_INVALID_RESPONSE`. A source without a catalog is 503 `CATALOG_UNAVAILABLE`, not the test's `SOURCE_NOT_DISCOVERABLE`.
65. **`changed` lists only the changed and added lines of the new query.** Removed lines are not reported.
66. **The cut note is appended to `explanation` in code.** It is not added when the draft is refused or is a write request.
67. **No query and no write flag is a 200** with `sql: null`, empty `problems` and no retry. An `unknown_table` position comes from a text search, else line 1, column 1.
68. **The retry prompt is bounded:** the refused query is cut at 4,000 characters and at most 20 problems are named.
69. **Audit:** one entry per request that passes the rate limit, the body check, the switches and the model lookup, error endings included, with `outcome` the error code in lower case or `error`. Those earlier refusals write none.
70. **Column reads are quiet in the logs** (`listColumns` with `{ quiet: true }`). `listTables` and `getForeignKeys` still log schema names.
71. **The agent configuration page does not list `queryDraft` yet** (#672).
72. **No live model call was made in the tests:** no LLM key is provided.

### Found while building #670 (2026-12-23)

73. **The origin is `user`.** The first design said `manual`; the origin enum has no such value.
74. **`from-query` answers its own shape** (section 8.3): the answer of `POST elements` for a dataset, with `fragment`, `warnings` and `check`. It is not the shape of `from-table`.
75. **The stored row carries the check result** of the create (`check_status`, reason code, evidence with `recheckedAt`). A check that fails or is inconclusive does not stop the create.
76. **A replace resets that result when it no longer applies, and repeats nothing.** A changed normalised query or `primary_key` sets the dataset row to `not_checked`, with no reason code and evidence `{ queryEdited: true }` or `{ primaryKeyEdited: true }`. A replace that changes neither keeps it. `elements/check` stores nothing and `recheck` takes no dataset.
77. **The row result does not block an accept by itself.** A filtered bulk accept leaves out a dataset whose check failed or is inconclusive; `PATCH` and an accept by ids take it.
78. **`PUT` with a changed query runs a zero-row run on a dry run too,** so the preview can answer `QUERY_DROPS_FIELDS`, 422 or 503.
79. **`PRIMARY_KEY_REQUIRED` applies to every write of a query dataset** and is also a check reason.
80. **`elements/check` on a refused query is 200 `valid: false`,** like any invalid fragment, and opens no connection.
81. **A create writes two audit rows** (`dataset_query_tested`, `element_created`) and counts toward the 20 query tests per user per minute. It counts before `If-Match` is read, so a refused request counts too.
82. **The dependents of `QUERY_DROPS_FIELDS`** are the relationships that join on a dropped field and the metrics whose formula names its column (`dataset.column`; a bare column only in a metric of that dataset). They have `change: "none"` and `needsEdit: true`. Keys of the dataset are not listed. Nothing is rewritten.
83. **Remap answers 503 `CATALOG_UNAVAILABLE`** for unreadable result columns, the code it uses for a table.
84. **Nulls are checked before duplicates:** two rows with no key also group as one duplicated key, and the null is the cause.
85. **The key statements quote with `"`** (PostgreSQL, Snowflake and DuckDB), over the result's own column names, and each ends with `LIMIT 1`.
86. **Not exercised:** Snowflake and DuckDB. Relationship proofs and the other readers over a query dataset are built by #673 (point 95).
87. **A `PUT` that runs the zero-row run counts as a query test** (20 per user per minute, 429 `RATE_LIMITED`), dry run included. A replace that keeps the query is not counted.
88. **A proof or metric dry run over a query dataset sent nothing to the warehouse** until #673, with `QUERY_DATASET_NOT_SUPPORTED_YET`. Since #673 both read the query (point 95). The reason remains for a query over several sources (until #676).
89. **The Doctor export leaves that reason out for now** (the allow-list in `doctor-export.ts`), and the finding sentences have no entry for it.
90. **Fixed by #673: a doubled quote inside a quoted name** (`AS "a""b"`) is now parsed correctly (point 105).
91. **The guards read the model's sources since #673.** A caller that passes none (the Doctor) is still answered `QUERY_DATASET_NOT_SUPPORTED_YET`.
92. **Fixed by #673: `drafts/` and `suggestions/` no longer put the query text into a prompt** (point 104).
93. **Fixed by #673: drift reads a query dataset** (point 100).
94. **Not tested over HTTP: the 429 of a `PUT`.** It is tested at service level.

### Found while building #673 (2026-12-24)

Where this section and an earlier point differ, this section says what was built.

95. **A proof writes the query as a CTE in front** (`knecta_rows`, or `knecta_from_rows` and `knecta_to_rows`), not in brackets as section 11 said. The metric dry run uses brackets, under the dataset's name.
96. **The rules are checked twice:** before a check starts, and again where the statement is built (`relationRefs` in `discovery.service.ts`). The whole statement then passes `validateReadOnly` and runs on the driver's read-only path. PostgreSQL `25006` is `QUERY_NOT_READ_ONLY`. `maxQueryLength` is not applied again to a stored query.
97. **Stored queries are not read through the query test.** `sources/dataset-relation-session.ts` opens its own read-only session for drift, regeneration and the value index, because the query test answers 403 when the feature is off. `testTimeoutSeconds` is their time limit. These three work with the switch off.
98. **The result of a query is cached per model version** for at most 10 minutes and 200 entries. A missing column is always looked for in a new run. Only a read that runs the query counts toward the 20 query tests per user per minute.
99. **New route** `GET /semantic-models/:id/elements/:elementId/columns` (`semantic_models:write`, not audited). The web does not call it yet. The switch is looked at before a remembered answer: with it off, the route, a remap and the check of a field of a query dataset answer 403 `QUERY_DATASETS_DISABLED`.
100. **Drift compares a query's result, not its tables' columns.** A query that names a dropped column fails, so it is `query_column_missing` in `inconclusiveTables`, not `removedColumns`; only a `SELECT *` style query yields `removedColumns`. A table the login can no longer see looks removed. Entries have `sourceKind: "query"` and an empty `table`. The web dialog does not show `sourceKind` or the new reason codes yet.
101. **A regeneration run names a query dataset `(query).<dataset>`** and lists it in `plan.queryDatasets`. `source`, `source_keys` and `primary_key` are pinned to the stored values; `unique_keys` can change with the sample. A query that fails stays in the model and in `failedTables` until a later run describes it. `DATASET_WITHOUT_TABLE` remains for a `source` that is neither a table nor a query.
102. **Import refuses a `source` that is neither a table nor a query but has a space outside quotes** (`DELETE FROM ...`), unless the model already stores that exact text. With the switch off, a stored query dataset may be imported unchanged; a new or changed one is `QUERY_DATASETS_DISABLED`.
103. **A dataset from a query takes no connection as `datasetSource`:** `POST elements` and `elements/check` answer 422 `QUERY_DATASET_SOURCE_NOT_ALLOWED`. `{ sourceKey }` of a source the model has is taken as the query's one source (`source_keys: [key]`); a fragment that states another source is the same 422.
     Note, 2026-12-29: #1322 changed this for `elements/check`, which now also takes `{ connectionId, database }`. `from-query` (and the query test and draft) take it too. `POST elements` is unchanged. See [`SEMANTIC-MODELS.md`](../specs/SEMANTIC-MODELS.md#a-query-on-another-connection-1322).
104. **No prompt of a semantic model AI step holds a dataset's query text:** describe, relationship selection, dataset draft and suggestions name it as a query. The query draft (section 13) still sends the query in the editor. The Data Agent prompts still print `Source:` as stored; #674 changes them.
105. **Doubled quotes in quoted names are parsed** by giving the grammar a stand-in name. The token rules, the validator and the statement that runs keep the text as written.
106. **Small changes:** a source without a database takes the one a query's tables name; `tableOfDataset` gives the dataset name for a query dataset; `buildMetricSql` takes `relationOf`.
107. **Not exercised:** Snowflake, file connections and DuckDB sessions on a real driver, a model call, the export headers over HTTP, the web and benchmarks.

### Found while building #674 (2026-12-24)

Where section 14.2 or an earlier point differs, these points say what was built.

108. **The stored SQL is the model's statement plus dataset names**, not the full statement with its CTEs as section 14.2 first said. No query text may be in an SSE event or message metadata. So a copied statement does not run on the warehouse by itself, and its entry says `runnableOnSource: false`.
109. **Lineage names the dataset only**, not the tables its query reads beneath it.
110. **One function writes the relation name in the prompt and in the CTE** (`datasetRelationName`): quoted for the dialect, and each dialect has its own reserved words, which must be quoted. A statement is accepted only in that form: on PostgreSQL only the first 63 bytes of a name count and a longer spelling is refused, and a doubled quote inside a name works. The explainer prompt has no database type and uses the default form.
111. **The refusal of a table behind a query dataset** covers the join check and the simple tier only, with the datasets of the step or pack. A table is flagged with its schema, and without it when the queries read exactly one table of that name. It is **not** applied to verified queries.
112. **Refusal codes:** `DATASET_NAME_REDEFINED`, `STATEMENT_NOT_READ`, `DATASET_REFERENCE_NOT_SUPPORTED` and `TABLE_NOT_A_DATASET` are repairable. A query that no longer passes the rules, another connection, several sources, an engine without dataset queries and `QUERY_DATASET_FAILS` end in `dataset_query_refused`.
113. **A graph built earlier** is read without the query but has no `sourceTables` until a rebuild.
114. **Open follow-ups:** the Ontology Doctor's verified query dry runs do not add the CTE (#675); a query over several connections is not supported (#676); the web words the new reason and says which query datasets a statement reads.
115. **Not verified:** a model call, the answer benchmark, the component checks, a graph database, Snowflake and a file connection. The file connection check that section 11 gives to #674 was not done.

### Found in the review of #674 (2026-12-24)

Six defects were found and fixed.

116. **A statement was sent bare** for `ONLY` and for bracketed joins: the database would have read a table with the dataset's name.
117. **So was a quoted name in another letter case.**
118. **Database errors reached the agent raw** and could quote a dataset's query.
119. **An apostrophe in a comment hid a dataset's name** in a statement the parser could not read.
120. **A table behind a query dataset was not flagged** when written without its schema.
121. **Line numbers of database errors were counted in the sent text**, with the CTEs in front, not in the statement as written.

The rule was made to fail closed (replaced after the second review, point 127): a statement that carried a dataset's name was sent only when the parser and a token scan agreed that every use was a plain read. Otherwise it was refused. Database errors are reduced to a kind, a code and a place ([DATA_AGENT.md](../specs/DATA_AGENT.md#19-query-datasets)).

Not changed, and open:

122. **The SQL parser does not give the join check the tables of a bracketed join** (`FROM (a JOIN b ON ...)`) of table datasets. This gap existed before #674. It is to be filed. Done: filed and fixed as #736 ([DATA_AGENT.md, "Datasets only"](../specs/DATA_AGENT.md#20-datasets-only)). On Snowflake, SQL Server, Databricks, MySQL and DuckDB it is covered by unit tests only.
123. **A schema-qualified name equal to a dataset's name was sent as written.** The second review showed that it returned a real table's rows (point 125). It is now refused.

### Found in the second review of #674 (2026-12-24)

124. **A quote escaped with a backslash in an `E` string returned a real table's rows.** The two readings of the text did not agree with the database's.
125. **A schema-qualified name equal to a dataset's name returned a real table's rows.**
126. **Common dataset names refused ordinary SQL:** a column, alias, type, function or literal with a dataset's name was taken for a read of the dataset.
127. **Decision: the case-by-case checks are replaced by an allow-list and lexical agreement.** For a model with a query dataset, every relation must be a table dataset's table on the statement's connection, a query dataset in its accepted name form, a CTE of the statement or a derived table. Every lexical variant of the read-only validator must read the statement the same way, and the SQL parser must read it. A dataset's name is looked for only where a relation stands. A model without a query dataset is unchanged. The join check and the simple tier also flag `schema.<query dataset name>`.
128. **The costs** are listed under "Limits" in [DATA_AGENT.md](../specs/DATA_AGENT.md#limits):
    - a verified query, corrected SQL or benchmark reference SQL that reads a table which is no dataset now fails validation, and a rebuild would disable such a verified query;
    - statements the parser cannot read are refused although the database would run them;
    - functions after `FROM`, `ONLY` and bracketed joins are refused;
    - a table dataset's name without a schema is resolved by the database's search path;
    - Snowflake errors have no position;
    - no answer benchmark was run: no model key was provided.
129. **Open, pre-existing:** a model without a query dataset has no such check, so agent SQL there can read any table the warehouse login can read. To be tracked in its own issue. Done: fixed as #736 ([DATA_AGENT.md, "Datasets only"](../specs/DATA_AGENT.md#20-datasets-only)). On Snowflake, SQL Server, Databricks, MySQL and DuckDB it is covered by unit tests only.

### Found while building #675 (2026-12-24)

Where this section and an earlier point differ, this section says what was built.

130. **The time limit of a statement over a dataset query is a 30 second constant** in the Doctor (`QUERY_DRY_RUN_TIMEOUT_MS`), not `testTimeoutSeconds` or a new setting. It also limits the key proof.
131. **`ontologies/field-dependents.ts` has no table to query dataset link**, unlike section 15.2. Only `dependency-index.ts` has it.
132. **A verified query that names a query dataset is dry-run with the wrapping of #674** in a full examination. It is `verified_query_dry_run_failed` (breaking) when the database refuses it, when the dataset's query fails (`query_dataset_fails`, naming the dataset, folded under the dataset's own finding when there is one) and when it can no longer be validated as written (`table_not_a_dataset`, `statement_not_read`, `dataset_reference_not_supported`, `dataset_name_redefined`; nothing sent). It stays `inconclusive` and unsent over a dataset whose query reads several connections (`query_dataset_not_supported_yet`), is on another connection, or no longer passes the read-only rules. A quick check-up cannot compare such a query with the catalog (`queries_not_compared`).
133. **A finding stores its reason in lower case** (`query_dataset_not_supported_yet`, `query_not_read_only`, `query_dataset_fails`, `table_not_a_dataset`), and the export holds them.
134. **`dataset_without_table` is no longer raised for a query dataset.**
135. **A function that writes is found only by the full examination** (`query_not_read_only`, `write_refused`). Quick check-ups keep that finding while the model is the same.
136. **A zero-row run does not find a failure that needs rows.**

### Found in the review of #675 (2026-12-24)

Four defects were found and fixed. Where these points and an earlier one differ, these say what was built.

137. **An acknowledged finding hid a second breakage.** The identity was the code and the dataset. It now also holds the cause (the set of missing tables, the reason and engine code, the rule codes, or the key reason and fields), so a new breakage is a new finding and alerts. There is one `query_table_removed` finding per dataset, not per table: a changed set of tables is a new finding, also when one of two tables comes back. Other codes keep their fingerprints.
138. **A failing query was folded under any removed column of a table it reads.** It now folds only when the run fails for a missing column and the parsed query names that column of that table. An engine with no "undefined column" code never folds under a column.
139. **One hanging query could fail the whole check-up.** A statement now gets at most 30 seconds and never more than the check-up has left. What cannot run is `inconclusive` (`time_limit` or `timeout`) and the run completes. A session that does not open is `connection_unavailable`, not a fault of the query.
140. **An error that only rows raise passed both tiers.** The full examination now reads a sample of at most 1000 rows of each query dataset, also one with no primary key, and keeps none. A failure is `query_dry_run_failed` with `fails_on_rows`, kept by later quick check-ups while the model is the same. This replaces point 136 for the full examination.
141. **Still not caught:** an error in rows beyond the sample; any such error in a quick check-up; a verified query that reads a query dataset (not run yet, `inconclusive`); a lost permission is `inconclusive`, so the source changes guard does not refuse, as for a table dataset; and a finding of the full examination is not kept after the model changes.

### Found while building #676 (2026-12-24)

Where this section and an earlier point differ, this section says what was built.

142. **A dataset over several connections is placed on a stand-in source.** It is on no connection, so the Data Agent and the other routing code treat it as a source of its own, of type DuckDB. A statement there reads such datasets only. A statement on a connection that names one is `QUERY_DATASET_OTHER_CONNECTION`.
143. **Drift compares kinds of type, not type names**, for a query over several connections, because DuckDB types the columns. A one-connection query is compared as before.
144. **The export says it is lossy in both versions.** `X-Ossie-Lossy-Mappings` is sent for 0.1.1 too, with `X-Ossie-Lossy-Datasets` naming the datasets.
145. **The inputs are read again for every run**, also for each statement of a relationship proof. Nothing is cached, so no rows are held after the run and a result never mixes old and new rows.
146. **Not supported:** a metric that mixes such a dataset with a dataset of a connection; relationship proposals by generation for a query dataset; a verified query that reads such a dataset with a warehouse table.
147. **Not verified:** a real file connection, Snowflake and a model call. The data lake side of the integration test is a stand-in DuckDB session.

### Found in the audit of #676 (2026-12-24)

Six defects were found and fixed. Where these points and an earlier one differ, these say what was built.

148. **The Doctor's warehouse layer was inconclusive on a healthy model.** The catalog read counted a dataset over several connections as unresolved. It is now in no connection's part, and the query dataset reader checks its tables on each connection.
149. **`crossSource` was null on a relationship** with such a dataset in the graph. It is now `true` when the other end is on a connection.
150. **A drafted relationship was not marked `cross_source`.**
151. **Prompts had no connection line** for such a dataset. They now show `query over <source keys> (DuckDB)`.
152. **Formula rewrites had no engine** for such a dataset. Formulas over it are now written and rewritten in the DuckDB dialect.
153. **The proof step of a generation run was silent** about such a dataset. It now says `inconclusive`, `QUERY_DATASET_NOT_SUPPORTED_YET`; a recheck proves it on sampled keys.
154. **Web limits.** The connections of a stored dataset cannot be changed in "Edit query". For a source with no fixed database and no dataset yet, the person types the database.
155. **One row cap.** `dataAgent.research.intermediateRowCap` applies to every reader of such a dataset. The discovery service reads it and keeps it 30 seconds.
156. **Point 132 no longer holds** for a verified query that reads such a dataset alone: it is run in DuckDB. One that also reads a table of a connection stays `query_dataset_not_supported_yet`.

### Found in the reviews of #676 (2026-12-24)

Two reviews followed the build: an independent review and a security review. Where these points and an earlier one differ, these say what was built.

Independent review:

157. **A table after a comma that follows `JOIN ... ON` was not read.** It could read an unlisted relation. Tables are now read twice, by the parser and by a token scan, and both must agree (`not_read_for_certain`).
158. **A lost grant looked like a missing table.** It is now `inconclusive` with `permission_denied`, naming source and table.
159. **Column pruning could drop a needed column.** All columns of a table are read when the select list cannot be attributed with certainty.
160. **Types changed silently on the way into DuckDB** (decimals, microseconds, `char(n)`, `bytea`, arrays, dates by time zone). PostgreSQL types are now carried faithfully or refused with `input_type_not_supported`.
161. **Cancel waited for a slow read.** It now returns promptly.
162. **A junk dataset `source` (neither a name nor a query) was accepted.** The element routes now refuse it (422 `MODEL_INVALID`).

Security review:

163. **S1.** A backslash in a double-quoted name could hide the rest of a statement. It no longer escapes on Snowflake, DuckDB and SQL Server; uncertain cases are read both ways.
164. **S2.** DuckDB statements could read settings, secrets and the environment. Those functions are refused.
165. **S3.** `seq.NEXTVAL` advanced a sequence. It is refused outside PostgreSQL and DuckDB, and Snowflake `SYSTEM$` functions are refused too.
166. **S4.** An alias un-hid a sensitive column, and a query could read engine catalogs. Sensitivity follows derivation; system catalogs are refused.
167. **S5.** `PATCH` with a `model` body skipped the checks of a query dataset. It now applies the import's checks and the feature switch.
168. **S7.** PostgreSQL functions that run SQL given as text or act outside the transaction passed. They are refused.
169. **S8.** The drift route ran stored queries without a limit. It is limited to 20 per user per minute.
170. **S9.** A data-lake name could be read as a file. Only tables of the catalog are read.

Decisions:

171. **Faithful or refused** for types: a value is never changed to make it load. This is for PostgreSQL inputs; other engines are read as before.
172. **Sensitive by derivation, fail-safe:** when derivation cannot be proven and a deny-pattern name appears, every column is hidden.
173. **The test route shows rows the connection's login can read** to any holder of `semantic_models:write`. This is stated, not changed.

Follow-ups, not done:

174. [#738](https://github.com/marinoscar/knecta/issues/738): deny patterns miss names with spaces or hyphens. Done ([SETTINGS.md, "Sensitive-column patterns"](../specs/SETTINGS.md#sensitive-column-patterns-dataagentvalueindexdenypatterns-738)).
175. [#740](https://github.com/marinoscar/knecta/issues/740): the PostgreSQL driver strips characters from a table name and can read another table. Done ([DATABASE-CONNECTIONS.md, "Names in the SQL a driver builds"](../specs/DATABASE-CONNECTIONS.md#names-in-the-sql-a-driver-builds)).
176. [#686](https://github.com/marinoscar/knecta/issues/686): a DuckDB statement was not stopped by its time limit. Done ([DATABASE-CONNECTIONS.md](../specs/DATABASE-CONNECTIONS.md#optional-driver-capabilities-for-a-dataset-query-669)).
177. **S3 credentials as a DuckDB secret:** not verified, not done. Done since, in #741 ([CLOUD-STORAGE-CONNECTIONS.md](../specs/CLOUD-STORAGE-CONNECTIONS.md#s3-credentials)).
178. **Retention of draft traces:** not done. Done since, in #741 ([SETTINGS.md, "Traces of AI suggestions and drafts"](../specs/SETTINGS.md#traces-of-ai-suggestions-and-drafts-semanticmodeltraces-741)).

## As delivered

Where this list and an earlier section differ, the specs say how the product behaves.

| Issue | Built |
|---|---|
| [#667](https://github.com/marinoscar/knecta/issues/667) | This design record and the mocks |
| [#668](https://github.com/marinoscar/knecta/issues/668) | A query recognised as a dataset source, the read-only rules, the tables a query reads, the settings |
| [#669](https://github.com/marinoscar/knecta/issues/669) | The read-only test of a query with its columns and first rows |
| [#670](https://github.com/marinoscar/knecta/issues/670) | Create, replace and check a dataset from a query, with the primary key proof |
| [#671](https://github.com/marinoscar/knecta/issues/671) | The AI draft of a query from a request in plain language |
| [#672](https://github.com/marinoscar/knecta/issues/672) | The web screens: the query step, Ask AI, Test query and the read-only layers |
| [#673](https://github.com/marinoscar/knecta/issues/673) | Proofs, metrics, drift, regeneration, value index, import and export over a query dataset |
| [#674](https://github.com/marinoscar/knecta/issues/674) | The ontology graph and the Data Agent answering over a query dataset |
| [#675](https://github.com/marinoscar/knecta/issues/675) | The Ontology Doctor checks of query datasets |
| [#676](https://github.com/marinoscar/knecta/issues/676) | Queries over two or more connections, run in DuckDB |
| [#677](https://github.com/marinoscar/knecta/issues/677) | Documentation, screenshots and the end-to-end spec with a stand-in chat model |

No paid answer benchmark and no live model call were run: no model key was provided.

Known limits and follow-up issues:

- [#736](https://github.com/marinoscar/knecta/issues/736): a model without a query dataset has no datasets-only check on agent SQL, and a bracketed join escapes the join check. Done ([DATA_AGENT.md, "Datasets only"](../specs/DATA_AGENT.md#20-datasets-only)). On Snowflake, SQL Server, Databricks, MySQL and DuckDB it is covered by unit tests only.
- [#738](https://github.com/marinoscar/knecta/issues/738): the sensitive-column patterns miss names with spaces or hyphens. Done ([SETTINGS.md, "Sensitive-column patterns"](../specs/SETTINGS.md#sensitive-column-patterns-dataagentvalueindexdenypatterns-738)).
- [#740](https://github.com/marinoscar/knecta/issues/740): the PostgreSQL driver strips characters from a table name and can read another table. Done ([DATABASE-CONNECTIONS.md, "Names in the SQL a driver builds"](../specs/DATABASE-CONNECTIONS.md#names-in-the-sql-a-driver-builds)).
- [#741](https://github.com/marinoscar/knecta/issues/741): S3 credentials are not held as a DuckDB secret, and AI draft traces have no reader and no retention. Secret and retention done ([CLOUD-STORAGE-CONNECTIONS.md](../specs/CLOUD-STORAGE-CONNECTIONS.md#s3-credentials); [SETTINGS.md, "Traces of AI suggestions and drafts"](../specs/SETTINGS.md#traces-of-ai-suggestions-and-drafts-semanticmodeltraces-741)). There is still no route that reads these traces.
- Exact-value rules (points 160 and 171) apply to PostgreSQL inputs; other engines are read as before.
- Error positions on a PostgreSQL database with `SQL_ASCII` encoding can be off after non-ASCII text.
- A metric that mixes a dataset over several connections with a dataset of one connection is not run.
- Snowflake and real file connections have not been exercised.
- Of the opt-in PostgreSQL specs named `test/dataset-query*.pg*`, CI runs `dataset-query-e2e.pg` only ([TESTING.md](../TESTING.md)). Correction (2026-12-24): CI runs the others too, in the job **Dataset Query Integration** ([TESTING.md, "Datasets From a Query, End to End"](../TESTING.md#datasets-from-a-query-end-to-end-677)).
