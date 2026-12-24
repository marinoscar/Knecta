/** OD.18 (#586): the graph check inside the business ontology stage never ends a run by itself. */
import { Logger } from '@nestjs/common';
import type { OntologyDoctorSettings } from '../../../common/schemas/settings.schema';
import { hashSemanticModel } from '../../../semantic-models/utils/semantic-model-hash';
import type { CatalogReader } from '../catalog-reader.service';
import { buildDependencyIndex } from '../dependency-index';
import type { DoctorGraphState, DoctorInputs, DoctorInputsService } from '../doctor-inputs.service';
import { DoctorPipeline } from '../doctor-pipeline.service';
import { expectedPhysicalCounts } from '../checks/graph-checks';
import type { GraphCountReader } from '../graph-count-reader.service';
import { doctorFixture } from './doctor-fixture';

const fixture = doctorFixture();
const MODEL = fixture.model;
const STATE: DoctorGraphState = {
  status: 'ready',
  sourceModelHash: hashSemanticModel(MODEL),
  model: MODEL,
  projectionStale: false,
  business: { Concept: 0, ConceptRelationship: 0 },
};

/** Runs the business ontology stage alone. */
async function runStage(over: { state?: () => Promise<DoctorGraphState>; read?: () => Promise<unknown>; signal?: AbortSignal }) {
  const read = jest.fn(
    over.read ?? (async () => ({ reachable: true, physical: expectedPhysicalCounts(MODEL), business: STATE.business })),
  );
  const pipeline = new DoctorPipeline(
    { loadGraphState: over.state ?? (async () => STATE) } as unknown as DoctorInputsService,
    {} as CatalogReader,
    {} as never,
    { read } as unknown as GraphCountReader,
    {} as never,
  );
  const ctx = pipeline.createContext({
    run: { id: 'run-1', ontologyId: 'onto-1', tier: 'quick', trigger: 'manual' },
    settings: {} as OntologyDoctorSettings,
    signal: over.signal ?? new AbortController().signal,
    startedAt: new Date(),
    progress: async () => undefined,
  });
  ctx.source = {
    inputs: {
      ontology: { id: 'onto-1', status: 'ready', sourceModelHash: STATE.sourceModelHash },
      semanticModel: { model: MODEL },
      conceptMappings: [],
      projectionStale: false,
      valueIndexStats: [],
    } as unknown as DoctorInputs,
    modelVersion: 1,
    modelHash: STATE.sourceModelHash!,
    index: buildDependencyIndex(fixture),
  };
  await pipeline.stagesOf('quick').find((s) => s.name === 'business_ontology')!.run(ctx);
  return { findings: ctx.findings, layer: ctx.layers.get('business_ontology'), read };
}

describe('DoctorPipeline graph check', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  const boom = () => Promise.reject(new TypeError('secret-detail'));

  it('is ok when the counts match', async () => {
    const { findings, layer } = await runStage({});

    expect(findings).toEqual([]);
    expect(layer).toMatchObject({ status: 'ok', checked: 2 });
  });

  it.each([
    ['the counts of PostgreSQL cannot be read', { state: boom }],
    ['the reader fails in a way it does not handle', { read: boom }],
    ['the reader answers something else', { read: async () => ({ reachable: true }) }],
  ])('is inconclusive, and the stage ends, when %s', async (_label, over) => {
    const { findings, layer } = await runStage(over);

    expect(findings).toEqual([
      expect.objectContaining({ code: 'graph_unreachable', severity: 'inconclusive', evidence: { reason: 'check_failed' } }),
    ]);
    expect(layer).toMatchObject({ status: 'inconclusive', checked: 0 });
    expect(warn.mock.calls.flat().join(' ')).toContain('TypeError');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('secret-detail');
  });

  it.each(['state', 'read'] as const)('rejects with the abort reason when the run is aborted during the %s', async (step) => {
    const controller = new AbortController();
    const reason = new Error('cancelled');
    const abortThenFail = () => {
      controller.abort(reason);
      return boom();
    };

    await expect(runStage({ [step]: abortThenFail, signal: controller.signal })).rejects.toBe(reason);
  });

  it.each(['creating', 'failed'])('does not read the graph of an ontology that is %s', async (status) => {
    const { findings, layer, read } = await runStage({ state: async () => ({ ...STATE, status }) });

    expect(read).not.toHaveBeenCalled();
    expect(findings).toEqual([]);
    expect(layer).toMatchObject({ status: 'inconclusive', checked: 0, notes: ['graph_check_skipped'] });
  });
});
