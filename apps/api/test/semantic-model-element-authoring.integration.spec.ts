/**
 * #620: HTTP contract of creating, replacing and checking one element of a
 * semantic model: RBAC, If-Match, status codes, error shapes and audit.
 * Prisma is mocked; the semantic model and element tables are served by an
 * in-memory store so that the services run their real logic. No statement
 * reaches a warehouse (`run: false`); the checks have their own specs.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { authoringDocument, returnsDataset, returnsToOrders, typed } from '../src/semantic-models/elements/__tests__/authoring-fixtures';
import { expr } from '../src/semantic-models/elements/__tests__/fixtures';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740dd';
const metric = (name = 'aov') => ({ kind: 'metric', fragment: { name, expression: expr('SUM(orders.amount) / COUNT(*)') } });

describe('Semantic model element authoring (Integration, #620)', () => {
  let context: TestContext;
  let store: any;
  let user: { id: string; accessToken: string };

  const base = `/api/semantic-models/${MODEL_ID}/elements`;
  const server = () => context.app.getHttpServer();
  const row = (kind: string, key: string) => store.elements.find((e: any) => e.kind === kind && e.key === key);
  const post = (path: string, body: object, ifMatch?: string) => {
    const r = request(server()).post(`${base}${path}`).set(authHeader(user.accessToken));
    return (ifMatch === undefined ? r : r.set('If-Match', ifMatch)).send(body);
  };
  const put = (id: string, body: object, ifMatch?: string) => {
    const r = request(server()).put(`${base}/${id}`).set(authHeader(user.accessToken));
    return (ifMatch === undefined ? r : r.set('If-Match', ifMatch)).send(body);
  };
  const audits = () => (context.prismaMock.auditEvent.create as jest.Mock).mock.calls.length + store.audits.length;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    store = createFakePrisma();
    await store.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', model: authoringDocument(), modelVersion: 1, connectionId: 'c', databaseName: 'db' },
    });
    for (const t of ['semanticModel', 'semanticModelElement', 'semanticModelRun', 'auditEvent'] as const) {
      for (const op of Object.keys(store[t])) {
        if (typeof store[t][op] === 'function') (context.prismaMock as any)[t][op]?.mockImplementation?.((args: any) => store[t][op](args));
      }
    }
    (context.prismaMock.$transaction as jest.Mock).mockImplementation(async (fn: any) => fn(store));
    user = await createMockContributorUser(context);
  });

  it('401 without a token', async () => {
    await request(server()).post(base).send(metric()).expect(401);
    await request(server()).post(`${base}/check`).send(metric()).expect(401);
    await request(server()).put(`${base}/${MODEL_ID}`).send({ fragment: {} }).expect(401);
  });

  it('403 without semantic_models:write', async () => {
    const viewer = await createMockViewerUser(context);
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'semantic_models:write');
    }
    for (const token of [viewer.accessToken, user.accessToken]) {
      await request(server()).post(base).set(authHeader(token)).set('If-Match', '1').send(metric()).expect(403);
      await request(server()).post(`${base}/check`).set(authHeader(token)).send(metric()).expect(403);
      await request(server()).put(`${base}/${MODEL_ID}`).set(authHeader(token)).set('If-Match', '1').send({ fragment: {} }).expect(403);
    }
    expect(store.models[0].modelVersion).toBe(1);
  });

  it('403 for a check that names a connection without connections:read, also for one side of a relationship (#647)', async () => {
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'connections:read');
    }
    const body = { kind: 'relationship', fragment: returnsToOrders(), datasetFragment: returnsDataset(), run: false };
    await post('/check', { ...body, datasetSource: { connectionId: MODEL_ID, database: 'lake' } }).expect(403);
    // A source of the model needs no more than semantic_models:write
    const res = await post('/check', { ...body, datasetSource: { sourceKey: 'shop' } }).expect(200);
    expect(res.body.data.valid).toBe(true);
  });

  it('428 without If-Match, 400 for an unreadable one, 409 for a stale one', async () => {
    const missing = await post('', metric()).expect(428);
    expect(missing.body.code).toBe('PRECONDITION_REQUIRED');
    expect((await post('', metric(), 'abc').expect(400)).body.code).toBe('INVALID_IF_MATCH');
    expect((await post('', metric(), '7').expect(409)).body.code).toBe('MODEL_VERSION_STALE');
    expect((await post('/check', { ...metric(), run: false }, '7').expect(409)).body.code).toBe('MODEL_VERSION_STALE');
    // Optional on the check
    await post('/check', { ...metric(), run: false }).expect(200);
    await post('', metric(), '"1"').expect(201);
    const id = row('metric', 'aov').id;
    await put(id, { fragment: metric().fragment }).expect(428);
    expect((await put(id, { fragment: metric().fragment }, '1').expect(409)).body.code).toBe('MODEL_VERSION_STALE');
  });

  it('400 for an invalid body', async () => {
    await post('', { kind: 'table', fragment: {} }, '1').expect(400);
    await post('', { kind: 'field', fragment: {} }, '1').expect(400);
    await post('', { ...metric(), relationships: [{}] }, '1').expect(400);
    await post('', { kind: 'dataset', fragment: {}, relationships: Array(21).fill({}) }, '1').expect(400);
    await post('', { ...metric(), extra: 1 }, '1').expect(400);
    await post('/check', { kind: 'metric', fragment: {}, datasetFragment: {} }).expect(400);
    await post('/check', { kind: 'relationship', fragment: returnsToOrders(), datasetSource: { sourceKey: 'shop' } }).expect(400);
    await put(MODEL_ID, {}, '1').expect(400);
    await put('not-a-uuid', { fragment: {} }, '1').expect(400);
    expect((await post('', { ...metric(), dataset: 'orders' }, '1').expect(400)).body.code).toBe('METRIC_SCOPE_NOT_SUPPORTED');
  });

  it('201 for a dataset with its fields and relationships, and audits it', async () => {
    const res = await post('', { kind: 'dataset', fragment: returnsDataset(), relationships: [returnsToOrders()] }, '1').expect(201);
    expect(res.body.data).toMatchObject({
      modelVersion: 2,
      element: { kind: 'dataset', key: 'returns', origin: 'user', reviewStatus: 'needs_review', checkStatus: 'not_checked' },
    });
    expect(res.body.data.fields).toHaveLength(3);
    expect(res.body.data.relationships).toHaveLength(1);
    expect(audits()).toBeGreaterThan(0);
  });

  it('422 with pointers inside the fragment, 409 and 404, and nothing written', async () => {
    const invalid = await post('', { kind: 'field', dataset: 'orders', fragment: { name: 'x', expression: { dialects: [] }, bogus: 1 } }, '1').expect(422);
    expect(['MODEL_INVALID', 'OSSIE_SCHEMA_INVALID']).toContain(invalid.body.code);
    expect(invalid.body.details.problems.length).toBeGreaterThan(0);
    expect(invalid.body.details.problems.every((p: any) => !p.pointer.startsWith('/semantic_model'))).toBe(true);
    expect((await post('', { kind: 'field', dataset: 'orders', fragment: typed('amount') }, '1').expect(409)).body.code).toBe('ELEMENT_EXISTS');
    expect((await post('', { kind: 'field', dataset: 'nope', fragment: typed('x') }, '1').expect(404)).body.code).toBe('DATASET_NOT_FOUND');
    expect(store.models[0].modelVersion).toBe(1);
    expect(store.audits).toEqual([]);
  });

  it('200 for a check of an invalid candidate, with valid: false', async () => {
    const res = await post('/check', { kind: 'metric', fragment: {}, elementId: null, datasetFragment: null, dataset: null }).expect(200);
    expect(res.body.data).toMatchObject({ valid: false, check: null, warnings: [] });
    expect(res.body.data.problems.map((p: any) => p.pointer)).toContain('/name');
  });

  it('200 for a replace; dryRun writes nothing', async () => {
    await post('', metric(), '1').expect(201);
    const id = row('metric', 'aov').id;
    const fragment = { ...metric('aov2').fragment };
    const dry = await put(id, { fragment, dryRun: true }, '2').expect(200);
    expect(dry.body.data).toMatchObject({ modelVersion: 2, dependents: [] });
    expect(store.models[0].modelVersion).toBe(2);
    const res = await put(id, { fragment }, '2').expect(200);
    expect(res.body.data).toMatchObject({ modelVersion: 3, element: { id, key: 'aov2' }, dependents: [] });
  });

  it('409 RELATIONSHIP_NOT_PROVEN by single accept and bulk accept', async () => {
    await request(server()).get(`${base}/summary`).set(authHeader(user.accessToken)).expect(200);
    const rel = row('relationship', 'orders_to_customers');
    Object.assign(rel, { checkStatus: 'failed', reasonCode: 'join_empty' });
    const single = await request(server())
      .patch(`${base}/${rel.id}`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '1')
      .send({ reviewStatus: 'accepted' })
      .expect(409);
    expect(single.body).toMatchObject({ code: 'RELATIONSHIP_NOT_PROVEN', details: { keys: ['orders_to_customers'] } });
    const bulk = await post('/bulk', { action: 'accept', ids: [rel.id] }, '1').expect(409);
    expect(bulk.body.code).toBe('RELATIONSHIP_NOT_PROVEN');
    expect(row('relationship', 'orders_to_customers').reviewStatus).toBe('needs_review');
  });

  it('documents the three routes', () => {
    const paths = SwaggerModule.createDocument(context.app, new DocumentBuilder().build()).paths;
    const base = '/api/semantic-models/{id}/elements';
    expect(paths[base]?.post).toBeDefined();
    expect(paths[`${base}/check`]?.post).toBeDefined();
    expect(paths[`${base}/{elementId}`]?.put).toBeDefined();
  });
});
