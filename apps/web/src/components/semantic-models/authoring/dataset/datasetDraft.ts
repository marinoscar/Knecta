/**
 * Edits of a dataset or field fragment that is still a draft (#623). Pure:
 * each returns a new fragment. The text is written as typed (a text input
 * reads it back on every key), so callers trim when the input loses focus.
 *
 * A key names fields of the dataset, so removing or renaming a field also
 * changes `primary_key` and `unique_keys`, and the Knecta `is_primary_key`
 * flag of a field follows `primary_key`.
 */
import type { ColumnInfo, SourceChoice } from '../../../../types';
import type { Fragment } from '../../../../services/semanticModelAuthoring';
import type { StoredNumberFormat } from '../numberFormatValue';
import { fieldSourceColumn, knectaValue, setKnectaValue } from '../../review/datasetDocument';

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = (f: Fragment): Obj => JSON.parse(JSON.stringify(f)) as Obj;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

/** An empty dataset. In a model with several sources it states its own, which an AI draft reads from the fragment. */
export function emptyDataset(choice?: SourceChoice): Fragment {
  const dataset: Fragment = { name: '', source: '', primary_key: [], fields: [] };
  if (choice && 'sourceKey' in choice) setKnectaValue(dataset, 'source_key', choice.sourceKey);
  return dataset;
}
export const emptyField = (): Fragment => ({ name: '', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: '' }] } });

/** The fields that can be shown; typed YAML may hold anything. */
export function fieldsOf(dataset: Fragment): Fragment[] {
  return Array.isArray(dataset.fields) ? dataset.fields.filter(isObj) : [];
}

export const nameOf = (f: Fragment): string => (typeof f.name === 'string' ? f.name : '');
export const fieldNames = (dataset: Fragment): string[] => fieldsOf(dataset).map(nameOf).filter(Boolean);

/** Set a top-level text of a fragment; an empty optional one is removed. */
export function withText(fragment: Fragment, key: 'name' | 'source' | 'description' | 'label', value: string): Fragment {
  const next = clone(fragment);
  if (value === '' && key !== 'name' && key !== 'source') delete next[key];
  else next[key] = value;
  return next;
}

/** Set a Knecta value that Ossie 0.1.1 has no key for (a dataset's `label`, a field's `data_type`). */
export function withKnecta(fragment: Fragment, key: 'label' | 'data_type', value: string): Fragment {
  const next = clone(fragment);
  if (key === 'label') delete next.label;
  setKnectaValue(next, key, value === '' ? undefined : value);
  return next;
}

/** Set the number format of a field; null ("Automatic") takes it away, and its extension entry when empty. */
export function withNumberFormat(field: Fragment, format: StoredNumberFormat | null): Fragment {
  const next = clone(field);
  setKnectaValue(next, 'number_format', format ?? undefined);
  return next;
}

/** Set one `ai_context` value; an empty one is removed. */
export function withContext(fragment: Fragment, key: 'synonyms' | 'instructions' | 'examples', value: string | string[]): Fragment {
  const next = clone(fragment);
  const ctx: Obj = isObj(next.ai_context) ? next.ai_context : typeof next.ai_context === 'string' && next.ai_context.trim() ? { instructions: next.ai_context } : {};
  if (value.length === 0) delete ctx[key];
  else ctx[key] = value;
  if (Object.keys(ctx).length > 0) next.ai_context = ctx;
  else delete next.ai_context;
  return next;
}

export function withTime(field: Fragment, isTime: boolean): Fragment {
  const next = clone(field);
  const dimension: Obj = isObj(next.dimension) ? next.dimension : {};
  if (isTime) dimension.is_time = true;
  else delete dimension.is_time;
  if (Object.keys(dimension).length > 0) next.dimension = dimension;
  else delete next.dimension;
  return next;
}

/** Set the expression that is shown: the ANSI_SQL one, else the first. */
export function withExpression(field: Fragment, expression: string): Fragment {
  const next = clone(field);
  const dialects: unknown[] = isObj(next.expression) && Array.isArray(next.expression.dialects) ? next.expression.dialects : [];
  const at = Math.max(0, dialects.findIndex((d) => isObj(d) && d.dialect === 'ANSI_SQL'));
  if (isObj(dialects[at])) (dialects[at] as Obj).expression = expression;
  else dialects[at] = { dialect: 'ANSI_SQL', expression };
  next.expression = { ...(isObj(next.expression) ? next.expression : {}), dialects };
  return next;
}

// ------------------------------------------------------------------ keys

function syncKeyFlags(dataset: Obj): void {
  const pk = strings(dataset.primary_key);
  for (const f of fieldsOf(dataset) as Obj[]) {
    const flagged = knectaValue(f, 'is_primary_key') === true;
    const isKey = pk.includes(nameOf(f));
    if (flagged !== isKey) setKnectaValue(f, 'is_primary_key', isKey ? true : undefined);
  }
}

export function withPrimaryKey(dataset: Fragment, columns: string[]): Fragment {
  const next = clone(dataset);
  next.primary_key = columns;
  syncKeyFlags(next);
  return next;
}

export function withUniqueKeys(dataset: Fragment, keys: string[][]): Fragment {
  const next = clone(dataset);
  if (keys.length > 0) next.unique_keys = keys;
  else delete next.unique_keys;
  return next;
}

/** `order_id + line_no`, how a key of several fields is shown. */
export const keyText = (columns: string[]): string => columns.join(' + ');
/** A typed key: fields separated by commas or plus signs. */
export const parseKey = (typed: string): string[] => [...new Set(typed.split(/[,+]/).map((s) => s.trim()).filter(Boolean))];

// ------------------------------------------------------------------ fields

export function addFields(dataset: Fragment, added: Fragment[]): Fragment {
  const next = clone(dataset);
  next.fields = [...(Array.isArray(next.fields) ? next.fields : []), ...added];
  return next;
}

/** Position of the n-th shown field in `fields`, which may hold entries that are no field. */
function rawIndex(dataset: Obj, shown: number): number {
  let seen = -1;
  return (dataset.fields as unknown[]).findIndex((f) => isObj(f) && ++seen === shown);
}

/** Put a changed field in its place; a new name goes into the keys too. */
export function replaceFieldAt(dataset: Fragment, index: number, field: Fragment): Fragment {
  const before = nameOf(fieldsOf(dataset)[index] ?? {});
  const after = nameOf(field);
  const next = clone(dataset);
  next.fields[rawIndex(next, index)] = field;
  if (before && after && before !== after) {
    const rename = (c: string) => (c === before ? after : c);
    if (Array.isArray(next.primary_key)) next.primary_key = strings(next.primary_key).map(rename);
    if (Array.isArray(next.unique_keys)) next.unique_keys = next.unique_keys.map((k: unknown) => strings(k).map(rename));
  }
  return next;
}

/** Remove a field, and every key that used it: the rest of a key is not known to be one. */
export function removeFieldAt(dataset: Fragment, index: number): Fragment {
  const name = nameOf(fieldsOf(dataset)[index] ?? {});
  const next = clone(dataset);
  next.fields.splice(rawIndex(next, index), 1);
  if (strings(next.primary_key).includes(name)) next.primary_key = [];
  if (Array.isArray(next.unique_keys)) {
    next.unique_keys = next.unique_keys.filter((k: unknown) => !strings(k).includes(name));
    if (next.unique_keys.length === 0) delete next.unique_keys;
  }
  syncKeyFlags(next);
  return next;
}

/** "Order id" for `order_id`, as the API labels a column. */
export function labelFromName(name: string): string {
  const words = name.replace(/[_\s]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}

/** The columns of the table that no field of the dataset reads. */
export function columnsToAdd(dataset: Fragment, columns: ColumnInfo[]): ColumnInfo[] {
  const used = new Set(fieldsOf(dataset).map((f) => (fieldSourceColumn(f) ?? '').toLowerCase()));
  return columns.filter((c) => !used.has(c.name.toLowerCase()));
}

/** A field that reads one column, from the catalog alone. */
export function fieldFromColumn(column: ColumnInfo, taken: Iterable<string>): Fragment {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  let name = column.name;
  for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${column.name}_${n}`;
  let field: Fragment = { ...emptyField(), name, label: labelFromName(column.name) };
  field = withExpression(field, column.name);
  if (column.comment?.trim()) field = withText(field, 'description', column.comment.trim());
  if (/^(date|time)/i.test(column.dataType)) field = withTime(field, true);
  return withKnecta(field, 'data_type', column.dataType);
}

/**
 * What the dataset still needs before it can be saved, in a sentence; null
 * when nothing. `query`: its source is a query (#672), which declares no key,
 * so the person has to choose one.
 */
export function datasetMissing(dataset: Fragment, query = false): string | null {
  if (!nameOf(dataset).trim()) return 'Give the dataset a name to save it.';
  if (typeof dataset.source !== 'string' || !dataset.source.trim()) return query ? 'The dataset needs its query to be saved.' : 'Give the dataset a source, as database.schema.table, to save it.';
  const fields = fieldsOf(dataset);
  if (fields.length === 0) return 'Add at least one field to save the dataset.';
  if (fields.some((f) => !nameOf(f).trim())) return 'Every field needs a name.';
  if (query && strings(dataset.primary_key).length === 0) return 'Choose a primary key to save the dataset: a query declares none.';
  return null;
}
