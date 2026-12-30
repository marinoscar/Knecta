# Ontology Doctor: technical specification

The Ontology Doctor checks one ontology against its source warehouse, its semantic model, its business ontology and its verified queries, and stores the result as a report. The code is in `apps/api/src/ontologies/doctor/`. The reasons for the design are in the [design record](../research/ontology-doctor.md), and the owner's guide is [guides/ONTOLOGY-DOCTOR.md](../guides/ONTOLOGY-DOCTOR.md). The routes are also in [API.md](../API.md#ontology-doctor).

There are two tiers:

- The **quick check-up** (`quick`) reads catalogs and stored state, and runs no query that returns warehouse data. For each [dataset from a query](#query-datasets) it also runs the query once with a limit of zero rows, in a read-only session with a 30 second limit, for at most `quick.maxQueryDatasets` datasets. It keeps the results of the last full examination while the model is the same (section 8).
- The **full examination** (`full`) does everything the quick one does, then proves every relationship, dry-runs every metric and active verified query, and proves the primary key of every dataset from a query on the warehouse, with read-only queries. A verified query that reads a dataset from a query is dry-run with the dataset's query in front.

## 1. Rules

- **Reads only.** A check-up writes its own run, its findings and two audit rows; a user's acknowledgement of a finding (section 10) writes one row and one audit row, and `PUT /doctor/schedule` writes the switches of an ontology. The Doctor never writes a semantic model, ontology, concept, mapping or verified query, and never disables a verified query. A check-up does not create missing element rows or retry a stale projection. A full examination stores no proof on the model and does not touch the validation date of a verified query.
- **A check that cannot run is `inconclusive`, never healthy** (section 9).
- **No model (LLM) call.**
- **A dataset query is run only as checked.** The stored query is read through `semantic-models/sources/dataset-relation-session.ts`, or through the checked relation of `sources/dataset-relation.ts`. The read-only rules are applied again before anything connects, and the read-only validator runs on every final statement. No finding, log, audit row, export or email holds the query text.
- **No values.** Findings, logs and audit rows hold ids, names, codes, type names, counts and timings only: never a data value, question text, SQL, description or expression. The one exception is the grant template of a treatment, which Knecta builds from names (section 4). A stored reason is cut to its code. An error is logged by its class (and Prisma code), not its message. A verified query's question text is read only to answer the finding detail route and is not stored.

## 2. Pipeline

A run lives in the API process that started it and runs in the background, in these stages. Each stage is one step of the run's [progress](#progress), with the stage name as its key:

| Stage | Layer | Does |
|-------|-------|------|
| `loading` | | Reads the ontology, semantic model and its connections, concept mappings, value-index outcomes, verified queries and element check results; builds the dependency index (section 6) |
| `catalog` | | Reads the live catalog of the model's tables, on each of its connections. Then reads the [datasets from a query](#query-datasets): the rules, the tables each query reads and a zero-row run |
| `warehouse` | `warehouse` | Compares the model with the catalog |
| `semantic_model` | `semantic_model` | Checks the stored model |
| `business_ontology` | `business_ontology` | Checks the ontology's state, mappings and value index, and that the graph in Neo4j matches PostgreSQL |
| `verified_queries` | `verified_queries` | Compares the tables and columns of active queries with the catalog |
| `proving_relationships` | `semantic_model` | Full only: reads a row sample of the datasets from a query and proves their primary keys, then the relationships |
| `dry_running_metrics` | `semantic_model` | Full only: dry-runs the metrics |
| `dry_running_verified_queries` | `verified_queries` | Full only: dry-runs the active verified queries |
| `saving` | | Quick only: takes over the results of the last full examination. Folds, fingerprints, judges and stores |

### Progress

A run is a job of the background job module (`apps/api/src/common/jobs`). `ontology_doctor_runs.progress` holds `{ steps }`, and the run routes answer the view every job has (`JobProgressView`): `kind` (`check_up_quick` or `check_up_full`), `status`, `percent`, `stepIndex` (1-based), `stepCount`, `steps`, `startedAt`, `finishedAt`, `updatedAt`, `startedBy` (null unless a person started it), `errorCode`, `canCancel` (true while live; cancelling still needs `ontologies:write`) and `canRetry` (always false: start a new check-up).

| Tier | Steps, in order | Steps that count items (`done` of `total`) |
|------|-----------------|--------------------------------------------|
| Quick (7) | `loading`, `catalog`, `warehouse`, `semantic_model`, `business_ontology`, `verified_queries`, `saving` | None |
| Full (10) | `loading`, `catalog`, `warehouse`, `semantic_model`, `business_ontology`, `verified_queries`, `proving_relationships`, `dry_running_metrics`, `dry_running_verified_queries`, `saving` | `proving_relationships` (keys of query datasets, then relationships, as one count), `dry_running_metrics`, `dry_running_verified_queries` |

A step has `key`, `state` (`waiting`, `running`, `done`, `failed` or `skipped`), `done`, `total` (both null until counted, and for a step that counts nothing) and `errorCode`. A step a tier does not run is absent. Progress is written at most once a second.

A finished run keeps its steps. A completed run has every step finished; in a failed one the step it failed in is `failed` with the run's error code; a cancelled one keeps the counts it reached, its unfinished steps `waiting`. `progress` is null for a run recorded before runs kept their steps. The export does not carry progress.

**Several connections.** A model can have several sources ([Dataset source](SEMANTIC-MODELS.md#dataset-source-639)). Each source is read, proved and dry-run on its own connection, a source that covers several databases database by database (`catalog-parts.ts`). A dataset is looked up in its own source only. A source that is down gives `connection_unavailable` with the subject `source:<key>` and stops its own checks only; being `inconclusive`, it leaves the verdict `needs_attention` at best. A dataset whose source the model does not tell is not read: its table is `table_unreadable` with the reason `source_unresolved`. A model with one connection and one database is checked as before, and its findings name no source.

**Catalog read.** For each source, read at the same time, the schemas listed are those of the model's datasets and those selected by up to 50 of its generation runs, 4 reads at a time, with the same listing code as the drift route. PostgreSQL, Snowflake, S3 and Azure Blob connections have a catalog read; other engines give `catalog_unsupported_engine`. When nothing could be listed, the connection is probed, and a connection that does not open gives `connection_unavailable`. On PostgreSQL an extra existence lookup tells a table or column the login may not read from one that is gone. Without it (other engines, or a failed lookup) a missing table may only lack a grant (`existenceConfirmed: false`). A table that lists no column is treated as unreadable, not as emptied.

**Graph check.** The ontology's status, model, stale flag and concept counts are read from PostgreSQL again, right before the counts in Neo4j, so an edit during the catalog read is not a difference. Two parts are compared by number of nodes and relationships, not by their properties:

- physical: `Dataset`, `Field`, `Metric` and `OntologyMeta` nodes and `HAS_FIELD`, `RELATES_TO` and `USES` relationships, against what the graph builder writes for the stored model
- business: `Concept` and `ConceptRelationship` nodes, against the rows of `ontology_concepts` and `ontology_concept_relationships`

Both are skipped, with the note `graph_check_skipped`, unless the ontology is `ready` and its graph was built from the current model; only the business part while the projection is stale. The read is one read-only query with a limit of 10 seconds (connecting and retries included) and stops when the run is cancelled. Any other failure of this check is `graph_unreachable`, and the run goes on.

### Full examination

- **Elements.** Relationships and metrics that are in the model and not rejected, and active verified queries. An element that a breaking finding already explains (it is in the `affects` of a breaking warehouse finding, or has a breaking finding of its own) is not tested and not counted as unchecked.
- **Datasets from a query.** A sample of their rows is read and their keys are proved first. Relationships and metrics over a query dataset are then proved and dry-run for real, through the query (see [Query datasets](#query-datasets)). A query over [several connections](SEMANTIC-MODELS.md#several-connections-676) is run too, in DuckDB; a table over its row cap leaves the check `inconclusive` (`input_too_large`).
- **Relationships.** Inside one source the proof counts rows on the warehouse. Between two sources (or two databases of one) it is [the proof across connections](SEMANTIC-MODELS.md#relationships-between-connections-645): a sample of distinct keys (`semanticModel.crossSource.sampleKeys`) is read on each side with read-only queries and compared in memory in DuckDB, and no key is stored. A key that the model only declares is not taken as proof that the target is unique. A passing proof is still reported when the share of from-side rows with no match is at or above `full.orphanWarnPercent`; rows with an empty key do not count. Between two sources the share is of sampled keys.
- **Metrics.** Names and join path are checked first, then the stored formula runs on the source of its datasets. When the warehouse refuses it, the portable form that the Data Agent uses is tried too (`portableFormRuns`). A metric over several sources is never sent to a warehouse (`cross_source_metric`). A stored formula that passes is then [tested by group](#metrics-empty-for-a-group) when it has a conditional sum in a numerator.
- **Verified queries.** The same dry run as the validate route, with the same rule that a query reads datasets only ([DATA_AGENT.md](DATA_AGENT.md#20-datasets-only)), on the source of its tables (the stored `sourceKey` counts), without storing its result. A query that fails stays active. A query that runs on no one source is not run and is `verified_query_dry_run_inconclusive`. A query of a model with datasets from a query is sent with the checked query of each dataset it names in front, by the wrapping the Data Agent and the validate route use (`discoveryOverModel`, #674), with the read-only validator on the final statement, as a dry run that returns no row. When the database refuses the part the person wrote, the finding is `verified_query_dry_run_failed` with the engine's code only. When it refuses the query of a dataset, the reason is `query_dataset_fails` and `datasets` names the dataset; the treatment is `edit_query` for that dataset, and the finding is folded under the dataset's own `query_table_removed`, `query_dry_run_failed` or `query_not_read_only` finding when the run has one (a query already listed under such a finding is not run at all). A statement that can no longer be validated as written is `verified_query_dry_run_failed` too, and nothing is sent for it: `table_not_a_dataset` (it reads a table that is no dataset of the model), `statement_not_read` (it cannot be read one way only), `dataset_reference_not_supported` (it names a query dataset in a form that is not accepted) and `dataset_name_redefined` (it declares a CTE with the name of a query dataset). The validate route refuses the same statement, and a rebuild would disable the query. It stays `verified_query_dry_run_inconclusive`, with nothing sent, when a dataset's query reads several connections and the check could not open them (`query_dataset_not_supported_yet`), is on another connection than the statement (`verified_query_cross_source`), no longer passes the read-only rules (`query_not_read_only`; the dataset has its own breaking finding) or the engine runs no dataset query (`unsupported_engine`). When the dry runs judged every active query, the note `queries_not_compared` of the quick comparison is dropped: the catalog has no table for a query dataset, so the comparison cannot judge such a query, and its dry run does.
- **Limits.** One set of limits for the three stages: `full.concurrency` elements at a time, a cap per kind, and an end 10 to 60 seconds before `full.timeoutSeconds` (a tenth of it), so that the results can be stored. What is left is reported in `examination_incomplete`, and the run completes.
- **Connection.** After 3 connection failures in a row, or when the catalog stage could not open the connection, nothing more is tried. One inconclusive finding shows the failure and the rest is counted in `examination_incomplete` (`connection_lost`). A lost connection never counts as a failed element. With several sources the failures are counted per source, only the elements of the source that is down are left out, and a relationship between two sources needs both. The limits above are shared by the run, and `examination_incomplete` names no source.

## 3. Layers

Each layer of a run is `{ layer, status, checked, notes?, openFindings }`.

| `status` | Meaning |
|----------|---------|
| `issues` | The layer has a `breaking` or `degraded` finding |
| `inconclusive` | Something in it could not be checked (an `inconclusive` finding, or a note that marks the check incomplete) |
| `ok` | Neither; `info` findings leave a layer `ok` |

| Layer | `checked` counts |
|-------|------------------|
| `warehouse` | Model tables read, plus tables confirmed missing, plus datasets from a query that ran with zero rows |
| `semantic_model` | Datasets, fields, relationships and metrics, less those that could not be read or compared, plus the fields compared with a query result |
| `business_ontology` | Concept mappings compared with the model, plus the parts of the graph compared (0 to 2) |
| `verified_queries` | Active queries compared with the catalog |

A full examination does not change `checked`: it tests the same elements again.

`openFindings` is `{ breaking, degraded, inconclusive, info }` over the layer's findings that are not folded (section 7) and, in the latest completed run, not acknowledged (section 10). The status is set before folding and is not changed by an acknowledgement, so a layer can be `issues` with no open finding of its own.

### Layer note codes

A note is `code` or `code:<count>`, never a sentence or a name. A new note that does not make its layer incomplete must be added to `INFORMATIVE_NOTES` in `verdict.ts`, as it is written, or to `INFORMATIVE_COUNT` when it has a count; any other note counts as a gap in the verdict (section 9), also `full_results_stale` with a count.

| Note | Layer | Meaning | Makes the layer incomplete |
|------|-------|---------|----------------------------|
| `schemas_not_listed:<n>` | warehouse | Schemas whose tables could not be listed; new tables there are unknown | yes |
| `dataset_without_table:<n>` | warehouse | Datasets whose source is neither a `schema.table` name nor a query | yes |
| `types_not_compared:<n>` | warehouse; semantic_model for a query dataset | Fields with no stored type, or a result column with no type; a type change is not checked | yes |
| `computed_fields_not_compared:<n>` | semantic_model | Computed fields whose table or a column could not be read | yes |
| `full_results_stale` | semantic_model | Quick check-up: the model changed since the last full examination, so its results were not kept. They held no known failure | no |
| `full_results_stale:<n>` | semantic_model | The same, and they held `n` open `breaking` or `degraded` findings that nothing has tested since (section 8) | yes |
| `stored_checks_not_run:<n>` | semantic_model | Quick check-up: relationships and metrics in the model, not rejected, whose stored check is `not_checked` or that have no element row. A full examination would test them. Left out in a full examination, and while a quick check-up keeps the results of one (section 8) | no |
| `ontology_building` | business_ontology | The graph is being built; "out of date" is not judged | yes |
| `build_state_unknown` | business_ontology | No hash of the built model is recorded | yes |
| `mappings_not_checked:<n>` | business_ontology | The model's datasets cannot be read, so the mappings were not compared | yes |
| `graph_check_skipped` | business_ontology | The graph, or its business part, was not compared (section 2) | yes |
| `queries_catalog_unread:<n>` | verified_queries | No catalog; active queries not compared. Absent when there is no active query | yes |
| `queries_sql_unread:<n>` | verified_queries | Queries whose SQL could not be parsed | yes |
| `queries_not_compared:<n>` | verified_queries | Queries that could only be compared in part (one that reads a dataset from a query is among them: the catalog has no such table), or that run on no one source of the model. A full examination whose dry runs judged every active query drops it | yes |

## 4. Finding catalogue

A finding is `{ id, fingerprint, code, severity, layer, subject, concepts, affects, evidence, causedBy, treatment, firstSeenAt, acknowledged, isNew, ... }`. Severities, worst first: `breaking`, `degraded`, `inconclusive`, `info`.

`subject` is `{ kind, key, dataset?, field?, source?, cause? }`. `cause` is set only on some findings about a dataset from a query and is part of the fingerprint (section 7). The key is the source string for a table (`<schema>.*` for new tables), `dataset.column` or `dataset.field`, the name of a dataset, relationship or concept, the metric name (`dataset::name` for a dataset metric), the verified query id, `ontology`, or `examination:<layer>:<reason>` for `examination_incomplete`. The graph findings are about the ontology too, with the keys `graph:physical`, `graph:business` and `graph`.

`concepts` are the business concepts the finding belongs to (empty: the whole ontology). `affects` is `{ fields, relationships, metrics, concepts, verifiedQueries, valueIndexFields }`, each a sorted list of `{ kind, key, name }`; findings of the business ontology and verified query layers have empty lists.

With several sources:

- A warehouse finding has `evidence.sourceKey`, and so has a full-examination finding tested on one source. `evidence.sourceKeys` is set on a finding about a relationship between two sources, a metric over several, or a verified query that runs on no one source.
- `connection_unavailable` and `catalog_unsupported_engine` have the kind `ontology` and the key `source:<key>`, or `source:<key>/<database>` when the source is read database by database. Their `concepts` and `affects` are those of the source's datasets.
- A table's key stays the source string. When datasets of two sources write it the same way it is `<key>:<source>` (`unresolved:<source>` for a dataset whose source cannot be told). The key for new tables is `<key>:<schema>.*`. In these prefixes `<key>` is `<key>/<database>` when the source is read database by database.

Evidence lists of names hold at most 50 entries; `count` is the full number.

The treatment is `{ action, params, alternatives }`. `treatments.ts` (`buildTreatment`) computes it in code from the finding, the dependency index and the connection's engine, and it is stored with the finding. The Doctor never applies one. A folded finding has `{ action: "none", params: {}, alternatives: [] }`: treating its cause treats it.

`params` name what the action is about: `dataset`, `field`, `relationship`, `metric`, `concept`, `queryId`, `toColumn`, `datasets`, `tables`. When there are several datasets, fields or concepts, `datasets`, `fields` or `concepts` lists them all beside the first one. `dependents` is how many other elements depend on a removed column, as text; it is absent when there are none.

**Grant statement.** `grant_read_access` has `{ source, statement, hiddenColumns? }`. `statement` is text for a person to run; Knecta never runs it. For the tables a dataset query reads, it has `{ dataset?, tables, statement }`.

| Engine | Statement |
|--------|-----------|
| PostgreSQL | `GRANT USAGE ON SCHEMA` and `GRANT SELECT` on the table, one per line; when only some columns are hidden, `GRANT SELECT` on those columns only |
| Snowflake | `GRANT SELECT ON TABLE`; a view needs `ON VIEW` instead |
| S3, Azure Blob, or a source that is not a table name | A sentence, no SQL |

The engine is that of the source of the finding. The stored statement always has the placeholder `<role>`, never a user or role name. The findings routes replace it only for a caller with `connections:read` who is owner of that source's connection (administrators included), from that source's connection as it is now: its user name on PostgreSQL, `options.role` on Snowflake, where a user is not a role. The placeholder stays when that name is not set. The result is not stored or logged.

**Query input.** `change_query_input` is for a table of a dataset query that kept a check from running. It has `{ reason, dataset?, table?, sourceKey?, column? }`: names and a code only. Knecta changes nothing.

| `reason` | Remedy |
|----------|--------|
| `input_type_not_supported` | Leave the column out of the query, or create a view in that database that casts it. Another examination gives the same result until then. |
| `input_too_large` | Narrow the table with a view in that database, or raise `dataAgent.research.intermediateRowCap` in Administration. Then run a check-up. |
| `permission_denied` | Give the connection's login read access to the table. Then run a check-up. |

### Warehouse

| Code | Severity | Subject | Evidence | Treatment |
|------|----------|---------|----------|-----------|
| `table_removed` | breaking | table | `datasets`, `existenceConfirmed`, `queryDatasets?` | `open_concept_mapping` when a concept is mapped to the dataset (alternative `remove_dataset`), else `remove_dataset` |
| `column_removed` | breaking | column | `fields`, `storedType?`, `renameCandidates?`, `queryDatasets?` | `remap_field` for exactly one rename candidate (alternative `remove_field`); else `remove_field` (one `remap_field` alternative per candidate); `edit_field` when only computed fields read it; `edit_model` when no field does |
| `column_type_changed` | breaking; `degraded` for an unknown pair of types; `info` for a compatible change | column | `fields`, `storedType`, `liveType`, `change` (`breaking`, `unknown`, `compatible`) | `regenerate_datasets` |
| `table_unreadable` | inconclusive | table | `datasets`, `reason` (`permission_denied`, `discovery_failed`, `source_unresolved`, `no_warehouse`, `unity_catalog_required`); for hidden columns also `partial`, `count`, `hiddenColumns`; `queryDatasets?` | `grant_read_access` for `permission_denied`, `edit_model` for `source_unresolved`, else `rerun_checkup` |
| `catalog_unsupported_engine` | inconclusive | ontology, or `source:<key>` | none; for a source `sourceKey`, `count`, `datasets` | `none` |
| `connection_unavailable` | inconclusive | ontology, or `source:<key>` | `reason` (`credentials_unreadable`, `authentication_failed`, `permission_denied`, `timeout`, `unreachable`, `connection_failed`); for a source also `sourceKey`, `count`, `datasets` | `test_connection` |
| `new_table` | info | one per schema | `count`, `tables` | `add_tables` |
| `new_column` | info | dataset | `count`, `columns` | `regenerate_datasets` |

The column of a field is read as the SQL builders read it (`sourceColumnOf` in `semantic-models/elements/source-columns.ts`), and compared without letter case: a plain identifier, any quoted name, or an expression that equals the field's name, which is how the generator stores a column such as `Customer Name`, `order-id` or `2023_total`. Any other expression makes a computed field.

A removed column is reported once per dataset and column, also when only a computed field reads it. With `renameSuggestion.enabled`, `renameCandidates` lists the columns of the same table that no field uses and whose type is compatible with the stored type, closest name first; a field with no stored type gets no candidate. A column listed there, or read by a computed field, is not reported as new.

`queryDatasets` names the datasets from a query that read the table. On `column_removed` it names only those whose zero-row run fails now because a column does not exist, and whose parsed query names that column of that table. A table that only a dataset query reads is in the model, so it is not a `new_table`. A dataset from a query has no table of its own and does not count toward `dataset_without_table`.

### Semantic model

| Code | Severity | Subject | Evidence | Treatment |
|------|----------|---------|----------|-----------|
| `model_schema_invalid` | degraded | ontology | `count`, `truncated`, `pointers` | `open_model_validation` |
| `model_rule_broken` | breaking; `inconclusive` when the validator cannot walk the document | the element, or ontology | `count`, `issues` (validator messages); or `reason: check_failed` | `edit_model` |
| `metric_unresolved` | breaking when a name is missing; `inconclusive` when the expression cannot be read | metric | `count`, `missing`; or `reason` | `edit_metric` |
| `computed_field_unresolved` | as above | field | `count`, `missing`; or `reason` | `edit_field` |
| `relationship_check_failed` | degraded | relationship | `reason?`, `sourceKeys?` | `review_relationship` |
| `metric_check_failed` | degraded | metric | `reason?` | `edit_metric` |
| `relationship_check_inconclusive` | inconclusive | relationship | `reason?` (also `sample_too_small`, `unsupported_type`, `duckdb_failed`, `unknown_source`), `sourceKeys?` | `review_relationship` |
| `metric_check_inconclusive` | inconclusive | metric | `reason?` | `edit_metric` |

The last four come from the stored check of an element that is in the model and not rejected: `failed` gives the first two, `inconclusive` (it ended without a result) the other two. An `inconclusive` check is not reported for an element that already has a finding of this layer. It never counts as a known failure, so a full examination still tests the element; once it did, whatever the result, the `_check_inconclusive` finding is left out (section 8). `relationship_check_failed` is left out when a full examination decided on the relationship: its proof replaces the stored result (section 8). The structural validator runs on a copy of the document.

### Business ontology

| Code | Severity | Subject | Evidence | Treatment |
|------|----------|---------|----------|-----------|
| `ontology_not_ready` | breaking | ontology | none | `rebuild_ontology` |
| `ontology_out_of_date` | degraded | ontology | none | `rebuild_ontology` |
| `concept_mapping_broken` | breaking | concept | `missingDatasets`, `missingFields` | `open_concept_mapping` |
| `projection_stale` | degraded | ontology | none | `rebuild_ontology` |
| `value_index_field_failed` | info | field | `reason` (`stats_failed`, `values_failed`, `source_unavailable`, `source_unresolved`) | `refresh_value_index` |
| `graph_out_of_sync` | degraded; `inconclusive` when the stored model cannot be read as a graph | ontology, one per part | `part` (`physical`, `business`), `expected`, `actual` (totals of the part), `labels` (those that differ) and `<label>_expected`, `<label>_actual` for each; or `part` and `reason: model_unreadable` | `rebuild_ontology` |
| `graph_unreachable` | inconclusive | ontology | `reason` (`timeout`, `unavailable`, `access_denied`, `query_failed`, `check_failed`) | `rerun_checkup` |

`ontology_not_ready` is a graph in status `failed`. `ontology_out_of_date` means the model changed since the graph was built from it (the same rule the home page uses); it is not judged while the graph is being built.

### Verified queries

| Code | Severity | Subject | Evidence | Treatment |
|------|----------|---------|----------|-----------|
| `verified_query_will_fail` | breaking | verified query | `missingTables`, `missingColumns` | `edit_verified_query` |
| `verified_query_disabled` | info | verified query | none | `revalidate_verified_query` |

With several sources a query is compared with the catalog of the source its tables are in. One that runs on no one source is not compared (`queries_not_compared`).

`verified_query_will_fail` is raised for an active query only when a missing name is certain. A table or column that may be hidden from the login, a table of another database, one that is outside the model, an ambiguous name and SQL that cannot be parsed give no finding: the query is counted in a layer note. `verified_query_disabled` is a disabled query with a stored validation error; the error text is not copied.

### Full examination

| Code | Layer | Severity | Subject | Evidence | Treatment |
|------|-------|----------|---------|----------|-----------|
| `relationship_proof_failed` | semantic_model | breaking for `join_empty`; else degraded | relationship | `reason` (`join_empty`, `target_not_unique`, `low_containment`, `no_better_than_chance`), proof counts | `review_relationship` |
| `relationship_orphan_rows` | semantic_model | degraded | relationship | `orphanRows`, `fromRows`, `orphanPercent`, other proof counts | `review_relationship` |
| `relationship_proof_inconclusive` | semantic_model | inconclusive | relationship | `reason` (`timeout`, `permission_denied`, `unsupported_engine`, `query_failed`, `connection_failed`, `no_rows`, `column_missing`, `no_decoy_columns`, `dense_integer_keys`, `sample_too_small`, `unsupported_type`, `duckdb_failed`, `source_unresolved`, `query_dataset_not_supported_yet`, `query_not_read_only`), proof counts, `sourceKey?`, `sourceKeys?` | `change_query_input` for `input_type_not_supported` and `input_too_large`; `grant_read_access` (with `tables`) for `permission_denied` when the evidence names the table; `rerun_checkup` otherwise |
| `metric_dry_run_failed` | semantic_model | breaking; degraded when it runs but gives no value, or only the portable form runs | metric | `reason` (`column_missing`, `no_join_path`, `dry_run_failed`, `returns_null`), `engineCode?`, `missing?`, `datasets?`, `portableFormRuns?` | `edit_metric` |
| `metric_dry_run_inconclusive` | semantic_model | inconclusive | metric | `reason` (such as `no_expression`, `parse_error`, `dry_run_not_built`, `timeout`, `permission_denied`, `connection_failed`, `unsupported_engine`, `query_dataset_not_supported_yet`, `query_not_read_only`, `cross_source_metric`, `source_unresolved`, `query_failed`), `dimension?` (only the [test by group](#metrics-empty-for-a-group) did not finish), `engineCode?`, `sourceKey?`, `sourceKeys?` | `change_query_input` for `input_type_not_supported` and `input_too_large`; `grant_read_access` (with `tables`) for `permission_denied` when the evidence names the table; `rerun_checkup` otherwise |
| `metric_null_for_groups` | semantic_model | info | metric | `dimension` (`dataset.field`), `groups`, `emptyGroups`, `sourceKey?` | `edit_metric` |
| `verified_query_dry_run_failed` | verified_queries | breaking | verified query | `reason` (such as `query_failed`, `read_only_violation`, `table_not_a_dataset` and `statement_not_read` (#736: the query reads something that is no dataset of the model, or its tables could not be told); over a query dataset also `query_dataset_fails`, `dataset_reference_not_supported`, `dataset_name_redefined`), `engineCode?`, `datasets?` (the query datasets the reason is about) | `edit_verified_query`; `edit_query` of the dataset for `query_dataset_fails`, with `edit_verified_query` as the alternative |
| `verified_query_dry_run_inconclusive` | verified_queries | inconclusive | verified query | `reason` (such as `dry_run_skipped`, `connection_failed`, `verified_query_cross_source`, `verified_query_source_invalid`, `source_ambiguous`, `query_dataset_not_supported_yet`, `query_not_read_only`, `unsupported_engine`), `engineCode?`, `datasets?`, `sourceKey?`, `sourceKeys?` | `change_query_input` for `input_type_not_supported` and `input_too_large`; `grant_read_access` (with `tables`) for `permission_denied` when the evidence names the table; `rerun_checkup` otherwise |
| `examination_incomplete` | of the elements | inconclusive | one per layer and reason | `notChecked`, `reason` (`time_limit`, `over_limit`, `connection_lost`) | `rerun_checkup` |

### Metrics empty for a group

`SUM(CASE WHEN c THEN x END) / NULLIF(d, 0)` has no value, not 0, for a group that has rows but none that meets `c`. A full examination reports this as `metric_null_for_groups` (`checks/full/metric-null-groups.ts`). The finding is `info`, so it does not lower the verdict: only a person can say whether 0 is the right answer there.

**Which formulas.** The stored formula passed its dry run and has, in the numerator of a division, a `SUM` of a `CASE` with no `ELSE` (or `ELSE NULL`), or a `SUM` with `FILTER (WHERE ...)`. A sum inside `COALESCE` or another function that replaces nulls does not count.

**Which dimensions.** At most 3 fields, each with 2 to 100 distinct values as counted by the value index, or a yes/no field. Fields of the formula's datasets come first, then fields of a dataset one declared many-to-one relationship away, on the same source and database; within each, more values first. Never a field the formula reads, a key, a relationship column, a computed field or a field kept out of the value index by a deny pattern. When the formula names a column without its dataset, only its own datasets are used.

**What is run.** One statement per dimension, so at most 3 more per metric, through the read-only validator and within the limits of the full examination. It stops at the first dimension that shows an empty group. A divisor is wrapped in `NULLIF(..., 0)` in the test, and rows without a value of the dimension are left out. A statement returns one row of counts: the groups, the groups that are empty for this reason, and the groups in which the condition holds for some rows and not for others. No value of the dimension or of the metric leaves the database.

**When a group counts.** No row of the group meets the condition of a sum, and the formula gives a value once that sum is taken as 0. A dimension says nothing unless it also has a group in which some rows meet the condition and some do not (with several conditional sums, all of them in one group): otherwise it only repeats the condition.

**Not finished.** A lost connection, or a failure with no dimension judged, gives `metric_dry_run_inconclusive` with `dimension`. After a timeout the other dimensions are not tried. A metric with nothing to test by has no finding: it passed its dry run, and that is all that was checked.

**Not caught.** No finding does not mean the metric has a value in every group.

- Only a conditional `SUM` in a numerator. A plain `SUM`, `AVG`, `MIN`, `MAX`, a conditional sum outside a division and a condition written with `IF`, `IIF` or `IFF` are not tested.
- A group whose denominator is 0 or empty, or whose matching rows hold no value, does not count.
- Only the dimensions above are tried. A field without a value count (a number, a date, a text field the value index did not count, any computed field) and a dataset two or more relationships away are not; without a value index only yes/no fields are left.
- A dimension that only repeats the condition is not judged, also when its empty groups are real.
- Combinations of dimensions and filters of a question are not tested.
- A stored formula that the warehouse refuses, or that has no value over all rows, is reported as `metric_dry_run_failed` and is not tested by group.
- A dimension that could not be tested is not reported when another one was judged, unless the connection was lost.

### Query datasets

A [dataset from a query](SEMANTIC-MODELS.md#dataset-source-639) has no catalog entry, so the check-up reads its query (`query-dataset-reader.ts`, `checks/query-dataset-checks.ts`). For each one, in this order:

1. **Rules.** The stored query must still pass the read-only rules (`prepareDatasetRelation`). A refused query sends nothing to the warehouse.
2. **Tables.** Each table it reads is looked up in the catalog.
3. **Zero-row run.** One statement with a limit of zero rows, in a read-only session. It gives the result columns or the reason of the failure. It also runs when a table is gone. The columns are compared with the fields and the primary key. On Snowflake this run can resume a suspended warehouse.

At most `quick.maxQueryDatasets` query datasets are read, `full.concurrency` at a time, in both tiers. The rest is one `examination_incomplete` of the warehouse layer (`over_limit`). A source that the catalog read found down is not tried again. A session that does not open judged nothing: the finding is `query_dry_run_inconclusive` with `connection_unavailable`, whatever the error.

**Time.** A statement gets at most 30 seconds (`QUERY_DRY_RUN_TIMEOUT_MS`, a constant) and never more than the check-up has left. The zero-row runs end a little before `quick.timeoutSeconds` (in a full examination before the smaller of the two tier limits), by 10 to 60 seconds (a tenth of it), so that the results can be stored. A dataset whose turn comes with under a second left is not run: `query_dry_run_inconclusive` with `time_limit`. A statement still running at the end is `timeout`. The run completes and the verdict is `needs_attention` at best. A query that hangs never fails a run.

**Several connections (#676).** A query over several connections is run in DuckDB. The zero-row run reads zero rows of each input, on each table's own connection. A connection that cannot be opened leaves the finding `inconclusive` with `connection_unavailable`. Findings name the connection (`sourceKeys`, `tableSources`, `sourceKey`), and the cause of `query_table_removed` holds `<source>:<table>`. The full examination reads the inputs up to `dataAgent.research.intermediateRowCap` rows. An input over that is `inconclusive` with `input_too_large`, never healthy.

Such a dataset belongs to no connection's part of the catalog read (`catalog-parts.ts`), and it is not an unresolved source. The query dataset reader checks its tables on each connection.

The full examination then reads rows of each query dataset whose zero-row run passed (`checks/full/query-dataset-proofs.ts`), also of one with no primary key:

1. **Row sample.** At most 1000 rows are read through the query (`QUERY_ROW_SAMPLE`). They are never kept. When the warehouse refuses it, the finding is `query_dry_run_failed` with the reason `fails_on_rows`, with `sampleRows` and the engine's code. It is raised in the `semantic_model` layer, and what stands on the dataset is not tested again. A sample that cannot run for another reason (time, permission, connection) is `query_key_inconclusive`.
2. **Key proof.** No key value twice and no empty key.

Reading rows also finds a function that writes. The read-only session stops it, nothing is written, and the finding is `query_not_read_only` with the reason `write_refused`.

| Code | Layer | Severity | Tier | Subject | Meaning | Evidence | Treatment |
|------|-------|----------|------|---------|---------|----------|-----------|
| `query_table_removed` | warehouse | breaking | quick | dataset and cause | A table the query reads is not in the catalog. One finding per dataset lists all missing tables | `tables`, `count`, `existenceConfirmed` | `edit_query` |
| `query_dry_run_failed` | warehouse; semantic_model for `fails_on_rows` | breaking | quick (`fails_on_rows`: full) | dataset and cause | The warehouse refuses the zero-row run, or the query fails when rows are read | `reason` (`query_fails`, `query_column_missing`, `query_table_missing`, `fails_on_rows`), `engineCode?`, `tables` (not for `fails_on_rows`), `sampleRows?` (`fails_on_rows`). For a query over several connections, `tables`, `tableSources` and `sourceKey` name the table the outcome is about, and `columns` the column when it is about one (`input_type_not_supported`); the quick check-up records it too | `edit_query` |
| `query_dry_run_inconclusive` | warehouse | inconclusive | quick | dataset | The query could not be run | `reason` (`input_too_large`, `query_dataset_not_supported_yet`, `source_unresolved`, `unsupported_engine`, `not_supported`, `connection_unavailable`, also for a session that could not open, `timeout`, `time_limit`, `permission_denied`, `input_type_not_supported`), `engineCode?`, `tables?`. For a query over several connections, `tables`, `tableSources` and `sourceKey` name the table the outcome is about, and `columns` the column when it is about one (`input_type_not_supported`); the quick check-up records it too | `test_connection` for a connection reason; `edit_query` for `source_unresolved`; `change_query_input` for `input_type_not_supported` and `input_too_large`; `grant_read_access` (with `tables`) for `permission_denied` when the evidence names a table, `change_query_input` when it names none; `rerun_checkup` otherwise |
| `query_not_read_only` | semantic_model | breaking | quick (`write_refused`: full) | dataset and cause | The stored query fails the read-only rules, or writes when it runs | `reason` (a rule code such as `writes_data`, `query_table_not_in_model`, `query_not_read_only`, `write_refused`), `rules?` | `edit_query` |
| `query_unreadable` | semantic_model | inconclusive | quick | dataset | The query cannot be parsed, so its tables are unknown | `reason` (`not_parsed`) | `edit_query` |
| `query_column_missing` | semantic_model | breaking | quick | column | The result lacks a column that a field or the primary key uses | `fields`, `storedType?`, `renameCandidates?` | `remap_field` for exactly one rename candidate (alternative `edit_query`); else `edit_query` |
| `query_column_type_changed` | semantic_model | degraded; `breaking` or `info` by the type change | quick | column | A result type no longer matches the stored type | `fields`, `storedType`, `liveType`, `change` (`breaking`, `unknown`, `compatible`) | `edit_model` (alternative `edit_query`) |
| `query_new_column` | semantic_model | info | quick | dataset | The result has columns that no field uses | `count`, `columns` | `edit_model` |
| `query_key_not_unique` | semantic_model | degraded | full | dataset and cause | The primary key repeats or holds an empty value | `columns`, `reason` (`key_not_unique`, `key_has_nulls`), `hasNulls?` | `choose_key` (alternative `edit_query`) |
| `query_key_inconclusive` | semantic_model | inconclusive | full | dataset | The key could not be proved | `reason` (`no_primary_key`, `source_unresolved`, `query_fails`, `connection_failed`, `connection_unavailable`, `timeout`, `permission_denied`, `not_supported`, `input_too_large`, `input_type_not_supported`); `tables`, `tableSources`, `columns` (the table and column the reason is about, reasons `input_too_large` and `input_type_not_supported`) | `change_query_input` for `input_type_not_supported` and `input_too_large`; `grant_read_access` (with `tables`) for `permission_denied` when the evidence names the table, `change_query_input` when it names none; `rerun_checkup` otherwise |

Every evidence may also hold `sourceKey` in a model with several connections, and a finding of the full examination the source it was tested on. A finding about a query over several connections holds `sourceKeys`, and `tableSources` in the order of `tables`; `sourceKey` when all its tables are on one. Relationship, metric and verified query findings can also be `inconclusive` with `input_too_large` or `input_type_not_supported`. Both reasons, and `permission_denied`, are always `inconclusive`, never healthy and never breaking. A finding about one input of a query over several connections holds its `sourceKey`, and `columns` with the column when one is named (a type that is not supported, a column that is missing or that the login may not read). `edit_query` and `choose_key` name the dataset, never the query.

`dependency-index.ts` links each table to the query datasets that read it, and from there to their fields, relationships, metrics, concepts and verified queries. So `openBreakingSubjects` (section 13) names the query dataset and what stands on it. `field-dependents.ts` in `ontologies/` has no such link.

For a dataset over several connections, a table is tied with its connection, and the impact is on the dataset as a whole, not on single fields. A column is tied to the dataset only where the parser can tie it to one table.

**What rows show.** A zero-row run reads no row. A failure that only rows raise, such as a division by zero or a stored text that does not cast to a number, passes it. The full examination finds it when it is in the sample. What is still not caught:

- an error raised only by rows beyond the sample;
- any such error in a quick check-up, which reads no row;
- a verified query that reads a query dataset, in a quick check-up: the catalog has no table of that name, so it is not compared (`queries_not_compared`) until a full examination dry-runs it;
- a lost permission is `inconclusive`, so the Data Agent's source changes guard does not refuse because of it, exactly as for a table dataset;
- a finding that only the full examination makes is not kept after the model changes (section 8).

**When another examination cannot help.** For the reasons below, the same model, data and settings give the same result every time. The stored treatment stays `rerun_checkup` (except for `input_type_not_supported`, below), but its text says what to do instead, the web offers no button, and the sentence does not say that the check did not finish. The finding is still `inconclusive`. The list is `SAME_RESULT` in `finding-text.ts`; the web has a copy in `doctorFeatures.ts` and the CLI has the codes, and tests compare them.

| Code | Reasons |
|------|---------|
| `relationship_proof_inconclusive` | `no_decoy_columns`, `dense_integer_keys`, `unsupported_engine`, `no_rows`, `column_missing`, `sample_too_small`, `unsupported_type`, `source_unresolved` |
| `metric_dry_run_inconclusive` | `no_expression`, `parse_error`, `cross_source_metric`, `source_unresolved`, `dry_run_not_built`, `unsupported_engine`, `input_type_not_supported` |
| `verified_query_dry_run_inconclusive` | `verified_query_cross_source`, `verified_query_source_invalid`, `source_ambiguous`, `dry_run_skipped`, `unsupported_engine`, `query_dataset_not_supported_yet`, `input_type_not_supported` |
| `query_dry_run_inconclusive` | `query_dataset_not_supported_yet`, `unsupported_engine`, `not_supported`, `input_type_not_supported` |
| `query_key_inconclusive` | `no_primary_key`, `input_type_not_supported` |
| `examination_incomplete` | `over_limit` |

A finding with `input_type_not_supported` stores `change_query_input`, not `rerun_checkup`. This holds for `relationship_proof_inconclusive` too.

Proof counts are `fromRows`, `fromDistinct`, `matchedDistinct`, `orphanRows`, `orphanPercent`, `toKeyRows`, `toKeyDistinct`, `otherColumnMatchPercent` and `comparedAsText`, as far as the proof got. A proof between two sources has, instead of the row counts and `comparedAsText`, `sampledKeys` (distinct keys read), `matchedKeys` (those found on the other side), `matchRate`, `zeroPaddingMatchRate` (on a failed proof, the rate without leading zeros) and `denseLeftOut` (comparison columns left out because they are runs of whole numbers); both rates are shares of 1. `sourceKeys` names the two sources, and `sourceKey`, when set on an inconclusive proof, the one whose query failed.

For a relationship between connections `join_empty`, `low_containment`, `no_decoy_columns` and `dense_integer_keys` have sentences of their own in `finding-text.ts` (`REASONS_BETWEEN`, `SAME_RESULT_BETWEEN`) and in the web's copy.

![The diagnosis with findings about datasets from a query](../ux/screenshots/web-ontology-doctor-query-datasets-desktop-dark.png)

*Findings about datasets from a query, with sample data.*

## 5. Settings

Block `ontologyDoctor` of system settings ([SETTINGS.md](SETTINGS.md)). A run reads it once, at its start. The keys in use:

| Key | Default | Effect |
|-----|---------|--------|
| `enabled` | `true` | Off: starting a run answers 403 `DOCTOR_DISABLED`; stored reports stay readable |
| `quick.timeoutSeconds` | `120` (30-900) | Time limit of a quick check-up |
| `quick.maxQueryDatasets` | `50` (1-500) | Most datasets from a query that a check-up runs and proves |
| `full.timeoutSeconds` | `900` (60-7200) | Time limit of a full examination |
| `full.maxRelationships`, `full.maxMetrics`, `full.maxVerifiedQueries` | `200` each (1-2000) | Most elements of a kind that one full examination tests |
| `full.concurrency` | `2` (1-8) | Elements tested at once, also query datasets in a quick check-up |
| `full.orphanWarnPercent` | `1` (0.1-50) | Share of orphan rows at or above which `relationship_orphan_rows` is raised |
| `retention.runsPerOntology` | `200` (10-5000) | Runs kept per ontology (section 11) |
| `renameSuggestion.enabled` | `true` | `renameCandidates` on `column_removed` |
| `schedule.enabled` | `true` | Off: no scheduled check-up starts; check-ups after a change still do |
| `schedule.quickTime`, `schedule.quickTimeZone` | `06:00`, `UTC` | Clock time of the daily quick check-up and its zone |
| `schedule.fullWeekday`, `schedule.fullTime`, `schedule.fullTimeZone` | `0` (Sunday), `02:00`, `UTC` | Weekday, clock time and zone of the weekly full examination |

The former keys `schedule.quickTimeUtc` and `fullTimeUtc` are no longer written, returned or accepted; a stored block with only them is still read as that time in UTC. A rollback to a build from before time zones (#1181) would use the default times. Writes, zones and the server-written change keys: [SETTINGS.md](SETTINGS.md#ontology-doctor-ontologydoctor-epic-565).

The scheduler reads the block again before every start.

## 6. Dependency index

`dependency-index.ts` is pure. It answers what depends on a source column, a field or a dataset:

- dataset: its columns, fields and dataset metrics, the concepts mapped to it, the verified queries that read its table
- column: the fields that read it (plain and computed), the relationships and metrics that name it, the verified queries whose SQL names it
- field: the relationships, metrics, computed fields and concept mappings that name it, and its value-index field

The impact is everything reachable. Names compare without letter case, an exact match first. A mapping that names no field of a dataset stands on all of its fields. An expression or statement that cannot be read, and a column that cannot be tied to one table, are recorded as `unresolved` with a code (for example `parse_error`, `ambiguous_table`, `unattributed_column`), never as "no dependency".

## 7. Folding, fingerprints, first seen

**Folding.** A finding that a `breaking` finding explains gets `causedBy` = that root's fingerprint. It is explained when the root's `affects` names its subject, or when it is on a dataset of a removed table. A `breaking` warehouse finding is never folded, with two exceptions for datasets from a query: `query_dry_run_failed` is folded under `table_removed`, `query_table_removed` or `column_removed`, and `query_table_removed` under `table_removed` only. Findings on a dataset whose query lost a table (`queryDatasets`, or `query_table_removed`) fold under it in the same way, so the chain reads `table_removed`, `query_table_removed`, `query_dry_run_failed`, dependents. Under a removed column, `query_dry_run_failed` is folded only when its reason is `query_column_missing` and the parsed stored query ties that column to that table; otherwise it stays open on its own. An engine that gives no "undefined column" code never folds under a column (PostgreSQL gives one). When several roots explain a finding, `table_removed` is preferred, then `query_table_removed`, `column_removed`, `column_type_changed`, then other codes, then the subject key. `causedBy` always names a finding that is not folded itself. Folded findings are not listed and not counted; they are returned under their root.

**Fingerprint.** `sha256(code + '|' + subject.kind + ':' + subject.key)` in hex, with `+ '|' + subject.cause` where the subject has one (`fingerprint.ts`). Severity and evidence do not change it.

`cause` is set on these codes only:

| Code | Cause |
|------|-------|
| `query_table_removed` | A digest of the set of missing table names, whatever their order or letter case |
| `query_dry_run_failed` | The reason and the engine's code |
| `query_not_read_only` | The reason and the rule codes (`write_refused` when the write is refused as it runs) |
| `query_key_not_unique` | The reason and a digest of the key fields |

So a second breakage under an acknowledged one is a new finding: it is `isNew`, it can send the email, and the acknowledgement does not cover it. One `query_table_removed` finding lists all missing tables of a dataset and gets a new identity when the set changes. When two tables are acknowledged and one comes back, the finding for the remaining one shows as new. Fingerprints of all other codes are unchanged.

**First seen.** When the previous completed run of the ontology has the same fingerprint, its `firstSeenAt` is kept; otherwise it is the time this run is saved.

**New.** `isNew` is worked out when findings are read: the previous completed run of the ontology, of either tier, does not have the fingerprint. It is `false` when there is no previous completed run to compare with (the first check-up, or the oldest one kept), and for a finding carried from a full run (`carriedFromCheckedAt` is set).

## 8. Results kept from the full examination

A quick check-up copies the full-tier findings of the ontology's latest completed full examination, and two findings of quick codes that only reading rows gives: `query_not_read_only` with the reason `write_refused` and `query_dry_run_failed` with the reason `fails_on_rows`. It does so when the hash of the semantic model is the same and the subject still exists. A finding on a verified query is copied only while the query is active and was not saved since. The copy keeps its fingerprint and `firstSeenAt`, and has `carriedFromRunId` and `carriedFromCheckedAt` (kept when that run is deleted). It counts in the layers and the verdict, and is folded again: its cause may be new or gone.

When the hash differs nothing is copied and the semantic model layer has the note `full_results_stale`. A full examination copies nothing.

**A known failure is not lost.** When the results left behind held open `breaking` or `degraded` full-tier findings, the note has their number, `full_results_stale:<n>`. That is a gap: the layer is `inconclusive` unless it has issues, and the verdict is `needs_attention` at best until a full examination has tested the edited model. So an edit alone never makes such an ontology `healthy`.

- Findings on verified queries count here too, although the note is on the semantic model layer.
- Open means not folded and not acknowledged. The acknowledgements are those in force when the check-up runs. The finding is not in the new run, so one that ends later counts from the next check-up on.
- A failure of an element that is no longer in the model counts, because the element may only have another name. A finding on a verified query that is not active, or was saved since, does not count, as above.

**Stored checks.** A relationship can also have a failed check stored on its element. When a full examination decided on that relationship, only its result counts: `relationship_check_failed` is dropped, in that run and in the quick check-ups that keep its results. A stored check that changed after the examination started counts again, unless the examination found the relationship failing too. When the proof was inconclusive or did not run, the stored check stays. `metric_check_failed` always stays.

A stored check without a result (`relationship_check_inconclusive`, `metric_check_inconclusive`) gives way to any result of a proof or a dry run, also an inconclusive one, so that there is one finding per element. It stays for an element that the examination did not reach (a limit, the time, a lost connection). A check stored after the examination started counts again only where the examination found nothing on the element.

## 9. Verdict and counts

`judgeRun` in `verdict.ts` works out the result, when a run is stored and again when the latest one is read with acknowledgements. `counts` and `affectedConcepts` (distinct concepts) cover the open findings: not folded and not acknowledged.

1. Any open `breaking`: `needs_treatment`.
2. Otherwise `needs_attention` when any of these holds:
   - an open finding is `degraded`;
   - any finding of the run is `inconclusive`, whether open, folded or acknowledged;
   - a layer has a gap: status `inconclusive` or `skipped`, or, whatever its status, a note that makes it incomplete (section 3).
3. Otherwise: `healthy`.

So an acknowledged `breaking` or `degraded` finding no longer counts, and acknowledging never turns "could not be checked" into `healthy`.

## 10. Acknowledgements

A user with `ontologies:write` can acknowledge a finding for 1 to 30 days. The acknowledgement belongs to the ontology and the fingerprint, and is in force while `snoozed_until` is in the future.

- **It applies when results are read, to the latest completed run only.** Its findings carry `acknowledged: { until, byUserId }`, and its verdict, `counts`, `affectedConcepts` and `openFindings` are worked out again, in every route that returns the run. `counts`, `affectedConcepts` and `openFindings` leave acknowledged findings out; the verdict follows section 9. Once it ends, the finding counts again.
- **Stored runs are never rewritten.** An older run is read as it was recorded, and `acknowledged` is `null` on its findings. The audit row and the log line of a completed run hold the stored verdict and counts, acknowledged findings included.
- Only a finding of the latest completed run can be acknowledged; otherwise the answer is 404. Acknowledging again replaces the end time and the user.
- It carries over to later runs that raise the same fingerprint.
- Findings folded under an acknowledged root stay folded. A folded finding can be acknowledged too; this changes nothing until it stands on its own.
- Removing one answers 204, also when there is none.
- `byUserId` is `null` once that user was deleted.

The time comes from the `DOCTOR_CLOCK` provider (`doctor-clock.ts`), which the schedule and the triggers use too, so a test can move it.

## 11. Run lifecycle

`queued` -> `running` -> `completed`, `failed` or `cancelled`. Every status change is conditional on the run still being live, and the findings are written in the transaction that completes the run, so a run that ends otherwise has no findings.

- **One run at a time.** A partial unique index allows one `queued` or `running` run per ontology across all API processes; a second start is 409 `DOCTOR_RUNNING`. A start is also refused while the ontology is `creating` (409 `ONTOLOGY_BUILDING`) or `deleting` (409 `ONTOLOGY_DELETING`). The deletion of an ontology cancels its live run and waits for it.
- **Cancel.** The request is recorded on the run (`cancel_requested_at`) and aborts it at once when this process holds it. Any other process that holds it reads the request with its next progress write, or with its next sign of life at most 20 seconds later. The run ends `cancelled`.
- **Time limit.** Past the `timeoutSeconds` of its tier the run ends `failed` with `timeout`. The warehouse checks of a full examination stop before that (section 2), and so do the zero-row runs of query datasets ([Query datasets](#query-datasets)).
- **Error codes** of a failed run: `timeout`, `interrupted`, `model_unreadable` (the stored model has no dataset list), `internal_error`.
- **Claim and sign of life.** The process that runs a check-up holds its row by a token (`claim_token`) and renews `heartbeat_at` every 20 seconds, as well as with each progress write. Every status write is conditional on the token, so a run that was ended elsewhere writes nothing more.
- **Shutdown.** On SIGTERM or SIGINT the API ends its live runs at once as `failed` with `interrupted`: nobody resumes a check-up, and a live row would block the next one.
- **Abandoned runs.** Every API process looks, at start-up and every 30 seconds, for `queued` or `running` runs with no sign of life for 2 minutes and ends them as `failed` with `interrupted`; a run with a recent one is left alone. A new start does the same first for the ontology. A run without any sign of life (started by an earlier version) is ended when it is more than 5 minutes past its time limit.
- **Retention.** After a completed run, the newest `runsPerOntology` completed runs are kept, and separately as many `failed` and `cancelled` runs, so failures never push a report out. The latest completed full examination is always kept.

### 11.1 Scheduled check-ups

`doctor-schedule.task.ts` looks every 15 minutes (`*/15 * * * *`) for check-ups that are due; the rules are in `doctor-schedule.ts` (pure). Scheduled and triggered check-ups have no person and pass no access check: they also examine private ontologies.

- **Switches.** One row per ontology in `ontology_doctor_schedules`; a missing row means quick on, full off, on change on, email off. The times are system settings, the same for every ontology.
- **Slot.** A tier's slot is the latest time of its schedule that has passed: the daily time for `quick`, the weekly day and time for `full`, each a clock time in its own zone, one slot per calendar day or matching weekday of that zone ([TIME-ZONES.md](TIME-ZONES.md#schedules)). A clock time that a clock change skips runs later by the length of the gap; one that occurs twice runs once, at the first. A check-up missed while the API was down is therefore caught up at the next tick. Turning a switch on after the slot has passed also starts one at the next tick.
- **Due.** The ontology is `ready`, the switch is on, and no run of that tier created since the slot is live or completed, whoever started it.
- **After a failure** the slot gets one more scheduled run, at a later tick. When that one fails too, the ontology waits for its next slot. A scheduled run that a person cancels is not started again in its slot. Failed manual and triggered runs do not count.
- **Not scheduled:** the ontologies of a benchmark suite, built-in or generated, and an ontology without a semantic model.
- **Limits.** At most 2 scheduled runs at a time per API process, quick ones first. A tick ends when its runs have ended, and a tick that comes meanwhile does nothing.
- **One run per slot.** A start takes a database lock on the ontology, looks again whether the run is still due, and only then starts it, so two ticks or two API processes start one run.
- An error is logged and does not stop the next tick.

### 11.2 Check-ups after a change

`DoctorTriggerService.requestCheckup(ontologyId, trigger, userId?)` starts a quick check-up after:

- a successful **rebuild** (`trigger: rebuild`), announced by `OntologiesService` at the end of a rebuild, or of a retry that loaded the graph again, as `ontology.rebuilt` (`ontologies/ontology-events.ts`);
- a write that raises a **semantic model's version** (`trigger: model_change`), announced as `semantic_model.changed` (`semantic-models/semantic-model-events.ts`) once the write has committed: an edit, a created or replaced element, an import, a remapped field (not its dry run), a regeneration that was merged, a review decision, a bulk action, applying or dismissing a regenerated version, "check again" of a relationship or metric, domains, the generation context. Every ontology built on the model is checked, one after the other. The context a regeneration run saves is not announced: the merge at its end is.

The events are in-process. The code that makes the change waits for nothing, and a failure is logged with ids only. A new write path that raises `modelVersion` must call `announceModelChange` after its transaction, in the same file. One file is an exception: `regeneration/persist-regeneration.ts` raises the version and calls the `onMerged` callback that `agent/agent.service.ts` passes it, which announces the change.

A request is dropped, not queued, when the Doctor or the ontology's `onChangeEnabled` is off, the ontology belongs to a benchmark suite, has no semantic model or is being built, a run is live, or a recent run holds it back (in any process). The run records the person who made the change as `startedBy`.

| Request | Held back by a run created less than 5 minutes ago with trigger |
|---------|------------------------------------------------------------------|
| `model_change` | `model_change` or `rebuild` |
| `rebuild` | `rebuild` |

A rebuild normally follows an edit, and the check-up after the edit has reported the ontology as out of date, so that check-up does not hold the rebuild back. When a run is still live as the rebuild ends, it may have read the ontology before the rebuild: if this API process holds the run, the request waits for its end and is then tried once more. Several rebuilds that wait for the same run are one request.

A maintenance command (`src/cli/`) loads the application without a server; it starts no check-up and does not sweep for abandoned runs (section 11).

### 11.3 Email on a new breaking finding

After a scheduled or triggered run has completed, `DoctorAlertService.announce` (`doctor-alert.service.ts`) sends one notification to each active user with the Admin role through `NotificationsService.notify()`, when all of these hold:

- the ontology's `emailEnabled` is on;
- the email channel of the deployment is enabled (`emailAvailable`);
- the run has a new breaking finding: not folded, not carried, not acknowledged now, and with a fingerprint that the previous completed run does not have.

**No previous completed run** means that every breaking finding is new, so the first check-up of an ontology can send. (`isNew`, section 7, is `false` in that case: it marks a change in a list, while the email tells people who have not been told yet.)

| Field | Content |
|-------|---------|
| `title` | `Ontology Doctor: <ontology> needs treatment` |
| `body` | `New breaking findings: <count> (<codes>)`, each code once; then, on its own line, when the run finished (`Checked ...`, below) |
| `clickUrl` | `<APP_URL>/ontologies/<id>?section=doctor` |
| `module`, `severity` | `ontologies`, `error` |

**The `Checked` line** gives the time the run finished, in the zone saved in that administrator's settings, with UTC beside it: `Checked Dec 26, 2026, 06:00 America/Mexico_City (12:00 UTC).` When the UTC day differs, the brackets hold the UTC date too. With no saved zone, an invalid one or `UTC`: `Checked Dec 26, 2026, 12:00 UTC.` A run with no stored finish time has no such line.

- **Never twice for one run.** Only the process that completed the run sends, once, after the result is stored. An API that stops in between sends nothing for that run.
- **Never blocks or fails a run.** The run waits at most 10 seconds for the channels, then ends while they go on. An error is logged with ids.
- A manual run sends nothing. A break that a manual run found first is in the previous run of the next scheduled one, so it sends nothing either. The same holds when an acknowledgement ends: the finding counts again, but it is not new.
- `NotificationsService` gives the message to every enabled channel, so the console channel also logs it outside production.

The email channel of this version (`notifications/channels/email.channel.ts`) is not implemented and always disabled. So `emailAvailable` is `false` and no email is sent until a deployment has a working channel; the Doctor adds no mail setting or library.

### 11.4 On the home page

`GET /api/home/summary` shows the attention item `ontology_needs_treatment` to a caller with `ontologies:read` for each `ready` ontology whose latest completed run has the verdict `needs_treatment` now, acknowledged findings left out. `DoctorReadService.needingTreatment(ontologyIds)` answers it with at most four queries for all ontologies. The item replaces `ontology_out_of_date` for the same ontology. There is no item while `ontologyDoctor.enabled` is off, because no check-up can then show that the source was repaired.

## 12. Data

| Table | Holds |
|-------|-------|
| `ontology_doctor_runs` | One row per run: tier, trigger, status, verdict, counts, layers, progress (the steps, kept when the run ends), error code, model version and hash, who started it, times, claim token, last sign of life, cancel request |
| `ontology_doctor_findings` | The findings of completed runs |
| `ontology_doctor_acknowledgements` | One row per ontology and fingerprint: end time, who acknowledged it and when |
| `ontology_doctor_schedules` | The four switches of an ontology, who changed them and when; no row until they are changed |

All cascade with the ontology; findings also with their run.

## 13. Routes and permissions

All under `/api/ontologies/:id/doctor`. No new permission: reads need `ontologies:read`, the other routes need `ontologies:write`.

Each route also needs a [level on the ontology](ACCESS-CONTROL.md#8-ontologies): the `ontologies:read` routes `use`, the `ontologies:write` routes `edit`. No access is 404, a level too low 403 `ACCESS_LEVEL_REQUIRED`. A check-up needs no access to the semantic model or its connections: it reads what the model declares, chosen by code.

| Route | Permission |
|-------|------------|
| `GET /doctor` | `ontologies:read` |
| `POST /doctor/runs` (409 `ONTOLOGY_NO_SEMANTIC_MODEL` without a semantic model) | `ontologies:write` |
| `GET /doctor/runs` | `ontologies:read` |
| `GET /doctor/runs/:runId` | `ontologies:read` |
| `POST /doctor/runs/:runId/cancel` | `ontologies:write` |
| `GET /doctor/runs/:runId/findings` | `ontologies:read` |
| `GET /doctor/runs/:runId/findings/:findingId` | `ontologies:read` |
| `GET /doctor/schedule` | `ontologies:read` |
| `PUT /doctor/schedule` | `ontologies:write` |
| `GET /doctor/runs/:runId/export?format=json\|md` | `ontologies:read` |
| `PUT /doctor/acknowledgements/:fingerprint` | `ontologies:write` |
| `DELETE /doctor/acknowledgements/:fingerprint` | `ontologies:write` |

Two further routes are not under an ontology: `GET /api/ontology-doctor/schedule` (the schedule of all ontologies) and `GET /api/ontology-doctor/schedule/preview` (the next run of a schedule not yet saved), both `system_settings:read` ([API.md](../API.md#get-ontology-doctorschedule)).

In the answer of `GET /doctor`, `previousFailure` is `{ runId, tier, errorCode, finishedAt }` when the newest ended run failed, else `null`.

`GET /doctor` returns `nextRunAt`, the earlier of `nextQuickAt` and `nextFullAt` of the schedule. Each is the next time of its schedule, or the next tick when the check-up is due now, or `null` when it is not scheduled (Doctor, schedule or switch off, ontology not `ready`, benchmark ontology). `emailAvailable` says whether the email channel of the deployment is enabled; when it is `false`, `emailEnabled` is stored and has no effect (section 11.3).

`GET .../findings` answers `{ items, total, page, pageSize, totalPages, counts, groups }`, and `GET .../runs` the first five. `groups` holds only the concepts that the `items` of the page belong to (`concept: null` for the whole ontology), in the order of their worst finding. Each `count` covers all pages under the `severity`, `layer` and `acknowledged` filters (section 17 has the sizes).

`startedBy` of a run is the person who started it (`{ id, name }`), or `{ id: null, name: "Schedule" }` for a scheduled run. It is `null` for another automatic run (`trigger` says which) and once the person was deleted.

| Error | Status | When |
|-------|--------|------|
| `DOCTOR_DISABLED` | 403 | `ontologyDoctor.enabled` is off |
| not found | 404 | Unknown ontology, run of that ontology, or finding of that run; acknowledging a finding that is not in the latest completed run |
| `ONTOLOGY_BUILDING` | 409 | Start while the ontology is `creating` |
| `DOCTOR_RUNNING` | 409 | Start while a run is live |
| `DOCTOR_NOT_LIVE` | 409 | Cancel of an ended run |
| `DOCTOR_NOT_COMPLETED` | 409 | Export of a run that is live, failed or was cancelled |
| `TOO_MANY_REQUESTS` | 429 | More than 20 exports by one user in a minute; `Retry-After` says when to try again |

**The Data Agent** reads the diagnosis in code, not through a route: `DoctorReadService.openBreakingSubjects(ontologyId)` returns the datasets, fields, source columns, relationships and metrics that the breaking findings of the latest completed run name, as subject or as affected, acknowledged or not, with the finding code, the run and its end time. For a change in a table that a dataset query reads, this includes the query dataset. The source changes guard uses it ([DATA_AGENT.md](DATA_AGENT.md#answer-time-guards-epic-166), `dataAgent.guards.sourceChanges`, off by default). Of the full examination it has a relationship whose proof joined no row (`relationship_proof_failed`, `join_empty`) and a metric whose formula does not run (`metric_dry_run_failed`), also when a quick check-up kept them (section 8). Degraded and inconclusive findings are not in it, and neither are those about concepts, verified queries, the ontology itself or its graph (`graph_*`). No MCP tool reads the diagnosis.

## 14. Audit and observability

| Action | Meta |
|--------|------|
| `ontology.doctor_run_started` | `runId`, `tier`, `trigger` |
| `ontology.doctor_run_completed` | `runId`, `verdict`, `counts`, `durationMs` |
| `ontology.doctor_finding_acknowledged` | `fingerprint`, `code`, `days` |
| `ontology.doctor_schedule_changed` | the four switches, `changed` (names of those that changed); no row when nothing changed |
| `ontology.doctor_exported` | `runId`, `format`, `findingCount` |

The target is the ontology; the actor is who started the run, who made the change that triggered it, who downloaded the export, who acknowledged the finding, or nobody for a scheduled run. Removing an acknowledgement is logged, not audited. A failed or cancelled run has no second audit row.

A run has a span `ontology.doctor.run` and one `ontology.doctor.<stage>` span per stage except `saving` (ids, tier, trigger, layer status, counts, duration). One log line at the start and one at the end.

## 15. Export

`GET /doctor/runs/:runId/export` sends a completed run as an attachment named `ontology-doctor-<ontology-slug>-<date>.json` or `.md` (the UTC date the run finished). The code is `doctor-export.ts` (pure) and `doctor-export.service.ts`. A run without a result cannot be exported (409): its file would read as "no problems".

**JSON** (`format=json`, the default) is the raw document `knecta.doctor.report/v1`, described by [`schemas/doctor-report-v1.schema.json`](schemas/doctor-report-v1.schema.json). It holds every finding of the run, folded ones included with their `causedBy`, the worst first. `counts` covers only the findings that are not folded and not acknowledged.

**Acknowledged findings** (section 10). The export of the latest completed run says what the page says at the moment of the download: `verdict`, `counts` and `openFindings` are judged with the acknowledgements in force (section 9), and an acknowledged finding is still in the file, with `acknowledged: { until }`. An older run is exported as it was recorded, with `acknowledged: null`. So two exports of one run can differ.

**Markdown** (`format=md`) is written from that document only. It has the verdict, the counts, the layers, and the findings by their first business concept, each with the findings folded under it. Acknowledged findings follow under a heading of their own; when no other problem is left and everything was examined, the headline is "No open problems", never "No problems found". The sentences are in `finding-text.ts`, a server copy of the web's `findingText.ts`: change both together. Names are escaped, so they never act as markup.

**Safe to share by construction.** Every part is copied through an allow-list in `doctor-export.ts`:

| Part | What is exported |
|------|------------------|
| Finding | The fields in the schema. A finding whose code this version does not know is left out and counted in `omittedFindings` |
| `evidence` | The keys listed for the finding's code, such as `sampleRows` of `query_dry_run_failed`. `reason` only when it is a known code (`fails_on_rows` and `time_limit` are); a type name only when it is a plain one (not an enum with its values); not the validator messages of `model_rule_broken` |
| `treatment` | The known actions with the parameters listed for each |
| Layer `notes` | The codes of section 3 |
| Verified queries | The id, never the question |
| `acknowledged` | `{ until }`, never the person |

The `cause` of a subject is not exported; the `fingerprint` reflects it. A new finding field, evidence key, reason, note or parameter is not exported until it is added there. The treatment is the stored one for every reader: the grant template of `grant_read_access` keeps its `<role>` placeholder, and a statement that names another role is left out. The export does not say who started the run or who acknowledged a finding.

**Versions.** Within v1 a field, code, evidence key, action or parameter may be added, and the schema file is updated in the same change. A reader must ignore what it does not know. Removing or renaming a field, or changing what it means, needs `knecta.doctor.report/v2` with its own schema file.

## 16. Known limits

- A dataset query that fails only when rows are read passes the quick check-up, and passes the full examination when the failing rows are beyond its sample of 1000 (see [Query datasets](#query-datasets)).
- A query over several connections that reads a table over `dataAgent.research.intermediateRowCap` rows is not judged on its rows (`input_too_large`), so the verdict is `needs_attention` at best.
- A verified query that names a dataset from a query is judged only by the full examination. A quick check-up cannot compare it with the catalog and says so (`queries_not_compared`), so its verdict is `needs_attention` at best while such a query is active.
- A verified query that reads a dataset over several connections together with a warehouse table is not run.
- A model change made within 5 minutes after a triggered check-up, or while a check-up runs, is not checked until the next check-up. The same holds for a second rebuild within 5 minutes, and for a rebuild that ends while another API process runs a check-up of the ontology.
- The limit of 2 scheduled runs is per API process. A long full examination holds one of the two places, and other check-ups that are due wait for it.
- A cancel handled by another API process during the `saving` stage, or by the same one after the last check before commit, answers 202 and the run still completes.
- A run whose process was killed stays live for up to about 2.5 minutes, and a second start is 409 `DOCTOR_RUNNING` until its sign of life is 2 minutes old.
- On engines other than PostgreSQL a table the login may not read can be reported as removed (`existenceConfirmed: false`).
- The full examination does not clear the notes of the quick checks: with a verified query whose SQL the parser cannot read, the layer stays `inconclusive` although the dry run passed.
- A metric with a stored failed check and a failing dry run has two findings.
- The test for a metric that is empty for a group is narrow: see [Metrics empty for a group](#metrics-empty-for-a-group).
- A date key usually ends as `no_decoy_columns`: the target has no other column to compare with. The relationship is then `inconclusive`, and the ontology is not `healthy`. Another examination cannot change this, so the web page and the Markdown export say to check it by hand instead of running again (the stored treatment stays `rerun_checkup`).
- A statement that is running when a run stops is left behind; its result is not used.
- A stage that does not watch the abort signal is left behind after a cancel or timeout; it can no longer write.
- The Data Agent's source changes guard follows the latest completed run, so it keeps refusing an element that was fixed until the next check-up. A finding kept from a full examination counts with the time of the quick check-up that kept it, not with its own: data that was corrected without a model change is refused until the next full examination.

## 17. Scale

Measured on 2026-12-23 (OD.20, #588) on the generated ontology of 3,000 concepts (`scripts/ontology-scale-check.mjs --seed`): 2,320 concept mappings, 330 datasets with 2,450 fields, 329 relationships, 330 metrics and 200 verified queries, with PostgreSQL, Neo4j and the API on one machine with 4 cores.

| What | Target | Measured |
|------|--------|----------|
| Build of the dependency index | under 2 s | 257 ms the first time, 141 to 173 ms after that |
| Quick check-up without the catalog reads (checks and storage) | under 10 s | 1.1 to 1.2 s |
| A findings page | under 300 KB | table below; 11 to 42 ms once warm |

| Case | Listed findings | Page of 50 | Page of 100 |
|------|-----------------|------------|-------------|
| A. The source matches the model | 0 | 0.2 KB | 0.2 KB |
| B. 100 tables removed, a column renamed in 100 more | 200 | 139.0 KB | 275.5 KB |
| C. The model lost its datasets, so every concept mapping is broken | 2,315 | 39.9 KB | 79.7 KB |

A page returns only the `groups` of the concepts its own findings belong to, so its size does not depend on the size of the ontology or of the run. The web merges the groups of the pages it has read. Returning every group of the run made the largest page 320.3 KB. A page is still larger when its findings touch many elements: in case B a finding takes up to 3.5 KB, and 100 findings belong to 740 concepts.

## Web

The **Doctor** tab of the ontology page (`apps/web/src/pages/OntologyDetailPage.tsx`, `apps/web/src/components/ontologies/doctor/`). Calls are in `services/ontologyDoctor.ts`, state in `hooks/useOntologyDoctor.ts` and `hooks/useDoctorFindings.ts`.

### Tab and address

The tab is shown with `ontologies:read`, and no tabs are shown while the ontology is `creating`. Its badge is the number of breaking findings in the latest completed run (none at 0; the accessible name is "Doctor, N breaking findings"). The page reads the Doctor's state itself, so the badge is there on every tab, and reads it again after a rebuild.

`/ontologies/:id?section=doctor`, with:

| Parameter | Values | Meaning |
|---|---|---|
| `view` | `history`, `schedule`, `export` | Section of the tab. Absent or unknown: the diagnosis |
| `severity` | `breaking`, `degraded`, `inconclusive`, `info` | Severity filter. Absent or unknown: all |
| `finding` | finding id | One finding of the run in `run`, else of the latest completed run |
| `run` | run id | A past check-up (below); with `view=export`, the check-up to export. Absent, or the latest: the latest completed run |
| `page` | number | Page of the History section |

The pill bar reads Diagnosis, History, Schedule, Export. Schedule is described under [Schedule on the tab](#schedule-on-the-tab), Export under [Export on the tab](#export-on-the-tab). From a past check-up the Export pill keeps `run`, and from there the Diagnosis pill leads back to it; the other pills drop it.

### Diagnosis

From top to bottom:

1. **Verdict card**: Healthy, Needs attention or Needs treatment; a headline and sentence built from the counts and the number of affected concepts; the last check-up (when, what started it, tier, duration); the next check-up when the API gives `nextRunAt` (see [Schedule on the tab](#schedule-on-the-tab)). With `ontologies:write` and the Doctor on: **Run check-up**, and **Full examination** (see [Full examination on the tab](#full-examination-on-the-tab)).
2. **What was examined**: four cards in order (Source warehouse, Semantic model, Business ontology, Verified queries), each with its status, the number checked and any notes (`code` or `code:<count>`, written as sentences). A layer the run says nothing about reads "Not examined". The counts per severity are the layer's `openFindings`: open findings that no other finding explains. A layer with problems and none of those reads "Affected", "Explained by another layer, or acknowledged." For a run without `openFindings` the counts are tallied from the findings once all are loaded without a filter; until then such a layer reads "Findings".
3. **Findings**, with the filters All, Breaking, Degraded, Inconclusive and Info, each with its count.
4. A closing note that the Doctor diagnoses and recommends and changes nothing.

![The Doctor tab: verdict, what was examined and the findings by business concept](../ux/screenshots/web-ontology-doctor-desktop-dark.png)

*The diagnosis, with sample data.*

A run with no finding but a layer only partly examined reads "Needs attention", "Some things could not be checked", and the empty finding list points to "What was examined". It is never called healthy.

### Grouping, paging and finding text

Findings are grouped by business concept, with the concept's domain beside the name. A finding of several concepts is shown once, under its first, and names the others ("Also touches"). Groups keep the order of their worst finding; "Whole ontology" is last. The list loads 50 at a time; **Show more** adds the next page, so a group can grow. The severity filter is applied by the API.

A card shows the severity (`StatusChip`), the layer, a title, one sentence, "Affects" as counts, how many findings it explains (not listed), the date of the full examination for a carried result, and the recommended treatment with at most one button. All wording is in `findingText.ts`, built from codes, names and counts. Of the evidence only named keys are read.

### One finding

`?section=doctor&finding=<id>`, with `&run=<id>` for an earlier check-up, which the page then says. "Back to the diagnosis" keeps the severity filter. An id the check-up does not have shows an empty state.

From top to bottom (`DoctorFindingDetail.tsx`):

1. **Header**: severity, concepts, domain, layer, first seen, the title, the question of a verified query, and the date of the full examination for a carried result.
2. **What changed in the source** (`sourceChanges` in `findingImpact.ts`), for warehouse findings about tables and columns: what is removed, changed, new or not readable. A possible rename is a suggestion. When none was looked for, the finding's sentence stands there.
3. **What it affects, layer by layer** (`impactOf`): the elements of `affects`, each linked to its screen, with the findings this one explains on their rows. Lists start with 20 entries. A last row **Data Agent, until treated** is shown where the next paragraph says.
4. **Recommended treatment** (`treatmentSteps.ts`): numbered steps from the action to the check-up that confirms it, then **Other options**.
5. On the latest check-up, the acknowledgement card ([History and acknowledging](#history-and-acknowledging)).

**Data Agent, until treated** (OD.17, `DoctorAnswersUntilTreated.tsx`). The row is on a finding that is `breaking`, belongs to the latest completed check-up (the only one the guard follows) and whose subject is a table, column, dataset, field, relationship or metric that names an element, itself or in `affects`. A finding about a verified query, a concept or the whole ontology never has the row. Its words depend on `dataAgent.guards.sourceChanges`, which the page reads from `GET /api/system-settings` only for a reader with `system_settings:read`:

| Known to the reader | The row says |
|---|---|
| On, check-up within `maxAgeHours` | A question that needs this is not answered, and the Data Agent says why; it does not answer from other data |
| On, check-up older than `maxAgeHours` | The check-up is not used, so such a question may fail or give a wrong answer |
| Off | The Data Agent does not check this, with a link to the switch |
| Not known (no permission, or the read failed) | Both cases, without saying which applies |

**Permissions.** The page needs `ontologies:read`. Links to model elements need `semantic_models:read`; without it the names stay as text. Each step needs the permission of its action (table below) and otherwise says who can do it. A grant statement is copied, not shown; only the `<role>` template is shown, when the clipboard is unavailable.

**When a finding is treated.** Finding ids change with every run. When a new check-up ends while the page is open, the page looks for the same `fingerprint`. If it is there, the page shows it and says so. If not, `retested.ts` decides what may be said. "The treatment worked, or another finding explains it now." needs all of these:

- a full examination, for a code that only a full examination tests;
- the finding's layer is `ok` or `issues`, with no inconclusive finding, and for those codes no `examination_incomplete` in any layer;
- no layer note. Two notes count only for some codes: `types_not_compared` for `column_type_changed`, and `full_results_stale` for full-examination codes.

Otherwise the page says that it is not confirmed as treated, and which check-up confirms it.

![One finding: what changed in the source, what it affects and the recommended treatment](../ux/screenshots/web-ontology-doctor-finding-desktop-dark.png)

*One finding, with sample data.*

### States

| State | What the tab shows |
|---|---|
| Never run | "No check-up yet", with **Run check-up** for `ontologies:write` |
| Running | The [progress card](#full-examination-on-the-tab) of long-running work: the named steps, the percentage and **Stop the check-up** (`ontologies:write`, asks first). Run and action buttons wait. The diagnosis of an earlier run stays below |
| Newest run failed | An error banner with the reason and code, and **Run again**; the diagnosis of the run before it stays below |
| Doctor switched off | A notice; no run buttons. The last diagnosis, if there is one, stays readable |
| Load error | An error banner with a retry |
| Start or cancel refused | A closable error banner |

While a run is live the state is read every 2 seconds, each read after the one before has ended, until the run ends or the page is left. A failed poll keeps what is on screen and slows the next one; after 3 in a row the tab shows the connection notice (`docs/UX-DESIGN-SYSTEM.md`, "Long-running work").

### History and acknowledging

**History** (`view=history`, `page`): the "Check-ups" table, newest first, 50 per page, with When, Type (Quick check-up or Full examination), Started by, Breaking, Degraded, Unknown, Result and Duration (hidden on narrower screens). On a phone each check-up is a card. A run that did not complete shows a dash for its counts, and its status as the result. The note under the list reads: “Unknown” counts what could not be checked; it is never counted as healthy. The latest check-up leaves out acknowledged findings. An older one is shown as it was recorded. With no run it says "No check-up yet".

**A check-up that did not finish.** Opened from History, a failed or cancelled run that kept its steps shows them on the same card: the step it stopped at, the reason in a sentence (never the code) and **Go to the latest** or **Open the diagnosis**. A run without steps says "This check-up did not finish".

**A past check-up** (`run=<id>`, opened from its row; the latest and a running one open the diagnosis): a banner, "You are viewing a past check-up. It is shown as it was recorded; the ontology may have changed since.", with **Go to the latest**. It has no run, acknowledge or treatment action buttons (run a check-up, rebuild, refresh stored values); links to where a treatment is made stay. It shows no next check-up. **Export report** stays, because exporting only reads, and exports that check-up. A run that did not finish is described above, and one that was removed by retention "This check-up is no longer kept".

**Marks.** A finding shows **New** when the check-up before it did not have it, and "Acknowledged until <date>" while an acknowledgement is in force.

**The acknowledged group.** Acknowledged findings leave the list and sit under it in a closed group, "Acknowledged · <count>", with the line "Known and waiting. They do not count in the verdict until their date." They are read when it is opened. When nothing else is left, the list says "No open findings".

**Acknowledge and snooze.** On the page of a finding of the latest check-up, with `ontologies:write`, a card "Not now?" has **Acknowledge and snooze**. The dialog, "Acknowledge this finding?", offers "Snooze for" 1, 7 (default), 14 or 30 days. The card of an acknowledged finding says until when and has **Remove acknowledgement**. A finding that another one explains has no card unless it is already acknowledged.

**The verdict card.** When only acknowledged findings remain and everything was checked, it reads "No open problems". When something could not be checked it reads "Some things could not be checked" and says the rest is unknown.

![The History section listing check-ups with their counts and results](../ux/screenshots/web-ontology-doctor-history-desktop-dark.png)

*The History section, with sample data.*

### Full examination on the tab

**Button.** The verdict card has **Full examination** under **Run check-up**, with the line "Also tests joins, metrics and verified queries on your warehouse. It uses its compute and can take several minutes." It is shown with `ontologies:write` while the Doctor is on, and is disabled while a run is live or starting. The first-run state offers only **Run check-up**, and **Run again** after a failure repeats the tier of the check-up that failed, a full examination only after a confirmation.

**Confirmation.** Only the full tier is confirmed, from the button or from a treatment: "Run a full examination?", "Runs read-only queries on your warehouse and uses its compute. It can take several minutes, and you can stop it. Nothing is changed.", with **Run examination**. A quick check-up starts at once.

**Treatments.** A finding whose code only a full examination tests (the codes of the full examination, `doctorFeatures.ts`) offers **Run full examination** where others offer **Run check-up**. On its page the steps say a full examination confirms the treatment.

**Progress.** Both tiers use the step card (`docs/UX-DESIGN-SYSTEM.md`, "Long-running work"), titled "Examining this ontology" (full) or "Checking this ontology" (quick). It shows "Started by <name> at <time>" or "Scheduled", the elapsed time, the percentage, the steps of the tier with their counts ("86 of 200"), and the footer "You can leave this page: the check-up continues. The diagnosis appears here when every step is done." A check-up started by a model edit or a rebuild says so instead of who started it; on a phone the steps have no second line. **Stop the check-up**, for `ontologies:write`, asks "Stop this check-up?" ("What it checked so far is not kept. The last diagnosis stays as it is."), with **Stop the check-up** and **Keep it running**. While a check-up runs, the Doctor tab carries a running mark and the ontology page header shows its compact status; the ontologies list does not, because a check-up does not take an ontology out of use.

**Carried findings.** A finding copied from a full examination (section 8) has "Found by the full examination on <day>." on its card and on its page. The day is in the reader's time zone, with the year when it is not the current one.

**Screenshots** added to `scripts/ux-screens/web.mjs`: `ontology-doctor-running-full` and `ontology-doctor-full-confirm` (desktop and phone, dark).

![The confirmation dialog of a full examination](../ux/screenshots/web-ontology-doctor-full-confirm-desktop-dark.png)

*The confirmation before a full examination.*

### Treatment actions

`treatmentLinks.ts` turns a treatment into one link, page action or copied text. The Doctor changes nothing: each target keeps its own confirmation and permission.

| Treatment | Button | Goes to | Needs |
|---|---|---|---|
| `remap_field` | See impact and treatment (on the finding's page: Review and apply remap, or Open the dataset) | `?section=doctor&finding=<id>`, and from there the [remap dialog](#remap-from-a-finding) | none; `semantic_models:write` on the finding's page |
| `remove_field`, `edit_field` | Open the field | `/semantic-models/:m/datasets?dataset=&field=` | `semantic_models:write` |
| `remove_dataset` | Open the dataset | `/semantic-models/:m/datasets?dataset=` | `semantic_models:write` |
| `edit_metric` | Edit &lt;metric&gt; | `/semantic-models/:m/metrics?element=<key>` | `semantic_models:write` |
| `edit_model` | Edit the semantic model | `/semantic-models/:m/yaml` | `semantic_models:write` |
| `regenerate_datasets` | Regenerate &lt;datasets&gt; | `/semantic-models/:m/datasets?regenerate=<dataset>` | `semantic_models:generate` |
| `add_tables` | Add the new table(s) | `/semantic-models/:m?addTables=<schema.table>` (repeated), with `&source=<key>` in a model with several connections and `&database=<name>` when that source covers several databases; `?changes=1` for more than 20. The page opens "Schema changes" when the source or database cannot be told | `semantic_models:generate` |
| `review_relationship` | Review relationship | `/semantic-models/:m/relationships?element=<key>` | `semantic_models:write` |
| `open_model_validation` | Open the semantic model | `/semantic-models/:m` | `semantic_models:write` |
| `open_concept_mapping` | Open concept mapping | `/ontologies/:id?concept=<name>&tab=data` | `ontologies:write` |
| `edit_verified_query` | Edit verified query | `?section=verified&query=<id>&edit=1` | `ontologies:write` |
| `revalidate_verified_query` | Open verified query | `?section=verified&query=<id>` | `ontologies:write` |
| `rebuild_ontology` | Rebuild ontology | the page's rebuild, with its confirmation | `ontologies:write` |
| `refresh_value_index` | Refresh stored values | starts the value index refresh | `ontologies:write` |
| `rerun_checkup` | Run check-up; Run full examination for a finding only that tier tests; no button for a reason another examination would only repeat (section 4) | starts a quick check-up, or a full examination after its confirmation | `ontologies:write` |
| `grant_read_access` | Copy the grant statement (or: Copy the request) | the clipboard; the text is shown if the clipboard is unavailable | none |
| `change_query_input` | Open the dataset, when its params name a dataset; otherwise no button. The sentence is shown under "What to do", followed by the confirm step; the change is made in the warehouse or the query editor | `/semantic-models/:m/datasets?dataset=` | `semantic_models:write` |
| `test_connection` | Open connections | `/connections` | `connections:test` |
| `none` | no button | | |

The verified query link keeps `query` and `edit` in the address; the semantic model parameters are removed once read.

A reader without the permission sees "This needs someone who may ..." in place of the button. The targets of these links are listed in `docs/UX-DESIGN-SYSTEM.md` §9.2.

### Export on the tab

**Export report**, above the findings (`DoctorExportButton.tsx`), opens a menu with JSON and Markdown and downloads the check-up on the screen, the latest or a past one. `?section=doctor&view=export` (`DoctorExportSection.tsx`), with `&run=<id>` for another check-up than the latest, has **Download JSON**, **Copy JSON** and **Download Markdown**, and a collapsed sample of the JSON. It needs `ontologies:read` only. A check-up that did not complete has no **Export report** button, and in the section it reads "This check-up has no result to export." with the buttons disabled. The rows of the History have no export of their own. A message says how each export ended.

### Schedule on the tab

`?section=doctor&view=schedule` (`DoctorScheduleSection.tsx`, `hooks/useDoctorSchedule.ts`). One card with four switches:

| Switch | Note under it |
|---|---|
| Quick check-up, every day at the set time | The UTC time, then the next time |
| Full examination, every week at the set day and time | The UTC time, then the next time |
| Quick check-up after a model edit, an import or a rebuild | none |
| Email administrators when a breaking finding appears | While `emailAvailable` is `false`: "Email is not configured on this deployment", and the switch is disabled |

A switch saves when it is changed, sending all four, and goes back if the save fails. The times cannot be changed here.

**Next time.** "Next: tomorrow 06:00 (12:00 UTC)." There is none while the switch or the Doctor is off. When the switch is on and the API gives no time, the row says that scheduled check-ups are off in Administration, the ontology is not ready, or it belongs to a benchmark.

**Times.** A row is titled in the reader's time zone ("Full examination, every Saturday at 19:00 (your time)"). Under it are the UTC time ("Sunday 01:00 UTC.") and, when the schedule's zone is not the reader's, that zone first ("Schedule zone: Europe/Madrid."). See [Time zones](TIME-ZONES.md), "Schedules".

**Who may.** Reading needs `ontologies:read`. Without `ontologies:write` the switches are disabled and a line says so. While the Doctor is off, a notice says no check-up starts and the choices are kept. A link "Open the settings" is shown with `system_settings:read`.

**Next check-up on the verdict.** The verdict card shows "Next check-up <when>" in the reader's time zone as a link to this section, and nothing when `nextRunAt` is `null`.

### Administration page

Administration → **Ontology Doctor** (`/admin/settings/ontology-doctor`, `OntologyDoctorSettingsForm.tsx`). Opening it needs `system_settings:read`, saving `system_settings:write`. It edits the `ontologyDoctor` block of system settings, one **Save Changes** button for all of it:

- **Ontology Doctor:** allow check-ups, suggest a rename for a missing column.
- **Schedule:** scheduled check-ups, then one card for the daily quick check-up and one for the weekly full examination (`DoctorScheduleCard.tsx`, `hooks/useDoctorGlobalSchedule.ts`): the day (full only) and clock time, the zone of the schedule with **Change**, the UTC time, the next run in the reader's time, and a notice with **Use my time zone** when the zone is not the reader's. A card explains how schedule times work. Save sends only the schedule keys that changed. See [Time zones](TIME-ZONES.md), "The screen".
- **Limits and history:** the quick check-up time limit, the most datasets from a query checked and the check-ups kept per ontology.
- **Full examination:** its time limit, warehouse checks at once, most relationships, metrics and verified queries, and the share of rows without a match to report.

A number out of range is marked and blocks saving.

A second card, **Answers of the Data Agent** (`SourceChangesGuardForm.tsx`, OD.17), edits `dataAgent.guards.sourceChanges`: the switch (default off, until it has been measured) and the hours a check-up is used for (1 to 720, default 48). It has its own **Save Changes** button, which sends only that guard; the API merges guards one by one, so the others keep their values.

![The Ontology Doctor administration page](../ux/screenshots/web-admin-ontology-doctor-desktop-dark.png)

*Administration, Ontology Doctor, with sample data.*

### Permissions

Reading and exporting need `ontologies:read`; running, cancelling, acknowledging and changing the schedule need `ontologies:write`. A reader without it sees the whole diagnosis and the history, and no run or acknowledge button.

### Remap from a finding

**Where.** The card in the list keeps **See impact and treatment**. On the finding's page the button is **Review and apply remap**. It looks up the field (`useRemapTreatment.ts`) and opens `RemapFieldDialog` over the page, with the finding's suggested column chosen when the table has it. A field that is gone from the model gives a message and no dialog. On a past check-up (`?run=`) the finding's page links to the field (**Open the field**) instead, so the dialog cannot be opened from it. The same dialog opens from "Change source column" in the Datasets tab of the semantic model.

**Several fields.** When one missing column feeds several fields the button is **Open the dataset**. A column can be used by one field only, so the person decides field by field.

**Before Apply** (a dry run, nothing written). Choosing a column shows the column and type before and after, and a warning when the two types cannot be compared. Then:

- **Still to edit by hand:** metrics whose formula cannot be rewritten safely, computed fields, and verified queries.
- A line that always shows: "Rejected elements, and new versions still waiting for a decision, keep the old column."
- **Follows the field:** relationships, rewritten metrics, metrics with the same formula, and business concepts. Relationships and metrics go back to "Not checked".

Each group shows 5 names, then **Show all**. The names of concepts and verified queries need `ontologies:read`; the counts are always shown.

**After Apply** the dialog stays open. It says that each ontology built from the model needs a rebuild, links what is left to edit, and offers **Close** and, when a check-up can be started, **Run a check-up** (a quick one). The finding stays as it was until the next check-up.

A model that changed meanwhile offers **Reload**, and the change is previewed again before it can be applied. The dialog is full screen on a phone.

**Screenshot** added to `scripts/ux-screens/web.mjs`: `ontology-doctor-remap`.

### Phone

Everything stacks in one column, the pill bar and filters wrap, and buttons are at least 44 px high.

### Screenshots

`scripts/ux-screens/web.mjs`, with fixtures in `scripts/ux-screens/doctor-fixtures.mjs`; files are `docs/ux/screenshots/web-<name>-<desktop|phone>-<light|dark>.png`.

| Name | Shows | Viewports, modes |
|---|---|---|
| `ontology-doctor` | The diagnosis with findings | desktop, phone; light, dark |
| `ontology-doctor-finding` | One finding with its other options | desktop, phone; light, dark |
| `ontology-doctor-healthy` | A healthy verdict | desktop, phone; light, dark |
| `ontology-doctor-partial` | Nothing found, one layer only partly examined | desktop, phone; dark |
| `ontology-doctor-first-run` | No check-up yet | desktop, phone; dark |
| `ontology-doctor-running` | A check-up under way | desktop, phone; dark |
| `ontology-doctor-failed` | The last check-up failed | desktop, phone; dark |
| `ontology-doctor-disabled` | The Doctor switched off | desktop; dark |
| `ontology-doctor-export-menu` | The export menu above the findings | desktop, phone; dark |
| `ontology-doctor-export` | The Export section with its sample open | desktop, phone; light, dark |
| `ontology-doctor-history` | The check-ups kept | desktop, phone; light, dark |
| `ontology-doctor-past-run` | A past check-up | desktop, phone; light, dark |
| `ontology-doctor-acknowledged` | The acknowledged group, open | desktop, phone; light, dark |
| `ontology-doctor-acknowledge` | The dialog to acknowledge a finding | desktop, phone; light, dark |
| `ontology-doctor-finding-acknowledged` | A finding that is acknowledged | desktop, phone; dark |
| `ontology-doctor-schedule` | The schedule, for a reader in Mexico City with one schedule in Madrid | desktop, phone; light, dark |
| `ontology-doctor-schedule-readonly` | The schedule for a reader, the Doctor switched off | desktop, phone; dark |
| `ontology-doctor-remap` | The remap dialog, previewed | desktop, phone; dark |
| `ontology-doctor-finding-table` | A finding about a table | desktop, phone; dark |
| `ontology-doctor-finding-unreadable` | A finding about something that could not be read | desktop, phone; dark |
| `ontology-doctor-finding-connection` | The same with two sources | desktop, phone; dark |
| `ontology-doctor-finding-missing` | A finding id that does not exist | desktop, phone; dark |
| `ontology-doctor-query-datasets` | The diagnosis with findings about datasets from a query | desktop, phone; light, dark |
| `ontology-doctor-query-dataset-table-removed` | A query reads a table that is gone | desktop, phone; light, dark |
| `ontology-doctor-query-dataset-dry-run-failed` | A query that no longer runs | desktop, phone; light, dark |
| `ontology-doctor-query-dataset-key-not-unique` | A primary key that is not unique | desktop, phone; light, dark |
| `ontology-doctor-query-dataset-input-type` | A query over two connections not checked because of a column type | desktop, phone; light, dark |
| `ontology-doctor-running-full` | A full examination under way | desktop, phone; dark |
| `ontology-doctor-full-confirm` | The confirmation before a full examination | desktop, phone; dark |
| `admin-ontology-doctor` | The administration page | desktop, phone; light, dark |
