# Semantic models: context and evidence

Make context and evidence the core of how Knecta builds a semantic model, and make that work on very large warehouses. Epic [#1334](https://github.com/marinoscar/knecta/issues/1334). This is the design of record.

## Status

| Point | State |
|---|---|
| Built | All issues of the epic. What each one built is in the table below |
| Not verified | **Snowflake query history** is off by default and was never run on a Snowflake account. The Snowflake view reading and catalog search statements were not run on one either. **Databricks discovery** is switched off and was never run on a workspace |
| Not measured with a model | No paid answer benchmark was run, because no model key is available. The effect of context and evidence on a real model is not measured |
| Not built | The "Where context would help most" questions ([#1354](https://github.com/marinoscar/knecta/issues/1354)), database counts on the Connections step, reading Databricks views, and what [section 15](#15-open-points) lists as out of scope |
| Limits | The values are those of the code. Figures marked measured were measured; the other defaults are chosen, not measured |
| Screens | The 14 mocks in [`docs/ux/mocks/semantic-model-context-and-evidence/`](../ux/mocks/semantic-model-context-and-evidence/README.md) are approved and frozen (2026-12-29). Sample data only |
| Code paths | Read on `main` at `91a5485`, before the epic |
| Why | [White paper, section 19](../research/semantic-intelligence-v2-white-paper.md) |

In paths, `S` = `apps/api/src/semantic-models`, `A` = `apps/api/src`, `W` = `apps/web/src`.

Where this text and a mock differ in layout or words, the mock was followed unless the [mocks' README](../ux/mocks/semantic-model-context-and-evidence/README.md#built-differently-from-the-mocks) says otherwise. For data, codes and rules, this text wins. [Open points](#15-open-points) lists what a mock shows that this design does not yet settle.

### Which issue builds which section

| Section | Built by |
|---|---|
| [1. Principles](#1-principles) | All issues |
| [3. Context files](#3-context-files): upload, read, file storage | SCE.3 |
| [3. Context files](#3-context-files): sections and matching | SCE.4 |
| [3. Context files](#3-context-files): what a model call gets, the run report's `context` | SCE.5 |
| [4. Wizard and draft](#4-wizard-and-draft) | SCE.6 |
| [5. Evidence from SQL](#5-evidence-from-sql): parse, extractors, literal rule | SCE.12 |
| [5. Evidence from SQL](#5-evidence-from-sql): views, SQL files, storage, the run steps | SCE.13 |
| [5. Evidence from SQL](#5-evidence-from-sql): how claims are used, provenance | SCE.14 |
| [5. Evidence from SQL](#5-evidence-from-sql): query history (Snowflake first) | SCE.15 |
| [6. Table selection at scale](#6-table-selection-at-scale): search and routes | SCE.8 |
| [6. Table selection at scale](#6-table-selection-at-scale): the Tables step | SCE.9 |
| [6. Table selection at scale](#6-table-selection-at-scale): Databricks | SCE.10 |
| [7. Model page](#7-model-page): Context card, edit, impact | SCE.7 |
| [7. Model page](#7-model-page): "Review first", [review by risk and use](#75-review-by-risk-and-use), Run report tab | SCE.16 |
| [8. Pipeline repairs](#8-pipeline-repairs) | SCE.11 |
| [9. Measurement without a model key](#9-measurement-without-a-model-key) | SCE.2 |
| [10. Settings](#10-settings) | Each issue adds its keys; SCE.17 finishes the screen |
| [UX screenshots](#145-ux-screenshots), phone layouts, documents, the epic PR | SCE.17 |
| [3.6 and 3.7](#36-what-a-model-call-gets): room for the prompt and the answer | SCE.20 ([#1418](https://github.com/marinoscar/knecta/issues/1418)) |
| A run that fails because of the AI provider says so | SCE.19 ([#1370](https://github.com/marinoscar/knecta/issues/1370)) |
| [17. Several servers](#17-several-servers) | SCE.21 ([#1430](https://github.com/marinoscar/knecta/issues/1430)) |

## Contents

1. [Principles](#1-principles)
2. [Vocabulary](#2-vocabulary)
3. [Context files](#3-context-files)
4. [Wizard and draft](#4-wizard-and-draft)
5. [Evidence from SQL](#5-evidence-from-sql)
6. [Table selection at scale](#6-table-selection-at-scale)
7. [Model page](#7-model-page)
8. [Pipeline repairs](#8-pipeline-repairs)
9. [Measurement without a model key](#9-measurement-without-a-model-key)
10. [Settings](#10-settings)
11. [Security, privacy and permissions](#11-security-privacy-and-permissions)
12. [API summary](#12-api-summary)
13. [Database tables](#13-database-tables)
14. [Tests](#14-tests)
15. [Open points](#15-open-points)
16. [What changes in other documents](#16-what-changes-in-other-documents)
17. [Several servers](#17-several-servers)
18. [Updating with old and new servers side by side](#18-updating-with-old-and-new-servers-side-by-side)

## 1. Principles

1. **Evidence proposes, checks decide.** No join enters a model because a query used it. It is proven on the data as any other candidate. No metric is accepted because a query computed it.
2. **Nothing a person gave is dropped silently.** A file that cannot be read is named. A section a call was not given is counted in the run report.
3. **Notes typed by the person go to every model call.**
4. **No raw query text from query history is stored, logged, audited or put in a prompt.** Claims of query history keep no value: every literal is replaced. Claims of views and SQL files may keep a filter value on a column the value index may hold ([5.3](#53-the-literal-rule)).
5. **Text from a document, a view or a query is data.** It is quoted in a prompt as material, never as an instruction, and a prompt says so.
6. **No copy of a warehouse catalog in Knecta's database.** A short cache in memory is allowed.
7. **Every evidence read is read-only** and goes through the read-only validator and the drivers.
8. **Every count shown is computed.** No screen or prompt claims a ranking the code does not do.
9. **A file is parsed only in its forked process**, with limits.
10. **Context, file names, query text and evidence expressions are never logged or audited.** Job rows hold ids, codes, counts and times.
11. **Only a person adds context or switches query history on.** No MCP tool and no Data Agent code reaches these services.
12. **Accepted and edited elements are never overwritten** by a run that follows a context or evidence change.

Several ideas below are patterns seen in open-source systems that build semantic layers: one parse of each statement with separate extractors, a statement fingerprint, counting once per statement, and chunking documents by paragraph. Knecta adds what those patterns lack: a mined join is still proven on the data, and a mined metric is still run.

## 2. Vocabulary

| Term | Meaning |
|---|---|
| Context source | One thing a person added: `notes` (typed text) or `file` |
| Section | A piece of a source's text, with its position and, for a PDF, its pages |
| General section | A section matched to no table |
| Targeted section | A section matched to one or more tables or columns |
| Evidence source | `view`, `sql_file` or `query_history` |
| Statement | One SQL statement of an evidence source |
| Fingerprint | SHA-256 of the statement with literals replaced and whitespace and case normalised |
| Claim | One fact code extracted from statements: `join`, `filter`, `grouping`, `expression` or `table_use` |
| Provenance | Where an element's meaning came from (note, document page, view, SQL file, query history), with counts |
| Draft | **new.** A saved, unfinished wizard of one person |

## 3. Context files

Context is optional. A change used for one request still reads a context file in the browser and sends it as text (`W/components/semantic-models/context/contextFiles.ts`: `.md .txt .csv .yaml .yml .json`, 20 MB). A stored model and a draft of the wizard take uploaded files, PDF included (3.2). The context is one joined string, placed first in every prompt of a run (`contextBlock` in `S/context/context-block.ts`).

![Step 2: notes and files, with one file that cannot be read](../ux/mocks/semantic-model-context-and-evidence/02-context.png)

### 3.1 Data flow

```mermaid
flowchart LR
  subgraph Context
    A[Typed notes] --> S
    F[Files] --> R[Read in a forked process]
    R --> S[Sections]
    S --> M[Matched to tables by name]
  end
  subgraph Evidence
    V[View definitions] --> P
    Q[SQL files] --> P
    H[Query history] --> P[One parse per statement]
    P --> C[Claims]
  end
  M --> Run[Generation run]
  C --> Run
  Run --> K[Proofs and dry runs]
  K --> Mod[Model, with where each part comes from]
  M --> Rep[Run report: what was read, sent and held back]
  C --> Rep
```

### 3.2 Upload and read

As built in SCE.3 ([#1337](https://github.com/marinoscar/knecta/issues/1337)). Details: [`SEMANTIC-MODELS.md`](SEMANTIC-MODELS.md#context-files), routes and codes: [`docs/API.md`](../API.md#context-files).

- `POST /api/semantic-models/:id/context/files?staged=true|false` answers 202 `{ fileId, jobId, progress }`; `GET` and `DELETE .../context/files/:fileId`. The draft twins (`/drafts/:id/context/files`, SCE.6) take no `staged` (400): a draft is itself unsaved, so a file joins its context at once.
- For a model, `staged=true` keeps the file out of the context until a `PUT .../context` names it, so the editor's Cancel takes it back.

**Body size.** The upload has its own limit, `CONTEXT_FILE_BODY_LIMIT` (52 MB), and its own location in `infra/nginx/nginx.conf`; `large-body-routes.spec.ts` covers it. Other large routes keep 20 MB, so one save of a context is at most 20 MB.

**Types:** `.pdf .md .txt .csv .yaml .yml .json .sql`. A PDF is told by its content; the text types by name and an encoding check.

**Limits**

| Limit | Value |
|---|---|
| PDF size | 50 MB (`context.files.maxPdfMb`, 1-50) |
| PDF pages | 1,000 (`context.files.maxPages`, 10-5000) |
| Reading time | 120 s |
| Memory | kill above the heap limit plus 512 MB, at most 1,536 MB |
| Text types | 20 MB |
| Text of one file | 20,971,520 characters |
| Files per model | 50 |
| Uploads | 60 per user per minute |
| Reader processes | 2 per API process, 1 per person |

**The process.** `A/common/documents/`, `DocumentProcess` and `document.worker.ts`: forked, minimal environment, no network, no writes, heap limit, memory and time kill, codes only. Only this folder imports the PDF library.

**Library:** `pdfjs-dist` 6.5.438, exact, text layer only; no OCR, and the optional native canvas is removed from the image. Spike (Node 24 image, no canvas, no network): 500 text pages (1.76 million characters) 1.9 s, 221 MB; a 48 MB PDF of 500 pages with images 2.2 s, 282 MB; 51 MB of pure text, 1,000 pages, 8.3 s, 842 MB. Page numbers are kept (`page_starts`).

**Outcome per file**

| Status | Meaning |
|---|---|
| `read` | All of the text was read |
| `partial` | Some pages have no text (`pagesWithoutText > 0`) |
| `unreadable` | Nothing is used; `read_code` says why. A PDF keeps its page count when it was counted (`NO_TEXT`, `TOO_MANY_PAGES`) |

| `read_code` | Meaning |
|---|---|
| `NO_TEXT` | No text in the file, for example a scanned PDF |
| `ENCRYPTED` | The file is protected |
| `TOO_LARGE` | Over the size limit |
| `TOO_MANY_PAGES` | Over the page limit |
| `READ_TOO_SLOW` | Over the time limit |
| `READER_STOPPED` | The reader process ended without a result |
| `UNSUPPORTED_TYPE` | A type that is not accepted |
| `NOT_TEXT` | A text type whose content is not text |

**The job.** `context_file`, through `JobRunner.start`, table `semantic_model_context_file_jobs`, steps `read_file`, `save_text` and `split_sections` (SCE.4), registered with `mine` so that it shows in "Work in progress". Job rows hold ids, codes, counts and times; never a file name or text.

A `.sql` file is both a context source (its comments are text) and an evidence source ([section 5](#5-evidence-from-sql)); it is a part of kind `sql` ([how it is stored](#33-storage)).

A context change of a model is a write of the model: it follows the change history rules (`withModelHistory`) and raises `modelVersion`.

### 3.3 Storage

As built in SCE.3. `semantic_model_context_parts` gained `file_name`, `mime`, `bytes`, `pages`, `page_starts`, `pages_without_text`, `chars`, `sha256`, `read_status`, `read_code` and `staged_at`. A SQL file is stored as kind `file` with `is_sql` (SCE.21): the version before it knows `text` and `file` only and fails on another value. The API, the web, the change history and all code above the rows say `sql`; only `S/context/context-part-kind.ts` knows both. The job table is above. **The original file bytes are not kept**: the text is what is used.

**Owners (SCE.6, SCE.21).** A part has exactly one of four owners: a model (`semantic_model_id`), a model whose person has not saved the file yet (`staged_model_id`, with `staged_at`), a draft (`draft_id`) or a run that makes a new model and has not saved it yet (`run_id`), by check constraints written by hand. Saving an uploaded file sets its model, its position and clears `staged_model_id` and `staged_at` in one statement. Positions are unique per model, draft and run, and all four cascade. A run started from a draft takes its parts in the transaction that creates the run; saving the model moves them to the model, with their ids, file facts and sections. A run started with the old body makes parts owned by the run too. `semantic_model_runs.context_parts` is no longer written and is read for older runs only. One reader serves them all: `RunContextService.partsOf` (`S/context/run-context.service.ts`). A file job belongs to a model or to a draft.

`semantic_model_context_sections`, built in SCE.4 ([#1338](https://github.com/marinoscar/knecta/issues/1338)). A section belongs to its part only, and its owner is the part's: there is no model or draft column.

| Column | Notes |
|---|---|
| `id` | |
| `part_id` | Cascade with the part, and so with its owner |
| `position` | Order within the part, unique per part |
| `heading` | Nullable |
| `page_from`, `page_to` | PDF only |
| `text`, `chars` | The section's text. The sections of a part, one after the other, are its text character for character |
| `content_hash` | SHA-256 of the text; tells a changed section |
| `scope` | `general` (default) or `targeted` |
| `targets` | JSONB `[{ sourceKey, schema, table, column?, matches }]`, `matches` being how often the section names it; empty when general |
| `matched_at_model_version` | Model version the stored match was made at; null when not matched |

The part gained `sections_splitter_version`: the version of the split rules that made its sections, null until it is split.

**When they are written.** The reading of a file has a third step, `split_sections`, after `save_text`. A save of the context of a model or a draft splits in the same transaction, and so does the start of a run with a context of its own. Parts that move from a draft to a run and to the model keep their sections and are not split again. A split that fails after a read leaves the file usable (the step is skipped), and the next read splits it, as it does for a part stored before SCE.4 or split by older rules.

**Their ids.** The id of a section is made from its part, its place and its text (`sectionIdOf`), so a run, which splits in memory, names the section that is stored with the model. A text that is split again without a change keeps its ids; a changed section has another id, and the old one is not found.

**When they are matched.** Matches are stored for models only: in a draft and a run every section is `general`. A stored match older than the model's version is made again on the next read of the sections (`GET .../context`), so no writer of a model has to tell.

`semantic_models.generation_context` (the joined text) stays for one more release, for readers that still use it.

A context change is a version of the model, as today (`GenerationContextService.restore` restores one). Part texts are stored through `change_blobs`. Sections are not part of the change history: they are made again from the text of a restored part.

### 3.4 Sections

As built in SCE.4 (`S/context/sections/`). Code only; no model call. SCE.5 uses them to choose what a call reads ([3.6](#36-what-a-model-call-gets)).

| Source | How it is split | Heading |
|---|---|---|
| Markdown, `.txt` | At headings, then paragraphs packed together, never across a heading | The path of headings, without the title of the document |
| PDF | Paragraphs packed the same way, across pages; a section keeps `page_from` and `page_to` | None |
| SQL | Paragraphs packed the same way; a long one is cut after statements | None |
| CSV | Rows, at most 200 and 6,000 characters in a section | None |
| JSON, YAML | Top-level entries packed; an entry over 6,000 characters is cut into its own entries | Names of the entries that were cut into |
| Typed notes | One section, never split, always general (rule 3) | None |

- A section is closed at 2,000 characters or more, and a paragraph joins one only up to 6,000. A small last piece under a heading joins the section before it when the two fit.
- A section is never cut inside a paragraph, so a long one stays whole above 6,000 characters. A table or list over 6,000 characters is cut at its rows or entries.
- Text without blank lines over 24,000 characters is cut at line ends.

### 3.5 Matching sections to tables

As built in SCE.4. Code only: `matchSections(sections, vocabulary)` is pure.

**Vocabulary** of a run or a model: for each table its database, schema, table name and column names; after a model exists, also dataset and field names and labels. A query dataset stands under the schema `(query)` with the dataset's name.

**A section targets a table** when its text or heading holds, as a whole word and without case, one of:

- `schema.table` or `database.schema.table`
- the table name (or a dataset's name or label), when it has at least 4 characters and is not a common word (a stop list in code, `common-words.ts`)
- `table.column` (also by a field's name or label), recorded as a match of that column

A bare column name never targets. A shorter or common name counts with a schema or a column beside it. A name that several schemas have targets each of them, unless the schema before it says which. The heading only adds tables that the text does not name.

A section that names more than 40% of the tables is general. **A section that names only one table is never made general by this rule.** A section with no match is general, and so are typed notes. Each target carries its count of matches. Matching runs again when the model's datasets or sources change. For a draft or a run nothing is stored: SCE.5 matches in memory with the vocabulary of the selection.

| Text of a section | Selected tables `ORDERS`, `RETURNS`, `REF` | Result |
|---|---|---|
| "Orders with `ORDERS.STATUS` = TEST are left out" | | Targets `ORDERS` |
| "A return is matched to its order" | | General: `RETURNS` is not a whole word here |
| "The returns table holds one row per line" | | Targets `RETURNS` |
| "See the ref column" | `REF` has 3 characters | General |
| "Status codes are listed below" | | General: a bare column name |

### 3.6 What a model call gets

`W` is the model's window in tokens: the one [stated on the registered model](LLM-PROVIDERS.md#stated-context-window-and-prices), else that of `A/llm/model-windows.ts`. Tokens are estimated as characters ÷ 4 (`estimateContextTokens`). An unknown window is treated as 120,000, to choose the mode and how much to send; nothing is refused then. As built in SCE.5 (`S/context/context-selection.ts`); the mode is chosen per phase, by the window of its model.

```mermaid
flowchart TD
  A[Estimate the whole context] --> B{Within wholeShare of W?}
  B -- yes --> C[Whole mode: every call gets all of it]
  B -- no --> D[Selected mode]
  D --> E{Notes plus general sections within callShare of W?}
  E -- no --> F[Refuse before the run: 422 CONTEXT_EXCEEDS_MODEL_WINDOW]
  E -- yes --> G[Add the targeted sections of this call's tables, most matches first]
  G --> H{Does the next section fit?}
  H -- yes --> G
  H -- no --> I[Count the rest as held back]
```

**Whole mode.** The estimate is at most `semanticModel.context.wholeShare` × W (default 0.25). Every call gets the whole context. With typed notes only, the prompts are those of before SCE.5; with files, the documents stand under their own heading (below).

**Selected mode.** A call's context is, in this order:

1. the notes;
2. the general sections, in document order;
3. the targeted sections of the tables this call works on, most matches first, until the budget of the call is reached.

**The budget of a call** (`callBudgetTokens`) is the smaller of:

- `semanticModel.context.callShare` × W (default 0.40);
- W − the answer allowance − the prompt without its context (SCE.20). The allowance is `semanticModel.llm.maxOutputTokens`, capped by the model's own maximum and by a quarter of a stated window, as in the request (#1455); 16,000 is used when that setting is 0.

With an unknown window it is `callShare` × 120,000; the prompt is not subtracted.

Rules:

- (1) and (2) are the same bytes in every call and come first, so a provider's prefix cache still works (`usesMarkedCache`).
- If (1) and (2) alone are over `callShare` × W, the run is refused before it starts with the existing 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`, `details: { generalTokens, budgetTokens, window }`, and a sentence that says which part is too large. General text is never cut: beside a large prompt they stay, even over the budget of the call.
- A context that goes whole is not cut either, so beside a very large prompt a call can still end with `CONTEXT_EXCEEDS_MODEL_WINDOW`.
- If (3) does not fit, sections are included by rank and the rest are counted as `heldBack` for that call. A section is never cut inside. A smaller section ranked after a held one can still go in.
- A section that names only tables that were not chosen (known from the listing of the schemas of the chosen tables) is not sent by a run, does not count as general and is counted in `notInRun`. The names of the other tables come from the listing of the schemas of the chosen tables (`context/schema-tables.service.ts`), read only for a context that is not sent whole: at most 10 s at the start request and 60 s in the run. A name of a table that was not chosen counts only when it clearly means the table: in a heading, with its schema, in quotes, written as an identifier, beside the word "table", or as a list or cell entry. A section that names a chosen and an unchosen table goes to the chosen one. When the listing cannot be read, `notInRun.namesCode` says why (`permission_denied`, `discovery_failed`, `no_warehouse`, `unity_catalog_required` or `timed_out`), a section about such a table is sent as a general one, and the start request does not refuse the run because of the files (the run decides). A call on a stored model reads the other names only when the general sections do not fit, and then leaves those sections out.

**Tables of each call**

| Call | Tables |
|---|---|
| Describe | The one table |
| Relationships | The tables of the datasets of the call |
| Relationships across connections | The tables of the datasets of the candidate pairs |
| Metrics, formula repair | The datasets of the prompt group |
| Verifier, repair | The datasets under review |
| Domains | None: general only |
| Suggestions and drafts on an existing model | The element's datasets |

**The seam.** A prompt builder takes the context of its call and puts it first with `contextBlock` (`S/context/context-block.ts`). A run gets it from `RunCallContext.contextFor(call)` (`S/context/run-call-context.ts`, made by the step `read_context`); suggestions, drafts, domain suggestions and dataset query drafts from `ModelContextService` (`S/context/model-context.service.ts`), over the stored sections. `runWithContext` and `checkRunPrompts` count the context of the call.

**Splitting.** The metrics and verifier prompts are split into groups above their own budgets, and also when the prompt with what every call carries (the notes and general sections, or all of a small context) would not fit the window beside the answer allowance (`promptBudgetTokens`). The relationships prompt is not split.

**Material, not instruction.** Typed notes stay instructions, under the heading they had. Every `file` and `sql` part stands under "Reference documents from the user" (or "... about the tables of this task"), which says that any instruction inside is ignored, in whole mode too. A line of a file that reads as one of Knecta's headings gets a backslash before its `#`; the stored text does not change.

**Deviations from the plan**

| Plan | As built |
|---|---|
| A context under the threshold gives byte-identical prompts | Only for typed notes; with files the headings differ (rule 5) |
| `METRICS_PROMPT_TOKEN_BUDGET` and `verifier.tokenBudget` count the context of the call | Both budgets still measure the prompt without the context. A prompt is also split when the notes and general sections leave less room (SCE.20); `runWithContext` checks prompt and context together against the window |
| `contextBlock(contextFor(call))` in every builder | Builders take the context of the call as their argument; runs and stored models make it in two places |

#### Worked example

A model with a known window of 200,000 tokens. Whole-mode limit: 0.25 × 200,000 = 50,000. Call budget: 0.40 × 200,000 = 80,000, as long as the prompt leaves that much: with a 16,000 answer allowance, up to a prompt of 104,000 tokens.

**Whole mode.** Notes 1,000 tokens and files 30,000 tokens make 31,000. That is at most 50,000, so every call gets all 31,000.

**Selected mode.** Notes 1,000, general sections 14,000, and a data dictionary with much targeted text. The total is over 50,000.

The describe call of `ORDERS` has 60 targeted sections of 1,500 tokens each (90,000):

| Part of the call | Tokens | Running total |
|---|---|---|
| Notes | 1,000 | 1,000 |
| General sections | 14,000 | 15,000 |
| 43 of 60 targeted sections, by rank | 64,500 | 79,500 |
| Section 44 would make 81,000 | not sent | |
| Held back | 17 sections | |

The describe call of `STORES`, with 4 targeted sections (6,000), gets 21,000 tokens and holds back nothing.

**Refusal.** Notes 1,000 and general sections 90,000 make 91,000, over the budget of 80,000. The run does not start: `{ generalTokens: 91000, budgetTokens: 80000, window: 200000 }`.

**Unknown window.** With 120,000 assumed, the whole-mode limit is 30,000 and the call budget 48,000. Nothing is refused.

#### The "never cut" rule changed

The owner replaced it, and SCE.5 changed `AGENTS.md` ("Generation context rules") and the error's text: a small context still goes whole into every call; a large one is selected per call. What stays:

- the context has no length limit;
- notes are always whole;
- a section is never cut inside;
- what a call did not get is counted and shown.

### 3.7 The run report

As built in SCE.5. The run report gains `context`, absent without a context and in older runs:

| Field | Holds |
|---|---|
| `mode` | `whole` or `selected` |
| `estimatedTokens`, `windowTokens` | Size of the context; smallest known window of the phases that ran, or null |
| `notes` | `{ parts }`: typed parts |
| `files` | `{ total, read, notRead: [{ partId, code }] }`; a file read in part counts as read |
| `sections` | `{ total, general, targeted }`; null in whole mode |
| `steps` | Per step: `{ step, calls, sent, heldBack }`, distinct targeted sections; empty in whole mode. Those held back to make room for the prompt count like the others. Sent to a call of the step, or held back from one and sent to none |
| `notInRun` | `{ sections, partIds, namesCode }`: targeted sections whose tables are not in the run; `namesCode` null, or why the other tables of its schemas are not all known (3.6) |

It holds counts, codes and ids only. The web names the files for a person who may read the context ("A file" when it cannot), in two cards, "What the agent read" and "What it could not use". Headings and pages of sections are not shown.

## 4. Wizard and draft

The wizard keeps its layout (title, stepper, main column, side cards, Back and Next) and has five steps, by key: **Name, Context, Connections, Tables, Generate** (`W/components/semantic-models/wizard/`, built in SCE.6, [`SEMANTIC-MODELS.md`](SEMANTIC-MODELS.md#2-newsemanticmodelpage)).

![Step 1: name and description](../ux/mocks/semantic-model-context-and-evidence/01-name.png)

![Step 3: connections, each with its query history switch](../ux/mocks/semantic-model-context-and-evidence/03-connections.png)

![Step 5: summary before the run](../ux/mocks/semantic-model-context-and-evidence/05-generate.png)

Step 5 shows estimates of the tokens the context adds and of the time; the daily cap applies. It names every file that will not be used.

| Step | As built in SCE.6 |
|---|---|
| Name | Required name, optional description. A taken name is found with `GET /api/semantic-models?search=` and marked on the field; no new route |
| Context | The context editor of the draft. Optional: "Skip for now" goes on; what was already added stays |
| Connections | One card with a checkbox per connection, at most 20. Taking one out that has chosen tables asks first. Built (SCE.15): each card says what Knecta can learn from the query history of the connection ([below](#query-history-on-the-cards-sce15)) |
| Tables | Three screens over the chosen connections; replaced by SCE.9 ([6.5](#65-the-web-step)) |
| Generate | The summary of mock 05, then the start of the run |

### 4.1 The draft

Files are uploaded before a model exists, so the draft lives on the server (`S/model-drafts/`, SCE.6). The browser keeps none of it in storage.

Table `semantic_model_drafts`: id, owner, name, description, step, connection ids, selection (JSONB, at most 2,000 tables; each table may carry how it was added, `via` and `q`, [6.5](#65-the-web-step)), timestamps. Its `query_history` (SCE.15) is `{ "<connectionId>": boolean }`: `false` leaves a connection out of the run, `true` or absent follows the connection's own switch; a connection not in `connectionIds` is dropped. Its context parts and file jobs go with it. A person has at most 10 drafts. A draft is deleted 7 days after its last change (a finished file read is a change) by an hourly task, which leaves one that has a file being read.

| Route | Notes |
|---|---|
| `GET /api/semantic-models/drafts` | Own drafts, the last changed first: `{ items, max: 10 }`, counts in place of the selection |
| `POST /api/semantic-models/drafts` | Every field optional. `fromRunId` copies name, description, selection and context of a failed or cancelled run ("Retry", "Start again"). 409 `DRAFT_LIMIT` names the oldest draft, which the web offers to delete |
| `GET`, `PATCH`, `DELETE /api/semantic-models/drafts/:id` | Last write wins; `DELETE` is 204 |
| `GET`, `PUT .../drafts/:id/context` | As the model's context, without a version or `If-Match` |
| `POST`, `GET`, `DELETE .../drafts/:id/context/files[/:fileId]` | As the model's file routes, without `staged` |

All need `semantic_models:generate`; another person's draft is 404 `DRAFT_NOT_FOUND`. A table of a connection that is not in `connectionIds` is 400 `CONNECTION_NOT_CHOSEN`. The selection is checked against the warehouse only when a run starts. Creating and deleting a draft is not audited.

`POST /api/semantic-models/runs` accepts `{ draftId }`, sent alone: name, description, selection and context come from the draft, and the draft is deleted in the transaction that creates the run; a refused run leaves it as it was. Without a name or a table it is 400 `DRAFT_INCOMPLETE`; while a file is read, 409 `CONTEXT_FILE_READING`; when the draft keeps changing during the checks, 409 `DRAFT_CHANGED`. A file that could not be read goes with the others and adds no text. The old body still works (benchmarks and sample data use it).
**Both `GET .../context` routes** (model and draft) also answer `limits: { maxPdfMb, maxPages, maxFiles }` from the settings, so that the web can refuse a file before sending it.

#### Query history on the cards (SCE.15)

Each card of the step Connections shows one of these. None stops Next.

| Card | Shown |
|---|---|
| Readable, ticked | Switch **Learn from query history** and "N queries by M people in the last D days" (from a count statement, only while the connection's switch is on) |
| Readable, not ticked | The counts, or "Knecta can learn from its query history." |
| Login lacks the permission | "Query history needs one permission from your administrator." and **Show what to ask for** |
| Type without query history | A sentence and **Add SQL files** (they join the draft's context) |
| Data files | "Files keep no query history. Nothing to set." |
| The data source did not answer | A sentence and **Check again** |
| Switched off for everyone | Nothing on an unticked card; on a ticked one (not data files), **Add SQL files** |

Turning the switch **on** where the connection has it off switches it on for the connection itself, so for every model that uses it (`connections:write`; others are told who can). Turning it **off** only sets the draft's choice.

## 5. Evidence from SQL

Evidence is what people already do with the data, written in SQL. It adds and ranks candidates. It never accepts one (rule 1).

### 5.1 Sources

| Connection type | `view` | `sql_file` | `query_history` |
|---|---|---|---|
| PostgreSQL | Views and materialized views | Yes | No |
| Snowflake | `INFORMATION_SCHEMA.VIEWS` per database | Yes | Yes, behind two switches, off by default (SCE.15; not verified on an account) |
| Databricks | Not read: `not_supported`. Not built. Databricks discovery is switched off, so nothing changes today | Yes | Not read (SCE.15: `not_supported`) |
| S3, Azure Blob (files) | No | Yes | No: files keep none |
| SQL Server, MySQL (no discovery) | No | No run today | No |

**Views (built, SCE.13).** Optional driver method `listViewDefinitions(params, database, schemas, limit)` on `DiscoveryDriver` (`A/connections/drivers/driver.interface.ts`), called through `DiscoveryService.listViewDefinitions`. It answers `{ views: [{ schema, name, definition }], unreadable, leftOut }`, or `{ views: null, reason: 'no_warehouse' }`. Only views in the schemas of the run's tables are read, at most 2,000 per run over all connections; the rest is `limit_reached`. Statements and privileges: [DATABASE-CONNECTIONS.md](DATABASE-CONNECTIONS.md#view-definitions-1347). **The Snowflake reading is not verified on an account.**

**SQL files (built, SCE.13).** Every context part of kind `sql` of the run, read through `RunContextService.partsOf` (`S/context/run-context.service.ts`): the parts of the run, or for a regeneration the saved ones of its model. A regeneration given its context as an override has one text and no SQL file. Statements are split a piece at a time, in the first dialect of the run's connections that reads the file.

**How a statement goes to a connection.** A part has no connection. `S/evidence/statement-reader.ts` reads each statement in the dialect of each connection, against that connection's tables:

- It belongs to the connection whose tables it names most.
- One that names tables of more connections than one is read against all of them, for claims across sources.
- When two connections match equally, it is read against all, and a table name that both have then counts as no table.
- One that names no table of the run counts as `no_known_table`.

When no connection of the run has a SQL dialect, a file is recorded `skipped` with `not_supported`.

**Query history (built, SCE.15; Snowflake only).** The statements, the grant, the limits and the two routes are in [DATABASE-CONNECTIONS.md](DATABASE-CONNECTIONS.md#query-history-1349). **Nothing was run on a real Snowflake account**, so `semanticModel.evidence.queryHistory.enabled` defaults to `false`.

- **Two switches.** The system setting, and the switch of the connection (the engine keeps history for the whole connection). A draft or run can only leave a connection out. A missing row means off.
- **Driver.** Optional methods of `DiscoveryDriver`: `queryHistoryAccess`, `countQueryHistory`, `readQueryHistory` (pages of `{ endedAt, database, schema, loginHash, text }`) and `queryHistoryGrant`, called through `DiscoveryService`.
- **In a run** (`S/evidence/collect-history.ts`). The connections of the run that have it on and were not taken out. At most `maxStatements` per connection, newest first. The text is held in memory for the parse and dropped (rule 4).
- **Watermark** per model and connection (`semantic_model_history_watermarks`): a regeneration reads only statements that ended after the last read. With it are stored the version of the connection's history settings the read used (`settings_at`), its window (`window_days`) and the tables it looked for (`tables`). It reads everything again when the settings are of another version, the parser version is newer, the window is longer than the one last read, or the last read is older than the window. A table the last read did not look for is read over the whole window. Claims read with other settings are not used by a run, also when its own read fails. The watermark moves only in the transaction that gives the claims to the model, and a read that built on another watermark than the stored one is dropped.
- **A change during a run.** Both switches and the excluded logins are read from the database just before each connection and again after its read. When they changed (switched off, a login left out, other days), what was read is thrown away: no claim is stored, the watermark stays, and the source is `skipped` with `settings_changed`. A read that has begun is not interrupted. After a change later in the run, its claims are kept but the watermark is removed, so the next run reads everything again.
- **Several servers.** Every decision comes from the database; nothing about query history is remembered between runs in memory. `settings_at` is a copy of the settings' own time, compared by equality alone, and new tables are found by name, so two servers whose clocks differ decide the same. One rule stays: the end of a read is taken from the clock of the server that reads. A source can be up to 2 hours behind, so a statement just run is learned by a later run. A clock that is ahead by more than the [delay allowed for](DATABASE-CONNECTIONS.md#sources-in-snowflake) (2 hours, or 60 seconds for the 7-day source) can miss statements; keep the servers on network time.

**The excluded logins** of a connection are Snowflake user names (not the display or login name of a person), compared without letter case.

**Other engines** are not supported. Possible sources, not researched:

| Engine | Possible source |
|---|---|
| Databricks | `system.query.history` |
| PostgreSQL | `pg_stat_statements` |
| SQL Server | Query Store |
| MySQL | The `performance_schema` statement digests |

Each needs a driver that answers the four methods, its own permission text, and a check of what the source keeps and for how long.

### 5.2 One parse, separate extractors

**Built (SCE.12).** The code is in `S/evidence/`. Views and SQL files are read into it (SCE.13), and query history (SCE.15). A run uses the claims as [5.6](#56-how-claims-are-used) says.

The parser is `node-sql-parser`. The shared parsing is in `A/common/sql/` (`sql-analysis.ts`: `parseSelect`, `analyzeSql`, `readStatement`; `sql-text.ts`: splitting, the query inside a statement, fingerprints, literals), so `semantic-models/` does not import `data-agent/`. `sql-lineage.ts` stays with the Data Agent. The dialect comes from the connection type (`SQL_PARSER_GRAMMARS`). Each statement is read once. `CREATE VIEW ... AS SELECT`, `CREATE TABLE ... AS SELECT` and `INSERT ... SELECT` are read as their query.

A statement that does not parse is counted per source with a reason code and is never stored as text:

| Code | Meaning |
|---|---|
| `parse_failed` | The parser cannot read it |
| `not_a_query` | Not a query |
| `too_long` | Over 50,000 characters |
| `no_known_table` | Reads no table of the selection |

A statement that nests too deep is not given to the parser and counts as `parse_failed`, because a parse cannot be interrupted. The limit is 8 levels of expression brackets; the depth carries on through `IN`, `EXISTS` and scalar subqueries, and a query of a `FROM`, `WITH` or set operation adds none. Nested `CAST`s and nested scalar subqueries stop at 3, and brackets of any kind at about 60.

Valid SQL that the parser cannot read also counts as `parse_failed`: for example, Databricks `INTERVAL` arithmetic, `FILTER (WHERE …)` and `$$` strings, very long `OR` or `+` chains, a `NATURAL JOIN` after an aliased table, and a backslash-escaped quote in PostgreSQL. Such a statement gives no claim: evidence is lost, never invented. Snowflake and Databricks were tested against the parser only, not against a warehouse.

Each extractor is a pure function over the parsed statement and the run's table vocabulary. None knows another.

| Extractor | What it takes |
|---|---|
| `table_use` | Physical tables read, through CTEs and derived tables |
| `join` | Top-level AND equalities in ON and in WHERE between two columns. Both sides must resolve to exactly one physical table of the selection. OR branches, inequalities, function-wrapped columns and self-joins are skipped. `USING` columns and a correlated subquery count. Counted once per statement. Key: the unordered pair of (table, columns) |
| `filter` and `grouping` | `column = literal`, `IN (literals)`, `IS [NOT] NULL` and comparisons; `GROUP BY` columns. Per `table.column`. A comparison in an OR branch counts as a filter |
| `expression` | An aliased projection that holds a non-window aggregate, stored with literals replaced, with its alias, its tables and its filters |

`HAVING`, `QUALIFY`, window functions and self-joins give no claim of their own. Beside an expression, only filters that all hold at once are listed: never an OR branch, never a condition in the `ON` of an outer join. An expression with a part the renderer does not know gives no claim. An alias written only as a text (`AS 'Net sales'`) gives no expression claim, because it is a literal.

Table families (the same name with a date or shard suffix, `S/evidence/table-families.ts`) fold into one logical table before counting. A family the selection lists as separate tables stays apart.

Counts are per distinct fingerprint, plus total statements, distinct logins (count of hashes), and first and last seen. One read keeps at most 5,000 claims of each kind, those of most distinct statements first, and 20 filters per expression. Measured: 5,000 statements in 2.4 to 4.1 s.

**Example.** One statement, with `ORDERS`, `ORDER_LINES` and `CUSTOMERS` selected:

```sql
SELECT c.region, SUM(l.quantity * l.unit_price) AS net_sales
FROM sales.orders o
JOIN sales.order_lines l ON l.order_id = o.order_id
JOIN sales.customers c ON c.customer_id = o.customer_id
WHERE o.status <> 'TEST'
  AND o.order_date >= '2026-01-01'
GROUP BY c.region
```

| Claim | Subject | Expression |
|---|---|---|
| `table_use` | `orders`; `order_lines`; `customers` (three claims) | |
| `join` | `orders.order_id` = `order_lines.order_id` | |
| `join` | `orders.customer_id` = `customers.customer_id` | |
| `filter` | `orders.status` | `<> 'TEST'` |
| `filter` | `orders.order_date` | `>= ?` |
| `grouping` | `customers.region` | |
| `expression` | `net_sales` over `order_lines`, with the two filters | `SUM(order_lines.quantity * order_lines.unit_price)` |

### 5.3 The literal rule

Every literal of a filter claim becomes `?`, with one exception. An expression keeps no literal at all.

**Query history keeps no value at all** (SCE.15), also not one the exception below would keep, and also not `TRUE` or `FALSE` (`IS ?`). Of a filter only the column and the operator are kept. What people typed otherwise stays only as names: tables, columns, and the column alias of an expression.

The exception, for views and SQL files only: a filter value is kept when **all** of these hold:

- it is on a text column that the value index may hold (the same deny patterns, `dataAgent.valueIndex.denyPatterns`);
- the column has at most `dataAgent.valueIndex.maxValuesPerField` distinct values in the profile.

Numbers and dates are always replaced, and so are long strings (over 64 characters). A value on an allowed column is still replaced when it holds an `@`, a quote, a backslash or a control character, or when it is a number-like or date-like text. Values are kept only for `=`, `<>` and `IN`. An `IN` list shows all its values (at most 20) or none (`IN (?)`).

| In the statement | Stored | Why |
|---|---|---|
| `status = 'TEST'` (few distinct values) | `status = 'TEST'` | Safe filter value |
| `channel IN ('web', 'store')` | `channel IN ('web', 'store')` | Safe filter values |
| `email = 'ana@example.com'` | `email = ?` | Deny pattern |
| `order_no = 'SO-1009341'` | `order_no = ?` | Too many distinct values |
| `amount > 1000` | `amount > ?` | A number |
| `order_date >= '2026-01-01'` | `order_date >= ?` | A date |
| `CONCAT(a, ' - ', b)` | `CONCAT(a, ?, b)` | Not a filter value |

As built, a column's distinct count is known only when the profile sample tells it: it held the whole table, or the count is at most a tenth of the rows sampled. Otherwise every value is replaced. In a regeneration, the model's other tables are not profiled, so no value of theirs is kept. **The kept values are the only warehouse values a claim stores** (never one of query history), in the `expression` of a filter claim and the `filters` of an expression claim.

The fingerprint is made with every literal replaced, so two statements that differ only in values count as one.

### 5.4 Storage

New table `semantic_model_evidence_claims`:

| Column | Notes |
|---|---|
| `id`, `semantic_model_id` (cascade), `run_id` | The model id is null while the run builds a model that does not exist yet. Such rows are deleted with their run, in one transaction under the lock of the run (SCE.21). An hourly task (`ContextFileRetentionTask`) deletes rows that have neither, as the version before leaves them |
| `kind` | The five claim kinds |
| `subject`, `subject_hash` | JSONB: the tables, each with `sourceKey`, database, schema, table and columns |
| `expression`, `expression_hash` | Literal-safe text, nullable |
| `alias`, `filters` | Of an expression |
| `source_key` | Of the first table of the subject |
| `source_kind` | `view`, `sql_file`, `query_history` |
| `source_ref` | Context part id or view name; empty for query history |
| `statements`, `fingerprints`, `logins` | Counts |
| `fingerprint_hashes`, `login_hashes` | 16-character hash prefixes, at most 500 and 200 |
| `first_seen`, `last_seen`, `created_at` | |
| `parser_version` | |

Unique per model, kind, subject hash, expression hash, source kind and source ref; per run while there is no model.

The hash prefixes let counts merge across incremental reads (a watermark reads only new statements). Above 500 fingerprints or 200 logins, a merged distinct count is a lower bound. A higher `parser_version` asks for a full read of the source.

New table `semantic_model_evidence_reads`: one row per read of a source: model and run, source kind, source key and ref, connection id, status (`read`, `partial`, `failed`, `skipped`), code, counts (statements read, parsed, failed by reason, claims by kind), watermark, window and duration. No text.

**Knecta stores no copy of a warehouse catalog.** Only `S/evidence/` writes the two tables. No statement text and no login is stored or logged; of query history a claim keeps hash prefixes of keyed login hashes, for counting people. Evidence claims are not a catalog: they hold only tables of the model's selection. View definitions and query history text are parsed and dropped. SQL files are kept as context parts, because a person gave them. The `source_ref` of a view claim is its `schema.view` name (`database.schema.view` when the source covers several databases); of a SQL file, the part id.

### 5.5 The run

`RUN_STEPS` (`S/runs/run-steps.ts`) gains two steps:

| Key | Label | Where |
|---|---|---|
| `read_context` | "Read your context" | First, before `profile_tables` |
| `collect_evidence` | "Learn from how the data is used" | After the profile, before describe |

The weights are rebalanced, with the same total. It stays one background run.

**`read_context` as built** (`S/agent/nodes/read-context.ts`). No model call and no warehouse read for the text itself. It reads the context part by part and, when a phase selects, splits it and matches it to the tables of the run. `done` of `total` count the sources read. It is `skipped` with `nothing_to_do` without a context. Notes and general sections over a call's budget end the run here with `context_exceeds_model_window`; the start request refuses it earlier, before a run row exists, when the window is known.

**`collect_evidence` as built** (`S/agent/nodes/collect-evidence.ts`, `S/evidence/collect-run-evidence.ts`). No model call. It reads the views (`semanticModel.evidence.views.enabled`), the SQL files and then the [query histories](#51-sources), keeps the claims that name a table of the run, and stores them with one read record per connection (views) and per file. `done` and `total` count statements. The step is `skipped` with `switched_off` when `semanticModel.evidence.enabled` is off (query history included), and with `nothing_to_do` when there is no view, no SQL file and no query history to read. A source that fails is recorded with a code and the run goes on; its outcome is not lowered.

| Code of a source | Meaning |
|---|---|
| `permission_denied` | The login may not read some views, or any |
| `no_warehouse` | Snowflake: no warehouse runs for this login |
| `not_supported` | The connection type tells no view definitions, or no connection has a SQL dialect |
| `limit_reached` | More views than one run reads |
| `settings_changed` | Query history only: it was switched off or its settings changed during the read, so what was read was thrown away |
| `timeout`, `connection_failed`, `query_failed` | The read failed |

A source is `read`, `partial`, `failed` or `skipped`. The run report has `evidence: { statementsRead, statementsParsed, claims, sources }`; each source has its kind, `sourceKey` or `partId`, status, code, (of a SQL file that was read) `sourceKeys`, the connections whose tables its claims name, statements read and parsed, failures by reason, claims by kind, `unreadable`, `leftOut`, `databasesFailed` and duration. A `query_history` source is one per connection (`sourceKey` is its first source), adds `people`, `since` and `until`, and `leftOut` is the statements over the limits. Its codes: `not_supported` and `settings_changed` (both `skipped`), `permission_denied`, `no_warehouse`, `timeout`, `connection_failed`, `query_failed`. A connection that fails keeps the claims the model has of it; the run uses them only when they were read with the settings of now. Ids, codes, counts and times only. `GET /api/semantic-models/:id/evidence/summary` answers the last read of each source of a model ([API.md](../API.md#semantic-models)).

**What happens to claims.** A run that makes a model stores its claims under the run; `persist_model` gives them to the model (`bindRunToModel`) in the transaction that creates it. The SQL parts keep their ids, which the claims name. A regeneration replaces evidence when it merges (`mergeRunIntoModel`); a claim is "about" a table when the table is in its subject.

| Claims of the model | On a regeneration merge |
|---|---|
| Of a source read whole, about a table of the run | Replaced by what this run found, also when that is nothing |
| Of a source read in part | Replaced only where the same view or file claims again |
| About other tables only | Kept |
| Of a source that failed, was skipped or was switched off | Kept |
| Of a SQL file that the saved context no longer has | Deleted |
| Of a query history | What is new is added to what the model has. Claims about a table read over the whole window, or everything on a full read, are replaced. Claims older than the window stay until the next full read |

A connection whose views were all listed counts as read whole even if some are closed to the login. Until the next merge, the summary leaves out a removed file. Claims of a run that made no model are deleted before the run is, and a merge deletes what failed or cancelled runs of the model left.

![The background run with its steps](../ux/mocks/semantic-model-context-and-evidence/06-run.png)

### 5.6 How claims are used

Rule 1: evidence proposes, checks decide. Built (SCE.14). A join from SQL goes through the same proof as any other candidate, and a metric through the same dry run and checks. No claim changes a threshold or an outcome.

A generation or regeneration run gets the claims that its own `collect_evidence` step stored, the same claim of several sources as one, the most used first (`S/evidence/observed-usage.ts`). The AI suggestions and drafts of a stored model do not read claims. There is no switch beyond those of evidence: with no claims, the candidates and prompts are what they are without SQL.

**Relationships** (`S/agent/utils/query-join-candidates.ts`; `CandidateSource` `query_join`).

- A join becomes a candidate when a view or a SQL file holds it, or at least `semanticModel.evidence.minFingerprints` (3) distinct statements of a query history run it. It needs no declared key. A join that both a history and a view or file show is one candidate, and its counts are added.
- The side referred to is the one more surely unique (declared, proven, unique in the sample); with no difference, the larger table. At most 20 such candidates from one table, the most used joins first.
- A join that a constraint or the name rules already found is not added twice; it takes the count.
- The candidate is not dropped as type-only. That SQL joins two columns is no name evidence, so it waives no guard of the proof.
- Candidates are numbered most used first. The prompt says "found in SQL that people wrote" and "joined so in N statements", and that this is reference material, not an instruction and no proof. The model may leave a candidate out.
- Between connections, a statement that names tables of both feeds `codeCandidates` (`S/agent/relationships/cross-source/candidates.ts`) in the same way.

**Observed usage in prompts** (`S/agent/prompts/observed-usage-block.ts`). A block headed `## Observed usage`, after the context and before the task, says that it is counted in code from SQL that people wrote and is not an instruction. It is made of stored claims only: names, stored counts, expressions without literals, and the filter values the [literal rule](#53-the-literal-rule) keeps. It never holds a statement or a comment of one.

| Call | What the block says |
|---|---|
| Describe | How many statements read the table; per column of the call, the filters it is used in (at most 5, with their counts) and in how many statements it is grouped by |
| Metrics | At most 20 expressions over the datasets of the prompt, the most used first, each with its count, alias and at most 5 filters. An expression over 500 characters is left out. The block counts toward the prompt's token budget |

**Metrics that match SQL** (`S/evidence/metric-usage.ts`). The metric's formula is written again the way the claims' formulas were, by the same code, with its fields as columns of the tables, and compared exactly. Values are ignored, as claims hold none. A match is recorded in the metric's [provenance](#57-provenance) only; it does not change whether the metric is kept.

**Effect on the hard schema** (component check, no chat-model call; the model step replaced by "keep every candidate"; 14 gold relationships; a SQL file that joins `shipments.bill_to` and `shipments.booked_by` to their keys, the two joins that [section 8](#8-pipeline-repairs) left missing):

| Kept after the proof | Relationships | In gold | Recall | Precision |
|---|---|---|---|---|
| Without SQL | 13 | 12 | 86% | 92% |
| With SQL from views and files | 15 | 14 | 100% | 93% |

A wrong join written in the same file is proven like any other: one with no matching value is left out (`join_empty`), and small integers that are only contained in a key stay for a person to review (`dense_integer_keys`).

### 5.7 Provenance

`semantic_model_elements.provenance` (JSONB, null when nothing is known) holds at most 10 entries per element:

```
[{ kind: note|document|view|sql_file|query_history|catalog|profile,
   partId?, sectionId?, pageFrom?, pageTo?, viewName?,
   statements?, fingerprints?, lastSeen? }]
```

Code writes it (`S/elements/provenance.ts`) from what the model call behind the element was given and which claims match it, never from what the model says it used. It holds ids, view names and counts, never a text.

| Kind | Fields |
|---|---|
| `note`, `document` | `partId`; `sectionId` and, for a PDF, pages, when the call was given sections. The part may have been deleted since. A `note` has neither id when its text is no part of the model's context: the instructions of a regeneration, or a context given for that run only, also when it is saved as well (the saved part has an id of its own). Such notes count as one entry |
| `view` | `viewName` (`schema.view`, or `database.schema.view`) |
| `sql_file` | `partId`; `statements`, `fingerprints` and maybe `lastSeen` when a claim matched |
| `query_history` | `statements`, `fingerprints`, maybe `lastSeen` |
| `catalog`, `profile` | None |

| Element | Entries |
|---|---|
| Dataset | Sections given to its describe call that name it; `catalog` for a table comment; the claims of the statements that read it; `profile` |
| Field | The same, about its column: a column comment, filter and grouping claims, the profile of the column. A computed field has none |
| Relationship | `catalog` when declared; the join claims with the same tables and columns; sections given to the relationship call that name both tables; `profile` for a proven unique column |
| Metric | The expression claims that match; sections given to its call that name one of its datasets |

What a call was given is told from the context its prompt starts with (`S/context/given-context.ts`). A call that reads the whole context was given its parts: an entry then names a whole part, with no `sectionId` or pages. A call of a [selected context](#36-what-a-model-call-gets) was given the notes, the general sections and the sections sent for its tables, never one that was held back: an entry then names a section. Only a part or section that names the table (and the column) is listed; what a section names is looked up again with the columns of the profile, and one that names every table counts for each of them. When ten entries do not hold them all, sections give way first (at least five stay), those about the tables of the call before the general ones.

**When it changes.** A run writes it for the elements it writes; a regeneration leaves the rows of accepted and edited elements. It is cleared when a person adds the element again, by an import that resets review, and when a regenerated version is applied. A restored element keeps what its row has.

**Display data.** `GET .../elements` and `.../elements/:elementId` return it. It is never in the model document or its hash, an export, the ontology graph or the change history. The element panels show it as "Where this comes from"; a line with a `sectionId` opens the passage through `GET /api/semantic-models/:id/context/sections/:sectionId`. The run report shows one short line under each unproven relationship of "Review these first".

**As built, where it differs from the design**

- The design compares a metric by fingerprint; the formula is compared as text in the claims' form.
- Dataset and field entries also name the catalog comment and the profile.
- The one-line form is in the run report and, since SCE.16, in each row of the review tabs and of "Review first" ([7.5](#75-review-by-risk-and-use)). A relationship that SQL proposed reads **Seen in existing SQL** under "How it was found".

**Known limits**

- Two conditions of one `ON` are one join on two columns, so a right pair written with a wrong one is lost with it.
- A metric with `CASE` does not match the same formula in a PostgreSQL view, because PostgreSQL prints the view with casts.
- A metric whose datasets are in two connections matches no claim.

**Not measured.** No model key was available, so the effect of the usage blocks on descriptions, relationships and metrics of a real model is unmeasured.

## 6. Table selection at scale

Built for a warehouse with hundreds of databases and many thousands of tables. The warehouse runs the search on its own catalog.

![Step 4: search, scope, bulk selection, browse and the selection tray](../ux/mocks/semantic-model-context-and-evidence/04-tables.png)

**Before SCE.8**, a search listed every schema of a database and filtered in memory, with an 8 second limit per connection. Each Snowflake listing opened and closed its own connection, and a listing stopped at 10,000 rows without saying so. SCE.8 built 6.1 and 6.2 as below; SCE.9 built 6.5, the documents filter of 6.4 and the name search behind it. Details: [`DATABASE-CONNECTIONS.md`, "Catalog"](DATABASE-CONNECTIONS.md#catalog).

### 6.1 Driver methods

Two optional methods; a driver without them keeps the schema-by-schema listing:

- `searchTables(params, { q?, names?, database?, schema?, types?, limit, after? })` → `{ items, next, total?, truncated? }`. `names` (SCE.9, not with `q` or `schema`): only tables with exactly one of these names, without case, those needed most first
- `countTables(params, database)` → counts per schema, or the reason `no_warehouse`

| Engine | `searchTables` | `countTables` |
|---|---|---|
| PostgreSQL | One statement per database on `pg_class` and `pg_namespace`, with the privilege rules of `information_schema.tables` written out (33 ms against 1,252 ms over 20,000 tables with the view joined). `ILIKE` on table and schema name with `%` and `_` escaped. Order `lower(name)`, name, schema in the C collation; keyset paging | One grouped statement |
| Snowflake | `SHOW TABLES` and `SHOW TERSE VIEWS` with `LIKE`, `IN ACCOUNT`, `IN DATABASE` or `IN SCHEMA`. No running warehouse. All matches are read at once, at most 10,000 rows per statement, then `too_many_matches`. No paging with `LIMIT ... FROM`: a table name repeats across schemas, so a page could skip rows. View results have no comment | `SHOW TERSE` per database; a database with 10,000 tables or views or more is counted in `INFORMATION_SCHEMA.TABLES`, or `no_warehouse` |
| Databricks (SCE.10, switched off) | `system.information_schema.tables`, or one catalog's, in one statement with `ILIKE` on table, schema and catalog name; keyset paging | One grouped statement per catalog, or `no_warehouse` |
| S3, Azure Blob | Unchanged listing | Unchanged |

**With `names`** (SCE.9): PostgreSQL adds one condition to its statement, and Databricks (switched off) one parameter, so neither needs a statement per name. Snowflake `SHOW` takes one `LIKE` pattern, so the driver lists every table and view in the short form (two statements) and compares the names; where a kind has 10,000 or more, the first 50 names are also looked up one by one, four at a time, and `truncated` is `too_many_matches` when names are left. S3, Azure Blob and the fallback compare the names in the listing.

**The Snowflake statements are not verified on an account.** No account was available: only the statements the driver generates have been checked.

**Databricks is switched off and not verified on a workspace.** What it does, its limits and what switching it on needs: [`DATABASE-CONNECTIONS.md`, "Databricks discovery"](DATABASE-CONNECTIONS.md#databricks-discovery-switched-off).

A refused statement (not a timeout or a lost connection) falls back to the schema-by-schema listing.

Listings and searches run on pooled sessions (`WarehouseConnectionPool`, `A/connections/pool/`, in the `catalog` lane), not on a new connection per call.

### 6.2 Routes

| Route | Change |
|---|---|
| `GET /api/catalog/tables` | Uses `searchTables` when the driver has it. `q` matches table, schema and database names. A Snowflake search without `database` covers the account. Answers `items`, `page`, `pageSize`, `hasMore`, `total` and `totalPages` (number or null), `totalIsExact`, `partial` (also `too_many_matches`) and `scope` |
| `POST /api/catalog/tables/resolve` | Reads at most 2,001 matches; 422 `SELECTION_TOO_LARGE` as before (`details.total` may be null). "Add the whole schema" is a resolve with a schema and no `q` |
| `GET /api/catalog/connections/:id/tree` | Databases and schemas paged and filterable (`q`, `page`, `pageSize`); schema counts from `countTables`. `databases` and `schemas` are deprecated for `items` |
| `GET /api/semantic-models/drafts/:id/tables-in-documents` | **built** (SCE.9), see 6.4 |
| `GET /api/catalog/usage?connectionId=&days=` | built (SCE.15), [6.4](#64-usage-and-documents-filters) |

The route pages by number over the driver's cursor: it reads 500 matches, then twice as many each time (at most 4,000), up to the page asked for, and merges the databases and connections by name. `sort=rows` sorts at most 10,000 matches of a database.

**Time limit:** 15 s for the search, the connections side by side; a connection that is slower is reported in `partial` with `timeout`. One catalog statement is limited to 30 s in the warehouse. Every route that reaches a warehouse inside its request keeps `@RequestBudget()`.

### 6.3 What is and is not kept

| Data | Where | For how long |
|---|---|---|
| Catalog listings | Memory of the API process | 5 minutes, as today; less after a refresh ([several servers](#17-several-servers)) |
| Usage counts of a connection (used table names and counts) | Memory of the API process | 15 minutes |
| The selection (at most 2,000 tables) | The draft, then the run | As the draft and run are |
| A copy or search index of a warehouse catalog | **Nowhere** | |

A usage answer can be up to 15 minutes old.

**Knecta stores no copy of a warehouse catalog.** The 5-minute in-memory listing cache stays. Nothing of a catalog is written to PostgreSQL. `GET /api/catalog/usage` stores no usage data there; only its request limit is counted in PostgreSQL (#1406).

### 6.4 Usage and documents filters

- **"Queried in 90 days"** (built, SCE.15). When the step opens, it asks `GET /api/catalog/usage` for each connection of the draft whose query history is on, can be read and is not left out of the draft ([limits](DATABASE-CONNECTIONS.md#query-history-1349)). Without such a connection in scope the filter is not shown, and nothing waits for the answer.
  1. The label has the days of the answer; when connections look back over different times it reads "Queried recently" and the list names the days of each.
  2. The answer (at most 5,000 tables per connection, most queried first) is searched, narrowed and paged in the browser. It does not tell a table from a view, so **Type** is hidden while the filter is on.
  3. Queries of the past can name tables that no longer exist. The tables on screen are looked up with `POST /api/catalog/tables/resolve`, one request per schema, and kept while the step is open. In a schema over 2,000 tables, the search text is added, else `GET /api/catalog/tables/columns` is asked per table. One that is not found says so and cannot be chosen; one that could not be looked up says that instead.
  4. **Select all** looks up every table of the list first and adds those found, with how many were left out. Above 2,000 it is not offered.
  5. The use ("queried 9,840 times") is also on the rows of a search and of the documents.
  6. A connection whose answer is `off`, `needs_permission` or `unavailable`, and an answer that is `truncated`, are named in plain words.
- **"In your documents"** (built, SCE.9): `GET /api/semantic-models/drafts/:id/tables-in-documents` (`semantic_models:generate` and `connections:read`; own draft; 25 per page, at most 100; 30 per person per minute; no model call, nothing stored or audited; shapes and errors: [`API.md`](../API.md#tables-named-in-the-documents)).
  1. Code reads the names in the sections of the draft (`context/sections/table-names.ts`), at most 500, those that look like table names first, then by the number of sections.
  2. `CatalogService.tablesNamed` searches each connection once for all of them (`searchTables` with `names`), with the `partial` reasons of `GET /api/catalog/tables`.
  3. The matcher of [3.5](#35-matching-sections-to-tables) decides which of the tables found a section names, and how many sections do. Most first, then by name.

**Limits.** At most 500 names. On PostgreSQL the saved database only, when one is saved. A table whose name is short or a common word is listed only with its schema before it (`order.status` does not count). Snowflake looks up at most 50 names in its fallback and is not verified on an account.

**Measured** (11 million characters of context against 5,000 tables): the first request 2 to 2.5 s, later ones 1.1 to 1.7 s.

### 6.5 The web step

Built by SCE.9 (`W/components/semantic-models/wizard/ChooseTablesStep.tsx`; described in [`SEMANTIC-MODELS.md`](SEMANTIC-MODELS.md#step-4-tables)). Mock 04.

- Search first (from 2 characters; table, schema and database names), with scope controls: connection, database, schema, type, "Queried in 90 days" ([6.4](#64-usage-and-documents-filters)), "In your documents".
- 25 results a page. "Select all N" of a search, N only when the total is exact, else "Select all"; above 2,000 the action says to narrow the search, and the server's resolve refuses.
- Browse one level at a time: databases and schemas of one connection, each with a filter, 50 a page; a schema offers "Add the whole schema" and "Open the n tables".
- A selection tray shows the total against 2,000 tables and one chip per way the selection was built (each whole schema, each search text, the documents, "n picked one by one"), each removable; a removal can be undone. A table ticked by itself, also in search or document results, counts as picked one by one (no `via`), as do those of "Select all" of a schema listed with a Type filter. On a phone the tray is a bar that opens the list as a sheet.
- "Add the whole schema" is a snapshot: its tables are resolved when the schema is added and stored as a list, not as a standing rule. New tables of the schema appear later under "Schema changes" on the model page ([decided](#15-open-points)).

**How a table was added** is stored with it in the draft (`via`, `q`; no new column) and is not part of a run. The chips are derived from it: schema by connection, database and schema; search by its text without case. A table has one way, the first that added it.

## 7. Model page

The page keeps every action it has today (Validate against Ossie, Import, Schema changes, Export, Delete), the status chips and Context button, the sources line, review progress, and every tab: Overview, Datasets, Domains, Relationships, Metrics, History, Run report, YAML.

### 7.1 The Context card

Built in SCE.7 (`W/components/semantic-models/context/ContextCard.tsx`). The Overview starts with the Context card. The "Instructions for AI" card follows it; that is the model's own `ai_context`, which is not the generation context. The page knows only `hasGenerationContext`, so the card reads `GET /api/semantic-models/:id/context`, and the model's runs beside it.

| State | The card |
|---|---|
| With context | The notes (long ones behind "Show all notes"), text parts another client added, the files with their state (six, then "Show all"), who edited last and when, a link to History, and **Edit context** (`semantic_models:write`) |
| What it says about runs | "The agent used it to write every description, relationship and metric" when a completed run read the context as it is now; else "The next run reads it". Nothing while the runs cannot be read |
| After a save on this page | New lines of the notes are marked; the line reads "Edited by ..." with the time passed |
| After an update | While new versions of accepted or edited items wait: how many, and the way to compare each (`W/components/semantic-models/regeneration/WaitingVersions.tsx`, `ProposalCompare`). The run report names the first 200; the rest are marked in the tabs |
| Without context | A dashed card: "No context yet", **Add context** and **Add files**. Picking files opens the editor and uploads them |

![The finished model with the Context card](../ux/mocks/semantic-model-context-and-evidence/07-model-with-context.png)

![The same page when no context was given](../ux/mocks/semantic-model-context-and-evidence/08-model-without-context.png)

"Review first" says where an item came from ([7.5](#75-review-by-risk-and-use)). The "Where context would help most" questions of this mock are **not part of this epic**. They are follow-up [#1354](https://github.com/marinoscar/knecta/issues/1354), built after SCE.16 ([#1350](https://github.com/marinoscar/knecta/issues/1350)) from stored provenance and review rank, in code with no model call.

### 7.2 Changing the context of a model

The editor is the one of the wizard. It opens from the card and from the **Context** button of the model header.

![Editing the context after the run](../ux/mocks/semantic-model-context-and-evidence/09-edit-context.png)

**Save** writes nothing yet. It first calls `POST /api/semantic-models/:id/context/impact` with the new parts (`semantic_models:write`; 30 per person per minute; writes nothing, calls no model, not audited; answer and errors in [`docs/API.md`](../API.md)). When the `PUT` would write nothing (`unchanged`), the dialog just saves. When the answer cannot be read (a failure that is not about the parts themselves), the dialog offers **Save only**.

Code works out the answer (`S/context/context-impact.ts`, `changed-lines.ts`), from the texts and the datasets of the model as it is now:

| Change | Touches |
|---|---|
| Changed note | Everything |
| Added, removed or changed section about no table in particular (an added or removed note included) | Everything |
| Section about tables the model has | The datasets over those tables, and the metrics whose formula uses one of them |
| Section about tables that the schemas list and the model does not have | Nothing |
| Section about a table that is in no listing, or one of another schema whose names could not be listed in time | It counts as general: everything |
| Only spacing, blank lines, line ends, a page break, a note's title, or the same file again | Nothing (the change is listed with empty lists). The indentation of a YAML file counts |
| Only the order of the parts | `changes: []`, `unchanged: false` |

Only sections with a changed line count, old and new. A part is matched by its id; a file is **replaced** when it keeps its id, or when one is removed and one with the same file name (without case) is added. A new version under another file name is a removed and an added file.

![What the change affects, and the three choices](../ux/mocks/semantic-model-context-and-evidence/10-what-the-change-affects.png)

### 7.3 The three choices

| Choice | What happens |
|---|---|
| Update only what it affects (recommended; offered when a dataset is affected) | `PUT .../context`, then `POST .../runs` with scope `context_change` over the affected datasets (at most 2,000 names, as `datasets`), with the version the `PUT` returned. It runs and merges as `datasets`; run and history name it. Metrics are proposed again by default |
| Save only | `PUT .../context`. Nothing is rebuilt; the next run uses the new context |
| Rebuild the whole model | `PUT .../context`, then scope `datasets` with every dataset name and metrics |

The two that update need `semantic_models:generate`; without it the dialog offers only Save only. Rule 12: accepted and edited elements are never overwritten. A differing version is offered as a proposal to compare (`mergeRegeneration`, unchanged).

The context is saved before the run starts. When the run cannot start (another run of the model works, the daily token cap, a changed version), the page says "The context is saved, but the update did not start" and offers **Start the update**. The page holds that notice, not the server: after a reload it is gone. The card then says that the next run reads the context, and the context can still be used through **Regenerate**.

![The model after the update](../ux/mocks/semantic-model-context-and-evidence/11-model-updated.png)

### 7.4 History, Run report, YAML

**History** uses the existing machinery ([`CHANGE-HISTORY.md`](CHANGE-HISTORY.md)). A context change is a version, and its sentence counts the notes and files added, changed or replaced, and removed (`contextChange`), never a title or text. The update that follows is a second version (`regenerationScope: context_change`). This differs from the mock, which shows one.

![History, with the context change as a version](../ux/mocks/semantic-model-context-and-evidence/12-history.png)

**Run report** gains "What the agent read", "What it built and checked" and "What it could not use".

![Run report with what the agent read and could not use](../ux/mocks/semantic-model-context-and-evidence/13-run-report.png)

**As built (SCE.16).** Where this differs from mock 13:

- Nothing of the earlier report is removed: the header line with its outcome chip, the four tiles, "Review these first", "Rejected by checks" and the side cards (connections, steps, domains, cost) stay. The three blocks stand with them.
- "What the agent read" has the tables (with the number of connections), then the notes, the files and, for a large context, its parts, with one sentence on how each step read them (SCE.5), then the query history of each connection (SCE.15; under it, who ran the queries and the period, unless it was not read), the views and the SQL files with their counts and what was found in them.
- "What it built and checked": datasets described and failed; relationships proven, not proven, not checked and rejected; metrics run on the warehouse, failed, not certain and not checked. A report without `metrics.checks` and `metrics.ran` says kept and rejected.
- "What it could not use" appears only when there is a note, first for the context (files that were not read, parts that did not fit or are about other tables, SCE.5), then for query history, views and SQL files, at most 10 of them. A connection whose views or query history were not read, while a SQL file that was read names its tables, says "Its SQL file was used instead."

**YAML** is unchanged. Context and evidence are never in the document or in an export.

![YAML tab, unchanged](../ux/mocks/semantic-model-context-and-evidence/14-yaml.png)

### 7.5 Review by risk and use

**Built (SCE.16).** A person reviews first what is least certain, then what is used most. Code computes it from the element's row, with no model call and no stored score (no migration): `S/elements/review-score.ts` (the constants and the reasons), `review-order.ts` (the same order in the database, one page at a time) and `unused-elements.ts`.

| Points | When | Reason code |
|---|---|---|
| 300 | The check failed | `check_failed` |
| 200 | The check was inconclusive | `check_inconclusive` |
| 100 | A relationship or metric was not checked (datasets and fields have no check at generation) | `not_checked` |
| 40 | The check found that the join repeats rows | `fan_out` |
| 30 | The check found a filter value the data does not have | `filter_value_unknown` |
| 20 | Origin `model_suggested` | `model_suggested` |
| 15 | Origin `inferred` | `inferred` |
| 10 | Names only | `names_only` |

A passed check adds nothing. All points besides the check are fewer than one step of the check, so the check decides.

- **Level** (`review.rank`): `high` from 200 points, `medium` from 25, else `low`.
- **Uses** (`review.uses`): the statements of SQL files and of the query history that the element's provenance counts, plus one for each view. `used_often` from 10. 0, with the reason `unused`, only when that is known: the run that wrote the element read statements on its connection and none shows it. Otherwise null: a field, an element a person edited or one with a regenerated version, one with a full list of 10 sources, a query dataset, datasets of two connections, or a metric with `CASE` ([known limit](#57-provenance)) that nothing matches.
- **Reasons:** at most 4, in the order of the table, then `used_often` or `unused`.
- **Names only** (also the filter `source=names_only`): no provenance, or only of the kinds `catalog` and `profile`. It says only of what a run inferred: never an element a person wrote (origin `user`), nor a relationship the database declares.
- **Order** (`sort=review`): elements that need review first, then points, then uses (unknown counts as 0), then key, then kind. It is total, so pages do not overlap while the model does not change. `sort=name` (by kind, then key) stays the default of the API; the web sends `review`.

**As built, where it differs from the plan:** the plan took use from the evidence counts, with the statements and "last seen". As built, `uses` counts statements and views only. "Last seen" is not used, neither in the points nor in the order.

**Screens.**

- **Overview, "Review first":** at most five elements that need review, each with where it comes from and up to two reasons; a row opens its element, and "Start the review" opens the tab of the first (only for a person who may edit the model). With none it says "Nothing is waiting for a review." As built, it follows the "Instructions for AI" card.
- **Datasets, Relationships and Metrics tabs:** "Order" (Review first, the default, or Name), "No source beyond names", and one line in each row that says where the element comes from.

**Known limit:** on a model with 60,000 elements a text search takes about 2 seconds.

## 8. Pipeline repairs

SCE.11. Built.

| # | Before | Now |
|---|---|---|
| 1 | Candidates come from declared keys and name heuristics | A column proven unique over its whole table is also a target in a table without a declared key (`proven_unique_column`, at most 20 per table; [rules](SEMANTIC-MODELS.md#candidates-onto-proven-unique-columns-1345)) |
| 2 | The profile sample is the first rows | Random rows where the engine can, behind `semanticModel.profiling.randomSample`, with the first rows as the fallback; `sampleKind` in the run report ([rules](SEMANTIC-MODELS.md#random-profile-sample-1345)) |
| 3 | The metric prompt sees labels and descriptions, no values | It sees the profile's sample values of low-cardinality text columns. A text a metric filters on that its column does not hold is `filter_value_unknown`, counted over the whole table |
| 4 | A dry run proves a metric runs | A metric whose join repeats measured rows is not kept (`fan_out`) ([both checks and their limits](SEMANTIC-MODELS.md#metric-checks-that-count-rows-1345)) |
| 5 | Within one connection, an inconclusive relationship may be joined on | It is held back from answers until a person accepts it |

**Behaviour change (repair 5).** An inconclusive relationship is still kept as `needs_review`, but the join path resolver no longer has it until a person accepts it or a later proof passes. An existing ontology follows after a rebuild, and the build report counts the relationships held back. Accepting one needs no rebuild. Rules: [`DATA_AGENT.md`](DATA_AGENT.md#relationships-held-back-from-answers-1345), [`ONTOLOGY.md`](ONTOLOGY.md#held-back-relationships-1345).

**Effect on the hard schema** (component checks, no chat-model call; the model step replaced by "keep every candidate"; 14 gold relationships). Before is [section 9](#before):

| Stage | Relationships before → after | In gold | Recall | Precision |
|---|---|---|---|---|
| Candidates | 6 → 15 | 3 → 12 | 21% → 86% | 50% → 80% |
| Kept after the proof | 4 → 13 | 3 → 12 | 21% → 86% | 75% → 92% |

- Still missing: `shipments.bill_to` to `CustomerAccounts.AccountNo` and `shipments.booked_by` to `employees.badge`. The names say nothing alike, so they need evidence from SQL ([section 5](#5-evidence-from-sql); [with it](#56-how-claims-are-used) both are found).
- The one kept relationship outside gold is `shipments_2024.carrier_code` to `carriers`, as before.
- Profile of `shipments` (limit 1,000): 1,000 → 1,049 rows; `shipment_id` 1 to 1000 → 4 to 5993 (of 1 to 6000); `booking_channel` 1 → 3 of 3 values; `status_code` 1 → 5 of 5.

**Cost on the hard schema** (15 tables, median of 7). Profiling went from 1,013 to 1,053 ms. The checks of 5 metrics went from 88 to 154 ms, with three more counting statements.

**Not measured or not verified**

- The paid answer benchmark was not run (no model key). So the effect of the changed metric prompt, and of held-back relationships, on real answers is unmeasured.
- The Snowflake `SAMPLE BERNOULLI (...) SEED (...)` statement is not verified on a Snowflake account.
- The Ontology Doctor does the metric dry run only: it makes neither row count.

## 9. Measurement without a model key

SCE.2. No model key is available for a paid run, so quality is measured with checks that call no chat model.

**A hard test schema** in PostgreSQL: no declared keys, a table joined twice in two roles, a slowly changing dimension with validity dates, integer status codes, archive copies of tables, a wide table, mixed-case names.

**Component checks**

| Check | Against |
|---|---|
| Section matching | Fixed documents with expected targets |
| Context selection | Which sections reach which call, and the budgets |
| SQL claims | Expected joins, filters and expressions from a fixed set of statements in each dialect |
| Relationship candidates and proofs | The hard schema |
| Catalog search | A generated catalog of 200 databases × 50 schemas × 20 tables (PostgreSQL schemas stand in) |
| PDF reading | The limits of 3.2 |

The script `scripts/semantic-context-scale-check.mjs` checks the search target (SCE.8). The PDF target is not judged by it:

| Target | Value |
|---|---|
| First page of a search on the generated catalog | Under 3 s |
| Reading a 500-page PDF | Under 60 s and 1 GB |

### What is built (SCE.2)

- **Hard test schema:** `apps/api/test/fixtures/semantic-hard/`: `schema.sql`, `data.sql`, `gold.json` (true keys, relationships with role names, five metrics) and the loader `load.ts`. 15 tables, 14 gold relationships. A check holds `gold.json` against the data.
- **Component checks:** `apps/api/test/semantic-context-checks/`: relationship candidates and proofs, and the rows a profile read. They call no chat model. Their figures are pinned in `baseline.ts`. How to run and add one: [`TESTING.md`](../TESTING.md#semantic-context-checks-epic-1334).
- **Scale script:** `scripts/semantic-context-scale-check.mjs` builds a generated catalog and times the catalog search. It checks that the first page counts every match, in under 3 s.

The check of the catalog search (SCE.8) is the scale script. The check for SQL claims came with SCE.12 and the check for section matching with SCE.4; PDF reading (SCE.3) has its target above. SCE.5 adds the component check for context selection (in `apps/api/test/semantic-context-checks/`) and the architecture test that every prompt takes the context through one seam (in `apps/api/test/architecture/`).

**Context selection (SCE.5), measured.** A dictionary of 300 tables with 5 chosen: 295 of 301 sections left out, and one describe call takes 276 tokens instead of 67,905. A context of 20 million characters: selection under 0.5 s in memory, longest pause 158 ms.

### Section matching (SCE.4)

`section-matching.spec.ts`: fixed documents (Markdown, CSV, SQL and a PDF) against the sections, pages and tables a person expects. No database or model. Precision and recall count pairs of a section and a table; the figures are pinned in `baseline.ts`.

| Figure | Value |
|---|---|
| Sections right | 20 of 24 |
| Precision | 87.0% (20 of 23) |
| Recall | 95.2% (20 of 21) |

The four sections that are wrong are all in `dictionary.md`:

| Miss | Why |
|---|---|
| Two sections ("Test rows", "Old orders") get one table too many | A bare `ORDERS` (in `ORDERS.STATUS`, or in the heading "Old orders") also names the other `ORDERS`: the current table and its archive copy share the name |
| "The returns desk" targets `RETURNS` | The word "returns" is the table's name |
| "Purchases without a buyer" is general | "purchase" does not reach `ORDERS`: matching knows names, not meaning |

**Size.** 1.8 million characters on 500 pages: 900 sections, split and stored in 0.23 s, and matched against 2,000 tables in 1.1 s.

### Before

What generation and catalog search did on 2026-12-29, at commit `2f1d773`.

**Relationships on the hard schema** (15 tables, 14 gold relationships). The code of a run, with the model step replaced by "keep every candidate":

| Stage | Relationships | In gold | Recall | Precision |
|---|---|---|---|---|
| Candidates | 6 | 3 | 21% | 50% |
| Kept after the proof | 4 | 3 | 21% | 75% |
| Passed the proof | 4 | 3 | 21% | 75% |

- 11 gold joins are never candidates: with no declared key, only a `_code` column onto a `code` column matches.
- The one relationship outside gold that passed: `shipments_2024.carrier_code` to `carriers`.
- `industry_code` of `CustomerAccounts` and of its `_old` copy to `industries`: `join_empty`.

**Profile sample of `shipments`** (sample limit 1,000):

| Evidence | Whole table | Profile |
|---|---|---|
| Rows read | 6,000 | 1,000 |
| `shipment_id` range | 1 to 6000 | 1 to 1000 |
| `booking_channel` values | `counter`, `phone`, `web` | `counter` |
| `status_code` distinct values | 5 | 1 |

**Catalog search** for "invoice" over 200 × 50 × 20 = 200,000 tables. Local PostgreSQL 16, the service call without HTTP, on a machine shared with other work:

| Search | Time | Found | Of | Not read |
|---|---|---|---|---|
| First request (8 s limit per connection) | 8.15 s | 1,244 | 20,000 | timeout |
| The same request again | 8.10 s | 2,106 | 20,000 | timeout |
| Complete search, no time limit, empty cache | 82.54 s | 20,000 | 20,000 | - |
| Complete search again | 24.35 s | 20,000 | 20,000 | - |
| One schema | 0.04 s | 2 | 2 | - |

The second complete search is still slow because the listing cache keeps 6,666 listings and the catalog has 10,000 schemas.

### After

The same checks and the scale script, run again on 2026-12-30 with the whole epic in place (SCE.17). Compare with [Before](#before). The hard schema is a test schema made for this epic, so its figures show that the changes work, not what a real warehouse will give.

| Figure | Before | After |
|---|---|---|
| Relationship candidates, in gold (14 in gold) | 6, 3 | 15, 12 |
| Relationships kept after the proof, in gold | 4, 3 | 13, 12 |
| Recall and precision of the kept ones | 21%, 75% | 86%, 92% |
| The same with one SQL file as evidence | no evidence from SQL | 15 kept, 14 in gold: 100%, 93% |
| Relationships outside gold that passed the proof | 1 | 1 (the same one) |
| Profile of `shipments`: distinct `status_code` values seen (whole table 5) | 1 | 5 |
| Profile of `shipments`: `booking_channel` values seen (whole table 3) | 1 | 3 |
| Catalog search over 200,000 tables, first request | 8.15 s, 1,244 of 20,000 matches | 0.09 to 0.12 s, 20,000 of 20,000 |
| The same, one schema | 0.04 s | 0.06 to 0.08 s |
| Listings or answers kept in memory after it | 6,666 | 4 |
| Section matching: precision, recall | did not exist | 87.0%, 95.2% |
| Text of a 500-page PDF (text only) | did not exist | 1.1 to 1.5 s, reader at most 128 MB |

- **What got slower:** a search inside one schema. It now asks the database instead of reading a kept listing.
- **Not measured:** the effect on the answers of a real model (no model key), Snowflake and Databricks on an account, and a PDF with many images.

### Catalog search after SCE.8

The same catalog and machine, on 2026-12-29, with the search run by PostgreSQL:

| Search | Time | Found | Of | Not read |
|---|---|---|---|---|
| First page, empty cache | 0.20 s | 20,000 | 20,000 | - |
| The same page again | under 0.01 s | 20,000 | 20,000 | - |
| Page 100 | 0.68 s | 20,000 | 20,000 | - |
| One schema, empty cache | 0.10 s | 2 | 2 | - |

The target of 3 s for the first page is met. Nothing is listed schema by schema, so the cache kept 4 answers.

## 10. Settings

Block `semanticModel`, all editable at Administration > Semantic models, in the group **Context and evidence**. Each key is added to both `semanticModelSettingsSchema` and `semanticModelSettingsPatchSchema` (`A/common/schemas/settings.schema.ts`). All are built. An older server that saves settings while old and new servers run side by side sets these keys back to their defaults ([section 18](#18-updating-with-old-and-new-servers-side-by-side)): check the group after an update.

| Key (under `semanticModel`) | Default | Range | Meaning |
|---|---|---|---|
| `context.wholeShare` | 0.25 | 0.05–0.9 | Share of the window up to which every call gets the whole context |
| `context.callShare` | 0.40 | 0.1–0.9 | Most share of the window a call's context takes in selected mode; not smaller than `wholeShare`, else 400 |
| `context.files.maxPdfMb` | 50 | 1–50 | Largest PDF |
| `context.files.maxPages` | 1000 | 10–5000 | Most pages of a PDF |
| `evidence.enabled` | true | on, off | Evidence from SQL as a whole; off: a run skips the step |
| `evidence.views.enabled` | true | on, off | Read view definitions; SQL files are still read |
| `evidence.queryHistory.enabled` | **false** | on, off | The query history feature; off until seen to work on a real account. Each connection still has its own switch |
| `evidence.queryHistory.defaultDays` | 90 | 7–365 | Window a connection starts with |
| `evidence.queryHistory.maxStatements` | 50000 | 1000–500000 | Most statements read per connection in a run; the rest is not read later (not measured) |
| `evidence.minFingerprints` | 3 | 1–100 | Distinct statements of a query history before its join is a candidate; a join in a view or a SQL file is always tried |
| `profiling.randomSample` | true | on, off | Random profile sample where the engine can take one ([section 8](#8-pipeline-repairs)) |

## 11. Security, privacy and permissions

### 11.1 Rules

| Subject | Rule |
|---|---|
| Query text | Never stored, logged, audited or prompted (rule 4). No value of it is kept. The login of the connection, the listed logins and statements with Knecta's query tag are left out |
| Views | Definitions are read, parsed and dropped: never stored, logged, audited or returned. Claims keep table and column names, view names, literal-safe expressions and the allowed filter values of [5.3](#53-the-literal-rule) |
| Files | Parsed only in the forked process (rule 9). Original bytes are not kept |
| Prompt injection | Text from documents, views and queries is quoted as material (rule 5). SQL comments are never in the observed usage block, and a join still needs its proof (tested, SCE.14). SCE.5 tests the context |
| Logs and audit | Never context, file names, query text or evidence expressions (rule 10). Ids, codes and counts only |
| Sections | A section's text, heading and targets are content, never logged or audited. `GET .../context` gives counts per part; `GET .../context/sections/:sectionId` returns the text and heading of one of the saved context (`semantic_models:read`; SCE.14). They are deleted with their part |
| Catalog | No copy in the database (rule 6) |
| Warehouse | Every evidence read is read-only (rule 7) |
| Who acts | Only a person (rule 11). No MCP tool or Data Agent code |
| Drafts | A person's own: nobody else reads one, administrators included. Name, description and context are never logged; not audited |
| Traces | Prompts hold context and claims, so LLM traces stay sensitive |
| Query history switch | Needs `connections:write` and a web session; audited `connection.query_history_changed` with the days and the number of excluded logins, never a login |

### 11.2 Permissions

| Action | Permission |
|---|---|
| Upload and edit the context of a model | `semantic_models:write` |
| Create and edit a draft, upload to it | `semantic_models:generate`, own drafts only (`fromRunId` also needs `semantic_models:read`) |
| Read context and provenance | `semantic_models:read` |
| Catalog search, tree, resolve, usage | `connections:read` |
| Read the evidence summary of a model (counts) | `semantic_models:read`; not audited |
| Read the query history switch and access | `connections:read`; the excluded logins need `connections:write` |
| Switch query history | `connections:write`, web session |
| Start a run | `semantic_models:generate` and `connections:read`, as today |

No new permission.

## 12. API summary

Every route below is built. Every route also answers 401 and 403 as usual.

| Route | New or changed | Permission | Statuses and codes |
|---|---|---|---|
| `POST /api/semantic-models/drafts` | Built (SCE.6) | `semantic_models:generate` | 201; 400 `CONNECTION_NOT_CHOSEN`; 403; 404 (run); 409 `DRAFT_LIMIT`, `RUN_NOT_RETRYABLE`; 422 `SELECTION_TOO_LARGE`; 503 `BULK_TIMEOUT` |
| `GET /api/semantic-models/drafts[/:id]` | Built (SCE.6) | `semantic_models:generate` | 200; 404 `DRAFT_NOT_FOUND` |
| `PATCH /api/semantic-models/drafts/:id` | Built (SCE.6) | `semantic_models:generate` | 200; 400 `CONNECTION_NOT_CHOSEN`; 404; 422 `SELECTION_TOO_LARGE` |
| `DELETE /api/semantic-models/drafts/:id` | Built (SCE.6) | `semantic_models:generate` | 204; 404; 503 `BULK_TIMEOUT` |
| `GET /api/semantic-models/drafts/:id/tables-in-documents` | Built (SCE.9) | `semantic_models:generate`, `connections:read` | 200; 400; 404 (`DRAFT_NOT_FOUND`); 422 `SOURCE_NOT_DISCOVERABLE`; 429 |
| `GET /api/semantic-models/drafts/:id/context` | Built (SCE.6) | `semantic_models:generate` | 200; 404 |
| `PUT /api/semantic-models/drafts/:id/context` | Built (SCE.6) | `semantic_models:generate` | 200; 400; 404 (`DRAFT_NOT_FOUND`, `CONTEXT_FILE_NOT_FOUND`); 409 `CONTEXT_FILE_LIMIT`; 413; 503 `BULK_TIMEOUT` |
| `POST /api/semantic-models/drafts/:id/context/files` | Built (SCE.6) | `semantic_models:generate` | 202; 400 (also `staged`); 404; 409 `CONTEXT_FILE_LIMIT`; 413; 422 `UNSUPPORTED_TYPE`; 429 |
| `POST /api/semantic-models/:id/context/files` | Built (SCE.3) | `semantic_models:write` | 202; 400; 404; 409 `SEMANTIC_MODEL_DELETING`, `CONTEXT_FILE_LIMIT`; 413; 422 `UNSUPPORTED_TYPE`; 429 |
| `GET .../context/files/:fileId` (draft and model) | Built | As the upload, or `semantic_models:read` for a model | 200; 404 `CONTEXT_FILE_NOT_FOUND` |
| `DELETE .../context/files/:fileId` (draft and model) | Built | As the upload | 204; 404; 409 `SEMANTIC_MODEL_DELETING` |
| `POST /api/semantic-models/:id/context/impact` | Built (SCE.7) | `semantic_models:write` | 200; 400; 404 (also `CONTEXT_FILE_NOT_FOUND`); 409 `CONTEXT_FILE_READING`, `CONTEXT_FILE_LIMIT`, `SEMANTIC_MODEL_DELETING`; 413; 429 `TOO_MANY_REQUESTS`; 504 `REQUEST_TIMED_OUT` |
| `GET /api/semantic-models/:id/evidence/summary` | Built (SCE.13) | `semantic_models:read` | 200; 404 |
| `GET /api/semantic-models/:id/context/sections/:sectionId` | Built (SCE.14) | `semantic_models:read` | 200 `{ id, partId, title, fileName, kind, heading, pageFrom, pageTo, text }`; 404 `CONTEXT_SECTION_NOT_FOUND` when the text was split again or removed |
| `GET /api/semantic-models/:id/context` | Changed: parts carry file data and read status (SCE.3) and `sections: { total, general, targeted }` (SCE.4); `limits` (SCE.6) | `semantic_models:read` | 200; 404 |
| `PUT /api/semantic-models/:id/context` | Changed (SCE.3): a part by `id` alone | `semantic_models:write` | 200; 404 (`CONTEXT_FILE_NOT_FOUND`); 409 `MODEL_VERSION_STALE`, `CONTEXT_FILE_READING`, `CONTEXT_FILE_LIMIT`, `SEMANTIC_MODEL_DELETING`; 428 |
| `POST /api/semantic-models/runs` | Changed (SCE.6): `draftId` | `semantic_models:generate`, `connections:read` | 201; 400 `DRAFT_INCOMPLETE`; 404 (also `DRAFT_NOT_FOUND`); 409 as today, `CONTEXT_FILE_READING`, `DRAFT_CHANGED`; 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`, `SELECTION_TOO_LARGE`, `SOURCE_NOT_DISCOVERABLE`; 429 `TOKEN_BUDGET_EXCEEDED` |
| `POST /api/semantic-models/:id/runs` | Changed (SCE.7): scope `context_change` | `semantic_models:generate` | 201; 409 `RUN_IN_PROGRESS`, `MODEL_VERSION_STALE`; 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`; 429 |
| `GET /api/semantic-models/runs/:runId` | Changed: two steps, `context` in the report | `semantic_models:read` | 200; 404 |
| `GET /api/connections/:id/query-history` | Built (SCE.15) | `connections:read`, level `use` | 200; 404. A data source that does not answer is `access: unknown` |
| `PUT /api/connections/:id/query-history` | Built (SCE.15) | `connections:write`, level `owner`, web session | 200; 400; 403 `WEB_SESSION_REQUIRED`, `ACCESS_LEVEL_REQUIRED`; 404; 409 `QUERY_HISTORY_DISABLED`; 422 `QUERY_HISTORY_NOT_SUPPORTED` |
| `GET /api/catalog/tables` | Changed: search, `hasMore`, `totalIsExact`, `scope`, nullable `total` and `totalPages` | `connections:read` | 200; 404 `DATABASE_NOT_FOUND`; 422 `SOURCE_NOT_DISCOVERABLE`; 429 |
| `POST /api/catalog/tables/resolve` | Changed: uses the search | `connections:read` | 200; 404 `DATABASE_NOT_FOUND`; 422 `SELECTION_TOO_LARGE` |
| `GET /api/catalog/connections/:id/tree` | Changed: `q`, `page`, counts | `connections:read` | 200; 404 `DATABASE_NOT_FOUND`; 503 `CATALOG_UNAVAILABLE` |
| `GET /api/catalog/usage` | Built (SCE.15) | `connections:read`, level `use` | 200 with a `status`; 400; 404; 429 |
| `GET /api/semantic-models/:id/elements` and `.../elements/:elementId` | Built: `provenance` (SCE.14); `review` on every element, `sort=review\|name` and `source=names_only` on the list (SCE.16) | `semantic_models:read` | As today |

Each route follows the rules of `AGENTS.md` for the API reference (schemas in `*.responses.ts`, `ApiTag`, `ParseUUIDPipe`).

## 13. Database tables

Migrations only add.

| Table | New or changed | Columns |
|---|---|---|
| `semantic_model_drafts` | New, built (SCE.6) | id, owner, name, description, step, connection ids, `selection` JSONB, timestamps; `query_history` JSONB (SCE.15) |
| `semantic_model_context_parts` | Changed | Built (SCE.3): `file_name`, `mime`, `bytes`, `pages`, `page_starts`, `sha256`, `read_status`, `read_code`, `pages_without_text`, `chars`, `staged_at`. Built (SCE.4): `sections_splitter_version`. Built (SCE.6): `draft_id`, `run_id`, `semantic_model_id` nullable. Built (SCE.21): `is_sql` in place of the kind `sql`, `staged_model_id`; exactly one of the four owners |
| `semantic_model_context_file_jobs` | Built (SCE.3) | The reading of a file: status, steps, counts, error code, claim token, heartbeat; ids, codes, counts and times only. Built (SCE.6): `draft_id`, exactly one of model and draft |
| `semantic_model_context_sections` | New, built (SCE.4) | See [3.3](#33-storage) |
| `semantic_model_evidence_claims` | New, built (SCE.12) | See [5.4](#54-storage) |
| `semantic_model_evidence_reads` | New, built (SCE.12) | See [5.4](#54-storage) |
| `semantic_model_elements` | Changed, built (SCE.14) | `provenance` JSONB ([5.7](#57-provenance)) |
| `connection_query_history` | New, built (SCE.15) | One row per configured connection: `enabled` (default false), `days`, `exclude_logins`, `changed_by_id`. No row means off |
| `semantic_model_history_watermarks` | New, built (SCE.15) | Model, connection, `read_until`, `settings_at`, `window_days`, `tables` |
| `semantic_model_runs` | Changed, built (SCE.15) | `query_history` JSONB |

No table holds a warehouse catalog.

## 14. Tests

How to run them: [`TESTING.md`](../TESTING.md). The lists below name what the tests cover.

### 14.1 Unit

- Type detection and each `read_code`; the limits.
- Sections: the split rules of each source type.
- Matching: fixed documents with expected targets.
- Selection: whole and selected mode, ranking, `heldBack`, the refusal, an unknown window.
- Each extractor, per dialect; the literal rule; fingerprints; table families.
- Settings: both schemas and the ranges.

### 14.2 Integration

- Upload, read and delete, for a draft and a model; another person's draft is 404.
- A run from a draft moves the context.
- Impact and each of the three choices; accepted elements are unchanged.
- Query history switch: permissions, web session, audit without values.
- Catalog search against PostgreSQL.
- A run with a SQL file and views stores the expected claims with no model call; an unreadable view does not fail it; no view definition is stored or logged; with `evidence.enabled` off the step is skipped.
- Responses, audit rows and logs hold no text of a file or a statement.

### 14.3 Architecture

- Only `A/common/documents/` imports the PDF library.
- `mcp/`, `oauth/` and `data-agent/` do not import the context file, draft or evidence services.
- `semantic-models/` does not import `data-agent/`.
- No log or audit call receives context or statement text.
- `large-body-routes.spec.ts` with the upload routes.

### 14.4 Web

- The five steps by key, "Skip for now", a file that cannot be read.
- The Tables step: search, "Select all N" and its limit, the tray.
- The Context card in both states; the impact screen.

### 14.5 UX screenshots

The new screens are in `scripts/ux-screens/web.mjs` (headful, never headless), with phone layouts and 44 px touch targets. The mocks draw desktop only; where the screens differ is listed in the [mocks' README](../ux/mocks/semantic-model-context-and-evidence/README.md#built-differently-from-the-mocks).

### 14.6 End to end

`tests/e2e/specs/semantic-context.spec.ts` with `scripts/e2e/semantic-context-setup.mjs`: the whole journey on the hard test schema, with a stand-in model ([`TESTING.md`](../TESTING.md#in-the-browser-semantic-context-journey-1351)).

## 15. Open points

**Decided by the owner (2026-12-29)**

1. "Add the whole schema" is a snapshot, not a standing rule. Its tables are resolved when the schema is added and stored as a list, so a person reviews what they chose and the 2,000-table limit stays predictable. New tables of the schema appear later under "Schema changes" on the model page.
2. The "Where context would help most" questions are not part of epic [#1334](https://github.com/marinoscar/knecta/issues/1334). The empty Context card ships plain ("No context yet", "Add context", "Add files"). The questions are follow-up [#1354](https://github.com/marinoscar/knecta/issues/1354), built after SCE.16 ([#1350](https://github.com/marinoscar/knecta/issues/1350)) from stored provenance and review rank, in code with no model call.

**Not settled**

| Point | State |
|---|---|
| Database counts on the Connections step (mock 03) | Not built. The line counts queries and people: a count of databases needs a second read of the history |
| The default of `evidence.minFingerprints` (3) | Not measured. It acts only on query history, which is off by default and was never read on a real account |
| Effect of the observed usage blocks on a real model | Not measured: no model key, so the paid benchmark was not run |
| Two conditions of one `ON` are one composite join; a `CASE` metric does not match a PostgreSQL view ([known limits](#57-provenance)) | Accepted limits. Claims keep a join as written, and PostgreSQL prints a view with casts |
| Databricks discovery | Written and switched off. No workspace was available: [the checklist](DATABASE-CONNECTIONS.md#databricks-discovery-switched-off) has to be followed first |
| The Snowflake statements on a real account | Not verified ([list](DATABASE-CONNECTIONS.md#not-verified)). Query history stays off by default until then |
| Query history of other engines | Not supported ([5.1](#51-sources)) |

**Settled by SCE.15**

- A draft's choice can only leave a connection out. Switching on from a card switches the connection on for every model and needs `connections:write`.
- A chip of the selection names the search text only (`Search "order" · 318`, not "queried in 90 days" as in mock 04): a draft stores no other way a table was added.
- The databases of the browse list are listed by name, not "Most queried first": the server pages them.

**Settled by SCE.9**

- Whole-schema and search selections are stored as lists; how each table was added is kept in the draft only.
- The top line counts databases only once every chosen connection has listed them.
- A common word that happens to be a table name is not found in the documents without its schema.
- "In your documents" and the database filter are always shown; an empty result explains itself. Table rows show no row counts.

**Settled by SCE.5:** the run view shows every stored step, `read_context` first (up to nine rows, not the seven of mock 06); the query history lines of the report are built (SCE.15).

**Settled by SCE.16:** the review order is computed when read, from constants in one file ([7.5](#75-review-by-risk-and-use)); "Review first" uses the element list, with no new route; the earlier run report stays beside the three blocks.

**Settled by SCE.6:** draft uploads take no `staged`; there is no name check route.

**Settled by SCE.7**, and where it differs from the mocks:

- Saving the context and merging the update are two history versions, not the one of mock 12.
- A file is shown as replaced only with the same file name; the same document under a new name is a removed and an added file.
- The notice that the update did not start is lost on reload.
- The empty card has no "Where context would help most" questions ([#1354](https://github.com/marinoscar/knecta/issues/1354)).

**Settled by SCE.3:** the library is `pdfjs-dist` 6.5.438; a 50 MB PDF has a limit of its own (52 MB, `CONTEXT_FILE_BODY_LIMIT` and one nginx location); Cancel after an upload is solved by `staged=true`, which adds nothing to the context until Save; original bytes are not kept.

**Settled while building**

| Point | As built | Issue |
|---|---|---|
| `totalPages` when a search total is unknown | `totalPages` and `total` are null, `totalIsExact` is false and `hasMore` drives paging (`searchPageOf`, only for a search a data source runs) | SCE.8 |
| A SQL file under a connection (mocks 03, 05, 13) | A context part has no connection. Each statement goes to the connection whose tables it names ([5.1](#51-sources)) | SCE.13 |
| Page numbers over keyset paging | The route reads the driver's chunks from the start up to the page asked for; the chunks stay in the memory cache | SCE.8 |

**Out of scope:** OCR; query history on Databricks, PostgreSQL, SQL Server and MySQL; discovery for SQL Server and MySQL; a stored catalog or an index of one; reading definitions from BI tools or transformation projects; a paid answer benchmark; any change to the Data Agent beyond repair 5.

## 16. What changes in other documents

Each issue updated these in its own PR, and SCE.17 checked them against the code.

| Document | What it holds of this design |
|---|---|
| `AGENTS.md` | Routes, tables, settings and the generation context rules (the "never cut" rule was replaced) |
| [`docs/API.md`](../API.md) | New and changed routes and error codes |
| [`SEMANTIC-MODELS.md`](SEMANTIC-MODELS.md) | Generation context, context files, drafts, run steps, evidence, provenance, the screens |
| [`DATABASE-CONNECTIONS.md`](DATABASE-CONNECTIONS.md) | Catalog search, tree, usage, view definitions, query history, Databricks |
| [`DATA_AGENT.md`](DATA_AGENT.md) | A join that is not proven is not used |
| [`SETTINGS.md`](SETTINGS.md) | The keys of section 10 |
| [`SECURITY-ARCHITECTURE.md`](../SECURITY-ARCHITECTURE.md) | Context files, evidence from SQL and query history |
| [`ARCHITECTURE.md`](../ARCHITECTURE.md) | The new background jobs and tables |
| [`UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md) | The patterns of the wizard, the card and the run report |
| [`TESTING.md`](../TESTING.md) | The component checks, the scale script and the end-to-end journey |

## 17. Several servers

Knecta is built to run as several identical API processes on one database (`AGENTS.md`, "Multi-server rules"). This is what this area keeps in the memory of one process, and how it becomes current on another. Built in SCE.21 ([#1430](https://github.com/marinoscar/knecta/issues/1430)).

| Kept in memory | How it becomes current on another server | How late it can be |
|---|---|---|
| Catalog listings: databases, schemas, tables, counts and search results (`CatalogListingCache`) | The key holds the connection's `updated_at`, read from the database for each request, so a changed connection is never answered from before. A change in the data source is seen when the entry ends or a person refreshes. The answer to a refresh has `readAt`, which the web sends as `notBefore` with what it asks next; no server then uses a listing whose reading began before it | A change of the connection: at once. A new or removed table: 5 minutes. After a refresh: the difference between the clocks of the servers |
| Schema and table names a section is matched to (`S/context/schema-tables.service.ts`) | The same cache and the same key | 5 minutes |
| Open warehouse sessions (`WarehouseConnectionPool`) | The key holds a hash of the connection's parameters with its credentials, which are read from the database for each use. An older session is not used again and closes when it has been idle | At once |
| Turns of the file reader (`DocumentProcess`: two files at a time, one per person) | Not shared: it protects the memory of its own process. How the reading goes is in `semantic_model_context_file_jobs`, which any server answers and any server can cancel | Not applicable |
| The uploaded bytes, in a temporary file until they are read | Not shared. When the process stops, another server ends the job: the file is `unreadable` with `READER_STOPPED` and is uploaded again | Until the job is found without a sign of life |
| Settings | Read from the database for each request or run. One is kept: the most rows a table of a query over several connections may have | 30 seconds for that one, at once for the others |
| Tables that people query, and whether and how much of the query history can be read (`CatalogUsageService`, `QueryHistoryService`) | The key holds the update times of the connection and of its history settings, which are read from the database for each request with the switches | A change of the connection or its settings: at once. New queries: 15 minutes |
| Whether new warehouse sessions are marked as Knecta's (`SessionTagSwitch`) | It expires | 30 seconds |

Kept in the database, so the same on every server:

- **Requests per person and minute** (uploads of context files, context impact, tables named in documents, table usage and the catalog): `RateLimiter`, counted in PostgreSQL over all servers ([#1401](https://github.com/marinoscar/knecta/issues/1401)).
- **Relationships held back from answers.** The mark is in the graph, so it changes with a build, which raises `graph_version`. That a person accepted one, or a later check proved it, is read from the review state for every use, so it raises nothing.
- **Context, drafts, uploads and their jobs.** Saving, joining and the limit of 50 files are decided under the lock of the model or draft. The limit counts the saved files and those still read that will join by themselves, of anybody; at an upload also the person's own files that wait to be saved, never those of others. A `PUT` and a file that joins count again. A file that finds the context full keeps its text and waits for its person (job code `context_file_limit`).
- **Sections.** Their matches carry the model version they were made at (`matched_at_model_version`). A server that reads an older one matches again, and an older match never replaces a newer one.
- **Evidence.** Replaced per source in one transaction, and deleted with its run or model.

The hourly clean-up runs on every server. It deletes by age and by missing owner, so a second one finds nothing left to delete.

## 18. Updating with old and new servers side by side

During an update, servers of the version before epic [#1334](https://github.com/marinoscar/knecta/issues/1334) and new ones work on the same database. The migrations only add, and what the version before reads stays readable to it:

- It never meets a kind it does not know: a SQL file is `file` with `is_sql`.
- It never takes an unsaved upload for a part of the context: that has no `semantic_model_id`.
- A new web page with an older API: no `readAt` comes back, so no `notBefore` is sent; an older API ignores the parameter.

**Accepted limits**, for the release notes. They last until every server runs the new version:

- **Files lose their file data when the context is saved through the version before.** It writes the list again without the columns it does not know: the file name, type, pages and page starts, and the mark of a SQL file, which is then an ordinary file and gives no evidence. The text is never lost. Upload the file again to have them back.
- **New settings go back to their defaults when settings are saved through the version before**, because it keeps only the keys it knows. Set `semanticModel.context.*` and `semanticModel.evidence.*` after the update, or check them then.
- **The version before joins on a relationship that the new one holds back** because it is not proven: it ignores the `heldBack` mark in the graph.
- **Evidence of a run deleted through the version before** stays without an owner until the next hourly clean-up of a new server.

Text for the release notes: "Update all servers before you change settings or edit the context of a semantic model. Until then, saving either through a server that is not updated yet can reset new settings to their defaults, and files in a context keep their text but lose their page numbers and file details."
