/**
 * ANS.2 (#973) against a real PostgreSQL: the raw SQL of the Answers list and
 * summary (the `verified` and `model` filters, paging, exclusions, what a row
 * reads out of the metadata), `toVerify` against the list, and one answer for
 * an administrator and a reviewer.
 *
 * Opt-in: runs only when ANSWERS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own users, connection,
 * semantic model and ontologies and deletes them (cascade) at the end.
 *   ANSWERS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js data-agent-answers.pg
 *
 * The session time zone is set away from UTC so that a time filter bound
 * without its zone would be caught.
 */
import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AnswersService } from '../src/data-agent/answers/answers.service';
import { answersListQuerySchema } from '../src/data-agent/answers/dto/answers-query.dto';
import { DiagnosticsExportService } from '../src/data-agent/diagnostics/diagnostics-export.service';
import { DiagnosticsService } from '../src/data-agent/diagnostics/diagnostics.service';
import { VerifiedQueryAnswersService } from '../src/ontologies/verified-queries/verified-query-answers.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const database = process.env.ANSWERS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Answers on PostgreSQL (integration)', () => {
  jest.setTimeout(120_000);

  let prisma: PrismaClient;
  let service: AnswersService;

  const run = randomUUID().slice(0, 8);
  const admin = randomUUID();
  const owner1 = randomUUID();
  const owner2 = randomUUID();
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const ontologyA = randomUUID();
  const ontologyB = randomUUID();
  const benchmarkId = randomUUID();
  const chat1 = randomUUID();
  const chat2 = randomUUID();
  const benchChat = randomUUID();
  const chatB = randomUUID();

  /** Assistant messages by name: a1..a7 are listed for ontology A, `generating` and `bench` never. */
  const id: Record<string, string> = {};
  const savedQuery = randomUUID();
  const disabledQuery = randomUUID();
  /** Minute `n` of the seeded day. */
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 12, n));

  async function pair(name: string, chatId: string, minute: number, status: string, metadata: any) {
    await prisma.dataChatMessage.create({
      data: { chatId, role: 'user', content: `question ${name}`, createdAt: at(minute) },
    });
    id[name] = randomUUID();
    await prisma.dataChatMessage.create({
      data: {
        id: id[name],
        chatId,
        role: 'assistant',
        status,
        content: `answer ${name}`,
        metadata: metadata === null ? Prisma.DbNull : metadata,
        createdAt: at(minute),
      },
    });
  }

  const recorded = (model: string, extra: Record<string, unknown> = {}) => ({
    toolCalls: [{ name: 'query_database', args: { sql: 'SELECT 1' } }],
    durationMs: 900,
    llmCallCount: 4,
    tokensUsed: { prompt: 100, completion: 20, total: 120 },
    diagnostics: {
      signals: [],
      context: { provider: 'openai', modelsByPhase: { default: { model }, sql: { model: 'gpt-5.5-mini' } } },
    },
    ...extra,
  });

  const feedback = (name: string, rating: 'up' | 'down', userId: string, over: Record<string, unknown> = {}) => {
    const chatId = name === 'bench' ? benchChat : name === 'other' ? chatB : ['a1', 'a2', 'a3', 'generating'].includes(name) ? chat1 : chat2;
    return prisma.dataAgentAnswerFeedback.create({
      data: { messageId: id[name], chatId, ontologyId: name === 'other' ? ontologyB : ontologyA, userId, rating, ...over },
    });
  };

  const verified = (queryId: string, ontologyId: string, name: string, status: 'active' | 'disabled') =>
    prisma.dataAgentVerifiedQuery.create({
      data: { id: queryId, ontologyId, question: 'q', sql: 'SELECT 1', status, sourceMessageId: id[name], createdByUserId: admin },
    });

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const host = process.env.POSTGRES_HOST || '127.0.0.1';
    const url = `postgresql://${user}:${password}@${host}:${process.env.POSTGRES_PORT || '5432'}/${database}?options=${encodeURIComponent('-c TimeZone=Asia/Tokyo')}`;
    prisma = new PrismaClient({ datasourceUrl: url });
    const db = prisma as unknown as PrismaService;
    const owners = new DiagnosticsExportService(db, new DiagnosticsService(db));
    service = new AnswersService(db, owners, new VerifiedQueryAnswersService(db));

    for (const [userId, name, displayName] of [
      [admin, 'admin', 'Sofía Morales'],
      [owner1, 'owner1', 'Lucía Herrera'],
      [owner2, 'owner2', 'owner2@example.test'],
    ]) {
      await prisma.user.create({ data: { id: userId, email: `ans973-${name}-${run}@example.test`, displayName } });
    }
    await prisma.dataConnection.create({
      data: { id: connectionId, name: `ans973-${run}`, dbType: 'postgresql', host: 'localhost', port: 5432 },
    });
    await prisma.semanticModel.create({
      data: { id: semanticModelId, name: `ans973-${run}`, connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } } },
    });
    for (const [ontologyId, name] of [[ontologyA, 'a'], [ontologyB, 'b']]) {
      await prisma.ontology.create({ data: { id: ontologyId, name: `ans973-${name}-${run}`, semanticModelId } });
    }
    await prisma.benchmark.create({
      data: { id: benchmarkId, name: `ans973-${run}`, suiteKey: 'ans973', suiteVersion: '1', config: {} },
    });
    for (const [chatId, ontologyId, ownerId, bench] of [
      [chat1, ontologyA, owner1, null],
      [chat2, ontologyA, owner2, null],
      [benchChat, ontologyA, owner1, benchmarkId],
      [chatB, ontologyB, owner1, null],
    ] as Array<[string, string, string, string | null]>) {
      await prisma.dataChat.create({ data: { id: chatId, name: 'ans973', ontologyId, ownerId, benchmarkId: bench } });
    }

    await pair('a1', chat1, 1, 'complete', recorded('gpt-5.5')); // saved
    await pair('a2', chat1, 2, 'complete', recorded('gpt-5.5')); // disabled query only
    await pair('a3', chat1, 3, 'complete', recorded('model-b', { verifiedQueryUsed: { id: 'vq-used' } })); // matched
    await pair('generating', chat1, 4, 'generating', recorded('gpt-5.5'));
    await pair('a4', chat2, 5, 'complete', recorded('model-b'));
    await pair('a5', chat2, 6, 'complete', recorded('gpt-5.5', { cannotAnswer: { reason: 'no_matching_data' } }));
    // Nothing recorded, as before diagnostics
    await pair('a6', chat2, 7, 'complete', null);
    await pair('a7', chat2, 8, 'failed', { error: 'planning_failed', verifiedQueryUsed: null, tokensUsed: { prompt: 0, completion: 0, total: 0 } });
    await pair('bench', benchChat, 9, 'complete', recorded('gpt-5.5', { verifiedQueryUsed: { id: 'vq-used' } }));
    await pair('other', chatB, 10, 'complete', recorded('gpt-5.5'));

    await verified(savedQuery, ontologyA, 'a1', 'active');
    await verified(disabledQuery, ontologyA, 'a2', 'disabled');
    await verified(randomUUID(), ontologyB, 'other', 'active');

    await feedback('a1', 'up', owner1);
    await feedback('a2', 'up', owner1);
    await feedback('a3', 'up', owner1);
    await feedback('a4', 'up', owner2);
    await feedback('a5', 'up', owner2);
    // Two downs and an up: not right, with the reason of the newest down
    await feedback('a6', 'down', owner1, { reason: 'other', updatedAt: at(30) });
    await feedback('a6', 'down', owner2, { reason: 'wrong_number', updatedAt: at(40), reviewStatus: 'open', reviewRequested: true });
    await feedback('a6', 'up', admin, { updatedAt: at(50) });
    await feedback('generating', 'up', owner1);
    await feedback('bench', 'up', owner1, { reviewStatus: 'open' });
    await feedback('other', 'up', owner1);
  });

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { actorUserId: admin } }).catch(() => undefined);
    // Cascades to the chats, messages, feedback and verified queries
    await prisma.ontology.deleteMany({ where: { semanticModel: { connectionId } } }).catch(() => undefined);
    await prisma.semanticModel.deleteMany({ where: { connectionId } }).catch(() => undefined);
    await prisma.dataConnection.delete({ where: { id: connectionId } }).catch(() => undefined);
    await prisma.benchmark.delete({ where: { id: benchmarkId } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: [admin, owner1, owner2] } } }).catch(() => undefined);
    await prisma?.$disconnect();
  });

  const nameOf = (messageId: string) => Object.keys(id).find((k) => id[k] === messageId) ?? messageId;
  const list = (q: Record<string, unknown> = {}, ontologyId = ontologyA) => service.list(ontologyId, admin, answersListQuerySchema.parse(q));
  const names = async (q: Record<string, unknown> = {}) => (await list(q)).items.map((i) => nameOf(i.messageId));

  const all = ['a7', 'a6', 'a5', 'a4', 'a3', 'a2', 'a1'];

  it('runs with a session time zone other than UTC', async () => {
    const [row] = await prisma.$queryRaw<Array<{ TimeZone: string }>>`SHOW TimeZone`;
    expect(row.TimeZone).toBe('Asia/Tokyo');
  });

  it('lists the finished answers newest first, without benchmark, generating or other ontology rows', async () => {
    const page = await list();
    expect(page).toMatchObject({ total: 7, page: 1, pageSize: 50, totalPages: 1 });
    expect(page.items.map((i) => nameOf(i.messageId))).toEqual(all);
  });

  it('reads the question, the model, the tokens, the rating and the verified state of each row', async () => {
    const byName = Object.fromEntries((await list()).items.map((i) => [nameOf(i.messageId), i]));
    expect(byName.a1).toMatchObject({
      question: 'question a1',
      followUp: false,
      userName: 'Lucía Herrera',
      durationMs: 900,
      llmCalls: 4,
      tokens: { prompt: 100, completion: 20, total: 120 },
      provider: 'openai',
      model: 'gpt-5.5',
      models: ['gpt-5.5', 'gpt-5.5-mini'],
      rating: 'up',
      verified: 'saved',
      verifiedQueryId: savedQuery,
    });
    expect(byName.a2).toMatchObject({ question: 'question a2', followUp: true, verified: null, verifiedQueryId: null });
    expect(byName.a3).toMatchObject({ verified: 'matched', verifiedQueryId: 'vq-used' });
    // A name that is an email address is not shown
    expect(byName.a4).toMatchObject({ followUp: false, userName: null });
    expect(byName.a6).toMatchObject({
      tokens: null,
      durationMs: null,
      llmCalls: null,
      provider: null,
      model: null,
      models: [],
      rating: 'down',
      reason: 'wrong_number',
      reviewRequested: true,
      reviewOpen: true,
      verified: null,
    });
    expect(byName.a7).toMatchObject({ tokens: null, verified: null, outcome: 'error' });
  });

  it.each([
    [{ verified: 'yes' }, ['a3', 'a1']],
    [{ verified: 'no' }, ['a7', 'a6', 'a5', 'a4', 'a2']],
    // The default model of the run, exactly; a model of one phase only does not count
    [{ model: 'gpt-5.5' }, ['a5', 'a2', 'a1']],
    [{ model: 'model-b' }, ['a4', 'a3']],
    [{ model: 'gpt-5.5-mini' }, []],
    [{ model: 'gpt-5' }, []],
    [{ model: 'gpt-5.5', verified: 'yes' }, ['a1']],
    [{ model: 'gpt-5.5', verified: 'no' }, ['a5', 'a2']],
    [{ rating: 'up', verified: 'no', outcome: 'answer' }, ['a4', 'a2']],
    [{ rating: 'none', verified: 'no' }, ['a7']],
  ])('filter %j', async (filter, expected) => {
    expect(await names(filter)).toEqual(expected);
    expect((await list(filter)).total).toBe(expected.length);
  });

  it('pages a filtered list without overlap or gap', async () => {
    const pages: string[] = [];
    for (const page of [1, 2, 3]) {
      const res = await list({ verified: 'no', page, pageSize: 2 });
      expect(res).toMatchObject({ total: 5, totalPages: 3 });
      pages.push(...res.items.map((i) => nameOf(i.messageId)));
    }
    expect(pages).toEqual(['a7', 'a6', 'a5', 'a4', 'a2']);
  });

  it('counts a period, and toVerify is the list filtered by rating=up&verified=no&outcome=answer', async () => {
    expect(await service.summary(ontologyA, {})).toEqual({
      answers: 7,
      rated: 6,
      helpful: 5,
      notRight: 1,
      openReviews: 1,
      cannotAnswer: 1,
      toVerify: 2,
    });
    for (const period of [{}, { from: at(2).toISOString(), to: at(5).toISOString() }, { from: at(5).toISOString() }, { to: at(1).toISOString() }]) {
      const query = answersListQuerySchema.parse(period);
      const { toVerify, answers } = await service.summary(ontologyA, { from: query.from, to: query.to });
      expect(toVerify).toBe((await list({ ...period, rating: 'up', verified: 'no', outcome: 'answer' })).total);
      expect(answers).toBe((await list(period)).total);
    }
    expect(await service.summary(ontologyB, {})).toMatchObject({ answers: 1, helpful: 1, toVerify: 0 });
  });

  const user = (permissions: string[]) => ({ id: admin, email: 'x@example.test', roles: [], permissions, isActive: true });
  const administrator = user(['data_agent:diagnostics', 'ontologies:write']);
  const reviewer = user(['ontologies:write']);

  it('gives an administrator one answer with its conversation and verified query', async () => {
    const detail = await service.getAnswer(ontologyA, id.a2, administrator);
    expect(detail).toMatchObject({
      question: 'question a2',
      message: { id: id.a2, chatId: chat1, content: 'answer a2', status: 'complete' },
      verifiedQuery: { id: disabledQuery, status: 'disabled', createdByUserName: 'Sofía Morales' },
      canSaveVerified: { allowed: true, reason: null, sql: 'SELECT 1' },
    });
    // The answer still being written is not part of the conversation
    expect(detail.conversation.map((c) => [nameOf(c.messageId), c.question, c.current])).toEqual([
      ['a1', 'question a1', false],
      ['a2', 'question a2', true],
      ['a3', 'question a3', false],
    ]);
    const feedbackOfA6 = (await service.getAnswer(ontologyA, id.a6, administrator)).feedback;
    expect(feedbackOfA6.map((f) => f.reason)).toEqual([null, 'wrong_number', 'other']);
  });

  it('gives a reviewer only answers with feedback or a review, in the conversation too', async () => {
    const detail = await service.getAnswer(ontologyA, id.a4, reviewer);
    expect(detail.conversation.map((c) => nameOf(c.messageId))).toEqual(['a4', 'a5', 'a6']);
    await expect(service.getAnswer(ontologyA, id.a7, reviewer)).rejects.toBeInstanceOf(ForbiddenException);
    await prisma.dataAgentAnswerReview.create({
      data: { messageId: id.a7, chatId: chat2, ontologyId: ontologyA, rootCause: 'other', createdById: admin, updatedById: admin },
    });
    try {
      const reviewed = await service.getAnswer(ontologyA, id.a7, reviewer);
      expect(reviewed.review).toMatchObject({ messageId: id.a7, rootCause: 'other' });
      expect(reviewed.conversation.map((c) => nameOf(c.messageId))).toEqual(['a4', 'a5', 'a6', 'a7']);
    } finally {
      await prisma.dataAgentAnswerReview.delete({ where: { messageId: id.a7 } });
    }
  });

  it('404 for another ontology, a benchmark chat, a generating answer, a user message and an unknown id', async () => {
    const userMessage = await prisma.dataChatMessage.findFirstOrThrow({ where: { chatId: chat1, role: 'user' } });
    for (const [ontologyId, messageId] of [
      [ontologyA, id.other],
      [ontologyB, id.a1],
      [ontologyA, id.bench],
      [ontologyA, id.generating],
      [ontologyA, userMessage.id],
      [ontologyA, randomUUID()],
      [randomUUID(), id.a1],
    ]) {
      await expect(service.getAnswer(ontologyId, messageId, administrator)).rejects.toBeInstanceOf(NotFoundException);
    }
  });
});
