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
} from './business/business-seed.service';
import { CreateOntologyDto } from './dto/create-ontology.dto';
import { OntologyQueryDto } from './dto/ontology-query.dto';
import { UpdateOntologyDto } from './dto/update-ontology.dto';
import { exportGraphToTurtle } from './utils/rdf-exporter.util';
import { hashSemanticModel } from '../semantic-models/utils/semantic-model-hash';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../semantic-models/sources/source-rows';
import { BusinessProjectionService } from './business/business-projection.service';
import { buildErrorCode, errorClass, type BuildErrorCode } from './build/build-error-code';
import { toBuildView, type BuildReport, type BuildStepKey } from './build/build-steps';
import type { EmbeddingOutcome } from './build/embedding-outcome';
import { OntologyBuildRecorder, type BuildSnapshot } from './build/ontology-build-recorder';
import {
  ONTOLOGY_BUILDING,
  ONTOLOGY_BUILDING_MESSAGE,
  OntologyBuildService,
  type BuildClaim,
} from './build/ontology-build.service';

/** Error message of an ontology whose build was cut short by an API restart (#535, #696). */
export const CREATION_INTERRUPTED_MESSAGE = 'The build was interrupted by an API restart. Try the build again.';

/** Error message of an ontology whose deletion failed after its graph was removed. */
const DELETION_FAILED_MESSAGE = 'The deletion did not finish. Delete this ontology again.';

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

/** What a graph is built from: the document of the semantic model and its connections. */
interface ModelToBuild {
  model: unknown;
  sources: readonly ModelSource[];
}

/** A claimed rebuild or retry, ready to run. */
interface BuildJob extends BuildClaim, ModelToBuild {
  ontology: { id: string; name: string; semanticModelId: string };
  userId: string;
}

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
  /** Ontologies whose background build is running in this process (#535). */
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
   * nothing will finish it. Mark it failed so the person can try the build
   * again or delete the ontology. Never throws: a failure here is logged, not fatal.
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
        `Marked ${count} ontologies failed: their build was interrupted by an API restart (${ids.join(', ')})`,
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
    return this.build(ontology, model, sources, userId, await this.startBuild(ontology.id, userId));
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
    const recorder = await this.startBuild(id, userId);
    return this.inBackground(ontology, recorder, () => this.build(ontology, model, sources, userId, recorder));
  }

  /**
   * Runs a build without waiting for it, and answers with the ontology and the
   * build as they are now. The build never rejects unhandled, and one that
   * throws leaves neither the row `creating` nor its record running.
   */
  private inBackground(ontology: any, recorder: OntologyBuildRecorder, work: () => Promise<unknown>) {
    const id: string = ontology.id;
    this.runningBuilds.add(id);
    const answer = this.mapOntology({ ...ontology, build: recorder.snapshot() });
    void work()
      .catch(async (error) => {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.error(`Background build of ontology ${id} failed (${errorClass(error)})`);
        try {
          // Only a row still `creating`: a build that failed after the graph
          // was built (the audit write, say) keeps its `ready` graph.
          const { count } = await this.prisma.ontology.updateMany({
            where: { id, status: 'creating' },
            data: { status: 'failed', errorMessage: reason },
          });
          // Does nothing when the build has ended.
          await recorder.finish(count > 0 ? 'failed' : 'partial');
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
    const { model, sources } = await this.modelToBuild(dto.semanticModelId, () =>
      new NotFoundException(`Semantic model with ID ${dto.semanticModelId} not found`),
    );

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

    return { ontology, model, sources };
  }

  /** The document of a semantic model a graph can be built from, and its connections: 400 unless it is `ready` and has one. */
  private async modelToBuild(semanticModelId: string, missing: () => Error): Promise<ModelToBuild> {
    const semanticModel = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      include: { sources: MODEL_SOURCES_INCLUDE },
    });
    if (!semanticModel) throw missing();
    if (semanticModel.status !== 'ready') throw new BadRequestException('Semantic model must be in ready status');
    if (!semanticModel.model) throw new BadRequestException('Semantic model has no data');
    return { model: semanticModel.model, sources: toModelSources(semanticModel.sources) };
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
    const load = await this.loadGraph(recorder, id, model, { sources });
    if (!('error' in load)) {
      await this.runLaterSteps(recorder, id, model, {
        seedConcepts: async (seeder) => {
          businessSeed = await seeder.seedAtCreation(id, userId, { project: false });
          return {
            concepts: businessSeed.conceptCount,
            failed: businessSeed.status === 'failed' ? (businessSeed.errorCode ?? 'internal') : undefined,
            skipped: businessSeed.reason === 'no_datasets',
          };
        },
      });
    }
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

  /** Starts the record of a creation. Never throws. */
  private async startBuild(id: string, userId: string): Promise<OntologyBuildRecorder> {
    return this.builds ? this.builds.start(id, userId) : OntologyBuildRecorder.unrecorded(id, 'create');
  }

  /** Records and logs a step that failed: its code and the kind of error only, because a message can hold content of the model. */
  private async stepFailed(recorder: OntologyBuildRecorder, id: string, key: BuildStepKey, error: unknown): Promise<void> {
    const code = buildErrorCode(error, key);
    this.logger.error(`Build of ontology ${id}: step ${key} failed (${code}, ${errorClass(error)})`);
    await recorder.stepEnded(key, 'failed', code);
  }

  /** The first of the five steps of a build (epic #690, D2). Never throws: returns the counts, or the error that ends the build. */
  private async loadGraph(
    recorder: OntologyBuildRecorder,
    id: string,
    model: any,
    options: { sources: readonly ModelSource[]; replaceGraph?: boolean },
  ): Promise<GraphLoad> {
    await recorder.stepStarted('load_graph', 0);
    try {
      if (options.replaceGraph) await this.neoOntologyService.deleteGraph(id);
      const load = await this.neoOntologyService.loadGraph(id, model, {
        sources: options.sources,
        onProgress: (done, total) => recorder.advance('load_graph', done, total),
      });
      await recorder.stepEnded('load_graph', 'done');
      return load;
    } catch (error) {
      await this.stepFailed(recorder, id, 'load_graph', error);
      return { error };
    }
  }

  /**
   * The other four steps, each recorded with its real counts and how it ended;
   * one that is done already does not run again. Never throws. A failed
   * `embed_graph` does not stop the next steps; after a failed `seed_concepts`
   * or `project_concepts` the later ones stay `waiting`.
   */
  private async runLaterSteps(
    recorder: OntologyBuildRecorder,
    id: string,
    model: any,
    options: { onlyMissing?: boolean; seedConcepts: (seeder: BusinessSeedService) => Promise<ConceptStepResult> },
  ): Promise<void> {
    const failed = (key: BuildStepKey, error: unknown) => this.stepFailed(recorder, id, key, error);

    if (recorder.isOpen('embed_graph')) {
      await recorder.stepStarted('embed_graph', 0);
      try {
        const outcome = await this.neoOntologyService.embedGraph(id, model, {
          onProgress: (done, total) => recorder.advance('embed_graph', done, total),
          ...(options.onlyMissing ? { onlyMissing: true } : {}),
        });
        await this.endEmbedding(recorder, 'embed_graph', outcome);
      } catch (error) {
        await failed('embed_graph', error);
      }
    }

    const seeder = this.businessSeedService;
    const projection = this.businessProjection;
    if (!seeder || !projection || !recorder.isOpen('embed_concepts')) return;

    if (recorder.isOpen('seed_concepts')) {
      await recorder.stepStarted('seed_concepts', 0);
      try {
        const { concepts, failed: code, skipped } = await options.seedConcepts(seeder);
        if (skipped) {
          for (const key of ['seed_concepts', 'project_concepts', 'embed_concepts'] as const) {
            await recorder.skip(key, 'no_datasets');
          }
          return;
        }
        if (code) {
          await recorder.stepEnded('seed_concepts', 'failed', code);
          return;
        }
        recorder.advance('seed_concepts', concepts, concepts);
        await recorder.stepEnded('seed_concepts', 'done');
        await recorder.stepStarted('project_concepts', concepts);
      } catch (error) {
        await failed('seed_concepts', error);
        return;
      }
    }

    // The projection writes the graph and then its vectors: a retry of the last
    // step alone projects again, which also covers a projection left stale.
    let projected = !recorder.isOpen('project_concepts');
    await recorder.stepStarted(projected ? 'embed_concepts' : 'project_concepts', 0);
    try {
      const result = await projection.refresh(id, undefined, {
        onProjectProgress: (done, total) => recorder.advance('project_concepts', done, total),
        onProjected: () => {
          projected = true;
          void recorder.stepEnded('project_concepts', 'done');
          void recorder.stepStarted('embed_concepts', 0);
        },
        onEmbedProgress: (done, total) => recorder.advance('embed_concepts', done, total),
      });
      // Null: the ontology is gone, which the claim of the build prevents.
      if (!result) throw new Error('the ontology does not exist');
      await this.endEmbedding(recorder, 'embed_concepts', result.embedding);
    } catch (error) {
      await failed(projected ? 'embed_concepts' : 'project_concepts', error);
    }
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
  private async endBuild(
    recorder: OntologyBuildRecorder,
    id: string,
    model: any,
    load: GraphLoad,
    report?: BuildReport,
  ): Promise<any> {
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
    const ontology = (await recorder.finish(data.status === 'ready' ? 'completed' : 'failed', report, update)) ?? (await update());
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
   * Refused with 409 `ONTOLOGY_BUILDING` while a create, a rebuild or a retry
   * runs: the build keeps writing nodes after `deleteGraph`, which would leave
   * them behind with no ontology (#535). The deletion claims the ontology as
   * `creating` (#696), so no build starts under it; one that a restart leaves
   * in `creating` is marked `failed` at start-up and can be deleted again.
   */
  async delete(id: string, userId: string) {
    // Verify ontology exists
    const ontology = await this.prisma.ontology.findUnique({
      where: { id },
    });

    if (!ontology) {
      throw new NotFoundException(`Ontology with ID ${id} not found`);
    }

    if (this.builds) await this.builds.claimDeletion(id);
    else if (ontology.status === 'creating') {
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
    try {
      await this.prisma.ontology.delete({
        where: { id },
      });
    } catch (error) {
      await this.prisma.ontology.updateMany({
        where: { id, status: 'creating' },
        data: { status: 'failed', errorMessage: DELETION_FAILED_MESSAGE },
      });
      throw error;
    }

    // Create audit event
    await this.createAuditEvent(userId, 'ontology.deleted', 'ontology', id, {
      name: ontology.name,
    });

    this.logger.log(`Ontology ${ontology.name} deleted by user ${userId}`);
  }

  /**
   * Rebuild an ontology's graph from its linked semantic model and wait for the
   * end (benchmark suite installs); the HTTP route uses `rebuildInBackground`.
   *
   * Sets status `creating` and runs the five steps of a build: replaces the
   * Neo4j graph (version 2: metrics, model context, keys, synonyms), embeds it,
   * checks the business concepts, projects and embeds them. Then sets `ready`
   * with fresh counts, or `failed` with the error when the graph could not be
   * loaded. The ontology id is kept, so its chats and preferences are kept.
   * Audited as `ontology.rebuilt`.
   *
   * The business layer (BO.5) is never deleted or changed: its mappings are
   * re-validated against the new semantic model, concepts whose mapped dataset
   * or field disappeared are named in `build.report`, and the projection is
   * refreshed. An ontology that has no business layer, because its creation
   * failed before that step, gets the one a creation seeds (#696).
   */
  async rebuild(id: string, userId: string) {
    const job = await this.claimBuild(id, userId, 'rebuild');
    return this.mapOntology(await this.runFullBuild(job));
  }

  /** `rebuild` without the wait (#696): the checks and the claim are done, and the ontology comes back `creating`. */
  async rebuildInBackground(id: string, userId: string) {
    const job = await this.claimBuild(id, userId, 'rebuild');
    return this.startJob(job);
  }

  /**
   * Continue the last build from its first failed step, in the background
   * (#696). From `load_graph` it is a full rebuild; from a later step only that
   * step and the later ones that are not done run, and the ontology stays
   * `ready` and usable. Audited as `ontology.build_retried`.
   */
  async retryBuild(id: string, userId: string) {
    const job = await this.claimBuild(id, userId, 'retry');
    return this.startJob(job);
  }

  private startJob(job: BuildJob) {
    const full = job.from === 'load_graph';
    const ontology = { ...job.ontology, status: full ? 'creating' : 'ready', errorMessage: null };
    return this.inBackground(ontology, job.recorder, () => (full ? this.runFullBuild(job) : this.runRetry(job)));
  }

  /** 404 without the ontology, 400 without a semantic model to build from, 409 when the claim is refused. */
  private async claimBuild(id: string, userId: string, kind: 'rebuild' | 'retry'): Promise<BuildJob> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id }, include: ONTOLOGY_VIEW_INCLUDE });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${id} not found`);
    const { model, sources } = await this.modelToBuild(ontology.semanticModelId, () =>
      new BadRequestException('The linked semantic model no longer exists'),
    );
    const claim = await this.claim(id, userId, kind);
    return { ...claim, ontology, model, sources, userId };
  }

  private async claim(id: string, userId: string, kind: 'rebuild' | 'retry'): Promise<BuildClaim> {
    if (this.builds) return kind === 'rebuild' ? this.builds.claimRebuild(id, userId) : this.builds.claimRetry(id, userId);
    // Without the build table the status of the ontology alone decides.
    const { count } = await this.prisma.ontology.updateMany({
      where: { id, status: { not: 'creating' } },
      data: { status: 'creating', errorMessage: null },
    });
    if (count === 0) throw new ConflictException({ code: ONTOLOGY_BUILDING, message: 'Ontology graph is already being built' });
    return { recorder: OntologyBuildRecorder.unrecorded(id, kind), from: 'load_graph' };
  }

  /** All five steps of a rebuild or a retry, and everything that follows a new graph. */
  private async runFullBuild({ recorder, ontology: existing, model, sources, userId }: BuildJob): Promise<any> {
    const { id } = existing;
    const report: BuildReport = {};
    const load = await this.loadGraph(recorder, id, model, { sources, replaceGraph: true });
    if (!('error' in load)) {
      await this.runLaterSteps(recorder, id, model, { seedConcepts: this.checkConcepts(id, userId, report) });

      // Verified queries written against the old graph may no longer run:
      // re-validate the active ones by dry run and disable the broken ones
      // (DA2.15). Before `ready`, so the end of the build carries the result.
      const checked = await this.verifiedQueriesService?.revalidateForOntology(id, userId);
      if (checked) {
        report.verifiedQueries = {
          checked: checked.checked,
          disabled: checked.disabled.map((d) => d.id),
          ...(checked.notChecked ? { notChecked: checked.notChecked.map((q) => q.id) } : {}),
        };
      }
    }
    const ontology = await this.endBuild(recorder, id, model, load, 'error' in load ? undefined : report);
    if (ontology.status === 'ready') this.logger.log(`Ontology ${id} rebuilt by user ${userId}`);

    // The cached join topology is stale whether the rebuild worked or not
    this.joinPathResolver.invalidate(id);
    this.groundingService?.invalidate(id);

    await this.createAuditEvent(userId, 'ontology.rebuilt', 'ontology', id, {
      name: existing.name,
      semanticModelId: existing.semanticModelId,
      status: ontology.status,
      ...buildAuditFields(ontology.build),
      dataAgentEnabled: ontology.dataAgentEnabled,
      ...this.benchmarkSuiteField(ontology),
      nodeCount: ontology.nodeCount,
      relationshipCount: ontology.relationshipCount,
      ...(report.verifiedQueries
        ? {
            verifiedQueriesChecked: report.verifiedQueries.checked,
            verifiedQueriesDisabled: report.verifiedQueries.disabled,
            ...(report.verifiedQueries.notChecked ? { verifiedQueriesNotChecked: report.verifiedQueries.notChecked } : {}),
          }
        : {}),
      ...(report.concepts
        ? { businessConcepts: report.concepts.checked, businessConceptsWithGaps: report.concepts.gaps }
        : {}),
    });
    if (ontology.build.kind === 'retry') await this.auditRetry(id, userId, 'load_graph', ontology.build);

    // Value index (DA2.14): rebuilt in the background, never fails the ontology
    if (ontology.status === 'ready') {
      void this.valueIndexService?.scheduleRefresh(id);
      announceRebuild(this.events, id, userId);
    }
    return ontology;
  }

  /** A retry after `load_graph`: the graph, the counts and the status of the ontology stay as they are. */
  private async runRetry({ recorder, from, ontology: { id }, model, userId }: BuildJob): Promise<void> {
    const report: BuildReport = { ...recorder.snapshot().report };
    await this.runLaterSteps(recorder, id, model, {
      onlyMissing: true,
      seedConcepts: this.checkConcepts(id, userId, report),
    });
    // The grounding catalog knows which nodes have a vector.
    this.groundingService?.invalidate(id);
    await recorder.finish('completed', report.concepts || report.verifiedQueries ? report : undefined);
    await this.auditRetry(id, userId, from, recorder.snapshot());
  }

  /** `seed_concepts` of a rebuild or a retry: checks the stored concepts, or seeds them when there are none. */
  private checkConcepts(id: string, userId: string, report: BuildReport) {
    return async (seeder: BusinessSeedService): Promise<ConceptStepResult> => {
      const { checked, concepts, gaps, errorCode } = await seeder.afterRebuild(id, userId, { project: false });
      if (!checked) return { concepts, failed: errorCode ?? 'internal' };
      report.concepts = { checked: concepts, gaps: gaps.map((g) => g.concept) };
      return { concepts };
    };
  }

  /** Ids, the step the retry started from and how the build ended. */
  private auditRetry(id: string, userId: string, step: BuildStepKey, build: Pick<BuildSnapshot, 'status'>): Promise<void> {
    return this.createAuditEvent(userId, 'ontology.build_retried', 'ontology', id, { step, outcome: build.status });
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
