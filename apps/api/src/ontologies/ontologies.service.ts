import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Optional,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { NeoOntologyService } from './neo-ontology.service';
import { JoinPathResolverService } from './join-paths/join-path-resolver.service';
import { announceRebuild } from './ontology-events';
import { GroundingService } from './grounding/grounding.service';
import { ValueIndexService } from './value-index/value-index.service';
import { VerifiedQueriesService } from './verified-queries/verified-queries.service';
import type { VerifiedQueryRevalidation } from './verified-queries/verified-query.types';
import {
  BusinessSeedService,
  type CreationSeedResult,
  type RebuildBusinessReport,
} from './business/business-seed.service';
import { CreateOntologyDto } from './dto/create-ontology.dto';
import { OntologyQueryDto } from './dto/ontology-query.dto';
import { UpdateOntologyDto } from './dto/update-ontology.dto';
import { exportGraphToTurtle } from './utils/rdf-exporter.util';
import { hashSemanticModel } from '../semantic-models/utils/semantic-model-hash';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../semantic-models/sources/source-rows';
import { BusinessProjectionService } from './business/business-projection.service';
import { buildErrorCode, errorClass, type BuildErrorCode } from './build/build-error-code';
import { toBuildView, type BuildKind, type BuildStepKey } from './build/build-steps';
import type { EmbeddingOutcome } from './build/embedding-outcome';
import { OntologyBuildRecorder, type BuildSnapshot } from './build/ontology-build-recorder';
import { OntologyBuildService } from './build/ontology-build.service';

/** Error message of an ontology whose creation was cut short by an API restart (#535). */
export const CREATION_INTERRUPTED_MESSAGE =
  'Creation was interrupted by an API restart. Delete this ontology and create it again.';

/** Body code of the 409 that refuses to delete an ontology whose graph is being built (#535). */
export const ONTOLOGY_BUILDING = 'ONTOLOGY_BUILDING';

/** Message of that 409. */
export const ONTOLOGY_BUILDING_MESSAGE =
  'The ontology is still being built. Wait until it is ready or failed, then delete it.';

/**
 * What the list, get and availability routes load with an ontology: its
 * semantic model's name and status, the benchmark suite install that owns
 * it (BM.29, #300), as its gold ontology or its generated variant, and its
 * latest build (OB.4, #694).
 */
const ONTOLOGY_VIEW_INCLUDE = {
  semanticModel: { select: { name: true, status: true } },
  benchmarkSuiteInstalls: { select: { suiteKey: true }, take: 1 },
  benchmarkGeneratedInstalls: { select: { suiteKey: true }, take: 1 },
  build: { select: { kind: true, status: true, steps: true, report: true, startedAt: true, finishedAt: true } },
} as const;

/**
 * The key of the benchmark suite that owns the ontology (its gold ontology or
 * its generated variant), null when none does; undefined when the install
 * relations were not loaded, so the field is left out rather than reported wrong.
 */
export function benchmarkSuiteKeyOf(ontology: {
  benchmarkSuiteInstalls?: { suiteKey: string }[];
  benchmarkGeneratedInstalls?: { suiteKey: string }[];
}): string | null | undefined {
  if (!ontology.benchmarkSuiteInstalls && !ontology.benchmarkGeneratedInstalls) return undefined;
  return ontology.benchmarkSuiteInstalls?.[0]?.suiteKey ?? ontology.benchmarkGeneratedInstalls?.[0]?.suiteKey ?? null;
}

/** What `load_graph` gave: the counts, or the error that ends the build. */
type GraphLoad = { nodeCount: number; relationshipCount: number } | { error: unknown };

/** What the `seed_concepts` step found or wrote. */
interface ConceptStepResult {
  concepts: number;
  failed?: BuildErrorCode;
  /** The semantic model has no datasets, so there are no concepts to build. */
  skipped?: boolean;
}

/** The outcome of a build in audit meta: keys and codes only. */
function buildAuditFields({ status, steps }: Pick<BuildSnapshot, 'status' | 'steps'>) {
  const step = steps.find((s) => s.state === 'failed');
  return { buildStatus: status, failedStep: step?.key ?? null, failedStepCode: step?.errorCode ?? null };
}

@Injectable()
export class OntologiesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OntologiesService.name);
  /** Ontologies whose creation build is running in this process (#535). */
  private readonly runningBuilds = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly neoOntologyService: NeoOntologyService,
    private readonly joinPathResolver: JoinPathResolverService,
    @Optional() private readonly groundingService?: GroundingService,
    @Optional() private readonly valueIndexService?: ValueIndexService,
    @Optional() private readonly verifiedQueriesService?: VerifiedQueriesService,
    @Optional() private readonly businessSeedService?: BusinessSeedService,
    @Optional() private readonly businessProjection?: BusinessProjectionService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly builds?: OntologyBuildService,
    @Optional() private readonly host?: HttpAdapterHost,
  ) {}

  /**
   * Start-up sweep (#535). A creation build lives in the API process, so an
   * ontology still `creating` when the API starts was cut short by a restart:
   * nothing will finish it. Mark it failed so the person can delete it and
   * create it again. Never throws: a failure here is logged, not fatal.
   *
   * The recorded builds come second (OB.4): how one ended depends on the
   * status its ontology ends with. A maintenance command loads the application
   * without a server and sweeps nothing: the builds it finds may be running in
   * the API beside it.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (this.host && !this.host.httpAdapter) return;
    await this.sweepInterruptedCreations();
    await this.builds?.sweepInterrupted(this.runningBuilds);
  }

  private async sweepInterruptedCreations(): Promise<void> {
    try {
      const rows =
        (await this.prisma.ontology.findMany({
          where: { status: 'creating' },
          select: { id: true },
        })) ?? [];
      const ids = rows.map((row) => row.id).filter((id) => !this.runningBuilds.has(id));
      if (ids.length === 0) return;
      const { count } = await this.prisma.ontology.updateMany({
        where: { id: { in: ids }, status: 'creating' },
        data: { status: 'failed', errorMessage: CREATION_INTERRUPTED_MESSAGE },
      });
      this.logger.warn(
        `Marked ${count} ontologies failed: their creation was interrupted by an API restart (${ids.join(', ')})`,
      );
    } catch (error) {
      this.logger.error(
        `Could not check for interrupted ontology creations at start-up: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * List ontologies with pagination and filtering
   */
  async list(query: OntologyQueryDto) {
    const { page, pageSize, search, status, dataAgentEnabled, sortBy, sortOrder } =
      query;
    const skip = (page - 1) * pageSize;

    // Build where clause
    const where: any = {};

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (status) {
      where.status = status;
    }

    if (dataAgentEnabled !== undefined) {
      where.dataAgentEnabled = dataAgentEnabled;
    }

    // Execute query
    const [items, total] = await Promise.all([
      this.prisma.ontology.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { [sortBy]: sortOrder },
        include: ONTOLOGY_VIEW_INCLUDE,
      }),
      this.prisma.ontology.count({ where }),
    ]);

    return {
      items: items.map((ontology) => this.mapOntology(ontology)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /**
   * Get ontology by ID
   */
  async getById(id: string) {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id },
      include: ONTOLOGY_VIEW_INCLUDE,
    });

    if (!ontology) {
      throw new NotFoundException(`Ontology with ID ${id} not found`);
    }

    return this.mapOntology(ontology);
  }

  /**
   * Create a new ontology from semantic model and wait for the whole build
   * (graph, business seed, audit). Used where the caller needs the finished
   * ontology (benchmark suite installs); the HTTP route uses
   * `createInBackground`.
   */
  async create(dto: CreateOntologyDto, userId: string) {
    const { ontology, model, sources } = await this.createRecord(dto, userId);
    return this.build(ontology, model, sources, userId, await this.startBuild(ontology.id, 'create', userId));
  }

  /**
   * Create the ontology row and build it in the background (#535): on a large
   * semantic model the build outlasts the proxy timeout of a request. Checks
   * the semantic model first (same 404 and 400 as `create`), then answers
   * with the ontology in `creating`; `GET /ontologies/:id` shows `ready` or
   * `failed` when the build ends. The build never rejects unhandled, and a
   * build that throws does not leave the row in `creating`.
   */
  async createInBackground(dto: CreateOntologyDto, userId: string) {
    const { ontology, model, sources } = await this.createRecord(dto, userId);
    const id: string = ontology.id;
    this.runningBuilds.add(id);
    const recorder = await this.startBuild(id, 'create', userId);
    const answer = this.mapOntology({ ...ontology, build: recorder.snapshot() });
    void this.build(ontology, model, sources, userId, recorder)
      .catch(async (error) => {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.error(`Background creation of ontology ${id} failed (${errorClass(error)})`);
        try {
          // Only a row still `creating`: a build that failed after the graph
          // was built (the audit write, say) keeps its `ready` graph.
          await this.prisma.ontology.updateMany({
            where: { id, status: 'creating' },
            data: { status: 'failed', errorMessage: reason },
          });
        } catch (markError) {
          this.logger.error(
            `Could not mark ontology ${id} failed (${errorClass(markError)})`,
          );
        }
      })
      .finally(() => this.runningBuilds.delete(id));
    return answer;
  }

  /** Check the semantic model and create the PG record with status 'creating'. */
  private async createRecord(dto: CreateOntologyDto, userId: string) {
    // Find the semantic model by ID and verify it exists
    const semanticModel = await this.prisma.semanticModel.findUnique({
      where: { id: dto.semanticModelId },
      include: { sources: MODEL_SOURCES_INCLUDE },
    });

    if (!semanticModel) {
      throw new NotFoundException(
        `Semantic model with ID ${dto.semanticModelId} not found`,
      );
    }

    // Verify it has status 'ready'
    if (semanticModel.status !== 'ready') {
      throw new BadRequestException('Semantic model must be in ready status');
    }

    // Verify it has model data
    if (!semanticModel.model) {
      throw new BadRequestException('Semantic model has no data');
    }

    const ontology = await this.prisma.ontology.create({
      data: {
        name: dto.name,
        description: dto.description,
        semanticModelId: dto.semanticModelId,
        createdByUserId: userId,
        status: 'creating',
      },
      include: {
        semanticModel: {
          select: {
            name: true,
            status: true,
          },
        },
      },
    });

    return { ontology, model: semanticModel.model, sources: toModelSources(semanticModel.sources) };
  }

  /**
   * Build a `creating` ontology: the five steps, then `ready` (with counts and
   * the model hash) or `failed` together with the end of the recorded build,
   * the audit event and the value index schedule.
   */
  private async build(
    created: any,
    model: any,
    sources: readonly ModelSource[],
    userId: string,
    recorder: OntologyBuildRecorder,
  ) {
    const id: string = created.id;
    let businessSeed: CreationSeedResult | undefined;
    const load = await this.runSteps(recorder, id, model, {
      sources,
      seedConcepts: async (seeder) => {
        businessSeed = await seeder.seedAtCreation(id, userId, { project: false });
        return {
          concepts: businessSeed.conceptCount,
          failed: businessSeed.status === 'failed' ? (businessSeed.errorCode ?? 'internal') : undefined,
          skipped: businessSeed.reason === 'no_datasets',
        };
      },
    });
    const ontology = await this.endBuild(recorder, id, model, load);
    if (ontology.status === 'ready') this.logger.log(`Ontology ${ontology.name} created by user ${userId}`);

    // Create audit event
    await this.createAuditEvent(
      userId,
      'ontology.created',
      'ontology',
      id,
      {
        name: ontology.name,
        semanticModelId: ontology.semanticModelId,
        status: ontology.status,
        ...buildAuditFields(ontology.build),
        ...(businessSeed
          ? { businessSeed: businessSeed.status, businessSeedConcepts: businessSeed.conceptCount }
          : {}),
      },
    );

    // Value index (DA2.14): built in the background, never fails the ontology
    if (ontology.status === 'ready') void this.valueIndexService?.scheduleRefresh(id);

    return businessSeed
      ? { ...this.mapOntology(ontology), businessSeed }
      : this.mapOntology(ontology);
  }

  /** Starts the record of a build. Never throws. */
  private async startBuild(id: string, kind: BuildKind, userId: string): Promise<OntologyBuildRecorder> {
    return this.builds ? this.builds.start(id, kind, userId) : OntologyBuildRecorder.unrecorded(id, kind);
  }

  /**
   * The five steps of a build (epic #690, D2), each recorded with its real
   * counts and how it ended. Never throws. A failed `load_graph` ends the
   * build; a failed `embed_graph` does not stop the next steps; after a failed
   * `seed_concepts` or `project_concepts` the later ones stay `waiting`.
   * Returns the counts of the graph, or the error that stopped its load.
   */
  private async runSteps(
    recorder: OntologyBuildRecorder,
    id: string,
    model: any,
    options: {
      sources: readonly ModelSource[];
      replaceGraph?: boolean;
      seedConcepts: (seeder: BusinessSeedService) => Promise<ConceptStepResult>;
    },
  ): Promise<GraphLoad> {
    const failed = async (key: BuildStepKey, error: unknown) => {
      const code = buildErrorCode(error, key);
      // The kind of error only: its message can hold content of the model.
      this.logger.error(`Build of ontology ${id}: step ${key} failed (${code}, ${errorClass(error)})`);
      await recorder.stepEnded(key, 'failed', code);
    };

    let load: GraphLoad;
    await recorder.stepStarted('load_graph', 0);
    try {
      if (options.replaceGraph) await this.neoOntologyService.deleteGraph(id);
      load = await this.neoOntologyService.loadGraph(id, model, {
        sources: options.sources,
        onProgress: (done, total) => recorder.advance('load_graph', done, total),
      });
    } catch (error) {
      await failed('load_graph', error);
      return { error };
    }
    await recorder.stepEnded('load_graph', 'done');

    await recorder.stepStarted('embed_graph', 0);
    try {
      const outcome = await this.neoOntologyService.embedGraph(id, model, {
        onProgress: (done, total) => recorder.advance('embed_graph', done, total),
      });
      await this.endEmbedding(recorder, 'embed_graph', outcome);
    } catch (error) {
      await failed('embed_graph', error);
    }

    const seeder = this.businessSeedService;
    const projection = this.businessProjection;
    if (!seeder || !projection) return load;

    await recorder.stepStarted('seed_concepts', 0);
    try {
      const { concepts, failed: code, skipped } = await options.seedConcepts(seeder);
      if (skipped) {
        for (const key of ['seed_concepts', 'project_concepts', 'embed_concepts'] as const) {
          await recorder.skip(key, 'no_datasets');
        }
        return load;
      }
      if (code) {
        await recorder.stepEnded('seed_concepts', 'failed', code);
        return load;
      }
      recorder.advance('seed_concepts', concepts, concepts);
      await recorder.stepEnded('seed_concepts', 'done');
      await recorder.stepStarted('project_concepts', concepts);
    } catch (error) {
      await failed('seed_concepts', error);
      return load;
    }

    let projected = false;
    try {
      const result = await projection.refresh(id, undefined, {
        onProjectProgress: (done) => recorder.advance('project_concepts', done),
        onProjected: () => {
          projected = true;
          void recorder.stepEnded('project_concepts', 'done');
          void recorder.stepStarted('embed_concepts', 0);
        },
        onEmbedProgress: (done, total) => recorder.advance('embed_concepts', done, total),
      });
      // Null: the ontology is gone, which its `creating` status prevents.
      if (!result) throw new Error('the ontology does not exist');
      await this.endEmbedding(recorder, 'embed_concepts', result.embedding);
    } catch (error) {
      await failed(projected ? 'embed_concepts' : 'project_concepts', error);
    }
    return load;
  }

  /** A text without a vector is a failed step: search by meaning would miss it silently. */
  private async endEmbedding(
    recorder: OntologyBuildRecorder,
    key: 'embed_graph' | 'embed_concepts',
    outcome: EmbeddingOutcome,
  ): Promise<void> {
    if (outcome.noProvider) await recorder.skip(key, 'no_embedding_provider');
    else if (outcome.failed > 0) await recorder.stepEnded(key, 'failed', outcome.errorCode ?? 'embedding_failed');
    else await recorder.stepEnded(key, 'done');
  }

  /**
   * Ends the build: the ontology becomes `ready` or `failed` in the same
   * transaction as the build row. The API reads the ontology, then its build:
   * it can answer `creating` with an ended build for one moment, but never
   * `ready` with this build still running. When only the build row cannot be
   * written, the status is written alone. The
   * model hash marks what the graph was built from ("ontology out of date"
   * when the model changes, BM.6). Returns the ontology with its build.
   */
  private async endBuild(recorder: OntologyBuildRecorder, id: string, model: any, load: GraphLoad): Promise<any> {
    const data =
      'error' in load
        ? { status: 'failed' as const, errorMessage: load.error instanceof Error ? load.error.message : 'Unknown error' }
        : {
            status: 'ready' as const,
            nodeCount: load.nodeCount,
            relationshipCount: load.relationshipCount,
            errorMessage: null,
            sourceModelHash: hashSemanticModel(model),
          };
    const update = () =>
      this.prisma.ontology.update({
        where: { id },
        data,
        include: { semanticModel: { select: { name: true, status: true } } },
      });
    // `finish` makes it `partial` when a step failed or never ran.
    const ontology = (await recorder.finish(data.status === 'ready' ? 'completed' : 'failed', undefined, update)) ?? (await update());
    return { ...ontology, build: recorder.snapshot() };
  }

  /**
   * Switch the ontology on or off for the Data Agent ("Available in the Data
   * Agent", BM.2). Off keeps it out of new chats, new messages and MCP; the
   * ontology pages, graph, rebuild, value index and verified queries are not
   * affected. Audited as `ontology.data_agent_availability_changed` with the
   * new value.
   */
  async update(id: string, dto: UpdateOntologyDto, userId: string) {
    const existing = await this.prisma.ontology.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException(`Ontology with ID ${id} not found`);
    }

    const ontology = await this.prisma.ontology.update({
      where: { id },
      data: { dataAgentEnabled: dto.dataAgentEnabled },
      include: ONTOLOGY_VIEW_INCLUDE,
    });

    await this.createAuditEvent(
      userId,
      'ontology.data_agent_availability_changed',
      'ontology',
      id,
      { dataAgentEnabled: dto.dataAgentEnabled },
    );

    this.logger.log(
      `Ontology ${id} dataAgentEnabled=${dto.dataAgentEnabled} set by user ${userId}`,
    );

    return this.mapOntology(ontology);
  }

  /**
   * Delete ontology (from both PostgreSQL and Neo4j).
   *
   * Refused with 409 `ONTOLOGY_BUILDING` while the status is `creating`
   * (a create or a rebuild in progress): the build keeps writing nodes after
   * `deleteGraph`, which would leave them behind with no ontology (#535). An
   * ontology left `creating` by a restart is marked `failed` at start-up, so
   * it never stays undeletable.
   */
  async delete(id: string, userId: string) {
    // Verify ontology exists
    const ontology = await this.prisma.ontology.findUnique({
      where: { id },
    });

    if (!ontology) {
      throw new NotFoundException(`Ontology with ID ${id} not found`);
    }

    if (ontology.status === 'creating') {
      throw new ConflictException({
        code: ONTOLOGY_BUILDING,
        message: ONTOLOGY_BUILDING_MESSAGE,
      });
    }

    // Try to delete from Neo4j (log warning if it fails, but still delete PG record)
    try {
      await this.neoOntologyService.deleteGraph(id);
    } catch (error) {
      this.logger.warn(
        `Failed to delete Neo4j graph for ontology ${id}, continuing with PG deletion`,
        error,
      );
    }

    // The business projection is kept by deleteGraph; drop it too (BO.6).
    try {
      await this.businessProjection?.removeAll(id);
    } catch (error) {
      this.logger.warn(`Failed to delete the business projection of ontology ${id}, continuing with PG deletion`, error);
    }

    // The graph is gone: drop the cached join topology
    this.joinPathResolver.invalidate(id);
    this.groundingService?.invalidate(id);

    // Delete PG record
    await this.prisma.ontology.delete({
      where: { id },
    });

    // Create audit event
    await this.createAuditEvent(userId, 'ontology.deleted', 'ontology', id, {
      name: ontology.name,
    });

    this.logger.log(`Ontology ${ontology.name} deleted by user ${userId}`);
  }

  /**
   * Rebuild an ontology's graph from its linked semantic model.
   *
   * Sets status `creating` and runs the five steps of a build: replaces the
   * Neo4j graph (version 2: metrics, model context, keys, synonyms), embeds it,
   * checks the business concepts, projects and embeds them. Then sets `ready`
   * with fresh counts, or `failed` with the error when the graph could not be
   * loaded. The ontology id
   * is kept, so its chats and preferences are kept. Audited as
   * `ontology.rebuilt`.
   *
   * The business layer (BO.5) is never deleted or changed: its mappings are
   * re-validated against the new semantic model, concepts whose mapped
   * dataset or field disappeared are reported in `business.gaps`, and the
   * projection is refreshed.
   */
  async rebuild(id: string, userId: string) {
    const existing = await this.prisma.ontology.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new NotFoundException(`Ontology with ID ${id} not found`);
    }

    const semanticModel = await this.prisma.semanticModel.findUnique({
      where: { id: existing.semanticModelId },
      include: { sources: MODEL_SOURCES_INCLUDE },
    });

    if (!semanticModel) {
      throw new BadRequestException('The linked semantic model no longer exists');
    }
    if (semanticModel.status !== 'ready') {
      throw new BadRequestException('Semantic model must be in ready status');
    }
    if (!semanticModel.model) {
      throw new BadRequestException('Semantic model has no data');
    }

    // Claim the ontology atomically: a graph that is already being built
    // (create or another rebuild) is not touched.
    const claimed = await this.prisma.ontology.updateMany({
      where: { id, status: { not: 'creating' } },
      data: { status: 'creating', errorMessage: null },
    });

    if (claimed.count === 0) {
      throw new ConflictException('Ontology graph is already being built');
    }

    const recorder = await this.startBuild(id, 'rebuild', userId);
    let business: RebuildBusinessReport | undefined;
    const load = await this.runSteps(recorder, id, semanticModel.model, {
      sources: toModelSources(semanticModel.sources),
      replaceGraph: true,
      seedConcepts: async (seeder) => {
        business = await seeder.afterRebuild(id, { project: false });
        return { concepts: business.concepts, failed: business.checked ? undefined : (business.errorCode ?? 'internal') };
      },
    });
    const ontology = await this.endBuild(recorder, id, semanticModel.model, load);
    if (ontology.status === 'ready') this.logger.log(`Ontology ${existing.name} rebuilt by user ${userId}`);

    // The cached join topology is stale whether the rebuild worked or not
    this.joinPathResolver.invalidate(id);
    this.groundingService?.invalidate(id);

    // Verified queries written against the old graph may no longer run:
    // re-validate the active ones by dry run and disable the broken ones (DA2.15)
    let verifiedQueries: VerifiedQueryRevalidation | undefined;
    if (ontology.status === 'ready' && this.verifiedQueriesService) {
      verifiedQueries = await this.verifiedQueriesService.revalidateForOntology(id, userId);
    }

    await this.createAuditEvent(userId, 'ontology.rebuilt', 'ontology', id, {
      name: existing.name,
      semanticModelId: existing.semanticModelId,
      status: ontology.status,
      ...buildAuditFields(ontology.build),
      dataAgentEnabled: ontology.dataAgentEnabled,
      ...this.benchmarkSuiteField(ontology),
      nodeCount: ontology.nodeCount,
      relationshipCount: ontology.relationshipCount,
      ...(verifiedQueries
        ? {
            verifiedQueriesChecked: verifiedQueries.checked,
            verifiedQueriesDisabled: verifiedQueries.disabled.map((d) => d.id),
            ...(verifiedQueries.notChecked ? { verifiedQueriesNotChecked: verifiedQueries.notChecked.map((q) => q.id) } : {}),
          }
        : {}),
      ...(business?.checked
        ? {
            businessConcepts: business.concepts,
            businessConceptsWithGaps: business.gaps.map((g) => g.concept),
          }
        : {}),
    });

    // Value index (DA2.14): rebuilt in the background, never fails the ontology
    if (ontology.status === 'ready') {
      void this.valueIndexService?.scheduleRefresh(id);
      announceRebuild(this.events, id, userId);
    }

    return {
      ...this.mapOntology(ontology),
      ...(verifiedQueries ? { verifiedQueries } : {}),
      ...(business ? { business } : {}),
    };
  }

  /**
   * Get graph representation for visualization
   */
  async getGraph(id: string) {
    // Verify ontology exists
    const ontology = await this.prisma.ontology.findUnique({
      where: { id },
    });

    if (!ontology) {
      throw new NotFoundException(`Ontology with ID ${id} not found`);
    }

    // Verify status is 'ready'
    if (ontology.status !== 'ready') {
      throw new BadRequestException('Ontology graph is not ready');
    }

    // Get graph from Neo4j
    return this.neoOntologyService.getGraph(id);
  }

  /**
   * Export ontology as RDF Turtle format
   */
  async exportRdf(id: string): Promise<{ rdf: string; name: string }> {
    const ontology = await this.getById(id);

    if (ontology.status !== 'ready') {
      throw new BadRequestException('Ontology must be in ready status to export');
    }

    const graph = await this.neoOntologyService.getGraph(id);
    const rdf = exportGraphToTurtle(ontology, graph);

    return { rdf, name: ontology.name };
  }

  /**
   * Map Prisma ontology to API response
   */
  /** `benchmarkSuiteKey` (BM.29), only when the install relations were loaded. */
  private benchmarkSuiteField(ontology: any): { benchmarkSuiteKey?: string | null } {
    const key = benchmarkSuiteKeyOf(ontology);
    return key === undefined ? {} : { benchmarkSuiteKey: key };
  }

  private mapOntology(ontology: any) {
    return {
      id: ontology.id,
      name: ontology.name,
      description: ontology.description,
      semanticModelId: ontology.semanticModelId,
      semanticModel: ontology.semanticModel
        ? {
            name: ontology.semanticModel.name,
            status: ontology.semanticModel.status,
          }
        : null,
      status: ontology.status,
      dataAgentEnabled: ontology.dataAgentEnabled,
      ...this.benchmarkSuiteField(ontology),
      nodeCount: ontology.nodeCount,
      relationshipCount: ontology.relationshipCount,
      errorMessage: ontology.errorMessage,
      build: toBuildView(ontology.build),
      createdByUserId: ontology.createdByUserId,
      createdAt: ontology.createdAt,
      updatedAt: ontology.updatedAt,
    };
  }

  /**
   * Create audit event
   */
  private async createAuditEvent(
    actorUserId: string,
    action: string,
    targetType: string,
    targetId: string,
    meta: Record<string, unknown>,
  ) {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId,
        action,
        targetType,
        targetId,
        meta: meta as any,
      },
    });
  }
}
