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
 *   call, not to the sum). An arm whose model has no price has no spend (null,
 *   never 0): the total is then a lower bound (`costKnown: false`), and null
 *   when no arm has a price.
 * - **Time**: trials run one at a time, so trials × median (low) and
 *   trials × p90 (high) duration.
 * - **Deep research arms** (DRD.2, #448): priced from the research-arm trials
 *   of the last completed benchmark on the suite that had some; with none,
 *   from the research caps (`dataAgent.research`): the low end is the
 *   Standard profile's median (a research run does at least one answer's
 *   work), the high end `maxLlmCalls` calls at the Standard p90 tokens per call
 *   and `maxDurationSeconds`. Either way no trial is priced above
 *   `research.budgetUsd`, where a research run stops. `basis.research` says
 *   which; it is present only when an arm is `deep_research`.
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
  /** The registered model of the arm and its display name (#1395). */
  modelId?: string;
  modelName?: string;
  /** #1395, a registered model: the name its calls are priced by, when it is another one (Azure OpenAI). */
  pricedAs?: string;
  /** Models of its steps, by the names of their calls: one without a price makes the figures a lower bound. */
  stepModels?: string[];
  /** Its own price overrides, in place of those of the estimate: the same name on another provider can have another price. */
  overrides?: readonly PriceOverride[];
  mode: 'ontology' | 'schema_only';
  /** Semantics of an ontology arm (BM.19); null for a schema-only arm. */
  semantics?: 'gold' | 'generated' | null;
  /** DRD.2: a Deep research arm is priced from `basis.research`; absent means standard. */
  agentMode?: 'standard' | 'deep_research';
}

/** The `dataAgent.research` caps a research trial is priced from when no research history exists. */
export interface ResearchCaps {
  maxLlmCalls: number;
  maxDurationSeconds: number;
  budgetUsd: number;
}

/** How Deep research arms are priced (DRD.2). */
export interface ResearchEstimateBasis {
  /** `last_benchmark`: research-arm trials of a completed benchmark; `research_caps`: the caps. */
  source: 'last_benchmark' | 'research_caps';
  benchmarkId: string | null;
  benchmarkName: string | null;
  completedAt: string | null;
  /** In words, for the side panel. */
  description: string;
  profile: ProfileRange;
  /** `dataAgent.research.budgetUsd`: a research run stops there, so no trial is priced above it. */
  spendCeilingUsd: number;
}

/**
 * Research profile from the caps (no research history): the low end is the
 * Standard median, the high end `maxLlmCalls` calls at the Standard p90 tokens
 * per call and `maxDurationSeconds`.
 */
export function researchProfileFromCaps(standard: ProfileRange, caps: ResearchCaps): ProfileRange {
  const calls = Math.max(1, caps.maxLlmCalls);
  const perCall = Math.max(1, standard.p90.llmCalls);
  return {
    median: { ...standard.median },
    p90: {
      promptTokens: Math.round((standard.p90.promptTokens / perCall) * calls),
      completionTokens: Math.round((standard.p90.completionTokens / perCall) * calls),
      llmCalls: calls,
      durationMs: caps.maxDurationSeconds * 1000,
    },
    sampleTrials: 0,
  };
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
  /** DRD.2: how Deep research arms are priced; present only when an arm is `deep_research`. */
  research?: ResearchEstimateBasis;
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
  /** Null: no arm has a price, so the spend is unknown. */
  spendUsd: { low: number; high: number } | null;
  /** False when a model price is unknown: the range is a lower bound, or there is none. */
  costKnown: boolean;
  durationSeconds: { low: number; high: number };
  budgetUsd: number;
  /** The high end of the spend is above the budget: the run may stop early (`budget_reached`). Null: unknown, since the spend is a lower bound within the budget, or unknown. */
  mayExceedBudget: boolean | null;
  perArm: Array<{
    ref: string;
    label: string;
    provider: string;
    model: string | null;
    /** The registered model and its display name; null for an arm that names a provider. */
    modelId: string | null;
    modelName: string | null;
    mode: 'ontology' | 'schema_only';
    semantics: 'gold' | 'generated' | null;
    /** DRD.2: present only for a Deep research arm. */
    agentMode?: 'deep_research';
    trials: number;
    /** Null when the arm's model has no price. */
    spendUsd: { low: number; high: number } | null;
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
  let anyPriced = false;
  const perArm = input.arms.map((arm) => {
    const research = arm.agentMode === 'deep_research' && arm.mode !== 'schema_only' ? input.basis.research : undefined;
    const profile = research
      ? research.profile
      : arm.mode === 'schema_only' && input.basis.schemaOnlyProfile
        ? input.basis.schemaOnlyProfile
        : input.basis.profile;
    // A research run stops at its own budget: no trial is priced above it.
    const ceiling = (usd: number | null) => (usd !== null && research ? Math.min(usd, research.spendCeilingUsd) : usd);
    const overrides = arm.overrides ?? input.overrides;
    const costOf = (model: string | null, p: TrialProfile) => ceiling(trialCost({ provider: arm.provider, model }, p, overrides));
    const lowCost = costOf(arm.pricedAs ?? arm.model, profile.median);
    const highCost = costOf(arm.pricedAs ?? arm.model, profile.p90);
    const priced = lowCost !== null && highCost !== null;
    if (!priced || arm.stepModels?.some((model) => costOf(model, profile.median) === null)) costKnown = false;
    anyPriced ||= priced;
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
      modelId: arm.modelId ?? null,
      modelName: arm.modelName ?? null,
      mode: arm.mode,
      semantics: armSemantics(arm),
      ...(research ? { agentMode: 'deep_research' as const } : {}),
      trials: perArmTrials,
      spendUsd: priced ? { low: round(armLow, 4), high: round(armHigh, 4) } : null,
      priced,
    };
  });
  const spendHigh = round(Math.max(high, low), 4);
  return {
    trials: perArmTrials * input.arms.length,
    questions: input.questions,
    trialsPerQuestion: input.trialsPerQuestion,
    spendUsd: anyPriced ? { low: round(low, 4), high: spendHigh } : null,
    costKnown,
    durationSeconds: { low: Math.round(durLow), high: Math.round(Math.max(durHigh, durLow)) },
    budgetUsd: input.budgetUsd,
    mayExceedBudget: spendHigh > input.budgetUsd || (costKnown ? false : null),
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
