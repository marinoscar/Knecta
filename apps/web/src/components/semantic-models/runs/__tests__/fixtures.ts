/** Runs and reports of the run report tests (and the screenshot script's shapes). Names and counts only. */
import type { RunProgress } from '../../../../services/semanticModelRunProgress';
import type { EvidenceSourceReport, RunEvidenceReport } from '../../../../services/semanticModelEvidence';
import type { JobProgressStep } from '../../../../types/jobProgress';
import type { RunWithReport, SemanticModelRunReport } from '../../../../services/semanticModelRuns';

export const PHASES_DONE: SemanticModelRunReport['phases'] = [
  { name: 'profile_tables', status: 'partial', llmCalls: 0, promptTokens: 0, completionTokens: 0, warehouseQueries: 52, ms: 61000 },
  { name: 'describe_datasets', status: 'done', llmCalls: 13, promptTokens: 150000, completionTokens: 30000, warehouseQueries: 0, ms: 120000 },
  { name: 'discover_relationships', status: 'done', llmCalls: 0, promptTokens: 0, completionTokens: 0, warehouseQueries: 12, ms: 4000 },
  { name: 'generate_relationships', status: 'done', llmCalls: 1, promptTokens: 20000, completionTokens: 3000, warehouseQueries: 0, ms: 9000 },
  { name: 'prove_relationships', status: 'done', llmCalls: 0, promptTokens: 0, completionTokens: 0, warehouseQueries: 54, ms: 15000 },
  { name: 'propose_metrics', status: 'done', llmCalls: 1, promptTokens: 25000, completionTokens: 4000, warehouseQueries: 0, ms: 12000 },
  { name: 'check_metrics', status: 'done', llmCalls: 0, promptTokens: 0, completionTokens: 0, warehouseQueries: 23, ms: 6000 },
  { name: 'assemble_model', status: 'done', llmCalls: 0, promptTokens: 0, completionTokens: 0, warehouseQueries: 0, ms: 100 },
  { name: 'validate_model', status: 'done', llmCalls: 4, promptTokens: 17400, completionTokens: 1900, warehouseQueries: 0, ms: 25000 },
];

export const WARNINGS_REPORT: SemanticModelRunReport = {
  version: 1,
  outcome: 'completed_with_warnings',
  datasets: { selected: 13, generated: 12, failed: [{ table: 'public.inventory_snapshots', reasonCode: 'timeout', message: 'x' }] },
  relationships: { kept: 14, rejected: 3, proofEnabled: true, checks: { passed: 13, inconclusive: 1, failed: 3, notChecked: 0 }, reasons: { target_not_unique: 1, no_better_than_chance: 3 } },
  metrics: {
    kept: 5,
    rejected: 5,
    proposed: 10,
    answer: 'proposed',
    items: [
      { name: 'sum_store_id', status: 'rejected', checkStatus: 'failed', reasonCode: 'aggregates_key' },
      { name: 'gross_margin', status: 'rejected', checkStatus: 'failed', reasonCode: 'column_missing' },
      { name: 'total_revenue', status: 'kept', checkStatus: 'passed' },
    ],
  },
  validation: { fatal: [], warnings: ['w1', 'w2'], autoFixes: [] },
  review: { ran: true, findings: [] },
  phases: PHASES_DONE,
};

export const CLEAN_REPORT: SemanticModelRunReport = {
  ...WARNINGS_REPORT,
  outcome: 'completed',
  datasets: { selected: 5, generated: 5, failed: [] },
  relationships: { kept: 4, rejected: 0, proofEnabled: true, checks: { passed: 4, inconclusive: 0, failed: 0, notChecked: 0 } },
  metrics: { kept: 3, rejected: 0, answer: 'proposed', items: [] },
  validation: { fatal: [], warnings: [], autoFixes: [] },
  phases: PHASES_DONE.map((p) => ({ ...p, status: 'done' })),
};

/** #645: a run over two connections. */
export const ACROSS_REPORT: SemanticModelRunReport = {
  ...CLEAN_REPORT,
  datasets: { selected: 6, generated: 5, failed: [{ table: 'public.returns', sourceKey: 'ops', reasonCode: 'timeout', message: 'x' }] },
  relationships: {
    kept: 7,
    rejected: 1,
    proofEnabled: true,
    checks: { passed: 4, inconclusive: 0, failed: 0, notChecked: 0 },
    crossSource: {
      candidates: 4,
      fromCode: 2,
      fromContext: 1,
      modelProposed: 1,
      dropped: 0,
      overLimit: 3,
      excluded: [{ fromDataset: 'suppliers', fromColumns: ['id'], toDataset: 'customers', toColumns: ['id'], reasonCode: 'excluded_by_context' }],
      rejected: [
        { fromDataset: 'invoices', fromColumns: ['customer_id'], toDataset: 'customers', toColumns: ['id'], crossSource: true, outcome: 'failed', reasonCode: 'low_containment', engine: 'duckdb', sampledKeys: 5000, matchedKeys: 20, matchRate: 0.004 },
      ],
      selectionFailed: false,
      checks: { passed: 2, inconclusive: 1, failed: 1, notChecked: 0 },
      reasons: { low_containment: 1 },
    },
  },
  metrics: { kept: 3, rejected: 0, notChecked: 2, answer: 'proposed', items: [] },
  sources: [
    { sourceKey: 'sales', tables: 4, failedTables: 0, durationMs: 72000 },
    { sourceKey: 'ops', tables: 2, failedTables: 1, durationMs: 41000 },
  ],
  phases: [...CLEAN_REPORT.phases.slice(0, 5), { ...CLEAN_REPORT.phases[4], name: 'cross_source_relationships' }, ...CLEAN_REPORT.phases.slice(5)],
};

/** #1347: a run over two connections that read views and two SQL files. */
export const evidenceSource = (over: Partial<EvidenceSourceReport>): EvidenceSourceReport => ({
  sourceKind: 'view', sourceKey: null, partId: null, status: 'read', code: null, read: 0, parsed: 0, failed: {}, claims: {}, claimsLeftOut: 0, unreadable: 0, leftOut: 0, databasesFailed: 0, durationMs: 900, ...over,
});
export const EVIDENCE: RunEvidenceReport = {
  statementsRead: 30,
  statementsParsed: 25,
  claims: { table_use: 11, join: 9, filter: 6, expression: 1 },
  sources: [
    evidenceSource({ sourceKey: 'sales', status: 'partial', code: 'permission_denied', read: 12, parsed: 9, failed: { no_known_table: 3 }, unreadable: 2 }),
    evidenceSource({ sourceKey: 'ops', status: 'failed', code: 'no_warehouse', databasesFailed: 1 }),
    evidenceSource({ sourceKind: 'sql_file', partId: 'part-1', read: 16, parsed: 14, failed: { parse_failed: 1, not_a_query: 1 } }),
    evidenceSource({ sourceKind: 'sql_file', partId: 'part-2', read: 2, parsed: 2 }),
  ],
};

export const FAILED_REPORT: SemanticModelRunReport = {
  ...WARNINGS_REPORT,
  outcome: 'failed',
  datasets: { selected: 4, generated: 4, failed: [] },
  relationships: { kept: 2, rejected: 0 },
  metrics: { kept: 0, rejected: 0, answer: 'failed', answerReason: 'llm_error' },
  validation: { fatal: ['Ossie schema: /semantic_model/0/datasets/1 must have required property source'], warnings: [], autoFixes: [] },
  review: { ran: false, skippedReason: 'fatal_validation_issues', findings: [] },
  phases: PHASES_DONE.filter((p) => p.name !== 'propose_metrics').map((p) => (p.name === 'validate_model' ? { ...p, status: 'failed' } : p)),
};

const STEP_KEYS = ['profile_tables', 'describe_datasets', 'prove_relationships', 'suggest_domains', 'check_metrics', 'verify_and_save'];

export interface ProgressAt extends Partial<Omit<RunProgress, 'steps'>> {
  /** The step the run is in; the ones before it are done. */
  at?: string;
  /** With `cross_source_relationships`. */
  across?: boolean;
  /** Per step key, what differs. */
  steps?: Record<string, Partial<JobProgressStep>>;
}

/** The `progress` of a run as the API answers it (#821): by default one that describes its tables. */
export function progressAt({ at = 'describe_datasets', across = false, steps = {}, ...over }: ProgressAt = {}): RunProgress {
  const keys = across ? [...STEP_KEYS.slice(0, 3), 'cross_source_relationships', ...STEP_KEYS.slice(3)] : STEP_KEYS;
  const index = keys.indexOf(at);
  return {
    kind: 'generate',
    status: 'running',
    percent: 31,
    stepIndex: index + 1,
    stepCount: keys.length,
    steps: keys.map((key, i) => ({ key, state: i < index ? 'done' : i === index ? 'running' : 'waiting', done: null, total: null, errorCode: null, ...steps[key] })),
    startedAt: '2026-12-21T09:14:00Z',
    finishedAt: null,
    updatedAt: '2026-12-21T09:18:12Z',
    startedBy: { id: 'u-maria', name: 'María López' },
    errorCode: null,
    canCancel: true,
    canRetry: false,
    failedTables: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    ...over,
  };
}

/** A run that works: 46 of its 120 tables are described, and two failed. */
export const COUNTS = { profile_tables: { done: 120, total: 120 }, describe_datasets: { done: 46, total: 120 } };
export function liveRun(at: ProgressAt = {}, over: Partial<RunWithReport> = {}): RunWithReport {
  return run({
    status: 'executing',
    semanticModelId: null,
    report: null,
    completedAt: null,
    progress: progressAt({ steps: COUNTS, failedTables: ['public.returns', 'public.refunds'], ...at }),
    ...over,
  });
}
/** The same run, ended without a model. */
export function stoppedRun(status: 'failed' | 'cancelled', at: ProgressAt = {}, over: Partial<RunWithReport> = {}): RunWithReport {
  return liveRun(
    { status, finishedAt: '2026-12-21T09:20:00Z', canCancel: false, ...at },
    { status, completedAt: '2026-12-21T09:20:00Z', ...over },
  );
}

export function run(over: Partial<RunWithReport> = {}): RunWithReport {
  return {
    id: 'run-1',
    semanticModelId: 'model-1',
    connectionId: 'conn-1',
    databaseName: 'retail',
    selectedSchemas: ['public'],
    selectedTables: Array.from({ length: 13 }, (_, i) => `public.t${i}`),
    name: 'retail_sales',
    instructions: 'Amounts are in cents.',
    status: 'completed',
    plan: null,
    progress: null,
    errorMessage: null,
    startedAt: '2026-12-21T09:14:00Z',
    completedAt: '2026-12-21T09:18:12Z',
    createdAt: '2026-12-21T09:13:58Z',
    updatedAt: '2026-12-21T09:18:12Z',
    report: WARNINGS_REPORT,
    promptTokens: 212400,
    completionTokens: 38900,
    llmCalls: 19,
    ...over,
  };
}
