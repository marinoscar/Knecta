/**
 * ANS.2 (#973) against a real PostgreSQL: the raw SQL of the Answers list and
 * summary (the `verified` and `model` filters, paging, exclusions, what a row
 * reads out of the metadata), `toVerify` against the list, and one answer for
 * an administrator and a reviewer. And Insights (ANS.7, #978): its SQL, the
 * exclusions, the bounds of the period and every count. And the history window
 * (ANS.4, #975) on all of them. And the `savable` filter and what "To verify"
 * counts (#1061), against `canSaveVerified` over stored answers.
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
import { AccessService } from '../src/access/access.service';
import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AnswersService } from '../src/data-agent/answers/answers.service';
import { canSaveVerified } from '../src/data-agent/answers/answers.types';
import { answersInsightsQuerySchema, answersListQuerySchema } from '../src/data-agent/answers/dto/answers-query.dto';
import { isoWeekStart } from '../src/data-agent/answers/insights';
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
  /** `dataAgent.diagnostics.retentionDays`; 0 is no history window. */
  let retentionDays = 0;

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

  /** Assistant messages by name: a1..a9 are listed for ontology A, `generating` and `bench` never. */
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
    const owners = new DiagnosticsExportService(db, new DiagnosticsService(db), new AccessService(db));
    service = new AnswersService(db, owners, new VerifiedQueryAnswersService(db), {
      getSettings: async () => ({ dataAgent: { diagnostics: { retentionDays } } }),
    } as any);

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
    // The other outcomes that are not an answer (#1063), and so never "Not yet"
    await pair('a8', chat2, 11, 'clarification_needed', recorded('gpt-5.5'));
    await pair('a9', chat2, 12, 'cancelled', recorded('gpt-5.5'));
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

  const all = ['a9', 'a8', 'a7', 'a6', 'a5', 'a4', 'a3', 'a2', 'a1'];

  it('runs with a session time zone other than UTC', async () => {
    const [row] = await prisma.$queryRaw<Array<{ TimeZone: string }>>`SHOW TimeZone`;
    expect(row.TimeZone).toBe('Asia/Tokyo');
  });

  it('lists the finished answers newest first, without benchmark, generating or other ontology rows', async () => {
    const page = await list();
    expect(page).toMatchObject({ total: 9, page: 1, pageSize: 50, totalPages: 1 });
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
    // Only answers of outcome `answer` (#1063): not the refusal a5, the error a7, the clarification a8 or the stopped a9
    [{ verified: 'no' }, ['a6', 'a4', 'a2']],
    [{ verified: 'no', outcome: 'answer' }, ['a6', 'a4', 'a2']],
    ...(['clarification', 'cannot_answer', 'error', 'stopped'] as const).map((outcome) => [{ verified: 'no', outcome }, []] as [object, string[]]),
    // The default model of the run, exactly; a model of one phase only does not count
    [{ model: 'gpt-5.5' }, ['a9', 'a8', 'a5', 'a2', 'a1']],
    [{ model: 'model-b' }, ['a4', 'a3']],
    [{ model: 'gpt-5.5-mini' }, []],
    [{ model: 'gpt-5' }, []],
    [{ model: 'gpt-5.5', verified: 'yes' }, ['a1']],
    [{ model: 'gpt-5.5', verified: 'no' }, ['a2']],
    [{ rating: 'up', verified: 'no', outcome: 'answer' }, ['a4', 'a2']],
    [{ rating: 'none', verified: 'no' }, []],
  ])('filter %j', async (filter, expected) => {
    expect(await names(filter)).toEqual(expected);
    expect((await list(filter)).total).toBe(expected.length);
  });

  it('verified yes and no together are the answers of outcome answer, one of each outcome seeded (#1063)', async () => {
    const outcomes = new Set((await list({})).items.map((i) => i.outcome));
    expect([...outcomes].sort()).toEqual(['answer', 'cannot_answer', 'clarification', 'error', 'stopped']);
    const [yes, no, answers] = await Promise.all([names({ verified: 'yes' }), names({ verified: 'no' }), names({ outcome: 'answer' })]);
    expect([...yes, ...no].sort()).toEqual([...answers].sort());
    expect((await list({ verified: 'no' })).items.every((i) => i.outcome === 'answer' && i.verified === null)).toBe(true);
  });

  it('pages a filtered list without overlap or gap', async () => {
    const pages: string[] = [];
    for (const page of [1, 2, 3]) {
      const res = await list({ verified: 'no', page, pageSize: 2 });
      expect(res).toMatchObject({ total: 3, totalPages: 2 });
      pages.push(...res.items.map((i) => nameOf(i.messageId)));
    }
    expect(pages).toEqual(['a6', 'a4', 'a2']);
  });

  it('counts a period, and toVerify is the list filtered by rating=up&verified=no&outcome=answer', async () => {
    expect(await service.summary(ontologyA, {})).toEqual({
      answers: 9,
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

  describe('Insights', () => {
    const ontologyC = randomUUID();
    const chat3 = randomUUID();
    const chat4 = randomUUID();
    const benchC = randomUUID();
    const insightsId: Record<string, string> = {};
    const insights = (q: Record<string, unknown> = {}, ontologyId = ontologyC) => service.insights(ontologyId, answersInsightsQuerySchema.parse(q));
    const JANUARY = { from: '2026-01-05T00:00:00Z', to: '2026-01-26T00:00:00Z' };

    async function answer(name: string, chatId: string, createdAt: string, metadata: any, status = 'complete') {
      insightsId[name] = randomUUID();
      await prisma.dataChatMessage.create({
        data: { id: insightsId[name], chatId, role: 'assistant', status, content: `answer ${name}`, metadata, createdAt: new Date(createdAt) },
      });
    }
    const rate = (name: string, chatId: string, userId: string, rating: 'up' | 'down', over: Record<string, unknown> = {}) =>
      prisma.dataAgentAnswerFeedback.create({
        data: { messageId: insightsId[name], chatId, ontologyId: ontologyC, userId, rating, comment: 'planted-comment', ...over },
      });

    beforeAll(async () => {
      const model = await prisma.semanticModel.create({
        data: {
          name: `ans978-${run}`,
          connectionId,
          databaseName: 'db',
          model: { semantic_model: [{ name: 'shop', datasets: [{ name: 'orders', source: 'db.shop.orders' }, { name: 'stores', source: 'db.shop.stores' }] }] },
          sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } },
        },
      });
      await prisma.ontology.create({ data: { id: ontologyC, name: `ans978-${run}`, semanticModelId: model.id } });
      for (const [chatId, ownerId, bench] of [[chat3, owner1, null], [chat4, owner2, null], [benchC, owner1, benchmarkId]] as Array<[string, string, string | null]>) {
        await prisma.dataChat.create({ data: { id: chatId, name: 'ans978', ontologyId: ontologyC, ownerId, benchmarkId: bench } });
      }
      const read = (...datasets: string[]) => ({ evidence: { datasets } });
      await answer('early', chat3, '2026-01-04T23:59:59.999Z', recorded('gpt-5.5', read('orders')));
      await answer('first', chat3, '2026-01-05T00:00:00.000Z', recorded('gpt-5.5', { ...read('orders', 'stores'), durationMs: 1000, answerModel: { id: randomUUID(), name: 'Careful', provider: 'Own server' } }));
      await answer('saved', chat3, '2026-01-06T10:00:00Z', recorded('gpt-5.5', { ...read('orders'), durationMs: 3000, tokensUsed: { total: 240 } }));
      await answer('used', chat4, '2026-01-20T10:00:00Z', recorded('model-b', { ...read('orders', 'gone'), durationMs: 5000, verifiedQueryUsed: { id: 'x' } }));
      await answer('concept', chat3, '2026-01-20T11:00:00Z', { cannotAnswer: { reason: 'no_data_yet', missingConcepts: ['Returns'] } });
      await answer('concept2', chat4, '2026-01-20T12:00:00Z', { cannotAnswer: { reason: 'no_data_yet', missingConcepts: ['returns'] } });
      await answer('sentence', chat4, '2026-01-20T13:00:00Z', { cannotAnswer: { reason: 'planted-sql SELECT 1' }, durationMs: 'soon', evidence: { datasets: 'orders' } });
      await answer('bare', chat4, '2026-01-21T10:00:00Z', Prisma.DbNull);
      await answer('failed', chat4, '2026-01-21T11:00:00Z', { error: 'planning_failed', tokensUsed: { total: 0 } }, 'failed');
      await answer('errored', chat4, '2026-01-25T23:59:59.999Z', { error: 'execution_failed', cannotAnswer: null });
      await answer('late', chat4, '2026-01-26T00:00:00.000Z', recorded('gpt-5.5', read('orders')));
      await answer('writing', chat3, '2026-01-20T10:00:00Z', recorded('gpt-5.5', read('orders')), 'generating');
      await answer('bench', benchC, '2026-01-20T10:00:00Z', recorded('gpt-5.5', read('orders')));

      await rate('first', chat3, owner1, 'up');
      await rate('saved', chat3, owner1, 'up');
      await rate('used', chat4, owner1, 'down', { reason: 'other', updatedAt: at(30) });
      await rate('used', chat4, owner2, 'down', { reason: 'wrong_data', updatedAt: at(40), reviewStatus: 'open' });
      await rate('used', chat4, admin, 'up', { updatedAt: at(50) });
      for (const name of ['early', 'late', 'writing', 'bench']) await rate(name, name === 'late' ? chat4 : name === 'bench' ? benchC : chat3, owner1, 'up');

      for (const [name, sql, status] of [
        ['saved', 'SELECT count(*) FROM shop.orders', 'active'],
        [null, 'SELECT 1 FROM shop.orders o JOIN shop.stores s ON s.id = o.store_id', 'active'],
        ['first', 'SELECT count(*) FROM shop.orders', 'disabled'],
      ] as Array<[string | null, string, 'active' | 'disabled']>) {
        await prisma.dataAgentVerifiedQuery.create({
          data: { ontologyId: ontologyC, question: 'planted-question', sql, status, sourceMessageId: name && insightsId[name], createdByUserId: admin },
        });
      }
    });

    it('counts the finished answers of the period, never a benchmark chat or an answer still being written', async () => {
      const result = await insights(JANUARY);
      expect(result).toEqual({
        period: { from: '2026-01-05T00:00:00.000Z', to: '2026-01-26T00:00:00.000Z' },
        timeZone: 'UTC',
        truncated: false,
        totals: {
          answers: 9,
          rated: 3,
          helpful: 2,
          notRight: 1,
          openReviews: 1,
          // `first`: its verified query is disabled
          toVerify: 1,
          verifiedQueries: 2,
          medianDurationMs: 3000,
          tokensPerAnswer: 160,
          tokensTotal: 480,
        },
        outcomes: { answer: 4, clarification: 0, cannot_answer: 3, error: 2, stopped: 0 },
        weekly: [
          { weekStart: '2026-01-05', helpful: 2, notRight: 0 },
          { weekStart: '2026-01-12', helpful: 0, notRight: 0 },
          { weekStart: '2026-01-19', helpful: 0, notRight: 1 },
        ],
        reasons: [
          { reason: 'wrong_data', count: 1 },
          ...['wrong_number', 'misunderstood', 'incomplete', 'other'].map((reason) => ({ reason, count: 0 })),
        ],
        datasets: [
          { dataset: 'orders', answers: 3, rated: 3, helpful: 2, verifiedQueries: 2 },
          { dataset: 'gone', answers: 1, rated: 1, helpful: 0, verifiedQueries: null },
          { dataset: 'stores', answers: 1, rated: 1, helpful: 1, verifiedQueries: 1 },
        ],
        models: [
          { provider: null, model: null, modelName: null, answers: 6, rated: 0, helpful: 0, medianDurationMs: null, tokensPerAnswer: null },
          { provider: 'openai', model: 'gpt-5.5', modelName: 'Careful', answers: 2, rated: 2, helpful: 2, medianDurationMs: 2000, tokensPerAnswer: 180 },
          { provider: 'openai', model: 'model-b', modelName: null, answers: 1, rated: 1, helpful: 0, medianDurationMs: 5000, tokensPerAnswer: 120 },
        ],
        cannotAnswer: [
          { topic: expect.stringMatching(/^returns$/i), kind: 'concept', questions: 2, people: 2 },
          { topic: 'other', kind: 'reason', questions: 1, people: 1 },
        ],
      });
      expect(JSON.stringify(result)).not.toContain('planted');
    });

    it('cuts the weeks in the time zone asked for, and changes no other figure', async () => {
      const utc = await insights(JANUARY);
      const local = await insights({ ...JANUARY, timeZone: 'America/Mexico_City' });
      // `first`, Monday 00:00 UTC, was Sunday evening there, as was the start of the period
      expect(local).toEqual({
        ...utc,
        timeZone: 'America/Mexico_City',
        weekly: [
          { weekStart: '2025-12-29', helpful: 1, notRight: 0 },
          { weekStart: '2026-01-05', helpful: 1, notRight: 0 },
          { weekStart: '2026-01-12', helpful: 0, notRight: 0 },
          { weekStart: '2026-01-19', helpful: 0, notRight: 1 },
        ],
      });
    });

    it('has the counts of the summary for any period, `from` inclusive and `to` exclusive', async () => {
      for (const period of [JANUARY, { from: '2026-01-04T00:00:00Z', to: '2026-01-27T00:00:00Z' }, { from: '2026-01-26T00:00:00Z', to: '2026-01-26T00:00:00.001Z' }]) {
        const { totals, outcomes } = await insights(period);
        const { cannotAnswer, ...counts } = await service.summary(ontologyC, answersInsightsQuerySchema.parse(period));
        expect(totals).toMatchObject(counts);
        expect(outcomes.cannot_answer).toBe(cannotAnswer);
      }
      expect((await insights({ from: '2026-01-04T00:00:00Z', to: '2026-01-27T00:00:00Z' })).totals.answers).toBe(11);
    });

    it('is empty for a period without answers, and stays within its ontology', async () => {
      const empty = await insights({ from: '2025-01-06T00:00:00Z', to: '2025-01-13T00:00:00Z' });
      expect(empty.totals).toMatchObject({ answers: 0, rated: 0, medianDurationMs: null, tokensPerAnswer: null, tokensTotal: 0, verifiedQueries: 2 });
      expect(empty).toMatchObject({ weekly: [{ weekStart: '2025-01-06', helpful: 0, notRight: 0 }], datasets: [], models: [], cannotAnswer: [] });
      expect((await insights({ from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' }, ontologyB)).totals).toMatchObject({ answers: 1, verifiedQueries: 1 });
    });

    it('writes no audit row', async () => {
      const count = () => prisma.auditEvent.count({ where: { targetId: ontologyC } });
      expect(await count()).toBe(0);
      await insights(JANUARY);
      expect(await count()).toBe(0);
    });
  });

  describe('what can be saved as a verified query (#1061)', () => {
    const ontologyE = randomUUID();
    const chat6 = randomUUID();
    const DAY = { from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' };
    const ran = (sql = 'SELECT 1', over: Record<string, unknown> = {}) => ({ name: 'query_database', phase: 'executor', args: { sql }, result: '3 rows', ...over });
    const report = { mode: 'deep_research', research: { brief: {} }, toolCalls: [{ phase: 'research_scope', name: 'search_concepts', args: {} }] };

    /** name → [status, metadata, rating]. Oldest first. */
    const fixtures: Record<string, [string, any, 'up' | 'down' | null]> = {
      standard: ['complete', recorded('gpt-5.5'), 'up'],
      repaired: ['complete', { toolCalls: [ran('SELECT 0'), ran('SELECT 2'), ran('SELECT 3', { result: 'Pilot: 3 rows' })] }, 'up'],
      passed: ['complete', { toolCalls: [ran()], verificationReport: { status: 'passed', passed: true } }, 'up'],
      passedOld: ['complete', { toolCalls: [ran()], verificationReport: { passed: true } }, 'up'],
      inconclusive: ['complete', { toolCalls: [ran()], verificationReport: { status: 'inconclusive', passed: false } }, 'up'],
      oneSource: ['complete', { toolCalls: [ran()], crossSource: false }, 'up'],
      // A Deep research report: the tool calls of its scope stage only
      research: ['complete', report, 'up'],
      researchOld: ['complete', { research: { brief: {} } }, 'up'],
      failedCheck: ['complete', { toolCalls: [ran()], verificationReport: { status: 'failed', passed: false } }, 'up'],
      failedOld: ['complete', { toolCalls: [ran()], verificationReport: { passed: false } }, 'up'],
      failedBare: ['complete', { toolCalls: [ran()], verificationReport: 'failed' }, 'up'],
      cross: ['complete', { toolCalls: [ran()], crossSource: { connections: 2 } }, 'up'],
      pilotOnly: ['complete', { toolCalls: [ran('SELECT 1', { result: 'pilot run: 3 rows' })] }, 'up'],
      otherPhase: ['complete', { toolCalls: [ran('SELECT 1', { phase: 'navigator' })] }, 'up'],
      otherTool: ['complete', { toolCalls: [ran('SELECT 1', { name: 'get_sample_data' })] }, 'up'],
      blankSql: ['complete', { toolCalls: [ran(' \n\t '), { name: 'query_database', args: {} }, { name: 'query_database', args: { sql: 7 } }] }, 'up'],
      noCalls: ['complete', { toolCalls: { name: 'query_database', args: { sql: 'SELECT 1' } } }, 'up'],
      noMetadata: ['complete', null, 'up'],
      // Savable, but not to verify: verified already, not rated, not right, or not an answer
      matched: ['complete', recorded('gpt-5.5', { verifiedQueryUsed: { id: 'vq-used' } }), 'up'],
      unrated: ['complete', recorded('gpt-5.5'), null],
      notRight: ['complete', recorded('gpt-5.5'), 'down'],
      refusal: ['complete', recorded('gpt-5.5', { cannotAnswer: { reason: 'no_matching_data' } }), 'up'],
      // Not finished: never savable, and no answer either
      stopped: ['cancelled', recorded('gpt-5.5'), 'up'],
      failed: ['failed', recorded('gpt-5.5', { error: 'execution_failed' }), 'up'],
    };
    const order = Object.keys(fixtures);
    const listed = async (q: Record<string, unknown> = {}) => {
      const page = await list({ pageSize: 100, ...q }, ontologyE);
      expect(page.total).toBe(page.items.length);
      return page.items.map((i) => nameOf(i.messageId)).reverse();
    };
    const only = (...keep: string[]) => order.filter((name) => keep.includes(name));

    beforeAll(async () => {
      await prisma.ontology.create({ data: { id: ontologyE, name: `ans1061-${run}`, semanticModelId } });
      await prisma.dataChat.create({ data: { id: chat6, name: 'ans1061', ontologyId: ontologyE, ownerId: owner1 } });
      for (const [index, name] of order.entries()) {
        const [status, metadata, rating] = fixtures[name];
        await pair(name, chat6, index, status, metadata);
        if (rating) {
          await prisma.dataAgentAnswerFeedback.create({ data: { messageId: id[name], chatId: chat6, ontologyId: ontologyE, userId: owner1, rating } });
        }
      }
    });

    it('savable=yes is the answers canSaveVerified allows, for every stored shape', async () => {
      const yes = await listed({ savable: 'yes' });
      const allowed = order.filter((name) => canSaveVerified({ status: fixtures[name][0], metadata: fixtures[name][1] }).allowed);
      expect(yes).toEqual(allowed);
      expect(yes).toEqual(only('standard', 'repaired', 'passed', 'passedOld', 'inconclusive', 'oneSource', 'matched', 'unrated', 'notRight', 'refusal'));
    });

    it('savable=no is the answers of outcome answer that cannot be saved, the Deep research report among them', async () => {
      const [yes, no, answers] = await Promise.all([listed({ savable: 'yes' }), listed({ savable: 'no' }), listed({ outcome: 'answer' })]);
      expect(no).toEqual(
        only('research', 'researchOld', 'failedCheck', 'failedOld', 'failedBare', 'cross', 'pilotOnly', 'otherPhase', 'otherTool', 'blankSql', 'noCalls', 'noMetadata'),
      );
      // Together they are the answers of outcome answer; a refusal that ran SQL is savable and no answer
      expect([...yes.filter((name) => name !== 'refusal'), ...no].sort()).toEqual([...answers].sort());
      expect(await listed({ savable: 'no', outcome: 'cannot_answer' })).toEqual([]);
      expect(await listed({ savable: 'no', mode: 'deep_research' })).toEqual(['research', 'researchOld']);
      expect(await listed({ savable: 'yes', mode: 'deep_research' })).toEqual([]);
    });

    it('a Deep research answer is left out by name, also one that would record a query of the executor', async () => {
      const metadata = { ...report, toolCalls: [...report.toolCalls, ran()] };
      await pair('researchWithSql', chat6, 40, 'complete', metadata);
      try {
        // The one difference from `canSaveVerified`, which has no clause on the mode
        expect(canSaveVerified({ status: 'complete', metadata }).allowed).toBe(true);
        expect(await listed({ savable: 'yes' })).not.toContain('researchWithSql');
        expect(await listed({ savable: 'no' })).toContain('researchWithSql');
      } finally {
        await prisma.dataChatMessage.delete({ where: { id: id.researchWithSql } });
      }
    });

    it('To verify counts the helpful, not verified, savable answers: the list of its filters, in the summary and Insights', async () => {
      const tile = { outcome: 'answer', rating: 'up', verified: 'no', savable: 'yes' };
      const toVerify = only('standard', 'repaired', 'passed', 'passedOld', 'inconclusive', 'oneSource');
      expect(await listed(tile)).toEqual(toVerify);
      // Without `savable` the list also has the helpful answers that can never be saved
      expect((await listed({ outcome: 'answer', rating: 'up', verified: 'no' })).length).toBe(toVerify.length + 12);

      const summary = await service.summary(ontologyE, {});
      expect(summary).toMatchObject({ answers: order.length, helpful: order.length - 2, notRight: 1, toVerify: toVerify.length });
      const { totals } = await service.insights(ontologyE, answersInsightsQuerySchema.parse(DAY));
      expect(totals).toMatchObject({ answers: order.length, helpful: order.length - 2, toVerify: toVerify.length });

      for (const period of [{ from: at(3).toISOString() }, { to: at(8).toISOString() }, { from: at(6).toISOString(), to: at(20).toISOString() }]) {
        const query = answersListQuerySchema.parse(period);
        const counted = (await service.summary(ontologyE, { from: query.from, to: query.to })).toVerify;
        expect(counted).toBe((await listed({ ...period, ...tile })).length);
        const inPeriod = { from: period.from ?? DAY.from, to: period.to ?? DAY.to };
        expect((await service.insights(ontologyE, answersInsightsQuerySchema.parse(inPeriod))).totals.toVerify).toBe(counted);
      }
    });

    it('saving the query of an answer takes it out of To verify', async () => {
      const queryId = randomUUID();
      await verified(queryId, ontologyE, 'standard', 'active');
      try {
        expect((await service.summary(ontologyE, {})).toVerify).toBe(5);
        expect((await service.insights(ontologyE, answersInsightsQuerySchema.parse(DAY))).totals.toVerify).toBe(5);
        expect(await listed({ verified: 'yes', savable: 'yes' })).toEqual(only('standard', 'matched'));
      } finally {
        await prisma.dataAgentVerifiedQuery.delete({ where: { id: queryId } });
      }
    });

    it('one answer says why the report cannot be saved, and the file takes the filter', async () => {
      const reader = { id: admin, email: 'x@example.test', roles: [], permissions: ['data_agent:diagnostics'], isActive: true };
      const detail = await service.getAnswer(ontologyE, id.research, reader);
      expect(detail.summary).toMatchObject({ mode: 'deep_research', outcome: 'answer', rating: 'up', verified: null });
      expect(detail.canSaveVerified).toEqual({ allowed: false, reason: 'no_sql', sql: null });
      expect((await service.getAnswer(ontologyE, id.repaired, reader)).canSaveVerified).toEqual({ allowed: true, reason: null, sql: 'SELECT 2' });

      const file = await service.export(ontologyE, admin, { format: 'csv', savable: 'no' });
      expect(file.count).toBe(12);
      expect(file.body.toString('utf8')).toContain('question research');
      expect(file.body.toString('utf8')).not.toContain('question standard');
    });

    it('400 for a value that is not yes or no', () => {
      for (const savable of ['maybe', 'true', 'YES']) expect(answersListQuerySchema.safeParse({ savable }).success).toBe(false);
      expect(answersListQuerySchema.parse({ savable: '' }).savable).toBeUndefined();
    });
  });

  describe('the history window', () => {
    const DAY = 86_400_000;
    const ontologyD = randomUUID();
    const chat5 = randomUUID();
    const now = Date.now();
    const ago = (days: number) => new Date(now - days * DAY);
    /** Days before now of each answer. The window is 30 days. */
    const ages = { recent: 1, edge: 29.9, justOld: 30.1, old: 45, kept: 50, keptEarlier: 80 };
    const answerId = Object.fromEntries(Object.keys(ages).map((name) => [name, randomUUID()])) as Record<keyof typeof ages, string>;
    const nameById = (messageId: string) => (Object.keys(ages) as Array<keyof typeof ages>).find((k) => answerId[k] === messageId);
    const listed = async (q: Record<string, unknown> = {}) => (await list(q, ontologyD)).items.map((i) => nameById(i.messageId));
    const reader = { id: admin, email: 'x@example.test', roles: [], permissions: ['data_agent:diagnostics'], isActive: true };

    beforeAll(async () => {
      await prisma.ontology.create({ data: { id: ontologyD, name: `ans975-${run}`, semanticModelId } });
      await prisma.dataChat.create({ data: { id: chat5, name: 'ans975', ontologyId: ontologyD, ownerId: owner1 } });
      for (const [name, days] of Object.entries(ages) as Array<[keyof typeof ages, number]>) {
        await prisma.dataChatMessage.create({
          data: { id: answerId[name], chatId: chat5, role: 'assistant', status: 'complete', content: 'a', createdAt: ago(days) },
        });
        await prisma.dataAgentAnswerFeedback.create({
          data: { messageId: answerId[name], chatId: chat5, ontologyId: ontologyD, userId: owner1, rating: 'up' },
        });
      }
      for (const [name, keepTraces] of [['kept', true], ['keptEarlier', true], ['old', false]] as Array<[keyof typeof ages, boolean]>) {
        await prisma.dataAgentAnswerReview.create({
          data: { messageId: answerId[name], chatId: chat5, ontologyId: ontologyD, rootCause: 'other', keepTraces, createdById: admin, updatedById: admin },
        });
      }
    });
    beforeEach(() => {
      retentionDays = 30;
    });
    afterEach(() => {
      retentionDays = 0;
    });

    it('lists what is newer than the cutoff, and a kept answer only inside the period asked for', async () => {
      expect(await listed()).toEqual(['recent', 'edge', 'kept', 'keptEarlier']);
      expect(await listed({ from: ago(60).toISOString() })).toEqual(['recent', 'edge', 'kept']);
      expect(await listed({ from: ago(48).toISOString() })).toEqual(['recent', 'edge']);
      expect(await listed({ from: ago(60).toISOString(), to: ago(40).toISOString() })).toEqual(['kept']);
      expect(await listed({ from: ago(10).toISOString() })).toEqual(['recent']);
      expect(await listed({ page: 2, pageSize: 3 })).toEqual(['keptEarlier']);
      const { historyFrom, total } = await list({}, ontologyD);
      expect(total).toBe(4);
      expect(Math.abs(historyFrom!.getTime() - ago(30).getTime())).toBeLessThan(120_000);
      expect((await list({ from: ago(10).toISOString() }, ontologyD)).historyFrom).toBeNull();
    });

    it('0 is no window', async () => {
      retentionDays = 0;
      expect(await listed()).toEqual(['recent', 'edge', 'justOld', 'old', 'kept', 'keptEarlier']);
      expect((await list({}, ontologyD)).historyFrom).toBeNull();
      expect((await service.getAnswer(ontologyD, answerId.old, reader)).conversation).toHaveLength(6);
    });

    it('the list, the summary and Insights count the same answers for a period', async () => {
      for (const days of [30, 0]) {
        retentionDays = days;
        for (const [from, to] of [[90, 0], [60, 0], [48, 0], [60, 40], [100, 85], [10, 0]]) {
          const period = { from: ago(from).toISOString(), to: ago(to).toISOString() };
          const { total } = await list(period, ontologyD);
          const { cannotAnswer, ...counts } = await service.summary(ontologyD, answersInsightsQuerySchema.parse(period));
          const { totals, weekly } = await service.insights(ontologyD, answersInsightsQuerySchema.parse(period));
          expect(counts.answers).toBe(total);
          expect(totals).toMatchObject(counts);
          expect(weekly.reduce((n, w) => n + w.helpful, 0)).toBe(total);
        }
      }
    });

    it('Insights starts at the cutoff, and before it lists only the weeks of kept answers', async () => {
      const { period, weekly, totals } = await service.insights(ontologyD, { from: ago(90), to: ago(0) });
      expect(Math.abs(Date.parse(period.from) - ago(30).getTime())).toBeLessThan(120_000);
      expect(totals.answers).toBe(4);
      const cutoffWeek = isoWeekStart(new Date(period.from));
      const before = weekly.filter((w) => Date.parse(w.weekStart) < cutoffWeek);
      expect(before).toEqual(
        [ages.keptEarlier, ages.kept].map((days) => ({
          weekStart: new Date(isoWeekStart(ago(days))).toISOString().slice(0, 10),
          helpful: 1,
          notRight: 0,
        })),
      );
      expect(weekly.length - before.length).toBeLessThanOrEqual(6);
    });

    it('Insights over all time counts what the list shows, from its oldest answer, with no empty years', async () => {
      const allTime = answersInsightsQuerySchema.parse({ allTime: 'true' });
      for (const [days, answers] of [[30, 4], [60, 6], [0, 6]]) {
        retentionDays = days;
        const { total } = await list({}, ontologyD);
        const { period, totals, weekly } = await service.insights(ontologyD, allTime);
        expect({ days, answers: totals.answers, listed: total }).toEqual({ days, answers, listed: answers });
        expect(period.from).toBe(ago(ages.keptEarlier).toISOString());
        expect(Date.parse(period.to)).toBeGreaterThanOrEqual(now);
        expect(weekly[0].weekStart).toBe(new Date(isoWeekStart(ago(ages.keptEarlier))).toISOString().slice(0, 10));
        expect(weekly.length).toBeLessThanOrEqual(13);
        expect(weekly.reduce((n, w) => n + w.helpful, 0)).toBe(answers);
      }
      // Up to a day before the history starts: only what is kept
      retentionDays = 30;
      const to = ago(40).toISOString();
      const cut = await service.insights(ontologyD, answersInsightsQuerySchema.parse({ allTime: 'true', to }));
      expect(cut.period).toEqual({ from: ago(ages.keptEarlier).toISOString(), to });
      expect(cut.totals.answers).toBe((await list({ to }, ontologyD)).total);
      expect(cut.weekly.map((w) => w.helpful)).toEqual([1, 1]);
    });

    it('one answer: 404 when older, open when kept, and older ones are left out of the conversation', async () => {
      for (const name of ['justOld', 'old'] as const) {
        const error: any = await service.getAnswer(ontologyD, answerId[name], reader).catch((e) => e);
        expect(error).toBeInstanceOf(NotFoundException);
        expect(error.getResponse()).toMatchObject({ code: 'ANSWER_OUTSIDE_HISTORY' });
      }
      for (const name of ['kept', 'edge'] as const) {
        const { conversation } = await service.getAnswer(ontologyD, answerId[name], reader);
        expect(conversation.map((c) => nameById(c.messageId))).toEqual(['keptEarlier', 'kept', 'edge', 'recent']);
      }
    });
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

  it('reads which answers replied to a clarification and gives them the whole question, in the list, one answer and the file (#1040)', async () => {
    const chatId = randomUUID();
    await prisma.dataChat.create({ data: { id: chatId, name: 'ans1040', ontologyId: ontologyB, ownerId: owner1 } });
    try {
      const resolved = (isReply: unknown, rounds: number) => ({ resolvedQuestion: { isReply, rounds } });
      await pair('c1', chatId, 20, 'clarification_needed', resolved(false, 0));
      await pair('c2', chatId, 21, 'clarification_needed', resolved(true, 1));
      await pair('c3', chatId, 22, 'complete', recorded('gpt-5.5', { ...resolved(true, 2), activity: [] }));
      // Another question after the chain; and values that are no flag
      await pair('c4', chatId, 23, 'complete', resolved(false, 0));
      await pair('c5', chatId, 24, 'complete', { resolvedQuestion: null });
      const c2 = 'question c1\n\nClarification: question c2';
      const expected = ['question c5', 'question c4', `${c2}\n\nClarification: question c3`, c2, 'question c1'];
      const items = (await list({ from: at(20).toISOString() }, ontologyB)).items;
      expect(items.map((i) => i.question)).toEqual(expected);
      expect(items.map((i) => i.followUp)).toEqual([true, true, true, true, false]);

      const detail = await service.getAnswer(ontologyB, id.c3, administrator);
      expect(detail).toMatchObject({ fullAccess: true, question: expected[2], message: { metadata: { diagnostics: {}, activity: [] } } });
      expect(detail.conversation.map((c) => c.question)).toEqual([...expected].reverse());

      const file = (await service.export(ontologyB, admin, { format: 'csv', from: at(20) })).body.toString('utf8');
      expect(file).toContain(`"${expected[2]}"`);

      await prisma.dataAgentAnswerFeedback.create({ data: { messageId: id.c3, chatId, ontologyId: ontologyB, userId: owner1, rating: 'up' } });
      const reviewed = await service.getAnswer(ontologyB, id.c3, reviewer);
      expect(reviewed).toMatchObject({ fullAccess: false, question: expected[2] });
      expect(reviewed.message.metadata).not.toHaveProperty('diagnostics');
      expect(reviewed.message.metadata).not.toHaveProperty('activity');
    } finally {
      await prisma.dataChat.delete({ where: { id: chatId } });
    }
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
