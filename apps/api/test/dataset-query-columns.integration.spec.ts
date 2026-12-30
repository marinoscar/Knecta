/**
 * #673 over HTTP: `GET /api/semantic-models/:id/elements/:elementId/columns`
 * through the whole application: RBAC, the refusals, the rate limit shared
 * with the query test (counted only when the query runs), and that neither the
 * query text nor a message of the database leaves the request. Knecta's tables
 * are the in-memory fake behind the Prisma mock; discovery, sources and
 * settings are spied.
 */
import request from 'supertest';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { DatasetColumnsService } from '../src/semantic-models/elements/dataset-columns.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { setDatasetQuery } from '../src/semantic-models/sources/dataset-source';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { createFakePrisma } from '../src/semantic-models/elements/__tests__/fake-prisma';
import { authoringDocument, typed } from '../src/semantic-models/elements/__tests__/authoring-fixtures';

const MODEL_ID = '123e4567-e89b-12d3-a456-426614174673';
const BASE = `/api/semantic-models/${MODEL_ID}/elements`;
const TEST_URL = `/api/semantic-models/${MODEL_ID}/dataset-queries/test`;
const QUERY_MARKER = 'query_marker_http_673q';
const DB_TEXT = 'database_text_http_673d';
const SQL = `SELECT c.customer_id, c.name FROM public.customers c WHERE c.region <> '${QUERY_MARKER}'`;
const source = { key: 'shop', connectionId: 'c0a80101-0000-4000-8000-000000000673', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'db' };
const RESULT = [
  { name: 'customer_id', dataType: 'text' },
  { name: 'name', dataType: 'text' },
];

describe('GET elements/:elementId/columns (HTTP, #673)', () => {
  let context: TestContext;
  let contributor: TestUser;
  let fake: ReturnType<typeof createFakePrisma>;
  let session: any;
  let discovery: Record<string, jest.SpyInstance>;
  let queryDatasets: Record<string, unknown>;
  let logged: unknown[];

  const server = () => context.app.getHttpServer();
  const driverCalls = () => Object.values(discovery).reduce((n, spy) => n + spy.mock.calls.length, 0);
  const elementId = (kind: string, key: string) => fake.elements.find((e: any) => e.kind === kind && e.key === key).id as string;
  const columns = (id: string, token: string | null = contributor.accessToken) => {
    const r = request(server()).get(`${BASE}/${id}/columns`);
    return token === null ? r : r.set(authHeader(token));
  };
  const test = () => request(server()).post(TEST_URL).set(authHeader(contributor.accessToken)).send({ sql: SQL });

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

    const document: any = authoringDocument();
    const query: any = { name: 'customer_view', source: 'x', primary_key: ['customer_id'], fields: [typed('customer_id', 'text'), typed('name', 'text')] };
    setDatasetQuery(query, SQL, ['shop']);
    document.semantic_model[0].datasets.push(query);

    fake = createFakePrisma();
    // A new model version per test keeps the columns cache of the application from carrying over
    await fake.semanticModel.create({
      data: { id: MODEL_ID, name: 'shop', model: document, modelVersion: nextVersion(), connectionId: source.connectionId, databaseName: 'db', connection: { dbType: 'postgresql' }, sources: [{ key: source.key, connectionId: source.connectionId, databaseName: 'db', connection: { name: 'Shop', dbType: 'postgresql' } }] },
    });
    await new SemanticModelElementsService(fake as never).ensureRows(MODEL_ID);
    const mock = context.prismaMock;
    for (const name of ['semanticModel', 'semanticModelElement', 'auditEvent'] as const) {
      for (const [method, impl] of Object.entries(fake[name])) {
        if (typeof impl === 'function') (mock[name] as any)[method].mockImplementation(impl);
      }
    }
    (mock.$transaction as jest.Mock).mockImplementation((fn: any) => fake.$transaction(fn));

    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    queryDatasets = {};
    session = {
      readOnlySession: true,
      describe: jest.fn(async () => RESULT),
      query: jest.fn(async () => ({ columns: ['customer_id', 'name'], rows: [], rowCount: 0, truncated: false })),
      close: jest.fn(async () => undefined),
    };
    const spy = (name: keyof DiscoveryService, impl: (...args: any[]) => any) =>
      jest.spyOn(DiscoveryService.prototype, name as any).mockImplementation(impl as any) as jest.SpyInstance;
    discovery = {
      supportsCatalog: spy('supportsCatalog', async () => true),
      listTableAccess: spy('listTableAccess', async (_c, _d, tables: any[]) => tables),
      listTables: spy('listTables', async () => ({ data: [{ name: 'customers' }] })),
      listColumns: spy('listColumns', async () => ({ data: [{ name: 'customer_id', dataType: 'text', nativeType: 'text', isNullable: false, isPrimaryKey: true }] })),
      canWriteTables: spy('canWriteTables', async () => false),
      openReadOnlySession: spy('openReadOnlySession', async () => session),
    };
    jest.spyOn(SemanticModelSourcesService.prototype, 'sourcesOf').mockImplementation(async () => [source] as any);
    jest
      .spyOn(SystemSettingsService.prototype, 'getSettings')
      .mockImplementation(async () => ({ semanticModel: { queryDatasets }, dataAgent: {} }) as any);

    contributor = await createMockContributorUser(context);
  });

  let version = 0;
  function nextVersion(): number {
    version += 1;
    return version;
  }

  const view = () => elementId('dataset', 'customer_view');
  const noLeak = (body: unknown) => {
    const all = JSON.stringify([body, logged, fake.audits]);
    expect(all).not.toContain(QUERY_MARKER);
    expect(all).not.toContain(DB_TEXT);
  };

  it('answers the columns of the result of a query, then from memory, audits nothing', async () => {
    const first = await columns(view()).expect(200);
    expect(first.body.data).toEqual({ modelVersion: version, dataset: 'customer_view', sourceKind: 'query', columns: RESULT, cached: false });
    const second = await columns(view()).expect(200);
    expect(second.body.data).toMatchObject({ cached: true, columns: RESULT });
    expect(session.describe).toHaveBeenCalledTimes(1);
    expect(fake.audits).toEqual([]);
    noLeak([first.body, second.body]);
  });

  it('answers the live columns of a table dataset', async () => {
    const r = await columns(elementId('dataset', 'customers')).expect(200);
    expect(r.body.data).toMatchObject({ sourceKind: 'table', cached: false, columns: [{ name: 'customer_id', dataType: 'text' }] });
    expect(discovery.openReadOnlySession).not.toHaveBeenCalled();
  });

  it('401 without a token or with a bad one, and no driver call', async () => {
    await columns(view(), null).expect(401);
    await columns(view(), 'not-a-token').expect(401);
    expect(driverCalls()).toBe(0);
  });

  it('403 for a viewer, also for a table dataset, and no driver call', async () => {
    const viewer = await createMockViewerUser(context);
    await columns(view(), viewer.accessToken).expect(403);
    await columns(elementId('dataset', 'customers'), viewer.accessToken).expect(403);
    expect(driverCalls()).toBe(0);
  });

  it('400 NOT_A_DATASET, 404 for an element the model lacks, 400 for an id that is no UUID', async () => {
    const field = fake.elements.find((e: any) => e.kind === 'field').id;
    const r = await columns(field).expect(400);
    expect(r.body).toMatchObject({ code: 'NOT_A_DATASET' });
    expect((await columns(randomUUID()).expect(404)).body).toMatchObject({ code: 'ELEMENT_NOT_FOUND' });
    await columns('nope').expect(400);
    expect(driverCalls()).toBe(0);
  });

  it('409 ELEMENT_NOT_IN_MODEL for a rejected dataset', async () => {
    fake.elements.find((e: any) => e.kind === 'dataset' && e.key === 'customer_view').inModel = false;
    const r = await columns(view()).expect(409);
    expect(r.body).toMatchObject({ code: 'ELEMENT_NOT_IN_MODEL' });
    expect(driverCalls()).toBe(0);
  });

  it('403 QUERY_DATASETS_DISABLED while switched off and nothing is remembered; a table dataset is still read', async () => {
    queryDatasets = { enabled: false };
    const r = await columns(view()).expect(403);
    expect(r.body).toMatchObject({ code: 'QUERY_DATASETS_DISABLED' });
    expect(discovery.openReadOnlySession).not.toHaveBeenCalled();
    await columns(elementId('dataset', 'customers')).expect(200);
    noLeak(r.body);
  });

  it('403 QUERY_DATASETS_DISABLED for remembered columns too, from the moment the switch is off; they answer again once it is on', async () => {
    expect((await columns(view()).expect(200)).body.data.cached).toBe(false);
    expect((await columns(view()).expect(200)).body.data.cached).toBe(true);
    const runs = session.describe.mock.calls.length;
    queryDatasets = { enabled: false };
    const r = await columns(view()).expect(403);
    expect(r.body).toMatchObject({ code: 'QUERY_DATASETS_DISABLED' });
    expect(r.body.data).toBeUndefined();
    noLeak(r.body);
    await columns(elementId('dataset', 'customers')).expect(200);
    queryDatasets = { enabled: true };
    expect((await columns(view()).expect(200)).body.data.cached).toBe(true);
    expect(session.describe.mock.calls.length).toBe(runs);
  });

  it('503 CATALOG_UNAVAILABLE with a reason code when the database fails, without its message or the query; not remembered', async () => {
    session.describe.mockRejectedValueOnce(Object.assign(new Error(`${DB_TEXT} ${QUERY_MARKER}`), { code: '42501' }));
    const r = await columns(view()).expect(503);
    expect(r.body).toMatchObject({ code: 'CATALOG_UNAVAILABLE', details: { reason: expect.any(String) } });
    noLeak(r.body);
    expect((await columns(view()).expect(200)).body.data.cached).toBe(false);
  });

  it('shares the limit of 20 with the query test, and counts only a read that runs the query', async () => {
    for (let i = 0; i < 19; i++) await test().expect(200);
    // The 20th: the query runs and is remembered
    await columns(view()).expect(200);
    await test().expect(429);
    // Remembered columns and the columns of a table cost nothing
    expect((await columns(view()).expect(200)).body.data.cached).toBe(true);
    await columns(elementId('dataset', 'customers')).expect(200);
  });

  it('429 for a read that has to run the query once the limit is used up, and nothing is sent', async () => {
    for (let i = 0; i < 20; i++) await test().expect(200);
    const before = session.describe.mock.calls.length;
    const r = await columns(view()).expect(429);
    expect(session.describe.mock.calls.length).toBe(before);
    noLeak(r.body);
  });

  it('remembered reads do not use up the limit of the query test', async () => {
    for (let i = 0; i < 25; i++) await columns(view()).expect(200);
    for (let i = 0; i < 19; i++) await test().expect(200);
    await test().expect(429);
  });
});
