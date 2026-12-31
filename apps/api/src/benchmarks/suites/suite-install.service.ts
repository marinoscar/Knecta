/**
 * Install, reload, restore and uninstall a built-in benchmark suite (BM.6,
 * #243; docs/specs/BENCHMARKS.md §4.2 and §5).
 *
 * Each operation is a background job (`SuiteJobs`, #829): its steps are in
 * `benchmark_suite_jobs`, the status of the suite in
 * `benchmark_suite_installs`. One whose process stopped is ended `failed` by
 * any API process. Every step is idempotent, so starting it again runs the
 * whole operation again; an uninstall removes what is left.
 *
 * Verified examples are written through `VerifiedQueriesController` as the
 * signed-in user who started the operation, who must hold `ontologies:write`
 * (403 otherwise): no new creation path (`test/architecture/verified-queries.spec.ts`).
 *
 * Audit meta holds ids, versions and outcomes only: never SQL, a password,
 * a question or a value.
 */
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { createHash, randomBytes } from 'crypto';
import { Prisma, type BenchmarkSuiteInstall } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { recordModelCreated, withModelHistory } from '../../change-history/model-history';
import { JobRunner } from '../../common/jobs/job-runner';
import type { JobProgressView } from '../../common/jobs/job-steps';
import { ago, NO_HEARTBEAT_STALE_MS } from '../../common/jobs/job-timing';
import { errorKind } from '../../common/utils/error-kind';
import { ConnectionsService } from '../../connections/connections.service';
import { WarehouseConnectionPool } from '../../connections/pool/warehouse-connection-pool.service';
import { OntologiesService } from '../../ontologies/ontologies.service';
import { embeddingCoverage } from '../../ontologies/embedding-coverage';
import { NeoOntologyService } from '../../ontologies/neo-ontology.service';
import { ValueIndexService } from '../../ontologies/value-index/value-index.service';
import { EmbeddingService } from '../../embedding/embedding.service';
import { VerifiedQueriesController } from '../../ontologies/verified-queries/verified-queries.controller';
import { BusinessOntologyController } from '../../ontologies/business/business-ontology.controller';
import { addModelSources, clearModelSources, modelSourcesOf, newModelSources, setFirstSource } from '../../semantic-models/sources/source-rows';
import { SemanticModelDeletionService } from '../../semantic-models/deletion/semantic-model-deletion.service';
import { BULK_TRANSACTION_OPTIONS } from '../../semantic-models/elements/element-batch';
import { announceModelChange } from '../../semantic-models/semantic-model-events';
import { assertNoLiveRun, assertSemanticModelNotInUse } from '../../semantic-models/semantic-model-removal';
import { syncElements } from '../../semantic-models/elements/element-sync';
import { computeModelStats } from '../../semantic-models/utils/compute-model-stats';
import { hashSemanticModel, hashVerifiedExamples } from '../../semantic-models/utils/semantic-model-hash';
import {
  checkOssieDocument,
  ossieSpecColumns,
  type CheckedOssieDocument,
} from '../../semantic-models/agent/osi/ossie-document';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import type { PersonActor } from '../../access/access-actor';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { RelationshipRecheckService } from '../../semantic-models/elements/relationship-recheck.service';
import { SuiteRegistry } from './suite-registry';
import { SuiteDatabase, SuitePrivilegeError } from './suite-database';
import { SUITE_JOB_STEPS, SuiteStepError, suiteErrorCode, type SuiteJobKind } from './suite-job-steps';
import { endSuiteJob, SUITE_INTERRUPTED_MESSAGE, SUITE_JOBS_INCLUDE, SuiteJobs, suiteProgress, type SuiteJob } from './suite-jobs';
import { diffSemanticModels, diffVerifiedExamples, type SuiteChange } from './suite-changes';
import { syncVerifiedQueries, type VerifiedQueriesWriter } from './verified-queries';
import { importSuiteBusinessLayer, type BusinessLayerImporter } from './business-layer';
import { packParts, type PackPart } from './pack-sources';
import type { BenchmarkPackManifest, LoadedSuite } from './suite.types';

/** System user that owns benchmark chats (same as the command-line runner). */
export const BENCHMARK_USER_EMAIL = 'benchmark@knecta.local';
export const DEFAULT_BENCHMARK_DB_NAME = 'knecta_benchmark';

export type SuiteInstallStatus = 'installing' | 'ready' | 'failed' | 'restoring' | 'reloading' | 'uninstalling';
/** Status of the generated variant (BM.19). */
export type GeneratedStatus = 'none' | 'generating' | 'ready' | 'failed' | 'uninstalling';
export type SuiteState = 'not_installed' | SuiteInstallStatus | 'factory' | 'modified';
/** One database of a suite and what it holds; a usual suite has one. */
interface SuitePart {
  part: PackPart;
  db: SuiteDatabase;
}
/** A connection of an installed suite; `key` as in `PackPart`. */
interface SuiteConnection {
  key: string | null;
  connectionId: string;
  databaseName: string;
}
type Operation = Extract<SuiteJobKind, 'install' | 'restore' | 'reload_data' | 'uninstall'>;
/** An install row as the views read it. */
type InstallRow = Prisma.BenchmarkSuiteInstallGetPayload<{ include: typeof SUITE_JOBS_INCLUDE }>;

const BUSY: SuiteInstallStatus[] = ['installing', 'restoring', 'reloading', 'uninstalling'];
/** The generated variant is being made or removed: the data, the connection and the variant must stay as they are. */
const GENERATED_BUSY: GeneratedStatus[] = ['generating', 'uninstalling'];
const LIVE_BENCHMARK = ['queued', 'running'];
/** Separates the message from the administrator SQL in `error_message`. */
export const ADMIN_SQL_MARKER = '\n\n-- SQL for a PostgreSQL administrator --\n';
/** How the names of a generated model and its ontology start. */
export const GENERATED_TITLE = 'Benchmark (generated): ';
const VALUE_INDEX_TIMEOUT_MS = 10 * 60 * 1000;

/** Database of a suite: `base`, or `<base>_<databaseSuffix>` for a pack with a suffix. */
export function suiteDatabaseName(base: string, manifest?: Pick<BenchmarkPackManifest, 'databaseSuffix'>): string {
  return manifest?.databaseSuffix ? `${base}_${manifest.databaseSuffix}` : base;
}

/** An install row whose operation cannot go on, public packs included. In the transaction that ends its job. */
export const failInterruptedInstall = (tx: Prisma.TransactionClient, installId: string) =>
  tx.benchmarkSuiteInstall.updateMany({
    where: { id: installId, status: { in: BUSY } },
    data: { status: 'failed', errorMessage: SUITE_INTERRUPTED_MESSAGE },
  });

/** What an install row keeps of a failure: the message, and the SQL for an administrator when a privilege is missing. */
export function installErrorMessage(error: unknown): string {
  const message = error instanceof SuitePrivilegeError ? `${error.message}${ADMIN_SQL_MARKER}${error.adminSql}` : errorText(error);
  return message.slice(0, 8000);
}

/** The columns of an install without a generated variant. */
export const noVariant = () => ({
  generatedStatus: 'none',
  generatedOntologyId: null,
  generatedSemanticModelId: null,
  generatedRunId: null,
  generatedCacheKey: null,
  generatedSettings: Prisma.DbNull,
  generatedScore: Prisma.DbNull,
  generatedErrorMessage: null,
  generatedAt: null,
});

/** Why the ontology no longer matches its semantic model. */
export type OntologyOutOfDateReason = 'model_changed' | 'build_not_recorded' | null;

@Injectable()
export class SuiteInstallService {
  private readonly logger = new Logger(SuiteInstallService.name);
  private readonly jobs: SuiteJobs;
  /** Poll interval of the value index wait (tests shorten it). */
  pollMs = 500;
  private readonly modelDeletions: SemanticModelDeletionService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly registry: SuiteRegistry,
    private readonly connections: ConnectionsService,
    private readonly ontologies: OntologiesService,
    private readonly neoOntology: NeoOntologyService,
    private readonly valueIndex: ValueIndexService,
    private readonly embeddings: EmbeddingService,
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly warehousePool?: WarehouseConnectionPool,
    @Optional() runner?: JobRunner,
    @Optional() modelDeletions?: SemanticModelDeletionService,
    @Optional() private readonly events?: EventEmitter2,
  ) {
    this.jobs = new SuiteJobs(prisma, runner ?? new JobRunner(), {
      name: 'benchmark_suite',
      noun: 'benchmark suite operations',
      slot: 'suite',
      kinds: ['install', 'reload_data', 'restore', 'uninstall'],
      title: (key) => registry.getManifest(key).title,
      interrupted: (tx, { installId }) => failInterruptedInstall(tx, installId),
      afterSweep: () => this.failWithoutJob(),
    });
    this.modelDeletions = modelDeletions ?? new SemanticModelDeletionService(prisma);
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /**
   * A suite or public pack that is busy without a job: a version before #829
   * started it. Its process may still run while an upgrade rolls out, so it is
   * failed only after a long silence.
   */
  private async failWithoutJob(): Promise<void> {
    const { count } = await this.prisma.benchmarkSuiteInstall.updateMany({
      where: {
        status: { in: BUSY },
        updatedAt: { lt: ago(NO_HEARTBEAT_STALE_MS) },
        jobs: { none: { slot: 'suite', status: 'running' } },
      },
      data: { status: 'failed', errorMessage: SUITE_INTERRUPTED_MESSAGE },
    });
    if (count > 0) this.logger.warn(`Marked ${count} suite installs failed that no job was working on`);
  }

  /** True while an operation on the suite runs in this process. */
  isBusy(key: string): boolean {
    return this.jobs.isRunning(key);
  }

  /** Resolves when the suite's running operation (if any) ends. For tests and shutdown. */
  async waitForIdle(key: string): Promise<void> {
    await this.jobs.waitForIdle(key);
  }

  // ─── Reads ────────────────────────────────────────────────────────────────

  async list() {
    const rows = await this.prisma.benchmarkSuiteInstall.findMany({ include: SUITE_JOBS_INCLUDE });
    const byKey = new Map(rows.map((r) => [r.suiteKey, r]));
    return Promise.all(
      this.registry.list().map(async (summary) => {
        const row = byKey.get(summary.key) ?? null;
        // A public pack (BM.21) has no gold model: nothing to compare with factory
        const semantics =
          row && row.status === 'ready' && row.semanticModelId ? await this.semantics(this.registry.load(summary.key), row) : null;
        return {
          ...summary,
          install: row ? this.installView(row) : null,
          state: this.state(row, semantics?.state ?? null),
          progress: suiteProgress(row, 'suite'),
        };
      }),
    );
  }

  async get(key: string) {
    const suite = this.registry.load(key);
    const row = await this.findRow(key);
    const semantics = row?.semanticModelId ? await this.semantics(suite, row) : null;
    const ontology = row?.ontologyId
      ? await this.prisma.ontology.findUnique({
          where: { id: row.ontologyId },
          select: { id: true, name: true, status: true, dataAgentEnabled: true, sourceModelHash: true, updatedAt: true },
        })
      : null;
    const valueIndex = ontology ? await this.valueIndexSummary(ontology.id) : null;
    const { manifest } = suite;
    return {
      key: manifest.key,
      version: manifest.version,
      title: manifest.title,
      description: manifest.description,
      kind: (manifest.publicPack ? 'public' : 'built_in') as 'built_in' | 'public',
      /** BM.21: source, licence, grading rule and sample of a downloaded public pack. */
      publicPack: manifest.publicPack ?? null,
      /** #649: the connections of a suite whose model reads several; null for a suite of one. */
      sources:
        manifest.sources?.list.map((s) => ({
          key: s.key,
          title: s.title,
          tables: s.tables.length,
          databaseName: row?.databaseName ? partDatabaseName(row.databaseName, s.databaseSuffix) : null,
        })) ?? null,
      counts: manifest.counts,
      categories: suite.categories,
      changelog: manifest.changelog,
      state: this.state(row, semantics?.state ?? null),
      /** The steps of the latest install, reload, restore or uninstall (#829); null when none was recorded. */
      progress: suiteProgress(row, 'suite'),
      install: row ? this.installView(row) : null,
      versionMismatch: row ? row.suiteVersion !== String(manifest.version) : false,
      semantics: semantics
        ? {
            state: semantics.state,
            factoryModelHash: row!.factoryModelHash,
            currentModelHash: semantics.currentModelHash,
            factoryExamplesHash: row!.factoryExamplesHash,
            currentExamplesHash: semantics.currentExamplesHash,
            changeCount: semantics.changes.length,
          }
        : null,
      ontology: ontology
        ? {
            id: ontology.id,
            name: ontology.name,
            status: ontology.status,
            dataAgentEnabled: ontology.dataAgentEnabled,
            outOfDate: semantics?.ontologyOutOfDate ?? null,
            builtAt: ontology.updatedAt,
          }
        : null,
      valueIndex,
      layers: {
        data: { editable: false, databaseName: row?.databaseName ?? null, dataFingerprint: row?.dataFingerprint ?? null },
        semanticModel: { editable: true, id: row?.semanticModelId ?? null },
        ontology: { editable: true, id: row?.ontologyId ?? null },
        questions: { editable: false, count: suite.questions.length },
      },
    };
  }

  /** Per-element differences from factory, and whether the ontology is out of date. */
  async changes(key: string) {
    const suite = this.registry.load(key);
    const row = await this.findRow(key);
    if (!row?.semanticModelId) throw new NotFoundException(`Benchmark suite "${key}" is not installed`);
    const s = await this.semantics(suite, row);
    return {
      key,
      state: s.state,
      ontologyOutOfDate: s.ontologyOutOfDate !== null,
      ontologyOutOfDateReason: s.ontologyOutOfDate,
      changes: s.changes,
    };
  }

  questions(key: string) {
    const suite = this.registry.load(key);
    return {
      key,
      version: suite.manifest.version,
      categories: suite.categories,
      total: suite.questions.length,
      questions: suite.questions.map((q) => ({
        id: q.id,
        question: q.question,
        category: q.category,
        referenceSql: q.referenceSql ?? null,
        expect: q.expect ?? null,
        followUpOf: q.followUpOf ?? null,
        orderMatters: q.orderMatters ?? false,
        tolerance: q.tolerance ?? null,
        // DA4.17: research questions only
        ...(q.category === 'research'
          ? { expectFindings: q.expectFindings ?? null, concepts: q.concepts ?? [], unansweredConcepts: q.unansweredConcepts ?? [] }
          : {}),
      })),
    };
  }

  // ─── Operations ───────────────────────────────────────────────────────────

  /**
   * `POST /suites/:key/install` (202). A ready install is left as it is
   * (idempotent); a failed one is run again (Retry).
   */
  async install(key: string, user: RequestUser) {
    const suite = this.registry.load(key);
    this.refusePublicPack(suite.manifest, 'installed');
    this.requireOntologiesWrite(user);
    const row = await this.findRow(key);
    if (row?.status === 'ready') return this.statusView(row, suiteProgress(row, 'suite'));
    const { row: claimed, job, progress } = await this.claim('install', user.id, key, row, 'installing', ['failed'], String(suite.manifest.version));
    this.launch(key, 'install', user.id, claimed.id, job, () => this.runInstall(suite, claimed.id, user, job));
    return this.statusView(claimed, progress);
  }

  /** `POST /suites/:key/reload-data` (202): re-create the data from the pack. */
  async reloadData(key: string, user: RequestUser) {
    const suite = this.registry.load(key);
    this.refusePublicPack(suite.manifest, 'reloaded');
    this.requireOntologiesWrite(user);
    const row = await this.requireInstalled(key);
    await this.assertNoLiveBenchmark(key);
    this.assertNotGenerating(row);
    // An install or an uninstall that did not finish: new data alone would not make it `ready`
    if (!row.ontologyId || !row.semanticModelId || !row.connectionId) throw incomplete();
    const { row: claimed, job, progress } = await this.claim('reload_data', user.id, key, row, 'reloading', ['ready', 'failed']);
    this.launch(key, 'reload_data', user.id, claimed.id, job, () => this.runReload(suite, claimed, job));
    return this.statusView(claimed, progress);
  }

  /**
   * `POST /suites/:key/restore` (202; 409 while a benchmark on the suite is
   * queued or running): gold model, factory examples, data reloaded, ontology
   * and value index rebuilt. Keeps the ontology id and its availability switch.
   * The generated variant (BM.19) is kept unless `removeGenerated` is true.
   */
  async restore(key: string, user: RequestUser, options: { removeGenerated?: boolean } = {}) {
    const suite = this.registry.load(key);
    this.refusePublicPack(suite.manifest, 'restored');
    this.requireOntologiesWrite(user);
    const row = await this.requireInstalled(key);
    if (!row.ontologyId || !row.semanticModelId || !row.connectionId) {
      throw incomplete();
    }
    await this.assertNoLiveBenchmark(key);
    this.assertNotGenerating(row);
    const removeGenerated = options.removeGenerated === true;
    if (removeGenerated) await this.assertOnlyOwnOntology(row.generatedSemanticModelId, row.generatedOntologyId);
    const steps = removeGenerated ? undefined : INSTALL_STEP_KEYS;
    const { row: claimed, job, progress } = await this.claim('restore', user.id, key, row, 'restoring', ['ready', 'failed'], undefined, steps);
    this.launch(key, 'restore', user.id, claimed.id, job, () => this.runRestore(suite, claimed, user, job, removeGenerated));
    return this.statusView(claimed, progress);
  }

  /**
   * `DELETE /suites/:key` (202): drop the database and its login, delete the
   * connection, model and ontology (Neo4j graph included), and the generated
   * variant's model and ontology (BM.19). Benchmark rows are kept. Whatever
   * refuses it is checked before anything is removed. One that failed or was
   * interrupted is started again with the same request.
   */
  async uninstall(key: string, user: RequestUser) {
    const suite = this.registry.load(key);
    this.refusePublicPack(suite.manifest, 'uninstalled');
    const row = await this.requireInstalled(key);
    await this.assertNoLiveBenchmark(key);
    if (this.jobs.isRunning(key) || BUSY.includes(row.status as SuiteInstallStatus)) throw suiteBusy(key, row.status);
    this.assertNotGenerating(row);
    const leftover = await this.leftoverGeneration(row);
    // A model someone else built on this connection stops the uninstall
    if (row.connectionId) {
      const own = [row.semanticModelId, row.generatedSemanticModelId, leftover?.semanticModelId].filter((id): id is string => !!id);
      await this.connections.assertNotInUse(row.connectionId, own);
    }
    // #649: the other connections of the suite, by the login that only its install creates
    const others = this.partsOf(suite, row.databaseName ?? undefined).slice(1);
    for (const { db } of others) {
      const id = await this.connectionOf(db);
      if (id) await this.connections.assertNotInUse(id, row.semanticModelId ? [row.semanticModelId] : []);
    }
    await this.assertOnlyOwnOntology(row.semanticModelId, row.ontologyId);
    await this.assertOnlyOwnOntology(row.generatedSemanticModelId, row.generatedOntologyId);

    const { row: claimed, job, progress } = await this.claim('uninstall', user.id, key, row, 'uninstalling', ['ready', 'failed']);
    this.launch(key, 'uninstall', user.id, claimed.id, job, () => this.runUninstall(suite, claimed, user.id, job));
    return this.statusView(claimed, progress);
  }

  // ─── Background tasks ─────────────────────────────────────────────────────

  private launch(key: string, op: Operation, userId: string, rowId: string, job: SuiteJob, task: () => Promise<void>): void {
    this.jobs.start(key, userId, job, task, async (error) => {
      this.logger.error(`Benchmark suite ${key}: ${op} failed: ${errorText(error)}`);
      const code = suiteErrorCode(error);
      const data = { status: 'failed', errorMessage: installErrorMessage(error) };
      if (!(await endSuiteJob(job, 'failed', (tx) => tx.benchmarkSuiteInstall.updateMany({ where: { id: rowId }, data }), code))) {
        this.logger.error(`Could not record the failure of ${op} on ${key}`);
        return;
      }
      if (op === 'reload_data') return;
      const action = { install: 'benchmark.suite_installed', restore: 'benchmark.suite_restored', uninstall: 'benchmark.suite_uninstalled' }[op];
      await this.audit(userId, action, rowId, {
        suiteKey: key,
        outcome: 'failed',
        reason: error instanceof SuitePrivilegeError ? 'insufficient_privilege' : 'error',
      }).catch(() => undefined);
    });
  }

  private async runInstall(suite: LoadedSuite, rowId: string, person: PersonActor, job: SuiteJob): Promise<void> {
    const { id: userId } = person;
    const { manifest } = suite;
    const key = manifest.key;
    await job.stepStarted('create_database');
    // Embeddings are part of the ontology and of every verified example: without
    // them the suite cannot be what it claims to be, so stop before creating anything.
    this.assertEmbeddingsAvailable();

    const parts = this.partsOf(suite);
    for (const { db } of parts) await db.assertPrivileges();
    await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { databaseName: parts[0].db.databaseName } });

    for (const { db } of parts) await db.ensureDatabase();
    await job.stepEnded('create_database', 'done');

    const connections: SuiteConnection[] = [];
    const fingerprints: string[] = [];
    const loaded = await this.startLoading(job, parts);
    for (const { part, db } of parts) {
      // 1. Schema, data, fingerprint
      const rows = await db.loadData(part.manifest, part.schemaSql, loaded);
      this.logger.log(`Benchmark suite ${key}: loaded ${rows} rows into ${db.databaseName}`);

      // 2. Read-only login and a system connection that uses it. The one of a further source is made before the next data is loaded
      if (connections.length === parts.length - 1) {
        await job.stepEnded('load_data', 'done');
        await job.stepStarted('create_connection');
      }
      const password = randomBytes(24).toString('hex');
      await db.ensureReadOnlyRole(part.manifest.schemaName, password);
      await db.verifyReadOnlyLogin(part.manifest.schemaName, part.manifest.tableOrder[0], password);
      fingerprints.push(await db.fingerprint(part.manifest));
      const id = await this.ensureConnection(suite, rowId, part, db, password, person);
      connections.push({ key: part.key, connectionId: id, databaseName: db.databaseName });
      // Recorded at once, so a retry after a later failure finds it
      const data = { connectionId: connections[0].connectionId, dataFingerprint: combinedFingerprint(fingerprints) };
      await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data });
    }
    const { connectionId } = connections[0];
    await job.stepEnded('create_connection', 'done');

    // 3. Gold semantic model (status ready)
    await job.stepStarted('create_model');
    const benchmarkUser = await this.ensureBenchmarkUser();
    const semanticModelId = await this.ensureGoldModel(suite, rowId, connections, benchmarkUser, userId);
    await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { semanticModelId } });
    await this.proveCrossingRelationships(suite, semanticModelId, person);
    await job.stepEnded('create_model', 'done');

    // 4. Ontology through OntologiesService (graph + embeddings), switched off at once
    await job.stepStarted('build_ontology');
    const ontologyId = await this.ensureOntology(suite, rowId, semanticModelId, person);
    await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { ontologyId } });
    await this.assertOntologyEmbedded(ontologyId);
    // 4b. The pack's curated business layer (DA4.17), through the business import
    await this.importBusinessLayer(suite, ontologyId, person);
    await job.stepEnded('build_ontology', 'done');

    // 5. Value index, then the verified examples (dry run on the read-only login)
    const since = await this.lastValueIndexRefresh(ontologyId);
    await this.indexValues(job, ontologyId, since, () => this.syncExamples(suite, ontologyId, userId));

    const ended = await this.endReady(job, rowId, {
      suiteVersion: String(manifest.version),
      factoryModelHash: hashSemanticModel(manifest.buildSemanticModel()),
      factoryExamplesHash: hashVerifiedExamples(suite.verifiedQueries),
      installedAt: new Date(),
    });
    if (!ended) return;
    await this.audit(userId, 'benchmark.suite_installed', rowId, {
      suiteKey: key,
      suiteVersion: manifest.version,
      connectionId,
      semanticModelId,
      ontologyId,
      outcome: 'ready',
    });
    this.logger.log(`Benchmark suite ${key} installed (ontology ${ontologyId})`);
  }

  private async runReload(suite: LoadedSuite, row: BenchmarkSuiteInstall, job: SuiteJob): Promise<void> {
    const dataFingerprint = await this.reloadParts(suite, row, job);
    await job.skip('create_connection', 'unchanged');
    await job.skip('create_model', 'unchanged');
    await job.skip('build_ontology', 'unchanged');
    const ontologyId = row.ontologyId!;
    const since = await this.lastValueIndexRefresh(ontologyId);
    await this.valueIndex.scheduleRefresh(ontologyId);
    await this.indexValues(job, ontologyId, since);
    if (await this.endReady(job, row.id, { dataFingerprint })) this.logger.log(`Benchmark suite ${suite.manifest.key}: data reloaded`);
  }

  private async runRestore(
    suite: LoadedSuite,
    row: BenchmarkSuiteInstall,
    person: PersonActor,
    job: SuiteJob,
    removeGenerated: boolean,
  ): Promise<void> {
    const { id: userId } = person;
    const { manifest } = suite;
    const ontologyId = row.ontologyId!;
    const semanticModelId = row.semanticModelId!;

    // Data from the pack, grants again (the tables are new)
    const dataFingerprint = await this.reloadParts(suite, row, job, () => this.assertEmbeddingsAvailable());
    await job.skip('create_connection', 'unchanged');

    // Gold model back in place (same row, same id)
    await job.stepStarted('create_model');
    const gold = manifest.buildSemanticModel();
    const stats = computeModelStats(gold as unknown as Record<string, unknown>);
    // Stored as a conforming Ossie document (SMQ.4); the hash and the
    // factory comparison do not see the normalization.
    const checked = this.checkGold(manifest.key, gold);
    await this.prisma.$transaction(async (tx) => withModelHistory(tx, semanticModelId, { action: 'suite_reinstalled', actorUserId: userId, guard: 'system' }, async () => {
      const previous = await tx.semanticModel.findUnique({ where: { id: semanticModelId }, select: { model: true } });
      await tx.semanticModel.update({
        where: { id: semanticModelId },
        data: {
          model: checked.document as any,
          modelVersion: { increment: 1 },
          status: 'ready',
          description: gold.semantic_model[0].description,
          ...stats,
          ...ossieSpecColumns(checked),
        },
      });
      // SMQ.5: element rows follow the stored document
      await syncElements(tx, semanticModelId, previous?.model ?? null, checked.document, { origin: 'imported' });
    }), BULK_TRANSACTION_OPTIONS);
    announceModelChange(this.events, semanticModelId, userId);
    await this.proveCrossingRelationships(suite, semanticModelId, person);
    await job.stepEnded('create_model', 'done');

    // Ontology rebuilt in place: same id, availability switch untouched
    await job.stepStarted('build_ontology');
    const since = await this.lastValueIndexRefresh(ontologyId);
    await this.rebuildOntology(ontologyId, userId);
    await this.assertOntologyEmbedded(ontologyId);
    await this.importBusinessLayer(suite, ontologyId, person);
    await job.stepEnded('build_ontology', 'done');
    await this.indexValues(job, ontologyId, since, () => this.syncExamples(suite, ontologyId, userId));

    // The generated variant stays unless asked: it cost tokens and the data is the same pack
    if (removeGenerated) await this.removeGeneratedStep(job, row, userId);

    const ended = await this.endReady(job, row.id, {
      // A restore reloads the current pack, so it records that pack's version
      suiteVersion: String(manifest.version),
      dataFingerprint,
      factoryModelHash: hashSemanticModel(gold),
      factoryExamplesHash: hashVerifiedExamples(suite.verifiedQueries),
      restoredAt: new Date(),
    });
    if (!ended) return;
    await this.audit(userId, 'benchmark.suite_restored', row.id, {
      suiteKey: manifest.key,
      suiteVersion: manifest.version,
      ontologyId,
      semanticModelId,
      generatedRemoved: removeGenerated,
      outcome: 'ready',
    });
    this.logger.log(`Benchmark suite ${manifest.key} restored to factory settings`);
  }

  /** From what is built on top down to the data. What an earlier try removed is no longer there. */
  private async runUninstall(suite: LoadedSuite, row: BenchmarkSuiteInstall, userId: string, job: SuiteJob): Promise<void> {
    const key = suite.manifest.key;
    const generated = await this.removeGeneratedStep(job, row, userId);
    await removalStep(job, 'delete_ontology', async () => {
      if (!row.ontologyId || !(await this.ontologyExists(row.ontologyId))) return false;
      await this.ontologies.deleteAndWait(row.ontologyId, userId);
      return true;
    });
    await removalStep(job, 'delete_model', async () => {
      const id = row.semanticModelId;
      if (!id || !(await this.prisma.semanticModel.findUnique({ where: { id }, select: { id: true } }))) return false;
      await this.modelDeletions.removeSemanticModelAndWait(id, userId);
      return true;
    });
    const parts = this.partsOf(suite, row.databaseName ?? undefined);
    await removalStep(job, 'delete_connection', async () => {
      const ids = [row.connectionId];
      for (const { db } of parts.slice(1)) ids.push(await this.connectionOf(db));
      let deleted = false;
      for (const id of ids) deleted = (await this.deleteConnection(id, userId)) || deleted;
      return deleted;
    });
    await job.stepStarted('drop_database', parts.length);
    for (const [i, { db }] of parts.entries()) {
      await db.dropAll();
      job.advance('drop_database', i + 1);
    }
    await job.stepEnded('drop_database', 'done');
    // The row takes its job with it
    if (!(await endSuiteJob(job, 'completed', (tx) => tx.benchmarkSuiteInstall.delete({ where: { id: row.id } })))) return;
    await this.audit(userId, 'benchmark.suite_uninstalled', row.id, {
      suiteKey: key,
      suiteVersion: suite.manifest.version,
      ontologyId: row.ontologyId,
      semanticModelId: row.semanticModelId,
      connectionId: row.connectionId,
      generatedOntologyId: generated.ontologyId,
      generatedSemanticModelId: generated.semanticModelId,
      outcome: 'uninstalled',
    });
    this.logger.log(`Benchmark suite ${key} uninstalled`);
  }

  // ─── Steps ────────────────────────────────────────────────────────────────

  /** The suite is ready again, together with the end of its job. False when that could not be written. */
  private endReady(job: SuiteJob, rowId: string, data: Prisma.BenchmarkSuiteInstallUncheckedUpdateInput): Promise<boolean> {
    return endSuiteJob(job, 'completed', (tx) =>
      tx.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { ...data, status: 'ready', errorMessage: null } }),
    );
  }

  /** Starts `load_data`; the returned function counts one loaded table. */
  private async startLoading(job: SuiteJob, parts: SuitePart[]): Promise<() => void> {
    let done = 0;
    await job.stepStarted('load_data', parts.reduce((sum, { part }) => sum + part.manifest.tableOrder.length, 0));
    return () => job.advance('load_data', ++done);
  }

  /** The value index, whose progress is shown as a percentage, and what is written once it is there. */
  private async indexValues(job: SuiteJob, ontologyId: string, since: number, then?: () => Promise<void>): Promise<void> {
    await job.stepStarted('index_values', 100);
    const built = await this.waitForValueIndex(ontologyId, since, (percent) => job.advance('index_values', percent));
    await then?.();
    if (built === false) await job.skip('index_values', 'value_index_off');
    else await job.stepEnded('index_values', 'done');
  }

  /** The step `delete_generated` of a suite or public pack. */
  async removeGeneratedStep(job: SuiteJob, row: BenchmarkSuiteInstall, userId: string) {
    let removed: { ontologyId: string | null; semanticModelId: string | null } = { ontologyId: null, semanticModelId: null };
    await removalStep(job, 'delete_generated', async () => {
      const leftover = await this.leftoverGeneration(row);
      if (leftover) await this.deleteGeneratedArtifacts(leftover.ontologyId, leftover.semanticModelId, userId);
      removed = await this.removeGeneratedVariant(row, userId);
      return removed.ontologyId !== null || removed.semanticModelId !== null || leftover !== null;
    });
    return removed;
  }

  private async ontologyExists(id: string): Promise<boolean> {
    return (await this.prisma.ontology.findUnique({ where: { id }, select: { id: true } })) !== null;
  }

  /** False when there is none. */
  async deleteConnection(id: string | null, userId: string): Promise<boolean> {
    if (!id || !(await this.prisma.dataConnection.findUnique({ where: { id }, select: { id: true } }))) return false;
    await this.connections.delete(id, userId);
    return true;
  }

  private async rebuildOntology(ontologyId: string, userId: string): Promise<void> {
    const rebuilt: { status: string; errorMessage?: string | null } = await this.ontologies.rebuild(ontologyId, userId);
    if (rebuilt.status !== 'ready') {
      throw new SuiteStepError('ontology_failed', `Ontology rebuild failed: ${rebuilt.errorMessage ?? rebuilt.status}`);
    }
  }

  /** The databases of a suite. `name`: the suite database recorded on the install row. */
  private partsOf(suite: LoadedSuite, name?: string): SuitePart[] {
    const main = this.database(name, suite.manifest);
    return packParts(suite).map((part) => ({
      part,
      db: part.suffix ? this.database(partDatabaseName(main.databaseName, part.suffix)) : main,
    }));
  }

  /** The data of every database from the pack again, with its grants (the tables are new); the new data fingerprint. */
  private async reloadParts(suite: LoadedSuite, row: BenchmarkSuiteInstall, job: SuiteJob, first?: () => void): Promise<string> {
    const parts = this.partsOf(suite, row.databaseName ?? undefined);
    await job.stepStarted('create_database');
    first?.();
    for (const { db } of parts) await db.assertPrivileges();
    for (const { db } of parts) await db.ensureDatabase();
    await job.stepEnded('create_database', 'done');
    const loaded = await this.startLoading(job, parts);
    const fingerprints: string[] = [];
    for (const { part, db } of parts) {
      await db.loadData(part.manifest, part.schemaSql, loaded);
      await db.grantSelect(part.manifest.schemaName);
      fingerprints.push(await db.fingerprint(part.manifest));
      const connectionId = part.suffix ? await this.connectionOf(db) : row.connectionId;
      if (connectionId) await this.warehousePool?.evict(connectionId);
    }
    await job.stepEnded('load_data', 'done');
    return combinedFingerprint(fingerprints);
  }

  /**
   * The connection on one of the suite's further databases. The install row
   * links the first only; the login of a suite database is used by nothing else.
   */
  private async connectionOf(db: SuiteDatabase): Promise<string | null> {
    const found = await this.prisma.dataConnection.findFirst({
      where: { databaseName: db.databaseName, username: db.roleName },
      select: { id: true },
    });
    return found?.id ?? null;
  }

  /**
   * #649: runs the product's proof of every relationship between two
   * connections of the suite, as the admin who started the operation. The
   * agent joins connections only on a relationship that passed it, so one that
   * does not pass fails the operation.
   */
  private async proveCrossingRelationships(suite: LoadedSuite, semanticModelId: string, person: PersonActor): Promise<void> {
    const names = suite.manifest.sources?.crossingRelationships ?? [];
    if (names.length === 0) return;
    const recheck = this.moduleRef.get(RelationshipRecheckService, { strict: false });
    for (const name of names) {
      const where = { semanticModelId, kind: 'relationship' as const, key: name };
      const element = await this.prisma.semanticModelElement.findFirst({ where, select: { id: true } });
      const model = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { modelVersion: true } });
      if (!element || !model) throw new Error(`The gold model has no relationship ${name}`);
      await recheck.recheck(semanticModelId, element.id, model.modelVersion, person);
      const after = await this.prisma.semanticModelElement.findFirst({ where, select: { checkStatus: true, reasonCode: true } });
      if (after?.checkStatus !== 'passed') {
        throw new SuiteStepError(
          'relationship_not_confirmed',
          `The relationship ${name} between the suite's connections was not confirmed (${after?.reasonCode ?? after?.checkStatus ?? 'unknown'})`,
        );
      }
    }
  }

  private async ensureConnection(
    suite: LoadedSuite,
    rowId: string,
    part: PackPart,
    db: SuiteDatabase,
    password: string,
    person: PersonActor,
  ): Promise<string> {
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { id: rowId } });
    const title = part.title ? `${suite.manifest.title} (${part.title})` : suite.manifest.title;
    const dto = {
      name: `Benchmark: ${title}`,
      description: `Read-only login to the ${title} benchmark suite database (managed by the suite install)`,
      dbType: 'postgresql' as const,
      host: this.config.get<string>('database.host') ?? 'localhost',
      port: this.config.get<number>('database.port') ?? 5432,
      databaseName: db.databaseName,
      username: db.roleName,
      password,
      useSsl: this.config.get<boolean>('database.ssl') ?? false,
    };
    const known = part.suffix ? await this.connectionOf(db) : row?.connectionId;
    if (known) {
      const existing = await this.prisma.dataConnection.findUnique({ where: { id: known }, select: { id: true } });
      if (existing) {
        await this.connections.update(existing.id, dto, person);
        return existing.id;
      }
    }
    const created = await this.connections.create(dto, person.id);
    return created.id;
  }

  /** The gold model normalized and checked against the Ossie schema (SMQ.4). */
  private checkGold(suiteKey: string, gold: unknown): CheckedOssieDocument {
    const checked = checkOssieDocument(gold);
    if (!checked.schema.valid) {
      this.logger.warn(`Benchmark suite ${suiteKey}: gold model has ${checked.schema.problems.length} Ossie schema problem(s)`);
    }
    return checked;
  }

  private async ensureGoldModel(
    suite: LoadedSuite,
    rowId: string,
    connections: SuiteConnection[],
    benchmarkUserId: string,
    userId: string,
  ): Promise<string> {
    const [{ connectionId, databaseName }] = connections;
    // #649: the gold model names the keys of its connections
    const keyed = connections.flatMap((c) => (c.key ? [{ ...c, key: c.key }] : []));
    const gold = suite.manifest.buildSemanticModel();
    const def = gold.semantic_model[0];
    const stats = computeModelStats(gold as unknown as Record<string, unknown>);
    const checked = this.checkGold(suite.manifest.key, gold);
    const data = {
      name: `Benchmark: ${suite.manifest.title}`,
      description: def.description,
      connectionId,
      databaseName,
      status: 'ready' as const,
      model: checked.document as any,
      ...stats,
      ...ossieSpecColumns(checked),
    };
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { id: rowId } });
    if (row?.semanticModelId) {
      const existing = await this.prisma.semanticModel.findUnique({ where: { id: row.semanticModelId }, select: { id: true, model: true } });
      if (existing) {
        await this.prisma.$transaction(async (tx) => withModelHistory(tx, existing.id, { action: 'suite_reinstalled', actorUserId: userId, guard: 'system' }, async () => {
          await tx.semanticModel.update({ where: { id: existing.id }, data: { ...data, modelVersion: { increment: 1 } } });
          if (keyed.length > 0) {
            await clearModelSources(tx, existing.id);
            await addModelSources(tx, existing.id, keyed);
          } else {
            await setFirstSource(tx, existing.id, { connectionId, databaseName });
          }
          await syncElements(tx, existing.id, existing.model, checked.document, { origin: 'imported' });
        }), BULK_TRANSACTION_OPTIONS);
        announceModelChange(this.events, existing.id, userId);
        return existing.id;
      }
    }
    const sources = keyed.length > 0 ? modelSourcesOf(keyed) : await newModelSources(this.prisma, [{ connectionId, databaseName }]);
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.semanticModel.create({ data: { ...data, sources, createdByUserId: benchmarkUserId, ownerUserId: benchmarkUserId } });
      await syncElements(tx, created.id, null, checked.document, { origin: 'imported' });
      await recordModelCreated(tx, created.id, { action: 'created', actorUserId: userId });
      return created.id;
    }, BULK_TRANSACTION_OPTIONS);
  }

  private async ensureOntology(suite: LoadedSuite, rowId: string, semanticModelId: string, person: PersonActor): Promise<string> {
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { id: rowId } });
    const goldHash = hashSemanticModel(suite.manifest.buildSemanticModel());
    if (row?.ontologyId) {
      const existing = await this.prisma.ontology.findUnique({ where: { id: row.ontologyId } });
      if (existing) {
        if (existing.status === 'ready' && existing.sourceModelHash === goldHash) return existing.id;
        await this.rebuildOntology(existing.id, person.id);
        return existing.id;
      }
    }
    const created = await this.ontologies.create(
      {
        name: `Benchmark: ${suite.manifest.title}`,
        description: `Benchmark suite ${suite.manifest.key} (managed by the suite install; restore factory settings from the suite page)`,
        semanticModelId,
      },
      person,
    );
    // Off before anything else can see it: only the benchmark runner answers on it (§6)
    await this.prisma.ontology.update({ where: { id: created.id }, data: { dataAgentEnabled: false } });
    await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { ontologyId: created.id } });
    if (created.status !== 'ready') throw new SuiteStepError('ontology_failed', `Ontology creation failed: ${created.errorMessage ?? created.status}`);
    return created.id;
  }

  assertEmbeddingsAvailable(): void {
    try {
      this.embeddings.getProvider();
    } catch (error) {
      throw new SuiteStepError(
        'embeddings_unavailable',
        `Embeddings are unavailable (${errorText(error)}). The suite's ontology and verified examples need an embedding provider; configure one and press Retry.`,
      );
    }
  }

  /** OntologiesService logs a failed embedding run and goes on: here it is a failure, never a silent pass. */
  async assertOntologyEmbedded(ontologyId: string): Promise<void> {
    const { complete, counts } = embeddingCoverage(await this.neoOntology.getGroundingCatalog(ontologyId));
    if (!complete) {
      throw new SuiteStepError(
        'embeddings_incomplete',
        `The ontology was built without complete embeddings (${counts}). ` +
          'Check the embedding provider and press Retry.',
      );
    }
  }

  async lastValueIndexRefresh(ontologyId: string): Promise<number> {
    const status = await this.valueIndex.getStatus(ontologyId);
    return status.lastRefreshedAt ? Date.parse(status.lastRefreshedAt) : 0;
  }

  /**
   * Wait until a value index build newer than `since` has finished. Starts one
   * when none was scheduled. Off in system settings: nothing to wait for (the
   * suite page shows it) and false. A build that indexes no field fails the operation.
   */
  async waitForValueIndex(ontologyId: string, since: number, onPercent?: (percent: number) => void): Promise<boolean> {
    if (!(await this.valueIndex.getSettings()).enabled) {
      this.logger.warn(`Value index is switched off: ontology ${ontologyId} has none`);
      return false;
    }
    const started = Date.now();
    let kicked = false;
    for (;;) {
      const status = await this.valueIndex.getStatus(ontologyId);
      const last = status.lastRefreshedAt ? Date.parse(status.lastRefreshedAt) : 0;
      if (status.state === 'idle' && last > since) {
        if (status.fieldsIndexed === 0) {
          throw new SuiteStepError(
            'value_index_failed',
            'The value index indexed no field: check that the read-only login can read the suite tables, then press Retry',
          );
        }
        return true;
      }
      if (status.progress?.fieldsTotal) onPercent?.((status.progress.fieldsDone * 100) / status.progress.fieldsTotal);
      if (status.state === 'idle' && !kicked && Date.now() - started > 2000) {
        kicked = true;
        try {
          await this.valueIndex.refresh(ontologyId);
        } catch (error) {
          if (!(error instanceof ConflictException)) throw error;
        }
      }
      if (Date.now() - started > VALUE_INDEX_TIMEOUT_MS) {
        throw new SuiteStepError('value_index_failed', 'The value index build did not finish in time; press Retry');
      }
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }

  /**
   * DA4.17: a pack with a curated business layer replaces the seeded draft
   * with it, through `BusinessOntologyController.importPackLayer` (the code of
   * `POST /api/ontologies/:id/business/import`, same validation, audit and
   * projection refresh), as the admin who started the operation. A pack
   * without one keeps the seed.
   */
  private async importBusinessLayer(suite: LoadedSuite, ontologyId: string, person: PersonActor): Promise<void> {
    if (!suite.businessLayer) return;
    const importer: BusinessLayerImporter = this.moduleRef.get(BusinessOntologyController, { strict: false });
    await importSuiteBusinessLayer(importer, ontologyId, person, suite.businessLayer, (m) =>
      this.logger.log(`Benchmark suite ${suite.manifest.key}: ${m}`),
    );
  }

  private async syncExamples(suite: LoadedSuite, ontologyId: string, userId: string): Promise<void> {
    const writer = this.moduleRef.get(VerifiedQueriesController, { strict: false }) as unknown as VerifiedQueriesWriter;
    await syncVerifiedQueries(writer, ontologyId, userId, suite.verifiedQueries, (m) =>
      this.logger.log(`Benchmark suite ${suite.manifest.key}: ${m}`),
    );
  }

  async ensureBenchmarkUser(): Promise<string> {
    const user = await this.prisma.user.upsert({
      where: { email: BENCHMARK_USER_EMAIL },
      update: { isActive: true },
      create: { email: BENCHMARK_USER_EMAIL, providerDisplayName: 'Benchmark Runner', isActive: true },
    });
    return user.id;
  }

  // ─── Generated variant (BM.19) ────────────────────────────────────────────

  /**
   * Delete the generated variant: its ontology (Neo4j graph included, through
   * `OntologiesService.delete`) and its semantic model, and clear it on the
   * install row. Returns the ids it removed (null when there was none).
   */
  async removeGeneratedVariant(
    row: Pick<BenchmarkSuiteInstall, 'id' | 'generatedOntologyId' | 'generatedSemanticModelId'>,
    userId: string,
  ): Promise<{ ontologyId: string | null; semanticModelId: string | null }> {
    const current = await this.prisma.benchmarkSuiteInstall.findUnique({
      where: { id: row.id },
      select: { generatedOntologyId: true, generatedSemanticModelId: true },
    });
    const ontologyId = current?.generatedOntologyId ?? row.generatedOntologyId ?? null;
    const semanticModelId = current?.generatedSemanticModelId ?? row.generatedSemanticModelId ?? null;
    await this.deleteGeneratedArtifacts(ontologyId, semanticModelId, userId);
    if (current) {
      await this.prisma.benchmarkSuiteInstall.update({
        where: { id: row.id },
        data: noVariant(),
      });
    }
    return { ontologyId, semanticModelId };
  }

  /**
   * What a generation that was cut off left behind: the model of its run and
   * the ontology on it, which are not the variant in use. Null when nothing is
   * left. Another ontology on that model is somebody else's: 409.
   */
  async leftoverGeneration(
    row: Pick<BenchmarkSuiteInstall, 'generatedRunId' | 'generatedSemanticModelId'>,
  ): Promise<{ ontologyId: string | null; semanticModelId: string } | null> {
    if (!row.generatedRunId) return null;
    const run = await this.prisma.semanticModelRun.findUnique({ where: { id: row.generatedRunId }, select: { semanticModelId: true } });
    const semanticModelId = run?.semanticModelId;
    if (!semanticModelId || semanticModelId === row.generatedSemanticModelId) return null;
    const own = await this.prisma.ontology.findFirst({
      where: { semanticModelId, name: { startsWith: GENERATED_TITLE } },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    await this.assertOnlyOwnOntology(semanticModelId, own?.id ?? null);
    return { ontologyId: own?.id ?? null, semanticModelId };
  }

  /** Delete a generated ontology (graph included) and semantic model, when they exist. */
  async deleteGeneratedArtifacts(ontologyId: string | null, semanticModelId: string | null, userId: string): Promise<void> {
    await this.assertOnlyOwnOntology(semanticModelId, ontologyId);
    if (ontologyId && (await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } }))) {
      await this.ontologies.deleteAndWait(ontologyId, userId);
    }
    if (semanticModelId) {
      await this.modelDeletions.removeSemanticModelAndWait(semanticModelId, userId);
    }
  }

  /**
   * 409 `SEMANTIC_MODEL_IN_USE` when someone built another ontology on a model
   * of the suite (#746), and `RUN_IN_PROGRESS` while a run of it is live (#826):
   * checked before anything is removed.
   */
  async assertOnlyOwnOntology(semanticModelId: string | null, ontologyId: string | null): Promise<void> {
    if (!semanticModelId) return;
    await assertSemanticModelNotInUse(this.prisma, semanticModelId, ontologyId ? [ontologyId] : []);
    await assertNoLiveRun(this.prisma, semanticModelId);
  }

  /** 409 while the generated variant is being generated: the data and connection must stay. */
  assertNotGenerating(row: Pick<BenchmarkSuiteInstall, 'suiteKey' | 'generatedStatus'>): void {
    if (GENERATED_BUSY.includes(row.generatedStatus as GeneratedStatus)) {
      throw new ConflictException({
        code: 'SUITE_BUSY',
        message: `Benchmark suite "${row.suiteKey}" is ${row.generatedStatus === 'generating' ? 'generating' : 'removing'} its generated semantic model; wait for it to finish`,
      });
    }
  }

  // ─── Semantics ────────────────────────────────────────────────────────────

  private async semantics(suite: LoadedSuite, row: BenchmarkSuiteInstall) {
    const model = row.semanticModelId
      ? await this.prisma.semanticModel.findUnique({ where: { id: row.semanticModelId }, select: { model: true } })
      : null;
    const currentModel = model?.model ?? null;
    const examples = row.ontologyId
      ? await this.prisma.dataAgentVerifiedQuery.findMany({
          where: { ontologyId: row.ontologyId },
          select: { question: true, sql: true, notes: true, status: true },
        })
      : [];
    const ontology = row.ontologyId
      ? await this.prisma.ontology.findUnique({ where: { id: row.ontologyId }, select: { sourceModelHash: true } })
      : null;

    const currentModelHash = hashSemanticModel(currentModel);
    const currentExamplesHash = hashVerifiedExamples(examples);
    const factoryModel = suite.manifest.buildSemanticModel();
    const changes: SuiteChange[] = [
      ...diffSemanticModels(factoryModel, currentModel),
      ...diffVerifiedExamples(suite.verifiedQueries, examples),
    ];
    const factory =
      row.factoryModelHash === currentModelHash && row.factoryExamplesHash === currentExamplesHash && changes.length === 0;
    const ontologyOutOfDate: OntologyOutOfDateReason = !ontology
      ? null
      : !ontology.sourceModelHash
        ? 'build_not_recorded'
        : ontology.sourceModelHash !== currentModelHash
          ? 'model_changed'
          : null;
    return {
      state: (factory ? 'factory' : 'modified') as 'factory' | 'modified',
      currentModelHash,
      currentExamplesHash,
      changes,
      ontologyOutOfDate,
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * The suite database: the name recorded on the install row, else the name
   * for the pack (`BENCHMARK_DB_NAME`, plus `_<databaseSuffix>` for a pack
   * that has one, so suites never share a database or a login).
   */
  private database(name?: string, manifest?: BenchmarkPackManifest): SuiteDatabase {
    return new SuiteDatabase({
      host: this.config.get<string>('database.host') ?? 'localhost',
      port: this.config.get<number>('database.port') ?? 5432,
      user: this.config.get<string>('database.user') ?? 'postgres',
      password: this.config.get<string>('database.password') ?? '',
      ssl: this.config.get<boolean>('database.ssl') ?? false,
      knectaDatabase: this.config.get<string>('database.name') ?? 'appdb',
      database: name ?? suiteDatabaseName(this.config.get<string>('BENCHMARK_DB_NAME') ?? DEFAULT_BENCHMARK_DB_NAME, manifest),
    });
  }

  /**
   * A public pack (BM.21) has no gold model and its data comes from the
   * publisher's files: it is installed and removed only through
   * `/api/benchmarks/public-packs/:key` (`PublicPackService`).
   */
  private refusePublicPack(manifest: BenchmarkPackManifest, verb: string): void {
    if (manifest.publicPack) {
      throw new ConflictException({
        code: 'PUBLIC_PACK',
        message: `"${manifest.key}" is a public pack: it cannot be ${verb} as a built-in suite; install or remove it through /api/benchmarks/public-packs/${manifest.key}`,
      });
    }
  }

  private requireOntologiesWrite(user: RequestUser): void {
    if (!user.permissions?.includes(PERMISSIONS.ONTOLOGIES_WRITE)) {
      throw new ForbiddenException(
        'Installing or restoring a suite writes its verified examples as you: it also needs ontologies:write',
      );
    }
  }

  private async findRow(key: string): Promise<InstallRow | null> {
    this.registry.getManifest(key); // 404 for an unknown suite
    return this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key }, include: SUITE_JOBS_INCLUDE });
  }

  private async requireInstalled(key: string): Promise<InstallRow> {
    const row = await this.findRow(key);
    if (!row) throw new NotFoundException(`Benchmark suite "${key}" is not installed`);
    return row;
  }

  async assertNoLiveBenchmark(key: string): Promise<void> {
    const live = await this.prisma.benchmark.count({ where: { suiteKey: key, status: { in: LIVE_BENCHMARK } } });
    if (live > 0) {
      throw new ConflictException({
        code: 'BENCHMARK_RUNNING',
        message: `A benchmark on suite "${key}" is queued or running; wait for it or cancel it first`,
      });
    }
  }

  /** Moves the install to a busy status, or creates it, together with its job. 409 when it is busy already, here or in another process. */
  private async claim(
    kind: Operation,
    userId: string,
    key: string,
    row: BenchmarkSuiteInstall | null,
    status: SuiteInstallStatus,
    from: SuiteInstallStatus[],
    version?: string,
    steps?: readonly string[],
  ): Promise<{ row: BenchmarkSuiteInstall; job: SuiteJob; progress: JobProgressView | null }> {
    if (this.jobs.isRunning(key)) throw suiteBusy(key, row?.status ?? status);
    const claimRow = async (tx: Prisma.TransactionClient): Promise<BenchmarkSuiteInstall> => {
      if (!row) {
        try {
          return await tx.benchmarkSuiteInstall.create({ data: { suiteKey: key, suiteVersion: version!, status } });
        } catch (error) {
          this.logger.warn(`Could not create the install of suite ${key} (${errorKind(error)})`);
          throw suiteBusy(key, status);
        }
      }
      const { count } = await tx.benchmarkSuiteInstall.updateMany({
        where: { id: row.id, status: { in: from }, generatedStatus: { notIn: GENERATED_BUSY } },
        data: { status, errorMessage: null },
      });
      if (count === 0) throw suiteBusy(key, row.status);
      return { ...row, status, errorMessage: null };
    };
    return this.jobs.create(kind, userId, claimRow, steps);
  }

  private state(row: BenchmarkSuiteInstall | null, semantics: 'factory' | 'modified' | null): SuiteState {
    if (!row) return 'not_installed';
    if (row.status === 'ready') return semantics ?? 'factory';
    return row.status as SuiteInstallStatus;
  }

  private installView(row: BenchmarkSuiteInstall) {
    const [message, adminSql] = (row.errorMessage ?? '').split(ADMIN_SQL_MARKER);
    return {
      id: row.id,
      status: row.status as SuiteInstallStatus,
      suiteVersion: row.suiteVersion,
      connectionId: row.connectionId,
      semanticModelId: row.semanticModelId,
      ontologyId: row.ontologyId,
      databaseName: row.databaseName,
      dataFingerprint: row.dataFingerprint,
      factoryModelHash: row.factoryModelHash,
      factoryExamplesHash: row.factoryExamplesHash,
      errorMessage: row.errorMessage ? message : null,
      adminSql: adminSql ?? null,
      retryable: row.status === 'failed',
      installedAt: row.installedAt,
      restoredAt: row.restoredAt,
      updatedAt: row.updatedAt,
      generated: {
        status: (row.generatedStatus ?? 'none') as GeneratedStatus,
        semanticModelId: row.generatedSemanticModelId ?? null,
        ontologyId: row.generatedOntologyId ?? null,
        generatedAt: row.generatedAt ?? null,
        errorMessage: row.generatedErrorMessage ?? null,
      },
    };
  }

  /** The answer of an operation, with the progress of the job it started. */
  private statusView(row: BenchmarkSuiteInstall, progress: JobProgressView | null) {
    return {
      key: row.suiteKey,
      status: row.status as SuiteInstallStatus,
      progress,
      install: this.installView(row),
    };
  }

  private async valueIndexSummary(ontologyId: string) {
    const s = await this.valueIndex.getStatus(ontologyId);
    // Counts only: never a value
    return {
      enabled: s.enabled,
      state: s.state,
      lastRefreshedAt: s.lastRefreshedAt,
      fieldsIndexed: s.fieldsIndexed,
      fieldsSkipped: s.fieldsSkipped,
      valuesStored: s.valuesStored,
    };
  }

  private async audit(actorUserId: string, action: string, targetId: string, meta: Record<string, unknown>) {
    await this.prisma.auditEvent.create({
      data: { actorUserId, action, targetType: 'benchmark_suite', targetId, meta: meta as any },
    });
  }
}

const suiteBusy = (key: string, status: string) =>
  new ConflictException({ code: 'SUITE_BUSY', message: `Benchmark suite "${key}" is busy (${status})` });

const incomplete = () =>
  new ConflictException({ code: 'SUITE_INCOMPLETE', message: 'The install did not finish: press Retry on the install instead' });

/** The steps of a restore that keeps the generated variant. */
const INSTALL_STEP_KEYS = SUITE_JOB_STEPS.install.definitions.map(({ key }) => key);

/** One step of a removal: `skipped` when there was nothing to remove. */
export async function removalStep(job: SuiteJob, key: string, remove: () => Promise<boolean>): Promise<void> {
  await job.stepStarted(key);
  if (await remove()) await job.stepEnded(key, 'done');
  else await job.skip(key, 'nothing_to_delete');
}

/** Database of a further source of a suite. */
const partDatabaseName = (suiteDatabase: string, suffix: string | null | undefined): string => (suffix ? `${suiteDatabase}_${suffix}` : suiteDatabase);

/** One database keeps its own fingerprint. */
const combinedFingerprint = (parts: string[]): string =>
  parts.length === 1 ? parts[0] : `sha256:${createHash('sha256').update(parts.join('\n')).digest('hex')}`;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
