import type {
  DoctorAffects,
  DoctorFinding,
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

export function overview(over: Partial<DoctorOverview> = {}): DoctorOverview {
  return { enabled: true, latest: run(), previousFailure: null, live: null, ...over };
}
