import { randomBytes } from 'crypto';
import request from 'supertest';
import { SUITE_JOB_STEPS } from '../src/benchmarks/suites/suite-job-steps';
import { JobRunner } from '../src/common/jobs/job-runner';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, type TestUser } from './helpers/auth-mock.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

/**
 * #830: `GET /api/jobs/mine` with every job type of the app. Mocked Prisma;
 * the queries themselves run in `my-jobs.pg.integration.spec.ts`.
 */

/**
 * Job types that are not in the answer, and why. Any other type registers
 * `mine`. A benchmark is not in the answer either: it is no job of the
 * `JobRunner`, and its page has its own progress.
 */
const NOT_LISTED: Record<string, string> = {
  LiveAnswersService: 'the answers of the Data Agent have their chat',
};

/** A column that holds one of these must not be read. */
const FORBIDDEN = ['result', 'results', 'outputTables', 'report', 'instructions', 'errorMessage', 'contextParts', 'selection', 'selectedTables', 'description', 'email', 'model'];

const TABLES = {
  ontology_build: 'ontologyBuild',
  ontology_deletion: 'ontologyDeletion',
  value_refresh: 'ontologyValueRefresh',
  doctor_check_up: 'ontologyDoctorRun',
  semantic_model_run: 'semanticModelRun',
  synonym_suggestions: 'semanticModelSuggestionJob',
  context_file: 'semanticModelContextFileJob',
  data_import_run: 'dataImportRun',
  semantic_model_deletion: 'semanticModelDeletion',
  benchmark_suite: 'benchmarkSuiteJob',
  benchmark_generated: 'benchmarkSuiteJob',
  benchmark_public_pack: 'benchmarkSuiteJob',
  benchmark_checks: 'benchmarkCheckRun',
  sample_data: 'sampleDataInstall',
  usage_rebuild: 'dataAgentUsageRebuild',
  ontology_package: 'ontologyPackageImport',
  // The Excel jobs: one type per subject kind, one table; each job says `excel_export|check|import`
  excel_job_semantic_model: 'excelJob',
  excel_job_ontology: 'excelJob',
} as const;
/** Three types read the table of the suite jobs, each its own kinds. */
const READS = Object.values(TABLES).reduce<Record<string, number>>((reads, table) => ({ ...reads, [table]: (reads[table] ?? 0) + 1 }), {});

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
    expect(types.flatMap(({ mine, name }) => (mine ? [mine.type ?? name] : [])).sort()).toEqual(Object.keys(TABLES).sort());
  });

  it('refuses a caller who is not signed in', async () => {
    await request(context.app.getHttpServer()).get('/api/jobs/mine').expect(401);
  });

  it("reads one bounded page per type, of the caller's own rows, also for an administrator, and no column with content", async () => {
    const { body } = await get().expect(200);
    expect(body.data).toEqual({ items: [], unavailable: [] });
    for (const [table, reads] of Object.entries(READS)) {
      expect(db[table].findMany).toHaveBeenCalledTimes(reads);
      for (const [{ where, take, select }] of db[table].findMany.mock.calls) {
        expect(where.startedByUserId ?? where.createdByUserId ?? where.startedById ?? where.userId).toBe(user.id);
        expect(take).toBe(20);
        expect(selectedKeys(select).filter((key) => FORBIDDEN.includes(key))).toEqual([]);
      }
    }
    const kinds = db.benchmarkSuiteJob.findMany.mock.calls.flatMap(([{ where }]: any) => where.kind.in);
    expect(kinds.sort()).toEqual(Object.keys(SUITE_JOB_STEPS).sort());
    expect(db.ontologyDoctorRun.findMany.mock.calls[0][0].where.trigger).toBe('manual');
    expect(db.auditEvent.create).not.toHaveBeenCalled();
  });

  it('answers 200 and names the type whose table cannot be read', async () => {
    db.ontologyBuild.findMany.mockRejectedValue(new Error('relation "secreto"'));
    const { body } = await get().expect(200);
    expect(body.data).toEqual({ items: [], unavailable: ['ontology_build'] });
  });
});
