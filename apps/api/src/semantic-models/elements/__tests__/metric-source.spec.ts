/** #647: where a stored or edited metric runs, and in which dialect. */
import { checkMetric } from '../../agent/metrics/metric-checks';
import { setKnectaValues } from '../../agent/osi/knecta-extensions';
import type { RunSource } from '../../sources/run-sources';
import { dataset, field, twoSourceModel } from '../../sources/__tests__/two-sources.fixture';
import { metricProposalFromFragment } from '../metric-recheck';
import { engineOfMetric, metricSource } from '../metric-source';
import { expr } from './fixtures';

const source = (key: string, connectionId: string, databaseName: string | null, dbType = 'postgresql'): RunSource => ({ key, connectionId, databaseName, dbType });
const TWO_ENGINES = [source('ventas', 'conn-ventas', 'erp'), source('ops', 'conn-ops', 'ops', 'snowflake')];
/** Two databases of one connection are two sources. */
const TWO_DATABASES = [source('ventas', 'conn-1', 'erp'), source('ops', 'conn-1', 'ops')];
const ONE = [source('ventas', 'conn-ventas', 'erp')];

function discovery() {
  return {
    validateQuery: jest.fn(async (_c: string, _sql: string, _database?: string) => ({ data: { ok: true }, timings: { elapsedMs: 1, connectMs: 0, reused: true } })),
    executeQuery: jest.fn(async (_c: string, _sql: string, _database?: string) => ({
      data: { columns: [], rows: [[3]], rowCount: 1 },
      timings: { elapsedMs: 1, connectMs: 0, reused: true },
    })),
  };
}

async function check(formula: string, sources: RunSource[], owner?: string) {
  const d = discovery();
  const fragment = { name: 'm', expression: expr(formula) };
  const at = metricSource(d as never, twoSourceModel(), { name: 'm', fragment, dataset: owner }, sources);
  const outcome = await checkMetric(metricProposalFromFragment('m', fragment, at.databaseType), at.context, { dryRunEnabled: true, dryRun: at.dryRun, plainAggregate: 'warn' });
  const connections = [...new Set([...d.validateQuery.mock.calls, ...d.executeQuery.mock.calls].map((c) => c[0]))];
  return { at, outcome, connections, discovery: d };
}

describe('metricSource (#647)', () => {
  it.each([
    ['ops_orders', 'conn-ops', 'snowflake'],
    ['orders', 'conn-ventas', 'postgresql'],
  ])('runs a metric over %s on the connection of the dataset', async (name, connectionId, engine) => {
    const r = await check(`SUM(${name}.amount) / COUNT(DISTINCT ${name}.id)`, TWO_ENGINES);
    expect(r.outcome).toMatchObject({ checkStatus: 'passed' });
    expect(r.at.databaseType).toBe(engine);
    expect(r.connections).toEqual([connectionId]);
  });

  it.each([
    ['two connections', TWO_ENGINES],
    ['two databases of one connection', TWO_DATABASES],
  ])('a metric over datasets of %s is cross_source_metric, run nowhere', async (_what, sources) => {
    const r = await check('SUM(orders.amount) / COUNT(DISTINCT ops_orders.id)', sources);
    expect(r.outcome).toMatchObject({ checkStatus: 'not_checked', reasonCode: 'cross_source_metric' });
    expect(r.at.databaseType).toBeNull();
    expect(r.connections).toEqual([]);
  });

  it.each([
    ['one source, no owner', ONE, undefined],
    ['several sources, no owner', TWO_ENGINES, undefined],
    ['several sources, an owner dataset', TWO_ENGINES, 'ops_orders'],
  ])('a formula with no column is inconclusive, never passed, and runs nowhere (%s)', async (_what, sources, owner) => {
    const r = await check('COUNT(*)', sources, owner);
    expect(r.outcome).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'dry_run_not_built' });
    expect(r.connections).toEqual([]);
  });

  it('a dataset whose source cannot be told reaches no warehouse', async () => {
    const d = discovery();
    const model = twoSourceModel();
    model.semantic_model[0].datasets.push(dataset('lost', 'crm.public.orders', 'gone', [field('id'), field('amount', 'numeric')]));
    const fragment = { name: 'm', expression: expr('SUM(lost.amount) / COUNT(*)') };
    const at = metricSource(d as never, model, { name: 'm', fragment }, TWO_ENGINES);
    const outcome = await checkMetric(metricProposalFromFragment('m', fragment, at.databaseType), at.context, { dryRunEnabled: true, dryRun: at.dryRun });
    expect(outcome.checkStatus).not.toBe('passed');
    expect(at.databaseType).toBeNull();
    expect(d.validateQuery).not.toHaveBeenCalled();
    expect(d.executeQuery).not.toHaveBeenCalled();
  });

  it('takes the dialect of the engine of its datasets', () => {
    const dialects = [
      { dialect: 'ANSI_SQL', expression: 'SUM(orders.amount)' },
      { dialect: 'SNOWFLAKE', expression: 'SUM(ops_orders.amount)' },
    ];
    expect(engineOfMetric(twoSourceModel(), { name: 'm', fragment: { expression: { dialects } } }, TWO_ENGINES)).toBe('postgresql');
    const ops = { expression: expr('SUM(ops_orders.amount)') };
    expect(engineOfMetric(twoSourceModel(), { name: 'm', fragment: ops }, TWO_ENGINES)).toBe('snowflake');
  });

  it('one source: the model as it is stored, on its connection, with no source key', async () => {
    const model = twoSourceModel();
    model.semantic_model[0].datasets = model.semantic_model[0].datasets.slice(0, 2);
    for (const d of model.semantic_model[0].datasets) setKnectaValues(d, { source_key: undefined });
    const d = discovery();
    const fragment = { name: 'm', expression: expr('SUM(orders.amount) / COUNT(DISTINCT orders.id)') };
    const at = metricSource(d as never, model, { name: 'm', fragment }, ONE);
    expect(JSON.stringify(at.context)).not.toContain('source_key');
    expect(at.databaseType).toBe('postgresql');
    await at.dryRun('SELECT 1', ['orders']);
    expect(d.validateQuery.mock.calls[0][0]).toBe('conn-ventas');
  });
});
