/**
 * OpenAI model capability table (DA2.9, #117).
 *
 * One place that says, per model family, whether the model takes a reasoning
 * effort, which effort values it accepts, and whether it accepts
 * `temperature`. Checked against OpenAI's documentation on 2026-12-13:
 *
 * - Reasoning guide: https://developers.openai.com/api/docs/guides/reasoning
 *   ("Supported values are model-dependent and can include none, minimal, low,
 *   medium, high, xhigh, and max"; GPT-6 Astra rejects none; GPT-6.1 Sol
 *   rejects none and minimal; GPT-6.2 Astra/Sol reject none; GPT-6.3 Astra
 *   supports low, medium, high, xhigh, max; GPT-5.5/5.6 default to medium)
 * - Model pages: https://developers.openai.com/api/docs/models/gpt-5
 *   (minimal, low, medium, high), /gpt-5.1 (none, low, medium, high; default
 *   none), /gpt-5.5 (none, low, medium, high, xhigh; default medium),
 *   /gpt-6.3-astra (low, medium, high, xhigh, max). Structured outputs are
 *   listed as supported on every one of these pages, with no effort limit.
 * - GPT-5.2 guide: https://developers.openai.com/api/docs/guides/latest-model/gpt-5.2
 *   ("temperature, top_p and logprobs are only supported when using GPT-5.2
 *   with reasoning effort set to none"; any other effort on GPT-5.2, GPT-5.1
 *   or older GPT-5 models with these fields raises an error).
 *
 * Where the documentation does not say a model accepts `temperature`, the row
 * says `never`: leaving `temperature` out is always a valid request.
 *
 * Unknown models get a safe default: no effort unless the admin configured
 * one explicitly, and no temperature.
 */

export const REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** `effort_none`: temperature is accepted only when the effort is `none`. */
export type TemperatureSupport = 'always' | 'never' | 'effort_none';

export interface OpenAiModelCapability {
  /** Family name, shown in tests and docs. */
  family: string;
  /** Matched against the normalised model name; first match wins. */
  match: RegExp;
  /** Whether the model takes a reasoning effort at all. */
  reasoning: boolean;
  /** Accepted effort values, lowest first. Empty when `reasoning` is false. */
  efforts: ReasoningEffort[];
  /** The provider's own default effort, sent explicitly when nothing is configured. */
  defaultEffort?: ReasoningEffort;
  temperature: TemperatureSupport;
}

export const OPENAI_MODEL_CAPABILITIES: OpenAiModelCapability[] = [
  // Chat variants of GPT-5 are not documented as taking an effort: send neither.
  {
    family: 'gpt-5-chat',
    match: /^gpt-5(\.\d+)?-chat/,
    reasoning: false,
    efforts: [],
    temperature: 'never',
  },
  {
    family: 'gpt-5-pro',
    match: /^gpt-5-pro/,
    reasoning: true,
    efforts: ['high'],
    defaultEffort: 'high',
    temperature: 'never',
  },
  {
    family: 'gpt-5.x-pro',
    match: /^gpt-5\.\d+-pro/,
    reasoning: true,
    efforts: ['medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    temperature: 'never',
  },
  {
    family: 'gpt-6.3',
    match: /^gpt-6\.3/,
    reasoning: true,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
    temperature: 'never',
  },
  // GPT-6, 6.1 and 6.2 (Astra, Sol, Luna, Terra): none is rejected by several
  // of them and minimal by 6.1 Sol, so the table starts at low for the family.
  {
    family: 'gpt-6',
    match: /^gpt-6/,
    reasoning: true,
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    temperature: 'never',
  },
  {
    family: 'gpt-5.2',
    match: /^gpt-5\.2/,
    reasoning: true,
    efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'none',
    temperature: 'effort_none',
  },
  {
    family: 'gpt-5.3+',
    match: /^gpt-5\.[3-9]/,
    reasoning: true,
    efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    temperature: 'never',
  },
  {
    family: 'gpt-5.1',
    match: /^gpt-5\.1/,
    reasoning: true,
    efforts: ['none', 'low', 'medium', 'high'],
    defaultEffort: 'none',
    temperature: 'never',
  },
  {
    family: 'gpt-5',
    match: /^gpt-5/,
    reasoning: true,
    efforts: ['minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    temperature: 'never',
  },
  {
    family: 'o-series',
    match: /^o\d/,
    reasoning: true,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    temperature: 'never',
  },
  {
    family: 'gpt-4 / gpt-3.5',
    match: /^(gpt-4|gpt-3\.5|chatgpt-4o)/,
    reasoning: false,
    efforts: [],
    temperature: 'always',
  },
  // A GPT model newer than this table (gpt-7, gpt-6.4 is caught above): every
  // reasoning family so far accepts low, medium and high.
  {
    family: 'gpt-future',
    match: /^gpt-\d/,
    reasoning: true,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    temperature: 'never',
  },
];

/** Safe default for a model the table does not know (a fine-tune base, a custom deployment name). */
export const UNKNOWN_OPENAI_MODEL: OpenAiModelCapability = {
  family: 'unknown',
  match: /$^/,
  reasoning: false,
  efforts: [],
  temperature: 'never',
};

export function normaliseOpenAiModelName(model: string | undefined): string {
  let name = (model ?? '').trim().toLowerCase();
  // Fine-tuned models: ft:gpt-4o-2024-08-06:org::id
  if (name.startsWith('ft:')) name = name.slice(3);
  // Provider-prefixed names (openai/gpt-5, azure/gpt-5)
  const slash = name.lastIndexOf('/');
  if (slash >= 0) name = name.slice(slash + 1);
  return name;
}

export function getOpenAiCapability(model: string | undefined): OpenAiModelCapability {
  const name = normaliseOpenAiModelName(model);
  if (!name) return UNKNOWN_OPENAI_MODEL;
  return OPENAI_MODEL_CAPABILITIES.find((c) => c.match.test(name)) ?? UNKNOWN_OPENAI_MODEL;
}

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === 'string' && (REASONING_EFFORTS as readonly string[]).includes(value);
}

/** The lowest effort the model accepts, or undefined when it takes none. */
export function lowestEffort(cap: OpenAiModelCapability): ReasoningEffort | undefined {
  return cap.efforts[0];
}

/**
 * Map a requested effort to one the model accepts: the requested value if
 * accepted, else the next higher accepted value, else the highest accepted.
 */
export function clampEffort(
  cap: OpenAiModelCapability,
  requested: ReasoningEffort,
): ReasoningEffort | undefined {
  if (cap.efforts.length === 0) return undefined;
  if (cap.efforts.includes(requested)) return requested;
  const rank = REASONING_EFFORTS.indexOf(requested);
  const higher = cap.efforts.find((e) => REASONING_EFFORTS.indexOf(e) > rank);
  return higher ?? cap.efforts[cap.efforts.length - 1];
}

export interface OpenAiRequestSettings {
  /** Effort sent as `reasoning.effort` / `reasoning_effort`, or undefined. */
  effort?: ReasoningEffort;
  /** Temperature sent, or undefined when the model would reject it. */
  temperature?: number;
}

/**
 * Decide what an OpenAI-compatible request carries for a model.
 *
 * @param requestedEffort  configured effort (phase or provider level), if any
 * @param effortIsDefault  true when the effort came from the code defaults,
 *                         not from an admin's setting
 * @param temperature      configured temperature (defaults to 0)
 */
export function resolveOpenAiRequest(
  model: string | undefined,
  requestedEffort: string | undefined,
  temperature: number | undefined,
  effortIsDefault = false,
): OpenAiRequestSettings {
  const cap = getOpenAiCapability(model);
  const requested = isReasoningEffort(requestedEffort) ? requestedEffort : undefined;
  let effort: ReasoningEffort | undefined;

  if (cap === UNKNOWN_OPENAI_MODEL) {
    // Unknown model: send an effort only when an admin set one explicitly.
    effort = requested && !effortIsDefault ? requested : undefined;
  } else if (cap.reasoning) {
    effort = clampEffort(cap, requested ?? cap.defaultEffort ?? 'medium');
  }

  const temp = temperature ?? 0;
  let sendTemperature: boolean;
  switch (cap.temperature) {
    case 'always':
      sendTemperature = true;
      break;
    case 'effort_none':
      sendTemperature = effort === 'none';
      break;
    default:
      sendTemperature = false;
  }

  return {
    ...(effort ? { effort } : {}),
    ...(sendTemperature ? { temperature: temp } : {}),
  };
}
