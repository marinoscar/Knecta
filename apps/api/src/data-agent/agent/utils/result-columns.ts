/**
 * Result columns of a step with their business label (DA4.21, #355).
 *
 * The answer card's result table shows a column by the field's business label
 * from the semantic model (`label` in the dataset YAML of the context pack),
 * with the raw column name in a tooltip. Built in code, no LLM call. A column
 * that matches no field (an alias such as `avg_days_overdue`) keeps its name.
 *
 * Labels are names, never values: nothing here is logged.
 */
import * as yaml from 'js-yaml';
import type { NumberFormat } from '../../../common/format/number-format';
import type { ResultColumn } from '../types';
import { toNumber } from '../charts/build-chart-spec';
import { toCell, type StepResultCell } from './step-result-event';

/** Dataset YAML of the pack (or of the join plan's relevant datasets). */
export interface LabelSource {
  yaml?: string | null;
}

/**
 * Lower-case field name → business label, from each dataset's YAML. The first
 * dataset that labels a field wins; a label equal to the name is ignored.
 */
export function buildColumnLabelIndex(datasets: LabelSource[] | null | undefined): Map<string, string> {
  const index = new Map<string, string>();
  for (const ds of datasets ?? []) {
    let doc: unknown;
    try {
      doc = yaml.load(ds?.yaml || '');
    } catch {
      continue; // Unparseable YAML: its fields keep their names
    }
    const fields = doc && typeof doc === 'object' ? (doc as { fields?: unknown }).fields : null;
    if (!Array.isArray(fields)) continue;
    for (const f of fields) {
      if (!f || typeof f !== 'object') continue;
      const { name, label } = f as { name?: unknown; label?: unknown };
      if (typeof name !== 'string' || typeof label !== 'string') continue;
      const key = name.trim().toLowerCase();
      const text = label.trim();
      if (!key || !text || text.toLowerCase() === key || index.has(key)) continue;
      index.set(key, text);
    }
  }
  return index;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** A numeric string with a leading zero (`02134`) is an identifier, not a number. */
function isCodeLike(value: string): boolean {
  const t = value.trim();
  return t.length > 1 && t.startsWith('0') && !t.startsWith('0.');
}

/** Infer a column's type from its non-null values; all null reads as `string`. */
export function inferColumnType(values: unknown[]): ResultColumn['type'] {
  const present = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (present.length === 0) return 'string';
  if (present.every((v) => typeof v === 'boolean')) return 'boolean';
  if (present.every((v) => v instanceof Date || (typeof v === 'string' && ISO_DATE.test(v.trim())))) return 'date';
  const numeric = present.every((v) => {
    if (typeof v === 'string' && isCodeLike(v)) return false;
    const n = toNumber(v);
    return n !== null && !Number.isNaN(n);
  });
  return numeric ? 'number' : 'string';
}

/** The step's result columns with label, type (read from all returned rows) and number format (NF.1). */
export function describeResultColumns(
  columns: string[],
  rows: unknown[][],
  labels: Map<string, string>,
  /** By position (`column-formats.ts`); a column without one gets no `format`. */
  formats?: Array<NumberFormat | null> | null,
): ResultColumn[] {
  return columns.map((name, i) => {
    const key = name.trim().toLowerCase();
    // `orders.amount` or `t.amount`: the label of the bare field
    const bare = key.includes('.') ? key.slice(key.lastIndexOf('.') + 1) : key;
    const format = formats?.[i];
    return {
      name,
      label: labels.get(key) ?? labels.get(bare) ?? name,
      type: inferColumnType(rows.map((r) => (Array.isArray(r) ? r[i] : null))),
      ...(format ? { format } : {}),
    };
  });
}

/** The first `limit` rows as JSON-safe cells, for the message metadata. */
export function storedRows(rows: unknown[][], limit: number): StepResultCell[][] {
  return (rows || []).slice(0, limit).map((row) => (Array.isArray(row) ? row.map(toCell) : []));
}
