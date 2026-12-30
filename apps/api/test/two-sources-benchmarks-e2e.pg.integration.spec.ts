/**
 * #649: the two-source suite (`knecta-two-sources`), end to end, on a real
 * PostgreSQL and Neo4j, through the real HTTP API and MCP `ask_question`.
 *
 * Stubbed: the models only. Embeddings come from a fake provider and the chat
 * model is a deterministic fake that answers from SQL written here. Databases,
 * logins, connections, the relationship proofs, the ontology graph, the value
 * index, every SQL statement, the DuckDB combine and the grading are real.
 *
 * Path: install the suite (two databases, two connections), run the component
 * checks, ask about the second connection only, ask across both in Standard
 * mode, in Deep research and through MCP, ask what no declared relationship
 * answers, run a benchmark with a standard and a Deep research arm, uninstall.
 *
 * Opt-in: runs only when BENCHMARK_E2E_IT=1; the CI job "Benchmarks End to End
 * (fake model)" matches it by its file name. Needs what
 * `benchmarks-e2e.pg.integration.spec.ts` needs. Without Neo4j, for a local
 * run only, E2E_MEMORY_GRAPH=1 holds the ontology graph in memory
 * (`helpers/memory-graph.ts`).
 *
 *   BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_649 \
 *   BENCHMARK_DB_NAME=knecta_benchmark_649 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js two-sources-benchmarks-e2e.pg -w 1
 */
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { RunnableLambda } from '@langchain/core/runnables';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { LlmService } from '../src/llm/llm.service';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { ComponentChecksService } from '../src/benchmarks/checks/component-checks.service';
import { BenchmarksService } from '../src/benchmarks/runner/benchmarks.service';
import { scorecardSchema } from '../src/benchmarks/scorecard/scorecard.schema';
import { benchmarkCheckRunResultsSchema } from '../src/benchmarks/benchmarks.schemas';
import { McpServerService } from '../src/mcp/mcp-server.service';
import { useMemoryGraph } from './helpers/memory-graph';

const enabled = process.env.BENCHMARK_E2E_IT === '1';
const describeIf = enabled ? describe : describe.skip;

const KEY = 'knecta-two-sources';
const BENCH_BASE = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_e2e_it';
const ERP_DB = `${BENCH_BASE}_two_sources`;
const SUPPORT_DB = `${ERP_DB}_support`;
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD,
  database: process.env.POSTGRES_DB || 'appdb',
};
const PERMISSIONS = ['benchmarks:read', 'benchmarks:run', 'ontologies:read', 'ontologies:write', 'data_agent:read', 'data_agent:write'];

const HOURS = 'ts_x_hours_by_region';
const SEGMENTS = 'ts_x_tickets_by_segment';
const PRIORITY = 'ts_one_tickets_by_priority';
const NA = 'ts_na_sessions_by_segment';

/** What the fake model writes for a question across both connections: one query per connection and the combine. */
interface CrossScript {
  tickets: { sql: string };
  customers: { sql: string };
  combine: (tickets: string, customers: string) => string;
}
const CROSS: Record<string, CrossScript> = {
  [HOURS]: {
    tickets: { sql: 'SELECT t.customer_ref AS link_1_k1, SUM(t.hours_spent) AS support_hours FROM bench_support.tickets t GROUP BY t.customer_ref' },
    customers: { sql: 'SELECT c.customer_code AS link_1_k1, c.region FROM bench_erp.customers c' },
    combine: (t, c) => `SELECT c.region, SUM(t.support_hours) AS support_hours FROM ${t} t JOIN ${c} c ON t.link_1 = c.link_1 GROUP BY c.region`,
  },
  [SEGMENTS]: {
    tickets: { sql: 'SELECT t.customer_ref AS link_1_k1, COUNT(*) AS tickets FROM bench_support.tickets t GROUP BY t.customer_ref' },
    customers: { sql: 'SELECT c.customer_code AS link_1_k1, c.segment FROM bench_erp.customers c' },
    combine: (t, c) => `SELECT c.segment, SUM(t.tickets) AS tickets FROM ${t} t JOIN ${c} c ON t.link_1 = c.link_1 GROUP BY c.segment`,
  },
};
const PRIORITY_SQL = 'SELECT t.priority, COUNT(*) AS tickets FROM bench_support.tickets t GROUP BY t.priority';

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

const textOf = (m: BaseMessage) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));

/**
 * A deterministic chat model for both modes. The question of a call is the
 * known question text found in its messages. It never chooses a connection:
 * it writes the query of each step the product's prompt names, by the dataset
 * that step reads.
 */
class FakeTwoSourcesLlm extends BaseChatModel {
  calls = 0;
  /** Question id by question text. */
  ids = new Map<string, string>();
  /** Business concept names per question id, for the Deep research brief. */
  concepts: Record<string, string[]> = {};

  constructor() {
    super({});
  }

  _llmType(): string {
    return 'fake-two-sources';
  }

  private usage() {
    return { input_tokens: 500, output_tokens: 100, total_tokens: 600 };
  }

  private question(messages: BaseMessage[]): { id: string; text: string } | null {
    for (const m of [...messages].reverse()) {
      for (const [text, id] of this.ids) if (textOf(m).includes(text)) return { id, text };
    }
    return null;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls += 1;
    const system = messages.find((m) => m._getType() === 'system');
    const systemText = system ? textOf(system) : '';
    let text = 'Done.';
    if (systemText.startsWith('You combine the results')) {
      // The tables are named by the product; the one with `region` or `segment` is the customers one
      const tables = [...systemText.matchAll(/### (step_\d+) [^\n]*\n[^\n]*\nColumns: ([^\n]*)/g)];
      const customers = tables.find((t) => /\b(region|segment) /.test(t[2]))?.[1];
      const tickets = tables.find((t) => t[1] !== customers)?.[1];
      const script = CROSS[this.question(messages)?.id ?? ''];
      text = script && tickets && customers ? `\`\`\`sql\n${script.combine(tickets, customers)}\n\`\`\`` : 'CANNOT_COMBINE: no script';
    } else if (systemText.includes('You write the final report of a research run')) {
      text = this.reportText(systemText);
    }
    const message = new AIMessage({ content: text, usage_metadata: this.usage() });
    return { generations: [{ text, message }], llmOutput: {} };
  }

  private reportText(prompt: string): string {
    const answered = [...prompt.matchAll(/### \[(f\d+)\][^\n]*\nPurpose:[^\n]*\nStatus: ([^\n]*)/g)]
      .filter((m) => !m[2].startsWith('not answerable'))
      .map((m) => m[1]);
    return [
      answered.length ? 'Each finding below comes from checked queries.' : 'The research found nothing it could answer.',
      '## What we found',
      answered.map((id) => `[${id}] This finding returned {{${id}.row_count}} row(s).`).join('\n\n') || 'No result.',
      '## What we could not answer',
      'What is listed as not answered was not researched.',
      '## Assumptions',
      '- None beyond the ones listed with each finding.',
    ].join('\n\n');
  }

  bindTools(_tools: unknown): any {
    return RunnableLambda.from(async () => {
      this.calls += 1;
      return new AIMessage({ content: 'Concepts known.', tool_calls: [], usage_metadata: this.usage() });
    });
  }

  withStructuredOutput(schema: any): any {
    const shape = schema?.shape ?? {};
    return RunnableLambda.from(async (messages: BaseMessage[]) => {
      this.calls += 1;
      const raw = new AIMessage({ content: '', usage_metadata: this.usage() });
      const asked = this.question(messages);
      const id = asked?.id ?? '';
      const reply = (parsed: unknown) => ({ raw, parsed });

      if ('subQuestions' in shape) {
        const concepts = this.concepts[id] ?? [];
        return reply({
          interpretation: 'Answer the question',
          concepts: concepts.map((name) => ({ name, role: 'entity' })),
          population: null,
          timeScope: null,
          subQuestions: [{ id: 'sq1', text: asked?.text ?? '', purpose: 'Answer the question', dependsOn: [], concepts }],
          noData: [],
          assumptions: [],
          alternatives: [],
        });
      }
      if ('decision' in shape) return reply({ decision: 'continue', reason: 'The plan answers the question', add: [], drop: [] });
      if ('route' in shape) {
        const single = id === PRIORITY;
        return reply({
          route: single ? 'simple' : 'analytical',
          intent: 'Answer the question',
          ambiguities: [],
          confidenceLevel: 'high',
          clarificationQuestions: [],
          followUpOf: null,
          query: single ? querySpec(PRIORITY_SQL, ['tickets'], 'tickets') : null,
          requiredConcepts: [],
          requirements: [],
        });
      }
      if ('steps' in shape) {
        const datasets = id === NA ? ['web_sessions', 'customers'] : ['tickets', 'customers'];
        return reply({
          complexity: 'analytical',
          intent: 'Answer the question',
          metrics: [],
          dimensions: [],
          timeWindow: null,
          filters: [],
          grain: 'per group',
          ambiguities: [],
          acceptanceChecks: [],
          shouldClarify: false,
          clarificationQuestions: [],
          confidenceLevel: 'high',
          followUpOf: null,
          requiredConcepts: [],
          requirements: [],
          steps: [{ id: 1, description: 'Answer the question', strategy: 'sql', dependsOn: [], datasets, expectedOutput: 'One row per group', chartType: null, measureDatasets: [datasets[0]], groupByDatasets: [] }],
        });
      }
      if ('queries' in shape) {
        const prompt = textOf(messages[0]);
        const queries = [...prompt.matchAll(/- Step (\d+): Read from connection [^\n]*? what step \d+ needs of ([a-z_, ]+)\./g)].map(([, step, datasets]) => {
          const dataset = datasets.includes('tickets') ? 'tickets' : 'customers';
          return { stepId: Number(step), ...querySpec(CROSS[id]?.[dataset].sql ?? 'SELECT 0', [dataset], dataset === 'tickets' ? 'tickets' : null), fullSql: CROSS[id]?.[dataset].sql ?? 'SELECT 0' };
        });
        return reply({ queries });
      }
      return reply(null);
    });
  }
}

function querySpec(sql: string, datasets: string[], measure: string | null) {
  return {
    sql,
    description: 'Read what the question needs',
    notes: '',
    datasetsUsed: datasets,
    relationshipsUsed: [],
    measureDatasets: measure ? [measure] : [],
    groupByColumns: [],
    expectedColumns: [],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    timeWindow: null,
    filters: [],
  };
}

/** Parses an SSE body into its JSON events. */
const parseSse = (body: string): any[] =>
  body.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice('data: '.length)));

/** Rows as label and number, sorted by label: a warehouse and DuckDB write decimals as text. */
const figures = (rows: unknown[][]) =>
  rows.map((r) => [String(r[0]), Number(r[1])] as [string, number]).sort((a, b) => a[0].localeCompare(b[0]));

describeIf('Two-source suite end to end (PostgreSQL + Neo4j, fake chat model, HTTP API and MCP)', () => {
  jest.setTimeout(20 * 60 * 1000);

  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let suites: SuiteInstallService;
  let checks: ComponentChecksService;
  let runner: BenchmarksService;
  let fake: FakeTwoSourcesLlm;
  let userId: string;
  let roleId: string;
  let token: string;
  let ontologyId: string;
  let connectionIds: string[] = [];
  const chatIds: string[] = [];
  const benchmarkIds: string[] = [];
  const questionText: Record<string, string> = {};
  /** The exact reference rows, computed here from the pack's rows, apart from any SQL. */
  const expected: Record<string, Array<[string, number]>> = {};
  /** Standard answer across both, compared with MCP. */
  let standardEvidence: any;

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

  async function until<T>(what: string, read: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 10 * 60 * 1000): Promise<T> {
    const stop = Date.now() + timeoutMs;
    for (;;) {
      const v = await read();
      if (done(v)) return v;
      if (Date.now() > stop) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(v).slice(0, 500)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  /** Rows of one query of the Knecta database server. */
  async function server(sql: string, params: unknown[]): Promise<any[]> {
    const c = new Client(pg);
    await c.connect();
    try {
      return (await c.query(sql, params)).rows;
    } finally {
      await c.end();
    }
  }
  const databases = async () => (await server('SELECT datname FROM pg_database WHERE datname = ANY($1) ORDER BY 1', [[ERP_DB, SUPPORT_DB]])).map((r) => r.datname);
  const roles = async () => (await server('SELECT rolname FROM pg_roles WHERE rolname = ANY($1) ORDER BY 1', [[`${ERP_DB}_ro`, `${SUPPORT_DB}_ro`]])).map((r) => r.rolname);

  /** Whatever an earlier run left. */
  async function cleanSuite() {
    const row = await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } });
    if (row) {
      await prisma.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { status: 'failed' } });
      await suites
        .uninstall(KEY, { id: userId, email: 'e2e', roles: ['admin'], permissions: PERMISSIONS, isActive: true } as any)
        .catch(() => prisma.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: KEY } }));
      await suites.waitForIdle(KEY);
    }
    for (const name of [SUPPORT_DB, ERP_DB]) {
      await server(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`, []);
      await server(`DROP ROLE IF EXISTS "${name}_ro"`, []);
    }
  }

  /** Asks in a chat of its own and returns the finished message's metadata and events. */
  async function ask(questionId: string, mode: 'standard' | 'deep_research') {
    const chat = await api('POST', '/data-agent/chats', { name: `e2e two sources ${questionId} ${mode}`, ontologyId });
    expect(chat.status).toBe(201);
    chatIds.push(chat.data.id);
    const sent = await api('POST', `/data-agent/chats/${chat.data.id}/messages`, { content: questionText[questionId], mode });
    expect(sent.status).toBe(201);
    const res = await app.inject({
      method: 'POST',
      url: `/api/data-agent/chats/${chat.data.id}/messages/${sent.data.assistantMessage.id}/stream`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const events = parseSse(res.body);
    expect(events.filter((e) => e.type === 'message_error')).toEqual([]);
    return { events, metadata: events.find((e) => e.type === 'message_complete').metadata };
  }

  const answerQueries = (metadata: any) => (metadata.executedQueries ?? []).filter((q: any) => q.kind === 'answer' || q.kind === 'combine');
  const connectionsNamed = (metadata: any) => metadata.sourcesUsed.map((s: any) => s.label).join(' | ');

  async function mcp<T>(run: (client: McpClient) => Promise<T>): Promise<T> {
    const permissions = ['ontologies:read', 'data_agent:read', 'data_agent:write'];
    const mcpServer = app.get(McpServerService).createServer({
      user: { id: userId, email: 'two-sources-e2e', userRoles: [{ role: { name: 'admin', rolePermissions: [] } }], permissions, isActive: true } as any,
      userId,
      clientId: 'two-sources-e2e-client',
      oauthClientId: randomUUID(),
      clientName: 'Two sources e2e',
      grantId: randomUUID(),
      scopes: permissions,
      permissions,
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new McpClient({ name: 'two-sources-e2e', version: '1.0.0' });
    await Promise.all([mcpServer.connect(serverSide), client.connect(clientSide)]);
    try {
      return await run(client);
    } finally {
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    }
  }

  beforeAll(async () => {
    process.env.BENCHMARK_DB_NAME = BENCH_BASE;
    if (process.env.E2E_MEMORY_GRAPH === '1') useMemoryGraph();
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
    checks = app.get(ComponentChecksService);
    runner = app.get(BenchmarksService);

    const loaded = app.get(SuiteRegistry).load(KEY);
    fake = new FakeTwoSourcesLlm();
    for (const q of loaded.questions) {
      questionText[q.id] = q.question;
      if ([HOURS, SEGMENTS, PRIORITY, NA].includes(q.id)) fake.ids.set(q.question, q.id);
    }

    const data = loaded.manifest.buildData();
    const customer = new Map(data.customers.rows.map((r) => [r[0], { segment: String(r[2]), region: String(r[3]) }]));
    const total = (key: (ticket: any[]) => string, value: (ticket: any[]) => number) => {
      const sums = new Map<string, number>();
      for (const t of data.tickets.rows as any[][]) sums.set(key(t), (sums.get(key(t)) ?? 0) + value(t));
      return [...sums].sort((a, b) => a[0].localeCompare(b[0]));
    };
    expected[HOURS] = total((t) => customer.get(t[1])!.region, (t) => Math.round(Number(t[7]) * 100)).map(([k, v]) => [k, v / 100] as [string, number]);
    expected[SEGMENTS] = total((t) => customer.get(t[1])!.segment, () => 1);
    expected[PRIORITY] = total((t) => String(t[5]), () => 1);

    const llm = app.get(LlmService);
    jest.spyOn(llm, 'getEnabledProviders').mockResolvedValue([{ id: 'fake-openai', name: 'openai', type: 'openai', enabled: true, isDefault: true } as any]);
    jest.spyOn(llm, 'getChatModel').mockResolvedValue(fake);
    jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(llm, 'resolveModelName').mockResolvedValue('fake-model');
    jest.spyOn(llm, 'getPhaseModels').mockImplementation(async () => {
      const keys = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart', 'research_scope', 'research_reflect'];
      const models: any = {};
      const info: any = {};
      for (const k of keys) {
        models[k] = fake;
        info[k] = { model: 'fake-model', reasoningEffort: null, temperature: 0 };
      }
      return { models, info };
    });
    jest.spyOn(llm, 'getToolCallingModel').mockImplementation(async () => ({ model: fake, withoutReasoning: null }));

    const permissions = [];
    for (const name of PERMISSIONS) permissions.push(await prisma.permission.upsert({ where: { name }, update: {}, create: { name } }));
    const role = await prisma.role.create({
      data: { name: `e2e-two-sources-${randomUUID()}`, rolePermissions: { create: permissions.map((p) => ({ permissionId: p.id })) } },
    });
    roleId = role.id;
    // As in the product: only an administrator does this, and is owner of everything
    const administrator = await prisma.role.upsert({ where: { name: 'admin' }, update: {}, create: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: `two-sources-e2e-${randomUUID()}@example.com`, isActive: true, userRoles: { create: [{ roleId }, { roleId: administrator.id }] } },
    });
    userId = user.id;
    token = app.get(JwtService, { strict: false }).sign({ sub: user.id, email: user.email, roles: [role.name] });
    await cleanSuite();
  });

  afterAll(async () => {
    if (!app) return;
    for (const id of benchmarkIds) await runner?.waitForIdle(id).catch(() => undefined);
    await checks?.waitForIdle(KEY).catch(() => undefined);
    await cleanSuite().catch(() => undefined);
    await prisma.benchmark.deleteMany({ where: { id: { in: benchmarkIds } } });
    await prisma.benchmarkCheckRun.deleteMany({ where: { suiteKey: KEY } });
    await prisma.dataChat.deleteMany({ where: { id: { in: chatIds } } });
    await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.role.deleteMany({ where: { id: roleId } });
    await app.close();
  });

  it('1. installs two databases with two connections, proves the crossing relationships and builds the ontology', async () => {
    const accepted = await api('POST', `/benchmarks/suites/${KEY}/install`);
    expect(accepted.status).toBe(202);
    const detail = await until(
      'the suite install',
      async () => (await api('GET', `/benchmarks/suites/${KEY}`)).data,
      (d) => !['not_installed', 'installing'].includes(d.state),
    );
    expect(detail.install.errorMessage).toBeNull();
    expect(detail.install.status).toBe('ready');
    expect(detail.state).toBe('factory');
    expect(detail.sources.map((s: any) => [s.key, s.databaseName])).toEqual([['erp', ERP_DB], ['support', SUPPORT_DB]]);
    expect(await databases()).toEqual([ERP_DB, SUPPORT_DB]);
    expect(await roles()).toEqual([`${ERP_DB}_ro`, `${SUPPORT_DB}_ro`]);

    const connections = await prisma.dataConnection.findMany({ where: { databaseName: { in: [ERP_DB, SUPPORT_DB] } }, orderBy: { databaseName: 'asc' } });
    expect(connections.map((c) => c.databaseName)).toEqual([ERP_DB, SUPPORT_DB]);
    connectionIds = connections.map((c) => c.id);

    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    const crossing = await prisma.semanticModelElement.findMany({
      where: { semanticModelId: row.semanticModelId!, kind: 'relationship', key: { in: ['tickets_to_customers', 'tickets_to_products'] } },
    });
    expect(crossing.map((e) => e.checkStatus)).toEqual(['passed', 'passed']);

    ontologyId = detail.install.ontologyId;
    const ontology = await prisma.ontology.findUniqueOrThrow({ where: { id: ontologyId } });
    expect(ontology.status).toBe('ready');
    expect((await api('PATCH', `/ontologies/${ontologyId}`, { dataAgentEnabled: true })).status).toBe(200);

    // The seeded concepts, by the dataset each maps to
    const concepts = await prisma.ontologyConcept.findMany({ where: { ontologyId, type: 'entity' }, include: { mapping: true } });
    const conceptOf = (dataset: string) => {
      const found = concepts.find((c) => new RegExp(`\\b${dataset}\\.`).test(JSON.stringify(c.mapping ?? {})));
      expect(found?.name).toBeTruthy();
      return found!.name;
    };
    fake.concepts = {
      [HOURS]: [conceptOf('tickets'), conceptOf('customers')],
      [SEGMENTS]: [conceptOf('tickets'), conceptOf('customers')],
      [NA]: [conceptOf('web_sessions'), conceptOf('customers')],
    };
  });

  it('2. the component checks run and pass, without a chat-model call', async () => {
    const started = await api('POST', '/benchmarks/checks', { suite: KEY });
    expect(started.status).toBe(202);
    const run = await until(
      'the checks',
      async () => (await api('GET', `/benchmarks/checks/${started.data.id}`)).data,
      (r) => r.status !== 'queued' && r.status !== 'running',
    );
    expect(run.status).toBe('completed');
    const results = benchmarkCheckRunResultsSchema.parse(run.results);
    const byName = Object.fromEntries(results.checks.map((c) => [c.name, c]));
    for (const name of ['context_pack_recall', 'join_paths', 'value_index_matches']) {
      const check = byName[name];
      const failures = (check.questions ?? []).filter((q: any) => q.outcome !== 'passed');
      expect({ name, outcome: check.outcome, reason: check.reason ?? null, failures }).toMatchObject({ name, outcome: 'passed' });
    }
    expect(byName.semantic_model_vs_gold.outcome).toBe('skipped');
    expect(fake.calls).toBe(0);
  });

  it('3. a question on the second source only is answered on that connection', async () => {
    const { metadata } = await ask(PRIORITY, 'standard');
    expect(metadata.cannotAnswer).toBeUndefined();
    const queries = answerQueries(metadata);
    expect(queries.map((q: any) => [q.engine, q.sourceKey])).toEqual([['warehouse', 'support']]);
    expect(metadata.sourcesUsed.map((s: any) => s.sourceKey)).toEqual(['support']);
    expect(metadata.crossSource).toBeUndefined();
    expect(figures(metadata.stepResults[0].sqlResult.rows)).toEqual(expected[PRIORITY]);
  });

  /** What an answer across both connections must show, in either mode. */
  function expectAcross(metadata: any) {
    expect(metadata.crossSource).toBe(true);
    expect(metadata.sourcesUsed.map((s: any) => s.sourceKey).sort()).toEqual(['erp', 'support']);
    expect(connectionsNamed(metadata)).toContain('erp (PostgreSQL)');
    expect(connectionsNamed(metadata)).toContain('support (PostgreSQL)');
    const queries = answerQueries(metadata);
    expect(queries.map((q: any) => [q.engine, q.sourceKey ?? null]).sort()).toEqual([['duckdb', null], ['warehouse', 'erp'], ['warehouse', 'support']]);
    for (const q of queries) expect(q.error).toBeUndefined();
    expect(metadata.evidence.queries.map((q: any) => q.sourceKey).filter(Boolean).sort()).toEqual(['erp', 'support']);
    expect(metadata.evidence.queries.map((q: any) => q.engine)).toContain('duckdb');
    expect(metadata.evidence.joins.map((j: any) => j.relationship)).toEqual(['tickets_to_customers']);
  }

  it('4. a question across both is answered in Standard mode with the exact reference rows', async () => {
    const { metadata } = await ask(HOURS, 'standard');
    expect(metadata.cannotAnswer).toBeUndefined();
    expectAcross(metadata);
    const combined = metadata.stepResults.find((s: any) => s.combine);
    expect(combined.combine.links.map((l: any) => l.relationship)).toEqual(['tickets_to_customers']);
    expect(figures(combined.sqlResult.rows)).toEqual(expected[HOURS]);
    standardEvidence = metadata.evidence;
  });

  it('5. and in Deep research, with a DuckDB combine', async () => {
    const { metadata, events } = await ask(HOURS, 'deep_research');
    const report = metadata.research.report;
    expect(report.unanswered).toEqual([]);
    expect(report.findings).toHaveLength(1);
    const [finding] = report.findings;
    expect(finding.rowCount).toBe(expected[HOURS].length);
    expect(metadata.crossSource).toBe(true);
    expect(metadata.sourcesUsed.map((s: any) => s.sourceKey).sort()).toEqual(['erp', 'support']);
    expect(connectionsNamed(metadata)).toContain('erp (PostgreSQL)');
    expect(connectionsNamed(metadata)).toContain('support (PostgreSQL)');
    const queries = answerQueries(metadata);
    expect(queries.map((q: any) => [q.engine, q.sourceKey ?? null]).sort()).toEqual([['duckdb', null], ['warehouse', 'erp'], ['warehouse', 'support']]);
    expect(finding.evidence.queries.map((q: any) => q.sourceKey).filter(Boolean).sort()).toEqual(['erp', 'support']);
    expect(finding.evidence.queries.map((q: any) => q.engine)).toContain('duckdb');
    expect(finding.evidence.joins.map((j: any) => j.relationship)).toEqual(['tickets_to_customers']);

    // The exact rows: the joined result, which alone is sent to the chat
    expect(finding.evidence.joins[0].from).toBe('tickets');
    const joined = events.filter((e) => e.type === 'step_result');
    expect(joined).toHaveLength(1);
    expect(figures(joined[0].rows)).toEqual(expected[HOURS]);
  });

  it('6. MCP ask_question gives the same answer and evidence', async () => {
    const out: any = await mcp(async (client) => {
      const result: any = await client.callTool({ name: 'ask_question', arguments: { ontologyId, question: questionText[HOURS] } });
      expect(result.isError).not.toBe(true);
      return result.structuredContent;
    });
    chatIds.push(out.chatId);
    expect(out.status).toBe('complete');
    const stable = (e: any) => ({
      datasets: e.datasets,
      columns: e.columns,
      joins: e.joins,
      queries: e.queries.map((q: any) => [q.engine, q.sourceKey ?? null, q.sql, q.rowCount, q.truncated]),
      caveats: e.caveats,
    });
    expect(stable(out.evidence)).toEqual(stable(standardEvidence));
    const chat = await api('GET', `/data-agent/chats/${out.chatId}`);
    const assistant = chat.data.messages.find((m: any) => m.role === 'assistant');
    expectAcross(assistant.metadata);
    expect(figures(assistant.metadata.stepResults.find((s: any) => s.combine).sqlResult.rows)).toEqual(expected[HOURS]);
  });

  it.each(['standard', 'deep_research'] as const)('7. what no declared relationship connects is refused (%s)', async (mode) => {
    const { metadata } = await ask(NA, mode);
    expect(answerQueries(metadata)).toEqual([]);
    expect(metadata.sourcesUsed).toBeUndefined();
    if (mode === 'standard') {
      expect(metadata.cannotAnswer.reason).toBeTruthy();
      expect(metadata.cannotAnswer.detail).toMatch(/connection/i);
    } else {
      expect(metadata.research.report.findings.filter((f: any) => f.status !== 'not_answerable')).toEqual([]);
      expect(JSON.stringify(metadata.research.report.unanswered)).toMatch(/connection/i);
      expect(metadata.cannotAnswer?.reason).toBeTruthy();
    }
  });

  it('8. a benchmark with a standard and a Deep research arm grades the cross-source questions as passed', async () => {
    const questionIds = [HOURS, SEGMENTS, NA];
    const started = await api('POST', '/benchmarks', {
      name: 'e2e two sources',
      suite: KEY,
      questionIds,
      trialsPerQuestion: 1,
      budgetUsd: 50,
      orderSeed: 7,
      arms: [
        { ref: 'standard', label: 'Standard', provider: 'openai', model: 'fake-model', mode: 'ontology' },
        { ref: 'research', label: 'Deep research', provider: 'openai', model: 'fake-model', mode: 'ontology', agentMode: 'deep_research' },
      ],
    });
    expect(started.status).toBe(201);
    const id: string = started.data.id;
    benchmarkIds.push(id);
    await runner.waitForIdle(id);
    const done = await until(
      'the benchmark to end',
      async () => (await api('GET', `/benchmarks/${id}`)).data,
      (b) => ['completed', 'failed', 'cancelled'].includes(b.status),
    );
    expect(done.status).toBe('completed');

    const trials = (await api('GET', `/benchmarks/${id}/trials?pageSize=50`)).data.items;
    const verdicts = [];
    for (const t of trials) {
      const detail = (await api('GET', `/benchmarks/${id}/trials/${t.id}`)).data;
      verdicts.push({ question: t.questionId, arm: t.arm ?? t.armRef, verdict: t.verdict, why: t.verdict === 'pass' ? null : detail.checks });
    }
    expect(verdicts.filter((v) => v.verdict !== 'pass')).toEqual([]);
    expect(verdicts).toHaveLength(6);
    const card = scorecardSchema.parse((await api('GET', `/benchmarks/${id}/scorecard`)).data);
    expect(card.health.errorRate ?? 0).toBe(0);
    for (const arm of card.arms) expect(arm.accuracy.passes).toBe(3);
  });

  it('9. uninstall removes both databases, both logins and both connections', async () => {
    const res = await api('DELETE', `/benchmarks/suites/${KEY}`);
    expect(res.status).toBe(202);
    await suites.waitForIdle(KEY);
    expect(await databases()).toEqual([]);
    expect(await roles()).toEqual([]);
    expect(await prisma.dataConnection.count({ where: { id: { in: connectionIds } } })).toBe(0);
    expect((await api('GET', `/benchmarks/suites/${KEY}`)).data.state).toBe('not_installed');
  });
});
