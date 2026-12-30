/**
 * Pure helpers of the run report screens (SMQ.14): the words of an outcome,
 * the steps of a run grouped as a person reads them, durations, and the
 * figures of the four tiles. Everything here reads the report the API stored;
 * nothing is recomputed from the model.
 */
import type { RunPhaseReport, RunPhaseStatus, RunWithReport, SemanticModelRunReport } from '../../../services/semanticModelRuns';

export const OUTCOME_CHIP: Record<string, { status: string; label: string }> = {
  completed: { status: 'completed', label: 'Completed' },
  completed_with_warnings: { status: 'partial', label: 'Finished with warnings' },
  failed: { status: 'failed', label: 'Failed' },
  interrupted: { status: 'failed', label: 'Interrupted' },
  abandoned: { status: 'failed', label: 'Never started' },
};

/** "4 min 12 s", "38 s", "1 h 3 min". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Time from start (or creation) to end; null while it has no end. */
export function runDurationMs(run: Pick<RunWithReport, 'startedAt' | 'completedAt' | 'createdAt' | 'updatedAt' | 'status'>): number | null {
  const start = run.startedAt ?? run.createdAt;
  const end = run.completedAt ?? (run.status === 'cancelled' || run.status === 'failed' ? run.updatedAt : null);
  if (!start || !end) return null;
  return new Date(end).getTime() - new Date(start).getTime();
}

export const n = (v: number) => v.toLocaleString('en-US');

export function plural(count: number, one: string, many: string): string {
  return `${n(count)} ${count === 1 ? one : many}`;
}

/** The steps a person reads, each made of the graph nodes (phases) of the report. */
export const STEP_GROUPS: { key: string; label: string; phases: string[]; optional?: boolean }[] = [
  // #1339: runs before it never had the step
  { key: 'context', label: 'Read your context', phases: ['read_context'], optional: true },
  { key: 'profile', label: 'Profile the tables', phases: ['profile_tables'] },
  // #1347: runs before it never had the step
  { key: 'evidence', label: 'Learn from how the data is used', phases: ['collect_evidence'], optional: true },
  { key: 'describe', label: 'Describe datasets and fields', phases: ['describe_datasets'] },
  { key: 'relationships', label: 'Find and prove relationships', phases: ['discover_relationships', 'generate_relationships', 'prove_relationships'] },
  // #645: only a run over several connections has it
  { key: 'across', label: 'Relationships across connections', phases: ['cross_source_relationships'], optional: true },
  // SMQ.19: listed only for a run that has the phase (runs before it never had the step)
  { key: 'domains', label: 'Suggest domains', phases: ['suggest_domains'], optional: true },
  { key: 'metrics', label: 'Propose and check metrics', phases: ['propose_metrics', 'check_metrics'] },
  { key: 'assemble', label: 'Assemble the model', phases: ['assemble_model'] },
  { key: 'validate', label: 'Verify and validate against Ossie', phases: ['validate_model'] },
];

const STATUS_RANK: Record<RunPhaseStatus, number> = { skipped: 0, done: 1, partial: 2, failed: 3 };

export interface RunStep {
  key: string;
  label: string;
  /** Null when the run never reached the step. */
  status: RunPhaseStatus | null;
  /** Short words for the chip ("Done", "12 of 13", "Not reached"). */
  chip: string;
  color: 'success' | 'warning' | 'error' | 'default';
}

function words(name: string): string {
  const w = name.replace(/_/g, ' ');
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** The steps of the run in order, with a status each. Unknown phase names are listed too, never dropped. */
export function runSteps(report: SemanticModelRunReport): RunStep[] {
  const phases = report.phases ?? [];
  const known = new Set(STEP_GROUPS.flatMap((g) => g.phases));
  const across = phases.some((p) => p.name === 'cross_source_relationships');
  const groups = [
    ...STEP_GROUPS.filter((g) => !g.optional || phases.some((p) => g.phases.includes(p.name))).map((g) =>
      across && g.key === 'relationships' ? { ...g, label: 'Relationships inside each connection' } : g,
    ),
    ...phases.filter((p) => !known.has(p.name)).map((p) => ({ key: p.name, label: words(p.name), phases: [p.name] })),
  ];
  const tablesPartial = `${n(report.datasets.generated)} of ${n(report.datasets.selected)}`;
  return groups.map((g) => {
    const members = phases.filter((p) => g.phases.includes(p.name));
    if (members.length === 0) return { key: g.key, label: g.label, status: null, chip: 'Not reached', color: 'default' as const };
    const status = members.map((p) => p.status).reduce((a, b) => (STATUS_RANK[b] > STATUS_RANK[a] ? b : a));
    // Everything skipped is skipped; one done member among skipped ones is done
    const effective: RunPhaseStatus = status === 'skipped' ? 'skipped' : status;
    const chip =
      effective === 'done'
        ? 'Done'
        : effective === 'skipped'
          ? 'Skipped'
          : effective === 'failed'
            ? 'Failed'
            : g.key === 'profile' || g.key === 'describe'
              ? tablesPartial
              : 'Partly done';
    const color = effective === 'done' ? 'success' : effective === 'failed' ? 'error' : effective === 'partial' ? 'warning' : 'default';
    return { key: g.key, label: g.label, status: effective, chip, color };
  });
}

export interface RunCost {
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  warehouseQueries: number;
}

/** Sums of the phases; the run row's own totals when the phases have none (older runs). */
export function runCost(run: Pick<RunWithReport, 'llmCalls' | 'promptTokens' | 'completionTokens'>, report: SemanticModelRunReport | null | undefined): RunCost {
  const phases: RunPhaseReport[] = report?.phases ?? [];
  const sum = (f: (p: RunPhaseReport) => number) => phases.reduce((acc, p) => acc + (f(p) || 0), 0);
  return {
    llmCalls: run.llmCalls ?? sum((p) => p.llmCalls),
    promptTokens: run.promptTokens ?? sum((p) => p.promptTokens),
    completionTokens: run.completionTokens ?? sum((p) => p.completionTokens),
    warehouseQueries: sum((p) => p.warehouseQueries),
  };
}

/** The checks of every relationship of the run; the report counts those between connections apart. Null when nothing was counted. */
export function relationshipChecks({ relationships: { checks, crossSource } }: SemanticModelRunReport) {
  if (!checks || !crossSource) return checks ?? crossSource?.checks ?? null;
  const both = crossSource.checks;
  return {
    passed: checks.passed + both.passed,
    inconclusive: checks.inconclusive + both.inconclusive,
    failed: checks.failed + both.failed,
    notChecked: checks.notChecked + both.notChecked,
  };
}

/** The Ossie entries among the fatal issues (validate_model prefixes them). */
export function ossieProblems(report: SemanticModelRunReport): string[] {
  return report.validation.fatal.filter((f) => f.startsWith('Ossie schema'));
}

/** The one sentence for a domain suggestion that fell back on the database schemas or did not answer; null when it went well. */
export function domainsFallbackSentence(domains: NonNullable<SemanticModelRunReport['domains']>): string | null {
  if (domains.answer === 'failed') return 'The AI could not suggest domains, and the tables have no database schema to group them by.';
  if (domains.fallback || domains.answer === 'schema_only') return 'The AI could not suggest domains, so the database schemas were used.';
  return null;
}

/** Which rows the run profiled (#1345), as one sentence; null for a run that did not record it. */
export function sampleSentence(report: SemanticModelRunReport): string | null {
  const sampled = (report.profile?.tables ?? []).filter((t) => t.sampleKind && t.sampledRows !== null);
  if (!report.profile || sampled.length === 0) return null;
  const { sampleRows } = report.profile;
  const random = sampled.filter((t) => t.sampleKind === 'random').length;
  const whole = sampled.filter((t) => t.sampleKind === 'first_rows' && (t.sampledRows ?? 0) < sampleRows).length;
  const first = sampled.length - random - whole;
  const parts = [
    whole > 0 ? `every row of ${plural(whole, 'table', 'tables')}` : null,
    random > 0 ? `random rows of ${plural(random, 'table', 'tables')}` : null,
    first > 0 ? `only the first rows of ${plural(first, 'table', 'tables')}` : null,
  ].filter((p): p is string => p !== null);
  return `Profiled ${parts.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`;
}
