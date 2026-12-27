# Instructions for AI design mocks

Design mocks for issue [#1223](https://github.com/marinoscar/knecta/issues/1223): an **Instructions for AI** card, first on the Overview tab of a semantic model, that edits the instructions and examples of the model's own Ossie `ai_context`. The feature is built; these are the design mocks, not product screenshots, and the product is right where they differ. The blue border in the mocks only marked what is new. The names, connections and figures are invented sample data.

| Mock | Shows |
|---|---|
| `01-overview-dark.png` | The card for reading, on a desktop |
| `02-editing-dark.png` | Editing: the instructions with their size, examples one per line, Save and Cancel |
| `03-after-saving-dark.png` | After saving: version 8, the ontology is out of date, Rebuild ontology |
| `04-phone-dark.png` | The card for reading, on a phone |
| `05-phone-editing-dark.png` | Editing on a phone |

- The card is not the **Context** button at the top of the page. Context is the generation context, which guides how the model is generated and which the Data Agent never reads ([`docs/specs/SEMANTIC-MODELS.md`](../../../specs/SEMANTIC-MODELS.md), "Generation context").
- The Data Agent reads the instructions and examples from the ontology graph, so a change reaches it after a rebuild.
- Model-level synonyms have no field: the agent does not read them.

## Regenerate

The source is `source/mocks.html` (one `.frame` per image, styles inline, no separate CSS file). An interactive version exists only as a design canvas outside the repository. Captured at 2x in a headful browser, never headless:

```bash
xvfb-run -a node docs/ux/mocks/semantic-model-ai-instructions/source/capture.mjs
```

`capture.mjs` needs Playwright on the Node path (`NODE_PATH=$(npm root -g)` when it is installed globally). The fonts come from Google Fonts, so capturing needs network access.
