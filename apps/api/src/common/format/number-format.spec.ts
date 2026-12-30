import { autoDecimals, formatNumberValue, type NumberFormat } from './number-format';
import { readFileSync } from 'fs';
import { join } from 'path';

type Vector = { value: number | string | null; format: NumberFormat; expected: string };
const all = JSON.parse(readFileSync(join(__dirname, 'number-format.vectors.json'), 'utf8')) as Vector[];

describe('formatNumberValue', () => {
  it.each(all)('writes $value as "$expected" ($format.kind)', ({ value, format, expected }) => {
    expect(formatNumberValue(value as number, format)).toBe(expected);
  });

  it('has vectors for every kind, with a negative, zero, -0, null, a numeric string and a value over 1e15', () => {
    for (const kind of ['year', 'code', 'count', 'amount', 'percent', 'unit', 'number']) {
      const of = all.filter((v) => v.format.kind === kind);
      expect([kind, of.some((v) => Number(v.value) < 0)]).toEqual([kind, true]);
      expect([kind, of.some((v) => Object.is(v.value, 0))]).toEqual([kind, true]);
      expect([kind, of.some((v) => Object.is(v.value, -0))]).toEqual([kind, true]);
      expect([kind, of.some((v) => v.value === null)]).toEqual([kind, true]);
      expect([kind, of.some((v) => typeof v.value === 'string')]).toEqual([kind, true]);
      expect([kind, of.some((v) => Number(v.value) >= 1e15)]).toEqual([kind, true]);
    }
  });

  it('writes in the given locale', () => {
    expect(formatNumberValue(1234.5, { kind: 'number', decimals: 2, source: 'default' }, 'de-DE')).toBe('1.234,50');
  });

  it('returns what is not a finite number as it is', () => {
    const format: NumberFormat = { kind: 'amount', decimals: 2, source: 'sql' };
    expect(formatNumberValue(NaN, format)).toBe('NaN');
    expect(formatNumberValue(Infinity, format)).toBe('Infinity');
    expect(formatNumberValue('1,5', format)).toBe('1,5');
  });
});

describe('autoDecimals', () => {
  it.each<[number[], number]>([
    [[], 0],
    [[1, 2, 3], 0],
    [[1.5, 1234.5678], 2],
    [[0.034219, 0.001], 4],
    [[0.0000123456, 0.000001], 6],
    [[1e-15], 10],
    // Never more than the most decimals a value has
    [[0.5, 0.25], 2],
    [[1234.5], 1],
    [[NaN, Infinity, 2], 0],
  ])('%j gives %d', (values, decimals) => {
    expect(autoDecimals(values)).toBe(decimals);
  });
});
