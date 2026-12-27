# Business-first ontology

**Status:** Proposed, waiting for the owner's approval. Nothing is built. No issue is filed.
**Date:** 2026-12-27. **Read against:** `main` at commit `12a1458`.

The images are [design mocks](../ux/mocks/business-first-ontology/README.md), not screenshots of the product. All names and figures in them are invented sample data.

Contents: [1 Summary](#1-summary) · [2 Why](#2-why) · [3 Today](#3-what-exists-today-and-what-is-missing) · [4 The journey](#4-the-journey-screen-by-screen) · [5 How it works](#5-how-it-works) · [6 Alternatives](#6-alternatives-considered-and-rejected) · [7 Rules](#7-rules-kept-and-rules-that-change) · [8 Privacy](#8-privacy-and-security) · [9 Settings](#9-settings) · [10 Risks](#10-limits-risks-and-rollback) · [11 Tests](#11-tests-and-how-it-is-measured) · [12 Plan](#12-plan) · [13 Out of scope](#13-out-of-scope)

---

## 1. Summary

**Recommendation: build it, as one epic of ten child issues.**

**What.** A person will be able to create an ontology from the business, with no data model. They will describe concepts, attributes and relationships in a form. People will explore it and ask questions. The Data Agent will say which data is missing. A new Data gaps tab will count what was asked for. Later, a semantic model will be connected and a person will confirm which tables and fields belong to each concept.

**Why.** Some teams know their process before they have the data model for it. Today Knecta needs the data model first.

**How.** Most of the business layer already exists. It can already hold concepts with no data, and it shows them as "No data yet". The work is to remove the need for a semantic model, add a plain form, name missing data precisely, count it, and help connect data later.

### What I need from you

| # | Decision | My recommendation | What you give up |
|---|---|---|---|
| 1 | Allow an ontology without a semantic model ("Business only") | Yes | Every feature that assumes a model needs an empty state |
| 2 | Source and expression stay required in the semantic model. No "planned" datasets | Yes | Nobody can sketch future tables inside Knecta |
| 3 | Partial answers in Standard mode, with a switch `dataAgent.guards.partialAnswer.enabled`, default on, on Administration > Agent configuration | Yes | **This is not measured.** No paid answer benchmark is planned. If you prefer caution, ship it off |
| 4 | Data gaps are visible to everyone who can view the ontology, as counts only | Yes | With few users, a count of "1 person" may let a colleague guess who asked |
| 5 | A match between a concept and data always needs a person's confirmation | Yes | Connecting takes a few minutes of review |
| 6 | No model call for the match suggestions in the first version | Yes | Suggestions will be weaker where names and descriptions are poor |
| 7 | Ten child issues, not the five we discussed. The repository works with one issue per pull request | Yes | More pull requests to follow |

### Two limits to know before you approve

| Limit | What it means | My recommendation |
|---|---|---|
| A connected semantic model cannot be disconnected or swapped | If the wrong model is chosen, the way out is to export the business ontology, create a new ontology and import it. Chats and gap counts do not move | Accept in the first version. Add a swap later if it happens |
| Gap history for older questions is partial | A rebuild of usage records can recover missing **concepts** from stored answers. It cannot recover missing **attributes**, because older answers never recorded them | Accept |

---

## 2. Why

The use case, in your words:

> "I will have users that will need a business representation of their processes but don't have yet the data model to support it, but they want to see it in our tool and if someone ask a question the Data Agent can say I don't have the data for it that way we can identify data gaps this would be a common use case"

The cycle this creates:

```mermaid
flowchart LR
  A[Define the process] --> B[People ask questions]
  B --> C[The gap shows]
  C --> D[Data arrives]
  D --> E[Connect it to the concepts]
  E --> F[Questions get answered]
  F --> B
```

The order matters. The list of data gaps tells the data team what to bring in next, based on what people asked for.

---

## 3. What exists today and what is missing

| Area | Today | Missing | Where |
|---|---|---|---|
| Creating an ontology | `semanticModelId` is required, and the model must be `ready` | An ontology with no model | [`create-ontology.dto.ts`](../../apps/api/src/ontologies/dto/create-ontology.dto.ts), `modelToBuild` in [`ontologies.service.ts`](../../apps/api/src/ontologies/ontologies.service.ts) |
| Database | `ontologies.semantic_model_id` is `NOT NULL`, delete is restricted | A nullable column | [`schema.prisma`](../../apps/api/prisma/schema.prisma) |
| Web dialog | With no ready model it says to create a semantic model first | A second way to start | [`CreateOntologyDialog.tsx`](../../apps/web/src/components/ontologies/CreateOntologyDialog.tsx) |
| Concepts without data | Concepts, attributes and relationships can exist with no mapping. Status is derived in code: No data yet, Partly mapped, Sources disagree, Mapped | Nothing | [`mapping-status.ts`](../../apps/api/src/ontologies/business/mapping-status.ts) |
| Creating a concept | `POST .../business/concepts` creates one concept per call. The whole layer is validated, so a role must name a declared or built-in concept | A form. The web has no button that creates a concept, only import and YAML editing | [`business-ontology.controller.ts`](../../apps/api/src/ontologies/business/business-ontology.controller.ts), [`ImportBusinessDialog.tsx`](../../apps/web/src/components/ontologies/business/ImportBusinessDialog.tsx), [`ConceptYamlTab.tsx`](../../apps/web/src/components/ontologies/business/ConceptYamlTab.tsx) |
| Data Agent with no model | Fails with "Semantic model not found". With 0 datasets it answers "No datasets found in the ontology..." before any routing | A path that answers from the business model | [`agent.service.ts`](../../apps/api/src/data-agent/agent/agent.service.ts) |
| Missing concept | A required measure or entity that names a concept with no data is refused: "The business model defines Supplier, but no data is mapped to it yet." The definition is shown and no query runs | Nothing | [`concept-coverage.ts`](../../apps/api/src/data-agent/agent/utils/concept-coverage.ts) |
| Missing attribute or filter value | Does **not** block. It is counted as unresolved and left to later checks. A missing attribute is not named as a data gap | Naming it | the same file |
| Partial answers | Standard mode refuses the whole question. Deep research can report what it could not answer | A partial answer in Standard mode | [`DATA_AGENT_RESEARCH.md`](DATA_AGENT_RESEARCH.md) |
| Definition questions | The `information` route explains them from the business model | Nothing | [`information.ts`](../../apps/api/src/data-agent/agent/utils/information.ts) |
| What could not be answered | Answers > Insights lists it by missing concept. It needs `data_agent:diagnostics` (Admin only) and counts only what people asked | A list for the people who own the ontology, including items not asked yet | [`ANSWERS.md`](ANSWERS.md) |
| Usage records | One record per finished answer, with the elements used (names and codes, never a question). A refusal keeps its reason code but no element | The missing elements | [`QUESTION-USAGE.md`](QUESTION-USAGE.md), [`derive-usage.ts`](../../apps/api/src/data-agent/usage/derive-usage.ts) |
| Seed modes | `map_unmapped` connects a concept only when its name equals the name the seed would give the dataset. `add_missing` adds concepts only for datasets no mapping names | Matching a person's words to data. A person-made "Supplier" over `vendor_master` is not matched, and `add_missing` would add a second concept, `VendorMaster` | [`business-seed.ts`](../../apps/api/src/ontologies/business/business-seed.ts) |
| Rebuild | Never deletes or changes a concept | Nothing | [`ONTOLOGY.md`](ONTOLOGY.md) |

---

## 4. The journey, screen by screen

The sample story: Supplier management at a company that buys goods and services.

### Step 1. Start from the business

**Who:** a process owner with `ontologies:write`. **Does:** chooses "From the business", names the ontology, creates it.

<img src="../ux/mocks/business-first-ontology/01-start-from-the-business-dark.png" alt="Design mock: the New ontology dialog with two starting points, From a semantic model and From the business, the second selected" width="900">

*The dialog will ask where to start. "From the business" needs only a name and a description.*

**New:** the choice, and creating with no model. **Exists:** the ontology list and the semantic model path.

### Step 2. Describe a concept

**Who:** the process owner. **Does:** fills in a form in the team's words. No tables, no SQL, no YAML.

<img src="../ux/mocks/business-first-ontology/02-new-concept-dark.png" alt="Design mock: the New concept form for Supplier with domain, meaning, other names, four attributes and two relationships" width="900">

*Name, domain, meaning, other names, attributes with a kind of value and an identifier, and relationships as sentences.*

**New:** the form, and saving everything in one write. **Exists:** concepts, domains, synonyms, validation, change history.

### Step 3. See the business model

**Who:** anyone who can view the ontology. **Does:** explores the graph.

<img src="../ux/mocks/business-first-ontology/03-graph-without-data-dark.png" alt="Design mock: the Supplier management graph with six concepts, all marked No data yet, a Business only chip and a banner saying no data is connected" width="900">

*Every concept is dashed and says "No data yet". The banner points to the data gaps.*

**New:** the "Business only" chip, the banner, "Connect data", "New concept", the Data gaps tab. **Exists:** the graph views, search by meaning, the status legend.

### Step 4. Someone asks a question

**Who:** any user with access to the Data Agent. **Does:** asks in plain words.

<img src="../ux/mocks/business-first-ontology/04-question-without-data-dark.png" alt="Design mock: a chat answer saying there is no data yet, listing Supplier, Contract End date and Supplier Risk level, with two questions that can be answered now" width="900">

*The agent says it understood, names each missing item, runs no query and offers questions it can answer.*

**New:** answering with no model, naming missing attributes, the list of missing items, the follow-up questions. **Exists:** the refusal for a concept with no data, and definition answers.

### Step 5. The gaps show

**Who:** the data team or the process owner. **Does:** opens Data gaps and decides which data to bring in first.

<img src="../ux/mocks/business-first-ontology/05-data-gaps-dark.png" alt="Design mock: the Data gaps tab with 32 of 32 items without data, 18 questions, 7 people, and a table sorted by number of questions" width="900">

*Most asked for first. Counts only: never who asked, never the text of a question.*

**New:** the whole tab and its download. **Exists:** the usage record it is built on.

### Step 6. Data arrives. Choose the model

**Who:** a person with `ontologies:write` and `semantic_models:read`, after a semantic model for the data exists. **Does:** picks the model and presses "Find matches".

<img src="../ux/mocks/business-first-ontology/06-connect-data-dark.png" alt="Design mock: the Connect data dialog listing three semantic models and what happens to the person's work" width="900">

*The dialog states that concepts stay as they are, nothing is matched without confirmation, and the model stays connected.*

"Find matches" connects the model to the ontology and builds the graph from it in the background. The matching comes after. The connection is kept even if the person confirms no match (see [Limits](#10-limits-risks-and-rollback)). The dialog says so. What the "Reviewed" chip means is settled in BF.10.

**New:** connecting a model to an existing ontology. **Exists:** semantic models and the build steps.

### Step 7. Confirm the matches

**Who:** the same person. **Does:** checks each suggestion, changes what is wrong, confirms, connects.

<img src="../ux/mocks/business-first-ontology/07-confirm-matches-dark.png" alt="Design mock: the Connect concepts to data page matching Supplier to vendor_master, with field suggestions marked strong, check or no match" width="900">

*Each suggestion says why. "Risk level" has no field and stays "No data yet". A relationship uses a join the semantic model already declares.*

**New:** the suggestions, this screen and the apply step. **Exists:** the mappings it writes, and derived status.

### Step 8. The graph has data

**Who:** everyone. **Does:** sees what now has data and what does not.

<img src="../ux/mocks/business-first-ontology/08-graph-with-data-dark.png" alt="Design mock: the same graph with four concepts solid and marked Mapped or Partly mapped, and Risk assessment and Invoice still dashed" width="900">

*21 of 32 items have data. The rest stay as gaps. Nothing was deleted or regenerated.*

**New:** the summary banner. **Exists:** the statuses.

### Step 9. The same question, answered in part

**Who:** the person who asked before. **Does:** asks again.

<img src="../ux/mocks/business-first-ontology/09-partial-answer-dark.png" alt="Design mock: a table of five suppliers with contracts ending soon, and a warning that the answer cannot say which are high risk" width="900">

*The part with data is answered. The missing part is stated, not guessed.*

The left-out part is said **first**, above the table, so nobody reads the list as if it were filtered by risk.

**New:** the partial answer. **Exists:** the answer, the table and the verification chip.

### Step 10. The list gets shorter

**Who:** the data team. **Does:** looks at what is left.

<img src="../ux/mocks/business-first-ontology/10-data-gaps-after-dark.png" alt="Design mock: the Data gaps tab after connecting, with 11 of 32 items without data and Supplier Risk level first" width="900">

*An item leaves the list on its own when it gets data. Nobody closes it by hand.*

**New and exists:** as in step 5.

### On a phone

<table>
<tr>
<td><img src="../ux/mocks/business-first-ontology/11-phone-model-dark.png" alt="Design mock: phone list of six concepts, all marked No data yet" width="260"><br><i>Browsing the model and adding a concept.</i></td>
<td><img src="../ux/mocks/business-first-ontology/12-phone-question-dark.png" alt="Design mock: phone chat answer saying there is no data yet and listing the missing items" width="260"><br><i>Asking, and seeing what is missing.</i></td>
<td><img src="../ux/mocks/business-first-ontology/13-phone-data-gaps-dark.png" alt="Design mock: phone Data gaps list with bars for the number of questions" width="260"><br><i>The gaps, most asked for first.</i></td>
</tr>
</table>

There is no phone mock of the matching screen (step 7). It will still have to work on a phone, with 44 px touch targets.

---

## 5. How it works

### 5.1 An ontology without a semantic model

- `ontologies.semantic_model_id` will become nullable. The migration only relaxes the constraint.
- No new status. A business-only ontology will be `ready` at once. No build job runs. The web will show a "Business only" chip.
- `POST /api/ontologies` will take `semanticModelId` as optional.
- An ontology will still be tied to at most one semantic model.

What waits for data:

| Feature | Business-only behaviour |
|---|---|
| Business view, glossary, search, history | Works |
| Mapping and Physical views, verified queries, value index, rebuild, Ontology Doctor | Empty state: "Starts when data is connected". Their write and start routes answer 409 `ONTOLOGY_NO_SEMANTIC_MODEL` |
| Seeding concepts (`POST .../business/seed`) | 409 `ONTOLOGY_NO_SEMANTIC_MODEL` |
| Scheduled check-ups | Skip it |
| MCP `list_ontologies` | `datasetCount` 0 |
| MCP `list_concepts`, `get_concept` | Work |
| MCP `ask_question` | `cannot_answer` with `no_data_yet`, or `no_matching_data` when nothing matches |
| Deep research | The same refusal. No investigation starts |
| Benchmarks | Cannot use it |
| Home | Shows no model name, and no "out of date" notice |
| Starter questions | They are built from the model today, so the list is empty |

### 5.2 The concept form

| Field | Stored as |
|---|---|
| Name | Concept name, with the typed words kept as the display name |
| Domain | `knecta:domain` |
| What does it mean | Description |
| Also called | `knecta:synonyms` |
| Attribute: name, kind of value, identifier | A value type named `<Concept><Attribute>`, a relationship on the concept, and `identify_by`. The same shape the seed writes today ([`ONTOLOGY.md`](ONTOLOGY.md), "Seed (BO.5)") |
| Relationship: a sentence such as Supplier *holds* Contract | A link relationship with its verbalization |

| Kind of value in the form | Built-in Ossie value type |
|---|---|
| Text | `String` |
| Whole number | `Integer` |
| Decimal | `Decimal` |
| Yes/No | `Boolean` |
| Date | `Date` |
| Date and time | `DateTime` |

- One new write will save a concept, the value types of its attributes and its relationships together: one validated write, one version of change history.
- A relationship to a concept that does not exist yet can create it by name only, with no description, in the same write.
- The YAML tab stays. The form edits only what it shows. Rules, hierarchy and relationships with more than two roles are kept unchanged, and the form points to the YAML tab for them.
- The existing concept routes do not change.

### 5.3 New and changed routes

All paths start with `/api/ontologies`. Every change updates `docs/API.md` and the API reference.

| Route | Does | Permission | Errors |
|---|---|---|---|
| `POST /` (changed) | `semanticModelId` optional | `ontologies:write` | As today |
| `POST /:id/business/concepts/compose` | Create a concept with its attributes and relationships | `ontologies:write` | 428 no `If-Match` (layer version), 409 stale, 422 with `problems` |
| `PUT /:id/business/concepts/:name/compose` | Edit the same | `ontologies:write` | The same, and 404 |
| `GET /:id/data-gaps` (`from`, `to`, `domain`, `kind`, `sort`, `page`, `pageSize`) | Unmapped items with counts and totals | `ontologies:read` | 404 |
| `GET /:id/data-gaps/export?format=csv\|xlsx` | The same as a file | `ontologies:read` | 404 |
| `PUT /:id/semantic-model` `{ semanticModelId }` | Connect a model, 202, background | `ontologies:write` and `semantic_models:read` | 409 `ONTOLOGY_HAS_SEMANTIC_MODEL`, `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `SEMANTIC_MODEL_DELETING` |
| `POST /:id/business/mapping-suggestions` | Suggest matches. Writes nothing | `ontologies:write` | 409 `ONTOLOGY_NO_SEMANTIC_MODEL` |
| `POST /:id/business/mappings/apply` | Write the confirmed matches, all or nothing | `ontologies:write` | 428, 409 stale, 409 `ONTOLOGY_NO_SEMANTIC_MODEL`, 422 |

### 5.4 The Data Agent

**Business only.** Grounding reads the business layer as it does now. The router runs. Definition questions go to the information route. Every data question is refused in code with `no_data_yet`, naming each missing item. No SQL and no connection. If nothing in the business model matches, the reason is `no_matching_data`. This refusal will not depend on the concept coverage switch, because there is no data to fall back to.

**Attribute gaps.** A required attribute will count as missing when all three are true:

1. No dataset, field or metric in the context pack covers it.
2. It matches a business attribute or link.
3. That attribute or link has status `none`.

It is named as "Supplier · Risk level". An attribute that matches nothing in the business model behaves as today. Today the context pack carries concepts but not their attributes, so grounding has to add them.

Point 1 follows what the concept check does today: a field with a matching name counts as covering the phrase, even when the business attribute has no mapping.

**Partial answer in Standard mode.** When the missing item is only an extra (another column, a filter or a classification) and the main thing asked has data, the agent will answer the rest. It will say first what it left out. When the missing item is the measure or the main entity, or when that is not certain, the whole question is refused.

- Code decides, from an `essential` mark in the router's and planner's `requiredConcepts`. Unclear counts as essential.
- Never a substitute column.
- **Leaving out a filter changes which rows come back.** The sentence must say that the list is **not** filtered by it.
- `metadata.partialGaps` records it, and a caveat is always stored.
- Follow-up buttons only ask what can be answered now.
- Partial answers need the concept coverage guard to be on.

| Situation | What the agent will do | Message (short form) |
|---|---|---|
| Question asks what a term means | Explain from the business model | The definition |
| Nothing in the business model or the data matches | Refuse, `no_matching_data` | "The data available to me has nothing for ..." |
| Business only, data question | Refuse, `no_data_yet`, list each item | "The business model defines Supplier and Contract, but no data is mapped to them. I did not run a query." |
| Measure or main entity has no data | Refuse the whole question | The same |
| An extra column has no data | Answer the rest | "I cannot show the risk level: it has no data yet." |
| A filter or classification has no data | Answer the rest, say it is not applied | "This list is not filtered by risk level: it has no data yet. I cannot say which are high risk." |
| Not certain whether the item is essential | Refuse | As a refusal |
| Partial answer switched off | Refuse | As a refusal |
| Item matches nothing in the business model | As today | Unchanged |
| Deep research, business only | Refuse, no investigation | As a refusal |

### 5.5 Recording data gaps

The usage record will be extended. There is no new table.

| Item | Change |
|---|---|
| Element role | New value `missing` |
| Element kind | New value `attribute`, beside concept and relationship |
| What is stored | Only names of elements of the business model. A missing phrase that matches no element is not stored here. It stays in Administration > Answers > Insights |
| Refusals and partial answers | Both keep their missing items. Today a refusal keeps no element |
| "What is used" counts | Must leave `missing` rows out, so a gap never counts as use |
| When | After the answer, never awaited, no model call |
| Older answers | The derive version is raised. The existing usage rebuild, started by an administrator, fills missing **concepts** for answers that still exist. Attributes cannot be recovered |
| Benchmark chats | Never counted |

**Reading.** The list is every concept, attribute and relationship of the current layer with no data, joined with the number of questions, the number of people and when it was last asked, plus totals.

- An item leaves the list when its derived status is no longer `none`.
- Items not asked for yet stay, at the end of the list.
- One question can need several items, so row counts can add up to more than the total.
- If `dataAgent.usage.enabled` is off, the list still shows the items, without counts, and says why. The chat then does not say "Added to data gaps".
- There is no MCP tool for it.

### 5.6 Connecting data

```mermaid
sequenceDiagram
  participant P as Person
  participant API
  participant M as Semantic model
  P->>API: PUT /ontologies/:id/semantic-model
  API-->>P: 202, ontology is creating
  API->>M: build steps (graph from the model)
  API-->>P: ready
  P->>API: POST business/mapping-suggestions
  API-->>P: strong, check or none, with a reason
  P->>API: POST business/mappings/apply (confirmed only)
  API-->>P: statuses derived again
```

**Connect.** Only while no model is connected. The existing build steps run in the background, and the ontology is `creating` meanwhile, as in a rebuild. Nothing is seeded when the ontology has concepts. A failure leaves every concept as it was and can be retried. After a failure the ontology is `failed` until the retry succeeds, and questions are not answered meanwhile.

**Suggest.** Deterministic code. It compares names, other names, descriptions (with the embeddings that already exist), value kinds, keys and declared relationships. No chat model call, no warehouse read, no data value. Each suggestion is `strong`, `check` or `none`, with a reason code. The exact thresholds are settled in BF.9 against test fixtures.

**Confirm.** The person can change every table and field, or leave an item without data.

**Apply.** Only the confirmed matches, with `If-Match` on the layer version. All or nothing, one version of change history. Code writes the Ossie mapping. A business relationship is connected only through a declared relationship of the semantic model between the two datasets. Without one it stays "No data yet".

**No duplicates.** `add_missing` already skips a dataset that a mapping names. Run it after confirming the matches, not before.

**Later additions.** On an ontology that already has data, "Connect data" will open the same screen for the unmapped items, after the semantic model got new datasets and the ontology was rebuilt.

**Keep the concept.** When data arrives, the concept is never deleted and regenerated. Its definition, history, relationships and gap counts are kept.

---

## 6. Alternatives considered and rejected

| Alternative | Why rejected |
|---|---|
| Make source and expression optional in the semantic model | Breaks both Ossie schema versions. Every reader would need a rule for "nothing here". Risk of SQL for data that does not exist |
| Planned datasets beside the model | Describes tables, not the business. The Data Agent would not know them |
| A made-up table name as a placeholder | The agent would write SQL against nothing. The Ontology Doctor would report it as breaking |
| Delete the concept and regenerate it when data arrives | Loses the person's work |
| A new ontology status | Every status check would need it. "No model" already says it |
| An own table for gap events | The usage record already has retention, privacy rules and rebuild |
| Let a model map automatically | A wrong mapping gives wrong answers that look right |

---

## 7. Rules kept, and rules that change

**Kept:**

- Only a signed-in user with `ontologies:write` writes concepts and mappings, through the business controller and the seed.
- No MCP tool writes.
- Mapping status is derived in code. Nobody types it.
- A business relationship never becomes a join.
- A gap record, log or audit row holds no question text, SQL or value.
- PostgreSQL is the source of truth. Neo4j holds a projection.
- No screen reads the whole business layer. The new screens are paged or bounded.

**One rule changes.** The Data Agent rules in `AGENTS.md` say that when the ontology cannot answer, the agent says so, and "Do not add a fallback that answers a different question." They need one sentence allowing the partial answer in Standard mode: the left-out part is stated first, nothing is substituted, and code decides.

**Documents to update when built:** `AGENTS.md`, `docs/API.md`, `docs/specs/ONTOLOGY.md`, `DATA_AGENT.md`, `QUESTION-USAGE.md`, `ONTOLOGY-DOCTOR.md`, `MCP.md`, `SETTINGS.md`, `docs/ONTOLOGY-EXPERIENCE.md`, and the UX screenshots.

---

## 8. Privacy and security

| Topic | Rule |
|---|---|
| Who sees data gaps | Everyone with `ontologies:read`, which includes the Viewer and Contributor roles |
| What they see | Item names and counts. Never a person's name, a question, SQL or a value |
| Small counts | "1 person" may let a colleague guess who. This is decision 4 |
| Deleted chats | Their usage records stay and are still counted, as today |
| Deleted ontology | Its records are deleted with it |
| Download | Same content as the screen. No cell is read as a formula. Audited with ids, filters and counts only |
| New writes | `ontologies:write`, one change history version each, audited with ids, names and counts, never a description |
| Suggestions | Read metadata only. Nothing is sent to a chat model and nothing is read from the warehouse |

---

## 9. Settings

| Setting | Default | Meaning |
|---|---|---|
| `dataAgent.guards.partialAnswer.enabled` (new) | on | Standard mode may answer the part that has data. Off: the whole question is refused |
| `dataAgent.guards.conceptCoverage.enabled` (exists) | on | Off: no attribute gaps and no partial answers for ontologies with data. Business-only refusal is not affected |
| `dataAgent.usage.enabled` (exists) | on | Off: data gaps show items without counts |
| `dataAgent.usage.retentionDays` (exists) | 0, keep everything | Limits how far back counts go |

---

## 10. Limits, risks and rollback

| Risk or limit | Detail | Handling |
|---|---|---|
| Code that assumes a semantic model | Data Agent, Ontology Doctor, business layer reads, value index, verified queries, starter questions, home, MCP, web | BF.1 and BF.2 go through each with tests |
| Rollback | An earlier build fails on a business-only ontology | Connect or delete every business-only ontology before rolling back |
| No disconnect or swap | A wrong model stays connected | Export the business ontology and import it into a new one |
| Failed connect | The ontology is `failed` until a retry succeeds | Retry. Concepts are not touched |
| Rename | Counts are stored by name. Renaming a concept or attribute loses its count | Accept in the first version. Say it in the docs |
| Retention | If an administrator sets a retention, older counts disappear | The screen shows the period |
| Words | The names a person chose may not be the words others use | "Also called" helps |
| Same name, other meaning | A field with a matching name counts as covering an attribute | As today. Mapping it on the confirm screen settles it |
| Missing phrases outside the model | Not in Data gaps | Stays in Answers > Insights |
| Partial answers | Not measured by a paid benchmark | Decision 3. A switch turns it off |
| Large layers | Gap list and matching can be big | Paged list, bounded suggestions |

---

## 11. Tests and how it is measured

| What | How |
|---|---|
| Migration, routes, permissions, error codes | API unit and integration tests, the OpenAPI tests |
| Form, tabs, empty states, phone layout | Web tests. Screens added to `scripts/ux-screens/web.mjs`, headful |
| Coverage, essential mark, partial answer, refusal | Unit specs of the pure functions, with cases for "unclear" and filters |
| Business-only path | A spec that proves no SQL and no connection is opened |
| Matching | Fixtures with expected `strong`, `check` and `none` |
| Gap records | Specs that no question, SQL or value is stored, and that `missing` never counts as used |
| Prompt and routing changes | Component checks and offline specs. The paid answer benchmark will be reported as **not run** |

---

## 12. Plan

Proposed epic: **[EPIC BF] Business-first ontology**.

```mermaid
flowchart LR
  BF1[BF.1 No model] --> BF2[BF.2 Start and states]
  BF3[BF.3 One write] --> BF4[BF.4 Concept form]
  BF1 --> BF5[BF.5 Answer without data]
  BF5 --> BF6[BF.6 Partial answers]
  BF5 --> BF7[BF.7 Record and API]
  BF7 --> BF8[BF.8 Data gaps tab]
  BF1 --> BF9[BF.9 Connect and match]
  BF9 --> BF10[BF.10 Connect screens]
```

Every issue also needs typecheck, tests and its documents updated.

| Issue | Scope | Depends on | Acceptance criteria |
|---|---|---|---|
| **BF.1** Allow an ontology without a semantic model | db, api | none | Creating without a model gives `ready` with no build. Data-dependent writes answer 409 `ONTOLOGY_NO_SEMANTIC_MODEL`. Scheduled check-ups skip it. MCP and home work. Existing ontologies are unchanged |
| **BF.2** Start from the business, and business-only states | web | BF.1 | The dialog offers both starts. "Business only" chip and banner show. Each waiting view shows its empty state. Works on a phone |
| **BF.3** Save a concept with attributes and relationships in one write | api | none | Create and edit write once and record one version. A stale version is 409. A named-only concept is created when needed. Rules and hierarchy survive an edit |
| **BF.4** Concept form | web | BF.3 | A concept is created and edited without YAML. All six kinds of value work. What the form cannot show is kept and pointed to. Works on a phone |
| **BF.5** Answer without data and name missing attributes | api | BF.1 | A business-only question is refused with each missing item and no SQL, also with the coverage switch off. Definitions are answered. A missing attribute is named. Deep research starts no investigation |
| **BF.6** Partial answers in Standard mode | api, web | BF.5 | An extra is left out and said first. A filter is stated as not applied. A missing measure or entity, or an unclear case, refuses. Switch off refuses. `metadata.partialGaps` and a caveat are stored |
| **BF.7** Record missing items and the data gaps API | api | BF.5 | Only element names are stored. Refusals and partial answers both record. Rebuild fills missing concepts. Filters, paging, export and the usage-off case work |
| **BF.8** Data gaps tab and the missing-items card in chat | web | BF.7 | List, totals, period and download work. Items not asked yet show last. The chat lists missing items and only answerable follow-ups. Works on a phone |
| **BF.9** Connect a semantic model, suggest and apply matches | api | BF.1 | Connect runs the build steps and seeds nothing over existing concepts. Failure keeps concepts. Suggestions write nothing and call no chat model. Apply is all or nothing, one version. A relationship without a declared join stays unmapped |
| **BF.10** Connect data screens | web | BF.9 | A person chooses a model, sees that the connection is kept, reviews, changes and confirms matches. Unmatched items stay gaps. Works on a phone |

---

## 13. Out of scope

- Planned or placeholder datasets, and optional source or expression in the semantic model.
- More than one semantic model for an ontology.
- Disconnecting or swapping a connected model.
- Matching by a chat model.
- Creating concepts with AI from a description or a document.
- Editing hierarchy, rules or relationships with more than two roles in the form.
- Assigning, commenting on or closing a data gap by hand, and notifications about gaps.
- MCP tools that write, or that read data gaps.
- Benchmarks over a business-only ontology.
