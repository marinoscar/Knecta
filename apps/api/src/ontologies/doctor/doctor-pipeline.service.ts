/**
 * The stages of a check-up (OD.6, #574) and what they share. The run engine
 * (`doctor-run.service.ts`) walks them in order: it reports progress, watches
 * the abort signal and a cancel request between stages, and stores the result.
 *
 * A stage reads, and adds findings and a layer summary to the context. It
 * writes nothing: no stage has a way to store a finding or to move a run.
 */
import { Injectable, Logger } from '@nestjs/common';
import type { OntologyDoctorSettings } from '../../common/schemas/settings.schema';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { hashSemanticModel, isOutOfDate } from '../../semantic-models/utils/semantic-model-hash';
import { CatalogReader, type CatalogResult } from './catalog-reader.service';
import { mergeCheckResults } from './checks/check-helpers';
import { expectedPhysicalCounts, graphLayerResult } from './checks/graph-checks';
import { runModelChecks } from './checks/model-checks';
import { runOntologyChecks } from './checks/ontology-checks';
import { runVerifiedQueryChecks } from './checks/verified-query-checks';
import { runWarehouseChecks } from './checks/warehouse-checks';
import { buildDependencyIndex, type DependencyIndex } from './dependency-index';
import { DoctorInputsService, dependencyInputOf, type DoctorInputs } from './doctor-inputs.service';
import { DoctorRunStop, type DoctorProgress, type DoctorStageName, type DoctorTrigger } from './doctor-run.types';
import type { DoctorCheckResult, DoctorLayer, DoctorLayerSummary, DoctorTier, RawFinding } from './doctor.types';
import { GraphCountReader } from './graph-count-reader.service';

/** What the `loading` stage read; the same for the whole run. */
export interface DoctorRunSource {
  inputs: DoctorInputs;
  modelVersion: number;
  modelHash: string;
  index: DependencyIndex;
}

/** What the stages of one run share. */
export interface DoctorRunContext {
  readonly run: { id: string; ontologyId: string; tier: DoctorTier; trigger: DoctorTrigger };
  /** The `ontologyDoctor` block as it was when the run started. */
  readonly settings: OntologyDoctorSettings;
  /** Aborts on cancel, on the time limit and at shutdown. Pass it to every read that takes one. */
  readonly signal: AbortSignal;
  readonly startedAt: Date;
  /** Stores how far the run is. Rejects when the run must stop, so a stage may call it between items. */
  readonly progress: (progress: DoctorProgress) => Promise<void>;
  /** Set by `loading`. */
  source: DoctorRunSource | null;
  /** Set by `catalog`. */
  catalog: CatalogResult | null;
  readonly findings: RawFinding[];
  readonly layers: Map<DoctorLayer, DoctorLayerSummary>;
}

export interface DoctorStage {
  name: DoctorStageName;
  /** The layer whose summary the stage sets. */
  layer?: DoctorLayer;
  run(ctx: DoctorRunContext): Promise<void>;
}

/** What an earlier stage set. Missing only when the stages are in the wrong order. */
function required<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`Doctor stage order: ${name} is not set`);
  return value;
}

@Injectable()
export class DoctorPipeline {
  private readonly logger = new Logger(DoctorPipeline.name);

  constructor(
    private readonly inputs: DoctorInputsService,
    private readonly catalogReader: CatalogReader,
    private readonly graphReader: GraphCountReader,
  ) {}

  /** The stages of each tier, in order. A tier without stages is not available yet. */
  private readonly stages: Readonly<Record<DoctorTier, readonly DoctorStage[]>> = {
    quick: [
      { name: 'loading', run: (ctx) => this.load(ctx) },
      { name: 'catalog', run: (ctx) => this.readCatalog(ctx) },
      this.checkStage('warehouse', (ctx, { inputs, index }) =>
        runWarehouseChecks({
          model: inputs.semanticModel.model,
          catalog: required(ctx.catalog, 'catalog'),
          index,
          renameSuggestion: ctx.settings.renameSuggestion.enabled,
        }),
      ),
      this.checkStage('semantic_model', (ctx, { inputs, index }) =>
        runModelChecks({ model: inputs.semanticModel.model, catalog: ctx.catalog, index, elements: inputs.elements }),
      ),
      this.checkStage('business_ontology', async (ctx, { inputs, index }) =>
        mergeCheckResults(
          runOntologyChecks({
            ontology: inputs.ontology,
            model: inputs.semanticModel.model,
            conceptMappings: inputs.conceptMappings,
            projectionStale: inputs.projectionStale,
            valueIndexStats: inputs.valueIndexStats,
            index,
          }),
          await this.checkGraph(ctx),
        ),
      ),
      this.checkStage('verified_queries', (ctx, { inputs, index }) =>
        runVerifiedQueryChecks({
          model: inputs.semanticModel.model,
          databaseName: inputs.semanticModel.databaseName,
          catalog: ctx.catalog,
          index,
          queries: inputs.verifiedQueries,
        }),
      ),
    ],
    full: [],
  };

  supports(tier: DoctorTier): boolean {
    return this.stages[tier].length > 0;
  }

  stagesOf(tier: DoctorTier): readonly DoctorStage[] {
    return this.stages[tier];
  }

  createContext(input: Pick<DoctorRunContext, 'run' | 'settings' | 'signal' | 'startedAt' | 'progress'>): DoctorRunContext {
    return { ...input, source: null, catalog: null, findings: [], layers: new Map() };
  }

  /** A stage that sets one layer; the stage and its layer have the same name. */
  private checkStage(
    layer: DoctorLayer,
    check: (ctx: DoctorRunContext, source: DoctorRunSource) => DoctorCheckResult | Promise<DoctorCheckResult>,
  ): DoctorStage {
    return {
      name: layer,
      layer,
      run: async (ctx) => {
        const result = await check(ctx, required(ctx.source, 'source'));
        ctx.findings.push(...result.findings);
        ctx.layers.set(layer, result.layer);
      },
    };
  }

  private async load(ctx: DoctorRunContext): Promise<void> {
    const inputs = await this.inputs.load(ctx.run.ontologyId);
    ctx.signal.throwIfAborted();
    const { model, modelVersion } = inputs.semanticModel;
    // Without a definition there is nothing to examine, and an empty report would look healthy
    if (!Array.isArray(definitionOf(model)?.datasets)) throw new DoctorRunStop('model_unreadable');
    ctx.source = { inputs, modelVersion, modelHash: hashSemanticModel(model), index: buildDependencyIndex(dependencyInputOf(inputs)) };
  }

  private async readCatalog(ctx: DoctorRunContext): Promise<void> {
    const { inputs } = required(ctx.source, 'source');
    ctx.catalog = await this.catalogReader.read(inputs.semanticModel, { signal: ctx.signal });
  }

  /**
   * OD.18 (#586): Neo4j against PostgreSQL. One check of many: whatever goes
   * wrong in it is an inconclusive finding, and the run goes on. Rejects only
   * when the run is aborted (cancel, time limit, shutdown).
   */
  private async checkGraph(ctx: DoctorRunContext): Promise<DoctorCheckResult> {
    try {
      return await this.compareGraph(ctx);
    } catch (error) {
      ctx.signal.throwIfAborted();
      this.logger.warn(`Graph check of ontology ${ctx.run.ontologyId} failed (${error instanceof Error ? error.name : 'Error'})`);
      return graphLayerResult({
        expected: { physical: null, business: { Concept: 0, ConceptRelationship: 0 } },
        actual: { reachable: false, reason: 'check_failed' },
        outOfDate: false,
        projectionStale: false,
      });
    }
  }

  private async compareGraph(ctx: DoctorRunContext): Promise<DoctorCheckResult> {
    const { ontologyId } = ctx.run;
    const state = await this.inputs.loadGraphState(ontologyId);
    ctx.signal.throwIfAborted();
    // Without a finished build of this model the graph cannot match it; the findings and notes of the state say so
    const outOfDate = state.status !== 'ready' || isOutOfDate(state.sourceModelHash, state.model);
    const actual = outOfDate ? null : await this.graphReader.read(ontologyId, { signal: ctx.signal });
    return graphLayerResult({
      expected: { physical: actual?.reachable ? expectedPhysicalCounts(state.model) : null, business: state.business },
      actual,
      outOfDate,
      projectionStale: state.projectionStale,
    });
  }
}
