import { randomBytes } from 'crypto';
import request from 'supertest';
import { systemSettingsSchema } from '../../src/common/schemas/settings.schema';
import { ComponentChecksService } from '../../src/benchmarks/checks/component-checks.service';
import { GeneratedSemanticsService } from '../../src/benchmarks/generated/generated-semantics.service';
import { PublicPackService } from '../../src/benchmarks/public-packs/public-pack.service';
import { SuiteInstallService } from '../../src/benchmarks/suites/suite-install.service';
import { SuiteRegistry } from '../../src/benchmarks/suites/suite-registry';
import { JOB_COLUMNS } from '../../src/common/jobs/job-columns';
import { DEFAULT_SYSTEM_SETTINGS, DEFAULT_USER_SETTINGS } from '../../src/common/types/settings.types';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, type TestUser } from '../helpers/auth-mock.helper';
import { prismaRow } from '../helpers/prisma-row.helper';
import { ResponseSchemas } from '../helpers/response-schema.helper';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';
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
    const url = path.replace(/\{(\w+)\}/g, (_, name) => params[name]);
    const response = await request(context.app.getHttpServer())[method](url + query).set(credential as any).send(body);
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
