/**
 * Which stored `dimension.is_time` flags are wrong (#561).
 *
 * Models generated before #511 can hold the flag on a number or on plain
 * text. This plans, from the document alone, what to do with every flagged
 * field, with the rule generation uses (`time-flag.ts`): a date or time type
 * keeps the flag, text needs its values read for a date format, any other
 * type loses it, and a field with no recorded type is left. Pure: no
 * database, no logging, and no value in any result.
 */
import { columnKind } from '../../../discovery/table-profile-sql';
import { extractElements } from '../../elements/element-document';
import { parseDatasetSource } from '../../sources/dataset-source';
import { knectaValue } from '../osi/knecta-extensions';
import { resolveTimeFlag, timeFlagEvidence } from './time-flag';

/** Why a flag is kept, cleared or left as it is. */
export type TimeFlagReason =
  | 'date_type'
  | 'date_format'
  | 'not_a_date_type'
  | 'no_date_format'
  | 'empty_column'
  | 'unknown_type'
  | 'deny_pattern'
  | 'probe_failed';

/** `left`: nothing shows whether the flag is right, so it stays and is reported. */
export type TimeFlagDecision = 'keep' | 'clear' | 'left';

/** The column to read for a text field. */
export interface TimeFlagProbeTarget {
  schema: string;
  table: string;
  column: string;
}

export interface PlannedTimeFlag {
  /** `dataset.field` */
  key: string;
  field: string;
  decision: TimeFlagDecision | 'probe';
  reason?: TimeFlagReason;
  /** With `probe`: the column, or null when the field is not a plain column (it cannot be probed). */
  target?: TimeFlagProbeTarget | null;
}

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One entry per field with `dimension.is_time: true`, in document order. */
export function planTimeFlags(document: unknown): PlannedTimeFlag[] {
  const elements = extractElements(document);
  const datasetOf = new Map(elements.filter((e) => e.kind === 'dataset').map((e) => [e.key, e.fragment]));
  const plan: PlannedTimeFlag[] = [];
  for (const e of elements) {
    if (e.kind !== 'field' || !isFlagged(e.fragment)) continue;
    const base = { key: e.key, field: e.name };
    const dataType = knectaValue(e.fragment, 'data_type');
    if (typeof dataType !== 'string' || dataType.trim() === '') {
      plan.push({ ...base, decision: 'left', reason: 'unknown_type' });
    } else if (resolveTimeFlag(true, timeFlagEvidence(null, dataType))) {
      plan.push({ ...base, decision: 'keep', reason: 'date_type' });
    } else if (columnKind(dataType) === 'text') {
      plan.push({ ...base, decision: 'probe', target: probeTarget(datasetOf.get(e.dataset ?? ''), e.fragment as Obj) });
    } else {
      plan.push({ ...base, decision: 'clear', reason: 'not_a_date_type' });
    }
  }
  return plan;
}

function isFlagged(field: unknown): boolean {
  return isObj(field) && isObj(field.dimension) && field.dimension.is_time === true;
}

/** Schema, table and column (original case) of a field that is a plain column; null for a computed one. */
function probeTarget(dataset: unknown, field: Obj): TimeFlagProbeTarget | null {
  const table = parseDatasetSource(dataset);
  if (!table) return null;
  const dialects: unknown[] = Array.isArray(field.expression?.dialects) ? field.expression.dialects : [];
  const chosen = dialects.find((d) => isObj(d) && d.dialect === 'ANSI_SQL') ?? dialects[0];
  const expression = isObj(chosen) && typeof chosen.expression === 'string' ? chosen.expression.trim() : '';
  let column: string;
  if (expression === '' || expression === field.name) {
    column = field.name;
  } else {
    const m = /^(?:"((?:[^"]|"")+)"|([A-Za-z_][A-Za-z0-9_$]*))$/.exec(expression);
    if (!m) return null;
    column = m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2];
  }
  return { schema: table.schema, table: table.table, column };
}

/**
 * A copy of the document without the flag on the given fields. A field is
 * left as generation leaves an unflagged one: no `dimension` key, unless
 * `dimension` holds something else.
 */
export function clearTimeFlagsInDocument(document: unknown, keys: readonly string[]): { document: unknown; cleared: string[] } {
  const copy = JSON.parse(JSON.stringify(document ?? null));
  const wanted = new Set(keys);
  const cleared: string[] = [];
  for (const e of extractElements(copy)) {
    if (e.kind !== 'field' || !wanted.has(e.key) || !isFlagged(e.fragment)) continue;
    // The fragment is the object inside `copy`
    const field = e.fragment as Obj;
    delete field.dimension.is_time;
    if (Object.keys(field.dimension).length === 0) delete field.dimension;
    cleared.push(e.key);
  }
  return { document: copy, cleared };
}
