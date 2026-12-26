/** #883: what the metric dry runs of a full examination do after a ratio passed: the test by group. */
import { Logger } from '@nestjs/common';
import { runMetricDryRuns } from '../checks/full/metric-dry-runs';
import type { ValueIndexFieldStat } from '../checks/ontology-checks';
import { judgeRun } from '../verdict';
import { datasetIn, doctorFixture, metric, plainField } from './doctor-fixture';
import { engineError, examination, fakeClient, SECRET, timings } from './fake-examination';
import { indexOf } from './fake-warehouse';

const RATIO = "SUM(CASE WHEN orders.status = 'returned' THEN orders.amount END) / NULLIF(SUM(orders.amount), 0)";

/** `[groups, empty groups, groups in which the condition varies]`, as PostgreSQL returns bigints. */
const EMPTY = ['3', '1', '2'];
const FULL = ['3', '0', '3'];
const NOT_COMPARABLE = ['3', '1', '0'];

const stat = (field: string, distinctCount: number): ValueIndexFieldStat => {
  const [dataset, name] = field.split('.');
  return { dataset, field: name, indexed: true, reasonSkipped: null, distinctCount };
};
/** Tried in this order: most values first. */
const THREE = [stat('orders.kind', 9), stat('orders.channel', 5), stat('orders.state', 2)];

const input = (formula = RATIO) =>
  doctorFixture((i) => {
    datasetIn(i, 'orders').fields!.push(plainField('status'), plainField('kind'), plainField('channel'), plainField('state'));
    i.model.semantic_model[0].metrics = [metric('m1', formula)];
  });

/** The dimension of a statement by group, or null for the plain dry run. */
const dimensionOf = (sql: string): string | null => /GROUP BY ([\w.]+)/.exec(sql)?.[1] ?? null;

/** Answers each statement by group with what `by` gives for its dimension: a row, or an error to throw. */
function warehouse(by: (dimension: string) => unknown[] | Error) {
  return fakeClient({
    executeQuery: async (_c: string, sql: string) => {
      const dimension = dimensionOf(sql);
      const answer = dimension === null ? [1] : by(dimension);
      if (answer instanceof Error) throw answer;
      return { data: { columns: ['n1', 'n2', 'n3'], rows: [answer], rowCount: 1, truncated: false }, timings };
    },
  });
}

const sent = (client: ReturnType<typeof fakeClient>) =>
  client.executeQuery.mock.calls.map((call: any[]) => dimensionOf(call[1])).filter((d) => d !== null);

async function run(client: ReturnType<typeof fakeClient>, fieldStats: ValueIndexFieldStat[] = THREE, formula = RATIO) {
  const model = input(formula);
  const ctx = examination(client);
  const result = await runMetricDryRuns(ctx, { model: model.model, elements: [], index: indexOf(model), known: new Set(), fieldStats, max: 10 });
  ctx.gate.close();
  // No finding holds SQL, an expression, a warehouse message or a value
  const text = JSON.stringify(result);
  expect(text).not.toContain(SECRET);
  expect(text).not.toMatch(/SELECT|SUM\(|COUNT\(|CASE|returned|metric_groups|denied for/);
  return result;
}

const summary = (result: Awaited<ReturnType<typeof run>>) => result.findings.map(({ code, severity, evidence }) => ({ code, severity, evidence }));

const finding = (dimension: string) => [{ code: 'metric_null_for_groups', severity: 'info', evidence: { dimension, groups: 3, emptyGroups: 1 } }];

const inconclusive = (reason: string, dimension: string, engineCode: string) => [
  { code: 'metric_dry_run_inconclusive', severity: 'inconclusive', evidence: { reason, dimension, engineCode } },
];

const refused = engineError(`column "${SECRET}" does not exist`, '42703');
const denied = engineError(`permission denied for ${SECRET}`, '42501');
const timedOut = engineError('canceling statement due to statement timeout', '57014');
const outOfMemory = engineError('out of memory', '53200');
const terminated = engineError(`terminating connection ${SECRET}`, '57P01');

describe('the test by group of a metric dry run', () => {
  const logged: unknown[] = [];

  beforeEach(() => {
    logged.length = 0;
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(args));
      jest.spyOn(Logger, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });
  afterEach(() => {
    jest.restoreAllMocks();
    expect(JSON.stringify(logged)).not.toMatch(new RegExp(`${SECRET}|SELECT|SUM\\(|returned`));
  });

  it('stops at the first dimension with an empty group, with counts and the field only', async () => {
    const client = warehouse((d) => (d === 'orders.kind' ? FULL : EMPTY));
    const result = await run(client);
    expect(summary(result)).toEqual(finding('orders.channel'));
    expect(sent(client)).toEqual(['orders.kind', 'orders.channel']);
    expect(result.layer).toMatchObject({ checked: 1 });
  });

  it('does not lower the verdict', async () => {
    const result = await run(warehouse(() => EMPTY));
    const judged = judgeRun([result.layer], result.findings.map((f) => ({ ...f, fingerprint: 'f', causedBy: null })));
    expect(judged.verdict).toBe('healthy');
    expect(judged.counts).toEqual({ breaking: 0, degraded: 0, inconclusive: 0, info: 1 });
  });

  it('gives no finding when no group is empty', async () => {
    const client = warehouse(() => FULL);
    expect(summary(await run(client))).toEqual([]);
    expect(sent(client)).toEqual(['orders.kind', 'orders.channel', 'orders.state']);
  });

  it('gives no finding when a dimension only repeats the condition, and tries the next', async () => {
    const client = warehouse(() => NOT_COMPARABLE);
    expect(summary(await run(client))).toEqual([]);
    expect(sent(client)).toHaveLength(3);
  });

  it('sends nothing but the dry run without a field to test by', async () => {
    const client = warehouse(() => EMPTY);
    expect(summary(await run(client, []))).toEqual([]);
    expect(client.executeQuery).toHaveBeenCalledTimes(1);
  });

  it('sends nothing but the dry run for a formula that cannot be empty this way', async () => {
    const client = warehouse(() => EMPTY);
    expect(summary(await run(client, THREE, 'SUM(orders.amount) / COUNT(*)'))).toEqual([]);
    expect(client.executeQuery).toHaveBeenCalledTimes(1);
  });

  it('does not test a formula whose dry run failed or gave no value', async () => {
    const client = fakeClient({ executeQuery: async () => ({ data: { columns: ['v'], rows: [[null]], rowCount: 1, truncated: false }, timings }) });
    expect(summary(await run(client)).map((f) => f.code)).toEqual(['metric_dry_run_failed']);
    expect(client.executeQuery).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a refused statement', refused, 'query_failed', '42703'],
    ['a permission', denied, 'permission_denied', '42501'],
  ])('tries the next dimension after %s, and is inconclusive when none was judged', async (_what, error, reason, code) => {
    const client = warehouse(() => error);
    const result = await run(client);
    expect(summary(result)).toEqual(inconclusive(reason, 'orders.kind', code));
    expect(sent(client)).toHaveLength(3);
    expect(result.layer).toMatchObject({ status: 'inconclusive', checked: 0 });
    expect(result.examined).toHaveLength(1);
  });

  it('is not inconclusive when another dimension was judged', async () => {
    expect(summary(await run(warehouse((d) => (d === 'orders.kind' ? denied : FULL))))).toEqual([]);
    expect(summary(await run(warehouse((d) => (d === 'orders.state' ? denied : NOT_COMPARABLE))))).toEqual([]);
  });

  it('reports the finding of a later dimension after one that failed', async () => {
    expect(summary(await run(warehouse((d) => (d === 'orders.kind' ? refused : EMPTY))))).toEqual(finding('orders.channel'));
  });

  it.each([
    ['a timeout', timedOut, 'timeout', '57014'],
    ['an unavailable warehouse', outOfMemory, 'warehouse_unavailable', '53200'],
    ['a lost connection', terminated, 'connection_failed', '57P01'],
  ])('sends nothing more after %s', async (_what, error, reason, code) => {
    const client = warehouse(() => error);
    expect(summary(await run(client))).toEqual(inconclusive(reason, 'orders.kind', code));
    expect(sent(client)).toEqual(['orders.kind']);
  });

  it('is not inconclusive for a timeout after a judged dimension', async () => {
    const client = warehouse((d) => (d === 'orders.kind' ? FULL : timedOut));
    expect(summary(await run(client))).toEqual([]);
    expect(sent(client)).toEqual(['orders.kind', 'orders.channel']);
  });

  it('is inconclusive for a connection lost after a judged dimension', async () => {
    const client = warehouse((d) => (d === 'orders.kind' ? FULL : terminated));
    expect(summary(await run(client))).toEqual(inconclusive('connection_failed', 'orders.channel', '57P01'));
  });

  it('does not join a dataset that is on another connection', async () => {
    const model = input();
    const client = warehouse(() => EMPTY);
    const ctx = examination(client);
    const first = { ...ctx.warehouse, sourceKey: 'one' };
    ctx.warehouseOf = (d: string) => (d === 'customers' ? { ...first, sourceKey: 'two' } : first);
    const result = await runMetricDryRuns(ctx, {
      model: model.model,
      elements: [],
      index: indexOf(model),
      known: new Set(),
      fieldStats: [stat('customers.name', 4)],
      max: 10,
    });
    ctx.gate.close();
    expect(result.findings).toEqual([]);
    expect(sent(client)).toEqual([]);
  });
});
