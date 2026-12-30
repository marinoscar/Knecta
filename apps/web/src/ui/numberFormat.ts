/**
 * Numbers from data, written in their column's format (NF.2;
 * docs/specs/NUMBER-FORMATS.md, docs/UX-DESIGN-SYSTEM.md §8.15).
 *
 * `formatNumberValue` behaves as the API's formatter
 * (`apps/api/src/common/format/number-format.ts`), held to the same test
 * vectors; only the locale differs: the browser's by default. Display only:
 * sorting, Copy and Download CSV use the raw value.
 */
import type { NumberFormat, ResultCell } from '../types';

export type { NumberFormat, NumberFormatKind } from '../types';

const MAX_DECIMALS = 10;
const NUMERIC = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const THOUSANDS = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/;

/** A table has up to 100 rows: one `Intl.NumberFormat` per set of options. */
const formatters = new Map<string, Intl.NumberFormat>();

function formatter(locale: string | undefined, decimals: number, currency?: string): Intl.NumberFormat {
  const key = `${locale ?? ''}|${decimals}|${currency ?? ''}`;
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.NumberFormat(locale, {
      ...(currency ? { style: 'currency', currency, currencyDisplay: 'narrowSymbol' } : {}),
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    formatters.set(key, found);
  }
  return found;
}

/** Digits after the point of a number's shortest written form. */
function decimalsOf(value: number): number {
  const [mantissa, exponent] = String(Math.abs(value)).split('e');
  const written = /\.(\d+)$/.exec(mantissa)?.[1].length ?? 0;
  return Math.max(0, written - Number(exponent ?? 0));
}

/** The decimals of a column nothing else decides, from the size of its values. */
function autoDecimals(values: number[]): number {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.every((v) => Number.isInteger(v))) return 0;
  let largest = 0;
  let most = 0;
  for (const v of finite) {
    largest = Math.max(largest, Math.abs(v));
    most = Math.max(most, decimalsOf(v));
  }
  const wanted = largest >= 1 ? 2 : largest >= 0.001 ? 4 : Math.min(MAX_DECIMALS, 1 - Math.floor(Math.log10(largest)));
  return Math.min(wanted, most);
}

const clamp = (decimals: number) => Math.min(MAX_DECIMALS, Math.max(0, Math.trunc(decimals)));

/** A value that rounds to zero is written without a sign. */
const unsigned = (n: number, decimals: number) => (Number(n.toFixed(decimals)) === 0 ? 0 : n);

const fixed = (n: number, decimals: number, locale?: string) => formatter(locale, decimals).format(unsigned(n, decimals));

/** The amount with its currency symbol; null when `Intl` refuses the currency. */
function money(n: number, decimals: number, currency: string, locale?: string): string | null {
  try {
    return formatter(locale, decimals, currency).format(unsigned(n, decimals));
  } catch {
    return null;
  }
}

/** A value as its format shows it. What is not a finite number is returned as `String(value)`. */
export function formatNumberValue(value: number | string, format: NumberFormat, locale?: string): string {
  const text = typeof value === 'string' ? value.trim() : null;
  if (text !== null ? !NUMERIC.test(text) : typeof value !== 'number') return String(value);
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);

  if (format.kind === 'year' || format.kind === 'code') {
    // As written: a long code in a string keeps every digit
    return (text ?? String(n === 0 ? 0 : n)).replace(/\.0+$/, '');
  }
  if (format.kind === 'count') return fixed(n, 0, locale);

  const shown = format.kind === 'percent' && format.percentScale === 'fraction' ? n * 100 : n;
  const fallback = format.kind === 'amount' ? 2 : format.kind === 'percent' ? 1 : autoDecimals([shown]);
  const decimals = clamp(format.decimals ?? fallback);
  if (format.kind === 'amount' && format.currency) return money(shown, decimals, format.currency, locale) ?? fixed(shown, decimals, locale);
  const number = fixed(shown, decimals, locale);
  if (format.kind === 'percent') return `${number}%`;
  return format.kind === 'unit' && format.unit ? `${number} ${format.unit}` : number;
}

// ─── Chart axis labels (NF.3) ───

/** From here up (in the number shown) a tick is written short: `12.48M`. */
const COMPACT_FROM = 10_000;
const MOST_TICK_DECIMALS = 4;

function axisFormatter(locale: string | undefined, decimals: number, compact: boolean, currency?: string): Intl.NumberFormat {
  const key = `axis|${locale ?? ''}|${decimals}|${compact}|${currency ?? ''}`;
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.NumberFormat(locale, {
      ...(compact ? { notation: 'compact' as const } : {}),
      ...(currency ? { style: 'currency', currency, currencyDisplay: 'narrowSymbol' } : {}),
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals,
    });
    formatters.set(key, found);
  }
  return found;
}

/**
 * A value as an axis tick shows it: short from 10,000 up, below that the
 * column's format without forced zeros. A currency symbol and `%` stay, a unit
 * is left out, a year or code is never shortened. `fractionDigits` overrides
 * the most digits after the point.
 */
export function compactNumber(value: number | string, format: NumberFormat, locale?: string, fractionDigits?: number): string {
  const n = Number(value);
  if (format.kind === 'year' || format.kind === 'code' || !Number.isFinite(n)) return formatNumberValue(value, format, locale);

  const shown = format.kind === 'percent' && format.percentScale === 'fraction' ? n * 100 : n;
  const compact = Math.abs(shown) >= COMPACT_FROM;
  const own = () => {
    if (compact) return 2;
    if (format.kind === 'count') return 0;
    return clamp(format.decimals ?? (format.kind === 'amount' ? 2 : format.kind === 'percent' ? 1 : autoDecimals([shown])));
  };
  const decimals = fractionDigits ?? own();
  const write = (currency?: string) => axisFormatter(locale, decimals, compact, currency).format(unsigned(shown, decimals));
  let text: string;
  try {
    text = write(format.kind === 'amount' ? format.currency : undefined);
  } catch {
    text = write();
  }
  return format.kind === 'percent' ? `${text}%` : text;
}

/**
 * The labeller of one axis, given its ticks: `compactNumber`, with more digits
 * (up to 4) when two ticks would read the same, and the full value when even
 * that does not tell them apart.
 */
export function tickLabeller(ticks: number[], format: NumberFormat, locale?: string): (value: number) => string {
  const distinct = (label: (v: number) => string) => new Set(ticks.map(label)).size === new Set(ticks).size;
  const usual = (v: number) => compactNumber(v, format, locale);
  if (format.kind === 'year' || format.kind === 'code' || distinct(usual)) return usual;
  for (let digits = 1; digits <= MOST_TICK_DECIMALS; digits++) {
    const label = (v: number) => compactNumber(v, format, locale, digits);
    if (distinct(label)) return label;
  }
  return (v) => formatNumberValue(v, format, locale);
}

// ─── Result cells ───

/** The number in a cell; `1,234` counts. Null for anything else. */
function numberIn(value: ResultCell): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (THOUSANDS.test(text)) return Number(text.replace(/,/g, ''));
  return NUMERIC.test(text) ? Number(text) : null;
}

/**
 * A number of a result cell in its column's format. What is not a number, and a
 * value of 1e15 or more (too long to read, and past exact arithmetic), is shown
 * as it is.
 */
export function formatNumberCell(value: ResultCell, format: NumberFormat, locale?: string): string {
  const n = numberIn(value);
  if (n === null || Math.abs(n) >= 1e15) return String(value);
  const text = typeof value === 'string' && value.includes(',') ? n : (value as number | string);
  return formatNumberValue(text, format, locale);
}

/**
 * The raw text of a cell whose shown text says something else than the value:
 * rounded, or with `%`, a currency or a unit. Null when only separators, padding
 * zeros or nothing differ.
 */
export function exactValueOf(value: ResultCell, format: NumberFormat, locale?: string): string | null {
  const n = numberIn(value);
  if (n === null || Math.abs(n) >= 1e15 || format.kind === 'year' || format.kind === 'code') return null;
  const raw = String(value);
  const shown = formatNumberCell(value, format, locale);
  const affixed =
    format.kind === 'percent' ||
    ((format.kind === 'unit' || format.kind === 'amount') && shown !== formatNumberCell(value, { ...format, unit: undefined, currency: undefined }, locale));
  if (affixed) return raw;
  // Digits the value has after the point (a string may carry more than a double keeps)
  const written = typeof value === 'string' && !/[eE]/.test(value) ? (/\.(\d*?)0*\s*$/.exec(value)?.[1].length ?? 0) : decimalsOf(n);
  const kept = format.kind === 'count' ? 0 : clamp(format.decimals ?? (format.kind === 'amount' ? 2 : autoDecimals([n])));
  return written > kept ? raw : null;
}

// ─── A column without a format (chats stored before NF.1) ───

/** Words that say a "year" column is no calendar year (`orders_this_year`, `sales_per_year`). */
const NOT_A_YEAR = new Set(['this', 'last', 'prior', 'previous', 'per', 'next', 'to', 'over', 'current']);
const CODE_WORDS = new Set(['id', 'code', 'key', 'zip', 'postcode', 'sku', 'phone']);

const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());

const whole = (values: number[], min = -Infinity, max = Infinity) => values.every((v) => Number.isInteger(v) && v >= min && v <= max);
const isPeriod = (v: number) => Number.isInteger(v) && v >= 190001 && v <= 210012 && v % 100 >= 1 && v % 100 <= 12;

/**
 * The format of a numeric column that has none: the name and the values
 * together, then a default by size (rules 3 and 4 of NF.1). Never a percent, an
 * amount or a unit.
 */
export function fallbackFormat(name: string, values: ResultCell[]): NumberFormat {
  const numbers = values.map(numberIn).filter((v): v is number => v !== null);
  const words = wordsOf(name);
  if (numbers.length > 0 && words.length > 0) {
    const last = words[words.length - 1];
    if ((last === 'year' || words[0] === 'year') && !words.some((w) => NOT_A_YEAR.has(w)) && whole(numbers, 1900, 2100)) {
      return { kind: 'year', source: 'name' };
    }
    const coded = CODE_WORDS.has(last) && whole(numbers);
    const period = (words.includes('month') || words.includes('period')) && numbers.every(isPeriod);
    if (coded || period) return { kind: 'code', source: 'name' };
  }
  return { kind: 'number', decimals: autoDecimals(numbers), source: 'default' };
}
