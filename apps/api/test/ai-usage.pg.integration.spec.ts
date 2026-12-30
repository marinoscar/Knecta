/**
 * End-to-end proof of AI usage (#1000, epic #984): the real application (guards,
 * budgets, recorder, statistics, export, retention, MCP over OAuth, benchmarks)
 * on PostgreSQL and Neo4j. Only the network edge of the model provider is faked:
 * `fetch` to api.openai.com answers chat and embedding requests and notes the
 * usage it reported, and every expected figure is computed from those notes.
 *
 * The steps build on each other and run in file order.
 *
 * Opt-in (CI: `model-integration`):
 *   SEMANTIC_AUTHORING_IT=1 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... npx jest --config ./test/jest.config.js 'ai-usage\.pg'
 */
import { FakeOpenAi, FakeCall } from './helpers/fake-openai';
import {
  ApiClient,
  OutputCapture,
  RealApp,
  bootRealApp,
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
  seedDatabase,
  useEnvironment,
} from './helpers/auth-pg.helper';
import { HostedMcpClient, PROFILES } from './helpers/hosted-mcp-client';
import { FakeFetchTransport } from './helpers/fake-fetch-transport';

const gated = process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

const DB = `knecta_1000_usage_proof_${process.pid}`;
const WAREHOUSE = `${DB}_wh`;
/** In every question, context, description and model answer; in no usage row, audit row or log line. */
const MARKER = 'ZQXMARKER1000';
const APP_URL = 'http://localhost:8319';
const DAY_MS = 86_400_000;

const TYPES = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'embeddingTokens'] as const;
type Tokens = Record<(typeof TYPES)[number] | 'totalTokens' | 'calls', number>;

/** A call the fake answered, with whose it was and what it was for: the expected ledger row. */
interface Expected extends FakeCall {
  email: string;
  feature: string;
  counts: boolean;
}

const sum = (rows: Expected[]): Tokens =>
  rows.reduce(
    (total, row) => {
      for (const type of TYPES) total[type] += row[type];
      total.totalTokens += row.totalTokens;
      total.calls += 1;
      return total;
    },
    { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, embeddingTokens: 0, totalTokens: 0, calls: 0 },
  );

/** One line per call, the form in which the export's `calls` detail and the notes are compared. */
const line = (email: string, feature: string, kind: string, tokens: number[], counts: boolean) =>
  [email, feature, kind, ...tokens, counts].join('|');
const expectedLine = (row: Expected) => line(row.email, row.feature, row.kind, TYPES.map((t) => row[t]), row.counts);

gated('AI usage end to end', () => {
  jest.setTimeout(180_000);

  const fake = new FakeOpenAi(MARKER);
  const expected: Expected[] = [];
  let real: RealApp;
  let api: ApiClient;
  let output: OutputCapture;
  let admin: Person;
  let mateo: Person;
  let sofia: Person;
  let connectionId: string;
  let ontologyId: string;

  interface Person {
    id: string;
    email: string;
    accessToken: string;
    cookie: string;
    chatId?: string;
  }

  const as = (person: Person) => api.as(person);
  const prisma = () => real.module.get(require('../src/prisma/prisma.service').PrismaService);
  const of = (person: Person) => expected.filter((row) => row.email === person.email);
  /** What counts toward the person's cap. */
  const used = (person: Person) => sum(of(person).filter((row) => row.counts)).totalTokens;

  /** Runs `work` and books every call the provider answered during it to that person and feature. */
  async function doing<T>(person: Person, feature: string, work: () => Promise<T>): Promise<T> {
    const from = fake.calls.length;
    try {
      return await work();
    } finally {
      await fake.idle();
      for (const call of fake.calls.slice(from)) {
        expected.push({ ...call, email: person.email, feature, counts: feature !== 'benchmarks' });
      }
    }
  }

  function ok(res: { status: number; text: string; body: any }, status: number | number[] = 200): any {
    if (![status].flat().includes(res.status)) throw new Error(`Answered ${res.status}: ${res.text.slice(0, 1500)}`);
    return res.body?.data ?? res.body;
  }

  async function until<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    const deadline = Date.now() + 90_000;
    for (;;) {
      const value = await read();
      if (done(value)) return value;
      if (Date.now() > deadline) throw new Error(`Waited too long for ${what}: ${JSON.stringify(value).slice(0, 1500)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async function createPerson(email: string, role: string): Promise<Person> {
    const user = await prisma().user.create({
      data: { email, providerDisplayName: email.split('@')[0], userRoles: { create: { role: { connect: { name: role } } } } },
      include: { userRoles: { include: { role: { include: { rolePermissions: { include: { permission: true } } } } } } },
    });
    const { AuthService } = require('../src/auth/auth.service');
    const { accessToken } = await real.module.get(AuthService).generateTokens(user);
    return { id: user.id, email, accessToken, cookie: '' };
  }

  async function setCap(person: Person, dailyTokenCap: number | null): Promise<void> {
    ok(await as(admin).patch(`/api/users/${person.id}`, { dailyTokenCap }));
  }

  const budget = async (person: Person) => ok(await as(person).get('/api/ai-usage/me/budget'));

  /** A question in a Standard chat of the person: the message and the response of the stream. */
  async function ask(person: Person, mode?: 'deep_research') {
    const question = `How many customers are there? ${MARKER}`;
    person.chatId ??= ok(await as(person).post('/api/data-agent/chats', { name: `Customers ${MARKER}`, ontologyId }), 201).id;
    const sent = ok(await as(person).post(`/api/data-agent/chats/${person.chatId}/messages`, { content: question, mode }), 201);
    const messageId: string = sent.assistantMessage?.id ?? sent.id;
    const res = await as(person).post(`/api/data-agent/chats/${person.chatId}/messages/${messageId}/stream`);
    const message = await until(
      'the answer to end',
      () => prisma().dataChatMessage.findUnique({ where: { id: messageId } }),
      (row: any) => row.status !== 'generating',
    );
    return { res, message: message as any };
  }

  /** Asks and expects an answer that ran a query. */
  async function answered(person: Person): Promise<void> {
    const { res, message } = await doing(person, 'data_agent', () => ask(person));
    expect(res.status).toBe(200);
    expect(message.status).toBe('complete');
    expect(message.content).toContain(MARKER);
  }

  /** Asks and expects the daily cap: 429 before the stream, the message ending with the code, no model call. */
  async function refused(person: Person, limit: number): Promise<void> {
    const before = fake.calls.length;
    const { res, message } = await ask(person);
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('TOKEN_BUDGET_EXCEEDED');
    expect(res.body.details).toMatchObject({ limit, used: used(person), resetsAt: expect.stringMatching(/T00:00:00\.000Z$/) });
    expect(Date.parse(res.body.details.resetsAt)).toBeGreaterThan(Date.now());
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(message.status).toBe('failed');
    expect(JSON.stringify(message.metadata)).toContain('budget_exceeded');
    expect(fake.calls.length).toBe(before);
  }

  const startRun = (person: Person, name: string) =>
    as(person).post('/api/semantic-models/runs', {
      name,
      selection: ['customers', 'orders', 'returns'].map((table) => ({ connectionId, database: WAREHOUSE, schema: 'public', table })),
      context: `Sales of a small shop. ${MARKER}`,
    });

  const endedRun = (person: Person, runId: string) =>
    until(
      'the generation run to end',
      async () => ok(await as(person).get(`/api/semantic-models/runs/${runId}`)),
      (run: any) => !['pending', 'executing', 'planning'].includes(run.status),
    );

  // ─── Setup ──────────────────────────────────────────────────────────────────

  beforeAll(async () => {
    const pg = pgSettings;
    await createFreshDatabase(DB);
    await createFreshDatabase(WAREHOUSE);
    migrateDatabase(DB);
    seedDatabase(DB);
    const warehouse = await openClient(WAREHOUSE);
    await warehouse.query(`
      CREATE TABLE customers (id integer PRIMARY KEY, name text NOT NULL, region text NOT NULL);
      CREATE TABLE orders (id integer PRIMARY KEY, customer_id integer NOT NULL REFERENCES customers(id), amount numeric(10,2) NOT NULL);
      CREATE TABLE returns (id integer PRIMARY KEY, order_id integer NOT NULL REFERENCES orders(id), reason text NOT NULL);
      INSERT INTO customers VALUES (1, 'Camila Rojas', 'north'), (2, 'Diego Fuentes', 'south'), (3, 'Elena Marquez', 'north');
      INSERT INTO orders VALUES (1, 1, 10), (2, 2, 20), (3, 3, 30);
      INSERT INTO returns VALUES (1, 2, 'broken');
    `);
    await warehouse.end();

    useEnvironment(DB, {
      APP_URL,
      OPENAI_API_KEY: 'sk-fake-no-real-call',
      OPENAI_MODEL: 'gpt-4o',
      LLM_DEFAULT_PROVIDER: 'openai',
      NEO4J_HOST: process.env.NEO4J_HOST ?? '127.0.0.1',
      NEO4J_PORT: process.env.NEO4J_PORT ?? '7687',
      NEO4J_USER: process.env.NEO4J_USER ?? 'neo4j',
      NEO4J_PASSWORD: process.env.NEO4J_PASSWORD ?? 'neo4j',
    });
    // Before the application: the provider clients keep the fetch they are made with
    fake.install();

    real = await bootRealApp({ graph: 'neo4j', graphCounts: 'neo4j' });
    output = real.output;
    api = new ApiClient(real.app);
    admin = await createPerson('lucia.herrera@example.com', 'admin');
    mateo = await createPerson('mateo.vargas@example.com', 'contributor');
    sofia = await createPerson('sofia.castillo@example.com', 'contributor');

    const connection = ok(
      await as(admin).post('/api/connections', {
        name: 'Shop warehouse',
        dbType: 'postgresql',
        host: pg.host,
        port: pg.port,
        databaseName: WAREHOUSE,
        username: pg.user,
        password: pg.password,
      }),
      201,
    );
    connectionId = connection.id;
    expect(ok(await as(admin).post(`/api/connections/${connectionId}/test`), [200, 201]).success).toBe(true);
    // Mateo builds on the connection, which takes a grant (ACC.4, #1378)
    ok(await as(admin).put(`/api/connections/${connectionId}/access`, { subject: { kind: 'user', id: mateo.id }, level: 'use' }));
    expect(fake.calls).toHaveLength(0);
  });

  afterAll(async () => {
    try {
      if (ontologyId && real) {
        const gone = await as(admin).delete(`/api/ontologies/${ontologyId}`);
        if (gone.status === 202) {
          await until(
            'the ontology to be deleted',
            async () => (await as(admin).get(`/api/ontologies/${ontologyId}`)).status,
            (status) => status === 404,
          ).catch(() => undefined);
        }
      }
      await real?.close();
    } finally {
      fake.uninstall();
      await dropDatabase(WAREHOUSE);
      await dropDatabase(DB);
    }
  });

  // ─── 1. No cap ──────────────────────────────────────────────────────────────

  it('1. a person with no cap generates, embeds and asks: rows with person, feature, kind and token types', async () => {
    expect(await budget(mateo)).toMatchObject({ limit: null, source: 'none', used: 0, state: 'none' });

    const run = await doing(mateo, 'semantic_model_generation', async () => {
      const started = ok(await startRun(mateo, 'Shop'), 201);
      return endedRun(mateo, started.id);
    });
    expect(run).toMatchObject({ status: 'completed' });
    const semanticModelId = run.semanticModelId;

    await doing(mateo, 'ontology_build', async () => {
      const created = ok(await as(mateo).post('/api/ontologies', { name: 'Shop', semanticModelId }), 201);
      ontologyId = created.id;
      const built = await until(
        'the ontology build',
        async () => ok(await as(mateo).get(`/api/ontologies/${ontologyId}`)),
        (ontology: any) => ontology.status !== 'creating' && ontology.build?.status !== 'running',
      );
      expect(built.status).toBe('ready');
    });
    ok(await as(mateo).patch(`/api/ontologies/${ontologyId}`, { dataAgentEnabled: true }));
    // Sofia asks about it too, which takes a grant of its owner (ACC.7, #1381)
    ok(await as(mateo).put(`/api/ontologies/${ontologyId}/access`, { subject: { kind: 'user', id: sofia.id }, level: 'use' }));

    await answered(mateo);

    // Every kind of call happened for real, with tokens of each type
    const total = sum(of(mateo));
    for (const type of TYPES) expect(total[type]).toBeGreaterThan(0);
    expect(new Set(of(mateo).map((row) => `${row.feature}/${row.kind}`))).toEqual(
      new Set(['semantic_model_generation/chat', 'ontology_build/embedding', 'data_agent/chat', 'data_agent/embedding']),
    );

    const rows = await prisma().aiUsageEvent.findMany({ include: { user: { select: { email: true } } } });
    expect(
      rows.map((r: any) => line(r.user?.email, r.feature, r.kind, TYPES.map((t) => r[t]), r.countsTowardCap)).sort(),
    ).toEqual(expected.map(expectedLine).sort());
    for (const row of rows as any[]) {
      expect(row.totalTokens).toBe(TYPES.reduce((n, t) => n + row[t], 0));
      expect(row).toMatchObject({ provider: 'openai', estimated: false });
    }
    expect(await budget(mateo)).toMatchObject({ limit: null, source: 'none', used: used(mateo), remaining: null, state: 'none' });
  });

  // ─── 2. Statistics ──────────────────────────────────────────────────────────

  it('2. an administrator reads summary and users: the figures are those the provider reported', async () => {
    await answered(sofia);
    expect((await as(mateo).get('/api/ai-usage/summary')).status).toBe(403);
    expect((await as(mateo).get('/api/ai-usage/users')).status).toBe(403);

    const summary = ok(await as(admin).get('/api/ai-usage/summary'));
    expect(summary.totals).toMatchObject(sum(expected));
    expect(summary.activeUsers).toBe(2);
    const features = [...new Set(expected.map((row) => row.feature))];
    expect(summary.byFeature).toHaveLength(features.length);
    for (const feature of features) {
      const { totalTokens, calls } = sum(expected.filter((row) => row.feature === feature));
      expect(summary.byFeature.find((f: any) => f.feature === feature)).toMatchObject({ totalTokens, calls });
    }

    const users = ok(await as(admin).get('/api/ai-usage/users'));
    const byTokens = [mateo, sofia].sort((a, b) => sum(of(b)).totalTokens - sum(of(a)).totalTokens);
    expect(users.items.map((item: any) => item.email)).toEqual(byTokens.map((p) => p.email));
    for (const person of byTokens) {
      expect(users.items.find((item: any) => item.userId === person.id)).toMatchObject(sum(of(person)));
      const own = ok(await as(person).get('/api/ai-usage/me'));
      expect(own.totals).toMatchObject(sum(of(person)));
    }
  });

  it('2. a Deep research answer books every call, embeddings included, to deep_research and the person', async () => {
    const { res, message } = await doing(sofia, 'deep_research', () => ask(sofia, 'deep_research'));
    expect(res.status).toBe(200);
    expect(message.status).toBe('complete');

    const spent = of(sofia).filter((row) => row.feature === 'deep_research');
    expect(spent.map((row) => row.kind)).toContain('embedding');
    const rows = await prisma().aiUsageEvent.findMany({ where: { userId: sofia.id, feature: 'deep_research' } });
    expect((rows as any[]).map((r) => line(sofia.email, r.feature, r.kind, TYPES.map((t) => r[t]), r.countsTowardCap)).sort())
      .toEqual(spent.map(expectedLine).sort());
  });

  // ─── An answer that passes the cap while it runs ────────────────────────────

  it('2. an answer that starts under the cap and passes it still finishes; the next one is refused', async () => {
    // One token left: the first call of the answer passes the cap
    const limit = used(sofia) + 1;
    await setCap(sofia, limit);
    expect(await budget(sofia)).toMatchObject({ limit, remaining: 1 });
    const before = of(sofia).length;

    await answered(sofia);

    const calls = of(sofia).slice(before);
    expect(calls.length).toBeGreaterThan(1);
    // Calls were still sent after the one that passed the cap
    expect(used(sofia) - calls[calls.length - 1].totalTokens).toBeGreaterThanOrEqual(limit);
    expect(await budget(sofia)).toMatchObject({ limit, used: used(sofia), state: 'reached' });
    await refused(sofia, limit);
    await setCap(sofia, null);
  });

  // ─── 3. A cap below what was used ───────────────────────────────────────────

  it('3. a cap below the use refuses the next answer, stops a running job and MCP', async () => {
    // A connected AI app of the person, made while there is no cap
    const mcp = new HostedMcpClient(PROFILES['claude-code'], {
      server: real.app.getHttpServer(),
      appUrl: APP_URL,
      fake: new FakeFetchTransport(),
      user: { id: mateo.id, email: mateo.email, roles: ['contributor'], accessToken: mateo.accessToken },
    });
    await mcp.discover();
    await mcp.registerClient();
    await mcp.connect({ scopes: ['ontologies:read', 'data_agent:read', 'data_agent:write'] });
    expect((await mcp.initialize()).status).toBe(200);

    // A generation run, held inside its first model call
    const callsOfAWholeRun = of(mateo).filter((row) => row.feature === 'semantic_model_generation').length;
    const beforeRun = fake.calls.length;
    const gate = fake.hold();
    let runId = '';
    let limit = 0;
    const run = await doing(mateo, 'semantic_model_generation', async () => {
      runId = ok(await startRun(mateo, 'Shop again'), 201).id;
      await gate.reached;
      limit = Math.max(1000, used(mateo) - 1);
      expect(limit).toBeLessThan(used(mateo));
      await setCap(mateo, limit);
      gate.release();
      return endedRun(mateo, runId);
    });

    // The calls already sent are answered and recorded; no further one was sent
    const sent = gate.waiting();
    expect(sent).toBeGreaterThanOrEqual(1);
    expect(sent).toBeLessThan(callsOfAWholeRun);
    expect(fake.calls.length - beforeRun).toBe(sent);
    expect(await prisma().aiUsageEvent.count({ where: { sourceId: runId } })).toBe(sent);
    expect(run.status).toBe('failed');
    expect(run.progress.errorCode).toBe('TOKEN_BUDGET_EXCEEDED');

    await refused(mateo, limit);
    const startAgain = await startRun(mateo, 'Shop once more');
    expect(startAgain.status).toBe(429);
    expect(startAgain.body.code).toBe('TOKEN_BUDGET_EXCEEDED');

    const chats = await prisma().dataChat.count();
    const calls = fake.calls.length;
    const answer = await mcp.callTool('ask_question', { ontologyId, question: `How many customers? ${MARKER}` });
    expect(answer.status).toBe(200);
    expect(answer.message.result.isError).toBe(true);
    expect(JSON.stringify(answer.message.result)).toContain('budget_exceeded');
    expect(await prisma().dataChat.count()).toBe(chats);
    expect(fake.calls.length).toBe(calls);
    expect(await budget(mateo)).toMatchObject({ limit, source: 'user', used: used(mateo), remaining: 0, state: 'reached' });
  });

  it('3. a benchmark of an administrator at the cap still runs, and its rows do not count', async () => {
    const sql = [
      'SELECT count(*) AS n FROM customers',
      'SELECT count(*) AS n FROM orders',
      'SELECT count(*) AS n FROM returns',
      'SELECT sum(amount) AS n FROM orders',
      'SELECT max(amount) AS n FROM orders',
    ];
    await doing(admin, 'verified_queries', async () => {
      for (const [index, statement] of sql.entries()) {
        ok(
          await as(admin).post(`/api/ontologies/${ontologyId}/verified-queries`, {
            question: `Question ${index + 1} about the shop ${MARKER}`,
            sql: statement,
          }),
          201,
        );
      }
    });
    const limit = 1000;
    expect(used(admin)).toBeGreaterThan(limit);
    await setCap(admin, limit);
    await refused(admin, limit);
    const before = await budget(admin);

    const ended = await doing(admin, 'benchmarks', async () => {
      const started = ok(
        await as(admin).post('/api/benchmarks', {
          name: 'Shop at the cap',
          suiteKey: `ontology:${ontologyId}`,
          arms: [{ label: 'Default', provider: 'openai' }],
          trialsPerQuestion: 1,
        }),
        201,
      );
      return until(
        'the benchmark to end',
        async () => ok(await as(admin).get(`/api/benchmarks/${started.id}`)),
        (benchmark: any) => !['queued', 'running'].includes(benchmark.status),
      );
    });
    expect(ended.status).toBe('completed');
    const trials = ok(await as(admin).get(`/api/benchmarks/${ended.id}/trials`)).items;
    expect(trials).toHaveLength(sql.length);
    expect(trials.filter((trial: any) => trial.verdict === 'error')).toEqual([]);

    const spent = of(admin).filter((row) => row.feature === 'benchmarks');
    expect(spent.length).toBeGreaterThan(0);
    const rows = await prisma().aiUsageEvent.findMany({ where: { userId: admin.id, feature: 'benchmarks' } });
    expect(rows).toHaveLength(spent.length);
    expect((rows as any[]).filter((row) => row.countsTowardCap)).toEqual([]);
    expect(await budget(admin)).toEqual(before);
  });

  // ─── 4. Cleared ─────────────────────────────────────────────────────────────

  it('4. with the cap cleared the person can ask again at once', async () => {
    await setCap(mateo, null);
    await setCap(admin, null);
    await answered(mateo);
    expect(await budget(mateo)).toMatchObject({ limit: null, source: 'none', state: 'none', used: used(mateo) });
  });

  // ─── 5. The default cap ─────────────────────────────────────────────────────

  it('5. a default cap applies to who has none of their own, and an Admin is refused like anyone else', async () => {
    const limit = used(sofia) - 1;
    expect(limit).toBeGreaterThanOrEqual(1000);
    const own = used(mateo) + 1_000_000;
    ok(await as(admin).patch('/api/system-settings', { aiUsage: { defaultDailyTokenCap: limit } }));
    await setCap(mateo, own);

    await refused(sofia, limit);
    expect(await budget(sofia)).toMatchObject({ limit, source: 'default', state: 'reached' });
    await answered(mateo);
    expect(await budget(mateo)).toMatchObject({ limit: own, source: 'user', state: 'ok' });

    // The Admin, with a cap of their own below what they used
    const adminLimit = 1000;
    expect(used(admin)).toBeGreaterThan(adminLimit);
    await setCap(admin, adminLimit);
    expect(await budget(admin)).toMatchObject({ limit: adminLimit, source: 'user', state: 'reached' });
    await refused(admin, adminLimit);
    await setCap(admin, null);
  });

  // ─── 6. Export ──────────────────────────────────────────────────────────────

  it('6. the export in each detail and format equals the calls, and is audited', async () => {
    const detailRows: Record<string, number> = {};
    for (const detail of ['daily', 'daily_feature_model', 'calls'] as const) {
      for (const format of ['csv', 'json'] as const) {
        const res = await as(admin).get(`/api/ai-usage/export?detail=${detail}&format=${format}`);
        expect(res.status).toBe(200);
        expect(res.headers['x-ai-usage-truncated']).toBe('false');
        expect(res.headers['content-disposition']).toContain('attachment');

        let rows: Record<string, any>[];
        if (format === 'json') {
          rows = JSON.parse(res.text).rows;
        } else {
          const [header, ...lines] = res.text.trimEnd().split('\r\n');
          const names = header.split(',').map((name) => name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()));
          rows = lines.map((text) => Object.fromEntries(text.split(',').map((value, i) => [names[i], value])));
        }
        detailRows[`${detail}.${format}`] = rows.length;
        expect(Number(res.headers['x-ai-usage-count'])).toBe(rows.length);

        if (detail === 'calls') {
          expect(rows.length).toBe(expected.length);
          expect(
            rows
              .map((r) => line(r.userEmail, r.feature, r.kind, TYPES.map((t) => Number(r[t])), String(r.countsTowardCap) === 'true'))
              .sort(),
          ).toEqual(expected.map(expectedLine).sort());
          for (const row of rows) expect(Number(row.totalTokens)).toBe(TYPES.reduce((n, t) => n + Number(row[t]), 0));
          continue;
        }
        // Summed over the days, so a run over midnight UTC compares the same
        const keyOf = (email: string, feature: string) => (detail === 'daily' ? email : `${email}|${feature}`);
        const got: Record<string, Tokens> = {};
        for (const row of rows) {
          const key = keyOf(row.userEmail, row.feature);
          got[key] ??= sum([]);
          for (const name of [...TYPES, 'totalTokens', 'calls'] as const) got[key][name] += Number(row[name]);
        }
        const want: Record<string, Expected[]> = {};
        for (const row of expected) (want[keyOf(row.email, row.feature)] ??= []).push(row);
        expect(got).toEqual(Object.fromEntries(Object.entries(want).map(([key, list]) => [key, sum(list)])));
      }
    }

    const audits = await prisma().auditEvent.findMany({ where: { action: 'ai_usage.exported' }, orderBy: { createdAt: 'asc' } });
    expect(audits.map((a: any) => [a.actorUserId, `${a.meta.detail}.${a.meta.format}`, a.meta.rows])).toEqual(
      Object.entries(detailRows).map(([name, count]) => [admin.id, name, count]),
    );
  });

  // ─── 7. Retention ───────────────────────────────────────────────────────────

  it('7. retention of 7 days deletes the old rows, keeps the others and does not change me/budget', async () => {
    // History cannot be made through the API: the ledger stamps the day of the call
    const day = (ago: number) => new Date(Date.now() - ago * DAY_MS).toISOString().slice(0, 10);
    const { usageRow } = require('./helpers/usage-ledger.helper');
    await prisma().aiUsageEvent.createMany({ data: [30, 8, 7, 1].map((ago) => usageRow(day(ago), mateo.id, { inputTokens: 100 + ago })) });
    await setCap(mateo, used(mateo) + 1_000_000);
    const before = [await budget(mateo), await budget(sofia), await budget(admin)];

    ok(await as(admin).patch('/api/system-settings', { aiUsage: { retentionDays: 7 } }));
    const { AiUsageRetentionService } = require('../src/ai-usage/retention/ai-usage-retention.service');
    const result = await real.module.get(AiUsageRetentionService).purgeExpired();
    expect(result).toMatchObject({ status: 'completed', retentionDays: 7, cutoff: day(7), deleted: 2, complete: true });

    const left = await prisma().aiUsageEvent.findMany({ select: { usageDate: true, inputTokens: true } });
    expect(left).toHaveLength(expected.length + 2);
    expect((left as any[]).filter((row) => row.usageDate.toISOString().slice(0, 10) < day(7))).toEqual([]);
    expect([await budget(mateo), await budget(sofia), await budget(admin)]).toEqual(before);
    const purged = await prisma().auditEvent.findMany({ where: { action: 'ai_usage.purged' } });
    expect(purged.map((a: any) => a.meta)).toEqual([{ cutoff: day(7), deleted: 2 }]);
  });

  // ─── 8. No content ──────────────────────────────────────────────────────────

  it('8. no usage row, audit row or log line holds the prompt or the answer text', async () => {
    // The marker did travel: in prompts, in answers and in what the application keeps as content
    expect(fake.promptsWithMarker).toBeGreaterThan(0);
    expect(fake.answersWithMarker).toBeGreaterThan(0);
    const messages = await prisma().dataChatMessage.findMany();
    expect(JSON.stringify(messages)).toContain(MARKER);

    const rows = await prisma().aiUsageEvent.findMany();
    const audits = await prisma().auditEvent.findMany();
    expect(rows.length).toBeGreaterThan(0);
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(MARKER);
    expect(JSON.stringify(audits)).not.toContain(MARKER);

    expect(output.text.length).toBeGreaterThan(0);
    const leaks = output.text.split('\n').filter((text) => text.includes(MARKER));
    expect(leaks.map((text) => text.slice(0, 300))).toEqual([]);
  });
});
