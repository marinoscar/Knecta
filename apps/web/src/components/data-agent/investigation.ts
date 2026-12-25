// The investigation loop of Deep research on the screen (DA6.16, #860;
// docs/specs/DATA_AGENT_RESEARCH.md section 11): the words of its steps and of
// its codes, and the counts of each sub-question. Pure functions only, so the
// activity log, the running findings, the report and the Insights panel say
// the same thing.
import type { MessageResearchMetadata, ResearchInvestigation } from '../../types';

/** Why a statement or a refusal was sent back, or a sub-question ended, in words. The one table of these codes. */
export const INVESTIGATION_CODE_TEXT: Record<string, string> = {
  not_read_only: 'not read-only',
  not_a_dataset: 'reads something that is not a dataset',
  cross_connection: 'needs another connection',
  join_not_declared: 'join not declared',
  join_not_checked: 'join could not be checked',
  fan_out: 'a join would count rows more than once',
  metric_adapted: 'metric not used as defined',
  dry_run_failed: 'dry run failed',
  execution_failed: 'query failed',
  empty_filter: 'a filter matches no rows',
  look_again_first: 'one more search is needed before giving up',
  period_not_asked: 'the question names no period, so all the data is used',
  limit_reached: 'limit reached',
  too_generic: 'search too general',
  no_tool_call: 'the model did not take a step',
  tool_budget_exhausted: 'the agent used all its steps without an accepted statement',
};

/** The words of a code; null for one this build does not know. */
export function investigationCodeText(code: unknown): string | null {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(INVESTIGATION_CODE_TEXT, code) ? INVESTIGATION_CODE_TEXT[code] : null;
}

const countOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const count = (n: number, word: string, many = `${word}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`;

/** One step of the loop from its `activity` event; null for any other kind. */
export function investigationStep(kind: unknown, detail: Record<string, unknown> | null | undefined): { main: string; detail?: string } | null {
  const d = detail ?? {};
  switch (kind) {
    case 'retrieve_done': {
      const added = countOf(d.datasetsAdded);
      return { main: 'Looked for more data', detail: added === null ? undefined : added === 0 ? 'no new datasets' : `${count(added, 'dataset')} added` };
    }
    case 'probe_done': {
      const rows = countOf(d.rowCount);
      return { main: 'Checked a sample', detail: rows === null ? 'no result' : count(rows, 'row') };
    }
    case 'submit_checked':
      return d.accepted === true
        ? { main: 'Statement accepted' }
        : { main: 'Statement not accepted', detail: investigationCodeText(d.code) ?? undefined };
    default:
      return null;
  }
}

export const INVESTIGATION_FALLBACK_NOTE = 'The agent could not search again on this model; each sub-question was answered in one pass.';
export const EXPLORATION_NOTE = 'Exploration, not part of the answer';

export interface InvestigationRow {
  key: string;
  /** The sub-question's text. */
  text: string;
  /** "2 searches · 3 probes · 2 statements submitted · 1 not accepted (join not declared)" */
  summary: string;
}

export interface InvestigationView {
  rows: InvestigationRow[];
  /** At least one sub-question ran in one pass because the model could not call the tools. */
  fallback: boolean;
}

/** "1 not accepted (join not declared)", "3 not accepted (join not declared, 2 × query failed)". */
function rejectedText(rejected: unknown): string | null {
  const list = Array.isArray(rejected) ? rejected : [];
  if (list.length === 0) return null;
  const byWords = new Map<string, number>();
  for (const r of list) {
    const words = investigationCodeText((r as { code?: unknown } | null)?.code);
    if (words) byWords.set(words, (byWords.get(words) ?? 0) + 1);
  }
  const why = [...byWords].map(([words, n]) => (n > 1 ? `${n} × ${words}` : words)).join(', ');
  return `${list.length} not accepted${why ? ` (${why})` : ''}`;
}

function summaryOf(i: Partial<ResearchInvestigation>): string | null {
  if (i.crossSource === 'pipeline') return 'Answered in one pass: its data is on more than one connection';
  // The one-pass mode has no steps to count; its fallback has its own note
  if (i.mode !== 'tools' || i.fallback) return null;
  return [
    count(countOf(i.retrieves) ?? 0, 'search', 'searches'),
    count(countOf(i.probes) ?? 0, 'probe'),
    `${count(countOf(i.submits) ?? 0, 'statement')} submitted`,
    rejectedText(i.rejected),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What the loop did per sub-question; null when the run did not use it. */
export function investigationView(research: Pick<Partial<MessageResearchMetadata>, 'brief' | 'subQuestions'> | null | undefined): InvestigationView | null {
  const list = Array.isArray(research?.subQuestions) ? research.subQuestions : [];
  const texts = research?.brief?.subQuestions ?? [];
  const rows: InvestigationRow[] = [];
  let fallback = false;
  list.forEach((s, i) => {
    const investigation = s?.investigation;
    if (!investigation || typeof investigation !== 'object') return;
    if (investigation.fallback === 'pipeline') fallback = true;
    const summary = summaryOf(investigation);
    if (!summary) return;
    rows.push({ key: s.subQuestionId ?? `sq-${i}`, text: texts.find((t) => t.id === s.subQuestionId)?.text ?? `Sub-question ${i + 1}`, summary });
  });
  return rows.length > 0 || fallback ? { rows, fallback } : null;
}
