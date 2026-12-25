import type { ConceptCoverageInfo, RoutingInfo } from '../types';

/**
 * Routing metadata of a message (DA2.13). With the fast path off the Planner
 * was the entry point and the tier follows the plan.
 */
export function routingMetadata(
  routing: RoutingInfo | null | undefined,
  plan: { complexity?: string; shouldClarify?: boolean } | null | undefined,
  /** Concept coverage check of the run (DA3.1); absent when the guard is off. */
  conceptCoverage?: ConceptCoverageInfo | null,
): RoutingInfo {
  if (routing) return conceptCoverage ? { ...routing, conceptCoverage } : routing;
  const tier: RoutingInfo['tier'] = plan?.shouldClarify
    ? 'clarify'
    : plan?.complexity === 'conversational'
      ? 'conversational'
      : plan?.complexity === 'information'
        ? 'information'
        : 'analytical';
  // The router always records routing, so none means the fast path was off
  return {
    fastPath: false,
    route: null,
    tier,
    escalated: false,
    repairs: 0,
    ...(conceptCoverage ? { conceptCoverage } : {}),
  };
}
