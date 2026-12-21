// The numbers behind the detail page's charts (issue #253). Each chart and its
// table read the same rows, so the table is the chart's text equivalent. The
// figures are the scorecard's, only scaled to percent: nothing is computed.
import type { BenchmarkScorecard } from '../../../types/benchmark-scorecard';
import type { ArmInfo } from './arms';

export interface CategoryRow {
  category: string;
  /** Questions in the category (the most any arm has). */
  questions: number;
  /** Per arm, in `arms` order: percent of judged trials correct; null when nothing judged. */
  values: Array<number | null>;
}

export function categoryRows(scorecard: BenchmarkScorecard, arms: readonly ArmInfo[]): CategoryRow[] {
  return scorecard.categories.map((category) => {
    let questions = 0;
    const values = arms.map((arm) => {
      const cat = scorecard.arms.find((a) => a.ref === arm.ref)?.categories.find((c) => c.category === category);
      if (!cat) return null;
      questions = Math.max(questions, cat.questions);
      return cat.accuracy.rate === null ? null : cat.accuracy.rate * 100;
    });
    return { category, questions, values };
  });
}

export interface CostPoint {
  arm: ArmInfo;
  /** Cost per correct answer, US dollars; null when the arm has no correct answer. */
  costPerCorrect: number | null;
  atLeast: boolean;
  /** Percent; null when nothing judged. */
  accuracy: number | null;
  low: number | null;
  high: number | null;
}

export function costPoints(scorecard: BenchmarkScorecard, arms: readonly ArmInfo[]): CostPoint[] {
  return arms.flatMap((arm) => {
    const a = scorecard.arms.find((s) => s.ref === arm.ref);
    if (!a) return [];
    return [
      {
        arm,
        costPerCorrect: a.cost.perCorrectUsd,
        atLeast: a.cost.atLeast,
        accuracy: a.accuracy.rate === null ? null : a.accuracy.rate * 100,
        low: a.accuracy.interval ? a.accuracy.interval.low * 100 : null,
        high: a.accuracy.interval ? a.accuracy.interval.high * 100 : null,
      },
    ];
  });
}

/** A point is plotted when it has both a cost per correct answer and an accuracy. */
export function isPlotted(p: CostPoint): p is CostPoint & { costPerCorrect: number; accuracy: number } {
  return p.costPerCorrect !== null && p.accuracy !== null;
}

/** 86.66 → "87"; null → "—". */
export function pct0(value: number | null): string {
  return value === null ? '—' : String(Math.round(value));
}
