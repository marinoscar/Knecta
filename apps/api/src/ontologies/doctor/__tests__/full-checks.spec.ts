/** OD.10 (#578): relationship proofs, metric dry runs and verified query dry runs of a full examination. */
import { createHash } from 'crypto';
import { runMetricDryRuns } from '../checks/full/metric-dry-runs';
import { runRelationshipProofs } from '../checks/full/relationship-proofs';
import { runVerifiedQueryDryRuns } from '../checks/full/verified-query-dry-runs';
import type { FullCheckResult } from '../checks/full/examination';
import type { ExaminedElementRow } from '../checks/full/model-elements';
import type { DependencyInput } from '../dependency-index';
import type { RawFinding } from '../doctor.types';
import { doctorFixture, metric, relationship, VERIFIED_QUERY_IDS } from './doctor-fixture';
import { engineError, examination, fakeClient, ProofCounts, proofAnswer, SECRET, timings } from './fake-examination';
import { indexOf } from './fake-warehouse';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const lines = (findings: RawFinding[]) => findings.map((f) => `${f.code} ${f.severity} ${f.subject.key}`);

/** No finding holds a warehouse message, SQL, an expression or a data value. */
function expectClean(result: FullCheckResult) {
  const text = JSON.stringify(result);
  expect(text).not.toContain(SECRET);
  expect(text).not.toMatch(/SELECT|SUM\(|COUNT\(|\bFROM\b|does not exist|permission denied/);
}

// ─── Relationship proofs ──────────────────────────────────────────────────────

const PROVED = 'customers_to_sales_regions';

/** The fixture with the one text-keyed relationship (it has decoy columns). */
const oneRelationship = () =>
  doctorFixture((i) => {
    i.model.semantic_model[0].relationships = [relationship(PROVED, 'customers', ['region_code'], 'sales_regions', ['region_code'])];
  });

async function proofs(
  client: ReturnType<typeof fakeClient>,
  {
    input = oneRelationship(),
    elements = [],
    known = new Set<string>(),
    max = 50,
    orphanWarnPercent = 1,
  }: { input?: DependencyInput; elements?: ExaminedElementRow[]; known?: Set<string>; max?: number; orphanWarnPercent?: number } = {},
) {
  const before = hash(input.model);
  const ctx = examination(client);
  const result = await runRelationshipProofs(ctx, { model: input.model, elements, index: indexOf(input), known, max, orphanWarnPercent, crossSource: { prove: () => Promise.reject(new Error('one source')) } });
  ctx.gate.close();
  expect(hash(input.model)).toBe(before);
  expectClean(result);
  return result;
}

const proving = (counts: ProofCounts) =>
  fakeClient({ runRelationshipProof: async (_c, _d, request) => ({ data: proofAnswer(request, counts, 'region_code') }) });

describe('runRelationshipProofs', () => {
  it('raises nothing for a join that holds', async () => {
    const result = await proofs(proving({}));
    expect(result.findings).toEqual([]);
    expect(result.layer).toEqual({ layer: 'semantic_model', status: 'ok', checked: 1 });
    expect(result.notChecked).toEqual({});
  });

  it.each([
    ['exactly at the threshold', 10, true],
    ['just over it', 11, true],
    ['just under it', 9, false],
    ['with no orphan row', 0, false],
  ])('orphan rows %s', async (_name, orphanRows, found) => {
    const result = await proofs(proving({ orphanRows }), { orphanWarnPercent: 1 });
    expect(lines(result.findings)).toEqual(found ? [`relationship_orphan_rows degraded ${PROVED}`] : []);
    if (found) {
      expect(result.findings[0].evidence).toMatchObject({ orphanRows, fromRows: 1000, orphanPercent: orphanRows / 10 });
      expect(result.findings[0].concepts).toEqual(['Customer']);
    }
  });

  it('raises no orphan finding for a zero threshold without orphans', async () => {
    expect((await proofs(proving({}), { orphanWarnPercent: 0 })).findings).toEqual([]);
  });

  it('raises relationship_proof_failed as breaking for an empty join', async () => {
    const result = await proofs(proving({ hit: false, matchedDistinct: 0, orphanRows: 1000 }));
    expect(lines(result.findings)).toEqual([`relationship_proof_failed breaking ${PROVED}`]);
    expect(result.findings[0].evidence).toMatchObject({ reason: 'join_empty', fromRows: 1000 });
    expect(result.layer).toMatchObject({ status: 'issues', checked: 1 });
  });

  it('counts the target keys although the model declares a primary key', async () => {
    const client = proving({ keyRows: 100, keyDistinct: 90 });
    const result = await proofs(client);
    expect(lines(result.findings)).toEqual([`relationship_proof_failed degraded ${PROVED}`]);
    expect(result.findings[0].evidence).toMatchObject({ reason: 'target_not_unique', toKeyRows: 100, toKeyDistinct: 90 });
    expect(client.runRelationshipProof.mock.calls.map((c) => c[2].kind)).toContain('uniqueness');
  });

  it('raises degraded for low containment', async () => {
    const result = await proofs(proving({ matchedDistinct: 10, orphanRows: 900 }));
    expect(lines(result.findings)).toEqual([`relationship_proof_failed degraded ${PROVED}`]);
    expect(result.findings[0].evidence.reason).toBe('low_containment');
  });

  it('raises degraded when another column matches as well', async () => {
    const client = fakeClient({ runRelationshipProof: async (_c, _d, request) => ({ data: proofAnswer(request) }) });
    const result = await proofs(client);
    expect(result.findings[0].evidence).toMatchObject({ reason: 'no_better_than_chance', otherColumnMatchPercent: 100 });
    expect(result.findings[0].severity).toBe('degraded');
  });

  it('raises nothing when the columns that match as well repeat the key (#758)', async () => {
    const client = fakeClient({ runRelationshipProof: async (_c, _d, request) => ({ data: proofAnswer(request, { sameRows: 99 }) }) });
    expect((await proofs(client)).findings).toEqual([]);
    expect(client.runRelationshipProof.mock.calls.map((c) => c[2].kind)).toContain('key_copy');
  });

  it.each([
    ['timeout', engineError(`canceling statement ${SECRET}`, '57014')],
    ['permission_denied', engineError(`permission denied for table ${SECRET}`, '42501')],
    ['query_failed', engineError(`column "${SECRET}" does not exist`, '42703')],
  ])('is inconclusive for %s', async (reason, error) => {
    const client = fakeClient({ runRelationshipProof: async () => Promise.reject(error) });
    const result = await proofs(client);
    expect(lines(result.findings)).toEqual([`relationship_proof_inconclusive inconclusive ${PROVED}`]);
    expect(result.findings[0].evidence).toEqual({ reason });
    expect(result.layer).toEqual({ layer: 'semantic_model', status: 'inconclusive', checked: 0 });
    expect(result).toMatchObject({ judged: [], examined: [PROVED] });
  });

  it('is inconclusive when the from table has no rows', async () => {
    const result = await proofs(proving({ hit: false, fromRows: 0, fromDistinct: 0, matchedDistinct: 0 }));
    expect(result.findings[0]).toMatchObject({ code: 'relationship_proof_inconclusive', evidence: { reason: 'no_rows' } });
  });

  it('reports a lost connection as connection_failed, not as a failed join', async () => {
    const client = fakeClient({
      runRelationshipProof: async () => Promise.reject(engineError('Connection terminated unexpectedly')),
    });
    const result = await proofs(client);
    expect(result.findings[0]).toMatchObject({ severity: 'inconclusive', evidence: { reason: 'connection_failed' } });
  });

  it('does not prove a relationship that is rejected, out of the model or known to fail', async () => {
    const row = (over: Partial<ExaminedElementRow>): ExaminedElementRow => ({
      kind: 'relationship',
      key: PROVED,
      checkStatus: 'passed',
      reasonCode: null,
      reviewStatus: 'accepted',
      inModel: true,
      origin: 'generated',
      ...over,
    });
    for (const options of [
      { elements: [row({ reviewStatus: 'rejected' })] },
      { elements: [row({ inModel: false })] },
      { known: new Set([PROVED]) },
    ]) {
      const client = proving({});
      const result = await proofs(client, options);
      expect(client.runRelationshipProof).not.toHaveBeenCalled();
      expect(result).toMatchObject({ findings: [], notChecked: {}, layer: { checked: 0 } });
    }
  });

  it('counts the relationships over the cap', async () => {
    const result = await proofs(proving({}), { input: doctorFixture(), max: 1 });
    expect(result.notChecked).toEqual({ over_limit: 3 });
    expect(result.layer.status).toBe('inconclusive');
  });
});

// ─── Metric dry runs ──────────────────────────────────────────────────────────

const withMetrics = (...expressions: string[]) =>
  doctorFixture((i) => {
    i.model.semantic_model[0].metrics = expressions.map((e, n) => metric(`m${n + 1}`, e));
  });

async function metrics(client: ReturnType<typeof fakeClient>, input: DependencyInput, max = 50, known = new Set<string>()) {
  const before = hash(input.model);
  const ctx = examination(client);
  const result = await runMetricDryRuns(ctx, { model: input.model, elements: [], index: indexOf(input), known, max });
  ctx.gate.close();
  expect(hash(input.model)).toBe(before);
  expectClean(result);
  return result;
}

const refusing = (error: Error & { code?: string }) =>
  fakeClient({ validateQuery: async () => ({ data: { ok: false, error: error.message, code: error.code }, timings }) });

const columnGone = engineError(`column "${SECRET}" does not exist`, '42703');

describe('runMetricDryRuns', () => {
  it('raises nothing for metrics that run', async () => {
    const client = fakeClient();
    const result = await metrics(client, doctorFixture());
    expect(result.findings).toEqual([]);
    expect(result.layer).toEqual({ layer: 'semantic_model', status: 'ok', checked: 2 });
    expect(client.executeQuery).toHaveBeenCalledTimes(2);
  });

  it('raises breaking with the engine code when the warehouse refuses the statement', async () => {
    const result = await metrics(refusing(columnGone), withMetrics('SUM(orders.amount)'));
    expect(lines(result.findings)).toEqual(['metric_dry_run_failed breaking m1']);
    expect(result.findings[0].evidence).toEqual({ reason: 'dry_run_failed', engineCode: '42703' });
    expect(result.findings[0].concepts).toEqual(['Order']);
  });

  it('is breaking when the statement fails at execution', async () => {
    const client = fakeClient({ executeQuery: async () => Promise.reject(engineError(`division by zero ${SECRET}`, '22012')) });
    const result = await metrics(client, withMetrics('SUM(orders.amount)'));
    expect(result.findings[0]).toMatchObject({ severity: 'breaking', evidence: { engineCode: '22012' } });
  });

  it('does not take a column named after a connection for a lost connection', async () => {
    const result = await metrics(refusing(engineError('column connection_id does not exist', '42703')), withMetrics('SUM(orders.amount)'));
    expect(lines(result.findings)).toEqual(['metric_dry_run_failed breaking m1']);
  });

  it.each([
    ['returns a null', { rows: [[null]], rowCount: 1 }],
    ['returns no row', { rows: [], rowCount: 0 }],
  ])('raises degraded when the metric %s', async (_name, data) => {
    const client = fakeClient({ executeQuery: async () => ({ data: { columns: ['v'], truncated: false, ...data }, timings }) });
    const result = await metrics(client, withMetrics('SUM(orders.amount)'));
    expect(lines(result.findings)).toEqual(['metric_dry_run_failed degraded m1']);
    expect(result.findings[0].evidence).toEqual({ reason: 'returns_null' });
  });

  it('is degraded when only the portable form runs', async () => {
    const client = fakeClient({
      validateQuery: async (_c: string, sql: string) => ({
        data: /FILTER/i.test(sql) ? { ok: false, error: `syntax error at ${SECRET}`, code: '42601' } : { ok: true },
        timings,
      }),
    });
    const result = await metrics(client, withMetrics('SUM(orders.amount) FILTER (WHERE orders.amount > 0)'));
    expect(lines(result.findings)).toEqual(['metric_dry_run_failed degraded m1']);
    expect(result.findings[0].evidence).toEqual({ reason: 'dry_run_failed', engineCode: '42601', portableFormRuns: true });
  });

  it('stays breaking when the portable form fails too', async () => {
    const result = await metrics(refusing(columnGone), withMetrics('SUM(orders.amount) FILTER (WHERE orders.amount > 0)'));
    expect(result.findings[0]).toMatchObject({ severity: 'breaking', evidence: { portableFormRuns: false } });
  });

  it.each([
    ['column_missing', 'SUM(orders.discount)', { missing: ['orders.discount'] }],
    ['no_join_path', 'SUM(orders.amount) / COUNT(DISTINCT sales_regions.region_code)', {}],
  ])('raises %s without a warehouse call', async (reason, expression, more) => {
    const input = withMetrics(expression);
    if (reason === 'no_join_path') input.model.semantic_model[0].relationships = [];
    const client = fakeClient();
    const result = await metrics(client, input);
    expect(lines(result.findings)).toEqual(['metric_dry_run_failed breaking m1']);
    expect(result.findings[0].evidence).toMatchObject({ reason, ...more });
    expect(client.validateQuery).not.toHaveBeenCalled();
  });

  it.each([
    ['parse_error', 'SUM(orders.amount'],
    ['no_expression', '   '],
  ])('is inconclusive for %s', async (reason, expression) => {
    const client = fakeClient();
    const result = await metrics(client, withMetrics(expression));
    expect(lines(result.findings)).toEqual(['metric_dry_run_inconclusive inconclusive m1']);
    expect(result.findings[0].evidence).toEqual({ reason });
    expect(client.validateQuery).not.toHaveBeenCalled();
  });

  it.each([
    ['permission_denied', engineError(`permission denied for ${SECRET}`, '42501')],
    ['timeout', engineError('canceling statement due to statement timeout', '57014')],
    ['warehouse_unavailable', engineError('out of memory', '53200')],
    ['connection_failed', engineError('terminating connection', '57P01')],
  ])('is inconclusive for %s', async (reason, error) => {
    const result = await metrics(refusing(error), withMetrics('SUM(orders.amount)'));
    expect(lines(result.findings)).toEqual(['metric_dry_run_inconclusive inconclusive m1']);
    expect(result.findings[0].evidence).toEqual({ reason, engineCode: error.code });
    expect(result.layer).toMatchObject({ status: 'inconclusive', checked: 0 });
  });

  it('is inconclusive, never failed, when the warehouse cannot be reached', async () => {
    const client = fakeClient({ validateQuery: async () => Promise.reject(engineError('', 'ECONNREFUSED')) });
    const result = await metrics(client, withMetrics('SUM(orders.amount)'));
    expect(lines(result.findings)).toEqual(['metric_dry_run_inconclusive inconclusive m1']);
    expect(result.findings[0].evidence).toEqual({ reason: 'connection_failed' });
  });

  it('skips known failures and counts the ones over the cap', async () => {
    const input = withMetrics('SUM(orders.amount)', 'AVG(orders.amount)', 'MIN(orders.amount)');
    const client = fakeClient();
    const result = await metrics(client, input, 1, new Set(['m1']));
    expect(result.notChecked).toEqual({ over_limit: 1 });
    expect(client.validateQuery).toHaveBeenCalledTimes(1);
  });
});

// ─── Verified query dry runs ──────────────────────────────────────────────────

async function queries(client: ReturnType<typeof fakeClient>, input = doctorFixture(), known = new Set<string>(), max = 50) {
  const before = hash(input.verifiedQueries);
  const ctx = examination(client);
  const result = await runVerifiedQueryDryRuns(ctx, { queries: input.verifiedQueries, index: indexOf(input), known, max });
  ctx.gate.close();
  expect(hash(input.verifiedQueries)).toBe(before);
  expectClean(result);
  return result;
}

const ids = Object.values(VERIFIED_QUERY_IDS);

describe('runVerifiedQueryDryRuns', () => {
  it('raises nothing for queries that pass, and never executes them', async () => {
    const client = fakeClient();
    const result = await queries(client);
    expect(result.layer).toEqual({ layer: 'verified_queries', status: 'ok', checked: 2 });
    expect(client.executeQuery).not.toHaveBeenCalled();
  });

  it('raises breaking by id for a query the warehouse refuses', async () => {
    const result = await queries(refusing(columnGone));
    expect(lines(result.findings)).toEqual(ids.map((id) => `verified_query_dry_run_failed breaking ${id}`));
    expect(result.findings[0].evidence).toEqual({ reason: 'query_failed', engineCode: '42703' });
  });

  it('raises breaking for a statement that is not read-only, without sending it', async () => {
    const input = doctorFixture((i) => (i.verifiedQueries = [{ id: 'q1', status: 'active', sql: `DELETE FROM crm.customers WHERE name = '${SECRET}'` }]));
    const client = fakeClient();
    const result = await queries(client, input);
    expect(result.findings[0]).toMatchObject({ severity: 'breaking', evidence: { reason: 'read_only_violation' } });
    expect(client.validateQuery).not.toHaveBeenCalled();
  });

  it.each([
    ['permission_denied', engineError(`permission denied ${SECRET}`, '42501')],
    ['timeout', engineError('canceling statement', '57014')],
  ])('is inconclusive for %s', async (reason, error) => {
    const result = await queries(refusing(error));
    expect(result.findings.map((f) => f.code)).toEqual(Array(2).fill('verified_query_dry_run_inconclusive'));
    expect(result.findings[0].evidence.reason).toBe(reason);
  });

  it('is inconclusive when the engine skips the dry run', async () => {
    const client = fakeClient({ validateQuery: async () => ({ data: { ok: true, skipped: true }, timings }) });
    const result = await queries(client);
    expect(result.findings[0]).toMatchObject({ severity: 'inconclusive', evidence: { reason: 'dry_run_skipped' } });
  });

  it('is inconclusive when the dry run throws', async () => {
    const client = fakeClient({ validateQuery: async () => Promise.reject(new Error(`boom ${SECRET}`)) });
    const result = await queries(client);
    expect(result.findings.map((f) => f.severity)).toEqual(['inconclusive', 'inconclusive']);
  });

  it('runs active queries only, leaves out known ones and counts the cap', async () => {
    const input = doctorFixture((i) => {
      i.verifiedQueries.push({ id: 'off', status: 'disabled', sql: 'SELECT 1' }, { id: 'third', status: 'active', sql: 'SELECT 1' });
    });
    const client = fakeClient();
    const result = await queries(client, input, new Set([ids[0]]), 1);
    expect(client.validateQuery).toHaveBeenCalledTimes(1);
    expect(result.notChecked).toEqual({ over_limit: 1 });
  });

});
