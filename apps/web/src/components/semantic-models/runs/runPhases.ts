/** The phases of a run as its live view lists them (#646), from its progress. Pure. */
import { furthestStep, RUN_STEPS, type CheckedRelationship, type RunProgressState, type RunStepName } from '../../../services/semanticModelRunProgress';
import { shareText } from '../review/crossSourceProof';
import { proofSentence } from '../review/relationshipEvidence';

export type PhaseState = 'done' | 'active' | 'waiting' | 'stopped';

export interface RunPhase {
  key: string;
  label: string;
  state: PhaseState;
  detail: string | null;
}

const n = (v: number) => v.toLocaleString('en-US');

const PHASES: { key: string; label: string; last: RunStepName }[] = [
  { key: 'profile', label: 'Profile the tables', last: 'profile_tables' },
  { key: 'describe', label: 'Describe tables and fields', last: 'describe_datasets' },
  { key: 'inside', label: 'Find and prove relationships', last: 'prove_relationships' },
  { key: 'across', label: 'Relationships across connections', last: 'cross_source_relationships' },
  { key: 'domains', label: 'Suggest domains', last: 'suggest_domains' },
  { key: 'metrics', label: 'Propose and check metrics', last: 'check_metrics' },
  { key: 'verify', label: 'Verify and save the model', last: 'persist_model' },
];

const countOf = (list: CheckedRelationship[], outcome: CheckedRelationship['outcome']) => list.filter((r) => r.outcome === outcome).length;

/** "3 checked: 2 proved, 1 not added". */
function checkedText(list: CheckedRelationship[]): string {
  const parts = [
    [countOf(list, 'passed'), 'proved'],
    [countOf(list, 'inconclusive'), 'not proven'],
    [countOf(list, 'failed'), 'not added'],
  ].filter(([v]) => (v as number) > 0);
  return `${n(list.length)} checked: ${parts.map(([v, word]) => `${n(v as number)} ${word}`).join(', ')}`;
}

export interface PhasesOptions {
  /** How many sources the run reads. */
  sources: number;
  /** Their names, when there are two to name. */
  between?: [string, string] | null;
  tables: number;
  outcome: 'running' | 'completed' | 'stopped';
}

export function runPhases(progress: RunProgressState, { sources, between, tables, outcome }: PhasesOptions): RunPhase[] {
  const several = sources > 1;
  const step = furthestStep(progress);
  const listed = PHASES.filter((p) => several || p.key !== 'across');
  const reached = listed.findIndex((p) => step <= RUN_STEPS.indexOf(p.last));
  const found = progress.relationships ?? [];
  const total = progress.totalTables ?? tables;
  const failed = progress.failedTables?.length ?? 0;

  const ofTotal = (count: number) => `${n(count)} of ${n(total)}${failed > 0 ? `, ${n(failed)} failed` : ''}`;

  const detailOf = (key: string, state: PhaseState): string | null => {
    if (state === 'waiting') return null;
    if (key === 'profile' && state !== 'done' && progress.profiledTables !== undefined) return ofTotal(progress.profiledTables);
    if (key === 'profile') return `${n(total)} ${total === 1 ? 'table' : 'tables'}`;
    if (key === 'describe') return ofTotal(progress.completedTables ?? 0);
    if (!several || (key !== 'inside' && key !== 'across')) return null;
    const own = found.filter((r) => r.crossSource === (key === 'across'));
    const checked = own.length > 0 ? checkedText(own) : state === 'done' ? 'None checked' : null;
    const comparing = key === 'across' && state === 'active' && between ? `Comparing keys between ${between[0]} and ${between[1]}` : null;
    return [comparing, checked].filter(Boolean).join(' · ') || null;
  };

  return listed.map((p, i) => {
    let state: PhaseState;
    if (outcome === 'completed') state = 'done';
    else if (step < 0) state = 'waiting';
    else state = i < reached ? 'done' : i > reached ? 'waiting' : outcome === 'stopped' ? 'stopped' : 'active';
    return { key: p.key, label: several && p.key === 'inside' ? 'Relationships inside each connection' : p.label, state, detail: detailOf(p.key, state) };
  });
}

/** `crm_accounts.account_id`; a key of several columns as `crm_accounts (a, b)`. */
export function endText(dataset: string, columns: readonly string[]): string {
  return columns.length === 1 ? `${dataset}.${columns[0]}` : `${dataset} (${columns.join(', ')})`;
}

/** What the check of a relationship found, in the words of the review tab. */
export function foundSentence(r: CheckedRelationship): string {
  if (!r.crossSource && r.outcome === 'passed') return typeof r.matchRate === 'number' ? `Proved in the data source: ${shareText(r.matchRate)} match` : 'Proved in the data source';
  const said = proofSentence({
    checkStatus: r.outcome,
    reasonCode: r.reasonCode ?? null,
    evidence: r.crossSource ? { kind: 'cross_source', sampledKeys: r.sampledKeys, matchedKeys: r.matchedKeys, matchRate: r.matchRate } : {},
  });
  if (r.outcome === 'passed') return `Proved in DuckDB: ${said}`;
  return r.outcome === 'failed' ? `Not added: ${said.charAt(0).toLowerCase()}${said.slice(1)}` : said;
}
