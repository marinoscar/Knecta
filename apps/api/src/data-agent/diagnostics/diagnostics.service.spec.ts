import { Logger, NotFoundException } from '@nestjs/common';
import { DiagnosticsService, SENSITIVE_VALUES_HARD_CAP, literalsOfMessage } from './diagnostics.service';
import { isRedacted } from './bundle.types';
import { PLANTED, QUESTION, REVIEW, SENSITIVE, allTraces, standardMetadata } from './__fixtures__/bundle.fixtures';

const AT = new Date('2026-12-20T11:00:00.000Z');

function setup(options: { messages?: any[]; values?: string[] | Error; settings?: unknown; chat?: unknown; llm?: unknown } = {}) {
  const chat = options.chat === undefined ? { id: 'chat-1', ontologyId: 'onto-1', ownerId: 'user-1', benchmarkId: null } : options.chat;
  const assistant = {
    id: 'msg-1',
    chatId: 'chat-1',
    role: 'assistant',
    content: `Answer ${PLANTED.resultName}`,
    metadata: standardMetadata(),
    status: 'complete',
    createdAt: AT,
  };
  const user = { id: 'msg-0', chatId: 'chat-1', role: 'user', content: QUESTION, metadata: null, status: 'complete', createdAt: AT };
  const messages = options.messages ?? [assistant, user];
  const prisma = {
    dataChat: { findUnique: jest.fn().mockResolvedValue(chat) },
    dataChatMessage: {
      findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
        if (where.role === 'assistant') return messages.find((m) => m.id === where.id && m.role === 'assistant') ?? null;
        return user;
      }),
      findMany: jest.fn().mockResolvedValue(messages),
    },
    ontologyFieldValue: {
      findMany: jest.fn().mockImplementation(async () => {
        const values = options.values ?? SENSITIVE;
        if (values instanceof Error) throw values;
        return values.map((value) => ({ value }));
      }),
    },
    llmTrace: { findMany: jest.fn().mockResolvedValue(allTraces()) },
    dataAgentAnswerFeedback: { findMany: jest.fn().mockResolvedValue([]) },
    dataAgentAnswerReview: { findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
  };
  const settings = { getSettings: jest.fn().mockResolvedValue(options.settings ?? {}) };
  const service = new DiagnosticsService(prisma as any, settings as any, options.llm as any);
  return { service, prisma, settings };
}

const request = (level: 'full' | 'shareable') => ({ chatId: 'chat-1', messageId: 'msg-1', level, authorisedAs: 'chat_owner' as const });

describe('DiagnosticsService (#516)', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(JSON.stringify(args)));
    }
  });

  afterEach(() => {
    const all = logged.join('\n');
    for (const needle of [...Object.values(PLANTED), QUESTION, 'SELECT']) expect(all).not.toContain(needle);
    jest.restoreAllMocks();
  });

  it('builds a full bundle without reading the value index', async () => {
    const { service, prisma } = setup();
    const bundle = await service.getMessageBundle(request('full'));
    expect(bundle.header.level).toBe('full');
    expect(bundle.question.text).toBe(QUESTION);
    expect(prisma.ontologyFieldValue.findMany).not.toHaveBeenCalled();
    expect(prisma.dataChatMessage.findFirst.mock.calls[0][0].where).toEqual({ id: 'msg-1', chatId: 'chat-1', role: 'assistant' });
  });

  it('prices an answer as stated for the models of the provider that gave it, read once per download (#1390)', async () => {
    const traces = allTraces();
    const facts = [...new Set(traces.map((t: any) => t.model))].map((model) => ({ provider: (traces[0] as any).provider, model, contextWindow: null, prices: { inputPerMTok: 1_000_000, outputPerMTok: 0 } }));
    const llm = { modelFactsOfAnswer: jest.fn().mockResolvedValue(facts), modelFacts: jest.fn().mockResolvedValue(facts) };
    const answer = (id: string, answerModel?: unknown) => ({
      id, chatId: 'chat-1', role: 'assistant', content: '', metadata: { ...standardMetadata(), ...(answerModel ? { answerModel } : {}) }, status: 'complete', createdAt: AT,
    });
    const messages = [answer('m1', { id: 'model-1' }), answer('m2', { id: 'model-1' }), answer('m3')];
    const usd = async (more: object) => (await setup({ messages, ...more }).service.getChatBundles({ chatId: 'chat-1', level: 'full', authorisedAs: 'chat_owner' })).map((b) => (b.outcome as any).cost.usd);
    const before = await usd({});
    const stated = await usd({ llm });
    expect(stated[0]).toBeGreaterThan(before[0] + 1000);
    expect(stated).toEqual([stated[0], stated[0], stated[0]]);
    expect(llm.modelFactsOfAnswer.mock.calls).toEqual([['model-1']]);
    expect(llm.modelFacts).toHaveBeenCalledTimes(1);
    // A model that is gone, or facts that cannot be read, change nothing
    expect(await usd({ llm: { modelFactsOfAnswer: async () => [], modelFacts: async () => Promise.reject(new Error('x')) } })).toEqual(before);
  });

  it('redacts a shareable bundle with the values of the chat ontology', async () => {
    const { service, prisma } = setup();
    const bundle = await service.getMessageBundle(request('shareable'));
    expect(prisma.ontologyFieldValue.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ontologyId: 'onto-1' } }));
    expect(bundle.question.text).toBe('Total revenue per region for [value] and [value]');
    expect(JSON.stringify(bundle)).not.toContain(PLANTED.city);
    expect(logged.length).toBeGreaterThan(0);
  });

  it('names the fields of the semantic model in an error, and names none when the model cannot be read (#544)', async () => {
    const failed = { ...standardMetadata(), stepResults: [{ stepId: 1, error: 'SQL Error: column "AMOUNT" does not exist' }] };
    const messages = [{ id: 'msg-1', chatId: 'chat-1', role: 'assistant', content: '', metadata: failed, status: 'complete', createdAt: AT }];
    const read = setup({ messages });
    const findUnique = jest.fn().mockResolvedValue({
      semanticModel: { model: { semantic_model: [{ datasets: [{ name: 'orders', source: 'sales.orders', fields: [{ name: 'Amount' }] }] }] } },
    });
    (read.prisma as any).ontology = { findUnique };
    for (const level of ['full', 'shareable'] as const) {
      const b = await read.service.getMessageBundle(request(level));
      expect(b.steps[0].errorInfo).toEqual({ category: 'unknown_column', engineCode: null, identifiers: ['Amount'] });
    }
    expect(findUnique.mock.calls[0][0].where).toEqual({ id: 'onto-1' });

    const unreadable = setup({ messages });
    (unreadable.prisma as any).ontology = { findUnique: jest.fn().mockRejectedValue(new Error(PLANTED.city)) };
    const b = await unreadable.service.getMessageBundle(request('shareable'));
    expect(b.steps[0].errorInfo).toEqual({ category: 'unknown_column', engineCode: null, identifiers: [] });
  });

  it('carries the review of the message, for the owner and the administrator alike (#545)', async () => {
    const { service, prisma } = setup();
    prisma.dataAgentAnswerReview.findUnique.mockResolvedValue({ messageId: 'msg-1', ...REVIEW });
    for (const authorisedAs of ['chat_owner', 'administrator'] as const) {
      expect((await service.getMessageBundle({ ...request('full'), authorisedAs })).review!.note).toBe(PLANTED.reviewNote);
      const b = await service.getMessageBundle({ ...request('shareable'), authorisedAs });
      expect(b.review).toMatchObject({ rootCause: 'wrong_filter_or_date', note: { redacted: true, reason: 'omitted' } });
      expect(JSON.stringify(b)).not.toContain(PLANTED.reviewLiteral);
    }
    expect(prisma.dataAgentAnswerReview.findUnique.mock.calls[0][0]).toEqual({ where: { messageId: 'msg-1' } });
  });

  it('reads a reviewer\'s SQL in the dialect of its connection, and removes it when that cannot be told (#649)', async () => {
    const source = (key: string, dbType: string) => ({ key, connectionId: key, databaseName: null, connection: { name: key, dbType } });
    const datasets = ['erp', 'ops'].map((key) => ({
      name: `${key}_orders`,
      source: `${key}.public.orders`,
      custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: key } }) }],
    }));
    const share = async (sources: unknown[], correctedSql: string) => {
      const { service, prisma } = setup();
      (prisma as any).ontology = { findUnique: jest.fn().mockResolvedValue({ semanticModel: { model: { semantic_model: [{ datasets }] }, sources } }) };
      prisma.dataAgentAnswerReview.findUnique.mockResolvedValue({ messageId: 'msg-1', ...REVIEW, correctedSql });
      return (await service.getMessageBundle(request('shareable'))).review!.correctedSql;
    };
    const two = [source('erp', 'postgresql'), source('ops', 'snowflake')];
    const comment = `FROM public.orders // ${PLANTED.reviewLiteral}`;
    expect(await share([two[1]], `SELECT region ${comment}`)).toBe('SELECT region FROM public.orders');
    expect(await share(two, `SELECT region ${comment}`)).toEqual({ redacted: true, reason: 'unparseable' });
    expect(await share(two, 'SELECT "id" FROM ops.public.orders')).toBe('SELECT "id" FROM ops.public.orders');
  });

  it('pairs each message of an ontology export with its own review (#545)', async () => {
    const chat = { id: 'chat-1', ontologyId: 'onto-1', ownerId: 'user-1', benchmarkId: null };
    const answer = (id: string) => ({ id, chatId: 'chat-1', role: 'assistant', content: '', metadata: {}, status: 'complete', createdAt: AT, chat });
    const { service, prisma } = setup({ messages: [answer('m1'), answer('m2')] });
    prisma.dataAgentAnswerReview.findMany.mockResolvedValue([{ messageId: 'm2', ...REVIEW }]);
    const causes: unknown[] = [];
    for await (const b of service.streamOntologyBundles({ ontologyId: 'onto-1', messageIds: ['m1', 'm2'], level: 'full', authorisedAs: 'administrator' })) {
      causes.push([b.header.ids.messageId, b.review?.rootCause ?? null]);
    }
    expect(causes).toEqual([['m1', null], ['m2', 'wrong_filter_or_date']]);
    expect(prisma.dataAgentAnswerReview.findUnique).not.toHaveBeenCalled();
  });

  it('asks for one value more than the cap the settings allow', async () => {
    const { service, prisma } = setup({ settings: { dataAgent: { valueIndex: { maxFieldsPerOntology: 2, maxValuesPerField: 10 } } } });
    await service.getMessageBundle(request('shareable'));
    const { take } = prisma.ontologyFieldValue.findMany.mock.calls[0][0] as any;
    expect(take).toBeLessThanOrEqual(SENSITIVE_VALUES_HARD_CAP + 1);
    expect(take).toBe(21);
  });

  it.each([
    ['over the cap', { values: Array.from({ length: 21 }, (_, i) => `v${i}xx`), settings: { dataAgent: { valueIndex: { maxFieldsPerOntology: 2, maxValuesPerField: 10 } } } }],
    ['unreadable', { values: new Error(`boom ${PLANTED.city}`) }],
  ])('removes every free text when the value index is %s', async (_name, options) => {
    const { service } = setup(options);
    const bundle = await service.getMessageBundle(request('shareable'));
    expect(bundle.question.text).toEqual({ redacted: true, reason: 'sensitive_values_unavailable' });
    expect(logged.join()).toContain('free text will be removed');
  });

  it('keeps working with default settings when they cannot be read', async () => {
    const { service, settings } = setup();
    settings.getSettings.mockRejectedValue(new Error(PLANTED.city));
    const bundle = await service.getMessageBundle(request('shareable'));
    expect(isRedacted(bundle.question.text)).toBe(false);
  });

  it('answers 404 for an unknown chat, an unknown message or a user message', async () => {
    await expect(setup({ chat: null }).service.getMessageBundle(request('full'))).rejects.toThrow(NotFoundException);
    await expect(setup({ chat: null }).service.getChatBundles({ chatId: 'x', level: 'full', authorisedAs: 'administrator' })).rejects.toThrow(
      NotFoundException,
    );
    await expect(setup().service.getMessageBundle({ ...request('full'), messageId: 'msg-0' })).rejects.toThrow(NotFoundException);
  });

  it('lists finished assistant messages only, each with its question', async () => {
    const at = (s: number) => new Date(AT.getTime() + s * 1000);
    const msg = (id: string, role: string, status: string, s: number) => ({
      id,
      chatId: 'chat-1',
      role,
      status,
      content: `content of ${id}`,
      metadata: {},
      createdAt: at(s),
    });
    const messages = [
      msg('a1', 'assistant', 'complete', 0),
      msg('u1', 'user', 'complete', 0),
      msg('s1', 'system', 'complete', 1),
      msg('u2', 'user', 'complete', 2),
      msg('a2', 'assistant', 'failed', 3),
      msg('u3', 'user', 'complete', 4),
      msg('a3', 'assistant', 'generating', 5),
    ];
    const { service, prisma } = setup({ messages });
    const bundles = await service.getChatBundles({ chatId: 'chat-1', level: 'shareable', authorisedAs: 'administrator' });
    expect(bundles.map((b) => [b.header.ids.messageId, b.header.level])).toEqual([
      ['a1', 'shareable'],
      ['a2', 'shareable'],
    ]);
    expect(bundles[0].question.text).toBe('content of u1');
    expect(bundles[1].question.text).toBe('content of u2');
    expect(prisma.ontologyFieldValue.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('literalsOfMessage', () => {
  it('collects evidence, finding and repair literals, list items included, without the expression placeholder', () => {
    const found = literalsOfMessage({
      evidence: { filters: [{ value: "'Sonora', 'O''Higgins'" }, { value: '(expression)' }, { value: 5 }] },
      research: { report: { findings: [{ evidence: { filters: [{ value: 'Colima' }] } }] } },
      stepResults: [{ emptyResultProbe: { changes: [{ from: 'durango', to: 'Durango' }] } }],
    });
    expect(found).toEqual(expect.arrayContaining(['Sonora', "O'Higgins", 'Colima', 'durango', 'Durango']));
    expect(found).not.toContain('(expression)');
    expect(literalsOfMessage(null)).toEqual([]);
  });

  it('collects the dates the data covers, not the period asked for (#855)', () => {
    const found = literalsOfMessage({
      periodCoverage: { filters: [{ requested: { from: '2026-07-01', to: '2026-09-30' }, covered: { min: '2023-01-02', max: null } }] },
      stepResults: [{ emptyResultProbe: { ranges: [{ column: 'd', min: null, max: '2026-05-31' }] } }],
    });
    expect(found.sort()).toEqual(['2023-01-02', '2026-05-31']);
  });
});
