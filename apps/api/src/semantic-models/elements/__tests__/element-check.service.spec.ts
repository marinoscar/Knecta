import { HttpException, Logger } from '@nestjs/common';
import { knectaValue, setKnectaValues } from '../../agent/osi/knecta-extensions';
import { inMemoryProofRunner, Rows } from '../../agent/__tests__/helpers/in-memory-proof-runner';
import { checkElementSchema } from '../../dto/elements.dto';
import { SourceChoiceService } from '../../sources/source-choice';
import { ElementCheckService } from '../element-check.service';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { createFakePrisma } from './fake-prisma';
import { authoringDocument, returnsDataset, returnsToOrders, typed } from './authoring-fixtures';
import { expr } from './fixtures';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';

const ROWS: Rows = {
  customers: ['c1', 'c2', 'c3', 'c4', 'c5'].map((id, i) => ({ customer_id: id, name: `Name ${i}`, region: 'North' })),
  orders: [
    { order_id: 'o1', customer_id: 'c1', amount: 10 },
    { order_id: 'o2', customer_id: 'c1', amount: 12 },
    { order_id: 'o3', customer_id: 'c2', amount: 5 },
    { order_id: 'o4', customer_id: 'c3', amount: 7 },
    { order_id: 'o5', customer_id: 'zz', amount: 1 },
  ],
  returns: [
    { return_id: 'r1', order_id: 'o1', reason: 'x' },
    { return_id: 'r2', order_id: 'o2', reason: 'y' },
  ],
  notes: [],
};

const columns = (...names: string[]) => names.map((name) => ({ name, dataType: 'text' }));
const CATALOG: Record<string, { name: string; dataType: string }[]> = {
  customers: columns('customer_id', 'name', 'region'),
  orders: columns('order_id', 'customer_id', 'amount', 'order_date', 'total'),
  notes: columns('note_id', 'body'),
  returns: columns('return_id', 'order_id', 'reason'),
};

/** A warehouse in memory; every method that would reach it is a jest mock. */
function warehouse() {
  const runner = inMemoryProofRunner(ROWS);
  const timings = { elapsedMs: 1, connectMs: 0, reused: true };
  return {
    supportsCatalog: jest.fn(async () => true),
    listTables: jest.fn(async () => ({ data: Object.keys(CATALOG).map((name) => ({ name })) })),
    listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({ data: CATALOG[table] ?? [] })),
    listTableAccess: jest.fn(async (): Promise<unknown[] | null> => []),
    runRelationshipProof: jest.fn(runner.runRelationshipProof.bind(runner)),
    validateQuery: jest.fn(async () => ({ data: { ok: true }, timings })),
    executeQuery: jest.fn(async () => ({ data: { columns: [], rows: [[3]], rowCount: 1 }, timings })),
  };
}

async function setup(opts: { dryRun?: boolean } = {}) {
  const prisma: any = createFakePrisma();
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: authoringDocument(), modelVersion: 1, connectionId: 'conn-1', databaseName: 'db', sources: [{ key: 'main', connectionId: 'conn-1', databaseName: 'db', connection: { name: 'Main', dbType: 'postgresql' } }] },
  });
  await new SemanticModelElementsService(prisma).ensureRows(model.id);
  const discovery = warehouse();
  const settings: any = { getSettings: async () => ({ semanticModel: { metrics: { dryRun: { enabled: opts.dryRun ?? true } } } }) };
  const service = new ElementCheckService(prisma, discovery as any, settings, new SourceChoiceService(prisma, {} as never));
  const id = model.id as string;
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  const def = () => prisma.models[0].model.semantic_model[0];
  const check = (body: unknown, version?: number) => service.check(id, checkElementSchema.parse(body), version, asAdmin(USER));
  /** Model and element rows: what a check must leave as it was. */
  const snapshot = () => JSON.stringify([prisma.models, prisma.elements]);
  const statements = () => Object.values(discovery).reduce((n, fn) => n + fn.mock.calls.length, 0);
  return { prisma, service, discovery, id, row, def, check, snapshot, statements };
}

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

const metric = (expression: string, name = 'm') => ({ kind: 'metric', fragment: { name, expression: expr(expression) } });

/** The unsaved dataset as `from-table` gives it for another connection: it names its source. */
const inSource = (key: string, extra: Record<string, unknown> = {}) => {
  const d = returnsDataset(extra);
  setKnectaValues(d, { source_key: key });
  return d;
};

describe('ElementCheckService (#620)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const l of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, l).mockImplementation(((m: any) => void logs.push(String(m))) as any);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('runs no statement when the fragment is invalid or run is false', async () => {
    const t = await setup();
    for (const body of [
      { kind: 'dataset', fragment: returnsDataset({ bogus: 1 }) },
      { kind: 'field', dataset: 'orders', fragment: {} },
      { kind: 'relationship', fragment: returnsToOrders() },
      { kind: 'metric', fragment: {} },
    ]) {
      expect(await t.check(body)).toMatchObject({ valid: false, check: null, warnings: [] });
    }
    for (const body of [
      { kind: 'dataset', fragment: returnsDataset() },
      { kind: 'field', dataset: 'orders', fragment: typed('total') },
      { kind: 'relationship', fragment: returnsToOrders(), datasetFragment: returnsDataset() },
      metric('SUM(orders.amount)'),
    ]) {
      expect(await t.check({ ...body, run: false })).toMatchObject({ valid: true, check: null });
    }
    expect(t.statements()).toBe(0);
  });

  it('answers problems with pointers inside the fragment', async () => {
    const t = await setup();
    const r = await t.check({ kind: 'relationship', fragment: returnsToOrders() });
    expect(r.problems.map((p) => p.pointer)).toContain('/from');
    expect(r.documentProblems).toEqual([]);
  });

  it('dataset: passed, a missing column, a missing table and an unreadable catalog', async () => {
    const t = await setup();
    const dataset = async (extra: Record<string, unknown> = {}) => (await t.check({ kind: 'dataset', fragment: returnsDataset(extra) })).check;
    expect(await dataset()).toEqual({ status: 'passed', reasonCode: null, evidence: { fields: 3, computedFields: 0, tableColumns: 3 } });
    expect(await dataset({ fields: [typed('return_id'), typed('nope')] })).toMatchObject({
      status: 'failed',
      reasonCode: 'COLUMN_NOT_FOUND',
      evidence: { missingColumns: ['nope'] },
    });
    expect(await dataset({ source: 'db.public.gone' })).toMatchObject({ status: 'failed', reasonCode: 'SOURCE_NOT_FOUND' });
    // The table may be hidden from this login, where the engine can tell
    t.discovery.listTableAccess.mockResolvedValueOnce([{}]);
    expect(await dataset({ source: 'db.public.gone' })).toMatchObject({ status: 'inconclusive', reasonCode: 'permission_denied' });
    t.discovery.listTables.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    expect(await dataset()).toMatchObject({ status: 'inconclusive', reasonCode: 'discovery_failed' });
    t.discovery.listColumns.mockRejectedValueOnce(new Error('permission denied for table returns'));
    expect(await dataset()).toMatchObject({ status: 'inconclusive', reasonCode: 'permission_denied' });
    t.discovery.listColumns.mockResolvedValueOnce({ data: [] });
    expect(await dataset()).toMatchObject({ status: 'inconclusive', reasonCode: 'permission_denied' });
    t.discovery.supportsCatalog.mockResolvedValueOnce(false);
    expect(await dataset()).toMatchObject({ status: 'inconclusive', reasonCode: 'unsupported_engine' });
  });

  it('field: the column and its catalog type; a computed field is not checked', async () => {
    const t = await setup();
    const field = async (name: string, expression = name) =>
      (await t.check({ kind: 'field', dataset: 'orders', fragment: typed(name, 'numeric', expression) })).check;
    expect(await field('total')).toEqual({ status: 'passed', reasonCode: null, evidence: { column: 'total', dataType: 'text' } });
    expect(await field('gone')).toMatchObject({ status: 'failed', reasonCode: 'COLUMN_NOT_FOUND', evidence: { missingColumns: ['gone'] } });
    const before = t.statements();
    expect(await field('double', 'total * 2')).toMatchObject({ status: 'not_checked', reasonCode: 'computed_field' });
    expect(t.statements()).toBe(before);
  });

  it('relationship: passed with an unsaved dataset, failed, inconclusive, and rows without a match', async () => {
    const t = await setup();
    const passed = await t.check({ kind: 'relationship', fragment: returnsToOrders(), datasetFragment: returnsDataset() });
    expect(passed.check).toMatchObject({ status: 'passed', reasonCode: null });
    expect(passed.check!.evidence).not.toHaveProperty('recheckedAt');
    expect(passed.warnings).toEqual([]);

    const stored = await t.check({ kind: 'relationship', fragment: t.def().relationships[0], elementId: t.row('relationship', 'orders_to_customers').id });
    expect(stored.check).toMatchObject({ status: 'passed' });
    expect(stored.warnings).toEqual([{ code: 'rows_without_match', count: 1, message: '1 rows without a match' }]);

    const failed = await t.check({
      kind: 'relationship',
      fragment: { ...returnsToOrders('bad'), from: 'orders', to: 'customers', from_columns: ['order_id'], to_columns: ['customer_id'] },
    });
    expect(failed.check).toMatchObject({ status: 'failed', reasonCode: 'join_empty' });
    expect(failed.warnings).toEqual([]);

    const calls = t.discovery.runRelationshipProof.mock.calls.length;
    const inconclusive = await t.check({ kind: 'relationship', fragment: returnsToOrders(), datasetFragment: returnsDataset({ source: 'db.public.gone' }) });
    expect(inconclusive.check).toMatchObject({ status: 'inconclusive', reasonCode: 'SOURCE_NOT_FOUND', evidence: { dataset: 'returns' } });
    expect(t.discovery.runRelationshipProof.mock.calls.length).toBe(calls);
  });

  describe('relationship with an unsaved dataset of another connection (#647)', () => {
    const LAKE = '00000000-0000-4000-8000-0000000000aa';
    const candidate = (datasetFragment: unknown, extra: Record<string, unknown> = {}) => ({
      kind: 'relationship',
      fragment: returnsToOrders(),
      datasetFragment,
      ...extra,
    });
    /** Both connections have `public.returns`; only the model's own one is a source of it. */
    async function withLake() {
      const t = await setup();
      t.prisma.dataConnection = { findMany: jest.fn(async () => [{ id: LAKE, name: 'Lake', dbType: 's3' }]) };
      const assertNewSources = jest.fn(async () => undefined);
      const readKeys = jest.fn(async (..._at: unknown[]) => Promise.reject(new Error('timeout')));
      const settings: any = { getSettings: async () => ({}) };
      const discovery = Object.assign(t.discovery, { readKeys });
      const service = new ElementCheckService(t.prisma, discovery as any, settings, new SourceChoiceService(t.prisma, { connectionsToUse: async () => [], assertNewSources } as never));
      const check = (body: unknown) => service.check(t.id, checkElementSchema.parse(body), undefined, asAdmin(USER));
      return { ...t, check, readKeys, assertNewSources };
    }

    it('datasetSource names a connection the model does not have: read there, proven across sources, nothing stored', async () => {
      const t = await withLake();
      const before = t.snapshot();
      const r = await t.check(candidate(returnsDataset({ source: 'lake.public.returns' }), { datasetSource: { connectionId: LAKE, database: 'lake' } }));
      expect(r).toMatchObject({ valid: true, check: { status: 'inconclusive', evidence: { kind: 'cross_source' } } });
      expect(t.assertNewSources).toHaveBeenCalledWith([LAKE], asAdmin(USER));
      expect(t.discovery.listTables.mock.calls).toEqual([[LAKE, 'lake', 'public']]);
      // The proof samples the keys of `returns` first; no statement joins it on the connection of the model
      expect(t.readKeys.mock.calls[0].slice(0, 2)).toEqual([LAKE, 'lake']);
      expect(t.discovery.runRelationshipProof).not.toHaveBeenCalled();
      expect(t.snapshot()).toBe(before);
    });

    it('datasetSource wins over the key the fragment states', async () => {
      const t = await withLake();
      expect((await t.check(candidate(inSource('lake'), { datasetSource: { sourceKey: 'main' } }))).check).toMatchObject({ status: 'passed' });
      expect(new Set(t.discovery.runRelationshipProof.mock.calls.map(([c]) => c))).toEqual(new Set(['conn-1']));
      expect(await refusal(t.check(candidate(returnsDataset(), { datasetSource: { sourceKey: 'lake' } })))).toMatchObject({ status: 400, code: 'UNKNOWN_SOURCE' });
    });

    it('422 SOURCE_REQUIRED for a stated key the model does not have, before any statement', async () => {
      const t = await withLake();
      expect(await refusal(t.check(candidate(inSource('lake'))))).toMatchObject({ status: 422, code: 'SOURCE_REQUIRED', details: { dataset: 'returns' } });
      expect(t.statements()).toBe(0);
      expect(t.prisma.audits).toEqual([]);
    });

    it('a model with one source: no key, or its own, is that source', async () => {
      const t = await withLake();
      for (const fragment of [returnsDataset(), inSource('main')]) {
        expect((await t.check(candidate(fragment))).check).toMatchObject({ status: 'passed' });
      }
      expect(new Set(t.discovery.runRelationshipProof.mock.calls.map(([c]) => c))).toEqual(new Set(['conn-1']));
      expect(t.readKeys).not.toHaveBeenCalled();
    });

    it('datasetSource needs an unsaved dataset', () => {
      const ok = (body: object) => checkElementSchema.safeParse({ datasetSource: { sourceKey: 'main' }, ...body }).success;
      const elementId = LAKE;
      expect(ok(candidate(returnsDataset()))).toBe(true);
      expect(ok(candidate(returnsDataset(), { elementId }))).toBe(true);
      expect(ok({ kind: 'dataset', fragment: returnsDataset() })).toBe(true);
      expect(ok(candidate(null))).toBe(false);
      expect(ok({ kind: 'relationship', fragment: returnsToOrders() })).toBe(false);
      expect(ok({ kind: 'dataset', fragment: returnsDataset(), elementId })).toBe(false);
      expect(ok(metric('COUNT(*)'))).toBe(false);
    });
  });

  it('metric: the dry run; a plain aggregate is a warning, not a failure', async () => {
    const t = await setup();
    const sum = await t.check(metric('SUM(orders.amount)', 'net'));
    // total_revenue has the same formula
    expect(sum.check).toMatchObject({ status: 'failed', reasonCode: 'duplicate' });

    const plain = await t.check(metric('MAX(orders.amount)'));
    expect(plain).toMatchObject({
      valid: true,
      warnings: [{ code: 'plain_aggregate' }],
      check: { status: 'passed', reasonCode: null, evidence: { checks: { not_plain_aggregate: 'warning', dry_run: 'passed' }, warnings: ['plain_aggregate'] } },
    });
    expect(plain.check!.evidence).not.toHaveProperty('recheckedAt');
    expect(t.discovery.validateQuery).toHaveBeenCalled();

    const key = await t.check(metric('SUM(orders.order_id) + 1'));
    expect(key.check).toMatchObject({ status: 'failed', reasonCode: 'aggregates_key' });
    expect(key.warnings).toEqual([]);
  });

  it('metric: the stored metric is not its own duplicate; a disabled dry run is inconclusive', async () => {
    const t = await setup();
    const body = { ...metric('SUM(orders.amount) / COUNT(DISTINCT orders.order_id)', 'avg_order'), elementId: t.row('metric', 'avg_order').id };
    expect((await t.check(body)).check).toMatchObject({ status: 'passed' });

    const off = await setup({ dryRun: false });
    expect((await off.check(metric('MAX(orders.amount)'))).check).toMatchObject({ status: 'inconclusive' });
    expect(off.discovery.executeQuery).not.toHaveBeenCalled();
    expect(off.discovery.validateQuery).not.toHaveBeenCalled();
  });

  it('writes only the audit row, with ids, kind and outcome', async () => {
    const t = await setup();
    const before = t.snapshot();
    const secret = 'SECRET-TEXT';
    await t.check({ kind: 'metric', fragment: { name: 'm', description: secret, expression: expr(`SUM(CASE WHEN orders.customer_id = '${secret}' THEN 1 ELSE 0 END)`) } });
    await t.check({ kind: 'dataset', fragment: returnsDataset({ description: secret }) });
    await t.check({ kind: 'metric', fragment: { name: secret, bogus: secret } });
    expect(t.snapshot()).toBe(before);
    expect(t.prisma.audits).toHaveLength(3);
    expect(t.prisma.audits[0]).toMatchObject({
      action: 'semantic_model.candidate_checked',
      actorUserId: USER,
      meta: { semanticModelId: t.id, elementId: null, kind: 'metric', valid: true, checkStatus: 'passed', reasonCode: null },
    });
    expect(Object.keys(t.prisma.audits[0].meta).sort()).toEqual(['checkStatus', 'elementId', 'kind', 'reasonCode', 'semanticModelId', 'valid']);
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify([t.prisma.audits, logs])).not.toMatch(/SECRET|SUM\(/);
  });

  it('does not change the model when a fragment claims a check result', async () => {
    const t = await setup();
    const before = t.snapshot();
    const fragment = returnsToOrders('r', { ai_context: { check_status: 'passed' } });
    const r = await t.check({ kind: 'relationship', fragment, datasetFragment: returnsDataset(), run: false });
    expect(r.valid).toBe(true);
    expect(knectaValue(t.def().relationships[0], 'check_status')).toBeUndefined();
    expect(t.snapshot()).toBe(before);
  });

  it('refuses with the code of each case', async () => {
    const t = await setup();
    expect(await refusal(t.check(metric('MAX(orders.amount)'), 9))).toMatchObject({ status: 409, code: 'MODEL_VERSION_STALE' });
    expect((await t.check({ ...metric('MAX(orders.amount)'), run: false }, 1)).valid).toBe(true);
    expect(await refusal(t.check({ kind: 'field', dataset: 'nope', fragment: typed('x') }))).toMatchObject({ status: 404, code: 'DATASET_NOT_FOUND' });
    const missing = '00000000-0000-4000-8000-000000000009';
    expect(await refusal(t.check({ ...metric('COUNT(*)'), elementId: missing }))).toMatchObject({ status: 404, code: 'ELEMENT_NOT_FOUND' });
    // An element of another kind is not this element
    expect(await refusal(t.check({ ...metric('COUNT(*)'), elementId: t.row('dataset', 'orders').id }))).toMatchObject({ status: 404 });
    Object.assign(t.row('metric', 'order_count'), { inModel: false });
    expect(await refusal(t.check({ ...metric('COUNT(*)'), elementId: t.row('metric', 'order_count').id }))).toMatchObject({ status: 409, code: 'ELEMENT_NOT_IN_MODEL' });
  });

  it('429 after 30 checks a minute, per user', async () => {
    const t = await setup();
    const body = checkElementSchema.parse({ ...metric('MAX(orders.amount)'), run: false });
    for (let i = 0; i < 30; i++) await t.service.check(t.id, body, undefined, asAdmin(USER));
    expect(await refusal(t.service.check(t.id, body, undefined, asAdmin(USER)))).toMatchObject({
      status: 429,
      code: 'TOO_MANY_REQUESTS',
      details: { retryAfterSeconds: expect.any(Number) },
    });
    await t.service.check(t.id, body, undefined, asAdmin('someone-else'));
    expect(t.prisma.audits).toHaveLength(31);
  });
});

describe('ElementCheckService: the checks that count rows (#1345)', () => {
  beforeEach(() => {
    for (const l of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, l).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const formula = "COUNT(CASE WHEN orders.customer_id = 'ZZ-SECRET' THEN customers.name END)";

  it('metric: counts the filter values and the rows the joins repeat, without keeping a value', async () => {
    const t = await setup();
    const timings = { elapsedMs: 1, connectMs: 0, reused: true };
    t.discovery.executeQuery.mockImplementation((async (_c: string, sql: string) => {
      const rows = sql.includes('AS value_1') ? [[0]] : sql.includes('AS joined_1') ? [[9, 3]] : [[3]];
      return { data: { columns: [], rows, rowCount: 1 }, timings };
    }) as never);
    const result: any = await t.check(metric(formula, 'm'));
    expect(result.check).toMatchObject({
      status: 'failed',
      reasonCode: 'fan_out',
      evidence: {
        checks: { fan_out: 'failed', filter_values: 'inconclusive' },
        fanOut: { joinedRows: 9, measuredRows: 3 },
        filterValues: { unknown: 1, fields: ['orders.customer_id'] },
      },
    });
    expect(JSON.stringify([result.check, t.prisma.audits])).not.toContain('ZZ-SECRET');
  });
});
