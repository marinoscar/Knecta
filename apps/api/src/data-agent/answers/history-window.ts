/**
 * The history window of Answers (ANS.4, #975; docs/specs/ANSWERS.md): what the
 * Answers routes show goes back `dataAgent.diagnostics.retentionDays` days, as
 * the traces do (`TraceRetentionService`). It hides, it deletes nothing. An
 * answer whose review has `keep_traces` is shown however old it is.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 404 code: the answer is older than the history window and nobody keeps it. */
export const ANSWER_OUTSIDE_HISTORY = 'ANSWER_OUTSIDE_HISTORY';

/** The oldest time still shown; null when `retentionDays` is 0 (keep everything). */
export function historyCutoff(now: Date, retentionDays: number): Date | null {
  return retentionDays > 0 ? new Date(now.getTime() - retentionDays * DAY_MS) : null;
}

/** A window that leaves something out of the period that was asked for. */
export interface HistoryWindow {
  /** The cutoff: older answers are left out. */
  from: Date;
  /** The older answers that a review keeps. */
  keptMessageIds: readonly string[];
}

/** The period with `from` moved to the cutoff; one that ends before the cutoff becomes empty. */
export function clampPeriod(period: { from: Date; to: Date }, history: HistoryWindow | null): { from: Date; to: Date } {
  if (!history || history.from <= period.from) return period;
  return { from: history.from < period.to ? history.from : period.to, to: period.to };
}
