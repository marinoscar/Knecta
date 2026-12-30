# Question usage

**Status:** Built. Epic [#1051](https://github.com/marinoscar/knecta/issues/1051). Built: this design ([#1052](https://github.com/marinoscar/knecta/issues/1052)), the usage tables ([#1053](https://github.com/marinoscar/knecta/issues/1053)), recording ([#1054](https://github.com/marinoscar/knecta/issues/1054)), rebuild and retention ([#1055](https://github.com/marinoscar/knecta/issues/1055)), the Questions API ([#1056](https://github.com/marinoscar/knecta/issues/1056)), suggestions ([#1057](https://github.com/marinoscar/knecta/issues/1057)), the Questions tab ([#1058](https://github.com/marinoscar/knecta/issues/1058)), suggestions and settings on screen ([#1059](https://github.com/marinoscar/knecta/issues/1059)) and the end-to-end proof ([#1060](https://github.com/marinoscar/knecta/issues/1060)). The proof ran on the built-in benchmark fixture with planted questions and a scripted stand-in model ([first figures](../research/verified-answers.md#first-figures)). No benchmark with a real model was run.

The images are screenshots of the product with sample data: invented people, questions and figures. The [design mocks](../ux/mocks/question-usage/README.md) the feature was built from are kept apart.

## What it is

Knecta keeps a small **usage record** for every finished answer: which metrics, fields, datasets, concepts and joins it used, and which question it was, in business terms. From these records an administrator sees:

- **What people ask**: questions that are the same, grouped, with how often and by how many people.
- **What is used**, and what no answer has used.
- **Suggested verified queries**: questions worth saving. A person approves each one.

It changes no answer, prompt, routing or query. It adds no model call and no embedding call. There is no cost in money.

It lives in a new **Questions** tab of [Answers](ANSWERS.md). Code: `apps/api/src/data-agent/usage/`.

### Words

| Word | Meaning |
|---|---|
| Data answer | A finished answer whose outcome is `answer` and that ran at least one statement |
| Usage record | One row per assistant message |
| Pattern | What an answer computed, in business terms |
| Pattern key | A hash of the pattern. Equal keys mean the same question |
| Group | The records of one ontology with the same pattern key |

## The usage record

`data_agent_answer_usage` (model `DataAgentAnswerUsage`), one row per assistant message.

| Column | Type | Value |
|---|---|---|
| `id` | uuid | |
| `ontology_id` | uuid | Relation, cascade |
| `message_id` | uuid, unique | Plain id, no relation: the row outlives the message |
| `chat_id` | uuid | Plain id, no relation |
| `user_id` | uuid, null | The chat owner. Relation, set null when the user is deleted |
| `answered_at` | timestamptz | The message's `createdAt` |
| `mode` | text | `deriveMode` |
| `tier` | text, null | `tierOf(metadata.routing.tier)` |
| `outcome` | text | `deriveOutcome` |
| `cannot_answer_reason` | text, null | The reason code. Only a known code is stored: a reason that is a sentence gives `other` |
| `duration_ms`, `llm_calls`, `tokens_total` | int, null | From metadata. A token total of 0 is stored as null |
| `evidence_source` | text, null | `parsed_sql` or `declared` |
| `statement_count` | int | Statements that make the answer: `executedQueries` of kind `answer` or `combine` without an error. Older answers: the number of `evidence.queries` |
| `sql_fingerprint` | text, null | sha256 hex of the final SQL (`finalSql(metadata)`) without its values and the names its author chose: [the SQL fingerprint](#the-sql-fingerprint) |
| `pattern` | jsonb, null | See [The pattern](#the-pattern) |
| `pattern_key` | text, null | sha256 hex of the canonical pattern |
| `pattern_status` | text | `complete`, `partial` or `none` |
| `pattern_gaps` | text[] | [Gap codes](#gap-codes) |
| `period_kind` | text, null | `stated`, `recency` or `none`; null when the question cannot be read |
| `verified_query_id` | uuid, null | `metadata.verifiedQueryUsed.id`. Plain id |
| `nearest_verified_query_id`, `nearest_verified_score` | uuid, float, null | The best entry of `metadata.verifiedExamples` |
| `derive_version` | int | `USAGE_DERIVE_VERSION`, now 3: version 2 changed [the SQL fingerprint](#the-sql-fingerprint), version 3 added [data gaps](#data-gaps) |
| `created_at` | timestamptz | |

Indexes: `(ontology_id, answered_at)`, `(ontology_id, pattern_key)`, `(ontology_id, sql_fingerprint)`.

`data_agent_answer_usage_elements` (model `DataAgentAnswerUsageElement`), one row per element an answer used, or needed and did not find (role `missing`, see [Data gaps](#data-gaps)).

| Column | Value |
|---|---|
| `id`, `usage_id` | Relation to the record, cascade |
| `ontology_id`, `answered_at` | Copied from the record |
| `kind` | `dataset`, `field`, `metric`, `concept` or `relationship`; with role `missing`: `concept`, `attribute` or `relationship`, of the business model |
| `name` | The element's name; `dataset.field` for a field, `Concept.name` for an attribute or relationship of the business model |
| `role` | Field: `group_by`, `filter`, `time`, `other`. Metric: `verbatim`, `adapted`. `missing`: the question needed it and it has no data. Else empty |

Unique `(usage_id, kind, name, role)`; index `(ontology_id, kind, name, answered_at)`.

Only data answers have elements that were used; any answer can have `missing` ones. A metric that is only a part of another metric's formula is not an element. A join text with several relationships (`a + b`) gives one element each. The text `(not a declared relationship)` is not an element. A field that is grouped and filtered has one row per role; a time field has the role `time` only; `other` is a column the query read in any other way.

## The pattern

### Deriving it

`deriveAnswerUsage(input)` in `usage/derive-usage.ts` is pure: no Prisma, no I/O, no logging. It never throws.

```ts
interface DeriveInput {
  metadata: unknown;            // any shape, possibly old
  status: string;               // the message status
  question: string | null;      // only for periodKind; never returned
  model: {
    datasets: DatasetTableRef[];
    databaseTypes: { common: string | null; bySourceKey: Record<string, string> };
    columns: ReadonlyMap<string, string>;  // 'dataset.column' (lower case) to 'dataset.field'
    timeFields: ReadonlySet<string>;       // 'dataset.field'
    pairedRelationships: ReadonlySet<string>;  // of a pair of datasets that has several
    metricDatasets: ReadonlyMap<string, readonly string[]>;  // datasets each metric formula names
  } | null;                                // null: the model could not be read
}
```

- **Model facts** (`usage/usage-model-facts.ts`) are those of the model at the time of recording or rebuild, with its sources read by the helpers of `semantic-models/sources/`. `columns` holds the fields whose expression is one bare column; of several fields on one column, the one named like it, else the first. `timeFields` holds those with `dimension.is_time`. `pairedRelationships` holds the relationships whose two datasets another relationship also joins, in either direction. `metricDatasets` serves the label.
- **Evidence** (`metadata.evidence`) gives metrics, datasets, joins, concepts and filters (column and operator). Its `columns` are `dataset.column`; they are turned into `dataset.field` with `columns`. A column with no field stays as written and gives `unmapped_column`.
- **Relationships** are the declared relationships of the evidence joins, by name.
- **Metrics.** The formulas are compared with the SQL (`usage/extra-calculation.ts`), the longest first: a shorter formula counts only if it still occurs in what is left. So a metric that occurs only inside another, such as the revenue in an average order value, is not recorded. A metric counts as applied as defined only when its formula is in the SQL and each column that can be traced comes from the dataset the metric names; aliases, subqueries and CTEs are followed (`usage/column-places.ts`). The evidence ignores the dataset, so a usage record can say less than the evidence of the same answer.
- **Never copied:** `filters[].value`, `timeWindow`, a definition, a rule, an expression. A filter of `declared` evidence has no column and is left out.
- **Group-by, grain and conditions** come from parsing the final SQL (`finalSql`) with `apps/api/src/common/sql/sql-analysis.ts`; `evidence.grain` is display text and is not parsed. A position number or a select alias is resolved through the select list. No expression text is stored.
- **With `model: null`** the gaps are `time_fields_unknown` and `sql_not_parsed` (group-by not read), `time` is null and column names stay as evidence writes them.
- **Metadata that cannot be read** gives status `none`, with gap `unreadable` when the outcome is `answer`.

**The readers list what they accept.** Anything else in a statement, also what a later grammar adds, makes the pattern `partial`.

### Metrics

- A metric counts as applied as defined only when its formula is in the SQL **as written, literals included**, over columns of the datasets it names, none calculated in a subquery or CTE (`usage/extra-calculation.ts`, `usage/column-places.ts`). `a / NULLIF(b, 0)` is the same metric as `a / b`.
- The evidence compares neither literals nor datasets, so a usage record can say less, or for a zero guard more, than the evidence of the same answer.
- Formulas are matched the longest first. A metric that occurs only inside another, such as the revenue in an average order value, is not recorded.
- **An extra calculation.** The applied formulas are taken out of the select lists. What is left may hold columns and literals, in functions that only shape a value (rounding, casts, `COALESCE`, `NULLIF`, date and text functions), with casts and aliases. Anything else gives `extra_calculation`: another function, an aggregate, a window, arithmetic, `DIV`, `MOD`, a bit operator, a minus sign on a metric, a comparison, `IN`, `BETWEEN`, `IS NULL`, a boolean cast, a `CASE`, a subquery, or `DISTINCT` without a metric.

### Group-by, time and grain

- **A CTE or subquery.** The keys are read from the one `SELECT` that groups, when every `SELECT` outside it only passes its rows on. Otherwise (several levels of aggregation, `UNION`, `ROLLUP`, a calculation in a window) the gap is `unmapped_column`: never a silently empty group-by.
- **A computed key** other than a time step, such as `LOWER(status)`, gives `unmapped_column`.
- **Time.** A group-by key that is a time field, or one filtered by a range, gives `time.field`. The range operators are `=`, `<`, `<=`, `>`, `>=`, `BETWEEN` and `IN`. A grouped one wins over a filtered one, then the first by name. The grouped time key is in `time`, not in `groupBy`. Range conditions on `time.field` are the period and are left out of `filters`. A condition on another date field, or with `!=`, `NOT IN`, `NOT BETWEEN`, `IS NULL` or `IS NOT NULL`, stays in `filters` and names no period.
- **Grain** comes from the group-by expression. Grouped but not recognised (also a month, quarter or weekday without its year): `null` and `grain_untyped`. Only filtered: `null`, with no gap.

| Grain | Read from |
|---|---|
| `raw` | The column itself |
| any step | `date_trunc` with that unit (`year`, `quarter`, `month`, `week`, `day`, `hour`) |
| `year` | `EXTRACT(YEAR ...)`, `YEAR(d)`, `date_part('year', d)` |
| `day` | `d::date`, `CAST(d AS date)`, `DATE(d)`, `TO_DATE(d)` |
| `month` | `TO_CHAR(d, 'YYYY-MM')`, `DATE_FORMAT` or `strftime` with `'%Y-%m'`, `DATE_FORMAT` or `FORMAT` with `'yyyy-MM'`; or the year and the month of one date as two keys |
| `quarter` | The year and the quarter of one date as two keys |

### Conditions

A filter says something of a column when the condition compares the column itself with a value: bare (also with `COLLATE`), in a cast (not to a time of day or a boolean), in `LOWER`, `UPPER` or `TRIM`, or as `DATE(d)`, `TO_DATE(d)`, `date_trunc`, `EXTRACT(year ...)`, `YEAR(d)` or `date_part('year', d)`. A condition without a column is accepted only when it is always true (`TRUE`, `1 = 1`).

`sql_not_parsed` is given for:

| What | Examples |
|---|---|
| Another condition | Another function or calculation, `NOT`, `IS TRUE`, `IN (SELECT ...)` or another comparison with a subquery, two columns that are not a join condition, `DATEPART(year, d)` with an unquoted unit |
| Some uses of `OR` | Between columns, open-ended on one column (`x < 1 OR x > 9`), inside an `AND` without brackets |
| A date compared as text | `LIKE` on a time field |
| A column that is another value, anywhere | `AT TIME ZONE`, an array element, a struct or JSON field |
| A join | `RIGHT`, `FULL` or any join other than plain, `INNER`, `LEFT` and `CROSS`; a `LEFT JOIN` whose `ON` holds a condition that is not the join |
| Another part of a statement | `PIVOT`, `UNPIVOT`, `FOR SYSTEM_TIME`, a table hint other than `NOLOCK` |
| Rows cut before the calculation | `LIMIT`, `OFFSET`, `TOP` or `FETCH` in any `SELECT` but the outermost; `DISTINCT ON` or `TABLESAMPLE` anywhere |

When the final SQL reads a table (by its name without schema) or a CTE more than once, which of the two a column is of cannot be told: `repeated_dataset`.

**Outside the pattern**, like a filter value: `ORDER BY`, the limit of the final result, and whether a join is `LEFT` or `INNER`. Two answers that differ only in these have the same key.

### Shape (v1)

All arrays are sorted and have no duplicates.

```ts
{
  v: 1,
  metrics: string[],          // metrics applied as defined, by name
  adaptedMetrics: string[],   // metrics computed differently, by evidence fingerprint
  groupBy: string[],          // 'dataset.field'
  filters: Array<{ field: string; op: string }>,   // op as evidence writes it, `<>` as `!=`
  time: { field: string; grain: string | null } | null,
  datasets: string[],
  relationships: string[],    // declared relationships joined through, by name
  sqlFingerprint?: string     // partial patterns only
}
```

`pattern` is set for a data answer with at least one dataset. `pattern_key` is the sha256 hex of `canonicalJson(pattern)` (`semantic-models/utils/semantic-model-hash.ts`).

**No false "same question".**

- A `complete` pattern says what was computed. It has no `sqlFingerprint`. Its key is the same whatever the wording, period or filter values. A question with a period and one with none differ (`time`).
- A `partial` pattern does not say it all. It also holds `sqlFingerprint`: the sha256 hex of **all** the statements that make the answer (those `statement_count` counts, taken from `executedQueries`, or from `evidence.queries` on older answers), each without its values and chosen names ([below](#the-sql-fingerprint)), in order, joined with a newline. So its key equals only that of an answer with the same statements apart from those, and two answers across connections with the same generic combine query do not share one. Repeats among partial patterns are under-counted, never over-counted. The record's own `sql_fingerprint` column is the final SQL only.
- A partial pattern of an answer with no such statement has a null `pattern_key` and is in no group.

### The SQL fingerprint

A hash of SQL without the values of its conditions (`usage/named-units.ts`). Some literals are part of the calculation and do count:

- those inside an aggregate or `FILTER`, so `SUM(CASE WHEN status = 'shipped' ...)` differs from the same with `'returned'`;
- interval text, units of time and date formats;
- JSON keys;
- the literals of `LAG`, `LEAD`, `NTILE` and `NTH_VALUE`.

Names the statement's author chose do not count either (`usage/statement-spelling.ts`), so these differences give the same fingerprint:

- a table alias or none, with the column qualifiers that follow it;
- the quoting and letter case of a lower-case identifier;
- the alias of a result column written with `AS`;
- the name of a CTE and the alias of a derived table;
- `GROUP BY` or `ORDER BY` written as a result alias, a position or the expression, except as below.

The names are replaced in the parsed statement. A statement that no grammar parses, or whose renaming could be read in more than one way, keeps the fingerprint of its text. A double-quoted name with an upper-case letter still counts, and so does which use of the name is quoted: `"Color"` and `color` differ. Apart from the limit below, nothing that changes a calculation is ignored: `COUNT(*)` and `COUNT(DISTINCT x)`, `JOIN` and `LEFT JOIN`, or another column or condition give different fingerprints. Verified queries are hashed with the same function ([Suggestions](#suggestions)).

The text is also kept when a word may have been read as a name, because a join word or a postfix test (`SEMI JOIN`, `isnull`) would be dropped as if it were an alias:

- a result column is named without `AS`;
- a FROM item named without `AS` has a SQL word as its name, or qualifies no column and stands right before `JOIN` or a bracket.

A result name in `GROUP BY`, `HAVING` or `ORDER BY` is replaced by its expression only where a table column could not be meant. The text is kept for a name in `QUALIFY` or inside an aggregate or window function, a name inside a larger expression in `GROUP BY` or `ORDER BY`, and a `GROUP BY` name whose expression holds an aggregate or window function or no column, or reads a column that another grouping key reads. `GROUP BY 1`, `GROUP BY <alias of a plain expression>` and the expression itself stay equal.

One wrong merge remains. Without the schema, `GROUP BY m`, where `m` is a result alias and also the table's key column, is read as the alias: `SELECT p.name AS productid FROM product p GROUP BY productid` has the fingerprint of the same statement with `GROUP BY p.name`.

Statements still differ when only one writes the schema, when a column alias inside a CTE or derived table differs, when one writes a result alias without `AS`, when a column is bare in one and qualified in the other while two or more tables are read, and when the SQL computes the same thing another way (operand or join order, an added `COALESCE`, `NULLS LAST`).

Measured on the question pairs of the 2026-12-26 field test on the Adventure Works sample (each question answered once by each of two models, 52 pairs with SQL): 14 pairs had the same fingerprint before this rule and 22 with it. The other 30 compute the answer differently (for example `JOIN` against `LEFT JOIN`, `COUNT(*)` against `COUNT(DISTINCT ...)` or an added `COALESCE`) and are meant to stay apart. The coding agent session measured this offline with the code of the change; nothing was run on a deployment.

### Pattern status

| `patternStatus` | When | On screen |
|---|---|---|
| `complete` | There is a pattern and no gap | Chip "Complete", hint "Everything this answer computed is described in business terms." |
| `partial` | There is a pattern and at least one gap | Chip "Partial", hint "Only part of what this answer computed is described." |
| `none` | There is no pattern | Not shown: such an answer is in no group |

So `complete` means: one statement, parsed SQL, at least one metric, none adapted and no calculation besides them, only declared joins, no table read twice, no rows cut before the calculation, every group-by key and filter column a field, a recognised time grain or no time, one connection, Standard mode.

### Gap codes

The fixed list, in `usage/usage-codes.ts`.

The sentences have no full stop, as list rows.

| Code | When | Sentence on screen |
|---|---|---|
| `no_sql` | No statement ran | "No query was kept with the answer" |
| `several_statements` | More than one statement makes the answer | "The answer needed more than one query" |
| `sql_not_parsed` | Evidence is `declared`, or the statement holds something the readers do not accept ([Conditions](#conditions)) | "The query could not be read in full" |
| `no_model_metric` | No metric applied as defined. Also when a formula differs only in a literal, reads another dataset's column, or reads a column calculated under the same name | "The calculation is not a metric of the semantic model" |
| `adapted_metric` | A metric was computed differently, also in one of those ways under the metric's name | "A metric was changed for the answer" |
| `extra_calculation` | The final SQL calculates something the applied metrics do not explain, or it cannot be told. Not set without an applied metric: `no_model_metric` says it | "It calculates more than the metrics of the semantic model" |
| `undeclared_join` | A join is not a declared relationship | "It joins data in a way the model does not declare" |
| `repeated_dataset` | The final SQL reads a table or a CTE more than once | "It reads the same dataset more than once" |
| `unmapped_column` | A column or group-by key cannot be traced to a field, or a key is computed from one. Also when a column of a metric formula cannot be traced and several datasets read have that name, or the name stands for different columns | "It uses a column that is not a field of the model" |
| `grain_untyped` | A grouped date has no recognised grain | "The time step (day, month, year) could not be read" |
| `filter_after_aggregation` | A filter applies to a total | "It filters on a calculated result" |
| `several_connections` | `metadata.crossSource` | "It combines more than one connection" |
| `deep_research` | Deep research mode | "It is a Deep research answer" |
| `time_fields_unknown` | The model could not be read | "The model could not be read when the answer was recorded" |
| `unreadable` | The stored answer could not be read | "The stored answer could not be read" |

`deep_research` is added to every Deep research record, so such a record is never `complete`. The other codes are set for answers with outcome `answer` only. An answer with no pattern and no other gap (for example evidence that names no dataset) gets `unreadable`.

### Period kinds and roles

`periodKind` is `questionPeriod` (`agent/utils/question-period.ts`) on the question, with the question a clarification reply completes. No date is stored.

| Value | Meaning |
|---|---|
| `stated` | The question names a period |
| `recency` | The question asks for the latest data, with no date |
| `none` | The question names no period |
| null | The question could not be read |

`GET usage/summary` and the export give the period kind. No screen shows it yet.

| Role | Sentence on screen |
|---|---|
| `group_by` | "Used to group results" |
| `filter` | "Used to filter" |
| `time` | "Used as the date" |
| `other` | "Read in the query" |
| `verbatim` | "As defined" |
| `adapted` | "Adapted" |

The sentences of statuses, gaps, roles and suggestion reasons live in one web file, `apps/web/src/components/answers/usageText.ts`.

### Limits

A pattern is `partial` more often than a reader would expect, so that different questions do not share one.

- **Partial by design:** "March 2024" filtered as a year and a month, a table read twice, a `COALESCE` key, unqualified keys over a join, `GROUP BY ALL`, `CONVERT(date, d)`.
- A metric whose expression names no dataset is partial when several datasets read have its column, else it is accepted.
- A bracketed `OR` before `AND` in the `WHERE` of a statement with a `JOIN` is not read by the shared SQL reader: partial.

A pattern can also say less than the difference between two answers:

- A `LEFT` and an `INNER` join can give different numbers, also with `COUNT(*)`, and still share a pattern.
- Of two relationships declared on the same columns, the evidence names the first.
- Two datasets over the same table cannot be told apart.

## Data gaps

What the business needs and the data does not have (BF.7, [#1234](https://github.com/marinoscar/knecta/issues/1234)): the concepts, attributes and relationships of the business model with no data, and how often a question needed each. For the design see [`BUSINESS-FIRST-ONTOLOGY.md`](BUSINESS-FIRST-ONTOLOGY.md#recording-data-gaps).

### What is recorded

A `missing` row per item, from the stored metadata of the answer (`usage/missing-elements.ts`, pure):

| Metadata | Answer |
|---|---|
| `cannotAnswer.concepts` | A refusal. A term the business model does not have, or a similar one the answer names, is not in this list and is no gap |
| `dataGaps` | An answer that noted an item without data; the answer did not change |
| `partialGaps` | An answer given without the item |

- **Which answers count.** Every ended assistant message that has a usage record and names a gap, whatever its status: `complete`, `failed`, `clarification_needed` and `cancelled`. An answer still `generating` has no record, and one in a benchmark chat never gets one. The status and the outcome are not looked at: a failed or stopped answer counts when its stored metadata names a gap.
- Each item is stored once per answer, however many of the three name it.
- **Only names the business model has.** The kind stored is the one it has there. Another phrase, or metadata of another shape, is ignored. The name of a value type stands for the attribute that uses it, when only one does; else it is left out.
- The business model is read only for an answer that names a gap, and then only the concepts it names (`BusinessItemsReader.itemsNamed`), never the layer. If it cannot be read, the rest of the record is stored with `derive_version` 2 and one warning, so the next rebuild adds them ([Rebuild](#rebuild)).
- **`missing` rows never count as use.** The summary, patterns, pattern keys, suggestions, "What is used" and the usage export are the same with and without them. The table is read only in `usage/answer-usage.sql.ts`, which leaves them out, and `usage/data-gaps.sql.ts`, which reads nothing else (`apps/api/test/architecture/data-gaps.spec.ts`).

### The list

`GET /api/ontologies/:id/data-gaps` and `.../data-gaps/export`, for everyone with `ontologies:read` ([API.md](../API.md#data-gaps-bf7)). No screen shows it yet.

- **Items** are those of the business model of now whose derived mapping status is `none` (`deriveStatus`). An item leaves the list as soon as data is mapped to it; nothing recorded is changed. Calculated items and value types are not items. An ontology without a semantic model has them all.
- **Counts** are over the period, by name: `questions` (answers), `people` (deleted users are not counted) and `lastAskedAt`. One question can need several items, so rows can add up to more than the total. The total counts only questions that need an item that still has no data.
- **Order.** Items nobody asked for come last, except by name. Ties go to the latest asked, then the name.
- **No counts.** They are null, not 0, with a `countsReason`: `usage_off` (`dataAgent.usage.enabled` is off), or `nothing_recorded` (no record of the ontology has version 3 or later, and older ones do not say what was missed).
- **Older answers.** `summary.olderAnswersNotCounted` is true while the period has a record below version 3: what that answer missed is in no count until a rebuild. It is looked up whatever `countsReason` says. An answer without any record, given while recording was off, does not set it. A record whose chat was deleted cannot be rebuilt, and keeps it true while the period includes it.
- **Speed.** A request reads the layer version, not the layer. The items are kept in memory per version (`ontologies/business/business-items.ts`), for at most 50 ontologies and 200,000 items per API process, and every write of the layer raises the version. Measured on one development machine with 3,000 concepts (5,741 items, 2,374 without data) and 2,000 questions: 0.3 to 0.55 seconds for the first request after a change, 0.08 to 0.13 seconds for the next. Reading five names after an answer took about 0.02 seconds. Looking for older records among 300,000 of one period took 0.05 to 0.1 seconds when there was none, which is the slowest case.

### Limits of data gaps

- An item that was renamed or deleted keeps its old rows under its old name, so its count starts again.
- Attributes that older answers missed cannot be recovered: those answers did not store them. A rebuild fills their missing concepts.
- Once one answer has a record of version 3 the counts are shown, also when older answers have not been rebuilt; `olderAnswersNotCounted` then says so.
- A gap that names a value type used by two or more attributes, of one concept or of several, is not recorded: the name does not tell which attribute was needed.
- `usage` of `GET /api/data-agent/features` also needs `dataAgent.diagnostics.enabled`. Recording and this list need `dataAgent.usage.enabled` only.

## Recording

`AnswerUsageRecorder.record(...)` (`usage/answer-usage.recorder.ts`) runs **after the answer is stored**, is **not awaited** by the answer path and is **best effort**: it catches every error, logs one warning with the message id and the error class, and never throws.

It is called at the three places an answer can end:

| Place | Answers |
|---|---|
| `DataAgentService.updateAssistantMessage` | Every answer the agent ends: web chat, MCP `ask_question`, Deep research |
| `LiveAnswersService.end` | Interrupted or abandoned answers |
| `LiveAnswersService.requestStop` | An answer stopped before any process started on it |

It records the metadata as stored, so a rebuild of the same message gives the same record. It returns at once when the chat is a benchmark chat or `dataAgent.usage.enabled` is off; when the settings cannot be read it records nothing and logs the warning. The model facts are kept in memory for 5 minutes, for at most 50 ontologies, and read again at once when the model's version changed. If the question or the model cannot be read it goes on with null.

An API process that is told to stop does not wait for records under way. Those answers are recorded by a rebuild.

`AnswerUsageRecorder.recordStored(answer, question, model)` is the same for one stored message, for the rebuild, which reads the questions and the model facts once per page: it returns whether a record was written and throws when the write fails. Of a record of version 2 it writes only what was missed ([Rebuild](#rebuild)). The agent (`data-agent/agent/`) does not know it is recorded.

`saveAnswerUsage(tx, ids, usage)` (`usage/answer-usage.store.ts`) upserts by `message_id` and replaces the elements in one transaction. Only this file writes the two tables. It writes nothing for an ontology in status `deleting` (checked inside the transaction).

## Rebuild

A background job ("Background job rules") that records the answers that already exist, and brings older records up to date after `USAGE_DERIVE_VERSION` is raised.

- It reads the ontology's assistant messages in pages of 200, oldest first, in the scope of the Answers list: no benchmark chat, none `generating`. The Answers history window does not apply.
- **An answer older than `dataAgent.usage.retentionDays` is skipped** and counted as `skipped`, so a rebuild never brings back what retention deleted.
- It writes a record when there is none, when its `derive_version` is lower, or when its gaps hold `time_fields_unknown` (it was made while the model could not be read) and the model can be read now. `skipped` counts every answer read and not written (already up to date, too old, or not saved), so `answersRead` is `recordsWritten` plus `skipped`. A live recording and a rebuild of the same message are both upserts by `message_id`: the last writer wins.
- One answer that cannot be recorded is counted as `skipped`, with one warning per page in the log, and the next rebuild tries it again. When every record that was due failed, the rebuild fails with the code `rebuild_failed`. When the model, a page or the settings cannot be read it fails with `internal`.
- **Rows of answers whose chat was deleted stay** and are still counted. A rebuild cannot derive them again; they keep their older `derive_version`.
- **The rebuild for version 2 changes groups.** Fingerprints change, and so do the pattern keys of partial patterns, which hold one; complete patterns keep their key. A suggestion dismissed on an old key no longer matches and may be listed again.
- **The rebuild for version 3 adds the concepts older refusals missed** ([Data gaps](#data-gaps)). To a record of version 2 it adds only the `missing` rows and the version: its pattern, key, status, gaps and used elements stay as they were derived, although the semantic model may have changed since. So a suggestion that was dismissed stays dismissed. A record of version 1, or one with the gap `time_fields_unknown`, is derived again in full with the model of now, and its key can change. An administrator starts it, per ontology.
- **A rebuild also records answers given while recording was off.** It reads every stored answer in its scope, whatever the switch was when the answer was given.
- **Speed.** Each record is one transaction. On one development machine a rebuild did about 83 answers a second: 30,000 answers took about 6 minutes. This is a single measurement, not a promise.
- A cancel is honoured between pages; what was written stays. Turning the usage switch off, or deleting the ontology, stops a running rebuild in the same way. A rebuild whose process stopped is not resumed: it ends with the code `interrupted`, and the next one skips what is up to date.
- One `running` rebuild per ontology (partial unique index). Table `data_agent_usage_rebuilds`. One step, `read_answers`, with counts `answersRead`, `recordsWritten`, `skipped`. It shows in "Work in progress" of the person who started it, with `data_agent:diagnostics`. Code: `usage/usage-rebuild.*.ts`.

## Routes

All are under `/api/ontologies/:id/answers` (tag **Answers**), need a web session or a personal access token, and are declared before `AnswersController`, whose `:messageId` route would otherwise take the path.

For every route:

- Guards `DiagnosticsEnabledGuard` and `UsageEnabledGuard`: **404 while `dataAgent.diagnostics.enabled` or `dataAgent.usage.enabled` is off**.
- Permission `data_agent:diagnostics`. 401 and 403 come first.
- Level `use` on the ontology, `edit` to dismiss or restore a suggestion ([ACCESS-CONTROL](ACCESS-CONTROL.md#8-ontologies)). The permission is Admin only, and administrators are owner of everything. A switch that is off answers 404 before this check.
- 404 for an unknown ontology, 400 for a bad value.
- Over a limit: 429 `TOO_MANY_REQUESTS` with `Retry-After`. Limits are per user per minute.

No MCP tool, share view or public route reaches them.

| Route | Limit | Audit action |
|---|---|---|
| `GET usage/summary` | 30 | none |
| `GET usage/patterns` | 30 | `data_agent.question_groups_listed` |
| `GET usage/elements` | 30 | none |
| `GET usage/export` | 10 | `data_agent.usage_exported` |
| `POST usage/rebuild` | 5 | `data_agent.usage_rebuild_started` |
| `GET usage/rebuild/latest`, `GET usage/rebuild/:jobId` | none | none |
| `POST usage/rebuild/:jobId/cancel` | none | none |
| `GET suggestions` | 30 | `data_agent.query_suggestions_listed` |
| `PUT suggestions/:patternKey/dismissal` | 30 | `data_agent.query_suggestion_dismissed` |
| `DELETE suggestions/:patternKey/dismissal` | 30 | `data_agent.query_suggestion_restored` |
| `GET suggestions/dismissed` | 30 | none |
| `GET /api/ontologies/:id/data-gaps` | 30 | none |
| `GET /api/ontologies/:id/data-gaps/export` | 10 | `ontology.data_gaps_exported` |

The two data gap routes need `ontologies:read` and `use` on the ontology (no access is 404), and stay available when the switches are off.

Audit meta holds ids, filters, format, pattern keys and counts only. A dismissal or a restore that changes nothing is not audited.

### Periods, pages and counting

- `from` (inclusive) and `to` (exclusive) are ISO 8601 with a time zone, on `answered_at`, as the Answers routes take them. `from` not before `to` is 400. The default is the last 30 days (suggestions: 90). For "All time" the web sends a `from` of 1970-01-01.
- The period is **not** cut by the Answers history window. Usage has its own retention.
- Paged lists answer `items`, `total`, `page`, `pageSize`, `totalPages`.
- Counting is SQL over the usage tables. No message JSON is read for counting.
- Ratings and verified queries are read through Prisma and their services, joined in code. Per answer any `down` wins over `up`. Feedback is deleted with its chat, so answers of a deleted chat count as unrated.
- `people` counts distinct non-null `user_id`: deleted users are not counted as people.

### GET usage/summary

```ts
{ period: { from, to },
  answers: number,          // all records of the period
  dataAnswers: number,      // outcome 'answer' with statement_count of at least 1
  patterns: { complete, partial, none, distinct },   // records with outcome 'answer'; distinct = different keys
  repeated: { answers, patterns },                   // keys that occur at least twice in the period, and their answers
  gaps: Array<{ code, answers }>,                    // records with outcome 'answer', most first
  nearVerified: { matched, high, medium, low, none },
  byTier: Array<{ tier: string | null, answers, tokensTotal, answersWithTokens, llmCalls, medianDurationMs: number | null }>,
  periodKinds: Array<{ kind: string | null, answers }> }
```

`nearVerified` counts data answers. First match wins:

| Value | When |
|---|---|
| `matched` | `verified_query_id` is set |
| `high` | Score of at least 0.9 |
| `medium` | Score of at least `dataAgent.verifiedQueries.threshold` |
| `low` | A lower score. Only possible when the threshold was raised after the answer |
| `none` | No score: no verified query was close enough to be offered |

The API returns counts. The web divides.

### GET usage/patterns

Query: `status=complete|partial`, `sort=answers|people|tokens` (default `answers`), `page`, `pageSize` (50, at most 100). Only groups with a `pattern_key` are returned. Answers without one are in no group and never a row; `summary.patterns.none` counts those with no pattern. All sorts are descending; ties go to more answers, then the latest, then the key. **`sort=tokens` orders by the total tokens of the group.**

```ts
{ patternKey, pattern, patternStatus, gaps: string[],   // gaps: those of any answer of the group
  label: string,
  answers, people, helpful, notRight,
  verified: number,                    // answers with verified_query_id
  tokensPerAnswer: number | null,      // over answers with recorded tokens
  medianDurationMs: number | null,
  sqlFingerprints: number,             // different fingerprints in the group
  firstAskedAt, lastAskedAt,
  example: { messageId, question: string | null } | null }   // no question when the chat has no user message before the answer
```

`label` is built in code by `patternLabel(pattern, facts)`: the metric names (a changed metric is "a changed metric"; with none, "rows of" the datasets), then "by ...", "per month" (the grain) and "filtered by ...". A complete pattern over several datasets then adds "with <dataset>" for each dataset that no metric, key, date or filter names (none when a metric's datasets cannot be told). "through <relationship>" comes last, only when the model has several relationships between that pair of datasets. When the model cannot be read, neither is added. A date with no grain reads "over" its field, and one grouped as it is reads like any other key. For example: `net_sales_revenue by product.category, per month, filtered by customer.region`.

`example` is the latest answer of the group whose message still exists **and is inside the Answers history window** (`dataAgent.diagnostics.retentionDays`; an answer a review keeps is exempt). So it is never an answer whose page would answer `ANSWER_OUTSIDE_HISTORY`. The counts are not limited by the window. The route is audited because it returns question text.

### GET usage/elements

Query: `kind=dataset|field|metric|concept|relationship` (required), `used=true|false` (default true), `page`, `pageSize` (50, at most 100).

- Both also answer `untracked: number`, the fields of the model whose use cannot be told (calculated, or a second field on a column); 0 for the other kinds. They are in neither `modelTotal`, `usedInModel` nor the unused list.
- Both also answer `modelTotal: number | null`, the other elements of that kind in the current model (never capped), and `usedInModel: number | null`, how many of them an answer of the period used. So the screen can say "10 of the 12 metrics were used". Both are null when the model or the concepts cannot be read.
- `used=true`: items `{ name, role?, answers, people, lastUsedAt }`, one per name and role, most answers first.
- `used=false`: items `{ name }`: elements of the current model that no answer of the period used, in any role. Datasets, fields, metrics and relationships come from the semantic model, concepts from the business ontology. For fields, the unused list is cut at the first 2,000 by name: `truncated` is then true, and `total` counts the cut list. `truncated` is false in every other answer. When the model cannot be read, `used=false` has no items.

### GET usage/export

Query: `format=csv|jsonl` (default `csv`), `from`, `to`. An attachment, one row per answer, newest first, at most 50,000, with `X-Usage-Truncated`. The columns are those of the usage record except `id`. `pattern` is JSON text in both formats. In CSV the gap codes are joined with `;` and text is never a formula. There is no question, name of a person or email.

### Rebuild

| Route | Answer |
|---|---|
| `POST usage/rebuild` | 202 `{ jobId, progress }`, also when there is nothing to do. 409 `USAGE_REBUILD_RUNNING`, `ONTOLOGY_DELETING` |
| `GET usage/rebuild/latest`, `GET usage/rebuild/:jobId` | `{ jobId, progress }`. 404 `USAGE_REBUILD_NOT_FOUND` |
| `POST usage/rebuild/:jobId/cancel` | 202. 409 `USAGE_REBUILD_NOT_RUNNING` |

`progress` is the job progress view with `counts: { answersRead, recordsWritten, skipped }` so far. A rebuild whose process ended has the code `interrupted`. A 409 `USAGE_REBUILD_RUNNING` has the running one in `details.jobId`.

### Suggestions

`GET suggestions?from=&to=&page=&pageSize=` (20 per page, at most 50), default the last 90 days.

```ts
{ patternKey, label, pattern, answers, people, helpful, notRight,
  sqlAgreement: { dominant: number, total: number },
  lastAskedAt,
  answer: { messageId, question },
  reasons: string[] }
```

`sqlAgreement`: `total` is the answers of the group with a fingerprint, `dominant` those with the most common one (a tie goes to the latest).

`answer` is the answer a reviewer opens: the latest helpful answer with the dominant fingerprint that can be saved and found data, else the latest that can and did. "Can be saved" is `canSaveVerified` on a message that still exists and is inside the Answers history window. A Deep research answer cannot. `question` is null when the chat has no user message before the answer.

An answer **found no data** (`usage/found-data.ts`) when the period of the answer, or of its last statement, and the data do not overlap (`periodCoverage.overlap` is `none`), when its last statement returned no row, or when it returned one row whose values are all null. An answer with nothing recorded about this (an older one), or one row holding a zero, counts as having data.

Answers to a question of period kind `recency` ("latest", "recent" or "current" with no unit) are tried after the others of the group, in the same order inside each part. This does not move back "last month" or "this year": their kind is `stated`, as that of "2013" is.

**Which groups are suggested.** All of these hold, over the period:

1. It is a group of data answers, `complete` or `partial`.
2. It has an `answer` as above: a group whose answers cannot be saved, or found no data, is not suggested.
3. It has at least 2 answers, or at least 1 rated helpful.
4. "Not right" answers are fewer than helpful ones, or both are zero.
5. No verified query covers it: no active verified query was saved from one of its answers, none of its answers used a verified query that is still active, and no active verified query has its dominant fingerprint. A disabled verified query covers nothing. Since literals of a calculation count in the fingerprint, a query that sums the shipped orders does not cover the same sum of the returned ones.
6. It is not dismissed.

**Order:** groups with 2 or more answers before groups with one. Inside each part: more helpful answers, then more people, then more answers, then the latest, then the pattern key. No model ranks anything.

**How it is computed** (`usage/suggestions.ts`, `rankSuggestions`; `usage/answer-suggestions.service.ts`). Rules 1 and 3 to 6 need the usage records, ratings, verified queries and dismissals only. The SQL of an active verified query is hashed with the function that hashes the SQL of an answer (`sqlFingerprint`). Rule 2 comes last because it reads stored messages: one answer per remaining group first, then more of the groups whose answer cannot be offered, at most 1,000 messages per read. Of each message it reads the metadata keys `canSaveVerified` uses, the period overlap codes, the row count of the last statement and, only for a one-row result, that row (to see whether it is all null), never the rows of a larger result. So `total` is exact and no group is cut. Patterns and questions are read for the page only. Measured, before the data check was added, on 50,000 records with their messages (19 KB of metadata each): 0.4 to 0.6 s with 2,568 groups suggested, 0.8 to 0.9 s with 9,698, and 5 s in the worst case, where none of the 50,000 answers can be saved.

**Reasons** (chips; any number, possibly none):

| Code | When | Chip on screen |
|---|---|---|
| `asked_often` | 5 or more answers | "Asked often" |
| `rated_helpful` | At least 1 helpful answer | "Rated helpful" |
| `same_query_every_time` | At least 2 answers with a fingerprint, all the same | "Same query every time" |
| `several_people` | 3 or more different people | "Several people" |

**Insights is different.** Its `toVerify` ([ANSWERS.md](ANSWERS.md#how-insights-counts)) stays as it is: it counts single helpful answers that are not verified. Suggestions count groups, include repeated questions nobody rated, and leave out those with more bad than good ratings or already covered. The two numbers need not match.

**Dismissal.** Table `data_agent_query_suggestion_dismissals` (ontology cascade, `pattern_key`, `dismissed_by_id` set null, `created_at`; unique per ontology and key). `patternKey` is 64 hex characters in lower case, else 400. Only `AnswerSuggestionsService` writes it, and the deletion of an ontology empties it. A repeated dismissal keeps who did it first and when.

| Route | Answer |
|---|---|
| `PUT suggestions/:patternKey/dismissal` | 204, also when already dismissed. Needs `ontologies:write` too. 404 `SUGGESTION_NOT_FOUND` when no record of the ontology has the key. 409 `ONTOLOGY_DELETING` |
| `DELETE suggestions/:patternKey/dismissal` | 204, also when not dismissed, and after the records are gone. Needs `ontologies:write` too. 409 `ONTOLOGY_DELETING` |
| `GET suggestions/dismissed?page=&pageSize=` | Paged, 20 per page, at most 50: `{ patternKey, label: string \| null, dismissedBy: string \| null, dismissedAt }`. `dismissedBy` is a display name, never an email. No question |

**Nothing here writes a verified query.** The web opens the answer page, where "Save as verified query" exists ([ANSWERS.md](ANSWERS.md#one-answer)). Once saved, rule 5 removes the group.

**What the end-to-end proof showed.** Only word-for-word re-asks were proven to match a saved verified query. The stand-in model's embeddings are alike for identical text only, so the proof says nothing about rephrased questions.

## Settings, switch and retention

| Setting | Default | Meaning |
|---|---|---|
| `dataAgent.usage.enabled` | true | Record usage and show it |
| `dataAgent.usage.retentionDays` | 0 | Days records are kept. 0 keeps everything; else 30 to 3650 |

| `usage.enabled` | `diagnostics.enabled` | Recording | Routes and tab |
|---|---|---|---|
| on | on | yes | yes |
| on | off | yes | no (404) |
| off | either | no | no (404) |

Recording depends on the usage switch only. Turning it off keeps the stored records. A later rebuild also records the answers given while it was off. `GET /api/data-agent/features` reports `usage: { enabled }`, true when both switches are on, and the web hides the tab on it.

**Retention.** A daily job (05:30, `usage/usage-retention.*.ts`) deletes, in batches, records whose `answered_at` is older than `retentionDays`; their elements go with them. It also deletes finished rebuild rows older than 30 days. Dismissals are not deleted by age. It runs whether or not usage is on, deletes no record when the stored setting cannot be read or is not valid, and writes the audit event `data_agent.usage_purged` (no actor; cut-off and count) when it deleted records.

**Deletion.**

- Deleting a chat keeps its records.
- Deleting a user sets `user_id` to null.
- Deleting an ontology removes records, elements and dismissals in the batches of its last step (`ontologies/deletion/deletion-rows.ts`), and its rebuild rows.

## What is never stored, logged or audited

| Where | Never |
|---|---|
| Usage, element, rebuild and dismissal tables | A question, answer text, SQL, a comment, a prompt, a filter value, a date of a period, a definition, a rule, an expression, a result row |
| Log lines | The same, and pattern contents. Ids, error classes and counts only |
| Audit rows | The same. Ids, filters, pattern keys and counts only |

A question appears in two responses only: `patterns[].example` and a suggestion's `answer`. Both read it from the chat at request time.

Benchmark chats are never recorded, counted, suggested or exported. `apps/api/test/architecture/answer-usage.spec.ts` checks the single writer of the records and of the dismissals, and that MCP, OAuth and the agent do not import the folder; `diagnostics-not-mcp.spec.ts` covers it too.

## Screens

They follow [`docs/UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md): the kit in `apps/web/src/ui`, theme colours, touch targets of 44 px, a phone layout below `sm`, no horizontal scroll.

### Questions tab

`?tab=questions`, between Insights and Settings (one entry in `components/answers/tabs.ts`). It reads the ontology and period of the page header. No change to the navigation.

![The Questions tab: suggested verified queries, figures, what people ask, what is used and why patterns are not complete (sample data)](../ux/screenshots/web-admin-answers-questions-desktop-dark.png)

From top to bottom:

1. **Suggested verified queries** (below). The block always covers the last 90 days.

Then a line with the days the period covers, and:

2. **Four tiles**, each with one line that explains it: Repeated questions (`repeated.answers` of `answers`); Answers with a complete pattern (share of data answers); Close to a verified query (`matched` and `high`); Tokens per answer, by tier.
3. **What people ask:** the groups, as a table on a desktop and cards on a phone: label, example question, answers, people, helpful and not right, tokens per answer, last asked, pattern status chip ("Complete" or "Partial", its sentence as a hint). Answers without a pattern key are not rows. Sort by answers, people or tokens, 10 rows per page. A row with an example has an **Open** button for that answer's page; a row without one says "No answer to open: its chats were deleted or are older than the history".
4. **What is used:** Metrics, Fields, Datasets, Concepts or Joins, and **Used** or **Never used**. A line says "N of the M metrics were used" (from `usedInModel` and `modelTotal`), and a note says when the list is cut. For fields it adds what `untracked` counts: "3 more fields are not counted: they are calculated, or share a column with another field, so their use cannot be told."
5. **Why an answer has no complete pattern:** each gap sentence with its count.
6. **Download:** CSV or JSON lines. It sits beside block 5 on a desktop.

![What is used with "Never used" selected, the line on the fields that are not counted and the note that the list is cut (sample data)](../ux/screenshots/web-admin-answers-questions-unused-desktop-dark.png)

States: skeleton, error with retry, and "No answers recorded in this period" with the line "Older answers appear after **Rebuild usage** in Settings.", with buttons to show all time or open Settings. With the usage switch off the tab is not shown; a 404 from the routes goes back to the Answers tab and reads the switches again, so the Questions tab goes away.

### Suggestions block

![The suggested verified queries at the top of the Questions tab, with the dismissed list open (sample data)](../ux/screenshots/web-admin-answers-suggestions-desktop-dark.png)

- It always covers the last 90 days (the route default), whatever the period picker says, and says so: "Covers the last 90 days."
- Each row: label, question in quotes, reason chips, answers, people, helpful, "the same query N of M times" (left out when no query is known), last asked. Five per page; the page is in the address.
- **Review** opens the answer page. Back on the tab the list is read again.
- **Dismiss** asks first (`useConfirm`) and is shown only with `ontologies:write`. **Dismissed (n)** opens the dismissed list (label, who dismissed it and when), where each can be restored, also only with `ontologies:write`. It is not shown when nothing is dismissed.
- Empty: "No suggestions yet. A question appears here once it is asked again or rated helpful, and has no verified query."

### On a phone

<img src="../ux/screenshots/web-admin-answers-questions-phone-dark.png" alt="The Questions tab on a phone: tiles and cards (sample data)" width="300">

### Settings

![Answers settings with the usage switch, how long usage is kept and Rebuild usage (sample data)](../ux/screenshots/web-admin-answers-settings-desktop-dark.png)

Added to the Answers **Settings** tab, saved like the other switches:

- **Record question usage**: "Records which metrics, fields and datasets each answer used, for the Questions tab. It changes no answer and stores no question, query or value." While it is off the card adds: "New answers are not recorded and the Questions tab is hidden. What was recorded is kept. A later rebuild also records answers given while this is off."
- **Keep usage for**: "Always" or "A number of days" (30 to 3650). A shorter time asks first.
- **Rebuild usage**: the card has its own ontology picker, because the Settings tab has none; the only ontology is preselected. It starts the job, follows it (`usePolling`, the kit's progress), offers Cancel, and follows a rebuild found running on load. It needs both switches on, as saved. A rebuild being followed while either is switched off, or whose ontology is deleted, is no longer followed, and the card says "Question usage or Answers was turned off, or this ontology was deleted. Reload the page to see what is on." The ontology is kept in the address (`&ontology=<id>`), so the work-in-progress link and a reload open the same rebuild; the last one that ended is shown too, with its counts.
