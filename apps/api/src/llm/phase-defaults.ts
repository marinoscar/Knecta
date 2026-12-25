import { DataAgentModelPhase, SemanticModelPhase } from '../common/types/agent-phases';

/**
 * Effort used for a Data Agent phase when the admin set none for it (DA2.9).
 *
 * - `lowest`:   the provider's lowest supported effort (OpenAI: the model's
 *               lowest accepted value; Anthropic and others: thinking off)
 * - `provider`: the provider-level reasoning level, else `medium` on OpenAI
 * - `low`:      `low`, mapped to the nearest value the model accepts
 *
 * Routing, repair, narration and the chart spec do not need the effort SQL
 * generation does (#108 section 6.8). Benchmark results may raise any of these.
 */
export type PhaseEffortDefault = 'lowest' | 'provider' | 'low';

export const PHASE_EFFORT_DEFAULTS: Record<DataAgentModelPhase, PhaseEffortDefault> = {
  router: 'lowest',
  planner: 'provider',
  sql: 'provider',
  repair: 'lowest',
  verifier: 'low',
  explainer: 'lowest',
  chart: 'lowest',
  // Deep research scope (DA4.9): the planner's default.
  research_scope: 'provider',
  // Deep research reflection (DA4.11): a short structured decision.
  research_reflect: 'low',
  // Deep research investigation loop (#859): it writes SQL, like `sql`; tools are never forced, so thinking may stay on.
  research_investigate: 'provider',
};

/** Effort used for `provider` phases on OpenAI when nothing is configured. */
export const DEFAULT_PROVIDER_EFFORT = 'medium';

/**
 * Phases whose calls use `withStructuredOutput`. On Anthropic, structured
 * output is a forced tool call, and forced tool calls are not allowed with
 * thinking enabled (stated in @langchain/anthropic 1.3.15
 * `withStructuredOutput`, which falls back to an unforced call and throws when
 * no tool call comes back). Thinking stays off for these phases on Anthropic.
 */
export const STRUCTURED_OUTPUT_PHASES: ReadonlySet<DataAgentModelPhase> = new Set<DataAgentModelPhase>([
  'router',
  'planner',
  'sql',
  'chart',
  'research_scope',
  'research_reflect',
]);

/**
 * Effort of a semantic model generation phase when the admin set none for it
 * (SMQ.3, #311). `inherit`: the provider-level reasoning level, else none sent,
 * which is what every generation call sent before per-phase models.
 */
export type SemanticModelPhaseEffortDefault = PhaseEffortDefault | 'inherit';

export const SEMANTIC_MODEL_PHASE_EFFORT_DEFAULTS: Record<SemanticModelPhase, SemanticModelPhaseEffortDefault> = {
  describe: 'inherit',
  relationships: 'inherit',
  metrics: 'inherit',
  verifier: 'inherit',
  repair: 'inherit',
  domains: 'inherit',
  suggest: 'inherit',
  queryDraft: 'inherit',
};

/**
 * Semantic model phases whose calls use `withStructuredOutput` (the
 * relationships call, the domains call of SMQ.19, the suggestion call of SMS.2 and the query draft of QDS.5). Thinking stays off
 * for them on Anthropic, as for the Data Agent's structured phases.
 */
export const SEMANTIC_MODEL_STRUCTURED_OUTPUT_PHASES: ReadonlySet<SemanticModelPhase> = new Set<SemanticModelPhase>([
  'relationships',
  'domains',
  'suggest',
  'queryDraft',
]);

/**
 * How much creative suggestions (SMS.2, #461) raise the `suggest` phase's
 * temperature, capped at 1. Left out of the request, like any temperature,
 * when the model accepts none (reasoning models, Anthropic thinking).
 */
export const SUGGEST_CREATIVE_TEMPERATURE_BOOST = 0.4;
