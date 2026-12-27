# Business-first ontology design mocks

Design mocks for [`docs/specs/BUSINESS-FIRST-ONTOLOGY.md`](../../../specs/BUSINESS-FIRST-ONTOLOGY.md): an ontology that starts from the business, before there is a data model. The feature is built (epic [#1226](https://github.com/marinoscar/knecta/issues/1226)); the specification and [the guide](../../../guides/BUSINESS-FIRST-ONTOLOGY.md) show the real screens. These are the design mocks it was built from, not product screenshots, and some details differ. The names, connections and figures are invented sample data.

| Mock | Shows |
|---|---|
| `01-start-from-the-business-dark.png` | New ontology: start from a semantic model or from the business |
| `02-new-concept-dark.png` | The concept form: meaning, other names, attributes, relationships |
| `03-graph-without-data-dark.png` | The business graph with no data connected |
| `04-question-without-data-dark.png` | A question that needs data: what is missing, and what can be answered now |
| `05-data-gaps-dark.png` | The Data gaps tab before data is connected |
| `06-connect-data-dark.png` | Choosing the semantic model |
| `07-confirm-matches-dark.png` | Confirming which table and fields belong to a concept |
| `08-graph-with-data-dark.png` | The graph after connecting, with what is still missing |
| `09-partial-answer-dark.png` | The same question, answered in part |
| `10-data-gaps-after-dark.png` | The Data gaps tab after connecting |
| `11-phone-model-dark.png` | The concept list on a phone |
| `12-phone-question-dark.png` | A question with no data on a phone |
| `13-phone-data-gaps-dark.png` | Data gaps on a phone |

## Regenerate

The source is `source/mocks.html` (one `.frame` per image). Captured at 2x in a headful browser, never headless:

```bash
xvfb-run -a node docs/ux/mocks/business-first-ontology/source/capture.mjs
```

`capture.mjs` needs Playwright on the Node path (`NODE_PATH=$(npm root -g)` when it is installed globally). The fonts come from Google Fonts, so capturing needs network access.
