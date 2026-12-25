/**
 * The ambiguous date guard on a plan (#853). The router's guard reads the
 * simple tier's query; on the analytical tier there is no query yet, so the
 * same check (`checkAmbiguousDate`) runs on what each step measures, before
 * SQL is written. The step's own words stand in for the SQL when the check
 * looks for the date the model chose.
 *
 * One measured dataset at a time: two facts with one date each are clear, and
 * together they would look like two candidate dates.
 */
import type { PlanArtifact } from '../types';
import { checkAmbiguousDate, type AmbiguousDateInput, type AmbiguousDateResult } from './ambiguous-date';

export function checkPlanDates(
  plan: Pick<PlanArtifact, 'steps' | 'filters' | 'timeWindow'>,
  input: Omit<AmbiguousDateInput, 'query'>,
): { outcome: AmbiguousDateResult['outcome']; clarifications: Array<NonNullable<AmbiguousDateResult['clarification']>> } | null {
  const results: AmbiguousDateResult[] = [];
  const seen = new Set<string>();
  for (const step of plan.steps ?? []) {
    if (step.strategy === 'python' || !step.datasets?.length) continue;
    const measured = step.measureDatasets?.length ? step.measureDatasets.map((d) => [d]) : [[]];
    for (const measureDatasets of measured) {
      const key = JSON.stringify([measureDatasets, [...step.datasets].sort()]);
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(
        checkAmbiguousDate({
          ...input,
          query: {
            sql: [step.description, step.expectedOutput, ...(plan.filters ?? []), plan.timeWindow].filter(Boolean).join('\n'),
            datasetsUsed: step.datasets,
            measureDatasets,
            // The joins are not chosen yet
            relationshipsUsed: [],
          },
        }),
      );
    }
  }
  if (results.length === 0) return null;
  const open = results.filter((r) => r.clarification);
  const { outcome } = open[0] ?? results.find((r) => r.outcome.resolvedBy) ?? results.find((r) => r.outcome.candidates.length > 0) ?? results[0];
  const questions = new Map(open.map((r) => [r.clarification!.question, r.clarification!]));
  return { outcome, clarifications: [...questions.values()] };
}
