# From connection to answer: mocks

The screens of the epic that makes the path **connection → semantic model → ontology → Data Agent** visible, helps a person connect a concept to data, and keeps that link in exported files. One example runs through all of them: the ontology "Supplier management" on the semantic model "Procurement". Every name, number and person is invented.

| Mock | Shows |
|---|---|
| [01](01-new-ontology-from-file-dark.png) | New ontology from a file, and that data needs a semantic model later |
| [02](02-check-the-file-dark.png) | The check of a file for an ontology without a semantic model: concepts are imported, data links are not |
| [03](03-what-is-next-dark.png) | An ontology without a semantic model: four steps to an answer |
| [04](04-choose-semantic-model-dark.png) | Choose the semantic model |
| [05](05-choose-a-table-dark.png), [phone](05-phone-choose-a-table-dark.png) | Choose the table of a concept |
| [05b](05b-table-from-a-query-dark.png), [chosen](05c-table-from-a-query-chosen-dark.png) | A table made from a query, with the label "From a query" in the list, in the preview and on the concept |
| [06](06-no-table-fits-dark.png) | No table fits: three ways on |
| [07](07-add-the-table-dark.png) | Add the missing table to the semantic model, coming from a concept |
| [08](08-rebuild-and-match-dark.png), [after the rebuild](08b-rebuilt-table-found-dark.png) | The semantic model changed: rebuild, then match |
| [09](09-how-it-fits-together-dark.png) | How it fits together, on the ontology page |
| [10](10-flow-on-semantic-model-dark.png) | The same flow in short, on the semantic model page |
| [11](11-concept-and-its-data-dark.png) | A concept and where its data comes from |
| [12](12-ask-a-question-dark.png) | An answer and what it used |
| [13](13-export-dark.png) | Export, with the complete package |
| [14](14-workbook-start-here-dark.png) | The first sheet of the ontology workbook (light, as Excel shows it) |
| [15](15-import-file-of-another-model-dark.png) | A file made for another semantic model |
| [16](16-import-package-dark.png) | Import a complete package |
| [17](17-import-semantic-model-dark.png) | Import a semantic model that affects concepts |
| [18](18-package-export-running-dark.png), [19](19-package-ready-dark.png) | Export of a package in the background: progress, then the file, kept for 24 hours |
| [20](20-check-a-file-running-dark.png) | The check of a YAML or JSON file, in its window. The import and Excel look the same |
| [21](21-package-check-running-dark.png) | The check of a package on the connections a person chose |
| [22](22-package-import-running-dark.png), [phone](22-phone-package-import-running-dark.png) | Import of a package, step by step |
| [23](23-package-import-stopped-dark.png), [24](24-package-import-done-dark.png) | An import that stopped and can be continued, and one that is done |
| [25](25-work-in-progress-dark.png) | The same work in the menu "Work in progress", from any page |

Mocks 18 to 25 use the parts that exist: `StepProgressCard`, `JobStatusCompact`, `ConnectionNotice` and the menu of the header (`docs/UX-DESIGN-SYSTEM.md`, "Long-running work"). Mock 12 shows an idea that was dropped (#1510).

## Regenerate

The pictures are drawn from `source/*.dc.html` by a real, headful browser, with the fonts Inter and JetBrains Mono installed on the machine:

```bash
xvfb-run -a node docs/ux/mocks/from-connection-to-answer/source/capture.mjs
```
