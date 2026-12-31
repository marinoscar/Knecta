import { HttpException, Logger } from '@nestjs/common';
import { tools as openAITools } from '@langchain/openai';
import { tools as anthropicTools } from '@langchain/anthropic';
import { supportsWebSearch } from '../../../llm/web-search-support';
import { TYPE_ALIASES } from '../../../llm/types/provider-config.types';

const logger = new Logger('DataAgentWebSearch');

/**
 * Creates a provider-appropriate web search server tool.
 * Server-side tools are executed by the provider's API (OpenAI/Anthropic),
 * not by our code. Results are embedded in the response content.
 *
 * These tools are transparent to the mini-ReAct loop — they do NOT appear
 * in `response.tool_calls`, only in `response.content`.
 *
 * Null when the provider type has no web search. One tool is made per answer:
 * a refusal by the provider is remembered on it (`bindWebSearch`).
 */
export function createWebSearchTool(
  provider: string,
): Record<string, unknown> | null {
  if (!supportsWebSearch(provider)) return null;
  return (TYPE_ALIASES[provider] ?? provider) === 'anthropic'
    ? anthropicTools.webSearch_20250305({ maxUses: 5 })
    : openAITools.webSearch();
}

/** The tools whose provider refused them, one tool per answer. */
const refused = new WeakSet<object>();

export function webSearchRefused(tool: object | null | undefined): boolean {
  return !!tool && refused.has(tool);
}

/** Whether a prompt may still say that web search is there. */
export function offersWebSearch(tool: object | null | undefined): boolean {
  return !!tool && !refused.has(tool);
}

/**
 * A request the provider turned down as it was made: HTTP 400, 403 or 404, as
 * when an administrator of an Azure subscription blocked web search or the
 * model has none. Our own HTTP errors (the token budget) are never one.
 */
export function isWebSearchRefusal(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || error instanceof HttpException) return false;
  const e = error as { status?: unknown; response?: { status?: unknown } };
  const status = e.status ?? e.response?.status;
  return status === 400 || status === 403 || status === 404;
}

/**
 * `llm` with the web search tool bound; `llm` itself without a tool. Every
 * place that binds the tool goes through here (`invoke` and `stream` only).
 *
 * A refused call is made again without the tool. The tool counts as refused
 * only when that second call works, so an error that has another cause is
 * thrown as it is. Later calls of the answer then leave the tool out.
 * `retryWithoutTool: false` is for a call that is pointless without search:
 * the refusal is recorded and thrown.
 */
export function bindWebSearch(
  llm: any,
  tool: Record<string, unknown> | null | undefined,
  { retryWithoutTool = true }: { retryWithoutTool?: boolean } = {},
): any {
  if (!tool || typeof llm.bindTools !== 'function') return llm;
  const bound = llm.bindTools([tool]);

  const markRefused = (error: unknown) => {
    refused.add(tool);
    // The status only: a provider's message can quote the request
    const e = error as { status?: number; response?: { status?: number } };
    logger.warn(`web_search_refused status=${e.status ?? e.response?.status}`);
  };

  const call = async <T>(run: (model: any) => Promise<T>, options: { signal?: AbortSignal } | undefined): Promise<T> => {
    if (refused.has(tool)) return run(llm);
    try {
      return await run(bound);
    } catch (error) {
      if (options?.signal?.aborted || !isWebSearchRefusal(error)) throw error;
      if (!retryWithoutTool) {
        markRefused(error);
        throw error;
      }
      const result = await run(llm);
      markRefused(error);
      return result;
    }
  };

  const args = (input: unknown, options: unknown): unknown[] => (options === undefined ? [input] : [input, options]);

  return {
    invoke: (input: unknown, options?: { signal?: AbortSignal }) => call((model) => model.invoke(...args(input, options)), options),
    ...(typeof bound.stream === 'function'
      ? {
          stream: async (input: unknown, options?: { signal?: AbortSignal }) => {
            // A refusal shows when the stream is opened or at its first chunk: both are inside the retry
            const { iterator, head } = await call(async (model) => {
              const iterator: AsyncIterator<unknown> = (await model.stream(...args(input, options)))[Symbol.asyncIterator]();
              return { iterator, head: await iterator.next() };
            }, options);
            return (async function* () {
              if (head.done) return;
              try {
                yield head.value;
                yield* { [Symbol.asyncIterator]: () => iterator };
              } finally {
                await iterator.return?.();
              }
            })();
          },
        }
      : {}),
  };
}
