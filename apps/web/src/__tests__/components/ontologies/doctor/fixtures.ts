import type { JobProgressStep, JobProgressView } from '../../../../types/jobProgress';
import type {
  DoctorAffects,
  DoctorFinding,
  DoctorFindingCode,
  DoctorFindingDetailResponse,
  DoctorLayer,
  DoctorOverview,
  DoctorRunSummary,
} from '../../../../services/ontologyDoctor';

export const noAffects = (): DoctorAffects => ({ fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] });

export function finding(over: Partial<DoctorFinding> = {}): DoctorFinding {
  return {
    id: 'f-1',
    fingerprint: 'fp-1',
    code: 'table_removed',
    severity: 'breaking',
    layer: 'warehouse',
    subject: { kind: 'table', key: 'public.orders', source: 'public.orders', dataset: 'orders' },
    concepts: [],
    affects: noAffects(),
    evidence: {},
    causedBy: null,
    carriedFromRunId: null,
    carriedFromCheckedAt: null,
    treatment: { action: 'none', params: {}, alternatives: [] },
    firstSeenAt: '2026-12-20T10:00:00Z',
    acknowledged: null,
    foldedCount: 0,
    ...over,
  };
}

export function run(over: Partial<DoctorRunSummary> = {}): DoctorRunSummary {
  return {
    id: 'run-1',
    tier: 'quick',
    trigger: 'manual',
    status: 'completed',
    verdict: 'needs_treatment',
    counts: { breaking: 2, degraded: 1, inconclusive: 1, info: 0 },
    layers: [
      { layer: 'warehouse', status: 'issues', checked: 12 },
      { layer: 'semantic_model', status: 'ok', checked: 40 },
      { layer: 'business_ontology', status: 'inconclusive', checked: 5, notes: ['graph_check_skipped'] },
      { layer: 'verified_queries', status: 'skipped', checked: 0 },
    ],
    errorCode: null,
    startedBy: { id: 'u-1', name: 'María López' },
    createdAt: '2026-12-20T06:00:00Z',
    startedAt: '2026-12-20T06:00:00Z',
    finishedAt: '2026-12-20T06:00:41Z',
    durationMs: 41_000,
    affectedConcepts: 2,
    ...over,
  };
}

export const QUICK_STEPS = ['loading', 'catalog', 'warehouse', 'semantic_model', 'business_ontology', 'verified_queries', 'saving'];
export const FULL_STEPS = [...QUICK_STEPS.slice(0, -1), 'proving_relationships', 'dry_running_metrics', 'dry_running_verified_queries', 'saving'];

/** The steps of a check-up at `key`, the ones before it done, as the API reports them. */
export function progressAt(key: string, counts: { done?: number; total?: number } = {}, over: Partial<JobProgressView> = {}): JobProgressView {
  const full = !QUICK_STEPS.includes(key) || over.kind === 'check_up_full';
  const keys = full ? FULL_STEPS : QUICK_STEPS;
  const at = keys.indexOf(key);
  const errorCode = over.errorCode ?? null;
  const here = errorCode ? 'failed' : 'running';
  const steps = keys.map((k, i): JobProgressStep => ({
    key: k,
    state: i < at ? 'done' : i === at ? here : 'waiting',
    done: i === at ? (counts.done ?? null) : null,
    total: i === at ? (counts.total ?? null) : null,
    errorCode: i === at ? errorCode : null,
  }));
  return {
    kind: full ? 'check_up_full' : 'check_up_quick',
    status: errorCode ? 'failed' : 'running',
    percent: 44,
    stepIndex: at + 1,
    stepCount: keys.length,
    steps,
    startedAt: '2026-12-22T06:00:01Z',
    finishedAt: null,
    updatedAt: '2026-12-22T06:00:02Z',
    startedBy: { id: 'u-1', name: 'María López' },
    errorCode,
    canCancel: !errorCode,
    canRetry: false,
    ...over,
  };
}

export function overview(over: Partial<DoctorOverview> = {}): DoctorOverview {
  return { enabled: true, latest: run(), previousFailure: null, live: null, ...over };
}

export function detail(over: Partial<DoctorFindingDetailResponse> = {}): DoctorFindingDetailResponse {
  return { ...finding(over), folded: [], domain: null, resolved: { verifiedQueries: [], concepts: [] }, ...over };
}

/** The layer of each code, as the catalogue of the API has it. findingImpact.test.ts checks that no code is missing. */
export const LAYER_OF: Record<DoctorFindingCode, DoctorLayer> = {
  table_removed: 'warehouse',
  column_removed: 'warehouse',
  column_type_changed: 'warehouse',
  table_unreadable: 'warehouse',
  catalog_unsupported_engine: 'warehouse',
  connection_unavailable: 'warehouse',
  new_table: 'warehouse',
  new_column: 'warehouse',
  model_schema_invalid: 'semantic_model',
  model_rule_broken: 'semantic_model',
  metric_unresolved: 'semantic_model',
  computed_field_unresolved: 'semantic_model',
  relationship_check_failed: 'semantic_model',
  metric_check_failed: 'semantic_model',
  relationship_check_inconclusive: 'semantic_model',
  metric_check_inconclusive: 'semantic_model',
  ontology_not_ready: 'business_ontology',
  ontology_out_of_date: 'business_ontology',
  concept_mapping_broken: 'business_ontology',
  projection_stale: 'business_ontology',
  value_index_field_failed: 'business_ontology',
  graph_out_of_sync: 'business_ontology',
  graph_unreachable: 'business_ontology',
  verified_query_will_fail: 'verified_queries',
  verified_query_disabled: 'verified_queries',
  relationship_proof_failed: 'semantic_model',
  relationship_orphan_rows: 'semantic_model',
  relationship_proof_inconclusive: 'semantic_model',
  metric_dry_run_failed: 'semantic_model',
  metric_dry_run_inconclusive: 'semantic_model',
  metric_null_for_groups: 'semantic_model',
  verified_query_dry_run_failed: 'verified_queries',
  verified_query_dry_run_inconclusive: 'verified_queries',
  query_table_removed: 'warehouse',
  query_dry_run_failed: 'warehouse',
  query_dry_run_inconclusive: 'warehouse',
  query_not_read_only: 'semantic_model',
  query_unreadable: 'semantic_model',
  query_column_missing: 'semantic_model',
  query_column_type_changed: 'semantic_model',
  query_new_column: 'semantic_model',
  query_key_not_unique: 'semantic_model',
  query_key_inconclusive: 'semantic_model',
  examination_incomplete: 'semantic_model',
};
