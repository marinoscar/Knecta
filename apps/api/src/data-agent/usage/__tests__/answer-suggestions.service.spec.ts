import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { VerifiedQueryAnswersService } from '../../../ontologies/verified-queries/verified-query-answers.service';
import { AnswerSuggestionsService } from '../answer-suggestions.service';
import { sqlFingerprint } from '../derive-usage';
import { UsageGroupsReader } from '../usage-groups.reader';
import { UsageModelFactsReader } from '../usage-model-facts';

const page = { page: 1, pageSize: 20 };
const KEY = 'a'.repeat(64);
const SQL = "SELECT sum(amount) FROM orders WHERE region = 'SECRET'";
const savable = { status: 'complete', metadata: { toolCalls: [{ name: 'query_database', args: { sql: SQL } }] } };
// One time for all rows: the ranking puts the newest first, before the pattern key
const ANSWERED_AT = new Date();
const row = (patternKey: string, messageId: string, over: object = {}) => ({
  patternKey, messageId, userId: 'u', answeredAt: ANSWERED_AT, sqlFingerprint: sqlFingerprint(SQL), verifiedQueryId: null, ...over,
});

/** `stored`: what `canSaveVerified` reads of each message that still exists. */
function setup({ rows = [row('k', 'm1'), row('k', 'm2')], stored = { m1: savable, m2: savable } as Record<string, any>, active = [] as unknown[], dismissed = [] as string[], status = 'ready' } = {}) {
  const prisma: any = {
    $queryRaw: jest.fn(async (sql: any) => {
      const text = (sql.strings ?? sql).join('?');
      if (text.includes('FOR SHARE')) return [{ status }];
      if (text.includes('AS "messageId"')) return rows;
      if (text.includes('AS "pattern"')) return [...new Set(rows.map((r) => r.patternKey))].map((patternKey) => ({ patternKey, pattern: { v: 1, metrics: ['revenue'], adaptedMetrics: [], groupBy: [], filters: [], time: null, datasets: ['orders'], relationships: [] } }));
      const asked: string[] = sql.values.find(Array.isArray);
      return asked.filter((id) => stored[id]).map((id) => ({ id, ...stored[id] }));
    }),
    $transaction: jest.fn((work: any) => work(prisma)),
    ontology: { findUnique: jest.fn().mockResolvedValue({ status }) },
    dataAgentAnswerFeedback: { findMany: jest.fn().mockResolvedValue([]) },
    dataAgentAnswerReview: { findMany: jest.fn().mockResolvedValue([]) },
    dataAgentAnswerUsage: { findFirst: jest.fn().mockResolvedValue({ id: 'r' }) },
    dataAgentVerifiedQuery: { findMany: jest.fn().mockResolvedValue(active) },
    dataAgentQuerySuggestionDismissal: {
      findMany: jest.fn().mockResolvedValue(dismissed.map((patternKey) => ({ patternKey, createdAt: new Date(0), dismissedBy: { displayName: 'sofia@example.test', providerDisplayName: null } }))),
      count: jest.fn().mockResolvedValue(dismissed.length),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    dataChatMessage: {
      findMany: jest.fn(async ({ where, select }: any) => {
        if (where.metadata) return [];
        if (select.content) return [{ chatId: 'c', content: 'SECRET question', createdAt: new Date(0) }];
        return where.id.in.map((id: string) => ({ id, chatId: 'c', createdAt: new Date() }));
      }),
    },
    auditEvent: { create: jest.fn() },
  };
  const settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: {} }) };
  const service = new AnswerSuggestionsService(prisma, settings as never, new UsageGroupsReader(prisma), new VerifiedQueryAnswersService(prisma), new UsageModelFactsReader(prisma));
  return { prisma, service };
}
const audits = (prisma: any) => prisma.auditEvent.create.mock.calls.map(([{ data }]: any) => data);

describe('AnswerSuggestionsService', () => {
  let logged: jest.SpyInstance[];
  beforeEach(() => {
    logged = (['log', 'warn'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation());
  });
  afterEach(() => jest.restoreAllMocks());

  it('gives a suggestion with its question, and audits and logs no text', async () => {
    const { prisma, service } = setup();
    const result = await service.list('o', 'admin', page);
    expect(result).toMatchObject({ total: 1, totalPages: 1 });
    expect(result.items[0]).toMatchObject({ label: 'revenue', answers: 2, sqlAgreement: { dominant: 2, total: 2 }, answer: { messageId: 'm1', question: 'SECRET question' } });
    expect(result.items[0]).not.toHaveProperty('openable');
    expect(JSON.stringify(result)).not.toContain('SELECT');
    expect(audits(prisma)).toEqual([expect.objectContaining({
      actorUserId: 'admin', action: 'data_agent.query_suggestions_listed', targetType: 'ontology', targetId: 'o',
      meta: { ontologyId: 'o', filters: { from: null, to: null }, page: 1, pageSize: 20, count: 1, total: 1 },
    })]);
    expect(JSON.stringify([audits(prisma), logged.map((l) => l.mock.calls)])).not.toMatch(/SECRET|revenue|SELECT/);
  });

  it('opens an older answer when the newest cannot be saved, and drops a group of which none can', async () => {
    const failed = { ...savable, metadata: { ...savable.metadata, verificationReport: { status: 'failed' } } };
    const { items } = await setup({ stored: { m1: failed, m2: savable } }).service.list('o', 'admin', page);
    expect(items.map((i) => i.answer.messageId)).toEqual(['m2']);
    // The only one that could be saved was deleted
    expect(await setup({ stored: { m1: failed } }).service.list('o', 'admin', page)).toMatchObject({ items: [], total: 0, totalPages: 0 });
  });

  it('reads the stored answers of candidates only', async () => {
    const { prisma, service } = setup({ rows: [row('k', 'm1'), row('k', 'm2'), row('once', 'm3')] });
    await service.list('o', 'admin', page);
    const read = prisma.$queryRaw.mock.calls.map(([sql]: any) => sql).filter((sql: any) => sql.strings.join('').includes('data_chat_messages'));
    expect(read.map((sql: any) => sql.values.find(Array.isArray))).toEqual([['m1']]);
  });

  it('a verified query with the same SQL, apart from its literals, covers the group', async () => {
    const same = { id: 'v', sourceMessageId: null, sql: "select SUM(amount)\nfrom orders where region = 'norte';" };
    const { prisma, service } = setup({ active: [same] });
    expect((await service.list('o', 'admin', page)).total).toBe(0);
    expect(prisma.dataAgentVerifiedQuery.findMany.mock.calls[0][0].where).toEqual({ ontologyId: 'o', status: 'active' });
    expect((await setup({ active: [{ ...same, sql: 'SELECT 1' }] }).service.list('o', 'admin', page)).total).toBe(1);
  });

  it('pages over the whole ranking', async () => {
    const rows = ['a', 'b', 'c'].flatMap((key) => [row(key, 'm1'), row(key, 'm2')]);
    const result = await setup({ rows }).service.list('o', 'admin', { page: 2, pageSize: 2 });
    expect(result).toMatchObject({ total: 3, totalPages: 2, items: [{ patternKey: 'c' }] });
  });

  it('lists the dismissed ones with a label and never an email', async () => {
    const { prisma, service } = setup({ dismissed: ['k', 'gone'] });
    const { items, total } = await service.dismissed('o', page);
    expect(total).toBe(2);
    expect(items).toEqual([
      { patternKey: 'k', label: 'revenue', dismissedBy: null, dismissedAt: new Date(0) },
      { patternKey: 'gone', label: null, dismissedBy: null, dismissedAt: new Date(0) },
    ]);
    expect(audits(prisma)).toEqual([]);
  });

  describe('dismissal', () => {
    it('audits a change only, with the ontology and the key', async () => {
      const { prisma, service } = setup();
      const table = prisma.dataAgentQuerySuggestionDismissal;
      await service.dismiss('o', KEY, 'admin');
      await service.restore('o', KEY, 'admin');
      expect(table.createMany).toHaveBeenCalledWith({ data: [{ ontologyId: 'o', patternKey: KEY, dismissedById: 'admin' }], skipDuplicates: true });
      expect(audits(prisma).map((a: any) => [a.action, a.meta])).toEqual([
        ['data_agent.query_suggestion_dismissed', { ontologyId: 'o', patternKey: KEY }],
        ['data_agent.query_suggestion_restored', { ontologyId: 'o', patternKey: KEY }],
      ]);
      table.createMany.mockResolvedValue({ count: 0 });
      table.deleteMany.mockResolvedValue({ count: 0 });
      await service.dismiss('o', KEY, 'admin');
      await service.restore('o', KEY, 'admin');
      expect(audits(prisma)).toHaveLength(2);
    });

    it('404 for a key no record has', async () => {
      const { prisma, service } = setup();
      prisma.dataAgentAnswerUsage.findFirst.mockResolvedValue(null);
      await expect(service.dismiss('o', KEY, 'admin')).rejects.toMatchObject({ response: { code: 'SUGGESTION_NOT_FOUND' } });
      expect(prisma.dataAgentQuerySuggestionDismissal.createMany).not.toHaveBeenCalled();
    });

    it('409 while the ontology is being deleted, 404 for an unknown one', async () => {
      const { prisma, service } = setup({ status: 'deleting' });
      await expect(service.dismiss('o', KEY, 'admin')).rejects.toThrow(ConflictException);
      await expect(service.restore('o', KEY, 'admin')).rejects.toThrow(ConflictException);
      expect(prisma.dataAgentQuerySuggestionDismissal.deleteMany).not.toHaveBeenCalled();
      prisma.ontology.findUnique.mockResolvedValue(null);
      for (const call of [service.restore('o', KEY, 'admin'), service.list('o', 'admin', page), service.dismissed('o', page)]) await expect(call).rejects.toThrow(NotFoundException);
    });
  });
});
