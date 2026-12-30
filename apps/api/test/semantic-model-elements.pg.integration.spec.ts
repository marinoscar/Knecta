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
import { PrismaClient, Prisma } from '@prisma/client';
import { HttpException } from '@nestjs/common';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { shopModel, expr, field } from '../src/semantic-models/elements/__tests__/fixtures';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asAdmin } from './helpers/people';
import { isNamesOnly, reviewOf, riskOf, usesOf } from '../src/semantic-models/elements/review-score';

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

  describe('the order of review (#1350)', () => {
    type Stored = Awaited<ReturnType<typeof prisma.semanticModelElement.findMany>>[number];
    let mixedId: string;
    let stored: Stored[];

    const KINDS = ['dataset', 'field', 'relationship', 'metric'] as const;
    const CHECKS = ['passed', 'failed', 'inconclusive', 'not_checked'] as const;
    const ORIGINS = ['declared', 'inferred', 'model_suggested', 'generated', 'imported', 'user'] as const;
    const STATUSES = ['needs_review', 'needs_review', 'accepted', 'rejected'] as const;
    const REASONS = [null, null, 'fan_out', 'filter_value_unknown', 'low_match'];
    const PROVENANCE: (Prisma.InputJsonValue | typeof Prisma.DbNull | typeof Prisma.JsonNull)[] = [
      Prisma.DbNull,
      Prisma.JsonNull,
      [],
      [{ kind: 'catalog' }, { kind: 'profile' }],
      [{ kind: 'note', partId: 'p' }],
      [{ kind: 'document', pageFrom: 14 }],
      [{ kind: 'view', viewName: 'public.a' }],
      [{ kind: 'view', viewName: 'public.a' }, { kind: 'view', viewName: 'public.b' }],
      [{ kind: 'sql_file', partId: 'p' }],
      [{ kind: 'sql_file', partId: 'p', statements: 9 }],
      [{ kind: 'sql_file', partId: 'p', statements: 9 }, { kind: 'view', viewName: 'public.a' }],
      [{ kind: 'query_history', statements: 250 }, { kind: 'catalog' }],
    ];
    /** Keys that a locale sorts otherwise than their bytes, and the wildcards of LIKE. */
    const NAMES = ['orders', 'Orders', 'order_items', 'orderXitems', 'ventas%2025', 'ventas 2025', 'año', 'zeta', 'a\\b', '_hidden', '-dash', 'é'];

    const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
    const inReviewOrder = (rows: Stored[]) =>
      [...rows].sort(
        (a, b) =>
          Number(b.reviewStatus === 'needs_review') - Number(a.reviewStatus === 'needs_review') ||
          riskOf(b) - riskOf(a) ||
          (usesOf(b) ?? 0) - (usesOf(a) ?? 0) ||
          bytes(a.key, b.key) ||
          bytes(a.kind, b.kind),
      );

    /** Every page of a list, one after the other. */
    async function pages(id: string, query: Record<string, unknown>, pageSize: number) {
      const items: any[] = [];
      let page = 0;
      let total = 0;
      do {
        page += 1;
        const res = await service.list(id, { ...query, page, pageSize } as any);
        total = res.total;
        expect(res.totalPages).toBe(Math.ceil(total / pageSize));
        items.push(...res.items);
      } while (page * pageSize < total);
      return { items, total };
    }

    beforeAll(async () => {
      mixedId = randomUUID();
      const raw = shopModel();
      validateAndFixModel(raw);
      await prisma.semanticModel.create({ data: { id: mixedId, name: `sce1350-${mixedId}`, connectionId, databaseName: 'db', status: 'ready', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, model: checkOssieDocument(raw).document as any } });
      // The same every run
      let seed = 1350;
      const pick = <T>(list: readonly T[]) => list[(seed = (seed * 48271) % 2147483647) % list.length];
      const data: Prisma.SemanticModelElementCreateManyInput[] = [];
      for (let i = 0; i < 700; i += 1) {
        const kind = KINDS[i % 4];
        const name = NAMES[i % NAMES.length];
        const n = Math.floor(i / 12);
        const key = kind === 'dataset' ? `${name}${n}` : kind === 'field' ? `${name}${n}.c` : kind === 'metric' ? `${name}${n}::m` : `${name}${n}_to_x`;
        data.push({
          semanticModelId: mixedId,
          kind,
          key,
          origin: pick(ORIGINS),
          checkStatus: pick(CHECKS),
          reviewStatus: pick(STATUSES),
          reasonCode: pick(REASONS),
          provenance: pick(PROVENANCE),
          inModel: false,
        });
      }
      // Ties: all alike but the key, and the same key in two kinds
      for (const key of ['tie', 'Tie', 'tie_', 'tie%', 'tié']) {
        for (const kind of KINDS) data.push({ semanticModelId: mixedId, kind, key, origin: 'generated', checkStatus: 'failed', provenance: [] });
      }
      await prisma.semanticModelElement.createMany({ data, skipDuplicates: true });
      stored = await prisma.semanticModelElement.findMany({ where: { semanticModelId: mixedId } });
      expect(stored.length).toBeGreaterThan(600);
    });

    it('is the order of riskOf and usesOf, the same on every page, and each row says why', async () => {
      const expected = inReviewOrder(stored);
      for (const pageSize of [7, 100]) {
        const { items, total } = await pages(mixedId, { sort: 'review' }, pageSize);
        expect(total).toBe(stored.length);
        expect(items.map((i) => i.id)).toEqual(expected.map((r) => r.id));
      }
      const first = await service.list(mixedId, { sort: 'review', page: 3, pageSize: 7 } as any);
      const again = await service.list(mixedId, { sort: 'review', page: 3, pageSize: 7 } as any);
      expect(again.items.map((i) => i.id)).toEqual(first.items.map((i) => i.id));
      const byId = new Map(stored.map((r) => [r.id, r]));
      for (const item of first.items) expect(item.review).toEqual(reviewOf(byId.get(item.id)!));
      expect((await service.list(mixedId, { sort: 'review', page: 1000, pageSize: 50 } as any)).items).toEqual([]);
    });

    const is = (column: keyof Stored, ...values: unknown[]) => (r: Stored) => values.includes(r[column]);
    const has = (text: string) => (r: Stored) => r.key.toLowerCase().includes(text.toLowerCase());
    const all = (...tests: ((r: Stored) => boolean)[]) => (r: Stored) => tests.every((t) => t(r));

    it.each<[string, Record<string, unknown>, (r: Stored) => boolean]>([
      ['kind', { kind: 'metric' }, is('kind', 'metric')],
      ['status', { status: 'needs_review' }, is('reviewStatus', 'needs_review')],
      ['status rejected', { status: 'rejected' }, is('reviewStatus', 'rejected')],
      ['one check', { check: ['failed'] }, is('checkStatus', 'failed')],
      ['two checks', { check: ['inconclusive', 'not_checked'] }, is('checkStatus', 'inconclusive', 'not_checked')],
      ['one origin', { origin: ['user'] }, is('origin', 'user')],
      ['two origins', { origin: ['inferred', 'model_suggested'] }, is('origin', 'inferred', 'model_suggested')],
      ['q without case', { q: 'ORDERS' }, has('orders')],
      ['q with a dot', { q: '.c' }, has('.c')],
      ['names_only', { source: 'names_only' }, isNamesOnly],
      ['names_only and status and kind', { source: 'names_only', status: 'needs_review', kind: 'relationship' }, all(isNamesOnly, is('reviewStatus', 'needs_review'), is('kind', 'relationship'))],
      ['names_only with q, check and origin', { source: 'names_only', q: 'tie', check: ['failed'], origin: ['generated'] }, all(isNamesOnly, has('tie'), is('checkStatus', 'failed'), is('origin', 'generated'))],
    ])('keeps the order and the total with the filter: %s', async (_title, query, keep) => {
      const expected = inReviewOrder(stored.filter(keep));
      expect(expected.length).toBeGreaterThan(0);
      const review = await pages(mixedId, { ...query, sort: 'review' }, 13);
      expect(review.total).toBe(expected.length);
      expect(review.items.map((i) => i.id)).toEqual(expected.map((r) => r.id));
      const name = await pages(mixedId, { ...query, sort: 'name' }, 100);
      expect(name.total).toBe(expected.length);
      expect(name.items.map((i) => i.id).sort()).toEqual(expected.map((r) => r.id).sort());
    });

    it.each(['%', '_', 'tie%', 'tie_', 'order_items', 'a\\b', "o'r", 'año'])('reads %j in q the same way in both orders, the total included', async (q) => {
      const review = await pages(mixedId, { q, sort: 'review' }, 100);
      const name = await pages(mixedId, { q }, 100);
      expect(review.total).toBe(name.total);
      expect(review.items.map((i) => i.id).sort()).toEqual(name.items.map((i) => i.id).sort());
      const byId = new Map(stored.map((r) => [r.id, r]));
      expect(review.items.map((i) => i.id)).toEqual(inReviewOrder(review.items.map((i) => byId.get(i.id)!)).map((r) => r.id));
    });

    it('is by kind, then key, without a sort and with sort=name', async () => {
      const byDefault = await pages(mixedId, {}, 100);
      const byName = await pages(mixedId, { sort: 'name' }, 100);
      expect(byDefault.items.map((i) => i.id)).toEqual(byName.items.map((i) => i.id));
      // The order of the database for kinds and keys
      const rows = await prisma.semanticModelElement.findMany({ where: { semanticModelId: mixedId }, orderBy: [{ kind: 'asc' }, { key: 'asc' }] });
      expect(byDefault.items.map((i) => i.id)).toEqual(rows.map((r) => r.id));
      expect([...new Set(byDefault.items.map((i) => i.kind))]).toEqual(['dataset', 'field', 'relationship', 'metric']);
    });

    it('orders the rejected relationships of a dataset with the others, with their proposal', async () => {
      const id = randomUUID();
      await prisma.semanticModel.create({ data: { id, name: `sce1350-${id}`, connectionId, databaseName: 'db', status: 'ready', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, model: (await doc()).model as any } });
      await prisma.semanticModel.update({ where: { id }, data: { model: checkOssieDocument(shopModel()).document as any } });
      await service.summary(id);
      const rel = (await prisma.semanticModelElement.findFirst({ where: { semanticModelId: id, kind: 'relationship' } }))!;
      await service.review(id, rel.id, 'rejected', 1, userId);
      for (const dataset of ['orders', 'customers']) {
        const review = await service.list(id, { dataset, sort: 'review', page: 1, pageSize: 50 } as any);
        const name = await service.list(id, { dataset, page: 1, pageSize: 50 } as any);
        expect(review.total).toBe(name.total);
        expect(review.items.map((i) => i.id).sort()).toEqual(name.items.map((i) => i.id).sort());
        // Rejected, so after everything that needs review
        expect(review.items.at(-1)).toMatchObject({ id: rel.id, reviewStatus: 'rejected', inModel: false, name: 'orders_to_customers', review: { rank: expect.any(String) } });
        expect(review.items.at(-1)!.summary).toEqual(name.items.find((i) => i.id === rel.id)!.summary);
      }
      const rejected = await service.list(id, { status: 'rejected', sort: 'review', page: 1, pageSize: 50 } as any);
      expect(rejected.items.map((i) => i.id)).toEqual([rel.id]);
    });

    it('says unused of a metric whose source had statements read by its run, on both routes', async () => {
      const id = randomUUID();
      await prisma.semanticModel.create({ data: { id, name: `sce1350-${id}`, connectionId, databaseName: 'db', status: 'ready', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, model: checkOssieDocument(shopModel()).document as any } });
      const run = await prisma.semanticModelRun.create({ data: { semanticModelId: id, connectionId, databaseName: 'db', selectedSchemas: [], selectedTables: [], status: 'completed' } as any });
      const element = { semanticModelId: id, runId: run.id, kind: 'dataset' as const };
      await prisma.semanticModelElement.createMany({ data: [{ ...element, key: 'orders' }, { ...element, key: 'customers', provenance: [{ kind: 'view', viewName: 'public.v' }] }] });
      const uses = async () => (await service.list(id, { sort: 'review', page: 1, pageSize: 50 } as any)).items.map((i) => [i.key, i.review.uses, i.review.reasons.includes('unused')]);
      expect(await uses()).toEqual([['orders', null, false], ['customers', 1, false]]);

      const read = { semanticModelId: id, runId: run.id, sourceKind: 'sql_file' as const, sourceRef: 'p', status: 'read' as const };
      const stored = await prisma.semanticModelEvidenceRead.create({ data: { ...read, statementsRead: 3, statementsParsed: 0 } });
      expect((await uses())[0]).toEqual(['orders', null, false]);
      await prisma.semanticModelEvidenceRead.update({ where: { id: stored.id }, data: { status: 'partial', statementsParsed: 2 } });
      expect((await uses())[0]).toEqual(['orders', 0, true]);
      const orders = (await prisma.semanticModelElement.findFirst({ where: { semanticModelId: id, key: 'orders' } }))!;
      expect((await service.get(id, orders.id)).review).toEqual({ rank: 'low', reasons: ['names_only', 'unused'], uses: 0 });
    });

    it.each([
      ['review', {}],
      ['name', {}],
      ['review', { q: 'orders' }],
    ])('answers with the version read before the rows (sort=%s %p)', async (sort, query) => {
      const before = (await prisma.semanticModel.findUnique({ where: { id: mixedId } }))!.modelVersion;
      // Somebody writes the model just as the rows are about to be read
      let written = false;
      const write = async () => {
        if (!written) await prisma.semanticModel.update({ where: { id: mixedId }, data: { modelVersion: { increment: 1 } } });
        written = true;
      };
      const elements = prisma.semanticModelElement;
      const racing = new Proxy(prisma, {
        get(target, name) {
          if (name === '$queryRaw') return async (...args: any[]) => (await write(), (target.$queryRaw as any)(...args));
          if (name === 'semanticModelElement') {
            return { findFirst: (a: any) => elements.findFirst(a), count: (a: any) => elements.count(a), findMany: async (a: any) => (await write(), elements.findMany(a)) };
          }
          const value = (target as any)[name];
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const res = await new SemanticModelElementsService(racing as unknown as PrismaService).list(mixedId, { ...query, sort, page: 1, pageSize: 5 } as any);
      expect(written).toBe(true);
      expect(res.modelVersion).toBe(before);
    });
  });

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
