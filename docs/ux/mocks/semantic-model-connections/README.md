# Semantic models across connections: choose tables, write the context, generate

Design mocks (dark theme) for epic #635, approved by the owner. Source HTML (one file per screen) and the capture script are in `source/`. Regenerate the images with `xvfb-run -a node source/capture.mjs` (headful Chromium).

For epic #890, mock 01 (Choose tables) is replaced by the mocks in [semantic-model-table-picker](../semantic-model-table-picker/README.md). Mocks 02 and 03 stay valid.

The design record is [semantic-models-across-connections.md](../../../research/semantic-models-across-connections.md). Where a mock and the record differ, the record wins. Build the layout and content the mocks show; the kit and the theme decide the components. Names, numbers and wording are examples.

The wizard has three steps: **Choose tables**, **Name and context**, **Generate**. No step chooses connections: the model's connections follow from the tables ticked.

One known difference: mock 01 shows a SQL Server connection ("Finanzas") as not opened yet, with a table count. SQL Server cannot list tables today, so it is shown greyed with the reason, like the Databricks connection below it.

## 01-choose-tables

Step 1. Left: every connection with a text filter, the chips All, Warehouses, Files and With selected, and the tree connection, database, schema. Middle: one search across connections, "Select all N matches", a paged table with source, type, rows and columns. Right: the selected tables, connections used, columns to profile, a time estimate, and a notice when tables come from two connections.

![01-choose-tables](01-choose-tables.png)

## 02-name-and-context

Step 2. The model name (required) and an optional short description, then the generation context: no length limit, Write and Preview, "Add text file", "Insert outline", the added files, and a size meter in tokens against the model's window. Side panels: the selection, what to write, where the context is used.

![02-name-and-context](02-name-and-context.png)

## 03-generate-running

Step 3 while the run is going. Left: the run summary, progress per phase with relationships inside each connection and across connections as separate phases, and Cancel run. Right: the relationships found so far with their kind and proof, including one that was not added, and how cross-connection relationships are found.

![03-generate-running](03-generate-running.png)
