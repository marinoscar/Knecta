// Wording of the trial page (issue #254, docs/specs/BENCHMARKS.md §8.2, §8.3,
// §11.5): checks, reasons, mismatch kinds and guards. Pure functions; never a
// result value (the API stores none).
import type { BenchmarkTrialDetail } from '../../../types/benchmarks';

/** One named check as the page reads it: the API sends `pass` (older shapes `outcome`). */
export interface TrialCheckView {
  name: string;
  label: string;
  outcome: 'passed' | 'failed' | 'unknown';
  detail: string | null;
}

const CHECK_LABEL: Record<string, string> = {
  outcome: 'Outcome is the one expected',
  rows: 'Rows match the reference',
  no_sql: 'No query was sent',
  declared_joins: 'Every join is a declared relationship',
  findings: 'The research report has the findings expected',
  unanswered: 'The research report lists what it could not answer',
};

/** "wrong_result" → "wrong result". */
export function words(code: string): string {
  return code.replace(/_/g, ' ');
}

export function checkView(check: BenchmarkTrialDetail['checks'][number]): TrialCheckView {
  const pass = typeof check.pass === 'boolean' ? check.pass : check.outcome === 'passed' || check.outcome === 'pass' ? true : check.outcome === 'failed' || check.outcome === 'fail' ? false : null;
  return {
    name: check.name,
    label: CHECK_LABEL[check.name] ?? words(check.name),
    outcome: pass === null ? 'unknown' : pass ? 'passed' : 'failed',
    detail: typeof check.detail === 'string' && check.detail ? check.detail : null,
  };
}

const MISMATCH: Record<string, string> = {
  row_count: 'The row counts differ',
  column_count: 'Too few columns',
  columns_not_matched: 'An expected column was not found in the result',
  row_order: 'The rows are in a different order (order matters for this question)',
  row_values: 'An expected row was not found in the result',
  no_sql: 'No SQL was produced',
  sql_failed: 'The SQL failed when re-run',
  no_primary_finding: 'The research report has no primary finding',
};

export function mismatchText(kind: string | null | undefined): string | null {
  if (!kind) return null;
  return MISMATCH[kind] ?? words(kind);
}

/** "57 rows", "1 row"; null when not recorded. */
export function rowsText(n: unknown): string | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'row' : 'rows'}`;
}

const GUARD_LABEL: Record<string, string> = {
  conceptCoverage: 'Concept coverage',
  ambiguousDate: 'Ambiguous date',
  competingMeasures: 'Competing measures',
  requirements: 'Requirements check',
  answerCheck: 'Answer numbers',
  emptyResultProbe: 'Empty-result probe',
  sourceChanges: 'Source changes',
  datasetsOnly: 'Datasets only',
  periodCoverage: 'Period coverage',
};

export interface GuardView {
  key: string;
  label: string;
  /** The guard acted on this answer (asked, sent back, rewrote or probed). */
  fired: boolean;
  /** "2 concepts missing", "outcome rewritten"; null when there is nothing to add. */
  detail: string | null;
}

/** The recorded guard outcomes (`metrics.guards`); an absent guard did not run and is not listed. */
export function guardViews(guards: unknown): GuardView[] {
  if (!guards || typeof guards !== 'object' || Array.isArray(guards)) return [];
  return Object.entries(guards as Record<string, unknown>).map(([key, raw]) => {
    const g = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const parts: string[] = [];
    if (typeof g.missing === 'number' && g.missing > 0) parts.push(`${g.missing} ${g.missing === 1 ? 'concept' : 'concepts'} missing`);
    if (typeof g.matched === 'number' && g.matched > 0) parts.push(`${g.matched} broken ${g.matched === 1 ? 'element' : 'elements'}`);
    if (g.clarified === true) parts.push('asked to clarify');
    if (g.roundLimitReached === true) parts.push('round limit reached');
    if (typeof g.unmet === 'number' && g.unmet > 0) parts.push(`${g.unmet} unmet`);
    if (typeof g.probes === 'number') parts.push(`${g.probes} ${g.probes === 1 ? 'probe' : 'probes'}`);
    if (g.repaired === true) parts.push('repaired');
    if (typeof g.outcome === 'string' && g.outcome) parts.push(`outcome ${words(g.outcome)}`);
    if (g.checked === false) parts.push('could not run');
    return { key, label: GUARD_LABEL[key] ?? words(key), fired: g.fired === true, detail: parts.length > 0 ? parts.join(' · ') : null };
  });
}

/** The models that served the trial (`metrics.models`): provider, model and calls. */
export function modelViews(models: unknown): Array<{ provider: string; model: string; calls: number }> {
  if (!Array.isArray(models)) return [];
  return models
    .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
    .map((m) => ({ provider: String(m.provider ?? ''), model: String(m.model ?? ''), calls: typeof m.calls === 'number' ? m.calls : 0 }));
}

/** The expected outcome of a question graded without reference SQL ("cannot answer"). */
export function expectText(expect: unknown): string | null {
  if (typeof expect === 'string') return words(expect);
  if (expect && typeof expect === 'object' && typeof (expect as { outcome?: unknown }).outcome === 'string') return words((expect as { outcome: string }).outcome);
  return null;
}
