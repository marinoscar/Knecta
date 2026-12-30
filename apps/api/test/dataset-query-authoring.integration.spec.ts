/**
 * #670 over HTTP: `POST /api/semantic-models/:id/elements/from-query` and the
 * authoring routes that now take a query dataset (`POST elements`,
 * `PUT elements/:elementId`, `elements/check`), through the whole application:
 * route, RBAC, personal access tokens, `If-Match`, body validation, the switch,
 * the rate limit shared with the query test, and that neither the query text, a
 * row value nor a message of the database leaves the request. Knecta's tables
 * are the in-memory fake behind the Prisma mock; discovery, sources and
 * settings are spied.
 */
import request from 'supertest';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { OutputCapture } from './helpers/auth-pg.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, createMockAdminUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { SEMANTIC_MODEL_CHANGED_EVENT } from '../src/semantic-models/semantic-model-events';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { authoringDocument, typed } from '../src/semantic-models/elements/__tests__/authoring-fixtures';

const MODEL_ID = '123e4567-e89b-12d3-a456-426614174670';
const BASE = `/api/semantic-models/${MODEL_ID}/elements`;
const TEST_URL = `/api/semantic-models/${MODEL_ID}/dataset-queries/test`;
const QUERY_MARKER = 'query_marker_http_670q';
const ROW_MARKER = 'row_marker_http_670r';
const DB_TEXT = 'database_text_http_670d';
const SQL = `SELECT c.customer_id, c.name, o.amount FROM public.customers c JOIN public.orders o ON o.customer_id = c.customer_id WHERE c.region <> '${QUERY_MARKER}'`;
const WRITE_SQL = `DELETE FROM public.customers WHERE region = '${QUERY_MARKER}'`;
const BODY = { sql: SQL, name: 'customer_orders', primaryKey: ['customer_id'] };

const source = { key: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000670', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'db' };
const RESULT = [
  { name: 'customer_id', dataType: 'text' },
  { name: 'name', dataType: 'text' },
  { name: 'amount', dataType: 'numeric' },
];

const dbError = (code: string, message = `${DB_TEXT} "${ROW_MARKER}" ${QUERY_MARKER}`) => Object.assign(new Error(message), { code });

const fragment = (extra: Record<string, unknown> = {}): any => ({
  name: 'customer_orders',
  source: SQL,
  primary_key: ['customer_id'],
  fields: [typed('customer_id', 'text'), typed('name', 'text'), typed('amount', 'numeric')],
  ...extra,
});

describe('Query dataset authoring routes (HTTP, #670)', () => {
  let context: TestContext;
  let contributor: TestUser;
  let fake: ReturnType<typeof createFakePrisma>;
  let session: any;
  let discovery: Record<string, jest.SpyInstance>;
  let queryDatasets: Record<string, unknown>;
  let logged: unknown[];
  let capture: OutputCapture;
  let emit: jest.SpyInstance;

  const server = () => context.app.getHttpServer();
  const driverCalls = () => Object.values(discovery).reduce((n, spy) => n + spy.mock.calls.length, 0);
  const announced = () => emit.mock.calls.filter(([event]) => event === SEMANTIC_MODEL_CHANGED_EVENT).length;
  const written = () => `${JSON.stringify(logged)}\n${capture.text}\n${JSON.stringify(fake.audits)}\n${JSON.stringify(fake.elements)}`;
  const version = () => fake.models[0].modelVersion as number;
  const dataset = (name: string) => JSON.parse(JSON.stringify(fake.models[0].model.semantic_model[0].datasets.find((d: any) => d.name === name) ?? null));
  const elementId = (kind: string, key: string) => fake.elements.find((e: any) => e.kind === kind && e.key === key).id as string;
  const snapshot = () => JSON.stringify([fake.models, fake.elements]);

  /** `ifMatch: null` leaves the header out; undefined sends the current version. */
  const send = (method: 'post' | 'put', url: string, body: unknown, options: { token?: string | null; ifMatch?: string | null } = {}) => {
    let r = request(server())[method](url);
    const token = options.token === undefined ? contributor.accessToken : options.token;
    if (token !== null) r = r.set(authHeader(token));
    const ifMatch = options.ifMatch === undefined ? `"${version()}"` : options.ifMatch;
    if (ifMatch !== null) r = r.set('If-Match', ifMatch);
    return r.send(body as object);
  };
  const fromQuery = (body: unknown = BODY, options?: Parameters<typeof send>[3]) => send('post', `${BASE}/from-query`, body, options);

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
    await context.app.get(DatasetQueryTestService).limiter.reset();

    fake = createFakePrisma();
    await fake.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', model: authoringDocument(), modelVersion: 1, connectionId: source.connectionId, databaseName: 'db', connection: { dbType: 'postgresql' }, sources: [{ key: source.key, connectionId: source.connectionId, databaseName: source.databaseName, connection: { name: source.connectionName, dbType: source.dbType } }] },
    });
    const mock = context.prismaMock;
    for (const name of ['semanticModel', 'semanticModelElement', 'auditEvent'] as const) {
      for (const [method, impl] of Object.entries(fake[name])) {
        if (typeof impl === 'function') (mock[name] as any)[method].mockImplementation(impl);
      }
    }
    (mock.$transaction as jest.Mock).mockImplementation((fn: any) => fake.$transaction(fn));
    (mock.ontology.findMany as jest.Mock).mockResolvedValue([]);

    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    emit = jest.spyOn(context.app.get(EventEmitter2), 'emit').mockReturnValue(true);
    queryDatasets = {};
    session = {
      readOnlySession: true,
      describe: jest.fn(async () => RESULT),
      query: jest.fn(async (sql: string) => {
        if (sql.includes('HAVING COUNT(*) > 1') || sql.includes(' IS NULL')) return { columns: ['n'], rows: [], rowCount: 0, truncated: false };
        if (sql.startsWith('SELECT COUNT(*)')) return { columns: ['n'], rows: [['1']], rowCount: 1, truncated: false };
        return { columns: RESULT.map((c) => c.name), rows: [['c1', ROW_MARKER, 10]], rowCount: 1, truncated: false };
      }),
      close: jest.fn(async () => undefined),
    };
    const spy = (name: keyof DiscoveryService, impl: (...args: any[]) => any) =>
      jest.spyOn(DiscoveryService.prototype, name as any).mockImplementation(impl as any) as jest.SpyInstance;
    discovery = {
      supportsCatalog: spy('supportsCatalog', async () => true),
      listTableAccess: spy('listTableAccess', async (_c, _d, tables: any[]) => tables.filter((t) => ['customers', 'orders'].includes(t.table))),
      listTables: spy('listTables', async () => ({ data: [{ name: 'customers' }, { name: 'orders' }] })),
      listColumns: spy('listColumns', async () => ({ data: [] })),
      canWriteTables: spy('canWriteTables', async () => false),
      openReadOnlySession: spy('openReadOnlySession', async () => session),
      executeQuery: spy('executeQuery', async () => {
        throw new Error('unexpected executeQuery');
      }),
      validateQuery: spy('validateQuery', async () => {
        throw new Error('unexpected validateQuery');
      }),
    };
    jest.spyOn(SemanticModelSourcesService.prototype, 'sourcesOf').mockImplementation(async () => [source] as any);
    jest
      .spyOn(SystemSettingsService.prototype, 'getSettings')
      .mockImplementation(async () => ({ semanticModel: { queryDatasets }, dataAgent: {} }) as any);

    contributor = await createMockContributorUser(context);
    capture = new OutputCapture();
    capture.start();
  });

  afterEach(() => capture.stop());

  describe('POST elements/from-query: route and access', () => {
    it('answers 201 in the data envelope, stores the dataset, audits the person and announces the change once', async () => {
      const r = await fromQuery().expect(201);

      expect(r.body.data).toMatchObject({ modelVersion: 2, relationships: [], warnings: [], check: { status: 'passed', reasonCode: null } });
      expect(r.body.data.fragment.source).toBe(SQL);
      expect(dataset('customer_orders').source).toBe(SQL);
      expect(fake.audits.map((a: any) => [a.action, a.actorUserId])).toEqual([
        ['semantic_model.dataset_query_tested', contributor.id],
        ['semantic_model.element_created', contributor.id],
      ]);
      expect(announced()).toBe(1);
      // The response is for the author: it holds their query, and no row
      expect(JSON.stringify(r.body)).not.toContain(ROW_MARKER);
    });

    it('answers 401 without a token and with a bad one, and does nothing', async () => {
      await fromQuery(BODY, { token: null }).expect(401);
      await fromQuery(BODY, { token: 'not-a-token' }).expect(401);
      expect(driverCalls()).toBe(0);
      expect(version()).toBe(1);
    });

    it.each(['from-query', 'create', 'check', 'replace'])('answers 403 to a viewer on %s, and does nothing', async (route) => {
      const viewer = await createMockViewerUser(context);
      const options = { token: viewer.accessToken };
      const call = {
        'from-query': () => fromQuery(BODY, options),
        create: () => send('post', BASE, { kind: 'dataset', fragment: fragment() }, options),
        check: () => send('post', `${BASE}/check`, { kind: 'dataset', fragment: fragment() }, options),
        replace: () => send('put', `${BASE}/${randomUUID()}`, { fragment: fragment() }, options),
      }[route]!;
      await call().expect(403);
      expect(driverCalls()).toBe(0);
      expect(fake.audits).toEqual([]);
      expect(version()).toBe(1);
    });

    it('allows an administrator', async () => {
      const admin = await createMockAdminUser(context);
      await fromQuery(BODY, { token: admin.accessToken }).expect(201);
    });

    it('answers 400 for a model id that is not a UUID and 404 for one that does not exist', async () => {
      await send('post', '/api/semantic-models/not-a-uuid/elements/from-query', BODY).expect(400);
      await send('post', `/api/semantic-models/${randomUUID()}/elements/from-query`, BODY).expect(404);
      expect(driverCalls()).toBe(0);
    });
  });

  describe('personal access tokens: as on the other semantic_models:write routes', () => {
    const raw = `pat_${'d4'.repeat(32)}`;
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

    it('takes the token of a user with the permission on from-query and on POST elements', async () => {
      withPat(contributor);
      await fromQuery(BODY, { token: raw }).expect(201);
      await send('post', BASE, { kind: 'dataset', fragment: fragment({ name: 'second', source: `${SQL} AND 1 = 1` }) }, { token: raw }).expect(201);
      expect(new Set(fake.audits.map((a: any) => a.actorUserId))).toEqual(new Set([contributor.id]));
      expect(written()).not.toContain(raw);
    });

    it('answers 403 for the token of a viewer and 401 for a revoked one', async () => {
      const viewer = await createMockViewerUser(context);
      withPat(viewer);
      await fromQuery(BODY, { token: raw }).expect(403);
      withPat(contributor, new Date());
      await fromQuery(BODY, { token: raw }).expect(401);
      expect(driverCalls()).toBe(0);
      expect(version()).toBe(1);
    });
  });

  describe('If-Match', () => {
    it('answers 428 when absent or empty, before anything runs', async () => {
      for (const ifMatch of [null, '']) {
        const r = await fromQuery(BODY, { ifMatch }).expect(428);
        expect(r.body.code).toBe('PRECONDITION_REQUIRED');
      }
      expect(driverCalls()).toBe(0);
    });

    it('answers 409 MODEL_VERSION_STALE for another version, before anything runs', async () => {
      for (const ifMatch of ['"7"', '0', 'W/"2"']) {
        const r = await fromQuery(BODY, { ifMatch }).expect(409);
        expect(r.body.code).toBe('MODEL_VERSION_STALE');
      }
      expect(driverCalls()).toBe(0);
      expect(announced()).toBe(0);
    });

    it.each(['abc', '*', '"1", "2"', '-1', '1.0'])('answers 400 INVALID_IF_MATCH for %s', async (ifMatch) => {
      const r = await fromQuery(BODY, { ifMatch }).expect(400);
      expect(r.body.code).toBe('INVALID_IF_MATCH');
      expect(driverCalls()).toBe(0);
    });

    it.each(['1', '"1"', 'W/"1"'])('takes %s', async (ifMatch) => {
      await fromQuery(BODY, { ifMatch }).expect(201);
    });

    it('answers 409 when the model changes while the query is tested, and stores and announces nothing', async () => {
      const describe_ = session.describe.getMockImplementation();
      session.describe.mockImplementation(async () => {
        fake.models[0].modelVersion = 2;
        return describe_();
      });
      const r = await fromQuery(BODY, { ifMatch: '1' }).expect(409);
      expect(r.body.code).toBe('MODEL_VERSION_STALE');
      expect(dataset('customer_orders')).toBeNull();
      expect(announced()).toBe(0);
    });

    it('PUT on a query dataset: 428 absent, 409 stale', async () => {
      await fromQuery().expect(201);
      const id = elementId('dataset', 'customer_orders');
      const body = { fragment: dataset('customer_orders') };
      await send('put', `${BASE}/${id}`, body, { ifMatch: null }).expect(428);
      const stale = await send('put', `${BASE}/${id}`, body, { ifMatch: '1' }).expect(409);
      expect(stale.body.code).toBe('MODEL_VERSION_STALE');
    });
  });

  describe('body validation', () => {
    it.each([
      ['an empty body', {}],
      ['no sql', { name: 'q', primaryKey: ['customer_id'] }],
      ['an empty sql', { ...BODY, sql: '' }],
      ['a number as sql', { ...BODY, sql: 7 }],
      ['sql over 100,000 characters', { ...BODY, sql: `SELECT '${QUERY_MARKER}${'x'.repeat(100_000)}'` }],
      ['no name', { sql: SQL, primaryKey: ['customer_id'] }],
      ['a blank name', { ...BODY, name: '   ' }],
      ['a name over 500 characters', { ...BODY, name: 'n'.repeat(501) }],
      ['sourceKeys that is not a list', { ...BODY, sourceKeys: 'shop' }],
      ['a blank source key', { ...BODY, sourceKeys: [' '] }],
      ['more than 20 source keys', { ...BODY, sourceKeys: Array.from({ length: 21 }, (_, i) => `k${i}`) }],
      ['a primaryKey that is not a list', { ...BODY, primaryKey: 'customer_id' }],
      ['a blank key column', { ...BODY, primaryKey: [''] }],
      ['a key column over 500 characters', { ...BODY, primaryKey: ['k'.repeat(501)] }],
      ['more than 50 key columns', { ...BODY, primaryKey: Array.from({ length: 51 }, (_, i) => `c${i}`) }],
      ['a client test result', { ...BODY, columns: RESULT }],
      ['an unknown property', { ...BODY, kind: 'dataset' }],
    ])('answers 400 for %s, without the query in the answer or the log', async (_name, body) => {
      const r = await fromQuery(body).expect(400);
      expect(JSON.stringify(r.body)).not.toContain(QUERY_MARKER);
      expect(written()).not.toContain(QUERY_MARKER);
      expect(driverCalls()).toBe(0);
      expect(version()).toBe(1);
    });

    it.each([
      ['left out', { sql: SQL, name: 'q' }],
      ['empty', { sql: SQL, name: 'q', primaryKey: [] }],
    ])('answers 422 PRIMARY_KEY_REQUIRED, not 400, for a primaryKey %s', async (_name, body) => {
      const r = await fromQuery(body).expect(422);
      expect(r.body.code).toBe('PRIMARY_KEY_REQUIRED');
      expect(driverCalls()).toBe(0);
    });

    it('answers 422 QUERY_TOO_LONG over the setting, without the text', async () => {
      queryDatasets = { maxQueryLength: 1000 };
      const r = await fromQuery({ ...BODY, sql: `SELECT '${QUERY_MARKER.repeat(60)}' AS customer_id FROM public.customers` }).expect(422);
      expect(r.body.code).toBe('QUERY_TOO_LONG');
      expect(JSON.stringify(r.body)).not.toContain(QUERY_MARKER);
      expect(written()).not.toContain(QUERY_MARKER);
      expect(driverCalls()).toBe(0);
    });
  });

  describe('switch and rate limit', () => {
    it('answers 403 QUERY_DATASETS_DISABLED on from-query, POST elements and check when the setting is off', async () => {
      queryDatasets = { enabled: false };
      for (const call of [
        () => fromQuery(),
        () => send('post', BASE, { kind: 'dataset', fragment: fragment() }),
        () => send('post', `${BASE}/check`, { kind: 'dataset', fragment: fragment() }),
      ]) {
        const r = await call().expect(403);
        expect(r.body.code).toBe('QUERY_DATASETS_DISABLED');
      }
      expect(driverCalls()).toBe(0);
      expect(version()).toBe(1);
    });

    it('shares the 20 per minute of the query test route, per user', async () => {
      for (let i = 0; i < 19; i += 1) await send('post', TEST_URL, { sql: 'DELETE FROM public.customers' }).expect(200);
      await fromQuery().expect(201);
      const calls = driverCalls();

      const r = await fromQuery({ ...BODY, name: 'again', sql: `${SQL} AND 1 = 1` }).expect(429);
      expect(r.body.code).toBe('RATE_LIMITED');
      expect(r.body.details.retryAfterSeconds).toBeGreaterThan(0);
      await send('post', TEST_URL, { sql: SQL }).expect(429);
      expect(driverCalls()).toBe(calls);

      const other = await createMockAdminUser(context);
      await fromQuery({ ...BODY, name: 'again', sql: `${SQL} AND 2 = 2` }, { token: other.accessToken }).expect(201);
    });

    it('counts a refused from-query toward the limit', async () => {
      for (let i = 0; i < 20; i += 1) await fromQuery({ ...BODY, sql: WRITE_SQL }).expect(422);
      await fromQuery().expect(429);
      expect(driverCalls()).toBe(0);
    });
  });

  describe('a query that is not read-only, on every write route', () => {
    it.each([
      ['DELETE', WRITE_SQL],
      ['two statements', 'SELECT c.customer_id FROM public.customers c; DROP TABLE public.customers'],
      ['a locking clause', 'SELECT c.customer_id FROM public.customers c FOR UPDATE'],
      ['a denied function', 'SELECT pg_sleep(10) AS customer_id FROM public.customers'],
      ['a quoted denied function', `SELECT "pg_terminate_backend"(1) AS customer_id FROM public.customers`],
      ['a schema-qualified quoted denied function', `SELECT pg_catalog."set_config"('a', 'b', false) AS customer_id FROM public.customers`],
      ['a data-modifying CTE', 'WITH d AS (DELETE FROM public.orders RETURNING customer_id) SELECT customer_id FROM d'],
      ['SELECT INTO', 'SELECT customer_id INTO public.copy FROM public.customers'],
    ])('refuses %s with no discovery or driver call', async (_name, sql) => {
      await fromQuery().expect(201);
      const id = elementId('dataset', 'customer_orders');
      for (const spy of Object.values(discovery)) spy.mockClear();
      session.describe.mockClear();
      session.query.mockClear();
      const before = snapshot();
      emit.mockClear();
      const marked = { custom_extensions: [{ vendor_name: 'COMMON', data: '{"knecta":{"source_kind":"query"}}' }] };

      const responses = [
        await fromQuery({ ...BODY, name: 'bad', sql }),
        await send('post', BASE, { kind: 'dataset', fragment: fragment({ name: 'bad', source: sql, ...marked }) }),
        await send('put', `${BASE}/${id}`, { fragment: { ...dataset('customer_orders'), source: sql } }),
        await send('put', `${BASE}/${id}`, { fragment: { ...dataset('customer_orders'), source: sql }, dryRun: true }),
      ];
      for (const r of responses) {
        expect(r.status).toBe(422);
        expect(r.body.code).toBe('QUERY_NOT_READ_ONLY');
      }
      const checked = await send('post', `${BASE}/check`, { kind: 'dataset', fragment: { ...dataset('customer_orders'), source: sql }, elementId: id }).expect(200);
      expect(checked.body.data).toMatchObject({ valid: false, check: { status: 'failed', reasonCode: 'QUERY_NOT_READ_ONLY' } });

      expect(driverCalls()).toBe(0);
      expect(session.describe).not.toHaveBeenCalled();
      expect(session.query).not.toHaveBeenCalled();
      expect(snapshot()).toBe(before);
      expect(announced()).toBe(0);
    });
  });

  describe('nothing sensitive in an error body, a log or an audit row', () => {
    const keyFails = (error: Error) => () => {
      const rows = session.query.getMockImplementation();
      session.query.mockImplementation(async (sql: string) => {
        if (sql.includes(' IS NULL')) throw error;
        return rows(sql);
      });
    };
    it.each<[string, () => void, number, string]>([
      ['the zero-row run fails with a value in the message', () => session.describe.mockRejectedValue(dbError('22P02')), 422, 'QUERY_FAILS'],
      ['no session opens', () => discovery.openReadOnlySession.mockRejectedValue(dbError('ECONNREFUSED')), 503, 'CONNECTION_UNAVAILABLE'],
      ['the catalog fails', () => discovery.listTableAccess.mockRejectedValue(dbError('XX000')), 503, 'CONNECTION_UNAVAILABLE'],
      ['a key statement fails on a value', keyFails(dbError('22P02')), 201, 'QUERY_FAILS'],
      ['a key statement times out', keyFails(dbError('57014')), 201, 'statement_timeout'],
    ])('when %s', async (_name, arrange, status, code) => {
      arrange();
      const r = await fromQuery().expect(status);
      const body = JSON.stringify(r.body);
      for (const secret of [ROW_MARKER, DB_TEXT]) expect(body).not.toContain(secret);
      if (status !== 201) {
        expect(body).not.toContain(QUERY_MARKER);
        expect(r.body.code).toBe(code);
        expect(announced()).toBe(0);
        expect(version()).toBe(1);
      } else {
        expect(r.body.data.check.status).not.toBe('passed');
        expect(r.body.data.warnings).toHaveLength(1);
      }
      for (const secret of [QUERY_MARKER, ROW_MARKER, DB_TEXT]) expect(written()).not.toContain(secret);
    });

    it('a duplicate key is a code only: the duplicated value is in no answer, log or row', async () => {
      const rows = session.query.getMockImplementation();
      // Whatever the database would answer to the proof, only "a row came back" is read
      session.query.mockImplementation(async (sql: string) =>
        sql.includes('HAVING') ? { columns: ['n'], rows: [[ROW_MARKER]], rowCount: 1, truncated: false } : rows(sql),
      );
      const created = await fromQuery().expect(201);
      expect(created.body.data.check).toMatchObject({ status: 'failed', reasonCode: 'KEY_NOT_UNIQUE' });
      const checked = await send('post', `${BASE}/check`, {
        kind: 'dataset',
        fragment: dataset('customer_orders'),
        elementId: elementId('dataset', 'customer_orders'),
      }).expect(200);
      expect(checked.body.data.check.reasonCode).toBe('KEY_NOT_UNIQUE');
      expect(JSON.stringify([created.body, checked.body])).not.toContain(ROW_MARKER);
      expect(written()).not.toContain(ROW_MARKER);
      expect(written()).not.toContain(QUERY_MARKER);
    });

    it('409 and 422 refusals of a replace and a duplicate hold no query text', async () => {
      await fromQuery().expect(201);
      const id = elementId('dataset', 'customer_orders');
      session.describe.mockResolvedValue(RESULT.slice(0, 2));
      const drops = await send('put', `${BASE}/${id}`, { fragment: { ...dataset('customer_orders'), source: `${SQL} AND 1 = 1` } }).expect(409);
      expect(drops.body).toMatchObject({ code: 'QUERY_DROPS_FIELDS', details: { fields: ['amount'] } });
      const exists = await fromQuery({ ...BODY, name: 'again' }).expect(409);
      expect(exists.body).toMatchObject({ code: 'ELEMENT_EXISTS', details: { key: 'customer_orders' } });
      for (const r of [drops, exists]) expect(JSON.stringify(r.body)).not.toContain(QUERY_MARKER);
      expect(written()).not.toContain(QUERY_MARKER);
    });
  });

  describe('announceModelChange', () => {
    it('once per write that raises the version; never for a dry run, a check or a refusal', async () => {
      await fromQuery().expect(201);
      expect(announced()).toBe(1);
      const id = elementId('dataset', 'customer_orders');
      const next = { ...dataset('customer_orders'), description: 'd' };
      await send('put', `${BASE}/${id}`, { fragment: next, dryRun: true }).expect(200);
      await send('post', `${BASE}/check`, { kind: 'dataset', fragment: next, elementId: id }).expect(200);
      await fromQuery().expect(409);
      expect(announced()).toBe(1);
      await send('put', `${BASE}/${id}`, { fragment: next }).expect(200);
      expect(announced()).toBe(2);
      await send('post', BASE, { kind: 'dataset', fragment: fragment({ name: 'second', source: `${SQL} AND 1 = 1` }) }).expect(201);
      expect(announced()).toBe(3);
      expect(version()).toBe(4);
    });

    it('not when the transaction of a write fails', async () => {
      const create = fake.auditEvent.create;
      fake.auditEvent.create = async (args: any) => {
        if (args.data.action === 'semantic_model.element_created') throw new Error('audit down');
        return create(args);
      };
      await fromQuery().expect(500);
      expect(announced()).toBe(0);
      expect(dataset('customer_orders')).toBeNull();
      expect(written()).not.toContain(QUERY_MARKER);
    });
  });
});
