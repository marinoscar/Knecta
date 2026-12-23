import { Logger, NotFoundException } from '@nestjs/common';
import { ADMIN_DIAGNOSTICS_EXPORT_MAX, AdminDiagnosticsService } from './admin-diagnostics.service';
import { DiagnosticsService } from './diagnostics.service';

/**
 * DIAG.4 (#518): the administrator's list and export over a mocked database.
 * The bundles are built by the real DiagnosticsService.
 */
const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const PLANTED = ['planted-question', 'planted-answer', 'planted-sql', 'planted-value', 'planted-comment'];

const summaryRow = (over: Record<string, unknown> = {}) => ({
  messageId: 'm1',
  chatId: 'c1',
  userId: 'u1',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  status: 'complete',
  deepResearch: false,
  hasCannotAnswer: false,
  hasError: false,
  tier: 'simple',
  durationMs: 1200,
  llmCallCount: 3,
  traceCount: 2,
  budget: null,
  signals: null,
  ...over,
});

describe('AdminDiagnosticsService', () => {
  let prisma: any;
  let exportService: { assertEnabled: jest.Mock };
  let service: AdminDiagnosticsService;
  let feedback: any[];
  let selected: string[];
  let total: number;
  let rows: any[];
  let logged: unknown[][];

  const sqlText = (sql: any) => sql.strings.join('?');
  const statements = () => prisma.$queryRaw.mock.calls.map((c: any) => c[0]);
  const counts = () => statements().filter((s: any) => sqlText(s).includes('count(*)::int AS "total"'));

  const messageOf = (id: string) => ({
    id,
    chatId: 'c1',
    role: 'assistant',
    content: `planted-answer ${id}`,
    status: 'complete',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    metadata: {
      executedQueries: [{ id: 'q', sql: "SELECT 1 WHERE a = 'planted-sql'", dialect: 'postgresql' }],
    },
    chat: { id: 'c1', ontologyId: ONTOLOGY, ownerId: 'u1', benchmarkId: null },
  });

  beforeEach(() => {
    feedback = [];
    selected = ['m1', 'm2'];
    total = 2;
    rows = [summaryRow()];
    logged = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    prisma = {
      ontology: { findUnique: jest.fn().mockResolvedValue({ id: ONTOLOGY }) },
      $queryRaw: jest.fn(async (sql: any) => {
        if (sqlText(sql).includes('count(*)::int AS "total"')) return [{ total }];
        if (sqlText(sql).includes('AS "messageId"')) return rows;
        return selected.map((id) => ({ id }));
      }),
      dataAgentAnswerFeedback: { findMany: jest.fn(async () => feedback) },
      dataAgentAnswerReview: { findUnique: jest.fn(async () => null), findMany: jest.fn(async () => []) },
      dataChatMessage: {
        findFirst: jest.fn(async ({ where }: any) =>
          where.role === 'user' ? { id: 'q1', content: 'planted-question', createdAt: new Date(0) } : messageOf(where.id),
        ),
        findMany: jest.fn(async ({ where }: any) => where.id.in.map(messageOf)),
      },
      dataChat: {
        findUnique: jest.fn().mockResolvedValue({ id: 'c1', ontologyId: ONTOLOGY, ownerId: 'u1', benchmarkId: null }),
      },
      llmTrace: { findMany: jest.fn().mockResolvedValue([]) },
      ontologyFieldValue: { findMany: jest.fn().mockResolvedValue([{ value: 'planted-value' }]) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    exportService = { assertEnabled: jest.fn().mockResolvedValue(undefined) };
    service = new AdminDiagnosticsService(prisma, new DiagnosticsService(prisma), exportService as any);
  });

  afterEach(() => jest.restoreAllMocks());

  const listQuery = (over: Record<string, unknown> = {}) => ({ page: 1, pageSize: 50, ...over }) as any;
  const exportQuery = (over: Record<string, unknown> = {}) => ({ format: 'jsonl', level: 'shareable', ...over }) as any;
  const audit = () => prisma.auditEvent.create.mock.calls.map((c: any) => c[0].data);
  const read = async (chunks: AsyncIterable<string>) => {
    const out: string[] = [];
    for await (const chunk of chunks) out.push(chunk);
    return out;
  };

  describe('list', () => {
    it('maps a row to a summary of codes and numbers and returns the paging', async () => {
      total = 120;
      feedback = [{ messageId: 'm1', rating: 'up', reviewRequested: false }];
      rows = [summaryRow({ signals: [{ code: 'llm_retry', count: 2 }] })];
      const page = await service.list(ONTOLOGY, listQuery({ page: 2 }));

      expect(page).toEqual({
        total: 120,
        page: 2,
        pageSize: 50,
        totalPages: 3,
        items: [
          {
            messageId: 'm1',
            chatId: 'c1',
            userId: 'u1',
            createdAt: new Date('2026-01-01T00:00:00Z'),
            mode: 'standard',
            outcome: 'answer',
            status: 'complete',
            tier: 'simple',
            durationMs: 1200,
            llmCalls: 3,
            costUsd: null,
            rating: 'up',
            reviewRequested: false,
            signals: ['llm_retry'],
          },
        ],
      });
      // Page 2 of 50 is offset 50
      const list = statements().find((s: any) => sqlText(s).includes('AS "messageId"'));
      expect(list.values.slice(-2)).toEqual([50, 50]);
      expect(audit()).toEqual([]);
    });

    it.each([
      ['no feedback', [], null, false],
      ['up only', [['up', false]], 'up', false],
      ['down only', [['down', true]], 'down', true],
      ['up then down', [['up', false], ['down', false]], 'down', false],
      ['down then up', [['down', false], ['up', true]], 'down', true],
    ])('summarises the rating: %s', async (_name, given, rating, review) => {
      feedback = (given as Array<[string, boolean]>).map(([r, q]) => ({ messageId: 'm1', rating: r, reviewRequested: q }));
      const [item] = (await service.list(ONTOLOGY, listQuery())).items;
      expect(item.rating).toBe(rating);
      expect(item.reviewRequested).toBe(review);
    });

    it('asks only for rating and review requested of the listed messages, never a comment', async () => {
      await service.list(ONTOLOGY, listQuery());
      expect(prisma.dataAgentAnswerFeedback.findMany).toHaveBeenCalledWith({
        where: { messageId: { in: ['m1'] } },
        select: { messageId: true, rating: true, reviewRequested: true },
      });
    });

    it('keeps only known signal codes, once each, and drops every other stored text', async () => {
      rows = [
        summaryRow({
          signals: [
            { code: 'planted-question' },
            { code: 'guard_fired', name: 'planted-value' },
            null,
            'planted-sql',
            { code: 'guard_fired' },
          ],
          tier: 'planted sql here',
          durationMs: 'planted-answer',
          llmCallCount: 'planted-comment',
          traceCount: 0,
        }),
      ];
      const page = await service.list(ONTOLOGY, listQuery());
      expect(page.items[0]).toMatchObject({ signals: ['guard_fired'], tier: null, durationMs: null, llmCalls: null });
      const json = JSON.stringify(page);
      for (const planted of PLANTED) expect(json).not.toContain(planted);
      expect(Object.keys(page.items[0]).sort()).toEqual(
        ['chatId', 'costUsd', 'createdAt', 'durationMs', 'llmCalls', 'messageId', 'mode', 'outcome', 'rating', 'reviewRequested', 'signals', 'status', 'tier', 'userId'],
      );
    });

    it('counts the traces when no call count was stored', async () => {
      rows = [summaryRow({ llmCallCount: null, traceCount: 4 })];
      expect((await service.list(ONTOLOGY, listQuery())).items[0].llmCalls).toBe(4);
    });

    it('derives outcome, mode and cost from the row', async () => {
      rows = [
        summaryRow({ messageId: 'a', status: 'failed' }),
        summaryRow({ messageId: 'b', status: 'clarification_needed' }),
        summaryRow({ messageId: 'c', hasCannotAnswer: true, hasError: true }),
        summaryRow({ messageId: 'd', hasError: true }),
        summaryRow({ messageId: 'e', deepResearch: true, budget: { costUsd: 0.5, costKnown: true } }),
        summaryRow({ messageId: 'f', deepResearch: true, budget: { costUsd: 0.5, costKnown: false } }),
      ];
      const items = (await service.list(ONTOLOGY, listQuery())).items;
      expect(items.map((i) => i.outcome)).toEqual(['error', 'clarification', 'cannot_answer', 'error', 'answer', 'answer']);
      expect(items.map((i) => i.mode)).toEqual([...Array(4).fill('standard'), 'deep_research', 'deep_research']);
      expect(items.map((i) => i.costUsd)).toEqual([null, null, null, null, 0.5, null]);
    });

    it.each([
      ['down', { ontologyId: ONTOLOGY, rating: 'down' }, ['m1'], 'ANY('],
      ['up', { ontologyId: ONTOLOGY }, ['m2'], 'ANY('],
      ['none', { ontologyId: ONTOLOGY }, ['m1', 'm2'], 'ALL('],
    ])('rating=%s reads ids through Prisma and passes them as one bound array', async (rating, where, ids, operator) => {
      // m1 has an up and a down (so it is down), m2 only an up; the database filters rows for rating=down
      feedback = [
        { messageId: 'm1', rating: 'up' },
        { messageId: 'm1', rating: 'down' },
        { messageId: 'm2', rating: 'up' },
      ].filter((f) => rating !== 'down' || f.rating === 'down');
      rows = [];
      await service.list(ONTOLOGY, listQuery({ rating }));
      expect(prisma.dataAgentAnswerFeedback.findMany.mock.calls[0][0]).toEqual({
        where,
        select: { messageId: true, rating: true },
      });
      for (const sql of statements()) {
        expect(sqlText(sql)).toContain(operator);
        expect(sql.values).toContainEqual(ids);
      }
    });

    it('404 for an unknown ontology and when switched off; nothing is read', async () => {
      prisma.ontology.findUnique.mockResolvedValue(null);
      await expect(service.list(ONTOLOGY, listQuery())).rejects.toBeInstanceOf(NotFoundException);
      exportService.assertEnabled.mockRejectedValue(new NotFoundException());
      await expect(service.list(ONTOLOGY, listQuery())).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('export', () => {
    it('returns the figures and one JSON line per answer, in the selected order', async () => {
      const file = await service.export(ONTOLOGY, ADMIN, exportQuery());
      expect(file).toMatchObject({
        filename: `diagnostics-ontology-${ONTOLOGY}-shareable.jsonl`,
        contentType: 'application/x-ndjson; charset=utf-8',
        count: 2,
        total: 2,
        truncated: false,
      });
      const chunks = await read(file.chunks);
      expect(chunks).toHaveLength(2);
      expect(chunks.every((c) => c.endsWith('\n') && c.indexOf('\n') === c.length - 1)).toBe(true);
      expect(chunks.map((c) => JSON.parse(c).header.ids.messageId)).toEqual(['m1', 'm2']);
      expect(counts()).toHaveLength(0);
    });

    it('separates Markdown bundles with a rule, none before the first', async () => {
      const chunks = await read((await service.export(ONTOLOGY, ADMIN, exportQuery({ format: 'md' }))).chunks);
      expect(chunks[0].startsWith('# Data Agent diagnostics')).toBe(true);
      expect(chunks[1].startsWith('\n\n---\n\n# Data Agent diagnostics')).toBe(true);
    });

    it('is built as administrator and loads the sensitive values once, whatever the number of batches', async () => {
      selected = Array.from({ length: 45 }, (_, i) => `m${i}`);
      const chunks = await read((await service.export(ONTOLOGY, ADMIN, exportQuery())).chunks);
      expect(chunks).toHaveLength(45);
      expect(prisma.dataChatMessage.findMany.mock.calls.length).toBe(3);
      expect(prisma.ontologyFieldValue.findMany).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged)).toContain('as=administrator');
      // Every batch read is scoped to the ontology and to non-benchmark chats
      for (const [args] of prisma.dataChatMessage.findMany.mock.calls) {
        expect(args.where.chat).toEqual({ ontologyId: ONTOLOGY, benchmarkId: null });
        expect(args.where.role).toBe('assistant');
        expect(args.where.status).toEqual({ not: 'generating' });
      }
    });

    it.each([
      [ADMIN_DIAGNOSTICS_EXPORT_MAX, false, ADMIN_DIAGNOSTICS_EXPORT_MAX, 0],
      [ADMIN_DIAGNOSTICS_EXPORT_MAX + 1, true, 730, 1],
    ])('%d selected ids: truncated=%s, and the count query runs only when truncated', async (n, truncated, expectedTotal, queries) => {
      expect(ADMIN_DIAGNOSTICS_EXPORT_MAX).toBe(500);
      selected = Array.from({ length: n }, (_, i) => `m${i}`);
      total = 730;
      const file = await service.export(ONTOLOGY, ADMIN, exportQuery());
      expect(file).toMatchObject({ count: 500, truncated, total: expectedTotal });
      expect(counts()).toHaveLength(queries);
      // One more than the maximum is asked for, so that truncation is known without a count
      expect(statements()[0].values.slice(-1)).toEqual([501]);
      expect(audit()[0].meta).toMatchObject({ count: 500, truncated });
    });

    it('audits ids, codes and counts with every filter key present, before any bundle is built', async () => {
      await service.export(
        ONTOLOGY,
        ADMIN,
        exportQuery({ outcome: 'error', from: new Date('2026-01-01T00:00:00Z'), userId: ADMIN }),
      );
      expect(audit()).toEqual([
        {
          actorUserId: ADMIN,
          action: 'data_agent.diagnostics_exported',
          targetType: 'ontology',
          targetId: ONTOLOGY,
          meta: {
            scope: 'ontology',
            ontologyId: ONTOLOGY,
            level: 'shareable',
            format: 'jsonl',
            count: 2,
            truncated: false,
            filters: {
              from: '2026-01-01T00:00:00.000Z',
              to: null,
              outcome: 'error',
              mode: null,
              rating: null,
              signal: null,
              userId: ADMIN,
            },
          },
        },
      ]);
      expect(prisma.dataChatMessage.findMany).not.toHaveBeenCalled();
    });

    it('does not fail when the audit row cannot be written', async () => {
      prisma.auditEvent.create.mockRejectedValue(new Error('audit down'));
      const file = await service.export(ONTOLOGY, ADMIN, exportQuery());
      await expect(read(file.chunks)).resolves.toHaveLength(2);
    });

    it('logs ids and counts only', async () => {
      const file = await service.export(ONTOLOGY, ADMIN, exportQuery({ level: 'full' }));
      await read(file.chunks);
      const all = JSON.stringify([logged, audit()]);
      expect(all).toContain('Diagnostics export started');
      for (const planted of PLANTED) expect(all).not.toContain(planted);
    });

    it('an error while streaming is logged without its message and ends the body', async () => {
      prisma.dataChatMessage.findMany.mockRejectedValue(new TypeError('planted-value in the message'));
      const file = await service.export(ONTOLOGY, ADMIN, exportQuery());
      await expect(read(file.chunks)).rejects.toThrow(TypeError);
      expect(JSON.stringify(logged)).toContain('Diagnostics export failed');
      expect(JSON.stringify(logged)).not.toContain('planted-value in the message');
    });

    it('404 when switched off or the ontology is unknown; no audit row', async () => {
      prisma.ontology.findUnique.mockResolvedValue(null);
      await expect(service.export(ONTOLOGY, ADMIN, exportQuery())).rejects.toBeInstanceOf(NotFoundException);
      exportService.assertEnabled.mockRejectedValue(new NotFoundException());
      await expect(service.export(ONTOLOGY, ADMIN, exportQuery())).rejects.toBeInstanceOf(NotFoundException);
      expect(audit()).toEqual([]);
    });
  });

  describe('exportMessage', () => {
    it('looks the message up as an assistant message of a non-benchmark chat of the ontology', async () => {
      const file = await service.exportMessage(ONTOLOGY, 'm1', ADMIN, 'json', 'shareable');
      expect(prisma.dataChatMessage.findFirst.mock.calls[0][0].where).toEqual({
        id: 'm1',
        role: 'assistant',
        chat: { ontologyId: ONTOLOGY, benchmarkId: null },
      });
      expect(file.filename).toBe('diagnostics-m1-shareable.json');
      expect(JSON.parse(file.body).header.ids.messageId).toBe('m1');
      expect(audit()).toEqual([
        {
          actorUserId: ADMIN,
          action: 'data_agent.diagnostics_viewed',
          targetType: 'data_chat_message',
          targetId: 'm1',
          meta: { ontologyId: ONTOLOGY, messageId: 'm1', chatId: 'c1', level: 'shareable', format: 'json' },
        },
      ]);
    });

    it('renders Markdown', async () => {
      const file = await service.exportMessage(ONTOLOGY, 'm1', ADMIN, 'md', 'full');
      expect(file.filename).toBe('diagnostics-m1-full.md');
      expect(file.contentType).toBe('text/markdown; charset=utf-8');
      expect(file.body.startsWith('# Data Agent diagnostics: message m1')).toBe(true);
    });

    // The one query holds every condition, so another ontology, a benchmark chat and a user message all find nothing
    it('404 when the scoped lookup finds nothing; nothing else is read or audited', async () => {
      prisma.dataChatMessage.findFirst.mockResolvedValue(null);
      await expect(service.exportMessage(ONTOLOGY, 'other', ADMIN, 'json', 'full')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.llmTrace.findMany).not.toHaveBeenCalled();
      expect(audit()).toEqual([]);
    });

    it('404 when switched off', async () => {
      exportService.assertEnabled.mockRejectedValue(new NotFoundException());
      await expect(service.exportMessage(ONTOLOGY, 'm1', ADMIN, 'json', 'full')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.dataChatMessage.findFirst).not.toHaveBeenCalled();
    });

    it('does not fail when the audit row cannot be written', async () => {
      prisma.auditEvent.create.mockRejectedValue(new Error('audit down'));
      await expect(service.exportMessage(ONTOLOGY, 'm1', ADMIN, 'json', 'full')).resolves.toBeDefined();
    });
  });
});
