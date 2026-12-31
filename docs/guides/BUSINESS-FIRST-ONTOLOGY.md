# Business-first ontology: describe the business first, connect the data later

You can describe how your business works in Knecta before any data exists for it. People can explore it and ask about it from the first day. Knecta says what has no data yet, counts how often it was asked for, and helps you connect the data when it arrives.

[How Knecta fits together](HOW-KNECTA-FITS-TOGETHER.md) shows the whole path first.

This guide is for process owners who describe the business, business users who ask about it, and data stewards who connect the data. For developers: [the specification](../specs/BUSINESS-FIRST-ONTOLOGY.md) and [the API](../API.md).

The example is Supplier management at a company that buys goods and services. All screenshots show sample data.

| You are | Start here |
|---|---|
| A process owner | [Start from the business](#start-from-the-business), [Start with domains, or with a file](#start-with-domains-or-with-a-file) and [Describe a concept](#describe-a-concept) |
| A business user | [Explore the model](#explore-the-model) and [Ask a question](#ask-a-question) |
| A data steward | [See which data is needed](#see-which-data-is-needed) and [Connect the data](#connect-the-data) |

## Who can do what

| You have | You can |
|---|---|
| `ontologies:read` | Explore the model, read the Data gaps tab and the history |
| `data_agent:write` | Ask questions on the ontologies shared with you |
| `ontologies:write` | Create an ontology, add and edit domains and concepts, import a file, confirm matches, restore a version |
| `ontologies:write` and `semantic_models:read` | Also choose the semantic model |
| `system_settings:write` | Switch partial answers on or off |

The Contributor role has the first four. The Viewer role has the first two: it reads and asks, and changes no ontology.

## Start from the business

1. Open **Ontologies** and choose **New ontology**.
2. Choose **From the business**.
3. Give it a name and a short description, and choose **Create ontology**.

![The New ontology dialog with From the business selected](../ux/screenshots/web-ontology-new-business-desktop-dark.png)

The ontology is ready at once and marked **Business only**. It needs no connection and no semantic model. To answer with data you choose one later: the **Graph** tab shows the four steps to get there: **Describe the business**, **Choose a semantic model**, **Match each concept to a table** and **Ask about the numbers**. The done steps are ticked, and the button is on the first one that is not done.

![The steps from a business-only ontology to an answer with data](../ux/screenshots/web-ontology-business-only-desktop-dark.png)

## Start with domains, or with a file

A **domain** is an area of your business that groups concepts, such as Incidents, People or Training. You do not have to start there: choose what fits your team.

An empty ontology offers **New concept**, **Add domain** and **Start from Excel**.

![An empty ontology with New concept, Add domain and Start from Excel](../ux/screenshots/web-domains-empty-ontology-desktop-dark.png)

### Domains first

1. Choose **Add domain**.
2. Give a name (at most 60 characters) and, if you like, say what belongs there (at most 1,000 characters). Your team reads this when they choose a domain.
3. Choose **Add and add another** for the next one, or **Add domain** to finish.

![The Add domain dialog](../ux/screenshots/web-domains-add-desktop-dark.png)

A domain without concepts stays. It is drawn as a dashed bubble marked "No concepts yet". In the Domains view, **Edit domains** lets you add or change a description, and rename, merge or remove a domain. Removing a domain deletes no concept: its concepts become **Unassigned**.

![The Edit domains list](../ux/screenshots/web-domains-edit-desktop-dark.png)

### From a file

Use this when your team has written the model down in a workbook, or you have an ontology file.

1. Open **Ontologies**, choose **New ontology**, then **From a file**.
2. Choose **Excel workbook** or **YAML or JSON**. If you have no file yet, download the blank template or the starter file there, and replace its examples with yours.
3. Choose the file. The name is taken from the file name; change it if you like.
4. Choose **Create and check the file** (on a phone, **Create and check**).

![New ontology from a file, with a workbook chosen](../ux/screenshots/web-ontology-new-file-desktop-dark.png)

The ontology is created first, and the file is then checked. **Nothing from the file is saved until you confirm.** For a workbook, the preview lists what will be added, by domain. Choose **Import everything**.

![The preview of a workbook, by domain](../ux/screenshots/web-excel-ontology-first-import-desktop-dark.png)

For a YAML or JSON file, the same window opens and checks it: read the result and choose **Import everything**. It takes an Ossie 0.3 ontology file, such as the starter file.

| If | Then |
|---|---|
| You choose **Not now**, or close the preview | The ontology stays, empty. Import the file from its page later |
| A row or the file has a problem | It is named. Fix the file and choose it again |
| The workbook was not uploaded | The ontology exists. Choose **Upload again**: no second ontology is made |

The third choice, **Knecta package**, brings a whole ontology and its semantic model from another installation ([how](EXCEL-WORKBOOKS.md#move-an-ontology-elsewhere)).

See [Excel workbooks](EXCEL-WORKBOOKS.md) for how to fill in the sheets.

## Describe a concept

A concept is a thing your team talks about, such as Supplier or Contract. Choose **New concept**.

![The New concept form filled in for Supplier](../ux/screenshots/web-ontology-concept-form-desktop-dark.png)

| Field | What to write |
|---|---|
| **Name** | The word your team uses |
| **Domain** | The business area, for example Purchasing. The list shows each domain with its description and number of concepts; **New domain…** adds one |
| **What does it mean?** | One or two sentences. Say what does not count too: "A company still being evaluated is not a supplier yet" |
| **Also called** | Other words for it, separated by commas. The Data Agent understands them, and they help to find the right table later |
| **Attributes** | What you need to know about it, and the kind of value. Tick **Identifier** for what tells one from another, such as a supplier number |
| **Relationships** | A sentence: Supplier *holds* Contract. If the other concept does not exist yet, the form offers to create it |

You need no tables, SQL or YAML. Each save is one version in the history.

![The Domain field with descriptions and counts](../ux/screenshots/web-domains-list-desktop-dark.png)

**Tip:** start with the five to ten concepts people ask about most. You can add the rest at any time.

## Explore the model

Open the **Graph** tab. A dashed card with "No data yet" is described, and has no data behind it. Open a concept to read its meaning, attributes and relationships.

![The graph of a business model without data](../ux/screenshots/web-ontology-business-only-graph-desktop-dark.png)

What works without data: the graph, the glossary, search by meaning, the history, and questions about what things mean. What needs data (the Mapping and Physical views, verified queries, the Doctor) says "Starts when data is connected".

## Ask a question

Ask as in any other chat, in your own language.

- **About meaning** ("What is a supplier?"): you get the definition from your model.
- **About data** ("Which suppliers have a contract that ends in the next 90 days?"): the answer names each item that has no data yet. No query runs, and nothing is guessed.

![An answer that lists the items with no data](../ux/screenshots/web-agent-missing-data-desktop-dark.png)

Each missing item is added to the data gaps, so your question helps to decide which data comes next.

## See which data is needed

The **Data gaps** tab lists every concept, attribute and relationship without data. The ones most asked for come first.

![The Data gaps tab before data is connected](../ux/screenshots/web-ontology-data-gaps-desktop-dark.png)

- Choose the period, domain, kind and order, and download the list as Excel or CSV.
- The page shows counts only. It never shows who asked or the text of a question. With few users, a count of "1 person" may still let a colleague guess.
- An item leaves the list on its own when it gets data. Nobody closes it by hand.
- Renaming a concept or attribute starts its count again.

If the counts are missing, the page says why. For example, an administrator may have switched off the recording of question usage.

## Connect the data

You need a semantic model that describes the data ([how to review one](SEMANTIC-MODEL-REVIEW.md)). Choose **Connect data** on the ontology page or on the Data gaps tab, or **Choose a semantic model** in the steps on the Graph tab.

### 1. Choose the semantic model

![The Choose a semantic model dialog](../ux/screenshots/web-ontology-connect-data-desktop-dark.png)

> **This choice is for good.** A connected semantic model cannot be changed or disconnected later, and it cannot be deleted while the ontology exists.

The dialog lists the ready semantic models with their tables and connections. If your last imported file named a semantic model, the one with that name is marked **Named in your file**. The match is by name only, so check that it is the model you mean. Use **Open** to look at the chosen one first, or **Create a semantic model** when none has your data (needs the right to create one). Then choose **Use** followed by the model's name. Knecta builds the graph in the background. Your concepts, definitions and relationships stay as they are. If the build fails, nothing is lost and you can retry.

### 2. Check and confirm each concept

![The Connect concepts to data screen for Supplier](../ux/screenshots/web-ontology-connect-concepts-desktop-dark.png)

For each concept, Knecta suggests a table and fields, and says why. **Change table** (or **Choose a table**) opens **Which table holds …?**: the suggested tables first, then every table of the semantic model, by connection, with a search and a preview of a table's fields.

![Choosing the table that holds a concept](../ux/screenshots/web-ontology-connect-choose-table-desktop-dark.png)

| Label | What to do |
|---|---|
| **Strong match** | Several signs agree. Read it, then confirm |
| **Check this one** | It may be right, but another field or table fits too, or a sign is missing. Ask someone who knows the data |
| **No match** | Nothing fits. Leave it as no data yet, or choose a field yourself |

Suggestions compare names, other names, descriptions, kinds of value and keys. They do not read your data. **A wrong match gives wrong answers that look right**, so confirm only what you know.

A relationship can be connected only when the semantic model has a join for it.

**When no table fits**, the concept asks what you want to do:

- **Choose a table**, if you know where this is kept.
- **Open semantic model**, if the table is not there. The semantic model page says which concept you need the table for. Add it, choose **Go back to …**, then choose **Rebuild ontology** on this screen. Your choices are kept. If you may not edit the semantic model, the screen tells you to ask a person who can.
- **Nothing**, if there is no data for it yet.

![The three choices for a concept that no table looks like](../ux/screenshots/web-ontology-connect-no-table-desktop-dark.png)

### 3. Connect

Choose **Connect**, for example **Connect 3 concepts**. Nothing is written before this button, and only the concepts you confirmed are connected, all together. What you left out stays as a data gap:

- **A whole concept:** come back for it with **Connect data**.
- **An attribute or a relationship of a concept you connected:** that concept does not come back to this screen. Open it in the graph on a computer, and add the field or the join in its **Data** tab with **Edit mapping**. This is also the way for a relationship that said "Joined only when Contract is confirmed too".

![The graph after connecting, with solid and dashed concepts](../ux/screenshots/web-ontology-connected-graph-desktop-dark.png)

A solid card has data: **Mapped**, or **Partly mapped** when some of its attributes have none.

## Ask again

The same question now gets an answer from the data, with its query. The items you connected have left the Data gaps tab.

![The Data gaps tab after connecting](../ux/screenshots/web-ontology-connected-gaps-desktop-dark.png)

### When one detail still has no data

A question can need one detail that has no data, such as the risk level of a supplier. An administrator decides what happens in **Administration > Agent configuration**, under **Attributes without data**:

| Choice | What happens |
|---|---|
| **Off** | Answers do not change, and nothing is recorded |
| **Record only** (default) | Answers do not change. Knecta records the missing attribute in the data gaps |
| **Answer the rest (not measured)** | The agent answers the rest and says first what it left out. It still refuses when the main thing you ask for has no data |

![An answer that says first what it leaves out](../ux/screenshots/web-agent-partial-answer-desktop-dark.png)

> **Partial answers are off by default, and their effect on accuracy has not been measured.** If you switch them on, read the first sentence of an answer with care: "This list is not filtered by risk level" means that the list has suppliers of every risk level.

Switching back works from the next answer.

## See who did what

The **History** tab shows every step: the concepts people added and changed, the semantic model that was connected and the matches that were confirmed, each with the person and the time.

![The history of the journey](../ux/screenshots/web-ontology-connected-history-desktop-dark.png)

Open a version to see each element before and after. You can restore a concept; the restore is a new version, and nothing is erased. A restore never connects or disconnects a semantic model. See [Change history](CHANGE-HISTORY.md).

## On a phone

Every step works on a phone. When you connect data, you see the list of concepts first and then one concept per screen.

<img src="../ux/screenshots/web-ontology-business-only-phone-dark.png" alt="The concepts on a phone" width="240"> <img src="../ux/screenshots/web-agent-missing-data-phone-dark.png" alt="A question without data on a phone" width="240"> <img src="../ux/screenshots/web-ontology-connect-concepts-phone-dark.png" alt="The concepts to connect on a phone" width="240">

<img src="../ux/screenshots/web-ontology-new-file-phone-dark.png" alt="New ontology from a file on a phone" width="240"> <img src="../ux/screenshots/web-domains-list-phone-dark.png" alt="The Domain field on a phone" width="240">

## Moving it elsewhere

**Export**, **Complete package** makes one file with the ontology, its data links and its semantic model, to set up the same ontology in another installation. It holds no data. See [how to bring files out and back in safely](HOW-KNECTA-FITS-TOGETHER.md#files-out-and-back-in-safely).

## Limits to know

- An ontology has at most one semantic model, chosen once.
- If you connected the wrong one: export the business model, create a new ontology and import it. Chats and counts do not move with it.
- The form has no rules, hierarchy or relationships between more than two concepts. It says when a concept has them, keeps them, and links to the YAML tab.
- Attributes are counted from the first answers after the upgrade. Older answers can add missing concepts only.
- Data gaps cannot be assigned or commented on.
