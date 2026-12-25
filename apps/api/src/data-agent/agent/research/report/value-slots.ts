/**
 * Value slots of the research report (DA4.14, #347;
 * docs/specs/DATA_AGENT_RESEARCH.md section 3, "Report numbers").
 *
 * The report text never holds a figure typed by a model. Code builds, per
 * finding, a table of named values the text may cite; the model writes slot
 * ids (`{{f2.total_revenue.sum}}`) and code replaces each with its formatted
 * value. Pure code, no model call.
 *
 * Per finding:
 * - `{{f1.row_count}}`: rows of the result;
 * - per numeric column: `{{f1.<col>.sum}}`, `.min`, `.max`, `.avg`;
 * - for a result of at most 20 rows, every cell: `{{f1.r<n>.<col>}}` (rows from 1);
 * - for a result of more than 20 rows (#960), the cells of its first
 *   `SLOT_HEAD_ROWS` rows in the order the statement returned them, with the
 *   same ids, and `{{f1.rows.count}}`, `{{f1.rows.shown}}`,
 *   `{{f1.rows.not_shown}}`: the rows of the result, those listed and those
 *   that are not;
 * - for a two-row result, per numeric column, the change from row 1 to row 2:
 *   `{{f1.<col>.diff}}` (row 2 - row 1), `.ratio` (row 2 / row 1),
 *   `.pct_change` ((row 2 - row 1) / row 1, in percent);
 * - for a result with exactly two numeric columns `a` then `b` (at most 20
 *   rows), per row the change from `a` to `b`: `{{f1.r<n>.b_vs_a.diff}}`,
 *   `.ratio`, `.pct_change`; and the same on the column sums
 *   `{{f1.b_vs_a.diff}}`, `.ratio`, `.pct_change`.
 *
 * Values are never logged: they are warehouse data.
 */

import { numericCell } from '../../utils/answer-numbers';
import type { StepResultData } from '../../types';

/** Results of at most this many rows get a slot per cell and the pairwise comparisons. */
export const SLOT_CELL_MAX_ROWS = 20;
/**
 * A result above `SLOT_CELL_MAX_ROWS` gets a slot per cell for this many of
 * its first rows, in the order the statement returned them (#960).
 */
export const SLOT_HEAD_ROWS = 10;
/** Longest text cell value placed in a report (characters). */
export const TEXT_SLOT_MAX_CHARS = 120;

/** What a column's numbers are, when known (`percent` values are already in percent: 12.5 means 12.5%). */
export interface ColumnUnit {
  kind: 'percent' | 'currency' | 'unit';
  /** Currency symbol (`$`) or unit word (`kg`); ignored for `percent`. */
  symbol?: string;
}

export type ValueSlotKind = 'cell' | 'row_count' | 'rows_shown' | 'rows_not_shown' | 'sum' | 'min' | 'max' | 'avg' | 'diff' | 'ratio' | 'pct_change';

/**
 * Set when only the first rows of a result have cell slots (#960): the report
 * may name or rank those rows and no other.
 */
export interface SlotHeadRows {
  /** Rows with cell slots (`r1` to `r<shown>`), in the order the statement returned them. */
  shown: number;
  /** Rows of the result; for a result cut at its row cap, the rows returned. */
  total: number;
  /** `total - shown`. */
  notShown: number;
  /** The result was cut at its row cap: more rows exist than `total`. */
  truncated: boolean;
}

export interface ValueSlot {
  /** Without braces: `f1.revenue.sum`. */
  id: string;
  findingId: string;
  kind: ValueSlotKind;
  /** Plain words for the prompt: "sum of revenue", "row 2, revenue (segment = EU)". */
  label: string;
  /** The number; null for a text, date or NULL cell. */
  value: number | null;
  /** What replaces the slot id in the text. */
  formatted: string;
}

export interface FindingSlotTable {
  findingId: string;
  slots: ValueSlot[];
  /** Slot by id, for replacement. */
  byId: Map<string, ValueSlot>;
  /** Present when the result has more than `SLOT_CELL_MAX_ROWS` rows: only its first rows have cell slots. */
  head?: SlotHeadRows;
}

export interface BuildValueSlotsInput {
  findingId: string;
  data: StepResultData;
  /** Units by result column name, when the caller knows them. A column named like `*_pct` or `percent*` is read as percent. */
  units?: Record<string, ColumnUnit>;
}

/** A slot id part from a column name: lower case, `[a-z0-9_]` only. */
export function slotKey(column: string): string {
  const key = (column ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return key || 'col';
}

/** Unique keys for the result columns (a duplicate gets `_2`, `_3`, ...). */
function columnKeys(columns: string[]): string[] {
  const seen = new Map<string, number>();
  return columns.map((c) => {
    const base = slotKey(c);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
}

const PERCENT_NAME = /(^|_)(pct|percent|percentage)($|_)/;

/** The unit of a column: the caller's, else percent when its name says so, else none. */
export function columnUnit(column: string, units?: Record<string, ColumnUnit>): ColumnUnit | null {
  if (units?.[column]) return units[column];
  return PERCENT_NAME.test(slotKey(column)) ? { kind: 'percent' } : null;
}

const decimalsFor = (n: number): number => {
  const a = Math.abs(n);
  if (Number.isInteger(n)) return 0;
  if (a >= 1) return 2;
  if (a >= 0.01) return 3;
  return 4;
};

/** A number with thousands separators and at most a few decimals (`1234567.891` → `1,234,567.89`). */
export function formatNumber(n: number, decimals = decimalsFor(n)): string {
  if (!Number.isFinite(n)) return String(n);
  const out = n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: decimals });
  return out === '-0' ? '0' : out;
}

/** A number with its column's unit: `12.5%`, `$1,200.50`, `40 kg`, `1,234`. */
export function formatValue(n: number, unit: ColumnUnit | null): string {
  if (!unit) return formatNumber(n);
  if (unit.kind === 'percent') return `${formatNumber(n, Math.min(decimalsFor(n), 2))}%`;
  if (unit.kind === 'currency') {
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    return `${sign}${unit.symbol ?? ''}${abs.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(abs) ? 0 : 2, maximumFractionDigits: 2 })}`;
  }
  return unit.symbol ? `${formatNumber(n)} ${unit.symbol}` : formatNumber(n);
}

/** A ratio with two decimals: `1.25`. */
export const formatRatio = (r: number): string => formatNumber(r, 2);
/** A percent change with one decimal and its sign: `+12.5%`, `-3%`. */
export const formatPercentChange = (p: number): string => `${p > 0 ? '+' : ''}${formatNumber(p, 1)}%`;

/** A non-numeric cell as text (dates as `YYYY-MM-DD` at midnight, else ISO). */
export function formatTextCell(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
  }
  let s: string;
  if (typeof v === 'object') {
    try {
      s = JSON.stringify(v);
    } catch {
      s = String(v);
    }
  } else {
    s = String(v);
  }
  // A value can never inject a slot id: braces are removed from placed text
  s = s.replace(/[{}]/g, '');
  return s.length > TEXT_SLOT_MAX_CHARS ? `${s.slice(0, TEXT_SLOT_MAX_CHARS)}…` : s;
}

/** The value of a numeric column for each row; null for a non-numeric or NULL cell. */
function numericColumns(data: StepResultData): Array<Array<number | null>> {
  return data.columns.map((_, c) => data.rows.map((row) => numericCell(row?.[c])));
}

/** A column is numeric when every non-NULL cell is a number and at least one is. */
function isNumericColumn(data: StepResultData, c: number): boolean {
  let any = false;
  for (const row of data.rows) {
    const v = row?.[c];
    if (v === null || v === undefined) continue;
    if (numericCell(v) === null) return false;
    any = true;
  }
  return any;
}

/** A row label for the prompt: the first non-numeric column's value (`segment = EU`). */
function rowLabel(data: StepResultData, numeric: boolean[], r: number): string {
  const c = numeric.findIndex((n) => !n);
  if (c < 0) return '';
  return ` (${data.columns[c]} = ${formatTextCell(data.rows[r]?.[c])})`;
}

/**
 * The value slots of one finding's result. A result with no rows has only
 * `row_count`. Ids are unique within the finding.
 */
export function buildValueSlots(input: BuildValueSlotsInput): FindingSlotTable {
  const { findingId, data } = input;
  const slots: ValueSlot[] = [];
  const add = (slot: Omit<ValueSlot, 'findingId'>) => slots.push({ ...slot, findingId });
  const keys = columnKeys(data.columns);
  const numeric = data.columns.map((_, c) => isNumericColumn(data, c));
  const values = numericColumns(data);
  const units = data.columns.map((col) => columnUnit(col, input.units));
  const rows = data.rows.length;

  /** One slot per cell of row `r` (from 0). */
  const addCells = (r: number) => {
    for (let c = 0; c < data.columns.length; c++) {
      const v = numeric[c] ? values[c][r] : null;
      add({
        id: `${findingId}.r${r + 1}.${keys[c]}`,
        kind: 'cell',
        label: `row ${r + 1}, ${data.columns[c]}${numeric[c] ? rowLabel(data, numeric, r) : ''}`,
        value: v,
        formatted: v !== null ? formatValue(v, units[c]) : formatTextCell(data.rows[r]?.[c]),
      });
    }
  };

  /**
   * A result above `SLOT_CELL_MAX_ROWS` (#960): the cells of its first rows,
   * in the order the statement returned them, and how many rows there are,
   * are listed and are not.
   */
  const addHead = (): SlotHeadRows => {
    const shown = Math.min(SLOT_HEAD_ROWS, rows);
    const total = Math.max(data.rowCount, rows);
    const notShown = total - shown;
    const cut = data.truncated ? ' (the result was cut at its row cap: more rows exist)' : '';
    add({ id: `${findingId}.rows.count`, kind: 'row_count', label: `${data.truncated ? 'rows returned' : 'total rows of the result'}${cut}`, value: total, formatted: formatNumber(total) });
    add({ id: `${findingId}.rows.shown`, kind: 'rows_shown', label: 'rows listed below, the first rows in the order the statement returned them', value: shown, formatted: formatNumber(shown) });
    add({ id: `${findingId}.rows.not_shown`, kind: 'rows_not_shown', label: `rows ${data.truncated ? 'returned' : 'of the result'} that are not listed below${cut}`, value: notShown, formatted: formatNumber(notShown) });
    for (let r = 0; r < shown; r++) addCells(r);
    return { shown, total, notShown, truncated: data.truncated === true };
  };

  // A result cut at its row cap: its rows are not all here, so no aggregate or comparison is offered
  if (data.truncated) {
    add({ id: `${findingId}.row_count`, kind: 'row_count', label: 'rows returned (the result was cut at its row cap)', value: data.rowCount, formatted: formatNumber(data.rowCount) });
    // Its first rows can still be named (#960), with the cut stated
    return rows > SLOT_CELL_MAX_ROWS ? finish(findingId, slots, addHead()) : finish(findingId, slots);
  }
  add({ id: `${findingId}.row_count`, kind: 'row_count', label: 'number of rows in the result', value: data.rowCount, formatted: formatNumber(data.rowCount) });

  // Column aggregates
  for (let c = 0; c < data.columns.length; c++) {
    if (!numeric[c]) continue;
    const col = values[c].filter((v): v is number => v !== null);
    if (col.length === 0) continue;
    const sum = col.reduce((s, v) => s + v, 0);
    const name = data.columns[c];
    const fmt = (n: number) => formatValue(n, units[c]);
    add({ id: `${findingId}.${keys[c]}.sum`, kind: 'sum', label: `sum of ${name}`, value: sum, formatted: fmt(sum) });
    add({ id: `${findingId}.${keys[c]}.min`, kind: 'min', label: `minimum of ${name}`, value: Math.min(...col), formatted: fmt(Math.min(...col)) });
    add({ id: `${findingId}.${keys[c]}.max`, kind: 'max', label: `maximum of ${name}`, value: Math.max(...col), formatted: fmt(Math.max(...col)) });
    const avg = sum / col.length;
    add({ id: `${findingId}.${keys[c]}.avg`, kind: 'avg', label: `average of ${name}`, value: avg, formatted: fmt(avg) });
  }

  // More rows than get a slot per cell: the first rows only, no comparison
  if (rows > SLOT_CELL_MAX_ROWS) return finish(findingId, slots, addHead());

  // Every cell
  for (let r = 0; r < rows; r++) addCells(r);

  const comparisons = (prefix: string, label: string, from: number | null, to: number | null, unit: ColumnUnit | null) => {
    if (from === null || to === null) return;
    const diff = to - from;
    add({ id: `${prefix}.diff`, kind: 'diff', label: `${label}: difference`, value: diff, formatted: formatValue(diff, unit) });
    if (from !== 0) {
      add({ id: `${prefix}.ratio`, kind: 'ratio', label: `${label}: ratio`, value: to / from, formatted: formatRatio(to / from) });
      const pct = (diff / Math.abs(from)) * 100;
      add({ id: `${prefix}.pct_change`, kind: 'pct_change', label: `${label}: percent change`, value: pct, formatted: formatPercentChange(pct) });
    }
  };

  // Two rows: the change from row 1 to row 2, per numeric column
  if (rows === 2) {
    for (let c = 0; c < data.columns.length; c++) {
      if (!numeric[c]) continue;
      const name = data.columns[c];
      comparisons(`${findingId}.${keys[c]}`, `${name}, change from row 1${rowLabel(data, numeric, 0)} to row 2${rowLabel(data, numeric, 1)}`, values[c][0], values[c][1], units[c]);
    }
  }

  // Two numeric columns: the change from the first to the second, per row and on the sums
  const numericIdx = numeric.map((n, i) => (n ? i : -1)).filter((i) => i >= 0);
  if (numericIdx.length === 2 && rows > 0) {
    const [a, b] = numericIdx;
    const unit = units[a] && units[b] && units[a]!.kind === units[b]!.kind ? units[a] : null;
    const pair = `${keys[b]}_vs_${keys[a]}`;
    const words = `change from ${data.columns[a]} to ${data.columns[b]}`;
    for (let r = 0; r < rows; r++) {
      comparisons(`${findingId}.r${r + 1}.${pair}`, `row ${r + 1}${rowLabel(data, numeric, r)}, ${words}`, values[a][r], values[b][r], unit);
    }
    if (rows > 1) {
      const sum = (c: number) => values[c].reduce<number>((s, v) => s + (v ?? 0), 0);
      comparisons(`${findingId}.${pair}`, `sums, ${words}`, sum(a), sum(b), unit);
    }
  }

  return finish(findingId, slots);
}

function finish(findingId: string, slots: ValueSlot[], head?: SlotHeadRows): FindingSlotTable {
  const byId = new Map<string, ValueSlot>();
  for (const s of slots) if (!byId.has(s.id)) byId.set(s.id, s);
  return { findingId, slots: [...byId.values()], byId, ...(head ? { head } : {}) };
}

// ─── Placing values in text ───

/** A slot id as the model writes it: `{{f1.revenue.sum}}` (spaces inside the braces tolerated). */
export const SLOT_PATTERN = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g;

/** Shown where a slot id did not exist: the figure is removed and the sentence flagged. */
export const UNKNOWN_SLOT_MARK = '[figure not available]';

export interface PlaceResult {
  text: string;
  /** Slot ids replaced by a value. */
  placed: number;
  /** Slot ids that do not exist (removed and flagged with `UNKNOWN_SLOT_MARK`). */
  unknown: number;
}

/** All slot tables of a report, by slot id. */
export function slotIndex(tables: FindingSlotTable[]): Map<string, ValueSlot> {
  const index = new Map<string, ValueSlot>();
  for (const t of tables) for (const [id, s] of t.byId) index.set(id, s);
  return index;
}

/**
 * Replaces each slot id with its formatted value. A slot id that does not
 * exist is removed and its place flagged with `UNKNOWN_SLOT_MARK`; both are
 * counted. Stray braces left by a broken id are removed so no raw id remains.
 */
export function placeSlots(text: string, index: Map<string, ValueSlot>): PlaceResult {
  let placed = 0;
  let unknown = 0;
  const out = (text ?? '').replace(SLOT_PATTERN, (_m, id: string) => {
    const slot = index.get(id) ?? index.get(id.toLowerCase());
    if (slot) {
      placed++;
      return slot.formatted;
    }
    unknown++;
    return UNKNOWN_SLOT_MARK;
  });
  // A malformed id (`{{f1 revenue}}`, an unclosed `{{`) never reaches the reader
  const cleaned = out.replace(/\{\{[^}\n]*\}\}/g, () => {
    unknown++;
    return UNKNOWN_SLOT_MARK;
  });
  return { text: cleaned.replace(/\{\{|\}\}/g, ''), placed, unknown };
}

/** The text with every slot id blanked: what the model typed itself (for the answer numbers check). */
export function withoutSlots(text: string): string {
  return (text ?? '').replace(SLOT_PATTERN, ' ').replace(/\{\{[^}\n]*\}\}/g, ' ');
}

/** The slot table of a finding as prompt lines: `{{id}} = value  (label)`. */
export function slotLines(table: FindingSlotTable): string[] {
  return table.slots.map((s) => `{{${s.id}}} = ${s.formatted}  (${s.label})`);
}
