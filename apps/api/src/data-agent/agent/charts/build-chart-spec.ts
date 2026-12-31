/**
 * Charts built in code from a query result (DA2.12).
 *
 * The LLM only chooses the chart type and which result columns to plot (a
 * `ChartIntent`). Everything else — category labels, numbers, grouping,
 * truncation — is computed here from the rows already in memory, so the
 * chart's numbers always equal the table's.
 *
 * Everything in this module is pure: no I/O, no LLM, no logging.
 */
import { z } from 'zod';
import type { NumberFormat } from '../../../common/format/number-format';
import { ChartPoint, ChartSeries, ChartSlice, ChartSpec } from '../types';
import { placeholderToNull } from '../utils/placeholder-text';

// ─── Intent ───

export type ChartType = 'bar' | 'line' | 'pie' | 'scatter';

export interface ChartIntent {
  type: ChartType;
  /** Category column (bar/line/pie) or numeric x column (scatter). */
  x: string;
  /** Measure columns. Pie and scatter use the first one. */
  y: string[];
  /** Bar/line: pivot column (one series per distinct value). Scatter: point label column. */
  series?: string | null;
  title: string;
  xAxisLabel?: string | null;
  yAxisLabel?: string | null;
  layout?: 'vertical' | 'horizontal' | null;
}

/**
 * Structured-output schema for the SQL Builder's optional `chart` field.
 * Optional fields are `.nullable().optional()` so OpenAI strict structured
 * output accepts them.
 */
export const ChartIntentSchema = z.object({
  type: z.enum(['bar', 'line', 'pie', 'scatter']).describe('Chart type'),
  x: z.string().describe('Result column for the x-axis / categories / pie labels (must be one of expectedColumns)'),
  y: z.array(z.string()).min(1).describe('Numeric result column(s) to plot (must be in expectedColumns)'),
  series: z.string().nullable().optional()
    .describe('Optional column to split into one series per distinct value (bar/line), or point label (scatter)'),
  title: z.string().describe('Concise chart title (max 60 chars)'),
  xAxisLabel: z.string().nullable().optional().describe('X-axis label with units'),
  yAxisLabel: z.string().nullable().optional().describe('Y-axis label with units'),
  layout: z.enum(['vertical', 'horizontal']).nullable().optional()
    .describe('Bar charts only: horizontal for rankings or long labels'),
});

// ─── Limits ───

export const MAX_BAR_CATEGORIES = 50;
export const MAX_PIE_SLICES = 8;
export const MAX_SERIES = 10;
export const MAX_TITLE_LENGTH = 60;

// ─── Result ───

/** What every chart type takes over from the intent and the columns. */
type Base = Pick<ChartSpec, 'title' | 'xAxisLabel' | 'yAxisLabel' | 'valueFormat' | 'xFormat'>;

/** Why a chart is missing, when it is not that its columns do not suit one. */
export type ChartMissingCause = 'no_result' | 'no_rows' | 'no_values' | 'no_positive_values' | 'failed';

/** `error` is technical (events and diagnostics); a person reads `chartMissingCaveat(cause)` (#953). */
export type BuildChartResult =
  | { ok: true; spec: ChartSpec; notes: string[] }
  | { ok: false; error: string; cause?: ChartMissingCause };

// ─── Caveats a person reads (#953) ───

const MISSING_BECAUSE: Record<ChartMissingCause, string> = {
  no_result: 'there is no result to draw one from',
  no_rows: 'the query returned no rows',
  no_values: 'the result has no values to draw',
  no_positive_values: 'a pie chart needs values above zero, and the result has none',
  failed: 'it could not be drawn',
};

/** The sentence for a chart that was asked for and is missing. */
export function chartMissingCaveat(cause?: ChartMissingCause): string {
  return `No chart is shown: ${cause ? MISSING_BECAUSE[cause] : 'the result has no columns that suit one'}.`;
}

/** The sentence for a chart whose columns were chosen in code, because the ones asked for could not be used. */
export const CHART_COLUMNS_CHOSEN_CAVEAT =
  'The columns of the chart were chosen automatically, so check that it shows what you asked for.';

// ─── Value helpers ───

const NUMERIC_STRING = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
const THOUSANDS_STRING = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/;

/**
 * Parse a warehouse value as a number. Accepts numbers, bigints, numeric
 * strings (drivers return DECIMAL/NUMERIC as strings, sometimes with thousands
 * separators) and decimal objects exposing a numeric `toString`.
 * Returns `null` for null/empty and `NaN` for a value that is not numeric.
 */
export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'boolean' || value instanceof Date) return NaN;
  const text = typeof value === 'string' ? value.trim() : typeof value === 'object' ? String(value).trim() : '';
  if (text === '') return typeof value === 'string' ? null : NaN;
  if (NUMERIC_STRING.test(text)) return Number(text);
  if (THOUSANDS_STRING.test(text)) return Number(text.replace(/,/g, ''));
  return NaN;
}

const ISO_DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatDate(d: Date): string {
  if (Number.isNaN(d.getTime())) return String(d);
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const s = d.getUTCSeconds();
  if (h === 0 && m === 0 && s === 0 && d.getUTCMilliseconds() === 0) return date;
  return `${date} ${pad(h)}:${pad(m)}`;
}

/**
 * Format a category value as a label. Dates (Date objects and ISO date-time
 * strings) are formatted consistently: `YYYY-MM-DD` at midnight, otherwise
 * `YYYY-MM-DD HH:mm`.
 */
export function toLabel(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return formatDate(value);
  if (typeof value === 'string') {
    const m = ISO_DATE_TIME.exec(value.trim());
    if (m) {
      const [, date, hh, mm, ss] = m;
      if (hh === '00' && mm === '00' && (!ss || ss === '00') && !m[5]) return date;
      if (m[5]) return formatDate(new Date(value.trim()));
      return `${date} ${hh}:${mm}`;
    }
    return value;
  }
  return String(value);
}

function isTimeValue(value: unknown): boolean {
  if (value instanceof Date) return true;
  return typeof value === 'string' && /^\d{4}-\d{2}(-\d{2})?([T ]\d{2}:\d{2}.*)?$/.test(value.trim());
}

const TIME_WORDS = new Set(['date', 'time', 'timestamp', 'datetime', 'day', 'week', 'month', 'quarter', 'year', 'period', 'dt', 'ts']);

/** Split `order_month`, `orderMonth`, `ORDER MONTH` into lower-case words. */
function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Find a result column by name: exact match first, then case-insensitive. */
export function findColumn(columns: string[], name: string | null | undefined): number {
  if (!name) return -1;
  const exact = columns.indexOf(name);
  if (exact >= 0) return exact;
  const lower = name.toLowerCase();
  return columns.findIndex((c) => c.toLowerCase() === lower);
}

function clipTitle(title: string): string {
  const t = title.trim();
  return t.length > MAX_TITLE_LENGTH ? `${t.slice(0, MAX_TITLE_LENGTH - 1)}…` : t;
}

/**
 * Read a numeric column. Fails when any non-null value is not numeric, or
 * when the column holds no numbers at all.
 */
function numericColumn(
  rows: unknown[][],
  idx: number,
  name: string,
): { values: (number | null)[] } | { error: string; cause?: ChartMissingCause } {
  const values: (number | null)[] = [];
  let count = 0;
  for (const row of rows) {
    const n = toNumber(row[idx]);
    if (n !== null && Number.isNaN(n)) {
      return { error: `Column "${name}" is not numeric (value "${String(row[idx]).slice(0, 40)}"), so it cannot be plotted as a measure` };
    }
    if (n !== null) count++;
    values.push(n);
  }
  if (count === 0) return { error: `Column "${name}" has no numeric values to plot`, cause: 'no_values' };
  return { values };
}

// ─── Builder ───

/**
 * Build a `ChartSpec` (the shape `ChartRenderer.tsx` renders) from a chart
 * intent and the query result. Never throws; a column missing from the result
 * or a non-numeric measure returns `{ ok: false, error }`, which the caller
 * turns into a caveat. `notes` records anything the user should know (rows
 * skipped for nulls, categories cut, slices grouped).
 *
 * `formats` is the number format of each result column, by position (NF.1); the
 * spec names them (`valueFormat`, `xFormat`, `series[].format`; NF.3).
 */
export function buildChartSpec(
  intent: ChartIntent,
  columns: string[],
  rows: unknown[][],
  formats: ColumnFormats = [],
): BuildChartResult {
  try {
    const result = build(intent, columns, rows, formats);
    return result.ok ? { ...result, spec: { ...result.spec, alternatives: chartAlternatives(result.spec) } } : result;
  } catch (e) {
    return { ok: false, error: `Chart could not be built: ${e instanceof Error ? e.message : String(e)}`, cause: 'failed' };
  }
}

type ColumnFormats = ReadonlyArray<NumberFormat | null | undefined>;

/** Whether two formats write a number the same way (`source` only says which rule decided). */
function writtenAlike(a: NumberFormat, b: NumberFormat | undefined): boolean {
  return (
    a.kind === b?.kind &&
    a.decimals === b.decimals &&
    a.currency === b.currency &&
    a.percentScale === b.percentScale &&
    a.unit === b.unit
  );
}

function build(intent: ChartIntent, columns: string[], rows: unknown[][], formats: ColumnFormats): BuildChartResult {
  if (!intent || !['bar', 'line', 'pie', 'scatter'].includes(intent.type)) {
    return { ok: false, error: `Unsupported chart type "${intent?.type}"` };
  }
  if (!intent.y || intent.y.length === 0) {
    return { ok: false, error: 'The chart has no measure column' };
  }
  if (!rows || rows.length === 0) {
    return { ok: false, error: 'The query returned no rows to chart', cause: 'no_rows' };
  }

  const xIdx = findColumn(columns, intent.x);
  if (xIdx < 0) return { ok: false, error: `Chart column "${intent.x}" is not in the query result` };

  const yIdxs: number[] = [];
  for (const y of intent.y) {
    const idx = findColumn(columns, y);
    if (idx < 0) return { ok: false, error: `Chart column "${y}" is not in the query result` };
    yIdxs.push(idx);
  }

  let seriesIdx = -1;
  if (intent.series) {
    seriesIdx = findColumn(columns, intent.series);
    if (seriesIdx < 0) return { ok: false, error: `Chart column "${intent.series}" is not in the query result` };
  }

  const measures: (number | null)[][] = [];
  for (let i = 0; i < yIdxs.length; i++) {
    const col = numericColumn(rows, yIdxs[i], columns[yIdxs[i]]);
    if ('error' in col) return { ok: false, ...col };
    measures.push(col.values);
  }

  // The format of the first measure is the chart's: one value axis
  const valueFormat = formats[yIdxs[0]] ?? undefined;
  const valued = valueFormat ? { valueFormat } : {};

  const base: Base = {
    title: clipTitle(intent.title || `${intent.y.join(', ')} by ${intent.x}`),
    xAxisLabel: intent.xAxisLabel ?? columns[xIdx],
    yAxisLabel: intent.yAxisLabel ?? (yIdxs.length === 1 ? columns[yIdxs[0]] : null),
  };

  switch (intent.type) {
    case 'scatter':
      return buildScatter(intent, columns, rows, xIdx, measures[0], seriesIdx, {
        ...base,
        ...valued,
        ...(formats[xIdx] ? { xFormat: formats[xIdx] } : {}),
      });
    case 'pie':
      return buildPie(rows, xIdx, measures[0], { ...base, ...valued });
    default:
      return seriesIdx >= 0
        ? buildPivot(intent, rows, xIdx, measures[0], seriesIdx, { ...base, ...valued }, columns[yIdxs[0]])
        : buildCategorical(
            intent,
            rows,
            xIdx,
            measures,
            yIdxs.map((i) => ({ name: columns[i], format: formats[i] ?? undefined })),
            { ...base, ...valued },
          );
  }
}

/**
 * Chart types the built spec can be drawn as in the browser, without a new
 * query (DA4.21, #355); the spec's own type included, in a fixed order.
 * - Bar and line share categories and series: each can be the other.
 * - One all-positive series of at most `MAX_PIE_SLICES` categories can be a pie.
 * - A pie's slices can be a bar (one series).
 * - A scatter needs its numeric x: it stays a scatter.
 */
export function chartAlternatives(spec: ChartSpec): ChartType[] {
  const types = new Set<ChartType>([spec.type]);
  if (spec.type === 'bar' || spec.type === 'line') {
    types.add('bar');
    types.add('line');
    const series = spec.series ?? [];
    const categories = spec.categories ?? [];
    if (
      series.length === 1 &&
      categories.length > 0 &&
      categories.length <= MAX_PIE_SLICES &&
      series[0].data.every((v) => typeof v === 'number' && v > 0)
    ) {
      types.add('pie');
    }
  } else if (spec.type === 'pie' && (spec.slices ?? []).length > 0) {
    types.add('bar');
  }
  return (['bar', 'line', 'pie', 'scatter'] as ChartType[]).filter((t) => types.has(t));
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function buildCategorical(
  intent: ChartIntent,
  rows: unknown[][],
  xIdx: number,
  measures: (number | null)[][],
  ys: Array<{ name: string; format?: NumberFormat }>,
  base: Base,
): BuildChartResult {
  const notes: string[] = [];
  const order: string[] = [];
  const sums = new Map<string, number[]>();
  let skipped = 0;
  let duplicates = 0;

  rows.forEach((row, r) => {
    const label = toLabel(row[xIdx]);
    const vals = measures.map((m) => m[r]);
    if (label === null || vals.some((v) => v === null)) {
      skipped++;
      return;
    }
    const existing = sums.get(label);
    if (existing) {
      duplicates++;
      vals.forEach((v, i) => (existing[i] += v as number));
    } else {
      order.push(label);
      sums.set(label, vals as number[]);
    }
  });

  if (order.length === 0) return { ok: false, error: 'No rows with values to chart (all rows have nulls)', cause: 'no_values' };
  if (skipped > 0) notes.push(`${plural(skipped, 'row')} with null values left out of the chart`);
  if (duplicates > 0) notes.push(`${plural(duplicates, 'repeated category')} added together in the chart`);

  let categories = order;
  if (intent.type === 'bar' && categories.length > MAX_BAR_CATEGORIES) {
    const total = categories.length;
    const keep = new Set(
      [...categories]
        .sort((a, b) => totalAbs(sums.get(b)!) - totalAbs(sums.get(a)!))
        .slice(0, MAX_BAR_CATEGORIES),
    );
    categories = categories.filter((c) => keep.has(c));
    notes.push(`Chart shows the top ${MAX_BAR_CATEGORIES} of ${total} categories by value`);
  }

  const series: ChartSeries[] = ys.map(({ name, format }, i) => ({
    label: name,
    data: categories.map((c) => sums.get(c)![i]),
    ...(format && !writtenAlike(format, base.valueFormat) ? { format } : {}),
  }));

  return {
    ok: true,
    spec: {
      type: intent.type,
      ...base,
      categories,
      series,
      ...(intent.type === 'bar' ? { layout: intent.layout ?? 'vertical' } : {}),
    },
    notes,
  };
}

function totalAbs(values: number[]): number {
  return values.reduce((s, v) => s + Math.abs(v), 0);
}

function buildPivot(
  intent: ChartIntent,
  rows: unknown[][],
  xIdx: number,
  measure: (number | null)[],
  seriesIdx: number,
  base: Base,
  yName: string,
): BuildChartResult {
  const notes: string[] = [];
  const catOrder: string[] = [];
  const catSeen = new Set<string>();
  const serOrder: string[] = [];
  const serTotals = new Map<string, number>();
  const cells = new Map<string, Map<string, number>>();
  let skipped = 0;

  rows.forEach((row, r) => {
    const cat = toLabel(row[xIdx]);
    const ser = toLabel(row[seriesIdx]);
    const v = measure[r];
    if (cat === null || ser === null || v === null) {
      skipped++;
      return;
    }
    if (!catSeen.has(cat)) {
      catSeen.add(cat);
      catOrder.push(cat);
    }
    if (!serTotals.has(ser)) {
      serOrder.push(ser);
      serTotals.set(ser, 0);
      cells.set(ser, new Map());
    }
    serTotals.set(ser, serTotals.get(ser)! + Math.abs(v));
    const m = cells.get(ser)!;
    m.set(cat, (m.get(cat) ?? 0) + v);
  });

  if (catOrder.length === 0) return { ok: false, error: 'No rows with values to chart (all rows have nulls)', cause: 'no_values' };
  if (skipped > 0) notes.push(`${plural(skipped, 'row')} with null values left out of the chart`);

  let seriesNames = serOrder;
  if (seriesNames.length > MAX_SERIES) {
    const keep = new Set([...seriesNames].sort((a, b) => serTotals.get(b)! - serTotals.get(a)!).slice(0, MAX_SERIES));
    notes.push(`Chart shows the top ${MAX_SERIES} of ${seriesNames.length} series by value`);
    seriesNames = seriesNames.filter((s) => keep.has(s));
  }

  let categories = catOrder;
  if (intent.type === 'bar' && categories.length > MAX_BAR_CATEGORIES) {
    const totals = new Map(categories.map((c) => [c, seriesNames.reduce((s, n) => s + Math.abs(cells.get(n)!.get(c) ?? 0), 0)]));
    const keep = new Set([...categories].sort((a, b) => totals.get(b)! - totals.get(a)!).slice(0, MAX_BAR_CATEGORIES));
    notes.push(`Chart shows the top ${MAX_BAR_CATEGORIES} of ${categories.length} categories by value`);
    categories = categories.filter((c) => keep.has(c));
  }

  let missing = 0;
  const series: ChartSeries[] = seriesNames.map((name) => ({
    label: name,
    data: categories.map((c) => {
      const v = cells.get(name)!.get(c);
      if (v === undefined) {
        missing++;
        return 0;
      }
      return v;
    }),
  }));
  if (missing > 0) notes.push(`${plural(missing, 'missing value')} shown as 0 in the chart`);

  return {
    ok: true,
    spec: {
      type: intent.type,
      ...base,
      yAxisLabel: intent.yAxisLabel ?? yName,
      categories,
      series,
      ...(intent.type === 'bar' ? { layout: intent.layout ?? 'vertical' } : {}),
    },
    notes,
  };
}

function buildPie(
  rows: unknown[][],
  xIdx: number,
  measure: (number | null)[],
  base: Base,
): BuildChartResult {
  const notes: string[] = [];
  const order: string[] = [];
  const sums = new Map<string, number>();
  let skipped = 0;
  let nonPositive = 0;

  rows.forEach((row, r) => {
    const label = toLabel(row[xIdx]);
    const v = measure[r];
    if (label === null || v === null) {
      skipped++;
      return;
    }
    if (!sums.has(label)) order.push(label);
    sums.set(label, (sums.get(label) ?? 0) + v);
  });

  let slices: ChartSlice[] = order
    .map((label) => ({ label, value: sums.get(label)! }))
    .filter((s) => {
      if (s.value > 0) return true;
      nonPositive++;
      return false;
    })
    .sort((a, b) => b.value - a.value);

  if (skipped > 0) notes.push(`${plural(skipped, 'row')} with null values left out of the chart`);
  if (nonPositive > 0) notes.push(`${plural(nonPositive, 'zero or negative value')} cannot be shown in a pie chart and ${nonPositive === 1 ? 'was' : 'were'} left out`);
  if (slices.length === 0) return { ok: false, error: 'No positive values to show in a pie chart', cause: 'no_positive_values' };

  if (slices.length > MAX_PIE_SLICES) {
    const kept = slices.slice(0, MAX_PIE_SLICES - 1);
    const rest = slices.slice(MAX_PIE_SLICES - 1);
    const other = rest.reduce((s, x) => s + x.value, 0);
    notes.push(`${rest.length} smallest slices grouped as "Other"`);
    slices = [...kept, { label: 'Other', value: other }];
  }

  return {
    ok: true,
    // A pie has no axes: of the base only the title and the format
    spec: { type: 'pie', title: base.title, slices, ...(base.valueFormat ? { valueFormat: base.valueFormat } : {}) },
    notes,
  };
}

function buildScatter(
  intent: ChartIntent,
  columns: string[],
  rows: unknown[][],
  xIdx: number,
  measure: (number | null)[],
  labelIdx: number,
  base: Base,
): BuildChartResult {
  const xCol = numericColumn(rows, xIdx, columns[xIdx]);
  if ('error' in xCol) return { ok: false, ...xCol, error: `${xCol.error}; a scatter chart needs two numeric columns` };
  const notes: string[] = [];
  const points: ChartPoint[] = [];
  let skipped = 0;
  rows.forEach((row, r) => {
    const x = xCol.values[r];
    const y = measure[r];
    if (x === null || y === null) {
      skipped++;
      return;
    }
    const point: ChartPoint = { x, y };
    if (labelIdx >= 0) point.label = toLabel(row[labelIdx]);
    points.push(point);
  });
  if (skipped > 0) notes.push(`${plural(skipped, 'row')} with null values left out of the chart`);
  if (points.length === 0) return { ok: false, error: 'No rows with values to chart (all rows have nulls)', cause: 'no_values' };
  return {
    ok: true,
    spec: { type: 'scatter', ...base, yAxisLabel: intent.yAxisLabel ?? columns[findColumn(columns, intent.y[0])], points },
    notes,
  };
}

// ─── Intent validation and fallback ───

/**
 * The intent without a `series` that only stands for "none" ("NULL", "",
 * "n/a"; #953). A column of the query or of its result that really has such a
 * name stays, and so does any other unknown name, which is refused later. `x`
 * and `y` are never read this way: a chart needs them.
 */
export function dropPlaceholderSeries(
  intent: ChartIntent | null | undefined,
  expectedColumns: string[],
  resultColumns: string[],
): ChartIntent | null | undefined {
  if (typeof intent?.series !== 'string' || placeholderToNull(intent.series) !== null) return intent;
  if (findColumn([...expectedColumns, ...resultColumns], intent.series) >= 0) return intent;
  return { ...intent, series: null };
}

/**
 * Check that every column an intent names is among the query's
 * `expectedColumns` (case-insensitive). Returns the problem, or null when valid.
 * An empty `expectedColumns` (fallback queries) skips the check; the builder
 * still checks the real result columns.
 */
export function validateChartIntent(intent: ChartIntent | null | undefined, expectedColumns: string[]): string | null {
  if (!intent) return 'no chart intent';
  const parsed = ChartIntentSchema.safeParse(intent);
  if (!parsed.success) return 'chart intent is malformed';
  if (expectedColumns.length === 0) return null;
  const names = [intent.x, ...intent.y, ...(intent.series ? [intent.series] : [])];
  for (const n of names) {
    if (findColumn(expectedColumns, n) < 0) return `chart column "${n}" is not in the query's expected columns`;
  }
  return null;
}

type ColumnKind = 'time' | 'numeric' | 'text' | 'empty';

function classifyColumn(name: string, rows: unknown[][], idx: number): ColumnKind {
  const values = rows.map((r) => r[idx]).filter((v) => v !== null && v !== undefined && v !== '');
  if (values.length === 0) return 'empty';
  if (values.every(isTimeValue)) return 'time';
  const numeric = values.every((v) => !Number.isNaN(toNumber(v)));
  const words = nameWords(name);
  if (numeric) {
    // A numeric column is a time axis only when named like one (`year`, `order_month`)
    // and holding integers — `days_to_ship` or `monthly_revenue` stay measures.
    const last = words[words.length - 1];
    if (last && TIME_WORDS.has(last) && values.every((v) => Number.isInteger(toNumber(v)))) return 'time';
    return 'numeric';
  }
  return words.some((w) => TIME_WORDS.has(w)) ? 'time' : 'text';
}

/**
 * The result column that is the step's only group-by column, when it holds
 * whole numbers: an identifier that names the rows, not a measure (#953).
 */
function identifierCategory(
  columns: string[],
  rows: unknown[][],
  kinds: ColumnKind[],
  groupByColumns: string[] | undefined,
): string | null {
  const names = new Set((groupByColumns ?? []).filter(Boolean).map((c) => c.toLowerCase()));
  if (names.size !== 1) return null;
  const idx = findColumn(columns, [...names][0]);
  if (idx < 0 || kinds[idx] !== 'numeric') return null;
  const whole = rows.every((row) => {
    const n = toNumber(row[idx]);
    return n === null || Number.isInteger(n);
  });
  return whole ? columns[idx] : null;
}

/**
 * Choose chart columns in code when a chart was requested but the intent is
 * absent or invalid:
 * - the first time-like column with numeric columns gives a line chart;
 * - exactly one text column with numeric columns gives a bar chart
 *   (or the requested pie);
 * - a requested bar or pie whose step groups by one whole-number column
 *   (`groupByColumns`) takes that identifier as the category (#953);
 * - a requested scatter with two numeric columns gives a scatter;
 * - otherwise no chart (null).
 */
export function chooseFallbackIntent(
  requestedType: ChartType | null | undefined,
  columns: string[],
  rows: unknown[][],
  title: string,
  groupByColumns?: string[],
): ChartIntent | null {
  if (!rows || rows.length === 0) return null;
  const kinds = columns.map((c, i) => classifyColumn(c, rows, i));
  const numeric = columns.filter((_, i) => kinds[i] === 'numeric');
  const timeIdx = kinds.indexOf('time');
  const text = columns.filter((_, i) => kinds[i] === 'text');

  if (requestedType === 'scatter' && numeric.length >= 2) {
    return { type: 'scatter', x: numeric[0], y: [numeric[1]], series: text[0] ?? null, title: title || `${numeric[1]} vs ${numeric[0]}` };
  }
  if (numeric.length === 0) return null;
  if (timeIdx >= 0) {
    const x = columns[timeIdx];
    const series = text.length === 1 ? text[0] : null;
    return { type: 'line', x, y: series ? [numeric[0]] : numeric, series, title: title || `${numeric.join(', ')} by ${x}` };
  }
  if (text.length === 1) {
    const x = text[0];
    if (requestedType === 'pie') return { type: 'pie', x, y: [numeric[0]], title: title || `${numeric[0]} by ${x}` };
    return { type: 'bar', x, y: numeric, title: title || `${numeric.join(', ')} by ${x}` };
  }
  if (requestedType === 'bar' || requestedType === 'pie') {
    const x = identifierCategory(columns, rows, kinds, groupByColumns);
    const measures = numeric.filter((c) => c !== x);
    if (x !== null && measures.length > 0) {
      const y = requestedType === 'pie' ? [measures[0]] : measures;
      return { type: requestedType, x, y, title: title || `${y.join(', ')} by ${x}` };
    }
  }
  return null;
}
