/**
 * Claude model capability table (#1569): per model, what a request may carry.
 * One place, as `model-capabilities.ts` is for OpenAI. Checked against
 * Anthropic's documentation on 2026-12-31:
 *
 * - https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration
 *   (thinking types and sampling parameters by model)
 * - https://platform.claude.com/docs/en/build-with-claude/effort
 * - https://platform.claude.com/docs/en/build-with-claude/structured-outputs
 *
 * A model the table does not know gets a request every current model accepts:
 * no temperature, no `thinking` field, no effort, no forced tool call.
 */

export const ANTHROPIC_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export type AnthropicEffort = (typeof ANTHROPIC_EFFORTS)[number];

export interface AnthropicModelCapability {
  /** Family name, shown in tests and docs. */
  family: string;
  /** Matched against the normalised model name; first match wins. */
  match: RegExp;
  /** A `temperature` other than the default is accepted (without thinking). */
  temperature: boolean;
  /** `thinking: {type: 'adaptive'}` is accepted. */
  adaptive: boolean;
  /** `thinking: {type: 'enabled', budget_tokens}` is accepted. */
  budget: boolean;
  /** `thinking: {type: 'disabled'}` is accepted (on Opus 5 and Haiku 5.5 at effort `high` or lower). */
  disabled: boolean;
  /** The model thinks when the request has no `thinking` field. */
  thinksByDefault: boolean;
  /** A forced `tool_choice` (`any` or `tool`) is accepted. */
  forcedToolChoice: boolean;
  /** `output_config.format` (structured outputs without a tool). */
  structuredOutputs: boolean;
  /** Accepted `output_config.effort` values, lowest first; empty: none. */
  efforts: readonly AnthropicEffort[];
}

type Row = Omit<AnthropicModelCapability, 'family' | 'match'>;

const UP_TO_HIGH: readonly AnthropicEffort[] = ['low', 'medium', 'high'];
const WITH_MAX: readonly AnthropicEffort[] = ['low', 'medium', 'high', 'max'];

/** Thinking cannot be switched off. */
const ALWAYS_THINKS: Row = {
  temperature: false,
  adaptive: true,
  budget: false,
  disabled: false,
  thinksByDefault: true,
  forcedToolChoice: false,
  structuredOutputs: true,
  efforts: ANTHROPIC_EFFORTS,
};

/** Thinks unless it is switched off. */
const THINKS_UNLESS_OFF: Row = { ...ALWAYS_THINKS, disabled: true, forcedToolChoice: true };

/** Thinking off unless asked for; adaptive only. */
const ADAPTIVE_ONLY: Row = { ...THINKS_UNLESS_OFF, thinksByDefault: false };

/** 4.6: a fixed budget is deprecated and still works; sampling works. */
const ADAPTIVE_OR_BUDGET: Row = { ...ADAPTIVE_ONLY, temperature: true, budget: true, efforts: WITH_MAX };

/** 4.5 and older: a fixed budget only. */
const BUDGET_ONLY: Row = { ...ADAPTIVE_OR_BUDGET, adaptive: false, efforts: [] };

export const ANTHROPIC_MODEL_CAPABILITIES: readonly AnthropicModelCapability[] = [
  { family: 'Fable and Mythos 5.x', match: /^claude-(fable|mythos)-5(-[12])?$/, ...ALWAYS_THINKS },
  { family: 'Mythos Preview', match: /^claude-mythos-preview$/, ...ALWAYS_THINKS, budget: true },
  { family: 'Opus 5.5 and 5.6, Sonnet 5.5 and 5.6', match: /^claude-(opus|sonnet)-5-[56]$/, ...ALWAYS_THINKS },
  { family: 'Opus 5, Sonnet 5, Haiku 5.5', match: /^claude-(opus-5|sonnet-5|haiku-5-5)$/, ...THINKS_UNLESS_OFF },
  { family: 'Opus 4.7 and 4.8', match: /^claude-opus-4-[78]$/, ...ADAPTIVE_ONLY },
  { family: 'Opus 4.6, Sonnet 4.6', match: /^claude-(opus|sonnet)-4-6$/, ...ADAPTIVE_OR_BUDGET },
  { family: 'Opus 4.5', match: /^claude-opus-4-5$/, ...BUDGET_ONLY, efforts: UP_TO_HIGH },
  { family: 'Haiku 4.5', match: /^claude-haiku-4-5$/, ...BUDGET_ONLY },
  // Retired or without structured outputs: the request stays as it always was
  { family: 'Sonnet 4.5 and older', match: /^claude-(sonnet-4-5$|(opus|sonnet)-4(-[01])?$|[123]([.-]|$)|instant)/, ...BUDGET_ONLY, structuredOutputs: false },
];

export const UNKNOWN_ANTHROPIC_MODEL: AnthropicModelCapability = {
  family: 'unknown',
  match: /.*/,
  ...ALWAYS_THINKS,
  adaptive: true,
  efforts: [],
};

/** The model's own name: without a host's prefix or the date or version of a snapshot. */
export function normaliseAnthropicModelName(model: string): string {
  const name = (model ?? '').trim().toLowerCase();
  const start = name.indexOf('claude-');
  return (start > 0 ? name.slice(start) : name).replace(/-v\d+(:\d+)?$/, '').replace(/[-@](\d{8}|latest)$/, '');
}

export function getAnthropicCapability(model: string): AnthropicModelCapability {
  const name = normaliseAnthropicModelName(model);
  return ANTHROPIC_MODEL_CAPABILITIES.find((c) => c.match.test(name)) ?? UNKNOWN_ANTHROPIC_MODEL;
}

/** A model that thinks whatever is sent: quick steps ask it for little effort. */
export function takesLowEffortForQuickSteps(capability: AnthropicModelCapability): boolean {
  return capability.thinksByDefault && !capability.disabled && capability.efforts.length > 0;
}

/** Smallest fixed budget the API takes. */
const LEAST_BUDGET = 1024;
/** The budget that stands for `adaptive` on a model that has only budgets. */
const BUDGET_FOR_ADAPTIVE = 4096;

export interface AnthropicRequest {
  /** Absent: the request has no `thinking` field. */
  thinking?: { type: 'disabled' } | { type: 'adaptive' } | { type: 'enabled'; budget_tokens: number };
  effort?: AnthropicEffort;
  temperature?: number;
}

/** The nearest effort the model accepts that is not higher, else its lowest; undefined when it takes none. */
function clampEffort(capability: AnthropicModelCapability, wanted: AnthropicEffort): AnthropicEffort | undefined {
  const rank = ANTHROPIC_EFFORTS.indexOf(wanted);
  return [...capability.efforts].reverse().find((e) => ANTHROPIC_EFFORTS.indexOf(e) <= rank) ?? capability.efforts[0];
}

/** A saved fixed budget on a model that has none: there is no exact counterpart. */
function effortOfBudget(budget: number): AnthropicEffort {
  if (budget < 4096) return 'low';
  return budget < 16_000 ? 'medium' : 'high';
}

/**
 * What one request carries, from the configured reasoning level (`adaptive`, a
 * token budget of at least 1024, or an effort word) and temperature. Never
 * fails: a level the model does not take becomes the nearest one it takes.
 */
export function resolveAnthropicRequest(model: string, reasoningLevel: string | undefined, temperature: number | undefined): AnthropicRequest {
  const capability = getAnthropicCapability(model);
  const budget = parseInt(reasoningLevel ?? '', 10);
  // An effort word counts only where thinking is on anyway: elsewhere it was never sent
  const word = capability.thinksByDefault ? ANTHROPIC_EFFORTS.find((e) => e === reasoningLevel) : undefined;

  if (reasoningLevel === 'adaptive') {
    return { thinking: capability.adaptive ? { type: 'adaptive' } : { type: 'enabled', budget_tokens: BUDGET_FOR_ADAPTIVE } };
  }
  if (budget >= LEAST_BUDGET) {
    if (capability.budget) return { thinking: { type: 'enabled', budget_tokens: budget } };
    const effort = clampEffort(capability, effortOfBudget(budget));
    return { thinking: { type: 'adaptive' }, ...(effort ? { effort } : {}) };
  }
  if (word) {
    const effort = clampEffort(capability, word);
    if (effort) return { thinking: { type: 'adaptive' }, effort };
  }
  if (capability.disabled) {
    return { thinking: { type: 'disabled' }, ...(capability.temperature ? { temperature: temperature ?? 0 } : {}) };
  }
  // `adaptive` is what no field means on these, and it lets the client read the thinking blocks
  return capability === UNKNOWN_ANTHROPIC_MODEL ? {} : { thinking: { type: 'adaptive' } };
}
