/**
 * SMQ.5: HTTP contract of the element review endpoints: RBAC, If-Match,
 * 409 for a stale version or a dangling reference, bulk actions and audit.
 * Prisma is mocked; the semantic model and element tables are served by an
 * in-memory store so that the service runs its real logic.
 */
import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockAdminUser, createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740aa';

describe('Semantic model elements (Integration, SMQ.5)', () => {
  let context: TestContext;
  let store: any;

  const server = () => context.app.getHttpServer();
  const base = `/api/semantic-models/${MODEL_ID}/elements`;
  const row = (kind: string, key: string) => store.elements.find((e: any) => e.kind === kind && e.key === key);
  const reviewAudits = () =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls
      .map((c: any[]) => c[0].data)
      .filter((d: any) => d.action === 'semantic_model.element_reviewed');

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
    const raw = shopModel();
    validateAndFixModel(raw);
    // Stored normalized, as every write stores it since SMQ.4
    const doc = checkOssieDocument(raw).document;
    await store.semanticModel.create({ data: { id: MODEL_ID, name: 'shop', model: doc, modelVersion: 1 } });
    (context.prismaMock.$queryRaw as jest.Mock).mockImplementation((sql: any, id?: string) => store.$queryRaw(sql, id));
    for (const t of ['semanticModel', 'semanticModelElement', 'semanticModelRun'] as const) {
      for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'deleteMany', 'groupBy']) {
        if (context.prismaMock[t][op]) (context.prismaMock[t][op] as jest.Mock).mockImplementation((args: any) => store[t][op](args));
      }
    }
  });

  async function primeRows(user: { accessToken: string }) {
    await request(server()).get(`${base}/summary`).set(authHeader(user.accessToken)).expect(200);
  }

  async function readOnlyContributor() {
    const user = await createMockContributorUser(context);
    const stored: any = await context.prismaMock.user.findUnique({ where: { id: user.id } } as any);
    for (const ur of stored.userRoles) {
      ur.role.rolePermissions = ur.role.rolePermissions.filter((rp: any) => rp.permission.name !== 'semantic_models:write');
    }
    return user;
  }

  describe('RBAC', () => {
    it('401 without a token', async () => {
      await request(server()).get(base).expect(401);
      await request(server()).get(`${base}/summary`).expect(401);
      await request(server()).post(`${base}/bulk`).send({ action: 'delete_rejected' }).expect(401);
    });

    it('403 to read without semantic_models:read', async () => {
      const viewer = await createMockViewerUser(context);
      await request(server()).get(base).set(authHeader(viewer.accessToken)).expect(403);
      await request(server()).get(`${base}/summary`).set(authHeader(viewer.accessToken)).expect(403);
    });

    it('403 to change with semantic_models:read but without semantic_models:write', async () => {
      const reader = await readOnlyContributor();
      await request(server()).get(base).set(authHeader(reader.accessToken)).expect(200);
      const id = row('metric', 'order_count').id;
      await request(server())
        .patch(`${base}/${id}`)
        .set(authHeader(reader.accessToken))
        .set('If-Match', '1')
        .send({ reviewStatus: 'rejected' })
        .expect(403);
      await request(server())
        .post(`${base}/bulk`)
        .set(authHeader(reader.accessToken))
        .set('If-Match', '1')
        .send({ action: 'delete_rejected' })
        .expect(403);
      expect(row('metric', 'order_count').reviewStatus).toBe('needs_review');
    });
  });

  it('lists elements (paged, filtered) and the summary', async () => {
    const user = await createMockContributorUser(context);
    const res = await request(server())
      .get(`${base}?kind=metric&pageSize=2`)
      .set(authHeader(user.accessToken))
      .expect(200);
    expect(res.body.data).toMatchObject({ total: 3, page: 1, pageSize: 2, totalPages: 2, modelVersion: 1 });
    expect(res.body.data.items[0]).toEqual(
      expect.objectContaining({
        kind: 'metric',
        origin: 'imported',
        reviewStatus: 'needs_review',
        checkStatus: 'not_checked',
        inModel: true,
        evidence: {},
        summary: expect.objectContaining({ expression: expect.any(String) }),
      }),
    );
    await request(server()).get(`${base}?pageSize=101`).set(authHeader(user.accessToken)).expect(400);
    const summary = await request(server()).get(`${base}/summary`).set(authHeader(user.accessToken)).expect(200);
    expect(summary.body.data).toMatchObject({ total: 16, needs_review: 16, byKind: { field: { total: 9 } } });
  });

  it('PATCH rejects and accepts one element with If-Match, and audits ids and keys only', async () => {
    const user = await createMockContributorUser(context);
    await primeRows(user);
    const before = JSON.stringify(store.models[0].model);
    const id = row('metric', 'order_count').id;

    const rejected = await request(server())
      .patch(`${base}/${id}`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '"1"')
      .send({ reviewStatus: 'rejected' })
      .expect(200);
    expect(rejected.body.data).toMatchObject({ changed: 1, modelVersion: 2, element: { reviewStatus: 'rejected', inModel: false } });

    await request(server())
      .patch(`${base}/${id}`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '2')
      .send({ reviewStatus: 'accepted' })
      .expect(200);
    expect(JSON.stringify(store.models[0].model)).toBe(before);

    const audits = reviewAudits();
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({ targetType: 'semantic_model', targetId: MODEL_ID, meta: { keys: ['order_count'], count: 1, elementIds: [id] } });
    expect(JSON.stringify(audits)).not.toMatch(/COUNT\(|description/i);
  });

  it('409 MODEL_VERSION_STALE for a stale If-Match, 428 without one, 400 for a bad one', async () => {
    const user = await createMockContributorUser(context);
    await primeRows(user);
    const id = row('metric', 'order_count').id;
    const stale = await request(server())
      .patch(`${base}/${id}`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '5')
      .send({ reviewStatus: 'rejected' })
      .expect(409);
    expect(stale.body.code).toBe('MODEL_VERSION_STALE');
    await request(server()).patch(`${base}/${id}`).set(authHeader(user.accessToken)).send({ reviewStatus: 'rejected' }).expect(428);
    await request(server())
      .patch(`${base}/${id}`)
      .set(authHeader(user.accessToken))
      .set('If-Match', 'abc')
      .send({ reviewStatus: 'rejected' })
      .expect(400);
    const bulk = await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '9')
      .send({ action: 'delete_rejected' })
      .expect(409);
    expect(bulk.body.code).toBe('MODEL_VERSION_STALE');
    expect(store.models[0].modelVersion).toBe(1);
    expect(reviewAudits()).toHaveLength(0);
  });

  it('409 ELEMENT_REFERENCED with the referencing keys for a dangling reference', async () => {
    const user = await createMockContributorUser(context);
    await primeRows(user);
    const res = await request(server())
      .patch(`${base}/${row('field', 'orders.customer_id').id}`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '1')
      .send({ reviewStatus: 'rejected' })
      .expect(409);
    expect(res.body.code).toBe('ELEMENT_REFERENCED');
    expect(res.body.details.conflicts).toEqual([
      { key: 'orders.customer_id', kind: 'field', reason: 'referenced', keys: ['orders_to_customers'] },
    ]);
    expect(store.models[0].modelVersion).toBe(1);
  });

  it('404 for an element of another model', async () => {
    const admin = await createMockAdminUser(context);
    await primeRows(admin);
    await request(server())
      .patch(`${base}/123e4567-e89b-12d3-a456-426614174fff`)
      .set(authHeader(admin.accessToken))
      .set('If-Match', '1')
      .send({ reviewStatus: 'accepted' })
      .expect(404);
  });

  it('bulk: accept all that passed, reject by ids, then delete the rejected without touching the document', async () => {
    const user = await createMockContributorUser(context);
    await primeRows(user);
    row('metric', 'total_revenue').checkStatus = 'passed';

    const accepted = await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '1')
      .send({ action: 'accept', filter: { kind: 'metric' } })
      .expect(200);
    expect(accepted.body.data).toMatchObject({ changed: 1, keys: ['total_revenue'], modelVersion: 2 });

    const ids = [row('metric', 'order_count').id, row('metric', 'customer_count').id];
    await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '2')
      .send({ action: 'reject', ids })
      .expect(200);
    const doc = JSON.stringify(store.models[0].model);

    const deleted = await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '3')
      .send({ action: 'delete_rejected' })
      .expect(200);
    expect(deleted.body.data).toMatchObject({ deleted: 2, modelVersion: 4 });
    expect(JSON.stringify(store.models[0].model)).toBe(doc);
    expect(row('metric', 'total_revenue').reviewStatus).toBe('accepted');
    expect(store.elements).toHaveLength(14);

    await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '4')
      .send({ action: 'nuke' })
      .expect(400);
  });

  it('bulk accept all of datasets and fields (#466): dry run without If-Match, same counts applied, relationships and metrics untouched', async () => {
    const user = await createMockContributorUser(context);
    await primeRows(user);
    row('field', 'orders.amount').checkStatus = 'failed';
    const filter = { kind: ['dataset', 'field'], dataset: 'orders', reviewStatus: 'needs_review' };

    const dry = await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .send({ action: 'accept', filter, dryRun: true })
      .expect(200);
    expect(dry.body.data).toEqual({
      dryRun: true,
      modelVersion: 1,
      counts: { dataset: 1, field: 3, relationship: 0, metric: 0, total: 4 },
      excluded: { failedChecks: 1, rejected: 0 },
    });
    expect(store.models[0].modelVersion).toBe(1);
    expect(reviewAudits()).toHaveLength(0);

    const staleDry = await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '7')
      .send({ action: 'accept', filter, dryRun: true })
      .expect(409);
    expect(staleDry.body.code).toBe('MODEL_VERSION_STALE');

    await request(server()).post(`${base}/bulk`).set(authHeader(user.accessToken)).send({ action: 'accept', filter }).expect(428);

    const applied = await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '1')
      .send({ action: 'accept', filter })
      .expect(200);
    expect(applied.body.data).toMatchObject({ dryRun: false, changed: 4, modelVersion: 2, counts: dry.body.data.counts, excluded: dry.body.data.excluded });
    expect(row('field', 'orders.amount').reviewStatus).toBe('needs_review');
    expect(row('relationship', 'orders_to_customers').reviewStatus).toBe('needs_review');
    expect(store.elements.filter((e: any) => e.kind === 'metric').every((e: any) => e.reviewStatus === 'needs_review')).toBe(true);
    expect(reviewAudits()).toHaveLength(1);
    expect(reviewAudits()[0].meta).toMatchObject({ action: 'bulk_accept', count: 4, counts: { total: 4 }, includeFailedChecks: false });

    const withFailed = await request(server())
      .post(`${base}/bulk`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '2')
      .send({ action: 'accept', filter: { kind: 'field', dataset: 'orders' }, includeFailedChecks: true })
      .expect(200);
    expect(withFailed.body.data.counts).toEqual({ dataset: 0, field: 1, relationship: 0, metric: 0, total: 1 });
    expect(row('field', 'orders.amount').reviewStatus).toBe('accepted');
  });

  it('bulk refuses includeFailedChecks outside accept, dryRun with delete_rejected and kind given twice (400)', async () => {
    const user = await createMockContributorUser(context);
    await primeRows(user);
    const send = (body: object) =>
      request(server()).post(`${base}/bulk`).set(authHeader(user.accessToken)).set('If-Match', '1').send(body).expect(400);
    await send({ action: 'reject', filter: {}, includeFailedChecks: true });
    await send({ action: 'delete_rejected', dryRun: true });
    await send({ action: 'accept', kind: 'field', filter: { kind: 'dataset' } });
    await send({ action: 'accept', filter: { kind: ['table'] } });
    expect(store.models[0].modelVersion).toBe(1);
  });
});
