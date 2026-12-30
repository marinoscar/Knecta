/**
 * Pure helpers of the answer card (DA4.21, #355): which messages get the card,
 * the headline split, the result table's sort and export, and the browser-side
 * chart switch. Nothing here calls the server.
 */
import type { ChartSpec, DataChatMessage, NumberFormat, ResultCell, ResultColumn, StepResultMetadata } from '../../types';
import { fallbackFormat, formatNumberCell } from '../../ui/numberFormat';
import { answeringSteps } from './answerSources';

/** Rows the API stores per step (`STATE_ROW_LIMIT`). */
export const STORED_ROW_LIMIT = 100;

export type ChartType = ChartSpec['type'];

/** A step whose result table the card can show: rows stored as data (messages from DA4.21 on). */
export interface TableStep {
  stepId: number;
  description: string;
  columns: ResultColumn[];
  rows: ResultCell[][];
  rowCount: number;
  truncated: boolean;
  chartSpec?: ChartSpec;
}

function columnsOf(step: StepResultMetadata): ResultColumn[] {
  const names = step.sqlResult?.columns ?? [];
  if (step.columns && step.columns.length === names.length) return step.columns;
  return names.map((name) => ({ name, label: name, type: 'string' as const }));
}

/** Steps of the message with stored rows, in step order; what a step only read for another one is no table (#649). */
export function tableSteps(message: DataChatMessage): TableStep[] {
  return answeringSteps(message.metadata?.stepResults)
    .filter((s) => Array.isArray(s.sqlResult?.rows))
    .map((s) => ({
      stepId: s.stepId,
      description: s.description,
      columns: columnsOf(s),
      rows: s.sqlResult!.rows!,
      rowCount: s.sqlResult!.rowCount ?? s.sqlResult!.rows!.length,
      truncated: Boolean(s.sqlResult!.truncated),
      chartSpec: s.chartSpec,
    }));
}

/**
 * A completed data answer with stored result rows gets the card. A
 * conversational or information answer, and a message stored before DA4.21
 * (no `rows`), keeps the chat-bubble layout.
 */
export function isCardAnswer(message: DataChatMessage): boolean {
  if (message.role !== 'assistant' || message.status !== 'complete') return false;
  const complexity = message.metadata?.plan?.complexity;
  if (complexity === 'conversational' || complexity === 'information') return false;
  return tableSteps(message).length > 0;
}

/**
 * The headline (the first paragraph, when it is plain text) and the rest of
 * the narrative. A first block that is a heading, list, table, quote or code
 * stays in the narrative.
 */
export function splitHeadline(content: string): { headline: string | null; rest: string } {
  const text = (content ?? '').trim();
  if (!text) return { headline: null, rest: '' };
  const end = text.search(/\n\s*\n/);
  const first = end < 0 ? text : text.slice(0, end);
  if (/^\s*(#|\||[-*+]\s|\d+\.\s|>|```)/.test(first) || first.includes('\n|')) return { headline: null, rest: text };
  return { headline: first.trim(), rest: end < 0 ? '' : text.slice(end).trim() };
}

/** `avg_days_overdue` → `Avg days overdue`; a real business label is kept as it is. */
export function displayLabel(column: ResultColumn): string {
  if (column.label && column.label !== column.name) return column.label;
  const words = column.name
    .replace(/^.*\./, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (words.length === 0) return column.name;
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ─── Sort ───

export type SortDirection = 'asc' | 'desc';

function numberOf(value: ResultCell): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const n = Number(value.replace(/,/g, ''));
    return Number.isFinite(n) ? n : Number.NaN;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return Number.NaN;
}

function timeOf(value: ResultCell): number {
  if (typeof value !== 'string') return Number.NaN;
  return new Date(value).getTime();
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Compare two cells of a column; nulls (and unparseable values) always sort last. */
export function compareCells(a: ResultCell, b: ResultCell, type: ResultColumn['type'], direction: SortDirection): number {
  const sign = direction === 'asc' ? 1 : -1;
  if (type === 'number' || type === 'date' || type === 'boolean') {
    const x = type === 'date' ? timeOf(a) : numberOf(a);
    const y = type === 'date' ? timeOf(b) : numberOf(b);
    const xMissing = a === null || Number.isNaN(x);
    const yMissing = b === null || Number.isNaN(y);
    if (xMissing || yMissing) return xMissing === yMissing ? 0 : xMissing ? 1 : -1;
    return (x - y) * sign;
  }
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return collator.compare(String(a), String(b)) * sign;
}

/** Rows sorted by one column (stable); the original order when `column` is null. */
export function sortRows(rows: ResultCell[][], column: number | null, type: ResultColumn['type'], direction: SortDirection): ResultCell[][] {
  if (column === null) return rows;
  return rows
    .map((row, i) => ({ row, i }))
    .sort((p, q) => compareCells(p.row[column] ?? null, q.row[column] ?? null, type, direction) || p.i - q.i)
    .map((p) => p.row);
}

// ─── Cell text and export ───

/**
 * The number format of a column, worked out once per column: its own, else the
 * fallback over the stored rows (a chat from before NF.1). Undefined for a
 * column that is not a number.
 */
export function columnFormat(column: Pick<ResultColumn, 'name' | 'type' | 'format'>, values: ResultCell[]): NumberFormat | undefined {
  if (column.type !== 'number') return undefined;
  return column.format ?? fallbackFormat(column.name, values);
}

/** A cell as the table and the live preview show it; a number in its column's format. */
export function cellText(value: ResultCell, column: Pick<ResultColumn, 'type'>, format?: NumberFormat): string {
  if (value === null) return '';
  if (column.type === 'number' && format) return formatNumberCell(value, format);
  if (column.type === 'date' && typeof value === 'string') {
    // Midnight UTC timestamps read as a date
    const m = /^(\d{4}-\d{2}-\d{2})T00:00:00(\.0+)?Z$/.exec(value);
    if (m) return m[1];
  }
  return String(value);
}

/** A year or a code is a label: written left, header included. Other numbers go right. */
export function alignsRight(column: Pick<ResultColumn, 'type'>, format?: NumberFormat): boolean {
  return column.type === 'number' && format?.kind !== 'year' && format?.kind !== 'code';
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * The type of a preview column, which arrives without one: what the API would
 * give it (`inferColumnType`), for numbers and dates.
 */
export function previewType(values: ResultCell[]): ResultColumn['type'] {
  const present = values.filter((v) => v !== null && v !== '');
  if (present.length === 0) return 'string';
  if (present.every((v) => typeof v === 'string' && ISO_DATE.test(v.trim()))) return 'date';
  const numeric = present.every((v) => {
    if (typeof v === 'number') return true;
    // A leading zero (`02134`) is an identifier
    return typeof v === 'string' && /^[+-]?(\d+(\.\d*)?|\.\d+|\d{1,3}(,\d{3})+(\.\d+)?)([eE][+-]?\d+)?$/.test(v.trim()) && !/^0\d/.test(v.trim());
  });
  return numeric ? 'number' : 'string';
}

function rawText(value: ResultCell): string {
  return value === null ? '' : String(value);
}

/** Tab-separated text with a header row of the labels (for the clipboard). */
export function toTsv(columns: ResultColumn[], rows: ResultCell[][]): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ');
  return [columns.map((c) => clean(displayLabel(c))), ...rows.map((r) => columns.map((_, i) => clean(rawText(r[i] ?? null))))]
    .map((line) => line.join('\t'))
    .join('\n');
}

function csvField(text: string): string {
  // A leading = + - @ would run as a formula in a spreadsheet
  const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** CSV with a header row of the column names (RFC 4180, CRLF). */
export function toCsv(columns: ResultColumn[], rows: ResultCell[][]): string {
  return [columns.map((c) => csvField(c.name)), ...rows.map((r) => columns.map((_, i) => csvField(rawText(r[i] ?? null))))]
    .map((line) => line.join(','))
    .join('\r\n');
}

/** A file name from a title: lower-case words joined by hyphens. */
export function fileNameFrom(title: string | null | undefined, fallback: string): string {
  const slug = (title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}

/** Save a blob as a file. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

// ─── Chart switch ───

const CHART_ORDER: ChartType[] = ['bar', 'line', 'pie', 'scatter'];

/** Types the spec can be switched to; only those the API listed as valid (`alternatives`). */
export function chartTypesOf(spec: ChartSpec): ChartType[] {
  const listed = new Set<ChartType>([spec.type, ...(spec.alternatives ?? [])]);
  return CHART_ORDER.filter((t) => listed.has(t));
}

/** The same data drawn as another type. Returns the spec unchanged when the type is not valid for it. */
export function convertChartSpec(spec: ChartSpec, type: ChartType): ChartSpec {
  if (type === spec.type || !chartTypesOf(spec).includes(type)) return spec;
  // How the numbers are written goes with them into every type
  const base = {
    title: spec.title,
    alternatives: spec.alternatives,
    ...(spec.valueFormat ? { valueFormat: spec.valueFormat } : {}),
    ...(spec.xFormat ? { xFormat: spec.xFormat } : {}),
  };
  if (spec.type === 'pie') {
    // Slices → one series of bars
    const slices = spec.slices ?? [];
    return {
      ...base,
      type,
      categories: slices.map((s) => s.label),
      series: [{ label: spec.yAxisLabel ?? spec.title, data: slices.map((s) => s.value) }],
      xAxisLabel: spec.xAxisLabel ?? null,
      yAxisLabel: spec.yAxisLabel ?? null,
      ...(type === 'bar' ? { layout: 'vertical' as const } : {}),
    };
  }
  if (type === 'pie') {
    const series = spec.series?.[0];
    return {
      ...base,
      // A pie has no series: the one series' own format becomes the chart's
      ...(series?.format ? { valueFormat: series.format } : {}),
      type: 'pie',
      slices: (spec.categories ?? []).map((label, i) => ({ label, value: series?.data[i] ?? 0 })),
    };
  }
  // Bar ↔ line: same categories and series
  return {
    ...base,
    type,
    categories: spec.categories ?? [],
    series: spec.series ?? [],
    xAxisLabel: spec.xAxisLabel ?? null,
    yAxisLabel: spec.yAxisLabel ?? null,
    ...(type === 'bar' ? { layout: spec.layout ?? 'vertical' } : {}),
  };
}

/** How the numbers of a chart are written (NF.3). */
export interface ChartFormats {
  /** The value axis, pie slices and a scatter's `y`. */
  value: NumberFormat;
  /** A scatter's `x`. */
  x: NumberFormat;
  /** One per series, in order. */
  series: NumberFormat[];
}

/** The spec's formats; a chart stored without them takes the fallback over its values. */
export function chartFormats(spec: ChartSpec): ChartFormats {
  const values =
    spec.type === 'pie'
      ? (spec.slices ?? []).map((s) => s.value)
      : spec.type === 'scatter'
        ? (spec.points ?? []).map((p) => p.y)
        : (spec.series ?? []).flatMap((s) => s.data);
  const value = spec.valueFormat ?? fallbackFormat('', values);
  return {
    value,
    x: spec.xFormat ?? fallbackFormat('', (spec.points ?? []).map((p) => p.x)),
    series: (spec.series ?? []).map((s) => s.format ?? value),
  };
}

export interface ChartTable {
  header: string[];
  rows: Array<Array<string | number | null>>;
  /** Per column; undefined for a column of text (categories, point labels). */
  formats: Array<NumberFormat | undefined>;
}

/** The chart's data as a table (the chart's Table view): header, rows and each column's format. */
export function chartTable(spec: ChartSpec): ChartTable {
  const formats = chartFormats(spec);
  switch (spec.type) {
    case 'pie':
      return {
        header: ['Category', spec.yAxisLabel ?? 'Value'],
        rows: (spec.slices ?? []).map((s) => [s.label, s.value]),
        formats: [undefined, formats.value],
      };
    case 'scatter': {
      const points = spec.points ?? [];
      const labelled = points.some((p) => p.label);
      return {
        header: [...(labelled ? ['Label'] : []), spec.xAxisLabel ?? 'x', spec.yAxisLabel ?? 'y'],
        rows: points.map((p) => [...(labelled ? [p.label ?? ''] : []), p.x, p.y]),
        formats: [...(labelled ? [undefined] : []), formats.x, formats.value],
      };
    }
    default: {
      const series = spec.series ?? [];
      return {
        header: [spec.xAxisLabel ?? 'Category', ...series.map((s) => s.label)],
        rows: (spec.categories ?? []).map((c, i) => [c, ...series.map((s) => s.data[i] ?? null)]),
        formats: [undefined, ...formats.series],
      };
    }
  }
}

export const CHART_TYPE_LABEL: Record<ChartType, string> = { bar: 'Bar', line: 'Line', pie: 'Pie', scatter: 'Scatter' };
