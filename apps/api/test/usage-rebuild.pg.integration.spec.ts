/**
 * QU.4 (#1055) against a real PostgreSQL: a rebuild of the usage records of
 * stored answers, and their retention. Two services with their own runner stand
 * for two API processes; only the settings are fake.
 *
 * Opt-in: runs only when ANSWER_USAGE_IT_DATABASE names a database with all
 * migrations applied (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD). Its sweep and its retention read whole tables: give it a
 * database of its own. It deletes what it creates.
 *   ANSWER_USAGE_IT_DATABASE=answer_usage POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'usage-rebuild\.pg'
 */
import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { JobRunner } from '../src/common/jobs/job-runner';
import { AnswerUsageRecorder } from '../src/data-agent/usage/answer-usage.recorder';
import { answerMetadata, baseSql, MODEL } from '../src/data-agent/usage/__tests__/usage.fixture';
import { USAGE_DERIVE_VERSION } from '../src/data-agent/usage/usage-codes';
import { UsageModelFactsReader } from '../src/data-agent/usage/usage-model-facts';
import { USAGE_REBUILD, type UsageRebuildView } from '../src/data-agent/usage/usage-rebuild.job';
import { UsageRebuildService } from '../src/data-agent/usage/usage-rebuild.service';
import { USAGE_REBUILD_PAGE_SIZE as PAGE } from '../src/data-agent/usage/usage-rebuild.sql';
import { UsageRebuildWorker } from '../src/data-agent/usage/usage-rebuild.worker';
import { USAGE_REBUILD_KEPT_MS, UsageRetentionService } from '../src/data-agent/usage/usage-retention.service';

const database = process.env.ANSWER_USAGE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
const QUESTION = 'planted-question revenue by region per month in 2024';

describeIfDb('Usage rebuild on PostgreSQL (integration, #1055)', () => {
  jest.setTimeout(60_000);

  let db: PrismaClient;
  const prefix = `qu4-${randomUUID().slice(0, 8)}`;
  const userId = randomUUID();
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  let ontologyId: string;
  let usage: { enabled: boolean; retentionDays: number };
  /** Called at each page of a rebuild, before it is read. */
  let onPage: (page: number) => Promise<unknown> | void;
  let logged: string[];
  const runners: JobRunner[] = [];

  /** One API process. */
  function apiProcess() {
    let pages = 0;
    const settings: any = {
      getSettings: async () => {
        await onPage(++pages);
        return { dataAgent: { usage } };
      },
      getStoredUsageRetentionDays: async () => usage.retentionDays,
    };
    const facts = new UsageModelFactsReader(db as any);
    const recorder = new AnswerUsageRecorder(db as any, settings, facts);
    const runner = new JobRunner();
    runners.push(runner);
    const rebuilds = new UsageRebuildService(db as any, new UsageRebuildWorker(db as any, recorder, facts), runner);
    return { recorder, runner, rebuilds, retention: new UsageRetentionService(db as any, settings) };
  }
  type Api = ReturnType<typeof apiProcess>;

  const done = (api: Api, jobId: string) => api.runner.held(USAGE_REBUILD).get(jobId)?.run?.done;
  async function rebuild(api = apiProcess()): Promise<UsageRebuildView['progress']> {
    const { jobId } = await api.rebuilds.start(ontologyId, userId);
    await done(api, jobId);
    return (await api.rebuilds.get(ontologyId, jobId)).progress;
  }

  const newChat = async (benchmarkId?: string) =>
    (await db.dataChat.create({ data: { name: prefix, ontologyId, ownerId: userId, ...(benchmarkId ? { benchmarkId } : {}) } })).id;
  /** A question and its answer, as the API stores them: with one time. */
  async function ask(chatId: string, createdAt: Date, answer: { metadata?: unknown; status?: string }, question = QUESTION) {
    await db.dataChatMessage.create({ data: { chatId, role: 'user', content: question, createdAt } });
    const { id } = await db.dataChatMessage.create({
      data: { chatId, role: 'assistant', content: 'planted-answer', status: 'complete', createdAt, ...(answer as object) },
    });
    return id;
  }
  /** Answers without metadata, all at one time to the microsecond, so that only the id orders them. */
  async function manyAnswers(count: number) {
    const chatId = await newChat();
    await db.$executeRaw`INSERT INTO data_chat_messages (id, chat_id, role, content, status, created_at)
      SELECT gen_random_uuid(), ${chatId}::uuid, 'assistant', 'x', 'complete', '2026-12-20 10:00:00.123456+00' FROM generate_series(1, ${count}::int)`;
  }

  const records = async () =>
    (await db.dataAgentAnswerUsage.findMany({ where: { ontologyId }, include: { elements: true }, orderBy: { messageId: 'asc' } })).map(
      ({ id: _id, createdAt: _createdAt, elements, ...record }) => ({
        ...record,
        elements: elements.map((e) => `${e.kind}|${e.name}|${e.role}|${e.answeredAt.toISOString()}`).sort(),
      }),
    );
  const recorded = () => db.dataAgentAnswerUsage.count({ where: { ontologyId } });

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const host = process.env.POSTGRES_HOST || '127.0.0.1';
    db = new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${host}:${process.env.POSTGRES_PORT || '5432'}/${database}` });
    await db.user.create({ data: { id: userId, email: `${prefix}@example.test`, displayName: 'Lucía Herrera' } });
    await db.dataConnection.create({ data: { id: connectionId, name: prefix, dbType: 'postgresql', host: 'localhost', port: 5432 } });
    const fieldsOf = (dataset: string) =>
      [...MODEL.columns.values()]
        .filter((name) => name.startsWith(`${dataset}.`))
        .map((name) => {
          const column = name.split('.')[1];
          return {
            name: column,
            expression: { dialects: [{ dialect: 'ANSI_SQL', expression: column }] },
            ...(MODEL.timeFields.has(name) ? { dimension: { is_time: true } } : {}),
          };
        });
    await db.semanticModel.create({
      data: {
        id: semanticModelId,
        name: prefix,
        connectionId,
        databaseName: 'shop',
        sources: { create: { key: 'main', connectionId, databaseName: 'shop', position: 0 } },
        model: { semantic_model: [{ name: 's', datasets: MODEL.datasets.map(({ name, source }) => ({ name, source, fields: fieldsOf(name) })) }] } as object,
      },
    });
  });

  beforeEach(async () => {
    usage = { enabled: true, retentionDays: 0 };
    onPage = () => undefined;
    logged = [];
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation((text: unknown) => void logged.push(String(text)));
    ontologyId = (await db.ontology.create({ data: { name: prefix, semanticModelId, status: 'ready' } })).id;
  });

  afterEach(async () => {
    await Promise.all(runners.splice(0).map((runner) => runner.shutdown()));
    jest.restoreAllMocks();
    expect(logged.join('\n')).not.toMatch(/planted|SELECT/);
    await db.auditEvent.deleteMany({ where: { OR: [{ actorUserId: userId }, { action: 'data_agent.usage_purged' }] } });
    await db.dataChat.deleteMany({ where: { ontologyId } });
    await db.benchmark.deleteMany({ where: { name: prefix } });
    await db.ontology.deleteMany({ where: { name: prefix } });
  });

  afterAll(async () => {
    await db.semanticModel.deleteMany({ where: { id: semanticModelId } });
    await db.dataConnection.deleteMany({ where: { id: connectionId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  });

  /** Answers of every kind, two of them in one chat after a clarification. */
  async function answersOfEveryKind() {
    const [first, second] = [await newChat(), await newChat()];
    await ask(first, daysAgo(400), { metadata: answerMetadata(baseSql()) });
    await ask(first, daysAgo(20), { metadata: answerMetadata([baseSql(), baseSql({ year: 2023 })]) }, 'latest revenue');
    await ask(first, daysAgo(19), { metadata: { mode: 'deep_research', research: {} } });
    await ask(second, daysAgo(18), { metadata: { cannotAnswer: { reason: 'no_data_yet' } } }, 'returns');
    await ask(second, daysAgo(17), { status: 'clarification_needed', metadata: {} });
    await ask(second, daysAgo(16), { metadata: answerMetadata(baseSql({ status: 'open' }), { extra: { resolvedQuestion: { isReply: true } } }) }, 'order date');
    await ask(second, daysAgo(15), { status: 'failed', metadata: undefined });
    await ask(second, daysAgo(14), { status: 'cancelled', metadata: { error: 'x' } });
  }

  it('gives the records the live path gives, and a second one writes nothing', async () => {
    await answersOfEveryKind();
    const api = apiProcess();
    for (const m of await db.dataChatMessage.findMany({ where: { role: 'assistant', chat: { ontologyId } } })) {
      const { id: messageId, chatId, status, metadata, createdAt: answeredAt } = m;
      await api.recorder.record({ messageId, chatId, ontologyId, ownerId: userId, status, metadata, answeredAt, benchmarkId: null });
    }
    const live = await records();
    expect(live).toHaveLength(8);
    expect(live.filter((r) => r.patternStatus === 'complete')).toHaveLength(2);
    expect(live.flatMap((r) => r.elements).length).toBeGreaterThan(10);
    await db.dataAgentAnswerUsage.deleteMany({ where: { ontologyId } });

    const progress = await rebuild(api);
    if (process.env.PRINT_PROGRESS) process.stdout.write(`${JSON.stringify(progress, null, 2)}\n`);
    expect(progress).toMatchObject({
      kind: 'usage_rebuild',
      status: 'completed',
      percent: 100,
      steps: [{ key: 'read_answers', state: 'done', done: 8, total: 8, errorCode: null }],
      startedBy: { id: userId, name: 'Lucía Herrera' },
      canCancel: false,
      counts: { answersRead: 8, recordsWritten: 8, skipped: 0 },
    });
    expect(await records()).toEqual(live);

    const ids = await db.dataAgentAnswerUsage.findMany({ where: { ontologyId }, select: { id: true, elements: { select: { id: true } } }, orderBy: { id: 'asc' } });
    expect((await rebuild(api)).counts).toEqual({ answersRead: 8, recordsWritten: 0, skipped: 8 });
    // The elements were not even replaced by the same
    expect(await db.dataAgentAnswerUsage.findMany({ where: { ontologyId }, select: { id: true, elements: { select: { id: true } } }, orderBy: { id: 'asc' } })).toEqual(ids);
    expect(await db.auditEvent.count({ where: { action: 'data_agent.usage_rebuild_started', targetId: ontologyId } })).toBe(2);
  });

  // Of version 2 only what was missed is added: test/data-gaps.pg.integration.spec.ts
  it('records again one of an older version, and one made while the model could not be read', async () => {
    await answersOfEveryKind();
    await rebuild();
    const before = await records();
    const [old, blind] = before.filter((r) => r.patternStatus === 'complete').map((r) => r.messageId);
    await db.dataAgentAnswerUsage.update({ where: { messageId: old }, data: { deriveVersion: USAGE_DERIVE_VERSION - 2, outcome: 'error' } });
    await db.dataAgentAnswerUsage.update({ where: { messageId: blind }, data: { patternStatus: 'partial', patternGaps: ['sql_not_parsed', 'time_fields_unknown'] } });
    expect((await rebuild()).counts).toEqual({ answersRead: 8, recordsWritten: 2, skipped: 6 });
    expect(await records()).toEqual(before);
  });

  it('leaves out benchmark chats and answers being written, and skips what is older than usage is kept', async () => {
    const benchmark = await db.benchmark.create({ data: { name: prefix, suiteKey: 'x', suiteVersion: '1', config: {} } });
    await ask(await newChat(benchmark.id), daysAgo(1), { metadata: answerMetadata(baseSql()) });
    const chatId = await newChat();
    await ask(chatId, daysAgo(1), { status: 'generating' });
    await ask(chatId, daysAgo(31), { metadata: {} });
    const kept = await ask(chatId, daysAgo(29), { metadata: {} });
    usage.retentionDays = 30;
    expect((await rebuild()).counts).toEqual({ answersRead: 2, recordsWritten: 1, skipped: 1 });
    expect((await records()).map((r) => r.messageId)).toEqual([kept]);
  });

  it('reads each answer once when many have the same time', async () => {
    await manyAnswers(PAGE * 2 + 5);
    expect((await rebuild()).counts).toEqual({ answersRead: PAGE * 2 + 5, recordsWritten: PAGE * 2 + 5, skipped: 0 });
  });

  it('a cancel, also from another process, stops between pages and keeps the records', async () => {
    await manyAnswers(PAGE * 3);
    const [api, other] = [apiProcess(), apiProcess()];
    onPage = async (page) => {
      if (page === 2) expect((await other.rebuilds.cancel(ontologyId, (await other.rebuilds.latest(ontologyId)).jobId)).progress.canCancel).toBe(false);
    };
    const progress = await rebuild(api);
    expect(progress).toMatchObject({ status: 'cancelled', errorCode: null, percent: 66, counts: { answersRead: PAGE * 2, recordsWritten: PAGE * 2, skipped: 0 } });
    expect(await recorded()).toBe(PAGE * 2);

    onPage = () => undefined;
    expect((await rebuild(api)).counts).toEqual({ answersRead: PAGE * 3, recordsWritten: PAGE, skipped: PAGE * 2 });
    await expect(api.rebuilds.cancel(ontologyId, (await api.rebuilds.latest(ontologyId)).jobId)).rejects.toMatchObject({ response: { code: 'USAGE_REBUILD_NOT_RUNNING' } });
  });

  it('switching usage off stops it the same way', async () => {
    await manyAnswers(PAGE + 1);
    onPage = (page) => void (usage.enabled = page < 2);
    expect(await rebuild()).toMatchObject({ status: 'cancelled', counts: { recordsWritten: PAGE } });
  });

  it('of two at once one runs; one whose process stopped is ended as interrupted and keeps its records', async () => {
    await manyAnswers(PAGE + 1);
    const [api, other] = [apiProcess(), apiProcess()];
    let reached!: () => void;
    let goOn!: () => void;
    const secondPage = new Promise<void>((resolve) => (reached = resolve));
    onPage = (page) => (page === 2 ? new Promise<void>((resolve) => ((goOn = resolve), reached())) : undefined);

    const started = await Promise.allSettled([api, other].map((p) => p.rebuilds.start(ontologyId, userId)));
    const refused = started.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
    expect(refused.map(({ reason }) => reason.response.code)).toEqual(['USAGE_REBUILD_RUNNING']);
    const holder = started[0].status === 'fulfilled' ? api : other;
    const { jobId } = await holder.rebuilds.latest(ontologyId);
    await secondPage;
    const work = done(holder, jobId);
    await holder.runner.shutdown();
    goOn();
    await work;

    const next = holder === api ? other : api;
    await next.runner.sweep(USAGE_REBUILD);
    const { progress } = await next.rebuilds.get(ontologyId, jobId);
    expect(progress).toMatchObject({ status: 'failed', errorCode: 'interrupted', steps: [{ state: 'failed', errorCode: 'interrupted' }] });
    expect(await recorded()).toBe(PAGE);
    onPage = () => undefined;
    expect((await rebuild(next)).counts).toEqual({ answersRead: PAGE + 1, recordsWritten: 1, skipped: PAGE });
  });

  it('refuses an ontology that is being deleted', async () => {
    await db.ontology.update({ where: { id: ontologyId }, data: { status: 'deleting' } });
    await expect(apiProcess().rebuilds.start(ontologyId, userId)).rejects.toMatchObject({ response: { code: 'ONTOLOGY_DELETING' } });
    await expect(apiProcess().rebuilds.latest(ontologyId)).rejects.toMatchObject({ response: { code: 'USAGE_REBUILD_NOT_FOUND' } });
  });

  it('retention deletes only records older than the setting, with their elements, and none when it is 0', async () => {
    const chatId = await newChat();
    const minute = 60_000;
    await ask(chatId, new Date(daysAgo(30).getTime() - minute), { metadata: answerMetadata(baseSql()) });
    const inside = await ask(chatId, new Date(daysAgo(30).getTime() + minute), { metadata: answerMetadata(baseSql()) });
    const { retention } = apiProcess();
    await rebuild();
    await expect(retention.purgeExpired()).resolves.toMatchObject({ status: 'disabled', deleted: 0 });
    expect(await recorded()).toBe(2);

    usage.retentionDays = 30;
    await expect(retention.purgeExpired()).resolves.toMatchObject({ status: 'completed', deleted: 1 });
    const left = await records();
    expect(left.map((r) => r.messageId)).toEqual([inside]);
    expect(await db.dataAgentAnswerUsageElement.count({ where: { ontologyId } })).toBe(left[0].elements.length);
    // What retention deleted does not come back
    expect((await rebuild()).counts).toEqual({ answersRead: 2, recordsWritten: 0, skipped: 2 });
  });

  it('retention deletes the rebuilds that ended more than 30 days ago', async () => {
    const ended = (ms: number) => db.dataAgentUsageRebuild.create({ data: { ontologyId, status: 'completed', steps: [], finishedAt: new Date(Date.now() - ms) } });
    await ended(USAGE_REBUILD_KEPT_MS + 60_000);
    const recent = await ended(USAGE_REBUILD_KEPT_MS - 60_000);
    const running = await db.dataAgentUsageRebuild.create({ data: { ontologyId, steps: [], startedAt: daysAgo(40) } });
    await expect(apiProcess().retention.purgeExpired()).resolves.toMatchObject({ rebuildsDeleted: 1 });
    const left = await db.dataAgentUsageRebuild.findMany({ where: { ontologyId }, select: { id: true } });
    expect(left.map(({ id }) => id).sort()).toEqual([recent.id, running.id].sort());
  });
});
