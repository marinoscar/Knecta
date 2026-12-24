import { StateGraph, Annotation, START, END } from '@langchain/langgraph';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage, BaseMessage } from '@langchain/core/messages';
import { ChatResult } from '@langchain/core/outputs';
import { SemanticModelTracer, traceRow } from '../utils/semantic-model-tracer';
import { RunUsageCounter } from '../../utils/run-usage';
import { phaseForNode, resolveGenerationModels } from '../phase-models';
import { withCallbacks } from '../agent.service';

/** A stubbed chat model: no network, fixed reply and token usage. */
class StubChatModel extends BaseChatModel {
  calls = 0;
  constructor(private readonly reply: string, private readonly fail = false) {
    super({});
  }
  _llmType() {
    return 'stub';
  }
  async _generate(_messages: BaseMessage[]): Promise<ChatResult> {
    this.calls += 1;
    if (this.fail) throw new Error('stub failure');
    const message = new AIMessage({
      content: this.reply,
      usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    });
    return { generations: [{ message, text: this.reply }] };
  }
}

const State = Annotation.Root({ n: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }) });

const phaseInfo = {
  default: { model: 'provider-model', reasoningEffort: null, temperature: 0 },
  describe: { model: 'describe-model', reasoningEffort: 'low', temperature: undefined },
  relationships: { model: 'rel-model', reasoningEffort: null, temperature: 0.1 },
  verifier: { model: 'verifier-model', reasoningEffort: 'high', temperature: undefined },
};

/** A graph with the generation agent's LLM node names, each making real model calls. */
function buildStubGraph(models: { describe: BaseChatModel; relationships: BaseChatModel; verifier: BaseChatModel }) {
  return new StateGraph(State)
    .addNode('describe_datasets', async () => {
      // Two tables in parallel, as the node does with its concurrency pool
      await Promise.all([
        models.describe.invoke([new HumanMessage('describe table a')]),
        models.describe.invoke([new HumanMessage('describe table b')]),
      ]);
      return { n: 1 };
    })
    .addNode('discover_relationships', async () => ({ n: 2 }))
    .addNode('generate_relationships', async () => {
      await models.relationships.invoke([new HumanMessage('relationships')]);
      return { n: 3 };
    })
    .addNode('validate_model', async () => {
      await models.verifier.invoke([new HumanMessage('review')]);
      return { n: 4 };
    })
    .addEdge(START, 'describe_datasets')
    .addEdge('describe_datasets', 'discover_relationships')
    .addEdge('discover_relationships', 'generate_relationships')
    .addEdge('generate_relationships', 'validate_model')
    .addEdge('validate_model', END)
    .compile();
}

describe('SemanticModelTracer (SMQ.3)', () => {
  it('maps graph nodes to phases', () => {
    expect(phaseForNode('describe_datasets')).toBe('describe');
    expect(phaseForNode('generate_relationships')).toBe('relationships');
    expect(phaseForNode('validate_model')).toBe('verifier');
    expect(phaseForNode('verify_model')).toBe('verifier');
    expect(phaseForNode('repair_model')).toBe('repair');
    expect(phaseForNode('propose_metrics')).toBe('metrics');
    expect(phaseForNode('persist_model')).toBe('default');
    expect(phaseForNode(undefined)).toBe('default');
  });

  it('gives each node its phase model, and one model to every node when given one', () => {
    const a = new StubChatModel('a');
    const b = new StubChatModel('b');
    expect(resolveGenerationModels(a)).toEqual({ describe: a, relationships: a, verifier: a, metrics: a, repair: a, domains: a });
    const m = resolveGenerationModels({ default: a, relationships: b });
    expect(m.describe).toBe(a);
    expect(m.relationships).toBe(b);
    expect(m.verifier).toBe(a);
    expect(m.metrics).toBe(a);
    expect(resolveGenerationModels({ default: a, metrics: b }).metrics).toBe(b);
    expect(m.repair).toBe(a);
    expect(resolveGenerationModels({ default: a, repair: b }).repair).toBe(b);
  });

  it('SMC.7: a prompt sent in cache blocks is stored as the one prompt', async () => {
    const rows: any[] = [];
    const tracer = new SemanticModelTracer('run-1', 'anthropic', phaseInfo, async (row) => rows.push(row));
    await new StubChatModel('a').invoke(
      [
        new HumanMessage({
          content: [
            { type: 'text', text: 'context\n\n', cache_control: { type: 'ephemeral' } } as any,
            { type: 'text', text: '## Task\nDo it.' },
          ],
        }),
      ],
      { callbacks: [tracer] },
    );
    await tracer.flush();
    expect(rows[0].promptMessages).toEqual([{ role: 'human', content: 'context\n\n## Task\nDo it.' }]);
  });

  it('writes one trace row per LLM call of a stubbed run, in call order, with the phase settings', async () => {
    const rows: any[] = [];
    const tracer = new SemanticModelTracer('run-1', 'openai', phaseInfo, async (row) => rows.push(row));
    const describe = new StubChatModel('{"dataset":{}}');
    const relationships = new StubChatModel('{"relationships":[]}');
    const verifier = new StubChatModel('QUALITY_OK');
    // Bound as AgentService does, plus the caller's own callbacks
    const graph = withCallbacks(buildStubGraph({ describe, relationships, verifier }), [tracer]);
    const usage = new RunUsageCounter();

    const stream = await graph.stream({ n: 0 }, { streamMode: 'updates', callbacks: [usage] });
    for await (const _ of stream) {
      // drain
    }
    const result = await tracer.flush();

    const llmCalls = describe.calls + relationships.calls + verifier.calls;
    expect(llmCalls).toBe(4);
    expect(usage.totals().llmCalls).toBe(4); // the caller's callback still sees every call
    expect(result).toEqual({ written: 4, failed: 0 });
    expect(rows).toHaveLength(4);

    const traces = tracer.getTraces();
    expect(traces.map((t) => t.callIndex)).toEqual([0, 1, 2, 3]);
    expect(traces.map((t) => t.phase)).toEqual(['describe', 'describe', 'relationships', 'verifier']);
    expect(traces.map((t) => t.purpose)).toEqual([
      'describe_datasets', 'describe_datasets', 'generate_relationships', 'validate_model',
    ]);
    expect(traces[2]).toMatchObject({ model: 'rel-model', temperature: 0.1, reasoningEffort: null });
    expect(traces[3]).toMatchObject({
      model: 'verifier-model',
      reasoningEffort: 'high',
      responseContent: 'QUALITY_OK',
      promptMessages: [{ role: 'human', content: 'review' }],
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
    });

    for (const row of rows) {
      expect(row.semanticModelRunId).toBe('run-1');
      expect(row).not.toHaveProperty('messageId');
      expect(row.provider).toBe('openai');
    }

    expect(tracer.phaseTotals()).toEqual([
      { phase: 'describe', llmCalls: 2, promptTokens: 20, completionTokens: 10, totalTokens: 30 },
      { phase: 'relationships', llmCalls: 1, promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      { phase: 'verifier', llmCalls: 1, promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    ]);
  });

  it('records a failed call with its error and rethrows nothing itself', async () => {
    const tracer = new SemanticModelTracer('run-2', 'openai', phaseInfo);
    const failing = new StubChatModel('', true);
    const graph = withCallbacks(buildStubGraph({ describe: failing, relationships: failing, verifier: failing }), [tracer]);
    await expect(graph.invoke({ n: 0 })).rejects.toThrow('stub failure');
    const traces = tracer.getTraces();
    expect(traces.length).toBeGreaterThan(0);
    expect(traces[0]).toMatchObject({ phase: 'describe', error: 'stub failure', responseContent: '', totalTokens: 0 });
  });

  it('marks structured-output calls and keeps tool calls', async () => {
    const tracer = new SemanticModelTracer('run-3', 'anthropic', phaseInfo);
    await tracer.handleChatModelStart(
      {}, [[new HumanMessage('p')]], 'lc-run', undefined,
      { options: { ls_structured_output_format: { schema: {} } } }, [], { langgraph_node: 'generate_relationships' },
    );
    await tracer.handleLLMEnd(
      {
        generations: [[{
          text: '',
          message: new AIMessage({ content: '', tool_calls: [{ name: 'generate_relationships', args: { relationships: [] }, id: 't1' }] }),
        }]],
      },
      'lc-run',
    );
    const [t] = tracer.getTraces();
    expect(t.structuredOutput).toBe(true);
    expect(t.toolCalls).toEqual([{ name: 'generate_relationships', args: { relationships: [] } }]);
    expect(traceRow('run-3', t)).toMatchObject({ semanticModelRunId: 'run-3', phase: 'relationships', structuredOutput: true });
  });

  it('counts a failed row write and logs no prompt', async () => {
    const tracer = new SemanticModelTracer('run-4', 'openai', phaseInfo, async () => {
      throw Object.assign(new Error('db down: SECRET PROMPT'), { code: 'P1001' });
    });
    const warn = jest.spyOn((tracer as any).logger, 'warn').mockImplementation(() => undefined);
    await tracer.handleChatModelStart({}, [[new HumanMessage('SECRET PROMPT')]], 'r', undefined, {}, [], {
      langgraph_node: 'validate_model',
    });
    await tracer.handleLLMEnd({ generations: [[{ text: 'x', message: new AIMessage('x') }]] }, 'r');
    expect(await tracer.flush()).toEqual({ written: 0, failed: 1 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain('SECRET');
    expect(String(warn.mock.calls[0][0])).toContain('P1001');
  });
});
