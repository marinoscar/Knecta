<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/knecta-banner-dark.png">
    <img src="docs/brand/knecta-banner.png" alt="knecta: Ask your databases in plain English. Get answers you can trace." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/marinoscar/knecta/actions/workflows/ci.yml"><img src="https://github.com/marinoscar/knecta/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

**Knecta** (pronounced *"connect-a"*) is an open platform that connects your databases and turns them into an askable knowledge layer. Ask questions in plain English, get trusted answers backed by traceable SQL and full data lineage.

No data for a process yet? Describe the business first and connect the data when it arrives.

<p align="center">
  <a href="docs/UX-DESIGN-SYSTEM.md"><img src="docs/ux/screenshots/web-home-desktop-dark.png" alt="Home page asking what you want to know, with a question box, starter questions, recent chats and items that need attention" width="100%"></a>
  <br>
  <sub>Home: ask a question, pick up a chat, see what needs attention. All screenshots use sample data; the figures in them are not measurements.</sub>
</p>

- **Connect** PostgreSQL, MySQL, SQL Server, Databricks, Snowflake, and Parquet files in AWS S3 or Azure Blob Storage. CSV and Excel files can be imported.
- **Understand** the schema. An agent builds a semantic model over one or several connections, proves its relationships against the data and leaves the decision to you. You can also add to it by hand.
- **Model** the business as an ontology: datasets and joins, plus concepts and relationships in plain sentences.
- **Start from the business** when there is no data: describe concepts in a form, see which data people ask for and [connect it later](#start-from-the-business-before-the-data).
- **Ask** in plain English, across connections too. Answers stream with charts, evidence and caveats.
- **Research** bigger questions as a report with findings and evidence.
- **Trace** every answer to its datasets, joins, filters and time windows.
- **Edit in Excel**: export a semantic model or an ontology as a workbook, change it, and see every change before it is saved ([guide](docs/guides/EXCEL-WORKBOOKS.md)).
- **Keep it healthy**: the [Ontology Doctor](docs/guides/ONTOLOGY-DOCTOR.md) tells you what broke when a source database changes, and how to fix it.
- **Measure** accuracy, cost and speed with benchmarks inside the product.
- **Control AI use**: see the tokens each person, feature and model used, set a daily token budget per person and download the figures.
- **Control access**: share each connection, semantic model and ontology with the people and groups who need it. See [access per item](#access-per-connection-semantic-model-and-ontology).
- **Choose the model**: an administrator registers AI models and who may use each; people pick one for each question. See [choose the model](#choose-the-model).

---

## The Problem

Getting answers from structured data should not require SQL. Today, people wait for analysts to write queries, and analysts spend time working out unfamiliar schemas and checking join logic by hand.

Tools that send a schema and a question to a language model can invent columns, join tables the wrong way and have no way to check their own output. The result looks right but cannot be trusted.

## How Knecta Solves It

Knecta puts an **ontology** between the question and the database. What code can decide, code decides; the language model does the rest inside those limits. Four parts, each answering one question:

```mermaid
flowchart LR
    C["Connection<br>Where is the data?"] --> S["Semantic model<br>What is in the data?"]
    S --> O["Ontology<br>What does the business mean?"]
    O --> A["Data Agent<br>What is the answer?"]
```

<p align="center">
  <a href="docs/guides/HOW-KNECTA-FITS-TOGETHER.md"><img src="docs/ux/screenshots/web-ontology-detail-flow-desktop-dark.png" alt="The ontology page showing how it fits together: the concept Order traced from its connection and table to the answer" width="70%"></a>
</p>

1. **Connect** your data sources. Credentials are encrypted with AES-256-GCM, and you can test a connection before you use it.
2. **Understand** the data. An agent reads tables, columns, types, keys and sample data into a [semantic model](https://en.wikipedia.org/wiki/Semantic_data_model) that records meaning as well as structure.
3. **Say what the business means** in an ontology: concepts, how they relate and which table holds each. It is kept as a graph.
4. **Ask** in plain English. The agent grounds the question in the ontology, writes SQL, checks it, runs it read-only, verifies the result and explains it.

You can also start from the business, with no data yet: describe the concepts, ask, see the data gaps, then connect the data. See [Start from the business](#start-from-the-business-before-the-data).

The whole path, one concept followed from a table to an answer, where to change what, and how to move files in and out: **[How Knecta fits together](docs/guides/HOW-KNECTA-FITS-TOGETHER.md)**.

Why an ontology:

- **No invented columns or joins.** SQL may use only the columns it was given and relationships the model declares. If the data is not there, the agent says so.
- **Join paths come from code.** They are resolved over the graph, across intermediate tables, without a model call exploring the schema.
- **Shared definitions.** Metrics, column names and business terms are written once and used by every question.

---

## Ask: answers you can trace

<p align="center">
  <a href="docs/specs/DATA_AGENT.md"><img src="docs/ux/screenshots/web-agent-answer-card-desktop-dark.png" alt="Answer card with the headline figure, how the question was read, and a bar chart" width="49%"></a>
  <a href="docs/specs/DATA_AGENT.md"><img src="docs/ux/screenshots/web-agent-evidence-desktop-dark.png" alt="Evidence behind an answer: limitations, metric definition, datasets, joins, filters and the matching verified query" width="49%"></a>
  <br>
  <sub>An answer, and the evidence behind it.</sub>
</p>

- **Grounding is code.** Fields, metrics, datasets, join paths and filter values are matched to your question before the model writes SQL.
- **Declared joins only**, with a check for joins that would multiply a total.
- **Read-only execution**, after a warehouse dry run, with at most one repair.
- **Verification and caveats.** Results are checked. Skipped or inconclusive checks, repairs and truncated results are shown.
- **Guards.** The agent refuses when a needed concept is missing, asks when a date field is ambiguous and probes empty results, instead of guessing.
- **Verified queries** approved by a person guide similar questions. **Charts** are built in code from the result rows.
- **Starter questions and follow-ups** are offered without extra model calls. Users can rate answers and ask for a review.
- **Answers across connections:** code decides the split. Each connection gets its own validated read-only query, and Knecta joins the results (DuckDB) only on a declared relationship that passed its check or that a person accepted. It refuses rather than answer from one connection when the question needs two.
- **Live activity:** while it works, the agent shows its steps and model calls, and says when a model call is slow.
- **Diagnostics:** a portable record of each answer, with a redacted level for sharing. Chat owners download their own; administrators find and export every user's (**Administration** → **Answers**, or `app data-agent diagnostics`).
- **Answer reviews:** for a rated or flagged answer, a reviewer can record the root cause and corrected SQL.

<p align="center">
  <a href="docs/specs/DATA_AGENT.md"><img src="docs/ux/screenshots/web-agent-cross-connection-evidence-desktop-dark.png" alt="Evidence of an answer that reads two connections, listing the connections and the join made in Knecta with matched key counts" width="49%"></a>
  <a href="docs/specs/DATA_AGENT.md"><img src="docs/ux/screenshots/web-agent-activity-log-desktop-dark.png" alt="Live activity log while the agent works, with timed steps such as resolving joins and the model writing the query" width="49%"></a>
  <br>
  <sub>An answer that joins two connections, and the agent at work.</sub>
</p>

In short: a router reads the grounded context and, for a simple question, writes the single query (2 model calls in total). Analytical questions go through a planner, SQL builder, executor and verifier. An explainer streams the answer with its caveats and lineage. The full pipeline is in [docs/specs/DATA_AGENT.md](docs/specs/DATA_AGENT.md).

## Answers

<p align="center">
  <a href="docs/specs/ANSWERS.md"><img src="docs/ux/screenshots/web-admin-answers-desktop-dark.png" alt="Answers list with each answer's question, outcome, rating, verified state, model, tokens and duration, with filters and a Download button" width="70%"></a>
  <br>
  <a href="docs/specs/ANSWERS.md"><img src="docs/ux/screenshots/web-admin-answer-desktop-dark.png" alt="One answer with its result, query, conversation, feedback, run facts and the card to save it as a verified query" width="34%"></a>
  <a href="docs/specs/ANSWERS.md"><img src="docs/ux/screenshots/web-admin-answers-insights-desktop-dark.png" alt="Insights tab with the helpful rate, ratings per week, reasons and quality by dataset and by AI model" width="34%"></a>
  <br>
  <sub>The list, one answer, and Insights (sample data).</sub>
</p>

For administrators (**Administration** → **Answers**): see what people asked and improve what Knecta answers.

- **Read and check** every answer with its query, conversation, feedback and run facts.
- **Save good ones as verified queries**, which guide similar questions. A person approves each one.
- **Insights:** helpful rate, reasons for wrong answers, quality by dataset and AI model, and what could not be answered. Tokens and duration, no cost in money.
- **Download** as Excel or CSV. Switches turn off Answers or feedback in chats, and a history length limits how far back it goes.

Details: [docs/specs/ANSWERS.md](docs/specs/ANSWERS.md).

### Question usage

<p align="center">
  <a href="docs/specs/QUESTION-USAGE.md"><img src="docs/ux/screenshots/web-admin-answers-questions-desktop-dark.png" alt="The Questions tab of Answers: suggested verified queries, figures for the period, what people ask and what is used (sample data)" width="49%"></a>
  <a href="docs/specs/QUESTION-USAGE.md"><img src="docs/ux/screenshots/web-admin-answers-suggestions-desktop-dark.png" alt="Suggested verified queries with their reasons, Review and Dismiss, and one dismissed question with Restore (sample data)" width="49%"></a>
  <br>
  <sub>The Questions tab and suggested verified queries (sample data).</sub>
</p>

The **Questions** tab of Answers shows what people ask on each ontology and what Knecta used to answer:

- **Repeated questions**, grouped by what they compute, not by their wording.
- **What is used** and never used: metrics, fields, datasets, concepts and joins.
- **Suggested verified queries.** A person approves each one.

It changes no answer, adds no model call and stores no question, query or value in its records. One switch turns it off. Details: [docs/specs/QUESTION-USAGE.md](docs/specs/QUESTION-USAGE.md).

## Deep research

<p align="center">
  <a href="docs/specs/DATA_AGENT_RESEARCH.md"><img src="docs/ux/screenshots/web-agent-research-report-desktop-dark.png" alt="Deep research report with a summary and findings marked confirmed or inconclusive, each with its evidence and queries" width="49%"></a>
  <a href="docs/specs/DATA_AGENT_RESEARCH.md"><img src="docs/ux/screenshots/web-agent-research-running-desktop-dark.png" alt="Deep research run in progress with its sub-questions, query count and the Answer now button" width="49%"></a>
  <br>
  <sub>The finished report, and a run in progress.</sub>
</p>

For questions one query cannot answer, such as why a number changed.

- The question is split into sub-questions and investigated step by step.
- The answer is a report. Each finding is marked **confirmed** or **inconclusive**, with its evidence and queries, and the report says what it could not answer.
- **Answer now** stops a run and writes the report from what it has.
- Budgets cap queries, model calls, time and spend.
- **Chosen per question.** Standard is the default; pick Deep research in the question box.

Details: [docs/specs/DATA_AGENT_RESEARCH.md](docs/specs/DATA_AGENT_RESEARCH.md).

## Business ontology

<p align="center">
  <a href="docs/specs/ONTOLOGY.md"><img src="docs/ux/screenshots/web-ontology-domains-desktop-dark.png" alt="Business view of an ontology as a graph of domains sized by their number of concepts" width="49%"></a>
  <a href="docs/ONTOLOGY-EXPERIENCE.md"><img src="docs/ux/screenshots/web-ontology-concept-desktop-dark.png" alt="Customer concept with its description, attributes read as sentences, and related concepts in the graph" width="49%"></a>
  <br>
  <sub>Start at the domains, then open a concept.</sub>
</p>

- **Concepts and domains**, with relationships written as sentences. A concept is mapped to datasets once there is data. Mapping status is derived from the mapping, not typed.
- **Business, Mapping and Physical views** of the same ontology.
- **Search by meaning**, explore a concept's neighbourhood, browse by kind, or read the glossary.
- **Import and export** [Apache Ossie](https://github.com/apache/ossie) documents as YAML or JSON, or Excel workbooks. Export a **complete package** (ontology, data links and semantic model) to set up the same ontology elsewhere ([what each file holds](docs/guides/HOW-KNECTA-FITS-TOGETHER.md#files-out-and-back-in-safely)).
- The ontology page shows **how it fits together**, with one of your concepts traced from its connection to an answer, and says where to change what.
- **Built for large models**: screens load slices, so an ontology can hold thousands of concepts.
- With a semantic model, a draft business model is seeded from it. Only people with write access change it.
- **Built from a semantic model in the background**, in five recorded steps with visible progress. A failed or partial build can be retried. A rebuild keeps chats and never changes a business concept.
- The Data Agent always uses the business concepts that match a question.
- **Ontology Doctor:** check-ups on demand, on a schedule or after a change find source changes that broke something, show what they affect and recommend a fix. It changes nothing ([guide](docs/guides/ONTOLOGY-DOCTOR.md)).

<p align="center">
  <a href="docs/specs/ONTOLOGY.md"><img src="docs/ux/screenshots/web-ontology-build-running-desktop-dark.png" alt="Ontology build in progress showing five steps and a percentage" width="70%"></a>
  <br>
  <sub>A build shows where it is.</sub>
</p>

Details: [docs/specs/ONTOLOGY.md](docs/specs/ONTOLOGY.md) and [docs/ONTOLOGY-EXPERIENCE.md](docs/ONTOLOGY-EXPERIENCE.md).

### Start from the business, before the data

You can describe a process before there is data for it, and connect the data when it arrives. The example is supplier management (sample data).

<p align="center">
  <a href="docs/guides/BUSINESS-FIRST-ONTOLOGY.md"><img src="docs/ux/screenshots/web-ontology-concept-form-desktop-dark.png" alt="The New concept form filled in for Supplier: domain, meaning, other names, attributes and relationships" width="49%"></a>
  <a href="docs/guides/BUSINESS-FIRST-ONTOLOGY.md"><img src="docs/ux/screenshots/web-agent-missing-data-desktop-dark.png" alt="An answer saying that Supplier, the contract end date and the supplier risk level have no data, that no query was run and that they were added to data gaps" width="49%"></a>
  <br>
  <sub>1. Describe a concept in a form. 2. Ask: the answer names what has no data.</sub>
  <br>
  <a href="docs/guides/BUSINESS-FIRST-ONTOLOGY.md"><img src="docs/ux/screenshots/web-ontology-data-gaps-desktop-dark.png" alt="The Data gaps tab of a business-only ontology, listing the items without data with the questions that needed them and the number of people" width="49%"></a>
  <a href="docs/guides/BUSINESS-FIRST-ONTOLOGY.md"><img src="docs/ux/screenshots/web-ontology-connect-concepts-desktop-dark.png" alt="Connect concepts to data: the suggested table and fields for Supplier with the reason for each, risk level left with no data, and a button to connect 3 confirmed concepts" width="49%"></a>
  <br>
  <sub>3. See which data people need. 4. Check the suggested matches and confirm.</sub>
  <br>
  <a href="docs/guides/BUSINESS-FIRST-ONTOLOGY.md"><img src="docs/ux/screenshots/web-ontology-connected-graph-desktop-dark.png" alt="The business graph after connecting data: mapped and partly mapped concepts with solid borders, Invoice and Risk assessment dashed with no data yet" width="70%"></a>
  <br>
  <sub>5. The same model with part of its data connected.</sub>
</p>

- **Describe concepts in a form**, in your team's words. No tables, SQL or YAML. You can explore them as a graph and a glossary at once.
- **Ask from the first day.** The Data Agent explains what things mean. For a data question it names what has no data yet and runs no query.
- **Data gaps** shows which missing items people ask for most, as counts only.
- **Connect the data** from a semantic model that describes it. The ontology page lists the four steps. Choose each concept's table (add a missing one to the semantic model and come back), check the suggested matches concept by concept, then connect the confirmed ones with one button. Nothing is written before that. Suggestions do not read your data, so confirm only what you know.
- **The choice of semantic model is for good.** It cannot be changed or disconnected later.
- **No concept is lost**, and every step is in the change history.
- **Who can do what:** describing and connecting need `ontologies:write` (connecting also `semantic_models:read`), and asking needs `data_agent:write` and "Can use" on the ontology. Viewers can ask, but change no ontology.
- **Partial answers** leave out a detail without data and say so first. They are off by default, and their effect on accuracy has not been measured.

Details: [the guide](docs/guides/BUSINESS-FIRST-ONTOLOGY.md) and [the specification](docs/specs/BUSINESS-FIRST-ONTOLOGY.md).

## Semantic models you can review

<p align="center">
  <a href="docs/specs/SEMANTIC-MODELS.md"><img src="docs/ux/screenshots/web-semantic-model-relationships-desktop-dark.png" alt="Relationship review listing each join with how it was found, the result of its proof and its status, with accept and reject actions" width="70%"></a>
  <br>
  <sub>Each relationship shows the proof behind it and waits for your decision.</sub>
</p>

- Each generated relationship is **proven against the data** before it enters the model, and metrics are **dry-run** on the warehouse.
- **Accept or reject** every table, field, relationship and metric.
- **Add and edit by hand:** tables (from the catalog, no AI call), fields, relationships and metrics. Optional AI drafts only fill the form, and nothing is saved without your click.
- **Tables from a query:** for example, one table over two database tables. Write it or draft it with AI and test it read-only in the editor; it needs a primary key. Apart from that AI draft, no prompt holds the query.
- **Several connections in one model:** pick tables from a catalog of your connections. Each table is read on its own connection, and generated relationships between connections are proven first.
- A **run report** says what was kept, rejected or failed, and why.
- **Domains**: the AI suggests a business domain for each table, and people review, edit, merge or move them in the semantic model and in the ontology.
- **AI suggestions** for synonyms and descriptions, guided by a **generation context** you write for each model. Nothing is saved until you save.
- **Imports say what they cost:** before a file takes data from an ontology built on the model, the check lists the concepts that lose it.
- **Schema drift** shows what changed in the database; **regenerate part** of a model without losing accepted or edited elements.
- Documents are checked against **Apache Ossie 0.1.1**, with import and export, also in the 0.3 draft (a development version).

<p align="center">
  <a href="docs/specs/SEMANTIC-MODELS.md"><img src="docs/ux/screenshots/web-semantic-model-query-dataset-tested-desktop-dark.png" alt="New dataset from a query, with the query, a passed read-only test and the first result rows" width="36%"></a>
  <a href="docs/guides/SEMANTIC-MODEL-AUTHORING.md"><img src="docs/ux/screenshots/web-semantic-model-add-dataset-tables-desktop-dark.png" alt="Adding a dataset from a table by picking it from the database catalog" width="62%"></a>
  <br>
  <sub>A dataset from a tested query, or from a table in the catalog.</sub>
</p>

Details: [docs/specs/SEMANTIC-MODELS.md](docs/specs/SEMANTIC-MODELS.md), [reviewing a semantic model](docs/guides/SEMANTIC-MODEL-REVIEW.md), [adding to it by hand](docs/guides/SEMANTIC-MODEL-AUTHORING.md), [models across several connections](docs/guides/SEMANTIC-MODELS-ACROSS-CONNECTIONS.md) and the [quality review](docs/research/semantic-model-quality.md).

## Change history

Knecta records who changed a semantic model or a business ontology and what changed, and lets a person restore it.

- **Every write is a version:** who, when, and each element before and after.
- **Restore one element** (a dataset, field, relationship, metric or concept) or **the whole model or business ontology**. A preview shows what changes and what else it touches.
- **History is never rewritten:** a restore adds a new version.
- **Pin** a version to keep it for good. A setting says how long the others are kept (365 days at first; 0 keeps everything).
- **People only:** no AI tool or connected app can restore.
- **History starts** at the first write or read after the upgrade.

<p align="center">
  <a href="docs/guides/CHANGE-HISTORY.md"><img src="docs/ux/screenshots/web-semantic-model-version-desktop-dark.png" alt="One version of a semantic model: a metric formula and description before and after, with buttons to restore it and to pin the version" width="80%"></a>
  <br>
  <sub>Screenshot with sample data.</sub>
</p>

Details: [the change history guide](docs/guides/CHANGE-HISTORY.md) and [the specification](docs/specs/CHANGE-HISTORY.md).

### Time zones

All dates are stored in UTC. Each person reads them in their own time zone.

- **Choose your zone** under Settings → Profile. Until you do, Knecta uses your browser's.
- **Exact times:** point at a time, or tap it on a phone, to see it with UTC.
- **Date filters** are cut at your midnight, and the Data Agent counts "today" on your day.
- **Schedules** are set as a clock time in a time zone, so 06:00 stays 06:00 when the clocks change.
- **Files and the API** stay in UTC. AI usage and daily token caps count UTC days.

<p align="center">
  <a href="docs/specs/TIME-ZONES.md"><img src="docs/ux/screenshots/web-settings-profile-desktop-dark.png" alt="The Profile page: the time zone search, a preview in local and UTC time, and where the zone is used" width="49%"></a>
  <a href="docs/specs/TIME-ZONES.md"><img src="docs/ux/screenshots/web-admin-ontology-doctor-desktop-dark.png" alt="The Ontology Doctor settings: each check-up schedule with its clock time, time zone, UTC time and next run" width="49%"></a>
  <br>
  <a href="docs/specs/TIME-ZONES.md"><img src="docs/ux/screenshots/web-list-time-tooltip-desktop-dark.png" alt="The Users list with a tooltip on one time, showing the local time and the UTC time" width="49%"></a>
  <br>
  <sub>Screenshots with sample data.</sub>
</p>

Details: [the time zones specification](docs/specs/TIME-ZONES.md).

## Measured, not claimed: benchmarks

<p align="center">
  <a href="docs/specs/BENCHMARKS.md"><img src="docs/ux/screenshots/web-benchmarks-detail-desktop-dark.png" alt="Benchmark scorecard comparing an ontology arm with a schema-only control by accuracy, cost, latency and category" width="49%"></a>
  <a href="docs/specs/BENCHMARKS.md"><img src="docs/ux/screenshots/web-benchmarks-compare-desktop-dark.png" alt="Comparison with a baseline showing changes by category, questions fixed and broken, and settings that differ" width="49%"></a>
  <br>
  <sub>A scorecard, and a comparison with a baseline. Sample data, not a published result.</sub>
</p>

- **Built-in suites**: a fixture suite of 121 questions, a larger scale suite over 121 tables and a two-source suite for answers that span two databases.
- **Deterministic grading.** Result rows and joins are compared with reference answers. No model judges a model.
- A **schema-only control arm** shows what the ontology adds, and you can **compare with a baseline**.
- **Component checks** run with no chat-model spend.
- Your own ontology's **verified queries** can be a suite, and **public packs** can be downloaded by an administrator.
- Run them in the web app, with `app benchmarks`, or with the developer runner (`cd apps/api && npm run benchmark:data-agent`).

Answer benchmarks spend LLM tokens under a budget. Details: [docs/specs/BENCHMARKS.md](docs/specs/BENCHMARKS.md) and [docs/TESTING.md](docs/TESTING.md#benchmarks).

## AI usage and token budgets

Knecta calls AI models for answers, research, semantic models and ontologies. It shows where the tokens go and lets an administrator limit them.

- **Statistics:** tokens by person, feature, model and day, split into five token types: input, cached input, output, reasoning and embeddings. Each person also sees their own.
- **Daily token budgets:** an optional cap of tokens per person per day. **No cap is the default:** nobody is limited until an administrator sets a cap for a person or a default cap for everyone. Administrators are capped like anyone else.
- **Download:** administrators export the figures as CSV or JSON. The file holds token counts only: no prompts and no answers.
- **Retention:** a setting says how long usage is kept (365 days at first; 0 keeps everything).
- **A clear stop:** past the warning level a person sees a notice; at the cap the question box says when they can ask again, and the CLI, the API and AI clients get one clear refusal.
- **Tokens, not money:** the feature shows no cost in money.

<p align="center">
  <a href="docs/guides/AI-USAGE.md"><img src="docs/ux/screenshots/web-admin-ai-usage-desktop-dark.png" alt="The AI usage page for administrators, with totals, the five token types, tokens per day and breakdowns by feature, model and person" width="49%"></a>
  <a href="docs/guides/AI-USAGE.md"><img src="docs/ux/screenshots/web-admin-token-budgets-desktop-dark.png" alt="The Token budgets page, with the default daily cap, the warning level and how long usage is kept" width="49%"></a>
  <br>
  <a href="docs/guides/AI-USAGE.md"><img src="docs/ux/screenshots/web-settings-ai-usage-desktop-dark.png" alt="A person's own AI usage in Settings, with today's tokens against the daily cap and tokens per day" width="49%"></a>
  <a href="docs/guides/AI-USAGE.md"><img src="docs/ux/screenshots/web-chat-budget-reached-desktop-dark.png" alt="A chat at the daily cap, with a notice saying when the person can ask again and the question box off" width="49%"></a>
  <br>
  <sub>AI usage, token budgets and the daily cap (sample data).</sub>
</p>

Details: [the administrator guide](docs/guides/AI-USAGE.md) and [the specification](docs/specs/AI-USAGE.md).

## Choose the model

An administrator decides which AI models answer questions and who may use each one. People with several pick one for each question.

- Several providers, also of one type, each with its own models. A model must pass a test (connection, structured output, tool calling) before it can be switched on.
- One default model that everyone may use. A new model is for administrators until it is shared with people or groups. Administrators share it on the LLM providers page.
- The plus menu in the question box holds Standard or Deep research and the model. With one model there is nothing to choose.
- Every answer shows its model. A model taken away never stops a question: another one the person may use answers, and the chat says so.
- Models inside the company's network can be used through an OpenAI-compatible server.
- Benchmarks compare registered models, those that are off too.

| Provider | Web search | Set with |
|---|---|---|
| OpenAI | Yes | Screen or environment variables |
| Anthropic (Claude) | Yes | Screen or environment variables |
| Azure OpenAI | Yes | Screen or environment variables |
| Snowflake Cortex | No | Screen |
| Databricks | No | Screen |
| Your own server (OpenAI-compatible) | No | Screen |

Search by meaning needs `OPENAI_API_KEY` in the server environment, whichever provider answers. How to set each one up: [the AI providers guide](docs/guides/AI-PROVIDERS.md).

<p align="center">
  <a href="docs/guides/AI-MODELS.md"><img src="docs/ux/screenshots/web-admin-llm-providers-desktop-dark.png" alt="LLM providers, each with its models, who can use them and the default" width="49%"></a>
  <a href="docs/guides/AI-MODELS.md"><img src="docs/ux/screenshots/web-ask-models-desktop-dark.png" alt="The list of models opened from the plus menu of the question box, grouped by provider" width="49%"></a>
  <br>
  <sub>Models per provider, and picking one for a question (sample data).</sub>
</p>

Details: [the AI providers guide](docs/guides/AI-PROVIDERS.md), [the AI models guide](docs/guides/AI-MODELS.md) and [docs/specs/LLM-PROVIDERS.md](docs/specs/LLM-PROVIDERS.md).

## Use Knecta from AI apps (MCP)

Knecta is a remote MCP server. The app signs in with OAuth, you approve what it may do, and you can disconnect it under **Settings** → **Connected apps**.

- **Address:** `<APP_URL>/api/data-agent/mcp` (HTTPS, with `APP_URL` set to that exact address).
- **Tools:** `list_ontologies`, `get_ontology`, `get_dataset_schema`, `list_concepts`, `get_concept` and `ask_question`.
- **Clients:** ChatGPT, Claude (web, desktop, Claude Code), Microsoft Copilot Studio, Microsoft 365 Copilot agents and other MCP clients.

<p align="center">
  <a href="docs/MCP-CLIENTS.md"><img src="docs/ux/screenshots/web-oauth-consent-desktop-dark.png" alt="Consent page where the user chooses what an AI app may do in Knecta" width="60%"></a>
  <br>
  <sub>You approve what an app may do.</sub>
</p>

Setup and troubleshooting: [docs/MCP-CLIENTS.md](docs/MCP-CLIENTS.md). Technical spec: [docs/specs/MCP.md](docs/specs/MCP.md).

## Security and sign-in

- **Sign-in** with Google or Microsoft single sign-on and/or email and password. Passwords need no email service, so they work air-gapped.
- **Access** is limited by an email allowlist and three roles (Admin, Contributor and Viewer), and by [sharing of each item](#access-per-connection-semantic-model-and-ontology).
- **Personal access tokens** for the web API.
- **Encrypted credentials** (AES-256-GCM) for connections and LLM providers.
- **Audit trail** of security and data actions.
- **Read-only warehouse access** for agent queries. Use a read-only database role as well.

<p align="center">
  <a href="docs/guides/PASSWORD-SIGN-IN.md"><img src="docs/ux/screenshots/web-login-password-desktop-dark.png" alt="Sign-in page with email and password, Google and Microsoft" width="49%"></a>
  <a href="docs/SECURITY-ARCHITECTURE.md"><img src="docs/ux/screenshots/web-admin-users-desktop-dark.png" alt="Users administration page with roles, sign-in methods and account status" width="49%"></a>
  <br>
  <sub>Sign-in and user administration.</sub>
</p>

Details: [docs/SECURITY-ARCHITECTURE.md](docs/SECURITY-ARCHITECTURE.md) and [docs/guides/PASSWORD-SIGN-IN.md](docs/guides/PASSWORD-SIGN-IN.md).

### Access per connection, semantic model and ontology

A role says what a person may do. Sharing says to which items.

- A new item is private to its owner. Items that existed before this feature stay shared with everyone until an owner narrows them.
- Share with a person, a group or everyone, as "Can use" or "Can edit". A connection has "Can use" only.
- Administrators see everything, manage groups and have an **Access review** page that shows who can reach what.
- Viewers can ask questions on the ontologies shared with them.
- Public chat links have their own switch. It is off on a new installation.
- The web app, the API and MCP apply the same check.

Knecta has no row-level security. Everyone who can use an ontology sees all the data it reaches.

<p align="center">
  <a href="docs/guides/ACCESS-CONTROL.md"><img src="docs/ux/screenshots/web-access-share-ontology-desktop-dark.png" alt="Share dialog of an ontology with its owner, people and groups and their access" width="49%"></a>
  <a href="docs/guides/ACCESS-CONTROL.md"><img src="docs/ux/screenshots/web-access-review-desktop-dark.png" alt="Access review page listing each item, its owner and who can reach it" width="49%"></a>
  <br>
  <sub>Sharing an ontology and reviewing access.</sub>
</p>

Details: [guide for administrators](docs/guides/ACCESS-CONTROL.md) and [specification](docs/specs/ACCESS-CONTROL.md).

## Phone and command line

<p align="center">
  <a href="docs/UX-DESIGN-SYSTEM.md"><img src="docs/ux/screenshots/web-home-phone-dark.png" alt="Home page on a phone" width="180"></a>
  <a href="docs/specs/DATA_AGENT.md"><img src="docs/ux/screenshots/web-agent-answer-card-phone-dark.png" alt="Answer card on a phone" width="180"></a>
  <a href="docs/specs/DATA_AGENT_RESEARCH.md"><img src="docs/ux/screenshots/web-agent-research-report-phone-dark.png" alt="Deep research report on a phone" width="180"></a>
  <a href="tools/app/README.md"><img src="docs/ux/screenshots/cli-menu.png" alt="Interactive menu of the Knecta command line interface" width="360"></a>
  <br>
  <sub>The web app on a phone, and the CLI menu.</sub>
</p>

The web app works on phone and desktop. The CLI is in [tools/app](tools/app/README.md).

---

## Getting Started

### Prerequisites

- Docker and Docker Compose
- An external PostgreSQL server (the compose files do not include one)
- A sign-in method: Google or Microsoft OAuth credentials, or email and password (on automatically without a provider; otherwise switched on in Administration → Authentication; see [docs/guides/PASSWORD-SIGN-IN.md](docs/guides/PASSWORD-SIGN-IN.md))
- An LLM provider: OpenAI, Anthropic, Azure OpenAI, Snowflake Cortex, Databricks, or [a model server in your own network](docs/guides/PRIVATE-MODELS.md) ([setup guide](docs/guides/AI-PROVIDERS.md))

### Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/marinoscar/knecta.git && cd knecta

# 2. Copy and configure environment variables
cp infra/compose/.env.example infra/compose/.env
# Edit .env: POSTGRES_* (your server), OAuth credentials or INITIAL_ADMIN_AUTH=password, INITIAL_ADMIN_EMAIL,
# secrets, ENCRYPTION_KEY and, optionally, LLM API keys.

# 3. Create the Docker network the API uses to reach PostgreSQL
docker network create devnet

# 4. Start the development stack
cd infra/compose
docker compose -f base.compose.yml -f dev.compose.yml up

# 5. In a second terminal, from the repository root: apply the migrations
npm run db:migrate
```

Before the first sign-in, seed the roles and permissions as described in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

The application is then at **http://localhost:8319**. Snowflake Cortex and Databricks providers are added in Administration, not through `.env`. More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

No database for your process yet? Choose **Ontologies** → **New ontology** → **From the business** and describe it ([guide](docs/guides/BUSINESS-FIRST-ONTOLOGY.md)). No connection or semantic model is needed.

No data to try it with? An administrator installs the Adventure Works sample from **Administration > Sample data** ([what it does](docs/specs/SAMPLE-DATA.md)). The [command-line example](examples/adventure-works/README.md) does it by hand, up to your first benchmark.

### Service URLs

| Service | URL |
|---------|-----|
| Application | http://localhost:8319 |
| API reference | http://localhost:8319/api/docs |
| Neo4j Browser (development) | http://localhost:7474 |

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React, TypeScript, Material UI, MUI X Charts, Vite |
| Backend | NestJS, Fastify, TypeScript |
| Database | PostgreSQL (Prisma ORM) |
| Graph DB | Neo4j |
| Query engine for files | DuckDB |
| AI/Agent | LangGraph, LangChain; OpenAI, Anthropic, Azure OpenAI, Snowflake Cortex, Databricks |
| Auth | Passport (Google and Microsoft), optional email and password, JWT |
| Infrastructure | Docker, Nginx, OpenTelemetry |

## Repository Structure

```
knecta/
  apps/
    api/          # NestJS backend (Fastify adapter)
    web/          # React frontend (Vite)
  docs/           # Specifications and documentation
    brand/        # Logo masters, PNG exports, banners (docs/brand/README.md)
    ux/           # Screenshots and design mocks
  examples/       # Example kits (adventure-works: sample data, model, questions)
  infra/          # Docker Compose, Nginx, observability config
  scripts/        # Validation, migrations and other repo scripts
    brand/        # render-icons.mjs: regenerates every raster brand asset
    ux-screens/   # Regenerates the web and CLI screenshots
  tools/app/      # The CLI
```

## Running Tests

```bash
# Backend tests (Jest + Supertest)
cd apps/api && npm test

# Frontend tests (Vitest + React Testing Library)
cd apps/web && npm test
```

## Documentation

**Specs** (`docs/specs/`)

- [Data Agent](docs/specs/DATA_AGENT.md), [Deep research](docs/specs/DATA_AGENT_RESEARCH.md), [Charts](docs/specs/DATA_AGENT_CHARTS.md), [Answers](docs/specs/ANSWERS.md), [Question usage](docs/specs/QUESTION-USAGE.md)
- [Semantic models](docs/specs/SEMANTIC-MODELS.md), [Ontology](docs/specs/ONTOLOGY.md), [Business-first ontology](docs/specs/BUSINESS-FIRST-ONTOLOGY.md), [Ontology Doctor](docs/specs/ONTOLOGY-DOCTOR.md), [Excel workbooks](docs/specs/EXCEL-WORKBOOKS.md), [Benchmarks](docs/specs/BENCHMARKS.md), [MCP](docs/specs/MCP.md)
- [Database connections](docs/specs/DATABASE-CONNECTIONS.md), [Cloud storage connections](docs/specs/CLOUD-STORAGE-CONNECTIONS.md), [Data import](docs/specs/DATA_IMPORT.md), [Sample data](docs/specs/SAMPLE-DATA.md)
- [LLM providers](docs/specs/LLM-PROVIDERS.md), [AI usage and token budgets](docs/specs/AI-USAGE.md), [Change history](docs/specs/CHANGE-HISTORY.md), [Time zones](docs/specs/TIME-ZONES.md), [Settings](docs/specs/SETTINGS.md), [Notifications](docs/specs/NOTIFICATIONS.md), [Microsoft Entra ID sign-in](docs/specs/AZURE-AD-AUTH.md)

**Guides**

- **[How Knecta fits together](docs/guides/HOW-KNECTA-FITS-TOGETHER.md)**: start here
- [Development](docs/DEVELOPMENT.md), [Architecture](docs/ARCHITECTURE.md), [API](docs/API.md), [Testing](docs/TESTING.md)
- [Security architecture](docs/SECURITY-ARCHITECTURE.md), [Password sign-in](docs/guides/PASSWORD-SIGN-IN.md), [Access control](docs/guides/ACCESS-CONTROL.md), [Device authorization](docs/DEVICE-AUTH.md), [Service access](docs/SERVICE-ACCESS.md)
- [AI clients (MCP)](docs/MCP-CLIENTS.md), [Ontology experience](docs/ONTOLOGY-EXPERIENCE.md), [Business-first ontology](docs/guides/BUSINESS-FIRST-ONTOLOGY.md), [Reviewing a semantic model](docs/guides/SEMANTIC-MODEL-REVIEW.md), [Adding to a semantic model by hand](docs/guides/SEMANTIC-MODEL-AUTHORING.md), [Semantic models across several connections](docs/guides/SEMANTIC-MODELS-ACROSS-CONNECTIONS.md), [Ontology Doctor](docs/guides/ONTOLOGY-DOCTOR.md), [AI usage and daily token caps](docs/guides/AI-USAGE.md), [Change history](docs/guides/CHANGE-HISTORY.md), [Excel workbooks](docs/guides/EXCEL-WORKBOOKS.md), [AI providers](docs/guides/AI-PROVIDERS.md), [AI models](docs/guides/AI-MODELS.md)
- [Snowflake key pair setup](docs/guides/SNOWFLAKE-KEY-PAIR-SETUP.md), [Databricks OAuth setup](docs/guides/DATABRICKS-OAUTH-M2M-SETUP.md), [Models in your own network](docs/guides/PRIVATE-MODELS.md)

**Research** (records of why, not of current behaviour)

- [Data Agent v2](docs/research/data-agent-v2.md), [Deep research](docs/research/data-agent-deep-research.md), [Data Agent field test, December 2026](docs/research/data-agent-field-test-2026-12.md), [Data Agent assessment, December 2026](docs/research/data-agent-assessment-2026-12.md), [Data Agent lessons learned, December 2026](docs/research/data-agent-lessons-2026-12.md)
- [Semantic model quality](docs/research/semantic-model-quality.md), [Ontology landscape](docs/research/ontology-landscape-2026-12.md), [Verified answers and usage analytics](docs/research/verified-answers.md), [Agentic data systems, December 2026](docs/research/agentic-data-systems-2026-12.md)
- [Semantic model authoring](docs/research/semantic-model-authoring.md), [Semantic models across connections](docs/research/semantic-models-across-connections.md), [Datasets from a query](docs/research/datasets-from-a-query.md), [Ontology Doctor](docs/research/ontology-doctor.md) (design records)

**Design and brand**

<img src="docs/brand/knecta-app-icon-512.png" alt="knecta app icon" width="96" align="left">

The **Graph K** mark is the letter K drawn as a knowledge graph: four petrol nodes on two edges that meet at a copper hub. The wordmark is always lowercase **knecta**. The colors are Petrol & Copper.

- [UX design system](docs/UX-DESIGN-SYSTEM.md): colors, typography, the page kit, accessibility and the CLI.
- [Brand kit](docs/brand/README.md): logos, PNG exports, color tokens, regenerating icons (`scripts/brand/`) and usage rules.

<br clear="left">
