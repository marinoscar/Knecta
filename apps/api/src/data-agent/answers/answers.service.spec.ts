import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { VerifiedQueryAnswersService } from '../../ontologies/verified-queries/verified-query-answers.service';
import { AnswersService } from './answers.service';
import { answersListQuerySchema } from './dto/answers-query.dto';
import { INSIGHTS_MAX_ANSWERS } from './insights';

/**
 * ANS.2 (#973): the Answers service over a mocked database. What the SQL
 * selects is proved on PostgreSQL by `test/data-agent-answers.pg.integration.spec.ts`.
 */
const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute));

const row = (messageId: string, minute: number, over: Record<string, unknown> = {}) => ({
  messageId,
  chatId: 'c1',
  userId: 'u1',
  createdAt: at(minute),
  status: 'complete',
  deepResearch: false,
  hasCannotAnswer: false,
  hasError: false,
  tier: null,
  durationMs: null,
  llmCallCount: null,
  signals: null,
  tokensUsed: null,
  provider: null,
  modelsByPhase: null,
  usedVerifiedQuery: false,
  usedVerifiedQueryId: null,
  isReply: false,
  ...over,
});

const user = (permissions: string[]) => ({ id: 'caller', email: 'caller@example.com', roles: [], permissions, isActive: true });
const ADMIN = user(['data_agent:diagnostics', 'ontologies:write']);
const DIAGNOSTICS_ONLY = user(['data_agent:diagnostics']);
const REVIEWER = user(['ontologies:write']);
const NOBODY = user(['data_agent:read']);

describe('AnswersService', () => {
  let prisma: any;
  let enabled: boolean;
  /** `dataAgent.diagnostics.retentionDays`; 0 is no history window. */
  let retentionDays: number;
  let service: AnswersService;
  /** Newest first, as the statement returns them. */
  let rows: any[];
  let feedback: any[];
  let reviews: any[];
  let verifiedRows: any[];

  const sqlText = (sql: any) => sql.strings.join('?');
  const matching = (where: any) => feedback.filter((f) => !where.messageId || (where.messageId.in ?? [where.messageId]).includes(f.messageId));

  beforeEach(() => {
    enabled = true;
    retentionDays = 0;
    rows = [row('m2', 5), row('m1', 1)];
    feedback = [];
    reviews = [];
    verifiedRows = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    prisma = {
      ontology: { findUnique: jest.fn().mockResolvedValue({ id: ONTOLOGY }) },
      $queryRaw: jest.fn(async (sql: any) => (sqlText(sql).includes('AS "total"') ? [{ total: 120 }] : rows)),
      dataChatMessage: {
        findFirst: jest.fn(async ({ where }: any) => {
          const found = rows.find((r) => r.messageId === where.id);
          return found
            ? { id: found.messageId, chatId: 'c1', role: 'assistant', status: 'complete', content: 'Answer', metadata: null, createdAt: found.createdAt }
            : null;
        }),
        findMany: jest.fn(async () => [
          { chatId: 'c1', content: 'first question', createdAt: at(1) },
          { chatId: 'c1', content: 'second question', createdAt: at(5) },
        ]),
      },
      user: {
        findMany: jest.fn(async () => [
          { id: 'u1', displayName: null, providerDisplayName: 'Lucía Herrera' },
          { id: 'u2', displayName: 'saver@example.com', providerDisplayName: null },
        ]),
      },
      dataAgentAnswerFeedback: { findMany: jest.fn(async ({ where }: any) => matching(where)) },
      dataAgentAnswerReview: {
        findUnique: jest.fn(async ({ where }: any) => reviews.find((r) => r.messageId === where.messageId) ?? null),
        findMany: jest.fn(async () => reviews),
      },
      dataAgentVerifiedQuery: { findMany: jest.fn(async () => verifiedRows) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    service = new AnswersService(prisma, { isEnabled: async () => enabled } as any, new VerifiedQueryAnswersService(prisma), {
      getSettings: async () => ({ dataAgent: { diagnostics: { retentionDays } } }),
    } as any);
  });

  afterEach(() => jest.restoreAllMocks());

  const listQuery = (q: Record<string, unknown> = {}) => answersListQuerySchema.parse(q);
  const review = (messageId: string) => ({
    messageId,
    chatId: 'c1',
    ontologyId: ONTOLOGY,
    rootCause: 'other',
    expectedOutcome: null,
    expectedDatasets: [],
    expectedConcepts: [],
    correctedSql: null,
    correctedSqlCheckedAt: null,
    note: null,
    keepTraces: false,
    keepTracesSetAt: null,
    createdBy: null,
    updatedBy: null,
    createdAt: at(6),
    updatedAt: at(6),
  });
  const rating = (messageId: string, value: 'up' | 'down', over: Record<string, unknown> = {}) => ({
    messageId,
    userId: 'u1',
    rating: value,
    reason: null,
    comment: null,
    reviewRequested: false,
    reviewStatus: 'none',
    createdAt: at(7),
    updatedAt: at(7),
    user: { displayName: 'Ana', providerDisplayName: null },
    ...over,
  });

  describe('list', () => {
    it('gives each answer its question, follow-up, name, rating and verified state; what was not recorded is null', async () => {
      // Newest change first, so the first down is the newest one
      feedback = [rating('m2', 'up'), rating('m2', 'down', { reason: 'wrong_number' }), rating('m2', 'down', { reason: 'other' })];
      verifiedRows = [{ id: 'vq1', status: 'active', sourceMessageId: 'm1', createdByUserId: 'u2', createdAt: at(8) }];
      const page = await service.list(ONTOLOGY, 'caller', listQuery({ page: 2 }));
      expect(page).toMatchObject({ total: 120, page: 2, pageSize: 50, totalPages: 3 });
      expect(page.items[0]).toMatchObject({
        messageId: 'm2',
        question: 'second question',
        followUp: true,
        userName: 'Lucía Herrera',
        rating: 'down',
        reason: 'wrong_number',
        verified: null,
        tokens: null,
        model: null,
        models: [],
        durationMs: null,
        llmCalls: null,
      });
      expect(page.items[1]).toMatchObject({ messageId: 'm1', question: 'first question', followUp: false, verified: 'saved', verifiedQueryId: 'vq1' });
    });

    it('audits ids, filters and counts, without the question or a comment', async () => {
      feedback = [rating('m2', 'down', { comment: 'planted-comment' })];
      await service.list(ONTOLOGY, 'caller', listQuery({ verified: 'no', model: 'gpt-5.5', from: '2026-01-01T00:00:00Z' }));
      expect(prisma.auditEvent.create).toHaveBeenCalledWith({
        data: {
          actorUserId: 'caller',
          action: 'data_agent.answers_listed',
          targetType: 'ontology',
          targetId: ONTOLOGY,
          meta: {
            ontologyId: ONTOLOGY,
            filters: {
              from: '2026-01-01T00:00:00.000Z',
              to: null,
              outcome: null,
              mode: null,
              rating: null,
              signal: null,
              userId: null,
              verified: 'no',
              savable: null,
              model: 'gpt-5.5',
            },
            page: 1,
            pageSize: 50,
            count: 2,
            total: 120,
          },
        },
      });
    });

    it('still answers when the audit row cannot be written, and reads nothing more for an empty page', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      prisma.auditEvent.create.mockRejectedValue(new Error('down'));
      rows = [];
      await expect(service.list(ONTOLOGY, 'caller', listQuery())).resolves.toMatchObject({ items: [] });
      expect(prisma.dataChatMessage.findMany).not.toHaveBeenCalled();
    });

    it('404 for an unknown ontology', async () => {
      prisma.ontology.findUnique.mockResolvedValue(null);
      await expect(service.list(ONTOLOGY, 'caller', listQuery())).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.summary(ONTOLOGY, {})).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.getAnswer(ONTOLOGY, 'm1', ADMIN)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('summary', () => {
    it('counts rated as helpful plus not right, and writes no audit row', async () => {
      prisma.$queryRaw.mockResolvedValue([{ answers: 9, helpful: 4, notRight: 2, openReviews: 1, cannotAnswer: 3, toVerify: 2 }]);
      feedback = [rating('a', 'up'), rating('a', 'down', { reviewStatus: 'open' }), rating('b', 'up')];
      verifiedRows = [{ sourceMessageId: 'v' }];
      expect(await service.summary(ONTOLOGY, {})).toEqual({
        answers: 9,
        rated: 6,
        helpful: 4,
        notRight: 2,
        openReviews: 1,
        cannotAnswer: 3,
        toVerify: 2,
      });
      // `b` is helpful; `a` has a down, so it is not right and has an open review
      const values = prisma.$queryRaw.mock.calls[0][0].values;
      expect(values).toEqual(expect.arrayContaining([['b'], ['a'], ['v']]));
      expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    });

    it('is all zero without rows', async () => {
      prisma.$queryRaw.mockResolvedValue([]);
      expect(await service.summary(ONTOLOGY, {})).toEqual({
        answers: 0,
        rated: 0,
        helpful: 0,
        notRight: 0,
        openReviews: 0,
        cannotAnswer: 0,
        toVerify: 0,
      });
    });
  });

  describe('insights', () => {
    const answer = (messageId: string, over: Record<string, unknown> = {}) => ({
      messageId,
      userId: 'u1',
      createdAt: at(1),
      status: 'complete',
      hasError: false,
      cannotAnswer: null,
      evidenceDatasets: ['orders'],
      provider: null,
      model: null,
      durationMs: null,
      tokensTotal: null,
      usedVerifiedQuery: false,
      savable: true,
      ...over,
    });
    const model = (document: unknown) => prisma.ontology.findUnique.mockResolvedValue({ id: ONTOLOGY, semanticModel: { model: document } });

    beforeEach(() => {
      model({ semantic_model: [{ datasets: [{ name: 'orders', source: 'db.shop.orders' }, { name: 'stores' }] }] });
    });

    it('puts the ratings and the verified state on each answer, and writes no audit row', async () => {
      rows = [answer('saved'), answer('used', { usedVerifiedQuery: true }), answer('open'), answer('mixed'), answer('none')];
      feedback = [
        ...['saved', 'used', 'open'].map((id) => rating(id, 'up')),
        // Newest change first, of the same instant: the first is the one the list shows
        rating('mixed', 'down', { reason: 'wrong_number', reviewStatus: 'open', updatedAt: at(9) }),
        rating('mixed', 'down', { reason: 'other', updatedAt: at(9) }),
        rating('mixed', 'up', { updatedAt: at(8) }),
        rating('elsewhere', 'up'),
      ];
      verifiedRows = [
        { sql: 'SELECT 1 FROM shop.orders', sourceMessageId: 'saved' },
        { sql: 'SELECT 1 FROM shop.orders JOIN stores ON true', sourceMessageId: null },
      ];
      const { totals, reasons, datasets } = await service.insights(ONTOLOGY, {});
      expect(totals).toMatchObject({ answers: 5, rated: 4, helpful: 3, notRight: 1, openReviews: 1, toVerify: 1, verifiedQueries: 2 });
      expect(reasons[0]).toEqual({ reason: 'wrong_number', count: 1 });
      expect(datasets).toEqual([{ dataset: 'orders', answers: 5, rated: 4, helpful: 3, verifiedQueries: 2 }]);
      expect(prisma.dataAgentVerifiedQuery.findMany.mock.calls[0][0].where).toEqual({ ontologyId: ONTOLOGY, status: 'active' });
      expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    });

    it.each([[null], [{}], ['not a document'], [{ semantic_model: [{ datasets: [] }] }]])(
      'gives no verified queries per dataset when the model is %j',
      async (document) => {
        model(document);
        rows = [answer('a')];
        expect((await service.insights(ONTOLOGY, {})).datasets).toEqual([expect.objectContaining({ dataset: 'orders', verifiedQueries: null })]);
      },
    );

    it('reads at most the newest 50,000 answers and says when there are more', async () => {
      rows = Array.from({ length: INSIGHTS_MAX_ANSWERS + 1 }, (_, i) => answer(`m${i}`));
      const cut = await service.insights(ONTOLOGY, {});
      expect(cut).toMatchObject({ truncated: true, totals: { answers: INSIGHTS_MAX_ANSWERS } });
      expect(prisma.$queryRaw.mock.calls[0][0].values.at(-1)).toBe(INSIGHTS_MAX_ANSWERS + 1);
      rows.pop();
      expect(await service.insights(ONTOLOGY, {})).toMatchObject({ truncated: false, totals: { answers: INSIGHTS_MAX_ANSWERS } });
    });

    it('gives an empty period for a from in the future', async () => {
      rows = [];
      const from = new Date(Date.now() + 86_400_000);
      expect((await service.insights(ONTOLOGY, { from })).period).toEqual({ from: from.toISOString(), to: from.toISOString() });
    });

    it('allTime starts at the oldest answer read, without empty years, and is empty without answers', async () => {
      const now = Date.now();
      const old = new Date(now - 45 * 86_400_000);
      rows = [answer('new', { createdAt: new Date(now) }), answer('old', { createdAt: old })];
      const { period, weekly, totals } = await service.insights(ONTOLOGY, { allTime: true });
      expect(period.from).toBe(old.toISOString());
      expect(Date.parse(period.to)).toBeGreaterThanOrEqual(now);
      expect(totals.answers).toBe(2);
      expect([7, 8]).toContain(weekly.length);

      // Over the limit: the answer that is not read does not start the period
      rows = Array.from({ length: INSIGHTS_MAX_ANSWERS + 1 }, (_, i) => answer(`m${i}`, { createdAt: new Date(now - i * 1000) }));
      const cut = await service.insights(ONTOLOGY, { allTime: true });
      expect(cut).toMatchObject({ truncated: true, period: { from: rows[INSIGHTS_MAX_ANSWERS - 1].createdAt.toISOString() } });

      rows = [];
      const empty = await service.insights(ONTOLOGY, { allTime: true });
      expect(empty.period.from).toBe(empty.period.to);
      expect(empty.weekly).toEqual([]);
    });

    it('404 for an unknown ontology, before anything is read', async () => {
      prisma.ontology.findUnique.mockResolvedValue(null);
      await expect(service.insights(ONTOLOGY, {})).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('history window (ANS.4, #975)', () => {
    const DAY = 86_400_000;
    const NOW = new Date('2026-01-10T12:00:00Z');
    const CUTOFF = new Date('2026-01-03T12:00:00Z');
    const WINDOW = 'm.created_at >= ? OR';
    const inScope = (): Array<{ windowed: boolean; values: any[] }> => prisma.$queryRaw.mock.calls.map(([sql]: any) => ({ windowed: sqlText(sql).includes(WINDOW), values: sql.values }));

    beforeEach(() => {
      retentionDays = 7;
      prisma.dataChat = { findMany: jest.fn().mockResolvedValue([]) };
      jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
      reviews = [{ ...review('kept'), keepTraces: true }];
    });
    afterEach(() => jest.useRealTimers());

    it('limits the list, summary, Insights and both exports to the cutoff or a kept answer, and keeps the period asked for', async () => {
      const from = new Date('2026-01-01T00:00:00Z');
      const query = { from: from.toISOString() };
      const page = await service.list(ONTOLOGY, 'caller', listQuery(query));
      expect(page.historyFrom).toEqual(CUTOFF);
      await service.summary(ONTOLOGY, { from });
      await service.insights(ONTOLOGY, { from });
      await service.export(ONTOLOGY, 'caller', { from, format: 'csv' });
      await service.export(null, 'caller', { from, format: 'csv' });
      // List and count, summary, Insights, and the ids and one page of each export
      expect(inScope()).toHaveLength(8);
      for (const { windowed, values } of inScope()) {
        expect(windowed).toBe(true);
        expect(values).toEqual(expect.arrayContaining([CUTOFF, ['kept']]));
      }
      expect(inScope().filter(({ values }) => values.some((v: any) => v?.getTime?.() === from.getTime()))).toHaveLength(6);
      expect(prisma.dataAgentAnswerReview.findMany.mock.calls.map(([args]: any) => args.where)).toEqual([
        ...Array(4).fill({ ontologyId: ONTOLOGY, keepTraces: true, message: { createdAt: { lt: CUTOFF } } }),
        { keepTraces: true, message: { createdAt: { lt: CUTOFF } } },
      ]);
    });

    it('is absent with 0 and when the period starts inside it; historyFrom is null and no review is read', async () => {
      expect((await service.list(ONTOLOGY, 'caller', listQuery({ from: CUTOFF.toISOString() }))).historyFrom).toBeNull();
      await service.summary(ONTOLOGY, { from: new Date(CUTOFF.getTime() + DAY) });
      retentionDays = 0;
      expect((await service.list(ONTOLOGY, 'caller', listQuery())).historyFrom).toBeNull();
      await service.insights(ONTOLOGY, { from: new Date(0) });
      expect(inScope().every(({ windowed }) => !windowed)).toBe(true);
      expect(prisma.dataAgentAnswerReview.findMany).not.toHaveBeenCalled();
    });

    it('starts the period of Insights at the cutoff', async () => {
      rows = [];
      const { period, weekly } = await service.insights(ONTOLOGY, {});
      expect(period).toEqual({ from: CUTOFF.toISOString(), to: NOW.toISOString() });
      expect(weekly.map((w) => w.weekStart)).toEqual(['2025-12-29', '2026-01-05']);
    });

    it('404 ANSWER_OUTSIDE_HISTORY for an older answer, for an administrator and a reviewer, not audited', async () => {
      feedback = [rating('m2', 'up')];
      for (const caller of [ADMIN, DIAGNOSTICS_ONLY, REVIEWER]) {
        const error: any = await service.getAnswer(ONTOLOGY, 'm2', caller).catch((e) => e);
        expect(error).toBeInstanceOf(NotFoundException);
        expect(error.getResponse()).toEqual({ code: 'ANSWER_OUTSIDE_HISTORY', message: expect.any(String) });
      }
      // Its rows are not read and nobody is said to have opened it
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    });

    it('does not tell a reviewer without access that the answer is old', async () => {
      await expect(service.getAnswer(ONTOLOGY, 'm2', REVIEWER)).rejects.toBeInstanceOf(ForbiddenException);
      enabled = false;
      const error: any = await service.getAnswer(ONTOLOGY, 'm2', ADMIN).catch((e) => e);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(JSON.stringify(error.getResponse())).not.toContain('HISTORY');
    });

    it('opens an older answer that its review keeps, with the window on its conversation', async () => {
      reviews = [{ ...review('m2'), keepTraces: true }];
      expect((await service.getAnswer(ONTOLOGY, 'm2', REVIEWER)).summary.messageId).toBe('m2');
      expect(inScope()).toEqual([{ windowed: true, values: expect.arrayContaining([CUTOFF, ['m2'], 'c1']) }]);
      expect(prisma.dataAgentAnswerReview.findMany.mock.calls[0][0].where).toMatchObject({ chatId: 'c1', keepTraces: true });
    });
  });

  describe('getAnswer', () => {
    it('gives an administrator an answer without feedback, with the whole conversation, oldest first', async () => {
      const detail = await service.getAnswer(ONTOLOGY, 'm2', ADMIN);
      expect(detail.question).toBe('second question');
      expect(detail.conversation).toEqual([
        { messageId: 'm1', question: 'first question', outcome: 'answer', rating: null, current: false },
        { messageId: 'm2', question: 'second question', outcome: 'answer', rating: null, current: true },
      ]);
      expect(detail).toMatchObject({ feedback: [], review: null, verifiedQuery: null, canSaveVerified: { allowed: false, reason: 'no_sql' } });
      expect(prisma.auditEvent.create.mock.calls[0][0].data).toEqual({
        actorUserId: 'caller',
        action: 'data_agent.answer_viewed',
        targetType: 'data_chat_message',
        targetId: 'm2',
        meta: { ontologyId: ONTOLOGY, chatId: 'c1', messageId: 'm2' },
      });
    });

    it('returns the feedback with names, the disabled verified query and never an email as a name', async () => {
      feedback = [rating('m2', 'down', { comment: 'wrong', user: { displayName: 'ana@example.com', providerDisplayName: null } })];
      verifiedRows = [{ id: 'vq1', status: 'disabled', sourceMessageId: 'm2', createdByUserId: 'u2', createdAt: at(8) }];
      const detail = await service.getAnswer(ONTOLOGY, 'm2', ADMIN);
      expect(detail.feedback).toEqual([expect.objectContaining({ userName: null, comment: 'wrong' })]);
      expect(detail.summary).toMatchObject({ verified: null, verifiedQueryId: null });
      expect(detail.verifiedQuery).toEqual({ id: 'vq1', status: 'disabled', createdByUserId: 'u2', createdByUserName: null, createdAt: at(8) });
      expect(JSON.stringify(detail)).not.toContain('@example.com');
    });

    it('cannot be saved again while an active verified query was saved from it, and can once that one is disabled (#1062)', async () => {
      const toolCalls = [{ name: 'query_database', args: { sql: 'SELECT 1' } }];
      prisma.dataChatMessage.findFirst.mockImplementation(async ({ where }: any) => ({
        id: where.id, chatId: 'c1', role: 'assistant', status: 'complete', content: 'Answer', metadata: { toolCalls }, createdAt: at(5),
      }));
      const savable = { allowed: true, reason: null, sql: 'SELECT 1' };
      expect((await service.getAnswer(ONTOLOGY, 'm2', ADMIN)).canSaveVerified).toEqual(savable);

      verifiedRows = [{ id: 'vq1', status: 'active', sourceMessageId: 'm2', createdByUserId: 'u2', createdAt: at(8) }];
      const saved = await service.getAnswer(ONTOLOGY, 'm2', ADMIN);
      expect(saved.verifiedQuery).toMatchObject({ id: 'vq1', status: 'active' });
      expect(saved.canSaveVerified).toEqual({ allowed: false, reason: 'already_verified', sql: null });

      // A disabled one beside an active one: still saved. Disabled alone: to verify again
      verifiedRows = [{ ...verifiedRows[0], id: 'vq2', status: 'disabled', createdAt: at(9) }, verifiedRows[0]];
      expect((await service.getAnswer(ONTOLOGY, 'm2', ADMIN)).canSaveVerified.reason).toBe('already_verified');
      verifiedRows = [{ ...verifiedRows[1], status: 'disabled' }];
      const disabled = await service.getAnswer(ONTOLOGY, 'm2', ADMIN);
      expect(disabled.verifiedQuery).toMatchObject({ id: 'vq1', status: 'disabled' });
      expect(disabled.canSaveVerified).toEqual(savable);
    });

    it('gives a reviewer a rated or reviewed answer and only such answers in the conversation, with the switch off too', async () => {
      enabled = false;
      feedback = [rating('m2', 'up')];
      const detail = await service.getAnswer(ONTOLOGY, 'm2', REVIEWER);
      expect(detail.conversation.map((c) => c.messageId)).toEqual(['m2']);

      reviews = [review('m1')];
      expect((await service.getAnswer(ONTOLOGY, 'm2', REVIEWER)).conversation.map((c) => c.messageId)).toEqual(['m1', 'm2']);
      const reviewed = await service.getAnswer(ONTOLOGY, 'm1', REVIEWER);
      expect(reviewed.review).toMatchObject({ messageId: 'm1', rootCause: 'other' });
    });

    it('fullAccess says whether the caller read it as an administrator: not with the switch off, nor as a reviewer (#1040)', async () => {
      feedback = [rating('m2', 'up')];
      const access = async (caller: any) => (await service.getAnswer(ONTOLOGY, 'm2', caller)).fullAccess;
      expect([await access(ADMIN), await access(DIAGNOSTICS_ONLY), await access(REVIEWER)]).toEqual([true, true, false]);
      enabled = false;
      expect([await access(ADMIN), await access(REVIEWER)]).toEqual([false, false]);
    });

    it('leaves the technical record out of the message for a reviewer of another person’s answer (#1040)', async () => {
      feedback = [rating('m2', 'up')];
      rows[0] = row('m2', 5, { signals: [{ code: 'slow_call' }], provider: 'openai' });
      const metadata = { diagnostics: { context: { provider: 'openai' } }, activity: [{ type: 'llm_call' }], durationMs: 5, resolvedQuestion: null };
      const read = prisma.dataChatMessage.findFirst.getMockImplementation();
      prisma.dataChatMessage.findFirst.mockImplementation(async (args: any) => ({ ...(await read(args)), metadata }));
      const seenBy = async (caller: any) => (await service.getAnswer(ONTOLOGY, 'm2', caller)).message.metadata;

      expect(await seenBy(REVIEWER)).toEqual({ durationMs: 5, resolvedQuestion: null });
      expect(await seenBy(ADMIN)).toEqual(metadata);
      // The owner gets it with the chat already
      expect(await seenBy({ ...REVIEWER, id: 'u1' })).toEqual(metadata);
      enabled = false;
      expect(await seenBy(ADMIN)).toEqual({ durationMs: 5, resolvedQuestion: null });
      // The summary keeps what it is specified to have
      expect((await service.getAnswer(ONTOLOGY, 'm2', REVIEWER)).summary).toMatchObject({ signals: ['slow_call'], provider: 'openai' });
    });

    it('403 for a reviewer on an answer without feedback or a review, and no audit', async () => {
      await expect(service.getAnswer(ONTOLOGY, 'm2', REVIEWER)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    });

    it('403 without either permission, before anything is read', async () => {
      await expect(service.getAnswer(ONTOLOGY, 'm2', NOBODY)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.ontology.findUnique).not.toHaveBeenCalled();
    });

    it('with the switch off the administrator path is 404 and only the reviewer path remains', async () => {
      enabled = false;
      feedback = [rating('m2', 'up')];
      await expect(service.getAnswer(ONTOLOGY, 'm2', DIAGNOSTICS_ONLY)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.ontology.findUnique).not.toHaveBeenCalled();
      await expect(service.getAnswer(ONTOLOGY, 'm2', ADMIN)).resolves.toMatchObject({ summary: { messageId: 'm2' } });
      await expect(service.getAnswer(ONTOLOGY, 'm1', ADMIN)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('404 for a message the scoped read does not find', async () => {
      await expect(service.getAnswer(ONTOLOGY, 'nope', ADMIN)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.dataChatMessage.findFirst.mock.calls[0][0].where).toEqual({
        id: 'nope',
        role: 'assistant',
        status: { not: 'generating' },
        chat: { ontologyId: ONTOLOGY, benchmarkId: null },
      });
    });
  });
});
