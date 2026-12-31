# Excel workbooks

Export a semantic model or an ontology as a formatted Excel workbook, edit it, and import it again. Epic [#1257](https://github.com/marinoscar/knecta/issues/1257). This is the design of record. For people who work in Excel: [the guide](../guides/EXCEL-WORKBOOKS.md).

Excel for Windows reported repairs on three sheets of an ontology export ([#1320](https://github.com/marinoscar/knecta/issues/1320)). Correcting the XML order cleared all three schema errors. Desktop verification is pending for opening without repairs, drop-downs, the Check column of a new row, colours and printing.

The screens are covered by [`excel-workbooks.spec.ts`](../../tests/e2e/specs/excel-workbooks.spec.ts) (CI job "Excel Workbooks in the Browser": real API, PostgreSQL, Neo4j and web app behind nginx, downloaded files changed with `exceljs`), in six steps: export of the sample data's semantic model; a broken row listed by sheet and row, then an import of exactly three changes; a page reload during a check; a concept renamed and a concept with a relationship added through the ontology workbook; a new ontology filled from the blank template; and an API restart during an export, which ends as interrupted and can be tried again.

Mocks, approved by the owner on 2026-12-28: [`docs/ux/mocks/excel-workbooks/`](../ux/mocks/excel-workbooks/). Where a mock and this text differ in layout or words, the mock wins; for columns, codes and rules, this text wins. Labels of buttons that exist today stay as they are.

## Contents

1. [What it is, and who may use it](#1-what-it-is-and-who-may-use-it)
2. [The two workbooks](#2-the-two-workbooks)
3. [How a row finds its element](#3-how-a-row-finds-its-element)
4. [How a cell becomes a change](#4-how-a-cell-becomes-a-change)
5. [Merge and Replace](#5-merge-and-replace)
6. [An outdated file](#6-an-outdated-file)
7. [Jobs](#7-jobs)
8. [API](#8-api)
9. [Limits](#9-limits)
10. [What the workbook does not show, and why](#10-what-the-workbook-does-not-show-and-why)
11. [Security](#11-security)

## 1. What it is, and who may use it

A person exports a workbook, edits it in Excel, and imports it. Knecta shows what would change before it saves anything. There are two workbooks: one for a semantic model, one for an ontology. A blank template of each starts a new one. All of it runs in the background with the same cards, menu and notices as the other long-running work in Knecta.

Excel is a third format on a path that exists. YAML and JSON import and export do not change. New are the workbook, the reader, the overlay and the jobs; validation, history, audit and version checks are the ones Knecta has.

```mermaid
flowchart LR
  A[Export job] --> B[Workbook]
  B --> C[Person edits in Excel]
  C --> D[Check job: read rows]
  D --> E[Lay rows over the stored document]
  E --> F[Existing checks and comparison]
  F --> G[Preview]
  G -->|person confirms| H[Import job]
  H --> I[Existing write: one version of history]
```

### Rules that must hold

1. Export then import, with no edit, changes nothing and stores no version.
2. Nothing is saved without a check and a person's confirmation.
3. What is saved is what was previewed: the same file, on the same version.
4. What the workbook does not show is never lost, and never lost silently: a value that must go comes with a warning.
5. The Check column, formulas and formatting of an uploaded file are never trusted.
6. A workbook is read and written in a process of its own with limits on size, rows, memory and time.
7. No cell text, description, expression or file name in a log line, an audit row or a job's steps and counts.
8. Text is never written as a formula.
9. Permissions stay: `:read` to export, `:write` to import. No MCP tool, no Data Agent code.
10. YAML and JSON import and export do not change.
11. No switch and no new environment variable.

### Permissions

| Action | Semantic model | Ontology |
|---|---|---|
| Download a blank template | `semantic_models:read` | `ontologies:read` |
| Export, read a job, download the file, stop a job | `semantic_models:read` | `ontologies:read` |
| Check an uploaded file, import | `semantic_models:write` | `ontologies:write` |
| Create a model from a workbook (check, import) | `semantic_models:write` and `connections:read` | Not offered: no route creates an ontology from a file |

A job, its file and its report are visible only to the person who started it, because they hold content. A viewer without the `write` permission sees Export and not Import.

A semantic model also needs [access to it](ACCESS-CONTROL.md#7-semantic-models): export and its jobs `use`, check and import `edit`. A new model needs `use` on each connection it names. Without `use` on a connection the model reads, a workbook may change texts only: a check reports any other change as a problem (`CONNECTION_ACCESS_REQUIRED`) and looks up no table.

### Screens

| Mock | Shows |
|---|---|
| [01](../ux/mocks/excel-workbooks/01-export-menu-dark.png) | Export menu with Excel workbook first |
| [02](../ux/mocks/excel-workbooks/02-export-running-dark.png) | Export running |
| [03](../ux/mocks/excel-workbooks/03-export-ready-dark.png) | Workbook ready to download |
| [04](../ux/mocks/excel-workbooks/04-import-pick-dark.png) | Import: choose the file, Merge or Replace |
| [05](../ux/mocks/excel-workbooks/05-import-checking-dark.png) | Import: the check runs |
| [06](../ux/mocks/excel-workbooks/06-import-preview-dark.png) | Import: preview of every change |
| [07](../ux/mocks/excel-workbooks/07-import-problems-dark.png) | Import: rows that need fixing |
| [08](../ux/mocks/excel-workbooks/08-import-outdated-file-dark.png) | Import: the file is older than the model |
| [09](../ux/mocks/excel-workbooks/09-import-done-dark.png) | Import done |
| [10](../ux/mocks/excel-workbooks/10-ontology-start-from-excel-dark.png) | Empty ontology: start from Excel |
| [11](../ux/mocks/excel-workbooks/11-ontology-preview-dark.png) | Ontology preview, grouped by concept |
| [12](../ux/mocks/excel-workbooks/12-workbook-semantic-model-dark.png) | Semantic model workbook, Fields sheet |
| [13](../ux/mocks/excel-workbooks/13-workbook-ontology-dark.png) | Ontology workbook, Concepts sheet |
| [14](../ux/mocks/excel-workbooks/14-phone-export-dark.png) | Phone: export running |
| [15](../ux/mocks/excel-workbooks/15-phone-import-preview-dark.png) | Phone: import preview |

The mocks are drawn by `docs/ux/mocks/excel-workbooks/source/build.mjs` (`xvfb-run -a node build.mjs <output folder> <node_modules/@fontsource>`, never headless). A change to a mock is made there and needs the owner's approval.

The built screen:

![Import preview: four totals and the list of what will change](../ux/screenshots/web-excel-import-preview-desktop-dark.png)

#### Web behaviour

The shared screens are in `apps/web/src/components/excel/`; progress uses `StepProgressCard`, `JobStatusCompact`, `ConnectionNotice` and `usePolling` (every 3 s), following `SynonymJobCard` (`docs/UX-DESIGN-SYSTEM.md` §9.9).

- **Export.** **Excel workbook** is first in the Export menu, above YAML and JSON. The card reads "Preparing your Excel workbook", with the steps "Read the semantic model", "Write the workbook", "Keep it ready for you", and **Stop** (asks first). When done: "Your workbook is ready", **Download**, "Kept until" and **Close**; if the person started it on this page and never left, the download starts by itself, once. When failed: the sentence for the code and **Try again**.
- **Import.** The first choice is **Excel workbook** (default) or **YAML or JSON** (the same window over the document routes, see below). Pick or drop one `.xlsx`, choose **Merge** (default) or **Replace**; links **Export this model first** and **Download a blank template**. **Check the file**, then the step card in the dialog ("Read the workbook", "Check each row", "Check the whole model", "Look up the tables", "Compare with the model"), with **Stop** and **Close** (mock 05).
- **Preview.** The file with **Choose another file**; totals Added, Changed, Renamed, Removed; then "What will change", removals first, then the changes also made in Knecta. The first five rows, then **Show n more changes**. No change: "This workbook changes nothing." with only **Close**.
- **Problems.** "n rows need fixing": row, column and sentence, grouped by sheet. **Import** is off with the reason beside it.
- **Import.** **Import n changes** shows the step card with "Save the changes" (no Stop in that step). When it removes something, a confirmation names the counts first. Done: the dialog closes and the page shows "Imported n changes" with **See the changes** and **Close**.
- **Ontology pages.** The same screens. An ontology with no concepts offers **Start from Excel** beside **New concept**, with "Download a blank template". Changes are grouped by concept; a renamed concept's heading says `Renamed, was “…”`, a new one "New concept"; the title counts both concepts and changes ("3 concepts, 7 changes"), and a rename and a new concept each count as one change. Import is offered only while the ontology is `ready` with no build running; during a build the page says "You can import when the build has ended." Never a technical name where there is a display name. The page header holds **Import business model** (first asks Excel workbook or YAML or JSON) and **Export**, which opens a window with the complete package, **Excel workbook**, separate YAML or JSON files and RDF (`docs/specs/ONTOLOGY.md`, "Package"). A concept that is connected to data already is named in its own warning with a link to it, which opens in a new tab so that the check stays open. Beside "Download a blank template" the screen says that the template has example rows to replace.
- **YAML or JSON of an ontology** (OSL.8). One `.yaml`, `.yml` or `.json` file and, optionally, a data links file (10 MB together), Merge or Replace, **Check the file**. A job that ends within a second goes straight to its result; a longer one shows the card ("Read the file", "Check each concept", "Check the data links", "Compare with the ontology"). The report has no sheets or rows. An import that still runs, a closed window, a reload (`?document=<jobId>`) and work in progress behave as for a workbook. The links a file cannot keep are listed after the changes; for a file of another or an unknown semantic model the person chooses **Leave them out** or **Use the ones that fit**; the same applies to a workbook.
- **YAML or JSON of a semantic model** (OSL.14). The same window, for an existing model (**Import**) and a new one (**From a file**): one `.yaml`, `.yml` or `.json` file (10 MB); the card ("Read the file", "Check the whole model", "Look up the tables", "Compare with the model"); a file with databases the model does not have asks which connection each is, then **Check again** (an existing model uploads the file again; a new one does not). Problems show the pointer and link to the element; concepts that lose their data, what a 0.3 document loses, the source check and automatic fixes are shown. An element the file changes waits for a review again, and the window says so ([SEMANTIC-MODELS.md](SEMANTIC-MODELS.md)).
- **Elsewhere.** The header's work in progress names `excel_export`, `excel_check`, `excel_import`, `document_check` and `document_import`; a click opens the page with `?excel=<jobId>`, which shows that job. The parameter stays while the dialog shows a check or a running import, so a reload shows it again; it goes when the dialog closes, another check starts or the import starts. For an export or a completed import it is removed at once. A job whose dialog is closed shows `JobStatusCompact` with **See progress**; a finished check nobody opened says "Your check is ready" with **See the result**. After three failed polls, the connection notice. A code is never shown; every step, job code and row problem has a sentence.

## 2. The two workbooks

### 2.1 What both share


One module, `apps/api/src/common/excel/`, writes a workbook from a plain description and reads one back as rows of text. It knows nothing about semantic models or ontologies. It writes with `exceljs` (plus `jszip` for what `exceljs` does not write) and reads with the `xlsx` library the API already uses.

**Header notes and tables.** SpreadsheetML requires the drawing for header notes (`legacyDrawing`) to precede the table references (`tableParts`) in each worksheet. The writer corrects the order emitted by `exceljs` in the same `jszip` pass that adds calculated columns. It preserves both relationship IDs.

**Sheets.** `Start here` first, then one sheet per kind of thing, then the hidden sheets `_lists` (drop-down values) and `_knecta` (keys in column A, values in column B: the format and the version).

**Header kinds.** In the tables below: **R** required (dark blue header), **O** optional (grey), **I** information (orange; a change there is ignored). "code" means a column set in Consolas 9.

**Columns added by the writer.** Column A is `Check`, a calculated column (a new row gets it by itself): nested `IF`s from the sheet's messages, the first true one wins, else `OK`. The last column is `Knecta ID`, hidden. **The server never reads the Check column.**

**Look**

| Part | Value |
|---|---|
| Font | Arial 10; code columns Consolas 9; text `101828` |
| Row 1 | Title, Arial 16 bold white on `0E4570`, height 30 |
| Row 2 | Subtitle `CFE3F3` on `0E4570`, height 20 |
| Rows 1-2 band | Only as wide as the table |
| Row 3 | Arial 9 italic `556070`: `Dark blue = required \| Grey = optional \| Orange = information, a change here is ignored \| Several values: separate with a semicolon ( ; )` |
| Row 5 | Headers, white bold, height 30, wrapped. Required `155E95`, optional `556070`, information and Check `C2410C`. Each has its help text as a note |
| Row 6 on | Data. Thin borders `E0E5EC` right and bottom, wrapped, aligned top left with indent 1. Height by content, 18 to 190. First data column bold |
| Table | Excel table, style `TableStyleLight1` with no stripes, filter buttons on |
| Sheet | Gridlines off, tab colour `155E95` (`C2410C` for Start here), panes frozen under row 5 and after the frozen columns |
| Print | Landscape, one page wide, any number tall, row 5 repeated, foot "Knecta" left and "Page x of y" right |
| Column A `Check` | Width 22. Green `1E7A3C` on `E9F6ED` for OK, red `C62828` on `FDECEC` for anything else |
| Column `Knecta ID` | Hidden |
| Lists | Data validation through a defined name, on every data row and the spare rows under them (at least rows 6-2005). A strict list refuses another value; a list that is not strict shows no error |

The styles, colours and fixed texts are constants in one file.

**Start here.** "How to use this workbook" (steps), "What is in it" (each sheet with a link, what it holds, Rows, To fix), "Ready to import?" and "About this file". Rows is `COUNTA` of a column of the table, To fix is `SUMPRODUCT(--(LEN(table[Check])>2))`. "Ready to import?" says `Yes: no row needs fixing. Knecta checks everything again before it saves.` or `Not yet: n row(s) to fix. Filter the Check column on each sheet.`

The steps are: **Edit or add rows**; **Look at Check**; **Import into Knecta**; **Removing something** ("A deleted row removes nothing in Merge. Choose Replace to remove what the file leaves out.").

**Writing rules**

- Text is always a string cell. A formula is never built from stored text.
- A formula is written with its result (`OK` for a stored row), so that a viewer that does not calculate shows it.
- A table formula uses the full form `tblFields[[#This Row],[Field]]`, never `[@Field]`.
- A table with no rows gets one empty row. A data row with nothing in any column has a blank Check: it is not counted in To fix or in "Ready to import?". A row a person types in is checked.
- Only functions that exist since Excel 2007 (`IF`, `COUNTIF`, `COUNTIFS`, `LEN`, `SUBSTITUTE`, `ISNUMBER`, `FIND`).
- `COUNTIF` reads `*`, `?` and `~` as wildcards and compares only 255 characters: it is used for names only.
- A text longer than a cell is cut at a whole character and ends with `CUT_MARK`, `[cut by Knecta: too long for a cell]`. Characters XML cannot hold are dropped (the cell code of the Answers export moves to `common/excel/cell-text.ts`; that download does not change).
- **Lists in one cell** (synonyms, columns, questions, kinds) are joined with `; `. A value that itself holds a semicolon is written in double quotes, a quote inside it doubled (`joinList` and `splitList` in `common/excel/cell-list.ts`; `splitList(joinList(x))` equals `x`).

**Reading rules**

- The header row is the first of rows 1-10 that has every required header (trimmed, letter case ignored), so the title rows may be deleted. Not found: the missing columns are named.
- Columns are found by header text, never by position. A moved or added column is fine; an unknown one is ignored.
- Every cell is read as the text a person sees; numbers and booleans become text, a date its formatted text.
- An empty cell, or only spaces, is no value. `\r\n`, `\r` and `_x000D_` become `\n`; spaces at the end are cut.
- Check and information columns are left out. A row with no text outside Check and Knecta ID is skipped. A row keeps its Excel row number.
- Formulas are not evaluated; styles are not read.
- The reader takes the row limit (§9) plus 11 rows of each sheet, so that a header found as low as row 10 does not cut data rows off silently. More rows than the limit is `workbook_too_large`.

### 2.2 Semantic model workbook

Format `knecta.semantic-model.xlsx/v1`. **One function, `modelRows`, turns an element into cells**, for the export and for the comparison of the import.

A design drawing of the workbook, not a picture of a file Knecta wrote:

![Design drawing: the Fields sheet of the semantic model workbook](../ux/mocks/excel-workbooks/12-workbook-semantic-model-dark.png)

**Datasets** (`tblDatasets`, frozen after Name)

| Column | Kind | From the document | List |
|---|---|---|---|
| Name | R | `name` | |
| Label | O | Knecta value `label` | |
| Domain | O | domain of the dataset | `DomainNames`, strict |
| Description | O | `description` | |
| Synonyms | O | `ai_context.synonyms` | |
| Instructions | O | `ai_context.instructions` | |
| Source key | O | source of the dataset. Column only when the model has two sources or more | `SourceKeys`, strict |
| Source | R, code | `source` as text: `database.schema.table`, or the query | |
| Primary key | O, code | `primary_key` | |

**Fields** (`tblFields`, frozen after Field)

| Column | Kind | From | List |
|---|---|---|---|
| Dataset | R | | `DatasetNames`, strict |
| Field | R | `name` | |
| Label | O | `label` | |
| Description | O | `description` | |
| Synonyms | O | `ai_context.synonyms` | |
| Data type | O | Knecta value `data_type` | `DataTypes`, not strict: `text`, `integer`, `bigint`, `numeric`, `boolean`, `date`, `timestamp` |
| Number format | O | Knecta value `number_format` ("Number format" below) | `NumberFormats`, not strict |
| Time field | O | `dimension.is_time`: Yes or No | `YesNo`, strict |
| Expression | R, code | the expression the review screen shows | |

**Relationships** (`tblRelationships`, frozen after Name)

| Column | Kind | From | List |
|---|---|---|---|
| Name | R | `name` | |
| From dataset | R | `from` | `DatasetNames`, strict |
| From columns | R, code | `from_columns` | |
| To dataset | R | `to` | `DatasetNames`, strict |
| To columns | R, code | `to_columns` | |
| Cardinality | I | Knecta value `cardinality`: Many to one, One to one | |
| Instructions | O | the note in `ai_context` | |

**Metrics** (`tblMetrics`, frozen after Name)

| Column | Kind | From | List |
|---|---|---|---|
| Name | R | `name` | |
| Label | O | label | |
| Description | O | `description` | |
| Synonyms | O | `ai_context.synonyms` | |
| Example questions | O | `ai_context.examples` | |
| Formula | R, code | formula | |
| Number format | O | Knecta value `number_format` | `NumberFormats`, not strict |

A metric scoped to a dataset is not shown (it is kept).

**Domains** (`tblDomains`)

| Column | Kind | From | List |
|---|---|---|---|
| Name | R | domain name, at most 60 characters | |
| Description | O | at most 300 characters | |

**Number format** (width 30, on Fields after Data type and on Metrics after Formula). Help text: "How its numbers are shown: Year, Code, Count, Amount; 2 decimals; USD. Empty: automatic." One cell holds one format (`excel/number-format-cell.ts`: `formatToCell` and `cellToFormat`, each undoing the other):

| Format (`NUMBER-FORMATS.md`, "In the semantic model") | Cell |
|---|---|
| none | empty |
| year, code, count | `Year`, `Code`, `Count` |
| amount, 2 decimals, USD | `Amount; 2 decimals; USD` |
| percent, fraction, 1 decimal | `Percent; 1 decimal; 0.125 means 12.5%` |
| percent, percent, 1 decimal | `Percent; 1 decimal; 12.5 means 12.5%` |
| unit kg, 1 decimal | `Unit; 1 decimal; kg` |
| number, 4 decimals | `Number; 4 decimals` |

Without decimals that part is left out. Reading ignores letter case and extra spaces. The parts are a list as every list cell is ("Reading rules"), so a unit that holds a semicolon is written in quotes: `Unit; "a;b"`. The last part of a `Unit` cell is the unit as typed; only decimals may stand before it, so `Unit; 2 decimals` is a unit named "2 decimals". The list offers common formats and takes any other. A stored format that breaks a rule of NUMBER-FORMATS is shown as an empty cell, and stays unless the cell is filled in.

**Check messages** (first match wins)

| Sheet | Messages |
|---|---|
| Datasets | Name is missing; Name is used twice; Source is missing; Unknown domain |
| Fields | Dataset is missing; Field is missing; Unknown dataset; Field is there twice; Expression is missing |
| Relationships | Name is missing; Name is used twice; Unknown From dataset; Unknown To dataset; Join columns missing; Column counts differ |
| Metrics | Name is missing; Name is used twice; Formula is missing |
| Domains | Name is missing; Name is used twice; Name is too long |

"Column counts differ" counts semicolons; the server decides.

**Knecta ID**: the id of the element's `semantic_model_elements` row (made first, as the elements route does). For a domain, its name.

**`_knecta`**: `format`, `semantic_model_id`, `model_version`, `exported_at` (UTC, ISO), `other_sheets_note` (one sentence: do not edit).

**Start here** facts: Model, Description, Exported (UTC), Version, and "Connections" (their names), "Used by" (the number of ontologies on the model), and "Kept but not shown: anything Knecta stores that has no column here stays as it is."

**Template**: the same sheets with a small consistent example from Adventure Works (two datasets of four fields each, one relationship, one metric, one domain; one field has the number format `Amount; 2 decimals; USD`), no ids, no version, and "Example rows: replace them with yours." in the facts.

Labels, notes and Knecta values are read with `elements/element-document.ts` and `agent/osi/knecta-extensions.ts`; only `sources/dataset-source.ts` reads or writes a dataset `source`; domains through `domains/domain-document.ts`.

### 2.3 Ontology workbook

Format `knecta.ontology.xlsx/v1`. **The words are those of the concept form, not of Ossie**: rows are built from `composedConcept` and `layerContext` (`business-compose.ts`), which decide what counts as an attribute and as a relationship. `ontologyRows` builds them, for the export and for the comparison of the import. An ontology without any data works the same.

![The Concepts sheet of the ontology workbook](../ux/mocks/excel-workbooks/13-workbook-ontology-dark.png)

**Concepts** (`tblConcepts`, frozen after Concept; entity concepts only)

| Column | Kind | From | List |
|---|---|---|---|
| Concept | R | display name | |
| Domain | O | `domain` | `DomainNames`, not strict: a new name makes a new domain |
| Kind of | O | `extends`: the entity concepts, by display name, several with `;` | `ConceptNames`, not strict |
| Description | O | `description` | |
| Synonyms | O | `synonyms` | |
| Data | I | derived status (`deriveStatus`): Connected, Partly connected, Sources disagree, No data yet, Calculated | |

**Attributes** (`tblAttributes`, frozen after Attribute)

| Column | Kind | From | List |
|---|---|---|---|
| Concept | R | display name | `ConceptNames`, strict |
| Attribute | R | `displayName` | |
| Kind of value | R | Text, Integer, Decimal, Yes or no, Date, Date and time | `ValueKinds`, strict |
| Identifier | O | Yes, No | `YesNo`, strict |
| Description | O | | |
| Data field | O, code | `dataset.field` when the mapping of the attribute reads exactly one field, else empty | |

**Relationships** (`tblLinks`, frozen after Related concept)

| Column | Kind | From | List |
|---|---|---|---|
| Concept | R | display name | `ConceptNames`, strict |
| Verb | R | `verb` | |
| Related concept | R | `conceptDisplayName` | `ConceptNames`, strict |
| Description | O | | |
| Data relationship | O, code | name of the declared relationship of the semantic model the link uses, when it is exactly one, else empty | |

![The Domains sheet of the ontology workbook](../ux/mocks/ontology-start-and-domains/12-workbook-domains-sheet-dark.png)

**Domains** (`tblDomains`, the first sheet, subtitle "One row per area of your business", frozen after Domain)

| Column | Kind | From | List |
|---|---|---|---|
| Domain | R | domain name | |
| Description | O | description, at most 1,000 characters | |
| Concepts | I | number of entity concepts | |

- One row per domain, listed or named by a concept, in name order.
- **Knecta ID**: `domain/<name>`, the name at the time of the export. This tells a rename from a new row.
- Check messages: "Domain is missing", "Domain is there twice".
- `DomainNames` takes its values from this sheet. It stays not strict: a new name on the Concepts sheet still makes a domain.
- The format stays `knecta.ontology.xlsx/v1`. A file without the sheet was made earlier: it changes no listed domain, also in Replace.
- Template: one row, "Sales", "What we sell, and to whom."

**Import** (`ontology-overlay.ts`). Domains are laid before the concepts.

| In the file | Result |
|---|---|
| Row like the export | Nothing |
| Known ID, other name | Rename: the list entry and every concept of the domain follow. A Concepts cell with the old or the new name is not a change |
| Known ID, name of another domain | Merge, with a warning that names both |
| No known ID, new name | New domain |
| No known ID, existing name (letter case ignored) | That domain |
| Changed or emptied description | Changed or removed |
| Row gone, Merge | Nothing |
| Row gone, Replace | Removed, unless a Concepts row of the file still names it: then it stays |
| Sheet without rows, Replace | Removes the domains that no concept names. Not `SHEET_EMPTY` |

A domain whose last concept leaves through the file stays. An empty name or "Unassigned" is `DOMAIN_NAME_INVALID`; a name over 60 characters or a description over 1,000 is `NAME_TOO_LONG`; a name on two rows is `NAME_DUPLICATE` ("Domain is there twice"). The merge of two domains is the warning `DOMAINS_MERGED`. One description is left: one typed in the file (the first, the kept domain's row before the others), else the first stored one (the kept domain's first). The warning names each domain whose different description is not kept. Only the Knecta ID tells a rename: a row matched by name is that domain, however its letters are written. The IDs of a file from another ontology are dropped, so its rows match by name. What a list entry holds besides name and description is kept ("Kept but not shown"). The import writes the list as the overlay returns it (`dropsDomains`), so a description change alone is a change and makes a version. Change history records a renamed domain as the changed domain of its concepts (and of the root record when the domain is listed), never as removed and added concepts. Export then import with no edit changes nothing.

**No technical name column**: Knecta makes the technical name, as the form does. When two concepts have the same display name (letter case ignored), both are written as `Product (ProductVariant)`, display name then technical name in parentheses, on every sheet.

**Check messages** (first match wins)

| Sheet | Messages |
|---|---|
| Concepts | Concept is missing; Concept is there twice |
| Attributes | Concept is missing; Unknown concept; Attribute is missing; Attribute is there twice; Kind of value is missing; Write dataset.field |
| Relationships | Concept is missing; Unknown concept; Verb is missing; Unknown related concept; Row is there twice |

A Kind of cell is not checked in Excel (it can hold several names); the server checks it.

**Knecta ID**: a concept has the id of its `ontology_concepts` row; an attribute and a relationship `<concept row id>/<relationship name>`.

**`_knecta`**: `format`, `ontology_id`, `layer_version`, `exported_at` and, when the ontology has a semantic model the person who exports may use, `semantic_model_id`, `semantic_model_name`, `semantic_model_version` (OSL.8, #1511). The format did not change; a file without these keys is read as of an unknown model.

**Start here** facts: Ontology, Description, Exported (UTC), Version, Data from (the semantic model and its version), Connections, With data (concepts, attributes, relationships), "No data needed: a concept can exist before any data does. Leave the data columns empty.", What the columns mean, Import it safely, and "Not in this file" with the kinds this ontology really has, in words, from `notShown` (rules, calculated concepts, relationships of three concepts or more, and so on). For a model the person may not use, Data from says `A semantic model you have no access to`, and the file has no model name, id, connection or data cell.

**Template**: Sales order, Customer and Product with attributes and two relationships, data columns empty.

## 3. How a row finds its element

A row is matched by its hidden **Knecta ID**, then by name, else it is a new element. So a renamed row is a rename and not a delete and an add.

| | Semantic model | Ontology |
|---|---|---|
| 1 | Knecta ID | Knecta ID |
| 2 | Name (trimmed; exact, then ignoring letter case) | Display name (exact, then ignoring letter case) |
| 3 | New | Technical name |
| 4 | | New |

- **A copied row** (the same Knecta ID on two rows): the row whose name equals the stored name keeps it; the others are new.
- **A domain** of a model has its old name as its Knecta ID (`previousName`).
- **A new row** needs no Knecta ID; leave it empty.
- **A file of another model or ontology**: Knecta IDs are ignored and names are used (§6).
- **A template, or a file without `_knecta`**: names are used.

## 4. How a cell becomes a change

**A cell is a change only when it differs from what the export writes for the stored element.**

| Cell | Result |
|---|---|
| Same as exported | The stored value stays, with everything a cell cannot show |
| Different | The file wins, for that value only |
| Emptied (optional column) | The value is removed |
| Emptied (required column) | Problem `CELL_REQUIRED` |
| Row without a known ID or name | A new element |
| Row missing | Nothing in Merge; removed in Replace (§5) |

So exporting and importing again changes nothing. That is the first acceptance test of both imports.

Both sides are normalized as the reader does. In a cell that names another element, the old name of an element renamed in this file means its new name. A cell holding `CUT_MARK` that was edited is the problem `CELL_WAS_CUT` (edit that text in Knecta); unchanged, it keeps the stored text. Information columns are ignored.

### Semantic model

`overlayModel` (`semantic-models/excel/model-overlay.ts`, pure) returns the whole document, the renames, the row changes, the row problems and, per element, its sheet and row. The order is fixed:

1. **Match** rows (§3).
2. **Renames.** For each dataset or field whose name differs, `planElementReplace` makes relationships, keys and metric formulas follow. Datasets first, then fields. Swapped names go through a temporary name.
3. **Compare** with the cells `modelRows` gave **before** step 2; a cell that is equal is no change and the stored value, as step 2 left it, stays.
4. **Set** only the changed values:

| Changed cell | What happens |
|---|---|
| Label, data type, other Knecta values | `setKnectaValues` |
| Synonyms, questions, instructions | Only that key of `ai_context`; the rest stays |
| Expression, Formula | Replaces the shown dialect and removes the others, with the warning `OTHER_DIALECTS_REMOVED` when there were others |
| Source, Source key | Through `sources/dataset-source.ts` |
| Time field | `dimension.is_time`; the rest of `dimension` stays |
| Number format | The Knecta value `number_format`; an emptied cell removes it. Display only: no check goes back to `not_checked` |

**Number format cells.** A cell that states the same format another way (letter case, spaces) is no change. A text that cannot be read, or breaks a rule of `NUMBER-FORMATS.md`, is the problem `VALUE_NOT_ALLOWED` on that row and column, "Number format: ... Write for example “Amount; 2 decimals; USD”.", and the check cannot be imported. **A file without the column** (exported before it existed) changes no format and gives no warning. A new model from a workbook takes the formats of its rows.

5. **Add** new rows as minimal valid Ossie 0.1.1 elements. A new field goes last in its dataset.
6. **Remove** (Replace only, §5).
7. **Domains** last, with `writeDomains`.

The result goes through the existing import: the same checks (document, dataset queries, sources), one transaction with `withModelHistory` (`action: 'imported'`, with the file name), `announceModelChange`, and the audit `semantic_model.imported` with `format: 'xlsx'`. The document is complete, so it replaces the stored one.

**One difference from a document import, on purpose.** A workbook is a person editing, as in the web editor: elements are synced with the renames and `markEdits: true`, and are **not** all reset to "needs review". An accepted field whose description changed stays accepted and is marked edited; a changed join or formula goes back to `not_checked`; a new element has origin `imported` and needs review. YAML and JSON imports behave as before.

**What else follows from an edit**, as after `PUT elements/:id`: a relationship or metric that reads what an edited field or source now reads differently goes back to `not_checked`, as does a dataset whose query or primary key changed; one that only follows a rename keeps its check. Rejected elements and waiting regenerated versions follow a rename. Only an added dataset is placed on a source (`Source key` or its database); one in no source is `UNKNOWN_SOURCE_KEY`.

**Problems the model already has.** The import checks run on the whole document, so a stored model that already fails one (for example a metric kept inside a dataset, which the Ossie 0.1.1 schema does not take) would block every edit. Such a problem is a warning with the code `ALREADY_IN_MODEL`; only what the file brings is refused. A file that changes nothing runs no document check and writes no version. The check adds no default `ai_context` to the stored document.

**Row problems**, all with sheet and row: `NAME_MISSING`, `NAME_DUPLICATE`, `CELL_REQUIRED`, `CELL_WAS_CUT`, `UNKNOWN_DATASET`, `UNKNOWN_DOMAIN`, `UNKNOWN_SOURCE_KEY`, `COLUMN_COUNT_DIFFERS`, `VALUE_NOT_ALLOWED` (for example Time field "Maybe"), `COLUMNS_MISSING`, `SHEET_EMPTY`, `NAME_TOO_LONG`. The messages of `UNKNOWN_DATASET`, `UNKNOWN_DOMAIN` and `UNKNOWN_SOURCE_KEY` suggest a close name ("Did you mean ...?"; `closestName`, moved to `apps/api/src/common/` and shared with the business validator). Yes and No also accept `TRUE`, `FALSE`, `Sí` and `Si`, in any letter case.

Problems of the existing checks point into the document; they are given a sheet and a row with `elementAtPointer` and the origin of each element. With no row, `sheet` and `row` are null and the message names the element.

### Ontology

`excel/ontology-overlay.ts` (pure) returns the same result plus `{ ontology, mappings }`. **`composeNew` and `composeEdit` do the edits**: they change what the form shows, keep the rest, and rename with every reference. Ossie is not written by hand here.

1. **Match** rows (§3).
2. **Compare** with `ontologyRows` of the stored layer. A concept with no changed cell and no changed attribute or relationship row is not touched.
3. **New concepts first**, each with `composeNew` and only its own cells, so that relationships may name each other afterwards.
4. **Changed concepts**, and new ones with attributes or relationships: one `composeEdit` each. Start from the body `composedConcept` gives for the concept as it is now, then set the changed cells. `composeEdit` removes what the body leaves out, so in Merge the body holds all stored attributes and relationships, also those with no row. An existing one keeps its `name`; a new one has none. A renamed concept's new technical name is carried through the rest of the loop.
5. **Kind of** is not part of the form: `extends` is set directly, only when the cell changed. Entries that are not entity concepts stay. A circle is found by the validator.
6. **Removed concepts** (Replace only, §5).
7. **Data columns.** Connecting data is done by a person (`docs/specs/ONTOLOGY.md`). Only a concept with **no mapping** can be connected, through `buildMappings` (`mapping-suggestions/mapping-builder.ts`), which checks every field and declared relationship; a mapping is never written by hand. One concept reads one dataset. A changed data cell on a concept that has a mapping changes nothing and gives the warning `ALREADY_CONNECTED` ("Change the data of this concept in Knecta."). A data link that does not fit is left out and is a **warning**, never an error (see "Data links" below).

`ComposeInvalid` paths such as `attributes[3].displayName` become sheet, row and column. Problem codes besides those above: `UNKNOWN_CONCEPT` (with "Did you mean"), `ALREADY_CONNECTED`, `SEVERAL_DATASETS`, `NO_SEMANTIC_MODEL`, `UNKNOWN_FIELD`, `UNKNOWN_RELATIONSHIP` (these five are warnings about data), `NAME_MISSING`, `CELL_REQUIRED`, `CELL_WAS_CUT`, `VALUE_NOT_ALLOWED`, `COLUMNS_MISSING`, `SHEET_EMPTY`, `NAME_DUPLICATE`, `NAME_TOO_LONG` and `TEXT_TOO_LONG` (the limits of the concept form: 500 characters for a name, 20,000 for a description, 1,000 synonyms), and `ONTOLOGY_INVALID` for what the validator of the business layer refuses, at the row it comes from when that can be told. A Replace whose Concepts sheet has no rows removes nothing, attributes and relationships included (domains follow the Domains sheet, 2.3). Domain codes: `DOMAIN_NAME_INVALID`, `DOMAINS_MERGED` (a warning).

Over many concepts, `composeEdit` only reports each rename and each value type left unused (`deferred`); both are made once, in one pass over the layer (`renameConcepts`, `withoutUnused`), so the time does not grow with the number of renames times the size of the layer. As every write of the layer, an import stores the relationships and the mapping of a changed concept anew (they are followed by name in history); the concept rows stay.

The check runs the same write as a dry run. The write is `BusinessOntologyService.importWorkbook`, one mutation on the layer read inside the transaction: history `action: 'imported'` (with the file name), `origin: 'import'`, `reviewStatus: 'reviewed'`, and `renames`, so that rows, versions and history follow. The history version also names the domains the workbook renamed (at most 3, and how many in all; merged ones included), and the web says so: "Imported file.xlsx: 5 elements changed. Renamed the domain Sales to Selling". Then the audit `ontology.business_imported` with `format: 'xlsx'`, and the projection is refreshed (step `update_graph`); a failed refresh is not a failed import, and is handled as in a document import. When nothing changed, nothing is written. The overlay runs inside that transaction (60 s); measured on 3,000 concepts it takes about a second (§9). It yields to the event loop between concepts; validation is never skipped.

### Data links (OSL.8, #1511)

A data link is a table, field or relationship a concept of the file reads. `ontologies/business/data-links.ts` compares them with the semantic model of the ontology, the same for a workbook and for Ossie documents. Only links of concepts with no data here are at stake: a concept with data keeps it. A wrong attribute link leaves out that link; a wrong table or key, or links into two tables, leave out all links of the concept. In an Ossie mapping, a link mapping that finds its own subject in another table may read its attributes there. A concept that keeps its data loses only what names a relationship the file takes away.

The report has `dataLinks`:

```ts
{
  state: 'none_in_file' | 'no_model' | 'same' | 'other' | 'unknown',  // the file's model against this one
  file: { name, version } | null,
  here: { name, version } | { hidden: true } | null,
  concepts, links, fit: number,
  notFitting: { concept, column: 'Data table'|'Data field'|'Data relationship', value,
                reason: 'no_model'|'unknown_table'|'unknown_field'|'several_tables'|'unknown_relationship' }[],  // at most 500
}
```

The import takes `dataLinks: 'use_fitting' | 'leave_out'`. Left out, it is `leave_out` for a file of another semantic model and `use_fitting` otherwise. The report also has `losingData`: names of concepts that have data and that a Replace removes. The audit holds the number of links left out.

## 5. Merge and Replace

The person chooses; **Merge** is the default.

| | Merge | Replace |
|---|---|---|
| Says | "Adds and changes. Removes nothing." | "Also removes what the file leaves out." |
| Rows with changes | Applied | Applied |
| New rows | Added | Added |
| A stored element with no row | Stays | Removed |
| A sheet that is not in the file | Removes nothing | Removes nothing |
| Main sheet with no rows (Datasets, Concepts) | Nothing | Problem `SHEET_EMPTY`: never an empty model or ontology |

In Replace, never removed for having no row: elements the workbook does not show (metrics scoped to one dataset), value types and calculated concepts. A removed concept goes with its mapping. An attribute or relationship without a row is removed from its concept.

Removals come first in the preview and are confirmed with their counts. Change history can restore what was removed.

## 6. An outdated file

The file knows the subject and version it came from (`_knecta`).

| File | Behaviour |
|---|---|
| Its version equals the current one | Normal |
| Same subject, older version | The report has `outdated`. The import needs `acceptOutdated: true`, else 409 `WORKBOOK_OUTDATED`. The preview already shows what it would put back |
| Another model's or ontology's id | Knecta IDs are ignored, names are used, warning `FROM_ANOTHER_MODEL` |
| No `_knecta` sheet, or a template | Names are used |
| `format` of the other kind of workbook | `workbook_wrong_kind` |
| No known sheet | `workbook_not_knecta` |

Knecta does not mix an outdated file with newer changes by itself.

![The notice on a file that is older than the model](../ux/mocks/excel-workbooks/08-import-outdated-file-dark.png)

For a file of the same subject that is older, the report also says who changed it since and which changes were made in both places. Both use `change-history/change-reads.ts`, with the model or the ontology as subject; the history services stay with their controllers.

- **Who** (`versionsAfter` the file's version): one entry per person with their latest change, newest first, at most 5, and `changedByTotal`. A version without a person has `displayName: null`. Never an email.
- **What** (`compareVersions` from the file's version to the current one, page by page): an element that differs only in `check_status` does not count. A row whose element (key, or previous key after a rename) also changed has `changedSince: true`.
- **When the old version is gone or cannot be read**: `marked: false`, no row is marked, and the check goes on. The screen says "Knecta cannot tell which elements changed since." Never "not changed" for "not known".

Names of people are in the report only, never in a log line, an audit row or a job's steps and counts.

The screen shows the amber notice "The model changed after this file was exported" with both versions and the names and dates (more than five: "and 3 others"; no name: "someone"), a mark "also changed in Knecta since the export" on a change with `changedSince`, a button **Export the current version**, and the box "I looked at the changes below", which must be ticked to import.

A change of the subject **between the check and the import** is different: the import applies only to the version the check read (`MODEL_VERSION_STALE`, `LAYER_VERSION_STALE`, or `version_stale` while the job runs). The person checks again.

## 7. Jobs

The jobs use the job code of `apps/api/src/common/jobs/` (`docs/ARCHITECTURE.md`, "Background Jobs"), in the shape of the synonym suggestion jobs, in `apps/api/src/excel-jobs/`. A person can leave the page, close the browser or lose the connection. Each job runs once from start to end; nothing waits for a person inside a job.

| Kind | Does | Starts from |
|---|---|---|
| `export` | Writes the workbook and keeps it 24 hours | A person chooses Export |
| `check` | Reads the uploaded file, compares, stores a report. Changes nothing | A person uploads a file |
| `import` | Applies the file of one completed `check` | A person confirms the preview |

A template is not a job. A check that finds problems **completes** with `valid: false`; `failed` is for a job that could not do its work.

### Tables

`excel_jobs`: `id`; `kind`; `status` `running|completed|failed|cancelled`; `semantic_model_id` (null, cascade); `ontology_id` (null, cascade); `new_model_name` (varchar(200), null: a model that does not exist yet); `user_id` (cascade); `check_job_id` (null, set null: an `import` names its `check`); `mode` (`merge|replace`, null); `subject_version` (the model or layer version the job read); `file_version`; `steps` (JSONB); `counts` (JSONB, default `{}`); `error_code`; `cancel_requested_at`, `heartbeat_at`, `claim_token`, `started_at`, `finished_at`, `updated_at`.

`excel_job_contents`, a table of its own so that a list of jobs never reads a file: `job_id` (primary key, cascade); `file` (bytea); `file_name`; `report` (JSONB).

Added by hand in the migration: a check that exactly one of `semantic_model_id`, `ontology_id` and `new_model_name` is set; partial unique indexes allowing one `running` job per model and user, per ontology and user, and per user for new models. Indexes on `finished_at`, and on each subject with `user_id` and `started_at`. When an import creates its model, the same write sets `semantic_model_id` and clears `new_model_name`.

### Steps

Percent comes from the weights.

| Kind | Steps (weight) |
|---|---|
| `export` | `read_content` (25), `write_workbook` (65), `store_file` (10) |
| `check`, semantic model | `read_file` (30), `check_rows` (20), `check_document` (15), `look_up_tables` (25), `compare` (10) |
| `check`, ontology | the same without `look_up_tables` |
| `check`, semantic model documents | `read_file` (25), `check_document` (25), `look_up_tables` (40, counts datasets), `compare` (10) |
| `check`, ontology documents | `read_file` (30), `check_document` (40), `check_links` (15), `compare` (15) |
| `import`, semantic model | `read_file` (20), `check_document` (20), `look_up_tables` (20), `save` (40) |
| `import`, ontology | `read_file` (20), `check_document` (20), `save` (40), `update_graph` (20) |

An import reads the stored file again and repeats all checks. It trusts nothing from the report. It is also judged again for connection access when it writes: a grant that went away after the check ends the job `import_refused`. The stored file is a copy, made when the `import` starts, of the file of its `check` (which must be a completed job of the same person and subject, else 409 `CHECK_NOT_COMPLETED` or 404 `EXCEL_JOB_NOT_FOUND`); its `mode` is the check's. A second `check` can name an earlier one in place of an upload.

### Job error codes

`workbook_unreadable`, `workbook_too_large`, `workbook_too_complex`, `workbook_process_stopped`, `workbook_too_slow`, `workbook_not_knecta`, `workbook_wrong_kind`, `version_stale`, `subject_deleting`, `source_unavailable`, `import_refused`, `write_too_slow`, `internal`, `interrupted`; for YAML and JSON documents also `document_unreadable`, `document_too_complex`, `document_process_stopped`, `document_too_slow`.

A step a completed job did not need (a check that stops at problems) is `skipped` with `not_needed`.

### Behaviour

- `ExcelJobsService` knows no semantic model and no ontology and imports neither module: the caller gives the `work` function and the guard that refuses a subject being deleted (inside the transaction that inserts the row). This keeps `business-ontology.spec.ts` true: only the business controller calls a write of the business layer.
- One job type per subject kind is registered (`semantic_models:read`, `ontologies:read`), `onAbandoned: 'interrupt'`: a job whose process died ends `interrupted`.
- A second job of the same person on the same subject is 409 `EXCEL_JOB_RUNNING` with `details.jobId`.
- A person has at most 2 running Excel jobs over all subjects, so that nobody fills the line for the two reader processes: a third is 409 `EXCEL_JOB_RUNNING` with `details.jobId` null. The count and the insert run under one advisory lock per person. Of those jobs, one person holds at most one reader or writer process at a time: the other job stays `running` and waits its turn, and the second process stays free for other people. This turn is kept per API process (`WorkbookProcess`).
- Stop: 202; not possible once `save` runs (409 `EXCEL_JOB_NOT_RUNNING` too, with a message that says it is saving); not running is 409 `EXCEL_JOB_NOT_RUNNING`.
- An unknown job, a job of another subject or of another person is 404 `EXCEL_JOB_NOT_FOUND`.
- **Retention**: an hourly task (UTC) deletes jobs that ended more than 24 hours ago, contents included. A running job is never deleted.
- The deletion of a semantic model or an ontology deletes its jobs.
- **Work in progress** (`GET /api/jobs/mine`): types `excel_export`, `excel_check`, `excel_import`; subject `semantic_model` or `ontology` (for a new model no id and the new name); `href` `/semantic-models/:id?excel=<jobId>`, `/ontologies/:id?excel=<jobId>`, `/semantic-models?excel=<jobId>`. It reads neither `file` nor `report`.

## 8. API


Job answers: a start is 202 `{ jobId, progress }`; `GET .../jobs/:jobId` and `.../jobs/latest` (own latest, `?kind=`) answer `{ jobId, kind, progress, report, file }`, with `file` `{ name, size, version, availableUntil }` for a completed export, else null. A job of a model created from a workbook also has `semanticModelId` once the model exists.

### Semantic models

Controller `semantic-model-excel.controller.ts`, tag "Import and export" of Semantic models.

| Route | Permission | Body | Answer |
|---|---|---|---|
| `GET /api/semantic-models/excel/template` | `semantic_models:read` | | Attachment `knecta-semantic-model-template.xlsx` |
| `POST /api/semantic-models/:id/excel/export` | `semantic_models:read` | | 202; 404; 409 `MODEL_EMPTY`, `EXCEL_JOB_RUNNING`, `SEMANTIC_MODEL_DELETING`; 429 over 10 per user per minute |
| `POST /api/semantic-models/:id/excel/check` | `semantic_models:write` | multipart: `file`, `mode` (`merge` default, `replace`) | 202; 400 not `.xlsx`; 413 over 10 MB; 409 `EXCEL_JOB_RUNNING`, `SEMANTIC_MODEL_DELETING`; 429 over 10 per user per minute |
| `POST /api/semantic-models/:id/excel/import` | `semantic_models:write` | `{ checkJobId, acceptOutdated? }` | 202; 404 `EXCEL_JOB_NOT_FOUND`; 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `WORKBOOK_OUTDATED`, `MODEL_VERSION_STALE`, `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`; 429 over 10 per user per minute |
| `GET /api/semantic-models/:id/excel/jobs/latest?kind=` | `semantic_models:read` | | 404 `EXCEL_JOB_NOT_FOUND` |
| `GET /api/semantic-models/:id/excel/jobs/:jobId` | `semantic_models:read` | | 404 `EXCEL_JOB_NOT_FOUND` |
| `POST /api/semantic-models/:id/excel/jobs/:jobId/cancel` | `semantic_models:read` | | 202; 409 `EXCEL_JOB_NOT_RUNNING` |
| `GET /api/semantic-models/:id/excel/jobs/:jobId/file` | `semantic_models:read` | | The workbook; 404 `EXCEL_JOB_NOT_FOUND`; 409 `EXCEL_FILE_NOT_READY` |

The export's file name comes from `semantic-models/export-file-name.ts` with `.xlsx`. A completed export is audited `semantic_model.exported` with `format: 'xlsx'` and counts. 429 has the code `RATE_LIMITED` and `details.retryAfterSeconds`. A download is sent with `Cache-Control: no-store`.

**Check and import** (`semantic-model-excel-import.service.ts`). The check completes also when it finds problems (`valid: false`). The import repeats the check on the stored file and ends `version_stale` when the model changed, `import_refused` when a row or the document has a problem. It is allowed while a generation run of the model is live, as a YAML or JSON import is. Problem codes besides those of §4: `FROM_ANOTHER_MODEL`, `ALREADY_IN_MODEL`, `SCHEMA_INVALID`, `MODEL_INVALID`, the query codes of an import and `SOURCE_CHECK_INCONCLUSIVE` or the other source warnings of a dry run.

The parts both subjects share are in `excel-jobs/`: the steps of an export and the blank template (`excel-export.ts`), the download (`workbook-download.ts`), the answers' schemas (`excel-jobs.responses.ts`), the `?kind=` query and the rate limit.

### A new model from a workbook

All five need the person's session or token; the check and the import need `semantic_models:write` **and** `connections:read`, the job routes `semantic_models:read`.

| Route | Body | Answer |
|---|---|---|
| `POST /api/semantic-models/excel/check` | multipart: `file` (or `checkJobId` of your earlier completed check in its place, never both), `name`, `sourceMap?` and `defaultSource?` as JSON text | 202; 400; 404 job or connection; 409 `SEMANTIC_MODEL_NAME_TAKEN`, `CHECK_NOT_COMPLETED`, `EXCEL_JOB_RUNNING`; 413; 422 `SOURCE_NOT_DISCOVERABLE`; 429 over 10 per user per minute |
| `POST /api/semantic-models/excel/import` | `{ checkJobId, name?, sourceMap?, defaultSource? }`; what is left out is as the check was asked | 202; 404 `EXCEL_JOB_NOT_FOUND`; 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `SEMANTIC_MODEL_NAME_TAKEN`, `EXCEL_JOB_RUNNING`; 422; 429 |
| `GET /api/semantic-models/excel/jobs/latest`, `GET .../jobs/:jobId`, `POST .../jobs/:jobId/cancel` | | As for a model; they also find the job after its model was created |

The rows are laid over an empty document (`excel/model-from-rows.ts`); the model's name comes from the request (name, description and instructions of a model are not in the file). Knecta IDs are ignored: every row is new. Sources are resolved as for a YAML or JSON file (`ModelFromFileService.createFromRead`, `sourceMap`, `defaultSource`), with the same checks, history (`recordModelCreated`, with the file name) and audit `semantic_model.created_from_file` with `format: 'xlsx'`. Only the controller passes that call to the job (`semantic-model-excel-new-model.service.ts` receives it): a new model from a file is a person's action.

- **Sources not yet chosen** are no failure: the check completes with `valid: false` and `unmapped: [{ key, datasets, databases }]`. `key` is the name to map (the `Source key` of the rows, or the database of their `Source`); `""` stands for datasets that name neither, which `defaultSource` takes. A second check takes `checkJobId`, so nobody uploads twice. A source that covers several databases and is mapped to one is reported as `severalDatabases` and the problem `SOURCE_SEVERAL_DATABASES`.
- **Document problems come first.** While the document fails its checks (Ossie schema, Knecta rules), sources are not resolved, and the report has no `unmapped`.
- A name taken is 409 at the check and at the import; taken while a job runs, the job ends `import_refused`.
- The report's `choices` keeps `{ name, sourceMap?, defaultSource? }`; the import starts from it.
- Only the listing that exists today touches a data source; connections are never guessed.
- A cancelled or failed import leaves no model. The job row gets `semantic_model_id` in the transaction that creates the model, and the job view has `semanticModelId`.
- The `Source key` column holds one value, so a query dataset over several connections (from an exported workbook) keeps one of its sources only.

### Ontologies

In `business-ontology.controller.ts`, tag "Business import and export". The template route is a static path, in a small controller of its own in the same file (`OntologyExcelTemplateController`), because the business controller is under `:id`.

| Route | Permission | Body | Answer |
|---|---|---|---|
| `GET /api/ontologies/excel/template` | `ontologies:read` | | Attachment `knecta-ontology-template.xlsx` |
| `POST /api/ontologies/:id/business/excel/export` | `ontologies:read` | | 202; 404; 409 `BUSINESS_MODEL_EMPTY`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`; 429 as for a model |
| `POST /api/ontologies/:id/business/excel/check` | `ontologies:write` | multipart: `file`, `mode` | 202; 400, 413 as for a model; 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING` |
| `POST /api/ontologies/:id/business/excel/import` | `ontologies:write` | `{ checkJobId, acceptOutdated?, dataLinks? }` | 202; 404 `EXCEL_JOB_NOT_FOUND`; 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `LAYER_VERSION_STALE`, `WORKBOOK_OUTDATED`, `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `EXCEL_JOB_RUNNING` |
| `GET /api/ontologies/:id/business/excel/jobs/latest`, `GET .../jobs/:jobId`, `POST .../jobs/:jobId/cancel`, `GET .../jobs/:jobId/file` | `ontologies:read` | | As for a model |

The export's file name is the ontology's, as for its Ossie export (`fileStem`), with `.xlsx`. A completed export is audited `ontology.business_exported` with ids, format and counts. An ontology without concepts takes a filled template: every row is new.

### YAML and JSON documents as jobs (OSL.8, #1511)

The same jobs, in `excel_jobs` with `format: 'document'` (`xlsx` for workbooks); the routes of one format do not find the jobs of another, and the limits (one running job per person and subject, 2 per person) count all formats. Both files are packed into `excel_job_contents.file` (`excel-jobs/packed-files.ts`) and parsed in a forked process (`common/structured-files/`: 60 s, bounded heap, at most 3,000,000 values). The check and the import run the code of `POST business/import` (`ontologies/business/document/`); the report is that of a workbook, with `sheet`, `row` and `column` of a problem null. The job kinds are `document_check` and `document_import`.

| Route | Permission | Body | Answer |
|---|---|---|---|
| `POST /api/ontologies/:id/business/document/check` | `ontologies:write` | multipart: `file` (.yaml, .yml, .json), `mappingFile?`, `mode?`; 10 MB in all | 202; 400; 413; 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`; 429 |
| `POST /api/ontologies/:id/business/document/import` | `ontologies:write` | `{ checkJobId, dataLinks?, acceptOutdated? }` | 202; as the workbook import |
| `GET .../business/document/jobs/latest?kind=`, `GET .../jobs/:jobId`, `POST .../jobs/:jobId/cancel` | `ontologies:read` | | as for a workbook |

`GET /api/jobs/mine` links them with `?document=<jobId>`.

### YAML and JSON documents of a semantic model (OSL.14, #1536)

The same jobs and format (`format: 'document'`), one file in `excel_job_contents.file`, parsed in the forked process (`.yaml` with the core schema, so a date-like text stays a text; `.json` strictly). Code: `semantic-models/document/`. The check and the import call `SemanticModelInterchangeService.importDocument` and, for a new model, `ModelFromFileService.createFromRead`, as `POST :id/import` and `POST import` do, with hooks for the steps, the progress and the stop. So the rules, the stored model, history and audit (`format` `yaml` or `json`) are those of the routes: added and changed elements go back to review. A job takes a document of at most 1,500,000 values (a request 200,000).

| Route | Permission | Body | Answer |
|---|---|---|---|
| `POST /api/semantic-models/:id/document/check` | `semantic_models:write`, level `edit` | multipart: `file` (.yaml, .yml, .json; 10 MB), `mode?`, `sourceMap?` (JSON text) | 202; 400; 404; 409 `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`; 413; 429 |
| `POST /api/semantic-models/:id/document/import` | the same | `{ checkJobId, acceptOutdated? }` | 202; the refusals of `excel/import` |
| `GET .../:id/document/jobs/latest?kind=`, `GET .../jobs/:jobId`, `POST .../jobs/:jobId/cancel` | `semantic_models:read`, level `use` | | as for a workbook |
| `POST /api/semantic-models/document/check` | `semantic_models:write`, `connections:read` | multipart: `name`, `file` or `checkJobId`, `sourceMap?`, `defaultSource?` | 202; as `excel/check` |
| `POST /api/semantic-models/document/import` | the same | `{ checkJobId, name?, sourceMap?, defaultSource? }` | 202; as `excel/import` of a new model |
| `GET .../document/jobs/latest?kind=`, `GET .../jobs/:jobId`, `POST .../jobs/:jobId/cancel` | `semantic_models:read` | | the caller's own jobs of new models |

- **Report**: that of a workbook, with `kind: 'semantic_model'`, `outdated: null`, `file` `{ name, exportedAt: null, version: null, sameSubject: false, rows: datasets }`. `changes` are the diff of the import with `title`, the workbook's `sheet` and column names in `fields` (`Other details` when nothing a sheet shows differs) and `row: null`. `problems` are its problems and warnings with `sheet`, `row`, `column` null and also `source`, `pointer`, `element`. It adds `specVersion`, `lossy`, `fixedIssues`, `modelChanged`, `documentChanged`; `modelSourceMap` (the check's `sourceMap`, which the import uses); `unmapped` when a dataset has no source (existing model: map each `key` to a source key of the model in `sourceMap` and check again; datasets listed under `""` name no database, and `sourceMap` cannot place them, so the file has to say which source they read).
- **Not refused but reported** by a check (`valid: false`): `IMPORT_SOURCE_UNMAPPED`, `SOURCE_SEVERAL_DATABASES`, `OSSIE_VERSION_UNSUPPORTED`, `CONNECTION_ACCESS_REQUIRED` and every document problem.
- **A connection that does not answer** a table listing within 3 minutes ends the job `source_unavailable`; its report names it in `unavailable: [{ connectionId, connectionName }]`. A listing that fails at once is, as in the routes, `inconclusive`.
- **Stop**: any time before `save`, also while a table listing waits.

### The report of a check

```ts
{
  kind: 'semantic_model' | 'ontology', mode, valid,
  file: { name, exportedAt, version, sameSubject, rows },
  outdated: {
    fileVersion, currentVersion,
    changedBy: { displayName: string | null, at: string }[],
    changedByTotal: number,
    marked: boolean,
  } | null,
  counts: Record<Kind, { added, changed, renamed, removed, unchanged }>,
  changes: RowChange[], changesTotal,     // at most 500
  problems: RowProblem[], problemsTotal,  // at most 500, errors first
  sources,                                // semantic model: as the existing dry run
  impact?: ImportImpact,                  // semantic model, not a new one: what the file takes from ontologies
  // new model only:
  choices: { name, sourceMap?, defaultSource? },
  unmapped?: { key: string, datasets: string[], databases: string[] }[],
  severalDatabases?: { key: string, databases: string[] }[],
  modelSources?, sourceMapping?, databasesChanged?,   // as in a dry run of a new model from a file
}

type RowChange = {
  kind, key, previousKey?,
  change: 'added' | 'changed' | 'renamed' | 'removed',
  fields: string[],              // names of the changed fields, never their texts
  sheet, row: number | null,
  changedSince: boolean,
  followed?: { relationships: number, metrics: number },  // renames
  concept?: string,              // ontology: display name of the row's concept; empty for a domain
  domain?: string | null,        // ontology, added concept: the name of its domain
  description?: string | null,   // ontology, added domain
  valueKind?: string,            // ontology attribute: kind of value as the workbook writes it (`Date`)
  verb?: string,                 // ontology relationship: its verb
};

type RowProblem = {
  severity, code, sheet, row: number | null, column: string | null, message,
  concept?: string,              // ontology, `ALREADY_CONNECTED`: display name of the concept
  conceptKey?: string,           // and its technical name as stored (before a rename of the file)
};
```

`impact` of a semantic model (OSL.9, #1512) is the field a YAML or JSON import answers with ([`SEMANTIC-MODELS.md`](SEMANTIC-MODELS.md#impact-on-the-ontologies-osl9), [shape](../API.md#post-semantic-modelsidimport)): the concepts of ontologies on the model that lose their data, and counts. A workbook knows its renames by the hidden IDs, so a renamed dataset or field is `table_renamed` or `field_renamed` with `renamedTo`, not a removal. It is read as the person who started the job; it is empty when the file has no change or a row that needs fixing, and for Merge, which removes nothing, only a rename can affect a concept. The report of the `import` job repeats it as it was before the write. No ontology is changed. Its names are in the report only, never in the job's steps or counts, logs or audit.

The report of an `import` job also has `modelVersion` (the new version) and `needsReview` (how many new elements wait for a review); its changes are those of the check. Kinds of a semantic model are `dataset`, `field`, `relationship`, `metric` and `domain`. Kinds of an ontology are `domain`, `concept`, `attribute` and `relationship`; `followed` of a renamed concept counts the relationships that name it. An added concept of an ontology has `domain` (the name its domain will have, or null) and an added domain `description` (or null), for the preview. A domain change counts as `changedSince` when the root record changed since the export.

## 9. Limits

| Limit | Value |
|---|---|
| Uploaded file | 10 MB, `.xlsx` |
| Rows | 20,000 per sheet, 60,000 in all |
| Cell | 32,767 characters; longer stored text is cut with `CUT_MARK` |
| All the text read from a file (cells, ids and `_knecta`) | 40,000,000 characters |
| Keys of the `_knecta` sheet | 100 |
| What the parts of the file unpack to, together | 256 MB, in at most 1,000 parts; no iWork (`.iwa`) part |
| Excel jobs one person has running | 2 |
| Reader or writer processes one person holds | 1 per API process; their other job waits |
| "Did you mean" in a check | not for a name over 256 characters; at most 100 different unknown names; at most 50 million units of work per file (cells of the distance table and characters of the names compared), then no more suggestions |
| Writing or reading a workbook | 60 s each, in a forked process with a memory limit, at most two at a time |
| Changes and problems listed in a report | 500 each, with the totals |
| Authors named on an outdated file | 5 |
| Exports, checks, imports | 10 per user per minute |
| Files and reports kept | 24 hours |

A file over the text, `_knecta` or unpacked limits is `workbook_too_large`.

- **Text.** A file can store one long text once and show it in every cell, so a small file can hold hundreds of millions of characters, each copied into the reply of the reader process. The reader counts what it returns and stops at the limit. 40,000,000 characters is over 650 characters on every one of 60,000 rows.
- **Unpacked size.** A `.xlsx` file is a zip archive, and the spreadsheet library unpacks every part into memory that the memory limit of the process does not cover. Before the library sees the file, the reader unpacks each part itself, never past what is left of the limit, so a false declared size changes nothing (`common/excel/zip-sizes.ts`). The check walks the parts as the library does, and refuses as `workbook_unreadable` an archive the two could read differently: one whose two counts of parts differ. It also refuses a part named `*.iwa`: by it the library reads the file as an Apple Numbers file and unpacks that part a second time, past the limit.
- **Knecta ID.** A row of the ontology workbook without a Concept cell is matched by the start of its Knecta ID. The ID is read only as far as the longest ID of the ontology, so a longer text costs no more.

The 1,000,000 character limit of a document import is a limit of reading text and does not apply to a workbook; the limit on the number of values in a document does.

**Proxy.** nginx has its 1 MB default on `/api`, so the three upload routes (`.../excel/check` of a model, of a new model and of an ontology) are listed in the 20 MB location of `infra/nginx/nginx.conf`, as `apps/api/test/architecture/large-body-routes.spec.ts` expects, and are tested through nginx.

**Targets** to measure, with the time in the PR: 5,000 fields export in under 30 s; 3,000 concepts with 10,000 attributes export in under 60 s while the API still answers `GET /api/health/live`; 3,000 changed concepts import in under 120 s. Measured (#1265, 4 shared cores, local PostgreSQL, no Neo4j; 3,000 concepts with one attribute and one relationship each, end to end through the API): check and import of 3,000 new concepts 10 s and 11 s, of 3,000 changed descriptions 9 s and 13 s, of 3,000 renames 13 s and 18 s.

Many edits are composed on one indexed copy of the layer (`LayerDraft`, #1286), so the time of the overlay grows with the number of rows, not with rows times concepts. Measured on the same PostgreSQL test after that change: check and import of 3,000 new concepts 1 s and 2 s, of 3,000 changed descriptions 2 s and 7 s, of 3,000 renames 2 s and 6 s. The overlay alone on 4,000 concepts takes 0.2 to 0.35 s (before: 10 to 19 s).

## 10. What the workbook does not show, and why

Whatever has no column stays as it is when the file is imported over the same item.

| Decision | Why |
|---|---|
| Semantic model: Datasets, Fields, Relationships, Metrics, Domains | What people describe and review |
| Ontology: Domains, Concepts, Attributes, Relationships, in the words of the concept form | Business people never see Ossie |
| Ontology: display names only, no technical names | The form works this way; Knecta makes the technical name |
| Cardinality is information in the model, and not shown in the ontology | In the model it comes from the relationship check, not from a person; the concept form does not show it |
| Data columns of the ontology connect a concept without data only | An existing connection is never replaced by an import (epic [#1226](https://github.com/marinoscar/knecta/issues/1226)) |
| Not shown, always kept: unique keys, sample values, other SQL dialects, metrics scoped to one dataset, extensions; rules, calculated concepts, relationships of three concepts or more, custom value types, flags, annotations | Too technical for a cell, or easy to break there. An edited Expression or Formula is the one exception: it removes the other dialects, with a warning |
| Not in the file: generation context, review status, verified queries | They have their own screens and rules |

**Out of scope:** one file for both kinds; other formats (CSV, online spreadsheets); a live connection from Excel or an add-in; editing a workbook in the browser; mixing an outdated file with newer changes automatically; benchmarks; translated workbooks; the CLI.

## 11. Security

**The reader process.** An uploaded file is untrusted. Workbooks are written and read in a forked process (`common/excel/workbook-process.ts`, `workbook.worker.ts`), never on the API's thread. One process does one question and is then killed. Each has:

- a V8 heap limit (35% of the container's memory, at least 512 MB, at most 4 GB; `common/utils/child-process.ts`);
- 60 seconds, not counting the wait for its turn (at most two such processes at a time per API process, and one for the jobs of one person);
- an environment with `TZ` and `LD_LIBRARY_PATH` only, so no secret of the API's environment;
- no output kept, and on Linux it is the process the kernel ends first when memory runs out.

It is not a sandbox: the process runs as the same user as the API, and its file system and network access are not restricted.

**Checks before and during the read.** The check routes take one file of at most 10 MB, with the extension `.xlsx` and the signature of a zip archive; nginx allows a body of 20 MB on these three routes. The reader measures what the parts unpack to before the spreadsheet library sees the file, and counts rows, characters and `_knecta` keys (§9, added by #1279). A failure is a `workbook_*` code (§7).

**The spreadsheet library.** Workbooks are read with `xlsx` (SheetJS) 0.18.5, the version installed from the npm registry. It has two published advisories: [CVE-2023-30533](https://nvd.nist.gov/vuln/detail/CVE-2023-30533) (prototype pollution when reading a crafted file) and [CVE-2024-22363](https://nvd.nist.gov/vuln/detail/CVE-2024-22363) (regular expression denial of service). Neither is fixed here. They are contained, not removed, for workbooks: the library parses an uploaded workbook only in the reader process, so a polluted prototype ends with that process and a slow expression ends at the 60 second limit.

**Files made to harm** (`common/excel/__tests__/hostile-workbooks.spec.ts`, tests of the reader):

| File | Result |
|---|---|
| A zip bomb, also one that declares false sizes | `workbook_too_large` |
| A header of 1 MB | `workbook_too_large` |
| A macro workbook renamed to `.xlsx` | Read as cells; no macro is run |
| A formula, also a link to another workbook | Its stored result, as text; nothing is worked out or fetched |
| A sheet named `__proto__` | Ignored |

**Formulas.** Stored text is always written as a string cell, so a value starting with `=`, `+`, `-` or `@` stays text. No formula is built from stored text. On reading, no formula is run. The Check column and formatting of an uploaded file are ignored; the server checks everything again.

**What is logged and audited.** Log lines of the jobs and the reader process hold ids, job kinds, error codes, error classes, exit codes and counts, never the message of an error thrown by the work. The audit events (`semantic_model.exported`, `.imported`, `.created_from_file`, `ontology.business_exported`, `.business_imported`, each with `format: 'xlsx'`) hold ids, the format, codes and counts. Cell text, descriptions, expressions, query text, file names and element names are in no log line, audit row, or job's steps and counts.

**What is stored.** The file, its name and the report of a job hold content, and a report can name the people who changed the subject. They are visible only to the person who started the job, a download is sent with `Cache-Control: no-store`, and an hourly task deletes them once the job ended more than 24 hours ago. The name of an imported file is also kept in the change history of that import, as for a YAML or JSON import.

**Boundaries.** No MCP tool, OAuth code or Data Agent code imports `excel-jobs/` or an `excel/` folder of a subject (the Answers export shares only the cell code of `common/excel/`); only the business controller calls the write of the business layer and passes it into the job. `exceljs` is imported only in `common/excel/`, and two of its dependencies (`uuid`, `unzipper`) are replaced by newer versions through `overrides` in the root `package.json`. Tests: `apps/api/test/architecture/excel-workbooks.spec.ts` and, for a semantic model, `semantic-model-authoring.spec.ts`.
