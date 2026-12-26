import { Logger, NotFoundException } from '@nestjs/common';
import { AnswerUsageService, UNUSED_FIELDS_MAX } from '../answer-usage.service';
import { UsageGroupsReader } from '../usage-groups.reader';
import { UsageModelFactsReader } from '../usage-model-facts';

const page = { page: 1, pageSize: 50 };
const group = {
  patternKey: 'k', patternStatus: 'partial', answers: 2, people: 1, verified: 0, tokens: 30, tokensPerAnswer: 15, medianDurationMs: null,
  sqlFingerprints: 1, firstAskedAt: new Date(), lastAskedAt: new Date(), gaps: ['adapted_metric', 'no_model_metric'],
  pattern: { v: 1, metrics: ['revenue'], adaptedMetrics: [], groupBy: [], filters: [], time: null, datasets: ['orders'], relationships: ['order_bill_to'] },
};

function setup({ model, usedNames = [] as Array<{ name: string; role: string }>, usedRows = [] as unknown[], records = [] as unknown[] } = {} as any) {
  const prisma: any = {
    $queryRaw: jest.fn(async (sql: any) => {
      const text = sql.strings.join('?');
      if (text.includes('AS "total"')) return [{ total: 1 }];
      if (text.includes('AS "pattern"')) return [group];
      if (text.includes('AS "messageId"')) return ['m1', 'm2'].map((messageId) => ({ patternKey: 'k', messageId, userId: 'u', answeredAt: new Date(), sqlFingerprint: 'f' }));
      if (text.includes('SELECT DISTINCT e.name')) return usedNames;
      return usedRows;
    }),
    ontology: { findUnique: jest.fn().mockResolvedValue({ id: 'o', semanticModel: { id: 's', modelVersion: 1, model } }) },
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ model, modelVersion: 1, sources: [] }) },
    dataAgentAnswerFeedback: { findMany: jest.fn().mockResolvedValue([{ messageId: 'm2', rating: 'up' }]) },
    dataAgentAnswerReview: { findMany: jest.fn().mockResolvedValue([]) },
    dataAgentAnswerUsage: { count: jest.fn(async () => records.length), findMany: jest.fn() },
    dataChatMessage: {
      findMany: jest.fn(async ({ where, select }: any) => {
        if (where.metadata) return [];
        if (select.content) return [{ chatId: 'c', content: 'SECRET question', createdAt: new Date(0) }];
        return [{ id: 'm2', chatId: 'c', createdAt: new Date() }];
      }),
    },
    auditEvent: { create: jest.fn() },
  };
  const business = { conceptNames: jest.fn().mockResolvedValue(['Customer', 'Order']) };
  const settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: {} }) };
  return { prisma, business, service: new AnswerUsageService(prisma, settings as never, new UsageGroupsReader(prisma), business as never, new UsageModelFactsReader(prisma)) };
}

describe('AnswerUsageService', () => {
  let logged: jest.SpyInstance[];
  beforeEach(() => {
    logged = [jest.spyOn(Logger.prototype, 'log').mockImplementation(), jest.spyOn(Logger.prototype, 'warn').mockImplementation(), jest.spyOn(Logger.prototype, 'error').mockImplementation()];
  });
  afterEach(() => jest.restoreAllMocks());

  it('answers 404 for an unknown ontology', async () => {
    const { prisma, service } = setup();
    prisma.ontology.findUnique.mockResolvedValue(null);
    await expect(service.summary('o', {})).rejects.toThrow(NotFoundException);
  });

  it('lists a group with its ratings, label and latest stored answer, and audits and logs no text', async () => {
    const { prisma, service } = setup();
    const { items, total, totalPages } = await service.patterns('o', 'admin', { ...page, sort: 'tokens' });
    expect({ total, totalPages }).toEqual({ total: 1, totalPages: 1 });
    expect(items[0]).toMatchObject({ label: 'revenue', helpful: 1, notRight: 0, example: { messageId: 'm2', question: 'SECRET question' } });
    expect(items[0].gaps).toEqual(['no_model_metric', 'adapted_metric']);
    expect(items[0]).not.toHaveProperty('tokens');
    const audit = prisma.auditEvent.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      action: 'data_agent.question_groups_listed',
      meta: { ontologyId: 'o', filters: { from: null, to: null, status: null }, sort: 'tokens', page: 1, pageSize: 50, count: 1, total: 1 },
    });
    const written = JSON.stringify([audit, logged.map((l) => l.mock.calls)]);
    expect(written).not.toMatch(/SECRET|revenue/);
  });

  it('names the relationship when the model has several between the two datasets', async () => {
    const rel = (name: string) => ({ name, from: 'orders', to: 'customers', from_columns: [name], to_columns: ['id'] });
    const model = { semantic_model: [{ datasets: [{ name: 'orders' }, { name: 'customers' }], relationships: [rel('order_customer'), rel('order_bill_to')] }] };
    const { items } = await setup({ model }).service.patterns('o', 'admin', { ...page, sort: 'answers' });
    expect(items[0].label).toBe('revenue through order_bill_to');
  });

  it('a failed audit write does not fail the list', async () => {
    const { prisma, service } = setup();
    prisma.auditEvent.create.mockRejectedValue(new Error('down'));
    await expect(service.patterns('o', 'admin', { ...page, sort: 'answers' })).resolves.toMatchObject({ total: 1 });
  });

  describe('elements', () => {
    const model = {
      semantic_model: [{ datasets: [{ name: 'd', source: 'a.b.c', fields: Array.from({ length: UNUSED_FIELDS_MAX + 2 }, (_, i) => ({ name: `f${i}` })) }] }],
    };

    it('used: the role only when there is one', async () => {
      const rows = [{ name: 'd.f1', role: 'group_by', answers: 1, people: 1, lastUsedAt: new Date() }, { name: 'd.gone', role: '', answers: 1, people: 0, lastUsedAt: new Date() }];
      const { service } = setup({ model, usedNames: rows, usedRows: rows });
      const result = await service.elements('o', { ...page, kind: 'field', used: true });
      expect(result.items.map((i) => ['role' in i, i.role])).toEqual([[true, 'group_by'], [false, undefined]]);
      expect(result).toMatchObject({ total: 2, modelTotal: UNUSED_FIELDS_MAX + 2, usedInModel: 1, truncated: false });
    });

    it('unused fields are cut, the counts are not', async () => {
      const { service } = setup({ model, usedNames: [{ name: 'd.f1', role: 'group_by' }, { name: 'd.f1', role: 'filter' }] });
      const result = await service.elements('o', { ...page, kind: 'field', used: false });
      expect(result).toMatchObject({ total: UNUSED_FIELDS_MAX, modelTotal: UNUSED_FIELDS_MAX + 2, usedInModel: 1, truncated: true });
      expect(result.items.slice(0, 2)).toEqual([{ name: 'd.f0' }, { name: 'd.f10' }]);
    });

    it('counts fields whose use is not recorded apart, and never lists them as unused', async () => {
      const expression = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
      const fields = [{ name: 'price' }, { name: 'price_again', expression: expression('price') }, { name: 'margin', expression: expression('price - cost') }];
      const { service } = setup({ model: { semantic_model: [{ datasets: [{ name: 'd', fields }] }] } });
      const unused = { items: [{ name: 'd.price' }], total: 1, modelTotal: 1, usedInModel: 0, untracked: 2 };
      expect(await service.elements('o', { ...page, kind: 'field', used: false })).toMatchObject(unused);
      expect(await service.elements('o', { ...page, kind: 'dataset', used: false })).toMatchObject({ modelTotal: 1, untracked: 0 });
    });

    it('concepts come from the business ontology', async () => {
      const { service } = setup({ usedNames: [{ name: 'Order', role: '' }] });
      expect(await service.elements('o', { ...page, kind: 'concept', used: false })).toMatchObject({ items: [{ name: 'Customer' }], modelTotal: 2, usedInModel: 1 });
    });

    it('a model that cannot be read gives nulls and no unused names', async () => {
      const { business, service } = setup({ usedNames: [{ name: 'x', role: '' }] });
      const nothing = { items: [], total: 0, modelTotal: null, usedInModel: null, untracked: 0, truncated: false };
      expect(await service.elements('o', { ...page, kind: 'metric', used: false })).toMatchObject(nothing);
      business.conceptNames.mockRejectedValue(new Error('down'));
      expect(await service.elements('o', { ...page, kind: 'concept', used: false })).toMatchObject(nothing);
    });
  });

  it('exports in batches up to the limit, and audits before the file is read', async () => {
    const records = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, messageId: `m${i}`, answeredAt: new Date(1000 - i) }));
    const { prisma, service } = setup({ records });
    service.exportLimits = { maxRows: 3, batchRows: 2 };
    prisma.dataAgentAnswerUsage.findMany.mockResolvedValueOnce(records.slice(0, 2)).mockResolvedValueOnce(records.slice(2, 3));
    const file = await service.export('o', 'admin', { format: 'jsonl' });
    expect(file).toMatchObject({ filename: 'question-usage-ontology-o.jsonl', count: 3, truncated: true });
    expect(prisma.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      action: 'data_agent.usage_exported',
      meta: { ontologyId: 'o', format: 'jsonl', filters: { from: null, to: null }, count: 3, truncated: true },
    });
    let text = '';
    for await (const chunk of file.chunks) text += chunk;
    expect(text.trim().split('\n').map((l) => JSON.parse(l).message_id)).toEqual(['m0', 'm1', 'm2']);
    const second = prisma.dataAgentAnswerUsage.findMany.mock.calls[1][0];
    expect(second).toMatchObject({ take: 1, where: { answeredAt: { lte: records[1].answeredAt } } });
  });

  it('a file that breaks off says no more than that', async () => {
    const { prisma, service } = setup({ records: [1] });
    prisma.dataAgentAnswerUsage.findMany.mockRejectedValue(new Error('SECRET statement'));
    const file = await service.export('o', 'admin', { format: 'csv' });
    await file.chunks.next();
    await expect(file.chunks.next()).rejects.toThrow('The usage export failed');
    expect(JSON.stringify(logged.map((l) => l.mock.calls))).not.toContain('SECRET');
  });
});
