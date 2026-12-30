/**
 * #533: "Accept all" on a model with thousands of elements. Writes are sets
 * (`updateMany`), never one statement per row where rows share their data, the
 * transaction has its own limits, and a timeout answers 503 BULK_TIMEOUT with
 * nothing changed.
 */
import { randomUUID } from 'crypto';
import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SemanticModelElementsService } from '../semantic-model-elements.service';
import { SemanticModelsService } from '../../semantic-models.service';
import { BULK_TRANSACTION_OPTIONS } from '../element-batch';
import { applyReconcilePlan } from '../element-sync';
import { GenerationElementRow, writeGenerationRows } from '../generation-elements';
import type { ReconcilePlan } from '../reconcile-elements';
import { createFakePrisma } from './fake-prisma';
import { field, shopModel } from './fixtures';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';
/** The body the web's "Accept all" sends (apps/web/src/services/semanticModelElements.ts). */
const ACCEPT_ALL = {
  action: 'accept' as const,
  filter: { kind: ['dataset', 'field'], reviewStatus: ['needs_review'] },
  includeFailedChecks: false,
};

/** The shop model plus `datasets` datasets of `fields` fields each. */
function largeModel(datasets: number, fields: number): any {
  const raw = shopModel();
  for (let d = 0; d < datasets; d += 1) {
    raw.semantic_model[0].datasets.push({
      name: `big_${d}`,
      source: `db.public.big_${d}`,
      label: `Big ${d}`,
      ai_context: { synonyms: [] },
      fields: Array.from({ length: fields }, (_, f) => field(`col_${f}`)),
    });
  }
  return raw;
}

async function setup(raw: any = shopModel()) {
  validateAndFixModel(raw);
  const doc = checkOssieDocument(raw).document;
  const prisma = createFakePrisma();
  const model = await prisma.semanticModel.create({ data: { name: 'shop', model: doc, modelVersion: 1 } });
  const service = new SemanticModelElementsService(prisma);
  await service.ensureRows(model.id);
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  const version = () => prisma.models[0].modelVersion as number;
  const document = () => prisma.models[0].model;
  return { prisma, service, id: model.id as string, row, version, document };
}

/** Spies on the element writes and the transaction options, after the rows exist. */
function spy(prisma: any) {
  const update = jest.spyOn(prisma.semanticModelElement, 'update');
  const updateMany = jest.spyOn(prisma.semanticModelElement, 'updateMany');
  const deleteMany = jest.spyOn(prisma.semanticModelElement, 'deleteMany');
  const createMany = jest.spyOn(prisma.semanticModelElement, 'createMany');
  const transaction = jest.spyOn(prisma, '$transaction');
  return { update, updateMany, deleteMany, createMany, transaction };
}

/** Runs the whole transaction body, then times out, so the fake rolls it back. */
function timeOut(prisma: any, code = 'P2028') {
  const run = prisma.$transaction;
  const error = new Prisma.PrismaClientKnownRequestError('Transaction already closed', { code, clientVersion: 'test' });
  prisma.$transaction = jest.fn((fn: (tx: any) => Promise<unknown>) =>
    run(async (tx: any) => {
      await fn(tx);
      throw error;
    }),
  );
  return error;
}

/** Everything a write could change, without the timestamps. */
const state = (prisma: any) =>
  JSON.stringify([prisma.models, prisma.elements, prisma.audits], (k, v) => (k === 'updatedAt' ? undefined : v));

async function caught(p: Promise<unknown>): Promise<any> {
  return p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e) => e,
  );
}

async function expectBulkTimeout(p: Promise<unknown>) {
  const error = await caught(p);
  expect(error).toBeInstanceOf(HttpException);
  expect(error.getStatus()).toBe(503);
  expect(error.getResponse()).toMatchObject({ code: 'BULK_TIMEOUT' });
}

describe('bulk accept of a large model (#533)', () => {
  it('accepts 2,000+ rows of the web "Accept all" request with one updateMany', async () => {
    const { prisma, service, id, version, document } = await setup(largeModel(41, 50));
    const targets = prisma.elements.filter((e: any) => e.kind === 'dataset' || e.kind === 'field');
    expect(targets.length).toBeGreaterThan(2000);
    const before = JSON.stringify(document());
    const writes = spy(prisma);

    const dry: any = await service.bulk(id, { ...ACCEPT_ALL, dryRun: true } as any, 1, asAdmin(USER));
    expect(dry.counts.total).toBe(targets.length);
    expect(writes.updateMany).not.toHaveBeenCalled();

    const result: any = await service.bulk(id, ACCEPT_ALL as any, 1, asAdmin(USER));

    expect(result).toMatchObject({ dryRun: false, changed: targets.length, modelVersion: 2, excluded: { failedChecks: 0, rejected: 0 } });
    expect(result.counts).toEqual(dry.counts);
    expect(writes.updateMany).toHaveBeenCalledTimes(1);
    expect(writes.update).not.toHaveBeenCalled();
    expect(writes.transaction).toHaveBeenCalledTimes(1);
    expect(writes.transaction).toHaveBeenCalledWith(expect.any(Function), BULK_TRANSACTION_OPTIONS);
    expect(version()).toBe(2);
    expect(JSON.stringify(document())).toBe(before);

    const decidedAt = new Set<number>();
    for (const e of prisma.elements) {
      if (e.kind === 'dataset' || e.kind === 'field') {
        expect(e.reviewStatus).toBe('accepted');
        expect(e.decidedByUserId).toBe(USER);
        expect(e.decidedAt).toBeInstanceOf(Date);
        decidedAt.add(e.decidedAt.getTime());
      } else {
        expect(e).toMatchObject({ reviewStatus: 'needs_review', decidedByUserId: null, decidedAt: null });
      }
    }
    expect(decidedAt.size).toBe(1);
    expect(prisma.audits).toHaveLength(1);
    expect(prisma.audits[0].meta).toMatchObject({ action: 'bulk_accept', count: targets.length });
  });

  it('issues two statements for more than 5,000 ids', async () => {
    const { prisma, service, id } = await setup();
    // Rows only: an accept of in-model rows never touches the document
    for (let i = 0; i < 5001; i += 1) {
      prisma.elements.push({ ...prisma.elements[0], id: randomUUID(), kind: 'field', key: `orders.extra_${i}`, reviewStatus: 'needs_review' });
    }
    const total = prisma.elements.filter((e: any) => e.kind === 'dataset' || e.kind === 'field').length;
    const writes = spy(prisma);
    const result: any = await service.bulk(id, ACCEPT_ALL as any, 1, asAdmin(USER));
    expect(result.changed).toBe(total);
    expect(writes.updateMany).toHaveBeenCalledTimes(2);
    expect(writes.updateMany.mock.calls.map((c: any) => c[0].where.id.in.length)).toEqual([5000, total - 5000]);
    expect(writes.update).not.toHaveBeenCalled();
  });

  it('restores rejected rows mixed with in-model rows, and the document round-trips', async () => {
    const { prisma, service, id, row, version, document } = await setup();
    const before = JSON.stringify(document());
    await service.bulk(id, { action: 'reject', ids: [row('metric', 'order_count').id, row('field', 'customers.region').id] } as any, 1, asAdmin(USER));
    expect(row('field', 'customers.region')).toMatchObject({ inModel: false, reviewStatus: 'rejected' });
    const writes = spy(prisma);

    const targets = [row('metric', 'order_count'), row('field', 'customers.region'), row('field', 'customers.name'), row('field', 'orders.order_id')];
    const result: any = await service.bulk(id, { action: 'accept', ids: targets.map((t: any) => t.id) } as any, version(), asAdmin(USER));

    expect(result).toMatchObject({ changed: 4, modelVersion: 3 });
    expect(JSON.stringify(document())).toBe(before);
    for (const [kind, key] of [['metric', 'order_count'], ['field', 'customers.region'], ['field', 'customers.name'], ['field', 'orders.order_id']]) {
      expect(row(kind, key)).toMatchObject({ reviewStatus: 'accepted', inModel: true, proposal: null, decidedByUserId: USER });
    }
    // One set for the restored rows (they also clear the proposal), one for the rest
    const decisions = writes.updateMany.mock.calls.filter((c: any) => c[0].data.reviewStatus === 'accepted');
    expect(decisions).toHaveLength(2);
    expect(decisions.map((c: any) => c[0].where.id.in.length)).toEqual([2, 2]);
    expect(writes.update).not.toHaveBeenCalled();
  });
});

describe('bulk reject of a large model (#533)', () => {
  it('marks N fields with a shared updateMany; each keeps its own fragment', async () => {
    const { prisma, service, id, document } = await setup(largeModel(1, 301));
    // All but one: a dataset without fields is not a valid model
    const ids = prisma.elements.filter((e: any) => e.key.startsWith('big_0.') && e.key !== 'big_0.col_0').map((e: any) => e.id);
    const writes = spy(prisma);
    const result: any = await service.bulk(id, { action: 'reject', ids } as any, 1, asAdmin(USER));
    expect(result).toMatchObject({ changed: 300, modelVersion: 2 });

    const shared = writes.updateMany.mock.calls.filter((c: any) => c[0].data.reviewStatus === 'rejected');
    expect(shared).toHaveLength(1);
    expect((shared[0][0] as any).where.id.in).toHaveLength(300);
    expect((shared[0][0] as any).data).toEqual({ reviewStatus: 'rejected', inModel: false, decidedAt: expect.any(Date), decidedByUserId: USER });
    // The only per-row writes are the fragments
    expect(writes.update).toHaveBeenCalledTimes(300);
    expect(writes.update.mock.calls.every((c: any) => Object.keys(c[0].data).join() === 'proposal')).toBe(true);
    expect(writes.transaction).toHaveBeenCalledWith(expect.any(Function), BULK_TRANSACTION_OPTIONS);

    const rejected = prisma.elements.filter((e: any) => e.key.startsWith('big_0.') && e.key !== 'big_0.col_0');
    expect(rejected).toHaveLength(300);
    for (const e of rejected) {
      expect(e).toMatchObject({ reviewStatus: 'rejected', inModel: false, decidedByUserId: USER });
      expect(e.proposal.fragment.name).toBe(e.key.slice('big_0.'.length));
    }
    const big = document().semantic_model[0].datasets.find((d: any) => d.name === 'big_0');
    expect(big.fields.map((f: any) => f.name)).toEqual(['col_0']);
  });

  it('takes the children of a rejected dataset out of the model without deciding them', async () => {
    const { prisma, service, id, row } = await setup(largeModel(1, 50));
    const writes = spy(prisma);
    await service.bulk(id, { action: 'reject', ids: [row('dataset', 'big_0').id] } as any, 1, asAdmin(USER));

    expect(row('dataset', 'big_0')).toMatchObject({ reviewStatus: 'rejected', inModel: false, decidedByUserId: USER });
    expect(row('dataset', 'big_0').proposal.fragment.name).toBe('big_0');
    const children = prisma.elements.filter((e: any) => e.key.startsWith('big_0.'));
    expect(children).toHaveLength(50);
    for (const c of children) {
      expect(c).toMatchObject({ reviewStatus: 'needs_review', inModel: false, decidedAt: null, decidedByUserId: null, proposal: null });
    }
    const childWrite = writes.updateMany.mock.calls.filter((c: any) => Object.keys(c[0].data).join() === 'inModel');
    expect(childWrite).toHaveLength(1);
    expect((childWrite[0][0] as any).where.id.in).toHaveLength(50);
  });
});

describe('statements over more than 5,000 ids (#533)', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);

  it('deleteRejected deletes in two statements', async () => {
    const { prisma, service, id } = await setup();
    for (let i = 0; i < 5001; i += 1) {
      prisma.elements.push({ ...prisma.elements[0], id: randomUUID(), kind: 'field', key: `orders.gone_${i}`, reviewStatus: 'rejected', inModel: false });
    }
    const writes = spy(prisma);
    const result: any = await service.bulk(id, { action: 'delete_rejected' } as any, 1, asAdmin(USER));
    expect(result.deleted).toBe(5001);
    expect(writes.deleteMany).toHaveBeenCalledTimes(2);
    expect(writes.deleteMany.mock.calls.map((c: any) => c[0].where.id.in.length)).toEqual([5000, 1]);
    expect(writes.transaction).toHaveBeenCalledWith(expect.any(Function), BULK_TRANSACTION_OPTIONS);
    expect(prisma.elements.some((e: any) => e.key.startsWith('orders.gone_'))).toBe(false);
  });

  it('applyReconcilePlan writes each id list in two statements and creates in thousands', async () => {
    const prisma = createFakePrisma();
    const writes = spy(prisma);
    const empty: ReconcilePlan = { create: [], remove: [], rename: [], reinstate: [], edited: [], joinEdited: [], formulaEdited: [] };
    const run = (plan: Partial<ReconcilePlan>) => applyReconcilePlan(prisma, 'm1', { ...empty, ...plan }, { origin: 'user' });
    const sizes = (s: jest.SpyInstance) => s.mock.calls.map((c: any) => c[0].where.id.in.length);

    await run({ remove: many(5001) });
    expect(sizes(writes.deleteMany)).toEqual([5000, 1]);
    for (const list of ['edited', 'joinEdited', 'formulaEdited'] as const) {
      writes.updateMany.mockClear();
      await run({ [list]: many(5001) });
      expect(sizes(writes.updateMany)).toEqual([5000, 1]);
    }
    // Reinstating is two different updates, each over the two parts
    writes.updateMany.mockClear();
    await run({ reinstate: many(5001) });
    expect(sizes(writes.updateMany)).toEqual([5000, 5000, 1, 1]);
    await run({ create: Array.from({ length: 2001 }, (_, i) => ({ kind: 'field' as const, key: `t.c${i}` })) });
    expect(writes.createMany.mock.calls.map((c: any) => c[0].data.length)).toEqual([1000, 1000, 1]);
    expect(prisma.elements).toHaveLength(2001);
  });
});

describe('writeGenerationRows in sets (#533)', () => {
  it('writes rows with identical data in one updateMany and keeps accepted and edited rows', async () => {
    const prisma = createFakePrisma();
    const rows: GenerationElementRow[] = Array.from({ length: 2000 }, (_, i) => ({
      kind: 'field',
      key: `t.c${i}`,
      origin: 'generated',
      evidence: {},
    }));
    await writeGenerationRows(prisma, 'm1', 'run-1', rows);
    Object.assign(prisma.elements[0], { reviewStatus: 'accepted' });
    Object.assign(prisma.elements[1], { editedByUser: true });
    const next = rows.map((r, i) => (i === 2 ? { ...r, evidence: { distinctCount: 3 } } : r));
    next.push({ kind: 'field', key: 't.new', origin: 'generated', evidence: {} });
    const writes = spy(prisma);

    const out = await writeGenerationRows(prisma, 'm1', 'run-2', next);

    expect(out).toEqual({ created: 1, updated: 1998, kept: 2 });
    expect(writes.update).not.toHaveBeenCalled();
    expect(writes.updateMany.mock.calls.map((c: any) => c[0].where.id.in.length)).toEqual([1, 1997]);
    expect(prisma.elements[0]).toMatchObject({ runId: 'run-1', reviewStatus: 'accepted' });
    expect(prisma.elements[1]).toMatchObject({ runId: 'run-1', editedByUser: true });
    expect(prisma.elements[2]).toMatchObject({ runId: 'run-2', evidence: { distinctCount: 3 }, proposal: null });
    expect(prisma.elements[3]).toMatchObject({ runId: 'run-2', evidence: {}, inModel: true });
    expect(prisma.elements).toHaveLength(2001);
  });
});

describe('a transaction that times out (#533)', () => {
  /** The write answers 503 BULK_TIMEOUT: no audit row, no state change. */
  async function refused(prisma: any, write: () => Promise<unknown>) {
    const before = state(prisma);
    timeOut(prisma);
    await expectBulkTimeout(write());
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), BULK_TRANSACTION_OPTIONS);
    expect(prisma.audits).toHaveLength(0);
    expect(state(prisma)).toBe(before);
  }

  it('bulk accept and bulk reject', async () => {
    const { prisma, service, id, row } = await setup();
    await refused(prisma, () => service.bulk(id, ACCEPT_ALL as any, 1, asAdmin(USER)));
    await refused(prisma, () => service.bulk(id, { action: 'reject', ids: [row('metric', 'order_count').id] } as any, 1, asAdmin(USER)));
  });

  it('delete_rejected and add_synonyms', async () => {
    const { prisma, service, id, row } = await setup();
    await refused(prisma, () =>
      service.bulk(id, { action: 'add_synonyms', items: [{ elementId: row('field', 'orders.amount').id, synonyms: ['sales'] }] } as any, 1, asAdmin(USER)),
    );
    Object.assign(row('field', 'customers.region'), { reviewStatus: 'rejected', inModel: false });
    await refused(prisma, () => service.bulk(id, { action: 'delete_rejected' } as any, 1, asAdmin(USER)));
  });

  it('the first rows of a model that has none, with limits of their own', async () => {
    const { prisma, service, id } = await setup();
    prisma.elements.splice(0);
    timeOut(prisma);
    await expectBulkTimeout(service.ensureRows(id));
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 40_000 });
    expect(prisma.elements).toHaveLength(0);
  });

  it('single element review', async () => {
    const { prisma, service, id, row } = await setup();
    await refused(prisma, () => service.review(id, row('metric', 'order_count').id, 'rejected', 1, USER));
  });

  it('resolveProposal', async () => {
    const { prisma, service, id, row } = await setup();
    Object.assign(row('field', 'orders.amount'), {
      proposal: { kind: 'field', key: 'orders.amount', dataset: 'orders', index: 2, fragment: field('amount', { label: 'New' }), source: 'regeneration', runId: 'r' },
    });
    for (const action of ['apply', 'dismiss'] as const) {
      await refused(prisma, () => service.resolveProposal(id, row('field', 'orders.amount').id, action, 1, asAdmin(USER)));
    }
  });

  it('PATCH of the model', async () => {
    const { prisma, id } = await setup();
    const models = new SemanticModelsService(prisma);
    const next = JSON.parse(JSON.stringify(prisma.models[0].model));
    next.semantic_model[0].metrics[0].name = 'revenue';
    await refused(prisma, () => models.update(id, { model: next }, asAdmin(USER), 1));
  });

  it('passes other errors through unchanged', async () => {
    const { prisma, service, id } = await setup();
    const before = state(prisma);
    const error = timeOut(prisma, 'P2025');
    expect(await caught(service.bulk(id, ACCEPT_ALL as any, 1, asAdmin(USER)))).toBe(error);
    expect(state(prisma)).toBe(before);
  });

  it('keeps 409 MODEL_VERSION_STALE thrown inside the transaction', async () => {
    const { prisma, service, id } = await setup();
    // Another writer moved the version between the check and the transaction
    prisma.semanticModel.updateMany = async () => ({ count: 0 });
    const writes = spy(prisma);
    const error = await caught(service.bulk(id, ACCEPT_ALL as any, 1, asAdmin(USER)));
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'MODEL_VERSION_STALE' });
    expect(writes.transaction).toHaveBeenCalledTimes(1);
    expect(writes.updateMany).not.toHaveBeenCalled();
    expect(prisma.audits).toHaveLength(0);
  });
});
