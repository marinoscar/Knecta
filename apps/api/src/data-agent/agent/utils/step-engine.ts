import type { AnswerSources } from '../../../ontologies/sources/answer-sources';
import { sqlDialectOf, type SqlDialect } from '../../../common/sql/sql-analysis';
import type { JoinPlanArtifact, PlanArtifact, StepResult } from '../types';

/**
 * The engine of each step's statement (#649). With one connection it is the
 * run's for every step; with several, the one of the step's connection, and
 * DuckDB for a combine step.
 */
export interface EngineState {
  sources?: AnswerSources | null;
  databaseType?: string | null;
  joinPlan?: Pick<JoinPlanArtifact, 'steps'> | null;
}

/** The database type of a step's statement. */
export function databaseTypeOfStep(state: EngineState, stepId: number): string {
  const own = state.databaseType ?? '';
  if (!state.sources) return own;
  const step = state.joinPlan?.steps?.find((s) => s.stepId === stepId);
  if (step?.combine) return 'duckdb';
  return state.sources.databaseTypeOf(step?.sourceKey) ?? own;
}

export const dialectOfStep = (state: EngineState, stepId: number): SqlDialect | null => sqlDialectOf(databaseTypeOfStep(state, stepId));

/** Whether a step may use result values of another one: never across connections, and never of a combine. */
export function sharesConnection(state: EngineState, stepId: number, otherId: number): boolean {
  if (!state.sources) return true;
  const [own, other] = [stepId, otherId].map((id) => state.joinPlan?.steps?.find((s) => s.stepId === id));
  return Boolean(own?.sourceKey) && own?.sourceKey === other?.sourceKey;
}

/** The steps whose results answer the question: without those that only feed a combine. */
export const answeringSteps = <T extends Pick<StepResult, 'partOf'>>(steps: readonly T[]): T[] => steps.filter((s) => s.partOf === undefined);

/** The plan as the phases that read results see it. */
export function answeringPlan(plan: PlanArtifact): PlanArtifact {
  return plan.steps.some((s) => s.partOf !== undefined) ? { ...plan, steps: answeringSteps(plan.steps) } : plan;
}
