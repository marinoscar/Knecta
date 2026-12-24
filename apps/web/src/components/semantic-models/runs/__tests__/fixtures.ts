/** Runs and reports of the run report tests (and the screenshot script's shapes). Names and counts only. */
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
