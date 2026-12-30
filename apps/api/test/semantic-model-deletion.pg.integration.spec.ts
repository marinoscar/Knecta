/**
 * #826 on a real PostgreSQL: the background deletion of a semantic model, tried
 * from the acceptance criteria. A "process" here is its own set of services on
 * its own PrismaClient; a dead process is one whose next statement never
 * returns, with its heartbeat then aged.
 *
 * Opt-in: runs only when ONTOLOGY_DELETION_IT_DATABASE names a database with all
 * migrations applied, used by nothing else while this spec runs (a resume looks
 * at every deletion in it) (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD). It deletes what it creates.
 *   ONTOLOGY_DELETION_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'semantic-model-deletion\.pg'
 */
import { randomUUID } from 'crypto';
import { HttpException, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { JobRunner } from '../src/common/jobs/job-runner';
import type { DiscoveryService } from '../src/discovery/discovery.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { SemanticModelDeletionService } from '../src/semantic-models/deletion/semantic-model-deletion.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { SemanticModelInterchangeService } from '../src/semantic-models/interchange/semantic-model-interchange.service';
import { SemanticModelRegenerationService } from '../src/semantic-models/regeneration/regeneration.service';
import { SEMANTIC_MODEL_RUN, SemanticRunJobs } from '../src/semantic-models/runs/semantic-run-jobs.service';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { bulkPromptFields, grounded } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';
import { SuggestionsService } from '../src/semantic-models/suggestions/suggestions.service';
import { SYNONYM_JOB, SynonymJobsService } from '../src/semantic-models/suggestions/synonym-jobs.service';
import { seedChangeBlobs, seedChangeHistory } from './helpers/change-history-rows';
import { tracedStructuredCall } from '../src/semantic-models/utils/traced-structured-call';
import { asAdmin } from './helpers/people';

const database = process.env.ONTOLOGY_DELETION_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const SECRET = 'ZZSECRETO';
/** More than one batch of each kind: elements and history items 1000, traces 200, runs, context parts, full copies and context texts 50. */
const BIG = { fields: 1100, runs: 60, runTraces: 250, modelTraces: 210, parts: 60, versions: 60, items: 1010, blobs: 55 };
const SMALL = { fields: 0, runs: 2, runTraces: 2, modelTraces: 2, parts: 2, versions: 2, items: 3, blobs: 2 };

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const never = <T>() => new Promise<T>(() => undefined);
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}
const statusOf = (error: unknown) => (error as HttpException).getStatus?.();
const codeOf = (error: unknown) => ((error as HttpException).getResponse?.() as { code?: string } | undefined)?.code;
const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  return { status: statusOf(error), code: codeOf(error) };
};
/** A failure a later try may not meet: the database could not be reached. */
const unreachable = () => Object.assign(new Error(`${SECRET} connection lost`), { name: 'PrismaClientKnownRequestError', code: 'P1001' });

describeIfDb('Deleting a semantic model in the background (PostgreSQL integration, #826)', () => {
  jest.setTimeout(60_000);

  const clients: PrismaClient[] = [];
  const processes: Proc[] = [];
  const logged: string[] = [];
  let db: PrismaClient;
  let userId: string;
  let connectionId: string;

  // ─── A process ──────────────────────────────────────────────────────────

  /**
   * The services of one API process on client `n`. `before` sees every
   * statement of a table and every transaction, and can hold or fail it.
   */
  function proc(n = 0) {
    const client = clients[n];
    const state: { before?: (table: string, method: string) => Promise<unknown> | void; off?: boolean } = {};
    const run = async (table: string, method: string, call: () => Promise<unknown>) => {
      if (!state.off) await state.before?.(table, method);
      return call();
    };
    const delegates = new Set([
      'semanticModelElement', 'changeItem', 'changeSnapshot', 'changeVersion', 'changeBlob', 'semanticModelRun', 'semanticModelContextPart', 'llmTrace', 'semanticModelDeletion',
    ]);
    const prisma = new Proxy(client, {
      get(target: any, key: string) {
        const value = target[key];
        if (key === '$transaction') return (...args: unknown[]) => run(key, key, () => value.apply(target, args));
        if (delegates.has(key)) {
          return new Proxy(value, { get: (d: any, method: string) => (...args: unknown[]) => run(key, method, () => d[method](...args)) });
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as PrismaService;
    const deletions = new SemanticModelDeletionService(prisma);
    deletions.wait = async () => undefined;
    const models = new SemanticModelsService(prisma, undefined, undefined, undefined, undefined, deletions);
    const elements = new SemanticModelElementsService(prisma);
    const listTables = async () => ({ data: ['customers', 'orders'].map((name) => ({ name, schema: 'public', database: 'db', type: 'TABLE' })) });
    const interchange = new SemanticModelInterchangeService(prisma, { listTables } as unknown as DiscoveryService);
    const agent = heldAgent(prisma);
    const runs = new SemanticRunJobs(prisma, agent as any);
    const regeneration = new SemanticModelRegenerationService(prisma, {} as any, models, {} as any, runs);
    /** Lets the runs of this process end, and waits until they have. */
    const endRuns = async () => {
      const live = [...runs.jobs.held(SEMANTIC_MODEL_RUN).values()].map(({ run }) => run?.done);
      expect(live).toHaveLength(1);
      agent.finish.open();
      await Promise.all(live);
      agent.finish = gate();
    };
    const chat = chatModel();
    const suggestions = new SuggestionsService(
      prisma,
      { resolveSemanticModelPhaseConfig: async () => ({ config: {}, info: { model: 'm' } }), getChatModel: async () => chat.llm } as any,
      { resolveAgentConfig: async () => ({ provider: 'openai' }) } as any,
      { getSettings: async () => null } as any,
    );
    const synonyms = new SynonymJobsService(prisma, suggestions);
    const synonymRunner = (synonyms as any).jobs as JobRunner;
    const process = { state, prisma, deletions, models, elements, interchange, regeneration, runs, agent, endRuns, chat, synonyms, synonymRunner };
    processes.push(process);
    return process;
  }
  type Proc = ReturnType<typeof proc>;

  /** An agent whose run stays live, with a trace already written, until `finish` opens. It ends without a model. */
  function heldAgent(prisma: PrismaService) {
    const agent = {
      finish: gate(),
      traceIds: [] as string[],
      describeLlm: async () => null,
      assertLlmConfigured: async () => undefined,
      createAgentGraph: async (_selection: unknown, _userId: string, runId: string) => ({
        initialState: {},
        graph: {
          invoke: async (_state: unknown, { signal }: { signal: AbortSignal }) => {
            agent.traceIds.push((await prisma.llmTrace.create({ data: trace({ semanticModelRunId: runId }, 0), select: { id: true } })).id);
            const stopped = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('Aborted'))));
            await Promise.race([agent.finish.opened, stopped]);
            return { error: 'No model', datasets: ['orders'] };
          },
        },
      }),
    };
    return agent;
  }

  /** The model of the synonym suggestions: it answers at once, or with `hold` when `answer` opens. */
  function chatModel() {
    const chat = {
      hold: false,
      answer: gate(),
      calls: 0,
      llm: {
        withStructuredOutput: () => ({
          invoke: async (messages: { content: string }[]) => {
            chat.calls++;
            if (chat.hold) await chat.answer.opened;
            const fields = bulkPromptFields(String(messages[0].content)).map((name) => ({ name, suggestions: [grounded(`${SECRET} ${name}`)] }));
            return { parsed: { fields }, raw: { content: `${SECRET} answer` } };
          },
        }),
      },
    };
    return chat;
  }

  /** Stops the process for good at the `nth` statement of this kind: it and every later one never return. */
  function killAt(p: Proc, table: string, method: string, nth = 1, when: () => Promise<boolean> = async () => true): Promise<void> {
    const reached = gate();
    let seen = 0;
    let dead = false;
    p.state.before = async (t, m) => {
      if (!dead && t === table && m === method && (await when()) && ++seen === nth) {
        dead = true;
        reached.open();
      }
      if (dead) await never();
    };
    return reached.opened;
  }

  // ─── Data ───────────────────────────────────────────────────────────────

  const document = () => {
    const raw = shopModel();
    validateAndFixModel(raw);
    return checkOssieDocument(raw).document as any;
  };

  const trace = (owner: { semanticModelId: string } | { semanticModelRunId: string }, i: number) => ({
    ...owner,
    phase: 'describe',
    callIndex: i,
    purpose: 'describe',
    provider: 'openai',
    model: 'm',
    promptMessages: [`${SECRET} prompt`],
    responseContent: `${SECRET} response`,
    startedAt: new Date(),
    completedAt: new Date(),
    durationMs: 1,
  });

  /** A model with something in every table that hangs from one. */
  async function seed(size: typeof BIG = SMALL) {
    const id = randomUUID();
    const name = `del826-${id}`;
    await db.semanticModel.create({
      data: {
        id,
        name,
        connectionId,
        databaseName: 'db',
        status: 'ready',
        model: document(),
        // The number of its last recorded version (seedChangeHistory below)
        modelVersion: size.versions,
        sources: { create: { connectionId, databaseName: 'db', key: 'shop', position: 0 } },
      },
    });
    await new SemanticModelElementsService(db as unknown as PrismaService).summary(id);
    await db.semanticModelElement.createMany({
      data: Array.from({ length: size.fields }, (_, i) => ({ semanticModelId: id, kind: 'field' as const, key: `extra.f${i}` })),
    });
    await db.semanticModelContextPart.createMany({
      data: Array.from({ length: size.parts }, (_, i) => ({ semanticModelId: id, position: i, text: `${SECRET} context ${i}` })),
    });
    const versionIds = await seedChangeHistory(db, { semanticModelId: id }, { versions: size.versions, items: size.items, text: SECRET });
    await seedChangeBlobs(db, id, size.blobs, SECRET);
    const runIds = Array.from({ length: size.runs }, () => randomUUID());
    await db.semanticModelRun.createMany({
      data: runIds.map((runId) => ({
        id: runId,
        semanticModelId: id,
        connectionId,
        databaseName: 'db',
        selectedSchemas: [],
        selectedTables: [],
        status: 'completed' as const,
        instructions: `${SECRET} instructions`,
      })),
    });
    await db.llmTrace.createMany({
      data: [
        ...Array.from({ length: size.runTraces }, (_, i) => trace({ semanticModelRunId: runIds[i % runIds.length] }, i)),
        ...Array.from({ length: size.modelTraces }, (_, i) => trace({ semanticModelId: id }, i)),
      ],
    });
    const traceIds = (await db.llmTrace.findMany({ where: { OR: [{ semanticModelId: id }, { semanticModelRunId: { in: runIds } }] }, select: { id: true } })).map(
      (t) => t.id,
    );
    return { id, name, runIds, traceIds, versionIds };
  }
  type Seeded = Awaited<ReturnType<typeof seed>>;

  const rowsOf = async ({ id, runIds, traceIds, versionIds }: Seeded) => ({
    model: await db.semanticModel.count({ where: { id } }),
    deletion: await db.semanticModelDeletion.count({ where: { semanticModelId: id } }),
    elements: await db.semanticModelElement.count({ where: { semanticModelId: id } }),
    sources: await db.semanticModelSource.count({ where: { semanticModelId: id } }),
    parts: await db.semanticModelContextPart.count({ where: { semanticModelId: id } }),
    runs: await db.semanticModelRun.count({ where: { OR: [{ semanticModelId: id }, { id: { in: runIds } }] } }),
    // The key of a run is SetNull: a run the deletion missed would stay here
    orphanRuns: await db.semanticModelRun.count({ where: { connectionId, semanticModelId: null } }),
    jobs: await db.semanticModelSuggestionJob.count({ where: { semanticModelId: id } }),
    traces: await db.llmTrace.count({ where: { OR: [{ semanticModelId: id }, { id: { in: traceIds } }] } }),
    versions: await db.changeVersion.count({ where: { OR: [{ semanticModelId: id }, { id: { in: versionIds } }] } }),
    items: await db.changeItem.count({ where: { versionId: { in: versionIds } } }),
    snapshots: await db.changeSnapshot.count({ where: { versionId: { in: versionIds } } }),
    blobs: await db.changeBlob.count({ where: { semanticModelId: id } }),
  });
  const NOTHING = {
    model: 0, deletion: 0, elements: 0, sources: 0, parts: 0, runs: 0, orphanRuns: 0, jobs: 0, traces: 0, versions: 0, items: 0, snapshots: 0, blobs: 0,
  };
  const expectNothingLeft = async (seeded: Seeded) => expect(await rowsOf(seeded)).toEqual(NOTHING);

  const gone = async (id: string) => {
    for (let i = 0; (await db.semanticModel.count({ where: { id } })) > 0; i++) {
      if (i > 4000) throw new Error('the deletion did not end');
      await pause(5);
    }
  };
  const age = (id: string, ms = 3 * 60_000) =>
    db.semanticModelDeletion.update({ where: { semanticModelId: id }, data: { heartbeatAt: new Date(Date.now() - ms) } });
  const deletionRow = (id: string) => db.semanticModelDeletion.findUnique({ where: { semanticModelId: id } });
  const viewOf = async (p: Proc, id: string) => (await p.models.getById(id)).deletion!;
  const audits = (id: string) => db.auditEvent.findMany({ where: { targetId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    const datasourceUrl = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    clients.push(new PrismaClient({ datasourceUrl }), new PrismaClient({ datasourceUrl }), new PrismaClient({ datasourceUrl }));
    db = clients[2];
    userId = (await db.user.create({ data: { email: `del826-${randomUUID()}@example.test`, displayName: 'Lucía Herrera' } })).id;
    connectionId = (await db.dataConnection.create({ data: { name: `del826-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push([level, ...args].join(' ')));
    }
  });

  afterEach(async () => {
    // Stops the timers of the processes, the dead ones too
    for (const p of processes.splice(0)) {
      p.state.off = true;
      p.chat.answer.open();
      await Promise.all([p.deletions.onModuleDestroy(), p.runs.jobs.close(SEMANTIC_MODEL_RUN), p.synonymRunner.close(SYNONYM_JOB)]);
    }
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (!db) return;
    await db.ontology.deleteMany({ where: { semanticModel: { connectionId } } });
    await db.semanticModelRun.deleteMany({ where: { connectionId } });
    await db.semanticModel.deleteMany({ where: { connectionId } });
    await db.dataConnection.delete({ where: { id: connectionId } });
    await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await db.user.delete({ where: { id: userId } });
    for (const client of clients) await client.$disconnect();
  });

  // ─── Steps and counts ───────────────────────────────────────────────────

  it('deletes everything in four steps, with the counts of each, and a percentage that never goes down', async () => {
    const seeded = await seed(BIG);
    const elements = await db.semanticModelElement.count({ where: { semanticModelId: seeded.id } });
    // The elements and the change history: items, a full copy of each version, versions and texts (#1163)
    const review = elements + BIG.items + 2 * BIG.versions + BIG.blobs;
    const p = proc();
    const percents: number[] = [];
    let lastSteps: any[] = [];
    p.state.before = async (table, method) => {
      if (method !== 'deleteMany' && !(table === '$transaction' && percents.length > 0)) return;
      const row = await deletionRow(seeded.id);
      if (!row) return;
      lastSteps = row.steps as any[];
      percents.push((await viewOf(proc(1), seeded.id)).percent);
    };

    const answer = await p.models.delete(seeded.id, asAdmin(userId));
    expect(answer).toMatchObject({
      id: seeded.id,
      status: 'deleting',
      deletion: {
        kind: 'semantic_model_deletion',
        status: 'running',
        percent: 2,
        stepCount: 4,
        startedBy: { id: userId, name: 'Lucía Herrera' },
        canCancel: false,
        canRetry: false,
      },
    });
    expect(answer.deletion!.steps.map((s) => [s.key, s.state])).toEqual([
      ['take_out_of_use', 'done'],
      ['delete_review', 'waiting'],
      ['delete_runs', 'waiting'],
      ['delete_model', 'waiting'],
    ]);
    await gone(seeded.id);

    await expectNothingLeft(seeded);
    expect(percents.length).toBeGreaterThan(8);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.at(-1)).toBeLessThan(100);
    expect(percents.at(-1)).toBeGreaterThanOrEqual(90);
    expect(lastSteps.find((s) => s.key === 'delete_review')).toMatchObject({ state: 'done', done: review, total: review });
    const ended = (await audits(seeded.id)).at(-1)!;
    expect(ended.action).toBe('semantic_model.deleted');
    expect(ended.meta).toEqual({
      name: seeded.name,
      counts: { delete_review: review, delete_runs: BIG.runs + BIG.runTraces + BIG.modelTraces, delete_model: BIG.parts },
    });
  });

  // ─── A killed process ───────────────────────────────────────────────────

  const kills: [string, string, string, number][] = [
    ['delete_review, between two batches', 'semanticModelElement', 'deleteMany', 2],
    ['delete_review, among the items of the change history', 'changeItem', 'deleteMany', 2],
    ['delete_review, among its full copies', 'changeSnapshot', 'deleteMany', 2],
    ['delete_review, among its context texts', 'changeBlob', 'deleteMany', 2],
    ['delete_runs, among the traces of the runs', 'llmTrace', 'deleteMany', 2],
    ['delete_runs, among the runs', 'semanticModelRun', 'deleteMany', 2],
    ['delete_runs, among the traces of the model', 'llmTrace', 'deleteMany', 4],
    ['delete_model, among the context parts', 'semanticModelContextPart', 'deleteMany', 2],
  ];

  async function takenOver(seeded: Seeded) {
    const before = (await viewOf(proc(1), seeded.id)).percent;
    const next = proc(1);

    // Still within its time: nobody takes it
    await next.deletions.resumeAbandoned();
    expect((await deletionRow(seeded.id))!.attempt).toBe(1);

    await age(seeded.id);
    const percents = [before];
    next.state.before = async (_table, method) => {
      if (method === 'deleteMany' && (await deletionRow(seeded.id))) percents.push((await viewOf(proc(), seeded.id)).percent);
    };
    await next.deletions.resumeAbandoned();

    await expectNothingLeft(seeded);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    const actions = (await audits(seeded.id)).map((a) => a.action);
    expect(actions).toEqual(['semantic_model.deletion_started', 'semantic_model.deleted']);
  }

  it.each(kills)('a process killed in %s is taken over by another, with nothing left', async (_where, table, method, nth) => {
    const seeded = await seed(BIG);
    const dead = proc();
    const reached = killAt(dead, table, method, nth);
    await dead.models.delete(seeded.id, asAdmin(userId));
    await reached;

    await takenOver(seeded);
  });

  it('a process killed right after take_out_of_use is taken over by another', async () => {
    const seeded = await seed(BIG);
    const dead = proc();
    const reached = killAt(dead, 'semanticModelElement', 'count');
    await dead.models.delete(seeded.id, asAdmin(userId));
    await reached;
    expect(await rowsOf(seeded)).toMatchObject({ model: 1, deletion: 1, parts: BIG.parts, runs: BIG.runs });
    expect((await db.semanticModel.findUnique({ where: { id: seeded.id } }))!.status).toBe('deleting');

    await takenOver(seeded);
  });

  it('a process killed before the last transaction is taken over by another', async () => {
    const seeded = await seed(BIG);
    const dead = proc();
    const reached = killAt(dead, '$transaction', '$transaction', 1, async () => {
      const row = await deletionRow(seeded.id);
      return row !== null && (await db.semanticModelContextPart.count({ where: { semanticModelId: seeded.id } })) === 0;
    });
    await dead.models.delete(seeded.id, asAdmin(userId));
    await reached;

    await takenOver(seeded);
  });

  it('two processes find the same abandoned deletion: one of them does it', async () => {
    const seeded = await seed(BIG);
    const dead = proc();
    const reached = killAt(dead, 'semanticModelElement', 'deleteMany', 2);
    await dead.models.delete(seeded.id, asAdmin(userId));
    await reached;
    await age(seeded.id);

    const [a, b] = [proc(), proc(1)];
    const taken: number[] = [];
    for (const p of [a, b]) p.state.before = async (table, method) => void (table === 'semanticModelElement' && method === 'deleteMany' && taken.push(p === a ? 0 : 1));
    await Promise.all([a.deletions.resumeAbandoned(), b.deletions.resumeAbandoned()]);
    await gone(seeded.id);

    expect(new Set(taken).size).toBe(1);
    await expectNothingLeft(seeded);
    expect((await audits(seeded.id)).filter((e) => e.action === 'semantic_model.deleted')).toHaveLength(1);
  });

  it('a slow process that was taken over writes nothing when it goes on', async () => {
    const seeded = await seed(BIG);
    const slow = proc();
    const [held, release] = [gate(), gate()];
    let batches = 0;
    let after = 0;
    slow.state.before = async (table, method) => {
      if (table === 'semanticModelElement' && method === 'deleteMany') {
        if (++batches === 2) {
          held.open();
          await release.opened;
        } else if (batches > 2) after++;
      }
    };
    await slow.models.delete(seeded.id, asAdmin(userId));
    await held.opened;
    await age(seeded.id);
    await proc(1).deletions.resumeAbandoned();
    await expectNothingLeft(seeded);

    release.open();
    await pause(300);

    expect(after).toBe(0);
    expect((await audits(seeded.id)).map((a) => a.action)).toEqual(['semantic_model.deletion_started', 'semantic_model.deleted']);
  });

  it('a process that shuts down gives its deletion back, and the next one takes it at once', async () => {
    const seeded = await seed(BIG);
    const closing = proc();
    const [held, release] = [gate(), gate()];
    closing.state.before = async (table, method) => {
      if (table === 'semanticModelElement' && method === 'deleteMany') {
        held.open();
        await release.opened;
      }
    };
    await closing.models.delete(seeded.id, asAdmin(userId));
    await held.opened;

    await closing.deletions.onModuleDestroy();
    expect(await deletionRow(seeded.id)).toMatchObject({ status: 'running', claimToken: null });
    release.open();

    await proc(1).deletions.resumeAbandoned();
    await expectNothingLeft(seeded);
  });

  // ─── Stopped and continued ──────────────────────────────────────────────

  it.each([
    ['delete_review', 'semanticModelElement'],
    ['delete_runs', 'semanticModelRun'],
    ['delete_model', 'semanticModelContextPart'],
  ])('a deletion that stops in %s is shown as stopped, and goes on when a person says so', async (step, table) => {
    const seeded = await seed(BIG);
    const p = proc();
    let failures = 0;
    let batches = 0;
    // One batch goes through, then the database is gone for this statement
    p.state.before = (t, m) => {
      if (t === table && m === 'deleteMany' && ++batches > 1) {
        failures++;
        throw unreachable();
      }
    };
    await p.models.delete(seeded.id, asAdmin(userId));
    for (let i = 0; (await deletionRow(seeded.id))!.status !== 'stopped'; i++) {
      if (i > 4000) throw new Error('the deletion did not stop');
      await pause(5);
    }

    expect(failures).toBe(3);
    const stopped = await viewOf(p, seeded.id);
    expect(stopped).toMatchObject({ status: 'stopped', errorCode: 'database_error', canRetry: true, canCancel: false });
    expect(stopped.finishedAt).not.toBeNull();
    expect(stopped.steps.find((s) => s.state === 'failed')).toMatchObject({ key: step, errorCode: 'database_error' });
    expect(stopped.steps[stopped.stepIndex - 1].key).toBe(step);
    // Not abandoned: a sweep leaves it for the person
    await age(seeded.id);
    await proc(1).deletions.resumeAbandoned();
    expect((await deletionRow(seeded.id))!.status).toBe('stopped');

    const next = proc(1);
    const answer = await next.models.continueDeletion(seeded.id, userId);
    expect(answer.deletion!).toMatchObject({ status: 'running', errorCode: null });
    expect(answer.deletion!.percent).toBeGreaterThanOrEqual(stopped.percent);
    await gone(seeded.id);
    await expectNothingLeft(seeded);

    const events = await audits(seeded.id);
    expect(events.map((e) => [e.action, e.actorUserId])).toEqual(
      ['deletion_started', 'deletion_stopped', 'deletion_continued', 'deleted'].map((a) => [`semantic_model.${a}`, userId]),
    );
    expect(events[0].meta).toEqual({});
    expect(events[1].meta).toEqual({ step, code: 'database_error' });
    expect(events[2].meta).toEqual({ step });
    expect(Object.keys(events[3].meta as object).sort()).toEqual(['counts', 'name']);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    expect(logged.join('\n')).not.toContain(SECRET);
  });

  it('a continuation of a deletion that runs, or that does not exist, is refused', async () => {
    const seeded = await seed();
    expect(await refusal(proc().models.continueDeletion(seeded.id, userId))).toMatchObject({ status: 404 });
    const dead = proc();
    const reached = killAt(dead, 'semanticModelElement', 'count');
    await dead.models.delete(seeded.id, asAdmin(userId));
    await reached;

    expect(await refusal(proc(1).models.continueDeletion(seeded.id, userId))).toEqual({ status: 409, code: 'DELETION_RUNNING' });
  });

  // ─── Refusals, and after the end ────────────────────────────────────────

  async function expectRefused(seeded: Seeded, code: string) {
    const before = await rowsOf(seeded);
    const model = await db.semanticModel.findUnique({ where: { id: seeded.id } });
    const deletion = await deletionRow(seeded.id);
    const events = await audits(seeded.id);

    expect(await refusal(proc().models.delete(seeded.id, asAdmin(userId)))).toEqual({ status: 409, code });

    await pause(100);
    expect(await rowsOf(seeded)).toEqual(before);
    expect(await db.semanticModel.findUnique({ where: { id: seeded.id } })).toEqual(model);
    expect(await deletionRow(seeded.id)).toEqual(deletion);
    expect(await audits(seeded.id)).toEqual(events);
  }

  it('refuses a model an ontology uses, before anything changes', async () => {
    const seeded = await seed();
    const ontology = await db.ontology.create({ data: { name: 'Operaciones', semanticModelId: seeded.id, status: 'failed' } });
    await expectRefused(seeded, 'SEMANTIC_MODEL_IN_USE');
    await db.ontology.delete({ where: { id: ontology.id } });
  });

  it.each(['pending', 'planning', 'executing'] as const)('refuses a model with a %s run, before anything changes', async (status) => {
    const seeded = await seed();
    await db.semanticModelRun.update({ where: { id: seeded.runIds[0] }, data: { status } });
    await expectRefused(seeded, 'RUN_IN_PROGRESS');
  });

  it('refuses a model that is being deleted, and every write of it', async () => {
    const seeded = await seed();
    const dead = proc();
    const reached = killAt(dead, 'semanticModelElement', 'count');
    await dead.models.delete(seeded.id, asAdmin(userId));
    await reached;

    await expectRefused(seeded, 'SEMANTIC_MODEL_DELETING');
    const p = proc(1);
    for (const write of writers(p, seeded.id).filter((w) => w.name !== 'a suggestion trace')) {
      expect(await refusal(write.run())).toEqual({ status: 409, code: 'SEMANTIC_MODEL_DELETING' });
    }
  });

  it('once it is gone, the model is 404 and out of the list', async () => {
    const seeded = await seed();
    const p = proc();
    await p.models.delete(seeded.id, asAdmin(userId));
    await gone(seeded.id);

    const page = await p.models.list({ page: 1, pageSize: 100, sortBy: 'createdAt', sortOrder: 'desc' } as any, asAdmin(userId));
    expect(page.items.map((m) => m.id)).not.toContain(seeded.id);
    expect(await refusal(p.models.getById(seeded.id))).toMatchObject({ status: 404 });
    expect(await refusal(p.models.delete(seeded.id, asAdmin(userId)))).toMatchObject({ status: 404 });
    expect(await refusal(p.models.continueDeletion(seeded.id, userId))).toMatchObject({ status: 404 });
    for (const write of writers(p, seeded.id).filter((w) => w.name !== 'a suggestion trace')) {
      expect(await refusal(write.run())).toMatchObject({ status: 404 });
    }
    await expect(writers(p, seeded.id).find((w) => w.name === 'a suggestion trace')!.run()).resolves.toMatchObject({ traceId: null });
    await expectNothingLeft(seeded);
  });

  // ─── Races ──────────────────────────────────────────────────────────────

  function writers(p: Proc, id: string): { name: string; run: () => Promise<unknown> }[] {
    const changed = () => {
      const doc = document();
      doc.semantic_model[0].datasets.find((d: any) => d.name === 'orders').description = 'Pedidos';
      return doc;
    };
    const llm = {
      withStructuredOutput: () => ({ invoke: async () => ({ parsed: {}, raw: { content: `${SECRET} answer` } }) }),
    } as any;
    return [
      { name: 'PATCH of the name', run: () => p.models.update(id, { name: `renamed-${randomUUID()}` } as any, asAdmin(userId)) },
      { name: 'PATCH of the document', run: () => p.models.update(id, { model: changed() } as any, asAdmin(userId)) },
      { name: 'a bulk accept', run: () => p.elements.bulk(id, { action: 'accept' } as any, SMALL.versions, asAdmin(userId)) },
      { name: 'an import', run: () => p.interchange.importDocument(id, { document: changed(), mode: 'replace' } as any, SMALL.versions, asAdmin(userId)) },
      {
        name: 'a suggestion trace',
        run: () =>
          tracedStructuredCall(p.prisma, new Logger('test'), {
            modelId: id,
            llm,
            provider: 'openai',
            info: { model: 'm' } as any,
            phase: 'suggest',
            purpose: 'suggestions',
            schema: {} as any,
            prompt: `${SECRET} prompt`,
            what: 'suggestion',
          }),
      },
      { name: 'a new run', run: () => p.regeneration.createRun(id, { scope: 'datasets', datasets: ['orders'] } as any, asAdmin(userId)) },
      { name: 'a synonym job', run: () => p.synonyms.start(id, { mode: 'grounded' }, asAdmin(userId)) },
    ];
  }
  const NAMES = ['PATCH of the name', 'PATCH of the document', 'a bulk accept', 'an import', 'a suggestion trace', 'a new run', 'a synonym job'];
  const writerNamed = (p: Proc, id: string, name: string) => writers(p, id).find((w) => w.name === name)!;

  /** Both queue for the row of the model, held by a third, in this order. */
  async function inOrder(id: string, first: () => Promise<unknown>, second: () => Promise<unknown>) {
    let results!: Promise<PromiseSettledResult<unknown>[]>;
    await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM semantic_models WHERE id = ${id}::uuid FOR UPDATE`;
        const a = first();
        a.catch(() => undefined);
        await pause(300);
        const b = second();
        results = Promise.allSettled([a, b]);
        await pause(300);
      },
      { timeout: 20_000 },
    );
    return results;
  }

  it.each(NAMES)('%s before the deletion: it is stored, then deleted with the model', async (name) => {
    const seeded = await seed();
    const [w, d] = [proc(), proc(1)];

    const [written, deleted] = await inOrder(seeded.id, writerNamed(w, seeded.id, name).run, () => d.models.delete(seeded.id, asAdmin(userId)));

    expect(written.status).toBe('fulfilled');
    if (name === 'a new run') {
      // The run is live: the model is not deleted
      expect(codeOf((deleted as PromiseRejectedResult).reason)).toBe('RUN_IN_PROGRESS');
      expect(await rowsOf(seeded)).toMatchObject({ model: 1, deletion: 0, runs: SMALL.runs + 1 });
      expect((await db.semanticModel.findUnique({ where: { id: seeded.id } }))!.status).toBe('ready');
      await w.endRuns();
      await d.models.delete(seeded.id, asAdmin(userId));
    } else {
      expect(deleted.status).toBe('fulfilled');
    }
    await gone(seeded.id);
    await expectNothingLeft(seeded);
    expect(await db.llmTrace.count({ where: { id: { in: w.agent.traceIds } } })).toBe(0);
  });

  it.each(NAMES)('%s behind the deletion leaves no row (a write is refused)', async (name) => {
    const seeded = await seed();
    const [w, d] = [proc(), proc(1)];

    const [deleted, written] = await inOrder(seeded.id, () => d.models.delete(seeded.id, asAdmin(userId)), writerNamed(w, seeded.id, name).run);

    expect(deleted.status).toBe('fulfilled');
    if (name === 'a suggestion trace') {
      // A trace needs no lock of its own: stored or refused by its foreign key, it goes with the model
      expect(written.status).toBe('fulfilled');
    } else {
      expect(written.status).toBe('rejected');
      expect(codeOf((written as PromiseRejectedResult).reason)).toBe('SEMANTIC_MODEL_DELETING');
    }
    // A refused run or job never started
    expect(w.agent.traceIds).toEqual([]);
    expect(w.chat.calls).toBe(0);
    await gone(seeded.id);
    await expectNothingLeft(seeded);
  });

  const ROUNDS = 15;
  it.each(NAMES)('%s against the deletion at about the same time leaves no orphan row', async (name) => {
    const [w, d] = [proc(), proc(1)];
    for (let round = 0; round < ROUNDS; round++) {
      const seeded = await seed();
      const start = (work: () => Promise<unknown>, delay: number) => pause(delay).then(work);
      const lead = (round - Math.floor(ROUNDS / 2)) * 3;

      const [deleted, written] = await Promise.allSettled([
        start(() => d.models.delete(seeded.id, asAdmin(userId)), Math.max(0, lead)),
        start(writerNamed(w, seeded.id, name).run, Math.max(0, -lead)),
      ]);

      if (written.status === 'rejected') expect([404, 409]).toContain(statusOf(written.reason));
      // A started run stays live: one side is refused, never both or neither
      if (name === 'a new run') expect([deleted, written].filter((r) => r.status === 'rejected')).toHaveLength(1);
      if (deleted.status === 'rejected') {
        expect(name).toBe('a new run');
        expect(codeOf(deleted.reason)).toBe('RUN_IN_PROGRESS');
        expect(written.status).toBe('fulfilled');
        expect(await rowsOf(seeded)).toMatchObject({ model: 1, deletion: 0, runs: SMALL.runs + 1 });
        await w.endRuns();
        await d.models.delete(seeded.id, asAdmin(userId));
      }
      await gone(seeded.id);
      // What the writer added has ids the seed does not know
      await expectNothingLeft(seeded);
      expect(await db.llmTrace.count({ where: { id: { in: w.agent.traceIds } } })).toBe(0);
    }
  });

  it('a trace written between the steps goes with the model, and one written after it is refused', async () => {
    const seeded = await seed(BIG);
    const p = proc();
    const w = writerNamed(proc(1), seeded.id, 'a suggestion trace');
    let between: any;
    p.state.before = async (table, method) => {
      // After delete_runs, which is the step that deletes traces
      if (table === 'semanticModelContextPart' && method === 'deleteMany' && !between) between = await w.run();
    };
    await p.models.delete(seeded.id, asAdmin(userId));
    await gone(seeded.id);

    expect(between.traceId).toEqual(expect.any(String));
    expect(await db.llmTrace.count({ where: { id: between.traceId } })).toBe(0);
    await expect(w.run()).resolves.toMatchObject({ traceId: null });
    await expectNothingLeft(seeded);
    expect(logged.join('\n')).not.toContain(SECRET);
  });

  // ─── Synonym suggestions that are being made (#827) ─────────────────────

  const suggestionAudits = async (id: string) => (await audits(id)).filter((a) => a.action === 'semantic_model.suggestions_requested').map((a) => (a.meta as any).outcome);
  /** Three datasets are three model calls, two at a time: the first two wait for `answer`. */
  async function runningSynonymJob(seeded: Seeded) {
    const w = proc();
    w.chat.hold = true;
    const { jobId } = await w.synonyms.start(seeded.id, { mode: 'grounded' }, asAdmin(userId));
    for (let i = 0; w.chat.calls < 2; i++) {
      if (i > 1000) throw new Error('the model was not asked');
      await pause(5);
    }
    const from = logged.length;
    return { w, jobId, done: w.synonymRunner.held(SYNONYM_JOB).get(jobId)!.run!.done, noise: () => logged.slice(from).filter((line) => /^(warn|error)/.test(line)) };
  }

  it('a synonym job is asked to stop by the deletion: no further model call, one audit entry, nothing left', async () => {
    const seeded = await seed();
    const { w, jobId, done, noise } = await runningSynonymJob(seeded);
    const d = proc(1);
    const [held, release] = [gate(), gate()];
    d.state.before = async (table, method) => {
      if (table === 'semanticModelElement' && method === 'deleteMany') {
        held.open();
        await release.opened;
      }
    };

    await d.models.delete(seeded.id, asAdmin(userId));
    await held.opened;
    w.chat.answer.open();
    await done;

    expect(w.chat.calls).toBe(2);
    expect(await db.semanticModelSuggestionJob.findUnique({ where: { id: jobId } })).toMatchObject({ status: 'cancelled', errorCode: null });
    release.open();
    await gone(seeded.id);
    await expectNothingLeft(seeded);
    expect(await suggestionAudits(seeded.id)).toEqual(['cancelled']);
    expect(noise()).toEqual([]);
    expect(logged.join('\n')).not.toContain(SECRET);
  });

  it.each([
    ['its model answers', (w: Proc) => w.chat.answer.open()],
    ['its next sign of life', (w: Proc, jobId: string) => w.synonymRunner.held(SYNONYM_JOB).get(jobId)!.claim.isHeld()],
  ])('a synonym job whose model is gone stops with %s, writes no trace and logs no warning', async (_when, wake) => {
    const seeded = await seed();
    const { w, jobId, done, noise } = await runningSynonymJob(seeded);

    await proc(1).models.delete(seeded.id, asAdmin(userId));
    await gone(seeded.id);
    await wake(w, jobId);
    await done;

    expect(w.chat.calls).toBe(2);
    await expectNothingLeft(seeded);
    expect(await db.llmTrace.count({ where: { semanticModelId: null, semanticModelRunId: null, messageId: null } })).toBe(0);
    expect(await suggestionAudits(seeded.id)).toEqual([]);
    expect(w.synonymRunner.held(SYNONYM_JOB).size).toBe(0);
    expect(noise()).toEqual([]);
    expect(logged.join('\n')).not.toContain(SECRET);
  });
});
