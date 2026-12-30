import { HttpException } from '@nestjs/common';
import { SemanticModelElementsService, parseModelVersion } from '../semantic-model-elements.service';
import { SemanticModelsService } from '../../semantic-models.service';
import { buildGenerationRows, datasetEvidence, writeGenerationRows } from '../generation-elements';
import { createFakePrisma } from './fake-prisma';
import { expr, shopModel } from './fixtures';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { asAdmin } from '../../../../test/helpers/people';

const USER = '00000000-0000-4000-8000-000000000001';

async function setup(raw: any = shopModel()) {
  // Store the document the way a write stores it: fixed by the structural
  // validator, then normalized for Ossie (SMQ.4: Knecta values in custom_extensions)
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

/** The bulk result as the HTTP body: one shape per action, read loosely in tests. */
const bulkAny = (service: SemanticModelElementsService, ...args: Parameters<SemanticModelElementsService['bulk']>): Promise<any> =>
  service.bulk(...args);

async function status(p: Promise<unknown>): Promise<{ status: number; body: any }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
  throw new Error('expected an HTTP error');
}

describe('SemanticModelElementsService (SMQ.5)', () => {
  it('creates rows lazily for a model that has none, origin imported', async () => {
    const { prisma } = await setup();
    expect(prisma.elements).toHaveLength(3 + 9 + 1 + 3);
    expect(prisma.elements.every((e: any) => e.origin === 'imported' && e.reviewStatus === 'needs_review' && e.checkStatus === 'not_checked')).toBe(true);
  });

  it('rejects then accepts a metric and the document round-trips byte for byte', async () => {
    const { service, id, row, version, document } = await setup();
    const before = JSON.stringify(document());

    const rejected = await service.review(id, row('metric', 'order_count').id, 'rejected', 1, USER);
    expect(rejected.modelVersion).toBe(2);
    expect(document().semantic_model[0].metrics.map((m: any) => m.name)).toEqual(['total_revenue', 'customer_count']);
    expect(row('metric', 'order_count')).toMatchObject({ reviewStatus: 'rejected', inModel: false, decidedByUserId: USER });
    expect(row('metric', 'order_count').proposal.fragment.name).toBe('order_count');

    await service.review(id, row('metric', 'order_count').id, 'accepted', version(), USER);
    expect(version()).toBe(3);
    expect(JSON.stringify(document())).toBe(before);
    expect(row('metric', 'order_count')).toMatchObject({ reviewStatus: 'accepted', inModel: true, proposal: null });
  });

  it('refuses a restore that would break the Ossie schema with 422 and leaves the document as it was', async () => {
    const { service, id, row, version, document, prisma } = await setup();
    await service.review(id, row('metric', 'order_count').id, 'rejected', 1, USER);
    const before = JSON.stringify(document());
    // A stored fragment the Ossie 0.1.1 schema does not allow (unknown key)
    row('metric', 'order_count').proposal.fragment.not_an_ossie_key = true;

    const res = await status(service.review(id, row('metric', 'order_count').id, 'accepted', version(), USER));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('OSSIE_SCHEMA_INVALID');
    expect(res.body.details.problems.length).toBeGreaterThan(0);
    expect(JSON.stringify(document())).toBe(before);
    expect(version()).toBe(2);
    expect(row('metric', 'order_count')).toMatchObject({ reviewStatus: 'rejected', inModel: false });
    expect(prisma.models[0].specValid).toBe(true);
  });

  it('stores the Ossie schema result with a document change', async () => {
    const { service, id, row, document, prisma } = await setup();
    await service.review(id, row('metric', 'order_count').id, 'rejected', 1, USER);
    expect(document().version).toBe('0.1.1');
    expect(prisma.models[0]).toMatchObject({ specVersion: '0.1.1', specValid: true, specProblems: [] });
  });

  it('accepting an element in the model changes only its status', async () => {
    const { service, id, row, document } = await setup();
    const before = JSON.stringify(document());
    await service.review(id, row('dataset', 'orders').id, 'accepted', 1, USER);
    expect(JSON.stringify(document())).toBe(before);
    expect(row('dataset', 'orders').reviewStatus).toBe('accepted');
  });

  it('answers 409 MODEL_VERSION_STALE for a stale version, 428 without one', async () => {
    const { service, id, row, prisma } = await setup();
    const stale = await status(service.review(id, row('metric', 'order_count').id, 'rejected', 7, USER));
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('MODEL_VERSION_STALE');
    const missing = await status(service.review(id, row('metric', 'order_count').id, 'rejected', undefined, USER));
    expect(missing.status).toBe(428);
    expect(prisma.audits).toHaveLength(0);
  });

  it('refuses a rejection that would leave a dangling reference, with the keys', async () => {
    const { service, id, row, version, document } = await setup();
    const before = JSON.stringify(document());
    const field = await status(service.review(id, row('field', 'orders.amount').id, 'rejected', 1, USER));
    expect(field.status).toBe(409);
    expect(field.body.code).toBe('ELEMENT_REFERENCED');
    expect(field.body.details.conflicts).toEqual([{ key: 'orders.amount', kind: 'field', reason: 'referenced', keys: ['total_revenue'] }]);

    const dataset = await status(service.review(id, row('dataset', 'customers').id, 'rejected', 1, USER));
    expect(dataset.body.details.conflicts[0].keys).toEqual(['orders_to_customers', 'customer_count']);
    expect(version()).toBe(1);
    expect(JSON.stringify(document())).toBe(before);
  });

  it('rejects a dataset with its fields, and restores both', async () => {
    const { service, id, row, version, document, prisma } = await setup();
    const before = JSON.stringify(document());
    await service.review(id, row('dataset', 'notes').id, 'rejected', 1, USER);
    expect(document().semantic_model[0].datasets.map((d: any) => d.name)).toEqual(['customers', 'orders']);
    expect(row('field', 'notes.body')).toMatchObject({ inModel: false, reviewStatus: 'needs_review' });

    // A field of the rejected dataset cannot come back alone
    const alone = await status(service.review(id, row('field', 'notes.body').id, 'accepted', version(), USER));
    expect(alone.status).toBe(409);
    expect(alone.body.details.conflicts[0]).toMatchObject({ reason: 'parent_missing', keys: ['notes'] });

    await service.review(id, row('dataset', 'notes').id, 'accepted', version(), USER);
    expect(JSON.stringify(document())).toBe(before);
    expect(row('field', 'notes.body')).toMatchObject({ inModel: true, reviewStatus: 'needs_review' });
    expect(prisma.elements).toHaveLength(16);
  });

  it('answers 422 when a rejection would leave the document invalid', async () => {
    const { service, id, row } = await setup();
    await service.review(id, row('field', 'notes.body').id, 'rejected', 1, USER);
    const last = await status(service.review(id, row('field', 'notes.note_id').id, 'rejected', 2, USER));
    expect(last.status).toBe(422);
    expect(last.body.code).toBe('MODEL_INVALID');
  });

  describe('bulk', () => {
    it('accept with a filter accepts only elements whose checks passed', async () => {
      const { service, id, prisma, row, version } = await setup();
      row('metric', 'total_revenue').checkStatus = 'passed';
      row('metric', 'order_count').checkStatus = 'failed';
      const result = await service.bulk(id, { action: 'accept', kind: ['metric'], filter: {} }, 1, asAdmin(USER));
      expect(result).toMatchObject({ changed: 1, keys: ['total_revenue'], modelVersion: 2 });
      expect(prisma.elements.filter((e: any) => e.reviewStatus === 'accepted').map((e: any) => e.key)).toEqual(['total_revenue']);
      expect(version()).toBe(2);
      // with ids, the check status does not matter
      await service.bulk(id, { action: 'accept', ids: [row('metric', 'order_count').id] }, 2, asAdmin(USER));
      expect(row('metric', 'order_count').reviewStatus).toBe('accepted');
    });

    it('reject is all or nothing, and rejects dependants before what they use', async () => {
      const { service, id, row, document, version } = await setup();
      const refused = await status(
        service.bulk(id, { action: 'reject', ids: [row('field', 'orders.amount').id, row('metric', 'order_count').id] }, 1, asAdmin(USER)),
      );
      expect(refused.status).toBe(409);
      expect(document().semantic_model[0].metrics).toHaveLength(3);
      expect(version()).toBe(1);

      const ok = await service.bulk(
        id,
        { action: 'reject', ids: [row('field', 'orders.amount').id, row('metric', 'total_revenue').id] },
        1,
        asAdmin(USER),
      );
      expect(ok).toMatchObject({ changed: 2 });
      expect(document().semantic_model[0].metrics.map((m: any) => m.name)).toEqual(['order_count', 'customer_count']);
    });

    it('delete_rejected removes only rejected rows and never touches the document', async () => {
      const { service, id, prisma, row, document } = await setup();
      await service.review(id, row('dataset', 'orders').id, 'accepted', 1, USER);
      await service.bulk(id, { action: 'reject', ids: [row('metric', 'order_count').id, row('metric', 'customer_count').id] }, 2, asAdmin(USER));
      const doc = JSON.stringify(document());
      const accepted = prisma.elements.filter((e: any) => e.reviewStatus === 'accepted').map((e: any) => e.id);

      const result = await service.bulk(id, { action: 'delete_rejected' }, 3, asAdmin(USER));
      expect(result).toMatchObject({ deleted: 2, modelVersion: 4 });
      expect(row('metric', 'order_count')).toBeUndefined();
      expect(row('metric', 'customer_count')).toBeUndefined();
      expect(JSON.stringify(document())).toBe(doc);
      expect(prisma.elements).toHaveLength(14);
      expect(prisma.elements.filter((e: any) => e.reviewStatus === 'accepted').map((e: any) => e.id)).toEqual(accepted);
    });

    describe('accept all of datasets and fields (#466)', () => {
      const DS_FIELDS = { kind: ['dataset', 'field'] as any };

      it('accepts every dataset and field still to review, never relationships or metrics', async () => {
        const { service, id, prisma, document } = await setup();
        const before = JSON.stringify(document());
        const result = await bulkAny(service, id, { action: 'accept', filter: { ...DS_FIELDS, reviewStatus: ['needs_review'] } } as any, 1, asAdmin(USER));
        expect(result).toMatchObject({ dryRun: false, changed: 12, modelVersion: 2, counts: { dataset: 3, field: 9, relationship: 0, metric: 0, total: 12 } });
        const byKind = (k: string) => prisma.elements.filter((e: any) => e.kind === k).map((e: any) => e.reviewStatus);
        expect(byKind('dataset').every((s: string) => s === 'accepted')).toBe(true);
        expect(byKind('field').every((s: string) => s === 'accepted')).toBe(true);
        expect(byKind('relationship').every((s: string) => s === 'needs_review')).toBe(true);
        expect(byKind('metric').every((s: string) => s === 'needs_review')).toBe(true);
        expect(JSON.stringify(document())).toBe(before);
      });

      it('a dataset filter takes the dataset and its fields only', async () => {
        const { service, id, prisma } = await setup();
        const result = await bulkAny(service, id, { action: 'accept', filter: { ...DS_FIELDS, dataset: 'orders' } } as any, 1, asAdmin(USER));
        expect(result.counts).toEqual({ dataset: 1, field: 4, relationship: 0, metric: 0, total: 5 });
        expect(prisma.elements.filter((e: any) => e.reviewStatus === 'accepted').map((e: any) => e.key).sort()).toEqual(
          ['orders', 'orders.amount', 'orders.customer_id', 'orders.order_date', 'orders.order_id'],
        );
      });

      it('a single kind narrows the scope', async () => {
        const { service, id } = await setup();
        const dry = await bulkAny(service, id, { action: 'accept', filter: { kind: ['dataset'] }, dryRun: true } as any, undefined, asAdmin(USER));
        expect(dry.counts).toEqual({ dataset: 3, field: 0, relationship: 0, metric: 0, total: 3 });
      });

      it('leaves failed checks out unless includeFailedChecks, and counts them', async () => {
        const { service, id, row } = await setup();
        row('field', 'orders.amount').checkStatus = 'failed';
        row('dataset', 'notes').checkStatus = 'inconclusive';
        const off = await bulkAny(service, id, { action: 'accept', filter: DS_FIELDS, dryRun: true } as any, undefined, asAdmin(USER));
        expect(off.counts.total).toBe(10);
        expect(off.excluded).toEqual({ failedChecks: 2, rejected: 0 });

        const on = await bulkAny(service, id, { action: 'accept', filter: DS_FIELDS, includeFailedChecks: true, dryRun: true } as any, undefined, asAdmin(USER));
        expect(on.counts.total).toBe(12);
        expect(on.excluded).toEqual({ failedChecks: 0, rejected: 0 });

        await bulkAny(service, id, { action: 'accept', filter: DS_FIELDS }, 1, asAdmin(USER));
        expect(row('field', 'orders.amount').reviewStatus).toBe('needs_review');
        expect(row('dataset', 'notes').reviewStatus).toBe('needs_review');
        await bulkAny(service, id, { action: 'accept', filter: DS_FIELDS, includeFailedChecks: true }, 2, asAdmin(USER));
        expect(row('field', 'orders.amount').reviewStatus).toBe('accepted');
        expect(row('dataset', 'notes').reviewStatus).toBe('accepted');
      });

      it('rejected elements stay rejected, and so do the fields of a rejected dataset', async () => {
        const { service, id, row, document } = await setup();
        await service.review(id, row('dataset', 'notes').id, 'rejected', 1, USER);
        await service.review(id, row('field', 'customers.region').id, 'rejected', 2, USER);
        const dry = await bulkAny(service, 
          id,
          { action: 'accept', filter: { ...DS_FIELDS, reviewStatus: ['needs_review', 'rejected'] }, includeFailedChecks: true, dryRun: true } as any,
          3,
          asAdmin(USER),
        );
        // notes, customers.region, and the two fields that left with notes
        expect(dry.excluded).toEqual({ failedChecks: 0, rejected: 4 });
        expect(dry.counts).toEqual({ dataset: 2, field: 6, relationship: 0, metric: 0, total: 8 });

        const applied = await bulkAny(service, id, { action: 'accept', filter: DS_FIELDS, includeFailedChecks: true }, 3, asAdmin(USER));
        expect(applied.counts).toEqual(dry.counts);
        expect(row('dataset', 'notes')).toMatchObject({ reviewStatus: 'rejected', inModel: false });
        expect(row('field', 'customers.region')).toMatchObject({ reviewStatus: 'rejected', inModel: false });
        expect(row('field', 'notes.body')).toMatchObject({ reviewStatus: 'needs_review', inModel: false });
        expect(document().semantic_model[0].datasets.map((d: any) => d.name)).toEqual(['customers', 'orders']);
      });

      it('dry run counts equal the applied counts, and a dry run writes nothing', async () => {
        const { service, id, prisma, row, version, document } = await setup();
        row('field', 'customers.name').checkStatus = 'failed';
        row('dataset', 'customers').reviewStatus = 'accepted';
        const snapshot = JSON.stringify(prisma.elements);
        const doc = JSON.stringify(document());
        const dry = await bulkAny(service, id, { action: 'accept', filter: DS_FIELDS, dryRun: true } as any, undefined, asAdmin(USER));
        expect(dry).toEqual({
          dryRun: true,
          modelVersion: 1,
          counts: { dataset: 2, field: 8, relationship: 0, metric: 0, total: 10 },
          excluded: { failedChecks: 1, rejected: 0 },
        });
        expect(JSON.stringify(prisma.elements)).toBe(snapshot);
        expect(JSON.stringify(document())).toBe(doc);
        expect(version()).toBe(1);
        expect(prisma.audits).toHaveLength(0);

        const applied = await bulkAny(service, id, { action: 'accept', filter: DS_FIELDS }, 1, asAdmin(USER));
        expect(applied.counts).toEqual(dry.counts);
        expect(applied.excluded).toEqual(dry.excluded);
        expect((applied as any).changed).toBe(dry.counts.total);
      });

      it('a dry run with a stale If-Match is 409, and the applied action needs If-Match', async () => {
        const { service, id, prisma } = await setup();
        const stale = await status(bulkAny(service, id, { action: 'accept', filter: DS_FIELDS, dryRun: true } as any, 4, asAdmin(USER)));
        expect(stale.status).toBe(409);
        expect(stale.body.code).toBe('MODEL_VERSION_STALE');
        const staleApply = await status(bulkAny(service, id, { action: 'accept', filter: DS_FIELDS }, 4, asAdmin(USER)));
        expect(staleApply.status).toBe(409);
        const missing = await status(bulkAny(service, id, { action: 'accept', filter: DS_FIELDS }, undefined, asAdmin(USER)));
        expect(missing.status).toBe(428);
        expect(prisma.elements.every((e: any) => e.reviewStatus === 'needs_review')).toBe(true);
        expect(prisma.audits).toHaveLength(0);
      });

      it('audits ids, keys and counts only', async () => {
        const { service, id, prisma } = await setup();
        await bulkAny(service, id, { action: 'accept', filter: { ...DS_FIELDS, dataset: 'notes' } }, 1, asAdmin(USER));
        expect(prisma.audits).toHaveLength(1);
        expect(prisma.audits[0].meta).toMatchObject({
          action: 'bulk_accept',
          count: 3,
          counts: { dataset: 1, field: 2, relationship: 0, metric: 0, total: 3 },
          excluded: { failedChecks: 0, rejected: 0 },
          includeFailedChecks: false,
        });
        expect(Object.keys(prisma.audits[0].meta).sort()).toEqual(
          ['action', 'count', 'counts', 'documentChanged', 'elementIds', 'excluded', 'includeFailedChecks', 'keys', 'modelVersion', 'reviewStatus', 'semanticModelId'],
        );
      });
    });

    it('delete_rejected also removes the fields that left with a rejected dataset', async () => {
      const { service, id, prisma, row } = await setup();
      await service.review(id, row('dataset', 'notes').id, 'rejected', 1, USER);
      await service.bulk(id, { action: 'delete_rejected', kind: ['dataset'] }, 2, asAdmin(USER));
      expect(prisma.elements.some((e: any) => e.key.startsWith('notes'))).toBe(false);
      expect(prisma.elements).toHaveLength(13);
    });
  });

  it('lists elements with summaries, filters and paging, and counts them', async () => {
    const { service, id, row } = await setup();
    await service.review(id, row('metric', 'order_count').id, 'rejected', 1, USER);
    const page = await service.list(id, { kind: 'metric', page: 1, pageSize: 50 } as any);
    expect(page.total).toBe(3);
    const revenue = page.items.find((i: any) => i.key === 'total_revenue')!;
    expect(revenue.summary).toEqual({ expression: 'SUM(orders.amount)', description: 'Revenue', synonyms: [] });
    const rejected = page.items.find((i: any) => i.key === 'order_count')!;
    expect(rejected).toMatchObject({ inModel: false, reviewStatus: 'rejected', summary: { expression: 'COUNT(DISTINCT orders.order_id)' } });

    const orders = await service.list(id, { dataset: 'orders', page: 1, pageSize: 2 } as any);
    expect(orders.total).toBe(1 + 4 + 1);
    expect(orders.items).toHaveLength(2);
    expect(orders.totalPages).toBe(3);

    const summary = await service.summary(id);
    expect(summary).toMatchObject({ total: 16, rejected: 1, needs_review: 15, modelVersion: 2 });
    expect(summary.byKind.metric).toMatchObject({ total: 3, rejected: 1, checks: { not_checked: 3 } });
  });

  it('lists the question and synonyms of a metric and finds it by its question (SMQ.11)', async () => {
    const raw = shopModel();
    raw.semantic_model[0].metrics[0].ai_context = {
      synonyms: ['sales', 'turnover'],
      examples: ['What was revenue last quarter?', 'Revenue by region'],
    };
    const { service, id } = await setup(raw);
    const all = await service.list(id, { kind: 'metric', page: 1, pageSize: 50 } as any);
    const revenue = all.items.find((i: any) => i.key === 'total_revenue')!;
    expect(revenue.summary).toMatchObject({ question: 'What was revenue last quarter?', synonyms: ['sales', 'turnover'] });
    expect(all.items.find((i: any) => i.key === 'order_count')!.summary).not.toHaveProperty('question');

    const byQuestion = await service.list(id, { kind: 'metric', q: 'last QUARTER', page: 1, pageSize: 50 } as any);
    expect(byQuestion.items.map((i: any) => i.key)).toEqual(['total_revenue']);
    const byKey = await service.list(id, { kind: 'metric', q: 'order_c', page: 1, pageSize: 50 } as any);
    expect(byKey.items.map((i: any) => i.key)).toEqual(['order_count']);
  });

  it('finds datasets and fields by display name, description and synonyms, and counts each dataset with its fields (SMQ.12)', async () => {
    const raw = shopModel();
    raw.semantic_model[0].datasets[1].fields[3].ai_context.synonyms = ['purchase date'];
    raw.semantic_model[0].datasets[0].description = 'People who buy';
    const { service, id, row } = await setup(raw);
    await service.review(id, row('field', 'orders.amount').id, 'accepted', 1, USER);

    const bySynonym = await service.list(id, { kind: 'dataset', q: 'PURCHASE', page: 1, pageSize: 50 } as any);
    expect(bySynonym.items.map((i: any) => i.key)).toEqual(['orders']);
    const fieldBySynonym = await service.list(id, { kind: 'field', q: 'purchase', page: 1, pageSize: 50 } as any);
    expect(fieldBySynonym.items.map((i: any) => i.key)).toEqual(['orders.order_date']);
    const byFieldName = await service.list(id, { kind: 'dataset', q: 'note_id', page: 1, pageSize: 50 } as any);
    expect(byFieldName.items.map((i: any) => i.key)).toEqual(['notes']);
    const byDescription = await service.list(id, { kind: 'dataset', q: 'who buy', page: 1, pageSize: 50 } as any);
    expect(byDescription.items.map((i: any) => i.key)).toEqual(['customers']);

    const all = await service.list(id, { kind: 'dataset', page: 1, pageSize: 50 } as any);
    const orders = all.items.find((i: any) => i.key === 'orders') as any;
    expect(orders.reviewCounts).toEqual({ total: 5, needs_review: 4, accepted: 1, rejected: 0 });
    expect((all.items.find((i: any) => i.key === 'notes') as any).reviewCounts).toEqual({ total: 3, needs_review: 3, accepted: 0, rejected: 0 });
    const fields = await service.list(id, { kind: 'field', dataset: 'orders', page: 1, pageSize: 50 } as any);
    expect(fields.items.every((i: any) => !('reviewCounts' in i))).toBe(true);
  });

  it('audits ids, keys and counts only', async () => {
    const { service, id, row, prisma } = await setup();
    await service.review(id, row('metric', 'order_count').id, 'rejected', 1, USER);
    expect(prisma.audits).toHaveLength(1);
    const a = prisma.audits[0];
    expect(a).toMatchObject({ action: 'semantic_model.element_reviewed', targetType: 'semantic_model', targetId: id });
    expect(a.meta).toEqual({
      semanticModelId: id,
      action: 'review',
      reviewStatus: 'rejected',
      count: 1,
      elementIds: [row('metric', 'order_count').id],
      keys: ['order_count'],
      documentChanged: true,
      modelVersion: 2,
    });
    expect(JSON.stringify(a.meta)).not.toContain('COUNT(');
  });
});

describe('PATCH /semantic-models/:id reconciles rows (SMQ.5)', () => {
  it('renames, adds and removes rows and marks edits, keeping review state', async () => {
    const { prisma, service, id, row } = await setup();
    await service.review(id, row('metric', 'total_revenue').id, 'accepted', 1, USER);
    const keptId = row('metric', 'total_revenue').id;
    const models = new SemanticModelsService(prisma);
    const next = JSON.parse(JSON.stringify(prisma.models[0].model));
    const def = next.semantic_model[0];
    def.metrics[0].name = 'revenue'; // rename
    def.metrics.push({ name: 'avg_amount', expression: expr('AVG(orders.amount)') }); // add
    def.metrics = def.metrics.filter((m: any) => m.name !== 'customer_count'); // remove
    def.datasets[1].fields[2].description = 'Amount'; // edit
    prisma.models[0].connection = null;

    await models.update(id, { model: next }, asAdmin(USER), 2);
    expect(prisma.models[0].modelVersion).toBe(3);
    expect(row('metric', 'revenue')).toMatchObject({ id: keptId, reviewStatus: 'accepted', editedByUser: true });
    expect(row('metric', 'avg_amount')).toMatchObject({ origin: 'user', reviewStatus: 'needs_review' });
    expect(row('metric', 'customer_count')).toBeUndefined();
    expect(row('field', 'orders.amount').editedByUser).toBe(true);
    expect(row('field', 'orders.order_id').editedByUser).toBe(false);

    const stale = await status(models.update(id, { model: next }, asAdmin(USER), 2));
    expect(stale.status).toBe(409);
  });
});

describe('generation rows (SMQ.5)', () => {
  it('sets relationship origin from the candidates and never overwrites accepted or edited rows', async () => {
    const doc = shopModel();
    const candidate = {
      fromSchema: 'public', fromTable: 'orders', fromColumns: ['customer_id'],
      toSchema: 'public', toTable: 'customers', toColumns: ['customer_id'],
      source: 'value_overlap', confidence: 'high', namingScore: 0.9,
      overlap: { overlapRatio: 1, childDistinctCount: 3, parentDistinctCount: 3, nullRatio: 0, childSampleSize: 3, cardinality: 'one_to_many' },
    } as any;
    const rows = buildGenerationRows(doc, [candidate]);
    expect(rows.find((r) => r.kind === 'relationship')).toEqual({
      kind: 'relationship',
      key: 'orders_to_customers',
      origin: 'inferred',
      evidence: {
        candidateSource: 'value_overlap',
        confidence: 'high',
        namingScore: 0.9,
        overlap: { overlapRatio: 1, childDistinctCount: 3, parentDistinctCount: 3, nullRatio: 0, childSampleSize: 3, cardinality: 'one_to_many' },
      },
    });
    expect(buildGenerationRows(doc, [{ ...candidate, source: 'database_constraint' }]).find((r) => r.kind === 'relationship')!.origin).toBe('declared');
    expect(buildGenerationRows(doc, []).find((r) => r.kind === 'relationship')!.origin).toBe('model_suggested');
    expect(rows.filter((r) => r.kind !== 'relationship').every((r) => r.origin === 'generated')).toBe(true);

    const prisma = createFakePrisma();
    const first = await writeGenerationRows(prisma, 'm1', 'run-1', rows);
    expect(first.created).toBe(16);
    const accepted = prisma.elements.find((e: any) => e.key === 'total_revenue');
    accepted.reviewStatus = 'accepted';
    accepted.evidence = { kept: 1 };
    const edited = prisma.elements.find((e: any) => e.key === 'orders.amount');
    edited.editedByUser = true;
    const second = await writeGenerationRows(prisma, 'm1', 'run-2', rows);
    expect(second).toEqual({ created: 0, updated: 14, kept: 2 });
    expect(accepted).toMatchObject({ runId: 'run-1', evidence: { kept: 1 } });
    expect(prisma.elements.find((e: any) => e.key === 'total_revenue')).toMatchObject({ runId: 'run-1', reviewStatus: 'accepted' });
    expect(prisma.elements.find((e: any) => e.key === 'orders.amount')).toMatchObject({ runId: 'run-1' });
    expect(prisma.elements.find((e: any) => e.key === 'orders.order_id')).toMatchObject({ runId: 'run-2' });
  });
});

describe('generation evidence of datasets and fields (SMQ.12)', () => {
  it('copies the profile counts, never a value', () => {
    const profile: any = {
      table: 'public.orders', schema: 'public', name: 'orders', status: 'profiled', comment: null,
      rowCountEstimate: 1200, sampledRows: 1000, sampleRowsLimit: 1000, foreignKeys: [],
      declaredUniqueKeys: [['order_id']], uniqueKeyCandidates: ['order_number'],
      columns: [
        { name: 'order_date', dataType: 'date', kind: 'temporal', isPrimaryKey: false, isNullable: false, comment: null, status: 'profiled',
          distinctCount: 365, emptyCount: 0, emptyShare: 0, isUnique: false, allEmpty: false, min: '2023-01-02', max: '2026-01-01', dateFormat: null, sampleValues: [] },
        { name: 'amount', dataType: 'numeric', kind: 'numeric', isPrimaryKey: false, isNullable: true, comment: null, status: 'profiled',
          distinctCount: 900, emptyCount: 10, emptyShare: 0.01, isUnique: false, allEmpty: false, min: '1', max: '999', dateFormat: null, sampleValues: ['secret'] },
      ],
    };
    const rows = buildGenerationRows(shopModel(), [], [], [profile]);
    expect(rows.find((r) => r.kind === 'dataset' && r.key === 'orders')!.evidence).toEqual({
      profileStatus: 'profiled',
      rowCountEstimate: 1200,
      sampledRows: 1000,
      uniqueKeys: [
        { columns: ['order_id'], basis: 'declared' },
        { columns: ['order_number'], basis: 'sample' },
      ],
    });
    const date = rows.find((r) => r.key === 'orders.order_date')!.evidence;
    expect(date).toEqual({ profileStatus: 'profiled', sampledRows: 1000, distinctCount: 365, emptyCount: 0, emptyShare: 0, isUnique: false, allEmpty: false });
    const text = JSON.stringify(rows.map((r) => r.evidence));
    expect(text).not.toContain('2023-01-02');
    expect(text).not.toContain('secret');
    expect(rows.find((r) => r.key === 'customers.name')!.evidence).toEqual({});
  });
});

describe('the basis of unique keys in dataset evidence (#775)', () => {
  const evidenceOf = (extra: object) => datasetEvidence({ status: 'profiled', rowCountEstimate: 9, sampledRows: 5, declaredUniqueKeys: [['a']], uniqueKeyCandidates: ['b'], ...extra } as any);

  it('says full for a check over the whole table, and names the columns left out', () => {
    const uniqueKeysLeftOut = [{ column: 'c', reason: 'not_unique' }];
    expect(evidenceOf({ uniqueKeyBasis: 'full', uniqueKeysLeftOut })).toMatchObject({
      uniqueKeys: [{ columns: ['a'], basis: 'declared' }, { columns: ['b'], basis: 'full' }],
      uniqueKeysLeftOut,
    });
    expect(evidenceOf({ uniqueKeyBasis: 'sample' })).not.toHaveProperty('uniqueKeysLeftOut');
  });
});

describe('parseModelVersion', () => {
  it('reads 3, "3" and W/"3"; undefined when absent; 400 when unreadable', () => {
    expect(parseModelVersion('3')).toBe(3);
    expect(parseModelVersion('"3"')).toBe(3);
    expect(parseModelVersion('W/"3"')).toBe(3);
    expect(parseModelVersion(undefined)).toBeUndefined();
    expect(() => parseModelVersion('abc')).toThrow(HttpException);
  });
});
