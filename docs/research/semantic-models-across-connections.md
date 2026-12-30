# Semantic models across connections

**Date:** 2026-12-23. **Status:** design record of epic [#635](https://github.com/marinoscar/knecta/issues/635). Routes and changes are described as **planned**; how the product behaves today, including the parts already built, is in the specs.

**Note (2026-12-25).** Epic [#890](https://github.com/marinoscar/knecta/issues/890) replaced part of section 10. Step 1 of the wizard is now three screens (sources, databases, tables) with a bar at the bottom, not the tree, chips and three panels. A new connection is created on its own page (`/connections/new`), not in a dialog. A connection's saved database is a default, not a limit. Mock 01 is replaced by [the table picker mocks](../ux/mocks/semantic-model-table-picker/README.md). The text below is kept as written; how the product behaves is in [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md).

This is the reference for child issues [#636](https://github.com/marinoscar/knecta/issues/636) to [#650](https://github.com/marinoscar/knecta/issues/650). It is binding: build from it. Where an issue or a mock differs from this document, this document wins; section 20 lists the points where it does. How the product behaves today is in [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md).

**Mocks:** [gallery](../ux/mocks/semantic-model-connections/README.md), three screens in the dark theme. The data in them is invented.

| # | Mock | Issue |
|---|---|---|
| 01 | [Choose tables across connections (step 1)](../ux/mocks/semantic-model-connections/01-choose-tables.png) | #641 |
| 02 | [Name and generation context (step 2)](../ux/mocks/semantic-model-connections/02-name-and-context.png) | #643 |
| 03 | [Generation running, with relationships found (step 3)](../ux/mocks/semantic-model-connections/03-generate-running.png) | #646 |

## 1. Background

### 1.1 What is asked

1. One semantic model can span several connections. A person picks tables from any number of them.
2. Apache Ossie is the core principle. The model stays one valid Ossie document.
3. The generation agent works across connections and finds and proves relationships between them.
4. The database of a connection is optional.
5. Choosing tables is one good screen: browse every connection, search across them, select on a filter, see what is selected.
6. The generation context has no length limit, is read whole by every AI step, and the name and the context have their own step.

The owner's words: "I should be able to select multiple connections because the OSI specifications support that." "Don't limit how much context in text we can pass." A separate step for choosing sources was shown and rejected.

### 1.2 The state at the start of the epic

Paths are under `apps/api/src/` unless noted.

**Connections**

- `DataConnection.databaseName` is already optional in the table, the DTOs, the form and the drivers. What is mandatory is one database per semantic model.
- A saved database name, description or user name cannot be cleared: `ConnectionDialog.tsx` sends `undefined`, and the old value stays.
- Database types: `postgresql`, `mysql`, `sqlserver`, `databricks`, `snowflake`, `s3`, `azure_blob`. Only `postgresql`, `snowflake`, `s3` and `azure_blob` implement discovery (`connections/drivers/index.ts`, `supportsDiscovery`). The wizard offers every connection whose last test passed.
- PostgreSQL `listTables` runs one `reltuples` query per table, in sequence, and can return -1.
- Deleting a connection cascades to its semantic models and runs.

**Semantic model and connection**

- `semantic_models` and `semantic_model_runs` each hold one required `connection_id` and `database_name`. A run's `selected_tables` are `schema.table` strings.
- The pair is read by generation, regeneration and drift, remap, the rechecks, the time flag probe, the import source check, the Data Agent (`runValidatedQuery` takes one `connectionId`), the value index, verified queries, answer review and the Ontology Doctor.
- A dataset `source` is written as `database.schema.table` with no quoting (`semantic-models/agent/describe/describe-output.ts`). Several helpers split it on dots and most keep only `schema.table` (`schemaTableOf`, `splitSource` and others), so the same table name in two databases would collide.
- `proveRelationship` takes one connection for both sides.
- The connection pool is keyed per connection, and `DiscoveryService` takes the connection per call. Both already accept several connections.
- The Deep research combine (`data-agent/agent/research/combine.ts`) joins complete results in in-memory DuckDB. Today all its inputs come from one connection.

**Wizard and context**

- One page of 890 lines (`apps/web/src/pages/NewSemanticModelPage.tsx`): source, database, tables, generate. It renders every table and never lists what was picked.
- The context is cut at 2,000 characters in the wizard and by the run request, 8,000 by the context routes, and is sliced to 8,000 when a generated model is stored (`semantic-models/agent/nodes/persist-model.ts`).

**Data lake note (verified in #650, fixed in #705).** The fault was real. The data lake driver built every address as `<bucket>/default/<table>.parquet`, so the database and schema of a dataset `source` were not honoured. A table of the same name in a `default/` folder was read without an error. The driver now resolves each table a statement reads to its bucket or container, folder and file ([CLOUD-STORAGE-CONNECTIONS.md](../specs/CLOUD-STORAGE-CONNECTIONS.md#table-name-resolution-detail)). Not tested against real S3 or Azure.

## 2. What Ossie says about sources

Read from `core-spec/spec.md` and `ossie-schema.json` of [Apache Ossie](https://github.com/apache/ossie) (0.3.0.dev0) and the vendored 0.1.1 schema (`apps/api/src/semantic-models/agent/osi/schema/`). Knecta stores 0.1.1 and exports 0.1.1 or 0.3.0.dev0.

- **There is no connection, datasource or catalog object** in either version. A dataset has `name` and `source`.
- **`source`:** in 0.1.1 a string, described as "database.schema.table or query". In 0.3.0.dev0 a string or `{ kind: table, identifier: [parts] }`: "A string `source` can name a table or view, or contain a query. Its interpretation is consumer-specific." For the identifier: "The last part names the table or view. The preceding positions imply no particular catalog or schema level."
- **Relationships are logical:** `from` and `to` name datasets of the document, and `from_columns` and `to_columns` name "fields declared in the `from` and `to` datasets, not columns of those datasets' sources". The specification is silent on where the two datasets live, so a relationship between datasets of different sources is an ordinary Ossie relationship. How to run such a join is left to the consumer.
- **Extensions:** `custom_extensions` in 0.1.1; `nonportable_extensions` in 0.3.0.dev0, with `data` as an object. "Core semantics MUST NOT depend on extensions."
- **Not supported by the specification:** a dataset that uses another dataset as its `source`, cross-model references, a bundle of models.

So the specification allows a model whose datasets come from several databases or systems, and defines nothing about connections. Which connection a dataset belongs to, and how a join across sources runs, are Knecta's responsibility.

## 3. Principles

Binding for every child issue.

1. **One model, one Ossie document.** It validates against the Ossie schema of its version. No Knecta-only format, no second document per connection.
2. **The document is complete without Knecta's extension.** Each `source` is a full `database.schema.table` (0.1.1) or identifier list (0.3). The reference to a Knecta source is extension data. A document with the extension stripped still validates and imports; the import then asks which source each database maps to.
3. **Connections never enter the document.** No connection id, host, account or credential is written into a model or an export.
4. **A relationship across connections is a normal Ossie relationship**, proved on data like any other. A check that cannot run is `inconclusive`, never `passed`.
5. **Warehouse access stays read-only by construction.** Every query goes through the read-only validator and the existing runners. A cross-connection proof reads key values only.
6. **DuckDB is the engine for anything that spans sources**: each source is queried on its own connection, and the results are joined in DuckDB. No `ATTACH`, no federation inside a warehouse.
7. **The context is never cut.** The only stop is a context that cannot fit the model's window, and the run says so before spending anything.
8. **Existing single-connection models keep working unchanged.** Migrations only add and backfill, and old request bodies are accepted.
9. **Nothing sensitive in logs or audit:** no data value, key value, context text, search text, SQL or prompt. Ids, names, codes, counts and timings only.
10. **A change to Data Agent prompts, routing, grounding or verification is measured** by the component checks and the offline specs. A paid answer benchmark runs only when the owner provides a key and budget, and is otherwise reported as not run.

## 4. Decisions

1. No "select sources" step: sources are derived from the tables chosen (owner).
2. A connection filter in the picker: text, and the chips All, Warehouses, Files, With selected (owner).
3. The database is optional everywhere. Empty means "every database the login can read".
4. Limits: 20 connections and 2,000 tables per run, shown in the UI. They guard against accidents and are not design limits. Change them here if the owner asks.
5. Context: no length limit, stored as ordered parts. Text files are read in the browser and stored as text. Nothing is summarised or retrieved; the whole text is passed (owner).
6. A cross-connection proof samples up to 5,000 distinct keys per side by default (`semanticModel.crossSource.sampleKeys`).
7. A metric or a verified query that spans connections is not run until #649. It is kept as `not_checked` or refused with a clear code, never passed.
8. Answers that need datasets from two connections work in Standard mode and in Deep research (owner, 2026-12-23). See section 14.
9. "Database optional" is read as: optional on the connection and when choosing tables. A model with no live connection at all (an imported Ossie document only) is not in scope. Confirmed by the owner (2026-12-23).
10. The short description field, attaching text files and "Insert outline" were proposed in the mock and not objected to.
11. The legacy columns (`semantic_models.connection_id`, `database_name`) stay for one release and are dropped in a later migration.

## 5. Terms

| Term | Meaning |
|---|---|
| Source | One `(connection, database)` of one model, with a stable `key` |
| Source key | The slug of a source. The only reference to a source that a document holds |
| Table reference | `{ connectionId, database, schema, table }`, names as the catalog gives them |
| Cross-source | Between datasets of two different sources. Two databases of one connection are two sources, so a link between them is cross-source and is proved in DuckDB. The UI label is "Across connections" |

## 6. Data model

Through `database-dev`. Migrations only add, then backfill.

### 6.1 `semantic_model_sources` (#638)

| Column | Rules |
|---|---|
| `id` | UUID |
| `semantic_model_id` | cascade |
| `connection_id` | restrict |
| `database_name` | nullable: null means "whatever the dataset's source names" |
| `key` | short slug, `[a-z0-9-]`, at most 40, unique per model, for example `ventas-warehouse` |
| `position` | order of the sources; position 0 is the first source |
| `created_at`, `updated_at` | |

- Unique on (`semantic_model_id`, `connection_id`, `database_name`). PostgreSQL treats nulls as distinct, so the migration also adds by hand a partial unique index on (`semantic_model_id`, `connection_id`) where `database_name` is null.
- Every writer of this epic stores the database of the table reference. A null database is read as covering every database of the connection; a source with the exact database wins over it.
- The key is made from the connection name. When taken, the database name is added, then a number. It never changes when a connection is renamed.

### 6.2 Runs and legacy columns (#638)

- `semantic_model_runs.selection` JSONB, new: `[{ connectionId, database, schema, table }]`. `selected_tables` stays for old runs; `selected_schemas` is derived. A run that stored no `selection` (an old run, a regeneration run) has it derived from those columns when read.
- `semantic_models.connection_id` and `database_name`, and the run's pair, become nullable, are kept filled with the first source for one release, and are marked deprecated in the schema comment.
- **Backfill:** one source row per existing model from its pair, `key` from the connection name. Every dataset of that model belongs to it. No document is rewritten.

### 6.3 Connection in use (#637, #638)

The cascade from a connection to `semantic_models` and `semantic_model_runs` becomes `Restrict`, and `semantic_model_sources.connection_id` is `Restrict`. A run that has no model (a failed or deleted one) is deleted with the connection in the same transaction, so that it cannot block the delete without being listed. The benchmark suite uninstall removes its model before its connection.

### 6.4 Context (#642)

`semantic_model_context_parts` (cascade with the model):

| Column | Rules |
|---|---|
| `id` | UUID |
| `semantic_model_id`, `position` | ordered per model |
| `kind` | `text` or `file` |
| `title` | the file name, or empty |
| `text` | `TEXT`, no limit |
| `added_by_id`, `added_at` | set by the server |

- Backfill: a model with `generation_context` gets one `text` part. The column is kept filled with the joined text for one release.
- `semantic_model_runs.context_parts` JSONB, new: the parts of a run whose model does not exist yet. Persist copies them into the table.
- `semantic_model_runs.cached_tokens`, new, nullable.
- **Joined text:** parts in order, separated by a blank line. A `file` part is preceded by the line `### File: <title>`. One text part joins to exactly its own text, so existing prompts do not change.

## 7. Source identity and the Ossie document (#639)

One module, `semantic-models/sources/dataset-source.ts`: `parseDatasetSource(dataset, sources) → { sourceKey, connectionId, database, schema, table }`, `formatDatasetSource`, `sameTable`, `datasetKey`. Every other splitting of a dataset `source` in `apps/api/src` is replaced by it and deleted, and an architecture spec keeps it that way.

### 7.1 Writing `source`

`source` is `database.schema.table`. A part is written bare, exactly as today, unless it needs quoting. A part needs quoting when it:

- contains `.` or `"`, or
- starts with a backtick or `[`, or
- starts or ends with white space.

A quoted part is wrapped in double quotes, with each `"` doubled.

| Database, schema, table | `source` |
|---|---|
| `shop`, `public`, `orders` | `shop.public.orders` |
| `shop`, `public`, `order.items` | `shop.public."order.items"` |
| `my.db`, `Sales`, `Order Lines` | `"my.db".Sales.Order Lines` |
| `shop`, `public`, `say"hi` | `shop.public."say""hi"` |

So every document written today for names without these characters stays byte-identical.

### 7.2 Reading `source`

1. Split on dots that are outside a quoted part. A part is quoted only when it **starts** with `"`, a backtick or `[`; it ends at the matching `"`, backtick or `]`, and a doubled closing character is one literal character. A quote character inside a bare part is literal.
2. Three parts are database, schema, table. Two are schema and table, with the database of the dataset's source row.
3. **Old unquoted names with dots.** When there are more than three bare parts and the text starts with `<database>.`, where `<database>` is a database of one of the model's sources (longest first), then the next part is the schema and the rest is the table. This is how the writer built such a string.
4. Anything else (one part, an empty part, an unclosed quote, a query) names no table. The caller treats it as today: not checkable, never guessed.

Names are stored in their exact letter case. They are compared without case, as today.

### 7.3 Which source a dataset belongs to

The Knecta extension value `source_key` of the dataset, written through `agent/osi/knecta-extensions.ts`:

```yaml
custom_extensions:
  - vendor_name: COMMON
    data: '{"knecta":{"source_key":"ventas-warehouse"}}'
```

- `vendor_name` is `COMMON`: the 0.1.1 schema allows only its own vendor list, so `KNECTA` would not validate. The 0.3 export writes `vendor_name: KNECTA` with `data` as an object, as it does today.
- With one source the value may be absent and resolves to that source. When a model gets a second source, the same write gives every dataset that lacks the value the first source's key.
- With several sources and no value, the dataset is matched by the database in `source`. No match, or more than one, is unresolved and reported; it is never guessed.
- `source_key` is never merged into `ai_context` and never reaches a prompt from there. It **is** part of the model hash (another source is another table), and it is absent on an unchanged single-source model, so no existing ontology turns "out of date".

### 7.4 Elements and names

- `datasetKey` is source key, database, schema and table, lower case. `sameTable` compares all four.
- Dataset names stay unique in the document, so element keys do not change shape. A dataset is named after its table. When the name is taken, it is `<schema>_<table>`, then `<source_key>_<table>`, then a number, in selection order.
- A generated dataset name never contains a dot (a dot becomes `_`), because element keys join `dataset.field` with a dot. The `source` keeps the real name.

### 7.5 Export and import

- **0.1.1 export:** unchanged for existing models.
- **0.3 export:** `source: { kind: table, identifier: [database, schema, table] }`, each part the raw name without quoting. A `source` that names no table stays a string. This changes the 0.3 output of every model, single-source ones included; their snapshots are updated once, on purpose.
- **Import** (`POST /:id/import`, which takes 0.1.1 as today): see section 8.3.
- **Tests:** the stored document of a two-source fixture validates against 0.1.1; its 0.3 export validates against 0.3.0.dev0; a document with the extension removed still imports.

## 8. Routes: semantic models

Permissions are those of today unless stated. Naming a connection also needs `connections:read` (403). All new request fields are optional, and old bodies are accepted.

### 8.1 Read a model (#638)

`GET /api/semantic-models` and `GET /api/semantic-models/:id` add:

```json
{ "sources": [ { "key": "operaciones", "connectionId": "…", "connectionName": "Operaciones", "dbType": "postgresql", "databaseName": "erp" } ] }
```

`connectionId` and `databaseName` stay (first source), marked deprecated in Swagger.

### 8.2 Create a run (#638, #642)

`POST /api/semantic-models/runs` (`semantic_models:generate`)

```json
{
  "name": "Ventas y operaciones",
  "description": "Orders and supplier purchases",
  "selection": [ { "connectionId": "…", "database": "erp", "schema": "public", "table": "purchase_orders" } ],
  "contextParts": [ { "kind": "text", "title": "", "text": "# Business …" } ],
  "dataImportId": null
}
```

| Field | Rules |
|---|---|
| `selection` | 1 to 2,000 table references from at most 20 connections |
| `contextParts`, `context`, `instructions` | At most one. `context` and `instructions` (old name) are one text part. No length limit |
| `dataImportId` | As today |
| Old body | `{ connectionId, databaseName, selectedSchemas, selectedTables, … }` still works and is converted: each `schema.table` splits at its first dot |

| Status and code | When |
|---|---|
| 400 | Invalid body, or both `selection` and the old fields |
| 403 | No `connections:read` |
| 404 | A connection does not exist |
| 409 `SEMANTIC_MODEL_NAME_TAKEN` | A model already has the name (#643) |
| 422 `SOURCE_NOT_DISCOVERABLE` | A connection was never tested successfully or cannot list tables (`details: { connectionId, reason: not_tested|no_discovery }`) |
| 422 `SELECTION_TOO_LARGE` | Over a limit (`details: { limit: tables|connections, max }`) |

The run stores `selection`, each table once. A `description` is kept in the run's `plan` (`{ kind: "generation", description }`) until persist writes it to the model. A connection made by a data import, and the suite connection of a benchmark's generated variant, need no successful test.

In force only until #644: the `MULTI_SOURCE_NOT_SUPPORTED` refusal comes from the stream route: the run is marked `failed` and the answer is a 422 JSON body, not a stream.

Source rows are written with the model at persist. In force only until #644: a run with more than one source is stored and then fails at execution with `MULTI_SOURCE_NOT_SUPPORTED`, before any warehouse or model call.

**Model names.** #643 asks for a unique name; today names are not unique. `POST /api/semantic-models/runs` answers 409 `SEMANTIC_MODEL_NAME_TAKEN` when a model already has the name (compared trimmed and without case). The benchmark's generated variant is exempt: it is built next to the one of the same name it replaces. The wizard checks on blur with `GET /api/semantic-models?search=`. No database constraint is added, so existing duplicates, renames and regeneration are unaffected.

**Data imports** are connections (their database is the bucket, their schema `_root`). They are chosen in `selection` like any other; `dataImportId` stays optional and is only checked for `ready`.

### 8.3 Import (#639)

`POST /api/semantic-models/:id/import` adds `sourceMap: { "<database or source_key>": "<source key of the model>" }`.

- A dataset is resolved by its `source_key`, else by its database, through the map first. With one source, a database the stored document already names is that source's, and a dataset with no database and no key goes to it.
- A dataset whose database no source of the model covers: 422 `IMPORT_SOURCE_UNMAPPED` with `details.unmapped: [{ dataset, source }]`, on a dry run too.
- A dry run also returns `sourceMapping: [{ dataset, sourceKey }]`, the mapping it would use.
- The source check looks up each dataset on its own source (#647).

### 8.4 Context (#642)

`GET /api/semantic-models/:id/context` returns `{ context, parts: [{ id, kind, title, text, addedBy, addedAt }], length, createdBy, updatedBy, updatedAt, modelVersion }`. `context` is the joined text.

`PUT /api/semantic-models/:id/context` takes `{ parts: [{ id?, kind, title, text }] }` or `{ context }` (one text part; `""` or `[]` clears). A part sent with the id of a stored one keeps its `addedBy` and `addedAt`. `If-Match` as today: 428 absent, 409 `MODEL_VERSION_STALE`. A change raises the model version and calls `announceModelChange`. Audit: ids and length, never the text.

A `title` is at most 500 characters. Text is stored as sent; a part with only white space is left out. Text with a NUL character or half of a surrogate pair is 400.

### 8.5 Measure (#642)

`POST /api/semantic-models/context/measure` (`semantic_models:read`; stores nothing, calls no model; not audited)

Request: `{ parts | text, provider?, tables?, columns? }`.

Response:

```json
{ "characters": 0, "tokensEstimate": 0, "estimateMethod": "characters_per_4",
  "modelWindowTokens": null, "share": null, "fitsOneCall": null,
  "perRunCalls": null, "perRunTokensEstimate": null }
```

- `tokensEstimate` uses the provider's tokenizer where one is available, else characters ÷ 4. Knecta ships no tokenizer today, so it is characters ÷ 4, and the web says "about".
- `modelWindowTokens` comes from a new table of context windows beside `llm/model-capabilities.ts`. No such table exists today. For an unknown model it is null, and so are `share` and `fitsOneCall`; the web shows the tokens without a bar and nothing is blocked.
- `perRunCalls` is computed only when `tables` and `columns` are sent: the describe calls (`semanticModel.describe.columnsPerCall`) plus one call for each other phase that is on. `perRunTokensEstimate` is `perRunCalls × tokensEstimate`: the context part of the run only.
- `modelWindowTokens` is the smallest known window among the models of the phases that are on. `fitsOneCall` compares the context alone with it, and is null when it fits but another model's window is unknown.

### 8.6 Context on other routes (#642)

`context` on `POST /:id/runs` (override), `POST /:id/elements/:elementId/suggestions`, `POST /:id/suggestions/synonyms` and the draft route of epic #618 (`POST /:id/elements/draft`) loses its limit; an override stays one text. `instructions` of `POST /:id/runs` loses its limit too: it joins the same prompt block.

**Transport limit.** These routes, `POST runs`, `PUT context` and `POST context/measure` accept bodies up to 20 MB. Fastify's default is 1 MB, and so is nginx's `client_max_body_size`, which `infra/nginx/nginx.conf` does not set: **both** must be raised for these routes. A larger body is 413. The API docs call it a transport limit. A host proxy in front of the stack needs at least 52 MB, since context files are uploaded through it (`infra/deploy/knecta.conf` allows 110 MB).

### 8.7 Regeneration (#644, #647)

`POST /api/semantic-models/:id/runs`: each entry of `tables` is a `schema.table` string (the first source, as today) or `{ sourceKey } | { connectionId, database }` plus `{ schema, table }`. A table of a connection the model does not have adds the source when the model is stored. Errors add 422 `SOURCE_NOT_DISCOVERABLE` and `SELECTION_TOO_LARGE`. `failed_tables` keeps the source of each failed table.

### 8.7a Runs and progress (#644 to #646)

`GET /api/semantic-models/runs/:runId`, `GET /api/semantic-models/runs` and `GET /api/semantic-models/:id/runs` add `selection`, `sources: [{ key, connectionId, connectionName, dbType, databaseName }]` and `contextSummary: { parts, files, characters }` (never the text). For an old run, `selection` is derived from `selectedTables`. The wizard's retry restores it.

- `progress` gains `relationships: [{ fromDataset, fromColumns, toDataset, toColumns, crossSource, outcome, reasonCode?, engine, sampledKeys?, matchedKeys?, matchRate? }]`, with `outcome` one of `passed`, `failed`, `inconclusive`. Names, counts and ratios only. `report` gains per-source counts: `[{ sourceKey, tables, failedTables, durationMs }]`.
- The phase list shows `relationships` as "Relationships inside each connection" and `cross_source_relationships` as "Relationships across connections", each with found, proved and candidate counts.
- The stream route sends the existing events; after each proof it adds `relationship_checked` with one entry of the shape above.

### 8.8 Drift (#647)

`GET /api/semantic-models/:id/drift`: one catalog read per source, in parallel.

```json
{ "status": "partial",
  "sources": [ { "key": "operaciones", "status": "unavailable", "reasonCode": "discovery_failed" } ],
  "newTables": [ { "sourceKey": "…", "table": "public.returns", "type": "TABLE", "previouslyFailed": false } ] }
```

Every existing list stays, and each entry gains `sourceKey`. `sources[].status` is `checked`, `partial` or `unavailable`. The datasets of an unavailable source are listed in `inconclusiveTables`; they are never reported as "no drift" or as removed.

### 8.9 Authoring routes of epic #618 (#647)

| Route | Change |
|---|---|
| `GET /:id/tables/available` | Takes `sourceKey`, or `connectionId` and `database`. Default: the first source |
| `POST /:id/elements/from-table` | Takes the same, with `table` |
| `POST /:id/elements` and `POST /:id/elements/check` | For a dataset (`check`: a new one, or the `datasetFragment` of a relationship), take `datasetSource: { sourceKey } | { connectionId, database }`. A new connection adds the source in the same write. With several sources and no way to tell which: 422 `SOURCE_REQUIRED` |
| `POST /:id/elements/check`, kind relationship | Across sources it runs the proof of section 12. `RELATIONSHIP_NOT_PROVEN` is unchanged: `failed` blocks accept, `inconclusive` does not |

`datasetSource` is request data; it is never written into the document except as `source_key`.

### 8.10 Rechecks and remap (#645, #647)

`POST /:id/elements/:elementId/recheck` and `.../remap` keep their bodies, responses and error codes. Each runs on the connection of its dataset. A relationship across sources is rechecked with the proof of section 12. A metric across sources stays `not_checked` with `cross_source_metric`.

## 9. Routes: connections and catalog

### 9.1 Connections (#637)

| Route | Change |
|---|---|
| `GET /api/connections`, `GET /api/connections/:id` | Add `capabilities: { discovery: boolean }`, from the driver registry |
| `PATCH /api/connections/:id` | Accepts `null` for `databaseName`, `description`, `username`, and stores it |
| `DELETE /api/connections/:id` | 409 `CONNECTION_IN_USE` with `details.semanticModels: [{ id, name }]` while a model uses it (legacy column or source row). Nothing is deleted |

PostgreSQL `listTables` becomes one query for names, types and estimates; an estimate below 0 is left out. Without a database it connects to the connection's default, falls back to `postgres`, and reports which was used. The form says the database is optional (hidden for `s3` and `azure_blob`).

### 9.2 Catalog (#640)

All under `/api/catalog`, `connections:read`, read-only, never a data value, 120 requests per user per minute (429). Logs hold ids, counts and timings, never the search text. Built on the listing functions of `semantic-models/catalog/catalog-listing.ts` and `GET :id/tables/available` of epic #618; no second listing is written.

| Route | Request | Response |
|---|---|---|
| `GET /connections` | `q?`, `kind=warehouse|files` | `[{ id, name, dbType, kind, databaseName, capabilities, lastTestedAt, tableCountEstimate? }]` |
| `GET /connections/:id/tree` | `database?` | Without it: `{ databases: [{ name }] }` (one when the connection has a database set). With it: `{ database, schemas: [{ name, tableCount, reason? }] }`; `tableCount` is null, with `reason`, for a schema that could not be listed |
| `GET /tables` | `connectionIds` (repeated, at most 20), `database?`, `schema?`, `q?`, `type=table|view|files`, `sort=name|rows`, `page`, `pageSize` (50, at most 100), `refresh?` | `{ items: [{ connectionId, connectionName, dbType, database, schema, name, type, rowCountEstimate?, columnCount?, comment? }], total, page, pageSize, partial: [{ connectionId, reason }] }` |
| `POST /tables/resolve` | `{ filter: { connectionIds, database?, schema?, q?, type? } }` | `{ items: [{ connectionId, database, schema, table, type, rowCountEstimate?, columnCount? }], total, partial }`; at most 2,000 |
| `GET /tables/columns` | `connectionId`, `database`, `schema`, `table` | The columns, as the existing columns route gives them |

| Status and code | When |
|---|---|
| 400 | Invalid query; `GET /tables` without `q` and without `schema` or `database` (no unbounded listing) |
| 403 | No `connections:read` |
| 404 | Unknown connection |
| 404 `DATABASE_NOT_FOUND` | A tree request names a database the connection does not have, or its login may not read |
| 422 `SOURCE_NOT_DISCOVERABLE` | A named connection cannot list tables |
| 422 `SELECTION_TOO_LARGE` | `resolve` matches more than 2,000 |
| 503 `CATALOG_UNAVAILABLE` | The one connection of a tree or columns request cannot be read |

A search fans out with a time limit per connection (8 s). A connection that fails or times out is listed in `partial` and the rest is returned. Schema listings are cached in memory for 5 minutes per connection, database and schema.

## 10. The wizard and review screens

| Issue | Screens |
|---|---|
| #641 | Step 1: connections panel, search, "Select all N matches", selected panel, column preview. Below `sm` three tabs with a sticky footer. One table picker for the product: #623's picker uses these components |
| #643 | Step 2: name card, context editor (`GenerationContextEditor`), size meter, side panels. The same editor in the model's Context dialog and the regeneration override |
| #646 | Step 3 and run page: both relationship phases, relationships found with proof, Cancel. Sources line, source chips and filters, "Across connections" filter, evidence wording |
| #647 | Drift dialog grouped by source; remap reads the dataset's connection |

- The search scope is the connections opened or chosen in the tree, narrowed by the filter, with a "Search all connections" toggle. The list has a type filter, a sort, "Clear" and a column preview drawer; connections in `partial` are a warning line. With no search text and no database or schema chosen, it asks for one of them instead of listing (section 9.2).
- "+ New connection" opens `ConnectionDialog` and adds the result to the tree. Next needs at least one table.
- Step 2: the name is required (409 handled on submit). Above the model's window an error banner shows the numbers and Next is disabled. Never a character counter with a maximum. The editor stays usable with 1 MB of text. Files accepted: `.md`, `.txt`, `.csv`, `.yaml`, `.json`; binary files are refused.
- Model pages (#646): a Sources line in the header, a source chip and filter on Datasets, an "Across connections" chip and filter on Relationships, and the proof worded in `relationshipEvidence.ts`. The runs list shows each run's connections.
- Selection state is a map keyed by connection, database, schema and table, never a string split on a dot. It survives paging, filtering, going back and a retry.
- A connection with `capabilities.discovery` false is shown greyed with the reason, and cannot be opened. Data imports appear as a connection kind.
- The time estimate is columns ÷ `columnsPerCall`, shown as a range.
- Sources are told apart by name, never by colour alone.
- Follow [UX-DESIGN-SYSTEM.md](../UX-DESIGN-SYSTEM.md): kit components, no hex colours, no new navigation, touch targets at least 44 px, screens added to `scripts/ux-screens/web.mjs` (headful Chromium under `xvfb-run -a`).

## 11. Generation across connections (#644)

- **State:** `sources: [{ key, connectionId, databaseName, dbType }]` and each table's source. The single pair leaves the state. Every node resolves the connection of its table or dataset.
- **Profile:** each table on its own connection, connections in parallel, `SEMANTIC_MODEL_CONCURRENCY` (5) applied per connection. A connection that fails marks its tables failed with a reason code; the run continues. The failed-tables report gains the source.
- **Describe:** the prompt states each dataset's engine and dialect. The context is included whole.
- **Relationships inside a source:** unchanged, in the source's SQL. A single-source run gives the same document as before (snapshot).
- **Relationships across sources:** a no-op node, filled by #645.
- **Metrics:** proposed per model. All datasets in one source: dry-run there. Spanning sources: kept with check `not_checked`, reason `cross_source_metric`, never `passed`. A person may accept it, as with any unchecked metric.
- **Verifier and repair:** a group never mixes dialect assumptions; findings name the source.
- **Persist:** writes the source rows and `source_key` per dataset.
- **Report:** per source, tables, failed and time. No log or audit line holds a sample value.
- **The hand-made dataset path** of epic #618 builds `source` the same way (section 7).

### 11.1 The context in every step (#642)

Describe, relationships (in and across), metrics, verifier, repair, domains and suggestions read the whole context. It comes first in the prompt as a stable block, so that the provider's prompt caching applies where offered; cached tokens are recorded on the run. No code truncates it. When the context plus the largest prompt of a phase exceeds the known window of the configured model, the run fails before the first call with `CONTEXT_EXCEEDS_MODEL_WINDOW` and the numbers. With an unknown window, a provider refusal for size fails the run with the same code.

## 12. Relationships across sources (#645)

New module `semantic-models/agent/relationships/cross-source/`. It is used by generation, recheck, `elements/check`, the draft candidates of epic #618 and the Doctor's full examination.

### 12.1 Candidates

1. **In code:** pairs of fields in different sources where one side is a key (primary, unique, or distinct ratio near 1 in its profile), names match after normalisation (`agent/utils/naming-heuristics.ts`), types are compatible (section 12.3) and value shapes agree (length, character class, numeric range). Best score first, at most `maxCandidates`.
2. **From the context:** the relationships phase reads all of it. A link a person wrote ("X in A is the same code as Y in B") is a candidate. A statement that two keys differ removes the candidate and is recorded as the reason.
3. **From the model** (phase `relationships`): validated in code. Both fields must exist, or the proposal is dropped and reported.

Two connections with the same schema give an `id` to `id` candidate for each pair of same-named tables. One that ends `inconclusive` is kept for review.

### 12.2 Sampling

Each side cannot be sampled on its own: two random samples of 5,000 keys from large tables barely overlap, and a true relationship would fail. So the sample is taken from the `from` side, and the `to` side is asked for exactly those keys.

A key is first normalised in SQL (section 12.3); `h(k)` is `MD5(k)`, which PostgreSQL, Snowflake and DuckDB all give as the same hex text.

1. **`from` side**, one query: the distinct normalised keys that are not null or empty, `ORDER BY h(k) LIMIT sampleKeys`. This is a repeatable pseudo-random sample on every engine.
2. **`to` side:** the distinct normalised keys `WHERE h(k) IN (<hashes of the sample>)`, with `LIMIT sampleKeys`, at most 10,000 hashes per statement. No value of one source is written into a statement of the other.
3. Both lists go into one in-memory DuckDB session (`DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS`), which computes the matches. The session is closed after each proof.

Only the key columns' values are read out. Statements are built in code, pass the drivers' read-only validator and carry a `LIMIT`. The time limit of one statement is 60 s, as in the in-source proof. A data lake table is addressed as profiling addresses it, by its full name. These reads used the same driver session as agent SQL, so the fault of the data lake note in section 1.2 affected them too until #705.

### 12.3 Type coercions

Compared values are text, made the same way on both sides. These coercions, and no others:

| Coercion | Rule |
|---|---|
| Text cast | Every key is cast to text |
| Trim | Leading and trailing white space is removed from text keys |
| Case | Text keys are lower-cased (UUIDs included) |
| Integral numbers | A numeric value with a zero fraction is written as an integer (`42.00` → `42`) |
| Composite keys | The normalised columns joined with `CHR(31)` |

| Type families | Eligible |
|---|---|
| integer, decimal, text (with UUID and enum), in any pairing | yes |
| date and time, boolean, float with a fraction, binary, JSON, other | no candidate; a recheck is `inconclusive`, `unsupported_type` |

A decimal with a fraction keeps its scale in the key text (`numeric(10,2)` gives `0.50`, `numeric(10,4)` gives `0.5000`), so keys of different scales do not match.

Lower-casing of accented letters follows the collation of the PostgreSQL column or database ("C" lower-cases ASCII only). Such keys can fail to match but never match wrongly.

**Zero padding is a hint, never applied.** When a proof would fail and one side is numeric text and the other numeric, a second lookup with leading zeros removed records `zeroPaddingMatchRate` in the evidence. The outcome stays as it was.

### 12.4 Measures and outcome

The thresholds are those of the in-source proof (`agent/relationships/prove-relationship.ts`). The unit is the distinct sampled key, not the row.

| Step | Threshold | Outcome |
|---|---|---|
| Sample size | fewer than 20 distinct `from` keys | `inconclusive`, `sample_too_small` (`no_rows` when there are none) |
| Join | no key matches | `failed`, `join_empty` |
| Containment: matched ÷ sampled | below `MIN_CONTAINMENT` 0.5 | `failed`, `low_containment` |
| Better than chance: the same lookup against up to `MAX_DECOYS` 2 other columns of the target with its type family, returning a count only. A target column that is itself a dense run of integers, whose own range explains its share (it does not beat that density by `DECOY_MARGIN`), is left out as a decoy when it would otherwise fail the candidate: any serial key matches such a column, and it would reject a true relationship. The evidence counts these as `denseLeftOut` | the candidate does not beat the best decoy by `DECOY_MARGIN` 0.2 | `failed`, `no_better_than_chance` |
| Target uniqueness: declared, else the existing count query in the `to` source | not unique | `inconclusive`, `target_not_unique` |
| Dense integers: the target key is an integer, and the match rate does not beat the density of its range by `DECOY_MARGIN` 0.2. Stricter than in one source, because two systems give the same names to unrelated serial numbers | no link in the context; a name is not enough | `inconclusive`, `dense_integer_keys` |
| No decoy column, or a composite key | no name evidence and no link in the context | `inconclusive`, `no_decoy_columns` |
| A side cannot be read, or DuckDB fails | | `inconclusive`: `timeout`, `permission_denied`, `unsupported_engine`, `query_failed`, `duckdb_failed` |

An integer column is an integer type or a decimal with scale 0. The recorded types leave out the scale, so it is read from the catalog: one more catalog read for a decimal target column, which includes every whole number of Snowflake (listed as `NUMBER`). Digits stored as text and `numeric` keys without a stated scale are not recognised as serial numbers.

Otherwise `passed`. A check that cannot run is never `passed`. Unmatched sampled keys are a warning on a passed proof. A `failed` candidate is not added to the model and is reported with its rate; one the context excludes is reported with that reason.

### 12.5 What is stored

- A normal Ossie relationship. The Knecta extension value `cross_source: true` is informational: the model is valid without it, and it is kept out of `ai_context` and the model hash.
- Element evidence: `kind: "cross_source"`, `engine: "duckdb"`, `sampledKeys`, `matchedKeys`, `matchRate`, `coercions`, and the check results (`decoys.denseLeftOut` counts the decoy columns left out). Counts and ratios only. Key values are never stored, logged or audited.
- With `semanticModel.crossSource.enabled` off, generation looks for no cross-source relationship. A recheck of an existing one still proves it.

## 13. Ontology, value index, verified queries and the Doctor (#648)

- **Graph:** dataset nodes carry `sourceKey` and the full source; relationships carry `crossSource`. Joins are otherwise unchanged. Projection rules stay (index seek, no `MERGE`, filter by `ontologyId`). `GET /api/ontologies/:id/graph` returns both.
- **Rebuild and `source_model_hash`** cover the sources.
- **Value index:** fields are grouped by source. A failing source marks its fields with a reason and the rest continue.
- **Verified queries:** all datasets in one source: validated and dry-run there. Spanning sources: `POST`, `PATCH` and `validate` answer 422 `VERIFIED_QUERY_CROSS_SOURCE`, and the UI says so. This record defines **no stored cross-source form**, so #649 leaves them refused.
- **Ontology Doctor:** the catalog reader reads each source. An unreadable source gives `inconclusive` findings for its subjects, so the verdict is `needs_attention` at best. The full examination proves in-source relationships in the source and cross-source ones with section 12. A new finding code follows the Doctor rules (`FINDING_CATALOGUE`, the spec, the export allow-list). No values in findings.
- Benchmark suite ontologies stay single-source, except the two-source variant of #649.

**As built (#648).** Where it says more than, or differs from, the list above:

- A verified query has a column `source_key`: the connection a person named because a table name is in two of them. It is not a cross-source form. Two more codes: `VERIFIED_QUERY_SOURCE_AMBIGUOUS` and `VERIFIED_QUERY_SOURCE_INVALID` (422).
- A rebuild disables a stored query that is now across connections, and lists one whose connection cannot be told as `notChecked`. The SQL of an answer review is refused across connections (`SQL_CROSS_SOURCE`).
- The Doctor gives one finding for an unreadable source (`source:<key>`), not one per subject; its affected elements are listed on it. No finding code was added, only reasons and evidence keys.
- A metric over several connections is not run. A verified query on no one connection gets no quick finding (a layer note), and an inconclusive one in the full examination.
- `source_model_hash` hashes the document (each dataset's `source` and `source_key`), not the source rows.
- Graphs built before have no `sourceKey` or `crossSource` until a rebuild.

## 14. Data Agent (#649)

Every Data Agent rule in `AGENTS.md` holds: no model navigates the physical ontology, every join is a declared relationship, warehouse access is read-only through `runValidatedQuery`, and nothing fails silently.

- **Grounding:** the context pack carries each dataset's source. The planner's steps are grouped by source in code. The model never chooses a connection.
- **One source:** the step runs on that source's connection and dialect, in Standard and Deep research. `runValidatedQuery` takes the source of the step. Routing, prompts and the number of model calls of a single-source question do not change.
- **Join path resolver:** returns cross-source relationships marked as such. `checkAllQueryJoins` still requires every join to be a declared relationship of the step. A cross-source relationship is never written as a SQL join against one warehouse.
- **One combine for both modes:** the DuckDB part of `agent/research/combine.ts` (typed tables from complete results, locked session, read-only validator, table check, dry run, one repair) becomes a shared helper. There is no second one. No `ATTACH`.
- **Across sources, Deep research:** one sub-question per source, each returning the join keys and the measures at the grain of the key. The combine joins them in DuckDB on the declared relationship; push-down is skipped. `intermediateRowCap` applies per input; above it the answer is refused or caveated as truncated, per the existing rule, never cut silently.
- **Across sources, Standard mode:** answered too. When grounding finds that the needed datasets, join path included, are in more than one source, the question leaves the simple tier and takes the multi-step plan: one SQL step per source, each returning the join keys and the measures at the grain of the key, then a combine step in DuckDB (not Python) on the declared relationship. Code decides the split by source. `intermediateRowCap` applies per input; a truncated input is refused with a reason that suggests a narrower question or Deep research.
- **Keys** are normalised in code as in section 12.3, so that an answer joins what the proof proved.
- **MCP** `ask_question` gives the same answer as Standard mode in the chat.
- **No connecting relationship:** when no declared relationship connects the sources, `cannotAnswer` says so, in both modes. No fallback answers from one source only.
- **Guards and caveats:** each guard runs per source; one that cannot run for a source is `inconclusive`.
- **Metadata:** the sources used (ids and names) and `crossSource: true`, also in diagnostics and their export allow-list.
- **Verified queries:** stay refused across sources (section 13).
- **Benchmark:** a two-source variant of the fixture suite (a second database) with at least 8 cross-source questions, with a new pack version. Component checks cover join paths across sources.
- **Out of scope:** answering a cross-source question in the simple tier (one step).

No route is added or changed for the Data Agent.

**As built (#649).** Both modes, no switch. Differences from the plan above are rows 16 to 24 of section 20. Behaviour: `docs/specs/DATA_AGENT.md`, section 18. The paid answer benchmark was not run (no LLM key).

## 15. Settings

`semanticModel.crossSource`, a new sub-block of `semanticModel` in `settings.schema.ts`, editable at Administration > Semantic models.

| Key | Default | Range |
|---|---|---|
| `enabled` | true | |
| `sampleKeys` | 5000 | 100 to 100000 |
| `maxCandidates` | 40 | 0 to 200 |

No other setting and no environment variable is added. The limits of decision 4 are constants.

## 16. Limits

| Limit | Value |
|---|---|
| Connections per run | 20 |
| Tables per run, and per "Select all" | 2,000 |
| Catalog page | 50, at most 100 |
| Connections per search | 20, 8 s each |
| Catalog requests | 120 per user per minute |
| Context | none; 20 MB transport limit |
| Cross-source sample | 5,000 distinct keys (setting) |

## 17. Privacy and security

- Connection ids, hosts and credentials never enter a document or an export. A source key is derived from the connection's name, so an export carries that slug.
- The context is never logged or audited: ids and lengths only. Traces store prompts and stay sensitive.
- Search text and key values are never logged, audited or stored.
- Only MD5 hashes of one source's sampled keys are sent to the other source. A hash of a short key can be guessed, so the other system's query log should be treated as holding the sample.
- Warehouse access is read-only through the existing validator and runners.

## 18. Relation to semantic model authoring (epic #618)

[semantic-model-authoring.md](semantic-model-authoring.md) is binding for epic #618 (PR [#633](https://github.com/marinoscar/knecta/pull/633)), which was written for a single connection. **#618 finishes and merges to `main` first.** Only #636 and #637 start before that; this epic is not branched from the #618 branch. #647 amends the authoring record after the merge.

| # | Area | What #618 adds | What this epic changes | Handled in |
|---|---|---|---|---|
| 1 | Connection lookup | `authoring-tables.service.ts`, `drafts.service.ts`, `table-dataset.ts` read `model.connectionId` and `model.databaseName` directly | One resolver (`SemanticModelSourcesService`) and an architecture spec that forbids direct reads | SMC.3 (shim), SMC.12 (migrate) |
| 2 | Table identity | New uses of `schemaTableOf` and `splitSource` | Those helpers are replaced by `dataset-source.ts` and deleted | SMC.4 |
| 3 | Context | `resolveRequestContext` (`context/generation-context.ts`) and the `context` override of suggestions and drafts treat the context as one string | Context becomes ordered parts with no length limit | SMC.7 |
| 4 | Relationship check | `POST elements/check` proves on one connection; `RELATIONSHIP_NOT_PROVEN` (#620) | The same check proves a cross-connection pair in DuckDB | SMC.10 |
| 5 | Model tabs | New dataset, relationship and metric editors (#623 to #625) | Source chips and filters on the same Datasets and Relationships tabs | SMC.11, built on the merged editors |
| 6 | Table picker | A single-select picker for one connection (#623) | The cross-connection picker | SMC.6: one shared component, not two pickers |
| 7 | Design record | `docs/research/semantic-model-authoring.md` is binding and says one connection per model | Points to this record for sources | SMC.12, after #633 merges; **not** in SMC.1 |
| 8 | Shared docs | `docs/specs/SEMANTIC-MODELS.md`, `docs/API.md`, `AGENTS.md` | The same files | Each issue rebases on `main` after #633 |
| 9 | PostgreSQL driver | Fix in the column listing (`postgresql.driver.ts`) | New table listing in the same file | SMC.2: different function; rebase if #633 merges first |

What #618 does not touch, and so cannot conflict: the Prisma schema, `NewSemanticModelPage.tsx`, the Data Agent, ontologies and the Ontology Doctor.

**Shim (#638).** Only `semantic-models/sources/` reads the sources table. The services of #618 read the sources through it; the remaining users of the legacy pair were the Ontology Doctor, value index and verified queries (#648) and the Data Agent side (#649). All have moved; #649 removed the shim, and the architecture spec now allows no exception.

## 19. Plan and out of scope

| Phase | Issues | Note |
|---|---|---|
| 0 Reference | #636 SMC.1 | now |
| 1 Connections | #637 SMC.2 | now |
| Gate | PR #633 merged to `main` | everything below waits |
| 2 Model sources | #638 SMC.3 → #639 SMC.4 | |
| 3 Table picker | #640 SMC.5 → #641 SMC.6 | #640 with #638 |
| 4 Context | #642 SMC.7 → #643 SMC.8 | #642 with phases 2 and 3 |
| 5 Generation | #644 SMC.9 → #645 SMC.10 → #646 SMC.11 | |
| 6 Readers of the model | #647 SMC.12, #648 SMC.13 | with each other |
| 7 Data Agent | #649 SMC.14 | |
| 8 Close | #650 SMC.15 | last |

**Closing (#650).** An end-to-end test (two PostgreSQL databases as two connections, from wizard API path to a Standard mode and a Deep research answer, stating which model calls were stubbed), the guide `docs/guides/SEMANTIC-MODELS-ACROSS-CONNECTIONS.md`, one pass over the specs and `AGENTS.md`, new screenshots (three steps, run page, Relationships tab; desktop and phone, dark and light; old wizard shots removed), and a check of the data lake note of section 1.2: fix it or file a bug with a reproduction.

**Legacy columns.** #648 and #649 remove the last reads of `connection_id` and `database_name`, and the shim goes with them. The columns (on models and runs), and the `generation_context` column, are dropped by a later migration, one release after.

**Out of scope**

- Discovery for MySQL, SQL Server and Databricks (they stay listed as "cannot list tables yet").
- A model without any connection.
- Cross-model references and bundles (the specification has none).
- A cross-connection answer in the simple tier of Standard mode.
- Changing the stored Ossie version (storage stays 0.1.1).
- A stored cross-source verified query.
- Retrieval or summarising of the context.

## 20. Decisions on points found while writing

| # | Point | Decision |
|---|---|---|
| 1 | Independent samples of 5,000 keys per side (#645) would fail true relationships on large tables | Sample `from` by hash; look up those hashes in `to` (section 12.2) |
| 2 | The 0.1.1 schema refuses the vendor name `KNECTA` (#639) | `COMMON` in storage, `KNECTA` in the 0.3 export (section 7.3) |
| 3 | The 0.3 export writes `source` as a string today, and #639 asks for unchanged snapshots | 0.3 changes to the identifier object; 0.1.1 is unchanged (section 7.5) |
| 4 | A 20 MB body also needs nginx (#642 names only the routes) | Raise both (section 8.6) |
| 5 | Knecta has no table of model windows and no tokenizer | New window table; unknown is null and blocks nothing; characters ÷ 4 (section 8.5) |
| 6 | Runs without a model would block a connection delete without being listed | Deleted with the connection (section 6.3) |
| 7 | A nullable column in a unique key does not stop duplicates | Partial unique index (section 6.1) |
| 8 | The decoy check needs other columns of the target | It returns a count only (section 12.4) |
| 9 | Names with dots, quotes, and equal table names in two sources | Sections 7.1 to 7.4 |
| 10 | `POST elements` had no way to name a new connection | `datasetSource`, 422 `SOURCE_REQUIRED` (section 8.9) |
| 11 | No model exists when a run is created, so it cannot store source rows or parts | The run stores `selection` and `context_parts` (sections 6.4, 8.2) |
| 12 | Cross-source verified queries | No stored form; stay refused (section 13) |
| 13 | #643 asks for a unique model name check; names are not unique today | 409 `SEMANTIC_MODEL_NAME_TAKEN` on run creation only, no constraint (section 8.2) |
| 14 | #646 needs the relationships found while a run is going; no route or event gives them | Section 8.7a |
| 15 | An import into a one-source model may name a database that no source covers but the stored document already uses, which would break a re-import of its own export (#639) | With one source, a database the stored document names is that source's (section 8.3) |
| 16 | Section 14 says Deep research makes one sub-question per source | Not built. A sub-question reads every connection it needs and combines inside its sub-run, with the same split and combine as Standard (#649) |
| 17 | Which relationships between connections may join an answer | In the model, not rejected, and check passed or accepted by a person |
| 18 | Two equally short ways between connections | Refused (`several_connections`); the question must name one |
| 19 | Steps that hand values to each other across connections | Merged into one step. Code passes no value between connections. In Deep research, earlier results are passed in words, and a reflection sub-question naming a value from another connection is not run. That guard sees text values only, not numbers |
| 20 | Section 14 allows a truncated input to be refused or caveated | Always refused (`input_truncated`), in both modes |
| 21 | `intermediateRowCap` is a `research` setting | It also bounds Standard combine inputs; the key was not renamed |
| 22 | A two-source "variant of the fixture" with a new pack version | A separate pack, `knecta-two-sources` version 1. The fixture and its version are unchanged. It has no schema-only or generated arms |
| 23 | Requirements check and total checks on a joined result | The requirements check does not run on a combined plan (its requirements are recorded as `inconclusive`). Corroboration's total and second route are not applicable to a joined result |
| 24 | Grading a reference that reads both databases | Tables are loaded into DuckDB and the reference runs there (`docs/specs/BENCHMARKS.md` section 4.7) |
