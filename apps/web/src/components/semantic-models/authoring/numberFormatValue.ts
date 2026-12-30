/**
 * The number format a person sets on a field or a metric (NF.5, #1489), as it
 * is stored: the Knecta extension value `number_format`, in snake case
 * (docs/specs/NUMBER-FORMATS.md, "In the semantic model"). Pure.
 */
import type { NumberFormat, NumberFormatKind } from '../../../types';
import { formatNumberValue } from '../../../ui/numberFormat';

export interface StoredNumberFormat {
  kind: NumberFormatKind;
  decimals?: number;
  currency?: string;
  /** Always set for `percent` once saved; absent only while the person has not chosen. */
  percent_scale?: 'fraction' | 'percent';
  unit?: string;
}

export const MAX_DECIMALS = 10;
export const MAX_UNIT_LENGTH = 20;

/** The kinds of the select, after "Automatic". */
export const KIND_LABELS: Record<NumberFormatKind, string> = {
  year: 'Year',
  code: 'Code or ID',
  count: 'Count',
  amount: 'Amount',
  percent: 'Percent',
  unit: 'With a unit',
  number: 'Number',
};

export const CHOOSE_SCALE = 'Choose how the value is stored to save.';
export const GIVE_UNIT = 'Give the unit to save.';

const isKind = (v: unknown): v is NumberFormatKind => typeof v === 'string' && Object.prototype.hasOwnProperty.call(KIND_LABELS, v);

/** What the extension holds, when it reads as a format; null means "Automatic" on screen. It is not changed. */
export function storedNumberFormat(raw: unknown): StoredNumberFormat | null {
  return typeof raw === 'object' && raw !== null && isKind((raw as { kind?: unknown }).kind) ? (raw as StoredNumberFormat) : null;
}

/** The format for another kind: nothing the new kind does not take, and its default decimals. */
export function withKind(current: StoredNumberFormat | null, kind: NumberFormatKind | null): StoredNumberFormat | null {
  if (kind === null) return null;
  if (current?.kind === kind) return current;
  if (kind === 'year' || kind === 'code' || kind === 'count') return { kind };
  const fallback = kind === 'amount' ? 2 : kind === 'percent' ? 1 : undefined;
  // A kind without decimals had none to keep
  const decimals = current?.decimals ?? fallback;
  return { kind, ...(decimals === undefined ? {} : { decimals }) };
}

/** `current` with one value changed; undefined or '' removes the key. */
export function withPart<K extends 'decimals' | 'currency' | 'percent_scale' | 'unit'>(current: StoredNumberFormat, key: K, value: StoredNumberFormat[K]): StoredNumberFormat {
  const next = { ...current, [key]: value };
  if (value === undefined || value === '') delete next[key];
  return next;
}

/** What still stands between the format and a save; null when it can be saved. */
export function numberFormatMissing(format: StoredNumberFormat | null): string | null {
  if (format?.kind === 'percent' && format.percent_scale === undefined) return CHOOSE_SCALE;
  if (format?.kind === 'unit' && !format.unit?.trim()) return GIVE_UNIT;
  return null;
}

/** A problem of the API about the format: it shares its pointer with the display name, the message tells them apart. */
export const isNumberFormatProblem = (message: string): boolean => message.startsWith('number_format:');

/**
 * Whether a field of this data type shows the section: a number, or a type that
 * is not known (empty, or one Knecta does not recognise).
 */
export function mayBeNumber(dataType: string): boolean {
  const t = dataType.trim();
  return !/^(character|char|varchar|nvarchar|nchar|bpchar|text|ntext|citext|string|tinytext|mediumtext|longtext|varchar2|nvarchar2|uuid|enum|date|time|timetz|timestamp\w*|datetime\w*|smalldatetime|bool|boolean|bit|json|jsonb|bytea|binary|varbinary|blob|variant|object|array|geometry|geography)\b/i.test(t);
}

/** The value the example shows when there is no sample. */
function exampleValue(format: StoredNumberFormat): number {
  if (format.kind === 'year') return 2026;
  if (format.kind === 'code') return 10452;
  if (format.kind === 'percent') return format.percent_scale === 'percent' ? 12.5 : 0.125;
  return 1234567.891;
}

export interface FormatExample {
  text: string;
  /** For a percent: the stored value the text is written from. */
  note: string | null;
}

/** The example of a format; null when there is none yet (Automatic, or something is missing). */
export function formatExample(format: StoredNumberFormat | null, sample?: number, locale?: string): FormatExample | null {
  if (!format || numberFormatMissing(format)) return null;
  const value = sample ?? exampleValue(format);
  const { percent_scale: percentScale, ...rest } = format;
  const shown: NumberFormat = { ...rest, ...(percentScale ? { percentScale } : {}), source: 'model' };
  return { text: formatNumberValue(value, shown, locale), note: format.kind === 'percent' ? `for the stored value ${value}` : null };
}

/**
 * A format in words ("Amount, 2 decimals, USD"), from what is stored (snake
 * case) or from an element summary (camel case). Null when it is not a format.
 */
export function numberFormatWords(raw: unknown): string | null {
  const format = storedNumberFormat(raw);
  if (!format) return null;
  const scale = format.percent_scale ?? (format as { percentScale?: string }).percentScale;
  return [
    KIND_LABELS[format.kind],
    typeof format.unit === 'string' ? format.unit : null,
    typeof format.decimals === 'number' ? `${format.decimals} ${format.decimals === 1 ? 'decimal' : 'decimals'}` : null,
    typeof format.currency === 'string' ? format.currency : null,
    scale === 'fraction' ? '0.125 means 12.5%' : scale === 'percent' ? '12.5 means 12.5%' : null,
  ]
    .filter(Boolean)
    .join(', ');
}
