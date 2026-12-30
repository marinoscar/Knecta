/**
 * SMQ.5 against a real PostgreSQL: element rows, the review flow and the
 * reconcile on PATCH through Prisma (jsonb, the unique key, transactions,
 * the JSON path filter, cascade).
 *
 * Opt-in: runs only when ELEMENTS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own user, connection and
 * semantic model and deletes them (cascade) at the end.
 *   ELEMENTS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js semantic-model-elements.pg
 */
import { randomUUID } from 'crypto';
import { PrismaClient, type Prisma } from '@prisma/client';
import { HttpException } from '@nestjs/common';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { shopModel, expr, field } from '../src/semantic-models/elements/__tests__/fixtures';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asAdmin } from './helpers/people';

const database = process.env.ELEMENTS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Semantic model elements on PostgreSQL (integration)', () => {
  let prisma: PrismaClient;
  let service: SemanticModelElementsService;
  let models: SemanticModelsService;
  let connectionId: string;
  let userId: string;
  let modelId: string;

  const row = (kind: string, key: string) =>
    prisma.semanticModelElement.findUnique({ where: { semanticModelId_kind_key: { semanticModelId: modelId, kind: kind as any, key } } });
  const doc = async () => (await prisma.semanticModel.findUnique({ where: { id: modelId } }))!;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const url = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    prisma = new PrismaClient({ datasourceUrl: url });
    service = new SemanticModelElementsService(prisma as unknown as PrismaService);
    models = new SemanticModelsService(prisma as unknown as PrismaService);
    userId = randomUUID();
    connectionId = randomUUID();
    modelId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `smq5-${userId}@example.test` } as any });
    await prisma.dataConnection.create({ data: { id: connectionId, name: 'smq5-it', dbType: 'postgresql', host: 'localhost', port: 5432 } as any });
    // Stored as every model is since SMQ.4: structurally fixed, then normalized
    // (Knecta values in custom_extensions) and valid against the Ossie schema
    const raw = shopModel();
    validateAndFixModel(raw);
    const checked = checkOssieDocument(raw);
    expect(checked.schema.valid).toBe(true);
    const model = checked.document as any;
    await prisma.semanticModel.create({ data: { id: modelId, name: 'smq5', connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, model } });
  });

  afterAll(async () => {
    if (connectionId) {
      // The connection FKs are ON DELETE RESTRICT: models and runs go first
      await prisma.semanticModelRun.deleteMany({ where: { connectionId } }).catch(() => undefined);
      await prisma.semanticModel.deleteMany({ where: { connectionId } }).catch(() => undefined);
      await prisma.dataConnection.delete({ where: { id: connectionId } }).catch(() => undefined);
    }
    if (userId) await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    await prisma?.$disconnect();
  });

  it('creates rows lazily, lists and counts them', async () => {
    const summary = await service.summary(modelId);
    expect(summary).toMatchObject({ total: 16, needs_review: 16, modelVersion: 1 });
    const page = await service.list(modelId, { dataset: 'orders', page: 1, pageSize: 50 } as any);
    expect(page.items.map((i) => i.key).sort()).toEqual(
      ['orders', 'orders.amount', 'orders.customer_id', 'orders.order_date', 'orders.order_id', 'orders_to_customers'].sort(),
    );
  });

  it('rejects then accepts a metric; the stored document round-trips', async () => {
    const before = JSON.stringify((await doc()).model);
    const metric = (await row('metric', 'order_count'))!;
    await service.review(modelId, metric.id, 'rejected', 1, userId);
    expect(await row('metric', 'order_count')).toMatchObject({ reviewStatus: 'rejected', inModel: false, decidedByUserId: userId });
    expect(((await doc()).model as any).semantic_model[0].metrics).toHaveLength(2);
    expect((await doc()).metricCount).toBe(2);

    // A rejected relationship proposal is still found by the dataset filter (JSON path)
    const rel = (await row('relationship', 'orders_to_customers'))!;
    await service.review(modelId, rel.id, 'rejected', 2, userId);
    const page = await service.list(modelId, { dataset: 'customers', kind: 'relationship', page: 1, pageSize: 50 } as any);
    expect(page.items.map((i) => i.key)).toEqual(['orders_to_customers']);
    await service.review(modelId, rel.id, 'accepted', 3, userId);

    await service.review(modelId, metric.id, 'accepted', 4, userId);
    expect(JSON.stringify((await doc()).model)).toBe(before);
    expect((await doc()).modelVersion).toBe(5);
    // The review edits re-ran the Ossie schema check and stored its result
    expect((await doc()).specValid).toBe(true);
    expect((await doc()).specVersion).toBe('0.1.1');
  });

  it('refuses a stale version and a dangling reference', async () => {
    const field = (await row('field', 'orders.amount'))!;
    await expect(service.review(modelId, field.id, 'rejected', 1, userId)).rejects.toMatchObject({ status: 409 });
    const refused = await service.review(modelId, field.id, 'rejected', 5, userId).catch((e: HttpException) => e.getResponse() as any);
    expect(refused.code).toBe('ELEMENT_REFERENCED');
    expect(refused.details.conflicts[0].keys).toEqual(['total_revenue']);
  });

  it('reconciles rows on PATCH and deletes rejected rows only', async () => {
    const revenue = (await row('metric', 'total_revenue'))!;
    await service.review(modelId, revenue.id, 'accepted', 5, userId);
    const next = JSON.parse(JSON.stringify((await doc()).model));
    next.semantic_model[0].metrics[0].name = 'revenue';
    next.semantic_model[0].metrics.push({ name: 'avg_amount', expression: expr('AVG(orders.amount)') });
    await models.update(modelId, { model: next }, asAdmin(userId), 6);
    expect(await row('metric', 'revenue')).toMatchObject({ id: revenue.id, reviewStatus: 'accepted', editedByUser: true });
    expect(await row('metric', 'avg_amount')).toMatchObject({ origin: 'user' });

    const cc = (await row('metric', 'customer_count'))!;
    await service.review(modelId, cc.id, 'rejected', 7, userId);
    const before = JSON.stringify((await doc()).model);
    const result = await service.bulk(modelId, { action: 'delete_rejected' }, 8, asAdmin(userId));
    expect(result).toMatchObject({ deleted: 1, modelVersion: 9 });
    expect(await row('metric', 'customer_count')).toBeNull();
    expect(JSON.stringify((await doc()).model)).toBe(before);
    expect(await row('metric', 'revenue')).toMatchObject({ reviewStatus: 'accepted' });
    const audits = await prisma.auditEvent.count({ where: { targetId: modelId, action: 'semantic_model.element_reviewed' } });
    expect(audits).toBe(7);
  });

  it('add_synonyms (SMS.4): one transaction, edited, review status kept, all or nothing', async () => {
    const amount = (await row('field', 'orders.amount'))!;
    const region = (await row('field', 'customers.region'))!;
    await service.review(modelId, amount.id, 'accepted', 9, userId);
    const res: any = await service.bulk(
      modelId,
      { action: 'add_synonyms', items: [{ elementId: amount.id, synonyms: ['revenue', 'AMOUNT', 'sales value'] }, { elementId: region.id, synonyms: ['territory'] }] } as any,
      10,
      asAdmin(userId),
    );
    expect(res).toMatchObject({ changed: 2, modelVersion: 11, synonyms: { requested: 4, added: 3, duplicates: 1 } });
    const stored = (await doc()) as any;
    expect(stored.modelVersion).toBe(11);
    expect(stored.specValid).toBe(true);
    const fieldOf = (d: string, f: string) => stored.model.semantic_model[0].datasets.find((x: any) => x.name === d).fields.find((x: any) => x.name === f);
    expect(fieldOf('orders', 'amount').ai_context.synonyms).toEqual(['revenue', 'sales value']);
    expect(await row('field', 'orders.amount')).toMatchObject({ editedByUser: true, reviewStatus: 'accepted' });
    expect(await row('field', 'customers.region')).toMatchObject({ editedByUser: true, reviewStatus: 'needs_review' });

    // A metric in the list refuses the whole request; nothing changes
    const metric = (await row('metric', 'revenue'))!;
    const before = JSON.stringify((await doc()).model);
    await expect(
      service.bulk(modelId, { action: 'add_synonyms', items: [{ elementId: region.id, synonyms: ['zone'] }, { elementId: metric.id, synonyms: ['x'] }] } as any, 11, asAdmin(userId)),
    ).rejects.toMatchObject({ status: 400 });
    await expect(service.bulk(modelId, { action: 'add_synonyms', items: [{ elementId: region.id, synonyms: ['zone'] }] } as any, 10, asAdmin(userId))).rejects.toMatchObject({ status: 409 });
    expect(JSON.stringify((await doc()).model)).toBe(before);
    expect((await doc()).modelVersion).toBe(11);
  });

  it('accept all on 2,000+ elements, then more than 5,000 ids (#533)', async () => {
    const bigId = randomUUID();
    const raw = shopModel();
    for (let d = 0; d < 41; d += 1) {
      raw.semantic_model[0].datasets.push({
        name: `big_${d}`,
        source: `db.public.big_${d}`,
        label: `Big ${d}`,
        ai_context: { synonyms: [] },
        fields: Array.from({ length: 50 }, (_, f) => field(`col_${f}`)),
      });
    }
    validateAndFixModel(raw);
    const model = checkOssieDocument(raw).document as any;
    // Removed by connectionId in afterAll
    await prisma.semanticModel.create({ data: { id: bigId, name: 'i533', connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, model } });
    await service.summary(bigId);
    const where = { semanticModelId: bigId, kind: { in: ['dataset' as const, 'field' as const] } };
    const total = await prisma.semanticModelElement.count({ where });
    expect(total).toBeGreaterThan(2000);

    const filter = { kind: ['dataset', 'field'], reviewStatus: ['needs_review'] };
    const result: any = await service.bulk(bigId, { action: 'accept', filter, includeFailedChecks: false } as any, 1, asAdmin(userId));
    expect(result).toMatchObject({ changed: total, modelVersion: 2 });
    expect(
      await prisma.semanticModelElement.count({
        where: { ...where, reviewStatus: 'accepted', decidedByUserId: userId, decidedAt: { not: null } },
      }),
    ).toBe(total);

    // Past one id chunk: rows without a document element, deleted in two statements
    await prisma.semanticModelElement.createMany({
      data: Array.from({ length: 5001 }, (_, i) => ({
        semanticModelId: bigId,
        kind: 'field' as const,
        key: `orders.gone_${i}`,
        origin: 'imported' as const,
        reviewStatus: 'rejected' as const,
        inModel: false,
      })),
    });
    const deleted = await service.bulk(bigId, { action: 'delete_rejected' }, 2, asAdmin(userId));
    expect(deleted).toMatchObject({ deleted: 5001, modelVersion: 3 });
  }, 120_000);

  describe('the first rows, behind another write of the model', () => {
    /** A model without rows, whose row in `semantic_models` is held while `change` runs and the first read waits for it. */
    async function firstReadBehind(change: (tx: Prisma.TransactionClient, id: string) => Promise<unknown>) {
      const { model } = await doc();
      const { id } = await prisma.semanticModel.create({ data: { name: `smq5-${randomUUID()}`, connectionId, model: model as any, status: 'ready' } });
      let read!: Promise<PromiseSettledResult<Awaited<ReturnType<typeof service.ensureRows>>>[]>;
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM semantic_models WHERE id = ${id}::uuid FOR UPDATE`;
          read = Promise.allSettled([service.ensureRows(id), service.ensureRows(id)]);
          await new Promise((resolve) => setTimeout(resolve, 300));
          await change(tx, id);
        },
        { timeout: 20_000 },
      );
      const answers = (await read).map((r) => {
        if (r.status === 'rejected') throw r.reason;
        return r.value;
      });
      return { answers, rows: await prisma.semanticModelElement.findMany({ where: { semanticModelId: id } }) };
    }

    it('come from the document as it is then, and rows that are there already stay as they are', async () => {
      const { answers, rows } = await firstReadBehind(async (tx, id) => {
        await tx.semanticModel.update({ where: { id }, data: { modelVersion: 7 } });
        // A dataset the first read did not see, which somebody accepted
        await tx.semanticModelElement.create({ data: { semanticModelId: id, kind: 'dataset', key: 'returns', reviewStatus: 'accepted' } });
      });
      expect(answers.map((a) => a.modelVersion)).toEqual([7, 7]);
      expect(rows.map((r) => [r.key, r.reviewStatus])).toEqual([['returns', 'accepted']]);
    });

    it('are not made for a model whose deletion began, and the read still answers', async () => {
      const { answers, rows } = await firstReadBehind((tx, id) => tx.semanticModel.update({ where: { id }, data: { status: 'deleting' } }));
      expect(answers.map((a) => a.status)).toEqual(['deleting', 'deleting']);
      expect(rows).toEqual([]);
    });
  });
});
