/**
 * One structured model call made outside a generation run, traced in one
 * `llm_traces` row linked to the semantic model. Shared by the suggestions
 * (SMS.2, #461) and the drafts (SMA.4, #622).
 *
 * The prompt and the answer are stored on the trace row only: never logged.
 */
import type { Logger } from '@nestjs/common';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Prisma } from '@prisma/client';
import type { ZodTypeAny } from 'zod';
import type { PhaseModelInfo } from '../../llm/llm.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { extractTextContent } from '../../data-agent/agent/utils/content-extractor';
import { invokeStructured } from '../agent/nodes/verify-model';
import { orAborted } from '../catalog/catalog-listing';
import { extractTokenUsage } from '../agent/utils';
import { contextWindowOf, type RegisteredModelFacts } from '../../llm/registered-model-facts';
import { TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { ContextCall, ContextExceedsModelWindowError, assertContextFits } from '../context/context-window';
import { lengthWithoutContext } from '../context/context-block';

export interface StructuredCallResult {
  candidate: unknown;
  traceId: string | null;
  /** Provider error: for the trace only, never logged or returned. */
  error?: string;
}

export interface TracedCallInput {
  modelId: string;
  llm: BaseChatModel;
  provider: string;
  info: PhaseModelInfo;
  /** Of the provider's models (`resolveSemanticModelAgentConfig`). */
  facts: readonly RegisteredModelFacts[];
  /** Phase of `agentConfigs.semanticModel` the call ran on. */
  phase: string;
  /** Also the name of the structured output. */
  purpose: string;
  schema: ZodTypeAny;
  prompt: string;
  /** The generation context the prompt starts with. */
  context?: string | null;
  /** Position among the calls of one request; default 0. */
  callIndex?: number;
  /** Stops the call, its retries included. */
  signal?: AbortSignal;
  /** What the call is, for the log line when its trace cannot be stored. */
  what: string;
}

/** The same model with calls that end with `signal`, also when the provider's client does not listen to it. */
function endingWith(signal: AbortSignal, llm: BaseChatModel): BaseChatModel {
  const stopping = (invoke: (input: any, options?: any) => Promise<any>) => (input: unknown, options?: object) => {
    signal.throwIfAborted();
    return orAborted(invoke(input, { ...options, signal }), signal);
  };
  return Object.assign(Object.create(llm), {
    invoke: stopping((input, options) => llm.invoke(input, options)),
    withStructuredOutput: (...args: Parameters<BaseChatModel['withStructuredOutput']>) => {
      const structured = llm.withStructuredOutput(...args);
      return { invoke: stopping((input, options) => structured.invoke(input, options)) };
    },
  });
}

/**
 * Throws `ContextExceedsModelWindowError` (422) when the context does not fit
 * the model: before the call when its window is known, else when the provider
 * refuses the prompt. At the daily cap of the person (#991) it throws too, and
 * there is no trace: nothing was sent. Any other provider error is returned.
 */
export async function tracedStructuredCall(
  prisma: Pick<PrismaService, 'llmTrace'>,
  logger: Pick<Logger, 'warn'>,
  input: TracedCallInput,
): Promise<StructuredCallResult> {
  const { modelId, provider, info, phase, purpose, schema, prompt } = input;
  const llm = input.signal ? endingWith(input.signal, input.llm) : input.llm;
  const contextCall: ContextCall = {
    phase,
    model: info?.model,
    windowTokens: contextWindowOf(provider, info?.model, input.facts),
    context: input.context,
    // A person asks for suggestions and drafts one after the other
    cache: true,
  };
  assertContextFits(contextCall, input.context, lengthWithoutContext(prompt, input.context));
  const startedAt = Date.now();
  let tooLarge: ContextExceedsModelWindowError | null = null;
  let candidate: unknown = null;
  let raw: any = null;
  let error: string | undefined;
  try {
    ({ candidate, raw } = await invokeStructured(llm, schema, purpose, prompt, contextCall));
  } catch (err) {
    if (err instanceof TokenBudgetExceededException) throw err;
    if (err instanceof ContextExceedsModelWindowError) tooLarge = err;
    error = err instanceof Error ? err.message : String(err);
  }
  const completedAt = Date.now();
  const usage = extractTokenUsage(raw ?? {});
  const toolCalls =
    Array.isArray(raw?.tool_calls) && raw.tool_calls.length > 0
      ? raw.tool_calls.map((tc: any) => ({ name: tc.name, args: tc.args }))
      : undefined;
  const data: Prisma.LlmTraceUncheckedCreateInput = {
    semanticModelId: modelId,
    phase,
    callIndex: input.callIndex ?? 0,
    purpose,
    provider: provider.slice(0, 30),
    model: (info.model ?? '').slice(0, 100),
    temperature: info.temperature ?? null,
    reasoningEffort: info.reasoningEffort,
    structuredOutput: true,
    promptMessages: [{ role: 'human', content: prompt }],
    responseContent: raw ? extractTextContent(raw.content) || '' : '',
    toolCalls: toolCalls as Prisma.InputJsonValue | undefined,
    promptTokens: usage.prompt,
    completionTokens: usage.completion,
    totalTokens: usage.total || usage.prompt + usage.completion,
    startedAt: new Date(startedAt),
    completedAt: new Date(completedAt),
    durationMs: completedAt - startedAt,
    error: error ?? null,
  };
  let traceId: string | null = null;
  try {
    traceId = (await prisma.llmTrace.create({ data, select: { id: true } }))?.id ?? null;
  } catch (err: any) {
    // Refused by its foreign key: the model was deleted meanwhile, and its traces with it.
    // Else ids only: the row holds the prompt
    if (err?.code !== 'P2003') logger.warn(`Could not store the LLM trace of a ${input.what} call on model ${modelId}: ${err?.code ?? err?.name ?? 'error'}`);
  }
  if (tooLarge) throw tooLarge;
  return { candidate, traceId, ...(error ? { error } : {}) };
}
