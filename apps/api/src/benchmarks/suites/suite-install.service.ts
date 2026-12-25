/**
 * Install, reload, restore and uninstall a built-in benchmark suite (BM.6,
 * #243; docs/specs/BENCHMARKS.md §4.2 and §5).
 *
 * Knecta has no job queue: each operation runs as an in-process background
 * task (as `ValueIndexService.scheduleRefresh` does) whose state lives in the
 * `benchmark_suite_installs` row. An operation interrupted by an API restart
 * is marked `failed` with a Retry in `onApplicationBootstrap`. Every step is
 * idempotent, so Retry runs the whole operation again.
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
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { createHash, randomBytes } from 'crypto';
import { Prisma, type BenchmarkSuiteInstall } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ConnectionsService } from '../../connections/connections.service';
import { WarehouseConnectionPool } from '../../connections/pool/warehouse-connection-pool.service';
import { OntologiesService } from '../../ontologies/ontologies.service';
import { NeoOntologyService } from '../../ontologies/neo-ontology.service';
import { ValueIndexService } from '../../ontologies/value-index/value-index.service';
import { EmbeddingService } from '../../embedding/embedding.service';
import { VerifiedQueriesController } from '../../ontologies/verified-queries/verified-queries.controller';
import { BusinessOntologyController } from '../../ontologies/business/business-ontology.controller';
import { addModelSources, clearModelSources, modelSourcesOf, newModelSources, setFirstSource } from '../../semantic-models/sources/source-rows';
import { lockModelUnlessDeleting } from '../../semantic-models/deletion/model-deletion-guard';
import { SemanticModelDeletionService } from '../../semantic-models/deletion/semantic-model-deletion.service';
import { BULK_TRANSACTION_OPTIONS } from '../../semantic-models/elements/element-batch';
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
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { RelationshipRecheckService } from '../../semantic-models/elements/relationship-recheck.service';
import { SuiteRegistry } from './suite-registry';
import { SuiteDatabase, SuitePrivilegeError } from './suite-database';
import { diffSemanticModels, diffVerifiedExamples, type SuiteChange } from './suite-changes';
import { syncVerifiedQueries, type VerifiedQueriesWriter } from './verified-queries';
import { importSuiteBusinessLayer, type BusinessLayerImporter } from './business-layer';
import { packParts, type PackPart } from './pack-sources';
import type { BenchmarkPackManifest, LoadedSuite } from './suite.types';

/** System user that owns benchmark chats (same as the command-line runner). */
export const BENCHMARK_USER_EMAIL = 'benchmark@knecta.local';
export const DEFAULT_BENCHMARK_DB_NAME = 'knecta_benchmark';

export type SuiteInstallStatus = 'installing' | 'ready' | 'failed' | 'restoring' | 'reloading';
/** Status of the generated variant (BM.19). */
export type GeneratedStatus = 'none' | 'generating' | 'ready' | 'failed';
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
type Operation = 'install' | 'restore' | 'reload_data';

const BUSY: SuiteInstallStatus[] = ['installing', 'restoring', 'reloading'];
const LIVE_BENCHMARK = ['queued', 'running'];
/** Separates the message from the administrator SQL in `error_message`. */
export const ADMIN_SQL_MARKER = '\n\n-- SQL for a PostgreSQL administrator --\n';
const VALUE_INDEX_TIMEOUT_MS = 10 * 60 * 1000;

/** Database of a suite: `base`, or `<base>_<databaseSuffix>` for a pack with a suffix. */
export function suiteDatabaseName(base: string, manifest?: Pick<BenchmarkPackManifest, 'databaseSuffix'>): string {
  return manifest?.databaseSuffix ? `${base}_${manifest.databaseSuffix}` : base;
}

/** Why the ontology no longer matches its semantic model. */
export type OntologyOutOfDateReason = 'model_changed' | 'build_not_recorded' | null;

@Injectable()
export class SuiteInstallService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SuiteInstallService.name);
  /** Operations running in this process, by suite key. */
  private readonly jobs = new Map<string, Promise<void>>();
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
    @Optional() modelDeletions?: SemanticModelDeletionService,
  ) {
    this.modelDeletions = modelDeletions ?? new SemanticModelDeletionService(prisma);
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /** An operation that was running when the API stopped cannot finish: fail it with a Retry. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const result = await this.prisma.benchmarkSuiteInstall.updateMany({
        where: { status: { in: BUSY } },
        data: { status: 'failed', errorMessage: 'Interrupted by an API restart. Press Retry to run it again.' },
      });
      if (result.count > 0) this.logger.warn(`Marked ${result.count} interrupted suite operation(s) failed`);
    } catch (error) {
      this.logger.warn(`Could not check for interrupted suite operations: ${errorText(error)}`);
    }
  }

  /** True while an install, reload or restore of the suite runs in this process. */
  isBusy(key: string): boolean {
    return this.jobs.has(key);
  }

  /** Resolves when the suite's running operation (if any) ends. For tests and shutdown. */
  async waitForIdle(key: string): Promise<void> {
    await this.jobs.get(key);
  }

  // ─── Reads ────────────────────────────────────────────────────────────────

  async list() {
    const rows = await this.prisma.benchmarkSuiteInstall.findMany();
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
    let row = await this.findRow(key);
    if (row?.status === 'ready') return this.statusView(row);
    if (row) {
      row = await this.claim(row, 'installing', ['failed']);
    } else {
      try {
        row = await this.prisma.benchmarkSuiteInstall.create({
          data: { suiteKey: key, suiteVersion: String(suite.manifest.version), status: 'installing' },
        });
      } catch {
        throw new ConflictException({ code: 'SUITE_BUSY', message: `Benchmark suite "${key}" is already being installed` });
      }
    }
    this.launch(key, 'install', user.id, () => this.runInstall(suite, row!.id, user.id));
    return this.statusView(row);
  }

  /** `POST /suites/:key/reload-data` (202): re-create the data from the pack. */
  async reloadData(key: string, user: RequestUser) {
    const suite = this.registry.load(key);
    this.refusePublicPack(suite.manifest, 'reloaded');
    this.requireOntologiesWrite(user);
    const row = await this.requireInstalled(key);
    await this.assertNoLiveBenchmark(key);
    this.assertNotGenerating(row);
    const claimed = await this.claim(row, 'reloading', ['ready', 'failed']);
    this.launch(key, 'reload_data', user.id, () => this.runReload(suite, claimed));
    return this.statusView(claimed);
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
      throw new ConflictException({ code: 'SUITE_INCOMPLETE', message: 'The install did not finish: press Retry on the install instead' });
    }
    await this.assertNoLiveBenchmark(key);
    this.assertNotGenerating(row);
    const removeGenerated = options.removeGenerated === true;
    if (removeGenerated) await this.assertOnlyOwnOntology(row.generatedSemanticModelId, row.generatedOntologyId);
    const claimed = await this.claim(row, 'restoring', ['ready', 'failed']);
    this.launch(key, 'restore', user.id, () => this.runRestore(suite, claimed, user.id, removeGenerated));
    return this.statusView(claimed);
  }

  /**
   * `DELETE /suites/:key`: drop the database and its login, delete the
   * connection, model and ontology (Neo4j graph included), and the generated
   * variant's model and ontology (BM.19). Benchmark rows are kept. Synchronous.
   */
  async uninstall(key: string, user: RequestUser) {
    const suite = this.registry.load(key);
    this.refusePublicPack(suite.manifest, 'uninstalled');
    const row = await this.requireInstalled(key);
    await this.assertNoLiveBenchmark(key);
    if (this.jobs.has(key) || BUSY.includes(row.status as SuiteInstallStatus)) {
      throw new ConflictException({ code: 'SUITE_BUSY', message: `Benchmark suite "${key}" is busy (${row.status})` });
    }
    this.assertNotGenerating(row);
    // Before anything is removed: a model someone else built on this connection stops the uninstall
    if (row.connectionId) {
      const own = [row.semanticModelId, row.generatedSemanticModelId].filter((id): id is string => !!id);
      await this.connections.assertNotInUse(row.connectionId, own);
    }
    // #649: the other connections of the suite, by the login that only its install creates
    const [first, ...others] = this.partsOf(suite, row.databaseName ?? undefined);
    const otherConnections: string[] = [];
    for (const { db } of others) {
      const id = await this.connectionOf(db);
      if (!id) continue;
      await this.connections.assertNotInUse(id, row.semanticModelId ? [row.semanticModelId] : []);
      otherConnections.push(id);
    }

    await this.assertOnlyOwnOntology(row.semanticModelId, row.ontologyId);

    const generated = await this.removeGeneratedVariant(row, user.id);

    if (row.ontologyId && (await this.prisma.ontology.findUnique({ where: { id: row.ontologyId }, select: { id: true } }))) {
      await this.ontologies.deleteAndWait(row.ontologyId, user.id);
    }
    if (row.semanticModelId) {
      await this.modelDeletions.removeSemanticModelAndWait(row.semanticModelId, user.id);
    }
    if (row.connectionId && (await this.prisma.dataConnection.findUnique({ where: { id: row.connectionId }, select: { id: true } }))) {
      await this.connections.delete(row.connectionId, user.id);
    }
    for (const id of otherConnections) await this.connections.delete(id, user.id);
    for (const { db } of [first, ...others]) await db.dropAll();
    await this.prisma.benchmarkSuiteInstall.delete({ where: { id: row.id } });
    await this.audit(user.id, 'benchmark.suite_uninstalled', row.id, {
      suiteKey: key,
      suiteVersion: suite.manifest.version,
      ontologyId: row.ontologyId,
      semanticModelId: row.semanticModelId,
      connectionId: row.connectionId,
      generatedOntologyId: generated.ontologyId,
      generatedSemanticModelId: generated.semanticModelId,
      outcome: 'uninstalled',
    });
    return { key, uninstalled: true };
  }

  // ─── Background tasks ─────────────────────────────────────────────────────

  private launch(key: string, op: Operation, userId: string, task: () => Promise<void>): void {
    const run = task()
      .catch(async (error) => {
        const message =
          error instanceof SuitePrivilegeError ? `${error.message}${ADMIN_SQL_MARKER}${error.adminSql}` : errorText(error);
        this.logger.error(`Benchmark suite ${key}: ${op} failed: ${error instanceof SuitePrivilegeError ? error.message : message}`);
        await this.prisma.benchmarkSuiteInstall
          .updateMany({ where: { suiteKey: key }, data: { status: 'failed', errorMessage: message.slice(0, 8000) } })
          .catch((e) => this.logger.error(`Could not record the failure of ${op} on ${key}: ${errorText(e)}`));
        const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key } }).catch(() => null);
        if (row && op !== 'reload_data') {
          await this.audit(userId, op === 'install' ? 'benchmark.suite_installed' : 'benchmark.suite_restored', row.id, {
            suiteKey: key,
            outcome: 'failed',
            reason: error instanceof SuitePrivilegeError ? 'insufficient_privilege' : 'error',
          }).catch(() => undefined);
        }
      })
      .finally(() => this.jobs.delete(key));
    this.jobs.set(key, run);
  }

  private async runInstall(suite: LoadedSuite, rowId: string, userId: string): Promise<void> {
    const { manifest } = suite;
    const key = manifest.key;
    // Embeddings are part of the ontology and of every verified example: without
    // them the suite cannot be what it claims to be, so stop before creating anything.
    this.assertEmbeddingsAvailable();

    const parts = this.partsOf(suite);
    for (const { db } of parts) await db.assertPrivileges();
    await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { databaseName: parts[0].db.databaseName } });

    const connections: SuiteConnection[] = [];
    const fingerprints: string[] = [];
    for (const { part, db } of parts) {
      // 1. Database, schema, data, fingerprint
      await db.ensureDatabase();
      const rows = await db.loadData(part.manifest, part.schemaSql);
      this.logger.log(`Benchmark suite ${key}: loaded ${rows} rows into ${db.databaseName}`);

      // 2. Read-only login and a system connection that uses it
      const password = randomBytes(24).toString('hex');
      await db.ensureReadOnlyRole(part.manifest.schemaName, password);
      await db.verifyReadOnlyLogin(part.manifest.schemaName, part.manifest.tableOrder[0], password);
      fingerprints.push(await db.fingerprint(part.manifest));
      const id = await this.ensureConnection(suite, rowId, part, db, password, userId);
      connections.push({ key: part.key, connectionId: id, databaseName: db.databaseName });
      // Recorded at once, so a retry after a later failure finds it
      const data = { connectionId: connections[0].connectionId, dataFingerprint: combinedFingerprint(fingerprints) };
      await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data });
    }
    const { connectionId } = connections[0];

    // 3. Gold semantic model (status ready)
    const benchmarkUser = await this.ensureBenchmarkUser();
    const semanticModelId = await this.ensureGoldModel(suite, rowId, connections, benchmarkUser);
    await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { semanticModelId } });
    await this.proveCrossingRelationships(suite, semanticModelId, userId);

    // 4. Ontology through OntologiesService (graph + embeddings), switched off at once
    const ontologyId = await this.ensureOntology(suite, rowId, semanticModelId, userId);
    await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { ontologyId } });
    await this.assertOntologyEmbedded(ontologyId);
    // 4b. The pack's curated business layer (DA4.17), through the business import
    await this.importBusinessLayer(suite, ontologyId, userId);

    // 5. Value index, then the verified examples (dry run on the read-only login)
    const since = await this.lastValueIndexRefresh(ontologyId);
    await this.waitForValueIndex(ontologyId, since);
    await this.syncExamples(suite, ontologyId, userId);

    const row = await this.prisma.benchmarkSuiteInstall.update({
      where: { id: rowId },
      data: {
        status: 'ready',
        suiteVersion: String(manifest.version),
        factoryModelHash: hashSemanticModel(manifest.buildSemanticModel()),
        factoryExamplesHash: hashVerifiedExamples(suite.verifiedQueries),
        errorMessage: null,
        installedAt: new Date(),
      },
    });
    await this.audit(userId, 'benchmark.suite_installed', row.id, {
      suiteKey: key,
      suiteVersion: manifest.version,
      connectionId,
      semanticModelId,
      ontologyId,
      outcome: 'ready',
    });
    this.logger.log(`Benchmark suite ${key} installed (ontology ${ontologyId})`);
  }

  private async runReload(suite: LoadedSuite, row: BenchmarkSuiteInstall): Promise<void> {
    const { manifest } = suite;
    const dataFingerprint = await this.reloadParts(suite, row);
    if (row.ontologyId) {
      const since = await this.lastValueIndexRefresh(row.ontologyId);
      await this.valueIndex.scheduleRefresh(row.ontologyId);
      await this.waitForValueIndex(row.ontologyId, since);
    }
    await this.prisma.benchmarkSuiteInstall.update({
      where: { id: row.id },
      data: { status: 'ready', dataFingerprint, errorMessage: null },
    });
    this.logger.log(`Benchmark suite ${manifest.key}: data reloaded`);
  }

  private async runRestore(
    suite: LoadedSuite,
    row: BenchmarkSuiteInstall,
    userId: string,
    removeGenerated = false,
  ): Promise<void> {
    const { manifest } = suite;
    const ontologyId = row.ontologyId!;
    const semanticModelId = row.semanticModelId!;
    this.assertEmbeddingsAvailable();

    // Gold model back in place (same row, same id)
    const gold = manifest.buildSemanticModel();
    const stats = computeModelStats(gold as unknown as Record<string, unknown>);
    // Stored as a conforming Ossie document (SMQ.4); the hash and the
    // factory comparison do not see the normalization.
    const checked = this.checkGold(manifest.key, gold);
    await this.prisma.$transaction(async (tx) => {
      await lockModelUnlessDeleting(tx, semanticModelId);
      const previous = await tx.semanticModel.findUnique({ where: { id: semanticModelId }, select: { model: true } });
      await tx.semanticModel.update({
        where: { id: semanticModelId },
        data: {
          model: checked.document as any,
          status: 'ready',
          description: gold.semantic_model[0].description,
          ...stats,
          ...ossieSpecColumns(checked),
        },
      });
      // SMQ.5: element rows follow the stored document
      await syncElements(tx, semanticModelId, previous?.model ?? null, checked.document, { origin: 'imported' });
    }, BULK_TRANSACTION_OPTIONS);

    // Data from the pack, grants again (the tables are new)
    const dataFingerprint = await this.reloadParts(suite, row);
    await this.proveCrossingRelationships(suite, semanticModelId, userId);

    // Ontology rebuilt in place: same id, availability switch untouched
    const since = await this.lastValueIndexRefresh(ontologyId);
    const rebuilt: { status: string; errorMessage?: string | null } = await this.ontologies.rebuild(ontologyId, userId);
    if (rebuilt.status !== 'ready') throw new Error(`Ontology rebuild failed: ${rebuilt.errorMessage ?? rebuilt.status}`);
    await this.assertOntologyEmbedded(ontologyId);
    await this.importBusinessLayer(suite, ontologyId, userId);
    await this.waitForValueIndex(ontologyId, since);
    await this.syncExamples(suite, ontologyId, userId);

    // The generated variant stays unless asked: it cost tokens and the data is the same pack
    const generated = removeGenerated ? await this.removeGeneratedVariant(row, userId) : null;

    const updated = await this.prisma.benchmarkSuiteInstall.update({
      where: { id: row.id },
      data: {
        // A restore reloads the current pack, so it records that pack's version
        suiteVersion: String(manifest.version),
        status: 'ready',
        dataFingerprint,
        factoryModelHash: hashSemanticModel(gold),
        factoryExamplesHash: hashVerifiedExamples(suite.verifiedQueries),
        errorMessage: null,
        restoredAt: new Date(),
      },
    });
    await this.audit(userId, 'benchmark.suite_restored', updated.id, {
      suiteKey: manifest.key,
      suiteVersion: manifest.version,
      ontologyId,
      semanticModelId,
      generatedRemoved: generated !== null,
      outcome: 'ready',
    });
    this.logger.log(`Benchmark suite ${manifest.key} restored to factory settings`);
  }

  // ─── Steps ────────────────────────────────────────────────────────────────

  /** The databases of a suite. `name`: the suite database recorded on the install row. */
  private partsOf(suite: LoadedSuite, name?: string): SuitePart[] {
    const main = this.database(name, suite.manifest);
    return packParts(suite).map((part) => ({
      part,
      db: part.suffix ? this.database(partDatabaseName(main.databaseName, part.suffix)) : main,
    }));
  }

  /** The data of every database from the pack again, with its grants (the tables are new); the new data fingerprint. */
  private async reloadParts(suite: LoadedSuite, row: BenchmarkSuiteInstall): Promise<string> {
    const parts = this.partsOf(suite, row.databaseName ?? undefined);
    for (const { db } of parts) await db.assertPrivileges();
    const fingerprints: string[] = [];
    for (const { part, db } of parts) {
      await db.ensureDatabase();
      await db.loadData(part.manifest, part.schemaSql);
      await db.grantSelect(part.manifest.schemaName);
      fingerprints.push(await db.fingerprint(part.manifest));
      const connectionId = part.suffix ? await this.connectionOf(db) : row.connectionId;
      if (connectionId) await this.warehousePool?.evict(connectionId);
    }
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
  private async proveCrossingRelationships(suite: LoadedSuite, semanticModelId: string, userId: string): Promise<void> {
    const names = suite.manifest.sources?.crossingRelationships ?? [];
    if (names.length === 0) return;
    const recheck = this.moduleRef.get(RelationshipRecheckService, { strict: false });
    for (const name of names) {
      const where = { semanticModelId, kind: 'relationship' as const, key: name };
      const element = await this.prisma.semanticModelElement.findFirst({ where, select: { id: true } });
      const model = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { modelVersion: true } });
      if (!element || !model) throw new Error(`The gold model has no relationship ${name}`);
      await recheck.recheck(semanticModelId, element.id, model.modelVersion, userId);
      const after = await this.prisma.semanticModelElement.findFirst({ where, select: { checkStatus: true, reasonCode: true } });
      if (after?.checkStatus !== 'passed') {
        throw new Error(`The relationship ${name} between the suite's connections was not confirmed (${after?.reasonCode ?? after?.checkStatus ?? 'unknown'})`);
      }
    }
  }

  private async ensureConnection(
    suite: LoadedSuite,
    rowId: string,
    part: PackPart,
    db: SuiteDatabase,
    password: string,
    userId: string,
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
        await this.connections.update(existing.id, dto, userId);
        return existing.id;
      }
    }
    const created = await this.connections.create(dto, userId);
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
        await this.prisma.$transaction(async (tx) => {
          await lockModelUnlessDeleting(tx, existing.id);
          await tx.semanticModel.update({ where: { id: existing.id }, data });
          if (keyed.length > 0) {
            await clearModelSources(tx, existing.id);
            await addModelSources(tx, existing.id, keyed);
          } else {
            await setFirstSource(tx, existing.id, { connectionId, databaseName });
          }
          await syncElements(tx, existing.id, existing.model, checked.document, { origin: 'imported' });
        }, BULK_TRANSACTION_OPTIONS);
        return existing.id;
      }
    }
    const sources = keyed.length > 0 ? modelSourcesOf(keyed) : await newModelSources(this.prisma, [{ connectionId, databaseName }]);
    const created = await this.prisma.semanticModel.create({ data: { ...data, sources, createdByUserId: benchmarkUserId } });
    await syncElements(this.prisma, created.id, null, checked.document, { origin: 'imported' });
    return created.id;
  }

  private async ensureOntology(suite: LoadedSuite, rowId: string, semanticModelId: string, userId: string): Promise<string> {
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { id: rowId } });
    const goldHash = hashSemanticModel(suite.manifest.buildSemanticModel());
    if (row?.ontologyId) {
      const existing = await this.prisma.ontology.findUnique({ where: { id: row.ontologyId } });
      if (existing) {
        if (existing.status === 'ready' && existing.sourceModelHash === goldHash) return existing.id;
        const rebuilt: { status: string; errorMessage?: string | null } = await this.ontologies.rebuild(existing.id, userId);
        if (rebuilt.status !== 'ready') throw new Error(`Ontology rebuild failed: ${rebuilt.errorMessage ?? rebuilt.status}`);
        return existing.id;
      }
    }
    const created = await this.ontologies.create(
      {
        name: `Benchmark: ${suite.manifest.title}`,
        description: `Benchmark suite ${suite.manifest.key} (managed by the suite install; restore factory settings from the suite page)`,
        semanticModelId,
      },
      userId,
    );
    // Off before anything else can see it: only the benchmark runner answers on it (§6)
    await this.prisma.ontology.update({ where: { id: created.id }, data: { dataAgentEnabled: false } });
    await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { ontologyId: created.id } });
    if (created.status !== 'ready') throw new Error(`Ontology creation failed: ${created.errorMessage ?? created.status}`);
    return created.id;
  }

  assertEmbeddingsAvailable(): void {
    try {
      this.embeddings.getProvider();
    } catch (error) {
      throw new Error(
        `Embeddings are unavailable (${errorText(error)}). The suite's ontology and verified examples need an embedding provider; configure one and press Retry.`,
      );
    }
  }

  /** OntologiesService logs a failed embedding run and goes on: here it is a failure, never a silent pass. */
  async assertOntologyEmbedded(ontologyId: string): Promise<void> {
    const catalog = await this.neoOntology.getGroundingCatalog(ontologyId);
    const datasets = catalog.datasets.length;
    const embedded = catalog.datasets.filter((d) => d.embedded).length;
    if (datasets === 0 || embedded < datasets || catalog.embeddedFieldCount < catalog.fieldCount) {
      throw new Error(
        `The ontology was built without complete embeddings (${embedded}/${datasets} datasets, ${catalog.embeddedFieldCount}/${catalog.fieldCount} fields). ` +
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
   * suite page shows it). A build that indexes no field fails the operation.
   */
  async waitForValueIndex(ontologyId: string, since: number): Promise<void> {
    if (!(await this.valueIndex.getSettings()).enabled) {
      this.logger.warn(`Value index is switched off: ontology ${ontologyId} has none`);
      return;
    }
    const started = Date.now();
    let kicked = false;
    for (;;) {
      const status = await this.valueIndex.getStatus(ontologyId);
      const last = status.lastRefreshedAt ? Date.parse(status.lastRefreshedAt) : 0;
      if (status.state === 'idle' && last > since) {
        if (status.fieldsIndexed === 0) {
          throw new Error('The value index indexed no field: check that the read-only login can read the suite tables, then press Retry');
        }
        return;
      }
      if (status.state === 'idle' && !kicked && Date.now() - started > 2000) {
        kicked = true;
        try {
          await this.valueIndex.refresh(ontologyId);
        } catch (error) {
          if (!(error instanceof ConflictException)) throw error;
        }
      }
      if (Date.now() - started > VALUE_INDEX_TIMEOUT_MS) throw new Error('The value index build did not finish in time; press Retry');
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }

  /**
   * DA4.17: a pack with a curated business layer replaces the seeded draft
   * with it, through `BusinessOntologyController.import` (the code of
   * `POST /api/ontologies/:id/business/import`, same validation, audit and
   * projection refresh), as the admin who started the operation. A pack
   * without one keeps the seed.
   */
  private async importBusinessLayer(suite: LoadedSuite, ontologyId: string, userId: string): Promise<void> {
    if (!suite.businessLayer) return;
    const importer = this.moduleRef.get(BusinessOntologyController, { strict: false }) as unknown as BusinessLayerImporter;
    await importSuiteBusinessLayer(importer, ontologyId, userId, suite.businessLayer, (m) =>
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
        data: {
          generatedStatus: 'none',
          generatedOntologyId: null,
          generatedSemanticModelId: null,
          generatedRunId: null,
          generatedCacheKey: null,
          generatedSettings: Prisma.DbNull,
          generatedScore: Prisma.DbNull,
          generatedErrorMessage: null,
          generatedAt: null,
        },
      });
    }
    return { ontologyId, semanticModelId };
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
  private async assertOnlyOwnOntology(semanticModelId: string | null, ontologyId: string | null): Promise<void> {
    if (!semanticModelId) return;
    await assertSemanticModelNotInUse(this.prisma, semanticModelId, ontologyId ? [ontologyId] : []);
    await assertNoLiveRun(this.prisma, semanticModelId);
  }

  /** 409 while the generated variant is being generated: the data and connection must stay. */
  assertNotGenerating(row: Pick<BenchmarkSuiteInstall, 'suiteKey' | 'generatedStatus'>): void {
    if (row.generatedStatus === 'generating') {
      throw new ConflictException({
        code: 'SUITE_BUSY',
        message: `Benchmark suite "${row.suiteKey}" is generating its semantic model; wait for it to finish`,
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

  private async findRow(key: string): Promise<BenchmarkSuiteInstall | null> {
    this.registry.getManifest(key); // 404 for an unknown suite
    return this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key } });
  }

  private async requireInstalled(key: string): Promise<BenchmarkSuiteInstall> {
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

  /** Move the row to a busy status, atomically; 409 when it is busy already. */
  private async claim(
    row: BenchmarkSuiteInstall,
    status: SuiteInstallStatus,
    from: SuiteInstallStatus[],
  ): Promise<BenchmarkSuiteInstall> {
    if (this.jobs.has(row.suiteKey)) {
      throw new ConflictException({ code: 'SUITE_BUSY', message: `Benchmark suite "${row.suiteKey}" is busy (${row.status})` });
    }
    const claimed = await this.prisma.benchmarkSuiteInstall.updateMany({
      where: { id: row.id, status: { in: from } },
      data: { status, errorMessage: null },
    });
    if (claimed.count === 0) {
      throw new ConflictException({ code: 'SUITE_BUSY', message: `Benchmark suite "${row.suiteKey}" is busy (${row.status})` });
    }
    return { ...row, status, errorMessage: null };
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

  private statusView(row: BenchmarkSuiteInstall) {
    return { key: row.suiteKey, status: row.status as SuiteInstallStatus, install: this.installView(row) };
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

/** Database of a further source of a suite. */
const partDatabaseName = (suiteDatabase: string, suffix: string | null | undefined): string => (suffix ? `${suiteDatabase}_${suffix}` : suiteDatabase);

/** One database keeps its own fingerprint. */
const combinedFingerprint = (parts: string[]): string =>
  parts.length === 1 ? parts[0] : `sha256:${createHash('sha256').update(parts.join('\n')).digest('hex')}`;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
