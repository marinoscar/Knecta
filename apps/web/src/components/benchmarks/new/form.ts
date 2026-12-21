// The new benchmark form's state, validation and request body (BM.15, #252;
// docs/specs/BENCHMARKS.md §11.2, §13). Pure functions: the page holds the
// state, these turn it into errors and into the body of
// `POST /api/benchmarks` and `POST /api/benchmarks/estimate`.
import type {
  BenchmarkArmMode,
  BenchmarkArmSummary,
  BenchmarkDetail,
  CreateBenchmarkArm,
  CreateBenchmarkBody,
  EstimateBenchmarkBody,
} from '../../../types/benchmarks';
import type { LLMProviderInfo } from '../../../types';

/** The `benchmarks` settings the form defaults from (`settings.schema.ts`). */
export interface BenchmarkFormDefaults {
  defaultTrials: number;
  defaultBudgetUsd: number;
  trialTimeoutSeconds: number;
  maxArms: number;
}

/** The API's defaults, used when the system settings cannot be read. */
export const FALLBACK_DEFAULTS: BenchmarkFormDefaults = { defaultTrials: 3, defaultBudgetUsd: 20, trialTimeoutSeconds: 180, maxArms: 6 };

/** The limits the API enforces (`benchmarks.dto.ts`). */
export const LIMITS = {
  name: 255,
  label: 255,
  model: 100,
  trials: { min: 1, max: 10 },
  budget: { min: 0, max: 100000 },
  timeout: { min: 10, max: 3600 },
} as const;

export const MODE_LABELS: Record<BenchmarkArmMode, string> = {
  ontology: 'With ontology (current settings)',
  schema_only: 'Schema only (control)',
};

export interface ArmDraft {
  /** Client-side key for React and for focus; never sent. */
  key: string;
  label: string;
  /** An `llm_providers` id; empty until chosen. */
  providerId: string;
  /** Empty: the provider's saved model. */
  model: string;
  mode: BenchmarkArmMode;
}

export interface BenchmarkFormState {
  name: string;
  suite: string;
  /** The categories selected. */
  categories: string[];
  arms: ArmDraft[];
  /** Text, as typed: validated before use. */
  trials: string;
  budget: string;
  timeout: string;
}

export type ArmErrors = Partial<Record<'label' | 'providerId' | 'model', string>>;

export interface FormErrors {
  name?: string;
  suite?: string;
  categories?: string;
  arms?: string;
  armErrors: ArmErrors[];
  trials?: string;
  budget?: string;
  timeout?: string;
}

let armSeq = 0;
export function newArmKey(): string {
  armSeq += 1;
  return `arm-${armSeq}`;
}

export function newArm(providerId: string, mode: BenchmarkArmMode = 'ontology'): ArmDraft {
  return { key: newArmKey(), label: '', providerId, model: '', mode };
}

/** The provider an arm starts with: the default provider, else the first one. */
export function defaultProviderId(providers: readonly LLMProviderInfo[]): string {
  return (providers.find((p) => p.isDefault) ?? providers[0])?.id ?? '';
}

/** "OpenAI · gpt-5.5": the provider's name and saved model. */
export function providerOptionLabel(p: LLMProviderInfo): string {
  return p.model ? `${p.name} · ${p.model}` : p.name;
}

/** The label the API gives an arm without one: "<provider> · <model>" plus " (control)" for schema only. */
export function effectiveArmLabel(arm: ArmDraft, providers: readonly LLMProviderInfo[]): string {
  if (arm.label.trim()) return arm.label.trim();
  const p = providers.find((x) => x.id === arm.providerId);
  const provider = p?.type ?? p?.name ?? 'provider';
  const model = arm.model.trim() || p?.model;
  const base = model ? `${provider} · ${model}` : provider;
  return arm.mode === 'schema_only' ? `${base} (control)` : base;
}

/** A whole number in [min, max], or an error message. */
function intError(text: string, min: number, max: number, what: string): string | undefined {
  if (text.trim() === '') return `Enter ${what}.`;
  const n = Number(text);
  if (!Number.isInteger(n)) return 'Enter a whole number.';
  if (n < min || n > max) return `Between ${min} and ${max}.`;
  return undefined;
}

export function validateForm(
  state: BenchmarkFormState,
  providers: readonly LLMProviderInfo[],
  maxArms: number,
): FormErrors {
  const errors: FormErrors = { armErrors: state.arms.map(() => ({})) };
  const name = state.name.trim();
  if (!name) errors.name = 'Give the benchmark a name.';
  else if (name.length > LIMITS.name) errors.name = `At most ${LIMITS.name} characters.`;
  if (!state.suite) errors.suite = 'Choose an installed suite.';
  if (state.categories.length === 0) errors.categories = 'Select at least one category.';

  if (state.arms.length === 0) errors.arms = 'Add at least one arm.';
  else if (state.arms.length > maxArms) errors.arms = `At most ${maxArms} arms.`;
  const seen = new Map<string, number>();
  state.arms.forEach((arm, i) => {
    const e = errors.armErrors[i];
    if (!arm.providerId) e.providerId = 'Choose a provider.';
    else if (!providers.some((p) => p.id === arm.providerId)) e.providerId = 'This provider is no longer configured.';
    if (arm.model.trim().length > LIMITS.model) e.model = `At most ${LIMITS.model} characters.`;
    if (arm.label.trim().length > LIMITS.label) e.label = `At most ${LIMITS.label} characters.`;
    const label = effectiveArmLabel(arm, providers).toLowerCase();
    if (seen.has(label)) e.label = 'Two arms have this label: give each a different one.';
    else seen.set(label, i);
  });

  errors.trials = intError(state.trials, LIMITS.trials.min, LIMITS.trials.max, 'the trials per question');
  errors.timeout = intError(state.timeout, LIMITS.timeout.min, LIMITS.timeout.max, 'a timeout in seconds');
  if (state.budget.trim() === '') errors.budget = 'Enter a budget in US dollars.';
  else {
    const b = Number(state.budget);
    if (!Number.isFinite(b)) errors.budget = 'Enter an amount, such as 20 or 12.50.';
    else if (b < LIMITS.budget.min || b > LIMITS.budget.max) errors.budget = `Between $${LIMITS.budget.min} and $${LIMITS.budget.max}.`;
  }
  return errors;
}

/** No error anywhere (the name aside, when `ignoreName`: the estimate does not need it). */
export function isValid(errors: FormErrors, ignoreName = false): boolean {
  const { armErrors, name, ...rest } = errors;
  if (!ignoreName && name) return false;
  if (Object.values(rest).some(Boolean)) return false;
  return armErrors.every((e) => !e.label && !e.providerId && !e.model);
}

function armBody(arm: ArmDraft): CreateBenchmarkArm {
  return {
    providerId: arm.providerId,
    mode: arm.mode,
    ...(arm.model.trim() ? { model: arm.model.trim() } : {}),
    ...(arm.label.trim() ? { label: arm.label.trim() } : {}),
  };
}

/**
 * The estimate body. Every category selected sends no `categories` (the whole
 * suite); call only when {@link isValid} holds (name aside).
 */
export function toEstimateBody(state: BenchmarkFormState, allCategories: readonly string[]): EstimateBenchmarkBody {
  const whole = allCategories.length > 0 && allCategories.every((c) => state.categories.includes(c));
  return {
    suite: state.suite,
    arms: state.arms.map(armBody),
    ...(whole ? {} : { categories: [...state.categories] }),
    trialsPerQuestion: Number(state.trials),
    budgetUsd: Number(state.budget),
    trialTimeoutSeconds: Number(state.timeout),
  };
}

export function toCreateBody(state: BenchmarkFormState, allCategories: readonly string[]): CreateBenchmarkBody {
  return { name: state.name.trim(), ...toEstimateBody(state, allCategories) };
}

/** "$38 to $46"; cents below $10 ("$0.42 to $1.10"). */
export function formatSpendRange(low: number, high: number): string {
  const fmt = (n: number) => (high >= 10 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`);
  return low === high ? fmt(low) : `${fmt(low)} to ${fmt(high)}`;
}

/** 6600 → "1 h 50 min"; 90 → "2 min"; 30 → "under a minute". */
export function formatHours(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "About 1 h 50 min" or "1 h 10 min to 1 h 50 min". */
export function formatTimeRange(low: number, high: number): string {
  const a = formatHours(low);
  const b = formatHours(high);
  return a === b ? `About ${a}` : `${a} to ${b}`;
}

/** "747 trials", "1 trial". */
export function trialsText(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'trial' : 'trials'}`;
}

// ─── "Run again": the form prefilled from a benchmark (#254, `?from=<id>`) ───

/** What a prefill could not carry over, in words for the notice above the form. */
export interface PrefillResult {
  state: BenchmarkFormState;
  /** Categories to tick once the suite's categories are known; null: all of them. */
  categories: string[] | null;
  /** Labels of the arms whose provider is no longer configured. */
  missingProviders: string[];
  /** The source ran a hand-picked set of questions; the form selects whole categories. */
  questionIdsDropped: boolean;
}

/** The configured provider an arm of a past benchmark ran on: by type, else by name; the one with the arm's model first. */
export function matchProvider(arm: Pick<BenchmarkArmSummary, 'provider' | 'model'>, providers: readonly LLMProviderInfo[]): LLMProviderInfo | null {
  const wanted = arm.provider.toLowerCase();
  const candidates = providers.filter((p) => p.type?.toLowerCase() === wanted || p.name.toLowerCase() === wanted);
  return candidates.find((p) => !!arm.model && p.model === arm.model) ?? candidates[0] ?? null;
}

/**
 * The form as the benchmark `source` was configured: name, suite, categories,
 * arms (label, provider, model, mode), trials per question, budget and timeout.
 * A value the source did not record takes the settings' default. The model is
 * left empty when it is the provider's saved model.
 */
export function formFromBenchmark(
  source: BenchmarkDetail,
  providers: readonly LLMProviderInfo[],
  defaults: BenchmarkFormDefaults,
  suite: string,
): PrefillResult {
  const missingProviders: string[] = [];
  const arms: ArmDraft[] = source.arms.map((a) => {
    const p = matchProvider(a, providers);
    if (!p) missingProviders.push(a.label);
    const model = a.model && a.model !== p?.model ? a.model.slice(0, LIMITS.model) : '';
    return { key: newArmKey(), label: a.label.slice(0, LIMITS.label), providerId: p?.id ?? '', model, mode: a.mode };
  });
  const suffix = ' (again)';
  const name = `${source.name.slice(0, LIMITS.name - suffix.length)}${suffix}`;
  const filter = source.questionFilter;
  return {
    state: {
      name,
      suite,
      categories: [],
      arms: arms.length > 0 ? arms : [newArm(defaultProviderId(providers))],
      trials: String(source.trialsPerQuestion || defaults.defaultTrials),
      budget: String(source.budgetUsd ?? defaults.defaultBudgetUsd),
      timeout: String(source.trialTimeoutSeconds ?? defaults.trialTimeoutSeconds),
    },
    categories: filter?.categories && filter.categories.length > 0 ? [...filter.categories] : null,
    missingProviders,
    questionIdsDropped: !!filter?.questionIds && filter.questionIds.length > 0,
  };
}
