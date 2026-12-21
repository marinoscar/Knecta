/**
 * CSV of a scorecard (BM.11, #248; docs/specs/BENCHMARKS.md §9, §13
 * `GET /api/benchmarks/:id/export?format=csv`).
 *
 * One row per arm (`scope` = `arm`, `category` empty) followed by one row per
 * arm × category (`scope` = `category`), in the scorecard's order. Every
 * figure is copied from the scorecard unchanged (shares are fractions 0..1),
 * so the CSV and the JSON export always agree.
 *
 * Cells are quoted when needed, and a text cell that starts with `=`, `+`,
 * `-`, `@`, tab or carriage return is prefixed with `'` so a spreadsheet does
 * not run it as a formula (arm labels and categories are user text).
 */
import type { Scorecard, ScorecardGroupMetrics } from '../scorecard';

export const SCORECARD_CSV_COLUMNS = [
  'scope',
  'arm_ref',
  'arm_label',
  'mode',
  'control',
  'category',
  'rank',
  'tied',
  'provisional',
  'trials',
  'questions',
  'passes',
  'fails',
  'judged',
  'errors',
  'skipped',
  'accuracy',
  'accuracy_low',
  'accuracy_high',
  'all_trials_pass_questions',
  'all_trials_pass_of',
  'all_trials_pass_share',
  'reliability_score',
  'cost_total_usd',
  'cost_median_per_trial_usd',
  'cost_per_correct_usd',
  'cost_at_least',
  'latency_median_ms',
  'latency_p90_ms',
  'time_to_first_text_median_ms',
  'llm_calls_median',
  'retrieval_recall_mean',
  'top_failure_reason',
  'headline_withheld',
] as const;

type Cell = string | number | boolean | null | undefined;

export function csvCell(value: Cell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function metricCells(m: ScorecardGroupMetrics): Cell[] {
  return [
    m.trials,
    m.questions,
    m.accuracy.passes,
    m.accuracy.fails,
    m.accuracy.judged,
    m.errors,
    m.skipped,
    m.accuracy.rate,
    m.accuracy.interval?.low ?? null,
    m.accuracy.interval?.high ?? null,
    m.allTrialsPass.questions,
    m.allTrialsPass.of,
    m.allTrialsPass.share,
    m.reliabilityScore,
    m.cost.totalUsd,
    m.cost.medianPerTrialUsd,
    m.cost.perCorrectUsd,
    m.cost.atLeast,
    m.latency.medianMs,
    m.latency.p90Ms,
    m.latency.medianTimeToFirstTextMs,
    m.medianLlmCalls,
    m.meanRetrievalRecall,
    m.failureReasons[0]?.reason ?? null,
  ];
}

/** The scorecard as CSV rows (header first), without line endings. */
export function scorecardCsvRows(scorecard: Scorecard): string[] {
  const withheld = scorecard.health.headlineWithheld;
  const rows: string[] = [SCORECARD_CSV_COLUMNS.join(',')];
  const line = (cells: Cell[]) => rows.push(cells.map(csvCell).join(','));
  for (const arm of scorecard.arms) {
    line([
      'arm',
      arm.ref,
      arm.label,
      arm.mode,
      arm.control,
      null,
      arm.ranking.rank,
      arm.ranking.tied,
      arm.ranking.provisional,
      ...metricCells(arm),
      withheld,
    ]);
  }
  for (const arm of scorecard.arms) {
    for (const cat of arm.categories) {
      line(['category', arm.ref, arm.label, arm.mode, arm.control, cat.category, null, null, null, ...metricCells(cat), withheld]);
    }
  }
  return rows;
}

/** The scorecard as a CSV document (CRLF line endings, RFC 4180). */
export function scorecardToCsv(scorecard: Scorecard): string {
  return scorecardCsvRows(scorecard).join('\r\n') + '\r\n';
}
