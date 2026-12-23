/**
 * OD.10 (#578): the stages of each tier, and what a quick check-up takes over
 * from the last full examination.
 */
import { DEFAULT_ONTOLOGY_DOCTOR_SETTINGS } from '../../../common/schemas/settings.schema';
import { layerStatus } from '../checks/check-helpers';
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
import { engineError, fakeClient, proofAnswer } from './fake-examination';
import { indexOf, ONE_SOURCE, oneSourceCatalog } from './fake-warehouse';

const BEFORE = new Date('2026-12-01T09:00:00Z');
const STARTED = new Date('2026-12-01T09:50:00Z');
const FINISHED = new Date('2026-12-01T10:00:00Z');
const RELATIONSHIP = 'orders_to_customers';
const METRIC = 'Revenue by region';

const raw = (
  code: DoctorFindingCode,
  subject: DoctorSubject,
  severity: DoctorSeverity = 'degraded',
  layer: DoctorLayer = 'semantic_model',
): RawFinding => ({ code, severity, layer, subject, concepts: [], affects: emptyAffects(), evidence: {} });

const storedCheck = raw('relationship_check_failed', doctorSubject.relationship(RELATIONSHIP));
const fromFullRun = (finding: RawFinding) => ({ ...finding, fingerprint: `fp-${finding.code}`, firstSeenAt: BEFORE });

function setup(tier: DoctorTier, last: { findings: RawFinding[]; modelHash?: string } | null, raised: RawFinding[] = [], notes?: string[]) {
  const loadLastFullRun = jest.fn(async () =>
    last && {
      run: { id: 'run-full', modelHash: last.modelHash ?? 'hash-1', startedAt: STARTED, finishedAt: FINISHED },
      findings: last.findings.map(fromFullRun),
    },
  );
  const pipeline = new DoctorPipeline({ loadLastFullRun } as never, {} as never, {} as never, {} as never, {} as never);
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
      elements: [
        { kind: 'relationship', key: RELATIONSHIP, updatedAt: BEFORE },
        { kind: 'metric', key: METRIC, updatedAt: BEFORE },
      ],
    },
    modelVersion: 1,
    modelHash: 'hash-1',
  } as never;
  ctx.findings.push(...raised);
  const statusOf = (layer: DoctorLayer): DoctorLayerStatus => layerStatus(raised.filter((f) => f.layer === layer), false);
  for (const layer of ['warehouse', 'semantic_model', 'business_ontology', 'verified_queries'] as const) {
    ctx.layers.set(layer, { layer, status: statusOf(layer), checked: 4, ...(notes && layer === 'semantic_model' ? { notes } : {}) });
  }
  return { pipeline, ctx, loadLastFullRun };
}

const codes = (ctx: DoctorRunContext) => ctx.findings.map((f) => f.code);

describe('DoctorPipeline: the tiers', () => {
  const pipeline = new DoctorPipeline({} as never, {} as never, {} as never, {} as never, {} as never);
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

describe('DoctorPipeline: stored checks without a result (#627)', () => {
  const NOT_RUN = 'stored_checks_not_run:3';
  const unproved = raw('relationship_check_inconclusive', doctorSubject.relationship(RELATIONSHIP), 'inconclusive');
  const untested = raw('metric_check_inconclusive', doctorSubject.metric(METRIC), 'inconclusive');
  const layerOf = (ctx: DoctorRunContext) => ctx.layers.get('semantic_model')!;

  describe('in a full examination', () => {
    /** Runs the stages that test relationships and metrics; `client` answers for the warehouse. */
    async function examine(client: ReturnType<typeof fakeClient>, { full = {}, notes = [NOT_RUN], connectionAvailable = true } = {}) {
      const { ctx } = setup('full', null, [unproved, untested], notes);
      const pipeline = new DoctorPipeline({} as never, {} as never, client as never, {} as never, {} as never);
      const input = doctorFixture((i) => {
        i.model.semantic_model[0].relationships = i.model.semantic_model[0].relationships!.filter((r) => r.name === RELATIONSHIP);
        i.model.semantic_model[0].metrics = i.model.semantic_model[0].metrics!.filter((m) => m.name === METRIC);
      });
      const rows = [
        { kind: 'relationship', key: RELATIONSHIP },
        { kind: 'metric', key: METRIC },
      ].map((e) => ({ ...e, checkStatus: 'inconclusive', reasonCode: 'no_rows', reviewStatus: 'accepted', inModel: true, origin: 'generated' }));
      ctx.source = { ...ctx.source!, index: indexOf(input), inputs: { semanticModel: { model: input.model, sources: ONE_SOURCE }, elements: rows, verifiedQueries: [] } } as never;
      ctx.catalog = oneSourceCatalog(input, { connectionAvailable } as never);
      Object.assign(ctx, { settings: { ...ctx.settings, full: { ...ctx.settings.full, ...full } } });
      for (const stage of pipeline.stagesOf('full').filter((s) => s.countsItems && s.layer === 'semantic_model')) await stage.run(ctx);
      ctx.gate!.close();
      return ctx;
    }
    // Any other target column matches nothing, so the join is proved
    const holds = () => fakeClient({ runRelationshipProof: async (_c, _d, request) => ({ data: proofAnswer(request, {}, 'customer_id') }) });

    it('tests both elements, and what passes clears its stored check and the note', async () => {
      const client = holds();
      const ctx = await examine(client);
      expect(client.runRelationshipProof).toHaveBeenCalled();
      expect(client.executeQuery).toHaveBeenCalled();
      expect(codes(ctx)).toEqual([]);
      expect(layerOf(ctx)).toEqual({ layer: 'semantic_model', status: 'ok', checked: 4 });
    });

    it('gives one finding for each when the test has no result either', async () => {
      const denied = async () => Promise.reject(engineError('permission denied', '42501'));
      const ctx = await examine(fakeClient({ runRelationshipProof: denied, validateQuery: denied, executeQuery: denied }));
      expect(codes(ctx)).toEqual(['relationship_proof_inconclusive', 'metric_dry_run_inconclusive']);
      expect(layerOf(ctx).status).toBe('inconclusive');
    });

    it('keeps the stored check of what it did not reach', async () => {
      const ctx = await examine(holds(), { connectionAvailable: false });
      expect(codes(ctx)).toEqual(['relationship_check_inconclusive', 'metric_check_inconclusive', 'examination_incomplete']);
      expect(layerOf(ctx)).toEqual({ layer: 'semantic_model', status: 'inconclusive', checked: 4 });
    });

    it('stays inconclusive for relationships over the limit after a metric cleared its stored check', async () => {
      const ctx = await examine(holds(), { full: { maxRelationships: 0 } });
      expect(codes(ctx)).toEqual(['relationship_check_inconclusive', 'examination_incomplete']);
      expect(layerOf(ctx).status).toBe('inconclusive');
    });

    it('keeps a gap that a note of the quick checks names', async () => {
      const ctx = await examine(holds(), { notes: ['computed_fields_not_compared:1', NOT_RUN] });
      expect(layerOf(ctx)).toEqual({ layer: 'semantic_model', status: 'inconclusive', checked: 4, notes: ['computed_fields_not_compared:1'] });
    });
  });

  describe('in the next quick check-up', () => {
    it('counts only the result of the examination, and leaves the note out', async () => {
      const { pipeline, ctx } = setup('quick', { findings: [] }, [unproved, untested], [NOT_RUN]);
      await pipeline.takeOverFullResults(ctx);
      expect(codes(ctx)).toEqual([]);
      expect(layerOf(ctx)).toEqual({ layer: 'semantic_model', status: 'ok', checked: 4 });
    });

    it('keeps one finding for an element that the examination could not judge either', async () => {
      const findings = [
        raw('relationship_proof_inconclusive', doctorSubject.relationship(RELATIONSHIP), 'inconclusive'),
        raw('metric_dry_run_inconclusive', doctorSubject.metric(METRIC), 'inconclusive'),
      ];
      const { pipeline, ctx } = setup('quick', { findings }, [unproved, untested]);
      await pipeline.takeOverFullResults(ctx);
      expect(codes(ctx)).toEqual(findings.map((f) => f.code));
      expect(layerOf(ctx).status).toBe('inconclusive');
    });

    it('keeps the stored checks of what the examination did not reach', async () => {
      const { pipeline, ctx } = setup('quick', { findings: [unproved, untested] }, [unproved, untested]);
      await pipeline.takeOverFullResults(ctx);
      expect(codes(ctx)).toEqual(['relationship_check_inconclusive', 'metric_check_inconclusive']);
      expect(ctx.findings.every((f) => f.carriedFromRunId === undefined)).toBe(true);
    });

    it('keeps the stored checks and the note once the model changed', async () => {
      const { pipeline, ctx } = setup('quick', { findings: [], modelHash: 'hash-0' }, [unproved, untested], [NOT_RUN]);
      await pipeline.takeOverFullResults(ctx);
      expect(codes(ctx)).toEqual(['relationship_check_inconclusive', 'metric_check_inconclusive']);
      expect(layerOf(ctx).notes).toEqual([NOT_RUN, 'full_results_stale']);
    });
  });
});
