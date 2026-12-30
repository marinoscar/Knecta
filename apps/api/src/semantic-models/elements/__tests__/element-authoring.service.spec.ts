import { HttpException, Logger } from '@nestjs/common';
import { knectaValue } from '../../agent/osi/knecta-extensions';
import { createElementSchema, replaceElementSchema } from '../../dto/elements.dto';
import { SemanticModelSourcesService } from '../../sources/semantic-model-sources.service';
import { SourceChoiceService } from '../../sources/source-choice';
import { ElementAuthoringService } from '../element-authoring.service';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { createFakePrisma } from './fake-prisma';
import { authoringDocument, returnsDataset, returnsToOrders, typed } from './authoring-fixtures';
import { expr } from './fixtures';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';
const FRESH = {
  origin: 'user',
  reviewStatus: 'needs_review',
  checkStatus: 'not_checked',
  reasonCode: null,
  evidence: {},
  proposal: null,
  inModel: true,
  editedByUser: false,
  decidedAt: null,
  decidedByUserId: null,
  runId: null,
};
const metric = (name = 'aov', expression = 'SUM(orders.amount) / COUNT(*)') => ({ name, expression: expr(expression) });

async function setup() {
  const prisma = createFakePrisma();
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: authoringDocument(), modelVersion: 1, connectionId: 'conn-1', databaseName: 'db' },
  });
  const elements = new SemanticModelElementsService(prisma);
  await elements.ensureRows(model.id);
  // Every stored element was looked at: a change to another element must leave it alone
  for (const e of prisma.elements) Object.assign(e, { reviewStatus: 'accepted', checkStatus: 'passed' });
  const events: any = { emit: jest.fn() };
  const service = new ElementAuthoringService(prisma, elements, new SemanticModelSourcesService(prisma), new SourceChoiceService(prisma, {} as never), events);
  const id = model.id as string;
  const version = () => prisma.models[0].modelVersion as number;
  const def = () => prisma.models[0].model.semantic_model[0];
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  const create = (body: unknown, expected: number | undefined = version()) => service.create(id, createElementSchema.parse(body), expected, asAdmin(USER));
  const put = (kind: string, key: string, fragment: unknown, dryRun = false, expected: number | undefined = version()) =>
    service.replace(id, row(kind, key).id, replaceElementSchema.parse({ fragment, dryRun }), expected, asAdmin(USER));
  const snapshot = () => JSON.stringify([prisma.models, prisma.elements, prisma.audits]);
  const stored = (kind: 'datasets' | 'relationships' | 'metrics', name: string) =>
    JSON.parse(JSON.stringify(def()[kind].find((x: any) => x.name === name)));
  return { prisma, elements, service, events, id, version, def, row, create, put, snapshot, stored };
}

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

describe('ElementAuthoringService.create (#620)', () => {
  it('a field: one row, origin user, to review and not checked', async () => {
    const t = await setup();
    const r = await t.create({ kind: 'field', dataset: 'orders', fragment: { name: 'total', expression: expr('total'), data_type: 'numeric' } });
    expect(r.modelVersion).toBe(2);
    expect(r).not.toHaveProperty('fields');
    expect(r).not.toHaveProperty('relationships');
    expect(r.element).toMatchObject({ kind: 'field', key: 'orders.total' });
    expect(knectaValue(r.element.fragment, 'data_type')).toBe('numeric');
    expect(t.row('field', 'orders.total')).toMatchObject(FRESH);
    expect(t.row('field', 'orders.amount')).toMatchObject({ reviewStatus: 'accepted', checkStatus: 'passed', editedByUser: false });
    expect(t.events.emit).toHaveBeenCalledTimes(1);
  });

  it('a metric and a relationship', async () => {
    const t = await setup();
    const m = await t.create({ kind: 'metric', fragment: { ...metric(), label: 'Average order' } });
    expect(m.element.summary).toMatchObject({ label: 'Average order' });
    expect(t.row('metric', 'aov')).toMatchObject(FRESH);
    await t.create({ kind: 'dataset', fragment: returnsDataset() });
    const r = await t.create({ kind: 'relationship', fragment: returnsToOrders('r', { ai_context: 'Why' }) });
    expect(r.element.fragment).toMatchObject({ ai_context: { instructions: 'Why' } });
    expect(t.row('relationship', 'r')).toMatchObject(FRESH);
    expect(t.version()).toBe(4);
  });

  it('a dataset with two relationships is one write', async () => {
    const t = await setup();
    const r = await t.create({ kind: 'dataset', fragment: returnsDataset(), relationships: [returnsToOrders('a'), returnsToOrders('b')] });
    expect(r.modelVersion).toBe(2);
    expect(r.element.key).toBe('returns');
    expect(r.fields!.map((f) => f.key)).toEqual(['returns.return_id', 'returns.order_id', 'returns.reason']);
    expect(r.relationships!.map((x) => x.key)).toEqual(['a', 'b']);
    for (const e of [r.element, ...r.fields!, ...r.relationships!]) {
      expect(e.id).toEqual(expect.any(String));
      expect(t.row(e.kind, e.key)).toMatchObject(FRESH);
    }
    expect(t.def().relationships).toHaveLength(3);
    expect(t.prisma.audits).toEqual([
      expect.objectContaining({ action: 'semantic_model.element_created', meta: expect.objectContaining({ fields: 3, relationships: 2, key: 'returns' }) }),
    ]);
  });

  it('one invalid relationship stores nothing, with a pointer to it', async () => {
    const t = await setup();
    const before = t.snapshot();
    const e = await refusal(
      t.create({ kind: 'dataset', fragment: returnsDataset(), relationships: [returnsToOrders('ok'), returnsToOrders('bad', { from_columns: ['zz'] })] }),
    );
    expect(e).toMatchObject({ status: 422, code: 'MODEL_INVALID' });
    expect(e.details.problems.map((p: any) => p.pointer)).toEqual(['/relationships/1/from_columns/0']);
    expect(e.details.fatalIssues.length).toBeGreaterThan(0);
    expect(t.snapshot()).toBe(before);
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it('takes at most 20 relationships, and only with a dataset', () => {
    const many = Array.from({ length: 21 }, (_, i) => returnsToOrders(`r${i}`));
    expect(createElementSchema.safeParse({ kind: 'dataset', fragment: {}, relationships: many }).success).toBe(false);
    expect(createElementSchema.safeParse({ kind: 'dataset', fragment: {}, relationships: many.slice(0, 20) }).success).toBe(true);
    expect(createElementSchema.safeParse({ kind: 'metric', fragment: {}, relationships: many.slice(0, 1) }).success).toBe(false);
    expect(createElementSchema.safeParse({ kind: 'field', fragment: {} }).success).toBe(false);
  });

  it('refuses with the code of each case, and writes nothing', async () => {
    const t = await setup();
    const before = t.snapshot();
    expect(await refusal(t.service.create(t.id, createElementSchema.parse({ kind: 'metric', fragment: metric() }), undefined, asAdmin(USER)))).toMatchObject({ status: 428, code: 'PRECONDITION_REQUIRED' });
    expect(await refusal(t.create({ kind: 'metric', fragment: metric() }, 9))).toMatchObject({ status: 409, code: 'MODEL_VERSION_STALE', details: { modelVersion: 1 } });
    expect(await refusal(t.create({ kind: 'metric', dataset: 'orders', fragment: metric() }))).toMatchObject({ status: 400, code: 'METRIC_SCOPE_NOT_SUPPORTED' });
    expect(await refusal(t.create({ kind: 'field', dataset: 'nope', fragment: typed('x') }))).toMatchObject({ status: 404, code: 'DATASET_NOT_FOUND' });
    expect(await refusal(t.create({ kind: 'field', dataset: 'orders', fragment: typed('amount') }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS', details: { kind: 'field', key: 'orders.amount', pointer: '/name' } });
    expect(await refusal(t.create({ kind: 'metric', fragment: metric('order_count') }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS' });
    expect(await refusal(t.create({ kind: 'dataset', fragment: returnsDataset({ source: 'PUBLIC.orders' }) }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS', details: { kind: 'dataset', key: 'orders', pointer: '/source' } });
    const schema = await refusal(t.create({ kind: 'dataset', fragment: returnsDataset({ bogus: 1 }) }));
    expect(schema).toMatchObject({ status: 422, code: 'OSSIE_SCHEMA_INVALID' });
    expect(schema.details.problems.every((p: any) => !p.pointer.startsWith('/semantic_model'))).toBe(true);
    expect(await refusal(t.create({ kind: 'metric', fragment: {} }))).toMatchObject({ status: 422, code: 'MODEL_INVALID' });
    expect(t.snapshot()).toBe(before);
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it('over a rejected key the row is reset', async () => {
    const t = await setup();
    const old = t.row('metric', 'total_revenue');
    await t.elements.review(t.id, old.id, 'rejected', t.version(), USER);
    Object.assign(t.row('metric', 'total_revenue'), { origin: 'generated', checkStatus: 'failed', reasonCode: 'dry_run_failed', evidence: { a: 1 }, editedByUser: true, runId: 'run', provenance: [{ kind: 'profile' }] });
    const r = await t.create({ kind: 'metric', fragment: metric('total_revenue') });
    expect(r.element.id).toBe(old.id);
    // #1348: what was known of the old one is not of the one a person wrote
    expect(t.row('metric', 'total_revenue')).toMatchObject({ ...FRESH, provenance: null });
  });

  it('a re-created dataset resets its fields and drops the orphans nothing can restore', async () => {
    const t = await setup();
    await t.create({ kind: 'dataset', fragment: returnsDataset() });
    const dataset = t.row('dataset', 'returns');
    for (const e of t.prisma.elements.filter((x: any) => x.key.startsWith('returns'))) Object.assign(e, { reviewStatus: 'accepted', checkStatus: 'passed', editedByUser: true });
    await t.elements.review(t.id, dataset.id, 'rejected', t.version(), USER);
    expect(t.row('field', 'returns.order_id')).toMatchObject({ inModel: false, reviewStatus: 'accepted' });

    const r = await t.create({ kind: 'dataset', fragment: returnsDataset({ fields: [typed('return_id'), typed('order_id')] }) });
    expect(r.element.id).toBe(dataset.id);
    for (const e of [r.element, ...r.fields!]) expect(t.row(e.kind, e.key)).toMatchObject(FRESH);
    expect(t.row('field', 'returns.reason')).toBeUndefined();
  });

  it('audits and logs no formula, description or value', async () => {
    const t = await setup();
    const logs: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((l) =>
      jest.spyOn(Logger.prototype, l).mockImplementation(((m: any) => void logs.push(String(m))) as any),
    );
    const secret = 'SECRET-TEXT';
    const formula = `SUM(CASE WHEN orders.customer_id = '${secret}' THEN orders.amount ELSE 0 END)`;
    await t.create({ kind: 'metric', fragment: { ...metric('s', formula), description: secret, label: secret } });
    await t.put('metric', 's', { ...t.stored('metrics', 's'), name: 's2', description: `${secret} 2` });
    await t.create({ kind: 'dataset', fragment: returnsDataset({ description: secret }), relationships: [returnsToOrders('r', { ai_context: secret })] });
    await refusal(t.create({ kind: 'metric', fragment: { name: 'bad', description: secret, bogus: secret } }));
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify([t.prisma.audits, logs])).not.toMatch(/SECRET|SUM\(/);
    spies.forEach((s) => s.mockRestore());
  });
});

describe('ElementAuthoringService.replace (#620)', () => {
  it('a renamed dataset keeps its rows and decisions, rejected children included', async () => {
    const t = await setup();
    const ids = { dataset: t.row('dataset', 'orders').id, amount: t.row('field', 'orders.amount').id, date: t.row('field', 'orders.order_date').id };
    await t.elements.review(t.id, ids.date, 'rejected', t.version(), USER);
    const before = t.snapshot();

    const dry = await t.put('dataset', 'orders', { ...t.stored('datasets', 'orders'), name: 'purchases' }, true);
    expect(dry.modelVersion).toBe(t.version());
    expect(dry.dependents.map((d) => d.key).sort()).toEqual(['avg_order', 'order_count', 'orders_to_customers', 'total_revenue']);
    expect(t.snapshot()).toBe(before);

    const r = await t.put('dataset', 'orders', { ...t.stored('datasets', 'orders'), name: 'purchases' });
    expect(r.element).toMatchObject({ id: ids.dataset, key: 'purchases', reviewStatus: 'accepted', editedByUser: true });
    expect(t.row('field', 'purchases.amount')).toMatchObject({ id: ids.amount, reviewStatus: 'accepted' });
    expect(t.row('field', 'purchases.order_date')).toMatchObject({ id: ids.date, inModel: false, reviewStatus: 'rejected', proposal: expect.objectContaining({ key: 'purchases.order_date', dataset: 'purchases' }) });
    expect(t.prisma.elements.filter((e: any) => e.key.startsWith('orders.'))).toEqual([]);
    expect(t.def().relationships[0].from).toBe('purchases');
    // Following a rename is not a person's edit, and keeps the check of a join
    expect(t.row('relationship', 'orders_to_customers')).toMatchObject({ checkStatus: 'passed', editedByUser: false });
    expect(t.row('metric', 'total_revenue')).toMatchObject({ checkStatus: 'not_checked', editedByUser: false, evidence: { referenceChanged: true } });
    // The rejected field comes back into the renamed dataset
    await t.elements.review(t.id, ids.date, 'accepted', t.version(), USER);
    expect(t.def().datasets[1].fields.map((f: any) => f.name)).toContain('order_date');
    expect(t.prisma.audits).toContainEqual(
      expect.objectContaining({ action: 'semantic_model.element_replaced', meta: expect.objectContaining({ key: 'orders', newKey: 'purchases' }) }),
    );
  });

  it('keeps the row when the name changes together with the source', async () => {
    const t = await setup();
    const id = t.row('dataset', 'orders').id;
    const r = await t.put('dataset', 'orders', { ...t.stored('datasets', 'orders'), name: 'purchases', source: 'db.public.purchases' });
    expect(r.element).toMatchObject({ id, reviewStatus: 'accepted', editedByUser: true });
    expect(t.row('relationship', 'orders_to_customers')).toMatchObject({ checkStatus: 'not_checked' });
  });

  it('a renamed field is followed in keys and relationships, rejected ones included', async () => {
    const t = await setup();
    const id = t.row('field', 'customers.customer_id').id;
    const rel = t.row('relationship', 'orders_to_customers');
    await t.elements.review(t.id, rel.id, 'rejected', t.version(), USER);
    const fragment = () => ({ ...JSON.parse(JSON.stringify(t.def().datasets[0].fields[0])), name: 'ck', expression: expr('customer_id') });
    const r = await t.put('field', 'customers.customer_id', fragment());
    expect(r.element).toMatchObject({ id, key: 'customers.ck', reviewStatus: 'accepted' });
    expect(t.def().datasets[0].primary_key).toEqual(['ck']);
    await t.elements.review(t.id, rel.id, 'accepted', t.version(), USER);
    expect(t.def().relationships[0].to_columns).toEqual(['ck']);
  });

  it('a relationship renamed with another join keeps its row and loses the passed check', async () => {
    const t = await setup();
    const id = t.row('relationship', 'orders_to_customers').id;
    const r = await t.put('relationship', 'orders_to_customers', { ...t.stored('relationships', 'orders_to_customers'), name: 'o2c', to_columns: ['region'] });
    expect(r.element).toMatchObject({ id, key: 'o2c', reviewStatus: 'accepted', checkStatus: 'not_checked', editedByUser: true });
    expect(knectaValue(t.def().relationships[0], 'check_status')).toBeUndefined();
  });

  it('a new formula goes back to not checked; a new description does not', async () => {
    const t = await setup();
    const same = await t.put('metric', 'total_revenue', { ...t.stored('metrics', 'total_revenue'), description: 'Other' });
    expect(same.element).toMatchObject({ checkStatus: 'passed', reviewStatus: 'accepted', editedByUser: true });
    const changed = await t.put('metric', 'order_count', { ...t.stored('metrics', 'order_count'), name: 'n', expression: expr('COUNT(*)') });
    expect(changed.element).toMatchObject({ key: 'n', checkStatus: 'not_checked', reviewStatus: 'accepted', evidence: { formulaEdited: true } });
  });

  it('adds a field to a stored dataset as a new element', async () => {
    const t = await setup();
    const ds = t.stored('datasets', 'orders');
    const r = await t.put('dataset', 'orders', { ...ds, fields: [...ds.fields, typed('total')] });
    expect(r.dependents).toEqual([]);
    expect(t.row('field', 'orders.total')).toMatchObject(FRESH);
    expect(t.row('dataset', 'orders')).toMatchObject({ editedByUser: false });
  });

  it('refuses with the code of each case, and writes nothing', async () => {
    const t = await setup();
    await t.elements.review(t.id, t.row('metric', 'customer_count').id, 'rejected', t.version(), USER);
    const before = t.snapshot();
    const ds = t.stored('datasets', 'orders');
    const revenue = t.stored('metrics', 'total_revenue');
    expect(await refusal(t.put('dataset', 'orders', { ...ds, fields: [ds.fields[0]] }))).toMatchObject({
      status: 422,
      code: 'FIELDS_REMOVED',
      details: { fields: ['customer_id', 'amount', 'order_date'] },
    });
    expect(await refusal(t.put('metric', 'total_revenue', { ...revenue, name: 'order_count' }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS' });
    expect(await refusal(t.put('dataset', 'orders', { ...ds, source: 'db.public.notes' }))).toMatchObject({ status: 409, code: 'ELEMENT_EXISTS' });
    const invalid = await refusal(t.put('metric', 'total_revenue', { name: 'total_revenue' }));
    expect(invalid).toMatchObject({ status: 422, code: 'MODEL_INVALID' });
    expect(invalid.details.problems.map((p: any) => p.pointer)).toContain('/expression');
    expect(await refusal(t.put('metric', 'customer_count', revenue))).toMatchObject({ status: 409, code: 'ELEMENT_NOT_IN_MODEL' });
    expect(await refusal(t.service.replace(t.id, '00000000-0000-4000-8000-000000000009', { fragment: {} }, t.version(), asAdmin(USER)))).toMatchObject({ status: 404, code: 'ELEMENT_NOT_FOUND' });
    expect(await refusal(t.put('metric', 'total_revenue', revenue, false, 99))).toMatchObject({ status: 409, code: 'MODEL_VERSION_STALE' });
    expect(await refusal(t.service.replace(t.id, t.row('metric', 'total_revenue').id, { fragment: revenue }, undefined, asAdmin(USER)))).toMatchObject({ status: 428 });
    expect(t.snapshot()).toBe(before);
  });
});

describe('a relationship whose proof failed cannot be accepted (#620)', () => {
  async function failedRelationship() {
    const t = await setup();
    const rel = t.row('relationship', 'orders_to_customers');
    Object.assign(rel, { reviewStatus: 'needs_review', checkStatus: 'failed', reasonCode: 'join_empty' });
    return { ...t, rel };
  }

  it('by single accept, by ids and by a dry run', async () => {
    const t = await failedRelationship();
    const before = t.snapshot();
    const expected = { status: 409, code: 'RELATIONSHIP_NOT_PROVEN', details: { keys: ['orders_to_customers'] } };
    expect(await refusal(t.elements.review(t.id, t.rel.id, 'accepted', t.version(), USER))).toMatchObject(expected);
    expect(await refusal(t.elements.bulk(t.id, { action: 'accept', ids: [t.rel.id] }, t.version(), asAdmin(USER)))).toMatchObject(expected);
    expect(await refusal(t.elements.bulk(t.id, { action: 'accept', ids: [t.rel.id], dryRun: true }, t.version(), asAdmin(USER)))).toMatchObject(expected);
    expect(t.snapshot()).toBe(before);
  });

  it('is left out of a bulk accept by filter, also with includeFailedChecks', async () => {
    const t = await failedRelationship();
    for (const includeFailedChecks of [false, true]) {
      const r: any = await t.elements.bulk(t.id, { action: 'accept', filter: { kind: ['relationship'] }, includeFailedChecks, dryRun: true }, t.version(), asAdmin(USER));
      expect(r.excluded.failedChecks).toBe(1);
      expect(r.counts.relationship ?? 0).toBe(0);
    }
    expect(t.row('relationship', 'orders_to_customers').reviewStatus).toBe('needs_review');
  });

  it('can still be rejected, and an inconclusive one accepted', async () => {
    const t = await failedRelationship();
    t.rel.checkStatus = 'inconclusive';
    await t.elements.review(t.id, t.rel.id, 'accepted', t.version(), USER);
    expect(t.row('relationship', 'orders_to_customers').reviewStatus).toBe('accepted');
    t.row('relationship', 'orders_to_customers').checkStatus = 'failed';
    await t.elements.review(t.id, t.rel.id, 'rejected', t.version(), USER);
    expect(t.row('relationship', 'orders_to_customers').reviewStatus).toBe('rejected');
  });
});

describe('applying a regenerated version of a relationship (#620)', () => {
  async function withProposal(checkStatus: string, patch: Record<string, unknown> = {}) {
    const t = await setup();
    const rel = t.row('relationship', 'orders_to_customers');
    const fragment = { ...t.stored('relationships', 'orders_to_customers'), ai_context: { instructions: 'Regenerated' }, ...patch };
    Object.assign(rel, {
      checkStatus,
      reasonCode: checkStatus === 'failed' ? 'join_empty' : null,
      evidence: { orphanRows: 3 },
      proposal: { kind: 'relationship', key: rel.key, index: 0, fragment, source: 'regeneration', runId: 'run-1' },
    });
    const resolve = (action: 'apply' | 'dismiss') => t.elements.resolveProposal(t.id, rel.id, action, t.version(), asAdmin(USER));
    return { ...t, resolve, rel: () => t.row('relationship', 'orders_to_customers') };
  }

  it.each([
    ['the same join', {}],
    ['only another cardinality', { custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { cardinality: 'one_to_one' } }) }] }],
  ])('refuses one with %s after a failed check, and writes nothing', async (_name, patch) => {
    const t = await withProposal('failed', patch);
    const before = t.snapshot();
    expect(await refusal(t.resolve('apply'))).toMatchObject({ status: 409, code: 'RELATIONSHIP_NOT_PROVEN', details: { keys: ['orders_to_customers'] } });
    expect(t.snapshot()).toBe(before);
  });

  it('applies one with another join, and the check starts again', async () => {
    const t = await withProposal('failed', { to_columns: ['region'] });
    await t.resolve('apply');
    expect(t.def().relationships[0].to_columns).toEqual(['region']);
    expect(t.rel()).toMatchObject({ reviewStatus: 'accepted', checkStatus: 'not_checked', reasonCode: null, proposal: null });
    expect(t.rel().evidence).toEqual({ regeneration: { status: 'proposal_applied', runId: 'run-1' } });
  });

  it('resets a passed check too when the join changes, and keeps it when it does not', async () => {
    const changed = await withProposal('passed', { to_columns: ['region'] });
    await changed.resolve('apply');
    expect(changed.rel()).toMatchObject({ checkStatus: 'not_checked' });

    const same = await withProposal('passed');
    await same.resolve('apply');
    expect(same.rel()).toMatchObject({ checkStatus: 'passed', evidence: expect.objectContaining({ orphanRows: 3 }) });
  });

  it('can always be dismissed', async () => {
    const t = await withProposal('failed');
    await t.resolve('dismiss');
    expect(t.rel()).toMatchObject({ checkStatus: 'failed', reasonCode: 'join_empty', proposal: null });
  });
});
