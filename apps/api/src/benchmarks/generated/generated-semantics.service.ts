/**
 * Generated-semantics mode (BM.19, #256; docs/specs/BENCHMARKS.md §4.3).
 *
 * A suite install can hold a second, generated variant: Knecta's own
 * semantic-model agent (`SemanticModelsService.createRun` and the agent
 * graph, unchanged) run on the suite's read-only connection, an ontology
 * built from its model (switched off in the Data Agent at once), and the
 * model's score against the gold model. A benchmark arm with semantics
 * `generated` answers on that ontology, which measures the whole pipeline.
 *
 * Generation spends tokens, so its result is cached per suite version, data
 * fingerprint and generation settings (`generated_cache_key`): asking again
 * reuses it, and only `regenerate: true` (or a changed key) runs the agent
 * again. The run's tokens are recorded on its `semantic_model_runs` row and
 * priced call by call (`costOfAnswer`).
 *
 * Like the install, generation and removal are background jobs (`SuiteJobs`,
 * #829); the status is in the install row (`generated_status`). One whose
 * process stopped is ended by any API process: the variant is `ready` again
 * when the one before is still there, else `failed`.
 *
 * The variant gets no verified examples: a fresh deployment of a generated
 * model has none either. Audit meta and logs hold ids, counts and outcomes:
 * never SQL, a question or a value.
 */
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma, type BenchmarkSuiteInstall } from '@prisma/client';
import { setTimeout as delay } from 'timers/promises';
import { PrismaService } from '../../prisma/prisma.service';
import { JobRunner } from '../../common/jobs/job-runner';
import { ago, NO_HEARTBEAT_STALE_MS } from '../../common/jobs/job-timing';
import { SemanticModelsService } from '../../semantic-models/semantic-models.service';
import { AgentService } from '../../semantic-models/agent/agent.service';
import { OntologiesService } from '../../ontologies/ontologies.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { hashSemanticModel } from '../../semantic-models/utils/semantic-model-hash';
import { costOfAnswer, costOfCall, type PriceOverride } from '../../llm/pricing';
import { statedPrices, withBenchmarkPrices } from '../../llm/registered-model-facts';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import type { PersonActor } from '../../access/access-actor';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { SuiteRegistry } from '../suites/suite-registry';
import { GENERATED_TITLE, noVariant, removalStep, SuiteInstallService, type GeneratedStatus } from '../suites/suite-install.service';
import { SuiteStepError, suiteErrorCode } from '../suites/suite-job-steps';
import { endSuiteJob, SUITE_JOBS_INCLUDE, SuiteJobs, suiteProgress, type SuiteJob } from '../suites/suite-jobs';
import type { LoadedSuite } from '../suites/suite.types';
import { scoreSemanticModel, type MetricQueryRunner, type SemanticModelScore } from './semantic-model-score';
import { suiteSchemaTypes } from './suite-column-types';

export const GENERATED_INTERRUPTED = 'Knecta restarted while this was running. Start it again.';

const GENERATED_BUSY: GeneratedStatus[] = ['generating', 'uninstalling'];
/** How often the percentage of the agent run is read. */
const RUN_POLL_MS = 2_000;

/** What the cache key covers: a change in any of these needs a new generation. */
export interface GenerationSettings {
  suiteKey: string;
  suiteVersion: string;
  dataFingerprint: string | null;
  provider: string;
  model: string;
  /** `agentConfigs.semanticModel` of the system settings. */
  agentConfig: unknown;
}

/** Stored in `generated_settings`: the key's inputs plus the run's usage and cost. */
export interface StoredGeneration extends GenerationSettings {
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number; llmCalls: number };
  cost?: { usd: number; known: boolean; unpricedModels: string[] };
  /** Agent run ended with a structural validation error (the model was still saved). */
  agentWarning?: string | null;
}

/** Estimate of what generated semantics would cost a benchmark (shown apart from trial cost). */
export interface GenerationEstimate {
  /** A ready variant matches the current settings: no generation needed, nothing spent. */
  cached: boolean;
  /** Generation must run (or run again) before a generated arm can answer. */
  needsGeneration: boolean;
  /** Expected USD of one generation; null when there is no basis for a figure. */
  usd: number | null;
  /** False when the figure is a lower bound or there is none. */
  known: boolean;
  /** `cached`: nothing to spend; `last_generation`: the last run's tokens at today's prices; `none`: no run to base it on. */
  basis: 'cached' | 'last_generation' | 'none';
  /** What the cached (or last) generation cost when it ran. */
  lastCost: { usd: number; known: boolean } | null;
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The cost of a generation; null when no call of it had a price: unknown, never 0. */
const priced = (cost: StoredGeneration['cost']) => (cost && (cost.known || cost.usd > 0) ? cost : null);

/** Canonical JSON (sorted keys) for hashing. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function generationCacheKey(settings: GenerationSettings): string {
  return `sha256:${createHash('sha256').update(canonical(settings)).digest('hex')}`;
}

@Injectable()
export class GeneratedSemanticsService {
  private readonly logger = new Logger(GeneratedSemanticsService.name);
  private readonly jobs: SuiteJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: SuiteRegistry,
    private readonly suites: SuiteInstallService,
    private readonly semanticModels: SemanticModelsService,
    private readonly agent: AgentService,
    private readonly ontologies: OntologiesService,
    private readonly discovery: DiscoveryService,
    private readonly systemSettings: SystemSettingsService,
    @Optional() runner?: JobRunner,
  ) {
    this.jobs = new SuiteJobs(prisma, runner ?? new JobRunner(), {
      name: 'benchmark_generated',
      noun: 'generated semantic models',
      slot: 'generated',
      kinds: ['generate', 'remove_generated'],
      title: (key) => registry.getManifest(key).title,
      interrupted: (tx, { installId }) => this.endUnfinished(tx, installId, GENERATED_INTERRUPTED),
      afterSweep: () => this.endWithoutJob(),
    });
  }

  /**
   * The variant after a generation or a removal that did not finish: `ready`
   * while its ontology is still there and ready, else `failed`. A failed
   * regeneration does not take the variant before it away.
   */
  private async endUnfinished(client: Prisma.TransactionClient, installId: string, message: string): Promise<void> {
    const now = await client.benchmarkSuiteInstall.findUnique({ where: { id: installId }, select: { generatedOntologyId: true } });
    const ontology = now?.generatedOntologyId
      ? await client.ontology.findUnique({ where: { id: now.generatedOntologyId }, select: { status: true } })
      : null;
    await client.benchmarkSuiteInstall.updateMany({
      where: { id: installId, generatedStatus: { in: GENERATED_BUSY } },
      data: { generatedStatus: ontology?.status === 'ready' ? 'ready' : 'failed', generatedErrorMessage: message },
    });
  }

  /** A variant that is generating without a job: a version before #829 started it, whose process can live on while an upgrade rolls out. */
  private async endWithoutJob(): Promise<void> {
    const rows = await this.prisma.benchmarkSuiteInstall.findMany({
      where: {
        generatedStatus: { in: GENERATED_BUSY },
        updatedAt: { lt: ago(NO_HEARTBEAT_STALE_MS) },
        jobs: { none: { slot: 'generated', status: 'running' } },
      },
      select: { id: true },
    });
    for (const { id } of rows ?? []) await this.endUnfinished(this.prisma, id, GENERATED_INTERRUPTED);
  }

  /** Resolves when the suite's generation (if any) ends. For tests and shutdown. */
  async waitForIdle(key: string): Promise<void> {
    await this.jobs.waitForIdle(key);
  }

  // ─── Reads ────────────────────────────────────────────────────────────────

  /** `GET /api/benchmarks/suites/:key/generated`. */
  async status(key: string) {
    const suite = this.registry.load(key);
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key }, include: SUITE_JOBS_INCLUDE });
    if (!row) throw new NotFoundException(`Benchmark suite "${key}" is not installed`);
    const current = row.status === 'ready' ? await this.currentSettings(suite, row).catch(() => null) : null;
    const currentKey = current ? generationCacheKey(current) : null;
    const stored = (isObject(row.generatedSettings) ? row.generatedSettings : null) as StoredGeneration | null;
    const ontology = row.generatedOntologyId
      ? await this.prisma.ontology.findUnique({
          where: { id: row.generatedOntologyId },
          select: { id: true, status: true, dataAgentEnabled: true, sourceModelHash: true, updatedAt: true },
        })
      : null;
    const run = row.generatedRunId
      ? await this.prisma.semanticModelRun.findUnique({
          where: { id: row.generatedRunId },
          select: {
            id: true,
            status: true,
            promptTokens: true,
            completionTokens: true,
            totalTokens: true,
            llmCalls: true,
            llmProvider: true,
            llmModel: true,
            startedAt: true,
            completedAt: true,
          },
        })
      : null;
    return {
      key,
      status: row.generatedStatus as GeneratedStatus,
      /** The steps of the latest generation or removal (#829); null when none was recorded. */
      progress: suiteProgress(row, 'generated'),
      semanticModelId: row.generatedSemanticModelId,
      ontology: ontology
        ? { id: ontology.id, status: ontology.status, dataAgentEnabled: ontology.dataAgentEnabled, builtAt: ontology.updatedAt }
        : null,
      run,
      generatedAt: row.generatedAt,
      errorMessage: row.generatedErrorMessage,
      /** The settings the variant was generated with differ from the current ones: regenerate to use it. */
      stale: row.generatedStatus === 'ready' && !!currentKey && row.generatedCacheKey !== currentKey,
      cacheKey: row.generatedCacheKey,
      currentCacheKey: currentKey,
      settings: stored
        ? {
            suiteVersion: stored.suiteVersion,
            dataFingerprint: stored.dataFingerprint,
            provider: stored.provider,
            model: stored.model,
          }
        : null,
      usage: stored?.usage ?? null,
      cost: priced(stored?.cost),
      score: (row.generatedScore as unknown as SemanticModelScore | null) ?? null,
    };
  }

  /**
   * Cost of generated semantics for a benchmark estimate (BM.19): zero when a
   * current variant is cached, else the last generation's tokens priced at
   * today's prices (a lower bound when a model has no price), else unknown.
   * The estimate shows it apart from the trials' cost.
   */
  async estimate(key: string, prices: readonly PriceOverride[] = []): Promise<GenerationEstimate> {
    const suite = this.registry.load(key);
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key } });
    const stored = (row && isObject(row.generatedSettings) ? row.generatedSettings : null) as StoredGeneration | null;
    const known = priced(stored?.cost);
    const lastCost = known && { usd: known.usd, known: known.known };
    if (row && row.status === 'ready' && row.generatedStatus === 'ready') {
      const current = await this.currentSettings(suite, row).catch(() => null);
      if (current && row.generatedCacheKey === generationCacheKey(current)) {
        return { cached: true, needsGeneration: false, usd: 0, known: true, basis: 'cached', lastCost };
      }
    }
    const last = await this.prisma.semanticModelRun.findFirst({
      where: {
        ...(row?.generatedRunId ? { id: row.generatedRunId } : { connectionId: row?.connectionId ?? '00000000-0000-0000-0000-000000000000' }),
        promptTokens: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      select: { promptTokens: true, completionTokens: true, llmProvider: true, llmModel: true },
    });
    if (!last || !last.llmProvider || !last.llmModel) {
      return { cached: false, needsGeneration: true, usd: null, known: false, basis: 'none', lastCost };
    }
    const cost = costOfCall(
      { provider: last.llmProvider, model: last.llmModel, promptTokens: last.promptTokens ?? 0, completionTokens: last.completionTokens ?? 0 },
      await this.withStated(prices, last.llmProvider),
    );
    return { cached: false, needsGeneration: true, usd: cost.known ? cost.usd : null, known: cost.known, basis: 'last_generation', lastCost };
  }

  /**
   * The generated variant a benchmark arm answers on: ready, and generated
   * with the current settings. Throws 409 otherwise (the runner calls it at
   * start for any arm with semantics `generated`).
   */
  async requireCurrent(key: string): Promise<{ ontologyId: string; semanticModelId: string; modelHash: string; cacheKey: string }> {
    const suite = this.registry.load(key);
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key } });
    if (!row || row.generatedStatus !== 'ready' || !row.generatedOntologyId || !row.generatedSemanticModelId) {
      throw new ConflictException({
        code: 'GENERATED_SEMANTICS_NOT_READY',
        message: `Suite "${key}" has no generated semantic model: generate it first (POST /api/benchmarks/suites/${key}/generated)`,
      });
    }
    const current = await this.currentSettings(suite, row);
    if (row.generatedCacheKey !== generationCacheKey(current)) {
      throw new ConflictException({
        code: 'GENERATED_SEMANTICS_STALE',
        message: `The generated semantic model of suite "${key}" was made with other settings, suite version or data: regenerate it first`,
      });
    }
    const ontology = await this.prisma.ontology.findUnique({ where: { id: row.generatedOntologyId }, select: { status: true } });
    if (ontology?.status !== 'ready') {
      throw new ConflictException({
        code: 'GENERATED_SEMANTICS_NOT_READY',
        message: `The generated ontology of suite "${key}" is ${ontology?.status ?? 'missing'}: generate it again`,
      });
    }
    const model = await this.prisma.semanticModel.findUnique({ where: { id: row.generatedSemanticModelId }, select: { model: true } });
    return {
      ontologyId: row.generatedOntologyId,
      semanticModelId: row.generatedSemanticModelId,
      modelHash: hashSemanticModel(model?.model ?? null),
      cacheKey: row.generatedCacheKey!,
    };
  }

  // ─── Operations ───────────────────────────────────────────────────────────

  /**
   * `POST /api/benchmarks/suites/:key/generated` (202). Reuses a ready variant
   * generated with the current settings (`reused: true`, nothing spent)
   * unless `regenerate` is true; otherwise runs the agent in the background.
   */
  async generate(key: string, user: RequestUser, options: { regenerate?: boolean } = {}) {
    const suite = this.registry.load(key);
    if (suite.manifest.sources) {
      // #649: the variant is generated from one connection and one schema
      throw new ConflictException({
        code: 'GENERATED_SEMANTICS_NOT_SUPPORTED',
        message: `Suite "${key}" reads several connections: it is measured with its gold semantics only`,
      });
    }
    if (!user.permissions?.includes(PERMISSIONS.ONTOLOGIES_WRITE)) {
      throw new ForbiddenException('Generating the suite semantic model builds an ontology as you: it also needs ontologies:write');
    }
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key } });
    if (!row) throw new NotFoundException(`Benchmark suite "${key}" is not installed`);
    if (row.status !== 'ready' || !row.connectionId || !row.databaseName || this.suites.isBusy(key)) {
      throw new ConflictException({ code: 'SUITE_NOT_READY', message: `Benchmark suite "${key}" is not installed and ready (${row.status})` });
    }
    if (String(suite.manifest.version) !== row.suiteVersion) {
      throw new ConflictException({
        code: 'SUITE_VERSION_MISMATCH',
        message: `Benchmark suite "${key}" is installed at version ${row.suiteVersion}, the pack is version ${suite.manifest.version}: restore it first`,
      });
    }
    await this.suites.assertNoLiveBenchmark(key);
    const settings = await this.currentSettings(suite, row);
    const cacheKey = generationCacheKey(settings);
    if (!options.regenerate && row.generatedStatus === 'ready' && row.generatedCacheKey === cacheKey) {
      return { ...(await this.status(key)), reused: true };
    }
    const { job } = await this.claim('generate', key, row.id, user.id);
    this.jobs.start(
      key,
      user.id,
      job,
      () => this.runGeneration(suite, row, settings, cacheKey, user, job),
      async (error) => {
        this.logger.error(`Benchmark suite ${key}: generation failed: ${errorText(error).slice(0, 8000)}`);
        await this.endFailed(job, row.id, error);
        await this.audit(user.id, row.id, { suiteKey: key, outcome: 'failed' }).catch(() => undefined);
      },
    );
    return { ...(await this.status(key)), reused: false };
  }

  /**
   * `DELETE /api/benchmarks/suites/:key/generated` (202): remove the variant
   * (model, ontology and graph) in the background. Whatever refuses it is
   * checked first, with nothing removed.
   */
  async remove(key: string, user: RequestUser) {
    this.registry.getManifest(key);
    const row = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: key } });
    if (!row) throw new NotFoundException(`Benchmark suite "${key}" is not installed`);
    this.suites.assertNotGenerating(row);
    await this.suites.assertNoLiveBenchmark(key);
    await this.suites.assertOnlyOwnOntology(row.generatedSemanticModelId, row.generatedOntologyId);
    await this.suites.leftoverGeneration(row);
    if (row.generatedStatus === 'none') return this.status(key);

    const { job } = await this.claim('remove_generated', key, row.id, user.id);
    this.jobs.start(
      key,
      user.id,
      job,
      () => this.runRemoval(key, row, user.id, job),
      async (error) => {
        this.logger.error(`Benchmark suite ${key}: removing the generated variant failed: ${errorText(error)}`);
        await this.endFailed(job, row.id, error);
        await this.audit(user.id, row.id, { suiteKey: key, outcome: 'failed' }, 'benchmark.suite_generated_removed').catch(() => undefined);
      },
    );
    return this.status(key);
  }

  /** 409 while the suite or its variant is busy, here or in another process. */
  private claim(kind: 'generate' | 'remove_generated', key: string, rowId: string, userId: string) {
    const busy = () => new ConflictException({ code: 'SUITE_BUSY', message: `Benchmark suite "${key}" is busy` });
    if (this.jobs.isRunning(key)) throw busy();
    return this.jobs.create(kind, userId, async (tx) => {
      const { count } = await tx.benchmarkSuiteInstall.updateMany({
        where: {
          id: rowId,
          // A variant can be removed from a suite whose own install failed
          status: { in: kind === 'generate' ? ['ready'] : ['ready', 'failed'] },
          generatedStatus: { notIn: GENERATED_BUSY },
        },
        data: { generatedStatus: kind === 'generate' ? 'generating' : 'uninstalling', generatedErrorMessage: null },
      });
      if (count === 0) throw busy();
      return { id: rowId };
    });
  }

  private async endFailed(job: SuiteJob, rowId: string, error: unknown): Promise<void> {
    const message = errorText(error).slice(0, 8000);
    if (!(await endSuiteJob(job, 'failed', (tx) => this.endUnfinished(tx, rowId, message), suiteErrorCode(error)))) {
      this.logger.error(`Could not record the failure of job ${job.id}`);
    }
  }

  private async runRemoval(key: string, row: BenchmarkSuiteInstall, userId: string, job: SuiteJob): Promise<void> {
    const leftover = await this.suites.leftoverGeneration(row);
    const variants = [
      { ontologyId: row.generatedOntologyId, semanticModelId: row.generatedSemanticModelId },
      ...(leftover ? [leftover] : []),
    ];
    await removalStep(job, 'delete_ontology', async () => {
      for (const { ontologyId } of variants) await this.suites.deleteGeneratedArtifacts(ontologyId, null, userId);
      return variants.some(({ ontologyId }) => ontologyId !== null);
    });
    await removalStep(job, 'delete_model', async () => {
      for (const { semanticModelId } of variants) await this.suites.deleteGeneratedArtifacts(null, semanticModelId, userId);
      return variants.some(({ semanticModelId }) => semanticModelId !== null);
    });
    const none = noVariant();
    if (!(await endSuiteJob(job, 'completed', (tx) => tx.benchmarkSuiteInstall.updateMany({ where: { id: row.id }, data: none })))) return;
    await this.audit(
      userId,
      row.id,
      { suiteKey: key, ontologyId: row.generatedOntologyId, semanticModelId: row.generatedSemanticModelId, outcome: 'removed' },
      'benchmark.suite_generated_removed',
    );
  }

  // ─── The generation ───────────────────────────────────────────────────────

  /** Agent run, ontology build, value index, score; then the new variant replaces the old one. */
  async runGeneration(
    suite: LoadedSuite,
    row: BenchmarkSuiteInstall,
    settings: GenerationSettings,
    cacheKey: string,
    person: PersonActor,
    job: SuiteJob,
  ): Promise<void> {
    const { id: userId } = person;
    const { manifest } = suite;
    const key = manifest.key;
    const connectionId = row.connectionId!;
    const databaseName = row.databaseName!;
    await job.stepStarted('generate_model', 100);
    this.suites.assertEmbeddingsAvailable();
    await this.removeLeftover(row, userId);
    const title = `${GENERATED_TITLE}${manifest.title}`;
    let semanticModelId: string | null = null;
    let ontologyId: string | null = null;
    let swapped = false;

    try {
      // 1. The semantic-model agent, as the product runs it, on the read-only login
      const { run, done: ended } = await this.semanticModels.startRun(
        {
          connectionId,
          databaseName,
          selectedSchemas: [manifest.schemaName],
          selectedTables: manifest.tableOrder.map((t) => `${manifest.schemaName}.${t}`),
          name: title,
        },
        person,
        // The suite install made this connection; nobody tests it by hand. The variant
        // being replaced has the same name until the new one is ready.
        { trustedConnections: true, allowTakenName: true, partOfJob: true },
      );
      const runEnded = new AbortController();
      const following = this.followRun(run.id, person, job, runEnded.signal);
      let result: Awaited<typeof ended>;
      try {
        await this.prisma.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { generatedRunId: run.id } });
        result = await ended;
      } catch (error) {
        // Nobody would find the model of this run
        await this.stopRun(run.id, person);
        throw error;
      } finally {
        runEnded.abort();
        await following;
      }
      const done = await this.semanticModels.getRun(run.id);
      // SMQ.2: a model with a fatal structural issue fails the run and is not saved
      if (done.status === 'failed') throw agentFailed(done.errorMessage ?? 'run failed');
      if (!result || done.status === 'cancelled') throw agentFailed('its run was stopped');
      const { usage, error: agentWarning } = result;
      semanticModelId = done.semanticModelId ?? null;
      if (!semanticModelId) throw new SuiteStepError('agent_failed', 'The semantic-model agent produced no model');
      const model = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { model: true } });
      await job.stepEnded('generate_model', 'done');

      // 2. Ontology from the generated model, switched off at once (only the benchmark answers on it)
      await job.stepStarted('build_ontology');
      const created = await this.ontologies.create(
        {
          name: title,
          description: `Benchmark suite ${key}, built from Knecta's generated semantic model (managed by the suite; regenerate from the suite page)`,
          semanticModelId,
        },
        person,
      );
      ontologyId = created.id;
      await this.prisma.ontology.update({ where: { id: created.id }, data: { dataAgentEnabled: false } });
      if (created.status !== 'ready') throw new SuiteStepError('ontology_failed', `Ontology creation failed: ${created.errorMessage ?? created.status}`);
      await this.suites.assertOntologyEmbedded(created.id);
      await this.suites.waitForValueIndex(created.id, 0);
      await job.stepEnded('build_ontology', 'done');

      // 3. Score against gold on the suite data. A public pack (BM.21) has no gold model: no score.
      await job.stepStarted('score');
      const score = manifest.publicPack
        ? null
        : await scoreSemanticModel(manifest.buildSemanticModel(), model?.model ?? null, this.metricRunner(connectionId, databaseName), {
            // SMQ.10: datatype reference and rejected-proposal counts
            schemaTypes: suiteSchemaTypes(manifest),
            elements: await this.prisma.semanticModelElement.findMany({
              where: { semanticModelId },
              select: { kind: true, inModel: true, reasonCode: true },
            }),
          });
      if (score === null) await job.skip('score', 'no_gold_model');
      else await job.stepEnded('score', 'done');

      // 4. Cost of the run, call by call
      const prices = await this.withStated(await this.prices(), settings.provider);
      const cost = costOfAnswer(
        usage.calls.map((c) => ({
          provider: settings.provider,
          model: settings.model,
          promptTokens: c.promptTokens,
          completionTokens: c.completionTokens,
          startedAt: c.at,
        })),
        prices,
      );
      const stored: StoredGeneration = {
        ...settings,
        usage: usage.totals(),
        cost: { usd: cost.usd, known: cost.known, unpricedModels: cost.unpricedModels },
        agentWarning,
      };

      // 5. Swap in the new variant together with the end of the job, then delete the previous one
      const previous = await this.prisma.benchmarkSuiteInstall.findUnique({
        where: { id: row.id },
        select: { generatedOntologyId: true, generatedSemanticModelId: true },
      });
      const variant = {
        generatedStatus: 'ready',
        generatedSemanticModelId: semanticModelId,
        generatedOntologyId: ontologyId,
        generatedRunId: run.id,
        generatedCacheKey: cacheKey,
        generatedSettings: stored as unknown as Prisma.InputJsonValue,
        generatedScore: score === null ? Prisma.DbNull : (score as unknown as Prisma.InputJsonValue),
        generatedErrorMessage: null,
        generatedAt: new Date(),
      };
      swapped = await endSuiteJob(job, 'completed', (tx) => tx.benchmarkSuiteInstall.update({ where: { id: row.id }, data: variant }));
      if (!swapped) {
        // The database did not answer. The commit may have gone through, so nothing is deleted here: the sweep and the next generation decide
        this.logger.error(`Could not record the generated variant of ${key}`);
        return;
      }
      if (previous && (previous.generatedOntologyId !== ontologyId || previous.generatedSemanticModelId !== semanticModelId)) {
        await this.suites
          .deleteGeneratedArtifacts(
            previous.generatedOntologyId !== ontologyId ? previous.generatedOntologyId : null,
            previous.generatedSemanticModelId !== semanticModelId ? previous.generatedSemanticModelId : null,
            userId,
          )
          .catch((e) => this.logger.warn(`Could not delete the previous generated variant of ${key}: ${errorText(e)}`));
      }
      await this.audit(userId, row.id, {
        suiteKey: key,
        suiteVersion: manifest.version,
        runId: run.id,
        semanticModelId,
        ontologyId,
        llmCalls: stored.usage!.llmCalls,
        promptTokens: stored.usage!.promptTokens,
        completionTokens: stored.usage!.completionTokens,
        costKnown: cost.known,
        outcome: 'ready',
      });
      this.logger.log(
        score
          ? `Benchmark suite ${key}: generated semantics ready (ontology ${ontologyId}; relationships F1 ${score.relationships.f1}, ` +
              `metrics F1 ${score.metrics.f1}, primary keys F1 ${score.primaryKeys.f1})`
          : `Benchmark suite ${key}: generated semantics ready (ontology ${ontologyId}; public pack, no gold model to score against)`,
      );
    } catch (error) {
      // The new variant is in use: only a write after the swap, such as the audit row, failed
      if (swapped) throw error;
      // Nothing half-built stays behind; the previous variant (if any) is untouched
      await this.suites
        .deleteGeneratedArtifacts(ontologyId, semanticModelId, userId)
        .catch((e) => this.logger.warn(`Could not clean up a failed generation of ${key}: ${errorText(e)}`));
      throw error;
    }
  }

  /** What a generation whose process stopped left behind. It costs space only, so a failure here stops nothing. */
  private async removeLeftover(row: BenchmarkSuiteInstall, userId: string): Promise<void> {
    try {
      const leftover = await this.suites.leftoverGeneration(row);
      if (leftover) await this.suites.deleteGeneratedArtifacts(leftover.ontologyId, leftover.semanticModelId, userId);
    } catch (error) {
      this.logger.warn(`Could not delete what an interrupted generation of ${row.suiteKey} left: ${errorText(error)}`);
    }
  }

  /**
   * Until `ended`: shows the percentage the agent run writes on its own row as
   * that of `generate_model`, and stops the run when this job is stopped.
   * Never rejects.
   */
  private async followRun(runId: string, person: PersonActor, job: SuiteJob, ended: AbortSignal): Promise<void> {
    const wake = AbortSignal.any([ended, job.signal]);
    while (!ended.aborted) {
      if (job.signal.aborted) {
        if (await this.stopRun(runId, person)) return;
        await delay(RUN_POLL_MS, undefined, { signal: ended, ref: false }).catch(() => undefined);
        continue;
      }
      await delay(RUN_POLL_MS, undefined, { signal: wake, ref: false }).catch(() => undefined);
      if (wake.aborted) continue;
      const run = await this.prisma.semanticModelRun.findUnique({ where: { id: runId }, select: { progress: true } }).catch(() => null);
      const percent = (run?.progress as { percentComplete?: unknown } | null | undefined)?.percentComplete;
      if (typeof percent === 'number') job.advance('generate_model', percent);
    }
  }

  /** False when it could not be told: the run may still go on. */
  private async stopRun(runId: string, person: PersonActor): Promise<boolean> {
    try {
      await this.semanticModels.cancelRun(runId, person);
      return true;
    } catch (error) {
      // It ended by itself meanwhile, or is gone
      if (error instanceof ConflictException || error instanceof NotFoundException) return true;
      this.logger.warn(`Could not stop run ${runId}: ${errorText(error)}`);
      return false;
    }
  }

  /** Evaluates a metric SELECT on the suite's read-only connection (read-only validator first). */
  metricRunner(connectionId: string, databaseName: string): MetricQueryRunner {
    return async (sql: string) => {
      const { data } = await this.discovery.executeQuery(connectionId, sql, 1, databaseName);
      return data.rows[0]?.[0] ?? null;
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** The settings a generation now would use; their hash is the cache key. */
  async currentSettings(suite: LoadedSuite, row: Pick<BenchmarkSuiteInstall, 'dataFingerprint'>): Promise<GenerationSettings> {
    const llm = await this.agent.describeLlm();
    const settings = await this.systemSettings.getSettings();
    return {
      suiteKey: suite.manifest.key,
      suiteVersion: String(suite.manifest.version),
      dataFingerprint: row.dataFingerprint ?? null,
      provider: llm.provider,
      model: llm.model,
      agentConfig: (settings.agentConfigs as any)?.semanticModel ?? null,
    };
  }

  /** With the prices stated for the models of the provider (#1389), after the settings. */
  private async withStated(prices: readonly PriceOverride[], provider: string): Promise<PriceOverride[]> {
    return withBenchmarkPrices(prices, statedPrices(await this.agent.modelFacts(provider)));
  }

  private async prices(): Promise<PriceOverride[]> {
    try {
      const settings = await this.systemSettings.getSettings();
      return (settings.benchmarks?.prices ?? []) as PriceOverride[];
    } catch {
      return [];
    }
  }

  private async audit(actorUserId: string, targetId: string, meta: Record<string, unknown>, action = 'benchmark.suite_generated') {
    await this.prisma.auditEvent.create({
      data: { actorUserId, action, targetType: 'benchmark_suite', targetId, meta: meta as any },
    });
  }
}

const agentFailed = (reason: string) => new SuiteStepError('agent_failed', `The semantic-model agent failed: ${reason}`);

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
