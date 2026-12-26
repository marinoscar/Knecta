import type { UsagePattern } from './usage.types';

/**
 * A pattern in words, from names of model elements only: "net_sales_revenue by
 * product.category, per month, filtered by customer.region".
 *
 * A date grouped as it is reads like any other key. A date without a time step
 * (only filtered, or a step that could not be read) is "over" that date, so a
 * question about a period and one about all the data do not read the same.
 *
 * A relationship is named only when the model has several between its two
 * datasets (`paired`): "through order_bill_to".
 */
export function patternLabel({ metrics, adaptedMetrics, groupBy, filters, time, datasets, relationships }: UsagePattern, paired: ReadonlySet<string>): string {
  const changed = adaptedMetrics.length;
  const measures = [...metrics, ...(changed === 0 ? [] : [changed === 1 ? 'a changed metric' : `${changed} changed metrics`])];
  const keys = time?.grain === 'raw' ? [...groupBy, time.field] : groupBy;
  const filtered = [...new Set(filters.map((f) => f.field))];
  const through = relationships.filter((name) => paired.has(name));
  const parts = [
    ...(keys.length > 0 ? [`by ${listed(keys)}`] : []),
    ...(time && time.grain !== 'raw' ? [time.grain ? `per ${time.grain}` : `over ${time.field}`] : []),
    ...(filtered.length > 0 ? [`filtered by ${listed(filtered)}`] : []),
    ...(through.length > 0 ? [`through ${listed(through)}`] : []),
  ];
  return [measures.length > 0 ? listed(measures) : `rows of ${listed(datasets)}`, parts.join(', ')].filter(Boolean).join(' ');
}

/** "a", "a and b", "a, b and c". */
function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
