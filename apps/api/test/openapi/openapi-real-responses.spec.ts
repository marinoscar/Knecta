import { randomBytes } from 'crypto';
import request from 'supertest';
import { systemSettingsSchema } from '../../src/common/schemas/settings.schema';
import { DiscoveryService } from '../../src/discovery/discovery.service';
import { DEFAULT_SYSTEM_SETTINGS, DEFAULT_USER_SETTINGS } from '../../src/common/types/settings.types';
import { DiscoveryService } from '../../src/discovery/discovery.service';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, type TestUser } from '../helpers/auth-mock.helper';
import { prismaRow } from '../helpers/prisma-row.helper';
import { ResponseSchemas } from '../helpers/response-schema.helper';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const OTHER = '123e4567-e89b-42d3-a456-426614174999';

/**
 * What the API sends, compared strictly with the API reference: a missing
 * field, an extra one or another type fails. The rows of the mocked database
 * hold every column, so a column that a service lets out shows up here.
 */
describe('Real responses match the API reference', () => {
  let context: TestContext;
  let schemas: ResponseSchemas;
  let admin: TestUser;
  let db: any;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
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
    method: 'get' | 'post' | 'patch' | 'delete',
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
  const ontology = () => prismaRow('Ontology', { id: ID, status: 'ready', semanticModel: { name: 'Sales', status: 'ready' }, builds: [], build: null });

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
    });
    afterEach(() => jest.restoreAllMocks());

    it('databases, all of them or the saved one alone', async () => {
      const all = await matches('get', PATH, 200, { params: { id: ID } });
      expect(all.data).toEqual({ databases: [{ name: 'inventario' }, { name: 'ventas', default: true }], listing: { status: 'complete' } });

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

    it('runs of a model', async () => {
      db.semanticModel.findUnique.mockResolvedValue(model());
      db.semanticModelSource.findMany.mockResolvedValue([source()]);
      db.dataConnection.findMany.mockResolvedValue([connection()]);
      db.semanticModelRun.findMany.mockResolvedValue([prismaRow('SemanticModelRun', { semanticModelId: ID })]);
      expect((await matches('get', '/api/semantic-models/{id}/runs', 200, { params: { id: ID } })).data).toHaveLength(1);
    });

    it('unknown model', async () => {
      db.semanticModel.findUnique.mockResolvedValue(null);
      await matches('get', '/api/semantic-models/{id}', 404, { params: { id: OTHER } });
    });
  });

  describe('ontologies', () => {
    beforeEach(() => {
      db.ontologyBuild.findMany.mockResolvedValue([
        prismaRow('OntologyBuild', {
          ontologyId: ID,
          status: 'running',
          steps: [{ key: 'load_graph', state: 'running', done: 1, total: 3, errorCode: null }],
        }),
      ]);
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

    it('unknown ontology', async () => {
      db.ontology.findUnique.mockResolvedValue(null);
      db.ontology.findFirst.mockResolvedValue(null);
      await matches('get', '/api/ontologies/{id}', 404, { params: { id: OTHER } });
    });
  });

  describe('Data Agent chats', () => {
    const chat = () => prismaRow('DataChat', { id: ID, ownerId: admin.id, ontology: { name: 'Sales', status: 'ready', dataAgentEnabled: true } });
    const message = (values: object) => prismaRow('DataChatMessage', { chatId: ID, status: 'complete', ...values });

    it('list', async () => {
      db.dataChat.findMany.mockResolvedValue([{ ...chat(), messages: [{ status: 'complete', metadata: {} }] }]);
      db.dataChat.count.mockResolvedValue(1);
      expect((await matches('get', '/api/data-agent/chats', 200)).data.items[0].lastAnswer).not.toBeNull();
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

    it('unknown chat', async () => {
      db.dataChat.findFirst.mockResolvedValue(null);
      await matches('get', '/api/data-agent/chats/{id}', 404, { params: { id: OTHER } });
    });

    it('delete', async () => {
      db.dataChat.findFirst.mockResolvedValue({ ...chat(), messages: [] });
      await matches('delete', '/api/data-agent/chats/{id}', 204, { params: { id: ID } });
    });
  });

  // Their services return loosely typed values, which the compiler cannot compare with the schema
  describe('responses the compiler cannot check', () => {
    const run = () => prismaRow('SemanticModelRun', { id: ID, semanticModelId: ID, semanticModel: { id: ID, name: 'Sales' } });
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
      await matches('get', '/api/semantic-models/runs/{runId}', 200, { params: { runId: ID } });
    });

    it('LLM providers', async () => {
      db.llmProvider.findMany.mockResolvedValue([provider()]);
      const body = await matches('get', '/api/llm/providers', 200);
      expect(body.data.providers).toHaveLength(1);
      db.llmProvider.findUnique.mockResolvedValue(provider());
      const one = await matches('get', '/api/llm/providers/{id}', 200, { params: { id: ID } });
      expect(JSON.stringify([body, one])).not.toContain('SECRET');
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

    it('connected apps', async () => {
      db.oAuthGrant.findMany.mockResolvedValue([prismaRow('OAuthGrant', { userId: admin.id, client: prismaRow('OAuthClient') })]);
      expect((await matches('get', '/api/oauth/grants', 200)).data).toHaveLength(1);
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
        expect(db.semanticModelRun.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, skip: (page - 1) * pageSize, take: pageSize }));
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
        jest.spyOn(discovery, 'listTables').mockResolvedValue({ data: names.map((name) => ({ name, schema: 'public', database: 'db', type: 'TABLE' })) } as any);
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
    });

    it('user settings', async () => {
      db.userSettings.findUnique.mockResolvedValue(prismaRow('UserSettings', { value: DEFAULT_USER_SETTINGS }));
      await matches('get', '/api/user-settings', 200);
    });

    it('state of the API reference', async () => {
      db.systemSettings.findUnique.mockResolvedValue(settings());
      await matches('get', '/api/api-docs/status', 200);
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

  it('would report an extra field, a missing one and an undocumented status', () => {
    const body = { data: { accessToken: 'a', leak: 1 }, meta: { timestamp: new Date().toISOString() } };
    const problems = schemas.problems('post', '/api/auth/refresh', 200, body);
    expect(problems.join('\n')).toContain('(leak)');
    expect(problems.join('\n')).toContain("'expiresIn'");
    expect(schemas.problems('post', '/api/auth/refresh', 418, body)).toEqual(['POST /api/auth/refresh 418: the status is not documented']);
  });
});
