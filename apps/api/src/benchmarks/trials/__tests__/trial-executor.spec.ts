/**
 * TrialExecutor (BM.8, #245): one trial through a fake Data Agent run.
 * `executeAgent` is replaced by a fake that emits the events a real run
 * emits and writes the trace rows a fake LLM provider would have produced;
 * no model is called and no warehouse is reached.
 */
import { TrialExecutor, classifyAgentFailure } from '../trial-executor.service';
import { BENCHMARK_SYSTEM_USER_EMAIL } from '../benchmark-system-user';
import type { BenchmarkArm } from '../../benchmarks.schemas';
import type { BenchmarkQuestion } from '../../grading/types';
import { DataAgentAgentService } from '../../../data-agent/agent/agent.service';
import { ProviderNotAvailableException } from '../../../llm/provider-ref';
import { recordedChatModel } from '../../../../test/helpers/ai-usage.helper';
import { testAnswerModel } from '../../../../test/helpers/answer-model';

const BENCHMARK_ID = '00000000-0000-0000-0000-0000000000b1';
const USER_ID = '00000000-0000-0000-0000-0000000000a1';
const SUITE = { connectionId: 'conn-1', ontologyId: 'onto-1', databaseName: 'knecta_benchmark' };

const ARM: BenchmarkArm = { ref: 'a1', label: 'OpenAI', provider: 'openai', model: 'gpt-5-mini', mode: 'ontology' };

const ANSWER_Q: BenchmarkQuestion = {
  id: 'q1',
  category: 'single_table',
  question: 'How many orders are there?',
  referenceSql: 'SELECT COUNT(*) AS n FROM orders',
} as BenchmarkQuestion;

type Emit = (event: { type: string; [k: string]: any }) => void;

interface FakeTrace {
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  error?: string | null;
  responseContent?: string;
}

/** Events of an answered question whose single query reads `orders`. */
function answerEvents(emit: Emit, sql = 'SELECT COUNT(*) AS n FROM orders'): void {
  emit({ type: 'message_start', startedAt: Date.now() });
  emit({ type: 'discovery_start' });
  emit({ type: 'discovery_complete', packDatasets: [{ name: 'orders', source: 'knecta_bench.orders' }] });
  emit({ type: 'phase_start', phase: 'grounding' });
  emit({
    type: 'phase_artifact',
    phase: 'grounding',
    artifact: {
      version: 2,
      relevantDatasets: [],
      joinPaths: [],
      notes: '',
      steps: [
        {
          stepId: 1,
          strategy: 'sql',
          datasets: ['orders'],
          bridgeDatasets: [],
          status: 'single',
          tree: null,
          alternatives: [],
          droppedDatasets: [],
          warnings: [],
        },
      ],
    },
  });
  emit({ type: 'phase_complete', phase: 'grounding' });
  emit({ type: 'phase_start', phase: 'sql_builder' });
  emit({ type: 'llm_call_end', phase: 'sql_builder', callIndex: 0, promptTokens: 1000, completionTokens: 100, totalTokens: 1100 });
  emit({
    type: 'phase_artifact',
    phase: 'sql_builder',
    artifact: [{ stepId: 1, description: 'count', fullSql: sql, expectedColumns: ['n'], notes: '', relationshipsUsed: [], datasetsUsed: ['orders'], measureDatasets: [], groupByColumns: [] }],
  });
  emit({ type: 'phase_complete', phase: 'sql_builder' });
  emit({ type: 'tool_start', name: 'query_database', stepId: 1, args: { sql } });
  emit({ type: 'tool_end', name: 'query_database', stepId: 1, result: '1 rows returned' });
  emit({ type: 'text', content: 'There are 3 orders.' });
  emit({ type: 'message_complete', content: 'There are 3 orders.', metadata: { revisionsUsed: 0 } });
}

function setup(opts: {
  agent: (emit: Emit) => Promise<void> | void;
  traces?: FakeTrace[];
  metadata?: unknown;
  warehouse?: (sql: string) => { columns: string[]; rows: unknown[][] } | Error;
  parentTrial?: { chatId: string | null } | null;
  parentChatExists?: boolean;
  /** The schema-only control arm (BM.18): emits like the agent. */
  control?: (emit: Emit) => Promise<void> | void;
}) {
  const traceRows = (opts.traces ?? [{ provider: 'openai', model: 'gpt-5-mini', promptTokens: 1000, completionTokens: 100 }]).map(
    (t, i) => ({
      phase: 'sql_builder',
      purpose: 'x',
      totalTokens: t.promptTokens + t.completionTokens,
      durationMs: 10,
      startedAt: new Date('2026-12-01T00:00:00Z'),
      responseContent: t.responseContent ?? (t.error ? '' : '{"ok":true}'),
      toolCalls: null,
      error: t.error ?? null,
      callIndex: i,
      ...t,
    }),
  );
  let chatSeq = 0;
  const prisma = {
    user: { upsert: jest.fn().mockResolvedValue({ id: USER_ID }) },
    benchmarkSuiteInstall: {
      findUnique: jest.fn().mockResolvedValue({ status: 'ready', ...SUITE }),
    },
    benchmarkTrial: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue(opts.parentTrial ?? null),
    },
    dataChat: {
      findFirst: jest.fn().mockResolvedValue(opts.parentChatExists === false ? null : { id: opts.parentTrial?.chatId }),
    },
    dataChatMessage: { findUnique: jest.fn().mockResolvedValue({ metadata: opts.metadata ?? { caveats: [] } }) },
    llmTrace: { findMany: jest.fn().mockResolvedValue(traceRows) },
  };
  const dataAgentService = {
    createChat: jest.fn().mockImplementation(async () => ({ id: `chat-${++chatSeq}` })),
    createMessagePair: jest.fn().mockResolvedValue({ userMessage: { id: 'um-1' }, assistantMessage: { id: 'msg-1' } }),
  };
  const agentService = {
    namedAnswerModel: jest.fn().mockImplementation(async (provider, config) => testAnswerModel(provider, config)),
    executeAgent: jest.fn().mockImplementation(async (_c, _m, _q, _u, onEvent: Emit) => opts.agent(onEvent)),
  };
  const controlArm = {
    run: jest.fn().mockImplementation(async (input: { onEvent: Emit }) => opts.control?.(input.onEvent)),
  };
  const discoveryService = {
    executeQuery: jest.fn().mockImplementation(async (_conn: string, sql: string) => {
      const r = opts.warehouse ? opts.warehouse(sql) : { columns: ['n'], rows: [[3]] };
      if (r instanceof Error) throw r;
      return { data: { ...r, rowCount: r.rows.length, truncated: false }, timings: {} };
    }),
  };
  const systemSettingsService = {
    getSettings: jest.fn().mockResolvedValue({
      agentConfigs: { dataAgent: { openai: { model: 'gpt-5', phases: { planner: { reasoningLevel: 'high' } } } } },
      // benchmarks.prices overrides the price table
      benchmarks: { prices: [{ provider: 'openai', model: 'gpt-5-mini', inputPerMTok: 1, outputPerMTok: 2 }] },
    }),
  };
  const executor = new TrialExecutor(
    prisma as any,
    dataAgentService as any,
    agentService as any,
    discoveryService as any,
    systemSettingsService as any,
    controlArm as any,
  );
  (executor as any).traceWaitIntervalMs = 0;
  return { executor, prisma, dataAgentService, agentService, discoveryService, controlArm };
}

const trial = (over: Partial<{ id: string; questionId: string; armRef: string; trialIndex: number }> = {}) => ({
  id: 't-1',
  questionId: 'q1',
  armRef: 'a1',
  trialIndex: 1,
  ...over,
});

const STARTER = { id: 'starter-1', roles: ['admin'] };
const ctx = (question: BenchmarkQuestion = ANSWER_Q, timeoutMs = 5_000) => ({
  startedBy: STARTER,
  benchmark: { id: BENCHMARK_ID, suiteKey: 'knecta-fixture', settingsSnapshot: null },
  arm: ARM,
  question,
  timeoutMs,
});

const savedData = (prisma: any) => {
  const calls = prisma.benchmarkTrial.updateMany.mock.calls;
  return calls[calls.length - 1][0].data;
};

describe('the usage rows of a trial (#989)', () => {
  const OWNER = '00000000-0000-0000-0000-0000000000c1';
  const row = { userId: OWNER, feature: 'benchmarks', countsTowardCap: false, sourceType: 'benchmark', sourceId: BENCHMARK_ID };
  const run = (executor: TrialExecutor, arm: Partial<BenchmarkArm> = {}, userId: string | null = OWNER) => {
    const base = ctx();
    return executor.run(trial(), { ...base, benchmark: { ...base.benchmark, userId }, arm: { ...ARM, ...arm } });
  };

  it.each(['standard', 'deep_research'] as const)('are of the benchmark and its owner, never of the cap: a %s answer', async (agentMode) => {
    const usage = recordedChatModel();
    const { executor } = setup({ agent: () => undefined });
    // The real entry of an answer, which sets a context only when there is none
    const agent = new DataAgentAgentService(...(Array(9).fill({}) as ConstructorParameters<typeof DataAgentAgentService>));
    jest.spyOn(agent, 'namedAnswerModel').mockResolvedValue(testAnswerModel());
    jest.spyOn(agent as any, 'runAgent').mockImplementation(async (_c, _m, _q, _u, answer: any) => {
      await usage.callTwice();
      answerEvents(answer.emit);
    });
    (executor as any).agentService = agent;
    await run(executor, { agentMode });
    expect(usage.attribution()).toEqual([row, row]);
  });

  it('are the same for the control arm, and of nobody once the owner is deleted', async () => {
    const usage = recordedChatModel();
    const { executor } = setup({ agent: () => undefined, control: async (emit) => { await usage.callTwice(); answerEvents(emit); } });
    await run(executor, { mode: 'schema_only' });
    await run(executor, { mode: 'schema_only' }, null);
    expect(usage.attribution()).toEqual([row, row, { ...row, userId: null }, { ...row, userId: null }]);
  });
});

describe('TrialExecutor', () => {
  it('passes a correct answer and copies the metrics onto the trial', async () => {
    const { executor, prisma, dataAgentService, agentService } = setup({
      agent: (emit) => answerEvents(emit),
      metadata: { caveats: ['a'], routing: { conceptCoverage: { checked: true, missing: [] } } },
    });

    const result = await executor.run(trial(), ctx());

    expect(result.grade.verdict).toBe('pass');
    expect(result.grade.failureReason).toBeNull();
    expect(result.grade.checks.map((c) => [c.name, c.pass])).toEqual([
      ['outcome', true],
      ['rows', true],
      ['declared_joins', true],
    ]);

    // A benchmark chat owned by the system user, on a possibly switched-off ontology
    expect(prisma.user.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { email: BENCHMARK_SYSTEM_USER_EMAIL } }));
    expect(dataAgentService.createChat).toHaveBeenCalledWith(
      expect.objectContaining({ ontologyId: SUITE.ontologyId, llmProvider: 'openai' }),
      STARTER,
      { allowDisabled: true, benchmarkId: BENCHMARK_ID, ownerId: USER_ID },
    );
    expect(dataAgentService.createMessagePair).toHaveBeenCalledWith('chat-1', ANSWER_Q.question, STARTER, { allowDisabled: true, ownerId: USER_ID });

    // Arm configuration: the settings' per-phase entries plus the arm's model
    const [, , , , , model, webSearch] = agentService.executeAgent.mock.calls[0];
    expect(model).toMatchObject({ id: null, ref: 'openai' });
    expect(model.config).toEqual({ model: 'gpt-5-mini', phases: { planner: { reasoningLevel: 'high' } } });
    expect(webSearch).toBe(false);

    const data = savedData(prisma);
    expect(data).toMatchObject({
      status: 'completed',
      verdict: 'pass',
      failureReason: null,
      outcome: 'answer',
      finalSql: 'SELECT COUNT(*) AS n FROM orders',
      chatId: 'chat-1',
      messageId: 'msg-1',
      llmCalls: 1,
      promptTokens: 1000,
      completionTokens: 100,
      costKnown: true,
      caveatCount: 1,
      retrievalRecall: 1,
      fallbackOccurred: false,
      revisionsUsed: 0,
    });
    expect(data.costUsd).toBeCloseTo((1000 * 1 + 100 * 2) / 1_000_000, 10);
    expect(data.guards).toEqual({ conceptCoverage: { fired: false, checked: true, missing: 0 } });
    expect(data.models).toEqual([{ provider: 'openai', model: 'gpt-5-mini', calls: 1 }]);
    expect(data.resultSummary).toEqual({ expectedRowCount: 1, actualRowCount: 1, mismatchKind: null });
    expect(typeof data.durationMs).toBe('number');
    expect(typeof data.timeToFirstTextMs).toBe('number');
  });

  it('prices a trial with the stated prices of the snapshot, after benchmarks.prices, and takes no steps of the model (#1390)', async () => {
    const own = { provider: 'openai', model: 'gpt-5-mini', inputPerMTok: 500, outputPerMTok: 0 };
    const usd = async (benchmarks: object) => {
      const { executor, prisma, agentService } = setup({ agent: (emit) => answerEvents(emit) });
      const c = ctx();
      await executor.run(trial(), { ...c, benchmark: { ...c.benchmark, settingsSnapshot: { agentConfigs: {}, benchmarks } } } as any);
      expect(agentService.executeAgent.mock.calls[0][5]).toMatchObject({ id: null, config: { model: 'gpt-5-mini' } });
      expect(agentService.executeAgent.mock.calls[0][5].config).not.toHaveProperty('phases');
      return savedData(prisma).costUsd;
    };
    expect(await usd({ prices: [], modelPrices: [own] })).toBeCloseTo(0.5, 10);
    expect(await usd({ prices: [{ ...own, inputPerMTok: 1 }], modelPrices: [own] })).toBeCloseTo(0.001, 10);
    // No price: unknown, never 0 (#1395)
    expect(await usd({ prices: [] })).toBeNull();
  });

  describe('an arm on a registered model (#1395)', () => {
    const MODEL_ID = '7d3c4e8a-0b0e-4a43-9d3c-2f8a5a7c1e01';
    const PROVIDER_ID = '1f0c2b1e-0d0f-4a55-9d43-0c8d8f3a1b2c';
    const OWN_PRICES = { inputPerMTok: 500, outputPerMTok: 0 };
    const pinned = {
      addressHash: 'hash',
      settings: { model: 'gpt-5-mini' },
      provider: { id: PROVIDER_ID, type: 'openai', name: 'Main account' },
      model: 'gpt-5-mini',
      name: 'Fast model',
      steps: { planner: { reasoningLevel: 'low' }, sql: { model: 'gpt-5', temperature: 0.2 } },
      outputMode: null,
      contextWindow: 9_000,
      prices: OWN_PRICES,
      facts: [{ provider: 'openai', model: 'gpt-5-mini', contextWindow: 9_000, prices: OWN_PRICES }],
    };
    const arm: BenchmarkArm = { ...ARM, modelId: MODEL_ID, modelName: 'Fast model' };
    const run = async (snapshot: object, usable: () => Promise<void> = async () => undefined, over: Partial<BenchmarkArm> = {}) => {
      const s = setup({ agent: (emit) => answerEvents(emit) });
      const assertProviderUsable = jest.fn(usable);
      Object.assign(s.agentService, { assertProviderUsable });
      const c = ctx();
      const settingsSnapshot = { agentConfigs: { dataAgent: { openai: { phases: { planner: { reasoningLevel: 'high' }, verifier: { temperature: 0.3 } } } } }, benchmarks: { prices: [] }, models: { [MODEL_ID]: pinned }, ...snapshot };
      const result = await s.executor.run(trial(), { ...c, arm: { ...arm, ...over }, benchmark: { ...c.benchmark, settingsSnapshot } } as any);
      return { ...s, result, saved: savedData(s.prisma), assertProviderUsable };
    };

    it('answers with the model, the steps and the prices of the snapshot, and never asks for the live model', async () => {
      const { agentService, saved, assertProviderUsable } = await run({});
      const model = agentService.executeAgent.mock.calls[0][5];
      expect(model).toMatchObject({
        id: MODEL_ID,
        name: 'Fast model',
        ref: PROVIDER_ID,
        config: {
          model: 'gpt-5-mini',
          pinned: { addressHash: 'hash', settings: { model: 'gpt-5-mini' } },
          phases: { planner: { reasoningLevel: 'low' }, sql: { model: 'gpt-5', temperature: 0.2 }, verifier: { temperature: 0.3 } },
        },
        priceOverrides: [{ provider: 'openai', model: 'gpt-5-mini', ...OWN_PRICES }],
      });
      expect(agentService.namedAnswerModel).not.toHaveBeenCalled();
      expect(assertProviderUsable).toHaveBeenCalledWith(model);
      expect(saved).toMatchObject({ verdict: 'pass', costKnown: true });
      expect(saved.costUsd).toBeCloseTo(0.5, 10);
    });

    it('takes benchmarks.prices before the price of the model, and the settings per step of the arm before those of the model', async () => {
      const { agentService, saved } = await run(
        { benchmarks: { prices: [{ provider: 'openai', model: 'gpt-5-mini', inputPerMTok: 1, outputPerMTok: 0 }] } },
        undefined,
        { phases: { planner: { reasoningLevel: 'medium' } } },
      );
      expect(saved.costUsd).toBeCloseTo(0.001, 10);
      expect(agentService.executeAgent.mock.calls[0][5].config.phases.planner).toEqual({ reasoningLevel: 'medium' });
    });

    it('ends in a provider error, with no chat and no model call, when the provider is off, gone or at another address', async () => {
      const { result, saved, agentService, dataAgentService } = await run({}, async () => {
        throw new ProviderNotAvailableException();
      });
      expect(result.grade).toMatchObject({ verdict: 'error', failureReason: 'provider_error' });
      expect(saved).toMatchObject({ verdict: 'error', failureReason: 'provider_error', costUsd: 0, costKnown: true });
      expect(dataAgentService.createChat).not.toHaveBeenCalled();
      expect(agentService.executeAgent).not.toHaveBeenCalled();
    });

    it('does not run without its model in the snapshot', async () => {
      const { result, agentService } = await run({ models: {} });
      expect(result.grade.verdict).toBe('error');
      expect(agentService.executeAgent).not.toHaveBeenCalled();
    });
  });

  it('fails a wrong result without storing any row value', async () => {
    const { executor, prisma } = setup({
      agent: (emit) => answerEvents(emit, 'SELECT COUNT(*) AS n FROM orders WHERE 1 = 0'),
      warehouse: (sql) => (sql.includes('1 = 0') ? { columns: ['n'], rows: [[987654]] } : { columns: ['n'], rows: [[3]] }),
    });

    const result = await executor.run(trial(), ctx());

    expect(result.grade.verdict).toBe('fail');
    expect(result.grade.failureReason).toBe('wrong_result');
    const rows = result.grade.checks.find((c) => c.name === 'rows')!;
    expect(rows.pass).toBe(false);
    const data = savedData(prisma);
    expect(data.resultSummary).toEqual({ expectedRowCount: 1, actualRowCount: 1, mismatchKind: 'columns_not_matched' });
    expect(JSON.stringify(data.checks)).not.toContain('987654');
    expect(JSON.stringify(data.resultSummary)).not.toContain('987654');
  });

  it('fails a wrong outcome', async () => {
    const { executor } = setup({
      agent: (emit) => {
        emit({ type: 'message_start' });
        emit({ type: 'message_complete', metadata: { cannotAnswer: { reason: 'no dataset' } } });
      },
    });
    const result = await executor.run(trial(), ctx());
    expect(result.grade.verdict).toBe('fail');
    expect(result.grade.failureReason).toBe('wrong_outcome');
    expect(result.grade.checks).toEqual([{ name: 'outcome', pass: false, detail: 'expected answer, got cannot_answer' }]);
  });

  it('passes cannot_answer without SQL and fails it when a query ran (no_sql)', async () => {
    const q = { ...ANSWER_Q, id: 'q9', expect: 'cannot_answer', referenceSql: undefined } as BenchmarkQuestion;
    const refusal = (emit: Emit) => {
      emit({ type: 'message_complete', metadata: { cannotAnswer: { reason: 'no dataset' } } });
    };
    const ok = setup({ agent: refusal });
    expect((await ok.executor.run(trial(), ctx(q))).grade.verdict).toBe('pass');

    const ran = setup({
      agent: (emit) => {
        emit({ type: 'tool_start', name: 'query_database', args: { sql: 'SELECT 1' } });
        emit({ type: 'tool_error', name: 'query_database' });
        refusal(emit);
      },
    });
    const result = await ran.executor.run(trial(), ctx(q));
    expect(result.grade.verdict).toBe('fail');
    expect(result.grade.failureReason).toBe('wrong_outcome');
    expect(result.grade.checks.find((c) => c.name === 'no_sql')?.pass).toBe(false);
  });

  it('fails an undeclared join (declared_joins)', async () => {
    const { executor } = setup({
      agent: (emit) => {
        answerEvents(emit);
      },
      metadata: {
        joinPlan: {
          version: 2,
          relevantDatasets: [],
          joinPaths: [],
          notes: '',
          steps: [{ stepId: 1, strategy: 'sql', datasets: ['customers'], bridgeDatasets: [], status: 'single', tree: null, alternatives: [], droppedDatasets: [], warnings: [] }],
        },
      },
    });
    const result = await executor.run(trial(), ctx());
    expect(result.grade.verdict).toBe('fail');
    expect(result.grade.failureReason).toBe('wrong_result');
    expect(result.grade.checks.find((c) => c.name === 'declared_joins')?.pass).toBe(false);
  });

  it('grades an agent error as fail / agent_error when the model produced output', async () => {
    const { executor } = setup({
      agent: (emit) => {
        emit({ type: 'llm_call_end', phase: 'planner', callIndex: 0 });
        emit({ type: 'message_error', message: 'Cannot read properties of undefined' });
      },
    });
    const result = await executor.run(trial(), ctx());
    expect(result.grade.verdict).toBe('fail');
    expect(result.grade.failureReason).toBe('agent_error');
  });

  it('grades a run with no model output as error / no_model_output', async () => {
    const { executor, prisma } = setup({
      agent: () => {
        throw new Error('Structured output was empty');
      },
      traces: [{ provider: 'openai', model: 'gpt-5-mini', promptTokens: 500, completionTokens: 0, responseContent: '' }],
    });
    const result = await executor.run(trial(), ctx());
    expect(result.grade.verdict).toBe('error');
    expect(result.grade.failureReason).toBe('no_model_output');
    // Cost still counts for an error
    expect(savedData(prisma).llmCalls).toBe(1);
  });

  it('grades a provider failure after retries as error / provider_error', async () => {
    const { executor } = setup({
      agent: (emit) => emit({ type: 'message_error', message: '429 Rate limit reached' }),
      traces: [{ provider: 'openai', model: 'gpt-5-mini', promptTokens: 0, completionTokens: 0, error: '429 Rate limit reached' }],
    });
    const result = await executor.run(trial(), ctx());
    expect(result.grade.verdict).toBe('error');
    expect(result.grade.failureReason).toBe('provider_error');
  });

  it('stops a trial that exceeds its timeout: error / timeout', async () => {
    const { executor, prisma } = setup({
      agent: (emit) =>
        new Promise<void>((resolve) => {
          emit({ type: 'message_start' });
          setTimeout(() => {
            emit({ type: 'message_complete', metadata: {} });
            resolve();
          }, 500);
        }),
    });
    const result = await executor.run(trial(), ctx(ANSWER_Q, 20));
    expect(result.grade.verdict).toBe('error');
    expect(result.grade.failureReason).toBe('timeout');
    expect(savedData(prisma).outcome).toBeNull();
  });

  it('grades an unreachable suite database as error / warehouse_unreachable', async () => {
    const { executor } = setup({
      agent: (emit) => answerEvents(emit),
      warehouse: () => new Error('connect ECONNREFUSED 127.0.0.1:5432'),
    });
    const result = await executor.run(trial(), ctx());
    expect(result.grade.verdict).toBe('error');
    expect(result.grade.failureReason).toBe('warehouse_unreachable');
  });

  it('reuses the parent chat of the same arm and attempt for a follow-up', async () => {
    const followUp = { ...ANSWER_Q, id: 'q2', category: 'follow_up', followUpOf: 'q1' } as BenchmarkQuestion;
    const { executor, prisma, dataAgentService } = setup({
      agent: (emit) => answerEvents(emit),
      parentTrial: { chatId: 'parent-chat' },
    });
    await executor.run(trial({ questionId: 'q2', trialIndex: 2 }), ctx(followUp));

    expect(prisma.benchmarkTrial.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { benchmarkId: BENCHMARK_ID, questionId: 'q1', armRef: 'a1', trialIndex: 2 } }),
    );
    expect(prisma.dataChat.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'parent-chat', ownerId: USER_ID, benchmarkId: BENCHMARK_ID } }),
    );
    expect(dataAgentService.createChat).not.toHaveBeenCalled();
    expect(dataAgentService.createMessagePair).toHaveBeenCalledWith('parent-chat', followUp.question, STARTER, { allowDisabled: true, ownerId: USER_ID });
  });

  it('keeps a chain of three in the chat of its first question (CTX.2, #1104)', async () => {
    const { executor, prisma, dataAgentService } = setup({ agent: (emit) => answerEvents(emit) });
    // The chat each trial saved, by trial id; a follow-up looks up its parent's trial.
    const saved = new Map<string, string>();
    prisma.benchmarkTrial.updateMany.mockImplementation(async ({ where, data }: any) => {
      if (data.chatId) saved.set(where.id, data.chatId);
      return { count: 1 };
    });
    prisma.benchmarkTrial.findFirst.mockImplementation(async ({ where }: any) => ({ chatId: saved.get(`t-${where.questionId}`) }));
    prisma.dataChat.findFirst.mockImplementation(async ({ where }: any) => ({ id: where.id }));

    const chain = [
      ANSWER_Q,
      { ...ANSWER_Q, id: 'q2', category: 'follow_up', followUpOf: 'q1' },
      { ...ANSWER_Q, id: 'q3', category: 'follow_up_chain', followUpOf: 'q2' },
    ] as BenchmarkQuestion[];
    for (const q of chain) await executor.run(trial({ id: `t-${q.id}`, questionId: q.id }), ctx(q));

    expect(dataAgentService.createChat).toHaveBeenCalledTimes(1);
    expect(dataAgentService.createMessagePair.mock.calls.map((c) => c[0])).toEqual(['chat-1', 'chat-1', 'chat-1']);
    expect(prisma.benchmarkTrial.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { benchmarkId: BENCHMARK_ID, questionId: 'q2', armRef: 'a1', trialIndex: 1 } }),
    );
  });

  it('starts a new chat for a follow-up whose parent has no chat', async () => {
    const followUp = { ...ANSWER_Q, id: 'q2', category: 'follow_up', followUpOf: 'q1' } as BenchmarkQuestion;
    const { executor, dataAgentService } = setup({ agent: (emit) => answerEvents(emit), parentTrial: null });
    await executor.run(trial({ questionId: 'q2' }), ctx(followUp));
    expect(dataAgentService.createChat).toHaveBeenCalledTimes(1);
  });

  it('records a setup failure as error / grader_error', async () => {
    const { executor, prisma, agentService } = setup({ agent: () => undefined });
    prisma.benchmarkSuiteInstall.findUnique.mockResolvedValue(null);
    const result = await executor.run(trial(), ctx());
    expect(result.grade.verdict).toBe('error');
    expect(result.grade.failureReason).toBe('grader_error');
    expect(agentService.executeAgent).not.toHaveBeenCalled();
  });
});

describe('TrialExecutor, deep_research arm (DA4.15)', () => {
  const RESEARCH_ARM: BenchmarkArm = { ...ARM, agentMode: 'deep_research' };
  const researchMetadata = (sql: string) => ({
    caveats: [],
    mode: 'deep_research',
    research: {
      report: {
        findings: [
          {
            id: 'f1',
            subQuestionId: 'sq1',
            status: 'confirmed',
            primary: true,
            evidence: { queries: [{ sql, engine: 'warehouse', rowCount: 1 }] },
          },
        ],
        unanswered: [],
        stoppedBy: null,
        totals: { subQuestions: 1, queries: 1, llmCalls: 4 },
      },
    },
  });

  it('runs one stubbed research trial end to end: the mode reaches the message and executeAgent, the report is graded', async () => {
    const sql = 'SELECT COUNT(*) AS n FROM orders';
    const { executor, prisma, dataAgentService, agentService } = setup({
      agent: (emit) => {
        emit({ type: 'message_start', startedAt: Date.now() });
        emit({ type: 'research_brief', brief: { subQuestions: [{ id: 'sq1' }] } });
        emit({ type: 'sub_question_start', subQuestionId: 'sq1', index: 0, total: 1 });
        // The sub-run's own events (grounding, SQL, query), tagged with the sub-question as the tracer does
        answerEvents((e) => {
          if (['message_start', 'text', 'message_complete'].includes(e.type)) return;
          emit({ ...e, subQuestionId: 'sq1' });
        }, sql);
        emit({ type: 'sub_question_complete', subQuestionId: 'sq1', findingId: 'f1', status: 'confirmed' });
        emit({ type: 'report', report: {} });
        emit({ type: 'text', content: 'There are 3 orders.' });
        emit({ type: 'message_complete', content: 'There are 3 orders.', metadata: {} });
      },
      metadata: researchMetadata(sql),
    });

    const result = await executor.run(trial(), { ...ctx(), arm: RESEARCH_ARM });

    expect(dataAgentService.createMessagePair).toHaveBeenCalledWith('chat-1', ANSWER_Q.question, STARTER, {
      ownerId: USER_ID,
      allowDisabled: true,
      mode: 'deep_research',
    });
    const call = agentService.executeAgent.mock.calls[0];
    expect(call[6]).toBe(false);
    expect(call[7]).toEqual({ mode: 'deep_research', todayZone: 'UTC' });
    expect(result.grade.verdict).toBe('pass');
    const data = savedData(prisma);
    expect(data.finalSql).toBe(sql);
    expect(data.resultSummary.research).toEqual(expect.objectContaining({ subQuestions: 1, findings: 1 }));
  });

  it('keeps the standard call for a standard arm (no options but the UTC day)', async () => {
    const { executor, dataAgentService, agentService } = setup({ agent: (emit) => answerEvents(emit) });
    await executor.run(trial(), { ...ctx(), arm: { ...ARM, agentMode: 'standard' } });
    expect(dataAgentService.createMessagePair).toHaveBeenCalledWith('chat-1', ANSWER_Q.question, STARTER, { allowDisabled: true, ownerId: USER_ID });
    expect(agentService.executeAgent.mock.calls[0][7]).toEqual({ todayZone: 'UTC' });
  });
});

describe('TrialExecutor, schema-only control arm (BM.18)', () => {
  const CONTROL: BenchmarkArm = { ref: 'c1', label: 'Control', provider: 'openai', model: 'gpt-5-mini', mode: 'schema_only' };
  const controlCtx = (question: BenchmarkQuestion = ANSWER_Q) => ({ ...ctx(question), arm: CONTROL });

  /** What `ControlArmService.run` emits for an answered question. */
  function controlAnswer(emit: Emit, sql: string): void {
    emit({ type: 'message_start', startedAt: Date.now() });
    emit({ type: 'llm_call_end', phase: 'control', callIndex: 0, promptTokens: 800, completionTokens: 50, totalTokens: 850 });
    emit({ type: 'tool_start', phase: 'control', stepId: 1, name: 'query_database', args: { sql } });
    emit({ type: 'tool_end', phase: 'control', stepId: 1, name: 'query_database', result: '1 rows returned' });
    emit({ type: 'text', content: 'The query returned 1 row(s).' });
    emit({ type: 'message_complete', content: 'The query returned 1 row(s).', metadata: { benchmarkControl: { mode: 'schema_only' } } });
  }

  it('dispatches to the control arm, never to executeAgent, and grades without declared_joins', async () => {
    // A join the ontology does not declare would fail an ontology arm; the control arm has no ontology.
    const sql = 'SELECT COUNT(*) AS n FROM orders o JOIN stores s ON s.manager_id = o.employee_id';
    const { executor, agentService, controlArm } = setup({ agent: () => undefined, control: (emit) => controlAnswer(emit, sql) });
    const result = await executor.run(trial({ armRef: 'c1' }), controlCtx());
    expect(agentService.executeAgent).not.toHaveBeenCalled();
    expect(controlArm.run).toHaveBeenCalledWith(
      expect.objectContaining({
        suiteKey: 'knecta-fixture',
        messageId: 'msg-1',
        question: ANSWER_Q.question,
        connectionId: SUITE.connectionId,
        databaseName: SUITE.databaseName,
        model: expect.objectContaining({ id: null, ref: 'openai', config: expect.objectContaining({ model: 'gpt-5-mini' }) }),
      }),
    );
    expect(result.grade.verdict).toBe('pass');
    expect(result.finalSql).toBe(sql);
    expect(result.grade.checks.map((c) => c.name)).toEqual(['outcome', 'rows']);
  });

  it('reads the control trial\'s traces from llm_traces like any other answer', async () => {
    const { executor, prisma } = setup({ agent: () => undefined, control: (emit) => controlAnswer(emit, 'SELECT COUNT(*) AS n FROM orders') });
    const result = await executor.run(trial({ armRef: 'c1' }), controlCtx());
    expect(prisma.llmTrace.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { messageId: 'msg-1' } }));
    expect(result.metrics?.llmCalls).toBe(1);
    expect(result.costKnown).toBe(true);
  });

  it('grades a control cannot-answer on a cannot_answer question: no SQL ran', async () => {
    const q = { id: 'q9', category: 'cannot_answer', question: 'What is the weather?', expect: 'cannot_answer' } as BenchmarkQuestion;
    const { executor } = setup({
      agent: () => undefined,
      control: (emit) => {
        emit({ type: 'llm_call_end', phase: 'control', callIndex: 0, promptTokens: 10, completionTokens: 5, totalTokens: 15 });
        emit({ type: 'message_complete', content: 'Cannot answer', metadata: { cannotAnswer: { reason: 'no weather table' } } });
      },
    });
    const result = await executor.run(trial({ armRef: 'c1', questionId: 'q9' }), controlCtx(q));
    expect(result.outcome).toBe('cannot_answer');
    expect(result.grade.verdict).toBe('pass');
    expect(result.grade.checks.map((c) => c.name)).toEqual(['outcome', 'no_sql']);
  });

  it('records an unreachable suite database during the control query as warehouse_unreachable', async () => {
    const { executor } = setup({
      agent: () => undefined,
      control: (emit) => {
        emit({ type: 'llm_call_end', phase: 'control', callIndex: 0, promptTokens: 10, completionTokens: 5, totalTokens: 15 });
        emit({ type: 'message_complete', content: 'failed', metadata: { error: 'query_failed (execute): connect ECONNREFUSED 127.0.0.1:5432' } });
      },
    });
    const result = await executor.run(trial({ armRef: 'c1' }), controlCtx());
    expect(result.grade.verdict).toBe('error');
    expect(result.grade.failureReason).toBe('warehouse_unreachable');
  });
});

describe('classifyAgentFailure', () => {
  it('is null when a model call produced output and the last call did not fail on the provider', () => {
    expect(classifyAgentFailure('boom', [{ error: null, responseContent: 'x', toolCalls: null }])).toBeNull();
  });
  it('is provider_error when the last call failed on the provider', () => {
    expect(
      classifyAgentFailure('boom', [
        { error: null, responseContent: 'x', toolCalls: null },
        { error: '503 Service Unavailable', responseContent: '', toolCalls: null },
      ])?.reason,
    ).toBe('provider_error');
  });
  it('is no_model_output when nothing came back', () => {
    expect(classifyAgentFailure('empty', [])?.reason).toBe('no_model_output');
  });
});
