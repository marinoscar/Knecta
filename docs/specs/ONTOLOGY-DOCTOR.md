# Ontology Doctor: technical specification

The Ontology Doctor checks one ontology against its source warehouse, its semantic model, its business ontology and its verified queries, and stores the result as a report. The code is in `apps/api/src/ontologies/doctor/`. The reasons for the design are in the [design record](../research/ontology-doctor.md). The routes are also in [API.md](../API.md#ontology-doctor).

This version has one tier, the **quick check-up** (`quick`). It reads catalogs and stored state and runs no query on warehouse data.

## 1. Rules

- **Reads only.** A check-up writes its own run, its findings and two audit rows; a user's acknowledgement of a finding (section 9) writes one row and one audit row, and `PUT /doctor/schedule` writes the switches of an ontology. The Doctor never writes a semantic model, ontology, concept, mapping or verified query, and never disables a verified query. A check-up does not create missing element rows or retry a stale projection.
- **A check that cannot run is `inconclusive`, never healthy** (section 8).
- **No model (LLM) call.**
- **No values.** Findings, logs and audit rows hold ids, names, codes, type names, counts and timings only: never a data value, question text, SQL, description or expression. The one exception is the grant template of a treatment, which Knecta builds from names (section 4). A stored reason is cut to its code. An error is logged by its class (and Prisma code), not its message. A verified query's question text is read only to answer the finding detail route and is not stored.

## 2. Pipeline

A run lives in the API process that started it and runs in the background, in these stages:

| Stage | Layer | Does |
|-------|-------|------|
| `loading` | | Reads the ontology, semantic model, concept mappings, value-index outcomes, verified queries and element check results; builds the dependency index (section 6) |
| `catalog` | | Reads the live catalog of the model's tables |
| `warehouse` | `warehouse` | Compares the model with the catalog |
| `semantic_model` | `semantic_model` | Checks the stored model |
| `business_ontology` | `business_ontology` | Checks the ontology's state, mappings and value index, and that the graph in Neo4j matches PostgreSQL |
| `verified_queries` | `verified_queries` | Compares the tables and columns of active queries with the catalog |
| `saving` | | Folds, fingerprints, judges and stores |

`progress` is `{ stage, done, total }`, where `done` counts finished stages of `total` (7).

**Catalog read.** The schemas listed are those of the model's datasets and those selected by up to 50 of its generation runs, 4 reads at a time, with the same listing code as the drift route. PostgreSQL, Snowflake, S3 and Azure Blob connections have a catalog read; other engines give `catalog_unsupported_engine`. When nothing could be listed, the connection is probed, and a connection that does not open gives `connection_unavailable`. On PostgreSQL an extra existence lookup tells a table or column the login may not read from one that is gone. Without it (other engines, or a failed lookup) a missing table may only lack a grant (`existenceConfirmed: false`). A table that lists no column is treated as unreadable, not as emptied.

**Graph check.** The ontology's status, model, stale flag and concept counts are read from PostgreSQL again, right before the counts in Neo4j, so an edit during the catalog read is not a difference. Two parts are compared by number of nodes and relationships, not by their properties:

- physical: `Dataset`, `Field`, `Metric` and `OntologyMeta` nodes and `HAS_FIELD`, `RELATES_TO` and `USES` relationships, against what the graph builder writes for the stored model
- business: `Concept` and `ConceptRelationship` nodes, against the rows of `ontology_concepts` and `ontology_concept_relationships`

Both are skipped, with the note `graph_check_skipped`, unless the ontology is `ready` and its graph was built from the current model; only the business part while the projection is stale. The read is one read-only query with a limit of 10 seconds (connecting and retries included) and stops when the run is cancelled. Any other failure of this check is `graph_unreachable`, and the run goes on.

## 3. Layers

Each layer of a run is `{ layer, status, checked, notes?, openFindings }`.

| `status` | Meaning |
|----------|---------|
| `issues` | The layer has a `breaking` or `degraded` finding |
| `inconclusive` | Something in it could not be checked (an `inconclusive` finding, or a note that marks the check incomplete) |
| `ok` | Neither; `info` findings leave a layer `ok` |

| Layer | `checked` counts |
|-------|------------------|
| `warehouse` | Model tables read, plus tables confirmed missing |
| `semantic_model` | Datasets, fields, relationships and metrics, less those that could not be read or compared |
| `business_ontology` | Concept mappings compared with the model, plus the parts of the graph compared (0 to 2) |
| `verified_queries` | Active queries compared with the catalog |

`openFindings` is `{ breaking, degraded, inconclusive, info }` over the layer's findings that are not folded (section 7) and, in the latest completed run, not acknowledged (section 9). The status is set before folding and is not changed by an acknowledgement, so a layer can be `issues` with no open finding of its own.

### Layer note codes

A note is `code` or `code:<count>`, never a sentence or a name. A new note that does not make its layer incomplete must be added to `INFORMATIVE_NOTES` in `verdict.ts`; any other note counts as a gap in the verdict (section 8).

| Note | Layer | Meaning | Makes the layer incomplete |
|------|-------|---------|----------------------------|
| `schemas_not_listed:<n>` | warehouse | Schemas whose tables could not be listed; new tables there are unknown | yes |
| `dataset_without_table:<n>` | warehouse | Datasets whose source is not a `schema.table` name | yes |
| `types_not_compared:<n>` | warehouse | Fields with no stored type; a type change is not checked | yes |
| `computed_fields_not_compared:<n>` | semantic_model | Computed fields whose table or a column could not be read | yes |
| `ontology_building` | business_ontology | The graph is being built; "out of date" is not judged | yes |
| `build_state_unknown` | business_ontology | No hash of the built model is recorded | yes |
| `mappings_not_checked:<n>` | business_ontology | The model's datasets cannot be read, so the mappings were not compared | yes |
| `graph_check_skipped` | business_ontology | The graph, or its business part, was not compared (section 2) | yes |
| `queries_catalog_unread:<n>` | verified_queries | No catalog; active queries not compared | yes |
| `queries_sql_unread:<n>` | verified_queries | Queries whose SQL could not be parsed | yes |
| `queries_not_compared:<n>` | verified_queries | Queries that could only be compared in part | yes |

## 4. Finding catalogue

A finding is `{ id, fingerprint, code, severity, layer, subject, concepts, affects, evidence, causedBy, treatment, firstSeenAt, acknowledged, isNew, ... }`. Severities, worst first: `breaking`, `degraded`, `inconclusive`, `info`.

`subject` is `{ kind, key, dataset?, field?, source? }`. The key is the source string for a table (`<schema>.*` for new tables), `dataset.column` or `dataset.field`, the name of a dataset, relationship or concept, the metric name (`dataset::name` for a dataset metric), the verified query id, or `ontology`. The graph findings are about the ontology too, with the keys `graph:physical`, `graph:business` and `graph`.

`concepts` are the business concepts the finding belongs to (empty: the whole ontology). `affects` is `{ fields, relationships, metrics, concepts, verifiedQueries, valueIndexFields }`, each a sorted list of `{ kind, key, name }`; findings of the business ontology and verified query layers have empty lists.

Evidence lists of names hold at most 50 entries; `count` is the full number.

The treatment is `{ action, params, alternatives }`. `treatments.ts` (`buildTreatment`) computes it in code from the finding, the dependency index and the connection's engine, and it is stored with the finding. The Doctor never applies one. A folded finding has `{ action: "none", params: {}, alternatives: [] }`: treating its cause treats it.

`params` name what the action is about: `dataset`, `field`, `relationship`, `metric`, `concept`, `queryId`, `toColumn`, `datasets`, `tables`. When there are several datasets, fields or concepts, `datasets`, `fields` or `concepts` lists them all beside the first one. `dependents` is how many other elements depend on a removed column, as text; it is absent when there are none.

**Grant statement.** `grant_read_access` has `{ source, statement, hiddenColumns? }`. `statement` is text for a person to run; Knecta never runs it.

| Engine | Statement |
|--------|-----------|
| PostgreSQL | `GRANT USAGE ON SCHEMA` and `GRANT SELECT` on the table, one per line; when only some columns are hidden, `GRANT SELECT` on those columns only |
| Snowflake | `GRANT SELECT ON TABLE`; a view needs `ON VIEW` instead |
| S3, Azure Blob, or a source that is not a table name | A sentence, no SQL |

The stored statement always has the placeholder `<role>`, never a user or role name. The findings routes replace it only for a caller with `connections:read`, from the connection as it is now: its user name on PostgreSQL, `options.role` on Snowflake, where a user is not a role. The placeholder stays when that name is not set. The result is not stored or logged.

### Warehouse

| Code | Severity | Subject | Evidence | Treatment |
|------|----------|---------|----------|-----------|
| `table_removed` | breaking | table | `datasets`, `existenceConfirmed` | `open_concept_mapping` when a concept is mapped to the dataset (alternative `remove_dataset`), else `remove_dataset` |
| `column_removed` | breaking | column | `fields`, `storedType?`, `renameCandidates?` | `remap_field` for exactly one rename candidate (alternative `remove_field`); else `remove_field` (one `remap_field` alternative per candidate); `edit_field` when only computed fields read it; `edit_model` when no field does |
| `column_type_changed` | breaking; `degraded` for an unknown pair of types; `info` for a compatible change | column | `fields`, `storedType`, `liveType`, `change` (`breaking`, `unknown`, `compatible`) | `regenerate_datasets` |
| `table_unreadable` | inconclusive | table | `datasets`, `reason` (`permission_denied`, `discovery_failed`); for hidden columns also `partial`, `count`, `hiddenColumns` | `grant_read_access` for `permission_denied`, else `rerun_checkup` |
| `catalog_unsupported_engine` | inconclusive | ontology | none | `none` |
| `connection_unavailable` | inconclusive | ontology | `reason` (`credentials_unreadable`, `authentication_failed`, `permission_denied`, `timeout`, `unreachable`, `connection_failed`) | `test_connection` |
| `new_table` | info | one per schema | `count`, `tables` | `add_tables` |
| `new_column` | info | dataset | `count`, `columns` | `regenerate_datasets` |

A removed column is reported once per dataset and column, also when only a computed field reads it. With `renameSuggestion.enabled`, `renameCandidates` lists the columns of the same table that no field uses and whose type is compatible with the stored type, closest name first; a field with no stored type gets no candidate. A column listed there, or read by a computed field, is not reported as new.

### Semantic model

| Code | Severity | Subject | Evidence | Treatment |
|------|----------|---------|----------|-----------|
| `model_schema_invalid` | degraded | ontology | `count`, `truncated`, `pointers` | `open_model_validation` |
| `model_rule_broken` | breaking; `inconclusive` when the validator cannot walk the document | the element, or ontology | `count`, `issues` (validator messages); or `reason: check_failed` | `edit_model` |
| `metric_unresolved` | breaking when a name is missing; `inconclusive` when the expression cannot be read | metric | `count`, `missing`; or `reason` | `edit_metric` |
| `computed_field_unresolved` | as above | field | `count`, `missing`; or `reason` | `edit_field` |
| `relationship_check_failed` | degraded | relationship | `reason?` | `review_relationship` |
| `metric_check_failed` | degraded | metric | `reason?` | `edit_metric` |

The last two come from a stored failed check on an element that is in the model and not rejected. The structural validator runs on a copy of the document.

### Business ontology

| Code | Severity | Subject | Evidence | Treatment |
|------|----------|---------|----------|-----------|
| `ontology_not_ready` | breaking | ontology | none | `rebuild_ontology` |
| `ontology_out_of_date` | degraded | ontology | none | `rebuild_ontology` |
| `concept_mapping_broken` | breaking | concept | `missingDatasets`, `missingFields` | `open_concept_mapping` |
| `projection_stale` | degraded | ontology | none | `rebuild_ontology` |
| `value_index_field_failed` | info | field | `reason` (`stats_failed`, `values_failed`) | `refresh_value_index` |
| `graph_out_of_sync` | degraded; `inconclusive` when the stored model cannot be read as a graph | ontology, one per part | `part` (`physical`, `business`), `expected`, `actual` (totals of the part), `labels` (those that differ) and `<label>_expected`, `<label>_actual` for each; or `part` and `reason: model_unreadable` | `rebuild_ontology` |
| `graph_unreachable` | inconclusive | ontology | `reason` (`timeout`, `unavailable`, `access_denied`, `query_failed`, `check_failed`) | `rerun_checkup` |

`ontology_not_ready` is a graph in status `failed`. `ontology_out_of_date` means the model changed since the graph was built from it (the same rule the home page uses); it is not judged while the graph is being built.

### Verified queries

| Code | Severity | Subject | Evidence | Treatment |
|------|----------|---------|----------|-----------|
| `verified_query_will_fail` | breaking | verified query | `missingTables`, `missingColumns` | `edit_verified_query` |
| `verified_query_disabled` | info | verified query | none | `revalidate_verified_query` |

`verified_query_will_fail` is raised for an active query only when a missing name is certain. A table or column that may be hidden from the login, a table of another database, one that is outside the model, an ambiguous name and SQL that cannot be parsed give no finding: the query is counted in a layer note. `verified_query_disabled` is a disabled query with a stored validation error; the error text is not copied.

`doctor.types.ts` also declares codes that no check raises; they are not listed.

## 5. Settings

Block `ontologyDoctor` of system settings ([SETTINGS.md](SETTINGS.md)). A run reads it once, at its start. The keys in use:

| Key | Default | Effect |
|-----|---------|--------|
| `enabled` | `true` | Off: starting a run answers 403 `DOCTOR_DISABLED`; stored reports stay readable |
| `quick.timeoutSeconds` | `120` (30-900) | Time limit of a run |
| `retention.runsPerOntology` | `200` (10-5000) | Runs kept per ontology (section 10) |
| `renameSuggestion.enabled` | `true` | `renameCandidates` on `column_removed` |
| `schedule.enabled` | `true` | Off: no scheduled check-up starts; check-ups after a change still do |
| `schedule.quickTimeUtc` | `06:00` | Time of the daily quick check-up (UTC) |
| `schedule.fullWeekday`, `schedule.fullTimeUtc` | `0` (Sunday), `02:00` | Time of the weekly full examination (UTC) |

The scheduler reads the block again before every start.

## 6. Dependency index

`dependency-index.ts` is pure. It answers what depends on a source column, a field or a dataset:

- dataset: its columns, fields and dataset metrics, the concepts mapped to it, the verified queries that read its table
- column: the fields that read it (plain and computed), the relationships and metrics that name it, the verified queries whose SQL names it
- field: the relationships, metrics, computed fields and concept mappings that name it, and its value-index field

The impact is everything reachable. Names compare without letter case, an exact match first. A mapping that names no field of a dataset stands on all of its fields. An expression or statement that cannot be read, and a column that cannot be tied to one table, are recorded as `unresolved` with a code (for example `parse_error`, `ambiguous_table`, `unattributed_column`), never as "no dependency".

## 7. Folding, fingerprints, first seen

**Folding.** A finding that a `breaking` finding explains gets `causedBy` = that root's fingerprint. It is explained when the root's `affects` names its subject, or when it is on a dataset of a removed table. A `breaking` warehouse finding is never folded. When several roots explain a finding, `table_removed` is preferred, then `column_removed`, then `column_type_changed`, then other codes, then the subject key. `causedBy` always names a finding that is not folded itself. Folded findings are not listed and not counted; they are returned under their root.

**Fingerprint.** `sha256(code + '|' + subject.kind + ':' + subject.key)` in hex. Severity and evidence do not change it.

**First seen.** When the previous completed run of the ontology has the same fingerprint, its `firstSeenAt` is kept; otherwise it is the time this run is saved.

**New.** `isNew` is worked out when findings are read: the previous completed run of the ontology, of either tier, does not have the fingerprint. It is `false` when there is no previous completed run to compare with (the first check-up, or the oldest one kept), and for a finding carried from a full run (`carriedFromCheckedAt` is set).

## 8. Verdict and counts

`judgeRun` in `verdict.ts` works out the result, when a run is stored and again when the latest one is read with acknowledgements. `counts` and `affectedConcepts` (distinct concepts) cover the open findings: not folded and not acknowledged.

1. Any open `breaking`: `needs_treatment`.
2. Otherwise `needs_attention` when any of these holds:
   - an open finding is `degraded`;
   - any finding of the run is `inconclusive`, whether open, folded or acknowledged;
   - a layer has a gap: status `inconclusive` or `skipped`, or, whatever its status, a note that makes it incomplete (section 3).
3. Otherwise: `healthy`.

So an acknowledged `breaking` or `degraded` finding no longer counts, and acknowledging never turns "could not be checked" into `healthy`.

## 9. Acknowledgements

A user with `ontologies:write` can acknowledge a finding for 1 to 30 days. The acknowledgement belongs to the ontology and the fingerprint, and is in force while `snoozed_until` is in the future.

- **It applies when results are read, to the latest completed run only.** Its findings carry `acknowledged: { until, byUserId }`, and its verdict, `counts`, `affectedConcepts` and `openFindings` are worked out again, in every route that returns the run. `counts`, `affectedConcepts` and `openFindings` leave acknowledged findings out; the verdict follows section 8. Once it ends, the finding counts again.
- **Stored runs are never rewritten.** An older run is read as it was recorded, and `acknowledged` is `null` on its findings. The audit row and the log line of a completed run hold the stored verdict and counts, acknowledged findings included.
- Only a finding of the latest completed run can be acknowledged; otherwise the answer is 404. Acknowledging again replaces the end time and the user.
- It carries over to later runs that raise the same fingerprint.
- Findings folded under an acknowledged root stay folded. A folded finding can be acknowledged too; this changes nothing until it stands on its own.
- Removing one answers 204, also when there is none.
- `byUserId` is `null` once that user was deleted.

The time comes from the `DOCTOR_CLOCK` provider (`doctor-clock.ts`), which the schedule and the triggers use too, so a test can move it.

## 10. Run lifecycle

`queued` -> `running` -> `completed`, `failed` or `cancelled`. Every status change is conditional on the run still being live, and the findings are written in the transaction that completes the run, so a run that ends otherwise has no findings.

- **One run at a time.** A partial unique index allows one `queued` or `running` run per ontology across all API processes; a second start is 409 `DOCTOR_RUNNING`. A start is also refused while the ontology is `creating` (409 `ONTOLOGY_BUILDING`).
- **Cancel.** The request is recorded on the run and aborts it at once when this process holds it; another process reads it between two stages. The run ends `cancelled`.
- **Time limit.** Past `quick.timeoutSeconds` the run ends `failed` with `timeout`.
- **Error codes** of a failed run: `timeout`, `interrupted`, `model_unreadable` (the stored model has no dataset list), `internal_error`.
- **Shutdown and start-up.** Stopping the API ends its runs as `interrupted`; at start-up every run still `queued` or `running` is marked `failed` with `interrupted`.
- **Abandoned runs.** Before a new start, a live run of the ontology that this process does not hold and that is more than 5 minutes past its time limit is ended as `interrupted`.
- **Retention.** After a completed run, the newest `runsPerOntology` completed runs are kept, and separately as many `failed` and `cancelled` runs, so failures never push a report out.

### 10.1 Scheduled check-ups

`doctor-schedule.task.ts` looks every 15 minutes (`*/15 * * * *`) for check-ups that are due; the rules are in `doctor-schedule.ts` (pure).

- **Switches.** One row per ontology in `ontology_doctor_schedules`; a missing row means quick on, full off, on change on, email off. The times are system settings, the same for every ontology.
- **Slot.** A tier's slot is the latest time of its schedule that has passed: the daily time for `quick`, the weekly day and time for `full`. A check-up missed while the API was down is therefore caught up at the next tick. Turning a switch on after the slot has passed also starts one at the next tick.
- **Due.** The ontology is `ready`, the switch is on, and no run of that tier created since the slot is live or completed, whoever started it.
- **After a failure** the slot gets one more scheduled run, at a later tick. When that one fails too, the ontology waits for its next slot. A scheduled run that a person cancels is not started again in its slot. Failed manual and triggered runs do not count.
- **Full examination.** Scheduled only when the pipeline has stages for the tier. It has none in this version, so nothing is started and `nextFullAt` is `null`.
- **Not scheduled:** the ontologies of a benchmark suite, built-in or generated.
- **Limits.** At most 2 scheduled runs at a time per API process, quick ones first. A tick ends when its runs have ended, and a tick that comes meanwhile does nothing.
- **One run per slot.** A start takes a database lock on the ontology, looks again whether the run is still due, and only then starts it, so two ticks or two API processes start one run.
- An error is logged and does not stop the next tick.

### 10.2 Check-ups after a change

`DoctorTriggerService.requestCheckup(ontologyId, trigger, userId?)` starts a quick check-up after:

- a successful **rebuild** (`trigger: rebuild`), announced by `OntologiesService.rebuild` as `ontology.rebuilt` (`ontologies/ontology-events.ts`);
- a write that raises a **semantic model's version** (`trigger: model_change`), announced as `semantic_model.changed` (`semantic-models/semantic-model-events.ts`) once the write has committed: an edit, an import, a regeneration that was merged, a review decision, a bulk action, applying or dismissing a regenerated version, "check again" of a relationship or metric, domains, the generation context. Every ontology built on the model is checked, one after the other. The context a regeneration run saves is not announced: the merge at its end is.

The events are in-process. The code that makes the change waits for nothing, and a failure is logged with ids only. A new write path that raises `modelVersion` must call `announceModelChange` after its transaction.

A request is dropped, not queued, when the Doctor or the ontology's `onChangeEnabled` is off, the ontology belongs to a benchmark suite or is being built, a run is live, or a triggered run of the ontology was created less than 5 minutes ago (in any process). The run records the person who made the change as `startedBy`.

A maintenance command (`src/cli/`) loads the application without a server; it starts no check-up and does not run the start-up sweep of section 10.

## 11. Data

| Table | Holds |
|-------|-------|
| `ontology_doctor_runs` | One row per run: tier, trigger, status, verdict, counts, layers, progress, error code, model version and hash, who started it, times |
| `ontology_doctor_findings` | The findings of completed runs |
| `ontology_doctor_acknowledgements` | One row per ontology and fingerprint: end time, who acknowledged it and when |
| `ontology_doctor_schedules` | The four switches of an ontology, who changed them and when; no row until they are changed |

All cascade with the ontology; findings also with their run.

## 12. Routes and permissions

All under `/api/ontologies/:id/doctor`. No new permission: reads need `ontologies:read`, the other routes need `ontologies:write`.

| Route | Permission |
|-------|------------|
| `GET /doctor` | `ontologies:read` |
| `POST /doctor/runs` | `ontologies:write` |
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

`GET /doctor` returns `nextRunAt`, the earlier of `nextQuickAt` and `nextFullAt` of the schedule. Each is the next time of its schedule, or the next tick when the check-up is due now, or `null` when it is not scheduled (Doctor, schedule or switch off, ontology not `ready`, benchmark ontology, tier not available). `emailAvailable` is `false` and `emailEnabled` is only stored: no email is sent yet.

`startedBy` of a run is the person who started it (`{ id, name }`), or `{ id: null, name: "Schedule" }` for a scheduled run. It is `null` for another automatic run (`trigger` says which) and once the person was deleted.

| Error | Status | When |
|-------|--------|------|
| `TIER_NOT_AVAILABLE` | 400 | `tier: "full"` |
| `DOCTOR_DISABLED` | 403 | `ontologyDoctor.enabled` is off |
| not found | 404 | Unknown ontology, run of that ontology, or finding of that run; acknowledging a finding that is not in the latest completed run |
| `ONTOLOGY_BUILDING` | 409 | Start while the ontology is `creating` |
| `DOCTOR_RUNNING` | 409 | Start while a run is live |
| `DOCTOR_NOT_LIVE` | 409 | Cancel of an ended run |
| `DOCTOR_NOT_COMPLETED` | 409 | Export of a run that is live, failed or was cancelled |
| `TOO_MANY_REQUESTS` | 429 | More than 20 exports by one user in a minute; `Retry-After` says when to try again |

## 13. Audit and observability

| Action | Meta |
|--------|------|
| `ontology.doctor_run_started` | `runId`, `tier`, `trigger` |
| `ontology.doctor_run_completed` | `runId`, `verdict`, `counts`, `durationMs` |
| `ontology.doctor_finding_acknowledged` | `fingerprint`, `code`, `days` |
| `ontology.doctor_schedule_changed` | the four switches, `changed` (names of those that changed); no row when nothing changed |
| `ontology.doctor_exported` | `runId`, `format`, `findingCount` |

The target is the ontology; the actor is who started the run, who made the change that triggered it, who downloaded the export, who acknowledged the finding, or nobody for a scheduled run. Removing an acknowledgement is logged, not audited. A failed or cancelled run has no second audit row.

A run has a span `ontology.doctor.run` and one `ontology.doctor.<stage>` span per stage except `saving` (ids, tier, trigger, layer status, counts, duration). One log line at the start and one at the end.

## 14. Export

`GET /doctor/runs/:runId/export` sends a completed run as an attachment named `ontology-doctor-<ontology-slug>-<date>.json` or `.md` (the UTC date the run finished). The code is `doctor-export.ts` (pure) and `doctor-export.service.ts`. A run without a result cannot be exported (409): its file would read as "no problems".

**JSON** (`format=json`, the default) is the raw document `knecta.doctor.report/v1`, described by [`schemas/doctor-report-v1.schema.json`](schemas/doctor-report-v1.schema.json). It holds every finding of the run, folded ones included with their `causedBy`, the worst first. `counts` covers only the findings that are not folded and not acknowledged.

**Acknowledged findings** (section 9). The export of the latest completed run says what the page says at the moment of the download: `verdict`, `counts` and `openFindings` are judged with the acknowledgements in force (section 8), and an acknowledged finding is still in the file, with `acknowledged: { until }`. An older run is exported as it was recorded, with `acknowledged: null`. So two exports of one run can differ.

**Markdown** (`format=md`) is written from that document only. It has the verdict, the counts, the layers, and the findings by their first business concept, each with the findings folded under it. Acknowledged findings follow under a heading of their own; when no other problem is left and everything was examined, the headline is "No open problems", never "No problems found". The sentences are in `finding-text.ts`, a server copy of the web's `findingText.ts`: change both together. Names are escaped, so they never act as markup.

**Safe to share by construction.** Every part is copied through an allow-list in `doctor-export.ts`:

| Part | What is exported |
|------|------------------|
| Finding | The fields in the schema. A finding whose code this version does not know is left out and counted in `omittedFindings` |
| `evidence` | The keys listed for the finding's code. `reason` only when it is a known code; a type name only when it is a plain one (not an enum with its values); not the validator messages of `model_rule_broken` |
| `treatment` | The known actions with the parameters listed for each |
| Layer `notes` | The codes of section 3 and `full_results_stale` |
| Verified queries | The id, never the question |
| `acknowledged` | `{ until }`, never the person |

A new finding field, evidence key, reason, note or parameter is not exported until it is added there. The treatment is the stored one for every reader: the grant template of `grant_read_access` keeps its `<role>` placeholder, and a statement that names another role is left out. The export does not say who started the run or who acknowledged a finding.

**Versions.** Within v1 a field, code, evidence key, action or parameter may be added, and the schema file is updated in the same change. A reader must ignore what it does not know. Removing or renaming a field, or changing what it means, needs `knecta.doctor.report/v2` with its own schema file.

## 15. Known limits

- A change made within 5 minutes after a triggered check-up, or while one runs, is not checked until the next scheduled or manual check-up. A model edit followed at once by a rebuild is such a case.
- The limit of 2 scheduled runs is per API process.
- A cancel handled by another API process during the `saving` stage, or by the same one after the last check before commit, answers 202 and the run still completes.
- The start-up sweep marks every live run, so with several API processes a restart of one also ends the runs of the others.
- On engines other than PostgreSQL a table the login may not read can be reported as removed (`existenceConfirmed: false`).
- A stage that does not watch the abort signal is left behind after a cancel or timeout; it can no longer write.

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

1. **Verdict card**: Healthy, Needs attention or Needs treatment; a headline and sentence built from the counts and the number of affected concepts; the last check-up (when, what started it, tier, duration); the next check-up when the API gives `nextRunAt` (see [Schedule on the tab](#schedule-on-the-tab)). With `ontologies:write` and the Doctor on: **Run check-up**, and **Full examination**, which is disabled with a tooltip until the full examination exists (`doctorFeatures.ts`).
2. **What was examined**: four cards in order (Source warehouse, Semantic model, Business ontology, Verified queries), each with its status, the number checked and any notes (`code` or `code:<count>`, written as sentences). A layer the run says nothing about reads "Not examined". The counts per severity are the layer's `openFindings`: open findings that no other finding explains. A layer with problems and none of those reads "Affected", "Explained by another layer, or acknowledged." For a run without `openFindings` the counts are tallied from the findings once all are loaded without a filter; until then such a layer reads "Findings".
3. **Findings**, with the filters All, Breaking, Degraded, Inconclusive and Info, each with its count.
4. A closing note that the Doctor diagnoses and recommends and changes nothing.

A run with no finding but a layer only partly examined reads "Needs attention", "Some things could not be checked", and the empty finding list points to "What was examined". It is never called healthy.

### Grouping, paging and finding text

Findings are grouped by business concept, with the concept's domain beside the name. A finding of several concepts is shown once, under its first, and names the others ("Also touches"). Groups keep the order of their worst finding; "Whole ontology" is last. The list loads 50 at a time; **Show more** adds the next page, so a group can grow. The severity filter is applied by the API.

A card shows the severity (`StatusChip`), the layer, a title, one sentence, "Affects" as counts, how many findings it explains (not listed), the date of the full examination for a carried result, and the recommended treatment with at most one button. All wording is in `findingText.ts`, built from codes, names and counts. Of the evidence only named keys are read.

### One finding

`?section=doctor&finding=<id>`, with `&run=<id>` for an earlier check-up, which the page then says. "Back to the diagnosis" keeps the severity filter. An id the check-up does not have shows an empty state.

From top to bottom (`DoctorFindingDetail.tsx`):

1. **Header**: severity, concepts, domain, layer, first seen, the title, the question of a verified query, and the date of the full examination for a carried result.
2. **What changed in the source** (`sourceChanges` in `findingImpact.ts`), for warehouse findings about tables and columns: what is removed, changed, new or not readable. A possible rename is a suggestion. When none was looked for, the finding's sentence stands there.
3. **What it affects, layer by layer** (`impactOf`): the elements of `affects`, each linked to its screen, with the findings this one explains on their rows. Lists start with 20 entries.
4. **Recommended treatment** (`treatmentSteps.ts`): numbered steps from the action to the check-up that confirms it, then **Other options**.
5. On the latest check-up, the acknowledgement card ([History and acknowledging](#history-and-acknowledging)).

**Permissions.** The page needs `ontologies:read`. Links to model elements need `semantic_models:read`; without it the names stay as text. Each step needs the permission of its action (table below) and otherwise says who can do it. A grant statement is copied, not shown; only the `<role>` template is shown, when the clipboard is unavailable.

**When a finding is treated.** Finding ids change with every run. When a new check-up ends while the page is open, the page looks for the same `fingerprint`. If it is there, the page shows it and says so. If not, `retested.ts` decides what may be said. "The treatment worked, or another finding explains it now." needs all of these:

- a full examination, for a code that only a full examination tests;
- the finding's layer is `ok` or `issues`, with no inconclusive finding, and for those codes no `examination_incomplete` in any layer;
- no layer note. Two notes count only for some codes: `types_not_compared` for `column_type_changed`, and `full_results_stale` for full-examination codes.

Otherwise the page says that it is not confirmed as treated, and which check-up confirms it.

### States

| State | What the tab shows |
|---|---|
| Never run | "No check-up yet", with **Run check-up** for `ontologies:write` |
| Running | A progress card: stage, done of total (a moving bar when unknown), **Cancel** for `ontologies:write`. Run and action buttons wait. The diagnosis of an earlier run stays below |
| Newest run failed | An error banner with the reason and code, and **Run again**; the diagnosis of the run before it stays below |
| Doctor switched off | A notice; no run buttons. The last diagnosis, if there is one, stays readable |
| Load error | An error banner with a retry |
| Start or cancel refused | A closable error banner |

While a run is live the state is read every 2 seconds, each read after the one before has ended, until the run ends or the page is left. A failed poll keeps what is on screen.

### History and acknowledging

**History** (`view=history`, `page`): the "Check-ups" table, newest first, 50 per page, with When, Type (Quick check-up or Full examination), Started by, Breaking, Degraded, Unknown, Result and Duration (hidden on narrower screens). On a phone each check-up is a card. A run that did not complete shows a dash for its counts, and its status as the result. The note under the list reads: “Unknown” counts what could not be checked; it is never counted as healthy. The latest check-up leaves out acknowledged findings. An older one is shown as it was recorded. With no run it says "No check-up yet".

**A past check-up** (`run=<id>`, opened from its row; the latest and a running one open the diagnosis): a banner, "You are viewing a past check-up. It is shown as it was recorded; the ontology may have changed since.", with **Go to the latest**. It has no run, acknowledge or treatment action buttons (run a check-up, rebuild, refresh stored values); links to where a treatment is made stay. It shows no next check-up. **Export report** stays, because exporting only reads, and exports that check-up. A run that did not finish says "This check-up did not finish", and one that was removed by retention "This check-up is no longer kept".

**Marks.** A finding shows **New** when the check-up before it did not have it, and "Acknowledged until <date>" while an acknowledgement is in force.

**The acknowledged group.** Acknowledged findings leave the list and sit under it in a closed group, "Acknowledged · <count>", with the line "Known and waiting. They do not count in the verdict until their date." They are read when it is opened. When nothing else is left, the list says "No open findings".

**Acknowledge and snooze.** On the page of a finding of the latest check-up, with `ontologies:write`, a card "Not now?" has **Acknowledge and snooze**. The dialog, "Acknowledge this finding?", offers "Snooze for" 1, 7 (default), 14 or 30 days. The card of an acknowledged finding says until when and has **Remove acknowledgement**. A finding that another one explains has no card unless it is already acknowledged.

**The verdict card.** When only acknowledged findings remain and everything was checked, it reads "No open problems". When something could not be checked it reads "Some things could not be checked" and says the rest is unknown.

### Treatment actions

`treatmentLinks.ts` turns a treatment into one link, page action or copied text. The Doctor changes nothing: each target keeps its own confirmation and permission.

| Treatment | Button | Goes to | Needs |
|---|---|---|---|
| `remap_field` | See impact and treatment (on the finding's page: Open the field) | `?section=doctor&finding=<id>`, and from there the field in the Datasets tab, until the remap dialog exists (OD.16) | none; `semantic_models:write` on the finding's page |
| `remove_field`, `edit_field` | Open the field | `/semantic-models/:m/datasets?dataset=&field=` | `semantic_models:write` |
| `remove_dataset` | Open the dataset | `/semantic-models/:m/datasets?dataset=` | `semantic_models:write` |
| `edit_metric` | Edit &lt;metric&gt; | `/semantic-models/:m/metrics?element=<key>` | `semantic_models:write` |
| `edit_model` | Edit the semantic model | `/semantic-models/:m/yaml` | `semantic_models:write` |
| `regenerate_datasets` | Regenerate &lt;datasets&gt; | `/semantic-models/:m/datasets?regenerate=<dataset>` | `semantic_models:generate` |
| `add_tables` | Add the new table(s) | `/semantic-models/:m?addTables=<schema.table>`, or `?changes=1` for more than 20 | `semantic_models:generate` |
| `review_relationship` | Review relationship | `/semantic-models/:m/relationships?element=<key>` | `semantic_models:write` |
| `open_model_validation` | Open the semantic model | `/semantic-models/:m` | `semantic_models:write` |
| `open_concept_mapping` | Open concept mapping | `/ontologies/:id?concept=<name>&tab=data` | `ontologies:write` |
| `edit_verified_query` | Edit verified query | `?section=verified&query=<id>&edit=1` | `ontologies:write` |
| `revalidate_verified_query` | Open verified query | `?section=verified&query=<id>` | `ontologies:write` |
| `rebuild_ontology` | Rebuild ontology | the page's rebuild, with its confirmation | `ontologies:write` |
| `refresh_value_index` | Refresh stored values | starts the value index refresh | `ontologies:write` |
| `rerun_checkup` | Run check-up | starts a quick check-up | `ontologies:write` |
| `grant_read_access` | Copy the grant statement (or: Copy the request) | the clipboard; the text is shown if the clipboard is unavailable | none |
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
| Quick check-up, every day at the set time | The next time |
| Full examination, every week at the set day and time | The next time. While the tier is not available: that the choice is kept and applies later |
| Quick check-up after a model edit, an import or a rebuild | none |
| Email administrators when a breaking finding appears | While `emailAvailable` is `false`: "Email is not configured on this deployment", and the switch is disabled |

A switch saves when it is changed, sending all four, and goes back if the save fails. The times cannot be changed here.

**Next time.** "Next: tomorrow at 00:00 (06:00 UTC)." There is none while the switch or the Doctor is off. When the switch is on and the API gives no time, the row says that scheduled check-ups are off in Administration, the ontology is not ready, or it belongs to a benchmark.

**Times.** A time is written in the reader's time zone with the UTC time in brackets, and a weekly day follows the reader's time zone ("every Saturday at 20:00 (Sunday 02:00 UTC)"). When the reader's clock is at UTC, only the UTC time is written.

**Who may.** Reading needs `ontologies:read`. Without `ontologies:write` the switches are disabled and a line says so. While the Doctor is off, a notice says no check-up starts and the choices are kept. A link "Open the settings" is shown with `system_settings:read`.

**Next check-up on the verdict.** The verdict card shows "Next check-up <when>" in the reader's time zone as a link to this section, and nothing when `nextRunAt` is `null`.

### Administration page

Administration → **Ontology Doctor** (`/admin/settings/ontology-doctor`, `OntologyDoctorSettingsForm.tsx`). Opening it needs `system_settings:read`, saving `system_settings:write`. It edits the `ontologyDoctor` block of system settings, one **Save Changes** button for all of it:

- **Ontology Doctor:** allow check-ups, suggest a rename for a missing column.
- **Schedule:** scheduled check-ups, the quick check-up time, the full examination day and time. All are entered in UTC, with "For you: ..." in local time under each time field.
- **Limits and history:** the quick check-up time limit and the check-ups kept per ontology.
- **Full examination:** its time limit, warehouse checks at once, most relationships, metrics and verified queries, and the share of rows without a match to report. While the tier is not available the section says so.

A number out of range is marked and blocks saving.

### Permissions

Reading and exporting need `ontologies:read`; running, cancelling, acknowledging and changing the schedule need `ontologies:write`. A reader without it sees the whole diagnosis and the history, and no run or acknowledge button.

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
| `ontology-doctor-schedule` | The schedule, in a time zone behind UTC | desktop, phone; light, dark |
| `ontology-doctor-schedule-readonly` | The schedule for a reader, the Doctor switched off | desktop, phone; dark |
| `admin-ontology-doctor` | The administration page | desktop, phone; light, dark |
