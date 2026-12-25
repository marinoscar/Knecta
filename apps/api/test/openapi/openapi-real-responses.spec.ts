import { randomBytes } from 'crypto';
import request from 'supertest';
import { systemSettingsSchema } from '../../src/common/schemas/settings.schema';
import { JOB_COLUMNS } from '../../src/common/jobs/job-columns';
import { DEFAULT_SYSTEM_SETTINGS, DEFAULT_USER_SETTINGS } from '../../src/common/types/settings.types';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, type TestUser } from '../helpers/auth-mock.helper';
import { prismaRow } from '../helpers/prisma-row.helper';
import { ResponseSchemas } from '../helpers/response-schema.helper';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';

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
    { params = {}, body, credential = authHeader(admin.accessToken) }: { params?: Record<string, string>; body?: object; credential?: object } = {},
  ) {
    const url = path.replace(/\{(\w+)\}/g, (_, name) => params[name]);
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
      db.semanticModelRun.findMany.mockResolvedValue([heldRow('SemanticModelRun', { semanticModelId: ID })]);
      expect((await matches('get', '/api/semantic-models/{id}/runs', 200, { params: { id: ID } })).data).toHaveLength(1);
    });

    it('unknown model', async () => {
      db.semanticModel.findUnique.mockResolvedValue(null);
      await matches('get', '/api/semantic-models/{id}', 404, { params: { id: OTHER } });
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

    it('unknown ontology', async () => {
      db.ontology.findUnique.mockResolvedValue(null);
      db.ontology.findFirst.mockResolvedValue(null);
      await matches('get', '/api/ontologies/{id}', 404, { params: { id: OTHER } });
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
    const run = () => heldRow('SemanticModelRun', { id: ID, semanticModelId: ID, semanticModel: { id: ID, name: 'Sales' } });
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
      db.semanticModelRun.update.mockResolvedValue(run());
      await matches('post', '/api/semantic-models/runs/{runId}/cancel', 201, { params: { runId: ID } });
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

    it('data imports', async () => {
      db.dataImport.findMany.mockResolvedValue([dataImport()]);
      db.dataImport.count.mockResolvedValue(1);
      expect((await matches('get', '/api/data-imports', 200)).data.items).toHaveLength(1);
      db.dataImport.findUnique.mockResolvedValue(dataImport());
      await matches('get', '/api/data-imports/{id}', 200, { params: { id: ID } });
      db.dataImport.update.mockResolvedValue(prismaRow('DataImport', { id: ID, sourceFileType: 'csv' }));
      await matches('patch', '/api/data-imports/{id}', 200, { params: { id: ID }, body: { name: 'New' } });
    });

    it('runs of a data import', async () => {
      const importRun = () => heldRow('DataImportRun', { id: ID, importId: ID, progress: { phase: 'converting', tablesDone: 1, tablesTotal: 2, rowsDone: 10 } });
      db.$transaction.mockImplementation((work: any) => work(db));
      db.dataImport.findUnique.mockResolvedValue({ ...dataImport(), runs: [importRun()] });
      const detail = await matches('get', '/api/data-imports/{id}', 200, { params: { id: ID } });
      expect(detail.data.liveRun.id).toBe(ID);

      db.dataImportRun.findMany.mockResolvedValue([importRun()]);
      db.dataImportRun.count.mockResolvedValue(1);
      expect((await matches('get', '/api/data-imports/{id}/runs', 200, { params: { id: ID } })).data.items).toHaveLength(1);
      db.dataImportRun.findUnique.mockResolvedValue(importRun());
      await matches('get', '/api/data-imports/runs/{runId}', 200, { params: { runId: ID } });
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
