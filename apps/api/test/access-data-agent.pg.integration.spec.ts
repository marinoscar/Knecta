/**
 * ACC.7 (#1381): access enforced on every way to ask a question, and Viewers
 * may ask. Real HTTP application (two instances on one database), the real
 * guards of the web, personal access tokens and MCP, the roles of the seed and
 * a real PostgreSQL. Only the models are scripted; the graph stores nothing.
 * Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { AIMessageChunk } from '@langchain/core/messages';
import { JwtService } from '@nestjs/jwt';
import { normalizeAppUrl, mcpResourceUri } from '../src/oauth/oauth.constants';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { describeAccessPg, dropDatabase } from './helpers/access-pg.helper';
import { bootOntologyAccess, type OntologyAccessApp, type Person } from './helpers/access-ontologies.helper';
import { ApiClient, bootRealApp, type RealApp } from './helpers/auth-pg.helper';
import { initializeRpc, mcpPost, toolCallRpc, toolsListRpc } from './helpers/mcp-rpc.helper';

const DB = 'knecta_access_data_agent';
const QUESTION = 'What is a Supplier?';
const ANSWER = 'A supplier sells goods to us.';
const SCOPES = 'ontologies:read data_agent:read data_agent:write';
/** Every MCP tool that names an ontology, with the rest of its arguments. Checked against `tools/list`. */
const ONTOLOGY_TOOLS: Record<string, Record<string, unknown>> = {
  get_ontology: {},
  get_dataset_schema: { dataset: 'orders' },
  list_concepts: {},
  get_concept: { name: 'Supplier' },
  ask_question: { question: QUESTION },
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

describeAccessPg('Access in the Data Agent, MCP and jobs (#1381)', () => {
  jest.setTimeout(120_000);
  let app: OntologyAccessApp;
  let second: RealApp;
  /** Owns every ontology. A role with every permission, not an administrator. */
  let owner: Person;
  /** Built over HTTP: business concepts only, so it is answered with no warehouse. */
  let business: string;
  let semanticModelId: string;
  let connectionId: string;

  /** Methods of the model, embedding and warehouse services, watched on the first instance. */
  let watched: jest.SpyInstance[];
  let modelCalls = 0;
  /** While set, the router call of an answer waits for it. */
  let gate: Promise<void> | null = null;
  let gateReached: () => void = () => undefined;

  const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
  const model = {
    withStructuredOutput: () => ({
      invoke: async () => {
        modelCalls++;
        gateReached();
        await gate;
        return { parsed: { kind: 'definition', needs: [{ phrase: 'Supplier', term: 'Supplier' }] }, raw: usage };
      },
    }),
    stream: async () => {
      modelCalls++;
      return (async function* () {
        yield new AIMessageChunk({ content: ANSWER, ...usage });
      })();
    },
  };

  const service = <T = any>(real: RealApp, path: string, name: string): T => real.module.get(require(path)[name], { strict: false });

  const call = (who: Person, method: Method, path: string, body?: object) => app.api.send(method, `/api${path}`, { token: who.token, body });
  const ok = async (who: Person, method: Method, path: string, body?: object) => {
    const res = await call(who, method, path, body);
    expect([path, res.status < 300 ? 'ok' : res.text]).toEqual([path, 'ok']);
    return res;
  };
  const refusal = (res: { status: number; body: any }) => [res.status, res.body?.code];

  const share = (ontologyId: string, person: Person, level: 'use' | 'edit' = 'use') =>
    app.prisma.accessGrant.create({ data: { ontologyId, subject: 'user', userId: person.id, level } });
  const unshare = (ontologyId: string, person: Person) => app.prisma.accessGrant.deleteMany({ where: { ontologyId, userId: person.id } });

  /** A ready ontology of the owner, built on the semantic model (a data ontology). */
  const dataOntology = async (data: { dataAgentEnabled?: boolean } = {}): Promise<string> =>
    (await app.prisma.ontology.create({ data: { name: `Data ${randomUUID()}`, status: 'ready', ownerUserId: owner.id, semanticModelId, ...data } })).id;

  const newChat = async (who: Person, ontologyId = business): Promise<string> =>
    (await ok(who, 'post', '/data-agent/chats', { name: 'Compras', ontologyId })).body.data.id;
  const pending = async (who: Person, chatId: string, content = QUESTION) => {
    const messageId: string = (await ok(who, 'post', `/data-agent/chats/${chatId}/messages`, { content })).body.data.assistantMessage.id;
    return { chatId, messageId, stream: `/data-agent/chats/${chatId}/messages/${messageId}/stream` };
  };
  const message = (id: string) => app.prisma.dataChatMessage.findUniqueOrThrow({ where: { id } }) as Promise<any>;

  /** Everything a refused request must not move: calls of a model or a warehouse, and rows. */
  const footprint = async () => ({
    calls: watched.reduce((sum, spy) => sum + spy.mock.calls.length, 0) + modelCalls,
    chats: await app.prisma.dataChat.count(),
    messages: await app.prisma.dataChatMessage.count(),
    traces: await app.prisma.llmTrace.count(),
    preferences: await app.prisma.dataAgentPreference.count(),
    usage: await app.prisma.aiUsageEvent.count(),
  });

  /** An MCP client of this person: an OAuth grant, a real access token and a session. */
  async function mcp(who: Person) {
    const clientId = `client-${randomUUID()}`;
    const client = await app.prisma.oAuthClient.create({
      data: { clientId, name: 'Claude', redirectUris: ['http://localhost/callback'], type: 'public', source: 'admin' },
    });
    const scopes = SCOPES.split(' ');
    const grant = await app.prisma.oAuthGrant.create({ data: { userId: who.id, oauthClientId: client.id, scopes } });
    const issuer = normalizeAppUrl(process.env.APP_URL);
    const token = app.real.module
      .get(JwtService, { strict: false })
      .sign({ sub: who.id, token_use: 'mcp', gid: grant.id, client_id: clientId, scope: SCOPES }, { audience: mcpResourceUri(issuer), issuer, expiresIn: 600 });
    const server = app.real.app.getHttpServer();
    const first = await mcpPost(server, token, initializeRpc());
    expect(first.status).toBe(200);
    const session = first.headers['mcp-session-id'];
    let id = 10;
    const rpc = async (method: string, params: object) => (await mcpPost(server, token, { jsonrpc: '2.0', id: ++id, method, params }, session)).message;
    return {
      tools: async () => (await mcpPost(server, token, toolsListRpc(++id), session)).message.result.tools as any[],
      tool: async (name: string, args: Record<string, unknown> = {}) => (await mcpPost(server, token, toolCallRpc(name, args, ++id), session)).message.result,
      rpc,
      listed: async (): Promise<string[]> => {
        const res = (await mcpPost(server, token, toolCallRpc('list_ontologies', {}, ++id), session)).message.result;
        return res.structuredContent.ontologies.map((o: any) => o.id).sort();
      },
    };
  }

  beforeAll(async () => {
    app = await bootOntologyAccess(DB);
    second = await bootRealApp();
    owner = await app.person('Olga Owner');

    ({ id: connectionId } = await app.prisma.dataConnection.create({
      data: { name: 'closed', dbType: 'postgresql', host: '127.0.0.1', port: 1, databaseName: 'shop', username: 'lectora', ownerUserId: owner.id },
    }));
    const raw = shopModel();
    validateAndFixModel(raw);
    ({ id: semanticModelId } = await app.prisma.semanticModel.create({
      data: {
        name: `Shop ${randomUUID()}`,
        status: 'ready',
        ownerUserId: owner.id,
        connectionId,
        databaseName: 'shop',
        sources: { create: { key: 'main', connectionId, databaseName: 'shop', position: 0 } },
        model: checkOssieDocument(raw).document as any,
      },
    }));

    for (const real of [app.real, second]) {
      const llm = service(real, '../src/llm/llm.service', 'LlmService');
      jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai');
      jest.spyOn(llm, 'resolveModelName').mockResolvedValue('scripted');
      const phases = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart'];
      jest.spyOn(llm, 'getPhaseModels').mockImplementation(async () => ({
        models: Object.fromEntries(phases.map((p) => [p, model])),
        info: Object.fromEntries(phases.map((p) => [p, { model: 'scripted', reasoningEffort: null }])),
      }));
    }
    const llm = service(app.real, '../src/llm/llm.service', 'LlmService');
    const embedding = service(app.real, '../src/embedding/embedding.service', 'EmbeddingService');
    const discovery = service(app.real, '../src/discovery/discovery.service', 'DiscoveryService');
    watched = [
      llm.getPhaseModels as jest.SpyInstance,
      ...['getChatModel', 'getChatModelFromConfig', 'getToolCallingModel'].map((name) => jest.spyOn(llm, name)),
      jest.spyOn(embedding, 'getProvider'),
      ...Object.getOwnPropertyNames(Object.getPrototypeOf(discovery))
        .filter((name) => name !== 'constructor' && typeof discovery[name] === 'function')
        .map((name) => jest.spyOn(discovery, name)),
    ];

    business = (await ok(owner, 'post', '/ontologies', { name: `Compras ${randomUUID()}` })).body.data.id;
    await ok(owner, 'post', `/ontologies/${business}/business/concepts`, { name: 'Supplier', type: 'EntityType', description: 'A company we buy from.' });
  }, 240_000);

  afterAll(async () => {
    await second?.close();
    await app?.real.close();
    await dropDatabase(DB);
  });

  afterEach(() => {
    gate = null;
  });

  // ───────────────────────────────────────────────────────────── no access

  describe('a person without access', () => {
    let nora: Person;
    let ontologyId: string;

    beforeAll(async () => {
      nora = await app.person('Nora Nadie');
      ontologyId = await dataOntology();
    });

    /** The same request for the ontology and for an id that does not exist; ids and time removed. */
    const comparable = (body: unknown, id: string) =>
      JSON.stringify({ ...(body as object), timestamp: '-' }).split(id).join('<id>');

    it.each([
      ['a new chat', 'post', () => '/data-agent/chats', (id: string) => ({ name: 'c', ontologyId: id })],
      ['starter questions', 'get', (id: string) => `/data-agent/ontologies/${id}/starter-questions`, undefined],
      ['a preference', 'post', () => '/data-agent/preferences', (id: string) => ({ ontologyId: id, key: 'units', value: 'kg' })],
    ] as const)('%s is refused like an unknown id, and nothing is called or written', async (_name, method, path, body) => {
      const before = await footprint();
      const unknown = randomUUID();
      const refused = await call(nora, method, path(ontologyId), body?.(ontologyId));
      const missing = await call(nora, method, path(unknown), body?.(unknown));
      expect([refused.status, missing.status]).toEqual([404, 404]);
      expect(comparable(refused.body, ontologyId)).toBe(comparable(missing.body, unknown));
      expect(await footprint()).toEqual(before);
    });

    it('a preference saved before the grant was removed cannot be changed', async () => {
      const pia = await app.person('Pía Preferencias');
      const mine = await dataOntology();
      await share(mine, pia);
      const { id } = (await ok(pia, 'post', '/data-agent/preferences', { ontologyId: mine, key: 'units', value: 'kg' })).body.data;
      await ok(pia, 'patch', `/data-agent/preferences/${id}`, { value: 'lb' });
      await unshare(mine, pia);
      const res = await call(pia, 'patch', `/data-agent/preferences/${id}`, { value: 'stone' });
      expect([res.status, res.body.message]).toEqual([404, `Ontology with ID ${mine} not found`]);
      expect((await app.prisma.dataAgentPreference.findUniqueOrThrow({ where: { id } })).value).toBe('lb');
    });

    it('MCP: every tool that takes an ontology answers like an unknown one; list and resources leave it out', async () => {
      const client = await mcp(nora);
      const naming = (await client.tools()).filter((t) => t.inputSchema?.properties?.ontologyId).map((t) => t.name);
      expect(naming.sort()).toEqual(Object.keys(ONTOLOGY_TOOLS).sort());

      const before = await footprint();
      const graph = app.graph.calls;
      for (const [name, extra] of Object.entries(ONTOLOGY_TOOLS)) {
        const unknown = randomUUID();
        const refused = await client.tool(name, { ontologyId, ...extra });
        const missing = await client.tool(name, { ontologyId: unknown, ...extra });
        expect([name, refused.isError, refused.content[0].text.startsWith('not_found')]).toEqual([name, true, true]);
        expect([name, comparable(refused, ontologyId)]).toEqual([name, comparable(missing, unknown)]);
      }
      expect(await client.listed()).toEqual([]);

      const listed = await client.rpc('resources/read', { uri: 'knecta://ontologies' });
      expect(JSON.parse(listed.result.contents[0].text)).toEqual([]);
      expect(JSON.stringify(await client.rpc('resources/list', {}))).not.toContain(ontologyId);
      for (const uri of [(id: string) => `knecta://ontologies/${id}`, (id: string) => `knecta://ontologies/${id}/datasets/orders`]) {
        const unknown = randomUUID();
        const refused = await client.rpc('resources/read', { uri: uri(ontologyId) });
        const missing = await client.rpc('resources/read', { uri: uri(unknown) });
        expect(refused.error).toBeDefined();
        expect(comparable(refused.error, ontologyId)).toBe(comparable(missing.error, unknown));
      }
      expect(app.graph.calls).toBe(graph);
      expect(await footprint()).toEqual(before);
    });

    it('MCP: a person with access gets through the same calls (the refusals above are about access)', async () => {
      const client = await mcp(owner);
      const res = await client.tool('get_ontology', { ontologyId });
      expect(res.isError).toBeFalsy();
      expect(await client.listed()).toContain(ontologyId);
    });
  });

  // ─────────────────────────────────────────────── own chat, grant removed

  describe('the owner of a chat whose grant was removed', () => {
    let carla: Person;
    let chatId: string;
    let answered: string;
    let waiting: { messageId: string; stream: string };

    beforeAll(async () => {
      carla = await app.person('Carla Chats', 'viewer');
      await share(business, carla);
      chatId = await newChat(carla);
      const first = await pending(carla, chatId);
      expect((await ok(carla, 'post', first.stream)).text).toContain(ANSWER);
      answered = first.messageId;
      expect((await ok(carla, 'get', `/data-agent/chats/${chatId}`)).body.data.ontologyAccess).toBe('ok');
      waiting = await pending(carla, chatId);
      await unshare(business, carla);
    });

    it('gets 403 ONTOLOGY_ACCESS_REMOVED on a new message, and nothing is written', async () => {
      const before = await footprint();
      const res = await call(carla, 'post', `/data-agent/chats/${chatId}/messages`, { content: QUESTION });
      expect(refusal(res)).toEqual([403, 'ONTOLOGY_ACCESS_REMOVED']);
      expect(await footprint()).toEqual(before);
    });

    it('gets 403 on the stream, and the pending message ends failed with its code', async () => {
      const before = await footprint();
      const res = await call(carla, 'post', waiting.stream);
      expect(refusal(res)).toEqual([403, 'ONTOLOGY_ACCESS_REMOVED']);
      expect(res.headers['content-type']).toContain('application/json');
      expect(await message(waiting.messageId)).toMatchObject({ status: 'failed', metadata: { error: 'ontology_access_removed' } });
      expect(await footprint()).toEqual(before);
    });

    it('still reads, exports and rates the chat', async () => {
      const chat = (await ok(carla, 'get', `/data-agent/chats/${chatId}`)).body.data;
      expect(chat.ontologyAccess).toBe('none');
      expect(chat.messages.map((m: any) => m.content).join('\n')).toContain(ANSWER);
      expect((await ok(carla, 'get', '/data-agent/chats')).text).toContain(chatId);
      await ok(carla, 'get', `/data-agent/chats/${chatId}/diagnostics?format=json`);
      await ok(carla, 'get', `/data-agent/chats/${chatId}/messages/${answered}/diagnostics?format=md`);
      await ok(carla, 'get', `/data-agent/chats/${chatId}/messages/${answered}/traces`);
      await ok(carla, 'put', `/data-agent/chats/${chatId}/messages/${answered}/feedback`, { rating: 'up' });
    });

    it('still stops an answer and deletes the chat', async () => {
      // A message written by hand: nothing can create one without access
      const { id } = await app.prisma.dataChatMessage.create({
        data: { chatId, role: 'assistant', content: '', status: 'generating', heartbeatAt: new Date() },
      });
      const stop = await ok(carla, 'post', `/data-agent/chats/${chatId}/messages/${id}/stop`);
      expect(stop.status).toBe(202);
      await ok(carla, 'delete', `/data-agent/chats/${chatId}`);
      expect(await app.prisma.dataChat.count({ where: { id: chatId } })).toBe(0);
    });

    it('sees `off` for an ontology that is switched off and `none` once the grant is gone too', async () => {
      const olga = await app.person('Otto Off');
      const ontologyId = await dataOntology();
      await share(ontologyId, olga);
      const id = (await ok(olga, 'post', '/data-agent/chats', { name: 'c', ontologyId })).body.data.id;
      await app.prisma.ontology.update({ where: { id: ontologyId }, data: { dataAgentEnabled: false } });
      expect((await ok(olga, 'get', `/data-agent/chats/${id}`)).body.data.ontologyAccess).toBe('off');
      await unshare(ontologyId, olga);
      expect((await ok(olga, 'get', `/data-agent/chats/${id}`)).body.data.ontologyAccess).toBe('none');
    });
  });

  // ──────────────────────────────────────────────────────────────── order

  describe('order of refusals: access, switched off, token budget', () => {
    let dora: Person;
    let ontologyId: string;

    beforeAll(async () => {
      dora = await app.person('Dora Orden');
      ontologyId = await dataOntology();
    });

    const spent = async () => {
      await app.prisma.user.update({ where: { id: dora.id }, data: { dailyTokenCap: 1000 } });
      await app.prisma.aiUsageEvent.create({
        data: {
          userId: dora.id,
          feature: 'data_agent',
          kind: 'chat',
          provider: 'openai',
          model: 'scripted',
          inputTokens: 5000,
          totalTokens: 5000,
          countsTowardCap: true,
          usageDate: new Date(new Date().toISOString().slice(0, 10)),
        },
      });
    };

    it('the stream answers 403 before 409 before 429, each ending the message', async () => {
      await share(ontologyId, dora);
      const chatId = (await ok(dora, 'post', '/data-agent/chats', { name: 'c', ontologyId })).body.data.id;
      const messages = [await pending(dora, chatId), await pending(dora, chatId), await pending(dora, chatId)];
      await spent();
      await app.prisma.ontology.update({ where: { id: ontologyId }, data: { dataAgentEnabled: false } });
      await unshare(ontologyId, dora);

      const all = await call(dora, 'post', messages[0].stream);
      expect(refusal(all)).toEqual([403, 'ONTOLOGY_ACCESS_REMOVED']);
      expect(refusal(await call(dora, 'post', `/data-agent/chats/${chatId}/messages`, { content: 'q' }))).toEqual([403, 'ONTOLOGY_ACCESS_REMOVED']);

      await share(ontologyId, dora);
      expect(refusal(await call(dora, 'post', messages[1].stream))).toEqual([409, 'ONTOLOGY_NOT_AVAILABLE']);

      await app.prisma.ontology.update({ where: { id: ontologyId }, data: { dataAgentEnabled: true } });
      expect(refusal(await call(dora, 'post', messages[2].stream))).toEqual([429, 'TOKEN_BUDGET_EXCEEDED']);

      expect(await Promise.all(messages.map(async ({ messageId }) => (await message(messageId)).metadata.error))).toEqual([
        'ontology_access_removed',
        'setup_failed',
        'budget_exceeded',
      ]);
    });

    it('a new chat and MCP say not found before anything about the switch or the budget', async () => {
      const elias = await app.person('Elías Orden');
      const off = await dataOntology({ dataAgentEnabled: false });
      await app.prisma.user.update({ where: { id: elias.id }, data: { dailyTokenCap: 1000 } });
      await app.prisma.aiUsageEvent.create({
        data: { userId: elias.id, feature: 'data_agent', kind: 'chat', provider: 'openai', model: 'm', inputTokens: 5000, totalTokens: 5000, countsTowardCap: true, usageDate: new Date(new Date().toISOString().slice(0, 10)) },
      });
      expect((await call(elias, 'post', '/data-agent/chats', { name: 'c', ontologyId: off })).status).toBe(404);
      expect((await call(elias, 'get', `/data-agent/ontologies/${off}/starter-questions`)).status).toBe(404);
      const client = await mcp(elias);
      expect((await client.tool('ask_question', { ontologyId: off, question: 'q?' })).content[0].text).toMatch(/^not_found/);

      await share(off, elias);
      expect(refusal(await call(elias, 'post', '/data-agent/chats', { name: 'c', ontologyId: off }))).toEqual([409, 'ONTOLOGY_NOT_AVAILABLE']);
      expect((await client.tool('ask_question', { ontologyId: off, question: 'q?' })).content[0].text).toMatch(/^not_found/);
      await app.prisma.ontology.update({ where: { id: off }, data: { dataAgentEnabled: true } });
      expect((await client.tool('ask_question', { ontologyId: off, question: 'q?' })).content[0].text).toMatch(/^budget_exceeded/);
    });
  });

  // ──────────────────────────────────────────────── running, two instances

  it('an answer being written finishes after access is removed; the next question is refused', async () => {
    const fabio = await app.person('Fabio Fin', 'viewer');
    await share(business, fabio);
    const chatId = await newChat(fabio);
    const asked = await pending(fabio, chatId);

    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (gateReached = r));
    const stream = call(fabio, 'post', asked.stream).then((res) => res);
    await reached;
    await unshare(business, fabio);
    release();

    const res = await stream;
    expect(res.status).toBe(200);
    expect(res.text).toContain(ANSWER);
    expect(await message(asked.messageId)).toMatchObject({ status: 'complete', content: expect.stringContaining(ANSWER) });
    expect(refusal(await call(fabio, 'post', `/data-agent/chats/${chatId}/messages`, { content: QUESTION }))).toEqual([403, 'ONTOLOGY_ACCESS_REMOVED']);
  });

  describe('two instances on one database', () => {
    it('a removal is seen by the other instance at its next request', async () => {
      const gema = await app.person('Gema Dos');
      const ontologyId = await dataOntology();
      await share(ontologyId, gema);
      const other = new ApiClient(second.app);
      const there = () => other.send('get', `/api/ontologies/${ontologyId}`, { token: gema.token });
      const chat = () => other.send('post', '/api/data-agent/chats', { token: gema.token, body: { name: 'c', ontologyId } });
      expect([(await there()).status, (await chat()).status]).toEqual([200, 201]);
      await unshare(ontologyId, gema);
      expect([(await there()).status, (await chat()).status]).toEqual([404, 404]);
    });

    it('both streaming the same pending message without access end it once', async () => {
      const hugo = await app.person('Hugo Dos', 'viewer');
      await share(business, hugo);
      const chatId = await newChat(hugo);
      const other = new ApiClient(second.app);
      for (let round = 0; round < 5; round++) {
        await unshare(business, hugo);
        await share(business, hugo);
        const asked = await pending(hugo, chatId);
        await unshare(business, hugo);
        const before = await app.prisma.auditEvent.count({ where: { targetId: asked.messageId } });
        const both = await Promise.all([call(hugo, 'post', asked.stream), other.send('post', `/api${asked.stream}`, { token: hugo.token })]);
        expect(both.map(refusal)).toEqual([[403, 'ONTOLOGY_ACCESS_REMOVED'], [403, 'ONTOLOGY_ACCESS_REMOVED']]);
        expect(await message(asked.messageId)).toMatchObject({ status: 'failed', metadata: { error: 'ontology_access_removed' } });
        expect((await app.prisma.auditEvent.count({ where: { targetId: asked.messageId } })) - before).toBe(1);
      }
    });
  });

  // ──────────────────────────────────────── web, home, token and MCP agree

  describe('the same ontologies everywhere', () => {
    /** Ids of ready ontologies: the web list, home, the same two by personal access token, MCP tool and resource. */
    async function surfaces(who: Person) {
      const pat: string = (await ok(who, 'post', '/pat', { name: 'script', durationValue: 1, durationUnit: 'days' })).body.data.token;
      const client = await mcp(who);
      const by = async (token: string) => ({
        list: (await app.api.send('get', '/api/ontologies?pageSize=100', { token })).body.data.items.map((o: any) => o.id).sort(),
        home: (await app.api.send('get', '/api/home/summary', { token })).body.data.ontologies.map((o: any) => o.id).sort(),
      });
      return async () => {
        const [web, token] = [await by(who.token), await by(pat)];
        const resource = await client.rpc('resources/read', { uri: 'knecta://ontologies' });
        return {
          web: web.list,
          home: web.home,
          patList: token.list,
          patHome: token.home,
          mcpTool: await client.listed(),
          mcpResource: JSON.parse(resource.result.contents[0].text).map((o: any) => o.id).sort(),
        };
      };
    }
    const all = (ids: string[]) => {
      const sorted = [...ids].sort();
      return { web: sorted, home: sorted, patList: sorted, patHome: sorted, mcpTool: sorted, mcpResource: sorted };
    };

    it('a grant, a group and everyone, each removed between two calls', async () => {
      const ines = await app.person('Inés Igual', 'contributor');
      const [direct, grouped, open] = [await dataOntology(), await dataOntology(), await dataOntology()];
      await dataOntology(); // private: nowhere
      await share(direct, ines);
      const group = await app.prisma.userGroup.create({ data: { name: `Ventas ${randomUUID()}`, members: { create: { userId: ines.id } } } });
      await app.prisma.accessGrant.create({ data: { ontologyId: grouped, subject: 'group', groupId: group.id, level: 'use' } });
      const everyone = await app.prisma.accessGrant.create({ data: { ontologyId: open, subject: 'everyone', level: 'use' } });
      const seen = await surfaces(ines);
      try {
        expect(await seen()).toEqual(all([direct, grouped, open]));
        await unshare(direct, ines);
        expect(await seen()).toEqual(all([grouped, open]));
        await app.prisma.userGroupMember.deleteMany({ where: { groupId: group.id, userId: ines.id } });
        expect(await seen()).toEqual(all([open]));
      } finally {
        await app.prisma.accessGrant.delete({ where: { id: everyone.id } });
      }
      expect(await seen()).toEqual(all([]));
    });

    it('the administrator role removed between two calls: the token and the MCP connection lose what it gave', async () => {
      const juan = await app.person('Juan Jefe', 'admin');
      const secret = await dataOntology();
      const seen = await surfaces(juan);
      const client = await mcp(juan);
      // Home shows at most 20, so it is not read for this one
      const before = await seen();
      for (const list of [before.web, before.patList, before.mcpTool, before.mcpResource]) expect(list).toContain(secret);
      expect((await client.tool('get_ontology', { ontologyId: secret })).isError).toBeFalsy();

      const { id: roleId } = await app.prisma.role.findUniqueOrThrow({ where: { name: 'contributor' } });
      await app.prisma.userRole.deleteMany({ where: { userId: juan.id } });
      await app.prisma.userRole.create({ data: { userId: juan.id, roleId } });

      expect(await seen()).toEqual(all([]));
      expect((await client.tool('get_ontology', { ontologyId: secret })).content[0].text).toMatch(/^not_found/);
    });
  });

  // ─────────────────────────────────────────────────────────────── Viewers

  describe('a Viewer, with the permissions of the seed', () => {
    let vera: Person;

    beforeAll(async () => {
      vera = await app.person('Vera Viewer', 'viewer');
      await share(business, vera, 'edit'); // so that only the role can refuse
    });

    it('asks on a shared ontology, gets an answer and deletes the chat', async () => {
      const chatId = await newChat(vera);
      const asked = await pending(vera, chatId);
      expect((await ok(vera, 'post', asked.stream)).text).toContain(ANSWER);
      expect(await message(asked.messageId)).toMatchObject({ status: 'complete', content: expect.stringContaining(ANSWER) });
      expect((await call(vera, 'delete', `/data-agent/chats/${chatId}`)).status).toBe(204);
    });

    it('asks through MCP too', async () => {
      const res = await (await mcp(vera)).tool('ask_question', { ontologyId: business, question: QUESTION });
      expect(res.structuredContent).toMatchObject({ status: 'complete' });
      expect(JSON.stringify(res.structuredContent)).toContain(ANSWER);
    });

    it.each([
      ['create an ontology', 'post', () => '/ontologies', () => ({ name: `x ${randomUUID()}` })],
      ['change an ontology', 'patch', () => `/ontologies/${business}`, () => ({ dataAgentEnabled: false })],
      ['delete an ontology', 'delete', () => `/ontologies/${business}`, undefined],
      ['create a concept', 'post', () => `/ontologies/${business}/business/concepts`, () => ({ name: 'Nuevo', type: 'EntityType' })],
      ['change a concept', 'put', () => `/ontologies/${business}/business/concepts/Supplier`, () => ({ name: 'Supplier', type: 'EntityType' })],
      ['create a verified query', 'post', () => `/ontologies/${business}/verified-queries`, () => ({ question: 'q', sql: 'SELECT 1' })],
      ['create a semantic model', 'post', () => '/semantic-models/runs', () => ({ name: 'x', selection: [{ connectionId, database: 'shop', schema: 'public', table: 'orders' }] })],
      ['change a semantic model', 'patch', () => `/semantic-models/${semanticModelId}`, () => ({ name: 'x' })],
      ['delete a semantic model', 'delete', () => `/semantic-models/${semanticModelId}`, undefined],
      ['create a connection', 'post', () => '/connections', () => ({ name: 'x', dbType: 'postgresql', host: 'h', port: 5432 })],
      ['change a connection', 'patch', () => `/connections/${connectionId}`, () => ({ name: 'x' })],
      ['delete a connection', 'delete', () => `/connections/${connectionId}`, undefined],
    ] as const)('cannot %s', async (_name, method, path, body) => {
      const res = await call(vera, method, path(), body?.());
      // The role says no, not the level of a grant
      expect([res.status, res.body?.code === 'ACCESS_LEVEL_REQUIRED']).toEqual([403, false]);
    });

    it("cannot delete, read or ask in someone else's chat", async () => {
      const chatId = await newChat(owner);
      for (const [method, path] of [['delete', ''], ['get', ''], ['post', '/messages']] as const) {
        const res = await call(vera, method, `/data-agent/chats/${chatId}${path}`, method === 'post' ? { content: 'q' } : undefined);
        expect([method, path, res.status]).toEqual([method, path, 404]);
      }
      expect(await app.prisma.dataChat.count({ where: { id: chatId } })).toBe(1);
    });
  });

  // ───────────────────────────────────────────────────────── jobs and ids

  it('jobs/mine: no name for an ontology or a semantic model the person no longer reaches', async () => {
    const kira = await app.person('Kira Jobs', 'contributor');
    const ontologyId = await dataOntology();
    await share(ontologyId, kira);
    const modelGrant = await app.prisma.accessGrant.create({ data: { semanticModelId, subject: 'user', userId: kira.id, level: 'use' } });
    await app.prisma.ontologyBuild.create({ data: { ontologyId, kind: 'rebuild', status: 'running', steps: [], startedByUserId: kira.id, claimToken: randomUUID() } });
    await app.prisma.semanticModelSuggestionJob.create({ data: { semanticModelId, userId: kira.id, steps: [], claimToken: randomUUID() } });
    const subjects = async () => {
      const items: any[] = (await ok(kira, 'get', '/jobs/mine')).body.data.items;
      return Object.fromEntries(items.map(({ subject }) => [subject.kind, [subject.id, subject.name]]));
    };
    const [{ name: ontologyName }, { name: modelName }] = [
      await app.prisma.ontology.findUniqueOrThrow({ where: { id: ontologyId } }),
      await app.prisma.semanticModel.findUniqueOrThrow({ where: { id: semanticModelId } }),
    ];

    expect(await subjects()).toEqual({ ontology: [ontologyId, ontologyName], semantic_model: [semanticModelId, modelName] });
    await unshare(ontologyId, kira);
    await app.prisma.accessGrant.delete({ where: { id: modelGrant.id } });
    expect(await subjects()).toEqual({ ontology: [ontologyId, null], semantic_model: [semanticModelId, null] });
  });

  it('a hidden semantic model id is in no chat detail, stream event or diagnostics of its owner', async () => {
    const lia = await app.person('Lía Oculta', 'contributor');
    const ontologyId = await dataOntology();
    await share(ontologyId, lia);
    const chatId = (await ok(lia, 'post', '/data-agent/chats', { name: 'c', ontologyId })).body.data.id;
    const metadata = { diagnostics: { context: { versions: { semanticModelId, semanticModelVersion: 3 } } } };

    const agent = service(app.real, '../src/data-agent/agent/agent.service', 'DataAgentAgentService');
    const spy = jest.spyOn(agent, 'executeAgent').mockImplementation(async (...args: any[]) => {
      const [, messageId, , , emit] = args;
      emit({ type: 'message_start', metadata });
      await app.prisma.dataChatMessage.update({ where: { id: messageId }, data: { status: 'complete', content: ANSWER, metadata } });
      emit({ type: 'message_complete', status: 'complete', content: ANSWER, metadata });
    });
    try {
      const read = async () => {
        const asked = await pending(lia, chatId);
        const stream = (await ok(lia, 'post', asked.stream)).text;
        const one = `/data-agent/chats/${chatId}/messages/${asked.messageId}/diagnostics`;
        const all = `/data-agent/chats/${chatId}/diagnostics`;
        const out: Record<string, string> = { stream, detail: (await ok(lia, 'get', `/data-agent/chats/${chatId}`)).text };
        for (const level of ['shareable', 'full']) {
          for (const [path, format] of [[one, 'json'], [one, 'md'], [all, 'json'], [all, 'jsonl'], [all, 'md']]) {
            out[`${path === one ? 'message' : 'chat'} ${format} ${level}`] = (await ok(lia, 'get', `${path}?format=${format}&level=${level}`)).text;
          }
        }
        return out;
      };
      const holding = (out: Record<string, string>) => Object.keys(out).filter((key) => out[key].includes(semanticModelId));

      const hidden = await read();
      expect(holding(hidden)).toEqual([]);
      // The rest of the versions stays
      expect(hidden.stream).toContain('semanticModelVersion');
      expect(hidden.detail).toContain('semanticModelVersion');

      // With access to the model the same reads do hold it: the check above can fail
      await app.prisma.accessGrant.create({ data: { semanticModelId, subject: 'user', userId: lia.id, level: 'use' } });
      expect(holding(await read())).toEqual(expect.arrayContaining(['message json full', 'chat json full']));
    } finally {
      spy.mockRestore();
    }
  });
});
