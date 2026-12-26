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
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { saveAnswerUsage, type AnswerUsageIds } from '../src/data-agent/usage/answer-usage.store';
import type { AnswerUsage } from '../src/data-agent/usage/usage.types';
import { answer, derive } from '../src/data-agent/usage/__tests__/usage.fixture';

const database = process.env.ANSWER_USAGE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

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
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const host = process.env.POSTGRES_HOST || '127.0.0.1';
    db = new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${host}:${process.env.POSTGRES_PORT || '5432'}/${database}` });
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
