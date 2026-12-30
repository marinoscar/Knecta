/**
 * SMQ.16 (#324): the regenerated version of an accepted or edited element is
 * offered as a proposal; a person applies or dismisses it
 * (`GET /elements/:elementId`, `POST /elements/:elementId/proposal`).
 */
import { HttpException } from '@nestjs/common';
import { SemanticModelElementsService } from '../../elements/semantic-model-elements.service';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { field, shopModel } from '../../elements/__tests__/fixtures';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { extractElements } from '../../elements/element-document';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';

async function setup() {
  const raw = shopModel();
  validateAndFixModel(raw);
  const doc = checkOssieDocument(raw).document;
  const prisma = createFakePrisma();
  const model = await prisma.semanticModel.create({ data: { name: 'shop', model: doc, modelVersion: 1 } });
  const service = new SemanticModelElementsService(prisma);
  await service.ensureRows(model.id);
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  // An accepted field with a regenerated version waiting
  Object.assign(row('field', 'orders.amount'), {
    reviewStatus: 'accepted',
    editedByUser: true,
    proposal: {
      kind: 'field',
      key: 'orders.amount',
      dataset: 'orders',
      index: 2,
      fragment: field('amount', { label: 'Order amount (regenerated)', description: 'Total of the order' }),
      source: 'regeneration',
      runId: 'run-9',
    },
    evidence: { regeneration: { status: 'proposal', runId: 'run-9' } },
  });
  const fragmentOf = (key: string) =>
    extractElements(prisma.models[0].model).find((e) => e.kind === 'field' && e.key === key)?.fragment as any;
  return { prisma, service, id: model.id as string, row, fragmentOf };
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

describe('Regenerated proposals of protected elements (SMQ.16)', () => {
  it('GET one element returns the model fragment and the regenerated version side by side', async () => {
    const { service, id, row } = await setup();
    const got = await service.get(id, row('field', 'orders.amount').id);
    expect(got.fragment).toMatchObject({ name: 'amount', label: 'amount' });
    expect(got.regeneratedProposal).toMatchObject({ runId: 'run-9', fragment: { label: 'Order amount (regenerated)' } });
    expect(got.modelVersion).toBe(1);

    const list = await service.list(id, { kind: 'field', page: 1, pageSize: 50 } as any);
    const item = (list as any).items.find((i: any) => i.key === 'orders.amount');
    expect(item.regeneratedProposal).toMatchObject({ runId: 'run-9' });
    expect((list as any).items.find((i: any) => i.key === 'orders.order_id').regeneratedProposal).toBeNull();
  });

  it('applies the regenerated version: document, version, row and audit', async () => {
    const { prisma, service, id, row, fragmentOf } = await setup();
    const out = await service.resolveProposal(id, row('field', 'orders.amount').id, 'apply', 1, asAdmin(USER));
    expect(out.modelVersion).toBe(2);
    expect(prisma.models[0].modelVersion).toBe(2);
    expect(fragmentOf('orders.amount')).toMatchObject({ label: 'Order amount (regenerated)' });
    expect(row('field', 'orders.amount')).toMatchObject({ reviewStatus: 'accepted', proposal: null, inModel: true, editedByUser: false, origin: 'generated' });
    expect(row('field', 'orders.amount').evidence.regeneration).toEqual({ status: 'proposal_applied', runId: 'run-9' });
    const audit = prisma.audits.at(-1);
    expect(audit.meta).toMatchObject({ action: 'apply_proposal', count: 1, keys: ['orders.amount'], runId: 'run-9', documentChanged: true });
    expect(JSON.stringify(audit.meta)).not.toContain('regenerated');
  });

  it('dismisses it: the document stays, the proposal goes, the version moves', async () => {
    const { prisma, service, id, row, fragmentOf } = await setup();
    const before = JSON.stringify(prisma.models[0].model);
    const out = await service.resolveProposal(id, row('field', 'orders.amount').id, 'dismiss', 1, asAdmin(USER));
    expect(out.modelVersion).toBe(2);
    expect(JSON.stringify(prisma.models[0].model)).toBe(before);
    expect(fragmentOf('orders.amount').label).toBe('amount');
    expect(row('field', 'orders.amount')).toMatchObject({ reviewStatus: 'accepted', editedByUser: true, proposal: null });
    expect(row('field', 'orders.amount').evidence.regeneration).toEqual({ status: 'proposal_dismissed', runId: 'run-9' });
  });

  it('drops where the replaced version came from when applied, and keeps it when dismissed (#1348)', async () => {
    for (const [action, expected] of [['apply', null], ['dismiss', [{ kind: 'profile' }]]] as const) {
      const { service, id, row } = await setup();
      row('field', 'orders.amount').provenance = [{ kind: 'profile' }];
      await service.resolveProposal(id, row('field', 'orders.amount').id, action, 1, asAdmin(USER));
      expect(row('field', 'orders.amount').provenance).toEqual(expected);
    }
  });

  it('needs If-Match, refuses a stale version and an element without a proposal', async () => {
    const { service, id, row } = await setup();
    expect((await status(service.resolveProposal(id, row('field', 'orders.amount').id, 'apply', undefined, asAdmin(USER)))).status).toBe(428);
    expect(await status(service.resolveProposal(id, row('field', 'orders.amount').id, 'apply', 5, asAdmin(USER)))).toMatchObject({
      status: 409, body: { code: 'MODEL_VERSION_STALE' },
    });
    expect(await status(service.resolveProposal(id, row('field', 'orders.order_id').id, 'apply', 1, asAdmin(USER)))).toMatchObject({
      status: 409, body: { code: 'NO_PROPOSAL' },
    });
    expect((await status(service.resolveProposal(id, 'nope', 'dismiss', 1, asAdmin(USER)))).status).toBe(404);
  });
});
