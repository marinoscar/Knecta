/** The parts of Knecta that call a model (`docs/specs/AI-USAGE.md`, "Features"). Stored in `ai_usage_events.feature`. */
export const AI_FEATURES = [
  'data_agent',
  'deep_research',
  'semantic_model_generation',
  'semantic_model_suggestions',
  'semantic_model_drafts',
  'domain_suggestions',
  'ontology_build',
  'business_search',
  'verified_queries',
  'provider_test',
  'benchmarks',
  'unattributed',
] as const;

export type AiFeature = (typeof AI_FEATURES)[number];

/** Benchmark work and calls of no known feature never count toward a person's daily cap. */
export function featureCountsTowardCap(feature: AiFeature): boolean {
  return feature !== 'benchmarks' && feature !== 'unattributed';
}
