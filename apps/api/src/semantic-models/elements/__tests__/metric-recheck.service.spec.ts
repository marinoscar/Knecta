import { HttpException, Logger } from '@nestjs/common';
import { MetricRecheckService } from '../metric-recheck.service';
import { RelationshipRecheckService } from '../relationship-recheck.service';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { syncElements } from '../element-sync';
import { createFakePrisma } from './fake-prisma';
import { expr, shopModel } from './fixtures';
import { RelationshipRecheckController } from '../relationship-recheck.controller';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';
const FILTERED = "COUNT(DISTINCT orders.order_id) FILTER (WHERE orders.customer_id = 'SECRET')";
const PORTABLE = "COUNT(DISTINCT CASE WHEN orders.customer_id = 'SECRET' THEN orders.order_id END)";

/** A warehouse without FILTER, like Snowflake. */
async function setup(opts: { refuse?: (sql: string) => string | null; dryRun?: boolean } = {}) {
  const refuse = opts.refuse ?? ((sql: string) => (/filter/i.test(sql) ? "syntax error near 'SECRET'" : null));
  const doc = shopModel();
  doc.semantic_model[0].metrics.push({ name: 'secret_orders', expression: expr(FILTERED) });
  const prisma: any = createFakePrisma();
  prisma.dataConnection = { findUnique: jest.fn(async () => ({ dbType: 'snowflake' })) };
  const model = await prisma.semanticModel.create({ data: { name: 'shop', model: doc, modelVersion: 1, connectionId: 'c', databaseName: 'db' } });
  const elements = new SemanticModelElementsService(prisma);
  await elements.ensureRows(model.id);
  const discovery: any = {
    validateQuery: jest.fn(async (_c: string, sql: string) => {
      const error = refuse(sql);
      return { data: error ? { ok: false, error } : { ok: true }, timings: { elapsedMs: 1, connectMs: 0, reused: true } };
    }),
    executeQuery: jest.fn(async () => ({ data: { columns: [], rows: [[3]], rowCount: 1 }, timings: { elapsedMs: 1, connectMs: 0, reused: true } })),
  };
  const settings: any = { getSettings: async () => ({ semanticModel: { metrics: { dryRun: { enabled: opts.dryRun ?? true } } } }) };
  const service = new MetricRecheckService(prisma, discovery, settings);
  const row = (key: string) => prisma.elements.find((e: any) => e.kind === 'metric' && e.key === key);
  const fail = (key: string) => Object.assign(row(key), { checkStatus: 'failed', reasonCode: 'dry_run_failed', evidence: {} });
  const formula = (key: string) => prisma.models[0].model.semantic_model[0].metrics.find((m: any) => m.name === key)?.expression.dialects[0].expression;
  return { prisma, elements, service, discovery, row, fail, formula, id: model.id as string };
}

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

describe('metrics that do not run on the warehouse (#563)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const l of ['log', 'warn'] as const) jest.spyOn(Logger.prototype, l).mockImplementation(((m: any) => void logs.push(String(m))) as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it('check again stores the portable formula that passed and keeps the decision', async () => {
    const t = await setup();
    t.fail('secret_orders').reviewStatus = 'accepted';
    const r = await t.service.recheck(t.id, t.row('secret_orders').id, 1, asAdmin(USER));
    expect(r).toMatchObject({ modelVersion: 2, element: { checkStatus: 'passed', reasonCode: null, reviewStatus: 'accepted', summary: { expression: PORTABLE }, evidence: { repaired: true } } });
    expect(t.formula('secret_orders')).toBe(PORTABLE);
    expect(t.prisma.audits[0].action).toBe('semantic_model.metric_rechecked');
    expect(JSON.stringify([t.prisma.audits, r.element.evidence, logs])).not.toMatch(/SECRET|COUNT\(|syntax/);
  });

  it('a rejected proposal is fixed in place and can then be accepted', async () => {
    const t = await setup();
    await t.elements.review(t.id, t.row('secret_orders').id, 'rejected', 1, USER);
    const id = t.fail('secret_orders').id;
    for (const status of ['accepted', 'needs_review'] as const) {
      expect(await refusal(t.elements.review(t.id, id, status, 2, USER))).toMatchObject({ status: 409, code: 'METRIC_DOES_NOT_RUN', details: { keys: ['secret_orders'] } });
    }
    await t.service.recheck(t.id, id, 2, asAdmin(USER));
    expect(t.row('secret_orders')).toMatchObject({ reviewStatus: 'rejected', inModel: false, checkStatus: 'passed' });
    await t.elements.review(t.id, id, 'accepted', 3, USER);
    expect(t.formula('secret_orders')).toBe(PORTABLE);
  });

  it('a recorded failure is lifted only by a dry run that ran', async () => {
    const off = await setup({ dryRun: false });
    off.fail('secret_orders');
    const r = await off.service.recheck(off.id, off.row('secret_orders').id, 1, asAdmin(USER));
    expect(r.element).toMatchObject({ checkStatus: 'failed', reasonCode: 'dry_run_failed', evidence: { dryRun: { reason: 'dry_run_disabled' }, earlierDryRunFailed: true } });
    expect(off.formula('secret_orders')).toBe(FILTERED);

    const refused = await setup({ refuse: () => 'no such SECRET function' });
    const f = await refused.service.recheck(refused.id, refused.row('order_count').id, 1, asAdmin(USER));
    expect(f.element).toMatchObject({ checkStatus: 'failed', reasonCode: 'dry_run_failed', reviewStatus: 'needs_review', inModel: true });
    expect(JSON.stringify([refused.prisma.audits, f.element.evidence, logs])).not.toMatch(/SECRET/);
  });

  it('bulk accept leaves it out by filter, refuses it by id, and reject still works', async () => {
    const t = await setup();
    const id = t.fail('secret_orders').id;
    const ids = [id, t.row('order_count').id];
    const byFilter = { action: 'accept', kind: ['metric'], filter: {}, includeFailedChecks: true, dryRun: true } as any;
    expect(await t.elements.bulk(t.id, byFilter, 1, asAdmin(USER))).toMatchObject({ counts: { metric: 3 }, excluded: { failedChecks: 1 } });
    for (const dryRun of [true, false]) {
      expect(await refusal(t.elements.bulk(t.id, { action: 'accept', ids, dryRun } as any, 1, asAdmin(USER)))).toMatchObject({ code: 'METRIC_DOES_NOT_RUN' });
    }
    expect(t.row('order_count').reviewStatus).toBe('needs_review');
    await t.elements.review(t.id, id, 'rejected', 1, USER);
    expect(t.row('secret_orders').inModel).toBe(false);
  });

  it('an edited formula reads not_checked; an edited description keeps the check', async () => {
    const t = await setup();
    t.fail('secret_orders');
    t.fail('order_count');
    const before = t.prisma.models[0].model;
    const next = JSON.parse(JSON.stringify(before));
    const byName = (n: string) => next.semantic_model[0].metrics.find((m: any) => m.name === n);
    byName('secret_orders').expression = expr(PORTABLE);
    byName('order_count').description = 'Orders';
    await syncElements(t.prisma, t.id, before, next, { origin: 'user', markEdits: true });
    expect(t.row('secret_orders')).toMatchObject({ checkStatus: 'not_checked', reasonCode: null });
    expect(t.row('order_count')).toMatchObject({ checkStatus: 'failed', reasonCode: 'dry_run_failed' });
  });
});

describe('the accept paths of a metric (#563)', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('refuses a single accept of one that is in the model, and writes nothing', async () => {
    const t = await setup();
    const id = t.fail('secret_orders').id;
    expect(await refusal(t.elements.review(t.id, id, 'accepted', 1, USER))).toMatchObject({ status: 409, code: 'METRIC_DOES_NOT_RUN' });
    expect(t.row('secret_orders')).toMatchObject({ reviewStatus: 'needs_review', inModel: true });
    expect(t.prisma.models[0].modelVersion).toBe(1);
  });

  it('a filtered bulk accept with includeFailedChecks writes the others and counts it', async () => {
    const t = await setup();
    t.fail('secret_orders');
    Object.assign(t.row('order_count'), { checkStatus: 'failed', reasonCode: 'returns_null' });
    const r: any = await t.elements.bulk(t.id, { action: 'accept', kind: ['metric'], filter: {}, includeFailedChecks: true } as any, 1, asAdmin(USER));
    expect(r).toMatchObject({ counts: { metric: 3 }, excluded: { failedChecks: 1 } });
    expect(r.keys).toContain('order_count');
    expect(r.keys).not.toContain('secret_orders');
    expect(t.row('secret_orders').reviewStatus).toBe('needs_review');
    expect(t.row('order_count').reviewStatus).toBe('accepted');
  });

  it('a metric that returns NULL can still be accepted, one by one', async () => {
    const t = await setup();
    Object.assign(t.row('order_count'), { checkStatus: 'failed', reasonCode: 'returns_null' });
    await t.elements.review(t.id, t.row('order_count').id, 'accepted', 1, USER);
    expect(t.row('order_count').reviewStatus).toBe('accepted');
  });

  it('can be accepted after a passing check, with the CASE formula in the document', async () => {
    const t = await setup();
    const id = t.fail('secret_orders').id;
    await t.service.recheck(t.id, id, 1, asAdmin(USER));
    await t.elements.review(t.id, id, 'accepted', 2, USER);
    expect(t.row('secret_orders')).toMatchObject({ reviewStatus: 'accepted', inModel: true, checkStatus: 'passed' });
    expect(t.formula('secret_orders')).toBe(PORTABLE);
  });
});

describe('check again: what it refuses and what it keeps (#563)', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('a timeout is inconclusive and does not lift dry_run_failed', async () => {
    const t = await setup({ refuse: () => 'statement timeout' });
    const id = t.fail('secret_orders').id;
    const r = await t.service.recheck(t.id, id, 1, asAdmin(USER));
    expect(r.element).toMatchObject({ checkStatus: 'failed', reasonCode: 'dry_run_failed', evidence: { earlierDryRunFailed: true, dryRun: { outcome: 'inconclusive' } } });
    expect(t.formula('secret_orders')).toBe(FILTERED);
    expect(await refusal(t.elements.review(t.id, id, 'accepted', 2, USER))).toMatchObject({ code: 'METRIC_DOES_NOT_RUN' });
  });

  it('needs the current model version', async () => {
    const t = await setup();
    const id = t.row('secret_orders').id;
    expect(await refusal(t.service.recheck(t.id, id, undefined, asAdmin(USER)))).toMatchObject({ status: 428 });
    expect(await refusal(t.service.recheck(t.id, id, 7, asAdmin(USER)))).toMatchObject({ status: 409, code: 'MODEL_VERSION_STALE' });
    expect(t.discovery.validateQuery).not.toHaveBeenCalled();
    expect(t.prisma.audits).toHaveLength(0);
  });

  it('a dataset or a field is 400 through the route', async () => {
    const t = await setup();
    const relationships = new RelationshipRecheckService(t.prisma, {} as any, {} as any);
    const controller = new RelationshipRecheckController(relationships, t.service);
    for (const kind of ['dataset', 'field']) {
      const row = t.prisma.elements.find((e: any) => e.kind === kind);
      expect(await refusal(controller.recheck(t.id, row.id, '1', asAdmin(USER) as never))).toMatchObject({ status: 400, code: 'NOT_A_RELATIONSHIP' });
    }
    expect(t.prisma.models[0].modelVersion).toBe(1);
  });
});

describe('Check again of a plain aggregate (#620)', () => {
  it.each([
    ['a metric a person wrote', { origin: 'user' }, 'passed'],
    ['a generated metric a person edited', { editedByUser: true }, 'passed'],
    ['a generated metric', {}, 'failed'],
  ])('%s: %s', async (_name, patch, expected) => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const t = await setup();
    Object.assign(t.row('total_revenue'), patch);
    // MAX: a plain aggregate that no other rule objects to (the fixture's columns are text)
    t.prisma.models[0].model.semantic_model[0].metrics[0].expression = expr('MAX(orders.amount)');
    const r = await t.service.recheck(t.id, t.row('total_revenue').id, 1, asAdmin(USER));
    expect(r.element.checkStatus).toBe(expected);
    const evidence = r.element.evidence as any;
    expect(evidence.checks.not_plain_aggregate).toBe(expected === 'passed' ? 'warning' : 'failed');
    jest.restoreAllMocks();
  });
});

describe('a metric checked again counts rows too (#1345)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const formula = "COUNT(CASE WHEN orders.customer_id = 'ZZ-SECRET' THEN customers.name END)";

  it.each([
    ['fails a metric whose joins repeat rows', [9, 3], [2], { checkStatus: 'failed', reasonCode: 'fan_out' }],
    ['tells a filter value the column does not hold', [3, 3], [0], { checkStatus: 'inconclusive', reasonCode: 'filter_value_unknown' }],
    ['passes one with neither', [3, 3], [2], { checkStatus: 'passed', reasonCode: null }],
  ])('%s', async (_name, fanOut, value, expected) => {
    const t = await setup({ refuse: () => null });
    Object.assign(t.prisma.models[0].model.semantic_model[0].metrics.find((m: any) => m.name === 'secret_orders'), { expression: expr(formula) });
    t.discovery.executeQuery.mockImplementation(async (_c: string, sql: string) => ({
      data: { columns: [], rows: [sql.includes('AS value_1') ? value : sql.includes('AS joined_1') ? fanOut : [3]], rowCount: 1 },
      timings: { elapsedMs: 1, connectMs: 0, reused: true },
    }));
    const r: any = await t.service.recheck(t.id, t.row('secret_orders').id, 1, asAdmin(USER));
    expect(r.element).toMatchObject(expected);
    expect(JSON.stringify([r.element.evidence, t.prisma.audits])).not.toContain('ZZ-SECRET');
  });
});
