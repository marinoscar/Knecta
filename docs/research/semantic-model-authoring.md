# Semantic model authoring: add and edit datasets, relationships and metrics

**Date:** 2026-12-23. **Status:** design record of epic [#618](https://github.com/marinoscar/knecta/issues/618). Nothing here is built yet. Every route in section 5 is **planned**.

**Status note (2026-12-24).** Epic #618 has since been merged ([#633](https://github.com/marinoscar/knecta/pull/633)). The status line above and the text below are kept as written; how the product behaves is in [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md).

This is the reference for child issues [#619](https://github.com/marinoscar/knecta/issues/619) to [#626](https://github.com/marinoscar/knecta/issues/626). It is complete on its own: build from it. How the product behaves today is in [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md). Where an issue or a mock differs from this document, this document wins. Section 12 lists the points decided while it was written.

**Several connections.** A model reads one or more sources (connection and database), and a dataset belongs to one of them: [semantic-models-across-connections.md](semantic-models-across-connections.md), binding where the two differ. `tables/available` and `elements/from-table` take `sourceKey`, or `connectionId` and `database`; `POST elements` and `elements/check` take the same as `datasetSource` for a dataset. Every check runs on the connection of its dataset.

**Mocks:** [gallery](../ux/mocks/semantic-model-authoring/README.md), nine screens in the dark theme. The data in them is invented.

| # | Mock | Issue |
|---|---|---|
| 01 | [Add dataset: "From a table" or "By hand"](../ux/mocks/semantic-model-authoring/01-add-dataset-choice.png) | #623 |
| 02 | [Table picker](../ux/mocks/semantic-model-authoring/02-table-picker.png) | #623 |
| 03 | [Dataset editor, Form tab](../ux/mocks/semantic-model-authoring/03-dataset-editor-form.png) | #623 |
| 04 | [Dataset editor, YAML tab with a schema problem](../ux/mocks/semantic-model-authoring/04-dataset-editor-yaml.png) | #623 |
| 05 | [Relationship editor, check passed](../ux/mocks/semantic-model-authoring/05-relationship-editor-passed.png) | #624 |
| 06 | [Relationship editor, check failed, with AI candidates](../ux/mocks/semantic-model-authoring/06-relationship-editor-failed.png) | #624 |
| 07 | [Metric editor, AI draft and check](../ux/mocks/semantic-model-authoring/07-metric-editor-ai-draft.png) | #625 |
| 08 | [Metric editor on a phone](../ux/mocks/semantic-model-authoring/08-phone-metric-editor.png) | #625 |
| 09 | [Dataset editor, relationships of a new dataset](../ux/mocks/semantic-model-authoring/09-dataset-editor-relationships.png) | #623 |

## 1. Background

The semantic model is an Ossie 0.1.1 document in `semantic_models.model`. Review state lives beside it in `semantic_model_elements`, one row per dataset, field, relationship and metric.

**What a person can do today**

| Task | Today |
|---|---|
| Add one element | No route and no screen. The document gains elements only by `PATCH /:id` with the whole model, an import, a regeneration run, or accepting a rejected proposal |
| Add a table | Only through the AI pipeline (`POST /:id/runs`, scope `new_tables`). `buildDataset` needs the AI answer |
| Edit a dataset | Display name, description, synonyms, instructions. Not name, source or keys. No YAML view |
| Edit a field | Most properties, with a YAML tab. No add or remove |
| Edit a relationship | Column pairs and cardinality. Not name, `from` or `to` |
| Edit a metric | Name, formula, description, question, synonyms. YAML is read-only |
| AI suggestions | Synonyms and descriptions of stored datasets and fields. Relationships and metrics answer 400 `SUGGESTIONS_NOT_SUPPORTED` |

**Code to reuse** (under `apps/api/src/semantic-models/` unless noted)

| Code | Use |
|---|---|
| `elements/element-document.ts`: `insertElement`, `removeElement`, `referencesTo` | Put a fragment into a clone of the document. `replaceElementFragment` is not used to replace (section 5.2) |
| `elements/semantic-model-elements.service.ts`: `checkForStore`, `requireModelVersion`, `parseModelVersion` | Validate before a write, `If-Match` |
| `elements/element-sync.ts`: `syncElements` | Keep the review rows in step with the document |
| `elements/relationship-recheck.ts`: `proposalFromFragment`; `agent/relationships/prove-relationship.ts`: `proveRelationship` | Prove a candidate relationship |
| `elements/metric-recheck.ts`: `metricProposalFromFragment`, `metricCheckContext`, `otherFormulas`; `agent/metrics/metric-checks.ts`: `checkMetric`, `createValidatedMetricDryRunner` | Check a candidate metric |
| `catalog/catalog-listing.ts`, `discovery/discovery.service.ts` | Read tables, columns, keys, comments |
| `suggestions/` | Rate limiter, structured call, trace and audit pattern |
| Web: `YamlDocumentEditor`, `fragmentProblems` (`review/ossieProblems.ts`), `SuggestButton`, `SuggestionPanel` | YAML tab, problem marks, suggestions |

## 2. Decisions

The nine decisions of the epic, and the addition of 2026-12-23.

1. **An element a person adds starts like a generated one.** Origin `user`, review status `needs_review`, check `not_checked`. No new status.
2. **A save is refused when the fragment breaks the Ossie 0.1.1 schema or Knecta's structural rules.** A relationship that fails its proof, or a metric that fails its checks, can be saved. It stays "Needs review". A relationship whose proof **failed** cannot be accepted (new code `RELATIONSHIP_NOT_PROVEN`), nor can a metric that failed its dry run (`METRIC_DOES_NOT_RUN`, today). `inconclusive` can be accepted.
3. **AI only fills the form.** The draft route stores nothing. Code checks every draft.
4. **Adding a table by hand needs no model call.** The dataset comes from the catalog.
5. **Metrics are added at model level only.** The 0.1.1 dataset has no `metrics` key.
6. **Every write needs `If-Match`** with the model version, and calls `announceModelChange` after its transaction.
7. **Warehouse access stays read-only.** Logs and audit rows hold ids, kinds, keys, codes and counts. Prompts and responses go to `llm_traces`.
8. **The Data Agent does not change.** No answer benchmark applies. No MCP tool creates or edits an element.
9. **Removing an element stays as it is:** reject, then "Delete rejected".

**Addition: relationships while adding a dataset.** The dataset editor has a Relationships section with three sources.

| Source | How | Chip |
|---|---|---|
| Declared foreign keys | Returned by `from-table`, from the catalog, no AI, listed ticked | Database key |
| AI discovery | `elements/draft` with `datasetFragment`; the person ticks candidates | AI |
| By hand | The relationship form, one side fixed to the new dataset | By hand |

The dataset and the ticked relationships are saved in **one write**, all or nothing. At most 20 relationships. Each starts `needs_review` / `not_checked`. Check proves each one before the save.

**Out of scope:** changes to the generation pipeline, a new review status, dataset-level metrics, bulk creation, changing the connection or database of a source or of a stored dataset. A model can get a new source by [adding a table of another connection](semantic-models-across-connections.md).

## 3. The editor pattern

One pattern for datasets, relationships and metrics.

| Part | Behaviour |
|---|---|
| Form tab and YAML tab | Two views of one draft. A change in one is in the other. YAML is the Ossie fragment; Knecta values sit in `custom_extensions` |
| AI button | Fills the form only. Shows "Drafted by AI" until the person edits. Hidden without an LLM provider |
| Check | Calls `POST elements/check`. Schema problems are marked on YAML lines and form fields. Warnings are shown and do not block. Writes nothing |
| Save | Off while the draft has schema or rule problems. The element stays "Needs review" |
| Save and accept | On only after a check that passed on the **current** draft |

- A change to the draft clears the check result.
- Leaving with unsaved changes asks for confirmation.
- 409 `MODEL_VERSION_STALE` and 422 are handled as in the review dialogs today.
- Write controls are hidden without `semantic_models:write`. The API stays the authority.
- Below `sm`, dialogs are full-screen and touch targets are at least 44 px.

**Where the form's texts are stored.** The 0.1.1 relationship and metric refuse unknown keys (`additionalProperties: false`). Both allow `ai_context` and `custom_extensions`.

| Form label | Element | Stored as |
|---|---|---|
| Description | relationship | `ai_context.instructions`, the note the review list already reads. The 0.1.1 relationship has no `description` key. A string `ai_context` or an older `notes` key is replaced by `instructions`; other keys of the object stay |
| Display name | metric | Knecta extension value `label`, in the format `setKnectaValues` writes (`agent/osi/knecta-extensions.ts`), as the dataset label is. The 0.1.1 metric has no display name key |
| Description | metric, dataset, field | `description` |

`summarizeFragment` reads `fragment.label` for every kind but a dataset. It must read a metric's label with `knectaValue`, so that list rows show it.

**Fields in the dataset editor.** For a new dataset (not stored), fields are added and removed freely. For a stored dataset, fields are added and changed, not removed: removing a stored field is "Reject" in the review list (decision 9 of section 2). A stored field is renamed through its own field editor (`PUT` on the field), not through the dataset.

**Save sequence.** Create and replace run no warehouse statement. The client then calls in order, each with the `modelVersion` of the previous answer:

1. `POST elements` or `PUT elements/:elementId`.
2. `POST elements/:elementId/recheck` (existing), for each relationship or metric written, so the row holds the result.
3. For "Save and accept":
   - relationship or metric: `PATCH elements/:elementId` `{ reviewStatus: "accepted" }` (existing);
   - new dataset: one `POST elements/bulk` `{ action: "accept", ids }` (existing, at most 1,000 ids) with the ids of the dataset, its fields and the relationships whose check **passed**.

A relationship whose check failed or was `inconclusive` stays "Needs review". A person may still accept an inconclusive one by hand, as today.

Example: Mariana Gutiérrez adds `returns` from its table, keeps its foreign key to `orders`, and presses Save. She gets one dataset, its fields and one relationship, all "Needs review".

## 4. States of an element added by hand

| Moment | Origin | Review status | Check status |
|---|---|---|---|
| After `POST elements` | `user` | `needs_review` | `not_checked` |
| After Check in the editor | no change (nothing stored) | no change | no change |
| After `recheck` of a relationship or metric | `user` | no change | `passed`, `failed` or `inconclusive`, with reason and evidence |
| After Accept | `user` | `accepted` | no change |
| After an edit of its join or formula | no change | no change | back to `not_checked` |

- **Check** never changes a review decision. `recheck` also writes the proof result into the relationship's Knecta extension, or stores the portable metric formula. It raises `modelVersion`.
- **Accept** changes only the review status. It is refused with 409 `RELATIONSHIP_NOT_PROVEN` (new) or 409 `METRIC_DOES_NOT_RUN` (today). A bulk accept by filter leaves such rows out.
- **Datasets and fields** have no stored check. `recheck` does not take them. Their rows stay `not_checked`, and can be accepted.
- A dataset and each of its fields are separate rows. Accepting the dataset row does not accept the field rows, so "Save and accept" uses the bulk accept (section 3).

**Creating over a rejected key.** A rejected element keeps its row. When `POST elements` creates an element with the same kind and key, the row is reset: origin `user`, review status `needs_review`, check `not_checked`, evidence `{}`, reason code null, `proposal` cleared, the edited flag, decision and run cleared. The reconcile alone does not do this (`applyReconcilePlan` only returns a rejected row to `needs_review`), so the create service must.

For a dataset, the same reset applies to every field row the new fragment holds. This includes a row that left the model with its rejected dataset and still reads `accepted`. A field row of that dataset that is not in the new fragment and has no stored `proposal` is deleted: nothing could restore it.

## 5. Routes (all new or widened)

All are under `/api/semantic-models/:id` and need `semantic_models:write`.

| Route | Does | Writes | `If-Match` | Rate limit per user | Audit event |
|---|---|---|---|---|---|
| `POST elements` | Create one element from a fragment | model | required | none | `semantic_model.element_created` |
| `PUT elements/:elementId` | Replace one element, rename included | model (not on `dryRun`) | required | none | `semantic_model.element_replaced` (none on `dryRun`) |
| `POST elements/check` | Check a candidate | nothing | optional, 409 when stale | 30 per minute | `semantic_model.candidate_checked` |
| `GET tables/available` | Tables not in the model | nothing | none | 60 per minute | none (a read) |
| `POST elements/from-table` | Dataset fragment from the catalog | nothing | none | 60 per minute | none (a read) |
| `POST elements/draft` | AI draft | nothing | none | 20 per minute | `semantic_model.draft_requested` |
| `POST elements/:elementId/suggestions` (widened) | Suggestions, now also for relationships and metrics | nothing | none | 30 per minute (today) | `semantic_model.suggestions_requested` |

**Errors common to the routes**

| Status and code | When |
|---|---|
| 400 | Invalid body or query |
| 400 `INVALID_IF_MATCH` | `If-Match` cannot be read |
| 404 | Model or element not found |
| 409 `MODEL_EMPTY` | The model has no document |
| 409 `MODEL_VERSION_STALE` | `If-Match` is not the current version (`details.modelVersion`) |
| 428 `PRECONDITION_REQUIRED` | `If-Match` required and absent |
| 429 `TOO_MANY_REQUESTS` | Over a rate limit (`details.retryAfterSeconds`) |

### 5.1 `POST elements`

Request:

```json
{
  "kind": "dataset",
  "fragment": { "name": "returns", "source": "shop.public.returns", "fields": [] },
  "relationships": []
}
```

| Member | Rules |
|---|---|
| `kind` | `dataset`, `field`, `relationship`, `metric` |
| `dataset` | Required for `field`. Refused for `metric` |
| `fragment` | The Ossie object of the element. A dataset's fragment holds its fields |
| `relationships` | Only with `kind: dataset`. At most 20 fragments. Each names the new dataset as `from` or `to`; the other side is a dataset of the model |

(The `fields` list above is shortened. A dataset needs at least one field.)

Response **201**:

```json
{ "modelVersion": 8, "element": {}, "fields": [], "relationships": [] }
```

`element` is the created element. `fields` and `relationships` are present only for a dataset: its field elements and the relationship elements created with it, each with its id, so the client can recheck and accept them.

| Status and code | When |
|---|---|
| 400 `METRIC_SCOPE_NOT_SUPPORTED` | `dataset` sent with `kind: metric` |
| 404 `DATASET_NOT_FOUND` | The dataset of a field is not in the model |
| 409 `ELEMENT_EXISTS` | The name is taken, or a dataset's `source` is already in the model |
| 422 `MODEL_INVALID` | Knecta's structural rules fail |
| 422 `OSSIE_SCHEMA_INVALID` | The Ossie schema check fails |

One transaction: store the document, raise the version, `syncElements` with origin `user`. A dataset creates its field rows. A key that exists as a rejected element is reset (section 4).

**Problem shape of both 422 codes**

```json
{ "details": { "problems": [ { "pointer": "/fields/2/name", "message": "duplicate field name", "code": "structural" } ], "documentProblems": [], "fatalIssues": [] } }
```

- `pointer` is a JSON pointer **inside the fragment**. A problem of a relationship sent with a dataset starts with `/relationships/<i>`. Problems elsewhere in the document are in `documentProblems`, with document pointers. `code` is optional.
- The backend adds a document JSON pointer to every issue of `validateAndFixModel` (`agent/validation/structural-validator.ts`). The addition is additive: `fatalIssues` stays a list of strings.
- `MODEL_INVALID` keeps `details.fatalIssues` for existing clients.
- The web's `problemsOf` and `fragmentProblems` (`review/ossieProblems.ts`) concatenate `fatalIssues` and `problems` today. They must use `problems` when it is present, and `fatalIssues` only when it is not, or each problem shows twice.

### 5.2 `PUT elements/:elementId`

Request: `{ "fragment": {}, "dryRun": false }`.

Response **200**:

```json
{ "modelVersion": 9, "element": {}, "dependents": [ { "kind": "metric", "key": "return_rate", "change": "check_reset", "needsEdit": false } ] }
```

With `dryRun: true`, `modelVersion` is the current one and nothing is written.

| `change` | Meaning |
|---|---|
| `rewritten` | A reference in the dependent was rewritten; its check stays |
| `check_reset` | Its check goes back to `not_checked` (rewritten or not) |
| `none` | Nothing was changed; `needsEdit` is true |

**Replacing.** A new pure function in `elements/element-document.ts` replaces the element with the fragment and **takes the name from the fragment**. `replaceElementFragment` stays as it is for its callers: it keeps the current name and, for a dataset, the current fields. The new function keeps a dataset's display-only domain values (`copyKnectaDisplayOnly`).

**Fields in a dataset `PUT`.** The fragment may change dataset properties, change fields and add fields. Fields are matched by name. A stored field missing from the fragment (a renamed one counts as missing) is refused with 422 `FIELDS_REMOVED`, with `details.fields` naming them.

**References**

| Change | Effect |
|---|---|
| Dataset rename | `from` and `to` of relationships are rewritten |
| Field rename | `primary_key`, `unique_keys` and relationship columns are rewritten |
| Metric formulas | Rewritten only when the reference is unambiguous, else listed with `needsEdit: true` |
| Join or formula | Check goes back to `not_checked`. Review status is kept |
| Business concept mappings, verified queries | Not rewritten and not listed |

**Keeping the row.** `PUT` passes the reconcile (`syncElements`, `planReconcile`) a rename hint `{ elementId, newKey }`, with `markEdits: true`. The row, its id and its review status are kept even when the source, expression or join change in the same write. The service passes one hint for each row whose key changes: the element, and the field rows of a renamed dataset. A hinted rename gets the same marks as a change under the same key: edited, `joinEdited` when the join changed and `formulaEdited` when the formula changed. Today's rename path sets `formulaEdited` for metrics but never `joinEdited`.

Errors: as `POST elements`, plus `FIELDS_REMOVED` and the common errors.

### 5.3 `POST elements/check`

Request:

```json
{ "kind": "relationship", "fragment": {}, "elementId": null, "datasetFragment": null, "dataset": null, "run": true }
```

| Member | Rules |
|---|---|
| `kind`, `fragment` | As for create |
| `dataset` | The dataset of a field |
| `elementId` | Set when the draft replaces a stored element |
| `datasetFragment` | With `kind: relationship`: a dataset that is not stored yet, used as one side |
| `run` | Default true. `false`: no warehouse statement, `check` is null |

Response **200**:

```json
{
  "valid": true,
  "problems": [],
  "documentProblems": [],
  "warnings": [ { "code": "plain_aggregate", "message": "" } ],
  "check": { "status": "passed", "reasonCode": null, "evidence": {} }
}
```

- Schema and rule problems are a 200 with `valid: false`, not a 422. Pointers are as in section 5.1.
- When `valid` is false, no statement runs and `check` is null.
- `kind: field`: the check looks for the field's column on the source table. `evidence` holds the column name and its catalog type.
- `kind: metric` with `elementId`: the duplicate check leaves out the stored metric itself (`otherFormulas(doc, key, …)`).
- `warnings` hold `plain_aggregate` (metric) and `rows_without_match` (relationship, with `count`). A warning does not change the check status.
- `evidence` holds counts, names, types and codes only.
- A check that cannot run is `inconclusive`, never `passed`.
- Audit: ids, kind, status, reason code.

### 5.4 `GET tables/available`

Query: `?schema=&q=&page=&pageSize=`. 50 per page, at most 100. `schema` defaults to the first schema the model uses.

Response **200**: `{ schemas: [{ name, inModel }], schema, items: [{ schema, table, type, rowCountEstimate? }], total }`.

- A table is left out when its lower-case `schema.table` is in the model (`schemaTableOf`).
- 503 `CATALOG_UNAVAILABLE` when the catalog cannot be read.
- A connection type without discovery answers 400, as discovery does.
- 429 `TOO_MANY_REQUESTS` over 60 requests per user per minute. Not audited.

### 5.5 `POST elements/from-table`

Request: `{ "table": "public.returns" }`. Response **200**: `{ fragment, warnings, relationships: [{ fragment, source: "foreign_key" }] }`. No model call. No row is sampled. Limit: 60 per user per minute. Not audited.

| Fragment part | Source |
|---|---|
| `name` | Table name; a schema prefix when taken |
| `source` | `database.schema.table` |
| `fields` | One per column: `expression`, Knecta `data_type`, time flag for date and timestamp types |
| `primary_key`, `unique_keys` | Catalog |
| Descriptions | Table and column comments |
| `relationships` | Declared foreign keys in both directions, only where the other table is a dataset of the model and every column is a field |

- An unreadable foreign-key catalog gives an empty list and a warning.
- `buildDataset` is refactored so the AI answer is optional. Generation output stays byte-identical.
- Table comments and unique keys come from `getTableComment` and `listUniqueConstraints`, as profiling reads them. `listColumns` has neither.
- `listForeignKeys` reads the keys that **start** in one schema. Incoming keys need a read of each schema of the model.

| Status and code | When |
|---|---|
| 404 `TABLE_NOT_FOUND` | No such table |
| 409 `TABLE_IN_MODEL` | The table is already a dataset |
| 503 `CATALOG_UNAVAILABLE` | The catalog cannot be read |

### 5.6 `POST elements/draft`

Request:

```json
{
  "kind": "metric",
  "fragment": {},
  "elementId": null,
  "request": "Share of orders that were returned",
  "from": null,
  "to": null,
  "dataset": null,
  "datasetFragment": null,
  "exclude": [],
  "mode": "grounded",
  "context": null
}
```

| Member | Rules |
|---|---|
| `kind` | `dataset`, `relationship`, `metric`. No `field` |
| `fragment` | The current form state, may be partial |
| `request` | The person's sentence, at most 1,000 characters. Required for a new metric |
| `from`, `to` | Relationship: both give one draft |
| `dataset` | Relationship: up to 5 candidates that touch it. Metric: narrows the draft |
| `datasetFragment` | An unsaved dataset: up to 5 candidates between it and the model |
| `exclude` | Relationship fragments already in the editor |
| `mode` | `grounded` (default) or `creative` |
| `context` | Replaces the saved generation context for this request only |

Response **200**: `{ drafts: [{ fragment, reason }], dropped: [{ what, reason }], contextUsed, traceId }`.

- Phases: `describe`, `relationships`, `metrics` of `agentConfigs.semanticModel`. Creative adds 0.4 to the temperature, capped at 1.
- Traces go to `llm_traces` with `semantic_model_id`.
- No warehouse statement runs. The client calls `elements/check`.
- A relationship draft has its own prompt builder under `drafts/prompts/`. It is given the two datasets' fields, keys and data types, and their stored profiles when they exist (an unsaved or hand-made dataset has none). Generation prompts stay byte-identical.
- Sample values of columns that match `dataAgent.valueIndex.denyPatterns` are left out, as in suggestions.

| Status and code | When |
|---|---|
| 409 `LLM_NOT_CONFIGURED` | No LLM provider |
| 502 `DRAFT_FAILED` | The model call failed |
| 502 `DRAFT_INVALID_RESPONSE` | The answer could not be read |

### 5.7 Widened `suggestions`

`POST elements/:elementId/suggestions` keeps its request and response. New targets:

| Kind | `synonyms` | `description` |
|---|---|---|
| dataset, field | today | today |
| relationship | no | new: written to `ai_context.instructions` |
| metric | new | new |

Errors stay: 400 `SUGGESTIONS_NOT_SUPPORTED` for any other pair, 409 `ELEMENT_NOT_IN_MODEL`, 502 `SUGGESTIONS_FAILED` or `SUGGESTIONS_INVALID_RESPONSE`.

## 6. What the check runs

Every kind first: splice the fragment into a clone of the stored document, then `checkForStore` (structural rules, then the Ossie 0.1.1 schema).

**Structural rules a hand-written fragment meets most**

| Kind | Rule |
|---|---|
| Dataset | `name`, `source`, at least one field. `primary_key` names fields |
| Field | Unique `name` in its dataset |
| Relationship | Unique `name`; `from` and `to` are datasets; column lists of equal length that name fields |
| Metric | Unique `name`; an `expression` with `dialects` |

The validator also repairs some things (for example it adds a missing `ai_context` and fixes the letter case of a column). The stored fragment can differ from the one sent.

**Then, per kind**

| Kind | Check | Result |
|---|---|---|
| Dataset | `source` exists on the connection; every non-computed field names a column | `SOURCE_NOT_FOUND`, `COLUMN_NOT_FOUND`; unreadable catalog is `inconclusive` |
| Field | Its column exists on the source table; the catalog type is reported | as above |
| Relationship | `proposalFromFragment`, then `proveRelationship` | see below |
| Metric | `metricProposalFromFragment`, `metricCheckContext`, `checkMetric` with the validated dry runner | see below |

For an unsaved dataset (`datasetFragment`), a `source` that is not on the connection makes the proof `inconclusive`.

**Relationship proof** (SQL built in code, read-only, 60 s per statement)

| Step | Failure or doubt |
|---|---|
| Columns are fields | `failed`: `column_missing` |
| Target uniqueness (declared by `primary_key`, else counted) | `inconclusive`: `target_not_unique` |
| Join probe, with a text cast when types differ | `failed`: `join_empty` |
| Containment of distinct values, below 0.5 | `failed`: `low_containment` |
| Better than decoy columns by 0.2 | `failed`: `no_better_than_chance`; `inconclusive`: `no_decoy_columns` |
| Dense integer keys without other support | `inconclusive`: `dense_integer_keys` |
| Empty table or a statement that cannot run | `inconclusive`: `no_rows`, `timeout`, `permission_denied`, `unsupported_engine`, `query_failed` |

The proof is the one generation uses, unchanged. Only `join_empty`, `low_containment` (under 0.5 of the distinct values found) and `no_better_than_chance` fail a relationship. Containment counts distinct values, not rows.

Rows without a match (`evidence.orphanRows`) never fail the proof. On a passed check they are shown as a warning, for example "1,204 rows without a match". A failed containment is worded by distinct values, for example "Only 38% of the ids found". `semanticModel.proveRelationships.enabled` governs generation only, not a person's check.

**Metric checks**, in order; the first failure gives the reason code

| Check | Reason code |
|---|---|
| Parses | `parse_error` |
| Columns exist | `column_missing` |
| Join path declared | `no_join_path` |
| No sum or average of a key | `aggregates_key` |
| No sum or average of a code | `aggregates_code` |
| Not a plain single-column aggregate | `plain_aggregate` (a warning for a person's metric) |
| Not a duplicate formula | `duplicate` |
| Dry run, read-only, one row, no value returned | `dry_run_failed`, `returns_null` |

The dry run obeys `semanticModel.metrics.dryRun.enabled`. Off, timed out or without permission, it is `inconclusive`.

The eight checks are those of `METRIC_CHECKS` in `agent/metrics/metric-checks.ts`: `parses`, `columns_exist`, `join_path`, `not_key`, `not_code`, `not_plain_aggregate`, `not_duplicate`, `dry_run`. The web shows all eight by name. Mock 07 shows five as an illustration.

**A metric written or edited by a person** is one in `POST elements` or `elements/check`, or a `recheck` of a row with origin `user` or the edited flag. For it, a failing `not_plain_aggregate` is a warning:

- `evidence.checks.not_plain_aggregate` is `warning` (a new outcome), `plain_aggregate` is never the reason code, and the dry run still runs. Today `checkMetric` stops at the first failed check, so it needs an option for this.
- The key and code rules and every other check still fail the metric.
- The web must show `warning`. Its metric evidence reader treats an unknown outcome as "Not checked" today.

Generation is unchanged.

## 7. What the AI may and may not fill

| Kind | May fill | May not |
|---|---|---|
| Dataset | Description, display name, synonyms, instructions of the dataset and its fields | `name`, `source`, keys, expressions, data types, adding or removing a field |
| Relationship | Name, ends, column pairs, cardinality, a reason | A dataset or column that the model (or `datasetFragment`) lacks; a copy of an existing or excluded relationship |
| Metric | Name, formula, description, business question, synonyms | A dataset or column the model lacks |

Rules enforced by code, for every draft and suggestion:

- A draft that names a missing dataset, field or column goes to `dropped`, never to `drafts`.
- Sample values of deny-pattern columns (`dataAgent.valueIndex.denyPatterns`) are never sent.
- A taken name gets a suffix.
- A draft is never stored and never accepted by the AI. A person presses Save.
- An AI result is not a check. It stays "Not checked" until Check runs.
- Sample values follow `semanticModel.profiling.maxSampleValues`. With no stored values, none is sent. The warehouse is not queried to draft.

## 8. Privacy and security

- **Never log or audit** a formula, description, prompt, synonym, the person's sentence, the context, SQL, a warehouse error or a data value. Audit meta holds ids, kinds, keys, codes and counts.
- **Prompts and responses** are stored only in `llm_traces`. Treat them as sensitive.
- **Warehouse access is read-only.** The proof goes through `runRelationshipProof`; the dry run goes through `runValidatedQuery`. Add no other path.
- **No values** in any check or draft response. Proof evidence is counts and ratios. A dry run returns no result.
- **No MCP tool** creates or edits an element. An architecture test forbids imports of the create and replace service from `mcp/` and `data-agent/`.
- A test proves that audit rows and logs hold no formula, description or value.

## 9. Web

| Issue | Screens |
|---|---|
| #623 | Add dataset (two ways), table picker, dataset editor with fields and Relationships section, `?addDataset=1`, "Add without AI" in the schema drift dialog |
| #624 | Relationship editor, replaces `RelationshipEditDialog` |
| #625 | Metric editor, replaces `MetricEditDialog` |

New client functions go in `services/semanticModelAuthoring.ts`. Each screen is added to `scripts/ux-screens/web.mjs` (headful Chromium under `xvfb-run -a`). Follow [UX-DESIGN-SYSTEM.md](../UX-DESIGN-SYSTEM.md).

## 10. Order of work

SMA.1 (this record) → SMA.2 (create, replace, check) → SMA.3 (tables, from-table) and SMA.4 (drafts) → SMA.5, SMA.6, SMA.7 (web) → SMA.8 (docs, screenshots, end-to-end test).

## 11. Tests and documentation

**Tests** must cover, besides the routes and their error codes: the reset on creating over a rejected key (fields included); `FIELDS_REMOVED`; a rename together with a source or join change keeping the row id and review status; the `plain_aggregate` warning in `check` and `recheck` with generation unchanged; byte-identical generation prompts and output; no formula, description or value in audit rows and logs.

**Docs** to update as the routes land: `docs/specs/SEMANTIC-MODELS.md`, `docs/API.md`, `AGENTS.md` (endpoint list), and in SMA.8 a guide `docs/guides/SEMANTIC-MODEL-AUTHORING.md`.

## 12. Decisions on points found while writing

| # | Point | Decision |
|---|---|---|
| 1 | The 0.1.1 relationship has no `description`, the metric no display name | Relationship: `ai_context.instructions`, labelled "Description". Metric: Knecta extension value `label` (section 3) |
| 2 | Mocks failed a relationship for rows without a match | The proof is unchanged. Such rows are a warning on a passed check (section 6) |
| 3 | `replaceElementFragment` keeps the name and a dataset's fields | A new replace function takes the name from the fragment. A dataset `PUT` never removes a field: 422 `FIELDS_REMOVED` (section 5.2) |
| 4 | A rename with a source, expression or join change read as delete plus add | `PUT` passes a rename hint `{ elementId, newKey }`; `markEdits` is true (section 5.2) |
| 5 | A reused rejected key kept its old origin, check and evidence | The row is reset (section 4) |
| 6 | A person's `SUM(orders.amount)` failed `plain_aggregate` | A warning for a person's metric. All eight checks are shown (section 6) |
| 7 | Structural issues had no pointer | The validator adds a JSON pointer per issue; `details.problems`, `fatalIssues` kept (section 5.1) |
| 8 | `POST elements` returned one element | It also returns `fields` and `relationships` for a dataset (section 5.1) |
| 9 | "Save and accept" of a dataset was undefined | One bulk accept of the dataset, its fields and the passed relationships (section 3) |
| 10 | `PUT` had no response shape | `{ modelVersion, element, dependents }`, with `dryRun` (section 5.2) |
| 11 | Field check and edited-metric check were not described | Field: its column and catalog type. Metric: the duplicate check leaves itself out (section 5.3) |
| 12 | No error codes for a failed draft | 502 `DRAFT_FAILED`, `DRAFT_INVALID_RESPONSE` (section 5.6) |
| 13 | A new dataset has no profile for the relationships prompt | The relationship draft has its own prompt builder (section 5.6) |
| 14 | Sample values of deny-pattern columns | Left out of drafts (section 5.6) |
| 15 | Rate limits and audit of four routes | The two reads: 60 per user per minute, not audited. Create and replace: no limit, audited (section 5) |
