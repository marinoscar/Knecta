# Image inventory

The images of the documentation as #831 (epic #812) left them. It lists every Markdown file of the repository, each image it embeds, and the committed screenshots. Variants of one shot (light and dark, desktop and phone) share a row.

**State:** `regenerated` (the screen looks different, so the variants that show it were replaced), `added`, `removed` or `unchanged`. Every shot was taken again and compared by pixels with the committed file. An unchanged one differs at most in dates, clocks, scroll bars or sub-pixel text, so its file stays. Mocks are records and stay as they are.

**Screen changed by #812:** from the shot's name. A `no` that is `regenerated` shows a change that reached `main` earlier.

## Totals

- 126 Markdown files (this one not counted): 56 have a section by document and 70 are listed without images. The sections by document have 546 rows.
- 1968 committed pictures in `docs/ux/screenshots/`, each with a row here.
- #831 left 1211 files: 220 added, 239 regenerated and 752 unchanged; 12 removed. The changes merged from `main` since then (epics #890 and #844, and the sign-in fixes) added 73 files and removed 8. #940 added 4. #958 added 16. #1007 added 18. #976 added 8 (`web-admin-answers*`) and removed 6 (`web-admin-diagnostics*`). #977 added 4 (`web-admin-answer` and `web-admin-answer-saved`). #979 added 2 (`web-admin-answers-insights`). #980 added 8 (`web-admin-answers-settings`, `-shorten`, `-off` and `web-agent-feedback-off`) and removed 2 (`web-admin-agents-diagnostics*`). Their new rows say `no` and `added`. #981 regenerated 97 and added or removed none: the 90 desktop files of Administration, whose rail now says Answers, and 7 phone files of Answers, which now show the tabs Answers, Insights and Settings. The other phone files of Administration show no rail and stay. #1040 regenerated the 98 desktop files of Administration again, for the menu with Answers and Sample data (#1007). #1058 added 4 (`web-admin-answers-questions` and `web-admin-answers-questions-unused`). #1059 added 2 (`web-admin-answers-suggestions`) and regenerated 23 of Answers, whose tab bar now shows Questions or whose tab has new cards. #1083 regenerated 18 files of Answers after the last fixes of epic #1051, and added or removed none. #1172 added 4 (`web-admin-change-history` and `web-admin-change-history-shorten`). #1178 regenerated 21 files used by README and the docs, whose rail now says Change history or whose ontology tab bar now shows History (`web-admin-*` rail pictures, `web-admin-hub`, `web-ontology-detail`, `web-ontology-domains`); older pictures of Administration and of ontology pages still show the earlier rail and tab bar. #1223 added 8 (`web-semantic-model-ai-instructions-*`) and regenerated the 4 of `web-semantic-model-overview-connections`, which now show the Instructions for AI card. #1229 added 18 (`web-ontologies-business-only`, `web-ontology-new*` and `web-ontology-business-only*`). #1235 added 14 (`web-ontology-data-gaps*`, `web-agent-missing-data`, `web-agent-partial-answer` and `web-shared-missing-data`) and regenerated the 2 of `web-ontology-business-only`, whose banner links to Data gaps. #1237 (journey) added 5 (`web-ontology-connected-graph`, `-gaps` and `-history`) and regenerated 17 (`web-ontology-business-only*`, `web-ontology-data-gaps*`, `web-ontology-connected`, `web-ontology-concept-form` and `web-ontology-connect-data`), whose page header or Data gaps tab now shows Connect data. #1253 regenerated 73 pictures of ontology pages that documents embed, whose tab bar, header or toolbar now shows Data gaps, Connect data or New concept, and the concept form on a business-only ontology; it added and removed none. Later changes merged from `main` added 108 more. Epic #1334 (semantic context and evidence) added 40 with #1337 and #1340. #1351, which closes it, took the 812 pictures of every screen the epic changed: it added 167 (`web-semantic-model-context-card*`, `-context-impact*`, `-review-*`, `-*-source`, `-run-report-blocks`, `-wizard-tables-*`, `-wizard-query-history*`, `web-connection-query-history` and others), regenerated 343, left 302 as they were and removed the 54 of the former table step of the wizard. #1394 added 25 (`web-ask-*`, `web-agent-long-names`, `-model-list`, `-model-removed`, `-options` and `web-settings-ai-model`) and regenerated 192 that show the question box, an answer's model or the AI model card. #1395 added 4 (`web-benchmarks-new-models` and `-unknown-price`) and regenerated 19 of benchmarks, AI usage and Insights, which now name registered models. #1392 added 2 (`web-admin-llm-model-access`) and regenerated 8 (`web-admin-llm-providers` and `web-admin-llm-model-default`), which now say Admins only and show the action for who can use a model. #1384 added 22 (`web-access-groups`, `-new-group`, `-delete-group`, `-review`, `-review-manage`, `-change-owner` and `-connections-switch`) and regenerated 119: the desktop files of Administration, whose rail now has Groups and Access review, and the 2 phone files of `web-admin-hub`. With models in Access review, #1392 regenerated 66 more and added none: `web-access-review` (4), which now lists AI models, 8 of Groups, whose description names them, and 54 of LLM providers, agent configuration, AI usage, Insights, the hub and benchmarks, which now show both the rail with Groups and Access review and the registered models. #1385 added 16 (`web-access-home-viewer`, `-nothing-shared`, `-not-found` and `-chat-removed`). With models in the question box, #1392 regenerated 8 of them and added none: `web-access-home-viewer`, which now shows the model picker, and `web-access-chat-removed`, whose answer now names its model. With the access epic finished, #1392 regenerated 4 more and added none: `web-admin-llm-model-access`, whose avatars now have the brand colour, and the desktop files of `web-access-new-group`, whose page behind the dialog now names AI models. #1486 added 2 (`web-agent-answer-numbers`) and regenerated 14: `web-agent-answer-card-table` (the 2 desktop files) and `web-agent-streaming` (12), whose numbers are now written in their column's format. #1487 added 14 (`web-agent-chart-*`). #1489 added 7 (`web-semantic-model-number-format-*`), for the Number format section of the editors. #1536 added 16 (`web-semantic-model-import-checking`, `-pick`, `-problems` and `web-semantic-model-imported`) and regenerated the pictures of the import of a semantic model and of a new model from a file.

## Images by document

### docs/guides/AI-MODELS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-llm-model-add` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-model-default` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-model-steps` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-providers` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-agent-model-removed` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ask-models` | screenshot (ux-screens) | desktop dark | no | added |
| `web-benchmarks-new-models` | screenshot (ux-screens) | desktop dark | no | added |
| `web-settings-ai-model` | screenshot (ux-screens) | desktop dark | no | added |

### docs/guides/AI-USAGE.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-ai-usage` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-token-budgets` | screenshot (ux-screens) | desktop dark | no | added |
| `web-chat-budget-reached` | screenshot (ux-screens) | desktop dark | no | added |

### docs/guides/CHANGE-HISTORY.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-change-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-history-deleted` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-element-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-restore-element` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-restore-whole` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-restored` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-version` | screenshot (ux-screens) | desktop dark | no | added |

### docs/guides/EXCEL-WORKBOOKS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-excel-ontology-first-import` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-new-file` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/CHANGE-HISTORY.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-change-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-history-deleted` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-element-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-restore-element` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-restore-whole` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-restored` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-version` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/QUESTION-USAGE.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-answers-questions` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-admin-answers-questions-unused` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-settings` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-suggestions` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/TIME-ZONES.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-ontology-doctor` | screenshot (ux-screens) | desktop dark | no | added |
| `web-list-time-tooltip` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-doctor-schedule` | screenshot (ux-screens) | desktop dark | no | added |
| `web-settings-profile` | screenshot (ux-screens) | desktop dark | no | added |
| `web-settings-profile-saved` | screenshot (ux-screens) | phone dark | no | added |

### README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `knecta-app-icon-512` in `docs/brand/` | other | one | - | unchanged |
| `knecta-banner` in `docs/brand/` | other | dark | - | unchanged |
| `cli-menu` | screenshot (ux-screens) | one | no | unchanged |
| `web-access-review` | screenshot (ux-screens) | desktop dark | no | added |
| `web-access-share-ontology` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answer` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-insights` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-providers` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-users` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-agent-activity-log` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-agent-answer-card` | screenshot (ux-screens) | desktop dark, phone dark | yes | unchanged |
| `web-agent-cross-connection-evidence` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-agent-evidence` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-agent-research-report` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-agent-research-running` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-ask-models` | screenshot (ux-screens) | desktop dark | no | added |
| `web-benchmarks-compare` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-benchmarks-detail` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-home` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-login-password` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-oauth-consent` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-build-running` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-concept` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-domains` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-add-dataset-tables` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-tested` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-relationships` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `CI badge` | other (status badge on another site) | one | - | unchanged |
| `web-ontology-connected-graph` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-data-gaps` | screenshot (ux-screens) | desktop dark | no | added |
| `web-agent-missing-data` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-concept-form` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connect-concepts` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-ai-usage` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-questions` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-suggestions` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-ontology-doctor` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-token-budgets` | screenshot (ux-screens) | desktop dark | no | added |
| `web-chat-budget-reached` | screenshot (ux-screens) | desktop dark | no | added |
| `web-list-time-tooltip` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-version` | screenshot (ux-screens) | desktop dark | no | added |
| `web-settings-ai-usage` | screenshot (ux-screens) | desktop dark | no | added |
| `web-settings-profile` | screenshot (ux-screens) | desktop dark | no | added |

### docs/ARCHITECTURE.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-agent-answered` | screenshot (ux-screens) | desktop dark | yes | regenerated |

### docs/DEVICE-AUTH.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-device-activate` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |

### docs/MCP-CLIENTS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-ai-clients` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-oauth-consent` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-settings-connected-apps` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/ONTOLOGY-EXPERIENCE.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-ontologies-building` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontologies-deleting` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-browse` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-browse-assign` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-build-failed` | screenshot (ux-screens) | phone dark | yes | unchanged |
| `web-ontology-build-no-search` | screenshot (ux-screens) | desktop dark, phone dark | yes | unchanged |
| `web-ontology-build-partial` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-build-report` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-build-retrying` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-build-running` | screenshot (ux-screens) | desktop dark, phone dark | yes | unchanged |
| `web-ontology-business-only-empty` | screenshot (ux-screens) | phone dark | no | added |
| `web-ontology-business-only-mapping` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-business-only` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-business` | screenshot (ux-screens) | phone dark | no | unchanged |
| `web-ontology-data-gaps` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-concept` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-concept-data` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-concept-download` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-concept-unconnected` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-concept-yaml` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-concept-yaml-edit` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-connect-concepts` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-connect-data` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-connected` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-delete-confirm` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-delete-running` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-delete-stopped` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-detail` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-doctor` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-domains` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-domains-menu` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-domains-suggest` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-download-png` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-download-png-large` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-explore-search` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-glossary` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-mapping` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-overview` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-physical` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-physical-fields` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-physical-large` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-physical-large-dataset` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-physical-large-fields` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-physical-large-search` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-concept-form` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-concept-form-edit` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-concept-form-relationships` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-concept-form-saved` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-history-deleted` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-new-file` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-new-yaml` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-readable-links` | screenshot (ux-screens) | desktop dark, phone dark | no | added |

### docs/SECURITY-ARCHITECTURE.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-authentication` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-admin-users` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-settings-security` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/SERVICE-ACCESS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-login-password` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/TESTING.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-benchmarks-list` | screenshot (ux-screens) | desktop dark | yes | regenerated |

### docs/UX-DESIGN-SYSTEM.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `cli-connection-box` | screenshot (ux-screens) | one | no | unchanged |
| `cli-help` | screenshot (ux-screens) | one | no | unchanged |
| `cli-menu` | screenshot (ux-screens) | one | no | unchanged |
| `cli-menu-narrow` | screenshot (ux-screens) | one | no | unchanged |
| `cli-output` | screenshot (ux-screens) | one | no | regenerated |
| `web-admin-about` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-admin-ai-clients` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-admin-answers` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-authentication` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-admin-change-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-hub` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-admin-llm-model-steps` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-providers` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-admin-users` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-agent` | screenshot (ux-screens) | desktop dark, phone dark, w360 dark | no | unchanged |
| `web-agent-activity-done` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-agent-activity-line` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-agent-activity-log` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-agent-activity-research` | screenshot (ux-screens) | desktop dark, phone dark | yes | unchanged |
| `web-agent-activity-slow` | screenshot (ux-screens) | phone dark | yes | unchanged |
| `web-agent-answer-numbers` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-chart-line` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-chart-bar` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-chart-bar-horizontal` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-chart-bar-percent` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-chart-pie` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-chart-scatter` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-chart-table` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-answer-card` | screenshot (ux-screens) | desktop dark, phone dark | yes | unchanged |
| `web-agent-answer-card-table` | screenshot (ux-screens) | desktop dark, phone dark | yes | regenerated |
| `web-agent-cross-connection` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-agent-model-removed` | screenshot (ux-screens) | desktop dark | no | added |
| `web-agent-more-menu` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-agent-streaming` | screenshot (ux-screens) | desktop dark, w360 dark | yes | unchanged |
| `web-ask-deep-research` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ask-long-names` | screenshot (ux-screens) | w360 dark | no | added |
| `web-ask-models` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ask-one-model` | screenshot (ux-screens) | phone dark | no | added |
| `web-ask-options` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-benchmarks-detail` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-benchmarks-list` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-chats` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-confirm-dialog` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-connections-linked` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-data-imports` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-home` | screenshot (ux-screens) | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-home-first-run` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-login-password` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-oauth-consent` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontologies` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-build-running` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-delete-confirm` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-delete-running` | screenshot (ux-screens) | phone dark | yes | unchanged |
| `web-ontology-delete-stopped` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-detail` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-doctor` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-acknowledge` | screenshot (ux-screens) | phone dark | no | unchanged |
| `web-ontology-doctor-acknowledged` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-export` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-finding` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-history` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-ontology-doctor-remap` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-schedule` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-ontology-highlight` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-mapping` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-physical` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-phone-more-sheet` | screenshot (ux-screens) | phone dark | no | unchanged |
| `web-rail-collapsed` | screenshot (ux-screens) | tablet dark | yes | regenerated |
| `web-semantic-model-detail` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-in-use` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-metrics` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-metrics-list` | screenshot (ux-screens) | phone dark | no | regenerated |
| `web-semantic-model-number-format-metric` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-query-dataset-tested` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-run-connection-lost` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-semantic-model-run-running` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-semantic-model-run-stopped` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-semantic-models` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-semantic-models-empty` | screenshot (ux-screens) | desktop dark | no | added |
| `web-settings-appearance` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-settings-connected-apps` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-settings-hub` | screenshot (ux-screens) | desktop dark, phone dark | no | unchanged |
| `web-settings-security` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-user-menu` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-work-in-progress` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-admin-sample-data-not-installed` | screenshot (ux-screens) | desktop dark | no | added |
| `web-agent-missing-data` | screenshot (ux-screens) | phone dark | no | added |
| `web-agent-partial-answer` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-new-business` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-admin-ai-usage` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-ai-usage-person` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answer` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-questions` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-questions-unused` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-settings` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers-suggestions` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-history-changed` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-history-deleted` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-history-restore` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-history-restored` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-compare` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-element-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-element-history-compare` | screenshot (ux-screens) | phone dark | no | added |
| `web-semantic-model-history` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-semantic-model-history-filters` | screenshot (ux-screens) | phone dark | no | added |
| `web-semantic-model-restore-element` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-semantic-model-restore-refused` | screenshot (ux-screens) | phone dark | no | added |
| `web-semantic-model-restore-whole` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-restored-validated` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-version` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-settings-ai-usage` | screenshot (ux-screens) | desktop dark | no | added |

### docs/brand/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `knecta-banner` in `docs/brand/` | other | dark | - | unchanged |

### docs/guides/ACCESS-CONTROL.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-access-groups` | screenshot (ux-screens) | desktop dark | no | added |
| `web-access-review` | screenshot (ux-screens) | desktop dark | no | added |
| `web-access-share-ontology` | screenshot (ux-screens) | desktop dark | no | added |

### docs/guides/BUSINESS-FIRST-ONTOLOGY.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-agent-missing-data` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-partial-answer` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-business-only-graph` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-business-only` | screenshot (ux-screens) | phone dark | no | added |
| `web-ontology-concept-form` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connect-concepts` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-connect-data` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connected-gaps` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connected-graph` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connected-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-data-gaps` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-new-business` | screenshot (ux-screens) | desktop dark | no | added |
| `web-domains-add` | screenshot (ux-screens) | desktop dark | no | added |
| `web-domains-edit` | screenshot (ux-screens) | desktop dark | no | added |
| `web-domains-empty-ontology` | screenshot (ux-screens) | desktop dark | no | added |
| `web-domains-list` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-excel-ontology-first-import` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-new-file` | screenshot (ux-screens) | desktop dark, phone dark | no | added |

### docs/guides/ONTOLOGY-DOCTOR.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-ontology-doctor` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-acknowledged` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-export` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-finding` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-history` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-doctor-query-dataset-input-type` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-remap` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-running-full` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-ontology-doctor-schedule` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/guides/PASSWORD-SIGN-IN.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-add-user-password` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-admin-authentication` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-login-locked` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-login-password-only` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/guides/SEMANTIC-MODEL-AUTHORING.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-agent-query-dataset` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-agent-query-dataset-refusal` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-query-dataset-input-type` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-query-dataset-table-removed` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-query-datasets` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-semantic-model-add-dataset-connection` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-add-dataset-relationships` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-add-dataset-tables` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-edit-dataset-rename` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-semantic-model-metric-editor` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-ask-ai` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-blocked` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-choice` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-connections` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-connections-too-large` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-connections-type-not-supported` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-dataset` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-drift` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-empty` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-failed` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-stored` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-tested` | screenshot (ux-screens) | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-relationship-editor-failed` | screenshot (ux-screens) | desktop dark | no | regenerated |

### docs/guides/SEMANTIC-MODEL-REVIEW.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-semantic-model-accept-all` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-accept-all-dataset` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-bulk-synonyms` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-semantic-model-context` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-context-edit` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-dataset-connection` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-drift-connections` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-import-connections` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-import-connections-checked` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-regenerate-context` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-regeneration-status` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-semantic-model-relationships-across` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-reopen` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-suggest-description` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-suggest-synonyms` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-synonyms-banner` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-semantic-model-wizard-context` | screenshot (ux-screens) | desktop dark | yes | regenerated |

### docs/guides/SEMANTIC-MODELS-ACROSS-CONNECTIONS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-agent-connection-refusal` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-agent-cross-connection` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-semantic-model-relationships-across` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-run-connections` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-semantic-model-wizard-context` | screenshot (ux-screens) | desktop dark | yes | regenerated |

### docs/research/data-agent-deep-research.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-standard-answer` in `docs/ux/mocks/data-agent/` | mock | dark | - | unchanged |
| `02-deep-research-running` in `docs/ux/mocks/data-agent/` | mock | dark | - | unchanged |
| `03-research-report` in `docs/ux/mocks/data-agent/` | mock | dark | - | unchanged |
| `04-standard-answer` in `docs/ux/mocks/data-agent/` | mock | phone dark | - | unchanged |

### docs/research/ontology-doctor.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-diagnosis` in `docs/ux/mocks/ontology-doctor/` | mock | desktop dark | - | unchanged |
| `02-finding-impact-treatment` in `docs/ux/mocks/ontology-doctor/` | mock | desktop dark | - | unchanged |
| `03-history-schedule-export` in `docs/ux/mocks/ontology-doctor/` | mock | desktop dark | - | unchanged |
| `04-diagnosis` in `docs/ux/mocks/ontology-doctor/` | mock | phone dark | - | unchanged |

### docs/research/semantic-model-quality.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-metrics-review` in `docs/semantic-models/screens/` | mock | one | - | unchanged |
| `02-dataset-field-editor` in `docs/semantic-models/screens/` | mock | one | - | unchanged |
| `03-relationships-evidence` in `docs/semantic-models/screens/` | mock | one | - | unchanged |
| `04-run-report` in `docs/semantic-models/screens/` | mock | one | - | unchanged |
| `05-domains-suggestions` in `docs/semantic-models/screens/` | mock | one | - | unchanged |
| `web-semantic-model-domains` | screenshot (ux-screens) | desktop dark | no | regenerated |

### docs/specs/AI-USAGE.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-ai-usage` in `docs/ux/mocks/ai-usage/` | mock | dark | - | added |
| `02-ai-usage-export` in `docs/ux/mocks/ai-usage/` | mock | dark | - | added |
| `03-ai-usage-person` in `docs/ux/mocks/ai-usage/` | mock | dark | - | added |
| `04-users-daily-cap` in `docs/ux/mocks/ai-usage/` | mock | dark | - | added |
| `05-token-budgets` in `docs/ux/mocks/ai-usage/` | mock | dark | - | added |
| `06-my-ai-usage` in `docs/ux/mocks/ai-usage/` | mock | dark | - | added |
| `07-reaching-the-cap` in `docs/ux/mocks/ai-usage/` | mock | dark | - | added |
| `web-admin-ai-usage` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-ai-usage-export` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-ai-usage-person` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-token-budgets` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-users-token-cap` | screenshot (ux-screens) | desktop dark | no | added |
| `web-chat-budget-reached` | screenshot (ux-screens) | desktop dark | no | added |
| `web-chat-budget-warning` | screenshot (ux-screens) | desktop dark | no | added |
| `web-home-budget-reached` | screenshot (ux-screens) | desktop dark | no | added |
| `web-settings-ai-usage` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/ANSWERS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-answer` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answer-saved` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-answers` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-admin-answers-insights` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-admin-answers-settings` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/AZURE-AD-AUTH.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-login-password` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/specs/BENCHMARKS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-benchmarks-compare` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-benchmarks-detail` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-benchmarks-list` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-benchmarks-new` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-benchmarks-new-models` | screenshot (ux-screens) | desktop dark | no | added |
| `web-benchmarks-new-unknown-price` | screenshot (ux-screens) | desktop dark | no | added |
| `web-benchmarks-suite` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-benchmarks-suite-uninstalling` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-benchmarks-trial` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontologies-deleting` | screenshot (ux-screens) | desktop dark | yes | unchanged |

### docs/specs/BUSINESS-FIRST-ONTOLOGY.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-agent-missing-data` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-agent-partial-answer` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-business-only` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-business-only-graph` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-concept-form` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connect-concepts` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connect-data` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connected-gaps` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connected-graph` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-connected-history` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-data-gaps` | screenshot (ux-screens) | desktop dark, phone dark | no | added |
| `web-ontology-new-business` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/CLOUD-STORAGE-CONNECTIONS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-semantic-model-wizard-tables` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-semantic-model-wizard-sources` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/DATABASE-CONNECTIONS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-connections-linked` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/specs/DATA_AGENT.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-answers` | screenshot (ux-screens) | desktop dark | no | added |
| `web-agent-activity-log` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-agent-answer-card` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-agent-answered` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-agent-cross-connection` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-agent-evidence` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-agent-query-dataset` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/specs/DATA_AGENT_CHARTS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-agent-answer-card` | screenshot (ux-screens) | desktop dark | yes | unchanged |

### docs/specs/DATA_AGENT_RESEARCH.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-deep-research` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-agent-research-report` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-agent-research-running` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-agent-research-toggle` | screenshot (ux-screens) | desktop dark | no | regenerated |

### docs/specs/DATA_IMPORT.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-data-import-running` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-data-imports` | screenshot (ux-screens) | desktop dark | yes | added |

### docs/specs/LLM-PROVIDERS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-llm-model-add` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-model-advanced` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-model-proposal` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-provider-add` | screenshot (ux-screens) | desktop dark | no | added |
| `web-admin-llm-providers` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ask-models` | screenshot (ux-screens) | desktop dark | no | added |
| `web-settings-ai-model` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/NOTIFICATIONS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-home-first-run` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/specs/ONTOLOGY-DOCTOR.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-ontology-doctor` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-doctor` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-finding` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-doctor-full-confirm` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-doctor-history` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-doctor-query-datasets` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/specs/ONTOLOGY.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-ontology-browse-assign` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-build-running` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-connect-concepts` | screenshot (ux-screens) | desktop dark | no | added |
| `web-ontology-delete-confirm` | screenshot (ux-screens) | desktop dark | yes | unchanged |
| `web-ontology-domains-menu` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-domains-suggest` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-mapping` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-overview` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-ontology-physical` | screenshot (ux-screens) | desktop dark | no | unchanged |
| `web-ontology-verified-queries` | screenshot (ux-screens) | desktop dark | no | unchanged |

### docs/specs/SAMPLE-DATA.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-sample-data-ready` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/SEMANTIC-MODELS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-semantic-model-datasets` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-delete-running` | screenshot (ux-screens) | desktop dark | yes | added |
| `web-semantic-model-domains` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-domains-suggest` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-drift` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-from-file-checked` | screenshot (ux-screens) | desktop dark | no | added |
| `web-semantic-model-import-ossie-03` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-query-dataset-tested` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-relationships` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-semantic-model-run-connections` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-semantic-model-run-report` | screenshot (ux-screens) | desktop dark | yes | regenerated |
| `web-semantic-model-wizard-name` | screenshot (ux-screens) | desktop dark | no | added |

### docs/specs/SETTINGS.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `web-admin-agents-research-phases` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-admin-deep-research` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-admin-hub` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-admin-ontology-doctor` | screenshot (ux-screens) | desktop dark | no | regenerated |
| `web-admin-semantic-models` | screenshot (ux-screens) | desktop dark | no | regenerated |

### docs/ux/mocks/long-running-work/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-generate-semantic-model` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `02-connection-lost` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `03-stopped-with-retry` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `04-ontology-doctor` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `05-data-import` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `06-delete-semantic-model` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `07-short-job-in-a-dialog` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `08-list-with-running-work` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `09-optional-work-in-progress-menu` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `10-data-agent-connection-lost` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |
| `11-phone-generate` in `docs/ux/mocks/long-running-work/` | mock | dark | - | unchanged |

### docs/ux/mocks/ontology-build/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-ontology-page-building` in `docs/ux/mocks/ontology-build/` | mock | dark | - | unchanged |
| `02-ontologies-list-building` in `docs/ux/mocks/ontology-build/` | mock | dark | - | unchanged |
| `03-ontology-page-building` in `docs/ux/mocks/ontology-build/` | mock | phone dark | - | unchanged |
| `04-partial-failed-rebuilding` in `docs/ux/mocks/ontology-build/` | mock | dark | - | unchanged |

### docs/ux/mocks/ontology-delete/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `00-before-delete-ontology` in `docs/ux/mocks/ontology-delete/` | mock | dark, phone dark | - | unchanged |
| `00-before-delete-semantic-model` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |
| `01-ontologies-list` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |
| `02-confirm` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |
| `03-progress` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |
| `04-list-while-deleting` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |
| `05-stopped` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |
| `06-done` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |
| `07-phone-confirm` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |
| `08-phone-progress` in `docs/ux/mocks/ontology-delete/` | mock | dark | - | unchanged |

### docs/ux/mocks/ontology-doctor/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-diagnosis` in `docs/ux/mocks/ontology-doctor/` | mock | desktop dark | - | unchanged |
| `02-finding-impact-treatment` in `docs/ux/mocks/ontology-doctor/` | mock | desktop dark | - | unchanged |
| `03-history-schedule-export` in `docs/ux/mocks/ontology-doctor/` | mock | desktop dark | - | unchanged |
| `04-diagnosis` in `docs/ux/mocks/ontology-doctor/` | mock | phone dark | - | unchanged |

### docs/ux/mocks/ontology-fullscreen/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-enter-fullscreen` in `docs/ux/mocks/ontology-fullscreen/` | mock | one | - | unchanged |
| `02-fullscreen-domains` in `docs/ux/mocks/ontology-fullscreen/` | mock | one | - | unchanged |
| `03-fullscreen-explore-drawer` in `docs/ux/mocks/ontology-fullscreen/` | mock | one | - | unchanged |
| `04-fullscreen-search` in `docs/ux/mocks/ontology-fullscreen/` | mock | one | - | unchanged |
| `05-fullscreen-physical` in `docs/ux/mocks/ontology-fullscreen/` | mock | one | - | unchanged |
| `06-fullscreen-autohide` in `docs/ux/mocks/ontology-fullscreen/` | mock | one | - | unchanged |
| `07-fullscreen` in `docs/ux/mocks/ontology-fullscreen/` | mock | phone | - | unchanged |

### docs/ux/mocks/semantic-model-authoring/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-add-dataset-choice` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |
| `02-table-picker` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |
| `03-dataset-editor-form` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |
| `04-dataset-editor-yaml` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |
| `05-relationship-editor-passed` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |
| `06-relationship-editor-failed` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |
| `07-metric-editor-ai-draft` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |
| `08-phone-metric-editor` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |
| `09-dataset-editor-relationships` in `docs/ux/mocks/semantic-model-authoring/` | mock | one | - | unchanged |

### docs/ux/mocks/semantic-model-connections/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-choose-tables` in `docs/ux/mocks/semantic-model-connections/` | mock | one | - | unchanged |
| `02-name-and-context` in `docs/ux/mocks/semantic-model-connections/` | mock | one | - | unchanged |
| `03-generate-running` in `docs/ux/mocks/semantic-model-connections/` | mock | one | - | unchanged |

### docs/ux/mocks/semantic-model-query-datasets/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-add-dataset-choice` in `docs/ux/mocks/semantic-model-query-datasets/` | mock | one | - | unchanged |
| `02-query-ask-ai` in `docs/ux/mocks/semantic-model-query-datasets/` | mock | one | - | unchanged |
| `03-query-tested` in `docs/ux/mocks/semantic-model-query-datasets/` | mock | one | - | unchanged |
| `04-write-blocked` in `docs/ux/mocks/semantic-model-query-datasets/` | mock | one | - | unchanged |
| `05-two-connections` in `docs/ux/mocks/semantic-model-query-datasets/` | mock | one | - | unchanged |
| `06-dataset-editor-form` in `docs/ux/mocks/semantic-model-query-datasets/` | mock | one | - | unchanged |
| `07-phone-query` in `docs/ux/mocks/semantic-model-query-datasets/` | mock | one | - | unchanged |

### docs/ux/mocks/semantic-model-table-picker/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-sources` | mock | one | - | added |
| `02-databases` | mock | one | - | added |
| `03-tables` | mock | one | - | added |
| `04-search-in-database` | mock | one | - | added |
| `05-sources-with-selection` | mock | one | - | added |
| `06-second-source` | mock | one | - | added |
| `07-review-selection` | mock | one | - | added |
| `08-find-across-sources` | mock | one | - | added |
| `09-new-connection` | mock | one | - | added |
| `10-connection-added` | mock | one | - | added |
| `11-problem-states` | mock | one | - | added |
| `12-no-connections` | mock | one | - | added |
| `13-phone-sources` | mock | one | - | added |
| `14-phone-tables` | mock | one | - | added |
| `15-phone-review` | mock | one | - | added |
| `16-phone-new-connection` | mock | one | - | added |
| `proof-tablet` | mock | one | - | added |

### docs/ux/mocks/semantic-model-suggestions/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `01-field-suggest-synonyms` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `02-field-suggest-description` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `03-suggest-context-override` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `04-model-context-card` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `05-regenerate-with-context` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `06a-bulk-suggest-banner` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `06b-bulk-suggest-synonyms` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `07-suggest` in `docs/ux/mocks/semantic-model-suggestions/` | mock | phone | - | unchanged |
| `08-datasets-accept-all` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `09-dataset-accept-all` in `docs/ux/mocks/semantic-model-suggestions/` | mock | one | - | unchanged |
| `10-accept-all` in `docs/ux/mocks/semantic-model-suggestions/` | mock | phone | - | unchanged |

### tools/app/README.md

| Image | Kind | Variants embedded | Screen changed by #812 | State |
|---|---|---|---|---|
| `cli-diagnostics-list` | screenshot (ux-screens) | one | no | unchanged |
| `cli-doctor-history` | screenshot (ux-screens) | one | no | unchanged |
| `cli-doctor-run` | screenshot (ux-screens) | one | no | unchanged |
| `cli-help` | screenshot (ux-screens) | one | no | unchanged |

## Markdown files without images

- `.claude/agents/backend-dev.md`
- `.claude/agents/database-dev.md`
- `.claude/agents/docs-dev.md`
- `.claude/agents/frontend-dev.md`
- `.claude/agents/ops-dev.md`
- `.claude/agents/testing-dev.md`
- `.claude/commands/run-migrations.md`
- `.claude/commands/validate.md`
- `.github/pull_request_template.md`
- `AGENTS.md`
- `CLAUDE.md`
- `apps/api/TESTING.md`
- `apps/api/scripts/README.md`
- `apps/api/src/device-auth/README.md`
- `apps/api/src/ontologies/business/spec/README.md`
- `apps/api/src/sample-data/adventure-works/NOTICE.md`
- `apps/api/src/semantic-models/agent/osi/schema/README.md`
- `apps/api/src/storage/processing/processors/README.md`
- `apps/api/test/auth/README-REGRESSION-TESTS.md`
- `apps/api/test/benchmark/reports/baseline/benchmark-report.md`
- `apps/api/test/benchmark/reports/da2-13-comparison.md`
- `apps/api/test/benchmark/reports/da2-13-fast-path-on/benchmark-report.md`
- `apps/api/test/benchmark/reports/da2-8-after/benchmark-report.md`
- `apps/api/test/benchmark/reports/da2-8-before/benchmark-report.md`
- `apps/api/test/fixtures/ossie/README.md`
- `apps/api/test/semantic-context-checks/section-matching/common-word.md`
- `apps/api/test/semantic-context-checks/section-matching/dictionary.md`
- `apps/api/test/semantic-context-checks/section-matching/every-table.md`
- `apps/api/test/semantic-context-checks/section-matching/no-table.md`
- `docs/API.md`
- `docs/DEVELOPMENT.md`
- `docs/guides/DATABRICKS-OAUTH-M2M-SETUP.md`
- `docs/guides/PRIVATE-MODELS.md`
- `docs/guides/SNOWFLAKE-KEY-PAIR-SETUP.md`
- `docs/research/agentic-data-systems-2026-12.md`
- `docs/research/data-agent-assessment-2026-12.md`
- `docs/research/data-agent-field-test-2026-12.md`
- `docs/research/data-agent-lessons-2026-12.md`
- `docs/research/data-agent-v2.md`
- `docs/research/datasets-from-a-query.md`
- `docs/research/ontology-landscape-2026-12.md`
- `docs/research/semantic-intelligence-v2-white-paper.md`
- `docs/research/semantic-model-authoring.md`
- `docs/research/semantic-models-across-connections.md`
- `docs/research/verified-answers.md`
- `docs/specs/ACCESS-CONTROL.md`
- `docs/specs/EXCEL-WORKBOOKS.md`
- `docs/specs/MCP.md`
- `docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md`
- `docs/ux/mocks/access-control/README.md`
- `docs/ux/mocks/ai-usage/README.md`
- `docs/ux/mocks/answers/README.md`
- `docs/ux/mocks/auth/README.md`
- `docs/ux/mocks/business-first-ontology/README.md`
- `docs/ux/mocks/change-history/README.md`
- `docs/ux/mocks/model-selection/README.md`
- `docs/ux/mocks/ontology/README.md`
- `docs/ux/mocks/question-usage/README.md`
- `docs/ux/mocks/semantic-model-ai-instructions/README.md`
- `docs/ux/mocks/semantic-model-context-and-evidence/README.md`
- `docs/ux/mocks/semantic-model-query-connection/README.md`
- `docs/ux/mocks/time-zones/README.md`
- `examples/adventure-works/NOTICE.md`
- `examples/adventure-works/README.md`
- `infra/deploy/DEPLOY.md`
- `infra/deploy/UPDATE.md`
- `tools/app/docs/ARCHITECTURE.md`
- `tools/app/docs/COMMANDS.md`
- `tools/app/test/README.md`
- `tools/app/test/commands/README.md`

## Committed screenshots that no document embeds and no shot produces

A file name that neither `web.mjs` nor `cli.mjs` writes today.

None.

## Embedded screenshots that no shot produces

None.

## Committed screenshots that no document embeds

A shot still writes them.

| Shot | Variants | Screen changed by #812 | State |
|---|---|---|---|
| `cli-diagnostics-export` | one | no | unchanged |
| `cli-doctor-status` | one | no | regenerated |
| `web-access-connections-used` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-connections` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-model-without-connection` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-ontologies` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-ontology-can-use` | desktop dark, phone dark | no | added |
| `web-access-overview-without-connection` | desktop dark, phone dark | no | added |
| `web-access-semantic-models` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-share-connection` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-share-everyone` | desktop dark, phone dark | no | added |
| `web-access-share-ontology` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-share-search` | desktop dark, phone dark | no | added |
| `web-access-share-semantic-model` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-admin-about` | desktop light, phone light | no | regenerated |
| `web-admin-add-user-password` | desktop light, phone dark, phone light | no | regenerated |
| `web-admin-add-user-sso` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-admin-agents-live-activity` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-admin-agents-models` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-admin-agents-partial-answer-on` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-admin-agents-partial-answer` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-admin-agents-research-phases` | desktop light, phone dark, phone light | no | regenerated |
| `web-admin-ai-clients` | desktop light, phone light | no | regenerated |
| `web-admin-ai-usage-export` | phone dark | no | added |
| `web-admin-ai-usage-person` | desktop light, phone dark, phone light | no | added |
| `web-admin-ai-usage` | desktop light, phone dark, phone light | no | added |
| `web-admin-answer-saved` | phone dark | no | added |
| `web-admin-answer` | phone dark | no | added |
| `web-admin-answers-download` | desktop dark, phone dark | no | added |
| `web-admin-answers-empty` | desktop dark, phone dark | no | added |
| `web-admin-answers-off` | desktop dark, phone dark | no | added |
| `web-admin-answers-questions-unused` | phone dark | no | added |
| `web-admin-answers-settings` | phone dark | no | added |
| `web-admin-answers-shorten` | desktop dark, phone dark | no | added |
| `web-admin-answers-suggestions` | phone dark | no | added |
| `web-admin-answers-to-verify` | desktop dark, phone dark | no | added |
| `web-admin-api-reference-off` | desktop dark, phone dark | no | regenerated |
| `web-admin-api-reference` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-admin-authentication-readonly` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-admin-authentication-turn-off` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-admin-authentication` | desktop light, phone dark, phone light | no | regenerated |
| `web-admin-change-history-shorten` | desktop dark, phone dark | no | added |
| `web-admin-change-history` | phone dark | no | added |
| `web-admin-deep-research` | desktop light, phone dark, phone light | no | regenerated |
| `web-admin-hub` | desktop light, phone light | no | regenerated |
| `web-admin-llm-model-access` | desktop dark, phone dark | no | added |
| `web-admin-llm-model-add` | desktop light, phone dark, phone light | no | added |
| `web-admin-llm-model-advanced` | phone dark | no | added |
| `web-admin-llm-model-default` | desktop light, phone dark, phone light | no | added |
| `web-admin-llm-model-proposal` | phone dark | no | added |
| `web-admin-llm-model-refused` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-admin-llm-model-steps` | desktop light, phone dark, phone light | no | added |
| `web-admin-llm-model-steps-fine` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-admin-llm-provider-add` | desktop light, phone dark, phone light | no | added |
| `web-admin-llm-provider-advanced` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-admin-llm-provider-checks` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-admin-llm-providers` | desktop light, phone dark, phone light | no | regenerated |
| `web-admin-ontology-doctor` | desktop light, phone dark, phone light | no | regenerated |
| `web-admin-sample-data-blocked` | desktop dark, phone dark | no | added |
| `web-admin-sample-data-failed` | desktop dark, phone dark | no | added |
| `web-admin-sample-data-in-use` | desktop dark, phone dark | no | added |
| `web-admin-sample-data-installing` | desktop dark, phone dark | no | added |
| `web-admin-sample-data-no-embeddings` | desktop dark, phone dark | no | added |
| `web-admin-sample-data-not-installed` | phone dark | no | added |
| `web-admin-sample-data-ready` | phone dark | no | added |
| `web-admin-sample-data-remove` | desktop dark, phone dark | no | added |
| `web-admin-semantic-models` | desktop light, phone dark, phone light | no | regenerated |
| `web-admin-set-password` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-admin-token-budgets` | desktop light, phone dark, phone light | no | added |
| `web-admin-users-token-cap` | phone dark | no | added |
| `web-admin-users` | desktop light, phone dark, phone light | no | regenerated |
| `web-admin-web-search` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-agent-activity-done` | desktop light, phone dark, phone light | yes | regenerated |
| `web-agent-activity-line` | desktop light, phone dark, phone light | yes | unchanged |
| `web-agent-activity-log` | desktop light, phone dark, phone light | yes | unchanged |
| `web-agent-activity-research` | desktop light, phone light | yes | unchanged |
| `web-agent-activity-slow` | desktop dark, desktop light, phone light | yes | unchanged |
| `web-agent-answer-card-table` | desktop light, phone light | yes | regenerated |
| `web-agent-answer-card` | desktop light, phone light | yes | unchanged |
| `web-agent-answer-in-progress` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-agent-answer-stopped` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-agent-answered` | desktop light, phone dark, phone light, tablet dark, tablet light, w360 dark, w360 light | yes | regenerated |
| `web-agent-chat-diagnostics-menu` | desktop dark, phone dark | no | unchanged |
| `web-agent-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-agent-connection-refusal` | desktop light, phone dark, phone light | no | unchanged |
| `web-agent-cross-connection-evidence` | desktop light, phone dark, phone light | no | unchanged |
| `web-agent-cross-connection-queries` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-agent-cross-connection` | desktop light, phone dark, phone light | no | unchanged |
| `web-agent-diagnostics-menu` | desktop dark, phone dark | no | regenerated |
| `web-agent-evidence` | desktop light, phone dark, phone light | no | regenerated |
| `web-agent-feedback-form` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-agent-feedback-off` | desktop dark, phone dark | no | added |
| `web-agent-feedback` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-agent-insights-research` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-agent-insights-sheet` | w360 dark, w360 light | no | unchanged |
| `web-agent-insights` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-agent-list-hidden` | desktop dark, desktop light | no | unchanged |
| `web-agent-long-names` | desktop dark, w360 dark | no | added |
| `web-agent-model-list` | desktop dark, phone dark | no | added |
| `web-agent-model-removed` | phone dark | no | added |
| `web-agent-options` | desktop dark, phone dark | no | added |
| `web-agent-partial-answer` | phone dark | no | added |
| `web-agent-query-dataset-queries` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-agent-query-dataset-refusal` | desktop light, phone dark, phone light | no | unchanged |
| `web-agent-query-dataset` | desktop light, phone dark, phone light | no | unchanged |
| `web-agent-research-exploration` | desktop dark, desktop light, phone dark, phone light, w360 dark, w360 light | no | added |
| `web-agent-research-findings` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-agent-research-queries` | desktop dark, desktop light | no | regenerated |
| `web-agent-research-report` | desktop light, phone light | no | unchanged |
| `web-agent-research-running` | desktop light, phone dark, phone light | yes | regenerated |
| `web-agent-research-steps` | desktop dark, desktop light | no | added |
| `web-agent-research-toggle` | desktop light, phone dark, phone light | no | regenerated |
| `web-agent-streaming` | desktop light, phone dark, phone light, tablet dark, tablet light, w1024 dark, w1024 light, w360 light, w900 dark, w900 light | yes | unchanged |
| `web-agent-verified` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-agent` | desktop light, phone light, w360 light | no | unchanged |
| `web-ask-deep-research` | phone dark, w360 dark | no | added |
| `web-ask-long-names` | desktop dark | no | added |
| `web-ask-long-names-list` | desktop dark, w360 dark | no | added |
| `web-ask-one-model` | desktop dark | no | added |
| `web-benchmark-suite-two-sources` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-benchmarks-compare` | desktop light, phone dark, phone light | no | regenerated |
| `web-benchmarks-detail` | desktop light, phone dark, phone light | no | regenerated |
| `web-benchmarks-jobs-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-jobs-failed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-jobs-running` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-list` | desktop light, phone dark, phone light | yes | regenerated |
| `web-benchmarks-new` | desktop light, phone dark, phone light | no | regenerated |
| `web-benchmarks-new-models` | phone dark | no | added |
| `web-benchmarks-new-unknown-price` | phone dark | no | added |
| `web-benchmarks-suite-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite-generating-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite-generating` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite-generation-failed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite-install-failed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite-installing` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite-not-installed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite-partial` | desktop dark, desktop light, phone dark, phone light | yes | regenerated |
| `web-benchmarks-suite-rebuilding` | desktop dark, desktop light, phone dark, phone light | yes | regenerated |
| `web-benchmarks-suite-uninstall-failed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite-uninstalling` | desktop light, phone dark, phone light | yes | added |
| `web-benchmarks-suite` | desktop light, phone dark, phone light | yes | regenerated |
| `web-benchmarks-trial` | desktop light, phone dark, phone light | no | regenerated |
| `web-change-password` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-chat-budget-reached` | desktop light, phone dark, phone light | no | added |
| `web-chat-budget-warning` | desktop light, phone dark, phone light | no | added |
| `web-chats` | desktop light, phone light | no | unchanged |
| `web-confirm-dialog` | desktop light | no | unchanged |
| `web-connection-new-from-wizard` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-connection-new` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-connection-query-history` | desktop dark, phone dark | no | added |
| `web-connections` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-data-import-cancelled` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-data-import-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-data-import-done` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-data-import-failed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-data-import-partial` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-data-import-running-again` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-data-import-running` | desktop light, phone dark, phone light | yes | added |
| `web-data-imports` | desktop light, phone dark, phone light | yes | added |
| `web-domains-add` | phone dark | no | added |
| `web-domains-edit` | phone dark | no | added |
| `web-domains-empty-ontology` | phone dark | no | added |
| `web-domains-without-concepts` | desktop dark, phone dark | no | added |
| `web-excel-export-connection-lost` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-export-failed` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-export-menu` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-export-ready` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-export-running` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-import-checking` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-import-connection-lost` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-import-outdated` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-import-pick` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-import-preview` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-import-problems` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-imported` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-new-pick` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-new-preview` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-new-sources` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-ontology-empty` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-ontology-export-menu` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-ontology-first-import` | phone dark | no | added |
| `web-excel-ontology-import-checking` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-ontology-import-pick` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-ontology-import-preview` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-excel-ontology-imported` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-forgot-password` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-home-budget-reached` | desktop light, phone dark, phone light | no | added |
| `web-home-first-run-connect` | desktop dark, phone dark | no | added |
| `web-home-first-run` | desktop light, phone light | no | unchanged |
| `web-home-research` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-list-time-tooltip` | desktop light | no | added |
| `web-login-locked` | phone dark | no | unchanged |
| `web-login-password-changed` | desktop dark | no | unchanged |
| `web-login-password` | desktop light, phone light | no | unchanged |
| `web-login-wrong-password` | desktop dark, desktop light | no | unchanged |
| `web-login` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-oauth-consent` | desktop light, phone light | no | unchanged |
| `web-ontologies-building` | desktop light, phone dark, phone light | yes | unchanged |
| `web-ontologies-business-only` | desktop dark, phone dark | no | added |
| `web-ontologies-deleted` | desktop dark, desktop light, phone dark, phone light | yes | unchanged |
| `web-ontologies-deleting` | desktop light, phone dark, phone light | yes | unchanged |
| `web-ontologies` | desktop light, phone light | no | unchanged |
| `web-ontology-browse-assign` | desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-browse` | desktop light, phone light | no | regenerated |
| `web-ontology-build-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-build-failed-old` | desktop dark, desktop light, phone dark, phone light | yes | unchanged |
| `web-ontology-build-failed` | desktop dark, desktop light, phone light | yes | unchanged |
| `web-ontology-build-no-search` | desktop light, phone light | yes | unchanged |
| `web-ontology-build-partial` | desktop light, phone dark, phone light | yes | unchanged |
| `web-ontology-build-rebuilding` | desktop dark, desktop light, phone dark, phone light | yes | unchanged |
| `web-ontology-build-report` | desktop light, phone dark, phone light | yes | unchanged |
| `web-ontology-build-retrying` | desktop light, phone dark, phone light | yes | unchanged |
| `web-ontology-build-running` | desktop light, phone light | yes | unchanged |
| `web-ontology-business-only-concept` | desktop dark, phone dark | no | added |
| `web-ontology-business-only-empty` | desktop dark | no | added |
| `web-ontology-business-only-graph` | phone dark | no | added |
| `web-ontology-business-only-mapping` | phone dark | no | added |
| `web-ontology-business-only-verified` | desktop dark, phone dark | no | added |
| `web-ontology-business` | phone light | no | unchanged |
| `web-ontology-concept-data` | desktop light, phone light | no | regenerated |
| `web-ontology-concept-download` | desktop light | no | regenerated |
| `web-ontology-concept-form-problems` | desktop dark, phone dark | no | added |
| `web-ontology-concept-form-remove` | desktop dark, phone dark | no | added |
| `web-ontology-concept-unconnected` | desktop light, phone light | no | regenerated |
| `web-ontology-concept-yaml-edit` | desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-concept-yaml` | desktop light, phone light | no | regenerated |
| `web-ontology-concept` | desktop light, phone light | no | regenerated |
| `web-ontology-connect-building` | desktop dark, phone dark | no | added |
| `web-ontology-connect-changed` | desktop dark, phone dark | no | added |
| `web-ontology-connect-concept` | phone dark | no | added |
| `web-ontology-connect-failed` | desktop dark, phone dark | no | added |
| `web-ontology-connect-field` | desktop dark, phone dark | no | added |
| `web-ontology-connected-gaps` | phone dark | no | added |
| `web-ontology-connected-history` | phone dark | no | added |
| `web-ontology-data-gaps-not-recorded` | desktop dark, phone dark | no | added |
| `web-ontology-data-gaps-older-answers` | desktop dark, phone dark | no | added |
| `web-ontology-data-gaps-with-data` | desktop dark, phone dark | no | added |
| `web-ontology-delete-confirm-no-counts` | desktop dark, desktop light, phone dark, phone light | yes | unchanged |
| `web-ontology-delete-confirm` | desktop light, phone dark, phone light | yes | unchanged |
| `web-ontology-delete-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-delete-running` | desktop light, phone light | yes | unchanged |
| `web-ontology-delete-stopped` | desktop light, phone dark, phone light | yes | unchanged |
| `web-ontology-detail` | desktop light, phone light | no | regenerated |
| `web-ontology-doctor-acknowledge` | desktop dark, desktop light, phone light | no | unchanged |
| `web-ontology-doctor-acknowledged` | desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-doctor-connection-lost` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-ontology-doctor-disabled` | desktop dark | no | unchanged |
| `web-ontology-doctor-export-menu` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-export` | desktop light, phone light | no | unchanged |
| `web-ontology-doctor-failed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-doctor-finding-acknowledged` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-finding-connection` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-finding-missing` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-finding-table` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-finding-unreadable` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-finding` | desktop light, phone light | no | unchanged |
| `web-ontology-doctor-first-run` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-full-confirm` | phone dark | no | regenerated |
| `web-ontology-doctor-healthy` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-doctor-history` | desktop light, phone light | no | regenerated |
| `web-ontology-doctor-partial` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-past-run` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-doctor-query-dataset-dry-run-failed` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-doctor-query-dataset-input-type` | desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-doctor-query-dataset-key-not-unique` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-doctor-query-dataset-table-removed` | desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-doctor-query-datasets` | desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-doctor-run-cancelled` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-ontology-doctor-run-failed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-doctor-running-full` | desktop light, phone dark, phone light | yes | added |
| `web-ontology-doctor-running-header` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-doctor-running` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-doctor-schedule-readonly` | desktop dark, phone dark | no | unchanged |
| `web-ontology-doctor-schedule` | desktop light, phone light | no | unchanged |
| `web-ontology-doctor-stop-confirm` | desktop dark, phone dark | yes | added |
| `web-ontology-doctor` | desktop light, phone light | no | unchanged |
| `web-ontology-domains-menu` | desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-domains-suggest` | desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-domains` | desktop light, phone light | no | regenerated |
| `web-ontology-download-png-large` | desktop light | no | unchanged |
| `web-ontology-download-png` | desktop light, phone light | no | unchanged |
| `web-ontology-explore-search` | desktop light, phone light | no | regenerated |
| `web-ontology-fullscreen-domains` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-fullscreen-drawer` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-fullscreen-physical` | desktop dark, desktop light | no | regenerated |
| `web-ontology-fullscreen-search` | desktop dark, desktop light | no | regenerated |
| `web-ontology-fullscreen-view-menu` | phone dark, phone light | no | regenerated |
| `web-ontology-glossary` | desktop light, phone light | no | regenerated |
| `web-ontology-highlight` | desktop light | no | regenerated |
| `web-ontology-history-changed` | phone dark | no | added |
| `web-ontology-history-concept` | desktop dark, phone dark | no | added |
| `web-ontology-history-restore` | phone dark | no | added |
| `web-ontology-history-restored` | phone dark | no | added |
| `web-ontology-history-version` | desktop dark, phone dark | no | added |
| `web-ontology-history` | phone dark | no | added |
| `web-ontology-mapping` | desktop light, phone light | no | regenerated |
| `web-ontology-new-yaml` | phone dark | no | added |
| `web-ontology-new` | desktop dark, phone dark | no | added |
| `web-ontology-over-limit-glossary` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-over-limit` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-overview-attributes` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-overview-flow` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-overview-grid` | desktop dark, desktop light | no | regenerated |
| `web-ontology-overview-names` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-overview-scale-attributes` | desktop dark, desktop light | no | regenerated |
| `web-ontology-overview-scale-cards` | desktop dark, desktop light | no | regenerated |
| `web-ontology-overview-scale-flow` | desktop dark, desktop light | no | regenerated |
| `web-ontology-overview-scale-names` | desktop dark, desktop light | no | regenerated |
| `web-ontology-overview` | desktop light, phone light | no | regenerated |
| `web-ontology-physical-fields` | desktop light | no | regenerated |
| `web-ontology-physical-large-dataset` | desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-physical-large-search` | desktop light, phone dark, phone light | no | unchanged |
| `web-ontology-physical-large` | desktop light, phone light | no | unchanged |
| `web-ontology-physical` | desktop light, phone light | no | unchanged |
| `web-ontology-review-causes` | desktop dark, phone dark | no | unchanged |
| `web-ontology-review-form-end` | desktop dark, phone dark | no | unchanged |
| `web-ontology-review-form` | desktop dark, phone dark | no | unchanged |
| `web-ontology-review-recorded` | desktop dark, phone dark | no | unchanged |
| `web-ontology-review` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-ontology-values-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-values-done` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-values-failed` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-values-running` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-ontology-verified-queries-sources` | desktop dark, phone dark | no | unchanged |
| `web-ontology-verified-queries` | desktop light, phone dark, phone light | no | unchanged |
| `web-phone-more-sheet` | phone light | no | unchanged |
| `web-rail-collapsed` | tablet light | yes | regenerated |
| `web-semantic-model-accept-all-dataset` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-accept-all` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-add-dataset-choice` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-add-dataset-connection` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-add-dataset-form` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-add-dataset-relationships` | phone dark | no | unchanged |
| `web-semantic-model-add-dataset-tables` | phone dark | no | unchanged |
| `web-semantic-model-add-dataset-yaml` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-ai-instructions-edit` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-ai-instructions-saved` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-bulk-synonyms-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-bulk-synonyms-running` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-bulk-synonyms-stopped` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-bulk-synonyms` | desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-compare` | desktop light, phone dark, phone light | no | added |
| `web-semantic-model-context-card-edit` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-context-card-empty` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-context-card-many` | desktop dark, phone dark | no | added |
| `web-semantic-model-context-card` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-context-edit` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-context-editor-selected` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-context-editor` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-context-files` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-context-impact-everything` | desktop dark, phone dark | no | added |
| `web-semantic-model-context-impact` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-context-not-started` | desktop dark, phone dark | no | added |
| `web-semantic-model-context-section` | desktop dark, phone dark | no | added |
| `web-semantic-model-context-updated` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-context` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-dataset-connection` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-dataset-source` | desktop dark, phone dark | no | added |
| `web-semantic-model-datasets-connection-filter` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-datasets-field` | phone dark, phone light | no | regenerated |
| `web-semantic-model-datasets-list` | phone dark | no | regenerated |
| `web-semantic-model-datasets` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-delete-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-delete-running` | desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-delete-stopped` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-detail` | desktop light | no | regenerated |
| `web-semantic-model-domains-suggest` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-domains` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-drift-connections` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-drift` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-edit-dataset-columns` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-edit-dataset-field` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-edit-dataset-rename` | phone dark | no | unchanged |
| `web-semantic-model-edit-dataset` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-editor-stale-new` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-editor-stale` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-element-history-compare` | phone light | no | added |
| `web-semantic-model-element-history` | desktop light, phone dark, phone light | no | added |
| `web-semantic-model-field-source` | desktop dark, phone dark | no | added |
| `web-semantic-model-from-file-checked` | desktop light, phone dark, phone light | no | added |
| `web-semantic-model-from-file-problems` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-from-file-sources` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-history-context` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-history-empty` | desktop dark, phone dark | no | added |
| `web-semantic-model-history-filters` | phone light | no | added |
| `web-semantic-model-history` | desktop light, phone light | no | added |
| `web-semantic-model-import-connections-checked` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-import-connections` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-import-ossie-03` | phone dark | no | unchanged |
| `web-semantic-model-import` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-import-checking` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-import-pick` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-import-problems` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-imported` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-in-use` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-metric-editor-ask` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-metric-editor-checks` | phone dark | no | regenerated |
| `web-semantic-model-metric-editor-failed` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-metric-editor-insert` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-metric-editor-suggest` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-metric-editor-warning` | desktop dark, phone dark | no | regenerated |
| `web-semantic-model-metric-editor` | phone dark | no | regenerated |
| `web-semantic-model-metric-source` | desktop dark, phone dark | no | added |
| `web-semantic-model-metrics-list` | phone light | no | regenerated |
| `web-semantic-model-metrics` | desktop light, phone light | no | regenerated |
| `web-semantic-model-number-format-field` | desktop dark, phone dark | no | added |
| `web-semantic-model-number-format-metric` | phone dark | no | added |
| `web-semantic-model-number-format-percent` | desktop dark, phone dark | no | added |
| `web-semantic-model-number-format-percent-save` | desktop dark | no | added |
| `web-semantic-model-overview-connections` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-proposal` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-ask-ai` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-blocked` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-card-connections` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-card` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-choice` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-connection-changed` | desktop dark, phone dark | no | added |
| `web-semantic-model-query-dataset-connections-dataset` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-connections-result` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-connections-too-large` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-connections-type-not-supported` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-connections` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-dataset` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-drift` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-empty` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-failed` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-new-connection` | desktop dark, phone dark | no | added |
| `web-semantic-model-query-dataset-source` | desktop dark, phone dark | no | added |
| `web-semantic-model-query-dataset-stored` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-tested-checks` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-tested-columns` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-tested-no-session` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-query-dataset-tested` | desktop light, phone light | no | regenerated |
| `web-semantic-model-regenerate-context-override` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-regenerate-context` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-regenerate` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-regeneration-connection-lost` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-regeneration-done` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-regeneration-running` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-regeneration-status` | desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-regeneration-stopped` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-relationship-editor-ai` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-semantic-model-relationship-editor-failed` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-relationship-editor-warning` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-relationship-editor-yaml` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-relationship-editor` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-relationship-source` | desktop dark, phone dark | no | added |
| `web-semantic-model-relationships-across-list` | phone dark, phone light | no | regenerated |
| `web-semantic-model-relationships-across` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-relationships-list` | phone dark, phone light | no | regenerated |
| `web-semantic-model-relationships` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-remap-applied` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-remap-row` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-remap-stale` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-remap` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-reopen` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-restore-element` | desktop light, phone light | no | added |
| `web-semantic-model-restore-refused` | desktop dark | no | added |
| `web-semantic-model-restore-whole` | desktop light, phone dark, phone light | no | added |
| `web-semantic-model-restored-validated` | phone dark | no | added |
| `web-semantic-model-restored` | desktop light, phone dark, phone light | no | added |
| `web-semantic-model-review-first-empty` | phone light | no | added |
| `web-semantic-model-review-first` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-review-order-datasets` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-review-order-fields` | phone light | no | added |
| `web-semantic-model-review-order-metrics` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-review-order-relationships` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-run-connection-lost` | desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-run-connections` | desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-run-key-refused` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-run-report-blocks` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-run-report-connections` | desktop dark, desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-run-report-query-history` | desktop dark, phone dark | no | added |
| `web-semantic-model-run-report-regeneration` | desktop dark, desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-run-report-source` | desktop dark, phone dark | no | added |
| `web-semantic-model-run-report` | desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-run-running` | desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-run-stopped` | desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-runs-connections` | desktop dark, desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-runs` | desktop dark, desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-suggest-description` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-suggest-synonyms` | desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-synonyms-banner-running` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-synonyms-banner-waiting` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-model-synonyms-banner` | desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-validate` | desktop dark, desktop light, phone dark, phone light | no | regenerated |
| `web-semantic-model-version-elements` | phone dark | no | added |
| `web-semantic-model-version-pin` | desktop dark, phone dark | no | added |
| `web-semantic-model-version` | desktop light, phone light | no | added |
| `web-semantic-model-wizard-connections` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-context-empty` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | yes | regenerated |
| `web-semantic-model-wizard-context-over` | desktop dark, desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-model-wizard-context-selected` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-wizard-context` | desktop light, phone dark, phone light, tablet dark, tablet light | yes | regenerated |
| `web-semantic-model-wizard-generate-no-provider` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-wizard-generate-reading` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-wizard-generate` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-name-taken` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-name` | desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-query-history-ask` | desktop dark, phone dark | no | added |
| `web-semantic-model-wizard-query-history-off` | desktop dark, phone dark | no | added |
| `web-semantic-model-wizard-query-history` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-resume` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-model-wizard-tables-added` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-browse` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-columns` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-documents` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-lake` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-over-limit` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-partial` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-queried` | desktop dark, phone dark, tablet dark | no | added |
| `web-semantic-model-wizard-tables-scope` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-search` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-selection` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-wizard-tables-tray` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | added |
| `web-semantic-model-yaml` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-semantic-models-connections` | desktop dark, desktop light, phone dark, phone light | yes | regenerated |
| `web-semantic-models-deleted` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-models-deleting` | desktop dark, desktop light, phone dark, phone light | yes | added |
| `web-semantic-models-empty` | desktop light, phone dark, phone light | no | added |
| `web-semantic-models` | desktop light, phone dark, phone light | yes | added |
| `web-settings-access-tokens` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-settings-ai-model` | desktop light, phone dark, phone light | no | added |
| `web-settings-ai-usage` | desktop light, phone dark, phone light | no | added |
| `web-settings-appearance` | desktop light, phone light | no | unchanged |
| `web-settings-change-password` | desktop dark, desktop light, phone dark, phone light | no | unchanged |
| `web-settings-connected-apps` | desktop light, phone light | no | unchanged |
| `web-settings-hub` | desktop light, phone light | no | unchanged |
| `web-settings-profile-saved` | desktop dark, desktop light, phone light | no | added |
| `web-settings-profile` | desktop light, phone dark, phone light | no | added |
| `web-settings-security` | desktop light, phone dark, phone light | no | unchanged |
| `web-shared-missing-data` | desktop dark, phone dark | no | added |
| `web-sign-in-cancelled` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-sign-in-expired` | phone dark | no | added |
| `web-user-menu` | desktop light | no | unchanged |
| `web-verified-query-dialog` | desktop dark, desktop light | no | unchanged |
| `web-verified-query-source-choice` | desktop dark, phone dark | no | unchanged |
| `web-verified-query-source-needed` | desktop dark, phone dark | no | unchanged |
| `web-work-in-progress-button` | desktop dark, desktop light, phone dark, phone light, w360 dark, w360 light | yes | added |
| `web-work-in-progress-incomplete` | desktop dark, phone dark | yes | added |
| `web-work-in-progress` | desktop light, phone dark, phone light | yes | added |
| `web-access-groups` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-new-group` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-delete-group` | desktop dark, phone dark | no | added |
| `web-access-review` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-review-manage` | desktop dark, phone dark | no | added |
| `web-access-change-owner` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-connections-switch` | desktop dark, phone dark | no | added |
| `web-access-chat-removed` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-home-viewer` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-not-found` | desktop dark, desktop light, phone dark, phone light | no | added |
| `web-access-nothing-shared` | desktop dark, desktop light, phone dark, phone light | no | added |

## Shots with no committed image

The scripts write these names and `docs/ux/screenshots/` does not hold them.

None.

## Removed on this branch

Views that no longer exist.

| Shot | Variants | Screen changed by #812 | State |
|---|---|---|---|
| `web-admin-diagnostics` | desktop dark, phone dark | no | removed |
| `web-admin-diagnostics-empty` | desktop dark, phone dark | no | removed |
| `web-admin-diagnostics-export` | desktop dark, phone dark | no | removed |
| `web-semantic-model-run-live` | desktop dark, desktop light, phone dark, phone light | yes | removed |
| `web-semantic-model-run-page-connections` | desktop dark, desktop light, phone dark, phone light | yes | removed |
| `web-semantic-model-run-view` | desktop dark, desktop light, phone dark, phone light | yes | removed |
| `web-semantic-model-wizard-browse` | phone dark, phone light | yes | removed |
| `web-semantic-model-wizard-partial` | desktop dark, desktop light, phone dark, phone light | yes | removed |
| `web-semantic-model-wizard-selected` | phone dark, phone light | yes | removed |
| `web-semantic-model-wizard-columns` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
| `web-semantic-model-wizard-databases` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
| `web-semantic-model-wizard-find` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
| `web-semantic-model-wizard-problems` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
| `web-semantic-model-wizard-problems-tables` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
| `web-semantic-model-wizard-search` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
| `web-semantic-model-wizard-selection` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
| `web-semantic-model-wizard-sources` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
| `web-semantic-model-wizard-tables` | desktop dark, desktop light, phone dark, phone light, tablet dark, tablet light | no | removed |
