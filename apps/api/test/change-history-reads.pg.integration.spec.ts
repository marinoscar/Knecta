/**
 * CH.5 (#1166): the read routes of change history on a real PostgreSQL, through
 * the services of both layers. Most versions are stored with `insertVersion`;
 * the first read of a subject without history, and the last part, which writes
 * and reads over HTTP on the real application, use the real recorders.
 *
 * Runs only when CHANGE_HISTORY_READS_IT_DATABASE names a throwaway database
 * with all migrations applied.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { insertVersion, loadState, putBlobs } from '../src/change-history/change-store';
import { emptyState, type ChangeAction, type ChangeMeta, type HistoryItem, type HistoryState, type HistorySubject } from '../src/change-history/change-types';
import { HistoryAuthorsSchema, HistoryComparisonSchema, HistoryPageSchema, HistoryTimelineSchema, HistoryVersionDetailSchema } from '../src/change-history/history.responses';
import { historyElementsQuerySchema, historyListQuerySchema } from '../src/change-history/history-query';
import { blobHash, documentFromState } from '../src/change-history/model-state';
import { expr, field, itemByKey, read, rowsFor, salesDocument, type Stored } from '../src/change-history/__tests__/fixtures';
import { businessDocumentsOf, mappingLineage, relationshipLineage } from '../src/change-history/business-history';
import { REQUEST_BUDGET_MS, runWithRequestBudget } from '../src/common/request-budget';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { ApiClient, bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { readElementUses } from '../src/ontologies/field-dependents';
import { sourcesToRead } from '../src/semantic-models/sources/source-rows';
import { BusinessHistoryService } from '../src/ontologies/business/history/business-history.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { SemanticModelHistoryService } from '../src/semantic-models/history/semantic-model-history.service';

const database = process.env.CHANGE_HISTORY_READS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Change history reads (PostgreSQL integration, #1166)', () => {
  jest.setTimeout(240_000);
  let db: PrismaClient;
  let models: SemanticModelHistoryService;
  let layers: BusinessHistoryService;
  let lucia: string;
  let javier: string;
  let connectionId: string;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    db = new PrismaClient({
      datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`,
    });
    const person = async (displayName: string) => (await db.user.create({ data: { email: `ch1166-${randomUUID()}@example.test`, displayName } })).id;
    [lucia, javier] = [await person('Lucía Herrera'), await person('Javier Castillo')];
    connectionId = (await db.dataConnection.create({ data: { name: `ch1166-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  });

  // A limiter for each test
  beforeEach(() => {
    models = new SemanticModelHistoryService(db as unknown as PrismaService);
    layers = new BusinessHistoryService(db as unknown as PrismaService);
  });

  afterAll(async () => {
    await db.ontology.deleteMany({ where: { semanticModel: { connectionId } } });
    await db.semanticModel.deleteMany({ where: { connectionId } });
    await db.dataConnection.delete({ where: { id: connectionId } });
    await db.user.deleteMany({ where: { id: { in: [lucia, javier] } } });
    await db.$disconnect();
  });

  const listed = (query: object = {}) => historyListQuerySchema.parse(query);
  const paged = (query: object = {}) => historyElementsQuerySchema.parse(query);
  const code = (promise: Promise<unknown>) => promise.then(() => null, (e) => ({ status: e.getStatus(), code: e.getResponse().code }));

  /** A model with one source, its rows, and a recorder of versions of it. */
  async function model(stored: Stored, version = 1) {
    const { id } = await db.semanticModel.create({
      data: {
        name: `ch1166-${randomUUID()}`, connectionId, databaseName: 'ventas', status: 'ready', modelVersion: version, model: stored.document,
        sources: { create: { connectionId, databaseName: 'ventas', key: 'shop', position: 0 } },
      },
    });
    await db.semanticModelElement.createMany({ data: stored.rows.map(({ kind, key, id: rowId }) => ({ id: rowId, semanticModelId: id, kind: kind as any, key })) });
    let state: HistoryState | null = null;
    let last = version - 1;
    const record = async (change: (s: Stored) => void, meta: Partial<ChangeMeta> & { at?: string } = {}) => {
      const { at, ...rest } = meta;
      change(stored);
      const after = read(stored, state);
      last += 1;
      await db.$transaction(async (tx) => {
        await putBlobs(tx, id, stored.parts.map((p) => p.text));
        const start = state === null;
        await insertVersion(tx, { semanticModelId: id }, {
          version: last,
          before: start ? (rest.action === 'created' ? emptyState() : null) : state,
          after,
          fullCopyEvery: 25,
          meta: { action: start ? 'baseline' : 'element_edited', actorUserId: lucia, ...rest },
        });
        if (at) await tx.changeVersion.updateMany({ where: { semanticModelId: id, version: last }, data: { createdAt: new Date(at) } });
        await tx.semanticModel.update({ where: { id }, data: { model: stored.document, modelVersion: last } });
        for (const { id: rowId, kind, key } of stored.rows) {
          if (!start) await tx.semanticModelElement.updateMany({ where: { id: rowId, NOT: { key } }, data: { kind: kind as any, key } });
        }
      }, { timeout: 120_000 });
      state = after;
      return last;
    };
    return { id, record, lineage: (kind: string, key: string) => itemByKey(state!, kind, key).lineageId };
  }

  const sales = (): Stored => {
    const document = salesDocument();
    return { document, rows: rowsFor(document), parts: [] };
  };
  const main = (s: Stored) => s.document.semantic_model[0];
  const metric = (s: Stored, name: string) => main(s).metrics.find((m: any) => m.name === name);

  describe('a semantic model', () => {
    let id: string;
    let lineage: (kind: string, key: string) => string;
    let stored: Stored;
    let ontologyId: string;

    beforeAll(async () => {
      stored = sales();
      stored.parts = [{ id: randomUUID(), kind: 'text', title: 'Rules', text: 'Net of refunds. '.repeat(2_000) } as any];
      const made = await model(stored, 7);
      ({ id, lineage } = made);
      const { record } = made;
      await record(() => undefined, { at: '2026-12-01T10:00:00Z', actorUserId: null });
      await record((s) => {
        metric(s, 'net_revenue').expression = expr('SUM(orders.amount) - 1');
        s.rows.find((r) => r.key === 'orders_customers')!.checkStatus = 'passed';
      }, { at: '2026-12-02T10:00:00Z', reason: 'Refunds' });
      await record((s) => {
        const m = metric(s, 'net_revenue');
        m.name = 'net_sales_100%';
        s.rows.find((r) => r.key === 'net_revenue')!.key = 'net_sales_100%';
      }, { at: '2026-12-03T10:00:00Z', actorUserId: javier });
      await record((s) => {
        main(s).metrics = main(s).metrics.filter((m: any) => m.name !== 'customers_count');
        s.rows = s.rows.filter((r) => r.key !== 'customers_count');
      }, { at: '2026-12-04T10:00:00Z', action: 'imported', actorUserId: javier, fileName: 'ventas.yaml' });
      await record((s) => (s.rows.find((r) => r.key === 'net_sales_100%')!.reviewStatus = 'accepted'), { at: '2026-12-05T10:00:00Z', action: 'element_reviewed' });
      await record((s) => ((s.parts[0] as any).text = `Gross. ${'x'.repeat(30_000)}`), { at: '2026-12-06T10:00:00Z', action: 'context_updated' });
      await db.changeVersion.updateMany({ where: { semanticModelId: id, version: 9 }, data: { pinName: 'Before the audit', pinnedAt: new Date(), pinnedByUserId: javier } });

      ontologyId = (await db.ontology.create({ data: { name: `ch1166-${randomUUID()}`, semanticModelId: id, status: 'ready' } })).id;
      await db.dataAgentVerifiedQuery.createMany({
        data: [
          { ontologyId, question: 'q1', sql: 'SELECT SUM(amount) FROM public.orders' },
          { ontologyId, question: 'q2', sql: 'SELECT id FROM public.orders' },
          { ontologyId, question: 'q3', sql: 'SELECT SUM(amount) FROM public.orders', status: 'disabled' },
        ],
      });
      const conceptId = (await db.ontologyConcept.create({ data: { ontologyId, name: 'Order', type: 'entity' } })).id;
      await db.ontologyConceptMapping.create({
        data: { ontologyId, conceptId, objectMappings: [{ concept: 'Order', expression: 'orders.id' }] },
      });
    });

    it('lists the versions, newest first, in pages', async () => {
      const page = await models.list(id, lucia, listed({ pageSize: 2 }));
      expect(page).toMatchObject({ total: 6, page: 1, pageSize: 2, totalPages: 3, currentVersion: 12, retentionDays: 365 });
      expect(page.historyStartsAt).toEqual(new Date('2026-12-01T10:00:00Z'));
      expect(page.items.map((v) => [v.version, v.current])).toEqual([[12, true], [11, false]]);
      expect((await models.list(id, lucia, listed({ pageSize: 2, page: 3 }))).items.map((v) => v.version)).toEqual([8, 7]);
      expect((await models.list(id, lucia, listed({ pageSize: 2, page: 4 }))).items).toEqual([]);

      const [edited] = (await models.list(id, lucia, listed({ to: '2026-12-03T00:00:00Z' }))).items;
      expect(edited).toEqual({
        version: 8, action: 'element_edited', createdAt: new Date('2026-12-02T10:00:00Z'), actor: { id: lucia, displayName: 'Lucía Herrera' },
        counts: { metric: { added: 0, changed: 1, removed: 0, affected: 0 }, relationship: { added: 0, changed: 0, removed: 0, affected: 1 } },
        labels: [{ kind: 'metric', key: 'net_revenue', fields: ['expression'] }],
        elementCount: 1, reason: 'Refunds', fileName: null, restoredFromVersion: null, semanticModel: null, renamedDomains: null, current: false,
        pin: null, marks: [], untrackedBefore: false, detailOmitted: false,
      });
      const [beforeImport] = (await models.list(id, lucia, listed({ type: 'pinned' }))).items;
      expect(beforeImport).toMatchObject({ version: 9, marks: ['before_import'], pin: { name: 'Before the audit', by: { id: javier, displayName: 'Javier Castillo' } } });
    });

    it.each([
      ['a person', () => ({ userId: javier }), [10, 9]],
      ['a type', () => ({ type: 'review' }), [11]],
      ['an import', () => ({ type: 'import' }), [10]],
      ['a period, the end left out', () => ({ from: '2026-12-02T10:00:00Z', to: '2026-12-04T10:00:00Z' }), [9, 8]],
      ['a part of a name, the old one of a rename too', () => ({ q: 'NET_REV' }), [9, 8]],
      ['a percent sign as such', () => ({ q: '0%' }), [11, 9]],
      ['an underscore as such', () => ({ q: 'net_sales' }), [11, 9]],
      ['a pattern that is no name', () => ({ q: 'net%revenue' }), []],
      ['all at once', () => ({ userId: javier, type: 'edit', q: 'net' }), [9]],
    ])('filters by %s', async (_, query, versions) => {
      const page = await models.list(id, lucia, listed(query()));
      expect(page.items.map((v) => v.version)).toEqual(versions);
      expect(page.total).toBe(versions.length);
      expect(page.currentVersion).toBe(12);
    });

    it('names who made a version, without an email', async () => {
      expect(await models.authors(id)).toEqual({ items: [{ id: javier, displayName: 'Javier Castillo' }, { id: lucia, displayName: 'Lucía Herrera' }] });
    });

    it('shows a version: changed before affected, in pages, with what uses each element today', async () => {
      const detail = await models.getVersion(id, lucia, 8, paged());
      expect(detail).toMatchObject({ version: 8, previousVersion: 7, restorableWhole: true, total: 2, totalPages: 1 });
      const [changed, affected] = detail.items;
      expect(changed).toMatchObject({ kind: 'metric', key: 'net_revenue', change: 'changed', fields: ['expression'], affectedOnly: false, lineageId: lineage('metric', 'net_sales_100%') });
      expect((changed.before!.fragment as any).expression.dialects[0].expression).toBe('SUM(orders.amount)');
      expect((changed.after!.fragment as any).expression.dialects[0].expression).toBe('SUM(orders.amount) - 1');
      // The metric has another name today; one active query reads the amount, one does not, one is disabled
      expect(changed.usedBy).toEqual({ verifiedQueries: 1, concepts: 0, metrics: 0 });
      expect(affected).toMatchObject({ kind: 'relationship', key: 'orders_customers', affectedOnly: true, usedBy: { verifiedQueries: null, concepts: null, metrics: null } });

      const [first, second] = await Promise.all([1, 2].map((page) => models.getVersion(id, lucia, 8, paged({ page, pageSize: 1 }))));
      expect([first.items[0].key, second.items[0].key, first.totalPages]).toEqual(['net_revenue', 'orders_customers', 2]);
      expect((await models.getVersion(id, lucia, 7, paged()))).toMatchObject({ action: 'baseline', previousVersion: null, items: [], total: 0 });
      expect((await models.getVersion(id, lucia, 12, paged())).restorableWhole).toBe(false);
    });

    it('counts what uses a dataset, a field and a metric today', async () => {
      const rows = await db.semanticModelSource.findMany({ where: { semanticModelId: id }, include: { connection: true } });
      const target = { semanticModelId: id, model: stored.document, sources: sourcesToRead({ sources: rows }) };
      const uses = async (kind: string, key: string) => (await readElementUses(db as unknown as PrismaService, target, [{ kind, key }]))[0];
      expect(await uses('dataset', 'orders')).toEqual({ verifiedQueries: 2, concepts: 1, metrics: 2 });
      expect(await uses('field', 'orders.id')).toMatchObject({ verifiedQueries: 1, concepts: 1 });
      expect(await uses('metric', 'net_sales_100%')).toEqual({ verifiedQueries: 1, concepts: 0, metrics: 0 });
      expect(await uses('metric', 'net_revenue')).toEqual({ verifiedQueries: null, concepts: null, metrics: null });
    });

    it('does not count the use of an element that is gone', async () => {
      const { items } = await models.getVersion(id, lucia, 10, paged());
      expect(items).toMatchObject([{ key: 'customers_count', change: 'removed', after: null, usedBy: { verifiedQueries: null, concepts: null, metrics: null } }]);
    });

    it('gives the text of a context part, cut', async () => {
      const { items } = await models.getVersion(id, lucia, 12, paged());
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ kind: 'context', fields: ['content'], before: { fragment: { textLength: 32_000, textTruncated: true } } });
      expect((items[0].after!.fragment as any).text).toHaveLength(20_000);
      expect((items[0].after!.fragment as any).blob).toBe(blobHash(stored.parts[0].text));
    });

    it('compares two versions in either direction', async () => {
      const forward = await models.compare(id, lucia, { from: 7, to: 10, ...paged() });
      expect(forward).toMatchObject({ from: 7, to: 10, total: 3, counts: { metric: { changed: 1, removed: 1 }, relationship: { affected: 1 } } });
      expect(forward.items.map((i) => [i.key, i.previousKey, i.change])).toEqual([
        ['customers_count', null, 'removed'],
        ['net_sales_100%', 'net_revenue', 'changed'],
        ['orders_customers', null, 'changed'],
      ]);
      const back = await models.compare(id, lucia, { from: 10, to: 7, ...paged({ pageSize: 1 }) });
      expect(back).toMatchObject({ total: 3, totalPages: 3, items: [{ key: 'customers_count', change: 'added' }] });
      expect(await models.compare(id, lucia, { from: 9, to: 9, ...paged() })).toMatchObject({ total: 0, totalPages: 0, items: [] });
    });

    it('follows an element through a rename, by lineage and by row id', async () => {
      const lineageId = lineage('metric', 'net_sales_100%');
      const timeline = await models.element(id, lucia, lineageId, paged());
      expect(timeline).toMatchObject({ lineageId, kind: 'metric', key: 'net_sales_100%', currentVersion: 12, exists: true, omittedVersions: [], total: 4 });
      expect(timeline.items.map((e) => [e.version, e.key, e.change])).toEqual([
        [11, 'net_sales_100%', 'changed'],
        [9, 'net_sales_100%', 'changed'],
        [8, 'net_revenue', 'changed'],
        [7, 'net_revenue', 'unchanged'],
      ]);
      const rowId = stored.rows.find((r) => r.key === 'net_sales_100%')!.id;
      expect(await models.ofElement(id, lucia, rowId, paged())).toEqual(timeline);
      expect((await models.element(id, lucia, lineageId, paged({ page: 2, pageSize: 3 }))).items.map((e) => e.version)).toEqual([7]);
    });

    it('follows an element that no version changed', async () => {
      const rowId = stored.rows.find((r) => r.kind === 'dataset' && r.key === 'customers')!.id;
      expect(await models.ofElement(id, lucia, rowId, paged())).toMatchObject({ kind: 'dataset', key: 'customers', total: 1, items: [{ version: 7, change: 'unchanged' }] });
    });

    it('answers 404 for what is not there', async () => {
      const [none, version] = [randomUUID(), { status: 404, code: 'HISTORY_VERSION_NOT_FOUND' }];
      expect(await code(models.getVersion(id, lucia, 6, paged()))).toEqual(version);
      expect(await code(models.compare(id, lucia, { from: 8, to: 99, ...paged() }))).toEqual(version);
      const element = { status: 404, code: 'HISTORY_ELEMENT_NOT_FOUND' };
      expect(await code(models.element(id, lucia, none, paged()))).toEqual(element);
      expect(await code(models.ofElement(id, lucia, none, paged()))).toEqual(element);
      expect(await code(models.list(none, lucia, listed()))).toMatchObject({ status: 404 });
      // An element of another model
      const other = await model(sales());
      await other.record(() => undefined);
      expect(await code(models.element(other.id, lucia, lineage('metric', 'net_sales_100%'), paged()))).toEqual(element);
    });
  });

  it('answers 409 for a version that does not rebuild to its hash', async () => {
    const { id, record } = await model(sales());
    await record(() => undefined);
    await record((s) => (metric(s, 'net_revenue').description = 'Without refunds'));
    await db.changeItem.updateMany({ where: { version: { semanticModelId: id } }, data: { after: { fragment: { name: 'net_revenue' }, row: null } } });
    expect(await code(models.compare(id, lucia, { from: 1, to: 2, ...paged() }))).toEqual({ status: 409, code: 'HISTORY_UNREADABLE' });
    expect((await models.list(id, lucia, listed())).total).toBe(2);
  });

  /** An ontology with a layer that was written before change history. */
  async function olderLayer(concepts: number, version = 3) {
    const { id: semanticModelId } = await model(sales());
    const ontologyId = (await db.ontology.create({ data: { name: `ch1166-${randomUUID()}`, semanticModelId, status: 'ready' } })).id;
    await db.ontologyBusinessModel.create({ data: { ontologyId, name: 'Ventas', version } });
    const ids = Array.from({ length: concepts }, () => randomUUID());
    await db.ontologyConcept.createMany({ data: ids.map((id, i) => ({ id, ontologyId, name: `Concept${i}`, type: 'entity' as const, description: `The concept ${i}`, position: i })) });
    await db.ontologyConceptRelationship.createMany({
      data: ids.slice(1).map((conceptId, i) => ({ ontologyId, conceptId, name: 'follows', roles: [{ concept: `Concept${i}` }], verbalizes: [`{Concept${i + 1}} follows {Concept${i}}`] })),
    });
    await db.ontologyConceptMapping.createMany({ data: ids.map((conceptId, i) => ({ ontologyId, conceptId, objectMappings: [{ concept: `Concept${i}`, expression: 'orders.id' }] })) });
    return { ontologyId, ids };
  }
  /** A model that was written before change history, without its element rows. */
  async function olderModel(document: any, version = 4) {
    const { id } = await model({ document, rows: [], parts: [] }, version);
    await db.semanticModelContextPart.create({ data: { semanticModelId: id, kind: 'text', title: 'Rules', text: 'Net of refunds.', position: 0 } });
    return id;
  }
  const recorded = (subject: HistorySubject) =>
    db.changeVersion.findMany({ where: subject, select: { version: true, action: true, actorUserId: true, itemCount: true, untrackedBefore: true } });
  const baseline = (version: number) => ({ version, action: 'baseline', actorUserId: null, itemCount: 0, untrackedBefore: false });
  const baselineView = (version: number) => ({
    version, action: 'baseline', createdAt: expect.any(Date), actor: null, counts: {}, labels: [], elementCount: 0, reason: null, fileName: null,
    restoredFromVersion: null, current: true, pin: null, marks: [], untrackedBefore: false, detailOmitted: false,
  });

  describe('the first read', () => {
    it('stores one baseline of a model without history, and without element rows', async () => {
      const id = await olderModel(salesDocument());
      const page = await models.list(id, lucia, listed());
      expect(page).toMatchObject({ total: 1, currentVersion: 4, items: [baselineView(4)] });
      expect(page.historyStartsAt).toEqual(page.items[0].createdAt);
      expect(await recorded({ semanticModelId: id })).toEqual([baseline(4)]);
      expect(documentFromState(await loadState(db, { semanticModelId: id }, 4))).toEqual((await db.semanticModel.findUniqueOrThrow({ where: { id } })).model);

      expect(await models.authors(id)).toEqual({ items: [] });
      expect(await models.getVersion(id, lucia, 4, paged())).toMatchObject({ previousVersion: null, restorableWhole: false, items: [], total: 0 });
      // The rows were made with the baseline, and lead to their element in it
      const rows = await db.semanticModelElement.findMany({ where: { semanticModelId: id } });
      expect(rows).toHaveLength(rowsFor(salesDocument()).length);
      const { id: rowId } = rows.find((r) => r.key === 'net_revenue')!;
      expect(await models.ofElement(id, lucia, rowId, paged())).toMatchObject({ kind: 'metric', key: 'net_revenue', exists: true, total: 1, items: [{ version: 4, action: 'baseline', actor: null, change: 'unchanged' }] });
      expect(await recorded({ semanticModelId: id })).toHaveLength(1);
    });

    it('stores one baseline of a layer without history', async () => {
      const { ontologyId, ids } = await olderLayer(3);
      expect(await layers.list(ontologyId, lucia, listed())).toMatchObject({ total: 1, currentVersion: 3, items: [baselineView(3)] });
      expect(await recorded({ ontologyId })).toEqual([baseline(3)]);
      const layer = await new BusinessOntologyReadService(db as unknown as PrismaService).loadLayer(ontologyId);
      expect(businessDocumentsOf(await loadState(db, { ontologyId }, 3))).toMatchObject({ ontology: layer.document, mappings: layer.mappings });

      const timeline = await layers.ofConcept(ontologyId, lucia, 'Concept1', paged());
      expect(timeline).toMatchObject({ lineageId: ids[1], kind: 'concept', exists: true, items: [{ version: 3, change: 'unchanged' }] });
      expect(await layers.element(ontologyId, lucia, mappingLineage(ids[1]), paged())).toMatchObject({ kind: 'mapping', key: 'Concept1', total: 1 });
      expect(await recorded({ ontologyId })).toHaveLength(1);
    });

    it('stores one when several come at once, whatever they ask for', async () => {
      const id = await olderModel(salesDocument());
      const { ontologyId } = await olderLayer(3);
      const pages = await Promise.all([
        models.list(id, lucia, listed()),
        models.list(id, javier, listed()),
        models.authors(id).then(() => models.list(id, javier, listed())),
        layers.list(ontologyId, lucia, listed()),
        layers.list(ontologyId, javier, listed()),
        layers.compare(ontologyId, javier, { from: 3, to: 3, ...paged() }),
      ]);
      expect(pages.map((p) => p.total)).toEqual([1, 1, 1, 1, 1, 0]);
      expect(await recorded({ semanticModelId: id })).toEqual([baseline(4)]);
      expect(await recorded({ ontologyId })).toEqual([baseline(3)]);
    });

    it('stores none for a subject that is being deleted', async () => {
      const id = await olderModel(salesDocument());
      const { ontologyId } = await olderLayer(2);
      await db.semanticModel.update({ where: { id }, data: { status: 'deleting' } });
      await db.ontology.update({ where: { id: ontologyId }, data: { status: 'deleting' } });
      const nothing = { items: [], total: 0, historyStartsAt: null };
      expect(await models.list(id, lucia, listed())).toMatchObject({ ...nothing, currentVersion: 4 });
      expect(await layers.list(ontologyId, lucia, listed())).toMatchObject({ ...nothing, currentVersion: 3 });
      expect(await code(models.getVersion(id, lucia, 4, paged()))).toEqual({ status: 404, code: 'HISTORY_VERSION_NOT_FOUND' });
      expect(await db.changeVersion.count({ where: { OR: [{ semanticModelId: id }, { ontologyId }] } })).toBe(0);
      expect(await db.semanticModelElement.count({ where: { semanticModelId: id } })).toBe(0);
    });

    it('stores none for an ontology without a layer', async () => {
      const { id: semanticModelId } = await model(sales());
      const ontologyId = (await db.ontology.create({ data: { name: `ch1166-${randomUUID()}`, semanticModelId, status: 'ready' } })).id;
      expect(await layers.list(ontologyId, lucia, listed())).toMatchObject({ items: [], total: 0, currentVersion: 0, historyStartsAt: null });
      expect(await layers.authors(ontologyId)).toEqual({ items: [] });
      expect(await code(layers.ofConcept(ontologyId, lucia, 'Client', paged()))).toEqual({ status: 404, code: 'HISTORY_ELEMENT_NOT_FOUND' });
      expect(await db.changeVersion.count({ where: { ontologyId } })).toBe(0);
    });
  });

  describe('a business layer', () => {
    const item = (kind: HistoryItem['kind'], key: string, fragment: object, parentLineageId: string | null = null, elementId: string | null = null): HistoryItem =>
      ({ kind, key, parentLineageId, elementId, side: { fragment: fragment as any, row: null } });

    it('has the same reads', async () => {
      const { id: semanticModelId } = await model(sales());
      const ontologyId = (await db.ontology.create({ data: { name: `ch1166-${randomUUID()}`, semanticModelId, status: 'ready' } })).id;
      const root = (await db.ontologyBusinessModel.create({ data: { ontologyId, name: 'Ventas', version: 3 } })).id;
      const client = (await db.ontologyConcept.create({ data: { ontologyId, name: 'Client', type: 'entity' } })).id;
      const vip = (await db.ontologyConcept.create({ data: { ontologyId, name: 'Vip', type: 'entity', extends: ['Client'] } })).id;
      const old = randomUUID();
      const base = (clientName: string, description: string, withOld: boolean): HistoryState => ({
        items: new Map([
          [root, item('root', 'root', { name: 'Ventas' }, null, root)],
          [client, item('concept', clientName, { name: clientName, description }, null, client)],
          [vip, item('concept', 'Vip', { name: 'Vip', extends: [clientName] }, null, vip)],
          ...(withOld ? [[old, item('concept', 'Refund', { name: 'Refund' }, null, old)] as const] : []),
        ]),
        order: { concepts: [client, vip, ...(withOld ? [old] : [])] },
      });
      const states = [base('Buyer', 'Who buys', true), base('Client', 'Who buys', true), base('Client', 'Who buys a lot', false)];
      const actions: ChangeAction[] = ['baseline', 'concept_edited', 'concept_deleted'];
      for (const [i, after] of states.entries()) {
        await db.$transaction((tx) =>
          insertVersion(tx, { ontologyId }, { version: i + 1, before: i ? states[i - 1] : null, after, fullCopyEvery: 25, meta: { action: actions[i], actorUserId: javier } }));
      }

      expect((await layers.list(ontologyId, lucia, listed({ type: 'edit' }))).items.map((v) => v.version)).toEqual([3, 2]);
      expect(await layers.authors(ontologyId)).toEqual({ items: [{ id: javier, displayName: 'Javier Castillo' }] });
      const { items } = await layers.getVersion(ontologyId, lucia, 3, paged());
      expect(items).toMatchObject([
        { kind: 'concept', key: 'Client', usedBy: { concepts: 1, verifiedQueries: null, metrics: null } },
        { kind: 'concept', key: 'Refund', change: 'removed', usedBy: { concepts: null } },
      ]);
      expect((await layers.compare(ontologyId, lucia, { from: 1, to: 3, ...paged() })).total).toBe(3);
      const timeline = await layers.ofConcept(ontologyId, lucia, 'Client', paged());
      expect(timeline.items.map((e) => [e.version, e.key])).toEqual([[3, 'Client'], [2, 'Client'], [1, 'Buyer']]);
      expect(await layers.element(ontologyId, lucia, client, paged())).toEqual(timeline);
      expect(await layers.ofConcept(ontologyId, lucia, 'Refund', paged())).toMatchObject({ exists: false, lineageId: old });
      expect(await code(layers.ofConcept(ontologyId, lucia, 'Nobody', paged()))).toEqual({ status: 404, code: 'HISTORY_ELEMENT_NOT_FOUND' });
    });
  });

  describe('at size', () => {
    const timed = async <T>(what: string, work: () => Promise<T>, limitMs: number): Promise<T> => {
      const start = performance.now();
      const result = await work();
      const ms = Math.round(performance.now() - start);
      process.stdout.write(`      ${what}: ${ms} ms\n`);
      expect(ms).toBeLessThan(limitMs);
      return result;
    };

    const bigDocument = () => ({
      version: '0.1.1',
      semantic_model: [{
        name: 'big',
        datasets: Array.from({ length: 500 }, (_, d) => ({ name: `d${d}`, source: `ventas.public.d${d}`, primary_key: ['f0'], fields: Array.from({ length: 10 }, (_, f) => field(`f${f}`)) })),
        metrics: [{ name: 'total', expression: expr('SUM(d0.f1)') }],
      }],
    });

    // Far from the limits of its transaction (60 s) and of the request (50 s), also on a slower machine
    it('makes the first version of a model of 5,000 fields within a request', async () => {
      const id = await olderModel(bigDocument());
      const page = await timed('the first read of a model with 5,000 fields', () => runWithRequestBudget(REQUEST_BUDGET_MS, () => models.list(id, lucia, listed())), 15_000);
      expect(page).toMatchObject({ total: 1, items: [{ version: 4, action: 'baseline' }] });
      expect(await db.semanticModelElement.count({ where: { semanticModelId: id } })).toBe(5_501);
      expect((await loadState(db, { semanticModelId: id }, 4)).items.size).toBeGreaterThan(5_501);
    });

    it('makes the first version of a layer of 5,000 concepts within a request', async () => {
      const { ontologyId } = await olderLayer(5_000);
      const page = await timed('the first read of a layer with 5,000 concepts', () => runWithRequestBudget(REQUEST_BUDGET_MS, () => layers.list(ontologyId, lucia, listed())), 15_000);
      expect(page).toMatchObject({ total: 1, items: [{ version: 3, action: 'baseline' }] });
      // Each with its mapping, all but the first with a relationship, and the root
      expect((await loadState(db, { ontologyId }, 3)).items.size).toBe(15_000);
    });

    it('works out a version that touched 5,500 elements, in pages', async () => {
      const document = bigDocument();
      const { id, record, lineage } = await model({ document, rows: rowsFor(document), parts: [] });
      await record(() => undefined);
      await record((s) => {
        for (const d of main(s).datasets) {
          d.description = 'x';
          for (const f of d.fields) f.description = 'y';
        }
      }, { action: 'imported' });
      const detail = await timed('a version with 5,500 changed elements', () => models.getVersion(id, lucia, 2, paged({ pageSize: 200 })), 8_000);
      expect(detail).toMatchObject({ detailOmitted: true, total: 5_500, totalPages: 28 });
      expect(detail.items).toHaveLength(200);
      expect(detail.items[0]).toMatchObject({ kind: 'dataset', key: 'd0', usedBy: { verifiedQueries: 0, concepts: 0, metrics: 1 } });
      expect((await models.getVersion(id, lucia, 2, paged({ page: 28, pageSize: 200 }))).items).toHaveLength(100);
      expect((await timed('a comparison of 5,500 changed elements', () => models.compare(id, lucia, { from: 1, to: 2, ...paged() }), 8_000)).total).toBe(5_500);
      const timeline = await models.element(id, lucia, lineage('dataset', 'd0'), paged());
      expect(timeline).toMatchObject({ exists: true, omittedVersions: [2], total: 1 });
    });

    it('lists a page of 10,000 versions within 500 ms', async () => {
      const { id } = await model(sales(), 10_000);
      const subject: HistorySubject = { semanticModelId: id };
      const ids = Array.from({ length: 10_000 }, () => randomUUID());
      const summary = { counts: { metric: { added: 0, changed: 1, removed: 0, affected: 0 } }, labels: [] };
      for (let i = 0; i < ids.length; i += 1_000) {
        const part = ids.slice(i, i + 1_000);
        await db.changeVersion.createMany({
          data: part.map((v, n) => ({ ...subject, id: v, version: i + n + 1, action: 'element_edited', actorUserId: lucia, stateHash: 'sha256:0', itemCount: 1, summary })) as Prisma.ChangeVersionCreateManyInput[],
        });
        await db.changeItem.createMany({
          data: part.map((versionId, n) => ({ versionId, kind: 'metric', lineageId: randomUUID(), key: `metric_${i + n}`, change: 'changed', fields: ['description'] })),
        });
      }
      await db.$executeRaw`ANALYZE change_versions, change_items`;
      expect((await timed('GET H over 10,000 versions', () => models.list(id, lucia, listed()), 500)).totalPages).toBe(400);
      expect((await timed('GET H with q over 10,000 versions', () => models.list(id, lucia, listed({ q: 'metric_77' })), 500)).total).toBe(111);
    });
  });

  describe('what the write routes record, read over HTTP', () => {
    let real: RealApp;
    let http: ApiClient;
    let token: string;
    let userId: string;

    beforeAll(async () => {
      seedDatabase(database!);
      useEnvironment(database!, {});
      real = await bootRealApp();
      http = new ApiClient(real.app);
      const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
      const user = await db.user.create({
        data: { email: `ch1166-${randomUUID()}@example.test`, displayName: 'Mateo Solano', userRoles: { create: { roleId: role.id } } },
        include: { userRoles: { include: { role: true } } },
      });
      userId = user.id;
      const { AuthService } = require('../src/auth/auth.service') as typeof import('../src/auth/auth.service');
      token = (await real.module.get(AuthService, { strict: false }).generateTokens(user)).accessToken;
    });

    afterAll(async () => {
      if (userId) {
        await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
        await db.user.delete({ where: { id: userId } });
      }
      await real?.close();
    });

    async function send(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: unknown, ifMatch?: number) {
      const res = await http.send(method, `/api${path}`, { token, body, headers: ifMatch === undefined ? {} : { 'If-Match': `"${ifMatch}"` } });
      if (res.status >= 300) throw new Error(`${method} ${path} answered ${res.status}: ${res.text}`);
      return res.body?.data ?? res.body;
    }
    /** A read, whose answer has exactly the documented fields. */
    async function get(schema: { parse(value: unknown): any }, path: string) {
      const answer = await send('get', path);
      expect(schema.parse(answer)).toEqual(answer);
      return answer;
    }
    const me = () => ({ id: userId, displayName: 'Mateo Solano' });
    /** Every version, and the elements of each as short text, newest first. */
    async function story(history: string) {
      const { items } = await get(HistoryPageSchema, `${history}?pageSize=100`);
      const versions = [];
      for (const v of items) {
        const detail = await get(HistoryVersionDetailSchema, `${history}/${v.version}`);
        expect(detail).toMatchObject(v);
        expect(detail.total).toBe(detail.items.length);
        versions.push({ v, detail, changes: detail.items.map((i: any) => `${i.change} ${i.kind} ${i.previousKey ? `${i.previousKey} > ` : ''}${i.key} [${i.fields}]`) });
      }
      return versions;
    }

    it('a semantic model', async () => {
      const raw: any = {
        version: '0.1.1',
        semantic_model: [{
          name: 'sales',
          datasets: [
            { name: 'customers', source: 'ventas.public.customers', primary_key: ['id'], fields: [field('id'), field('name')] },
            { name: 'orders', source: 'ventas.public.orders', primary_key: ['id'], fields: [field('id'), field('customer_id'), field('amount')] },
          ],
          relationships: [{ name: 'orders_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] }],
          metrics: [{ name: 'revenue', expression: expr('SUM(orders.amount)'), description: 'Revenue' }],
        }],
      };
      validateAndFixModel(raw);
      const id = await olderModel(checkOssieDocument(raw).document);
      const at = `/semantic-models/${id}`;
      const element = async (kind: string, key: string) =>
        (await db.semanticModelElement.findUniqueOrThrow({ where: { semanticModelId_kind_key: { semanticModelId: id, kind: kind as any, key } } })).id;

      expect(await get(HistoryPageSchema, `${at}/history`)).toMatchObject({ total: 1, items: [{ version: 4, action: 'baseline', actor: null }] });
      const metricId = await element('metric', 'revenue');
      await send('patch', `${at}/elements/${metricId}`, { reviewStatus: 'accepted' }, 4);
      await send('put', `${at}/elements/${metricId}`, { fragment: { name: 'net_revenue', expression: expr('SUM(orders.amount) - 1'), description: 'Revenue' } }, 5);
      await send('put', `${at}/domains`, { domains: [{ name: 'Sales' }], assignments: [{ dataset: 'orders', domain: 'Sales' }] }, 6);
      await send('put', `${at}/context`, { parts: [{ kind: 'text', title: 'Notes', text: 'Amounts are net.' }] }, 7);
      const document = (await db.semanticModel.findUniqueOrThrow({ where: { id } })).model as any;
      document.semantic_model[0].datasets[0].description = 'People who buy';
      await send('post', `${at}/import`, { document, mode: 'replace', fileName: 'ventas.yaml' }, 8);

      const versions = await story(`${at}/history`);
      expect(versions.map(({ v }) => [v.version, v.action, v.fileName, v.marks, v.actor, v.untrackedBefore])).toEqual([
        [9, 'imported', 'ventas.yaml', [], me(), false],
        [8, 'context_updated', null, ['before_import'], me(), false],
        [7, 'domains_changed', null, [], me(), false],
        [6, 'element_edited', null, [], me(), false],
        [5, 'element_reviewed', null, [], me(), false],
        [4, 'baseline', null, [], null, false],
      ]);
      expect(versions.map(({ v, changes }) => [v.version, v.elementCount, changes])).toEqual([
        [9, 1, ['changed dataset customers [description]']],
        [8, 2, ['added context Notes []', 'removed context Rules []']],
        [7, 1, ['changed domains domains [content]']],
        [6, 1, ['changed metric revenue > net_revenue [name,expression]']],
        [5, 1, ['changed metric revenue [review_status]']],
        [4, 0, []],
      ]);
      expect(versions[3].v.labels).toEqual([{ kind: 'metric', key: 'net_revenue', fields: ['name', 'expression'] }]);
      expect(await get(HistoryAuthorsSchema, `${at}/history/authors`)).toEqual({ items: [me()] });

      const timeline = await get(HistoryTimelineSchema, `${at}/elements/${metricId}/history`);
      expect(timeline).toMatchObject({ kind: 'metric', key: 'net_revenue', exists: true, total: 3 });
      expect(await get(HistoryTimelineSchema, `${at}/history/elements/${timeline.lineageId}`)).toEqual(timeline);
      const context = versions.find(({ v }) => v.version === 8)!.detail.items.find((i: any) => i.after);
      expect(context.after.fragment).toMatchObject({ title: 'Notes', text: 'Amounts are net.', textLength: 16, textTruncated: false });
      expect(await get(HistoryComparisonSchema, `${at}/history/compare?from=4&to=9`)).toMatchObject({ from: 4, to: 9 });
      for (const [type, found] of [['import', [9]], ['review', [5]], ['edit', [8, 7, 6]]] as const) {
        expect((await get(HistoryPageSchema, `${at}/history?type=${type}`)).items.map((v: any) => v.version)).toEqual(found);
      }
    });

    it('a business layer', async () => {
      const { id: semanticModelId } = await model(sales());
      const ontologyId = (await db.ontology.create({ data: { name: `ch1166-${randomUUID()}`, semanticModelId, status: 'ready' } })).id;
      const at = `/ontologies/${ontologyId}/business`;
      expect(await get(HistoryPageSchema, `${at}/history`)).toMatchObject({ total: 0, currentVersion: 0 });

      const concept = (name: string, extra: object = {}) => ({ name, type: 'EntityType', ...extra });
      const placed = (by: string) => ({ relationships: [{ name: 'placed_by', roles: [{ concept: by }], verbalizes: [`{Order} is placed by {${by}}`] }] });
      await send('post', `${at}/concepts`, concept('Client', { description: 'Who buys' }));
      await send('post', `${at}/concepts`, concept('Order', placed('Client')));
      await send('put', `${at}/concepts/Order/mapping`, { object_mappings: [{ expression: 'orders.id' }] });
      const { id: clientId, version } = await db.ontologyConcept.findFirstOrThrow({ where: { ontologyId, name: 'Client' } });
      await send('put', `${at}/concepts/Client`, concept('Customer', { description: 'Who buys' }), version);
      const { id: orderId } = await db.ontologyConcept.findFirstOrThrow({ where: { ontologyId, name: 'Order' } });
      await send('delete', `${at}/concepts/Order`);

      const versions = await story(`${at}/history`);
      expect(versions.map(({ v }) => [v.version, v.action, v.actor])).toEqual([
        [5, 'concept_deleted', me()], [4, 'concept_edited', me()], [3, 'mapping_edited', me()], [2, 'concept_added', me()], [1, 'concept_added', me()],
      ]);
      expect(versions.map(({ v, changes }) => [v.version, v.elementCount, changes])).toEqual([
        [5, 3, ['removed concept Order []', 'removed concept_relationship placed_by []', 'removed mapping Order []']],
        [4, 2, ['changed concept Client > Customer [name]', 'changed concept_relationship placed_by [other]']],
        [3, 1, ['added mapping Order []']],
        [2, 2, ['added concept Order []', 'added concept_relationship placed_by []']],
        [1, 2, ['added concept Client []', 'added root root []']],
      ]);
      expect(versions[0].v.labels.map((l: any) => l.kind)).toEqual(['concept', 'concept_relationship', 'mapping']);

      // Elements whose lineage is computed are found by it, gone or not
      const relationship = await get(HistoryTimelineSchema, `${at}/history/elements/${relationshipLineage(orderId, 'placed_by')}`);
      expect(relationship).toMatchObject({ kind: 'concept_relationship', key: 'placed_by', exists: false });
      expect(relationship.items.map((e: any) => [e.version, e.change])).toEqual([[5, 'removed'], [4, 'changed'], [2, 'added']]);
      const mapping = await get(HistoryTimelineSchema, `${at}/history/elements/${mappingLineage(orderId)}`);
      expect(mapping.items.map((e: any) => [e.version, e.change])).toEqual([[5, 'removed'], [3, 'added']]);
      const client = await get(HistoryTimelineSchema, `${at}/concepts/Customer/history`);
      expect(client).toMatchObject({ lineageId: clientId, exists: true, total: 2 });
      expect((await get(HistoryTimelineSchema, `${at}/concepts/Client/history`)).lineageId).toBe(clientId);
      expect(await get(HistoryTimelineSchema, `${at}/concepts/Order/history`)).toMatchObject({ lineageId: orderId, exists: false });
      expect(await get(HistoryComparisonSchema, `${at}/history/compare?from=2&to=5`)).toMatchObject({ total: 3 });
      expect((await get(HistoryPageSchema, `${at}/history?type=edit&q=placed`)).items.map((v: any) => v.version)).toEqual([5, 4, 2]);
    });
  });
});
