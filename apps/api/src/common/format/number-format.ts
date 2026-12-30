/**
 * Number formats of result columns (NF.1; docs/specs/NUMBER-FORMATS.md).
 *
 * The type and the one formatter the API writes text with. Pure: no I/O, no
 * logging. A format is display only: it never changes a stored or computed
 * value. The web has its own formatter, held to the same test vectors
 * (`number-format.vectors.json`).
 */

export type NumberFormatKind = 'year' | 'code' | 'count' | 'amount' | 'percent' | 'unit' | 'number';

export interface NumberFormat {
  kind: NumberFormatKind;
  /** Digits after the point, 0-10, always shown in full. Absent for `year` and `code`. */
  decimals?: number;
  /** ISO 4217 code (`USD`). `amount` only, and only when the semantic model states it. */
  currency?: string;
  /** `fraction`: 0.125 means 12.5%. `percent`: 12.5 means 12.5%. Always set for `percent`. */
  percentScale?: 'fraction' | 'percent';
  /** `kg`, `days`. `unit` only. */
  unit?: string;
  /** Which rule decided. */
  source: 'model' | 'sql' | 'name' | 'default';
}

/** The most digits after the point a format shows. */
export const MAX_DECIMALS = 10;

const NUMERIC = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** Digits after the point of a number's shortest written form. */
function decimalsOf(value: number): number {
  const [mantissa, exponent] = String(Math.abs(value)).split('e');
  const written = /\.(\d+)$/.exec(mantissa)?.[1].length ?? 0;
  return Math.max(0, written - Number(exponent ?? 0));
}

/** The decimals of a column nothing else decides, from the size of its finite values. */
export function autoDecimals(values: number[]): number {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.every((v) => Number.isInteger(v))) return 0;
  let largest = 0;
  let most = 0;
  for (const v of finite) {
    largest = Math.max(largest, Math.abs(v));
    most = Math.max(most, decimalsOf(v));
  }
  // Below 0.001: the digits that show two significant digits of the largest value
  const wanted = largest >= 1 ? 2 : largest >= 0.001 ? 4 : Math.min(MAX_DECIMALS, 1 - Math.floor(Math.log10(largest)));
  return Math.min(wanted, most);
}

const clamp = (decimals: number) => Math.min(MAX_DECIMALS, Math.max(0, Math.trunc(decimals)));

/** A value that rounds to zero is written without a sign (`-0`, `-0.001` with 2 decimals). */
const unsigned = (n: number, decimals: number) => (Number(n.toFixed(decimals)) === 0 ? 0 : n);

function fixed(n: number, decimals: number, locale: string): string {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(unsigned(n, decimals));
}

/** The amount with its currency symbol; null when `Intl` refuses the currency. */
function money(n: number, decimals: number, currency: string, locale: string): string | null {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(unsigned(n, decimals));
  } catch {
    return null;
  }
}

/** A value as its format shows it. What is not a finite number is returned as `String(value)`. */
export function formatNumberValue(value: number | string, format: NumberFormat, locale = 'en-US'): string {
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
