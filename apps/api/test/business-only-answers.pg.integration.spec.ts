/**
 * BF.5 (#1232): a question to an ontology of business concepts only, end to
 * end: the real HTTP application, PostgreSQL and, with NEO4J_HOST, the real
 * projection of the concepts. Only the models are scripted. Every method of
 * the discovery service is watched: an answer calls none.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with
 * all migrations applied.
 */
import { randomUUID } from 'crypto';
import { AIMessageChunk } from '@langchain/core/messages';
import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { storedMcpAuth } from './helpers/mcp-test-utils';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const DATA_QUESTION = 'How many suppliers have a high risk level?';
const REFUSAL = 'The business model defines Supplier and Supplier · Risk level, but no data is mapped to them. No query was run.';

describeIfDb('Answers on a business-only ontology (PostgreSQL integration, #1232)', () => {
  jest.setTimeout(120_000);
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;
  let ontologyId: string;
  let discovery: jest.SpyInstance[];
  let modelCalls: string[];
  let hang = false;

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name], { strict: false });
  const answered = async (status: number, method: 'get' | 'post' | 'put' | 'patch', path: string, body?: object) => {
    const sent = request(real.app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${token}`);
    const res = await (body ? sent.send(body) : sent);
    expect({ status: res.status, body: res.status === status ? '' : res.text }).toEqual({ status, body: '' });
    return res;
  };

  const reply = (question: string) => {
    const need = (phrase: string, term: string | null) => ({ phrase, term });
    if (/^What is a Supplier/.test(question)) return { kind: 'definition', needs: [need('Supplier', 'Supplier')] };
    if (/rainfall/.test(question)) return { kind: 'data', needs: [need('rainfall', null)] };
    return { kind: 'data', needs: [need('suppliers', 'Supplier'), need('risk level', 'Supplier.risk_level')] };
  };
  const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
  const model = {
    withStructuredOutput: () => ({
      invoke: async (messages: any[], options?: { signal?: AbortSignal }) => {
        modelCalls.push('structured');
        if (hang) await new Promise((_r, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
        return { parsed: reply(String(messages[1].content).split('Question:\n')[1]), raw: usage };
      },
    }),
    stream: async () => {
      modelCalls.push('stream');
      return (async function* () {
        yield new AIMessageChunk({ content: 'A supplier sells goods to us.', ...usage });
      })();
    },
  };

  /** Asks in a new chat over HTTP and reads the stream to its end. */
  const ask = async (content: string, mode?: string) => {
    const chat = (await answered(201, 'post', '/data-agent/chats', { name: 'Purchasing', ontologyId })).body.data;
    const sent = (await answered(201, 'post', `/data-agent/chats/${chat.id}/messages`, { content, ...(mode ? { mode } : {}) })).body.data;
    const messageId: string = sent.assistantMessage.id;
    const path = `/data-agent/chats/${chat.id}/messages/${messageId}`;
    const stream = answered(200, 'post', `${path}/stream`).then((res) => res.text);
    return { chatId: chat.id as string, messageId, path, stream };
  };
  const ended = async (messageId: string) => {
    for (let i = 0; i < 100; i++) {
      const row = await db.dataChatMessage.findUniqueOrThrow({ where: { id: messageId } });
      if (row.status !== 'generating') return row as typeof row & { metadata: any };
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the answer did not end');
  };
  const eventually = async <T>(read: () => Promise<T | null>): Promise<T> => {
    for (let i = 0; i < 50; i++) {
      const found = await read();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('not written');
  };

  beforeAll(async () => {
    seedDatabase(database!);
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    real = await bootRealApp(process.env.NEO4J_HOST ? { graph: 'neo4j' } : {});
    db = provider('../src/prisma/prisma.service', 'PrismaService');
    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    const user = await db.user.create({
      data: { email: `bf1232-${randomUUID()}@example.test`, displayName: 'Mariana Solís', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    userId = user.id;
    token = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;

    const llm = provider('../src/llm/llm.service', 'LlmService');
    jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(llm, 'resolveModelName').mockResolvedValue('scripted');
    jest.spyOn(llm, 'getPhaseModels').mockImplementation(async () => {
      const phases = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart'];
      return {
        models: Object.fromEntries(phases.map((p) => [p, model])),
        info: Object.fromEntries(phases.map((p) => [p, { model: 'scripted', reasoningEffort: null }])),
      } as any;
    });
    const service = provider('../src/discovery/discovery.service', 'DiscoveryService');
    discovery = Object.getOwnPropertyNames(Object.getPrototypeOf(service))
      .filter((name) => name !== 'constructor' && typeof service[name] === 'function')
      .map((name) => jest.spyOn(service, name));

    ontologyId = (await answered(201, 'post', '/ontologies', { name: `Purchasing ${randomUUID()}` })).body.data.id;
    const concepts = `/ontologies/${ontologyId}/business/concepts`;
    await answered(201, 'post', concepts, { name: 'SupplierRiskLevel', type: 'ValueType', extends: ['String'], description: 'How likely the supplier is to fail us.', annotations: { 'knecta:display_name': 'Risk level' } });
    await answered(201, 'post', concepts, {
      name: 'Supplier',
      type: 'EntityType',
      description: 'A company we buy from.',
      relationships: [{ name: 'risk_level', roles: [{ concept: 'SupplierRiskLevel' }], verbalizes: ['{Supplier} has {SupplierRiskLevel}'] }],
    });
    await answered(201, 'post', concepts, { name: 'Contract', type: 'EntityType', description: 'A signed agreement.' });
  });

  beforeEach(() => {
    modelCalls = [];
    hang = false;
    discovery.forEach((spy) => spy.mockClear());
  });
  afterEach(() => {
    expect(discovery.length).toBeGreaterThan(5);
    expect(discovery.flatMap((spy) => spy.mock.calls)).toEqual([]);
  });

  afterAll(async () => {
    if (process.env.NEO4J_HOST) await provider('../src/ontologies/business/business-projection.service', 'BusinessProjectionService').removeAll(ontologyId);
    await db.ontology.deleteMany({ where: { createdByUserId: userId } });
    await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await db.user.delete({ where: { id: userId } });
    await real.close();
  });

  it('refuses a data question, and the answer is stored, traced, audited, recorded and read like any other', async () => {
    const { chatId, messageId, path, stream } = await ask(DATA_QUESTION);
    expect(await stream).toContain('message_complete');
    const row = await ended(messageId);
    expect(row).toMatchObject({ status: 'complete', content: expect.stringContaining(REFUSAL) });
    expect(row.metadata).toMatchObject({ businessOnly: true, cannotAnswer: { reason: 'no_data_yet', missingConcepts: ['Supplier', 'Supplier · Risk level'] }, llmCallCount: 1 });
    expect(modelCalls).toEqual(['structured']);

    const audit = await eventually(() => db.auditEvent.findFirst({ where: { action: 'data_agent.answer_completed', targetId: messageId } }));
    expect(audit.meta).toMatchObject({ outcome: 'cannot_answer', llmCalls: 1 });
    expect(JSON.stringify(audit.meta)).not.toMatch(/upplier/);
    expect(await eventually(() => db.llmTrace.findFirst({ where: { messageId } }))).toMatchObject({ phase: 'router', purpose: expect.stringContaining('business_only_question') });
    expect(await eventually(() => db.dataAgentAnswerUsage.findUnique({ where: { messageId } }))).toMatchObject({ outcome: 'cannot_answer', cannotAnswerReason: 'no_data_yet', patternStatus: 'none' });

    await answered(200, 'put', `${path}/feedback`, { rating: 'down', reason: 'wrong_data', reviewRequested: true });
    const listed = (await answered(200, 'get', `/ontologies/${ontologyId}/answers`)).body.data.items;
    expect(listed.find((a: any) => a.messageId === messageId)).toMatchObject({ outcome: 'cannot_answer', question: DATA_QUESTION });
    expect((await answered(200, 'get', `/ontologies/${ontologyId}/answers/${messageId}`)).body.data.message.content).toContain(REFUSAL);
    expect((await answered(200, 'get', `/ontologies/${ontologyId}/answers/insights`)).body.data.cannotAnswer).toEqual(
      expect.arrayContaining([expect.objectContaining({ topic: 'Supplier · Risk level', kind: 'concept', questions: 1 })]),
    );
    const bundle = (await answered(200, 'get', `${path}/diagnostics?level=shareable`)).text;
    expect(bundle).toContain('no_data_yet');
    for (const format of ['json', 'md']) await answered(200, 'get', `${path}/diagnostics?level=full&format=${format}`);

    const { SystemSettingsService } = require('../src/settings/system-settings/system-settings.service');
    await real.module.get<any>(SystemSettingsService, { strict: false }).patchSettings({ access: { publicChatLinks: { enabled: true } } }, userId);
    const { shareToken } = (await answered(201, 'post', `/data-agent/chats/${chatId}/share`, {})).body.data;
    expect((await answered(200, 'get', `/data-agent/share/${shareToken}`)).text).toContain(REFUSAL);
    expect(real.output.text).not.toContain(DATA_QUESTION);
  });

  it('explains a term with a second call, and Deep research takes the same path', async () => {
    const standard = await ask('What is a Supplier?');
    await standard.stream;
    expect((await ended(standard.messageId)).content).toBe('A supplier sells goods to us.\n\nSource: the business model of this ontology. No data was queried.');
    expect(modelCalls).toEqual(['structured', 'stream']);

    const research = await ask(DATA_QUESTION, 'deep_research');
    await research.stream;
    expect((await ended(research.messageId)).metadata).toMatchObject({ mode: 'deep_research', businessOnly: true, cannotAnswer: { reason: 'no_data_yet' } });
    expect(modelCalls).toHaveLength(3);
  });

  it('can be stopped while the model thinks', async () => {
    hang = true;
    const { messageId, path, stream } = await ask(DATA_QUESTION);
    await eventually(async () => (modelCalls.length > 0 ? true : null));
    await answered(202, 'post', `${path}/stop`);
    await stream;
    expect(await ended(messageId)).toMatchObject({ status: 'cancelled', content: '' });
  });

  it('is refused at the daily cap before a model is called', async () => {
    await db.user.update({ where: { id: userId }, data: { dailyTokenCap: 1000 } });
    await db.aiUsageEvent.create({
      data: { userId, usageDate: new Date(new Date().toISOString().slice(0, 10)), feature: 'data_agent', kind: 'chat', provider: 'openai', model: 'scripted', inputTokens: 1000, totalTokens: 1000, countsTowardCap: true },
    });
    const chat = (await answered(201, 'post', '/data-agent/chats', { name: 'Cap', ontologyId })).body.data;
    const sent = await request(real.app.getHttpServer()).post(`/api/data-agent/chats/${chat.id}/messages`).set('Authorization', `Bearer ${token}`).send({ content: DATA_QUESTION });
    const res = sent.status === 201 ? await request(real.app.getHttpServer()).post(`/api/data-agent/chats/${chat.id}/messages/${sent.body.data.assistantMessage.id}/stream`).set('Authorization', `Bearer ${token}`) : sent;
    expect(res.body).toMatchObject({ code: 'TOKEN_BUDGET_EXCEEDED' });
    expect(modelCalls).toEqual([]);
    await db.aiUsageEvent.deleteMany({ where: { userId } });
    await db.user.update({ where: { id: userId }, data: { dailyTokenCap: null } });
  });

  it('MCP ask_question returns cannot_answer with the reason, and a definition as an answer', async () => {
    const mcp = provider('../src/mcp/mcp-tools.service', 'McpToolsService');
    const auth = await storedMcpAuth(provider('../src/auth/auth.service', 'AuthService'), userId);
    const tool = async (question: string) => (await mcp.askQuestion({ ontologyId, question }, auth)).result.structuredContent;
    expect(await tool(DATA_QUESTION)).toMatchObject({ status: 'cannot_answer', reason: 'no_data_yet', missingConcepts: ['Supplier', 'Supplier · Risk level'] });
    expect(await tool('What was the rainfall?')).toMatchObject({ status: 'cannot_answer', reason: 'no_matching_data', missingConcepts: ['rainfall'] });
    const defined = await tool('What is a Supplier?');
    expect(defined.status).not.toBe('cannot_answer');
    expect(JSON.stringify(defined)).toContain('A supplier sells goods to us.');
  });

  (process.env.NEO4J_HOST ? it : it.skip)('its concepts are in the graph, and MCP reads the ontology', async () => {
    const around = (await answered(200, 'get', `/ontologies/${ontologyId}/business/concepts/Supplier/neighbourhood`)).body.data;
    expect(JSON.stringify(around)).toContain('Supplier');
    const mcp = provider('../src/mcp/mcp-tools.service', 'McpToolsService');
    const auth = await storedMcpAuth(provider('../src/auth/auth.service', 'AuthService'), userId);
    expect((await mcp.getOntology({ ontologyId }, auth)).result.structuredContent).toMatchObject({ datasets: [], conceptCount: 3 });
  });

  it('home offers it for asking, with questions about its terms', async () => {
    const summary = (await answered(200, 'get', '/home/summary')).body.data;
    expect(summary.ontologies.map((o: any) => o.id)).toContain(ontologyId);
    expect((await answered(200, 'get', `/data-agent/ontologies/${ontologyId}/starter-questions`)).body.data.questions).toEqual([
      { text: 'What is a Supplier?', source: 'template' },
      { text: 'What is a Contract?', source: 'template' },
    ]);
  });
});
