# Ontology Doctor: technical specification

The Ontology Doctor checks one ontology against its source warehouse, its semantic model, its business ontology and its verified queries, and stores the result as a report. The code is in `apps/api/src/ontologies/doctor/`. The reasons for the design are in the [design record](../research/ontology-doctor.md). The routes are also in [API.md](../API.md#ontology-doctor).

This version has one tier, the **quick check-up** (`quick`). It reads catalogs and stored state and runs no query on warehouse data.

## 1. Rules

- **Reads only.** A check-up writes its own run, its findings and two audit rows; a user's acknowledgement of a finding (section 9) writes one row and one audit row; `PUT /doctor/schedule` writes the switches of an ontology. The Doctor never writes a semantic model, ontology, concept, mapping or verified query, and never disables a verified query. A check-up does not create missing element rows or retry a stale projection.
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
| `business_ontology` | `business_ontology` | Checks the ontology's state, mappings and value index |
| `verified_queries` | `verified_queries` | Compares the tables and columns of active queries with the catalog |
| `saving` | | Folds, fingerprints, judges and stores |

`progress` is `{ stage, done, total }`, where `done` counts finished stages of `total` (7).

**Catalog read.** The schemas listed are those of the model's datasets and those selected by up to 50 of its generation runs, 4 reads at a time, with the same listing code as the drift route. PostgreSQL, Snowflake, S3 and Azure Blob connections have a catalog read; other engines give `catalog_unsupported_engine`. When nothing could be listed, the connection is probed, and a connection that does not open gives `connection_unavailable`. On PostgreSQL an extra existence lookup tells a table or column the login may not read from one that is gone. Without it (other engines, or a failed lookup) a missing table may only lack a grant (`existenceConfirmed: false`). A table that lists no column is treated as unreadable, not as emptied.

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
| `business_ontology` | Concept mappings compared with the model |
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
| `queries_catalog_unread:<n>` | verified_queries | No catalog; active queries not compared | yes |
| `queries_sql_unread:<n>` | verified_queries | Queries whose SQL could not be parsed | yes |
| `queries_not_compared:<n>` | verified_queries | Queries that could only be compared in part | yes |

## 4. Finding catalogue

A finding is `{ id, fingerprint, code, severity, layer, subject, concepts, affects, evidence, causedBy, treatment, firstSeenAt, acknowledged, isNew, ... }`. Severities, worst first: `breaking`, `degraded`, `inconclusive`, `info`.

`subject` is `{ kind, key, dataset?, field?, source? }`. The key is the source string for a table (`<schema>.*` for new tables), `dataset.column` or `dataset.field`, the name of a dataset, relationship or concept, the metric name (`dataset::name` for a dataset metric), the verified query id, or `ontology`.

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

1. Any `breaking`: `needs_treatment`.
2. Otherwise any `degraded` or `inconclusive`: `needs_attention`.
3. Otherwise, when a layer has a gap that no finding reports: `needs_attention`. That is a layer with a note that makes it incomplete (section 3), whatever its status, or an `inconclusive` layer in which no finding, folded and acknowledged ones included, is `inconclusive`. So acknowledging a finding never hides that something else could not be checked.
4. Otherwise: `healthy`.

## 9. Acknowledgements

A user with `ontologies:write` can acknowledge a finding for 1 to 30 days. The acknowledgement belongs to the ontology and the fingerprint, and is in force while `snoozed_until` is in the future.

- **It applies when results are read, to the latest completed run only.** Its findings carry `acknowledged: { until, byUserId }`, and its verdict, `counts`, `affectedConcepts` and `openFindings` are worked out again without them, in every route that returns the run. Once it ends, the finding counts again.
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

### 10.3 Email on a new breaking finding

After a scheduled or triggered run has completed, `DoctorAlertService.announce` (`doctor-alert.service.ts`) sends one notification to each active user with the Admin role through `NotificationsService.notify()`, when all of these hold:

- the ontology's `emailEnabled` is on;
- the email channel of the deployment is enabled (`emailAvailable`);
- the run has a new breaking finding: not folded, not carried, not acknowledged now, and with a fingerprint that the previous completed run does not have.

**No previous completed run** means that every breaking finding is new, so the first check-up of an ontology can send. (`isNew`, section 7, is `false` in that case: it marks a change in a list, while the email tells people who have not been told yet.)

| Field | Content |
|-------|---------|
| `title` | `Ontology Doctor: <ontology> needs treatment` |
| `body` | `New breaking findings: <count> (<codes>)`, each code once |
| `clickUrl` | `<APP_URL>/ontologies/<id>?section=doctor` |
| `module`, `severity` | `ontologies`, `error` |

- **Never twice for one run.** Only the process that completed the run sends, once, after the result is stored. An API that stops in between sends nothing for that run.
- **Never blocks or fails a run.** The run waits at most 10 seconds for the channels, then ends while they go on. An error is logged with ids.
- A manual run sends nothing. A break that a manual run found first is in the previous run of the next scheduled one, so it sends nothing either. The same holds when an acknowledgement ends: the finding counts again, but it is not new.
- `NotificationsService` gives the message to every enabled channel, so the console channel also logs it outside production.

The email channel of this version (`notifications/channels/email.channel.ts`) is not implemented and always disabled. So `emailAvailable` is `false` and no email is sent until a deployment has a working channel; the Doctor adds no mail setting or library.

### 10.4 On the home page

`GET /api/home/summary` shows the attention item `ontology_needs_treatment` to a caller with `ontologies:read` for each `ready` ontology whose latest completed run has the verdict `needs_treatment` now, acknowledged findings left out. `DoctorReadService.needingTreatment(ontologyIds)` answers it with at most four queries for all ontologies. The item replaces `ontology_out_of_date` for the same ontology. There is no item while `ontologyDoctor.enabled` is off, because no check-up can then show that the source was repaired.

## 11. Data

| Table | Holds |
|-------|-------|
| `ontology_doctor_runs` | One row per run: tier, trigger, status, verdict, counts, layers, progress, error code, model version and hash, who started it, times |
| `ontology_doctor_findings` | The findings of completed runs |
| `ontology_doctor_schedules` | The four switches of an ontology, who changed them and when; no row until they are changed |
| `ontology_doctor_acknowledgements` | One row per ontology and fingerprint: end time, who acknowledged it and when |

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
| `PUT /doctor/acknowledgements/:fingerprint` | `ontologies:write` |
| `DELETE /doctor/acknowledgements/:fingerprint` | `ontologies:write` |

`GET /doctor` returns `nextRunAt`, the earlier of `nextQuickAt` and `nextFullAt` of the schedule. Each is the next time of its schedule, or the next tick when the check-up is due now, or `null` when it is not scheduled (Doctor, schedule or switch off, ontology not `ready`, benchmark ontology, tier not available). `emailAvailable` says whether the email channel of the deployment is enabled; when it is `false`, `emailEnabled` is stored and has no effect (section 10.3).

`startedBy` of a run is the person who started it (`{ id, name }`), or `{ id: null, name: "Schedule" }` for a scheduled run. It is `null` for another automatic run (`trigger` says which) and once the person was deleted.

| Error | Status | When |
|-------|--------|------|
| `TIER_NOT_AVAILABLE` | 400 | `tier: "full"` |
| `DOCTOR_DISABLED` | 403 | `ontologyDoctor.enabled` is off |
| not found | 404 | Unknown ontology, run of that ontology, or finding of that run; acknowledging a finding that is not in the latest completed run |
| `ONTOLOGY_BUILDING` | 409 | Start while the ontology is `creating` |
| `DOCTOR_RUNNING` | 409 | Start while a run is live |
| `DOCTOR_NOT_LIVE` | 409 | Cancel of an ended run |

## 13. Audit and observability

| Action | Meta |
|--------|------|
| `ontology.doctor_run_started` | `runId`, `tier`, `trigger` |
| `ontology.doctor_run_completed` | `runId`, `verdict`, `counts`, `durationMs` |
| `ontology.doctor_schedule_changed` | the four switches, `changed` (names of those that changed); no row when nothing changed |
| `ontology.doctor_finding_acknowledged` | `fingerprint`, `code`, `days` |

The target is the ontology; the actor is who started the run, who made the change that triggered it, who acknowledged the finding, or nobody for a scheduled run. Removing an acknowledgement is logged, not audited. A failed or cancelled run has no second audit row.

A run has a span `ontology.doctor.run` and one `ontology.doctor.<stage>` span per stage except `saving` (ids, tier, trigger, layer status, counts, duration). One log line at the start and one at the end.

## 14. Known limits

- A change made within 5 minutes after a triggered check-up, or while one runs, is not checked until the next scheduled or manual check-up. A model edit followed at once by a rebuild is such a case.
- The limit of 2 scheduled runs is per API process.
- A cancel handled by another API process during the `saving` stage, or by the same one after the last check before commit, answers 202 and the run still completes.
- The start-up sweep marks every live run, so with several API processes a restart of one also ends the runs of the others.
- On engines other than PostgreSQL a table the login may not read can be reported as removed (`existenceConfirmed: false`).
- A stage that does not watch the abort signal is left behind after a cancel or timeout; it can no longer write.
