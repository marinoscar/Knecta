# Benchmarks

**Status: shipped.** Built in epic #237. The screenshots below are of the real pages rendered from fixtures (no benchmark was run for them). No paid LLM benchmark has been run: the owner provided no key. Every item of the spec was built; where the build differs from the original design, the text describes the build.

- Epic: #237 (`[EPIC BM] Benchmarks: measure the Data Agent and the ontology in the product`)
- Screens (dark theme): see "Screens" below; the original design mocks are kept in `docs/benchmarks/`
- Related specs: `docs/specs/DATA_AGENT.md` (§14 is today's command-line benchmark), `docs/specs/ONTOLOGY.md`, `docs/specs/SEMANTIC-MODELS.md`, `docs/specs/SETTINGS.md`, `docs/TESTING.md`

## Screens

Real screenshots of the pages, dark theme, desktop, regenerated with `scripts/ux-screens/web.mjs` (headful Chromium under `xvfb-run -a`) from fixtures: the numbers are sample numbers, not a measured result.

| Screen | Screenshot | Section |
|---|---|---|
| Benchmarks list | [web-benchmarks-list-desktop-dark.png](../ux/screenshots/web-benchmarks-list-desktop-dark.png) | §11.1 |
| New benchmark | [web-benchmarks-new-desktop-dark.png](../ux/screenshots/web-benchmarks-new-desktop-dark.png) | §11.2 |
| Benchmark detail | [web-benchmarks-detail-desktop-dark.png](../ux/screenshots/web-benchmarks-detail-desktop-dark.png) | §11.3 |
| Compare with baseline | [web-benchmarks-compare-desktop-dark.png](../ux/screenshots/web-benchmarks-compare-desktop-dark.png) | §11.4 |
| Trial drill-down | [web-benchmarks-trial-desktop-dark.png](../ux/screenshots/web-benchmarks-trial-desktop-dark.png) | §11.5 |
| Suite and factory settings | [web-benchmarks-suite-desktop-dark.png](../ux/screenshots/web-benchmarks-suite-desktop-dark.png) | §5 |
| Ontology availability | [web-ontologies-deleting-desktop-dark.png](../ux/screenshots/web-ontologies-deleting-desktop-dark.png) (the list with the switch column, captured for ontology deletion); design mock [07-ontology-availability.png](../benchmarks/screens/07-ontology-availability.png) ([HTML](../benchmarks/mocks/07-ontology-availability.html)) | §6 |

The design mocks (PNG and self-contained HTML, sample numbers) stay in `docs/benchmarks/screens/` and `docs/benchmarks/mocks/` as the record of the design.

## End-to-end proof

- **Test.** `apps/api/test/benchmarks-e2e.pg.integration.spec.ts` (opt-in, `BENCHMARK_E2E_IT=1`) runs the feature through the real HTTP API on a real PostgreSQL and Neo4j with a fake chat model and fake embeddings: install `knecta-fixture`, component checks, a two-arm benchmark (ontology and schema-only control), the scorecard, a second benchmark and its compare, a semantic model edit (state `modified`) and the restore (state `factory`). It needs no key and spends nothing.
- **CI.** The job "Benchmarks End to End (fake model)" in `.github/workflows/ci.yml` (`benchmarks-e2e`) starts PostgreSQL 16 and Neo4j 5 service containers and runs that test when the API paths change.
- **Live run: not run — no provider key was provided by the owner.** No accuracy, lift, cost or latency figure of a real model exists for this feature yet; the fake model proves the wiring, not the Data Agent's quality.

## 1. Purpose

Knecta turns a database into a semantic model, an ontology and a Data Agent that answers questions with SQL. Before this feature, the only way to measure it was a command-line script (`apps/api/test/benchmark/`, run with `npm run benchmark:data-agent`) that writes JSON and Markdown reports, runs one model and needs a developer (it is still there, §8.2).

Benchmarks makes measurement a product feature, in Administration:

1. **Is the Data Agent right?** Accuracy per category, graded by running SQL and comparing rows.
2. **Does the ontology help?** The same questions on the same model with and without the ontology ("ontology lift").
3. **Did a change make it better or worse?** Compare a run with a baseline; see which questions flipped.
4. **Which model and settings are the best value?** Accuracy against cost, latency and model calls per arm.
5. **Is my own ontology good enough to release?** Edit the semantics, run, compare, and keep the ontology switched off in the Data Agent until it is.

### What it is not

- Not a merge gate. The offline specs in `apps/api/test/benchmark/__tests__/` and the unit tests stay the gate. A benchmark spends tokens and never runs in default CI.
- Not a model judge. No model grades another model's answer (§8).
- Not a load test.

## 2. Principles

| # | Principle | Consequence |
|---|---|---|
| P1 | Reuse the product's real path | A trial is an ordinary Data Agent answer (`DataAgentAgentService.executeAgent`) on an ordinary chat. There is no "benchmark mode" in the agent. |
| P2 | Deterministic grading | A trial passes when its named checks pass: outcome, result rows, declared joins. No LLM judge. |
| P3 | Everything needed ships with Knecta | The built-in suite carries its data, semantic model, ontology definition and questions inside the API image. Installing it needs no download and no developer. |
| P4 | Editable, with a factory reset | The owner can edit the suite's semantic model and ontology to see what improves the score, and can put everything back exactly as shipped. |
| P5 | Noise is never shown as a win | Every rate has a 95% interval; a difference inside the noise is labelled "within noise" and not coloured. |
| P6 | No number without health | When too many trials ended in an infrastructure error, the headline is withheld. |
| P7 | The cost is known before and capped during | A spend estimate before start, a budget checked before every trial. |
| P8 | The UI shows numbers, it does not compute them | The scorecard is pure functions on the server; web, export and CLI render the same object. |
| P9 | Results outlive what they measured | Metrics are copied onto trial rows, so deleting chats, traces or an ontology never changes a stored scorecard. |
| P10 | The Data Agent rules still hold | Read-only by construction, no fabricated join, nothing fails silently, no value logged (`AGENTS.md`, "Data Agent rules"). |

## 3. Concepts

| Term | Meaning |
|---|---|
| **Suite** | A versioned set of questions with reference answers, plus where its data, semantic model and ontology come from. Key and version, for example `knecta-fixture` v4. |
| **Pack** | The files a built-in suite ships: schema, seeded data generator, gold semantic model, questions, verified examples. |
| **Install** | The act that creates a suite's database, connection, semantic model, ontology and value index in this deployment. |
| **Factory state** | The suite's semantic model, verified examples and data exactly as shipped. The alternative is **modified**. |
| **Arm** | One configuration that answers every question: a registered model (§8.1), or a provider and a model with optional per-phase overrides; and a mode: `ontology` (the product) or `schema_only` (the control). An `ontology` arm also has semantics: `gold` (the installed model, factory or modified; the default) or `generated` (§4.3), and an `agentMode`: `standard` (the default) or `deep_research` (the Deep research mode, `docs/specs/DATA_AGENT_RESEARCH.md`; DA4.15). |
| **Generated variant** | A second semantic model and ontology of an installed suite, made by Knecta's own semantic-model agent on the suite database (§4.3). |
| **Trial** | One question, one arm, one attempt. |
| **Benchmark** | Questions × arms × trials on one suite, with a budget. |
| **Scorecard** | The computed result of a benchmark. |
| **Component check** | A check of one pipeline stage that needs no chat model call (§7). |
| **Ontology lift** | Accuracy of an `ontology` arm minus accuracy of its `schema_only` twin (same provider and model). |

## 4. Where the data, the semantics and the ontology come from

| Suite kind | Data | Semantic model | Ontology | Questions and reference answers | Ships with Knecta |
|---|---|---|---|---|---|
| **Built-in: Knecta fixture** | Seeded generator in the pack (13 tables, 3,700 rows, fixed seed), loaded into a PostgreSQL database on install | Hand-written gold OSI model in the pack (13 datasets, 18 relationships, 7 metrics) | Built from the model by `OntologiesService.create` (graph and embeddings), then the value index | 121 questions in 14 categories with reference SQL (18 `research`, with a curated business layer; 5 follow-up chains; pack version 5); 8 verified examples | **Yes, all of it** |
| **Built-in: Knecta scale** (`knecta-scale`, BM.22, §4.4) | Seeded generator in the pack (121 tables over sales, finance, supply and people, 83,068 rows, fixed seed), loaded into its own PostgreSQL database on install | Generated by the same code as the data, so it is exact (121 datasets, 150 relationships, 16 metrics) | Built from the model, as the fixture | 172 templated questions in 10 categories with reference SQL; 8 verified examples; 19 value phrases | **Yes** (generated from code; no data file) |
| **Your ontology** | The owner's warehouse, through the existing read-only connection; nothing is copied | The semantic model the ontology already has | The ontology itself | Its active verified queries; each tested query is held out of the prompt examples | Not applicable |
| **Public packs** (`bird-minidev`, `livesqlbench-base-lite`, BM.21, §4.6) | Downloaded from the publisher by an administrator's explicit action, checked against a pinned SHA-256, loaded into its own PostgreSQL database; **not shipped**, because their licences are share-alike | None ships: Knecta's semantic-model agent generates one (§4.3); the pack's column descriptions are column comments it reads | Built from the generated model | The pack's questions and gold SQL (BIRD: 500, or a stratified sample of 150; LiveSQLBench: the 180 read-only tasks), graded by the pack's own rule | No: optional download |

A third built-in suite, **Knecta two sources** (`knecta-two-sources`, §4.7), spreads its data over two databases.

P3 is met by the built-in suites. A deployment with no internet access can install and run them.

### 4.1 The built-in pack moves into the product

The fixture used to live under `apps/api/test/benchmark/fixture/` with `questions.yaml` beside it; test folders are not in the API image. The pack now lives in (BM.3, #240):

```
apps/api/src/benchmarks/packs/knecta-fixture/
  pack.ts               # manifest: key, version, title, description, counts, changelog, fingerprint
  schema.sql            # DDL, schema knecta_bench
  data.ts               # seeded generator (mulberry32, seed 20240607)
  osi-model.ts          # gold semantic model
  questions.yaml        # questions, categories, reference SQL, expected outcomes
  verified-queries.yaml # verified examples
  value-phrases.yaml    # labelled phrases -> field and stored value (value-index check, §7)
  business-ontology.yaml  # curated business layer (Ossie ontology document; DA4.17)
  business-mapping.yaml   # its concept mappings onto the gold model (Ossie mapping document)
```

**Research questions and the curated business layer (DA4.17, #350; pack version 4).** Category `research` holds questions one query cannot answer, for the Deep research mode (`docs/specs/DATA_AGENT_RESEARCH.md`): 16 answerable ones, four of each kind (period over period by a dimension; share of total and ranking within groups; two facts compared on a shared dimension; decomposition of a change), each with the final table as `referenceSql`, `expectFindings` (the findings a good report has at least) and `concepts` (the business concepts it is about). Two more test the limits: one `expect: partial` question, with reference SQL for the part the data answers and `unansweredConcepts` for the part it cannot, and one `expect: cannot_answer` question about a concept with no data. The pack's business layer is curated by hand: entity concepts with descriptions, display names, synonyms and domains, relationships with sentences, two rules (`requires`: net revenue leaves out cancelled orders; stock is never summed across snapshot dates), mappings onto the gold model, and `CustomerSatisfaction` deliberately left without a mapping ("No data yet"). The offline spec `test/benchmark/__tests__/research.spec.ts` validates both documents with the business validator, checks that every concept a question names exists in the layer, that the unanswered concepts are the unmapped ones, and runs every research reference query on the fixture.

`schema.sql` and the YAML files are not TypeScript, and Nest asset copying was not configured before the pack moved (`apps/api/nest-cli.json` has the `swc` builder; the production image copies only `dist`). The pack issue adds `compilerOptions.assets` for `benchmarks/packs/**/*.{sql,yaml}` (confirmed: the swc builder copies them; `scripts/verify-benchmark-packs.js` loads the pack from `dist` and runs in the Dockerfile build stage). The DuckDB loader (`fixture/duckdb-fixture.ts`, `fixture/load.ts`) stays under `test/`, because the offline specs use it. The command-line runner and its offline specs import the pack from the new place; nothing is duplicated.

**Follow-up chains (CTX.2, #1104; pack version 5).** A question with `followUpOf` is asked after its parent in the same chat. Category `follow_up` is one step after a question that is not itself a follow-up (12 questions). Category `follow_up_chain` is any later step, a follow-up whose parent is itself a follow-up (10 questions), so longer conversations are scored apart. A chain holds at most 6 questions (`MAX_CHAIN_QUESTIONS`, `suites/questions.ts`). The pack has 5 chains of 3 to 6 questions (20 questions, ids `fc_*`): refinements that keep a filter, a topic switch and a return to an earlier result, a new topic that does not inherit a filter, a reference to the top row of the previous result, and six refinements in a row. The offline spec `test/benchmark/__tests__/conversation-chains.spec.ts` records what the conversation context holds at each turn of each chain ([TESTING.md](../TESTING.md#offline-specs)).

**Suite version.** `pack.ts` carries `version`. Any change that can change a result (a question, a reference answer, the data, the grading rule) raises it, with a changelog line. `pack.ts` also stores the content fingerprint of that version; `pack-fingerprint.spec.ts` fails when the content changes and the stored fingerprint, and so the version, does not. Two benchmarks are compared only on the same suite key and version.

### 4.2 Install

`POST /api/benchmarks/suites/:key/install` (permission `benchmarks:run`) returns 202 and runs an in-process job (§4.8): the state is in the `benchmark_suite_installs` row, the steps in `benchmark_suite_jobs`. Knecta has no job queue. The existing pattern is a fire-and-forget async method with a status in the database (`ValueIndexService.scheduleRefresh`, which runs `void this.build(...)`, in `apps/api/src/ontologies/value-index/value-index.service.ts`). Semantic model runs are different: the client's SSE request executes them (`POST /api/semantic-models/runs/:runId/stream`), which does not fit an install. `@nestjs/schedule` is installed but used only for cleanup crons. An operation whose process stopped is ended by the sweep (§4.8), with a Retry. The task:

1. Creates the suite database on the Knecta PostgreSQL server, runs `schema.sql`, loads the data and records a data fingerprint. The fixture uses `knecta_benchmark` (name from `BENCHMARK_DB_NAME`); a pack with a `databaseSuffix` uses `<BENCHMARK_DB_NAME>_<suffix>` (the scale pack: `knecta_benchmark_scale`), so two installed suites never share a database or a login, and uninstalling one never drops the other's data (BM.22).
2. Creates a read-only role for that database and a system connection that uses it. If the Knecta database user may not create a role or a database, or the login exists already and can do more than read, the install stops with status `failed` and shows the exact SQL an administrator of PostgreSQL must run, and a Retry. It never falls back silently to a read-write login.
3. Inserts the gold semantic model with status `ready`, creates the ontology through `OntologiesService.create` (which builds the graph and embeddings inside the call and schedules the value index in the background; the install waits for the value index status before it reports `ready`), and syncs the verified examples through the existing verified query service.
4. Sets the ontology's **Available in the Data Agent** switch to off (§6).
5. Writes a `benchmark_suite_installs` row with the ids, the factory hashes and status `ready`.

The job is idempotent: running it again on a ready install changes nothing. An audit event `benchmark.suite_installed` is written. Implementation (BM.6): `SuiteInstallService` (`apps/api/src/benchmarks/suites/suite-install.service.ts`) and `SuiteDatabase` (`suite-database.ts`, on `common/managed-database/managed-database.ts`, shared with the [sample data](SAMPLE-DATA.md)). Before creating anything it checks the Knecta user's privileges (`CREATEDB` or an existing database it owns, and `CREATEROLE`); a missing one stops the install with the SQL (`CREATE DATABASE … OWNER …;`, `ALTER DATABASE … OWNER TO …;`, `ALTER ROLE … CREATEROLE;`), shown apart as `adminSql`. A login that exists already gets a new password; one with `SUPERUSER`, `CREATEDB`, `CREATEROLE`, `REPLICATION` or `BYPASSRLS` is refused unchanged, with the `ALTER ROLE … NO…;` that removes them, and one that another role created may need `GRANT … TO … WITH ADMIN OPTION;` (PostgreSQL 16). The read-only login is `<suite database>_ro` (`knecta_benchmark_ro`, `knecta_benchmark_scale_ro`) with a random password stored only in the connection (encrypted), `default_transaction_read_only = on`, CONNECT on the suite database and SELECT on the pack's schema; the install checks it cannot write. The data fingerprint is a SHA-256 over each table's row count and an md5 of its rows, read from the database. Embeddings: `OntologiesService.create` logs a failed embedding run and still reports `ready`; the install does not accept that. Without an embedding provider it stops `failed` before creating anything, and an ontology built with missing embeddings (or a value index that indexed no field) fails the install with the reason. The ontology is switched off as soon as it exists, so a failed install leaves nothing usable in the Data Agent. Verified examples are written through `VerifiedQueriesController` as the starting user, who needs `ontologies:write` as well as `benchmarks:run`.

**Business layer (DA4.17).** A pack with `businessLayer` files (§4.1) replaces the draft layer that ontology creation seeds with its curated one, right after the ontology is built (install) or rebuilt (restore), through `BusinessOntologyController.importPackLayer` (not a route; the code of `POST /api/ontologies/:id/business/import`, mode `replace`, except that the pack's data links replace the stored ones, where a person's import keeps them, #1511) as the starting user: the same validation, transaction, `ontology.business_imported` audit (counts only) and projection refresh as a person's import, and no new writer of the business tables (`test/architecture/business-ontology.spec.ts` is unchanged: the benchmark code imports the controller, never the write service). A validation problem fails the operation with the import's 422. Importing the same documents again changes nothing, so install stays idempotent; restore puts back the curated layer after any edit. A pack without the files keeps the seed.

Benchmark chats are owned by a system user `benchmark@knecta.local`.

### 4.3 Generated semantics (BM.19, #256)

The gold model measures the Data Agent on semantics a person wrote. Generated semantics measure the whole pipeline: Knecta writes the semantic model itself, builds the ontology from it, and the Data Agent answers on that.

**The variant.** An installed suite can hold a second, generated variant beside the gold one (`apps/api/src/benchmarks/generated/generated-semantics.service.ts`). `POST /api/benchmarks/suites/:key/generated` (permission `benchmarks:run`, and `ontologies:write` because it builds an ontology as the signed-in user; 202) runs an in-process task, the mechanism of §4.2:

1. Starts a run with `SemanticModelsService.startRun` on the suite's read-only connection (all tables of the pack's schema), the same background job a request starts (`docs/specs/SEMANTIC-MODELS.md`, "Background runs"), and waits for its end. The agent is unchanged; it uses the default LLM provider and its configured model, as a run from the Semantic Models page does. The run's tokens are recorded on its row (`docs/specs/SEMANTIC-MODELS.md`, "Token usage of a run").
2. Builds an ontology from the generated model with `OntologiesService.create`, switches it off in the Data Agent at once (§6), checks its embeddings and waits for its value index, as the install does. It gets no verified examples: a fresh deployment of a generated model has none.
3. Scores the generated model against the gold one ("semantic model against gold", §7) and stores the score.
4. Records the variant on the install row: `generated_status` `ready`, the model, ontology and run ids, the cache key, the settings and cost, the score and the time. A previous variant is deleted only after the new one is ready; a failed regeneration leaves the previous one in place (its error is shown), and deletes whatever it half built.

`GET /api/benchmarks/suites/:key/generated` (read) returns the status (`none`, `generating`, `ready`, `failed`), the model and ontology, the run with its tokens, the cost, `stale`, and the score. `DELETE /api/benchmarks/suites/:key/generated` (run) removes the model and the ontology (graph included) in the background (202; status `uninstalling`); the generation run and its traces go with the model, so its tokens are gone too. A generation or removal that fails or is interrupted leaves the variant `ready` while its ontology is still there and ready, else `failed`, with the error. Audit events: `benchmark.suite_generated` (ids, call and token counts, outcome) and `benchmark.suite_generated_removed`.

**Cache.** Generation spends tokens once per suite version, data and settings. The cache key (`generated_cache_key`) is a SHA-256 of the suite key and version, the data fingerprint, the provider type and model the agent would use, and the `agentConfigs.semanticModel` settings. Asking again with the same key reuses the variant (`reused: true`, no model call); `{ "regenerate": true }` runs the agent again. When any input changes the variant is `stale`: it stays visible, but a benchmark refuses to use it until it is regenerated (409 `GENERATED_SEMANTICS_STALE`).

**Arms.** An `ontology` arm chooses `semantics`: `gold` (default) or `generated`. A generated arm answers on the generated ontology (`ontologyForArm` in `trials/trial-executor.service.ts`; never a silent fallback to gold). Starting a benchmark with a generated arm needs a ready, current variant (409 `GENERATED_SEMANTICS_NOT_READY` or `GENERATED_SEMANTICS_STALE`). A `schema_only` arm has no semantics and cannot ask for `generated` (400). The gold ontology must be up to date only when an arm uses it.

**Semantics state.** `benchmarks.semantics_state` gains `generated`: it is `generated` when every `ontology` arm used the generated variant; a benchmark that mixes gold and generated arms keeps the gold state (`factory` or `modified`), and its arms' `semantics` in `config` say which arm used which. When a generated arm is present the semantics fingerprint also covers the generated model's hash and the cache key.

**Restore and uninstall.** Restore factory settings keeps the generated variant: it cost tokens and the data it was made from is the same pack. `POST .../restore` with `{ "removeGenerated": true }` deletes it as well. Uninstall always deletes it. Restore, reload and uninstall answer 409 `SUITE_BUSY` while a generation runs; a generation is refused while the suite is busy or a benchmark on it is live.

**Cost.** The run's tokens are priced call by call with `costOfAnswer` (`src/llm/pricing.ts`, price overrides of `benchmarks.prices` included) and stored with the variant; an unpriced model makes the cost a lower bound (`known: false`). For a benchmark estimate, `GeneratedSemanticsService.estimate(key, prices)` gives the generation cost apart from the trials (there is no dedicated generation-estimate route: it is the `generation` line of `POST /api/benchmarks/estimate`, which the web reads): zero when a current variant is cached; otherwise the last generation's tokens at today's prices (`basis: last_generation`), or no figure (`basis: none`, `usd: null`) when no generation has run. Removing the variant deletes its model's runs, so the estimate then has `basis: none` unless another run on the suite's connection recorded its tokens. Today the command-line runner creates it with an upsert (`apps/api/test/benchmark/lib/bootstrap.ts`, `BENCH_EMAIL`, no roles); the install does the same.

### 4.4 The scale pack (BM.22)

The fixture has 13 tables; a model that does well on 13 tables says little about 300. The scale pack stresses retrieval and join resolution at width, with no licensing question because Knecta generates it.

```
apps/api/src/benchmarks/packs/knecta-scale/
  pack.ts       # manifest: key knecta-scale, version, counts, changelog, fingerprint, databaseSuffix 'scale'
  spec.ts       # table specification (domains, columns in a compact notation, row counts), metrics, absent concepts
  generator.ts  # generateScalePack(seed): DDL, data, gold model, questions, verified examples, value phrases, schema dump
```

- **Generated, not stored.** No generated file is committed. The manifest's `buildFiles()` returns the text of `schema.sql`, `questions.yaml`, `verified-queries.yaml`, `value-phrases.yaml` and `schema-dump.txt`, built in memory from `spec.ts` and the seed (20261221), once per process (about 0.4 s). `SuiteRegistry.loadPack` reads a generated pack's files through `readPackFile` and validates them with the same parsers as a file pack, so it installs, edits and restores like the fixture (ontology switched off by default). `nest-cli.json` assets need nothing new, and `scripts/verify-benchmark-packs.js` loads it from `dist` (counts and fingerprint) like the fixture.
- **Deterministic.** `generateScalePack(seed)` uses mulberry32 streams only (one for the data, one for the questions); no clock, environment or file. Two generations with the same seed are byte-identical (`test/benchmark/__tests__/scale-pack.spec.ts`). The fingerprint covers the generated texts, the data and the model, so any change to the specification or the generator needs a new version, as for the fixture.
- **Shape.** 121 tables: sales (customers, accounts, the product hierarchy division > family > category > product, orders and lines, quotes, returns, opportunities, campaigns), finance (GL, cost centers, business units, journals, invoices, payments, credit notes, budgets, FX, expenses, assets, banks, vendor bills), supply (suppliers, warehouses > zones > bins, stock, purchase orders, receipts, inspections, shipments, forecasts, contracts), people (departments, job titles, pay grades, offices, employees, salaries, skills, projects, timesheets, reviews, leave, training, transfers, benefits, recruiting), conformed `dim_date`, `cities > countries > geo_regions` and `currencies`, and 12 operational tables. It includes:
  - **near-duplicate names** with no relationship: `customers` / `customer_accounts` / `customer_master_legacy` / `stg_customers`, `suppliers` / `vendors`, `employees` / `employee_directory` / `employees_archive` / `stg_employees`, `fx_rates` / `fx_rate_snapshots`, `*_archive` copies (whose dates are three years older);
  - **role-playing dimensions**: `sales_orders` to `dim_date` three times (order, ship, due), `shipments` to `warehouses` twice (origin, destination), `journal_entries` and `performance_reviews` to `employees` twice, `job_transfers` to `departments` twice;
  - **bridge tables**: `product_promotions`, `campaign_customers`, `payment_allocations`, `supplier_products`, `employee_skills`, `project_assignments`, `course_enrollments`;
  - **isolated tables**: 31 datasets with no relationship (copies and operational logs).
- **Gold model.** One dataset per table (fields with `data_type`, time fields marked), one relationship per declared foreign key (many side to one side; role-playing relationships carry an `ai_context` naming the role), 16 metrics (four per domain). The model and the DDL come from the same specification, so they agree exactly; the spec test checks columns, keys and relationships.
- **Questions.** Only templates over the foreign-key graph, never written per question. Each business domain gets single-table (8, one on a near-duplicate copy), `join_2` (6), `join_3_4` (6), `join_5` (3, five tables), `bridge` (3, both sides of a bridge, 3 to 5 tables), `ambiguous_join` (4, the question names the role: "of the ship date", "of the destination warehouse"), `metric` (4), `filter_literal` (3), `time` (2) and `cannot_answer` (4, concepts the warehouse does not hold): 172 in all, 43 per domain. A join question is generated only when its path is the only one to its endpoint, or when the other paths differ only by a sibling role the question names. Reference SQL aliases each table by its own name and runs unchanged on PostgreSQL and DuckDB. `join_5` and `bridge` are categories added for this pack; the fixture has none.
- **Verified examples and value phrases.** 8 verified examples are unused siblings of the join questions (same templates, another grouping); 19 value phrases are the literals of the filter questions, on value-index candidate fields.
- **Tests.** `test/benchmark/__tests__/scale-pack.spec.ts`: determinism, shape, model against DDL, category and domain spread, every join a declared relationship with the table count its category names, every reference SQL and verified example runs on a DuckDB copy and returns a non-null row, every metric expression runs. `test/benchmark-scale.pg.integration.spec.ts` (opt-in, `BENCHMARK_SCALE_IT=1`): data load, install, component checks, edit and restore on a real PostgreSQL and Neo4j with fake embeddings.
- **Measured** (dev container, local PostgreSQL 16 and Neo4j 5.26, fake embeddings, 2026-12-21): data load 1.5 s (83,068 rows; DuckDB copy about 5 s); full install 8.5 to 9.7 s (database, login, model, ontology with embeddings, value index, examples); restore 10.4 s. Component checks: context-pack recall 134/156 questions fully covered (mean recall 0.957, strict recall 0.859, mean pack 16.7 datasets and 8,324 tokens; by category, fully covered: single_table 32/32, join_2 24/24, join_3_4 19/24, join_5 3/12, bridge 8/12, ambiguous_join 12/16, metric 16/16, filter_literal 12/12, time 8/8); join paths 117/117 exact; value index 19/19 recall, precision 0.19. With fake embeddings retrieval leans on names and the graph; a real embedding provider will give other numbers. No answer benchmark was run on the pack (no LLM key).

### 4.5 Your ontology (BM.20, #257)

Implementation: `apps/api/src/benchmarks/own-ontology/` (`ontology-suite.ts`, `own-ontology-suite.service.ts`, `read-only-query.ts`). The [Adventure Works example](../../examples/adventure-works/README.md) builds such a suite from nothing.

- **Suite key** `ontology:<ontologyId>`. Questions: the ontology's active verified queries (question and SQL), question id = verified query id, category `verified` (not a pack category). **Version**: `vq:` plus the first 32 hex characters of a SHA-256 over the selected queries (id, question, SQL), sorted by id; `semantics_state` is `own`; the semantics fingerprint hashes the key, the version, the current semantic model and the ontology's verified queries, with no data fingerprint (nothing is copied).
- **Listing.** `GET /api/benchmarks/suites` appends, for a caller who also has `ontologies:read`, each `ready` ontology that is not a built-in suite's (kind `ontology`), with its active verified query count; it is `available` from **5** (`MIN_VERIFIED_QUERIES`); otherwise `state` is `too_few_verified_queries` (the Benchmarks page says how to add more) or `ontology_out_of_date`. `?kind=built_in|ontology` narrows the list.
- **Start** needs `benchmarks:run` and `ontologies:read`, a ready ontology, at least 5 active verified queries, and an ontology whose recorded build hash equals its model's (an ontology built before hashes were recorded is accepted). `schema_only` arms are refused: there is no frozen schema dump. Audit meta holds ids and counts, never a question.
- **Reference SQL reads datasets only** (#736), as any verified query, whatever `dataAgent.guards.datasetsOnly.enabled` says. A stored query that reads another table makes its trial an `error`, never a pass; validate it to have it disabled with the reason.
- **Each trial** reads its verified query again; if the selected queries no longer hash to the benchmark's version (edited, disabled or deleted after the start), the trial is an `error` (`grader_error`) rather than graded against another reference.
- **Hold-out.** The query under test is passed as `excludeVerifiedQueryIds` through `executeAgent` to `GroundingService.buildContextPack` and `VerifiedQueriesService.findSimilar`, so it never reaches its own trial's prompt. Nothing stored changes; a normal chat's call is unchanged.
- **Reference SQL** runs first, on the connection of the tables it reads, through `runValidatedQuery` (no repair), with the trial row cap. A failure (dry run, execution, row cap) is an `error` verdict with reason `reference_error` and a failed `reference` check holding the error, recorded for every arm, and the agent is not called; a connection failure is `warehouse_unreachable`. The final SQL is re-run the same way. SQL that names a dataset built from a query has the dataset's checked query added when it is sent (#674). Errors raised while a statement ran have quoted text removed (they can quote a value read). Rows are compared in memory only.
- **Availability.** It works on an ontology switched off in the Data Agent (§6: the trial executor's bypass).
- The trial page does not show the question or reference SQL of an ontology suite (`question: null`); they stay on the ontology's Verified queries tab.

### 4.6 Public packs (BM.21, #258)

Public text-to-SQL packs measure Knecta on questions it did not write. Their licences are share-alike, so Knecta ships none of their data: an administrator downloads a pack from its publisher with an explicit action, after the page has shown the source, the licence and the size. Nothing is downloaded when the API is built or starts.

```
apps/api/src/benchmarks/public-packs/
  public-pack.types.ts          # PublicPackAdapter: source, licence, artifacts (url, size, sha256), supplied files, schema, grading rule, hints, sampling, open()
  adapters/bird-minidev.ts      # BIRD Mini-Dev, PostgreSQL version
  adapters/livesqlbench-base-lite.ts
  download.ts                   # expectedChecksum, ChecksumUnknownError; re-exports common/managed-database/verified-download.ts
  zip-reader.ts, pg-dump.ts     # streamed ZIP entries; pg_dump text (COPY and INSERT) to statements, without psql
  gold-sql-rewrite.ts           # renames tables in gold SQL when a pack's names are prefixed
  sample.ts                     # stratified sample
  public-pack-loader.ts         # one transaction: schema, dumps, column comments; fingerprint
  prepared-pack.ts              # prepared.json: questions, exclusions, files and checksums, schema dump; LoadedSuite
  public-pack.service.ts, public-packs.controller.ts
apps/api/src/benchmarks/grading/pack-rules.ts   # named grading rules
```

**Adapter contract.** An adapter names its publisher, homepage and licence, the date they were checked, and each artifact with its official URL, size and SHA-256. Files a publisher does not serve publicly are "supplied files": the administrator puts them in the pack folder, and the page says how to obtain them. `open(files)` returns the questions (source id, database, question, hint, gold SQL, difficulty, order), the questions it excluded with a reason, the column descriptions and the SQL dumps as line streams. The pack's `schemaName`, `databaseSuffix`, question id prefix, grading rule, hints and sample option are declared, not computed.

**Install** (`POST /api/benchmarks/public-packs/:key/install`, body `{ "acknowledgeSourceAndLicence": true, "sampleSize"?: n | null }`, 202):

1. Refuses with 409 before anything is downloaded when a checksum is unknown (`CHECKSUM_UNKNOWN`, naming the variable that sets it) or a supplied file is missing (`SUPPLIED_FILE_MISSING`).
2. Downloads each artifact to `<BENCHMARK_PACKS_DIR>/<key>/` (default `data/benchmark-packs/<key>` under the API's working directory) through a `.part` file, refusing an HTML answer (a sign-in or virus-scan page) and a file more than 5% larger than stated. A file already there whose checksum matches is reused.
3. Verifies its SHA-256. **A mismatch deletes the file and fails the install**: nothing is read or loaded. The expected value is the one pinned in the adapter, or `BENCHMARK_PACK_SHA256_<PACK>_<ARTIFACT>` (for example `BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE`) when set; an override wins over the pinned value, so a publisher's new upload can be accepted without a release. An artifact with neither cannot be installed, and the error names the variable.
4. A refused download (HTTP 403 or 407, a proxy refusal, DNS or connection failure) fails the install with "Could not download from `<host>`" and the reason, so the administrator knows which host to allow. On a server behind an explicit HTTP proxy, Node's `fetch` needs `NODE_USE_ENV_PROXY=1` (Node 22.21 or later) to use `HTTPS_PROXY`.
5. Opens the pack and selects the questions (sample below). Loads the dumps into the pack's own database `<BENCHMARK_DB_NAME>_<suffix>`, schema `<schemaName>`, in one transaction: `COPY … FROM stdin` becomes batched `INSERT`s, ownership, grants, extensions and `search_path` lines are dropped, and constraint and index names are prefixed. The pack's column descriptions become `COMMENT ON COLUMN`, which the semantic-model agent already reads as source metadata.
6. Creates the read-only login (as for built-in suites), sets its `search_path` to the pack schema so gold SQL runs unqualified, checks that it cannot write, fingerprints the data, and creates or updates the suite connection.
7. Runs every selected gold SQL once on the read-only login (read-only transaction, 60 s timeout). A gold SQL that fails, or returns more than 10,000 rows (more than a trial compares), excludes its question with the reason; the exclusions are listed in `prepared.json` and in the pack view.
8. Writes `prepared.json` and registers the pack as a suite of kind `public`. At start, ready packs are registered again from `prepared.json`; nothing is downloaded.

`DELETE /api/benchmarks/public-packs/:key` drops the database and the login, deletes the connection and the generated variant, and keeps the downloaded files unless `?deleteFiles=true`. The built-in routes (install, reload, restore, uninstall, component checks) answer 409 `PUBLIC_PACK` for a public pack. It answers 202 and runs in the background (§4.8).

**Semantics are generated.** A public pack ships no semantic model or ontology. After install, the administrator generates them with the existing generated-semantics route (§4.3, `POST /api/benchmarks/suites/:key/generated`); its arms use `semantics: "generated"`, and gold arms are refused (400). A public pack has no gold model, so the generated variant has no score.

**Hints.** BIRD's per-question evidence and LiveSQLBench's external knowledge are hints. Whether they are given is a benchmark setting, `hints` in `POST /api/benchmarks`, recorded in the benchmark config and on the scorecard: with `true` every arm, the control arm included, receives the question followed by "Hint: …"; with `false` (the default) none does. A suite without hints refuses `hints: true` (400).

**Grading rules.** Each pack keeps the rule its publisher uses where it differs from Knecta's (§8.2); the config records it and the scorecard names it (`gradingRule: { name, title, description }`). The `rows` check uses it in place of Knecta's comparison; the other checks are unchanged.

| Rule | Used by | Rows match when |
|---|---|---|
| `knecta` | Built-in suites | Knecta's rule (§8.2) |
| `bird_ex` | BIRD Mini-Dev | BIRD EX: the set of result rows equals the set of gold rows. Row order and duplicates ignored; column order and count count; values equal, no tolerance |
| `livesqlbench_soft_ex` | LiveSQLBench | Soft EX for SELECT tasks: numbers rounded to 2 decimals; rows compared as a list when the task says order matters, else as a set; column order counts |

**Stratified sample.** BIRD installs a sample of 150 questions by default (`sampleSize`, 10 to 5,000; `null` installs every question). Each difficulty gets a share proportional to its size (largest remainder), and questions are drawn with mulberry32 and a fixed seed (20261221), so the same pack and size always give the same sample: 44 simple, 75 moderate and 31 challenging of the 148, 248 and 102 distinct questions.

**Database layout.** BIRD's PostgreSQL dump holds all 11 databases' 75 tables in one schema with no name clash, so it loads into schema `bird` as is. LiveSQLBench's 18 databases share table names (`users`, `equipment`, `performance` and others), so its tables load into schema `livesql` as `<db>__<table>`, and gold SQL is rewritten to those names (only in table positions; CTE names, strings, comments and qualified names are left alone). Knecta retrieves across every table of a pack, while the publishers give the model one database per question; this makes the task harder than the published one, and the scorecard should be read with that in mind.

#### Verified facts (checked on 2026-12-21)

Checked by downloading each file through the session's network proxy and hashing it; licences read from the publishers' pages. Re-check before quoting them elsewhere.

**BIRD Mini-Dev, PostgreSQL** (`bird-minidev`)

| | |
|---|---|
| Publisher | BIRD team (HKU and Alibaba DAMO), <https://github.com/bird-bench/mini_dev> |
| Licence | CC BY-SA 4.0 (badge on the GitHub repository); share-alike, so not shipped |
| Download | `https://bird-bench.oss-cn-beijing.aliyuncs.com/minidev.zip` (the link the repository gives; also mirrored on Hugging Face `birdsql/bird_mini_dev` and Google Drive, not used) |
| Size | 800,943,648 bytes; `Last-Modified` 20 June 2024 |
| SHA-256 | `cc48ba16838204e4e214512030cb572eeb5f7bcdd999bae4b9b6ff12ec13b92f` (MD5 `7beb6dab11e65f0fde563e644a1ea319`, equal to the server's `Content-MD5`) |
| Contents used | `minidev/MINIDEV/mini_dev_postgresql.json`: 500 entries (`question_id`, `db_id`, `question`, `evidence`, `SQL`, `difficulty`): 148 simple, 250 moderate, 102 challenging, 11 databases. Entries 137 and 138 (`financial`, moderate) appear twice, identical, so there are 498 distinct questions; the adapter drops the exact repeats and lists them as excluded. `minidev/MINIDEV_postgresql/BIRD_dev.sql`: plain pg_dump of PostgreSQL 14.12, 1,001,882,533 bytes unpacked, 75 tables in `public`. `minidev/MINIDEV/dev_databases/<db>/database_description/<table>.csv`: 86 column description files (UTF-8 with BOM) |

**LiveSQLBench Base-Lite** (`livesqlbench-base-lite`)

| | |
|---|---|
| Publisher | BIRD team, <https://livesqlbench.ai>, Hugging Face `birdsql/livesqlbench-base-lite` |
| Licence | **Stated inconsistently**: the Hugging Face metadata says CC BY 4.0; the dataset page and the GitHub repository show CC BY-SA 4.0. Treated as share-alike, so not shipped |
| Task file | `https://huggingface.co/datasets/birdsql/livesqlbench-base-lite/resolve/507d7d98f477b9d6a990628ea021bd2501cfd6e2/livesqlbench_data.jsonl` (pinned revision, last modified 2026-03-02): 177,458 bytes, SHA-256 `f2b2cd4402450f3bde1961e8f92f24100cc2ac6e908ef9a80b996d265c3a7884`. 270 tasks: 180 Query (42 simple, 89 moderate, 49 challenging, none with preprocessing SQL) and 90 Management |
| Column meanings and knowledge bases | `<db>/<db>_column_meaning_base.json` and `<db>/<db>_kb.jsonl` for the 18 databases at the same revision; each size and SHA-256 is pinned in the adapter |
| Database dumps | Google Drive file `1QIGQlRKbkqApAOrQXPqFJgUg8rQ7HRRZ`, the link the dataset page gives, fetched as `https://drive.usercontent.google.com/download?id=1QIGQlRKbkqApAOrQXPqFJgUg8rQ7HRRZ&export=download&confirm=t` (without `confirm=t` Drive answers with an HTML virus-scan page, which the download refuses): 29,986,540 bytes, SHA-256 `fb1aa1f4108284e5d3af8d72b8e25c36b028832d3c525d500f9a4299e6370b44`. 18 databases, 175 tables: per-table pg_dumps under `<db>_template/` with a `<db>_table_orders.txt`, and for 11 databases a `<db>_full.sql` (enum types and `INSERT`s), which is used when present |
| Gold SQL | **Not public.** `sol_sql`, `external_knowledge` and the test cases are withheld to prevent contamination; the publisher sends them on request (e-mail `bird.bench25@gmail.com`, subject `[livesqlbench-base-lite GT&Test Cases]`). Knecta treats the file as a supplied file, `livesqlbench-gt.jsonl` in the pack folder; until it is there the pack shows the blocker and cannot be installed |
| Not verified | The format of the ground-truth file: the adapter reads JSON lines or a JSON array of objects with `instance_id`, `sol_sql` (string or list) and `external_knowledge`, as the task file's fields suggest. A task whose gold has several statements or is not a `SELECT`/`WITH` is excluded. Management tasks are excluded (read-only tasks only) |

**Measured** (dev container, local PostgreSQL 16, the real `minidev.zip` downloaded from the official URL on 2026-12-21, `test/benchmark-public-packs.pg.integration.spec.ts`): checksum check, load and gold check in 65 s for the 150 sample and 72 s for every question; 75 tables, 3,898,114 rows, 686 column comments (1 description matched no column). Every gold SQL runs on the loaded data; with every question, 495 of 500 are usable: the 2 repeats, and 3 questions (340, 346, 397) whose gold SQL returns more than 10,000 rows. LiveSQLBench was not installed end to end: its gold SQL is not public (above); its dumps and task file were downloaded and hashed. No answer benchmark was run on either pack (no LLM key).

**Tests.** `public-packs/__tests__/`: the adapters against a small stand-in archive built under the OS temp directory (questions, descriptions, dump parsing with COPY, quoted mixed-case names, `OWNER TO` dropped, sample shares, gold SQL renaming); the checksum-mismatch abort (file deleted, pack not opened, audit `failed`), the blocked host, the 409 refusals; the grading rules. `test/benchmark-public-packs.pg.integration.spec.ts` (opt-in, `BENCHMARK_PUBLIC_PACKS_IT=1`): the install and uninstall through the service on a real PostgreSQL, with the stand-in, or with the real archive when `BIRD_MINIDEV_ZIP` points at a downloaded copy. Web: `PublicPacksSection.test.tsx` shows that source, licence and size appear before the download is confirmed.

### 4.7 The two-source suite (#649)

`knecta-two-sources` (pack version 1, `apps/api/src/benchmarks/packs/knecta-two-sources/`) measures answers over several connections ([DATA_AGENT.md](DATA_AGENT.md#18-answers-across-connections)). It is a separate pack: the fixture suite and its version do not change.

- **Story.** An invented software reseller. Sales are in one database (schema `bench_erp`), support tickets in another (schema `bench_support`). One hand-written gold model covers both.
- **Size.** 7 tables, 915 rows, 7 datasets, 6 relationships (2 cross the databases: `tickets_to_customers`, `tickets_to_products`), 3 metrics, 2 verified queries (each on one database), 5 value phrases.
- **Questions.** 18 in 8 categories: 12 need both databases, 4 need one, 2 expect `cannot_answer` (`web_sessions` has no declared relationship).
- **Databases.** `<BENCHMARK_DB_NAME>_two_sources` and `<BENCHMARK_DB_NAME>_two_sources_support`, each with its own read-only login and its own connection (`Benchmark: Knecta two sources (ERP)` and `(Support)`).
- **Install, reload, restore, uninstall** work on all its databases and connections. Install and restore also prove both crossing relationships with the product's recheck, as the signed-in user; a relationship that does not pass fails the operation. `GET /api/benchmarks/suites/:key` adds `sources: [{ key, title, tables, databaseName }]` (`null` for a suite of one database).
- **Arms.** Only `mode: "ontology"` with gold semantics. A `schema_only` or `generated` arm is 400 `INVALID_BENCHMARK`; `POST .../suites/:key/generated` is 409 `GENERATED_SEMANTICS_NOT_SUPPORTED`.
- **Grading.** A reference statement joins both schemas, which no warehouse can run. Each table is read whole, as text, into an in-memory DuckDB (at most 50,000 rows) and typed from the pack's DDL; the reference runs there, at most 60 s per statement (past it the trial is an `error`). An answer's final statement is run again on its connection. A combined answer re-runs its last successful part queries and its stored combine statement through the agent's own combine, with no model call. At most 10,000 result rows are compared. `declared_joins` also checks the joins of the combine.
- **Component checks** resolve join paths across the connections.

The paid benchmark of this suite has not been run (no LLM key).

### 4.8 Jobs and steps (#829)

Suite, generated-variant and public-pack operations run on the job module (`apps/api/src/common/jobs`): one row of `benchmark_suite_jobs` per install and slot (`suite`, `generated`), holding only the latest operation. Component checks keep their steps and claim on `benchmark_check_runs`. The responses carry them as `progress` ([API.md](../API.md), "Benchmarks"). Step keys and codes are stable (`suites/suite-job-steps.ts`).

| Job `kind` | Steps, in order | Skip codes (step `skipped`) | Failure codes (step `failed`) |
|---|---|---|---|
| `install`, `reload_data`, `restore` | `create_database`, `load_data` (tables), `create_connection`, `create_model`, `build_ontology`, `index_values` (percent); `delete_generated` only for a restore with `removeGenerated` | `unchanged` (reload: connection, model, ontology; restore: connection), `value_index_off`, `nothing_to_delete` | `insufficient_privilege`, `embeddings_unavailable`, `embeddings_incomplete`, `relationship_not_confirmed`, `ontology_failed`, `value_index_failed`, `in_use` |
| `uninstall` | `delete_generated`, `delete_ontology`, `delete_model`, `delete_connection`, `drop_database` (databases) | `nothing_to_delete` | `insufficient_privilege`, `in_use` |
| `generate` | `generate_model` (the run's percent), `build_ontology`, `score` | `no_gold_model` | `agent_failed`, `embeddings_unavailable`, `embeddings_incomplete`, `ontology_failed`, `value_index_failed` |
| `remove_generated` | `delete_ontology`, `delete_model` | `nothing_to_delete` | `in_use` |
| `pack_install` | `download` (bytes), `verify`, `load_data` (tables), `check_reference_sql` (questions) | `already_downloaded` | `download_failed`, `checksum_mismatch` (on `verify`), `insufficient_privilege`, `pack_empty` |
| `pack_uninstall` | `delete_generated`, `delete_connection`, `drop_database`, `delete_files` | `nothing_to_delete`, `files_kept` | `insufficient_privilege`, `in_use` |
| Component checks | `context_pack_recall` (questions), `join_paths`, `value_index_matches`, `semantic_model_vs_gold` | `inconclusive`, `not_applicable` | none of their own |

Any step or job can also carry `internal` (an unexpected error) or `interrupted` (its process stopped). A failure code never carries a message; the message is on the install row or in the check run's `results.error`.

**Uninstalls** (suite, generated variant, public pack) answer 202 and run in the background. A suite or pack is `uninstalling` until its row is gone (`not_installed`), or `failed`; the same request goes on with what is left, and a step whose target is already gone is `skipped`. Whatever would refuse an uninstall (a live benchmark, something else using the connection or a model) is checked before anything is removed.

![A suite being uninstalled: the steps, what is already removed and the current step](../ux/screenshots/web-benchmarks-suite-uninstalling-desktop-dark.png)

**Claim and sweep.** A job has a claim token and a heartbeat. Any API process ends one whose claim was given back or whose heartbeat is over 2 minutes old; a job with a recent heartbeat is left alone. An ended suite or pack operation leaves the install `failed` (Retry starts it again through every step); a generated variant goes back to `ready` or `failed` as in §4.3. A busy install with no job (started by a version before #829) is failed after an hour without a write. Component checks use the same rule for a run, which ends `failed` with `interrupted`.

## 5. Editing the suite and restoring factory settings

![Suite page: layers, changes from factory, restore](../ux/screenshots/web-benchmarks-suite-desktop-dark.png)

The suite page (`/admin/settings/benchmarks/suites/:key`) shows the four layers of an installed suite and what the owner can do with each:

| Layer | Editable | How |
|---|---|---|
| Data | No | It is the ground truth of the reference answers. **Reload data** re-creates it from the pack (409 `SUITE_INCOMPLETE` when the install or an uninstall did not finish). |
| Semantic model | **Yes** | The existing semantic model editor (`PATCH /api/semantic-models/:id`, permission `semantic_models:write`, answers 422 when the model is invalid). |
| Ontology | **Yes** | Rebuilt from the edited model with the existing `POST /api/ontologies/:id/rebuild` (in the background; the suite install calls `OntologiesService.rebuild` and waits: keeps the ontology id, schedules the value index, re-validates verified queries); verified queries edited through the existing endpoints. |
| Questions and reference answers | No | Fixed per suite version, so results stay comparable. |

**Factory or modified.** At install the server stores `factoryModelHash` (SHA-256 of the canonical JSON of the gold model) and `factoryExamplesHash` (of the verified examples). The suite is **modified** when the current hashes differ. `GET /api/benchmarks/suites/:key/changes` returns the differences by element (dataset, field, relationship, metric, verified example) with the factory value and the current value. A model edited after the last ontology build is reported as "ontology out of date" with a Rebuild action; a benchmark cannot start on an out-of-date ontology. **Decision (BM.6, #243): a hash of the model stored at each build.** `ontologies.source_model_hash` holds the canonical SHA-256 of the semantic model the graph was last built from; `OntologiesService.create` and `rebuild` set it when the build succeeds (any ontology, not only a suite's). The ontology is out of date when that hash differs from the hash of the model now (`model_changed`), or when it is null because the ontology was built before the column existed (`build_not_recorded`; a rebuild sets it). A hash rather than timestamps: a model saved again unchanged, or edited and edited back, is not reported, and the same function gives the factory hash. The hash (`hashSemanticModel` in `apps/api/src/semantic-models/utils/semantic-model-hash.ts`, with tests) sorts object keys and the arrays whose order has no meaning (`semantic_model`, `datasets`, `fields`, `relationships` and `metrics` by name; `custom_extensions`, `dialects`, `synonyms`, outer `unique_keys` by value) and keeps the order of `primary_key`, `from_columns` and `to_columns`. Verified examples are hashed as a set of question, SQL, notes and status (`hashVerifiedExamples`); disabling a factory example is a modification. `changes` also lists model-level properties (name, description, AI context) with kind `model`, so a modified state never has an empty change list.

**Every benchmark records its semantics.** `benchmarks.semanticsState` is `factory` or `modified` (or `generated`, §4.3), with `semanticsFingerprint` (a SHA-256 of the suite key and version, the two hashes and the data fingerprint, plus the generated variant's model hash and cache key when an arm runs on it; one helper, `suites/semantics-fingerprint.ts`, computes it for benchmarks and component-check runs alike, so both carry the same value on the same semantics; the ontology must be built from the current model before a benchmark starts). The list, the scorecard and the compare page show it. Comparing a factory run with a modified run is allowed and is the point of the feature; the compare page states that the semantics differ.

**Restore factory settings.** `POST /api/benchmarks/suites/:key/restore` (permission `benchmarks:run`, confirmed in the UI with `useConfirm`):

1. Refuses with 409 while a benchmark on the suite is queued or running.
2. Replaces the semantic model with the pack's gold model (its version goes up by one, recorded in the [change history](CHANGE-HISTORY.md)), replaces the verified examples, reloads the data, rebuilds the ontology and the value index.
3. Records the pack's version on the install, so a suite installed at an older pack version can start a benchmark again (409 `SUITE_VERSION_MISMATCH` until then).
4. Keeps the ontology id, so existing benchmark results stay linked. Keeps every past benchmark, with the semantics it ran on.
5. Leaves the **Available in the Data Agent** switch as the owner set it.
6. Touches nothing outside the suite: no other connection, model, ontology or setting.
7. Keeps the generated variant (§4.3) unless the body says `{ "removeGenerated": true }`.
8. Writes an audit event `benchmark.suite_restored`.

Uninstall (`DELETE /api/benchmarks/suites/:key`, 202, in the background, §4.8) removes the database, connection, model and ontology, and the generated variant's model and ontology; benchmark results are kept and show "suite not installed". If a semantic model that a user made (not one of the suite's two) uses the suite's connection, uninstall answers 409 and removes nothing; delete that model first. Likewise, if a user built another ontology on one of the suite's models, uninstall, `DELETE .../generated` and restore with `removeGenerated` answer 409 `SEMANTIC_MODEL_IN_USE` before anything is removed, and 409 `RUN_IN_PROGRESS` while a run of one of these models is live. Public pack uninstall does the same for both. The ontologies are deleted through the background deletion, waited for inside the job (`OntologiesService.deleteAndWait`), and after them the semantic models with their runs and traces (`SemanticModelDeletionService.removeSemanticModelAndWait`); a deletion that stops fails the step.

## 6. Ontology availability in the Data Agent

![Ontologies list with the "Available in the Data Agent" switch column; one ontology is being deleted and shows "No longer available"](../ux/screenshots/web-ontologies-deleting-desktop-dark.png)

*The switch on the Ontologies list (sample data). An ontology that is being deleted has none.*

A new switch on every ontology, **Available in the Data Agent**. It is a general feature, not only for benchmarks: it lets an owner keep a draft, a retired or a benchmark ontology out of people's way without deleting it.

- Column `ontologies.data_agent_enabled boolean not null default true`. The switch is a property of the ontology, so it applies to everyone who has access to it ([access control](ACCESS-CONTROL.md)).
- `PATCH /api/ontologies/:id` (added for this switch) takes `{ "dataAgentEnabled": boolean }` (permission `ontologies:write`) and writes the audit event `ontology.data_agent_availability_changed` with the id and the new value (house style: `ontology.rebuilt`, `verified_query.created`).
- `GET /api/ontologies` and `GET /api/ontologies/:id` return the field; the list accepts `?dataAgentEnabled=true|false`.

When the switch is off:

| Surface | Behaviour |
|---|---|
| New chat (web) | The ontology is not offered in the picker. |
| `POST /api/data-agent/chats` | 409 with `code: ONTOLOGY_NOT_AVAILABLE`. `DataAgentService.createChat` already answers 409 for an ontology that is not ready, and the exception filter uses a `code` field in the response body when there is one. |
| Existing chats on it | Readable. Sending a message is refused with 409 and the chat shows a notice. Shared links keep working. |
| Access to the ontology | Checked before this switch, and also for benchmarks ([§8.1](#81-trials)). |
| MCP `list_ontologies` | Not listed, also when `includeAll` is set (`McpToolsService.listOntologies`). |
| MCP `get_ontology`, `get_dataset_schema`, `ask_question` | Refused with the error an unknown ontology gives: `not_found` (`loadReadyOntology` in `apps/api/src/mcp/mcp-tools.service.ts`). |
| Ontology pages, graph, rebuild, value index, verified queries | Unchanged. |
| Benchmarks and component checks | **Still run.** The benchmark runner is the only caller that may answer on a switched-off ontology, and only for a chat it created itself. |

The check lives in one place (a guard function in the Data Agent service used by chat creation, `createMessagePair`, the stream endpoint and the MCP tools), with an architecture test that no other caller sets the bypass.

Benchmark suite ontologies install switched off. The ontologies list marks them with a "Benchmark suite" chip (BM.29, #300): `GET /api/ontologies` and `GET /api/ontologies/:id` return `benchmarkSuiteKey`, the key of the suite install whose gold ontology or generated variant it is, or `null`. It is read-only and derived from `benchmark_suite_installs`; no column was added.

## 7. Component checks (no chat model calls)

Checks of the stages that feed the agent. They are cheap enough to run on demand and after any ontology edit. Embedding calls are still made where the stage uses them.

| Check | What it measures | How it is graded |
|---|---|---|
| Context-pack recall | For each question with reference SQL: are all tables of the reference SQL in the pack that `GroundingService.buildContextPack` (`apps/api/src/ontologies/grounding/grounding.service.ts`) returns? | Recall per question, strict recall (share of questions fully covered), mean pack size in datasets and tokens |
| Join paths | For each multi-table question: does `JoinPathResolverService.resolve` (`apps/api/src/ontologies/join-paths/join-path-resolver.service.ts`) return the joins of the reference SQL, with the right fan-out direction? | Exact edge-set match per question |
| Value index matches | Labelled phrases in the pack (`'California'` → `states.state_code = 'CA'`) | Precision and recall of `ValueIndexService.matchQuestion` |
| Semantic model against gold (BM.19) | The suite's generated model (§4.3) against the gold model. The check itself calls no model: it scores the cached variant, and is `skipped` when there is none | Precision, recall and F1 for relationships, metrics and primary keys, with the missed and extra elements |

`POST /api/benchmarks/checks` starts an in-process run with one step per check (§4.8) for a suite; `GET /api/benchmarks/checks/latest?suite=` returns the last one. Results are stored in `benchmark_check_runs` with per-question detail, so a failing question can be opened.

Implementation (BM.7, `apps/api/src/benchmarks/checks/`): three pure graders and `ComponentChecksService`. The reference SQL does not say which side of a join is the many side, so each reference join is matched, by tables and columns, to a relationship of the suite's gold model, which gives its direction; the resolver's edges must equal that oriented set (an `ambiguous` resolution passes when one alternative equals it). Questions whose reference SQL joins through a CTE or subquery, or joins one table twice in different roles, are `skipped`. A value-phrase question passes when the labelled dataset, field and value is among the matches; precision is correct matches over all matches. A check passes only when every graded question passed; a check or question that cannot run is `inconclusive` with a reason. `research` questions (DA4.17) are left out of context-pack recall and join paths: a research answer runs several queries, each with its own context pack and join plan, so one pack or one join set per question would say nothing about it.

Semantic model against gold (BM.19, `apps/api/src/benchmarks/generated/semantic-model-score.ts`; check name `semantic_model_vs_gold`). Tables are named by the last part of a dataset's `source`, lower case, so the generated dataset names need not match gold's.

- **Relationships** match on the unordered pair of `table.column` endpoints, one pair per column of a composite key: direction and name do not count.
- **Primary keys** match on the table and the set of key columns.
- **Metrics** match on the result of their expression on the suite data, not on its text. Each metric becomes `SELECT (<expression>) AS metric_value FROM <its datasets>`, the datasets joined with inner joins along the shortest connection of that model's own relationships; column references written `dataset.column`, `schema.table.column` or `db.schema.table.column` are rewritten to the dataset alias, and an unqualified expression is placed on the one dataset that has all its columns. The SELECT runs on the suite's read-only connection through `DiscoveryService.executeQuery` (read-only validator first). Results are compared to six significant digits; a generated metric matches one gold metric with the same result (a same-name candidate first). A gold metric that cannot be evaluated makes the metrics score `inconclusive`; a generated one that cannot be evaluated matches nothing and is listed with its reason.

- **Default-aggregation matching (SMQ.10).** A gold metric that is a plain aggregate (`SUM(x)`, `AVG(x)`, ...) and that no generated metric matches counts as matched when the generated field it aggregates records the same `default_aggregation`: the model expressed the same thing as a field property instead of a metric. This raises recall only, never precision (no generated metric is added to the matched set). Such matches are reported separately (`matchedViaDefaultAggregation`, figure `metricsMatchedViaDefaultAggregation`), so the value-matched and the default-aggregation-matched gold metrics can be told apart.
- **Structural basis without a warehouse.** When the suite has no readable connection, metrics are matched structurally (normalised expression and datasets) instead of by evaluated value, and the result carries `basis: "structural"` (`"value"` otherwise). It is a weaker basis: it is never reported as a value match.
- **Unique keys and time dimensions (SMQ.10).** Unique keys match on the table and the set of columns, time dimensions on `table.column`; both are scored against gold with precision, recall and F1. A key that is unique in the data but absent from gold counts as extra (it lowers precision) and is listed.
- **Datatype accuracy (SMQ.10).** For each field present in both models, the generated field type is compared with a reference type: the gold model's field type, else the type declared in the pack's `schema.sql` (`generated/suite-column-types.ts`). Accuracy is correct over compared fields. With no reference type at all the entry is `inconclusive`; a field with no type on either side is listed in `missingType` and not compared.
- **Rejected proposals (SMQ.10).** The element rows of the generated model (SMQ.5) give the number of proposals the generation rejected, by kind and reason code (`plain_aggregate`, `duplicate`, ...). It is reported, not graded: the entry `rejected_proposals` is `skipped`.

Each element kind is one entry of the check (`relationships`, `metrics`, `primary_keys`, `unique_keys`, `time_dimensions`): passed when its F1 is 1, failed below, inconclusive when the metrics could not be evaluated. The `datatypes` entry passes at accuracy 1. Precision is matched over generated, recall matched over gold; with nothing generated precision is null and F1 0, and two empty sides score 1. The check's figures are `relationshipsPrecision`, `relationshipsRecall`, `relationshipsF1` and the same for `metrics`, `primaryKeys`, `uniqueKeys` and `timeDimensions`, plus `datatypeAccuracy`, `metricsMatchedViaDefaultAggregation`, `rejectedProposals`, `rejectedRelationships` and `rejectedMetrics`; each entry's `data` lists `missed`, `extra` and, for metrics, `pairs` and `unevaluated`. No metric value is stored.

## 8. Answer benchmarks

### 8.1 Trials

For each trial the runner:

1. Creates a chat owned by the benchmark system user (a follow-up question reuses the chat of its parent question for the same arm and attempt).
2. Calls `DataAgentService.createMessagePair(chatId, content, userId)` and `DataAgentAgentService.executeAgent(chatId, messageId, userQuestion, userId, onEvent, provider, providerConfig)` with the arm's provider and configuration, and collects the events. Both are in `apps/api/src/data-agent/`; the command-line runner makes the same two calls.
3. Reads the message metadata and the `llm_traces` rows of the answer.
4. Grades (§8.2), computes metrics (§8.3) and copies them onto the trial row.

**Access** ([ACCESS-CONTROL](ACCESS-CONTROL.md#9-data-agent)). The chat belongs to the benchmark system user, but the check of access to the ontology uses the administrator who started the benchmark. That person is read again before each trial. If they are deleted, deactivated or no longer an administrator, the benchmark ends `failed` and the pending trials are skipped with reason `starter_not_administrator`.

#### Arms on a registered model (#1395)

An arm names either `modelId`, or `provider` (or `providerId`) with an optional `model`; one form only. Its `modelId` is a registered model ([`LLM-PROVIDERS.md`](LLM-PROVIDERS.md)), so an administrator can compare models before offering them.

- **Who and what.** `benchmarks:run` is enough. The model may be switched off; its provider must be on (400 `PROVIDER_NOT_CONFIGURED`). An unknown model is 400 `MODEL_NOT_FOUND`.
- **As it was at the start.** `start` reads the model once and keeps it in `settings_snapshot.models`, by model id: provider (id, type, name), name at the provider, display name, settings per step, output mode (the way of structured output), context window, prices, and the prices stated on the other models of its provider, because a step can name one. The trials run on that copy, on whichever server. A model that is changed, switched off or deleted during or after the run changes nothing. The context windows, those of its steps included, limit the answer of a call to a quarter ([Output-token limit](LLM-PROVIDERS.md#output-token-limit-da61)).
- **Never in the snapshot:** a key, a header or an address. The address is kept as a keyed hash.
- **The provider is live.** Its credentials are read when a trial runs, so a new key is used, and a key it no longer accepts ends the trial with verdict `error`, reason `provider_error`. A provider that is switched off, deleted, or has another address since is refused with the same reason before any model call: the trials after it would measure something else, or send the key elsewhere. No other model or provider ever answers in its place. Five errors in a row end the benchmark (§8.4), and the headline is withheld. A server keeps a provider for up to 60 seconds, so another server's change can take that long to count.
- **What the API returns.** Each arm has `provider` (the type) and `model` (the name at the provider) as always, and `modelId` and `modelName` (the display name at the start), null for an arm that names a provider. The default label is the display name.
- **Unchanged:** an arm that names a provider, stored benchmarks, compare (arms are matched by ref, then label) and the ontology lift. Two arms are twins for the lift when both are on the same registered model.

Chat lists and counts are per owner (`ownerId`), so benchmark chats owned by the system user do not appear in anyone else's list. Data Agent preferences are per user, and the system user has none.

### 8.2 Grading

The command-line runner grades with `gradeRun` (`apps/api/test/benchmark/lib/grade.ts`) and `compareResultSets` (`lib/compare.ts`): outcome, rows, and for `information` no SQL. The product grades with `gradeTrial` (`grading/trial-grade.ts`) and shares the row comparison and the scorecard code, but **the developer runner keeps its own `gradeRun` and does not apply `declared_joins`**, so the two accuracies can differ on the same answers (`docs/TESTING.md`, "The developer runner"). The rules became named checks in the product. `declared_joins`, and `no_sql` for `cannot_answer`, are additions of the product. Today an outcome of `error` is graded `fail`; the product separates it as the `error` verdict below. Any such change raises the suite version.

| Check | Passes when |
|---|---|
| `outcome` | The answer's outcome (`answer`, `cannot_answer`, `clarification`, `information`) is the one the question expects |
| `rows` | The final SQL, re-run on the suite database, returns the reference rows: equal row count, each expected column matched to an actual column by its values, extra columns allowed, rows unordered unless `orderMatters`, numeric tolerance 1e-6 |
| `no_sql` | For `information` (today) and `cannot_answer` (new): no query was sent to the warehouse |
| `declared_joins` (new) | Every join in the final SQL is a declared relationship (the existing `checkAllQueryJoins` in `apps/api/src/data-agent/agent/utils/join-check.ts`); not applied to a `schema_only` arm |
| `findings` (DA4.17) | A research answer: its report has at least `expectFindings` findings that are not `not_answerable` |
| `unanswered` (DA4.17) | An `expect: partial` question: the report's `unanswered` list names every concept of `unansweredConcepts` (letters and digits, case ignored, as a substring of `what`); without a report it fails |

A trial **passes** when every applicable check passes, whatever the answer text says. The text is never graded.

Verdicts:

| Verdict | Meaning | In the accuracy denominator |
|---|---|---|
| `pass` | Every check passed | Yes |
| `fail` | A check failed. Reason: `wrong_result`, `wrong_outcome`, `agent_error` | Yes |
| `error` | Infrastructure: no model output, provider error after retries, timeout, warehouse unreachable, grader threw | No (counts for cost and health) |
| `skipped` | Cancelled, budget reached, or the run stopped after repeated errors | No |

A public pack replaces the `rows` comparison with its publisher's rule (`bird_ex`, `livesqlbench_soft_ex`, §4.6); the benchmark config records the rule and the scorecard names it.

Result rows of a customer suite are compared in memory and never stored; the trial keeps row counts and the kind of mismatch only. No value is logged or audited.

**Deep research arms (DA4.15, #348).** An arm with `agentMode: deep_research` (stored in `benchmarks.config.arms[]`, absent for standard) answers every trial with the research graph. It is refused on a `schema_only` arm (400 `INVALID_BENCHMARK`, also in the config schema). A research run takes minutes and many model calls, so (DRD.2, #448) a trial of a research arm gets `max(trialTimeoutSeconds, dataAgent.research.maxDurationSeconds + 60)` seconds (`runner/trial-timeout.ts`): the research run's own wall-time cap plus a minute for the report. The value is computed at start and recorded on the arm as `config.arms[].trialTimeoutSeconds` (absent on standard and schema-only arms, which keep `config.trialTimeoutSeconds`); the benchmark detail's `arms[]` show it. A benchmark started before it was recorded falls back to the research cap in its settings snapshot. Give the benchmark a `budgetUsd` that covers `research.budgetUsd` per research trial; the estimate prices research trials on their own (§13, estimate). No paid research benchmark has run (no key provided).

**Investigation of a research arm (#970).** A research arm investigates as the stored `dataAgent.research.investigation.mode` says: with the search-again loop (`tools`, the default), unless `pipeline` is stored. The settings snapshot of a new benchmark holds `tools`, so a compare with an older baseline lists the key under the settings differences. An estimate taken from older research history may understate calls and time. Standard arms and the schema-only control arm never use the loop.

**Research questions (DA4.17).** A Deep research answer is graded on its report (`metadata.research.report`, `docs/specs/DATA_AGENT_RESEARCH.md`), never on its prose. `rows` compares the reference rows with the result of the **primary finding**: its last statement is re-run on the suite database as the final SQL, and `declared_joins` checks the joins recorded by that finding's sub-question. A report with no primary finding fails `rows` (mismatch kind `no_primary_finding`); a primary finding computed in DuckDB, over earlier findings, cannot be re-run on the suite database and is an `error` (`grader_error`), never a pass. `findings` then counts the answered findings. `expect: partial` expects the outcome `answer` plus the `unanswered` check; answering as if the question were whole fails as `wrong_outcome`. The `research` `cannot_answer` question is graded like any other (`outcome` and `no_sql`).

A **Standard answer to a research question** (any arm before the research pipeline exists, and every Standard arm after) is graded on `rows` against the same final table, with no `findings` check: a Standard answer that reaches the final table in one query is right. On the partial question it fails `unanswered` (`wrong_outcome`), because a Standard answer lists nothing it could not answer. The research questions are therefore measurable today, on every arm, and the category's accuracy is not mixed into the others. The developer runner, which has no research report, grades research questions on rows and never passes the partial one.

An ontology suite (§4.5) adds the `reference` check and the error reason `reference_error`: its reference SQL is the owner's verified query, run before the agent; when it fails, the trial is an `error` whatever the arm, and no model is called.

### 8.3 Metrics per trial

`durationMs`, `timeToFirstTextMs`, `llmCalls`, `promptTokens`, `completionTokens`, `costUsd` and `costKnown`, `phaseDurationsMs`, `revisionsUsed`, `retrievalRecall`, `guards` (the recorded outcome of every answer-time guard), `caveatCount`, `fallbackOccurred`, `models` (the models that served the trial). A Deep research answer (DA4.17) adds `resultSummary.research`: `subQuestions` and `queries` (the report's `totals`), `stoppedBy`, `findings`, `answeredFindings` and `unanswered` (counts only; no finding text). The trial page reads it from `GET /api/benchmarks/:id/trials/:trialId`.

**Cost.** A price table in code (`apps/api/src/llm/pricing.ts`, provider, model, USD per million input, cached input and output tokens, effective date), overridable in the `benchmarks.prices` setting. Prices stated on a registered model come between the two: `benchmarks.prices`, then the stated price, then the table ([`LLM-PROVIDERS.md`](LLM-PROVIDERS.md#stated-context-window-and-prices)). Each arm on a registered model has its own prices, kept at the start.

**No price.** A trial of which no call has a price has an unknown cost: `costUsd` null and `costKnown` false, never 0. When only some calls have one, the cost is a lower bound ("at least"). Unknown stays null in every place: the trial, `totalUsd` of a scorecard arm of which no trial has a known cost, `spentUsd`, the estimate, and an empty cell in the CSV. An arm of unknown cost is therefore not ranked as the cheapest. Trials stored as 0 with `costKnown` false, from before #1395, read as unknown.

### 8.4 Order, budget, health

- Trials run one at a time. One benchmark is live at a time per deployment.
- Arms are interleaved question by question in a seeded balanced order, so provider drift and cache warm-up spread evenly across arms.
- Before each trial: if `spentUsd` has reached the budget, the remaining trials are skipped and the benchmark completes. Only known costs count, so the budget cannot stop spend on a model without a price; the estimate says so before the start.
- Five `error` verdicts in a row stop the benchmark as `failed`.
- A trial that exceeds `trialTimeoutSeconds` is stopped and is an `error`.
- **Health gate:** when more than 5% of trials (setting `benchmarks.healthMaxErrorRate`) are `error`, the scorecard is marked `headlineWithheld` with the reason, and every surface shows "Headline withheld" in place of an accuracy figure.
- The runner is crash-safe: state is in the database, every write is conditional, and an interrupted benchmark resumes when the API starts (an `onApplicationBootstrap` hook; no queue library is installed). Token counts come from `llm_traces` (`promptTokens`, `completionTokens`, `totalTokens`).

How the runner (`apps/api/src/benchmarks/runner/benchmarks.service.ts`) applies these rules:

- **Order.** `planTrialOrder` (`runner/trial-order.ts`) runs attempt 1 of every question, then attempt 2, and so on; within an attempt the chains (a question and its follow-ups, or a question alone) are shuffled with the seed. Each chain runs for every arm in turn (a block); the arm order of a block is a seeded permutation rotated by one per block, so each arm takes each position equally often. A chain (a first question and its follow-ups, at any depth) is kept together and runs in order, in one chat, for each arm and attempt. `config.orderSeed` rebuilds the same order. Selecting a follow-up also selects all the questions before it in its chain.
- **One at a time.** A trial is claimed (`pending` → `running`, conditional) before it runs, so it runs at most once. `start` takes a PostgreSQL advisory lock while it checks that no benchmark is `queued` or `running` (409 `BENCHMARK_RUNNING`). The runner assumes one API process.
- **Crash.** A trial found `running` when the loop resumes was cut off by a stop or crash. It is recorded as an `error` with reason `interrupted` and is **not** run again, because its model calls may already have been paid for. It counts toward the error rate and the five-in-a-row stop like any other error.
- **Spend.** `spent_usd` is recomputed as the sum of the trial costs after each trial, so a repeated pass cannot count a trial twice. The cost of a trial cut off by a crash or cancel is not known and is not counted.
- **Timeout.** The trial executor stops waiting at `trialTimeoutSeconds` (`error`, `timeout`). The runner also stops waiting 60 seconds later, for a trial stuck outside the agent call, and records the same error. `executeAgent` takes no abort signal: the agent call may finish in the background, and its late result is discarded (the executor writes only while the trial is still `running`).
- **Cancel.** The benchmark becomes `cancelled`, and the running and pending trials become `skipped` (reason `cancelled`). Budget stops skip with reason `budget_reached`, and the error stop with `error_limit`.
- **Giving up.** A loop that fails 10 passes in a row ends the benchmark `failed`: running trials are `error` and pending ones `skipped`, both with reason `runner_gave_up`. If even that cannot be written, the benchmark resumes at the next API start.
- **End.** The scorecard is computed from the trial rows and cached in `summary`. `getScorecard` computes it live while the benchmark is live, and recomputes a cached one of another `SCORECARD_VERSION`. At API start, an ended benchmark without a cached scorecard gets one.
- **Settings snapshot.** `settings_snapshot` holds `dataAgent`, `agentConfigs.dataAgent`, and `benchmarks.prices`, `benchmarks.healthMaxErrorRate` and `benchmarks.modelPrices` (prices stated on the registered models of the arms' providers; absent without any), and `models` (the registered models of the arms, §8.1; absent without any), so the cost and the health gate of a benchmark do not change when the settings do later. It also holds `llm`, the API OpenAI (#1562) and Azure OpenAI (#1563) were called through at the start, so that a compare lists a difference. Each trial reads the settings of its own time. `semantics_fingerprint` is a SHA-256 of the suite key and version, the current semantic-model and verified-example hashes, and the data fingerprint.
- **Telemetry.** Meter `knecta.benchmarks`: counters `app.benchmarks.started` and `app.benchmarks.trials` (attribute `verdict`: `pass`, `fail`, `error`, `skipped`).

## 9. Scorecard

Pure functions in `apps/api/src/benchmarks/scorecard/`, with hand-computed unit tests. Computed live while a benchmark runs; cached in `benchmarks.summary` with a format version when it ends.

Per arm, and per arm × category:

| Metric | Definition |
|---|---|
| Accuracy | passes / (passes + fails), with a Wilson 95% interval |
| All trials pass | Share of questions whose k trials were all judged and all passed |
| Reliability score | Mean over judged trials of: +1 for a pass; 0 for abstaining (cannot-answer or clarification) on a question that expected an answer; −1 for a wrong answer, or for answering a question that expected an abstention |
| Cost | Total, median per trial, per correct answer; "at least" when a price was unknown for a part; null ("unknown") when no price was known |
| Latency | Median and p90 duration; median time to first text |
| Model calls | Median per trial |
| Context-pack recall | Mean retrieval recall |
| Guards | Per guard: how often it fired, and how often firing coincided with a pass |
| Failure reasons | Counts, most frequent first |
| Research (DA4.17) | Over judged trials with a research report: their number, median sub-questions, median queries, and the stop reasons (`stoppedBy`) counted; absent when no trial has a report |

The scorecard also carries `gradingRule` (`{ name, title, description }`, the rule of the `rows` check, `knecta` unless a public pack says otherwise) and `hints` (whether every arm got the pack's hints, `null` when the setting does not apply); both fields are optional, so the scorecard format version is unchanged. The `research` block is optional too, for the same reason.

**Ranking.** Accuracy, then cost per correct answer. Two arms whose intervals overlap are "tied". A score from fewer than 30 judged trials is "provisional".

**Ontology lift.** For each `schema_only` arm and its `ontology` twin: accuracy difference in points, with the questions fixed (control fails, ontology passes) and broken. Twins share provider and model; a question counts as passed by an arm when most of its judged trials passed. No pair: "Not measured" (§14).

## 10. Compare with a baseline

`GET /api/benchmarks/:id/compare?baseline=:otherId`. Same suite key and version, otherwise 409 `BENCHMARK_SUITE_MISMATCH`. Arms are matched by reference, then by label.

- Each delta carries a direction and `withinNoise` (the two 95% intervals overlap). A delta within noise is shown neutral.
- Flipped questions: all-pass to not, and the reverse.
- Both sides show commit, semantics state and settings differences.

How the API applies these rules (BM.12, #249). The pure logic is in `apps/api/src/benchmarks/compare/`.

- **Metrics.** Accuracy, all trials pass, reliability, cost per correct answer, median latency, median model calls and context-pack recall, per matched arm, overall and per category.
- **Noise.** For a rate (accuracy, all trials pass), a delta is within noise when the two Wilson 95% intervals overlap. For any other metric, when the relative change is under 5%; a change from 0 is never noise. `direction` is `better`, `worse`, `same`, or `not_comparable` when a side has no value.
- **Flipped questions.** Read from the scorecard matrix (`all` against any other state), only for questions judged on both sides. Each flip names one trial on each side: a passing one on the all-pass side, and a fail (else an error) on the other.
- **Settings differences.** The dotted keys of `settings_snapshot` whose values differ. Keys only, never values.
- **Default baseline.** Without `?baseline=`, the benchmark's stored `baseline_id` is used (400 `NO_BASELINE` when there is none). Comparing a benchmark with itself is 400 `INVALID_BASELINE`.
- **Remembering a baseline.** `PATCH /api/benchmarks/:id { baselineId }` (`benchmarks:run`; `null` clears it) sets `baseline_id`. The baseline must exist (400 `INVALID_BASELINE`), be another benchmark, and have the same suite key and version (409 `BENCHMARK_SUITE_MISMATCH`). It is audited as `benchmark.baseline_set` with ids only.

## 11. Screens

All pages compose the kit in `apps/web/src/ui`, read colours from the theme only, and use `@mui/x-charts`. Each chart has the same numbers as a table beside or under it. The screenshots above are desktop and dark; each page is also captured at phone width and in light mode in `docs/ux/screenshots/` (`web-benchmarks-<page>-<desktop|phone>-<light|dark>.png`), regenerated with `scripts/ux-screens/web.mjs`.

### 11.1 Benchmarks (`/admin/settings/benchmarks`)

![Benchmarks list](../ux/screenshots/web-benchmarks-list-desktop-dark.png)

**Names and costs on every page below.** An arm on a registered model shows its label and the display name kept when the benchmark started, unless the label already holds the name; any other arm shows its label. A cost no price is known for reads "Unknown", never $0 or a blank; "at least" marks a figure that leaves out calls without a price.

Component checks with their last result and a Run checks action; the table of answer benchmarks (status, suite, arms, top accuracy with interval, ontology lift, spend against budget, start time); the suites with their install state; the public packs (§4.6), each with its publisher, licence and download size, and a **Download and install** button that opens a confirmation stating the source (publisher, homepage, download host), the licence with its note, the size and the grading rule, with a choice between the stratified sample and every question. Nothing is requested until the administrator confirms; a missing checksum or supplied file is shown there and disables the button. A running benchmark shows its progress; an unhealthy one shows "Headline withheld". The page has four sections (Component checks, Answer benchmarks, Suites with the ontology suites `ontology:<id>` and their state, Public packs) and polls every 5 seconds while anything is live.

### 11.2 New benchmark (`/admin/settings/benchmarks/new`)

![New benchmark form](../ux/screenshots/web-benchmarks-new-desktop-dark.png)

Name, suite, categories, arms (label, model, mode), trials per question, budget, trial timeout.

**The model of an arm** (#1395). One **Model** list, grouped by provider, shows the registered models by display name. A model that is off can be chosen and says so; a model of a provider that is off cannot, with the reason. The arm sends `modelId`, never a provider or model name with it. Under "By provider and model name" are the providers without a registered model; such an arm has a second field, **Model name** (empty: the provider's saved model). With no registered model at all, each arm has Provider and Model as before.

![The Model list of an arm: registered models by provider, one of them off](../ux/screenshots/web-benchmarks-new-models-desktop-dark.png)

- The list is `GET /api/llm/providers?scope=all` for a person with `llm_providers:write`. Anyone else gets `GET /api/llm/models`, the models they can use, and a line that says the ones that are off are not listed. If neither can be read, the form says so and offers the providers.
- **Run again** (`?from=`) keeps the form of each arm: `modelId`, or provider and model name. When the model is gone, or its provider is off, the form says which arm and why, and does not start until another model is chosen. When the list is the short one, a model missing from it is kept with a note, and the API decides.
- `MODEL_NOT_FOUND`, and `PROVIDER_NOT_CONFIGURED` for a registered model, are shown as a sentence with the model's name, for the estimate and for the start.
- **Without a price** the spend reads "Unknown", with the arms that have none and the sentence "The budget cannot stop a model without a price." With a price for some arms only, the figure starts with "At least" and the same sentence follows.

![The form for a model without a price: the estimated spend is Unknown](../ux/screenshots/web-benchmarks-new-unknown-price-desktop-dark.png)

Each arm has a **Semantics** select (Gold or Generated; Generated is disabled with the reason when the suite's generated variant is not ready or is stale, and on ontology suites), and the suite choice includes the available ontology suites (`ontology:<id>`). For a public pack with hints (§4.6), a **Give every arm the pack's hints** switch, off by default, sent as `hints` in the estimate and the start and kept by Run again (`?from=`); the detail page's facts line says "hints given to every arm" or "no hints" when the config records it. The side panel shows the number of trials, the estimated spend and time from `POST /api/benchmarks/estimate`, and the start button names the count. Starting asks for confirmation.

### 11.3 Benchmark detail (`/admin/settings/benchmarks/:id`)

![Benchmark detail](../ux/screenshots/web-benchmarks-detail-desktop-dark.png)

Top to bottom: status, suite, commit, semantics state; trials, run health, spend, ontology lift; leaderboard, one card per arm; accuracy by category (bars and figures); accuracy against cost with interval whiskers (an arm without a known cost is in the table under the chart, not plotted); every question for every arm (all pass, mixed, none), where selecting a cell narrows the trials list below to that question and arm; the questions that did not always pass, with the most common reason and a link to a trial; the trials list with filters. Actions: Run again, Compare with…, Export (JSON or CSV), Cancel while live, Delete (with an option to delete the trial chats) when ended. Polls every 5 seconds while live.

### 11.4 Compare (`/admin/settings/benchmarks/:id/compare/:baseline`)

![Compare with baseline](../ux/screenshots/web-benchmarks-compare-desktop-dark.png)

### 11.5 Trial (`/admin/settings/benchmarks/:id/trials/:trialId`)

![Trial drill-down](../ux/screenshots/web-benchmarks-trial-desktop-dark.png)

The named checks, reference SQL beside generated SQL with row counts, the context pack and the join path the resolver returned, guard outcomes, the model calls, and the same question across arms and attempts. "Open full trace" opens the trace in a dialog (the Data Agent's traces panel) and needs `data_agent:read` as well, because prompts can hold indexed values. It calls `GET /api/benchmarks/:id/trials/:trialId/traces` (#281), not the Data Agent's owner-only route; each view is audited as `benchmark.trace_viewed` (ids only). A trial whose chat was deleted says "Chat removed" and still renders from the trial row.

**Retention.** Trial traces follow the Data Agent's period, `dataAgent.diagnostics.retentionDays` (default 90 days; `0` keeps them; [DATA_AGENT.md](DATA_AGENT.md#retention)). After it, the trace of a trial is unavailable. The trial traces route says so: an empty list with `meta.purged: true`, `meta.purgedAt` and `meta.retentionDays` (the list can still hold the newest rows of the answer until a later run deletes them). `traceAvailable` and `trace` on the trial detail only say that a chat and message were recorded, so they do not change. Scorecards, trial rows and their copied metrics are not affected.

The trial detail's `grounding` (BM.27, #293) feeds the context pack and join path sections. It is read only from what the trial already stored, the assistant message metadata the agent wrote; the API makes no LLM call and no warehouse query for it, and it carries dataset and relationship names only, never a value:

```ts
grounding: {
  datasets: { name: string; needed: boolean }[]; // pack order: discovery.packDatasets, else datasetsUsed
  neededKnown: boolean;                           // false without reference SQL (ontology suites, expect questions): nothing marked
  joinPath: { from: string; to: string; relationship: string }[] | null;
} | null
```

- `needed`: the dataset's name or source table is one the question's reference SQL reads (table keys, as context-pack recall in §7).
- `joinPath`: the edges of each step's join tree from `metadata.joinPlan.steps` (`from` the many side, `to` the one side), de-duplicated in step order; for an ambiguous step, only the alternatives' edges the SQL Builder used (`relationshipsUsed`); a version 1 plan uses `joinPaths`. `[]` when every step reads one dataset; `null` when no join plan was recorded or the plan resolved no step (a grounding error).
- `grounding` is `null` for a schema-only arm, a trial without a message (none recorded, or its chat deleted), or a message with neither pack datasets nor a join plan. The page then says "Not recorded".

### 11.6 Suite (`/admin/settings/benchmarks/suites/:key`) and ontology availability

See §5 and §6.

## 12. Data model

| Table | Purpose | Key columns |
|---|---|---|
| `benchmark_suite_installs` | One row per installed suite | `suite_key` (unique), `suite_version`, `status` (installing, ready, failed, restoring, reloading, uninstalling), `connection_id`, `semantic_model_id`, `ontology_id`, `database_name`, `factory_model_hash`, `factory_examples_hash`, `data_fingerprint`, `error_message`, `installed_at`, `restored_at`; the generated variant (§4.3): `generated_status` (none, generating, uninstalling, ready, failed), `generated_semantic_model_id`, `generated_ontology_id`, `generated_run_id` (set null on delete), `generated_cache_key`, `generated_settings` (JSON: key inputs, usage, cost), `generated_score` (JSON), `generated_error_message`, `generated_at` |
| `benchmark_suite_jobs` | The latest operation on an install and on its generated variant (§4.8) | `install_id` (cascade), `slot`, `kind`, `status`, `steps` (JSON), `error_code`, `started_by_user_id`, times, `heartbeat_at`, `claim_token`; unique on (`install_id`, `slot`) |
| `semantic_model_runs` (changed) | Token usage of a run (§4.3) | `prompt_tokens`, `completion_tokens`, `total_tokens`, `llm_calls`, `llm_provider`, `llm_model` |
| `benchmarks` | One benchmark | `user_id`, `name`, `suite_key`, `suite_version`, `status` (queued, running, completed, cancelled, failed), `config` (JSON: question ids, arms with their mode and semantics, trials, budget, timeout, order seed), `semantics_state` (factory, modified, generated), `semantics_fingerprint`, `settings_snapshot` (the `dataAgent.*` and `agentConfigs.dataAgent` values at start), `commit`, `spent_usd`, `summary` (cached scorecard), `baseline_id`, timestamps |
| `benchmark_trials` | One trial | `benchmark_id` (cascade), `question_id`, `category`, `arm_ref`, `arm_label`, `trial_index`, `slot`, `status`, `verdict`, `failure_reason`, `expected_outcome`, `outcome`, `checks` (JSON), `final_sql`, `result_summary` (JSON: row counts, mismatch kind), `chat_id` and `message_id` (set null on delete), the metrics of §8.3; unique on (`benchmark_id`, `question_id`, `arm_ref`, `trial_index`) |
| `benchmark_check_runs` | One component-check run | `suite_key`, `suite_version`, `semantics_fingerprint`, `status`, `results` (JSON, per check and per question), `commit`, `steps`, `error_code`, `started_by_user_id`, `heartbeat_at`, `claim_token`, timestamps |
| `ontologies` (changed) | Availability switch; model the graph was built from (§5) | `data_agent_enabled`, `source_model_hash` |

`final_sql` and prompts in linked traces can contain warehouse literals; the trial and trace endpoints carry the permissions of §13.

## 13. API, permissions and settings

Permissions: `benchmarks:read` and `benchmarks:run`, Admin only by default. They follow the `<area>:<action>` style of `ontologies:read`. The existing areas use read, write and delete; `run` is used here because starting a benchmark spends money (`apps/api/src/common/constants/roles.constants.ts`).

| Route | Permission | Notes |
|---|---|---|
| `GET /api/benchmarks/suites` | read (+ `ontologies:read` for ontology suites) | Built-in suites with state, then ontology suites `ontology:<id>` (§4.5; none for an ontology without a semantic model); `?kind=built_in\|ontology` |
| `GET /api/benchmarks/suites/:key` | read | Layers, counts, factory or modified |
| `GET /api/benchmarks/suites/:key/changes` | read | Differences from factory |
| `GET /api/benchmarks/suites/:key/questions` | read | Questions and categories; reference SQL included |
| `POST /api/benchmarks/suites/:key/install` | run (+ `ontologies:write`) | 202; idempotent; 409 `SUITE_BUSY`; a public pack's key answers 409 `PUBLIC_PACK` |
| `POST /api/benchmarks/suites/:key/reload-data` | run (+ `ontologies:write`) | 202; 409 `BENCHMARK_RUNNING` while a benchmark is live, `SUITE_BUSY` while the suite is busy, `SUITE_INCOMPLETE` |
| `POST /api/benchmarks/suites/:key/restore` | run (+ `ontologies:write`) | 202; 409 `BENCHMARK_RUNNING` while a benchmark is live; `{ "removeGenerated": true }` also deletes the generated variant (409 `SEMANTIC_MODEL_IN_USE`, `RUN_IN_PROGRESS`) |
| `DELETE /api/benchmarks/suites/:key` | run | 202; uninstall in the background (§4.8), generated variant included; 409 `BENCHMARK_RUNNING` while a benchmark is live, `SUITE_BUSY` while busy, `SEMANTIC_MODEL_IN_USE`, `RUN_IN_PROGRESS` while a run of one of its models is live |
| `GET /api/benchmarks/suites/:key/generated` | read | Generated variant: status, run tokens, cost, stale, score (§4.3) |
| `POST /api/benchmarks/suites/:key/generated` | run (+ `ontologies:write`) | 202; reuses a current variant (`reused: true`) unless `{ "regenerate": true }`; spends tokens; 409 `SUITE_NOT_READY`, `SUITE_BUSY`, `BENCHMARK_RUNNING`, `GENERATED_SEMANTICS_NOT_SUPPORTED` (a suite with several connections, §4.7) |
| `DELETE /api/benchmarks/suites/:key/generated` | run | 202; removes the generated model and ontology in the background; 409 `SEMANTIC_MODEL_IN_USE` when another ontology uses the model, `RUN_IN_PROGRESS` while a run of it is live |
| `GET /api/benchmarks/public-packs`, `GET /api/benchmarks/public-packs/:key` | read | Public packs (§4.6): source, licence, files with host, size and checksum status, supplied files, blockers, grading rule, hints, sample option, install state |
| `POST /api/benchmarks/public-packs/:key/install` | run | 202; body `{ "acknowledgeSourceAndLicence": true, "sampleSize"?: n \| null }` (400 `VALIDATION_ERROR` without the acknowledgement); 409 `CHECKSUM_UNKNOWN`, `SUPPLIED_FILE_MISSING`, `SUITE_BUSY` |
| `DELETE /api/benchmarks/public-packs/:key` | run | 202; uninstall in the background; `?deleteFiles=true` also deletes the downloads; 409 `SEMANTIC_MODEL_IN_USE`, `RUN_IN_PROGRESS` as for a suite |
| `POST /api/benchmarks/checks`, `GET /api/benchmarks/checks/latest`, `GET /api/benchmarks/checks/:id` | run, read, read | Component checks |
| `POST /api/benchmarks/estimate` | read (+ `ontologies:read` for `ontology:<id>`) | Trials, spend range (null when no arm has a price), time; when an arm uses generated semantics, a separate `generation` line (there is no dedicated generation-estimate route). A `deep_research` arm (DRD.2) is priced from the research-arm trials of the last completed benchmark on the suite that had some (they are kept out of the Standard profile), else from the research caps: low end the Standard median, high end `maxLlmCalls` calls at the Standard p90 tokens per call and `maxDurationSeconds`; no trial above `research.budgetUsd`. `basis.research` (`source`: `last_benchmark` or `research_caps`, `description`, `profile`, `spendCeilingUsd`) says which, and `perArm[].agentMode` marks the arm; both are absent without a research arm |
| `GET /api/benchmarks`, `POST /api/benchmarks` | read, run (+ `ontologies:read` for `ontology:<id>`) | List; start (201, status `queued`; 400 `MODEL_NOT_FOUND`, `PROVIDER_NOT_CONFIGURED`; 409 `BENCHMARK_RUNNING` when one is live) |
| `GET /api/benchmarks/:id` | read | Settings, status, progress, spend |
| `GET /api/benchmarks/:id/trials`, `GET /api/benchmarks/:id/trials/:trialId` | read | Filters: status, verdict, arm, category, question (the web's grid cell sets question and arm). The detail carries `grounding` (§11.5) and `trace` (chat and message ids) only when the caller also has `data_agent:read` |
| `GET /api/benchmarks/:id/trials/:trialId/traces` | read and `data_agent:read` | The trial's full LLM trace, same shape as the Data Agent traces route (which stays owner-only); after the retention period (§11.5), an empty list with `meta.purged`; 404 when the trial has no chat or its chat's `benchmark_id` is not `:id`; audit event (#281) |
| `GET /api/benchmarks/:id/scorecard` | read | Live or cached |
| `GET /api/benchmarks/:id/compare?baseline=` | read | §10; 400 `NO_BASELINE`, `INVALID_BASELINE`; 409 `BENCHMARK_SUITE_MISMATCH` |
| `PATCH /api/benchmarks/:id` | run | `{ baselineId }` (or null): remember a baseline of the same suite and version (§10) |
| `GET /api/benchmarks/:id/export?format=json\|csv` | read | An attachment, not the `{ data }` envelope; **20 per user per minute**, then 429 `TOO_MANY_REQUESTS` with `Retry-After`; audited `benchmark.exported` |
| `POST /api/benchmarks/:id/cancel` | run | 200; 409 `BENCHMARK_NOT_LIVE` once ended |
| `DELETE /api/benchmarks/:id` | run | 204; 409 `BENCHMARK_LIVE` while queued or running (cancel first); `?deleteChats=true` also removes the trial chats |
| `PATCH /api/ontologies/:id` | `ontologies:write` | `dataAgentEnabled` (§6) |

No MCP tool starts, reads or changes a benchmark: it spends money and is an administrator's feature.

System settings, block `benchmarks` (defaults in `apps/api/src/common/schemas/settings.schema.ts`): `enabled` (true), `defaultTrials` (3), `defaultBudgetUsd` (20), `trialTimeoutSeconds` (180), `healthMaxErrorRate` (0.05), `maxArms` (6), `prices` (overrides).

Environment: `BENCHMARK_DB_NAME` (default `knecta_benchmark`): the fixture's database, and the base of the other suites' databases (`knecta_benchmark_scale`, `knecta_benchmark_two_sources`, `knecta_benchmark_two_sources_support`, `knecta_benchmark_bird`, `knecta_benchmark_livesql`, §4.2, §4.7). `BENCHMARK_PACKS_DIR` (default `data/benchmark-packs` under the API's working directory): where public packs are downloaded. `BENCHMARK_PACK_SHA256_<PACK>_<ARTIFACT>`: overrides a public pack file's pinned checksum (§4.6).

Audit events, named in the house style of `ontology.rebuilt` and `verified_query.created` (singular noun, dot, past tense): `benchmark.started`, `benchmark.cancelled`, `benchmark.deleted`, `benchmark.exported`, `benchmark.trace_viewed`, `benchmark.baseline_set`, `benchmark.suite_installed`, `benchmark.suite_restored`, `benchmark.suite_uninstalled`, `benchmark.suite_generated`, `benchmark.suite_generated_removed`, `benchmark.checks_run`, `benchmark.public_pack_installed` (with `outcome` and, on failure, the error class), `benchmark.public_pack_uninstalled`. Audit meta holds ids, names, counts and outcomes: never a question's text for a customer suite, a value, a prompt or SQL.

## 14. The schema-only control arm

A `schema_only` arm measures what the ontology adds. It is a benchmark-only path under `apps/api/src/benchmarks/control/`:

- One model call. The prompt holds the question and a frozen schema dump of the suite database (tables, columns, types, declared keys). No tools, no ontology, no semantic model, no verified examples, no value index. The datasets-only rule of the agent (#736) does not apply to its SQL: there are no datasets to compare with.
- Its SQL goes through `runValidatedQuery` (`apps/api/src/data-agent/agent/utils/validated-query.ts`) like all agent SQL: read-only validator, dry run, at most one repair.
- It never lists datasets, explores relationships or writes Cypher, so the rule "no LLM call navigates the ontology" holds. The declared-join check does not apply, because the arm has no ontology; the scorecard labels the arm "Control".
- The schema dump format is versioned with the suite; changing it changes what "schema only" means and raises the suite version.
- Anything that changes what the model is told and is not the ontology itself (output rules, date handling) is given to both arms.

This path is never reachable from a chat, the SSE stream or MCP; an architecture test enforces it.

How it is built (BM.18, #255):

- **Dispatch.** `TrialExecutor` dispatches on the arm's `mode`: `ontology` calls `executeAgent` (with `{ mode: 'deep_research' }` for an arm whose `agentMode` is `deep_research`, which also marks the trial's pending message, DA4.15; a standard arm keeps the call of before), `schema_only` calls `ControlArmService.run` (`control/control-arm.service.ts`). The control trial still gets a benchmark chat and a message pair, because `llm_traces` rows belong to a message; the chat is bound to the suite ontology for storage only, and the control arm never reads it. The control arm emits the same events as a Data Agent run (`llm_call_*`, `query_database` `tool_start`/`tool_end`/`tool_error`, `message_complete`), so grading and metrics are shared code. `declared_joins` is not applied (`gradeTrial`, `armMode`). An unreachable suite database during the control query is an `error` (`warehouse_unreachable`), as for the agent.
- **Model.** The registered model of the arm as it was at the start, or the arm's provider configuration (settings snapshot plus arm overrides), resolved for the `sql` phase (`LlmService.resolvePhaseConfig`), for both the call and the repair. Traces have phase `control` and purpose `control_sql` or `control_sql_repair`; the control arm awaits their write before the trial reads them.
- **Reply.** One JSON object: `{"status":"answer","sql":"..."}` or `{"status":"cannot_answer","reason":"..."}` (`control-prompt.ts`, `parseControlReply`). Anything else is recorded as the error `invalid_control_output` (a `fail`, `agent_error`), never guessed into an answer. A cannot-answer runs no SQL. SQL that still fails its dry run after the one repair, or that the read-only validator rejects (also after a repair), is the error `query_failed (validate)` and never runs.
- **Today (#855).** The control prompt holds the same line on today's date and relative periods as the agent's prompts (`todayLine`), so both arms read "last month" alike.
- **Clarification.** The control arm has no clarification outcome (the issue limits it to SQL or cannot answer), so the router's clarification and ambiguous-date rules are not given to it; a question that expects a clarification is a fail for the control arm.
- **Shared rules.** `apps/api/src/data-agent/agent/prompts/output-rules.prompt.ts` holds `SQL_DIALECT_NOTES` and `SQL_OUTPUT_RULE` (no artificial LIMIT, NULLs, `DATE_TRUNC` for time groupings, aliases, row order). The router prompt and the control prompt both use them; the router's text is byte-identical to before the extraction (`control/__tests__/output-rules-parity.spec.ts`).
- **Schema dump.** `buildSchemaDump(schema.sql)` (`control/schema-dump.ts`, format 1): one block per table in DDL order, columns with their declared type and `NOT NULL`, then the primary key, unique keys and foreign keys the DDL declares. A relationship the database does not declare (for example `stores.manager_id`) is not in it. The text is stored with the pack (`packs/<key>/schema-dump.txt`, manifest `files.schemaDump`) and is part of the pack fingerprint; a test regenerates it and compares. The built-in pack moved to version 3 for it, so an installed suite of version 2 needs a restore (or reinstall) before the next benchmark; a start on the old version answers 409 `SUITE_VERSION_MISMATCH`.
- **Ontology lift** (`computeOntologyLift`, scorecard version 2). A pair is a `schema_only` arm and an `ontology` arm with the same `provider` and the same `model` setting (both unset counts as the same). `accuracyDeltaPoints` is ontology accuracy minus control accuracy in points (two decimals; null when either arm has no judged trial). Per question judged in both arms, an arm passes when more than half of its judged trials passed; fixed = control fails and ontology passes, broken = the reverse. No pair: `ontologyLift` is null and every surface shows "Not measured".

## 15. Cost and who pays

A benchmark uses the LLM providers configured in Administration. It runs only when an administrator starts it, under a budget, after seeing an estimate. Typical sizes for the built-in suite:

| Run | Trials | Use |
|---|---|---|
| Component checks | 0 chat calls | After every ontology or grounding change |
| Generated semantics (§4.3) | One agent run: one call per table, one for relationships, one for metrics, one quality review, plus one repair and a second review when there is something to repair (16 to 18 for the built-in suite) | Once per suite version, data and generation settings; cached afterwards |
| One category, one arm, one trial | 3 to 18 | A quick look at a fix |
| Full suite, one arm, one trial | 121 | A regression check |
| Full suite, three arms, three trials | 1,089 | A release or model decision |

The implementation is proven with unit and integration tests against a fake provider. Issues in the epic do not require a paid run to be accepted; where a live run would add evidence, the issue says so and reports it as not run.

## 16. Limits

- The built-in fixture is small (13 tables). It finds reasoning and guard regressions, not scale problems; the scale pack (§4.4) addresses that. The scale pack's questions are templated, so their wording is plainer than a person's, and its data is uniform random: it measures retrieval and joins at width, not realistic distributions.
- Reference SQL is written by people and can be wrong. A question whose reference fails to run is an `error` for every arm and is listed.
- Public packs are contaminated to an unknown degree (models have seen them) and have known annotation errors; use them for comparison with the field, not as the headline.
- The two-source suite (§4.7) is small and has one invented story. It checks that answers across connections are right, not how they behave at scale.
- Three trials give wide intervals. The UI says "tied" and "provisional" where that applies.
- Provider drift: compare benchmarks run close together.

## 17. Delivery plan

| Issue | Title | Phase | Prerequisites |
|---|---|---|---|
| #238 | [BM.1] Write the Benchmarks spec and add the UI mocks | 0 · Design | none |
| #239 | [BM.2] Add the "Available in the Data Agent" switch to ontologies | 1 · Foundation | #238 |
| #240 | [BM.3] Ship the built-in benchmark pack inside the API | 1 · Foundation | #238 |
| #241 | [BM.4] Add the benchmark tables, permissions and settings | 1 · Foundation | #238 |
| #242 | [BM.5] Add the LLM price table and per-answer cost | 1 · Foundation | #241 |
| #243 | [BM.6] Install, edit and restore a benchmark suite (API and job) | 1 · Foundation | #239, #240, #241 |
| #244 | [BM.7] Add component checks: context-pack recall, join paths, value index | 2 · Component checks | #243 |
| #245 | [BM.8] Run and grade one trial through the product agent | 3 · Answer benchmark | #242, #243 |
| #246 | [BM.9] Add the benchmark runner: queue, order, budget, health, cancel | 3 · Answer benchmark | #245 |
| #247 | [BM.10] Compute the scorecard: intervals, consistency, reliability, cost, health gate | 3 · Answer benchmark | #245 |
| #248 | [BM.11] Add the Benchmarks API | 3 · Answer benchmark | #246, #247 |
| #249 | [BM.12] Compare a benchmark with a baseline | 3 · Answer benchmark | #247, #248 |
| #250 | [BM.13] Web: Benchmarks page with component checks, runs and suites | 4 · Web UI | #244, #248 |
| #251 | [BM.14] Web: suite page with edit links and "Restore factory settings" | 4 · Web UI | #243, #250 |
| #252 | [BM.15] Web: new benchmark form with spend estimate | 4 · Web UI | #248, #250 |
| #253 | [BM.16] Web: benchmark detail with leaderboard, charts and question grid | 4 · Web UI | #247, #248, #250 |
| #254 | [BM.17] Web: compare page and trial drill-down | 4 · Web UI | #249, #253 |
| #255 | [BM.18] Add the schema-only control arm and ontology lift | 5 · Lift and more suites | #246, #247 |
| #256 | [BM.19] Generated-semantics mode and the semantic model score against gold | 5 · Lift and more suites | #244, #246 |
| #257 | [BM.20] Benchmark your own ontology from its verified queries | 5 · Lift and more suites | #246, #250 |
| #258 | [BM.21] Optional public packs: BIRD Mini-Dev and LiveSQLBench | 5 · Lift and more suites | #256 |
| #259 | [BM.22] Ship a scale pack: a wide synthetic warehouse with exact semantics | 5 · Lift and more suites | #243, #246 |
| #260 | [BM.23] Command line, workflow and repository rules for benchmarks | 6 · Proof | #248, #249 |
| #261 | [BM.24] Prove it end to end and capture the real screenshots | 6 · Proof | #251, #252, #253, #254, #255 |

All issues of the epic are built, except that BM.24 (#261) has no live paid run (see "End-to-end proof"). #295 adds the semantics select and ontology suites to the web form.

Phase 1 issues can run in parallel once the spec is merged; the web issues of phase 4 can start as soon as the endpoints they call exist; phase 5 issues are independent of each other.

## 18. References

The figures and findings quoted from these sources were collected on 2026-12-21. Re-check them before quoting them elsewhere.

- BIRD and BIRD Mini-Dev: https://bird-bench.github.io (the public text-to-SQL benchmark and its Mini-Dev subset; supports the optional public pack, §4)
- LiveSQLBench: https://livesqlbench.ai (a contamination-limited, refreshed SQL benchmark; supports the public pack and the contamination limit, §16)
- BIRD-Interact: https://bird-interact.github.io (interactive text-to-SQL with clarification; supports the clarification outcome and abstention scoring)
- BEAVER: https://beaverbench.github.io, arXiv 2409.02038 (enterprise-schema text-to-SQL; supports the point that a small clean fixture understates real difficulty, §16)
- Spider 2.0: https://spider2-sql.github.io (large enterprise schemas and workflows; supports the scale pack, §4)
- TrustSQL reliability score: https://arxiv.org/abs/2403.15879 (penalises a wrong answer more than an abstention; supports the reliability score, §9)
- AMBROSIA: https://arxiv.org/abs/2406.19073 (ambiguous questions for text-to-SQL; supports the ambiguity and clarification categories)
- "Text-to-SQL Benchmarks are Broken" annotation-error study: https://arxiv.org/abs/2601.08778 (annotation errors in public benchmarks; supports checked reference SQL and listing broken references, §16)
- Paired semantic-layer study: https://arxiv.org/abs/2604.25149 (the same questions with and without a semantic layer; supports the schema-only control arm and ontology lift, §14)
- dbt Labs, semantic layer versus text-to-SQL: https://docs.getdbt.com/blog/semantic-layer-vs-text-to-sql-2026 (a comparison of the two approaches; supports the ontology lift framing, §1)
- Anthropic, "Adding Error Bars to Evals": https://arxiv.org/abs/2411.00640 (confidence intervals and paired comparisons for eval scores; supports P5, §9 and §10)
- tau-bench consistency measure: https://arxiv.org/abs/2406.12045 (repeating a task k times and counting all-trials-pass; supports "All trials pass", §9)
- Databricks Genie benchmarks: https://docs.databricks.com/aws/en/genie/benchmarks (benchmark questions with reference SQL inside a product; supports running benchmarks in the product, §1)
- Snowflake Cortex Analyst evaluations: https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-analyst-evaluations (evaluating a semantic model against labelled questions; supports editing the semantics and measuring the change, §5)
