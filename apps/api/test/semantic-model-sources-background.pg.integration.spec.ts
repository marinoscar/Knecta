/**
 * #821 against a real PostgreSQL: a generation run over two connections is a
 * background job. Real run service, job module, agent service, graph, nodes,
 * drivers, Prisma and stream controller; the chat model is a stub, no paid
 * call. An "API process" here is its own PrismaClient and services.
 *
 * Opt-in: see test/helpers/semantic-sources-pg.helper.ts.
 *   SEMANTIC_SOURCES_IT=1 npx jest --config ./test/jest.config.js semantic-model-sources-background.pg -w 1
 * SMC_BACKGROUND_IT_DATABASE_A and _B name the two databases; both are dropped
 * and created again.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createFreshDatabase, describeSourcesPg, dropDatabase, migrateDatabase, openClient, prismaFor } from './helpers/semantic-sources-pg.helper';
import { pgSettings } from './helpers/auth-pg.helper';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { AgentStreamController } from '../src/semantic-models/agent-stream.controller';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { stubLlm } from '../src/semantic-models/agent/__tests__/helpers/generation-stubs';
import type { RunProgress } from '../src/semantic-models/agent/run-progress';
import { SemanticRunJobs } from '../src/semantic-models/runs/semantic-run-jobs.service';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asAdmin } from './helpers/people';

const DB_A = process.env.SMC_BACKGROUND_IT_DATABASE_A || 'knecta_smc_background_a';
const DB_B = process.env.SMC_BACKGROUND_IT_DATABASE_B || 'knecta_smc_background_b';

const warehouse = `
  CREATE SCHEMA shop;
  CREATE TABLE shop.customers (id integer PRIMARY KEY, name varchar(100));
  CREATE TABLE shop.orders (id integer PRIMARY KEY, customer_id integer REFERENCES shop.customers (id),
    status varchar(30), amount numeric(10,2));
  INSERT INTO shop.customers SELECT i, 'cliente-' || i FROM generate_series(1, 3) i;
  INSERT INTO shop.orders SELECT i, 1 + i % 3, 'abierto', 10 * i FROM generate_series(1, 9) i;
`;

const METRICS = {
  metrics: [
    {
      name: 'amount_per_customer',
      expression: 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.customer_id), 0)',
      datasets: ['orders'],
      description: 'Amount per customer',
      question: 'What is the amount per customer?',
      synonyms: [],
    },
  ],
};

/** The steps of a run over two connections, and a node at which each one is running. */
const STEPS: [step: string, node: string][] = [
  // These runs have no context, so the step ends skipped (#1339)
  ['read_context', 'read_context'],
  ['profile_tables', 'profile_tables'],
  // The agent here has no evidence store, so the step reads nothing and ends skipped (#1347)
  ['collect_evidence', 'collect_evidence'],
  ['describe_datasets', 'describe_datasets'],
  ['prove_relationships', 'prove_relationships'],
  ['cross_source_relationships', 'cross_source_relationships'],
  ['suggest_domains', 'suggest_domains'],
  ['check_metrics', 'check_metrics'],
  // The last moment before the model is written
  ['verify_and_save', 'persist_model'],
];

type Event = { type: string; [key: string]: any };

/** Where the work of a run waits until the test lets it go on. */
interface Gate {
  reached: Promise<void>;
  release(): void;
}

async function until(done: () => boolean | Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A client of the stream: the response of one request. */
function client() {
  const events: Event[] = [];
  let onClose = () => undefined as void;
  const raw: any = {
    writableEnded: false,
    destroyed: false,
    writeHead: () => undefined,
    on: (name: string, handler: () => void) => {
      if (name !== 'close') return;
      const before = onClose;
      onClose = () => {
        before();
        handler();
      };
    },
    write: (chunk: string) => {
      if (chunk.startsWith('data: ')) events.push(JSON.parse(chunk.slice(6)));
    },
    end: () => void (raw.writableEnded = true),
  };
  return {
    res: { hijack: () => undefined, raw } as any,
    raw,
    events,
    leave: () => {
      raw.destroyed = true;
      onClose();
    },
    views: () => events.filter((e) => e.type === 'run_progress').map((e) => e.progress),
  };
}

const neverGoesDown = (values: number[]) => expect(values).toEqual([...values].sort((a, b) => a - b));

describeSourcesPg('A generation run in the background over two PostgreSQL databases (integration, #821, no model call)', () => {
  jest.setTimeout(180_000);
  let userId: string;
  let connA: string;
  let connB: string;
  const clients: PrismaClient[] = [];
  let a: ReturnType<typeof apiProcess>;
  let b: ReturnType<typeof apiProcess>;

  const settings = { getSettings: async () => ({}) } as any;

  /** One API process: what a request reaches, and the gates of the work it runs. */
  function apiProcess() {
    const client_ = prismaFor(DB_A);
    clients.push(client_);
    const prisma = client_ as unknown as PrismaService;
    const gates = new Map<string, { arrive: () => void; released: Promise<void> }>();
    const started: string[] = [];
    const watchers: ((node: string) => Promise<void>)[] = [];
    const agent = new AgentService(
      new DiscoveryService(prisma),
      prisma,
      { getDefaultProvider: async () => 'openai', modelFacts: async () => [], getSemanticModelPhaseModels: async () => ({ models: stubLlm({}, METRICS), info: {} }) } as any,
      settings,
      { getSpecText: async () => '' } as any,
    );
    const create = agent.createAgentGraph.bind(agent);
    jest.spyOn(agent, 'createAgentGraph').mockImplementation((...args) => {
      const real = args[3] as RunProgress;
      const watched = async (node: string) => {
        for (const watch of watchers) await watch(node);
      };
      args[3] = {
        nodeStarted: async (node) => {
          await real.nodeStarted(node);
          started.push(node);
          await watched(node);
          const gate = gates.get(node);
          if (!gate) return;
          gates.delete(node);
          gate.arrive();
          await gate.released;
        },
        nodeEnded: async (node, end) => {
          await real.nodeEnded(node, end);
          await watched(node);
        },
        counted: (step, done, total) => real.counted(step, done, total),
      };
      return create(...args);
    });
    const jobs = new SemanticRunJobs(prisma, agent);
    const models = new SemanticModelsService(prisma, undefined, undefined, undefined, jobs);
    const controller = new AgentStreamController(models, jobs);

    return {
      jobs,
      models,
      started,
      watchers,
      gate(node: string): Gate {
        let arrive!: () => void;
        let release!: () => void;
        const reached = new Promise<void>((resolve) => (arrive = resolve));
        gates.set(node, { arrive, released: new Promise<void>((resolve) => (release = resolve)) });
        return { reached, release };
      },
      /** A client of the stream of a run; `done` when its answer ended. */
      attach(runId: string) {
        const reader = client();
        return { ...reader, done: controller.streamAgentRun(runId, asAdmin(userId) as any, reader.res) };
      },
      /** `POST /semantic-models/runs` over both connections. */
      start(name = `Ventas ${randomUUID()}`) {
        const selection = [
          [connA, DB_A],
          [connB, DB_B],
        ].flatMap(([connectionId, database]) => ['orders', 'customers'].map((table) => ({ connectionId, database, schema: 'shop', table })));
        return models.createRun({ name, selection } as any, asAdmin(userId));
      },
      /** The run ended and its worker wrote the last of it. */
      async ended(runId: string) {
        await until(
          async () => !['pending', 'planning', 'executing'].includes((await models.getRun(runId)).status) && !jobs.isHeld(runId),
          `the end of run ${runId}`,
        );
        return models.getRun(runId);
      },
    };
  }

  const prisma = () => clients[0];
  const row = (id: string) => prisma().semanticModelRun.findUniqueOrThrow({ where: { id } });
  const counts = async () => ({
    models: await prisma().semanticModel.count(),
    elements: await prisma().semanticModelElement.count(),
  });

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'smc-821-background-it-key-32byte';
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
    }
    await createFreshDatabase(DB_A);
    await createFreshDatabase(DB_B);
    migrateDatabase(DB_A);
    for (const database of [DB_A, DB_B]) {
      const db = await openClient(database);
      await db.query(warehouse);
      await db.end();
    }

    a = apiProcess();
    b = apiProcess();
    userId = (await prisma().user.create({ data: { email: `smc-${randomUUID()}@example.com`, displayName: 'Guadalupe Ramírez' } })).id;
    const connection = async (name: string, databaseName: string) =>
      (
        await prisma().dataConnection.create({
          data: {
            name, dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName, username: pgSettings.user,
            encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()), useSsl: false, lastTestResult: true,
          },
        })
      ).id;
    connA = await connection('Alpha', DB_A);
    connB = await connection('Beta', DB_B);
  });

  afterEach(() => {
    a.watchers.length = 0;
    a.started.length = 0;
  });

  afterAll(async () => {
    await Promise.all([a?.jobs.jobs.shutdown(), b?.jobs.jobs.shutdown()]);
    await Promise.all(clients.map((c) => c.$disconnect()));
    await dropDatabase(DB_A);
    await dropDatabase(DB_B);
    jest.restoreAllMocks();
  });

  it('completes with no stream request, and keeps the shape of its report', async () => {
    const created = await a.start();
    expect(created.status).toBe('executing');
    expect(created.progress).toMatchObject({ kind: 'generate', status: 'running', stepCount: 9, percent: 0, canCancel: true });
    expect(created.progress.steps.map((s) => [s.key, s.state])).toEqual(STEPS.map(([key]) => [key, 'waiting']));

    const run = await a.ended(created.id);

    expect(run.status).toBe('completed');
    expect(run.semanticModelId).toEqual(expect.any(String));
    expect(run.progress).toMatchObject({ status: 'completed', percent: 100, percentComplete: 100, completedTables: 4, totalTables: 4, canCancel: false });
    expect(run.progress.steps.map((s) => [s.key, s.state])).toEqual(STEPS.map(([key]) => [key, key === 'read_context' || key === 'collect_evidence' ? 'skipped' : 'done']));
    expect(run.progress.startedBy).toEqual({ id: userId, name: 'Guadalupe Ramírez' });
    expect((await row(created.id)).progress).not.toHaveProperty('partialModel');

    const report = run.report as unknown as Record<string, any>;
    // `repairs` is there only when the verifier asked for one, which the stub does not
    expect(Object.keys(report).sort()).toEqual([
      'datasets', 'describe', 'domains', 'metrics', 'numberFormats', 'outcome', 'phases', 'profile', 'relationships', 'review',
      'sources', 'validation', 'version',
    ]);
    expect(report).toMatchObject({ version: 1, outcome: expect.stringMatching(/^completed/), datasets: { selected: 4, generated: 4, failed: [] } });
    for (const name of ['read_context', 'collect_evidence']) {
      expect(report.phases.find((p: any) => p.name === name)).toMatchObject({ status: 'skipped', llmCalls: 0, warehouseQueries: 0 });
    }
    expect(Object.keys(report.phases[0]).sort()).toEqual(['completionTokens', 'llmCalls', 'ms', 'name', 'promptTokens', 'status', 'warehouseQueries']);
  });

  it('lets two clients follow one run: one leaves and the run completes', async () => {
    const describing = a.gate('describe_datasets');
    const { id } = await a.start();
    await describing.reached;
    const [leaver, stayer] = [a.attach(id), a.attach(id)];
    await until(() => leaver.views().length > 0 && stayer.views().length > 0, 'a view for both clients');

    leaver.leave();
    await leaver.done;
    const seen = leaver.events.length;
    describing.release();
    await stayer.done;

    expect(leaver.events).toHaveLength(seen);
    expect(leaver.events.some((e) => e.type === 'run_complete')).toBe(false);
    expect(stayer.events.at(-1)).toMatchObject({ type: 'run_complete', semanticModelId: expect.any(String), failedTables: [] });
    expect(stayer.views().at(-1)).toMatchObject({ status: 'completed', percent: 100 });
    expect((await row(id)).status).toBe('completed');
  });

  it('shows the run, and its last event, to a client on another API process', async () => {
    const describing = a.gate('describe_datasets');
    const { id } = await a.start();
    await describing.reached;
    expect(b.jobs.isHeld(id)).toBe(false);
    const here = a.attach(id);
    const there = b.attach(id);
    await until(() => there.views().length > 0, 'a view from the other process');
    expect(there.views()[0]).toMatchObject({ status: 'running', currentStep: 'describe_datasets' });

    describing.release();
    await Promise.all([here.done, there.done]);

    expect(there.views().at(-1)).toMatchObject({ status: 'completed', percent: 100 });
    expect(there.events.at(-1)).toEqual(here.events.at(-1));
    expect(there.events.at(-1)!.type).toBe('run_complete');
  });

  it('never lowers the percentage over a run with several connections, polled or streamed', async () => {
    const polled: number[] = [];
    let runId = '';
    const look = async () => void (runId && polled.push((await a.models.getRun(runId)).progress.percent));
    const gates = STEPS.map(([, node]) => ({ node, gate: a.gate(node) }));
    a.watchers.push(look);
    const created = await a.start();
    runId = created.id;
    await gates[0].gate.reached;
    const stream = a.attach(runId);

    // Each step is held until the stream has shown it, so every step is in the streamed series
    for (const { node, gate } of gates) {
      await gate.reached;
      await look();
      await until(() => stream.views().at(-1)?.currentStep === node, `the view of ${node}`);
      gate.release();
    }
    await stream.done;
    await a.ended(runId);
    await look();

    const views = stream.views().map((v) => v.percent);
    const events = stream.events.flatMap((e) => (typeof e.percentComplete === 'number' ? [e.percentComplete] : []));
    neverGoesDown(polled);
    neverGoesDown(views);
    neverGoesDown(events);
    expect(new Set(polled).size).toBeGreaterThan(5);
    expect(views.length).toBeGreaterThanOrEqual(STEPS.length);
    expect(events.length).toBeGreaterThan(0);
    expect([polled.at(-1), views.at(-1)]).toEqual([100, 100]);
  });

  it.each(STEPS)('cancelled during %s ends cancelled and saves no model', async (step, node) => {
    const before = await counts();
    const gate = a.gate(node);
    const { id } = await a.start();
    await gate.reached;
    const stream = a.attach(id);
    await until(() => stream.views().length > 0, 'the first view');
    const running = await a.models.getRun(id);
    expect(running.progress.steps.find((s) => s.key === step)!.state).toBe('running');

    const answer = await a.models.cancelRun(id, asAdmin(userId));
    expect(answer.status).toBe('cancelled');
    gate.release();
    await stream.done;
    const run = await a.ended(id);

    expect(run.status).toBe('cancelled');
    expect(run.semanticModelId).toBeNull();
    expect(run.progress).toMatchObject({ status: 'cancelled', errorCode: null, canCancel: false });
    expect(run.progress.steps.some((s) => s.state === 'running' || s.state === 'failed')).toBe(false);
    expect(run.progress.percent).toBeGreaterThanOrEqual(running.progress.percent);
    expect(stream.events.at(-1)!.type).toBe('run_cancelled');
    // Nothing after the step it was stopped in
    expect(a.started.at(-1)).toBe(node);
    expect(await counts()).toEqual(before);
  });

  it('is stopped by a cancel that reaches another API process', async () => {
    const before = await counts();
    const describing = a.gate('describe_datasets');
    const { id } = await a.start();
    await describing.reached;

    await b.models.cancelRun(id, asAdmin(userId));
    describing.release();
    const run = await a.ended(id);

    expect(run.status).toBe('cancelled');
    expect(run.progress.status).toBe('cancelled');
    expect(a.started.at(-1)).toBe('describe_datasets');
    expect(await counts()).toEqual(before);
  });

  it('refuses to cancel a run that has ended with 409 RUN_ENDED, and changes nothing', async () => {
    const { id } = await a.start();
    await a.ended(id);
    const before = { row: await row(id), audits: await prisma().auditEvent.count(), ...(await counts()) };

    for (const process_ of [a, b]) {
      await expect(process_.models.cancelRun(id, asAdmin(userId))).rejects.toMatchObject({ status: 409, response: { code: 'RUN_ENDED' } });
    }

    expect({ row: await row(id), audits: await prisma().auditEvent.count(), ...(await counts()) }).toEqual(before);
  });

  it('starts one run when the same request reaches two processes at once', async () => {
    const name = `Ventas ${randomUUID()}`;
    const answers = await Promise.allSettled([a.start(name), b.start(` ${name.toUpperCase()}`)]);

    const [first] = answers.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const refused = answers.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ status: 409, response: { code: 'RUN_IN_PROGRESS', details: { runId: first.id } } });
    expect(await prisma().semanticModelRun.count({ where: { name: { equals: name, mode: 'insensitive' } } })).toBe(1);
    await until(async () => (await row(first.id)).status === 'completed', 'the end of the run');
  });
});
