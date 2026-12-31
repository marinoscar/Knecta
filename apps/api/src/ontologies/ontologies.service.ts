import {
  Inject,
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import type { ManagedTransaction } from 'neo4j-driver';
import type { PersonActor } from '../access/access-actor';
import { itemNotFound } from '../access/access-items';
import { AccessService } from '../access/access.service';
import { JobRunner } from '../common/jobs/job-runner';
import { JOB_STARTER_SELECT, type JobStarter } from '../common/jobs/job-steps';
import { assertAiBudget, startAiUsage, withAiUsageDefault, type AiUsageContext } from '../ai-usage/ai-usage-context';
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
import { isForeignKeyViolation } from '../common/utils/foreign-key-violation';
import { UNPROVEN_RELATIONSHIPS_INCLUDE, heldBackRelationships } from './sources/held-back-relationships';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../semantic-models/sources/source-rows';
import { BusinessProjectionService } from './business/business-projection.service';
import { buildErrorCode, errorClass, type BuildErrorCode } from './build/build-error-code';
import { toBuildView, type BuildReport, type BuildStepKey } from './build/build-steps';
import type { EmbeddingOutcome } from './build/embedding-outcome';
import { bumpGraphVersion } from './graph-version';
import { assertNotDeleting } from './deletion/deletion-guard';
import { assertHasNoSemanticModel, assertHasSemanticModel } from './no-semantic-model';
import { toDeletionView } from './deletion/deletion-steps';
import { OntologyDeletionService } from './deletion/ontology-deletion.service';
import { BuildClaimLostError, OntologyBuildRecorder, type BuildSnapshot } from './build/ontology-build-recorder';
import {
  ONTOLOGY_BUILD,
  ONTOLOGY_BUILDING,
  OntologyBuildService,
  unrecordedJobs,
  type BuildClaim,
} from './build/ontology-build.service';
import { markBuiltVersion } from '../change-history/built-version';
import { assertModelNotDeleting, holdModelUnlessDeleting } from '../semantic-models/deletion/model-deletion-guard';
import { totalPagesOf } from '../common/utils/paging';

/**
 * What the list, get and availability routes load with an ontology: its
 * semantic model's name and status, the benchmark suite install that owns
 * it (BM.29, #300), as its gold ontology or its generated variant, its
 * latest build (OB.4, #694), and its deletion while it is being deleted (#747).
 */
const ONTOLOGY_VIEW_INCLUDE = {
  semanticModel: { select: { name: true, status: true } },
  benchmarkSuiteInstalls: { select: { suiteKey: true }, take: 1 },
  benchmarkGeneratedInstalls: { select: { suiteKey: true }, take: 1 },
  build: {
    select: {
      kind: true,
      status: true,
      steps: true,
      report: true,
      startedAt: true,
      finishedAt: true,
      updatedAt: true,
      startedByUser: JOB_STARTER_SELECT,
    },
  },
  deletion: {
    select: {
      status: true,
      steps: true,
      errorCode: true,
      startedAt: true,
      stoppedAt: true,
      updatedAt: true,
      startedByUser: JOB_STARTER_SELECT,
    },
  },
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
type GraphLoad = { nodeCount: number; relationshipCount: number; heldBackCount?: number } | { error: unknown };

/** What a graph is built from: the document of the semantic model and its connections. */
interface ModelToBuild {
  semanticModelId: string;
  modelName: string;
  model: unknown;
  /** The version of the model that has this document, read with it: a later edit of the model does not change it. */
  modelVersion: number;
  sources: readonly ModelSource[];
  /** Names of the relationships no answer joins on (#1345), read with the document. */
  heldBack: ReadonlySet<string>;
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

/** The embedding calls of a build are those of the person who started it (#990). A build has the id of its ontology. */
const buildUsage = (ontologyId: string, userId: string): AiUsageContext => ({
  userId,
  feature: 'ontology_build',
  sourceType: 'ontology_build',
  sourceId: ontologyId,
});

/** The part of a build's report the loaded graph gives; undefined when no relationship was held back. */
const heldBackReport = (load: GraphLoad): BuildReport | undefined =>
  'error' in load || !load.heldBackCount ? undefined : { relationships: { heldBack: load.heldBackCount } };

/** The outcome of a build in audit meta: keys and codes only. */
function buildAuditFields({ status, steps }: Pick<BuildSnapshot, 'status' | 'steps'>) {
  const step = steps.find((s) => s.state === 'failed');
  return { buildStatus: status, failedStep: step?.key ?? null, failedStepCode: step?.errorCode ?? null };
}

/** An ontology as this service answers it. Its semantic model is named: see `semantic-model-visibility.ts` before a person gets it. */
export type OntologyView = Awaited<ReturnType<OntologiesService['getById']>>;

/** Called inside the transaction that creates an ontology without a semantic model (#1514). */
export type OnOntologyCreated = (tx: Prisma.TransactionClient, ontologyId: string) => Promise<void>;

@Injectable()
export class OntologiesService {
  private readonly logger = new Logger(OntologiesService.name);
  /** Ontologies whose background build is running in this process (#535). Tests wait for it to be empty. */
  private readonly runningBuilds = new Set<string>();
  private readonly jobs: JobRunner;

  // Injected as a property: every service after the first three is optional
  @Inject(AccessService) private readonly access!: AccessService;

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
    @Optional() private readonly deletions?: OntologyDeletionService,
  ) {
    this.jobs = builds?.jobs ?? unrecordedJobs();
  }

  /**
   * List ontologies with pagination and filtering. `reachable`: the ontologies
   * the reader may see, from `AccessService.where`.
   */
  async list(query: OntologyQueryDto, reachable: Prisma.OntologyWhereInput) {
    const { page, pageSize, search, status, dataAgentEnabled, sortBy, sortOrder } =
      query;
    const skip = (page - 1) * pageSize;

    // Build where clause
    const filters: Prisma.OntologyWhereInput = {};

    if (search) {
      filters.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (status) {
      filters.status = status;
    }

    if (dataAgentEnabled !== undefined) {
      filters.dataAgentEnabled = dataAgentEnabled;
    }
    const where: Prisma.OntologyWhereInput = { AND: [filters, reachable] };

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
      totalPages: totalPagesOf(total, pageSize),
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

    // The deletion is read after the row and leaves with it: `deleting` without one is gone (#928)
    if (!ontology || (ontology.status === 'deleting' && !ontology.deletion)) {
      throw itemNotFound('ontology', id);
    }

    return this.mapOntology(ontology);
  }

  /**
   * Create a new ontology from semantic model and wait for the whole build
   * (graph, business seed, audit). Used where the caller needs the finished
   * ontology (benchmark suite installs); the HTTP route uses
   * `createInBackground`. Rejects when the claim of the build is lost.
   */
  async create(dto: CreateOntologyDto & { semanticModelId: string }, person: PersonActor) {
    const { id: userId } = person;
    await this.assertMayUseModel(person, dto.semanticModelId);
    // Part of the job of whoever waits: its build is in nobody's list of jobs (#830)
    const { ontology, toBuild, recorder } = await this.createRecord(dto, person, null);
    return this.whileHeld(recorder, ontology.id, () =>
      withAiUsageDefault(buildUsage(ontology.id, userId), () => this.build(ontology, toBuild, userId, recorder)),
    );
  }

  /**
   * Create the ontology row and build it in the background (#535): on a large
   * semantic model the build outlasts the proxy timeout of a request. Checks
   * the semantic model first (same 404 and 400 as `create`), then answers
   * with the ontology in `creating`; `GET /ontologies/:id` shows `ready` or
   * `failed` when the build ends. The build never rejects unhandled, and a
   * build that throws does not leave the row in `creating`. Without a
   * semantic model there is nothing to build: see `createBusinessOnly`.
   */
  async createInBackground(dto: CreateOntologyDto, person: PersonActor, onCreated?: OnOntologyCreated) {
    const { id: userId } = person;
    const { semanticModelId } = dto;
    if (semanticModelId === undefined) return this.createBusinessOnly(dto, userId, onCreated);
    // Before the budget: a model without access answers as an unknown one, whatever else would refuse
    await this.assertMayUseModel(person, semanticModelId);
    await assertAiBudget({ userId, feature: 'ontology_build' });
    const { ontology, toBuild, recorder } = await this.createRecord({ ...dto, semanticModelId }, person);
    return this.inBackground(ontology, recorder, userId, ontology.build?.startedByUser, () => this.build(ontology, toBuild, userId, recorder));
  }

  /**
   * An ontology of business concepts only (BF.1): `ready` at once, without a
   * build, a graph or a seed. The Data Agent explains its terms and says what has no data yet (BF.5).
   */
  private async createBusinessOnly({ name, description }: CreateOntologyDto, userId: string, onCreated?: OnOntologyCreated) {
    const ontology = await this.insert(
      { name, description, semanticModelId: null, createdByUserId: userId, ownerUserId: userId, status: 'ready', dataAgentEnabled: true },
      ONTOLOGY_VIEW_INCLUDE,
      onCreated,
    );
    await this.createAuditEvent(userId, 'ontology.created', 'ontology', ontology.id, {
      name: ontology.name,
      semanticModelId: null,
      status: ontology.status,
      nodeCount: ontology.nodeCount,
      relationshipCount: ontology.relationshipCount,
    });
    this.logger.log(`Ontology ${ontology.id} created without a semantic model by user ${userId}`);
    return this.mapOntology(ontology);
  }

  /**
   * Runs a build without waiting for it, and answers with the ontology and the
   * build as they are now. The build never rejects unhandled, and one that
   * throws leaves neither the row `creating` nor its record running.
   */
  private inBackground(
    ontology: any,
    recorder: OntologyBuildRecorder,
    userId: string,
    startedByUser: JobStarter | null | undefined,
    work: () => Promise<unknown>,
  ) {
    const id: string = ontology.id;
    this.runningBuilds.add(id);
    const answer = this.mapOntology({ ...ontology, build: { ...recorder.snapshot(), updatedAt: new Date(), startedByUser } });
    const marked = async () => {
      try {
        await work();
      } catch (error) {
        if (error instanceof BuildClaimLostError) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.error(`Background build of ontology ${id} failed (${errorClass(error)})`);
        // Only a row still `creating`: a build that failed after the graph
        // was built (the audit write, say) keeps its `ready` graph.
        // The build may have written part of a graph before it threw
        const failed = await recorder.writeAlone(async (tx) => {
          await bumpGraphVersion(tx, id);
          return tx.ontology.updateMany({ where: { id, status: 'creating' }, data: { status: 'failed', errorMessage: reason } });
        });
        // Does nothing when the build has ended.
        await recorder.finish(failed?.count ? 'failed' : 'partial');
      }
    };
    this.jobs.start(ONTOLOGY_BUILD, recorder, () =>
      startAiUsage({ ...buildUsage(id, userId), checkEachCall: true }, () => this.whileHeld(recorder, id, marked))
        .catch((error) => {
          if (error instanceof BuildClaimLostError) return;
          this.logger.error(`Could not mark ontology ${id} failed (${errorClass(error)})`);
        })
        .finally(() => this.runningBuilds.delete(id)),
    );
    return answer;
  }

  /**
   * Runs a build. One that lost its claim (#772) has stopped by itself and
   * written nothing more: this says so once, and rejects with that error.
   */
  private async whileHeld<T>(recorder: OntologyBuildRecorder, id: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      // Whatever ended it, the graph may have changed; also a last batch of a build that lost its claim
      await bumpGraphVersion(this.prisma, id).catch((e) =>
        this.logger.warn(`Could not raise the graph version of ontology ${id} (${errorClass(e)})`),
      );
      if (error instanceof BuildClaimLostError) {
        this.logger.warn(`Build of ontology ${id} stopped: this process no longer holds it`);
        this.joinPathResolver.invalidate(id);
        this.groundingService?.invalidate(id);
        await this.removeGraphIfGoing(id);
      }
      throw error;
    } finally {
      recorder.close();
    }
  }

  /**
   * The last batch of a build that lost its claim can commit after a deletion
   * found the graph empty: its nodes would then belong to no ontology for
   * ever. So the status is read once that write has settled. A deletion that
   * starts later finds the nodes itself, and a rebuild replaces them. Never throws.
   */
  private async removeGraphIfGoing(id: string): Promise<void> {
    try {
      const ontology = await this.prisma.ontology.findUnique({ where: { id }, select: { status: true } });
      if (ontology && ontology.status !== 'deleting') return;
      await this.neoOntologyService.fence.remove(id);
      await this.neoOntologyService.deleteGraph(id);
    } catch (error) {
      this.logger.warn(`Could not check for, or remove, what a stopped build of ontology ${id} left in the graph (${errorClass(error)})`);
    }
  }

  /** Building on a semantic model needs `use` on it (ACC.6, #1380): 404 without, as for an unknown id. */
  private async assertMayUseModel(person: PersonActor, semanticModelId: string): Promise<void> {
    await this.access.assert(person, 'semantic_model', semanticModelId, 'use');
  }

  /** Check the semantic model, which the caller made sure the person may use, and create the PG record with status 'creating', and its build with it. */
  private async createRecord(dto: CreateOntologyDto & { semanticModelId: string }, person: PersonActor, startedBy: string | null = person.id) {
    const { id: userId } = person;
    const readModel = () =>
      this.modelToBuild(dto.semanticModelId, () =>
        itemNotFound('semantic_model', dto.semanticModelId),
      );
    const toBuild = await readModel();
    const build = this.builds?.creation(startedBy);

    const ontology = await this.insert(
      {
        name: dto.name,
        description: dto.description,
        semanticModelId: dto.semanticModelId,
        createdByUserId: userId,
        ownerUserId: userId,
        status: 'creating',
        ...(build ? { build: { create: build.row } } : {}),
      },
      {
        semanticModel: { select: { name: true, status: true } },
        build: { select: { startedByUser: JOB_STARTER_SELECT } },
      },
    ).catch(async (error: unknown) => {
      // The model was deleted since it was read (#746): 404, not the database's error
      if (isForeignKeyViolation(error)) await readModel();
      throw error;
    });

    const recorder = build?.start(ontology.id) ?? OntologyBuildRecorder.unrecorded(ontology.id, 'create', this.prisma);
    return { ontology, toBuild, recorder };
  }

  private insert<I extends Prisma.OntologyInclude>(data: Prisma.OntologyUncheckedCreateInput, include: I, onCreated?: OnOntologyCreated) {
    return this.prisma.$transaction(async (tx) => {
      // A deletion of the model that starts now waits and then finds the ontology; one that came first stops this
      if (data.semanticModelId) await holdModelUnlessDeleting(tx, data.semanticModelId);
      const created = await tx.ontology.create({ data, include });
      await onCreated?.(tx, created.id);
      return created;
    });
  }

  /** The document of a semantic model a graph can be built from, and its connections: 400 unless it is `ready` and has one. */
  private async modelToBuild(semanticModelId: string, missing: () => Error): Promise<ModelToBuild> {
    const semanticModel = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      include: { sources: MODEL_SOURCES_INCLUDE, elements: UNPROVEN_RELATIONSHIPS_INCLUDE },
    });
    if (!semanticModel) throw missing();
    assertModelNotDeleting(semanticModel);
    if (semanticModel.status !== 'ready') throw new BadRequestException('Semantic model must be in ready status');
    if (!semanticModel.model) throw new BadRequestException('Semantic model has no data');
    return { semanticModelId, modelName: semanticModel.name, model: semanticModel.model, modelVersion: semanticModel.modelVersion, sources: toModelSources(semanticModel.sources), heldBack: heldBackRelationships(semanticModel.elements) };
  }

  /**
   * Build a `creating` ontology: the five steps, then `ready` (with counts and
   * the model hash) or `failed` together with the end of the recorded build,
   * the audit event and the value index schedule.
   */
  private async build(
    created: any,
    toBuild: ModelToBuild,
    userId: string,
    recorder: OntologyBuildRecorder,
  ) {
    const id: string = created.id;
    const { model, sources, heldBack } = toBuild;
    let businessSeed: CreationSeedResult | undefined;
    const load = await this.loadGraph(recorder, id, model, { sources, heldBack });
    if (!('error' in load)) {
      await this.runLaterSteps(recorder, id, model, {
        seedConcepts: async (seeder) => {
          businessSeed = await seeder.seedAtCreation(id, userId, { project: false, confirm: (tx) => recorder.proveIn(tx) });
          return {
            concepts: businessSeed.conceptCount,
            failed: businessSeed.status === 'failed' ? (businessSeed.errorCode ?? 'internal') : undefined,
            skipped: businessSeed.reason === 'no_datasets',
          };
        },
      });
    }
    const ontology = await this.endBuild(recorder, id, toBuild, load, heldBackReport(load));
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

    // Value index (DA2.14): a background job of its own, never fails the ontology
    if (ontology.status === 'ready') await this.valueIndexService?.scheduleRefresh(id);

    return businessSeed
      ? { ...this.mapOntology(ontology), businessSeed }
      : this.mapOntology(ontology);
  }

  /**
   * Records and logs a step that failed: its code and the kind of error only,
   * because a message can hold content of the model. A lost claim is no
   * failure of the step: it is thrown on and ends the build.
   */
  private async stepFailed(recorder: OntologyBuildRecorder, id: string, key: BuildStepKey, error: unknown): Promise<void> {
    if (error instanceof BuildClaimLostError) throw error;
    const code = buildErrorCode(error, key);
    this.logger.error(`Build of ontology ${id}: step ${key} failed (${code}, ${errorClass(error)})`);
    await recorder.stepEnded(key, 'failed', code);
  }

  /**
   * What a build does around its writes to Neo4j (#772). `take` comes before the
   * first one, and before a step reads what it is about to change: from then on
   * no write of an earlier build commits. `hooks` go into everything that writes.
   */
  private graphWrites(recorder: OntologyBuildRecorder, id: string) {
    const { fence } = this.neoOntologyService;
    const { claimToken } = recorder.snapshot();
    const beforeBatch = () => recorder.prove();
    return {
      take: () => fence.take(id, claimToken, beforeBatch),
      hooks: { beforeBatch, inWrite: (tx: Pick<ManagedTransaction, 'run'>) => fence.check(tx, id, claimToken) },
    };
  }

  /** The first of the five steps of a build (epic #690, D2). Throws only for a lost claim: returns the counts, or the error that ends the build. */
  private async loadGraph(
    recorder: OntologyBuildRecorder,
    id: string,
    model: any,
    options: Pick<ModelToBuild, 'sources' | 'heldBack'> & { replaceGraph?: boolean },
  ): Promise<GraphLoad> {
    const { take, hooks } = this.graphWrites(recorder, id);
    await recorder.stepStarted('load_graph', 0);
    try {
      await take();
      if (options.replaceGraph) await this.neoOntologyService.deleteGraph(id, hooks);
      const load = await this.neoOntologyService.loadGraph(id, model, {
        sources: options.sources,
        heldBack: options.heldBack,
        onProgress: (done, total) => recorder.advance('load_graph', done, total),
        ...hooks,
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
   * one that is done already does not run again. Throws only for a lost claim. A failed
   * `embed_graph` does not stop the next steps; after a failed `seed_concepts`
   * or `project_concepts` the later ones stay `waiting`.
   */
  private async runLaterSteps(
    recorder: OntologyBuildRecorder,
    id: string,
    model: any,
    options: { onlyMissing?: boolean; seedConcepts: (seeder: BusinessSeedService) => Promise<ConceptStepResult> },
  ): Promise<void> {
    const { take, hooks } = this.graphWrites(recorder, id);
    const failed = (key: BuildStepKey, error: unknown) => this.stepFailed(recorder, id, key, error);

    if (recorder.isOpen('embed_graph')) {
      await recorder.stepStarted('embed_graph', 0);
      try {
        await take();
        const outcome = await this.neoOntologyService.embedGraph(id, model, {
          onProgress: (done, total) => recorder.advance('embed_graph', done, total),
          ...hooks,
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
      await take();
      const result = await projection.refresh(id, undefined, {
        ...hooks,
        onProjectProgress: (done, total) => recorder.advance('project_concepts', done, total),
        onProjected: () => {
          projected = true;
          // Written in this order. A lost claim shows at the next batch or step
          recorder.stepEnded('project_concepts', 'done').catch(() => undefined);
          recorder.stepStarted('embed_concepts', 0).catch(() => undefined);
        },
        onEmbedProgress: (done, total) => recorder.advance('embed_concepts', done, total),
      });
      // Null: the ontology is being deleted or gone, which only a lost claim allows.
      if (!result) await recorder.prove();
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
   * written, the status is written alone. Either way only while the build is
   * held: rejects with `BuildClaimLostError` otherwise. The
   * model hash marks what the graph was built from ("ontology out of date"
   * when the model changes, BM.6), and the model version names it in the
   * change history (CH.9). Returns the ontology with its build.
   */
  private async endBuild(
    recorder: OntologyBuildRecorder,
    id: string,
    { semanticModelId, model, modelVersion }: ModelToBuild,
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
            sourceModelVersion: modelVersion,
          };
    if (data.status === 'ready' && (await recorder.isHeld())) await this.keepBuiltVersion(id, semanticModelId, modelVersion);
    const update = async (tx: Prisma.TransactionClient) => {
      // With the outcome, successful or not: every server then loads the graph again (SRV.1)
      await bumpGraphVersion(tx, id);
      return tx.ontology.update({
        where: { id },
        data,
        include: { semanticModel: { select: { name: true, status: true } } },
      });
    };
    // `finish` makes it `partial` when a step failed or never ran.
    const ontology = (await recorder.finish(data.status === 'ready' ? 'completed' : 'failed', report, update)) ?? (await recorder.writeAlone(update));
    return { ...ontology, build: recorder.snapshot() };
  }

  /**
   * The version of the model that the graph was built from stays in the change
   * history. Before the ontology is `ready`, in a transaction of its own: a full
   * copy of a large model takes longer than the end of a build may. A failure is
   * logged, and never fails the build.
   */
  private async keepBuiltVersion(id: string, semanticModelId: string, version: number): Promise<void> {
    const problem = await markBuiltVersion(this.prisma, semanticModelId, version).catch(errorClass);
    if (problem) this.logger.warn(`Build of ontology ${id}: version ${version} of semantic model ${semanticModelId} may not be kept in its history (${problem})`);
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
      select: { id: true, status: true },
    });

    if (!existing) {
      throw itemNotFound('ontology', id);
    }
    assertNotDeleting(existing);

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
   * Delete an ontology with its graph, business concepts, chats and everything
   * else that hangs from it, in the background (#747). Answers with the
   * ontology in `deleting` and its `deletion`; it is gone (404) when that ends.
   * 409 `ONTOLOGY_BUILDING` while a build runs, `ONTOLOGY_DELETING` when it is
   * being deleted already. It cannot be stopped or undone.
   */
  async delete(id: string, userId: string) {
    return this.requireDeletions().start(id, userId, () => this.getById(id));
  }

  /** Go on with a deletion that stopped (#748). 404 without one, 409 `DELETION_RUNNING` while it runs. */
  async continueDeletion(id: string, userId: string) {
    return this.requireDeletions().continue(id, userId, () => this.getById(id));
  }

  /** `delete`, awaited to its end (benchmark suites, maintenance scripts). Throws when the deletion stops. */
  async deleteAndWait(id: string, userId: string): Promise<void> {
    await this.requireDeletions().deleteAndWait(id, userId);
  }

  private requireDeletions(): OntologyDeletionService {
    if (!this.deletions) throw new Error('OntologiesService was built without OntologyDeletionService');
    return this.deletions;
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
    // As in `create`: the person started the job this is part of
    const job = await this.claimBuild(id, userId, 'rebuild', null);
    return this.mapOntology(await this.whileHeld(job.recorder, id, () => withAiUsageDefault(buildUsage(id, userId), () => this.runFullBuild(job))));
  }

  /** `rebuild` without the wait (#696): the checks and the claim are done, and the ontology comes back `creating`. */
  async rebuildInBackground(id: string, userId: string) {
    await assertAiBudget(buildUsage(id, userId));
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
    await assertAiBudget(buildUsage(id, userId));
    const job = await this.claimBuild(id, userId, 'retry');
    return this.startJob(job);
  }

  /**
   * Connect a semantic model to an ontology that has business concepts only
   * (BF.9, #1236), and build its graph in the background as a rebuild does. One
   * transaction sets the model, starts the build and records who did it in
   * change history; the build then changes no concept, and one that fails is
   * retried with `retryBuild`. The model stays: it cannot be changed or taken
   * away. The ontology stays as available in the Data Agent as it was.
   */
  async connectSemanticModel(id: string, requestedModelId: string, person: PersonActor) {
    const { id: userId } = person;
    // As the database writes it: the change history keeps this id as text
    const semanticModelId = requestedModelId.toLowerCase();
    await this.assertMayUseModel(person, semanticModelId);
    await assertAiBudget(buildUsage(id, userId));
    const ontology = await this.prisma.ontology.findUnique({ where: { id }, include: ONTOLOGY_VIEW_INCLUDE });
    if (!ontology) throw itemNotFound('ontology', id);
    assertNotDeleting(ontology);
    assertHasNoSemanticModel(ontology);
    const toBuild = await this.modelToBuild(semanticModelId, () => itemNotFound('semantic_model', semanticModelId));
    const { builds, businessSeedService: layer } = this;
    if (!builds || !layer) throw new Error('OntologiesService was built without OntologyBuildService or BusinessSeedService');
    const model = { id: semanticModelId, name: toBuild.modelName };
    const claim = await builds.claimConnection(id, semanticModelId, userId, (confirm) => layer.connectSemanticModel(id, model, userId, confirm));
    this.logger.log(`Ontology ${id} connected to semantic model ${semanticModelId} by user ${userId}`);
    return this.startJob({
      ...claim,
      ...toBuild,
      ontology: { ...ontology, semanticModelId, semanticModel: { name: model.name, status: 'ready' } } as BuildJob['ontology'],
      userId,
    });
  }

  private startJob(job: BuildJob) {
    const full = job.from === 'load_graph';
    const ontology = { ...job.ontology, status: full ? 'creating' : 'ready', errorMessage: null };
    return this.inBackground(ontology, job.recorder, job.userId, job.startedByUser, () => (full ? this.runFullBuild(job) : this.runRetry(job)));
  }

  /** 404 without the ontology, 400 without a semantic model to build from, 409 when none is linked or the claim is refused. */
  private async claimBuild(id: string, userId: string, kind: 'rebuild' | 'retry', startedBy: string | null = userId): Promise<BuildJob> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id }, include: ONTOLOGY_VIEW_INCLUDE });
    if (!ontology) throw itemNotFound('ontology', id);
    assertNotDeleting(ontology);
    assertHasSemanticModel(ontology);
    const toBuild = await this.modelToBuild(ontology.semanticModelId, () =>
      new BadRequestException('The linked semantic model no longer exists'),
    );
    const claim = await this.claim(id, startedBy, kind);
    return { ...claim, ...toBuild, ontology, userId };
  }

  private async claim(id: string, userId: string | null, kind: 'rebuild' | 'retry'): Promise<BuildClaim> {
    if (this.builds) return kind === 'rebuild' ? this.builds.claimRebuild(id, userId) : this.builds.claimRetry(id, userId);
    // Without the build table the status of the ontology alone decides.
    const { count } = await this.prisma.ontology.updateMany({
      where: { id, status: { notIn: ['creating', 'deleting'] } },
      data: { status: 'creating', errorMessage: null },
    });
    if (count === 0) throw new ConflictException({ code: ONTOLOGY_BUILDING, message: 'Ontology graph is already being built' });
    return { recorder: OntologyBuildRecorder.unrecorded(id, kind, this.prisma), from: 'load_graph', startedByUser: null };
  }

  /** All five steps of a rebuild or a retry, and everything that follows a new graph. */
  private async runFullBuild(job: BuildJob): Promise<any> {
    const { recorder, ontology: existing, model, sources, heldBack, userId } = job;
    const { id } = existing;
    const load = await this.loadGraph(recorder, id, model, { sources, heldBack, replaceGraph: true });
    const report: BuildReport = { ...heldBackReport(load) };
    if (!('error' in load)) {
      await this.runLaterSteps(recorder, id, model, { seedConcepts: this.checkConcepts(recorder, id, userId, report) });

      // Verified queries written against the old graph may no longer run:
      // re-validate the active ones by dry run and disable the broken ones
      // (DA2.15). Before `ready`, so the end of the build carries the result.
      const checked = await this.verifiedQueriesService?.revalidateForOntology(id, userId, () => recorder.isHeld());
      if (checked) {
        report.verifiedQueries = {
          checked: checked.checked,
          disabled: checked.disabled.map((d) => d.id),
          ...(checked.notChecked ? { notChecked: checked.notChecked.map((q) => q.id) } : {}),
        };
      }
    }
    const ontology = await this.endBuild(recorder, id, job, load, 'error' in load ? undefined : report);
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
      ...(report.relationships ? { relationshipsHeldBack: report.relationships.heldBack } : {}),
    });
    if (ontology.build.kind === 'retry') await this.auditRetry(id, userId, 'load_graph', ontology.build);

    // Value index (DA2.14): a background job of its own, never fails the ontology
    if (ontology.status === 'ready') {
      await this.valueIndexService?.scheduleRefresh(id);
      announceRebuild(this.events, id, userId);
    }
    return ontology;
  }

  /** A retry after `load_graph`: the graph, the counts and the status of the ontology stay as they are. */
  private async runRetry({ recorder, from, ontology: { id }, model, userId }: BuildJob): Promise<void> {
    const report: BuildReport = { ...recorder.snapshot().report };
    await this.runLaterSteps(recorder, id, model, {
      onlyMissing: true,
      seedConcepts: this.checkConcepts(recorder, id, userId, report),
    });
    // The grounding catalog knows which nodes have a vector: every server loads it again (SRV.1).
    const raise = async (tx: Prisma.TransactionClient) => {
      await bumpGraphVersion(tx, id);
      return true;
    };
    const raised = await recorder.finish('completed', report.concepts || report.verifiedQueries || report.relationships ? report : undefined, raise);
    if (!raised) await recorder.writeAlone(raise);
    this.groundingService?.invalidate(id);
    await this.auditRetry(id, userId, from, recorder.snapshot());
  }

  /** `seed_concepts` of a rebuild or a retry: checks the stored concepts, or seeds them when there are none. */
  private checkConcepts(recorder: OntologyBuildRecorder, id: string, userId: string, report: BuildReport) {
    return async (seeder: BusinessSeedService): Promise<ConceptStepResult> => {
      const { checked, concepts, gaps, descriptionsBehind, errorCode } = await seeder.afterRebuild(id, userId, {
        project: false,
        confirm: (tx) => recorder.proveIn(tx),
      });
      if (!checked) return { concepts, failed: errorCode ?? 'internal' };
      report.concepts = {
        checked: concepts,
        gaps: gaps.map((g) => g.concept),
        ...(descriptionsBehind !== undefined ? { descriptionsBehind } : {}),
      };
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
      throw itemNotFound('ontology', id);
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

  /** With the name of the semantic model: a route shows it only through `withVisibleModel`. */
  private mapOntology(ontology: any) {
    return {
      id: ontology.id,
      name: ontology.name,
      description: ontology.description,
      semanticModelId: ontology.semanticModelId,
      semanticModel: ontology.semanticModel
        ? {
            id: ontology.semanticModelId as string,
            name: ontology.semanticModel.name as string,
            status: ontology.semanticModel.status,
          }
        : null,
      status: ontology.status,
      dataAgentEnabled: ontology.dataAgentEnabled,
      ...this.benchmarkSuiteField(ontology),
      nodeCount: ontology.nodeCount,
      relationshipCount: ontology.relationshipCount,
      errorMessage: ontology.errorMessage,
      sourceModelVersion: ontology.sourceModelVersion ?? null,
      build: toBuildView(ontology.build, ontology.status),
      deletion: toDeletionView(ontology.deletion),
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
