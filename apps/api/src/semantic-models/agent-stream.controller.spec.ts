/**
 * BM.19 (#256): the semantic-model SSE run records its token usage on the run
 * row when it ends, completed or failed.
 */
import { AgentStreamController } from './agent-stream.controller';

function setup(fail = false) {
  const semanticModelsService = {
    getRun: jest.fn().mockResolvedValue({ id: 'run-1', connectionId: 'c', databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n', semanticModelId: 'm' }),
    claimRun: jest.fn().mockResolvedValue(true),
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
  const controller = new AgentStreamController(agentService as any, semanticModelsService as any);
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
