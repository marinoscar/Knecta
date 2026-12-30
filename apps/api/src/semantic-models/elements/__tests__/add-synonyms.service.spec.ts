import { HttpException, Logger } from '@nestjs/common';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { createFakePrisma } from './fake-prisma';
import { shopModel } from './fixtures';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { bulkElementsSchema } from '../../dto/elements.dto';
import { asAdmin } from '../../../../test/helpers/people';

/**
 * SMS.4 (#463): bulk action `add_synonyms`: appends synonyms to fields in one
 * write, all or nothing, dedupes, caps at 10, marks the fields edited without
 * touching their review status, bumps the version once, audits without text.
 */
const USER = '00000000-0000-4000-8000-000000000001';

async function setup() {
  const raw = shopModel();
  validateAndFixModel(raw);
  const doc: any = checkOssieDocument(raw).document;
  const ds = (n: string) => doc.semantic_model[0].datasets.find((d: any) => d.name === n);
  ds('customers').fields.find((f: any) => f.name === 'region').ai_context.synonyms = ['sales territory'];
  const prisma = createFakePrisma();
  const model = await prisma.semanticModel.create({ data: { name: 'shop', model: doc, modelVersion: 3 } });
  const service = new SemanticModelElementsService(prisma);
  await service.ensureRows(model.id);
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  const field = (d: string, f: string) =>
    prisma.models[0].model.semantic_model[0].datasets.find((x: any) => x.name === d).fields.find((x: any) => x.name === f);
  const add = (items: Array<{ elementId: string; synonyms: string[] }>, version: number | 'none' = prisma.models[0].modelVersion) =>
    service.bulk(model.id, { action: 'add_synonyms', items } as any, version === 'none' ? undefined : version, asAdmin(USER)) as Promise<any>;
  const audits = () => prisma.audits.filter((a: any) => a.action === 'semantic_model.element_reviewed');
  return { prisma, service, id: model.id as string, row, field, add, audits };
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

describe('bulk add_synonyms (SMS.4)', () => {
  it('appends to several fields in one write; dedupes; marks edited; keeps review status; one version bump; audited without text', async () => {
    const t = await setup();
    t.row('field', 'customers.region').reviewStatus = 'accepted';
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const res = await t.add([
        { elementId: t.row('field', 'customers.region').id, synonyms: ['Sales Territory', 'sales region', 'REGION', 'sales_region', 'area'] },
        { elementId: t.row('field', 'orders.amount').id, synonyms: ['revenue'] },
        { elementId: t.row('field', 'orders.order_date').id, synonyms: ['order_date'] },
      ]);
      expect(res).toMatchObject({
        action: 'add_synonyms',
        changed: 2,
        modelVersion: 4,
        keys: ['customers.region', 'orders.amount'],
        counts: { field: 2, total: 2 },
        synonyms: { requested: 7, added: 3, duplicates: 4, overCap: 0 },
      });
      expect(t.field('customers', 'region').ai_context.synonyms).toEqual(['sales territory', 'sales region', 'area']);
      expect(t.field('orders', 'amount').ai_context.synonyms).toEqual(['revenue']);
      expect(t.field('orders', 'order_date').ai_context.synonyms).toEqual([]);
      expect(t.prisma.models[0].modelVersion).toBe(4);

      expect(t.row('field', 'customers.region')).toMatchObject({ editedByUser: true, reviewStatus: 'accepted' });
      expect(t.row('field', 'orders.amount')).toMatchObject({ editedByUser: true, reviewStatus: 'needs_review' });
      expect(t.row('field', 'orders.order_date').editedByUser).toBe(false);
      expect(t.prisma.elements.filter((e: any) => e.editedByUser).map((e: any) => e.key).sort()).toEqual(['customers.region', 'orders.amount']);

      expect(t.audits()).toHaveLength(1);
      expect(t.audits()[0].meta).toMatchObject({ action: 'add_synonyms', count: 2, added: 3, duplicates: 4, modelVersion: 4, documentChanged: true });
      const forbidden = /sales region|area|revenue|territory/i;
      expect(JSON.stringify(t.audits())).not.toMatch(forbidden);
      for (const call of logSpy.mock.calls) expect(JSON.stringify(call)).not.toMatch(forbidden);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('caps a field at 10 synonyms and merges repeated element ids', async () => {
    const t = await setup();
    const id = t.row('field', 'orders.amount').id;
    const res = await t.add([
      { elementId: id, synonyms: Array.from({ length: 8 }, (_, i) => `term ${i}`) },
      { elementId: id, synonyms: ['more 1', 'more 2', 'more 3', 'term 0'] },
    ]);
    expect(t.field('orders', 'amount').ai_context.synonyms).toHaveLength(10);
    expect(res.synonyms).toEqual({ requested: 12, added: 10, duplicates: 1, overCap: 1 });
    expect(res.changed).toBe(1);
  });

  it('nothing new: no write, no version bump, no audit', async () => {
    const t = await setup();
    const before = JSON.stringify(t.prisma.models[0]);
    const res = await t.add([{ elementId: t.row('field', 'customers.region').id, synonyms: ['sales  territory', 'region'] }]);
    expect(res).toMatchObject({ changed: 0, modelVersion: 3, synonyms: { added: 0, duplicates: 2 } });
    expect(JSON.stringify(t.prisma.models[0])).toBe(before);
    expect(t.audits()).toHaveLength(0);
  });

  it('a string ai_context is kept as instructions', async () => {
    const t = await setup();
    t.field('orders', 'amount').ai_context = 'Gross amount in USD';
    await t.add([{ elementId: t.row('field', 'orders.amount').id, synonyms: ['revenue'] }]);
    expect(t.field('orders', 'amount').ai_context).toMatchObject({ instructions: 'Gross amount in USD', synonyms: ['revenue'] });
  });

  it('428 without If-Match, 409 stale; nothing written', async () => {
    const t = await setup();
    const before = JSON.stringify(t.prisma.models[0]);
    const item = [{ elementId: t.row('field', 'orders.amount').id, synonyms: ['revenue'] }];
    expect((await status(t.add(item, 'none'))).status).toBe(428);
    const stale = await status(t.add(item, 2));
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('MODEL_VERSION_STALE');
    expect(JSON.stringify(t.prisma.models[0])).toBe(before);
  });

  it('all or nothing: 404 unknown, 400 not a field, 409 rejected or out of the model', async () => {
    const t = await setup();
    const before = JSON.stringify(t.prisma.models[0]);
    const good = { elementId: t.row('field', 'orders.amount').id, synonyms: ['revenue'] };

    const unknown = await status(t.add([good, { elementId: '00000000-0000-4000-8000-00000000abcd', synonyms: ['x'] }]));
    expect(unknown).toMatchObject({ status: 404, body: { code: 'ELEMENT_NOT_FOUND' } });

    const notField = await status(t.add([good, { elementId: t.row('dataset', 'orders').id, synonyms: ['sales'] }]));
    expect(notField).toMatchObject({ status: 400, body: { code: 'NOT_A_FIELD' } });

    t.row('field', 'notes.body').reviewStatus = 'rejected';
    const rejected = await status(t.add([good, { elementId: t.row('field', 'notes.body').id, synonyms: ['text'] }]));
    expect(rejected).toMatchObject({ status: 409, body: { code: 'ELEMENT_NOT_IN_MODEL', details: { keys: ['notes.body'] } } });

    t.row('field', 'notes.body').reviewStatus = 'needs_review';
    t.row('field', 'notes.body').inModel = false;
    const out = await status(t.add([good, { elementId: t.row('field', 'notes.body').id, synonyms: ['text'] }]));
    expect(out.status).toBe(409);

    expect(JSON.stringify(t.prisma.models[0])).toBe(before);
    expect(t.row('field', 'orders.amount').editedByUser).toBe(false);
    expect(t.audits()).toHaveLength(0);
  });

  it('rolls back when the write fails inside the transaction', async () => {
    const t = await setup();
    const before = JSON.stringify(t.prisma.models[0]);
    const real = t.prisma.semanticModelElement.updateMany;
    t.prisma.semanticModelElement.updateMany = async (args: any) => {
      if (args?.data?.editedByUser) throw new Error('boom');
      return real(args);
    };
    await expect(t.add([{ elementId: t.row('field', 'orders.amount').id, synonyms: ['revenue'] }])).rejects.toThrow('boom');
    expect(JSON.stringify(t.prisma.models[0])).toBe(before);
    expect(t.row('field', 'orders.amount').editedByUser).toBe(false);
  });

  describe('body schema', () => {
    const id = '00000000-0000-4000-8000-000000000002';
    const ok = (b: unknown) => bulkElementsSchema.safeParse(b).success;
    it('items only with add_synonyms, and add_synonyms takes items only', () => {
      expect(ok({ action: 'add_synonyms', items: [{ elementId: id, synonyms: ['a'] }] })).toBe(true);
      expect(ok({ action: 'add_synonyms' })).toBe(false);
      expect(ok({ action: 'accept', items: [{ elementId: id, synonyms: ['a'] }] })).toBe(false);
      expect(ok({ action: 'add_synonyms', ids: [id], items: [{ elementId: id, synonyms: ['a'] }] })).toBe(false);
      expect(ok({ action: 'add_synonyms', dryRun: true, items: [{ elementId: id, synonyms: ['a'] }] })).toBe(false);
    });
    it('limits: 1-200 items, 1-10 synonyms of 1-100 characters, uuid ids', () => {
      expect(ok({ action: 'add_synonyms', items: [] })).toBe(false);
      expect(ok({ action: 'add_synonyms', items: Array.from({ length: 201 }, () => ({ elementId: id, synonyms: ['a'] })) })).toBe(false);
      expect(ok({ action: 'add_synonyms', items: [{ elementId: id, synonyms: [] }] })).toBe(false);
      expect(ok({ action: 'add_synonyms', items: [{ elementId: id, synonyms: Array(11).fill('a') }] })).toBe(false);
      expect(ok({ action: 'add_synonyms', items: [{ elementId: id, synonyms: ['  '] }] })).toBe(false);
      expect(ok({ action: 'add_synonyms', items: [{ elementId: id, synonyms: ['x'.repeat(101)] }] })).toBe(false);
      expect(ok({ action: 'add_synonyms', items: [{ elementId: 'nope', synonyms: ['a'] }] })).toBe(false);
    });
  });
});
