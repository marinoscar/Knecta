/**
 * Per-run counter of concept tool calls (DA4.8, #341), shared by the four
 * tools of one research run and checked against
 * `dataAgent.research.maxConceptToolCalls`. Every call counts, including one
 * that finds nothing; a call over the cap does no work.
 */
export interface ConceptToolBudget {
  readonly max: number;
  readonly used: number;
  /** Count one call; false (and nothing counted) once `used` has reached `max`. */
  tryUse(): boolean;
}

export function createConceptToolBudget(maxConceptToolCalls: number): ConceptToolBudget {
  const max = Math.max(0, Math.floor(Number.isFinite(maxConceptToolCalls) ? maxConceptToolCalls : 0));
  let used = 0;
  return {
    max,
    get used() {
      return used;
    },
    tryUse() {
      if (used >= max) return false;
      used += 1;
      return true;
    },
  };
}
