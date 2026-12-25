# Long-running work

Design mocks (dark theme) with invented content, captured at 2x in a headful browser under `xvfb-run`. They show one progress card for every long-running process. The contract is the epic [#812](https://github.com/marinoscar/knecta/issues/812) "Long-running work: one background pattern, one progress card, no network errors"; where a mock and the epic differ, the epic wins (known differences: its section 9). These mocks belong to [#813](https://github.com/marinoscar/knecta/issues/813). The card itself is the one of the ontology deletion mocks ([03-progress-dark](../ontology-delete/03-progress-dark.png)).

| Folder or file | Content |
|---|---|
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
