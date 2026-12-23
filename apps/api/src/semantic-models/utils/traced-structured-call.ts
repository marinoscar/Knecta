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
import { extractTokenUsage } from '../agent/utils';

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
  /** Phase of `agentConfigs.semanticModel` the call ran on. */
  phase: string;
  /** Also the name of the structured output. */
  purpose: string;
  schema: ZodTypeAny;
  prompt: string;
  /** Position among the calls of one request; default 0. */
  callIndex?: number;
  /** What the call is, for the log line when its trace cannot be stored. */
  what: string;
}

export async function tracedStructuredCall(
  prisma: Pick<PrismaService, 'llmTrace'>,
  logger: Pick<Logger, 'warn'>,
  input: TracedCallInput,
): Promise<StructuredCallResult> {
  const { modelId, llm, provider, info, phase, purpose, schema, prompt } = input;
  const startedAt = Date.now();
  let candidate: unknown = null;
  let raw: any = null;
  let error: string | undefined;
  try {
    ({ candidate, raw } = await invokeStructured(llm, schema, purpose, prompt));
  } catch (err) {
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
    // Ids only: the row holds the prompt
    logger.warn(`Could not store the LLM trace of a ${input.what} call on model ${modelId}: ${err?.code ?? err?.name ?? 'error'}`);
  }
  return { candidate, traceId, ...(error ? { error } : {}) };
}
