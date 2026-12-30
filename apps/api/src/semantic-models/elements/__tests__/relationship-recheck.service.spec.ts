import { HttpException } from '@nestjs/common';
import { RelationshipRecheckService } from '../relationship-recheck.service';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { syncElements } from '../element-sync';
import { createFakePrisma } from './fake-prisma';
import { shopModel } from './fixtures';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { knectaValue } from '../../agent/osi/knecta-extensions';
import { inMemoryProofRunner, Rows } from '../../agent/__tests__/helpers/in-memory-proof-runner';
import type { ProofRunner } from '../../agent/relationships/prove-relationship';
import type { CrossSourceProofRunner } from '../../agent/relationships/cross-source/prove-across-sources';
import { proofOrigin, proposalFromFragment } from '../relationship-recheck';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';

const ROWS: Rows = {
  customers: ['c1', 'c2', 'c3', 'c4', 'c5'].map((id, i) => ({ customer_id: id, name: `Name ${i}`, region: 'North' })),
  orders: [
    { order_id: 1, customer_id: 'c1', amount: 10 },
    { order_id: 2, customer_id: 'c1', amount: 12 },
    { order_id: 3, customer_id: 'c2', amount: 5 },
    { order_id: 4, customer_id: 'c3', amount: 7 },
    { order_id: 5, customer_id: 'zz', amount: 1 },
  ],
  notes: [],
};

class TestRecheckService extends RelationshipRecheckService {
  constructor(prisma: any, private readonly fake: ProofRunner) {
    super(prisma, {} as any, { getSettings: async () => ({}) } as any);
  }
  protected runner(): CrossSourceProofRunner {
    return this.fake as CrossSourceProofRunner;
  }
}

async function setup(runner: ProofRunner = inMemoryProofRunner(ROWS)) {
  const raw = shopModel();
  validateAndFixModel(raw);
  const doc = checkOssieDocument(raw).document;
  const prisma = createFakePrisma();
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: doc, modelVersion: 1, connectionId: 'conn-1', databaseName: 'db', sources: [{ key: 'main', connectionId: 'conn-1', databaseName: 'db', connection: { name: 'Main', dbType: 'postgresql' } }] },
  });
  const elements = new SemanticModelElementsService(prisma);
  await elements.ensureRows(model.id);
  const service = new TestRecheckService(prisma, runner);
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  const document = () => prisma.models[0].model;
  const relationship = () => document().semantic_model[0].relationships[0];
  return { prisma, service, elements, id: model.id as string, row, document, relationship };
}

async function status(p: Promise<unknown>): Promise<{ status: number; body: any }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
  throw new Error('expected an HTTP error');
}

describe('RelationshipRecheckService (SMQ.13)', () => {
  it('runs the proof again and records the evidence, the cardinality and a new version', async () => {
    const { service, prisma, id, row, relationship } = await setup();
    const rel = row('relationship', 'orders_to_customers');
    const result = await service.recheck(id, rel.id, 1, asAdmin(USER));

    expect(result.modelVersion).toBe(2);
    expect(prisma.models[0].modelVersion).toBe(2);
    expect(result.element).toMatchObject({ checkStatus: 'passed', reasonCode: null, reviewStatus: 'needs_review', inModel: true });
    const ev = result.element.evidence as any;
    expect(ev.uniqueness.status).toBe('declared');
    expect(ev.probe.status).toBe('hit');
    expect(ev.containment).toMatchObject({ fromDistinct: 4, matchedDistinct: 3, ratio: 0.75 });
    expect(ev.orphanRows).toBe(1);
    expect(ev.decoys.status).toBe('passed');
    expect(ev.cardinality).toBe('many_to_one');
    expect(typeof ev.recheckedAt).toBe('string');
    expect(result.element.summary).toMatchObject({ from: 'orders', to: 'customers', cardinality: 'many_to_one' });
    // The Knecta extension follows the proof
    expect(knectaValue(relationship(), 'cardinality')).toBe('many_to_one');
    expect(knectaValue(relationship(), 'check_status')).toBe('passed');
  });

  it('audits ids, the outcome and counts only', async () => {
    const { service, prisma, id, row } = await setup();
    await service.recheck(id, row('relationship', 'orders_to_customers').id, 1, asAdmin(USER));
    expect(prisma.audits).toHaveLength(1);
    const audit = prisma.audits[0];
    expect(audit.action).toBe('semantic_model.relationship_rechecked');
    expect(Object.keys(audit.meta).sort()).toEqual(
      ['checkStatus', 'documentChanged', 'elementId', 'key', 'modelVersion', 'ms', 'reasonCode', 'semanticModelId', 'warehouseQueries'].sort(),
    );
    // Random UUIDs (semanticModelId, elementId) can contain hex like "c1": strip them first.
    const metaWithoutUuids = JSON.stringify(audit.meta).replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '',
    );
    expect(metaWithoutUuids).not.toMatch(/c1|zz|North|SELECT/i);
  });

  it('a statement that cannot run is inconclusive, never passed', async () => {
    const denied = Object.assign(new Error('permission denied for table orders'), { code: '42501' });
    const { service, id, row } = await setup(inMemoryProofRunner(ROWS, { fail: () => denied }));
    const result = await service.recheck(id, row('relationship', 'orders_to_customers').id, 1, asAdmin(USER));
    expect(result.element).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'permission_denied' });
  });

  it('never changes a review decision, even when the proof fails', async () => {
    const rows: Rows = { ...ROWS, orders: ROWS.orders.map((o) => ({ ...o, customer_id: `x${o.order_id}` })) };
    const { service, elements, id, row } = await setup(inMemoryProofRunner(rows));
    await elements.review(id, row('relationship', 'orders_to_customers').id, 'accepted', 1, USER);
    const result = await service.recheck(id, row('relationship', 'orders_to_customers').id, 2, asAdmin(USER));
    expect(result.element).toMatchObject({ checkStatus: 'failed', reasonCode: 'join_empty', reviewStatus: 'accepted', inModel: true });
  });

  it('rechecks a rejected proposal in its stored fragment and leaves the document alone', async () => {
    const { service, elements, prisma, id, row, document } = await setup();
    await elements.review(id, row('relationship', 'orders_to_customers').id, 'rejected', 1, USER);
    const before = JSON.stringify(document());
    const result = await service.recheck(id, row('relationship', 'orders_to_customers').id, 2, asAdmin(USER));
    expect(result.element).toMatchObject({ checkStatus: 'passed', reviewStatus: 'rejected', inModel: false });
    expect(JSON.stringify(document())).toBe(before);
    expect(knectaValue(row('relationship', 'orders_to_customers').proposal.fragment, 'cardinality')).toBe('many_to_one');
    expect(prisma.models[0].modelVersion).toBe(3);
  });

  it('requires If-Match, refuses a stale version and a non-relationship', async () => {
    const { service, prisma, id, row } = await setup();
    const rel = row('relationship', 'orders_to_customers').id;
    expect((await status(service.recheck(id, rel, undefined, asAdmin(USER)))).status).toBe(428);
    const stale = await status(service.recheck(id, rel, 7, asAdmin(USER)));
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('MODEL_VERSION_STALE');
    const metric = await status(service.recheck(id, row('metric', 'order_count').id, 1, asAdmin(USER)));
    expect(metric.status).toBe(400);
    expect(metric.body.code).toBe('NOT_A_RELATIONSHIP');
    expect(prisma.models[0].modelVersion).toBe(1);
    expect(prisma.audits).toHaveLength(0);
  });
});

describe('an edited join (SMQ.13)', () => {
  it('reads not_checked after a person changes its columns or cardinality, until the proof runs again', async () => {
    const { service, prisma, id, row, document } = await setup();
    const relId = row('relationship', 'orders_to_customers').id;
    await service.recheck(id, relId, 1, asAdmin(USER));
    expect(row('relationship', 'orders_to_customers').checkStatus).toBe('passed');

    const next = JSON.parse(JSON.stringify(document()));
    next.semantic_model[0].relationships[0].from_columns = ['order_id'];
    await syncElements(prisma, id, document(), next, { origin: 'user', markEdits: true });
    expect(row('relationship', 'orders_to_customers')).toMatchObject({
      checkStatus: 'not_checked',
      reasonCode: null,
      editedByUser: true,
      evidence: { joinEdited: true },
    });
  });

  it('keeps the proof when only the note for AI changes', async () => {
    const { service, prisma, id, row, document } = await setup();
    await service.recheck(id, row('relationship', 'orders_to_customers').id, 1, asAdmin(USER));
    const next = JSON.parse(JSON.stringify(document()));
    next.semantic_model[0].relationships[0].ai_context = 'Use for sales by customer.';
    await syncElements(prisma, id, document(), next, { origin: 'user', markEdits: true });
    expect(row('relationship', 'orders_to_customers')).toMatchObject({ checkStatus: 'passed', editedByUser: true });
  });
});

describe('relationship-recheck helpers', () => {
  it('maps a stored origin to the proof origin', () => {
    const ext = (source: string) => ({ custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source } }) }] });
    expect(proofOrigin('declared', {}).origin).toBe('declared');
    expect(proofOrigin('imported', ext('database_constraint')).origin).toBe('declared');
    expect(proofOrigin('user', ext('model_suggested')).origin).toBe('model_suggested');
    expect(proofOrigin('generated', ext('naming_pattern'))).toEqual({ origin: 'inferred', candidateSource: 'naming_pattern' });
    expect(proofOrigin('imported', {}).origin).toBe('inferred');
  });

  it('builds the relationship to prove from the fragment and the dataset sources', () => {
    const p = proposalFromFragment(
      'orders_to_customers',
      'inferred',
      { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] },
      [
        { name: 'orders', source: 'db.sales.orders' },
        { name: 'customers', source: 'db.crm.customers' },
      ] as any,
    );
    expect(p).toMatchObject({ fromSchema: 'sales', fromTable: 'orders', toSchema: 'crm', toTable: 'customers', nameEvidence: true });
  });
});

describe('relationship filters of the element list (SMQ.13)', () => {
  it('filters by origin and by several check statuses, and finds a relationship by a column it joins', async () => {
    const { elements, prisma, id, row } = await setup();
    Object.assign(row('relationship', 'orders_to_customers'), { origin: 'inferred', checkStatus: 'inconclusive' });
    const base = { kind: 'relationship' as const, page: 1, pageSize: 50 };
    expect((await elements.list(id, { ...base, origin: ['declared'] } as any)).total).toBe(0);
    expect((await elements.list(id, { ...base, origin: ['inferred', 'model_suggested'] } as any)).total).toBe(1);
    expect((await elements.list(id, { ...base, check: ['inconclusive', 'failed', 'not_checked'] } as any)).total).toBe(1);
    expect((await elements.list(id, { ...base, check: ['passed'] } as any)).total).toBe(0);
    const byColumn = await elements.list(id, { ...base, q: 'customer_id' } as any);
    expect(byColumn.items.map((i: any) => i.key)).toEqual(['orders_to_customers']);
    void prisma;
  });

  it('reads one value or a comma list from the query string', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { elementQuerySchema } = require('../../dto/elements.dto');
    expect(elementQuerySchema.parse({ check: 'failed' }).check).toEqual(['failed']);
    expect(elementQuerySchema.parse({ check: 'failed,inconclusive', origin: 'inferred,model_suggested' })).toMatchObject({
      check: ['failed', 'inconclusive'],
      origin: ['inferred', 'model_suggested'],
    });
    expect(elementQuerySchema.safeParse({ origin: 'guessed' }).success).toBe(false);
  });
});
