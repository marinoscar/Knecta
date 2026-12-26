/**
 * The stages of a check-up (OD.6, #574) and what they share. The run engine
 * (`doctor-run.service.ts`) walks them in order: it reports progress, watches
 * the abort signal and a cancel request between stages, and stores the result.
 *
 * A stage reads, and adds findings and a layer summary to the context. It
 * writes nothing: no stage has a way to store a finding or to move a run.
 */
import { Injectable, Logger, Optional } from '@nestjs/common';
import type { OntologyDoctorSettings } from '../../common/schemas/settings.schema';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { DiscoveryService } from '../../discovery/discovery.service';
import { hashSemanticModel, isOutOfDate } from '../../semantic-models/utils/semantic-model-hash';
import { FULL_RESULTS_STALE, carryForward, inconclusiveChecksReplaced, relationshipsJudgedByFullRun } from './carry-forward';
import { catalogModelOf, catalogPartsOf, partOfDataset, type DoctorCatalog } from './catalog-parts';
import { CatalogReader } from './catalog-reader.service';
import { layerStatus, mergeCheckResults } from './checks/check-helpers';
import {
  ExaminationGate,
  engineWarehouse,
  examinationIncomplete,
  knownFailures,
  withFullChecks,
  type ExaminationWarehouse,
  type FullCheckContext,
  type FullCheckResult,
  type NotChecked,
} from './checks/full/examination';
import { CrossSourceProver } from './checks/full/cross-source-prover';
import { isCrossSourceQueryDataset } from '../../semantic-models/sources/dataset-relation';
import { elementsToExamine } from './checks/full/model-elements';
import { runMetricDryRuns } from './checks/full/metric-dry-runs';
import { countQueryDatasetProofs, runQueryDatasetProofs } from './checks/full/query-dataset-proofs';
import { runRelationshipProofs } from './checks/full/relationship-proofs';
import { runVerifiedQueryDryRuns } from './checks/full/verified-query-dry-runs';
import { expectedPhysicalCounts, graphLayerResult } from './checks/graph-checks';
import { STORED_CHECKS_NOT_RUN, runModelChecks } from './checks/model-checks';
import { runOntologyChecks } from './checks/ontology-checks';
import { runQueryDatasetChecks, type QueryDatasetCheckResult } from './checks/query-dataset-checks';
import { QUERIES_NOT_COMPARED, runSourceQueryChecks } from './checks/verified-query-checks';
import { runSourceChecks } from './checks/warehouse-checks';
import { buildDependencyIndex, type DependencyIndex } from './dependency-index';
import { DoctorAcknowledgementService } from './doctor-acknowledgement.service';
import { DoctorInputsService, dependencyInputOf, type DoctorInputs } from './doctor-inputs.service';
import { DoctorRunStop, type DoctorProgress, type DoctorStageName, type DoctorTrigger } from './doctor-run.types';
import type { DoctorCheckResult, DoctorFindingCode, DoctorLayer, DoctorLayerSummary, DoctorTier } from './doctor.types';
import type { RunFinding } from './prepare-findings';
import { GraphCountReader } from './graph-count-reader.service';
import { queryDatasetsOf, readQueryDatasets, type QueryDatasetReads } from './query-dataset-reader';
import { hasGapNote } from './verdict';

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
  /** Records how far the stage is, without waiting for the write. Rejects when the run must stop, so a stage may call it between items. */
  readonly progress: (progress: DoctorProgress) => Promise<void>;
  /** Set by `loading`. */
  source: DoctorRunSource | null;
  /** Set by `catalog`. */
  catalog: DoctorCatalog | null;
  /** What `catalog` read about the datasets whose source is a query (#675), and the findings of it. */
  queryDatasets: { reads: QueryDatasetReads; checks: QueryDatasetCheckResult } | null;
  /** Limits of the warehouse checks of a full examination; set by the first of them. The engine closes it. */
  gate: ExaminationGate | null;
  /** Relationships the full examination did not prove, reported with the metrics of the same layer. */
  relationshipsNotChecked: NotChecked;
  readonly findings: RunFinding[];
  readonly layers: Map<DoctorLayer, DoctorLayerSummary>;
}

export interface DoctorStage {
  name: DoctorStageName;
  /** The layer whose summary the stage sets. */
  layer?: DoctorLayer;
  /** It counts its own items; the others have no counts. */
  countsItems?: boolean;
  run(ctx: DoctorRunContext): Promise<void>;
}

/** What an earlier stage set. Missing only when the stages are in the wrong order. */
function required<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`Doctor stage order: ${name} is not set`);
  return value;
}

const sumNotChecked = (a: NotChecked, b: NotChecked): NotChecked => {
  const out: NotChecked = { ...a };
  for (const [reason, n] of Object.entries(b) as [keyof NotChecked, number][]) out[reason] = (out[reason] ?? 0) + n;
  return out;
};

/**
 * How long before the time limit of a full examination its warehouse checks
 * stop, in ms: what they found has to be stored within the limit.
 */
const saveReserveMs = (timeoutSeconds: number): number => Math.min(60_000, Math.max(10_000, timeoutSeconds * 100));

/**
 * When the reads of the quick stages that can hang have to be done (#675: a dataset query waiting
 * for a lock), in ms since the epoch: the time limit of the run, and no more than that of a quick
 * check-up, less the time the stages after them and the storing need. What is not read by then is
 * an inconclusive finding, and the run completes.
 */
export function quickDeadlineAt({ startedAt, settings, run }: Pick<DoctorRunContext, 'startedAt' | 'settings' | 'run'>): number {
  const timeoutSeconds = Math.min(settings[run.tier].timeoutSeconds, settings.quick.timeoutSeconds);
  return startedAt.getTime() + timeoutSeconds * 1000 - saveReserveMs(timeoutSeconds);
}

@Injectable()
export class DoctorPipeline {
  private readonly logger = new Logger(DoctorPipeline.name);

  constructor(
    private readonly inputs: DoctorInputsService,
    private readonly catalogReader: CatalogReader,
    private readonly discovery: DiscoveryService,
    private readonly graphReader: GraphCountReader,
    private readonly crossSource: CrossSourceProver,
    @Optional() private readonly acknowledgements?: DoctorAcknowledgementService,
  ) {}

  private readonly quickStages: readonly DoctorStage[] = [
    { name: 'loading', run: (ctx) => this.load(ctx) },
    { name: 'catalog', run: (ctx) => this.readCatalog(ctx) },
    this.checkStage('warehouse', (ctx, { inputs, index }) => {
      const queryDatasets = required(ctx.queryDatasets, 'queryDatasets');
      const tables = runSourceChecks({
        model: inputs.semanticModel.model,
        catalog: required(ctx.catalog, 'catalog'),
        index,
        renameSuggestion: ctx.settings.renameSuggestion.enabled,
        // A dataset from a query has no table of its own: its query is what is checked
        queryDatasets: new Set(queryDatasetsOf(inputs.semanticModel.model, inputs.semanticModel.sources).map((d) => d.name)),
        queryDatasetsMissingColumn: new Set(
          queryDatasets.reads.datasets.filter((r) => r.dryRun.status === 'failed' && r.dryRun.reason === 'query_column_missing').map((r) => r.dataset),
        ),
      });
      return queryDatasets.reads.datasets.length + queryDatasets.reads.overLimit > 0 ? mergeCheckResults(tables, queryDatasets.checks.warehouse) : tables;
    }),
    this.checkStage('semantic_model', (ctx, { inputs, index }) => {
      const queryDatasets = required(ctx.queryDatasets, 'queryDatasets');
      const model = runModelChecks({ model: inputs.semanticModel.model, catalog: ctx.catalog, index, elements: inputs.elements });
      return queryDatasets.reads.datasets.length > 0 ? mergeCheckResults(model, queryDatasets.checks.semanticModel) : model;
    }),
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
      runSourceQueryChecks({
        model: inputs.semanticModel.model,
        catalog: required(ctx.catalog, 'catalog'),
        index,
        queries: inputs.verifiedQueries,
      }),
    ),
  ];

  /** The stages of each tier, in order. A full examination does everything of the quick one first. */
  private readonly stages: Readonly<Record<DoctorTier, readonly DoctorStage[]>> = {
    quick: this.quickStages,
    full: [
      ...this.quickStages,
      { name: 'proving_relationships', layer: 'semantic_model', countsItems: true, run: (ctx) => this.proveRelationships(ctx) },
      { name: 'dry_running_metrics', layer: 'semantic_model', countsItems: true, run: (ctx) => this.dryRunMetrics(ctx) },
      { name: 'dry_running_verified_queries', layer: 'verified_queries', countsItems: true, run: (ctx) => this.dryRunVerifiedQueries(ctx) },
    ],
  };

  stagesOf(tier: DoctorTier): readonly DoctorStage[] {
    return this.stages[tier];
  }

  createContext(input: Pick<DoctorRunContext, 'run' | 'settings' | 'signal' | 'startedAt' | 'progress'>): DoctorRunContext {
    return { ...input, source: null, catalog: null, queryDatasets: null, gate: null, relationshipsNotChecked: {}, findings: [], layers: new Map() };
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
    const { semanticModel } = required(ctx.source, 'source').inputs;
    const { parts, unresolved } = catalogPartsOf(semanticModel.model, semanticModel.sources);
    const read = await Promise.all(
      parts.map(async (part) => ({
        ...part,
        catalog: await this.catalogReader.read(catalogModelOf(semanticModel, part, semanticModel.sources), { signal: ctx.signal }),
      })),
    );
    ctx.catalog = { parts: read, unresolved };
    await this.readQueryDatasets(ctx);
  }

  /**
   * #675: the datasets whose source is a query. The rules in code first; then, for a query they
   * pass, the tables it reads and a run of zero rows in a read-only session. One that cannot be
   * read is a finding, and the run goes on. Rejects only when the run is aborted.
   */
  private async readQueryDatasets(ctx: DoctorRunContext): Promise<void> {
    const { inputs, index } = required(ctx.source, 'source');
    const { model, sources } = inputs.semanticModel;
    const { parts } = required(ctx.catalog, 'catalog');
    // A source the catalog read found down is not tried again
    const unavailable = new Map<string, string>();
    for (const { key } of sources) {
      const own = parts.filter((p) => p.sourceKey === key);
      if (own.length > 0 && own.every((p) => !p.catalog.connectionAvailable)) unavailable.set(key, own[0].catalog.connectionReason ?? 'connection_failed');
    }
    const reads = await readQueryDatasets(this.discovery, {
      model,
      sources,
      max: ctx.settings.quick.maxQueryDatasets,
      concurrency: ctx.settings.full.concurrency,
      unavailable,
      signal: ctx.signal,
      deadlineAt: quickDeadlineAt(ctx),
      // Names and codes only: never the query, and never the text of a warehouse error
      onReadFailed: (dataset, errorName, reasonCode) =>
        this.logger.warn(`Query dataset ${dataset} of ontology ${ctx.run.ontologyId} was not read (${reasonCode}, ${errorName})`),
    });
    const checks = runQueryDatasetChecks({ model, sources, reads, index, renameSuggestion: ctx.settings.renameSuggestion.enabled });
    ctx.queryDatasets = { reads, checks };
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

  // ─── Full examination ─────────────────────────────────────────────────────

  private async proveRelationships(ctx: DoctorRunContext): Promise<void> {
    const { inputs, index } = required(ctx.source, 'source');
    const { maxRelationships, orphanWarnPercent } = ctx.settings.full;
    const { model, sources } = inputs.semanticModel;
    const datasets = { model, sources, reads: ctx.queryDatasets?.reads.datasets ?? [], max: ctx.settings.quick.maxQueryDatasets };
    // The two parts are one step with one count, which therefore never starts again
    const keyCount = countQueryDatasetProofs(datasets);
    const relationships = elementsToExamine(model, inputs.elements, 'relationship', knownFailures(ctx.findings).relationships);
    const total = keyCount + Math.min(maxRelationships, relationships.length);
    if (total > 0) await ctx.progress({ stage: 'proving_relationships', done: 0, total });
    // #675: the keys of the query datasets first, on rows. What that finds (a query that writes) is
    // known to the proofs after it
    const keys = await runQueryDatasetProofs(this.fullChecks(ctx, 'proving_relationships', { before: 0, total }), {
      ...datasets,
      index,
      discovery: this.discovery,
    });
    this.addResult(ctx, 'semantic_model', keys);
    const result = await runRelationshipProofs(this.fullChecks(ctx, 'proving_relationships', { before: keyCount, total }), {
      sources,
      model: inputs.semanticModel.model,
      elements: inputs.elements,
      index,
      known: knownFailures(ctx.findings).relationships,
      max: maxRelationships,
      orphanWarnPercent,
      crossSource: this.crossSource,
    });
    ctx.relationshipsNotChecked = sumNotChecked(keys.notChecked, result.notChecked);
    this.dropNotRunNote(ctx);
    this.dropStoredChecks(ctx, {
      relationship_check_failed: new Set(result.judged),
      relationship_check_inconclusive: new Set(result.examined),
    });
    this.addResult(ctx, 'semantic_model', result);
  }

  private async dryRunMetrics(ctx: DoctorRunContext): Promise<void> {
    const { inputs, index } = required(ctx.source, 'source');
    const result = await runMetricDryRuns(this.fullChecks(ctx, 'dry_running_metrics'), {
      sources: inputs.semanticModel.sources,
      model: inputs.semanticModel.model,
      elements: inputs.elements,
      index,
      known: knownFailures(ctx.findings).metrics,
      fieldStats: inputs.valueIndexStats,
      max: ctx.settings.full.maxMetrics,
    });
    this.dropStoredChecks(ctx, { metric_check_inconclusive: new Set(result.examined) });
    this.addResult(ctx, 'semantic_model', result);
    ctx.findings.push(...examinationIncomplete('semantic_model', [ctx.relationshipsNotChecked, result.notChecked]));
  }

  private async dryRunVerifiedQueries(ctx: DoctorRunContext): Promise<void> {
    const { inputs, index } = required(ctx.source, 'source');
    const { model, sources } = inputs.semanticModel;
    const result = await runVerifiedQueryDryRuns(this.fullChecks(ctx, 'dry_running_verified_queries'), {
      model,
      sources,
      queries: inputs.verifiedQueries,
      index,
      known: knownFailures(ctx.findings).verifiedQueries,
      max: ctx.settings.full.maxVerifiedQueries,
    });
    if (Object.keys(result.notChecked).length === 0 && !result.findings.some((f) => f.severity === 'inconclusive')) this.dropNotComparedNote(ctx);
    this.addResult(ctx, 'verified_queries', result);
    ctx.findings.push(...examinationIncomplete('verified_queries', [result.notChecked]));
  }

  /**
   * A query the catalog comparison could not compare (it reads a dataset from a query, which is no
   * table of the catalog) is judged by its dry run. Only when the dry runs judged every active
   * query: one left out or inconclusive keeps the gap.
   */
  private dropNotComparedNote(ctx: DoctorRunContext): void {
    const { notes = [], ...layer } = this.layerOf(ctx, 'verified_queries');
    const kept = notes.filter((note) => !note.startsWith(`${QUERIES_NOT_COMPARED}:`));
    if (kept.length === notes.length) return;
    const status = layerStatus(ctx.findings.filter((f) => f.layer === 'verified_queries'), hasGapNote({ notes: kept }));
    ctx.layers.set('verified_queries', { ...layer, status, ...(kept.length > 0 ? { notes: kept } : {}) });
  }

  /**
   * What the checks take: one gate for the run, opened by the first, so that its limits hold for all of them.
   * `part`: the check is one of several of its stage, after `before` of all its `total` items.
   */
  private fullChecks(ctx: DoctorRunContext, stage: DoctorStageName, part?: { before: number; total: number }): FullCheckContext {
    const onProgress = (done: number, total: number) => ctx.progress({ stage, done: done + (part?.before ?? 0), total: part?.total ?? total });
    const { sources } = required(ctx.source, 'source').inputs.semanticModel;
    const catalog = required(ctx.catalog, 'catalog');
    const [only] = catalog.parts;
    const oneSource = only?.scope === null;
    if (!ctx.gate) {
      const { concurrency, timeoutSeconds } = ctx.settings.full;
      const deadlineAt = ctx.startedAt.getTime() + timeoutSeconds * 1000 - saveReserveMs(timeoutSeconds);
      ctx.gate = new ExaminationGate({ concurrency, deadlineAt, signal: ctx.signal });
      if (oneSource && !only.catalog.connectionAvailable) ctx.gate.connectionLost();
      if (!oneSource) {
        for (const { key } of sources) {
          const parts = catalog.parts.filter((p) => p.sourceKey === key);
          if (parts.length > 0 && parts.every((p) => !p.catalog.connectionAvailable)) ctx.gate.connectionLost(key);
        }
      }
    }
    const { discovery } = this;
    if (oneSource) {
      const { connectionId, databaseName, dbType } = only;
      return {
        gate: ctx.gate,
        warehouse: { discovery, connectionId, databaseName, databaseType: dbType },
        onProgress,
      };
    }
    const [first] = sources;
    const model = required(ctx.source, 'source').inputs.semanticModel.model;
    const acrossSources = new Set(
      queryDatasetsOf(model, sources)
        .filter((d) => isCrossSourceQueryDataset(d, sources))
        .map((d) => d.name),
    );
    const warehouseOf = (dataset: string): ExaminationWarehouse | null => {
      // #676: a dataset whose query reads several sources is on none of them: it is tested in DuckDB
      if (acrossSources.has(dataset)) return engineWarehouse(discovery);
      const part = partOfDataset(catalog, dataset);
      return part
        ? { discovery, sourceKey: part.sourceKey, connectionId: part.connectionId, databaseName: part.databaseName, databaseType: part.dbType }
        : null;
    };
    return {
      gate: ctx.gate,
      warehouse: {
        discovery,
        sourceKey: first.key,
        connectionId: first.connectionId,
        databaseName: first.databaseName ?? '',
        databaseType: first.dbType,
      },
      warehouseOf,
      engine: discovery,
      onProgress,
    };
  }

  private addResult(ctx: DoctorRunContext, layer: DoctorLayer, result: FullCheckResult): void {
    ctx.findings.push(...result.findings);
    ctx.layers.set(layer, withFullChecks(this.layerOf(ctx, layer), [result]));
  }

  private layerOf(ctx: DoctorRunContext, layer: DoctorLayer): DoctorLayerSummary {
    return required(ctx.layers.get(layer) ?? null, `layer ${layer}`);
  }

  /** The full examination tests what was never checked, and counts itself what it leaves out. */
  private dropNotRunNote(ctx: DoctorRunContext): void {
    const { notes = [], ...layer } = this.layerOf(ctx, 'semantic_model');
    const kept = notes.filter((note) => !note.startsWith(`${STORED_CHECKS_NOT_RUN}:`));
    ctx.layers.set('semantic_model', { ...layer, ...(kept.length > 0 ? { notes: kept } : {}) });
  }

  /** Drops the stored checks of these elements, by finding code: a test on the warehouse replaces them. */
  private dropStoredChecks(ctx: DoctorRunContext, replaced: Partial<Record<DoctorFindingCode, ReadonlySet<string>>>): void {
    const kept = ctx.findings.filter((f) => !replaced[f.code]?.has(f.subject.key));
    if (kept.length === ctx.findings.length) return;
    ctx.findings.splice(0, ctx.findings.length, ...kept);
    const layer = this.layerOf(ctx, 'semantic_model');
    // What the proofs left out has no finding until the metrics are done
    const incomplete = hasGapNote(layer) || Object.keys(ctx.relationshipsNotChecked).length > 0;
    const status = layerStatus(kept.filter((f) => f.layer === 'semantic_model'), incomplete);
    ctx.layers.set('semantic_model', { ...layer, status });
  }

  /**
   * A quick check-up keeps what the last full examination found while the model
   * is the same, and notes when it no longer is. A full one tests again and
   * keeps nothing.
   */
  async takeOverFullResults(ctx: DoctorRunContext): Promise<void> {
    if (ctx.run.tier !== 'quick') return;
    const { inputs, modelHash } = required(ctx.source, 'source');
    const last = await this.inputs.loadLastFullRun(ctx.run.ontologyId);
    if (!last) return;
    const { run: fullRun, findings } = last;
    const acknowledged = await this.acknowledgements?.inForce(ctx.run.ontologyId);
    const { carried, staleNote } = carryForward({
      fullRun,
      findings,
      modelHash,
      current: { model: inputs.semanticModel.model, verifiedQueries: inputs.verifiedQueries },
      isAcknowledged: (fingerprint) => acknowledged?.has(fingerprint) ?? false,
    });
    if (!staleNote) this.dropNotRunNote(ctx);
    const superseded = { fullRun, findings, modelHash, elements: inputs.elements };
    this.dropStoredChecks(ctx, {
      relationship_check_failed: relationshipsJudgedByFullRun(superseded),
      ...inconclusiveChecksReplaced(superseded),
    });
    // What this check-up raised itself is not kept a second time, and the warehouse layer is read again by every check-up
    const raised = new Set(ctx.findings.map((f) => `${f.code}\u0000${f.subject.kind}\u0000${f.subject.key}`));
    const kept = carried.filter((f) => f.layer !== 'warehouse' && !raised.has(`${f.code}\u0000${f.subject.kind}\u0000${f.subject.key}`));
    ctx.findings.push(...kept);
    for (const layer of ['semantic_model', 'verified_queries'] as const) {
      const summary = this.layerOf(ctx, layer);
      const status = layerStatus(kept.filter((f) => f.layer === layer), false);
      ctx.layers.set(layer, withFullChecks(summary, [{ layer: { ...summary, status } }]));
    }
    if (staleNote) {
      const summary = this.layerOf(ctx, 'semantic_model');
      // With a count, known failures were not tested again: the layer is not examined in full
      const status = layerStatus([], staleNote !== FULL_RESULTS_STALE);
      const layer = withFullChecks(summary, [{ layer: { ...summary, status } }]);
      ctx.layers.set('semantic_model', { ...layer, notes: [...(layer.notes ?? []), staleNote] });
    }
  }
}
