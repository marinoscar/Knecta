# Data Agent Specification

This is the specification of the Data Agent, version 2 (epic [#108](https://github.com/marinoscar/Knecta/issues/108)) with the answer-time guards of epic [#166](https://github.com/marinoscar/Knecta/issues/166). It describes what the code does. The audit and research that led to this design, and the benchmark numbers, are in [docs/research/data-agent-v2.md](../research/data-agent-v2.md). The graph the agent reads is specified in [ONTOLOGY.md](ONTOLOGY.md).

## Table of Contents

1. [Overview and principles](#1-overview-and-principles)
2. [Tiers and routing](#2-tiers-and-routing)
3. [Grounding](#3-grounding)
4. [Join path resolution and the fan-out guard](#4-join-path-resolution-and-the-fan-out-guard)
5. [SQL generation and its checks](#5-sql-generation-and-its-checks)
6. [Execution](#6-execution)
7. [Verification](#7-verification)
8. [Explanation, streaming and charts](#8-explanation-streaming-and-charts)
9. [Follow-up context](#9-follow-up-context)
10. [Clarification and preferences](#10-clarification-and-preferences)
11. [Events and message metadata](#11-events-and-message-metadata)
12. [Models and reasoning effort per phase](#12-models-and-reasoning-effort-per-phase)
13. [Tracing, token tracking and the Insights panel](#13-tracing-token-tracking-and-the-insights-panel)
14. [Benchmark](#14-benchmark)
15. [Limits and known gaps](#15-limits-and-known-gaps)
16. [Reference](#16-reference)
17. [Diagnostics](#17-diagnostics)
18. [Answers across connections](#18-answers-across-connections)
19. [Query datasets](#19-query-datasets)
20. [Datasets only](#20-datasets-only)
21. [Business-only ontologies](#21-business-only-ontologies)

Deep research mode (epic #333) is specified in [DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md). The send-message call takes `mode` (`standard`, the default, or `deep_research`); a `deep_research` message runs the research graph (`agent/research/graph.ts`, #348) in place of the graph below. With the mode absent or `standard`, everything in this file is unchanged: no research code runs, the pending message is stored as `{}` and the final metadata has no `mode`.

---

## 1. Overview and principles

The Data Agent answers natural-language questions over a warehouse. It is grounded in an **ontology**: an OSI semantic model (datasets, fields, relationships, metrics) stored as a graph in Neo4j. A user picks a ready ontology, asks a question in a chat, and receives a streamed answer with a table, an optional chart, caveats and data lineage. The same agent serves hosted AI clients through the MCP `ask_question` tool (see [MCP.md](MCP.md)).

The agent is a LangGraph `StateGraph` (`apps/api/src/data-agent/agent/graph.ts`) run by `DataAgentAgentService.executeAgent` (`agent.service.ts`). The HTTP side is `DataAgentController` (chats, messages, preferences, shares, traces) and `AgentStreamController` (the SSE stream).

### Principles

1. **The ontology decides structure; the LLM decides meaning.** Which tables exist, how they join, what a metric's formula is and which values a column holds come from the graph through code. The LLM maps the question to those objects and writes SQL around them.
2. **In Standard mode, navigation of the physical ontology is deterministic.** No LLM call lists datasets or looks for joins. The graph is read by the grounding service and traversed by the join path resolver. Deep research mode (epic #333, chosen per question; specified in [DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md)) differs in two bounded ways: its scope stage may navigate the business layer through read-only tools, and, by the owner's decision of 2026-12-25 (epic #844), the investigation of a sub-question may retrieve again and probe ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#11-investigation-loop-epic-844); on by default since #970). There too, code does the retrieval, a join is only a declared relationship that the resolver returned, and every statement is checked in code.
3. **One query by default.** A question that one SQL statement can answer does not need the multi-step pipeline.
4. **Nothing fails silently.** A fallback, a skipped check, a repair or a truncated result is recorded in the message metadata and shown to the user as a caveat.
5. **Every change is measured** against the benchmark (section 14) for accuracy, LLM call count and latency.

### Pipeline

```mermaid
flowchart TD
  Q["Question"] --> G0["Grounding (no LLM)<br/>retrieval, joins, values, verified examples"]
  G0 --> R["Router (LLM, structured)<br/>route, and the SQL for a simple question"]
  R -->|"clarify"| C["Ask the user<br/>(status clarification_needed)"]
  R -->|"conversational"| E
  R -->|"information"| E
  R -->|"write_request (code-built refusal)"| E
  R -->|"missing concept (guard)"| E
  R -->|"ambiguous date, join or measure (guard)"| C
  R -->|"simple"| V["Validate (no LLM)<br/>datasets, joins, columns, fan-out, dry run,<br/>requirements (guard)"]
  V -->|"failed once"| RP["One repair call"]
  RP --> V
  V -->|"passed"| X
  V -->|"failed twice"| P
  R -->|"analytical, or router failed"| P["Planner (LLM, structured)<br/>plan, clarification"]
  P -->|"clarification needed"| C
  P -->|"conversational"| E
  P -->|"information"| E
  P -->|"missing concept (guard)"| E
  P -->|"data question"| G["Grounding per step (no LLM)<br/>resolve join tree, fan-out class"]
  G -->|"cannot answer"| E
  G --> S["SQL Builder (LLM, structured)<br/>join check, one regeneration"]
  S -->|"cannot answer"| E
  S --> X["Executor<br/>read-only check, dry run, one repair (with name suggestions),<br/>run with row cap, empty-result probe (guard), chart in code"]
  X --> VF["Verifier<br/>code checks; LLM checks on analytical"]
  VF -->|"failed, fewer than 3 revisions"| S
  VF --> E["Explainer (LLM, streamed)<br/>caveats, lineage"]
  E -->|"answer numbers (guard, off by default)"| A["Answer"]
```

The first Grounding box is `GroundingService.buildContextPack`; it runs before the graph starts. The second is the graph's `grounding` node, which resolves the join tree of each step the Planner defined. With `dataAgent.fastPath.enabled` off, the graph starts at the Planner and the Router and Validate nodes do not exist. Both grounding stages are described in sections 3 and 4. The boxes marked "guard" are the answer-time guards of epic #166 (below); each has a switch under `dataAgent.guards`.

### Answer-time guards (epic #166)

Twelve guards act at answer time. All but repair suggestions have a switch under `dataAgent.guards` (see [SETTINGS.md](SETTINGS.md#data-agent-answer-time-guards-dataagentguards-epic-166)), is a pure check or a bounded step, and records its outcome in the message metadata. With a switch off, the agent behaves as before that guard existed.

| Guard | Switch, default | Where it runs | Extra LLM calls | Metadata | Caveat or answer text |
|---|---|---|---|---|---|
| Concept coverage (DA3.1, #168; #852) | `conceptCoverage.enabled`, on; `conceptCoverage.lookAgain.enabled`, on | After the Router and after the Planner (code check on `requiredConcepts`) | 0; with the fast path off, one more Planner call when the second look finds the data | `routing.conceptCoverage` `{ checked, missing }` and counts (`unresolved`, `unresolvedFilters`, `reclassified`, `retried`); `cannotAnswer.missingConcepts` | Refusal in code: "I cannot answer this question: the data available to me has nothing for ..."; if the model gave no concepts: "The check that the ontology holds every concept of the question did not run; ..." |
| Ambiguous date (#147) | `ambiguousDate.enabled`, on | Router node on the simple query; after the Planner on the plan, before SQL (#853) | 0 | `routing.ambiguousDate` | Clarification "Which date should the time grouping or filter use: ...?"; at round 3: "The question did not say which date field to use (...); the answer uses ...." |
| Competing measures (#853) | `competingMeasures.enabled`, **off** | Router node (`simple` and `clarify` routes); after the Planner | 0 | `routing.competingMeasures` `{ checked, phrases, candidates, resolvedBy, resolvedTo, clarified }` | Clarification "Which data should I use for oil volume: Daily production (...) or Monthly production (...)?"; at round 3: "Assumption: Use Daily production (daily_production.oil_volume) for oil volume."; when it could not run: "It was not checked whether several datasets hold the measure of this question." |
| Empty-result probe (DA3.2, #169) | `emptyResultProbe.enabled`, on; `maxFilters` 4 | Executor, after a step with no rows or one 0/NULL aggregate row | 0 or 1 (`empty_result_repair`) | `stepResults[].emptyResultProbe`; Verifier check `empty_result_probe` | "Filter <col> <op> <from> matched no rows; used <to>."; "No rows: the filter on <cols> matches no rows on its own, ..." |
| Requirements check (DA3.3, #170) | `requirementsCheck.enabled`, **off** | Validate (simple tier), SQL Builder (analytical) | 0 (reuses the one repair or regeneration) | `metadata.requirements` | "The question asks for 2024 (...); the query does not filter on that year." and one per requirement kind |
| Answer numbers (DA3.4, #171) | `answerNumbers.enabled`, **off** | Explainer, after the stream, data answers only | 0 when ok, 1 on rewrite or fallback (`narrative_rewrite`) | `metadata.answerCheck` | "The answer text was regenerated because its figures did not match the result."; "... was replaced with the result rows." |
| Repair suggestions (DA3.5, #172) | none (always on) | Executor and Validate repair prompts | 0 | `stepResults[].repairSuggestions`, `routing.repairSuggestions` | none |
| Information route (DA3.6, #173) | `information.enabled`, on | Router or Planner, then the Explainer | 1 (`information_narrative`, instead of the data path) | `routing.route`/`tier` `information` | "Answered from the ontology's definitions; no data was queried." |
| Metric conformance (DA4.4, #337) | `metricConformance.enabled`, on; `metricConformance.repair` **off** | Verifier, on the SQL that ran (code check), reused by the Explainer; with `repair` on, the Executor sends a step's query back once through `runValidatedQuery` | 0; with `repair` on, at most 1 per step (the single repair) | `metadata.guards.metricConformance` `{ checked, verbatim, adapted }`; evidence check `metric_conformance` | "`<metric>` was not applied as defined: ..." |
| Source changes (OD.17, #585) | `sourceChanges.enabled`, **off**; `maxAgeHours` 48 | Router (simple tier), after Grounding, after the SQL Builder, and when a query fails in Validate or `runValidatedQuery` | 0 | `metadata.guards.sourceChanges` `{ checked, matched, findingCodes, runId, ageHours, reason? }`; `cannotAnswer.changedElements` | Refusal in code, reason `source_changed`: "I cannot answer this now: amount on orders changed in the source (the column was removed). ..."; when the check could not run: "It was not checked whether the data this question needs changed in the source: ..." |
| Datasets only (#736) | `datasetsOnly.enabled`, on | Every dry run and execution of both graphs, before anything is sent | 0; a refusal uses the one repair of the statement | `metadata.guards.datasetsOnly` `{ checked, statements, refusedStatements, refused, inconclusive }` | "A query was not run because it read something that is not a dataset of this ontology: hr.salaries."; when the names of a query were read one way only, that it was checked by name only |
| Period coverage (#855) | `periodCoverage.enabled`, on | Executor, on the SQL that ran; Explainer and Deep research report | 0 | `metadata.periodCoverage`, `stepResults[].periodCoverage` | First sentence, in code: "There is no data for 2026-07-01 to 2026-09-30. The data for orders covers 2023-01-02 to 2026-05-31."; "The data covers only 2026-01-01 to 2026-05-31 of the requested period (2026-01-01 to 2026-09-30)."; "Whether the data has the requested period could not be checked."; in Deep research, for a period the question did not name, "A query filtered on ..., a period the question did not name, and the data has nothing for it." |
| Partial answers (BF.6, #1233) | `partialAnswer.mode`, `observe`; `on` is **not measured** | `observe`: after the answer is stored. `on`: after the Router and the Planner, on the generated SQL, and before the Explainer | 0 | `metadata.dataGaps`; in `on` also `metadata.partialGaps` | Only in `on`: "The risk level is not shown: it has no data yet." or "This list is not filtered by risk level: it has no data yet."; a refusal when code cannot name what is missing ([below](#partial-answers-and-data-gaps)) |

#### Period coverage (#855)

**Today.** The Router, the Planner and the SQL Builder, the Deep research scope and the benchmark's control arm are told today's date (`todayLine`, `prompts/output-rules.prompt.ts`): a relative period is counted from today, a month or quarter without a year is the most recent one that has ended, and a period never moves to match the data. The same line says: "When the question names no period, do not add one: use all the data, and say that no period was applied." (#962). Today is the asker's calendar day at the start of the run, resolved once per run (`utils/asker-today.ts`; [TIME-ZONES.md](TIME-ZONES.md#the-data-agents-today), #1160): the day in the profile time zone of the user (web chat in both modes; MCP `ask_question`: the token's user), else the UTC day. It is also the UTC day when the profile cannot be read (a warning with the user id only), and always in benchmarks, the control arm included, and the developer runner. In UTC the line says "(UTC)"; with a zone it says "(the user's local date)", and when that day is not the UTC day it adds that the dates of a relative period are written as literal dates, without `CURRENT_DATE` or `NOW()`. The zone's name is never put in a prompt. A verified query or SQL that still uses `CURRENT_DATE` runs on the warehouse's clock. This part has no switch. In Standard mode that sentence is all there is for a question with no period: no code rewrites the SQL, and the check below is unchanged. Deep research also checks the brief in code ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#a-period-only-when-the-question-names-one-962)).

**The check** (`utils/period-coverage.ts`, pure code, no model call) reads the date conditions of the SQL that ran, evaluates them against today (`utils/date-expression.ts`), and compares the period with the dates the data has: `timeRanges` of the context pack, or MIN and MAX read by the empty-result probe when the pack has none. The day a stored range was read is taken in the same time zone as today. It never changes the SQL or the result, and never rejects a query.

| `overlap` | Meaning | What the answer says |
|---|---|---|
| `full` | The data covers the period; days that are not over yet are no gap | nothing |
| `partial` | The data covers a part, or only some of the queries have data | A caveat with the part it covers |
| `none` | The data has nothing for the period, and the result has no rows, or only zeros and NULLs | The first sentence of the answer, written in code and streamed first; also a caveat. The model is told not to present a zero as a result |
| `inconclusive` | It could not be told; never a pass | A caveat when the result is empty; else only in the metadata and the Insights panel |

`reason` of an `inconclusive` filter: `range_unknown` (no known dates), `not_evaluated` (an expression code does not read), `implausible_range` (an end is a placeholder: up to 1900, 1970-01-01 or more than 10 years ahead; it is never shown as covered), `range_outdated` (the data was current when its dates were read, so newer days may have arrived; or the result has data) and `empty_period`. A result that has data is never said to have none. With several parts, `none` needs every part to have nothing. A column that holds only the first day of each month covers whole months.

**A period the question did not name (#962, Deep research only).** When the question states no period, or only says "recent", "latest" or "current", each filter of the check has `assumed: true`: the window is the agent's own. The comparison with the data does not change. With nothing in the data there is no first sentence and no `no_data_for_period`: the caveat is "A query filtered on 2026-11-01 to 2026-11-30, a period the question did not name, and the data has nothing for it.", followed by the covered dates. A period the question states, a relative one included ("last quarter"), is never marked: it is counted from today, never moved to match the data, and with no data for it the answer says so and names the period the data covers.

For `none`, the only follow-up question is the same question for the latest full period of the same length that the data has ("Show the same for Q1 2026", kind `compare`), when there is one. The user chooses it; the agent never runs it instead. Over MCP the result is `cannot_answer` with reason `no_data_for_period`, unless every filter with no data is `assumed` ([MCP.md](MCP.md)).

The dates are warehouse values: they are in the message, its metadata, the prompts and the traces, never in a log or an audit entry, and `shareable` diagnostics remove them.

**Derived concepts (#852).** A concept of kind `derived` is computed from other things: a difference, variance, overrun, ratio, share, growth, rank or average. It names them in `derivedFrom` (phrases of other concepts of the list, or names from the context pack). It is never missing data: it is covered (`coveredBy: 'derived'`) when every input is, and an input that nothing holds is what the refusal names. The model may still call "overruns" a measure. So an uncovered measure or entity whose words only name a calculation (a fixed word list in `utils/concept-coverage.ts`, plus generic words such as "amount" and numbers) is taken as `derived` and counted in `reclassified`. Every word must qualify: "churn rate" and "injury rate" name something the data may lack and are still refused, also when the model calls them `derived` with no inputs. A calculation word that the business model defines and has no data for keeps its `no_data_yet` refusal.

**The second look (#852).** The question's embedding can rank the dataset that holds a concept below the limits of the context pack. Before a refusal, code runs grounding once more on the missing phrases alone (`utils/coverage-retry.ts`) and applies the same coverage rules to what it finds. No model call, and no model sees or lists a dataset.

- **All of them found:** the datasets (and metrics) that hold them join the run's pack with the reason `coverage_retry`. The join path resolver runs again for the larger set, and bridges, metrics, values and the schema budget follow (`GroundingService.extendContextPack`); what the pack held stays. After the Router the question goes to the Planner (`tier: 'analytical'`, `escalated: true`, `escalationReason: 'coverage_retry'`), because the Router's query was written without those datasets. After the Planner, the Planner plans once more with the larger pack. The answer has the caveat "Some of the data this question needs was found only on a second search of the ontology."
- **Any still missing:** refused as before, after one extra grounding pass and no extra model call.
- **Limits:** at most one second look per run (per sub-run in Deep research), and none for a concept with `no_data_yet`: that refusal is certain. One that fails is recorded (`retried.failed`) and the refusal stands.
- **Recorded:** `routing.conceptCoverage.retried` `{ phrases, recovered, failed? }`, counts only.

A filter value that matched nothing (`unresolvedFilters`) does not refuse the question; the answer has the caveat "A filter in the question could not be matched to stored data."

**Business terms (BO.13, #215).** Concept coverage also knows the business layer (see "Business concepts" in section 3): a blocking concept that names a business concept with status `none` ends in `cannotAnswer` with reason `no_data_yet` ("The business model defines Supplier, but no data is mapped to it yet.", the concept's display name and definition, `cannotAnswer.concepts`, `routing.conceptCoverage.noDataYet`, and the caveat "The business model defines Supplier, but no data is mapped to it yet; no query was run." from `utils/result-caveats.ts`). A phrase that matches nothing keeps `no_matching_data`; when some missing concepts have no data yet and others match nothing, the reason is `no_matching_data` and the refusal still names the concepts that exist. A concept with data in the pack covers its synonyms (`coveredBy: 'concept'`). On the information route any matched concept covers its phrase, whatever its status, so "what does Supplier mean?" is answered from its definition.

**Source changes (OD.17, #585).** The [Ontology Doctor](ONTOLOGY-DOCTOR.md) knows which elements of the semantic model no longer work. With the guard on, a question that needs one is refused with the reason, before a query fails or a repair drops the element.

- **What it reads.** `DoctorReadService.openBreakingSubjects`, once per answer, at the first check: the datasets, fields, source columns, relationships and metrics that are the subject of, or affected by, a breaking finding of the latest completed check-up, acknowledged or not. A Deep research run reads it once for all its sub-questions. The agent reads nothing else of the Doctor.
- **Which findings count.** Only breaking ones about an element a query can need: a removed table or column, an incompatible type change, a broken model rule, a metric or computed field that names something missing and, from the full examination, a relationship whose proof joined no row (`relationship_proof_failed`) and a metric whose formula does not run (`metric_dry_run_failed`). The last two count too when a later quick check-up kept them. Degraded and inconclusive findings never refuse, and neither do those about concepts, verified queries, the ontology or its graph.
- **When it checks.** The Router's query before Validate; the grounded plan (datasets, bridges, joins, metrics, and the elements its concepts map to; when a step has several possible join trees, only if every tree has a broken element); every generated statement before it is sent; and a query that fails, before its repair, together with the table or column the error names. A repaired statement is checked before it is sent.
- **How it matches.** By name and by the parsed SQL: tables, columns with their table, and metrics applied in the statement. A column without a table counts only when no other dataset of the query has that name. An output alias, and a bare reference to it in GROUP BY or ORDER BY, does not count; any other use of the name does, so a doubt refuses (for example an outer query that reads an alias of a CTE with the name of the broken column).
- **What it does.** A match ends the answer with `cannotAnswer.reason` `source_changed`, `detail` (the text) and `changedElements` (`kind`, `name`, `findingCode`). The text is a template. It says "changed in the source" only for a removed table, a removed column or a changed type; for the others it says that the element cannot be used and why ("the relationship orders_to_customers cannot be used (its last check found no matching rows)"), because it may never have worked. The reason code is `source_changed` for all. The broken element is never replaced by another one. In Deep research the sub-question ends `not_answerable` with the same reason, and the rest of the run goes on.
- **When it cannot check.** No completed check-up (`no_diagnosis`), one older than `maxAgeHours` (`diagnosis_too_old`) or a failed read (`diagnosis_unavailable`) gives `checked: false` with that `reason` and a caveat. It is never a pass and never a refusal.
- **What does not change.** Grounding, the join path resolver and the prompts. No prompt gets text of a finding. With the guard off nothing is read or recorded.

Details are in the sections named under "Where it runs": routing in section 2, repair in section 5, the Executor in section 6, the Verifier in section 7, the Explainer in section 8, metadata in section 11 and caveats in section 15. **Datasets only (#736).** Agent SQL reads the datasets of the semantic model and nothing else, even when the warehouse login can read more. This guard is a safety rule, so it is on without a benchmark: it is checked in code, needs no model call and changes no prompt. The rule and its limits are in [section 20](#20-datasets-only). Off, a statement of the agent is sent as before; person-written SQL and models with a query dataset stay checked.

Three of the guards (`requirementsCheck`, `answerNumbers`, `sourceChanges`) stay off until the benchmark has measured their false alarms (section 14).

#### Partial answers and data gaps

A question can need an attribute or a link that the business model defines and that has no data yet, such as the risk level of a supplier (BF.6, #1233). Without this guard the attribute is only counted (`routing.conceptCoverage.unresolvedAttributes`). `dataAgent.guards.partialAnswer.mode` says what happens; the code is in `agent/partial-answer/`.

| Mode | What runs | The answer |
|---|---|---|
| `off` | Nothing | As without the guard |
| `observe` (default) | After the answer is stored, code records what was missing in `metadata.dataGaps` | As without the guard: the same prompts, schemas, model calls, statements, events and text |
| `on` | The Router and the Planner also mark each item of `requiredConcepts` as `essential` or not. Code decides whether the rest is answered | An extra column or filter without data is left out and said first |

**`on` is not measured.** No benchmark has compared it with today's answers, and it changes the prompts of every question. Before it is proposed as the default: read what `observe` recorded; run `scripts/field-test.mjs` with the same questions (`--file`) in `observe` and in `on` (it spends tokens, needs the owner's go-ahead, and a person grades it); no question that was right may become wrong.

**What is a gap** (`matchAttributes`, pure code). An item of `requiredConcepts` of kind `attribute` or `filter_value` that no dataset, field, metric or word of the context pack covers, and that names a business attribute or link whose mapping status is `none`. A field with a matching name covers it, also when the business attribute has no mapping. The concept named in the question decides between attributes with the same name ("status of each supplier"). When it does not, up to three are recorded, and none when one of them has data. A calculated attribute is no gap, and neither is one whose name a field of the mapped datasets has that the context pack left out. A value alone ("platinum") names no attribute.

A filter names an attribute only when the whole name is in its words: "active" is not "Active since". One generic word may be missing, such as level, status, type, category, rating, score or class, also in Spanish ("nivel de riesgo"), but only beside a word for a level from a fixed list (high, low, medium, critical, severe, minor, top, good, bad; alto, bajo, medio, crítico and the like): "high risk" is "Risk level", while a "credit card" is no "Credit rating" and "cancelled orders" are no "Order type". This counts only when exactly one attribute of the concepts in the question fits, and never for the name of the concept alone. "High risk" counts the same when the model lists it as an attribute. A gap that is missed ("urgent delivery" for a "Delivery type") is better than a false one.

**When it looks** (`wantsData`, the same for `observe` and `on`): only for a question that asks for data, not for a definition or a talk, and not when the agent asks back.

**Where the names come from.** `BusinessOntologyReadService.attributesNamed` reads PostgreSQL. The names and their status are never in the context pack or a prompt. In `on`, the prompts after the decision hold only the words of the question that were left out.

**Recording** (`DataGapsService`) starts when the answer is stored and nothing waits for it: not the stream, not MCP. One process looks up one answer at a time. When a lookup still runs, or no connection is free within 0.3 seconds, the gaps of the next answer are skipped, never queued. All names are read in one short transaction and one statement finds the concepts; the database ends the read, and also the write, after 0.8 seconds, so nothing goes on after the limit. The service waits 2 seconds at most. An error, a limit or a skip records nothing and logs one warning with the message id. The write is one statement that adds one key, only to a message that is still there and `complete`, so it never undoes a stop, a deletion or another write. The usage record of the answer is written after it and gets the gaps. A write that is too slow is undone, so neither holds them; only a connection lost at the last moment could leave them in the message alone, and a [usage rebuild](QUESTION-USAGE.md#rebuild) copies them. The mode is read once, at the start of the answer.

Nothing is recorded with `conceptCoverage` off (there is no list), with an empty business model or a failed business read, for a clarification, a failed or stopped answer or a benchmark chat, and for a [business-only ontology](#21-business-only-ontologies), whose refusals name each item in every mode and store them in `dataGaps` with the answer. Deep research records no attribute gaps ([why](DATA_AGENT_RESEARCH.md#6-settings)).

**Mode `on`.** The graph is wired through `withPartialAnswer`; the nodes do not know the mode.

- **The decision** is `decidePartialAnswer`, after the Router and after the Planner. The rest is answered only when a measure or entity of the question has data, none is missing, and the model marked every gap as not essential. A missing or unclear mark counts as essential. Otherwise the whole question is refused with `no_data_yet` before a query runs. The lists of the Router and the Planner count as one: an item only one of them has is left out and said, and one that either marks as essential refuses. In a follow-up ("and for 2025?") the words of the earlier questions count too.
- **Nothing is left out without a word.** The models are told to leave out only entries of kind `attribute` without data that are not essential, with the filter on them; never a value alone ("gold clients"), which is handled as in the other modes. When code cannot name such an attribute as one without data, the question is refused: it is not in the business model, it fits several attributes, it has data, or the business model could not be read in time. The reason is `no_matching_data` with `unmatched: true`, and the text says that it could not be matched. So `on` refuses some questions that the other modes answer.
- **What is said.** One sentence per item, written in code, streamed first and stored as a caveat: "The risk level is not shown: it has no data yet." For a filter: "This list is not filtered by risk level: it has no data yet." When the question also asks to see it, or may ask that ("suppliers in Cartago, with their risk level"), both: "The risk level is not shown, and this list is not filtered by it: it has no data yet." (`notShown: true`). `metadata.partialGaps` has the items.
- **Never a substitute.** The SQL prompts are told what is left out, and code checks each statement before it is sent, and a repaired one before the answer is written. An output column with the name of the item, or with one like it (`risk`, `risk_score`, `risk_band`, `level` for a "Risk level"; with or without `AS`), a filter on the value the question gave for it, or an assumption that puts something else in its place refuses the question. The check is strict: a value of the question that matches nothing known also refuses. "No data yet" is the status `none` of the business model: no dataset is mapped to the attribute. It does not say that no table has such a column.
- **A value may say the left-out attribute.** In "clients who are high risk", "high" belongs to the risk level, also when the data has "High" for something else, such as the priority of an order. A value is about something else only when its own words name an attribute that has data ("region North"), or when it is a period and no left-out attribute is a date. Otherwise the attribute counts as a filter ("This list is not filtered by risk level"), and the value is not accepted in a condition. A value with data that is not said right beside the attribute refuses the question: nothing tells what it is about. Words beside the attribute that no list has ("high" when only "risk level" is listed) make it a filter too.
- **Nothing filters in its place**, for a left-out column as for a left-out filter. Code reads each statement (`left-out-filter.ts`) and accepts only what the lists below say. In doubt it refuses, with `no_data_yet`.
- **A period that is left out is checked for.** When the models mark "last month" as not essential and find no data for it, the SQL must have a condition on a date, or, for a unit of time alone ("by month"), group by one (`statement-period.ts`). Otherwise the question is refused with `no_matching_data`. This holds also when nothing else is left out. The check has two limits. A column counts as a date by its type or by its name alone, so a condition on a number column such as `days_overdue` passes. A condition is enough for all the periods, so "by month in 2025" passes with a condition on 2025 and no grouping by month.
- **A check that fails refuses.** An error in it, or a statement that needs too many steps to read, refuses the question; it never fails the answer. The log has the error class only.
- **What does not change.** Verified queries, metric checks, datasets-only and the join check. A missing measure or entity is refused as in the other modes.

What is accepted in a statement when something is left out:

| In the statement | Accepted when |
|---|---|
| A text, number or boolean in a condition (WHERE, HAVING, JOIN, QUALIFY, FILTER, CASE, IF or any other comparison), also through a column of a CTE or subquery | The question says it ("10k", "1.5 million" and "ten" are numbers too), a stored value it matched, or a filter of the plan that uses words of the question |
| A date | It is in the period the question names. Counted from `CURRENT_DATE`, it must be one of the ends of that period: last or this day, week, month, quarter or year, the last N of them. The month or quarter of a date must be inside "Q2 2025", "the first half of 2025" and the like |
| `IS NULL`, `IS NOT NULL` | The question names the column, or the statement only adds the column up or groups by it |
| `LIMIT`, `TOP`, a rank | The question asks for the first rows ("top 10", "the highest"), and for that number when it says one. The order must rest on what it asks for: first a column of its measure, a column it names, or a number of rows that is shown; what only breaks ties must be shown or asked for |
| A comparison with an average | The question says "above average", "more than the average" |
| Two columns | They are compared with `=` and are the key of a declared relationship, also in WHERE and through a CTE; or both are the key to the same dataset, or the same column in two CTEs |
| A calculation (`+`, `-`, `*`, `/`, or several columns in one aggregate), anywhere in the statement | All its columns belong to a measure the question asks for (the columns of its metric or field), or the question names them; or it is the metric as it is stored. `COUNT(*)`, `COUNT(DISTINCT …)` and a count of ids always may be in it. A number that is added or taken away must be 0, 1, 100 or in the question |
| A condition inside a metric or a calculated field of the semantic model | The question has the whole name of the metric or field, and the expression is the same as the stored one, column for column. A condition of a filter is never excused this way |

**Refused, although some of it would be right:** a comparison with another subquery or aggregate, `IN (SELECT …)`, `EXISTS`, two other columns (`shipped > due`, `ship_country = country`), `GREATEST`, `LEAST`, a remainder, `NULLIF` of two columns, `LIMIT` without an order, `NATURAL JOIN`, a function without a value, a list of values as a table, `DISTINCT ON`, `EXCEPT`, `INTERSECT`, new column names in the brackets of a CTE, a statement that cannot be read for certain, and a plan with a Python step. Also what the question does not say in the same words: a condition that comes only from a note of the semantic model (`status <> 'cancelled'`), a synonym or code that the value index did not match ("USA" and `'US'`, "euros" and `'EUR'`), a calculation with a column that belongs to no measure the models matched (`price * quantity` for a revenue that is no metric), `amount > 0`, `is_deleted = FALSE`. A place, a name or another value that does not say its attribute ("clients in Cartago, with their risk level") refuses too; "Cartago city" does not.

**An attribute the model listed as without data although it has some** is no reason to refuse when the Router's query itself returns the field under its own name and only one dataset has it; what the model says it returns does not count. Before the SQL is written by the SQL Builder this is not known, so the question is refused.

**Not checked:** rows that a declared join itself drops (a join to a table of members); whether an accepted value is on the right column, or whether the condition turns it around (`<>`, `NOT`); a date that stands for something else inside the period asked; whether the date condition is for the period asked, when nothing else is left out; whether the first rows are the highest or the lowest; another column shown under a name that is not like the item, or summed or counted alone as the measure (`SUM(c.vip_amount) AS revenue`, `COUNT(c.vip_since)`); the order inside `FIRST_VALUE` or `MAX_BY`; a `COALESCE` of two aggregates (`COALESCE(SUM(c.vip_amount), SUM(o.amount))`); what a window is divided by (`PARTITION BY`); a factor that is the same for every row; a filter the plan words like the question; and words the models did not list and that do not stand right beside the attribute. The prompts forbid a substitute; that is all there is for these.

---

## 2. Tiers and routing

With `dataAgent.fastPath.enabled` on (the default), the graph starts at the **Router** (`nodes/router.node.ts`). One structured LLM call (phase `router`, purpose `route`, retried once as `route_retry`) receives the whole context pack and returns a route, the intent, ambiguities, clarification questions and, for a simple question, the SQL with the relationships, datasets and measure datasets it used. Routing is recorded in `metadata.routing`.

| Tier (route) | When | Path | LLM calls |
|---|---|---|---|
| `conversational` | No data needed | Router, Explainer | 2 |
| `clarify` | A critical ambiguity | Router, then the answer is a clarification (section 10) | 1 |
| `simple` | One SQL statement answers it, any number of joins | Router (with SQL), Validate, Executor, Verifier (code checks), Explainer | 2 (`route`, `narrative`); 3 with one repair |
| `write_request` | The user asks to insert, update, delete, load, create or drop data or tables | Router, then a refusal written in code; no guard, no warehouse access | 1 |
| `information` | The question asks what the data contains, what a term or metric means, or how datasets relate (`guards.information.enabled`) | Router (or Planner), Explainer; no grounding step, SQL Builder, Executor, Verifier or warehouse access | 2 (`route`, `information_narrative`) |
| `analytical` | Several queries, Python or statistics | Router, Planner, grounding, SQL Builder, Executor, Verifier, Explainer | 4 or more |

Rules that follow from the code:

- **Information route (DA3.6).** A fifth route, `information`: "the question asks what the data contains, what a term or metric means, or how datasets relate; it does not ask for values from the warehouse". When unsure the router chooses a data route. The Planner has the same value as `complexity` (also with the fast path off). The Explainer answers from the context pack alone (section 8). With the guard off, the route, schema and prompts are exactly those of before, and a stray `information` from the model becomes `analytical`.
- **Write requests (DA6.12, #856).** "Delete the downtime events for 2025" gets the route `write_request` and exactly one sentence, written in code: "I can only read data. I cannot change, add or delete anything in the warehouse." There is no model call after the router's, so no advice on how to make the change; `cannotAnswer.reason` is `read_only`, `routing.route` and `tier` are `write_request`, and concept coverage and the other guards do not run. A safety net in the router node (`utils/write-request.ts`) treats a `conversational` route as `write_request` when the question starts with a write verb (delete, drop, truncate, insert, update, remove, create, alter, load; borra, elimina, inserta, actualiza, crea). It leaves alone a request about what the agent itself makes or shows ("create a chart of ...", "create a table of sales by region", "remove the outliers") and "update me on ...", and it never changes another route. A Deep research sub-question goes through the same router and ends `not_answerable` with that reason. With the fast path off there is no router, so the Planner treats such a request as before. Whatever the route, the warehouse stays read-only through `validateReadOnly`, not through this check.
- **Concept coverage (DA3.1).** With the guard on, the Router and Planner outputs carry `requiredConcepts` (`phrase`, `kind` measure, entity, attribute or filter_value, `mappedTo`). After the Router and after the Planner (non-conversational), `utils/concept-coverage.ts` decides in code: a measure or entity that matches no dataset, field, metric, synonym or retrieval hit is missing, and the run goes to the Explainer with `cannotAnswer` (reason `no_matching_data`, `missingConcepts`); no grounding, SQL or clarification. An attribute or filter value that is not covered is left to the later checks, not refused. A concept that shares no word with the question is ignored. A missing concept is missing data, not an ambiguity: the prompt section "Required Concepts and Missing Data" tells the model not to ask about it and not to substitute another column. New edges: Router to Explainer and Planner to Explainer when `cannotAnswer` is set.
- **Ambiguous date or join (#147).** With the guard on, the router node checks a simple-tier query in code (no LLM call). If the question has a time grouping or filter (monthly, per year, "in 2024", Q1, last 30 days) and the query's datasets reach two or more date fields (`dimension.is_time` or a date/timestamp type; keys and technical columns such as `created_at` are dropped when a business date exists), or two declared relationships join the same pair of datasets and the query used only some, the route becomes `clarify` with one question, for example "Which date should the time grouping or filter use: order date (orders.order_date) or ship date (orders.ship_date)?". The answer is read from the question, then from a preference, then from the previous turn's SQL (`resolvedBy`). At clarification round 3 the query runs with the assumption stated as a caveat. An analytical question is checked on the plan, before any SQL is written (`utils/plan-date.ts`, #853): the same check runs on what each step measures, one measured dataset at a time, so two facts with one date each are clear. The Planner prompt carries the same rule, "Which date field or join". With the fast path off the Planner still checks, and records a routing with `fastPath: false`. The conversational, information and clarify routes have nothing to check: `checked: false` with that name as `skippedReason` (messages from before #853 may hold `not_simple_tier`).
- **Competing measures (#853, off by default).** `utils/competing-measures.ts` looks, in code, at each required concept of kind `measure` against the names of the whole ontology (the catalog, not only the pack). A dataset is a candidate when a field's name, label or synonym matches the phrase by the concept coverage rule, or when the field's words and its dataset's words hold it together ("oil production" and `oil_volume` of `daily_production`). So a synonym in one dataset competes with a name in another. Time fields, primary keys and the columns of declared relationships are never candidates. Two or more datasets (at most 5 are offered, those of the pack first) compete unless something chooses, recorded in `resolvedBy`: a metric of the model that matches the phrase (`metric`), a dataset name or a word only one of them has in the question (`question`, for example "monthly"), a saved preference (`preference`), or the datasets of the previous answer (`previous_turn`). What is still open is asked with a question built in code, a choice and never a yes or no question; each option is the dataset's label with the start of its description, or its key. Only the first open measure is asked. It is placed before the model's own questions, and a question of the model that offers the same datasets is dropped. At clarification round 3, and so in every Deep research sub-question, nothing is asked: the dataset the query or plan uses is stated as an assumption for each open measure. Without required concepts (`conceptCoverage` off) or without the names of the ontology the outcome is `checked: false` with a `reason` and a caveat.

- **Clarification.** The router uses the Planner's clarification rules (`prompts/clarification.prompt.ts`). `clarify` without questions, or at clarification round 3 or later, does not ask: the router's query is used when there is one, otherwise the question goes to the Planner.
- **No query, no simple tier.** A `simple` route without a query escalates to `analytical` (`route_escalated`). If both router attempts fail, the run escalates to the Planner.
- **Validate** (`nodes/validate.node.ts`, `utils/simple-query-check.ts`) checks the router's query in code before anything runs:
  - every dataset in `datasetsUsed` belongs to the ontology and every table the SQL names is listed;
  - every relationship in `relationshipsUsed` is declared and the datasets are connected by them (a missing bridge dataset is named with the resolver's path);
  - every quoted column exists in the dataset YAML (unquoted names are left to the dry run);
  - the join tree is classified with `classifyFanOut` over `measureDatasets`; a `fan_out` or `multi_fact` tree needs a `reconcileSql`;
  - the warehouse dry run passes (a connection failure is not blamed on the SQL; the Executor reports it). When it passed, the Executor skips its own dry run (`QuerySpec.dryRunPassed`).
- **One repair, then escalate.** On a failed check Validate emits `simple_check_failed` (`attempt` 1) and makes one repair call (phase `validate`, purpose `simple_query_repair`, the `repair` phase model, the router's prompt reused so the cached prefix is the same). If the repaired query fails again (`attempt` 2), or the repair returns nothing, `route_escalated` is emitted and the **Planner** runs, with an "Escalated from the fast path" section that carries the reason. Escalation happens once.
- **Nothing is hidden.** Escalation, repairs and first-attempt violations are in `metadata.routing`, and the Insights panel shows them.

After the Planner, routing is as before: planning failure ends the run (`planning_failed`); `shouldClarify` ends with a clarification; `conversational` goes to the Explainer; anything else goes to the grounding node. After grounding and after the SQL Builder, a `cannotAnswer` goes to the Explainer. The Verifier returns the run to the SQL Builder only for `failed` with fewer than 3 revisions used.

With the setting off, START goes to the Planner and every question takes the Planner path (the behaviour before the fast path). `routing` then records `fastPath: false`.

```typescript
metadata.routing?: {
  fastPath: boolean;           // false when the setting was off
  route: 'simple' | 'analytical' | 'conversational' | 'information' | 'write_request' | 'clarify' | null;  // the router's answer; null: router failed or fast path off
  tier: 'simple' | 'analytical' | 'conversational' | 'information' | 'write_request';  // where the question was answered
  escalated: boolean;
  escalationReason?: string;   // 'coverage_retry': the second look found a missing concept (#852)
  repairs: number;             // 0 or 1
  violations?: string[];       // the first attempt's check failures
  fanOut?: string;             // classification of the simple query's join tree
  conceptCoverage?: {          // DA3.1; absent when the guard is off
    checked: boolean; missing: string[]; noDataYet?: string[];
    unresolved?: number; unresolvedFilters?: number; reclassified?: number;   // #852; counts, absent when 0
    retried?: { phrases: number; recovered: number; failed?: true };          // #852; the second look, absent when there was none
  };
  ambiguousDate?: {            // #147, #853; absent when the guard is off
    checked: boolean; skippedReason?: string; timeIntent: boolean;
    candidates: string[]; joinAlternatives: string[];   // "dataset.field"
    resolvedBy: 'question' | 'preference' | 'previous_turn' | null; resolvedTo: string[];
    clarified: boolean; roundLimitReached?: boolean; assumed?: string;
  };
  competingMeasures?: {        // #853; absent when the guard is off
    checked: boolean; reason?: 'catalog_unavailable' | 'no_concepts';
    phrases: number; candidates: Array<{ dataset: string; field: string }>;
    resolvedBy: 'metric' | 'question' | 'preference' | 'previous_turn' | null; resolvedTo: string[];
    clarified: boolean; roundLimitReached?: boolean; assumed?: string;
  };
  repairSuggestions?: string[];  // DA3.5; names offered to the simple-query repair
}
```

A simple question ("How many customers are in California?") end to end:

```mermaid
sequenceDiagram
  participant U as User (web)
  participant S as AgentStreamController
  participant A as executeAgent
  participant G as GroundingService
  participant L as LLM
  participant W as Warehouse
  U->>S: POST .../messages/:id/stream
  S->>A: executeAgent
  A->>G: buildContextPack (1 embedding call, Neo4j, PostgreSQL)
  G-->>A: context pack (datasets, joins, metrics, values)
  A-->>U: discovery_complete
  A->>L: Router (structured): route simple, SQL, relationships
  A->>A: Validate: datasets, joins, columns, fan-out class
  A->>W: dry run (EXPLAIN)
  A->>W: run with row cap
  W-->>A: rows
  A-->>U: step_result (table)
  A->>A: Verifier: code checks
  A->>L: Explainer (streamed)
  L-->>U: message_chunk x N
  A-->>U: text, message_complete
```

---

## 3. Grounding

Grounding turns a question into a **context pack**: the small, complete set of ontology objects the LLM phases need. It makes no LLM call. The only network calls are one embedding request, Neo4j reads and PostgreSQL reads. Code: `apps/api/src/ontologies/grounding/grounding.service.ts`.

`DataAgentAgentService.executeAgent` calls `GroundingService.buildContextPack(ontologyId, question, previousMessages, preferences, options)` before the graph is built. For a reply to a clarification, `question` is the original question plus the reply (section 10). If the ontology has no datasets at all (`ontologyDatasetCount === 0`) the run ends with `error: 'no_datasets'`.

### Graph version

Each API process keeps the name catalog and the join topology of an ontology in memory. `ontologies.graph_version` says whether they are still current (#1404): it is raised whenever the graph in Neo4j may have changed, on any server. A cached copy is used only when the version it was loaded under equals the stored one. The version is read once at the start of a context pack, before anything is loaded, so a pack never mixes two versions, and a load that overlaps a rebuild is not kept under the new number. The check is one read by primary key; an unchanged ontology is not read from Neo4j again. `invalidate` only frees memory at once on the server that did the work ([ARCHITECTURE](../ARCHITECTURE.md#58-copies-in-memory-and-several-servers)).

### Retrieval

1. The question is embedded once. A failed embedding is not fatal: the pack falls back to lexical retrieval and carries the warning `question_embedding_failed`.
2. Fields, metrics and datasets of this ontology are scored by exact cosine similarity (`NeoVectorService.searchScoped`, Cypher `vector.similarity.cosine`, scoped by `ontologyId`; no vector index). Top K: datasets 20, fields 50, metrics 10.
3. A lexical match runs over names, labels and synonyms (top 50). It uses a name catalog cached per ontology and graph version (50 ontologies; [Graph version](#graph-version)).
4. The two rankings are fused with reciprocal rank fusion (`k = 60`). Field and metric hits are rolled up to their datasets.

The `retrievalMode` says what was available:

| Mode | Meaning |
|---|---|
| `fields` | Graph version 2 with embedded fields: Field, Metric and Dataset retrieval. |
| `datasets` | Fields have no embeddings (an ontology built before field embeddings). Dataset-level retrieval; warning `field_embeddings_missing`. Rebuild the ontology. |
| `lexical` | The question could not be embedded. Lexical retrieval only. |

### Candidates, bridges and trimming

The candidate datasets are, in order: the top `dataAgent.grounding.maxDatasets` (12) by score; datasets of matched metrics (beyond the cap); datasets of the previous answer (follow-ups); datasets that hold an exact value match (at most 3); datasets referenced by verified examples. The join path resolver then connects the candidates (section 4). If they are not all connected, each connected group is resolved separately (`joins.groups`). Bridge datasets from the join tree join the pack with role `bridge`.

When the estimated YAML size (characters divided by 4) exceeds `dataAgent.grounding.schemaTokenBudget` (30000), datasets are trimmed lowest score first (bridges before candidates on ties) down to their matched fields, keys, time fields and join columns. Trimmed datasets are marked `trimmed` and the pack records which (`trimming`) and adds the warning `schemas_trimmed`.

Metrics come next: matched metrics first, then metrics whose datasets are all in the pack. A metric's expression is chosen by the connection's dialect (Snowflake, Databricks, else ANSI_SQL), falling back to ANSI_SQL and then to the first one.

### Business concepts (BO.13, #215)

Grounding always reads the business layer; this is not a setting (#538). An ontology with no business concepts or relationships gets a pack with no `concepts` or `conceptRelationships` key and prompts with no Business terms block. A failed business read is a warning and the pack is built without concepts. Both cases are covered by `apps/api/src/data-agent/agent/__tests__/business-terms-absent.spec.ts`.

`GroundingService` reads the business projection of BO.6 through `BusinessTermsReader` (`grounding/business-terms.reader.ts`): read-only Cypher filtered by `ontologyId` over `Concept`, `ConceptRelationship` and `MAPS_TO` (after `BusinessProjectionService.retryIfStale`), exact cosine similarity over their embeddings (top 10 each), and the matched concepts' rules (`requires`) from PostgreSQL. It never imports the write service. Matching (`grounding/business-terms.ts`, pure):

- **Lexical** over each concept's name, display name and synonyms, and each relationship's sentences (verbalizations with display names filled in). A match needs a score of at least 1 (a whole word or phrase, or two words of a longer term). A relationship whose two or more role concepts all matched matches too.
- **Vector** hits are fused with the lexical ranking by reciprocal rank fusion; a hit found only by its embedding counts when it is among the best two.
- **Datasets.** A matched concept scores the datasets it `MAPS_TO` like a matched metric, and they join the candidates with the reason `concept:<name>` (a dataset already selected only gains the reason; at most 4 are added beyond `maxDatasets`).
- **Joins are unchanged.** Structure comes only from the join path resolver over `RELATES_TO`. A business relationship is meaning only; it never becomes a join, so two mapped datasets with no declared path still end in `not_connected` and `cannotAnswer`.
- **Budget.** `concepts` (name, display name, definition cut to 800 characters and then to fit, synonyms, status, `mapsTo`, `matchedBy`, rules) and `conceptRelationships` (`key`, `sentences`, `concepts`) take at most 10% of `schemaTokenBudget`; the dataset schemas are trimmed to the rest. At most 8 of each. Dropped or cut terms add the warning `business_terms_trimmed`.
- **Failures.** `business_terms_failed`, `business_terms_unavailable`, `business_vector_search_failed` and `business_rules_failed` are pack warnings and also answer caveats (`businessTermsCaveats`); the pack is then built without the failed part.

The Router, Planner and SQL Builder prompts get a **Business terms** block after the model context and metrics, starting with the sentence "These describe meaning. Use only the datasets, fields and joins listed above to write SQL." Each concept is one line (definition, "Also called", "Data: <datasets>" or "Data: none mapped yet"), each relationship one sentence. The block is left out when no concept or relationship matched. In Standard mode no tool lists concepts and no LLM call navigates the business layer.

### Research sub-question packs (DA4.10, #343)

A Deep research run ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#locate-as-built-343)) grounds each sub-question of its brief with `GroundingService.buildContextPackForSubQuestion({ ontologyId, text, concepts, contextConcepts?, carryDatasets, settings?, businessCatalog?, mappingFields? })`. Standard `buildContextPack` is not changed (both share one private builder; with no research input the code path is the Standard one).

- **Retrieval** is the Standard retrieval for the sub-question text: one embedding call, vector and lexical matching, bridges, value matches, verified examples, metrics, trimming and the budget.
- **Business concepts.** The business layer is read, as for every pack. The sub-question's `concepts`, then the brief's context concepts, lead the matched concepts (so the Business terms block holds them first), then the concepts the text matches.
- **Required datasets.** Every dataset a sub-question concept `MAPS_TO` joins the candidates with the reason `concept:<name>`, beyond `maxDatasets` and the 4-dataset concept cap. `carryDatasets` (the datasets of the findings it depends on) join with the reason `dependency`, also beyond every cap. Context concepts and concepts matched by the text add datasets as in BO.13 (at most 4).
- **Trimming** never removes a dataset; for a research pack the fields the concepts' mappings read (`mappingFields`, parsed from the stored mappings by `BusinessTermsReader.loadMappingFields`) are kept with the matched, key, time and join columns.
- **Joins** are unchanged: only the resolver's declared paths. A business relationship never becomes a join.

`GroundingService.loadBusinessCatalog` and `loadConceptMappingFields` let the Locate stage read the catalog and the mapping fields once per run. No Cypher query was added: the catalog read is the BO.13 one (filtered by `ontologyId`), the mapping fields come from PostgreSQL.

### Value matches

The value index ([ONTOLOGY.md](ONTOLOGY.md#value-index-da214)) holds the distinct values of low-cardinality text fields. For the question's phrases (one to three words, at most 120 characters) the pack lists matches against fields of the pack's datasets, in three kinds:

| `matchType` | Rule |
|---|---|
| `exact` | The normalised phrase equals a stored value (normalisation: NFKD, strip accents, lowercase, collapse non-alphanumerics). |
| `prefix` | The phrase is a prefix of a stored value. |
| `trigram` | `pg_trgm` similarity of at least 0.5. Only when the extension is available. |

Prefix and trigram matching are tried only for phrases of at least 4 characters and keep at most 3 matches per phrase. Only exact matches can add a dataset to the candidates.

At most 25 matches are returned. Small fields (at most 30 distinct values) are listed in full under `fieldValues`. The Planner and SQL Builder prompts get a "Column Values" section, so "California" against a column that stores `CA` becomes `state = 'CA'`. A failure sets the warning `value_match_failed` and the run goes on without values. Values are warehouse data: they are never logged (see [SECURITY-ARCHITECTURE.md](../SECURITY-ARCHITECTURE.md)).

### Verified examples

Verified queries are question and SQL pairs approved for the ontology by a user with `ontologies:write` (endpoints in [API.md](../API.md#ontologies)). For each question the service finds the most similar active pairs by in-process cosine similarity over their stored question embeddings: at most `dataAgent.verifiedQueries.maxExamples` (3) with similarity of at least `dataAgent.verifiedQueries.threshold` (0.75). The datasets their SQL references join the candidates. The examples are appended to the Planner and SQL Builder prompts.

After the run, `detectVerifiedQueryUsed` normalises the generated SQL (comments removed, literals replaced by `?`, case folded) and compares it with each example. A match sets `metadata.verifiedQueryUsed` (`{ id, question }`), which the UI shows as "Verified query used". `metadata.verifiedExamples` lists the ids and scores that were offered. A failure sets the warning `verified_queries_failed`.

### The context pack

```typescript
interface ContextPack {
  ontologyId: string;
  datasets: ContextPackDataset[];       // candidates and bridges, with YAML (trimmed when over budget)
  joins: ContextPackJoins;              // status, tree or alternatives, disconnected pairs, groups
  relationships: TopologyEdge[];        // every declared edge among pack datasets; fromDataset is the many side
  metrics: ContextPackMetric[];         // OntologyMetric + expression for the dialect + matched flag
  modelContext: string | null;          // model description and ai_context, null for graph v1
  model: OntologyModelContext | null;   // the OntologyMeta node
  graphVersion: number;
  valueMatches: ValueMatch[];           // phrases matched to stored values (empty when the index is off)
  fieldValues?: FieldValueList[];       // every value of small indexed fields (at most 30 each)
  timeRanges?: Array<{ dataset: string; field: string; min: string; max: string; refreshedAt: string }>;  // #854: dates the pack's time fields cover
  verifiedExamples: VerifiedExample[];  // similar approved question and SQL pairs
  preferences: GroundingPreference[];   // key, value, source
  concepts?: ContextPackConcept[];      // BO.13: matched business concepts; absent without a business layer
  conceptRelationships?: Array<{ key: string; sentences: string[]; concepts: string[] }>;  // BO.13: matched links as sentences, never joins
  timings: ContextPackTimings;          // embeddingMs, retrievalMs, resolveMs, yamlFetchMs, totalMs, valuesMs?, conceptsMs?
  retrieval: RetrievalHit[];            // top fused hits per type (datasets 15, fields 25, metrics 10)
  retrievalMode: 'fields' | 'datasets' | 'lexical';
  trimming: { applied: boolean; budgetTokens: number; estimatedTokensBefore: number;
              estimatedTokensAfter: number; trimmedDatasets: string[] };
  ontologyDatasetCount: number;
  warnings: string[];                   // recorded in metadata.discovery
  decisions?: GroundingDecisions;       // why the pack holds what it holds (#543, below)
}

interface ContextPackDataset {
  name: string; source: string; description: string;
  yaml: string;                         // trimmed when `trimmed`
  role: 'candidate' | 'bridge';
  matchedFields: string[];              // best first
  score: number;                        // rolled-up fused score
  reasons: Array<'retrieved' | 'metric' | 'lineage' | 'value' | 'verified' | 'dependency' | 'coverage_retry' | 'bridge' | `concept:${string}`>;
  trimmed: boolean;
}

interface ContextPackConcept {         // BO.13
  name: string; displayName: string | null;
  description: string | null;           // the business definition, trimmed to the budget
  descriptionTrimmed?: boolean;
  synonyms: string[];
  status: 'none' | 'partial' | 'conflicting' | 'mapped' | null;   // none: no data mapped yet
  mapsTo: string[];                     // datasets of the semantic model (MAPS_TO)
  matchedBy: 'vector' | 'lexical' | 'both';
  rules?: string[];                     // Ossie `requires`; quoted by the information route only
}

interface ContextPackJoins {
  status: 'ok' | 'ambiguous' | 'not_connected' | 'unknown_dataset' | 'single';
  tree?: JoinTree;                      // when ok
  alternatives?: JoinTree[];            // when ambiguous
  alternativesTruncated?: boolean;
  disconnected?: Array<[string, string]>;
  groups?: Array<{ datasets: string[]; resolution: JoinResolution }>;
}

interface RetrievalHit {
  node: string;                         // dataset, "dataset.field", or metric name
  type: 'dataset' | 'field' | 'metric';
  score: number;                        // reciprocal rank fusion
  source: 'vector' | 'lexical' | 'both';
  dataset?: string; field?: string;
}
```

The `ai_context` part of `modelContext` is edited on the semantic model's Overview tab, **Instructions for AI**, and reaches the agent after a rebuild of the ontology ([`SEMANTIC-MODELS.md`](SEMANTIC-MODELS.md#instructions-for-ai-1223)).

(The authoritative definition is `apps/api/src/ontologies/grounding/grounding.types.ts`.) The warnings the service can add are `field_embeddings_missing`, `question_embedding_failed`, `vector_search_failed`, `schemas_trimmed`, `value_match_failed`, `time_ranges_failed` and `verified_queries_failed`, and with the business layer on `business_terms_trimmed`, `business_terms_failed`, `business_terms_unavailable`, `business_vector_search_failed` and `business_rules_failed` (the last four are also answer caveats). They are recorded in `metadata.discovery.warnings` and shown in the Insights panel; they are not added to the answer's caveats (see section 15).

`timeRanges` lists, for each time field of the pack's datasets, the earliest and latest date in the warehouse at the last value index refresh, as ISO text ([ONTOLOGY.md](ONTOLOGY.md#date-ranges-of-time-fields-854)). It is absent when the value index is off or no range is stored; a field without a known range is left out, which says nothing about its data. The dates are warehouse values: they are never logged, and `decisions` holds their count only. No prompt lists them; the [period coverage](#period-coverage-855) check compares them with the period of a question.

The pack is passed to the Planner. The `discovery_complete` event and `metadata.discovery` carry a summary (counts, timings, retrieval mode and hits, pack datasets with role and trimmed flag, join status, warnings) but no YAML and no values. `metadata.discovery` also holds `decisions` (below); the `discovery_complete` event does not.

### Grounding decisions (#543)

The pack's `decisions` record why grounding chose its datasets and concepts and what it left out. They are built in code from values grounding had already computed, with no extra query, embedding or model call. They hold names, scores and codes only: never a definition, a rule, a value-index value, or a phrase of the question or SQL. They do not change retrieval or any prompt: the pack's selection, order and text are the same.

| Key | Content |
|---|---|
| `datasets[]` | every pack dataset: `name`, `role`, `score`, `reasons`, `matchedFields` |
| `omittedDatasets[]` | the best-ranked datasets that matched but are not in the pack, at most 10: `name`, `score`, `rank`, `reason` |
| `concepts[]` | matched business concepts, best first, at most 20: `name`, `score`, `source`, `status`, `mapsTo`, `inPack` |
| `matchedConceptCount` | how many concepts matched, including those beyond the 20 listed |
| `timeRangeCount` | how many time fields of the pack have a known date range, never the dates; absent when none was looked up (the value index is off, the pack has no time field, or the read failed) |
| `metrics[]` | matched metrics, at most 10: `name`, `score`, `source` |
| `caps` | the limits in force: `maxDatasets`, `maxConcepts`, `maxConceptDatasets` |
| `trimming` | `applied`, `budgetTokens`, `estimatedTokensBefore`, `estimatedTokensAfter`, `trimmedDatasets` |

A Standard answer stores them as `metadata.discovery.decisions`. A Deep research answer stores the same for the whole-question pack, and one more such object per located sub-question (`metadata.research.located[].decisions`, [DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#locate-as-built-343)).

They are not sent on the `discovery_complete` event or on research events, and never to a shared chat. The owner's final `message_complete` event carries the stored metadata, so it includes them. Older messages have none. A failed run mostly stores no `discovery`, so its diagnostics have `versions` but no Standard decisions.

#### How to read them

A dataset in `datasets[]` can have several reasons:

| Reason | The dataset is in the pack because |
|---|---|
| `retrieved` | it ranked within `dataAgent.grounding.maxDatasets` for the question |
| `metric` | a matched metric uses it |
| `lineage` | the previous answer of the chat used it (a follow-up) |
| `value` | it holds a stored value that the question names exactly |
| `verified` | a verified example's SQL references it |
| `concept:<name>` | the matched business concept `<name>` maps to it |
| `dependency` | Deep research only: a finding the sub-question depends on used it |
| `coverage_retry` | the second look for a missing concept of the question found it (#852) |
| `bridge` | it is only there to join other datasets |

A dataset in `omittedDatasets[]` matched but did not reach the pack:

| `reason` | Meaning |
|---|---|
| `over_dataset_cap` | it ranked below the dataset limit and nothing else brought it in |
| `over_concept_cap` | a matched concept maps to it, but the limit on datasets added by concepts was already used; this wins when a dataset missed both limits |
| `not_found` | the graph has no such dataset |

`rank` is the position among all matched datasets (1 is best). It is null, with a score of 0, for a dataset that was selected without matching the question (for example by the previous answer or as a bridge) and was not found in the graph.

In `concepts[]`, `source` says how the concept matched (`vector`, `lexical` or `both`). `brief` is a Deep research concept that the brief named and the text did not match; its score is a fixed one. `status` is the mapping status (`none`: no data mapped yet) and `mapsTo` the concept's datasets. `inPack: false` is a match cut by the concept limit or the token budget, so no prompt held that concept. A dataset listed in `trimming.trimmedDatasets` was in the pack with a shortened schema, which is not the same as being omitted.

The versions in `metadata.diagnostics.context.versions` ([section 17](#stored-shape)) say what the answer read, so two answers can be compared. They are captured when grounding starts, so an edit made during the run is not attributed to it, and they never delay the answer:

| Field | What it lets you conclude |
|---|---|
| `semanticModelId`, `semanticModelVersion` | a different version number means the semantic model was changed between the two answers |
| `ontologySourceModelHash` | the hash of the semantic model the graph was built from: equal hashes mean both graphs came from the same model content |
| `ontologyOutOfDate` | `true`: the graph was behind the semantic model, so the answer read an older model than `semanticModelVersion` names. `false`: they matched. Null: unknown (no source hash recorded, the read failed or had not ended when the answer was stored, or the model was edited after the run started) |
| `businessLayerVersion` | a different value means the business layer (concepts, relationships, mappings) was edited; 0 before its first write |
| `graphVersion` | the format of the graph, not a count of rebuilds |

A null is unknown, never "unchanged". The versions do not say what changed, and equal versions do not mean two answers read identical inputs: value matches, verified examples, preferences and settings can differ.

### Settings

| Setting | Default | Meaning |
|---|---|---|
| `dataAgent.grounding.maxDatasets` | 12 | Candidate datasets from retrieval |
| `dataAgent.grounding.schemaTokenBudget` | 30000 | Estimated tokens of schema text before trimming |
| `dataAgent.verifiedQueries.threshold` | 0.75 | Similarity a verified query needs |
| `dataAgent.verifiedQueries.maxExamples` | 3 | Examples per prompt; 0 turns them off |
| `dataAgent.valueIndex.*` | see [ONTOLOGY.md](ONTOLOGY.md) | Value index |
| `dataAgent.fastPath.enabled` | true | Start at the Router (section 2); off starts at the Planner |
| `dataAgent.activity.enabled` | true | `activity` events, streamed structured calls and `metadata.activity` (DA5.1, section 11); off behaves as before |
| `dataAgent.activity.slowCallSeconds` | 30 (5-600) | Silence after which `llm_slow` is emitted, then again every period |
| `dataAgent.activity.reasoningSummary.enabled` | false | Ask the provider for its reasoning summary: `llm_thinking` events and the trace's `reasoningSummary` ([LLM-PROVIDERS.md](LLM-PROVIDERS.md)) |
| `dataAgent.llm.callTimeoutSeconds` | 120 (0 = none, else 10-1800) | Longest silence of one model call: time since the last streamed fragment, or since the start; the last attempt past it fails the step (section 11, "Model call time limit") |
| `dataAgent.llm.callMaxSeconds` | 300 (0 = none, else 30-3600) | Longest time of one attempt in all, whether or not the reply keeps arriving (section 11) |
| `dataAgent.llm.degenerateOutputChars` | 4000 (0 = off, else 500-100000) | Blank characters in a row in a streamed reply after which the attempt is stopped (section 11) |
| `dataAgent.llm.maxOutputTokens` | 16000 (0 = none, else 1000-128000) | Most output tokens of one model call, reasoning tokens included (section 11, "Output-token limit") |

---

## 4. Join path resolution and the fan-out guard

### Resolver

`JoinPathResolverService` (`apps/api/src/ontologies/join-paths/`) answers one question without an LLM: which declared relationships connect these datasets? The algorithm, its statuses, the topology cache and the direction labels are specified in [ONTOLOGY.md](ONTOLOGY.md#join-path-resolution). In short:

1. The topology (dataset names and `RELATES_TO` edges, no YAML) is loaded from Neo4j in one query and cached per ontology and graph version (50 ontologies; [Graph version](#graph-version)). Relationships that are [held back](#relationships-held-back-from-answers-1345) are left out.
2. Edges are treated as undirected. Shortest paths of at most 6 hops are found between every pair of required datasets; a minimum spanning tree over them is expanded back into edges and pruned to the smallest tree.
3. Intermediate datasets on the tree are **bridge datasets**. They get their schema in the pack and appear in the SQL's `datasetsUsed`.
4. Several equally small trees (parallel relationships between the same pair, or two different routes) are returned as `ambiguous` alternatives, at most 5, ordered by relationship names.
5. A required dataset that cannot be reached returns `not_connected` with the pairs; the agent answers "cannot answer" with the reason and never invents a join.
6. `labelDirections(tree, measureDataset)` labels each edge `many_to_one` or `one_to_many` as seen from the dataset whose columns are aggregated, and sets `fanOutRisk` when any step is `one_to_many`.

The grounding node resolves each SQL step of the plan separately from the datasets the Planner named for it. Names are matched against the ontology exactly, then case-insensitively, then by `source`; a name that matches nothing is dropped and reported. The step's status is one of `ok`, `ambiguous`, `single`, `not_connected`, `no_datasets` or `not_resolved` (a Python-only step has no SQL). `no_datasets` and `not_connected` set `cannotAnswer` for the run, with the missing datasets or pairs and up to 200 available dataset names. A failure to load the topology also sets `cannotAnswer`. With several connections the reasons differ and a path can cross them ([section 18](#18-answers-across-connections)). The result is stored as `joinPlan` (`JoinPlanArtifact`, version 2: `steps`, `warnings`, `timings`).

### Relationships held back from answers (#1345)

A relationship whose proof was `inconclusive` (it could not tell whether the join is right, for example `timeout` or `sample_too_small`) stays in the semantic model as `needs_review`, and no answer joins on it until a person accepts it.

- **What the agent sees.** The resolver does not have the edge. A question that needs only that join ends like any question with no declared path: another path if there is one, else `not_connected` and "cannot answer". Standard and Deep research alike.
- **Release.** A person's **Accept**, or a later proof that passes, releases it at once, with no rebuild.
- **Existing ontologies** change at their next rebuild. The build report counts the relationships held back, and the web links to them.
- **Not held back:** a relationship never checked (`not_checked`: an older model, an import, one written by hand, or a model generated with `semanticModel.proveRelationships.enabled` off).
- Across connections the [existing rule](#which-relationships-can-join-an-answer) is unchanged.
- MCP's schema reading and the graph views still list the relationship.

Where the mark is stored: [ONTOLOGY.md](ONTOLOGY.md#held-back-relationships-1345). No paid answer benchmark was run for this change (no model key); the component checks of the generation side are in [SEMANTIC-CONTEXT-AND-EVIDENCE.md](SEMANTIC-CONTEXT-AND-EVIDENCE.md#8-pipeline-repairs).

### Worked example on the benchmark fixture

The benchmark fixture (`apps/api/src/benchmarks/packs/knecta-fixture/`, 13 datasets, 18 relationships, 7 metrics) is a retail warehouse. These results were produced by running `resolveJoinTree` and `labelDirections` over the fixture's topology.

**A multi-hop join with a bridge.** The question "What is the gross revenue for each product category?" needs `order_items` (the measure) and `categories` (the grouping). They are not directly related:

| Step | Relationship | From (many) | To (one) | Direction from `order_items` |
|---|---|---|---|---|
| 1 | `order_items_to_products` | `order_items.product_id` | `products.product_id` | many to one |
| 2 | `products_to_categories` | `products.category_id` | `categories.category_id` | many to one |

`products` is the bridge dataset: the question never mentions it, so retrieval would rarely return it, but the resolver adds it and the SQL Builder gets its schema and both ON conditions. `fanOutRisk` is false.

**An ambiguous join.** `order_items` and `states` are connected by two equally short routes, so the resolver returns two alternatives:

| Alternative | Path | Relationships |
|---|---|---|
| A | `order_items` to `orders` to `customers` to `states` | `order_items_to_orders`, `orders_to_customers`, `customers_to_states` |
| B | `order_items` to `orders` to `stores` to `states` | `order_items_to_orders`, `orders_to_stores`, `stores_to_states` |

"Revenue by customer state" means A and "revenue by the state where the selling store is located" means B. The SQL Builder sees both alternatives with their relationship names and `ai_context`, picks one from the wording of the question and states the choice in its notes. When nothing in the question decides it, the Planner is expected to have asked (section 10). Other ambiguous pairs in the fixture: `order_items` and `dim_date` (`orders_to_order_date` or `orders_to_ship_date`) and `order_items` and `regions` (via customers or via stores).

**A fan-out.** `order_items` and `inventory` (two fact tables) are connected through the `products` bridge by `order_items_to_products` and `inventory_to_products`. Seen from `order_items`, the first step is many to one and the second (`products` to `inventory`) is one to many, so `fanOutRisk` is true: summing `order_items` after joining `inventory` repeats each order item once per inventory row. The same pair with `customers` as the measure also flags the walk from `customers` to `order_items` as one to many.

### Fan-out guard

`from` is the many side of a relationship. Aggregating a measure after a one-to-many step multiplies it, and joining two fact tables through a shared dimension does the same. The guard classifies each step's join tree **before any SQL is written**, from the datasets whose columns the step aggregates (`utils/fan-out.ts`, `classifyFanOut`):

| Class | Meaning |
|---|---|
| `safe` | Every step outward from each measure dataset is many to one, or there is no join, or no measure dataset is in the tree. |
| `fan_out` | Walking out from a measure dataset crosses a one-to-many step (`labelDirections`). |
| `multi_fact` | Two or more measure datasets that are not on a single many-to-one chain, for example two fact tables that share a dimension. |

Inputs and outputs:

- The Planner sets `measureDatasets` and `groupByDatasets` on each SQL step (datasets whose columns are aggregated, and whose columns the result is grouped by).
- The grounding node classifies the step's tree, or the most dangerous class across its alternatives, and stores `fanOut: { classification, measureDatasets, reasons }` on the grounded step. A non-safe class adds a step warning. The message metadata gets `fanOut` (one entry per step).
- For a non-safe step the SQL Builder prompt gets a **required pattern**: aggregate each measure dataset to the join grain in its own CTE, join the CTEs on the grain keys, apply the same filters in every CTE, never aggregate a measure after joining it to a table on the many side, and supply `reconcileSql`. The prompt includes a worked example (shipping cost and revenue per store).
- The SQL Builder's structured output carries `measureDatasets`, `groupByColumns` (the output columns that identify one result row) and `reconcileSql` (a query returning one row with each additive measure column of the main query under the same alias, aggregated on its own dataset with the same filters; empty for a top-N, a HAVING or non-additive measures).
- After execution the code checks in section 7 compare the result's totals with the reconcile query's totals. A mismatch is a `failed` check and sends the run back to the SQL Builder with the message as diagnosis.

The simple tier uses the same classification: the Validate node calls `classifyFanOut` over the router's `measureDatasets` and requires a `reconcileSql` for a non-safe tree (section 2).

The guard is a classification and a check, not a rewrite: the SQL is still written by the model, and what protects the answer is the reconciliation, not the prompt.

---

## 5. SQL generation and its checks

### SQL Builder

The SQL Builder (`nodes/sql-builder.node.ts`) makes one structured-output call that returns a `QuerySpec` per SQL step: `fullSql`, `expectedColumns`, `notes`, an optional chart intent, `relationshipsUsed` and `datasetsUsed` (and, with the fan-out guard, `measureDatasets`, `groupByColumns`, `reconcileSql`). It retries once when the output is empty. If it still produces nothing, `cannotAnswer` is set with reason `sql_generation_failed`; no query is invented. Its prompt holds the pack's schemas (YAML), each step's join tree or alternatives with directions, the metrics with their expressions for the dialect, the model context, the column values, verified examples, the previous turn's SQL for follow-ups, and rules:

- use only columns that appear in the YAML, and join only through the relationships listed for the step, with exactly the listed ON columns, including every bridge dataset;
- report `relationshipsUsed` and `datasetsUsed`;
- no artificial `LIMIT` (the row cap is applied at the warehouse);
- for a step marked "Chart requested", name the columns to plot (section 8), never data values.

On a revision (the Verifier sent the run back) the same grounding is used and the Verifier's diagnosis is added to the prompt. No web search tool is bound to its structured-output call.

**Values of earlier steps (#558).** When a SQL step depends on another SQL step, the prompt names the dependency and explains the token `{{step<N>.<column>}}`: the distinct non-null values of that result column, which the Executor fills in (section 6). A list is allowed only as `IN ({{...}})` or `NOT IN ({{...}})`; anywhere else the token stands for one value. Unknown or misplaced references and invented placeholders are sent back in the single regeneration. The join check and the requirements check analyse the statement with a neutral literal in place of each token, so joins are still checked against the statement. Without such a dependency the prompt is unchanged.

### The join check

`checkAllQueryJoins` (`utils/join-check.ts`) checks each query in two ways.

- **The declaration.** The query's `relationshipsUsed` and `datasetsUsed` are compared with the step's resolved tree: every relationship named must be declared for the step, and together they must connect every dataset the query reads.
- **The statement (DA4.3, #336).** The SQL itself is parsed with `analyzeSql` (`apps/api/src/common/sql/sql-analysis.ts`, below) in the connection's dialect. Each table is matched to a dataset of the join plan by its `source` (table, and schema when the SQL names one; else by dataset name). Every join in the statement, including joins inside CTEs and subqueries and comma joins read from the WHERE equalities, must be a relationship of the step's join tree or alternatives with exactly the same ON column pairs (either direction), and that relationship must be listed in `relationshipsUsed`. A join of two CTEs pre-aggregated to the same key (the fan-out pattern of section 4) matches when both sides are the many-side columns of two allowed relationships to the same dataset on the same key, and both are listed. A join with no column equality, or on other columns, matches nothing. The violation names the two datasets, the ON columns the SQL used and the relationship the step allows for that pair.

A violation of either kind triggers one regeneration (`purpose` `query_generation_join_check_retry`) with the violations quoted, and the SSE event `join_check_failed` (`attempt` 1). A second violation emits it with `attempt` 2 and ends the run as `cannotAnswer` with detail `join_check_failed: ...`; no query is run.

Each grounded step records what was compared: `joinCheckSource` is `parsed_sql` when every join of its statement was checked, `declared` when only the declaration was, with `joinCheckReason` (reason code and text): the parser does not support the dialect (`unsupported_dialect`), could not read the statement (`parse_error`), the statement is not a single query (`multiple_statements`, `not_a_query`), a joined table matched no dataset (`table_not_mapped`) or a join on a CTE or subquery could not be traced to its tables (`join_not_traced`). A `declared` step adds the caveat "Step N: the joins were checked against the relationships the query declared, not against the SQL itself: <reason>." (`joinCheckCaveats` in `utils/result-caveats.ts`). It is never reported as parsed. The benchmark's `declared_joins` grading still calls `checkAllQueryJoins` without a dialect, so it checks the declaration only.

### SQL analysis (DA4.3, #336)

`analyzeSql(sql, dialect)` (`apps/api/src/common/sql/sql-analysis.ts`, pure, no I/O, no logging) returns a `SqlAnalysis` (type in `docs/specs/DATA_AGENT_RESEARCH.md`): the base tables with alias and schema (CTE names excluded), the joins (each side named by `tableKey`, `schema.name` or `name`; a CTE or subquery side traced to the base table of its join column, else named by its alias), the columns referenced, the filters (a column, or the one column inside a function or cast, compared with a literal in WHERE, HAVING or a join condition; `value` is the literal's SQL text or null), the outer GROUP BY, whether anything aggregates and the outer row limit (LIMIT, TOP, FETCH). Anything else returns `{ parsed: false, reason }`; the reason never contains the SQL.

The parser is `node-sql-parser` (Apache-2.0, CommonJS). `sqlDialectOf` maps the connection type; `SQL_PARSER_GRAMMARS` the grammar tried for each dialect:

| Connection | Dialect | Grammar | Not covered (falls back) |
|---|---|---|---|
| PostgreSQL | `postgresql` | `postgresql` | `QUALIFY` |
| Snowflake | `snowflake` | `snowflake` | — (`QUALIFY`, `ILIKE`, `::` read) |
| MySQL | `mysql` | `mysql` | `ILIKE`, three-part names |
| SQL Server | `sqlserver` | `transactsql` | `ILIKE` |
| Databricks | `databricks` | `hive`, then `bigquery` for `catalog.schema.table` names (both read backtick identifiers and double-quoted strings, as Databricks does) | `ILIKE`, `QUALIFY` |
| S3, Azure Blob | `duckdb` | `postgresql` | `QUALIFY`, DuckDB-only syntax |

Grammars are the parser's `database` option. A statement no grammar of its dialect reads is `parse_error`, and every consumer falls back: the join check to the declaration, the lineage to the plan, DuckDB view registration to the regular expression.

The SQL Builder also compares `expectedColumns` with the YAML's column names. A column that does not exist is a warning in the step notes, not a failure.

### Dry run and repair

Before any query runs, the Executor validates it (section 6): the read-only validator, then a warehouse dry run. If the dry run fails (a missing column, a syntax error), one repair call is made with the failed SQL and the warehouse's message, on the `repair` phase model. Rules that keep a repair honest (epic #108 finding F9):

- **What a failed statement says.** The repair prompt, the step's error, the SSE events and the stored metadata hold the same text (`shownWarehouseError`). An error about the statement itself (a missing column, a syntax error) keeps the database's text, with addresses replaced by `(address not shown)`. A read-only refusal keeps Knecta's text. Any other failure (connection, permission, timeout, an unsupported statement, an unavailable database) is `The database did not judge the statement: <reason>.` A model with query datasets reduces database errors further ([section 19](#19-query-datasets)). The server log holds codes and names of the model, never the text.
- The repair is given the **full** query, never a sample.
- A `LIMIT` the repair adds is removed (`stripAddedLimit`).
- The repaired SQL is dry-run again. If that fails too, the step fails with `SQL Error: ...` and nothing runs unvalidated.
- A connection error is not repaired.
- **Name suggestions (DA3.5, #172).** When the error names an unknown column or table, `utils/name-suggestions.ts` reads it per dialect (PostgreSQL, Snowflake, MySQL, SQL Server, Databricks, DuckDB for S3 and Azure Blob) and ranks the names of the context pack (dataset YAML `fields[].name`, query datasets first, then dataset sources) by Damerau-Levenshtein similarity (at least 0.6, at most 3). The repair prompt gets "Unknown name: <x>. Closest names in the ontology: a, b, c." or, when none is close, "Unknown name: <x>. No similar name exists in the ontology. Do not substitute an unrelated column: use only names from the schemas." It sits under "## Unknown Name" after "## Error Message" in the Executor, and is appended to the `simple_query_repair` message in Validate. An unrecognised error leaves the prompt unchanged. There is still at most one repair, no new LLM call, no setting and no caveat. Ported from NVIDIA `run_sql.py` `_suggest` (Apache-2.0).
- The result records `repaired`, `originalSql` and `repairedSql`, and the Explainer states the repair as a caveat.

---

## 6. Execution

The Executor (`nodes/executor.node.ts`) runs the plan's steps in dependency order. For a SQL step it calls `runValidatedQuery` (`utils/validated-query.ts`):

1. **Read-only validation and dry run.** `DiscoveryService.validateQuery` runs `validateReadOnly` and then `EXPLAIN` (never `EXPLAIN ANALYZE`; `EXPLAIN USING TEXT` on Snowflake) so the warehouse parses, binds and plans the statement without running it. A statement that cannot be dry-run (`SHOW`, `DESCRIBE`) skips this step (`validateSkipped`).
2. **One repair** on failure (section 5). With the metric conformance repair on (section 8, DA4.4), a statement whose dry run passed but that names a pack metric without applying it spends this one repair on the metric definitions; the original runs when that repair is not usable. With the source changes guard on (section 1), a failed query that needs a broken element is refused instead of repaired, and the remaining steps do not run.
3. **Execution** with `DiscoveryService.executeQuery`, once, with `FULL_QUERY_ROW_CAP = 500` pushed to the warehouse: the driver reads at most 501 rows (PostgreSQL cursor fetch, Snowflake streamed rows, DuckDB result stream) and reports `truncated`. The query text is never rewritten for the cap, so the user's own `ORDER BY` and `LIMIT` keep their meaning. The step state keeps the first `STATE_ROW_LIMIT = 100` rows; the Explainer is told when only a part of the rows was used.

**Values of earlier steps (#558).** Before the query, code fills each `{{step<N>.<column>}}` token of `fullSql` and `reconcileSql` from the earlier step's result (`agent/sql/step-values.ts`), with no model call: column names match without case, literals follow the value's type and the dialect's escaping, and at most 1,000 values are used. The step fails with a reason that names the step and column, never a value, rather than guess when the referenced step has no result, the column is missing, there is no value, there are several where one is needed, the earlier result was truncated or there are too many values. When only `reconcileSql` cannot be filled, the step still runs; the reconcile query is not sent, the reason is stored as `reconcile.error`, and `fan_out_reconcile` is `not_applicable` with that reason in its message (for an engine error it says only that the query failed). `stepResults[].stepValues` records `stepId`, `column` and `count` only; `querySpecs` keeps the filled SQL; the repair prompt gets the results of the steps this one depends on. A placeholder left over (`:name`, `'<CLASS_1_FROM_STEP_1>'`, `{{...}}`, `${...}`) is a failed validation before any warehouse call, in both tiers (`runValidatedQuery` and Validate). Recomputing the earlier step inside the query is not used: its dataset is outside the step's scope, and the join check rejects it. There is no settings switch: like the join check, this is a validity rule.

**Connection reuse.** `DiscoveryService` runs on pooled sessions (`WarehouseConnectionPool`, `apps/api/src/connections/pool/`): up to 4 per connection, idle expiry 5 minutes, a ping before reuse after 10 seconds idle, eviction when the connection is edited or deleted. Session setup is paid once per pooled session, not twice per step. Settings and driver details: [DATABASE-CONNECTIONS.md](DATABASE-CONNECTIONS.md).

**Timings.** Each query step's `tool_end` event carries a `warehouse` object: `validateMs`, `connectMs` (0 when reused), `executeMs`, `rows`, `truncated`, `reused`, `validateSkipped`, `repaired`. `validateSkipped` is true when Validate already ran the dry run for a simple-tier query (`QuerySpec.dryRunPassed`).

**Reconcile query.** For a step whose fan-out class is not `safe` and whose `QuerySpec` has `reconcileSql`, the Executor runs that query once after the main query (validated and dry-run like any other, `maxRows` 2, **no repair**) and stores it on the step result as `reconcile` (`sql`, `columns`, `row`, `error`). A failing reconcile query only makes the check not applicable. It is recorded as a `reconcile_query` tool call. The full result rows (up to the row cap) are also kept in the graph state as `resultData` for the code checks; they are not stored in the message metadata.

**Early results.** As soon as a SQL step returns, the Executor emits `step_result` (`{ stepId, columns, rows (at most 50), rowCount, truncated, formats? }`; `formats`: the number format of each column, by position, `NUMBER-FORMATS.md`) so the UI can show a table while the Explainer is still writing.

**Charts** are built in code from the rows (section 8). **Python steps** (strategy `python`, or `sql_then_python` without a chart type) still use an LLM-written script (`purpose` `python_gen_step_N`) run in the sandbox service with a 30 s timeout; they are the only part of the Executor that makes a model call besides repair.

**Empty-result probe (DA3.2, #169).** With `dataAgent.guards.emptyResultProbe.enabled` on, a step that returns no rows, or one aggregate row of 0 or NULL with no GROUP BY, whose SQL has a WHERE or HAVING, is probed once (never on an error, a truncated result or a reconcile query). A conservative tokenizer (no SQL parser) extracts the literal filters of the main statement (`=`, `IN`, `LIKE`, `ILIKE`, `BETWEEN`, `>=`, `<=`, `>`, `<`); OR groups, subqueries, expressions, negations, literals on the left, CTE conditions and set operators are skipped and counted (`unparsed`). Up to `maxFilters` filters are run alone, in order, as `SELECT 1 FROM <table> WHERE <filter> LIMIT 1` (`TOP 1` on SQL Server) through `runValidatedQuery` without repair. For a filter that matches nothing, the probe collects evidence: the pack's value index, else `DISTINCT` values by case-insensitive equality, then `LIKE '%literal%'`, then a sample of 5; MIN and MAX for numbers and dates. Fields that match `dataAgent.valueIndex.denyPatterns`, or are sensitive, give no values and are reported unmatched without repair. One repair call (`empty_result_repair`, trace phase `executor`, the `repair` phase model) may change only the unmatched literals (checked token by token); it is kept only if it returns rows. Events: `tool_start` and `tool_end` named `empty_result_probe` (counts and column names); a kept repair adds a `query_database` call with the repaired SQL. The probe time is `warehouse.probeMs`. A filter that sets the period of a question is not sent to the repair (#855): the period the user asked for is not a typing error. For a time field whose range the pack lacks, the probe reads MIN and MAX instead (`emptyResultProbe.ranges`). The probe writes no log or audit entry; literals appear only in message metadata and traces.

A step that fails records its `error` and the other steps still run; every failure reaches the Explainer as `Step N error: ...`. A Python step uses the rows of the latest step it depends on as its input.

---

## 7. Verification

### Statuses

The verification report (`metadata.verificationReport`) has a status and a list of checks (`name`, `passed`, `message`, `outcome` and `source`; code checks also have `stepId`):

| Status | Meaning | Effect |
|---|---|---|
| `passed` | The checks ran and found no failure. | None. |
| `failed` | A check found that the data is wrong (`failed`), or there were no results. | Back to the SQL Builder with the diagnosis, up to 3 revisions. |
| `inconclusive` | Nothing failed, but a check could not be made: the results do not hold what it needs (`not_checked`), or it could not run or be read (no query result, no code, no checks, a parse failure, an error). | Shown as a caveat. No revision. |
| `skipped` | Not produced any more: the code checks always run. Kept for messages stored earlier. | Shown as a caveat. |

A check that cannot run is never `passed` (audit finding F11).

### The Verifier

`nodes/verifier.node.ts` runs in three layers.

1. **No results.** If no step produced a result, the report is `failed` (check `no_results`) and the run goes back to the SQL Builder.
2. **Code checks, every question, no LLM call.** `runStepCodeChecks` runs `runCodeChecks` (`verification/checks.ts`) on each step's full result (`resultData`, up to the row cap), not on a 10-row sample:

   | Check | What it does | Outcome |
   |---|---|---|
   | `row_count` | The query returned no rows. | `finding` |
   | `grain` | Each combination of the declared `groupByColumns` appears once. A declared column missing from the result is a `finding`. | `failed` (names an example) |
   | `null_keys` | More than 20% null in a group-by column, subtotal rows left out (see below). | `finding` |
   | `fan_out_reconcile` | For `fan_out` and `multi_fact` steps, the total of each additive measure in the result must equal the reconcile query's total within 0.5%. Not applicable for safe steps, without a reconcile total, or when the result was truncated. | `failed` (states the ratio) |
   | `truncated` | The result hit the row cap. | `finding` |

   Subtotal rows in `null_keys` (#616, `verification/subtotal-rows.ts`): the evidence is the SQL that ran, never the rows alone. A group-by column above the threshold is traced through plain column references, CTEs and subqueries to a `UNION [ALL]`. When a branch writes a NULL literal for it, and another column of the same union that is in the result holds a literal in every branch that tells those branches from the others (the level column), the rows of those levels are left out of that column's share. The rows left keep the same threshold, so missing matches at the detail level are still a finding. An `ok` message names the columns whose subtotal rows were left out. Without such a level column, or with `ROLLUP` or `CUBE`, the outcome stays `finding` and the text names both causes (subtotal rows or missing matches). A statement that cannot be parsed (`GROUPING SETS` is not read by the parser) or a column that cannot be traced (an expression, `SELECT *`, an ambiguous name) gives the plain finding.

   A sixth check, `empty_result_probe`, is added when the probe ran (section 6): `ok` for a genuinely empty result, `finding` when a filter was repaired or matches nothing, `not_applicable` when inconclusive; it never fails the report.

   A seventh check, `metric_conformance` (#564), is added for an ontology with metrics when `guards.metricConformance.enabled` is on: the outcome of the guard of section 8, evaluated here once and reused by the Explainer. `ok` when the used metrics are applied as defined, `finding` with the metric names when one is computed differently, `not_applicable` when no metric is used or a statement could not be parsed. It never fails the report.

   Outcomes: `ok` (ran, nothing found), `finding` (a caveat for the Explainer, not a failure), `failed` (the result is wrong), `not_applicable`. Any `failed` check makes the report `failed` with their messages as the diagnosis, and the LLM is not called.
3. **LLM-written Python, analytical questions only.** When the plan's `complexity` is `analytical` and the plan has acceptance checks that the code checks do not already cover (`uncoveredAcceptanceChecks` filters out row count, uniqueness, null keys, double counting and truncation; a check that asks only whether a metric uses its defined formula is left out too when `metric_conformance` decided it, while one that also asks about the data stays whole), one LLM call (`purpose` `verification_code`, the `verifier` phase model) writes Python that runs in the sandbox. Each step's full result is written to a file in the sandbox and available as `RESULT_FILES[stepId]` (JSON with `columns` and `rows`); the prompt lists what the code checks already established. The last stdout line must be JSON `{ checks[] }`, each check with `name`, `message` and `outcome`: `passed`, `failed` (the data contradicts the check) or `not_checked` (the results do not hold what it needs, or its code raised an error). The prompt forbids a constant failing result. The status is computed in code (`reportOfLlmChecks`), whatever verdict the script prints: any `failed` gives `failed`, else any `not_checked` gives `inconclusive`, else `passed`; an unknown outcome is `not_checked`, and the older shape with only `passed` is still read. The diagnosis holds the `failed` checks only. Output that cannot be parsed, no checks, no code, or an error gives `inconclusive` (`parse_warning`, `no_checks`, `no_code`, `error_bypass`) while the code checks stand.

For a simple question with passing code checks the report is `passed` and no LLM call is made. With no structured result at all it is `inconclusive` (`no_query_result`).

`routeAfterVerifier` returns to the SQL Builder only for `failed` with fewer than 3 revisions used; otherwise the run goes to the Explainer with whatever the report says.

### Requirements check (DA3.3, #170)

With `dataAgent.guards.requirementsCheck.enabled` on (off by default), the Router and Planner outputs also carry `requirements`: what the question states explicitly (kinds `filter_value`, `year`, `date_range`, `relative_window`, `top_n`, `order`, `distinct`, `ratio`, `scale`, `quantifier`, `output`). `utils/question-requirements.ts` grounds each one in the question text (the phrase must appear in it, at most 20 are kept, ungrounded or duplicate ones are dropped and counted) and checks the SQL with a tokenizer (comments ignored, strings matched apart): a year in a literal, `LIMIT`/`TOP`/`FETCH FIRST`/`ROW_NUMBER` for a top N, `ORDER BY`, `DISTINCT` or `GROUP BY`, a division for a ratio, `HAVING` or `NOT EXISTS` for a quantifier, a current-date function or interval for a relative window (dates written out as literals are `unmet` by design: they do not show what the period was counted from), a literal or value-index match for a filter value. Each requirement is `met`, `unmet`, `inconclusive` or `not_checked`. There is no new LLM call:

- **Simple tier.** Unmet requirements join the violation list of the existing single repair (`simple_query_repair`). They never escalate on their own; if still unmet after the repair, the query is accepted with a caveat.
- **Analytical tier.** They are an input to the existing one regeneration (`query_generation_requirements_retry` when only requirements triggered it). A failed regeneration keeps the original with a caveat. A requirement never causes `cannotAnswer`.

### Caveats from verification

`buildResultCaveats` turns a `failed`, `inconclusive` or `skipped` status into a caveat, and (#116) adds the message of every code check with outcome `finding` except `truncated`, which is already stated from the step result, and `metric_conformance`, which has its own caveat (section 8). Checks with outcome `not_checked` give one caveat that names at most three and counts the rest ("Some checks could not be made from the results, so they do not confirm the answer: ..."); it says neither failed nor verified. The names are model text, so the shareable diagnostics remove this caveat. The Explainer must state them (section 8).

---

## 8. Explanation, streaming and charts

![A chat answer with its result table, a limitations note, a Verified chip, feedback buttons and the Insights panel with its summary tiles and SQL queries](../ux/screenshots/web-agent-answered-desktop-dark.png)

*A finished data answer in the web app, with the Insights panel open. Sample data.*

### The Explainer

The Explainer (`nodes/explainer.node.ts`) writes the answer. Its cases:

| Case | Behaviour |
|---|---|
| Conversational plan | One LLM call (`conversational_narrative`) from the conversation and preferences; no data. |
| `cannotAnswer` from `sql_generation_failed` | A fixed text, no LLM call. |
| `cannotAnswer` with `read_only` (DA6.12) | One fixed sentence, no LLM call, no caveat and no dataset list (section 2). |
| `cannotAnswer` with `source_changed` (OD.17) | The guard's text, written in code; no LLM call. |
| Any other `cannotAnswer` | A template that states the reason and lists the available datasets (at most 200); no LLM call. |
| Concept coverage refusal | Written in code, no LLM call: the missing concepts in the user's words, up to 5 related datasets with their descriptions and a suggestion (DA3.1). For `no_data_yet` (BO.13): "The business model defines Supplier, but no data is mapped to it yet.", the concept's definition (business model), the related data and the suggestion to map the concept. |
| Information plan or route | One streamed call (`information_narrative`, no web search) over a prompt built in code from the context pack only (DA3.6); see below. |
| Data answer | One LLM call (`narrative`) over the plan, the step results, the verification report, the conversation and the preferences. |

For a data answer the prompt starts with a "Limitations" block that the model **must** state: `buildResultCaveats` (`utils/result-caveats.ts`) produces one line for each of a repaired step, a result truncated at the row cap (500), a step of which only the first 100 rows were used, and a verification that failed, was skipped or was inconclusive. The same lines, followed by `Assumption: ...` for each plan ambiguity, `Step N error: ...` for each failed step and the chart notes, are stored as `metadata.caveats`. When the plan or the Router recorded ambiguities, the prompt also has the section "Assumptions made (state each in one short sentence near the top of the answer)" with each assumption once (#853).

**Numbers in the text (NF.8).** When a result column has a number format from the semantic model, the SQL or its name ([NUMBER-FORMATS.md](NUMBER-FORMATS.md)), the prompt of a data answer has the block "How to write the numbers" (`buildNumberFormatsSection`, `prompts/explainer.prompt.ts`): one line per such column, at most 30, then "A rounded figure in a sentence is fine (12.5 million); tables use the formats above.". The block holds column names and fixed texts, never a value; the rows in the prompt stay raw. A column with a `default` format gets no line, and with no line the prompt is byte-identical to one without the feature. The rewrite of the answer numbers check (`prompts/answer-rewrite.prompt.ts`) gets the same block; the simple tier and a partial answer use the Explainer's prompt, so they have it too. Conversational, information and business-only answers read no rows and have none.

**Information answers (DA3.6). `buildInformationPrompt` (`utils/information.ts`) takes the model context, every pack dataset (candidates first) with table, description, label, synonyms, matched fields and up to 40 other field names, the matched metrics with expressions and up to 10 others, the declared relationships between pack datasets (or a line saying no declared path exists), the value-index values of pack datasets and, for a follow-up, the conversation. The instructions say: state when nothing relevant exists, never invent, give no warehouse values other than those listed, write no SQL. The caveat is "Answered from the ontology's definitions; no data was queried." The lineage has the datasets and joins, `rowCount` null and no steps; no `turnSummary` is stored. An empty pack (no dataset, no metric and no business concept or relationship) is a `cannotAnswer` (`no_matching_data`, `missingConcepts` `[]`) in code.

When the pack carries business concepts (BO.13) the prompt adds "Business definitions (source: business model)": each matched concept with its definition, synonyms, rules (`requires`) and data status ("no data is mapped to this concept yet" for status `none`), and each matched relationship's sentences, every item labelled with its source. A further instruction tells the model to say where each definition comes from (business model or semantic model).

**Answer numbers (DA3.4, #171, off by default).** With `dataAgent.guards.answerNumbers.enabled` on, after the stream ends for a data answer `checkAnswerNumbers` (`utils/answer-numbers.ts`, pure code, ported from NVIDIA `answer_numbers.py`) compares the figures the text cites with the full result rows (up to 500, not the 100 of the prompt). Years, dates, times, ordinals, list numbers, integers 0 to 10 and numbers that appear in the question, SQL or caveats are ignored. A figure is supported when it is a cell, the row count, a column sum, minimum, maximum or average, or (up to 20 rows) a difference, ratio, percent change or share of the total, rounded to the written precision or within 1%. The check fails only when the rows hold numbers, the answer cites at least one, and none is supported. A percent may match a fraction cell (`12.5%` for 0.125). Then one non-streamed call (`narrative_rewrite`) rewrites the answer from the rows and the result is rechecked; if it fails again, the answer is replaced by "Result of the query:" and up to 10 rows. The final `text` event replaces the streamed chunks. Outcome `not_applicable` covers no data steps, no numeric rows, a truncated result or more than 24,000 characters of rows.

The Explainer builds `dataLineage` in code (no LLM, `agent/sql/sql-lineage.ts`, DA4.3). The datasets, joins (`from`, `to`, `on` as `left columns = right columns`) and filters (`dataset.column OPERATOR literal`, `(expression)` for a non-literal, `(after aggregation)` for HAVING) come from `analyzeSql` of the SQL that ran for each step with a result: the repaired statement after a repair, else the generated one. Tables map back to dataset names through the context pack and the join plan (a table that maps to none keeps its name as written). The time window and grain come from the plan. `rowCount` is the row count of the final SQL step in plan order, not a sum. `source` is `parsed_sql`. When any statement cannot be analysed (or the connection has no parser dialect) the whole lineage comes from the plan as before (the plan's datasets, the join plan's joins, the plan's filters), `source` is `plan`, and the caveat "The data lineage and the evidence come from the plan, not from the SQL that ran: step N could not be analysed (<reason>)." is stored (the evidence receipt below is then `declared` too). With no SQL step (Python only) the lineage comes from the plan without a caveat and without `source`.

### Evidence receipt (DA4.4, #337)

![The How this was answered section of an answer, listing definitions, data, joins, filters and the time window](../ux/screenshots/web-agent-evidence-desktop-dark.png)

*The evidence receipt under a data answer. Sample data.*

Every data answer carries `metadata.evidence`, an `Evidence` object built in code by `buildEvidence` (`agent/evidence/build-evidence.ts`, pure; type in `agent/evidence/types.ts`; contract in [DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md) sections 3 and 8). No model writes it. It is built on the Explainer's data path only, so conversational, information, clarification and cannot-answer messages have none.

| Field | Source |
|---|---|
| `datasets`, `columns`, `joins`, `filters`, `grain` | `analyzeSql` of each statement that ran (the empty-result repair's, else the dry-run repair's, else the generated SQL). Tables map to datasets through the pack and the join plan. A column the parser cannot tie to a table (an output alias) is not cited. A join is named by the declared relationship of the step's tree or alternatives, the join plan or the pack with the same datasets and ON columns (`matchingEdges` of the join check); a join that matches none is shown as `(not a declared relationship)`, never given a name. `grain` is the last statement's GROUP BY as `dataset.column` (`single total` for an aggregate without GROUP BY) |
| `filters[].resolvedFrom` | `empty_result_repair` when the empty-result probe's kept repair changed that literal; `value_index` when a value-index match of the pack has that dataset, field and value |
| `metrics` | Pack metrics. `verbatim`: the expression after `normalizeSql` (`ontologies/verified-queries/verified-query-match.ts`) is in a statement, also compared with table qualifiers dropped on both sides (`SUM(orders.amount)` matches `SUM(o.amount)`), and in one spelling (equivalent formulas, below). `adapted`: no statement holds it, but one names it as an output column (`AS <metric name>`). A metric neither applied nor named is not listed. `fingerprint` is the SHA-256 (hex) of the normalized expression |
| `timeWindow` | The plan's time window. A stand-in for no value that a model writes (blank, no letter or digit, or only `null`, `none`, `n/a`, `na`, `undefined` or `nil`) is read as null (`placeholderToNull`, `utils/placeholder-text.ts`) where the Router's, the Planner's and the Deep research brief's output is read; the summaries and evidence of older answers are cleaned when read for a next question or follow-up questions, and stored messages are not rewritten (#952) |
| `queries` | One per statement: `queryId` (the id of the step's `answer` entry in `metadata.executedQueries`, section 11; `step-<stepId>` on answers stored before DA4.20), `sql`, `engine` (`warehouse`), `rowCount`, `truncated`, `executedAt` (recorded by the Executor). The receipt links to the executed queries; it is not a second source of the panel's SQL |
| `verifiedQuery` | The verified query the SQL matched (DA2.15): id, question, `verifiedBy` (display name of the person who saved it, never the email) and `verifiedAt` (when it was saved), read with the pack's verified examples |
| `checks` | The verification report's checks (`name (step N)`, outcome, message), `join_check (step N)` (`ok` when the statement's joins were checked, `inconclusive` on the declaration alone), `sql_analysis (step N)` (`inconclusive`) for a statement that was not parsed, and `metric_conformance` (below) |
| `caveats` | The message's final caveats |
| `concepts`, `path`, `mappings` | Only when the pack carries business concepts or in a research run; empty arrays otherwise. A concept is cited only when the query read a dataset it maps to (`mapsTo`); `mappings` lists that dataset with the fields the query used on it; `rulesApplied` are the concept's rules from the pack; `path` holds the sentences of the matched business relationships whose concepts are all cited. A business relationship is never in `joins` |
| `source` | `parsed_sql` when every statement parsed; `declared` otherwise (one unparsed statement makes the whole receipt declared). Declared: `datasets` from the query specs and plan, `joins` from the declared `relationshipsUsed`, `filters` from the plan (`operator: 'declared'`), no `columns`, `grain` from the plan; the lineage caveat above says so |

The object can hold literals and SQL: it is message metadata, sent in `message_complete` and returned by MCP `ask_question` (as `evidence`), and it is never logged.

**Metric conformance (guard).** With `dataAgent.guards.metricConformance.enabled` on (default), the Verifier evaluates conformance and reports it as a code check (section 7), and the Explainer records `metadata.guards.metricConformance` = `{ checked, verbatim, adapted }` from the receipt: `verbatim` counts metrics applied as defined, `adapted` names those the query named but computed differently, each adding the caveat "<metric> was not applied as defined: the query computes it differently from the ontology's definition." (`metricConformanceCaveats`, `utils/result-caveats.ts`). It is detection only: no model call and no change to the SQL; only a deviation adds a line to the Explainer prompt's verification block. When a statement was not parsed (or none ran) the outcome is `checked: false` with a `reason`, never a pass, and no caveat is added. Off: nothing is recorded, no caveat, no `metric_conformance` check; the receipt still lists the metrics. One INFO log line holds names and counts only (`metric_conformance checked=... verbatim=... adapted=N (names) messageId=...`).

**Equivalent formulas (#564).** The definition and the SQL are compared in one spelling (`canonicalMetricSql`, `evidence/metric-equivalence.ts`): `AGG(x) FILTER (WHERE c)` equals `AGG(CASE WHEN c THEN x END)` (`portableMetricExpression`, #563), `IFF`/`IIF`/`IF` equal their CASE, `ELSE NULL` in an aggregate's CASE is dropped, `ELSE 0` is dropped for `SUM` only (it changes AVG, MIN, MAX and COUNT), and `COALESCE`/`IFNULL`/`NVL(SUM(...) or COUNT(...), 0)` equals the aggregate. A condition that the query puts in its WHERE instead is not recognised and counts as `adapted`.

With `dataAgent.guards.metricConformance.repair` also on (default off: it changes answers and is unmeasured), the Executor passes a `conformance` check to `runValidatedQuery` (section 6): when the dry run passed (or was skipped) and the statement names a pack metric without applying it, the existing single repair is spent on it, with a message listing each metric and its definition. The repaired SQL is dry-run; when the repair returns nothing or fails its dry run, the original SQL runs. A statement whose dry run already used the repair is never sent back again, so a query is repaired at most once. The step records `metricRepair` (`metrics`, `outcome` `repaired` or `kept_original`), the outcome gains `repairRequested`, and the caveat says the query was sent back once and which query ran. Logged as `metric_conformance_repair step=... metrics=... outcome=...`.

**"Definitions used" (`dataAgent.evidence.inPrompt`, default off).** On, the data-answer prompt gains, after the Limitations block, a "Definitions used" block with the name and expression of each metric the query used (from the same `metricUsage` as `evidence.metrics`; an adapted one is marked) and the instruction to state a definition only from that block. With no metric used, or with the setting off, the prompt is byte-identical to before (`agent/__tests__/evidence-in-prompt-off.spec.ts`, snapshot recorded on the code before DA4.4).

### Streaming

The Explainer streams with `tracer.traceStream`. Each delta is an SSE `message_chunk` event (`{ content }`). When the stream ends the node emits one full `text` event with the final text, which replaces the chunks, then `phase_artifact`, `token_update` and `phase_complete`. If streaming fails, the node falls back to a single `invoke` and emits only `text`. A client that ignores `message_chunk` still works.

The trace of the streamed call records `timeToFirstTokenMs`, the time to the first text delta. Chunks and early results are not stored; a reloaded or shared chat shows the final content.

`step_result` (section 6) is a second, earlier signal: the table of a step arrives as soon as its query returns, before the Explainer starts.

### Charts built in code

No LLM call draws a chart. The Planner sets `chartType` (`bar`, `line`, `pie`, `scatter`) on a step that should be visualised. The SQL Builder returns a `chart` intent for that step: which result columns to plot (`x`, `y[]`, optional `series`, a title of at most 60 characters, optional axis labels and layout). The Executor then calls `buildChartSpec(intent, columns, rows, formats)` (`charts/build-chart-spec.ts`), a pure function over the rows already in memory (up to 500), so a chart's numbers always equal the table's. `formats` are the number formats of the columns of the step it draws; the spec names them as `valueFormat`, `xFormat` (scatter) and `series[].format` (only where a series differs), and the web writes axis ticks, tooltips and the Table view with them ([NUMBER-FORMATS.md](NUMBER-FORMATS.md), "Charts").

- Before validation, a `series` that is only placeholder text ("NULL", "", "n/a") and names no expected or result column is read as no series. A placeholder in `x` or `y` still makes the intent unusable.
- `validateChartIntent` checks every column named exists in the query's `expectedColumns`. The Planner's `chartType` overrides the intent's type.
- If the intent is absent or unusable, `chooseFallbackIntent` picks columns in code: a time column with numeric columns gives a line; one text column with numeric columns gives a bar (or the requested pie); a requested scatter needs two numeric columns; a requested bar or pie whose step groups by one whole-number column takes that identifier as the category, drawn as a label and never as a measure; otherwise no chart.
- Limits: at most 50 bar categories (the top 50 by value are kept), 8 pie slices (the smallest are grouped into "Other"), 10 series. Nulls are left out, repeated categories are added together, non-positive pie values are dropped, and each of these is a note.
- Every note goes to the step's `chartCaveats`, which hold plain sentences: a missing chart is "No chart is shown: ...", and a chart whose columns were chosen in code because the ones asked for could not be used is said too. The technical reason goes to the `tool_error` event and the `create_chart` entry of `toolCalls` (`args.reason`, `args.columnsChosenBecause`). A chart failure never fails the step.
- A built spec lists `alternatives` (DA4.21, `chartAlternatives`): the types the same categories, series or slices can be drawn as without a new query (bar and line each other; a pie for one all-positive series of at most 8 categories; a bar for a pie; a scatter only itself). The web switches between them in the browser.

The `chart` key in the per-phase model settings remains in the schema but nothing reads it any more (section 12).

### Suggested questions (DA4.22, #356)

A user who does not know what to ask gets questions the ontology can answer: starter questions on home and up to three follow-up questions under a data answer in the chat. Both are built in code: no model call, no prompt change, no new value in a prompt. `test/architecture/suggestions-no-model.spec.ts` checks that the builders and everything they import reach no LLM or embedding service. Switch: `dataAgent.suggestions.enabled` (default on; [SETTINGS.md](SETTINGS.md)). Off, the endpoint returns an empty list and no `followUps` is stored; answers and prompts are the same either way, so no benchmark is needed.

**Starter questions.** Home shows them under the status line as "Questions {ontology} answers well": at most 4, with a Verified label on those from a verified query; choosing one fills the composer and never sends (`apps/web/src/components/home/StarterQuestions.tsx`). The chat shows none. `GET /api/data-agent/ontologies/:id/starter-questions` (`data_agent:read`; 404 for an unknown ontology, 409 `ONTOLOGY_NOT_AVAILABLE` when the ontology is switched off for the Data Agent) returns `{ ontologyId, questions: [{ text, source }] }`, at most 6 (`StarterQuestionsService`, `ontologies/suggestions/`):

1. `source: "verified_query"`: the question text of the ontology's active verified queries, most recently validated first (never validated last). Read through `VerifiedQueriesService.listActiveQuestions`, a read with no SQL or embedding; `test/architecture/verified-queries.spec.ts` checks the service calls nothing else.
2. `source: "template"`, while fewer than 6: one "{Metric} by {dimension}" per metric of the semantic model, in model order (`templateQuestions`, `starter-questions.ts`). The metric label is its name in words (`gross_revenue` → "Gross revenue"); the dimension is the metric's first dimension (`firstDimensionOfMetric`, `dimensions.ts`): of the datasets its expression reads, then of the datasets those reach through one declared relationship, the best field by rank (a declared non-time dimension, then a `*_name` field, then a categorical-looking field such as `status`, `segment` or `category`), shown by its label. Keys, identifiers, time fields and fields that a value-index deny pattern matches (`dataAgent.valueIndex.denyPatterns`: email, phone, a person's name and so on) are never a dimension. A metric without one is skipped.

**Names of fields (#856).** Starter and follow-up questions name a field with `questionLabel` (`dimensions.ts`): the display name the business model gives to the attribute the field is mapped to, else the field's label, else its name in words. The dataset's label, in singular, comes first when that name says too little: its first word, without the dataset's own words, is `name`, `type`, `status`, `code`, `category`, `description`, `date` or `id` ("order status"), or the field belongs to another dataset than the ones the metric reads ("Actual cost net share by supplier legal name"). A dataset the name already mentions is not repeated ("product name"), and a specific label of the metric's own dataset stays as it is ("play"). Display names come from `BusinessOntologyReadService.attributeDisplayNames`, which reads only the mappings of the datasets concerned: the relationship's own `knecta:display_name`, else that of its value type when no other relationship uses it. Only an attribute mapped to one bare field counts. If the read fails, the labels are used and a warning is logged.

An ontology without a semantic model has neither. It gets "What is a {term}?" for its first defined entity concepts, `source: "template"` (`definition-questions.ts`), or an empty list.

Duplicates (case, spacing and a final "?" ignored) are dropped. Never a value of a field: only names and labels of the model, and the text of verified queries. The templates are cached in memory per ontology and `source_model_hash` (the stored model's update time when no hash is recorded), version of the business model and deny patterns; the verified questions are read on every call. On the fixture ontology the templates are "Gross revenue by product name", "Net revenue by store name", "Order count by store name", "Units sold by product name", "Average order value by store name", "Gross margin by product name" and "Units on hand by product name".

**Follow-up questions.** After a data answer (one with `metadata.evidence`, not a cannot-answer) the agent service stores `metadata.followUps: [{ text, kind }]`, at most 3, built by `buildFollowUps` (`agent/suggestions/follow-ups.ts`, pure) from the evidence receipt, the context pack's dataset YAML and the rows of the answer's last statement. The measure is the first pack metric in `evidence.metrics` (applied as defined before adapted); without one there are no follow-ups.

| Kind | Built when | Text |
|---|---|---|
| `drill` | a dataset the answer read (`evidence.datasets`, YAML from the pack) has a dimension (as above) that is not in the grain | "{Measure} by {dimension}" plus " for {time window}" when the answer has one |
| `compare` | the time window is a resolved period: one calendar year (`2024`, `calendar year 2024`), a quarter (`Q3 2024`, `2024-Q3`), a month (`March 2024`) or an ISO date range (whole months shift by their month count, otherwise by their length in days). A relative or open window ("last 30 days", "since 2023", "year to date") is not | "{Measure} by {grain} for {previous period}" (`previousPeriod`) |
| `detail` | the grain is one column, that field is not matched by a deny pattern, and the last statement's result has that column with a top-row value that is text or a number, on one line, at most 80 characters (the value comes from the row the user already sees) | "{Measure} for {grain} \"{value}\"" plus " by {drill dimension}" and the time window |

A kind that cannot be built is omitted; an empty list is not stored. The web renders them as buttons under the answer; choosing one sends it as the next question in Standard mode. MCP `ask_question` returns them as `followUps` ([MCP.md](MCP.md)). Logs hold counts and kinds only (`follow_ups count=... kinds=... messageId=...`, `starter_questions ontology=... verified=... templates=...`): a suggestion can hold a customer's question text or a value of a result row, so it is never logged or audited.

---

## 9. Follow-up context

A follow-up such as "now by region" needs the previous query, not only the previous words. Two structures carry it (`agent/conversation/`).

### Principles

These are the practices the Data Agent aims at for conversation context. Not all of them are built: [State today](#state-today) says which. Numbers in brackets point to [References](#references); "design rule" means the reason is Knecta's own.

- **A small, curated context is built for each turn, never a growing transcript.** Accuracy falls as the input grows, well before the model's window is full [3] [10].
- **The agent works on one full statement of the request, built in code.** Models do worse when a task is revealed over several turns, and do not recover from an early wrong assumption [1] [2] [9].
- **Session state lives outside the model window and is read again each turn.** It is the common pattern for long work [7] [11]. Here the stored turn summaries are that state; no second store is added.
- **Compact, do not truncate, with structure code already has, not a narrative a model writes.** Plain truncation loses what a long session needs [4], and a model-written summary can add errors that are hard to notice [5].
- **Earlier results are passed by reference, not as rows in every prompt.** Old tool output is cleared from context and fetched when needed [7] [11].
- **The server keeps the thread and grounds every turn on the ontology.** A follow-up then starts from the previous query and from the model, not from what the words suggest [6].
- **Ask when a question is ambiguous.** In interactive text-to-SQL, the failures were in the interaction, not in the SQL [8].
- **Memory across chats holds only what a person said or approved** (preferences, verified queries). A memory nobody reviewed can teach a wrong answer (design rule).
- **Multi-turn behaviour is measured.** A model that answers single questions well can still fail over several turns [1] [8].

Deliberately not done:

| Not done | Why |
|---|---|
| A model-written rolling summary | It can add errors [5]. The turn summaries already are the compact form |
| Replaying the whole agent state (messages and tool calls) each turn | It costs more each turn [10], and would put warehouse values and dataset query text into later prompts, against the Data Agent rules |
| Automatic memory built from past answers | A verified query, saved by a person, is the cross-chat memory for answers. Clarification replies are a separate case: by default they are saved as preferences without a further step ([Preferences](#preferences)) |
| A budget enlarged to the model's window | A larger input lowers accuracy [3] [10] |
| A stored session scope with a control in the chat to clear it | Owner decision of 2026-12-26. No data agent read for epic [#1101](https://github.com/marinoscar/Knecta/issues/1101) keeps a standing filter or shows a control for one. A filter the agent carries on its own needs a way to undo it. After a change of topic the person restates the filter |

### How a follow-up is carried

**History.** `executeAgent` (`agent/agent.service.ts`, "Step 2") reads the last `dataAgent.conversation.historyMessages` messages (a system setting, default 10, 10 to 50) of the chat with status `complete` or `clarification_needed`, newest first, then reverses them. The current question is one of them. A failed or cancelled answer is not history.

**`TurnSummary`** is built after every answer (`buildTurnSummary`) and stored in `metadata.turnSummary`. It holds names and SQL, never result rows: `version` (1), `question`, `route`, `followUpOf`, `datasets`, `relationshipsUsed`, `metrics` and `metricDefinitions`, `filters`, `timeWindow`, `grain`, `sql[]` (each capped at 4000 characters, with a truncation marker), `resultShape`, `assumptions`, and optional `verifiedQueryId` and `derived`. For messages stored before it existed, `turnSummaryFromMetadata` rebuilds one from the old metadata (the `query_database` tool calls).

**Conversation context** (`buildConversationContext`) turns the last messages into prompt text within `dataAgent.conversation.contextBudgetTokens` (6000 estimated tokens; characters divided by 4):

- up to 3 data turns are described with their summaries, each message text cut to 500 characters;
- when over budget it drops, in order: older turns' SQL, the oldest messages, older turn summaries, and finally cuts the latest turn's SQL;
- a clarification question and its reply are not cut to 500 characters (they can still be dropped with the oldest messages).

When messages or turn summaries are dropped to fit the budget, or the chat has more history messages than were read, a message that ends `complete` (Standard and Deep research) has the caveat "Earlier parts of this conversation were not used for this answer." in `metadata.caveats` and counts in `metadata.conversation` (`conversationUse`); dropping only the SQL of an older turn is not reported.

The Router, or the Planner, decides whether the question builds on the previous answer (`followUpOf: 'previous'`). Its prompt has a follow-up section about the previous turn; when `followUpOf` is `previous` and the SQL is available, the SQL Builder prompt gets the previous SQL too (`buildSqlBuilderFollowUpSection`). The datasets of the last answer (`turnSummary.datasets`, else `dataLineage.datasets`) join the grounding candidates, so a follow-up keeps its tables even when the new wording does not retrieve them.

### State today

| Practice | State | How |
|---|---|---|
| A small, curated context each turn | Built | `buildConversationContext` (`agent/conversation/conversation-context.ts`): no model call, 3 data turns, 500 characters per message, `dataAgent.conversation.contextBudgetTokens` |
| One full statement of the request | Partly built | Only for a reply to a clarification: `resolveQuestion` (`agent/conversation/resolve-question.ts`). Any other follow-up is grounded on the question as typed |
| State outside the model window | Built | Each answer stores a `TurnSummary` (`agent/conversation/turn-summary.ts`) that later turns read again. Its filters and time window are display text |
| Compact, do not truncate | Not built | Over budget, content is dropped: older turns' SQL, then the oldest messages, then older turn summaries, then the latest SQL is cut. Nothing is compacted, but the answer says when earlier parts were not used (dropped SQL alone is not reported) |
| Earlier results by reference | Not built | A turn summary holds the result's columns and row count, never a row, and no reference to the result |
| The server keeps the thread and grounds every turn | Built | Messages are stored and read by `executeAgent`; `GroundingService.buildContextPack` runs on each question |
| Ask when ambiguous | Built | The Planner's clarification and the guards of [section 10](#10-clarification-and-preferences) |
| Memory across chats only with a person's approval | Partly built | Verified queries are saved only by a person. Preferences come from clarification replies and, with `auto_capture_mode` `auto` (the default), are saved without a further step |
| Multi-turn behaviour is measured | Partly built | The fixture suite has 12 `follow_up` questions, each one step after a first question, and 10 `follow_up_chain` questions in 5 chains of 3 to 6 questions (`apps/api/src/benchmarks/packs/knecta-fixture/questions.yaml`). The offline spec `apps/api/test/benchmark/__tests__/conversation-chains.spec.ts` records the context at each turn. No answer benchmark has run on the chains |

Deep research reads the same conversation context. Its scope stage gets it with SQL and structure lines removed (`scopeConversationContext`, `agent/research/prompts/scope.prompt.ts`), and its sub-runs get the text with `previousTurn: null` (`agent/research/sub-run.ts`).

### Known limits and plan

**In the "Plan" column, only rows 4 and 5 are built** ([#1107](https://github.com/marinoscar/Knecta/issues/1107)). Of epic [#1101](https://github.com/marinoscar/Knecta/issues/1101), [#1104](https://github.com/marinoscar/Knecta/issues/1104) (the follow-up chains above) is built too. The others are on hold until a review of the [#1104](https://github.com/marinoscar/Knecta/issues/1104) chain results and of the Answers data on long chats; after that review each is built or closed as not planned. The epic changes no screen. A change to what the agent reads or writes ships behind a switch or setting whose default keeps today's behaviour; the caveat of [#1107](https://github.com/marinoscar/Knecta/issues/1107) changes no prompt and has no switch.

| Limit: what a person does, and what happens | Cause | Plan |
|---|---|---|
| 1. Sets a filter ("only the West region"), asks something unrelated, then returns: the filter is not carried forward | A filter lives in each turn's summary and carries only while each follow-up carries it | Accepted, not planned: the person restates the filter, as in the other data agents read. [#1108](https://github.com/marinoscar/Knecta/issues/1108), on hold, would let them return to the earlier turn instead |
| 2. Says "go back to the monthly breakdown" some questions later: the agent has to rebuild it from the words | `followUpOf` accepts only `'previous'` (`nodes/planner.node.ts`, `nodes/router.node.ts`) | On hold: [#1108](https://github.com/marinoscar/Knecta/issues/1108) |
| 3. Asks "why is the third one so low?": it works only if the name is in the message text that is kept (500 characters) | A turn summary holds no result row | On hold: [#1109](https://github.com/marinoscar/Knecta/issues/1109): a design and an owner decision, nothing built |
| 4. Answers two clarifications, then asks a follow-up: the first messages are close to leaving the history | The history is cut to 10 messages before the token budget is applied; one clarified question takes four | Built in [#1107](https://github.com/marinoscar/Knecta/issues/1107): the number of messages read is `dataAgent.conversation.historyMessages` (default still 10; raise it to read more) |
| 5. Keeps a session going past five or six questions: early framing disappears with no sign | Dropped content leaves nothing behind and the answer has no caveat | Built in [#1107](https://github.com/marinoscar/Knecta/issues/1107): the answer says so. Keeping older turns in short form stays deferred, with no issue |
| 6. Asks a Deep research follow-up to a Standard answer: the investigation gets the text, not the structured previous turn | Sub-runs get `previousTurn: null` (not traced end to end) | On hold: [#1105](https://github.com/marinoscar/Knecta/issues/1105) |
| 7. Asks a follow-up such as "now by region": it is grounded on the words typed, not on the whole question | Grounding searches on the message as typed; only the previous datasets keep a follow-up on its tables | On hold: [#1105](https://github.com/marinoscar/Knecta/issues/1105): one consolidated question, built in code, stated in the answer |

Longer follow-up chains for the benchmark, [#1104](https://github.com/marinoscar/Knecta/issues/1104), were built first. [#1110](https://github.com/marinoscar/Knecta/issues/1110), which proves the conversation context end to end and updates these documents, is on hold.

### References

1. "LLMs Get Lost In Multi-Turn Conversation", arXiv:2505.06120.
2. "Intent Mismatch Causes LLMs to Get Lost in Multi-Turn Conversation", arXiv:2602.07338.
3. "FronTalk: Benchmarking Front-End Development as Conversational Code Generation with Multi-Modal Feedback", arXiv:2601.04203.
4. "How Fast Do Agents Rot? An Empirical Study of Long-Horizon Degradation in LLM Agents for Production Decision-Making", arXiv:2609.01660.
5. "Beyond Compaction: Structured Context Eviction for Long-Horizon Agents", arXiv:2606.11213.
6. "Tracking Interaction States for Multi-Turn Text-to-SQL Semantic Parsing", arXiv:2012.04995.
7. arXiv:2612.20375, studied in [agentic-data-systems-2026-12.md](../research/agentic-data-systems-2026-12.md).
8. "BIRD-INTERACT: Re-imagining Text-to-SQL Evaluation via Lens of Dynamic Interactions", arXiv:2510.05318.
9. A 2025 study of full history against question rewriting on the CoSQL benchmark, Future Internet 17(11), 527.
10. A 2025 industry study of accuracy against input length.
11. Published engineering guidance on context engineering for agents.

---

## 10. Clarification and preferences

### Clarification

Before running queries, the Planner may decide the question is critically ambiguous and ask. It returns `shouldClarify: true` and up to 3 `clarificationQuestions`, each `{ question, assumption }`. It should ask only when the ambiguity changes which datasets, metrics or interpretation the answer uses and cannot be resolved from the conversation, the schemas or the user's preferences. Reasonable defaults ("top customers": by revenue, last 12 months) are applied without asking.

1. The graph ends after the Planner. `executeAgent` stores the assistant message with status `clarification_needed` and the questions in `metadata.clarificationQuestions`, and emits `clarification_requested` followed by `message_complete`.
2. The web UI shows a `ClarificationCard`. The user either answers (a new message with the original question, then `Clarification:` and the answers) or proceeds with the assumptions (the original question, then `Proceed with these assumptions:` and the assumptions). A message holds one marker, however many rounds came before. The user can also type a reply in the chat box, with no marker.
   Two guards also ask, with a question built in code: competing measures and ambiguous date (section 2, #853). They run on the Router's query or on the Planner's plan, ask at most one question each, come before the model's own questions, and the total stays at 3. In round 3 they state an assumption instead.
3. A question has at most 3 clarification rounds in a row: at round 3 the Planner is forced to proceed even if it would ask again. An answer ends the chain, and the next question starts at 0.

**The question of a reply (#850).** A reply such as "ship date" or "Use your assumptions." means nothing on its own, so `executeAgent` resolves the question once, in code (`resolveQuestion`, `agent/conversation/resolve-question.ts`, no model call), for both modes. Grounding, the graph (`userQuestion`) and the Deep research run all work on the result.

- **What is a reply.** The message right after a clarification. So is the same reply sent again after its answer failed (failed answers are not in the history), and a message with a marker that repeats an earlier reply ("Investigate further"). A message that follows an answer, or a new question after a failure, is not a reply and is used unchanged.
- **The original question** is the user message before the first clarification of the chain, without the markers that older chats nested in it.
- **The resolved question** is the original question, then one paragraph per round: `Clarification: <answer>`, or `Assumptions to use: <assumptions>` when the user proceeded. A reply that names a reading by its position ("the second") becomes `Clarification: <label>: <interpretation>` (#961). The replies of earlier rounds are kept.
- **Proceeding.** Besides the button, a short reply with no content of its own proceeds with the assumptions: "use your assumptions", "go ahead", "your call", "yes", "usa tus supuestos", "adelante" (the list is `PROCEED_PHRASES` and `AGREEMENT` in `utils/clarification-preferences.ts`). "Yes, the ship date" and one line per question are answers. A bare agreement ("yes", "sí", "ok") proceeds only when no pending question can be answered yes or no; otherwise ("Should cancelled orders be included?") it is the answer, because the assumption may be the opposite. The preference capture follows the same decision.
- **Readings (#961).** A Deep research clarification offers readings (`options`). Code matches the reply to one of them, and the run does not ask about the same readings again ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md) section 2, "A reply to a clarification"). Standard mode's questions have no options.
- **Stored.** `metadata.resolvedQuestion` is `{ isReply, rounds }`, never the text. `turnSummary.question` is the original question.

MCP `ask_question` starts a new chat for each call, so it never replies to a clarification: the client asks again with the full question.

### Preferences

Preferences are key and value pairs the Planner and Explainer prompts receive, so stated conventions ("default time window: last 12 months") stop triggering questions. They are stored in `data_agent_preferences` (`userId`, `ontologyId` nullable, `key`, `value`, `source` `manual`, `auto_captured` or `auto_assumed`; unique on `userId, ontologyId, key`). A global preference has `ontologyId` null; an ontology-scoped one overrides a global one with the same key (`getEffectivePreferences`).

When the user replies to a clarification, the agent can save what they decided. Capture happens only on the turn that replies to the clarification, that is, when the assistant message immediately before the user's message has status `clarification_needed`; later turns never re-capture. The value is the user's answer, parsed from the reply: the text after the last `Clarification:` marker, or the whole message when the user types a free reply. With several questions, numbered answers (`1. x`, `2) y`) or one line per question map to the questions in order; otherwise every question gets the whole answer. Such preferences have `source: 'auto_captured'`. A question that offers readings (`options`, a Deep research clarification) is never saved as a preference, whether the user answered it or proceeded (#961): its reply settles one question only. If the user clicks "Proceed with these assumptions" or types a reply that only proceeds, each question's stated assumption is stored with `source: 'auto_assumed'`, so the UI can tell an answer from a default. The global preference `auto_capture_mode` decides:

| Value | Behaviour |
|---|---|
| `auto` (default) | Each clarification question is saved as an ontology-scoped preference (the **question text** is the key; the value is the **user's answer**, or the stated assumption with `source: 'auto_assumed'` when the user proceeded) and `preference_auto_saved` is emitted. A question that offers readings is not saved. Nothing is emitted when there is nothing to save. |
| `ask` | `preference_suggested` is emitted with the same keys, values and sources; the UI shows a banner with Save and Dismiss. |
| `off` | Nothing is saved. |

Deleting an ontology deletes its preferences (cascade). The endpoints are listed in [API.md](../API.md#data-agent): `GET`, `POST` (create or update by key), `PATCH /:id`, `DELETE /:id` and `DELETE` (clear all), under `/api/data-agent/preferences`, with `data_agent:read` or `data_agent:write`. Creating or changing a preference of one ontology also needs `use` on it ([section 14](#access-to-the-ontology-acc7)); listing and deleting your own do not.

---

## 11. Events and message metadata

### SSE events

`POST /api/data-agent/chats/:chatId/messages/:messageId/stream` runs the agent for a pending assistant message and streams `data: <json>` lines (`text/event-stream`, `X-Accel-Buffering: no`, a keep-alive comment every 30 seconds). The message is claimed atomically before the stream opens: a second request for the same message answers 409 `ANSWER_IN_PROGRESS` as JSON and does not run the agent ([Ending, stopping and catching up](#ending-stopping-and-catching-up-817)). "New" means added or first actually sent in Data Agent v2. A `deep_research` message (DA4.15) streams the research events and phases of [DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md) section 5 instead of the Planner to Explainer phases; `POST .../messages/:messageId/answer-now` stops it and the report is written from what it found.

| Event | Payload | Status |
|---|---|---|
| `message_start` | `startedAt` | kept |
| `discovery_start` | none | kept |
| `discovery_complete` | summary of the context pack: `embeddingDurationMs`, `vectorSearchDurationMs`, `yamlFetchDurationMs`, `matchedDatasets`, `datasetsWithYaml`, `preferencesLoaded`, `timings`, `retrieval`, `retrievalMode`, `packDatasets` (name, source, role, trimmed), `joinStatus`, `trimmed`, `warnings` | changed (v2 fields) |
| `phase_start` | `phase`, `description` | kept |
| `phase_artifact` | `phase`, `artifact` (plan, join plan, query specs, step results, verification report, explainer output) | kept |
| `phase_complete` | `phase` | kept |
| `step_start` | `stepId`, `description`, `strategy` | kept |
| `step_complete` | `stepId` | kept |
| `step_result` | `stepId`, `columns`, `rows` (at most 50), `rowCount`, `truncated`, `formats?` (NF.1: per column, by position, a number format or `null`; absent when no column has one; [NUMBER-FORMATS.md](NUMBER-FORMATS.md)) | new |
| `tool_start` | `phase`, `stepId`, `name` (`query_database`, `run_python`), `args`; a repaired query emits a second `tool_start` | kept |
| `tool_end` | as above plus `result`; `query_database` also `warehouse` (`validateMs`, `connectMs`, `executeMs`, `rows`, `truncated`, `reused`, `validateSkipped`, `repaired`), and (DA4.20) `queryId` and `executedQuery`, the `ExecutedQuery` record of the statement that answered the step, so the Insights panel fills live; charts emit `create_chart` | changed |
| `tool_error` | `name`, `error`, `warehouse` for queries; a `query_database` statement that reached the warehouse and failed also carries `queryId` and `executedQuery` (DA4.20) | changed |
| `join_check_failed` | `phase: 'sql_builder'`, `attempt` (1 or 2), `violations[]` | new |
| `simple_check_failed` | `phase: 'validate'`, `attempt` (1 or 2), `violations[]` | new |
| `route_escalated` | `phase` (`router` or `validate`), `reason` | new |
| `llm_call_start` | `phase`, `callIndex`, `stepId`, `purpose`, `provider`, `model`, `reasoningEffort` (when sent), `structuredOutput`, `streaming` (streamed calls), `promptSummary` | changed (model, effort) |
| `llm_call_end` | `phase`, `callIndex`, `durationMs`, `promptTokens`, `completionTokens`, `totalTokens`, `responsePreview`, `toolCallCount`, `timeToFirstTokenMs` (streamed calls), or `error` | changed |
| `token_update` | `phase`, `tokensUsed` (`prompt`, `completion`, `total`) | kept |
| `message_chunk` | `content`: a delta of the answer | new (declared before, never sent) |
| `text` | `content`: the full answer; replaces the chunks | kept |
| `clarification_requested` | `questions[]` | kept |
| `preference_suggested` | `suggestions[]` (`key`, `value`, `source`, `question`) | kept |
| `preference_auto_saved` | `preferences[]` (`key`, `value`, `source`) | changed |
| `message_complete` | `content`, `metadata` (with `evidence` and `guards` on a data answer, DA4.4), optional `status` (`clarification_needed`, or `cancelled` for a stopped answer) | kept |
| `message_error` | `message`, optional `code` (`planning_failed`, `llm_timeout`, `chat_deleted`, `interrupted`; the last: [Interrupted answers](#interrupted-answers-819)) and, with `llm_timeout`, `phase`. `chat_deleted` (#744): the chat was deleted while the answer ran, nothing is written | changed (DA5.1) |
| `activity` | `phase`, `kind`, `detail`, `atMs`, `subQuestionId` (research sub-runs): what the agent is doing (below) | new (DA5.1) |

### Activity events (DA5.1, #471)

One event, `activity`, says what the agent is doing at every moment, so a long model call is never a silent spinner. It is `{ type: 'activity', phase, kind, detail, atMs, subQuestionId? }`; `atMs` counts from the start of the run. `kind` is a closed list (`ACTIVITY_KINDS`, `utils/activity.ts`) and `detail` holds names, counts, enum values and timings only, built in code:

| `kind` | `detail` | Emitted by |
|---|---|---|
| `context_read` | `followUp`, `turns` | agent service, after the conversation context |
| `datasets_found` | `count`, `names` (at most 4), `more` | agent service, after the context pack |
| `joins_resolved` | `count` (and `steps` from the grounding node) | agent service (pack relationships); grounding node (join tree edges of the plan's steps) |
| `examples_matched` | `count` | agent service (verified examples in the pack) |
| `llm_sent` | `callIndex`, `model`, `effort`, `promptTokens` (an estimate, characters / 4) | tracer, every model call |
| `llm_first_token` | `callIndex`, `waitedMs` | tracer, first streamed fragment |
| `llm_thinking` | `callIndex`, `text` (the latest 280 characters of the provider's reasoning summary) | tracer; only with `dataAgent.activity.reasoningSummary.enabled`; at most one per 500 ms per call |
| `llm_field` | `callIndex`, `field`, `summary` | tracer, once per completed top-level field of a structured reply |
| `llm_slow` | `callIndex`, `waitedMs` | tracer watchdog, after `slowCallSeconds` without a fragment, then again every period |
| `llm_retry` | `callIndex`, `attempt`, `maxAttempts`, `reason` (`timeout`, `total_timeout`, `degenerate_output`, `output_limit`, `error`, `invalid_output`) | tracer (all but `invalid_output`); Router, Planner, SQL Builder, research brief and reflection (`invalid_output`: the reply did not match its schema, so the step asks its second time; `callIndex` is the call that gave that reply) |
| `llm_timeout` | `callIndex`, `limitMs` (0 for `degenerate`), `kind` (`idle`, `total`, `degenerate`) | tracer, when it stopped the last attempt |

Deep research adds `concept_lookup`, `data_located`, `combine_started`, `corroboration_checked`, and for the investigation loop `retrieve_done`, `probe_done` and `submit_checked` ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md) section 5).

`llm_field.summary` is never a fragment of the reply: an enum value (`route`, `complexity`, `confidenceLevel`, `followUpOf`, `decision`, `shouldClarify`), dataset names (at most 4) with a count, a count for other lists, and SQL only as `{ lines }` (`summarizeField`). Free-text fields (`intent`, `reason`, descriptions) are not reported.

**Streamed structured calls.** `DataAgentTracer.traceStructuredStream` (used by the Router, Planner, SQL Builder, Validate repair, research scope brief and reflection) runs the same `withStructuredOutput(..., { includeRaw: true })` runnable with a callback that asks the chat model to stream inside `invoke`; the chunks are aggregated into the same final message, so `{ raw, parsed }` is what a plain `invoke` returns. A model that cannot stream answers through its normal call (trace `streamFallback: not_streamed`); a stream refused before its first fragment with a client error is replaced by one plain `invoke` (`stream_error`). The fallback is on the `llm_call_end` event and in the stored trace's `purpose` (`route [stream_fallback=not_streamed]`). No prompt, routing, grounding or verification changed.

**Switch.** `dataAgent.activity.enabled` (default on). Off: no `activity` event, no streamed structured call, no `metadata.activity`; the calls are made exactly as before.

**Stored.** A finished message stores the events in `metadata.activity` (at most 200, `llm_thinking` reduced to the last text per call), and a running one stores them so far ([Ending, stopping and catching up](#ending-stopping-and-catching-up-817)). [Trace retention](#retention) removes it together with the message's traces. Benchmark trial chats store none. The share view and the MCP `ask_question` result never include it.

**Never logged.** Thinking text, reasoning summaries and field values are never logged or audited; log lines hold ids, phase, kind, counts and timings.

### Model call time limit (DA5.1)

The tracer stops an attempt of a Data Agent model call in three cases (DA6.2, #846):

| `kind` | Stopped when | Setting (0 = off) | `llm_retry` reason | Message |
|---|---|---|---|---|
| `idle` | nothing arrived for this long: since the last fragment, or since the start | `callTimeoutSeconds` (120) | `timeout` | "The model did not reply within 120 s while understanding the question." |
| `total` | the attempt took this long in all; a fragment does not start it again | `callMaxSeconds` (300) | `total_timeout` | "The model did not finish its reply within 300 s while understanding the question." |
| `degenerate` | the streamed reply holds this many blank characters (spaces, tabs, line breaks) in a row | `degenerateOutputChars` (4000) | `degenerate_output` | "The model stopped making progress while understanding the question: its reply went on with blank text only." |

The third is a reply that fills a structured answer with line breaks until the output limit: it keeps sending, so the idle limit never ends it. A call that is not streamed (`dataAgent.activity.enabled` off, or a model that cannot stream) shows its text only at the end, so its silence is its whole duration and only the two time limits apply; reasoning text is not counted as blank.

A stop aborts the provider request: every call site passes the tracer's signal on. The provider clients also get a time limit (`callTimeoutSeconds`, or `callMaxSeconds` when that is 0) and no retries of their own; the tracer retries instead, with the same total attempts (`1 + LLM_MAX_RETRIES`) and the same rule of what is worth a retry, and announces each with `llm_retry` and its reason. A streamed text is not asked for again once part of it was sent. `callMaxSeconds` limits one attempt, not the retries together. When the last attempt is stopped the tracer emits `llm_timeout`, and:

- **Standard:** the message fails with the text above (the step named after the phase), `message_error` with `code: 'llm_timeout'` and `phase`, and metadata `error: 'llm_timeout'`, `reason: 'llm_timeout'`, `failedPhase` and, for a time limit, `limitSeconds`.
- **Deep research sub-question:** that sub-question ends `not_answerable` with reason `llm_timeout` and a caveat; the run goes on. A time-out in the scope, reflection or report fails the message as in Standard.

A call made after such a stop in the same scope (the run, or the sub-question) fails at once, and a node that asks a second time after an unusable reply does not do so after a stop, so its own error handling cannot hide it.

**Tokens of a stopped call.** The provider reports usage at the end of a reply, so a stopped attempt has none. The tracer takes what the fragments reported or, when more text arrived than that, one token per 4 characters of the reply, and marks the trace `tokensEstimated` (`tokens=estimated` in the stored row's `purpose`). The tokens of a trace are those of all its attempts, and they are kept on a failed call too, so the cost of an answer and `dataAgent.research.budgetUsd` count them.

### Output-token limit (DA6.1)

Every Data Agent model call has a maximum number of output tokens, `dataAgent.llm.maxOutputTokens` (16,000; 0 = none; otherwise 1,000-128,000), sent with the request, so a reply that degenerates stops there and not at the provider's maximum. Reasoning tokens count as output tokens. The setting is the same for every phase of a run; a step on a model that allows less, or with a small stated context window, asks for less (#1455). What each provider is sent is in [LLM-PROVIDERS.md](LLM-PROVIDERS.md#output-token-limit-da61).

- **Recorded.** `outputLimitReached` (`apps/api/src/llm/output-limit.ts`) reads the reason the provider gives for the end of the reply. `DataAgentTracer` sets `outputLimit: true` on the collected trace of a cut reply. The mark is not on the stored trace row.
- **A cut structured reply is asked for once more** (DA6.2, #846), whatever `LLM_MAX_RETRIES` is, with `llm_retry` reason `output_limit`: part of a structured reply is never used. Cut again, the call fails with "The model's reply was cut at the output limit while ...", and the step does what it does for any failed call, without asking again (the Router escalates to the Planner). A cut text is used, with the caveat below.
- **Cut replies of the Responses API** (#1562). A cut reply is marked whether it is streamed or not, also a structured one, and ends like any other cut reply. A failed or broken-off one is an error ([LLM-PROVIDERS.md](LLM-PROVIDERS.md#the-api-openai-is-called-through-1562)).
- **Shown.** When the shown text of an answer (Explainer or Deep research report, a rewrite and outside context included) was cut, the message has the caveat "The answer was cut at the output limit." (`outputLimitCaveats`, `utils/result-caveats.ts`). A text replaced by the result rows does not.

### Interrupted answers (#819)

The process that writes an answer (web stream, MCP `ask_question`, benchmark trial) renews `data_chat_messages.heartbeat_at` every 5 s and sets `heartbeat_fast` (#1405), both in the database's time. Every API process sweeps the answers at start-up and every 5 s and ends a `generating` message as `failed`:

- `interrupted`: marked `heartbeat_fast` and without a heartbeat for 20 s, so the answer of a process that died shows as interrupted within 30 s. A living process that stalls (a busy event loop, an unreachable database) for up to about 15 s loses nothing. A row without the mark (claimed and not yet started, or written by an earlier version, which may run beside this one during an update) ends after 2 minutes; one with no heartbeat at all, 60 minutes after its creation.
- `abandoned`: no stream request claimed it within 10 minutes (not benchmark trials).

The content is the sentence for the code, and the metadata holds `error` (the code) and `mode` when the message had one. On SIGTERM or SIGINT a process ends its own answers as `interrupted` at once, unless `SHUTDOWN_DRAIN_SECONDS` is above 0: then it first finishes them, web stream and MCP `ask_question`, both modes, those started while it waits included, and ends as `interrupted` only what still runs at the limit (benchmark trials are not waited for; `docs/ARCHITECTURE.md`, "Restart and shutdown"). A maintenance command, which has no server, sweeps nothing. An answer that has ended is not overwritten: a worker that was only slow stores nothing, and its open stream sends `message_error` with `code: 'interrupted'`. Each one is audited as `data_agent.answer_interrupted` with no actor (`messageId`, `chatId`, `ontologyId`, `code`), not for benchmark trials. The user asks again; the work is not resumed.

### Ending, stopping and catching up (#817)

**Every request ends its message.** The stream route claims the message first. From there, a run that cannot store its own end leaves it `failed`, with the sentence for the code as content and `metadata.error`: `no_user_message` (the chat holds no question), `provider_not_available` (the model went off just before the run started, or an older chat names a provider that is off; another model is never used in its place, #1393) or `setup_failed` (anything else, such as an ontology that is not ready). At the daily token cap of the person the route answers 429 `TOKEN_BUDGET_EXCEEDED` before the stream opens and the message ends `budget_exceeded`; an answer that has started is not checked again ([AI-USAGE.md](AI-USAGE.md#daily-caps)). Without access to the ontology the route answers 403 `ONTOLOGY_ACCESS_REMOVED` before the stream opens, and the message ends `ontology_access_removed`. A switched-off ontology is refused with 409 `ONTOLOGY_NOT_AVAILABLE` before the stream opens, and the message ends `setup_failed`. The order is access, switch, budget. A message that has ended is never overwritten. An unknown chat, or another user's, is 404.

**Stop.** `POST /api/data-agent/chats/:chatId/messages/:messageId/stop` (`data_agent:write`, chat owner) answers 202 `{ status: 'stopping' }`, or 409 `ANSWER_NOT_RUNNING` when the answer has ended, is not of this chat or is a benchmark trial. It is audited `data_agent.answer_stopped` (ids only). Code: `answer-end.ts`, `LiveAnswersService`, `AnswerRun` in `agent.service.ts`.

- The request is stored in `data_chat_messages.stop_requested_at`, because another API process may write the answer. The process that received it aborts its own run at once; the writer otherwise looks every 2 s. A message no stream request has claimed ends `cancelled` at once and still writes `data_agent.answer_completed` (`stopped`, 0 LLM calls, no duration). The "Answer now" request of a Deep research answer (`answer_now_requested_at`) is read by the same check ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#research-graph-as-built-348)).
- The run's abort signal ends the model call under way, refuses every later model call and discovery-service call (so no further warehouse statement starts), and stops waiting for the grounding and the graph. A statement already running on the warehouse is not cancelled. In Deep research the same signal also ends the research loop.
- The message ends `cancelled` with the text written so far, `tokensUsed`, `durationMs`, `startedAt`, `llmCallCount`, `activity`, `diagnostics` (and `mode` for Deep research); the traces of its calls are stored. It has no plan, step results, evidence, executed queries or research report. The stream sends `message_complete` with `status: 'cancelled'`; other events of a step still under way are dropped.
- A stop that arrives during the final write is too late: the answer ends `complete`.
- A `cancelled` message is not context for a follow-up question (only `complete` answers are). Its outcome is `stopped` in the answer audit, the diagnostics and `lastAnswer`. The MCP `ask_question` tool returns the error `stopped` ([MCP.md](MCP.md#ask_question)).

**Progress for a reader without the stream.** While an answer runs with `dataAgent.activity.enabled`, `metadata.activity` is written when the phase changes, at most once a second (`activity-progress.ts`); benchmark trials store none. It adds no question text, SQL or value to what a finished answer stores. A write that fails is left out.

**The web chat** (`useDataChat`) keeps its state per chat, so one chat can be read or asked while another is answered. It reads `GET /chats/:id` every 3 s (`usePolling`) until the message is no longer `generating`, instead of showing an error, when:

- the stream request gets no answer, the stream breaks off or ends without `message_complete` or `message_error`, or the request answers 409 `ANSWER_IN_PROGRESS`. A `ConnectionNotice` shows at once between the messages and the question box, outside the scrolling thread. When the request got no answer and the message is still unclaimed, the request is sent again;
- a chat whose last message is `generating` is opened (a reload, or another tab). The activity line shows from the stored `metadata.activity`; the notice shows only after 3 failed reads in a row.

Stop calls the stop route, then closes the stream. If the stop fails and the answer is still running, the chat goes on following it and says so.

**Not covered.** The stream cannot be resumed. A Deep research answer opened after a reload shows only its activity line until it ends: no brief, findings or run panel. Answer text is not stored while it is written, so a reader without the stream sees none of it until the end.

Phases are `router`, `validate`, `planner`, `grounding`, `sql_builder`, `executor`, `verifier`, `explainer`. **`navigator`** is a phase name the web UI and stored traces still understand so that messages written before Data Agent v2 display; the agent never emits it. The MCP `ask_question` tool consumes the same events: it sends a progress notification on each `phase_start` and maps `message_error` with `code: 'planning_failed'` to an error.

### Message metadata

`message_complete.metadata` is what is stored in `data_chat_messages.metadata`.

| Field | Content | Status |
|---|---|---|
| `toolCalls` | `query_database`, `run_python`, `create_chart` and `reconcile_query` calls with arguments and a short result | kept |
| `tokensUsed` | summed `prompt`, `completion`, `total` | kept |
| `datasetsUsed` | names of the datasets in the context pack | kept |
| `plan` | `PlanArtifact` (complexity, which may be `information` with no steps, intent, metrics, dimensions, time window, filters, grain, steps with `chartType`, ambiguities, clarification fields, `followUpOf`) | kept |
| `joinPlan` | `JoinPlanArtifact` version 2: `steps` (grounded steps: status, tree or alternatives, warnings, `relationshipsUsed`), `warnings`, `timings`; older messages have the earlier shape (`relevantDatasets`, `joinPaths`) | changed |
| `stepResults` | per step: `sqlResult` (row count, columns, the first 100 rows as text, `rows`: the same 100 rows as JSON-safe cells (DA4.21), `rowCap`, `truncated`), `columns` (DA4.21: `[{ name, label, type, format? }]`, label from the pack's field labels; `format` (NF.1) says how a numeric column is shown, [NUMBER-FORMATS.md](NUMBER-FORMATS.md)), `pythonResult`, `chartSpec` (with `alternatives`, DA4.21), `chartCaveats`, `error`, `repaired`, `originalSql`, `repairedSql`, `reconcile`, `emptyResultProbe` (`filters`, `unmatched`, `repaired`, `outcome` genuine_empty, repaired, unmatched or inconclusive, `unparsed`, `overCap`, `probeErrors`, `changes`, `probeMs`), `repairSuggestions`, `stepValues` (#558: `stepId`, `column`, `count` of each filled token, no values), `executedAt`, `metricRepair` (DA4.4), `queryId` (DA4.20: the step's `answer` entry in `executedQueries`) | changed |
| `periodCoverage` | `overlap` (`full`, `partial`, `none`, `inconclusive`), `filters[]` (`dataset`, `field`, `requested` `{ from, to }`, `covered` `{ min, max }`, `overlap`, optional `reason`, `readOn`, `subQuestionId` and `assumed` (#962)), optional `reason` ([period coverage](#period-coverage-855)); the same on each step it was read from. Absent when no query has a period or the guard is off; removed from shared step results | new |
| `dataGaps` | `[{ kind, name, displayName, definition }]` (`displayName` "Supplier · Risk level" for an attribute, the sentence "Supplier holds Contract" for a link): the business attributes and links the question needed that have no data; written just after the answer is stored, absent when there are none ([partial answers](#partial-answers-and-data-gaps)) | new |
| `partialGaps` | the same items with `leftOut` (`column`, `filter`) and `notShown: true` for a filter that the question also asked to see: what a partial answer left out; only with `partialAnswer.mode` `on` | new |
| `executedQueries` | every statement that ran for the answer, in run order (DA4.20; below). Absent on older messages and on answers that ran no query | new |
| `verificationReport` | `status` (`passed`, `failed`, `skipped`, `inconclusive`), `passed`, `checks[]` (code checks add `outcome`, `stepId`, `source`) | changed (`status`, code checks) |
| `fanOut` | per SQL step: `stepId`, `classification`, `measureDatasets`, `reasons` | new |
| `routing` | the tier, route, escalation and repairs (section 2); absent on older messages. Adds `conceptCoverage`, `ambiguousDate`, `competingMeasures`, `repairSuggestions` and the `information` route and tier | changed |
| `requirements` | `extracted`, `dropped`, `checked[]` (`kind`, `phrase`, `outcome`), `sentBack`; only with `requirementsCheck` on, absent on clarification and planning failures (section 7) | new |
| `answerCheck` | `outcome` (`ok`, `rewritten`, `fallback`, `not_applicable`), `cited`, `supported`; only with `answerNumbers` on, absent on conversational and cannot-answer messages. Logged as `answer_check outcome=... cited=... supported=... messageId=...` | new |
| `caveats` | the limitations the answer must state (section 8) | new |
| `evidence` | the evidence receipt (section 8, DA4.4): concepts, path, mappings, metrics with usage and fingerprint, datasets, columns, joins with their relationship, filters with `resolvedFrom`, time window, grain, queries, verified query, checks, caveats, `source`; data answers only, absent on conversational, information, clarification and cannot-answer messages | new |
| `guards` | `metricConformance`: `checked`, `verbatim`, `adapted[]`, optional `reason` and `repairRequested[]` (section 8); only with the guard on and on data answers. `sourceChanges`: `checked`, `matched[]` (element names), `findingCodes[]`, `runId`, `ageHours`, optional `reason` (section 1); only with that guard on, on answers that needed data, Deep research included. `datasetsOnly`: `checked` (false when a statement was checked by name only), `statements`, `refusedStatements`, `refused[]` (relation names, at most 20), `inconclusive`; only with that guard on and a statement to check, both modes, absent for a model with a query dataset (section 20) | new |
| `followUps` | at most 3 `{ text, kind }` (`drill`, `compare`, `detail`) built in code from the evidence and the context pack (section 8, DA4.22); data answers only, absent when none can be built or `dataAgent.suggestions.enabled` is off | new |
| `dataLineage` | datasets, joins, time window, filters, grain, row count | kept |
| `sourcesUsed`, `crossSource` | the connections the statements ran on; only for a model with several ([section 18](#18-answers-across-connections)) | new |
| `cannotAnswer` | `reason`, `detail`, missing datasets or joins, `missingConcepts`, available datasets, `changedElements` (reason `source_changed`), `unmatched` (reason `no_matching_data`: the missing concepts could not be matched to the data; only with `partialAnswer.mode` `on`), `queriesRan` (refused after a query; only in that mode); `read_only` for a request to change data | changed |
| `revisionsUsed`, `durationMs`, `startedAt`, `llmCallCount` | counters | kept |
| `answerModel` | `{ id, name, provider }`: the model the answer ran on, by its display names then ([provider and model selection](#provider-and-model-selection), #1388) | new |
| `modelNotice` | `{ code: 'model_unavailable', from, to }`: the model the question would have run on is no longer there for the person, and which one took its place, by display names ([provider and model selection](#provider-and-model-selection), #1393). Also on an answer that has not started; absent when nothing was replaced | new |
| `today` | `{ day, source }`: the day relative periods were counted from, and `profile` (the asker's saved time zone) or `utc`; never the zone's name ([period coverage](#period-coverage-855), #1160) | new |
| `discovery` | the `discovery_complete` summary, plus `decisions` ([Grounding decisions](#grounding-decisions-543)), which `discovery_complete` does not carry; absent on older messages | changed |
| `verifiedQueryUsed`, `verifiedExamples` | verified query shown in the answer; ids and scores offered | new |
| `turnSummary` | structured summary for follow-ups (section 9) | new |
| `clarificationQuestions` | on a `clarification_needed` message | kept |
| `resolvedQuestion` | `isReply`, `rounds`: whether the message replied to a clarification, and the rounds of its chain; never the text (section 10, #850) | new |
| `conversation` | `read`, `dataTurns`, `droppedMessages`, `droppedTurns`, `olderMessages`: counts only, on a `complete` message only when part of the conversation was not used, with its caveat in `caveats` (section 9, #1107) | new |
| `webSearch` | `{ code }`, `web_search_unsupported` or `web_search_refused`: only when web search was on and the answer had none ([Web search](#web-search)) | new |
| `error` | `no_datasets`, `planning_failed`, `llm_timeout`, `interrupted`, `abandoned`, `setup_failed`, `budget_exceeded`, `provider_not_available`, `no_user_message` on failed messages | changed |
| `reason`, `failedPhase`, `limitSeconds` | on an `llm_timeout` message: `llm_timeout`, the phase of the call and the time limit (DA5.1; no `limitSeconds` when the model stopped making progress) | new |
| `activity` | the answer's `activity` events (at most 200, `llm_thinking` reduced to the last text per call); not on benchmark trials, never in a share or MCP answer (DA5.1) | new |
| `diagnostics` | the run context (with the semantic model and ontology `versions`, #543) and derived signals ([section 17](#17-diagnostics), DIAG.1); benchmark trials too; never in a share or MCP answer | new |

From the message metadata, the public share view strips ids, tool calls, token usage (`tokensUsed`) and discovery internals and keeps `answerModel` as `{ name }`, `plan`, `stepResults`, `verificationReport`, `dataLineage`, a reduced `joinPlan` (dataset names and descriptions and `joinPaths`), `cannotAnswer`, `dataGaps` of a refusal only, `partialGaps`, `businessOnly` (`agent/partial-answer/shared-gaps.ts`), `caveats`, `durationMs`, `revisionsUsed`, `evidence` without ids, timings or names (`shareEvidence`: no `queries[].queryId` or `executedAt`, and `verifiedQuery` reduced to `question` and `verifiedAt`) and `executedQueries` reduced to `sql`, `kind`, `origin`, `rowCount`, plus `purpose`, `runnableOnSource` and `standaloneSql` so a combine statement can still be copied, and `queryDatasets` (names only) so it can say why a statement does not run on its own (`shareExecutedQueries`: no ids, step or finding links, timings, dialect or error). The grounding decisions and versions are never in it. Beside the metadata, each entry of a message's `traces` holds only the fields listed in [Chat sharing](#chat-sharing).

### Executed queries (DA4.20, #353)

`metadata.executedQueries` is the one source of truth for the SQL a user sees and copies: the statements that ran, in run order, each with the text sent to the engine after any repair (for a statement over a query dataset, without the dataset's query: [section 19](#19-query-datasets)). The SQL Queries section of the Insights panel, the evidence receipt's `queries[].queryId` and the research report link to these entries; none keeps a second copy of the SQL. Types in `agent/executed-queries/types.ts` (web mirror `ExecutedQuery` in `apps/web/src/types/index.ts`).

```ts
interface ExecutedQuery {
  id: string;                                  // q1, q2, ... unique within the message
  stepId: number | null; subQuestionId: string | null; findingId: string | null;
  kind: 'answer' | 'reconcile' | 'probe' | 'corroboration' | 'combine' | 'exploration';
  origin: 'model' | 'compiled' | 'repaired' | 'code';
  engine: 'warehouse' | 'duckdb';
  dialect: string;                             // connection type (`postgresql`, ...); `duckdb` for file sources and DuckDB
  sql: string;                                 // the text sent to the engine, after any repair; with `queryDatasets`, without their CTEs (section 19)
  purpose?: string;                            // `exploration` only: what the probe looked at, in the model's words
  queryDatasets?: string[];                    // query datasets the statement names (section 19)
  runnableOnSource: boolean;                   // false for a DuckDB combine over finding tables and for a statement with `queryDatasets`
  standaloneSql?: string;                      // combine only, see below
  rowCount: number | null; truncated: boolean; // rowCount null when the statement failed
  durationMs: number;                          // execution time; the dry run is not counted
  executedAt: string;
  error?: string;                              // the engine error of a statement that ran and failed
}
```

- **How it is written.** `runValidatedQuery` takes an `onExecuted` callback, called once when the statement is sent for execution (after it ran or failed), with the text that ran. A statement stopped at its dry run never ran and is not listed. Every caller that runs a statement for an answer passes `ExecutedQueryRecorder.hook(...)` (`agent/executed-queries/recorder.ts`): the Executor's step query (`answer`), the fan-out reconcile query (`reconcile`), and the empty-result probe's probe and evidence queries (`probe`, origin `code`) and its literal repair (origin `repaired`). The record never changes the query's outcome, and nothing in it is logged.
- **Origin.** `model` for text the model wrote; `repaired` when the one repair (dry-run failure or metric conformance) or the empty-result literal repair changed it, or code changed a model-written reconcile query's literals to follow that repair; `code` for statements built in code (probes, later corroboration totals). `compiled` is accepted for a later SQL compiler; nothing produces it yet.
- **Kind.** `answer` and `combine` make the answer; `reconcile`, `probe` and `corroboration` support it. `exploration` is a probe of the investigation loop of Deep research, no part of the answer ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#11-investigation-loop-epic-844), #859), with the probe's `purpose`. When the empty-result probe repairs a step, the repaired statement becomes the step's `answer` and the first, empty statement becomes a supporting `probe`. `StepResult.queryId` names the step's `answer` entry.
- **Revisions.** A failed verification re-runs the Executor; the list then holds the statements of the attempt the answer comes from (the state field is replaced). Ids keep counting across attempts, so an id streamed live is never reused within the answer.
- **Combine and `standaloneSql`.** A DuckDB combine (#345) reads temporary `finding_<id>` tables and has `engine: 'duckdb'`, `runnableOnSource: false`. `attachStandaloneSql` (`agent/executed-queries/standalone-sql.ts`) builds one statement the user can run on the warehouse: the dependencies' SQL as CTEs named `finding_<id>`, then the combine statement (its own `WITH` merged into the same clause). It is built only when every dependency ran on the run's warehouse (same dialect, `runnableOnSource`), succeeded and was not truncated (a truncated finding table holds only the capped rows), the combine reads only dependency tables and is not recursive, the source is not a file source, and, on SQL Server, no dependency has its own `WITH` or an `ORDER BY`. It is kept only when a dry run on the warehouse passes (`warehouseDryRun`: the read-only validator and the driver's dry run, never an execution; a skipped dry run does not count). Otherwise `standaloneSql` is absent and the panel says: "This step ran on combined results. Run the queries above first; it cannot run on your database as one statement." The builder is pure and is called by the combine stage of #345.
- **Older messages** have no `executedQueries`: the panel falls back to the trace parser, unchanged, and the evidence receipt keeps `step-<stepId>` ids.

Tests: `agent/executed-queries/__tests__/` (the Standard answer, repair, reconcile, failed and stopped statements, ids across revisions, the evidence link, the share view; the builder and the same rows on the DuckDB copy of the fixture), the empty-result probe spec (supporting probes and the repaired answer), and `test/standalone-sql.pg.integration.spec.ts` (opt-in `STANDALONE_SQL_IT=1`: the standalone statement returns the combine's rows on the PostgreSQL fixture warehouse).

---

## 12. Models and reasoning effort per phase

Each phase calls its own model with its own reasoning effort. They come from the registered model of the answer and its settings per step; the effort and temperature a step leaves out, and everything when no registered model answers, from `agentConfigs.dataAgent[provider].phases[phase]`, `{ model?, reasoningLevel?, temperature? }` (see [SETTINGS.md](SETTINGS.md#per-phase-model-and-effort-phases-da29) and [LLM-PROVIDERS.md](LLM-PROVIDERS.md)). `LlmService.getPhaseModels` builds one model per phase and the graph's `resolveGraphModels` hands them to the nodes.

| Phase key | Used by | Default effort |
|---|---|---|
| `router` | the router, and the Validate node's repair call (traces of phase `validate` map to `repair`) | lowest |
| `planner` | Planner | the provider's `reasoningLevel`, else `medium` on OpenAI |
| `sql` | SQL Builder, and the Executor's Python generation | the provider's, else `medium` on OpenAI |
| `repair` | the Executor's SQL repair and the simple-tier repair in Validate | lowest |
| `verifier` | Verifier's code generation | low |
| `explainer` | Explainer | lowest |
| `chart` | nothing: no call uses it any more | lowest |
| `research_scope` | the scope stage of Deep research | the planner's |
| `research_reflect` | the reflection step of Deep research | low |
| `research_investigate` | the investigation loop of Deep research, only with `dataAgent.research.investigation.mode` `tools` (#859; the default since #970) | the provider's, else `medium` on OpenAI |

- A phase with no entry, or a field left out, uses the provider-level value; with none, the code default above applies. "Lowest" and "low" are mapped to the provider's own values through the capability table `llm/model-capabilities.ts`, checked against OpenAI's documentation on 2026-12-13. The effort is always sent explicitly to OpenAI; the default of a model is never relied on.
- On Anthropic, what is sent depends on the model ([LLM-PROVIDERS.md](LLM-PROVIDERS.md#anthropic)): thinking is off where the model allows it and no level is set, and a model that cannot switch it off gets effort `low` for the quick steps. Structured steps lose a configured level only on models without structured outputs.
- Each trace records the model, temperature and effort actually sent (`phaseForTrace` maps a trace's phase and purpose to a phase key: `sql_repair*` and the `validate` phase to `repair`, the `router` phase to `router`, other Executor calls to `sql`), so the Insights panel and the benchmark show what ran.

---

## 13. Tracing, token tracking and the Insights panel

### Tracing

Every LLM call goes through `DataAgentTracer` (`utils/data-agent-tracer.ts`): `trace` for ordinary calls, `traceStructuredStream` for structured calls (DA5.1, section 11) and `traceStream` for the streamed Explainer call. Each call emits `llm_call_start` and `llm_call_end` events and is collected in memory. When the run ends, the traces are written to `llm_traces` (`DataAgentService.persistTraces`, not on the response's critical path). The table keeps, per call: `phase`, `callIndex`, `stepId`, `purpose`, `provider`, `model`, `temperature`, `reasoningEffort`, `structuredOutput`, the full prompt messages, the response, tool calls, token counts, `startedAt`, `completedAt`, `durationMs`, `timeToFirstTokenMs` (streamed calls), `error` and `reasoningSummary` (DA5.1: the provider's reasoning summary, only with `dataAgent.activity.reasoningSummary.enabled`; never logged, not in a share). A streaming fallback and a call that needed more than one request are noted in `purpose` (`[stream_fallback=…]`, `[attempts=N]`). Rows cascade with their message. Rows of Data Agent messages are also deleted after the retention period ([Retention](#retention), section 17). `GET /api/data-agent/chats/:chatId/messages/:messageId/traces` returns them to the chat's owner ([API.md](../API.md#data-agent)).

Purposes in use: `plan_generation`, `plan_generation_retry`, `query_generation`, `query_generation_retry`, `query_generation_join_check_retry`, `sql_repair_step_N`, `python_gen_step_N`, `verification_code`, `narrative`, `conversational_narrative`.

Prompts in traces contain what the model saw, including schema text and value-index values: treat traces as sensitive ([SECURITY-ARCHITECTURE.md](../SECURITY-ARCHITECTURE.md)).

### Token tracking

`token-tracker.ts` reads token counts from an LLM response (OpenAI `response_metadata.usage` and Anthropic `usage_metadata`) and sums them. The graph state's `tokensUsed` accumulates across nodes; each node emits `token_update` after its calls, and the final total is `metadata.tokensUsed`. The grounding phase makes no LLM call and reports zero tokens. The embedding call is not counted.

### The Insights panel

`AgentInsightsPanel` (web) shows, live while streaming and from stored metadata afterwards, in this order (DA4.23, #357):

1. Summary tiles: duration, queries run (the entries of the SQL queries section), input, output and total tokens, then the model when the traces name it.
2. **SQL queries** (DA4.20, below).
3. **Data used**: the datasets, the joins as sentences (the declared relationship's name from the join plan, else the lineage's join condition; never an invented relationship), grain, row count, and the join graph (`JoinGraphDialog`).
4. **Checks and limitations**: the verification checks and `metadata.caveats`.
5. **Requirements and grounding**: the requirements check, the route, the **Grounding** section (join status per step, tree edges with the relationships the SQL used, alternatives, warnings, retrieval hits) and the dataset discovery summary (retrieval mode, matched datasets, timings).
6. **Execution plan**: the plan's steps and a collapsible card per phase. Hidden when there is neither a plan nor a phase; never a "No plan data" placeholder.
7. **Model traces** (`LlmTracesSection`, with a dialog for the full prompt and response), collapsed by default, last.

Groups 3 to 7 open and close; each group's state, and whether the panel itself is open, are remembered per user in local storage (`knecta.dataAgent.insights.<userId>`, `insightsPrefs.ts`). A missing or unreadable value, or no local storage, falls back to the defaults (all open except Model traces; the panel closed). The remembered panel state is restored on large screens only; below `lg` the panel is a sheet over the chat and starts closed. While a message streams on a large screen the panel opens unless the user last closed it. Nothing of the panel before #357 was removed. On a phone (below `sm`) the panel is a full-height sheet with a 44 px close button.

A live `step_result` shows in `StepResultPreview` before the answer arrives.

### The progress feed

`AgentProgressFeed` (DA4.23, #357) replaces the five-step stepper. It is built in code (`progressFeed.ts`, `buildProgressFeed`) from the phase events the stream actually sends, so a step that did not run is not shown, and phases that read the same way are one step:

| Phase | Step |
|---|---|
| `router`, `planner` | Understanding the question |
| `grounding`, `navigator` (old runs) | Finding the data |
| `sql_builder`, `validate` | Writing the query |
| `executor` | Running the query |
| `verifier` | Checking the result |
| `explainer` | Writing the answer |
| `research_scope` | Exploring the business concepts |
| `research_reflect` | Reviewing the findings so far |
| `research_investigate` | Investigating |
| `research_corroborate` | Cross-checking the findings |
| `research_report` | Writing the report |

Phase events of a research sub-run (they carry `subQuestionId`) are not steps; each `sub_question_start` is a step named by its text ("Question 2 of 5"), finished by its `sub_question_complete` (its `durationMs`, provisional status and query count), and `research_stopped` adds its message under the list ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md) §9). The stream carries no times: `useDataChat` stamps each event with its arrival time (`receivedAt`) and the answer it belongs to (`clientMessageId`), both client-only. Each finished step shows its duration, the running one its elapsed seconds. When the answer ends the feed folds to one line ("Answered in 6.9 s · 5 steps", from `metadata.durationMs`, else the events' span) that opens it again (see "The activity line"). The feed is one column at every width. The research progress view (#349) reuses it.

### The activity line

![The activity line reading that the model is writing the query, with the timed activity log expanded below it](../ux/screenshots/web-agent-activity-log-desktop-dark.png)

*The activity line with its log expanded, while an answer runs. Sample data.*

`AgentProgressFeed` (DA5.2, #472) shows the feed as **one line with an optional log**; the old multi-row card no longer renders. `buildProgressFeed` (`progressFeed.ts`) also returns `activity` (ordered entries), `current` (the latest running entry) and `line` (step and model-call counts, slow and error state, research counts). Its input is the `activity` events of DA5.1 (#471; `kind`, `phase`, `detail`, `atMs`, optional `subQuestionId`), plus the phase and research events above:

- **One label map** turns each `kind` into "action · detail" ("Searching the ontology · 12 datasets match", "Model is writing the query · 14 lines so far", "The model is slow to reply · no reply for 60 s", "Asking the model again · attempt 2 of 2, the reply took too long"). Between `llm_sent` and `llm_first_token` the line reads "Sent to the model · waiting for the first reply".
- **In place.** Repeated `llm_thinking` of one call, and repeated `llm_field` of one call and field (the SQL line count), update one entry rather than adding rows. A phase's placeholder row is replaced by that phase's first activity event.
- **Fallback.** A stream without `activity` events (an older API) shows one entry per phase step, as before.
- **Times.** `atMs` (from the server) dates each row; without it the client's arrival time is used. Rows show the time since the run started ("0.4 s", "1 min 5 s").
- **Tones.** `llm_slow` and `llm_retry` set the warning tone and offer **Stop** (`cancelStream`); `llm_timeout` and `message_error` set the error tone.
- **After the answer** the line is the summary ("Answered in N s · N steps · N model calls"; research "Researched in N min N s · N sub-questions · N queries · $spent"), from `metadata.durationMs`, else the events' span. A reloaded message rebuilds the log from `metadata.activity`.
- **Deep research.** Entries with a `subQuestionId` group under their sub-question's row; the line reads "N sub-questions running · X of Y done · Q of M queries · $spent of $budget" (the budget only when the snapshot carries `budgetUsd`) and carries **Answer now**, which moved there from the findings card.
- **Open or closed** is saved per person in user settings (`dataAgent.activityLogOpen`, default closed) through `useActivityLogPreference`, with a browser copy (`localStorage` `knecta.dataAgent.activityLogOpen`) when the save fails.
- The Insights trace row shows a trace's `reasoningSummary` when the provider returned one.
- **Administration.** Administration > Agent configuration has a **Live activity** section: "Show what the agent is doing" (`dataAgent.activity.enabled`), "Warn when a model call is slow after (s)" (`activity.slowCallSeconds`, 5-600), "Ask the model for a reasoning summary" (`activity.reasoningSummary.enabled`, default off), "Model call time limit (s)" (`dataAgent.llm.callTimeoutSeconds`, 0 or 10-1800), "Total time limit of a model call (s)" (`dataAgent.llm.callMaxSeconds`, 0 or 30-3600), "Blank characters before a call is stopped" (`dataAgent.llm.degenerateOutputChars`, 0 or 500-100,000) and "Maximum output tokens per model call" (`dataAgent.llm.maxOutputTokens`, 0 or 1,000-128,000). It saves only `dataAgent.activity` and `dataAgent.llm`, which the API merges key by key.
- **`llm_field` summaries** follow `summarizeField` (API, `utils/activity.ts`): SQL fields and `query` give the query row (`{ lines }`), `queries` gives "2 queries · 31 lines", `steps` gives "Model planned the steps · 3 steps · names" from its nested `datasets`, dataset fields give "Model picked the data". `reconcileSql` has its own row. Decisions (`route`, `complexity`, `decision`, `shouldClarify: true`) and list counts (`{ count }`) fold into one row per model call ("Model decided · investigate further · +2 new sub-questions", "3 metrics · 2 filters"); a zero count, `shouldClarify: false`, `confidenceLevel` and `followUpOf` add nothing, so no row is empty.

The **SQL Queries** section (DA4.20) reads `metadata.executedQueries` (section 11), and live the `executedQuery` of each `query_database` `tool_end`; a message stored before DA4.20 falls back to the trace parser (`extractSqlQueriesFromTraces`), unchanged. One entry per query with its label (step or sub-question), a chip for `kind` and for `origin` ("Compiled", "Repaired"), row count and duration, and a **Copy** button (copies `standaloneSql` when present, else `sql`); **Copy all** copies the `answer` and `combine` queries in order, each after a comment line naming it. In a research message the queries are grouped by finding; `probe`, `corroboration`, `reconcile` and `exploration` queries are collapsed under "Supporting queries".

---

## 14. Benchmark

The command-line benchmark described here stays as it is. The product feature (benchmarks in Administration, with an installable suite, scorecards and a comparison page) is specified in [BENCHMARKS.md](BENCHMARKS.md) and tracked in epic [#237](https://github.com/marinoscar/Knecta/issues/237).

The benchmark measures the agent on a fixed, invented retail warehouse, so a change to prompts, routing or grounding can be judged on numbers instead of impressions. The suite (warehouse DDL and seeded data, gold semantic model, questions, verified examples, labelled value phrases) is the built-in pack `knecta-fixture` in `apps/api/src/benchmarks/packs/knecta-fixture/`, versioned in its `pack.ts` and loaded through `SuiteRegistry` (`apps/api/src/benchmarks/suites/`); the command-line runner and its offline specs live in `apps/api/test/benchmark/` and read the pack from there. The complete usage guide is in [TESTING.md](../TESTING.md#benchmarks).

**What it measures.** For each question and run: whether the result matches the reference (accuracy), duration, time to first text, LLM call count, tokens, revisions, fallbacks, whether the Verifier was bypassed, retrieval recall and the median time of each phase. Reports are grouped by category: `single_table`, `join_2`, `join_3_4`, `metric`, `filter_literal`, `time`, `fan_out`, `ambiguous_join`, `follow_up`, `cannot_answer`, since CTX.2 (#1104) `follow_up_chain` (10), since epic #166 `empty_result` (3 questions) and `information` (4), and since DA4.17 (#350) `research` (18). The question set is the pack's `questions.yaml`: 121 questions in 14 categories (76 before epic #166, plus 7 in epic #166, 18 in DA4.17 and 20 in CTX.2; pack version 5).

**Research questions (DA4.17, #350; pack version 4).** The `research` category measures the Deep research mode (epic #333, [DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md)): 16 questions one query cannot answer, four of each kind (period over period by a dimension; share of total and ranking within groups; two facts compared on a shared dimension; decomposition of a change), one partial question (`expect: partial`: the data answers one part, the concept `CustomerSatisfaction` has no data) and one the data cannot answer. Each answerable question's `referenceSql` returns the final table and `expectFindings` the findings a good report has at least. The pack also ships a curated business layer (`business-ontology.yaml`, `business-mapping.yaml`: definitions, synonyms, relationship sentences, two rules, one concept left unmapped) that the suite install imports through the business import. A research answer is graded on its report, deterministically: `rows` against the primary finding's result, `findings` on the count of answered findings, `unanswered` on the concepts listed as not answered; no model judges anything. An arm with `agentMode: deep_research` answers with the research graph (DA4.15, #348); an arm in Standard mode is graded on `rows` against the same final table (BENCHMARKS.md §8.2). The research category has no result yet: the answer benchmark has **not run** (no LLM key provided for benchmarks).

**How questions are graded.** The runner calls `executeAgent`, takes the SQL behind the final answer from the event stream, runs it on the fixture and compares its result with `referenceSql` (`apps/api/src/benchmarks/grading/compare.ts`: columns are matched by value rather than by name, rows in any order unless the reference orders them, numbers within a tolerance of 1e-6). Questions with `expect: cannot_answer` or `expect: clarification` pass only when the agent refuses or asks. `expect: information` passes only when the answer is an information answer (tier or `plan.complexity` `information`, no `cannotAnswer`), `finalSql` is null and no `query_database` call was made.

**Benchmark trials in the product (BM.8, #245).** `TrialExecutor` (`apps/api/src/benchmarks/trials/trial-executor.service.ts`) runs one trial (one question, one arm, one attempt) through the same two calls as the command-line runner:

- **Chat.** The chat is owned by the benchmark system user (`benchmark@knecta.local`, created on first use, inactive, no identity, no role) and marked with `data_chats.benchmark_id` (set null when the benchmark is deleted). `GET /api/data-agent/chats` and its count filter `benchmarkId: null`, so a benchmark chat never appears in a chat list. The system user has no saved preferences, so `getEffectivePreferences` adds none. A follow-up question reuses the chat of its parent question for the same arm and attempt (`benchmark_trials` row of `followUpOf`); when the parent has no chat it starts a new one.
- **Availability.** Suite ontologies install switched off. The executor is the only caller that passes `allowDisabled: true` to `createChat` and `createMessagePair`; `test/architecture/ontology-availability.spec.ts` checks that no other file does.
- **Configuration.** `executeAgent(chatId, messageId, question, systemUserId, onEvent, model, false)`. `model` is the provider and model the arm names (`namedAnswerModel`); no registered model takes part. Its configuration is `agentConfigs.dataAgent[provider]` of the benchmark's settings snapshot (live settings when none was taken), per-phase entries included, with the arm's model (which replaces the snapshot's phase models) and the arm's phase overrides on top (`trials/arm-config.ts`). The `dataAgent.*` settings (fast path, guards, grounding) are read by `executeAgent` from the live system settings, not from the snapshot.
- **Timeout.** `config.trialTimeoutSeconds`. `executeAgent` takes no abort signal: on timeout the executor stops listening, the run finishes in the background, and the trial is `error` / `timeout`.
- **Grading** (`apps/api/src/benchmarks/grading/trial-grade.ts`; spec BENCHMARKS.md §8.2). The reference SQL and the agent's final SQL run on the suite database through `DiscoveryService.executeQuery` (the read-only validator runs first; at most 10,000 rows). Rows are compared in memory and never stored. Checks `outcome`, `rows`, `no_sql` (`information` and `cannot_answer`) and `declared_joins` (`checkAllQueryJoins` on the final query specs and join plan; not for `schema_only` arms), each `{ name, pass, detail }`; a detail never quotes a value. Verdicts: `pass`; `fail` with `wrong_outcome` (outcome or `no_sql`), `wrong_result` (rows, undeclared join) or `agent_error` (the agent errored after the model produced output); `error` with `timeout`, `provider_error` (the last call failed on the provider, or no output and a provider-like error), `no_model_output`, `warehouse_unreachable` (connection-level failure re-running SQL) or `grader_error` (reference SQL failed, join declarations not recorded, setup failed, grading threw).
- **Metrics** copied onto `benchmark_trials` (§8.3): duration, time to first text, LLM calls and tokens from `llm_traces`, cost and `costKnown` (`costOfAnswer` with `benchmarks.prices`), phase durations, revisions, retrieval recall, guard outcomes (`routing.conceptCoverage`, `routing.ambiguousDate`, `routing.competingMeasures`, `requirements`, `answerCheck`, the empty-result probe; each `{ fired, …counts }`, never phrases or values), caveat count, fallback flag and the models that served the calls. `result_summary` holds the expected and actual row counts and the mismatch kind.

Grading changed (the `error` verdict, `no_sql` for `cannot_answer`, `declared_joins`), so the pack `knecta-fixture` is version 2. The command-line runner still grades with `gradeRun`.

**How to run it.** It needs PostgreSQL, Neo4j and an LLM key, and it spends tokens.

```bash
cd apps/api
npm run benchmark:fixture                                   # load the fixture warehouse (the runner also does it)
npm run benchmark:data-agent -- --runs 1                    # all 121 questions, once (the default is 3 runs)
npm run benchmark:data-agent -- --runs 1 --category join_2  # one category; --id and --limit also narrow
npm run benchmark:data-agent -- --compare test/benchmark/reports/baseline/benchmark-report.json
```

Environment: `BENCHMARK_LLM_PROVIDER`, `BENCHMARK_LLM_MODEL`, `BENCHMARK_LLM_TEMPERATURE` (default 0; gpt-5.5 only accepts 1) and `BENCHMARK_DB_NAME`. Output goes to `benchmark-results/` as `benchmark-report.json` and `benchmark-report.md`. A manual GitHub workflow (`.github/workflows/data-agent-benchmark.yml`) runs it with the repository's secrets.

**How to add a question.** Add an entry to the pack's `questions.yaml` with a unique `id`, the `question`, a `category`, and either a `referenceSql` that runs on the fixture schema (`knecta_bench`) or an `expect` of `cannot_answer` or `clarification`. A follow-up question sets `followUpOf` to the `id` of the question it follows; its category is `follow_up`, or `follow_up_chain` when that question is itself a follow-up. If the question needs data the fixture does not have, extend the pack (`schema.sql`, `data.ts`, `osi-model.ts`) in the same change, and raise the pack's `version` with a changelog line and the new fingerprint (`pack-fingerprint.spec.ts` fails until you do; see TESTING.md, "Suite version"). Run the new question alone with `--id` and check its result before committing.

**The rule.** A change to the agent's prompts, routing, grounding or verification is measured before merge, and the pull request says how. The component checks (no chat-model call: `app benchmarks checks --wait`) and the offline specs (`apps/api/test/benchmark/__tests__/`) always run and the pull request gives their result. A paid answer benchmark runs when the owner provides an LLM key and budget; the pull request then states accuracy by category, LLM calls and latency against the last accepted report, and no category may fall below that run without an explanation. Otherwise the pull request states that the answer benchmark was not run, and why. The baseline taken before Data Agent v2 is in `apps/api/test/benchmark/reports/baseline/` and its numbers are in [the research record](../research/data-agent-v2.md#benchmark-results).

**Results.** Both runs: gpt-5.5, temperature 1, one run per question, no verified queries. The baseline is the agent before Data Agent v2 (`reports/baseline/`); the final run is the epic with the fast path on (`reports/da2-13-fast-path-on/`, commit `1473ff3`).

| | Baseline | Final (fast path on) |
|---|---|---|
| Accuracy | 71.1% (54/76) | 86.8% (66/76) |
| Total time, p50 / p90 | 54.4 s / 77.5 s | 6.9 s / 34.8 s |
| Time to first text, p50 | 57.0 s | 5.5 s |
| LLM calls, p50 / p90 | 7 / 8 | 2 / 2 |

| Category | Baseline | Final |
|---|---|---|
| `single_table` | 100% | 100% |
| `join_2` | 57.1% | 100% |
| `join_3_4` | 62.5% | 100% |
| `metric` | 87.5% | 100% |
| `filter_literal` | 87.5% | 100% |
| `time` | 87.5% | 100% |
| `fan_out` | 42.9% | 100% |
| `ambiguous_join` | 75.0% | 62.5% |
| `follow_up` | 85.7% | 100% |
| `cannot_answer` | 14.3% | 0.0% |

`reports/da2-13-comparison.md` compares the fast path off and on over the 50 questions both runs completed: 98.0% against 100%, median LLM calls 4 against 2, median total time 38.8 s against 6.2 s, median time to first text 37.4 s against 5.4 s. The fast-path-off run was stopped at 50 of 76 questions to control cost, so there is no full 76-question run with it off. In the final run 74 questions took 2 LLM calls and 2 took 3 (one repair); the fallback rate and the Verifier bypass rate were 0%.

**Epic #166 (DA3): not measured.** The full run planned in issue #174 was **not run**. The repository's benchmark workflow has no LLM API secret: run 50708492909 failed with "OPENAI_API_KEY is not set". There are therefore no DA3 numbers: the table above is still the last accepted run, and the new categories `empty_result` and `information` have no result. The guards at their proposed defaults (section 1) are unmeasured against the targets (`cannot_answer` at least 14.3%, `ambiguous_join` at least 75.0%, every other category at or above its v2 value, LLM calls p50 of 2, total time p50 within 10% of 6.9 s), and `requirementsCheck` and `answerNumbers` stay off until a run gives their false-alarm, rewrite and fallback counts. The offline ambiguous-date regression (`test/benchmark/__tests__/ambiguous-date.spec.ts`) covers #147 without an LLM.

| | v2 final | DA3 |
|---|---|---|
| Accuracy, total time, LLM calls | see above | Not run (no LLM secret) |
| `cannot_answer`, `ambiguous_join`, `empty_result`, `information` | 0.0%, 62.5%, n/a, n/a | Not run |

**Business ontology (BO.13, #215; always on since #538): not measured.** No answer benchmark has been run with business concepts in grounding: no LLM API key is available to the benchmark workflow. By owner decision (2026-12-22, #538) grounding on the business ontology is no longer a setting, so the last accepted run below was made without it. An ontology with no business concepts still gets the same context pack and prompts as in that run. Offline evidence: grounding unit tests (`ontologies/grounding/business-terms.spec.ts`), graph tests with a stub model (`data-agent/agent/__tests__/business-terms.spec.ts`) and `business-terms-absent.spec.ts`.

**Epic #333 (Data Agent v4, #352): not measured.** No paid run was made and none of these has an answer result: the `research` category in Deep research mode, the `cannot_answer` and `ambiguous_join` categories since the epic #166 guards (issue #174, still open for the same reason), and `metricConformance`, `evidence.inPrompt` and `research.*`. The component checks and the benchmark estimate were not run either, because they need a running API and an admin session. What ran: the offline specs and the full API suite (counts in [the research record](../research/data-agent-deep-research.md#results-352)). At that time all switches shipped at their safe defaults (`research.enabled` off, `metricConformance.repair` off, `evidence.inPrompt` off); #540 later removed `research.enabled`, and Deep research is now always available. The table above is still the last accepted run.

**Two categories are below the baseline** with the fast path on: `ambiguous_join` (62.5% against 75.0%) and `cannot_answer` (0.0% against 14.3%). The failures are questions that expect a clarification or a refusal and get an answer, plus one result mismatch (`aj_orders_shipped_by_month_2024`). The rule above ("no category may fall below the last accepted run without an explanation") is therefore not met; these are known gaps, not explained away (section 15). Epic #166 targets both (concept coverage, ambiguous date), but that is not yet shown by a run. The p90 durations include runs that stalled on the network for more than 290 s (2 in the final run), so the p50 values describe the typical question better.

---

## 15. Limits and known gaps

- **The ontology is assumed accurate.** The agent uses the semantic model as given. It does not repair wrong relationships, missing keys or wrong metric formulas.
- **Join resolution knows declared relationships only.** No relationship is inferred from column names. Self-relationships connect nothing unless a dataset is listed twice. A path longer than 6 hops is not found. Many-to-many relationships are not modelled.
- **The join check parses the SQL where it can (DA4.3).** A statement the parser cannot read (section 5 lists what each dialect's grammar does not cover), or a join on a CTE or subquery column that is computed, is checked on the declaration alone and says so in a caveat. The fast path's simple tier (`utils/simple-query-check.ts`) and the benchmark's `declared_joins` grading still check the declaration only. A query repaired by the Executor after its dry run is not join-checked again; its lineage comes from the repaired statement. Filters that compare two columns are recorded with a null value. For `USING` after several tables, the left side is the CTE or subquery that outputs the column, else the table just before the join.
- **Retrieval can miss.** A dataset that matches neither by meaning nor by name nor by value, and is not a bridge, is not in the pack. Ontologies built before field embeddings fall back to dataset-level retrieval until rebuilt. Standard mode does not search again: that is its rule. Only Deep research can search again, with `dataAgent.research.investigation.mode` `tools` (the default since #970; [DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#11-investigation-loop-epic-844), epic #844).
- **Grounding warnings are not answer caveats.** Pack warnings (`schemas_trimmed`, `field_embeddings_missing`, `value_match_failed`) are recorded in `metadata.discovery.warnings` and shown in the Insights panel; they are not added to `metadata.caveats`.
- **Caveats reach the answer through the prompt.** The Explainer is told it must state them and they are stored in `metadata.caveats`, but the answer text is model-written, so the wording is not guaranteed.
- **Row limits.** A query returns at most 500 rows; the step state, the Explainer and the stored result keep the first 100. An input of a join across connections is read up to `intermediateRowCap` rows instead, and refused if cut ([section 18](#18-answers-across-connections)).
- **Several connections.** Metrics and verified queries over more than one connection are refused, and so are two equally short join paths across them (section 18).
- **The value index** covers low-cardinality text fields, and the first and last date of time fields; it is not refreshed on a schedule (it is rebuilt on create, rebuild and manual refresh), and cannot index fields marked sensitive.
- **Verified examples are retrieved by question similarity** over the ontology's active queries; they are examples, not shortcuts, and the generated SQL is still validated.
- **Python steps** use an LLM-written script in the sandbox. They are the least constrained part of the pipeline. The LLM-written verification code, which runs only on analytical questions for acceptance checks the code checks do not cover, is the same kind of code.
- **The fan-out reconciliation is limited.** It compares totals of additive measures against a query the model wrote; it does not run for top-N or HAVING queries, non-additive measures, truncated results, or when the reconcile query fails (each is `not_applicable`, not `passed`).
- **Dead code left in place.** The `ChartSpecSchema` export in `executor.node.ts`, the Executor's unused `structuredLlm` parameter, the `chart` phase-model key and `TurnSummary.verifiedQueryId` (which nothing sets) are vestigial.
- **Fast path regressions.** With the fast path on, the router answers some questions that should be clarified or refused: `ambiguous_join` is 62.5% (baseline 75.0%) and `cannot_answer` is 0.0% (baseline 14.3%) in the benchmark. Switching `dataAgent.fastPath.enabled` off restores the Planner entry for every question.
- **The guards are unmeasured.** The DA3 guards (section 1) are covered by unit tests, but no full benchmark run exists for them (section 14). `requirementsCheck` and `answerNumbers` are off for that reason.
- **Guard limits.** Concept coverage can refuse a question the ontology could answer when its synonyms are sparse (rollback: turn the switch off). The ambiguous-date check can add clarifications on ontologies with sparse metadata, does not inspect alternatives through different bridge tables in code, and covers the simple tier only. The empty-result probe uses a tokenizer, not a SQL parser, so OR groups, subqueries and negations are skipped (`unparsed`), and it adds warehouse queries (up to `maxFilters`). The requirements check is syntactic: it sees that a `LIMIT 5` exists, not that it is right; `scale` and `output` are not checked. Period coverage reads a statement with a tokenizer: an OR group, a date in a conditional aggregate, a bound that another SELECT computes, or a date expression it does not know is `inconclusive`. A filter on a calendar dataset is compared with the dates of the calendar, not with those of the facts joined to it. The covered dates are as old as the last value index refresh, and today is a UTC day: a user far from UTC can be a day off. The answer-numbers check is narrow: extra figures next to a supported one pass. Name suggestions come only from the context pack.
- **Caveat texts for the guards** are listed in the guards table in section 1; each is added to `metadata.caveats` with the result caveats of section 8.
- **Benchmark coverage.** One run per question with a single model; the fast-path-off run is partial (50 of 76 questions); p90 durations include stalled network runs.
- **Not built.** `Field.dataType` (planned in the epic) is not in the graph. "Investigate further" does not pass the Standard answer's evidence to the research run (DATA_AGENT_RESEARCH.md section 10.2), and the semantic query compiler (#339, #340) is deferred.
- **Deep research is unmeasured.** Deep research mode (epic #333) is always available (#540) and is covered by offline specs and stub-model graph tests only. Its accuracy, cost, latency and the share of runs stopped by a cap are not known; the "10 to 30 model calls, 1 to 4 minutes" figures are estimates. It has its own limits (caps, partial reports; answers across connections are in section 18) in DATA_AGENT_RESEARCH.md sections 6 and 7.
- **The metric conformance rate is unknown.** `metadata.guards.metricConformance` records how often a pack metric is "not applied as defined", but no fixture run or production figure has been read, so the value of a query compiler (#339, #340) is unmeasured. `metricConformance.repair` and `evidence.inPrompt` stay off for the same reason.
- **Source changes guard limits.** It is unmeasured and off. It knows only the latest completed check-up: a change after it is not seen, and an element that was fixed since is still refused until the next check-up (one starts by itself after a model change; a result of the full examination on an unchanged model stays until the next full examination). A benchmark suite's ontology gets no automatic check-up, so the guard has nothing to read there unless one is started by hand. Deep research's corroboration queries are not checked by it. A type change makes the guard refuse a query that might still work.

---

## 16. Reference

### Chat sharing

An owner with `data_agent:share` (Contributor and Admin) can publish a read-only view of a chat while `access.publicChatLinks.enabled` is on and they have access to its ontology ([rules and refusals](ACCESS-CONTROL.md#public-links)). `POST /api/data-agent/chats/:id/share` creates (or returns the active) share with an optional expiry; `GET` returns its status; `DELETE` revokes it; `GET /api/data-agent/share/:shareToken` is public.

- The token is 256 bits of randomness (`randomBytes(32)`, base64url). It is checked against `data_chat_shares` (`isActive`, `expiresAt`) on every request, so revocation is immediate. A revoked or expired link returns 410, as does one while links are switched off or whose owner is disabled or lost access to the ontology.
- The public view is sanitized (section 11): the message metadata carries no ids, tool calls, token usage or discovery internals. It does include each message's step results (the stored first rows of each result).
- Each entry of a message's `traces` holds only `callIndex`, `phase`, `stepId`, `purpose`, `provider`, `model`, `promptTokens`, `completionTokens`, `totalTokens`, `durationMs`, `timeToFirstTokenMs`, built from an explicit allowlist. Prompts, replies, tool calls, errors, ids and reasoning summaries are not returned. The shared page lists the steps without a detail view.
- Deleting the chat deletes its shares. Only the owner can create, read or revoke a share.
- The web app serves it at `/share/:shareToken` (`SharedChatPage`, no authentication).

### Answer feedback and audit (DA4.18, #351)

A user can mark an answer as right or wrong and ask for a review; reviewers see the ontology's queue. Code: `apps/api/src/data-agent/feedback/`; routes in [API.md](../API.md) ("Answer feedback", "Answer feedback review queue").

- **Feedback.** On a finished assistant message of their own chat, the owner (`data_agent:write`) records `up` or `down` (`PUT .../messages/:messageId/feedback`); `down` carries a reason (`wrong_number`, `wrong_data`, `misunderstood`, `incomplete`, `other`) and an optional comment of at most 1,000 characters. "Ask for a review" sets `review_status` to `open`. One row per message and user in `data_agent_answer_feedback`; `DELETE` removes it. `GET /api/data-agent/chats/:id` adds `feedback` (the user's own `{ rating, reason, comment, reviewRequested, reviewStatus, updatedAt }`, or null) to each assistant message. Benchmark trial chats take none.
- **Switch.** `dataAgent.feedback.enabled` (default true; ANS.4, #975). Off, `PUT` answers 403 `FEEDBACK_DISABLED` and `GET /api/data-agent/features` reports `feedback: { enabled: false }`. `DELETE` of one's own feedback still works, `GET /api/data-agent/chats/:id` still returns it, and stored feedback stays in the review queue and in [Answers](ANSWERS.md#settings-1).
- **Review queue.** `GET /api/ontologies/:id/answer-feedback` (`ontologies:write`), paged and filtered by `reviewStatus` and `rating`, shows per item the question (the last user message before the answer; a reply to a clarification with the question it completes, [ANSWERS.md](ANSWERS.md#the-question-of-a-reply)), the final SQL (the last evidence query), an evidence summary built in code from the receipt (section 8), the outcome, rating, reason and comment, and `canSaveVerified`: whether its query can be saved as a verified query (#1017). `PATCH .../:feedbackId` sets `none`, `open`, `resolved` or `dismissed` (the last two record who and when). Benchmark trial chats are excluded. The web app shows it as the ontology's **Review** tab. Each item there has **Open the answer**, which leads to `/ontologies/:id/answers/:messageId` (`ontologies:write`): the answer, its query, conversation, feedback and verified query ([ANSWERS.md](ANSWERS.md#one-answer), ANS.6).
- **From feedback to a verified query.** "Save as verified query" is not offered for an answer that did not finish, ran no query, failed its verification or joined several connections, nor for a Deep research report, nor for an answer that already has an active verified query saved from it (`already_verified`, #1062; a second save is 409 `ANSWER_ALREADY_VERIFIED`). The Review tab and the answer page read this from `canSaveVerified` of the API, the chat from `savableSqlOf`, which follows the same rule. It opens the existing verified-query creation with the question and SQL prefilled; the reviewer saves it through `POST /api/ontologies/:id/verified-queries`, with the read-only check and dry run. The chat and the answer page share that step (`useSaveVerifiedQuery`); the Review tab has its own dialog. All three send the answer as `sourceMessageId`, also when the reviewer edited the SQL, which is how the answer counts as verified. Queries saved from the Review tab before #1017 have no `sourceMessageId`. Nothing is created automatically, no agent node or MCP tool reads or writes feedback, and feedback does not change retrieval or ranking (`apps/api/test/architecture/answer-feedback.spec.ts`).
- **Review of an answer (DIAG2.3, #545).** A user with `ontologies:write` records one diagnosis per assistant message in `data_agent_answer_reviews`, shared by every reviewer (last write wins): a root cause, and optionally the expected outcome, datasets and concepts, corrected SQL, a note and `keep_traces`. It is separate from the owner's rating, and only an answer with feedback (or already reviewed) can get one. Routes, values, checks, errors and audit events: [API.md](../API.md#answer-reviews-diag23). Queue items carry `review` and `tracesPurged`. A review never creates or changes a verified query, concept or model, calls no model and feeds nothing back into retrieval; no agent node or tool, MCP tool or job writes one (`apps/api/test/architecture/answer-review.spec.ts`).
- **Corrected SQL** is checked read-only and dry-run with the same calls verified queries use (`validateReadOnly`, then `DiscoveryService.validateQuery`), not `runValidatedQuery`, which would execute it. `corrected_sql_checked_at` is null when the engine cannot dry-run; an unreachable warehouse gives `SQL_CHECK_FAILED`. Only changed names and SQL are checked again.
- **Known limits of reviews.** Names and SQL that did not change are not rechecked, so a stored review can name a dataset or concept that was since renamed, or hold SQL that no longer runs. The queue is built from feedback: if the owner removes their rating, the review (and its `keep_traces`) stays but the queue no longer lists the answer. It can still be read, changed or removed through its route. Keeping traces cannot bring back traces already deleted (`tracesPurged`).
- **Answer audit.** Every assistant message that ends writes `data_agent.answer_completed` with `{ chatId, messageId, ontologyId, mode, outcome, tier, llmCalls, durationMs }` (`outcome`: `answer`, `clarification`, `cannot_answer`, `error`, `stopped`). It is written by `data-agent/answer-completed-audit.ts`, called from `DataAgentService.updateAssistantMessage` and, for a stop before any process started on the answer, `LiveAnswersService.requestStop`, so the web stream and the MCP `ask_question` tool both produce it; benchmark trial chats do not. An answer ended by the [sweep](#interrupted-answers-819) writes `data_agent.answer_interrupted` instead. Feedback writes `data_agent.feedback_recorded` (ids, rating, whether a review was asked), `data_agent.feedback_removed` and `data_agent.feedback_reviewed`. Never the question, the comment, SQL or a value; a failed audit write never fails the request.

### Question usage (QU.3, #1054)

When an answer ends, `AnswerUsageRecorder` (`usage/answer-usage.recorder.ts`) stores which metrics, fields, datasets, concepts and joins it used, read from the stored message metadata. It is called from `DataAgentService.updateAssistantMessage` and `LiveAnswersService`, after the message is stored and without being awaited. A failure is one warning with the message id and the error class: the answer, its message and its timing do not change. Benchmark chats are not recorded, and nothing is while `dataAgent.usage.enabled` is off.

The agent (`agent/`) does not know that it is recorded, and nothing recorded reaches a prompt, routing, grounding or a query (`apps/api/test/architecture/answer-usage.spec.ts`). Spec: [QUESTION-USAGE.md](QUESTION-USAGE.md).

### Security

- All Data Agent routes require a JWT and the permissions in the next table, except the public share view. Chats belong to their owner: every chat, message, trace and share operation checks `ownerId`. Creating a chat requires a ready ontology the person may use.
- Agent SQL is read-only by construction (section 6, [SECURITY-ARCHITECTURE.md](../SECURITY-ARCHITECTURE.md)). Neo4j access from the agent is read-only and scoped by `ontologyId`.
- The stream endpoint claims a message of that chat atomically (`claimMessage`), so one assistant message is executed once. Only the chat's owner can stop it.
- Python steps and verification code run in the sandbox service (`apps/api/src/sandbox/`), over HTTP, with a 30 s timeout per call.

### Access to the ontology (ACC.7)

A permission is not enough to ask. The person also needs `use` on the ontology ([ACCESS-CONTROL](ACCESS-CONTROL.md#9-data-agent)).

- Chat creation, message creation, the stream, starter questions and MCP `ask_question` check it. It is read from the database on each request and never cached, so a removal counts on every server at the next request. An answer already being written finishes.
- Refusals, in this order: no access, then 409 `ONTOLOGY_NOT_AVAILABLE`, then 429. A new chat and starter questions answer 404 as for an unknown id. A person's own chat answers 403 `ONTOLOGY_ACCESS_REMOVED`, and a pending message ends `failed` with `ontology_access_removed`. A refused question makes no model call, warehouse call or trace.
- The owner still reads, exports, rates and deletes an old chat. `GET /chats/:id` and each chat of `GET /chats` answer `ontologyAccess`: `ok`, `none` or `off`.
- The chat does not carry the id of the semantic model. The owner's diagnostics bundle leaves it out without access to that model.
- A public link opens only while the owner of the chat has access to its ontology ([ACCESS-CONTROL.md](ACCESS-CONTROL.md#public-links)).

### Permissions

| Permission | Roles | Used for |
|---|---|---|
| `data_agent:read` | Viewer, Contributor, Admin | Own chats, messages, traces, preferences |
| `data_agent:write` | Viewer, Contributor, Admin | Create chats, send messages, stream, revoke a public link, preferences, feedback on own answers |
| `data_agent:share` | Contributor, Admin | Make a public link to an own chat |
| `data_agent:delete` | Viewer, Contributor, Admin | Delete own chats |
| `data_agent:diagnostics` | Admin | List and export every user's diagnostics on an ontology ([section 17](#17-diagnostics)), and read every user's answers with their questions, Insights and spreadsheet downloads ([ANSWERS.md](ANSWERS.md)) |
| `ontologies:read` | all roles | List ontologies and verified queries, value index status |
| `ontologies:write` | Contributor, Admin | Rebuild, refresh the value index, manage verified queries, the answer feedback review queue, answer reviews, opening one answer that has feedback or a review |

### Provider and model selection

An answer runs on one registered model (#1388; [LLM-PROVIDERS.md](LLM-PROVIDERS.md#what-a-data-agent-answer-runs-on-1388)). A question can name one (`modelId`, #1393); without it the model of the chat's last question answers, else the person's default, else the platform's. One the person cannot use is refused with 403 `MODEL_NOT_AVAILABLE` when they named it, and replaced with a `modelNotice` otherwise. The choice is stored with the question and checked again when its answer starts; the stream request names none. The whole order, the checks and older chats, which name a provider: [LLM-PROVIDERS.md](LLM-PROVIDERS.md#which-model-a-question-runs-on-1393). So the answers of one chat can come from different models, each with the earlier turns as its context. In Deep research every step runs on the chosen model, except a step for which that model has another one. An error of the provider ends the answer; it is never asked of another model. The model's settings per step come first; effort and temperature they leave out come from `agentConfigs.dataAgent[type]` (section 12), whose `model` is not read. A deployment with no provider in the database runs on the environment (`LLM_DEFAULT_PROVIDER`), with `agentConfigs.dataAgent[type]` as a whole (#1093).

The model is stored on the message as `metadata.answerModel` `{ id, name, provider }`: the model's id, its display name and the display name of its provider at that time, so a later rename or removal does not change an old answer. `id` is null, and `name` is the model name, when the environment answered and in benchmark trials. `name` is what the chat, the MCP result, the Answers list and the diagnostics show. Every answer the agent worked on has it: complete, clarification, failed and stopped, in Standard, Deep research and without a semantic model. It is absent when the agent never started (`setup_failed`, `no_user_message`, `budget_exceeded`), when the answer was interrupted, and on older messages. A shared chat has `answerModel: { name }` only: no id, no provider and no notice. Provider configuration is in [LLM-PROVIDERS.md](LLM-PROVIDERS.md).

### Web search

When the system setting `features.webSearchEnabled` (default off; Administration > Web search, `/admin/settings/web-search`) is on and the chat has not opted out (`data_chats.web_search_enabled`: null or true means on), the answer gets the web search tool of the provider of its model (`tools/web-search.tool.ts`). Search is for external context (definitions, benchmarks), never for finding tables or columns: the ontology is the only source of structure.

**Which providers search** (`apps/api/src/llm/web-search-support.ts`, the only place that says so):

| Provider type | Web search |
|---|---|
| `openai` | Yes, on the Responses API |
| `anthropic` | Yes, at most 5 searches in one model call |
| `azure_openai` | Yes, on the Azure v1 Responses API (below) |
| `snowflake_cortex`, `databricks`, `openai_compatible` | No |

**Where it is bound.** The Executor's Python generation and SQL repair calls, the Verifier's code generation, the Explainer, and in Deep research the outside-context call ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md)). The Planner and SQL Builder prompts mention it, but their structured-output calls bind no tool, so they cannot search. An answer on an ontology without a semantic model ([section 21](#21-business-only-ontologies)) does not search and records nothing about it.

**Azure OpenAI.** A call with the search tool goes to `<endpoint>/openai/v1/responses`, with no dated `api-version`, `store: false` and the deployment as `model` (`azureV1Fields`, `llm/azure-v1.ts`), also with the [Azure OpenAI switch](LLM-PROVIDERS.md#azure-openai) off (the default); with it on every chat call goes there. This has not been tried against a real Azure deployment. An administrator of the Azure subscription can block the `web_search` tool; the call is then refused.

**A refused call.** When a call with the tool answers HTTP 400, 403 or 404, it is made again without the tool. The tool counts as refused only when that second call works; otherwise its error is thrown. Later calls of the same answer leave the tool out, and their prompts no longer mention web search. A refusal is remembered for that one answer only. The outside-context call of Deep research is not made again: without search it has nothing to add.

**What the answer says.** When web search was on and the answer had none, `metadata.webSearch.code` says why, and a caveat with it:

| Code | When | Caveat |
|---|---|---|
| `web_search_unsupported` | The provider type has no web search | "Web search is on, but the provider of this model has no web search, so the web was not searched for this answer." |
| `web_search_refused` | The provider refused the call with the tool | "Web search is on, but the provider of this model refused it, so the web was not searched for this answer." |

It is set on Standard and Deep research answers the graph ends `complete`, not on a clarification, a failed or a stopped answer. Without a code, the model could search; it may still have chosen not to.

**In the chat.** A new chat stores null in `web_search_enabled`, which means on. The plus menu of the question box has **Web search**, shown as on unless the value is false, to everyone who can ask, while `GET /api/data-agent/features` says `webSearch.enabled` (not read from the system settings). When the model of the next question cannot search (`webSearch` of `GET /api/llm/models`, else `defaultWebSearch`), the item is disabled, shown as off, with "Not available for this model". The stored choice of the chat is kept and applies again with a model that can search.

### Frontend

Components in `apps/web/src/components/data-agent/`:

| Component | Role |
|---|---|
| `ChatView`, `ChatHeader`, `ChatMessage`, `ChatInput`, `ChatSidebar`, `ModelNoticeBanner` | The chat frame: header, thread, docked composer (`components/ask/AskComposer`, with the model choice), the notice about a model that was taken away, and chat list |
| `pages/ChatsPage.tsx` | The history of chats at `/agent`. A chat is started from home's `AskComposer`, not here |
| `PhaseIndicator` | Phase progress (still knows `navigator` for old messages) |
| `FollowUpSuggestions` | Follow-up questions under a data answer in the chat (section 8). Starter questions are on home (`components/home/StarterQuestions.tsx`) |
| `AgentProgressFeed`, `progressFeed.ts` | The activity line and its log: what the agent does, timed, the summary once answered (section 13) |
| `StepResultPreview` | Live table from `step_result` |
| `DataTable`, `ChartRenderer` | Result table and chart from `chartSpec` |
| `AgentInsightsPanel`, `insightsPrefs.ts`, `GroundingSection`, `JoinGraphDialog`, `LlmTracesSection`, `LlmTraceDialog` | Insights (section 13) |
| `ClarificationCard`, `PreferencesDialog`, `PreferenceSuggestionBanner` | Clarification and preferences |
| `ShareDialog` | Sharing |
| `verificationStatus.ts`, `verifiedQuery.ts` | Status mapping for old and new messages; SQL of an answer for "Save as verified query" (`savableSqlOf`) |
| `AnswerLimitations`, `EvidenceReceipt` | Limitations and "How this was answered" on a completed answer (DA4.5, below) |
| `HowIReadQuestion`, `ChartPanel`, `ResultTable`, `AnswerStatusRow`, `answerCard.ts`, `chartPng.ts`, `insightsFocus.ts` | The answer card of a data answer (DA4.21, below) |
| `ResearchBriefCard`, `ResearchRunPanel`, `ResearchReport`, `researchView.ts` | Deep research: brief, live run with Answer now, and the report (DA4.16, below) |

**Limitations and the evidence receipt (DA4.5, #338).** Under the text of a completed assistant message, `AnswerLimitations` lists `metadata.caveats` (else `metadata.evidence.caveats`), one line each, as an amber note that is collapsible: its heading is a button, "Limitations (n)", that always stays visible with the count; up to 3 limitations start open, more start collapsed, and the choice is not stored. It is rendered from metadata, never parsed from the answer text, and is left out when the list is empty. Below the chip row, `EvidenceReceipt` renders `metadata.evidence` (section 8) as a collapsible "How this was answered", closed by default, with these parts, each left out when empty: a "From the model's declaration" note when `source` is `declared`; Definitions (cited concepts with their definition and rules, and each metric with its expression and "used as defined" or "adapted" from `usage`); Data (datasets and the `dataset.field` columns read); Joins (the business sentences of `path`, then one `from → to on columns` line per declared join); Filters and time window ("matched from stored values" for `resolvedFrom: value_index`, "corrected after an empty result" for `empty_result_repair`); Verified query (question, who verified it and when); Checks (name, detail and outcome, coloured with the verification status colours of `verificationStatus.ts`: `ok` passed, `failed` failed, `inconclusive` and `finding` inconclusive, `not_applicable` skipped); and the SQL of each statement with its row count and a Copy action. The chip row (status, dataset count, rows, grain) reads the evidence when present (`answerFacts`: datasets, rows of the last statement, grain), else `dataLineage`. Messages without `evidence` or `caveats` render as before. The public share page renders the same two sections from the share's metadata (`caveats`, and `evidence` without ids, timings or the verifier's name). Screenshots: `web-agent-evidence-*` (`scripts/ux-screens/web.mjs`).

**Phone layout (DA4.23, #357).** Below `sm` the chat title wraps to two lines before it truncates, the header buttons are 44 px touch targets, the Insights panel is a full-height sheet with a close button, the progress feed is one column, and a result table scrolls inside its own focusable box (`DataTable`; the page never scrolls sideways). Screenshots: `web-agent-streaming-*` (360, phone, tablet, 900, 1024 and desktop widths), `web-agent-answered-*` (the folded feed) and `web-agent-insights-*`.

**The answer card (DA4.21, #355).** A completed data answer whose steps carry stored rows (`stepResults[].sqlResult.rows`, `isCardAnswer` in `answerCard.ts`) reads top to bottom as: the headline (the first plain paragraph of the answer, larger) and the rest of the narrative; "How I read your question"; per step, the chart and then the result table; the limitations; the status row and actions. A conversational or information answer, and any message stored before DA4.21 (no `rows`), keeps the chat-bubble layout of DA4.5 unchanged, Markdown table included.
- **How I read your question** (`HowIReadQuestion`) is read from `metadata.evidence`, never parsed from the text: Measure (each metric with its expression; "adapted from its definition" for `usage: adapted`), Meaning (cited concepts with their definition), Grouped by (`grain`), Period (`timeWindow`), Filters (as sentences, with "matched from stored values" or "corrected after an empty result"), and Data (the concepts of `mappings`, then the other datasets as business names). Empty rows are left out. Open from `sm`, collapsed below it. The full receipt (`EvidenceReceipt`) sits inside it behind **Details**. No evidence: the section is absent.
- **Result table** (`ResultTable`) is built from the step's stored rows (at most 100, the same rows the chart was built from), not from the Markdown the model wrote, which is no longer rendered for a card answer (the explainer prompt is unchanged). Headers show the column's business label (`stepResults[].columns[].label`; a label equal to the name is shown humanized, `avg_days_overdue` as "Avg days overdue"), with the column name in a tooltip. A click sorts by the column's `type` (number and date first descending, text ascending; nulls last; stable). Numbers are right-aligned with tabular figures; the first column stays fixed while the table scrolls sideways inside its own box on a phone. The note under it gives the row count, "showing the first 100 …" when the query returned more than the stored rows, and "the query stopped at its row limit" when `truncated`. **Copy** writes tab-separated text with the labels as header (in the click handler, in the shown order); **Download CSV** saves the stored rows with the column names as header (UTF-8 with BOM, formula-like text prefixed with `'`).
- **Chart** (`ChartPanel`) keeps `ChartRenderer` and the rule that charts are built in code. A switch offers only the types in `chartSpec.alternatives` (built by `chartAlternatives` in `build-chart-spec.ts`: bar and line share categories and series; one all-positive series of at most 8 categories can be a pie; a pie can be a bar; a scatter stays a scatter) plus a **Table** view of the chart's data; a spec without `alternatives` offers its own type and Table. Switching happens in the browser (`convertChartSpec`); nothing is sent to the server. **Download PNG** draws the chart's SVG with its computed styles and the title on a canvas in the card's background colour.
- **Status row** (`AnswerStatusRow`): verification chip, dataset count, the verified-query badge (hidden, in both layouts, when the answer's verification failed), **View SQL** and **Save as verified query** on the left; an `actions` slot on the right (`ChatMessage`'s `answerActions` prop) for answer feedback. **Save as verified query** (save icon, not the verified badge, so it does not read as a status) is offered to users with `ontologies:write`, except when the answer's verification failed (old messages with `passed: false` included); passed, inconclusive, skipped and unverified answers offer it. **View SQL** selects the message, opens the Insights panel and scrolls it to the SQL section (`insightsFocus.ts`: the element marked `data-insights-section="sql"`, else the panel's "SQL" heading, looked for while the traces load).
- Every button is at least 44 px high. Screenshots: `web-agent-answer-card-*` and `web-agent-answer-card-table-*` (`scripts/ux-screens/web.mjs`).

![An answer card with a headline, the How I read your question block and a bar chart](../ux/screenshots/web-agent-answer-card-desktop-dark.png)

*The answer card of a data answer. Sample data.*

**Standard and Deep research (DA4.16, #349).** The plus menu of the question box offers Standard (the default) and Deep research, which shows as a tag in the box with the hint "Deep research plans the work through your business concepts, runs several queries and returns a report with its evidence. Takes a few minutes."); the mode is sent with the question and returns to Standard. A research run shows `ResearchRunPanel` (brief, progress feed, findings as they arrive, elapsed time, queries against the cap, **Answer now**), and the finished message shows `ResearchReport` (direct answer, findings with status, chart and evidence, what could not be answered, assumptions, outside context, the brief; **View queries** opens Insights on the finding's queries). A completed Standard data answer offers **Investigate further**, which asks the same question in Deep research mode. Deep research has no switch (#540), so the choice is always there; the button is left out when the chat's ontology is unavailable. The share page renders the same report read-only. Details: `docs/specs/DATA_AGENT_RESEARCH.md`, "Web view as built". Screenshots: `web-agent-research-*`.

Hooks: `useDataAgent` (streaming), `useDataChat` (sends the mode, `answerNow`), `useDataAgentFeatures`, `useAgentPreferences`, `useChatShare`.

### Source map

| Area | Location |
|---|---|
| Graph, state, types, phase models | `apps/api/src/data-agent/agent/` (`graph.ts`, `state.ts`, `types.ts`, `phase-models.ts`) |
| Nodes | `agent/nodes/` (`router`, `planner`, `grounding`, `sql-builder`, `validate`, `executor`, `verifier`, `explainer`) |
| Prompts | `agent/prompts/` |
| Charts, conversation context | `agent/charts/`, `agent/conversation/` |
| Diagnostics: run context and signals (DIAG.1) | `diagnostics/` (`types.ts`, `build-run-context.ts`, `derive-signals.ts`, `trace-summary.ts`) |
| Diagnostics: bundle, redaction, rendering, service (DIAG.2) | `diagnostics/` (`bundle.types.ts`, `build-bundle.ts`, `redact.ts`, `render-markdown.ts`, `diagnostics.service.ts`) |
| Diagnostics: owner downloads (DIAG.3) | `diagnostics/` (`diagnostics.controller.ts`, `diagnostics-export.service.ts`, `diagnostics-http.ts`, `dto/diagnostics-query.dto.ts`) |
| Diagnostics: administrator list and export (DIAG.4) | `diagnostics/` (`admin-diagnostics.controller.ts`, `admin-diagnostics.service.ts`, `admin-diagnostics.sql.ts`, `diagnostics-enabled.guard.ts`, `outcome.ts`, `dto/admin-diagnostics-query.dto.ts`) |
| Join check, validated query, caveats, tracer, tokens | `agent/utils/` |
| SQL analysis and lineage (DA4.3) | `agent/sql/` (`sql-lineage.ts`), `apps/api/src/common/sql/sql-analysis.ts` |
| Evidence receipt and metric conformance (DA4.4) | `agent/evidence/` (`types.ts`, `build-evidence.ts`, `metric-equivalence.ts`), `agent/verification/metric-conformance-check.ts` |
| Attributes without data, the three modes (#1233) | `agent/partial-answer/` |
| Answers on an ontology without a semantic model (#1232) | `agent/business-only/` |
| Suggested questions (DA4.22) | `agent/suggestions/follow-ups.ts`; starter questions in `../ontologies/suggestions/` (`dimensions.ts`, `starter-questions.ts`, `starter-questions.service.ts`) |
| Fan-out guard and code checks (#116) | `agent/utils/fan-out.ts`, `agent/verification/checks.ts` |
| Service and controllers | `data-agent.service.ts`, `data-agent.controller.ts`, `agent-stream.controller.ts`, `agent/agent.service.ts` |
| Answer feedback, review queue, answer audit (DA4.18) | `feedback/` (`answer-feedback.service.ts`, `answer-feedback.controller.ts`, `answer-feedback.types.ts`) |
| Answer reviews (DIAG2.3) | `feedback/` (`answer-review.service.ts`, `answer-review.controller.ts`, `answer-review.dto.ts`, `answer-review.types.ts`) |
| Question usage (QU.2, QU.3) | `usage/` (`answer-usage.recorder.ts`, `usage-model-facts.ts`, `derive-usage.ts`, `answer-usage.store.ts`) |
| Grounding | `apps/api/src/ontologies/grounding/` |
| Join path resolver | `apps/api/src/ontologies/join-paths/` |
| Value index, verified queries | `apps/api/src/ontologies/value-index/`, `apps/api/src/ontologies/verified-queries/` |
| Graph and vector access | `apps/api/src/ontologies/neo-ontology.service.ts`, `apps/api/src/neo-graph/neo-vector.service.ts` |
| Warehouse access | `apps/api/src/discovery/`, `apps/api/src/connections/drivers/`, `apps/api/src/connections/pool/` |
| Benchmark | `apps/api/test/benchmark/` (command-line runner), `apps/api/src/benchmarks/` (product: packs, grading, trial executor) |
| Architecture tests | `apps/api/test/architecture/` |

---

## 17. Diagnostics

Epic #514 aims at one portable record per answer: what it ran with and what happened.

| Step | State |
|---|---|
| DIAG.1 (#515): run context and derived signals stored in `metadata.diagnostics` | done |
| DIAG.2 (#516): the diagnostic bundle, redaction, Markdown and JSONL rendering, `DiagnosticsService` | done |
| DIAG.3 (#517): download routes for the chat owner and the `dataAgent.diagnostics.enabled` switch | done |
| DIAG.4 (#518): list and export for administrators, permission `data_agent:diagnostics` | done |
| DIAG.5 (#519): trace retention ([Retention](#retention)) | done |
| DIAG.6 (#520): downloads in the chat, the Administration > Diagnostics page (now **Answers**, #976) and the settings form ([Web](#web)) | done |
| DIAG.7 (#521): the `app data-agent diagnostics` CLI commands ([CLI](#cli)) | done |

A bundle is returned only by the owner's routes and the administrator routes (see "Endpoints").

The code is in `apps/api/src/data-agent/diagnostics/`. It makes no model call and changes no prompt. Bundles are built from the database by `DiagnosticsService`. The export services also read it, to check access, select answers and write audit rows.

### Stored shape

```
metadata.diagnostics = {
  context: {
    schemaVersion: 1,
    commit,                 // KNECTA_GIT_SHA, as the About page reads it; null when not recorded
    mode,                   // 'standard' | 'deep_research'
    provider,               // the type of the provider
    modelsByPhase: { <phase>: { model, reasoningEffort, temperature? } },
    settings: {
      dataAgent,            // the effective `dataAgent` block, defaults filled in
      agentConfig,          // the configuration the run was given: that of its model, else the `agentConfigs.dataAgent` entry; or null
    },
    versions: {             // what the answer read (#543); no key on older messages
      semanticModelId,
      semanticModelVersion,
      ontologySourceModelHash,
      ontologyOutOfDate,
      businessLayerVersion,
      graphVersion,
    },
  },
  signals: [{ code, phase?, stepId?, count?, name? }],
  sqlErrors?: [{             // #544; absent when nothing was recorded; at most 100
    kind,                   // 'answer' | 'simple_query' | 'reconcile' | 'corroboration' | 'combine' | 'exploration'
    stepId, subQuestionId, queryId,   // each may be null
    attempt,                // 'first': a repair replaced the statement; 'final': it ended with this error
    stage,                  // 'validate' | 'execute'
    engine,                 // postgresql | mysql | sqlserver | snowflake | databricks | duckdb | llm | null
    category, engineCode, identifiers,  // see "Error categories and call structure"
  }],
}
```

A `sqlErrors` message is classified when it is recorded and then dropped: no entry holds a text. It keeps what no other field does: the first attempt's error when a repair replaced the statement, and the driver's error code. Recording never changes or fails a run.

A value of `versions` that cannot be read is null and never fails or delays the answer. How to read them: [Grounding decisions](#how-to-read-them).

`modelsByPhase` is empty when the run ended before the models were built. `temperature` is absent when the request left it out. A benchmark trial's `agentConfig` is the configuration built for its arm.

### Snapshot rules

`snapshotSettings` copies both settings objects under these rules.

| Value | Stored as |
|---|---|
| Boolean, `null`, finite number | as is |
| String of at most 100 characters | as is |
| Longer string | dropped |
| List | `<key>Count`, its length (`valueIndex.denyPatternsCount`, never the patterns) |
| Nested object | the same rules, at most 6 levels |
| Anything else | dropped |
| Key that could name a secret (`secret`, `password`, `passwd`, `credential`, `apiKey`, `accessKey`, `privateKey`, `authorization`, `bearer`, `cookie`, `dsn`) | dropped, whatever the value |

Model names and efforts in `modelsByPhase`, and `provider`, are cut at 100 characters.

### Signals

A signal holds a code, and at most a phase, a step id, a count and a name defined in code. It never holds a value, a phrase, a question, SQL or an error text. Signals with the same code, phase, step and name are merged and their counts added. `count` is absent when it is 1. The list follows the order of this table.

| Code | Meaning | Source fields | `name` values |
|---|---|---|---|
| `repair_used` | a statement was repaired | `routing.repairs`, `stepResults[].repaired`; Deep research: `executedQueries[]` of kind `answer` or `combine` with origin `repaired` | none |
| `fallback_taken` | a declared fallback answered | `routing.escalated`, `discovery.retrievalMode` `lexical`, `answerCheck.outcome` `fallback`, `research.report.writer` `rows`, `research.reflections[].fallback`, `research.scope.toolsUnavailable`, `research.subQuestions[].investigation.fallback` | `route_escalated`, `lexical_retrieval`, `answer_rows`, `report_rows`, `reflection`, `concept_tools_unavailable`, `investigation_pipeline` |
| `stream_fallback` | a call meant to stream did not | trace `streamFallback` (or the mark in a stored trace's purpose) | `not_streamed`, `stream_error` |
| `llm_retry` | a model call was requested again; `count` is the extra requests | trace `attempts`, and a step's second call after a reply that did not match its schema (a `purpose` ending `_retry`, not a valid reply a check sent back); with no traces, `llm_retry` activity events | none |
| `llm_timeout` | the last attempt of a call was stopped: a time limit, or blank text only | the trace's `timeout` (the kind), `llm_timeout` activity events, `error` or `reason` `llm_timeout` with `failedPhase` | none |
| `degenerate_output` | an attempt was stopped because the reply went on with blank text only; `count` is the attempts stopped (DA6.2) | trace `degenerateOutput`; with no traces, `llm_retry` activity events with reason `degenerate_output` and `llm_timeout` with kind `degenerate` | none |
| `slow_call` | a call took at least `dataAgent.activity.slowCallSeconds` | trace `durationMs`; with no traces, `llm_slow` activity events | none |
| `result_truncated` | a result was cut at its row cap | `stepResults[].sqlResult.truncated`; Deep research: `research.report.findings[].truncated` | none |
| `guard_fired` | an answer-time guard acted or found something | `routing.conceptCoverage`, `routing.ambiguousDate`, `routing.competingMeasures`, `stepResults[].emptyResultProbe` and `metricRepair`, `requirements`, `answerCheck`, `research.report.answerCheck`, `guards.metricConformance`, `guards.sourceChanges.matched`, `guards.datasetsOnly.refusedStatements`, `periodCoverage.overlap` `none` or `partial`, `fanOut[]` (`fan_out` or `multi_fact`) | `conceptCoverage`, `ambiguousDate`, `competingMeasures`, `emptyResultProbe`, `requirementsCheck`, `answerNumbers`, `metricConformance`, `sourceChanges`, `periodCoverage`, `fanOut` |
| `check_inconclusive` | a check could not run or decide | `verificationReport.status`, `evidence.checks[]` (and each finding's), `guards.metricConformance.checked`, `guards.sourceChanges.checked`, `guards.datasetsOnly.inconclusive`, `routing.conceptCoverage.checked`, `routing.competingMeasures.checked`, `requirements.checked[]`, `stepResults[].emptyResultProbe.outcome`, `periodCoverage.overlap` `inconclusive`, `joinPlan.steps[].joinCheckSource` `declared`, `research.corroboration[]` | `verification`, `verification_skipped`, `evidence_check`, `metricConformance`, `sourceChanges`, `conceptCoverage`, `competingMeasures`, `requirementsCheck`, `emptyResultProbe`, `periodCoverage`, `join_check`, `total_check`, `second_route` |
| `clarification_asked` | the run ended with questions; `count` is the questions | status `clarification_needed` or `clarificationQuestions` | none |
| `cannot_answer` | the run ended without an answer the ontology can give | `cannotAnswer`, `research.scopeOutcome` | `sql_generation_failed`, `no_matching_data`, `no_data_yet`, `source_changed`, `read_only`, `dataset_query_refused` (section 19) and the reasons of section 18; any other reason has no name |
| `budget_exhausted` | a Deep research cap stopped the run | `research.report.stoppedBy` | `maxSubQuestions`, `maxQueries`, `maxLlmCalls`, `maxConceptToolCalls`, `maxDurationSeconds`, `budgetUsd` |
| `submit_rejected` | the checks did not accept a submitted statement of the investigation loop; `count` is the submits (#859) | `research.subQuestions[].investigation.rejected[]` | none |

`guard_fired` for `emptyResultProbe` means the probe ran (a query returned no rows), whatever it found.

### When it is written

- Standard and Deep research runs, from the web chat, MCP `ask_question` and benchmark trial chats. Trials store it although they store no `metadata.activity`.
- On complete and clarification messages, and on the failures the agent service stores: no datasets, planning failed, time-out, research failed or unavailable, and an error raised while the graph runs.
- A failure to build it never fails an answer. The metadata is stored without it, and the log line holds the message id only.
- It does not depend on `dataAgent.activity.enabled`.

### Who sees it

The stored `metadata.diagnostics` is part of the message metadata, so the chat owner receives it with the chat's messages and in `message_complete`, without `context.versions.semanticModelId` (ACC.7). The public share view and the MCP `ask_question` result are built from a list of allowed fields that does not include it. An administrator with `data_agent:diagnostics` sees its signal codes in the list and reads it inside a bundle. The one-answer route of [Answers](ANSWERS.md#routes) leaves `metadata.diagnostics` and `metadata.activity` out for a reviewer of another person's answer.

### Known gaps

- A run that throws before the graph starts (for example during grounding) stores no diagnostics.
- The benchmark's schema-only control arm gets none.
- Deep research sub-runs keep their step results in graph state. Their guards (empty-result probe, metric repair, fan-out) and checks outside the findings' evidence give no signal. Their repairs and truncation are seen only through `executedQueries` and `findings`.
- `slow_call` uses the total duration of a call, retries and waits included. It is not the time without a fragment that triggers `llm_slow`.

### The diagnostic bundle

A bundle is one versioned document about one assistant message. It is built on request from stored data: the message and its metadata, the chat row, the question, the message's `llm_traces` rows and its feedback rows. Nothing new is stored.

JSON is the source of truth. The shape is a Zod schema (`DiagnosticBundleSchema` in `bundle.types.ts`). `header.schemaVersion` is `1`. It versions the bundle and is separate from the version of the stored run context.

A missing or old metadata key becomes `null` or an empty list, never an error. In the table, `metadata` is the assistant message's metadata.

| Section | Content | Source |
|---|---|---|
| `header` | schema version, level, generation time, message, chat, ontology and owner ids, creation time, benchmark flag, `answerModel` (display names of the model and its provider, null on older messages), run context (with `versions`; an older message's context has no such key) | message and chat rows, `metadata.diagnostics.context` |
| `question` | the question's text, id and time | the latest user message of the chat created no later than the answer |
| `outcome` | status, outcome, mode, tier and routing, duration, LLM calls, tokens, cost, error and failed phase, "cannot answer", clarification questions, datasets used, follow-up kinds | message status, `metadata`; cost from the trace rows and the price table (`benchmarks.prices` overrides); without traces, the research budget's cost figure |
| `timeline` | start time, phases with duration and model time, activity events | `metadata.startedAt`, `metadata.activity`, trace rows |
| `plan` | intent, metrics, dimensions, filters, time window, grain, ambiguities, acceptance checks, required concepts, step count | `metadata.plan` |
| `grounding` | retrieval and pack datasets, join plan, verified examples (ids and scores), verified query used, `decisions` (null on older messages) | `metadata.discovery`, `joinPlan`, `verifiedExamples`, `verifiedQueryUsed` |
| `steps` | per step: SQL (executed, original, repaired, reconcile), repair, error, `errorInfo`, `firstErrorInfo`, row count, columns, truncation, Python output length and chart count, chart type, empty-result probe, metric repair | `metadata.stepResults`, `plan`, `executedQueries`, `toolCalls` |
| `sqlErrors` | the recorded SQL errors; empty on messages recorded before #544 | `metadata.diagnostics.sqlErrors` |
| `queries` | every executed statement with engine, dialect, row count, duration, error, `errorInfo` and, for a probe of the investigation loop, `purpose` (removed at level `shareable`) | `metadata.executedQueries` |
| `checks` | verification report, guards, evidence receipt, data lineage, caveats | `metadata.verificationReport`, `routing`, `requirements`, `answerCheck`, `guards`, `fanOut`, `evidence`, `dataLineage`, `caveats` |
| `research` | scope outcome, `clarificationResolved` (#961), `periodDropped` and `periodSource` (#962; all three absent on older bundles), brief, sub-questions with location, `decisions` (null on older messages), finding, corroboration and `investigation` (counts and codes, #859), reflections, limits, budget, report; `null` in Standard mode | `metadata.research` |
| `toolCalls` | tracked tool calls: phase, step, name, arguments, rows returned by `query_database` | `metadata.toolCalls` |
| `llmCalls` | per model call: phase, purpose, model, prompts, response, tool calls, tokens, timing, error, `errorInfo`, reasoning summary, `structure` | `llm_traces` |
| `feedback` | rating, reason, comment, review state, user id | the answer feedback rows |
| `review` | root cause, expected outcome, datasets and concepts, corrected SQL, note, `tracesKept`, `reviewedAt`; no person; `null` when not reviewed (DIAG2.3) | the answer review row |
| `signals` | the stored signals | `metadata.diagnostics.signals` |
| `answer` | the final text and its length | the message's content |
| `redaction` | level, counts per rule, notes | the builder and the redaction |

`llmCalls` is `{ purged: true }` when [retention](#retention) deleted the traces. With the retention marker it also has `purgedAt` and `retentionDays`. Without a marker it is `{ purged: true }` when the message made model calls and none of its trace rows is left. Both levels keep it, and the Markdown says the traces were deleted.

The builder copies named fields only. It never reads these, so no bundle field holds result rows:

- result data and rows (`stepResults[].sqlResult.data`, `.rows`);
- Python stdout (only its length) and Python charts (only their count);
- chart data (categories, series, slices, points);
- the reconcile row (only whether one came back);
- the old and new literals of an empty-result repair (only column and operator);
- tool results (only the row count of `query_database`);
- research finding charts and the text of follow-up suggestions.

Concept definitions are also left out.

`grounding.decisions`, `research.subQuestions[].decisions` and `header.context.versions` are in the bundle at both levels: they hold names, scores, codes and version identifiers only ([Grounding decisions](#grounding-decisions-543)). Of an older message, `decisions` is null and `header.context` has no `versions` key. Markdown shows the decisions as tables: the datasets with their reasons, the omitted datasets, the concepts and the metrics. The additions leave `header.schemaVersion` at `1`.

### Levels

| Level | What it holds | Where it may go |
|---|---|---|
| `full` | the stored texts as they are | inside the deployment only |
| `shareable` | a redacted copy of `full` | meant to leave the deployment |

**`full` is not free of data values.** It copies the stored prompts, model replies and the answer text unchanged. The Explainer, the verifier and other calls that read results have result rows in their prompts. Planning prompts can hold value-index values. SQL literals, evidence filter values, finding statements, error texts, feedback comments, the review's note and corrected SQL, and reasoning summaries are also kept.

`shareable` reduces what leaves the deployment. It does not prove that no value is left (see "Residual risk").

### Redaction rules (`shareable`)

Redaction (`redactBundle`) works on a copy of the bundle, built from stored text. It never changes what the agent sends to a model, a prompt builder or the tracer.

| Rule | Applies to | Effect |
|---|---|---|
| SQL literals | step, query and probe SQL, metric expressions, fenced `sql` blocks and the "Previous queries" retry block in prompts, SQL fields of JSON replies and tool arguments | strings become `'?'`, numbers `0`, comments are removed (`--`, block comments, `#` for MySQL, `//` for Snowflake; with an unknown dialect, `#` too unless it is a JSON operator) |
| Double-quoted tokens | the same SQL | kept as identifiers for `postgresql`, `snowflake`, `duckdb` and `sqlserver`; masked as `"?"` for any other or unknown dialect. Backtick identifiers, and `[brackets]` for `sqlserver`, are kept |
| Question | `question.text` | sensitive values become `[value]`; nothing else changes |
| Free text written before results | plan, brief, clarification questions, lineage and evidence time window, grain and joins, planning prompts and replies, and similar | sensitive values become `[value]`; single-quoted literals (one line, up to 200 characters) become `'?'` |
| Numbers in structured JSON | JSON replies and tool arguments | become `0`, except under the keys in `STRUCTURAL_NUMBER_KEYS` (`id`, `stepId`, `dependsOn`) and, for concept tools, `CONCEPT_TOOL_NUMBER_KEYS` (also `limit`, `depth`) |
| Text written by code about a result | warnings, caveats, check details, code-written check messages, fan-out reasons | as above, and numbers become `0` (a number after "step" stays). The example row of a failed grain check is removed. The column list of a grain check that could not run (`(columns: ...)`) is replaced by `[column]`. Some texts are removed when they look like an error text |
| Model-written checks | verification and evidence checks whose name code does not define, and evidence checks repeating a model-written message | name becomes `llm_check`; message or detail removed. A verification message not written by code is removed even under a code check name |
| Result column names | step, reconcile and finding columns | kept only when the name is an identifier of the redacted SQL of its own step or query; else `[column]` (a step column also loses its label). Columns of `SELECT *` are therefore masked |
| Errors and one-token texts | step, query, reconcile, run and model call errors, "cannot answer" reason and detail, finding and unanswered reasons | a one-token text is kept only when it is in `KNOWN_CODES`; other error texts are removed. `errorInfo` stays next to them ([below](#error-categories-and-call-structure-544)) |
| Activity events | `timeline.events` | numbers, booleans and name-like strings stay; other strings are dropped; reasoning summary text is dropped |
| Omitted | feedback comments, the review note, reasoning summaries, evidence filter values | replaced by the `omitted` marker |
| Answer review | `review` | the corrected SQL gets the SQL literal rule, in the dialect of the connection that the corrected SQL reads, and is replaced by `unparseable` when its literals cannot be delimited; the note is omitted; cause, outcome, dataset and concept names, `tracesKept` and `reviewedAt` stay |
| Answer | `answer.text` | removed, except for a clarification, which is cleaned as free text. `chars` stays |
| Written from result rows | finding statements, reflection reasons, dropped and unanswered texts, outside context, caveats that quote the verification diagnosis | removed (`contains_result_values`); a known code as an unanswered reason stays |
| Sub-questions added by a reflection | their text and purpose | removed; the same text repeated in other cleaned text becomes `[redacted: written from results]` |

**A new agent code** (reason, error or outcome written into message metadata) must be added to `KNOWN_CODES` in `redact.ts`, or `shareable` masks it.

**Sensitive values** are the value-index values of the chat's ontology, plus the literals the message itself recorded: evidence filter values (research findings included; a list is also split into its single literals) and the old and new literals of empty-result repairs. A value matches case-insensitively on word boundaries, with any run of whitespace as one space. A value shorter than 3 characters is replaced only between quotes. A value with no letter or digit cannot be matched. A value longer than 40 words is matched on its first 40.

**Prompt blocks that are cut** from planning prompts:

| Block | Effect |
|---|---|
| "Column Values (from the value index)" | removed whole |
| "REVISION REQUIRED" (verifier diagnosis) | removed up to the template's "Rules" heading |
| "Conversation so far" (research scope) | removed up to the template's next heading |
| "Previous Conversation" | previous data turns kept (SQL literals replaced); recent messages removed |
| "Escalated from the Fast Path" (Planner) | removed to the end of the message |
| "Previous queries" (SQL Builder retry) | kept, with each statement's literals replaced; the message is removed if the block cannot be read |

**What survives in `llmCalls`.** Phase, purpose, model, tokens and timing always stay. Text depends on the phase:

| Call | Prompts and response |
|---|---|
| `router`, `planner`, `sql_builder`, `research_scope` | kept, cleaned by the rules above (schema text included) |
| simple tier repair (`validate`, purpose `simple_query_repair`) | kept and cleaned; the messages after the replayed reply that carry the check failures are removed (`error_text`) |
| SQL repair (`executor`, purpose `sql_repair_step_*`) | the system prompt is kept and cleaned; other messages are removed (`error_text`); the response is `see_steps_sql` |
| everything else, including `explainer`, `verifier`, research reflect, report, combine and outside context, the benchmark control arm and any phase added later | prompts, response and tool arguments removed (`contains_result_values`) |

A removed prompt or reply also has a `structure` ([below](#error-categories-and-call-structure-544)).

In tool arguments, SQL is redacted for `query_database`, and its other strings and numbers are cleaned; concept tool arguments are cleaned the same way; `run_python` code and arguments of unknown tools are removed.

**Fail closed.** When a text cannot be cleaned, it is replaced by the marker `{ redacted: true, reason }`.

| Reason | When |
|---|---|
| `contains_result_values` | the text embeds result rows or is written from them, including the detail of a model-written check |
| `error_text` | an engine, provider or exception message, or a one-token text not in `KNOWN_CODES` |
| `unparseable` | SQL with an unclosed string, dollar quote or quoted identifier; a backslash before a quote when the dialect does not say whether it escapes; a prompt block whose end is not found; an unbalanced `sql` fence; a model reply with SQL outside a fence; tool arguments that are not JSON |
| `sensitive_values_unavailable` | the value list could not be loaded, so every free text is removed. SQL is still shown with its literals replaced; names and codes stay |
| `see_steps_sql` | a repair reply whose statement is already in `steps` or `queries` |
| `unknown_tool_arguments` | arguments of a tool the redaction does not know |
| `model_written_code` | Python a model wrote from result data |
| `omitted` | a field this level leaves out |

An unparseable SQL field inside a JSON reply becomes the string `[redacted: unparseable]`, not a marker object.

`redaction.counts` and `redaction.notes` say what was done.

### Error categories and call structure (#544)

Both say something about a text that `shareable` removes. Neither copies it, and no prompt or reply changes.

**`errorInfo`** is `{ category, engineCode, identifiers }` (`error-info.ts`):

| Bundle field | Next to |
|---|---|
| `outcome.errorInfo`, `steps[].errorInfo`, `steps[].reconcile.errorInfo`, `queries[].errorInfo`, `llmCalls[].errorInfo` | the `error` |
| `outcome.escalationErrorInfo`, `outcome.routingViolationsErrorInfo` (one per violation), `outcome.cannotAnswer.detailErrorInfo` | the escalation reason, a violation, the "cannot answer" detail; null when not a recognised error |
| `steps[].firstErrorInfo` | no text: the first attempt's error of a step that was repaired |
| `sqlErrors[]` | no text: each entry is an `errorInfo` with the stored fields above |

| `category` | Meaning |
|---|---|
| `unknown_column` | the statement names a column that is not there |
| `unknown_table` | the statement names a table, dataset, schema or database that is not there, or may not be read by it |
| `ambiguous_column` | a column name matches more than one table |
| `syntax` | the engine could not parse the statement |
| `type_mismatch` | types that do not combine, or a value that cannot be converted |
| `group_by` | wrong grouping or use of an aggregate |
| `permission` | access denied |
| `timeout` | a statement, lock, session or model call time limit |
| `connection` | the engine or provider could not be reached, or refused the login |
| `resource_limit` | memory, connection, size, quota, rate or context limit |
| `read_only` | the read-only validator, a read-only session or the combine rules refused the statement |
| `undeclared_join` | the join check refused a join that is not a declared relationship |
| `other` | not recognised |

`outcome.error` that is a code (`no_datasets`, for example) gives `other`.

Why it is safe to share:

- A message is recognised only by a fixed pattern anchored at its start, so quoted values and echoed statements further on decide nothing.
- `engineCode` is the driver's code when it has the shape of the engine's codes, else a listed code at the start of the message.
- `identifiers` (at most 10 dataset, source table and field names) are read only from the position where the engine prints an identifier, never a value's, are kept only when the semantic model holds them, and are spelled as the model spells them.

**When it exists.** Categories are derived when the bundle is built, so older messages have them too: from the stored text, with names matched against the ontology's **current** semantic model (none when it cannot be read). `sqlErrors`, `firstErrorInfo` and a driver code that is not in the text exist only for answers given after #544 shipped. `sqlErrors` names come from the run's context pack.

**`llmCalls[].structure`** (`call-structure.ts`, `template-lines.ts`) describes a call whose prompt or reply was removed, the repair calls included:

| Field | Content |
|---|---|
| `template` | the prompt template's name in code; null for an unknown call |
| `promptChars`, `replyChars` | lengths |
| `messages[]` | `role`, `chars`, `headings` and `instructions`: only lines that equal a fixed line of the template |
| `reply.format`, `reply.headings` | `empty`, `json` or `text`; the fixed headings the template asks for (research report) |
| `reply.shape` | keys defined in code, enum codes, booleans, list counts, `text` for a string; only the research reflection has a schema, else null |
| `checks` | verifier only: `requested` (acceptance checks asked for) and, on the last verifier call, `results` (`name`, `outcome`; a model-named check is `llm_check`) |

The fixed lines come from rendering each prompt builder with marker inputs and keeping the lines that hold none. `structure` is null at level `full`, on planning calls (their text is kept) and when the sensitive values could not be loaded.

**Not covered.**

- Errors of the empty-result probe and its repair run, Python errors and runs that throw before the graph starts add no `sqlErrors` entry.
- `steps[].firstErrorInfo` reads `answer` entries only. A repair by the simple tier's check is a `simple_query` entry in `sqlErrors`, not on the step.
- Only the PostgreSQL and Snowflake dry runs return the driver's code; for other engines a dry-run code is whatever the message starts with.
- Combine entries name no identifier.
- A message in no listed pattern, such as a translated one, is `other` unless its code is known.

### Residual risk

A `shareable` bundle can still hold information about the data. Read it before sending it out.

- Schema text is kept: dataset YAML, descriptions and business terms in prompts. So are dataset, concept and metric names, column names that the SQL names and their labels, ids (the owner's user id included) and the settings snapshot.
- A value typed in the question survives unless it is in the value index or was recorded as a literal of this message. With the value index empty or disabled, no value-index value is removed from the question; only recorded literals are. The index covers only some text columns.
- Numbers are kept in the question, the plan, the brief and other free text.
- A literal in double quotes in prose is not masked.
- A value that is also a common word is replaced wherever it appears, so some wording is lost.
- A name-like string in an activity event is kept.
- In a Deep research sub-run, a model-written check under a code check name keeps its detail, with numbers masked.
- Engine error texts are dropped. What is left is `errorInfo`, codes and signals; the message itself needs level `full`.
- `structure` gives the length of every removed prompt and reply, which grows with the data it held, and which conditional lines of the template were sent.

### Markdown and JSONL

`renderBundleMarkdown` renders the same object, so what a level removed is absent there too. A marker renders as `_[redacted: reason]_`. Prompts, responses and the answer are in collapsed blocks. `errorInfo` follows its error text, and a call's `structure` follows its response.

Order: title and summary table; question (with error, "cannot answer", clarification questions and escalation); signals; timeline; grounding; plan (when present); steps; executed queries; SQL errors (when any); checks and caveats; research; feedback; review (when there is one); tool calls; model calls; answer; redaction.

`renderBundlesJsonl` writes one bundle as JSON per line, for many answers.

### `DiagnosticsService`

Exported by the Data Agent module. The owner's routes call it through `DiagnosticsExportService`, the administrator routes through `AdminDiagnosticsService` (below).

| Method | Returns |
|---|---|
| `getMessageBundle({ chatId, messageId, level, authorisedAs })` | the bundle of one assistant message; 404 for an unknown chat, or a message that is not an assistant message of that chat |
| `getChatBundles({ chatId, level, authorisedAs })` | the bundles of the chat's assistant messages, oldest first, without those still `generating` |
| `streamOntologyBundles({ ontologyId, messageIds, level, authorisedAs, batchSize? })` | an async stream of bundles in the order of `messageIds`; `authorisedAs` must be `administrator`; a message that is not a finished assistant message of a non-benchmark chat of the ontology is left out |

- **It performs no access check.** The caller must check first. `authorisedAs` (`chat_owner` or `administrator`) records which check was made; it is logged, not verified.
- **Sensitive values** are loaded only for `shareable`: the distinct `ontology_field_values` of the chat's ontology, plus the message literals above.
- **Cap and fail closed.** At most `maxFieldsPerOntology` x `maxValuesPerField` values (`dataAgent.valueIndex`), never over 250,000. Over the cap, or when the read fails, redaction runs with no list and removes every free text. A partial list is never used.
- **Logs** hold ids, level, `authorisedAs`, counts and timings. Never a question, SQL, a prompt, a value or a bundle.

### Web

![The Administration Answers page with an ontology and a period selector, four figures, filters, a Download button and a table of answers](../ux/screenshots/web-admin-answers-desktop-dark.png)

*Administration, Answers. Sample data.*

The downloads (DIAG.6, #520) and the administrator page, now **Answers** (ANS.5, #976; [`ANSWERS.md`](ANSWERS.md)). The menu pattern, layout and screenshot shots: [`docs/UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md), §9.5b and §9.7k. Code: `apps/web/src/components/diagnostics/`, `components/answers/`, `services/diagnostics.ts`, `services/answers.ts`, `pages/admin/AnswersPage.tsx`.

**Choosing a file.** Every download opens the same menu: first the level, "Safe to share" (`shareable`, selected on each opening) or "Full" (with the warning that the file can hold data values), then the format.

**Chat owner.**

| Where | Covers | Formats |
|---|---|---|
| Insights panel, **Download diagnostics** | the answer the panel shows | JSON, Markdown |
| Chat header, More menu, **Download chat diagnostics** | every finished answer of the chat | JSON Lines, Markdown |

- Both need `diagnostics: { enabled: true }` from `GET /api/data-agent/features`.
- Neither is offered on a benchmark trial chat or on the public share view.
- The Insights button is hidden while an answer is being written. The menu item stays; the API leaves out a message that is still `generating`.

**Administrator** (Administration > **Answers**, `/admin/settings/answers`, `data_agent:diagnostics`). The list of an ontology's answers has a **Download** menu with the diagnostics of the filtered answers (JSON Lines or Markdown, at most the newest 500; the page says when it was cut). The page is specified in [`ANSWERS.md`](ANSWERS.md). The old address `/admin/settings/diagnostics` redirects there.

**Settings.** `dataAgent.diagnostics` (the switch and `retentionDays`) is edited at Administration > Answers > **Settings** ([`ANSWERS.md`](ANSWERS.md#settings)). Saving needs `system_settings:write`.

**Purged traces.** When a message carries `metadata.diagnostics.tracesPurgedAt`, the Insights panel's LLM Traces section says "Traces deleted after N days" (or "after the retention period"), above any traces that are left.

### Endpoints

`DiagnosticsController` serves the owner's downloads (DIAG.3, #517). Parameters, headers and status codes: [`docs/API.md`](../API.md), "Diagnostics downloads".

| Route | Formats |
|---|---|
| `GET /api/data-agent/chats/:chatId/messages/:messageId/diagnostics` | `json` (default), `md` |
| `GET /api/data-agent/chats/:chatId/diagnostics` | `json` (default), `jsonl`, `md` |

- **Access** is decided in `DiagnosticsExportService`, before `DiagnosticsService` is called: the switch first, then the chat must be the caller's and not a benchmark trial chat. Each failure is 404. Both routes need `data_agent:read`.
- **Level** is `shareable` by default, or `full`.
- **Switch.** `dataAgent.diagnostics.enabled` (default true). Off, both routes answer 404 and `GET /api/data-agent/features` reports `diagnostics: { enabled: false }`. Recording `metadata.diagnostics` does not depend on it.
- **Limit and audit.** 20 downloads per user per minute across both routes (429), counted over all API processes. Each download writes `data_agent.diagnostics_exported` with ids, level, format, message count and scope only.
- No MCP tool and no share view returns a bundle.

#### Administrator routes (DIAG.4, #518)

`AdminDiagnosticsController` serves every user's diagnostics on one ontology. Parameters, headers and status codes: [`docs/API.md`](../API.md), "Administrator diagnostics".

| Route | Formats |
|---|---|
| `GET /api/ontologies/:id/diagnostics` | paged JSON summaries |
| `GET /api/ontologies/:id/diagnostics/export` | `jsonl` (default), `md` |
| `GET /api/ontologies/:id/diagnostics/:messageId` | `json` (default), `md` |

- **Access** is `data_agent:diagnostics` (Admin only). `DiagnosticsEnabledGuard` answers 404 while the switch is off, after authentication and the permission check and before parameters are validated. Every read is scoped to the ontology of the route and to chats with no `benchmark_id`.
- **Scope of the list and export.** Assistant messages whose status is not `generating`, newest first (`created_at`, then id). The index `data_chat_messages (chat_id, role, created_at)` supports the query.
- **What the filters read.** All values are bound parameters (`admin-diagnostics.sql.ts`).

| Filter | Reads |
|---|---|
| `from`, `to` | `data_chat_messages.created_at` |
| `userId` | `data_chats.owner_id` |
| `outcome` | `status` and `metadata.cannotAnswer`, `metadata.error` |
| `mode` | `metadata.mode` and `metadata.research` |
| `rating` | the feedback rows of the ontology, read through Prisma and passed to the query as message ids |
| `signal` | `metadata.diagnostics.signals` |

- **Outcome and mode** (`outcome.ts`, mirrored in SQL; change both together). Status `failed` is `error`, `cancelled` is `stopped` and `clarification_needed` is `clarification`, whatever the metadata says. Then a recorded `cannotAnswer` is `cannot_answer`, a recorded `error` is `error`, and anything else is `answer`. The mode is `deep_research` when `metadata.mode` says so or `metadata.research` is an object, else `standard`.
- **Where the list values come from.** The list reads columns and a few metadata paths only, never the content, the whole metadata or a trace body. `tier` is `metadata.routing.tier` and `durationMs` is `metadata.durationMs`. `llmCalls` is `metadata.llmCallCount`, else the count of `llm_traces` rows, else null. `costUsd` is `metadata.research.budget.costUsd` when `costKnown` is true, else null: the list prices no trace. `rating` and `reviewRequested` come from the feedback rows of the listed messages (any `down` wins). `signals` is the distinct known codes of `metadata.diagnostics.signals`; an answer with no stored diagnostics has none.
- **Export.** At most 500 ids are selected, then `streamOntologyBundles` builds them 20 at a time while the response is read, so memory does not grow with the export. Price overrides and, for `shareable`, the ontology's sensitive values are loaded once per export. Messages, traces, feedback and reviews are loaded per batch.
- **Count header.** `X-Diagnostics-Count` is the number of answers selected when the request started. A message deleted while the file is sent is left out, so the file can hold fewer bundles. A failure part way ends the download short; the log holds ids and counts only.
- **Limit and audit.** 10 exports and 20 single-answer downloads per user per minute, counted over all API processes and apart from the owner routes; the export count is shared with the [Answers downloads](ANSWERS.md#the-spreadsheet). An export writes `data_agent.diagnostics_exported` (`scope: ontology`); one answer writes `data_agent.diagnostics_viewed`. The list is not audited.

### CLI

`app data-agent diagnostics show|chat|list|export` (DIAG.7, #521; `tools/app/src/commands/data-agent.ts`) calls the routes above and computes nothing itself: `show` and `chat` use the owner's routes, while `list`, `export` and `show --ontology` use the administrator routes. Commands, options and errors: [`tools/app/README.md`](../../tools/app/README.md#data-agent-diagnostics).

### Retention

A daily job deletes old traces, so that `llm_traces` does not grow without bound (DIAG.5, #519; `trace-retention.service.ts` and `trace-retention.task.ts`). The period is `dataAgent.diagnostics.retentionDays`: default 90; `0` keeps everything; otherwise 7-3650 ([SETTINGS.md](SETTINGS.md)). It does not depend on `diagnostics.enabled`.

**When.** Every day at 05:00, in the API process's time zone. A trace is deleted when its `created_at` is older than now minus the period.

**What is deleted.**

- `llm_traces` rows with a `message_id`: answers from the web chat, MCP and benchmark trials. Traces of semantic model runs are not touched; those of suggestions and drafts have their own job and setting ([SETTINGS.md](SETTINGS.md#traces-of-ai-suggestions-and-drafts-semanticmodeltraces-741)).
- `metadata.activity` of the messages whose rows are deleted.

**Kept messages (DIAG2.3).** A message whose [review](#answer-feedback-and-audit-da418-351) has `keep_traces` keeps its traces and `metadata.activity` and gets no marker, for as long as it is kept. It is off by default and set per answer. Setting it to false or removing the review puts the message back under retention at the next run. The select, the delete and the marker update all exclude kept messages (excluded in the select, so kept old rows do not fill every batch). Deleting the chat, message or ontology still removes everything, the review included.

**Marker.** The messages whose rows are deleted get `metadata.diagnostics.tracesPurgedAt` (the run's time) and `tracesRetentionDays` (the run's period). It is written once: a later run does not change it. No other metadata key changes, so context, signals, checks and SQL stay and a bundle still builds, with `llmCalls: { "purged": true, "purgedAt": "...", "retentionDays": 90 }`. A message recorded before diagnostics can have the marker with no `context` and no `signals`. Metadata that is not a JSON object is left alone.

**Batches.** At most 5,000 rows are selected per batch, oldest first. In one transaction the batch locks the messages of those rows (`FOR NO KEY UPDATE`, in id order), deletes every expired trace of those messages (so a batch can delete a few more than it selected) and marks them. A review write takes the same lock on the message row, so a message is purged whole before a review is saved, or not at all. One run does at most 200 batches (1,000,000 rows); the next run continues.

**Run status.** `purgeExpired()` returns one of these, and never throws:

| Status | Meaning |
|---|---|
| `completed` | The batches ran. `complete: false` means rows older than the cut-off may be left. |
| `disabled` | `retentionDays` is `0`. |
| `already_running` | The previous run of this process is still going. |
| `settings_unavailable` | The settings cannot be read, or the stored value is not valid. Nothing is deleted. |
| `failed` | A batch failed. The batches before it stay committed. |

**Audit.** A run that deleted at least one row writes `data_agent.traces_purged`, with no actor, `targetType: data_agent`, `targetId: llm_traces` and meta `{ tracesDeleted, messagesAffected, cutoff, retentionDays, batches, complete }`. A failed audit write only logs.

**Logs** hold the status, counts, the period, the cut-off, timings and, on an error, its class and code. Never a prompt, a response, a question or a message id.

**Several API instances.** The overlap guard is per process. Two instances running at the same time is harmless: the statements can be repeated and the marker is written once.

**After deletion.** `GET .../messages/:messageId/traces` returns an empty list for a purged message. Its metadata says why. A message can be marked while some of its rows are newer than the cut-off. Until a later run deletes them, the route returns those rows, and a bundle already says `purged`.

---

## 18. Answers across connections

![An answer built from two connections, its How I read block naming both and saying they are joined in Knecta, above a bar chart](../ux/screenshots/web-agent-cross-connection-desktop-dark.png)

*An answer that reads two connections. Sample data.*

A semantic model can read several connections ([SEMANTIC-MODELS.md](SEMANTIC-MODELS.md#relationships-between-connections-645)). Since #649 the Data Agent answers on such a model in **both** modes, Standard and Deep research (owner decision, 2026-12-23). There is no switch. With one connection nothing in this section applies: routing, prompts, metadata and the number of model calls are unchanged.

One rule shapes it all. **Code decides what each connection is asked for.** No model chooses a connection, and no SQL statement ever reads two. Each connection gets its own validated read-only query. The results are joined in an in-memory DuckDB session, only on the keys of a declared relationship.

Code: `agent/utils/source-routing.ts`, `agent/combine/`, `../ontologies/sources/answer-sources.ts`.

### Which connection a statement runs on

- Each dataset has one source key, from the graph or else from the stored model. An unknown source is never guessed.
- Every statement is routed by the tables it reads: the step query, a repaired query, a conformance repair, the reconcile query and the empty-result probe. A statement that reads another connection than its step, or whose connection cannot be told, is not sent (`connection_unknown`, or one of the reasons below). It gets no repair.
- SQL is written, checked and repaired in the dialect of the connection it runs on. The Router and Planner prompts list each connection with its datasets, and say that one statement reads one connection. Verified examples name theirs.

### Which relationships can join an answer

A relationship between two connections may join an answer only if it is in the model, not rejected, and either passed its check or was accepted by a person. Otherwise the answer is refused and names it (`connection_link_not_checked`).

The join path resolver looks inside one connection first. It goes across only when one connection cannot hold the step. A join path is at most 6 relationships long (section 4).

### Splitting a step

Grounding groups each SQL step by connection, in code (`combine/split-plan.ts`).

- Needed datasets in one connection: the step runs there, as before.
- Needed datasets in several connections: the step becomes one **part step** for each connected group of datasets of one connection, plus a **combine step** that keeps the step's number. Two groups can sit on the same connection.
- Plans where steps hand values to each other, or where steps that each fit one connection need several together, are first merged into one SQL step.
- The join tree with the fewest crossing relationships is used. If two or more are equally short, nothing runs (`several_connections`); the refusal asks to name one in the question.
- A key column that cannot be compared exactly (a date or a boolean) refuses too (`several_connections`).

In Standard mode, a question that needs several connections leaves the simple tier and takes the analytical path. No answer across connections is written by the simple tier.

### Part queries

The SQL Builder writes one query per part step, and no other SQL for the join. Each must:

- return the key columns unchanged under the aliases it is given, and group by them;
- return every column the combine needs, with the filters applied;
- have no `LIMIT`, top-N or `ORDER BY`;
- send only sums and counts for additive figures (a sum and a count for an average or ratio, distinct values as rows for a distinct count).

Code checks this (`combine/check-part.ts`). It fails closed: a query it cannot read is a problem. Problems and advice go back to the model in its single regeneration. A problem that stays refuses the answer (`combine_failed`). A join that crosses connections written inside one warehouse query is a join-check violation.

A part query runs through `runValidatedQuery` like any other statement. A `{{step<N>.<column>}}` value is passed only between steps of the same connection, never from a combine.

### The combine

The combine step runs `combine/linked-combine.ts` on the shared locked DuckDB session (`combine/locked-combine.ts`), the one Deep research uses (DATA_AGENT_RESEARCH.md, "Combine as built").

1. The part check is run again on the SQL that actually ran.
2. Each part's rows become a typed table `step_<id>`. A cut input is refused (`input_truncated`). Column types are decided by the shared loader: a decimal column loads as `DECIMAL(38, scale)` with every fraction digit kept (`DOUBLE`, not exact, when digits and scale pass 38), bytes load as `BLOB`, and dates are in UTC. A timestamp that arrives as a JavaScript `Date` keeps milliseconds only. This changed for answers across connections too (#676). The PostgreSQL driver reads `date` and `timestamp` without time zone as UTC, whatever the time zone of the API process.
3. Join keys are normalised as the relationship proof normalises them: numbers without an empty fraction, text trimmed and lower-cased, NULL never matches, decimals at a common scale. Inexact numbers, text against a fraction, dates and booleans are refused.
4. One model call writes the statement. It sees the table schemas and 5 sample rows, as data. It uses the `sql` phase's model, and one repair uses the repair model. It may answer `CANNOT_COMBINE: <reason>`.
5. The statement passes the read-only validator, a table check (only `step_` tables, no file or table functions), a dry run, and a join check (`combine/check-combine-joins.ts`). Tables join only on equality of the link's key between the two link tables. Cross joins, natural joins, comma joins and other equalities are refused. So is **fan-out**: an aggregate that would count rows more than once, re-aggregating an average, ratio, distinct or extreme value, and `SUM(DISTINCT)`.

**Time limit.** Each statement of the session (loading a table, building its keys, the key counts, the dry run, the run) may take 60 s (`COMBINE_STATEMENT_TIMEOUT_MS`). Waiting for the model does not count. Past the limit the DuckDB process is killed, there is no repair call, and the step fails with "the combine statement passed its time limit" (`combine_failed`).

A statement that still fails after the repair refuses the answer (`combine_failed`). The result is capped at 500 rows and marked `truncated` above that.

The Explainer and Verifier see only the answering steps, never the part steps. The requirements check does not run on a combined plan; its requirements are recorded as `inconclusive` (or `not_checked` for kinds the check never reads). A verifier diagnosis returned to the SQL Builder after a combine names the failed code checks only, never a value.

**Model calls.** A Standard answer across connections makes one call more than an analytical answer: the combine.

### Completeness

Every input of a combine is complete or the answer is refused. A part query returns at most `dataAgent.research.intermediateRowCap` rows (default 10000, 100 to 50000). The key is under `research` but applies in **both** modes. A cut input gives `input_truncated`, which names the connection, the datasets and the cap. Nothing is silently joined from part of the data. Single-connection steps keep the 500-row display cap.

### Refusals

`cannotAnswer` is `{ reason, detail, sourceKeys? }`. The answer text is written in code, with no model call, and `detail` is also a caveat. No query answers from one connection only.

| Reason | When |
|---|---|
| `several_connections` | Two or more equally short join ways across connections, or key columns that cannot be compared exactly. In Deep research also a step that named a value read from another connection |
| `connections_not_related` | No relationship path of at most 6 joins connects the datasets |
| `connection_link_not_checked` | The path needs a relationship between connections that neither passed its check nor was accepted by a person |
| `connection_unknown` | The connection of a dataset or a statement cannot be told |
| `cross_source_metric` | The question, plan or SQL uses a metric whose definition spans connections |
| `input_truncated` | A part result, or a result another step needs, was cut at its row cap |
| `combine_failed` | A part query or the combine statement could not be made correct, the model could not write it, or it passed its time limit |

**Still refused, whatever the mode:** a metric defined over several connections; a verified query over several connections (there is no stored form, [ONTOLOGY.md](ONTOLOGY.md#verified-queries-and-connections)); two equally short relationship paths across connections.

### Caveats, metadata and events

A combined answer always states, per combine step: that it joins data of several connections read at slightly different moments, with the connections, datasets and row counts. It adds a caveat when no key was read from a side, when no key matched (an empty join is not a real zero), or when rows read from one side had no match on an unfiltered other side.

| Metadata | Content |
|---|---|
| `sourcesUsed`, `crossSource` | `[{ sourceKey, label }]` of the statements that ran; `crossSource: true` with more than one. Absent with one connection |
| `stepResults[]` | `sourceKey`; `partOf` (a part step); `combine`: `inputs` (`stepId`, `sourceKey`, `datasets`, `rowCount`) and `links` (`relationship`, `from`, `to`, key columns, `matchedKeys`, `unmatchedRows`, `toFiltered?`). Names and counts only |
| `executedQueries[]` | `sourceKey`. The combine entry has `kind: 'combine'`, engine `duckdb`, `runnableOnSource: false` and no `sourceKey` |
| `evidence` | `queries[].sourceKey`; the crossing relationships of the combine in `joins` |
| `plan`, `joinPlan`, `cannotAnswer` | `steps[].combine` and `partOf`; `sourceKey` on steps and datasets; `sourceKeys` and `detail` |

**Stream.** No new event type. The combine step sends `tool_start`, `tool_end` or `tool_error` named `combine_findings`, then `tool_end` for `query_database` with its `executedQuery`, and `step_result` for the joined result. Part steps send step and tool events but no `step_result`.

**Public share.** The rows of part steps are removed; only the joined result is shared. The SQL of the part queries stays in `executedQueries`.

**Diagnostics** carry `sourceKeys`, `crossSource` and the seven reason codes, with a "Connections" line in Markdown. In `shareable` bundles, a statement whose dialect cannot be decided (connections with different engines) is removed.

### Known limits

- The paid answer benchmark was **not run**: there is no LLM key. The accuracy, cost and latency of answers across connections are unmeasured. The suite `knecta-two-sources` ([BENCHMARKS.md](BENCHMARKS.md#47-the-two-source-suite-649)) exists for that.
- The connections are read at different moments, so a combined figure is not a snapshot.
- A large join key set is limited by `intermediateRowCap`. A narrower question, or grouping at a coarser grain, can help.
- Keys that are formatted differently in the two systems (a prefix, leading text) do not match. The caveat for an empty join says so.
- In Deep research, the guard that stops a value moving between connections recognises **text values only, not numbers** (DATA_AGENT_RESEARCH.md, "Several connections").

---

## 19. Query datasets

![The evidence of an answer that reads a query dataset, with a passed join check, the SQL and a note that Knecta adds the dataset's query](../ux/screenshots/web-agent-query-dataset-desktop-dark.png)

*Evidence of an answer over a query dataset. Sample data.*

A query dataset is a dataset whose `source` is a read-only query ([SEMANTIC-MODELS.md](SEMANTIC-MODELS.md#query-as-a-dataset-source-668)). The agent treats it as **one relation, named by the dataset** (#674). The model never writes or sees its query. No prompt, log, audit row, SSE event or message metadata holds it. Models without a query dataset behave and prompt as before.

### Prompts

The router, planner and SQL Builder print one line in place of `Source:`:

```
Relation: `customers` (read it by exactly this name after FROM or JOIN, with no schema in front; never declare a CTE with this name)
```

A table dataset keeps its `Source:` line. Other prompts print `relation customers`, and an information answer says "Built from a query in the semantic model". One function writes the name in the prompt and in the CTE (`datasetRelationName`): bare for a plain identifier that is not a reserved word of the engine, else quoted the way the engine quotes. The explainer prompt has no database type and uses the default (PostgreSQL) form.

### The CTE at the warehouse boundary

`agent.service.ts` wraps the discovery service of the run (`withQueryDatasets`, `semantic-models/sources/dataset-statement-discovery.ts`), so every dry run and execution of both graphs passes through it. For each query dataset the statement names, `QueryDatasets.expand` (`sources/dataset-statement.ts`):

1. checks the stored query against the read-only rules again;
2. puts `WITH <dataset> AS (<query>)` in front, merged with the statement's own `WITH`;
3. sends the result through the read-only validator and the engine's read-only path, as every statement.

The join check, the repair, the lineage, the record of executed queries and later prompts see only the statement as written. A repair therefore never changes a prepended CTE. Lineage names the dataset, not the tables behind it.

### What a statement may read

For a model with at least one query dataset, every statement is checked before it is sent, also one that names no query dataset. A model without a query dataset has the rule of [section 20](#20-datasets-only); its statements go as they are, byte for byte, once they pass.

**Datasets only.** Every relation the statement reads must be one of these:

- a table dataset's table on the connection of the statement, written with its schema, or without it when only one such table has that name;
- a query dataset, in its accepted name form;
- a CTE the statement declares, read where it is visible;
- a derived table.

Anything else is refused with `TABLE_NOT_A_DATASET`: a table that is no dataset, a function after `FROM`, or a table dataset under another schema or database. A schema in front of a query dataset's name is refused too.

**One reading.** The statement is read under every lexical variant the read-only validator uses. If the readings differ (for example over a quote escaped with a backslash), it is refused with `STATEMENT_NOT_READ`.

**The parser must read it.** A statement the SQL parser cannot read is refused with `STATEMENT_NOT_READ`, even if it names no query dataset. The parser and a scan of the tokens must also find the same relations. A relation only one of them sees is refused.

**Accepted name form.** A query dataset is named as `datasetRelationName` prints it for the engine:

- a word the engine's dialect reserves must be quoted;
- the engine's rule for letter case applies;
- PostgreSQL keeps only the first 63 bytes of a name, so a longer spelling of the dataset is refused;
- a name with a double quote is read when the quote is doubled.

A name without a schema that equals a query dataset's name resolves to that dataset first, before a table of the same name. A name with a schema never does: it is a table dataset's table, or it is refused.

**Relation position only.** A dataset's name is looked for only where a relation stands: after `FROM` or `JOIN`, or in a `FROM` list. A column, alias, type, function or literal with that name is not a read of the dataset and is not refused.

### What is stored and streamed

`executedQueries[].sql` is the statement as the model wrote it, and `executedQueries[].queryDatasets` names the datasets whose query was put in front. Such a statement does not run on the warehouse by itself: the datasets are not objects of the database. Its entry has `runnableOnSource: false`. The public share view keeps the SQL and `queryDatasets` (names only).

### Joins

The joins inside a dataset's query are the dataset's definition. They are not join-checked at answer time. Joins between datasets are declared relationships, as for any dataset.

A statement that reads a table behind a query dataset instead of naming the dataset is a violation in the join check and in the simple tier check. The table is flagged when written with its schema. It is also flagged without the schema when the queries read exactly one table of that name. A table that a table dataset also reads is that dataset, not a violation. This rule needs `sourceTables` (a rebuild fills them).

Both checks also flag `schema.<name of a query dataset>` when no table dataset has that table: the dataset is read by its own name alone.

The two checks know the datasets of the step or pack and are **not** applied to verified queries. In the join check they need a statement the SQL parser can read. They come on top of the check at the warehouse boundary ([What a statement may read](#what-a-statement-may-read)).

### Refusals

A refusal holds dataset names and codes, never the query.

| Code | When | Result |
|---|---|---|
| `DATASET_NAME_REDEFINED` | The statement declares a CTE with a query dataset's name | Failed dry run; repairable (one repair) |
| `STATEMENT_NOT_READ` | The statement cannot be read one way only: the lexical readings differ; a string, quoted name or comment does not end; the SQL parser cannot read it; its relations cannot be told for certain (`ONLY` or a bracketed join over table datasets); or its `WITH` does not start it | Failed dry run; repairable |
| `TABLE_NOT_A_DATASET` | The statement reads a relation that is no dataset of the model, no CTE of the statement and no derived table: another table, a function after `FROM`, or a table dataset under another schema or database | Failed dry run; repairable |
| `DATASET_REFERENCE_NOT_SUPPORTED` | A query dataset's name stands where a relation stands, in a form other than its accepted name: a schema in front; `ONLY`; brackets around it or around a join; other quoting or letter case; a longer spelling the engine would cut to the name; a table function or a string in `IDENTIFIER(...)` or `TABLE(...)`; `TABLESAMPLE` or `SAMPLE`; or the two readings disagree about it | Failed dry run; repairable |
| `QUERY_DATASET_FAILS` | The statement was sent and the database places the error inside the dataset's query | `dataset_query_refused`; not repairable |
| `QUERY_NOT_READ_ONLY` | The stored query no longer passes the rules | `dataset_query_refused` |
| `QUERY_DATASET_OTHER_CONNECTION` | A statement that runs on a connection reads a dataset whose query reads several connections; or it names a one-connection query dataset of another connection (a DuckDB statement included) | `dataset_query_refused` |
| `QUERY_DATASET_INPUT_TOO_LARGE` | A table that a query over several connections reads has more rows than the cap | `input_truncated` |
| `QUERY_DATASET_INPUT_TYPE_NOT_SUPPORTED` | A column that a query over several connections reads has a type that cannot be carried faithfully ([types](SEMANTIC-MODELS.md#several-connections-676)). The message names the dataset and says to cast or drop the column | `dataset_query_refused` |
| `QUERY_DATASET_NOT_SUPPORTED_YET` | A query over several connections that cannot be placed on the DuckDB engine | `dataset_query_refused` |
| `QUERY_DATASET_ENGINE_NOT_SUPPORTED` | The connection's engine runs no dataset query | `dataset_query_refused` |

`cannotAnswer.reason` `dataset_query_refused` carries `missingDatasets`, and no repair is tried. For the codes refused before sending, no warehouse statement is sent. With `QUERY_DATASET_FAILS` a statement was sent; when that happens at execution, its `executedQueries` entry holds the reduced error. In a Deep research report the sub-question is listed as unanswered. Diagnostics know the reason code, and a bundle never holds a `source` that is a query.

### Database errors

A database message can quote the query of a dataset. So for a model with query datasets, every database error is replaced where the statement is sent (`sources/dataset-statement-discovery.ts`), before it reaches a prompt, an event or metadata. This applies to every statement of such a model, also one that names no query dataset.

What is left:

- the kind of the error, from a fixed list;
- the engine's code;
- the names of the datasets whose query was put in front;
- only when the place is provably in the statement as written: line, column and the word there, counted in that statement. Of a qualified name the word is its last part. Of a quoted name it is the text inside the quotes.

PostgreSQL gives a position, DuckDB a line only, Snowflake none. A failure that does not judge the statement (connection, permission, timeout) is named as such. An error with no place counts as the statement's, so it gets the one repair even if the dataset's query caused it. Errors of the read-only validator and of the application itself are kept.

### Across connections

A query dataset over one source belongs to that connection, and a statement that names it is routed there ([section 18](#18-answers-across-connections)).

**A query that reads several connections (#676).** No connection can run it. The dataset sits on a stand-in DuckDB source of the answer. The model writes DuckDB SQL and reads the dataset by its name. It never sees the query or the tables behind it.

- Each table is read on its own connection with one read-only statement built in code, and loaded into a locked in-memory DuckDB session ([SEMANTIC-MODELS.md](SEMANTIC-MODELS.md#several-connections-676)).
- Each such dataset of a statement is first run with zero rows, so a failure is put on the dataset (`QUERY_DATASET_FAILS`).
- A table over `dataAgent.research.intermediateRowCap` rows gives `cannotAnswer` with `input_truncated` and `missingDatasets`. No partial result is used.
- Every rule of this section holds: datasets only, one reading, the accepted name form, reduced database errors and no query in any prompt, event or metadata.
- A DuckDB statement reads such datasets only. A step that also needs a dataset of a connection goes through [answers across connections](#18-answers-across-connections).

### Verified queries and reviews

A verified query and an answer review's corrected SQL may name a query dataset. Their dry runs, and the benchmark of your own ontology, add the CTE the same way ([ONTOLOGY.md](ONTOLOGY.md#verified-queries-and-connections)). The [Ontology Doctor](ONTOLOGY-DOCTOR.md#query-datasets)'s verified query dry runs do the same (#675, #676). A verified query that reads a dataset over several connections together with a warehouse table is refused.

### Limits

These hold for a model with at least one query dataset.

- A verified query, an answer review's corrected SQL or a benchmark reference SQL that reads a table which is no dataset now fails validation. A rebuild would disable such a verified query.
- A statement the SQL parser cannot read is refused, although the database would run it. Examples seen: `SUBSTRING(x FROM 1 FOR 3)`, `FETCH FIRST n ROWS ONLY`, `IS NOT DISTINCT FROM`, a comma `FROM` item after a `JOIN ... ON`, and `QUALIFY` on DuckDB.
- Functions after `FROM` are refused (`generate_series`, `unnest`, file readers).
- `ONLY` and bracketed joins are refused, over table datasets too.
- A table dataset's name without a schema is accepted when it is unambiguous among the datasets. The database then resolves it by its search path.
- Snowflake errors have no position.
- None of this is measured by an answer benchmark yet. It was not run: no model key was provided.

These hold whatever `dataAgent.guards.datasetsOnly.enabled` says. The rule for a model without a query dataset ([section 20](#20-datasets-only)) accepts more forms: generators, `ONLY` and bracketed joins.

### Not verified

No model call, paid benchmark or component check was run for this. It is not verified on Snowflake, on a file connection (DuckDB) or with a graph database.

Tests: `agent/__tests__/query-datasets.spec.ts`, `data-agent/agent/__tests__/query-datasets-adversarial.spec.ts`, `agent/__tests__/query-datasets-run.spec.ts`, `sources/dataset-statement.spec.ts`, `sources/dataset-statement-relations.spec.ts`, `sources/dataset-statement-errors.spec.ts`, `sources/dataset-statement.adversarial.spec.ts`, `apps/api/test/architecture/dataset-query-data-agent.spec.ts`, `apps/api/test/dataset-query-data-agent.pg-adversarial.integration.spec.ts`.

---

## 20. Datasets only

Every statement over a semantic model reads its datasets and nothing else (#736). Before, a statement the agent wrote could read any table the warehouse login could read, although no prompt names one. The rule is `checkDatasetsOnly` (`semantic-models/sources/datasets-only.ts`), applied by the wrapper that every dry run and execution passes through (`withQueryDatasets`). A model with a query dataset has the stricter rule of [section 19](#19-query-datasets) instead.

### What a statement may read

- **A dataset's table**, on the connection of the statement, named as the engine resolves names: a bare name is folded and a quoted one is exact on PostgreSQL and Snowflake; names have no case on SQL Server, Databricks and DuckDB. A database in front must be the dataset's. A name without a schema counts only when one dataset has that table and its schema is the engine's default (`public`, `dbo`, `main`, `default`, or the database itself on MySQL), or when the dataset's own `source` is that bare name.
- **A CTE**, where it is visible.
- **A derived table**, a `VALUES` list or a `LATERAL` subquery. What is inside is checked too.
- **A function that makes rows from its arguments** (`GENERATORS`, per dialect): `generate_series` and `unnest`; the JSON and `regexp` splitters of PostgreSQL; `flatten`, `split_to_table` and `generator` on Snowflake; `range` on DuckDB; `json_table` on MySQL; `string_split` and `openjson` on SQL Server; `explode` and its kin on Databricks.

Anything else is refused by name (`TABLE_NOT_A_DATASET`): another table, a system catalog, a function that reads a table, a file or a past result, or that runs text.

### Two readings

The statement is read by the SQL grammar and by its tokens (`readStatement`, `apps/api/src/common/sql/sql-analysis.ts`).

| Reading | Outcome |
|---|---|
| Both name the same relations, all allowed | Sent; `passed` |
| No grammar reads it, the tokens name every relation, all allowed (for example `QUALIFY` on DuckDB, `SUBSTRING(x FROM 1 FOR 3)`) | Sent; `inconclusive`, with a caveat |
| The two readings differ, a relation has no name (a file, a stage, a parameter), or the text reads differently under two rules for strings and comments | Refused (`STATEMENT_NOT_READ`) |

A refusal is a failed dry run, so the statement's one repair can correct it. The message holds relation names and how a dataset of that name is written, never the SQL. A statement that writes is still refused as one that writes.

`analyzeSql` reads a `FROM` in brackets, `FROM ONLY t` and `FROM ONLY (t)`, or answers `parsed: false`; it never reports a statement with a `FROM` as parsed with a table missing. So an undeclared join inside brackets fails `checkAllQueryJoins`. A `NATURAL JOIN` always fails it, because it names no columns.

### Where it applies

| SQL | Rule |
|---|---|
| The agent, Standard (both tiers) and Deep research (investigate, corroborate), repairs and probes | While `dataAgent.guards.datasetsOnly.enabled` is on (the default); outcome in `metadata.guards.datasetsOnly` |
| Verified queries (create, update, validate, rebuild), corrected SQL of an answer review, reference SQL of a benchmark on your own ontology, the Ontology Doctor's verified query dry runs | Always: the switch does not weaken them |
| Any statement over a model with a query dataset | Always ([section 19](#19-query-datasets)) |
| The benchmark's schema-only control arm | Never: it has no ontology |

**Stored verified queries.** One that reads a table that is no dataset stays stored and active until its next validation: a validate or a rebuild disables it with the refusal as the reason, and the full examination reports it (`verified_query_dry_run_failed`, reason `table_not_a_dataset`) without changing it. It is never put into a prompt as an example, whatever the switch says; the next similar one takes its place, and the context pack has the warning `verified_examples_not_datasets`.

### Limits

- A bare name in the engine's default schema is accepted. A login with another search path could resolve it to a table of the same name elsewhere. Use a read-only login that reaches only the schemas it needs.
- A view or a function of the database that a dataset names is read as the database defines it.
- A subquery in `WHERE` is not a join for the join check, but its tables are checked here.
- A refusal the join check makes first is not counted in `metadata.guards.datasetsOnly`.
- Refusals on the reference SQL and verified examples of the built-in suites: 0 of 277 (`test/benchmark/__tests__/datasets-only.spec.ts`). The answer benchmark was not run: no model key was provided.

## 21. Business-only ontologies

An ontology can have business concepts and no semantic model ([ONTOLOGY.md](ONTOLOGY.md#ontology-without-a-semantic-model)). Its questions are answered by `agent/business-only/` (#1232), chosen at one point in `agent.service.ts`. Nothing in the sections above runs for it, and nothing in it runs for an ontology with a semantic model.

It shares the life of every answer: availability, daily cap, events, activity, stop, interruption, traces, diagnostics, usage and audit. It imports no graph, node, prompt, grounding service, discovery service, connection driver or SQL code (`apps/api/test/architecture/business-only-agent.spec.ts`).

```mermaid
flowchart LR
  Q[Question] --> T[Read terms<br/>code]
  T --> C[Classify<br/>model call 1]
  C --> M[Match<br/>code]
  M -->|data| R[Refusal<br/>code]
  M -->|definition| D[Explain<br/>model call 2]
  M -->|write request, conversation| F[Fixed sentence<br/>code]
  C -->|no usable reply| W[Match the words<br/>code] --> R
```

| Question | Answer | Model calls |
|---|---|---|
| Data | Refused. `no_data_yet` names each item the question needs ("Supplier · Risk level") with its definition. `no_matching_data` when the business model defines none of them. Never guarded by a switch | 1 |
| Definition | Worded from the matched terms only, with "Source: the business model of this ontology. No data was queried." Only a whole name is a match: name, display name, other name, plural | 2 |
| Definition of a word that is no name | "The business model does not define …", `no_matching_data`; terms with a similar name are listed by name only. When the first call took the word for a listed term, for example in another language, the answer says there is no term with that name and gives the closest one with its definition, in code and with no refusal | 1 |
| Definition, no term named | A list of the terms | 1 |
| Conversational, write request | A fixed sentence | 1 |
| The first call fails, times out or gives an invalid reply | Code matches the words of the question and refuses, with a caveat. Never an error | 1 |
| The second call fails | The definitions as stored, with a caveat | 2 |

**When a question names an attribute.** Only when a word its name has beyond the name of its concept is in the question: "contracts" names Contract, never "Contract · Contract number". Every word of a name counts, also "number" or "total".

- A word that counts is no name: number, count, total, sum, average, top, most, least, more, less, fewer, list, and in Spanish número, cantidad, conteo, recuento, total, suma, promedio, media, lista, listado. It counts when it stands directly before a plural thing, with only "of", an article, a number or another such word between: "number of contracts", "total contracts", "top 10 contracts", "número de contratos". So do these words before a singular thing in English without an article ("number of staff").
- It is a name after the thing ("contract number"), of one thing ("number of each contract", "número de contrato"), before another word ("total contract value"), in the plural ("numbers of the contracts"), or inside a longer name ("phone number of the suppliers").
- An attribute whose own name counts ("Number of contracts") is matched by the words as they were written.
- In a definition, a count is no name of a term. When the first call takes a count for such an attribute, its concept is used instead, in a data question and as the closest term.

**What a prompt holds.** Names, definitions, attributes and links of terms, never the whole business model of a large ontology:

- At most 20 concepts: found by the words of the question and of the one before it (the search by words of the business model, no embedding call), then filled from the list.
- At most 12 attributes and 8 links per concept, each definition cut at 200 characters, and 12,000 characters in all.
- When the ontology has more concepts, a phrase the first call returned with no match is searched for once more, in code.
- The second call gets at most 8 matched concepts.

**Text of the business model is shown as plain words.** Images, links, HTML and web addresses in a name or a definition are undone before an answer or a prompt gets it (`plain.ts`).

**Which model.** The first call uses the `router` phase, purpose `business_only_question`; the second the `explainer` phase, purpose `business_only_definition`.

**Metadata.** The usual keys, plus `businessOnly: true`. `routing.route` is `null` when code matched the words. `followUps` holds at most 2 questions about other terms.

**Deep research** takes the same path: the message keeps its mode, and no investigation starts.

**In the chat** (#1235; `components/data-agent/missingItems.ts`, `MissingItemsCard.tsx`), a refusal lists the items of `cannotAnswer.concepts` under its text, and a partial answer those of `partialGaps`. A refusal gets the list only with `businessOnly` or `dataGaps` in its metadata, so chats stored before look the same. `dataGaps` alone shows nothing. All cases: [BUSINESS-FIRST-ONTOLOGY.md](BUSINESS-FIRST-ONTOLOGY.md#data-gaps-and-missing-items-in-a-chat-bf8).
