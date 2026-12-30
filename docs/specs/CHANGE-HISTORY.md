# Change history

**Status:** Built. Epic [#1146](https://github.com/marinoscar/knecta/issues/1146), child issues [#1163](https://github.com/marinoscar/knecta/issues/1163) [#1164](https://github.com/marinoscar/knecta/issues/1164) [#1165](https://github.com/marinoscar/knecta/issues/1165) [#1166](https://github.com/marinoscar/knecta/issues/1166) [#1167](https://github.com/marinoscar/knecta/issues/1167) [#1168](https://github.com/marinoscar/knecta/issues/1168) [#1169](https://github.com/marinoscar/knecta/issues/1169) [#1170](https://github.com/marinoscar/knecta/issues/1170) [#1171](https://github.com/marinoscar/knecta/issues/1171) [#1172](https://github.com/marinoscar/knecta/issues/1172) [#1173](https://github.com/marinoscar/knecta/issues/1173) [#1174](https://github.com/marinoscar/knecta/issues/1174) [#1175](https://github.com/marinoscar/knecta/issues/1175) [#1176](https://github.com/marinoscar/knecta/issues/1176) [#1177](https://github.com/marinoscar/knecta/issues/1177) [#1178](https://github.com/marinoscar/knecta/issues/1178) [#1209](https://github.com/marinoscar/knecta/issues/1209). The images are product screenshots with sample data (dark theme). The design mocks they replaced are kept as the design record in [`docs/ux/mocks/change-history`](../ux/mocks/change-history/README.md); where the product differs from them, see [Differences from the mocks](#differences-from-the-mocks). What the build does not do is in [Known limits](#known-limits). The guide for people who use and run Knecta is [`docs/guides/CHANGE-HISTORY.md`](../guides/CHANGE-HISTORY.md).

## What it is for

A semantic model and a business ontology are the core of Knecta: the Data Agent answers from them. Change history lets a person:

- **See who** changed a model or a business ontology, and when.
- **See what** changed, element by element, before and after.
- **Restore** one element, or the whole model or business ontology, to an earlier version.
- **Name** (pin) a version so that it is kept for good.
- **Choose** how long history is kept.

History is never rewritten. A restore adds a new version.

## Words

| Word | Meaning |
|---|---|
| Subject | One semantic model, or the business layer of one ontology. Each has its own history |
| Version | One recorded write of a subject. Its number is the model's `modelVersion`, or the business layer's `version` |
| Change set | The elements a version touched, each with its state before and after (rows of `change_items`) |
| Full copy | The whole state of a subject at one version, compressed (a row of `change_snapshots`) |
| Checkpoint | A version that has a full copy |
| Baseline | The first recorded version of a subject that existed before history: a full copy, no person |
| Element | A dataset, field, relationship, metric, the model root, the domains or a context part; in the business layer a concept, relationship, mapping or the root record |
| Lineage | The id that follows one element through renames, and through removal and return |
| Pin | A name a person gives to a version. A pinned version is never deleted by age |
| Restore | A new write that brings an element or a subject back to the state it had at an earlier version |

## What is versioned

| Versioned | Where it is stored today | Restorable |
|---|---|---|
| The Ossie document of a semantic model (datasets, fields, relationships, metrics, the root keys, custom extensions) | `semantic_models.model` | Yes |
| The review state of its elements (origin, review status, check status, reason code, edited mark, the kept fragment of a rejected element, a waiting regenerated version) | `semantic_model_elements` | Yes |
| Its business domains and dataset assignments | inside the document (Knecta extension) | Yes |
| Its generation context (ordered parts; of a file Knecta read, also its facts) | `semantic_model_context_parts` | Yes, on its own (see below); uploaded files not saved yet are not |
| The business layer of an ontology: root record, concepts, their relationships and mappings, domain assignments | `ontology_business_models`, `ontology_concepts`, `ontology_concept_relationships`, `ontology_concept_mappings` | Yes |

**Not versioned:**

- The Neo4j graph. It is a projection that is rebuilt.
- The value index, chats, answers, verified queries, check-up runs, settings.
- The model's row columns outside the document: `name`, `description`, `status`, counts, `spec_*`.
- The sources of a model (`semantic_model_sources`). Sources are only added by writes, so a restore never has to remove one.
- The status and settings of an ontology (availability switch, build progress).

**The generation context is in scope.** It is text a person wrote that every AI step on the model reads first. A change raises the model version today, and a replace can lose a long text that exists nowhere else. It has no length limit, so its text is stored once per content (see `change_blobs`). A whole-model restore leaves the context as it is. The context is restored from its own history entry. The context is still never logged or audited.

## Findings

What the code did before this feature. Line numbers are those of `main` when this was written; paths are under `apps/api/src/` unless they start otherwise.

| # | Finding | Evidence | Consequence |
|---|---|---|---|
| F1 | `announceModelChange` is the only shared signal of a model change. It runs after commit, carries only the model id and the user, and never fails | `semantic-models/semantic-model-events.ts:26` | It cannot record history: no before state, not in the transaction |
| F2 | Document writes are spread over many transactions, each with its own version bump | `semantic-models/semantic-models.service.ts:277`, `elements/semantic-model-elements.service.ts:1065` (`storeDocument`), `elements/element-authoring.service.ts:230,317`, `elements/field-remap.service.ts:178`, `elements/metric-recheck.service.ts:103`, `elements/relationship-recheck.service.ts:112`, `interchange/semantic-model-interchange.service.ts:271`, `regeneration/persist-regeneration.ts:213`, `context/generation-context.service.ts:130`, `domains/semantic-model-domains.service.ts:275` | One helper must wrap all of them |
| F3 | Three writes create a model | `agent/nodes/persist-model.ts:80`, `interchange/model-from-file.service.ts:167`, `benchmarks/suites/suite-install.service.ts:853` | Each records version 1 with a full copy |
| F4 | Two writes change the stored document **without** raising `modelVersion` | `benchmarks/suites/suite-install.service.ts:554` and `:840`, `semantic-models/utils/backfill-extensions.ts:47` | They must raise it and record, or history is wrong |
| F5 | The suite install creates a model and its element rows outside one transaction | `benchmarks/suites/suite-install.service.ts:853` | Put both in one transaction |
| F6 | `PATCH` without `If-Match` sets `modelVersion` to the value it read plus one, read before the lock | `semantic-models/semantic-models.service.ts:343` | Two writes can take the same number. Use `{ increment: 1 }` and read the version after the lock |
| F7 | Some writes raise the version but change no element content (a recheck with the same outcome, `delete_rejected`) | `elements/metric-recheck.service.ts:103`, `elements/semantic-model-elements.service.ts:821` | A version may have zero changed elements. It is still recorded, so numbers have no holes |
| F8 | Element rows are created lazily for older models | `elements/semantic-model-elements.service.ts:234` (`ensureRows`) | The baseline must run `ensureRows` first |
| F9 | Element rows keep their id through a rename, and lose it when removed and added again | `elements/element-sync.ts:37` | History needs its own lineage id |
| F10 | A rejected element is out of the document; its fragment is kept in `proposal` on its row | `prisma/schema.prisma` (`SemanticModelElement`), `elements/element-document.ts` | The state of an element is fragment plus row |
| F11 | Element content is compared with a stable JSON and Knecta values in one shape | `elements/element-document.ts:116` (`extractElements`) | The history diff reuses it |
| F12 | Domains live in the document but are no element's content and not in the model hash | `domains/semantic-model-domains.service.ts:275` | Domains are an item of their own |
| F13 | All business-layer writes go through one private method and one transaction, which already holds the layer as it was | `ontologies/business/business-ontology.service.ts:822` (`write`), `:907` (`apply`) | One place to record the business layer |
| F14 | A changed concept keeps its id; its relationships and mapping are deleted and inserted again with new ids | `ontologies/business/business-ontology.service.ts:907` | Lineage of a relationship is by concept lineage and name |
| F15 | Domain assign, rename, remove and fill all bump the layer version | `ontologies/business/business-ontology.service.ts:690` and `writeDomains` | Covered by F13 |
| F16 | "Ontology out of date" is a hash comparison | `semantic-models/utils/semantic-model-hash.ts:83` (`isOutOfDate`), `ontologies/ontologies.service.ts:611` | A restore needs nothing extra. The version number a build used is not stored today and must be |
| F17 | Verified queries are validated again only by an ontology rebuild and by their own endpoint | `ontologies/ontologies.service.ts:771` | A restore never changes a verified query itself |
| F18 | Nothing records which verified queries use a metric. Dependencies go through columns and fields | `ontologies/field-dependents.ts:28`, `ontologies/doctor/dependency-index.ts` | Impact is "reads a field the metric reads" |
| F19 | The import routes receive the document text, not a file name | `semantic-models/dto/import-model.dto.ts` | Add an optional `fileName` so history can say which file |
| F20 | Deletions remove rows in batches from fixed lists | `semantic-models/deletion/model-deletion-rows.ts:19`, `ontologies/deletion/deletion-rows.ts:42` | Add the history tables to both |
| F21 | The web tabs of a model are route segments; those of an ontology are `?section=` values | `apps/web/src/pages/SemanticModelDetailPage.tsx:91`, `apps/web/src/pages/OntologyDetailPage.tsx:46` | `history` is added to both lists |

### Open risks

- **A write path added later that skips the helper.** Guarded by an architecture test and by gap detection (`untrackedBefore`, see [Recording](#how-a-version-is-recorded)).
- **Very large models.** A model of thousands of fields is several MB of JSON. Recording reads it twice per write. The scale check measures this ([Limits](#limits)).
- **Renames that change many keys.** A dataset rename changes every field key. History follows row ids (lineage), never keys.
- **A warehouse that does not answer during a restore.** The restore goes on with the check `inconclusive`. It never reports a pass.

## Data model

Four new tables and one new column. Names follow the existing schema style.

```prisma
/// One recorded write of a semantic model or of an ontology's business layer.
model ChangeVersion {
  id                  String   @id @default(uuid()) @db.Uuid
  semanticModelId     String?  @map("semantic_model_id") @db.Uuid
  ontologyId          String?  @map("ontology_id") @db.Uuid
  version             Int
  action              String   @db.VarChar(40)
  actorUserId         String?  @map("actor_user_id") @db.Uuid
  createdAt           DateTime @default(now()) @map("created_at") @db.Timestamptz
  /// Counts per kind and at most 3 element keys; never a description or an expression
  summary             Json     @default("{}")
  itemCount           Int      @default(0) @map("item_count")
  /// sha256 of the stable JSON of the whole state after this version
  stateHash           String   @map("state_hash") @db.VarChar(80)
  /// Order of each list whose members or order changed (lineage ids only; null: the list is gone)
  listOrder           Json?    @map("list_order")
  restoredFromVersion Int?     @map("restored_from_version")
  reason              String?  @db.VarChar(500)
  fileName            String?  @map("file_name") @db.VarChar(200)
  runId               String?  @map("run_id") @db.Uuid
  /// The state before this write was not the state the previous version recorded
  untrackedBefore     Boolean  @default(false) @map("untracked_before")
  /// Too many elements to list them: the two full copies hold the change
  detailOmitted       Boolean  @default(false) @map("detail_omitted")
  beforeImport        Boolean  @default(false) @map("before_import")
  beforeRestore       Boolean  @default(false) @map("before_restore")
  builtOntology       Boolean  @default(false) @map("built_ontology")
  pinName             String?  @map("pin_name") @db.VarChar(120)
  pinnedByUserId      String?  @map("pinned_by_user_id") @db.Uuid
  pinnedAt            DateTime? @map("pinned_at") @db.Timestamptz
  /// Hashes of the change_blobs that items and the full copy of this version name
  blobHashes          String[] @default([]) @map("blob_hashes")

  @@unique([semanticModelId, version])
  @@unique([ontologyId, version])
  @@index([semanticModelId, createdAt(sort: Desc)])
  @@index([ontologyId, createdAt(sort: Desc)])
  @@index([actorUserId])
  @@index([pinnedByUserId])
  @@index([createdAt])
  @@map("change_versions")
}

/// One element touched by a version.
model ChangeItem {
  id              String  @id @default(uuid()) @db.Uuid
  versionId       String  @map("version_id") @db.Uuid
  kind            String  @db.VarChar(30)
  lineageId       String  @map("lineage_id") @db.Uuid
  parentLineageId String? @map("parent_lineage_id") @db.Uuid
  /// Row id of the element at that time; not a foreign key
  elementId       String? @map("element_id") @db.Uuid
  key             String  @db.VarChar(500)
  previousKey     String? @map("previous_key") @db.VarChar(500)
  change          String  @db.VarChar(10) // added | removed | changed
  fields          String[] @default([])   // names of the changed fields
  before          Json?
  after           Json?

  @@index([versionId, kind])
  @@index([lineageId])
  @@index([key])
  @@map("change_items")
}

model ChangeSnapshot {
  versionId String @id @map("version_id") @db.Uuid
  data      Bytes  // gzip of the state JSON
  rawBytes  Int    @map("raw_bytes")
  @@map("change_snapshots")
}

/// Generation context texts, stored once per content.
model ChangeBlob {
  id              String @id @default(uuid()) @db.Uuid
  semanticModelId String @map("semantic_model_id") @db.Uuid
  sha256          String @db.VarChar(64)
  text            String @db.Text
  @@unique([semanticModelId, sha256])
  @@map("change_blobs")
}
```

Also: `ontologies.source_model_version Int?` (the model version the graph was last built from, set beside `sourceModelHash`; null for builds made before history).

Rules of the migration:

- A hand-written check constraint: exactly one of `semantic_model_id` and `ontology_id` is set (as `llm_traces` does).
- Cascade: `change_versions` from the model and from the ontology; items and snapshots from their version; blobs from the model.
- `actor_user_id` and `pinned_by_user_id` are set null when the user is deleted.
- Migrations only add. No data is moved.

### State shapes

```ts
type ModelItemKind = 'dataset' | 'field' | 'relationship' | 'metric' | 'model' | 'domains' | 'context';
type BusinessItemKind = 'root' | 'concept' | 'concept_relationship' | 'mapping';

interface ElementSide {
  /** The element's own Ossie object. A dataset without its fields and metrics. Null when out of the document. */
  fragment: Record<string, unknown> | null;
  /** The semantic_model_elements row; null for model, domains and context. */
  row: {
    origin: string; reviewStatus: string; checkStatus: string; reasonCode: string | null;
    inModel: boolean; editedByUser: boolean; proposal: unknown | null;
    evidence: Record<string, unknown>; decidedByUserId: string | null; decidedAt: string | null;
  } | null;
}
```

- `model` is the document with `datasets`, `relationships`, `metrics` and the domains taken out: it holds every other key, so nothing of the document is lost.
- `domains` is `{ domains, assignments: [{ dataset, domain, reason? }] }`: the stored domain list as it is, and one assignment per dataset that has one, sorted by dataset. The fragment of a dataset never has its domain. An assignment follows its dataset, so renaming or removing a dataset is not a change of the domains.
- A document with a definition always has a `model` and a `domains` item, so a change of them is always `changed`.
- `context` is one item per saved part: `{ kind, title, blob }`, where `blob` is the sha256 of the text. Its key is the title, or `Text` without one. A part for a file Knecta read also has `file` (`fileName`, `mime`, `bytes`, `sha256` of the file, `readStatus`, `readCode`, `pages`, `pagesWithoutText`, `chars`, `pageStarts`); older states and typed or browser-read parts are unchanged, so their hashes are too.
- A business `concept` is the concept document without `relationships`, plus `origin` and `reviewStatus`. Its `concept_relationship` items have the relationship's name as key and the concept as parent; its `mapping` has the concept's name as key and holds the whole concept mapping. The business `root` is the ontology document without `concepts`. The order lists are `concepts` and `relationships:<concept lineage id>`.

**Order.** A state also has the order of each list: `datasets`, `relationships`, `metrics`, `context`, and for each dataset `fields:<lineage id>` and `metrics:<lineage id>` (metrics can be stored in a dataset). The lists hold lineage ids, so a rename does not change them. A list that the document does not have is absent, an empty one is `[]`. A change of position is in `list_order` and in the hash, but is no changed element.

**What cannot be an element.** The rebuilt document must equal the stored one, also when that one is odd:

- An entry without a name, one that is not an object, one whose kind and key another entry already has (the first is the element, as everywhere in Knecta), and one with a key over 500 characters stay, as they are, in the fragment of what holds them: the `model` item, or the dataset. The order names them `#0`, `#1`. A change of one is a change of its holder.
- Other entries of `semantic_model`, unknown root keys and lists that are not lists stay in the `model` item.
- A document that is not a JSON object is refused (`HistoryStateError`).

**The hash.** `state_hash` is the sha256 of the stable JSON of every item (kind, key, parent, fragment, row) by lineage id, and of the order. It leaves out element row ids, `evidence`, `decidedByUserId` and `decidedAt`: they can change without a change of content. In a rebuilt state those four are as they were when the element was last changed or in the last full copy. A fragment is hashed as it is stored: when Knecta values only moved from an old place into the extension, no element changed but the hash did, so the version gets a full copy.

**Lineage.** For each element, in this order: the lineage of the element with the same row id before the write; of the one with the same kind and key; of the element with this kind and key that was removed last, if it did not come back since; else a new one. A business relationship or mapping is looked up inside its concept. A version with `detail_omitted` lists no removals, so an element that comes back after one can get a new lineage.

## How a version is recorded

One helper per layer, inside the transaction of the write. A version is stored only if the write commits.

### Semantic models

`apps/api/src/change-history/model-history.ts`:

```ts
export async function withModelHistory<T>(
  tx: Prisma.TransactionClient,
  semanticModelId: string,
  meta: ModelChangeMeta,      // ChangeMeta { action, actorUserId, runId?, fileName?, restoredFromVersion?, reason? } and { guard }
  write: () => Promise<T>,    // the existing statements of the caller
): Promise<T>;

export async function recordModelCreated(tx, semanticModelId, meta): Promise<void>;

// The baseline of an existing model, for a reader that needs one; nothing for a model with history, gone or being deleted
export async function ensureModelHistory(tx, semanticModelId): Promise<void>;
```

Steps of `withModelHistory`:

1. `lockModelUnlessDeleting(tx, id)`: writers of one model are serialised.
2. Read the state before: document, version, element rows, context parts.
3. If the model has no version yet: create missing element rows (as `ensureRows`), then store a `baseline` version at the current number, with a full copy and no person.
4. Else, if the hash of the state before differs from the previous version's `state_hash`: mark the new version `untrackedBefore` and give it a full copy.
5. Run `write()`.
6. Read the state after. If the version did not change and the state did, throw (a programming error). If neither changed, record nothing.
7. Compute the change set, the list order and the summary. Apply the change set to the state before and compare hashes; if they differ, store a full copy.
8. Insert the version, its items, and a full copy when a rule below asks for one.

**A full copy is stored** when: the subject has no version yet; the version number is a multiple of `changeHistory.fullCopyEvery`; the action is `created`, `baseline`, `imported`, `restored` or `regenerated`; `untrackedBefore`; the step 7 check failed; or the change set has more than 5,000 items. Before an `imported` or `restored` version the **previous** version also gets a full copy and `beforeImport` or `beforeRestore`. A pin and an ontology build give their version a full copy.

The state is read whole before and after, so every transaction that records has the limits of a bulk write (60 s; 503 `BULK_TIMEOUT`).

**The guard (#1379).** `guard` is required: it says who may change what. `ModelConnections.guard(person)` is asked before `write()`, and judges the state before against the state after when the version changed; if it throws, nothing is stored ([connection rule](ACCESS-CONTROL.md#the-connection-rule)). A write that is not judged names a reason: `review` (accept, reject, delete), `context`, `at_start` (a job checked when it started) or `system` (no person's request). `apps/api/test/architecture/semantic-model-access.spec.ts` lists every such write.

**Why this place.** Every write already takes the model lock and bumps the version inside one transaction (F2). A database trigger was considered and rejected: it knows neither the person nor the action.

### Proof that no path is missed

`apps/api/test/architecture/change-history.spec.ts` checks on the source:

- Only the files of an explicit list call `semanticModel.create|update|updateMany|upsert` or `semanticModelElement.create*|update*|delete*|upsert`. The list names each file and why it is there (row-only writes: deletion, `validate`, `ensureRows`, maintenance of `status`).
- Every file of that list that writes `model`, `modelVersion` or an element row imports `model-history` and calls `withModelHistory` or `recordModelCreated`.
- Only `change-history/` writes `change_*` tables, besides the two deletion row lists.

An integration test calls every writing route once and asserts exactly one new version per version bump, and that the rebuilt state equals the stored state.

For the business layer, `test/architecture/business-history.spec.ts` checks that only the write service writes its four tables, in one method, and that its one caller records right after.

### Business layer

The layer of an [ontology without a semantic model](ONTOLOGY.md#ontology-without-a-semantic-model) is recorded, read, compared, pinned and restored the same way.

`BusinessOntologyService.write` records after `apply`, in the same transaction (F13). The state before is the layer it already loaded. The state after is read only for the concepts named by the layer diff (added, changed, removed, renamed), so a large layer is not read twice. A dry run records nothing. `WriteOptions` gains `history: { action, fileName?, restoredFromVersion?, reason? }`. The version number is the new layer version. A layer with no record yet starts at version 1 with a normal version; a layer that exists without history gets a `baseline` first.

The code is `change-history/business-history.ts`:

- **Lineage is computed, not looked up.** The lineage of a concept is its row id, which a rename keeps. That of a relationship or a mapping comes from the concept's id and the relationship's name, because their rows are written anew (F14). So the earlier state is never read back. A concept that is added again under the name of a deleted one gets the row id of the deleted one back, and with it its whole history. After a version with `detail_omitted`, which lists no removals, it is a new concept.
- **A renamed relationship** is a removed and an added one: nothing in the document says that it is the same.
- **`ensureBusinessHistory(tx, ontologyId)`** stores the `baseline` of a layer without history, outside a write. It takes the same lock as a write and does nothing for a layer with history, an ontology without a layer, or one that is missing or `deleting`.
- **Reading a state back:** `businessDocumentsOf(state)` gives the Ossie documents, `conceptFromState(state, lineageId)` one concept with its mapping, origin and review status. `seed_description_hash` is not in a state; [what a restored concept carries](#business-layer-1) follows from that.
- A large layer is hashed, compared and packed in slices, so it does not hold the main thread. On a layer of 3,000 concepts and 9,000 relationships, one edit took 0.5 to 0.6 s instead of 0.3 to 0.4 s, the import of the new layer 1.2 to 1.6 s instead of 0.7 s, and an import that changes every concept 6.8 to 7.2 s instead of 4.7 to 5.4 s (2026-12-26, a shared machine with 4 cores).

### Action codes

| Code | Written by | Person |
|---|---|---|
| `baseline` | First touch of an existing subject | none |
| `created` | Generation run, new model from a file, suite install | the starter |
| `element_added` | `POST elements`, `elements/from-query` | caller |
| `element_edited` | `PUT elements/:elementId` | caller |
| `element_reviewed` | `PATCH elements/:elementId` | caller |
| `bulk_reviewed` | `elements/bulk` accept, reject | caller |
| `rejected_deleted` | `elements/bulk` `delete_rejected` | caller |
| `synonyms_added` | `elements/bulk` `add_synonyms` | caller |
| `proposal_applied`, `proposal_dismissed` | `elements/:elementId/proposal` | caller |
| `model_edited` | `PATCH /semantic-models/:id` with `model` | caller |
| `imported` | `POST :id/import`, business `import` | caller |
| `domains_changed` | `PUT :id/domains` | caller |
| `context_updated` | `PUT :id/context`, a run with `saveContext`, a context file that joins when read, `DELETE :id/context/files/:fileId` of a saved file | caller |
| `field_remapped` | `elements/:elementId/remap` | caller |
| `relationship_checked`, `metric_checked` | `elements/:elementId/recheck` | caller |
| `regenerated` | The merge of a regeneration run | the run's starter |
| `maintenance` | `fix-time-flags`, the extension backfill | none |
| `suite_reinstalled` | Benchmark suite install or restore of an existing model | the starter |
| `concept_added`, `concept_edited`, `concept_deleted` | Business concept routes; one request of a compose route is one version with the concept, its attributes, its relationships and the concepts it created | caller |
| `mapping_edited` | `PUT concepts/:name/mapping` | caller |
| `data_connected` | `PUT /ontologies/:id/semantic-model` ([below](#a-connected-semantic-model)) | caller |
| `mappings_connected` | `POST business/mappings/apply`: every mapping of the request in one version | caller |
| `seeded` | The business seed (creation, build, `POST seed`) | the starter |
| `domain_added`, `domain_described`, `domain_assigned`, `domain_renamed`, `domain_removed`, `domains_filled` | Business domain writes | caller |
| `restored` | Restore routes, both layers | caller |

A write of only the model's `name` or `description` is not a version.

### A connected semantic model

`data_connected` (BF.9, #1236) says that a person connected a semantic model to an ontology that had none. It is written in the transaction that sets the model and raises the layer version by one, so it stays when the build that follows fails. It changes no element: it has no items, and its state and `state_hash` are those of the version before. The summary holds the id and name the model had then, which the API gives as `semanticModel`.

- A layer without history gets its `baseline` first. A layer without a root record gets an empty one, and `data_connected` is its first version.
- It is shown in the list, but not in the history of an element. A comparison across it shows only what the other versions changed.
- Retention never deletes it: it happens once, and a restore looks for it.
- A restore never connects or disconnects a semantic model. One to a version before it has the warning `CONNECTION_NOT_CHANGED`, in the dry run too. A restore to before `mappings_connected` takes those mappings away, so the concepts are without data again.

### Renamed domains

An `imported` version of a business layer whose Excel workbook renamed domains (#1319) holds their old and new names in the summary (names only, never a description): at most 3 pairs, and the `total` of all. Domains merged through the Domains sheet count as renamed. The API gives this as `renamedDomains`. It is `null` for every other version, also for those stored before.

## How a version is rebuilt

1. Take the nearest full copy at or below version N.
2. Apply the change sets after it up to N, in order: remove, add and replace items by lineage, then apply `listOrder`.
3. Compare the hash with `state_hash` of N. If it differs, answer `409 HISTORY_UNREADABLE` and restore nothing. Never guess.

With `fullCopyEvery` = 25 a rebuild applies at most 24 change sets.

## Diff rules

- Change detection for a fragment is the stable JSON of `extractElements` (keys sorted, Knecta values in one shape), so key order is not a change.
- A row change counts for `origin`, `reviewStatus`, `checkStatus`, `reasonCode`, `inModel`, `editedByUser` and `proposal`. `evidence`, `decidedByUserId` and `decidedAt` are stored but alone are not a change.
- `fields` of an item names what differs: `expression`, `description`, `synonyms`, `name`, `source`, `primary_key`, `unique_keys`, `from_columns`, `to_columns`, `relationship_note`, `dimension`, `number_format` (of a field or metric), `domains` (the listed domains of a business layer's root record, `knecta:domains`), `other`, `review_status`, `check_status`, `content`.
- A **rename** is one item with `previousKey`, never a removal and an addition. A renamed dataset gives one dataset item and one item per field whose key changed; `fields` of such a field item is empty, because nothing in the field differs.
- A `created` version lists every element as added. A `baseline` lists none: its full copy says it all.
- An item whose only changed fields are `check_status` (and its reason) is shown as **affected, not changed**.
- Position alone is not a change of an element.
- Multi-line values (formula, description, query) are compared by line in the web.

## API

All routes are under `/api`, need authentication, answer in the standard envelope and document themselves in the API reference. A new tag `CHANGE_HISTORY` (group "Semantic models") and `BUSINESS_HISTORY` (group "Ontologies"). Read routes accept a personal access token; so do pin and restore, as the other writes of a model do. Times are ISO 8601 UTC. `{id}` uses the shared `ParseUUIDPipe`; `{version}` is a positive integer (400 otherwise).

Model routes need `semantic_models:read` to read and `semantic_models:write` to pin or restore. Business routes need `ontologies:read` and `ontologies:write`. A model that does not exist is 404. A `deleting` subject is read-only (409 `SEMANTIC_MODEL_DELETING` or `ONTOLOGY_DELETING` on writes).

Below, `H` is `/semantic-models/{id}/history` for a model and `/ontologies/{id}/business/history` for a business layer. Both have the same routes and shapes.

### `GET H`

Query: `page` (1), `pageSize` (25, at most 100), `userId`, `type` = `edit|review|import|generation|check|restore|pinned`, `from`, `to` (instants, `to` exclusive), `q` (1-200, part of an element key; never logged, the request log shows `q=[redacted]`).

Answer: the paged fields (`items`, `total`, `page`, `pageSize`, `totalPages`), `currentVersion`, `historyStartsAt`, `retentionDays`. An item:

```json
{
  "version": 48, "action": "element_edited", "createdAt": "2026-12-26T15:14:00Z",
  "actor": { "id": "…", "displayName": "Javier Castillo" },
  "counts": { "metric": { "added": 0, "changed": 1, "removed": 0, "affected": 1 } },
  "labels": [{ "kind": "metric", "key": "net_revenue", "fields": ["expression", "description"] }],
  "elementCount": 1, "reason": null, "fileName": null, "restoredFromVersion": null, "semanticModel": null, "renamedDomains": null,
  "current": true, "pin": null, "marks": [], "untrackedBefore": false, "detailOmitted": false
}
```

`marks`: `before_import`, `before_restore`, `ontology_build`. `semanticModel` is `{ id, name }` for `data_connected`, else `null`. `renamedDomains` is `{ total, domains: [{ from, to }] }` for [renamed domains](#renamed-domains), else `null`. `actor` is `null` when no person did it. Never an email. The first read of a subject with no history creates its baseline. `elementCount` leaves out the affected elements. `currentVersion` is the live number, `historyStartsAt` the time of the oldest version after which none is missing (`null` without one; [retention](#retention) keeps single older ones), `retentionDays` the setting. `q` ignores letter case and also finds an old name; it does not find a baseline or a version with `detailOmitted`, which list no element. `labels` holds at most 3 elements. Errors: 404, 400. 120 per user per minute (429 `TOO_MANY_REQUESTS`). Not audited.

Two fields are there only for some versions, and are left out otherwise (also in versions stored before #1341, whose `counts.context` says how many parts changed):

- `contextChange`: `{ notesAdded, notesChanged, notesRemoved, filesAdded, filesReplaced, filesRemoved }` of a version that changed the generation context, a restore included. Counts only, never a title or a text. A file is replaced when its part changed, or when one was removed and one with the same file name (without case) added.
- `regenerationScope`: the scope of the run that made a `regenerated` version. `context_change` is the update after a changed context.

A changed context and the update that follows it are two versions: the `PUT` writes the first (`context_updated`), the merge of the run the second (`regenerated`).

A `deleting` subject gets no baseline: it shows the versions it has. An ontology without a business layer has an empty list and `currentVersion` 0. Every read route has `@RequestBudget()`, because the first read can have to store a large baseline; one that takes too long is 503 `BULK_TIMEOUT` and stores nothing.

`type` maps to actions: `edit` (`element_added`, `element_edited`, `synonyms_added`, `model_edited`, `domains_changed`, `context_updated`, `field_remapped`, `maintenance`, `concept_*`, `mapping_edited`, `data_connected`, `mappings_connected`, `domain_*`, `domains_filled`), `review` (`element_reviewed`, `bulk_reviewed`, `rejected_deleted`, `proposal_*`), `import` (`imported`), `generation` (`created`, `regenerated`, `seeded`, `suite_reinstalled`), `check` (`*_checked`), `restore` (`restored`); `pinned` means `pin` is set.

### `GET H/authors`

`{ items: [{ id, displayName }] }`: the people who made at least one version.

### `GET H/{version}`

The item above plus `previousVersion` (the nearest older one that is kept; `null` for the oldest one), `restorableWhole` (false for the current version) and the elements as a paged list: `items: [{ lineageId, parentLineageId, elementId, kind, key, previousKey, change, fields, affectedOnly, before, after, usedBy }]`, `total`, `page`, `pageSize` (50, at most 200), `totalPages`. Changed elements come before affected ones, then by kind and key.

- `before` and `after` are `{ fragment, row }`, `null` for an added or a removed element.
- A **context part** has `kind`, `title`, `blob`, for a file Knecta read `file` (name, size, pages and how it was read), and `text`, cut at 20,000 characters (`null` when it is not stored), `textLength` and `textTruncated`.
- `usedBy` is `{ verifiedQueries, concepts, metrics }`: how many use the element **today**, by its present name. Active verified queries only. For a metric: what reads the fields it reads, since a query or a concept names no metric. `null` when it is not known, never 0: a relationship, a removed element, an expression or a query that cannot be read and may name it. In a business layer only a concept has a number: `concepts`, the other concepts that name it.
- With `detailOmitted`, the elements are computed from the two full copies. 409 `HISTORY_UNREADABLE` when one cannot be read back, or when the version just before it is not there.

404 `HISTORY_VERSION_NOT_FOUND`. 120 per user per minute.

### `GET H/compare?from=&to=&page=&pageSize=`

Both versions must exist and be retained (404 `HISTORY_VERSION_NOT_FOUND`). Answer: `{ from, to, counts, contextChange?, items, total, page, pageSize, totalPages }`, with elements of the shape above and `contextChange` as in the list. `from` may be the newer one: the answer then reads backwards. 60 per user per minute. 409 `HISTORY_UNREADABLE`.

### `GET H/elements/{lineageId}`

One element through time: `{ lineageId, kind, key, currentVersion, exists, omittedVersions, items: [{ version, action, createdAt, actor, key, previousKey, change, fields, after }] }`, newest first, paged as the elements of a version. 404 `HISTORY_ELEMENT_NOT_FOUND`, 409 `HISTORY_UNREADABLE`. 120 per user per minute.

An element that was there when history starts has one entry more at that version, with `change: "unchanged"`. Only entries of single versions kept from before it come after it. `omittedVersions` names the versions with `detailOmitted` (newest 100): the element can have changed in them.

`GET /semantic-models/{id}/elements/{elementId}/history` and `GET /ontologies/{id}/business/concepts/{name}/history` answer the same, for the element panel and the concept drawer. A name or an id that is gone still finds the element that had it last.

### `POST H/{version}/elements/{lineageId}/restore`

Body `{ dryRun?: boolean, reason?: string (0-500), includeReferences?: boolean }`. The source state is the state **after** version `{version}`. Headers: `If-Match` (model version, or layer version): required to apply (428 absent, 409 stale), optional on a dry run but 409 when stale. `@RequestBudget()`. 30 per user per minute, dry runs included (429).

Dry run, 200, writes nothing:

```json
{
  "canRestore": true, "refusals": [], "fromVersion": 47, "nextVersion": 49,
  "changes": [{
    "kind": "metric", "lineageId": "…", "parentLineageId": null, "key": "net_revenue", "previousKey": null,
    "change": "changed", "fields": ["expression", "description"], "before": {}, "after": {}
  }],
  "changesTotal": 1,
  "impact": {
    "check": { "type": "metric_dry_run", "status": "passed", "reasonCode": null },
    "dependents": [{ "kind": "metric", "key": "revenue_by_store", "effect": "check_reset" }],
    "verifiedQueries": [{ "ontologyId": "…", "id": "…", "question": "Net revenue by month" }],
    "concepts": [{ "ontologyId": "…", "name": "Net revenue", "effect": "mapping_affected" }],
    "ontologiesOutOfDate": [{ "id": "…", "name": "Sales", "builtFromVersion": 43 }],
    "warnings": []
  }
}
```

Both layers answer this shape; the schemas are in `apps/api/src/change-history/history.responses.ts` (`RestorePreview`, `RestoreImpact`, `RestoreRefusal`, `RestoreWarning`). What differs is only which values they use:

| | Semantic model | Business layer |
|---|---|---|
| `impact.check` | The check that ran, or `null` when nothing is checked | Always `null` |
| `impact.hidden` | Counts of verified queries, concepts and ontologies of ontologies the caller cannot reach | Absent |
| `impact.dependents[].effect` | `rewritten`, `check_reset`, `needs_edit` | `reference_rewritten`, `restored` |
| `impact.concepts[].effect` | `mapping_affected`; `not_connected` for a whole model | `not_connected` |
| `impact.warnings[].code` | `CHECK_FAILED`, `CHECK_NOT_RUN`, `DATASET_GONE`, `plain_aggregate`, `rows_without_match`; for a whole model `CHECK_NOT_RUN`, `MAPPING_TARGET_MISSING` | `MAPPING_TARGET_MISSING`, `RELATIONSHIP_NOT_RESTORED`, `LINK_MAPPING_NOT_RESTORED`, `VERSION_NOT_LISTED`, `CONNECTION_NOT_CHANGED` |
| `changes` | The element and its own parts. What else changes is in `impact.dependents` only | Every element that changes |
| `element` of a done restore | The element row with its `fragment`, and `lineageId`, `kind`, `key`; `null` for the model, the domains and the context | `lineageId`, `kind`, `key` |

`changes` holds the restored element first, then its own parts, and at most 200 elements; `changesTotal` counts all. `change` is `added`, `removed` or `changed`, as the new version will list it; only a changed element has `fields`. With refusals the answer is still 200 and `canRestore` is false. A business layer then has no `changes`, except for `RESTORE_INVALID`, where they show what would be written; a model shows what it had worked out. The restore itself answers the first refusal as an error. An unknown version or element, a stale `If-Match` and the rate limit are errors in both.

Apply: 200 `{ version, element, impact }`. Errors: [Restore of one element](#restore-of-one-element). Audit `semantic_model.restored` or `ontology.business_restored`.

### `POST H/{version}/restore`

Whole subject. Body `{ dryRun?, reason? }`. Same headers and limits (10 per user per minute, a count of its own). Dry run: `{ canRestore, refusals, fromVersion, nextVersion, undone: [history items after {version}, at most 50], undoneTotal, counts: { <kind>: { removed, changedBack, addedBack } }, impact }` where `impact` has `concepts` (with `effect: "not_connected"`), `verifiedQueries`, `ontologiesOutOfDate`, `warnings`, and for a semantic model `hidden`. Apply: 200 `{ version, counts, impact }`.

### `PUT H/{version}/pin` and `DELETE H/{version}/pin`

`PUT` body `{ name }` (1-120 characters, trimmed, no control characters). 200 `{ version, pin: { name, by, at } }`; replaces an earlier name. `DELETE` is 204, also when not pinned. 404 `HISTORY_VERSION_NOT_FOUND`, 422 `PIN_NAME_INVALID`, 409 `HISTORY_UNREADABLE` (the full copy cannot be built). Audit `…version_pinned` / `…version_unpinned` with ids and the version, never the name; an unpin that changes nothing is not audited. Both take the lock of the writers of the subject, so they wait for a write that is going on.

### `GET /change-history/stats`

`system_settings:read`. `{ versions, semanticModels, ontologies, bytes, pinnedVersions }`. Of all models and ontologies together. `bytes` is the size of the four tables with their indexes.

## Restore of one element

A restore brings back the element **as it was after the chosen version**: its fragment and its review state. It goes through the existing element write path, so it gets the same rules: references are rewritten on a rename, dependent checks go back to `not_checked`, and the whole document is validated.

### Semantic model

| Now | At the chosen version | What happens |
|---|---|---|
| In the model, different | In the model | The element is replaced |
| Rejected | In the model | The element is inserted again |
| Removed | In the model | The element is added again, with its old lineage |
| Rejected | Rejected | The kept fragment and state are replaced |
| In the model | Rejected, or not there | 409 `RESTORE_ELEMENT_ABSENT`. The person rejects it instead |
| Same | Same | 409 `RESTORE_NOTHING_TO_CHANGE` |

A dataset restores its own properties. Its current fields stay. A removed dataset comes back with the fields it had at that version; relationships and metrics are restored one by one.

As built ([#1167](https://github.com/marinoscar/knecta/issues/1167), `apps/api/src/semantic-models/history/element-restore.service.ts`):

- **Same** means the same content, name and review state. A difference in the stored check alone is not a reason to restore: a recheck does that.
- **Names today.** A field, or a metric inside a dataset, comes back into its dataset under the name the dataset has now. The ends of a relationship are not translated: a dataset renamed since then is `RESTORE_PARENT_MISSING`.
- **An element that comes back** goes to the end of its list. The domain of a removed dataset is not given back; the domains are an element of their own.
- **Accepted or rejected** again is the decision of the person who restores, at the time of the restore.
- **A column that a field of a dataset in the model lost** does not refuse the restore of the dataset, which keeps that field: the failed check is stored. A missing table does.
- **A changed dataset query** is run first with zero rows, as in a replace, and counts toward the 20 query tests per minute (429 `RATE_LIMITED`). A connection that does not answer is then 503 `CONNECTION_UNAVAILABLE`, on a dry run too. A field the older query does not return is `RESTORE_COLUMN_MISSING`.
- **Rejected in both versions:** nothing is checked (`impact.check` is null), and the stored check is the one of that version.

**The check runs before the write and is stored in the same version** (as `elements/from-query` does): a relationship is proven, a metric is dry-run, a field is checked against its column, a query dataset against its query. All read-only.

| Result of the check | Effect |
|---|---|
| Passed | The old review status is restored |
| Failed (metric or relationship) | Restored with review status `needs_review`, never `accepted`; the preview says so |
| Failed: the table or column is gone | 409 `RESTORE_COLUMN_MISSING`. Nothing is written |
| Could not run | Check `inconclusive`, old review status kept, warning shown. Never shown as passed |

| Refusal | Status | When |
|---|---|---|
| `RESTORE_PARENT_MISSING` | 409 | The dataset of a field, or a dataset of a relationship, is not in the model (`details.missing`) |
| `RESTORE_REFERENCE_MISSING` | 409 | A field or dataset the old expression or join names is not in the model (`details.missing`) |
| `RESTORE_COLUMN_MISSING` | 409 | The warehouse no longer has the table or column |
| `RESTORE_NAME_TAKEN` | 409 | Another element, in the model or rejected, now has the old name, or uses the old table or query (`details.kind`, `details.key`) |
| `RESTORE_SOURCE_MISSING` | 422 | The dataset names a source the model does not have, or the older version does not say which connection a query read and it cannot be told. A query dataset without `source_keys` comes back on the one source the model had then |
| `RESTORE_INVALID` | 422 | The resulting document is not valid (`details.problems`) |
| `QUERY_DATASETS_DISABLED` | 403 | A query dataset while the switch is off |
| `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_TOO_LONG`, `QUERY_FAILS`, `PRIMARY_KEY_REQUIRED` | 422 | The old query no longer passes the rules, or no longer runs |
| `RESTORE_ELEMENT_ABSENT`, `RESTORE_NOTHING_TO_CHANGE` | 409 | See above |
| `HISTORY_UNREADABLE` | 409 | The version cannot be rebuilt |
| `MODEL_VERSION_STALE` / 428 | 409 / 428 | As other element writes |

A dry run lists the refusals in its 200 answer. It answers with an error only when there is nothing to preview: 404 for an unknown model, version or element, 409 `HISTORY_UNREADABLE`, `MODEL_VERSION_STALE` or `SEMANTIC_MODEL_DELETING`, 429 and 503.

A **context** restore replaces the whole context with the list of parts of that version, file facts included (the file itself was never kept). A part added later does the same, unless that version had no context at all (`RESTORE_ELEMENT_ABSENT`). The **domains** restore replaces domains and assignments; an assignment to a dataset that is gone is left out and listed as a warning. The **model** root restore replaces the root keys.

### Business layer

| Now | At the chosen version | What happens |
|---|---|---|
| Concept exists, different | Exists | The concept is replaced (and renamed back if needed, references rewritten) |
| Deleted | Exists | The concept is added again with its mapping and its own relationships, under its old lineage |
| Exists | Not there | 409 `RESTORE_ELEMENT_ABSENT`. The person deletes it instead |
| Same | Same | 409 `RESTORE_NOTHING_TO_CHANGE` |

A concept restore covers the concept, its relationships and its mapping. A single relationship or mapping can be restored the same way.

`includeReferences` (default true): the relationships of **other** concepts that the deletion cost come back too, each with its link in the mapping of its concept (CH.19, #1214). A relationship that named the restored concept counts when it was removed:

- in the version that deleted the concept, whatever the action; or
- in one of the 10 versions before it, by a person's edit or deletion (`concept_edited`, `concept_deleted`). The action of the version decides, not its author: an import has an author too.

One that an import, the seed or a restore removed before the deletion was replaced, so it stays out, without a warning. The last removal of a relationship decides. What cannot come back is listed as a warning and skipped.

| Refusal | Status | When |
|---|---|---|
| `RESTORE_REFERENCE_MISSING` | 409 | `extends`, a role, a rule or a link names a concept that does not exist, or the concept of a single relationship or mapping does not (`details.missing`) |
| `RESTORE_NAME_TAKEN` | 409 | Another concept now has the old name (`details.name`) |
| `RESTORE_INVALID` | 422 | The validator finds an error (`details.problems`) |
| `RESTORE_ELEMENT_ABSENT`, `RESTORE_NOTHING_TO_CHANGE`, `HISTORY_UNREADABLE` | 409 | As above |
| `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING` | 409 | The ontology is being built or deleted. Checked before the work and again in the transaction |
| Layer version stale / absent | 409 / 428 | As other business writes |

A mapping that names a dataset or field that is gone is **not** refused: the business layer already accepts it with a warning, and its status reads "Not connected". The preview says so. Origin and review status of the concept are those of the chosen version.

How it is built (`ontologies/business/business-restore.ts`, pure; `change-history/business-references.ts` reads the removed relationships):

- **Names follow lineage.** An old document names other concepts as they were called then. Each is brought to the name that its concept has now, so a rename since, or two concepts that swapped names, does not break a restore. When the concept itself is gone and another has its name, that one is taken; when none has it, the restore is refused.
- **Place.** A concept that is added again goes to the end of the list. A relationship goes to its old place.
- **A relationship of another concept that comes back** goes to the end of the list. It stays out with `RELATIONSHIP_NOT_RESTORED` when its concept or another one it names is gone, its name is taken, or the validator refuses it. `VERSION_NOT_LISTED`: a version looked at has `detail_omitted`.
- **Its link to data** (`business-links.ts`). A mapping cannot name a relationship that is gone, so a person takes the link out first. The link is read from the version that took it out: the one that removed the relationship, whatever the action, or one of the 10 before it with `mapping_edited`, `concept_edited` or `concept_deleted`. It goes into the mapping as it is now, at its old place under the same subject; every other link and later edit stays. The mapping of the other concept is then one of the changed elements (`changes`, `counts` in the audit, the new version). The relationship comes back alone, with `LINK_MAPPING_NOT_RESTORED`, when its concept has no mapping now, that mapping finds the objects of the concept in another way, the link was a part of how the objects are found, or the validator refuses it. `details.relationship` is `Concept.relationship`, as for `RELATIONSHIP_NOT_RESTORED`. A relationship that had no link gives no warning. A link to data that is gone comes back, with `MAPPING_TARGET_MISSING`.
- **What the seed wrote is not brought back.** A concept that still exists keeps its `seed_description_hash`: a restored text that a person wrote differs from it, so `refresh_descriptions` skips it as `edited`. A concept that is added again has no hash and starts at concept version 2, so it is skipped as `no_seed_record`, also with `includeUnrecorded`. A restored text is never replaced by the seed unless it is the seed's own text on a concept that never went away.
- **Audit** `ontology.business_restored`: `ontologyId`, `fromVersion`, `layerVersion`, `concepts` (at most 100 names) and `counts` per kind. The reason is only in the version.

## Restore of a whole subject

Used to undo a bulk review, an import in replace mode or a regeneration.

| Question | Semantic model | Business layer |
|---|---|---|
| What comes back | Document, domains and every element row as after the version | Root record, concepts, relationships, mappings |
| What stays | Generation context, name, description, sources | Ontology name, switches, graph |
| Warehouse | No statement: the content is what was checked, so recorded check results come back | None |
| Verified queries | Listed; not changed | Not affected |
| Concept mappings that lose a field | Listed; not changed | n/a |
| Blocked by | `RESTORE_INVALID`, `RESTORE_SOURCE_MISSING`, query rules, `QUERY_DATASETS_DISABLED`, `RUN_IN_PROGRESS` (a regeneration run of the model is live), `SEMANTIC_MODEL_DELETING`, `HISTORY_UNREADABLE`, stale version | `RESTORE_INVALID`, `ONTOLOGY_DELETING`, `ONTOLOGY_BUILDING`, `HISTORY_UNREADABLE`, stale version |
| Never blocked by | Broken mappings or verified queries (warnings) | Mappings over missing fields (warnings) |

The same content gives `409 RESTORE_NOTHING_TO_CHANGE`. Element rows are matched by lineage, then by kind and key; concepts by lineage, then by name. `counts` and `impact` of the dry run are those of the restore.

As built for a semantic model ([#1168](https://github.com/marinoscar/knecta/issues/1168), `apps/api/src/semantic-models/history/model-restore.service.ts`, the plan in `model-restore-plan.ts`):

- **Matching.** An element that is in the model under another lineage but with the same kind and name (deleted and added again) is written over, and keeps the lineage it has now. Any other element that comes back gets the lineage it had. So the new version has the state hash of the older one, except after such a match, or when the context changed since.
- **People.** Who decided comes back with the review state. A person who no longer exists becomes null; the time stays.
- **A second source since.** Datasets of a model with one source may name none. When the model reads several now, such a dataset gets the key that the same dataset has today. One without a match gets the key of the first source, which was the only one then, unless its database already tells the source.
- **Queries.** Only a query dataset that is new or different from the one in the model is checked, by the rules alone. Its tables are not looked up, because that is a statement on the data source: `QUERY_TABLE_NOT_FOUND` is only for a table outside every source.
- **Refusals** come in this order: live run, sources, query rules, invalid. A dry run lists all of them, with the counts and the impact. `RESTORE_NOTHING_TO_CHANGE` and `HISTORY_UNREADABLE` of the older version come alone, with empty counts. The live run is looked for again inside the transaction.
- **Impact.** `check` is null and `dependents` is empty. `CHECK_NOT_RUN` is always there. A concept is listed when its mapping names a dataset or field that the model has now and would lose; one that was already without data is not.
- **Audit** `semantic_model.restored`: `semanticModelId`, `fromVersion`, `modelVersion` and `counts`.

## After a restore

- A new version with `action: restored`, `restoredFromVersion` and the reason.
- The previous version is marked `beforeRestore` and gets a full copy.
- A model: `announceModelChange` fires, so the Ontology Doctor's trigger works as for any change.
- An ontology built on the model shows **out of date** through `source_model_hash`. Nothing is rebuilt by itself. The Data Agent keeps the built graph until a person rebuilds.
- Verified queries: a restore changes none. A rebuild validates them again (existing behaviour). The web offers **Validate now** to a person with `ontologies:write`, which calls the existing `POST …/verified-queries/{queryId}/validate` for each listed query; one that fails is disabled, never deleted.
- A business layer: the Neo4j projection is refreshed, as after any business write.

## Pinning

A person with write permission names a version. Pinning stores a full copy if the version has none. A pinned version is never deleted by age. Unpinning keeps the version until the next retention run.

One service does this for both layers (`change-history/history-pins.service.ts`); only the two history controllers use it.

## The version an ontology was built from

A build reads the document of the semantic model and its version number together, once. That number, not the current one, goes into `ontologies.source_model_version`, so an edit during the build does not move it.

- When the graph is loaded, and before the ontology is `ready`, the version is marked `builtOntology` and gets a full copy (`change-history/built-version.ts`). A model without history gets its baseline first.
- This is a transaction of its own, because the full copy of a large model takes longer than the end of a build may. When it fails, the build still ends well and a warning is logged with ids and a code.
- A version that cannot be read back exactly is marked without a full copy. A version that retention removed during the build cannot be marked.
- A rebuild, and a retry of a `failed` ontology, read the model again. A retry of a later step does not build the graph again, so it keeps the version and the mark. A build that fails to load the graph changes neither.

## Retention

A daily job (05:40 UTC; `apps/api/src/change-history/retention/`) deletes the versions of the UTC days before today minus `changeHistory.retentionDays`. 0 keeps everything. When the setting cannot be read, or its stored value is not valid, nothing is deleted.

**Never deleted by age:**

- the current version, and every version from the first that is not old enough: what is left ends in a run without a gap;
- pinned versions, and versions with `builtOntology`, `beforeImport` or `beforeRestore`;
- the version `data_connected` of an ontology;
- the version just before a kept one with `detailOmitted`, since only the two states together tell what that one changed.

For each subject, under the lock of its writers:

1. List the versions to delete.
2. Each kept version whose chain to a full copy goes through a deleted one is rebuilt, checked against its hash and stored as a full copy. If one cannot be rebuilt, nothing is deleted for this subject and `HISTORY_UNREADABLE` is logged with its number.
3. Delete the versions, oldest first (items and full copies cascade).
4. Delete the context texts that no version left names.

One transaction deletes at most 1,000 versions and about 100,000 items, so that a long history does not hold up a write. After each one every version left can be rebuilt. A run handles at most 200 subjects and 50,000 versions; the rest waits for the next run. A subject that fails does not stop the others.

A run that deleted something writes one audit event `change_history.retention_purged` (no actor) with the counts, the period and the cut-off.

What a person sees afterwards:

- A version that stays keeps its own change set, so its "before and after" stays readable. Any two versions that stay can be compared.
- `historyStartsAt` says from when every version is there. Single versions kept from before it are still in the list.
- An element that comes back after the version that removed it was deleted gets a new lineage.
- A version that was deleted is 404 `HISTORY_VERSION_NOT_FOUND`, also for a pin that waited for the job.

## Settings

Block `changeHistory` of system settings, edited at Administration → Change history.

| Key | Default | Allowed | Meaning |
|---|---|---|---|
| `changeHistory.retentionDays` | 365 | 0, or 30-3650 | Days a version is kept. 0 keeps everything |
| `changeHistory.fullCopyEvery` | 25 | 5-200 | A full copy every this many versions |

The keys are in [`SETTINGS.md`](SETTINGS.md#change-history-changehistory-1171). Recording cannot be switched off.

## Permissions

No new permission.

| Who | Can |
|---|---|
| `semantic_models:read` / `ontologies:read` | Read history, compare, preview nothing that writes |
| `semantic_models:write` / `ontologies:write` | Preview and restore, pin and unpin |
| `system_settings:read` / `write` | See the Change history card and its numbers / change retention |

History also needs a level on the item ([access control](ACCESS-CONTROL.md)): `use` to read, `edit` to pin or restore. For a semantic model, a restore over a connection the person may not use brings back texts only; one that changes more is refused with 403 `CONNECTION_ACCESS_REQUIRED` (a dry run answers `canRestore: false`). Such a text restore asks the data source nothing. Its impact lists only ontologies the person reaches and counts the others in `impact.hidden`.

A dry run needs the write permission, because it can read the warehouse. No MCP tool, no Data Agent code and no job restores.

## Audit, security and privacy

- History holds descriptions, expressions, query text and context. These are exactly what audit rows and logs must not hold. So history lives in its own tables, is read only through the history routes, and is **never** copied into a log, an audit row, an SSE event, a trace, an error message or an export of another feature.
- Audit events hold ids, version numbers, codes and counts: `semantic_model.restored`, `semantic_model.version_pinned`, `semantic_model.version_unpinned`, `ontology.business_restored`, `ontology.business_version_pinned`, `ontology.business_version_unpinned`, `change_history.retention_purged`. A person's reason and a pin name are never audited.
- History holds no warehouse value beyond what the document already holds (sample values in descriptions or extensions). It is deleted with its model or ontology.
- Deleting a model or an ontology deletes its history: the history tables join the deletion row lists (F20), items first, in the existing steps.
- Deleting a user sets the actor to null. The web shows "Deleted user".

## Backfill

No migration script. The first read or write of an existing model or layer stores its **baseline**: a full copy at the current version number, with no person, dated at that moment. History cannot be read or restored before it, and the web says "History starts here". The first ontology build after release fills `source_model_version`.

## Limits

| Limit | Value |
|---|---|
| Items listed per version | 5,000; above it `detailOmitted` and two full copies |
| Elements per page of a version or comparison | 200 |
| Extra time of a recorded write on a model of 500 datasets and 5,000 fields | at most 1.5 s at the median |
| Rebuild of a version of that model | at most 2 s |
| `GET H` with 10,000 versions | at most 500 ms |
| Stored size | change sets plus compressed full copies; shown on the admin card |

`scripts/change-history-scale-check.mjs` measures these against a throwaway database and exits 1 on a miss ([`TESTING.md`](../TESTING.md#change-history-scale-check)).

**Measured** (#1209, on 2026-12-26: 4 cores with other work running, PostgreSQL 16 with `fsync` off, 500 datasets and 5,000 fields, two runs). Service calls, without HTTP; the median of each run:

| Measure | Result | Limit |
|---|---|---|
| Accept 5,000 fields in one write, all listed: extra time | 0.94 and 1.10 s (0.3 s without history) | 1.5 s |
| Review one element: extra time | 0.84 and 0.63 s | 1.5 s |
| The same, with an accept of 5,000 fields since the last full copy: extra time | 1.06 and 0.91 s | 1.5 s |
| Rebuild of a version 24 versions after its full copy | 0.15 and 0.12 s; with an accept of 5,000 fields on the way 0.39 and 0.30 s | 2 s |
| Version list with 10,000 versions: first page, last page, by kind of change | 7 to 10 ms | 500 ms |
| Version list with 10,000 versions, by element name | 107 and 96 ms | 500 ms |

Before #1209 the accept added 2.5 to 2.8 s. Prisma's `createMany` took 1.4 s of that; the items of a version are now stored with one JSON parameter for up to 1,000 rows, in the same transaction.

**Not covered by the limit:** many such writes in a row. Each write first rebuilds the state from the last full copy, so every write of 5,000 elements since then adds 0.1 to 0.2 s to the next one. After four of them an accept added 1.5 s, after eight 2.4 s, until the next full copy (25 versions at most). The first write of an older model also stores its baseline: 0.2 to 0.6 s more (#1164).

**Restore of a whole model** (#1168, dev container, PostgreSQL 16, one run): 500 datasets with 5,000 fields and 6,099 elements. The dry run takes 1.2 s. Bringing back 100 datasets with their fields and changing 400 takes 3.4 s, and the other way, with 100 verified queries that lose their dataset, 4.3 s. A request may take 50 s.

**First read** (#1166, same kind of machine, two runs, the second beside other tests): the baseline is made and listed in 1.6 to 2.2 s for a model of 500 datasets and 5,000 fields without element rows, and in 0.9 to 1.4 s for a layer of 5,000 concepts, each with a mapping and a relationship.

## The screens

Times are shown in the person's profile time zone (epic #1145, [`TIME-ZONES.md`](TIME-ZONES.md)) and stored in UTC. Pointing at a time shows both.

A version that changed the context reads "Context changed: 1 note changed, 1 file replaced" (from `contextChange`; "Changed the generation context" without it). The update after it reads "Updated what a changed context affects, with AI" (`regenerationScope`).

### 1. The History tab of a semantic model

Route `/semantic-models/{id}/history`, a tab after Metrics.

![The History tab of a semantic model with filters and a list of versions with what changed, who, when and how many elements](../ux/screenshots/web-semantic-model-history-desktop-dark.png)

*The version list: filters for person, kind of change, period and element; chips "Current", "Before import", "Pinned" and "Ontology built"; "Compare two versions"; the time zone line.*

**Built** (#1173, `apps/web/src/components/history/`; pattern and screenshots in [`UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md), "History tab"):

- `semantic_models:read` is enough. With `semantic_models:write`, a row marked "Before import" has "Restore" (#1175, `RestorableHistory`).
- The filters and the page are in the address: `who` (person id), `change` (type), `period` (`30`, `365` or `all`; without it the last 90 days), `find` (part of an element's name) and `page`. A period starts at midnight in the person's time zone.
- The list names an element that was renamed by its new name only, and a review without its decision: the list route returns codes and names, and the version page has the detail.
- "Compare two versions" and "View" (#1174) only read, so everyone who sees the list has them. `HistoryList` takes them through `tools` and `renderAction`.

### 2. One version

Route `/semantic-models/{id}/history/{version}`.

![One version showing the changed metric with its formula and description before and after, the element affected but not changed, and the restore and pin actions](../ux/screenshots/web-semantic-model-version-desktop-dark.png)

*What changed and what was only affected, before and after, with "Restore this metric", "Restore the whole model", "Pin this version" and "Used by, today".*

**Built** (#1174, `VersionView`, `DiffView`; pattern and screenshots in [`UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md), "Version, comparison and element history"):

- The open element and the page of elements are in the address: `element` (lineage id) and `page`.
- "Restore this metric" (#1175) offers the versions before and after the change shown; on the current version only the one before. "Restore the whole model to version N" is this version, or on the current one the version before.
- "Pin this version", "Rename the pin" and "Unpin" need `semantic_models:write`.
- "Used by" is what uses the element today, not at that version. A count the API does not know is named as not known.
- A version that changed too many elements to list them says so, and its list comes from the stored copies. One that cannot be read back says that and shows nothing.
- `/semantic-models/{id}/history/compare?from=&to=` (`CompareView`) shows two versions the same way. It offers the newest 100 versions; "Compare with current" on an older version opens it there.

### 3. The history of one element

Route `/semantic-models/{id}/history/elements/{lineageId}`, also opened from the element panel.

![The timeline of one metric over four versions, each with compare, view and restore actions, beside a comparison with the current formula](../ux/screenshots/web-semantic-model-element-history-desktop-dark.png)

*One element through time, each older entry with "Compare with current" and "Restore this one".*

**Built** (#1174, `ElementHistoryView`):

- `version` in the address is the version compared with the current one; without it the page compares the one before.
- Red lines, marked "−", are how the element is now; green lines, marked "+", how it was. Where a restore is offered, the sentence says that it takes the red ones away and brings the green ones back.
- "Restore this one" (#1175) is on every entry but the current one and those where the element was not there.
- Versions that do not list their elements are named above the timeline. When one of them is newer than the last entry, how the element is now is not known here, so nothing is compared with it.
- The panels of a dataset, field, relationship and metric link to `/semantic-models/{id}/elements/{elementId}/history`, which finds the lineage and goes on to this page.

### 4. Preview of a restore

![The restore preview of a metric listing what will change and what else it touches, with a button to restore as version 49](../ux/screenshots/web-semantic-model-restore-element-desktop-dark.png)

*The dry run: the change, the check, the other metric, the verified queries and the concept it touches. Nothing is written yet.*

**Built** (#1175, `RestoreElementDialog`, `useRestoreFlow`; pattern and screenshots in [`UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md), "Restore"), for either layer:

- It opens with a dry run, sent with the version the page shows. The restore is sent with the version that was previewed. When either is stale, the dry run runs again without a version, the dialog says so, and the person presses the button again.
- Refusals and errors are worded in `restoreText.ts`. An unknown code shows the API's own message. A refusal that comes only with the restore turns the button off too.
- When no answer comes to the restore, the dialog does not say that nothing was restored: it offers a new preview.

### 5. After the restore

![The history of the metric after a restore, with a success notice, a warning that the ontology is out of date and two verified queries to validate](../ux/screenshots/web-semantic-model-restored-desktop-dark.png)

*The restore is version 49. "Undo" restores the element from the version before. The notices offer "Rebuild ontology" and "Validate now".*

**Built** (#1175, `RestoredNotice`):

- The notice is on the page where the restore was made, which reads its history again. It is gone when the page is left.
- "Undo" is a restore from the version before, through the same preview. It is not offered when the element was not in the model before, or was rejected: the API answers `RESTORE_ELEMENT_ABSENT` for such a version. The notice says to reject the element. The web app has no action that deletes a concept or its mapping, so there it says to restore the whole business ontology to the version before; a relationship is removed in the YAML of its concept.
- "Validate now" calls the existing validate route for each listed query, one after the other. A query that does not run is disabled by the API and shown so. One whose connection cannot be told stays "Not validated", with a link to Verified queries.
- "Rebuild ontology" and "Validate now" need `ontologies:write`.

### 6. Restore of the whole model

![The whole-model restore preview listing the versions that will be undone, counts removed, changed back and added back, and the query, concept and ontology affected](../ux/screenshots/web-semantic-model-restore-whole-desktop-dark.png)

*The dry run of a whole restore: undone versions, counts per kind, what else it touches.*

**Built** (#1175, `RestoreModelDialog`): the undone versions open in a new tab, at most 50 are listed, and "Open version N" goes to the first one that would be undone. The rest is as for one element; "Undo" is always offered.

### 7. The business ontology

`/ontologies/{id}?section=history`.

![The History tab of an ontology with a panel showing a deleted concept and a button to restore it](../ux/screenshots/web-ontology-history-deleted-desktop-dark.png)

*The same history for the business layer: a deleted concept and "Restore this concept from version 111".*

**Built** (#1176, `BusinessHistoryPanel`, `VersionPanel`; pattern and screenshots in [`UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md), "History tab of an ontology"):

- Address: `version` opens the panel of a version, `lineage` the concept in it. The filters use the names of the model's list. All of them go when another tab is opened.
- The panel groups what a version changed by concept: Definition, Mapping, Relationships. A version that changed several concepts lists them first.
- A deleted concept has the chip "Deleted" and "Restore this concept from version N", N being the version before the deletion.
- The preview of a deleted concept has the switch "Bring back the relationships of other concepts that named it" (`includeReferences`, on). Turning it makes the preview again, and the restore sends the same choice.
- After a restore nothing is offered for the graph or the verified queries, because the business layer changes neither.
- One version, two versions compared and one concept through time are the pages of a semantic model, under `/ontologies/{id}/history/`. The concept drawer links to `/ontologies/{id}/concepts/{name}/history`, which goes on to the page of its lineage.
- An import of a business document records no file name, so the list says "Imported a document".

### 8. Administration → Change history

`/admin/settings/change-history`, `system_settings:read`.

![The Change history settings with retention days, full copy interval, what is always kept and what is stored today](../ux/screenshots/web-admin-change-history-desktop-dark.png)

*Retention, full copy interval, what is always kept and what is stored.*

### Phone

Below `sm`: the version list is cards (`ResponsiveList`); filters open in a sheet; before and after are stacked, before first; the deleted-concept panel and the element list are full-screen sheets; restore dialogs are full screen; touch targets are 44 px. All screens are added to `scripts/ux-screens/web.mjs`.

### Differences from the mocks

- The model page has more tabs than the mocks show ("Run report"). `History` goes after `Metrics`.
- The ontology page has the tabs Graph, Glossary, Verified queries, Review and Doctor. `History` is added before Doctor; the tab names in mock 07 are not those of the product.
- "Verified queries that use this metric" means: verified queries that read a field the metric reads (F18). A restore does not validate them by itself; the web offers it.
- "A business concept maps to this metric" means a concept mapping over a field the metric reads.
- Mock 05 says that verified queries are still valid after a restore. The product does not: they are "Not validated" until somebody validates them.
- Mock 02 names no version on "Restore the whole model to an earlier version". The product names it.
- In mock 07 the panel stands beside the list. The product opens it over the list, from the right.
- In mock 07, "Customer holds one Loyalty tier" belongs to Customer. A concept cannot be deleted while another names it, so a person removed it in an earlier version; `includeReferences` brings it back.
- Mock 03 has the model as the page title. The product has the element, with the model and the kind beneath it.
- The History tab reads "Showing 1 to 8 of 48" under the list, the wording of the other lists.
- On Administration → Change history, "Save Changes" is in the Retention card, not in the page header.
- The default period of the list is the last 90 days.

## Command line

Read-only, after `app auth login`:

```bash
app history list --model <id>                # or --ontology <id>; --limit 25, --json
app history show <version> --model <id>      # changed and affected elements; --json
```

A version `data_connected` is printed as "Data connected: <name of the semantic model>".

Times are printed in the time zone of the profile with the zone named, or in UTC with `--utc`; `--json` has them as the API gives them ([`TIME-ZONES.md`](TIME-ZONES.md), "Command line"). Restore and pin from the command line are out of scope.

## Observability

Logs: ids, versions, counts, codes and error kinds. Never a key list longer than 3, never text. No spans of its own and no new metric system.

## Test plan

| Level | What |
|---|---|
| Unit | Diff and rebuild (renames, reorders, rejections, domains, context); property test: random edits rebuild to the same hash; summary; refusal tables; retention selection |
| Integration | One version per write route; baseline; untracked gap; every restore refusal; dry runs write nothing; retention keeps the protected versions and every kept one rebuilds; deletion removes all history; no history text in audit rows or logs |
| Architecture | `change-history.spec.ts`: writers call the helper; only `change-history/` writes the tables; restore services imported only by their controllers and module; nothing under `mcp/`, `data-agent/`, `oauth/` or a job imports them; no MCP tool name contains `restore` |
| OpenAPI | `test/openapi`, real responses of the new routes |
| Web | Vitest of the list, diff view, dialogs, settings |
| Scale | `scripts/change-history-scale-check.mjs` |
| End to end | Edit, see, restore, rebuild ontology, in a headful browser |

## Rollout

1. Tables and pure library. 2. Recording, both layers (history starts to be written; nothing visible). 3. Read API. 4. Restore APIs and pins. 5. Retention and settings. 6. Web. 7. CLI, end-to-end proof, screenshots, rules.

Retention ships before the screens, so history never grows without a limit in a released version.

## Known limits

What the build does not do, or does differently from what a person could expect.

**History and storage**

- History starts at the first write or read after the upgrade. Earlier changes cannot be shown or restored.
- Recording cannot be switched off.
- Several bulk writes of many elements before the next full copy make each following write slower, because the state is rebuilt from the last full copy first ([Limits](#limits)).
- Very large histories were not load-tested beyond the sizes in [Limits](#limits), and several people at once were not tested.
- After a version was deleted by age, an element that comes back later (when the deleted version was the one that removed it) starts a new history. Its older entries stay under the old one.
- A version that changed more than 5,000 elements lists none of them. Its page reads them from the two full copies, search by element name does not find it, and an element that comes back after it can start a new history.
- A renamed business relationship is recorded as one removed and one added.
- A business import records no file name. So does an import of pasted text in a semantic model.

**Restore**

- The ends of a relationship are not translated after a dataset rename: the restore is refused with `RESTORE_PARENT_MISSING`.
- A dataset that was removed and is restored does not get its business domain back. Restore the domains for that.
- A whole-model restore runs no statement on the data source. Check results are those of the old version, and whether the tables of a query dataset still exist is not looked up.
- A whole-model restore lists only the verified queries that read a dataset or field it removes, renames or changes. A change of a metric alone lists none, unlike the restore of that one metric.
- What the seed wrote is not brought back with a restored concept, so `refresh_descriptions` may skip it.
- A restore validates no verified query and rebuilds no ontology by itself.

**Screens and tools**

- "Used by" is what uses an element today, not at that version.
- "Compare two versions" offers the newest 100 versions; an older one is opened with "Compare with current" on its page.
- The command line reads only.

## Out of scope

- Versioning of verified queries, value index, chats, settings, sources or the graph.
- Branches, drafts, approvals or merge of two versions.
- Undo of a model or ontology deletion.
- Restore of several chosen elements in one write.
- Export of history. Notifications of changes.
- Restore from the command line or from an AI client.
