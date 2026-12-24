/**
 * #670: the dry run of a metric writes every dataset as a table. A query
 * dataset has none (its name could be another table of the warehouse), so a
 * metric whose statement would read one is `inconclusive` and nothing is
 * sent, until #673 reads a query dataset as a relation.
 */
import type { OSIDataset, OSIMetric, OSIRelationship } from '../../osi/types';
import { QUERY_DATASET_NOT_SUPPORTED_YET, setDatasetQuery } from '../../../sources/dataset-source';
import { checkMetric, dryRunMetric, type MetricCheckContext, type MetricDryRunner } from '../metric-checks';

const MARKER = 'query_marker_670';
const SQL = `SELECT o.customer_id, o.order_id, o.amount FROM public.orders o WHERE o.note <> '${MARKER}'`;
const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string, dataType = 'numeric') => ({ name, expression: expr(name), ai_context: { synonyms: [], data_type: dataType } });
const metric = (formula: string): OSIMetric => ({ name: 'm', expression: expr(formula) }) as unknown as OSIMetric;
const rel = (name: string, from: string, to: string, column: string): OSIRelationship =>
  ({ name, from, to, from_columns: [column], to_columns: [column] }) as unknown as OSIRelationship;

/** `customers` and `regions` are tables; `paid_orders` is a query dataset, marked or told by its text alone. */
function context(opts: { marked?: boolean; relationships?: OSIRelationship[] } = {}): MetricCheckContext {
  const paid = { name: 'paid_orders', source: SQL, primary_key: ['order_id'], fields: [field('order_id', 'integer'), field('customer_id', 'text'), field('amount')] } as unknown as OSIDataset;
  if (opts.marked !== false) setDatasetQuery(paid, SQL, ['shop']);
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

describe('the metric dry run and query datasets (#670)', () => {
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
