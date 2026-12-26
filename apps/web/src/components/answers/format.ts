// The words and numbers of the Answers screens, the same on the list, the
// answer page and Insights (epic #971). No cost in money anywhere.
import type { AnswerFeedbackReason } from '../../types';
import type { AnswerSummary } from '../../types/answers';
import type { DiagnosticsOutcome, DiagnosticsRating } from '../../types/diagnostics';
import { formatDay, formatLatency, formatStarted } from '../benchmarks/format';

/** What a value that the answer did not store reads as; never 0. */
export const NOT_RECORDED = 'Not recorded';

export const RATING_LABELS: Record<DiagnosticsRating, string> = { up: 'Helpful', down: 'Not right' };

/** Why an answer was not right, short enough for a table or a chart. */
export const REASON_LABELS: Record<AnswerFeedbackReason, string> = {
  wrong_number: 'Wrong number',
  wrong_data: 'Wrong data',
  misunderstood: 'Misunderstood the question',
  incomplete: 'Incomplete',
  other: 'Something else',
};

/** The tone of an outcome, from the one status table (`StatusChip`). */
export const OUTCOME_STATUS: Record<DiagnosticsOutcome, string> = {
  answer: 'completed',
  clarification: 'pending',
  cannot_answer: 'partial',
  error: 'failed',
  stopped: 'cancelled',
};

/** 6200 → "6.2 s". */
export const durationText = (ms: number | null | undefined): string => formatLatency(ms) ?? NOT_RECORDED;

/** 14200 → "14,200". */
export const tokensText = (total: number | null | undefined): string => (total === null || total === undefined ? NOT_RECORDED : total.toLocaleString());

/** "24 Dec, 03:16 PM". */
export const timeText = (iso: string): string => formatStarted(iso) ?? '—';

/** "24 Dec 2026, 3:16 PM". */
export function dateTimeText(iso: string): string {
  const day = formatDay(iso);
  if (!day) return '—';
  return `${day}, ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso))}`;
}

/** The days a period covers, as the API used them (its end is exclusive): "27 Nov 2026 to 26 Dec 2026". */
export function daysText({ from, to }: { from: string; to: string }): string {
  return `${formatDay(from) ?? ''} to ${lastDayText(to)}`;
}

/** The last day of a period whose end is exclusive. */
export const lastDayText = (to: string): string => formatDay(new Date(new Date(to).getTime() - 1).toISOString()) ?? '';

/** "26 Dec", with the year when it is not this one. */
export function dayText(iso: string, today: Date = new Date()): string {
  const day = new Date(iso);
  if (Number.isNaN(day.getTime())) return '—';
  if (day.getFullYear() !== today.getFullYear()) return formatDay(iso) ?? '—';
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(day);
}

/** 75 of 96 → "78%"; null when nothing was rated. */
export const percentText = (part: number, whole: number): string | null => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : null);

/** The models of an answer besides its main one. */
export const otherModels = (row: Pick<AnswerSummary, 'model' | 'models'>): string[] => (row.model ? row.models.filter((m) => m !== row.model) : []);

/** Who asked: the name the API sends, else the one of the users list, else the start of the id. */
export function personName(row: Pick<AnswerSummary, 'userId' | 'userName'>, names: ReadonlyMap<string, string>): string {
  return row.userName || names.get(row.userId) || `User ${row.userId.slice(0, 8)}`;
}

/** What a download that was cut says; null when the file holds every answer. */
export function truncationText(file: { truncated: boolean; count: number | null; total: number | null }, max: number): string | null {
  if (!file.truncated) return null;
  const count = (file.count ?? max).toLocaleString();
  return file.total !== null ? `Exported the newest ${count} of ${file.total.toLocaleString()} answers.` : `Exported the newest ${count} answers only.`;
}
