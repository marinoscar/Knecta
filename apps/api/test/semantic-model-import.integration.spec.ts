/**
 * SMQ.15 (#323): the HTTP surface of import, validate and the export audit
 * (RBAC, request validation, status codes, audit meta). Mocked database; the
 * transaction and the element reconcile run against PostgreSQL in
 * semantic-model-import.pg.integration.spec.ts.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { Prisma } from '@prisma/client';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock, mockPrismaTransaction } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createMockSemanticModel } from './fixtures/test-data.factory';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { toYaml } from '../src/semantic-models/agent/osi/yaml-serializer';
import { exportToOssie03 } from '../src/semantic-models/agent/osi/ossie-03';
import { BULK_TRANSACTION_OPTIONS } from '../src/semantic-models/elements/element-batch';

const id = '123e4567-e89b-12d3-a456-426614174323';
const connectionId = '123e4567-e89b-12d3-a456-426614174001';

function storedShop(): any {
  const raw = shopModel();
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document;
}

describe('Semantic model import, validate and export (Integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    // The import reads the ontologies on the model (OSL.9); these models have none
    context.prismaMock.ontology.findMany.mockResolvedValue([]);
    mockPrismaTransaction();
    context.prismaMock.semanticModel.findUnique.mockResolvedValue({
      ...createMockSemanticModel({ id, connectionId, name: 'Shop', model: storedShop(), modelVersion: 3, tableCount: 3 }),
      sources: [{ key: 'shop', connectionId, databaseName: 'testdb', connection: { name: 'Shop', dbType: 'postgresql' } }],
    });
    // The source check cannot reach a connection here: it reports inconclusive
    context.prismaMock.dataConnection.findUnique.mockResolvedValue(null);
  });

  const server = () => context.app.getHttpServer();

  describe('POST /api/semantic-models/:id/import', () => {
    it('401 without a token, 403 without semantic_models:write', async () => {
      await request(server()).post(`/api/semantic-models/${id}/import`).send({ document: 'x', mode: 'replace' }).expect(401);
      const viewer = await createMockViewerUser(context);
      await request(server())
        .post(`/api/semantic-models/${id}/import`)
        .set(authHeader(viewer.accessToken))
        .send({ document: toYaml(storedShop()), mode: 'replace', dryRun: true })
        .expect(403);
    });

    it('400 on a bad envelope', async () => {
      const user = await createMockContributorUser(context);
      await request(server()).post(`/api/semantic-models/${id}/import`).set(authHeader(user.accessToken)).send({ document: 'x', mode: 'upsert' }).expect(400);
      await request(server()).post(`/api/semantic-models/${id}/import`).set(authHeader(user.accessToken)).send({ mode: 'replace' }).expect(400);
    });

    it('a dry run answers the diff and writes nothing', async () => {
      const user = await createMockContributorUser(context);
      const doc = storedShop();
      doc.semantic_model[0].datasets.pop();
      const res = await request(server())
        .post(`/api/semantic-models/${id}/import`)
        .set(authHeader(user.accessToken))
        .send({ document: JSON.stringify(doc), format: 'json', mode: 'replace', dryRun: true })
        .expect(200);
      expect(res.body.data).toMatchObject({ dryRun: true, valid: true, modelVersion: 3, documentChanged: true });
      expect(res.body.data.diff.dataset.removed).toEqual(['notes']);
      expect(res.body.data.sources.status).toBe('inconclusive');
      expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
      expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'semantic_model.imported' }) }),
      );
    });

    it('428 without If-Match, 409 when stale, 400 on a malformed If-Match', async () => {
      const user = await createMockContributorUser(context);
      const body = { document: toYaml(storedShop()), mode: 'replace' };
      const missing = await request(server()).post(`/api/semantic-models/${id}/import`).set(authHeader(user.accessToken)).send(body).expect(428);
      expect(missing.body.code).toBe('IF_MATCH_REQUIRED');
      const stale = await request(server())
        .post(`/api/semantic-models/${id}/import`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"2"')
        .send(body)
        .expect(409);
      expect(stale.body.code).toBe('MODEL_VERSION_STALE');
      await request(server()).post(`/api/semantic-models/${id}/import`).set(authHeader(user.accessToken)).set('If-Match', 'abc').send(body).expect(400);
    });

    it('422 with located problems for unreadable text and a schema break', async () => {
      const user = await createMockContributorUser(context);
      const unreadable = await request(server())
        .post(`/api/semantic-models/${id}/import`)
        .set(authHeader(user.accessToken))
        .send({ document: 'semantic_model: [unclosed', mode: 'replace', dryRun: true })
        .expect(422);
      expect(unreadable.body.code).toBe('IMPORT_UNREADABLE');
      expect(unreadable.body.details.problems[0]).toMatchObject({ source: 'parse', line: expect.any(Number) });

      const doc = storedShop();
      doc.semantic_model[0].datasets[0].bogus = true;
      const invalid = await request(server())
        .post(`/api/semantic-models/${id}/import`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '3')
        .send({ document: doc, mode: 'replace' })
        .expect(422);
      expect(invalid.body.code).toBe('IMPORT_INVALID');
      expect(invalid.body.details.problems[0]).toMatchObject({
        source: 'ossie',
        pointer: '/semantic_model/0/datasets/0/bogus',
        element: { kind: 'dataset', key: 'customers' },
      });
      expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
    });

    it('applies with If-Match and audits counts only', async () => {
      const user = await createMockContributorUser(context);
      context.prismaMock.semanticModel.updateMany.mockResolvedValue({ count: 1 });
      context.prismaMock.semanticModelElement.count.mockResolvedValue(16);
      context.prismaMock.semanticModelElement.findMany.mockResolvedValue([]);
      context.prismaMock.semanticModelElement.createMany.mockResolvedValue({ count: 0 });
      context.prismaMock.semanticModelElement.updateMany.mockResolvedValue({ count: 0 });
      const doc = storedShop();
      doc.semantic_model[0].datasets.pop();
      const res = await request(server())
        .post(`/api/semantic-models/${id}/import`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '3')
        .send({ document: toYaml(doc), mode: 'replace' })
        .expect(200);
      expect(res.body.data).toMatchObject({ dryRun: false, valid: true, modelVersion: 4 });
      expect(context.prismaMock.semanticModel.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id, modelVersion: 3 }, data: expect.objectContaining({ modelVersion: 4, tableCount: 2 }) }),
      );
      const audit = context.prismaMock.auditEvent.create.mock.calls.find((c: any[]) => c[0].data.action === 'semantic_model.imported');
      expect(audit[0].data).toMatchObject({ actorUserId: user.id, targetType: 'semantic_model', targetId: id });
      expect(audit[0].data.meta).toMatchObject({ mode: 'replace', format: 'yaml', removed: 3, added: 0, changed: 0 });
      expect(JSON.stringify(audit[0].data.meta)).not.toMatch(/db\.public|ANSI_SQL|Revenue/);
    });
  });

  describe('a timed-out transaction (#533)', () => {
    it('answers 503 BULK_TIMEOUT over HTTP and audits nothing', async () => {
      const user = await createMockContributorUser(context);
      context.prismaMock.$transaction.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Transaction already closed', { code: 'P2028', clientVersion: 'test' }),
      );
      const doc = storedShop();
      doc.semantic_model[0].datasets.pop();
      const res = await request(server())
        .post(`/api/semantic-models/${id}/import`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '3')
        .send({ document: toYaml(doc), mode: 'replace' })
        .expect(503);
      expect(res.body.code).toBe('BULK_TIMEOUT');
      // #828: the limits of a bulk transaction, shortened so that this answer still passes the proxy (65 s)
      const limits = context.prismaMock.$transaction.mock.calls.at(-1)![1] as { maxWait: number; timeout: number };
      expect(limits.maxWait).toBeLessThanOrEqual(BULK_TRANSACTION_OPTIONS.maxWait);
      expect(limits.timeout).toBeGreaterThan(40_000);
      expect(limits.maxWait + limits.timeout).toBeLessThan(65_000);
      expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'semantic_model.imported' }) }),
      );
    });
  });

  describe('POST /api/semantic-models/:id/validate', () => {
    it('403 without semantic_models:write', async () => {
      const viewer = await createMockViewerUser(context);
      await request(server()).post(`/api/semantic-models/${id}/validate`).set(authHeader(viewer.accessToken)).send({}).expect(403);
    });

    it('validates the stored model and stores the Ossie result', async () => {
      const user = await createMockContributorUser(context);
      context.prismaMock.semanticModel.update.mockResolvedValue({});
      const res = await request(server()).post(`/api/semantic-models/${id}/validate`).set(authHeader(user.accessToken)).send({}).expect(200);
      expect(res.body.data).toMatchObject({
        stored: true,
        modelVersion: 3,
        ossie: { specVersion: '0.1.1', valid: true, problems: [] },
        knecta: { valid: true, problems: [] },
      });
      expect(context.prismaMock.semanticModel.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id }, data: expect.objectContaining({ specValid: true, specVersion: '0.1.1' }) }),
      );
    });

    it('accepts a request without a body', async () => {
      const user = await createMockContributorUser(context);
      context.prismaMock.semanticModel.update.mockResolvedValue({});
      const res = await request(server()).post(`/api/semantic-models/${id}/validate`).set(authHeader(user.accessToken)).expect(200);
      expect(res.body.data.stored).toBe(true);
    });

    it('validates a given document without storing', async () => {
      const user = await createMockContributorUser(context);
      const doc = storedShop();
      doc.semantic_model[0].metrics[0].bogus = 1;
      const res = await request(server())
        .post(`/api/semantic-models/${id}/validate`)
        .set(authHeader(user.accessToken))
        .send({ document: toYaml(doc), format: 'yaml' })
        .expect(200);
      expect(res.body.data.stored).toBe(false);
      expect(res.body.data.ossie.valid).toBe(false);
      expect(res.body.data.ossie.problems[0]).toMatchObject({ pointer: '/semantic_model/0/metrics/0/bogus', element: { kind: 'metric', key: 'total_revenue' } });
      expect(context.prismaMock.semanticModel.update).not.toHaveBeenCalled();
    });
  });

  describe('Ossie 0.3 documents (#768)', () => {
    /** The stored shop model as Knecta exports it. */
    const shop03 = (): any => exportToOssie03(storedShop()).document;
    const writable = () => {
      context.prismaMock.semanticModel.updateMany.mockResolvedValue({ count: 1 });
      context.prismaMock.semanticModelElement.count.mockResolvedValue(16);
      context.prismaMock.semanticModelElement.findMany.mockResolvedValue([]);
      context.prismaMock.semanticModelElement.createMany.mockResolvedValue({ count: 0 });
      context.prismaMock.semanticModelElement.updateMany.mockResolvedValue({ count: 0 });
    };
    const post = async (path: 'import' | 'validate', body: object, status = 200) => {
      const user = await createMockContributorUser(context);
      const req = request(server()).post(`/api/semantic-models/${id}/${path}`).set(authHeader(user.accessToken));
      return (await req.set('If-Match', '3').send(body).expect(status)).body;
    };
    const audits = () =>
      context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data).filter((d: any) => d.action === 'semantic_model.imported');

    /** A described field, an added description, and a metric Knecta cannot carry. */
    const edited = () => {
      const doc = shop03();
      doc.datasets[0].fields[0].description = 'ZZ secret description';
      doc.metrics.push({ name: 'zz_of_another', expression: { sql: 'AGG(orders.total_revenue)' } });
      return doc;
    };
    const LOSSY = [expect.objectContaining({ code: 'metric_agg_dropped', element: { kind: 'metric', key: 'zz_of_another' } })];

    describe.each(['replace', 'merge'] as const)('mode %s', (mode) => {
      it('a dry run answers the version, the diff and the lossy mappings, and writes nothing', async () => {
        const res = await post('import', { document: toYaml(edited()), mode, dryRun: true });
        expect(res.data).toMatchObject({ valid: true, specVersion: '0.3.0.dev0', lossy: LOSSY, documentChanged: true });
        expect(res.data.diff.field.changed).toEqual(['customers.customer_id']);
        expect(res.data.diff.metric).toEqual({ added: [], changed: [], removed: [] });
        expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
        expect(audits()).toEqual([]);
      });

      it('applied, stores the 0.1.1 shape and audits the version and a count, no document text', async () => {
        writable();
        const res = await post('import', { document: edited(), mode });
        expect(res.data).toMatchObject({ dryRun: false, specVersion: '0.3.0.dev0', lossy: LOSSY, modelVersion: 4 });
        const { data } = context.prismaMock.semanticModel.updateMany.mock.calls[0][0] as any;
        expect(data.model.version).toBe('0.1.1');
        expect(data.model.semantic_model[0].datasets[0].fields[0].description).toBe('ZZ secret description');
        expect(data.specVersion).toBe('0.1.1');
        expect(JSON.stringify(data.model)).not.toMatch(/nonportable|zz_of_another/);
        expect(audits()[0].meta).toMatchObject({ mode, specVersion: '0.3.0.dev0', lossyMappings: 1, changed: 1, removed: 0 });
        expect(JSON.stringify(audits()[0].meta)).not.toMatch(/ZZ secret|AGG\(|zz_of_another|db\.public|Revenue/);
      });
    });

    const invalid = () => {
      const doc = shop03();
      doc.datasets[1].fields[0].datatype = 'Money';
      return doc;
    };
    const SCHEMA_PROBLEM = expect.objectContaining({
      source: 'ossie',
      pointer: '/datasets/1/fields/0/datatype',
      element: { kind: 'field', key: 'orders.order_id' },
    });

    it.each(['replace', 'merge'])('a schema-invalid document is 422 applied and 200 as a dry run (%s)', async (mode) => {
      const refused = await post('import', { document: invalid(), mode }, 422);
      expect(refused.code).toBe('IMPORT_INVALID');
      expect(refused.details.specVersion).toBe('0.3.0.dev0');
      expect(refused.details.problems).toEqual([SCHEMA_PROBLEM]);
      const dry = await post('import', { document: invalid(), mode, dryRun: true });
      expect(dry.data).toMatchObject({ valid: false, specVersion: '0.3.0.dev0', diff: null, lossy: [], documentChanged: false });
      expect(dry.data.problems).toEqual([SCHEMA_PROBLEM]);
      expect(context.prismaMock.semanticModel.updateMany).not.toHaveBeenCalled();
      expect(audits()).toEqual([]);
    });

    it('validate answers the 0.3 schema and the lossy mappings, and stores nothing', async () => {
      const ok = await post('validate', { document: toYaml(edited()) });
      expect(ok.data).toMatchObject({ stored: false, ossie: { specVersion: '0.3.0.dev0', valid: true }, lossy: LOSSY, knecta: { valid: true } });
      const bad = await post('validate', { document: invalid() });
      expect(bad.data).toMatchObject({ ossie: { specVersion: '0.3.0.dev0', valid: false }, lossy: [] });
      expect(bad.data.ossie.problems).toEqual([SCHEMA_PROBLEM]);
      expect(context.prismaMock.semanticModel.update).not.toHaveBeenCalled();
    });

    it('a 0.1.1 document has its version and no lossy mapping', async () => {
      const imported = await post('import', { document: storedShop(), mode: 'replace', dryRun: true });
      expect(imported.data).toMatchObject({ specVersion: '0.1.1', lossy: [], documentChanged: false });
      const validated = await post('validate', { document: storedShop() });
      expect(validated.data).toMatchObject({ lossy: [], ossie: { specVersion: '0.1.1' } });
    });

    it('another version is still OSSIE_VERSION_UNSUPPORTED', async () => {
      const res = await post('import', { document: { ...shop03(), version: '0.2.0' }, mode: 'replace', dryRun: true }, 422);
      expect(res.code).toBe('OSSIE_VERSION_UNSUPPORTED');
    });
  });

  describe('export audit', () => {
    it('GET /:id/export is audited as semantic_model.exported with counts', async () => {
      const user = await createMockContributorUser(context);
      await request(server()).get(`/api/semantic-models/${id}/export?format=json`).set(authHeader(user.accessToken)).expect(200);
      const audit = context.prismaMock.auditEvent.create.mock.calls.find((c: any[]) => c[0].data.action === 'semantic_model.exported');
      expect(audit[0].data).toMatchObject({ actorUserId: user.id, targetType: 'semantic_model', targetId: id });
      expect(audit[0].data.meta).toMatchObject({ semanticModelId: id, format: 'json', spec: '0.1.1', schemaValid: true, datasets: 3 });
    });

    it('GET /:id/yaml delegates to the export code and is not audited', async () => {
      const user = await createMockContributorUser(context);
      const res = await request(server()).get(`/api/semantic-models/${id}/yaml`).set(authHeader(user.accessToken)).expect(200);
      expect(res.body.data).toMatchObject({ name: 'Shop', specVersion: '0.1.1', specValid: true, problems: [] });
      expect(res.body.data.yaml).toContain('semantic_model:');
      expect(context.prismaMock.auditEvent.create.mock.calls.find((c: any[]) => c[0].data.action === 'semantic_model.exported')).toBeUndefined();
    });
  });
});
