/**
 * Optional public packs: list, download and install, uninstall (BM.21, #258;
 * docs/specs/BENCHMARKS.md §4.6).
 *
 * - `list` shows, before anything is downloaded, each pack's source, licence,
 *   files with their sizes and whether their checksums are known, the
 *   grading rule, the hints and the sample, and what blocks an install.
 * - `install` runs only on an administrator's request that acknowledges the
 *   source and licence. In the background (state in the
 *   `benchmark_suite_installs` row, as a built-in install): download each
 *   file and verify its SHA-256 (a mismatch aborts), read the pack, load it
 *   into `<BENCHMARK_DB_NAME>_<suffix>`, create the read-only login and the
 *   system connection, run every gold SQL once on that login (a query that
 *   fails or returns more rows than a trial may compare is excluded with
 *   the reason), store `prepared.json` and register the suite. It has no
 *   gold model: semantics are generated (`POST /suites/:key/generated`).
 * - Nothing downloads at build or start time. At start-up, an installed pack
 *   whose `prepared.json` is present is registered again; one whose files
 *   are gone is marked failed with a Retry.
 *
 * Logs and audit meta hold ids, counts, hosts and outcomes: never data, SQL
 * or a question.
 */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Client } from 'pg';
import type { BenchmarkSuiteInstall, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JobRunner } from '../../common/jobs/job-runner';
import { errorKind } from '../../common/utils/error-kind';
import { ConnectionsService } from '../../connections/connections.service';
import { WarehouseConnectionPool } from '../../connections/pool/warehouse-connection-pool.service';
import type { PersonActor } from '../../access/access-actor';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { SuiteRegistry } from '../suites/suite-registry';
import { SuiteDatabase, quoteIdent } from '../suites/suite-database';
import {
  ADMIN_SQL_MARKER,
  DEFAULT_BENCHMARK_DB_NAME,
  failInterruptedInstall,
  installErrorMessage,
  removalStep,
  SuiteInstallService,
} from '../suites/suite-install.service';
import { SuiteStepError, suiteErrorCode } from '../suites/suite-job-steps';
import { endSuiteJob, SUITE_JOBS_INCLUDE, SuiteJobs, suiteProgress, type SuiteJob } from '../suites/suite-jobs';
import { TRIAL_RESULT_ROW_CAP } from '../trials/trial-executor.service';
import { gradingRuleInfo } from '../grading/pack-rules';
import { PUBLIC_PACKS } from './adapters';
import { ChecksumMismatchError, ChecksumUnknownError, checksumEnvVar, downloadVerified, expectedChecksum, sha256OfFile } from './download';
import { fingerprintSchema, loadPublicPack } from './public-pack-loader';
import { PREPARED_FORMAT, SAMPLE_SEED, questionId, readPrepared, selectPackQuestions, toLoadedSuite, writePrepared, type PreparedPack } from './prepared-pack';
import type { ExcludedQuestion, PublicPackAdapter } from './public-pack.types';
import type { BenchmarkQuestion } from '../suites/questions';

/** Replaces the catalogue (tests). */
export const PUBLIC_PACK_ADAPTERS = Symbol('PUBLIC_PACK_ADAPTERS');

export interface InstallPublicPackOptions {
  /** Number of questions of the stratified sample; null installs all of them. Default: the pack's default sample. */
  sampleSize?: number | null;
}

/** Statement time limit of the gold SQL check, per query. */
const GOLD_CHECK_TIMEOUT_MS = 60_000;

@Injectable()
export class PublicPackService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PublicPackService.name);
  private readonly adapters: ReadonlyMap<string, PublicPackAdapter>;
  private readonly jobs: SuiteJobs;
  /** Replaces `fetch` (tests). */
  fetchImpl?: Parameters<typeof downloadVerified>[2]['fetchImpl'];

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly registry: SuiteRegistry,
    private readonly suites: SuiteInstallService,
    private readonly connections: ConnectionsService,
    @Optional() @Inject(PUBLIC_PACK_ADAPTERS) adapters?: readonly PublicPackAdapter[],
    @Optional() private readonly warehousePool?: WarehouseConnectionPool,
    @Optional() runner?: JobRunner,
  ) {
    this.adapters = new Map((adapters ?? PUBLIC_PACKS).map((a) => [a.key, a]));
    this.jobs = new SuiteJobs(prisma, runner ?? new JobRunner(), {
      name: 'benchmark_public_pack',
      noun: 'public pack operations',
      slot: 'suite',
      kinds: ['pack_install', 'pack_uninstall'],
      // The registry knows a pack only once it is installed
      title: (key) => this.adapter(key).title,
      interrupted: (tx, { installId }) => failInterruptedInstall(tx, installId),
    });
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /** Register installed packs again; nothing is downloaded. */
  async onApplicationBootstrap(): Promise<void> {
    for (const adapter of this.adapters.values()) {
      try {
        const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: adapter.key } });
        if (row?.status !== 'ready') continue;
        const prepared = readPrepared(this.packDir(adapter.key));
        if (prepared && prepared.version === adapter.version) {
          this.registry.register(toLoadedSuite(prepared, this.packDir(adapter.key), adapter.databaseSuffix));
        } else {
          // Only while it is ready: another process can have started an operation since
          await this.prisma.benchmarkSuiteInstall.updateMany({
            where: { id: row.id, status: 'ready' },
            data: {
              status: 'failed',
              errorMessage: `The prepared files of public pack ${adapter.key} are missing or from another version (${this.packDir(adapter.key)}). Install it again.`,
            },
          });
          this.logger.warn(`Public pack ${adapter.key}: prepared files missing; marked failed`);
        }
      } catch (error) {
        this.logger.warn(`Public pack ${adapter.key}: could not register at start-up: ${errorText(error)}`);
      }
    }
  }

  async waitForIdle(key: string): Promise<void> {
    await this.jobs.waitForIdle(key);
  }

  // ─── Reads ────────────────────────────────────────────────────────────────

  /** `GET /api/benchmarks/public-packs`: what each pack is and what installing it means. */
  async list() {
    const rows = await this.prisma.benchmarkSuiteInstall.findMany({
      where: { suiteKey: { in: [...this.adapters.keys()] } },
      include: SUITE_JOBS_INCLUDE,
    });
    const byKey = new Map(rows.map((r) => [r.suiteKey, r]));
    return [...this.adapters.values()].map((a) => this.view(a, byKey.get(a.key) ?? null));
  }

  async get(key: string) {
    const adapter = this.adapter(key);
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key }, include: SUITE_JOBS_INCLUDE });
    return this.view(adapter, row);
  }

  private view(adapter: PublicPackAdapter, row: Prisma.BenchmarkSuiteInstallGetPayload<{ include: typeof SUITE_JOBS_INCLUDE }> | null) {
    const dir = this.packDir(adapter.key);
    const blockers: string[] = [];
    const artifacts = adapter.artifacts.map((artifact) => {
      let checksum: { known: boolean; source: 'pinned' | 'override' | null; envVar: string };
      try {
        checksum = { known: true, source: expectedChecksum(adapter, artifact).source, envVar: checksumEnvVar(adapter.key, artifact.id) };
      } catch (error) {
        checksum = { known: false, source: null, envVar: checksumEnvVar(adapter.key, artifact.id) };
        blockers.push(errorText(error));
      }
      return {
        id: artifact.id,
        fileName: artifact.fileName,
        description: artifact.description,
        url: artifact.url,
        host: new URL(artifact.url).host,
        sizeBytes: artifact.sizeBytes,
        sha256: artifact.sha256,
        checksum,
        downloaded: fs.existsSync(path.join(dir, artifact.fileName)),
      };
    });
    const suppliedFiles = adapter.suppliedFiles.map((f) => {
      const present = fs.existsSync(path.join(dir, f.fileName));
      if (!present) blockers.push(`${f.fileName} is missing from ${dir}: ${f.howToObtain}`);
      return { ...f, present, path: path.join(dir, f.fileName) };
    });
    const prepared = row?.status === 'ready' ? readPrepared(dir) : null;
    const state = !row ? 'not_installed' : ['ready', 'failed', 'uninstalling'].includes(row.status) ? row.status : 'installing';
    const [message, adminSql] = (row?.errorMessage ?? '').split(ADMIN_SQL_MARKER);
    return {
      key: adapter.key,
      version: adapter.version,
      title: adapter.title,
      description: adapter.description,
      source: adapter.source,
      artifacts,
      downloadBytes: adapter.artifacts.reduce((n, a) => n + a.sizeBytes, 0),
      suppliedFiles,
      folder: dir,
      gradingRule: gradingRuleInfo(adapter.gradingRule),
      hints: adapter.hints,
      sampling: adapter.sampling,
      expected: adapter.expected,
      databaseName: suiteDbName(this.config.get<string>('BENCHMARK_DB_NAME') ?? DEFAULT_BENCHMARK_DB_NAME, adapter.databaseSuffix),
      blockers,
      state,
      /** The steps of the latest install or uninstall (#829); null when none was recorded. */
      progress: suiteProgress(row, 'suite'),
      install: row
        ? {
            status: row.status,
            suiteVersion: row.suiteVersion,
            databaseName: row.databaseName,
            connectionId: row.connectionId,
            dataFingerprint: row.dataFingerprint,
            errorMessage: row.errorMessage ? message : null,
            adminSql: adminSql ?? null,
            installedAt: row.installedAt,
            generatedStatus: row.generatedStatus,
          }
        : null,
      installed: prepared
        ? {
            questions: prepared.questions.length,
            sourceQuestions: prepared.sourceQuestions,
            sampleSize: prepared.sampleSize,
            excluded: prepared.excluded.length,
            excludedQuestions: prepared.excluded,
            tables: prepared.tables.length,
            rows: prepared.rows,
            files: prepared.files,
          }
        : null,
    };
  }

  // ─── Install ──────────────────────────────────────────────────────────────

  /**
   * `POST /api/benchmarks/public-packs/:key/install` (202). Refused before
   * anything is downloaded when a checksum is unknown or a supplied file is
   * missing. A ready install is left as it is; a failed one runs again.
   */
  async install(key: string, user: RequestUser, options: InstallPublicPackOptions = {}) {
    const adapter = this.adapter(key);
    const sampleSize = this.sampleSize(adapter, options.sampleSize);
    for (const artifact of adapter.artifacts) {
      try {
        expectedChecksum(adapter, artifact);
      } catch (error) {
        if (error instanceof ChecksumUnknownError) {
          throw new ConflictException({ code: 'CHECKSUM_UNKNOWN', message: error.message, details: { envVar: error.envVar } });
        }
        throw new BadRequestException({ code: 'CHECKSUM_INVALID', message: errorText(error) });
      }
    }
    for (const f of adapter.suppliedFiles) {
      const file = path.join(this.packDir(key), f.fileName);
      if (!fs.existsSync(file)) {
        throw new ConflictException({
          code: 'SUPPLIED_FILE_MISSING',
          message: `${f.description} is needed and cannot be downloaded: ${f.howToObtain} Expected at ${file}.`,
          details: { file },
        });
      }
    }
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key }, include: SUITE_JOBS_INCLUDE });
    if (row?.status === 'ready') return { key, status: row.status, started: false, progress: suiteProgress(row, 'suite') };
    const { row: claimed, job, progress } = await this.claim('pack_install', adapter, user.id, row, ['failed'], `Public pack "${key}" is already being installed`);
    this.launch(key, 'benchmark.public_pack_installed', user.id, claimed.id, job, () => this.runInstall(adapter, claimed.id, user, sampleSize, job));
    return { key, status: 'installing', started: true, sampleSize, progress };
  }

  /** Moves the install to a busy status, or creates it, together with its job. 409 `SUITE_BUSY` when it cannot be had. */
  private claim(
    kind: 'pack_install' | 'pack_uninstall',
    adapter: PublicPackAdapter,
    userId: string,
    row: BenchmarkSuiteInstall | null,
    from: string[],
    message: string,
  ) {
    const busy = () => new ConflictException({ code: 'SUITE_BUSY', message });
    if (this.jobs.isRunning(adapter.key)) throw busy();
    const data = kind === 'pack_install' ? { status: 'installing', suiteVersion: String(adapter.version) } : { status: 'uninstalling' };
    return this.jobs.create(kind, userId, async (tx) => {
      if (!row) {
        try {
          return await tx.benchmarkSuiteInstall.create({ data: { suiteKey: adapter.key, status: 'installing', suiteVersion: String(adapter.version) } });
        } catch (error) {
          this.logger.warn(`Could not create the install of public pack ${adapter.key} (${errorKind(error)})`);
          throw busy();
        }
      }
      const { count } = await tx.benchmarkSuiteInstall.updateMany({
        where: { id: row.id, status: { in: from } },
        data: { ...data, errorMessage: null },
      });
      if (count === 0) throw busy();
      return row;
    });
  }

  private launch(key: string, action: string, userId: string, rowId: string, job: SuiteJob, task: () => Promise<void>): void {
    this.jobs.start(key, userId, job, task, async (error) => {
      this.logger.error(`Public pack ${key}: ${action} failed: ${errorText(error)}`);
      const data = { status: 'failed', errorMessage: installErrorMessage(error) };
      if (!(await endSuiteJob(job, 'failed', (tx) => tx.benchmarkSuiteInstall.update({ where: { id: rowId }, data }), suiteErrorCode(error)))) {
        this.logger.error(`Could not record the failure of ${action} on ${key}`);
        return;
      }
      await this.audit(userId, action, rowId, { suiteKey: key, outcome: 'failed', reason: (error as Error)?.name ?? 'error' }).catch(() => undefined);
    });
  }

  /** The background install. Exported steps are tested on their own. */
  async runInstall(adapter: PublicPackAdapter, rowId: string, person: PersonActor, sampleSize: number | null, job: SuiteJob): Promise<void> {
    const { id: userId } = person;
    const key = adapter.key;
    const dir = this.packDir(key);
    fs.mkdirSync(dir, { recursive: true });

    // 1. Files: download and verify each one (a mismatch aborts here)
    await job.stepStarted('download', adapter.artifacts.reduce((n, a) => n + a.sizeBytes, 0));
    let before = 0;
    let downloaded = false;
    const files: Record<string, string> = {};
    const fileRecords: PreparedPack['files'] = [];
    for (const artifact of adapter.artifacts) {
      const expected = expectedChecksum(adapter, artifact);
      const dest = path.join(dir, artifact.fileName);
      const result = await downloadVerified(artifact.url, dest, {
        expectedSha256: expected.sha256,
        maxBytes: Math.ceil(artifact.sizeBytes * 1.05) + 1024,
        fetchImpl: this.fetchImpl,
        onProgress: (bytes) => job.advance('download', before + bytes),
      }).catch(async (error) => {
        if (error instanceof ChecksumMismatchError) {
          // The bytes came: it is the check that failed
          await job.stepEnded('download', 'done');
          await job.stepStarted('verify');
        }
        throw error;
      });
      before += artifact.sizeBytes;
      job.advance('download', before);
      downloaded ||= !result.reused;
      this.logger.log(`Public pack ${key}: ${artifact.fileName} ${result.reused ? 'already downloaded' : `downloaded (${result.bytes} bytes)`}, sha256 verified`);
      files[artifact.id] = dest;
      fileRecords.push({ id: artifact.id, fileName: artifact.fileName, sha256: result.sha256, checksum: expected.source });
    }
    if (downloaded) await job.stepEnded('download', 'done');
    else await job.skip('download', 'already_downloaded');
    await job.stepStarted('verify');
    for (const f of adapter.suppliedFiles) {
      const file = path.join(dir, f.fileName);
      files[f.id] = file;
      fileRecords.push({ id: f.id, fileName: f.fileName, sha256: await sha256OfFile(file), checksum: 'supplied' });
    }

    // 2. Questions, column descriptions, dumps
    const opened = await adapter.open(files);
    try {
      const selection = selectPackQuestions(adapter, opened.questions, sampleSize);
      await job.stepEnded('verify', 'done');

      // 3. Database, schema and data, column comments
      const db = this.database(adapter);
      await job.stepStarted('load_data', adapter.expected.tables);
      await db.assertPrivileges();
      await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { databaseName: db.databaseName } });
      await db.ensureDatabase();
      const loaded = await this.withClient(db.databaseName, (c) =>
        loadPublicPack(
          c,
          adapter.schemaName,
          opened,
          (m) => this.logger.log(`Public pack ${key}: ${m}`),
          (tables) => job.advance('load_data', tables),
        ),
      );
      this.logger.log(
        `Public pack ${key}: ${loaded.tables.length} tables, ${loaded.rows} rows loaded; ${loaded.comments.applied} column descriptions (${loaded.comments.unmatched} unmatched)`,
      );
      if (loaded.tables.length === 0) throw new SuiteStepError('pack_empty', `Public pack ${key}: the dumps created no table`);

      // 4. Read-only login (its search path is the pack schema, so the gold SQL runs unqualified)
      const password = randomBytes(24).toString('hex');
      await db.ensureReadOnlyRole(adapter.schemaName, password);
      await this.withClient(this.config.get<string>('database.name') ?? 'appdb', (c) =>
        c.query(`ALTER ROLE ${quoteIdent(db.roleName)} SET search_path = ${quoteIdent(adapter.schemaName)}`),
      );
      await db.verifyReadOnlyLogin(adapter.schemaName, loaded.tables[0], password);
      const dataFingerprint = await this.withClient(db.databaseName, (c) => fingerprintSchema(c, adapter.schemaName, loaded.tables));
      const connectionId = await this.ensureConnection(adapter, rowId, db, password, person);
      await this.prisma.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { connectionId, dataFingerprint } });
      await this.warehousePool?.evict(connectionId);

      // 5. Every gold SQL once, on the read-only login
      await job.stepEnded('load_data', 'done');
      await job.stepStarted('check_reference_sql', selection.questions.length);
      const checked = await this.checkGoldSql(db, password, selection.questions, job);
      const questions = selection.questions.filter((q) => !checked.failed.has(q.id));
      // Exclusions name the publisher's id, as the adapter's own exclusions do.
      const sourceOf = new Map(opened.questions.map((q) => [questionId(adapter.questionIdPrefix, q.sourceId), q.sourceId]));
      if (questions.length === 0) throw new SuiteStepError('pack_empty', `Public pack ${key}: no question's gold SQL ran on the loaded data`);
      const excluded: ExcludedQuestion[] = [
        ...opened.excluded,
        ...selection.excluded,
        ...[...checked.failed].map(([id, reason]) => ({ sourceId: sourceOf.get(id) ?? id, reason })),
      ];

      // 6. Prepared pack, registered suite, ready
      const prepared: PreparedPack = {
        format: PREPARED_FORMAT,
        key,
        version: adapter.version,
        title: adapter.title,
        description: adapter.description,
        schemaName: adapter.schemaName,
        gradingRule: adapter.gradingRule,
        hintsAvailable: adapter.hints.available,
        source: { publisher: adapter.source.publisher, homepage: adapter.source.homepage, licence: adapter.source.licence.name },
        files: fileRecords,
        sourceQuestions: opened.questions.length + opened.excluded.length,
        sampleSize: selection.sampled ? sampleSize : null,
        sampleSeed: selection.sampled ? SAMPLE_SEED : null,
        questions,
        excluded,
        tables: loaded.tables,
        rows: loaded.rows,
        databases: adapter.expected.databases,
        schemaSql: loaded.schemaSql,
        preparedAt: new Date().toISOString(),
      };
      writePrepared(dir, prepared);
      this.registry.register(toLoadedSuite(prepared, dir, adapter.databaseSuffix));
      await job.stepEnded('check_reference_sql', 'done');
      const ready = { status: 'ready', suiteVersion: String(adapter.version), errorMessage: null, installedAt: new Date() };
      if (!(await endSuiteJob(job, 'completed', (tx) => tx.benchmarkSuiteInstall.update({ where: { id: rowId }, data: ready })))) return;
      await this.audit(userId, 'benchmark.public_pack_installed', rowId, {
        suiteKey: key,
        suiteVersion: adapter.version,
        connectionId,
        questions: questions.length,
        excluded: excluded.length,
        sampleSize: prepared.sampleSize,
        tables: loaded.tables.length,
        outcome: 'ready',
      });
      this.logger.log(`Public pack ${key} installed: ${questions.length} questions (${excluded.length} excluded)`);
    } finally {
      await opened.close();
    }
  }

  /**
   * Runs each gold SQL once, read-only, on the pack login. Returns the
   * questions whose gold SQL failed or returned more rows than a trial
   * compares, with the reason (the database's error message).
   */
  private async checkGoldSql(db: SuiteDatabase, password: string, questions: readonly BenchmarkQuestion[], job: SuiteJob) {
    const failed = new Map<string, string>();
    const client = new Client({ ...this.clientBase(db.databaseName), user: db.roleName, password });
    await client.connect();
    try {
      for (const [i, q] of questions.entries()) {
        job.advance('check_reference_sql', i);
        await job.prove();
        if (!q.referenceSql) continue;
        try {
          await client.query('BEGIN READ ONLY');
          await client.query(`SET LOCAL statement_timeout = ${GOLD_CHECK_TIMEOUT_MS}`);
          const r = await client.query<{ n: string }>(`SELECT count(*) AS n FROM (${q.referenceSql.replace(/;\s*$/, '')}\n) AS gold`);
          if (Number(r.rows[0]?.n ?? 0) > TRIAL_RESULT_ROW_CAP) {
            failed.set(q.id, `gold SQL returns more than ${TRIAL_RESULT_ROW_CAP} rows, more than a trial compares`);
          }
        } catch (error) {
          failed.set(q.id, `gold SQL fails on the loaded data: ${errorText(error).slice(0, 300)}`);
        } finally {
          await client.query('ROLLBACK').catch(() => undefined);
        }
      }
    } finally {
      await client.end().catch(() => undefined);
    }
    return { failed };
  }

  // ─── Uninstall ────────────────────────────────────────────────────────────

  /**
   * `DELETE /api/benchmarks/public-packs/:key` (202): the generated variant,
   * the connection, the database and its login, the install row and the
   * registration. Benchmark rows are kept. The downloaded files stay (so a
   * reinstall needs no download) unless `deleteFiles` is true. Whatever
   * refuses it is checked before anything is removed. One that failed or was
   * interrupted is started again with the same request.
   */
  async uninstall(key: string, user: RequestUser, options: { deleteFiles?: boolean } = {}) {
    const adapter = this.adapter(key);
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key } });
    if (!row) throw new NotFoundException(`Public pack "${key}" is not installed`);
    const message = `Public pack "${key}" is being ${row.status === 'uninstalling' ? 'uninstalled' : 'installed'}`;
    if (this.jobs.isRunning(key) || row.status === 'installing' || row.status === 'uninstalling') {
      throw new ConflictException({ code: 'SUITE_BUSY', message });
    }
    await this.suites.assertNoLiveBenchmark(key);
    this.suites.assertNotGenerating(row);
    const leftover = await this.suites.leftoverGeneration(row);
    // Before anything is removed: a model someone else built on this connection stops the uninstall
    if (row.connectionId) {
      const own = [row.semanticModelId, row.generatedSemanticModelId, leftover?.semanticModelId].filter((id): id is string => !!id);
      await this.connections.assertNotInUse(row.connectionId, own);
    }
    await this.suites.assertOnlyOwnOntology(row.generatedSemanticModelId, row.generatedOntologyId);

    const deleteFiles = options.deleteFiles === true;
    const { job, progress } = await this.claim('pack_uninstall', adapter, user.id, row, ['ready', 'failed'], message);
    this.launch(key, 'benchmark.public_pack_uninstalled', user.id, row.id, job, () => this.runUninstall(adapter, row, user.id, deleteFiles, job));
    return { key, status: 'uninstalling', started: true, deleteFiles, progress };
  }

  private async runUninstall(adapter: PublicPackAdapter, row: BenchmarkSuiteInstall, userId: string, deleteFiles: boolean, job: SuiteJob): Promise<void> {
    const { key } = adapter;
    const generated = await this.suites.removeGeneratedStep(job, row, userId);
    await removalStep(job, 'delete_connection', () => this.suites.deleteConnection(row.connectionId, userId));
    await job.stepStarted('drop_database');
    await this.database(adapter, row.databaseName ?? undefined).dropAll();
    await job.stepEnded('drop_database', 'done');
    if (deleteFiles) {
      await job.stepStarted('delete_files');
      fs.rmSync(this.packDir(key), { recursive: true, force: true });
      await job.stepEnded('delete_files', 'done');
    } else await job.skip('delete_files', 'files_kept');
    // The row takes its job with it
    if (!(await endSuiteJob(job, 'completed', (tx) => tx.benchmarkSuiteInstall.delete({ where: { id: row.id } })))) return;
    this.registry.unregister(key);
    await this.audit(userId, 'benchmark.public_pack_uninstalled', row.id, {
      suiteKey: key,
      connectionId: row.connectionId,
      generatedOntologyId: generated.ontologyId,
      generatedSemanticModelId: generated.semanticModelId,
      filesDeleted: deleteFiles,
      outcome: 'uninstalled',
    });
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Where a pack's downloads and `prepared.json` live (`BENCHMARK_PACKS_DIR`, a persistent volume). */
  packDir(key: string): string {
    const base = this.config.get<string>('BENCHMARK_PACKS_DIR') || path.join(process.cwd(), 'data', 'benchmark-packs');
    return path.join(path.resolve(base), key);
  }

  private adapter(key: string): PublicPackAdapter {
    const adapter = this.adapters.get(key);
    if (!adapter) throw new NotFoundException(`Public pack "${key}" does not exist`);
    return adapter;
  }

  private sampleSize(adapter: PublicPackAdapter, requested: number | null | undefined): number | null {
    if (requested === null) return null;
    if (requested === undefined) return adapter.sampling?.defaultSize ?? null;
    if (!adapter.sampling) throw new BadRequestException({ code: 'INVALID_SAMPLE', message: `Public pack "${adapter.key}" has no sample option` });
    return requested;
  }

  private database(adapter: PublicPackAdapter, name?: string): SuiteDatabase {
    return new SuiteDatabase({
      host: this.config.get<string>('database.host') ?? 'localhost',
      port: this.config.get<number>('database.port') ?? 5432,
      user: this.config.get<string>('database.user') ?? 'postgres',
      password: this.config.get<string>('database.password') ?? '',
      ssl: this.config.get<boolean>('database.ssl') ?? false,
      knectaDatabase: this.config.get<string>('database.name') ?? 'appdb',
      database: name ?? suiteDbName(this.config.get<string>('BENCHMARK_DB_NAME') ?? DEFAULT_BENCHMARK_DB_NAME, adapter.databaseSuffix),
    });
  }

  private clientBase(database: string) {
    return {
      host: this.config.get<string>('database.host') ?? 'localhost',
      port: this.config.get<number>('database.port') ?? 5432,
      user: this.config.get<string>('database.user') ?? 'postgres',
      password: this.config.get<string>('database.password') ?? '',
      database,
      ssl: this.config.get<boolean>('database.ssl') ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 15000,
    };
  }

  private async withClient<T>(database: string, fn: (c: Client) => Promise<T>): Promise<T> {
    const client = new Client(this.clientBase(database));
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  private async ensureConnection(adapter: PublicPackAdapter, rowId: string, db: SuiteDatabase, password: string, person: PersonActor): Promise<string> {
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { id: rowId } });
    const dto = {
      name: `Benchmark: ${adapter.title}`,
      description: `Read-only login to the ${adapter.title} public pack database (managed by the public pack install)`,
      dbType: 'postgresql' as const,
      host: this.config.get<string>('database.host') ?? 'localhost',
      port: this.config.get<number>('database.port') ?? 5432,
      databaseName: db.databaseName,
      username: db.roleName,
      password,
      useSsl: this.config.get<boolean>('database.ssl') ?? false,
    };
    if (row?.connectionId) {
      const existing = await this.prisma.dataConnection.findUnique({ where: { id: row.connectionId }, select: { id: true } });
      if (existing) {
        await this.connections.update(existing.id, dto, person);
        return existing.id;
      }
    }
    const created = await this.connections.create(dto, person.id);
    return created.id;
  }

  private async audit(actorUserId: string, action: string, targetId: string, meta: Record<string, unknown>) {
    await this.prisma.auditEvent.create({
      data: { actorUserId, action, targetType: 'benchmark_suite', targetId, meta: meta as any },
    });
  }
}

/** `<base>_<suffix>`, the database of a public pack. */
export function suiteDbName(base: string, suffix: string): string {
  return `${base}_${suffix}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
