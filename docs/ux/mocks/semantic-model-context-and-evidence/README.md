# Semantic models: context, query history and table selection at scale

Design mocks (dark theme) for the New semantic model wizard and the model page. The owner approved and froze the design on 2026-12-29. The implementation is epic [#1334](https://github.com/marinoscar/knecta/issues/1334), spec [`docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md`](../../../specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md); issue #1331 added these mocks.

One source file, `source/wizard.html`, holds every screen: open it in a browser, choose a screen in the "Screen" list at the top, and click through. `?screen=<id>` opens one screen (the id is the image name without `.png`), `?bare` hides the top bar. Regenerate the images with `xvfb-run -a node source/capture.mjs` (headful Chromium, never headless; pass screen ids to render only those). With Playwright installed globally, set `NODE_PATH=$(npm root -g)`.

Every connection, database, schema, table, file and person name in the mocks is sample data. The numbers are examples and do not add up between screens.

Build the flow, layout and content the mocks show; the kit (`apps/web/src/ui`) and the theme decide the components. Wording is an example.

## What changes

**The wizard**

- The New semantic model wizard keeps its layout: title, stepper, main column, side cards, Back and Next.
- It grows from three steps to five, in a new order: **Name**, **Context**, **Connections**, **Tables**, **Generate**. Context comes before tables.

**Context**

- Context is optional ("Skip for now").
- It is notes plus files. PDF files are accepted.
- Knecta uses everything a person adds and asks them to organise nothing. It reports only a file it cannot read, for example a scanned PDF with no text.

**Query history**

- It is switched on per connection, in the Connections step, because the engine keeps it for the whole connection.
- Knecta keeps only the queries that touch the tables picked.
- A connection type without query history offers SQL files instead. Files in S3 have none.
- A missing permission is explained and never blocks the run.

**Table selection**

- It is built for a warehouse with hundreds of databases and many thousands of tables.
- Search first, by table, schema or database name, with scope controls: connection, database, schema, type, "queried in 90 days" and "in your documents".
- Select in bulk: "Select all N" of a search, or "Add the whole schema".
- Browse one level at a time, with a filter per level.
- A selection tray shows how the selection was built, against the limit of 2,000 tables per model.
- The warehouse runs the search on its own catalog. Knecta stores no copy of the catalog (owner decision).

**The run**

- It is one background run. "Read your context" and "Learn from how the data is used" are steps of it.

**The model page**

- It keeps everything it has today: the actions (Validate against Ossie, Import, Schema changes, Export, Delete), the status chips and Context button, the sources line, review progress, and every tab (Overview, Datasets, Domains, Relationships, Metrics, History, Run report, YAML).
- New: the Overview starts with a Context card ("Edit context").
- Without context the card is quiet. It says "No context yet" and offers "Add context" and "Add files".
- With context, "Review first" says where an item came from: query history, a page of a file, a note, and whether it was checked on the data.

**Editing context after the first run**

- It is the same editor.
- Before anything is rebuilt, Knecta says what the change affects and offers "Update only what it affects" (recommended), "Save only" and "Rebuild the whole model".
- Accepted work is kept.

**Tabs**

- **History:** a context change is a version.
- **Run report:** adds "What the agent read" and "What it could not use".
- **YAML:** unchanged. Context and query history are not written into it.

## Sizes

Desktop, 1280 wide, captured at 2x. Phone and tablet are not drawn.

## Known simplifications

- Only the relationship-style provenance lines on the Overview are drawn, not the Datasets, Relationships and Metrics tabs.
- The settings for the new switches and limits are not drawn.
- The dropdowns and filters in step 4 are static.
- Screens 07 and 08 are the same moment, with and without context. In the source, "Skip for now" leads to 08.

## Decided after the freeze (2026-12-29)

- "Add the whole schema" is a snapshot, not a standing rule. Its tables are resolved when the schema is added and stored as a list, so a person reviews what they chose and the 2,000-table limit stays predictable. New tables of the schema appear later under "Schema changes" on the model page.
- The "Where context would help most" questions are not part of epic #1334. The empty Context card ships plain ("No context yet", "Add context", "Add files"). Mock 08 still shows example questions; they are not built in the epic. They are follow-up issue [#1354](https://github.com/marinoscar/knecta/issues/1354), built after SCE.16 (#1350) from stored provenance and review rank, in code with no model call.

## Built differently from the mocks

The mocks show the flow and the content. The screens of epic #1334 differ as follows. What the screens look like is in `docs/ux/screenshots/`.

| Mock | As built | Why |
|------|----------|-----|
| 01, all steps | A line under the buttons says the draft is saved and how long it is kept | Drafts are stored on the server |
| 02 | Notes have Write, Preview and Insert outline. Files show their size limits, Remove, and a meter of how much the model can read | The editor is the same everywhere a context is edited. The meter warns before a run fails |
| 03 | The query history line counts queries and people, not databases | A count of databases needs a second read of the history |
| 03 | A connection Knecta cannot list is shown and cannot be picked. There is a "New connection" button | Every connection is shown, with the reason |
| 04 | While "Queried in 90 days" is on, the Type control is hidden and databases are listed by name, not by use | The usage answer has no table type, and counts tables, not databases |
| 04 | A schema shows its table count; a database shows none | No reason is recorded |
| 04 | The chip of a search reads `Search "order" · 318`. It does not repeat "queried in 90 days" | The chip says how the tables were picked. The list it adds is a snapshot |
| 05 | No "Query history" row. There are two more rows: estimated tokens of the context and estimated time | The switch is visible on the Connections step. The estimates say what the run will cost |
| 06 | "Read your context" is the first step, before the tables are profiled. A run has up to nine step rows, not seven | The context decides what each call gets. Domains and, over several connections, cross-connection relationships are steps of their own |
| 07, 08 | The Overview keeps its statistics card. It has no row of count tiles. The order is Context, Instructions for AI, Review first, statistics | The page keeps everything it had |
| Review tabs (not drawn) | With the side panel open, the review tables leave out what the panel shows. Below 1200 px the panel is a drawer | A table and a panel do not fit side by side |
| 08 | No example questions | Follow-up issue [#1354](https://github.com/marinoscar/knecta/issues/1354) |
| 09 | The editor does not highlight an added line. The Context card marks new lines after a save, and an added file has the "New" chip | The notes are a plain text field |
| 10 | A change is named by its kind and, for a file, its name. A note has no title such as "New rule: active customer" | No model reads the text to name it |
| 12 | An update is two versions: the context change, then the run it started. The first version does not say what context it had | Each write of the model is one version |
| 13 | The report keeps its header, tiles, "Review these first", "Rejected by checks" and side cards, plus the three new blocks | The page keeps everything it had |
| 13 | Under query history, a line says who ran the queries and the period, unless the history was not read | A number of queries means little without the period |

## Screens

| Image | Shows |
|-------|-------|
| [01-name](01-name.png) | Step 1, name and description |
| [02-context](02-context.png) | Step 2, notes and files, with a file that cannot be read |
| [03-connections](03-connections.png) | Step 3, connections with the query history switch per connection |
| [04-tables](04-tables.png) | Step 4, search, scope, bulk selection, browse and the selection tray |
| [05-generate](05-generate.png) | Step 5, summary before the run |
| [06-run](06-run.png) | The background run with its seven steps |
| [07-model-with-context](07-model-with-context.png) | The finished model, Context card on the Overview |
| [08-model-without-context](08-model-without-context.png) | The same page when no context was given |
| [09-edit-context](09-edit-context.png) | Editing the context after the run |
| [10-what-the-change-affects](10-what-the-change-affects.png) | What the change affects and the three choices |
| [11-model-updated](11-model-updated.png) | The model after the update, version 2 |
| [12-history](12-history.png) | History tab, with the context change as a version |
| [13-run-report](13-run-report.png) | Run report tab, with what the agent read and could not use |
| [14-yaml](14-yaml.png) | YAML tab, unchanged |
