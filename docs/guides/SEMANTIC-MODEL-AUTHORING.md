# Add and edit a semantic model by hand

This guide is for the person who knows the data and wants to add to a semantic model, or correct it, without another generation run. To review what a run generated, see [Review a semantic model](SEMANTIC-MODEL-REVIEW.md). The technical detail is in [docs/specs/SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md#authoring-by-hand).

## Before you start

- You need `semantic_models:write`. Without it you can read, but no write button works or is shown.
- The AI buttons need a configured AI provider and use tokens. Without a provider they are hidden.
- Everything you add starts as **Needs review** and **Not checked**, like a generated element.

## The editor

Datasets, fields, relationships and metrics use the same kind of editor:

- **Form** and **YAML** are two views of the same draft. A change in one is in the other. YAML is one element in Apache Ossie 0.1.1.
- **Check** tests the draft and stores nothing.
- **Save** stores it. It stays **Needs review** (an element you edit keeps the review status it had).
- **Save and accept** stores and accepts it. It works only after a check that passed on what is on the screen.
- Any change clears the check result. Closing with unsaved changes asks first.

When a model uses several connections, **Check** looks in the connection the dataset comes from. A metric that uses data from two connections cannot be run, so it stays **Not checked**. You can still review and accept it.

A draft that breaks the Ossie schema or Knecta's rules cannot be saved: the problems are marked in the form and on the YAML lines. A draft whose check failed can be saved, not accepted.

## Add a dataset

On the **Datasets** tab press **Add dataset**, then choose:

- **From a table.** Pick a table that is not in the model yet. Fields, data types, keys, comments and declared foreign keys come from the database catalog. No AI call. You can also open **Schema changes** and press **Add without AI** on a new table.
- **By hand.** Start from an empty dataset. It needs a name, a source (`database.schema.table`) and at least one field.

<img src="../ux/screenshots/web-semantic-model-add-dataset-choice-desktop-dark.png" alt="Add dataset dialog with the choices From a table and By hand" width="100%">

<img src="../ux/screenshots/web-semantic-model-add-dataset-tables-desktop-dark.png" alt="Table picker with a schema list, a search box and the tables that are not in the model" width="100%">

**Which connection the table is on.** You are asked after that choice when the model uses several connections. For **From a table** you are also asked if you can view connections. Choose one the model already uses or, if you can view connections, **Another connection** and its database. A new connection must have passed its test. It joins the model when you save the dataset, not before.

If you write a dataset by hand on another connection, an AI draft made before the first save may not know which connection it is on. Read the draft and press **Check**.

<img src="../ux/screenshots/web-semantic-model-add-dataset-connection-desktop-dark.png" alt="Add dataset step asking which connection the table is on, with Another connection and its database chosen" width="100%">

In the editor you can change the texts and keys, add fields (**Add field**, **Add from columns**) and press **Draft descriptions with AI**.

### Relationships of the new dataset

The **Relationships** section has three sources: the foreign keys of the database (ticked), **Discover with AI** (not ticked) and **Add relationship**. The ticked ones are saved together with the dataset, all or nothing.

- **One save takes at most 20 relationships.** Untick some to save, and add the rest afterwards.
- **Check** checks the dataset and then each ticked relationship.

<img src="../ux/screenshots/web-semantic-model-add-dataset-relationships-desktop-dark.png" alt="Relationships section of a new dataset with three ticked rows, two whose check passed and one whose check failed" width="100%">

**Save and accept** accepts the new dataset, its fields and the ticked relationships. It works only when the check of the dataset and of every ticked relationship passed: untick the ones that failed, or save without accepting.

## Add a dataset from a query

A dataset can be the result of a read-only query. On the **Datasets** tab press **Add dataset**, then choose **From a query**. The choice is hidden when an administrator turned query datasets off.

1. Write the query, or press **Ask AI** and describe the dataset.
2. Press **Test query**. You see the columns, the first rows and the checks. Nothing is stored.
3. Press **Continue to the dataset**. Name it, choose the primary key and save.

### Read two connections in one query

1. In the query step press **Connection** (the + button) and choose the other connection. A note says what changes.
2. Write DuckDB SQL. Start each table with its source, such as `shop_warehouse.public.orders`. **Insert a table** asks which connection and writes the name for you. If a connection has no fixed database, the name also holds the database. Type it yourself when the model uses none of its databases yet.
3. Press **Test query**. You see how many rows were read on each connection and how long the join took.
4. Continue and save as above.

Keep in mind:

- Knecta reads each table on its own connection, read-only, and joins the rows itself. A table with more rows than the limit is not read, and the query does not run.
- It is slower than a query on one connection, and it works only inside Knecta. The export keeps the query, but other tools cannot run it.
- You cannot change the connections of a stored dataset. Add a new dataset instead.

Design picture: [a query over two connections](../ux/mocks/semantic-model-query-datasets/05-two-connections.png). Rules: [Several connections](../specs/SEMANTIC-MODELS.md#several-connections-676).

## Edit a dataset or a field

Press **Edit** on a dataset. A field of a stored dataset opens in its own editor and is saved on its own. This is the only place to rename a stored field. **Add field** above the fields table adds one.

You cannot delete a stored field by saving the dataset. The trash button asks first and then **rejects** the field; you can restore it from the list. For a stored dataset, **Save and accept** accepts the dataset itself, not its fields.

## Add or edit a relationship

On the **Relationships** tab press **Add relationship**, or **Edit** on one. Choose the two datasets, one or more column pairs and the cardinality.

**Check** joins the columns on the database, read-only, and shows counts only. Rows without a match are a warning on a passed check. A failed check can be saved but not accepted.

**Suggest with AI** proposes one relationship between two datasets, or candidates that touch one. A candidate only fills the form.

<img src="../ux/screenshots/web-semantic-model-relationship-editor-failed-desktop-dark.png" alt="Relationship editor with a failed check and the Save and accept button off" width="100%">

## Add or edit a metric

On the **Metrics** tab press **Add metric**, or **Edit** on one. A metric needs a name and a formula. **Insert a field** writes `dataset.field` into the formula. A new metric belongs to the whole model.

**Check** runs eight checks, including a read-only dry run that never shows a value. A plain total of one column is a warning and still passes. If an administrator turned dry runs off, the check cannot pass, so save the metric and accept it from the list.

**Draft with AI** (new metrics): say in one sentence what the metric should measure. It asks before it replaces text you wrote.

<img src="../ux/screenshots/web-semantic-model-metric-editor-desktop-dark.png" alt="Metric editor with an AI draft and a passed check listing each of the eight checks" width="100%">

## Draft with AI

| Where | Button | What it fills |
|---|---|---|
| Dataset | **Draft descriptions with AI** | Descriptions, display names, synonyms and instructions. Never the name, source, keys or fields |
| New dataset | **Discover with AI** | Candidate relationships, unticked |
| Relationship | **Suggest with AI** | One relationship or candidates |
| New metric | **Draft with AI** | Name, formula, description, question, synonyms |
| Stored dataset or metric (in its editor), stored field (in its panel on the **Datasets** tab) | **Suggest** | Description or synonyms |

The AI only fills the form. Read it, **Check** it, then save it. Nothing is stored before you press Save.

## Rename

Change the name in the editor. Before saving a stored dataset or field, Knecta shows what depends on it, and you confirm.

- Relationships and keys follow the new name.
- A metric formula is rewritten when the reference is certain, and then has to be checked again. Otherwise it is listed to **edit by hand**.
- Business concept mappings and verified queries of an ontology are **not** changed or listed. Check them yourself.
- A changed join or formula goes back to **Not checked**.

<img src="../ux/screenshots/web-semantic-model-edit-dataset-rename-desktop-dark.png" alt="Rename dialog listing the elements that depend on the old name" width="100%">

## When someone else changed the model

If the model changed since you opened the editor, saving or checking shows a warning.

| Button | What it does |
|---|---|
| **Reload** | For a stored element: replaces your draft with the stored version. For a new one: loads the latest model and keeps your draft |
| **Keep my draft** | Loads the latest model and keeps your draft, to be saved over the stored version |

A rename made by the other person is kept unless you had typed a name yourself; a notice says which. If the element was rejected or removed, you cannot save: copy what you need and close. A rejected element has to be reopened before it can be edited.

## On a phone

The editors open full screen. The main button is at the bottom, with **Check** and **Save** under it. The AI button is in the header and reads **AI**. In the metric editor, **See the checks** goes to the check results.

## Limits

| What | Limit |
|---|---|
| Relationships saved with one dataset | 20 |
| AI drafts | 20 a minute |
| Checks | 30 a minute |
| Suggestions | 30 a minute |
| Table list and table drafts | 60 a minute each |
| Fields one dataset draft describes | 400 |

A check of a new dataset counts once for the dataset and once for each ticked relationship. A row whose check could not run is shown as **Could not be checked**.
