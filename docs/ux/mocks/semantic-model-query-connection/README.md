# Choosing the connection of a dataset from a query

Design mocks for epic #1322, in the dark and the light theme. **The owner has not approved these mocks yet.** The data and people are invented.

Source HTML and the capture script are in `source/`. The screens reuse `mocks.css`, `shared.js` and `query.js` of [`../semantic-model-query-datasets/source`](../semantic-model-query-datasets/); `theme.css` adds the light theme (tokens of `apps/web/src/theme/brand.ts`). Regenerate the images with `xvfb-run -a node source/capture.mjs` (headful Chromium, never headless).

Build the layout and content the mocks show; the kit and the theme decide the components. The wording of the built screens may differ. Behaviour: [spec](../../../specs/SEMANTIC-MODELS.md#a-query-on-another-connection-1322).

Where the built screens differ:

- The query step's status chip before a test reads **Not checked** (the mocks say "Not tested").
- The source step of a model with several connections adds "To read more than one connection of this model, add the others in the next step."

## 01-source-step

"From a query" asks which connection the query reads. "Another connection" is offered to a person who may read connections.

![01-source-step, dark](01-source-step-dark.png)

![01-source-step, light](01-source-step-light.png)

## 02-query-new-connection

The query step on the additional connection, after a passed test. There is no "+ Connection": the query reads this one connection, which joins the model when the dataset is saved.

![02-query-new-connection, dark](02-query-new-connection-dark.png)

![02-query-new-connection, light](02-query-new-connection-light.png)

## 03-connection-switched

Back, then another connection: the SQL is kept, the test result and the AI conversation are gone, and the query must be tested again.

![03-connection-switched, dark](03-connection-switched-dark.png)

![03-connection-switched, light](03-connection-switched-light.png)

## 04-phone-source-step

The source step on a phone (390 px).

<img src="04-phone-source-step-dark.png" alt="04-phone-source-step, dark" width="390"> <img src="04-phone-source-step-light.png" alt="04-phone-source-step, light" width="390">
