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
 * - research_scope: Deep research scope stage (DA4.9, #342): the concept tool
 *                loop and the structured research brief. Only a Deep research
 *                run calls it.
 * - research_reflect: Deep research reflection (DA4.11, #344): one structured
 *                call after each sub-run or batch decides continue, add, drop
 *                or stop. Only a Deep research run calls it.
 * - research_investigate: Deep research investigation loop (#859): retrieves,
 *                probes and submits the statement of a sub-question with
 *                function tools. Only a Deep research run with
 *                `dataAgent.research.investigation.mode` `tools` calls it.
 */
export const DATA_AGENT_PHASES = [
  'router',
  'planner',
  'sql',
  'repair',
  'verifier',
  'explainer',
  'chart',
  'research_scope',
  'research_reflect',
  'research_investigate',
] as const;

export type DataAgentModelPhase = (typeof DATA_AGENT_PHASES)[number];

/** Per-phase override. Any field left out uses the provider-level value. */
export interface AgentPhaseConfig {
  model?: string;
  reasoningLevel?: string;
  temperature?: number;
}

/** One step of a registered model (`llm_models.steps`). */
export interface ModelStepConfig extends AgentPhaseConfig {
  /**
   * Azure OpenAI only, written by the upgrade to registered models (#1387):
   * the name the capability, context window and price are looked up by, and
   * that records hold. The address keeps the deployment (`model`, or the
   * registered model).
   */
  lookupModel?: string;
}

export type AgentPhasesConfig = Partial<
  Record<DataAgentModelPhase, AgentPhaseConfig>
>;

/**
 * Phases of semantic model generation that can each have their own model,
 * reasoning effort and temperature (SMQ.3, #311). Stored under
 * `agentConfigs.semanticModel[provider].phases[phase]` in system settings.
 * A separate list from `DATA_AGENT_PHASES`: each agent block accepts only its
 * own phase names.
 *
 * - describe:      describes a dataset, its fields and metrics
 * - relationships: names and describes relationships (and model metrics)
 * - metrics:       writes model-level metrics (resolved, used from a later SMQ issue)
 * - verifier:      reviews the assembled model
 * - repair:        repairs an element that failed a check (resolved, used from a later SMQ issue)
 * - domains:       groups the datasets into business domains (SMQ.19, structured output)
 * - suggest:       synonym and description suggestions for one element or the
 *                  fields of one dataset, outside a run (SMS.2, #461; structured
 *                  output). Creative mode raises the temperature by
 *                  `SUGGEST_CREATIVE_TEMPERATURE_BOOST`.
 * - queryDraft:    drafts the query of a query dataset from a request in
 *                  plain language, outside a run (QDS.5, #671; structured
 *                  output). The prompt holds catalog names, never a value.
 */
export const SEMANTIC_MODEL_PHASES = [
  'describe',
  'relationships',
  'metrics',
  'verifier',
  'repair',
  'domains',
  'suggest',
  'queryDraft',
] as const;

export type SemanticModelPhase = (typeof SEMANTIC_MODEL_PHASES)[number];

export type SemanticModelPhasesConfig = Partial<
  Record<SemanticModelPhase, AgentPhaseConfig>
>;
