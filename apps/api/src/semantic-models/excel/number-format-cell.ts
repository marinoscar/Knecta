/**
 * A number format as the one cell of a semantic model workbook (NF.7, #1491;
 * `docs/specs/EXCEL-WORKBOOKS.md`, "Number format"): `formatToCell` writes it,
 * `cellToFormat` reads it, and each undoes the other. The parts are a list in
 * one cell (`cell-list.ts`), so a unit that holds a semicolon is quoted. Pure.
 */
import { joinList, splitList } from '../../common/excel/cell-list';
import { MAX_DECIMALS } from '../../common/format/number-format';
import { MAX_UNIT_LENGTH, StoredNumberFormatSchema, type StoredNumberFormat } from '../agent/osi/number-format-value';

type Kind = StoredNumberFormat['kind'];
type Scale = NonNullable<StoredNumberFormat['percent_scale']>;

const KINDS: Record<Kind, string> = {
  year: 'Year',
  code: 'Code',
  count: 'Count',
  amount: 'Amount',
  percent: 'Percent',
  unit: 'Unit',
  number: 'Number',
};
const SCALES: Record<Scale, string> = { fraction: '0.125 means 12.5%', percent: '12.5 means 12.5%' };

export const NUMBER_FORMAT_EXAMPLE = 'Amount; 2 decimals; USD';

/** The cell of a format; null (an empty cell) for none. */
export function formatToCell(format: StoredNumberFormat | null | undefined): string | null {
  if (!format) return null;
  const { kind, decimals, currency, percent_scale: scale, unit } = format;
  return joinList([
    KINDS[kind],
    ...(decimals === undefined ? [] : [`${decimals} ${decimals === 1 ? 'decimal' : 'decimals'}`]),
    ...(currency === undefined ? [] : [currency]),
    ...(scale === undefined ? [] : [SCALES[scale]]),
    // Last, as typed
    ...(unit === undefined ? [] : [unit]),
  ]);
}

/** The format of a cell (null: the cell is empty), or why the cell cannot be one. */
export type CellFormat = { format: StoredNumberFormat | null } | { reason: string };

/** A keyword as it is compared: letter case and extra spaces do not count. */
const squeeze = (part: string) => part.trim().replace(/\s+/g, ' ').toLowerCase();

const keyOf = <K extends string>(words: Record<K, string>, part: string): K | undefined =>
  (Object.keys(words) as K[]).find((key) => squeeze(words[key]) === squeeze(part));

function decimalsOf(part: string): number | undefined {
  const found = /^(\d+) ?decimals?$/.exec(squeeze(part));
  return found ? Number(found[1]) : undefined;
}

const NOT_UNDERSTOOD = 'a part of the text is not understood';

export function cellToFormat(text: string | null | undefined): CellFormat {
  if (!text || text.trim() === '') return { format: null };
  const [first, ...rest] = splitList(text);
  const kind = first === undefined ? undefined : keyOf(KINDS, first);
  if (!kind) return { reason: 'start with Year, Code, Count, Amount, Percent, Unit or Number' };
  const value: Partial<StoredNumberFormat> = { kind };

  if (kind === 'unit') {
    // The last part is the unit, whatever it looks like; decimals may stand before it
    if (rest.length > 2) return { reason: NOT_UNDERSTOOD };
    if (rest.length === 2) {
      value.decimals = decimalsOf(rest[0]);
      if (value.decimals === undefined) return { reason: NOT_UNDERSTOOD };
    }
    if (rest.length > 0) value.unit = rest[rest.length - 1];
  } else {
    for (const part of rest) {
      const decimals = decimalsOf(part);
      const scale = keyOf(SCALES, part);
      if (decimals !== undefined && value.decimals === undefined) value.decimals = decimals;
      else if (scale && value.percent_scale === undefined) value.percent_scale = scale;
      else if (/^[a-z]{3}$/i.test(part) && value.currency === undefined) value.currency = part.toUpperCase();
      else return { reason: NOT_UNDERSTOOD };
    }
  }

  const parsed = StoredNumberFormatSchema.safeParse(value);
  return parsed.success ? { format: parsed.data } : { reason: ruleBroken(String(parsed.error.issues[0].path[0]), value) };
}

/** A rule of the stored format (NF.4) in the words of the cell. */
function ruleBroken(key: string, value: Partial<StoredNumberFormat>): string {
  if (key === 'decimals') {
    return (value.decimals ?? 0) > MAX_DECIMALS ? `at most ${MAX_DECIMALS} decimals` : 'Year, Code and Count take no decimals';
  }
  if (key === 'currency') return 'only Amount takes a currency';
  if (key === 'percent_scale') {
    return value.kind === 'percent' ? `Percent needs “${SCALES.fraction}” or “${SCALES.percent}”` : 'only Percent takes “means 12.5%”';
  }
  return value.unit === undefined ? 'Unit needs the unit' : `a unit has at most ${MAX_UNIT_LENGTH} characters`;
}
