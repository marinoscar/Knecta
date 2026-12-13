/**
 * Phases of the Data Agent that can each have their own model and reasoning
 * effort (DA2.9, #117). Stored under
 * `agentConfigs.dataAgent[provider].phases[phase]` in system settings.
 *
 * - router:    chooses the tier (and, from DA2.13, writes simple SQL)
 * - planner:   writes the analytical plan (structured output)
 * - sql:       writes SQL per step (structured output) and analysis Python
 * - repair:    repairs SQL that failed a pilot run
 * - verifier:  writes the verification Python
 * - explainer: writes the answer text
 * - chart:     builds the chart specification (structured output)
 */
export const DATA_AGENT_PHASES = [
  'router',
  'planner',
  'sql',
  'repair',
  'verifier',
  'explainer',
  'chart',
] as const;

export type DataAgentModelPhase = (typeof DATA_AGENT_PHASES)[number];

/** Per-phase override. Any field left out uses the provider-level value. */
export interface AgentPhaseConfig {
  model?: string;
  reasoningLevel?: string;
  temperature?: number;
}

export type AgentPhasesConfig = Partial<
  Record<DataAgentModelPhase, AgentPhaseConfig>
>;
