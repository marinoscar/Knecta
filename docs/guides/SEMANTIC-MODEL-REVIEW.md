# Review a semantic model: synonyms, descriptions and context

This guide is for the person who reviews a semantic model. It covers seven things: AI suggestions for one table or field, synonyms for many fields at once, the model's generation context, where an element comes from, relationships between connections, models over several connections (tables, schema changes and importing), and **Accept all**.

To add or edit a table, relationship or metric yourself, see [Add and edit a semantic model by hand](SEMANTIC-MODEL-AUTHORING.md).

The technical detail is in [docs/specs/SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md) and [docs/API.md](../API.md). The design mocks are in [docs/ux/mocks/semantic-model-suggestions/](../ux/mocks/semantic-model-suggestions/README.md).

## Before you start

- You need `semantic_models:write` to use **Suggest**, to save, and to accept. Without it you can still read the model and its context.
- Suggestions call the language model, so they use tokens.
- Open a model and go to the **Tables** tab.

## Suggest synonyms or a description

The Data Agent finds a field by its name, description and synonyms. **Suggest** helps you write the last two.

- **For a field:** open the field. **Suggest** is next to **Description** and next to **Synonyms**.
- **For a table:** press **Edit** on the table. **Suggest** is next to **Description** and **Synonyms** in that dialog.

On a phone the suggestions open as a sheet from the bottom.

<img src="../ux/screenshots/web-semantic-model-suggest-synonyms-desktop-dark.png" alt="Field panel with suggested synonyms, each with a Grounded or Creative tag, a reason and a tick box, and one disabled because another field uses it" width="100%">

### Grounded or Creative

| Choice | What you get |
|---|---|
| **Grounded** (the default) | Suggestions that the name, comments, profile, stored sample values or context support. |
| **Creative** | The grounded ones, plus business words people may use. The data does not show these, so check them. |

Each suggestion has a **Grounded** or **Creative** tag and a reason. **Again** asks once more.

### Synonyms

- Tick the ones you want, then press **Add selected**.
- A crossed-out synonym is already used by another table or field, as its name, label or synonym. The line under it says **Used by** and names it. You cannot tick it.
- A synonym that is already in the form says **Already in the form**.

### Descriptions

You get up to three options. Choose one, change the text if you like, then press **Use this description**.

<img src="../ux/screenshots/web-semantic-model-suggest-description-desktop-dark.png" alt="Field panel with three suggested descriptions to choose from and edit" width="100%">

### Nothing is saved until you press Save

A suggestion only fills the form. Press **Save** (or **Save and accept** on a field) to keep it.

- A saved element is marked **edited**. A later regeneration keeps your text and offers its own version as a proposal that you can compare.
- **Save** does not change the review status. An element that needs review still needs review.

## Synonyms for many fields

When some fields have no synonyms, the **Tables** tab shows a banner: **N fields in M tables have no synonyms**. The **X** hides it for this visit.

<img src="../ux/screenshots/web-semantic-model-synonyms-banner-desktop-dark.png" alt="Tables tab with a banner counting the fields that have no synonyms and a Suggest synonyms button" width="100%">

Press **Suggest synonyms**. Knecta asks for every field with no synonym, at most 200 at a time. The work runs on the server and shows its steps. You can close the window: the banner on the **Tables** tab says when suggestions wait for your review. They are kept for 24 hours. **Stop** ends the work.

<img src="../ux/screenshots/web-semantic-model-bulk-synonyms-desktop-dark.png" alt="Dialog listing fields by table with suggested synonyms as tick boxes, a Grounded or Creative switch and a Save button" width="100%">

- Grounded suggestions start ticked. Creative ones start unticked.
- Use **All** and **None** on a row, **Select all** and **Select none**, or the **Table** filter.
- **Used by** marks a synonym that is taken. You cannot tick it.
- **Not covered** lists the fields that got no answer, with the reason.
- Press **Save N synonyms** to write them in one step.

The saved synonyms are added to each field. The fields are marked edited, so a regeneration keeps them. Their review status does not change. Nothing is written before you press Save.

You can ask for bulk suggestions 5 times a minute.

## Generation context

The generation context is text about your business that the AI reads when it works on this model: what the data is, who uses it, what words mean, how columns are named, what to ignore.

The AI steps of generation runs, regeneration runs, suggestions and drafts read it: all of it when it is small. **It is never sent to the Data Agent.** Synonyms and descriptions that you save are part of the model, and the Data Agent does use those.

### Write it when you create the model

The first step of the new model wizard is **Name**, the second **Context**. The wizard is saved as a draft, which is deleted 7 days after its last change.

Give the model a name that no other model has. Capital letters and spaces at the start or end do not make a name different. If the name is taken, the wizard says so and you choose another one. A short description is optional.

Then, in **Context**, write the **Generation context** (optional; **Skip for now**) or add files. Knecta saves it as the model's context.

<img src="../ux/screenshots/web-semantic-model-wizard-context-desktop-dark.png" alt="The Context step with the context editor, the added files and the size of the context" width="100%">

### Write, add files and check the size

The editor is the same in the wizard and in the **Context** dialog.

- **Write** is for typing plain text or Markdown. **Preview** shows it formatted.
- **Insert outline** adds four headings to fill in: Business, How the connections relate, Rules and Ignore.
- **Add files** (or dropping them on **Your files**) adds one or several files. On a saved model: PDF up to 50 MB, and Markdown, text, CSV, YAML, JSON or SQL up to 20 MB. Knecta reads the text in the background and does not keep the file. Each row shows its pages or words and whether it was **Read**, **Read in part** or **Cannot be read**, with the reason (a scanned PDF holds no text); **Save** waits until every file is read, and can be done without the ones that cannot be. For a change used for one request only, only Markdown, text, CSV, YAML and JSON are read, in your browser. Word and Excel files are not accepted.

There is no length limit. Below the editor, Knecta shows about how large the context is, how much of what the AI model can read at once it takes, and what each step will read:

- **A small context:** every step reads all of it.
- **A large one:** each step reads your notes, the parts that name no table and the parts about its own tables. A part is never cut in the middle. The run report lists what a step could not read.

What you type are instructions about your business. Your files are read as reference material, and an instruction inside a file is ignored.

Your notes and the parts that name no table go to every step. If they are too large for one call, a red message gives the numbers and AI runs and suggestions are refused: shorten your text, move text about single tables into a file, or remove a file.

For some models Knecta does not know the limit. It then says so and blocks nothing.

### Read and edit it

The model's **Overview** starts with the **Context** card: your notes, your files, and who edited them last. Press **Edit context**. With no context yet, press **Add context** or **Add files**. You can also press **Context** in the model header.

<img src="../ux/screenshots/web-semantic-model-context-desktop-dark.png" alt="Generation context dialog showing the saved text, who saved and edited it, and a character count" width="100%">

The dialog shows the text, who saved it, who last edited it and when. **Edit** lets you change it (the card opens the editor at once). If someone else changed the model in the meantime, press **Reload** and try again.

### After you change it

When you press **Save**, Knecta first says what your change affects: which tables and metrics. Nothing is saved yet. A changed note, or text that names no table, affects the whole model. Then choose:

| Choice | What happens |
|---|---|
| **Update only what it affects** (recommended) | The context is saved and only those tables are generated again |
| **Save only** | The context is saved. Nothing is rebuilt now; the next run uses it |
| **Rebuild the whole model** | The context is saved and every table, relationship and metric is generated again |

What you accepted or edited is kept. Where Knecta now proposes something else, the card says how many items have a new version: compare each and keep the one you want. An update uses AI tokens, and needs the permission to generate semantic models.

If the page says **The context is saved, but the update did not start**, press **Start the update**. The message is gone after you reload the page; you can then use **Regenerate**.

A file counts as replaced only when the new one has the same name. **History** shows the change to the context and the update as two versions.

**Edit** shows the files of the context as files, so you can add and remove them. **Save** keeps the text and the files.

### Change it for one request only

The suggestion panel, the bulk dialog and the **Regenerate** dialog each have their own **Context** button. After **Edit**, choose:

| Choice | What happens |
|---|---|
| **Use for this request only** | This request reads your text. The model's saved context does not change. |
| **Save as the model's context** | Your text replaces the saved context for everyone. It is recorded as edited by you. |

With **Use for this request only**, added files are read as part of one text. In the **Regenerate** dialog, **Save as the model's context** is not offered when the context has files or several parts; change it with the **Context** button of the model instead.

An empty text with no files means no context for that request. A copper dot on the button shows that you changed the context. **Reset to the saved context** brings the saved text back into the editor.

<img src="../ux/screenshots/web-semantic-model-context-edit-desktop-dark.png" alt="Context dialog in edit mode with the choice between using the text for this request only and saving it as the model's context" width="100%">

### Regenerate

The **Regenerate** dialog names the context the run will read, for example who saved or edited the model's context, or **Your context for this request**. If you choose to save it, it is saved when the run starts. **Instructions for this run** are separate and are used once. The run works on the server: you can press **Hide** and follow it from the model's page.

<img src="../ux/screenshots/web-semantic-model-regenerate-context-desktop-dark.png" alt="Regenerate dialog with a line naming the context the run reads and a Context button" width="100%">

While a regeneration runs, the model's page shows the step and the percentage, with **See progress**.

<img src="../ux/screenshots/web-semantic-model-regeneration-status-desktop-dark.png" alt="Semantic model page with the status of a running regeneration: percentage, bar, current step and See progress" width="100%">

## Where an element comes from

Open a table, a field, a relationship or a metric. **Where this comes from** lists what was behind it when the model was generated:

| Line | What it means |
|---|---|
| Your notes, or a document with its pages | The AI was given this part of the context, and it names the table or column. It does not prove the AI followed it |
| A view, a SQL file or past queries | SQL that people wrote uses the column, join or formula this way |
| Declared in the database | A comment or a key of the database |
| The data itself | Knecta read sample rows, or proved the column unique |

Select a line with a page or passage to read the text. A line can say that the note or document is no longer in the context.

Nothing is shown when nothing is known, for example for an element you added yourself. The lines are removed when you add an element again, when an import sends it back to review, or when you apply a regenerated version. They are never part of the exported model.

A relationship shown as **Seen in existing SQL** was suggested because a view or a SQL file joins those columns. It was still checked against the data, like any other. Read its proof before you accept it.

## Relationships between connections

A model can use tables from more than one connection, for example customers from your sales system and invoices from your accounting system. No database holds both, so nothing says how they are linked. Knecta looks for keys that may be the same, then compares a sample of their values. It stores counts, never the values. Building and asking questions of such a model is covered in [semantic models across several connections](SEMANTIC-MODELS-ACROSS-CONNECTIONS.md).

In the **Relationships** tab, such a relationship can end up like this:

- **Proven:** the values match well enough. You still decide whether to accept it.
- **Not proven:** Knecta could not tell. This does not mean the link is wrong. It is in the model and waits for your review.
- **Failed:** the values do not match. It is left out of the model.

<img src="../ux/screenshots/web-semantic-model-relationships-across-desktop-dark.png" alt="Relationships tab filtered to links across connections, with the sampled-key proof of one open" width="100%">

The most common reason for **Not proven** is numbering. If both systems number their records 1, 2, 3 and so on, customer 57 in one "matches" record 57 in the other, even when they have nothing to do with each other. The same column name in both is not enough. Only you can say whether they are the same key.

### Help Knecta

Write it in the [generation context](#generation-context), in plain words, and name the tables or columns on both sides.

- Same key: "The column client_code in invoices is the same as customer_number in customers."
- Not the same key: "The id in tickets and the id in orders are unrelated."

Then press **Regenerate** for those tables. **Run the proof again** does not read the context, so on its own it gives the same answer.

A regeneration keeps what you already accepted or edited, and what you rejected stays rejected. If you already know a **Not proven** relationship is right, you can simply accept it.

Some values look different in the two systems, such as `00042` and `42`. Knecta does not remove leading zeros to make them match. Make the values the same in one of the sources, then regenerate.

## Models over several connections

On the **Tables** tab, each table shows the connection it is on, in the list and on its card. **Not known** means Knecta cannot tell which of the model's connections it is.

<img src="../ux/screenshots/web-semantic-model-dataset-connection-desktop-dark.png" alt="Tables tab of a model over two connections, with the connection under each table name and on the table card" width="100%">

When you retry a failed table or add a new one, Knecta names the connection with the table and reads it there.

### Schema changes

**Schema changes** shows one group for each connection. Read the message at the top of each group:

- **No changes found** means all of that connection was read.
- **Only part of this connection was checked** means there may be more changes.
- **This connection could not be checked** means nothing is known about it. It does not mean nothing changed. Check the connection and try again.

Tables whose connection Knecta cannot tell are listed under **Connection not known**.

<img src="../ux/screenshots/web-semantic-model-drift-connections-desktop-dark.png" alt="Schema changes dialog with one group for each connection, each with its own result" width="100%">

A link from the Ontology Doctor that adds new tables says which connection they are on. If Knecta cannot tell the connection or the database, it opens **Schema changes** on the model page. Choose the tables there.

### Import a file

See [how the files fit](HOW-KNECTA-FITS-TOGETHER.md#files-out-and-back-in-safely) for what each one holds.

Choose **Import**, then **YAML or JSON**, pick the file (at most 10 MB), choose **Merge** or **Replace** and press **Check the file**. Nothing is saved until you confirm the changes. You can close the window: the check or the import goes on, and the model page and the list of your work in the header take you back to it.

Knecta matches each table of the file to one of the model's connections, mostly by its database name. When the file names a database the model does not have, the check asks **Which connection is each source?** Choose a connection for each and press **Check again**. The names in the file stay as they are.

<img src="../ux/screenshots/web-semantic-model-import-connections-desktop-dark.png" alt="Import window asking which connection of the model each source of the file is" width="100%">

When the import takes data from an ontology built on this model, the check says which concepts lose their data, which verified queries use a changed element and which ontologies to rebuild, and the button reads **Import and affect N concepts**. No ontology is changed by the import: you rebuild it, then connect the concepts again where needed. Concepts and ontologies you cannot see are only counted.

<img src="../ux/screenshots/web-semantic-model-import-impact-desktop-dark.png" alt="Result of a check saying that two concepts lose their data" width="100%">

A table whose source names no database cannot be placed in the dialog. Write its source as `database.schema.table` in the file and check it again.

The result then shows how many tables go to each connection, and which tables were not found, by connection.

<img src="../ux/screenshots/web-semantic-model-import-connections-checked-desktop-dark.png" alt="Result of the check with the tables per connection and the source check grouped by connection" width="100%">

## Accept all

**Accept all** accepts the tables and fields that are still waiting for review.

- **All tables:** **Accept all (N)** above the table list.
- **One table:** **Accept all in this table (N)** on the table.

<img src="../ux/screenshots/web-semantic-model-accept-all-desktop-dark.png" alt="Accept all dialog with counts of tables and fields, the fields left out because a check failed, and an unticked box to include them" width="100%">

Before anything changes, the dialog shows the counts.

- Elements whose checks failed, or could not run, are **left out**. Tick **Include elements whose checks failed** to take them too.
- Rejected elements stay rejected.
- Relationships and metrics are not touched. Review them in their own tabs.

<img src="../ux/screenshots/web-semantic-model-accept-all-dataset-desktop-dark.png" alt="Accept all dialog for one table and its fields" width="100%">

### Undo

To undo, reopen an element, which puts it back to **Needs review**.

Every accepted or rejected table, field, relationship and metric has a **Reopen** button, next to its status: on the table card, in the field panel, and in the relationship and metric panels. Reopening a rejected element puts it back into the model. The counts and lists update at once. Reopen needs `semantic_models:write`; without it the button is not shown. If someone changed the model since you opened it, you are asked to reload and try again.

<img src="../ux/screenshots/web-semantic-model-reopen-desktop-dark.png" alt="Field panel of an accepted field with its Accepted status and a Reopen button next to Save and accept, Save and Reject" width="100%">
