/**
 * #676: the dry run of a metric over a dataset whose query reads several
 * sources. The statement names the dataset; the runner puts the checked query
 * in front, reads each table on its own connection (zero rows for the dry
 * run) and computes the formula in DuckDB. The connections are stubs; DuckDB
 * is the real engine.
 */
import type { OSIDataset, OSIMetric } from '../../osi/types';
import { QUERY_NOT_READ_ONLY } from '../../../sources/dataset-relation';
import { QUERY_DATASET_NOT_SUPPORTED_YET, setDatasetQuery } from '../../../sources/dataset-source';
import { withSourceKeys, type RunSource } from '../../../sources/run-sources';
import { metricSource } from '../../../elements/metric-source';
import { CROSS_SOURCE_METRIC, checkMetric, createEngineMetricDryRunner, dryRunMetric, type MetricCheckContext } from '../metric-checks';

const MARKER = 'marker_676_metric';
const SOURCES: RunSource[] = [
  { key: 'shop', connectionId: 'c-shop', databaseName: 'shop', dbType: 'postgresql' },
  { key: 'crm', connectionId: 'c-crm', databaseName: 'crm', dbType: 'postgresql' },
];
const SQL = `SELECT o.id, o.amount, c.name FROM shop.public.orders o JOIN crm.sales.customers c ON c.id = o.customer_id WHERE c.name <> '${MARKER}'`;
const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string, dataType = 'numeric') => ({ name, expression: expr(name), ai_context: { synonyms: [], data_type: dataType } });
const metric = (formula: string): OSIMetric => ({ name: 'm', expression: expr(formula) }) as unknown as OSIMetric;

function datasets(sql = SQL): OSIDataset[] {
  const across = { name: 'orders_with_customers', source: 'x', primary_key: ['id'], fields: [field('id', 'integer'), field('amount'), field('name', 'text')] } as unknown as OSIDataset;
  setDatasetQuery(across, sql, ['shop', 'crm']);
  const returns = { name: 'returns', source: 'shop.public.returns', primary_key: ['id'], fields: [field('id', 'integer'), field('refund')] } as unknown as OSIDataset;
  return [across, returns];
}
const context = (sql = SQL): MetricCheckContext => ({ datasets: datasets(sql), relationships: [], profiles: [], sources: SOURCES });
const modelOf = (sql = SQL) => ({ semantic_model: [{ name: 'm', datasets: datasets(sql) }] });

const CATALOG: Record<string, { name: string; dataType: string }[]> = {
  'c-shop:orders': [
    { name: 'id', dataType: 'integer' },
    { name: 'customer_id', dataType: 'integer' },
    { name: 'amount', dataType: 'numeric' },
  ],
  'c-crm:customers': [
    { name: 'id', dataType: 'integer' },
    { name: 'name', dataType: 'text' },
  ],
};
const ROWS: Record<string, Record<string, unknown>[]> = {
  'c-shop:orders': [
    { id: 1, customer_id: 10, amount: '12.50' },
    { id: 2, customer_id: 11, amount: '7.00' },
    { id: 3, customer_id: 10, amount: '1.25' },
  ],
  'c-crm:customers': [
    { id: 10, name: 'Ana' },
    { id: 11, name: 'Luis' },
  ],
};

function discovery() {
  const sent: { connectionId: string; sql: string }[] = [];
  const openReadOnlySession = jest.fn(async (connectionId: string) => ({
    readOnlySession: true,
    query: async (sql: string, maxRows: number) => {
      sent.push({ connectionId, sql });
      const table = /FROM (?:"\w+"\.)+"(\w+)" AS t/.exec(sql)![1];
      const names = [...sql.matchAll(/t\."(\w+)"/g)].map((m) => m[1]);
      const all = /LIMIT 0$/.test(sql) ? [] : ROWS[`${connectionId}:${table}`];
      const kept = all.slice(0, maxRows);
      return { columns: names, rows: kept.map((r) => names.map((n) => r[n])), rowCount: kept.length, truncated: all.length > maxRows };
    },
    close: async () => undefined,
  }));
  const listColumns = jest.fn(async (connectionId: string, _db: string, _schema: string, table: string) => ({ data: CATALOG[`${connectionId}:${table}`] ?? [] }));
  const validateQuery = jest.fn();
  const executeQuery = jest.fn();
  return { openReadOnlySession, listColumns, validateQuery, executeQuery, sent };
}

const FORMULA = 'SUM(orders_with_customers.amount) / COUNT(DISTINCT orders_with_customers.name)';

describe('the metric dry run over a query of several sources (#676)', () => {
  it('computes the formula in DuckDB, each table read on its own connection', async () => {
    const d = discovery();
    const errors: string[] = [];
    const dry = await dryRunMetric(metric(FORMULA), context(), {
      dryRunEnabled: true,
      dryRun: jest.fn(),
      dryRunInEngine: createEngineMetricDryRunner(d as any, modelOf(), SOURCES),
      onQueryFailed: (_n, e) => errors.push(e),
    });
    expect(dry).toMatchObject({ outcome: 'passed', rows: 1 });
    // The dry run with zero rows, then the one row over the rows of both tables
    expect(d.sent.filter((s) => /LIMIT 0$/.test(s.sql)).length).toBeGreaterThanOrEqual(2);
    expect(new Set(d.sent.map((s) => s.connectionId))).toEqual(new Set(['c-shop', 'c-crm']));
    // No statement of the formula reaches a warehouse
    expect(d.validateQuery).not.toHaveBeenCalled();
    expect(d.executeQuery).not.toHaveBeenCalled();
    expect(d.sent.every((s) => !s.sql.includes('SUM('))).toBe(true);
    expect(errors).toEqual([]);
  });

  it('checkMetric passes such a metric: it is on one place, not across sources', async () => {
    const d = discovery();
    const outcome = await checkMetric(
      { name: 'm', expression: FORMULA, description: '', question: 'q', datasets: [], synonyms: [] },
      context(),
      { dryRunEnabled: true, dryRun: jest.fn(), dryRunInEngine: createEngineMetricDryRunner(d as any, modelOf(), SOURCES), plainAggregate: 'warn' },
    );
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'passed' });
    expect(outcome.evidence.sourcesUsed).toBeUndefined();
    expect(JSON.stringify(outcome)).not.toContain(MARKER);
  });

  it('a formula the engine refuses fails, and its error is a kind, never the message', async () => {
    const d = discovery();
    const errors: string[] = [];
    const dry = await dryRunMetric(metric('SUM(orders_with_customers.name)'), context(), {
      dryRunEnabled: true,
      dryRun: jest.fn(),
      dryRunInEngine: createEngineMetricDryRunner(d as any, modelOf(), SOURCES),
      onQueryFailed: (_n, e) => errors.push(e),
    });
    expect(dry).toMatchObject({ outcome: 'failed', reason: 'query_failed' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).not.toContain(MARKER);
    expect(errors[0]).not.toContain('knecta_in');
  });

  it('a table over the cap: inconclusive `input_too_large`, never a value over part of the rows', async () => {
    const d = discovery();
    const dry = await dryRunMetric(metric(FORMULA), context(), {
      dryRunEnabled: true,
      dryRun: jest.fn(),
      dryRunInEngine: createEngineMetricDryRunner(d as any, modelOf(), SOURCES, { rowCap: 2 }),
    });
    expect(dry).toMatchObject({ outcome: 'inconclusive', reason: 'input_too_large' });
  });

  it('a connection that is down: inconclusive, the formula was not judged', async () => {
    const d = discovery();
    d.openReadOnlySession.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const dry = await dryRunMetric(metric(FORMULA), context(), {
      dryRunEnabled: true,
      dryRun: jest.fn(),
      dryRunInEngine: createEngineMetricDryRunner(d as any, modelOf(), SOURCES),
    });
    expect(dry.outcome).toBe('inconclusive');
  });

  it('a stored query that no longer passes the rules sends nothing', async () => {
    const d = discovery();
    const sql = `${SQL}; DELETE FROM shop.public.orders`;
    const dry = await dryRunMetric(metric(FORMULA), context(sql), {
      dryRunEnabled: true,
      dryRun: jest.fn(),
      dryRunInEngine: createEngineMetricDryRunner(d as any, modelOf(sql), SOURCES),
    });
    expect(dry).toEqual({ outcome: 'inconclusive', reason: QUERY_NOT_READ_ONLY, stage: 'build' });
    expect(d.openReadOnlySession).not.toHaveBeenCalled();
    expect(d.listColumns).not.toHaveBeenCalled();
  });

  it('without the runner the metric stays inconclusive, as before', async () => {
    const dryRun = jest.fn();
    const dry = await dryRunMetric(metric(FORMULA), context(), { dryRunEnabled: true, dryRun });
    expect(dry).toEqual({ outcome: 'inconclusive', reason: QUERY_DATASET_NOT_SUPPORTED_YET, stage: 'build' });
    expect(dryRun).not.toHaveBeenCalled();
  });

  it('a formula over such a dataset and a table of a connection is across sources: no statement', async () => {
    const d = discovery();
    const ctx = { ...context(), relationships: [{ name: 'r', from: 'returns', to: 'orders_with_customers', from_columns: ['id'], to_columns: ['id'] }] as any };
    const outcome = await checkMetric(
      { name: 'm', expression: 'SUM(returns.refund) / SUM(orders_with_customers.amount)', description: '', question: 'q', datasets: [], synonyms: [] },
      withSourceKeys({ semantic_model: [{ name: 'm', datasets: ctx.datasets }] }, SOURCES).semantic_model[0].datasets.length > 0
        ? { ...ctx, datasets: withSourceKeys({ semantic_model: [{ name: 'm', datasets: ctx.datasets }] }, SOURCES).semantic_model[0].datasets }
        : ctx,
      { dryRunEnabled: true, dryRun: jest.fn(), dryRunInEngine: createEngineMetricDryRunner(d as any, modelOf(), SOURCES) },
    );
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'not_checked', reasonCode: CROSS_SOURCE_METRIC });
    expect(outcome.evidence.sourcesUsed).toEqual(expect.arrayContaining(['shop', 'crm']));
    expect(d.openReadOnlySession).not.toHaveBeenCalled();
  });

  it('metricSource places such a metric in DuckDB and runs it there', async () => {
    const d = discovery();
    const fragment = { name: 'm', expression: expr(FORMULA) };
    const source = metricSource(d as any, modelOf(), { name: 'm', fragment }, SOURCES);
    expect(source.databaseType).toBe('duckdb');
    const dry = await dryRunMetric(metric(FORMULA), source.context, { dryRunEnabled: true, dryRun: source.dryRun, dryRunInEngine: source.dryRunInEngine });
    expect(dry.outcome).toBe('passed');
  });
});
