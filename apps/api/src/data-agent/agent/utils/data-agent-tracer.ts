import { BaseMessage } from '@langchain/core/messages';
import { concat } from '@langchain/core/utils/stream';
import { extractTokenUsage } from './token-tracker';
import { EmitFn } from '../graph';
import { LlmTraceInput, CollectedTrace } from '../types';
import { extractTextContent } from './content-extractor';
import { PhaseModelInfoMap, phaseForTrace } from '../phase-models';

export class DataAgentTracer {
  private callCounter = 0;
  private traces: CollectedTrace[] = [];

  constructor(
    private readonly messageId: string,
    private readonly provider: string,
    private readonly model: string,
    private readonly temperature: number | undefined,
    private readonly emit: EmitFn,
    /** DA2.9: model, effort and temperature each phase's model sends. */
    private readonly phaseInfo?: PhaseModelInfoMap,
  ) {}

  /** Model, effort and temperature of the model that makes this call. */
  private callSettings(input: LlmTraceInput): {
    model: string;
    temperature: number | undefined;
    reasoningEffort: string | null;
  } {
    const info = this.phaseInfo?.[phaseForTrace(input)] ?? this.phaseInfo?.default;
    if (!info) {
      return { model: this.model, temperature: this.temperature, reasoningEffort: null };
    }
    return {
      model: info.model || this.model,
      temperature: info.temperature,
      reasoningEffort: info.reasoningEffort,
    };
  }

  async trace<T>(
    input: LlmTraceInput,
    messages: BaseMessage[],
    invokeFn: () => Promise<T>,
    extractResponse?: (result: T) => { content: string; toolCalls?: any[]; raw?: any },
  ): Promise<{ response: T; trace: CollectedTrace }> {
    const callIndex = this.callCounter++;
    const startedAt = Date.now();
    const settings = this.callSettings(input);

    // Serialize prompt messages
    const promptMessages = messages.map((msg) => ({
      role: msg._getType(),
      content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content),
    }));

    // Emit SSE event: llm_call_start (summary only, not full prompts)
    this.emit({
      type: 'llm_call_start',
      phase: input.phase,
      callIndex,
      stepId: input.stepId,
      purpose: input.purpose,
      provider: this.provider,
      model: settings.model,
      ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
      structuredOutput: input.structuredOutput,
      promptSummary: {
        messageCount: promptMessages.length,
        totalChars: promptMessages.reduce((sum, m) => sum + m.content.length, 0),
      },
    });

    let trace: CollectedTrace;

    try {
      const response = await invokeFn();
      const completedAt = Date.now();

      // Extract response details
      const extracted = extractResponse
        ? extractResponse(response)
        : this.defaultExtract(response);

      const tokenUsage = extracted.raw
        ? extractTokenUsage(extracted.raw)
        : extractTokenUsage(response);

      trace = {
        phase: input.phase,
        callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        provider: this.provider,
        model: settings.model,
        temperature: settings.temperature,
        reasoningEffort: settings.reasoningEffort,
        structuredOutput: input.structuredOutput,
        promptMessages,
        responseContent: extracted.content,
        toolCalls: extracted.toolCalls?.map((tc: any) => ({
          name: tc.name,
          args: tc.args,
        })),
        promptTokens: tokenUsage.prompt,
        completionTokens: tokenUsage.completion,
        totalTokens: tokenUsage.total,
        startedAt,
        completedAt,
        durationMs: completedAt - startedAt,
      };

      // Emit SSE event: llm_call_end
      this.emit({
        type: 'llm_call_end',
        phase: input.phase,
        callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        durationMs: trace.durationMs,
        promptTokens: trace.promptTokens,
        completionTokens: trace.completionTokens,
        totalTokens: trace.totalTokens,
        responsePreview: trace.responseContent.substring(0, 200),
        toolCallCount: trace.toolCalls?.length ?? 0,
      });

      this.traces.push(trace);
      return { response, trace };
    } catch (error) {
      const completedAt = Date.now();
      const errorMsg = error instanceof Error ? error.message : String(error);

      trace = {
        phase: input.phase,
        callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        provider: this.provider,
        model: settings.model,
        temperature: settings.temperature,
        reasoningEffort: settings.reasoningEffort,
        structuredOutput: input.structuredOutput,
        promptMessages,
        responseContent: '',
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        startedAt,
        completedAt,
        durationMs: completedAt - startedAt,
        error: errorMsg,
      };

      this.emit({
        type: 'llm_call_end',
        phase: input.phase,
        callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        durationMs: trace.durationMs,
        error: errorMsg,
      });

      this.traces.push(trace);
      throw error;
    }
  }

  /**
   * Streaming variant of `trace`.
   *
   * Consumes the model's stream, forwards each text delta to `onText` (only
   * text blocks: reasoning and tool-result blocks are dropped), aggregates the
   * chunks into the final message, and records token usage and time to first
   * token. Token usage comes from the aggregated chunks' `usage_metadata`
   * (OpenAI sends it in the stream because `streamUsage` defaults to true in
   * `@langchain/openai`; Anthropic always sends it).
   *
   * On a stream error the trace is recorded with the error and the error is
   * rethrown, so the caller can fall back to a single `invoke`.
   */
  async traceStream(
    input: LlmTraceInput,
    messages: BaseMessage[],
    streamFn: () => Promise<AsyncIterable<any>>,
    onText: (delta: string) => void,
  ): Promise<{ response: any; text: string; trace: CollectedTrace }> {
    const callIndex = this.callCounter++;
    const startedAt = Date.now();
    const settings = this.callSettings(input);

    const promptMessages = messages.map((msg) => ({
      role: msg._getType(),
      content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content),
    }));

    this.emit({
      type: 'llm_call_start',
      phase: input.phase,
      callIndex,
      stepId: input.stepId,
      purpose: input.purpose,
      provider: this.provider,
      model: settings.model,
      ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
      structuredOutput: input.structuredOutput,
      streaming: true,
      promptSummary: {
        messageCount: promptMessages.length,
        totalChars: promptMessages.reduce((sum, m) => sum + m.content.length, 0),
      },
    });

    let aggregate: any;
    let text = '';
    let firstTokenAt: number | undefined;

    try {
      const stream = await streamFn();
      for await (const chunk of stream) {
        aggregate = aggregate === undefined ? chunk : concat(aggregate, chunk);
        const delta = extractTextContent(chunk?.content);
        if (delta) {
          if (firstTokenAt === undefined) firstTokenAt = Date.now();
          text += delta;
          onText(delta);
        }
      }
      const completedAt = Date.now();
      const tokenUsage = extractTokenUsage(aggregate);

      const trace: CollectedTrace = {
        phase: input.phase,
        callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        provider: this.provider,
        model: settings.model,
        temperature: settings.temperature,
        reasoningEffort: settings.reasoningEffort,
        structuredOutput: input.structuredOutput,
        promptMessages,
        responseContent: text,
        toolCalls: aggregate?.tool_calls?.length
          ? aggregate.tool_calls.map((tc: any) => ({ name: tc.name, args: tc.args }))
          : undefined,
        promptTokens: tokenUsage.prompt,
        completionTokens: tokenUsage.completion,
        totalTokens: tokenUsage.total,
        startedAt,
        completedAt,
        durationMs: completedAt - startedAt,
        timeToFirstTokenMs: firstTokenAt !== undefined ? firstTokenAt - startedAt : undefined,
      };

      this.emit({
        type: 'llm_call_end',
        phase: input.phase,
        callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        durationMs: trace.durationMs,
        timeToFirstTokenMs: trace.timeToFirstTokenMs,
        promptTokens: trace.promptTokens,
        completionTokens: trace.completionTokens,
        totalTokens: trace.totalTokens,
        responsePreview: trace.responseContent.substring(0, 200),
        toolCallCount: trace.toolCalls?.length ?? 0,
      });

      this.traces.push(trace);
      return { response: aggregate, text, trace };
    } catch (error) {
      const completedAt = Date.now();
      const errorMsg = error instanceof Error ? error.message : String(error);

      const trace: CollectedTrace = {
        phase: input.phase,
        callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        provider: this.provider,
        model: settings.model,
        temperature: settings.temperature,
        reasoningEffort: settings.reasoningEffort,
        structuredOutput: input.structuredOutput,
        promptMessages,
        responseContent: text,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        startedAt,
        completedAt,
        durationMs: completedAt - startedAt,
        timeToFirstTokenMs: firstTokenAt !== undefined ? firstTokenAt - startedAt : undefined,
        error: errorMsg,
      };

      this.emit({
        type: 'llm_call_end',
        phase: input.phase,
        callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        durationMs: trace.durationMs,
        error: errorMsg,
      });

      this.traces.push(trace);
      throw error;
    }
  }

  getTraces(): CollectedTrace[] {
    return this.traces;
  }

  private defaultExtract(response: any): { content: string; toolCalls?: any[]; raw?: any } {
    // withStructuredOutput response has {parsed, raw}
    if (response?.parsed !== undefined && response?.raw) {
      return {
        content: extractTextContent(response.raw.content) || JSON.stringify(response.parsed),
        toolCalls: response.raw.tool_calls,
        raw: response.raw,
      };
    }
    // Regular AIMessage
    return {
      content: extractTextContent(response?.content),
      toolCalls: response?.tool_calls,
      raw: response,
    };
  }
}
