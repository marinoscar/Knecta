import type { RunPartCounts } from '../context/run-context-summary';

/**
 * What the creator of a generation run asked for beyond its tables, kept in
 * `semantic_model_runs.plan` until the model exists (a regeneration run keeps
 * its `RegenerationPlan` there). `context`: the size of the context the run
 * reads, which stays when its parts have become the model's (#1340).
 */
export type GenerationPlan = { kind: 'generation'; description?: string; context?: RunPartCounts };

/** Null with neither a description nor a context: the run then stores no plan. */
export function generationPlan(description: string | undefined, context?: RunPartCounts): GenerationPlan | null {
  const text = description?.trim();
  if (!text && !context) return null;
  return { kind: 'generation', ...(text ? { description: text } : {}), ...(context ? { context } : {}) };
}

/** The description given for the model of a run; null when there is none. */
export function plannedDescription(plan: unknown): string | null {
  const p = plan as Partial<GenerationPlan> | null | undefined;
  return p?.kind === 'generation' && typeof p.description === 'string' ? p.description : null;
}

/** The size of the context the run was started with; null when it was not recorded. */
export function plannedContext(plan: unknown): RunPartCounts | null {
  const p = plan as Partial<GenerationPlan> | null | undefined;
  return (p?.kind === 'generation' && p.context) || null;
}
