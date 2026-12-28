import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { WriteRefusedError } from '../../common/utils/write-refused-error';
import { PrismaService } from '../../prisma/prisma.service';
import { buildErrorCode, errorClass, type BuildErrorCode } from '../build/build-error-code';
import { hasOnlyDomainVersions, wasJustConnected } from '../../change-history/business-history';
import type { ConnectedModel } from '../../change-history/change-types';
import type { BusinessProblem, LayerDiff } from './business-edit';
import { BusinessOntologyService, type ConfirmWrite } from './business-ontology.service';
import { BusinessOntologyReadService, type BusinessLayer } from './business-ontology-read.service';
import { BusinessProjectionService } from './business-projection.service';
import {
  findMappingGaps,
  planDescriptionRefresh,
  planDomainFill,
  planMappingRepair,
  seedBusinessModel,
  type DescriptionSkipReason,
  type MappingGap,
  type MappingRepairSkipReason,
  type SeedDatasetOutcome,
  type SeedKeySource,
} from './business-seed';
import { buildMappingDocument } from './business-rows';
import { assertHasSemanticModel } from '../no-semantic-model';

export type SeedMode = 'initial' | 'add_missing';

/** `mode: "fill_domains"` of `POST /business/seed` (SMQ.20, #483). */
export interface DomainFillOutcome {
  mode: 'fill_domains';
  dryRun: boolean;
  /** Entity concepts given the domain of their one mapped dataset (in a dry run: that would be). */
  filled: number;
  /** Entity concepts that already had a domain: never changed. */
  alreadyAssigned: number;
  /** Entity concepts without a domain whose mapping gives none. */
  noDatasetDomain: number;
  /** Only with `onlySeededDrafts`: concepts left alone because they are no longer seeded drafts. */
  notSeededDraft?: number;
  layerVersion: number;
}

/** `mode: "map_unmapped"` of `POST /business/seed` (#508). */
export interface MapUnmappedOutcome {
  mode: 'map_unmapped';
  /** Entity concepts that had no mapping and were given the one the seed produces (in a dry run: that would be). */
  mapped: Array<{ concept: string; dataset: string; keySource: SeedKeySource }>;
  /** Entity concepts without a mapping that were left as they are. */
  skipped: Array<{ concept: string; reason: MappingRepairSkipReason }>;
  layerVersion: number;
}

/** `mode: "refresh_descriptions"` of `POST /business/seed` (#1139). Counts only: never a description. */
export interface DescriptionRefreshOutcome {
  mode: 'refresh_descriptions';
  dryRun: boolean;
  /** Seeded draft concepts given the current description of their dataset or field (in a dry run: that would be). */
  refreshed: number;
  /** Concepts of the semantic model left as they are, per reason. */
  skipped: Record<DescriptionSkipReason, number>;
  layerVersion: number;
}

export interface DescriptionBackfillResult {
  dryRun: boolean;
  includeUnrecorded: boolean;
  ontologies: Array<{ ontologyId: string; refreshed: number; skipped: Record<DescriptionSkipReason, number> }>;
  failed: Array<{ ontologyId: string; reason: string }>;
}

export interface MappingBackfillResult {
  dryRun: boolean;
  ontologies: Array<{ ontologyId: string; mapped: number; skipped: number }>;
  failed: Array<{ ontologyId: string; reason: string }>;
}

export interface DomainBackfillResult {
  dryRun: boolean;
  ontologies: Array<{ ontologyId: string; filled: number; alreadyAssigned: number; noDatasetDomain: number; notSeededDraft: number }>;
  failed: Array<{ ontologyId: string; reason: string }>;
}

export interface SeedOutcome {
  mode: SeedMode;
  /** Concepts added (entity and value types). */
  added: string[];
  /** Per dataset of the semantic model: the seeded concept, or why it was skipped (`already_mapped`, `unmapped_concept`). */
  datasets: SeedDatasetOutcome[];
  /** Warnings of the validator on the stored result. */
  warnings: BusinessProblem[];
  layerVersion: number;
}

/** What `OntologiesService.create` records about the seed: it never fails the ontology. */
export interface CreationSeedResult {
  status: 'seeded' | 'skipped' | 'failed';
  conceptCount: number;
  /** Only when it failed. */
  errorCode?: BuildErrorCode;
  /** Why it was skipped or failed (no values, expressions or documents). */
  reason?: string;
}

/** What `OntologiesService.rebuild` reports about the business layer. */
export interface RebuildBusinessReport {
  /** False when the re-validation, or the missing seed, could not run; stored concepts are untouched either way. */
  checked: boolean;
  concepts: number;
  mappings: number;
  /** Concepts whose mapping references a dataset or field the new semantic model lacks. */
  gaps: MappingGap[];
  /**
   * Seeded draft concepts whose description differs from the text of their
   * dataset or field in the semantic model (#1139); `refresh_descriptions`
   * looks at these. Absent when it was not counted. Nothing is changed.
   */
  descriptionsBehind?: number;
  /** Only when `checked` is false. */
  errorCode?: BuildErrorCode;
}

export interface BuildSeedOptions {
  /**
   * False when the caller refreshes the projection itself, to follow it: an
   * ontology build reports the concepts and their projection as separate steps
   * (OB.4). Default true.
   */
  project?: boolean;
  /** Awaited in the transaction that writes the seed (#772). A `WriteRefusedError` leaves nothing written and is thrown. */
  confirm?: ConfirmWrite;
}

export interface BackfillResult {
  dryRun: boolean;
  /** Ontologies without a business model (and ready): the ones seeded or to seed. */
  candidates: Array<{ ontologyId: string; name: string }>;
  seeded: Array<{ ontologyId: string; concepts: number }>;
  failed: Array<{ ontologyId: string; reason: string }>;
}

function touchedNames(diff: LayerDiff): string[] {
  return [...diff.added, ...diff.changed, ...diff.removed];
}

/** A backfill leaves out the ontologies of business concepts only: they have nothing to fill in from. */
function withSemanticModel<T extends { semanticModelId?: string | null }>(ontologies: T[]): T[] {
  return ontologies.filter((o) => o.semanticModelId !== null);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The deterministic seed of the business layer (epic #202, BO.5) and what a
 * rebuild does to the layer. The seed is the only writer of the business
 * layer besides its controller, and it calls `seed` and `seedDomains` only
 * (apps/api/test/architecture/business-ontology.spec.ts). Seeded concepts
 * are drafts (`origin: seeded`, `review_status: draft`).
 *
 * A rebuild never deletes or changes a concept: `afterRebuild` only reads,
 * reports mappings that no longer match the semantic model and refreshes the
 * projection (which derives the statuses). Only when the ontology has no
 * business layer at all, because its creation failed (#696), or its layer had no
 * concept when its semantic model was connected (#1236), does it seed one.
 *
 * `mapUnmapped` (#508) repairs concepts that were seeded without a mapping:
 * it goes through `seed` too, and changes nothing but the mapping (and
 * `identify_by` where there is none) of concepts that have no mapping.
 *
 * `refreshDescriptions` (#1139) goes through `seed` too: a seeded draft whose
 * description nobody changed takes the current description of its dataset or
 * field. A rebuild only counts those concepts (`descriptionsBehind`).
 *
 * `connectSemanticModel` (#1236) is here because this service is the one way
 * from `OntologiesService` to the writer: it changes no concept.
 */
@Injectable()
export class BusinessSeedService {
  private readonly logger = new Logger(BusinessSeedService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly writer: BusinessOntologyService,
    private readonly reader: BusinessOntologyReadService,
    private readonly projection: BusinessProjectionService,
  ) {}

  /**
   * Seed an ontology's business layer from its semantic model.
   * `initial`: 409 when a business model exists. `add_missing`: adds concepts
   * only for datasets that no stored mapping references (a full seed when no
   * model exists yet), and none for a dataset whose concept exists without a
   * mapping (#510): `datasets` reports it as `skipped: "unmapped_concept"`
   * with the stored concept, for `map_unmapped` to repair. 400 when the
   * semantic model has no data.
   */
  async seedOntology(ontologyId: string, mode: SeedMode, userId: string | null): Promise<SeedOutcome> {
    const { outcome, touched } = await this.writeSeed(ontologyId, mode, userId, await this.reader.loadLayer(ontologyId, { withSemanticModel: true }));
    await this.project(ontologyId, touched);
    return outcome;
  }

  /**
   * The seed without its projection: builds the documents from the layer as
   * read and writes them. The layer, the semantic model and the documents are
   * let go when it returns, before the projection reads the layer again
   * (#712). `touched` names the concepts to project.
   */
  private async writeSeed(
    ontologyId: string,
    mode: SeedMode,
    userId: string | null,
    layer: BusinessLayer,
    confirm?: ConfirmWrite,
  ): Promise<{ outcome: SeedOutcome; touched: string[] }> {
    assertHasSemanticModel(layer.ontology);
    const semanticModel = layer.ontology.semanticModel;
    if (!semanticModel) throw new BadRequestException('The linked semantic model has no data');
    const exists = layer.model !== null || layer.concepts.length > 0;
    // A layer that only had its domains worked on seeds, over the version read, and keeps them (#1291)
    if (exists && mode === 'initial' && !(layer.concepts.length === 0 && (await hasOnlyDomainVersions(this.prisma, ontologyId, layer.model!.version)))) {
      throw new ConflictException({
        message: 'This ontology already has a business model; use mode "add_missing" to add concepts for unmapped datasets',
        details: { reason: 'exists' },
      });
    }
    const addMissing = exists && mode === 'add_missing';
    const seed = seedBusinessModel({
      semanticModel,
      ontologyName: layer.document.name,
      description: layer.ontology.description,
      semanticModelName: layer.ontology.semanticModelName,
      ...(addMissing ? { existing: { concepts: layer.document.concepts, mappings: layer.mappings } } : {}),
    });
    if (addMissing && seed.ontology.concepts.length === 0) {
      // Every dataset is mapped or has its concept already: nothing to write, the outcomes say which.
      return { outcome: { mode, added: [], datasets: seed.datasets, warnings: [], layerVersion: layer.model?.version ?? 0 }, touched: [] };
    }
    const result = await this.writer.seed(
      ontologyId,
      { ontology: seed.ontology, mapping: seed.mapping, semanticModel },
      addMissing ? 'add_missing' : 'replace',
      userId,
      // Replacing a record of domains only: over the version read, so a write in between is refused
      { confirm, ...(!addMissing && layer.model ? { expectedLayerVersion: layer.model.version } : {}) },
    );
    this.logger.log(
      `Business seed (${mode}) of ontology ${ontologyId}: ${result.diff.added.length} concepts added, layer version ${result.layerVersion}`,
    );
    return {
      outcome: { mode, added: result.diff.added, datasets: seed.datasets, warnings: result.problems, layerVersion: result.layerVersion },
      touched: touchedNames(result.diff),
    };
  }

  /**
   * Records in the layer that a semantic model was connected (BF.9, #1236):
   * one version without a changed element. `confirm` sets the model and starts
   * the build in the same transaction. `OntologiesService` starts it, for a
   * signed-in person only.
   */
  async connectSemanticModel(ontologyId: string, model: ConnectedModel, userId: string, confirm: ConfirmWrite): Promise<void> {
    await this.writer.connectSemanticModel(ontologyId, model, userId, confirm);
  }

  /** Project written concepts to the graph. Never throws: a failure is logged and the layer is kept. */
  private async project(ontologyId: string, touched: string[]): Promise<void> {
    if (touched.length > 0) await this.writer.refreshProjection(ontologyId, touched);
  }

  /**
   * Map the entity concepts that have no concept mapping at all (#508): each
   * takes the mapping a seed of the current semantic model gives the concept
   * of the same name, when every relationship that mapping names still
   * exists. A concept that has a mapping is never changed, and nothing else
   * of a concept changes. Deterministic, no model call. One validated write;
   * no write when there is nothing to map. 400 when the semantic model has
   * no data.
   */
  async mapUnmapped(ontologyId: string, userId: string | null, options: { dryRun?: boolean } = {}): Promise<MapUnmappedOutcome> {
    const { outcome, touched } = await this.writeMappings(ontologyId, userId, options);
    await this.project(ontologyId, touched);
    return outcome;
  }

  /** `mapUnmapped` without its projection. */
  private async writeMappings(
    ontologyId: string,
    userId: string | null,
    options: { dryRun?: boolean },
  ): Promise<{ outcome: MapUnmappedOutcome; touched: string[] }> {
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    assertHasSemanticModel(layer.ontology);
    const semanticModel = layer.ontology.semanticModel;
    if (!semanticModel) throw new BadRequestException('The linked semantic model has no data');
    const plan = planMappingRepair({
      semanticModel,
      ontologyName: layer.document.name,
      semanticModelName: layer.ontology.semanticModelName,
      concepts: layer.concepts,
    });
    const report = (r: (typeof plan.repairs)[number]) => ({ concept: r.concept, dataset: r.dataset, keySource: r.keySource });
    const outcome: MapUnmappedOutcome = {
      mode: 'map_unmapped',
      mapped: plan.repairs.map(report),
      skipped: plan.skipped,
      layerVersion: layer.model?.version ?? 0,
    };
    if (options.dryRun || plan.repairs.length === 0) return { outcome, touched: [] };
    const result = await this.writer.seed(
      ontologyId,
      {
        ontology: { concepts: plan.repairs.map((r) => ({ name: r.concept, type: 'EntityType' as const, ...(r.identifyBy ? { identify_by: r.identifyBy } : {}) })) },
        mapping: buildMappingDocument({
          name: `${layer.document.name}_mapping`,
          ontologyRef: { name: layer.document.name },
          semanticModelRef: { name: layer.ontology.semanticModelName ?? layer.document.name },
          conceptMappings: plan.repairs.map((r) => r.mapping),
        }),
        semanticModel,
      },
      'map_unmapped',
      userId,
    );
    // A concept that got a mapping between the read and the write was left alone
    const written = new Set(result.diff.changed);
    const mapped = plan.repairs.filter((r) => written.has(r.concept)).map(report);
    this.logger.log(
      `Business seed (map_unmapped) of ontology ${ontologyId}: ${mapped.length} concepts mapped, ${plan.skipped.length} skipped, layer version ${result.layerVersion}`,
    );
    return { outcome: { ...outcome, mapped, layerVersion: result.layerVersion }, touched: touchedNames(result.diff) };
  }

  /**
   * One-off repair (#508): `mapUnmapped` for every ready ontology that has a
   * business model. Used by `scripts/backfill-business-seed.mjs --map-unmapped`.
   */
  async backfillMappings(options: { dryRun?: boolean } = {}): Promise<MappingBackfillResult> {
    const ontologies = withSemanticModel(await this.prisma.ontology.findMany({
      where: { status: 'ready', businessModel: { isNot: null } },
      select: { id: true, semanticModelId: true },
      orderBy: { createdAt: 'asc' },
    }));
    const result: MappingBackfillResult = { dryRun: options.dryRun === true, ontologies: [], failed: [] };
    for (const o of ontologies) {
      try {
        const r = await this.mapUnmapped(o.id, null, { dryRun: options.dryRun });
        result.ontologies.push({ ontologyId: o.id, mapped: r.mapped.length, skipped: r.skipped.length });
      } catch (error) {
        this.logger.error(`Mapping backfill of ontology ${o.id} failed: ${message(error)}`);
        result.failed.push({ ontologyId: o.id, reason: message(error).slice(0, 500) });
      }
    }
    return result;
  }

  /**
   * Bring the descriptions of seeded concepts up to the semantic model
   * (#1139): a concept that stands for a dataset or field of the current
   * model, is still a seeded draft and whose description nobody changed takes
   * the description of that element. Nothing else of a concept changes, and
   * a concept whose element is gone is left alone. Deterministic, no model
   * call. A concept seeded before the seed recorded its text is skipped as
   * `no_seed_record` unless `includeUnrecorded`, and then refreshed only at
   * version 1 (never written since the seed). One validated write; no write
   * in a dry run or when there is nothing to refresh. 400 when the semantic
   * model has no data. Logs and audit hold ids and counts, never a description.
   */
  async refreshDescriptions(
    ontologyId: string,
    userId: string | null,
    options: { dryRun?: boolean; includeUnrecorded?: boolean } = {},
  ): Promise<DescriptionRefreshOutcome> {
    const { outcome, touched } = await this.writeDescriptions(ontologyId, userId, options);
    await this.project(ontologyId, touched);
    return outcome;
  }

  /** `refreshDescriptions` without its projection: the layer and the seed are let go when it returns (#712). */
  private async writeDescriptions(
    ontologyId: string,
    userId: string | null,
    options: { dryRun?: boolean; includeUnrecorded?: boolean },
  ): Promise<{ outcome: DescriptionRefreshOutcome; touched: string[] }> {
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    assertHasSemanticModel(layer.ontology);
    const semanticModel = layer.ontology.semanticModel;
    if (!semanticModel) throw new BadRequestException('The linked semantic model has no data');
    const includeUnrecorded = options.includeUnrecorded === true;
    const plan = planDescriptionRefresh({
      semanticModel,
      ontologyName: layer.document.name,
      semanticModelName: layer.ontology.semanticModelName,
      concepts: layer.concepts,
      includeUnrecorded,
    });
    const outcome: DescriptionRefreshOutcome = {
      mode: 'refresh_descriptions',
      dryRun: options.dryRun === true,
      refreshed: plan.refresh.length,
      skipped: plan.skipped,
      layerVersion: layer.model?.version ?? 0,
    };
    if (outcome.dryRun || plan.refresh.length === 0) return { outcome, touched: [] };
    const typeOf = new Map(layer.concepts.map((c) => [c.name, c.document.type]));
    const result = await this.writer.seed(
      ontologyId,
      {
        // Only the name and the description are read
        ontology: {
          concepts: plan.refresh.map((r) => ({
            name: r.concept,
            type: typeOf.get(r.concept) ?? ('ValueType' as const),
            ...(r.description !== undefined ? { description: r.description } : {}),
          })),
        },
        semanticModel,
      },
      'refresh_descriptions',
      userId,
      { includeUnrecorded },
    );
    const refreshed = result.diff.changed.length;
    this.logger.log(
      `Business seed (refresh_descriptions) of ontology ${ontologyId}: ${refreshed} descriptions refreshed, layer version ${result.layerVersion}`,
    );
    // A concept that someone changed between the read and the write was left alone
    return {
      outcome: {
        ...outcome,
        refreshed,
        skipped: { ...plan.skipped, edited: plan.skipped.edited + (plan.refresh.length - refreshed) },
        layerVersion: result.layerVersion,
      },
      touched: touchedNames(result.diff),
    };
  }

  /**
   * `refreshDescriptions` for every ready ontology that has a business model
   * (#1139). Used by `scripts/backfill-business-seed.mjs --refresh-descriptions`.
   */
  async backfillDescriptions(options: { dryRun?: boolean; includeUnrecorded?: boolean } = {}): Promise<DescriptionBackfillResult> {
    const ontologies = withSemanticModel(await this.prisma.ontology.findMany({
      where: { status: 'ready', businessModel: { isNot: null } },
      select: { id: true, semanticModelId: true },
      orderBy: { createdAt: 'asc' },
    }));
    const result: DescriptionBackfillResult = {
      dryRun: options.dryRun === true,
      includeUnrecorded: options.includeUnrecorded === true,
      ontologies: [],
      failed: [],
    };
    for (const o of ontologies) {
      try {
        const r = await this.refreshDescriptions(o.id, null, options);
        result.ontologies.push({ ontologyId: o.id, refreshed: r.refreshed, skipped: r.skipped });
      } catch (error) {
        // Not the message: a validation problem can quote a document
        this.logger.error(`Description backfill of ontology ${o.id} failed (${errorClass(error)})`);
        result.failed.push({ ontologyId: o.id, reason: message(error).slice(0, 500) });
      }
    }
    return result;
  }

  /**
   * Give concepts without a domain the domain of their dataset (SMQ.20):
   * an entity concept whose object mapping reads exactly one dataset takes
   * that dataset's domain from the semantic model. Deterministic, no model
   * call. A concept that has a domain is never changed.
   * `onlySeededDrafts` (the backfill, which runs without a user) also leaves
   * alone every concept that is no longer `origin: seeded`, `review_status: draft`.
   */
  async fillDomains(
    ontologyId: string,
    userId: string | null,
    options: { dryRun?: boolean; onlySeededDrafts?: boolean } = {},
  ): Promise<DomainFillOutcome> {
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    assertHasSemanticModel(layer.ontology);
    const plan = planDomainFill(layer.concepts, layer.ontology.semanticModel, { onlySeededDrafts: options.onlySeededDrafts });
    const wanted = Object.keys(plan.assign).length;
    const outcome: DomainFillOutcome = {
      mode: 'fill_domains',
      dryRun: options.dryRun === true,
      filled: wanted,
      alreadyAssigned: plan.alreadyAssigned,
      noDatasetDomain: plan.noDatasetDomain,
      ...(options.onlySeededDrafts ? { notSeededDraft: plan.notSeededDraft } : {}),
      layerVersion: layer.model?.version ?? 0,
    };
    if (outcome.dryRun || wanted === 0) return outcome;
    const result = await this.writer.seedDomains(ontologyId, plan.assign, userId);
    this.logger.log(`Domain fill of ontology ${ontologyId}: ${result.changed} concepts, layer version ${result.layerVersion}`);
    // A concept that got a domain between the read and the write was left alone
    return { ...outcome, filled: result.changed, alreadyAssigned: plan.alreadyAssigned + (wanted - result.changed), layerVersion: result.layerVersion };
  }

  /**
   * One-off backfill of domains (SMQ.20): `fillDomains` for every ready
   * ontology that has a business model, seeded drafts only. Used by
   * `scripts/backfill-business-seed.mjs --fill-domains`.
   */
  async backfillDomains(options: { dryRun?: boolean } = {}): Promise<DomainBackfillResult> {
    const ontologies = withSemanticModel(await this.prisma.ontology.findMany({
      where: { status: 'ready', businessModel: { isNot: null } },
      select: { id: true, semanticModelId: true },
      orderBy: { createdAt: 'asc' },
    }));
    const result: DomainBackfillResult = { dryRun: options.dryRun === true, ontologies: [], failed: [] };
    for (const o of ontologies) {
      try {
        const r = await this.fillDomains(o.id, null, { dryRun: options.dryRun, onlySeededDrafts: true });
        result.ontologies.push({
          ontologyId: o.id,
          filled: r.filled,
          alreadyAssigned: r.alreadyAssigned,
          noDatasetDomain: r.noDatasetDomain,
          notSeededDraft: r.notSeededDraft ?? 0,
        });
      } catch (error) {
        this.logger.error(`Domain backfill of ontology ${o.id} failed: ${message(error)}`);
        result.failed.push({ ontologyId: o.id, reason: message(error).slice(0, 500) });
      }
    }
    return result;
  }

  /**
   * At ontology creation, after the physical graph is built. Throws only a
   * refusal of `confirm`: a failure is logged and returned so the caller records it.
   */
  async seedAtCreation(ontologyId: string, userId: string, { project = true, confirm }: BuildSeedOptions = {}): Promise<CreationSeedResult> {
    try {
      const { result, touched } = await this.writeCreationSeed(ontologyId, userId, confirm);
      if (project) await this.project(ontologyId, touched);
      return result;
    } catch (error) {
      if (error instanceof WriteRefusedError) throw error;
      this.logger.error(`Business seed of new ontology ${ontologyId} failed; the ontology is kept (${errorClass(error)})`);
      return { status: 'failed', conceptCount: 0, errorCode: buildErrorCode(error, 'seed_concepts'), reason: message(error).slice(0, 500) };
    }
  }

  /** The write of `seedAtCreation`; the layer is read once. */
  private async writeCreationSeed(ontologyId: string, userId: string, confirm?: ConfirmWrite): Promise<{ result: CreationSeedResult; touched: string[] }> {
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    if (!this.hasDatasets(layer.ontology.semanticModel)) {
      return { result: { status: 'skipped', conceptCount: 0, reason: 'no_datasets' }, touched: [] };
    }
    if (!(await this.isUnseeded(ontologyId, layer))) {
      return { result: { status: 'skipped', conceptCount: layer.concepts.length, reason: 'exists' }, touched: [] };
    }
    const { outcome, touched } = await this.writeSeed(ontologyId, layer.model === null ? 'initial' : 'add_missing', userId, layer, confirm);
    return { result: { status: 'seeded', conceptCount: outcome.added.length }, touched };
  }

  /**
   * Whether a build seeds the layer: it has no record and no concept, or it
   * has no concept and either connecting its semantic model was the last thing
   * done to it (#1236) or only its domains were ever worked on (#1291). A layer
   * that a person emptied afterwards stays empty.
   */
  private async isUnseeded(ontologyId: string, { model, concepts, ontology }: BusinessLayer): Promise<boolean> {
    if (concepts.length > 0) return false;
    if (model === null) return true;
    if (!this.hasDatasets(ontology.semanticModel)) return false;
    return (await wasJustConnected(this.prisma, ontologyId)) || (await hasOnlyDomainVersions(this.prisma, ontologyId, model.version));
  }

  /**
   * After a rebuild: re-validate every stored mapping against the new
   * semantic model, report concepts whose mapped dataset (or field) is gone,
   * and refresh the projection. Changes no concept. An ontology without a
   * business model and concepts, whose creation never got that far, is seeded
   * as at creation (#696). Throws only a refusal of `confirm`.
   */
  async afterRebuild(ontologyId: string, userId: string, { project = true, confirm }: BuildSeedOptions = {}): Promise<RebuildBusinessReport> {
    let report: RebuildBusinessReport;
    try {
      const stored = await this.checkLayer(ontologyId);
      if (!stored) {
        const seed = await this.seedAtCreation(ontologyId, userId, { project, confirm });
        const seeded = { checked: seed.status !== 'failed', concepts: seed.conceptCount, mappings: 0, gaps: [], errorCode: seed.errorCode };
        // Without datasets nothing was written: the refresh below still clears what a lost deletion left.
        if (seed.reason !== 'no_datasets') return seeded;
        report = { checked: true, concepts: 0, mappings: 0, gaps: [] };
      } else {
        report = stored;
      }
    } catch (error) {
      if (error instanceof WriteRefusedError) throw error;
      this.logger.error(`Business re-validation after rebuild of ontology ${ontologyId} failed (${errorClass(error)})`);
      return {
        checked: false,
        concepts: 0,
        mappings: 0,
        gaps: [],
        errorCode: buildErrorCode(error, 'seed_concepts'),
      };
    }
    // Also without concepts: a full refresh then removes the nodes a lost deletion left behind (#586)
    try {
      if (project) await this.projection.refresh(ontologyId);
    } catch (error) {
      this.logger.error(`Business projection refresh after rebuild of ontology ${ontologyId} failed: ${message(error)}`);
    }
    if (report.gaps.length > 0) {
      this.logger.warn(
        `Rebuild of ontology ${ontologyId}: ${report.gaps.length} concept mapping(s) reference datasets or fields the semantic model no longer has`,
      );
    }
    return report;
  }

  /** The re-validation of `afterRebuild`; null when nothing is stored. The layer is let go when it returns (#712). */
  private async checkLayer(ontologyId: string): Promise<RebuildBusinessReport | null> {
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    if (await this.isUnseeded(ontologyId, layer)) return null;
    return {
      checked: true,
      concepts: layer.concepts.length,
      mappings: layer.mappings.length,
      gaps: findMappingGaps(layer.mappings, layer.ontology.semanticModel),
      ...this.descriptionsBehind(ontologyId, layer),
    };
  }

  /** Read-only count for the rebuild report (#1139). A failure leaves the count out; it never fails the check. */
  private descriptionsBehind(ontologyId: string, layer: BusinessLayer): { descriptionsBehind?: number } {
    if (!layer.ontology.semanticModel) return {};
    try {
      const plan = planDescriptionRefresh({
        semanticModel: layer.ontology.semanticModel,
        ontologyName: layer.document.name,
        semanticModelName: layer.ontology.semanticModelName,
        concepts: layer.concepts,
      });
      return { descriptionsBehind: plan.behind };
    } catch (error) {
      this.logger.warn(`Descriptions behind the semantic model were not counted for ontology ${ontologyId} (${errorClass(error)})`);
      return {};
    }
  }

  /**
   * One-off backfill: seed every ready ontology that has no business model.
   * Used by scripts/backfill-business-seed.mjs. Seeded concepts carry no user.
   */
  async backfill(options: { dryRun?: boolean } = {}): Promise<BackfillResult> {
    const ontologies = withSemanticModel(await this.prisma.ontology.findMany({
      where: { status: 'ready', businessModel: null },
      select: { id: true, name: true, semanticModelId: true },
      orderBy: { createdAt: 'asc' },
    }));
    const result: BackfillResult = {
      dryRun: options.dryRun === true,
      candidates: ontologies.map((o) => ({ ontologyId: o.id, name: o.name })),
      seeded: [],
      failed: [],
    };
    if (options.dryRun) return result;
    for (const o of ontologies) {
      try {
        const layer = await this.reader.loadLayer(o.id, { withSemanticModel: true });
        if (!this.hasDatasets(layer.ontology.semanticModel)) {
          result.failed.push({ ontologyId: o.id, reason: 'no_datasets' });
          continue;
        }
        const outcome = await this.seedOntology(o.id, 'initial', null);
        result.seeded.push({ ontologyId: o.id, concepts: outcome.added.length });
      } catch (error) {
        this.logger.error(`Backfill seed of ontology ${o.id} failed: ${message(error)}`);
        result.failed.push({ ontologyId: o.id, reason: message(error).slice(0, 500) });
      }
    }
    return result;
  }

  private hasDatasets(model: unknown): boolean {
    if (!model || typeof model !== 'object') return false;
    const defs = (model as { semantic_model?: Array<{ datasets?: unknown[] }> }).semantic_model;
    return Array.isArray(defs) && defs.some((d) => Array.isArray(d?.datasets) && d.datasets.length > 0);
  }
}
