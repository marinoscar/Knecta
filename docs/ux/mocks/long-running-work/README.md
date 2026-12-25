# Long-running work

Design mocks (dark theme) with invented content, captured at 2x in a headful browser under `xvfb-run`. They show one progress card for every long-running process. The contract is the epic [#812](https://github.com/marinoscar/knecta/issues/812) "Long-running work: one background pattern, one progress card, no network errors"; where a mock and the epic differ, the epic wins (known differences: its section 9). These mocks belong to [#813](https://github.com/marinoscar/knecta/issues/813). The card itself is the one of the ontology deletion mocks ([03-progress-dark](../ontology-delete/03-progress-dark.png)).

| Folder or file | Content |
|---|---|
| `real-app/` | The product's dark screen for each mock, same numbering ("Mock and product" below) |
| `source/build.mjs` | Writes the HTML of every screen and renders it to PNG |

To render the mocks again, run this from the repo root after `npm ci` (`playwright` with a Chromium it can launch must also be resolvable; `npm ci` does not install it):

```bash
xvfb-run -a node docs/ux/mocks/long-running-work/source/build.mjs docs/ux/mocks/long-running-work node_modules/@fontsource
```

## 01-generate-semantic-model-dark

Generating a semantic model: six steps, counts, started by, running time, Stop.

![01-generate-semantic-model-dark](01-generate-semantic-model-dark.png)

## 02-connection-lost-dark

The connection is lost: an amber notice in place of an error; the run keeps working.

![02-connection-lost-dark](02-connection-lost-dark.png)

## 03-stopped-with-retry-dark

A run that stopped: the failed step, what is kept, and "Try again from step 3".

![03-stopped-with-retry-dark](03-stopped-with-retry-dark.png)

## 04-ontology-doctor-dark

A full examination by the Ontology Doctor as six steps.

![04-ontology-doctor-dark](04-ontology-doctor-dark.png)

## 05-data-import-dark

A data import in four steps.

![05-data-import-dark](05-data-import-dark.png)

## 06-delete-semantic-model-dark

Deleting a semantic model in the background.

![06-delete-semantic-model-dark](06-delete-semantic-model-dark.png)

## 07-short-job-in-a-dialog-dark

A short job in a dialog: synonyms for many fields.

![07-short-job-in-a-dialog-dark](07-short-job-in-a-dialog-dark.png)

## 08-list-with-running-work-dark

The compact form on a list.

![08-list-with-running-work-dark](08-list-with-running-work-dark.png)

## 09-optional-work-in-progress-menu-dark

Optional (issue [#830](https://github.com/marinoscar/knecta/issues/830)): a header menu with your running work.

![09-optional-work-in-progress-menu-dark](09-optional-work-in-progress-menu-dark.png)

## 10-data-agent-connection-lost-dark

The Data Agent keeps its own view and gains the notice.

![10-data-agent-connection-lost-dark](10-data-agent-connection-lost-dark.png)

## 11-phone-generate-dark

The card on a phone.

![11-phone-generate-dark](11-phone-generate-dark.png)

---

The step lists of the Ontology Doctor, the data import, the semantic model deletion and the synonyms job are proposals. Each issue of the epic fixes the real steps.

## Mock and product

The files of `real-app/` are the product's dark screens (`scripts/ux-screens/web.mjs`, sample data): 1440 px wide, 1170 px for the phone. In every pair the percentages, counts, names and times are examples. The mocks leave out the step "Relationships across connections".

| Mock | Product | Known difference |
|---|---|---|
| [01](01-generate-semantic-model-dark.png) | [01-generate-semantic-model](real-app/01-generate-semantic-model.png) | The mocks 01, 04, 05 and 11 say that the work goes on "even if Knecta restarts". In the product only deletions do; other work stops and can be started again. The page also shows what the run covers, a warning for tables that failed, and the activity. |
| [02](02-connection-lost-dark.png) | [02-connection-lost](real-app/02-connection-lost.png) | The notice says "This does not stop the run." |
| [03](03-stopped-with-retry-dark.png) | [03-stopped-with-retry](real-app/03-stopped-with-retry.png) | "Start again" in place of "Try again from step 3": a new run keeps the tables, the name and the context, not the finished steps. |
| [04](04-ontology-doctor-dark.png) | [04-ontology-doctor](real-app/04-ontology-doctor.png) | A full examination has ten steps, not six. The card stands on the Doctor tab, above the last diagnosis. |
| [05](05-data-import-dark.png) | [05-data-import](real-app/05-data-import.png) | The page says that the import stops if Knecta restarts, see 01. |
| [06](06-delete-semantic-model-dark.png) | [06-delete-semantic-model](real-app/06-delete-semantic-model.png) | None but the examples. |
| [07](07-short-job-in-a-dialog-dark.png) | [07-short-job-in-a-dialog](real-app/07-short-job-in-a-dialog.png) | The dialog keeps its own title and holds the card. |
| [08](08-list-with-running-work-dark.png) | [08-list-with-running-work](real-app/08-list-with-running-work.png) | The list keeps its columns (connection, database, tables, fields, updated) and adds "See progress" to a live row; the person who started a run stands under its name. |
| [09](09-optional-work-in-progress-menu-dark.png) | [09-optional-work-in-progress-menu](real-app/09-optional-work-in-progress-menu.png) | Built with #830. |
| [10](10-data-agent-connection-lost-dark.png) | [10-data-agent-connection-lost](real-app/10-data-agent-connection-lost.png) | The answer keeps its own view above the notice. |
| [11](11-phone-generate-dark.png) | [11-phone-generate](real-app/11-phone-generate.png) | As 01. |
