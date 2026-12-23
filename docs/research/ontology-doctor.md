# Ontology Doctor: design record

This is the design record behind Ontology Doctor (epic [#565](https://github.com/marinoscar/knecta/issues/565)). It keeps the reason for the feature, what Knecta has today, the decisions and the target design. It is a record, not a specification: the text describes Knecta before the feature. What was built is in [ONTOLOGY-DOCTOR.md](../specs/ONTOLOGY-DOCTOR.md). It follows the shape of [data-agent-deep-research.md](data-agent-deep-research.md) and [semantic-model-quality.md](semantic-model-quality.md).

**Status:** built with epic #565. Owner decisions are marked **(owner)**.

**What each date and commit refers to**

| Item | Reference |
|---|---|
| Research and decisions | 2026-12-23 |
| Knecta code read | commit `15d3355`. A static read: nothing was run. |
| Epic | #565 `[EPIC OD] Ontology Doctor`. This record is issue OD.1. |
| Other products | patterns only (section 4). No product is named. |
| Mocks | `docs/ux/mocks/ontology-doctor/` (section 7). The content is invented. |

## 1. Summary

- **What:** a feature that examines an ontology and everything beneath it (source warehouse → semantic model → business ontology → verified queries), reports what is broken, shows what each problem affects, and recommends the fix.
- **Name (owner):** Ontology Doctor. It checks more than the ontology, but the ontology is Knecta's core feature and the place a business user looks, so the Doctor is launched from the ontology.
- **Why:** a change in a source system (a dropped or renamed column, a changed type, a removed table) silently breaks the semantic model and the ontology. Today both still show "ready" and the user finds out when a question fails.
- **How:** an orchestrator over checks Knecta mostly has already, plus the missing parts: one report, impact analysis, recommendations, history, schedule, export.
- **It never changes anything.** It diagnoses and recommends. A person applies each treatment; a new check-up confirms it.

## 2. Why this matters

- Knecta promises "never fabricate; say cannot answer and why". A silent source change breaks that promise: the answer fails with a raw SQL error, or worse, a join that no longer proves returns fewer rows with no caveat.
- The owner called it a must (2026-12-23): "something could change on the source system that could cause the ontology and semantics to fail and we need to be able to report to the user what are those issues and recommendations on how to fix".
- The chain is long: warehouse column → field → relationship and metric → concept mapping → verified query → answer. Nobody can follow it by hand on an ontology with thousands of elements.
- Existing signals stop one layer too early: "ontology out of date" compares the ontology with the stored model, never with the warehouse; concept mapping status compares with the stored model; `spec_valid` says nothing about the warehouse.

## 3. What Knecta has today (static read of the code at commit 15d3355)

Paths in this table are under `apps/api/src/`.

| Capability | Where | Checks | Limits |
|---|---|---|---|
| Schema drift | `semantic-models/regeneration/regeneration.service.ts` (`drift`, `GET /api/semantic-models/:id/drift`), pure `computeSchemaDrift` in `semantic-models/regeneration/schema-drift.ts` | New and removed tables, new and removed columns, changed types | On demand only, not stored, not audited. Computed-expression fields only counted. Fields with no stored type not compared. A rename shows as one removed plus one new column. Nullability and keys not compared. |
| Ossie schema and Knecta rules | `semantic-models/interchange/semantic-model-interchange.service.ts` (`POST /api/semantic-models/:id/validate`), `semantic-models/agent/validation/structural-validator.ts` (`validateAndFixModel`), `semantic-models/agent/osi/ossie-schema-validator.ts` | Ossie 0.1.1 JSON schema; unique names, keys and relationship columns name real fields, metrics have an expression | Only the Ossie result is stored (`spec_valid`, `spec_problems`). The live part (`checkSources`) checks tables only, never columns. Metric expressions are not resolved. |
| Relationship proof and recheck | `semantic-models/agent/relationships/prove-relationship.ts` (`proveRelationship`), `semantic-models/elements/relationship-recheck.service.ts` (`POST .../elements/:elementId/recheck`) | Target uniqueness, join probe, containment and orphan rows, decoy comparison | One relationship per call. The recheck writes: it raises the model version and may rewrite the document. A column missing from the warehouse shows as `query_failed`, not `column_missing`. It trusts a primary key declared in the model. |
| Metric checks | `semantic-models/agent/metrics/metric-checks.ts` (`checkMetricStatic`, `checkMetrics`, `createValidatedMetricDryRunner`) | Static checks and a dry run | Only called by the generation graph's `check_metrics` node (`semantic-models/agent/nodes/check-metrics.ts`). No recheck after generation. An edited metric appears to keep its old `passed` status: `semantic-models/elements/element-sync.ts` resets the check status only for an edited join. |
| Element check state | table `semantic_model_elements` (`check_status`, `reason_code`, `evidence`) | Latest result per element | Latest only, no history. |
| Ontology rebuild | `ontologies/ontologies.service.ts` (`rebuild`, `POST /api/ontologies/:id/rebuild`) | Re-validates active verified queries (`revalidateForOntology`), reports concepts whose mapped dataset or field disappeared (`afterRebuild` in `ontologies/business/business-seed.service.ts`, which calls `findMappingGaps` in `business-seed.ts`) | Result in the response only. The web shows the disabled-query count, not the mapping gaps. |
| Ontology out of date | `ontologies.source_model_hash` vs `hashSemanticModel(model)` (`isOutOfDate` in `home/home.service.ts`) | Model edited after the last build | Model vs ontology only, never warehouse vs model. |
| Concept mapping status | `ontologies/business/mapping-status.ts` (`deriveStatus`), `ontologies/business/business-validator.ts` (`unknown_mapping_target` with a closest-name suggestion) | Mapping targets exist in the stored model | Against the stored model, not the warehouse. A missing dataset or field is a warning. |
| Verified query validation | `ontologies/verified-queries/verified-queries.service.ts` (`validate`, `revalidateForOntology`, `runValidation`) | Read-only validator plus warehouse EXPLAIN | **Disables the query on any error, including a connection failure.** One at a time, bulk only through rebuild. |
| Value index status | `ontologies/value-index/value-index.service.ts` | Per field: indexed or reason skipped | `stats_failed` and `values_failed` are indirect hints of a missing column. |
| Home attention | `home/home.service.ts`, `home/dto/home-summary.dto.ts` | Five kinds: `no_llm_provider`, `semantic_model_run_failed`, `ontology_failed`, `ontology_out_of_date`, `draft_concepts` | None for drift, failed checks, mapping gaps or disabled verified queries. |
| Scheduler | `@nestjs/schedule` in `app.module.ts`; best template `data-agent/diagnostics/trace-retention.task.ts` (overlap guard in `trace-retention.service.ts`) | Fixed cron jobs | No queue. Overlap guard is per process. No per-ontology schedule. |
| Notifications | `notifications/` (console, email, SMS channels) | - | `notify()` has no callers. |
| Live catalog reads per engine | `connections/drivers/`, called through `discovery/discovery.service.ts` | `listTables`, `listColumns`, `validateQuery` exist on PostgreSQL, Snowflake and the data lake drivers (S3, Azure Blob) | The MySQL, SQL Server and Databricks driver files have no `listTables`, `listColumns` or `validateQuery`, and `getDiscoveryDriver` throws for them. The Doctor reports these engines as inconclusive, never healthy. |

### Gaps

1. No unified report and no single severity scale.
2. No impact analysis from a changed table or column to dependent fields, relationships, metrics, concepts, verified queries.
3. No warehouse-to-ontology link.
4. No bulk recheck of relationships; no recheck of metrics at all.
5. No read-only verified-query sweep.
6. No per-issue recommendation.
7. No stored history, no "new since the last check".
8. No schedule, no trigger after a model change.
9. No alert: no home attention kind, notifications unused.
10. No export.
11. No Neo4j vs PostgreSQL content check.
12. The Data Agent does not know about drift.

### Traps the design avoids

1. Verified-query validation disables on any error. A scheduled run during a warehouse outage would disable every active query. The Doctor calls the dry run directly, classifies transient errors as inconclusive, and never disables.
2. Relationship recheck writes to the model. The Doctor calls `proveRelationship` and saves nothing on the model.
3. A dropped column makes the proof fail with `query_failed`. The Doctor runs the catalog check first and folds such failures under the root cause.
4. A dry run a driver cannot perform returns `skipped`. The Doctor reports "not checked", never "passed".
5. A proof per relationship costs several counting queries. Hence two tiers.

## 4. What products in this market do (patterns only; no product is named in Knecta documents)

| Pattern | Takeaway |
|---|---|
| Semantic layers validate at three levels: parse, semantic, then "data platform" checks that confirm the physical objects exist; runnable in CI | Knecta has the first two; the warehouse level must reach columns |
| BI platforms validate dependent content: every saved artifact that references something that no longer exists is flagged, with a replace or remove action per error | The model for impact analysis and per-issue fixes; verified queries and concept mappings are Knecta's "content" |
| Ontology platforms classify schema changes as breaking and block saving until a migration is chosen; they put health checks on backing datasets | Classify changes; treat a rename as a guided migration |
| Data contract and observability practice: additive changes are compatible; drops, renames and narrowed types are breaking; missing lineage is "uncertain", never "safe" | The severity scale; inconclusive is never a pass (already a Knecta rule) |
| Analyst agents use verified queries as a regression set after a change | Knecta has this through benchmarks on `ontology:<id>` suites; the Doctor links to it |
| Some tools return the missing column plus replayable fix operations | Recommendations are actions with parameters, not only prose |
| Statistical drift (same name and type, different meaning) is discussed but noisy | Deferred |

No product in the set covers the whole chain from warehouse to semantic model to business ontology to approved queries in one report. That is where Knecta differentiates.

## 5. Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | Name: **Ontology Doctor** (owner). UI vocabulary: check-up (quick tier), full examination (deep tier), diagnosis (report), finding, recommended treatment | A known metaphor: run it, get a diagnosis, get a prescription |
| D2 | Launched from the ontology: a **Doctor** tab on the ontology page. Warehouse and semantic model are layers 1 and 2 of the examination (owner: "the core feature we have is the Ontology") | The ontology is what a business user sees |
| D3 | Findings are grouped by **business concept**, with "Whole ontology" for the rest | The ontology view represents the business, not the database |
| D4 | The Doctor **never writes** to a semantic model, an ontology, a concept, a mapping or a verified query, and never disables a verified query | Trap 1 and 2; trust |
| D5 | **Two tiers.** Quick check-up: catalog reads and stored state, no query on warehouse data. Full examination: also proves relationships and dry-runs metrics and verified queries, read-only | Cost |
| D6 | **Four severities:** `breaking`, `degraded`, `inconclusive`, `info`. Something that could not be checked is never healthy | Existing Knecta rule "nothing fails silently" |
| D7 | **Impact analysis is the core.** One root finding per cause; dependents are listed under it, not as separate findings | A report of 40 symptoms hides 3 causes |
| D8 | **Recommendations are built in code**, deterministic, no model call | Repeatable, free, testable |
| D9 | **History is kept** (owner). Every check-up is stored; a finding carries when it was first seen | "New since yesterday" and audit |
| D10 | **Schedule** (owner): daily quick check-up, optional weekly full examination, check-up after a model edit, import or rebuild | Proactive |
| D11 | **Export to JSON and Markdown** (owner: "to enable to share with AI agents or others"). JSON has a version and stable codes; it holds names, codes and counts only | Agents act on codes, not prose |
| D12 | History, Schedule and Export are a **visible section bar** inside the Doctor tab (owner: the first mock hid them as small links) | Findability |
| D13 | Permissions: read with `ontologies:read`; run, schedule and acknowledge with `ontologies:write`. No new permission | Same people who maintain the ontology |
| D14 | No MCP tool in this epic | Undecided; see open decisions |
| D15 | A quick check-up carries the last full examination's findings while the model is unchanged | Otherwise a daily quick run would appear to clear the weekly findings |

## 6. Design

### 6.1 Layers examined, in order

1. **Source warehouse**: the live catalog of the model's connection.
2. **Semantic model**: datasets, fields, relationships, metrics.
3. **Business ontology**: build state, concepts, concept mappings, projection.
4. **Verified queries**.

Each layer gets a status in the run: `ok`, `issues`, `inconclusive` or `skipped`, with counts of what was checked.

### 6.2 Finding

```ts
interface DoctorFinding {
  id: string;
  fingerprint: string;          // sha256(code + '|' + subjectKey), stable across runs
  code: DoctorFindingCode;      // table below
  severity: 'breaking' | 'degraded' | 'inconclusive' | 'info';
  layer: 'warehouse' | 'semantic_model' | 'business_ontology' | 'verified_queries';
  subject: { kind: 'table'|'column'|'dataset'|'field'|'relationship'|'metric'|'concept'|'verified_query'|'ontology'; key: string; dataset?: string; field?: string; source?: string };
  concepts: string[];           // business concepts the finding belongs to, for grouping; [] = whole ontology
  causedBy: string | null;      // fingerprint of the root finding that explains this one (folded)
  carriedFromRunId: string | null;      // the full run a quick check-up carried this from (6.4.1)
  carriedFromCheckedAt: string | null;  // date of that full run
  affects: { fields: Ref[]; relationships: Ref[]; metrics: Ref[]; concepts: Ref[]; verifiedQueries: Ref[]; valueIndexFields: Ref[] };
  evidence: Record<string, number | string | boolean>;   // counts, type names, reason codes; never a data value
  treatment: { action: TreatmentAction; params: Record<string, string | string[]>; alternatives: { action: TreatmentAction; params: Record<string,string|string[]> }[] };
  firstSeenAt: string;
  acknowledged: { until: string; byUserId: string } | null;
}
```

A `Ref` is `{ kind, key, name }`. A verified query is referenced by id; its question text is resolved at read time for a caller with `ontologies:read` and is never stored in a finding, logged, audited or exported.

### 6.3 Finding codes

Quick check-up:

| Code | Layer | Severity | Raised when | Default treatment |
|---|---|---|---|---|
| `table_removed` | warehouse | breaking | A dataset's source table is not in the catalog | `open_concept_mapping` when a concept maps to it, else `regenerate_datasets` or `remove_dataset` |
| `column_removed` | warehouse | breaking | A field's source column is not in the catalog | `remap_field` when one rename candidate exists, else `remove_field` |
| `column_type_changed` | warehouse | breaking when incompatible, info when compatible, degraded when unknown | Live type differs from the field's stored type | `regenerate_datasets` |
| `table_unreadable` | warehouse | inconclusive | Catalog read failed for a table (`permission_denied`, `discovery_failed`) | `grant_read_access` or `rerun_checkup` |
| `catalog_unsupported_engine` | warehouse | inconclusive | The connection's driver has no catalog read | `none` |
| `connection_unavailable` | warehouse | inconclusive | The connection cannot be opened | `test_connection` |
| `new_table` | warehouse | info | A table exists in a schema the model uses and is not in the model | `add_tables` |
| `new_column` | warehouse | info | A column exists on a model table and is not a field (not shown when it is a rename candidate of a `column_removed`) | `regenerate_datasets` |
| `model_schema_invalid` | semantic_model | degraded | The stored model fails the Ossie schema | `open_model_validation` |
| `model_rule_broken` | semantic_model | breaking | A structural rule fails: a relationship or key names a field that is not in the model | `edit_model` |
| `metric_unresolved` | semantic_model | breaking | A metric expression references a dataset or field that is not in the model | `edit_metric` |
| `computed_field_unresolved` | semantic_model | breaking | A computed field's expression references a missing column | `edit_field` |
| `relationship_check_failed` | semantic_model | degraded | The element's stored `check_status` is `failed` | `review_relationship` |
| `metric_check_failed` | semantic_model | degraded | The element's stored `check_status` is `failed` | `edit_metric` |
| `ontology_not_ready` | business_ontology | breaking | Ontology status is `failed` | `rebuild_ontology` |
| `ontology_out_of_date` | business_ontology | degraded | `source_model_hash` differs from the model's hash | `rebuild_ontology` |
| `concept_mapping_broken` | business_ontology | breaking | A concept mapping names a dataset or field that is not in the model (`findMappingGaps`, `deriveStatus` reasons `unknown_dataset`, `unknown_field`) | `open_concept_mapping` |
| `projection_stale` | business_ontology | degraded | The business projection's stale flag is set (`ontology_business_models.projection_stale`) | `rebuild_ontology` |
| `verified_query_will_fail` | verified_queries | breaking | Static analysis of the stored SQL finds a table or column the catalog no longer has | `edit_verified_query` |
| `verified_query_disabled` | verified_queries | info | A query is disabled with a stored validation error | `revalidate_verified_query` |
| `value_index_field_failed` | business_ontology | info | A value-index field has `stats_failed` or `values_failed` | `refresh_value_index` |

The engine is checked first: `getDiscoveryDriver` in `apps/api/src/connections/drivers/index.ts` throws for MySQL, SQL Server and Databricks, so these engines give `catalog_unsupported_engine` and not `table_unreadable`.

Full examination adds:

| Code | Layer | Severity | Raised when | Default treatment |
|---|---|---|---|---|
| `relationship_proof_failed` | semantic_model | breaking for `join_empty`; degraded for `target_not_unique`, `low_containment`, `no_better_than_chance` | The proof ran now and failed | `review_relationship` |
| `relationship_orphan_rows` | semantic_model | degraded | The proof passes, and the share of rows on the from side with no match on the to side is at or above `ontologyDoctor.full.orphanWarnPercent`. Evidence holds the orphan count, the row count and the percentage | `review_relationship` |
| `relationship_proof_inconclusive` | semantic_model | inconclusive | `timeout`, `permission_denied`, `unsupported_engine`, `query_failed` with no root cause | `rerun_checkup` |
| `metric_dry_run_failed` | semantic_model | breaking | The metric's dry run fails on the warehouse | `edit_metric` |
| `metric_dry_run_inconclusive` | semantic_model | inconclusive | Dry run skipped or a transient error | `rerun_checkup` |
| `verified_query_dry_run_failed` | verified_queries | breaking | The dry run fails with a non-transient error | `edit_verified_query` |
| `verified_query_dry_run_inconclusive` | verified_queries | inconclusive | Transient error or `skipped` | `rerun_checkup` |
| `graph_out_of_sync` | business_ontology | degraded | Node or relationship counts in Neo4j differ from PostgreSQL (issue OD.18) | `rebuild_ontology` |

### 6.4 Impact analysis and folding

- A **dependency index** is built in code for one ontology: column → field → relationships, metrics, computed fields → concept mappings → verified queries and value-index fields.
- A root finding (for example `column_removed`) gets its dependents in `affects`.
- Any other finding whose subject is in the `affects` of a breaking root finding gets `causedBy` and is **folded**: it is shown under the root, not counted and not listed on its own.
- Counts, the verdict and the tab badge use unfolded, unacknowledged findings.

#### 6.4.1 Findings carried from the last full examination

- A quick check-up cannot re-test what only the full examination tests. So it **carries forward** the full-tier findings (the codes of the full-examination table) of the latest completed full run of the same ontology, when the semantic model's hash is the same as at that full run and the finding's subject still exists in the model.
- A carried finding keeps its fingerprint and `first_seen_at`, and gets `carriedFromRunId` and the date of that full run; the web says "Found by the full examination on <date>".
- When the model hash differs, nothing is carried and the semantic model layer gets the note "Full examination results are older than the model: run a full examination".
- A carried finding counts in the verdict and counts like any other. A full run never carries anything: it re-tests.

### 6.5 Type compatibility

`column_type_changed` is classified by a table in code over Knecta's normalised `dataType`: same family and wider (integer to bigint, a longer varchar, varchar to text) is `info`; a change of family (numeric to text, date to text, text to numeric) or a narrower type is `breaking`; an unrecognised pair is `degraded`.

### 6.6 Rename suggestion

On a `column_removed`, the candidates are the columns of the same table that are in the catalog, are not fields of the model and have a compatible type. With exactly one candidate the treatment is `remap_field` to it and the finding says "likely a rename". With several, they are listed as alternatives ordered by name similarity and the default is `remove_field`. It is always a suggestion the user confirms.

### 6.7 Verdict

`needs_treatment` when a breaking finding is open; else `needs_attention` when a degraded or inconclusive finding is open; else `healthy`.

### 6.8 Treatments

| Action | What the web does | Writes through |
|---|---|---|
| `remap_field` | Opens the remap dialog (issue OD.16) | New semantic model route, `semantic_models:write` |
| `remove_field`, `edit_field`, `edit_metric`, `edit_model` | Deep link to the element in the semantic model editor | Existing model routes |
| `regenerate_datasets`, `add_tables` | Opens the existing regenerate dialog with the datasets or tables preselected | `POST /api/semantic-models/:id/runs` |
| `review_relationship` | Deep link to the relationship panel | Existing element routes |
| `rebuild_ontology` | Existing rebuild action | `POST /api/ontologies/:id/rebuild` |
| `open_concept_mapping` | Deep link to the concept's mapping editor | Business routes |
| `edit_verified_query`, `revalidate_verified_query` | Deep link to the verified query | Verified-query routes |
| `refresh_value_index` | Existing refresh action | `POST /api/ontologies/:id/values/refresh` |
| `grant_read_access` | Shows a grant statement template for the engine with a copy button | Nothing |
| `test_connection`, `open_model_validation` | Deep link | Existing routes |
| `rerun_checkup`, `none` | Run button, or nothing | Doctor run route |

The Doctor's own code calls none of the write routes.

### 6.9 Data model (PostgreSQL)

- `ontology_doctor_runs`: id, ontology_id (cascade), tier (`quick`|`full`), trigger (`manual`|`schedule`|`model_change`|`rebuild`), status (`queued`|`running`|`completed`|`failed`|`cancelled`), verdict, counts (JSONB), layers (JSONB), progress (JSONB), error_code, model_version, model_hash, started_by_user_id (set null), created_at, started_at, finished_at, duration_ms. Index (ontology_id, created_at desc). One live run per ontology (partial unique index on ontology_id where status is queued or running).
- `ontology_doctor_findings`: id, run_id (cascade), ontology_id, fingerprint, code, severity, layer, subject (JSONB), concepts (text[]), caused_by, affects (JSONB), evidence (JSONB), treatment (JSONB), first_seen_at, carried_from_run_id (nullable, references `ontology_doctor_runs`, set null), carried_from_checked_at (nullable, kept when that run is deleted). Index (run_id, severity), (ontology_id, fingerprint).
- `ontology_doctor_acknowledgements`: id, ontology_id (cascade), fingerprint, snoozed_until, acknowledged_by_user_id (set null), created_at. Unique (ontology_id, fingerprint).
- `ontology_doctor_schedules`: ontology_id (PK, cascade), quick_enabled (true), full_enabled (false), on_change_enabled (true), email_enabled (false), updated_by_user_id, updated_at. A missing row means the defaults.

### 6.10 API

Paths in this table are relative to `/api/ontologies/:id`.

| Route | Permission | Notes |
|---|---|---|
| `GET /doctor` | `ontologies:read` | Latest completed run (verdict, counts, layers), live run if any, schedule, next run time |
| `POST /doctor/runs` `{ tier }` | `ontologies:write` | 202; 409 `DOCTOR_RUNNING`, `ONTOLOGY_BUILDING`; 403 `DOCTOR_DISABLED`; audited `ontology.doctor_run_started` |
| `GET /doctor/runs` | `ontologies:read` | History, newest first, 50 per page, at most 100 |
| `GET /doctor/runs/:runId` | `ontologies:read` | One run with layers and progress |
| `POST /doctor/runs/:runId/cancel` | `ontologies:write` | 409 `DOCTOR_NOT_LIVE` |
| `GET /doctor/runs/:runId/findings` | `ontologies:read` | Filters `severity`, `layer`, `concept`, `acknowledged`; groups by concept; paged |
| `GET /doctor/runs/:runId/findings/:findingId` | `ontologies:read` | Detail with `affects` resolved to names, folded findings and the treatment |
| `GET /doctor/runs/:runId/export?format=json\|md` | `ontologies:read` | Attachment; 20 per user per minute; audited `ontology.doctor_exported` |
| `PUT /doctor/acknowledgements/:fingerprint` `{ days }` | `ontologies:write` | 1-30 days; audited |
| `DELETE /doctor/acknowledgements/:fingerprint` | `ontologies:write` | 204 |
| `GET /doctor/schedule`, `PUT /doctor/schedule` | read / write | Audited `ontology.doctor_schedule_changed` |

### 6.11 System settings (block `ontologyDoctor`)

`enabled` (true); `schedule.enabled` (true), `schedule.quickTimeUtc` ("06:00"), `schedule.fullWeekday` (0, Sunday), `schedule.fullTimeUtc` ("02:00"); `quick.timeoutSeconds` (120, 30-900); `full.timeoutSeconds` (900, 60-7200), `full.maxRelationships` (200, 1-2000), `full.maxMetrics` (200, 1-2000), `full.maxVerifiedQueries` (200, 1-2000), `full.concurrency` (2, 1-8), `full.orphanWarnPercent` (1, 0.1-50); `retention.runsPerOntology` (200, 10-5000); `renameSuggestion.enabled` (true).

### 6.12 Security, privacy, audit

- Findings, logs, audit rows and exports hold ids, names of tables, columns, datasets, fields, concepts, codes, counts and timings. Never a data value, a question text, SQL, a description or an expression.
- Every warehouse query of the full examination goes through the read-only validator and the existing dry-run helpers.
- Audit events: `ontology.doctor_run_started`, `ontology.doctor_run_completed` (verdict and counts), `ontology.doctor_exported`, `ontology.doctor_finding_acknowledged`, `ontology.doctor_schedule_changed`.
- Architecture test: nothing under `apps/api/src/ontologies/doctor/` imports a write service (`BusinessOntologyService`, the verified-query write methods, the semantic model write service), and no MCP tool reaches the Doctor.

### 6.13 Observability

- One span per run and per layer with ontology id, tier, trigger, counts and duration.
- Structured log line at start and end of a run (ids, counts, timings).

## 7. Screens

These are dark-theme design mocks, not product screenshots. The content is invented (a "Commercial operations" ontology). They were captured at 2x in a headful browser under `xvfb-run`. The mock sources are in [`docs/ux/mocks/ontology-doctor/source/`](../ux/mocks/ontology-doctor/source/). The mock's tab names (Overview, Graph, Concepts) are illustrative: the real ontology page has Graph, Glossary, Verified queries and Review; the Doctor becomes one more tab.

The headings below name the issues each image informs.

**Where a mock and this record differ, the record wins.**

- The JSON sample in mock 3 is shortened. The export format is the one in section 8.

### 7.1 Diagnosis (OD.8)

The section bar (Diagnosis, History, Schedule, Export). The verdict card with Run check-up, Full examination, next check-up and export links. "What was examined" (four layer cards). Findings grouped by business concept, with severity filters. Each finding has severity, layer, what happened, what it affects and a recommended treatment with one action. A note says that the Doctor never changes anything.

![Diagnosis, desktop, dark theme](../ux/mocks/ontology-doctor/01-diagnosis-desktop-dark.png)

### 7.2 One finding: impact and treatment (OD.7, OD.9, OD.11, OD.16, OD.17)

What changed in the source (a removed column and a new one). What it affects, layer by layer: field, relationship, metrics, concept, verified queries and Data Agent behaviour. A numbered treatment plan with other options (not a rename; acknowledge and snooze).

![One finding with impact and treatment, desktop, dark theme](../ux/mocks/ontology-doctor/02-finding-impact-treatment-desktop-dark.png)

### 7.3 History, Schedule and Export (OD.11, OD.12, OD.13, OD.14, OD.15)

The check-up table. The schedule switches. The home attention card. The command line. The export section with the JSON sample.

![History, Schedule and Export, desktop, dark theme](../ux/mocks/ontology-doctor/03-history-schedule-export-desktop-dark.png)

### 7.4 Diagnosis on a phone (OD.8)

390 px wide. Everything stacks. Touch targets are 44 px.

![Diagnosis on a phone, dark theme](../ux/mocks/ontology-doctor/04-diagnosis-phone-dark.png)

## 8. Export format (JSON, `knecta.doctor.report/v1`)

```json
{
  "schema": "knecta.doctor.report/v1",
  "ontology": { "id": "…", "name": "Commercial operations" },
  "run": { "id": "…", "tier": "quick", "trigger": "schedule", "checkedAt": "2026-12-23T06:12:00Z", "durationMs": 41000 },
  "verdict": "needs_treatment",
  "counts": { "breaking": 3, "degraded": 2, "inconclusive": 1, "info": 1 },
  "layers": [ { "layer": "warehouse", "status": "issues", "checked": 212 } ],
  "findings": [
    {
      "id": "…", "fingerprint": "…", "code": "column_removed", "severity": "breaking", "layer": "warehouse",
      "subject": { "kind": "column", "key": "customers.region_code" },
      "concepts": ["Customer"],
      "firstSeenAt": "2026-12-23T06:12:00Z",
      "carriedFromRunId": null,
      "carriedFromCheckedAt": null,
      "affects": { "fields": [ { "key": "customers.region", "name": "Region" } ], "relationships": [], "metrics": [], "concepts": [], "verifiedQueries": [ { "key": "<id>" } ] },
      "evidence": { "renameCandidates": 1 },
      "treatment": { "action": "remap_field", "params": { "dataset": "customers", "field": "region", "toColumn": "sales_region" }, "alternatives": [ { "action": "remove_field", "params": {} } ] }
    }
  ]
}
```

Rules: names, codes and counts only; verified queries by id; a new field may be added within v1, a removed or renamed field needs v2.

## 9. Plan

| Phase | Issues | Result |
|---|---|---|
| 1 Foundation | OD.1 design record; OD.2 tables and settings; OD.3 dependency index; OD.4 quick checks: warehouse and semantic model; OD.5 quick checks: ontology and verified queries; OD.6 run engine, API, audit | A check-up can be run and read through the API |
| 2 Diagnosis | OD.7 treatments; OD.8 Diagnosis screen; OD.9 finding detail | A user sees what broke, what it affects and what to do |
| 3 Full examination | OD.10 read-only proofs and dry runs; OD.19 reset a metric's check status on edit | Proof, not only inference |
| 4 Operate | OD.11 history and acknowledge; OD.12 export; OD.13 schedule and triggers; OD.14 home attention and email; OD.15 CLI | Proactive and shareable |
| 5 Close the loop | OD.16 field remap; OD.17 Data Agent guard; OD.18 graph consistency | Guided fix; the agent explains refusals |
| 6 Proof | OD.20 end-to-end scenario, agent rules, documentation sweep | The capability is proven, not only merged |

## 10. Rules proposed for AGENTS.md ("Ontology Doctor rules", added by OD.20)

- The Doctor reads; it never writes a semantic model, ontology, concept, mapping or verified query, and never disables a verified query.
- A check that cannot run is `inconclusive`, never healthy.
- Recommendations are built in code; no model call anywhere in the Doctor.
- Findings, logs, audit and exports never hold a value, question text, SQL, description or expression.
- Full-examination SQL goes through the read-only validator.
- No MCP tool reaches the Doctor.
- A new finding code is added to the catalogue in `docs/specs/ONTOLOGY-DOCTOR.md` with its severity and treatment.

## 11. Open decisions and out of scope

- **MCP read tool** for the latest diagnosis: recommended as a later phase; not in this epic until the owner decides.
- **A semantic model with no ontology**: not examined in this epic.
- **Statistical drift** (same name and type, different meaning) and **data freshness**: deferred.
- **Automatic fixes**: never; every treatment is applied by a person.
- **Per-ontology schedule times**: times are global settings in this epic; each ontology switches each kind on or off.

## 12. Glossary

Check-up: the quick tier. Full examination: the deep tier. Diagnosis: the report of one run. Finding: one problem with its impact. Root finding: the cause. Folded finding: a symptom shown under its cause. Treatment: the recommended action. Acknowledge: hide a finding from the verdict until a date.
