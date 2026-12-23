/**
 * OD.16 (#584): point a field at another column of its table. Pure: no
 * database, no logging, and the given document is never changed.
 *
 * What names the field and what names its column (checked in the code that
 * reads each):
 * - relationships, `primary_key`, `unique_keys` and concept mappings name the
 *   *field*, so they follow by themselves (`source-columns.ts` gives SQL the
 *   column);
 * - a metric's formula goes to the warehouse as it is written, so it names the
 *   *column*: it is rewritten here in every dialect, or reported when that
 *   cannot be done safely;
 * - a computed field that names the old column is reported, never rewritten.
 */
import type { ColumnInfo } from '../../connections/drivers/driver.interface';
import { metricColumnSpans } from '../agent/metrics/metric-expression';
import { knectaValue, setKnectaValues } from '../agent/osi/knecta-extensions';
import { resolveTimeFlag, timeFlagEvidence } from '../agent/utils/time-flag';
import { clearTimeFlagsInDocument, planTimeFlags } from '../agent/utils/time-flag-plan';
import { schemaTableOf } from '../regeneration/regeneration-types';
import { extractElements } from './element-document';
import { plainColumn, sourceColumnOf } from './source-columns';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const lc = (s: string) => s.trim().toLowerCase();

/** SQL words that cannot stand bare as a column name on the supported engines. */
const RESERVED = new Set(
  ('all and any as asc between by case cast check column create cross current_date current_time current_timestamp current_user default delete desc distinct ' +
    'drop else end except exists false for foreign from full grant group having in inner insert intersect into is join left like limit not null offset on or order ' +
    'outer primary references right row rows select set table then to true union unique update user using values when where with').split(' '),
);

/**
 * A column as SQL text. The generator writes the name as it is; so does this,
 * unless the engine would then read another name (a space, a reserved word, a
 * letter case it folds).
 */
export function columnSql(name: string, databaseType: string | null, dialect?: unknown): string {
  const engine = (databaseType ?? '').toLowerCase();
  const folded = engine === 'postgresql' ? name === name.toLowerCase() : engine === 'snowflake' ? name === name.toUpperCase() : true;
  if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name) && folded && !RESERVED.has(name.toLowerCase())) return name;
  return engine === 'databricks' || dialect === 'DATABRICKS' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;
}

/** The other fields of the dataset that read `column`. */
export function fieldsOnColumn(dataset: Obj, column: string, except: Obj): string[] {
  return objects(dataset.fields)
    .filter((f) => f.name !== except.name && lc(sourceColumnOf(f) ?? '') === lc(column))
    .map((f) => String(f.name));
}

export interface FieldRemapInput {
  /** Element key of the field. */
  key: string;
  column: ColumnInfo;
  /** The table's live columns. */
  liveColumns: readonly ColumnInfo[];
  databaseType: string | null;
}

export interface FieldRemapPlan {
  document: Obj;
  /** Keys of the metrics whose formula was rewritten. */
  rewrittenMetrics: string[];
  /** Keys of the metrics that may name the old column and were left as they are. */
  metricsToEdit: string[];
  /** True when a dialect of the field itself computes something from the old column; it was left as it is. */
  fieldToEdit: boolean;
}

/** The document with the field on its new column. The field must be a plain column of a dataset in the document. */
export function planFieldRemap(document: unknown, input: FieldRemapInput): FieldRemapPlan {
  let copy = JSON.parse(JSON.stringify(document)) as Obj;
  // The fragments are the objects inside `copy`
  const elements = extractElements(copy);
  const target = elements.find((e) => e.kind === 'field' && e.key === input.key);
  const field = target?.fragment as Obj;
  const dataset = elements.find((e) => e.kind === 'dataset' && e.key === target?.dataset)?.fragment as Obj;
  const from = sourceColumnOf(field);
  if (!field || !dataset || !from) throw new Error('The field is not a plain column of the document');

  const metrics = rewriteMetrics(elements.filter((e) => e.kind === 'metric').map((e) => ({ key: e.key, own: e.dataset, fragment: e.fragment })), {
    datasets: elements.filter((e) => e.kind === 'dataset').map((e) => e.fragment as Obj),
    dataset,
    field,
    from,
    to: input.column.name,
    live: new Set(input.liveColumns.map((c) => lc(c.name))),
    databaseType: input.databaseType,
  });

  let fieldToEdit = false;
  const entries = objects(field.expression?.dialects);
  if (entries.length === 0) {
    field.expression = { dialects: [{ dialect: 'ANSI_SQL', expression: columnSql(input.column.name, input.databaseType) }] };
  }
  for (const entry of entries) {
    if (plainColumn(entry.expression, field.name) !== null) entry.expression = columnSql(input.column.name, input.databaseType, entry.dialect);
    else if (mentions(entry.expression, from)) fieldToEdit = true;
  }

  const oldType = knectaValue(field, 'data_type');
  const typeChanged = typeof oldType !== 'string' || lc(oldType) !== lc(input.column.dataType);
  const values: Obj = { data_type: input.column.dataType, is_primary_key: input.column.isPrimaryKey };
  // The old column is still there, so this is another column and not a rename: its samples are not this column's
  const samplesStale = input.liveColumns.some((c) => lc(c.name) === lc(from));
  if (samplesStale) values.sample_data = undefined;
  // A model stored before SMQ.4 holds these in `ai_context`, which would win when the document is normalized
  if (isObj(field.ai_context)) for (const k of Object.keys(values)) delete field.ai_context[k];
  setKnectaValues(field, values);

  if (typeChanged) {
    updateJoinColumnTypes(elements.filter((e) => e.kind === 'relationship').map((e) => e.fragment), dataset.name, field.name, input.column.dataType);
    // The rule of generation for `is_time`; a text column keeps what it had, since its values are not read here
    if (resolveTimeFlag(false, timeFlagEvidence(null, input.column.dataType))) {
      field.dimension = { ...(isObj(field.dimension) ? field.dimension : {}), is_time: true };
    } else if (planTimeFlags(copy).some((p) => p.key === input.key && p.decision === 'clear')) {
      copy = clearTimeFlagsInDocument(copy, [input.key]).document as Obj;
    }
  }
  return { document: copy, ...metrics, fieldToEdit };
}

/** `column_types` of the relationships that join on the field (keyed by field name), as the generator records it. */
function updateJoinColumnTypes(relationships: Obj[], dataset: string, field: string, dataType: string): void {
  for (const r of relationships) {
    const stored = knectaValue(r, 'column_types');
    if (!isObj(stored)) continue;
    const next = JSON.parse(JSON.stringify(stored)) as Obj;
    let changed = false;
    for (const [end, side] of [[r.from, 'from_columns'], [r.to, 'to_columns']] as const) {
      if (end !== dataset || !isObj(next[side])) continue;
      for (const name of Object.keys(next[side])) {
        if (lc(name) !== lc(field)) continue;
        next[side][name] = { ...next[side][name], data_type: dataType };
        changed = true;
      }
    }
    if (!changed) continue;
    if (isObj(r.ai_context)) delete r.ai_context.column_types;
    setKnectaValues(r, { column_types: next });
  }
}

// ─── Metrics ─────────────────────────────────────────────────────────────────

export interface ColumnRewrite {
  datasets: Obj[];
  dataset: Obj;
  field: Obj;
  from: string;
  to: string;
  /** Live columns of the table, lower case. */
  live: Pick<ReadonlySet<string>, 'has'>;
  databaseType: string | null;
}

/** A name or column in SQL text, whatever its quotes. */
export function mentions(text: unknown, name: string): boolean {
  if (typeof text !== 'string') return false;
  const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9_$])${escaped}($|[^a-z0-9_$])`).test(text.replace(/["`[\]]/g, ' ').toLowerCase());
}

function rewriteMetrics(metrics: { key: string; own?: string; fragment: Obj }[], ctx: ColumnRewrite) {
  const rewrittenMetrics: string[] = [];
  const metricsToEdit: string[] = [];
  for (const m of metrics) {
    const entries = objects(m.fragment.expression?.dialects).filter((d) => typeof d.expression === 'string');
    const own = m.own === undefined ? null : (ctx.datasets.find((d) => d.name === m.own) ?? null);
    const next = entries.map((d) => rewriteFormula(d.expression, own, d.dialect, ctx));
    // All dialects or none: a half-changed metric would mean two things
    if (next.includes(null)) {
      metricsToEdit.push(m.key);
      continue;
    }
    if (next.every((text, i) => text === entries[i].expression)) continue;
    entries.forEach((d, i) => (d.expression = next[i]));
    rewrittenMetrics.push(m.key);
  }
  return { rewrittenMetrics, metricsToEdit };
}

export type Reading = 'ours' | 'other' | 'unsure';

/** The formula with the field's column replaced (unchanged when it does not name it); null when that cannot be told. */
export function rewriteFormula(text: string, own: Obj | null, dialect: unknown, ctx: ColumnRewrite): string | null {
  let spans: ReturnType<typeof metricColumnSpans>;
  try {
    spans = metricColumnSpans(text);
  } catch {
    const table = schemaTableOf(ctx.dataset.source).split('.').pop() ?? '';
    const about = own ? own === ctx.dataset : [ctx.dataset.name, table].some((n) => n !== '' && mentions(text, n));
    // Listed whenever it has the old column's name, also bare: which dataset it means cannot be read
    return mentions(text, ctx.from) || (about && mentions(text, ctx.field.name)) ? null : text;
  }
  let out = text;
  // From the end, so the earlier positions stay right
  for (const span of [...spans].reverse()) {
    const reading = readReference(span.parts, own, ctx);
    if (reading === 'unsure') return null;
    if (reading === 'ours') out = out.slice(0, span.start) + columnSql(ctx.to, ctx.databaseType, dialect) + out.slice(span.end);
  }
  if (out === text) return text;
  try {
    metricColumnSpans(out);
    return out;
  } catch {
    // The new name cannot be written in a formula Knecta can read back
    return null;
  }
}

/** Whether a reference is to the field that is remapped. */
function readReference(parts: string[], own: Obj | null, ctx: ColumnRewrite): Reading {
  const name = lc(parts[parts.length - 1]);
  const field = lc(ctx.field.name);
  const isColumn = name === lc(ctx.from);
  if ((!isColumn && name !== field) || name === lc(ctx.to)) return 'other';

  const dataset = referencedDataset(parts, own, ctx);
  if (dataset !== 'ours') return dataset;
  if (isColumn) {
    // Two fields on the old column: only the one that is remapped moves, and the formula does not say which it means
    if (fieldsOnColumn(ctx.dataset, ctx.from, ctx.field).length > 0) return 'unsure';
    return parts.length === 1 && DATE_WORDS.has(name) ? 'unsure' : 'ours';
  }
  // Named by the field's name: ours, unless a column of that name exists, which is what the warehouse reads
  return ctx.live.has(name) || fieldsOnColumn(ctx.dataset, name, ctx.field).length > 0 ? 'unsure' : 'ours';
}

/** Bare words of date functions, which read as a column (`DATE_TRUNC(month, x)`). */
const DATE_WORDS = new Set(['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second', 'dayofweek', 'dayofyear', 'epoch']);

/** The dataset a reference means: its name first, then its table, as the metric dry run reads it. */
export function referencedDataset(parts: string[], own: Obj | null, ctx: Pick<ColumnRewrite, 'datasets' | 'dataset'>): Reading {
  if (parts.length === 1) {
    if (own) return own === ctx.dataset ? 'ours' : 'other';
    // A model metric with a bare column: the dataset is a guess
    return 'unsure';
  }
  const qualifier = lc(parts[parts.length - 2]);
  const schema = parts.length > 2 ? lc(parts[parts.length - 3]) : null;
  const byName = schema === null ? ctx.datasets.find((d) => lc(String(d.name)) === qualifier) : undefined;
  if (byName) return byName === ctx.dataset ? 'ours' : 'other';
  const onTable = ctx.datasets.filter((d) => {
    const [s, t] = schemaTableOf(d.source).split('.').slice(-2);
    return t === undefined ? s === qualifier : t === qualifier && (schema === null || s === schema);
  });
  if (!onTable.includes(ctx.dataset)) return 'other';
  return onTable.length === 1 || own === ctx.dataset ? 'ours' : 'unsure';
}
