# Add and edit a semantic model by hand

This guide is for the person who knows the data and wants to add to a semantic model, or correct it, without another generation run. To review what a run generated, see [Review a semantic model](SEMANTIC-MODEL-REVIEW.md). The technical detail is in [docs/specs/SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md#authoring-by-hand).

## Before you start

- You need `semantic_models:write`. Without it you can read, but no write button works or is shown.
- The AI buttons need a configured AI provider and use tokens. Without a provider they are hidden.
- Everything you add starts as **Needs review** and **Not checked**, like a generated element.

## Edit many things at once, in Excel

To change many descriptions, synonyms or metrics, export the model as an Excel workbook, edit it, and import it. The workbook itself is described in [docs/specs/EXCEL-WORKBOOKS.md](../specs/EXCEL-WORKBOOKS.md).

1. **Export**, then **Excel workbook** (the first choice). A card follows the work. The download starts when it is ready, if you stayed on the page; the file is kept for 24 hours.
2. Edit the white cells in Excel.
3. **Import**, keep **Excel workbook**, choose the file and **Merge** (adds and changes, removes nothing) or **Replace** (also removes what the file leaves out). Then **Check the file**. Nothing is saved yet.
4. Read what will change, or the list of rows to fix (fix them in Excel and choose the file again). If the model changed since the export, a warning says who changed it, and you tick the box before importing.
5. **Import n changes**. They are saved together, as one new version. When something is removed, Knecta asks first.

You can close the window or leave the page while a workbook is prepared or checked. The page, and the list of your work in the header, take you back to it. To start a new model from a workbook, use **From a file** on the Semantic models page.

## The editor

Tables, fields, relationships and metrics use the same kind of editor:

- **Form** and **YAML** are two views of the same draft. A change in one is in the other. YAML is one element in Apache Ossie 0.1.1.
- **Check** tests the draft and stores nothing.
- **Save** stores it. It stays **Needs review** (an element you edit keeps the review status it had).
- **Save and accept** stores and accepts it. It works only after a check that passed on what is on the screen.
- Any change clears the check result. Closing with unsaved changes asks first.

When a model uses several connections, **Check** looks in the connection the table comes from. A metric that uses data from two connections cannot be run, so it stays **Not checked**. You can still review and accept it.

A draft that breaks the Ossie schema or Knecta's rules cannot be saved: the problems are marked in the form and on the YAML lines. A draft whose check failed can be saved, not accepted.

## Add a table

If you came from a concept of an ontology (**Open semantic model** while [connecting data](BUSINESS-FIRST-ONTOLOGY.md#connect-the-data)), the page says which concept needs the table. After the save, **Go back to …** opens that concept again; rebuild the ontology there, then choose the table.

<img src="../ux/screenshots/web-semantic-model-add-for-concept-desktop-dark.png" alt="Add table dialog saying which concept the table is needed for" width="100%">

On the **Tables** tab press **Add table**, then choose:

- **From a query.** The result of one read-only query. See [Tables from a query](#tables-from-a-query).
- **From a table.** Pick a table that is not in the model yet. Fields, data types, keys, comments and declared foreign keys come from the database catalog. No AI call. You can also open **Schema changes** and press **Add without AI** on a new table.
- **By hand.** Start from an empty table. It needs a name, a source (`database.schema.table`) and at least one field.

<img src="../ux/screenshots/web-semantic-model-query-dataset-choice-desktop-dark.png" alt="Add table dialog with the choices From a table, From a query and By hand" width="100%">

<img src="../ux/screenshots/web-semantic-model-add-dataset-tables-desktop-dark.png" alt="Table picker with a schema list, a search box and the tables that are not in the model" width="100%">

**Which connection the table is on.** You are asked after that choice when the model uses several connections. For **From a table** and **From a query** you are also asked if you can view connections. Choose one the model already uses or, if you can view connections, **Another connection** and its database. A connection the model does not have yet must have passed its test. It joins the model when you save the table, not before.

If you write a table by hand on another connection, an AI draft made before the first save may not know which connection it is on. Read the draft and press **Check**.

<img src="../ux/screenshots/web-semantic-model-add-dataset-connection-desktop-dark.png" alt="Add table step asking which connection the table is on, with Another connection and its database chosen" width="100%">

In the editor you can change the texts and keys, add fields (**Add field**, **Add from columns**) and press **Draft descriptions with AI**.

### Relationships of the new table

The **Relationships** section has three sources: the foreign keys of the database (ticked), **Discover with AI** (not ticked) and **Add relationship**. The ticked ones are saved together with the table, all or nothing.

- **One save takes at most 20 relationships.** Untick some to save, and add the rest afterwards.
- **Check** checks the table and then each ticked relationship.

<img src="../ux/screenshots/web-semantic-model-add-dataset-relationships-desktop-dark.png" alt="Relationships section of a new table with three ticked rows, two whose check passed and one whose check failed" width="100%">

**Save and accept** accepts the new table, its fields and the ticked relationships. It works only when the check of the table and of every ticked relationship passed: untick the ones that failed, or save without accepting.

## Tables from a query

A table can be the result of one read-only query, such as a join of two tables. Knecta then treats the result as one table with its own fields, key, relationships and metrics. Nothing is created or copied in your database.

To add one, open the **Tables** tab, press **Add table** and choose **From a query**. The choice is hidden when an administrator turned query tables off.

It works on PostgreSQL, Snowflake, S3 and Azure Blob connections.

### When to use a query

| You want | Use |
|---|---|
| Two tables that are always read together, such as customers and their details | A query |
| Rows of several tables with the same columns, stacked into one list | A query |
| Tables that are related but are asked about on their own, such as orders and customers | One table for each, and a relationship |
| A shape that other tools also need, or that is large or slow to compute | A view in the database, added with **From a table** |

Prefer relationships. A relationship is checked on its own, and the Data Agent can see it. What happens inside a query is part of the table's definition and nothing checks those joins for you. A view is better when the database should own the logic.

### Write the query

The query step holds an editor. Write one `SELECT`, or `WITH` followed by a `SELECT`. Name every table with its schema, such as `public.customers`. **Insert a table** lists the tables and writes the name for you. **Format** tidies the text. Give every result column a name of its own, with `AS` where needed: each column becomes a field.

<img src="../ux/screenshots/web-semantic-model-query-dataset-empty-desktop-dark.png" alt="New table from a query with an empty editor, the connection, Insert a table, Format and Ask AI" width="100%">

### Choose the connection

Before the editor, Knecta asks **Which connection does the query read?** when the model uses several connections or when you can view connections. Choose a connection the model already uses, or **Another connection** and its database. You see **Another connection** only if you have permission to view connections. The connection must have passed its test. A connection whose every database the model already reads is not listed there: choose it among the model's own, and write the database in the query's table names. Without that permission, on a model with one connection, the editor opens at once.

- **A connection of the model.** You can add more connections of the model in the query step ([below](#read-several-connections-in-one-query)).
- **Another connection.** The query reads only that one. To join its data with data of the model in one query, first add it to the model (save one table from it).
- **Change your mind.** Press **Back** and choose again. With a different connection your SQL stays, but the test result and the AI conversation are cleared, so test the query again before you continue. Choosing the same connection again keeps everything.
- **Nothing joins the model yet.** Testing, asking AI and checking store nothing. The connection joins the model when you save the table. If you press **Cancel**, the model is unchanged.

Design pictures: [choosing the connection](../ux/mocks/semantic-model-query-connection/README.md).

### Ask AI

Press **Ask AI** and say what the table should hold, for example: customers with their details in one table. To change the query, say what to change.

<img src="../ux/screenshots/web-semantic-model-query-dataset-ask-ai-desktop-dark.png" alt="Ask AI panel next to the query editor with a drafted query" width="100%">

**What the AI sees:**

- what you typed, your earlier messages and the query in the editor
- the model's saved generation context
- the names from the database catalog: tables, columns, data types, keys and comments

**What it never sees:** rows, values, samples or your test results. Comments, the context and your request are sent as written, so do not type a real value or a secret into them.

The draft is checked in code: it must be read-only and name tables that exist. Column names are not checked until you test. The AI never runs the query and never saves anything. A large catalog is cut to fit, and the answer says so.

### Test query

Press **Test query**. Knecta checks the rules, checks that the tables exist, and runs the query read-only. You see the columns, the first rows (50 unless an administrator changed it) and the number of rows. **Continue to the table** works only after a test that passed on the text now in the editor.

For a table that is already in the model, **Test query** is also in the table editor. When the test ends, a line under the buttons says how it went (passed, failed, blocked, or could not be checked or run), and the page scrolls to the result. If you scroll back up, press **View results** to return to it.

<img src="../ux/screenshots/web-semantic-model-query-dataset-tested-desktop-dark.png" alt="Passed test with the tables read and the first rows, the email column hidden" width="100%">

**What happens to the rows:**

- They are shown to you only. Knecta does not store or log them, and the AI never sees them.
- Columns whose names look sensitive, such as `email` or `full_name`, show as **[hidden]**. A column that is computed or renamed from such a column is hidden too, so `email AS contact` stays hidden. When Knecta cannot prove where the columns come from, for example with a subquery or a union that names a sensitive column, the whole result is hidden.

<img src="../ux/screenshots/web-semantic-model-query-dataset-tested-phone-dark.png" alt="Passed test on a phone, with the first rows as cards" width="320">

A test that does not pass says why, with a line number when there is one.

<img src="../ux/screenshots/web-semantic-model-query-dataset-failed-desktop-dark.png" alt="Test that did not pass, with the problem listed" width="100%">

### Why a query is read-only

A query that is not read-only is refused. Three layers protect your data:

1. **Knecta reads the query first.** It must be one `SELECT`. Anything that changes data, locks rows, holds several statements or reads the database's system tables (such as `pg_catalog` or `information_schema`) is refused before a connection is opened. Knecta reads the list of tables twice, in two ways, and refuses the query when they disagree.
2. **A read-only session, where the database offers one.** PostgreSQL does. The database itself then refuses a write.
3. **The login's own rights.** Ask for a connection login that can only read. This is the only layer that stops every side effect.

**Snowflake and file connections have no read-only session.** There the first and third layers are your protection. The test result says so.

<img src="../ux/screenshots/web-semantic-model-query-dataset-blocked-desktop-dark.png" alt="A query that changes data, blocked before it reaches the database" width="100%">

Also know this: anyone who may edit semantic models can test a query, and sees any table that the connection's login can read in that database, not only the tables of the model. Administrators should read [Security](../SECURITY-ARCHITECTURE.md#datasets-from-a-query).

### The primary key

Press **Continue to the table**, name the table and choose its **primary key**: the fields that tell one row apart. A query has no key of its own, so this is required.

<img src="../ux/screenshots/web-semantic-model-query-dataset-dataset-desktop-dark.png" alt="New table filled from the query result, with the source, the primary key and one field per column" width="100%">

**Check** runs the query read-only, compares its columns with the fields, and proves that the key is unique and never empty. A table whose check failed can be saved, not accepted. When the key is not unique, choose more columns or change the query.

### Read several connections in one query

1. In the query step press **Connection** (the + button) and choose another connection of the model. A note says what changes.
2. Write DuckDB SQL. Start each table with its source, such as `shop_warehouse.public.orders`. **Insert a table** asks which connection and writes the name. If a connection has no fixed database, the name also holds the database; type it yourself when the model uses none of its databases yet.
3. Press **Test query**. You see how many rows were read on each connection and how long the join took.
4. Continue and save as above.

<img src="../ux/screenshots/web-semantic-model-query-dataset-connections-desktop-dark.png" alt="Query over two connections, with a chip for each connection and the note that the query runs in Knecta" width="100%">

Knecta reads each table on its own connection, read-only, then joins the rows itself in DuckDB. So:

- Each table has a row limit, 10,000 unless an administrator changed it. A table with more rows is not read, and the query does not run. This is **input too large**. Knecta never answers from part of a table. Filtering inside the query does not help, because the whole table is read; use a smaller table or a view.
- A column of a PostgreSQL table whose type or value cannot be carried exactly into the join refuses that table, by name. Leave the column out of the query, or create a view in that database that casts it.
- If a connection's login lost the right to read a table, the test says it could not be checked, not that the table is missing.
- It is slower than a query on one connection.
- It works only inside Knecta. The export keeps the query, but other tools cannot run it.

<img src="../ux/screenshots/web-semantic-model-query-dataset-connections-type-not-supported-desktop-dark.png" alt="Test refusing a table because a column type cannot be carried exactly into the join" width="100%">

<img src="../ux/screenshots/web-semantic-model-query-dataset-connections-too-large-desktop-dark.png" alt="Test stopped because one table has more rows than the limit" width="100%">

Design picture: [a query over two connections](../ux/mocks/semantic-model-query-datasets/05-two-connections.png). Rules: [Several connections](../specs/SEMANTIC-MODELS.md#several-connections-676).

### Change the query later

Open the table and press **Edit query**. Test the new text, press **Use this query**, then save.

<img src="../ux/screenshots/web-semantic-model-query-dataset-stored-desktop-dark.png" alt="Stored query table with its source, fields and relationships" width="100%">

| What changes in the result | What happens |
|---|---|
| A new column | A field is added to your draft |
| A column of a field is gone | The save is refused until the field is out of the table |
| Same columns | Fields keep their texts |

- To keep a field, keep its column name with `AS`.
- To drop a field, remove it with the trash button first. A field that a relationship or a metric uses cannot be removed until you change or reject that element.
- The table goes back to **Not checked**. Press **Check** again.
- Relationships and metrics keep their last check result even though the rows may differ now. Check them again.
- Rebuild the ontology, and check verified queries that use the table.
- You cannot change the connections of a stored table, with **Edit query** or otherwise. Add a new table.

**Schema changes** compares a query table with the columns its query returns, without reading a row. Because it runs the stored queries, each user can open it at most 20 times a minute.

<img src="../ux/screenshots/web-semantic-model-query-dataset-drift-desktop-dark.png" alt="Schema changes listing query tables that changed or could not be checked" width="100%">

### The Ontology Doctor

The [Ontology Doctor](ONTOLOGY-DOCTOR.md) checks every query table.

| Check-up | What it does with a query |
|---|---|
| Quick | Checks the read-only rules and that the tables exist, runs the query with zero rows and compares its columns with the fields |
| Full | Also reads up to 1,000 sample rows, proves the key, and tests relationships, metrics and verified queries through the query |

A failure that only rows cause, such as a division by zero, passes the quick check-up. The full examination finds it when the failing row is in the sample. Sample rows are never kept.

<img src="../ux/screenshots/web-ontology-doctor-query-datasets-desktop-dark.png" alt="Doctor findings for tables from a query" width="100%">

| Finding | What it means | What to do |
|---|---|---|
| The query reads a table that is gone | A table was dropped or renamed | **Edit query** |
| The query no longer runs, or fails when rows are read | The database refuses it | **Edit query** |
| The query is not read-only | It breaks the rules, or tried to write | **Edit query** so that it only reads |
| The query no longer returns a column | A field or the key uses a column that is gone | Remap the field, or edit the query |
| A query column changed its type | The result type differs from the stored one | Correct the field, or edit the query |
| The query returns a new column | No field uses it | Add a field if you want it |
| The key repeats or is empty (full only) | The key does not tell rows apart | Choose another key, or edit the query |
| Could not be checked | The connection, a permission, the time limit or the row limit stopped the check | Fix that, then run the check-up again |

"Could not be checked" never counts as healthy. The finding says what to do for its reason: for example give the login the right to read a table, narrow a table over the row limit with a view, or leave out or cast a column that cannot be carried into a join over several connections.

<img src="../ux/screenshots/web-ontology-doctor-query-dataset-input-type-desktop-dark.png" alt="Doctor finding for a column type that cannot be carried, with what to do" width="100%">

<img src="../ux/screenshots/web-ontology-doctor-query-dataset-table-removed-desktop-dark.png" alt="Finding for a query that reads a removed table, with what it affects and the treatment" width="100%">

### Ask the Data Agent about it

After you add or change the table, rebuild the ontology. The Data Agent then treats it as one table with its own name. It never sees the query or the tables behind it. Knecta puts the query in front of the agent's SQL itself, after checking it again. So the SQL shown under an answer does not run on your database on its own.

<img src="../ux/screenshots/web-agent-query-dataset-desktop-dark.png" alt="Answer that used a query table, with a note about it" width="100%">

The agent may say it cannot answer:

| What the answer says | Why | What to do |
|---|---|---|
| A query table cannot be read | The query is not read-only any more, fails, or its connection runs no table query | Open the table and fix the query |
| A result it needs was too large | A query over several connections reads a table over the row limit | Use smaller tables, or ask an administrator about the limit |
| A data element changed or no longer works | Only when an administrator turned this on: a check-up found the element broken | Fix it, then run a check-up |

A question that needs a metric over data of two connections is also refused.

<img src="../ux/screenshots/web-agent-query-dataset-refusal-desktop-dark.png" alt="The Data Agent says a query table cannot be read and offers to open it" width="100%">

### Not supported yet

- Generation does not create tables from a query, and proposes no relationship for one. Add it yourself.
- A metric cannot mix a table over several connections with a table of one connection.
- A verified query cannot read a table over several connections together with a database table.
- MySQL, SQL Server and Databricks connections.
- Snowflake, file connections and the quality of AI drafts have not been tried against the real services.

Known limits:

- The rule that values are carried exactly or refused applies to PostgreSQL tables. Other databases are read as before.
- On a PostgreSQL database with `SQL_ASCII` encoding, an error's line or column can be off after non-English characters.

## Edit a table or a field

Press **Edit** on a table. A field of a stored table opens in its own editor and is saved on its own. This is the only place to rename a stored field. **Add field** above the fields table adds one.

You cannot delete a stored field by saving the table. The trash button asks first and then **rejects** the field; you can restore it from the list. For a stored table, **Save and accept** accepts the table itself, not its fields.

## Add or edit a relationship

On the **Relationships** tab press **Add relationship**, or **Edit** on one. Choose the two tables, one or more column pairs and the cardinality.

**Check** joins the columns on the database, read-only, and shows counts only. Rows without a match are a warning on a passed check. A failed check can be saved but not accepted.

**Suggest with AI** proposes one relationship between two tables, or candidates that touch one. A candidate only fills the form.

<img src="../ux/screenshots/web-semantic-model-relationship-editor-failed-desktop-dark.png" alt="Relationship editor with a failed check and the Save and accept button off" width="100%">

## Add or edit a metric

On the **Metrics** tab press **Add metric**, or **Edit** on one. A metric needs a name and a formula. **Insert a field** writes `dataset.field` into the formula. A new metric belongs to the whole model.

A ratio returns nothing, not 0, for a group with no row in its numerator. If 0 is the right answer there, put `COALESCE` around the numerator, and `NULLIF` only on the denominator, so that a division by zero still gives no value: `COALESCE(SUM(orders.returned_amount), 0) / NULLIF(SUM(orders.total_amount), 0)`.

The [Ontology Doctor](ONTOLOGY-DOCTOR.md)'s full examination reports a metric with a conditional sum in its numerator, such as `SUM(CASE WHEN ... THEN ... END)`, when it finds a group that is empty this way. It tries only a few fields, so no finding does not prove that every group has a value.

**Check** runs ten checks, including a read-only dry run that never shows a value, a count of whether the joins repeat rows and a look-up of the values the formula filters on. A plain total of one column is a warning and still passes. If an administrator turned dry runs off, the check cannot pass, so save the metric and accept it from the list.

**Draft with AI** (new metrics): say in one sentence what the metric should measure. It asks before it replaces text you wrote.

<img src="../ux/screenshots/web-semantic-model-metric-editor-desktop-dark.png" alt="Metric editor with an AI draft and a passed check listing each check" width="100%">

## Draft with AI

| Where | Button | What it fills |
|---|---|---|
| Table | **Draft descriptions with AI** | Descriptions, display names, synonyms and instructions. Never the name, source, keys or fields |
| New table | **Discover with AI** | Candidate relationships, unticked |
| Relationship | **Suggest with AI** | One relationship or candidates |
| New metric | **Draft with AI** | Name, formula, description, question, synonyms |
| Stored table or metric (in its editor), stored field (in its panel on the **Tables** tab) | **Suggest** | Description or synonyms |

The AI only fills the form. Read it, **Check** it, then save it. Nothing is stored before you press Save.

## Rename

Change the name in the editor. Before saving a stored table or field, Knecta shows what depends on it, and you confirm.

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
| Relationships saved with one table | 20 |
| AI drafts | 20 a minute |
| Checks | 30 a minute |
| Suggestions | 30 a minute |
| Table list and table drafts | 60 a minute each |
| Query tests, shared with creating a table from a query | 20 a minute |
| Ask AI for a query | 20 a minute |
| Fields one table draft describes | 400 |

A check of a new table counts once for the table and once for each ticked relationship. A row whose check could not run is shown as **Could not be checked**.
