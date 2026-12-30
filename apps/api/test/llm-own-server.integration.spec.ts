/**
 * A model server of one's own (#1389) through the routes: the real provider
 * and model services and the real encryption, against a stub server on
 * 127.0.0.1. PostgreSQL is a mock that keeps one row.
 */
import { randomBytes, randomUUID } from 'crypto';
import request from 'supertest';
import { TestContext, closeTestApp, createTestApp } from './helpers/test-app.helper';
import { authHeader, createMockAdminUser, createMockContributorUser } from './helpers/auth-mock.helper';
import {
  PUBLIC_ENVIRONMENT,
  recordConnections,
  startModelServer,
  structuredReply,
  useEnvironment,
  type ModelServerStub,
  type StubReply,
  type StubRequest,
} from './helpers/model-server.stub';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

const KEY = 'own-server-key-1234';
const HEADER = 'own-header-value-5678';
const SECRETS = new RegExp(`${KEY}|${HEADER}`);
const MASK = '********';

/** Answers each check of the test as a good server does. */
function goodServer(asked: StubRequest): StubReply {
  const { response_format: format, tool_choice: choice, tools } = asked.body;
  if (format || choice) return structuredReply(asked, { ok: true });
  if (tools) return { tool: { name: tools[0].function.name, args: { text: 'hello' } } };
  return { text: 'hello' };
}

describe('LLM providers: a model server of one\'s own (integration)', () => {
  let context: TestContext;
  let stub: ModelServerStub;
  let reply: (asked: StubRequest) => StubReply;
  let admin: { accessToken: string };
  let row: any;
  let output: string[];
  let restoreEnvironment: () => void;
  let restoreOutput: () => void;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });
  afterAll(async () => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    reply = goodServer;
    stub = await startModelServer((asked) => reply(asked));
    admin = await createMockAdminUser(context);
    row = null;
    const { llmProvider, llmModel } = context.prismaMock as any;
    const write = ({ data }: any) => (row = { id: randomUUID(), createdAt: new Date(), updatedAt: new Date(), enabled: true, isDefault: false, modelsUpgradePending: false, ...row, ...data });
    llmProvider.create.mockImplementation(async (args: any) => write(args));
    llmProvider.update.mockImplementation(async (args: any) => write(args));
    llmProvider.findUnique.mockImplementation(async ({ where }: any) => (row && where.id === row.id ? { ...row } : null));
    llmProvider.findMany.mockImplementation(async () => (row ? [{ ...row }] : []));
    llmModel.findMany.mockResolvedValue([]);
    restoreEnvironment = useEnvironment(PUBLIC_ENVIRONMENT);
    output = [];
    const spies = [process.stdout, process.stderr].map((stream) =>
      jest.spyOn(stream, 'write').mockImplementation((text: any) => (output.push(String(text)), true)),
    );
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      spies.push(jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void output.push(args.map(String).join(' '))) as never);
    }
    restoreOutput = () => spies.forEach((spy) => spy.mockRestore());
  });
  afterEach(async () => {
    restoreOutput();
    restoreEnvironment();
    await stub.close();
    // Whatever a test did: no log line, audit row or stored text in clear holds a secret
    expect(output.join('\n')).not.toMatch(SECRETS);
    expect(JSON.stringify((context.prismaMock as any).auditEvent.create.mock.calls)).not.toMatch(SECRETS);
    expect(JSON.stringify(row)).not.toMatch(SECRETS);
  });

  const call = async (method: 'post' | 'patch' | 'get', path: string, body?: object) => {
    const response = await (request(context.app.getHttpServer()) as any)[method](`/api/llm/providers${path}`)
      .set(authHeader(admin.accessToken))
      .send(body);
    expect(response.text).not.toMatch(SECRETS);
    return response;
  };
  const config = (over: object = {}) => ({ baseUrl: `${stub.baseUrl}/`, apiKey: KEY, headers: { 'X-Team': HEADER }, ...over });
  const create = (over: object = {}) => call('post', '', { type: 'openai_compatible', name: 'Own server', config: config(over) });
  const test = (body: object) => call('post', '/test', { type: 'openai_compatible', ...body });

  describe('saving', () => {
    it('stores the address without its last slash, and returns the names of the headers only', async () => {
      const { status, body } = await create({ unknown: 'x' });
      expect(status).toBe(201);
      expect(body.data.config).toEqual({ baseUrl: stub.baseUrl, apiKey: MASK, headers: { 'X-Team': MASK } });
      const read = await call('get', `/${row.id}`);
      expect(read.body.data.config).toEqual(body.data.config);
    });

    it.each([
      [{ baseUrl: 'http://169.254.169.254/v1' }, 'Link-local'],
      [{ baseUrl: 'http://[::ffff:a9fe:a9fe]/v1' }, 'Link-local'],
      [{ baseUrl: 'http://2852039166/v1' }, 'Link-local'],
      [{ baseUrl: 'https://user:pass@models.example.internal' }, 'user name or password'],
      [{ baseUrl: undefined }, ''],
      [{ apiKey: MASK }, 'No value is stored'],
      [{ headers: { 'X-Team': MASK } }, 'No value is stored'],
      [{ headers: { Host: 'a' } }, 'Knecta sets this header itself'],
      [{ headers: { 'X-A': 'a', 'x-a': 'b' } }, 'given twice'],
      [{ headers: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`X-${i}`, 'v'])) }, 'At most 10 headers'],
      [{ headers: { 'X-A': 'a\r\nX-B: b' } }, 'ASCII'],
    ])('refuses %j', async (over, message) => {
      const response = await create(over);
      expect(response.status).toBe(400);
      expect(response.text).toContain(message);
      expect(row).toBeNull();
    });

    it('an edit keeps masked secrets, and asks for them again with another address', async () => {
      await create();
      const kept = { baseUrl: stub.baseUrl, apiKey: MASK, headers: { 'X-Team': MASK }, structuredOutput: 'tool' };
      expect((await call('patch', `/${row.id}`, { config: kept })).status).toBe(200);
      const before = row.encryptedConfig;

      const moved = { ...kept, baseUrl: 'https://elsewhere.example.com/v1' };
      expect((await call('patch', `/${row.id}`, { config: moved })).text).toContain('config.apiKey: enter the value again');
      expect((await call('patch', `/${row.id}`, { config: { ...moved, apiKey: 'typed' } })).text).toContain('config.headers.X-Team: enter the value again');
      expect((await call('patch', `/${row.id}`, { config: { baseUrl: moved.baseUrl } })).status).toBe(400);
      expect(row.encryptedConfig).toBe(before);

      // The kept values are the real ones, not the mask
      await test({ config: kept, providerId: row.id });
      expect(stub.requests.at(-1)!.headers).toMatchObject({ authorization: `Bearer ${KEY}`, 'x-team': HEADER });
    });
  });

  describe('POST /api/llm/providers/test', () => {
    it('needs llm_providers:write', async () => {
      const contributor = await createMockContributorUser(context);
      const post = () => request(context.app.getHttpServer()).post('/api/llm/providers/test').send({ type: 'openai_compatible', config: config() });
      await post().expect(401);
      await post().set(authHeader(contributor.accessToken)).expect(403);
      expect(stub.requests).toEqual([]);
    });

    it('without a model reads the list of models only, and stores nothing', async () => {
      const connections = recordConnections();
      const { status, body } = await test({ config: config() });
      connections.stop();
      expect(status).toBe(201);
      expect(body.data).toMatchObject({ success: true, message: 'The server answers and offers 1 model.', checks: { connection: { status: 'passed' }, toolCalling: { status: 'skipped' } } });
      expect(stub.requests.map(({ method, path }) => `${method} ${path}`)).toEqual(['GET /v1/models']);
      expect([...connections.hosts].filter((host) => !/^(localhost|127\.0\.0\.1):/.test(host) || host.endsWith(`:${stub.port}`))).toEqual([`127.0.0.1:${stub.port}`]);
      expect(row).toBeNull();
    });

    it('with a model runs the three checks on it', async () => {
      const { body } = await test({ config: config(), model: 'local-model' });
      expect(body.data).toEqual({
        success: true,
        message: 'Connection successful',
        checks: { connection: { status: 'passed' }, structuredOutput: { status: 'passed' }, toolCalling: { status: 'passed' } },
      });
      expect(new Set(stub.completions().map((asked) => asked.body.model))).toEqual(new Set(['local-model']));
      expect(stub.completions()[1].body.response_format.type).toBe('json_schema');
      expect(row).toBeNull();
    });

    it.each([
      ['json_schema', 'tool', ['json_schema', 'tool']],
      ['json_schema', 'json_object', ['json_schema', 'tool', 'json_object']],
      ['json_object', 'json_schema', ['json_object', 'json_schema']],
    ])('with %s refused, proposes %s, the first that works', async (configured, works, order) => {
      const wayOf = ({ body }: StubRequest) => body.response_format?.type ?? (body.tool_choice ? 'tool' : null);
      reply = (asked) => (wayOf(asked) && wayOf(asked) !== works ? { status: 400, body: { error: { message: 'unsupported' } } } : goodServer(asked));
      const { body } = await test({ config: config({ structuredOutput: configured }), model: 'local-model' });
      expect(body.data.structuredOutputProposal).toBe(works);
      expect(body.data.checks.structuredOutput).toMatchObject({ status: 'failed', message: expect.stringContaining(`It works with "${works}"`) });
      expect(stub.completions().map(wayOf).filter(Boolean)).toEqual(order);
    });

    it('a server without tool calling fails that check, and says what to do', async () => {
      reply = (asked) => (asked.body.tools ? { status: 400, body: { error: { message: `no tools here ${KEY}` } } } : goodServer(asked));
      const { body } = await test({ config: config(), model: 'local-model' });
      expect(body.data.success).toBe(true);
      expect(body.data.checks.toolCalling.status).toBe('failed');
      expect(body.data.checks.toolCalling.message).toContain('The Data Agent needs function tools: choose a model that can call them');
      expect(body.data).not.toHaveProperty('structuredOutputProposal');
    });

    it('a failed test names the status and a reason, never the body', async () => {
      reply = () => ({ status: 401, body: { error: { message: `Invalid key ${KEY}, INTERNAL-DETAIL` } } });
      const { status, body, text } = await test({ config: config(), model: 'local-model' });
      expect(status).toBe(201);
      expect(body.data.success).toBe(false);
      expect(body.data.message).toContain('HTTP 401');
      expect(text).not.toContain('INTERNAL-DETAIL');
    });

    it('sends a stored secret to no other address, and to no other type', async () => {
      await create();
      const other = await startModelServer(goodServer);
      const moved = { baseUrl: other.baseUrl, apiKey: MASK };
      expect((await test({ config: moved, providerId: row.id })).status).toBe(400);
      expect((await test({ config: { baseUrl: other.baseUrl }, providerId: row.id })).status).toBe(400);
      expect((await test({ config: moved })).status).toBe(400);
      expect((await call('post', '/test', { type: 'openai', config: { apiKey: MASK, model: 'm' }, providerId: row.id })).status).toBe(400);
      expect((await test({ config: moved, providerId: randomUUID() })).status).toBe(404);
      expect(other.requests).toEqual([]);
      await other.close();
    });
  });

  it('POST :id/test of a stored provider with no model checks that the server answers', async () => {
    await create();
    const { status, body } = await call('post', `/${row.id}/test`);
    expect(status).toBe(201);
    expect(body.data.checks).toMatchObject({ connection: { status: 'passed' }, structuredOutput: { status: 'skipped' } });
    expect(row.lastTestResult).toBe(true);
  });

  it('a stored provider is tested on its default or first registered model', async () => {
    await create();
    (context.prismaMock as any).llmModel.findMany.mockResolvedValue([{ model: 'registered-model' }]);
    const { body } = await call('post', `/${row.id}/test`);
    expect(body.data.checks.toolCalling).toEqual({ status: 'passed' });
    expect(stub.completions()[0].body.model).toBe('registered-model');
    // One that is off counts too (#1391): a provider is tested before its models are switched on
    expect((context.prismaMock as any).llmModel.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { providerId: row.id } }));
  });
});
