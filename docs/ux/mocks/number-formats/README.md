# Number format editor design mocks

Design mocks for issue [#1489](https://github.com/marinoscar/knecta/issues/1489) (epic [#1484](https://github.com/marinoscar/knecta/issues/1484)): a **Number format** section in the field and metric editors. They are step 0 of the issue: nothing is built until the owner approves them. These are mocks, not product screenshots. The blue border around the section only marks what is new. All names and figures are invented sample data.

| Mock | Shows |
|---|---|
| `01-metric-editor-dark.png` | The metric editor with the section after the formula: kind **Amount**, 2 decimals, currency USD, and the example |
| `02-field-panel-dark.png` | The field panel of the review screen with the section on **Automatic**, the default |
| `03-percent-dark.png` | The list of kinds, then **Percent** before and after the required choice of how the value is stored |
| `04-phone-dark.png` | 390 px wide: the metric editor scrolled to the section, and the field panel of a percent field (scrolled, with some inputs left out) |

## Decisions in these mocks

- The section is one bordered group titled **Number format**. It is the same component in every editor.
- It sits after the formula in the metric editor, and after the expression (and **Change source column**) in the field panel.
- The select is labelled **Kind**. **Automatic** is the default, stores nothing and says "Knecta chooses from the query and the values."; it shows no example.
- **How the value is stored** is two radio buttons with no default, so both choices can be read without opening a list.
- While the choice is missing, the section says so, the example waits for it, and Save and Save and accept are off.
- **Currency** is optional and reads "No currency" when empty. A currency changes the example to the symbol.
- The examples use fixed sample numbers, not values from the data.
- On a phone the inputs stack in one column; the radio rows and buttons are at least 44 px high.

## Open for the owner

- Are the label **Kind**, the radio buttons and the position of the section right?

## Not mocked

The field form of the dataset editor (the same component), the metric panel of the review screen, the **Unit** and **Number** kinds, an API problem shown at the input, a read-only view, and the history entry ("Amount, 2 decimals, USD").

## Regenerate

The source is `source/mocks.html` (one `.frame` per image, built by the script in the page). Captured at 2x in a headful browser, never headless:

```bash
xvfb-run -a node docs/ux/mocks/number-formats/source/capture.mjs
```

`capture.mjs` needs Playwright on the Node path (`NODE_PATH=$(npm root -g)` when it is installed globally). The fonts come from Google Fonts, so capturing needs network access.
