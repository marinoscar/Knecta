/**
 * LLM traces of a semantic model generation run (SMQ.3, #311).
 *
 * A LangChain callback handler bound to the run's graph: it sees every
 * chat-model call of every node (plain, structured output, retries) without
 * the nodes knowing about it, and writes one `llm_traces` row per call, linked
 * to the run (`semantic_model_run_id`). The phase comes from the graph node
 * that made the call (`phaseForNode`), the model, effort and temperature from
 * that phase's resolved settings.
 *
 * Prompts hold sample rows and column statistics from the warehouse: they are
 * stored on the trace row only, never logged. Logs carry the run id, call
 * index and phase.
 */
import { Logger } from '@nestjs/common';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { Prisma } from '@prisma/client';
import { traceErrorText } from '../../../llm/credential-redaction';
import type { PhaseModelInfo, SemanticModelPhaseKey } from '../../../llm/llm.service';
import { extractTextContent } from '../../../data-agent/agent/utils/content-extractor';
import { usageOfLlmOutput } from '../../utils/run-usage';
import { phaseForNode } from '../phase-models';

export interface SemanticModelTrace {
  phase: SemanticModelPhaseKey;
  callIndex: number;
  /** The graph node that made the call (`describe_datasets`, ...). */
  purpose: string;
  provider: string;
  model: string;
  temperature?: number;
  reasoningEffort: string | null;
  structuredOutput: boolean;
  promptMessages: Array<{ role: string; content: string }>;
  responseContent: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  error?: string;
}

/** Calls and tokens of one phase, for the run report (SMQ.2). */
export interface PhaseCallTotals {
  phase: SemanticModelPhaseKey;
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export type TraceRowWriter = (row: Prisma.LlmTraceUncheckedCreateInput) => Promise<unknown>;

interface OpenCall {
  callIndex: number;
  phase: SemanticModelPhaseKey;
  purpose: string;
  structuredOutput: boolean;
  promptMessages: Array<{ role: string; content: string }>;
  startedAt: number;
}

const MAX_PURPOSE = 100;

export class SemanticModelTracer extends BaseCallbackHandler {
  name = 'SemanticModelTracer';
  /**
   * Run the handlers inline, not on LangChain's background queue, so every
   * call is recorded (and its row write started) before the graph returns and
   * `flush()` is awaited. The handlers do no I/O themselves.
   */
  awaitHandlers = true;

  private readonly logger = new Logger(SemanticModelTracer.name);
  private callCounter = 0;
  private readonly open = new Map<string, OpenCall>();
  private readonly traces: SemanticModelTrace[] = [];
  private readonly writes: Promise<void>[] = [];
  private failedWrites = 0;

  constructor(
    private readonly runId: string,
    private readonly provider: string,
    /** Resolved settings per phase; `default` is the provider-level model. */
    private readonly phaseInfo: Partial<Record<SemanticModelPhaseKey, PhaseModelInfo>>,
    /** Writes one row; left out in tests that only read `getTraces()`. */
    private readonly writeRow?: TraceRowWriter,
  ) {
    super();
  }

  async handleChatModelStart(
    _llm: unknown,
    messages: any[][],
    runId: string,
    _parentRunId?: string,
    extraParams?: Record<string, unknown>,
    _tags?: string[],
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    const node = typeof metadata?.langgraph_node === 'string' ? metadata.langgraph_node : undefined;
    const options = (extraParams?.options ?? {}) as Record<string, unknown>;
    this.open.set(runId, {
      callIndex: this.callCounter++,
      phase: phaseForNode(node),
      purpose: (node ?? 'outside_graph').slice(0, MAX_PURPOSE),
      structuredOutput: !!options.ls_structured_output_format,
      promptMessages: (messages?.[0] ?? []).map(serializeMessage),
      startedAt: Date.now(),
    });
  }

  async handleLLMEnd(output: any, runId: string): Promise<void> {
    const call = this.take(runId);
    if (!call) return;
    const usage = usageOfLlmOutput(output);
    const generation = output?.generations?.[0]?.[0];
    const message = generation?.message;
    const toolCalls = Array.isArray(message?.tool_calls) && message.tool_calls.length > 0
      ? message.tool_calls.map((tc: any) => ({ name: tc.name, args: tc.args }))
      : undefined;
    this.record(call, {
      responseContent: extractTextContent(message?.content) || (generation?.text ?? ''),
      toolCalls,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
    });
  }

  async handleLLMError(error: unknown, runId: string): Promise<void> {
    const call = this.take(runId);
    if (!call) return;
    this.record(call, {
      responseContent: '',
      promptTokens: 0,
      completionTokens: 0,
      error: traceErrorText(error),
    });
  }

  /** Every call traced so far, in call order. */
  getTraces(): SemanticModelTrace[] {
    return [...this.traces].sort((a, b) => a.callIndex - b.callIndex);
  }

  /** Calls and tokens per phase, in the order the phases were first called. */
  phaseTotals(): PhaseCallTotals[] {
    const byPhase = new Map<SemanticModelPhaseKey, PhaseCallTotals>();
    for (const t of this.getTraces()) {
      const row = byPhase.get(t.phase) ?? {
        phase: t.phase, llmCalls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0,
      };
      row.llmCalls += 1;
      row.promptTokens += t.promptTokens;
      row.completionTokens += t.completionTokens;
      row.totalTokens += t.totalTokens;
      byPhase.set(t.phase, row);
    }
    return [...byPhase.values()];
  }

  /** Waits for every row write; resolves to the number that failed. */
  async flush(): Promise<{ written: number; failed: number }> {
    await Promise.all(this.writes);
    return { written: this.writes.length - this.failedWrites, failed: this.failedWrites };
  }

  private take(runId: string): OpenCall | undefined {
    const call = this.open.get(runId);
    this.open.delete(runId);
    return call;
  }

  private record(
    call: OpenCall,
    result: Pick<SemanticModelTrace, 'responseContent' | 'toolCalls' | 'promptTokens' | 'completionTokens' | 'error'>,
  ): void {
    const completedAt = Date.now();
    const info = this.phaseInfo[call.phase] ?? this.phaseInfo.default;
    const trace: SemanticModelTrace = {
      phase: call.phase,
      callIndex: call.callIndex,
      purpose: call.purpose,
      provider: this.provider,
      model: info?.model ?? '',
      temperature: info?.temperature,
      reasoningEffort: info?.reasoningEffort ?? null,
      structuredOutput: call.structuredOutput,
      promptMessages: call.promptMessages,
      ...result,
      totalTokens: result.promptTokens + result.completionTokens,
      startedAt: call.startedAt,
      completedAt,
      durationMs: completedAt - call.startedAt,
    };
    this.traces.push(trace);
    if (this.writeRow) {
      this.writes.push(
        this.writeRow(traceRow(this.runId, trace)).then(
          () => undefined,
          (err) => {
            this.failedWrites += 1;
            // Ids only: the row holds prompts with warehouse samples.
            this.logger.warn(
              `Could not store LLM trace ${trace.callIndex} (${trace.phase}) of run ${this.runId}: ${err?.code ?? err?.name ?? 'error'}`,
            );
          },
        ),
      );
    }
  }
}

/** The `llm_traces` row of one call of run `runId`. */
export function traceRow(runId: string, trace: SemanticModelTrace): Prisma.LlmTraceUncheckedCreateInput {
  return {
    semanticModelRunId: runId,
    phase: trace.phase,
    callIndex: trace.callIndex,
    purpose: trace.purpose,
    provider: trace.provider.slice(0, 30),
    model: trace.model.slice(0, 100),
    temperature: trace.temperature ?? null,
    reasoningEffort: trace.reasoningEffort,
    structuredOutput: trace.structuredOutput,
    promptMessages: trace.promptMessages,
    responseContent: trace.responseContent,
    toolCalls: trace.toolCalls ? (trace.toolCalls as unknown as Prisma.InputJsonValue) : undefined,
    promptTokens: trace.promptTokens,
    completionTokens: trace.completionTokens,
    totalTokens: trace.totalTokens,
    startedAt: new Date(trace.startedAt),
    completedAt: new Date(trace.completedAt),
    durationMs: trace.durationMs,
    error: trace.error ?? null,
  };
}

function serializeMessage(msg: any): { role: string; content: string } {
  const role = typeof msg?._getType === 'function' ? msg._getType() : String(msg?.role ?? 'unknown');
  const parts: unknown = msg?.content ?? '';
  // Text blocks (a context marked for the prompt cache) are stored as the one text the model reads
  const isText = (p: any): p is { type: 'text'; text: string } => p?.type === 'text' && typeof p.text === 'string';
  const content =
    typeof parts === 'string' ? parts : Array.isArray(parts) && parts.every(isText) ? parts.map((p) => p.text).join('') : JSON.stringify(parts);
  return { role, content };
}
