import type { OSIDataset, OSIField, OSIMetric, OSIRelationship } from '../../semantic-models/agent/osi/types';

/**
 * Names and labels for suggested questions (DA4.22, #356). Pure: no I/O, no
 * model call, no value of any field. A suggestion is built only from names
 * and labels of the semantic model (or of the context pack, which carries
 * the same dataset YAML).
 *
 * Spec: docs/specs/DATA_AGENT.md, "Suggested questions".
 */

const lower = (s: string) => s.toLowerCase();

/** `gross_revenue` → `gross revenue`. */
export function humanize(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\s]+/g, ' ')
    .trim()
    .toLowerCase();
}

/** First letter upper case. */
export function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** Business label of a metric (the OSI metric has no label): its name, humanized. */
export function metricLabel(name: string): string {
  return humanize(name);
}

/** Business label of a field: its label when set, else its name humanized; lower case for use inside a sentence. */
export function fieldLabel(field: Pick<OSIField, 'name' | 'label'>): string {
  const label = typeof field.label === 'string' && field.label.trim() ? field.label.trim() : field.name;
  return humanize(label);
}

/** Compile value-index deny patterns (case-insensitive); an invalid one is ignored. */
export function compilePatterns(patterns: ReadonlyArray<string> | null | undefined): RegExp[] {
  const out: RegExp[] = [];
  for (const p of patterns ?? []) {
    try {
      out.push(new RegExp(p, 'i'));
    } catch {
      // the settings schema already rejects an invalid pattern
    }
  }
  return out;
}

/** True when a field name matches a deny pattern (a sensitive field: email, phone, a person's name and so on). */
export function isDenied(fieldName: string, deny: ReadonlyArray<RegExp>): boolean {
  return deny.some((re) => re.test(fieldName));
}

/** Categorical-looking field names: `*_name`, `status`, `segment`, `category`, `region` and similar. */
const CATEGORICAL = /(^|_)(name|status|segment|category|type|region|city|country|channel|tier|class|group|title|level|kind)$/i;
/** Identifier-looking field names. */
const IDENTIFIER = /(^id$|_id$|_key$|_code$|^code$|_uuid$|_number$|_no$)/i;

export interface DimensionField {
  dataset: string;
  field: string;
  label: string;
  /** 0: a declared non-time dimension; 1: a `*_name` field; 2: another categorical-looking field. */
  rank: number;
}

/**
 * The dimension fields of a dataset, best first: declared non-time
 * dimensions, then `*_name` fields, then other categorical-looking fields.
 * Never a key, a time field or a field a deny pattern matches.
 */
export function dimensionFields(dataset: Pick<OSIDataset, 'name' | 'fields' | 'primary_key'>, deny: ReadonlyArray<RegExp> = []): DimensionField[] {
  const keys = new Set((dataset.primary_key ?? []).map(lower));
  const out: DimensionField[] = [];
  for (const f of dataset.fields ?? []) {
    if (!f?.name || typeof f.name !== 'string') continue;
    const name = f.name;
    if (keys.has(lower(name)) || IDENTIFIER.test(name) || isDenied(name, deny)) continue;
    if (f.dimension?.is_time) continue;
    const declared = f.dimension !== undefined && f.dimension !== null && !f.dimension.is_time;
    const rank = declared ? 0 : /(^|_)name$/i.test(name) ? 1 : CATEGORICAL.test(name) ? 2 : -1;
    if (rank < 0) continue;
    out.push({ dataset: dataset.name, field: name, label: fieldLabel(f), rank });
  }
  // Stable: rank, then field order
  return out.map((d, i) => ({ d, i })).sort((a, b) => a.d.rank - b.d.rank || a.i - b.i).map((x) => x.d);
}

/** Expression of a metric: ANSI_SQL first, else the first dialect. */
export function metricExpression(metric: Pick<OSIMetric, 'expression'>): string {
  const dialects = metric.expression?.dialects ?? [];
  return (dialects.find((d) => d.dialect === 'ANSI_SQL') ?? dialects[0])?.expression ?? '';
}

/** Datasets a metric expression references (`dataset.field`), in order of first appearance. */
export function metricDatasets(expression: string, datasetNames: ReadonlyArray<string>): string[] {
  const byLower = new Map(datasetNames.map((n) => [lower(n), n]));
  const out: string[] = [];
  const re = /([A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*[A-Za-z_"`[]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expression)) !== null) {
    const name = byLower.get(lower(m[1]));
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * The first dimension of a metric: the best dimension field of the datasets
 * its expression reads, then of the datasets those reach through one
 * declared relationship (many to one), in declaration order. Null when none.
 */
export function firstDimensionOfMetric(
  metric: Pick<OSIMetric, 'expression'>,
  datasets: ReadonlyArray<OSIDataset>,
  relationships: ReadonlyArray<OSIRelationship>,
  deny: ReadonlyArray<RegExp> = [],
): DimensionField | null {
  const byName = new Map(datasets.map((d) => [lower(d.name), d]));
  const own = metricDatasets(metricExpression(metric), datasets.map((d) => d.name));
  if (own.length === 0) return null;
  const order: string[] = [...own];
  for (const name of own) {
    for (const r of relationships) {
      if (lower(r.from) === lower(name) && !order.some((o) => lower(o) === lower(r.to))) order.push(r.to);
    }
  }
  let best: DimensionField | null = null;
  for (const name of order) {
    const ds = byName.get(lower(name));
    if (!ds) continue;
    const first = dimensionFields(ds, deny)[0];
    if (first && (!best || first.rank < best.rank)) best = first;
  }
  return best;
}
