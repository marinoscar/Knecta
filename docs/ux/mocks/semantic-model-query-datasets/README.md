# Datasets from a query

Design mocks (dark theme) for epic #666, approved by the owner. Source HTML (one file per screen, with the shared `mocks.css`, `shared.js` and `query.js`) and the capture script are in `source/`. Regenerate the images with `xvfb-run -a node source/capture.mjs` (headful Chromium, never headless).

The data and people are invented. Build the layout and content the mocks show; the kit and the theme decide the components. Where a mock differs from the [design record](../../../research/datasets-from-a-query.md), the record wins: a column such as `email` is hidden by the default deny patterns (mocks 03 and 05), and a blocked query does not report the login as checked (mock 04).

## 01-add-dataset-choice

"Add dataset" gets a third choice, "From a query".

![01-add-dataset-choice](01-add-dataset-choice.png)

## 02-query-ask-ai

Step 1: ask AI in plain language; the draft lands in the editor.

![02-query-ask-ai](02-query-ask-ai.png)

## 03-query-tested

Step 1: "Test query" shows the first rows, the row count and the time.

![03-query-tested](03-query-tested.png)

## 04-write-blocked

Step 1: an attempt to change data is refused before it reaches the database.

![04-write-blocked](04-write-blocked.png)

## 05-two-connections

Step 1: tables from two connections, each read on its own and joined in DuckDB.

![05-two-connections](05-two-connections.png)

## 06-dataset-editor-form

Step 2: the dataset editor, with the query as Source.

![06-dataset-editor-form](06-dataset-editor-form.png)

## 07-phone-query

Phone (390 px): the query step; "Ask AI" opens as a sheet.

![07-phone-query](07-phone-query.png)
