/**
 * The dry run of a metric and query datasets. With the sources of the model
 * (#673) a query dataset is read through its query, in brackets where a table
 * would be named and under the name of the dataset, so the formula reads its
 * columns as it reads those of a table. The name of the dataset is never sent
 * as a table: it could be another table of the warehouse. A stored query that
 * no longer passes the rules sends nothing (`QUERY_NOT_READ_ONLY`).
 *
 * A caller that gives no sources (the Ontology Doctor, until #675) keeps the
 * rule of #670: `inconclusive`, nothing sent.
 */
import type { OSIDataset, OSIMetric, OSIRelationship } from '../../osi/types';
import { QUERY_NOT_READ_ONLY } from '../../../sources/dataset-relation';
import { QUERY_DATASET_NOT_SUPPORTED_YET, setDatasetQuery } from '../../../sources/dataset-source';
import type { RunSource } from '../../../sources/run-sources';
import { validateReadOnly } from '../../../../connections/drivers/read-only-sql';
import { checkMetric, dryRunMetric, type MetricCheckContext, type MetricDryRunner } from '../metric-checks';

const MARKER = 'query_marker_670';
const SQL = `SELECT o.customer_id, o.order_id, o.amount FROM public.orders o WHERE o.note <> '${MARKER}'`;
const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string, dataType = 'numeric') => ({ name, expression: expr(name), ai_context: { synonyms: [], data_type: dataType } });
const metric = (formula: string): OSIMetric => ({ name: 'm', expression: expr(formula) }) as unknown as OSIMetric;
const rel = (name: string, from: string, to: string, column: string): OSIRelationship =>
  ({ name, from, to, from_columns: [column], to_columns: [column] }) as unknown as OSIRelationship;

/** `customers` and `regions` are tables; `paid_orders` is a query dataset, marked or told by its text alone. */
function context(opts: { marked?: boolean; relationships?: OSIRelationship[]; sql?: string; sourceKeys?: string[] } = {}): MetricCheckContext {
  const paid = { name: 'paid_orders', source: opts.sql ?? SQL, primary_key: ['order_id'], fields: [field('order_id', 'integer'), field('customer_id', 'text'), field('amount')] } as unknown as OSIDataset;
  if (opts.marked !== false) setDatasetQuery(paid, opts.sql ?? SQL, opts.sourceKeys ?? ['shop']);
  return {
    datasets: [
      { name: 'customers', source: 'db.public.customers', primary_key: ['customer_id'], fields: [field('customer_id', 'text'), field('region_id', 'text'), field('credit')] } as unknown as OSIDataset,
      { name: 'regions', source: 'db.public.regions', primary_key: ['region_id'], fields: [field('region_id', 'text'), field('budget')] } as unknown as OSIDataset,
      paid,
    ],
    relationships: opts.relationships ?? [rel('paid_to_customers', 'paid_orders', 'customers', 'customer_id'), rel('customers_to_regions', 'customers', 'regions', 'region_id')],
    profiles: [],
  };
}

function runner() {
  const sent: string[] = [];
  const dryRun: MetricDryRunner = jest.fn(async (sql: string) => {
    sent.push(sql);
    return { ok: true as const, rows: 1, firstValueNull: false, ms: 1 };
  });
  return { dryRun, sent };
}

describe('the metric dry run and query datasets, for a caller without the sources of the model (#670)', () => {
  it.each([
    ['a metric of a query dataset', 'SUM(paid_orders.amount) / COUNT(DISTINCT paid_orders.customer_id)', {}],
    ['a query dataset that only its text gives away', 'SUM(paid_orders.amount) / COUNT(DISTINCT paid_orders.customer_id)', { marked: false }],
    ['a query dataset joined to a table', 'SUM(paid_orders.amount) / SUM(customers.credit)', {}],
    [
      'two tables that only a query dataset connects',
      'SUM(customers.credit) / SUM(regions.budget)',
      { relationships: [rel('paid_to_customers', 'paid_orders', 'customers', 'customer_id'), rel('paid_to_regions', 'paid_orders', 'regions', 'order_id')] },
    ],
  ])('%s: inconclusive, and nothing is sent', async (_name, formula, opts) => {
    const { dryRun, sent } = runner();
    const dry = await dryRunMetric(metric(formula), context(opts), { dryRunEnabled: true, dryRun });
    expect(dry).toEqual({ outcome: 'inconclusive', reason: QUERY_DATASET_NOT_SUPPORTED_YET, stage: 'build' });
    expect(dryRun).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('checkMetric keeps such a metric as inconclusive with the reason, never passed', async () => {
    const { dryRun } = runner();
    const outcome = await checkMetric(
      { name: 'm', expression: 'SUM(paid_orders.amount) / COUNT(DISTINCT paid_orders.customer_id)', description: '', question: 'q', datasets: [], synonyms: [] },
      context(),
      { dryRunEnabled: true, dryRun, plainAggregate: 'warn' },
    );
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'inconclusive', reasonCode: QUERY_DATASET_NOT_SUPPORTED_YET });
    expect(outcome.evidence.checks.dry_run).toBe('inconclusive');
    expect(dryRun).not.toHaveBeenCalled();
    expect(JSON.stringify(outcome)).not.toContain(MARKER);
  });

  it('a metric over tables alone runs as before, and its statement names no query dataset', async () => {
    const { dryRun, sent } = runner();
    const dry = await dryRunMetric(metric('SUM(customers.credit) / SUM(regions.budget)'), context(), { dryRunEnabled: true, dryRun });
    expect(dry.outcome).toBe('passed');
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('paid_orders');
    expect(sent[0]).not.toContain(MARKER);
  });
});

describe('the metric dry run over a query dataset, with the sources of the model (#673)', () => {
  const SOURCES: RunSource[] = [{ key: 'shop', connectionId: 'c', databaseName: 'db', dbType: 'postgresql' }];
  const RELATION = `(\n${SQL}\n) AS paid_orders`;
  const withSources = (opts: Parameters<typeof context>[0] = {}, sources = SOURCES): MetricCheckContext => ({ ...context(opts), sources });

  it.each([
    ['a metric of a query dataset', 'SUM(paid_orders.amount) / COUNT(DISTINCT paid_orders.customer_id)', {}, `FROM ${RELATION}`],
    ['a query dataset that only its text gives away', 'SUM(paid_orders.amount) / COUNT(DISTINCT paid_orders.customer_id)', { marked: false }, `FROM ${RELATION}`],
    ['a query dataset joined to a table', 'SUM(paid_orders.amount) / SUM(customers.credit)', {}, RELATION],
    [
      'two tables that only a query dataset connects',
      'SUM(customers.credit) / SUM(regions.budget)',
      { relationships: [rel('paid_to_customers', 'paid_orders', 'customers', 'customer_id'), rel('paid_to_regions', 'paid_orders', 'regions', 'order_id')] },
      RELATION,
    ],
  ])('%s: the statement reads the query in brackets, never the name of the dataset as a table', async (_name, formula, opts, expected) => {
    const { dryRun, sent } = runner();
    const dry = await dryRunMetric(metric(formula), withSources(opts), { dryRunEnabled: true, dryRun });
    expect(dry.outcome).toBe('passed');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(expected);
    // `paid_orders` stands in the statement as the alias of the query and in the formula, never after FROM or JOIN
    expect(sent[0]).not.toMatch(/(FROM|JOIN)\s+("?[a-z_]+"?\.)*"?paid_orders"?/i);
    // One read-only statement: what the validated runner sends passes the validator
    expect(() => validateReadOnly(sent[0], { dialect: 'postgresql' })).not.toThrow();
  });

  it('a join to a query dataset is written over the columns of its result', async () => {
    const { dryRun, sent } = runner();
    await dryRunMetric(metric('SUM(paid_orders.amount) / SUM(customers.credit)'), withSources(), { dryRunEnabled: true, dryRun });
    expect(sent[0]).toMatch(/JOIN .* ON .*paid_orders\.customer_id.*=.*customers\.customer_id|ON .*customers\.customer_id.*=.*paid_orders\.customer_id/s);
  });

  it.each([
    ['a write', `DELETE FROM public.orders WHERE note = '${MARKER}'`],
    ['two statements', 'SELECT o.customer_id, o.order_id, o.amount FROM public.orders o; DROP TABLE public.orders'],
    ['a locking clause', 'SELECT o.customer_id, o.order_id, o.amount FROM public.orders o FOR UPDATE'],
    ['a table of no source of the model', 'SELECT o.customer_id, o.order_id, o.amount FROM elsewhere.public.orders o'],
  ])('a stored query that does not pass the rules (%s): inconclusive with QUERY_NOT_READ_ONLY, and nothing is sent', async (_name, sql) => {
    const { dryRun, sent } = runner();
    const dry = await dryRunMetric(metric('SUM(paid_orders.amount) / COUNT(DISTINCT paid_orders.customer_id)'), withSources({ sql }), { dryRunEnabled: true, dryRun });
    expect(dry).toEqual({ outcome: 'inconclusive', reason: QUERY_NOT_READ_ONLY, stage: 'build' });
    expect(dryRun).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('a query over several sources stays inconclusive and sends nothing (#676)', async () => {
    const two: RunSource[] = [...SOURCES, { key: 'ops', connectionId: 'c2', databaseName: 'ops', dbType: 'postgresql' }];
    const { dryRun } = runner();
    const dry = await dryRunMetric(metric('SUM(paid_orders.amount) / COUNT(DISTINCT paid_orders.customer_id)'), withSources({ sourceKeys: ['shop', 'ops'] }, two), { dryRunEnabled: true, dryRun });
    expect(dry.outcome).toBe('inconclusive');
    expect(dryRun).not.toHaveBeenCalled();
  });

  it('checkMetric passes such a metric, and its evidence holds no text of the query', async () => {
    const { dryRun } = runner();
    const outcome = await checkMetric(
      { name: 'm', expression: 'SUM(paid_orders.amount) / COUNT(DISTINCT paid_orders.customer_id)', description: '', question: 'q', datasets: [], synonyms: [] },
      withSources(),
      { dryRunEnabled: true, dryRun, plainAggregate: 'warn' },
    );
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'passed' });
    expect(outcome.evidence.checks.dry_run).toBe('passed');
    expect(JSON.stringify(outcome)).not.toContain(MARKER);
  });

  it('a metric over tables alone is the same statement with and without sources', async () => {
    const a = runner();
    const b = runner();
    await dryRunMetric(metric('SUM(customers.credit) / SUM(regions.budget)'), withSources(), { dryRunEnabled: true, dryRun: a.dryRun });
    await dryRunMetric(metric('SUM(customers.credit) / SUM(regions.budget)'), context(), { dryRunEnabled: true, dryRun: b.dryRun });
    expect(a.sent).toEqual(b.sent);
    expect(a.sent[0]).not.toContain('paid_orders');
  });
});
