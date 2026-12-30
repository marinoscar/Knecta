/**
 * DRD.4 (#450): a Deep research answer, end to end, on a real PostgreSQL and
 * Neo4j, through the real HTTP API and through MCP `ask_question`, with a
 * deterministic fake chat model. No provider key and no network: embeddings
 * come from a fake provider and the chat model answers every research stage
 * (scope tool loop and brief, sub-run router, reflection, report) from the
 * knecta-fixture warehouse, so the SQL really runs read-only and returns rows.
 *
 * Path: install the knecta-fixture suite (the ontology, its curated business
 * layer and the warehouse), switch the ontology on for the Data Agent, then
 *  1. a `research.enabled: false` stored before #540 does not refuse a Deep
 *     research message; GET /features has no research switch
 *  2. PATCH /api/system-settings drops that key and keeps the caps
 *  3. chat, message with mode deep_research, stream the SSE to the end: the
 *     message holds a report with findings, evidence, executed queries with
 *     rows, budget usage and a caveats list
 *  4. GET /chats/:id returns the same thing; the audit event has the mode
 *  5. a second run is stopped with "Answer now" (202) and still yields a report,
 *     also when only the database holds the request (another API process got it)
 *  6. MCP ask_question with mode deep_research returns the report
 *  7. the same with the old key stored again
 *  8. a Standard answer is stopped (#817): 202, the message is `cancelled` with
 *     the text written so far; while it ran, a second stream got 409 and its
 *     activity was stored
 *  9. a stop that only the database holds (another API process got it) ends
 *     the answer, and no model call or warehouse statement follows
 * 10. a Deep research answer is stopped through the route, with the same end
 * 11. a question with `research.investigation.mode: tools` (#859): each
 *     sub-question probes, submits a join the model invented (refused before the
 *     warehouse), then submits the statement that answers
 * 12. no question text, sub-question text or SQL reached a log line
 *
 * Scenarios 1 to 10 store `research.investigation.mode: pipeline`, whose model
 * calls and statements they count; scenario 11 stores `tools`, the default
 * (#970), which is stored again when the run is over.
 *
 * Opt-in: runs only when BENCHMARK_E2E_IT=1. Needs a migrated, throwaway
 * Knecta database (POSTGRES_*, a user that can create databases and roles),
 * Neo4j (NEO4J_*) and BENCHMARK_DB_NAME naming a database the test may
 * create and drop.
 *
 *   BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_450 \
 *   BENCHMARK_DB_NAME=knecta_benchmark_450 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js research-e2e.pg -w 1
 */
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { LlmService } from '../src/llm/llm.service';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { McpServerService } from '../src/mcp/mcp-server.service';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { DEFAULT_RESEARCH_SETTINGS } from '../src/common/schemas/settings.schema';
import { FakeResearchLlm, PARTIAL_ANSWER, PROBE_PURPOSE, PROBE_SQL } from './helpers/fake-research-llm';

const enabled = process.env.BENCHMARK_E2E_IT === '1';
const describeIf = enabled ? describe : describe.skip;

const KEY = 'knecta-fixture';
const DEFAULT_MODE = DEFAULT_RESEARCH_SETTINGS.investigation.mode;
const BENCH_DB = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_research_e2e_it';
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'appdb',
};
const PERMISSIONS = [
  'benchmarks:read',
  'benchmarks:run',
  'ontologies:read',
  'ontologies:write',
  'data_agent:read',
  'data_agent:write',
  'system_settings:read',
  'system_settings:write',
];

// The two sub-questions of every research run: one single-table, one two-table.
const SQ1_ID = 'st_customer_count';
const SQ2_ID = 'j2_products_per_category';

// Text of the user's questions. They are unique, so a log line holding any of
// them is found by a substring match.
const QUESTION_HTTP = 'Research e2e marker alpha: how many customers do we have and how many products are in each category?';
const QUESTION_STOP = 'Research e2e marker bravo: how many customers do we have and how many products are in each category?';
const QUESTION_MCP = 'Research e2e marker charlie: how many customers do we have and how many products are in each category?';

const QUESTION_TOOLS = 'Research e2e marker delta: how many customers do we have and how many products are in each category?';

const fakeEmbeddings = {
  getDimensions: () => 1536,
  getProviderName: () => 'fake',
  generateEmbedding: async (text: string) => vector(text),
  generateEmbeddings: async (texts: string[]) => texts.map(vector),
};
function vector(text: string): number[] {
  const seed = createHash('sha256').update(text).digest();
  return Array.from({ length: 1536 }, (_, i) => (seed[i % 32] - 128) / 128 + (i % 7) / 100);
}

/** Parses an SSE body into its JSON events. */
function parseSse(body: string): any[] {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice('data: '.length)));
}

describeIf('Deep research end to end (PostgreSQL + Neo4j, fake chat model, HTTP API and MCP)', () => {
  jest.setTimeout(10 * 60 * 1000);

  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let suites: SuiteInstallService;
  let fake: FakeResearchLlm;
  let userId: string;
  let roleId: string;
  let token: string;
  let ontologyId: string;
  const chatIds: string[] = [];

  // Every message the loggers received while the research tests ran
  const logLines: string[] = [];
  let restoreWrites: Array<() => void> = [];

  // The text a log line must never hold: questions, sub-question texts, SQL
  let sq1Text = '';
  let sq2Text = '';
  let sqlTexts: string[] = [];

  // State handed from one test to the next
  let httpChatId = '';
  let httpMessageId = '';
  let httpStream: any[] = [];

  async function api(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    const res = await app.inject({
      method,
      url: `/api${url}`,
      headers: payload === undefined ? { authorization: `Bearer ${token}` } : { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let body: any = null;
    try {
      body = res.body ? JSON.parse(res.body) : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body, data: body && typeof body === 'object' && 'data' in body ? body.data : body };
  }

  async function until<T>(what: string, read: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 5 * 60 * 1000): Promise<T> {
    const stop = Date.now() + timeoutMs;
    for (;;) {
      const v = await read();
      if (done(v)) return v;
      if (Date.now() > stop) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(v).slice(0, 500)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async function dropBenchDb() {
    const c = new Client(pg);
    await c.connect();
    try {
      await c.query(`DROP DATABASE IF EXISTS "${BENCH_DB}" WITH (FORCE)`);
      await c.query(`DROP ROLE IF EXISTS "${BENCH_DB}_ro"`);
    } finally {
      await c.end();
    }
  }

  async function cleanSuite() {
    const row = await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } });
    if (row) {
      await prisma.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { status: 'failed' } });
      await suites
        .uninstall(KEY, { id: userId, email: 'e2e', roles: ['admin'], permissions: PERMISSIONS, isActive: true } as any)
        .catch(() => prisma.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: KEY } }));
      await suites.waitForIdle(KEY);
    }
    await dropBenchDb();
  }

  /** Captures every message the Nest loggers receive (the testing module silences their output). */
  function captureLogs() {
    const take = (message: unknown, ...rest: unknown[]) => {
      logLines.push([message, ...rest].map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join(' '));
    };
    Logger.overrideLogger({ log: take, error: take, warn: take, debug: take, verbose: take } as any);
    restoreWrites.push(() => Logger.overrideLogger(false));
  }

  async function createChat(name: string): Promise<string> {
    const res = await api('POST', '/data-agent/chats', { name, ontologyId });
    expect(res.status).toBe(201);
    chatIds.push(res.data.id);
    return res.data.id;
  }

  async function sendMessage(chatId: string, content: string, mode: 'standard' | 'deep_research') {
    return api('POST', `/data-agent/chats/${chatId}/messages`, { content, mode });
  }

  /** Streams the pending message to its end and returns the SSE events. */
  async function stream(chatId: string, messageId: string) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/data-agent/chats/${chatId}/messages/${messageId}/stream`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    return parseSse(res.body);
  }

  async function setResearch(research: Record<string, unknown>) {
    const res = await api('PATCH', '/system-settings', { dataAgent: { research } });
    expect(res.status).toBe(200);
  }

  /** The system settings row as stored, before any resolving. */
  async function storedSettingsRow() {
    const row = await prisma.systemSettings.findFirstOrThrow({ where: { key: 'global' } });
    return { id: row.id, value: row.value as any };
  }

  /** Writes `research.enabled: false` into the stored row, as a deployment from before #540 can hold it. */
  async function storeOldSwitchOff() {
    const { id, value } = await storedSettingsRow();
    const dataAgent = { ...value.dataAgent, research: { ...value.dataAgent?.research, enabled: false } };
    await prisma.systemSettings.update({ where: { id }, data: { value: { ...value, dataAgent } } });
  }

  beforeAll(async () => {
    process.env.BENCHMARK_DB_NAME = BENCH_DB;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmbeddingService)
      .useValue({
        getProvider: () => fakeEmbeddings,
        getEnabledProviders: () => [{ name: 'fake', enabled: true, dimensions: 1536, isDefault: true }],
        getDefaultProvider: () => 'fake',
      })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    suites = app.get(SuiteInstallService);
    suites.pollMs = 200;

    // The reference SQL of the two sub-questions, by question text
    const loaded = app.get(SuiteRegistry).load(KEY);
    const questions = loaded.questions as Array<{ id: string; question: string; referenceSql?: string }>;
    const q1 = questions.find((q) => q.id === SQ1_ID)!;
    const q2 = questions.find((q) => q.id === SQ2_ID)!;
    sq1Text = q1.question;
    sq2Text = q2.question;
    const byText = new Map([
      [q1.question, q1.referenceSql!],
      [q2.question, q2.referenceSql!],
    ]);
    sqlTexts = [q1.referenceSql!, q2.referenceSql!].map((s) => s.trim());

    // A fake chat model and a configured provider, without a key
    const osi = loaded.manifest.buildSemanticModel().semantic_model[0] as any;
    const datasetNames: string[] = osi.datasets.map((d: any) => d.name);
    fake = new FakeResearchLlm(
      (text) => byText.get(text) ?? null,
      [
        { id: 'sq1', text: sq1Text, concepts: ['Customer'] },
        { id: 'sq2', text: sq2Text, concepts: ['Product', 'Category'] },
      ],
      (sql) => {
        const datasets = datasetNames.filter((n) => new RegExp(`\\b${n}\\b`, 'i').test(sql));
        const relationships = (osi.relationships as Array<{ name: string; from: string; to: string }>)
          .filter((r) => datasets.includes(r.from) && datasets.includes(r.to))
          .map((r) => r.name);
        return { datasets, relationships };
      },
    );
    const llm = app.get(LlmService);
    jest.spyOn(llm, 'getEnabledProviders').mockResolvedValue([{ id: 'fake-openai', name: 'openai', type: 'openai', enabled: true, isDefault: true } as any]);
    jest.spyOn(llm, 'getChatModel').mockResolvedValue(fake);
    jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(llm, 'resolveModelName').mockResolvedValue('fake-model');
    jest.spyOn(llm, 'getPhaseModels').mockImplementation(async () => {
      const keys = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart', 'research_scope', 'research_reflect', 'research_investigate'];
      const models: any = {};
      const info: any = {};
      for (const k of keys) {
        models[k] = fake;
        info[k] = { model: 'fake-model', reasoningEffort: null, temperature: 0 };
      }
      return { models, info };
    });
    jest.spyOn(llm, 'getToolCallingModel').mockImplementation(async () => ({ model: fake, withoutReasoning: null }));

    // An admin user with the permissions of the path, signed in with a real JWT
    const permissions = [];
    for (const name of PERMISSIONS) {
      permissions.push(await prisma.permission.upsert({ where: { name }, update: {}, create: { name } }));
    }
    const role = await prisma.role.create({
      data: { name: `e2e-research-${randomUUID()}`, rolePermissions: { create: permissions.map((p) => ({ permissionId: p.id })) } },
    });
    roleId = role.id;
    // As in the product: only an administrator does this, and is owner of everything
    const administrator = await prisma.role.upsert({ where: { name: 'admin' }, update: {}, create: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: `research-e2e-${randomUUID()}@example.com`, isActive: true, userRoles: { create: [{ roleId }, { roleId: administrator.id }] } },
    });
    userId = user.id;
    token = app.get(JwtService, { strict: false }).sign({ sub: user.id, email: user.email, roles: [role.name] });
    await cleanSuite();
  });

  afterAll(async () => {
    restoreWrites.forEach((restore) => restore());
    if (!app) return;
    await setResearch({ maxParallel: 3, investigation: { mode: DEFAULT_MODE } }).catch(() => undefined);
    await cleanSuite().catch(() => undefined);
    await prisma.dataChat.deleteMany({ where: { id: { in: chatIds } } });
    await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.role.deleteMany({ where: { id: roleId } });
    await app.close();
  });

  it('1. installs the fixture suite and makes its ontology available to the Data Agent', async () => {
    // Known caps and mode in this database, whatever an earlier run left
    await setResearch({ maxParallel: 3, investigation: { mode: 'pipeline' } });

    const accepted = await api('POST', `/benchmarks/suites/${KEY}/install`);
    expect(accepted.status).toBe(202);
    const detail = await until(
      'the suite install',
      async () => (await api('GET', `/benchmarks/suites/${KEY}`)).data,
      (d) => !['not_installed', 'installing'].includes(d.state),
    );
    expect(detail.install.status).toBe('ready');
    ontologyId = detail.install.ontologyId;
    expect(ontologyId).toBeTruthy();

    // The curated business layer holds the concepts the brief names
    const concepts = await api('GET', `/ontologies/${ontologyId}/business/concepts?pageSize=100`);
    expect(concepts.status).toBe(200);
    const names = (concepts.data.items ?? concepts.data.concepts ?? []).map((c: any) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Customer', 'Product', 'Category']));

    const patched = await api('PATCH', `/ontologies/${ontologyId}`, { dataAgentEnabled: true });
    expect(patched.status).toBe(200);
    captureLogs(); // from here on, every log line is checked in the last test
  });

  it('2. accepts a Deep research message with an old research.enabled: false stored (#540)', async () => {
    await storeOldSwitchOff();
    const features = await api('GET', '/data-agent/features');
    expect(features.status).toBe(200);
    expect(features.data).not.toHaveProperty('research');

    const chatId = await createChat('research e2e: old switch');
    const sent = await sendMessage(chatId, QUESTION_HTTP, 'deep_research');
    expect(sent.status).toBe(201);
    expect(sent.data.assistantMessage.metadata).toEqual({ mode: 'deep_research' });

    // No mode still means Standard
    const standard = await api('POST', `/data-agent/chats/${chatId}/messages`, { content: 'How many customers do we have?' });
    expect(standard.status).toBe(201);
    expect(standard.data.assistantMessage.metadata).toEqual({});
    expect(fake.calls).toBe(0);
  });

  it('3. the next settings change drops the old key and keeps the caps', async () => {
    expect((await storedSettingsRow()).value.dataAgent.research.enabled).toBe(false);
    await setResearch({ maxParallel: 3 });
    const { value } = await storedSettingsRow();
    expect(value.dataAgent.research).not.toHaveProperty('enabled');
    expect(value.dataAgent.research).toMatchObject({ maxParallel: 3, maxQueries: expect.any(Number), budgetUsd: expect.any(Number) });
  });

  it('4. a Deep research message streams to completion with a report, evidence and executed queries', async () => {
    httpChatId = await createChat('research e2e: http');
    const sent = await sendMessage(httpChatId, QUESTION_HTTP, 'deep_research');
    expect(sent.status).toBe(201);
    httpMessageId = sent.data.assistantMessage.id;
    expect(sent.data.assistantMessage.status).toBe('generating');

    httpStream = await stream(httpChatId, httpMessageId);
    const types = httpStream.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['message_start', 'research_brief', 'sub_question_start', 'sub_question_complete', 'finding', 'report', 'message_complete']));
    expect(types).not.toContain('message_error');
    expect(types[types.length - 1]).toBe('message_complete');

    const complete = httpStream.find((e) => e.type === 'message_complete');
    const metadata = complete.metadata;
    expect(metadata.mode).toBe('deep_research');
    expect(metadata.research.limits.investigation.mode).toBe('pipeline');
    expect(metadata.research.scopeOutcome).toBe('brief');
    expect(metadata.research.brief.subQuestions.map((s: any) => s.id)).toEqual(['sq1', 'sq2']);

    // The report: two findings, each with a result, evidence and a status
    const report = metadata.research.report;
    expect(report.writer).toBe('model');
    expect(report.stoppedBy).toBeNull();
    expect(report.findings).toHaveLength(2);
    for (const f of report.findings) {
      expect(['confirmed', 'inconclusive']).toContain(f.status);
      expect(f.rowCount).toBeGreaterThan(0);
      expect(f.columns.length).toBeGreaterThan(0);
      expect(f.evidence).toBeTruthy();
      expect(f.evidence.datasets.length).toBeGreaterThan(0);
    }
    expect(report.findings.map((f: any) => f.evidence.datasets).flat()).toEqual(expect.arrayContaining(['customers', 'products', 'categories']));
    expect(report.slots.unknown).toBe(0);
    expect(report.slots.placed).toBeGreaterThanOrEqual(2);
    expect(report.unanswered).toEqual([]);
    // Code placed the figures: no slot id reached the text or the stream
    expect(report.answer).not.toContain('{{');
    expect(report.answer).toContain('What we found');
    const streamedText = httpStream.filter((e) => e.type === 'message_chunk').map((e) => e.content).join('');
    expect(streamedText).not.toContain('{{');

    // Executed queries: every statement ran against the fixture warehouse and returned rows
    const queries: any[] = metadata.executedQueries;
    expect(queries.length).toBeGreaterThanOrEqual(2);
    const finalQueries = queries.filter((q) => q.kind !== 'corroboration' && q.kind !== 'probe');
    expect(finalQueries.length).toBeGreaterThanOrEqual(2);
    for (const q of finalQueries) {
      expect(q.error).toBeUndefined();
      expect(q.engine).toBe('warehouse');
      expect(q.rowCount).toBeGreaterThan(0);
      expect(q.sql).toMatch(/^\s*SELECT/i);
    }
    expect(queries.map((q) => q.subQuestionId)).toEqual(expect.arrayContaining(['sq1', 'sq2']));

    // Budget usage and caveats
    const budget = metadata.research.budget;
    expect(budget.subQuestions).toBe(2);
    expect(budget.queries).toBeGreaterThanOrEqual(2);
    expect(budget.queries).toBeLessThanOrEqual(budget.maxQueries);
    expect(budget.llmCalls).toBeGreaterThan(0);
    expect(budget.llmCalls).toBeLessThanOrEqual(budget.maxLlmCalls);
    expect(report.totals).toMatchObject({ subQuestions: 2, plannedSubQuestions: 2 });
    expect(report.totals.queries).toBeGreaterThanOrEqual(2);
    expect(Array.isArray(metadata.caveats ?? [])).toBe(true);
    expect(metadata.evidence).toBeTruthy();

    // The fake answered each stage
    for (const stage of ['scope_tools', 'brief', 'sql', 'reflect', 'report']) {
      expect(fake.stages[stage]).toBeGreaterThan(0);
    }
  });

  it('5. GET /chats/:id returns the stored answer, and the audit event names the mode', async () => {
    const chat = await api('GET', `/data-agent/chats/${httpChatId}`);
    expect(chat.status).toBe(200);
    const assistant = chat.data.messages.find((m: any) => m.id === httpMessageId);
    expect(assistant.status).toBe('complete');
    expect(assistant.metadata.mode).toBe('deep_research');
    const streamed = httpStream.find((e) => e.type === 'message_complete');
    expect(assistant.content).toBe(streamed.content);
    expect(assistant.metadata.research.report.findings).toHaveLength(2);
    expect(assistant.metadata.research.budget).toEqual(streamed.metadata.research.budget);
    expect(assistant.metadata.executedQueries.map((q: any) => q.id)).toEqual(streamed.metadata.executedQueries.map((q: any) => q.id));

    const audit = await prisma.auditEvent.findFirst({
      where: { action: 'data_agent.answer_completed', targetId: httpMessageId },
    });
    expect(audit).toBeTruthy();
    expect(audit!.actorUserId).toBe(userId);
    const meta: any = audit!.meta;
    expect(meta).toMatchObject({ chatId: httpChatId, messageId: httpMessageId, ontologyId, mode: 'deep_research', outcome: 'answer' });
    const auditText = JSON.stringify(meta);
    expect(auditText).not.toContain('marker alpha');
    expect(auditText).not.toMatch(/SELECT/i);

    // The finished run is no longer running: answer-now has nothing to stop
    const late = await api('POST', `/data-agent/chats/${httpChatId}/messages/${httpMessageId}/answer-now`);
    expect(late.status).toBe(409);
    expect(JSON.stringify(late.body)).toContain('RESEARCH_NOT_RUNNING');
  });

  it('6. "Answer now" on a running run returns 202 and the run still ends with a report', async () => {
    // One sub-question at a time, so the first reflection comes before the second sub-question
    await setResearch({ maxParallel: 1 });
    const chatId = await createChat('research e2e: answer now');
    const sent = await sendMessage(chatId, QUESTION_STOP, 'deep_research');
    expect(sent.status).toBe(201);
    const messageId: string = sent.data.assistantMessage.id;

    const gate = fake.holdNextReflection();
    const reportGate = fake.holdNextReport();
    const running = stream(chatId, messageId);
    await gate.entered; // sub-question 1 ended; the model waits in the reflection

    const during = await storedMessage(messageId);
    expect(during.status).toBe('generating');
    expect(during.metadata).toMatchObject({ claimed: true, mode: 'deep_research' });
    expect(during.answerNowRequestedAt).toBeNull();
    const stopped = await api('POST', `/data-agent/chats/${chatId}/messages/${messageId}/answer-now`);
    expect(stopped.status).toBe(202);
    expect(stopped.data).toMatchObject({ messageId, status: 'stopping' });
    const askedAt = (await storedMessage(messageId)).answerNowRequestedAt;
    expect(askedAt).toBeInstanceOf(Date);
    // The stop ends the waiting reflection call itself (#847): the run goes on to its report without `gate.release()`
    await reportGate.entered;
    const again = await api('POST', `/data-agent/chats/${chatId}/messages/${messageId}/answer-now`);
    expect(again.status).toBe(202); // still writing the report: already stopping, still accepted
    expect((await storedMessage(messageId)).answerNowRequestedAt).toEqual(askedAt);
    gate.release();
    reportGate.release();

    const events = await running;
    const types = events.map((e) => e.type);
    expect(types).not.toContain('message_error');
    expect(types).toContain('research_stopped');
    expect(events.find((e) => e.type === 'research_stopped')).toMatchObject({ cap: 'user' });
    const complete = events.find((e) => e.type === 'message_complete');
    const report = complete.metadata.research.report;
    expect(report).toBeTruthy();
    expect(report.stoppedBy).toBe('user');
    // Sub-question 1 has its finding; sub-question 2 was not run and is listed as unanswered
    expect(report.findings.map((f: any) => f.subQuestionId)).toContain('sq1');
    expect(report.findings.find((f: any) => f.subQuestionId === 'sq1').rowCount).toBeGreaterThan(0);
    expect(report.unanswered.length).toBeGreaterThan(0);
    expect(report.answer).not.toContain('{{');
    expect(complete.metadata.research.budget.subQuestions).toBe(1);
    // No longer running: the stored answer has ended, and answer-now has nothing to stop
    const after = await storedMessage(messageId);
    expect(after.status).toBe('complete');
    expect(after.metadata).not.toHaveProperty('claimed');
    expect(after.stopRequestedAt).toBeNull();
    const late = await api('POST', `/data-agent/chats/${chatId}/messages/${messageId}/answer-now`);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('RESEARCH_NOT_RUNNING');
    const outcomes = await prisma.auditEvent.findMany({ where: { action: 'data_agent.answer_now', targetId: messageId }, orderBy: { createdAt: 'asc' } });
    expect(outcomes.map((a) => (a.meta as any).outcome)).toEqual(['stopping', 'already_stopping', 'not_running']);

    const audit = await prisma.auditEvent.findFirst({ where: { action: 'data_agent.answer_now', targetId: messageId } });
    expect(audit).toBeTruthy();
    expect(audit!.meta).toMatchObject({ chatId, messageId });
    const completed = await prisma.auditEvent.findFirst({ where: { action: 'data_agent.answer_completed', targetId: messageId } });
    expect((completed!.meta as any).mode).toBe('deep_research');

    await setResearch({ maxParallel: 3 });
  });

  it('6b. an "Answer now" that only the database holds (another API process got it) ends in the report (#1422)', async () => {
    await setResearch({ maxParallel: 1 });
    const chatId = await createChat('research e2e: stored answer now');
    const sent = await sendMessage(chatId, QUESTION_STOP, 'deep_research');
    expect(sent.status).toBe(201);
    const messageId: string = sent.data.assistantMessage.id;
    const gate = fake.holdNextReflection();
    const reportGate = fake.holdNextReport();
    const running = stream(chatId, messageId);
    await gate.entered;

    // As another API process writes it: nothing in this one is told
    await prisma.dataChatMessage.update({ where: { id: messageId }, data: { answerNowRequestedAt: new Date() } });
    // Only the stored request can end the held reflection and lead to the report
    await reportGate.entered;
    expect((await prisma.dataChatMessage.findUniqueOrThrow({ where: { id: messageId } })).status).toBe('generating');
    gate.release();
    reportGate.release();

    const events = await running;
    expect(events.map((e) => e.type)).not.toContain('message_error');
    expect(events.find((e) => e.type === 'research_stopped')).toMatchObject({ cap: 'user' });
    const after = await prisma.dataChatMessage.findUniqueOrThrow({ where: { id: messageId } });
    expect(after.status).toBe('complete');
    expect(after.content.length).toBeGreaterThan(0);
    const { report } = (after.metadata as any).research;
    expect(report.stoppedBy).toBe('user');
    expect(report.findings.map((f: any) => f.subQuestionId)).toContain('sq1');
    expect(report.unanswered.length).toBeGreaterThan(0);
    await setResearch({ maxParallel: 3 });
  });

  it('7. MCP ask_question with mode deep_research returns the report', async () => {
    const permissions = ['ontologies:read', 'data_agent:read', 'data_agent:write'];
    const server = app.get(McpServerService).createServer({
      user: { id: userId, email: 'research-e2e', userRoles: [{ role: { name: 'admin', rolePermissions: [] } }], permissions, isActive: true } as any,
      userId,
      clientId: 'research-e2e-client',
      oauthClientId: randomUUID(),
      clientName: 'Research e2e',
      grantId: randomUUID(),
      scopes: permissions,
      permissions,
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new McpClient({ name: 'research-e2e', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    try {
      const result: any = await client.callTool({
        name: 'ask_question',
        arguments: { ontologyId, question: QUESTION_MCP, mode: 'deep_research' },
      });
      expect(result.isError).not.toBe(true);
      const out = result.structuredContent;
      expect(out.status).toBe('complete');
      expect(out.mode).toBe('deep_research');
      expect(out.chatId).toBeTruthy();
      chatIds.push(out.chatId);
      expect(out.report.findings).toHaveLength(2);
      for (const f of out.report.findings) {
        expect(['confirmed', 'inconclusive']).toContain(f.status);
        expect(f.rowCount).toBeGreaterThan(0);
      }
      expect(out.report.unanswered).toEqual([]);
      expect(out.report.stoppedBy).toBeNull();
      expect(out.report.answer).not.toContain('{{');

      // The chat it created is a Deep research chat in the user's list
      const chat = await api('GET', `/data-agent/chats/${out.chatId}`);
      const assistant = chat.data.messages.find((m: any) => m.role === 'assistant');
      expect(assistant.metadata.mode).toBe('deep_research');
      const audit = await prisma.auditEvent.findFirst({ where: { action: 'data_agent.answer_completed', targetId: assistant.id } });
      expect((audit!.meta as any).mode).toBe('deep_research');
    } finally {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }

    // The tool is audited by name and outcome, never by its question
    const tool = await prisma.auditEvent.findFirst({ where: { actorUserId: userId, action: { contains: 'mcp' } }, orderBy: { createdAt: 'desc' } });
    expect(tool).toBeTruthy();
    expect(JSON.stringify(tool!.meta)).not.toContain('marker charlie');
  });

  it('8. MCP ask_question with mode deep_research is accepted with an old research.enabled: false stored (#540)', async () => {
    await storeOldSwitchOff();
    const permissions = ['ontologies:read', 'data_agent:read', 'data_agent:write'];
    const server = app.get(McpServerService).createServer({
      user: { id: userId, email: 'research-e2e', userRoles: [{ role: { name: 'admin', rolePermissions: [] } }], permissions, isActive: true } as any,
      userId,
      clientId: 'research-e2e-client',
      oauthClientId: randomUUID(),
      clientName: 'Research e2e',
      grantId: randomUUID(),
      scopes: permissions,
      permissions,
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new McpClient({ name: 'research-e2e', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    try {
      const result: any = await client.callTool({
        name: 'ask_question',
        arguments: { ontologyId, question: QUESTION_MCP, mode: 'deep_research' },
      });
      expect(result.isError).not.toBe(true);
      const out = result.structuredContent;
      chatIds.push(out.chatId);
      expect(out.status).toBe('complete');
      expect(out.mode).toBe('deep_research');
      expect(out.report.findings).toHaveLength(2);
    } finally {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  });

  /** Calls of the warehouse from now on: dry runs and statements. */
  function watchWarehouse() {
    const discovery = app.get(DiscoveryService, { strict: false });
    const spies = [jest.spyOn(discovery, 'validateQuery'), jest.spyOn(discovery, 'executeQuery')];
    return { calls: () => spies.reduce((n, s) => n + s.mock.calls.length, 0), restore: () => spies.forEach((s) => s.mockRestore()) };
  }

  const settle = () => new Promise((r) => setTimeout(r, 500));
  const storedMessage = (id: string) => prisma.dataChatMessage.findUniqueOrThrow({ where: { id } });

  async function pending(name: string, content: string, mode: 'standard' | 'deep_research') {
    const chatId = await createChat(name);
    const sent = await sendMessage(chatId, content, mode);
    expect(sent.status).toBe(201);
    return { chatId, messageId: sent.data.assistantMessage.id as string };
  }

  it('9a. Stop ends a Standard answer and keeps its partial text; meanwhile its activity is stored and a second stream is 409 (#817)', async () => {
    const { chatId, messageId } = await pending('research e2e: stop standard', sq1Text, 'standard');
    const url = `/data-agent/chats/${chatId}/messages/${messageId}`;
    const gate = fake.holdNextStream();
    const running = stream(chatId, messageId);
    await gate.entered; // the data ran and the explainer wrote its first piece

    const during = await until(
      'the stored activity',
      () => storedMessage(messageId),
      (m) => Array.isArray((m.metadata as any).activity),
      10_000,
    );
    expect(during.status).toBe('generating');
    expect(during.metadata).toMatchObject({ claimed: true });
    const second = await api('POST', `${url}/stream`);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('ANSWER_IN_PROGRESS');

    const calls = fake.calls;
    const warehouse = watchWarehouse();
    try {
      const stopped = await api('POST', `${url}/stop`);
      expect(stopped.status).toBe(202);
      expect(stopped.data).toEqual({ status: 'stopping' });

      const events = await running;
      expect(events[events.length - 1]).toMatchObject({ type: 'message_complete', status: 'cancelled', content: PARTIAL_ANSWER });
      expect(events.map((e) => e.type)).not.toContain('message_error');
      gate.release();
      await settle();
      expect(fake.calls).toBe(calls);
      expect(warehouse.calls()).toBe(0);
    } finally {
      warehouse.restore();
    }

    const after = await storedMessage(messageId);
    expect(after.status).toBe('cancelled');
    expect(after.content).toBe(PARTIAL_ANSWER);
    // The end of the answer is what stays: no later activity write replaced it
    expect(after.metadata).not.toHaveProperty('claimed');
    expect((after.metadata as any).llmCallCount).toBeGreaterThan(0);
    expect((await prisma.llmTrace.count({ where: { messageId } }))).toBeGreaterThan(0);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'data_agent.answer_stopped', targetId: messageId } });
    expect(audit.meta).toEqual({ chatId, messageId });
    const completed = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'data_agent.answer_completed', targetId: messageId } });
    expect((completed.meta as any).outcome).toBe('stopped');

    const late = await api('POST', `${url}/stop`);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('ANSWER_NOT_RUNNING');
  });

  it.each([
    // As another API process writes it: nothing in this one is told
    ['9b. Standard, a stop that only the database holds', 'standard' as const, () => fake.holdNextRouter()],
    ['10. Deep research, the stop route', 'deep_research' as const, () => fake.holdNextReflection()],
  ])('%s: the answer ends, and nothing more is asked of the model or the warehouse (#817)', async (_n, mode, hold) => {
    if (mode === 'deep_research') await setResearch({ maxParallel: 1 });
    const { chatId, messageId } = await pending(`research e2e: stored stop ${mode}`, mode === 'standard' ? sq1Text : QUESTION_STOP, mode);
    const gate = hold();
    const running = stream(chatId, messageId);
    await gate.entered;
    const calls = fake.calls;
    const warehouse = watchWarehouse();
    try {
      if (mode === 'standard') {
        await prisma.dataChatMessage.update({ where: { id: messageId }, data: { stopRequestedAt: new Date() } });
      } else {
        expect((await api('POST', `/data-agent/chats/${chatId}/messages/${messageId}/stop`)).status).toBe(202);
      }
      const events = await running;
      expect(events[events.length - 1]).toMatchObject({ type: 'message_complete', status: 'cancelled' });
      expect(events.map((e) => e.type)).not.toContain('message_error');

      // The step under way goes on and finds itself refused
      gate.release();
      await settle();
      expect(fake.calls).toBe(calls);
      expect(warehouse.calls()).toBe(0);
    } finally {
      warehouse.restore();
    }
    const after = await storedMessage(messageId);
    expect(after.status).toBe('cancelled');
    if (mode === 'deep_research') {
      expect(after.metadata).toMatchObject({ mode: 'deep_research' });
      // No longer running: nothing of the claim is left, and answer-now has nothing to stop
      expect(after.metadata).not.toHaveProperty('claimed');
      const late = await api('POST', `/data-agent/chats/${chatId}/messages/${messageId}/answer-now`);
      expect(late.status).toBe(409);
      expect(late.body.code).toBe('RESEARCH_NOT_RUNNING');
      await setResearch({ maxParallel: 3 });
    }
  });

  it('11. mode tools: probes, is refused an invented join, and answers from the accepted statement (#859)', async () => {
    await setResearch({ investigation: { mode: 'tools' } });
    try {
      const chatId = await createChat('research e2e: tools');
      const sent = await sendMessage(chatId, QUESTION_TOOLS, 'deep_research');
      expect(sent.status).toBe(201);
      const routed = fake.stages.sql;
      const events = await stream(chatId, sent.data.assistantMessage.id);
      expect(events.map((e) => e.type)).not.toContain('message_error');
      expect(fake.stages.investigate).toBe(6);
      expect(fake.stages.sql).toBe(routed); // no router and no SQL writer

      const { metadata } = events.find((e) => e.type === 'message_complete');
      const { research } = metadata;
      expect(research.limits.investigation.mode).toBe('tools');
      expect(research.subQuestions).toEqual(
        ['sq1', 'sq2'].map((subQuestionId) => ({
          subQuestionId,
          investigation: { mode: 'tools', toolCalls: 3, retrieves: 0, probes: 1, submits: 2, rejected: [{ code: 'join_not_declared' }] },
        })),
      );
      expect(research.report.findings).toHaveLength(2);
      for (const f of research.report.findings) {
        expect(['confirmed', 'inconclusive']).toContain(f.status);
        expect(f.rowCount).toBeGreaterThan(0);
      }
      expect(research.report.unanswered).toEqual([]);

      const queries: any[] = metadata.executedQueries;
      const probes = queries.filter((q) => q.kind === 'exploration');
      expect(probes).toHaveLength(2);
      for (const q of probes) expect(q).toMatchObject({ sql: PROBE_SQL, purpose: PROBE_PURPOSE, rowCount: 1 });
      // The refused statement never reached the warehouse
      expect(queries.some((q) => q.sql.includes('p.id = c.id'))).toBe(false);
      for (const sql of sqlTexts) expect(queries.some((q) => q.kind !== 'exploration' && q.sql.trim() === sql)).toBe(true);

      const activity = events.filter((e) => e.type === 'activity' && ['probe_done', 'submit_checked'].includes(e.kind));
      expect(activity.filter((e) => e.kind === 'submit_checked').map((e) => [e.detail.accepted, e.detail.code]).sort()).toEqual([
        [false, 'join_not_declared'],
        [false, 'join_not_declared'],
        [true, undefined],
        [true, undefined],
      ]);
      expect(JSON.stringify(activity)).not.toMatch(/SELECT|marker/);
    } finally {
      await setResearch({ investigation: { mode: DEFAULT_MODE } });
    }
  });

  it('12. no question text, sub-question text or SQL reached a log line', async () => {
    expect(logLines.length).toBeGreaterThan(0); // the capture saw the run
    const joined = logLines.join('');
    expect(joined).toContain('Research run'); // ...including the research graph's own lines
    const forbidden = [
      'marker alpha',
      'marker bravo',
      'marker charlie',
      'marker delta',
      PROBE_PURPOSE,
      QUESTION_HTTP,
      PARTIAL_ANSWER,
      sq1Text,
      sq2Text,
      'knecta_bench.',
      ...sqlTexts,
      'COUNT(*)',
    ];
    for (const text of forbidden) {
      expect({ text: text.slice(0, 60), found: joined.includes(text) }).toEqual({ text: text.slice(0, 60), found: false });
    }
  });
});
