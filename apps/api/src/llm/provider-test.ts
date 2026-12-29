import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, type StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import type { ToolCallingModel } from './llm.service';
import { isOutputLimitError, outputLimitReached } from './output-limit';
import { isToolCallShapeError } from './tool-calling-errors';
import type { StructuredOutputWay } from './own-server/config';
import { secretTexts } from './provider-secrets';
import type { ProviderType } from './types/provider-config.types';

/**
 * The provider test (#849): can the provider be reached, does it give a
 * structured reply, does it call a function tool. The last two are the call
 * shapes the agents depend on; a provider can answer a plain question and
 * refuse both.
 */

/** Time limit of one check, its retries included. */
export const PROVIDER_CHECK_TIMEOUT_MS = 30_000;
/** Time limit of the whole test: it is stored and answered before the budget of the request ends (#828). */
export const PROVIDER_TEST_TIMEOUT_MS = 45_000;
/** Most output tokens of one check call: small, but room for a model that reasons first. */
export const PROVIDER_CHECK_MAX_OUTPUT_TOKENS = 2_000;
/** Longest message stored and returned. */
const MAX_MESSAGE_LENGTH = 500;

export interface ProviderCheck {
  status: 'passed' | 'failed' | 'skipped';
  /** Why a check failed or was skipped, or what a pass depended on. */
  message?: string;
}

/** Stored as `llm_providers.last_test_checks`. */
export type ProviderTestChecks = Record<'connection' | 'structuredOutput' | 'toolCalling', ProviderCheck>;

export interface ProviderTestResult {
  /** The result of `connection` alone. */
  success: boolean;
  message: string;
  checks: ProviderTestChecks;
  /** `openai_compatible`: the way to ask for a structured reply that works, when the configured one does not. */
  structuredOutputProposal?: StructuredOutputWay;
}

/** Builds the model of each check; a model that cannot be built fails its own check. */
export interface ProviderTestModels {
  connection(): Promise<BaseChatModel>;
  /** The Data Agent's `router` model. */
  structuredOutput(): Promise<BaseChatModel>;
  /** The Data Agent's `research_scope` model for function tools (#848). */
  toolCalling(): Promise<ToolCallingModel>;
  /** `openai_compatible`: the same model with each other way to ask for a structured reply, in the order to try. */
  otherStructuredOutput?: Array<{ way: StructuredOutputWay; model(): Promise<BaseChatModel> }>;
  /** What an administrator can do about a failed check. */
  advice?: Partial<Record<'structuredOutput' | 'toolCalling', string>>;
  /** Set when there is no model to ask: only whether the provider answers is checked. Returns the message of a pass. */
  reachability?(signal: AbortSignal): Promise<string>;
}

/** A reason of our own, shown as written. */
class CheckFailure extends Error {}

const CUT_MESSAGE = `The reply was cut at ${PROVIDER_CHECK_MAX_OUTPUT_TOKENS} output tokens before it was complete.`;

const CONNECTED = 'Connection successful';

const TEST_ENDED = `the whole test may take ${PROVIDER_TEST_TIMEOUT_MS / 1000} seconds`;

export const structuredReplySchema = z.object({ ok: z.boolean() });

const echoTool = new DynamicStructuredTool({
  name: 'echo',
  description: 'Returns the text it is given.',
  schema: z.object({ text: z.string() }),
  func: async ({ text }: { text: string }) => text,
  // Erased config, as in concept-tools.ts: the inferred type is too deep for the compiler
} as never) as unknown as StructuredToolInterface;

/**
 * Runs the checks in order, all within the time limit of the test. Without a
 * connection the other two are not run.
 */
export async function runProviderChecks(
  models: ProviderTestModels,
  redact: (text: string) => string,
): Promise<ProviderTestResult> {
  const endsAt = Date.now() + PROVIDER_TEST_TIMEOUT_MS;
  const connection = await runCheck(redact, endsAt, async (signal) => {
    if (models.reachability) return models.reachability(signal);
    const model = await models.connection();
    await model.invoke('Say "hello" in one word.', { signal });
  });
  if (connection.status !== 'passed') {
    const skipped: ProviderCheck = { status: 'skipped', message: 'Not run: the connection failed.' };
    return {
      success: false,
      message: connection.message ?? 'Connection failed',
      checks: { connection, structuredOutput: skipped, toolCalling: { ...skipped } },
    };
  }
  if (models.reachability) {
    const skipped: ProviderCheck = { status: 'skipped', message: 'Not run: the provider has no model yet.' };
    return {
      success: true,
      message: connection.message ?? CONNECTED,
      checks: { connection, structuredOutput: skipped, toolCalling: { ...skipped } },
    };
  }
  const structuredOutput = await runCheck(redact, endsAt, async (signal) => askForStructure(await models.structuredOutput(), signal));
  const toolCalling = await runCheck(redact, endsAt, async (signal) => {
    const { model, withoutReasoning } = await models.toolCalling();
    try {
      await callEcho(model, signal);
      return undefined;
    } catch (error) {
      // As the scope stage does (#848): tools refused together with a reasoning effort, once without it
      if (!withoutReasoning || !isToolCallShapeError(error)) throw error;
      await callEcho(withoutReasoning, signal);
      return 'Passed without reasoning: the model does not accept tools together with reasoning.';
    }
  });

  let structuredOutputProposal: StructuredOutputWay | undefined;
  if (structuredOutput.status === 'failed') {
    let nothingWorks = true;
    for (const { way, model } of models.otherStructuredOutput ?? []) {
      const other = await runCheck(redact, endsAt, async (signal) => askForStructure(await model(), signal));
      if (other.status === 'passed') {
        structuredOutputProposal = way;
        break;
      }
      // One that ran out of time says nothing
      if (other.status === 'skipped') nothingWorks = false;
    }
    if (structuredOutputProposal) addAdvice(structuredOutput, `It works with "${structuredOutputProposal}": choose that for structured replies.`);
    else if (nothingWorks) addAdvice(structuredOutput, models.advice?.structuredOutput);
  }
  if (toolCalling.status === 'failed') addAdvice(toolCalling, models.advice?.toolCalling);
  return {
    success: true,
    message: CONNECTED,
    checks: { connection, structuredOutput, toolCalling },
    ...(structuredOutputProposal ? { structuredOutputProposal } : {}),
  };
}

/** Our own sentence is never the part that is cut. */
function addAdvice(check: ProviderCheck, advice: string | undefined): void {
  if (advice) check.message = `${(check.message ?? '').slice(0, MAX_MESSAGE_LENGTH - advice.length - 1)} ${advice}`.trim();
}

async function askForStructure(model: BaseChatModel, signal: AbortSignal): Promise<void> {
  const reply = await model
    .withStructuredOutput(structuredReplySchema, { name: 'provider_test', includeRaw: true })
    .invoke('Reply with ok set to true.', { signal });
  if (!reply.parsed) {
    throw new CheckFailure(outputLimitReached(reply.raw) ? CUT_MESSAGE : 'The model did not reply in the requested structure.');
  }
}

async function callEcho(model: BaseChatModel, signal: AbortSignal): Promise<void> {
  if (typeof model.bindTools !== 'function') throw new CheckFailure('This model does not support function tools.');
  const reply = (await model
    .bindTools([echoTool])
    .invoke('Call the echo tool with the text "hello".', { signal })) as AIMessage;
  if (reply.tool_calls?.some((call) => call.name === echoTool.name)) return;
  throw new CheckFailure(outputLimitReached(reply) ? CUT_MESSAGE : 'The model did not call the tool it was asked to call.');
}

/**
 * One check within its time limit, or within what the test has left when that
 * is less. `check` returns a note for a pass, or nothing. A check that the end
 * of the test cut short says nothing about the provider: `skipped`, not `failed`.
 */
async function runCheck(
  redact: (text: string) => string,
  endsAt: number,
  check: (signal: AbortSignal) => Promise<string | void>,
): Promise<ProviderCheck> {
  const controller = new AbortController();
  const limitMs = Math.min(PROVIDER_CHECK_TIMEOUT_MS, endsAt - Date.now());
  if (limitMs <= 0) return { status: 'skipped', message: `Not run: ${TEST_ENDED}.` };
  const cutShort = limitMs < PROVIDER_CHECK_TIMEOUT_MS;
  let outOfTime = false;
  let timer: NodeJS.Timeout | undefined;
  // Raced as well as aborted: the limit holds for a client that does not stop on the signal
  const timeLimit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      outOfTime = true;
      reject(new CheckFailure(`No reply within ${PROVIDER_CHECK_TIMEOUT_MS / 1000} seconds.`));
      controller.abort();
    }, limitMs);
  });
  try {
    const message = await Promise.race([check(controller.signal), timeLimit]);
    return message ? { status: 'passed', message } : { status: 'passed' };
  } catch (error) {
    if (outOfTime && cutShort) {
      return { status: 'skipped', message: `Not finished: ${TEST_ENDED}, and no reply came in the ${Math.ceil(limitMs / 1000)} seconds left.` };
    }
    return { status: 'failed', message: failureMessage(error, redact) };
  } finally {
    clearTimeout(timer);
  }
}

function failureMessage(error: unknown, redact: (text: string) => string): string {
  if (isOutputLimitError(error)) return CUT_MESSAGE;
  const text = error instanceof Error ? error.message : '';
  // Redacted before it is cut: a cut key would no longer be recognised
  return redact(text.slice(0, 20 * MAX_MESSAGE_LENGTH)).slice(0, MAX_MESSAGE_LENGTH) || 'The provider returned an error without a message.';
}

/**
 * Takes the provider's credentials out of a text (#849): each secret of its
 * config, as stored, trimmed or URL-encoded, and the shortened key some
 * providers quote back (`sk-ab***wxyz`).
 */
export function credentialRedactor(type: ProviderType, config: Record<string, unknown>): (text: string) => string {
  const secrets = secretTexts(type, config)
    .flatMap((value) => [value, value.trim(), encodeURIComponent(value.trim())])
    // Longest first, so that no part of a longer form is left
    .sort((a, b) => b.length - a.length);
  return (text) =>
    secrets.reduce((redacted, secret) => redacted.split(secret).join('[hidden]'), text).replace(/[\w-]*\*{3,}[\w-]*/g, '[hidden]');
}
