import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { BusinessProblem } from './business-edit';
import { BusinessOntologyService } from './business-ontology.service';
import { BusinessOntologyReadService } from './business-ontology-read.service';
import { BusinessProjectionService } from './business-projection.service';
import { findMappingGaps, seedBusinessModel, type MappingGap, type SeedDatasetOutcome } from './business-seed';

export type SeedMode = 'initial' | 'add_missing';

export interface SeedOutcome {
  mode: SeedMode;
  /** Concepts added (entity and value types). */
  added: string[];
  /** Per dataset of the semantic model: the seeded concept, or why it was skipped. */
  datasets: SeedDatasetOutcome[];
  /** Warnings of the validator on the stored result. */
  warnings: BusinessProblem[];
  layerVersion: number;
}

/** What `OntologiesService.create` records about the seed: it never fails the ontology. */
export interface CreationSeedResult {
  status: 'seeded' | 'skipped' | 'failed';
  conceptCount: number;
  /** Why it was skipped or failed (no values, expressions or documents). */
  reason?: string;
}

/** What `OntologiesService.rebuild` reports about the business layer. */
export interface RebuildBusinessReport {
  /** False when the re-validation could not run; the concepts are untouched either way. */
  checked: boolean;
  concepts: number;
  mappings: number;
  /** Concepts whose mapping references a dataset or field the new semantic model lacks. */
  gaps: MappingGap[];
  reason?: string;
}

export interface BackfillResult {
  dryRun: boolean;
  /** Ontologies without a business model (and ready): the ones seeded or to seed. */
  candidates: Array<{ ontologyId: string; name: string }>;
  seeded: Array<{ ontologyId: string; concepts: number }>;
  failed: Array<{ ontologyId: string; reason: string }>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The deterministic seed of the business layer (epic #202, BO.5) and what a
 * rebuild does to the layer. The seed is the only writer of the business
 * layer besides its controller, and it calls `seed` only
 * (apps/api/test/architecture/business-ontology.spec.ts). Seeded concepts
 * are drafts (`origin: seeded`, `review_status: draft`).
 *
 * A rebuild never deletes or changes a concept: `afterRebuild` only reads,
 * reports mappings that no longer match the semantic model and refreshes the
 * projection (which derives the statuses).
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
   * model exists yet). 400 when the semantic model has no data.
   */
  async seedOntology(ontologyId: string, mode: SeedMode, userId: string | null): Promise<SeedOutcome> {
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    const semanticModel = layer.ontology.semanticModel;
    if (!semanticModel) throw new BadRequestException('The linked semantic model has no data');
    const exists = layer.model !== null || layer.concepts.length > 0;
    if (exists && mode === 'initial') {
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
      // Every dataset is mapped already: nothing to write.
      return { mode, added: [], datasets: seed.datasets, warnings: [], layerVersion: layer.model?.version ?? 0 };
    }
    const result = await this.writer.seed(
      ontologyId,
      { ontology: seed.ontology, mapping: seed.mapping },
      addMissing ? 'add_missing' : 'replace',
      userId,
    );
    this.logger.log(
      `Business seed (${mode}) of ontology ${ontologyId}: ${result.diff.added.length} concepts added, layer version ${result.layerVersion}`,
    );
    return { mode, added: result.diff.added, datasets: seed.datasets, warnings: result.problems, layerVersion: result.layerVersion };
  }

  /**
   * At ontology creation, after the physical graph is built. Never throws:
   * a failure is logged and returned so the caller records it.
   */
  async seedAtCreation(ontologyId: string, userId: string): Promise<CreationSeedResult> {
    try {
      const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
      if (!this.hasDatasets(layer.ontology.semanticModel)) {
        return { status: 'skipped', conceptCount: 0, reason: 'no_datasets' };
      }
      if (layer.model !== null || layer.concepts.length > 0) {
        return { status: 'skipped', conceptCount: layer.concepts.length, reason: 'exists' };
      }
      const outcome = await this.seedOntology(ontologyId, 'initial', userId);
      return { status: 'seeded', conceptCount: outcome.added.length };
    } catch (error) {
      this.logger.error(`Business seed of new ontology ${ontologyId} failed; the ontology is kept: ${message(error)}`);
      return { status: 'failed', conceptCount: 0, reason: message(error).slice(0, 500) };
    }
  }

  /**
   * After a rebuild: re-validate every stored mapping against the new
   * semantic model, report concepts whose mapped dataset (or field) is gone,
   * and refresh the projection. Writes no concept. Never throws.
   */
  async afterRebuild(ontologyId: string): Promise<RebuildBusinessReport> {
    let report: RebuildBusinessReport;
    try {
      const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
      report = {
        checked: true,
        concepts: layer.concepts.length,
        mappings: layer.mappings.length,
        gaps: findMappingGaps(layer.mappings, layer.ontology.semanticModel),
      };
    } catch (error) {
      this.logger.error(`Business re-validation after rebuild of ontology ${ontologyId} failed: ${message(error)}`);
      return { checked: false, concepts: 0, mappings: 0, gaps: [], reason: message(error).slice(0, 500) };
    }
    if (report.concepts > 0) {
      try {
        await this.projection.refresh(ontologyId);
      } catch (error) {
        this.logger.error(`Business projection refresh after rebuild of ontology ${ontologyId} failed: ${message(error)}`);
      }
    }
    if (report.gaps.length > 0) {
      this.logger.warn(
        `Rebuild of ontology ${ontologyId}: ${report.gaps.length} concept mapping(s) reference datasets or fields the semantic model no longer has`,
      );
    }
    return report;
  }

  /**
   * One-off backfill: seed every ready ontology that has no business model.
   * Used by scripts/backfill-business-seed.mjs. Seeded concepts carry no user.
   */
  async backfill(options: { dryRun?: boolean } = {}): Promise<BackfillResult> {
    const ontologies = await this.prisma.ontology.findMany({
      where: { status: 'ready', businessModel: null },
      select: { id: true, name: true },
      orderBy: { createdAt: 'asc' },
    });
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
