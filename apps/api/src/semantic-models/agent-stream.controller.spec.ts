/**
 * BM.19 (#256): the semantic-model SSE run records its token usage on the run
 * row when it ends, completed or failed.
 */
import { AgentStreamController } from './agent-stream.controller';
import { ContextExceedsModelWindowError } from './context/context-window';

function setup(fail = false) {
  const semanticModelsService = {
    getRun: jest.fn().mockResolvedValue({ id: 'run-1', connectionId: 'c', databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n', semanticModelId: 'm' }),
    claimRun: jest.fn().mockResolvedValue(true),
    releaseRun: jest.fn(),
    getRunStatus: jest.fn().mockResolvedValue('executing'),
    updateRunProgress: jest.fn().mockResolvedValue(undefined),
    updateRunStatus: jest.fn().mockResolvedValue(undefined),
    recordRunUsage: jest.fn().mockResolvedValue(undefined),
  };
  const graph = {
    stream: jest.fn(async (_state: unknown, opts: { callbacks: any[] }) => {
      // Two LLM calls of the run, as LangChain reports them to every callback
      for (const cb of opts.callbacks) {
        await cb.handleLLMEnd?.({ generations: [[{ message: { usage_metadata: { input_tokens: 100, output_tokens: 10 } } }]] });
        await cb.handleLLMEnd?.({ generations: [[{ message: { usage_metadata: { input_tokens: 50, output_tokens: 5 } } }]] });
      }
      if (fail) throw new Error('model refused');
      return (async function* () {
        yield { persist_model: {} };
      })();
    }),
  };
  const agentService = {
    createAgentGraph: jest.fn().mockResolvedValue({ graph, initialState: {} }),
    describeLlm: jest.fn().mockResolvedValue({ provider: 'anthropic', model: 'claude-sonnet-5-5' }),
  };
  const raw = { writableEnded: false, writeHead: jest.fn(), write: jest.fn(), end: jest.fn(function (this: any) { this.writableEnded = true; }) };
  const res = { hijack: jest.fn(), raw } as any;
  const controller = new AgentStreamController(agentService as any, semanticModelsService as any, { loadContext: jest.fn().mockResolvedValue(null) } as any);
  return { controller, semanticModelsService, res };
}

describe('AgentStreamController token usage', () => {
  it('records the tokens of every call when the run completes', async () => {
    const { controller, semanticModelsService, res } = setup();
    await controller.streamAgentRun('run-1', 'u1', {} as any, res);
    expect(semanticModelsService.recordRunUsage).toHaveBeenCalledWith('run-1', {
      promptTokens: 150,
      completionTokens: 15,
      totalTokens: 165,
      cachedTokens: null,
      llmCalls: 2,
      llmProvider: 'anthropic',
      llmModel: 'claude-sonnet-5-5',
    });
  });

  it('records them when the run fails too', async () => {
    const { controller, semanticModelsService, res } = setup(true);
    await controller.streamAgentRun('run-1', 'u1', {} as any, res);
    expect(semanticModelsService.updateRunStatus).toHaveBeenCalledWith('run-1', 'failed', 'model refused');
    expect(semanticModelsService.recordRunUsage).toHaveBeenCalledWith('run-1', expect.objectContaining({ promptTokens: 150, llmCalls: 2 }));
  });
});

describe('AgentStreamController context that does not fit (SMC.7)', () => {
  it('sends run_error with the code and the numbers, and fails the run', async () => {
    const { controller, semanticModelsService, res } = setup();
    const details = { phase: 'describe', model: 'gpt-4o', contextTokens: 200_000, promptTokens: 201_000, modelWindowTokens: 128_000, refusedByProvider: false };
    const agent = (controller as any).agentService;
    agent.createAgentGraph.mockRejectedValue(new ContextExceedsModelWindowError(details));
    await controller.streamAgentRun('run-1', 'u1', {} as any, res);
    const sent = res.raw.write.mock.calls
      .map((c: any[]) => String(c[0]))
      .filter((s: string) => s.startsWith('data: '))
      .map((s: string) => JSON.parse(s.slice(6)));
    expect(sent.find((e: any) => e.type === 'run_error')).toEqual({
      type: 'run_error',
      message: expect.stringContaining('does not fit'),
      code: 'CONTEXT_EXCEEDS_MODEL_WINDOW',
      details,
    });
    expect(semanticModelsService.updateRunStatus).toHaveBeenCalledWith('run-1', 'failed', expect.stringContaining('does not fit'));
  });
});

describe('AgentStreamController run end (SMQ.2)', () => {
  const events = (res: any) =>
    res.raw.write.mock.calls
      .map((c: any[]) => String(c[0]))
      .filter((s: string) => s.startsWith('data: '))
      .map((s: string) => JSON.parse(s.slice(6)));

  it('emits run_error with the report when the graph failed the run', async () => {
    const { controller, semanticModelsService, res } = setup();
    const report = { version: 1, outcome: 'failed', validation: { fatal: ['x'] } };
    semanticModelsService.getRun
      .mockResolvedValueOnce({ id: 'run-1', connectionId: 'c', databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n' })
      .mockResolvedValueOnce({ id: 'run-1', status: 'failed', errorMessage: 'Structural validation found 1 fatal issue(s): x', semanticModelId: null, report });
    await controller.streamAgentRun('run-1', 'u1', {} as any, res);
    const sent = events(res);
    expect(sent.find((e: any) => e.type === 'run_complete')).toBeUndefined();
    expect(sent.find((e: any) => e.type === 'run_error')).toEqual({
      type: 'run_error',
      message: 'Structural validation found 1 fatal issue(s): x',
      report,
    });
  });

  it('emits run_complete with the failed tables of the report', async () => {
    const { controller, semanticModelsService, res } = setup();
    const report = { version: 1, outcome: 'completed_with_warnings', datasets: { failed: [{ table: 's.t2', reasonCode: 'llm_error', message: 'm' }] } };
    semanticModelsService.getRun
      .mockResolvedValueOnce({ id: 'run-1', connectionId: 'c', databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n' })
      .mockResolvedValueOnce({ id: 'run-1', status: 'completed', semanticModelId: 'm', report });
    await controller.streamAgentRun('run-1', 'u1', {} as any, res);
    const done = events(res).find((e: any) => e.type === 'run_complete');
    expect(done).toMatchObject({ semanticModelId: 'm', failedTables: ['s.t2'], report });
  });
});

describe('AgentStreamController cancel (SMQ.14)', () => {
  const events = (res: any) =>
    res.raw.write.mock.calls
      .map((c: any[]) => String(c[0]))
      .filter((s: string) => s.startsWith('data: '))
      .map((s: string) => JSON.parse(s.slice(6)));

  afterEach(() => jest.useRealTimers());

  it('emits run_cancelled, not run_complete, when the run was cancelled before it ended', async () => {
    const { controller, semanticModelsService, res } = setup();
    semanticModelsService.getRun
      .mockResolvedValueOnce({ id: 'run-1', connectionId: 'c', databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n' })
      .mockResolvedValueOnce({ id: 'run-1', status: 'cancelled', semanticModelId: null, report: null });
    await controller.streamAgentRun('run-1', 'u1', {} as any, res);
    const sent = events(res);
    expect(sent.find((e: any) => e.type === 'run_complete')).toBeUndefined();
    expect(sent.find((e: any) => e.type === 'run_cancelled')).toBeDefined();
  });

  it('aborts the graph when the status turns cancelled and never marks the run failed', async () => {
    jest.useFakeTimers();
    const { controller, semanticModelsService, res } = setup();
    let seenSignal: AbortSignal | undefined;
    const agentService = (controller as any).agentService;
    agentService.createAgentGraph.mockResolvedValue({
      initialState: {},
      graph: {
        stream: jest.fn(async (_s: unknown, opts: { signal: AbortSignal }) => {
          seenSignal = opts.signal;
          return (async function* () {
            await new Promise((_resolve, reject) =>
              opts.signal.addEventListener('abort', () => reject(new Error('Aborted'))),
            );
            yield {};
          })();
        }),
      },
    });
    semanticModelsService.getRunStatus.mockResolvedValue('cancelled');
    const done = controller.streamAgentRun('run-1', 'u1', {} as any, res);
    await jest.advanceTimersByTimeAsync(2500);
    await done;
    expect(seenSignal?.aborted).toBe(true);
    expect(semanticModelsService.updateRunStatus).not.toHaveBeenCalled();
    expect(semanticModelsService.recordRunUsage).toHaveBeenCalled();
    expect(events(res).map((e: any) => e.type)).toContain('run_cancelled');
    expect(res.raw.end).toHaveBeenCalled();
  });
});
