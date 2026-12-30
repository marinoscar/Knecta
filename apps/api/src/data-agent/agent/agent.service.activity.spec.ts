/**
 * DA5.1 (#471): activity events of a Standard answer at the agent service:
 * grounding activity, metadata.activity, the activity switch, the model call
 * time limit (message_error naming the step and the limit), and benchmark
 * trials storing no activity.
 */
import { HumanMessage } from '@langchain/core/messages';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { DataAgentAgentService } from './agent.service';
import { StubChatModel } from './utils/__tests__/stub-chat-model';
import { createMockPrismaService } from '../../../test/mocks/prisma.mock';
import type { ContextPack } from '../../ontologies/grounding/grounding.types';

jest.mock('./graph', () => ({ buildDataAgentGraph: jest.fn() }));
import { buildDataAgentGraph } from './graph';
import { testAnswerModel } from '../../../test/helpers/answer-model';

const CHAT = {
  id: 'chat-1',
  name: 'Chat',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  benchmarkId: null as string | null,
  ontology: {
    id: 'ont-1',
    name: 'Ontology',
    status: 'ready',
    semanticModelId: 'model-1',
    semanticModel: { id: 'model-1', sources: [{ key: 'main', connectionId: 'conn-1', databaseName: null, connection: { name: 'Main', dbType: 'postgresql' } }] },
  },
};

function pack(): ContextPack {
  const ds = (name: string) => ({
    name,
    source: `public.${name}`,
    description: name,
    yaml: `name: ${name}\nfields:\n  - name: id\n`,
    role: 'candidate',
    matchedFields: [],
    score: 1,
    reasons: ['retrieved'],
    trimmed: false,
  });
  return {
    ontologyId: 'ont-1',
    datasets: ['orders', 'customers', 'products', 'regions', 'stores', 'returns'].map(ds),
    joins: { status: 'ok', tree: null },
    relationships: [{ relationshipName: 'orders_customer' }, { relationshipName: 'orders_product' }],
    metrics: [],
    modelContext: null,
    model: null,
    graphVersion: 1,
    valueMatches: [],
    verifiedExamples: [{ id: 'vq-1' }],
    preferences: [],
    timings: { embeddingMs: 1, retrievalMs: 1, resolveMs: 1, yamlFetchMs: 1, totalMs: 4 },
    retrieval: [],
    retrievalMode: 'datasets',
    trimming: { applied: false, budgetTokens: 30000, estimatedTokensBefore: 1, estimatedTokensAfter: 1, trimmedDatasets: [] },
    ontologyDatasetCount: 6,
    warnings: [],
  } as unknown as ContextPack;
}

const ANSWER_STATE = {
  plan: { complexity: 'simple', steps: [] },
  explainerOutput: {
    narrative: 'Texas leads.',
    dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: 1 },
    caveats: [],
    charts: [],
  },
  toolCalls: [],
  tokensUsed: { prompt: 1, completion: 1, total: 2 },
};

/** A runnable that never replies (until aborted). */
const silent = {
  invoke: (_m: unknown, options?: { signal?: AbortSignal }) =>
    new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('AbortError')))),
};

function build(dataAgent: Record<string, unknown> = {}, chat = CHAT) {
  const prisma = createMockPrismaService();
  prisma.dataChat.findFirst.mockResolvedValue(chat as any);
  prisma.dataChatMessage.findMany.mockResolvedValue([] as any);
  const llm = {
    getPhaseModels: jest.fn(async () => ({ models: { default: {} }, info: { default: { model: 'm', reasoningEffort: null } } })),
    getDefaultProvider: jest.fn().mockReturnValue('openai'),
    modelFacts: jest.fn().mockResolvedValue([]),
    resolveModelName: jest.fn().mockResolvedValue('m'),
    getMaxRetries: jest.fn().mockReturnValue(1),
  };
  const dataAgentService = {
    updateAssistantMessage: jest.fn().mockResolvedValue(undefined),
    getEffectivePreferences: jest.fn().mockResolvedValue([]),
    persistTraces: jest.fn().mockResolvedValue(undefined),
  };
  const settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent }) };
  const service = new DataAgentAgentService(
    prisma as any,
    llm as any,
    { buildContextPack: jest.fn(async () => pack()) } as any,
    { getTopology: jest.fn(), resolve: jest.fn() } as any,
    { listDatasets: jest.fn().mockResolvedValue([]), getDatasetsByNames: jest.fn().mockResolvedValue([]) } as any,
    {} as any,
    {} as any,
    dataAgentService as any,
    settings as any,
  );
  return { service, llm, dataAgentService };
}

/** The graph: one traced router call (streamed or silent), then the answer. */
function graphWith(runnable: { invoke: (...args: any[]) => Promise<unknown> }) {
  (buildDataAgentGraph as jest.Mock).mockImplementation((deps: any) => ({
    invoke: jest.fn(async () => {
      await deps.tracer.traceStructuredStream({ phase: 'router', purpose: 'route', structuredOutput: true }, [new HumanMessage('q')], runnable);
      return ANSWER_STATE;
    }),
  }));
}

const answering = { invoke: async () => ({ parsed: { route: 'simple' }, raw: { content: '{"route":"simple"}' } }) };

describe('DataAgentAgentService activity (DA5.1)', () => {
  afterEach(() => jest.clearAllMocks());

  it('emits grounding activity before the model calls and stores metadata.activity on the answer', async () => {
    graphWith(answering);
    const { service, dataAgentService, llm } = build();
    const events: any[] = [];
    await service.executeAgent('chat-1', 'msg-1', 'Revenue by state', 'user-1', (e) => events.push(e), testAnswerModel());

    const activity = events.filter((e) => e.type === 'activity');
    expect(activity.map((e) => e.kind)).toEqual(['context_read', 'datasets_found', 'joins_resolved', 'examples_matched', 'llm_sent']);
    expect(activity[0]).toMatchObject({ phase: 'grounding', detail: { followUp: false } });
    expect(activity[1].detail).toEqual({ count: 6, names: ['orders', 'customers', 'products', 'regions'], more: 2 });
    expect(activity[2].detail).toEqual({ count: 2 });
    expect(activity[3].detail).toEqual({ count: 1 });
    for (const e of activity) expect(e.atMs).toBeGreaterThanOrEqual(0);

    const metadata = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2] as any;
    expect(metadata.activity).toEqual(activity);
    // The clients get the time limit and no client retries; the tracer retries visibly
    expect(llm.getPhaseModels).toHaveBeenCalledWith(undefined, undefined, { maxRetries: 0, timeoutMs: 120000, maxOutputTokens: 16000 });
  });

  it('with dataAgent.activity.enabled off emits no activity event and stores none', async () => {
    graphWith(answering);
    const { service, dataAgentService } = build({ activity: { enabled: false } });
    const events: any[] = [];
    await service.executeAgent('chat-1', 'msg-1', 'Revenue by state', 'user-1', (e) => events.push(e), testAnswerModel());
    expect(events.some((e) => e.type === 'activity')).toBe(false);
    expect(dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2]).not.toHaveProperty('activity');
  });

  it('a benchmark trial chat stores no metadata.activity', async () => {
    graphWith(answering);
    const { service, dataAgentService } = build({}, { ...CHAT, benchmarkId: 'bm-1' });
    await service.executeAgent('chat-1', 'msg-1', 'Revenue by state', 'user-1', jest.fn(), testAnswerModel());
    expect(dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2]).not.toHaveProperty('activity');
  });

  it('a model that never replies: llm_retry, llm_timeout, then message_error naming the step and the limit', async () => {
    graphWith(silent);
    // 10 s is the smallest limit; the test shortens it below through the tracer options
    const { service, dataAgentService } = build({ llm: { callTimeoutSeconds: 10 } });
    const realActivityOptions = (service as any).activityOptions.bind(service);
    jest.spyOn(service as any, 'activityOptions').mockImplementation((...args: unknown[]) => ({
      ...realActivityOptions(...args),
      callTimeoutMs: 40,
      retryBackoffMs: 0,
    }));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const events: any[] = [];
    await service.executeAgent('chat-1', 'msg-1', 'Revenue by state', 'user-1', (e) => events.push(e), testAnswerModel());
    warn.mockRestore();

    const tail = events.filter((e) => e.type === 'activity' || e.type === 'message_error').slice(-3);
    expect(tail.map((e) => e.kind ?? e.type)).toEqual(['llm_retry', 'llm_timeout', 'message_error']);
    expect(tail[0].detail).toEqual({ callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'timeout' });
    expect(tail[1].detail).toEqual({ callIndex: 0, limitMs: 40, kind: 'idle' });
    expect(tail[2]).toEqual({
      type: 'message_error',
      code: 'llm_timeout',
      phase: 'router',
      message: 'The model did not reply within 0 s while understanding the question. No answer was produced. Please try again.',
    });
    expect(events.some((e) => e.type === 'message_complete')).toBe(false);
    const [, content, metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)! as any[];
    expect(status).toBe('failed');
    expect(content).toContain('understanding the question');
    expect(metadata).toMatchObject({ error: 'llm_timeout', reason: 'llm_timeout', failedPhase: 'router' });
    expect(metadata.activity.map((e: any) => e.kind)).toContain('llm_timeout');
    expect(dataAgentService.persistTraces).toHaveBeenCalled();
  });

  // DA6.2 (#846)
  it.each([
    ['total', { callTimeoutMs: 0, callMaxMs: 40 }, 'total_timeout', 'The model did not finish its reply within 0 s while understanding the question.', true],
    ['degenerate', { callTimeoutMs: 0, degenerateOutputChars: 500 }, 'degenerate_output', 'The model stopped making progress while understanding the question: its reply went on with blank text only.', false],
  ])('a call stopped as %s fails the message with its own text', async (kind, limits, reason, message, hasLimit) => {
    const blank = new StubChatModel({ replies: { route_question: { route: 'simple' } }, whitespaceAfter: 2, pieceSize: 100, chunkDelayMs: 1 });
    graphWith(blank.withStructuredOutput(z.object({}), { name: 'route_question', includeRaw: true }));
    const { service, dataAgentService } = build();
    const real = (service as any).activityOptions.bind(service);
    jest.spyOn(service as any, 'activityOptions').mockImplementation((...args: unknown[]) => ({
      ...real(...args), callMaxMs: 0, degenerateOutputChars: 0, retryBackoffMs: 0, ...limits,
    }));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const events: any[] = [];
    await service.executeAgent('chat-1', 'msg-1', 'Revenue by state', 'user-1', (e) => events.push(e), testAnswerModel());
    warn.mockRestore();

    expect(events.find((e) => e.kind === 'llm_retry').detail.reason).toBe(reason);
    expect(events.find((e) => e.kind === 'llm_timeout').detail.kind).toBe(kind);
    expect(events.at(-1)).toMatchObject({ type: 'message_error', code: 'llm_timeout', phase: 'router', message: expect.stringContaining(message) });
    const metadata = (dataAgentService.updateAssistantMessage.mock.calls.at(-1)! as any[])[2];
    expect(metadata).toMatchObject({ error: 'llm_timeout', failedPhase: 'router' });
    expect('limitSeconds' in metadata).toBe(hasLimit);
    expect(blank.aborted).toBeGreaterThan(0);
  });

  it('the timeout message names the configured limit in seconds', async () => {
    const { llmTimeoutMessage } = await import('./utils/activity');
    expect(llmTimeoutMessage('router', 120_000)).toBe('The model did not reply within 120 s while understanding the question.');
    expect(llmTimeoutMessage('sql_builder', 60_000)).toBe('The model did not reply within 60 s while writing the query.');
  });
});
