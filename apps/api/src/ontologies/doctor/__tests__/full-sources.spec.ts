/**
 * #648: the full examination over several sources. Each source has its own
 * connection breaker: one that is down stops its own elements only.
 */
import { setSourceKey } from '../../../semantic-models/sources/dataset-source';
import { runMetricDryRuns } from '../checks/full/metric-dry-runs';
import { ExaminationGate, MAX_CONNECTION_FAILURES, type FullCheckContext } from '../checks/full/examination';
import { runVerifiedQueryDryRuns } from '../checks/full/verified-query-dry-runs';
import { buildDependencyIndex } from '../dependency-index';
import { findingText } from '../finding-text';
import type { QuerySourceDecision } from '../../verified-queries/verified-query-source';
import { dataset, doctorFixture, metric, plainField, relationship } from './doctor-fixture';
import { engineError, fakeClient, SECRET, timings } from './fake-examination';

const down = () => engineError(`Connection terminated unexpectedly ${SECRET}`, '57P01');
const SOURCES = ['ventas', 'ops'] as const;

/** `orders` in `ventas`, `accounts` in `ops`, joined. */
function modelWith(expressions: string[] = []) {
  return doctorFixture((i) => {
    const definition = i.model.semantic_model[0];
    const orders = dataset('orders', 'sales', [plainField('amount', 'amount', 'numeric'), plainField('account_code')]);
    const accounts = dataset('accounts', 'crm', [plainField('account_code'), plainField('seats', 'seats', 'integer')], {
      source: 'ops.crm.accounts',
    });
    setSourceKey(orders, 'ventas');
    setSourceKey(accounts, 'ops');
    definition.datasets = [orders, accounts];
    definition.relationships = [relationship('orders_to_accounts', 'orders', ['account_code'], 'accounts', ['account_code'])];
    definition.metrics = expressions.map((e, n) => metric(`m${n + 1}`, e));
    i.conceptMappings = [];
    i.verifiedQueries = [];
  });
}

/** Every call to `connection-2` fails when `opsDown`. */
function examination({ opsDown = false, concurrency = 1 } = {}) {
  const fail = (connectionId: string) => {
    if (opsDown && connectionId === 'connection-2') throw down();
  };
  const client = fakeClient({
    validateQuery: async (connectionId: string) => {
      fail(connectionId);
      return { data: { ok: true }, timings };
    },
    executeQuery: async (connectionId: string) => {
      fail(connectionId);
      return { data: { columns: ['v'], rows: [[1]], rowCount: 1, truncated: false }, timings };
    },
  });
  const at = (n: number) => ({
    discovery: client as never,
    sourceKey: SOURCES[n],
    connectionId: `connection-${n + 1}`,
    databaseName: n === 0 ? 'warehouse' : 'ops',
    databaseType: 'postgresql',
  });
  const ctx: FullCheckContext = {
    gate: new ExaminationGate({ concurrency, deadlineAt: Date.now() + 60_000, signal: new AbortController().signal }),
    warehouse: at(0),
    warehouseOf: (name) => (name === 'orders' ? at(0) : name === 'accounts' ? at(1) : null),
  };
  const calls = (connectionId: string) => (client.validateQuery.mock.calls as unknown[][]).filter((c) => c[0] === connectionId).length;
  return { ctx, client, calls };
}

const source = (key: string, n: number) => ({ key, connectionId: `connection-${n}`, databaseName: n === 1 ? 'warehouse' : 'ops', dbType: 'postgresql' });
const onSource = (key: 'ventas' | 'ops'): QuerySourceDecision => ({
  status: 'source',
  source: source(key, key === 'ventas' ? 1 : 2),
  database: key === 'ventas' ? 'warehouse' : 'ops',
});
const query = (id: string, decision: QuerySourceDecision) => ({ id, sql: 'SELECT 1', status: 'active', decision });

async function runQueries(ctx: FullCheckContext, queries: ReturnType<typeof query>[]) {
  try {
    return await runVerifiedQueryDryRuns(ctx, { queries, index: buildDependencyIndex(modelWith()), known: new Set(), max: 100 });
  } finally {
    ctx.gate.close();
  }
}

async function runMetrics(ctx: FullCheckContext, expressions: string[]) {
  const input = modelWith(expressions);
  try {
    const result = await runMetricDryRuns(ctx, { model: input.model, elements: [], index: buildDependencyIndex(input), known: new Set(), max: 100 });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    return result;
  } finally {
    ctx.gate.close();
  }
}

describe('a source that is down', () => {
  const ids = Array.from({ length: MAX_CONNECTION_FAILURES + 3 }, (_, i) => i);
  // The healthy source takes turns with the broken one, so its successes must not reset the other's count
  const interleaved = ids.flatMap((i) => [query(`ops-${i}`, onSource('ops')), query(`ventas-${i}`, onSource('ventas'))]);

  it('stops the dry runs of its own queries only', async () => {
    const { ctx, calls } = examination({ opsDown: true });
    const result = await runQueries(ctx, interleaved);

    expect(calls('connection-2')).toBe(MAX_CONNECTION_FAILURES);
    expect(calls('connection-1')).toBe(ids.length);
    expect(result.notChecked).toEqual({ connection_lost: ids.length - 1 });
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'verified_query_dry_run_inconclusive',
        severity: 'inconclusive',
        evidence: expect.objectContaining({ reason: 'connection_failed', sourceKey: 'ops' }),
      }),
    ]);
    expect(result.layer.status).not.toBe('ok');
  });

  it('shows one finding for each source that is down', async () => {
    const { ctx } = examination();
    ctx.gate.connectionLost('ops');
    const result = await runQueries(ctx, interleaved);
    expect(result.findings).toEqual([]);
    expect(result.notChecked).toEqual({ connection_lost: ids.length });
    expect(result.layer).toMatchObject({ checked: ids.length });
  });

  it('known to be down, nothing is sent to it', async () => {
    const { ctx, calls } = examination();
    ctx.gate.connectionLost('ops');
    await runQueries(ctx, interleaved);
    expect(calls('connection-2')).toBe(0);
    expect(calls('connection-1')).toBe(ids.length);
  });

  it('stops the dry runs of its own metrics only', async () => {
    const { ctx, calls } = examination({ opsDown: true });
    const expressions = ids.flatMap((i) => [`SUM(accounts.seats) + ${i}`, `SUM(orders.amount) + ${i}`]);
    const result = await runMetrics(ctx, expressions);

    expect(calls('connection-2')).toBe(MAX_CONNECTION_FAILURES);
    expect(calls('connection-1')).toBe(ids.length);
    expect(result.notChecked).toEqual({ connection_lost: ids.length - 1 });
    expect(result.findings.map((f) => [f.code, f.evidence.sourceKey])).toEqual([['metric_dry_run_inconclusive', 'ops']]);
  });
});

describe('where metrics and verified queries of several sources are tested', () => {
  it('runs each metric on the source of its datasets and names it in a finding', async () => {
    const { ctx, client } = examination();
    client.validateQuery.mockImplementation(async () => ({ data: { ok: false, error: `no ${SECRET}`, code: '42703' }, timings }));
    const result = await runMetrics(ctx, ['SUM(accounts.seats)', 'SUM(orders.amount)']);

    expect(result.findings.map((f) => `${f.subject.key} ${f.severity} ${f.evidence.sourceKey}`).sort()).toEqual([
      'm1 breaking ops',
      'm2 breaking ventas',
    ]);
  });

  it('a metric over two sources is not run and is inconclusive', async () => {
    const { ctx, client } = examination();
    const result = await runMetrics(ctx, ['SUM(orders.amount) / SUM(accounts.seats)']);

    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'metric_dry_run_inconclusive',
        severity: 'inconclusive',
        evidence: { reason: 'cross_source_metric', sourceKeys: ['ventas', 'ops'] },
      }),
    ]);
    expect(client.validateQuery).not.toHaveBeenCalled();
    expect(client.executeQuery).not.toHaveBeenCalled();
    expect(findingText(result.findings[0] as never).sentence).not.toMatch(/undefined|cross_source_metric/);
  });

  it('a metric over two sources with a column that is gone is still breaking', async () => {
    const { ctx, client } = examination();
    const result = await runMetrics(ctx, ['SUM(orders.discount) / SUM(accounts.seats)']);

    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'metric_dry_run_failed',
        severity: 'breaking',
        evidence: expect.objectContaining({ reason: 'column_missing', missing: ['orders.discount'] }),
      }),
    ]);
    expect(client.validateQuery).not.toHaveBeenCalled();
  });

  // `orders` is in `ventas`: the finding must not send the reader to `ops`, where nothing was tried
  it('does not put a missing column on a connection that does not hold its dataset', async () => {
    const { ctx } = examination();
    const result = await runMetrics(ctx, ['SUM(orders.discount) / SUM(accounts.seats)']);

    expect(result.findings[0].evidence.sourceKey).not.toBe('ops');
  });

  it.each(['ops', 'ventas'])('reports a missing column while %s is down, on the connection of its dataset', async (lost) => {
    const { ctx, client } = examination();
    ctx.gate.connectionLost(lost);
    const result = await runMetrics(ctx, ['SUM(orders.discount) / SUM(accounts.seats)', 'SUM(orders.discount)']);

    const missing = { reason: 'column_missing', missing: ['orders.discount'], sourceKey: 'ventas' };
    expect(result.findings.map((f) => [f.subject.key, f.severity, f.evidence])).toEqual([
      ['m1', 'breaking', missing],
      ['m2', 'breaking', missing],
    ]);
    expect(result.notChecked).toEqual({});
    expect(client.validateQuery).not.toHaveBeenCalled();
  });

  it.each([
    ['columns of both connections', 'SUM(orders.discount) / SUM(accounts.licences)', ['accounts.licences', 'orders.discount']],
    ['a dataset that the model does not have', 'SUM(refunds.amount) / SUM(accounts.seats)', ['refunds.amount']],
  ])('names no connection when the formula misses %s', async (_what, expression, missing) => {
    const { ctx } = examination();
    const result = await runMetrics(ctx, [expression]);

    expect(result.findings.map((f) => [f.severity, f.evidence])).toEqual([['breaking', { reason: 'column_missing', missing }]]);
  });

  it.each<[QuerySourceDecision, string]>([
    [{ status: 'cross_source', sourceKeys: ['ventas', 'ops'] }, 'verified_query_cross_source'],
    [{ status: 'ambiguous', sourceKeys: ['ventas', 'ops'] }, 'source_ambiguous'],
    [{ status: 'invalid_source', sourceKeys: ['ventas'] }, 'verified_query_source_invalid'],
  ])('a query decided $status is not run, and is inconclusive', async (decision, reason) => {
    const { ctx, client } = examination();
    const result = await runQueries(ctx, [query('q1', decision)]);

    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'verified_query_dry_run_inconclusive',
        severity: 'inconclusive',
        evidence: { reason, sourceKeys: (decision as { sourceKeys: string[] }).sourceKeys },
      }),
    ]);
    expect(client.validateQuery).not.toHaveBeenCalled();
    expect(findingText(result.findings[0] as never).sentence).not.toContain(reason);
  });
});
