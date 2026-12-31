/**
 * #639: importing into a model with several sources. Every dataset must be in
 * one of them: by its `source_key`, its database, or `sourceMap`. Mocked
 * database; the transaction is covered by the pg specs of the import.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock, mockPrismaTransaction } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, authHeader } from './helpers/auth-mock.helper';
import { createMockSemanticModel } from './fixtures/test-data.factory';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { toYaml } from '../src/semantic-models/agent/osi/yaml-serializer';
import { setSourceKey, statedSourceKey } from '../src/semantic-models/sources/dataset-source';
import { dataset, field, twoSourceModel } from '../src/semantic-models/sources/__tests__/two-sources.fixture';

const id = '123e4567-e89b-12d3-a456-426614174639';
const VENTAS = '123e4567-e89b-12d3-a456-426614174001';
const OPS = '123e4567-e89b-12d3-a456-426614174002';

const sourceRow = (key: string, connectionId: string, databaseName: string) => ({
  key,
  connectionId,
  databaseName,
  connection: { name: `${key} warehouse`, dbType: 'postgresql', host: 'secret-host.internal' },
});
const TWO = [sourceRow('ventas', VENTAS, 'erp'), sourceRow('ops', OPS, 'ops')];
const PRIVATE = new RegExp(`${VENTAS}|${OPS}|secret-host`);

/** As the server stores it: after the structural fixer and the schema normalisation. */
function asStored(raw: any): any {
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document;
}
const stored = () => asStored(twoSourceModel());

/** The stored document with the databases of another deployment, and no source keys. */
function elsewhere(): any {
  const doc = twoSourceModel();
  for (const d of doc.semantic_model[0].datasets) {
    d.source = d.source.replace(/^erp\./, 'erp_prod.').replace(/^ops\./, 'ops_prod.');
    delete d.custom_extensions;
  }
  return doc;
}

describe('Semantic model import with several sources (#639)', () => {
  let context: TestContext;
  let token: string;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  const useModel = (model: unknown, sources: unknown[]) =>
    context.prismaMock.semanticModel.findUnique.mockResolvedValue({
      ...createMockSemanticModel({ id, connectionId: VENTAS, name: 'Shop', model: model as never, modelVersion: 3, tableCount: 4 }),
      sources,
    });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    // The import reads the ontologies on the model (OSL.9); these models have none
    context.prismaMock.ontology.findMany.mockResolvedValue([]);
    mockPrismaTransaction();
    useModel(stored(), TWO);
    context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);
    context.prismaMock.semanticModel.updateMany.mockResolvedValue({ count: 1 });
    context.prismaMock.semanticModelElement.count.mockResolvedValue(20);
    context.prismaMock.semanticModelElement.findMany.mockResolvedValue([]);
    context.prismaMock.semanticModelElement.createMany.mockResolvedValue({ count: 0 });
    context.prismaMock.semanticModelElement.updateMany.mockResolvedValue({ count: 0 });
    token = (await createMockContributorUser(context)).accessToken;
  });

  const post = (body: Record<string, unknown>, ifMatch: string | null = body.dryRun ? null : '3') => {
    const req = request(context.app.getHttpServer()).post(`/api/semantic-models/${id}/import`).set(authHeader(token));
    if (ifMatch) req.set('If-Match', ifMatch);
    return req.send(body);
  };
  const written = () => (context.prismaMock.semanticModel.updateMany.mock.calls[0][0] as any).data.model.semantic_model[0].datasets;
  const nothingWritten = () => {
    expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
    expect(context.prismaMock.semanticModelElement.createMany).not.toHaveBeenCalled();
    expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: 'semantic_model.imported' }) }),
    );
  };

  describe('a two-database document without a map', () => {
    it.each(['replace', 'merge'])('422 IMPORT_SOURCE_UNMAPPED on a dry run and on apply (%s), nothing written', async (mode) => {
      const document = toYaml(elsewhere());
      for (const dryRun of [true, false]) {
        const res = await post({ document, mode, dryRun }).expect(422);
        expect(res.body.code).toBe('IMPORT_SOURCE_UNMAPPED');
        expect(res.body.details.unmapped).toEqual([
          { dataset: 'orders', source: 'erp_prod.public.orders' },
          { dataset: 'customers', source: 'erp_prod.public.customers' },
          { dataset: 'ops_orders', source: 'ops_prod.public.orders' },
          { dataset: 'ops_customers', source: 'ops_prod.public.customers' },
        ]);
        expect(JSON.stringify(res.body)).not.toMatch(PRIVATE);
      }
      nothingWritten();
    });

    it('a part of a map lists only what is left', async () => {
      const res = await post({ document: elsewhere(), mode: 'replace', dryRun: true, sourceMap: { erp_prod: 'ventas' } }).expect(422);
      expect(res.body.details.unmapped.map((u: any) => u.dataset)).toEqual(['ops_orders', 'ops_customers']);
    });
  });

  describe('with a map', () => {
    const byDatabase = { erp_prod: 'ventas', OPS_PROD: 'ops' };

    it('a dry run by database says where each dataset goes and writes nothing', async () => {
      const res = await post({ document: elsewhere(), mode: 'replace', dryRun: true, sourceMap: byDatabase }).expect(200);
      expect(res.body.data.valid).toBe(true);
      expect(res.body.data.sourceMapping).toEqual([
        { dataset: 'orders', sourceKey: 'ventas' },
        { dataset: 'customers', sourceKey: 'ventas' },
        { dataset: 'ops_orders', sourceKey: 'ops' },
        { dataset: 'ops_customers', sourceKey: 'ops' },
      ]);
      expect(JSON.stringify(res.body)).not.toMatch(PRIVATE);
      nothingWritten();
    });

    it('applies, writes the source keys of the model, and answers no sourceMapping', async () => {
      const res = await post({ document: elsewhere(), mode: 'replace', sourceMap: byDatabase }).expect(200);
      expect(res.body.data.dryRun).toBe(false);
      expect(res.body.data).not.toHaveProperty('sourceMapping');
      expect(written().map((d: any) => [d.name, statedSourceKey(d)])).toEqual([
        ['orders', 'ventas'],
        ['customers', 'ventas'],
        ['ops_orders', 'ops'],
        ['ops_customers', 'ops'],
      ]);
      // The text of `source` is the document's own; no connection is named anywhere
      expect(written()[0].source).toBe('erp_prod.public.orders');
      expect(JSON.stringify(written())).not.toMatch(PRIVATE);
      expect(JSON.stringify(res.body)).not.toMatch(PRIVATE);
    });

    it('maps by the source key the document states', async () => {
      const document = elsewhere();
      document.semantic_model[0].datasets.forEach((d: any) => setSourceKey(d, d.name.startsWith('ops_') ? 'support' : 'sales'));
      await post({ document, mode: 'replace', dryRun: true }).expect(422);
      const res = await post({ document, mode: 'replace', sourceMap: { sales: 'ventas', support: 'ops' } }).expect(200);
      expect(res.body.data.valid).toBe(true);
      expect(written().map(statedSourceKey)).toEqual(['ventas', 'ventas', 'ops', 'ops']);
    });

    it('a map to a source the model does not have is unmapped', async () => {
      const res = await post({ document: elsewhere(), mode: 'replace', sourceMap: { erp_prod: 'nope', ops_prod: 'ops' } }).expect(422);
      expect(res.body.code).toBe('IMPORT_SOURCE_UNMAPPED');
      expect(res.body.details.unmapped.map((u: any) => u.dataset)).toEqual(['orders', 'customers']);
      nothingWritten();
    });

    it.each([[{ erp_prod: '' }], [{ '': 'ventas' }], [['ventas']], [{ erp_prod: 1 }]])('400 on a bad sourceMap %j', async (sourceMap) => {
      await post({ document: elsewhere(), mode: 'replace', dryRun: true, sourceMap }).expect(400);
    });
  });

  it('a document of this model needs no map: its keys and databases tell', async () => {
    const res = await post({ document: toYaml(stored()), mode: 'replace', dryRun: true }).expect(200);
    expect(res.body.data.sourceMapping.map((m: any) => m.sourceKey)).toEqual(['ventas', 'ventas', 'ops', 'ops']);
    expect(res.body.data.documentChanged).toBe(false);
  });

  describe('a model with one source', () => {
    /** Stored databases that are not the one the source names today. */
    const single = () =>
      asStored({
        version: '0.1.1',
        semantic_model: [{ name: 'shop', datasets: [dataset('orders', 'old_db.public.orders', null, [field('id')])], relationships: [], metrics: [] }],
      });

    beforeEach(() => useModel(single(), [sourceRow('ventas', VENTAS, 'erp')]));

    it('still imports the databases it stores, and writes no source key', async () => {
      const document = single();
      document.semantic_model[0].datasets[0].description = 'Orders';
      const res = await post({ document, mode: 'replace' }).expect(200);
      expect(res.body.data.valid).toBe(true);
      expect(written()[0].source).toBe('old_db.public.orders');
      expect(statedSourceKey(written()[0])).toBeNull();
    });

    it('takes a source with no database as its own, and asks about another database', async () => {
      const document = single();
      document.semantic_model[0].datasets[0].source = 'public.orders';
      await post({ document, mode: 'replace', dryRun: true }).expect(200);
      document.semantic_model[0].datasets[0].source = 'crm.public.orders';
      const res = await post({ document, mode: 'replace', dryRun: true }).expect(422);
      expect(res.body.details.unmapped).toEqual([{ dataset: 'orders', source: 'crm.public.orders' }]);
    });
  });
});
