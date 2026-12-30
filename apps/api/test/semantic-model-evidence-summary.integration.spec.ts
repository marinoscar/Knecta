/**
 * SCE.13 (#1347): HTTP contract of `GET /api/semantic-models/:id/evidence/summary`:
 * authentication, the permission, 404 and counts only. Prisma is mocked.
 */
import { randomBytes } from 'crypto';
import request from 'supertest';
import { authHeader, createMockContributorUser } from './helpers/auth-mock.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

const MODEL_ID = '123e4567-e89b-42d3-a456-426614174000';
const FILE = '123e4567-e89b-42d3-a456-426614174001';
const GONE = '123e4567-e89b-42d3-a456-426614174002';
const AT = new Date('2026-05-01T10:00:00.000Z');
const url = (id = MODEL_ID) => `/api/semantic-models/${id}/evidence/summary`;

describe('What a semantic model learned from SQL (Integration, #1347)', () => {
  let context: TestContext;
  let db: any;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });
  afterAll(() => closeTestApp(context));

  const read = (values: object) => ({
    sourceKind: 'view', sourceKey: 'shop', sourceRef: '', connectionId: 'conn-1', runId: 'run-1', status: 'read', code: null,
    statementsRead: 3, statementsParsed: 2, failed: { no_known_table: 1 }, claims: { join: 9 }, watermark: null, windowDays: null, durationMs: 4, createdAt: AT, ...values,
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    db = context.prismaMock;
    db.semanticModel.findUnique.mockResolvedValue({ id: MODEL_ID, sources: [{ key: 'shop', connectionId: 'conn-1' }], contextParts: [{ id: FILE, title: 'ventas.sql' }] });
    db.semanticModelEvidenceRead.findMany.mockResolvedValue([read({}), read({ sourceKind: 'sql_file', sourceKey: null, sourceRef: FILE, connectionId: null }), read({ sourceKind: 'sql_file', sourceKey: null, sourceRef: GONE })]);
    db.semanticModelEvidenceClaim.groupBy
      .mockResolvedValueOnce([{ sourceKind: 'view', kind: 'join', sourceKey: 'shop', _count: { _all: 2 } }])
      .mockResolvedValueOnce([
        { sourceKind: 'sql_file', kind: 'join', sourceRef: FILE, _count: { _all: 1 } },
        { sourceKind: 'sql_file', kind: 'filter', sourceRef: GONE, _count: { _all: 5 } },
      ]);
  });

  const get = async (path = url()) => request(context.app.getHttpServer()).get(path).set(authHeader((await createMockContributorUser(context)).accessToken));

  it('401 without a sign-in', async () => {
    await request(context.app.getHttpServer()).get(url()).expect(401);
  });

  it('403 without semantic_models:read', async () => {
    const user = await createMockContributorUser(context);
    // The same person with a role that holds no permission
    const row = await db.user.findUnique({ where: { id: user.id } });
    db.user.findUnique.mockResolvedValue({ ...row, userRoles: [] });
    await request(context.app.getHttpServer()).get(url()).set(authHeader(user.accessToken)).expect(403);
    expect(db.semanticModelEvidenceRead.findMany).not.toHaveBeenCalled();
  });

  it('gives the claims by kind and the last read of each source, leaving out a file that was removed', async () => {
    const { body } = await get().then((r) => (expect(r.status).toBe(200), r));

    expect(body.data).toEqual({
      semanticModelId: MODEL_ID,
      claims: { join: 3 },
      sources: [
        expect.objectContaining({ sourceKind: 'view', sourceKey: 'shop', connectionId: 'conn-1', partId: null, title: null, status: 'read', statementsRead: 3, statementsParsed: 2, failed: { no_known_table: 1 }, claims: { join: 2 }, readAt: AT.toISOString() }),
        expect.objectContaining({ sourceKind: 'sql_file', partId: FILE, title: 'ventas.sql', claims: { join: 1 } }),
      ],
    });
    // Counts are asked of the database: no claim, so no expression or view name, is ever read
    expect(db.semanticModelEvidenceClaim.findMany).not.toHaveBeenCalled();
  });

  it('404 for a model that does not exist, 400 for an id that is none', async () => {
    db.semanticModel.findUnique.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
    expect((await get(url('nope'))).status).toBe(400);
  });
});
