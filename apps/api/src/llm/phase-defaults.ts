import { DataAgentModelPhase } from '../common/types/agent-phases';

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
