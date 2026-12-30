import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockSystemSettings } from './fixtures/test-data.factory';
import {
  createMockContributorUser,
  createMockViewerUser,
  createMockReaderUser,
  authHeader,
} from './helpers/auth-mock.helper';

/**
 * Answer feedback (DA4.18, #351):
 * - PUT/DELETE /api/data-agent/chats/:chatId/messages/:messageId/feedback (chat owner, data_agent:write)
 * - GET /api/ontologies/:id/answer-feedback and PATCH .../:feedbackId (ontologies:write)
 * - GET /api/data-agent/chats/:id adds the user's own `feedback` to each answer
 */
describe('Answer feedback (Integration)', () => {
  let context: TestContext;

  const ontologyId = '44444444-4444-4444-8444-444444444444';
  const chatId = '55555555-5555-4555-8555-555555555555';
  const messageId = '66666666-6666-4666-8666-666666666666';
  const userMessageId = '77777777-7777-4777-8777-777777777777';
  const feedbackId = '88888888-8888-4888-8888-888888888888';
  const feedbackUrl = `/api/data-agent/chats/${chatId}/messages/${messageId}/feedback`;
  const queueUrl = `/api/ontologies/${ontologyId}/answer-feedback`;

  const COMMENT = 'The revenue for ACME Corp is far too high';
  const QUESTION = 'Total revenue of ACME Corp in 2024';
  const SQL = "SELECT SUM(amount) FROM orders WHERE customer = 'ACME Corp'";

  const answerCreatedAt = new Date('2026-12-01T10:00:05Z');
  const assistantMessage = {
    id: messageId,
    chatId,
    role: 'assistant',
    content: 'Revenue was 12,000.',
    status: 'complete',
    metadata: {
      verificationReport: { status: 'passed', passed: true, checks: [] },
      evidence: {
        datasets: ['orders'],
        concepts: [],
        metrics: [],
        queries: [{ queryId: 'step-1', sql: SQL, engine: 'warehouse', rowCount: 1, truncated: false, executedAt: '' }],
        timeWindow: '2024',
        grain: null,
        checks: [],
      },
    },
    createdAt: answerCreatedAt,
  };

  let ownerChat: Record<string, unknown>;

  const feedbackRow = (overrides: Record<string, unknown> = {}) => ({
    id: feedbackId,
    messageId,
    chatId,
    ontologyId,
    userId: 'owner',
    rating: 'down',
    reason: 'wrong_number',
    comment: COMMENT,
    reviewRequested: true,
    reviewStatus: 'open',
    resolvedById: null,
    resolvedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  const queueRow = (overrides: Record<string, unknown> = {}) => ({
    ...feedbackRow(overrides),
    message: { id: messageId, status: 'complete', metadata: assistantMessage.metadata, createdAt: answerCreatedAt },
    user: { id: 'owner', displayName: 'Owner' },
    resolvedBy: null,
  });

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    context.prismaMock.auditEvent.create.mockResolvedValue({});
  });

  const server = () => context.app.getHttpServer();

  /** The chat belongs to `ownerId`; any other user gets null from the ownership query. */
  function mockChatOwnedBy(ownerId: string, extra: Record<string, unknown> = {}) {
    ownerChat = { id: chatId, ontologyId, ownerId, benchmarkId: null, ...extra };
    context.prismaMock.dataChat.findFirst.mockImplementation(async ({ where }: any) =>
      where.id === chatId && where.ownerId === ownerId ? ownerChat : null,
    );
    context.prismaMock.dataChatMessage.findFirst.mockImplementation(async ({ where }: any) =>
      where.id === messageId && where.chatId === chatId ? assistantMessage : null,
    );
  }

  function auditCalls(action: string) {
    return context.prismaMock.auditEvent.create.mock.calls
      .map((c: any) => c[0].data)
      .filter((d: any) => d.action === action);
  }

  describe('PUT /feedback', () => {
    const body = { rating: 'down', reason: 'wrong_number', comment: COMMENT, reviewRequested: true };

    it('requires authentication', async () => {
      await request(server()).put(feedbackUrl).send(body).expect(401);
    });

    it('lets the chat owner record feedback, opens a review and audits ids and the rating only', async () => {
      const owner = await createMockContributorUser(context);
      mockChatOwnedBy(owner.id);
      context.prismaMock.dataAgentAnswerFeedback.findUnique.mockResolvedValue(null);
      context.prismaMock.dataAgentAnswerFeedback.upsert.mockImplementation(async ({ create }: any) => ({
        ...feedbackRow(),
        ...create,
        id: feedbackId,
      }));

      const res = await request(server()).put(feedbackUrl).set(authHeader(owner.accessToken)).send(body).expect(200);

      expect(res.body.data).toMatchObject({
        id: feedbackId,
        messageId,
        chatId,
        ontologyId,
        rating: 'down',
        reason: 'wrong_number',
        comment: COMMENT,
        reviewRequested: true,
        reviewStatus: 'open',
      });
      const upsert = context.prismaMock.dataAgentAnswerFeedback.upsert.mock.calls[0][0];
      expect(upsert.where).toEqual({ messageId_userId: { messageId, userId: owner.id } });
      expect(upsert.create).toMatchObject({ messageId, chatId, ontologyId, userId: owner.id, reviewStatus: 'open' });

      const [audit] = auditCalls('data_agent.feedback_recorded');
      expect(audit).toMatchObject({ actorUserId: owner.id, targetId: feedbackId });
      expect(audit.meta).toEqual({ feedbackId, chatId, messageId, ontologyId, rating: 'down', reviewRequested: true });
      expect(JSON.stringify(audit.meta)).not.toContain('ACME');
    });

    it('stores no reason or comment for "up" and refuses them in the body', async () => {
      const owner = await createMockContributorUser(context);
      mockChatOwnedBy(owner.id);
      context.prismaMock.dataAgentAnswerFeedback.findUnique.mockResolvedValue(null);
      context.prismaMock.dataAgentAnswerFeedback.upsert.mockImplementation(async ({ create }: any) => ({ ...feedbackRow(), ...create }));

      await request(server()).put(feedbackUrl).set(authHeader(owner.accessToken)).send({ rating: 'up' }).expect(200);
      expect(context.prismaMock.dataAgentAnswerFeedback.upsert.mock.calls[0][0].create).toMatchObject({
        rating: 'up',
        reason: null,
        comment: null,
        reviewStatus: 'none',
      });

      await request(server())
        .put(feedbackUrl)
        .set(authHeader(owner.accessToken))
        .send({ rating: 'up', reason: 'other' })
        .expect(400);
    });

    it('validates the body: down needs a reason, the comment is at most 1,000 characters', async () => {
      const owner = await createMockContributorUser(context);
      mockChatOwnedBy(owner.id);
      const auth = authHeader(owner.accessToken);
      await request(server()).put(feedbackUrl).set(auth).send({ rating: 'down' }).expect(400);
      await request(server())
        .put(feedbackUrl)
        .set(auth)
        .send({ rating: 'down', reason: 'other', comment: 'x'.repeat(1001) })
        .expect(400);
      await request(server()).put(feedbackUrl).set(auth).send({ rating: 'meh' }).expect(400);
      expect(context.prismaMock.dataAgentAnswerFeedback.upsert).not.toHaveBeenCalled();
    });

    it("answers 404 on another user's chat and writes nothing", async () => {
      const other = await createMockContributorUser(context);
      mockChatOwnedBy('someone-else');
      await request(server()).put(feedbackUrl).set(authHeader(other.accessToken)).send(body).expect(404);
      expect(context.prismaMock.dataAgentAnswerFeedback.upsert).not.toHaveBeenCalled();
      expect(auditCalls('data_agent.feedback_recorded')).toHaveLength(0);
    });

    it('refuses benchmark trial chats with 409', async () => {
      const owner = await createMockContributorUser(context);
      mockChatOwnedBy(owner.id, { benchmarkId: '99999999-9999-4999-8999-999999999999' });
      const res = await request(server()).put(feedbackUrl).set(authHeader(owner.accessToken)).send(body).expect(409);
      expect(JSON.stringify(res.body)).toContain('BENCHMARK_CHAT_NO_FEEDBACK');
      expect(context.prismaMock.dataAgentAnswerFeedback.upsert).not.toHaveBeenCalled();
    });

    it('refuses a user message (400) and an answer still being written (409)', async () => {
      const owner = await createMockContributorUser(context);
      mockChatOwnedBy(owner.id);
      context.prismaMock.dataChatMessage.findFirst.mockResolvedValueOnce({ ...assistantMessage, role: 'user' });
      await request(server()).put(feedbackUrl).set(authHeader(owner.accessToken)).send(body).expect(400);
      context.prismaMock.dataChatMessage.findFirst.mockResolvedValueOnce({ ...assistantMessage, status: 'generating' });
      await request(server()).put(feedbackUrl).set(authHeader(owner.accessToken)).send(body).expect(409);
    });

    it('refuses a user without data_agent:write with 403', async () => {
      const reader = await createMockReaderUser(context);
      mockChatOwnedBy(reader.id);
      await request(server()).put(feedbackUrl).set(authHeader(reader.accessToken)).send(body).expect(403);
    });
  });

  describe('with dataAgent.feedback.enabled off (ANS.4, #975)', () => {
    beforeEach(() => {
      const settings: any = createMockSystemSettings();
      context.prismaMock.systemSettings.findUnique.mockResolvedValue({
        ...settings,
        value: { ...settings.value, dataAgent: { feedback: { enabled: false } } },
      });
    });

    it('PUT is 403 FEEDBACK_DISABLED and reads or writes nothing; DELETE works; features says so', async () => {
      const owner = await createMockContributorUser(context);
      mockChatOwnedBy(owner.id);
      const as = (req: request.Test) => req.set(authHeader(owner.accessToken));

      const refused = await as(request(server()).put(feedbackUrl)).send({ rating: 'up' }).expect(403);
      expect(refused.body.code).toBe('FEEDBACK_DISABLED');
      expect(context.prismaMock.dataChat.findFirst).not.toHaveBeenCalled();
      expect(context.prismaMock.dataAgentAnswerFeedback.upsert).not.toHaveBeenCalled();
      expect(auditCalls('data_agent.feedback_recorded')).toHaveLength(0);

      context.prismaMock.dataAgentAnswerFeedback.findUnique.mockResolvedValue({ id: feedbackId });
      context.prismaMock.dataAgentAnswerFeedback.delete.mockResolvedValue(feedbackRow());
      await as(request(server()).delete(feedbackUrl)).expect(204);

      const features = await as(request(server()).get('/api/data-agent/features')).expect(200);
      expect(features.body.data.feedback).toEqual({ enabled: false });
    });

    it('the chat still returns the own feedback and the review queue still lists it', async () => {
      const owner = await createMockContributorUser(context);
      context.prismaMock.dataChat.findFirst.mockResolvedValue({
        id: chatId,
        ontologyId,
        ownerId: owner.id,
        benchmarkId: null,
        ontology: { name: 'O', status: 'ready', dataAgentEnabled: true },
        messages: [assistantMessage],
      });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValueOnce([
        { messageId, rating: 'up', reason: null, comment: null, reviewRequested: false, reviewStatus: 'none', updatedAt: new Date() },
      ]);
      const chat = await request(server()).get(`/api/data-agent/chats/${chatId}`).set(authHeader(owner.accessToken)).expect(200);
      expect(chat.body.data.messages[0].feedback).toMatchObject({ rating: 'up' });

      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([queueRow()]);
      context.prismaMock.dataAgentAnswerFeedback.count.mockResolvedValue(1);
      const queue = await request(server()).get(queueUrl).set(authHeader(owner.accessToken)).expect(200);
      expect(queue.body.data.total).toBe(1);
    });
  });

  describe('DELETE /feedback', () => {
    it('removes the owner feedback and audits ids only', async () => {
      const owner = await createMockContributorUser(context);
      mockChatOwnedBy(owner.id);
      context.prismaMock.dataAgentAnswerFeedback.findUnique.mockResolvedValue({ id: feedbackId });
      context.prismaMock.dataAgentAnswerFeedback.delete.mockResolvedValue(feedbackRow());

      await request(server()).delete(feedbackUrl).set(authHeader(owner.accessToken)).expect(204);
      expect(context.prismaMock.dataAgentAnswerFeedback.delete).toHaveBeenCalledWith({ where: { id: feedbackId } });
      const [audit] = auditCalls('data_agent.feedback_removed');
      expect(audit.meta).toEqual({ feedbackId, chatId, messageId, ontologyId });
    });

    it('answers 404 when there is no feedback, and on another user\'s chat', async () => {
      const owner = await createMockContributorUser(context);
      mockChatOwnedBy(owner.id);
      context.prismaMock.dataAgentAnswerFeedback.findUnique.mockResolvedValue(null);
      await request(server()).delete(feedbackUrl).set(authHeader(owner.accessToken)).expect(404);

      mockChatOwnedBy('someone-else');
      await request(server()).delete(feedbackUrl).set(authHeader(owner.accessToken)).expect(404);
      expect(context.prismaMock.dataAgentAnswerFeedback.delete).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/data-agent/chats/:id (message.feedback)', () => {
    it("adds the user's own feedback to each answer and null where there is none", async () => {
      const owner = await createMockContributorUser(context);
      context.prismaMock.dataChat.findFirst.mockResolvedValue({
        id: chatId,
        name: 'Chat',
        ontologyId,
        ownerId: owner.id,
        benchmarkId: null,
        ontology: { name: 'O', status: 'ready', dataAgentEnabled: true },
        messages: [
          { id: userMessageId, chatId, role: 'user', content: QUESTION, status: 'complete', metadata: null, createdAt: new Date() },
          assistantMessage,
          { ...assistantMessage, id: '12121212-1212-4212-8212-121212121212' },
        ],
      });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([
        { messageId, rating: 'up', reason: null, comment: null, reviewRequested: false, reviewStatus: 'none', updatedAt: new Date() },
      ]);

      const res = await request(server()).get(`/api/data-agent/chats/${chatId}`).set(authHeader(owner.accessToken)).expect(200);
      const messages = res.body.data.messages;
      expect(messages[0]).not.toHaveProperty('feedback');
      expect(messages[1].feedback).toMatchObject({ rating: 'up', reason: null, reviewRequested: false, reviewStatus: 'none' });
      expect(messages[2].feedback).toBeNull();
      const where = context.prismaMock.dataAgentAnswerFeedback.findMany.mock.calls[0][0].where;
      expect(where.userId).toBe(owner.id);
      expect(where.messageId.in).not.toContain(userMessageId);
    });
  });

  describe('GET /api/ontologies/:id/answer-feedback (review queue)', () => {
    it('refuses a viewer (no ontologies:write) with 403', async () => {
      const viewer = await createMockViewerUser(context);
      await request(server()).get(queueUrl).set(authHeader(viewer.accessToken)).expect(403);
      expect(context.prismaMock.dataAgentAnswerFeedback.findMany).not.toHaveBeenCalled();
    });

    it('lists items with the question, the final SQL and an evidence summary, excluding benchmark chats', async () => {
      const reviewer = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([queueRow()]);
      context.prismaMock.dataAgentAnswerFeedback.count.mockResolvedValue(1);
      context.prismaMock.dataChatMessage.findMany.mockResolvedValue([
        { chatId, content: 'An earlier question', createdAt: new Date('2026-12-01T09:00:00Z') },
        { chatId, content: QUESTION, createdAt: new Date('2026-12-01T10:00:00Z') },
      ]);

      const res = await request(server())
        .get(`${queueUrl}?reviewStatus=open&rating=down&page=1&pageSize=10`)
        .set(authHeader(reviewer.accessToken))
        .expect(200);

      expect(res.body.data).toMatchObject({ total: 1, page: 1, pageSize: 10, totalPages: 1 });
      expect(res.body.data.items[0]).toMatchObject({
        id: feedbackId,
        question: QUESTION,
        sql: SQL,
        rating: 'down',
        reason: 'wrong_number',
        comment: COMMENT,
        reviewStatus: 'open',
        outcome: 'answer',
        evidenceSummary: { datasets: ['orders'], queryCount: 1, rowCount: 1, verification: 'passed', timeWindow: '2024' },
        user: { id: 'owner', displayName: 'Owner' },
      });
      const where = context.prismaMock.dataAgentAnswerFeedback.findMany.mock.calls[0][0].where;
      expect(where).toEqual({ ontologyId, chat: { benchmarkId: null }, reviewStatus: 'open', rating: 'down' });
    });

    it('shows the answer to a clarification reply with the question it completes (#1040)', async () => {
      const reviewer = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      const message = { id: messageId, status: 'complete', metadata: { resolvedQuestion: { isReply: true, rounds: 1 } }, createdAt: answerCreatedAt };
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([{ ...queueRow(), message }]);
      context.prismaMock.dataAgentAnswerFeedback.count.mockResolvedValue(1);
      const asked = new Date(answerCreatedAt.getTime() - 60_000);
      context.prismaMock.dataChatMessage.findMany.mockImplementation((async ({ where }: any) =>
        where.role === 'user'
          ? [{ chatId, content: QUESTION, createdAt: asked }, { chatId, content: 'ship date', createdAt: answerCreatedAt }]
          : [{ chatId, status: 'clarification_needed', createdAt: asked }, { chatId, status: 'complete', createdAt: answerCreatedAt }]) as any);
      const res = await request(server()).get(queueUrl).set(authHeader(reviewer.accessToken)).expect(200);
      expect(res.body.data.items[0].question).toBe(`${QUESTION}\n\nClarification: ship date`);
    });

    it('lists the rating of a stopped answer with outcome stopped (#817)', async () => {
      const reviewer = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([
        { ...queueRow(), message: { id: messageId, status: 'cancelled', metadata: { durationMs: 10 }, createdAt: answerCreatedAt } },
      ]);
      context.prismaMock.dataAgentAnswerFeedback.count.mockResolvedValue(1);
      context.prismaMock.dataChatMessage.findMany.mockResolvedValue([]);

      const res = await request(server()).get(queueUrl).set(authHeader(reviewer.accessToken)).expect(200);

      expect(res.body.data.items[0]).toMatchObject({ outcome: 'stopped', sql: null });
    });

    it('each item says whether its query can be saved as a verified query, and still shows it when not (#1017)', async () => {
      const reviewer = await createMockContributorUser(context);
      const ran = { ...assistantMessage.metadata, toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: SQL } }] };
      const no = (reason: string) => ({ allowed: false, reason, sql: null });
      const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
        [{ metadata: ran }, { allowed: true, reason: null, sql: SQL }],
        [{ metadata: { ...ran, verificationReport: { status: 'failed', passed: false, checks: [] } } }, no('verification_failed')],
        [{ metadata: { ...ran, crossSource: { queries: [] } } }, no('cross_connection')],
        [{ metadata: ran, status: 'cancelled' }, no('not_finished')],
        // A Deep research report: several queries in the evidence, only concept tools in the tool calls
        [{ metadata: { ...assistantMessage.metadata, mode: 'deep_research', toolCalls: [{ phase: 'research_scope', name: 'search_concepts', args: {} }] } }, no('no_sql')],
      ];
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue(
        cases.map(([message]) => ({ ...queueRow(), message: { id: messageId, status: 'complete', createdAt: answerCreatedAt, ...message } })),
      );
      context.prismaMock.dataAgentAnswerFeedback.count.mockResolvedValue(cases.length);
      context.prismaMock.dataChatMessage.findMany.mockResolvedValue([]);

      const res = await request(server()).get(queueUrl).set(authHeader(reviewer.accessToken)).expect(200);

      expect(res.body.data.items.map((i: any) => i.canSaveVerified)).toEqual(cases.map(([, expected]) => expected));
      expect(res.body.data.items.map((i: any) => i.sql)).toEqual(cases.map(() => SQL));
    });

    it('an item whose answer has an active verified query saved from it cannot be saved again (#1062)', async () => {
      const reviewer = await createMockContributorUser(context);
      const otherId = '12121212-1212-4212-8212-121212121212';
      const metadata = { ...assistantMessage.metadata, toolCalls: [{ phase: 'executor', name: 'query_database', args: { sql: SQL } }] };
      const row = (id: string) => ({ ...queueRow({ id: `f-${id}`, messageId: id }), message: { id, status: 'complete', metadata, createdAt: answerCreatedAt } });
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([row(messageId), row(otherId)]);
      context.prismaMock.dataAgentAnswerFeedback.count.mockResolvedValue(2);
      context.prismaMock.dataChatMessage.findMany.mockResolvedValue([]);
      // Only active ones are read; the other answer has none, or a disabled one
      context.prismaMock.dataAgentVerifiedQuery.findMany.mockResolvedValue([{ sourceMessageId: messageId }]);

      const res = await request(server()).get(queueUrl).set(authHeader(reviewer.accessToken)).expect(200);

      expect(res.body.data.items.map((i: any) => i.canSaveVerified)).toEqual([
        { allowed: false, reason: 'already_verified', sql: null },
        { allowed: true, reason: null, sql: SQL },
      ]);
      // The query is still shown
      expect(res.body.data.items.map((i: any) => i.sql)).toEqual([SQL, SQL]);
      expect(context.prismaMock.dataAgentVerifiedQuery.findMany.mock.calls[0][0]).toEqual({
        where: { sourceMessageId: { in: [messageId, otherId] }, status: 'active' },
        select: { sourceMessageId: true },
      });
    });

    it('each item carries the review of its answer and whether its traces were purged (#545)', async () => {
      const reviewer = await createMockContributorUser(context);
      const otherId = '12121212-1212-4212-8212-121212121212';
      const purged = { ...assistantMessage.metadata, diagnostics: { tracesPurgedAt: '2026-12-02T00:00:00.000Z' } };
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([
        queueRow(),
        { ...queueRow({ id: 'other', messageId: otherId }), message: { id: otherId, status: 'complete', metadata: purged, createdAt: answerCreatedAt } },
      ]);
      context.prismaMock.dataAgentAnswerFeedback.count.mockResolvedValue(2);
      context.prismaMock.dataChatMessage.findMany.mockResolvedValue([]);
      context.prismaMock.dataAgentAnswerReview.findMany.mockResolvedValue([
        {
          id: 'review-1', messageId, chatId, ontologyId, rootCause: 'wrong_join', expectedOutcome: null, expectedDatasets: ['orders'], expectedConcepts: [],
          correctedSql: null, correctedSqlCheckedAt: null, note: 'n', keepTraces: true, keepTracesSetAt: new Date(), createdBy: null,
          updatedBy: { id: 'u', displayName: 'Lucia Mora' }, createdAt: new Date(), updatedAt: new Date(),
        },
      ]);

      const res = await request(server()).get(queueUrl).set(authHeader(reviewer.accessToken)).expect(200);
      const [first, second] = res.body.data.items;
      expect(first).toMatchObject({ tracesPurged: false, review: { messageId, rootCause: 'wrong_join', keepTraces: true, updatedBy: { id: 'u', displayName: 'Lucia Mora' } } });
      expect(second).toMatchObject({ tracesPurged: true, review: null });
      expect(context.prismaMock.dataAgentAnswerReview.findMany.mock.calls[0][0].where).toEqual({ messageId: { in: [messageId, otherId] } });
    });

    it('accepts review_status as an alias and answers 404 for an unknown ontology', async () => {
      const reviewer = await createMockContributorUser(context);
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId });
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([]);
      context.prismaMock.dataAgentAnswerFeedback.count.mockResolvedValue(0);
      const res = await request(server()).get(`${queueUrl}?review_status=resolved`).set(authHeader(reviewer.accessToken)).expect(200);
      expect(res.body.data.items).toEqual([]);
      expect(context.prismaMock.dataAgentAnswerFeedback.findMany.mock.calls[0][0].where.reviewStatus).toBe('resolved');

      context.prismaMock.ontology.findUnique.mockResolvedValue(null);
      await request(server()).get(queueUrl).set(authHeader(reviewer.accessToken)).expect(404);
      await request(server()).get(`${queueUrl}?reviewStatus=bogus`).set(authHeader(reviewer.accessToken)).expect(400);
    });
  });

  describe('PATCH /api/ontologies/:id/answer-feedback/:feedbackId', () => {
    it('resolves an item, records who and when, and audits ids and statuses only', async () => {
      const reviewer = await createMockContributorUser(context);
      context.prismaMock.dataAgentAnswerFeedback.findFirst.mockResolvedValue({ id: feedbackId, chatId, messageId, reviewStatus: 'open' });
      context.prismaMock.dataAgentAnswerFeedback.update.mockImplementation(async ({ data }: any) => queueRow(data));
      context.prismaMock.dataChatMessage.findMany.mockResolvedValue([]);

      const res = await request(server())
        .patch(`${queueUrl}/${feedbackId}`)
        .set(authHeader(reviewer.accessToken))
        .send({ reviewStatus: 'resolved' })
        .expect(200);

      expect(res.body.data).toMatchObject({ id: feedbackId, reviewStatus: 'resolved', canSaveVerified: { allowed: false, reason: 'no_sql', sql: null } });
      const update = context.prismaMock.dataAgentAnswerFeedback.update.mock.calls[0][0];
      expect(update.data).toMatchObject({ reviewStatus: 'resolved', resolvedById: reviewer.id });
      expect(update.data.resolvedAt).toBeInstanceOf(Date);
      expect(context.prismaMock.dataAgentAnswerFeedback.findFirst.mock.calls[0][0].where).toEqual({
        id: feedbackId,
        ontologyId,
        chat: { benchmarkId: null },
      });
      const [audit] = auditCalls('data_agent.feedback_reviewed');
      expect(audit.meta).toEqual({ feedbackId, chatId, messageId, ontologyId, from: 'open', reviewStatus: 'resolved' });
      expect(JSON.stringify(audit.meta)).not.toContain('ACME');
    });

    it('answers 404 for feedback of another ontology, 400 for a bad status and 403 for a viewer', async () => {
      const reviewer = await createMockContributorUser(context);
      context.prismaMock.dataAgentAnswerFeedback.findFirst.mockResolvedValue(null);
      await request(server())
        .patch(`${queueUrl}/${feedbackId}`)
        .set(authHeader(reviewer.accessToken))
        .send({ reviewStatus: 'dismissed' })
        .expect(404);
      await request(server())
        .patch(`${queueUrl}/${feedbackId}`)
        .set(authHeader(reviewer.accessToken))
        .send({ reviewStatus: 'done' })
        .expect(400);

      const viewer = await createMockViewerUser(context);
      await request(server())
        .patch(`${queueUrl}/${feedbackId}`)
        .set(authHeader(viewer.accessToken))
        .send({ reviewStatus: 'dismissed' })
        .expect(403);
      expect(context.prismaMock.dataAgentAnswerFeedback.update).not.toHaveBeenCalled();
    });
  });
});
