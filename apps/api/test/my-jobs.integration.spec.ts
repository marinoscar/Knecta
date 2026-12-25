import { randomBytes } from 'crypto';
import request from 'supertest';
import { JobRunner } from '../src/common/jobs/job-runner';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, type TestUser } from './helpers/auth-mock.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

/**
 * #830: `GET /api/jobs/mine` with every job type of the app. Mocked Prisma;
 * the queries themselves run in `my-jobs.pg.integration.spec.ts`.
 */

/** Job types that are not in the answer, and why. Any other type registers `mine`. */
const NOT_LISTED: Record<string, string> = {
  LiveAnswersService: 'the answers of the Data Agent have their chat',
  LiveImportRunsService: 'import runs work inside a request until #823',
};

/** A column that holds one of these must not be read. */
const FORBIDDEN = ['result', 'report', 'instructions', 'errorMessage', 'contextParts', 'selection', 'selectedTables', 'description', 'email', 'model'];

const TABLES = {
  ontology_build: 'ontologyBuild',
  ontology_deletion: 'ontologyDeletion',
  value_refresh: 'ontologyValueRefresh',
  doctor_check_up: 'ontologyDoctorRun',
  semantic_model_run: 'semanticModelRun',
  synonym_suggestions: 'semanticModelSuggestionJob',
} as const;

const selectedKeys = (select: Record<string, any>): string[] =>
  Object.entries(select).flatMap(([key, value]) => (value?.select ? [key, ...selectedKeys(value.select)] : [key]));

describe('GET /api/jobs/mine (#830)', () => {
  let context: TestContext;
  let user: TestUser;
  let db: any;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  }, 60_000);
  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    user = await createMockAdminUser(context);
    db = context.prismaMock;
    for (const table of Object.values(TABLES)) db[table].findMany.mockResolvedValue([]);
  });

  const get = () => request(context.app.getHttpServer()).get('/api/jobs/mine').set(authHeader(user.accessToken));

  it('every job type is in the answer, or on the list of those that are not', () => {
    const types = context.module.get(JobRunner, { strict: false }).registered();
    const without = types.filter(({ mine }) => !mine).map(({ name }) => name);
    expect(without.sort()).toEqual(Object.keys(NOT_LISTED).sort());
    expect(types.filter(({ mine }) => mine).map(({ name }) => name).sort()).toEqual(Object.keys(TABLES).sort());
  });

  it('refuses a caller who is not signed in', async () => {
    await request(context.app.getHttpServer()).get('/api/jobs/mine').expect(401);
  });

  it("reads one bounded page per type, of the caller's own rows, also for an administrator, and no column with content", async () => {
    const { body } = await get().expect(200);
    expect(body.data).toEqual({ items: [], unavailable: [] });
    for (const table of Object.values(TABLES)) {
      expect(db[table].findMany).toHaveBeenCalledTimes(1);
      const [{ where, take, select }] = db[table].findMany.mock.calls[0];
      expect(where.startedByUserId ?? where.createdByUserId ?? where.userId).toBe(user.id);
      expect(take).toBe(20);
      expect(selectedKeys(select).filter((key) => FORBIDDEN.includes(key))).toEqual([]);
    }
    expect(db.ontologyDoctorRun.findMany.mock.calls[0][0].where.trigger).toBe('manual');
    expect(db.auditEvent.create).not.toHaveBeenCalled();
  });

  it('answers 200 and names the type whose table cannot be read', async () => {
    db.ontologyBuild.findMany.mockRejectedValue(new Error('relation "secreto"'));
    const { body } = await get().expect(200);
    expect(body.data).toEqual({ items: [], unavailable: ['ontology_build'] });
  });
});
