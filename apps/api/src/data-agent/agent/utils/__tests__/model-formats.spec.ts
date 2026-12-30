/**
 * NF.4 (#1488): the format a semantic model states reaches the result columns
 * of an answer.
 */
import { columnFormatsOf } from '../column-formats';
import { modelFormats } from '../model-formats';
import type { SourceRef } from '../../../../semantic-models/sources/dataset-source';

const extension = (knecta: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta }) }];
const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const USD = { kind: 'amount', decimals: 2, currency: 'USD' };
const EUR = { kind: 'amount', decimals: 0, currency: 'EUR' };

const field = (name: string, format?: unknown, column = name) => ({
  name,
  expression: expr(column),
  ...(format ? { custom_extensions: extension({ number_format: format }) } : {}),
});

const model = (datasets: unknown[], metrics: unknown[] = []) => ({ semantic_model: [{ name: 'm', datasets, metrics }] });
const sales = (format: unknown = USD) => ({
  name: 'sales',
  source: 'db.public.sales',
  fields: [field('net_amount', format), field('orders'), field('total_due', format, 'amt_due'), field('doubled', EUR, 'net_amount * 2')],
});
const one: SourceRef[] = [{ key: 'a', connectionId: 'c1', databaseName: 'db' } as SourceRef];

const formats = (sql: string, columns: string[], values: number[], m: unknown = model([sales()]), sources = one, sourceKey?: string) => {
  const stated = modelFormats(m, sources);
  return columnFormatsOf({
    columns,
    rows: [values],
    sql,
    databaseType: 'postgresql',
    formatOfColumn: stated.formatOfColumn(sourceKey),
    formatOfMetric: stated.formatOfMetric,
  });
};

describe('modelFormats', () => {
  it('gives an aggregate of a field its format', () => {
    expect(formats('SELECT SUM(net_amount) AS total FROM public.sales', ['total'], [10.5])).toEqual([{ ...USD, source: 'model' }]);
  });

  it('reads a field by its column, not only by its name, also through a CTE', () => {
    expect(formats('WITH x AS (SELECT amt_due FROM sales) SELECT amt_due FROM x', ['amt_due'], [1])).toEqual([{ ...USD, source: 'model' }]);
  });

  it('applies the rules for aggregates: a count is a count, a quotient of two fields has no stated format', () => {
    expect(formats('SELECT COUNT(net_amount) AS n, SUM(net_amount) / SUM(orders) AS each_order FROM sales', ['n', 'each_order'], [3, 2.5])).toEqual([
      { kind: 'count', decimals: 0, source: 'sql' },
      { kind: 'number', decimals: 1, source: 'default' },
    ]);
  });

  it('gives a calculated column with the name of a metric the format of the metric, whatever the SQL says', () => {
    const metrics = [{ name: 'Average_Order', expression: expr('1'), custom_extensions: extension({ number_format: EUR }) }];
    const m = model([sales()], metrics);
    expect(formats('SELECT SUM(net_amount) / SUM(orders) AS average_order FROM sales', ['average_order'], [2.5], m)).toEqual([{ ...EUR, source: 'model' }]);
    expect(formats('SELECT SUM(net_amount) AS average_order FROM sales', ['average_order'], [2.5], m)).toEqual([{ ...EUR, source: 'model' }]);
    // A plain column is what the column says
    expect(formats('SELECT net_amount AS average_order FROM sales', ['average_order'], [2.5], m)).toEqual([{ ...USD, source: 'model' }]);
  });

  it('falls through for a field the model does not have, and for an invalid stored value', () => {
    expect(formats('SELECT SUM(other) AS t FROM sales', ['t'], [1])).toEqual([{ kind: 'number', decimals: 0, source: 'default' }]);
    expect(formats('SELECT SUM(net_amount) AS t FROM sales', ['t'], [1], model([sales({ kind: 'money' })]))).toEqual([
      { kind: 'number', decimals: 0, source: 'default' },
    ]);
  });

  it('gives each of two connections with a table of one name its own format', () => {
    const sources = [
      { key: 'a', connectionId: 'c1', databaseName: 'db' },
      { key: 'b', connectionId: 'c2', databaseName: 'db2' },
    ] as SourceRef[];
    const m = model([
      { ...sales(USD), custom_extensions: extension({ source_key: 'a' }) },
      { ...sales(EUR), name: 'sales_b', source: 'db2.public.sales', custom_extensions: extension({ source_key: 'b' }) },
    ]);
    const sql = 'SELECT SUM(net_amount) AS t FROM public.sales';
    expect(formats(sql, ['t'], [1], m, sources, 'a')).toEqual([{ ...USD, source: 'model' }]);
    expect(formats(sql, ['t'], [1], m, sources, 'b')).toEqual([{ ...EUR, source: 'model' }]);
  });

  it('reads a query dataset by its name, a field by its result column', () => {
    const m = model([
      {
        name: 'recent',
        source: 'SELECT total FROM public.sales',
        custom_extensions: extension({ source_kind: 'query' }),
        fields: [{ name: 'total', expression: expr('something + 1'), custom_extensions: extension({ number_format: USD }) }],
      },
    ]);
    expect(formats('SELECT SUM(total) AS t FROM recent', ['t'], [1], m)).toEqual([{ ...USD, source: 'model' }]);
  });
});
