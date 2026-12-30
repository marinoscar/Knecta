# Number formats of result columns

Status: built (epic #1484). The format is worked out and sent (NF.1, #1485), can be stored on a field or metric of a semantic model (NF.4, #1488), is set by a person in its editors (NF.5, #1489), is proposed when a model is generated (NF.6, #1490), is shown in the Excel workbook (NF.7, #1491), is drawn by the web result table, live preview (NF.2, #1486) and charts (NF.3, #1487), and the answer text and the Deep research report write numbers in it (NF.8, #1492).

An answer once showed the year 2023 as `2,023`. A number alone does not say what it is, so the API decides, for every numeric column of a result, what the number means. The web and later consumers only draw it.

## The type

`apps/api/src/common/format/number-format.ts`:

```ts
type NumberFormatKind = 'year' | 'code' | 'count' | 'amount' | 'percent' | 'unit' | 'number';

interface NumberFormat {
  kind: NumberFormatKind;
  decimals?: number;                      // 0-10, always shown in full; absent for year and code
  currency?: string;                      // ISO 4217; amount only, and only when the semantic model states it
  percentScale?: 'fraction' | 'percent';  // fraction: 0.125 is 12.5%; percent: 12.5 is 12.5%; always set for percent
  unit?: string;                          // unit only
  source: 'model' | 'sql' | 'name' | 'default';  // which rule decided
}
```

## The kinds

| Kind | Example | How it is written |
|---|---|---|
| `year` | `2023` | as is, no separator (`2023.0` is `2023`) |
| `code` | `10452` | as is, no separator |
| `count` | `12,450` | separators, no decimals |
| `amount` | `12,480,350.75`, with `USD` `$12,480,350.75` | separators, `decimals`, the narrow currency symbol when a currency is stated; a currency `Intl` refuses gives no symbol |
| `percent` | `12.5%` | `decimals` and `%`; a `fraction` is multiplied by 100 first |
| `unit` | `40.5 kg` | number, space, unit |
| `number` | `0.0342`, `1,234.57` | separators and `decimals` |

`formatNumberValue(value, format, locale = 'en-US')` writes a value. What is not a finite number is returned as `String(value)`; `-0`, and a value that rounds to zero, is written without a sign. The test vectors are `number-format.vectors.json` (locale `en-US`); any other formatter of this type runs the same file.

## The four rules

A column whose type is not `number` has no format. Else the first rule that gives one wins (`apps/api/src/data-agent/agent/utils/column-formats.ts`):

1. **The semantic model** states the column's format ("In the semantic model" below). A format that reaches a column this way keeps `source: 'model'`.
2. **The SQL** that ran, after any repair, proves it (`source: 'sql'`).
3. **The name and the values** together (`source: 'name'`).
4. **The default** (`source: 'default'`): `number`, with decimals by size.

### What the SQL says

`apps/api/src/common/sql/output-formats.ts`. Select items are matched to result columns by position. Brackets and casts are looked through. A plain column is followed into its CTE or subquery, at most 10 deep.

| Expression | Format |
|---|---|
| `EXTRACT(YEAR FROM x)`, `YEAR(x)`, `DATE_PART('year', x)`, `DATEPART(year, x)` | `year` |
| the same for quarter, month, week, day, hour | `code` |
| `TO_CHAR`, `DATE_FORMAT`, `FORMAT`, `STRFTIME` | `code` |
| `COUNT(…)`, also `DISTINCT` and with `OVER` | `count` |
| `SUM`, `AVG`, `MIN`, `MAX`, `MEDIAN` | that of the expression inside; none for `AVG` or `MEDIAN` of a count, and for `SUM` or `AVG` of a year or code |
| `COALESCE`, `NULLIF`, `ABS` | that of the first argument |
| `ROUND(x, n)`, `n` a literal from 0 to 10 | that of `x`, else `number`, with `decimals: n` (a year, code or count stays as it is) |
| a chain of `*` and `/` that multiplies by 100 and divides | `percent`, `percentScale: 'percent'` |
| `a + b`, `a - b` with the same format on both sides | that format |
| a plain column | its own format when the caller knows one |
| anything else | none |

Nothing is known of any column when the statement cannot be parsed, has a `*`, has another number of select items than the result has columns, or is a set operation (`UNION`). Some dialect grammars of the parser cannot read some statements (for example `CAST(EXTRACT(…) AS INT)` in Databricks, and `EXTRACT` in SQL Server, which has none); rules 3 and 4 then apply.

### Name and values

Used only for a plain column, or when the SQL could not be read. A calculated expression is never read by its name. The name is split into words (`_`, spaces, camel case) without case.

- **year**: the last or first word is `year`; no word is `this`, `last`, `prior`, `previous`, `per`, `next`, `to`, `over` or `current`; every value is a whole number from 1900 to 2100.
- **code**: the last word is `id`, `code`, `key`, `zip`, `postcode`, `sku` or `phone` and every value is whole; or a word is `month` or `period` and every value is a whole `YYYYMM`.

A name that only says percent (`margin_pct`) does not make a percent: the scale would be a guess.

### Defaults

| Case | Decimals |
|---|---|
| `count` | 0 |
| `amount` | those of the currency, else 2 |
| `percent` | 1 |
| `unit`, `number` | by size: all values whole 0; largest absolute value 1 or more 2; 0.001 or more 4; smaller, two significant digits of the largest, at most 10. Never more than the most decimals a value has |

A `year` from the SQL is refused when a value is not a whole number from 0 to 9999.

## In the semantic model

A field or a metric may state its format: the value `number_format` of its Knecta extension (`custom_extensions`, vendor `COMMON`).

```json
{"knecta":{"number_format":{"kind":"amount","decimals":2,"currency":"USD"}}}
```

| Key | Rule |
|---|---|
| `kind` | required: `year`, `code`, `count`, `amount`, `percent`, `unit` or `number` |
| `decimals` | whole number from 0 to 10; not with `year`, `code` or `count` |
| `currency` | three capital letters; only with `amount` |
| `percent_scale` | `fraction` or `percent`; required with `percent`, only there |
| `unit` | 1 to 20 characters, one line; required with `unit`, only there |

No other key is allowed. A format on a dataset, relationship or concept means nothing.

**Code:** `apps/api/src/semantic-models/agent/osi/number-format-value.ts` holds the schema and `readNumberFormat(fragment)`, which answers the `NumberFormat` (`percent_scale` as `percentScale`, `source: 'model'`), or null for none or an invalid one; it never throws. The rules are checked in the structural validator (`validateAndFixModel`), which every write runs: create and replace of an element, `elements/check`, `PATCH` of the document, YAML and JSON import, `validate`. A broken value is 422 `MODEL_INVALID` with a problem pointing at the element (an import answers its own `IMPORT_INVALID`, `validate` lists it in `fatalIssues`).

**It says how a value is shown, nothing about the data** (`KNECTA_PRESENTATION_KEYS`):

| Where | The format |
|---|---|
| model hash ("ontology out of date"), ontology graph, context pack, embeddings, prompts | left out: setting, changing or removing it leaves them identical |
| change of structure (`access/model-structure.ts`) | a text: a person with level `edit` and no access to the connection may change it |
| element rows | an edit of the element; no review or check status changes, no reference is rewritten |
| change history | one version, the changed field `number_format` |
| regeneration | left out of the comparison; the element keeps its format, a run's is taken only for an element without one that is not protected (applying a waiting version by hand takes its format too when the element has none) |
| element summaries (list, detail, check again) | `numberFormat`, only when set |
| YAML and JSON export (0.1.1 and 0.3) and import | carried in the extension |

**In Excel** (#1491): the semantic model workbook has a Number format column on Fields and Metrics, one text per format, and an import changes, adds or removes a format (`EXCEL-WORKBOOKS.md`, "Number format"). The ontology workbook and the answers export have none, and the cells of a workbook are not formatted by it.

**In an answer** (`apps/api/src/data-agent/agent/utils/model-formats.ts`): built once per answer from the model as it is now, so no rebuild is needed; no query, no cache. A result column traced to a table and column finds the dataset among those of the step's connection, then the field that reads the column (for a query dataset also the field of that name). The rules for aggregates apply to the format: `SUM(net_amount)` keeps an amount in USD, `COUNT` is a count, `net_amount / orders` gets none. A calculated column (not a plain one) with the name of a metric that states a format, without case, takes the metric's. Two metrics of one name with different formats state nothing. Standard and Deep research do the same.

## Proposed at generation

The describe call (one per batch of columns) and the metrics call of a generation run also answer `number_format` for each field and metric: `{ kind, decimals, currency, percent_scale, unit }`, every key required and nullable, or `null` (`NumberFormatProposalSchema`, `agent/osi/number-format-proposal.ts`). No call is added and the warehouse is not asked anything more. The prompts ask for `null` unless the evidence is clear, and always for text, dates and booleans.

`acceptProposedFormat` (same file) decides in code what is stored. It never fails a call or causes a retry: a bad proposal is no format, and the field or metric is otherwise complete.

| Proposal | Result |
|---|---|
| a value the kind does not take (`currency` of a count, `decimals` of a year) | that value is left out |
| `currency` in small letters, `decimals` outside 0 to 10 | capitals; 0 or 10 |
| breaks a rule of a stored format (a `percent` without a scale, a `unit` without a unit or over 20 characters, a currency that is no code) | dropped whole |
| any format on a column that is not numeric | dropped whole |
| `year`, and the smallest or largest profiled value is outside 1900 to 2100 | dropped whole |
| `percent` with `fraction`, and an absolute smallest or largest value over 10 | dropped whole |
| a `currency` nothing states | the currency is left out, the rest stays |

A currency is stated when the generation context the call was given, or the name or comment of a column behind the value, holds its code, symbol or name in English or Spanish (`agent/osi/currency-mentions.ts`: a list of common currencies; another one is recognised only by its code in capitals). "Dollars" and "pesos" without a country count for those currencies; "peso" and "pounds" alone count for none. For a metric the columns are those its formula reads; the name the model chose for the metric is not evidence. The profile has no smallest or largest value of a metric, so only the other rules apply to it.

- **Regeneration** follows "In the semantic model": a stated format is never replaced.
- **AI drafts of a metric** use the same shape and cleaning. The person's request counts as context, and a format the form already has is kept. Dataset drafts change no format.
- **The verifier and the repair step** neither see nor change it.
- **Run report:** `numberFormats: { fields, metrics, dropped }`, counts only. `dropped` counts proposals dropped whole, not a currency left out; `metrics` counts kept metrics.

## In the web

`apps/web/src/ui/numberFormat.ts` (design system §8.15):

- `formatNumberValue` behaves as the API's and runs the same vectors; its locale is the browser's.
- The result table (also in a shared chat) and the live preview write a numeric cell with `formatNumberCell`: the column's format, else `fallbackFormat` (rules 3 and 4 over the stored rows; the SQL is not read). A value of 1e15 or more is shown as it is.
- `year` and `code` columns are left-aligned. Where the shown text says something else than the value (rounded, `%`, currency, unit), the table gives the exact value on hover, focus and to assistive technology.
- The research report shows no table of stored rows.

## In the editors

A person sets the format in the metric editor, the field form of the dataset editor and the field panel; the metric panel shows it in words. All use one section, `authoring/NumberFormatInput.tsx` (values and words in `numberFormatValue.ts`).

- **Automatic** stores nothing: the key is removed, and no empty extension is left.
- A new amount starts with 2 decimals and a new percent with 1; both are stored. Changing the kind drops the values the new kind does not take.
- A percent without "How the value is stored", or a unit without its unit, cannot be saved.
- A field has the section when its data type may be a number (or is not known), or a format is stored.
- Without access to the connection a person with level `edit` can still change it.
- A `number_format:` problem of the API is shown at the section. The display name shares its pointer, so the message tells them apart.
- Change history shows it as **Number format**, in words ("Amount, 2 decimals, USD").

### Charts

The numbers of a `ChartSpec` stay raw; the spec says how they are written (see "Where it is"). `ChartRenderer.tsx` and `chartAxis.ts` in `components/data-agent/` draw it.

- **Axis ticks** are short: `compactNumber(value, format)` writes 10,000 and above (in the number shown) as `12.48M` or `12.5K`, with at most 2 fraction digits, and a smaller value in its format without forced zeros. A currency symbol and `%` stay, a unit is left out, a `year` or `code` is never shortened.
- Two ticks never read the same: `tickLabeller` uses up to 4 fraction digits to tell them apart, else the full value.
- A vertical number axis is as wide as its longest tick label needs, from 45 to 120 px. A `count` axis has no half steps.
- **Tooltips** give the full value, as the result table writes it; a missing value gives no text. A scatter point names both axes, each in its own format.
- A series is written in its own `format`, else in `valueFormat`. There is one value axis, ticked in `valueFormat`.
- The chart's **Table view** writes numbers as the result table does, with the exact value on hover, focus and to assistive technology. The category column is text.
- Switching the chart type in the browser keeps `valueFormat`, `xFormat` and each series' `format`; a pie takes the format of the series it is made from.
- A chart without formats (an older message) takes `fallbackFormat` over its values.
- **Download PNG** draws the chart's own SVG, so it has the same ticks.

## Where it is

- `stepResults[].columns[].format` in message metadata (Standard mode, the joined result of several connections included), absent when a column has none.
- `stepResults[].chartSpec` (NF.3): `valueFormat` (the values of `series` and `slices`, and `y` of a scatter: the format of the first measure), `xFormat` (`x` of a scatter only) and `series[].format` (only when it writes a number differently from `valueFormat`; the series of a pivot share the one measure's format). `buildChartSpec` takes the formats of the step it draws, which may be an earlier one. Category labels are text and have no format. Absent when the column has none, and on older messages. The `charts` of MCP `ask_question` carry the same.
- `step_result` events: `formats`, by column position, `null` for a column without one; the field is absent when no column has one.
- Deep research: the steps of a sub-question have the same in the run's state and its `step_result` events. Research messages store no `stepResults`, and the combine of a dependent sub-question sends no `step_result`.
- For a result joined from several results (`duckdb`), a column takes the format of the input column of the same name, unless two inputs differ.

Types and formats are worked out over all returned rows, not only the 100 stored. If working them out fails, the step goes on without a format.

## In the text the API and the model write

**Answer text.** The model that writes a data answer sees raw rows. When a column has a format whose `source` is not `default`, its prompt has the block **How to write the numbers**: one line per column (at most 30), by name, with a fixed description of the format and, for a percent, whether the values are fractions or already percents. An amount without a currency says not to add one. The block holds no value of the result, and without a line the prompt is unchanged. The rewrite after a failed answer numbers check gets the same block (`DATA_AGENT.md`, "The Explainer").

**Deep research report.** Code writes every figure of the report: each value slot is formatted with `formatNumberValue` in `en-US`. A `year` or `code` column is a label: it is never summed, averaged or compared (`DATA_AGENT_RESEARCH.md`, "Report as built").

The rows fallback of both (`column = value` lines) shows the raw values.

## Rules that must hold

- A format is for display only. Stored rows, SQL, results, Copy and Download CSV keep the raw value; sorting uses the raw value.
- The exact value can always be reached (hover or focus).
- One format per column.
- No currency is guessed, and no percent scale.
- A format never makes an ontology out of date, never resets a review status or check, and never enters the graph.
- Code decides, not a model.
- Nothing breaks without a format.
- No value is logged: column names, kinds and counts at most.
- The API decides what a number is; the web draws it in the browser's language. Text the API writes uses `en-US`.
