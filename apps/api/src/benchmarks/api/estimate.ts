/**
 * Spend and time estimate of a benchmark not yet started (BM.11, #248;
 * docs/specs/BENCHMARKS.md §11.2, §13 `POST /api/benchmarks/estimate`).
 *
 * Pure functions: the service loads the basis and the arms' models.
 *
 * - **Trials**: questions × arms × trials per question (the selection rules of
 *   the runner, follow-up parents included).
 * - **Basis**: the per-trial profile (prompt and completion tokens, model
 *   calls, duration) of the last *completed* benchmark on the suite: the
 *   median for the low end and the 90th percentile for the high end. A
 *   schema-only arm uses the profile of that benchmark's schema-only trials
 *   when it had some. With no such benchmark, the pack defaults below.
 * - **Spend**: per arm, the profile's tokens priced with `costOfCall` for the
 *   arm's provider and model (overrides from `benchmarks.prices` first), split
 *   evenly over the profile's model calls (so a long-context tier applies per
 *   call, not to the sum). A model with no price adds 0 and makes the whole
 *   estimate `costKnown: false` (a lower bound), like the scorecard.
 * - **Time**: trials run one at a time, so trials × median (low) and
 *   trials × p90 (high) duration.
 */
import { costOfCall, normaliseProvider, type PriceOverride } from '../../llm/pricing';
import type { GenerationEstimate } from '../generated/generated-semantics.service';

export interface TrialProfile {
  promptTokens: number;
  completionTokens: number;
  llmCalls: number;
  durationMs: number;
}

export interface ProfileRange {
  /** Median per trial: the low end. */
  median: TrialProfile;
  /** 90th percentile per trial: the high end. */
  p90: TrialProfile;
  /** Trials the profile was computed from (0 for pack defaults). */
  sampleTrials: number;
}

/**
 * Pack defaults: the median and 90th percentile per question of the last
 * accepted command-line run of the built-in fixture
 * (`apps/api/test/benchmark/reports/baseline/benchmark-report.json`, 76
 * questions, one run, openai gpt-5.5).
 */
export const DEFAULT_TRIAL_PROFILE: ProfileRange = {
  median: { promptTokens: 13_610, completionTokens: 4_835, llmCalls: 7, durationMs: 52_488 },
  p90: { promptTokens: 16_636, completionTokens: 6_801, llmCalls: 8, durationMs: 76_531 },
  sampleTrials: 0,
};

/** Per-suite defaults; a suite without an entry uses {@link DEFAULT_TRIAL_PROFILE}. */
export const PACK_TRIAL_PROFILES: Record<string, ProfileRange> = {
  'knecta-fixture': DEFAULT_TRIAL_PROFILE,
};

/** The metric columns of a trial row the profile needs. */
export interface ProfileTrialRow {
  promptTokens: number | null;
  completionTokens: number | null;
  llmCalls: number | null;
  durationMs: number | null;
}

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Median and p90 of each metric over the trials that recorded all four; null when none did. */
export function profileFromTrials(rows: readonly ProfileTrialRow[]): ProfileRange | null {
  const usable = rows.filter(
    (r): r is { promptTokens: number; completionTokens: number; llmCalls: number; durationMs: number } =>
      r.promptTokens != null && r.completionTokens != null && r.llmCalls != null && r.durationMs != null,
  );
  if (usable.length === 0) return null;
  const at = (q: number): TrialProfile => ({
    promptTokens: Math.round(quantile(usable.map((r) => r.promptTokens), q)),
    completionTokens: Math.round(quantile(usable.map((r) => r.completionTokens), q)),
    llmCalls: Math.max(1, Math.round(quantile(usable.map((r) => r.llmCalls), q))),
    durationMs: Math.round(quantile(usable.map((r) => r.durationMs), q)),
  });
  return { median: at(0.5), p90: at(0.9), sampleTrials: usable.length };
}

export interface EstimateArm {
  ref: string;
  label: string;
  /** Provider type (`openai`, `anthropic`, ...) used for pricing. */
  provider: string;
  /** The model the arm answers with; null when it could not be resolved (unpriced). */
  model: string | null;
  mode: 'ontology' | 'schema_only';
  /** Semantics of an ontology arm (BM.19); null for a schema-only arm. */
  semantics?: 'gold' | 'generated' | null;
}

/**
 * The generation line (BM.19, docs/specs/BENCHMARKS.md §4.3): shown when an
 * arm uses the generated semantics. It is not part of `spendUsd` nor of the
 * budget: the generated variant is made by `POST
 * /api/benchmarks/suites/:key/generated` before the benchmark starts (a start
 * without a current variant is 409), and a cached variant costs nothing.
 */
export interface EstimateGenerationLine extends GenerationEstimate {
  /** Refs of the arms that use the generated semantics. */
  arms: string[];
}

export interface EstimateBasis {
  source: 'last_benchmark' | 'pack_defaults';
  /** The completed benchmark the profile came from. */
  benchmarkId: string | null;
  benchmarkName: string | null;
  completedAt: string | null;
  /** In words, for the side panel. */
  description: string;
  profile: ProfileRange;
  /** Schema-only trials of that benchmark, when it had some. */
  schemaOnlyProfile: ProfileRange | null;
}

export interface EstimateInput {
  questions: number;
  trialsPerQuestion: number;
  arms: EstimateArm[];
  basis: EstimateBasis;
  overrides?: readonly PriceOverride[];
  budgetUsd: number;
  /** The generated-semantics estimate, when an arm uses it (BM.19). */
  generation?: GenerationEstimate | null;
}

export interface BenchmarkEstimateResult {
  trials: number;
  questions: number;
  trialsPerQuestion: number;
  spendUsd: { low: number; high: number };
  /** False when a model price is unknown: the range is a lower bound. */
  costKnown: boolean;
  durationSeconds: { low: number; high: number };
  budgetUsd: number;
  /** The high end of the spend is above the budget: the run may stop early (`budget_reached`). */
  mayExceedBudget: boolean;
  perArm: Array<{
    ref: string;
    label: string;
    provider: string;
    model: string | null;
    mode: 'ontology' | 'schema_only';
    semantics: 'gold' | 'generated' | null;
    trials: number;
    spendUsd: { low: number; high: number };
    priced: boolean;
  }>;
  basis: EstimateBasis;
  /** Null when no arm uses the generated semantics. */
  generation: EstimateGenerationLine | null;
}

/** Semantics of an arm: null for schema-only, gold unless it says generated. */
export function armSemantics(arm: Pick<EstimateArm, 'mode' | 'semantics'>): 'gold' | 'generated' | null {
  if (arm.mode === 'schema_only') return null;
  return arm.semantics === 'generated' ? 'generated' : 'gold';
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

/** Cost of one trial with the profile, or null when the model has no price. */
export function trialCost(
  arm: Pick<EstimateArm, 'provider' | 'model'>,
  profile: TrialProfile,
  overrides: readonly PriceOverride[] = [],
): number | null {
  if (!arm.model) return null;
  const calls = Math.max(1, profile.llmCalls);
  const perCall = costOfCall(
    {
      provider: normaliseProvider(arm.provider),
      model: arm.model,
      promptTokens: profile.promptTokens / calls,
      completionTokens: profile.completionTokens / calls,
    },
    overrides,
  );
  return perCall.known ? perCall.usd * calls : null;
}

export function estimateBenchmark(input: EstimateInput): BenchmarkEstimateResult {
  const perArmTrials = input.questions * input.trialsPerQuestion;
  let low = 0;
  let high = 0;
  let durLow = 0;
  let durHigh = 0;
  let costKnown = true;
  const perArm = input.arms.map((arm) => {
    const profile =
      arm.mode === 'schema_only' && input.basis.schemaOnlyProfile ? input.basis.schemaOnlyProfile : input.basis.profile;
    const lowCost = trialCost(arm, profile.median, input.overrides);
    const highCost = trialCost(arm, profile.p90, input.overrides);
    const priced = lowCost !== null && highCost !== null;
    if (!priced) costKnown = false;
    const armLow = (lowCost ?? 0) * perArmTrials;
    const armHigh = (highCost ?? 0) * perArmTrials;
    low += armLow;
    high += armHigh;
    durLow += (profile.median.durationMs / 1000) * perArmTrials;
    durHigh += (profile.p90.durationMs / 1000) * perArmTrials;
    return {
      ref: arm.ref,
      label: arm.label,
      provider: arm.provider,
      model: arm.model,
      mode: arm.mode,
      semantics: armSemantics(arm),
      trials: perArmTrials,
      spendUsd: { low: round(armLow, 4), high: round(armHigh, 4) },
      priced,
    };
  });
  const spendHigh = round(Math.max(high, low), 4);
  return {
    trials: perArmTrials * input.arms.length,
    questions: input.questions,
    trialsPerQuestion: input.trialsPerQuestion,
    spendUsd: { low: round(low, 4), high: spendHigh },
    costKnown,
    durationSeconds: { low: Math.round(durLow), high: Math.round(Math.max(durHigh, durLow)) },
    budgetUsd: input.budgetUsd,
    mayExceedBudget: spendHigh > input.budgetUsd,
    perArm,
    basis: input.basis,
    generation: generationLine(input),
  };
}

function generationLine(input: EstimateInput): EstimateGenerationLine | null {
  const arms = input.arms.filter((a) => armSemantics(a) === 'generated').map((a) => a.ref);
  if (arms.length === 0) return null;
  const est: GenerationEstimate = input.generation ?? {
    cached: false,
    needsGeneration: true,
    usd: null,
    known: false,
    basis: 'none',
    lastCost: null,
  };
  return { ...est, usd: est.usd === null ? null : round(est.usd, 4), arms };
}
