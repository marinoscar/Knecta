import type { UsageModelFacts, UsagePattern } from './usage.types';

export type LabelFacts = Pick<UsageModelFacts, 'pairedRelationships' | 'metricDatasets'>;

/**
 * A pattern in words, from names of model elements only: "net_sales_revenue by
 * product.category, per month, filtered by customer.region".
 *
 * A date grouped as it is reads like any other key. A date without a time step
 * (only filtered, or a step that could not be read) is "over" that date, so a
 * question about a period and one about all the data do not read the same.
 *
 * A complete pattern also names each dataset that no metric, key, date or filter is of:
 * "order_count with order_items" is over the orders with items, and is not
 * "order_count". With one dataset only there is nothing to tell apart, so it is never
 * named. Without the metric in the model it cannot be told which these
 * are, so none is named. A partial pattern is not described in full anyway.
 *
 * A relationship is named only when the model has several between its two
 * datasets (`pairedRelationships`): "through order_bill_to".
 */
export function patternLabel(pattern: UsagePattern, { pairedRelationships, metricDatasets }: LabelFacts): string {
  const { metrics, adaptedMetrics, groupBy, filters, time, datasets, relationships } = pattern;
  const changed = adaptedMetrics.length;
  const measures = [...metrics, ...(changed === 0 ? [] : [changed === 1 ? 'a changed metric' : `${changed} changed metrics`])];
  const keys = time?.grain === 'raw' ? [...groupBy, time.field] : groupBy;
  const filtered = [...new Set(filters.map((f) => f.field))];
  const fields = [...groupBy, ...filtered, ...(time ? [time.field] : [])];
  const isNamed = (dataset: string) => metrics.some((m) => metricDatasets.get(m)?.includes(dataset)) || fields.some((f) => f.startsWith(`${dataset}.`));
  const complete = pattern.sqlFingerprint === undefined && metrics.length > 0 && changed === 0;
  const others = complete && datasets.length > 1 && metrics.every((m) => metricDatasets.has(m)) ? datasets.filter((d) => !isNamed(d)) : [];
  const through = relationships.filter((name) => pairedRelationships.has(name));
  const parts = [
    ...(keys.length > 0 ? [`by ${listed(keys)}`] : []),
    ...(time && time.grain !== 'raw' ? [time.grain ? `per ${time.grain}` : `over ${time.field}`] : []),
    ...(filtered.length > 0 ? [`filtered by ${listed(filtered)}`] : []),
    ...(others.length > 0 ? [`with ${listed(others)}`] : []),
    ...(through.length > 0 ? [`through ${listed(through)}`] : []),
  ];
  return [measures.length > 0 ? listed(measures) : `rows of ${listed(datasets)}`, parts.join(', ')].filter(Boolean).join(' ');
}

/** "a", "a and b", "a, b and c". */
function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
