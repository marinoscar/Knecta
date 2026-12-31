# How Knecta fits together

Knecta takes a question in plain words and answers it from your data. Four parts make that happen. Each answers one question, and each is changed in one place.

| Part | Question it answers | What it holds |
|---|---|---|
| **Connection** | Where is the data? | The databases and file stores Knecta may read |
| **Semantic model** | What is in the data? | The tables, fields, joins and metrics Knecta can query |
| **Ontology** | What does the business mean? | The concepts people talk about, and the data that holds them |
| **Data Agent** | What is the answer? | Nothing of its own: it reads the three above, asks you in plain words and answers |

```mermaid
flowchart LR
    C["Connection<br>Where is the data?"] --> S["Semantic model<br>What is in the data?"]
    S --> O["Ontology<br>What does the business mean?"]
    O --> A["Data Agent<br>What is the answer?"]
    B["You describe the business<br>(no data yet)"] -.-> O
    A -.-> G["Data gaps<br>what people asked for and is missing"]
    G -.-> S
```

A **table** in this guide and on screen is a **dataset** in files, API routes and code. The two words mean the same thing: one table of a source, or a query over tables, as one entry of the semantic model.

The ontology page shows this flow with one of your own concepts, under **How it fits together**. You can hide it, and it stays hidden in your browser.

![The ontology page with "How it fits together": Order traced from the connection to the answer, and a list of what you want to change](../ux/screenshots/web-ontology-detail-flow-desktop-dark.png)

## One concept from the table to the answer

The example is sample data: the concept **Order** in an ontology about sales.

1. **Connection.** *Production warehouse* holds the table `orders`.
2. **Semantic model.** *Sales and customers* describes `orders`: its fields, its joins to other tables and the metrics computed from it.
3. **Ontology.** The concept **Order** means "a confirmed purchase of one or more products by a customer". It gets its data from `orders`, and it belongs to Territory.
4. **Data Agent.** You ask "Net revenue by region for a quarter". It finds Order, reads `orders` and the joins of the semantic model, writes SQL, checks it, runs it read-only and explains the result.

The Data tab of a concept shows the same path for that concept: the concept, its table and its connection, each a link.

![The Data tab of a concept: concept, table and connection, each a link](../ux/screenshots/web-ontology-concept-data-path-desktop-dark.png)

## Where do I change this?

| You want to change | Where |
|---|---|
| A definition, a new concept, or how two concepts relate | The ontology |
| A table, a field, a join or a metric that is missing or wrong | The semantic model |
| Which table holds a concept | The ontology, **Connect data**, then **Change table** |
| Where a table is, or who may read it | The connection |
| What the Data Agent answered, or how | Ask a question; rate the answer or ask for a review |

Data always reaches the ontology **through the semantic model**. A concept never points at a connection directly. So when a table is missing, you add it to the semantic model, rebuild the ontology and come back.

The semantic model page shows where its data goes: a strip with the ontologies that use it, and on each table **gives data to** the concepts, or **no concept uses it yet**.

![The semantic model page with the strip from connection to answer and the concepts each table gives data to](../ux/screenshots/web-semantic-model-flow-desktop-dark.png)

## Two ways in

### Start from the data

1. Add a [connection](../specs/DATABASE-CONNECTIONS.md).
2. Build a semantic model from it, or bring one as a file, and [review it](SEMANTIC-MODEL-REVIEW.md).
3. Create an ontology from the semantic model. Knecta drafts its concepts.
4. Ask.

### Start from the business

1. [Create an ontology from the business](BUSINESS-FIRST-ONTOLOGY.md) and describe concepts in your team's words.
2. Ask. The Data Agent explains the terms and says which data is missing; it runs no query for it.
3. Choose a semantic model with **Connect data**. You do this once for an ontology, and it cannot be changed later.
4. For each concept, choose the table that holds it, check the fields and joins, and confirm. Nothing is written before you connect the confirmed ones.

The ontology page shows these steps while no concept has data.

![The steps from a business-only ontology to an answer with data](../ux/screenshots/web-ontology-business-only-desktop-dark.png)

## Files: out and back in safely

Every import is checked first and shows each change before you confirm. Nothing is saved by choosing a file. You can leave the page while a file is checked or imported: the work goes on, you find it under **Work in progress** in the header, and Knecta keeps it for 24 hours.

| File | Holds | Does not hold | Safe to edit |
|---|---|---|---|
| **Excel workbook of a semantic model** ([guide](EXCEL-WORKBOOKS.md)) | Tables, fields, relationships, metrics and their texts, synonyms and notes | What has no column in it: it stays in Knecta | The white cells; new rows under a table. Not the Check column, Knecta ID, sheet names or headers |
| **Excel workbook of an ontology** ([guide](EXCEL-WORKBOOKS.md)) | Domains, concepts, attributes, relationships and their data links | Rules, calculated concepts and a few other things, listed on its **Start here** sheet; they stay in Knecta | As above. Change the data link of an existing concept in Knecta, not in the file |
| **YAML or JSON of a semantic model** | The model as an Apache Ossie document, **including the sample values of fields** | Review decisions, history, sharing | Yes, as an Ossie document. Elements you change need a review again. Do not share it as if it held no data |
| **YAML or JSON of an ontology** and its **data links** file | The concepts as an Ossie ontology, and which table and field each uses | Data values, history, sharing | Yes, as Ossie documents. Data links that do not fit the semantic model are left out and listed |
| **Complete package** (`.knecta.zip`) | The ontology, its data links and its semantic model, to set up the same ontology elsewhere | Data values, passwords and connection settings, verified questions, the notes and files behind the semantic model, review decisions, check-up results, chats, sharing, history | Not meant to be edited: each entry is checked against the manifest |
| **RDF** | The data graph as Turtle | | A read-only export: it cannot be imported |

To change an ontology that exists, use its workbook or its YAML or JSON import. A package never changes anything that exists: it always makes a **new** semantic model and a **new** ontology.

Two limits to know before you move files between installations:

- The semantic model a file of an ontology names is matched **by name only** (the **Named in your file** mark in Connect data). Check that it is the one you mean.
- A dataset built from a query is never rewritten. A package with such a dataset imports only where the database names match those the query uses.

## Read next

- [Business-first ontology](BUSINESS-FIRST-ONTOLOGY.md): describe, ask, connect.
- [Reviewing a semantic model](SEMANTIC-MODEL-REVIEW.md) and [adding to it by hand](SEMANTIC-MODEL-AUTHORING.md).
- [Semantic models across several connections](SEMANTIC-MODELS-ACROSS-CONNECTIONS.md).
- [Excel workbooks](EXCEL-WORKBOOKS.md).
- [Who can use what](ACCESS-CONTROL.md).
- [The Ontology Doctor](ONTOLOGY-DOCTOR.md): what broke when a source changed.
