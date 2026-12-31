/**
 * Prompt of `propose_metrics` (SMQ.8, #316): one call per model (or per
 * connected group of datasets for a large model). The model sees labels,
 * data types, profile flags and the values of columns that hold few (#1345),
 * so that it filters on values that exist, and the relationships of the model. Zero metrics is a valid answer.
 */

import { contextBlock, type PromptContext } from '../../context/context-block';

export interface MetricPromptField {
  name: string;
  label?: string;
  dataType?: string;
  /** Flags from the profile and the keys: `primary key`, `foreign key`, `unique`, `empty`, `time`. */
  flags: string[];
  /** Values the profile saw in a text column with few of them; there may be others. */
  values?: string[];
}

export interface MetricPromptDataset {
  name: string;
  label?: string;
  description?: string;
  /** The connection and its engine, in a model with several sources. */
  connection?: string;
  fields: MetricPromptField[];
}

export interface MetricPromptRelationship {
  from: string;
  to: string;
  fromColumns: string[];
  toColumns: string[];
}

export interface ProposeMetricsPromptParams {
  modelName: string;
  datasets: MetricPromptDataset[];
  relationships: MetricPromptRelationship[];
  maxMetrics: number;
  /** The generation context (and run instructions): first in the prompt. */
  context?: PromptContext;
  /** `metricUsageBlock`: after the context, before the rest. */
  usage?: string;
  /** What a draft request asks for. */
  instructions?: string;
  /** #563: the SQL engine of the source in plain words (`Snowflake`), or null when unknown. */
  engine?: string | null;
}

function formatDataset(d: MetricPromptDataset): string {
  const head = `### ${d.name}${d.label && d.label !== d.name ? ` (${d.label})` : ''}`;
  const desc = d.description ? `\n${d.description.slice(0, 400)}` : '';
  const fields = d.fields
    .map((f) => {
      const parts = [f.dataType || 'unknown type', ...f.flags];
      return `- ${d.name}.${f.name}${f.label && f.label !== f.name ? ` "${f.label}"` : ''}: ${parts.join(', ')}${f.values?.length ? `; values include ${f.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ')}` : ''}`;
    })
    .join('\n');
  const connection = d.connection ? `\nConnection: ${d.connection}` : '';
  return `${head}${connection}${desc}\n${fields}`;
}

export function buildProposeMetricsPrompt(p: ProposeMetricsPromptParams): string {
  const rels = p.relationships.length
    ? p.relationships
        .map((r) => `- ${r.from}.${r.fromColumns.join(',')} -> ${r.to}.${r.toColumns.join(',')}`)
        .join('\n')
    : 'None. Every metric must use a single dataset.';
  const engine = p.engine ?? null;
  const several = p.datasets.some((d) => d.connection);
  const runsOn = several ? 'the engine of its datasets (their connection)' : (engine ?? 'the source database');
  return `${contextBlock(p.context)}${p.usage ?? ''}You propose business metrics for the semantic model "${p.modelName}".${engine ? ` Its data is in ${engine}.` : ''}

A metric is a business measure that someone would ask for by name: revenue, average order value, return rate, active customers. Propose at most ${p.maxMetrics}. Fewer is better than padding: **returning zero metrics is a valid and good answer** when the data holds no clear business measure.

## Datasets
${p.datasets.map(formatDataset).join('\n\n')}

## Relationships (the only joins allowed)
${rels}
${p.instructions ? `\n## Business context from the user\n${p.instructions}\n` : ''}
## Rules
1. One SQL aggregate expression per metric that ${runsOn} runs. Prefer plain standard SQL. Name every column fully qualified as \`dataset.field\`, with the dataset and field names exactly as listed above. No SELECT, FROM, WHERE, subquery, window function or GROUP BY.
2. A metric may use several datasets only when the relationships above connect them.
3. Never SUM or AVG a key, an identifier, a foreign key or a code (postcode, phone number, year, *_id, *_code). Counting distinct keys (number of customers) is fine.
4. No plain single-column aggregate such as \`SUM(orders.tax_amount)\` or \`AVG(products.price)\`: that is the column's default aggregation, not a metric. A metric combines columns, filters, or divides.
5. A ratio states its numerator and denominator in the description and guards the denominator with NULLIF(..., 0).
6. \`question\` is the business question the metric answers, in plain words. A metric without a real question is not a metric.
7. Never propose two metrics with the same formula.
8. Never use \`FILTER (WHERE ...)\`. Put a condition inside the aggregate: \`SUM(CASE WHEN <condition> THEN <value> END)\`.
9. When a condition compares a column with a text, take the text from the values listed for that column, spelled exactly the same. The list may not be complete, but never guess a value: use one that is not listed only when the business context names it.${several ? '\n10. The datasets are in several connections. Prefer metrics over datasets of one connection. A metric over two connections cannot be tested: propose one only when it is a measure the business clearly asks for (rule 2 does not hold for it).' : ''}

## Number format
"number_format" says how the metric's result is written: "year", "code", "count", "amount" (money), "percent", "unit" (a measure in "unit") or "number". It is null unless the evidence is clear. Give "currency" only when the context or a column name states it, never because the result is money. Use "percent" only when the formula or the context shows whether 0.5 or 50 means 50% ("percent_scale"), else null.

## Examples
Good:
- total_revenue: \`SUM(order_lines.quantity * order_lines.unit_price)\`, question "What was revenue last quarter?"
- average_order_value: \`SUM(order_lines.quantity * order_lines.unit_price) / NULLIF(COUNT(DISTINCT orders.order_id), 0)\`, question "How much does a customer spend per order?" (numerator: revenue; denominator: orders)
- return_rate: \`COUNT(DISTINCT CASE WHEN orders.status = 'returned' THEN orders.order_id END) * 1.0 / NULLIF(COUNT(DISTINCT orders.order_id), 0)\`, question "What share of orders is returned?"
Bad:
- \`SUM(orders.store_id)\`: sums a foreign key.
- \`AVG(customers.postal_code)\`: averages a code.
- \`SUM(orders.tax_amount)\`: a plain single-column sum.
- \`COUNT(DISTINCT orders.order_id)\` twice under two names: a duplicate.

Answer with the metrics list only (it may be empty).`;
}
