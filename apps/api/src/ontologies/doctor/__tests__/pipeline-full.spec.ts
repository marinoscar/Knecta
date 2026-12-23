/**
 * OD.10 (#578): the stages of each tier, and what a quick check-up takes over
 * from the last full examination.
 */
import { DEFAULT_ONTOLOGY_DOCTOR_SETTINGS } from '../../../common/schemas/settings.schema';
import { DoctorPipeline, type DoctorRunContext } from '../doctor-pipeline.service';
import {
  doctorSubject,
  emptyAffects,
  type DoctorFindingCode,
  type DoctorLayer,
  type DoctorLayerStatus,
  type DoctorSeverity,
  type DoctorSubject,
  type DoctorTier,
  type RawFinding,
} from '../doctor.types';
import { doctorFixture } from './doctor-fixture';

const BEFORE = new Date('2026-12-01T09:00:00Z');
const STARTED = new Date('2026-12-01T09:50:00Z');
const FINISHED = new Date('2026-12-01T10:00:00Z');
const RELATIONSHIP = 'orders_to_customers';

const raw = (
  code: DoctorFindingCode,
  subject: DoctorSubject,
  severity: DoctorSeverity = 'degraded',
  layer: DoctorLayer = 'semantic_model',
): RawFinding => ({ code, severity, layer, subject, concepts: [], affects: emptyAffects(), evidence: {} });

const storedCheck = raw('relationship_check_failed', doctorSubject.relationship(RELATIONSHIP));
const fromFullRun = (finding: RawFinding) => ({ ...finding, fingerprint: `fp-${finding.code}`, firstSeenAt: BEFORE });

function setup(tier: DoctorTier, last: { findings: RawFinding[]; modelHash?: string } | null, raised: RawFinding[] = []) {
  const loadLastFullRun = jest.fn(async () =>
    last && {
      run: { id: 'run-full', modelHash: last.modelHash ?? 'hash-1', startedAt: STARTED, finishedAt: FINISHED },
      findings: last.findings.map(fromFullRun),
    },
  );
  const pipeline = new DoctorPipeline({ loadLastFullRun } as never, {} as never, {} as never, {} as never);
  const ctx: DoctorRunContext = pipeline.createContext({
    run: { id: 'run-1', ontologyId: 'ontology-1', tier, trigger: 'manual' },
    settings: DEFAULT_ONTOLOGY_DOCTOR_SETTINGS,
    signal: new AbortController().signal,
    startedAt: new Date(),
    progress: async () => undefined,
  });
  const input = doctorFixture();
  ctx.source = {
    inputs: {
      semanticModel: { model: input.model },
      verifiedQueries: [],
      elements: [{ kind: 'relationship', key: RELATIONSHIP, updatedAt: BEFORE }],
    },
    modelVersion: 1,
    modelHash: 'hash-1',
  } as never;
  ctx.findings.push(...raised);
  const statusOf = (layer: DoctorLayer): DoctorLayerStatus => (raised.some((f) => f.layer === layer) ? 'issues' : 'ok');
  for (const layer of ['warehouse', 'semantic_model', 'business_ontology', 'verified_queries'] as const) {
    ctx.layers.set(layer, { layer, status: statusOf(layer), checked: 4 });
  }
  return { pipeline, ctx, loadLastFullRun };
}

const codes = (ctx: DoctorRunContext) => ctx.findings.map((f) => f.code);

describe('DoctorPipeline: the tiers', () => {
  const pipeline = new DoctorPipeline({} as never, {} as never, {} as never, {} as never);
  const names = (tier: DoctorTier) => pipeline.stagesOf(tier).map((s) => s.name);

  it('runs the whole quick check-up first, then the three warehouse checks, which count their items', () => {
    expect(names('quick')).toEqual(['loading', 'catalog', 'warehouse', 'semantic_model', 'business_ontology', 'verified_queries']);
    const extra = ['proving_relationships', 'dry_running_metrics', 'dry_running_verified_queries'];
    expect(names('full')).toEqual([...names('quick'), ...extra]);
    expect(pipeline.stagesOf('full').filter((s) => s.countsItems).map((s) => s.name)).toEqual(extra);
  });
});

describe('DoctorPipeline: takeOverFullResults', () => {
  it('does nothing in a full examination, which tests again', async () => {
    const { pipeline, ctx, loadLastFullRun } = setup('full', { findings: [] }, [storedCheck]);

    await pipeline.takeOverFullResults(ctx);

    expect(loadLastFullRun).not.toHaveBeenCalled();
    expect(codes(ctx)).toEqual(['relationship_check_failed']);
  });

  it('changes nothing without a full examination', async () => {
    const { pipeline, ctx } = setup('quick', null, [storedCheck]);

    await pipeline.takeOverFullResults(ctx);

    expect(codes(ctx)).toEqual(['relationship_check_failed']);
    expect(ctx.layers.get('semantic_model')).toEqual({ layer: 'semantic_model', status: 'issues', checked: 4 });
  });

  it('copies the findings, marks their layers and keeps what was checked', async () => {
    const orphans = raw('relationship_orphan_rows', doctorSubject.relationship(RELATIONSHIP));
    const { pipeline, ctx } = setup('quick', { findings: [orphans] });

    await pipeline.takeOverFullResults(ctx);

    expect(ctx.findings).toEqual([expect.objectContaining({ code: 'relationship_orphan_rows', carriedFromRunId: 'run-full', carriedFromCheckedAt: FINISHED })]);
    expect(ctx.layers.get('semantic_model')).toEqual({ layer: 'semantic_model', status: 'issues', checked: 4 });
    expect(ctx.layers.get('verified_queries')).toEqual({ layer: 'verified_queries', status: 'ok', checked: 4 });
  });

  it.each([
    ['passed', [] as RawFinding[], 'ok'],
    ['was over the limit', [raw('examination_incomplete', { kind: 'ontology', key: 'examination:semantic_model:over_limit' }, 'inconclusive')], 'inconclusive'],
  ])('drops the stored failed check of a relationship the full run judged (%s), and sets the layer status again', async (_name, findings, status) => {
    const { pipeline, ctx } = setup('quick', { findings }, [storedCheck]);

    await pipeline.takeOverFullResults(ctx);

    expect(codes(ctx)).not.toContain('relationship_check_failed');
    expect(ctx.layers.get('semantic_model')!.status).toBe(status);
  });

  it('keeps one finding for a relationship whose proof failed too', async () => {
    const failed = raw('relationship_proof_failed', doctorSubject.relationship(RELATIONSHIP), 'breaking');
    const { pipeline, ctx } = setup('quick', { findings: [failed] }, [storedCheck]);

    await pipeline.takeOverFullResults(ctx);

    expect(codes(ctx)).toEqual(['relationship_proof_failed']);
  });

  it('leaves the graph check to the run itself: its old findings are not copied, its layer and note stay', async () => {
    const outOfSync = raw('graph_out_of_sync', { kind: 'ontology', key: 'graph:physical' }, 'degraded', 'business_ontology');
    const unreachable = raw('graph_unreachable', { kind: 'ontology', key: 'graph' }, 'inconclusive', 'business_ontology');
    const { pipeline, ctx } = setup('quick', { findings: [outOfSync] }, [unreachable]);
    const layer = { layer: 'business_ontology' as const, status: 'inconclusive' as const, checked: 4, notes: ['graph_check_skipped'] };
    ctx.layers.set('business_ontology', layer);

    await pipeline.takeOverFullResults(ctx);

    expect(codes(ctx)).toEqual(['graph_unreachable']);
    expect(ctx.layers.get('business_ontology')).toEqual(layer);
  });

  it('copies nothing when the model changed, keeps the stored check and notes that the results are old', async () => {
    const orphans = raw('relationship_orphan_rows', doctorSubject.relationship(RELATIONSHIP));
    const { pipeline, ctx } = setup('quick', { findings: [orphans], modelHash: 'hash-0' }, [storedCheck]);

    await pipeline.takeOverFullResults(ctx);

    expect(codes(ctx)).toEqual(['relationship_check_failed']);
    expect(ctx.layers.get('semantic_model')).toEqual({ layer: 'semantic_model', status: 'issues', checked: 4, notes: ['full_results_stale:1'] });
  });
});
