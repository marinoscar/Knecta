import { randomBytes } from 'crypto';
import { startModelServer, structuredReply } from '../helpers/model-server.stub';
import request from 'supertest';
import { AccessService } from '../../src/access/access.service';
import { systemSettingsSchema } from '../../src/common/schemas/settings.schema';
import { usageDayOf } from '../../src/ai-usage/usage-day';
import { ComponentChecksService } from '../../src/benchmarks/checks/component-checks.service';
import { GeneratedSemanticsService } from '../../src/benchmarks/generated/generated-semantics.service';
import { PublicPackService } from '../../src/benchmarks/public-packs/public-pack.service';
import { SuiteInstallService } from '../../src/benchmarks/suites/suite-install.service';
import { SuiteRegistry } from '../../src/benchmarks/suites/suite-registry';
import { JOB_COLUMNS } from '../../src/common/jobs/job-columns';
import { DEFAULT_SYSTEM_SETTINGS, DEFAULT_USER_SETTINGS } from '../../src/common/types/settings.types';
import { encrypt, getEncryptionKey } from '../../src/common/utils/encryption.util';
import { LlmService } from '../../src/llm/llm.service';
import { sampleQuestions } from '../../src/sample-data/adventure-works/kit';
import { buildOsiModel } from '../../src/benchmarks/packs/knecta-fixture/osi-model';
import { SampleDatabase } from '../../src/sample-data/sample-database';
import { DiscoveryService } from '../../src/discovery/discovery.service';
import { CatalogService } from '../../src/catalog/catalog.service';
import { LlmService } from '../../src/llm/llm.service';
import { AgentService } from '../../src/semantic-models/agent/agent.service';
import { DocumentProcess } from '../../src/common/documents/document-process';
import { GraphSlicesService } from '../../src/ontologies/graph-slices.service';
import { mockChangeHistoryTables } from '../helpers/change-history-tables';
import type { OpenAccessService } from '../helpers/open-access';
import { copy, itemByKey, read, rowsFor, salesDocument } from '../../src/change-history/__tests__/fixtures';
import type { HistoryState } from '../../src/change-history/change-types';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockContributorUser, type TestUser } from '../helpers/auth-mock.helper';
import { historyTables } from '../helpers/change-history-mock';
import { prismaRow } from '../helpers/prisma-row.helper';
import { installBusinessStore } from '../helpers/business-store.fake';
import { ResponseSchemas } from '../helpers/response-schema.helper';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';
import { mockUsageLedger, usageRow } from '../helpers/usage-ledger.helper';
import { mockPrismaTransaction, resetPrismaMock } from '../mocks/prisma.mock';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const OTHER = '123e4567-e89b-42d3-a456-426614174999';

/** A row of a job that a process holds: every job column of its table is set (#874). */
function heldRow(model: Parameters<typeof prismaRow>[0], values: Record<string, unknown> = {}) {
  const row = prismaRow(model, values);
  const held = JOB_COLUMNS.filter((column) => column in row);
  if (held.length === 0) throw new Error(`${model} has no job column`);
  return { ...row, ...Object.fromEntries(held.map((column) => [column, column === 'claimToken' ? OTHER : new Date()])) };
}

/**
 * What the API sends, compared strictly with the API reference: a missing
 * field, an extra one or another type fails. The rows of the mocked database
 * hold every column, so a column that a service lets out shows up here.
 */
import { SECTIONS_SPLITTER_VERSION } from '../../src/semantic-models/context/sections/split-sections';
import { createFakePrisma } from '../../src/semantic-models/elements/__tests__/fake-prisma';

describe('Real responses match the API reference', () => {
  let context: TestContext;
  let schemas: ResponseSchemas;
  let admin: TestUser;
  let db: any;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true, multipart: { fileSize: 100 * 1024 * 1024 } });
    schemas = new ResponseSchemas(buildOpenApiDocument(context.app));
  }, 60000);

  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    admin = await createMockAdminUser(context);
    db = context.prismaMock;
  });

  /** Sends a request, checks its status and compares the body. `path` is the one of the reference. */
  async function matches(
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    status: number,
    { params = {}, query = '', body, credential = authHeader(admin.accessToken) }: { params?: Record<string, string>; query?: string; body?: object; credential?: object } = {},
  ) {
    const url = path.replace(/\{(\w+)\}/g, (_, name) => params[name]) + query;
    const response = await request(context.app.getHttpServer())[method](url).set(credential as any).send(body);
    expect({ status: response.status, body: response.status === status ? undefined : response.body }).toEqual({ status, body: undefined });
    expect(schemas.problems(method, path, status, response.status === 204 ? response.text : response.body)).toEqual([]);
    return response.body;
  }

  const connection = (values = {}) => prismaRow('DataConnection', { id: ID, name: 'Warehouse', dbType: 'postgresql', encryptedCredential: 'SECRET', ...values });
  const source = () => prismaRow('SemanticModelSource', { key: 'warehouse', position: 0, connection: { name: 'Warehouse', dbType: 'postgresql' } });
  const model = () =>
    prismaRow('SemanticModel', {
      id: ID,
      status: 'ready',
      model: { version: '0.1.1', semantic_model: [] },
      specProblems: [],
      connection: { name: 'Warehouse', dbType: 'postgresql' },
      sources: [source()],
    });
  const step = (key: string, state: string, done: number | null = null, total: number | null = null) => ({ key, state, done, total, errorCode: null });
  /** A generation run over several connections, at work. */
  const semanticRun = (values = {}) =>
    heldRow('SemanticModelRun', {
      id: ID,
      semanticModelId: ID,
      status: 'executing',
      progress: {
        steps: [step('profile_tables', 'done', 2, 2), step('describe_datasets', 'done', 2, 2), step('cross_source_relationships', 'running', 1, 3)],
        errorCode: null,
        currentStep: 'cross_source_relationships',
        failedTables: ['public.orders'],
        tokensUsed: { prompt: 10, completion: 5, total: 15 },
        relationships: [
          {
            fromDataset: 'orders', fromColumns: ['customer_id'], toDataset: 'customers', toColumns: ['id'],
            crossSource: true, outcome: 'failed', reasonCode: 'low_match', engine: 'duckdb', sampledKeys: 10, matchedKeys: 1, matchRate: 0.1,
          },
        ],
      },
      startedAt: new Date(),
      createdByUser: { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null },
      ...values,
    });
  const ontology = () => prismaRow('Ontology', { id: ID, status: 'ready', semanticModelId: ID, semanticModel: { name: 'Sales', status: 'ready' }, builds: [], build: null });

  describe('connections', () => {
    it('list', async () => {
      db.dataConnection.findMany.mockResolvedValue([connection(), connection({ id: OTHER, databaseName: 'sales', lastTestedAt: new Date(), lastTestResult: true })]);
      db.dataConnection.count.mockResolvedValue(2);
      const body = await matches('get', '/api/connections', 200);
      expect(body.data.items).toHaveLength(2);
      expect(JSON.stringify(body)).not.toContain('SECRET');
    });

    it('get', async () => {
      db.dataConnection.findUnique.mockResolvedValue(connection());
      await matches('get', '/api/connections/{id}', 200, { params: { id: ID } });
    });

    it('unknown connection', async () => {
      db.dataConnection.findUnique.mockResolvedValue(null);
      await matches('get', '/api/connections/{id}', 404, { params: { id: OTHER } });
    });
  });

  describe('catalog', () => {
    const PATH = '/api/catalog/connections/{id}/tree';
    let discovery: DiscoveryService;

    beforeEach(() => {
      discovery = context.module.get(DiscoveryService, { strict: false });
      db.dataConnection.findMany.mockResolvedValue([connection({ databaseName: 'ventas', updatedAt: new Date() })]);
      jest.spyOn(discovery, 'listDatabases').mockResolvedValue({ data: [{ name: 'inventario' }, { name: 'ventas' }] });
      jest.spyOn(discovery, 'listSchemas').mockResolvedValue({ data: [{ name: 'public', database: 'ventas' }] });
      jest.spyOn(discovery, 'listTables').mockResolvedValue({ data: [] });
      jest.spyOn(discovery, 'countTables').mockResolvedValue({ data: { schemas: [{ schema: 'public', tables: 3 }] } });
    });
    afterEach(() => jest.restoreAllMocks());

    it('databases, all of them or the saved one alone', async () => {
      const all = await matches('get', PATH, 200, { params: { id: ID } });
      const databases = [{ name: 'inventario' }, { name: 'ventas', default: true }];
      expect(all.data).toEqual({ items: databases, databases, total: 2, page: 1, pageSize: 50, totalPages: 1, listing: { status: 'complete' } });

      jest.spyOn(discovery, 'listDatabases').mockRejectedValue(new Error('permission denied'));
      const refresh = await request(context.app.getHttpServer()).get(`/api/catalog/connections/${ID}/tree?refresh=true`).set(authHeader(admin.accessToken));
      expect(refresh.body.data.listing).toEqual({ status: 'saved_only', reason: 'permission_denied' });
      expect(schemas.problems('get', PATH, 200, refresh.body)).toEqual([]);
    });

    it('schemas of a database, and an unknown one', async () => {
      for (const [name, status] of [['inventario', 200], ['nope', 404]] as const) {
        const response = await request(context.app.getHttpServer()).get(`/api/catalog/connections/${ID}/tree?database=${name}`).set(authHeader(admin.accessToken));
        expect(response.status).toBe(status);
        expect(schemas.problems('get', PATH, status, response.body)).toEqual([]);
      }
    });

    it('schemas that could not be counted without a running warehouse', async () => {
      jest.spyOn(discovery, 'countTables').mockResolvedValue({ data: { schemas: null, reason: 'no_warehouse' } });
      db.dataConnection.findMany.mockResolvedValue([connection({ databaseName: 'VENTAS', dbType: 'snowflake', updatedAt: new Date() })]);
      const response = await request(context.app.getHttpServer())
        .get(`/api/catalog/connections/${ID}/tree?database=ventas&refresh=true`)
        .set(authHeader(admin.accessToken));
      expect(response.status).toBe(200);
      expect(response.body.data.items).toEqual([{ name: 'public', tableCount: null, reason: 'no_warehouse' }]);
      expect(schemas.problems('get', PATH, 200, response.body)).toEqual([]);
    });

    it('a search run by the data source, with a number of matches and without one', async () => {
      const found = { name: 'orders', schema: 'public', database: 'ventas', type: 'TABLE' as const };
      const search = jest.spyOn(discovery, 'searchTables').mockResolvedValue({ data: { items: [found], next: null, total: 1 } });
      const path = '/api/catalog/tables';

      const known = await matches('get', path, 200, { query: `?connectionIds=${ID}&q=ord&refresh=true` });
      expect(known.data).toMatchObject({ total: 1, totalIsExact: true, totalPages: 1, hasMore: false, scope: [{ connectionId: ID, searched: 'saved_database' }] });

      search.mockResolvedValue({ data: { items: [found], next: null, truncated: 'too_many_matches' } });
      db.dataConnection.findMany.mockResolvedValue([connection({ databaseName: null, dbType: 'snowflake', updatedAt: new Date() })]);
      const cut = await matches('get', path, 200, { query: `?connectionIds=${ID}&q=ord&refresh=true` });
      expect(cut.data).toMatchObject({ total: 1, totalIsExact: false, partial: [{ connectionId: ID, reason: 'too_many_matches' }], scope: [{ connectionId: ID, searched: 'account' }] });

      // More matches behind the first statement: no number of them yet
      search.mockImplementation(async (_id, { limit }) => ({ data: { items: Array.from({ length: limit }, () => found), next: 'more' } }));
      const open = await matches('get', path, 200, { query: `?connectionIds=${ID}&q=ord&refresh=true` });
      expect(open.data).toMatchObject({ total: null, totalIsExact: false, totalPages: null, hasMore: true });
    });
  });

  describe('query history (#1349)', () => {
    const row = () =>
      prismaRow('DataConnection', {
        id: ID,
        dbType: 'snowflake',
        updatedAt: new Date(),
        queryHistory: prismaRow('ConnectionQueryHistory', { connectionId: ID, enabled: true, days: 30, excludeLogins: ['ETL_NOCHE'], updatedAt: new Date() }),
      });
    const access = { access: 'yes' as const, source: 'account' as const, windowDays: 365, settleMs: 0 };

    beforeEach(() => {
      const discovery = context.app.get(DiscoveryService, { strict: false });
      jest.spyOn(discovery, 'queryHistoryAccess').mockResolvedValue(access);
      jest.spyOn(discovery, 'countQueryHistory').mockResolvedValue({ queries: 4, people: 2, isExact: true });
      jest.spyOn(discovery, 'queryHistoryGrant').mockResolvedValue('GRANT ...;');
      jest.spyOn(discovery, 'readQueryHistory').mockImplementation(async function* () {
        yield [{ endedAt: new Date(), database: 'SALES', schema: 'PUBLIC', loginHash: 'a', text: 'SELECT 1 FROM orders' }];
      });
      db.systemSettings.findUnique.mockResolvedValue(
        prismaRow('SystemSettings', { value: { ...DEFAULT_SYSTEM_SETTINGS, semanticModel: { evidence: { queryHistory: { enabled: true } } } } }),
      );
      db.dataConnection.findUnique.mockImplementation(async () => row());
      db.connectionQueryHistory.upsert.mockResolvedValue({});
      db.auditEvent.create.mockResolvedValue({});
      mockPrismaTransaction();
    });
    afterEach(() => jest.restoreAllMocks());

    it('the switch of a connection, read and changed', async () => {
      const path = '/api/connections/{id}/query-history';
      const read = (await matches('get', path, 200, { params: { id: ID } })).data;
      expect(read).toMatchObject({ access: 'yes', enabled: true, summary: { queries: 4, people: 2, days: 30 }, grantSql: null });
      const changed = await matches('put', path, 200, { params: { id: ID }, body: { enabled: true, days: 30, excludeLogins: [] } });
      expect(changed.data.excludeLogins).toEqual(['ETL_NOCHE']);

      jest.spyOn(context.app.get(DiscoveryService, { strict: false }), 'queryHistoryAccess').mockResolvedValue({ access: 'needs_permission' });
      expect((await matches('get', path, 200, { params: { id: ID } })).data).toMatchObject({ access: 'needs_permission', grantSql: 'GRANT ...;', summary: null, windowDays: null });

      db.systemSettings.findUnique.mockResolvedValue(prismaRow('SystemSettings', { value: DEFAULT_SYSTEM_SETTINGS }));
      expect((await matches('get', path, 200, { params: { id: ID } })).data).toMatchObject({ access: 'unknown', available: false });
      await matches('put', path, 409, { params: { id: ID }, body: { enabled: true, days: 30, excludeLogins: [] } });
      db.dataConnection.findUnique.mockResolvedValue(connection({ queryHistory: null }));
      await matches('put', path, 422, { params: { id: ID }, body: { enabled: false, days: 30, excludeLogins: [] } });
      db.dataConnection.findUnique.mockResolvedValue(null);
      await matches('get', path, 404, { params: { id: OTHER } });
    });

    it('the usage of the tables of a connection', async () => {
      const query = `?connectionId=${ID}`;
      const { data } = await matches('get', '/api/catalog/usage', 200, { query });
      expect(data.tables).toEqual([{ database: 'SALES', schema: 'PUBLIC', table: 'ORDERS', queries: 1, people: 1 }]);
      db.dataConnection.findUnique.mockResolvedValue(connection({ queryHistory: null }));
      expect((await matches('get', '/api/catalog/usage', 200, { query })).data.status).toBe('not_supported');
      await matches('get', '/api/catalog/usage', 400, { query: '?connectionId=x' });
      db.dataConnection.findUnique.mockResolvedValue(null);
      await matches('get', '/api/catalog/usage', 404, { query });
    });
  });

  describe('semantic models', () => {
    it('list', async () => {
      db.semanticModel.findMany.mockResolvedValue([model()]);
      db.semanticModel.count.mockResolvedValue(1);
      expect((await matches('get', '/api/semantic-models', 200)).data.items).toHaveLength(1);
    });

    it('get', async () => {
      db.semanticModel.findUnique.mockResolvedValue(model());
      await matches('get', '/api/semantic-models/{id}', 200, { params: { id: ID } });
    });

    it('a new one from a file: dry run, created, name taken and no connection', async () => {
      const path = '/api/semantic-models/import';
      const field = { name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } };
      const document = { semantic_model: [{ name: 'ventas', datasets: [{ name: 'orders', source: 'old.public.orders', fields: [field] }] }] };
      const body = { name: 'Ventas', document, sourceMap: { old: { connectionId: ID, database: 'sales' } } };
      db.semanticModel.findMany.mockResolvedValue([]);
      db.dataConnection.findMany.mockResolvedValue([connection({ lastTestResult: true })]);
      const listTables = jest.spyOn(context.module.get(DiscoveryService, { strict: false }), 'listTables').mockResolvedValue({ data: [] });

      const dry = (await matches('post', path, 200, { body: { ...body, dryRun: true } })).data;
      expect(dry).toMatchObject({ valid: true, semanticModel: null, databasesChanged: [{ from: 'old', to: 'sales', datasets: 1 }] });
      expect(dry.sources.missing).toHaveLength(1);
      expect(db.semanticModel.create).not.toHaveBeenCalled();

      db.$transaction.mockImplementation((write: any) => write(db));
      db.semanticModel.create.mockResolvedValue({ id: OTHER, name: 'Ventas', modelVersion: 1 });
      db.semanticModel.findUnique.mockResolvedValue({ model: body.document, modelVersion: 1 });
      db.semanticModelElement.findMany.mockResolvedValue([]);
      expect((await matches('post', path, 201, { body })).data.semanticModel.id).toBe(OTHER);

      expect((await matches('post', path, 422, { body: { ...body, sourceMap: {}, dryRun: true } })).code).toBe('IMPORT_SOURCE_UNMAPPED');
      await matches('post', path, 400, { body: { ...body, sourceMap: { ...body.sourceMap, OLD: { connectionId: OTHER, database: null } } } });
      db.semanticModel.findMany.mockResolvedValue([{ name: ' ventas ' }]);
      expect((await matches('post', path, 409, { body: { ...body, dryRun: true } })).code).toBe('SEMANTIC_MODEL_NAME_TAKEN');
      listTables.mockRestore();
    });

    it('an import of a file into a model, with what it takes from an ontology', async () => {
      const column = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
      const dataset = (name: string) => ({ name, source: `sales.public.${name}`, fields: [column('id')] });
      const document = (datasets: string[]) => ({ version: '0.1.1', semantic_model: [{ name: 'ventas', datasets: datasets.map(dataset) }] });
      db.semanticModel.findUnique.mockResolvedValue({ ...model(), model: document(['orders', 'refunds']), modelVersion: 1 });
      db.semanticModelElement.findMany.mockResolvedValue([]);
      db.ontology.findMany.mockResolvedValue([
        {
          id: OTHER,
          name: 'Sales',
          sourceModelHash: 'built from another',
          sourceModelVersion: 1,
          concepts: [{ id: OTHER, name: 'Refund', mapping: { objectMappings: [{ expression: 'refunds.id' }], linkMappings: [] } }],
          verifiedQueries: [],
        },
      ]);
      db.ontologyConcept.findMany.mockResolvedValue([{ ontologyId: OTHER, name: 'Refund', displayName: 'Refund', ontology: { name: 'Sales' } }]);
      const listTables = jest.spyOn(context.module.get(DiscoveryService, { strict: false }), 'listTables').mockResolvedValue({ data: [] });

      const { data } = await matches('post', '/api/semantic-models/{id}/import', 200, {
        params: { id: ID },
        body: { document: document(['orders']), mode: 'replace', dryRun: true },
      });
      expect(data.impact.concepts).toEqual([expect.objectContaining({ name: 'Refund', reason: 'table_removed', table: 'refunds' })]);
      expect(data.impact.ontologiesToRebuild).toEqual([{ id: OTHER, name: 'Sales' }]);
      listTables.mockRestore();
    });

    it('elements with where they come from: list and one, of every kind of source and of none', async () => {
      const store = createFakePrisma();
      const doc = { version: '0.1.1', semantic_model: [{ name: 'ventas', datasets: [{ name: 'orders', source: 'sales.public.orders', fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }] }] }] };
      await store.semanticModel.create({ data: { id: ID, name: 'ventas', model: doc, modelVersion: 1 } });
      for (const table of ['semanticModel', 'semanticModelElement', 'semanticModelRun'] as const) {
        for (const op of ['findUnique', 'findFirst', 'findMany', 'count', 'create', 'createMany', 'update', 'updateMany', 'groupBy']) {
          if (db[table][op]) db[table][op].mockImplementation((args: any) => store[table][op](args));
        }
      }
      db.$queryRaw.mockImplementation((sql: any, id?: string) => store.$queryRaw(sql, id));
      const base = '/api/semantic-models/{id}/elements';
      // The first read makes the rows; in the database an unset column is null
      await request(context.app.getHttpServer()).get(`/api/semantic-models/${ID}/elements`).set(authHeader(admin.accessToken)).expect(200);
      for (const element of store.elements) element.provenance = null;
      const provenance = [
        { kind: 'note', partId: 'p1', sectionId: 's1' },
        { kind: 'document', partId: 'p2', sectionId: 's2', pageFrom: 1, pageTo: 2 },
        { kind: 'view', viewName: 'public.v_orders' },
        { kind: 'sql_file', partId: 'p3', statements: 2, fingerprints: 1 },
        { kind: 'query_history', statements: 3, fingerprints: 2, lastSeen: '2026-03-02T00:00:00.000Z' },
        { kind: 'catalog' },
        { kind: 'profile' },
      ];
      const stored = store.elements.find((e: any) => e.kind === 'field');
      stored.provenance = provenance;

      const items = (await matches('get', base, 200, { params: { id: ID } })).data.items;
      expect(items.map((i: any) => [i.kind, i.provenance])).toEqual(expect.arrayContaining([['field', provenance], ['dataset', null]]));
      const one = await matches('get', `${base}/{elementId}`, 200, { params: { id: ID, elementId: stored.id } });
      expect(one.data.provenance).toEqual(provenance);
    });

    it('one that is being deleted: list, get, update, delete and continue', async () => {
      const params = { id: ID };
      const deletion = (values = {}) =>
        heldRow('SemanticModelDeletion', {
          semanticModelId: ID,
          status: 'running',
          steps: [
            { key: 'take_out_of_use', state: 'done', done: null, total: null, errorCode: null },
            { key: 'delete_review', state: 'running', done: 3, total: 12, errorCode: null },
            { key: 'delete_runs', state: 'waiting', done: null, total: null, errorCode: null },
            { key: 'delete_model', state: 'waiting', done: null, total: null, errorCode: null },
          ],
          errorCode: null,
          startedByUser: { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null },
          ...values,
        });
      const stopped = deletion({ status: 'stopped', errorCode: 'database_error', stoppedAt: new Date() });
      const deleting = (row = deletion()) => ({ ...model(), status: 'deleting', deletion: row });
      db.semanticModel.findMany.mockResolvedValue([deleting(), deleting(stopped)]);
      db.semanticModel.count.mockResolvedValue(2);
      const { items } = (await matches('get', '/api/semantic-models', 200)).data;
      expect(items.map((item: any) => [item.deletion.status, item.deletion.canRetry])).toEqual([['running', false], ['stopped', true]]);

      db.semanticModel.findUnique.mockResolvedValue(deleting());
      const { data } = await matches('get', '/api/semantic-models/{id}', 200, { params });
      expect(data.deletion).toMatchObject({ kind: 'semantic_model_deletion', stepIndex: 2, startedBy: { name: 'Lucía Herrera' } });
      await matches('patch', '/api/semantic-models/{id}', 409, { params, body: { name: 'New' } });
      await matches('delete', '/api/semantic-models/{id}', 409, { params });

      // The answer of an update reads the model again
      db.semanticModel.findUnique.mockResolvedValue(model());
      db.semanticModel.update.mockResolvedValue({ ...model(), deletion: null });
      await matches('patch', '/api/semantic-models/{id}', 200, { params, body: { name: 'New' } });

      // An update with a document also names the ontologies it leaves out of date
      mockPrismaTransaction();
      mockChangeHistoryTables(db);
      db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
      const next = { version: '0.1.1', semantic_model: [{ name: 'ventas', datasets: [{ name: 'orders', source: 'sales.public.orders', fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }] }] }] };
      db.semanticModel.update.mockResolvedValue({ ...model(), model: next, modelVersion: 2, deletion: null });
      db.semanticModelElement.count.mockResolvedValue(0);
      db.semanticModelElement.findMany.mockResolvedValue([]);
      db.semanticModelElement.createMany.mockResolvedValue({ count: 1 });
      db.ontology.findMany.mockResolvedValue([
        { id: ID, name: 'Ventas', sourceModelHash: 'sha256:old', sourceModelVersion: 1 },
        { id: OTHER, name: 'Zonas', sourceModelHash: 'sha256:old', sourceModelVersion: null },
      ]);
      const updated = (await matches('patch', '/api/semantic-models/{id}', 200, { params, body: { model: next } })).data;
      expect(updated.ontologiesOutOfDate.map((o: any) => o.builtFromVersion)).toEqual([1, null]);

      // The background work finds that it no longer holds the deletion
      db.semanticModelDeletion.updateMany.mockResolvedValue({ count: 0 });
      db.semanticModel.findUnique.mockResolvedValueOnce(model()).mockResolvedValue(deleting());
      db.ontology.findMany.mockResolvedValue([]);
      db.semanticModelRun.findFirst.mockResolvedValue(null);
      expect((await matches('delete', '/api/semantic-models/{id}', 202, { params })).data.status).toBe('deleting');

      db.semanticModelDeletion.findUnique.mockResolvedValue(stopped);
      await matches('post', '/api/semantic-models/{id}/deletion/continue', 409, { params });
      db.semanticModelDeletion.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
      await matches('post', '/api/semantic-models/{id}/deletion/continue', 202, { params });
      db.semanticModelDeletion.findUnique.mockResolvedValue(null);
      await matches('post', '/api/semantic-models/{id}/deletion/continue', 404, { params });
    });

    it('runs of a model', async () => {
      db.semanticModel.findUnique.mockResolvedValue(model());
      db.semanticModelSource.findMany.mockResolvedValue([source()]);
      db.dataConnection.findMany.mockResolvedValue([connection()]);
      // The second is from before a run had steps (#821)
      db.semanticModelRun.findMany.mockResolvedValue([semanticRun(), semanticRun({ status: 'completed', progress: null, startedAt: null })]);
      const { data } = await matches('get', '/api/semantic-models/{id}/runs', 200, { params: { id: ID } });
      expect(data.map((run: any) => run.progress.status)).toEqual(['running', 'completed']);
    });

    it('what it learned from views and SQL files (#1347)', async () => {
      db.semanticModel.findUnique.mockResolvedValue({ id: ID, sources: [{ key: 'warehouse', connectionId: ID }], contextParts: [{ id: OTHER, title: 'ventas.sql' }] });
      const read = (values: object) => prismaRow('SemanticModelEvidenceRead', { semanticModelId: ID, runId: OTHER, status: 'read', failed: { parse_failed: 1 }, claims: {}, ...values });
      db.semanticModelEvidenceRead.findMany.mockResolvedValue([
        read({ sourceKind: 'view', sourceKey: 'warehouse', sourceRef: '', connectionId: ID, status: 'partial', code: 'permission_denied' }),
        read({ sourceKind: 'sql_file', sourceKey: null, sourceRef: OTHER, connectionId: null, code: null }),
      ]);
      db.semanticModelEvidenceClaim.groupBy
        .mockResolvedValueOnce([{ sourceKind: 'view', kind: 'join', sourceKey: 'warehouse', _count: { _all: 2 } }])
        .mockResolvedValueOnce([{ sourceKind: 'sql_file', kind: 'filter', sourceRef: OTHER, _count: { _all: 1 } }]);
      const { data } = await matches('get', '/api/semantic-models/{id}/evidence/summary', 200, { params: { id: ID } });
      expect(data.sources.map((s: any) => [s.sourceKind, s.title, s.claims])).toEqual([['view', null, { join: 2 }], ['sql_file', 'ventas.sql', { filter: 1 }]]);
      db.semanticModel.findUnique.mockResolvedValue(null);
      await matches('get', '/api/semantic-models/{id}/evidence/summary', 404, { params: { id: ID } });
    });

    it('elements to review, in the list and one of them (#1350)', async () => {
      const element = (values: object) => prismaRow('SemanticModelElement', { semanticModelId: ID, runId: OTHER, evidence: {}, provenance: null, proposal: null, reasonCode: null, editedByUser: false, inModel: true, ...values });
      const rows = [
        element({ id: ID, kind: 'relationship', key: 'orders_to_customers', origin: 'model_suggested', checkStatus: 'failed', reasonCode: 'fan_out' }),
        element({ id: OTHER, kind: 'dataset', key: 'orders', provenance: [{ kind: 'view', viewName: 'public.v_orders' }] }),
      ];
      const dataset = { name: 'orders', source: 'sales.public.orders', fields: [] };
      const relationship = { name: 'orders_to_customers', from: 'orders', to: 'orders', from_columns: ['id'], to_columns: ['id'] };
      db.semanticModel.findUnique.mockResolvedValue({ ...model(), model: { semantic_model: [{ datasets: [dataset], relationships: [relationship] }] } });
      db.semanticModelElement.findFirst.mockResolvedValue(rows[0]);
      db.semanticModelElement.findMany.mockResolvedValue(rows);
      db.semanticModelElement.count.mockResolvedValue(2);
      // The ids of the page in order, then the lists of the document
      db.$queryRaw.mockResolvedValueOnce(rows.map(({ id }: any) => ({ id }))).mockResolvedValueOnce([{ datasets: [dataset], relationships: [relationship], metrics: [] }]);
      db.semanticModelEvidenceRead.findMany.mockResolvedValue([{ runId: OTHER, sourceKey: null }]);

      const { data } = await matches('get', '/api/semantic-models/{id}/elements', 200, { params: { id: ID }, query: '?sort=review&source=names_only' });
      expect(data.items.map((i: any) => i.review)).toEqual([
        { rank: 'high', reasons: ['check_failed', 'fan_out', 'model_suggested', 'names_only'], uses: 0 },
        { rank: 'low', reasons: [], uses: 1 },
      ]);
      const one = await matches('get', '/api/semantic-models/{id}/elements/{elementId}', 200, { params: { id: ID, elementId: ID } });
      expect(one.data.review).toEqual(data.items[0].review);
      // Without statements read, its use is not known
      db.semanticModelEvidenceRead.findMany.mockResolvedValue([]);
      const unknown = await matches('get', '/api/semantic-models/{id}/elements/{elementId}', 200, { params: { id: ID, elementId: ID } });
      expect(unknown.data.review.uses).toBeNull();
      for (const query of ['?sort=risk', '?source=names']) await matches('get', '/api/semantic-models/{id}/elements', 400, { params: { id: ID }, query });
    });

    it('synonym suggestion jobs', async () => {
      const suggestion = { text: 'purchase date', kind: 'creative', reason: 'Common term', conflict: { kind: 'field', name: 'orders.bought_on', matchedOn: 'label' } };
      const result = {
        items: [{ elementId: ID, dataset: 'orders', field: 'order_date', suggestions: [suggestion] }],
        skipped: [{ elementId: OTHER, dataset: 'orders', field: 'status', reason: 'llm_timeout' }, { dataset: 'unknown', reason: 'dataset_not_found' }],
        contextUsed: 'model',
        traceIds: [ID, null],
        truncated: false,
        batches: 2,
        fieldCount: 2,
      };
      const job = (values = {}) =>
        heldRow('SemanticModelSuggestionJob', {
          id: ID,
          semanticModelId: ID,
          userId: admin.id,
          status: 'running',
          steps: [{ key: 'ask_model', state: 'running', done: 1, total: 2, errorCode: null }],
          counts: { mode: 'grounded' },
          result,
          user: { id: admin.id, displayName: 'Lucía Herrera', providerDisplayName: null },
          ...values,
        });
      const params = { id: ID, jobId: ID };
      db.semanticModelSuggestionJob.findUnique.mockResolvedValue({ result });

      db.semanticModelSuggestionJob.findFirst.mockResolvedValue(job());
      expect((await matches('get', '/api/semantic-models/{id}/suggestions/synonyms/latest', 200, { params: { id: ID } })).data.result).toBeNull();
      db.semanticModelSuggestionJob.updateMany.mockResolvedValue({ count: 1 });
      const stopping = await matches('post', '/api/semantic-models/{id}/suggestions/synonyms/{jobId}/cancel', 202, { params });
      expect(stopping.data.progress).toMatchObject({ canCancel: false, startedBy: { id: admin.id, name: 'Lucía Herrera' } });

      db.semanticModelSuggestionJob.findFirst.mockResolvedValue(job({ status: 'completed', finishedAt: new Date() }));
      expect((await matches('get', '/api/semantic-models/{id}/suggestions/synonyms/{jobId}', 200, { params })).data.result).toEqual(result);
    });

    it('Excel workbook export and its jobs (#1261)', async () => {
      const job = (values = {}) =>
        heldRow('ExcelJob', {
          id: ID,
          kind: 'export',
          status: 'completed',
          semanticModelId: ID,
          ontologyId: null,
          newModelName: null,
          userId: admin.id,
          steps: [{ key: 'write_workbook', state: 'done', done: null, total: null, errorCode: null }],
          counts: { fileBytes: 3 },
          fileVersion: 2,
          finishedAt: new Date(),
          cancelRequestedAt: null,
          user: { id: admin.id, displayName: 'Lucía Herrera', providerDisplayName: null },
          ...values,
        });
      const params = { id: ID, jobId: ID };
      db.excelJobContent.findUnique.mockResolvedValue({ report: null, fileName: 'sales.xlsx', file: Buffer.from('abc') });
      db.excelJob.findFirst.mockResolvedValue(job());

      expect((await matches('get', '/api/semantic-models/{id}/excel/jobs/{jobId}', 200, { params })).data.file).toMatchObject({ name: 'sales.xlsx', size: 3, version: 2 });
      await matches('get', '/api/semantic-models/{id}/excel/jobs/latest', 200, { params: { id: ID }, query: '?kind=export' });

      db.excelJob.findFirst.mockResolvedValue(job({ status: 'running', finishedAt: null }));
      db.excelJob.updateMany.mockResolvedValue({ count: 1 });
      db.excelJob.findUniqueOrThrow.mockResolvedValue({ steps: [] });
      mockPrismaTransaction();
      await matches('post', '/api/semantic-models/{id}/excel/jobs/{jobId}/cancel', 202, { params });

      // The job itself runs on after the 202; its work is covered by the PostgreSQL spec
      db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
      db.semanticModel.findUnique.mockResolvedValue({ status: 'ready', model: { semantic_model: [] } });
      db.excelJob.findMany.mockResolvedValue([]);
      db.excelJob.create.mockResolvedValue(job({ status: 'running', finishedAt: null }));
      await matches('post', '/api/semantic-models/{id}/excel/export', 202, { params: { id: ID } });
    });

    it('context files and the context that lists them (#1337)', async () => {
      const facts = {
        fileName: 'manual.pdf', mime: 'application/pdf', bytes: 2048, sha256: 'a'.repeat(64),
        readStatus: 'partial', readCode: null, pages: 3, pagesWithoutText: 1, chars: 11, pageStarts: [0, 6, 6],
      };
      const unread = { ...facts, readStatus: 'unreadable', readCode: 'NO_TEXT', pagesWithoutText: null, chars: 0, pageStarts: null, pages: 96 };
      const fileJob = (values = {}) =>
        heldRow('SemanticModelContextFileJob', {
          id: ID, semanticModelId: ID, partId: OTHER, userId: admin.id, staged: true, status: 'completed',
          steps: [step('read_file', 'done', 3, 3), step('save_text', 'done'), step('split_sections', 'done')], counts: { pages: 3 }, finishedAt: new Date(), cancelRequestedAt: null, ...values,
        });
      const part = (values = {}) => prismaRow('SemanticModelContextPart', { id: OTHER, semanticModelId: null, stagedModelId: ID, kind: 'file', isSql: false, title: 'manual.pdf', text: 'Hola mundo.', stagedAt: new Date(), ...facts, fileJobs: [fileJob()], ...values });
      const saved = { semanticModelId: ID, stagedModelId: null, stagedAt: null };
      const params = { id: ID, fileId: OTHER };
      const path = '/api/semantic-models/{id}/context/files';

      db.semanticModelContextPart.findFirst.mockResolvedValue(part());
      db.semanticModelContextPart.findUnique.mockResolvedValue(part());
      expect((await matches('get', `${path}/{fileId}`, 200, { params })).data).toMatchObject({ words: 2, pages: 3, staged: true });
      db.semanticModelContextPart.findFirst.mockResolvedValue(part({ ...unread, text: '', fileJobs: [] }));
      expect((await matches('get', `${path}/{fileId}`, 200, { params })).data).toMatchObject({ words: null, pages: 96, jobId: null, progress: null });

      db.semanticModel.findUnique.mockResolvedValue({
        id: ID, status: 'ready', modelVersion: 2, generationContext: 'Hola mundo.', generationContextCreatedBy: null,
        generationContextUpdatedBy: null, generationContextUpdatedAt: new Date(),
        contextParts: [part({ ...saved, addedBy: null }), part({ ...saved, id: ID, title: 'scan.pdf', addedBy: null, ...unread, text: '' })],
      });
      db.semanticModelContextSection.groupBy.mockResolvedValue([
        { partId: OTHER, scope: 'general', _count: { _all: 1 } },
        { partId: OTHER, scope: 'targeted', _count: { _all: 2 } },
      ]);
      const listed = (await matches('get', '/api/semantic-models/{id}/context', 200, { params: { id: ID } })).data.parts;
      expect(listed.map((p: any) => [p.words, p.pages])).toEqual([[2, 3], [null, 96]]);
      expect(listed.map((p: any) => p.sections)).toEqual([{ total: 3, general: 1, targeted: 2 }, { total: 0, general: 0, targeted: 0 }]);

      // One section of it, which the provenance of an element names (#1348)
      const section = { params: { id: ID, sectionId: OTHER } };
      db.semanticModel.count.mockResolvedValue(1);
      db.semanticModelContextPart.findMany.mockResolvedValue([]);
      db.semanticModelContextSection.findFirst.mockResolvedValue({ id: OTHER, heading: null, pageFrom: 1, pageTo: 2, text: 'Hola mundo.', part: { id: ID, title: 'manual.pdf', fileName: 'manual.pdf', kind: 'file', isSql: false } });
      expect((await matches('get', '/api/semantic-models/{id}/context/sections/{sectionId}', 200, section)).data).toEqual({
        id: OTHER, partId: ID, title: 'manual.pdf', fileName: 'manual.pdf', kind: 'file', heading: null, pageFrom: 1, pageTo: 2, text: 'Hola mundo.',
      });
      db.semanticModelContextSection.findFirst.mockResolvedValue(null);
      expect((await matches('get', '/api/semantic-models/{id}/context/sections/{sectionId}', 404, section)).code).toBe('CONTEXT_SECTION_NOT_FOUND');

      mockPrismaTransaction();
      db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
      db.semanticModelContextPart.findFirst.mockResolvedValue(part());
      db.semanticModelContextPart.deleteMany.mockResolvedValue({ count: 1 });
      await matches('delete', `${path}/{fileId}`, 204, { params });

      // The file is read after the 202; the PostgreSQL spec covers that
      const documents = context.module.get(DocumentProcess, { strict: false });
      const reading = jest.spyOn(documents, 'read').mockResolvedValue({ text: 'x', pages: null, pageStarts: null, pagesWithoutText: null });
      db.semanticModelContextPart.count.mockResolvedValue(0);
      db.semanticModelContextPart.findFirst.mockResolvedValue(null);
      db.semanticModelContextPart.create.mockResolvedValue({ id: OTHER });
      db.semanticModelContextPart.updateMany.mockResolvedValue({ count: 1 });
      db.semanticModelContextFileJob.create.mockResolvedValue(fileJob({ status: 'running', steps: [step('read_file', 'running'), step('save_text', 'pending'), step('split_sections', 'pending')], finishedAt: null }));
      db.semanticModelContextFileJob.updateMany.mockResolvedValue({ count: 1 });
      const response = await request(context.app.getHttpServer())
        .post(`/api/semantic-models/${ID}/context/files?staged=true`)
        .set(authHeader(admin.accessToken))
        .attach('file', Buffer.from('x'), 'notas.md');
      expect(response.status).toBe(202);
      expect(schemas.problems('post', path, 202, response.body)).toEqual([]);
      await new Promise((resolve) => setImmediate(resolve));
      reading.mockRestore();
    });

    it('what a changed context touches (#1341)', async () => {
      db.semanticModel.findUnique.mockResolvedValue({ id: ID, status: 'ready', modelVersion: 2, generationContext: null, contextParts: [], model: salesDocument() });
      db.semanticModelSource.findMany.mockResolvedValue([source()]);
      db.dataConnection.findMany.mockResolvedValue([]);
      const path = '/api/semantic-models/{id}/context/impact';
      const params = { id: ID };
      const body = { parts: [{ kind: 'text', title: '', text: 'A year starts in July.' }, { kind: 'file', title: 'rules.md', text: '## Refunds\n\nThey are excluded.' }] };
      const { data } = await matches('post', path, 200, { params, body });
      expect(data).toMatchObject({ everything: true, unchanged: false, changes: [{ kind: 'note_added', partId: null }, { kind: 'file_added', partId: null }] });
      expect(data.datasets.length).toBeGreaterThan(0);
      expect(data.metrics.length).toBeGreaterThan(0);
      await matches('post', path, 400, { params, body: { context: 'x' } });
      db.semanticModel.findUnique.mockResolvedValue(null);
      await matches('post', path, 404, { params, body });
    });

    it('Excel workbook check and import (#1262)', async () => {
      const report = { kind: 'semantic_model', mode: 'merge', valid: true, outdated: null };
      const job = (values = {}) =>
        heldRow('ExcelJob', {
          id: ID,
          kind: 'check',
          status: 'completed',
          semanticModelId: ID,
          ontologyId: null,
          newModelName: null,
          userId: admin.id,
          mode: 'merge',
          subjectVersion: 1,
          steps: [{ key: 'compare', state: 'done', done: null, total: null, errorCode: null }],
          counts: { changes: 0 },
          fileVersion: 1,
          finishedAt: new Date(),
          cancelRequestedAt: null,
          user: { id: admin.id, displayName: 'Lucía Herrera', providerDisplayName: null },
          ...values,
        });
      db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
      db.semanticModel.findUnique.mockResolvedValue({ status: 'ready', modelVersion: 1 });
      db.excelJobContent.findUnique.mockResolvedValue({ report, fileName: 'sales.xlsx', file: Buffer.from('PK') });
      db.excelJob.findFirst.mockResolvedValue(job());
      db.excelJob.findUnique.mockResolvedValue(job());
      db.excelJob.findUniqueOrThrow.mockResolvedValue(job());
      db.excelJob.findMany.mockResolvedValue([]);
      db.excelJob.create.mockResolvedValue(job({ kind: 'import', status: 'running', finishedAt: null }));
      mockPrismaTransaction();

      const read = await matches('get', '/api/semantic-models/{id}/excel/jobs/{jobId}', 200, { params: { id: ID, jobId: ID } });
      expect(read.data.report).toEqual(report);
      await matches('post', '/api/semantic-models/{id}/excel/import', 202, { params: { id: ID }, body: { checkJobId: ID } });
      // The upload itself is covered by the PostgreSQL spec: this client sends JSON
      await matches('post', '/api/semantic-models/{id}/excel/check', 400, { params: { id: ID }, body: {} });
    });

    it('a new model from a workbook (#1263)', async () => {
      const report = { kind: 'semantic_model', mode: 'merge', valid: true, outdated: null, choices: { name: 'From Excel' } };
      const job = (values = {}) =>
        heldRow('ExcelJob', {
          id: ID,
          kind: 'check',
          status: 'completed',
          semanticModelId: null,
          ontologyId: null,
          newModelName: 'From Excel',
          userId: admin.id,
          steps: [{ key: 'compare', state: 'done', done: null, total: null, errorCode: null }],
          counts: { newModel: true },
          fileVersion: null,
          finishedAt: new Date(),
          cancelRequestedAt: null,
          user: { id: admin.id, displayName: 'Lucía Herrera', providerDisplayName: null },
          ...values,
        });
      db.semanticModel.findMany.mockResolvedValue([]);
      db.excelJobContent.findUnique.mockResolvedValue({ report, fileName: 'sales.xlsx', file: Buffer.from('PK') });
      db.excelJob.findFirst.mockResolvedValue(job());
      db.excelJob.findUnique.mockResolvedValue(job());
      db.excelJob.findUniqueOrThrow.mockResolvedValue(job());
      db.excelJob.findMany.mockResolvedValue([]);
      db.excelJob.create.mockResolvedValue(job({ kind: 'import', status: 'running', finishedAt: null }));
      mockPrismaTransaction();

      expect((await matches('get', '/api/semantic-models/excel/jobs/{jobId}', 200, { params: { jobId: ID } })).data.report).toEqual(report);
      await matches('get', '/api/semantic-models/excel/jobs/latest', 200, { query: '?kind=check' });
      await matches('post', '/api/semantic-models/excel/import', 202, { body: { checkJobId: ID } });
      // The upload itself is covered by the PostgreSQL spec: this client sends JSON
      await matches('post', '/api/semantic-models/excel/check', 400, { body: {} });

      db.excelJob.findFirst.mockResolvedValue(job({ status: 'running', finishedAt: null }));
      db.excelJob.updateMany.mockResolvedValue({ count: 1 });
      db.excelJob.findUniqueOrThrow.mockResolvedValue({ steps: [] });
      await matches('post', '/api/semantic-models/excel/jobs/{jobId}/cancel', 202, { params: { jobId: ID } });
    });

    it('unknown model', async () => {
      db.semanticModel.findUnique.mockResolvedValue(null);
      await matches('get', '/api/semantic-models/{id}', 404, { params: { id: OTHER } });
    });
  });

  describe('drafts of new semantic models (#1340)', () => {
    const DRAFTS = '/api/semantic-models/drafts';
    const at = new Date('2026-12-01T10:00:00Z');
    const table = { connectionId: ID, database: 'sales', schema: 'public', table: 'orders' };
    const facts = {
      fileName: 'manual.pdf', mime: 'application/pdf', bytes: 2048, sha256: 'a'.repeat(64),
      readStatus: 'partial', readCode: null, pages: 3, pagesWithoutText: 1, chars: 11, pageStarts: [0, 6, 6],
    };
    const unread = { ...facts, readStatus: 'unreadable', readCode: 'NO_TEXT', pagesWithoutText: null, chars: 0, pageStarts: null };
    const rows = () => [
      prismaRow('SemanticModelContextPart', { id: ID, draftId: ID, semanticModelId: null, stagedModelId: null, position: 0, kind: 'file', isSql: false, title: 'manual.pdf', text: 'Hola mundo.', stagedAt: null, addedById: null, ...facts, fileJobs: [] }),
      prismaRow('SemanticModelContextPart', { id: OTHER, draftId: ID, semanticModelId: null, stagedModelId: null, position: 1, kind: 'file', isSql: false, title: 'scan.pdf', text: '', stagedAt: null, addedById: null, ...unread, fileJobs: [] }),
    ];
    // Without the owner: the service asks the database for the columns it sends
    const draft = (values = {}) => {
      const { ownerId: _owner, ...row } = prismaRow('SemanticModelDraft', { id: ID, name: 'Sales', description: '', step: 'tables', connectionIds: [ID], selection: [table], createdAt: at, updatedAt: at, ...values }) as Record<string, unknown>;
      return row;
    };

    beforeEach(() => {
      mockPrismaTransaction();
      db.$queryRaw.mockResolvedValue([{ updatedAt: at }]);
    });

    it('list, create, read, change and delete', async () => {
      db.semanticModelDraft.findMany.mockResolvedValue([draft({ contextParts: [{ kind: 'text' }, { kind: 'file' }] })]);
      expect((await matches('get', DRAFTS, 200)).data.items).toEqual([expect.objectContaining({ tables: 1, contextParts: 2, files: 1 })]);
      db.semanticModelDraft.findMany.mockResolvedValue([]);
      db.semanticModelDraft.create.mockResolvedValue(draft());
      await matches('post', DRAFTS, 201, { body: { name: 'Sales' } });
      db.semanticModelDraft.findFirst.mockResolvedValue(draft());
      await matches('get', `${DRAFTS}/{id}`, 200, { params: { id: ID } });
      db.semanticModelDraft.findUniqueOrThrow.mockResolvedValue(draft());
      db.semanticModelDraft.update.mockResolvedValue(draft({ name: 'Orders' }));
      await matches('patch', `${DRAFTS}/{id}`, 200, { params: { id: ID }, body: { name: 'Orders' } });
      db.semanticModelContextFileJob.findMany.mockResolvedValue([]);
      await matches('delete', `${DRAFTS}/{id}`, 204, { params: { id: ID } });
    });

    it('its context, with a file that was read and one that could not be', async () => {
      db.semanticModelDraft.findFirst.mockResolvedValue(draft({ contextParts: rows() }));
      db.semanticModelContextSection.groupBy.mockResolvedValue([{ partId: ID, scope: 'general', _count: { _all: 2 } }]);
      const body = await matches('get', `${DRAFTS}/{id}/context`, 200, { params: { id: ID } });
      expect(body.data.parts.map((p: any) => [p.readStatus, p.readCode])).toEqual([['partial', null], ['unreadable', 'NO_TEXT']]);
      expect(body.data.parts.map((p: any) => p.sections)).toEqual([{ total: 2, general: 2, targeted: 0 }, { total: 0, general: 0, targeted: 0 }]);
      db.semanticModelContextPart.findMany.mockResolvedValue(rows());
      db.semanticModelContextPart.updateMany.mockResolvedValue({ count: 1 });
      db.semanticModelContextPart.deleteMany.mockResolvedValue({ count: 0 });
      db.semanticModelDraft.update.mockResolvedValue(draft());
      await matches('put', `${DRAFTS}/{id}/context`, 200, { params: { id: ID }, body: { parts: [{ id: ID }, { id: OTHER }] } });
    });

    it('how a table was added, and the tables that the context names (#1343)', async () => {
      const selection = [{ ...table, via: 'search', q: 'ord' }, { ...table, table: 'customers', via: 'documents' }];
      db.semanticModelDraft.findFirst.mockResolvedValue(draft({ selection }));
      expect((await matches('get', `${DRAFTS}/{id}`, 200, { params: { id: ID } })).data.selection).toEqual(selection);

      db.semanticModelContextPart.findMany.mockResolvedValue([{ id: ID, sectionsSplitterVersion: SECTIONS_SPLITTER_VERSION }]);
      db.semanticModelContextSection.findMany.mockResolvedValue([{ heading: null, text: 'The orders table', position: 0 }]);
      const named = jest.spyOn(context.module.get(CatalogService, { strict: false }), 'tablesNamed').mockResolvedValue({
        tables: [{ connectionId: ID, connectionName: 'Sales', dbType: 'postgresql', database: 'sales', schema: 'public', name: 'orders', type: 'table' }],
        partial: [{ connectionId: OTHER, reason: 'timeout' }],
      });
      const page = (await matches('get', `${DRAFTS}/{id}/tables-in-documents`, 200, { params: { id: ID } })).data;
      expect(page).toMatchObject({ total: 1, partial: [{ connectionId: OTHER, reason: 'timeout' }], items: [{ table: 'orders', sections: 1 }] });
      await matches('get', `${DRAFTS}/{id}/tables-in-documents`, 400, { params: { id: ID }, query: '?pageSize=101' });
      db.semanticModelDraft.findFirst.mockResolvedValue(null);
      expect((await matches('get', `${DRAFTS}/{id}/tables-in-documents`, 404, { params: { id: OTHER } })).code).toBe('DRAFT_NOT_FOUND');
      named.mockRestore();
    });

    it('its files: upload, how the reading went, and removal', async () => {
      const job = (values = {}) =>
        heldRow('SemanticModelContextFileJob', {
          id: ID, semanticModelId: null, draftId: ID, partId: OTHER, userId: admin.id, staged: false, status: 'completed',
          steps: [step('read_file', 'done', 3, 3), step('save_text', 'done'), step('split_sections', 'done')], counts: { pages: 3 }, finishedAt: new Date(), cancelRequestedAt: null, ...values,
        });
      const part = () => ({ ...rows()[0], id: OTHER, fileJobs: [job()] });
      const path = `${DRAFTS}/{id}/context/files`;
      const params = { id: ID, fileId: OTHER };
      db.semanticModelDraft.findFirst.mockResolvedValue(draft());
      db.semanticModelContextPart.findFirst.mockResolvedValue(part());
      db.semanticModelContextPart.findUnique.mockResolvedValue(part());
      expect((await matches('get', `${path}/{fileId}`, 200, { params })).data).toMatchObject({ pages: 3, staged: false });
      db.semanticModelContextPart.deleteMany.mockResolvedValue({ count: 1 });
      db.semanticModelDraft.update.mockResolvedValue(draft());
      await matches('delete', `${path}/{fileId}`, 204, { params });

      const documents = context.module.get(DocumentProcess, { strict: false });
      const reading = jest.spyOn(documents, 'read').mockResolvedValue({ text: 'x', pages: null, pageStarts: null, pagesWithoutText: null });
      db.semanticModelContextPart.count.mockResolvedValue(0);
      db.semanticModelContextPart.findFirst.mockResolvedValue(null);
      db.semanticModelContextPart.aggregate.mockResolvedValue({ _max: { position: 1 } });
      db.semanticModelContextPart.create.mockResolvedValue({ id: OTHER });
      db.semanticModelContextPart.updateMany.mockResolvedValue({ count: 1 });
      db.semanticModelContextFileJob.create.mockResolvedValue(job({ status: 'running', steps: [step('read_file', 'running'), step('save_text', 'pending'), step('split_sections', 'pending')], finishedAt: null }));
      db.semanticModelContextFileJob.updateMany.mockResolvedValue({ count: 1 });
      const response = await request(context.app.getHttpServer())
        .post(`/api/semantic-models/drafts/${ID}/context/files`)
        .set(authHeader(admin.accessToken))
        .attach('file', Buffer.from('x'), 'notes.md');
      expect(response.status).toBe(202);
      expect(schemas.problems('post', path, 202, response.body)).toEqual([]);
      await new Promise((resolve) => setImmediate(resolve));
      reading.mockRestore();
    });

    it('a run with its parts as rows, and an older one with them in its column', async () => {
      db.semanticModelSource.findMany.mockResolvedValue([source()]);
      db.dataConnection.findMany.mockResolvedValue([connection()]);
      db.semanticModelRun.findUnique.mockResolvedValue(semanticRun({ semanticModelId: null, plan: null, contextParts: null }));
      db.semanticModelContextPart.findMany.mockResolvedValue(rows());
      const read = (await matches('get', '/api/semantic-models/runs/{runId}', 200, { params: { runId: ID } })).data;
      expect(read.contextParts.map((p: any) => [p.id, p.readStatus])).toEqual([[ID, 'partial'], [OTHER, 'unreadable']]);

      db.semanticModelContextPart.findMany.mockResolvedValue([]);
      db.semanticModelRun.findUnique.mockResolvedValue(
        semanticRun({ semanticModelId: null, plan: null, contextParts: [{ kind: 'text', title: '', text: 'older' }] }),
      );
      const older = (await matches('get', '/api/semantic-models/runs/{runId}', 200, { params: { runId: ID } })).data;
      expect(older.contextParts).toEqual([expect.objectContaining({ id: null, text: 'older' })]);
    });
  });

  describe('change history', () => {
    const person = { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null, email: 'lucia.herrera@example.test' };
    const pin = { pinName: 'Before the audit', pinnedAt: new Date(), pinnedByUser: person };

    beforeEach(() => mockPrismaTransaction());

    /** Every route of a layer: the list and its people, a version, a comparison, and one element three ways. */
    async function everyRoute(base: string, version: number, lineageId: string, byName: [path: string, params: Record<string, string>]) {
      const params = { id: ID };
      const list = (await matches('get', base, 200, { params, query: '?type=edit&q=a' })).data;
      expect(list.items[0]).toMatchObject({ version, actor: { id: OTHER, displayName: 'Lucía Herrera' }, pin: { name: 'Before the audit' }, current: true });
      expect((await matches('get', `${base}/authors`, 200, { params })).data.items.length).toBeGreaterThan(0);
      const detail = (await matches('get', `${base}/{version}`, 200, { params: { ...params, version: String(version) } })).data;
      expect(detail.items.length).toBeGreaterThan(0);
      const compared = (await matches('get', `${base}/compare`, 200, { params, query: `?from=1&to=${version}` })).data;
      expect(compared.items.length).toBeGreaterThan(0);
      const timeline = (await matches('get', `${base}/elements/{lineageId}`, 200, { params: { ...params, lineageId } })).data;
      expect(timeline.items.map((e: any) => e.change)).toContain('unchanged');
      expect((await matches('get', byName[0], 200, { params: byName[1] })).data).toEqual(timeline);

      const pinPath = `${base}/{version}/pin`;
      const at = { params: { ...params, version: '1' } };
      db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
      const pinned = (await matches('put', pinPath, 200, { ...at, body: { name: 'Audit 2026' } })).data;
      expect(pinned).toMatchObject({ version: 1, pin: { name: 'Audit 2026', by: { displayName: 'Lucía Herrera' } } });
      expect((await matches('put', pinPath, 422, { ...at, body: { name: '' } })).code).toBe('PIN_NAME_INVALID');
      await matches('delete', pinPath, 204, at);
      expect((await matches('delete', pinPath, 404, { params: { ...params, version: '99' } })).code).toBe('HISTORY_VERSION_NOT_FOUND');

      await matches('get', base, 400, { params, query: '?type=nothing' });
      expect((await matches('get', `${base}/{version}`, 404, { params: { ...params, version: '99' } })).code).toBe('HISTORY_VERSION_NOT_FOUND');
      expect((await matches('get', `${base}/elements/{lineageId}`, 404, { params: { ...params, lineageId: OTHER } })).code).toBe('HISTORY_ELEMENT_NOT_FOUND');
      expect(JSON.stringify([list, detail, compared, timeline, pinned])).not.toContain('lucia.herrera@');
    }

    it('of a semantic model', async () => {
      const document = salesDocument();
      const stored = { document, rows: rowsFor(document), parts: [{ id: OTHER, kind: 'text', title: 'Rules', text: 'Net of refunds' } as any] };
      const before = read(stored);
      const next = copy(stored) as typeof stored;
      next.document.semantic_model[0].metrics.find((m: any) => m.name === 'net_revenue').description = 'Without refunds';
      next.parts[0].text = 'Gross';
      next.document.semantic_model[0].description = 'Sales of every shop';
      next.rows.find((r) => r.key === 'orders_customers')!.checkStatus = 'passed';
      db.semanticModel.findUnique.mockResolvedValue({ ...model(), model: next.document, modelVersion: 2 });
      db.semanticModelElement.findMany.mockResolvedValue(next.rows);
      db.ontology.findMany.mockResolvedValue([]);
      db.$queryRaw.mockResolvedValue([]);
      const tables = historyTables(db, { semanticModelId: ID });
      const after = read(next, before);
      await tables.record(before, null, {}, { actorUser: person });
      await tables.record(after, before, { action: 'regenerated', regenerationScope: 'context_change' }, { actorUser: person, ...pin });

      const metric = itemByKey(after, 'metric', 'net_revenue');
      await everyRoute('/api/semantic-models/{id}/history', 2, metric.lineageId, [
        '/api/semantic-models/{id}/elements/{elementId}/history',
        { id: ID, elementId: metric.elementId! },
      ]);

      // #1341: the counts of a context change and the kind of run, in the list, the version and a comparison
      const contextChange = { notesAdded: 0, notesChanged: 1, notesRemoved: 0, filesAdded: 0, filesReplaced: 0, filesRemoved: 0 };
      const history = '/api/semantic-models/{id}/history';
      expect((await matches('get', history, 200, { params: { id: ID } })).data.items[0]).toMatchObject({ contextChange, regenerationScope: 'context_change' });
      expect((await matches('get', `${history}/{version}`, 200, { params: { id: ID, version: '2' } })).data).toMatchObject({ contextChange, regenerationScope: 'context_change' });
      expect((await matches('get', `${history}/compare`, 200, { params: { id: ID }, query: '?from=1&to=2' })).data).toMatchObject({ contextChange });

      // A restore of the model's own properties runs no check, so a dry run and a refusal need no data source
      db.semanticModelElement.count.mockResolvedValue(next.rows.length);
      db.semanticModel.findUniqueOrThrow.mockResolvedValue(model());
      mockPrismaTransaction();
      const restore = '/api/semantic-models/{id}/history/{version}/elements/{lineageId}/restore';
      const root = { id: ID, version: '1', lineageId: itemByKey(before, 'model', 'model').lineageId };
      const { data } = await matches('post', restore, 200, { params: root, body: { dryRun: true } });
      // The sample holds what no model may (a dataset without fields), so it says what would change and that it is refused
      expect(data).toMatchObject({ canRestore: false, refusals: [{ code: 'RESTORE_INVALID' }], fromVersion: 1, nextVersion: 3, changesTotal: 1, impact: { check: null } });
      expect(data.changes).toMatchObject([{ kind: 'model', lineageId: root.lineageId, parentLineageId: null, change: 'changed', previousKey: null, fields: ['description'] }]);
      expect((await matches('post', restore, 200, { params: { ...root, version: '2' }, body: { dryRun: true } })).data).toMatchObject({
        canRestore: false,
        refusals: [{ code: 'RESTORE_NOTHING_TO_CHANGE' }],
        fromVersion: 2,
        nextVersion: 3,
        changes: [],
        changesTotal: 0,
      });
      await matches('post', restore, 428, { params: root, body: {} });
      await matches('post', restore, 404, { params: { ...root, version: '99' }, body: { dryRun: true } });
      await matches('post', restore, 400, { params: root, body: { reason: 'x'.repeat(501) } });

      // The whole model: the sample document is not valid on purpose, so its dry run is refused, with all the rest
      const whole = '/api/semantic-models/{id}/history/{version}/restore';
      db.semanticModelRun.findFirst.mockResolvedValue(null);
      db.user.findMany.mockResolvedValue([]);
      const params = { id: ID, version: '1' };
      expect((await matches('post', whole, 200, { params, body: { dryRun: true } })).data).toMatchObject({
        canRestore: false,
        refusals: [{ code: 'RESTORE_INVALID' }],
        nextVersion: 3,
        undone: [{ version: 2 }],
        counts: { metric: { changedBack: 1 }, relationship: { changedBack: 1 } },
      });
      await matches('post', whole, 428, { params, body: {} });
      await matches('post', whole, 404, { params: { id: ID, version: '99' }, body: { dryRun: true } });
      await matches('post', whole, 400, { params, body: { reason: 'x'.repeat(501) } });
    });

    it('how much is stored', async () => {
      const stats = { versions: 1284, semanticModels: 6, ontologies: 4, bytes: 48_234_496, pinnedVersions: 9 };
      db.$queryRaw.mockResolvedValue([stats]);
      expect((await matches('get', '/api/change-history/stats', 200)).data).toEqual(stats);
    });

    it('of a business layer', async () => {
      const CLIENT = '123e4567-e89b-42d3-a456-426614174111';
      const state = (description: string): HistoryState => ({
        items: new Map([
          [ID, { kind: 'root', key: 'root', parentLineageId: null, elementId: ID, side: { fragment: { name: 'Sales' }, row: null } }],
          [CLIENT, { kind: 'concept', key: 'Client', parentLineageId: null, elementId: CLIENT, side: { fragment: { name: 'Client', description }, row: null } }],
        ]),
        order: { concepts: [CLIENT] },
      });
      db.ontology.findUnique.mockResolvedValue({ ...ontology(), businessModel: { version: 2 } });
      db.ontologyConcept.findFirst.mockResolvedValue({ id: CLIENT });
      db.ontologyConcept.findMany.mockResolvedValue([]);
      db.$queryRaw.mockResolvedValue([]);
      const tables = historyTables(db, { ontologyId: ID });
      await tables.record(state('Who buys'), null, {}, { actorUser: person });
      await tables.record(state('Who buys a lot'), state('Who buys'), { action: 'concept_edited' }, { actorUser: person, ...pin });

      await everyRoute('/api/ontologies/{id}/business/history', 2, CLIENT, [
        '/api/ontologies/{id}/business/concepts/{name}/history',
        { id: ID, name: 'Client' },
      ]);

      await tables.record(state('Who buys a lot'), state('Who buys a lot'), { action: 'data_connected', semanticModel: { id: ID, name: 'Procurement' } }, { actorUser: person });
      expect((await matches('get', '/api/ontologies/{id}/business/history/{version}', 200, { params: { id: ID, version: '3' } })).data).toMatchObject({ action: 'data_connected', semanticModel: { id: ID, name: 'Procurement' }, renamedDomains: null, items: [] });

      const renamedDomains = { total: 4, domains: [{ from: 'Sales', to: 'Selling' }, { from: 'Stock', to: 'Inventory' }, { from: 'People', to: 'Staff' }] };
      await tables.record(state('Who buys'), state('Who buys a lot'), { action: 'imported', renamedDomains }, { actorUser: person });
      expect((await matches('get', '/api/ontologies/{id}/business/history/{version}', 200, { params: { id: ID, version: '4' } })).data).toMatchObject({ action: 'imported', renamedDomains });
    });

    it('a concept as a form: created, read and edited', async () => {
      const store = installBusinessStore(db);
      store.ontologies.set(ID, { id: ID, name: 'Ventas', status: 'ready', build: null, semanticModel: { name: 'ventas', model: { semantic_model: [{ datasets: [] }] } } });
      const at = '/api/ontologies/{id}/business/concepts';
      const as = (layer: number) => ({ ...authHeader(admin.accessToken), 'If-Match': `"${layer}"` });
      const body = {
        displayName: 'Service contract',
        domain: 'Sales',
        description: 'An agreement.',
        synonyms: ['Agreement'],
        attributes: [{ displayName: 'Number', valueKind: 'text', identifier: true }],
        relationships: [{ verb: 'is signed by', concept: 'Client', createIfMissing: true }],
      };
      const made = (await matches('post', `${at}/compose`, 201, { params: { id: ID }, body, credential: as(0) })).data;
      expect([made.name, made.createdConcepts, made.layerVersion]).toEqual(['ServiceContract', ['Client'], 1]);
      const params = { id: ID, name: made.name };
      const shown = (await matches('get', `${at}/{name}/compose`, 200, { params })).data;
      expect([shown.attributes.length, shown.relationships.length]).toEqual([1, 1]);
      const edited = (await matches('put', `${at}/{name}/compose`, 200, { params, body: { ...body, displayName: 'Contract' }, credential: as(1) })).data;
      expect([edited.name, edited.layerVersion]).toEqual(['Contract', 2]);
    });

    it('restores of a business layer, dry runs and done', async () => {
      const store = installBusinessStore(db);
      store.ontologies.set(ID, { id: ID, name: 'Ventas', status: 'ready', build: null, semanticModel: { name: 'ventas', model: { semantic_model: [{ datasets: [] }] } } });
      const at = `/api/ontologies/${ID}/business/concepts`;
      const send = (method: 'post' | 'put' | 'delete', path: string) => request(context.app.getHttpServer())[method](path).set(authHeader(admin.accessToken));
      const order = { name: 'Order', type: 'EntityType' };
      await send('post', at).send({ name: 'Client', type: 'EntityType', description: 'Who buys' }).expect(201);
      await send('put', `${at}/Client/mapping`).send({ object_mappings: [{ expression: 'gone.id' }] }).expect(200);
      await send('post', at).send({ ...order, relationships: [{ name: 'placed_by', roles: [{ concept: 'Client' }], verbalizes: ['{Order} is placed by {Client}'] }] }).expect(201);
      const { id: lineageId } = store.concepts[0];
      const subject = { expression: 'orders.id' };
      const link = { relationship: 'placed_by', object_mapping: { expression: 'orders.client_id' } };
      await send('put', `${at}/Order/mapping`).send({ object_mappings: [subject], link_mappings: [{ object_mapping: subject, children: [link] }] }).expect(200);
      await send('put', `${at}/Order/mapping`).send({}).expect(200);
      await send('put', `${at}/Order`).set('If-Match', '"3"').send(order).expect(200);
      await send('delete', `${at}/Client`).expect(204);

      const element = '/api/ontologies/{id}/business/history/{version}/elements/{lineageId}/restore';
      const whole = '/api/ontologies/{id}/business/history/{version}/restore';
      const post = async (path: string, version: string, layer: number, body: object = {}) =>
        (await matches('post', path, 200, { params: { id: ID, version, lineageId }, body, credential: { ...authHeader(admin.accessToken), 'If-Match': `"${layer}"` } })).data;
      const dry = await post(element, '3', 7, { dryRun: true });
      expect([dry.canRestore, dry.changes.length, dry.changesTotal, dry.impact.dependents.length, dry.impact.warnings.map((w: any) => w.code)]).toEqual([true, 3, 3, 1, ['LINK_MAPPING_NOT_RESTORED', 'MAPPING_TARGET_MISSING']]);
      expect(dry.changes[0]).toMatchObject({ lineageId, parentLineageId: null, change: 'added', fields: [] });
      expect((await post(element, '3', 7)).version).toBe(8);
      expect((await post(element, '3', 8, { dryRun: true })).refusals).toHaveLength(1);
      expect((await post(whole, '1', 8, { dryRun: true })).undone).toHaveLength(7);
      expect((await post(whole, '1', 8)).version).toBe(9);
      expect((await post(whole, '1', 9, { dryRun: true })).refusals).toHaveLength(1);
    });

    it('matches for concepts without data, and applying them', async () => {
      const store = installBusinessStore(db);
      const datasets = [{ name: 'clients', source: 'shop.public.clients', primary_key: ['client_id'], fields: [{ name: 'client_id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'client_id' }] } }] }];
      store.ontologies.set(ID, { id: ID, name: 'Ventas', status: 'ready', build: null, semanticModelId: ID, semanticModel: { name: 'ventas', model: { semantic_model: [{ name: 'ventas', datasets }] } } });
      const at = `/api/ontologies/${ID}/business/concepts`;
      const send = (body: object) => request(context.app.getHttpServer()).post(at).set(authHeader(admin.accessToken)).send(body).expect(201);
      await send({ name: 'ClientId', type: 'ValueType', extends: ['Integer'] });
      await send({ name: 'Client', type: 'EntityType', identify_by: ['client_id'], relationships: [{ name: 'client_id', roles: [{ concept: 'ClientId' }], multiplicity: 'OneToOne', verbalizes: ['{Client} has {ClientId}'] }] });

      const page = (await matches('post', '/api/ontologies/{id}/business/mapping-suggestions', 200, { params: { id: ID }, body: {} })).data;
      expect(page).toMatchObject({ total: 1, items: [{ concept: 'Client', status: 'none', suggestion: { dataset: 'clients', strength: 'strong' } }] });
      const items = [{ concept: 'Client', dataset: 'clients', fields: [{ attribute: 'client_id', field: 'client_id' }], relationships: [] }];
      const apply = '/api/ontologies/{id}/business/mappings/apply';
      await matches('post', apply, 428, { params: { id: ID }, body: { items } });
      const credential = { ...authHeader(admin.accessToken), 'If-Match': '"2"' };
      expect((await matches('post', apply, 200, { params: { id: ID }, body: { items }, credential })).data).toEqual({ layerVersion: 3, connected: 1, concepts: [{ name: 'Client', status: 'mapped' }] });
      await matches('post', apply, 409, { params: { id: ID }, body: { items }, credential: { ...credential, 'If-Match': '"3"' } });
    });
  });

  describe('ontologies', () => {
    const starter = { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null };
    const build = () =>
      heldRow('OntologyBuild', {
        ontologyId: ID,
        status: 'running',
        steps: [{ key: 'load_graph', state: 'running', done: 1, total: 3, errorCode: null }],
        startedByUser: starter,
      });

    it('list', async () => {
      db.ontology.findMany.mockResolvedValue([ontology()]);
      db.ontology.count.mockResolvedValue(1);
      expect((await matches('get', '/api/ontologies', 200)).data.items).toHaveLength(1);
    });

    it('get', async () => {
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.ontology.findFirst.mockResolvedValue(ontology());
      await matches('get', '/api/ontologies/{id}', 200, { params: { id: ID } });
    });

    it('get and create without a semantic model (BF.1)', async () => {
      const alone = { ...ontology(), semanticModelId: null, semanticModel: null };
      db.ontology.findUnique.mockResolvedValue(alone);
      expect((await matches('get', '/api/ontologies/{id}', 200, { params: { id: ID } })).data.semanticModelId).toBeNull();
      db.ontology.create.mockResolvedValue(alone);
      expect((await matches('post', '/api/ontologies', 201, { body: { name: 'Ventas' } })).data).toMatchObject({ semanticModelId: null, build: null });
    });

    it('Excel workbook export and its jobs (#1264)', async () => {
      const job = (values = {}) =>
        heldRow('ExcelJob', {
          id: ID,
          kind: 'export',
          status: 'completed',
          semanticModelId: null,
          ontologyId: ID,
          newModelName: null,
          userId: admin.id,
          steps: [{ key: 'write_workbook', state: 'done', done: null, total: null, errorCode: null }],
          counts: { fileBytes: 3 },
          fileVersion: 2,
          finishedAt: new Date(),
          cancelRequestedAt: null,
          user: { id: admin.id, displayName: 'Lucía Herrera', providerDisplayName: null },
          ...values,
        });
      const base = '/api/ontologies/{id}/business/excel';
      const params = { id: ID, jobId: ID };
      db.excelJobContent.findUnique.mockResolvedValue({ report: null, fileName: 'ventas.xlsx', file: Buffer.from('abc') });
      db.excelJob.findFirst.mockResolvedValue(job());

      expect((await matches('get', `${base}/jobs/{jobId}`, 200, { params })).data.file).toMatchObject({ name: 'ventas.xlsx', size: 3, version: 2 });
      await matches('get', `${base}/jobs/latest`, 200, { params: { id: ID }, query: '?kind=export' });

      db.excelJob.findFirst.mockResolvedValue(job({ status: 'running', finishedAt: null }));
      db.excelJob.updateMany.mockResolvedValue({ count: 1 });
      db.excelJob.findUniqueOrThrow.mockResolvedValue({ steps: [] });
      mockPrismaTransaction();
      await matches('post', `${base}/jobs/{jobId}/cancel`, 202, { params });

      // The job itself runs on after the 202; its work is covered by the PostgreSQL spec
      db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.ontologyConcept.count.mockResolvedValue(1);
      db.excelJob.findMany.mockResolvedValue([]);
      db.excelJob.create.mockResolvedValue(job({ status: 'running', finishedAt: null }));
      await matches('post', `${base}/export`, 202, { params: { id: ID } });
    });

    it('get, with a build and with a deletion', async () => {
      const get = () => matches('get', '/api/ontologies/{id}', 200, { params: { id: ID } });
      db.ontology.findUnique.mockResolvedValue({ ...ontology(), status: 'creating', build: build() });
      const { data } = await get();
      expect(data.build).toMatchObject({ startedBy: { id: OTHER, name: 'Lucía Herrera' }, canCancel: false, canRetry: false });

      const deletion = heldRow('OntologyDeletion', { ontologyId: ID, status: 'stopped', errorCode: 'internal', steps: [], startedByUser: starter });
      db.ontology.findUnique.mockResolvedValue({ ...ontology(), status: 'deleting', build: { ...build(), status: 'failed' }, deletion });
      const deleting = (await get()).data;
      expect([deleting.deletion.canRetry, deleting.build.canRetry]).toEqual([true, false]);
    });

    it('data link and the ontologies of a model (OSL.1)', async () => {
      const stored = {
        version: '0.1.1',
        semantic_model: [{ name: 'sales', datasets: [{ name: 'orders', source: 'sales.public.orders', fields: [{ name: 'id' }] }] }],
      };
      const graph = jest
        .spyOn(context.app.get(GraphSlicesService, { strict: false }), 'datasetTables')
        .mockResolvedValue({ tables: [{ name: 'orders', kind: 'table', fieldCount: 1 }], more: false });
      db.ontology.findUnique.mockResolvedValue({ ...ontology(), sourceModelHash: null, semanticModel: { id: ID, name: 'Sales', modelVersion: 3, model: stored } });
      db.semanticModel.findUnique.mockResolvedValue({ ...model(), model: stored });
      db.semanticModelSource.findMany.mockResolvedValue([source()]);

      const link = (await matches('get', '/api/ontologies/{id}/data-link', 200, { params: { id: ID } })).data;
      expect(link).toMatchObject({ graph: 'unknown', semanticModel: { id: ID, canEdit: true }, tables: [{ name: 'orders', inGraph: true }] });
      expect(link.sources).toHaveLength(1);

      db.ontology.findUnique.mockResolvedValue({ ...ontology(), semanticModelId: null, semanticModel: null });
      expect((await matches('get', '/api/ontologies/{id}/data-link', 200, { params: { id: ID } })).data.semanticModel).toBeNull();

      db.ontology.findMany.mockResolvedValue([{ id: ID, name: 'Sales', status: 'ready', sourceModelHash: null, dataAgentEnabled: true }]);
      db.ontologyConcept.findMany.mockResolvedValue([
        prismaRow('OntologyConcept', {
          ontologyId: ID,
          name: 'Order',
          type: 'EntityType',
          relationships: [],
          mapping: { objectMappings: [{ expression: 'orders.id' }], linkMappings: [] },
        }),
      ]);
      const used = (await matches('get', '/api/semantic-models/{id}/ontologies', 200, { params: { id: ID } })).data;
      expect(used).toMatchObject({ hidden: 0, items: [{ concepts: { total: 1, withData: 1 } }], tables: [{ dataset: 'orders', concepts: [{ name: 'Order' }] }] });
      graph.mockRestore();
    });

    describe('value index', () => {
      const path = '/api/ontologies/{id}/values';
      const refresh = (status: string, state: string, errorCode: string | null = null) =>
        heldRow('OntologyValueRefresh', {
          ontologyId: ID,
          status,
          steps: [{ key: 'index_fields', state, done: 3, total: 20, errorCode }],
          errorCode,
          finishedAt: status === 'running' ? null : new Date(),
          startedByUser: starter,
        });

      beforeEach(() => {
        db.ontology.findUnique.mockResolvedValue(ontology());
        db.ontologyFieldValueStat.findMany.mockResolvedValue([prismaRow('OntologyFieldValueStat', { datasetName: 'customers', fieldName: 'state', indexed: true, distinctCount: 50 })]);
        db.ontologyFieldValue.count.mockResolvedValue(50);
      });

      it('status: never refreshed, refreshing and failed', async () => {
        const get = async () => (await matches('get', path, 200, { params: { id: ID } })).data;
        db.ontologyValueRefresh.findUnique.mockResolvedValue(null);
        expect(await get()).toMatchObject({ state: 'idle', progress: null, refresh: null });
        db.ontologyValueRefresh.findUnique.mockResolvedValue(refresh('running', 'running'));
        expect(await get()).toMatchObject({ state: 'running', progress: { fieldsDone: 3 }, refresh: { startedBy: { name: 'Lucía Herrera' } } });
        db.ontologyValueRefresh.findUnique.mockResolvedValue(refresh('failed', 'failed', 'interrupted'));
        expect(await get()).toMatchObject({ state: 'idle', progress: null, refresh: { errorCode: 'interrupted', canRetry: true } });
      });

      it('refresh, and a second one', async () => {
        const start = (status: number) => matches('post', `${path}/refresh`, status, { params: { id: ID } });
        db.$transaction.mockImplementation((work: any) => (typeof work === 'function' ? work(db) : Promise.all(work)));
        db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
        db.ontologyValueRefresh.findUnique.mockResolvedValue(refresh('running', 'running'));
        db.ontologyValueRefresh.updateMany.mockResolvedValue({ count: 1 });
        expect((await start(202)).data.refresh.status).toBe('running');
        db.ontologyValueRefresh.updateMany.mockResolvedValue({ count: 0 });
        db.ontologyValueRefresh.createMany.mockResolvedValue({ count: 0 });
        expect((await start(409)).code).toBe('VALUE_INDEX_REFRESHING');
      });
    });

    it('a rebuild report, with and without the descriptions behind the model (#1139)', async () => {
      for (const concepts of [{ checked: 4, gaps: ['Order'] }, { checked: 4, gaps: [], descriptionsBehind: 2 }]) {
        const report = { verifiedQueries: { checked: 1, disabled: [] }, concepts };
        db.ontology.findUnique.mockResolvedValue({ ...ontology(), build: { ...build(), kind: 'rebuild', status: 'completed', report } });
        const { data } = await matches('get', '/api/ontologies/{id}', 200, { params: { id: ID } });
        expect(data.build.report.concepts).toEqual(concepts);
      }
    });

    it('seed in mode refresh_descriptions: a dry run and a run with nothing to do (#1139)', async () => {
      db.ontology.findUnique.mockResolvedValue({ ...ontology(), semanticModel: { name: 'Sales', status: 'ready', model: buildOsiModel() } });
      db.ontologyBusinessModel.findUnique.mockResolvedValue(prismaRow('OntologyBusinessModel', { ontologyId: ID, version: 3 }));
      db.ontologyConcept.findMany.mockResolvedValue([]);
      const seed = (body: object) => matches('post', '/api/ontologies/{id}/business/seed', 201, { params: { id: ID }, body });
      for (const dryRun of [true, false]) {
        const { data } = await seed({ mode: 'refresh_descriptions', dryRun });
        expect(data).toMatchObject({ mode: 'refresh_descriptions', dryRun, refreshed: 0, layerVersion: 3 });
      }
    });

    it('unknown ontology', async () => {
      db.ontology.findUnique.mockResolvedValue(null);
      db.ontology.findFirst.mockResolvedValue(null);
      await matches('get', '/api/ontologies/{id}', 404, { params: { id: OTHER } });
    });
  });

  it('my jobs: one of each type, and a type that fails', async () => {
    const starter = { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null };
    const mine = { startedByUser: starter, ontology: { name: 'Ventas', status: 'ready' } };
    db.ontologyBuild.findMany.mockResolvedValue([heldRow('OntologyBuild', { ...mine, status: 'running', steps: [] })]);
    db.ontologyDeletion.findMany.mockResolvedValue([heldRow('OntologyDeletion', { ...mine, status: 'stopped', errorCode: 'internal', steps: [] })]);
    db.ontologyDoctorRun.findMany.mockResolvedValue([heldRow('OntologyDoctorRun', { ...mine, trigger: 'manual', status: 'running', progress: { steps: [] } })]);
    db.semanticModelRun.findMany.mockResolvedValue([
      heldRow('SemanticModelRun', { name: 'Clientes', status: 'executing', progress: { steps: [], failedTables: ['public.x'] }, createdByUser: starter, semanticModel: null }),
    ]);
    db.semanticModelSuggestionJob.findMany.mockResolvedValue([
      heldRow('SemanticModelSuggestionJob', { status: 'running', steps: [], result: {}, user: starter, semanticModel: { id: ID, name: 'Clientes' } }),
    ]);
    db.dataImportRun.findMany.mockResolvedValue([
      heldRow('DataImportRun', { status: 'converting', progress: { steps: [], rowsDone: 3 }, createdByUser: starter, import: { id: ID, name: 'Pagos' } }),
    ]);
    db.semanticModelDeletion.findMany.mockResolvedValue([
      heldRow('SemanticModelDeletion', { status: 'running', steps: [], startedByUser: starter, semanticModel: { name: 'Clientes' } }),
    ]);
    const suiteJob = { install: { suiteKey: 'knecta-fixture' }, status: 'running', steps: [], startedByUser: starter };
    const suiteKind = { install: { kind: 'install', slot: 'suite' }, generate: { kind: 'generate', slot: 'generated' }, pack_install: { kind: 'pack_install', slot: 'suite' } };
    db.benchmarkSuiteJob.findMany.mockImplementation(async ({ where }: any) =>
      Object.values(suiteKind).filter(({ kind }) => where.kind.in.includes(kind)).map((columns) => heldRow('BenchmarkSuiteJob', { ...suiteJob, ...columns })),
    );
    db.benchmarkCheckRun.findMany.mockResolvedValue([heldRow('BenchmarkCheckRun', { suiteKey: 'knecta-fixture', status: 'running', steps: [], startedByUser: starter })]);
    db.sampleDataInstall.findMany.mockResolvedValue([heldRow('SampleDataInstall', { kind: 'install', jobStatus: 'running', steps: [], startedByUser: starter })]);
    db.dataAgentUsageRebuild.findMany.mockResolvedValue([heldRow('DataAgentUsageRebuild', { status: 'running', steps: [], startedBy: starter, ontology: { id: ID, name: 'Ventas' } })]);
    // One type per subject kind: the scope of the query tells which
    const excel = { userId: OTHER, status: 'running', steps: [], counts: {}, cancelRequestedAt: null, newModelName: null, user: starter };
    db.excelJob.findMany.mockImplementation(async ({ where }: any) => [
      where.ontologyId === null
        ? heldRow('ExcelJob', { ...excel, kind: 'export', semanticModelId: ID, ontologyId: null, semanticModel: { name: 'Clientes' }, ontology: null })
        : heldRow('ExcelJob', { ...excel, kind: 'check', semanticModelId: null, ontologyId: ID, semanticModel: null, ontology: { name: 'Ventas' } }),
    ]);
    db.semanticModelContextFileJob.findMany.mockResolvedValue([
      heldRow('SemanticModelContextFileJob', { status: 'running', steps: [], semanticModel: { id: ID, name: 'Clientes' } }),
    ]);
    db.ontologyPackageImport.findMany.mockResolvedValue([
      heldRow('OntologyPackageImport', { id: ID, phase: 'import', status: 'running', steps: [], ontologyId: ID, ontologyName: 'Ventas', fileName: null, cancelRequestedAt: null, user: starter }),
    ]);
    db.ontologyValueRefresh.findMany.mockRejectedValue(new Error('down'));
    const { data } = await matches('get', '/api/jobs/mine', 200);
    expect(data.items.map((job: any) => job.type).sort()).toEqual([
      'benchmark_checks',
      'benchmark_generated',
      'benchmark_public_pack',
      'benchmark_suite',
      'context_file',
      'data_import_run',
      'doctor_check_up',
      'excel_check',
      'excel_export',
      'ontology_build',
      'ontology_deletion',
      'ontology_package',
      'sample_data',
      'semantic_model_deletion',
      'semantic_model_run',
      'synonym_suggestions',
      'usage_rebuild',
    ]);
    expect(data.unavailable).toEqual(['value_refresh']);

    db.ontologyValueRefresh.findMany.mockResolvedValue([heldRow('OntologyValueRefresh', { ...mine, status: 'running', steps: [] })]);
    expect((await matches('get', '/api/jobs/mine', 200)).data.items).toHaveLength(18);
  });

  it('ontology package: an uploaded file, before and after a check', async () => {
    const path = '/api/ontologies/packages/{packageId}';
    const link = { concept: 'Cliente', column: 'name', value: 'customer.name', reason: 'no_field' };
    const row = heldRow('OntologyPackageImport', {
      id: ID,
      phase: 'read',
      status: 'running',
      steps: [],
      errorCode: null,
      cancelRequestedAt: null,
      user: { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null },
      fileName: 'ventas.knecta.zip',
      manifest: null,
      report: null,
      ontologyName: null,
      modelName: null,
      sourceMap: null,
      checkedAt: null,
      semanticModelId: null,
      ontologyId: null,
    });
    db.ontologyPackageImport.findFirst.mockResolvedValue(row);
    db.ontologyPackageImport.count.mockResolvedValue(1);
    expect((await matches('get', path, 200, { params: { packageId: ID } })).data).toMatchObject({ manifest: null, choices: null, check: null });

    db.ontologyPackageImport.findFirst.mockResolvedValue({
      ...row,
      phase: 'check',
      status: 'completed',
      manifest: {
        exportedAt: '2026-12-01T00:00:00.000Z',
        ontology: { id: ID, name: 'Ventas', layerVersion: 2, concepts: 1 },
        semanticModel: { id: ID, name: 'Ventas', version: 1, tables: 1, sources: [{ key: 'main', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'shop', tables: 1 }] },
        notIncluded: [],
      },
      report: {
        read: { problems: [], sourceNames: [{ name: 'shop', databases: ['shop'], tables: 1, connectionName: 'Ventas', dbType: 'postgresql' }], links: { total: 1, fit: 0, notFitting: [link] } },
        check: {
          passed: false,
          sources: [{ sourceKey: 'main', connectionId: ID, connectionName: 'Ventas', status: 'could_not_be_checked', code: 'listing_failed', tables: 1, found: 0, missing: [], unchecked: [{ dataset: 'customer', reason: 'listing_failed' }] }],
          problems: [],
          warnings: [],
          links: { total: 0, fit: 0, notFitting: [] },
        },
      },
      ontologyName: 'Copia',
      modelName: 'Copia',
      sourceMap: { shop: { connectionId: ID, database: 'shop' } },
    });
    const { data } = await matches('get', path, 200, { params: { packageId: ID } });
    expect(data).toMatchObject({ check: { passed: false }, canContinue: false });
  });

  it('usage rebuild: started, running and stopping', async () => {
    const path = '/api/ontologies/{id}/answers/usage/rebuild';
    const row = heldRow('DataAgentUsageRebuild', {
      id: ID,
      status: 'running',
      steps: [step('read_answers', 'running', 800, 1240)],
      counts: { answersRead: 800, recordsWritten: 512, skipped: 288 },
      startedBy: { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null, email: 'lucia@example.com' },
    });
    db.$transaction.mockImplementation((work: any) => (typeof work === 'function' ? work(db) : Promise.all(work)));
    db.$queryRaw.mockResolvedValue([{ status: 'ready', total: 0 }]);
    db.dataAgentUsageRebuild.create.mockResolvedValue(row);
    db.dataAgentUsageRebuild.updateMany.mockResolvedValue({ count: 1 });
    db.dataAgentUsageRebuild.findFirst.mockResolvedValue(row);
    expect((await matches('post', path, 202, { params: { id: ID } })).data.jobId).toBe(ID);
    await matches('get', `${path}/latest`, 200, { params: { id: ID } });
    const { data } = await matches('get', `${path}/{jobId}`, 200, { params: { id: ID, jobId: ID } });
    expect(data.progress).toMatchObject({ percent: 64, counts: { recordsWritten: 512 } });
    await matches('post', `${path}/{jobId}/cancel`, 202, { params: { id: ID, jobId: ID } });
    db.dataAgentUsageRebuild.updateMany.mockResolvedValue({ count: 0 });
    await matches('post', `${path}/{jobId}/cancel`, 409, { params: { id: ID, jobId: ID } });
    db.dataAgentUsageRebuild.findFirst.mockResolvedValue(null);
    await matches('get', `${path}/latest`, 404, { params: { id: ID } });
  });

  describe('sample data', () => {
    const starter = { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null };
    const installed = (values = {}) =>
      heldRow('SampleDataInstall', {
        id: ID,
        status: 'ready',
        kind: 'install',
        jobStatus: 'partial',
        steps: [step('download', 'done', 13, 13), { ...step('build_ontology', 'skipped'), errorCode: 'embeddings_unavailable' }],
        ontologyId: ID,
        startedAt: new Date(),
        finishedAt: new Date(),
        installedAt: new Date(),
        connection: { id: ID, name: 'Adventure Works (sample)' },
        semanticModel: { id: ID, name: 'Adventure Works (sample)', status: 'ready' },
        ontology: { id: ID, name: 'Adventure Works (sample)', status: 'ready' },
        startedByUser: starter,
        ...values,
      });
    const blocked = (found: object) =>
      jest.spyOn(SampleDatabase.prototype, 'inspect').mockResolvedValue({
        check: { databaseExists: false, roleExists: false, databaseComment: null, roleComment: null, adminSql: ['ALTER ROLE "knecta" CREATEDB;'], missing: ['create the sample database (CREATEDB)'] },
        database: 'absent',
        role: 'absent',
        ...found,
      });

    beforeEach(() => db.dataAgentVerifiedQuery.findMany.mockResolvedValue([]));
    afterEach(() => jest.restoreAllMocks());

    it('not installed, with and without the rights to install it', async () => {
      db.sampleDataInstall.findUnique.mockResolvedValue(null);
      blocked({});
      const { data } = await matches('get', '/api/sample-data', 200);
      expect(data).toMatchObject({ state: 'not_installed', complete: false, progress: null, blocker: { code: 'insufficient_privilege' } });
      await matches('post', '/api/sample-data/install', 409);
      blocked({ database: 'foreign' });
      expect((await matches('get', '/api/sample-data', 200)).data.blocker).toEqual({ code: 'database_exists', missing: [], adminSql: null });
      await matches('delete', '/api/sample-data', 404);
    });

    it('installed, and at work', async () => {
      db.sampleDataInstall.findUnique.mockResolvedValue(installed());
      const { data } = await matches('get', '/api/sample-data', 200);
      expect(data).toMatchObject({ state: 'ready', complete: false, questionsAdded: 0, blocker: null, progress: { kind: 'install', status: 'partial' } });
      db.dataAgentVerifiedQuery.findMany.mockResolvedValue(sampleQuestions());
      expect((await matches('post', '/api/sample-data/install', 202)).data).toMatchObject({ complete: true, questionsAdded: 40 });

      db.sampleDataInstall.findUnique.mockResolvedValue(installed({ status: 'removing', kind: 'remove', jobStatus: 'running', steps: [], finishedAt: null }));
      await matches('get', '/api/sample-data', 200);
      await matches('delete', '/api/sample-data', 409);
    });
  });

  describe('Ontology Doctor', () => {
    const base = '/api/ontologies/{id}/doctor';
    const counts = { breaking: 1, degraded: 0, inconclusive: 0, info: 0 };
    const run = (values: object) =>
      heldRow('OntologyDoctorRun', {
        id: ID,
        ontologyId: ID,
        tier: 'quick',
        trigger: 'manual',
        counts,
        layers: [{ layer: 'warehouse', status: 'issues', checked: 4, openFindings: counts }],
        startedByUser: { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null, email: 'lucia@example.com' },
        ...values,
      });
    const steps = (state: string) => ({ steps: [{ key: 'loading', state, done: null, total: null, errorCode: null }] });
    const live = () => run({ status: 'running', startedAt: new Date(), progress: steps('running') });
    const ended = (progress: object | null) => run({ status: 'completed', verdict: 'needs_treatment', startedAt: new Date(), finishedAt: new Date(), durationMs: 4000, progress });

    beforeEach(() => {
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.ontology.findFirst.mockResolvedValue(ontology());
      db.ontologyDoctorFinding.findMany.mockResolvedValue([]);
      db.ontologyDoctorAcknowledgement.findMany.mockResolvedValue([]);
    });

    it('overview, with a latest and a live run', async () => {
      db.ontologyDoctorRun.findFirst.mockImplementation(async ({ where }: any) => (where.status?.in ? live() : ended(steps('done'))));
      const { data } = await matches('get', base, 200, { params: { id: ID } });
      expect(data.latest.progress).toMatchObject({ kind: 'check_up_quick', status: 'completed', percent: 100, canCancel: false });
      expect(data.live.progress).toMatchObject({ status: 'running', startedBy: { id: OTHER, name: 'Lucía Herrera' }, canCancel: true });
    });

    it('runs, one of them recorded before runs kept their steps', async () => {
      db.ontologyDoctorRun.findFirst.mockResolvedValue(null);
      db.ontologyDoctorRun.findMany.mockResolvedValue([live(), ended(null)]);
      db.ontologyDoctorRun.count.mockResolvedValue(2);
      const { data } = await matches('get', `${base}/runs`, 200, { params: { id: ID } });
      expect(data.items.map((item: any) => item.progress?.status ?? null)).toEqual(['running', null]);
    });

    it('the schedule of all ontologies, its preview, and that of one ontology', async () => {
      const path = '/api/ontology-doctor/schedule';
      const schedule = { fullTimeZone: 'Asia/Tokyo', fullChangedByUserId: OTHER, fullChangedAt: '2026-12-03T10:00:00.000Z' };
      db.systemSettings.findUnique.mockResolvedValue(
        prismaRow('SystemSettings', { value: { ...DEFAULT_SYSTEM_SETTINGS, ontologyDoctor: { schedule } } }),
      );
      db.user.findMany.mockResolvedValue([{ id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null }]);
      const { data } = await matches('get', path, 200);
      expect(data.full.changedBy).toEqual({ id: OTHER, displayName: 'Lucía Herrera' });
      expect(data.quick.changedBy).toBeNull();
      await matches('get', `${path}/preview`, 200, { query: '?time=02:00&timeZone=Asia/Tokyo&weekday=0' });
      await matches('get', `${path}/preview`, 400, { query: '?time=02:00&timeZone=nowhere' });
      db.ontologyDoctorSchedule.findUnique.mockResolvedValue(null);
      expect((await matches('get', `${base}/schedule`, 200, { params: { id: ID } })).data).toMatchObject({ fullTimeZone: 'Asia/Tokyo' });
    });

    it('one run', async () => {
      db.ontologyDoctorRun.findFirst.mockResolvedValue(live());
      expect((await matches('get', `${base}/runs/{runId}`, 200, { params: { id: ID, runId: ID } })).data.progress.steps).toHaveLength(1);
    });

    it('start, and cancel', async () => {
      db.$transaction.mockImplementation((work: any) => (typeof work === 'function' ? work(db) : Promise.all(work)));
      db.ontologyDoctorRun.findMany.mockResolvedValue([]);
      await matches('post', `${base}/runs`, 202, { params: { id: ID }, body: { tier: 'quick' } });
      db.ontologyDoctorRun.findFirst.mockResolvedValue(live());
      db.ontologyDoctorRun.updateMany.mockResolvedValue({ count: 1 });
      await matches('post', `${base}/runs/{runId}/cancel`, 202, { params: { id: ID, runId: ID } });
      db.ontologyDoctorRun.updateMany.mockResolvedValue({ count: 0 });
      await matches('post', `${base}/runs/{runId}/cancel`, 409, { params: { id: ID, runId: ID } });
    });
  });

  describe('Data Agent switches and public links (ACC.8, #1382)', () => {
    const links = (enabled: boolean) => db.systemSettings.findUnique.mockResolvedValue(prismaRow('SystemSettings', { value: { access: { publicChatLinks: { enabled } } }, updatedByUser: null }));
    const share = (values: object = {}) =>
      db.dataChatShare.findFirst.mockResolvedValue(
        prismaRow('DataChatShare', { chatId: ID, isActive: true, expiresAt: null, chat: { ontologyId: ID, owner: { id: ID, isActive: true, userRoles: [] } }, ...values }),
      );

    it('features', async () => {
      links(true);
      expect((await matches('get', '/api/data-agent/features', 200)).data.publicLinks).toEqual({ enabled: true });
    });

    it('make a link, and refused while they are off', async () => {
      const path = '/api/data-agent/chats/{id}/share';
      db.dataChat.findFirst.mockResolvedValue(prismaRow('DataChat', { id: ID, ownerId: admin.id }));
      share();
      links(true);
      await matches('post', path, 201, { params: { id: ID }, body: {} });
      links(false);
      expect((await matches('post', path, 403, { params: { id: ID }, body: {} })).code).toBe('PUBLIC_LINKS_DISABLED');
    });

    it('open a link, and one that no longer opens', async () => {
      const path = '/api/data-agent/share/{shareToken}';
      const params = { shareToken: 'tok' };
      links(true);
      share();
      db.dataChatShare.update.mockResolvedValue({});
      db.dataChat.findUnique.mockResolvedValue({ name: 'Ventas', ontology: { name: 'Sales' }, messages: [] });
      await matches('get', path, 200, { params });
      share({ isActive: false });
      await matches('get', path, 410, { params });
    });
  });

  describe('Data Agent chats', () => {
    const chat = () => prismaRow('DataChat', { id: ID, ownerId: admin.id, ontology: { name: 'Sales', status: 'ready', dataAgentEnabled: true } });
    const message = (values: object) => heldRow('DataChatMessage', { chatId: ID, status: 'complete', ...values });

    it('list', async () => {
      db.dataChat.findMany.mockResolvedValue([{ ...chat(), messages: [{ status: 'complete', metadata: {} }] }]);
      db.dataChat.count.mockResolvedValue(1);
      expect((await matches('get', '/api/data-agent/chats', 200)).data.items[0].lastAnswer).not.toBeNull();
    });

    it('list, with an answer its owner stopped', async () => {
      db.dataChat.findMany.mockResolvedValue([{ ...chat(), messages: [{ status: 'cancelled', metadata: {} }] }]);
      db.dataChat.count.mockResolvedValue(1);
      expect((await matches('get', '/api/data-agent/chats', 200)).data.items[0].lastAnswer.status).toBe('stopped');
    });

    it('stop an answer, and one that has ended', async () => {
      const path = '/api/data-agent/chats/{chatId}/messages/{messageId}/stop';
      const params = { chatId: ID, messageId: OTHER };
      db.dataChat.findFirst.mockResolvedValue({ ...chat(), messages: [] });
      db.auditEvent.create.mockResolvedValue({});
      db.dataChatMessage.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
      expect((await matches('post', path, 202, { params })).data).toEqual({ status: 'stopping' });
      db.dataChatMessage.updateMany.mockResolvedValue({ count: 0 });
      await matches('post', path, 409, { params });
    });

    it('get, with feedback on one of two answers', async () => {
      db.dataChat.findFirst.mockResolvedValue({
        ...chat(),
        messages: [message({ id: '1', role: 'user' }), message({ id: '2', role: 'assistant', metadata: { tier: 'simple' } }), message({ id: '3', role: 'assistant' })],
      });
      db.dataAgentAnswerFeedback.findMany.mockResolvedValue([
        { messageId: '2', rating: 'up', reason: null, comment: null, reviewRequested: false, reviewStatus: 'none', updatedAt: new Date() },
      ]);
      const body = await matches('get', '/api/data-agent/chats/{id}', 200, { params: { id: ID } });
      expect(body.data.messages.map((m: any) => m.feedback?.rating)).toEqual([undefined, 'up', undefined]);
    });

    it('a question sent, with its pending answer', async () => {
      db.dataChat.findFirst.mockResolvedValue(chat());
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.dataChatMessage.create.mockImplementation(({ data }: any) => message(data));
      db.$transaction.mockImplementation((writes: any) => Promise.all(writes));
      const body = await matches('post', '/api/data-agent/chats/{id}/messages', 201, { params: { id: ID }, body: { content: 'How many orders?' } });
      expect(body.data.assistantMessage.status).toBe('generating');
    });

    it('a chat and a question whose last model is gone (#1393): the model, the notice, and no column behind them', async () => {
      const gone = { llmModelId: null, lastModelName: 'Deleted model' };
      const notice = { code: 'model_unavailable', from: 'Deleted model', to: 'Standard' };
      db.llmModel.findMany.mockResolvedValue([{ id: OTHER, name: 'Standard', description: null, isDefault: true, provider: { id: ID, name: 'Main' } }]);
      db.dataChat.findFirst.mockResolvedValue({
        ...chat(),
        ...gone,
        messages: [message({ id: '2', role: 'assistant', metadata: { answerModel: { id: ID, name: 'Deleted model', provider: 'Main' }, modelNotice: notice } })],
      });
      const opened = await matches('get', '/api/data-agent/chats/{id}', 200, { params: { id: ID } });
      expect(opened.data).toMatchObject({ model: { id: OTHER, name: 'Standard' }, modelNotice: notice });

      db.dataChat.findFirst.mockResolvedValue({ ...chat(), ...gone });
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.dataChatMessage.create.mockImplementation(({ data }: any) => message(data));
      db.$transaction.mockImplementation((writes: any) => Promise.all(writes));
      const sent = await matches('post', '/api/data-agent/chats/{id}/messages', 201, { params: { id: ID }, body: { content: 'How many orders?' } });
      expect(sent.data.assistantMessage.metadata.modelNotice).toEqual(notice);
      expect(JSON.stringify([opened, sent])).not.toMatch(/modelChoice|llmModelId|lastModelName/);
      const refused = await matches('post', '/api/data-agent/chats/{id}/messages', 403, { params: { id: ID }, body: { content: 'Q', modelId: ID } });
      expect(refused.code).toBe('MODEL_NOT_AVAILABLE');
    });

    it('unknown chat', async () => {
      db.dataChat.findFirst.mockResolvedValue(null);
      await matches('get', '/api/data-agent/chats/{id}', 404, { params: { id: OTHER } });
    });

    it('delete', async () => {
      db.dataChat.findFirst.mockResolvedValue({ ...chat(), messages: [] });
      await matches('delete', '/api/data-agent/chats/{id}', 204, { params: { id: ID } });
    });
  });

  describe('Answers', () => {
    const summaryRow = (values = {}) => ({
      messageId: ID,
      chatId: ID,
      userId: OTHER,
      createdAt: new Date(),
      status: 'complete',
      deepResearch: false,
      hasCannotAnswer: false,
      hasError: false,
      tier: 'simple',
      durationMs: 1200,
      llmCallCount: 3,
      signals: [{ code: 'llm_retry' }],
      tokensUsed: { prompt: 10, completion: 5, total: 15 },
      provider: 'openai',
      modelsByPhase: { default: { model: 'gpt-5.5' } },
      usedVerifiedQuery: true,
      usedVerifiedQueryId: OTHER,
      isReply: true,
      ...values,
    });
    /** An answer of which nothing was recorded. */
    const bareRow = summaryRow({
      messageId: OTHER,
      tier: null,
      durationMs: null,
      llmCallCount: null,
      signals: null,
      tokensUsed: null,
      provider: null,
      modelsByPhase: null,
      usedVerifiedQuery: false,
      usedVerifiedQueryId: null,
      isReply: false,
    });

    /** Whole rows, of which a read gets the columns of its `select`, as from the database. */
    const selecting = (...rows: Array<Record<string, any>>) => async ({ select }: any) =>
      rows.map((row) => Object.fromEntries(Object.keys(select).map((column) => [column, row[column]])));

    beforeEach(() => {
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.$queryRaw.mockImplementation(async (sql: any) => {
        const text = sql.strings.join('?');
        if (text.includes('AS "toVerify"')) return [{ answers: 2, helpful: 1, notRight: 0, openReviews: 0, cannotAnswer: 0, toVerify: 1 }];
        return text.includes('AS "total"') ? [{ total: 2 }] : [summaryRow(), bareRow];
      });
      db.dataChatMessage.findMany.mockResolvedValue([{ chatId: ID, content: 'How many orders?', createdAt: new Date(0) }]);
      db.dataAgentAnswerFeedback.findMany.mockImplementation(
        selecting(
          prismaRow('DataAgentAnswerFeedback', {
            messageId: ID,
            rating: 'down',
            reason: 'other',
            comment: 'Not the right year',
            reviewStatus: 'open',
            user: { displayName: 'Lucía Herrera', providerDisplayName: null },
          }),
        ),
      );
      db.dataAgentVerifiedQuery.findMany.mockImplementation(
        selecting(prismaRow('DataAgentVerifiedQuery', { id: ID, sourceMessageId: ID, status: 'active', createdByUserId: OTHER })),
      );
    });

    it('list', async () => {
      const { data } = await matches('get', '/api/ontologies/{id}/answers', 200, { params: { id: ID } });
      expect(data.items.map((i: any) => [i.verified, i.tokens?.total ?? null])).toEqual([['saved', 15], [null, null]]);
      // The default history cuts a list without a period
      expect(data.historyFrom).toEqual(expect.any(String));
    });

    it('summary', async () => {
      await matches('get', '/api/ontologies/{id}/answers/summary', 200, { params: { id: ID } });
    });

    it('insights, with every block, and of a period without answers', async () => {
      db.ontology.findUnique.mockResolvedValue({
        ...ontology(),
        semanticModel: { model: { semantic_model: [{ datasets: [{ name: 'orders', source: 'db.shop.orders' }] }] } },
      });
      db.dataAgentVerifiedQuery.findMany.mockImplementation(
        selecting(prismaRow('DataAgentVerifiedQuery', { sql: 'SELECT 1 FROM shop.orders', sourceMessageId: ID, status: 'active' })),
      );
      const row = {
        messageId: ID,
        userId: OTHER,
        createdAt: new Date(),
        status: 'complete',
        hasError: false,
        cannotAnswer: null,
        evidenceDatasets: ['orders', 'dropped'],
        provider: 'openai',
        model: 'gpt-5.5',
        modelName: 'Careful',
        durationMs: 1200,
        tokensTotal: 15,
        usedVerifiedQuery: false,
      };
      const bare = { evidenceDatasets: null, provider: null, model: null, durationMs: null, tokensTotal: null };
      db.$queryRaw.mockResolvedValue([
        row,
        { ...row, ...bare, messageId: OTHER, cannotAnswer: { reason: 'no_data_yet', missingConcepts: ['Returns'] } },
        { ...row, ...bare, messageId: OTHER, cannotAnswer: { reason: 'no_matching_data' } },
      ]);
      const path = '/api/ontologies/{id}/answers/insights';
      const { data } = await matches('get', path, 200, { params: { id: ID } });
      expect(data.datasets.map((d: any) => d.verifiedQueries)).toEqual([null, 1]);
      expect(data.models.map((m: any) => [m.model, m.modelName])).toEqual([[null, null], ['gpt-5.5', 'Careful']]);
      expect(data.cannotAnswer.map((c: any) => c.kind).sort()).toEqual(['concept', 'reason']);
      expect(data.timeZone).toBe('UTC');
      const zoned = await matches('get', path, 200, { params: { id: ID }, query: '?timeZone=Asia%2FKolkata' });
      expect(zoned.data.timeZone).toBe('Asia/Kolkata');

      db.$queryRaw.mockResolvedValue([]);
      const empty = (await matches('get', path, 200, { params: { id: ID } })).data;
      expect(empty.totals).toMatchObject({ answers: 0, medianDurationMs: null, tokensPerAnswer: null });
    });

    it('one answer, with its feedback, review and verified query', async () => {
      db.dataChatMessage.findFirst.mockResolvedValue(
        heldRow('DataChatMessage', {
          id: ID,
          chatId: ID,
          role: 'assistant',
          status: 'complete',
          metadata: { toolCalls: [{ name: 'query_database', args: { sql: 'SELECT 1' } }], diagnostics: {}, activity: [] },
        }),
      );
      db.dataAgentAnswerReview.findUnique.mockResolvedValue(
        prismaRow('DataAgentAnswerReview', {
          messageId: ID,
          chatId: ID,
          ontologyId: ID,
          rootCause: 'other',
          createdBy: { id: OTHER, displayName: 'Ana Ruiz' },
          updatedBy: null,
        }),
      );
      // The row is older than the default history: its review keeps it
      db.dataAgentAnswerReview.findMany.mockResolvedValue([{ messageId: ID }]);
      const path = '/api/ontologies/{id}/answers/{messageId}';
      const { data } = await matches('get', path, 200, { params: { id: ID, messageId: ID } });
      expect(data).toMatchObject({ fullAccess: true, verifiedQuery: { id: ID }, review: { rootCause: 'other' }, canSaveVerified: { allowed: false, reason: 'already_verified', sql: null } });
      expect(data.feedback).toHaveLength(1);

      // A reviewer: the same shape, without the technical record of the run
      const contributor = await createMockContributorUser(context);
      const { data: reviewed } = await matches('get', path, 200, { params: { id: ID, messageId: ID }, credential: authHeader(contributor.accessToken) });
      expect(reviewed.fullAccess).toBe(false);
      expect(Object.keys(reviewed.message.metadata)).toEqual(['toolCalls']);
    });

    it('unknown answer', async () => {
      db.dataChatMessage.findFirst.mockResolvedValue(null);
      await matches('get', '/api/ontologies/{id}/answers/{messageId}', 404, { params: { id: ID, messageId: OTHER } });
    });

    it('suggested verified queries: list, dismissed, dismiss and restore, with and without the optional parts', async () => {
      const base = '/api/ontologies/{id}/answers/suggestions';
      const params = { id: ID };
      const [a, b] = ['a'.repeat(64), 'b'.repeat(64)];
      const pattern = { v: 1, metrics: ['revenue'], adaptedMetrics: [], groupBy: ['orders.status'], filters: [], time: null, datasets: ['orders'], relationships: [] };
      const withoutMetric = { ...pattern, metrics: [], sqlFingerprint: 'f', time: { field: 'orders.order_date', grain: null } };
      const member = { patternKey: a, messageId: ID, userId: OTHER, answeredAt: new Date(), sqlFingerprint: 'f', verifiedQueryId: null };
      db.$queryRaw.mockImplementation(async (sql: any) => {
        const text = (sql.strings ?? sql).join('?');
        if (text.includes('FOR SHARE')) return [{ status: 'ready' }];
        if (text.includes('AS "messageId"')) return [member, member, ...[1, 2].map(() => ({ ...member, patternKey: b, messageId: OTHER, userId: null, sqlFingerprint: null }))];
        if (text.includes('AS "pattern"')) return [{ patternKey: a, pattern }, { patternKey: b, pattern: withoutMetric }];
        return [ID, OTHER].map((id) => ({ id, status: 'complete', metadata: { toolCalls: [{ name: 'query_database', args: { sql: 'SELECT 1' } }] } }));
      });
      // The second chat has no question
      db.dataChatMessage.findMany.mockImplementation(async ({ where, select }: any) => {
        if (where.metadata) return [];
        if (select.content) return [{ chatId: ID, content: 'How many orders?', createdAt: new Date(0) }];
        return [ID, OTHER].map((id) => ({ id, chatId: id, createdAt: new Date() }));
      });
      db.dataAgentAnswerFeedback.findMany.mockResolvedValue([]);
      db.dataAgentVerifiedQuery.findMany.mockResolvedValue([]);
      db.dataAgentQuerySuggestionDismissal.findMany.mockResolvedValue([]);
      const list = (await matches('get', base, 200, { params })).data;
      expect(list.items.map((i: any) => i.answer)).toEqual([{ messageId: ID, question: 'How many orders?' }, { messageId: OTHER, question: null }]);

      db.dataAgentQuerySuggestionDismissal.findMany.mockResolvedValue([
        { patternKey: a, createdAt: new Date(), dismissedBy: { displayName: 'Elena Mora', providerDisplayName: null } },
        { patternKey: 'c'.repeat(64), createdAt: new Date(), dismissedBy: null },
      ] as never);
      db.dataAgentQuerySuggestionDismissal.count.mockResolvedValue(2);
      const dismissed = (await matches('get', `${base}/dismissed`, 200, { params })).data;
      expect(dismissed.items.map((i: any) => [i.label === null, i.dismissedBy])).toEqual([[false, 'Elena Mora'], [true, null]]);

      db.$transaction.mockImplementation(async (work: any) => work(db));
      db.dataAgentAnswerUsage.findFirst.mockResolvedValue({ id: ID } as never);
      db.dataAgentQuerySuggestionDismissal.createMany.mockResolvedValue({ count: 1 });
      db.dataAgentQuerySuggestionDismissal.deleteMany.mockResolvedValue({ count: 1 });
      const dismissal = `${base}/{patternKey}/dismissal`;
      await matches('put', dismissal, 204, { params: { id: ID, patternKey: a } });
      await matches('delete', dismissal, 204, { params: { id: ID, patternKey: a } });
      db.dataAgentAnswerUsage.findFirst.mockResolvedValue(null);
      await matches('put', dismissal, 404, { params: { id: ID, patternKey: b } });
      await matches('put', dismissal, 400, { params: { id: ID, patternKey: 'x' } });
    });

    it('question usage: summary, groups, elements and export, with and without the optional parts', async () => {
      const base = '/api/ontologies/{id}/answers/usage';
      const usage = { answers: 2, dataAnswers: 1, complete: 1, partial: 0, none: 0, matched: 0, high: 1, medium: 0, low: 0, noScore: 0 };
      const tier = { answers: 1, tokensTotal: 0, answersWithTokens: 0, llmCalls: 0 };
      const pattern = {
        v: 1, metrics: ['revenue'], adaptedMetrics: [], groupBy: ['orders.status'], filters: [{ field: 'orders.region', op: '=' }],
        time: { field: 'orders.order_date', grain: 'month' }, datasets: ['orders'], relationships: ['order_customer'],
      };
      const group = {
        patternKey: 'a', pattern, patternStatus: 'complete', gaps: null, answers: 2, people: 1, verified: 0, tokens: 10, tokensPerAnswer: 5,
        medianDurationMs: 1200, sqlFingerprints: 1, firstAskedAt: new Date(), lastAskedAt: new Date(),
      };
      const bareGroup = {
        ...group, patternKey: 'b', patternStatus: 'partial', gaps: ['no_model_metric'], tokensPerAnswer: null, medianDurationMs: null,
        pattern: { ...pattern, time: null, sqlFingerprint: 'f' },
      };
      const used = { name: 'orders.status', role: 'group_by', answers: 1, people: 1, lastUsedAt: new Date() };
      db.$queryRaw.mockImplementation(async (sql: any) => {
        const text = sql.strings.join('?');
        if (text.includes('AS "dataAnswers"')) return [usage];
        if (text.includes('AS "distinct"')) return [{ distinct: 1, patterns: 1, answers: 2 }];
        if (text.includes('AS "code"')) return [{ code: 'no_model_metric', answers: 1 }];
        if (text.includes('AS "tokensTotal"')) return [{ ...tier, tier: 'simple', medianDurationMs: 10 }, { ...tier, tier: null, medianDurationMs: null }];
        if (text.includes('AS "kind"')) return [{ kind: 'stated', answers: 1 }, { kind: null, answers: 1 }];
        if (text.includes('AS "total"')) return [{ total: 2 }];
        if (text.includes('AS "pattern"')) return [group, bareGroup];
        if (text.includes('AS "messageId"')) return [{ patternKey: 'a', messageId: ID, userId: OTHER, answeredAt: new Date(), sqlFingerprint: 'f' }];
        if (text.includes('AS "lastUsedAt"')) return [used, { ...used, name: 'orders.region', role: '' }];
        return [{ name: 'orders.status', role: 'group_by' }, { name: 'orders.region', role: '' }];
      });
      const params = { id: ID };
      await matches('get', `${base}/summary`, 200, { params });

      db.dataChatMessage.findMany.mockImplementation(async ({ where, select }: any) =>
        where.metadata ? [] : select.content ? [{ chatId: ID, content: 'How many orders?', createdAt: new Date(0) }] : [{ id: ID, chatId: ID, createdAt: new Date() }],
      );
      const groups = (await matches('get', `${base}/patterns`, 200, { params })).data;
      expect(groups.items.map((g: any) => g.example)).toEqual([{ messageId: ID, question: 'How many orders?' }, null]);

      const elements = (await matches('get', `${base}/elements`, 200, { params, query: '?kind=field' })).data;
      expect(elements).toMatchObject({ total: 2, modelTotal: null, untracked: 0 });
      db.ontology.findUnique.mockResolvedValue({ ...ontology(), semanticModel: { model: { semantic_model: [{ datasets: [{ name: 'orders', source: 'db.shop.orders' }] }] } } });
      const unused = (await matches('get', `${base}/elements`, 200, { params, query: '?kind=dataset&used=false' })).data;
      expect(unused).toMatchObject({ items: [{ name: 'orders' }], modelTotal: 1, usedInModel: 0 });
      await matches('get', `${base}/elements`, 400, { params });

      db.dataAgentAnswerUsage.count.mockResolvedValue(0);
      // A file without a documented schema: the type and headers only
      const file = await request(context.app.getHttpServer()).get(`/api/ontologies/${ID}/answers/usage/export`).set(authHeader(admin.accessToken) as any).expect(200);
      expect(file.headers).toMatchObject({ 'content-type': 'text/csv; charset=utf-8', 'x-usage-truncated': 'false', 'cache-control': 'no-store' });
    });
  });

  it('business domains: add, describe, list, the model record and an import (#1291)', async () => {
    const store = installBusinessStore(db);
    store.ontologies.set(ID, { id: ID, name: 'Ventas', status: 'ready', build: null, semanticModel: null });
    const at = '/api/ontologies/{id}/business';
    const params = { id: ID };
    const headers = (version: number) => ({ ...authHeader(admin.accessToken), 'If-Match': `"${version}"` });
    await matches('post', `${at}/domains`, 201, { params, credential: headers(0), body: { name: 'Finance', description: 'Money' } });
    await matches('post', `${at}/domains/describe`, 200, { params, credential: headers(1), body: { domain: 'Finance', description: null } });
    const listed = (await matches('get', `${at}/domains`, 200, { params })).data;
    expect(listed.domains).toEqual([{ name: 'Finance', concepts: 0, description: null }]);
    expect((await matches('get', at, 200, { params })).data.counts.domains).toBe(1);
    const body = { mode: 'merge', dryRun: true, ontology: { version: '0.3.0.dev0', name: 'ventas', concepts: [] } };
    expect((await matches('post', `${at}/import`, 200, { params, body })).data.domains).toEqual({ added: [], changed: [], removed: [] });
  });

  it('data gaps, with and without counts, and the file', async () => {
    const store = installBusinessStore(db);
    store.ontologies.set(ID, { id: ID, name: 'Ventas', status: 'ready', build: null, semanticModel: { name: 'ventas', model: { semantic_model: [{ datasets: [] }] } } });
    const at = '/api/ontologies/{id}/data-gaps';
    const params = { id: ID };
    const concept = { displayName: 'Supplier', domain: 'Buying', description: 'Who sells to us.', synonyms: [], attributes: [{ displayName: 'Risk level', valueKind: 'text' }], relationships: [] };
    await request(context.app.getHttpServer())
      .post(`/api/ontologies/${ID}/business/concepts/compose`)
      .set({ ...authHeader(admin.accessToken), 'If-Match': '"0"' } as any)
      .send(concept)
      .expect(201);

    db.dataAgentAnswerUsage.findFirst.mockResolvedValue(null);
    const plain = (await matches('get', at, 200, { params })).data;
    expect(plain).toMatchObject({ total: 2, countsRecorded: false, countsReason: 'nothing_recorded', domains: ['Buying'], summary: { olderAnswersNotCounted: false }, items: [{ questions: null, lastAskedAt: null }, { kind: 'attribute' }] });

    db.dataAgentAnswerUsage.findFirst.mockResolvedValue({ id: ID } as never);
    db.$queryRaw.mockImplementation(async (sql: any) => {
      const counts = { questions: 2, people: 1 };
      return sql.strings.join('?').includes('AS "lastAskedAt"') ? [{ ...counts, name: plain.items[1].name, lastAskedAt: new Date() }] : [counts];
    });
    const counted = (await matches('get', at, 200, { params, query: '?sort=people&kind=attribute' })).data;
    expect(counted).toMatchObject({ total: 1, countsReason: null, items: [{ questions: 2, people: 1 }], summary: { withoutData: 2, allItems: 2, questions: 2, people: 1, olderAnswersNotCounted: true } });
    await matches('get', at, 400, { params, query: '?kind=dataset' });

    const file = await request(context.app.getHttpServer()).get(`/api/ontologies/${ID}/data-gaps/export`).set(authHeader(admin.accessToken) as any).expect(200);
    expect(file.headers).toMatchObject({ 'content-type': 'text/csv; charset=utf-8', 'x-data-gaps-count': '2', 'x-data-gaps-total': '2', 'x-data-gaps-truncated': 'false', 'cache-control': 'no-store' });
    db.ontology.findUnique.mockResolvedValue(null);
    await matches('get', at, 404, { params });
  });

  it('review queue of answer feedback, with a query that can be saved and one that cannot', async () => {
    const item = (metadata: unknown) => ({
      ...prismaRow('DataAgentAnswerFeedback', { id: ID, chatId: ID, messageId: ID, ontologyId: ID, rating: 'down', reason: 'other', reviewStatus: 'open' }),
      message: { id: ID, status: 'complete', metadata, createdAt: new Date() },
      user: { id: OTHER, displayName: 'Lucía Herrera' },
      resolvedBy: null,
    });
    db.ontology.findUnique.mockResolvedValue({ id: ID });
    db.dataAgentAnswerFeedback.findMany.mockResolvedValue([
      item({ toolCalls: [{ name: 'query_database', args: { sql: 'SELECT 1' } }] }),
      item({ evidence: { queries: [{ sql: 'SELECT 2' }] } }),
    ]);
    db.dataAgentAnswerFeedback.count.mockResolvedValue(2);
    db.dataChatMessage.findMany.mockResolvedValue([]);
    db.dataAgentAnswerReview.findMany.mockResolvedValue([]);
    const { data } = await matches('get', '/api/ontologies/{id}/answer-feedback', 200, { params: { id: ID } });
    expect(data.items.map((i: any) => i.canSaveVerified.reason)).toEqual([null, 'no_sql']);
  });

  // Their services return loosely typed values, which the compiler cannot compare with the schema
  describe('responses the compiler cannot check', () => {
    const run = (values = {}) => semanticRun({ semanticModel: { id: ID, name: 'Sales' }, ...values });
    const provider = () => prismaRow('LlmProvider', { id: ID, type: 'openai', encryptedConfig: 'SECRET', createdByUser: null, updatedByUser: null });
    const dataImport = () => prismaRow('DataImport', { id: ID, sourceFileType: 'csv', connection: null, _count: { runs: 0 } });

    beforeEach(() => {
      db.semanticModelSource.findMany.mockResolvedValue([source()]);
      db.dataConnection.findMany.mockResolvedValue([connection()]);
    });

    it('runs of every model', async () => {
      db.semanticModelRun.findMany.mockResolvedValue([run()]);
      db.semanticModelRun.count.mockResolvedValue(1);
      expect((await matches('get', '/api/semantic-models/runs', 200)).data.runs).toHaveLength(1);
    });

    it('one run', async () => {
      db.semanticModelRun.findUnique.mockResolvedValue(run());
      const { progress } = (await matches('get', '/api/semantic-models/runs/{runId}', 200, { params: { runId: ID } })).data;
      expect(progress).toMatchObject({ kind: 'generate', startedBy: { id: OTHER, name: 'Lucía Herrera' }, profiledTables: 2, canCancel: true });
      expect(progress.relationships).toHaveLength(1);
      db.semanticModelRun.update.mockResolvedValue(run());
      await matches('post', '/api/semantic-models/runs/{runId}/cancel', 202, { params: { runId: ID } });

      const errorDetails = { contextTokens: 10, modelWindowTokens: 5 };
      db.semanticModelRun.findUnique.mockResolvedValue(run({ status: 'failed', progress: { errorCode: 'context_exceeds_model_window', errorDetails } }));
      const failed = (await matches('get', '/api/semantic-models/runs/{runId}', 200, { params: { runId: ID } })).data.progress;
      expect(failed).toMatchObject({ status: 'failed', errorDetails });
    });

    it('the context measure, whole and selected (SCE.5)', async () => {
      const path = '/api/semantic-models/context/measure';
      const window = jest.spyOn(context.module.get(LlmService, { strict: false }) as any, 'resolveModelName').mockResolvedValue('gpt-4o');
      const provider = jest.spyOn(context.module.get(LlmService, { strict: false }) as any, 'getDefaultProvider').mockResolvedValue('openai');
      const agent = jest.spyOn(context.module.get(AgentService, { strict: false }) as any, 'resolveAgentConfig').mockResolvedValue({ provider: 'openai', agentConfig: undefined });
      const whole = (await matches('post', path, 200, { body: { text: 'a', tables: 1, columns: 3 } })).data;
      expect(whole).toMatchObject({ mode: 'whole', limits: { windowTokens: 128_000, windowKnown: true, wholeTokens: 32_000, callTokens: 51_200 } });
      const selected = (await matches('post', path, 200, { body: { text: 'x'.repeat(200_000) } })).data;
      expect(selected).toMatchObject({ mode: 'selected', perRunTokensEstimate: null });
      window.mockResolvedValue('a-model-nobody-knows');
      expect((await matches('post', path, 200, { body: { text: 'a' } })).data).toMatchObject({ mode: null, limits: { windowTokens: 120_000, windowKnown: false } });
      for (const spy of [window, provider, agent]) spy.mockRestore();
    });

    it('a run whose report says how the calls read its context (SCE.5)', async () => {
      const report = {
        outcome: 'completed',
        context: {
          mode: 'selected', estimatedTokens: 96_000, windowTokens: 200_000, notes: { parts: 1 },
          files: { total: 2, read: 1, notRead: [{ partId: OTHER, code: 'NO_TEXT_LAYER' }] },
          sections: { total: 43, general: 1, targeted: 42 },
          steps: [{ step: 'describe_datasets', calls: 2, sent: 9, heldBack: 32 }],
          notInRun: { sections: 1, partIds: [ID], namesCode: null },
        },
      };
      db.semanticModelRun.findUnique.mockResolvedValue(run({ status: 'completed', report }));
      expect((await matches('get', '/api/semantic-models/runs/{runId}', 200, { params: { runId: ID } })).data.report).toEqual(report);
    });

    it('a regeneration that left ontologies out of date (#1386)', async () => {
      const regeneration = { scope: 'datasets', merge: { added: 1 }, outOfDateOntologies: [{ id: OTHER, name: 'Ventas' }] };
      db.semanticModelRun.findUnique.mockResolvedValue(run({ status: 'completed', report: { outcome: 'completed', regeneration } }));
      const { report } = (await matches('get', '/api/semantic-models/runs/{runId}', 200, { params: { runId: ID } })).data;
      expect(report.regeneration).toEqual({ ...regeneration, outOfDateOntologiesHidden: 0 });
    });

    it.each(['completed', 'interrupted', 'abandoned'])('a model whose last run is %s', async (outcome) => {
      db.semanticModel.findUnique.mockResolvedValue(model());
      db.semanticModelRun.findFirst.mockResolvedValue({ id: ID, report: { outcome } });
      const body = await matches('get', '/api/semantic-models/{id}', 200, { params: { id: ID } });
      expect(body.data.lastRun.outcome).toBe(outcome);
    });

    it('LLM providers', async () => {
      db.llmProvider.findMany.mockResolvedValue([provider()]);
      const body = await matches('get', '/api/llm/providers', 200);
      expect(body.data.providers).toHaveLength(1);
      db.llmProvider.findUnique.mockResolvedValue(provider());
      const one = await matches('get', '/api/llm/providers/{id}', 200, { params: { id: ID } });
      expect(JSON.stringify([body, one])).not.toContain('SECRET');
    });

    it('a test of LLM provider settings, with the proposal', async () => {
      const server = await startModelServer((asked) => {
        if (asked.body.response_format) return { status: 400 };
        return asked.body.tool_choice ? structuredReply(asked, { ok: true }) : { text: 'hello' };
      });
      try {
        const body = { type: 'openai_compatible', config: { baseUrl: server.baseUrl } };
        expect((await matches('post', '/api/llm/providers/test', 201, { body })).data.checks.toolCalling.status).toBe('skipped');
        const tested = await matches('post', '/api/llm/providers/test', 201, { body: { ...body, model: 'local-model' } });
        expect(tested.data.structuredOutputProposal).toBe('tool');
      } finally {
        await server.close();
      }
    });

    it('LLM models (#1390)', async () => {
      const encryptedConfig = encrypt(JSON.stringify({ apiKey: 'sk-SECRET' }), getEncryptionKey());
      const own = prismaRow('LlmProvider', { id: ID, type: 'openai', enabled: true, encryptedConfig });
      const checks = { connection: { status: 'passed' }, structuredOutput: { status: 'failed', message: 'no' }, toolCalling: { status: 'skipped' } };
      const steps = { router: { model: 'model-b', reasoningLevel: 'low', temperature: 0.1 }, sql: { lookupModel: 'model-c' } };
      const row = prismaRow('LlmModel', {
        id: OTHER, providerId: ID, model: 'model-a', isDefault: false, steps, contextWindow: 200_000, lastTestChecks: checks, testedFor: 'HASH',
        prices: { inputPerMTok: 1, cachedInputPerMTok: 0.1, outputPerMTok: 2 }, provider: { id: ID, name: 'Main' },
      });
      const bare = { ...row, steps: null, contextWindow: null, prices: null, lastTestChecks: null, lastTestedAt: null, lastTestResult: null, lastTestMessage: null, description: null };
      db.$transaction.mockImplementation((work: any) => work(db));
      db.llmProvider.findMany.mockResolvedValue([own]);
      db.llmProvider.findUnique.mockResolvedValue(own);
      db.llmModel.findMany.mockResolvedValue([row, bare]);
      // By name none, by id the row
      db.llmModel.findFirst.mockImplementation(async ({ where }: any) => (where.id ? row : null));
      db.llmModel.findUnique.mockResolvedValue({ ...row, isDefault: true });
      db.llmModel.aggregate.mockResolvedValue({ _max: { position: null } });
      db.llmModel.create.mockResolvedValue(bare);
      db.llmModel.update.mockResolvedValue(row);
      const params = { id: ID, modelId: OTHER };
      const models = '/api/llm/providers/{id}/models';

      const all = await matches('get', '/api/llm/providers', 200, { query: '?scope=all' });
      expect(all.data.providers[0].models).toHaveLength(2);
      const answers = [
        all,
        await matches('get', models, 200, { params }),
        await matches('post', models, 201, { params, body: { model: 'model-d', name: 'D' } }),
        await matches('patch', `${models}/{modelId}`, 200, { params, body: { name: 'New' } }),
        await matches('put', '/api/llm/default-model', 200, { body: { modelId: OTHER } }),
        await matches('get', '/api/llm/models', 200),
      ];
      expect(JSON.stringify(answers)).not.toMatch(/SECRET|HASH|testedFor/);
      // Whom it is shared with (#1392): every answer for administrators, not the last one
      const shown = answers.slice(0, -1).flatMap(({ data }) => data.models ?? data.providers?.flatMap((p: any) => p.models) ?? [data]);
      expect(shown.map((m: any) => m.sharedWith)).toEqual(Array(7).fill('administrators'));
      expect(answers.at(-1)!.data.models[0]).not.toHaveProperty('sharedWith');
      expect(answers.at(-1)!.data.models[0]).toMatchObject({ webSearch: expect.any(Boolean) });
      expect(answers.at(-1)!.data).toMatchObject({ defaultWebSearch: expect.any(Boolean) });
      await matches('delete', `${models}/{modelId}`, 204, { params });

      const works = async (reply: object) => ({ invoke: async () => ({ content: 'hello' }), withStructuredOutput: () => ({ invoke: async () => ({ raw: {}, parsed: { ok: true } }) }), bindTools: () => ({ invoke: async () => reply }) });
      const model = () => works({ tool_calls: [{ name: 'echo' }] }) as any;
      const spy = jest.spyOn(context.module.get(LlmService), 'getProviderTestModels').mockReturnValue({
        connection: model, structuredOutput: model, toolCalling: async () => ({ model: await model(), withoutReasoning: null }),
      } as any);
      expect((await matches('post', `${models}/test`, 201, { params, body: { model: 'model-d' } })).data.testToken).toEqual(expect.any(String));
      expect((await matches('post', `${models}/{modelId}/test`, 201, { params })).data).not.toHaveProperty('testToken');
      spy.mockRestore();
    });

    it('data imports', async () => {
      db.dataImport.findMany.mockResolvedValue([dataImport()]);
      db.dataImport.count.mockResolvedValue(1);
      expect((await matches('get', '/api/data-imports', 200)).data.items).toHaveLength(1);
      db.dataImport.findUnique.mockResolvedValue(dataImport());
      await matches('get', '/api/data-imports/{id}', 200, { params: { id: ID } });
      db.dataImport.update.mockResolvedValue(prismaRow('DataImport', { id: ID, sourceFileType: 'csv' }));
      await matches('patch', '/api/data-imports/{id}', 200, { params: { id: ID }, body: { name: 'New' } });
    });

    it('an Excel import, with the tables a run would make', async () => {
      const sheets = [{ name: 'Sales 2025' }, { name: 'Sales_2025' }].map((sheet) => ({ ...sheet, rowCount: 2, colCount: 1, hasMergedCells: false }));
      const excel = (values = {}) =>
        prismaRow('DataImport', { id: ID, sourceFileType: 'excel', parseResult: { type: 'excel', sheets }, connection: null, _count: { runs: 0 }, ...values });
      db.dataImport.findUnique.mockResolvedValue(excel());
      const known = await matches('get', '/api/data-imports/{id}', 200, { params: { id: ID } });
      expect(known.data.plannedTables).toEqual([
        { sheetName: 'Sales 2025', tableName: 'sales_2025' },
        { sheetName: 'Sales_2025', tableName: 'sales_2025_2' },
      ]);
      db.dataImport.findUnique.mockResolvedValue(excel({ parseResult: null }));
      const unknown = await matches('get', '/api/data-imports/{id}', 200, { params: { id: ID } });
      expect(unknown.data.plannedTables).toBeNull();

      const columns = [{ name: 'monto', type: 'BIGINT', unfitValues: 2 }];
      db.dataImport.findUnique.mockResolvedValue(excel({ outputTables: [{ tableName: 'ventas', s3Key: 'k', rowCount: 3, sizeBytes: 9, columns }] }));
      expect((await matches('get', '/api/data-imports/{id}', 200, { params: { id: ID } })).data.outputTables[0].columns).toEqual(columns);
    });

    it('runs of a data import', async () => {
      const steps = [
        { key: 'parsing', state: 'done', done: 2, total: 2, errorCode: null },
        { key: 'converting', state: 'running', done: 1, total: 2, errorCode: null },
        { key: 'uploading', state: 'waiting', done: null, total: null, errorCode: null },
        { key: 'connecting', state: 'waiting', done: null, total: null, errorCode: null },
      ];
      const importRun = (values = {}) =>
        heldRow('DataImportRun', {
          id: ID,
          importId: ID,
          status: 'converting',
          progress: { steps, rowsDone: 10 },
          createdByUser: { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null },
          ...values,
        });
      const progress = { kind: 'import', status: 'running', stepIndex: 2, stepCount: 4, rowsDone: 10, startedBy: { id: OTHER, name: 'Lucía Herrera' } };
      db.$transaction.mockImplementation((work: any) => work(db));
      db.dataImport.findUnique.mockResolvedValue({ ...dataImport(), runs: [importRun()] });
      const detail = await matches('get', '/api/data-imports/{id}', 200, { params: { id: ID } });
      expect(detail.data.liveRun).toMatchObject({ id: ID, progress });
      db.dataImport.findMany.mockResolvedValue([{ ...dataImport(), runs: [importRun()] }]);
      db.dataImport.count.mockResolvedValue(1);
      expect((await matches('get', '/api/data-imports', 200)).data.items[0].liveRun).toEqual(detail.data.liveRun);

      // One that runs, one that failed, and one from before runs had steps
      const failed = importRun({ status: 'failed', progress: { steps, rowsDone: 10, code: 'file_too_complex' } });
      const old = importRun({ status: 'completed', progress: { phase: 'connecting', tablesDone: 2, tablesTotal: 2, rowsDone: 10 }, createdByUser: null });
      db.dataImportRun.findMany.mockResolvedValue([importRun(), failed, old]);
      db.dataImportRun.count.mockResolvedValue(3);
      const { items } = (await matches('get', '/api/data-imports/{id}/runs', 200, { params: { id: ID } })).data;
      expect(items.map((item: any) => [item.progress.status, item.progress.errorCode])).toEqual([['running', null], ['failed', 'file_too_complex'], ['completed', null]]);
      db.dataImportRun.findUnique.mockResolvedValue(importRun());
      const run = await matches('get', '/api/data-imports/runs/{runId}', 200, { params: { runId: ID } });
      expect(run.data.progress).toMatchObject(progress);
      // The list says the same of a run as the run itself
      expect(Object.keys(items[0].progress)).toEqual(Object.keys(run.data.progress));
      db.dataImportRun.update.mockResolvedValue(importRun());
      await matches('post', '/api/data-imports/runs/{runId}/cancel', 202, { params: { runId: ID } });
      db.dataImport.findUnique.mockResolvedValue(dataImport());
      db.dataImportRun.deleteMany.mockResolvedValue({ count: 0 });
      db.dataImportRun.create.mockResolvedValue(importRun());
      await matches('post', '/api/data-imports/runs', 201, { body: { importId: ID } });
    });

    it('connected apps', async () => {
      db.oAuthGrant.findMany.mockResolvedValue([prismaRow('OAuthGrant', { userId: admin.id, client: prismaRow('OAuthClient') })]);
      expect((await matches('get', '/api/oauth/grants', 200)).data).toHaveLength(1);
    });
  });

  describe('benchmarks', () => {
    const KEY = 'knecta-fixture';
    const PACK = 'bird-minidev';
    const starter = { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null };
    const by = { id: OTHER, name: 'Lucía Herrera' };
    const step = (key: string) => ({ key, state: 'running', done: 1, total: 3, errorCode: null });
    const job = (slot: string, kind: string, key: string) =>
      heldRow('BenchmarkSuiteJob', { slot, kind, status: 'running', steps: [step(key)], startedByUser: starter });
    const install = (values = {}) => {
      const version = String(context.app.get(SuiteRegistry).getManifest(KEY).version);
      return prismaRow('BenchmarkSuiteInstall', { id: ID, suiteKey: KEY, suiteVersion: version, status: 'ready', generatedStatus: 'none', connectionId: ID, databaseName: 'fixture', jobs: [], ...values });
    };
    /** The answer is under test: nothing may reach a real database behind it. */
    const doNothing = (service: any, work: string) =>
      jest.spyOn(context.app.get<any>(service), work).mockImplementation(async (...args: any[]) => {
        await args.find((arg) => typeof arg?.end === 'function').end('completed');
      });

    beforeEach(() => {
      mockPrismaTransaction();
      db.auditEvent.create.mockResolvedValue({});
      db.benchmark.count.mockResolvedValue(0);
      db.benchmarkSuiteInstall.updateMany.mockResolvedValue({ count: 1 });
      db.benchmarkSuiteJob.updateMany.mockResolvedValue({ count: 1 });
      db.benchmarkSuiteJob.create.mockImplementation(async ({ data }: any) => heldRow('BenchmarkSuiteJob', { ...data, startedByUser: starter }));
    });

    afterEach(async () => {
      for (const service of [SuiteInstallService, GeneratedSemanticsService, PublicPackService, ComponentChecksService]) {
        for (const key of [KEY, PACK]) await context.app.get<any>(service).waitForIdle(key);
      }
      jest.restoreAllMocks();
    });

    it('suites, none installed and one being uninstalled', async () => {
      db.ontology.findMany.mockResolvedValue([]);
      db.benchmarkSuiteInstall.findMany.mockResolvedValue([install({ status: 'uninstalling', jobs: [job('suite', 'uninstall', 'delete_model')] })]);
      const { data } = await matches('get', '/api/benchmarks/suites', 200);
      expect(data.find((s: any) => s.key === KEY)).toMatchObject({ state: 'uninstalling', progress: { kind: 'uninstall', startedBy: by } });
      expect(data.some((s: any) => s.state === 'not_installed' && s.progress === null)).toBe(true);
    });

    it('a suite, with a job and without', async () => {
      const get = () => matches('get', '/api/benchmarks/suites/{key}', 200, { params: { key: KEY } });
      db.semanticModel.findUnique.mockResolvedValue(model());
      db.dataAgentAnswerFeedback.findMany.mockResolvedValue([]);
      db.dataAgentVerifiedQuery.findMany.mockResolvedValue([]);
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.ontologyFieldValueStat.findMany.mockResolvedValue([]);
      db.ontologyFieldValue.count.mockResolvedValue(0);
      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(
        install({ semanticModelId: ID, ontologyId: ID, generatedStatus: 'uninstalling', jobs: [job('suite', 'reload_data', 'load_data')] }),
      );
      expect((await get()).data).toMatchObject({ progress: { kind: 'reload_data', status: 'running' }, install: { generated: { status: 'uninstalling' } } });
      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(null);
      expect((await get()).data).toMatchObject({ state: 'not_installed', progress: null });
    });

    it.each([
      ['post', '/api/benchmarks/suites/{key}/install', 'runInstall', 'installing', 'install'],
      ['post', '/api/benchmarks/suites/{key}/reload-data', 'runReload', 'reloading', 'reload_data'],
      ['post', '/api/benchmarks/suites/{key}/restore', 'runRestore', 'restoring', 'restore'],
      ['delete', '/api/benchmarks/suites/{key}', 'runUninstall', 'uninstalling', 'uninstall'],
    ] as const)('%s %s', async (method, path, work, status, kind) => {
      doNothing(SuiteInstallService, work);
      db.dataConnection.findUnique.mockResolvedValue(connection());
      db.semanticModel.findMany.mockResolvedValue([]);
      db.semanticModelSource.findMany.mockResolvedValue([]);
      db.semanticModelRun.findMany.mockResolvedValue([]);
      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(install({ status: kind === 'install' ? 'failed' : 'ready', semanticModelId: ID, ontologyId: ID }));
      db.ontology.findMany.mockResolvedValue([]);
      const { data } = await matches(method, path, 202, { params: { key: KEY } });
      expect(data).toMatchObject({ key: KEY, status, progress: { kind, status: 'running', startedBy: by }, install: { status } });
    });

    it('generated semantics: read, started, reused and being removed', async () => {
      const path = '/api/benchmarks/suites/{key}/generated';
      const params = { key: KEY };
      const settings = { suiteKey: KEY, suiteVersion: '1', dataFingerprint: null, provider: 'openai', model: 'm', agentConfig: null };
      jest.spyOn(context.app.get(GeneratedSemanticsService), 'currentSettings').mockResolvedValue(settings);
      doNothing(GeneratedSemanticsService, 'runGeneration');
      doNothing(GeneratedSemanticsService, 'runRemoval');
      const { id, status, ...run } = prismaRow('SemanticModelRun');
      const shown = ['promptTokens', 'completionTokens', 'totalTokens', 'llmCalls', 'llmProvider', 'llmModel', 'startedAt', 'completedAt'];
      db.semanticModelRun.findUnique.mockResolvedValue({ id, status, ...Object.fromEntries(shown.map((key) => [key, run[key]])) });
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.ontology.findMany.mockResolvedValue([]);

      const stored = {
        generatedStatus: 'ready',
        generatedOntologyId: ID,
        generatedRunId: ID,
        generatedSettings: { ...settings, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, llmCalls: 1 }, cost: { usd: 0.1, known: true, unpricedModels: [] } },
      };
      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(install({ ...stored, jobs: [job('generated', 'generate', 'generate_model')] }));
      const read = await matches('get', path, 200, { params });
      expect(read.data).toMatchObject({ status: 'ready', progress: { kind: 'generate', startedBy: by }, usage: { llmCalls: 1 } });
      expect((await matches('post', path, 202, { params })).data).toMatchObject({ reused: false, progress: { kind: 'generate' } });
      await context.app.get(GeneratedSemanticsService).waitForIdle(KEY);

      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(install({ ...stored, generatedCacheKey: read.data.currentCacheKey }));
      expect((await matches('post', path, 202, { params })).data).toMatchObject({ reused: true, progress: null });

      const removing = install({ ...stored, generatedStatus: 'uninstalling', jobs: [job('generated', 'remove_generated', 'delete_ontology')] });
      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(removing).mockResolvedValueOnce(install(stored));
      expect((await matches('delete', path, 202, { params })).data).toMatchObject({ status: 'uninstalling', progress: { kind: 'remove_generated' } });
    });

    it('public packs: list, one, an install that is there already, and an uninstall', async () => {
      doNothing(PublicPackService, 'runUninstall');
      const params = { key: PACK };
      const pack = (values = {}) => install({ suiteKey: PACK, connectionId: null, ...values });
      const downloading = pack({ status: 'installing', jobs: [job('suite', 'pack_install', 'download')] });
      db.benchmarkSuiteInstall.findMany.mockResolvedValue([downloading]);
      const { data } = await matches('get', '/api/benchmarks/public-packs', 200);
      expect(data.find((p: any) => p.key === PACK)).toMatchObject({ state: 'installing', progress: { kind: 'pack_install', startedBy: by } });

      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(null);
      expect((await matches('get', '/api/benchmarks/public-packs/{key}', 200, { params })).data.progress).toBeNull();

      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(pack());
      const body = { acknowledgeSourceAndLicence: true };
      const again = await matches('post', '/api/benchmarks/public-packs/{key}/install', 202, { params, body });
      expect(again.data).toEqual({ key: PACK, status: 'ready', started: false, progress: null });
      const { data: removing } = await matches('delete', '/api/benchmarks/public-packs/{key}', 202, { params });
      expect(removing).toMatchObject({ status: 'uninstalling', deleteFiles: false, progress: { kind: 'pack_uninstall', startedBy: by } });
      await context.app.get(PublicPackService).waitForIdle(PACK);
    });

    it('a pack install that starts', async () => {
      doNothing(PublicPackService, 'runInstall');
      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(install({ suiteKey: PACK, status: 'failed' }));
      const { data } = await matches('post', '/api/benchmarks/public-packs/{key}/install', 202, { params: { key: PACK }, body: { acknowledgeSourceAndLicence: true } });
      expect(data).toMatchObject({ status: 'installing', started: true, progress: { kind: 'pack_install' } });
    });

    it('component checks: started, latest and one', async () => {
      const run = (values = {}) => heldRow('BenchmarkCheckRun', { id: ID, suiteKey: KEY, status: 'running', startedByUser: starter, ...values });
      const running = run({ steps: [step('join_paths')] });
      db.benchmarkCheckRun.findFirst.mockResolvedValue(running);
      const { data } = await matches('get', '/api/benchmarks/checks/latest', 200, { query: `?suite=${KEY}` });
      expect(data).toMatchObject({ status: 'running', progress: { kind: 'component_checks', startedBy: by } });

      const results = { checks: [{ name: 'join_paths', outcome: 'passed', total: 1, passed: 1, perQuestion: [] }], durationMs: 5, ontologyId: null };
      db.benchmarkCheckRun.findUnique.mockResolvedValue(run({ status: 'completed', completedAt: new Date(), results }));
      expect((await matches('get', '/api/benchmarks/checks/{id}', 200, { params: { id: ID } })).data.progress).toBeNull();

      db.benchmarkCheckRun.findFirst.mockResolvedValue(null);
      db.benchmarkSuiteInstall.findUnique.mockResolvedValue(null);
      db.benchmarkCheckRun.updateMany.mockResolvedValue({ count: 1 });
      db.benchmarkCheckRun.create.mockImplementation(async ({ data: row }: any) => run(row));
      const started = await matches('post', '/api/benchmarks/checks', 202, { body: { suite: KEY } });
      expect(started.data.progress).toMatchObject({ stepCount: 4, startedBy: by });
    });

    it('a benchmark on a registered model without a price: list, one, trials and scorecard (#1395)', async () => {
      const arm = { ref: 'arm-1', label: 'Large', provider: 'openai_compatible', model: 'model-a', modelId: OTHER, modelName: 'Large', mode: 'ontology', semantics: 'gold' };
      const row = prismaRow('Benchmark', {
        id: ID,
        suiteKey: KEY,
        status: 'completed',
        config: { questionIds: ['st_customer_count'], orderSeed: 1, arms: [arm], trialsPerQuestion: 1, budgetUsd: 20, trialTimeoutSeconds: 60 },
        settingsSnapshot: {},
        spentUsd: 0,
        totalTrials: 1,
        scorecard: null,
      });
      const trial = prismaRow('BenchmarkTrial', { id: OTHER, benchmarkId: ID, questionId: 'st_customer_count', category: 'single_table', armRef: 'arm-1', armLabel: 'Large', status: 'completed', verdict: 'pass', costUsd: null, costKnown: false });
      db.benchmark.findMany.mockResolvedValue([row]);
      db.benchmark.count.mockResolvedValue(1);
      db.benchmark.findUnique.mockResolvedValue(row);
      db.benchmark.updateMany.mockResolvedValue({ count: 1 });
      db.benchmarkTrial.findMany.mockResolvedValue([trial]);
      db.benchmarkTrial.count.mockResolvedValue(1);
      const params = { id: ID };
      const named = { spentUsd: null, costKnown: false, arms: [{ modelId: OTHER, modelName: 'Large' }] };
      expect((await matches('get', '/api/benchmarks', 200)).data.items).toMatchObject([named]);
      expect((await matches('get', '/api/benchmarks/{id}', 200, { params })).data).toMatchObject(named);
      expect((await matches('get', '/api/benchmarks/{id}/trials', 200, { params })).data.items).toMatchObject([{ costUsd: null, costKnown: false }]);
      expect((await matches('get', '/api/benchmarks/{id}/scorecard', 200, { params })).data.arms).toMatchObject([{ cost: { totalUsd: null, perCorrectUsd: null } }]);
    });
  });

  // Five fields everywhere, next to the older names that installed clients read
  describe('paged lists that also keep older fields', () => {
    const paging = { total: 41, page: 2, pageSize: 20, totalPages: 3 };
    const empty = { items: [], total: 0, page: 1, totalPages: 0 };
    const query = '?page=2&pageSize=20';

    it('files: `meta`, inside a body without the envelope `meta`', async () => {
      db.storageObject.findMany.mockResolvedValue([prismaRow('StorageObject', { id: ID, uploadedById: admin.id })]);
      db.storageObject.count.mockResolvedValue(41);
      const body = await matches('get', '/api/storage/objects', 200, { query });
      expect(Object.keys(body)).toEqual(['data']);
      expect(body.data).toEqual({ ...paging, items: [expect.objectContaining({ id: ID })], meta: { page: 2, pageSize: 20, totalItems: 41, totalPages: 3 } });

      db.storageObject.findMany.mockResolvedValue([]);
      db.storageObject.count.mockResolvedValue(0);
      const none = await matches('get', '/api/storage/objects', 200);
      expect(none.data).toEqual({ ...empty, pageSize: 20, meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 } });
    });

    describe('device sessions: `sessions` and `limit`', () => {
      const path = '/api/auth/device/sessions';
      beforeEach(() => {
        db.deviceCode.findMany.mockResolvedValue([{ ...prismaRow('DeviceCode', { id: ID, clientInfo: { deviceName: 'CLI' } }), refreshTokens: [] }]);
        db.deviceCode.count.mockResolvedValue(41);
      });

      it.each([
        ['', 1, 10, 5],
        ['?page=2&pageSize=20', 2, 20, 3],
        ['?page=2&limit=20', 2, 20, 3],
        ['?limit=5&pageSize=20', 1, 20, 3],
        ['?limit=5&pageSize=', 1, 5, 9],
        ['?limit=500', 1, 500, 1],
      ])('"%s"', async (asked, page, pageSize, totalPages) => {
        const { data } = await matches('get', path, 200, { query: asked });
        expect(data).toEqual({ items: [expect.objectContaining({ id: ID })], sessions: data.items, total: 41, page, pageSize, limit: pageSize, totalPages });
        expect(db.deviceCode.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: (page - 1) * pageSize, take: pageSize }));
      });

      it('none', async () => {
        db.deviceCode.findMany.mockResolvedValue([]);
        db.deviceCode.count.mockResolvedValue(0);
        expect((await matches('get', path, 200)).data).toEqual({ ...empty, sessions: [], pageSize: 10, limit: 10 });
      });
    });

    describe('runs of every semantic model: `runs`', () => {
      const path = '/api/semantic-models/runs';
      beforeEach(() => {
        db.semanticModelSource.findMany.mockResolvedValue([source()]);
        db.dataConnection.findMany.mockResolvedValue([connection()]);
        db.semanticModelRun.findMany.mockResolvedValue([prismaRow('SemanticModelRun', { id: ID, semanticModelId: ID, semanticModel: { id: ID, name: 'Sales' } })]);
        db.semanticModelRun.count.mockResolvedValue(41);
      });

      it.each([
        ['', 1, 20, 3],
        ['?page=2&pageSize=20&status=failed', 2, 20, 3],
        ['?page=&pageSize=&status=', 1, 20, 3],
        ['?pageSize=500', 1, 500, 1],
      ])('"%s"', async (asked, page, pageSize, totalPages) => {
        const { data } = await matches('get', path, 200, { query: asked });
        expect(data).toEqual({ items: [expect.objectContaining({ id: ID })], runs: data.items, total: 41, page, pageSize, totalPages });
        const where = asked.includes('failed') ? { status: 'failed' } : {};
        expect(db.semanticModelRun.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining(where), skip: (page - 1) * pageSize, take: pageSize }));
      });

      it.each(['?page=0', '?page=x', '?pageSize=0', '?pageSize=-1', '?status=nothing'])('refuses "%s"', (asked) => matches('get', path, 400, { query: asked }));
    });
  });

  describe('paged lists', () => {
    it('check-ups of the Ontology Doctor', async () => {
      db.ontology.findUnique.mockResolvedValue(ontology());
      db.ontologyDoctorRun.findMany.mockResolvedValue([]);
      db.ontologyDoctorRun.count.mockResolvedValue(41);
      const path = '/api/ontologies/{id}/doctor/runs';
      expect((await matches('get', path, 200, { params: { id: ID } })).data).toEqual({ items: [], total: 41, page: 1, pageSize: 50, totalPages: 1 });
      expect((await matches('get', path, 200, { params: { id: ID }, query: '?page=2&pageSize=20' })).data).toMatchObject({ page: 2, pageSize: 20, totalPages: 3 });
    });

    it('findings of a check-up', async () => {
      db.ontologyDoctorRun.findFirst.mockResolvedValue(prismaRow('OntologyDoctorRun', { id: ID, ontologyId: ID, status: 'completed' }));
      db.ontologyDoctorAcknowledgement.findMany.mockResolvedValue([]);
      db.ontologyDoctorFinding.findMany.mockResolvedValue([]);
      db.ontologyDoctorFinding.groupBy.mockResolvedValue([]);
      db.$queryRaw.mockImplementation(async (sql: any) => (sql.sql?.includes('AS total') ? [{ total: 41 }] : []));
      const { data } = await matches('get', '/api/ontologies/{id}/doctor/runs/{runId}/findings', 200, { params: { id: ID, runId: ID }, query: '?page=2&pageSize=20' });
      expect(data).toMatchObject({ items: [], total: 41, page: 2, pageSize: 20, totalPages: 3, groups: [] });
    });

    describe('tables read from the catalog', () => {
      const names = ['a', 'b', 'c', 'd', 'e'];
      beforeEach(() => {
        const discovery = context.module.get(DiscoveryService, { strict: false });
        jest.spyOn(discovery, 'supportsCatalog').mockResolvedValue(true);
        jest.spyOn(discovery, 'listSchemas').mockResolvedValue({ data: [{ name: 'public', database: 'db' }] } as any);
        const tables = names.map((name) => ({ name, schema: 'public', database: 'db', type: 'TABLE' as const }));
        jest.spyOn(discovery, 'listTables').mockResolvedValue({ data: tables } as any);
        jest.spyOn(discovery, 'searchTables').mockResolvedValue({ data: { items: tables, next: null, total: tables.length } });
      });
      afterEach(() => jest.restoreAllMocks());

      it('of all connections', async () => {
        db.dataConnection.findMany.mockResolvedValue([connection({ databaseName: 'db' })]);
        const query = `?connectionIds=${ID}&database=db&page=2&pageSize=2`;
        const { data } = await matches('get', '/api/catalog/tables', 200, { query });
        expect(data).toMatchObject({ total: 5, page: 2, pageSize: 2, totalPages: 3, partial: [] });
        expect(data.items.map((t: any) => t.name)).toEqual(['c', 'd']);
      });

      it('that are not in a semantic model', async () => {
        const dataset = { name: 'a', source: 'db.public.a', primary_key: ['id'], fields: [] };
        const stored = { ...model(), connectionId: ID, databaseName: 'db', model: { version: '0.1.1', semantic_model: [{ name: 'Sales', datasets: [dataset] }] } };
        db.semanticModel.findUnique.mockResolvedValue(stored);
        db.semanticModelSource.findMany.mockResolvedValue([{ ...source(), connectionId: ID, databaseName: 'db' }]);
        db.dataConnection.findMany.mockResolvedValue([connection({ databaseName: 'db' })]);
        const path = '/api/semantic-models/{id}/tables/available';
        const { data } = await matches('get', path, 200, { params: { id: ID }, query: '?page=2&pageSize=3' });
        expect(data).toMatchObject({ total: 4, page: 2, pageSize: 3, totalPages: 2, schema: 'public' });
        expect(data.items.map((t: any) => t.table)).toEqual(['e']);
        jest.spyOn(context.module.get(DiscoveryService, { strict: false }), 'listSchemas').mockResolvedValue({ data: [] } as any);
        const none = await matches('get', path, 200, { params: { id: ID } });
        expect(none.data).toMatchObject({ schema: null, items: [], total: 0, page: 1, pageSize: 50, totalPages: 0 });
      });
    });
  });

  describe('settings', () => {
    const phase = { model: 'm', reasoningLevel: 'low', temperature: 0 };
    const settings = () =>
      prismaRow('SystemSettings', {
        value: {
          ...DEFAULT_SYSTEM_SETTINGS,
          agentConfigs: { dataAgent: { openai: { ...phase, phases: { sql: phase } } }, semanticModel: { openai: { ...phase, phases: { describe: phase } } } },
          notifications: { email: { enabled: false }, sms: { enabled: false } },
        },
        updatedByUser: { id: admin.id, email: admin.email },
      });

    it('system settings, with every block', async () => {
      db.systemSettings.findUnique.mockResolvedValue(settings());
      const body = await matches('get', '/api/system-settings', 200);
      // A new block must be in the row above, or an optional one would go unnoticed
      expect(Object.keys(body.data)).toEqual(expect.arrayContaining(Object.keys(systemSettingsSchema.shape)));
      // #1562: returned complete also when the stored row has none
      expect(body.data.llm).toEqual({ openaiResponsesApi: { enabled: true }, azureOpenaiResponsesApi: { enabled: false } });
    });

    it('user settings', async () => {
      db.userSettings.findUnique.mockResolvedValue(prismaRow('UserSettings', { value: DEFAULT_USER_SETTINGS }));
      await matches('get', '/api/user-settings', 200);
    });

    it('user settings with a default model (#1393)', async () => {
      db.userSettings.findUnique.mockResolvedValue(
        prismaRow('UserSettings', { value: DEFAULT_USER_SETTINGS, defaultModelId: ID, defaultModelName: 'Fast' }),
      );
      expect((await matches('get', '/api/user-settings', 200)).data.defaultModelId).toBe(ID);
    });

    it('user settings with a time zone', async () => {
      db.userSettings.findUnique.mockResolvedValue(
        prismaRow('UserSettings', { value: { ...DEFAULT_USER_SETTINGS, timeZone: 'America/Mexico_City' } }),
      );
      const body = await matches('get', '/api/user-settings', 200);
      expect(body.data.timeZone).toBe('America/Mexico_City');
    });

    it('the current user, without and with a time zone', async () => {
      db.refreshToken.count.mockResolvedValue(1);
      expect((await matches('get', '/api/auth/me', 200)).data.timeZone).toBeNull();

      const found = db.user.findUnique.getMockImplementation();
      db.user.findUnique.mockImplementation(async (args: any) => ({
        ...(await found(args)),
        userSettings: { value: { ...DEFAULT_USER_SETTINGS, timeZone: 'Europe/Madrid' } },
      }));
      expect((await matches('get', '/api/auth/me', 200)).data.timeZone).toBe('Europe/Madrid');
    });

    it('state of the API reference', async () => {
      db.systemSettings.findUnique.mockResolvedValue(settings());
      await matches('get', '/api/api-docs/status', 200);
    });
  });

  describe('users and AI usage', () => {
    const user = () => ({ ...prismaRow('User', { id: ID, dailyTokenCap: 2_000_000 }), userRoles: [{ role: { name: 'viewer' } }], identities: [] });

    it('users: list with an invitation, get and update', async () => {
      db.user.findMany.mockResolvedValue([user()]);
      db.user.count.mockResolvedValue(1);
      db.allowedEmail.findMany.mockResolvedValue([prismaRow('AllowedEmail', { id: OTHER })]);
      db.allowedEmail.count.mockResolvedValue(1);
      db.$queryRaw.mockResolvedValue([{ ownerId: ID, total: 3 }]);
      const { items } = (await matches('get', '/api/users', 200)).data;
      expect(items.map((item: any) => item.dailyTokenCap)).toEqual([2_000_000, null]);
      expect(items.map((item: any) => item.ownedItemCount)).toEqual([3, 0]);

      const signedIn = db.user.findUnique.getMockImplementation();
      db.user.findUnique.mockImplementation(async (args: any) => (args.where.id === ID ? user() : signedIn?.(args)));
      db.user.update.mockResolvedValue(user());
      await matches('get', '/api/users/{id}', 200, { params: { id: ID } });
      await matches('patch', '/api/users/{id}', 200, { params: { id: ID }, body: { dailyTokenCap: 2_000_000 } });
    });

    it('token budgets: your own, one of a user and an unknown user', async () => {
      const signedIn = db.user.findUnique.getMockImplementation();
      db.user.findUnique.mockImplementation(async (args: any) => (args.where.id === ID ? user() : args.where.id === OTHER ? null : signedIn?.(args)));
      db.aiUsageEvent.aggregate.mockResolvedValue({ _sum: { totalTokens: 5 } });
      await matches('get', '/api/ai-usage/me/budget', 200);
      const { data } = await matches('get', '/api/ai-usage/users/{userId}/budget', 200, { params: { userId: ID } });
      expect(data).toMatchObject({ limit: 2_000_000, source: 'user', used: 5 });
      await matches('get', '/api/ai-usage/users/{userId}/budget', 404, { params: { userId: OTHER } });
    });

    it('usage statistics: everyone, one person, the list and your own', async () => {
      const day = usageDayOf(new Date());
      const signedIn = db.user.findUnique.getMockImplementation();
      db.user.findUnique.mockImplementation(async (args: any) => (args.where.id === ID ? user() : signedIn?.(args)));
      db.user.findUniqueOrThrow.mockResolvedValue(user());
      db.user.findMany.mockResolvedValue([user()]);
      db.user.count.mockResolvedValue(1);
      mockUsageLedger(db.aiUsageEvent, [usageRow(day, ID, { inputTokens: 5 }), usageRow(day, null, { embeddingTokens: 3 }, { kind: 'embedding' })]);
      expect((await matches('get', '/api/ai-usage/summary', 200)).data.person).toBeNull();
      const { data } = await matches('get', '/api/ai-usage/summary', 200, { query: `?userId=${ID}` });
      expect(data).toMatchObject({ totals: { totalTokens: 5 }, person: { userId: ID } });
      expect((await matches('get', '/api/ai-usage/users', 200)).data.items).toHaveLength(2);
      await matches('get', '/api/ai-usage/me', 200);
    });

    it('the usage export as JSON, each detail', async () => {
      const tokens = { inputTokens: 5, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, embeddingTokens: 0, totalTokens: 6 };
      const what = { feature: 'data_agent', provider: 'openai', model: 'gpt-5' };
      const cursor = { kind: 'chat', cursorTime: '2026-12-25 10:00:00+00', cursorId: ID, user_id: ID };
      const rows = {
        daily: { date: '2026-12-25', userEmail: null, calls: 1, ...tokens },
        daily_feature_model: { date: '2026-12-25', userEmail: 'lucia@example.com', ...what, calls: 1, ...tokens },
        calls: { occurredAt: '2026-12-25T10:00:00.000Z', userEmail: null, ...what, kind: 'chat', ...tokens, countsTowardCap: true, estimated: false },
      };
      db.llmProvider.findMany.mockResolvedValue([
        { type: 'openai', name: 'Main account', encryptedConfig: '', models: [{ id: ID, model: 'gpt-5', name: 'Fast model', steps: null }] },
      ]);
      for (const [detail, row] of Object.entries(rows)) {
        db.$queryRaw.mockImplementation(async (sql: any) => (sql.sql.includes('AS total') ? [{ total: 1 }] : [{ ...row, ...cursor }]));
        const body = await matches('get', '/api/ai-usage/export', 200, { query: `?format=json&detail=${detail}` });
        expect(body.rows).toEqual([detail === 'daily' ? row : { ...row, modelDisplayName: 'Fast model', providerName: 'Main account' }]);
      }
    });
  });

  it('groups: list, get, create, update, members, delete and the search for people and groups (#1376)', async () => {
    const params = { id: ID };
    const group = prismaRow('UserGroup', { id: ID, name: 'Finance', description: 'Numbers' });
    const person = { ...prismaRow('User', { id: OTHER }), userRoles: [{ role: { name: 'viewer' } }] };
    db.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join('');
      if (sql.includes('AS total')) return [{ total: 1 }];
      if (sql.includes('row_number')) return [{ groupId: ID, id: OTHER, displayName: 'Lucía Herrera' }];
      if (sql.includes('subjects')) return [{ kind: 'user', id: OTHER, name: 'Lucía Herrera', email: 'lucia@example.com', members: null }, { kind: 'group', id: ID, name: 'Finance', email: null, members: 1 }];
      return [{ id: ID }];
    });
    db.$executeRaw.mockResolvedValue(1);
    const row = { ...group, _count: { members: 1 } };
    db.userGroup.findMany.mockResolvedValue([row]);
    db.userGroup.findUnique.mockResolvedValue({ ...row, members: [{ user: person }] });
    db.userGroup.findUniqueOrThrow.mockResolvedValue(group);
    db.userGroup.create.mockResolvedValue(group);
    db.userGroup.delete.mockResolvedValue(group);
    db.userGroupMember.findMany.mockResolvedValue([]);
    db.userGroupMember.count.mockResolvedValue(1);
    db.accessGrant.groupBy.mockResolvedValue([{ groupId: ID, _count: { _all: 2 } }]);
    db.user.findMany.mockResolvedValue([{ id: OTHER }]);

    await matches('get', '/api/groups', 200);
    await matches('get', '/api/groups/{id}', 200, { params });
    await matches('post', '/api/groups', 201, { body: { name: 'Finance' } });
    await matches('patch', '/api/groups/{id}', 200, { params, body: { name: 'Sales' } });
    await matches('put', '/api/groups/{id}/members', 200, { params, body: { memberIds: [OTHER] } });
    await matches('put', '/api/groups/{id}/members', 422, { params, body: { memberIds: [ID] } });
    await matches('delete', '/api/groups/{id}', 204, { params });
    await matches('get', '/api/access/subjects', 200, { query: '?q=fi' });
  });

  it('access review: a page, and what the file needs (#1384)', async () => {
    const item = { type: 'ontology', id: ID };
    db.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join('');
      if (sql.includes('AS total FROM (')) return [{ total: 1 }];
      if (sql.includes('row_number')) return [
        { type: 'ontology', itemId: ID, id: OTHER, kind: 'user', subjectId: OTHER, name: 'Lucía Herrera', email: 'lucia@example.com', members: null, level: 'edit', total: 2 },
        { type: 'ontology', itemId: ID, id: ID, kind: 'group', subjectId: ID, name: 'Finance', email: null, members: 3, level: 'use', total: 2 },
      ];
      if (sql.includes('"ownerName"')) return [{ ...item, name: 'Sales', ownerId: OTHER, ownerName: 'Lucía Herrera', everyone: null, people: 4 }];
      if (sql.includes('AS named')) return [];
      return [item];
    });
    const { items } = (await matches('get', '/api/access/review', 200, { query: '?ownerId=none' })).data;
    expect(items).toMatchObject([{ grantCount: 2, peopleCount: 4, grants: [{ subject: { detail: 'lucia@example.com' } }, { subject: { detail: 3 } }] }]);
    await matches('get', '/api/access/review', 400, { query: '?subjectKind=user' });
  });

  describe('access (#1377)', () => {
    const owner = { id: OTHER, displayName: 'Lucía Herrera', providerDisplayName: null };
    const ITEMS = [
      ['connections', 'connections', () => db.dataConnection.findUnique.mockResolvedValue(connection())],
      ['semantic-models', 'semantic_model', () => db.semanticModel.findUnique.mockResolvedValue(model())],
      ['ontologies', 'ontology', () => db.ontology.findUnique.mockResolvedValue(ontology())],
    ] as const;
    let access: OpenAccessService;

    beforeEach(() => {
      access = context.module.get(AccessService, { strict: false }) as OpenAccessService;
    });
    afterEach(() => {
      access.levelFor = () => 'owner';
    });

    it.each(ITEMS)('%s: the Share routes, as owner and below, and their refusals', async (area) => {
      const at = `/api/${area}/{id}/access`;
      const params = { id: ID, grantId: OTHER };
      const grant = (values: Record<string, unknown>) => ({ ...prismaRow('AccessGrant', { level: 'use', ...values }), createdByUser: owner });
      db.accessGrant.findMany.mockResolvedValue([
        grant({ id: ID, subject: 'user', user: { ...owner, email: 'lucia@example.com' }, group: null }),
        grant({ id: ID, subject: 'group', user: null, group: { id: ID, name: 'Finance', _count: { members: 3 } } }),
        grant({ id: OTHER, subject: 'everyone', user: null, group: null, createdByUser: null }),
      ]);
      db.accessGrant.findFirst.mockResolvedValue(null);
      db.$transaction.mockImplementation((write: any) => write(db));
      // The lock of the item, then the row of the subject
      db.$queryRaw.mockResolvedValue([{ id: ID, ownerId: OTHER, status: 'ready' }]);
      db.user.count.mockResolvedValue(1);

      const full = (await matches('get', at, 200, { params })).data;
      expect(full).toMatchObject({ canShare: true, everyone: 'use', everyoneGrantId: OTHER });
      expect(full.grants.map((g: any) => g.subject.detail)).toEqual(['lucia@example.com', 3]);
      await matches('put', at, 200, { params, body: { subject: { kind: 'group', id: ID }, level: 'use' } });
      await matches('put', `${at}/owner`, 200, { params, body: { userId: ID } });
      await matches('delete', `${at}/{grantId}`, 404, { params });
      db.accessGrant.findFirst.mockResolvedValue(grant({ id: OTHER, subject: 'everyone' }));
      await matches('delete', `${at}/{grantId}`, 204, { params });
      db.user.count.mockResolvedValue(0);
      expect((await matches('put', `${at}/owner`, 422, { params, body: { userId: ID } })).code).toBe('OWNER_NOT_ALLOWED');

      access.levelFor = () => 'use';
      expect((await matches('get', at, 200, { params })).data).toEqual({ owner: null, myLevel: 'use', canShare: false });
      expect((await matches('delete', `${at}/{grantId}`, 403, { params })).code).toBe('ACCESS_LEVEL_REQUIRED');
      access.levelFor = () => null;
      await matches('get', at, 404, { params });
    });

    it('llm/models: the Share routes, with no owner and no route for one (#1392)', async () => {
      const at = '/api/llm/models/{id}/access';
      const params = { id: ID, grantId: OTHER };
      const everyone = { ...prismaRow('AccessGrant', { id: OTHER, subject: 'everyone', level: 'use' }), user: null, group: null, createdByUser: null };
      db.accessGrant.findMany.mockResolvedValue([everyone]);
      db.accessGrant.findFirst.mockResolvedValue(everyone);
      db.llmModel.findUnique.mockResolvedValue({ isDefault: true });
      db.$transaction.mockImplementation((write: any) => write(db));
      db.$queryRaw.mockResolvedValue([{ ownerId: null }]);

      expect((await matches('get', at, 200, { params })).data).toEqual({ owner: null, myLevel: 'owner', canShare: true, isDefault: true, everyone: 'use', everyoneGrantId: OTHER, grants: [] });
      await matches('put', at, 200, { params, body: { subject: { kind: 'everyone' }, level: 'use' } });
      expect((await matches('put', at, 422, { params, body: { subject: { kind: 'everyone' }, level: 'edit' } })).code).toBe('LEVEL_NOT_ALLOWED');
      await matches('delete', `${at}/{grantId}`, 204, { params });
      access.levelFor = () => null;
      await matches('get', at, 404, { params });
    });

    it.each(ITEMS)('%s: the list and the detail carry `access`', async (area, type, mock) => {
      mock();
      const delegate = { connections: db.dataConnection, semantic_model: db.semanticModel, ontology: db.ontology }[type];
      const row = await delegate.findUnique();
      delegate.findMany.mockResolvedValue([row]);
      delegate.count.mockResolvedValue(1);
      for (const level of ['owner', 'use'] as const) {
        access.levelFor = () => level;
        const expected = { level, owner: null, ...(level === 'owner' && { shared: 'private' }) };
        expect((await matches('get', `/api/${area}/{id}`, 200, { params: { id: ID } })).data.access).toEqual({
          ...expected,
          // What the connections of the model add for the person (ACC.5): `missingSources` with `edit` only
          ...(type === 'semantic_model' && (level === 'owner' ? { canReadWarehouse: true, missingSources: [] } : { canReadWarehouse: true })),
        });
        expect((await matches('get', `/api/${area}`, 200)).data.items[0].access).toEqual(expected);
      }
    });

    it('a semantic model says which connections an editor lacks, and a refused change names their keys (ACC.5)', async () => {
      const credential = authHeader((await createMockContributorUser(context)).accessToken);
      const row = model();
      db.semanticModel.findUnique.mockResolvedValue({ ...row, model: { version: '0.1.1', semantic_model: [{ name: 's', datasets: [{ name: 'orders', source: 'db.public.orders', fields: [] }] }] }, sources: [{ key: 'shop', connectionId: ID, databaseName: 'db', position: 0, connection: { name: 'Shop', dbType: 'postgresql' } }] });
      db.dataConnection.findMany.mockResolvedValue([{ id: ID, owner: { displayName: 'Ana Pérez', providerDisplayName: null } }]);
      access.levelFor = (type) => (type === 'connection' ? null : 'edit');
      expect((await matches('get', '/api/semantic-models/{id}', 200, { params: { id: ID }, credential })).data.access).toEqual({
        level: 'edit',
        owner: null,
        canReadWarehouse: false,
        missingSources: [{ sourceKey: 'shop', connectionName: 'Shop', ownerName: 'Ana Pérez' }],
      });
      expect(await matches('get', '/api/semantic-models/{id}/drift', 403, { params: { id: ID }, credential })).toMatchObject({
        code: 'CONNECTION_ACCESS_REQUIRED',
        details: { sourceKeys: ['shop'] },
      });
    });
  });

  describe('errors', () => {
    it('no credential', () => matches('get', '/api/connections', 401, { credential: {} }));
    it('a body that does not validate', () => matches('post', '/api/connections', 400, { body: {} }));
    it('the OAuth form of an OAuth endpoint', () => matches('post', '/api/oauth/token', 400, { body: { grant_type: 'nothing' }, credential: {} }));
    it('the OAuth form of a device that polls', async () => {
      db.deviceCode.findFirst.mockResolvedValue(null);
      db.deviceCode.findUnique.mockResolvedValue(null);
      const body = await matches('post', '/api/auth/device/token', 400, { body: { deviceCode: 'unknown' }, credential: {} });
      expect(body).toHaveProperty('error_description');
    });
  });

  it('documents no job column', () => {
    const { components } = buildOpenApiDocument(context.app);
    const named = Object.entries<any>(components!.schemas!).flatMap(([name, schema]) =>
      JOB_COLUMNS.filter((column) => JSON.stringify(schema).includes(`"${column}"`)).map((column) => `${name}.${column}`),
    );
    expect(named).toEqual([]);
  });

  it('would report an extra field, a missing one and an undocumented status', () => {
    const body = { data: { accessToken: 'a', leak: 1 }, meta: { timestamp: new Date().toISOString() } };
    const problems = schemas.problems('post', '/api/auth/refresh', 200, body);
    expect(problems.join('\n')).toContain('(leak)');
    expect(problems.join('\n')).toContain("'expiresIn'");
    expect(schemas.problems('post', '/api/auth/refresh', 418, body)).toEqual(['POST /api/auth/refresh 418: the status is not documented']);
  });
});
