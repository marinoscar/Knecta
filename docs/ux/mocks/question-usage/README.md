# Question usage design mocks

Design mocks for epic [#1051](https://github.com/marinoscar/knecta/issues/1051), which adds a **Questions** tab to the Answers page. **The feature is built.** These are the design mocks it was built from, not product screenshots: the product differs in places. Screenshots of the product are in [`docs/ux/screenshots/`](../../screenshots/). The people, questions and figures are invented; the names of metrics, fields and datasets follow the Adventure Works example. The design is described in [`docs/specs/QUESTION-USAGE.md`](../../../specs/QUESTION-USAGE.md).

| Mock | Shows |
|---|---|
| `01-questions-dark.png` | The Questions tab: four figures, what people ask, what is used, why an answer has no complete pattern, and the download |
| `02-questions-never-used-dark.png` | "What is used" with Fields and "Never used" selected, and the note that the list is cut |
| `03-suggestions-dark.png` | Suggested verified queries, with the dismissed list open, above the four figures |
| `04-questions-phone-dark.png` | The Questions tab on a phone, as cards |
| `05-settings-dark.png` | Answers settings with the usage switch, how long usage is kept, and a running "Rebuild usage" |

The suggestions block of `03` is the first block of the tab: it stands above the four figures, which `01`, `02` and `04` start with to stay short. It always covers the last 90 days, whatever period the page shows. Lists are drawn with fewer rows per page than the product has.

No screen shows cost in money.

## Regenerate

The source is `source/mocks.html` (one `.frame` per image) and `source/mocks.css`. Captured at 2x in a headful browser, never headless:

```bash
NODE_PATH=$(npm root -g) xvfb-run -a node docs/ux/mocks/question-usage/source/capture.mjs
```

`capture.mjs` needs Playwright on the Node path.
