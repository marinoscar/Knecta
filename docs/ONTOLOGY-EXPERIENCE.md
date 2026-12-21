# Ontology Experience

How Knecta shows an ontology to the people who own the business meaning, and how that experience is built.

| | |
|---|---|
| **Status** | Design approved for build. Nothing in this document is in the product yet. |
| **Tracking** | Epic [#202](https://github.com/marinoscar/knecta/issues/202), child issues #203 to #217, #196 and #198 |
| **Audience** | Business owners and data stewards (sections 1 to 6), engineers and coding agents (sections 7 to 11) |
| **Foundation** | [Apache Ossie](https://github.com/apache/ossie): the semantic model, ontology and mapping specifications |
| **Related** | [`specs/ONTOLOGY.md`](specs/ONTOLOGY.md), [`specs/DATA_AGENT.md`](specs/DATA_AGENT.md), [`UX-DESIGN-SYSTEM.md`](UX-DESIGN-SYSTEM.md), [`research/ontology-landscape-2026-12.md`](research/ontology-landscape-2026-12.md) |

The images are design mocks with invented content (an "Upstream operations" ontology of 2,800 elements). They show the intended cards, labels, statuses and controls; exact positions come from the layout engine in the real product.

## Contents

1. [Why this changes](#1-why-this-changes)
2. [What we learned](#2-what-we-learned)
3. [The idea in one picture](#3-the-idea-in-one-picture)
4. [The experience, screen by screen](#4-the-experience-screen-by-screen)
5. [Vocabulary](#5-vocabulary)
6. [How it copes with bad data](#6-how-it-copes-with-bad-data)
7. [Foundation: Apache Ossie](#7-foundation-apache-ossie)
8. [How it is built](#8-how-it-is-built)
9. [What exists today and what is missing](#9-what-exists-today-and-what-is-missing)
10. [Delivery plan](#10-delivery-plan)
11. [Decisions and open questions](#11-decisions-and-open-questions)

## 1. Why this changes

Today an ontology in Knecta is a picture of the warehouse: datasets, fields, the joins between them, and metrics. It is generated from the semantic model and drawn as a graph of dots.

That is the wrong picture for the people who own the meaning of the data:

- **A business does not think in tables.** It thinks in things (Well, Operator, Production Volume), in what is true about them ("a well belongs to a field"), and in the rules they follow.
- **The physical data is rarely what it should be.** Tables are split, merged, duplicated or missing. Two systems disagree. The business intention behind them is stable.
- **A table diagram hides the gaps.** A concept the business cares about but has no data for simply does not appear.

The new experience puts the business first. The default view shows concepts and sentences. The data behind them is one click away, with an honest status. The tables are still there, for engineers.

## 2. What we learned

| # | What we learned | What the design does |
|---|---|---|
| 1 | An ontology represents the business and its semantics, not the database. | The default view has no table names, keys or join columns. |
| 2 | The physical model is often incomplete or inconsistent; the business meaning is not. | The business layer is stored on its own and does not change when the data does. |
| 3 | The ontology must work with bad data. | Every concept carries one of four data statuses, worked out by the system. |
| 4 | Apache Ossie drives the semantics. | Concepts, relationships and mappings follow the Ossie documents, and export in that format. |
| 5 | Real ontologies are large: one had 2,800 elements. | The product never draws everything. It starts from domains or a search and shows a small neighbourhood. |
| 6 | People look for meaning, not names. | Search matches by meaning, keywords and synonyms, over concepts and relationship sentences. |
| 7 | Descriptions can be very long. | Cards show two lines, a hover shows more, the details show all of it. |
| 8 | Users need to see a node's name, description, domain, properties and YAML. | A details drawer with six tabs. |
| 9 | Users need to edit the YAML and download YAML or JSON. | An editor that checks the document before saving, and downloads for a concept or the whole model. |
| 10 | Some concepts have no relationship. | They stay visible in a "Not connected" shelf, in search and in the list, with an explanation. |
| 11 | Relationships are not always between two things. | Three more shapes: three or more concepts, one concept (a yes or no fact), the same concept twice. |
| 12 | A concept can be a kind of several other concepts. | The hierarchy lists it under each parent and marks inherited relationships. |

## 3. The idea in one picture

One ontology, three views of it:

| View | Shows | For | Changes when |
|---|---|---|---|
| **Business** (default) | Concepts, relationships as sentences, rules, KPIs | Business users | A person edits the business model |
| **Mapping** | The same graph, tinted by how well the data supports each concept, with the sources named | Data stewards | A person edits the mapping, or the data model changes |
| **Physical** | Datasets, fields and joins | Engineers, and the Data Agent's SQL | The ontology is rebuilt from the semantic model |

And three ways in, because a large ontology cannot be shown at once:

| Entry | Use it to |
|---|---|
| **Domains** | See the whole ontology as a dozen subject areas and pick one |
| **Explore** | Search by meaning, then walk the neighbourhood of a concept |
| **Browse** | Go through the "kind of" hierarchy or a filterable list |

## 4. The experience, screen by screen

### 4.1 Business view

![Business view: concept cards with definitions, relationships as verbs, KPIs and a data status on each card](ux/mocks/ontology/01-business-view-dark.png)

- Each **card** is a business concept with its name, a plain-language definition and a data status.
- Each **line** is a relationship, labelled with its verb ("places", "contains", "covers"). Hovering a line shows the full sentences in both directions.
- **KPIs** are attached to the concept they measure.
- A concept with **no data** is still drawn, with a dashed border.
- There is no table name anywhere. A bridge table such as `order_items` is not a box; it is simply how "Order contains Product" is stored.

The same view in the light theme: [02-business-view-light.png](ux/mocks/ontology/02-business-view-light.png).

### 4.2 Open a concept

![Open a concept: definition, other names, relationships as sentences, rules, and the data behind it last](ux/mocks/ontology/03-open-a-concept.png)

Selecting a concept lights its neighbours and opens its details: meaning first, data last.

### 4.3 Mapping view

![Mapping view: the business graph tinted by data status, with the source tables named](ux/mocks/ontology/04-mapping-view.png)

The graph does not move. Each card is tinted by its status and names the tables behind it. This is where a steward sees that Supplier has no data and that two sources disagree about Customer.

### 4.4 Physical view

![Physical view: datasets with keys and fields, and joins with their columns](ux/mocks/ontology/05-physical-view.png)

The tables and joins, for engineers. This is also what the Data Agent uses to write SQL, and it does not change.

### 4.5 Scale: start at the domains

![Twelve domains as bubbles sized by concept count, with links between them and flags for domains needing attention](ux/mocks/ontology/06-scale-domains.png)

An ontology with more than a few dozen concepts opens here. Each bubble is a domain, sized by its number of concepts. The number on a line is how many relationships cross between two domains. A flag shows where concepts lack data.

### 4.6 Scale: the whole ontology, zoomed out

![Every concept as a dot coloured by domain, with names on the most connected](ux/mocks/ontology/07-scale-overview.png)

Zooming out turns cards into dots. Names appear only on the most connected concepts. Because twelve colours cannot be told apart reliably, each cluster also carries its domain name.

### 4.7 Scale: search by meaning, then explore

![A search by meaning with ranked matches across concepts, relationships, KPIs and rules, and the neighbourhood of the top hit](ux/mocks/ontology/08-scale-search-explore.png)

- The user types what they mean: "what do we produce from a well".
- Results are grouped: concepts, relationships ("Well produces Production Volume"), KPIs and rules.
- Choosing a result draws its neighbourhood: here 10 of 412 concepts.
- A relationship that fans out to many concepts collapses into one group card ("14 kinds of equipment") that opens on click.

### 4.8 Scale: browse by kind, or as a list

![A kind-of hierarchy where a concept with two parents is listed under each, beside a filterable table of concepts](ux/mocks/ontology/09-scale-browse.png)

The hierarchy on the left follows "is a kind of". A concept with two parents appears under both. The table on the right filters by domain, by "Calculated" and by "Not connected".

In the app (BO.12, #214), each way in keeps its state in the address, so a view can be shared and the Back button works: `?entry=domains|explore|browse|overview`; Explore adds `centre`, `depth` (1 to 3 hops), `limit`, `domain`, `q` (the search) and `rel` (a relationship hit, highlighted around its concept); Browse adds `bdomain`, `filter` (`calculated`, `unconnected`, `attention`), `bq`, `kind` and `page`. An ontology with more than 60 concepts opens at Domains. Explore never draws more than 150 concept cards; "Show more" widens the neighbourhood in steps of 60. When meaning search is unavailable the results say so and show name matches only. Real screenshots: `docs/ux/screenshots/web-ontology-{domains,overview,explore-search,browse,glossary}-*.png`.

### 4.8a Glossary

The ontology page has a **Glossary** tab beside Graph and Verified queries (`?section=glossary`, search in `gq`). It lists every concept from A to Z with its domain and meaning, a letter index, "Read more" for the full description and other names, and a print layout.

### 4.9 Long descriptions and concepts with no relationships

![Cards clamp long descriptions at two lines, a hover preview shows more, and a shelf holds the concepts that are not connected](ux/mocks/ontology/10-long-descriptions-unconnected.png)

- A card never grows with its text: two lines, then an ellipsis.
- Hovering shows a longer preview and a link to the details.
- Concepts that no relationship connects sit in a "Not connected to anything" shelf. They are part of the ontology and remain searchable.

### 4.10 Concept details

![Concept details: description, name, kind, identifier, domain, synonyms, attributes as sentences, rules and KPIs](ux/mocks/ontology/11-concept-details.png)

| Tab | Shows |
|---|---|
| Overview | Description, name, what it is a kind of, how it is identified, domain, other names, external equivalent, a sample of attributes and rules, KPIs |
| Attributes | Every attribute, the kind of value it holds, and how it reads ("Well was spudded on SpudDate") |
| Relationships | Its relationships as sentences, its own and those inherited from a parent |
| Rules | Conditions that must hold, and how calculated items are worked out |
| Data | Where each attribute and relationship comes from, and its status |
| YAML | The concept as a document |

A full description, on a concept that is not connected: [12-full-description-unconnected.png](ux/mocks/ontology/12-full-description-unconnected.png). The panel says plainly what "not connected" means: people can still find and read the concept, but the Data Agent cannot combine it with others until a relationship is declared.

### 4.11 YAML: view and download

![The concept as ontology YAML, with a download menu for YAML and JSON](ux/mocks/ontology/13-ontology-yaml-download.png)

Download offers the concept as YAML or JSON, and the whole ontology, mapping or semantic model.

### 4.12 YAML: edit

![Editing the YAML: an unknown concept is flagged on its line and Save is disabled](ux/mocks/ontology/14-edit-ontology-yaml.png)

The document is checked as it is typed. A mistake is marked on its line with a plain message and a suggestion. Save stays disabled until it is fixed. Saving changes the business model only; the data mapping is not touched.

### 4.13 Data: the mapping behind a concept

![Each attribute and relationship of a concept, where its data comes from, and its status, with the mapping YAML](ux/mocks/ontology/15-data-tab-mapping.png)

### 4.14 Relationship shapes

![Six cases: three-way relationships, flags, loops, lines that read both ways, calculated concepts and inherited relationships](ux/mocks/ontology/16-relationship-shapes.png)

| Case | Example | Drawn as |
|---|---|---|
| Three or more concepts | "Operator drilled Well with Rig" | One relationship node joined to each concept. A value such as the date stays inside the node. |
| One concept only | "Well is offshore" | A flag on the card |
| The same concept twice | "Facility feeds Facility (downstream)" | A loop, with the role name |
| Two directions | "Well belongs to Field", "Field contains Well" | One line; both sentences on hover |
| Calculated | "Producing Well: a Well that has produced something" | A dashed accent border and a "Calculated" tag |
| Inherited | Producing Well "belongs to Field", from Well | Listed with "from Well" |

## 5. Vocabulary

| Term | Meaning | In Apache Ossie |
|---|---|---|
| Concept | A thing the business talks about. A card. | A concept of type `EntityType` |
| Value type | A kind of value with meaning, such as a spud date. A row, never a card. | A concept of type `ValueType` |
| Attribute | A fact linking a concept to a value | A relationship whose one additional role is a value type |
| Flag | A yes or no fact about a concept | A relationship with no additional role |
| Relationship | A fact linking a concept to other concepts | A relationship with at least one additional entity role |
| Sentence | How a relationship reads | `verbalizes` |
| A kind of | The parent concepts | `extends` |
| Identified by | What tells two instances apart | `identify_by` |
| Rule | A condition that must hold | `requires` |
| Calculated | Worked out from other concepts | `derived_by` |
| Same as | The equivalent in an external vocabulary | `iri` |
| Domain | A subject area | `annotations["knecta:domain"]` |
| Mapping | Where a concept's data comes from | A concept mapping in the mapping document |

## 6. How it copes with bad data

The business model stands on its own. The system works out a status for each concept, attribute and relationship by comparing the mapping with the data model. Nobody types a status.

| Status | Meaning | Rule |
|---|---|---|
| **Mapped** | Data backs everything | The concept is mapped and so is every attribute and relationship |
| **Partly mapped** | Some of it has data | The concept is mapped, but an attribute or relationship is not, or a mapping points at a dataset or field that no longer exists |
| **Sources disagree** | More than one source claims it | More than one object mapping from different datasets, and no preferred source is named |
| **No data yet** | Defined, with nothing behind it | The concept has no mapping |

Consequences:

- **A concept never disappears because its table did.** Rebuilding the ontology from a changed data model keeps every concept and updates statuses.
- **The Data Agent is honest about it.** Asked about a concept that has no data, it answers that the business model defines it but no data is mapped yet. It does not guess, and it never invents a join.
- **Stewards get a work list.** The Mapping view, the domain flags and the "Needs attention" filter show where to work next.

## 7. Foundation: Apache Ossie

Knecta's semantics follow [Apache Ossie](https://github.com/apache/ossie). The design was written against commit `ed7f5afd32420e8f23e8bc9f7bab92fa6a9e0af8`, specification version `0.3.0.dev0` (a draft).

| Ossie document | Files | Holds | Knecta view |
|---|---|---|---|
| Semantic model | `core-spec/spec.yaml`, `core-spec/spec.md` | Datasets, fields, relationships (joins), metrics | Physical |
| Ontology | `ontology/ontology.json`, `ontology/ontology.md` | Concepts, relationships, constraints | Business |
| Mapping | `ontology/mapping.json` | How fields populate concepts and relationships | Mapping |

A concept in the ontology document:

```yaml
- name: Well
  type: EntityType                 # or ValueType
  description: A hole drilled into the earth to find or produce oil, gas or water.
  extends: [Asset]                 # a kind of
  identify_by: [uwi]               # identified by
  iri: osdu:Well                   # same as
  requires:                        # rules
    - "Well.spud_date <= Well.completion_date"
  annotations:                     # data the specification does not model
    knecta:domain: Wells
    knecta:synonyms: [borehole, producer]
  relationships:
    - name: uwi                    # an attribute
      roles: [ { concept: Uwi } ]
      multiplicity: OneToOne
      verbalizes: [ "{Well} is identified by {Uwi}" ]
    - name: belongs_to             # a relationship, read both ways
      roles: [ { concept: Field } ]
      multiplicity: ManyToOne
      verbalizes: [ "{Well} belongs to {Field}", "{Field} contains {Well}" ]
    - name: drilled_by_with        # three concepts
      roles: [ { concept: Operator }, { concept: Rig } ]
      verbalizes: [ "{Operator} drilled {Well} with {Rig}" ]
    - name: is_offshore            # a flag
      verbalizes: [ "{Well} is offshore" ]
```

A concept mapping in the mapping document:

```yaml
- concept: Well
  object_mappings:
    - referent_mappings:
        - relationship: uwi
          expression: well_master.uwi
  link_mappings:
    - object_mapping:
        referent_mappings: [ { relationship: uwi, expression: well_master.uwi } ]
      children:
        - relationship: spud_date
          object_mapping: { concept: SpudDate, expression: well_master.spud_dt }
```

What Ossie gives the design directly:

- **Sentences.** `verbalizes` is required, so every relationship reads as business language, in both directions if two patterns are given. The same sentences feed search.
- **Any number of participants.** A relationship has a list of roles: none, one, or several.
- **Hierarchy, rules and calculated items.** `extends`, `requires`, `derived_by`.
- **A separate mapping.** The business model and the data binding are different documents, which is exactly what bad data needs.
- **Room for Knecta's own data.** `annotations` hold what the specification does not model. Knecta uses `knecta:domain`, `knecta:display_name`, `knecta:synonyms` and `knecta:preferred_source`.

What Ossie does not give, and how Knecta fills it:

| Gap | Knecta's answer |
|---|---|
| No domain, display name or synonyms on a concept | `knecta:` annotations |
| No KPIs in the ontology | KPIs stay in the semantic model and attach to a concept through the mapping |
| No data status | Derived by Knecta (section 6) |
| The ontology and mapping specifications are a draft | See the decision below |

**Decision.** The semantic model stays on the Ossie 0.1.1 format that Knecta stores today (pinned to the `osi-0.1.1-rc1` tag). Concepts and mappings are stored in Knecta's own tables, shaped field for field after the Ossie ontology and mapping drafts, and are imported and exported in that format, labelled as draft `0.3.0.dev0`. Moving the stored semantic model to Ossie 0.3 is a separate piece of work after 0.3 is released.

## 8. How it is built

The full contract is in epic [#202](https://github.com/marinoscar/knecta/issues/202), Part 4. In summary:

### 8.1 Layers

```
 People with ontologies:write
        │ edit (YAML → validate → save)
        ▼
 Business model  ──────────►  Projection in the graph database  ──►  Business and Mapping views, search
 (Postgres, source of truth)   (concepts, relationship nodes,
        │                       "kind of", "maps to")
        │ mapping
        ▼
 Semantic model (Ossie 0.1.1) ─►  Dataset / Field / Metric graph  ──►  Physical view, Data Agent SQL
                                   (unchanged)
```

### 8.2 Rules the build must keep

1. The physical graph, the join path resolver and the join check do not change. A join in generated SQL is still a declared relationship of the semantic model.
2. Postgres is the source of truth for the business layer. The graph database holds a projection that is rebuilt, never edited.
3. A rebuild never deletes or changes a concept.
4. Data status is derived in code.
5. Only a signed-in user with `ontologies:write` changes a concept, relationship or mapping. No agent, MCP tool, model output or job does. The one exception is the deterministic seed that creates drafts from the semantic model. An architecture test enforces this.
6. No model call navigates the business layer.
7. Audit entries hold ids and names only. Search text is never logged.

### 8.3 Storage

| Table | Holds |
|---|---|
| `ontology_business_models` | One row per ontology: name, description, prefixes, version |
| `ontology_concepts` | One row per concept: the Ossie concept fields, plus domain, display name and synonyms copied from the annotations for fast reads |
| `ontology_concept_relationships` | One row per relationship: roles, multiplicity, sentences, rules |
| `ontology_concept_mappings` | One row per mapped concept, in the Ossie mapping shape |

### 8.4 API

All under `/api/ontologies/:id/business`. Reads need `ontologies:read`, writes `ontologies:write`.

| Group | Endpoints |
|---|---|
| Read and edit | `GET /`, `POST /concepts`, `GET` / `PUT` / `DELETE /concepts/:name`, `GET` / `PUT /concepts/:name/mapping` |
| Check, import, export | `POST /validate`, `POST /import` (with a dry run), `GET /export`, `GET /concepts/:name/export` (YAML or JSON) |
| Slices for scale | `GET /summary`, `GET /overview`, `GET /concepts` (paged, filtered), `GET /concepts/:name/neighbourhood`, `GET /hierarchy` |
| Search | `GET /search` |

### 8.5 Scale

- Attributes and value types never become cards. In the 2,800-element example, 412 concepts are drawn, not 2,800 nodes.
- Every graph request is a slice with a cap (60 concepts by default, 150 at most). Large fan-outs come back as a group.
- The zoomed-out view uses a compact payload: a name, a domain, a size and a status per concept.
- Search is one embedding call plus keyword matching. No chat-model call.
- Targets, measured on a generated ontology of 3,000 concepts: slice and search responses under 500 ms and under 300 KB.

### 8.6 Data Agent

Behind a switch that is off by default until measured:

- Concept names, synonyms and sentences help find the right datasets.
- A concept with no data gives the answer "defined, but no data yet", distinct from "nothing matches".
- Questions about meaning quote the business definition.
- Joins still come only from declared relationships of the semantic model.

## 9. What exists today and what is missing

| Area | Today | Needed |
|---|---|---|
| Business concepts, domains, hierarchy, rules, sentences | None | New storage, API and projection (#205 to #208) |
| Editing an ontology | Not possible; the graph is generated | Concept and mapping edit with validation (#206, #213) |
| Graph API | Returns everything in one response, including embedding vectors | Slices (#209); vectors removed (#204) |
| Search | Internal to the Data Agent | A search endpoint and screen (#210, #214) |
| Graph drawing | A force-directed dot graph | A card renderer (#196), then the business graph and three views on it (#211), then highlight and recentring (#198) |
| Node details | A read-only drawer per dataset, field or metric | Concept drawer with six tabs (#212) |
| YAML | The CodeMirror editor and the YAML export exist for the semantic model only; an ontology exports as RDF Turtle only | Concept YAML view, edit and downloads as YAML and JSON (#213) |
| Semantic model format | Ossie 0.1.1, pinned to the `osi-0.1.1-rc1` tag | Unchanged in this work |
| Data Agent | Keys on dataset, field and relationship names | Unchanged structure; reads concepts for meaning (#215) |
| MCP | Lists datasets and relationships | Read-only concept tools (#216) |
| Phone layout | Required by the design system | Built and captured in #217 |

Reused as it is: the CodeMirror YAML editor, the embedding service, the lexical matcher and rank fusion used by grounding, the join path resolver's "not connected" result, the right-hand drawer pattern, and the design system kit.

## 10. Delivery plan

| Step | Issue | Delivers | Needs |
|---|---|---|---|
| BO.1 | #203 | This document | none |
| BO.2 | #204 | Graph responses without embedding vectors | none |
| BO.3 | #205 | Tables, document types and the validator | none |
| BO.4 | #206 | Concept and mapping API, validation, import and export | BO.3 |
| BO.5 | #207 | A draft business model for every ontology; edits survive rebuilds | BO.4 |
| BO.6 | #208 | Graph projection and data status | BO.4 |
| BO.7 | #209 | Slice endpoints for scale | BO.6 |
| BO.8 | #210 | Search by meaning | BO.6 |
| BO.16 | #196 | Card graph renderer shared by all three views | none |
| BO.9 | #211 | Business, Mapping and Physical views | BO.7, BO.16 |
| BO.17 | #198 | Neighbour highlight in every view; recentring in the business view | BO.16, BO.9 |
| BO.10 | #212 | Concept details drawer | BO.9 |
| BO.11 | #213 | YAML view, editor and downloads | BO.10 |
| BO.12 | #214 | Domains, overview, Explore with search, Browse, Glossary | BO.8, BO.9 |
| BO.13 | #215 | Data Agent reads concepts; "no data yet" | BO.6 |
| BO.14 | #216 | Read-only MCP tools for concepts | BO.4 |
| BO.15 | #217 | Phone layouts, real screenshots, scale measurement, documentation | BO.9 to BO.12 |

BO.16 and BO.17 keep their original issue numbers because they were moved here from the former graph epic; the order to build in is the order of the table.

What a business user gets, in order:

1. After BO.9: the Business view of every existing ontology, from the generated draft.
2. After BO.10 and BO.11: full details, and the ability to correct and own the business model.
3. After BO.12: comfort at thousands of concepts.
4. After BO.13: a Data Agent that speaks the business's language about what exists and what has no data.

Related work:

- **Graph visualization, former epic #194 (closed).** It was folded into epic #202. Its view model (#195) is done; its card renderer and its highlight work continue as BO.16 (#196) and BO.17 (#198); its join-label and fields-in-cards issues (#197, #199) were closed, and their scope is the Physical view in BO.9 (#211).
- **Business knowledge, epic #167.** Its governed pages (definitions, rules, policies in prose) should be linkable to concepts, and should share the Rules tab with the concept rules described here.

## 11. Decisions and open questions

Decided:

| Decision | Choice |
|---|---|
| Default view | Business |
| Where the business model lives | Knecta tables shaped after the Ossie ontology and mapping drafts |
| Semantic model format | Stays on Ossie 0.1.1 for now |
| Where domain and synonyms live | `knecta:` annotations |
| Who works out the data status | The system, never a person |
| Who may change a concept | A signed-in user with `ontologies:write`; never an agent |
| First business model of an ontology | Generated as a draft from the semantic model by deterministic code |

Open:

| Question | Default if not answered |
|---|---|
| Should editing the business model need a narrower permission than `ontologies:write`? | No; Admin and Contributor can edit |
| Should a model be allowed to propose concepts or mappings for a person to review? | No, not in this work |
| When does the stored semantic model move to Ossie 0.3? | After 0.3 is released, as its own epic |
| Are rules ever checked against the data? | Not in this work; they are stored, shown and searchable |
