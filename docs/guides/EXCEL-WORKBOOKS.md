# Excel workbooks

Change a semantic model or an ontology in Excel: export it, edit it, check it, import it. Nothing is saved until you have seen the changes and confirmed them. See [How Knecta fits together](HOW-KNECTA-FITS-TOGETHER.md#files-out-and-back-in-safely) for what each kind of file holds.

## 1. Get a workbook

| You want to | Do this |
|---|---|
| Edit a semantic model or an ontology | Open it, choose **Export**, then **Excel workbook** (on an ontology, the window that opens ends with **Export workbook**), then **Download** |
| Fill in an empty form | Choose **Import** (on an ontology, **Import business model**) and **Download a blank template**. Replace its example rows with yours |
| Make a new semantic model from a workbook | On the list of semantic models, choose **From a file**. Give it a name and say which connection its tables are on |
| Make a new ontology from a workbook | On the list of ontologies, choose **New ontology**, then **From a file** ([below](#a-new-ontology-from-a-workbook)) |
| Fill an empty ontology from a workbook | Open it and choose **Start from Excel** |

Exports, checks and imports run in the background, so you can leave the page, also while a file is being checked. Find the work again under **Work in progress** in the header: the link opens the page and the window where you left it. A file, its report and its result are kept for 24 hours after the work ends, and only you see them. Anyone who may read the item may export it; checking and importing need permission to change it, and a new model also needs permission to read connections.

### A new ontology from a workbook

1. Open **Ontologies**, choose **New ontology**, then **From a file** and **Excel workbook**.
2. No workbook yet? Choose **Download a blank template**, fill it in with your team and save it.
3. Choose the workbook and check the name, then choose **Create and check the file**.
4. Read the preview and choose **Import everything**, or **Not now** to keep the empty ontology and import later.

![New ontology from a file, with a workbook chosen](../ux/screenshots/web-ontology-new-file-desktop-dark.png)

![The preview of a workbook, by domain](../ux/screenshots/web-excel-ontology-first-import-desktop-dark.png)

A new ontology made this way needs no connection and no semantic model. The same choice also takes a YAML or JSON file: see [Business-first ontology](BUSINESS-FIRST-ONTOLOGY.md#from-a-file).

## 2. Edit

Start on the **Start here** sheet. It says what the file is: the name, when it was exported and which version, where the data is (the semantic model and its connections) and, for an ontology, how much of it has data and what is kept in Knecta but not shown in the file.

The rest of this section applies to the other sheets. Each other sheet holds one kind of thing: Tables, Fields, Relationships, Metrics and Domains for a semantic model; Domains, Concepts, Attributes and Relationships for an ontology.

- **Headers:** dark blue must be filled in, grey is optional, orange is information (changes there are ignored).
- **Several values in one cell** are separated with a semicolon (`;`). Put a value that itself holds a semicolon in double quotes.
- **Add** a row right under a table. **Rename** by changing the name on the same row.
- **Clear** an optional cell to remove its value.
- **Check column:** every row says `OK` or what to fix. Knecta does not read it and checks everything again.
- **Leave alone** the sheet names, the header texts, the hidden `Knecta ID` column and the hidden sheets. A new row has no ID. If you copy a row and give it a new name, it becomes a new item.
- **Number format** (Fields and Metrics of a semantic model) says how numbers are shown, for example `Year`, `Code`, `Count`, `Amount; 2 decimals; USD`, `Percent; 1 decimal; 0.125 means 12.5%` or `Unit; 1 decimal; kg`. Pick from the list or type your own; empty means automatic. A file exported before this column existed changes no format.
- A text that ends with `[cut by Knecta: too long for a cell]` was too long for Excel. Leave it as it is, or edit it in Knecta.
- **Ontology domains** have their own **Domains** sheet, one row per domain: **Domain** (at most 60 characters), **Description** (optional, at most 1,000) and **Concepts** (information only). A domain may have no concept.
  - Renaming a domain there renames it on all its concepts; giving it the name of another one merges the two, and the preview warns you.
  - A new name in the Domain cell of a concept also makes a domain.
- **Ontology data columns** (`Data field`, `Data relationship`) only connect a concept that has no data yet. Changing them on a connected concept does nothing. They may stay empty, and must be empty when the ontology has no semantic model.

## 3. Check and import

1. Save as `.xlsx`.
2. Choose **Import** (**Import business model** on an ontology), then **Excel workbook**.
3. Pick the file and **Merge** or **Replace**, then **Check the file**.
4. Read the preview. On an ontology with no concepts yet it shows what will be added, by domain, and the button is **Import everything**. If rows need fixing, each is listed with its sheet and row: fix them in Excel, save, and choose the file again.
5. Choose **Import n changes**. An import that removes something asks you to confirm.

| | Merge (the default) | Replace |
|---|---|---|
| Changed and new rows | Applied | Applied |
| Something with no row in the file | Stays | Removed |
| A whole sheet that is missing | Removes nothing | Removes nothing |

Before you use **Replace**, make sure the file is complete: a row you deleted or lost is removed from Knecta. A main sheet with no rows (Tables or Concepts) never empties anything. On an ontology, Replace also removes a domain that has no row and that no concept in the file names; an emptied Domains sheet removes the domains no concept names. A workbook exported before there was a Domains sheet changes no domain's description and removes none.

**An older file.** If the item changed in Knecta after you exported it, the preview says so, names who changed it, and marks what was changed in both places where it can tell. Importing can put old values back, so tick the box only after reading the changes, or export the current version and edit that.

**After the import** there is one new version in the change history, from which you can restore. In a semantic model, new items wait for review, and a changed join or formula must be checked again.

## A YAML or JSON file of an ontology

The same window takes the ontology as an Ossie file: choose **Import business model**, then **YAML or JSON**. Choose the file, and **Add a data links file** if you have one (10 MB together), then **Merge** or **Replace** and **Check the file**. Nothing is saved until you confirm, and the check goes on if you close the window. To get such a file, use **Export**, then **Separate files**, and choose YAML or JSON for **Ontology** or **Data links**.

**Data links** say which table and column hold a concept's data. They fit only the semantic model they were written for:

| The file | What happens |
|---|---|
| Names the ontology's semantic model | Links that fit are imported; the others are listed |
| Names another one, or none that Knecta knows | You choose **Leave them out** or **Use the ones that fit** |
| Is imported into an ontology without a semantic model | No link is imported. Choose a semantic model, then connect the data: the model your file named is marked |

## Files that name another semantic model

An ontology workbook remembers the semantic model its data columns were written for. When you import it into an ontology that reads another one, Knecta says so before you confirm and asks whether to **Leave them out** (the default) or **Use the ones that fit**. Links that are left out are listed with the concept, the column, the value and the reason. Without a semantic model, no data link is imported. A concept that already has data keeps it.

## Move an ontology elsewhere

**Export**, **Complete package** makes `<ontology>.knecta.zip` with the ontology, its data links and its semantic model. To bring it in, choose **New ontology**, then **From a file**, then **Knecta package**, and say which of your connections each source is. A package always makes a new semantic model and a new ontology; it changes nothing that exists. It holds no data values, passwords or connection settings. A table from a query is imported only where the database names are the same.

![The Export window of an ontology](../ux/screenshots/web-package-export-desktop-dark.png)

![Checking a package before it is imported](../ux/screenshots/web-package-checked-desktop-dark.png)

## What is not in the file

What has no column stays as it is in Knecta, for example unique keys, sample values, metrics that belong to one table, rules, calculated concepts and relationships between three or more concepts. The generation context, review status and verified queries are not in the file either. One exception: editing an **Expression** or **Formula** removes its versions in other SQL dialects, and the preview warns you.

## Limits

A `.xlsx` file of at most 10 MB, 20,000 rows on a sheet and 60,000 in all. At most 2 workbook jobs of yours run at a time, and each of export, check and import can be started at most 10 times a minute.

These workbooks have not yet been tried in Excel itself. If Excel offers to repair a file, or a list or the Check column does not work, please report it.
