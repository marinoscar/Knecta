# Agentic data systems: what one design report and its release offer Knecta

This is a research record (issue #1089). It reads one design report about an agentic data system, arXiv:2612.20375 (v2, 19 December 2026), and the open-source release that accompanies it. It asks what in them is worth taking into Knecta, what is not, and where Knecta is already ahead. It is a record, not a specification: how the Data Agent behaves today is in [DATA_AGENT.md](../specs/DATA_AGENT.md) and [DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md), and what is proposed here is a proposal. Nothing in it is built.

**What each date and commit refers to**

| Item | Reference |
|---|---|
| Knecta | Read at commit `bf1933c` on `main` (2026-12-26). |
| The report | arXiv:2612.20375, version 2 of 19 December 2026. |
| The open-source release | Apache-2.0. Read at its commit of 2026-12-20. |

## 1. Summary and recommendation

- **The report mostly confirms Knecta's direction.** Curated meaning in graphs, bounded agent access, staged review before publishing, an independent check, and experience reused only after a person accepts it. Knecta has a counterpart for most of these (section 6).
- **It is not evidence that an automatic improvement loop pays off.** The report has no ablations. Its one measured cross-task lever gains little on the settings nearest to Knecta, and much more on a kind of work Knecta does not do (section 4).
- **The system runs on Neo4j, and its agent writes Cypher.** Knecta also uses Neo4j, but no model writes Cypher. Knecta should keep it that way.
- **Best single idea: metric additivity.** Say on each metric whether its values can be summed again, and check it in code. Knecta has no such property today.
- **Then ideas that need no paid run:** guard calibration from stored data, marking past answers whose definitions changed, and turning reviewed answers into benchmark cases. Each has a limit found while checking the code (section 8).
- **Knecta is stronger on joins, read-only guarantees, datasets-only access and grading** (section 10).
- **The vector query check found no crowding defect on any live path.** It found some loose ends (section 7).

## 2. Method and limits

**What was read.**

- The report: the abstract, sections 1.2 to 5 (design principles, problem formulation, architecture, walkthrough, semantic layer, execution support, improvement loop), the results summary, sections 6.3 to 6.6, the conclusion and the first paragraph of future work.
- The release, about 230,000 lines of Python, in four delegated reviews: (1) graph schema and knowledge model; (2) agent access to the graph, retrieval and the SQL guard; (3) cold-start profiling, configuration, user memory and feedback; (4) runtime, method library, reviewer and tracing.
- Knecta: the specs and source paths cited below, at `bf1933c`.

**What was not read or done.**

- Of the report: the related-work introduction (1.1), the detail of one interactive benchmark (6.2), most of 6.1, and the references.
- Of the release: the reviews read READMEs and key modules, not every file. Tests, slide decks and PDF files in it were not read. Line-level claims about it were not checked a second time.
- Nothing was run, neither the system studied nor any Knecta benchmark.
- Effort is not estimated.

**Names.** The name of the system studied, of its vendor and partners, of its models and framework, and of competing systems are left out on purpose. The report is cited by its arXiv number only. Its parts are called by their role: semantic layer service, method library, execution runtime, independent reviewer, improvement loop. Public academic benchmarks are named, and so is technology that Knecta uses or connects to.

## 3. What the report says

It is a design report. It states three principles:

| Principle | Meaning in short |
|---|---|
| Data-native | Explicit data objects and traceable transformations |
| Intent resolution | Enterprise, user and task context are kept distinct |
| Human-harness co-evolution | Experience is reused only after a scoped review |

**Four components:** an ontology-based semantic layer service; a method library (routing, planning, workflows, atomic operations); an execution runtime (plan, state, artifacts, recovery); and an independent reviewer.

**The semantic layer has three linked graphs.**

| Graph | What it holds |
|---|---|
| Knowledge graph | Business entities, events, relationships and rules, with links to documentary evidence |
| Metadata graph, logical layer | Datasets, metrics, dimensions and calculations, with grain and time window |
| Metadata graph, physical layer | Sources, tables, columns, join keys, partition constraints |
| User graph | Background, durable preferences and conditional reporting rules, each attached to the business asset it applies to, with scope and source evidence |

- In the user graph, the current request beats a stored convention, and a convention never changes a shared definition.
- The agent reads the graphs through MCP tools and writes native Cypher: inspect types, search by text or meaning, follow typed links. Responses are bounded, so truncation is visible.
- Candidate definitions are staged, reviewed, saved and then published. Saving and publishing are separate steps.

**Independent review.** Checks run inside the session during the work. A second review outside the session rebuilds the agreed requirements and marks each as met, partly met, unmet or unverifiable. Missing evidence is kept apart from a wrong result. The reviewer itself is to be calibrated against human-corrected reviews and labelled cases.

**The improvement loop.** Three paths (defect fixing, asset evolution, harness upgrade) and five shared services (observability, revision registry, evaluation catalog, evaluation platform, versioned release). The authors call it "proposed" and "staged". They state that automated case construction, coordinated validation and release control "remain development targets", and that attribution to components and the whole diagnose, validate and release process still need controlled comparisons.

**A rule repeated through the report.** A business event or a correlation in one segment is a lead, not an explanation, until record-level evidence links it. An arithmetic contribution is not a causal claim.

## 4. What the evidence supports (and what it does not)

These are the report's own units and comparison sets. None was verified.

| Benchmark | Set | Reported result |
|---|---|---|
| UCB DataAgentBench | 54 questions | 90.33% general-track pass@1 with a closed-weight model; 82.01% and 85.62% with two open-weight models |
| BIRD-INTERACT, Lite | | First. Clarification success 41.33%, follow-up success 26.67%, normalised reward 36.93 |
| BIRD-INTERACT, Full | | Second. 48.83%, 26.33%, 42.08 |
| MIT KramaBench | 104 challenges over 1,700 files from 24 sources | 68.32 base, 76.82 with experience reuse (+8.50), same model. Human expert reference 76.75; strongest other system 73.70 |
| DAComp-DA | 100 open-ended report tasks | 62.38% base, 63.16% with reuse (+0.78 points); strongest reported baseline 50.84% |
| DataSpace (KDD Cup 2026) | | 92.44% base, 93.90% with reuse (+1.46 points) |

**Limits.**

- There are no ablations. No result says which component earns what.
- The only measured cross-task lever is experience reuse with the model held fixed.
- The authors say that development and evaluation kept apart by source are still needed to show transfer.
- The large reuse gain is on file-wrangling pipelines (KramaBench). That is not Knecta's work. On the settings nearest to Knecta, report writing and verifiable table answers, the gain is 0.78 and 1.46 points.
- DAComp-DA is graded partly by rubric and by comparison with a reference report. Knecta's benchmark grading is deterministic, and no model judges another model's answer ([AGENTS.md](../../AGENTS.md), "Benchmarks rules").

**What follows.** The report supports the shape of a governed data agent. It does not show that Knecta should build an improvement loop.

## 5. What the code shows

This section describes the release, not Knecta. It rests on the four delegated reviews.

### 5.1 Graph engine and storage

- It runs on Neo4j (official Python driver, version range 5.28 to below 7), behind a storage interface.
- A second graph backend runs on the vendor's own cloud warehouse with a graph extension. It is marked beta.
- There is a full-text index per node type (name, synonyms, description). Vectors are node properties, 1,024 dimensions by default.
- Scoped vector search filters by workspace and owner first and then scores cosine similarity exactly, with no approximate index, "so that other users' data cannot crowd out the result". Its cost grows with the vectors in scope. Some older paths still call the vector index.
- One graph is shared by all users. Isolation is by workspace and owner properties.
- Relational state is in SQLite. DuckDB is a read-only data source connector with external access off.

### 5.2 Graph schema as shipped

| Graph | Nodes and relationships |
|---|---|
| Metadata, logical | Domain, Metric, MetricCaliber, Dimension, Dataset, DatasetField, VerifiedQuery |
| Metadata, physical | DataSource, Table (with partition keys), Column |
| Knowledge | Entity (canonical name, type, aliases, identity hash, lifecycle state, source ids) and Event (type, scope, date from, date to, source ids); five relationship kinds: participation (with role), hierarchy, composition, influence, association |
| User | User and UserMemory (type principle, preference, anchored rule or trigger; explicit or implicit; source references; evidence time; status active, needs review or revoked), with "refers to" edges to metrics, dimensions, columns, entities and events |

- **MetricCaliber:** one metric has several formulas, keyed by dataset and time window, each with an expression, an additivity value and a default flag.
- Earlier relationship kinds "related to", "causes" and "about" were removed.
- Two generations of code exist together. A legacy layer holds "strategy cards" (a node distilled from a finished task: trigger conditions, graph path, a SQL template, hit count, success rate, a hot, warm or cold tier; found by vector similarity and reranked with hand-set weights) and a conflict queue. Both are absent from the current schema, and the schema notes say trace nodes were retired.

### 5.3 Documents to knowledge

- Pipeline: store the original, parse and chunk, extract drafts, deduplicate, resolve candidates, merge, embed, build a transaction plan, commit in one graph transaction. All model calls happen before the transaction.
- Entity matching returns match, new or ambiguous. An ambiguous candidate is skipped with a warning, never merged. Merging appends aliases and source ids and fills only empty properties.
- Model-derived metadata has its trust capped, so it cannot replace a manual definition. Otherwise source trust comes from a file-name pattern, which is weak.

### 5.4 Agent access and SQL

- Seven MCP tools: get graph schema, full-text search, vector search, run a graph query (Cypher), SQL read, SQL create, SQL modify.
- Agent-written Cypher is parsed with a real grammar. Updating statements and standalone procedure calls are refused. About 55 functions are allowed. Variable-length relationships, existence subqueries and pattern comprehensions are refused.
- Code adds the tenant scope as predicates on every matched variable. Server parameters override the caller's.
- Graph reads are read-only in three layers: a read-access session, a 10-second transaction timeout, and an `EXPLAIN` first that refuses any statement not reported as a read.
- Results are capped at 1 MB and a row limit, with a truncation flag. There is no token budget on tool results.
- Search results say which literal matched (exact name, synonym, description), never a score.
- SQL read admission: parsed in the source's dialect, exactly one statement, a query, no write or DDL node anywhere.
- There is no dry run, no table or join allow-list, no declared-join check and no limit injection (it fetches one row more than the cap). The model writes joins by hand.
- Read-only enforcement is uneven across connectors. Some rely on the parser alone.
- The agent can reach create, insert and update tools (an admin role and a write scope are needed). They commit at once. An update with no filter is not refused.
- The model sees a 20-row preview. A server-side handle gives later tools the full result.
- Timeout messages tell the model not to shrink the date range or repeat the same statement.
- Weak points the review found: isolation is a predicate on one shared database; the README admits that hiding fields is not a confidentiality boundary; an older retrieval pipeline runs queries with no scope predicate and falls back to an unfiltered 10-hop expansion.

### 5.5 Cold start, memory and feedback

**Cold-start construction.**

- Seven human-gated stages with staging tables (pending, confirmed, skipped), promoted only on completion: domain, dataset, dataset fields, dimension formulas, dimension dictionary, metric formulas, metric dictionary.
- It mines the warehouse query log (last 90 days, at most 1,000 statements) or a folder of SQL files with a SQL parser. Join equalities are resolved through CTEs to physical tables and counted. Statements with literals replaced are hashed; a template seen 10 times with 5 or more projected columns becomes a dataset candidate. Group-by and filter columns count as dimension use. Aliased aggregates become metric candidates.
- Domains come from union-find over join edges; a model names the clusters.
- **Joins are never proven.** They come from logs or name heuristics (suffix patterns, a shared partition column, a Jaccard overlap of 0.3 on sample values). There is no uniqueness or inclusion check.
- A structure fingerprint skips unchanged tables on refresh and never overwrites a column a person edited. Text is embedded again only when its hash changes.

**User memory.**

- A model extracts it per message. An implicit memory needs at least two messages and is allowed only for preferences and triggers. Principles and anchored rules need direct evidence. Evidence ids are checked against the source text.
- Reconciliation takes the nearest five by similarity; a model chooses create, merge or replace; code orders by evidence time. Superseded memories are revoked, not deleted.
- Memories are put at the front of the system prompt, as "must obey" principles or as preferences the current instruction can override. Precedence is prompt wording only. There is no expiry. An implicit memory can become active without a person.

**Feedback into metadata.**

- Four typed cards (metric formula, dimension definition, column meaning, dataset use), screened against existing metadata by search plus a model (clear, similar, conflict or additive). A preview step, then a confirm step that fails if the data changed in between. Writes go to the user's own copy of the metadata graph; a separate sync reaches the shared one.
- Business knowledge detected in chats is shown as cards that the user confirms or dismisses before it is written.

### 5.6 Method library, reviewer, reuse and tracing

- A method is a prose file with a name and a description, and the model picks from the list. It has no typed inputs, outputs or checking criteria. Built-in methods are read-only; custom ones have revision history.
- Workflows cover data fetching, metric analysis (observe, detect anomaly, drill down, attribute), retention, conversion, cohorts, data science on local files, modelling and report reproduction.
- Attribution depends on the metric type. Additive metrics use each part's share of the total change, with positive and negative parts normalised apart when one direction exceeds 30% of the change. Rates and weighted averages are split into structure, level and interaction effects. A bundled script does the arithmetic, not the model.
- An adaptive threshold drops outliers by interquartile range, finds change points and uses the spread of the last stable segment, with a default when data is short. A user's threshold beats a domain's, then the semantic layer's, then the adaptive one.
- Causal attribution extracts business events from documents with a verbatim quote of at most 100 characters, and scores each on time overlap, direction, dimension match and evidence clarity, equally weighted. The output must state mechanism, quote, open doubts and the unexplained share. The scores are plausibility heuristics on inputs a model extracted.
- The reviewer has two parts. A confidence badge per segment comes from one light-model call; no code was found that feeds it back to the agent. A separate review agent builds a requirement map over every turn and judges each requirement, with verdicts pass, partial or fail and a list of insufficient evidence. The agent's own claims of having checked count as unverified. It runs afterwards; nothing is executed again, and records are cut at about 60,000 characters.
- Experience reuse has three channels, all needing a person: patches to custom methods proposed after feedback or a plan edit (each hunk cites the conversation and is accepted on its own), creating a method from a session, and confirming business knowledge.
- A "capture boundary" keeps metric definitions, table choices and reference SQL out of method text. They belong in the semantic layer.
- Tracing is OpenTelemetry. User behaviour is recorded as scores on the trace: steering, plan edit, clarification, copy, follow-up adopted, confidence, proposal accepted. There is no replay.

### 5.7 Where the code differs from the report

| The report describes | The release, as far as it was read |
|---|---|
| Population or eligibility rules, grain, evidence or document nodes | Not in the shipped schema. Evidence is a list of source ids on a node; deleting a document withdraws its id and removes nodes left with no source |
| One semantic layer | Two generations of code, a legacy one and the current one |
| Regression testing of method candidates before release (claimed in the README) | No such code found in the files read |
| An improvement loop with shared services | The report itself calls it proposed and staged |

## 6. How it maps to Knecta

| Their part | Knecta's equivalent | Gap |
|---|---|---|
| Knowledge graph | The business layer: concepts, relationships, rules, domains, synonyms. PostgreSQL is the source of truth and Neo4j a projection ([ONTOLOGY.md](../specs/ONTOLOGY.md), "Business layer") | No dated business events. No evidence reference per concept or rule (none in `apps/api/prisma/schema.prisma`) |
| Metadata graph | The semantic model: datasets, fields, metrics, declared relationships, sources ([SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md)). Logical and physical live in one Ossie document | No metric additivity property. One definition per metric, not several by dataset and time window. No explicit grain or partition constraint (searched in the semantic model spec only) |
| Links between the graphs | Concept mappings (`MAPS_TO`) | None noted |
| User graph | `data_agent_preferences`: user, optional ontology, key, value, source (`DataAgentPreference` in `apps/api/prisma/schema.prisma`) | Flat. Not bound to a metric, concept or dataset. No status, no evidence |
| Staged review, then publish | Review state per element of a semantic model; drafts and suggestions store no element | No separate publish step noted |
| Task-driven exploration | Deep research concept tools and the `retrieve` tool. Knecta's model never writes Cypher ([AGENTS.md](../../AGENTS.md), "Data Agent rules") | By design |
| Independent review | Verifier, answer-time guards, human answer reviews | Four guards stay off until benchmarked: `competingMeasures`, `requirementsCheck`, `answerNumbers`, `sourceChanges` |
| Evaluation platform | Benchmarks with baselines and suite versions; ontology suites built from verified queries ([BENCHMARKS.md](../specs/BENCHMARKS.md)) | Reviews do not become cases by themselves (section 8, item 5) |
| Schema change against meaning change | Ontology Doctor and drift ([ONTOLOGY-DOCTOR.md](../specs/ONTOLOGY-DOCTOR.md)) | None noted |
| Observability | LLM traces, diagnostics, question usage records ([QUESTION-USAGE.md](../specs/QUESTION-USAGE.md)) | No record of behaviour signals such as copy was found |
| Experience reuse | Verified queries and suggested verified queries; a person saves each one | No reusable analysis guidance with its own approval |

**About preferences.** They are not only typed by hand. After a clarification, Knecta saves the reply as a preference with source `auto_captured`, or `auto_assumed` when the user proceeded on the assumption. A preference `auto_capture_mode` sets this to `auto` (the default), `ask` or `off` (`apps/api/src/data-agent/agent/agent.service.ts`, `utils/clarification-preferences.ts`). Preferences go into the Router, Planner and Explainer prompts as text, and the date and competing-measure checks also read them.

## 7. Knecta's vector queries

The release filters before it scores, so that one tenant cannot crowd out another. Knecta shares one graph across ontologies, so the same question applies. Checked in code at `bf1933c`.

| Path | How it searches | Crowding by other ontologies |
|---|---|---|
| Grounding of datasets, fields and metrics: `NeoVectorService.searchScoped` (`apps/api/src/neo-graph/neo-vector.service.ts`), called from `apps/api/src/ontologies/grounding/grounding.service.ts` | Matches by `ontologyId`, exact cosine, then limit | None |
| Grounding of business terms: `apps/api/src/ontologies/grounding/business-terms.reader.ts` | The same exact scoped scan | None |
| Business search over concepts and relationships: `apps/api/src/ontologies/business/business-search.service.ts` | Asks a shared approximate index for 500 candidates, filters afterwards, and falls back to the exact scan | Handled, see below |
| `NeoVectorService.searchSimilar` | Filters after a cut of at most 50 | It would crowd, but nothing calls it |

**The business search fallback.** It scans exactly when the index is missing, and when the index answer is full, every candidate is above the score floor and fewer than the wanted number belong to the ontology. In the other cases the index answer is enough:

- Fewer than 500 candidates came back: the index was read whole.
- The lowest score is below the floor: every node that qualifies is already inside.
- Enough hits came back: they are the ontology's best, as far as an approximate index ranks them.

**Loose ends.**

- `searchSimilar` is deprecated and has no caller in `apps/api/src` or `apps/api/test`. Some test helpers still mock it. Its crowding problem is finding F7 of [data-agent-v2.md](data-agent-v2.md), which scoped search answered.
- `apps/api/src/ontologies/neo-ontology.service.ts` still creates the `dataset_embedding` vector index. Its comment says it is kept for `searchSimilar`. No query in `apps/api/src` was found that reads it.
- Exact scans grow with the number of field embeddings. Grounding latency at the 500-table scale was not checked.
- The indexed business search takes the first hits in the order the index returns rows, with no explicit sort.

No change is proposed beyond removing the unused method and index, after a check that nothing outside the API reads them.

## 8. What is worth taking, in order

"Paid run" means a run that spends model tokens, to build the item or to measure its effect. A change to prompts, routing, grounding or verification is measured before merge, or the PR states that the answer benchmark was not run ([AGENTS.md](../../AGENTS.md), "Data Agent rules"). The owner does not fund paid benchmark runs by default. So items that need none come first, and a behaviour change that is not measured ships behind a switch that is off.

| # | Idea | What Knecta has today | Proposed change | Needs a paid model run? |
|---|---|---|---|---|
| 1 | Metric additivity | No property on a metric | Mark additive, semi-additive or non-additive; check re-aggregation in code | Not to build. To measure its effect, yes |
| 2 | Change analysis built in code | Charts built in code | A contribution split chosen by metric type, in Deep research | To measure, yes |
| 3 | Guard calibration | Guard outcomes, ratings, review root causes stored | A report that compares them | No |
| 4 | Stale-answer marking | Model version per answer; elements used per answer | Mark past answers and shares whose definitions changed | No |
| 5 | Reviewed answers as benchmark cases | Ontology suites from verified queries only | A review with an expected outcome becomes a case | Not to build. Running the suite, yes |
| 6 | Query-log mining | None | Logs propose joins, metrics and dimension use; the SQL proof decides | Generation spends tokens |
| 7 | Asset-bound preferences | Flat preferences | Optional target, status and source message; applied in code | To measure, yes |
| 8 | Implicit quality signals | Ratings; stopped answers | Also record copy, follow-up used, rephrase | No |
| 9 | Knowledge cards from chats | Synonym suggestions on request; "missing concept" insight | Offer detected synonyms and definitions for a person to accept | Yes, detection needs a model |
| 10 | Approved analysis guidance | Model description and `ai_context` reach the prompt | Guidance per ontology or domain, approved by a person | Yes |
| 11 | Smaller items | None | Dated events, evidence references, a "lead versus proof" rule | For the prompt rule, yes |

**1. Metric additivity.** Add it as a Knecta extension on a metric. Code could then refuse, or add a caveat to, a query that sums a non-additive metric again, such as a ratio or an average. It is small and deterministic. The nearest things today are two. The Deep research total check treats only `SUM` and `COUNT` columns as additive (`apps/api/src/data-agent/agent/research/corroboration-sql.ts`). Metric conformance checks that a metric is applied as defined. Neither knows whether a metric may be summed again. A first version could be a caveat only.

**2. Change analysis built in code.** "Why did revenue drop?" could get a contribution split computed in code: share of change for additive metrics, and structure, level and interaction effects for rates. The model would pick the columns and never re-type a number, as for charts. It depends on item 1. The report's rule applies: a contribution is not a cause.

**3. Guard calibration.** The report wants its judge calibrated against human labels. Knecta could compare each recorded guard outcome with ratings and review root causes. **Limit:** a guard that is off records nothing ([DATA_AGENT.md](../specs/DATA_AGENT.md), "Answer-time guards"). Stored data can therefore tune the guards that are on. It cannot say whether a dormant guard could be switched on, unless a deployment has had it on. Testing a dormant guard would need a shadow mode (run, record, do not act), which is a further change, and some of these guards need model output that is not produced while they are off.

**4. Stale-answer marking.** The report keeps dependency records between results and definitions. Knecta stores the semantic model version on each answer and whether the graph was behind the model at that time ([DATA_AGENT.md](../specs/DATA_AGENT.md)). The usage records name the datasets, fields, metrics, concepts and relationships each answer used. Nothing was found that compares these later and marks an old answer or share link. **Limit:** a version number says that something changed, not what. Usage records hold names, not definitions, so this would also need a way to tell which named element changed. Records exist only while `dataAgent.usage.enabled` is on. Verified queries already have their own protection: a rebuild validates them again and disables failures.

**5. Reviewed answers as benchmark cases.** Part of this exists. A reviewer can save a verified query from an answer, and active verified queries are the questions of an ontology suite ([BENCHMARKS.md](../specs/BENCHMARKS.md)). What is missing: a review whose expected outcome is "should refuse" or "should ask" cannot become a case, because an ontology suite holds question and SQL pairs only. An answer review does not feed a suite by itself.

**6. Query-log mining.** Logs could propose joins, metrics and dimension use with counts. Knecta's SQL proof would still decide each relationship, which the system studied does not do. It is already noted as a later epic in [semantic-model-quality.md](semantic-model-quality.md) (section 10) and ranked in [the ontology landscape record](ontology-landscape-2026-12.md). It is large, needs its own epic and needs query-history access per warehouse.

**7. Asset-bound preferences.** Add an optional target (concept, metric or dataset), a status (confirmed or inferred) and the source message. Grounding would apply them in code, and the answer would name them in a caveat. A preference that changes a shared definition would be refused and sent to the business layer. The auto-captured preferences of section 6 are the first candidates for an "inferred" status. Team scope can be skipped: Knecta has roles but no teams.

**8. Implicit quality signals.** Copy, follow-up used and rephrase could be recorded beside ratings. A stopped answer is already recorded (status `cancelled`). They would give an evaluation signal with no paid run. They are weak signals and should not change the agent by themselves.

**9. Knowledge cards from chats.** Detected synonyms and definitions could be offered as suggestions that a person with `ontologies:write` accepts, the pattern of suggested verified queries. Only a signed-in user writes a concept today, and that rule would stay.

**10. Approved analysis guidance.** Partly possible today: the semantic model's description and `ai_context` are put in the context pack (`apps/api/src/ontologies/grounding/grounding.service.ts`). Guidance per domain, with its own approval and a switch that is off by default, would be new. It needs a paid run to prove, and the nearest reported gain is small.

**11. Smaller items.** Dated business events and evidence references could be stored as Ossie annotations. A "lead versus proof" rule could be added to Deep research findings. An `EXPLAIN`-based read-only proof for graph queries is not needed while no model writes Cypher.

## 9. What not to copy

- **A model writing Cypher against the ontology.** Knecta's bounded tools and context packs built in code are the safer design.
- **Automatic asset updates.** Even the system studied asks a person to accept.
- **A model grading another model's answer.**
- **A sandboxed Python method library.** It serves data-lake pipelines, not governed SQL over a semantic model. Prose methods have no contract that code can check.
- **SQL templates learned automatically** ("strategy cards"). The system studied retired them from its current schema.
- **A storage layer over two graph engines, a per-user copy of the metadata graph, an undo stack across SQL and graph.**
- **Tenant isolation by predicates spliced into queries a model wrote.**
- **Write SQL that the agent can reach.**

## 10. Where Knecta is already stronger

- **Joins.** A declared-join check, a join path resolver, and a proof in SQL of each generated relationship (`semanticModel.proveRelationships.enabled`, on by default). A relationship whose check failed cannot be accepted ([SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md)). Relationships that a person imports or edits may be unchecked. The system studied has no join check at answer time and proves no join at construction.
- **Read-only by construction.** A validator before any connection, and `runValidatedQuery` (validator, dry run, at most one repair, row cap) for agent SQL.
- **Datasets only.** A statement reads the datasets of its model and nothing else.
- **No model-written graph query.** Knecta also shares one graph, and isolates by an `ontologyId` filter. The difference is that code writes every query.
- **Deterministic grading.**
- **A check that cannot run is inconclusive, never passed.**

## 11. Open questions

- Would metric additivity fit an Ossie annotation, and what does the 0.3 draft say about it?
- Which warehouses expose query history to a read-only login, and at what cost?
- How many stored answers have both a guard outcome and a human rating or review? Is calibration useful yet?
- Does grounding latency hold at 20,000 field embeddings with exact scans?
- Does anything outside `apps/api/src` read the `dataset_embedding` index of a running deployment?
- Should preferences saved from clarifications stay on by default?

## 12. Sources

**External.**

- arXiv:2612.20375 (v2, 19 December 2026). Section 2 lists the parts read.
- The open-source release that accompanies the report, Apache-2.0, at its commit of 2026-12-20.

**Knecta, at `bf1933c`.**

- [AGENTS.md](../../AGENTS.md)
- Specs: [DATA_AGENT.md](../specs/DATA_AGENT.md), [DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md), [SEMANTIC-MODELS.md](../specs/SEMANTIC-MODELS.md), [ONTOLOGY.md](../specs/ONTOLOGY.md), [ONTOLOGY-DOCTOR.md](../specs/ONTOLOGY-DOCTOR.md), [BENCHMARKS.md](../specs/BENCHMARKS.md), [QUESTION-USAGE.md](../specs/QUESTION-USAGE.md)
- Research records: [data-agent-v2.md](data-agent-v2.md), [semantic-model-quality.md](semantic-model-quality.md), [ontology-landscape-2026-12.md](ontology-landscape-2026-12.md)
- Source: `apps/api/prisma/schema.prisma`, `apps/api/src/neo-graph/neo-vector.service.ts`, `apps/api/src/ontologies/neo-ontology.service.ts`, `apps/api/src/ontologies/grounding/`, `apps/api/src/ontologies/business/business-search.service.ts`, `apps/api/src/common/schemas/settings.schema.ts`, `apps/api/src/data-agent/`
