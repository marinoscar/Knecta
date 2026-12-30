# Number formats of result columns

Status: the format is worked out and sent (NF.1, #1485) and can be stored on a field or metric of a semantic model (NF.4, #1488; epic #1484). Editors and drawing: see "Not built yet".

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

**In an answer** (`apps/api/src/data-agent/agent/utils/model-formats.ts`): built once per answer from the model as it is now, so no rebuild is needed; no query, no cache. A result column traced to a table and column finds the dataset among those of the step's connection, then the field that reads the column (for a query dataset also the field of that name). The rules for aggregates apply to the format: `SUM(net_amount)` keeps an amount in USD, `COUNT` is a count, `net_amount / orders` gets none. A calculated column (not a plain one) with the name of a metric that states a format, without case, takes the metric's. Two metrics of one name with different formats state nothing. Standard and Deep research do the same.

## Where it is

- `stepResults[].columns[].format` in message metadata (Standard mode, the joined result of several connections included), absent when a column has none.
- `step_result` events: `formats`, by column position, `null` for a column without one; the field is absent when no column has one.
- Deep research: the steps of a sub-question have the same in the run's state and its `step_result` events. Research messages store no `stepResults`, and the combine of a dependent sub-question sends no `step_result`.
- For a result joined from several results (`duckdb`), a column takes the format of the input column of the same name, unless two inputs differ.

Types and formats are worked out over all returned rows, not only the 100 stored. If working them out fails, the step goes on without a format.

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

## Not built yet

- NF.2 (#1486): the web result table and preview draw the formats.
- NF.3 (#1487): charts.
- NF.5 (#1489): editors.
- NF.6 (#1490): proposed at generation.
- NF.7 (#1491): Excel.
- NF.8 (#1492): the answer text and the research report.
