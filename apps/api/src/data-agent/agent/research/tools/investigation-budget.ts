/**
 * Counters of the investigation of one sub-question (#858), shared by its
 * tools and checked against `dataAgent.research.investigation`. Every call
 * counts, including one that is refused; a call over a cap does no work. The
 * caps of the whole run are in `ResearchBudget`.
 */
export type InvestigationToolName = 'retrieve' | 'probe_sql' | 'submit';

export interface InvestigationBudget {
  readonly maxToolCalls: number;
  readonly maxProbes: number;
  /** Calls of every tool together. */
  readonly toolCalls: number;
  /** `probe_sql` calls. */
  readonly probes: number;
  /** Count one call (a probe is a tool call too); false, and nothing counted, once a cap is reached. */
  tryUse(kind: InvestigationToolName): boolean;
}

const whole = (n: number): number => Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));

export function createInvestigationBudget(limits: { maxToolCallsPerSubQuestion: number; maxProbesPerSubQuestion: number }): InvestigationBudget {
  const maxToolCalls = whole(limits.maxToolCallsPerSubQuestion);
  const maxProbes = whole(limits.maxProbesPerSubQuestion);
  let toolCalls = 0;
  let probes = 0;
  return {
    maxToolCalls,
    maxProbes,
    get toolCalls() {
      return toolCalls;
    },
    get probes() {
      return probes;
    },
    tryUse(kind) {
      if (toolCalls >= maxToolCalls) return false;
      if (kind === 'probe_sql') {
        if (probes >= maxProbes) return false;
        probes += 1;
      }
      toolCalls += 1;
      return true;
    },
  };
}
