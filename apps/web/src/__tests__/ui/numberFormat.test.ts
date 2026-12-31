import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { exactValueOf, fallbackFormat, formatNumberCell, formatNumberValue, type NumberFormat } from '../../ui';

const vectors = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../api/src/common/format/number-format.vectors.json'), 'utf8'),
) as Array<{ value: number | string; format: NumberFormat; expected: string }>;

const amount: NumberFormat = { kind: 'amount', decimals: 2, source: 'sql' };

describe('formatNumberValue', () => {
  it.each(vectors.map((v) => [JSON.stringify(v.value), v.format.kind, v.expected, v] as const))(
    'writes %s as %s: %s (the vectors of the API)',
    (_value, _kind, expected, vector) => {
      expect(formatNumberValue(vector.value, vector.format, 'en-US')).toBe(expected);
    },
  );

  it('writes in the given language, and in the browser language without one', () => {
    expect(formatNumberValue(1234.5, amount, 'de-DE')).toBe('1.234,50');
    expect(formatNumberValue(1234.5, amount)).toBe(
      new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(1234.5),
    );
  });
});

describe('formatNumberCell', () => {
  it('shows a value of 1e15 or more, and text that is not a number, as it is', () => {
    expect(formatNumberCell(1e15, amount)).toBe('1000000000000000');
    expect(formatNumberCell('n/a', amount)).toBe('n/a');
    expect(formatNumberCell('', amount)).toBe('');
  });

  it('reads a number written with thousands separators', () => {
    expect(formatNumberCell('1,200.5', amount, 'en-US')).toBe('1,200.50');
  });
});

describe('exactValueOf', () => {
  const exact = (value: number | string, format: NumberFormat) => exactValueOf(value, format, 'en-US');

  it('is null when only separators or padding zeros differ', () => {
    expect(exact(12480350.75, amount)).toBeNull();
    expect(exact('900.00', amount)).toBeNull();
    expect(exact(900, amount)).toBeNull();
    expect(exact(12450, { kind: 'count', decimals: 0, source: 'sql' })).toBeNull();
    expect(exact('2023.0', { kind: 'year', source: 'sql' })).toBeNull();
    expect(exact(1e-7, { kind: 'number', decimals: 7, source: 'default' })).toBeNull();
  });

  it('gives the raw value when the text is rounded or has a percent, currency or unit', () => {
    expect(exact(12.3456, amount)).toBe('12.3456');
    expect(exact('0.10000000000000000555', amount)).toBe('0.10000000000000000555');
    expect(exact(12.5, { kind: 'percent', decimals: 1, percentScale: 'percent', source: 'sql' })).toBe('12.5');
    expect(exact(0.125, { kind: 'percent', decimals: 1, percentScale: 'fraction', source: 'sql' })).toBe('0.125');
    expect(exact(5, { ...amount, currency: 'USD', source: 'model' })).toBe('5');
    expect(exact(40.5, { kind: 'unit', decimals: 1, unit: 'kg', source: 'model' })).toBe('40.5');
  });

  it('does not count a currency that could not be written', () => {
    expect(exact(5, { ...amount, currency: 'US' })).toBeNull();
  });
});

describe('fallbackFormat', () => {
  it('reads a year from the name and the values together', () => {
    expect(fallbackFormat('order_year', [2023, 2026, null])).toEqual({ kind: 'year', source: 'name' });
    expect(fallbackFormat('yearFiscal', ['2023'])).toEqual({ kind: 'year', source: 'name' });
  });

  it('does not read a year from the name alone', () => {
    expect(fallbackFormat('order_year', [2023, 4100]).kind).toBe('number');
    expect(fallbackFormat('orders_this_year', [2023]).kind).toBe('number');
    expect(fallbackFormat('sales_per_year', [2000]).kind).toBe('number');
    expect(fallbackFormat('total', [2023]).kind).toBe('number');
    expect(fallbackFormat('order_year', []).kind).toBe('number');
  });

  it('reads ids, codes and periods', () => {
    expect(fallbackFormat('customer_id', [10452])).toEqual({ kind: 'code', source: 'name' });
    expect(fallbackFormat('sales_month', [202601, 202612])).toEqual({ kind: 'code', source: 'name' });
    expect(fallbackFormat('sales_month', [202613]).kind).toBe('number');
  });

  it('else takes the decimals of the whole column by size, never a percent or an amount', () => {
    expect(fallbackFormat('total_net_amount', ['12480350.75', '900'])).toEqual({ kind: 'number', decimals: 2, source: 'default' });
    expect(fallbackFormat('margin_pct', [0.0342, 0.5])).toEqual({ kind: 'number', decimals: 4, source: 'default' });
    expect(fallbackFormat('rows', [5, 6])).toEqual({ kind: 'number', decimals: 0, source: 'default' });
  });
});
