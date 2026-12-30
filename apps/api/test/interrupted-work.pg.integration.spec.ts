/**
 * #819 on a real PostgreSQL: work left running by a process that stopped. A
 * "process" here is its own set of live-row services on its own PrismaClient; a
 * dead one is one that no longer renews its rows, whose heartbeat is then aged.
 * For semantic model runs, Data Agent answers and data import runs.
 *
 * Opt-in: runs only when INTERRUPTED_WORK_IT_DATABASE names a database with all
 * migrations applied, used by nothing else while this spec runs (a sweep looks
 * at every live row in it) (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD). It deletes what it creates.
 *   INTERRUPTED_WORK_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'interrupted-work\.pg'
 */
import { AccessService } from '../src/access/access.service';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { CLAIM_STALE_MS, NO_HEARTBEAT_STALE_MS, NOT_STARTED_STALE_MS } from '../src/common/jobs/job-timing';
import { LEFT_BEHIND_MESSAGE } from '../src/common/jobs/live-rows';
import { AnswerEndedError } from '../src/data-agent/chat-deleted';
import { DataAgentService } from '../src/data-agent/data-agent.service';
import { LiveAnswersService } from '../src/data-agent/live-answers.service';
import { DataImportsService } from '../src/data-imports/data-imports.service';
import type { DataImportStreamEvent } from '../src/data-imports/data-imports.types';
import { LiveImportRunsService } from '../src/data-imports/live-import-runs.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { createPersistNode } from '../src/semantic-models/agent/nodes/persist-model';
import { endLiveRun } from '../src/semantic-models/agent/run-cancellation';
import { createRegenerationRunSchema } from '../src/semantic-models/dto/create-regeneration-run.dto';
import { SemanticModelRegenerationService } from '../src/semantic-models/regeneration/regeneration.service';
import { SEMANTIC_MODEL_RUN, SemanticRunJobs } from '../src/semantic-models/runs/semantic-run-jobs.service';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { fixedModelChoice } from './helpers/model-choice';
import { asAdmin } from './helpers/people';

/** An agent whose work ends only when it is told to stop. */
const neverEnding = {
  createAgentGraph: async () => ({
    initialState: {},
    graph: {
      invoke: (_state: unknown, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Aborted')))),
    },
  }),
  describeLlm: async () => null,
  assertLlmConfigured: async () => undefined,
};

const database = process.env.INTERRUPTED_WORK_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const MINUTE = 60_000;
const before = (ms: number) => new Date(Date.now() - ms);
const STALE = () => before(CLAIM_STALE_MS + 1000);
const QUESTION = 'cuántas ventas hizo María Rodríguez';

describeIfDb('Work left running by a stopped process (PostgreSQL integration, #819)', () => {
  jest.setTimeout(30_000);

  const clients: PrismaClient[] = [];
  const logLines: string[] = [];
  let processes: Process[] = [];
  let db: PrismaClient;
  const userId = randomUUID();
  let connectionId: string;
  let ontologyId: string;
  let modelId: string;
  let benchmarkId: string;
  /** Every row that was made, for the cleanup of its audit rows. */
  const targets: string[] = [];

  function proc(n: number) {
    const prisma = clients[n] as unknown as PrismaService;
    const p = {
      prisma,
      runs: new SemanticRunJobs(prisma, neverEnding as never),
      answers: new LiveAnswersService(prisma),
      imports: new LiveImportRunsService(prisma),
      async sweep() {
        await p.runs.jobs.sweep(SEMANTIC_MODEL_RUN);
        await p.answers.sweep();
        await p.imports.sweep();
      },
      async stop() {
        await Promise.all([p.runs.jobs.close(SEMANTIC_MODEL_RUN), p.answers.onModuleDestroy(), p.imports.onModuleDestroy()]);
      },
    };
    processes.push(p);
    return p;
  }
  type Process = ReturnType<typeof proc>;

  // ─── Semantic model runs ────────────────────────────────────────────────

  async function makeRun(data: Record<string, unknown> = {}) {
    const run = await db.semanticModelRun.create({
      data: { selectedSchemas: ['public'], selectedTables: ['public.ventas', 'public.clientes'], createdByUserId: userId, ...data },
    });
    targets.push(run.id);
    return run.id;
  }
  const readRun = (id: string) => db.semanticModelRun.findUniqueOrThrow({ where: { id } });

  // ─── Answers ────────────────────────────────────────────────────────────

  async function makeAnswer(data: { metadata?: object; createdAt?: Date; heartbeatAt?: Date | null; trial?: boolean } = {}) {
    const { trial, ...message } = data;
    const chat = await db.dataChat.create({
      data: { name: 'Ventas', ontologyId, ownerId: userId, benchmarkId: trial ? benchmarkId : null },
    });
    await db.dataChatMessage.create({ data: { chatId: chat.id, role: 'user', content: QUESTION } });
    const answer = await db.dataChatMessage.create({
      data: { chatId: chat.id, role: 'assistant', content: '', status: 'generating', metadata: {}, ...message },
    });
    targets.push(answer.id);
    return { id: answer.id, chatId: chat.id };
  }
  const readAnswer = (id: string) => db.dataChatMessage.findUniqueOrThrow({ where: { id } });
  const agentService = (p: Process) => new DataAgentService(p.prisma, { get: () => undefined } as never, new AccessService(p.prisma), fixedModelChoice());

  // ─── Imports ────────────────────────────────────────────────────────────

  async function makeImport(run: Record<string, unknown> = {}) {
    const dataImport = await db.dataImport.create({
      data: {
        name: 'Ventas de Guadalupe',
        sourceFileName: 'ventas.csv',
        sourceFileType: 'csv',
        sourceFileSizeBytes: 10n,
        sourceStoragePath: 'none',
        status: 'importing',
        createdByUserId: userId,
      },
    });
    const created = await db.dataImportRun.create({ data: { importId: dataImport.id, createdByUserId: userId, ...run } });
    targets.push(created.id);
    return { id: created.id, importId: dataImport.id };
  }
  const readImportRun = (id: string) => db.dataImportRun.findUniqueOrThrow({ where: { id }, include: { import: true } });

  const audits = (id: string) =>
    db.auditEvent.findMany({
      where: { targetId: id },
      select: { actorUserId: true, action: true, targetType: true, meta: true },
      orderBy: { createdAt: 'asc' },
    });

  // ─── Lifecycle ──────────────────────────────────────────────────────────

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    const datasourceUrl = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logLines.push(args.map(String).join(' ')));
    }
    clients.push(new PrismaClient({ datasourceUrl }), new PrismaClient({ datasourceUrl }));
    db = new PrismaClient({ datasourceUrl });
    await db.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    connectionId = (await db.dataConnection.create({ data: { name: `left-it-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
    const model = {
      version: '0.1.1',
      semantic_model: [{ name: 'm', datasets: [{ name: 'ventas', source: 'db.public.ventas', fields: [] }] }],
    };
    modelId = (
      await db.semanticModel.create({
        data: {
          name: `left-it-${randomUUID()}`,
          connectionId,
          databaseName: 'db',
          status: 'ready',
          model,
          sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } },
        },
      })
    ).id;
    ontologyId = (await db.ontology.create({ data: { name: `left-it-${randomUUID()}`, semanticModelId: modelId, status: 'ready' } })).id;
    benchmarkId = (await db.benchmark.create({ data: { name: 'left-it', suiteKey: 'left-it', suiteVersion: '1', config: {} } })).id;
  });

  afterEach(async () => {
    // Releases what a test still holds, without ending rows the next test does not look at
    await Promise.all(processes.splice(0).map((p) => p.stop()));
    await db.semanticModelRun.deleteMany({ where: { createdByUserId: userId } });
    await db.dataChat.deleteMany({ where: { ownerId: userId } });
    await db.dataImport.deleteMany({ where: { createdByUserId: userId } });
  });

  afterAll(async () => {
    if (db) {
      await db.auditEvent.deleteMany({ where: { OR: [{ targetId: { in: targets } }, { actorUserId: userId }] } });
      await db.benchmark.deleteMany({ where: { id: benchmarkId } });
      await db.ontology.deleteMany({ where: { id: ontologyId } });
      await db.semanticModel.deleteMany({ where: { id: modelId } });
      await db.dataConnection.deleteMany({ where: { id: connectionId } });
      await db.user.deleteMany({ where: { id: userId } });
      await db.$disconnect();
    }
    await Promise.all(clients.map((c) => c.$disconnect()));
    jest.restoreAllMocks();
  });

  // ─── 1. A semantic model run ────────────────────────────────────────────

  describe('semantic model run', () => {
    async function claimed(a: Process, data: Record<string, unknown> = {}) {
      const { run } = await a.runs.start({
        userId,
        severalConnections: false,
        auditMeta: {},
        data: { selectedSchemas: ['public'], selectedTables: ['public.ventas', 'public.clientes'], name: `run ${randomUUID()}`, ...data },
      });
      targets.push(run.id);
      const row = await readRun(run.id);
      expect(row).toMatchObject({ status: 'executing', claimToken: expect.any(String), heartbeatAt: expect.any(Date) });
      return { id: run.id, token: row.claimToken! };
    }
    const age = (id: string, at = STALE()) => db.semanticModelRun.update({ where: { id }, data: { heartbeatAt: at } });
    const claimOf = (a: Process, id: string) => a.runs.jobs.held(SEMANTIC_MODEL_RUN).get(id)!.claim;
    /** What `start` wrote for the person who asked, before the work. */
    const created = expect.objectContaining({ action: 'semantic_models:run:create' });

    it('is started once for one model by two requests at the same time', async () => {
      const [a, b] = [proc(0), proc(1)];
      const starts = await Promise.allSettled([claimed(a, { semanticModelId: modelId }), claimed(b, { semanticModelId: modelId })]);
      const started = starts.filter((s) => s.status === 'fulfilled');
      expect(started).toHaveLength(1);
      const refused = starts.find((s) => s.status === 'rejected') as PromiseRejectedResult;
      expect(refused.reason).toMatchObject({
        status: 409,
        response: { code: 'RUN_IN_PROGRESS', details: { runId: (started[0] as PromiseFulfilledResult<{ id: string }>).value.id } },
      });
    });

    it('whose worker is gone ends as interrupted, and the late worker changes nothing', async () => {
      const [a, b] = [proc(0), proc(1)];
      const { id } = await claimed(a, { semanticModelId: modelId });
      const claim = claimOf(a, id);
      await age(id);
      await b.sweep();

      const ended = await readRun(id);
      expect(ended).toMatchObject({
        status: 'failed',
        errorMessage: LEFT_BEHIND_MESSAGE.interrupted,
        completedAt: expect.any(Date),
        claimToken: null,
        report: expect.objectContaining({ outcome: 'interrupted' }),
      });
      expect(await audits(id)).toEqual([
        created,
        {
          actorUserId: null,
          action: 'semantic_model.run_interrupted',
          targetType: 'semantic_model_run',
          meta: { runId: id, semanticModelId: modelId, code: 'interrupted' },
        },
      ]);

      // The worker wakes: its heartbeat, its statuses and its model are all refused
      await expect(claim.prove()).rejects.toThrow();
      await expect(endLiveRun(a.prisma, id, { status: 'completed' })).resolves.toBeNull();
      const models = await db.semanticModel.count();
      const persisted = await createPersistNode(a.prisma)({
        runId: id,
        connectionId,
        databaseName: 'db',
        userId,
        selectedTables: ['public.ventas'],
        semanticModel: { semantic_model: [{ name: 'm', datasets: [] }] },
        failedTables: [],
        failedTableDetails: [],
        datasets: [],
        phases: [],
      } as never);
      expect(persisted).toEqual({ semanticModelId: null });
      expect(await db.semanticModel.count()).toBe(models);
      expect(await readRun(id)).toEqual(ended);
    });

    it('with a recent heartbeat is never ended by the other process', async () => {
      const [a, b] = [proc(0), proc(1)];
      const { id } = await claimed(a);
      await b.sweep();
      await age(id, before(CLAIM_STALE_MS - 10_000));
      await b.sweep();
      expect((await readRun(id)).status).toBe('executing');
      expect(await audits(id)).toEqual([created]);
      // Late but held: its own process leaves it alone
      await age(id);
      await a.sweep();
      expect((await readRun(id)).status).toBe('executing');
    });

    it('is ended at once when its process is told to stop, and no run of another one', async () => {
      const [a, b] = [proc(0), proc(1)];
      const mine = await claimed(a);
      const theirs = await claimed(b);
      await a.runs.jobs.close(SEMANTIC_MODEL_RUN);
      expect(await readRun(mine.id)).toMatchObject({ status: 'failed', report: expect.objectContaining({ outcome: 'interrupted' }) });
      expect((await readRun(theirs.id)).status).toBe('executing');
    });

    it('that never started is abandoned after ten minutes, not after nine', async () => {
      const b = proc(1);
      const old = await makeRun({ createdAt: before(11 * MINUTE) });
      const recent = await makeRun({ createdAt: before(9 * MINUTE) });
      await b.sweep();
      expect(await readRun(old)).toMatchObject({
        status: 'failed',
        errorMessage: LEFT_BEHIND_MESSAGE.abandoned,
        report: expect.objectContaining({ outcome: 'abandoned' }),
      });
      expect((await readRun(recent)).status).toBe('pending');
      expect(await audits(old)).toEqual([expect.objectContaining({ meta: { runId: old, semanticModelId: null, code: 'abandoned' } })]);
      expect(NOT_STARTED_STALE_MS).toBe(10 * MINUTE);
    });

    it.each(['planning', 'executing'])('%s without a heartbeat (an older version) is ended only after an hour', async (status) => {
      const b = proc(1);
      const old = await makeRun({ status, createdAt: before(2 * NO_HEARTBEAT_STALE_MS), updatedAt: before(NO_HEARTBEAT_STALE_MS + MINUTE) });
      const recent = await makeRun({ status, createdAt: before(2 * NO_HEARTBEAT_STALE_MS), updatedAt: before(NO_HEARTBEAT_STALE_MS - MINUTE) });
      await b.sweep();
      expect(await readRun(old)).toMatchObject({ status: 'failed', report: expect.objectContaining({ outcome: 'interrupted' }) });
      expect((await readRun(recent)).status).toBe(status);
    });

    it.each(['completed', 'failed', 'cancelled'])('that has ended (%s) is left alone', async (status) => {
      const b = proc(1);
      const id = await makeRun({ status, heartbeatAt: STALE(), createdAt: before(2 * NO_HEARTBEAT_STALE_MS) });
      const row = await readRun(id);
      await b.sweep();
      expect(await readRun(id)).toEqual(row);
    });

    it.each([
      ['its worker is gone', 'executing'],
      ['it never started (an older version)', 'pending'],
    ])('lets its model be regenerated again once %s (no 409)', async (_why, status) => {
      const [a, b] = [proc(0), proc(1)];
      const regeneration = new SemanticModelRegenerationService(
        a.prisma,
        {} as never,
        new SemanticModelsService(a.prisma),
        {} as never,
        a.runs,
      );
      const createRun = () => regeneration.createRun(modelId, createRegenerationRunSchema.parse({ scope: 'datasets', datasets: ['ventas'] }), asAdmin(userId));

      const firstId = status === 'executing' ? (await createRun()).id : await makeRun({ semanticModelId: modelId, createdAt: before(9 * MINUTE) });
      targets.push(firstId);
      await b.sweep();
      await expect(createRun()).rejects.toMatchObject({ response: { code: 'RUN_IN_PROGRESS' } });

      if (status === 'executing') await age(firstId);
      else await db.semanticModelRun.update({ where: { id: firstId }, data: { createdAt: before(11 * MINUTE) } });
      await b.sweep();

      const second = await createRun();
      targets.push(second.id);
      expect(second.status).toBe('executing');
    });
  });

  // ─── 2. An answer ───────────────────────────────────────────────────────

  describe('Data Agent answer', () => {
    const age = (id: string, at = STALE()) => db.dataChatMessage.update({ where: { id }, data: { heartbeatAt: at } });

    it.each([
      ['standard', {}, { error: 'interrupted' }],
      ['deep research', { mode: 'deep_research' }, { mode: 'deep_research', error: 'interrupted' }],
    ])('in %s mode whose worker is gone ends as interrupted, and the late worker changes nothing', async (_mode, metadata, endedMetadata) => {
      const [a, b] = [proc(0), proc(1)];
      const { id, chatId } = await makeAnswer({ metadata });
      await expect(agentService(a).claimMessage(id)).resolves.toBe(true);
      expect((await readAnswer(id)).heartbeatAt).toEqual(expect.any(Date));
      await age(id);
      await b.sweep();

      const ended = await readAnswer(id);
      expect(ended).toMatchObject({ status: 'failed', content: LEFT_BEHIND_MESSAGE.interrupted });
      expect(ended.metadata).toEqual(endedMetadata);
      expect(await audits(id)).toEqual([
        {
          actorUserId: null,
          action: 'data_agent.answer_interrupted',
          targetType: 'data_chat_message',
          meta: { messageId: id, chatId, ontologyId, code: 'interrupted' },
        },
      ]);

      await (a.answers as any).renew(id);
      await expect(agentService(a).updateAssistantMessage(id, 'Son 42.', {}, 'complete')).rejects.toThrow(AnswerEndedError);
      // Neither written over nor counted as completed
      expect(await readAnswer(id)).toEqual(ended);
      expect(await audits(id)).toHaveLength(1);
    });

    it('that signs of life are given for is never ended by the other process', async () => {
      const [a, b] = [proc(0), proc(1)];
      const { id } = await makeAnswer({ createdAt: before(2 * NO_HEARTBEAT_STALE_MS) });
      let finish!: () => void;
      const working = a.answers.whileAnswering(id, () => new Promise<void>((resolve) => (finish = resolve)));
      while ((await readAnswer(id)).heartbeatAt === null) await new Promise((resolve) => setTimeout(resolve, 5));
      await b.sweep();
      expect((await readAnswer(id)).status).toBe('generating');
      await age(id);
      await a.sweep();
      expect((await readAnswer(id)).status).toBe('generating');
      finish();
      await working;
      // The work is over and left no end: the other process takes it
      await b.sweep();
      expect((await readAnswer(id)).status).toBe('failed');
    });

    it('is ended at once when its process is told to stop, and no answer of another one', async () => {
      const [a, b] = [proc(0), proc(1)];
      const mine = await makeAnswer({ metadata: { claimed: true } });
      const theirs = await makeAnswer({ metadata: { claimed: true } });
      a.answers.hold(mine.id);
      b.answers.hold(theirs.id);
      await a.answers.onModuleDestroy();
      expect(await readAnswer(mine.id)).toMatchObject({ status: 'failed', metadata: { error: 'interrupted' } });
      expect((await readAnswer(theirs.id)).status).toBe('generating');
    });

    it.each([
      ['standard', {}, { error: 'abandoned' }],
      ['deep research', { mode: 'deep_research' }, { mode: 'deep_research', error: 'abandoned' }],
    ])('in %s mode that no request claimed is abandoned after ten minutes, not after nine', async (_mode, metadata, endedMetadata) => {
      const b = proc(1);
      const old = await makeAnswer({ metadata, createdAt: before(11 * MINUTE) });
      const recent = await makeAnswer({ metadata, createdAt: before(9 * MINUTE) });
      await b.sweep();
      const ended = await readAnswer(old.id);
      expect(ended).toMatchObject({ status: 'failed', content: LEFT_BEHIND_MESSAGE.abandoned });
      expect(ended.metadata).toEqual(endedMetadata);
      expect(await audits(old.id)).toEqual([
        expect.objectContaining({ meta: { messageId: old.id, chatId: old.chatId, ontologyId, code: 'abandoned' } }),
      ]);
      expect((await readAnswer(recent.id)).status).toBe('generating');
    });

    it('claimed without a heartbeat (an older version) is ended only after an hour', async () => {
      const b = proc(1);
      const metadata = { claimed: true };
      const old = await makeAnswer({ metadata, createdAt: before(NO_HEARTBEAT_STALE_MS + MINUTE) });
      const recent = await makeAnswer({ metadata, createdAt: before(NO_HEARTBEAT_STALE_MS - MINUTE) });
      await b.sweep();
      expect(await readAnswer(old.id)).toMatchObject({ status: 'failed', metadata: { error: 'interrupted' } });
      expect((await readAnswer(recent.id)).status).toBe('generating');
    });

    it('of a benchmark trial waits for no request, and is ended without an audit row', async () => {
      const b = proc(1);
      const starting = await makeAnswer({ trial: true, createdAt: before(11 * MINUTE) });
      const dead = await makeAnswer({ trial: true, heartbeatAt: STALE() });
      await b.sweep();
      expect((await readAnswer(starting.id)).status).toBe('generating');
      expect(await readAnswer(dead.id)).toMatchObject({ status: 'failed', metadata: { error: 'interrupted' } });
      expect(await audits(dead.id)).toEqual([]);
    });
  });

  // ─── 3. A data import run ───────────────────────────────────────────────

  describe('data import run', () => {
    const age = (id: string, at = STALE()) => db.dataImportRun.update({ where: { id }, data: { heartbeatAt: at } });
    async function claimed(a: Process) {
      const creation = a.imports.creation();
      const run = await makeImport(creation.row);
      // Work that ends only when it is stopped
      creation.start(run, (_job, _state, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
      const row = await readImportRun(run.id);
      expect(row).toMatchObject({ status: 'parsing', claimToken: expect.any(String), heartbeatAt: expect.any(Date) });
      return { ...run, token: row.claimToken! };
    }

    it('whose worker is gone ends as interrupted, its import too, and the late worker changes nothing', async () => {
      const [a, b] = [proc(0), proc(1)];
      const { id, importId, token } = await claimed(a);
      a.imports.release(id);
      await age(id);
      await b.sweep();

      const ended = await readImportRun(id);
      expect(ended).toMatchObject({
        status: 'failed',
        errorMessage: LEFT_BEHIND_MESSAGE.interrupted,
        completedAt: expect.any(Date),
        claimToken: null,
        progress: { code: 'interrupted' },
        import: { status: 'failed', errorMessage: LEFT_BEHIND_MESSAGE.interrupted },
      });
      expect(await audits(id)).toEqual([
        {
          actorUserId: null,
          action: 'data_import.run_interrupted',
          targetType: 'data_import_run',
          meta: { runId: id, importId, code: 'interrupted' },
        },
      ]);

      await (a.imports as any).renew(id, token);
      const imports = new DataImportsService(a.prisma, { get: () => undefined } as never, {} as never, {} as never, a.imports);
      const events: DataImportStreamEvent[] = [];
      await imports.watchRun(id, asAdmin(), (event) => events.push(event), new AbortController().signal);
      expect(events).toMatchObject([{ type: 'run_error', data: { code: 'interrupted', message: LEFT_BEHIND_MESSAGE.interrupted } }]);
      await expect(imports.cancelRun(id, asAdmin())).rejects.toThrow();
      expect(await readImportRun(id)).toEqual(ended);
    });

    it('with a recent heartbeat is never ended by the other process', async () => {
      const [a, b] = [proc(0), proc(1)];
      const { id } = await claimed(a);
      await b.sweep();
      await age(id, before(CLAIM_STALE_MS - 10_000));
      await b.sweep();
      expect(await readImportRun(id)).toMatchObject({ status: 'parsing', import: { status: 'importing' } });
      await age(id);
      await a.sweep();
      expect((await readImportRun(id)).status).toBe('parsing');
    });

    it('is ended at once when its process is told to stop, and no run of another one', async () => {
      const [a, b] = [proc(0), proc(1)];
      const mine = await claimed(a);
      const theirs = await claimed(b);
      await a.imports.onModuleDestroy();
      expect(await readImportRun(mine.id)).toMatchObject({ status: 'failed', import: { status: 'failed' } });
      expect(await readImportRun(theirs.id)).toMatchObject({ status: 'parsing', import: { status: 'importing' } });
    });

    it('that never started is abandoned after ten minutes, not after nine', async () => {
      const b = proc(1);
      const old = await makeImport({ createdAt: before(11 * MINUTE) });
      const recent = await makeImport({ createdAt: before(9 * MINUTE) });
      await b.sweep();
      expect(await readImportRun(old.id)).toMatchObject({
        status: 'failed',
        progress: { code: 'abandoned' },
        import: { status: 'failed', errorMessage: LEFT_BEHIND_MESSAGE.abandoned },
      });
      expect(await readImportRun(recent.id)).toMatchObject({ status: 'pending', import: { status: 'importing' } });
    });

    it.each(['parsing', 'converting', 'uploading', 'connecting'])(
      '%s without a heartbeat (an older version) is ended only after an hour',
      async (status) => {
        const b = proc(1);
        const old = await makeImport({ status, updatedAt: before(NO_HEARTBEAT_STALE_MS + MINUTE) });
        const recent = await makeImport({ status, updatedAt: before(NO_HEARTBEAT_STALE_MS - MINUTE) });
        await b.sweep();
        expect(await readImportRun(old.id)).toMatchObject({ status: 'failed', progress: { code: 'interrupted' } });
        expect((await readImportRun(recent.id)).status).toBe(status);
      },
    );
  });

  it('logs ids and error classes, never a question', () => {
    const logged = logLines.join('\n');
    expect(logged).toContain('as interrupted');
    expect(logged).not.toContain(QUESTION);
    expect(logged).not.toContain('Could not ');
  });
});
