/**
 * Describe one profiled table with the `describe` model (SMQ.6, #314).
 *
 * Columns go in batches of `columnsPerCall`, each with the table summary
 * repeated. Each call asks for structured output validated with Zod. A call
 * that throws (provider error) or an answer that fails the schema is retried
 * once, with the validation error fed back; a second failure fails the table
 * with a reason code. Columns still missing after the retry are filled by
 * code and listed for review, never dropped. Field names the model invents
 * are discarded and counted.
 */
import { replyRefused } from '../../../llm/output-limit';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { isRefusedKey } from '../../../llm/provider-failure';
import { extractJson, extractTokenUsage } from '../utils';
import { contextText, type PromptContext } from '../../context/context-block';
import { acceptProposedFormat } from '../osi/number-format-proposal';
import type { StoredNumberFormat } from '../osi/number-format-value';
import { ContextCall, PhaseWindow, endsAllCalls, runWithContext } from '../../context/context-window';
import type { OSIDataset } from '../osi/types';
import { describedValues, type TableProfile } from '../profile/table-profile';
import { batchColumns, buildDescribeDatasetPrompt } from '../prompts/describe-dataset-prompt';
import {
  DescribeField,
  DescribeOutput,
  DescribeOutputSchema,
  NeedsReview,
  acceptFieldInstructions,
  buildDataset,
  validateDescribeAnswer,
} from './describe-output';

export interface DescribeTableOptions {
  databaseName: string;
  /** The connection and its engine, in a run with several sources. */
  connection?: string;
  /** The name of the dataset, when it is not that of the table. */
  datasetName?: string;
  modelName: string;
  /** The generation context (and run instructions) for this table. */
  instructions?: PromptContext;
  /** What SQL does with the table and these columns, as a block of the prompt (#1348). */
  usageOf?: (columns: string[]) => string;
  columnsPerCall: number;
  /** The model of the phase and its context window. */
  window?: PhaseWindow;
  /** Other calls of the run share the context: mark it for the prompt cache. */
  cacheContext?: boolean;
}

export interface DescribeStats {
  calls: number;
  batches: number;
  retries: number;
  droppedNames: number;
  tokens: { prompt: number; completion: number; total: number };
}

/** NF.6: proposed number formats that were stored, and those dropped whole. */
export interface NumberFormatTally {
  accepted: number;
  dropped: number;
}

export type DescribeTableResult =
  | ({ ok: true; dataset: OSIDataset; needsReview: NeedsReview[]; numberFormats: NumberFormatTally } & DescribeStats)
  | ({ ok: false; reasonCode: 'llm_error' | 'llm_key_refused' | 'invalid_response'; message: string } & DescribeStats);

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p: any) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).join('');
  }
  return content == null ? '' : JSON.stringify(content);
}

/** The answer a raw message carries: a tool call's arguments, else JSON in its text. */
export function candidateFromRaw(raw: any): unknown {
  if (replyRefused(raw)) return null;
  const call = raw?.tool_calls?.[0];
  if (call && call.args && typeof call.args === 'object') return call.args;
  return extractJson(textOf(raw?.content));
}

/**
 * One model call. Structured output when the model supports it (the raw
 * message is kept so a schema-invalid answer can still be read and its error
 * fed back); plain text with a JSON object otherwise. Throws on a provider error.
 */
export async function invokeDescribe(llm: BaseChatModel, prompt: string, call?: ContextCall): Promise<{ candidate: unknown; raw: any }> {
  let structured: { invoke: (input: unknown) => Promise<any> } | null = null;
  try {
    structured = llm.withStructuredOutput(DescribeOutputSchema, { name: 'describe_dataset', includeRaw: true }) as any;
  } catch {
    structured = null; // the model has no tool calling: plain text with JSON
  }
  if (structured) {
    const result = await runWithContext(llm, prompt, call, (message) => structured!.invoke([message]));
    return { candidate: result?.parsed ?? candidateFromRaw(result?.raw), raw: result?.raw };
  }
  const raw = await runWithContext(llm, prompt, call, (message) => llm.invoke([message]));
  return { candidate: candidateFromRaw(raw), raw };
}

export async function describeTable(
  llm: BaseChatModel,
  profile: TableProfile,
  opts: DescribeTableOptions,
): Promise<DescribeTableResult> {
  const stats: DescribeStats = {
    calls: 0,
    batches: 0,
    retries: 0,
    droppedNames: 0,
    tokens: { prompt: 0, completion: 0, total: 0 },
  };
  const addTokens = (raw: any) => {
    const t = extractTokenUsage(raw ?? {});
    stats.tokens.prompt += t.prompt;
    stats.tokens.completion += t.completion;
    stats.tokens.total += t.total;
  };

  const batches = batchColumns(profile.columns, opts.columnsPerCall);
  const contextCall: ContextCall = {
    phase: 'describe',
    ...opts.window,
    context: opts.instructions,
    cache: opts.cacheContext || batches.length > 1,
  };
  stats.batches = batches.length;
  let datasetPart: DescribeOutput['dataset'] | null = null;
  const fields: DescribeField[] = [];

  for (const batch of batches) {
    const names = batch.columns.map((c) => c.name);
    let previousError: string | undefined;
    let accepted: DescribeOutput | null = null;

    for (let attempt = 1; attempt <= 2 && !accepted; attempt++) {
      if (attempt === 2) stats.retries++;
      const prompt = buildDescribeDatasetPrompt({
        profile,
        databaseName: opts.databaseName,
        connection: opts.connection,
        modelName: opts.modelName,
        batch,
        context: opts.instructions,
        usage: opts.usageOf?.(names),
        previousError,
      });
      let call: { candidate: unknown; raw: any };
      try {
        stats.calls++;
        call = await invokeDescribe(llm, prompt, contextCall);
      } catch (err) {
        // Another try cannot make the context fit: the run fails with the numbers
        if (endsAllCalls(err)) throw err;
        if (attempt === 2) {
          if (isRefusedKey(err)) return { ok: false, reasonCode: 'llm_key_refused', message: 'The AI provider refused the key', ...stats };
          return { ok: false, reasonCode: 'llm_error', message: `The model call failed twice (${(err as Error)?.name ?? 'error'})`, ...stats };
        }
        previousError = undefined; // a transient error: ask the same again
        continue;
      }
      addTokens(call.raw);

      const validation = validateDescribeAnswer(call.candidate, names);
      if (validation.ok) {
        stats.droppedNames += validation.unknownFields.length;
        accepted = validation.value;
      } else if (attempt === 1) {
        previousError = call.candidate == null ? 'The answer was not a JSON object.' : validation.error;
      } else if (validation.value) {
        // Schema-valid but some columns missing after the retry: keep what
        // was described; code fills the rest and lists them for review.
        accepted = validation.value;
      } else {
        const issues = (call.candidate == null ? 'no JSON object' : `${validation.error.split('; ').length} schema issue(s)`);
        return {
          ok: false,
          reasonCode: 'invalid_response',
          message: `The answer did not match the output schema after one retry (${issues}; batch ${batch.index} of ${batch.count})`,
          ...stats,
        };
      }
    }
    if (!accepted) {
      return { ok: false, reasonCode: 'llm_error', message: 'The model call failed twice', ...stats };
    }
    if (!datasetPart) datasetPart = accepted.dataset;
    fields.push(...accepted.fields);
  }

  const { formats, tally } = acceptedFormats(profile, fields, contextText(opts.instructions));
  const { dataset, needsReview } = buildDataset(
    { ...profile, name: opts.datasetName ?? profile.name },
    opts.databaseName,
    { dataset: datasetPart ?? { name: profile.name, label: '', description: null, synonyms: [], instructions: null }, fields },
    formats,
    acceptedInstructions(profile, fields),
  );
  return { ok: true, dataset, needsReview, numberFormats: tally, ...stats };
}

/** The field instructions to store, by lower-case column name (#1556). */
function acceptedInstructions(profile: TableProfile, fields: DescribeField[]): Map<string, string> {
  const columns = new Map(profile.columns.map((c) => [c.name.toLowerCase(), c]));
  const accepted = new Map<string, string>();
  for (const field of fields) {
    const key = field.name.toLowerCase();
    const column = columns.get(key);
    const instructions = column && acceptFieldInstructions(field.instructions, describedValues(column));
    if (instructions) accepted.set(key, instructions);
  }
  return accepted;
}

/** NF.6: what of the proposed number formats the column's evidence and the context bear out. */
function acceptedFormats(profile: TableProfile, fields: DescribeField[], context: string) {
  const columns = new Map(profile.columns.map((c) => [c.name.toLowerCase(), c]));
  const formats = new Map<string, StoredNumberFormat>();
  const tally: NumberFormatTally = { accepted: 0, dropped: 0 };
  for (const field of fields) {
    const column = columns.get(field.name.toLowerCase());
    if (!column || field.number_format === null || field.number_format === undefined) continue;
    const format = acceptProposedFormat(field.number_format, {
      context,
      texts: [column.name, column.comment],
      numeric: column.kind === 'numeric',
      min: column.min,
      max: column.max,
    });
    if (format) formats.set(column.name.toLowerCase(), format);
    tally[format ? 'accepted' : 'dropped'] += 1;
  }
  return { formats, tally };
}
