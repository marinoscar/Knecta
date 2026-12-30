/**
 * SMC.7 (#642), SCE.5 (#1339): a context that does not fit the model is an
 * error with the numbers, never a text cut in the middle.
 *
 * `runWithContext` is the one way an AI step sends a prompt that starts with
 * the context block: it checks the size against the model's window when that
 * is known, marks the part of the block that is the same in every call for the
 * provider's prompt cache where the provider needs a mark, and turns a
 * provider's refusal for size into the same error.
 */
import { HttpException, HttpStatus } from '@nestjs/common';
import { HumanMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { contextLength, lengthWithoutContext, prefixLength, splitAfterContext, type PromptContext } from './context-block';

export const CONTEXT_EXCEEDS_MODEL_WINDOW = 'CONTEXT_EXCEEDS_MODEL_WINDOW';

/** Knecta ships no tokenizer: 4 characters are counted as one token. */
export const ESTIMATE_METHOD = 'characters_per_4';
export const estimateContextTokens = (characters: number): number => Math.ceil(characters / 4);

/** The model a phase answers on, and its context window (null when unknown). */
export interface PhaseWindow {
  phase: string;
  model?: string | null;
  windowTokens?: number | null;
  /** What the window keeps for the answer. */
  outputTokens?: number;
}

/** What a call with a context needs besides its prompt. */
export interface ContextCall extends PhaseWindow {
  /** The context the prompt starts with. */
  context: PromptContext;
  /**
   * More calls with the same context are likely within minutes: worth writing
   * to a prompt cache that charges for the write.
   */
  cache?: boolean;
}

/** A call that does not fit the window of its model. */
export interface PromptTooLargeDetails {
  phase: string;
  model: string | null;
  contextTokens: number;
  /** Estimate of the whole prompt, the context included. */
  promptTokens: number;
  /** Null when only the provider knows the limit it refused the prompt for. */
  modelWindowTokens: number | null;
  refusedByProvider: boolean;
}

/** What goes to every call, the notes and the general sections, is over what a call gives to the context. */
export interface GeneralTooLargeDetails {
  generalTokens: number;
  budgetTokens: number;
  window: number;
}

export type ContextWindowDetails = PromptTooLargeDetails | GeneralTooLargeDetails;

const count = (n: number) => n.toLocaleString('en-US');

function promptTooLarge(details: PromptTooLargeDetails): string {
  const model = details.model ? `the model ${details.model}` : 'the configured model';
  const limit =
    details.modelWindowTokens !== null
      ? `${model} reads at most ${count(details.modelWindowTokens)} tokens in one call`
      : `the provider refused the prompt as too long for ${model}`;
  return (
    `The context does not fit the AI model of the ${details.phase} step: the context of this call is about ${count(details.contextTokens)} tokens, ` +
    `the whole prompt about ${count(details.promptTokens)}, and ${limit}. ` +
    'Shorten the context, or configure a model with a larger window.'
  );
}

/** Which part is too large, for the sentence of the error. */
export type LargestPart = 'notes' | 'files';

function generalTooLarge({ generalTokens, budgetTokens, window }: GeneralTooLargeDetails, largest: LargestPart): string {
  const [part, advice] =
    largest === 'notes'
      ? ['The text you typed is too large', 'Shorten your text, or move the parts about single tables into a file']
      : ['The parts of your files that name no table are too large', 'Remove a file, or shorten the text that is about no table'];
  return (
    `${part}: together, your text and these parts go to every step and are about ${count(generalTokens)} tokens, ` +
    `and a call has room for ${count(budgetTokens)} (the AI model reads at most ${count(window)} tokens in one call). ` +
    `${advice}, or configure a model with a larger window.`
  );
}

/** 422 on a request; on a run, the reason it failed. Holds numbers only, never the text. */
export class ContextExceedsModelWindowError extends HttpException {
  readonly code = CONTEXT_EXCEEDS_MODEL_WINDOW;

  constructor(
    readonly details: ContextWindowDetails,
    largest: LargestPart = 'files',
  ) {
    super(
      {
        code: CONTEXT_EXCEEDS_MODEL_WINDOW,
        message: 'generalTokens' in details ? generalTooLarge(details, largest) : promptTooLarge(details),
        details,
      },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
    this.name = 'ContextExceedsModelWindowError';
  }
}

/**
 * Throws when a context and a prompt of `promptCharacters` (without the
 * context) are over a known window. A prompt that is too long on its own is
 * not the context's fault and goes to the provider as before.
 */
export function assertContextFits(window: PhaseWindow, context: PromptContext, promptCharacters: number): void {
  const characters = contextLength(context);
  if (characters === 0 || !window.windowTokens) return;
  const own = estimateContextTokens(promptCharacters);
  const contextTokens = estimateContextTokens(characters);
  if (own > window.windowTokens || own + contextTokens <= window.windowTokens) return;
  throw new ContextExceedsModelWindowError({
    phase: window.phase,
    model: window.model ?? null,
    contextTokens,
    promptTokens: own + contextTokens,
    modelWindowTokens: window.windowTokens,
    refusedByProvider: false,
  });
}

const TOO_LONG =
  /context[ _]length[ _]exceeded|maximum context length|prompt is too long|input is too long|exceeds? (?:the )?(?:model'?s? )?context (?:window|limit|length)|request_too_large|max(?:imum)? tokens of \d+ exceeded/i;

/** A provider's refusal because of the size of the prompt. */
export function isPromptTooLongError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown; message?: unknown; error?: { code?: unknown; type?: unknown } };
  if (e.name === 'ContextOverflowError') return true;
  return [e.code, e.error?.code, e.error?.type, e.message].some((v) => typeof v === 'string' && TOO_LONG.test(v));
}

/** Share of a refused prompt from which the context is named as the cause. */
const CONTEXT_SHARE_OF_REFUSAL = 0.1;

/** A shorter prefix is under every provider's minimum for a cached one. */
const MIN_CACHED_CHARACTERS = 2_048;

/** The chat model under `bind()` and `withConfig()`. */
function baseModel(llm: unknown): any {
  let m = llm as any;
  for (let i = 0; i < 5 && m?.bound; i++) m = m.bound;
  return m;
}

/**
 * Only the Anthropic API needs a mark on the block to cache it. OpenAI caches
 * a repeated prefix by itself, and the other providers get the plain text.
 */
export function marksPromptCache(llm: unknown): boolean {
  const m = baseModel(llm);
  return typeof m?._llmType === 'function' && m._llmType() === 'anthropic';
}

/** True when a call with this context writes to and reads from a marked prompt cache. */
export function usesMarkedCache(llm: unknown, context: PromptContext): boolean {
  return prefixLength(context) >= MIN_CACHED_CHARACTERS && marksPromptCache(llm);
}

/** The prompt as one message; its text is the prompt, whether or not the context is marked for the cache. */
export function promptMessage(llm: unknown, prompt: string, call?: ContextCall): HumanMessage {
  const split = call?.cache && usesMarkedCache(llm, call.context) ? splitAfterContext(prompt, call.context) : null;
  if (!split) return new HumanMessage(prompt);
  return new HumanMessage({
    content: [
      { type: 'text', text: split.prefix, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: split.rest },
    ],
  });
}

/**
 * A model call of a run or a job failed in a way every later call would too:
 * the context does not fit the model, or the person reached their daily cap
 * (#991). Rethrow it: the work ends with its code, with no other try and no
 * result without the model's part.
 */
export const endsAllCalls = (err: unknown): err is ContextExceedsModelWindowError | TokenBudgetExceededException =>
  err instanceof ContextExceedsModelWindowError || err instanceof TokenBudgetExceededException;

/** Check, mark, send with `send`, and name the context when the provider refuses the size. */
export async function runWithContext<T>(
  llm: BaseChatModel,
  prompt: string,
  call: ContextCall | undefined,
  send: (message: HumanMessage) => Promise<T>,
): Promise<T> {
  const own = lengthWithoutContext(prompt, call?.context);
  if (call) assertContextFits(call, call.context, own);
  if (typeof call?.context === 'object') call.context?.onCall?.();
  try {
    return await send(promptMessage(llm, prompt, call));
  } catch (err) {
    const characters = contextLength(call?.context);
    if (call && characters > 0 && characters >= prompt.length * CONTEXT_SHARE_OF_REFUSAL && isPromptTooLongError(err)) {
      throw new ContextExceedsModelWindowError({
        phase: call.phase,
        model: call.model ?? null,
        contextTokens: estimateContextTokens(characters),
        promptTokens: estimateContextTokens(prompt.length),
        modelWindowTokens: call.windowTokens ?? null,
        refusedByProvider: true,
      });
    }
    throw err;
  }
}
