import { compileDenyPatterns, type DenyMatcher } from '../value-index/deny-patterns';
import { datasetLabel } from '../../semantic-models/agent/osi/knecta-extensions';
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

/** `dataset.field` in lower case: the key of `FieldNames`. */
export const fieldKey = (dataset: string, field: string): string => `${lower(dataset)}.${lower(field)}`;

/**
 * Display names the business model gives to fields (#856), by `fieldKey`:
 * read with `BusinessOntologyReadService.attributeDisplayNames`. They win over
 * the field's label.
 */
export type FieldNames = ReadonlyMap<string, string>;

/** Field words that name nothing without their dataset (#856). */
const GENERIC = new Set(['name', 'type', 'status', 'code', 'category', 'description', 'date', 'id']);

/** `suppliers` → `supplier`, `categories` → `category`, `address` → `address`. */
function singular(word: string): string {
  if (/(ss|us|is|series|news)$/.test(word)) return word;
  if (/[^aeiou]ies$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/(ss|sh|ch|x|status)es$/.test(word)) return word.slice(0, -2);
  return word.replace(/s$/, '');
}

/** The words of a dataset's label in singular: `dim_suppliers` → `supplier`, "Order Items" → `order item`. */
function datasetWords(dataset: Pick<OSIDataset, 'name'>): string[] {
  const label = datasetLabel(dataset)?.trim();
  const words = humanize(label || dataset.name.replace(/^(dim|fact|fct|stg|tbl|vw)_/i, '')).split(' ');
  return [...words.slice(0, -1), singular(words[words.length - 1])];
}

/**
 * The name of a field in a suggested question (#856): the business model's
 * display name, else `fieldLabel`. The dataset's label comes first, in
 * singular, when the name alone says too little: a generic word ("status" →
 * "order status"), or a field of another dataset than the measure's
 * (`otherDataset`: "legal name" → "supplier legal name"). A word the name
 * already has is not repeated ("product name" of `products` stays).
 */
export function questionLabel(
  dataset: Pick<OSIDataset, 'name'>,
  field: Pick<OSIField, 'name' | 'label'>,
  options: { otherDataset?: boolean; names?: FieldNames } = {},
): string {
  const label = fieldLabel({ name: field.name, label: options.names?.get(fieldKey(dataset.name, field.name)) ?? field.label });
  const words = label.split(' ');
  const own = datasetWords(dataset);
  const bare = words.map(singular);
  if (own.every((w) => bare.includes(singular(w)))) return label;
  const rest = words.filter((_, i) => !own.some((w) => singular(w) === bare[i]));
  if (!options.otherDataset && !GENERIC.has(rest[0])) return label;
  // "order item" + "item status" → "order item status"
  let shared = Math.min(own.length, words.length);
  while (shared > 0 && !own.slice(-shared).every((w, i) => singular(w) === bare[i])) shared--;
  return [...own, ...words.slice(shared)].join(' ');
}

const NOTHING_DENIED = compileDenyPatterns([]);

/** Categorical-looking field names: `*_name`, `status`, `segment`, `category`, `region` and similar. */
const CATEGORICAL = /(^|_)(name|status|segment|category|type|region|city|country|channel|tier|class|group|title|level|kind)$/i;
/** Identifier-looking field names. */
const IDENTIFIER = /(^id$|_id$|_key$|_code$|^code$|_uuid$|_number$|_no$)/i;

export interface DimensionField {
  dataset: string;
  field: string;
  /** Its own label; in a question use `questionLabel`. */
  label: string;
  /** 0: a declared non-time dimension; 1: a `*_name` field; 2: another categorical-looking field. */
  rank: number;
}

/**
 * The dimension fields of a dataset, best first: declared non-time
 * dimensions, then `*_name` fields, then other categorical-looking fields.
 * Never a key, a time field or a field a deny pattern matches.
 */
export function dimensionFields(dataset: Pick<OSIDataset, 'name' | 'fields' | 'primary_key'>, deny: DenyMatcher = NOTHING_DENIED): DimensionField[] {
  const keys = new Set((dataset.primary_key ?? []).map(lower));
  const out: DimensionField[] = [];
  for (const f of dataset.fields ?? []) {
    if (!f?.name || typeof f.name !== 'string') continue;
    const name = f.name;
    if (keys.has(lower(name)) || IDENTIFIER.test(name) || deny.name(name)) continue;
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
  deny: DenyMatcher = NOTHING_DENIED,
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
