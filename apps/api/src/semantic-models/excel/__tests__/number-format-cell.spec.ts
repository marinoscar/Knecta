/** NF.7 (#1491): a number format as one cell, and back. */
import { StoredNumberFormatSchema, type StoredNumberFormat } from '../../agent/osi/number-format-value';
import { NUMBER_FORMATS } from '../model-workbook';
import { cellToFormat, formatToCell } from '../number-format-cell';

const TABLE: [StoredNumberFormat, string][] = [
  [{ kind: 'year' }, 'Year'],
  [{ kind: 'code' }, 'Code'],
  [{ kind: 'count' }, 'Count'],
  [{ kind: 'amount', decimals: 2, currency: 'USD' }, 'Amount; 2 decimals; USD'],
  [{ kind: 'percent', decimals: 1, percent_scale: 'fraction' }, 'Percent; 1 decimal; 0.125 means 12.5%'],
  [{ kind: 'percent', decimals: 1, percent_scale: 'percent' }, 'Percent; 1 decimal; 12.5 means 12.5%'],
  [{ kind: 'unit', decimals: 1, unit: 'kg' }, 'Unit; 1 decimal; kg'],
  [{ kind: 'number', decimals: 4 }, 'Number; 4 decimals'],
];

const UNITS = ['kg', 'a;b', ';', '"', '"quoted"', 'say "hi"; twice', ' days ', ' ', '1 decimal', 'USD', 'm²/s', '=1+1', '12.5 means 12.5%'];

const all: StoredNumberFormat[] = [
  ...TABLE.map(([format]) => format),
  { kind: 'amount' },
  { kind: 'amount', decimals: 0 },
  { kind: 'amount', currency: 'CRC' },
  { kind: 'percent', percent_scale: 'fraction' },
  { kind: 'number' },
  { kind: 'number', decimals: 10 },
  ...UNITS.flatMap((unit): StoredNumberFormat[] => [
    { kind: 'unit', unit },
    { kind: 'unit', decimals: 2, unit },
  ]),
];

describe('a number format as a cell', () => {
  it.each(TABLE)('writes %j as %s', (format, text) => {
    expect(formatToCell(format)).toBe(text);
  });

  it.each(all)('reads %j back from its cell', (format) => {
    expect(StoredNumberFormatSchema.safeParse(format).success).toBe(true);
    expect(cellToFormat(formatToCell(format))).toEqual({ format });
  });

  it('is empty for none', () => {
    expect([formatToCell(null), formatToCell(undefined)]).toEqual([null, null]);
    expect([cellToFormat(null), cellToFormat('  ')]).toEqual([{ format: null }, { format: null }]);
  });

  it('ignores letter case and extra spaces, but keeps a unit as typed', () => {
    expect(cellToFormat('  aMOUNT ;2   DECIMALS;  usd ; ')).toEqual({ format: { kind: 'amount', decimals: 2, currency: 'USD' } });
    expect(cellToFormat('percent;0.125  MEANS 12.5%')).toEqual({ format: { kind: 'percent', percent_scale: 'fraction' } });
    expect(cellToFormat('UNIT; 1 Decimal; Kg')).toEqual({ format: { kind: 'unit', decimals: 1, unit: 'Kg' } });
  });

  it.each([
    ['money', /start with/],
    [';', /start with/],
    ['Amount; two decimals', /not understood/],
    ['Amount; 2 decimals; 3 decimals', /not understood/],
    ['Amount; USD; EUR', /not understood/],
    ['Amount; 11 decimals', /at most 10 decimals/],
    ['Year; 2 decimals', /take no decimals/],
    ['Number; USD', /only Amount takes a currency/],
    ['Percent', /Percent needs/],
    ['Number; 12.5 means 12.5%', /only Percent/],
    ['Unit', /needs the unit/],
    ['Unit; kg; 2 decimals', /not understood/],
    ['Unit; 1 decimal; a; b', /not understood/],
    [`Unit; ${'x'.repeat(21)}`, /at most 20 characters/],
  ])('cannot read %s', (text, reason) => {
    expect(cellToFormat(text)).toEqual({ reason: expect.stringMatching(reason) });
  });

  it('offers only texts that read back', () => {
    for (const text of NUMBER_FORMATS) {
      const read = cellToFormat(text);
      expect('format' in read && formatToCell(read.format)).toBe(text);
    }
  });
});
