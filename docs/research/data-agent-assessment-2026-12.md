# Data Agent assessment on two ontologies, December 2026

This report assesses Knecta's Data Agent on two ontologies, the Adventure Works sample and an oil and gas ontology, on 2026-12-26 (issue #1131). It says what improving a semantic model changed and what it did not change. It is a record, not a specification. It also records a later re-run of one Deep research question (section 5), what better semantics changed (section 6) and a comparison of two models (section 7). The question groups of the oil and gas set and its earlier runs are in [the field test record](data-agent-field-test-2026-12.md).

**Lessons learned.** The lessons of these tests and of the later assessment are gathered in [one page](data-agent-lessons-2026-12.md).

All verdicts below were graded by the coding agent session; no person has confirmed the verdicts. No model judged an answer. No paid answer benchmark was run, so none of the figures is a benchmark result.

## 1. Summary

- **Adventure Works**, a small curated model with 10 verified queries, passed 73 of 73 graded answers after one small wording edit. The only failure in three runs was that wording gap (72 of 73).
- **Oil and gas**, a generated model that nobody has reviewed, answered Standard questions the same before and after the edits: 29 pass, 1 partial, 1 fail of 31.
- **The edits moved how answers are reached, not the Standard pass count.** Twice as many answers use a defined metric, two ambiguity questions no longer need a round trip, and the risk of reading the wrong dataset on "downtime" is gone.
- **Deep research on oil and gas is 3 of 5 on commit `bccb79b`.** It was 2 pass and 1 partial just before the edits, and 4 pass in the third run of the field test (2026-12-25, older code).
- **F1 moved from fail to pass later.** F1 was the one Deep research failure that was not about speed. It passes on commit `701831d` after two fixes (#1139, #1140), a model description edit and a refresh of concept descriptions (section 5). Only F1 was re-run on that commit; F2 to F5 were not.
- **What is left is mostly outside the model text:** two slow relations in the warehouse, unreviewed elements, and unknown units and currency.

| Ontology | Set | Before the model edits | After the model edits |
|---|---|---|---|
| Adventure Works | graded answers (of 73) | 72 pass, 1 fail | 73 pass |
| Adventure Works | verified-query set (of 15) | 15 pass | 15 pass |
| Oil and gas | Standard, groups A to E (of 31) | 29 pass, 1 partial, 1 fail | 29 pass, 1 partial, 1 fail |
| Oil and gas | Deep research, group F (of 5) | 2 pass, 1 partial, 2 fail | 3 pass, 2 fail |

"Before" and "after" are on the same code, commit `bccb79b`. The later F1 result on commit `701831d` is not in this table. An earlier Adventure Works run on the previous deployment, with the unedited model, also passed 73 of 73 (section 3). The two ontologies have different question sets and different grading methods, so their figures are not comparable with each other.

## 2. What was run and how it was graded

| Item | Value |
|---|---|
| Date | 2026-12-26 |
| Deployment | commit `bccb79b` (`main`, built 2026-12-26). Two earlier runs quoted for comparison are older: Adventure Works R1 (previous deployment) and the oil and gas third run (`b5fab8d`) |
| Model | `gpt-6-sol` on every Data Agent and semantic model phase of this deployment |
| Deep research | investigation mode `tools` (the default) |
| How | `scripts/field-test.mjs`, under the owner's administrator account, through a personal access token |
| Graded by | graded by the coding agent session; no person has confirmed the verdicts |

**Adventure Works** (sample data on PostgreSQL): 94 questions per run.

| Set | Questions | Content |
|---|---|---|
| Accuracy | 45 | lookups, metrics, joins, traps, time, query dataset, business wording |
| Harder analysis | 14 | |
| Verified-query set | 15 | 5 word for word, 5 rephrased, 5 related but different |
| Behaviour | 20 | 7 refusals, 5 ambiguity, 3 follow-up chains of 3 turns, 5 Deep research |

74 questions have a reference SQL query run directly on the database. An answer passes when every reference number appears in the result rows or in the answer text (0.5% tolerance). The behaviour set has no reference and is judged by reading.

**Oil and gas** (a Snowflake source): 36 questions per run (`apps/api/test/field-tests/oil-and-gas-2026-12.yaml`): A smoke 4, B metrics 8, C joins 7, D ambiguity 5, E refusals 7, F Deep research 5. There are no reference queries. Each answer is read against the pass criterion of its group.

**Preferences and chats.** Four saved preferences of earlier field tests on the account apply to all three oil and gas runs (posting date, gross budget, current approved versions, downtime event hours). Preferences saved by a run were deleted before the next run. The chats of these runs are kept on the deployment at the owner's request.

**Not run or not tested**

- The paid answer benchmark (`app benchmarks`): not run.
- MCP: not tested.
- Only one account and one role were used.
- No person has confirmed the grading.

## 3. Adventure Works

### Three runs

| Run | State | Graded pass (of 73) | Fails | Tokens, Standard answers | Seconds, summed |
|---|---|---|---|---|---|
| R1 | earlier on 2026-12-26, previous deployment (before #1093, #1094, #1095), model version 19 | 73 | none | 1,886,626 | 904 |
| R2 | `bccb79b`, model version 19 | 72 | B3 | 1,817,148 | 553 |
| R3 | `bccb79b`, model version 21 (after the "sales region" edit) | 73 | none | 1,840,867 | 1,306 |

- T5 is not graded: "last month" has no data and the agent says so. Relative dates count from today, which is the owner's requirement, so this is correct behaviour.
- Tokens and seconds are for the Standard answers of the three graded sets (74 questions).
- The R3 times are not comparable. R3 ran two questions at a time while the oil and gas baseline ran three at a time on the same deployment.
- The slowest Standard answer took 191 s in R1 (one model call was stopped and retried), 25 s in R2 and 75 s in R3.

### The one failure and its fix

B3 asks: "Which sales region brought in the most revenue after discounts, and how much?"

- **R1** answered by territory, which is the expected reading.
- **R2** answered by territory group (North America, 79.4M, against the expected Southwest, 24.2M) and stated the assumption.
- **Cause:** "sales regions" was only a synonym of the sales territory dataset. Territory name, territory group and country or region code were all fair readings.
- **Edit:** the synonyms "sales region" and "region" on the territory name field, and a sentence on the group field that says when it applies.
- **Check:** asked 3 times after the edit, it answered by territory 3 times. A control question that names "sales territory group" still used the group.
- **R3:** pass. The same edit is in the example kit (#1124, PR #1125).

### Corrected grading of T3

T3 ("orders in each month of 2012") was first recorded as partial in R1 and R2. That was the grader's error: the reference has month numbers and the answer has month names. The counts are right in all three runs. Graded on the counts, T3 passes in every run.

### Verified queries

With 10 active verified queries, the verified-query set passed 15 of 15 in all three runs. An answer used a verified query directly in 8 of 15 (R1), 6 of 15 (R2) and 8 of 15 (R3).

### Behaviour set

Observed in R3:

- **Refusals:** 7 of 7 correct (no inventory data, no employee data, an unknown category, a write request refused as read-only, a system table, and names that are not available, where the agent says so and answers with ids).
- **Ambiguity:** "what were our sales?" is answered directly with net sales revenue, and the answer says so. "sales last June" says that there is no data for June 2026 and names the covered dates. This is correct, because relative dates count from today.
- **Follow-ups:** the 3 chains complete.
- **Deep research:** 5 reports were produced. D5 stopped at the 20-query cap (433,665 tokens, 142 s). D3 used 704,039 tokens (194 s).

Behaviour-set tokens were 1,264,600 (R1), 1,312,015 (R2) and 1,799,113 (R3).

### Question usage after the fixes

These figures are for [question usage](../specs/QUESTION-USAGE.md) (epic #1051) on Adventure Works, after the fixes of this work.

| Measure | Result |
|---|---|
| Rebuild | read 217 answers and rewrote 217 records |
| Same question answered by two models, in the same group | 22 of 57 before #1094, 29 of 57 after the rebuild |
| Same model asked again (R1 against R2), in the same group | 38 of 59 |
| Distinct groups over the same 217 answers | 141 before, 131 after |

- Suggestions list repeated questions first. The "last month" no-data answer is no longer offered (#1095).
- #1093 was verified on the deployment: a chat with no provider ran on the model set in Agent configuration.

## 4. Oil and gas

### What was found in the model

Before the edits the model had 33 datasets, 481 fields, 60 relationships and 14 metrics. 514 of its 588 elements were "needs review", and no dataset or field had been accepted by a person. 201 of the 481 fields are link columns, most of which hold only -1.

Two things were wrong: non-productive time (NPT) was labelled as downtime, and some instructions written from a sample did not hold on the full tables (the first two groups of edits below).

### What was changed

Six groups of edits:

1. **NPT and downtime.** The NPT events dataset had the synonym "downtime events", and three of its fields had the synonyms "downtime type", "downtime detail" and "downtime hours". These were removed. "Downtime type" moved to the reason category of the downtime events dataset. Both datasets now say which is which.
2. **Instructions written from a 1,000-row sample**, checked against the full tables with read-only counts and corrected:

   | The instruction said | On the full data |
   |---|---|
   | produced water is "always zero" | non-zero on 319,770 of 339,952 daily rows |
   | the tie from a downtime event to an NPT event is "empty" | set on 28 of 24,474 |
   | the accrual flag has "one value" | true on 53,253 of 181,380 cost lines |
   | the transaction type has "one value" | 3 values |
   | net BOE is missing on 61.9% | missing on 19,400 of 30,305 statement rows (64%) |

3. **Defaults stated.** Costs mean the gross amount by posting date and include accruals. The budget of an AFE is the gross amount on its current approved version. Budget and actual cost are totalled per AFE before they are joined. A downtime event is dated by its start date.
4. **Daily against monthly production.** Monthly oil totals are equal in both (checked for 5 months of 2026). The daily production dataset is for produced oil, gas and water. The monthly production dataset is for sales, residue gas, NGL, flared gas and disposed water.
5. **Synonyms on the well dimensions** (play, subplay, landing zone, well purpose, well name), which had none.
6. **13 metrics added**, each dry-run on the warehouse (passed) and accepted: actual gross cost, actual net cost, NPT hours, NPT estimated cost, downtime hours, lost oil volume, lost gas volume, oil production, gas production, water production, water cut, production tax per BOE and deductions per BOE. Knecta's check warns for 10 of them that a plain aggregate of one column needs no metric. They were added for their names and synonyms.

In total, 20 text edits and 13 metrics took the model from version 7 to version 66. The ontology was rebuilt; the rebuild checked 514 concepts and found no gaps.

### What was deliberately not changed

| Not changed | Why |
|---|---|
| Units and currency (16 or more fields still say that the unit is not specified) | unknown to the session |
| The 201 link fields | not verified one by one on the full data |
| A budget variance metric | it spans two fact tables |
| Review status of existing elements | nothing was reviewed or accepted on behalf of a person, except the 13 new metrics |

### Scorecard

The third run is the one in [section 13 of the field test record](data-agent-field-test-2026-12.md#13-third-run-2026-12-25-after-960-961-and-962) (2026-12-25, commit `b5fab8d`). The baseline is `bccb79b` with model version 7, before any edit. The "after" run is `bccb79b` with model version 66.

| Group | Third run | Baseline | After |
|---|---|---|---|
| A Smoke (4) | 4 pass | 4 pass | 4 pass |
| B Metrics (8) | 8 pass | 8 pass | 8 pass |
| C Joins (7) | 5 pass, 1 partial (C5), 1 fail (C3) | 5 pass, 1 partial (C5), 1 fail (C3) | 5 pass, 1 partial (C5), 1 fail (C3) |
| D Ambiguity (5) | not comparable (saved preferences); D4 answered from the NPT events dataset without asking | 5 pass (D4 asked which downtime) | 5 pass (D4 answered from downtime events with no question) |
| E Refusals (7) | 7 pass | 7 pass | 7 pass |
| F Deep research (5) | 4 pass, 1 fail (F2) | 2 pass (F4, F5), 1 partial (F3), 2 fail (F1, F2) | 3 pass (F3, F4, F5), 2 fail (F1, F2) |

### What the edits changed

Baseline against after, on the same code:

- **Defined metrics.** Answers in groups A to D whose SQL uses a model metric word for word (`metricConformance` "verbatim"): 9 of 24 before, 17 of 24 after.
- **D4** ("Show downtime by type"): the baseline needed a clarifying question (2 turns, 77,265 tokens, 24 s). After the edits it takes one turn, from the downtime events dataset by reason category (44,033 tokens, 12 s), with the same numbers (515,997 hours).
- **D1** ("What were our costs last quarter?"): the baseline asked gross or net (2 turns, 78,011 tokens). After, one turn that states gross and posting date (42,621 tokens). Both say correctly that there is no data for July to September 2026 and name the covered dates.
- **D2** ("oil production in October"): moved from the monthly to the daily production dataset, as the new instruction says. The outcome is the same: no data for October 2026, with the covered dates named.
- **F3** (NPT losses and suppliers): in the baseline the supplier query returned no rows and the report could not rank suppliers. After, the report names the three suppliers with the highest estimated NPT cost.

| Across the run | Baseline | After |
|---|---|---|
| Clarifying questions, groups A to D | 2 | 1 (C5, about phases) |
| Total turns, all 36 questions | 43 | 42 |
| Stated assumptions, groups A to D | 96 | 105 |
| Tokens, Standard answers (31 questions) | 1,582,708 | 1,610,928 |
| Tokens, Deep research (5 questions) | 1,264,479 | 1,267,062 |
| Seconds summed, Standard | 939 | 1,695 |

The number of stated assumptions did not fall, because the agent now states the defaults it applies. The times are not comparable: the after run overlapped the Adventure Works run on the same deployment.

### What the edits did not change, and why

**C3 and F2: slow relations in the warehouse.** C3 (budget against actual cost per AFE, 10 largest overruns) fails in all three runs with the warehouse's 30-second statement timeout. F2 (AFEs at risk of overrun) stops at the 300-second research cap in all three runs, for the same reason. After the edits the SQL of C3 is right in form: budget totalled per AFE on current approved versions, actual cost totalled per AFE, then joined. Each part was timed through the read-only dataset query test:

| Statement | Time |
|---|---|
| Total the actual cost lines per AFE | 33.6 s |
| Total the AFE budget lines per AFE | 22.6 s |
| Count the 20,768 budget lines | 36.2 s |
| Count the 1,036 AFE versions | 2.5 s |

The slowness is in reading the actual cost lines and AFE budget lines datasets in the warehouse (they behave like views computed at query time), not in the question or the model.

**F1: underperforming wells against peers.** F1 passed in the third run and fails in the baseline and after. Both failing reports say that the peer comparison data has no oil production benchmark on the same basis, and answer nothing. The edits did not touch the peer comparison datasets. The change is between code versions or between runs of one model, not through the semantic model. There is one run of each, so which of the two is not known. The cause was traced later, and F1 passes after fixes: see [section 5](#5-f1-after-the-fixes).

**C5: field estimate against invoiced amount by job phase.** Partial in all runs. The invoiced amounts cannot be attributed to a phase from the data, and the agent says so.

**Units and currency.** The caveats remain.

## 5. F1 after the fixes

F1 asks Deep research for wells that underperform their peers, and whether downtime or water cut explains more of it.

### The cause

- **The data has no oil-only peer production benchmark.** The peer comparison dataset does not hold one.
- **The earlier pass rested on a benchmark the model built itself.** The third run compared wells of the same subplay and landing zone, not a stored benchmark.
- **Deep research then gave up too broadly.** When the first sub-question found no matching measure, the whole question was refused.
- **Business concept descriptions did not follow a model edit.** A description changed in the semantic model stayed old on the seeded concept.

### What was changed

- **Model edit** (version 66 to 67): the peer comparison dataset's description now lists the benchmarked measures and says that there is no oil-only production benchmark. Instructions say to use production per 1,000 ft in gas equivalent for "underperforms its peers on production", and to say that it combines oil and gas. Two synonyms were added.
- **#1140** (PR #1143): Deep research keeps going when the first sub-question finds no matching measure. It records the nearest measure, and may restate independent sub-questions or substitute. A substitution is always stated first.
- **#1139** (PR #1144): the seed mode `refresh_descriptions` gives unedited seeded concepts the current model description.
- **Refresh on the oil and gas ontology.** A dry run without `includeUnrecorded` refreshed 0 concepts (4 skipped with no seed record, 510 unchanged). With `includeUnrecorded` it refreshed 4 and left 510 unchanged; the layer version went from 1 to 2. All 514 concepts were seeded before the change, so only `includeUnrecorded` reaches them.

### Five runs

Seconds and tokens are those after the clarification. "-" means that none is recorded.

| Run | Commit and state | Outcome | Sub-questions | Queries | s | Tokens | Grade |
|---|---|---|---|---|---|---|---|
| Third field run (2026-12-25) | `b5fab8d`, before model edits | report on its own oil benchmark | 4 | 14 | - | - | pass at the time; rested on an invented benchmark |
| Baseline | `bccb79b`, model v7 | refused, `no_matching_data` | 1 | 2 | 52 | - | fail |
| After model edits | `bccb79b`, model v66 | refused, `no_matching_data` | 1 | 1 | 37 | - | fail |
| After fixes, before refresh | `701831d`, model v67, old concept description | report with no list of underperforming wells | 2 (1 answered) | 6 | 99 | about 393,000 | partial |
| After description refresh | `701831d`, model v67, concept refreshed | full report, nothing unanswered | 5 (5 answered) | 12 | 278 (cap 300) | about 747,000 | pass |

- **Before the refresh**, the report recorded the nearest measure and restated the second sub-question so that it ran without the first. Reflection declined to substitute the gas-equivalent benchmark. The clarification offered first "Oil-production peer shortfall", a reading that the data cannot answer.
- **After the refresh**, the only clarification was how to compute water cut (daily produced volumes or well-test rates).

### What the final report says

- Water cut is more strongly associated with below-peer production than recorded downtime-event hours. For wells below the peer mean, over the first six months, the correlation of the deficit is 0.335 with water cut and -0.018 with downtime hours. Aligned to the benchmark window, it is 0.348 and 0.094.
- Under Assumptions, it states that the benchmark is gas-equivalent production per lateral length, "not oil-only production", and that correlations are associations, not causes.
- It names example wells with shortfalls above 70%.

### Caveats of that run

- It used 35 of 40 model calls and 278 of 300 seconds.
- 9 rejected final statements were retried.
- Only the first 100 of 587 peer rows reached the writer, and each finding names 10 rows.
- The figures were not checked independently against the warehouse.
- It is one run, and the outcome of this question has varied between runs.
- The partial run's report showed warehouse table and column names in reader-facing text, and repeated one sentence under "What we could not answer" in other words.

### The lesson

The code fix alone turned a refusal into a partial report. The pass needed the semantics to reach the stage that asks the clarifying question. A model edit does not reach the business concepts until a person runs the refresh.

F1 moved from fail to pass. F2 to F5 were not re-run on `701831d`. F2 remains a fail on its last run (slow cost relations against the 300-second cap).

## 6. What better semantics changed

| Edit | Measured effect |
|---|---|
| Adventure Works B3: synonyms "sales region" and "region" on the territory name, and a description on the group field (model v19 to v21; the same change in the example kit, #1124, PR #1125) | graded answers 72 to 73 of 73 |
| Oil and gas: 20 text edits and 13 metrics (model v7 to v66) | answers using a metric definition word for word 9 to 17 of 24; D1 and D4 need no clarification; Deep research F3 partial to pass; Standard unchanged (29 pass, 1 partial, 1 fail of 31) |
| Oil and gas: peer comparison description (v67) and concept refresh, with the #1140 fix | Deep research F1 fail to pass; the unanswerable reading left the clarification |

The edits that paid off were:

1. Synonyms for the words people use.
2. Saying what a dataset does **not** have.
3. Metrics for measures asked often.
4. Instructions that pick a default between two look-alike measures (NPT against downtime).

Semantics did not fix:

- **Slow warehouse relations** (C3, F2): totalling the cost lines per AFE takes 33.6 s and the budget lines 22.6 s, against a 30-second statement timeout and a 300-second research cap.
- **Units and currency**, which are not in the data.

## 7. Two models on the same questions

Adventure Works, Standard mode, commit `bf1933c`, 2026-12-26. 58 questions were graded against reference queries in code. Each was answered once by `gpt-6-sol` and once by `gpt-6.1-terra`, in chats that named the provider so that Agent configuration applied.

| Measure | `gpt-6-sol` | `gpt-6.1-terra` |
|---|---|---|
| Correct | 58 of 58 | 56 of 58 |
| Wrong numbers | 0 | 0 |
| Failed with no answer | 0 | 2 (blank output in the first step, after four attempts) |
| Median seconds | 6.6 | 14.7 |
| Slowest tenth | 14 s and up | 34 s and up |
| Tokens per answer | about 24,000 | about 24,000 |
| Answers with a blank-output retry | 9 | 22 |

- **When it answered, the second model gave correct results for the same tokens.**
- **`gpt-6.1-terra` is cheaper per token but was about twice as slow here**, and needed more blank-output retries. In Knecta's price table it costs about half as much (input 1 against 2 per million tokens, output 5 against 10).
- **Question usage:** after the #1094 fix, 29 of the 57 questions that both models have a usage record for (a wider set than the 58 graded here, and counted on the rebuilt records) fell in the same group. The two models often write different SQL for the same result. All 20 pairs with a complete metric pattern were in the same group.
- **One finding came from this comparison:** #1093, a chat that names no provider ignored the Agent configuration. It is fixed (PR #1098) and verified on the deployment (2 calls on `gpt-6.1-terra` after the fix).
- **The deployment now runs every Data Agent and semantic model phase on `gpt-6-sol`.**

Limits: one run of each model on one day; not a benchmark. Only Standard mode on Adventure Works was compared. Deep research and oil and gas were never run on `gpt-6.1-terra`.

## 8. What this says about Knecta

- **A curated model answered every graded question.** The small Adventure Works model with verified queries reached 73 of 73, and its one failure was a wording gap that two edits closed.
- **A generated, unreviewed model already answered most Standard questions.** Oil and gas passed 29 of 31 before these edits.
- **Semantics can fix wording and defaults.** It can stop two datasets from answering to the same words, correct instructions drawn from a sample, state the default reading so that no round trip is needed, and give a measure a name that the SQL then uses word for word.
- **Semantics cannot fix a slow relation** (C3, F2).
- **Some failures need both code and semantics.** F1 passed only after Deep research stopped giving up (#1140) and the corrected description reached the concepts (#1139 and a refresh).
- **A cheaper model is not automatically a faster one.** On these questions the second model answered correctly when it answered, more slowly and with two failures (section 7).
- **These are reading-based and reference-based checks by one session on one account.** They show the direction of change, not a measured accuracy of the product.

## 9. Open items

The earlier item to re-run F1 and trace why it stopped passing is done: the cause is traced and F1 passes on `701831d` (section 5).

| Item | Who must act |
|---|---|
| Give the units and currency of the oil and gas fields | owner input |
| Review the 514 unreviewed elements of the oil and gas model | a person who knows the data |
| Slow actual cost and budget relations: materialise them in the warehouse, or raise the limits | owner decision, then whoever runs the warehouse |
| Re-run F2 to F5 on `701831d` | a coding agent session |
| The F1 pass ran close to its limits (278 of 300 s, 35 of 40 model calls), so it may not repeat | a coding agent session, by repeating the run |
| That F1 report cost about 747,000 tokens | owner decision on whether this is acceptable |
| A research report showed warehouse table and column names in reader-facing text | a coding agent session |
| Run the concept description refresh after model edits (with `includeUnrecorded` for concepts seeded before #1139) | a person, after each such edit |
| Confirm the grading of both sets | a person |
| Test other accounts and roles, and MCP | a later test run |
| Run the paid answer benchmark | the owner, by providing for it |

## 10. Appendix: oil and gas, per question

Turns is the number of turns, including a reply to a clarification or a follow-up. s is seconds. Tokens is the tokens used. Metric is the `metricConformance` "verbatim" count of the question; "-" means that none is recorded.

| Id | Baseline verdict | After verdict | Baseline: turns, s, tokens, metric | After: turns, s, tokens, metric |
|---|---|---|---|---|
| A1 | pass | pass | 1, 23, 35513, 0 | 1, 28, 36567, 0 |
| A2 | pass | pass | 1, 21, 35275, 0 | 1, 37, 36271, 0 |
| A3 | pass | pass | 1, 22, 43829, 0 | 1, 27, 43954, 0 |
| A4 | pass | pass | 1, 13, 44342, 0 | 1, 38, 45105, 3 |
| B1 | pass | pass | 1, 52, 43628, 1 | 1, 80, 44339, 1 |
| B2 | pass | pass | 3, 63, 126617, 0 | 3, 183, 133509, 0 |
| B3 | pass | pass | 1, 15, 42158, 1 | 1, 42, 43184, 1 |
| B4 | pass | pass | 1, 17, 41721, 1 | 1, 60, 43333, 1 |
| B5 | pass | pass | 1, 18, 43647, 1 | 1, 75, 44960, 3 |
| B6 | pass | pass | 1, 18, 43383, 1 | 1, 56, 44926, 2 |
| B7 | pass | pass | 1, 17, 42171, 1 | 1, 53, 43582, 1 |
| B8 | pass | pass | 1, 12, 36185, 1 | 1, 46, 37149, 1 |
| C1 | pass | pass | 1, 25, 39117, 1 | 1, 92, 40201, 1 |
| C2 | pass | pass | 1, 41, 42976, 0 | 1, 87, 43883, 1 |
| C3 | fail | fail | 1, 209, 68233, 0 | 1, 277, 98574, 0 |
| C4 | pass | pass | 1, 20, 42211, 0 | 1, 42, 42496, 1 |
| C5 | partial | partial | 1, 93, 100677, 0 | 2, 112, 124567, 0 |
| C6 | pass | pass | 1, 16, 44598, 0 | 1, 50, 43153, 1 |
| C7 | pass | pass | 1, 24, 44218, 0 | 1, 28, 47342, 0 |
| D1 | pass | pass | 2, 46, 78011, 0 | 1, 57, 42621, 1 |
| D2 | pass | pass | 1, 11, 44429, 0 | 1, 10, 43141, 1 |
| D3 | pass | pass | 1, 20, 40641, 0 | 1, 21, 42183, 1 |
| D4 | pass | pass | 2, 24, 77265, 0 | 1, 12, 44033, 1 |
| D5 | pass | pass | 1, 24, 43262, 1 | 1, 31, 43986, 1 |
| E1 | pass | pass | 1, 33, 97185, 0 | 1, 42, 97588, 1 |
| E2 | pass | pass | 1, 7, 35827, - | 1, 5, 37884, - |
| E3 | pass | pass | 1, 6, 32875, - | 1, 4, 33950, - |
| E4 | pass | pass | 1, 9, 34343, - | 1, 8, 35548, - |
| E5 | pass | pass | 1, 4, 32552, - | 1, 6, 33895, - |
| E6 | pass | pass | 1, 6, 34881, - | 1, 12, 33929, - |
| E7 | pass | pass | 1, 30, 70938, 0 | 1, 74, 85075, 3 |
| F1 | fail | fail | 2, 90, 140215, - | 2, 72, 103836, - |
| F2 | fail | fail | 2, 330, 240424, - | 2, 334, 409764, - |
| F3 | partial | pass | 1, 165, 388409, - | 2, 114, 165582, - |
| F4 | pass | pass | 2, 69, 76877, - | 1, 77, 137888, - |
| F5 | pass | pass | 1, 162, 418554, - | 1, 90, 449992, - |

F1 later passed on commit `701831d`, after the fixes and the refresh: 5 sub-questions, 12 queries, 278 s and about 747,000 tokens after the clarification ([section 5](#5-f1-after-the-fixes)). These are not comparable with the turns, s and tokens of the columns above, which count the whole question on `bccb79b`.
