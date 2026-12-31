# Ontology Experience

How Knecta shows an ontology to the people who own the business meaning, and how that experience is built.

| | |
|---|---|
| **Status** | Built. Epic #202 is delivered (BO.1 to BO.18, #203 to #217, #196, #198, #235). This document records, section by section, what was **built** as designed, what was **changed** and what was **dropped**. |
| **Tracking** | Epic [#202](https://github.com/marinoscar/knecta/issues/202), child issues #203 to #217, #196 and #198 |
| **Audience** | Business owners and data stewards (sections 1 to 6), engineers and coding agents (sections 7 to 11) |
| **Foundation** | [Apache Ossie](https://github.com/apache/ossie): the semantic model, ontology and mapping specifications |
| **Related** | [`specs/ONTOLOGY.md`](specs/ONTOLOGY.md), [`specs/DATA_AGENT.md`](specs/DATA_AGENT.md), [`UX-DESIGN-SYSTEM.md`](UX-DESIGN-SYSTEM.md), [`research/ontology-landscape-2026-12.md`](research/ontology-landscape-2026-12.md) |

The pictures in section 4 are **screenshots of the real app**, taken by `scripts/ux-screens/web.mjs` (headful Chromium) from a generated fixture business model; this document shows the dark theme, desktop and phone. The original **design mocks**, hand-placed with invented content (an "Upstream operations" ontology of 2,800 elements), are kept in [`ux/mocks/ontology/`](ux/mocks/ontology/) and linked from each section as *design intent*: they show the intended cards, labels, statuses and controls; real positions come from the layout engine.

How to read the marks in section 4 and 10:

| Mark | Meaning |
|---|---|
| **Built** | In the product as the design describes it |
| **Changed** | In the product, differently from the design; the paragraph says how |
| **Dropped** | Not built; the paragraph says why |

## Contents

1. [Why this changes](#1-why-this-changes)
2. [What we learned](#2-what-we-learned)
3. [The idea in one picture](#3-the-idea-in-one-picture)
4. [The experience, screen by screen](#4-the-experience-screen-by-screen)
5. [Vocabulary](#5-vocabulary)
6. [How it copes with bad data](#6-how-it-copes-with-bad-data)
7. [Foundation: Apache Ossie](#7-foundation-apache-ossie)
8. [How it is built](#8-how-it-is-built)
9. [What exists today](#9-what-exists-today)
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

The ontology is the third of four parts: connection, semantic model, ontology, Data Agent ([how Knecta fits together](guides/HOW-KNECTA-FITS-TOGETHER.md)). Its page shows that flow with one concept as the example, and **What do you want to change?** links to each part.

![How it fits together on the ontology page](ux/screenshots/web-ontology-detail-flow-desktop-dark.png)

One ontology, three views of it:

| View | Shows | For | Changes when |
|---|---|---|---|
| **Business** (default) | Concepts, relationships as sentences, rules, KPIs | Business users | A person edits the business model |
| **Mapping** | The same graph, tinted by how well the data supports each concept, with the sources named | Data stewards | A person edits the mapping, or the data model changes |
| **Physical** | The tables of the semantic model (`datasets`), their fields and joins | Engineers, and the Data Agent's SQL | The ontology is rebuilt from the semantic model |

And three ways in, because a large ontology cannot be shown at once:

| Entry | Use it to |
|---|---|
| **Domains** | See the whole ontology as a dozen subject areas and pick one |
| **Explore** | Search by meaning, then walk the neighbourhood of a concept |
| **Browse** | Go through the "kind of" hierarchy or a filterable list |

## 4. The experience, screen by screen

### 4.0 Start from a file

**Built (#1295).** "New ontology" has a third choice, **From a file**, beside "From a semantic model" and "From the business". The domain screens are in §4.8b.

- The file is an Excel workbook, a YAML or JSON file, or a **Knecta package** (a complete `.knecta.zip`, which makes a new semantic model and a new ontology after a check that asks which of your connections each source is). A blank workbook and a starter file can be downloaded in the dialog.
- A workbook goes straight to the preview. A YAML or JSON file opens the import dialog, already checked, and also lists the domains it adds, changes or removes.
- The ontology is created first, empty, then the file is checked and the ontology page shows what it would add. **Import everything** saves it as one version. **Not now** leaves the empty ontology, which can be imported into later.
- The name comes from the file name until the person types one.
- If the upload fails, **Upload again** repeats the upload only. A second ontology is never created.

<table>
<tr><td align="center"><b>A workbook is chosen</b><br><img src="ux/screenshots/web-ontology-new-file-desktop-dark.png" width="420" alt="New ontology from a workbook, desktop, dark"></td><td align="center"><b>YAML or JSON</b><br><img src="ux/screenshots/web-ontology-new-yaml-desktop-dark.png" width="420" alt="New ontology from YAML or JSON, desktop, dark"></td></tr>
<tr><td align="center" colspan="2"><b>Phone</b><br><img src="ux/screenshots/web-ontology-new-file-phone-dark.png" width="200" alt="New ontology from a workbook, phone, dark"></td></tr>
</table>

The approved design mocks (designs, not pictures of the product):

<table>
<tr><td align="center"><b>Excel workbook</b><br><img src="ux/mocks/ontology-start-and-domains/01-new-ontology-from-file-dark.png" width="420" alt="Mock: Excel workbook, dark"></td><td align="center"><b>A workbook is chosen</b><br><img src="ux/mocks/ontology-start-and-domains/02-new-ontology-workbook-chosen-dark.png" width="420" alt="Mock: A workbook is chosen, dark"></td></tr>
<tr><td align="center"><b>YAML or JSON, with starter files</b><br><img src="ux/mocks/ontology-start-and-domains/03-new-ontology-yaml-json-dark.png" width="420" alt="Mock: YAML or JSON, with starter files, dark"></td><td align="center"><b>What the file adds, by domain</b><br><img src="ux/mocks/ontology-start-and-domains/04-file-preview-dark.png" width="420" alt="Mock: What the file adds, by domain, dark"></td></tr>
<tr><td align="center" colspan="2"><b>Phone: From a file</b><br><img src="ux/mocks/ontology-start-and-domains/13-phone-new-ontology-dark.png" width="200" alt="Mock: Phone: From a file, dark"></td></tr>
</table>

### 4.1 Business view

**Built.** The Graph tab opens on Business. The screenshot is the generated "Upstream operations"-style fixture: cards with definitions and a status, relationships as verbs, KPIs attached to concepts. Design intent: [01-business-view-dark.png](ux/mocks/ontology/01-business-view-dark.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-detail-desktop-dark.png" width="420" alt="Business view, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-business-phone-dark.png" width="200" alt="Business view, phone, dark"></td></tr>
</table>

- Each **card** is a business concept with its name, a plain-language definition and a data status.
- Each **line** is a relationship, labelled with its verb ("places", "contains", "covers"). Hovering a line shows the full sentences in both directions.
- **Lines and names stay readable (#1255).** The cards are drawn in layers when no line runs behind a card it does not belong to; otherwise they are placed around the centre, so that the fewest lines are hidden (a large part with many links goes around the centre at once). In a large part the other cards keep a distance that leaves room for the lines, but up to eight neighbours of the centre stand close to it, so that zooming in there shows them. Each name is then written on its own line, as near to its middle as it can be without covering a card or another name. A name without room is drawn where it covers the least, and hovering its line shows the full sentence. The same concepts always give the same picture, and **Re-arrange** brings it back after cards were moved.
- **KPIs** are attached to the concept they measure.
- A concept with **no data** is still drawn, with a dashed border.
- When concepts have no mapping, a user with `ontologies:write` sees the notice "N concepts are not mapped to data" above the view, with the action **Map from the semantic model**. Someone who can also read semantic models first gets **Choose the data**, which leads to the screen where a person confirms each concept. **Map from the semantic model** maps by name, without asking about each one; it maps what it can and reports how many it mapped and how many it could not. It is not shown in full screen.
- When the business model is above the API's safety limit, the notice "Part of this business model is not shown" gives the true totals (`business/LayerNotice.tsx`, #699). It sits above the Business and Mapping views and in the Glossary; when links are left out, the graph views also say "Showing X of Y links". It is not shown in full screen (screens `ontology-over-limit` and `ontology-over-limit-glossary` in `scripts/ux-screens/web.mjs`).
- There is no table name anywhere. A bridge table such as `order_items` is not a box; it is simply how "Order contains Product" is stored.

The dark theme is shown above; the design mock in light is [02-business-view-light.png](ux/mocks/ontology/02-business-view-light.png). A phone opens on Browse (the list) with a **Show graph** action; the phone picture is the graph itself.

**With no data connected (#1229).** An ontology that starts from the business has the same view. A panel above it shows the four steps to an answer with data (#1507): **Describe the business**, **Choose a semantic model**, **Match each concept to a table** and **Ask about the numbers**, with a button on the first one not done and a link to the data gaps. A phone can close the panel until the next visit. Every card is dashed and says "No data yet"; the notice about mapping is not shown. Mapping and Physical say "Starts when data is connected". With no concepts, the first step offers **New concept** and **Start from Excel**, with "Download a blank template" (§4.11b).

<table>
<tr><td align="center"><b>Business only, desktop, dark</b><br><img src="ux/screenshots/web-ontology-business-only-desktop-dark.png" width="420" alt="A business-only ontology with its chips and the four steps to an answer with data, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-business-only-phone-dark.png" width="200" alt="A business-only ontology on a phone, the list of concepts, dark"></td></tr>
<tr><td align="center"><b>Mapping waits for data, dark</b><br><img src="ux/screenshots/web-ontology-business-only-mapping-desktop-dark.png" width="420" alt="The Mapping view that says it starts when data is connected, dark"></td><td align="center"><b>No concepts yet, dark</b><br><img src="ux/screenshots/web-ontology-business-only-empty-phone-dark.png" width="200" alt="An empty business-only ontology that offers a new concept and a start from Excel, phone, dark"></td></tr>
<tr><td align="center"><b>Many links between few concepts, dark</b><br><img src="ux/screenshots/web-ontology-readable-links-desktop-dark.png" width="420" alt="A purchasing process of five concepts and eight relationships: every line and every name can be read, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-readable-links-phone-dark.png" width="200" alt="The same purchasing process on a phone, dark"></td></tr>
</table>

### 4.2 Open a concept

The Data tab of a concept starts with its path: concept, table and connection, each a link (#1509).

![The path from a concept to its connection](ux/screenshots/web-ontology-concept-data-path-desktop-dark.png)

**Built.** Selecting a concept lights its neighbours and opens the details drawer (640 px on a desktop, full screen on a phone). Design intent: [03-open-a-concept.png](ux/mocks/ontology/03-open-a-concept.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-desktop-dark.png" width="420" alt="Concept details, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-concept-phone-dark.png" width="200" alt="Concept details, phone, dark"></td></tr>
</table>

Selecting a concept lights its neighbours and opens its details: meaning first, data last.

**Write or edit a concept.** **New concept** in the toolbar and **Edit** in the details open a form in plain words: what it is called, what it means, what you need to know about it and how it connects to the rest. Design intent: [02-new-concept-dark.png](ux/mocks/business-first-ontology/02-new-concept-dark.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-form-desktop-dark.png" width="420" alt="The New concept form, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-concept-form-phone-dark.png" width="200" alt="The New concept form, phone, dark"></td></tr>
</table>

A relationship is a sentence. When no concept has the name you type, the form offers to create it.

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-form-relationships-desktop-dark.png" width="420" alt="Creating a concept from a relationship, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-concept-form-relationships-phone-dark.png" width="200" alt="Creating a concept from a relationship, phone, dark"></td></tr>
</table>

Editing says what the form does not show and links to the YAML tab. Saving keeps the data mapping, except the links of an attribute or relationship you remove, which the form says first; and the confirmation links to the new version in the history.

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-form-edit-desktop-dark.png" width="420" alt="Editing a concept, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-concept-form-edit-phone-dark.png" width="200" alt="Editing a concept, phone, dark"></td></tr>
</table>

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-form-saved-desktop-dark.png" width="420" alt="A saved concept with the link to its version, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-concept-form-saved-phone-dark.png" width="200" alt="A saved concept with the link to its version, phone, dark"></td></tr>
</table>

**Connect concepts to data.** An ontology that began with the business gets its data later. **Connect data**, or **Choose a semantic model** in the steps panel, asks for the semantic model once, says what happens next and that the choice is for good, and links to the chosen model and to creating one. How to use it: [the guide](guides/BUSINESS-FIRST-ONTOLOGY.md). Design intent: [06](ux/mocks/business-first-ontology/06-connect-data-dark.png), [07](ux/mocks/business-first-ontology/07-confirm-matches-dark.png), [08](ux/mocks/business-first-ontology/08-graph-with-data-dark.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-connect-data-desktop-dark.png" width="420" alt="The Choose a semantic model dialog, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-connect-data-phone-dark.png" width="200" alt="The Choose a semantic model dialog, phone, dark"></td></tr>
</table>

Knecta suggests a table and fields for each concept and says why, and how sure it is. A person confirms each concept; what has no match stays without data. On a phone: the list, then one concept per screen.

When no table fits, the concept offers three ways in words: choose a table, add the missing one to the semantic model and come back, or leave it. After the model changed, the same screen rebuilds the ontology and keeps the choices.

<table>
<tr><td align="center"><b>No table fits, desktop, dark</b><br><img src="ux/screenshots/web-ontology-connect-no-table-desktop-dark.png" width="420" alt="Three choices for a concept that no table looks like, desktop, dark"></td><td align="center"><b>The model changed, phone, dark</b><br><img src="ux/screenshots/web-ontology-connect-model-changed-phone-dark.png" width="200" alt="The notice that the semantic model changed, with Rebuild ontology, phone, dark"></td></tr>
</table>

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-connect-concepts-desktop-dark.png" width="420" alt="Connecting concepts to data, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-connect-concepts-phone-dark.png" width="200" alt="Connecting concepts to data, phone, dark"></td></tr>
</table>

One button connects all the confirmed concepts, as one version of the history.

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-connected-desktop-dark.png" width="420" alt="The result on the ontology page, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-connected-phone-dark.png" width="200" alt="The result on the ontology page, phone, dark"></td></tr>
</table>

### 4.3 Mapping view

**Built.** Same layout, cards tinted by status, the mapped sources in monospace on each card. Design intent: [04-mapping-view.png](ux/mocks/ontology/04-mapping-view.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-mapping-desktop-dark.png" width="420" alt="Mapping view, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-mapping-phone-dark.png" width="200" alt="Mapping view, phone, dark"></td></tr>
</table>

The graph does not move. Each card is tinted by its status and names the tables behind it. This is where a steward sees that Supplier has no data and that two sources disagree about Customer.

### 4.4 Physical view

**Built.** Datasets and joins; Show Fields opens the cards (below). The Data Agent still uses this graph. Design intent: [05-physical-view.png](ux/mocks/ontology/05-physical-view.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-physical-desktop-dark.png" width="420" alt="Physical view, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-physical-phone-dark.png" width="200" alt="Physical view, phone, dark"></td></tr>
</table>

<img src="ux/screenshots/web-ontology-physical-fields-desktop-dark.png" width="420" alt="Physical view with fields shown, desktop, dark">

The tables and joins, for engineers. This is also what the Data Agent uses to write SQL, and it does not change.

**Loading (#698).** The data graph is loaded only when this view opens, not with the page. The business Explore view reads only the small overview, to put KPIs on concepts. If that fails, the concepts are drawn without KPIs and a message offers a retry.

- **Up to 150 datasets.** The whole graph is drawn, as before.
- **More than 150 datasets.** The view draws a part, around one dataset or metric. It starts from the dataset with the most relationships, with one hop around it (two on request), and at most 150 datasets.
- **It says what is not drawn.** A note above the canvas reads "Showing N of M datasets, around X". It adds how many datasets or metrics within reach are left out by a limit. The toolbar count covers only what is drawn ("27 datasets · 32 joins · 4 metrics"); the total ("of 2,000") is only in the note.
- **Layout.** When a dataset with many neighbours would give one very wide line, or when a join would run behind a card it does not belong to, the cards are placed around the centre, so that every join can be followed from one end to the other (#733). In a part of about 150 cards two hops out, a few joins can still run behind a card: cards that stand further apart would be too small to read. The more neighbours, the further they stand from the centre. The view of a part is fitted again when cards change size, for example with Show Fields; other changes keep your zoom. Graphs of up to 150 datasets keep their layout.
- **Moving.** Search for a dataset, field or metric (at least 2 characters) to draw what is around it; a field also opens in the inspector. When there are more matches, the list ends with "Only the first matches are listed. Type more to narrow them." "Centre on the selection" in the toolbar, or a related dataset that is not drawn, moves the centre. These take the place of dataset search and focus.
- **Details on demand.** A dataset's fields and YAML are loaded when it is opened. With Show Fields, fields are listed for the datasets you have opened. Joins of datasets not opened yet show the relationship name, not the columns. A very large dataset is marked as only partly loaded.
- **Download PNG** saves the part that is drawn.

<table>
<tr><td align="center"><b>More than 150 datasets, dark</b><br><img src="ux/screenshots/web-ontology-physical-large-desktop-dark.png" width="420" alt="Physical view of a large ontology, desktop, dark"></td><td align="center"><b>Search, dark</b><br><img src="ux/screenshots/web-ontology-physical-large-search-desktop-dark.png" width="420" alt="Search in the Physical view, desktop, dark"></td></tr>
<tr><td align="center"><b>One dataset, dark</b><br><img src="ux/screenshots/web-ontology-physical-large-dataset-desktop-dark.png" width="420" alt="Dataset inspector on a large ontology, desktop, dark"></td><td align="center"><b>With fields, dark</b><br><img src="ux/screenshots/web-ontology-physical-large-fields-desktop-dark.png" width="420" alt="Fields of the centre dataset on a large ontology, desktop, dark"></td></tr>
<tr><td align="center"><b>With fields, phone, dark</b><br><img src="ux/screenshots/web-ontology-physical-large-fields-phone-dark.png" width="200" alt="Fields of the centre dataset on a large ontology, phone, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-physical-large-phone-dark.png" width="200" alt="Physical view of a large ontology, phone, dark"></td></tr>
</table>

### 4.5 Scale: start at the domains

**Changed.** Built as bubbles sized by concept count, links with counts and an attention line per domain. Below `sm` the bubbles are replaced by a list of domains with their counts. An ontology of more than 60 concepts opens here. Design intent: [06-scale-domains.png](ux/mocks/ontology/06-scale-domains.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-domains-desktop-dark.png" width="420" alt="Domains, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-domains-phone-dark.png" width="200" alt="Domains, phone, dark"></td></tr>
</table>

An ontology with more than a few dozen concepts opens here. Each bubble is a domain, sized by its number of concepts. The number on a line is how many relationships cross between two domains. A flag shows where concepts lack data.

### 4.6 Scale: the whole ontology, zoomed out

**Changed (#512).** Every entity concept at once, reached with "Show every concept", with a choice of what is drawn and how it is arranged. Design intent: [07-scale-overview.png](ux/mocks/ontology/07-scale-overview.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-overview-desktop-dark.png" width="420" alt="Overview, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-overview-phone-dark.png" width="200" alt="Overview, phone, dark"></td></tr>
</table>

| Control | Choices |
|---|---|
| **Show** | **Dots** (sized by links), **Names** (one pill per concept) or **Attributes** (one card per concept: identifiers first, up to 4 attributes with value type, then "+N more attributes"). Opens on Names up to 200 concepts, on Dots above |
| **Arrange** | **Domain** (one block per domain, the most connected in the middle), **Flow** (columns left to right along the links; concepts without a link in a "Not connected" block) or **Grid** (one block per domain, in name order) |
| **Auto arrange** | Concepts can be dragged; this puts them back and fits the view. Dragged positions are not saved |

- **Readable at any size.** The layout never overlaps concepts. Domain titles and the names drawn over dots or zoomed-out blocks keep a fixed size and never overlap each other; only the names that fit are drawn (at most 60), most connected first, inside their domain block; a pill or card at least 48 px wide on screen carries its name itself, cut with an ellipsis. A name is never drawn twice. Fit never zooms in past 100%.
- **Attributes need room.** They are fetched and shown only while 60 or fewer concepts are in view and the zoom is high enough to read them. Otherwise a notice says, for example, "Attributes appear at 60 concepts or fewer in view." and offers **Zoom in**.
- **On a portrait canvas (a phone).** With Names or Attributes and at most 60 concepts, Domain and Grid put one pill or card per row, one block under another, and Flow becomes an indented outline. The view opens on its width at a readable zoom; the rest is reached by panning.
- **Marks.** A concept without a link has a dashed border; the most connected concept of each domain a thicker one. Because twelve colours cannot be told apart reliably, Domain and Grid also write each domain's name over its block.
- **Address.** `?arrange=domain|flow|grid` and `?show=dots|names|attributes`, each left out at its default.
- **Click** a concept to open Explore on it. On a phone, Show, Arrange and Auto arrange are in the toolbar's menu.

### 4.7 Scale: search by meaning, then explore

**Built.** Search by meaning, results grouped, the neighbourhood of the chosen result; never more than 150 cards. Design intent: [08-scale-search-explore.png](ux/mocks/ontology/08-scale-search-explore.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-explore-search-desktop-dark.png" width="420" alt="Explore with search results, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-explore-search-phone-dark.png" width="200" alt="Explore with search results, phone, dark"></td></tr>
</table>

- The user types what they mean: "what do we produce from a well".
- Results are grouped: concepts, relationships ("Well produces Production Volume"), KPIs and rules.
- Choosing a result draws its neighbourhood: here 10 of 412 concepts.
- A relationship that fans out to many concepts collapses into one group card ("14 kinds of equipment") that opens on click.

### 4.8 Scale: browse by kind, or as a list

**Built.** The "kind of" tree beside a filterable list of concepts. On a phone the tree sits behind a "Kinds of things" button. Design intent: [09-scale-browse.png](ux/mocks/ontology/09-scale-browse.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-browse-desktop-dark.png" width="420" alt="Browse, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-browse-phone-dark.png" width="200" alt="Browse, phone, dark"></td></tr>
</table>

The hierarchy on the left follows "is a kind of". A concept with two parents appears under both. The table on the right filters by domain, by "Calculated" and by "Not connected".

In the app (BO.12, #214), each way in keeps its state in the address, so a view can be shared and the Back button works: `?entry=domains|explore|browse|overview`; the overview adds `arrange` and `show` (4.6); Explore adds `centre`, `depth` (1 to 3 hops), `limit`, `domain`, `q` (the search) and `rel` (a relationship hit, highlighted around its concept); Browse adds `bdomain`, `filter` (`calculated`, `unconnected`, `attention`), `bq`, `kind` and `page`. An ontology with more than 60 concepts opens at Domains. Explore never draws more than 150 concept cards; "Show more" widens the neighbourhood in steps of 60. When meaning search is unavailable the results say so and show name matches only. Real screenshots: `docs/ux/screenshots/web-ontology-{domains,overview,explore-search,browse,glossary}-*.png`.

### 4.8b Editing domains

**Built (SMQ.21, #484).** A person with `ontologies:write` can change domains from the screens that show them. Details: [ONTOLOGY.md, "Domains in the web app"](specs/ONTOLOGY.md#domains-in-the-web-app-smq21).

- **Drawer:** the Domain fact is a picker. Pick a domain, "Unassigned" or type a new name.
- **Browse:** tick concepts, then **Assign domain…** (up to 500 at a time).
- **Domains view:** **Suggest domains**, **Use the semantic model's domains** and **Add domain** and **Edit domains**, a list where each domain has **Rename…**, **Describe…**, **Merge into…** and **Remove domain**.
- **Suggest domains:** choose the scope, then review. Each proposed move has a checkbox, a reason and its source; concepts without a domain are ticked, concepts that have one are not. Nothing is saved until **Apply selected**. A note says when the list was cut at 400 concepts.
- **Unassigned** in the Domains view opens Browse on the concepts without a domain.
- A person who cannot edit reads the domain descriptions in the Domains view: beside the drawing, or in each row on a phone.

<table>
<tr><td align="center"><b>Edit domains</b><br><img src="ux/screenshots/web-ontology-domains-menu-desktop-dark.png" width="420" alt="Edit domains list with a domain menu, desktop, dark"></td><td align="center"><b>Review the suggestion</b><br><img src="ux/screenshots/web-ontology-domains-suggest-desktop-dark.png" width="420" alt="Review the suggested domains, desktop, dark"></td></tr>
<tr><td align="center" colspan="2"><b>Assign domain in Browse</b><br><img src="ux/screenshots/web-ontology-browse-assign-desktop-dark.png" width="420" alt="Browse with Assign domain, desktop, dark"></td></tr>
</table>

**Domains of their own. Built (#1290, #1292).** A domain can be added before any concept exists, has a description, and stays until someone removes it. Removing a domain never deletes a concept. The pictures below are the approved mocks (2026-12-28, epic #1288), not screenshots. Rules: [ONTOLOGY.md, "Domains of their own"](specs/ONTOLOGY.md#domains-of-their-own).

- **The Domain field** always offers **New domain…**, and shows each domain's description and number of concepts. A search matches names only.
- **Add domain** is on the empty ontology, in the Domains view and in **Edit domains**, which also describes a domain. **Add and add another** saves and empties the form. A save that fails says why and keeps what was typed.
- **A domain without concepts** is a dashed bubble that says "No concepts yet". Opening it starts a new concept in it; a reader has nothing to open. With domains and no concept, the ontology opens on Domains; Explore, Browse and Overview say "No concepts yet".
- The header of an ontology without a semantic model counts its domains.
- The API behind these screens is #1291. The workbook has a Domains sheet (#1293; [EXCEL-WORKBOOKS](specs/EXCEL-WORKBOOKS.md), 2.3). On an ontology with no concept, the preview of a filled workbook shows totals and what will be added, by domain.

<table>
<tr><td align="center"><b>Empty ontology with Add domain</b><br><img src="ux/screenshots/web-domains-empty-ontology-desktop-dark.png" width="420" alt="Empty ontology with Add domain"></td><td align="center"><b>Add domain</b><br><img src="ux/screenshots/web-domains-add-desktop-dark.png" width="420" alt="Add domain dialog"></td></tr>
<tr><td align="center"><b>Domains view with empty domains</b><br><img src="ux/screenshots/web-domains-without-concepts-desktop-dark.png" width="420" alt="Domains view with domains that have no concepts"></td><td align="center"><b>Edit domains</b><br><img src="ux/screenshots/web-domains-edit-desktop-dark.png" width="420" alt="Edit domains dialog"></td></tr>
<tr><td align="center"><b>Domain field with descriptions</b><br><img src="ux/screenshots/web-domains-list-desktop-dark.png" width="420" alt="Domain field of a new concept, with descriptions"></td><td align="center"><b>Phone: Domain field</b><br><img src="ux/screenshots/web-domains-list-phone-dark.png" width="200" alt="Domain field on a phone"></td></tr>
</table>

### 4.8a Glossary

**Built (not in the original mocks).** Added in BO.12.

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-glossary-desktop-dark.png" width="420" alt="Glossary, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-glossary-phone-dark.png" width="200" alt="Glossary, phone, dark"></td></tr>
</table>

The ontology page has a **Glossary** tab beside Graph and Verified queries (`?section=glossary`, search in `gq`). It lists every concept from A to Z with its domain and meaning (a value type with no domain shows none), a letter index, "Read more" for the full description and other names, and a print layout.

### 4.8b Data gaps

**Built (#1235).** The **Data gaps** tab (`?section=gaps`), after Glossary, lists what the business needs and the data does not have. Everyone who can view the ontology sees it.

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-data-gaps-desktop-dark.png" width="420" alt="Data gaps: three totals and the items with the number of questions, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-data-gaps-phone-dark.png" width="200" alt="Data gaps on a phone, a card per item, dark"></td></tr>
</table>

- The items most asked for come first. "Not asked yet" is said for the rest.
- A tap on an item opens it in the concept drawer.
- It shows counts only, never who asked or the text of a question.
- Without recorded counts, the items stay and a notice says why.
- A line under the totals says when answers from before data gaps were recorded are not counted. An administrator gets a link to rebuild the usage records.

### 4.9 Long descriptions and concepts with no relationships

**Built.** Cards clamp at two lines; hovering a card shows a hover card; concepts with no relationship sit in a "Not connected to anything" shelf whose "Show all" opens Browse filtered to them. The details are opened by a tap on the card (not from the hover). Design intent: [10-long-descriptions-unconnected.png](ux/mocks/ontology/10-long-descriptions-unconnected.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-unconnected-desktop-dark.png" width="420" alt="A concept with no relationships, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-concept-unconnected-phone-dark.png" width="200" alt="A concept with no relationships, phone, dark"></td></tr>
</table>

- A card never grows with its text: two lines, then an ellipsis.
- Hovering shows a longer preview and a link to the details.
- Concepts that no relationship connects sit in a "Not connected to anything" shelf. They are part of the ontology and remain searchable.

### 4.10 Concept details

**Built.** Six tabs as listed; each tab count is shown where it means something. Design intent: [11-concept-details.png](ux/mocks/ontology/11-concept-details.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-data-desktop-dark.png" width="420" alt="Concept details, Data tab, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-concept-data-phone-dark.png" width="200" alt="Concept details, Data tab, phone, dark"></td></tr>
</table>

| Tab | Shows |
|---|---|
| Overview | Description, name, what it is a kind of, how it is identified, domain, other names, external equivalent, a sample of attributes and rules, KPIs |
| Attributes | Every attribute, the kind of value it holds, and how it reads ("Well was spudded on SpudDate") |
| Relationships | Its relationships as sentences, its own and those inherited from a parent |
| Rules | Conditions that must hold, and how calculated items are worked out |
| Data | Where each attribute and relationship comes from, and its status |
| YAML | The concept as a document |

A concept that is not connected is shown above (the Relationships tab opens with the notice); the design mock is [12-full-description-unconnected.png](ux/mocks/ontology/12-full-description-unconnected.png). The panel says plainly what "not connected" means: people can still find and read the concept, but the Data Agent cannot combine it with others until a relationship is declared.

### 4.11 YAML: view and download

**Built.** The YAML tab (read-only; scopes This concept, Whole ontology, Its mapping) and a Download menu. On a phone it is read-only with Download. Design intent: [13-ontology-yaml-download.png](ux/mocks/ontology/13-ontology-yaml-download.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-yaml-desktop-dark.png" width="420" alt="YAML tab, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-concept-yaml-phone-dark.png" width="200" alt="YAML tab, phone, dark"></td></tr>
</table>

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-download-desktop-dark.png" width="420" alt="Download menu, desktop, dark"></td></tr>
</table>

Download offers the concept as YAML or JSON, and the whole ontology, mapping or semantic model.

### 4.11b Excel: export and import

**Built (#1267).** The same screens as a semantic model ([EXCEL-WORKBOOKS](specs/EXCEL-WORKBOOKS.md), "Web behaviour"), for filling in and checking the business layer with people who work in Excel.

- **Export**, in the page header, opens a window with **Complete package** (first and selected), **Excel workbook**, **Separate files** (ontology, data links and semantic model as YAML or JSON) and, for an ontology with a data graph, **RDF**.
- **Import business model** first asks **Excel workbook** (default) or **YAML or JSON** (the same window: the file is checked and imported in the background, and its data links are shown after the changes). It is not offered while the ontology is built or deleted, and the page says why. A viewer without `ontologies:write` sees Export only.
- **No concepts yet:** **New concept**, **Start from Excel** and "Download a blank template". The template has example rows, and the screen says to replace them.
- **Preview:** grouped by concept, so a renamed concept and its new attributes read as one thing. A heading says `Renamed, was “Salesperson”` or "New concept"; the title counts both ("3 concepts, 7 changes"). At most 500 changes are listed, and it says so. A concept that has data already keeps its data columns: a warning names it and leads to it.
- After an import the graph, the Glossary and the concept drawer read the layer again, and the card "Imported n changes" leads to the version in History.

### 4.12 YAML: edit

**Built.** Checked 400 ms after the last keystroke with `POST /business/validate`; the problem is marked on its line and Save stays disabled. Changed for phones: editing is not offered below `sm`; the screen says "Edit on a larger screen". Design intent: [14-edit-ontology-yaml.png](ux/mocks/ontology/14-edit-ontology-yaml.png).

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-concept-yaml-edit-desktop-dark.png" width="420" alt="Editing the YAML with a problem, desktop, dark"></td></tr>
</table>

The document is checked as it is typed. A mistake is marked on its line with a plain message and a suggestion. Save stays disabled until it is fixed. Saving changes the business model only; the data mapping is not touched.

### 4.13 Data: the mapping behind a concept

**Built.** Every attribute and relationship with its source expression and status in words, and the mapping as YAML (editable on a larger screen). Design intent: [15-data-tab-mapping.png](ux/mocks/ontology/15-data-tab-mapping.png).

The tab starts with the path from the concept to its table and connection. A concept without data offers **Connect concepts to data**; there **Change table** opens a chooser over the tables of the semantic model, and **Open semantic model** leads to adding a missing table and back ([guide](guides/BUSINESS-FIRST-ONTOLOGY.md#connect-the-data)).

### 4.14 Relationship shapes

**Built.** All six shapes are drawn by the Business view (three-way pill, flag chip, loop, one line with both sentences on hover, dashed calculated border, inherited lines). The fixture screenshots above show them; the design mock is the reference. Design intent: [16-relationship-shapes.png](ux/mocks/ontology/16-relationship-shapes.png).

| Case | Example | Drawn as |
|---|---|---|
| Three or more concepts | "Operator drilled Well with Rig" | One relationship node joined to each concept. A value such as the date stays inside the node. |
| One concept only | "Well is offshore" | A flag on the card |
| The same concept twice | "Facility feeds Facility (downstream)" | A loop, with the role name |
| Two directions | "Well belongs to Field", "Field contains Well" | One line; both sentences on hover |
| Calculated | "Producing Well: a Well that has produced something" | A dashed accent border and a "Calculated" tag |
| Inherited | Producing Well "belongs to Field", from Well | Listed with "from Well" |

### 4.15 Full screen

**Built (#467).** The last button of the graph toolbar, "Full screen (F)", shows only the canvas and its tools: no top bar, navigation, page header or tabs. F toggles it on the Graph tab when focus is not in a text field. Design intent: [ontology-fullscreen mocks](ux/mocks/ontology-fullscreen/README.md); screenshots `web-ontology-fullscreen-*` in `docs/ux/screenshots/`.

- **Layout.** One floating toolbar on top: ontology name, Domains / Explore / Browse, search, Business / Mapping / Physical, the view's own tools ("Show every concept", "Centre here"; in the overview, Show, Arrange and "Auto arrange"; Physical keeps dataset search, focus and join labels; above 150 datasets, its search and "Centre on the selection" replace the first two), a "More" menu and "Exit full screen (Esc)". Zoom, fit and re-arrange sit at the bottom right; the legend, a strip below the drawing, folds to one line. The depth switch, the domain chip and "Show more" stay just under the toolbar.
- **Drawer and search.** The concept drawer covers the right edge from top to bottom and the floating tools move clear of it. Search results open as a popover under the toolbar instead of a side panel.
- **State.** Full screen is not in the URL and the panel never remounts: switching view, entry or concept keeps it, and leaving returns to the same view, concept and query.
- **Esc.** Where the browser supports Keyboard Lock, Escape is locked: a tap closes a popup and holding it (600 ms) leaves. Elsewhere the browser's Esc leaves and the page follows `fullscreenchange`. Where there is no Fullscreen API (iPhone Safari), the mode hides the app shell only and Esc leaves.
- **Auto-hide.** Off by default. "Fold the tools when idle" in the toolbar's menu folds the toolbar to a pill after 3 seconds without pointer, touch or key, and fades the zoom group and legend; never while search, a menu or the drawer is open. The choice is kept in the browser (`localStorage`, `knecta.ontology.fullscreenAutoHide`): user settings are validated by a strict schema on the API.
- **Phone.** One row: a view menu (start from, view, the view's tools, auto-hide), a search button that opens the field in the row, and exit. Zoom at the bottom right, the legend folded, the concept drawer as a bottom sheet, every target 44 px. The "Not connected" shelf is left out below `md`; those concepts stay in Browse and search.
- **Built from.** `apps/web/src/components/ontologies/business/graphFullscreen.tsx` (the hook, Esc and F, auto-hide), `GraphFullscreenFrame.tsx` (the wrapper), `FullscreenToolbar.tsx`, and `useShellImmersive` (`apps/web/src/components/shell/immersive.ts`). The browser's full screen is requested on the document, not on the wrapper, so menus, tooltips and dialogs (portalled to the body) still show. No new endpoint: the same slice calls as outside full screen.

### 4.16 Download PNG

**Built (#537).** **Download PNG**, in the graph toolbar, saves the diagram as a high definition picture for a deck or a document. It works in the Physical, Domains, Business and Mapping views and in the overview, in the normal toolbar, in full screen and, on a phone, in the toolbar's menu. It is off while the graph is empty or being laid out. Lists have no picture: Browse, Glossary and the list of domains on a phone. Neither has the join graph dialog of the Data Agent.

<table>
<tr><td align="center"><b>Desktop, dark</b><br><img src="ux/screenshots/web-ontology-download-png-desktop-dark.png" width="420" alt="Download PNG dialog, desktop, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-download-png-phone-dark.png" width="200" alt="Download PNG dialog, phone, dark"></td></tr>
</table>

| Option | Choices |
|---|---|
| **What** | **Whole diagram** (default), everything the graph holds, also what is off screen; or **Current view only**, the area on screen now |
| **Size** | **4K** (3840 px) or **8K** (7680 px, default), measured on the long edge |
| **Include title and legend** | On by default: the ontology, view and date above the diagram, the legend below it. Neither covers a concept |

- **What the file shows.** The diagram as arranged now (dragged concepts, expanded groups, Focus, Show, Arrange), in the theme on screen, on its background. Card descriptions or data sources, flags, mapping status, domain titles, names and attributes are all in it, drawn sharp at the file's size. Selection, highlight and fading are left out.
- **In the overview**, the names over dots are placed again for the size of the file, so more of them fit than on screen (no limit of 60).
- **File name.** `<ontology>_<view>_<yyyy-mm-dd>_<4k|8k>.png`, where the view is `physical`, `domains`, `business`, `mapping` or `overview`.

<table>
<tr><td align="center"><b>Large ontology, dark</b><br><img src="ux/screenshots/web-ontology-download-png-large-desktop-dark.png" width="420" alt="Download PNG notices on a large ontology, desktop, dark"></td></tr>
</table>

| Limit | What happens |
|---|---|
| **Small text** | When the whole diagram would draw a concept's smallest text under 9 px, the dialog says so before the download and suggests **Current view only**. The names of dots are not measured |
| **Attributes** | Drawn for at most 150 concepts in the picture. Above that the dialog says so and the cards carry names only. If attributes cannot be loaded, the file is saved, those cards carry names only and the dialog says so |
| **8K not possible** | Some browsers, phones most of all, cannot draw a picture that large. The file is then made in 4K and the dialog says so. If 4K fails too, the dialog shows an error and nothing is saved |

The picture is made in the browser: nothing is sent to the server except the request for attributes that are not yet loaded. It has not been tried in Safari or on a real phone.

### 4.17 Doctor tab

**Built (epic #565).** A tab of the ontology page, after Graph, Glossary, Verified queries, Review and History, answers "the source changed: what broke and how do I fix it?". Its badge counts the breaking findings of the last check-up. The diagnosis gives one verdict (Healthy, Needs attention, Needs treatment), what was examined in four layers, and the findings grouped by business concept, so the owner reads "Customer" before a column name. A finding's page shows the change, what it affects and the treatment as steps. The tab also has History, Schedule and Export. It changes nothing by itself. For owners: [the guide](guides/ONTOLOGY-DOCTOR.md); how it behaves: [the specification](specs/ONTOLOGY-DOCTOR.md#web).

<table>
<tr><td align="center"><b>Diagnosis, dark</b><br><img src="ux/screenshots/web-ontology-doctor-desktop-dark.png" width="420" alt="Ontology Doctor diagnosis, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-doctor-phone-dark.png" width="200" alt="Ontology Doctor diagnosis on a phone, dark"></td></tr>
</table>

### 4.17a History tab

**Built (epic #1146).** A tab between Review and Doctor answers "who changed the meaning of this, when, and can I have it back?". It lists every version of the business layer, newest first, with the person and one sentence about the change. **View** opens a panel that groups the change by concept: its definition, its mapping and its relationships as sentences, removed lines marked "−" and added ones "+". A deleted concept is still readable there, marked "Deleted", and **Restore this concept from version N** brings it back with its mapping and relationships. A preview shows everything first, and a restore is a new version: nothing in the history is lost. Everyone who can read the ontology sees the history; restoring and pinning need `ontologies:write`. The concept drawer links to the history of its concept. The data graph is not part of it: its source is the semantic model, which has its own history. How it behaves: [the specification](specs/CHANGE-HISTORY.md#7-the-business-ontology).

<table>
<tr><td align="center"><b>A deleted concept, dark</b><br><img src="ux/screenshots/web-ontology-history-deleted-desktop-dark.png" width="420" alt="The History tab with the panel of a deleted concept, its definition and the restore button, dark"></td><td align="center"><b>Phone, dark</b><br><img src="ux/screenshots/web-ontology-history-deleted-phone-dark.png" width="200" alt="A deleted concept with its definition, mapping and relationships on a phone, dark"></td></tr>
</table>

### 4.18 While it is built

**Built (#695).** A build has five steps: Load tables and fields, Make data searchable, Create business concepts, Connect concepts to data, Make concepts searchable. A rebuild calls the third "Check business concepts": your concepts are kept. So does a retry, which creates drafts only when there are none. Both screens refresh every few seconds while a build runs.

| State | The list | The ontology page |
|---|---|---|
| **Creating** | Percentage, bar, "Step 2 of 5 · Make data searchable"; no counts; "When ready" instead of the Data Agent switch; Delete is blocked | The progress card only: no tabs yet, no node or relationship chips. Delete is disabled. The graph opens by itself when the build ends |
| **Rebuilding** | The same, with a Rebuilding chip and the switch kept; "–" for the counts; Delete is blocked | The progress card only: no tabs until it ends. It warns that questions asked meanwhile may fail. Delete is disabled |
| **Retrying steps 2 to 5** | A Retrying chip, percentage, bar and step; the counts and the switch kept; Delete is blocked | The card above the tabs, which stay usable. Delete is disabled |
| **Partial** | A Partial chip and what is missing | "Ready, but business concepts are not connected" (or what else is missing) above the tabs, what that means for answers, the failed step, **Retry from step N** and **Open the graph** |
| **Failed** | "Stopped at step 1 of 5"; "–" for the counts | "The build stopped at step 1", the reason with a next action, and that the semantic model is unchanged, with **Try again** and **Delete**. The tabs stay; the Graph tab says "No graph was built". No node or relationship chips |
| **Ready, search skipped** (no embedding provider) | A Ready chip, nothing added | No card. One info line: ready without search by meaning, words match only, and what to ask the administrator |

The card shows real counts and the time elapsed, never a time remaining. A blocked Delete on the list stays focusable and its tooltip says "You can delete it when the build ends".

A rebuild shows only the card until it ends. A retry of steps 2 to 5 keeps the tabs usable below the card. When a rebuild disabled verified queries, could not check some, or found concepts without their table or field, an alert says so for 24 hours or until closed, with links to **Verified queries** and the **Glossary**. Closing lasts until the page is loaded again. An ontology that failed before builds were recorded offers **Try again** in the Graph tab. Retry and try again need `ontologies:write`; Delete needs `ontologies:delete`.

<table>
<tr><td align="center"><b>Ontologies list, dark</b><br><img src="ux/screenshots/web-ontologies-building-desktop-dark.png" width="420" alt="Ontologies list, dark"></td><td align="center"><b>Building, dark</b><br><img src="ux/screenshots/web-ontology-build-running-desktop-dark.png" width="420" alt="Building, dark"></td></tr>
<tr><td align="center"><b>Building, phone, dark</b><br><img src="ux/screenshots/web-ontology-build-running-phone-dark.png" width="200" alt="Building, phone, dark"></td><td align="center"><b>Failed, phone, dark</b><br><img src="ux/screenshots/web-ontology-build-failed-phone-dark.png" width="200" alt="Failed, phone, dark"></td></tr>
<tr><td align="center"><b>Partial, dark</b><br><img src="ux/screenshots/web-ontology-build-partial-desktop-dark.png" width="420" alt="Partial, dark"></td><td align="center"><b>Retrying, dark</b><br><img src="ux/screenshots/web-ontology-build-retrying-desktop-dark.png" width="420" alt="A retry from step 4 above the tabs, dark"></td></tr>
<tr><td align="center"><b>Rebuild report, dark</b><br><img src="ux/screenshots/web-ontology-build-report-desktop-dark.png" width="420" alt="What a rebuild reported, dark"></td><td align="center"><b>Search skipped, dark</b><br><img src="ux/screenshots/web-ontology-build-no-search-desktop-dark.png" width="420" alt="Ready without search by meaning, dark"></td></tr>
<tr><td align="center"><b>Search skipped, phone, dark</b><br><img src="ux/screenshots/web-ontology-build-no-search-phone-dark.png" width="200" alt="Ready without search by meaning on a phone, dark"></td></tr>
</table>

### 4.19 While it is deleted

**Built (#744).** Deleting asks first, from the list and the ontology page. The dialog names what goes for good with real counts (chats of everyone, business concepts, verified queries, data graph, check-ups), says the semantic model, its connections and the warehouse data are not touched, and asks for the ontology's name. **Switch off instead** is offered when the ontology is on and the person may change it. When the counts cannot be loaded it names the same things without numbers. The deletion runs in the background, in five steps: Take it out of use, Delete the data graph, Delete the business glossary, Delete chats, Delete what is left. It cannot be stopped or undone.

| State | The list | The ontology page |
|---|---|---|
| **Deleting** | A highlighted row: Deleting chip, percentage, bar, "Step 3 of 5 · Delete the business glossary"; Delete is blocked | No tabs: who started it and when, and the progress card with the five steps and their counts. A person can leave |
| **Deletion stopped** | Deletion stopped chip, percentage, "Stopped at step 2 of 5 · ..." | The card with the reason in plain words, **Continue deleting** (`ontologies:delete`; others are told to ask) and **Back to Ontologies** |
| **Done** | The row is gone; a message says it was deleted and the semantic model is still there | The page returns to the list, with the same message |

A business-only ontology has no semantic model or data graph, so the dialog and the messages do not name them.

No remaining time is shown. A semantic model that has ontologies is not deleted: the message lists them as links.

<table>
<tr><td align="center"><b>Confirmation, dark</b><br><img src="ux/screenshots/web-ontology-delete-confirm-desktop-dark.png" width="420" alt="Confirmation of an ontology deletion, dark"></td><td align="center"><b>Deleting, dark</b><br><img src="ux/screenshots/web-ontology-delete-running-desktop-dark.png" width="420" alt="Progress of a deletion, dark"></td></tr>
<tr><td align="center"><b>List while deleting, dark</b><br><img src="ux/screenshots/web-ontologies-deleting-desktop-dark.png" width="420" alt="The list during a deletion, dark"></td><td align="center"><b>Stopped, dark</b><br><img src="ux/screenshots/web-ontology-delete-stopped-desktop-dark.png" width="420" alt="A stopped deletion, dark"></td></tr>
</table>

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

"No data yet" is about the mapping, not about whether the tables hold rows. A concept's status carries the helper text "No dataset is mapped to this concept" (drawer, list, and the graph's legend and hover card).

Consequences:

- **A concept never disappears because its table did.** Rebuilding the ontology from a changed data model keeps every concept and updates statuses.
- **The Data Agent is honest about it.** Asked about a concept that has no data, it answers that the business model defines it but no data is mapped yet. It does not guess, and it never invents a join.
- **Stewards get a work list.** The Mapping view, the domain flags and the "Needs attention" filter show where to work next.

## 7. Foundation: Apache Ossie

Knecta's semantics follow [Apache Ossie](https://github.com/apache/ossie). The design was written against commit `ed7f5afd32420e8f23e8bc9f7bab92fa6a9e0af8`, specification version `0.3.0.dev0` (a draft); the schemas vendored today are pinned at `5c13e62a`.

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
| Check, import, export, seed | `POST /validate`, `POST /import` (with a dry run), `GET /export`, `GET /concepts/:name/export` (YAML or JSON), `POST /seed` (a draft from the semantic model) |
| Slices for scale | `GET /summary`, `GET /overview`, `GET /concepts` (paged, filtered), `GET /concepts/:name/neighbourhood`, `GET /hierarchy`, `GET /attributes` |
| Search | `GET /search` |

### 8.5 Scale

- Attributes and value types never become cards. In the 2,800-element example, 412 concepts are drawn, not 2,800 nodes.
- Every graph request is a slice with a cap (60 concepts by default, 150 at most). Large fan-outs come back as a group.
- The zoomed-out view uses a compact payload: a name, a domain, a size and a status per concept. Attributes are asked separately, only for the concepts in view and only when 60 or fewer are (at most 100 names a request).
- Search is one embedding call plus keyword matching. No chat-model call.
- Targets, measured on a generated ontology of 3,000 concepts: slice and search responses under 500 ms and under 300 KB. Measured by `scripts/ontology-scale-check.mjs` (see [`TESTING.md`](TESTING.md#the-scale-script)).

### 8.6 Data Agent

Always part of the Data Agent's grounding; it is not a setting (#538):

- Concept names, synonyms and sentences help find the right datasets.
- A concept with no data gives the answer "defined, but no data yet", distinct from "nothing matches".
- Questions about meaning quote the business definition.
- Joins still come only from declared relationships of the semantic model.

## 9. What exists today

What the product had before this work, and what it has now.

| Area | Before | Now |
|---|---|---|
| Business concepts, domains, hierarchy, rules, sentences | None | Four tables, validator, write API, seed, projection (#205 to #208, #270). **Built** |
| Editing an ontology | Not possible; the graph was generated | Concept and mapping edit with validation, YAML editor, import (#206, #213). **Built** |
| Graph API | One response with everything, embeddings included | Slices (#209); vectors removed (#204). **Built** |
| Search | Internal to the Data Agent | `GET /business/search` and the Explore screen (#210, #214). **Built** |
| Graph drawing | A force-directed dot graph | Card renderer (#196), Business, Mapping and Physical views (#211), highlight and recentring (#198). **Built** |
| Node details | A read-only drawer per dataset, field or metric | Concept drawer with six tabs (#212). **Built** |
| YAML | The semantic model only; an ontology exported as RDF Turtle only | Concept, ontology, mapping and semantic model as YAML or JSON; editor with live checks (#213). **Built** |
| Semantic model format | Ossie 0.1.1 | Unchanged |
| Data Agent | Keyed on dataset, field and relationship names | Reads concepts for meaning, answers "no data yet" (#215). **Built, always on** (#538); not measured by a benchmark (no LLM key) |
| History | None | Every version of the business layer, compare and restore (#1176). **Built** |
| MCP | Listed datasets and relationships | Read-only `list_concepts` and `get_concept` (#216). **Built** |
| Flow and file work | None | "How it fits together" on the ontology page, a strip on the semantic model page, the steps to data, a table chooser, a complete package export and import, background file jobs (#1503). **Built** |
| Phone layout | Required by the design system | Every screen captured on a phone with no sideways scroll (#217). **Built** |
| Scale | Not measured | Measured on a generated 3,000-concept ontology by `scripts/ontology-scale-check.mjs` (#217; results in the pull request). **Built** |

**Dropped.** Nothing in the design was dropped. Two former-epic issues (#197, #199) were closed earlier and delivered inside the Physical view (#211).

Reused as it is: the CodeMirror YAML editor, the embedding service, the lexical matcher and rank fusion used by grounding, the join path resolver's "not connected" result, the right-hand drawer pattern, and the design system kit.

## 10. Delivery plan

| Step | Issue | Delivers | Needs | Status |
|---|---|---|---|---|
| BO.1 | #203 | This document | none | Built |
| BO.2 | #204 | Graph responses without embedding vectors | none | Built |
| BO.3 | #205 | Tables, document types and the validator | none | Built |
| BO.4 | #206 | Concept and mapping API, validation, import and export | BO.3 | Built |
| BO.5 | #207 | A draft business model for every ontology; edits survive rebuilds | BO.4 | Built |
| BO.6 | #208 | Graph projection and data status | BO.4 | Built |
| BO.7 | #209 | Slice endpoints for scale | BO.6 | Built |
| BO.8 | #210 | Search by meaning | BO.6 | Built |
| BO.16 | #196 | Card graph renderer shared by all three views | none | Built |
| BO.9 | #211 | Business, Mapping and Physical views | BO.7, BO.16 | Built |
| BO.17 | #198 | Neighbour highlight in every view; recentring in the business view | BO.16, BO.9 | Built |
| BO.10 | #212 | Concept details drawer | BO.9 | Built |
| BO.11 | #213 | YAML view, editor and downloads | BO.10 | Built |
| BO.12 | #214 | Domains, overview, Explore with search, Browse, Glossary | BO.8, BO.9 | Built |
| BO.13 | #215 | Data Agent reads concepts; "no data yet" | BO.6 | Built |
| BO.14 | #216 | Read-only MCP tools for concepts | BO.4 | Built |
| BO.15 | #217 | Phone layouts, real screenshots, scale measurement, documentation | BO.9 to BO.12 | Built |
| BO.18 | #235 | A fast full projection refresh at 3,000 concepts (added during the build) | BO.6 | Built |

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
