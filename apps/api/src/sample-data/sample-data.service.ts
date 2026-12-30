/**
 * Installs and removes the Adventure Works sample (#1007): its files are
 * downloaded, checked and loaded into a database of its own on Knecta's
 * PostgreSQL server, and a connection, a semantic model, an ontology and the
 * verified questions are made on it, as the administrator who asked.
 *
 * Both are background jobs on the one row of `sample_data_installs`. What a
 * step made is recorded at once and every step can run again, so a second
 * request goes on after a failure or a crash. Whether the database is ours to
 * write or drop: `sample-database.ts`.
 *
 * Verified questions are written through `VerifiedQueriesController`, as by a
 * signed-in user: no new way to create one.
 *
 * Logs, rows and audit hold ids, codes and counts only.
 */
import { ConflictException, HttpException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { setImmediate as nextTurn } from 'timers/promises';
import { assertAiBudget, startAiUsage, type AiUsageContext } from '../ai-usage/ai-usage-context';
import { TOKEN_BUDGET_EXCEEDED, TokenBudgetExceededException } from '../ai-usage/token-budget.exception';
import { JobRunner } from '../common/jobs/job-runner';
import { JOB_STARTER_SELECT } from '../common/jobs/job-steps';
import { downloadVerified, type FetchLike } from '../common/managed-database/verified-download';
import { errorKind } from '../common/utils/error-kind';
import { findConnectionUse } from '../connections/connection-removal';
import { ConnectionsService } from '../connections/connections.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { parseSteps } from '../ontologies/build/build-steps';
import { embeddingCoverage } from '../ontologies/embedding-coverage';
import { NeoOntologyService } from '../ontologies/neo-ontology.service';
import type { PersonActor } from '../access/access-actor';
import { OntologiesService } from '../ontologies/ontologies.service';
import { VerifiedQueriesController } from '../ontologies/verified-queries/verified-queries.controller';
import { PrismaService } from '../prisma/prisma.service';
import { SemanticModelDeletionService } from '../semantic-models/deletion/semantic-model-deletion.service';
import { ModelFromFileService } from '../semantic-models/interchange/model-from-file.service';
import { findModelOntologies } from '../semantic-models/semantic-model-removal';
import { SemanticModelsService } from '../semantic-models/semantic-models.service';
import { modelsOnConnection } from '../semantic-models/sources/source-rows';
import { missingQuestions, modelDocument, SAMPLE, SAMPLE_DATABASE, SAMPLE_KEY, SAMPLE_NAME, sampleQuestions, SOURCE_KEY } from './adventure-works/kit';
import { batches, decode } from './adventure-works/rows';
import { MAX_FILE_BYTES, SOURCE_URL, TABLES, type SampleTable } from './adventure-works/tables';
import type { SampleDataView } from './sample-data.responses';
import { SampleDataJobs, sampleProgress, type InstallChange, type SampleEndCode, type SampleJob } from './sample-data-jobs';
import { bodyCode, SampleStepError, type SampleJobKind } from './sample-data-steps';
import { SampleDatabase } from './sample-database';

const FILE_TIMEOUT_MS = 2 * 60 * 1000;
/** The clocks of the API and the database can differ by this much. */
const CLOCK_SKEW_MS = 60 * 1000;
const NAMED = { select: { id: true, name: true } };
const INCLUDE = {
  connection: NAMED,
  semanticModel: { select: { id: true, name: true, status: true } },
  ontology: { select: { id: true, name: true, status: true } },
  startedByUser: JOB_STARTER_SELECT,
} satisfies Prisma.SampleDataInstallInclude;
type InstallRow = Prisma.SampleDataInstallGetPayload<{ include: typeof INCLUDE }>;

const conflict = (code: string, message: string, details?: unknown) => new ConflictException({ code, message, ...(details ? { details } : {}) });
const busy = () => conflict('SAMPLE_DATA_BUSY', 'The sample data is being installed or removed. Wait for it to end.');
const DELETING = 'deleting' as const;

@Injectable()
export class SampleDataService {
  private readonly logger = new Logger(SampleDataService.name);
  private readonly jobs: SampleDataJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly connections: ConnectionsService,
    private readonly semanticModels: SemanticModelsService,
    private readonly modelFromFile: ModelFromFileService,
    private readonly modelDeletions: SemanticModelDeletionService,
    private readonly ontologies: OntologiesService,
    private readonly neoOntology: NeoOntologyService,
    private readonly embeddings: EmbeddingService,
    private readonly moduleRef: ModuleRef,
    @Optional() runner?: JobRunner,
  ) {
    this.jobs = new SampleDataJobs(prisma, runner ?? new JobRunner());
  }

  async getView(): Promise<SampleDataView> {
    const row = await this.read();
    const missing = await this.missingCount(row);
    return {
      state: (row?.status ?? 'not_installed') as SampleDataView['state'],
      complete: isComplete(row, missing),
      databaseName: SAMPLE_DATABASE,
      sample: SAMPLE,
      embeddingsAvailable: this.embeddingsAvailable(),
      blocker: !row || row.status === 'failed' ? await this.blocker(row) : null,
      progress: sampleProgress(row) as SampleDataView['progress'],
      errorCode: row?.errorCode ?? null,
      connection: row?.connection ?? null,
      semanticModel: row?.semanticModel ? { id: row.semanticModel.id, name: row.semanticModel.name } : null,
      ontology: row?.ontology ?? null,
      questionsAdded: sampleQuestions().length - missing,
      installedAt: (row?.installedAt?.toISOString() ?? null) as SampleDataView['installedAt'],
    };
  }

  /** Starts an install, or goes on with what is missing. */
  async install(person: PersonActor): Promise<SampleDataView> {
    const { id: userId } = person;
    const row = await this.read();
    if (row?.jobStatus === 'running') throw busy();
    if (isComplete(row, await this.missingCount(row))) return this.getView();

    const { check, database, role } = await this.database().inspect(row, true);
    if (database === 'foreign' || role === 'foreign') {
      throw conflict('DATABASE_EXISTS', `The database ${SAMPLE_DATABASE} or its login exists already and was not created for the sample data. It was not changed.`);
    }
    if (check.missing.length > 0) {
      throw conflict('INSUFFICIENT_PRIVILEGE', 'The database user of Knecta may not create the sample database and its login.', {
        missing: check.missing,
        adminSql: check.adminSql.join('\n'),
      });
    }
    const known = await this.whatExists(row, 'install');
    if (!known.semanticModelId) await this.semanticModels.assertNameFree(SAMPLE_NAME);
    if (await this.callsModel(known)) await assertAiBudget({ userId, feature: 'ontology_build' });

    const job = await this.jobs.claim('install', userId, row, SAMPLE_DATABASE, known);
    if (!job) throw busy();
    this.jobs.start(job, () => this.runInstall(job, person), (code) => this.endFailed(job, code));
    return this.getView();
  }

  /** Starts a removal, or goes on with one that failed. Refused before anything is removed. */
  async remove(userId: string): Promise<SampleDataView> {
    const row = await this.read();
    if (!row) throw new NotFoundException({ code: 'SAMPLE_DATA_NOT_INSTALLED', message: 'The sample data is not installed' });
    if (row.jobStatus === 'running') throw busy();
    const known = await this.whatExists(row, 'remove');
    await this.assertNotInUse(known);

    const job = await this.jobs.claim('remove', userId, row, SAMPLE_DATABASE, known);
    if (!job) throw busy();
    this.jobs.start(job, () => this.runRemove(job), (code) => this.endFailed(job, code));
    return this.getView();
  }

  // ─── Before a job ─────────────────────────────────────────────────────────

  private read(): Promise<InstallRow | null> {
    return this.prisma.sampleDataInstall.findUnique({ where: { sampleKey: SAMPLE_KEY }, include: INCLUDE });
  }

  /** What would stop an install; null also when the server could not be asked. */
  private async blocker(row: InstallRow | null): Promise<SampleDataView['blocker']> {
    try {
      const { check, database, role } = await this.database().inspect(row, false);
      if (database === 'foreign' || role === 'foreign') return { code: 'database_exists', missing: [], adminSql: null };
      return check.missing.length > 0 ? { code: 'insufficient_privilege', missing: check.missing, adminSql: check.adminSql.join('\n') } : null;
    } catch (error) {
      this.logger.warn(`Could not check whether the sample data can be installed (${errorKind(error)})`);
      return null;
    }
  }

  /**
   * What earlier operations made and is still there. An operation can stop
   * between making something and recording it: then it is found by its name, on
   * what the sample made before it, by the same person and at that time. What a
   * person is deleting is gone for an install; a removal waits for its end.
   */
  private async whatExists(row: InstallRow | null, kind: SampleJobKind): Promise<InstallChange> {
    if (!row) return {};
    const usable = <T extends { status: string }>(recorded: T | null) => (kind === 'install' && recorded?.status === DELETING ? null : recorded);
    const connectionId = row.connectionId ?? (await this.findConnection());
    const byThatInstall = {
      name: SAMPLE_NAME,
      createdByUserId: row.startedByUserId ?? undefined,
      createdAt: { gte: new Date(row.startedAt.getTime() - CLOCK_SKEW_MS), lte: new Date((row.finishedAt ?? new Date()).getTime() + CLOCK_SKEW_MS) },
      status: { not: DELETING },
    };
    const mayAdopt = row.kind === 'install' && row.startedByUserId !== null;

    let semanticModelId = usable(row.semanticModel)?.id ?? null;
    if (!semanticModelId && connectionId && mayAdopt) {
      const found = await this.prisma.semanticModel.findFirst({ where: { ...byThatInstall, ...modelsOnConnection(connectionId) }, select: { id: true } });
      semanticModelId = found?.id ?? null;
    }
    let ontology: { id: string; status: string } | null = usable(row.ontology);
    if (!ontology && semanticModelId && mayAdopt) {
      ontology = await this.prisma.ontology.findFirst({ where: { ...byThatInstall, semanticModelId }, select: { id: true, status: true } });
    }
    // Its build goes on in another process, or is ended by the next sweep
    if (ontology?.status === 'creating') throw conflict('SAMPLE_DATA_BUSY', 'The ontology of the sample data is being built. Wait for it to end.');
    return { connectionId, semanticModelId, ontologyId: ontology?.id ?? null };
  }

  /** Whether an install embeds something: the ontology, or a question. */
  private async callsModel({ ontologyId }: InstallChange): Promise<boolean> {
    if (!this.embeddingsAvailable()) return false;
    if (!ontologyId || (await this.missingQuestions(ontologyId)).length > 0) return true;
    // A graph that cannot be read now is one to build
    return !(await this.isReady(ontologyId).catch(() => false));
  }

  /** The connection of our login, whose password only an install knows. */
  private async findConnection(): Promise<string | null> {
    const { host, port, databaseName, username } = this.address();
    const found = await this.prisma.dataConnection.findFirst({ where: { host, port, databaseName, username }, select: { id: true } });
    return found?.id ?? null;
  }

  private async assertNotInUse({ connectionId, semanticModelId, ontologyId }: InstallChange): Promise<void> {
    const [use, ontologies] = await Promise.all([
      connectionId ? findConnectionUse(this.prisma, connectionId, semanticModelId ? [semanticModelId] : []) : { semanticModels: [], activeRuns: 0 },
      semanticModelId ? findModelOntologies(this.prisma, semanticModelId, ontologyId ? [ontologyId] : []) : [],
    ]);
    if (use.semanticModels.length > 0 || ontologies.length > 0) {
      throw conflict('SAMPLE_DATA_IN_USE', 'Other semantic models or ontologies use the sample data. Delete them first.', {
        semanticModels: use.semanticModels,
        ontologies,
      });
    }
    if (use.activeRuns > 0) {
      throw conflict('RUN_IN_PROGRESS', 'A semantic model run on the sample data is pending or running. Wait for it to end, or cancel it.');
    }
    if (!ontologyId) return;
    const benchmarks = await this.prisma.benchmark.count({ where: { suiteKey: `ontology:${ontologyId}`, status: { in: ['queued', 'running'] } } });
    if (benchmarks > 0) throw conflict('BENCHMARK_RUNNING', 'A benchmark on the ontology of the sample data is queued or running. Wait for it, or cancel it.');
  }

  // ─── Install ──────────────────────────────────────────────────────────────

  private async runInstall(job: SampleJob, person: PersonActor): Promise<void> {
    const db = this.database();
    const { database } = await db.requireOurs(job.install);
    if (database === 'ours' && job.install.dataLoadedAt) {
      for (const step of ['download', 'verify', 'create_database', 'load_data']) await job.skip(step, 'unchanged');
    } else {
      await this.loadData(job, db);
    }

    const connectionId = await step(job, 'create_connection', () => this.ensureConnection(job, person, db));
    const semanticModelId = await this.ensureModel(job, person, connectionId);
    const embeddings = this.embeddingsAvailable();
    let added = 0;
    if (embeddings) {
      const ontologyId = await startAiUsage(usageOf(job, 'ontology_build'), () => this.ensureOntology(job, semanticModelId, person));
      added = await startAiUsage(usageOf(job, 'verified_queries'), () => this.addQuestions(job, ontologyId));
    } else {
      await job.skip('build_ontology', 'embeddings_unavailable');
      await job.skip('add_questions', 'embeddings_unavailable');
    }

    const { id, installedAt } = job.install;
    await job.end(embeddings ? 'completed' : 'partial', {
      alongside: async (tx) => {
        await tx.sampleDataInstall.update({ where: { id }, data: { installedAt: installedAt ?? new Date() } });
        await this.audit(tx, job, 'sample_data.installed', { outcome: embeddings ? 'completed' : 'partial', questionsAdded: added });
      },
    });
    this.logger.log(`Sample data ${id} installed by user ${job.userId}`);
  }

  /** The first four steps. Nothing is created before every file is there and right. */
  private async loadData(job: SampleJob, db: SampleDatabase): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'knecta-sample-'));
    const fileOf = (table: SampleTable) => join(dir, basename(table.file));
    const textOf = async (table: SampleTable) => decode(table, await readFile(fileOf(table)));
    // The job can have to stop while a file downloads
    const fetchImpl = ((url: string, init?: RequestInit) =>
      fetch(url, { ...init, signal: AbortSignal.any([job.signal, ...(init?.signal ? [init.signal] : [])]) })) as unknown as FetchLike;
    try {
      await step(job, 'download', async () => {
        for (const [i, table] of TABLES.entries()) {
          await job.prove();
          await downloadVerified(`${SOURCE_URL}/${table.file}`, fileOf(table), {
            expectedSha256: table.sha256,
            maxBytes: MAX_FILE_BYTES,
            timeoutMs: FILE_TIMEOUT_MS,
            fetchImpl,
          });
          job.advance('download', i + 1);
        }
      }, TABLES.length);
      await step(job, 'verify', async () => {
        for (const [i, table] of TABLES.entries()) {
          await job.prove();
          // The values are checked, and read again when they are loaded: all of them at once would be a lot of memory
          for (const _batch of batches(table, await textOf(table))) await nextTurn();
          job.advance('verify', i + 1);
        }
      }, TABLES.length);
      await step(job, 'create_database', () =>
        db.prepare(job.install, (databaseOwned) => job.record({ databaseOwned, dataLoadedAt: null })),
      );
      await step(job, 'load_data', async () => {
        await db.load(job.install, textOf, () => job.prove(), (done) => job.advance('load_data', done));
        await job.record({ dataLoadedAt: new Date() });
      }, TABLES.length);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((error) => this.logger.warn(`Could not delete the files of the sample data (${errorKind(error)})`));
    }
  }

  /** The connection with a new password; a name that a person gave it stays. */
  private async ensureConnection(job: SampleJob, person: PersonActor, db: SampleDatabase): Promise<string> {
    const password = randomBytes(24).toString('hex');
    await db.prepareLogin(job.install, password);
    const access = { ...this.address(), password };
    const known = job.install.connectionId;
    const { id } = known
      ? await this.connections.update(known, access, person)
      : await this.connections.create(
          { ...access, name: SAMPLE_NAME, description: 'Adventure Works sample data, read-only. Installed and removed in Administration > Sample data.', dbType: 'postgresql' },
          job.userId,
        );
    if (!known) await job.record({ connectionId: id });
    // A model takes only a connection whose test passed
    const { success } = await this.connections.testExisting(id, person);
    if (!success) throw new Error('The connection of the sample data does not work');
    return id;
  }

  private async ensureModel(job: SampleJob, person: PersonActor, connectionId: string): Promise<string> {
    const known = job.install.semanticModelId;
    if (known) {
      await job.skip('create_model', 'unchanged');
      return known;
    }
    return step(job, 'create_model', async () => {
      const source = { connectionId, database: SAMPLE_DATABASE };
      const { semanticModel } = await this.modelFromFile
        .create(
          // The tables of the file name the database, and its quota query a source key
          { name: SAMPLE_NAME, document: modelDocument(), format: 'yaml', sourceMap: { [SAMPLE_DATABASE]: source, [SOURCE_KEY]: source } },
          person,
        )
        .catch((error: unknown) => {
          if (!(error instanceof HttpException)) throw error;
          throw new SampleStepError(bodyCode(error) === 'SEMANTIC_MODEL_NAME_TAKEN' ? 'model_name_taken' : 'model_refused');
        });
      if (!semanticModel) throw new SampleStepError('model_refused');
      await job.record({ semanticModelId: semanticModel.id });
      return semanticModel.id;
    });
  }

  /** An ontology that is ready and has all its embeddings: the one that is there, rebuilt when it is not so, or a new one. */
  private async ensureOntology(job: SampleJob, semanticModelId: string, person: PersonActor): Promise<string> {
    const known = job.install.ontologyId;
    if (known && (await this.isReady(known))) {
      await job.skip('build_ontology', 'unchanged');
      return known;
    }
    return step(job, 'build_ontology', async () => {
      const built: { id: string; status: string; build?: { steps: unknown } | null } = await (
        known
          ? this.ontologies.rebuild(known, job.userId)
          : this.ontologies.create({ name: SAMPLE_NAME, description: SAMPLE.description, semanticModelId }, person)
      ).catch((error: unknown) => {
        if (error instanceof TokenBudgetExceededException) throw error;
        this.logger.warn(`Sample data ${job.id}: the ontology was not built (${errorKind(error)})`);
        throw new SampleStepError('ontology_failed');
      });
      if (!known) await job.record({ ontologyId: built.id });
      // A build does not throw at the cap: the step that embeds has the code
      if (stoppedAtCap(built.build)) throw new SampleStepError(TOKEN_BUDGET_EXCEEDED);
      if (built.status !== 'ready') throw new SampleStepError('ontology_failed');
      if (!(await this.isEmbedded(built.id))) throw new SampleStepError('embeddings_incomplete');
      return built.id;
    });
  }

  private async isReady(ontologyId: string): Promise<boolean> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { status: true, build: { select: { steps: true } } } });
    // The coverage does not count the business concepts, which the cap can have left out
    return ontology?.status === 'ready' && !stoppedAtCap(ontology.build) && (await this.isEmbedded(ontologyId));
  }

  private async isEmbedded(ontologyId: string): Promise<boolean> {
    return embeddingCoverage(await this.neoOntology.getGroundingCatalog(ontologyId)).complete;
  }

  /** The questions that are not there yet. Returns how many were added. */
  private async addQuestions(job: SampleJob, ontologyId: string): Promise<number> {
    const missing = await this.missingQuestions(ontologyId);
    if (missing.length === 0) {
      await job.skip('add_questions', 'unchanged');
      return 0;
    }
    const total = sampleQuestions().length;
    const writer = this.moduleRef.get(VerifiedQueriesController, { strict: false });
    await step(job, 'add_questions', async () => {
      for (const [i, { question, sql, notes }] of missing.entries()) {
        await job.prove();
        await writer.create(ontologyId, { question, sql, notes: notes ?? null }, job.userId).catch((error: unknown) => {
          if (!(error instanceof HttpException) || error instanceof TokenBudgetExceededException) throw error;
          // 502: the question could not be embedded
          throw new SampleStepError(error.getStatus() === 502 ? 'embeddings_incomplete' : 'questions_refused');
        });
        job.advance('add_questions', total - missing.length + i + 1);
      }
    }, total);
    return missing.length;
  }

  private async missingCount(row: InstallRow | null): Promise<number> {
    return row?.ontologyId ? (await this.missingQuestions(row.ontologyId)).length : sampleQuestions().length;
  }

  private async missingQuestions(ontologyId: string) {
    return missingQuestions(await this.prisma.dataAgentVerifiedQuery.findMany({ where: { ontologyId }, select: { question: true } }));
  }

  // ─── Removal ──────────────────────────────────────────────────────────────

  private async runRemove(job: SampleJob): Promise<void> {
    const { userId, install } = job;
    const { id, ontologyId, semanticModelId, connectionId } = install;
    await removal(job, 'delete_ontology', async () => {
      if (!ontologyId) return false;
      await this.ontologies.deleteAndWait(ontologyId, userId);
      return true;
    });
    await removal(job, 'delete_model', async () => {
      if (!semanticModelId) return false;
      await this.modelDeletions.removeSemanticModelAndWait(semanticModelId, userId);
      return true;
    });
    await removal(job, 'delete_connection', async () => {
      if (!connectionId) return false;
      await this.connections.delete(connectionId, userId);
      return true;
    });
    await removal(job, 'drop_database', async () => {
      const dropped = await this.database().drop(install);
      // One of that name that somebody makes from now on is theirs
      await job.record({ databaseOwned: false, dataLoadedAt: null });
      return dropped;
    });
    await job.end('completed', {
      alongside: async (tx) => {
        await tx.sampleDataInstall.delete({ where: { id } });
        await this.audit(tx, job, 'sample_data.removed', { ontologyId, semanticModelId, connectionId });
      },
    });
    this.logger.log(`Sample data ${id} removed by user ${userId}`);
  }

  // ─── Shared ───────────────────────────────────────────────────────────────

  private async endFailed(job: SampleJob, errorCode: SampleEndCode): Promise<void> {
    await job.end('failed', {
      errorCode,
      alongside: job.kind === 'install' ? (tx) => this.audit(tx, job, 'sample_data.install_failed', { errorCode }) : undefined,
    });
  }

  private async audit(tx: Prisma.TransactionClient, job: SampleJob, action: string, meta: Record<string, string | number | null>): Promise<void> {
    const { connectionId, semanticModelId, ontologyId } = job.install;
    await tx.auditEvent.create({
      data: {
        actorUserId: job.userId,
        action,
        targetType: 'sample_data',
        targetId: job.id,
        meta: { sampleKey: SAMPLE_KEY, connectionId, semanticModelId, ontologyId, ...meta },
      },
    });
  }

  private embeddingsAvailable(): boolean {
    return this.embeddings.getEnabledProviders().some(({ name }) => name === this.embeddings.getDefaultProvider());
  }

  private server() {
    return {
      host: this.config.get<string>('database.host') ?? 'localhost',
      port: this.config.get<number>('database.port') ?? 5432,
      ssl: this.config.get<boolean>('database.ssl') ?? false,
    };
  }

  /** Where the connection goes: our database, with its read-only login. */
  private address() {
    const { host, port, ssl } = this.server();
    return { host, port, databaseName: SAMPLE_DATABASE, username: this.database().roleName, useSsl: ssl };
  }

  private database(): SampleDatabase {
    return new SampleDatabase({
      ...this.server(),
      user: this.config.get<string>('database.user') ?? 'postgres',
      password: this.config.get<string>('database.password') ?? '',
      knectaDatabase: this.config.get<string>('database.name') ?? 'appdb',
      database: SAMPLE_DATABASE,
    });
  }
}

const isComplete = (row: InstallRow | null, missing: number) => row?.status === 'ready' && row.ontology?.status === 'ready' && missing === 0;

/** The model calls of an install are those of the person who started it, each checked against their daily cap (#1043). */
const usageOf = (job: SampleJob, feature: AiUsageContext['feature']): AiUsageContext => ({
  userId: job.userId,
  feature,
  sourceType: 'sample_data_install',
  sourceId: job.id,
  checkEachCall: true,
});

const stoppedAtCap = (build: { steps: unknown } | null | undefined) => parseSteps(build?.steps).some((s) => s.errorCode === TOKEN_BUDGET_EXCEEDED);

/** One step. When it throws, the end of the job marks it as failed. */
async function step<T>(job: SampleJob, key: string, work: () => Promise<T>, total?: number): Promise<T> {
  await job.prove();
  await job.stepStarted(key, total);
  const result = await work();
  await job.stepEnded(key, 'done');
  return result;
}

/** One step of a removal: skipped when there was nothing to remove. */
async function removal(job: SampleJob, key: string, remove: () => Promise<boolean>): Promise<void> {
  await job.stepStarted(key);
  if (await remove()) await job.stepEnded(key, 'done');
  else await job.skip(key, 'nothing_to_delete');
}
