# Semantic model authoring: add and edit datasets, relationships and metrics

Design mocks (dark theme) for epic #618. Source HTML (one file per screen, with the shared `mocks.css`, `shared.js`, `rel.js` and `metric.js`) and the capture script are in `source/`. Regenerate the images with `xvfb-run -a node source/capture.mjs` (headful Chromium).

The three editors share one pattern: a status in the header, the tabs **Form** and **YAML**, an AI button, and **Check**, **Save** and **Save and accept** in the footer. An element added by hand starts as "Needs review" and "Not checked"; "Save and accept" is on only after a check that passed on the current draft.

## 01-add-dataset-choice

![01-add-dataset-choice](01-add-dataset-choice.png)

## 02-table-picker

![02-table-picker](02-table-picker.png)

## 03-dataset-editor-form

![03-dataset-editor-form](03-dataset-editor-form.png)

## 04-dataset-editor-yaml

![04-dataset-editor-yaml](04-dataset-editor-yaml.png)

## 05-relationship-editor-passed

![05-relationship-editor-passed](05-relationship-editor-passed.png)

## 06-relationship-editor-failed

![06-relationship-editor-failed](06-relationship-editor-failed.png)

## 07-metric-editor-ai-draft

![07-metric-editor-ai-draft](07-metric-editor-ai-draft.png)

## 08-phone-metric-editor

![08-phone-metric-editor](08-phone-metric-editor.png)

## 09-dataset-editor-relationships

![09-dataset-editor-relationships](09-dataset-editor-relationships.png)
