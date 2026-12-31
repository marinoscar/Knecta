/**
 * Starts, runs, cancels and resumes answer benchmarks (BM.9, #246;
 * docs/specs/BENCHMARKS.md §8.4, §9, §12, §13).
 *
 * Knecta has no job queue: the state lives in `benchmarks` and
 * `benchmark_trials`, and an in-process loop advances it one trial at a time.
 *
 * - Every write that moves a status is conditional (`updateMany` with the
 *   expected status in `where`), so a repeated pass, a cancel racing the loop
 *   or a second process cannot move a row twice. A trial is claimed
 *   (`pending` → `running`) before it runs: a trial runs at most once.
 * - One benchmark is live (`queued` or `running`) per deployment.
 * - Before each trial: a trial still `running` that this process is not
 *   running was interrupted by a stop or crash and is recorded as an `error`
 *   (`interrupted`); it is never run again. Then the health stop (five `error`
 *   verdicts in a row → `failed`) and the budget (`spent_usd` ≥ budget →
 *   `completed`); either skips the remaining trials.
 * - A trial that outlives `trialTimeoutSeconds` is an `error`: the executor
 *   stops waiting at the timeout; the runner adds a guard (timeout plus a
 *   grace period) for a trial stuck outside the agent call.
 * - On API start (`onApplicationBootstrap`) a `queued` or `running` benchmark
 *   resumes; a benchmark that ended without its cached scorecard gets one.
 *
 * `executeAgent` takes no abort signal: a stopped or timed-out trial's agent
 * call may finish in the background. Its late result is discarded (the
 * executor's final write is conditional on `running`).
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { randomInt } from 'crypto';
import { metrics, type Counter } from '@opentelemetry/api';
import { Prisma, type Benchmark, type BenchmarkTrial } from '@prisma/client';
import { isAdministrator, type PersonActor } from '../../access/access-actor';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { LlmService } from '../../llm/llm.service';
import { readArmModels } from '../model-arms';
import { statedPricesOf } from '../model-prices';
import { SuiteRegistry } from '../suites/suite-registry';
import { SuiteInstallService } from '../suites/suite-install.service';
import { computeSemanticsFingerprint } from '../suites/semantics-fingerprint';
import type { BenchmarkQuestion } from '../suites/questions';
import { TrialExecutor, type TrialExecutionResult } from '../trials/trial-executor.service';
import { GeneratedSemanticsService } from '../generated/generated-semantics.service';
import { benchmarkConfigSchema, benchmarkResultSummarySchema, type BenchmarkArm, type BenchmarkConfig } from '../benchmarks.schemas';
import {
  computeScorecard,
  isScorecardCurrent,
  type Scorecard,
  type ScorecardGuardOutcome,
  type ScorecardTrialResearch,
  type ScorecardTrialInput,
  type TrialVerdict,
} from '../scorecard';
import { planTrialOrder } from './trial-order';
import { selectBenchmarkQuestions } from './select-questions';
import { startBenchmarkSchema, type StartBenchmarkInput } from './start-benchmark.schema';
import { isOntologySuiteKey } from '../own-ontology/ontology-suite';
import { OwnOntologySuiteService, type OntologySuiteStart } from '../own-ontology/own-ontology-suite.service';
import type { TrialSuiteTarget } from '../trials/trial-executor.service';
import { armTrialTimeoutSeconds, snapshotResearchMaxDuration } from './trial-timeout';
import { resolveDataAgentSettings, resolveLlmSettings } from '../../common/schemas/settings.schema';

export const LIVE_BENCHMARK_STATUSES = ['queued', 'running'] as const;
export const TERMINAL_BENCHMARK_STATUSES = ['completed', 'cancelled', 'failed'] as const;
/** `error` verdicts in a row (in run order) that stop a benchmark as `failed`. */
export const CONSECUTIVE_ERROR_LIMIT = 5;
/** Extra time the runner gives a trial beyond `trialTimeoutSeconds` before it stops waiting. */
export const TRIAL_GUARD_GRACE_MS = 60_000;

/** `failure_reason` of trials the runner itself ends. */
export const RUNNER_REASONS = {
  interrupted: 'interrupted',
  timeout: 'timeout',
  runnerError: 'grader_error',
  cancelled: 'cancelled',
  budget: 'budget_reached',
  errorLimit: 'error_limit',
  gaveUp: 'runner_gave_up',
  starterLost: 'starter_not_administrator',
} as const;

const DEFAULT_HEALTH_MAX_ERROR_RATE = 0.05;
/** Postgres advisory lock key serialising `start` (one live benchmark). */
const START_LOCK_KEY = 0x6b6e6274; // "knbt"

interface RunningTrial {
  trialId: string;
  stop: () => void;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

@Injectable()
export class BenchmarksService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BenchmarksService.name);
  /** Advance loops of this process, by benchmark id. */
  private readonly loops = new Map<string, Promise<void>>();
  /** The trial this process is running, by benchmark id. */
  private readonly running = new Map<string, RunningTrial>();
  private shuttingDown = false;
  /** Wait after a failed loop pass before the next (tests shorten it). */
  retryDelayMs = 5_000;
  /** Failed loop passes in a row after which the loop stops (the benchmark resumes at the next start). */
  maxLoopFailures = 10;

  private readonly startedCounter: Counter;
  private readonly trialsCounter: Counter;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: SuiteRegistry,
    private readonly suites: SuiteInstallService,
    private readonly executor: TrialExecutor,
    private readonly systemSettings: SystemSettingsService,
    private readonly llm: LlmService,
    @Optional() private readonly generated?: GeneratedSemanticsService,
    /** Ontology suites (BM.20, `ontology:<id>`); always provided by BenchmarksModule. */
    @Optional() private readonly ownOntology?: OwnOntologySuiteService,
  ) {
    const meter = metrics.getMeter('knecta.benchmarks');
    this.startedCounter = meter.createCounter('app.benchmarks.started', { description: 'Benchmarks started' });
    this.trialsCounter = meter.createCounter('app.benchmarks.trials', { description: 'Benchmark trials by verdict' });
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /** Resume a live benchmark; cache the scorecard of one that ended without it. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const live = await this.prisma.benchmark.findMany({
        where: { status: { in: [...LIVE_BENCHMARK_STATUSES] } },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      for (const b of live) {
        this.logger.log(`Resuming benchmark ${b.id}`);
        this.kick(b.id);
      }
      const uncached = await this.prisma.benchmark.findMany({
        where: { status: { in: [...TERMINAL_BENCHMARK_STATUSES] }, summary: { equals: Prisma.AnyNull } },
        select: { id: true },
      });
      for (const b of uncached) await this.getScorecard(b.id).catch(() => undefined);
    } catch (err) {
      this.logger.warn(`Could not resume benchmarks: ${messageOf(err)}`);
    }
  }

  /** Stop picking new trials. A trial in flight stays `running` and is recorded as interrupted at the next start. */
  onModuleDestroy(): void {
    this.shuttingDown = true;
    for (const r of this.running.values()) r.stop();
  }

  /** Resolves when this process's loop for the benchmark ends. For tests and shutdown. */
  async waitForIdle(id: string): Promise<void> {
    while (this.loops.has(id)) await this.loops.get(id);
  }

  // ─── Start ────────────────────────────────────────────────────────────────

  async start(rawInput: StartBenchmarkInput, user: { id: string }): Promise<Benchmark> {
    const parsedInput = startBenchmarkSchema.safeParse(rawInput);
    if (!parsedInput.success) {
      throw new BadRequestException({
        code: 'INVALID_BENCHMARK',
        message: 'Invalid benchmark',
        details: parsedInput.error.flatten(),
      });
    }
    const input = parsedInput.data;
    const settings = await this.systemSettings.getSettings();
    const bs = settings.benchmarks;
    if (!bs.enabled) {
      throw new ForbiddenException({ code: 'BENCHMARKS_DISABLED', message: 'Benchmarks are switched off in the system settings' });
    }
    // DA4.15: a deep_research arm needs an agent, so not schema_only
    for (const a of input.arms) {
      if (a.agentMode !== 'deep_research') continue;
      if (a.mode === 'schema_only') {
        throw this.invalid(`Arm "${a.label}" is schema_only: it has no agent, so it cannot use "deep_research"`);
      }
    }

    // Suite: a built-in suite installed, ready, same version, ontology built
    // from the current model; or an ontology suite (BM.20).
    if (isOntologySuiteKey(input.suiteKey)) {
      for (const a of input.arms) {
        // The control arm reads a suite's frozen schema dump; an ontology suite has none.
        if (a.mode === 'schema_only') {
          throw this.invalid('A schema_only arm needs a built-in suite: an ontology suite has no frozen schema dump');
        }
        // Generated semantics are generated for a built-in suite's database; an ontology suite is measured as it is.
        if (a.semantics === 'generated') {
          throw this.invalid(`Arm "${a.label}" uses generated semantics: an ontology suite is measured with its own semantics only`);
        }
      }
    }
    // A public pack (BM.21) may give its per-question hints; no other suite has any.
    const publicPack = isOntologySuiteKey(input.suiteKey) ? null : (this.registry.load(input.suiteKey).manifest.publicPack ?? null);
    if (input.hints && !publicPack?.hintsAvailable) {
      throw this.invalid(`Suite "${input.suiteKey}" has no per-question hints`);
    }
    const target = isOntologySuiteKey(input.suiteKey)
      ? await this.ownOntologySuites().prepareStart(input.suiteKey, input.questionIds, input.categories)
      : await this.builtInStart(input);
    const questions = target.questions;

    // Arms: 1..maxArms, unique labels, a configured provider.
    if (input.arms.length > bs.maxArms) {
      throw this.invalid(`At most ${bs.maxArms} arms (benchmarks.maxArms); got ${input.arms.length}`);
    }
    const labels = new Set<string>();
    for (const arm of input.arms) {
      const key = arm.label.trim().toLowerCase();
      if (labels.has(key)) throw this.invalid(`Duplicate arm label "${arm.label}"`);
      labels.add(key);
    }
    const providers = await this.llm.getEnabledProviders();
    const configured = new Set(providers.flatMap((p) => [p.type, p.name]).filter((v): v is string => !!v));
    for (const arm of input.arms) {
      if (arm.provider && !configured.has(arm.provider)) {
        throw new BadRequestException({
          code: 'PROVIDER_NOT_CONFIGURED',
          message: `LLM provider "${arm.provider}" of arm "${arm.label}" is not configured or not enabled`,
        });
      }
    }
    const models = await readArmModels(this.llm, input.arms);
    // DRD.2 (#448): a deep_research arm records its effective trial timeout, so a reader sees it
    const trialTimeoutSeconds = input.trialTimeoutSeconds ?? bs.trialTimeoutSeconds;
    const researchMaxDuration = resolveDataAgentSettings((settings as { dataAgent?: unknown }).dataAgent).research.maxDurationSeconds;
    const arms: BenchmarkArm[] = input.arms.map((a, i) => {
      const { modelId, ...given } = a;
      const registered = modelId ? models[modelId] : null;
      const arm: BenchmarkArm = {
        ...given,
        ref: a.ref ?? `arm-${i + 1}`,
        provider: registered?.provider.type ?? a.provider!,
        ...(registered ? { model: registered.model, modelId, modelName: registered.name } : {}),
      };
      const effective = armTrialTimeoutSeconds(trialTimeoutSeconds, arm, researchMaxDuration);
      return a.agentMode === 'deep_research' && a.mode !== 'schema_only' ? { ...arm, trialTimeoutSeconds: effective } : arm;
    });

    const configParse = benchmarkConfigSchema.safeParse({
      questionIds: questions.map((q) => q.id),
      categories: input.categories,
      arms,
      trialsPerQuestion: input.trialsPerQuestion ?? bs.defaultTrials,
      budgetUsd: input.budgetUsd ?? bs.defaultBudgetUsd,
      trialTimeoutSeconds,
      orderSeed: input.orderSeed ?? randomInt(0, 2147483647),
      // BM.21: recorded only for a public pack, so built-in configs are unchanged
      ...(publicPack ? { hints: input.hints === true, gradingRule: publicPack.gradingRule } : {}),
    });
    if (!configParse.success) {
      throw new BadRequestException({ code: 'INVALID_BENCHMARK', message: 'Invalid benchmark', details: configParse.error.flatten() });
    }
    const config = configParse.data;
    const planned = planTrialOrder(questions, config.arms, config.trialsPerQuestion, config.orderSeed);
    const byId = new Map(questions.map((q) => [q.id, q]));

    // Kept with the benchmark, so all its trials are priced alike
    const modelPrices = await statedPricesOf(this.llm, config.arms.filter((arm) => !arm.modelId));
    const settingsSnapshot = {
      dataAgent: settings.dataAgent ?? null,
      agentConfigs: { dataAgent: (settings.agentConfigs as any)?.dataAgent ?? {} },
      benchmarks: { prices: bs.prices ?? [], healthMaxErrorRate: bs.healthMaxErrorRate, ...(modelPrices.length > 0 ? { modelPrices } : {}) },
      // #1562: the API OpenAI was called through; each trial reads the setting of its time
      llm: resolveLlmSettings(settings.llm),
      // #1395: the registered models of the arms as they are now; no credential and no address
      ...(Object.keys(models).length > 0 ? { models } : {}),
    };

    const benchmark = await this.prisma.$transaction(async (tx) => {
      // Serialise concurrent starts; the live check below then sees committed rows.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${START_LOCK_KEY})`;
      const live = await tx.benchmark.count({ where: { status: { in: [...LIVE_BENCHMARK_STATUSES] } } });
      if (live > 0) {
        throw new ConflictException({
          code: 'BENCHMARK_RUNNING',
          message: 'A benchmark is already queued or running; wait for it or cancel it first',
        });
      }
      const created = await tx.benchmark.create({
        data: {
          userId: user.id,
          name: input.name,
          suiteKey: target.suiteKey,
          suiteVersion: target.suiteVersion,
          status: 'queued',
          config: config as any,
          semanticsState: target.semanticsState,
          semanticsFingerprint: target.semanticsFingerprint,
          settingsSnapshot: settingsSnapshot as any,
          commit: (process.env.KNECTA_GIT_SHA ?? '').trim().slice(0, 64) || null,
          baselineId: input.baselineId ?? null,
        },
      });
      await tx.benchmarkTrial.createMany({
        data: planned.map((t) => ({
          benchmarkId: created.id,
          questionId: t.questionId,
          category: t.category,
          armRef: t.armRef,
          armLabel: t.armLabel,
          trialIndex: t.trialIndex,
          slot: t.slot,
          status: 'pending',
          expectedOutcome: byId.get(t.questionId)?.expect ?? 'answer',
        })),
      });
      return created;
    });

    await this.audit(user.id, 'benchmark.started', benchmark.id, {
      suiteKey: benchmark.suiteKey,
      suiteVersion: benchmark.suiteVersion,
      arms: config.arms.length,
      questions: questions.length,
      trialsPerQuestion: config.trialsPerQuestion,
      trials: planned.length,
      budgetUsd: config.budgetUsd,
    });
    this.startedCounter.add(1);
    this.logger.log(`Benchmark ${benchmark.id} queued: ${planned.length} trials`);
    this.kick(benchmark.id);
    return benchmark;
  }

  /**
   * A built-in suite: installed, ready, same version; the gold ontology built
   * from the current model when an arm uses gold semantics, and current
   * generated semantics when an arm uses them (BM.19).
   */
  private async builtInStart(input: StartBenchmarkInput): Promise<OntologySuiteStart> {
    const suite = this.registry.load(input.suiteKey);
    const view = await this.suites.get(input.suiteKey);
    // A public pack (BM.21) has no gold model or ontology: its arms use generated semantics
    const publicPack = suite.manifest.publicPack ?? null;
    if (!view.install || view.install.status !== 'ready' || (!publicPack && (!view.semantics || !view.ontology))) {
      throw new ConflictException({
        code: 'SUITE_NOT_READY',
        message: `Benchmark suite "${input.suiteKey}" is not installed and ready (${view.state})`,
      });
    }
    if (view.versionMismatch) {
      throw new ConflictException({
        code: 'SUITE_VERSION_MISMATCH',
        message: `Benchmark suite "${input.suiteKey}" is installed at version ${view.install.suiteVersion}, the pack is version ${suite.manifest.version}: restore it first`,
      });
    }
    // Semantics of the ontology arms (BM.19): gold (installed) or generated
    const ontologyArms = input.arms.filter((a) => (a.mode ?? 'ontology') !== 'schema_only');
    const usesGenerated = ontologyArms.some((a) => a.semantics === 'generated');
    const usesGold = publicPack
      ? false
      : ontologyArms.some((a) => (a.semantics ?? 'gold') === 'gold') || ontologyArms.length === 0;
    if (publicPack) {
      const gold = ontologyArms.find((a) => (a.semantics ?? 'gold') === 'gold');
      if (gold) {
        throw this.invalid(`Suite "${input.suiteKey}" is a public pack with no gold semantics: arm "${gold.label}" must use semantics "generated"`);
      }
    }
    for (const a of input.arms) {
      if (a.mode === 'schema_only' && a.semantics === 'generated') {
        throw this.invalid(`Arm "${a.label}" is schema_only: it has no semantics, so it cannot use "generated"`);
      }
    }
    // #649: both work on one database: a control call reads one schema dump, a generation one connection
    if (suite.manifest.sources && (usesGenerated || ontologyArms.length < input.arms.length)) {
      throw this.invalid(`Suite "${input.suiteKey}" reads several connections: its arms use mode "ontology" with gold semantics only`);
    }
    let generatedInfo: Awaited<ReturnType<GeneratedSemanticsService['requireCurrent']>> | null = null;
    if (usesGenerated) {
      if (!this.generated) {
        throw new ConflictException({ code: 'GENERATED_SEMANTICS_NOT_READY', message: 'Generated semantics are not available' });
      }
      generatedInfo = await this.generated.requireCurrent(input.suiteKey);
    }
    if (usesGold && view.ontology?.outOfDate) {
      throw new ConflictException({
        code: 'ONTOLOGY_OUT_OF_DATE',
        message: `The ontology of suite "${input.suiteKey}" was not built from its current semantic model (${view.ontology?.outOfDate}): rebuild it first`,
      });
    }
    return {
      suiteKey: suite.manifest.key,
      suiteVersion: String(suite.manifest.version),
      questions: selectBenchmarkQuestions(suite.questions, input.questionIds, input.categories),
      semanticsState: usesGenerated && !usesGold ? 'generated' : (view.semantics?.state ?? 'factory'),
      semanticsFingerprint: computeSemanticsFingerprint({
        suiteKey: suite.manifest.key,
        suiteVersion: suite.manifest.version,
        modelHash: view.semantics?.currentModelHash ?? 'none',
        examplesHash: view.semantics?.currentExamplesHash ?? 'none',
        dataFingerprint: view.install.dataFingerprint,
        generated: generatedInfo ? { modelHash: generatedInfo.modelHash, cacheKey: generatedInfo.cacheKey } : null,
      }),
    };
  }

  private ownOntologySuites(): OwnOntologySuiteService {
    if (!this.ownOntology) throw new Error('Ontology suites are not available (OwnOntologySuiteService missing)');
    return this.ownOntology;
  }

  // ─── Cancel ───────────────────────────────────────────────────────────────

  /** Cancel a live benchmark: pending trials skipped, the running trial stopped. */
  async cancel(id: string, user: { id: string }): Promise<Benchmark> {
    const before = await this.prisma.benchmark.findUnique({ where: { id } });
    if (!before) throw new NotFoundException(`Benchmark ${id} not found`);
    if (before.status === 'cancelled') return before;
    const moved = await this.prisma.benchmark.updateMany({
      where: { id, status: { in: [...LIVE_BENCHMARK_STATUSES] } },
      data: { status: 'cancelled', completedAt: new Date() },
    });
    if (moved.count === 0) {
      const now = await this.prisma.benchmark.findUnique({ where: { id } });
      if (now?.status === 'cancelled') return now;
      throw new ConflictException({
        code: 'BENCHMARK_NOT_LIVE',
        message: `Benchmark ${id} has ended (${now?.status ?? before.status})`,
      });
    }
    // The running trial (if any) is stopped as well as the pending ones.
    const skipped = await this.skipTrials(id, ['pending', 'running'], RUNNER_REASONS.cancelled);
    this.running.get(id)?.stop();
    const trials = await this.prisma.benchmarkTrial.count({ where: { benchmarkId: id, status: 'completed' } });
    await this.audit(user.id, 'benchmark.cancelled', id, { completedTrials: trials, skippedTrials: skipped });
    this.logger.log(`Benchmark ${id} cancelled: ${skipped} trial(s) skipped`);
    await this.cacheScorecard(id);
    return (await this.prisma.benchmark.findUnique({ where: { id } }))!;
  }

  // ─── Scorecard ────────────────────────────────────────────────────────────

  /**
   * The scorecard: computed live while the benchmark is live; for an ended
   * benchmark the cached `summary`, recomputed (and cached again) when it is
   * missing or of another scorecard version.
   */
  async getScorecard(id: string): Promise<Scorecard> {
    const benchmark = await this.prisma.benchmark.findUnique({ where: { id } });
    if (!benchmark) throw new NotFoundException(`Benchmark ${id} not found`);
    const terminal = (TERMINAL_BENCHMARK_STATUSES as readonly string[]).includes(benchmark.status);
    if (terminal && isScorecardCurrent(benchmark.summary)) return benchmark.summary;
    const scorecard = await this.computeFor(benchmark);
    if (terminal) {
      await this.prisma.benchmark.updateMany({
        where: { id, status: benchmark.status },
        data: { summary: scorecard as any },
      });
    }
    return scorecard;
  }

  private async cacheScorecard(id: string): Promise<void> {
    try {
      await this.getScorecard(id);
    } catch (err) {
      this.logger.warn(`Benchmark ${id}: scorecard not cached: ${messageOf(err)}`);
    }
  }

  private async computeFor(benchmark: Benchmark): Promise<Scorecard> {
    const config = benchmarkConfigSchema.safeParse(benchmark.config);
    const arms = config.success ? config.data.arms : [];
    const modeOf = new Map(arms.map((a) => [a.ref, a.mode]));
    const rows = await this.prisma.benchmarkTrial.findMany({ where: { benchmarkId: benchmark.id }, orderBy: { slot: 'asc' } });
    const snapshot: unknown = benchmark.settingsSnapshot;
    const snapshotRate = isObject(snapshot) ? snapshot.benchmarks?.healthMaxErrorRate : undefined;
    let healthMaxErrorRate = typeof snapshotRate === 'number' ? snapshotRate : undefined;
    if (healthMaxErrorRate === undefined) {
      healthMaxErrorRate = await this.systemSettings
        .getSettings()
        .then((s) => s.benchmarks.healthMaxErrorRate)
        .catch(() => DEFAULT_HEALTH_MAX_ERROR_RATE);
    }
    // Two registered models can have the same provider type and name there: the id tells which arms are the same model
    return computeScorecard({
      trials: rows.map((r) => toScorecardTrial(r, modeOf.get(r.armRef) ?? 'ontology')),
      arms: arms.map((a) => ({ ref: a.ref, label: a.label, mode: a.mode, provider: a.provider, model: a.modelId ?? a.model ?? null })),
      healthMaxErrorRate: healthMaxErrorRate ?? DEFAULT_HEALTH_MAX_ERROR_RATE,
      trialsPerQuestion: config.success ? config.data.trialsPerQuestion : undefined,
      gradingRule: config.success ? config.data.gradingRule : undefined,
      hints: config.success ? config.data.hints : undefined,
    });
  }

  // ─── Advance loop ─────────────────────────────────────────────────────────

  /** Start this process's loop for the benchmark, unless one runs already. */
  private kick(id: string): void {
    if (this.shuttingDown || this.loops.has(id)) return;
    const loop = this.advance(id)
      .catch((err) => this.logger.error(`Benchmark ${id}: loop stopped: ${messageOf(err)}`))
      .finally(() => this.loops.delete(id));
    this.loops.set(id, loop);
  }

  private async advance(id: string): Promise<void> {
    await this.prisma.benchmark.updateMany({
      where: { id, status: 'queued' },
      data: { status: 'running', startedAt: new Date() },
    });
    let failures = 0;
    while (!this.shuttingDown) {
      try {
        const more = await this.step(id);
        failures = 0;
        if (!more) return;
      } catch (err) {
        failures++;
        this.logger.warn(`Benchmark ${id}: loop pass failed (${failures}/${this.maxLoopFailures}): ${messageOf(err)}`);
        if (failures >= this.maxLoopFailures) return this.giveUp(id);
        await sleep(this.retryDelayMs);
      }
    }
  }

  /**
   * The loop failed too often in a row: the benchmark ends, so that it does not
   * stay `running` with nobody behind it. When not even that can be written, it
   * is resumed at the next API start.
   */
  private async giveUp(id: string): Promise<void> {
    await this.prisma.benchmarkTrial.updateMany({
      where: { benchmarkId: id, status: 'running' },
      data: { status: 'completed', verdict: 'error', failureReason: RUNNER_REASONS.gaveUp, completedAt: new Date() },
    });
    await this.finish(
      id,
      'failed',
      `The runner gave up after ${this.maxLoopFailures} failed attempts in a row to go on; the API log has the errors`,
      RUNNER_REASONS.gaveUp,
    );
  }

  /** One pass: tend, check, then run the next trial. False when the loop should stop. */
  private async step(id: string): Promise<boolean> {
    const benchmark = await this.prisma.benchmark.findUnique({ where: { id } });
    if (!benchmark || benchmark.status !== 'running') return false;

    const parsed = benchmarkConfigSchema.safeParse(benchmark.config);
    if (!parsed.success) {
      await this.finish(id, 'failed', 'The stored benchmark config is not valid', RUNNER_REASONS.errorLimit);
      return false;
    }
    const config = parsed.data;

    // A trial left running by a stop or crash: recorded as an error, never run again.
    const interrupted = await this.prisma.benchmarkTrial.updateMany({
      where: { benchmarkId: id, status: 'running' },
      data: {
        status: 'completed',
        verdict: 'error',
        failureReason: RUNNER_REASONS.interrupted,
        completedAt: new Date(),
      },
    });
    if (interrupted.count > 0) {
      this.logger.warn(`Benchmark ${id}: ${interrupted.count} interrupted trial(s) recorded as errors`);
      this.trialsCounter.add(interrupted.count, { verdict: 'error' });
      await this.refreshSpent(id);
    }

    if (await this.errorLimitReached(id)) {
      await this.finish(id, 'failed', `${CONSECUTIVE_ERROR_LIMIT} trials in a row ended in an error`, RUNNER_REASONS.errorLimit);
      return false;
    }
    const spent = num((await this.prisma.benchmark.findUnique({ where: { id }, select: { spentUsd: true } }))?.spentUsd);
    if (spent >= config.budgetUsd) {
      await this.finish(id, 'completed', null, RUNNER_REASONS.budget);
      return false;
    }

    const next = await this.prisma.benchmarkTrial.findFirst({
      where: { benchmarkId: id, status: 'pending' },
      orderBy: { slot: 'asc' },
    });
    if (!next) {
      await this.finish(id, 'completed', null, RUNNER_REASONS.budget);
      return false;
    }
    // The trials read data with the access of the person who started them (ACC.7, #1381)
    const startedBy = await this.starterOf(benchmark);
    if (!startedBy) {
      await this.finish(id, 'failed', 'The person who started this benchmark is no longer an active administrator', RUNNER_REASONS.starterLost);
      return false;
    }
    const claimed = await this.prisma.benchmarkTrial.updateMany({
      where: { id: next.id, status: 'pending' },
      data: { status: 'running', startedAt: new Date() },
    });
    if (claimed.count === 0) return true; // someone else moved it: look again

    await this.runTrial(benchmark, config, next, startedBy);
    await this.refreshSpent(id);
    return true;
  }

  /** Who started the benchmark, with the roles they have now; null when deleted, deactivated or no longer an administrator. */
  private async starterOf({ userId }: Benchmark): Promise<PersonActor | null> {
    if (!userId) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isActive: true, userRoles: { select: { role: { select: { name: true } } } } },
    });
    if (!user?.isActive) return null;
    const person = { id: user.id, roles: user.userRoles.map(({ role }) => role.name) };
    return isAdministrator(person) ? person : null;
  }

  private async runTrial(benchmark: Benchmark, config: BenchmarkConfig, trial: BenchmarkTrial, startedBy: PersonActor): Promise<void> {
    const arm = config.arms.find((a) => a.ref === trial.armRef);
    let question: BenchmarkQuestion | undefined;
    let ownTarget: TrialSuiteTarget | undefined;
    if (isOntologySuiteKey(benchmark.suiteKey)) {
      // Ontology suite (BM.20): the verified query, read now; it must still be the one the benchmark started with.
      const own = await this.ownOntologySuites().trial(benchmark, config.questionIds, trial.questionId);
      if (!own.ok) {
        await this.endTrial(trial.id, RUNNER_REASONS.runnerError);
        this.logger.warn(`Trial ${trial.id}: ${own.reason}`);
        return;
      }
      question = own.question;
      ownTarget = own.target;
    } else {
      try {
        question = this.registry.load(benchmark.suiteKey).questions.find((q) => q.id === trial.questionId);
      } catch {
        question = undefined;
      }
    }
    if (!arm || !question) {
      await this.endTrial(trial.id, RUNNER_REASONS.runnerError);
      this.logger.warn(`Trial ${trial.id}: ${!arm ? 'arm' : 'question'} not found`);
      return;
    }

    // DRD.2 (#448): a deep_research arm gets the time its research budget allows (recorded at start;
    // a benchmark started before it was recorded falls back to its settings snapshot)
    const timeoutMs =
      (arm.trialTimeoutSeconds ??
        armTrialTimeoutSeconds(config.trialTimeoutSeconds, arm, snapshotResearchMaxDuration(benchmark.settingsSnapshot))) * 1000;
    let stop!: () => void;
    const stopped = new Promise<{ kind: 'stopped' }>((resolve) => (stop = () => resolve({ kind: 'stopped' })));
    this.running.set(benchmark.id, { trialId: trial.id, stop });
    let timer: NodeJS.Timeout | undefined;
    const guard = new Promise<{ kind: 'guard' }>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'guard' }), this.guardMs(timeoutMs));
    });
    const exec = this.executor
      .run(trial, {
        startedBy,
        benchmark: { id: benchmark.id, suiteKey: benchmark.suiteKey, userId: benchmark.userId, settingsSnapshot: benchmark.settingsSnapshot },
        arm,
        question,
        timeoutMs,
        hints: config.hints === true,
        gradingRule: config.gradingRule,
        // The query under test is held out of its own trial's verified examples.
        ...(ownTarget ? { suite: ownTarget, ownOntology: { heldOutVerifiedQueryIds: [question.id] } } : {}),
      })
      .then(
        (result) => ({ kind: 'done' as const, result }),
        (error) => ({ kind: 'threw' as const, error }),
      );
    let outcome: { kind: 'done'; result: TrialExecutionResult } | { kind: 'threw'; error: unknown } | { kind: 'stopped' } | { kind: 'guard' };
    try {
      outcome = await Promise.race([exec, stopped, guard]);
    } finally {
      if (timer) clearTimeout(timer);
      if (this.running.get(benchmark.id)?.trialId === trial.id) this.running.delete(benchmark.id);
    }

    switch (outcome.kind) {
      case 'done':
        this.trialsCounter.add(1, { verdict: outcome.result.grade.verdict });
        return;
      case 'threw':
        this.logger.warn(`Trial ${trial.id}: executor failed: ${messageOf(outcome.error)}`);
        if (await this.endTrial(trial.id, RUNNER_REASONS.runnerError)) this.trialsCounter.add(1, { verdict: 'error' });
        return;
      case 'guard':
        this.logger.warn(`Trial ${trial.id}: no result within ${this.guardMs(timeoutMs)} ms; recorded as a timeout`);
        if (await this.endTrial(trial.id, RUNNER_REASONS.timeout)) this.trialsCounter.add(1, { verdict: 'error' });
        return;
      case 'stopped':
        // Cancelled (the trial is skipped) or shutting down (it stays running: interrupted at the next start).
        return;
    }
  }

  /** How long the runner waits for a trial: the timeout plus a grace period. */
  protected guardMs(timeoutMs: number): number {
    return timeoutMs + TRIAL_GUARD_GRACE_MS;
  }

  /** Records a running trial as an `error` with the reason; false when it was no longer running. */
  private async endTrial(trialId: string, reason: string): Promise<boolean> {
    const r = await this.prisma.benchmarkTrial.updateMany({
      where: { id: trialId, status: 'running' },
      data: { status: 'completed', verdict: 'error', failureReason: reason, completedAt: new Date() },
    });
    return r.count > 0;
  }

  /** The last CONSECUTIVE_ERROR_LIMIT trials that ran (in run order) were all errors. */
  private async errorLimitReached(id: string): Promise<boolean> {
    const last = await this.prisma.benchmarkTrial.findMany({
      where: { benchmarkId: id, status: 'completed' },
      orderBy: { slot: 'desc' },
      take: CONSECUTIVE_ERROR_LIMIT,
      select: { verdict: true },
    });
    return last.length === CONSECUTIVE_ERROR_LIMIT && last.every((t) => t.verdict === 'error');
  }

  /** `spent_usd` = sum of the trials' cost: idempotent, so a repeated pass cannot count a trial twice. */
  private async refreshSpent(id: string): Promise<void> {
    const rows = await this.prisma.benchmarkTrial.findMany({
      where: { benchmarkId: id, costUsd: { not: null } },
      select: { costUsd: true },
    });
    const total = rows.reduce((sum, r) => sum + num(r.costUsd), 0);
    await this.prisma.benchmark.updateMany({ where: { id }, data: { spentUsd: Math.round(total * 1e6) / 1e6 } });
  }

  /** Skips the remaining trials, ends the benchmark and caches its scorecard. */
  private async finish(id: string, status: 'completed' | 'failed', errorMessage: string | null, skipReason: string): Promise<void> {
    // Trials first: a crash in between leaves a running benchmark that resumes and finishes again.
    const skipped = await this.skipTrials(id, ['pending'], skipReason);
    const moved = await this.prisma.benchmark.updateMany({
      where: { id, status: 'running' },
      data: { status, errorMessage, completedAt: new Date() },
    });
    if (moved.count === 0) return;
    this.logger.log(`Benchmark ${id} ${status}${skipped ? `: ${skipped} trial(s) skipped (${skipReason})` : ''}`);
    await this.cacheScorecard(id);
  }

  private async skipTrials(id: string, from: string[], reason: string): Promise<number> {
    const r = await this.prisma.benchmarkTrial.updateMany({
      where: { benchmarkId: id, status: { in: from } },
      data: { status: 'skipped', verdict: 'skipped', failureReason: reason, completedAt: new Date() },
    });
    if (r.count > 0) this.trialsCounter.add(r.count, { verdict: 'skipped' });
    return r.count;
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private invalid(message: string): BadRequestException {
    return new BadRequestException({ code: 'INVALID_BENCHMARK', message });
  }

  /** Audit meta holds ids, counts and outcomes: never a question, SQL or a value. */
  private async audit(actorUserId: string, action: string, targetId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId, action, targetType: 'benchmark', targetId, meta: meta as any },
      });
    } catch (err) {
      this.logger.warn(`Audit ${action} for ${targetId} not written: ${messageOf(err)}`);
    }
  }
}

/** A `benchmark_trials` row as scorecard input. */
export function toScorecardTrial(r: BenchmarkTrial, armMode: 'ontology' | 'schema_only'): ScorecardTrialInput {
  const verdicts: readonly string[] = ['pass', 'fail', 'error', 'skipped'];
  return {
    id: r.id,
    questionId: r.questionId,
    category: r.category,
    armRef: r.armRef,
    armLabel: r.armLabel,
    armMode,
    trialIndex: r.trialIndex,
    status: r.status,
    verdict: r.verdict && verdicts.includes(r.verdict) ? (r.verdict as TrialVerdict) : null,
    failureReason: r.failureReason,
    expectedOutcome: r.expectedOutcome,
    outcome: r.outcome,
    durationMs: r.durationMs,
    timeToFirstTextMs: r.timeToFirstTextMs,
    llmCalls: r.llmCalls,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    // Stored as 0 before #1395 when no call had a price
    costUsd: r.costUsd == null || (r.costKnown === false && num(r.costUsd) === 0) ? null : num(r.costUsd),
    costKnown: r.costKnown,
    retrievalRecall: r.retrievalRecall,
    guards: isObject(r.guards) ? (r.guards as Record<string, ScorecardGuardOutcome>) : null,
    research: researchOfSummary(r.resultSummary),
  };
}

/** DA4.17: the research figures stored in `result_summary.research`, or null. */
function researchOfSummary(summary: unknown): ScorecardTrialResearch | null {
  const parsed = benchmarkResultSummarySchema.safeParse(summary ?? {});
  const research = parsed.success ? parsed.data.research : undefined;
  return research ? { subQuestions: research.subQuestions, queries: research.queries, stoppedBy: research.stoppedBy } : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
