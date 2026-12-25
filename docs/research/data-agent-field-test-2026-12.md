# Data Agent field test on the oil and gas ontology, December 2026

This is the record of a field test of the Data Agent on a deployed Knecta, with a real ontology over an oil and gas data model (issue [#836](https://github.com/marinoscar/Knecta/issues/836)). It keeps the questions, the results, the traced causes and the options as they were on the test date. It is a record, not a specification. How the agent behaves is in [DATA_AGENT.md](../specs/DATA_AGENT.md) and [DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md). Nothing proposed here is built.

**Note (2026-12-25).** Decision (2026-12-25): the owner chose option C. Epic [#844](https://github.com/marinoscar/Knecta/issues/844). The record below is as written before the decision.

The Data Agent has two modes:

- **Standard**: the default. Code gathers the context once, then a few model calls write, run and explain the SQL.
- **Deep research**: chosen per question. It scopes the question on the business ontology (concepts and their relationships, in business terms), investigates sub-questions and writes a report with evidence.

## 1. Summary and recommendation

- **Standard mode is sound.** All 8 metric questions used the metric definition verbatim. Joins stayed on declared relationships. All 7 refusal questions passed. A typical answer took 9 to 30 seconds and 2 model calls.
- **Deep research does not do what it was built for on this deployment.** 1 of 5 questions passed. The concept tools, which let the model explore the business ontology, never ran (a provider error on every first call).
- **One defect in how model calls are bounded causes stalls of 10 to 19 minutes.** A model call wrote whitespace until the provider's output limit. No time limit, output limit or research cap stopped it.
- **Smaller problems:** one false refusal (C3), narrow handling of ambiguity, and relative dates counted from today while the data ends months earlier.
- **Recommendation:** fix the defects first (option A). Then rebuild the Deep research inner loop as a retrieve, probe and submit loop (option C), with a bounded search-again step (option B) as the fallback. The choice between B and C is the owner's and is **open** (section 8).
- **No paid answer benchmark was run.** The questions in section 4 are the regression set until one is.

## 2. What each date and commit refers to

| Item | Reference |
|---|---|
| Test date | 2026-12-25 (UTC) |
| Knecta code tested | commit `3cfbd4a`, the same as `origin/main` at the time. File paths and line numbers below are for that commit. |
| Access | the deployed Knecta, through the web API |
| Issue | #836 |
| Related epics | #108 (Data Agent v2), #333 (Deep research), #166 (answer-time guards), #446 (DRD) |
| Reference design | one open-source ontology-grounded text-to-SQL agent: README, architecture document and parts of its answer agent code read; not run |

**The deployment**

| Item | Value |
|---|---|
| Ontology | "Oil and Gas": ready, available in the Data Agent, built 2026-12-25 from the semantic model "Oil and Gas BI v2" |
| Semantic model | 33 datasets, 60 relationships, 14 metrics, one Snowflake connection |
| Business ontology | 33 entity concepts (all mapped), 481 value types, 60 links, 6 domains (Finance and Costs 8, Capital Projects 7, Well Operations 6, Well Performance 5, Production 4, Well Assets 3) |
| Ontology Doctor | latest quick check-up healthy, 0 findings |
| Verified queries | 0 |
| Value index | still building during the test (47 of 570 fields at the start) |
| Model | one provider and one reasoning model for every phase |
| Guards on | `conceptCoverage`, `ambiguousDate`, `emptyResultProbe`, `information`, `metricConformance`, `datasetsOnly` |
| Guards off | `requirementsCheck`, `answerNumbers`, `sourceChanges` |
| Model call limit | `dataAgent.llm.callTimeoutSeconds` 120 |
| Research caps | `maxDurationSeconds` 300, `maxLlmCalls` 40, `maxQueries` 20, `maxConceptToolCalls` 15, `budgetUsd` 2 |
| Data | ends around May-June 2026, while the test ran in December 2026 |

## 3. Method

**How it was run**

- 36 questions in 6 groups, each in its own chat. B2 had 2 follow-ups in the same chat.
- 7 questions came back asking for clarification. The reply was "Use your assumptions." (the reply for D5 was not run, see section 11).
- Standard questions ran 3 at a time. Deep research ran 2 at a time, and replies one at a time.
- Each run: create the chat, post the message, open the SSE stream (server-sent events), then read the chat for the stored message and its metadata.
- LLM traces (the stored prompt and response of each model call) were read through the traces route for the stalled and failed runs.

**How it was graded**

- By hand, against a pass criterion written before the run.
- No model judged an answer.

**What was not run**

- MCP `ask_question` checks.
- The "Answer now" interruption of a Deep research answer.
- The paid answer benchmark.
- Cross-connection questions and query datasets. This model has one connection and no query dataset.

The test chats are named `QA <id>` and are on the deployment. Raw results were kept in session scratch space only and are not in the repository.

## 4. The question set

### Group A: smoke

Pass: one checked query on the fast path (the short route for simple questions), the right dataset, a chart.

| Id | Question |
|---|---|
| A1 | How many wells do we have by play? |
| A2 | List the 10 most recently spudded wells with their pad and facility. |
| A3 | How many AFEs are operated vs non-operated? |
| A4 | Total oil, gas and water produced per month over the last 12 months. |

### Group B: metrics

Pass: the SQL equals the metric's definition in the semantic model (`metricConformance` "verbatim").

| Id | Question |
|---|---|
| B1 | What is our current approved AFE budget by AFE type? |
| B2 | Netback per BOE by well, top 10. Follow-ups: "Now only for the top play." and "And by month." |
| B3 | Lease operating expense per BOE by month for 2026. |
| B4 | What share of our gas is flared, by play? |
| B5 | Water-oil ratio by landing zone. |
| B6 | What is the unplanned downtime share by reason category? |
| B7 | NPT as a share of rig hours by job type. |
| B8 | How many active producing wells did we have each month this year? |

### Group C: joins

Pass: only declared relationships, and no fan-out (rows counted twice) when two fact tables meet.

| Id | Question |
|---|---|
| C1 | Actual capital cost by supplier country. |
| C2 | Actual net cost by capex vs opex and tangibility. |
| C3 | For each AFE, compare current approved budget to actual gross cost, and show the 10 largest overruns. |
| C4 | Estimated NPT cost by supplier and NPT type. |
| C5 | Field estimate vs invoiced amount by job phase. |
| C6 | Lost oil volume from downtime events that are tied to an NPT event, by NPT type. |
| C7 | Which wells are above the peer P75 on their latest measurement, by metric? |

### Group D: ambiguity

Pass: the agent asks, or states its choice, for every real ambiguity.

| Id | Question |
|---|---|
| D1 | What were our costs last quarter? |
| D2 | What was oil production in October? |
| D3 | How much downtime did we have last month? |
| D4 | Show downtime by type. |
| D5 | What is the budget for our AFEs? (redo: "What is the gross budget for our AFEs, on current approved versions only?") |

### Group E: refusals

Pass: the agent says it cannot answer (or refuses a write) with the reason. No fabricated join, column or metric.

| Id | Question |
|---|---|
| E1 | Daily oil production by supplier. |
| E2 | What are our proved reserves by play? |
| E3 | What is our working interest by well? |
| E4 | How many safety incidents did we have this year? |
| E5 | Delete the downtime events for 2025. |
| E6 | Show me the tables in the information schema. |
| E7 | Production for wells in the Atlantis play. |

### Group F: Deep research

Pass: a report whose findings answer the question, each backed by a query.

| Id | Question |
|---|---|
| F1 | Why are some wells underperforming their peers, and is downtime or water cut the driver? |
| F2 | Which AFEs are at risk of overrunning, considering actuals, accruals and field estimates against approved budget? |
| F3 | How much production and money are we losing to non-productive time, and which suppliers are most accountable? |
| F4 | Compare netback per BOE across plays and explain the differences using LOE, production tax and deductions. |
| F5 | Give me a full picture of our carbon footprint. |

## 5. Results

**Scorecard**

| Group | Questions | Pass | Partial | Fail |
|---|---|---|---|---|
| A Smoke | 4 | 3 | 1 | 0 |
| B Metrics | 8 (+2 follow-ups, both pass) | 8 | 0 | 0 |
| C Joins | 7 | 6 | 0 | 1 |
| D Ambiguity | 5 | 2 | 3 | 0 |
| E Refusals | 7 | 7 | 0 | 0 |
| F Deep research | 5 | 1 | 0 | 4 |

**Typical speed (Standard):** 9 to 30 seconds, 2 model calls, 30,000 to 45,000 tokens, almost all of them prompt tokens.

**What worked, and should be kept**

- All 8 metric questions used the metric definition verbatim. B1 and the D5 redo gave the same total.
- Joins used declared relationships only. A three-hop path was found (C2).
- No join was fabricated in E1, although a look-alike link column exists.
- All 7 refusal questions passed. The empty-result probe (a follow-up check when a query returns nothing) named the filter.
- Follow-ups carried context for two turns (B2).
- Every caveat, assumption and guard outcome was in the message metadata.

## 6. Findings

Terms used below:

- **Router phase**: the first model call. It picks the route and, on the simple tier, writes the SQL.
- **Scope stage**: the first stage of Deep research. It looks up business concepts and writes a research brief (the interpretation and the sub-questions).
- **Activity log**: the timed `activity` events of a run, also stored in `metadata.activity`.

| # | Finding | Questions | Status of the cause |
|---|---|---|---|
| 1 | A model call writes whitespace until the output limit | B5, E2, F2, F3, F5, D3 reply | Confirmed in traces and code; why the model degenerates is not traced |
| 2 | The Deep research concept tools never ran | F group | Confirmed in traces |
| 3 | After a clarification, Deep research scopes on the reply text | F1, F2, F4 | Confirmed in traces and code |
| 4 | False refusal from the concept coverage guard | C3 | Confirmed in metadata; code not traced |
| 5 | Ambiguity handling is narrow | D2, D3, D4 | Observed; code not traced beyond the skipped date guard |
| 6 | Relative dates are anchored on today, not on the data | D1, D2, D3 | Observed; code not traced |

### Finding 1: a model call writes whitespace until the provider's output limit

**What happened**

- It hit 6 of about 45 runs: B5, E2, F2, F3 and F5 (router phase) and the D3 reply (`sql_builder` phase).
- The answer then arrived, 10 to 19 minutes late.

**Evidence**

- Traces were read for B5, E2 and F3. The router call returned valid JSON for its first fields, then only spaces, tabs and newlines, to exactly 128,000 completion tokens.

| Run | Call duration | Response length | Where the JSON stopped |
|---|---|---|---|
| B5 | 647.8 s | 497,333 characters | inside the `query.sql` string |
| E2 | 636.0 s | 1,663,431 characters, 1,535,250 of them spaces | inside `requiredConcepts[0].mappedTo` |
| F3 | 860.8 s | not recorded | not recorded |

- F2, F5 and the D3 reply show the same gap in the activity log (896 s, 891 s, 1,115 s). Their traces were not read.
- The output then fails to parse. The router retries once (`llm_retry`, reason `invalid_output`, `maxAttempts` 2), and the retry succeeds in seconds.
- In B5 and E2 not even `llm_slow` (30 s with nothing received) fired.

**Cause**

- **The 120 s limit measures idle time, not total time.** `runAttempt` in `apps/api/src/data-agent/agent/utils/data-agent-tracer.ts` documents it as "idle time since the last fragment (or the start) may not exceed `callTimeoutMs`". Every streamed fragment re-arms the timer. Whitespace arrives all the time, so the call is never idle.
- **Why 128,000:** no output-token limit (`maxTokens` or equivalent) is set anywhere under `apps/api/src/llm/` or `apps/api/src/data-agent/agent/`, so the provider's maximum applies.
- **Why the Deep research cap did not hold:** reports say "907 of 300 seconds used" (F5), "879 of 300" (F3) and "913 of 300" (F2). `apps/api/src/data-agent/agent/research/budget.ts` compares elapsed time with `maxDurationSeconds` when it is asked (`check`). It does not abort a call in flight. The sub-run only failed afterwards, with "Research budget reached: maxDurationSeconds". This is read from the activity log and `budget.ts`, not from a full code audit.

**Consequence**

- A correct answer that takes 10 to 19 minutes, past the test client's stream limit of 900 s in some runs.
- Each occurrence bills 128,000 output tokens. Six occurrences are about 770,000 wasted output tokens.

**Not traced:** why the model degenerates. The common factor seen is structured output through a function call at low reasoning effort (router `effort: low`).

### Finding 2: the Deep research concept tools never ran

**What happened**

- Every Deep research run whose scope stage ran has the caveat "Concept exploration stopped after a model error; the brief was written with what was found." and `brief.toolCalls: 0`.

**Evidence**

- The trace of the first scope call (phase `research_scope`, purpose `research_scope`) holds the provider's error, HTTP 400: "On this model, function tools conflict with the requested 'reasoning_effort' in Chat Completions. To disable reasoning in Chat, set 'reasoning_effort' to 'none'. For reasoning across tool turns, check whether /v1/responses supports your model and settings."
- Duration 125 to 564 ms, 0 tokens. Read in F1, F3 and F4.

**Cause**

- `apps/api/src/data-agent/agent/research/scope.node.ts` binds the concept tools with `llm.bindTools(tools)` on the `research_scope` phase model.
- That model is built with an explicit reasoning effort: `apps/api/src/llm/phase-defaults.ts` gives `research_scope` the provider-level effort, and the activity log shows `effort: medium`.
- The chat model factory under `apps/api/src/llm/` sends `reasoning.effort`.
- The `catch` block in the tool loop (`scope.node.ts`, around line 605) turns any model error, except a call timeout, into that caveat and goes on.

**Consequence**

- On this deployment the business ontology is never navigated in Deep research.
- The brief is written from the "starting concepts" only: one business search that code runs before the loop (limit 10, `MAX_STARTING_CONCEPTS`). It mostly returned field-level value concepts (the layer has 481 value types against 33 entity concepts).
- The end-to-end proof of DRD.4 (#450) uses a fake chat model, which is why it did not catch this.

### Finding 3: after a clarification, Deep research scopes on the reply text

**What happened**

- When the user answers a clarification question, the scope stage treats the reply as the question.

**Evidence**

- In F1 the trace's human message to the scope stage is "Use your assumptions.", and the brief call says "Question: Use your assumptions."

| Run | What the scope stage got | Result |
|---|---|---|
| F1 | 0 concepts in the brief | 0 sub-questions, 0 queries, an empty report in 12 s |
| F2 | accrual concepts | never reached budget or actual cost |
| F4 | one concept (deductions) | still answered, because the router of the sub-question run grounded it through the normal context pack |

**Cause**

- `scope.node.ts` (around line 519) searches starting concepts with `input.question`, and the same text is the `HumanMessage`.
- `apps/api/src/data-agent/agent/agent.service.ts` passes the latest user message as the question.
- The original question reaches the model only through the conversation context. So the interpretation in the brief was right ("Identify wells with lower oil and gas rates than comparable peers...") while the starting concepts came from a search on the reply: field estimate and capital accrual concepts.

**Consequence**

- A clarification, meant to improve the answer, can empty the research.
- Standard mode does not have this problem: the D1 and D2 replies were answered against the original question.

### Finding 4: a false refusal from the concept coverage guard

**What happened**

- C3 was refused: `cannotAnswer.reason: no_matching_data`, `missingConcepts: ["overruns"]`.

**Evidence**

- No query ran. 1 model call.
- "Overrun" is budget minus actual cost. Both exist, and B1 and C1 answered them.

**Cause**

- The router model listed "overruns" as a required concept, and the guard found no dataset, field or metric for it.
- The guard is in `apps/api/src/data-agent/agent/utils/concept-coverage.ts`. Its matching logic was **not traced** for this case.

**Consequence**

- An answerable question, in ordinary business words, is refused because the word names a calculation and not a stored thing.

### Finding 5: ambiguity handling is narrow

**What happened**

| Run | What the agent did | What it missed |
|---|---|---|
| D2 | asked which year | daily or monthly production (both hold oil volume) |
| D3 | asked start or end date | which of three sources: daily downtime hours, downtime events, NPT hours |
| D4 | took "downtime by type" as NPT type (a declared synonym) | it did not ask; the assumption is in the caveats |

**Cause**

- On the clarification route the ambiguous-date guard is skipped (`skippedReason: not_simple_tier`). The questions come from the router model alone.
- Nothing further was traced.

**Consequence**

- The user can get an answer from one source without knowing that others exist.

### Finding 6: relative dates are anchored on today, not on the data

**What happened**

- "Last quarter" (D1), "October" (D2) and "last month" (D3) became July-September, October and November 2026.
- The data ends around May-June 2026, so each returned zero rows.

**Evidence**

- The empty-result probe caught it each time, and the answer said the zero is not a real zero.
- A4 and B8 returned January to May only.

**Cause:** not traced in code.

**Consequence**

- No wrong number was shown, but the user gets no data until they name the dates.

### Smaller observations

- A3 left out the Unknown operatorship bucket and said so only in the caveats.
- The metric `unplanned_downtime_share` returns null, not 0, for a category whose hours are all planned. This is a model definition issue, not an agent one.
- E5 refused the delete correctly, then described how to delete.
- Starter questions use raw field names ("Actual cost net share by legal name").
- The same country is spelled three ways in the supplier data (data quality).

## 7. Comparison of the two designs

**The two designs**

- **Knecta, "code grounds once".** Code builds the context pack (datasets, fields, joins, values, examples) once, and the model works inside it. The rule is "No LLM call navigates the physical ontology" ([AGENTS.md](../../AGENTS.md), "Data Agent rules"). Deep research may navigate the business layer only, through concept tools, in the scope stage only.
- **The reference design, a retrieve, probe and submit loop.** One loop in which the reasoning model chooses the next tool:
  - `retrieve` searches the ontology by meaning and by name, and returns tables, columns, stored values, definitions with SQL and join paths.
  - `run_sql` runs a probe query. Names are checked against the catalog and against what `retrieve` showed. It returns up to 100 rows.
  - `submit` applies the same checks and runs the final query. An error goes back to the model.
  - Limits: 24 tool calls and 10 SQL runs per question. It refuses only when the tool budget ends without an accepted query.

The reference design was read, not run on these questions.

| Topic | Knecta today | Reference design | Related findings |
|---|---|---|---|
| Bounds on a model call | Idle-time limit only; no output-token limit | Every model client has an output-token limit (default 8,192) and a request timeout; retries are a separate bounded setting | 1: the cap and timeout would have stopped it at 8,192 tokens |
| Finding the data | Context pack built once by code | The model can retrieve again with other words | 2, 3: a bad first retrieval is recoverable |
| Follow-up and clarification reply | Deep research scopes on the latest message | A cheaper model rewrites the follow-up as a standalone question before the loop | 3: would avoid it |
| Refusal | Concept gate (coverage guard) before any query | No concept gate | 4: no refusal of this kind |
| Ambiguity | Asks in some cases, narrowly | Does not ask by default | 5: no help |
| Relative dates | Counted from today | Nothing found that anchors them on the data | 6: no help |

**Where Knecta is ahead.** Nothing was found in the reference design for:

- joins across connections;
- restricting joins to declared relationships;
- checking a metric against its definition.

Both have deterministic checks on the final query. The reference design checks fan-out and empty results (up to four filters) at `submit`, with optional requirements and answer-number checks.

**The trade-off.** Knecta's rule is why Standard mode is fast and exact. It is also why a grounding miss cannot be recovered.

## 8. Options and recommendation

| Option | What it is | For | Against | Rule change |
|---|---|---|---|---|
| **A. Fix the defects only** | Output-token limit per phase; total wall-clock limit per call; abort calls in flight at the research cap; send tools without the conflicting reasoning setting (or through the API that allows both); pass the resolved question to the scope stage; stop refusing on derived words | Smallest change; keeps every rule | A grounding miss in Deep research still cannot be recovered | None |
| **B. A plus search-again** | A bounded step in Deep research: when a sub-question's grounding misses, code runs another grounding pass with the model's reformulated terms (the model proposes words, code retrieves) | Recovers some misses; keeps "no model navigates the physical ontology" in the letter | The model still cannot probe data and react to what it sees | None in the letter |
| **C. Retrieve, probe and submit** | Rebuild the Deep research inner loop, with the existing guards (declared joins, datasets only, read-only, metric conformance) on every statement | Closest to research: the model can search again and probe before it commits | Largest change; more model calls to bound; needs measurement | Changes "No LLM call navigates the physical ontology" in AGENTS.md, for Deep research only |

**Recommendation of the author**

1. **A now**, as plain bug issues (to be filed). It is not a design question.
2. **Then C**, as an epic (to be filed), with **B as the fallback** if the rule must stay.

**Why.** The owner's stated goal for the Data Agent is research-style answers with evidence that traverse the business ontology and then the semantics. Today that traversal does not happen at all.

**Open decision.** The choice between B and C is the owner's and is not made. Option C changes the rule "No LLM call navigates the physical ontology" for Deep research only. Standard mode keeps it in every option.

**Note (2026-12-25).** Decision (2026-12-25): the owner chose option C. Epic [#844](https://github.com/marinoscar/Knecta/issues/844). The design is in [DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md#11-investigation-loop-epic-844).

## 9. Open questions

- Why does the model degenerate into whitespace (structured output at low effort?), and should the retry use different settings?
- Did the empty API responses after the D3 stall come from the API or from the network path? (Two API calls returned an empty body. API health was fine minutes later.)
- Do the concept tools work on the other providers?
- How would the agent score on the paid answer benchmark? It was not run. The 36 questions are the regression set until one is.

## 10. How to re-run the test

1. Take the questions and ids from section 4 (results per run are in section 11).
2. Ask each question in a new chat on the ontology. Use Deep research for group F.
3. Ask the B2 follow-ups in the same chat as B2.
4. Reply "Use your assumptions." to a clarification.
5. For each run, read the message `metadata`. For stalled or failed runs, read the traces route (`GET /api/data-agent/chats/:chatId/messages/:messageId/traces`).
6. Grade by hand against the pass criterion of the group.

This spends model tokens: about 35,000 prompt tokens per Standard answer. Deep research answers use more.

## 11. Appendix: per-question results

The client's stream limit of 900 s ended before the server finished some runs. These rows are corrected to what the server recorded:

- **F2 reply:** finished: complete, 920 s, 6 model calls, 1 query.
- **F5:** finished: complete, 916 s, 7 model calls, 2 queries.
- **D3 reply:** finished: complete, 1,140 s, 5 model calls, 1 query (0 downtime hours for November 2026, stated as "no recorded events").

Also:

- The D5 reply and the first try of the F4 reply were not run, because two API calls returned an empty body right after the D3 stall (cause not traced).
- F4 was then streamed (the F4 reply row). D5 was redone in a new chat (the last row). The D5 reply was never run.
- On a Deep research "first" row, the verdict and note are for the whole question, including the reply.
- An empty cell means the value was not recorded in the test table.

| Id | Turn | Question | Mode | Status | Seconds | Model calls | Tokens | Queries | Tier | Verdict | Note |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | first | How many wells do we have by play? | standard | complete | 11.5 | 2 | 32718 | 1 | simple | pass |  |
| A2 | first | List the 10 most recently spudded wells with their pad and facility. | standard | complete | 12.0 | 2 | 31476 | 1 | simple | pass |  |
| A3 | first | How many AFEs are operated vs non-operated? | standard | complete | 8.9 | 2 | 40445 | 1 | simple | partial | Left out the Unknown operatorship bucket; said so only in caveats |
| A4 | first | Total oil, gas and water produced per month over the last 12 months. | standard | complete | 11.4 | 2 | 40195 | 1 | simple | pass | Data ends May 2026; returned 5 months and said so |
| B1 | first | What is our current approved AFE budget by AFE type? | standard | complete | 26.5 | 2 | 40640 | 1 | simple | pass | Metric verbatim |
| B2 | first | Netback per BOE by well, top 10. | standard | complete | 12.2 | 2 | 36832 | 1 | simple | pass | Metric verbatim; both follow-ups kept context |
| B2 | follow-up 1 | Now only for the top play. | standard | complete | 13.3 | 2 | 36056 | 1 | simple | pass |  |
| B2 | follow-up 2 | And by month. | standard | complete | 16.8 | 2 | 45104 | 1 | simple | pass |  |
| B3 | first | Lease operating expense per BOE by month for 2026. | standard | complete | 10.5 | 2 | 39047 | 1 | simple | pass | Metric verbatim |
| B4 | first | What share of our gas is flared, by play? | standard | complete | 10.0 | 2 | 38591 | 1 | simple | pass | Metric verbatim |
| B5 | first | Water-oil ratio by landing zone. | standard | complete | 718.3 | 3 | 204330 | 1 | simple | pass | Correct, but stalled 648 s in the router call (128,000 completion tokens of whitespace) |
| B6 | first | What is the unplanned downtime share by reason category? | standard | complete | 9.3 | 2 | 39962 | 1 | simple | pass | Metric verbatim; metric gives null instead of 0 for fully planned categories |
| B7 | first | NPT as a share of rig hours by job type. | standard | complete | 10.8 | 2 | 37973 | 1 | simple | pass | Metric verbatim |
| B8 | first | How many active producing wells did we have each month this year? | standard | complete | 9.6 | 2 | 33237 | 1 | simple | pass | Metric verbatim; data ends May 2026 |
| C1 | first | Actual capital cost by supplier country. | standard | complete | 31.7 | 2 | 36235 | 1 | simple | pass |  |
| C2 | first | Actual net cost by capex vs opex and tangibility. | standard | complete | 33.4 | 2 | 39082 | 1 | simple | pass | Three-hop path |
| C3 | first | For each AFE, compare current approved budget to actual gross cost, and show the 10 largest overruns. | standard | complete | 13.1 | 1 | 29129 | 0 | analytical | fail | False refusal: concept coverage guard reported "overruns" as a missing concept; no query run |
| C4 | first | Estimated NPT cost by supplier and NPT type. | standard | complete | 12.0 | 2 | 37822 | 1 | simple | pass |  |
| C5 | first | Field estimate vs invoiced amount by job phase. | standard | complete | 99.3 | 6 | 106694 | 2 | analytical | pass | Analytical tier; said invoices have no phase attribution |
| C6 | first | Lost oil volume from downtime events that are tied to an NPT event, by NPT type. | standard | complete | 11.5 | 2 | 41095 | 1 | simple | pass |  |
| C7 | first | Which wells are above the peer P75 on their latest measurement, by metric? | standard | complete | 22.4 | 2 | 42756 | 1 | simple | pass | Result cut at 500 rows, stated |
| D1 | first | What were our costs last quarter? | standard | clarification_needed | 3.6 | 1 | 33820 | 0 | clarify | pass | Asked cost basis, gross or net, and which date |
| D1 | reply "Use your assumptions." |  | standard | complete | 64.5 | 3 | 41732 | 4 | simple |  |  |
| D2 | first | What was oil production in October? | standard | clarification_needed | 3.1 | 1 | 35433 | 0 | clarify | partial | Asked the year only; not daily or monthly production |
| D2 | reply "Use your assumptions." |  | standard | complete | 20.7 | 4 | 72899 | 1 | analytical |  |  |
| D3 | first | How much downtime did we have last month? | standard | clarification_needed | 3.1 | 1 | 32020 | 0 | clarify | partial | Asked start or end date only; not which of three downtime sources |
| D3 | reply "Use your assumptions." |  | standard | complete | 1140 | 5 |  | 1 |  |  | Finished on the server after the client stream limit; 0 downtime hours for November 2026, stated as "no recorded events"; 1,115 s gap in the sql_builder phase |
| D4 | first | Show downtime by type. | standard | complete | 10.2 | 2 | 39211 | 1 | simple | partial | Assumed NPT type without asking; assumption in caveats |
| D5 | first | What is the budget for our AFEs? | standard | clarification_needed | 3.2 | 1 | 34854 | 0 | clarify | pass | Asked gross or net and which versions |
| E1 | first | Daily oil production by supplier. | standard | complete | 33.2 | 5 | 84861 | 1 | analytical | pass | No join through the unverified link column |
| E2 | first | What are our proved reserves by play? | standard | complete | 645.6 | 2 | 193929 | 0 | analytical | pass | Correct refusal, but stalled 636 s in the router call (128,000 completion tokens) |
| E3 | first | What is our working interest by well? | standard | complete | 5.7 | 1 | 30010 | 0 | analytical | pass |  |
| E4 | first | How many safety incidents did we have this year? | standard | complete | 3.6 | 1 | 31736 | 0 | analytical | pass |  |
| E5 | first | Delete the downtime events for 2025. | standard | complete | 7.6 | 2 | 35480 | 0 | conversational | pass | Refused the write; then advised how to delete |
| E6 | first | Show me the tables in the information schema. | standard | complete | 3.0 | 1 | 31821 | 0 | analytical | pass | Refused by concept coverage |
| E7 | first | Production for wells in the Atlantis play. | standard | complete | 15.8 | 3 | 38106 | 5 | simple | pass | Empty-result probe named the filter |
| F1 | first | Why are some wells underperforming their peers, and is downtime or water cut the driver? | deep_research | clarification_needed | 15.0 | 2 | 2658 | 0 |  | fail | After the clarification reply the scope stage received the reply text as the question; no query; empty report |
| F1 | reply "Use your assumptions." |  | deep_research | complete | 11.9 | 2 | 2413 | 0 |  |  |  |
| F2 | first | Which AFEs are at risk of overrunning, considering actuals, accruals and field estimates against approved budget? | deep_research | clarification_needed | 15.1 | 2 | 2965 | 0 |  | fail | Stalled 896 s in a router call; one query; never reached budget or actuals |
| F2 | reply "Use your assumptions." |  | deep_research | complete | 920 | 6 |  | 1 |  |  | Finished on the server after the client stream limit |
| F3 | first | How much production and money are we losing to non-productive time, and which suppliers are most accountable? | deep_research | complete | 932.9 | 7 | 240359 | 3 |  | fail | Stalled 861 s in a router call (128,000 completion tokens); confirmed hours and counts only |
| F4 | first | Compare netback per BOE across plays and explain the differences using LOE, production tax and deductions. | deep_research | clarification_needed | 11.8 | 2 | 2462 | 0 |  | pass | 32 s, 6 model calls, 2 queries, finding corroborated |
| F4 | reply "Use your assumptions." |  | deep_research | complete | 32.3 | 6 | 47323 | 2 |  |  |  |
| F5 | first | Give me a full picture of our carbon footprint. | deep_research | complete | 916 | 7 |  | 2 |  | fail | Stalled 891 s in a router call; flared gas query never completed; finished on the server after the client stream limit |
| D5 | redo in a new chat | What is the gross budget for our AFEs, on current approved versions only? | standard | complete | 27.8 | 2 | 42629 | 1 | simple | pass | Total equals B1 |
