# New semantic model: choose tables, source by source

**Replaced.** The step Tables these mocks drew was replaced by #1343 (epic #1334): a search-first picker, drawn in [04-tables](../semantic-model-context-and-evidence/04-tables.png). The text below is kept as the record of epic #890.

Design mocks (dark theme) for the table picker, epic #890, approved by the owner. One source file, `source/wizard.html`, holds every screen: open it in a browser, choose a screen in the "Screen" list at the top, and click through. Each screen is clickable and carries on from the state shown. `?screen=<id>` opens one screen (the id is the image name without `.png`), `?bare` hides the list. Regenerate the images with `xvfb-run -a node source/capture.mjs` (headful Chromium, never headless; pass screen ids to render only those).

Every connection, database, schema and table name in the mocks is sample data.

Build the flow, layout and content the mocks show; the kit (`apps/web/src/ui`) and the theme decide the components. Names, numbers and wording are examples. Where a mock and epic #890 differ, the epic wins.

## What changes

This replaces step 1 of the New semantic model wizard (`/semantic-models/new`) as drawn in [01-choose-tables](../semantic-model-connections/01-choose-tables.png).

- Step 1 becomes three screens inside the same wizard step: source, database, tables.
- They are the same on phone, tablet and desktop, with a bar at the bottom that shows the selection and Next.
- The wizard still has three steps: **Choose tables**, **Name and context**, **Generate**. Choosing a source is part of step 1, not a new step.
- A model can still take tables from several connections. "Add from another source" goes back to the sources and keeps the selection.

## Sizes

Screens 01 to 12 are a tablet (900 × 1180), 13 to 16 a phone (390 × 844). Desktop is not drawn: it uses the same three screens with the selection as a side panel in place of the bottom sheet.

## Known simplifications

- The New connection page shows only the PostgreSQL fields. The product uses the same fields as the connection form of the Connections page, which has more per type.
- "Next" ends the mock with a note, because steps 2 and 3 do not change.

## Screens

| Image | Shows |
|-------|-------|
| [01-sources](01-sources.png) | The sources, one card per connection |
| [02-databases](02-databases.png) | The databases of one connection |
| [03-tables](03-tables.png) | Tables by schema, with checkboxes |
| [04-search-in-database](04-search-in-database.png) | Search inside one database |
| [05-sources-with-selection](05-sources-with-selection.png) | The sources after choosing tables |
| [06-second-source](06-second-source.png) | Tables of a second source |
| [07-review-selection](07-review-selection.png) | The selected tables, with remove and clear |
| [08-find-across-sources](08-find-across-sources.png) | Find a table in every source |
| [09-new-connection](09-new-connection.png) | New connection on its own page, tested |
| [10-connection-added](10-connection-added.png) | The new connection's databases |
| [11-problem-states](11-problem-states.png) | A failed test and a source that cannot be listed |
| [12-no-connections](12-no-connections.png) | No connections yet |
| [13-phone-sources](13-phone-sources.png) | Phone: sources |
| [14-phone-tables](14-phone-tables.png) | Phone: tables |
| [15-phone-review](15-phone-review.png) | Phone: the selected tables |
| [16-phone-new-connection](16-phone-new-connection.png) | Phone: the New connection page |

The screens come in four groups: one source (01 to 04), several sources (05 to 08), new connection and problem states (09 to 12), and phone (13 to 16).

## 01-sources

One source. "Where are the tables?": a card per connection with its name, type and number of databases (buckets for file storage), and a "New connection" card. Under them, "Or find a table by name in every source". The bottom bar says "No tables yet" and Next is disabled.

![01-sources](01-sources.png)

## 02-databases

One source. A connection with a saved database still lists every database its login can read, with a filter box. The list is in name order and the saved database is marked "default". "All sources" goes back. A source with one database skips this screen.

![02-databases](02-databases.png)

## 03-tables

One source. Chips for the connection and the database, tap either to change it, then a search box. Schemas are collapsible groups with "n of m" and "Select all". Each table has a checkbox, rows (or "rows not reported") and columns. The bottom bar shows "5 tables from 1 source", "Add from another source" and "Next: name and context".

![03-tables](03-tables.png)

## 04-search-in-database

One source. The search box filters tables across the schemas of the database. Schemas with matches are open. "Select all" reads "Select matches", or "Clear" when every match is ticked. The "n of m" count still covers the whole schema. "Add tables from another source" is below the list.

![04-search-in-database](04-search-in-database.png)

## 05-sources-with-selection

Several sources. Back at the sources, the card of a source with chosen tables shows its count. The bottom bar keeps the total.

![05-sources-with-selection](05-sources-with-selection.png)

## 06-second-source

Several sources. Tables of a second source. The bar counts tables and sources: "7 tables from 2 sources".

![06-second-source](06-second-source.png)

## 07-review-selection

Several sources. The sheet opened from the count in the bar. Tables are listed in order of their source, each with its connection, database and schema. Remove one, "Clear all" or "Close".

![07-review-selection](07-review-selection.png)

## 08-find-across-sources

Several sources. A table name typed on the sources screen lists the matches from every source, each with its connection, database and schema, and each can be ticked.

![08-find-across-sources](08-find-across-sources.png)

## 09-new-connection

New connection. It is a page of the Connections area, not a dialog over the wizard: "Connections / New", with "Back to New semantic model" at the top and a line that says the selection is kept ("5 tables from 1 source"). The form is filled in and tested: "Connection successful. The login can read 3 databases." The database name is optional. The buttons are Cancel, Test connection, and Save and choose tables.

![09-new-connection](09-new-connection.png)

## 10-connection-added

New connection. After saving, the person is back in the wizard, on the new connection's databases. A banner says it was saved and tested and the earlier selection is kept.

![10-connection-added](10-connection-added.png)

## 11-problem-states

Problem states. A source whose last test failed says so and offers to test again. A source whose type cannot list tables is greyed, with the reason.

![11-problem-states](11-problem-states.png)

## 12-no-connections

Problem states. With no connections yet, an empty state explains what to add, with "New connection" under it.

![12-no-connections](12-no-connections.png)

## 13-phone-sources

Phone. The sources in one column. The step bar names only the first step, and the Next button reads "Next".

![13-phone-sources](13-phone-sources.png)

## 14-phone-tables

Phone. Tables of one database, with rows but no column counts. The bar shows the table count and Next; "Add tables from another source" is below the list.

![14-phone-tables](14-phone-tables.png)

## 15-phone-review

Phone. The selected tables in a sheet above the bottom bar.

![15-phone-review](15-phone-review.png)

## 16-phone-new-connection

Phone. The New connection page in one column. The image shows it down to the database name; the rest of the form, the test result and the buttons are further down.

![16-phone-new-connection](16-phone-new-connection.png)

## What was built (2026-12-25)

Not a mock: the product at 900 × 790 on a throwaway server with sample data, from the sources to the finished model. The first connection has `produccion` saved, and the run reads `ventas`. A stub stood in for the AI model, so the picture shows that the flow works, not the quality of a generated model.

![proof-tablet](proof-tablet.png)
