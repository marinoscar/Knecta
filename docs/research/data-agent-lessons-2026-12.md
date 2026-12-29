# Lessons learned from the December 2026 Data Agent field tests

This page gathers what was learned by testing the Data Agent on two ontologies, the Adventure Works sample and an oil and gas model, on 2026-12-25 and 2026-12-26 (issue [#1353](https://github.com/marinoscar/Knecta/issues/1353)). It is a synthesis and a record, not a specification: lessons first, short evidence, then where the detail lives.

A coding agent session graded every verdict here and no person has confirmed them. No paid answer benchmark was run, so no figure here is a benchmark result. The detail is in the [field test record](data-agent-field-test-2026-12.md) and the [assessment on two ontologies](data-agent-assessment-2026-12.md).

## The ten lessons in one page

1. **Look at the agent harness before the model.** Most early failures were our limits, prompts and wiring. The one clear model-side fault was blank output, which the harness now stops and retries.
2. **Grade against reference queries in code where you can.** Reading answers gave wrong verdicts in both directions, and a "pass" can rest on a measure the model invented.
3. **Semantics fix wording and defaults, not slow data.** Synonyms, "this dataset does not have X", metrics and default choices paid off. A warehouse statement slower than the timeout stayed slow.
4. **A semantic model edit does not reach business concepts by itself.** Run the description refresh after editing, or Deep research keeps reading the old sentence.
5. **Deep research must not give up too broadly, and must say when it substitutes.** One empty sub-question once refused the whole question. A substituted measure is stated first.
6. **Run-to-run variation is real.** The same question can change verdict, reading or SQL between runs. One run is one observation.
7. **A field test changes the account that runs it.** Clarification replies become saved preferences that later answer the same question without asking.
8. **Relative dates count from today, and "no data for that period" is the correct answer.** This is an owner rule. Do not move a period to fit the data.
9. **Verified queries did not raise accuracy when it was already 100%.** Their value in that test was the trust mark on repeats, and it missed two of five rephrasings.
10. **Ready for a controlled pilot, not a broad launch** (assessed 2026-12-26). The gaps were mostly what had not been tested.

## 1. The harness caused most early failures

**Lesson: check what the agent was given and allowed to do before blaming the model.** The causes below were traced in code or read from run outputs.

| What happened | Cause | Fixed by |
|---|---|---|
| Answers 10 to 19 minutes late, in 6 of about 45 runs | A model call wrote whitespace to 128,000 output tokens. The 120 s limit counted idle time only, and no output limit was set | Epic [#844](https://github.com/marinoscar/Knecta/issues/844) |
| The Deep research concept tools never ran | The provider refused tools with a reasoning setting (HTTP 400); the error became a caveat | [#844](https://github.com/marinoscar/Knecta/issues/844) |
| Deep research researched the reply to a clarification, not the question | The scope stage took the latest message as the question | [#844](https://github.com/marinoscar/Knecta/issues/844) |
| The same clarification asked three times | Nothing recorded that the user had answered | [#961](https://github.com/marinoscar/Knecta/issues/961) |
| A period was invented for a question that named none | There was no rule for that case | [#962](https://github.com/marinoscar/Knecta/issues/962) |
| The report could not name suppliers | The report writer got column totals, not rows, above 20 rows | [#960](https://github.com/marinoscar/Knecta/issues/960) |
| Agent configuration ignored for some chats | A chat that named no provider used the provider's own model | [#1093](https://github.com/marinoscar/Knecta/issues/1093) |

- **After #844 (one run, commit `5d4c1cc`):** no stall, longest model call 40.9 s, against calls of 636 to 861 s before. The concept tools ran on every Deep research question.
- **The blank output is on the model side and still happens:** 6 of 53 turns (second run) and 8 of 43 turns (third run, `b5fab8d`). Each call was stopped and retried.
- **The model's reasoning was good where it had what it needed:** metric definitions, joins and refusals were correct.
- **Still open:** why the model degenerates into blank output is not traced.

Detail: [findings](data-agent-field-test-2026-12.md#6-findings), [second run](data-agent-field-test-2026-12.md#12-second-run-2026-12-25-after-epic-844), [third run](data-agent-field-test-2026-12.md#13-third-run-2026-12-25-after-960-961-and-962).

## 2. Deep research

**Lesson: a search-again loop helps, but the gain is not fully attributed.**

- The first test (commit `3cfbd4a`) passed 1 of 5 Deep research questions. Two designs were compared and the owner chose a retrieve, probe and submit loop (epic #844).
- With the loop on and before three fixes (`5d4c1cc`): 2 pass, 1 partial, 2 fail, the same as without the loop.
- With the loop and #960 to #962 (`b5fab8d`): 4 pass, 1 fail. The one-pass mode was not run on that commit, so the run does not say how much the loop added.
- The loop is now the default ([#970](https://github.com/marinoscar/Knecta/issues/970)).
- On `bccb79b`: 2 pass, 1 partial, 2 fail before model edits, 3 pass, 2 fail after.

**Lesson: one empty sub-question must not refuse the whole question, and a substitution must be stated.**

The underperforming-wells question (F1) shows both:

- The data has no oil-only peer production benchmark.
- The pass of the third run compared wells with a benchmark the model built itself. That is close to answering a different question, so the pass was generous.
- On `bccb79b` the model did not improvise. The first sub-question found no measure and the whole question was refused.
- [#1140](https://github.com/marinoscar/Knecta/issues/1140) keeps the run going, records the nearest measure and states a substitution first.
- With the code fix alone the result was partial (`701831d`). It passed after the model description was corrected and the concept refresh was run. That is one run.

**Lesson: the limits are real and the cost is high.**

| Figure (one run each) | Value |
|---|---|
| Time cap, model call cap | 300 s, 40 calls |
| F1 passing run (`701831d`) | 278 s, 35 of 40 calls, about 747,000 tokens, 9 rejected statements retried |
| F2, the overrun question (every run since the model-call fixes) | stops at about 300 s |
| Adventure Works reports (`bccb79b`) | one stopped at the 20-query cap (433,665 tokens); one used 704,039 tokens |

**Lesson: a report can be built on part of the rows.** In the F1 pass only the first 100 of 587 peer rows reached the writer, and each finding names 10 rows. The figures were not checked against the warehouse.

- **Still open:** F2 is slow cost statements against the limits. F2 to F5 were not re-run on `701831d`. One report showed warehouse table and column names in reader-facing text.

Detail: [design comparison](data-agent-field-test-2026-12.md#7-comparison-of-the-two-designs), [options](data-agent-field-test-2026-12.md#8-options-and-recommendation), [F1 after the fixes](data-agent-assessment-2026-12.md#5-f1-after-the-fixes), [DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md).

## 3. Semantics

**Lesson: the edits that paid off were few and specific.**

1. Synonyms for the words people use.
2. Saying what a dataset does **not** have.
3. Metrics for measures that are asked often.
4. Instructions that pick a default between two look-alike measures.

| Edit (commit `bccb79b` unless stated) | Measured effect |
|---|---|
| Adventure Works: two synonyms and one description for "sales region" | 72 to 73 of 73 graded answers; 3 of 3 repeats by territory |
| Oil and gas: 20 text edits and 13 metrics (model v7 to v66) | answers using a metric word for word 9 to 17 of 24 |
| Same edits | two ambiguity questions need no round trip; the supplier report moved from partial to pass |
| Same edits, Standard pass count | unchanged: 29 pass, 1 partial, 1 fail of 31 |
| Peer dataset description and concept refresh, with #1140 (`701831d`) | F1 fail to pass |

**Lesson: semantics cannot fix a slow relation or a missing fact.**

- Totalling actual cost lines per AFE (spending authorisation) took 33.6 s and budget lines 22.6 s, against a 30 s statement timeout.
- Units and currency are not in the data, so the caveats remain.
- An amount that cannot be attributed to a job phase stays unattributable.

**Lesson: check instructions written from a sample against the full tables.** Five statements drawn from a 1,000-row sample were wrong on the full data, for example "produced water is always zero".

**Lesson: a model edit does not reach business concepts.** A rebuild never changes an existing concept. [#1139](https://github.com/marinoscar/Knecta/issues/1139) added the seed mode `refresh_descriptions` for unedited seeded drafts. Concepts seeded before it need `includeUnrecorded`.

**Lesson: a curated model and a generated, unreviewed one are different starting points.**

- Adventure Works (small, curated, 10 verified queries): 73 of 73 after one wording edit (`bccb79b`).
- Oil and gas (generated, nobody had accepted a dataset or field, 514 of 588 elements "needs review"): 29 of 31 Standard answers passed before the edits.
- The two have different question sets and grading methods. Their figures are not comparable.
- The "sales region" edit is in the example kit ([#1124](https://github.com/marinoscar/Knecta/issues/1124)).

Detail: [oil and gas edits](data-agent-assessment-2026-12.md#4-oil-and-gas), [what better semantics changed](data-agent-assessment-2026-12.md#6-what-better-semantics-changed).

## 4. Answers, verified queries and question usage

**Lesson: the features work end to end.** In the first Adventure Works test of them, before #1093 to #1095:

- Recording, rebuild, saving a verified query, dismiss, restore, the off switch and the download all behaved as specified.
- The rebuild read 98 answers, wrote the 33 old ones, and wrote nothing on a second run.
- A second save of the same answer was refused. The download held no question or SQL.

**Lesson: no accuracy gain was measurable, because accuracy was already 100%.** Five new verified queries, one run:

| Re-asked | Got the example | Marked "Verified query used" | Correct before | Correct after |
|---|---|---|---|---|
| Word for word (5) | 5 | 5 | 5 | 5 |
| Rephrased (5) | 3 | 3 | 5 | 5 |
| Related but different (5) | 4 | 0 | 5 | 5 |

- No related question copied the wrong SQL. Tokens per answer did not change.
- The real benefit seen was the trust mark on repeats. It was also missed once when only a column alias differed.

**Lesson: grouping by SQL has a ceiling; metrics raise it.**

| Measure | Result |
|---|---|
| Same question, two models, same group | 22 of 57 before [#1094](https://github.com/marinoscar/Knecta/issues/1094), 29 of 57 after the rebuild |
| Same model asked again, same group | 38 of 59 |
| Pairs with a complete metric pattern | 20 of 20 in the same group |

- #1094 ignores aliases, quoting and output names. What still splits computes the result differently (`JOIN` or `LEFT JOIN`, a distinct count or not). Those should not be merged.
- The lasting remedy is more metrics, or grouping by meaning, which is a design change.

**Lesson: rank suggestions by repeats and leave out empty answers.** After 70 helpful ratings, 67 questions were suggested, and the second was an answer that said there is no data. [#1095](https://github.com/marinoscar/Knecta/issues/1095) lists repeated questions first and drops no-data answers.

- **Also seen:** 3 of 59 questions asked for a date although the year was stated, and answers carried 3 to 5 notes each.

Detail: [question usage after the fixes](data-agent-assessment-2026-12.md#question-usage-after-the-fixes), [QUESTION-USAGE.md](../specs/QUESTION-USAGE.md). The full feature test is otherwise only in this page and issues #1093 to #1095.

## 5. Models

**Lesson: a cheaper model is not automatically a faster one.** Adventure Works, Standard mode, 58 questions graded by reference queries, commit `bf1933c`, one run per model:

| Measure | `gpt-6-sol` | `gpt-6.1-terra` |
|---|---|---|
| Correct | 58 of 58 | 56 of 58 |
| Wrong numbers | 0 | 0 |
| Failed with no answer (blank output) | 0 | 2 |
| Median seconds | 6.6 | 14.7 |
| Tokens per answer | about 24,000 | about 24,000 |
| Answers with a blank-output retry | 9 | 22 |

- The second model costs about half per token in Knecta's price table.
- The limits: not a benchmark; Deep research and oil and gas were never run on it.
- Models can be set per phase in Agent configuration. After the test the deployment ran every phase on `gpt-6-sol`.

**Lesson: confirm which model actually ran.** The first 58 answers and five reports of that test ran on `gpt-6-sol` although Agent configuration named the other model, because the test chats named no provider ([#1093](https://github.com/marinoscar/Knecta/issues/1093), fixed and verified on the deployment). Read traces or AI usage, not the settings page.

Detail: [two models](data-agent-assessment-2026-12.md#7-two-models-on-the-same-questions).

## 6. How to test

**Lesson: use reference queries graded in code.** Run each reference query on the database and check that every reference number is in the result rows or the answer text (0.5% tolerance). Where there is no reference, write the pass criterion before the run.

**Lesson: graders are wrong too.** One "partial" was the grader's error (month numbers against month names). The counts were right.

**Lesson: read how an answer was reached.** A report with a plausible finding can rest on a benchmark the model built (F1). Read the SQL, the assumptions and the traces.

**Lesson: record the commit, model and settings of every run.** Results moved with code, model edits and saved preferences. Without the commit a change cannot be attributed.

**Lesson: a field test saves preferences on the account.**

- The first runs left 9 preferences scoped to the oil and gas ontology. Some held only the reply text to go on, not a real choice.
- In the third run three ambiguity questions applied a preference and did not ask, so that group was not comparable.
- `--cleanup` deletes the chats, not the preferences. They apply silently to later questions from that account.
- Use a dedicated account, or remove the preferences (a chat's menu, "Preferences") before a baseline run.

**Lesson: relative dates stay anchored on today.** "Last month" with data ending long ago must answer that there is no data for that period and name the period the data covers. This is an owner rule. Grade it as correct.

**Lesson: know what one account cannot show.** Every run used one administrator account. Other roles, several users and MCP were not tested.

**Also:** compare times only between runs with the same concurrency and no overlapping load. Testing costs tokens: the three-part Adventure Works test used about 5.2 million, above the 3.5 million estimate.

Method: [Data Agent Field Test](../TESTING.md#data-agent-field-test-861), [re-running the test](data-agent-field-test-2026-12.md#10-how-to-re-run-the-test), `scripts/field-test.mjs` (it grades nothing).

## 7. Readiness

**Lesson: ready for a controlled pilot with a few named users, not yet for a broad launch.** This was assessed on 2026-12-26, on commit `bccb79b`. The core was solid; the gaps were in what had not been tested.

In its favour:

- Standard answers on Adventure Works were accurate and fast (72 of 73 on that version before the wording fix, 73 of 73 after), with no stall.
- Every missing-data, write-request and system-table question was refused correctly.
- The date rule held, and verified queries and Answers worked end to end.

| Gap as assessed | Later state, as far as the sources show |
|---|---|
| Only one account and role had tested it; the web UI in a browser was not tested | open |
| Heavy cost joins hit the 30 s timeout | open; still slow after the model edits |
| Deep research 4 of 5, measured once, on older code | re-run on `bccb79b`: 3 of 5 after the edits; F1 passes on `701831d`; F2 to F5 not re-run there |
| Same question, different reading ("sales region") | that case fixed by a wording edit and in the example kit; the general risk depends on curation |
| Clarification replies become silent preferences | open |
| No independent grading, no paid benchmark | open |
| MCP untested | open |

Not looked at: whether a daily token cap is set, backups and monitoring of the deployment, and behaviour under more than three questions at once.

Suggested before a broad launch:

1. Pilot with 3 to 5 real users on one curated ontology, with a daily token cap.
2. Decide the limits question for heavy joins.
3. Re-run the oil and gas set, including Deep research, on the current version (partly done since, see the table).
4. Have one person spot-check 20 graded answers.

## What was fixed in this period

| Issue or PR | What | Effect measured |
|---|---|---|
| Epic [#844](https://github.com/marinoscar/Knecta/issues/844) (PR #873) | Bounded model calls, concept tools, clarification scoping, search-again loop | No stall, longest call 40.9 s; concept tools ran (one run, `5d4c1cc`) |
| [#960](https://github.com/marinoscar/Knecta/issues/960) (PR #965) | Report can name rows of a large result | Suppliers and wells named (`b5fab8d`) |
| [#961](https://github.com/marinoscar/Knecta/issues/961) (PR #966) | A research clarification is asked once | One clarification on each of 5 questions (`b5fab8d`) |
| [#962](https://github.com/marinoscar/Knecta/issues/962) (PR #967) | No invented period | All 5 briefs used all data (`b5fab8d`) |
| [#970](https://github.com/marinoscar/Knecta/issues/970) | Search-again loop is the default | not measured separately |
| [#1093](https://github.com/marinoscar/Knecta/issues/1093) (PR #1098) | Agent configuration applies to chats with no provider | Verified on the deployment (2 calls on the set model) |
| [#1094](https://github.com/marinoscar/Knecta/issues/1094) (PR #1111) | Grouping ignores aliases and quoting | Same group 22 to 29 of 57 |
| [#1095](https://github.com/marinoscar/Knecta/issues/1095) (PR #1099) | Suggestions: repeats first, no empty answers | No-data answer no longer offered |
| [#1124](https://github.com/marinoscar/Knecta/issues/1124) (PR #1125) | "Sales region" wording in the example kit | 72 to 73 of 73 with the same edit on the deployment |
| [#1139](https://github.com/marinoscar/Knecta/issues/1139) (PR #1144) | Refresh unedited concept descriptions | 4 refreshed, 510 unchanged |
| [#1140](https://github.com/marinoscar/Knecta/issues/1140) (PR #1143) | Deep research goes on when a sub-question finds no measure | F1 refusal to partial; pass after the refresh |

## Open items

As of 2026-12-26. They were not rechecked when this page was written.

| Item | Who must act |
|---|---|
| Decide: materialise the slow cost relations, or raise the statement timeout and research cap (F2, C3) | owner, then whoever runs the warehouse |
| Give the units and currency of the oil and gas fields | owner |
| Review the 514 unreviewed elements of the oil and gas model | a person who knows the data |
| Decide whether about 747,000 tokens for one report is acceptable | owner |
| Repeat the F1 pass (it ran close to its limits) and re-run F2 to F5 | a coding agent session |
| Fix warehouse table and column names in research report text | a coding agent session |
| Run the concept description refresh after each model edit | the person editing |
| Clarification replies saved as silent preferences | no issue filed |
| Ambiguity still not asked in some cases (downtime type, daily or monthly) | no issue filed |
| Grouping of questions with no metric | not filed; more metrics or a design change |
| Why the model writes blank output | not traced |
| Test other roles, several users, the browser UI and MCP | a later test run |
| Confirm the grading of all runs | a person |
| Run the paid answer benchmark | owner, by providing for it |

## Where the detail is

| Document or issue | What it holds |
|---|---|
| [Field test record](data-agent-field-test-2026-12.md) | Oil and gas: method, 36 questions, three runs, findings, design comparison |
| [Assessment on two ontologies](data-agent-assessment-2026-12.md) | Both ontologies, semantic edits, F1, two models, per-question table |
| [TESTING.md, Data Agent Field Test](../TESTING.md#data-agent-field-test-861) | How to run the script |
| [DATA_AGENT.md](../specs/DATA_AGENT.md), [DATA_AGENT_RESEARCH.md](../specs/DATA_AGENT_RESEARCH.md) | How the agent behaves now |
| [QUESTION-USAGE.md](../specs/QUESTION-USAGE.md) | Grouping and suggestions |
| [#836](https://github.com/marinoscar/Knecta/issues/836), [#861](https://github.com/marinoscar/Knecta/issues/861), [#1131](https://github.com/marinoscar/Knecta/issues/1131) | The first test, its targets and the assessment |
| [#844](https://github.com/marinoscar/Knecta/issues/844) | Epic: Deep research loop and model-call limits |
