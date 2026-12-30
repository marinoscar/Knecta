/**
 * The one repair of `check_metrics` (#563): metrics whose formula the warehouse
 * refused (`query_failed`, not transient) go back to the model together, each
 * with its warehouse error, in one structured call.
 *
 * The code decides whether to take a repaired formula: it must use exactly the
 * columns of the original and pass every static check and the dry run again.
 * Otherwise the metric stays rejected with its first outcome. A failed call
 * changes nothing and never fails the run, except one whose context does not
 * fit the model. The error texts can quote a
 * warehouse value: they are in the prompt only, never in evidence, state, the
 * report or a log.
 *
 * #673: the error of a metric whose dry run read a query dataset is not the
 * message of the database, which can quote the person's query. It is the kind
 * and the code of the error (`dry-run-error-kind.ts`), put in its place where
 * the dry run fails (`dryRunMetric`), so the message never reaches this file.
 */
import { z } from 'zod';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { candidateFromRaw } from '../describe/describe-table';
import { buildRepairMetricsPrompt } from '../prompts/repair-metrics-prompt';
import { extractTokenUsage } from '../utils';
import type { PromptContext } from '../../context/context-block';
import { ContextCall, PhaseWindow, endsAllCalls, runWithContext } from '../../context/context-window';
import { CheckMetricsOptions, checkMetric, MetricCheckContext, MetricOutcome, ProposedMetric, resolvedColumns } from './metric-checks';
import { MAX_EXPRESSION_LENGTH } from './propose-metrics-output';

/** Most characters of one warehouse error in the prompt. */
export const MAX_REPAIR_ERROR_LENGTH = 500;

export const RepairMetricsOutputSchema = z.object({
  metrics: z
    .array(
      z.object({
        name: z.string().describe('Name of the metric, exactly as given'),
        expression: z.string().max(MAX_EXPRESSION_LENGTH).describe('The corrected aggregate expression'),
      }),
    )
    .describe('The corrected metrics; leave out a metric that cannot be corrected'),
});

export interface RepairMetricsInput {
  llm: BaseChatModel;
  /** The engine in plain words (`Snowflake`), or null when unknown. */
  engine: string | null;
  proposals: ProposedMetric[];
  /** With several sources: the engine of each metric by its name, instead of `engine`. */
  engineOf?: (outcome: MetricOutcome) => string | null;
  /** Outcome of each proposal, in the same order. */
  outcomes: MetricOutcome[];
  /** Warehouse error per metric name (`CheckMetricsOptions.onQueryFailed`). */
  errors: ReadonlyMap<string, string>;
  ctx: MetricCheckContext;
  opts: CheckMetricsOptions;
  /** The generation context (and run instructions) for the metrics sent to the model. */
  contextOf?: (failed: readonly MetricOutcome[], promptCharacters: () => number) => PromptContext;
  /** The model of the `metrics` phase and its context window. */
  window?: PhaseWindow;
}

export interface RepairMetricsResult {
  outcomes: MetricOutcome[];
  /** Metrics sent to the repair call; 0 when there was no call. */
  attempted: number;
  repaired: number;
  /** Why the call gave nothing: `llm_error` or `invalid_response`. */
  failure?: 'llm_error' | 'invalid_response';
  usage: { prompt: number; completion: number; total: number };
}

async function invokeRepair(llm: BaseChatModel, prompt: string, call: ContextCall): Promise<{ candidate: unknown; raw: unknown }> {
  let structured: { invoke: (input: unknown) => Promise<any> } | null = null;
  try {
    structured = llm.withStructuredOutput(RepairMetricsOutputSchema, { name: 'repair_metrics', includeRaw: true }) as any;
  } catch {
    structured = null; // the model has no tool calling
  }
  if (structured) {
    const result = await runWithContext(llm, prompt, call, (message) => structured!.invoke([message]));
    return { candidate: result?.parsed ?? candidateFromRaw(result?.raw), raw: result?.raw };
  }
  const raw = await runWithContext(llm, prompt, call, (message) => llm.invoke([message]));
  return { candidate: candidateFromRaw(raw), raw };
}

export async function repairFailedMetrics(input: RepairMetricsInput): Promise<RepairMetricsResult> {
  const { proposals, errors, ctx, engine } = input;
  const outcomes = [...input.outcomes];
  const usage = { prompt: 0, completion: 0, total: 0 };
  const failed = outcomes.flatMap((o, i) => (o.reasonCode === 'dry_run_failed' && errors.has(o.name) ? [i] : []));
  if (failed.length === 0) return { outcomes, attempted: 0, repaired: 0, usage };

  /** The formula the warehouse refused (the portable form, not the text proposed). */
  const refused = (i: number) => outcomes[i].metric.expression.dialects[0].expression;
  const promptWith = (instructions: PromptContext) => buildRepairMetricsPrompt({
    engine,
    instructions,
    metrics: failed.map((i) => ({
      name: outcomes[i].name,
      expression: refused(i),
      ...(input.engineOf ? { engine: input.engineOf(outcomes[i]) } : {}),
      error: errors.get(outcomes[i].name)!.replace(/\s+/g, ' ').trim().slice(0, MAX_REPAIR_ERROR_LENGTH),
    })),
  });
  const context = input.contextOf?.(failed.map((i) => outcomes[i]), () => promptWith(null).length);
  const prompt = promptWith(context);

  const answers = new Map<string, string>();
  let failure: RepairMetricsResult['failure'];
  try {
    const { candidate, raw } = await invokeRepair(input.llm, prompt, { phase: 'metrics', ...input.window, context });
    Object.assign(usage, extractTokenUsage(raw ?? {}));
    const parsed = RepairMetricsOutputSchema.safeParse(candidate);
    if (parsed.success) {
      for (const m of parsed.data.metrics) if (!answers.has(m.name) && m.expression.trim()) answers.set(m.name, m.expression.trim());
    } else {
      failure = 'invalid_response';
    }
  } catch (err) {
    if (endsAllCalls(err)) throw err;
    failure = 'llm_error';
  }

  const kept = new Map(outcomes.filter((o) => o.kept && o.normalised).map((o) => [o.normalised!, o.name]));
  // A second refusal is final: its error goes nowhere
  const opts: CheckMetricsOptions = { ...input.opts, onQueryFailed: undefined };
  let repaired = 0;
  for (const i of failed) {
    const original = outcomes[i];
    const expression = answers.get(original.name);
    const columns = resolvedColumns(refused(i), ctx);
    const next = expression ? resolvedColumns(expression, ctx) : null;
    if (expression && columns && next && columns.join('|') === next.join('|')) {
      const outcome = await checkMetric({ ...proposals[i], expression }, ctx, opts, kept);
      if (outcome.checkStatus === 'passed') {
        outcomes[i] = { ...outcome, evidence: { ...outcome.evidence, repaired: true } };
        if (outcome.normalised) kept.set(outcome.normalised, outcome.name);
        repaired += 1;
        continue;
      }
    }
    outcomes[i] = { ...original, evidence: { ...original.evidence, repaired: false } };
  }
  return { outcomes, attempted: failed.length, repaired, ...(failure ? { failure } : {}), usage };
}
