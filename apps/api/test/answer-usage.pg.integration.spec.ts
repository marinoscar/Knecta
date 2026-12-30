/**
 * QU.2 (#1053) against a real PostgreSQL: `saveAnswerUsage`, and what happens
 * to a record when its chat, user or ontology goes. Also the keys of the
 * suggestion dismissals (#1057).
 *
 * Opt-in: runs only when ANSWER_USAGE_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own users, connection,
 * semantic model and ontologies and deletes them at the end.
 *   ANSWER_USAGE_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'answer-usage\.pg'
 */
import { AccessService } from '../src/access/access.service';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { CLAIM_STALE_MS } from '../src/common/jobs/job-timing';
import { DEFAULT_SYSTEM_SETTINGS } from '../src/common/types/settings.types';
import { DataAgentService } from '../src/data-agent/data-agent.service';
import { LiveAnswersService } from '../src/data-agent/live-answers.service';
import { AnswerUsageRecorder } from '../src/data-agent/usage/answer-usage.recorder';
import { saveAnswerUsage, type AnswerUsageIds } from '../src/data-agent/usage/answer-usage.store';
import { UsageModelFactsReader } from '../src/data-agent/usage/usage-model-facts';
import type { AnswerUsage } from '../src/data-agent/usage/usage.types';
import { answer, answerMetadata, baseSql, derive, MODEL } from '../src/data-agent/usage/__tests__/usage.fixture';
import type { PrismaService } from '../src/prisma/prisma.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { fixedModelChoice } from './helpers/model-choice';

const database = process.env.ANSWER_USAGE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

function client(): PrismaClient {
  const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
  const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
  const host = process.env.POSTGRES_HOST || '127.0.0.1';
  return new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${host}:${process.env.POSTGRES_PORT || '5432'}/${database}` });
}

describeIfDb('Answer usage on PostgreSQL (integration, #1053)', () => {
  jest.setTimeout(60_000);

  let db: PrismaClient;
  const run = randomUUID().slice(0, 8);
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const users: string[] = [];
  const ontologies: string[] = [];

  async function seed() {
    const userId = randomUUID();
    users.push(userId);
    await db.user.create({ data: { id: userId, email: `qu2-${userId}@example.test` } });
    const ontologyId = randomUUID();
    ontologies.push(ontologyId);
    await db.ontology.create({ data: { id: ontologyId, name: `qu2-${ontologyId}`, semanticModelId, status: 'ready' } });
    const chat = await db.dataChat.create({ data: { name: 'qu2', ontologyId, ownerId: userId } });
    const message = await db.dataChatMessage.create({ data: { chatId: chat.id, role: 'assistant', content: 'x' } });
    const ids: AnswerUsageIds = { ontologyId, messageId: message.id, chatId: chat.id, userId, answeredAt: message.createdAt };
    return { ids, userId, ontologyId, chatId: chat.id };
  }

  const records = (ontologyId: string) => db.dataAgentAnswerUsage.findMany({ where: { ontologyId }, include: { elements: true } });
  const keys = (elements: Array<{ kind: string; name: string; role: string }>) => elements.map((e) => `${e.kind}|${e.name}|${e.role}`).sort();

  /** A record that can be told apart: its number is in the counts and in an element. */
  const numbered = (n: number): AnswerUsage => {
    const usage = answer();
    return { ...usage, llmCalls: n, elements: [...usage.elements, { kind: 'dataset', name: `marker_${n}`, role: '' }] };
  };

  beforeAll(async () => {
    db = client();
    await db.dataConnection.create({ data: { id: connectionId, name: `qu2-${run}`, dbType: 'postgresql', host: 'localhost', port: 5432 } });
    await db.semanticModel.create({
      data: {
        id: semanticModelId,
        name: `qu2-${run}`,
        connectionId,
        databaseName: 'db',
        sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } },
      },
    });
  });

  afterAll(async () => {
    await db.ontology.deleteMany({ where: { id: { in: ontologies } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.semanticModel.deleteMany({ where: { id: semanticModelId } });
    await db.dataConnection.deleteMany({ where: { id: connectionId } });
    await db.$disconnect();
  });

  it('a second save leaves one row and the same elements', async () => {
    const { ids, ontologyId } = await seed();
    const usage = answer();
    await expect(saveAnswerUsage(db, ids, usage)).resolves.toBe(true);
    const [first] = await records(ontologyId);
    await expect(saveAnswerUsage(db, ids, usage)).resolves.toBe(true);
    const after = await records(ontologyId);

    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(first.id);
    expect(keys(after[0].elements)).toEqual(keys(usage.elements));
    expect(after[0].elements.every((e) => e.ontologyId === ontologyId && e.answeredAt.getTime() === ids.answeredAt.getTime())).toBe(true);
    const { elements, ...columns } = usage;
    expect(after[0]).toMatchObject(columns);
  });

  it('replaces the record and its elements, also with none and no pattern', async () => {
    const { ids, ontologyId } = await seed();
    await saveAnswerUsage(db, ids, numbered(1));
    await saveAnswerUsage(db, ids, numbered(2));
    let [row] = await records(ontologyId);
    expect(row.llmCalls).toBe(2);
    expect(keys(row.elements)).toEqual(keys(numbered(2).elements));

    await saveAnswerUsage(db, ids, derive(null));
    [row] = await records(ontologyId);
    expect(row).toMatchObject({ pattern: null, patternKey: null, patternStatus: 'none', patternGaps: ['unreadable'], elements: [] });
    await expect(db.$queryRaw`SELECT pattern IS NULL AS n FROM data_agent_answer_usage WHERE id = ${row.id}::uuid`).resolves.toEqual([{ n: true }]);
  });

  it('writes in a transaction of the caller', async () => {
    const { ids, ontologyId } = await seed();
    await expect(
      db.$transaction(async (tx) => {
        await saveAnswerUsage(tx, ids, answer());
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    await expect(records(ontologyId)).resolves.toEqual([]);
  });

  it('concurrent saves of one answer all succeed and leave the record of one of them', async () => {
    for (let round = 0; round < 5; round++) {
      const { ids, ontologyId } = await seed();
      // The first round of each starts with no row
      const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => saveAnswerUsage(db, ids, numbered(n))));
      expect(results).toEqual([true, true, true, true, true, true]);
      const after = await records(ontologyId);
      expect(after).toHaveLength(1);
      expect(keys(after[0].elements)).toEqual(keys(numbered(after[0].llmCalls!).elements));
    }
  });

  it('writes nothing for an ontology that is being deleted, or gone', async () => {
    const { ids, ontologyId } = await seed();
    await saveAnswerUsage(db, ids, numbered(1));
    await db.ontology.update({ where: { id: ontologyId }, data: { status: 'deleting' } });
    await expect(saveAnswerUsage(db, ids, numbered(2))).resolves.toBe(false);
    await expect(saveAnswerUsage(db, { ...ids, messageId: randomUUID() }, numbered(3))).resolves.toBe(false);
    const after = await records(ontologyId);
    expect(after.map((r) => r.llmCalls)).toEqual([1]);
    await expect(saveAnswerUsage(db, { ...ids, ontologyId: randomUUID() }, numbered(4))).resolves.toBe(false);
  });

  it('keeps the record when the chat is deleted', async () => {
    const { ids, ontologyId, chatId } = await seed();
    await saveAnswerUsage(db, ids, answer());
    await db.dataChat.delete({ where: { id: chatId } });
    const [row] = await records(ontologyId);
    expect(row).toMatchObject({ messageId: ids.messageId, chatId });
    expect(row.elements.length).toBeGreaterThan(0);
  });

  it('keeps the record without its user when the user is deleted', async () => {
    const { ids, ontologyId, userId } = await seed();
    await saveAnswerUsage(db, ids, answer());
    await db.user.delete({ where: { id: userId } });
    const [row] = await records(ontologyId);
    expect(row.userId).toBeNull();
    expect(row.elements.length).toBeGreaterThan(0);
  });

  it('keeps one dismissal per ontology and key, without its user when deleted, and none without its ontology', async () => {
    const a = await seed();
    const b = await seed();
    const patternKey = 'a'.repeat(64);
    const dismissals = db.dataAgentQuerySuggestionDismissal;
    await dismissals.create({ data: { ontologyId: a.ontologyId, patternKey, dismissedById: a.userId } });
    await expect(dismissals.create({ data: { ontologyId: a.ontologyId, patternKey } })).rejects.toMatchObject({ code: 'P2002' });
    await dismissals.create({ data: { ontologyId: b.ontologyId, patternKey, dismissedById: b.userId } });

    await db.dataChat.delete({ where: { id: a.chatId } });
    await db.user.delete({ where: { id: a.userId } });
    await expect(dismissals.findMany({ where: { ontologyId: a.ontologyId } })).resolves.toMatchObject([{ patternKey, dismissedById: null }]);

    await db.ontology.delete({ where: { id: a.ontologyId } });
    await expect(dismissals.count({ where: { ontologyId: a.ontologyId } })).resolves.toBe(0);
    await expect(dismissals.count({ where: { ontologyId: b.ontologyId } })).resolves.toBe(1);
  });
});

/** In the question, the SQL, a filter value and the answer of every message here; in no row, log line or audit event. */
const MARKER = 'MARCADOR_Rodriguez_7731';

describeIfDb('Usage of answers through the services (PostgreSQL integration, #1054)', () => {
  jest.setTimeout(60_000);

  let db: PrismaClient;
  let chats: DataAgentService;
  let answers: LiveAnswersService;
  let settings: SystemSettingsService;
  let record: jest.SpyInstance;
  let before: { value: unknown } | null;
  const logLines: string[] = [];
  const userId = randomUUID();
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const ontologyId = randomUUID();
  let benchmarkId: string;
  const messageIds: string[] = [];

  /** The semantic model of the fixture's shop. */
  const model = {
    semantic_model: [
      {
        name: 'shop',
        datasets: MODEL.datasets.map((d) => ({
          name: d.name,
          source: d.source,
          fields: [...MODEL.columns.keys()]
            .filter((key) => key.startsWith(`${d.name}.`))
            .map((key) => ({
              name: key.split('.')[1],
              expression: { dialects: [{ dialect: 'ANSI_SQL', expression: key.split('.')[1] }] },
              ...(MODEL.timeFields.has(key) ? { dimension: { is_time: true } } : {}),
            })),
        })),
      },
    ],
  };

  const metadata = () => answerMetadata(baseSql({ status: MARKER }), { filters: [`status = ${MARKER}`] });
  const setSwitch = (enabled: boolean) => {
    const value = { ...DEFAULT_SYSTEM_SETTINGS, dataAgent: { usage: { enabled } } } as object;
    return db.systemSettings.upsert({ where: { key: 'global' }, create: { key: 'global', value }, update: { value } });
  };

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logLines.push(args.map(String).join(' ')));
    }
    db = client();
    const prisma = db as unknown as PrismaService;
    before = await db.systemSettings.findUnique({ where: { key: 'global' }, select: { value: true } });
    await setSwitch(true);
    settings = new SystemSettingsService(prisma);
    const recorder = new AnswerUsageRecorder(prisma, settings, new UsageModelFactsReader(prisma));
    record = jest.spyOn(recorder, 'record');
    chats = new DataAgentService(prisma, { get: () => undefined } as never, new AccessService(prisma), fixedModelChoice(), settings, recorder);
    answers = new LiveAnswersService(prisma, undefined, undefined, recorder);

    await db.user.create({ data: { id: userId, email: `qu3-${userId}@example.test` } });
    await db.dataConnection.create({ data: { id: connectionId, name: `qu3-${connectionId}`, dbType: 'postgresql', host: 'localhost', port: 5432 } });
    await db.semanticModel.create({
      data: {
        id: semanticModelId,
        name: `qu3-${semanticModelId}`,
        connectionId,
        databaseName: 'shop',
        model,
        sources: { create: { key: 'main', connectionId, databaseName: 'shop', position: 0 } },
      },
    });
    await db.ontology.create({ data: { id: ontologyId, name: `qu3-${ontologyId}`, semanticModelId, status: 'ready' } });
    benchmarkId = (await db.benchmark.create({ data: { name: 'qu3', suiteKey: 'qu3', suiteVersion: '1', config: {} } })).id;
  });

  afterAll(async () => {
    await answers.onModuleDestroy();
    await db.auditEvent.deleteMany({ where: { targetId: { in: messageIds } } });
    await db.ontology.deleteMany({ where: { id: ontologyId } });
    await db.benchmark.deleteMany({ where: { id: benchmarkId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.semanticModel.deleteMany({ where: { id: semanticModelId } });
    await db.dataConnection.deleteMany({ where: { id: connectionId } });
    if (before) await db.systemSettings.update({ where: { key: 'global' }, data: { value: before.value as object } });
    else await db.systemSettings.deleteMany({ where: { key: 'global' } });
    await db.$disconnect();
    jest.restoreAllMocks();
  });

  /** A chat with one question, as the web route and `ask_question` make it. */
  async function ask(options: { mode?: 'deep_research'; benchmarkId?: string } = {}) {
    const chat = await chats.createChat({ name: 'qu3', ontologyId }, { id: userId, roles: ['admin'] }, { benchmarkId: options.benchmarkId });
    const pair = await chats.createMessagePair(chat.id, `revenue per region in 2024 for ${MARKER}`, { id: userId, roles: ['admin'] }, { mode: options.mode });
    messageIds.push(pair.assistantMessage.id);
    return { chatId: chat.id, messageId: pair.assistantMessage.id };
  }

  /** Waits for every record that was started, then reads the row of one message. */
  async function rowOf(messageId: string) {
    await Promise.all(record.mock.results.map((r) => r.value));
    return db.dataAgentAnswerUsage.findMany({ where: { messageId }, include: { elements: true } });
  }

  async function ended(status: 'complete' | 'failed' | 'clarification_needed' | 'cancelled', meta: object, mode?: 'deep_research') {
    const asked = await ask({ mode });
    await expect(chats.claimMessage(asked.messageId, asked.chatId)).resolves.toBe(true);
    await chats.updateAssistantMessage(asked.messageId, `answer ${MARKER}`, meta, status);
    const rows = await rowOf(asked.messageId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ chatId: asked.chatId, ontologyId, userId });
    return rows[0];
  }

  it('a data answer: its pattern and elements', async () => {
    const row = await ended('complete', metadata());
    expect(row).toMatchObject({ outcome: 'answer', mode: 'standard', tier: 'simple', patternStatus: 'complete', llmCalls: 3, tokensTotal: 120 });
    expect(row.periodKind).not.toBeNull();
    expect(row.patternKey).not.toBeNull();
    expect(row.elements.map((e) => `${e.kind}:${e.name}`)).toEqual(expect.arrayContaining(['dataset:orders', 'metric:revenue']));
  });

  it('a clarification', async () => {
    const row = await ended('clarification_needed', { clarificationQuestions: [{ question: MARKER, assumption: MARKER }], llmCallCount: 2 });
    expect(row).toMatchObject({ outcome: 'clarification', patternStatus: 'none', llmCalls: 2 });
  });

  it('a refusal', async () => {
    const row = await ended('complete', { cannotAnswer: { reason: 'no_matching_data', detail: MARKER }, llmCallCount: 1 });
    expect(row).toMatchObject({ outcome: 'cannot_answer', cannotAnswerReason: 'no_matching_data', patternStatus: 'none' });
  });

  it('an error', async () => {
    const row = await ended('failed', { error: 'planning_failed', llmCallCount: 2 });
    expect(row).toMatchObject({ outcome: 'error', patternStatus: 'none' });
  });

  it('an answer stopped while it was written', async () => {
    const row = await ended('cancelled', { llmCallCount: 1 });
    expect(row).toMatchObject({ outcome: 'stopped', patternStatus: 'none' });
  });

  it('a Deep research answer', async () => {
    const row = await ended('complete', { ...metadata(), mode: 'deep_research', research: {} }, 'deep_research');
    expect(row).toMatchObject({ outcome: 'answer', mode: 'deep_research' });
    expect(row.patternGaps).toContain('deep_research');
  });

  it('a message made as MCP ask_question makes it, claimed without a chat id', async () => {
    const chat = await chats.createChat({ name: MARKER, ontologyId }, { id: userId, roles: ['admin'] });
    const { assistantMessage } = await chats.createMessagePair(chat.id, `orders in 2024 ${MARKER}`, { id: userId, roles: ['admin'] });
    messageIds.push(assistantMessage.id);
    await chats.claimMessage(assistantMessage.id);
    await chats.updateAssistantMessage(assistantMessage.id, MARKER, metadata(), 'complete');
    await expect(rowOf(assistantMessage.id)).resolves.toEqual([expect.objectContaining({ outcome: 'answer', chatId: chat.id })]);
  });

  it('an answer stopped before any process started on it', async () => {
    const asked = await ask();
    await expect(answers.requestStop(asked.messageId, asked.chatId)).resolves.toBe(true);
    await expect(rowOf(asked.messageId)).resolves.toEqual([expect.objectContaining({ outcome: 'stopped', userId, patternStatus: 'none' })]);
  });

  it('an interrupted answer', async () => {
    const asked = await ask({ mode: 'deep_research' });
    await chats.claimMessage(asked.messageId);
    await db.dataChatMessage.update({ where: { id: asked.messageId }, data: { heartbeatAt: new Date(Date.now() - CLAIM_STALE_MS - 1000) } });
    await answers.sweep();
    await expect(rowOf(asked.messageId)).resolves.toEqual([
      expect.objectContaining({ outcome: 'error', mode: 'deep_research', userId }),
    ]);
  });

  it('none for a benchmark chat', async () => {
    const asked = await ask({ benchmarkId });
    await chats.updateAssistantMessage(asked.messageId, MARKER, metadata(), 'complete');
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ messageId: asked.messageId, benchmarkId }));
    await expect(rowOf(asked.messageId)).resolves.toEqual([]);
  });

  it('none with the switch off, and the message is stored as with it on', async () => {
    const stored: object[] = [];
    for (const enabled of [false, true]) {
      await setSwitch(enabled);
      const asked = await ask();
      await chats.updateAssistantMessage(asked.messageId, `answer ${MARKER}`, metadata(), 'complete');
      await expect(rowOf(asked.messageId)).resolves.toHaveLength(enabled ? 1 : 0);
      const { content, status, metadata: meta } = await db.dataChatMessage.findUniqueOrThrow({ where: { id: asked.messageId } });
      stored.push({ content, status, meta });
    }
    expect(stored[0]).toEqual(stored[1]);
  });

  it('no marker in a usage row, a log line or an audit event', async () => {
    await Promise.all(record.mock.results.map((r) => r.value));
    const rows = await db.dataAgentAnswerUsage.findMany({ where: { ontologyId }, include: { elements: true } });
    const audits = await db.auditEvent.findMany({ where: { targetId: { in: messageIds } } });
    // The marker was there to leak
    expect(await db.dataChatMessage.count({ where: { chat: { ontologyId }, content: { contains: MARKER } } })).toBeGreaterThan(0);
    expect(rows.length).toBeGreaterThanOrEqual(9);
    expect(audits.length).toBeGreaterThanOrEqual(9);
    expect(logLines.length).toBeGreaterThan(0);
    for (const text of [JSON.stringify(rows), JSON.stringify(audits), logLines.join('\n')]) {
      expect(text.toLowerCase()).not.toContain('marcador');
      expect(text).not.toContain('Rodriguez');
    }
    expect(logLines.filter((line) => line.includes('not recorded'))).toEqual([]);
  });
});
