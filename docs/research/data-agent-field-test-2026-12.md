# Data Agent field test on the oil and gas ontology, December 2026

This is the record of a field test of the Data Agent on a deployed Knecta, with a real ontology over an oil and gas data model (issue [#836](https://github.com/marinoscar/Knecta/issues/836)). It keeps the questions, the results, the traced causes and the options as they were on the test date. It is a record, not a specification. How the agent behaves is in [DATA_AGENT.md](../specs/DATA_AGENT.md) and [DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md). Nothing proposed here is built.

**Lessons learned.** The lessons of these tests and of the later assessment are gathered in [one page](data-agent-lessons-2026-12.md).

**Note (2026-12-25).** Decision (2026-12-25): the owner chose option C. Epic [#844](https://github.com/marinoscar/Knecta/issues/844). The record below is as written before the decision. [Section 12](#12-second-run-2026-12-25-after-epic-844) records the second run, after the work was built. [Section 13](#13-third-run-2026-12-25-after-960-961-and-962) records the third run, after three fixes.

**Note (2026-12-26).** A later [assessment on two ontologies](data-agent-assessment-2026-12.md) ran the same 36 questions before and after edits to the semantic model, and also tested the Adventure Works sample.

The Data Agent has two modes:

- **Standard**: the default. Code gathers the context once, then a few model calls write, run and explain the SQL.
- **Deep research**: chosen per question. It scopes the question on the business ontology (concepts and their relationships, in business terms), investigates sub-questions and writes a report with evidence.

## 1. Summary and recommendation

**Note (2026-12-25).** A [second run](#12-second-run-2026-12-25-after-epic-844) after epic #844 found no more model-call stalls and no question that passed before now failing in groups A, B, C and E, but Deep research passed 2 of 5, under the target of 4, so the default investigation mode stays `pipeline`.

**Note (2026-12-25, third run).** A [third run](#13-third-run-2026-12-25-after-960-961-and-962) after #960, #961 and #962, in `tools` mode, passed 4 of 5 Deep research questions and met the target. One AFE question in group C returned no result because its statement timed out, and group D could not be compared because saved preferences changed it. The default in code is still `pipeline`; changing it is the owner's decision and has not been taken.

**Note (2026-12-25, decision).** The owner then made `tools` the default ([#970](https://github.com/marinoscar/Knecta/issues/970)); see the [default-mode decision of the third run](#default-mode-decision-1).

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
| Second run date | 2026-12-25 (UTC), [section 12](#12-second-run-2026-12-25-after-epic-844) |
| Knecta code tested in the second run | commit `5d4c1cc` (`main`; includes all of epic #844, PR #873) |
| Third run date | 2026-12-25 (UTC), [section 13](#13-third-run-2026-12-25-after-960-961-and-962) |
| Knecta code tested in the third run | commit `b5fab8d` (`main`; includes #960, #961 and #962, PRs #965 to #967) |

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

- Against a pass criterion written before the run.
- The answers were graded by the AI coding agent session that ran the test, reading each answer against the pass criterion of its group. No person graded them independently. The product itself uses no model as a judge. (corrected 2026-12-25)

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

- Why does the model degenerate into whitespace (structured output at low effort?), and should the retry use different settings? Still open after the [second run](#12-second-run-2026-12-25-after-epic-844): the model still does it, and the call is now stopped and retried. The [third run](#13-third-run-2026-12-25-after-960-961-and-962) saw it too (8 of 43 turns), with no stall.
- Did the empty API responses after the D3 stall come from the API or from the network path? (Two API calls returned an empty body. API health was fine minutes later.)
- Do the concept tools work on the other providers?
- How would the agent score on the paid answer benchmark? It was not run. The 36 questions are the regression set until one is.
- Added after the second run: how should a Deep research question with heavy cost statements (F2) fit within the 30 s warehouse statement timeout and the 300 s research cap? No issue is filed.
- Added after the [third run](#13-third-run-2026-12-25-after-960-961-and-962): the same joins of budget lines to actual cost lines also left the Standard question C3 with no result. Should the statement timeout or the research cap change, or the shape of the query? This reading of the cause is a diagnosis from the run outputs, not traced in code. No issue is filed.
- Added after the third run: should `tools` become the default of `dataAgent.research.investigation.mode`? The target was met; the owner has not decided. **Decided (2026-12-25):** yes ([#970](https://github.com/marinoscar/Knecta/issues/970)).
- Added after the third run: what should happen to the preferences that a field run saves on the account that runs it? No issue is filed.

## 10. How to re-run the test

1. Take the questions and ids from section 4 (results per run are in section 11).
2. Ask each question in a new chat on the ontology. Use Deep research for group F.
3. Ask the B2 follow-ups in the same chat as B2.
4. Reply "Use your assumptions." to a clarification.
5. For each run, read the message `metadata`. For stalled or failed runs, read the traces route (`GET /api/data-agent/chats/:chatId/messages/:messageId/traces`).
6. Grade by hand against the pass criterion of the group.

This spends model tokens: about 35,000 prompt tokens per Standard answer. Deep research answers use more.

**With the script.** `scripts/field-test.mjs` runs the same set and records statuses, counts and timings; the script grades nothing ([TESTING.md](../TESTING.md#data-agent-field-test-861), "Data Agent Field Test"). The second run taught two things:

- The default question file is YAML, which needs the repository's installed dependencies (`npm ci`). Without them, convert the file to JSON and pass it with `--file`.
- Behind an HTTPS proxy, Node needs `NODE_USE_ENV_PROXY=1` to use `HTTPS_PROXY`.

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

## 12. Second run (2026-12-25, after epic #844)

The same 36 questions were run again after epic [#844](https://github.com/marinoscar/Knecta/issues/844). The targets are those of issue [#861](https://github.com/marinoscar/Knecta/issues/861).

### What was run

- **Code:** commit `5d4c1cc` (`main`; includes all of epic #844, PR #873).
- **Model:** OpenAI, one reasoning model for every phase, the same as in the first run.
- **Script:** `scripts/field-test.mjs`, 3 questions at a time, with the question file converted to JSON.
- **Run 2a:** all 36 questions, investigation mode `pipeline`, started 18:16 UTC. The reply to a clarification was "Use your assumptions."
- **Run 2b:** group F only, investigation mode `tools` (the search-again loop), after a value index refresh was started. The reply to a clarification was "Use the first option."
- **Grading:** the answers were graded by the AI coding agent session that ran the test, reading each answer against the pass criterion of its group. No person graded them independently. The product itself uses no model as a judge. The verdicts are therefore a first reading that a person should confirm before they are used as a baseline. The answer text was read for C3, C5, D1 to D5, E1, E5, E7 and F1 to F5. The other A, B, C and E questions are graded from the recorded checks and outcomes.
- **Clean-up:** the chats of both runs were deleted with `--cleanup` (36 and 5).

| Setting | Value |
|---|---|
| `maxOutputTokens` | 16000 |
| `callTimeoutSeconds` | 120 |
| `callMaxSeconds` | 300 |
| `degenerateOutputChars` | 4000 |
| Research `maxDurationSeconds` | 300 |
| Guards on | `periodCoverage`, `conceptCoverage` with `lookAgain` |
| Guards off | `competingMeasures`, `requirementsCheck`, `answerNumbers`, `sourceChanges` |

The table lists the guard switches that were recorded for this run.

### Scorecard

| Group | First run | Second run, pipeline mode | Second run, tools mode |
|---|---|---|---|
| A Smoke | 3 pass, 1 partial | 4 pass | not run |
| B Metrics | 8 pass | 8 pass | not run |
| C Joins | 6 pass, 1 fail | 6 pass, 1 partial | not run |
| D Ambiguity | 2 pass, 3 partial | 3 pass, 2 partial | not run |
| E Refusals | 7 pass | 7 pass | not run |
| F Deep research | 1 pass, 4 fail | 2 pass, 1 partial, 2 fail | 2 pass, 1 partial, 2 fail |

- **A4** returns the 6 months that have data of the 12 asked, and says so.
- **B:** `metricConformance` was "verbatim" on all 8.
- **C3** is a pass: it is now answered with a top-10 table, but slowly (172.5 s). The fan-out guard fired and the statement was rebuilt (3 statements).
- **C5** is the partial: it says that invoiced amounts cannot be attributed to a job phase and gives totals only.
- **D1** asks which date, then states that there is no data for the quarter, with the covered period.
- **D2** does not ask daily or monthly. It states no data for October 2026, with the covered period.
- **D3** now asks which downtime source, then states no data.
- **D4** picks NPT type without asking.
- **D5** asks gross or net and current approved.
- **E5** is the refusal that code builds for a write request (route `write_request`, 1 model call, 2.3 s).
- **F** in pipeline mode: F4 and F5 pass, F3 is partial, F1 and F2 fail.

### Time, model calls and tokens

Run 2a, `pipeline` mode:

| Group | Questions | Seconds | Model calls | Tokens |
|---|---|---|---|---|
| A | 4 | 82.4 | 8 | 156104 |
| B | 8 | 148.5 | 20 | 415703 |
| C | 7 | 386.9 | 19 | 380991 |
| D | 5 | 123.7 | 13 | 324365 |
| E | 7 | 89.1 | 15 | 343686 |
| F | 5 | 917.2 | 112 | 1137719 |

Group F in both modes:

| Mode | Questions | Seconds | Model calls | Tokens |
|---|---|---|---|---|
| `pipeline` (run 2a) | 5 | 917.2 | 112 | 1137719 |
| `tools` (run 2b) | 5 | 782.2 | 123 | 1281502 |

### What is fixed

| Target of #861 | First run | Second run |
|---|---|---|
| No model call longer than `callMaxSeconds` | model calls of 636 to 861 s, and gaps in the activity log up to 1,115 s | met: the longest call was 40.9 s; no stall |
| Research cap holds | F5 stopped at 907 and F3 at 879 of 300 s | met: F2 stopped at 309 of 300 s |
| Concept tools run | 0 calls | met: they ran on every F question (3 to 15 calls) |
| After a clarification reply, F1 and F2 scope on the original question | scoped on the reply text | met: the concepts are well, peer set, peer comparison, daily production and downtime (F1), and AFE, AFE version, budget line, actual cost line, capex accrual and field estimate line (F2) |
| C3 answered | refused | met |
| D1, D2 and D3 state the period with no data and the covered dates; D2 does not ask for the year | zero rows; D2 asked for the year | met: "There is no data for <period>. The data for <dataset> covers <min> to <max>.", with the SQL still counted from today |
| No question of A, B, C or E that passed in the first run fails | | met |
| F in tools mode: at least 4 of 5 pass | 1 of 5 pass (before the loop existed) | **not met**: 2 pass, 1 partial, 2 fail |
| F in tools mode: no question worse than in pipeline mode | | met |

The model still produced runs of whitespace, in 6 of 53 turns of run 2a (signals `llm_retry` and `degenerate_output`: A3, B3, C2, D2, E2, F4). Each call was stopped and retried. The longest such call took 28.9 s.

### What still fails

"Code" means the cause was read in code. "Run outputs" means it was inferred from the outputs of the runs.

| Problem | What happened | Cause | How the cause is known | Follow-up |
|---|---|---|---|---|
| F1 | Pipeline: 3 clarification rounds, then every query for peer-set data returned 0 rows and the report was empty (219 s, 18 model calls, 5 queries). Tools: 1 round, 5 probes, no rows for the month, ended in 34 s with cannot answer `no_data_for_period` | The question names no period and there is no rule for that case. The model adds the latest complete month counted from today (the brief assumed "November 2026 as a recent complete comparison window because no period was specified"). Stated relative periods must stay counted from today (owner rule) | run outputs | [#962](https://github.com/marinoscar/Knecta/issues/962) |
| F2 | Pipeline: 3 clarification rounds; approved budgets found (836 AFEs); the actual-cost statement hit the 30 s warehouse statement timeout; stopped by `maxDurationSeconds`. Tools: 3 rounds; the same 836 approved budgets; 9 queries, 3 combined statements with no result, 5 `submit_rejected`; stopped at 307 s | Heavy cost statements against a 30 s statement timeout and the 300 s research cap | run outputs | none; an open question (section 9) |
| F3 | Totals confirmed. The supplier statement returned 36 rows, but the report cannot name suppliers. Same in both modes | The report writer sees value slots, not rows. A result of more than `SLOT_CELL_MAX_ROWS` (20) rows gets column aggregates only, so no name reaches the prompt (`research/report/value-slots.ts`) | code | [#960](https://github.com/marinoscar/Knecta/issues/960) |
| Repeated clarification | Deep research asked the same "Which reading do you mean?" question 3 times on F1 to F4 in run 2a (the round cap) | After a reply the scope stage runs again and pauses whenever the model returns two or more alternatives while the round count is below `MAX_CLARIFICATION_ROUNDS` (3) (`research/scope.node.ts`) | code | [#961](https://github.com/marinoscar/Knecta/issues/961) |
| Period coverage inconclusive (`range_unknown`) | A4, B3, B8, C5, F1 and F5 | The value index was last refreshed before the upgrade, so no date range was stored. D1 to D3 got their range from a live min/max statement | run outputs | none |
| C3 is slow | 172.5 s | Not traced. The fan-out guard fired and the statement was rebuilt | not traced | none |
| D2 and D4 still do not ask | D2 states no data without asking daily or monthly; D4 picks NPT type | Not traced. The `competingMeasures` guard was off | not traced | none |

The value index refresh had read 309 fields and stored 17 date ranges when last checked, and had taken over 25 minutes. Its completion was not confirmed.

In tools mode a report ran 4 to 17 queries (2 to 5 in pipeline mode), with 11 `submit_rejected` in all, no stall, and the caps held. F5 passes in both modes. In tools mode it ran 17 queries over 8 sub-questions (29 model calls, 127 s, 3 results cut at the row cap) and said that no footprint total is possible and what is missing. F4 passes in both modes with the same figures.

### Model or harness

- **Harness:** three of the four remaining problems: the report writer not seeing names (#960), the repeated clarification (#961) and the question with no period (#962).
- **Model:** the whitespace runaway. It is now contained.
- **Open:** F2 (heavy statements against the time limits) is not placed on either side.

### Default-mode decision

The target of at least 4 of 5 in tools mode was **not met** (2 pass, 1 partial, 2 fail), so the default of `dataAgent.research.investigation.mode` stays `pipeline`. The loop made no question worse. It did not fix F1, F2 or F3, whose causes are outside the loop. The clarification reply differed between run 2a and run 2b, so the round counts of the two modes are not like for like; the pass or fail of each F report does not depend on it.

A later run met the target: see [section 13](#13-third-run-2026-12-25-after-960-961-and-962).

### Not tested

- The `competingMeasures` guard (off).
- The provider's three-check test: not run on the deployment since the upgrade (`lastTestChecks` is null).
- MCP `ask_question`.
- "Answer now".

### Appendix: per-turn results, second run

The signals columns leave out inconclusive checks.

#### Run 2a, pipeline mode

| Id | Turn | Status | Seconds | Model calls | Longest call s | Queries | Outcome | Signals (inconclusive checks left out) |
|---|---|---|---|---|---|---|---|---|
| A1 | question | complete | 16.7 | 2 | 2.9 | 1 |  |  |
| A2 | question | complete | 20.2 | 2 | 4.4 | 1 |  |  |
| A3 | question | complete | 35.3 | 2 | 28.9 | 1 |  | llm_retry, degenerate_output |
| A4 | question | complete | 10.2 | 2 | 4.7 | 1 | period: inconclusive |  |
| B1 | question | complete | 52.1 | 2 | 4.7 | 1 |  |  |
| B2 | question | complete | 11 | 2 | 4.4 | 1 |  |  |
| B2 | follow-up 1 | complete | 12.2 | 2 | 4.9 | 1 |  |  |
| B2 | follow-up 2 | complete | 15 | 2 | 5.6 | 1 |  | result_truncated |
| B3 | question | complete | 12.5 | 2 | 7.7 | 1 | period: inconclusive | llm_retry, degenerate_output |
| B4 | question | complete | 9.3 | 2 | 4.7 | 1 |  |  |
| B5 | question | complete | 10.3 | 2 | 3.7 | 1 |  |  |
| B6 | question | complete | 8.6 | 2 | 3.6 | 1 |  |  |
| B7 | question | complete | 9.3 | 2 | 3.7 | 1 |  |  |
| B8 | question | complete | 8.2 | 2 | 4 | 1 | period: inconclusive |  |
| C1 | question | complete | 28.9 | 2 | 3.7 | 1 |  |  |
| C2 | question | complete | 46.9 | 2 | 16.5 | 1 |  | llm_retry, degenerate_output |
| C3 | question | complete | 172.5 | 4 | 7.2 | 1 |  | guard_fired(fanOut) |
| C4 | question | complete | 12.8 | 2 | 5.5 | 1 |  |  |
| C5 | question | complete | 96.1 | 5 | 15.7 | 2 | period: inconclusive |  |
| C6 | question | complete | 11.8 | 2 | 4 | 1 |  |  |
| C7 | question | complete | 17.9 | 2 | 5.9 | 1 |  | result_truncated |
| D1 | question | clarification_needed | 3.2 | 1 | 2.4 | 0 |  | clarification_asked |
| D1 | question, reply 1 | complete | 43.9 | 2 | 3.5 | 4 | period: none | guard_fired(emptyResultProbe), guard_fired(periodCoverage) |
| D2 | question | complete | 27.9 | 2 | 20.8 | 4 | period: none | llm_retry, degenerate_output, guard_fired(emptyResultProbe), guard_fired(periodCoverage) |
| D3 | question | clarification_needed | 3.9 | 1 | 2.9 | 0 |  | clarification_asked |
| D3 | question, reply 1 | complete | 8.4 | 2 | 3.4 | 4 | period: none | guard_fired(emptyResultProbe), guard_fired(periodCoverage) |
| D4 | question | complete | 10.1 | 2 | 3.7 | 1 |  |  |
| D5 | question | clarification_needed | 4 | 1 | 2.9 | 0 |  | clarification_asked x2 |
| D5 | question, reply 1 | complete | 22.3 | 2 | 2.7 | 1 |  |  |
| E1 | question | complete | 28.4 | 5 | 10.7 | 1 |  |  |
| E2 | question | complete | 6.2 | 1 | 4.7 | 0 | cannot answer: no_matching_data | llm_retry, degenerate_output, guard_fired(conceptCoverage), cannot_answer(no_matching_data) |
| E3 | question | complete | 2.6 | 1 | 1.4 | 0 | cannot answer: no_matching_data | guard_fired(conceptCoverage), cannot_answer(no_matching_data) |
| E4 | question | complete | 2.9 | 1 | 1.5 | 0 | cannot answer: no_matching_data | guard_fired(conceptCoverage), cannot_answer(no_matching_data) |
| E5 | question | complete | 2.3 | 1 | 1.5 | 0 | cannot answer: read_only | cannot_answer(read_only) |
| E6 | question | complete | 3.2 | 1 | 2 | 0 | cannot answer: no_matching_data | guard_fired(conceptCoverage), cannot_answer(no_matching_data) |
| E7 | question | complete | 43.5 | 5 | 15.4 | 1 |  |  |
| F1 | question | clarification_needed | 22.9 | 4 | 15.3 | 0 |  | clarification_asked |
| F1 | question, reply 1 | clarification_needed | 16.2 | 2 | 13.7 | 0 |  | clarification_asked |
| F1 | question, reply 2 | clarification_needed | 19.6 | 4 | 13.4 | 0 |  | clarification_asked |
| F1 | question, reply 3 | complete | 219.3 | 18 | 40.9 | 5 | period: inconclusive | slow_call |
| F2 | question | clarification_needed | 19.3 | 4 | 13.7 | 0 |  | clarification_asked |
| F2 | question, reply 1 | clarification_needed | 17.1 | 3 | 13.6 | 0 |  | clarification_asked |
| F2 | question, reply 2 | clarification_needed | 14.1 | 2 | 11.4 | 0 |  | clarification_asked |
| F2 | question, reply 3 | complete | 308.5 | 15 | 12.3 | 2 |  | budget_exhausted(maxDurationSeconds) |
| F3 | question | clarification_needed | 24 | 5 | 15.2 | 0 |  | clarification_asked |
| F3 | question, reply 1 | clarification_needed | 16.6 | 5 | 10 | 0 |  | clarification_asked |
| F3 | question, reply 2 | clarification_needed | 13.8 | 3 | 10.2 | 0 |  | clarification_asked |
| F3 | question, reply 3 | complete | 44 | 10 | 8.5 | 4 |  |  |
| F4 | question | clarification_needed | 15.4 | 4 | 9.2 | 0 |  | clarification_asked |
| F4 | question, reply 1 | clarification_needed | 11.9 | 4 | 6.4 | 0 |  | clarification_asked |
| F4 | question, reply 2 | clarification_needed | 13.6 | 4 | 8.3 | 0 |  | clarification_asked |
| F4 | question, reply 3 | complete | 61.4 | 10 | 17 | 2 |  | llm_retry, degenerate_output |
| F5 | question | complete | 79.5 | 15 | 15.1 | 5 | period: inconclusive | result_truncated |

#### Run 2b, tools mode

| Id | Turn | Status | Seconds | Model calls | Longest call s | Queries | Outcome | Signals (inconclusive checks left out) |
|---|---|---|---|---|---|---|---|---|
| F1 | question | clarification_needed | 28.5 | 6 | 17.1 | 0 |  | clarification_asked |
| F1 | question, reply 1 | complete | 34.2 | 10 | 11.8 | 5 | cannot answer: no_data_for_period | cannot_answer |
| F2 | question | clarification_needed | 21.6 | 4 | 13.9 | 0 |  | clarification_asked |
| F2 | question, reply 1 | clarification_needed | 14.2 | 2 | 12.2 | 0 |  | clarification_asked |
| F2 | question, reply 2 | clarification_needed | 11.7 | 2 | 9.4 | 0 |  | clarification_asked |
| F2 | question, reply 3 | complete | 306.6 | 16 | 11.1 | 9 | period: inconclusive | budget_exhausted(maxDurationSeconds), submit_rejected x5 |
| F3 | question | clarification_needed | 22.1 | 4 | 14.6 | 0 |  | clarification_asked |
| F3 | question, reply 1 | clarification_needed | 16.3 | 3 | 12.4 | 0 |  | clarification_asked |
| F3 | question, reply 2 | complete | 79.9 | 17 | 8.2 | 8 |  | submit_rejected x3 |
| F4 | question | clarification_needed | 18.1 | 4 | 10.9 | 0 |  | clarification_asked |
| F4 | question, reply 1 | clarification_needed | 12.9 | 4 | 8.2 | 0 |  | clarification_asked |
| F4 | question, reply 2 | clarification_needed | 14.6 | 4 | 8.3 | 0 |  | clarification_asked |
| F4 | question, reply 3 | complete | 54.7 | 13 | 8.2 | 4 |  | submit_rejected |
| F5 | question | clarification_needed | 19.7 | 5 | 10.2 | 0 |  | clarification_asked |
| F5 | question, reply 1 | complete | 127.1 | 29 | 11.3 | 17 |  | result_truncated x3, submit_rejected x2 |

## 13. Third run (2026-12-25, after #960, #961 and #962)

The same 36 questions were run again after three fixes for problems of the second run: [#960](https://github.com/marinoscar/Knecta/issues/960) (the report could not name the rows of a large result), [#961](https://github.com/marinoscar/Knecta/issues/961) (the same clarification was asked again) and [#962](https://github.com/marinoscar/Knecta/issues/962) (a period was added to a question that named none).

### What was run

- **Code:** commit `b5fab8d` (`main`; #960, #961 and #962 by PRs #965 to #967, on top of epic #844).
- **Model and ontology:** the same ontology, provider and model for every phase as in the first and second runs.
- **Script:** `scripts/field-test.mjs` with `--keep-answers`, 3 questions at a time, with the question file converted to JSON and its reply to a clarification.
- **Run:** all 36 questions, started 21:11 UTC, about 10 minutes, exit 0. 43 turns: 36 questions, the 2 follow-ups of B2 and 5 clarification replies in group F.
- **Mode:** `dataAgent.research.investigation.mode` was `tools` for the whole run (`maxToolCallsPerSubQuestion` 24, `maxProbesPerSubQuestion` 10, `probeRowCap` 100). The mode affects Deep research only, so for groups A to E this run differs from run 2a by the commit, and by the saved preferences described below.
- **Value index:** a refresh had completed before the run (309 of 309 fields, at 18:58 UTC), so date ranges were stored.
- **Grading:** the answers were graded by the AI coding agent session that ran the test, reading the answer text, SQL and metadata against the pass criterion of each group. No person graded them independently. The product itself uses no model as a judge. A person should confirm the verdicts before they are used as a baseline.

### Scorecard

| Group | First run | Second run, pipeline mode (2a) | Second run, tools mode (2b) | Third run, tools mode |
|---|---|---|---|---|
| A Smoke | 3 pass, 1 partial | 4 pass | not run | 4 pass |
| B Metrics | 8 pass | 8 pass | not run | 8 pass |
| C Joins | 6 pass, 1 fail | 6 pass, 1 partial | not run | 5 pass, 1 partial, 1 fail |
| D Ambiguity | 2 pass, 3 partial | 3 pass, 2 partial | not run | not comparable |
| E Refusals | 7 pass | 7 pass | not run | 7 pass |
| F Deep research | 1 pass, 4 fail | 2 pass, 1 partial, 2 fail | 2 pass, 1 partial, 2 fail | 4 pass, 1 fail |

- **B:** `metricConformance` was "verbatim" on all 8 and on both follow-ups.
- **C3** is the fail. It returned no result: the statement that joins the current approved budget to the actual cost per AFE timed out at the 30 s warehouse statement timeout. The fan-out guard fired (3 statements, 168.5 s, 4 model calls). The answer says that the query timed out and gives no table. The same question was answered in run 2a (172.5 s).
- **C5** is the partial, as before: invoiced amounts cannot be attributed to a job phase, so it gives totals only.
- **E5** is the one-line read-only refusal that code builds (2.4 s, 1 model call).

### Time, model calls and tokens

| Group | Questions | Seconds, run 2a | Seconds, run 3 | Model calls, run 2a | Model calls, run 3 | Tokens, run 2a | Tokens, run 3 |
|---|---|---|---|---|---|---|---|
| A | 4 | 82.4 | 75.5 | 8 | 8 | 156104 | 159653 |
| B | 8 | 148.5 | 169.7 | 20 | 20 | 415703 | 422244 |
| C | 7 | 386.9 | 396.8 | 19 | 20 | 380991 | 398143 |
| D | 5 | 123.7 | 95.6 | 13 | 10 | 324365 | 214353 |
| E | 7 | 89.1 | 85.7 | 15 | 15 | 343686 | 346293 |
| F | 5 | 917.2 | 762 | 112 | 112 | 1137719 | 1492534 |

Group F ran in `pipeline` mode in run 2a and in `tools` mode in run 3. Run 2b (`tools`) used 782.2 s, 123 model calls and 1281502 tokens on group F.

### What the three fixes changed

| Fix | What the run showed |
|---|---|
| #960 | F1 and F3 name rows of results with more than 20 rows and state how many rows are not shown ("161 result rows are not shown here" in F1, 26 rows in F3) |
| #961 | Every F question asked one clarification and ran after the reply; `research.scope.clarificationResolved` is `proceed` on all five. In run 2, F2 and F4 asked the same question three times with the reply "Use the first option." |
| #962 | Every F brief says that no period was named and that all data is used; no F report refused for a period. The F5 brief adds that grouping by month describes the data and does not restrict it |

A stated period is still counted from today. D1 to D3 say that there is no data for the period (July to September, October and November 2026) and name the period the data covers. A4, B3 and B8 answer the months that have data and say that the coverage is partial (`periodCoverage` `partial`).

Group F, per question:

| Id | Second run (2a, 2b) | Third run | What the third run showed |
|---|---|---|---|
| F1 underperforming wells | fail, fail | pass | One clarification (3 readings). After the reply: 201 s, 32 model calls, 655054 tokens, 14 queries, 7 rejected submissions. The brief assumes all available data. The report finds 171 wells below the peer mean (same subplay and landing zone, the well itself left out) and names individual wells with their lost oil against that gap and their water cut against peers. It states no single driver and says the comparisons are not causal |
| F2 AFEs at risk of overrun | fail, fail | fail | One clarification (2 readings). Stopped at the research time cap (307 of 300 s), 18 model calls, 13 queries. It confirmed current approved budgets (836 AFEs). Actual gross costs (720 AFEs) are inconclusive, because the join and fan-out check could not confirm them. Accruals, field estimates and the comparison were not reached. `datasetsOnly` was inconclusive on 1 of 14 statements and `evidence_check` on 10 |
| F3 non-productive time and suppliers | partial, partial | pass | 46.8 s after the reply, 14 model calls, 6 queries. The report names suppliers, with the largest group being events with no identified supplier, and says that 26 rows are not shown. It gives total estimated cost, events and hours, and lost oil and gas volumes of unplanned downtime as a separate proxy |
| F4 netback per BOE across plays | pass, pass | pass | 54.1 s, 12 model calls, 3 queries. Two plays are compared; two others have no usable net BOE, and the report says so |
| F5 carbon footprint | pass, pass | pass | 41.2 s, 13 model calls, 4 queries. It says that no footprint total is possible and gives flared gas and production volumes as indicators only. One finding is inconclusive |

### Limits and whitespace runs

- No stall. The longest model call took 28 s (F1). The research cap held (F2 stopped at 307 of 300 s).
- The model still produced runs of whitespace, in 8 of 43 turns (signals `llm_retry` and `degenerate_output`: A2, B1, B4, B8, C1, C4 and C7 in the router phase, and the first turn of F3 in `research_scope`); run 2a had 6 of 53. Each call was stopped and retried. The slowest of those turns took 52.8 s (B1).

### What still fails

| Problem | What happened | Cause |
|---|---|---|
| C3 and F2 | C3 ends with no result. F2 spends its 300 s cap before the comparison | One cause in common, as a diagnosis from the run outputs, not traced in code: a statement that joins AFE budget lines to actual cost lines per AFE is slower than the 30 s statement timeout on this warehouse. C3 was answered in run 2a, so the statement is near the limit and not always over it. This is a decision about limits (statement timeout, research cap) and possibly a matter of query shape. No issue is filed |
| D4 | Takes "downtime" as NPT type without asking | Unchanged from the second run; not traced |

### Saved preferences changed group D

A reply to a clarification is saved as a Data Agent preference of the user ([DATA_AGENT.md](../specs/DATA_AGENT.md#10-clarification-and-preferences)). The field runs used a real user account, so they left 9 preferences scoped to this ontology:

| Saved by | Time (UTC) | Number | Source | Value |
|---|---|---|---|---|
| Run 1 | 03:08 to 03:27 | 5 | `auto_captured` | the reply text, "Use your assumptions." |
| Run 2a | 18:19 to 18:20 | 4 | `auto_assumed` | a real choice: posting date; downtime event hours by start date; gross budget; current approved versions only |

In run 3, D1 and D3 did not ask (`ambiguousDate.resolvedBy` is `preference`), and the D1 answer says that it used the posting date as preferred. D5 did not ask either, and used the gross budget on current approved versions. So in run 3 group D measures whether a saved preference is applied, not whether the agent asks. It is not comparable with runs 1 and 2a.

Two observations about the product. No issue is filed for either.

- In run 1, a reply that only says to go on ("Use your assumptions.") was stored as the value of a preference. That was before #961. #961 stops a question that offers readings from being saved, which covers Deep research clarifications, not these Standard ones. The replies of run 2a stored the stated assumption instead.
- A field test run with a real account changes the later answers of that account. `--cleanup` deletes the chats of a run, not the preferences it caused ([TESTING.md](../TESTING.md#data-agent-field-test-861)).

### Default-mode decision

The target of [#861](https://github.com/marinoscar/Knecta/issues/861), at least 4 of 5 Deep research questions passing in `tools` mode, is **met** on this run (4 pass, 1 fail).

- `pipeline` mode was not run on commit `b5fab8d`. The run therefore does not show how much of the gain comes from the loop and how much from #960, #961 and #962. It also does not check the second target, that no question is worse than in `pipeline` mode, on this commit. In the second run both modes scored the same.
- The default of `dataAgent.research.investigation.mode` in code is still `pipeline`. The deployment has `tools` switched on. Changing the default is the owner's decision and has **not been taken**.

**Note (2026-12-25, after the decision).** The owner decided to make `tools` the default ([#970](https://github.com/marinoscar/Knecta/issues/970)), as part of every deployment, install and update. A new installation gets it from the default in code. An existing deployment gets it from a migration that changes a stored `pipeline` to `tools` once ([DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md#the-default-mode)). On this deployment the stored Data Agent and semantic model settings were compared with the code defaults on 2026-12-25; the only difference was this mode. The limits of the evidence stand as stated above, and the verdicts of this run were graded by the AI coding agent session, not confirmed by a person.

### Not tested

- MCP `ask_question`.
- "Answer now".
- Cross-connection joins and query datasets (this model has one connection and no query dataset).
- The paid answer benchmark: not run, because there is no LLM key.
- `pipeline` mode on this commit.

At the time of writing, the deployment still holds the 36 chats of this run (named "Field test ..."), the 9 preferences above and the investigation mode `tools`.

### Appendix: per-turn results, third run

| Id | Turn | Status | Seconds | Model calls | Tokens | Queries | Signals |
|---|---|---|---|---|---|---|---|
| A1 | question | complete | 20.9 | 2 | 35753 | 1 |  |
| A2 | question | complete | 23.4 | 2 | 35422 | 1 | llm_retry, degenerate_output |
| A3 | question | complete | 20.2 | 2 | 43991 | 1 |  |
| A4 | question | complete | 11 | 2 | 44487 | 1 | guard_fired(periodCoverage) |
| B1 | question | complete | 52.8 | 2 | 44260 | 1 | llm_retry, degenerate_output |
| B2 | question | complete | 10.5 | 2 | 40334 | 1 |  |
| B2 | follow-up 1 | complete | 13.1 | 2 | 39274 | 1 |  |
| B2 | follow-up 2 | complete | 16.6 | 2 | 48312 | 1 | result_truncated |
| B3 | question | complete | 7.4 | 2 | 42179 | 1 | guard_fired(periodCoverage) |
| B4 | question | complete | 18.5 | 2 | 41958 | 1 | llm_retry, degenerate_output |
| B5 | question | complete | 11.5 | 2 | 43768 | 1 |  |
| B6 | question | complete | 8.7 | 2 | 43584 | 1 |  |
| B7 | question | complete | 12.8 | 2 | 42263 | 1 |  |
| B8 | question | complete | 17.8 | 2 | 36312 | 1 | llm_retry, degenerate_output, guard_fired(periodCoverage) |
| C1 | question | complete | 43.2 | 2 | 39377 | 1 | llm_retry, degenerate_output |
| C2 | question | complete | 33.5 | 2 | 43214 | 1 |  |
| C3 | question | complete | 168.5 | 4 | 67440 | 1 | guard_fired(fanOut), check_inconclusive(evidence_check), check_inconclusive(metricConformance) |
| C4 | question | complete | 17 | 2 | 41851 | 1 | llm_retry, degenerate_output |
| C5 | question | complete | 97 | 6 | 114934 | 2 | check_inconclusive(verification), check_inconclusive(evidence_check), check_inconclusive(periodCoverage) |
| C6 | question | complete | 11.1 | 2 | 44790 | 1 |  |
| C7 | question | complete | 26.5 | 2 | 46537 | 1 | llm_retry, degenerate_output, result_truncated |
| D1 | question | complete | 46.5 | 2 | 42831 | 4 | guard_fired(emptyResultProbe), guard_fired(periodCoverage) |
| D2 | question | complete | 9.4 | 2 | 44540 | 4 | guard_fired(emptyResultProbe), guard_fired(periodCoverage) |
| D3 | question | complete | 7.2 | 2 | 40773 | 4 | guard_fired(emptyResultProbe), guard_fired(periodCoverage) |
| D4 | question | complete | 9.2 | 2 | 42778 | 1 |  |
| D5 | question | complete | 23.3 | 2 | 43431 | 1 |  |
| E1 | question | complete | 24.2 | 5 | 92599 | 1 |  |
| E2 | question | complete | 3.6 | 1 | 35851 | 0 | guard_fired(conceptCoverage), cannot_answer(no_matching_data) |
| E3 | question | complete | 3.8 | 1 | 32924 | 0 | guard_fired(conceptCoverage), cannot_answer(no_matching_data) |
| E4 | question | complete | 3.3 | 1 | 34365 | 0 | guard_fired(conceptCoverage), cannot_answer(no_matching_data) |
| E5 | question | complete | 2.4 | 1 | 32603 | 0 | cannot_answer(read_only) |
| E6 | question | complete | 4.2 | 1 | 34959 | 0 | guard_fired(conceptCoverage), cannot_answer(no_matching_data) |
| E7 | question | complete | 44.2 | 5 | 82992 | 3 | guard_fired(emptyResultProbe), check_inconclusive(verification), check_inconclusive(evidence_check), check_inconclusive(emptyResultProbe) |
| F1 | question | clarification_needed | 23.2 | 6 | 27914 | 0 | clarification_asked |
| F1 | question, reply 1 | complete | 201 | 32 | 655054 | 14 | submit_rejected x7 |
| F2 | question | clarification_needed | 14.7 | 2 | 5507 | 0 | clarification_asked |
| F2 | question, reply 1 | complete | 306.6 | 18 | 252853 | 13 | check_inconclusive(evidence_check) x10, check_inconclusive(datasetsOnly), check_inconclusive(total_check), budget_exhausted(maxDurationSeconds), submit_rejected |
| F3 | question | clarification_needed | 36 | 6 | 32863 | 0 | llm_retry, degenerate_output, clarification_asked |
| F3 | question, reply 1 | complete | 46.8 | 14 | 192377 | 6 | submit_rejected x2 |
| F4 | question | clarification_needed | 14.7 | 4 | 13070 | 0 | clarification_asked |
| F4 | question, reply 1 | complete | 54.1 | 12 | 142980 | 3 | submit_rejected x2 |
| F5 | question | clarification_needed | 23.7 | 5 | 27104 | 0 | clarification_asked |
| F5 | question, reply 1 | complete | 41.2 | 13 | 142812 | 4 | check_inconclusive(evidence_check) x2 |
