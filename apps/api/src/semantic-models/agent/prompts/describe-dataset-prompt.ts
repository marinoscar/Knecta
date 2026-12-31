/**
 * Prompt of one `describe_datasets` call (SMQ.6, #314). The model receives
 * the evidence of one table (or of one batch of its columns, with the table
 * summary repeated) and answers with labels, descriptions, `is_time` and
 * synonyms. It is told not to guess: an unknown meaning is null. Synonyms
 * are the 0-5 words a business user would type for a column (alternate
 * terms, the expanded abbreviation, domain words; SMS.5, #464), never a
 * meaning the evidence does not support. A column that stores one meaning in
 * several forms gets a short instruction that says so (#1556), never a list of
 * equivalent values. No metrics (SMQ.8 owns them) and no
 * spec text.
 *
 * Sample values reach this prompt only for low-cardinality text columns
 * outside the deny patterns (see `profile/table-profile.ts`). The prompt is
 * stored in the run's LLM traces and never logged.
 */
import { describedValues, type ColumnProfile, type TableProfile } from '../profile/table-profile';
import { contextBlock, type PromptContext } from '../../context/context-block';

export interface DescribeBatch {
  /** 1-based batch number and batch count */
  index: number;
  count: number;
  columns: ColumnProfile[];
}

export interface DescribePromptParams {
  profile: TableProfile;
  databaseName: string;
  /** The connection and its engine, in a run with several sources. */
  connection?: string;
  modelName: string;
  batch: DescribeBatch;
  /** The generation context (and run instructions): first in the prompt. */
  context?: PromptContext;
  /** `describeUsageBlock`: after the context, before the rest. */
  usage?: string;
  /** Notes for this call only (a draft request). */
  instructions?: string;
  /** Validation error of the previous answer, for the one retry */
  previousError?: string;
}

/** Split columns into batches of at most `columnsPerCall`. Pure. */
export function batchColumns(columns: ColumnProfile[], columnsPerCall: number): DescribeBatch[] {
  const size = Math.max(1, Math.floor(columnsPerCall));
  const count = Math.max(1, Math.ceil(columns.length / size));
  const batches: DescribeBatch[] = [];
  for (let i = 0; i < count; i++) {
    batches.push({ index: i + 1, count, columns: columns.slice(i * size, (i + 1) * size) });
  }
  return batches;
}

function pct(share: number | null): string | null {
  return share === null ? null : `${Math.round(share * 1000) / 10}%`;
}

/** One line of evidence per column. Keys absent when unknown. */
export function describeColumnLine(col: ColumnProfile, profile: TableProfile): string {
  const fk = profile.foreignKeys.find((f) => f.fromTable === profile.name && f.fromColumns.includes(col.name));
  const evidence: Record<string, unknown> = {
    name: col.name,
    type: col.dataType,
    ...(col.isPrimaryKey ? { primary_key: true } : {}),
    ...(fk ? { references: `${fk.toTable}.${fk.toColumns[fk.fromColumns.indexOf(col.name)] ?? fk.toColumns[0]}` } : {}),
    ...(col.comment ? { comment: col.comment } : {}),
  };
  if (col.status === 'profiled') {
    evidence.distinct = col.distinctCount;
    evidence.empty = pct(col.emptyShare);
    if (col.isUnique) evidence.unique = true;
    if (col.allEmpty) evidence.all_empty = true;
    if (col.min !== null || col.max !== null) evidence.range = [col.min, col.max];
    if (col.dateFormat) evidence.date_format = col.dateFormat;
    const values = describedValues(col);
    if (values.length > 0) evidence.values = values;
  } else {
    evidence.profile = 'unavailable';
  }
  return JSON.stringify(evidence);
}

const EXAMPLES = `Example 1 (columns with evidence):
{"name":"ord_dt","type":"date","distinct":812,"empty":"0%","range":["2021-01-03","2024-06-30"]}
{"name":"sts_cd","type":"character varying","distinct":3,"empty":"0%","values":["A","C","P"]}
{"name":"net_amt","type":"numeric","distinct":9310,"empty":"0%","range":["0.50","18250.00"]}
→ {"name":"ord_dt","label":"Order Date","description":"Date the order was placed.","is_time":true,"synonyms":["order date","purchase date","date ordered"],"number_format":null,"instructions":null}
→ {"name":"sts_cd","label":"Status Code","description":"Order status code (A, C or P); the meaning of each code is not documented.","is_time":false,"synonyms":["status","order status"],"number_format":null,"instructions":null}
→ {"name":"net_amt","label":"Net Amount","description":"Net amount of the order.","is_time":false,"synonyms":["net amount","net revenue","net sales"],"number_format":{"kind":"amount","decimals":2,"currency":null,"percent_scale":null,"unit":null},"instructions":null}

Example 2 (opaque name, no evidence of meaning):
{"name":"x7_flag","type":"integer","distinct":2,"empty":"40%","range":["0","1"]}
→ {"name":"x7_flag","label":"X7 Flag","description":null,"is_time":false,"synonyms":[],"number_format":null,"instructions":null}

Example 3 (one meaning stored in several forms):
{"name":"country","type":"text","distinct":5,"empty":"0%","values":["United States","Costa Rica","US","Italy","USA"]}
→ {"name":"country","label":"Country","description":"Country of the supplier; the same country is written in more than one way.","is_time":false,"synonyms":["supplier country"],"number_format":null,"instructions":"The same country is stored in several forms, for example United States, US and USA. Check the stored values and include every form of the country asked for."}`;

/**
 * How a prompt names the source of a query dataset: the tables it reads, never
 * the query text (docs/research/datasets-from-a-query.md, section 21, point 92).
 */
export function queryDatasetLabel(reads: readonly string[] | undefined): string {
  return reads && reads.length > 0 ? `a query over ${reads.join(', ')}` : 'a query';
}

export function buildDescribeDatasetPrompt(params: DescribePromptParams): string {
  const { profile, batch } = params;
  const partial = batch.count > 1;
  // A query dataset (#673) is named by its dataset and the tables it reads: the query text never enters a prompt
  const query = profile.queryDataset !== undefined;
  const header = [
    query ? `Dataset: ${profile.queryDataset} (${queryDatasetLabel(profile.queryReads)})` : `Table: ${profile.table}`,
    `Database: ${params.databaseName}`,
    params.connection ? `Connection: ${params.connection}` : null,
    `Model: ${params.modelName}`,
    profile.comment ? `Table comment: ${profile.comment}` : null,
    profile.rowCountEstimate !== null ? `Estimated rows: ${profile.rowCountEstimate}` : null,
    profile.sampledRows !== null ? `Profiled rows (sample): ${profile.sampledRows}` : 'Profiled rows (sample): unavailable',
    `Columns: ${profile.columns.length}`,
  ].filter(Boolean).join('\n');

  const summary = partial
    ? `\n\nThis table is wide and is described in ${batch.count} parts. This is part ${batch.index} of ${batch.count}: describe only the ${batch.columns.length} columns listed below. All column names of the table, for context: ${profile.columns.map((c) => c.name).join(', ')}`
    : '';

  return `${contextBlock(params.context)}${params.usage ?? ''}You describe one ${query ? 'dataset, the result of a query,' : 'database table'} for a semantic model, from the evidence below.${
    query ? ' Its columns are the columns of the result; describe it as you would a table.' : ''
  }

## Table
${header}${summary}

## Column evidence (one JSON object per line)
"distinct" and "empty" are measured on the sample. "unique" means almost every non-empty value is different. "all_empty" means no sampled row has a value. "values" are the most frequent values (cut to 25 characters); they are all of them when there are as many as "distinct". "profile": "unavailable" means no evidence could be read.
${batch.columns.map((c) => describeColumnLine(c, profile)).join('\n')}
${params.instructions ? `\n## Instructions from the user\n${params.instructions}\n` : ''}
## Rules
- Describe what the evidence shows. Do not guess: when the meaning of the table or a column is unknown, return null for its description and say nothing more.
- Synonyms: 0 to 5 words or short phrases a business user would type to mean this column or table. Give common alternate business terms, the expanded form of an abbreviation (ord_dt → "order date") and domain words (net_amt → "net revenue"). The label itself is a valid synonym.
- Never guess a meaning for a synonym that the name, a comment, the profile or the user's instructions do not support, and never give a synonym that belongs to a different column. When the meaning is unknown, the list is empty.
- Abbreviated or opaque names: describe them from their values and comments, or say that the meaning is unknown.
- "is_time" is true only for date or time columns, or text columns with a "date_format".
- "number_format" says how a number is written: "year", "code" (an identifier or a code), "count", "amount" (money), "percent", "unit" (a measure in "unit") or "number". It is null unless the evidence is clear, and always null for text, dates and booleans. Give "currency" only when the context, a comment or the column name states it, never because the values look like money. Use "percent" only when "range" or the context shows whether 0.5 or 50 means 50% ("percent_scale"), else null.
- Look in "values" for one meaning stored in several forms: codes mixed with names, upper and lower case, abbreviations, spelling variants. Only then write the column's "instructions": say that the issue exists, give one example from "values" and say what to do, in at most two sentences. It is a note about the issue, not a list of the values or of what each one means. Different meanings are not several forms, and when you are not sure, it is null.
- A description must not claim one format ("two-letter code") when "values" show several.
- A column with "all_empty" gets a label only; its description is written by the system.
- Return exactly one entry in "fields" for each column listed above, with "name" exactly as given. Do not add columns.
- "dataset.name" is ${query ? 'the name of the dataset' : 'the table name without the schema'}: ${profile.name}.
- Labels are short and readable ("Customer ID" for customer_id). Descriptions are one or two plain sentences.

## Output
A JSON object: {"dataset": {"name", "label", "description" (string or null), "synonyms" (list), "instructions" (string or null)}, "fields": [{"name", "label", "description" (string or null), "is_time" (boolean), "synonyms" (list), "number_format" (null or {"kind", "decimals", "currency", "percent_scale", "unit"}), "instructions" (string or null)}]}

${EXAMPLES}
${params.previousError ? `\n## Your previous answer was rejected\n${params.previousError}\nAnswer again, correcting this.\n` : ''}`;
}
