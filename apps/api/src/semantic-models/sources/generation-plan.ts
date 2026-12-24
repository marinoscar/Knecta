/**
 * What the creator of a generation run asked for beyond its tables, kept in
 * `semantic_model_runs.plan` until the model exists (a regeneration run keeps
 * its `RegenerationPlan` there).
 */
export type GenerationPlan = { kind: 'generation'; description: string };

/** Null without a description: the run then stores no plan, as before. */
export function generationPlan(description: string | undefined): GenerationPlan | null {
  const text = description?.trim();
  return text ? { kind: 'generation', description: text } : null;
}

/** The description given for the model of a run; null when there is none. */
export function plannedDescription(plan: unknown): string | null {
  const p = plan as Partial<GenerationPlan> | null | undefined;
  return p?.kind === 'generation' && typeof p.description === 'string' ? p.description : null;
}
