# Business-first ontology

**Model the business first. Connect the data when it arrives.**

> Status: Built. Screenshots show sample data. How to use it: [the guide](../guides/BUSINESS-FIRST-ONTOLOGY.md). Epic: [#1226](https://github.com/marinoscar/knecta/issues/1226)
>
> **Partial answers are off by default.** Knecta only records what was missing (mode `observe`) and does not change the answer. Their effect on answer accuracy has **not been measured**: no paid benchmark was run.

Business-first ontology lets a team describe how its business works before there is a data model for it. It is for process owners who define the process, business users who ask about it, and data teams who decide which data to bring in. Knecta explains the business, says plainly when data is missing, records what was asked for, and helps connect the data later.

<img src="../ux/screenshots/web-ontology-connected-graph-desktop-dark.png" alt="The Supplier management graph with four concepts solid and marked Mapped or Partly mapped, and Risk assessment and Invoice still dashed" width="900">

*A business model with data connected to part of it. Solid cards have data. Dashed cards are still data gaps.*

Contents: [Overview](#overview) · [Key capabilities](#key-capabilities) · [Who benefits](#who-benefits) · [Product walkthrough](#product-walkthrough) · [What it builds on](#what-it-builds-on) · [How it works](#how-it-works) · [Protecting the Data Agent](#protecting-the-data-agent) · [Change history and audit trail](#change-history-and-audit-trail) · [Key design decisions](#key-design-decisions) · [Alternatives considered](#alternatives-considered) · [Design principles](#design-principles) · [Privacy and security](#privacy-and-security) · [Settings](#settings) · [Limits and rollback](#limits-and-rollback) · [Tests and measurement](#tests-and-measurement) · [Delivery plan](#delivery-plan) · [Out of scope](#out-of-scope)

---

## Overview

Many organizations understand their processes well before they have data that describes them. A catalog that starts from tables has nowhere to put that knowledge, and a question about missing data goes unrecorded or unexplained.

Business-first ontology starts from the other end. The business model comes first. Every concept without data is visible as such, and every question that needs it becomes evidence for what to build next.

```mermaid
flowchart LR
  A[Define the process] --> B[People ask questions]
  B --> C[The gap shows]
  C --> D[Data arrives]
  D --> E[Connect it to the concepts]
  E --> F[Questions get answered]
  F --> B
```

## Key capabilities

| Capability | What it does |
|---|---|
| **Start without data** | Create an ontology with no semantic model. It is ready at once and marked "Business only". |
| **Describe the business in plain words** | A form for concepts, attributes and relationships. No tables, SQL or YAML. |
| **Honest answers** | The Data Agent explains definitions, names each missing item and runs no query it cannot support. |
| **Actionable data gaps** | A list of what has no data, ordered by how often it was asked for, as counts only. |
| **Guided connection** | Suggested matches between concepts and tables, each with a reason. A person confirms every one. |
| **Partial answers** | Only after an administrator switches it on: where an extra detail has no data, answer the rest and say first what was left out. Not yet measured by a benchmark. |

## Who benefits

| Audience | What they can do |
|---|---|
| **Process owners** | Record how a process works, in the team's words, and share it before any data work starts |
| **Business users** | Explore the model, ask about it, and learn what can and cannot be answered yet |
| **Data teams** | See which missing items people ask for, choose what to bring in, and connect it to the existing model |

---

## Product walkthrough

The sample story is Supplier management at a company that buys goods and services.

### Begin with the business, not the database

<img src="../ux/screenshots/web-ontology-new-business-desktop-dark.png" alt="The New ontology dialog with two starting points, From a semantic model and From the business, the second selected" width="900">

*A new ontology asks where to start. "From the business" needs only a name and a description.*

### Describe each concept the way the team talks about it

<img src="../ux/screenshots/web-ontology-concept-form-desktop-dark.png" alt="The New concept form for Supplier with domain, meaning, other names, four attributes and two relationships" width="900">

*Name, domain, meaning, other names, attributes with a kind of value and an identifier, and relationships written as sentences.*

### See the whole process at once

<img src="../ux/screenshots/web-ontology-business-only-graph-desktop-dark.png" alt="The Supplier management graph in full screen with six concepts, all dashed and marked No data yet" width="900">

*The graph is usable from the first day. Every concept without data is dashed and says "No data yet".*

### Ask questions and get a straight answer

<img src="../ux/screenshots/web-agent-missing-data-desktop-dark.png" alt="A chat answer that says no data is mapped, lists Supplier, Contract End date and Supplier Risk level, and offers two questions that can be answered now" width="900">

*The agent names each missing item, runs no query and offers questions it can answer now.*

### Turn unanswered questions into priorities

<img src="../ux/screenshots/web-ontology-data-gaps-desktop-dark.png" alt="The Data gaps tab with 32 of 32 items without data, 18 questions, 7 people, and a table sorted by number of questions" width="900">

*Most asked for first. Counts only: never who asked, never the text of a question.*

### Connect data when it arrives

<img src="../ux/screenshots/web-ontology-connect-data-desktop-dark.png" alt="The Choose a semantic model dialog listing two semantic models, what happens next, and that the choice is for good" width="900">

*Choose the semantic model that describes the data. The dialog states that concepts stay as they are, nothing is matched without confirmation, more tables can be added to the model later, and there is no switching to another one.*

"Use <model>" connects the model to the ontology and builds the graph from it in the background. Matching comes after. The connection is kept even when no match is confirmed (see [Limits and rollback](#limits-and-rollback)).

### Stay in control of every match

<img src="../ux/screenshots/web-ontology-connect-concepts-desktop-dark.png" alt="The Connect concepts to data page matching Supplier to vendor_master, with field suggestions marked Strong match, Check this one or No match" width="900">

When no table fits, the person chooses one themselves, adds the missing table to the semantic model (and comes back to the concept), or leaves the concept without data. A changed semantic model is taken in by rebuilding the ontology from the same page; the choices made so far are kept.

*Each suggestion says why. "Risk level" has no field and stays "No data yet". A relationship uses a join the semantic model already declares.*

### Watch the model come to life

<img src="../ux/screenshots/web-ontology-connected-graph-desktop-dark.png" alt="The Supplier management graph with four concepts solid and marked Mapped or Partly mapped, and Risk assessment and Invoice still dashed" width="900">

*Four of seven concepts have data now, two of them in part. The rest stay visible as gaps. Nothing is deleted or regenerated.*

### Get what can be answered, with the gap stated first

<img src="../ux/screenshots/web-agent-partial-answer-desktop-dark.png" alt="A chat answer that says first that it cannot tell which suppliers are high risk, then a table of three suppliers with contracts ending soon and a card with the item left out" width="900">

*The left-out part is said first, above the table, so the list is not read as if it were filtered by risk. Partial answers are an administrator's choice and are off by default.*

### Follow the list as it gets shorter

<img src="../ux/screenshots/web-ontology-connected-gaps-desktop-dark.png" alt="The Data gaps tab after connecting, with 13 of 32 items without data and Supplier Risk level first" width="900">

*An item leaves the list on its own when it gets data. Nobody closes it by hand.*

### Know who did what

<img src="../ux/screenshots/web-ontology-connected-history-desktop-dark.png" alt="The History tab listing the concepts people added, the semantic model that was connected and the four mappings, each with a person and a time" width="900">

*Every concept, the connection and the confirmed matches are versions with a person and a time. See [Change history and audit trail](#change-history-and-audit-trail).*

### Use it on a phone

<table>
<tr>
<td><img src="../ux/screenshots/web-ontology-business-only-phone-dark.png" alt="The list of concepts on a phone, all marked No data yet" width="260"><br><i>Browse the model and add a concept.</i></td>
<td><img src="../ux/screenshots/web-agent-missing-data-phone-dark.png" alt="A chat answer on a phone listing the missing items, each with No data yet" width="260"><br><i>Ask, and see what is missing.</i></td>
<td><img src="../ux/screenshots/web-ontology-data-gaps-phone-dark.png" alt="The Data gaps list on a phone with bars for the number of questions" width="260"><br><i>Check the gaps, most asked for first.</i></td>
</tr>
</table>

---

The sections below give the technical detail. The design previews the screens were built from are in [`docs/ux/mocks/business-first-ontology`](../ux/mocks/business-first-ontology/README.md).

## What it builds on

The business layer already held concepts with no data and showed them as "No data yet". This table compares Knecta before this feature (commit `12a1458`, 2026-12-27) with what the feature added.

| Area | Before | What this feature added | Where |
|---|---|---|---|
| Creating an ontology | `semanticModelId` is required, and the model must be `ready` | An ontology with no model | [`create-ontology.dto.ts`](../../apps/api/src/ontologies/dto/create-ontology.dto.ts), `modelToBuild` in [`ontologies.service.ts`](../../apps/api/src/ontologies/ontologies.service.ts) |
| Database | `ontologies.semantic_model_id` is `NOT NULL`, delete is restricted | A nullable column | [`schema.prisma`](../../apps/api/prisma/schema.prisma) |
| Web dialog | With no ready model it says to create a semantic model first | A second way to start | [`CreateOntologyDialog.tsx`](../../apps/web/src/components/ontologies/CreateOntologyDialog.tsx) |
| Concepts without data | Concepts, attributes and relationships can exist with no mapping. Status is derived in code: No data yet, Partly mapped, Sources disagree, Mapped | Used as it is | [`mapping-status.ts`](../../apps/api/src/ontologies/business/mapping-status.ts) |
| Creating a concept | `POST .../business/concepts` creates one concept per call. The whole layer is validated, so a role must name a declared or built-in concept | A form. The web has no button that creates a concept, only import and YAML editing | [`business-ontology.controller.ts`](../../apps/api/src/ontologies/business/business-ontology.controller.ts), [`ImportBusinessDialog.tsx`](../../apps/web/src/components/ontologies/business/ImportBusinessDialog.tsx), [`ConceptYamlTab.tsx`](../../apps/web/src/components/ontologies/business/ConceptYamlTab.tsx) |
| Data Agent with no model | Fails with "Semantic model not found". With 0 datasets it answers "No datasets found in the ontology..." before any routing | A separate module that answers from the business model | [`agent.service.ts`](../../apps/api/src/data-agent/agent/agent.service.ts) |
| Missing concept | A required measure or entity that names a concept with no data is refused: "The business model defines Supplier, but no data is mapped to it yet." The definition is shown and no query runs | Used as it is | [`concept-coverage.ts`](../../apps/api/src/data-agent/agent/utils/concept-coverage.ts) |
| Missing attribute or filter value | Does **not** block. It is counted as unresolved and left to later checks. A missing attribute is not named as a data gap | Naming it | the same file |
| Partial answers | Standard mode refuses the whole question. Deep research can report what it could not answer | A partial answer in Standard mode | [`DATA_AGENT_RESEARCH.md`](DATA_AGENT_RESEARCH.md) |
| Definition questions | The `information` route explains them from the business model | Used as it is where there is data. An ontology with no model words definitions with its own prompt | [`information.ts`](../../apps/api/src/data-agent/agent/utils/information.ts) |
| What could not be answered | Answers > Insights lists it by missing concept. It needs `data_agent:diagnostics` (Admin only) and counts only what people asked | A list for the people who own the ontology, including items not asked yet | [`ANSWERS.md`](ANSWERS.md) |
| Usage records | One record per finished answer, with the elements used (names and codes, never a question). A refusal keeps its reason code but no element | The missing elements | [`QUESTION-USAGE.md`](QUESTION-USAGE.md), [`derive-usage.ts`](../../apps/api/src/data-agent/usage/derive-usage.ts) |
| Seed modes | `map_unmapped` connects a concept only when its name equals the name the seed would give the dataset. `add_missing` adds concepts only for datasets no mapping names | Matching business words to data. A hand-made "Supplier" over `vendor_master` is not matched, and `add_missing` would add a second concept, `VendorMaster` | [`business-seed.ts`](../../apps/api/src/ontologies/business/business-seed.ts) |
| Rebuild | Never deletes or changes a concept | Used as it is | [`ONTOLOGY.md`](ONTOLOGY.md) |

## How it works

### An ontology without a semantic model

- `ontologies.semantic_model_id` is nullable. The migration only relaxed the constraint.
- No new status. A business-only ontology is `ready` at once. No build job runs. The web shows a "Business only" chip.
- `POST /api/ontologies` takes `semanticModelId` as optional.
- An ontology is still tied to at most one semantic model.
- It is available in the Data Agent from the start (BF.5), and can be switched off and on like any other.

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
| Starter questions | At most 6 about definitions ("What is a Supplier?"), or an empty list |

#### The screens (BF.2)

Built. The rule and the texts are in [`businessOnly.tsx`](../../apps/web/src/components/ontologies/businessOnly.tsx); [ONTOLOGY.md](ONTOLOGY.md#3-ontologydetailpage) lists what each place shows.

- **New ontology** offers both starts. From a semantic model stays the default while a ready model exists. The other two say that a semantic model is chosen later, to answer with data (#1507).
- **The ontology page** has the chips "Business only" and "No data connected", and on the Graph tab the four steps to an answer with data (#1507). What needs data says "Starts when data is connected", with no button that would be refused.
- **An ontology with no concepts** offers **New concept** and, second, the import.
- **The Data Agent switch** is on from the start and works as for any other ontology (BF.5).

<img src="../ux/screenshots/web-ontology-business-only-desktop-dark.png" alt="The Supplier management ontology with the chips Business only and No data connected and the four steps to an answer with data" width="900">

*The page of a business-only ontology.*

#### Data gaps and missing items in a chat (BF.8)

Built in the web app. It reads the routes and the answer metadata of BF.6 and BF.7.

**The Data gaps tab** (`?section=gaps`) is on the page of every ontology, with or without data, for everyone with `ontologies:read`.

- Three totals, then the items: a table on a wide screen, cards below `md`. Period, domain, kind and order are in the address. The download has the same filters, as Excel or CSV.
- A row opens the item in the concept drawer. Back returns to the list as it was.
- The period starts at the person's midnight and includes today.
- Every number comes from the API. The page says "This page shows counts only, never who asked or the text of a question."

| State | What it says |
|---|---|
| Counts are not recorded | The items without counts, and the reason: recording is switched off, or no question was recorded yet |
| The period has answers from before gaps were recorded (`summary.olderAnswersNotCounted`) | "Answers from before data gaps were recorded are not counted." A person with `data_agent:diagnostics` also gets a link to **Rebuild usage** (Administration, Answers, Settings) for this ontology. The rebuild adds the concepts those answers needed, not the attributes or relationships. Not shown while recording is switched off |
| Every item has data | "Every item has data" |
| No concepts | "No concepts yet" |

**In a chat**, a refusal lists "What this question needs" and a partial answer lists "What this answer leaves out". Each item opens the concept. A refusal shows its name and kind, because the text above has the definition; a partial answer shows the definition.

| Metadata of the answer | What shows |
|---|---|
| `cannotAnswer.concepts`, with `businessOnly` or `dataGaps` | The missing items |
| `cannotAnswer.concepts` alone: a refusal stored before this change | As before, no list |
| `partialGaps` | What the answer leaves out |
| `dataGaps` alone (mode `observe`) | As before, no list |

- "Added to data gaps" shows only while question usage is recorded, and never in a benchmark chat.
- A shared chat shows the items without links.

**Connect data** beside the period opens the same dialog or screen as the button in the page header (BF.10), for a person who may connect data and while a concept has none.

<img src="../ux/screenshots/web-ontology-data-gaps-desktop-dark.png" alt="The Data gaps tab of the Supplier management ontology with three totals and the items by number of questions" width="900">

*The Data gaps tab. The items most asked for come first.*

<img src="../ux/screenshots/web-agent-missing-data-desktop-dark.png" alt="A chat answer that says no data is mapped and lists Supplier, Contract End date and Supplier Risk level, each with No data yet" width="900">

*A question that needs data nobody has connected.*

### The concept form

| Field | Stored as |
|---|---|
| Name | Concept name, with the typed words kept as the display name |
| Domain | `knecta:domain` |
| What does it mean | Description |
| Also called | `knecta:synonyms` |
| Attribute: name, kind of value, identifier | A value type named `<Concept><Attribute>`, a relationship on the concept, and `identify_by`. The same shape the seed writes ([`ONTOLOGY.md`](ONTOLOGY.md), "Seed (BO.5)") |
| Relationship: a sentence such as Supplier *holds* Contract | A link relationship with its verbalization |

| Kind of value in the form | Built-in Ossie value type |
|---|---|
| Text | `String` |
| Whole number | `Integer` |
| Decimal | `Decimal` |
| Yes/No | `Boolean` |
| Date | `Date` |
| Date and time | `DateTime` |

- One write (`compose`) saves a concept, the value types of its attributes and its relationships together: one validated write, one version of change history.
- A relationship to a concept that does not exist yet can create it by name only, with no description, in the same write.
- The YAML tab stays. The form edits only what it shows. Rules, hierarchy and relationships with more than two roles are kept unchanged, and the form points to the YAML tab for them.
- The existing concept routes do not change.

**The screen (BF.4).** `apps/web/src/components/ontologies/business/conceptForm/`; how it looks and behaves is in [`UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md), "Concept form".

- A new row left empty is not sent. A problem of the API (`attributes[1].displayName`) is placed on the row it came from, also when empty rows were left out.
- Descriptions of attributes and relationships are not shown, and are sent back as they were read.
- An attribute or relationship that is removed takes its link to data with it. The form says so before the save and can put it back.
- On 409 the form reads the model again and keeps the typed text. When this concept did not change, the next save goes through; when it did, the person loads the new state or keeps their text.

![The New concept form](../ux/screenshots/web-ontology-concept-form-desktop-dark.png)

### New and changed routes

All paths start with `/api/ontologies`. Every change updates `docs/API.md` and the API reference.

| Route | Does | Permission | Errors |
|---|---|---|---|
| `POST /` (changed) | `semanticModelId` optional | `ontologies:write` | As before |
| `POST /:id/business/concepts/compose` | Create a concept with its attributes and relationships | `ontologies:write` | 428 no `If-Match` (layer version), 409 stale, 422 with `problems` |
| `PUT /:id/business/concepts/:name/compose` | Edit the same | `ontologies:write` | The same, and 404 |
| `GET /:id/data-gaps` (`from`, `to`, `domain`, `kind`, `sort`, `page`, `pageSize`) | Unmapped items with counts and totals | `ontologies:read` | 404 |
| `GET /:id/data-gaps/export?format=csv\|xlsx` | The same as a file | `ontologies:read` | 404 |
| `PUT /:id/semantic-model` `{ semanticModelId }` | Connect a model, 202, background | `ontologies:write` and `semantic_models:read` | 409 `ONTOLOGY_HAS_SEMANTIC_MODEL`, `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `SEMANTIC_MODEL_DELETING` |
| `POST /:id/business/mapping-suggestions` | Suggest matches. Writes nothing | `ontologies:write` | 409 `ONTOLOGY_NO_SEMANTIC_MODEL`, 422 `CONCEPTS_NOT_FOUND`, `CHOICES_NOT_FOUND`, 429 |
| `POST /:id/business/mappings/apply` | Write the confirmed matches, all or nothing | `ontologies:write` | 428, 409 stale, 409 `ONTOLOGY_NO_SEMANTIC_MODEL`, 409 `CONCEPT_ALREADY_CONNECTED` with the concepts when it would replace a mapping, 422 `MAPPINGS_INVALID` |

### The Data Agent

**Business only.** A separate module answers these ontologies (see [Protecting the Data Agent](#protecting-the-data-agent)). It reads the business model through the business read services. It explains definitions from business terms only. It refuses every data question in code with `no_data_yet`, naming each missing item. No SQL and no connection. If nothing in the business model matches, the reason is `no_matching_data`. This refusal does not depend on the concept coverage switch, because there is no data to fall back to.

**Attribute gaps on ontologies with data.** A required attribute counts as missing when all three are true:

1. No dataset, field or metric in the context pack covers it.
2. It matches a business attribute or link.
3. That attribute or link has status `none`.

It is named as "Supplier · Risk level". An attribute that matches nothing in the business model behaves as before in `off` and `observe`; in `on` it is refused when the model would leave it out, because nothing could say so. In mode `observe` the gap is recorded and the answer does not change. Only in mode `on` is it named in the answer. Attribute information is read from the business model separately. It is never added to the context pack or a prompt.

Point 1 follows what the concept check does: a field with a matching name counts as covering the phrase, even when the business attribute has no mapping.

Attribute gaps need the router's or planner's `requiredConcepts`. With `conceptCoverage` off there is no list, so nothing is recorded or answered in part. Deep research records no attribute gaps in the first version: its default investigation loop does not produce the list.

**Partial answer in Standard mode, only in mode `on`.** When the missing item is only an extra (another column, a filter or a classification) and the main thing asked has data, the agent answers the rest. It says first what it left out. When the missing item is the measure or the main entity, or when that is not certain, the whole question is refused.

- Code decides, from an `essential` mark in the router's and planner's `requiredConcepts`. Unclear counts as essential. The prompts and schemas gain the mark only in mode `on`.
- Never a substitute column or filter. Whatever is left out, a condition, a comparison, a calculation, a cut or the order of a cut in the query that does not come from the question, the plan or the measure asked for refuses it. A value that may belong to the left-out attribute ("high" beside "risk") makes it a filter, also when the data has that value for something else. [What is accepted, refused and not checked](DATA_AGENT.md#partial-answers-and-data-gaps) is listed there.
- An attribute that code cannot name as one without data is refused, never left out silently. A left-out period is also refused when the query has no condition on a date and no grouping by one ([its limits](DATA_AGENT.md#partial-answers-and-data-gaps)).
- **Leaving out a filter changes which rows come back.** The sentence must say that the list is **not** filtered by it.
- `metadata.partialGaps` records it, and a caveat is always stored.
- Follow-up buttons only ask what can be answered now.

| Situation | Mode | What the agent does | Message (short form) |
|---|---|---|---|
| Business only, term question | Any | Explain from the business model | The definition |
| Business only, data question | Any | Refuse, `no_data_yet`, list each item | "The business model defines Supplier and Contract, but no data is mapped to them. No query was run." |
| Business only, nothing matches | Any | Refuse, `no_matching_data` | "The data available to me has nothing for ..." |
| Business only, write request | Any | Refuse, in code | As a refusal |
| Business only, Deep research | Any | The same refusal, no investigation | As a refusal |
| With data: term question, or measure or entity with no data | Any | As before | Unchanged |
| With data: an attribute has no data | `off` | As before | Unchanged |
| With data: an attribute has no data | `observe` | As before, and record the gap | Unchanged |
| An extra column has no data | `on` | Answer the rest | "The risk level is not shown: it has no data yet." |
| A filter or classification has no data | `on` | Answer the rest, say it is not applied | "This list is not filtered by risk level: it has no data yet." |
| Both, or which of the two cannot be told | `on` | Answer the rest, say both | "The risk level is not shown, and this list is not filtered by it: it has no data yet." |
| The missing item is the measure or main entity, or that is not certain | `on` | Refuse the whole question | As a refusal |
| Item matches nothing in the business model | Any | As before | Unchanged |

### Recording data gaps

Built (BF.7, [#1234](https://github.com/marinoscar/knecta/issues/1234)): the usage record is extended and there is no new table. Details: [`QUESTION-USAGE.md`](QUESTION-USAGE.md#data-gaps).

| Item | Change |
|---|---|
| Element role | New value `missing` |
| Element kind | New value `attribute`, beside concept and relationship |
| What is stored | Only names of elements of the business model. A missing phrase that matches no element is not stored here. It stays in Administration > Answers > Insights |
| Refusals and partial answers | Both keep their missing items. Before, a refusal kept no element |
| Attribute gaps seen in `observe` | Kept the same way, although the answer itself did not change |
| "What is used" counts | Leave `missing` rows out, so a gap never counts as use |
| When | After the answer, never awaited, no model call |
| Older answers | The derive version is raised to 3. The existing usage rebuild, started by an administrator, fills missing **concepts** for answers that still exist. Attributes cannot be recovered |
| Benchmark chats | Never counted |

**Reading.** The list is every concept, attribute and relationship of the current layer with no data, joined with the number of questions, the number of people and when it was last asked, plus totals.

- An item leaves the list when its derived status is no longer `none`.
- Items not asked for yet stay, at the end of the list.
- One question can need several items, so row counts can add up to more than the total.
- If `dataAgent.usage.enabled` is off, the list still shows the items, without counts, and says why. The chat then does not say "Added to data gaps".
- There is no MCP tool for it.

### Connecting data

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

**Suggest.** Deterministic code. It compares names, other names, descriptions (with the embeddings that already exist), value kinds, keys and declared relationships. No chat model call, no warehouse read, no data value. Each suggestion is `strong`, `check` or `none`, with a reason code. Two concepts never get the same dataset as `strong`, and a tie is `check`. The rules for each are in [`ONTOLOGY.md`, Connecting data](ONTOLOGY.md#connecting-data-bf9).

**Confirm.** The person can change every table and field, or leave an item without data.

**Apply.** It refuses to replace any mapping (409, naming the concepts). Only the confirmed matches, with `If-Match` on the layer version. All or nothing, one version of change history. Code writes the Ossie mapping. A business relationship is connected only through a declared relationship of the semantic model between the two datasets. Without one it stays "No data yet".

**No duplicates.** `add_missing` already skips a dataset that a mapping names. Run it after confirming the matches, not before.

**Later additions.** On an ontology that already has data, "Connect data" opens the same screen for the unmapped items, after the semantic model got new datasets and the ontology was rebuilt.

**Keep the concept.** When data arrives, the concept is never deleted and regenerated. Its definition, history, relationships and gap counts are kept.

### What each screen adds

| Screen | Who and permission | New | Already exists |
|---|---|---|---|
| 01 Start from the business | Process owner, `ontologies:write` | The choice of starting point, creating with no model | Ontology list, semantic model path |
| 02 New concept | Process owner, `ontologies:write` | The form, saving everything in one write | Concepts, domains, synonyms, validation, change history |
| 03 Graph without data | Anyone who can view the ontology | "Business only" chip, steps to data, "Connect data", "New concept", Data gaps tab | Graph views, search by meaning, status legend |
| 04 Question without data | Anyone with access to the Data Agent | Answering with no model, naming missing attributes, list of missing items, follow-up questions | Refusal for a concept with no data, definition answers |
| 05 and 10 Data gaps | `ontologies:read` | The tab and its download | The usage record it is built on |
| 06 Connect data | `ontologies:write` and `semantic_models:read`, once a semantic model for the data exists | Connecting a model to an existing ontology | Semantic models, build steps |
| 07 Confirm matches | The same | Suggestions, the screen, the apply step | The mappings it writes, derived status |
| 08 Graph with data | Anyone who can view the ontology | Summary banner | Statuses |
| 09 Partial answer | Anyone with access to the Data Agent | The partial answer, in mode `on` | The answer, the table, the verification chip |

The numbers are those of the [design previews](../ux/mocks/business-first-ontology/README.md). Every screen works on a phone, with 44 px touch targets; on a phone the matching screen shows the list first and then one concept at a time. The "Reviewed" chip in the Choose a semantic model dialog marks a semantic model with no element waiting for review.

## Protecting the Data Agent

**For an ontology that has data, answers stay exactly as they are until an administrator switches the partial answer on.**

### Two separate paths

An ontology with no semantic model is answered by its own module, `apps/api/src/data-agent/agent/business-only/` ([DATA_AGENT.md](DATA_AGENT.md#21-business-only-ontologies)). It is chosen at one point in `agent.service.ts`, where the run stopped before with "Semantic model not found".

- It does not use the graph, or the router, planner, SQL builder, executor or verifier nodes, or their prompts.
- It imports no discovery service, connection driver or SQL code. An architecture test enforces this.
- It makes at most two model calls, with its own prompts. One structured call classifies the question (definition, data, conversational, write request) and lists what it needs. One words a definition from business terms only.
- The refusal of a data question is built in code.
- If the first call fails, code matches the words of the question against the business model and refuses. It never guesses.

### The existing path is frozen by default

With settings at their defaults there is no change to existing prompts, structured schemas, the context pack, routing, coverage decisions, SQL or streamed events. Attribute information is read separately and never put into the context pack or a prompt.

### One setting, three modes

`dataAgent.guards.partialAnswer.mode`, on Administration > Agent configuration.

| Mode | What runs | Effect on the answer |
|---|---|---|
| `off` | Nothing | None |
| `observe` (default) | After the answer is final, code compares the attributes the router or planner already listed (`requiredConcepts`, including those nothing matched) with the business model, and records which had no data | None. No model call and no prompt change. One lookup at a time, with a limit the database keeps. An error or a limit records nothing and logs a warning |
| `on` | The partial answer. Only now do the prompts gain the `essential` mark | An extra with no data is left out and said first |

In mode `off` or `observe`, a question on an ontology with data is refused or answered exactly as before this feature.

`observe` needed one small change to existing code. Before, the router used its `requiredConcepts` list and then dropped it, and a stored answer kept only a count of the unmatched attributes. The planner's list already stayed in its plan. The router now also keeps its list in the state of the run, apart from the plan, without changing what a model is sent or what the person sees.

The names of the missing business elements are stored with the answer, in a new metadata entry, `metadata.dataGaps`, that exists only when a gap is found. The usage record reads it.

### Safety net first

**BF.0 was merged before any other Data Agent change.** It added characterization tests in the pattern of [`one-source-unchanged.spec.ts`](../../apps/api/src/data-agent/agent/__tests__/one-source-unchanged.spec.ts), with snapshots written by the code from before the epic.

- **What is captured:** the context pack, every prompt, the structured schemas, model calls, statements sent to the warehouse, `cannotAnswer`, metadata and the event sequence. Metadata is compared over the keys that existed then, by name: a new key does not fail the test, a changed or missing one does.
- **For which cases:** simple, analytical, clarification, refusal with `no_data_yet` and with `no_matching_data`, information, conversational, write request, several connections, a query dataset, Deep research and MCP `ask_question`.

No issue of this epic may change a snapshot. If one must change, work stops and the change is decided separately.

### Merge gates

| Gate | Applies to BF.5, BF.6, BF.7, BF.9, BF.10 and the Data Agent part of BF.1 |
|---|---|
| BF.0 snapshots | Unchanged |
| Existing Data Agent, grounding, architecture and offline benchmark specs | Pass without being edited |
| Component checks | Run before and after, with no chat model call. Same result |
| End-to-end CI | Full run (label `full-ci`) |
| Review | An independent review of the diff |
| Paid answer benchmark | Stated in the pull request as **not run** |
| Delivery | One pull request per issue, so each can be reverted alone |
| Database | No schema change in a pull request that changes agent behaviour |

BF.1 is the one place where a schema change and Data Agent files meet: a nullable column forces the code that reads the semantic model to handle its absence. For an ontology that has a model, that code must behave as before.

### Turning it on

Mode `on` stays an administrator's decision. Before it is proposed as a default:

1. Read what `observe` recorded.
2. Run [`scripts/field-test.mjs`](../../scripts/field-test.mjs) with the same question set in `observe` and in `on`. It spends tokens, needs a person's go-ahead, and a person grades it. The set must fit an ontology with attribute gaps; `--file` takes a set other than the shipped one.
3. No question that was right may become wrong.

Switching back is immediate. The setting is read from the database at the start of each answer, with no cache, so the next answer uses the new mode. An answer already running keeps the mode it started with. No restart and no data change. If the settings cannot be read, the defaults apply, so the mode is never `on` by accident.

### What still changes for ontologies with data

- Usage records gain `missing` rows, also for concept refusals that already existed.
- In `observe` and `on`, an answer with an attribute gap gains `metadata.dataGaps`.
- The router keeps its listed phrases in the state of the run.
- Once a person applies mappings, grounding uses them as it uses any mapping, so answers can change with them.

## Change history and audit trail

Everything a person does to the business model is recorded in the existing [change history](CHANGE-HISTORY.md): who did it, when (UTC), what was done and each element before and after, in the same transaction as the change. Versions can be compared, pinned and restored.

The History tab of the sample story is in [Know who did what](#know-who-did-what).

| Action | What is recorded |
|---|---|
| Create an ontology without data | Audit event `ontology.created`, as today |
| Create or edit a concept with the form | One version, `concept_added` or `concept_edited`, listing every element touched, concepts created by name included |
| Delete, import, domain changes, restore | As before |
| Connect a semantic model | New action `data_connected`: one version, in the same transaction that sets the model, with who, when and the model's id and name, and no changed elements. Also the audit event `ontology.semantic_model_connected` (ids only) |
| Confirm matches | New action `mappings_connected`: one version, each mapping before and after |
| Change the partial answer mode | Audit log |
| Download data gaps | Audit log: ids, filters and counts |

- Connecting a model changes no concept, so without its own entry it would be missed. The entry stays even if the build that follows fails, and is never deleted by age.
- `data_connected` raises the layer version by one, because a subject cannot have two versions with the same number.
- History works on an ontology with no semantic model.
- Restoring to before `mappings_connected` makes those items data gaps again.
- A restore never connects or disconnects a semantic model, and its preview says so.
- Match suggestions write nothing and leave no version.
- The action is stored as text, so no migration is needed. The two new codes are in the history filter, the web sentences and `app history`.

## Key design decisions

| Decision | Rationale | Trade-off |
|---|---|---|
| An ontology can exist without a semantic model ("Business only") | The business model is useful before the data exists | Every feature that assumes a model needs an empty state |
| Source and expression stay required in the semantic model. No "planned" datasets | The semantic model describes data that exists, so no SQL is written for data that does not | Future tables cannot be sketched inside Knecta |
| A business-only ontology is answered by its own module | The existing answer path is not reworked for a case it does not serve | Some behaviour, such as definitions, exists in two places |
| Partial answers in Standard mode, controlled by `dataAgent.guards.partialAnswer.mode`, default `observe` | A missing extra should not hide data that is there, and nothing changes before it is measured | **Not yet measured by a benchmark.** People see partial answers only after an administrator switches to `on` |
| Data gaps are visible to everyone who can view the ontology, as counts only | The people who own the process need to see demand | With few users, a count of "1 person" may let a colleague guess who asked |
| A match between a concept and data needs a person's confirmation | A wrong mapping gives wrong answers that look right | Connecting takes a review |
| No model call for match suggestions in the first version | Suggestions are deterministic and send nothing to a chat model | Weaker suggestions where names and descriptions are poor |
| Delivery as eleven child issues, the first of which freezes today's behaviour in tests | The repository works with one issue per pull request | More pull requests to follow |

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Make source and expression optional in the semantic model | Breaks both Ossie schema versions. Every reader would need a rule for "nothing here". Risk of SQL for data that does not exist |
| Planned datasets beside the model | Describes tables, not the business. The Data Agent would not know them |
| A made-up table name as a placeholder | The agent would write SQL against nothing. The Ontology Doctor would report it as breaking |
| Delete the concept and regenerate it when data arrives | Loses the work already done |
| A new ontology status | Every status check would need it. "No model" already says it |
| An own table for gap events | The usage record already has retention, privacy rules and rebuild |
| Let a model map automatically | A wrong mapping gives wrong answers that look right |

## Design principles

**Principles that stay as they are:**

- Only a signed-in user with `ontologies:write` writes concepts and mappings, through the business controller and the seed.
- No MCP tool writes.
- Mapping status is derived in code. Nobody types it.
- A business relationship never becomes a join.
- A gap record, log or audit row holds no question text, SQL or value.
- PostgreSQL is the source of truth. Neo4j holds a projection.
- No screen reads the whole business layer. The new screens are paged or bounded.

**One rule changes.** The Data Agent rules in `AGENTS.md` say that when the ontology cannot answer, the agent says so, and "Do not add a fallback that answers a different question." They have one sentence allowing the partial answer in Standard mode, only in mode `on`: the left-out part is stated first, nothing is substituted, and code decides.

**Documents that describe it too:** `AGENTS.md`, `docs/API.md`, `docs/specs/ONTOLOGY.md`, `DATA_AGENT.md`, `CHANGE-HISTORY.md`, `QUESTION-USAGE.md`, `ONTOLOGY-DOCTOR.md`, `MCP.md`, `SETTINGS.md`, `docs/ONTOLOGY-EXPERIENCE.md`, and [the guide](../guides/BUSINESS-FIRST-ONTOLOGY.md).

## Privacy and security

| Topic | Rule |
|---|---|
| Who sees data gaps | Everyone with `ontologies:read`, which includes the Viewer and Contributor roles |
| What they see | Item names and counts. Never a person's name, a question, SQL or a value |
| Small counts | "1 person" may let a colleague guess who. An accepted trade-off, see [Key design decisions](#key-design-decisions) |
| Deleted chats | Their usage records stay and are still counted, as before |
| Deleted ontology | Its records are deleted with it |
| Download | Same content as the screen. No cell is read as a formula. Audited with ids, filters and counts only |
| New writes | `ontologies:write`, one change history version each, audited with ids, names and counts, never a description |
| Suggestions | Read metadata only. Nothing is sent to a chat model and nothing is read from the warehouse |

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `dataAgent.guards.partialAnswer.mode` (new): `off`, `observe`, `on` | `observe` | Record attribute gaps without changing answers, or also answer the part that has data. See [Protecting the Data Agent](#protecting-the-data-agent) |
| `dataAgent.guards.conceptCoverage.enabled` (exists) | on | Off: no attribute gaps recorded and no partial answers for ontologies with data. Business-only refusal is not affected |
| `dataAgent.usage.enabled` (exists) | on | Off: data gaps show items without counts |
| `dataAgent.usage.retentionDays` (exists) | 0, keep everything | Limits how far back counts go |

## Limits and rollback

| Risk or limit | Detail | Handling |
|---|---|---|
| Code that assumes a semantic model | Data Agent, Ontology Doctor, business layer reads, value index, verified queries, starter questions, home, MCP, web | BF.1 and BF.2 go through each with tests |
| Rollback | An earlier build fails on a business-only ontology | Connect or delete every business-only ontology before rolling back |
| No disconnect or swap | A connected semantic model cannot be disconnected or swapped. A wrong model stays connected | Export the business ontology, create a new ontology and import it. Chats and gap counts do not move. A swap can be added later |
| Gap history for older questions | A rebuild of usage records can recover missing **concepts** from stored answers. It cannot recover missing **attributes**, because older answers never recorded them | Accepted. Attribute counts start when recording starts |
| Failed connect | The ontology is `failed` until a retry succeeds | Retry. Concepts are not touched |
| Rename | Counts are stored by name. Renaming a concept or attribute loses its count | Accepted in the first version, and documented |
| Retention | If an administrator sets a retention, older counts disappear | The screen shows the period |
| Words | The names chosen for concepts may not be the words others use | "Also called" helps |
| Same name, other meaning | A field with a matching name counts as covering an attribute | As before. Mapping it on the confirm screen settles it |
| Missing phrases outside the model | Not in Data gaps | Stays in Answers > Insights |
| Partial answers | Not measured by a paid benchmark | Off by default (`observe`). Switching back takes effect on the next answer |
| Large layers | Gap list and matching can be big | Paged list, bounded suggestions |

## Tests and measurement

| What | How |
|---|---|
| The Data Agent's behaviour before the epic | BF.0 characterization snapshots, unchanged through the epic |
| Migration, routes, permissions, error codes | API unit and integration tests, the OpenAPI tests |
| Form, tabs, empty states, phone layout | Web tests. Screens added to `scripts/ux-screens/web.mjs`, headful |
| Coverage, essential mark, partial answer, refusal | Unit specs of the pure functions, with cases for "unclear" and filters |
| The whole journey | One end-to-end test in the browser over the real API, PostgreSQL and Neo4j, with a scripted model: `tests/e2e/specs/business-first.spec.ts` ([`TESTING.md`](../TESTING.md#in-the-browser-business-first-journey-1237)). It proves what Knecta does with a model's replies, not how well a model answers |
| Business-only path | An architecture test on its imports, and a spec that proves no SQL and no connection is opened |
| Matching | Fixtures with expected `strong`, `check` and `none` |
| Gap records | Specs that no question, SQL or value is stored, and that `missing` never counts as used |
| Prompt and routing changes | Component checks and offline specs. The paid answer benchmark was **not run**: there is no provider key or budget for it |

## Delivery plan

Epic: **[EPIC BF] Business-first ontology** ([#1226](https://github.com/marinoscar/knecta/issues/1226)). The plan as it was carried out:

```mermaid
flowchart LR
  BF0[BF.0 Freeze behaviour] --> BF1[BF.1 No model]
  BF1 --> BF2[BF.2 Start and states]
  BF3[BF.3 One write] --> BF4[BF.4 Concept form]
  BF0 --> BF5[BF.5 Answer without data]
  BF1 --> BF5
  BF0 --> BF6[BF.6 Observe and partial]
  BF5 --> BF6
  BF5 --> BF7[BF.7 Record and API]
  BF6 --> BF7
  BF2 --> BF8[BF.8 Data gaps tab]
  BF7 --> BF8
  BF1 --> BF9[BF.9 Connect and match]
  BF4 --> BF10[BF.10 Screens and journey]
  BF6 --> BF10
  BF8 --> BF10
  BF9 --> BF10
```

Every issue also needs typecheck, tests and its documents updated. "Merge gates" are those in [Protecting the Data Agent](#merge-gates).

| Issue | Scope | Depends on | Acceptance criteria |
|---|---|---|---|
| [BF.0](https://github.com/marinoscar/knecta/issues/1227) **Freeze today's Data Agent behaviour in tests** | tests | none | Snapshots written by today's code cover every item and case in [Safety net first](#safety-net-first). No product code changes. Merged before any other Data Agent change |
| [BF.1](https://github.com/marinoscar/knecta/issues/1228) **Allow an ontology without a semantic model** | db, api | BF.0 | Creating without a model gives `ready` with no build. Data-dependent writes answer 409 `ONTOLOGY_NO_SEMANTIC_MODEL`. Scheduled check-ups skip it. MCP and home work. Existing ontologies are unchanged. A business-only ontology is created with `dataAgentEnabled` false and cannot be switched on (409 `ONTOLOGY_NO_SEMANTIC_MODEL`) until BF.5 is merged |
| [BF.2](https://github.com/marinoscar/knecta/issues/1229) **Start from the business, and business-only states** | web | BF.1 | The dialog offers both starts. "Business only" chip and banner show. Each waiting view shows its empty state. Works on a phone |
| [BF.3](https://github.com/marinoscar/knecta/issues/1230) **Save a concept with attributes and relationships in one write** | api | none | Create and edit write once and record one version. A stale version is 409. A named-only concept is created when needed. Rules and hierarchy survive an edit. The one version lists every element touched, concepts created by name included, with who, when and before and after |
| [BF.4](https://github.com/marinoscar/knecta/issues/1231) **Concept form** | web | BF.3 | A concept is created and edited without YAML. All six kinds of value work. What the form cannot show is kept and pointed to. Works on a phone |
| [BF.5](https://github.com/marinoscar/knecta/issues/1232) **Answer a business-only ontology in its own module** | api | BF.0, BF.1 | Chosen at one point in `agent.service.ts`. No import of graph nodes, their prompts, discovery, drivers or SQL (architecture test). At most two model calls. A data question is refused with each missing item, also with the coverage switch off. A failed classification refuses. Deep research starts no investigation. Merge gates pass. Lifts the BF.1 block on switching a business-only ontology on in the Data Agent |
| [BF.6](https://github.com/marinoscar/knecta/issues/1233) **Missing attributes: observe and partial answers** | api, web | BF.0, BF.5 | Setting `off`, `observe`, `on`, default `observe`, both behaviours in this one issue. `off` and `observe` give the same prompts, calls, statements, answer and events as before. `observe` records after the answer, time limited, and an error changes nothing. In `on`: an extra is left out and said first, a filter is stated as not applied, a missing measure, entity or unclear case refuses, `metadata.partialGaps` and a caveat are stored. Merge gates pass |
| [BF.7](https://github.com/marinoscar/knecta/issues/1234) **Record missing items and the data gaps API** | api | BF.5, BF.6 | Only element names are stored. Refusals, observed gaps and partial answers all record. Rebuild fills missing concepts. Filters, paging, export and the usage-off case work. Merge gates pass |
| [BF.8](https://github.com/marinoscar/knecta/issues/1235) **Data gaps tab and the missing-items card in chat** | web | BF.2, BF.7 | List, totals, period and download work. Items not asked yet show last. The chat lists missing items and only answerable follow-ups. Works on a phone |
| [BF.9](https://github.com/marinoscar/knecta/issues/1236) **Connect a semantic model, suggest and apply matches** | api | BF.1 | Connect runs the build steps and seeds nothing over existing concepts. Failure keeps concepts. Suggestions write nothing and call no chat model. Apply is all or nothing, one version. A relationship without a declared join stays unmapped. Connecting records `data_connected` and the audit event, also when the build then fails; applying records `mappings_connected`. Apply refuses to replace a mapping a person made. Restore never connects or disconnects a model. Merge gates pass |
| [BF.10](https://github.com/marinoscar/knecta/issues/1237) **Connect data screens and prove the whole journey** | web | BF.4, BF.6, BF.8, BF.9 | A user chooses a model, sees that the connection is kept, reviews, changes and confirms matches. Unmatched items stay gaps. Works on a phone. The history shows and filters the new actions and the restore preview says the model stays. One end-to-end test with a scripted model covers the whole journey. Guide `docs/guides/BUSINESS-FIRST-ONTOLOGY.md` with real screenshots. Merge gates pass |

## Out of scope

- Planned or placeholder datasets, and optional source or expression in the semantic model.
- More than one semantic model for an ontology.
- Disconnecting or swapping a connected model.
- Matching by a chat model.
- Creating concepts with AI from a description or a document.
- Editing hierarchy, rules or relationships with more than two roles in the form.
- Assigning, commenting on or closing a data gap by hand, and notifications about gaps.
- MCP tools that write, or that read data gaps.
- Benchmarks over a business-only ontology.
