# Ontology deletion

Design mocks (dark theme) with invented content, captured at 2x in a headful browser under `xvfb-run`. Source HTML is in `source/`. The contract is the epic [#744](https://github.com/marinoscar/knecta/issues/744) "Ontology deletion: say what goes, show progress, and finish large deletions safely"; where a mock and the epic differ, the epic wins (known differences: its section 8). These mocks belong to [#745](https://github.com/marinoscar/knecta/issues/745).

The three `00-before-*` images are not mocks. They are screenshots of the product's dialogs as of 2026-12-24 (commit `eaed910`), taken with the fixtures of `scripts/ux-screens/web.mjs`.

| Folder or file | Content |
|---|---|
| `source/Main.dc.html` | Source of all desktop screens and the click-through |
| `source/Confirm.dc.html` | Imports `Main` with a `start` state: the confirmation |
| `source/Progress.dc.html` | Imports `Main` with a `start` state: progress on the ontology page |
| `source/ListDeleting.dc.html` | Imports `Main` with a `start` state: the list during a deletion |
| `source/Failed.dc.html` | Imports `Main` with a `start` state: a stopped deletion |
| `source/Done.dc.html` | Imports `Main` with a `start` state: the deletion is done |
| `source/PhoneConfirm.dc.html` | Stand-alone source of the confirmation on a phone |
| `source/PhoneProgress.dc.html` | Stand-alone source of the progress on a phone |
| `source/capture.mjs` | Renders the mocks to PNG |

To render the mocks again, run this from the repo root after `npm ci`:

```bash
xvfb-run -a node docs/ux/mocks/ontology-delete/source/capture.mjs docs/ux/mocks/ontology-delete/source docs/ux/mocks/ontology-delete node_modules/@fontsource
```

## 00-before-delete-ontology-dark

Today's dialog to delete an ontology (screenshot, not a mock).

![00-before-delete-ontology-dark](00-before-delete-ontology-dark.png)

## 00-before-delete-ontology-phone-dark

Today's dialog to delete an ontology, on a phone (screenshot, not a mock).

![00-before-delete-ontology-phone-dark](00-before-delete-ontology-phone-dark.png)

## 00-before-delete-semantic-model-dark

Today's dialog to delete a semantic model (screenshot, not a mock).

![00-before-delete-semantic-model-dark](00-before-delete-semantic-model-dark.png)

## 01-ontologies-list-dark

The list, where a deletion starts from the red bin.

![01-ontologies-list-dark](01-ontologies-list-dark.png)

## 02-confirm-dark

The confirmation: what is deleted for good, what is not touched, and a field for the name.

![02-confirm-dark](02-confirm-dark.png)

## 03-progress-dark

Progress on the ontology page, in five steps.

![03-progress-dark](03-progress-dark.png)

## 04-list-while-deleting-dark

The list as everyone sees it while the deletion runs.

![04-list-while-deleting-dark](04-list-while-deleting-dark.png)

## 05-stopped-dark

The deletion stopped, with "Continue deleting".

![05-stopped-dark](05-stopped-dark.png)

## 06-done-dark

The ontology is gone and a message confirms it.

![06-done-dark](06-done-dark.png)

## 07-phone-confirm-dark

The confirmation on a phone.

![07-phone-confirm-dark](07-phone-confirm-dark.png)

## 08-phone-progress-dark

Progress on a phone.

![08-phone-progress-dark](08-phone-progress-dark.png)
