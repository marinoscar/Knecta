/**
 * #669 over HTTP: `POST /api/semantic-models/:id/dataset-queries/test` through
 * the whole application: route, RBAC, personal access tokens, body validation,
 * the switch, the rate limit, and that neither the query text, a row value nor
 * a message of the database leaves the request except as the rows of a passing
 * test. Prisma is mocked; discovery, sources and settings are spied.
 */
import request from 'supertest';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { OutputCapture } from './helpers/auth-pg.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, createMockAdminUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';

const MODEL_ID = '123e4567-e89b-12d3-a456-426614174669';
const URL = `/api/semantic-models/${MODEL_ID}/dataset-queries/test`;
/** A literal of the query, a value of a row and a text of the database. */
const QUERY_MARKER = 'query_marker_http_3c1d';
const ROW_MARKER = 'row_marker_http_8b2e';
const DB_TEXT = 'database_text_http_47af';
const SQL = `SELECT c.customer_id, c.email, c.segment FROM public.customers c WHERE c.note <> '${QUERY_MARKER}'`;

const source = { key: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000669', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'shop' };

const dbError = (code: string | undefined, message = `${DB_TEXT} "${ROW_MARKER}" ${QUERY_MARKER}`) =>
  Object.assign(new Error(message), code ? { code } : {});

describe('Dataset query test route (HTTP, #669)', () => {
  let context: TestContext;
  let contributor: TestUser;
  let session: any;
  let discovery: Record<string, jest.SpyInstance>;
  let queryDatasets: Record<string, unknown>;
  let logged: unknown[];
  let capture: OutputCapture;

  const server = () => context.app.getHttpServer();
  const post = (body: unknown, token: string = contributor.accessToken, url = URL) =>
    request(server()).post(url).set(authHeader(token)).send(body as object);
  const audits = () =>
    (context.prismaMock.auditEvent.create as jest.Mock).mock.calls
      .map((c: any[]) => c[0].data)
      .filter((d: any) => d.action === 'semantic_model.dataset_query_tested');
  const driverCalls = () => Object.values(discovery).reduce((n, spy) => n + spy.mock.calls.length, 0);
  /** Everything written by the application: Nest loggers, stdout, stderr, console and the audit rows. */
  const written = () => `${JSON.stringify(logged)}\n${capture.text}\n${JSON.stringify(audits())}`;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    jest.restoreAllMocks();
    context.app.get(DatasetQueryTestService).limiter.reset();

    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    queryDatasets = {};
    session = {
      readOnlySession: true,
      describe: jest.fn(async () => [
        { name: 'customer_id', dataType: 'integer' },
        { name: 'email', dataType: 'text' },
        { name: 'segment', dataType: 'text' },
      ]),
      query: jest.fn(async (sql: string) =>
        sql.startsWith('SELECT COUNT(*)')
          ? { columns: ['n'], rows: [['2']], rowCount: 1, truncated: false }
          : {
              columns: ['customer_id', 'email', 'segment'],
              rows: [
                [1, 'ana.perez@example.com', ROW_MARKER],
                [2, null, null],
              ],
              rowCount: 2,
              truncated: false,
            },
      ),
      close: jest.fn(async () => undefined),
    };
    const spy = (name: keyof DiscoveryService, impl: (...args: any[]) => any) =>
      jest.spyOn(DiscoveryService.prototype, name as any).mockImplementation(impl as any) as jest.SpyInstance;
    discovery = {
      listTableAccess: spy('listTableAccess', async (_c, _d, tables: any[]) => tables.filter((t) => t.table === 'customers')),
      listTables: spy('listTables', async () => ({ data: [{ name: 'customers' }, { name: 'orders' }] })),
      listColumns: spy('listColumns', async () => ({ data: [{ name: 'customer_id' }, { name: 'email' }, { name: 'segment' }] })),
      canWriteTables: spy('canWriteTables', async () => false),
      openReadOnlySession: spy('openReadOnlySession', async () => session),
    };
    jest.spyOn(SemanticModelSourcesService.prototype, 'sourcesOf').mockImplementation(async () => [source] as any);
    jest
      .spyOn(SystemSettingsService.prototype, 'getSettings')
      .mockImplementation(async () => ({ semanticModel: { queryDatasets }, dataAgent: {} }) as any);
    (context.prismaMock.semanticModel.findUnique as jest.Mock).mockImplementation(async ({ where }: any) =>
      where.id === MODEL_ID ? { id: MODEL_ID, model: { semantic_model: [{ name: 'shop', datasets: [] }] } } : null,
    );
    (context.prismaMock.auditEvent.create as jest.Mock).mockResolvedValue({});

    contributor = await createMockContributorUser(context);
    capture = new OutputCapture();
    capture.start();
  });

  afterEach(() => capture.stop());

  describe('route and access', () => {
    it('answers 200, not 201, with the columns and rows in the data envelope', async () => {
      const response = await post({ sql: SQL }).expect(200);

      expect(response.body.data).toMatchObject({ status: 'passed', rowCount: 2, readOnlyLogin: true, readOnlySession: 'in_place' });
      expect(response.body.data.rows).toEqual([
        [1, '[hidden]', ROW_MARKER],
        [2, '[hidden]', null],
      ]);
      expect(response.body.data.columns[1]).toEqual({ name: 'email', dataType: 'text', hidden: true });
      expect(audits()).toEqual([expect.objectContaining({ actorUserId: contributor.id, targetId: MODEL_ID })]);
    });

    it('answers 401 without a token and with a bad one, and does nothing', async () => {
      await request(server()).post(URL).send({ sql: SQL }).expect(401);
      await post({ sql: SQL }, 'not-a-token').expect(401);
      expect(driverCalls()).toBe(0);
      expect(audits()).toEqual([]);
    });

    it('answers 403 to a viewer (no semantic_models:write), and does nothing', async () => {
      const viewer = await createMockViewerUser(context);
      await post({ sql: SQL }, viewer.accessToken).expect(403);
      expect(driverCalls()).toBe(0);
      expect(audits()).toEqual([]);
    });

    it('allows an administrator', async () => {
      const admin = await createMockAdminUser(context);
      await post({ sql: SQL }, admin.accessToken).expect(200);
    });

    it('answers 400 for a model id that is not a UUID and 404 for one that does not exist', async () => {
      await post({ sql: SQL }, contributor.accessToken, '/api/semantic-models/not-a-uuid/dataset-queries/test').expect(400);
      await post({ sql: SQL }, contributor.accessToken, `/api/semantic-models/${randomUUID()}/dataset-queries/test`).expect(404);
      expect(driverCalls()).toBe(0);
    });
  });

  describe('personal access tokens: as on other semantic_models:write routes', () => {
    const raw = `pat_${'c3'.repeat(32)}`;
    const withPat = (user: TestUser, revokedAt: Date | null = null) => {
      context.prismaMock.personalAccessToken.findUnique.mockImplementation(async () => ({
        id: randomUUID(),
        userId: user.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        revokedAt,
        lastUsedAt: new Date(),
        user: await context.prismaMock.user.findUnique({ where: { id: user.id } }),
      }));
      context.prismaMock.personalAccessToken.update.mockResolvedValue({});
    };

    it('accepts the token of a user with the permission and audits that user', async () => {
      withPat(contributor);
      await post({ sql: SQL }, raw).expect(200);
      expect(audits().map((a: any) => a.actorUserId)).toEqual([contributor.id]);
    });

    it('answers 403 for the token of a viewer', async () => {
      const viewer = await createMockViewerUser(context);
      withPat(viewer);
      await post({ sql: SQL }, raw).expect(403);
      expect(driverCalls()).toBe(0);
    });

    it('answers 401 for a revoked token', async () => {
      withPat(contributor, new Date());
      await post({ sql: SQL }, raw).expect(401);
      expect(driverCalls()).toBe(0);
    });
  });

  describe('body validation', () => {
    it.each([
      ['no body', undefined],
      ['no sql', {}],
      ['an empty sql', { sql: '' }],
      ['a number as sql', { sql: 7 }],
      ['null as sql', { sql: null }],
      ['an array as sql', { sql: [SQL] }],
      ['sql over 100,000 characters', { sql: `SELECT '${QUERY_MARKER}${'x'.repeat(100_000)}'` }],
      ['sourceKeys that is not a list', { sql: SQL, sourceKeys: 'shop' }],
      ['a source key that is not text', { sql: SQL, sourceKeys: [1] }],
      ['a blank source key', { sql: SQL, sourceKeys: ['   '] }],
      ['more than 20 source keys', { sql: SQL, sourceKeys: Array.from({ length: 21 }, (_, i) => `k${i}`) }],
      ['an unknown property', { sql: SQL, limit: 1000 }],
    ])('answers 400 for %s, without the query in the answer or the log', async (_name, body) => {
      const response = await post(body).expect(400);

      expect(JSON.stringify(response.body)).not.toContain(QUERY_MARKER);
      expect(written()).not.toContain(QUERY_MARKER);
      expect(driverCalls()).toBe(0);
      expect(audits()).toEqual([]);
    });

    it('answers 422 QUERY_TOO_LONG over the setting, without the text', async () => {
      queryDatasets = { maxQueryLength: 1000 };
      const response = await post({ sql: `SELECT '${QUERY_MARKER.repeat(60)}' AS a FROM public.customers` }).expect(422);
      expect(response.body.code).toBe('QUERY_TOO_LONG');
      expect(JSON.stringify(response.body)).not.toContain(QUERY_MARKER);
      expect(written()).not.toContain(QUERY_MARKER);
    });
  });

  describe('switch and rate limit', () => {
    it('answers 403 QUERY_DATASETS_DISABLED when the setting is off', async () => {
      queryDatasets = { enabled: false };
      const response = await post({ sql: SQL }).expect(403);
      expect(response.body.code).toBe('QUERY_DATASETS_DISABLED');
      expect(driverCalls()).toBe(0);
      expect(audits()).toEqual([]);
    });

    it('answers 429 RATE_LIMITED on the 21st test of a user in a minute, not of another user', async () => {
      for (let i = 0; i < 20; i += 1) await post({ sql: 'DELETE FROM public.customers' }).expect(200);
      const response = await post({ sql: SQL }).expect(429);

      expect(response.body.code).toBe('RATE_LIMITED');
      expect(response.body.details.retryAfterSeconds).toBeGreaterThan(0);
      expect(driverCalls()).toBe(0);
      expect(audits()).toHaveLength(20);

      const other = await createMockAdminUser(context);
      await post({ sql: SQL }, other.accessToken).expect(200);
    });
  });

  describe('a statement the rules refuse', () => {
    it.each([
      ['DELETE', 'DELETE FROM public.customers'],
      ['UPDATE', "UPDATE public.customers SET segment = 'x'"],
      ['two statements', 'SELECT 1 AS a FROM public.customers; DROP TABLE public.customers'],
      ['a data-modifying CTE', 'WITH g AS (DELETE FROM public.customers RETURNING customer_id) SELECT customer_id FROM g'],
      ['SELECT INTO', 'SELECT customer_id INTO public.copy FROM public.customers'],
      ['a locking read', 'SELECT customer_id FROM public.customers FOR UPDATE'],
      ['nextval', "SELECT nextval('public.s') AS n FROM public.customers"],
      ['setval in quotes', `SELECT "setval"('public.s', 1) AS n FROM public.customers`],
      ['a schema-qualified pg_sleep', 'SELECT pg_catalog.pg_sleep(10) AS n FROM public.customers'],
      ['set_config', "SELECT set_config('default_transaction_read_only', 'off', false) AS n FROM public.customers"],
      ['an advisory lock', 'SELECT pg_advisory_lock(1) AS n FROM public.customers'],
      ['a large object import', "SELECT lo_import('/etc/passwd') AS n FROM public.customers"],
      ['dblink', "SELECT dblink('x', 'DELETE FROM t') AS n FROM public.customers"],
      ['SQL as text', "SELECT query_to_xml('delete from t', true, true, '') AS n FROM public.customers"],
      ['an executable comment', 'SELECT /*!50000 1 */ 1 AS a FROM public.customers'],
    ])('answers blocked for %s with no discovery or driver call', async (_name, sql) => {
      const response = await post({ sql }).expect(200);

      expect(response.body.data.status).toBe('blocked');
      expect(response.body.data.rows).toEqual([]);
      expect(response.body.data.readOnlySession).toBe('not_checked');
      expect(driverCalls()).toBe(0);
      expect(session.describe).not.toHaveBeenCalled();
      expect(session.query).not.toHaveBeenCalled();
    });
  });

  describe('privacy when the database fails', () => {
    type Arrange = () => void;
    const rowsFail = (error: Error) => () => {
      session.query.mockImplementation(async (sql: string) => {
        if (sql.startsWith('SELECT COUNT(*)')) return { columns: ['n'], rows: [[2]], rowCount: 1, truncated: false };
        throw error;
      });
    };
    const cases: [string, Arrange, string][] = [
      ['the catalog check fails', () => discovery.listTableAccess.mockRejectedValue(dbError(undefined)), 'inconclusive'],
      ['no session opens', () => discovery.openReadOnlySession.mockRejectedValue(dbError('ECONNREFUSED')), 'inconclusive'],
      ['the zero-row run fails', () => session.describe.mockRejectedValue(dbError('42601')), 'failed'],
      ['a cast fails on a value', rowsFail(dbError('22P02', `invalid input syntax for type integer: "${ROW_MARKER}"`)), 'failed'],
      ['an engine number error', rowsFail(dbError('100038', `Numeric value '${ROW_MARKER}' is not recognized ${DB_TEXT}`)), 'failed'],
      ['the time limit passes', rowsFail(dbError('57014')), 'inconclusive'],
      ['a permission is missing', rowsFail(dbError('42501')), 'inconclusive'],
      ['the warehouse is busy', rowsFail(dbError('53200')), 'inconclusive'],
      ['the session refuses a write', rowsFail(dbError('25006')), 'blocked'],
      [
        'the suggestion lookup fails too',
        () => {
          session.describe.mockRejectedValue(dbError('42703', `column "customer_id" does not exist ${ROW_MARKER}`));
          discovery.listColumns.mockRejectedValue(dbError(undefined));
        },
        'failed',
      ],
    ];

    it.each(cases)('returns codes only when %s', async (_name, arrange, status) => {
      arrange();
      const response = await post({ sql: SQL }).expect(200);

      expect(response.body.data.status).toBe(status);
      expect(response.body.data.rows).toEqual([]);
      expect(response.body.data.rowCount).toBeNull();
      const body = JSON.stringify(response.body);
      for (const secret of [QUERY_MARKER, ROW_MARKER, DB_TEXT, 'invalid input']) expect(body).not.toContain(secret);
      for (const secret of [QUERY_MARKER, ROW_MARKER, DB_TEXT, 'SELECT c.', 'example.com']) expect(written()).not.toContain(secret);
      expect(audits()).toHaveLength(1);
    });

    it('returns the rows without a count, and no database text, when only the count fails', async () => {
      const rows = session.query.getMockImplementation();
      session.query.mockImplementation(async (sql: string) => {
        if (sql.startsWith('SELECT COUNT(*)')) throw dbError('22012');
        return rows(sql);
      });
      const response = await post({ sql: SQL }).expect(200);

      expect(response.body.data).toMatchObject({ status: 'passed', rowCount: null, rowCountReason: 'unavailable' });
      expect(JSON.stringify(response.body)).not.toContain(DB_TEXT);
      expect(written()).not.toContain(DB_TEXT);
      expect(written()).not.toContain(ROW_MARKER);
    });

    it('logs no row value, query text or deny-listed value on a passing test', async () => {
      await post({ sql: SQL }).expect(200);
      for (const secret of [QUERY_MARKER, ROW_MARKER, 'example.com', 'SELECT c.', 'segment']) expect(written()).not.toContain(secret);
    });

    it('keeps the database error of a failed audit write out of the log', async () => {
      (context.prismaMock.auditEvent.create as jest.Mock).mockRejectedValue(dbError('23503'));
      await post({ sql: SQL }).expect(200);
      expect(written()).not.toContain(DB_TEXT);
    });
  });

  describe('values that JSON cannot carry as they come (file connections give bigint)', () => {
    it('DEFECT: answers 200 for a list or struct value that holds a bigint, not 500', async () => {
      session.query.mockImplementation(async (sql: string) =>
        sql.startsWith('SELECT COUNT(*)')
          ? { columns: ['n'], rows: [[BigInt(1)]], rowCount: 1, truncated: false }
          : { columns: ['customer_id', 'email', 'segment'], rows: [[[BigInt(1), BigInt(2)], null, { n: BigInt(3) }]], rowCount: 1, truncated: false },
      );
      const response = await post({ sql: SQL });

      expect(response.status).toBe(200);
    });
  });
});
