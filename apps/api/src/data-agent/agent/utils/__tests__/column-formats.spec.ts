import { columnFormatsOf, formatOfInputColumns, resolveColumnFormats } from '../column-formats';
import type { NumberFormat } from '../../../../common/format/number-format';
import type { ResultColumn } from '../../types';

/** The format of the one column of a result. */
const of = (name: string, values: unknown[], sql = '', databaseType = 'postgresql') =>
  columnFormatsOf({ columns: [name], rows: values.map((v) => [v]), sql, databaseType })![0];

const YEAR = { kind: 'year', source: 'name' };
const CODE = { kind: 'code', source: 'name' };

describe('the answer that showed "2,023"', () => {
  const inner =
    "SELECT EXTRACT(YEAR FROM DATE_TRUNC('year', order_date::timestamp))::integer AS order_year, SUM(net_amount) AS total_net_amount FROM sales GROUP BY 1";
  const rows = [[2023, '12480350.75'], [2024, '900.5']];
  const columns = ['order_year', 'total_net_amount'];
  const expected = [{ kind: 'year', source: 'sql' }, { kind: 'number', decimals: 2, source: 'default' }];

  it.each([
    ['directly', inner],
    ['through a CTE', `WITH y AS (${inner}) SELECT order_year, total_net_amount FROM y ORDER BY 1`],
  ])('gives a year and a number with 2 decimals %s', (_how, sql) => {
    expect(columnFormatsOf({ columns, rows, sql, databaseType: 'postgresql' })).toEqual(expected);
  });
});

describe('resolveColumnFormats', () => {
  it('gives no format to a column that is not a number', () => {
    expect(
      resolveColumnFormats({ columns: ['region', 'day', 'ok'], rows: [['a', '2026-01-01', true]], types: ['string', 'date', 'boolean'] }),
    ).toEqual([null, null, null]);
  });

  it('SUM(quantity) AS units with 2023 is a number with a separator, not a year', () => {
    expect(of('units', [2023], 'SELECT SUM(quantity) AS units FROM t')).toEqual({ kind: 'number', decimals: 0, source: 'default' });
  });

  it('COUNT(*) AS orders_this_year with 2050 is a count', () => {
    expect(of('orders_this_year', [2050], 'SELECT COUNT(*) AS orders_this_year FROM t')).toEqual({ kind: 'count', decimals: 0, source: 'sql' });
  });

  it('refuses a year from the SQL when a value is no year', () => {
    expect(of('x', [20260101], 'SELECT YEAR(d) AS x FROM t')).toEqual({ kind: 'number', decimals: 0, source: 'default' });
  });

  it('completes a format of the SQL with decimals', () => {
    expect(of('share', [12.34567], 'SELECT 100.0 * a / b AS share FROM t')).toEqual({ kind: 'percent', percentScale: 'percent', decimals: 1, source: 'sql' });
  });

  it.each([
    ['year', [2023], YEAR],
    ['order_year', [2023, 2024], YEAR],
    ['orderYear', ['2023'], YEAR],
    ['YEAR_OF_ORDER', [1999], YEAR],
    ['customer_id', [1024], CODE],
    ['zip', [90210], CODE],
    ['SKU', [55], CODE],
    ['order_month', [202601, 202612], CODE],
    ['fiscal_period', [202603], CODE],
  ])('reads %s from its name and values', (name, values, format) => {
    expect(of(name, values, `SELECT ${name} FROM t`)).toEqual(format);
  });

  it.each([
    ['year', [1850]],
    ['year', [2023.5]],
    ['orders_this_year', [2050]],
    ['sales_last_year', [2000]],
    ['units_per_year', [2000]],
    ['yearly_total', [2023]],
    ['customer_id', [1.5]],
    ['order_month', [202613]],
    ['month', [3]],
    ['identity', [3]],
    ['margin_pct', [12]],
  ])('%s %j stays a number', (name, values) => {
    expect(of(name, values, `SELECT ${name} FROM t`)!.kind).toBe('number');
  });

  it('a calculated expression is not read by its name', () => {
    expect(of('max_id', [7], 'SELECT MAX(amount) AS max_id FROM t')!.kind).toBe('number');
  });

  it('falls back to the name and the default when the SQL cannot be read', () => {
    expect(of('order_year', [2023], 'not ( sql')).toEqual(YEAR);
    expect(of('total', [1.25], 'not ( sql')).toEqual({ kind: 'number', decimals: 2, source: 'default' });
    expect(of('order_year', [2023], 'SELECT 1', 'unknown_type')).toEqual(YEAR);
  });

  it('a failure gives no formats and reports only the kind of error', () => {
    const onError = jest.fn();
    expect(columnFormatsOf({ columns: ['a'], rows: null as never, sql: 'SELECT a', databaseType: 'postgresql', onError })).toBeNull();
    expect(onError).toHaveBeenCalledWith('TypeError');
  });
});

describe('formatOfInputColumns', () => {
  const column = (format?: NumberFormat): ResultColumn => ({ name: 'Total', label: 'Total', type: 'number', ...(format ? { format } : {}) });
  const count: NumberFormat = { kind: 'count', decimals: 0, source: 'sql' };

  it('takes the format the inputs agree on, by name without case', () => {
    expect(formatOfInputColumns([[column(count)], [column(count)], undefined])(null, 'total')).toEqual(count);
  });

  it('gives null when two inputs differ, for a default and for an unknown column', () => {
    expect(formatOfInputColumns([[column(count)], [column({ kind: 'code', source: 'name' })]])(null, 'total')).toBeNull();
    expect(formatOfInputColumns([[column(count)], [column()]])(null, 'total')).toBeNull();
    expect(formatOfInputColumns([[column({ kind: 'number', decimals: 0, source: 'default' })]])(null, 'total')).toBeNull();
    expect(formatOfInputColumns([[column(count)]])(null, 'other')).toBeNull();
  });
});
