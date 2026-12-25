import { SystemMessage, HumanMessage, AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { DataAgentTracer } from './data-agent-tracer';
import { AnswerStoppedError } from '../../answer-end';
import type { LlmTraceInput } from '../types';
import type { EmitFn } from '../graph';

describe('DataAgentTracer', () => {
  let tracer: DataAgentTracer;
  let emitMock: jest.Mock<ReturnType<EmitFn>, Parameters<EmitFn>>;

  const mockMessageId = 'msg-123';
  const mockProvider = 'openai';
  const mockModel = 'gpt-4';
  const mockTemperature = 0.7;

  beforeEach(() => {
    emitMock = jest.fn();
    tracer = new DataAgentTracer(
      mockMessageId,
      mockProvider,
      mockModel,
      mockTemperature,
      emitMock,
    );
  });

  describe('trace', () => {
    it('captures prompt messages, response, and tokens from a successful call', async () => {
      const input: LlmTraceInput = {
        phase: 'planner',
        stepId: 1,
        purpose: 'Generate plan',
        structuredOutput: false,
      };

      const messages = [
        new SystemMessage('System prompt'),
        new HumanMessage('User question'),
      ];

      const mockResponse = {
        content: 'Test response content',
        tool_calls: [],
        response_metadata: {
          usage: {
            prompt_tokens: 100,
            completion_tokens: 50,
          },
        },
      };

      const invokeFn = jest.fn().mockResolvedValue(mockResponse);

      const { response, trace } = await tracer.trace(input, messages, invokeFn);

      expect(response).toEqual(mockResponse);
      expect(trace).toMatchObject({
        phase: 'planner',
        callIndex: 0,
        stepId: 1,
        purpose: 'Generate plan',
        provider: mockProvider,
        model: mockModel,
        temperature: mockTemperature,
        structuredOutput: false,
        promptMessages: [
          { role: 'system', content: 'System prompt' },
          { role: 'human', content: 'User question' },
        ],
        responseContent: 'Test response content',
        toolCalls: [],
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
      });
      expect(trace.durationMs).toBeGreaterThanOrEqual(0);
      expect(trace.startedAt).toBeDefined();
      expect(trace.completedAt).toBeDefined();
    });

    it('auto-increments callIndex across multiple calls', async () => {
      const input: LlmTraceInput = {
        phase: 'planner',
        purpose: 'First call',
        structuredOutput: false,
      };

      const messages = [new HumanMessage('Question 1')];
      const mockResponse = {
        content: 'Response 1',
        response_metadata: { usage: { prompt_tokens: 10, completion_tokens: 5 } },
      };

      const invokeFn = jest.fn().mockResolvedValue(mockResponse);

      const { trace: trace1 } = await tracer.trace(input, messages, invokeFn);
      const { trace: trace2 } = await tracer.trace(input, messages, invokeFn);
      const { trace: trace3 } = await tracer.trace(input, messages, invokeFn);

      expect(trace1.callIndex).toBe(0);
      expect(trace2.callIndex).toBe(1);
      expect(trace3.callIndex).toBe(2);
    });

    it('emits llm_call_start and llm_call_end SSE events', async () => {
      const input: LlmTraceInput = {
        phase: 'navigator',
        stepId: 2,
        purpose: 'Find datasets',
        structuredOutput: true,
      };

      const messages = [new HumanMessage('Find datasets')];
      const mockResponse = {
        content: 'Found datasets',
        response_metadata: { usage: { prompt_tokens: 50, completion_tokens: 25 } },
      };

      const invokeFn = jest.fn().mockResolvedValue(mockResponse);

      await tracer.trace(input, messages, invokeFn);

      expect(emitMock).toHaveBeenCalledTimes(2);

      // Check llm_call_start event
      expect(emitMock).toHaveBeenNthCalledWith(1, {
        type: 'llm_call_start',
        phase: 'navigator',
        callIndex: 0,
        stepId: 2,
        purpose: 'Find datasets',
        provider: mockProvider,
        model: mockModel,
        structuredOutput: true,
        promptSummary: {
          messageCount: 1,
          totalChars: 'Find datasets'.length,
        },
      });

      // Check llm_call_end event
      expect(emitMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
        type: 'llm_call_end',
        phase: 'navigator',
        callIndex: 0,
        stepId: 2,
        purpose: 'Find datasets',
        promptTokens: 50,
        completionTokens: 25,
        totalTokens: 75,
        responsePreview: 'Found datasets',
        toolCallCount: 0,
      }));
    });

    it('captures error traces and re-throws the error', async () => {
      const input: LlmTraceInput = {
        phase: 'executor',
        purpose: 'Execute query',
        structuredOutput: false,
      };

      const messages = [new HumanMessage('Run query')];
      const error = new Error('Database connection failed');
      const invokeFn = jest.fn().mockRejectedValue(error);

      await expect(tracer.trace(input, messages, invokeFn)).rejects.toThrow(
        'Database connection failed',
      );

      const traces = tracer.getTraces();
      expect(traces).toHaveLength(1);
      expect(traces[0]).toMatchObject({
        phase: 'executor',
        callIndex: 0,
        purpose: 'Execute query',
        responseContent: '',
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        error: 'Database connection failed',
      });

      // Check error was emitted
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'llm_call_end',
          error: 'Database connection failed',
        }),
      );
    });

    it('handles structured output responses (parsed + raw)', async () => {
      const input: LlmTraceInput = {
        phase: 'sql_builder',
        purpose: 'Build SQL',
        structuredOutput: true,
      };

      const messages = [new HumanMessage('Build SQL')];

      // Structured output response format
      const mockResponse = {
        parsed: { query: 'SELECT * FROM users', columns: ['id', 'name'] },
        raw: {
          content: 'SQL query generated',
          tool_calls: [],
          response_metadata: {
            usage: { prompt_tokens: 200, completion_tokens: 100 },
          },
        },
      };

      const invokeFn = jest.fn().mockResolvedValue(mockResponse);

      const { trace } = await tracer.trace(input, messages, invokeFn);

      expect(trace.responseContent).toBe('SQL query generated');
      expect(trace.promptTokens).toBe(200);
      expect(trace.completionTokens).toBe(100);
      expect(trace.totalTokens).toBe(300);
    });

    it('llm_call_start event includes prompt summary (not full prompt)', async () => {
      const input: LlmTraceInput = {
        phase: 'planner',
        purpose: 'Plan',
        structuredOutput: false,
      };

      const longMessage = 'A'.repeat(10000);
      const messages = [
        new SystemMessage('System'),
        new HumanMessage(longMessage),
      ];

      const mockResponse = {
        content: 'Response',
        response_metadata: { usage: { prompt_tokens: 100, completion_tokens: 50 } },
      };

      const invokeFn = jest.fn().mockResolvedValue(mockResponse);

      await tracer.trace(input, messages, invokeFn);

      // Check that llm_call_start only includes summary
      expect(emitMock).toHaveBeenNthCalledWith(1, {
        type: 'llm_call_start',
        phase: 'planner',
        callIndex: 0,
        stepId: undefined,
        purpose: 'Plan',
        provider: mockProvider,
        model: mockModel,
        structuredOutput: false,
        promptSummary: {
          messageCount: 2,
          totalChars: 'System'.length + longMessage.length,
        },
      });

      // Full prompt should NOT be in the event
      const startEvent = emitMock.mock.calls[0][0];
      expect(startEvent).not.toHaveProperty('messages');
      expect(startEvent).not.toHaveProperty('prompt');
    });

    it('llm_call_end event includes response preview (truncated to 200 chars)', async () => {
      const input: LlmTraceInput = {
        phase: 'explainer',
        purpose: 'Explain',
        structuredOutput: false,
      };

      const messages = [new HumanMessage('Explain')];
      const longResponse = 'B'.repeat(500);
      const mockResponse = {
        content: longResponse,
        response_metadata: { usage: { prompt_tokens: 10, completion_tokens: 50 } },
      };

      const invokeFn = jest.fn().mockResolvedValue(mockResponse);

      await tracer.trace(input, messages, invokeFn);

      // Check that llm_call_end includes truncated preview
      expect(emitMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
        type: 'llm_call_end',
        responsePreview: longResponse.substring(0, 200),
      }));

      // Full response should be in the trace, not the event
      const traces = tracer.getTraces();
      expect(traces[0].responseContent).toBe(longResponse);
    });
  });

  describe('getTraces', () => {
    it('returns all collected traces in order', async () => {
      const input1: LlmTraceInput = {
        phase: 'planner',
        purpose: 'Plan',
        structuredOutput: false,
      };
      const input2: LlmTraceInput = {
        phase: 'navigator',
        purpose: 'Navigate',
        structuredOutput: false,
      };

      const messages = [new HumanMessage('Question')];
      const mockResponse = {
        content: 'Response',
        response_metadata: { usage: { prompt_tokens: 10, completion_tokens: 5 } },
      };

      const invokeFn = jest.fn().mockResolvedValue(mockResponse);

      await tracer.trace(input1, messages, invokeFn);
      await tracer.trace(input2, messages, invokeFn);

      const traces = tracer.getTraces();

      expect(traces).toHaveLength(2);
      expect(traces[0].phase).toBe('planner');
      expect(traces[0].callIndex).toBe(0);
      expect(traces[1].phase).toBe('navigator');
      expect(traces[1].callIndex).toBe(1);
    });
  });

  describe('traceStream', () => {
    const input: LlmTraceInput = { phase: 'explainer', purpose: 'narrative', structuredOutput: false };
    const messages = [new SystemMessage('System prompt'), new HumanMessage('Provide the answer.')];

    async function* fakeStream(chunks: AIMessageChunk[], failAfter?: number) {
      let i = 0;
      for (const chunk of chunks) {
        if (failAfter !== undefined && i === failAfter) throw new Error('stream dropped');
        i++;
        yield chunk;
      }
    }

    it('forwards text deltas only, aggregates usage and records time to first token', async () => {
      const chunks = [
        new AIMessageChunk({ content: [{ type: 'thinking', thinking: 'hmm', index: 0 } as any] }),
        new AIMessageChunk({ content: [{ type: 'text', text: 'Revenue ', index: 1 }] }),
        new AIMessageChunk({ content: 'grew ' }),
        new AIMessageChunk({ content: [{ type: 'output_text', text: '10%.', index: 1 } as any] }),
        new AIMessageChunk({
          content: '',
          usage_metadata: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
        }),
      ];
      const deltas: string[] = [];

      const { text, trace } = await tracer.traceStream(
        input,
        messages,
        async () => fakeStream(chunks),
        (d) => deltas.push(d),
      );

      expect(deltas).toEqual(['Revenue ', 'grew ', '10%.']);
      expect(text).toBe('Revenue grew 10%.');
      expect(trace.responseContent).toBe('Revenue grew 10%.');
      expect(trace.promptTokens).toBe(120);
      expect(trace.completionTokens).toBe(30);
      expect(trace.totalTokens).toBe(150);
      expect(typeof trace.timeToFirstTokenMs).toBe('number');
      expect(trace.timeToFirstTokenMs).toBeGreaterThanOrEqual(0);
      expect(trace.timeToFirstTokenMs!).toBeLessThanOrEqual(trace.durationMs);
      expect(tracer.getTraces()).toHaveLength(1);

      const end = emitMock.mock.calls.map((c) => c[0]).find((e) => e.type === 'llm_call_end');
      expect(end).toMatchObject({ totalTokens: 150, timeToFirstTokenMs: trace.timeToFirstTokenMs });
      const start = emitMock.mock.calls.map((c) => c[0]).find((e) => e.type === 'llm_call_start');
      expect(start).toMatchObject({ phase: 'explainer', streaming: true });
    });

    it('records the error with the partial text and rethrows when the stream fails', async () => {
      const chunks = [
        new AIMessageChunk({ content: 'Partial ' }),
        new AIMessageChunk({ content: 'answer' }),
      ];
      const deltas: string[] = [];

      await expect(
        tracer.traceStream(input, messages, async () => fakeStream(chunks, 1), (d) => deltas.push(d)),
      ).rejects.toThrow('stream dropped');

      expect(deltas).toEqual(['Partial ']);
      const [trace] = tracer.getTraces();
      expect(trace.error).toBe('stream dropped');
      expect(trace.responseContent).toBe('Partial ');
      expect(emitMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'llm_call_end', error: 'stream dropped' }));
    });
  });

  describe('per-phase model and effort (DA2.9)', () => {
    const phaseInfo = {
      default: { model: 'gpt-5.2', reasoningEffort: 'none', temperature: 0 },
      sql: { model: 'gpt-5.5', reasoningEffort: 'high' },
      repair: { model: 'gpt-5.2', reasoningEffort: 'none', temperature: 0 },
    };
    const response = { content: 'ok', response_metadata: {} };

    it('records the model, effort and temperature of the phase that made the call', async () => {
      const t = new DataAgentTracer('m', 'openai', 'gpt-5.2', 0.7, emitMock, phaseInfo);

      const { trace: sqlTrace } = await t.trace(
        { phase: 'sql_builder', purpose: 'query_generation', structuredOutput: true },
        [new HumanMessage('q')],
        async () => response,
      );
      expect(sqlTrace.model).toBe('gpt-5.5');
      expect(sqlTrace.reasoningEffort).toBe('high');
      expect(sqlTrace.temperature).toBeUndefined();

      const { trace: repairTrace } = await t.trace(
        { phase: 'executor', stepId: 1, purpose: 'sql_repair_step_1', structuredOutput: false },
        [new HumanMessage('q')],
        async () => response,
      );
      expect(repairTrace.reasoningEffort).toBe('none');
      expect(repairTrace.temperature).toBe(0);

      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'llm_call_start', model: 'gpt-5.5', reasoningEffort: 'high' }),
      );
    });

    it('falls back to the provider-level entry for phases without one (Navigator)', async () => {
      const t = new DataAgentTracer('m', 'openai', 'x', undefined, emitMock, phaseInfo);
      const { trace } = await t.trace(
        { phase: 'navigator', purpose: 'tool_exploration_1', structuredOutput: false },
        [new HumanMessage('q')],
        async () => response,
      );
      expect(trace.model).toBe('gpt-5.2');
      expect(trace.reasoningEffort).toBe('none');
    });

    it('records no effort when built without phase info', async () => {
      const { trace } = await tracer.trace(
        { phase: 'planner', purpose: 'p', structuredOutput: false },
        [new HumanMessage('q')],
        async () => response,
      );
      expect(trace.reasoningEffort).toBeNull();
      expect(trace.model).toBe(mockModel);
      expect(trace.temperature).toBe(mockTemperature);
    });
  });

  describe('traceStream with per-phase models (DA2.9 + DA2.10)', () => {
    it('records the explainer phase model, effort and temperature for a streamed call', async () => {
      const phaseInfo = {
        default: { model: 'gpt-5.2', reasoningEffort: 'medium' },
        explainer: { model: 'gpt-5.2-mini', reasoningEffort: 'low', temperature: undefined },
      };
      const t = new DataAgentTracer('m', 'openai', 'gpt-5.2', 0.7, emitMock, phaseInfo as any);
      async function* stream() {
        yield new AIMessageChunk({ content: 'Hello' });
      }
      const { trace } = await t.traceStream(
        { phase: 'explainer', purpose: 'narrative', structuredOutput: false },
        [new HumanMessage('q')],
        async () => stream(),
        () => undefined,
      );
      expect(trace.model).toBe('gpt-5.2-mini');
      expect(trace.reasoningEffort).toBe('low');
      expect(trace.temperature).toBeUndefined();
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'llm_call_start', model: 'gpt-5.2-mini', reasoningEffort: 'low', streaming: true }),
      );
    });
  });

  describe('stop signal (#817)', () => {
    const input: LlmTraceInput = { phase: 'explainer', purpose: 'narrative', structuredOutput: false };
    const messages = [new HumanMessage('Question')];
    const stoppable = (stop: AbortSignal) =>
      new DataAgentTracer(mockMessageId, mockProvider, mockModel, mockTemperature, emitMock, undefined, undefined, stop);

    it('ends the call under way and aborts its signal', async () => {
      const stop = new AbortController();
      let callSignal: AbortSignal | undefined;
      const invoke = jest.fn((o?: { signal?: AbortSignal }) => {
        callSignal = o?.signal;
        return new Promise<never>(() => undefined);
      });
      const traced = stoppable(stop.signal);
      const call = traced.trace(input, messages, invoke as any);
      await new Promise((r) => setImmediate(r));

      stop.abort();

      await expect(call).rejects.toBeInstanceOf(AnswerStoppedError);
      expect(callSignal?.aborted).toBe(true);
      expect(invoke).toHaveBeenCalledTimes(1);
      // The cut call still has its trace
      expect(traced.getTraces()).toHaveLength(1);
    });

    it('starts no call after the stop', async () => {
      const stop = new AbortController();
      stop.abort();
      const invoke = jest.fn();
      const stream = jest.fn();
      const traced = stoppable(stop.signal);

      await expect(traced.trace(input, messages, invoke)).rejects.toBeInstanceOf(AnswerStoppedError);
      await expect(traced.traceStream(input, messages, stream, () => undefined)).rejects.toBeInstanceOf(AnswerStoppedError);

      expect(invoke).not.toHaveBeenCalled();
      expect(stream).not.toHaveBeenCalled();
    });

    it('takes no further text from a stream, also of a caller that passes no signal on', async () => {
      const stop = new AbortController();
      const text: string[] = [];
      let closed = false;
      async function* chunks() {
        try {
          yield new AIMessageChunk({ content: 'Half' });
          yield new AIMessageChunk({ content: ' more' });
        } finally {
          closed = true;
        }
      }

      const call = stoppable(stop.signal).traceStream(input, messages, async () => chunks(), (delta) => {
        text.push(delta);
        stop.abort();
      });

      await expect(call).rejects.toBeInstanceOf(AnswerStoppedError);
      await new Promise((r) => setImmediate(r));
      expect(text).toEqual(['Half']);
      expect(closed).toBe(true);
    });

    it('goes before the end of the caller\'s own signal, also when that one follows the stop', async () => {
      const stop = new AbortController();
      const caller = AbortSignal.any([stop.signal]);
      const traced = stoppable(stop.signal);
      const call = traced.trace(input, messages, () => new Promise<never>(() => undefined), undefined, { signal: caller });
      await new Promise((r) => setImmediate(r));
      stop.abort();
      await expect(call).rejects.toBeInstanceOf(AnswerStoppedError);
    });

    it('leaves the caller\'s own signal its reason while nobody stopped the answer', async () => {
      const caller = new AbortController();
      const reason = new Error('budget');
      const call = stoppable(new AbortController().signal).trace(input, messages, () => new Promise<never>(() => undefined), undefined, {
        signal: caller.signal,
      });
      await new Promise((r) => setImmediate(r));
      caller.abort(reason);
      await expect(call).rejects.toBe(reason);
    });

    it('ends the wait before a retry', async () => {
      const stop = new AbortController();
      const invoke = jest.fn(async () => {
        throw new Error('overloaded');
      });
      const traced = new DataAgentTracer('m', 'openai', 'x', 0, emitMock, undefined, { maxRetries: 2, retryBackoffMs: 60_000 }, stop.signal);
      const call = traced.trace(input, messages, invoke);
      await new Promise((r) => setImmediate(r));
      stop.abort();
      await expect(call).rejects.toBeInstanceOf(AnswerStoppedError);
      expect(invoke).toHaveBeenCalledTimes(1);
    });
  });

  describe('outputLimit (DA6.1, #845)', () => {
    const input: LlmTraceInput = { phase: 'planner', purpose: 'plan', structuredOutput: true };
    const cut = new AIMessage({ content: '{"a":1', response_metadata: { finish_reason: 'length' } });

    // DA6.2 (#846): a cut structured reply is asked for once more, then fails; a text is returned as it is
    it('trace: set on a cut reply, plain or structured; absent on a complete one', async () => {
      await tracer.trace({ ...input, structuredOutput: false }, [], async () => cut);
      await expect(tracer.trace(input, [], async () => ({ raw: cut, parsed: null }))).rejects.toThrow('cut at the output limit');
      await tracer.trace(input, [], async () => new AIMessage({ content: 'ok', response_metadata: { finish_reason: 'stop' } }));
      expect(tracer.getTraces().map((t) => t.outputLimit)).toEqual([true, true, undefined]);
      expect(tracer.getTraces()[2]).not.toHaveProperty('outputLimit');
    });

    it('traceStream: read from the aggregated chunks', async () => {
      const { trace } = await tracer.traceStream(
        input,
        [],
        async () =>
          (async function* () {
            yield new AIMessageChunk({ content: 'Hel', additional_kwargs: { stop_reason: null } });
            yield new AIMessageChunk({ content: '', additional_kwargs: { stop_reason: 'max_tokens' } });
          })(),
        () => undefined,
      );
      expect(trace.outputLimit).toBe(true);
    });

    it('traceStructuredStream: read from the raw reply', async () => {
      const on = new DataAgentTracer('m', 'openai', 'x', 0, emitMock, undefined, { enabled: true });
      const invoke = jest.fn(async () => ({ raw: cut, parsed: null }));
      await expect(on.traceStructuredStream(input, [], { invoke })).rejects.toThrow('cut at the output limit');
      expect(invoke).toHaveBeenCalledTimes(2);
      expect(on.getTraces()[0].outputLimit).toBe(true);
    });

    it('set on the failed trace when the client refuses to parse a cut reply', async () => {
      const failing = async () => {
        throw new Error('Could not parse response content as the length limit was reached');
      };
      await expect(tracer.trace(input, [], failing)).rejects.toThrow('cut at the output limit');
      expect(tracer.getTraces()[0].outputLimit).toBe(true);
    });
  });
});
