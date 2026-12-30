import request from 'supertest';
import { Logger } from '@nestjs/common';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { DiscoveryService } from '../src/discovery/discovery.service';

/**
 * Answer review (DIAG2.3, #545): GET, PUT and DELETE
 * /api/ontologies/:id/answer-reviews/:messageId (ontologies:write).
 */
describe('Answer review (Integration)', () => {
  let context: TestContext;
  let validateQuery: jest.SpyInstance;
  let executeQuery: jest.SpyInstance;
  let logged: string[];

  const ontologyId = '44444444-4444-4444-8444-444444444444';
  const chatId = '55555555-5555-4555-8555-555555555555';
  const messageId = '66666666-6666-4666-8666-666666666666';
  const reviewId = '88888888-8888-4888-8888-888888888888';
  const connectionId = '99999999-9999-4999-8999-999999999999';
  const url = `/api/ontologies/${ontologyId}/answer-reviews/${messageId}`;

  const NOTE = 'Beatriz Olmedo expected the net figure';
  const SQL = "SELECT SUM(net) FROM orders WHERE customer = 'ACME Corp'";
  const CHECKED = new Date('2026-12-01T00:00:00.000Z');

  const body = {
    rootCause: 'wrong_metric',
    expectedOutcome: 'answer',
    expectedDatasets: ['orders'],
    expectedConcepts: ['Customer'],
    correctedSql: SQL,
    note: NOTE,
    keepTraces: true,
  };

  /** The stored review (a one-row table), the answer and whether it has feedback. */
  let row: any;
  let message: any;
  let hasFeedback: boolean;
  let datasets: string[];

  const stored = (overrides: Record<string, unknown> = {}) => ({
    id: reviewId,
    messageId,
    chatId,
    ontologyId,
    rootCause: 'wrong_join',
    expectedOutcome: null,
    expectedDatasets: ['old_dataset'],
    expectedConcepts: ['Old Concept'],
    correctedSql: 'SELECT 1 FROM gone',
    correctedSqlCheckedAt: CHECKED,
    note: null,
    keepTraces: false,
    keepTracesSetById: null,
    keepTracesSetAt: null,
    createdById: 'first',
    updatedById: 'first',
    createdAt: CHECKED,
    updatedAt: CHECKED,
    ...overrides,
  });
  const withPeople = (r: any) =>
    r && {
      ...r,
      createdBy: { id: r.createdById, displayName: 'Lucia Mora', email: 'lucia@example.com' },
      updatedBy: { id: r.updatedById, displayName: null },
    };

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    const discovery = context.module.get(DiscoveryService);
    validateQuery = jest.spyOn(discovery, 'validateQuery');
    executeQuery = jest.spyOn(discovery, 'executeQuery');
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    row = null;
    hasFeedback = true;
    datasets = ['orders', 'customers'];
    message = { chatId, role: 'assistant', status: 'complete', chat: { benchmarkId: null } };
    validateQuery.mockReset().mockResolvedValue({ data: { ok: true }, timings: {} });
    executeQuery.mockReset();
    logged = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }

    const p = context.prismaMock;
    p.auditEvent.create.mockResolvedValue({});
    p.$queryRaw.mockResolvedValue([{ id: messageId }]);
    p.ontology.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === ontologyId
        ? {
            id: ontologyId,
            semanticModel: {
              sources: [{ key: 'db', connectionId, databaseName: 'db', connection: { name: 'Main', dbType: 'postgresql' } }],
              model: { semantic_model: [{ datasets: datasets.map((name) => ({ name, source: `db.public.${name}`, fields: [] })) }] },
            },
          }
        : null,
    );
    p.dataChatMessage.findFirst.mockImplementation(async ({ where }: any) =>
      where.id === messageId && where.chat.ontologyId === ontologyId ? message : null,
    );
    p.ontologyConcept.findMany.mockImplementation(async ({ where }: any) =>
      where.name.in.filter((n: string) => ['Customer', 'Order'].includes(n)).map((name: string) => ({ name })),
    );
    p.dataAgentAnswerFeedback.findFirst.mockImplementation(async () => (hasFeedback ? { id: 'fb' } : null));
    p.dataAgentAnswerReview.findUnique.mockImplementation(async () => row);
    p.dataAgentAnswerReview.findUniqueOrThrow.mockImplementation(async () => withPeople(row));
    p.dataAgentAnswerReview.findFirst.mockImplementation(async ({ where }: any) =>
      where.messageId === messageId && where.ontologyId === ontologyId ? withPeople(row) : null,
    );
    p.dataAgentAnswerReview.upsert.mockImplementation(async ({ create, update }: any) => {
      row = row ? { ...row, ...update } : { id: reviewId, createdAt: new Date(), updatedAt: new Date(), ...create };
      return row;
    });
    p.dataAgentAnswerReview.delete.mockImplementation(async () => {
      row = null;
    });
  });

  afterEach(() => {
    // Nothing a reviewer typed reaches a log line or an audit row, whatever the test did
    const audits = JSON.stringify(context.prismaMock.auditEvent.create.mock.calls);
    for (const text of [NOTE, 'ACME', 'SELECT', 'orders', 'Customer', 'BOOM']) {
      expect({ text, logged: logged.some((l) => l.includes(text)) }).toEqual({ text, logged: false });
      expect({ text, audited: audits.includes(text) }).toEqual({ text, audited: false });
    }
    // The full query never runs, and nothing writes a verified query
    expect(executeQuery).not.toHaveBeenCalled();
    expect(context.prismaMock.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
    expect(context.prismaMock.dataAgentVerifiedQuery.update).not.toHaveBeenCalled();
    jest.spyOn(Logger.prototype, 'log').mockRestore();
    for (const method of ['warn', 'error', 'debug', 'verbose'] as const) jest.spyOn(Logger.prototype, method).mockRestore();
  });

  const server = () => context.app.getHttpServer();
  const audits = () => context.prismaMock.auditEvent.create.mock.calls.map((c: any) => c[0].data).filter((d: any) => d.targetType === 'answer_review');
  const written = () => context.prismaMock.dataAgentAnswerReview.upsert;
  const ids = { reviewId, chatId, messageId, ontologyId };

  async function reviewer() {
    const user = await createMockContributorUser(context);
    const send = (method: 'get' | 'put' | 'delete', path = url) => request(server())[method](path).set(authHeader(user.accessToken));
    return { user, put: (b: object, path = url) => send('put', path).send(b), get: (path = url) => send('get', path), del: (path = url) => send('delete', path) };
  }

  describe('permissions', () => {
    it('401 without a token and 403 without ontologies:write, on every route', async () => {
      const viewer = await createMockViewerUser(context);
      row = stored();
      for (const method of ['get', 'put', 'delete'] as const) {
        await request(server())[method](url).send(method === 'put' ? body : undefined).expect(401);
        await request(server())[method](url).set(authHeader(viewer.accessToken)).send(method === 'put' ? body : undefined).expect(403);
      }
      expect(written()).not.toHaveBeenCalled();
      expect(context.prismaMock.dataAgentAnswerReview.delete).not.toHaveBeenCalled();
      expect(context.prismaMock.dataAgentAnswerReview.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('PUT', () => {
    it('creates the review, dry-runs the SQL and audits ids, codes and counts', async () => {
      const r = await reviewer();
      const res = await r.put(body).expect(200);
      expect(res.body.data).toEqual({
        messageId,
        chatId,
        ontologyId,
        ...body,
        correctedSqlCheckedAt: expect.any(String),
        keepTracesSetAt: expect.any(String),
        createdBy: { id: r.user.id, displayName: 'Lucia Mora' },
        updatedBy: { id: r.user.id, displayName: null },
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
      expect(validateQuery).toHaveBeenCalledWith(connectionId, SQL, 'db');
      expect(written().mock.calls[0][0]).toMatchObject({
        where: { messageId },
        create: { messageId, chatId, ontologyId, createdById: r.user.id, updatedById: r.user.id, keepTracesSetById: r.user.id },
      });
      expect(audits().map((a: any) => [a.action, a.actorUserId, a.targetId, a.meta])).toEqual([
        [
          'data_agent.answer_reviewed',
          r.user.id,
          reviewId,
          { ...ids, rootCause: 'wrong_metric', expectedOutcome: 'answer', expectedDatasets: 1, expectedConcepts: 1, hasCorrectedSql: true, hasNote: true, keepTraces: true },
        ],
        ['data_agent.traces_kept', r.user.id, reviewId, ids],
      ]);
    });

    it('locks the message before it writes', async () => {
      await (await reviewer()).put({ rootCause: 'other' }).expect(200);
      const lock = context.prismaMock.$queryRaw;
      // Picked by its text: the application's own timers send raw statements too (#1459)
      const at = lock.mock.calls.findIndex(([sql]: any[]) => String(sql.strings ?? sql).includes('FOR NO KEY UPDATE'));
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lock.mock.invocationCallOrder[at]).toBeLessThan(written().mock.invocationCallOrder[0]);
    });

    it('replaces in full: an absent optional field is cleared and the traces are no longer kept', async () => {
      row = stored({ note: NOTE, expectedOutcome: 'answer', keepTraces: true, keepTracesSetById: 'first', keepTracesSetAt: CHECKED });
      const r = await reviewer();
      const res = await r.put({ rootCause: 'data_problem' }).expect(200);
      expect(res.body.data).toMatchObject({
        rootCause: 'data_problem',
        expectedOutcome: null,
        expectedDatasets: [],
        expectedConcepts: [],
        correctedSql: null,
        correctedSqlCheckedAt: null,
        note: null,
        keepTraces: false,
        keepTracesSetAt: null,
        createdBy: { id: 'first' },
        updatedBy: { id: r.user.id },
      });
      expect(audits().map((a: any) => a.action)).toEqual(['data_agent.answer_reviewed', 'data_agent.traces_keep_removed']);
      expect(validateQuery).not.toHaveBeenCalled();
    });

    it('keeps who set "keep traces" and when, and audits it once, when another reviewer saves', async () => {
      row = stored({ keepTraces: true, keepTracesSetById: 'first', keepTracesSetAt: CHECKED });
      await (await reviewer()).put({ rootCause: 'other', keepTraces: true }).expect(200);
      expect(row).toMatchObject({ keepTracesSetById: 'first', keepTracesSetAt: CHECKED });
      expect(audits().map((a: any) => a.action)).toEqual(['data_agent.answer_reviewed']);
    });

    it('does not check again names and SQL that did not change, although they are no longer valid', async () => {
      row = stored();
      validateQuery.mockResolvedValue({ data: { ok: false, error: 'BOOM' }, timings: {} });
      const same = { expectedDatasets: ['old_dataset'], expectedConcepts: ['Old Concept'], correctedSql: 'SELECT 1 FROM gone' };
      const r = await reviewer();
      const res = await r.put({ rootCause: 'wrong_join', note: NOTE, ...same }).expect(200);
      expect(res.body.data).toMatchObject({ ...same, note: NOTE, correctedSqlCheckedAt: CHECKED.toISOString() });
      expect(validateQuery).not.toHaveBeenCalled();

      // A new name next to a stale one: only the new one is refused
      const bad = await r.put({ rootCause: 'wrong_join', ...same, expectedDatasets: ['old_dataset', 'ghost'] }).expect(422);
      expect(bad.body.details.problems).toEqual([{ field: 'expectedDatasets', code: 'UNKNOWN_DATASET', value: 'ghost' }]);
    });

    it('422 REVIEW_INVALID lists every problem and saves nothing', async () => {
      validateQuery.mockResolvedValue({ data: { ok: false, error: `BOOM near 'ACME Corp'` }, timings: {} });
      const res = await (await reviewer())
        .put({ ...body, expectedDatasets: ['orders', 'Orders'], expectedConcepts: ['Customer', 'Ghost'] })
        .expect(422);
      expect(res.body.code).toBe('REVIEW_INVALID');
      expect(res.body.details.problems).toEqual([
        { field: 'expectedDatasets', code: 'UNKNOWN_DATASET', value: 'Orders' },
        { field: 'expectedConcepts', code: 'UNKNOWN_CONCEPT', value: 'Ghost' },
        { field: 'correctedSql', code: 'SQL_CHECK_FAILED', message: `BOOM near 'ACME Corp'` },
      ]);
      expect(written()).not.toHaveBeenCalled();
      expect(audits()).toEqual([]);
    });

    it.each(["DELETE FROM orders WHERE customer = 'ACME'", 'SELECT 1; DROP TABLE orders', 'WITH x AS (DELETE FROM orders RETURNING *) SELECT * FROM x'])(
      'SQL_NOT_READ_ONLY before any connection: %s',
      async (correctedSql) => {
        const res = await (await reviewer()).put({ rootCause: 'wrong_sql', correctedSql }).expect(422);
        expect(res.body.details.problems).toEqual([{ field: 'correctedSql', code: 'SQL_NOT_READ_ONLY', message: expect.any(String) }]);
        expect(validateQuery).not.toHaveBeenCalled();
      },
    );

    it('SQL that reads a table that is no dataset is refused by name, before any connection (#736)', async () => {
      const res = await (await reviewer()).put({ rootCause: 'wrong_sql', correctedSql: 'SELECT s.pay FROM hr.salaries s' }).expect(422);
      expect(res.body.details.problems).toEqual([{ field: 'correctedSql', code: 'SQL_CHECK_FAILED', message: expect.stringContaining('hr.salaries') }]);
      expect(res.body.details.problems[0].message).not.toContain('SELECT s.pay');
      expect(validateQuery).not.toHaveBeenCalled();
      expect(written()).not.toHaveBeenCalled();
    });

    describe('a model with two connections (#648)', () => {
      beforeEach(() => {
        const source = (key: string, id: string) => ({ key, connectionId: id, databaseName: key, connection: { name: key, dbType: 'postgresql' } });
        context.prismaMock.ontology.findUnique.mockResolvedValue({
          id: ontologyId,
          semanticModel: {
            sources: [source('shop', connectionId), source('ops', ontologyId)],
            model: {
              semantic_model: [
                { datasets: [{ name: 'orders', source: 'shop.public.orders' }, { name: 'customers', source: 'ops.public.customers' }] },
              ],
            },
          },
        } as any);
      });

      it('SQL_CROSS_SOURCE for SQL that reads both, with no connection opened and no value in the message', async () => {
        const correctedSql = "SELECT 1 FROM public.orders o JOIN public.customers c ON c.id = o.customer_id WHERE c.name = 'ACME Corp'";
        const res = await (await reviewer()).put({ rootCause: 'wrong_sql', correctedSql }).expect(422);
        expect(res.body.details.problems).toEqual([{ field: 'correctedSql', code: 'SQL_CROSS_SOURCE', message: expect.any(String) }]);
        expect(res.body.details.problems[0].message).not.toContain('ACME');
        expect(validateQuery).not.toHaveBeenCalled();
      });

      it('dry-runs on the connection of the tables', async () => {
        await (await reviewer()).put({ rootCause: 'wrong_sql', correctedSql: 'SELECT 1 FROM public.customers' }).expect(200);
        expect(validateQuery).toHaveBeenCalledWith(ontologyId, 'SELECT 1 FROM public.customers', 'ops');
      });

      it('stores SQL whose connection cannot be told without a check time', async () => {
        const res = await (await reviewer()).put({ rootCause: 'wrong_sql', correctedSql: 'SELECT 1' }).expect(200);
        expect(res.body.data.correctedSqlCheckedAt).toBeNull();
        expect(validateQuery).not.toHaveBeenCalled();
      });
    });

    it('a warehouse that cannot be reached is SQL_CHECK_FAILED, not a pass', async () => {
      validateQuery.mockRejectedValue(new Error('BOOM connection refused'));
      const res = await (await reviewer()).put({ rootCause: 'wrong_sql', correctedSql: SQL }).expect(422);
      expect(res.body.details.problems[0]).toMatchObject({ code: 'SQL_CHECK_FAILED', message: 'The database did not judge the statement: the connection failed.' });
    });

    it('stores SQL the engine cannot dry-run without a check time', async () => {
      validateQuery.mockResolvedValue({ data: { ok: true, skipped: true }, timings: {} });
      const res = await (await reviewer()).put({ rootCause: 'wrong_sql', correctedSql: SQL }).expect(200);
      expect(res.body.data).toMatchObject({ correctedSql: SQL, correctedSqlCheckedAt: null });
    });

    it('removes repeated names, and treats blank SQL and a blank note as absent', async () => {
      const res = await (await reviewer())
        .put({ rootCause: 'other', expectedDatasets: ['orders', 'orders'], correctedSql: '  ', note: ' ' })
        .expect(200);
      expect(res.body.data).toMatchObject({ expectedDatasets: ['orders'], correctedSql: null, note: null });
    });

    it.each([
      ['no cause', {}],
      ['an unknown cause', { rootCause: 'bad_luck' }],
      ['an unknown outcome', { rootCause: 'other', expectedOutcome: 'error' }],
      ['21 datasets', { rootCause: 'other', expectedDatasets: Array.from({ length: 21 }, (_, i) => `d${i}`) }],
      ['21 concepts', { rootCause: 'other', expectedConcepts: Array.from({ length: 21 }, (_, i) => `c${i}`) }],
      ['an empty name', { rootCause: 'other', expectedDatasets: [''] }],
      ['SQL over 20,000 characters', { rootCause: 'other', correctedSql: `SELECT ${'1'.repeat(20_000)}` }],
      ['a note over 2,000 characters', { rootCause: 'other', note: 'x'.repeat(2_001) }],
      ['a null character', { rootCause: 'other', note: 'a\u0000b' }],
      ['an unknown field', { rootCause: 'other', verified: true }],
    ])('400 for %s', async (_name, invalid) => {
      await (await reviewer()).put(invalid).expect(400);
      expect(written()).not.toHaveBeenCalled();
    });

    it('404 for an unknown ontology, a message of another ontology, and an answer outside the review queue', async () => {
      const r = await reviewer();
      const other = '12121212-1212-4212-8212-121212121212';
      await r.put(body, `/api/ontologies/${other}/answer-reviews/${messageId}`).expect(404);
      await r.put(body, `/api/ontologies/${ontologyId}/answer-reviews/${other}`).expect(404);
      hasFeedback = false;
      const res = await r.put(body).expect(404);
      // The same answer as an unknown message, before any check or dry run
      expect(res.body.message).toBe('Message not found');
      expect(validateQuery).not.toHaveBeenCalled();
      expect(written()).not.toHaveBeenCalled();
    });

    it('an answer with a review stays reviewable after its owner removed the feedback', async () => {
      hasFeedback = false;
      row = stored();
      await (await reviewer()).put({ rootCause: 'other' }).expect(200);
    });

    it('409 for a benchmark chat and an unfinished answer, 400 for a user message', async () => {
      const r = await reviewer();
      message = { ...message, chat: { benchmarkId: 'b' } };
      expect((await r.put(body).expect(409)).body.code).toBe('BENCHMARK_CHAT_NO_REVIEW');
      message = { ...message, chat: { benchmarkId: null }, status: 'generating' };
      expect((await r.put(body).expect(409)).body.code).toBe('MESSAGE_NOT_FINISHED');
      message = { ...message, status: 'complete', role: 'user' };
      await r.put(body).expect(400);
      expect(written()).not.toHaveBeenCalled();
    });

    it('404 when the message is deleted while the SQL is checked', async () => {
      context.prismaMock.$queryRaw.mockResolvedValue([]);
      await (await reviewer()).put(body).expect(404);
      expect(written()).not.toHaveBeenCalled();
    });

    it('a failed audit write does not fail the request', async () => {
      context.prismaMock.auditEvent.create.mockRejectedValue(new Error('BOOM'));
      await (await reviewer()).put({ rootCause: 'other' }).expect(200);
    });
  });

  describe('GET and DELETE', () => {
    it('GET answers the review, and 404 when there is none; benchmark chats are excluded', async () => {
      const r = await reviewer();
      await r.get().expect(404);
      row = stored();
      const res = await r.get().expect(200);
      expect(res.body.data).toMatchObject({ messageId, rootCause: 'wrong_join' });
      expect(JSON.stringify(res.body)).not.toContain('lucia@example.com');
      expect(context.prismaMock.dataAgentAnswerReview.findFirst.mock.calls[0][0].where).toEqual({ messageId, ontologyId, chat: { benchmarkId: null } });
    });

    it('DELETE removes it and releases kept traces, each audited with ids; 404 when there is none', async () => {
      row = stored({ keepTraces: true });
      const r = await reviewer();
      await r.del().expect(204);
      expect(row).toBeNull();
      expect(audits().map((a: any) => [a.action, a.meta])).toEqual([
        ['data_agent.answer_review_removed', { ...ids, rootCause: 'wrong_join' }],
        ['data_agent.traces_keep_removed', ids],
      ]);
      await r.del().expect(404);
    });
  });

  describe('where a review never appears', () => {
    const chatRow = (extra: object) => ({
      id: chatId,
      name: 'Chat',
      ontologyId,
      benchmarkId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ontology: { name: 'O', status: 'ready', dataAgentEnabled: true },
      messages: [{ id: messageId, chatId, role: 'assistant', content: 'x', status: 'complete', metadata: {}, createdAt: new Date() }],
      ...extra,
    });

    it('GET /api/data-agent/chats/:id does not read or carry it', async () => {
      const r = await reviewer();
      row = stored({ note: NOTE });
      context.prismaMock.dataChat.findFirst.mockResolvedValue(chatRow({ ownerId: r.user.id }));
      context.prismaMock.dataAgentAnswerFeedback.findMany.mockResolvedValue([]);
      const res = await r.get(`/api/data-agent/chats/${chatId}`).expect(200);
      expect(res.body.data.messages[0]).not.toHaveProperty('review');
      expect(JSON.stringify(context.prismaMock.dataChat.findFirst.mock.calls)).not.toMatch(/answerReview/i);
      expect(context.prismaMock.dataAgentAnswerReview.findMany).not.toHaveBeenCalled();
      expect(context.prismaMock.dataAgentAnswerReview.findUnique).not.toHaveBeenCalled();
    });

    it('a shared chat does not read or carry it', async () => {
      row = stored({ note: NOTE });
      context.prismaMock.dataChatShare.findFirst.mockResolvedValue({
        id: 's', chatId, isActive: true, expiresAt: null, createdAt: new Date(),
        chat: { ontologyId, owner: { id: 'owner', isActive: true, userRoles: [{ role: { name: 'admin' } }] } },
      });
      context.prismaMock.systemSettings.findUnique.mockResolvedValue({ value: { access: { publicChatLinks: { enabled: true } } } });
      context.prismaMock.dataChat.findUnique.mockResolvedValue(
        chatRow({
          // Even a row that carried the relation would not get it into the response
          messages: [{ role: 'assistant', content: 'x', status: 'complete', metadata: {}, createdAt: new Date(), llmTraces: [], answerReview: row }],
        }),
      );
      context.prismaMock.dataChatShare.update.mockResolvedValue({});
      const res = await request(server()).get('/api/data-agent/share/tok').expect(200);
      expect(res.body.data.messages).toHaveLength(1);
      expect(JSON.stringify(res.body)).not.toMatch(/review/i);
      expect(JSON.stringify(context.prismaMock.dataChat.findUnique.mock.calls)).not.toMatch(/answerReview/i);
      expect(context.prismaMock.dataAgentAnswerReview.findMany).not.toHaveBeenCalled();
    });
  });
});
