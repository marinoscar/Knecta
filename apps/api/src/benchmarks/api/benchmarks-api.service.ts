/**
 * The Benchmarks HTTP API (BM.11, #248; docs/specs/BENCHMARKS.md §9, §12, §13).
 *
 * Reads benchmarks and trials, estimates a run, and wraps the runner
 * (`runner/benchmarks.service.ts`: start, cancel, scorecard) with the response
 * shapes the web reads (`apps/web/src/types/benchmarks.ts`).
 *
 * - A trial response never carries result rows: `result_summary` is parsed
 *   with `benchmarkResultSummarySchema` (counts and mismatch kind only).
 *   `final_sql` is included (it can hold warehouse literals: `benchmarks:read`).
 * - The link to the trial's chat and message (the full LLM trace, whose prompts
 *   can hold value-index values) is returned only to a caller who also has
 *   `data_agent:read`.
 * - Export and delete are audited (`benchmark.exported`, `benchmark.deleted`)
 *   with ids, counts and the format: never a question, SQL or a value.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Benchmark, BenchmarkTrial } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import { LlmService, type LLMProviderInfo } from '../../llm/llm.service';
import { isProviderId } from '../../llm/provider-ref';
import { withBenchmarkPrices } from '../../llm/registered-model-facts';
import { statedPricesOf } from '../model-prices';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { SuiteRegistry } from '../suites/suite-registry';
import { GeneratedSemanticsService } from '../generated/generated-semantics.service';
import type { LoadedSuite } from '../suites/suite.types';
import {
  benchmarkChecksSchema,
  benchmarkConfigSchema,
  benchmarkResultSummarySchema,
  type BenchmarkArm,
  type BenchmarkConfig,
} from '../benchmarks.schemas';
import { BenchmarksService, LIVE_BENCHMARK_STATUSES, TERMINAL_BENCHMARK_STATUSES } from '../runner/benchmarks.service';
import { selectBenchmarkQuestions } from '../runner/select-questions';
import type { StartBenchmarkInput } from '../runner/start-benchmark.schema';
import { isScorecardCurrent, type Scorecard } from '../scorecard';
import {
  DEFAULT_TRIAL_PROFILE,
  PACK_TRIAL_PROFILES,
  armSemantics,
  estimateBenchmark,
  profileFromTrials,
  type BenchmarkEstimateResult,
  type EstimateArm,
  type EstimateBasis,
  type ResearchCaps,
  type ResearchEstimateBasis,
  researchProfileFromCaps,
} from './estimate';
import { scorecardToCsv } from './scorecard-csv';
import { trialGrounding } from './trial-grounding';
import { recordedNames } from '../../llm/pinned-model';
import { pricesOfModel, readArmModels } from '../model-arms';
import { isOntologySuiteKey } from '../own-ontology/ontology-suite';
import { OwnOntologySuiteService } from '../own-ontology/own-ontology-suite.service';
import type { CreateBenchmarkBody, EstimateBenchmarkBody, ListTrialsQuery } from './dto/benchmarks.dto';
import { compareBenchmarks, sameSuite, type BenchmarkComparison, type CompareSideInput } from '../compare';
import { totalPagesOf } from '../../common/utils/paging';

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const TRIAL_VERDICT_SET = new Set<string>(['pass', 'fail', 'error', 'skipped']);

/** How many recent completed benchmarks of a suite the estimate looks at for a usable profile. */
const ESTIMATE_LOOKBACK = 5;

export interface Caller {
  id: string;
  permissions: string[];
}

export interface BenchmarkArmView {
  ref: string;
  label: string;
  provider: string;
  /** #1395: the registered model of the arm, and its display name when the benchmark started; null for an arm that names provider and model. */
  modelId: string | null;
  modelName: string | null;
  /** The arm's model; else the provider model of the settings snapshot; null when neither names one. */
  model: string | null;
  mode: 'ontology' | 'schema_only';
  /** Semantics of an ontology arm (BM.19): gold unless set; null for schema-only. */
  semantics: 'gold' | 'generated' | null;
  /** DA4.15: present only for a deep_research arm; absent means standard. */
  agentMode?: 'deep_research';
  /** DRD.2: the effective per-trial timeout of a deep_research arm, when recorded at start. */
  trialTimeoutSeconds?: number;
}

export interface BenchmarkListItemView {
  id: string;
  name: string;
  status: string;
  suiteKey: string;
  suiteVersion: string;
  semanticsState: string | null;
  arms: BenchmarkArmView[];
  progress: { total: number; done: number; byVerdict: { pass: number; fail: number; error: number; skipped: number } };
  budgetUsd: number | null;
  /** Null: unknown, since trials ran and no model of theirs has a price. */
  spentUsd: number | null;
  costKnown: boolean;
  topArm: { ref: string; label: string; accuracy: number | null; interval: [number, number] | null; provisional: boolean } | null;
  headlineWithheld: boolean;
  headlineWithheldReason: string | null;
  ontologyLift: { points: number } | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface BenchmarkDetailView extends BenchmarkListItemView {
  trialsPerQuestion: number;
  questionFilter: { categories?: string[]; questionIds?: string[] } | null;
  errorMessage: string | null;
  cancelledAt: string | null;
  trialTimeoutSeconds: number | null;
  orderSeed: number | null;
  /** BM.21: a public pack's hints given to every arm (true) or none (false); null when the config does not record it. */
  hints: boolean | null;
  commit: string | null;
  semanticsFingerprint: string | null;
  baselineId: string | null;
  userId: string | null;
  /** `dataAgent`, `agentConfigs.dataAgent`, prices and health threshold at start. */
  settingsSnapshot: unknown;
  updatedAt: string;
}

export interface ExportFile {
  filename: string;
  contentType: string;
  body: string;
}

@Injectable()
export class BenchmarksApiService {
  private readonly logger = new Logger(BenchmarksApiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: SuiteRegistry,
    private readonly runner: BenchmarksService,
    private readonly systemSettings: SystemSettingsService,
    private readonly llm: LlmService,
    private readonly generated: GeneratedSemanticsService,
    /** Ontology suites (BM.20); always provided by BenchmarksModule. */
    @Optional() private readonly ownOntology?: OwnOntologySuiteService,
  ) {}

  // ─── Benchmarks ───────────────────────────────────────────────────────────

  async list(page: number, pageSize: number) {
    const [total, rows] = await Promise.all([
      this.prisma.benchmark.count(),
      this.prisma.benchmark.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    const items: BenchmarkListItemView[] = [];
    for (const row of rows) items.push(this.listItem(row, await this.scorecardOf(row)));
    return { items, total, page, pageSize, totalPages: totalPagesOf(total, pageSize) };
  }

  async get(id: string): Promise<BenchmarkDetailView> {
    const row = await this.findBenchmark(id);
    return this.detail(row, await this.scorecardOf(row));
  }

  async start(body: CreateBenchmarkBody, caller: Caller): Promise<BenchmarkDetailView> {
    this.assertSuiteAccess((body.suiteKey ?? body.suite)!, caller);
    const input = await this.toStartInput(body);
    const created = await this.runner.start(input, { id: caller.id });
    return this.get(created.id);
  }

  async cancel(id: string, caller: Caller): Promise<BenchmarkDetailView> {
    await this.runner.cancel(id, { id: caller.id });
    return this.get(id);
  }

  async scorecard(id: string): Promise<Scorecard> {
    return this.runner.getScorecard(id);
  }

  /** Delete an ended benchmark (its trials cascade); with `deleteChats`, also the chats its trials ran in. */
  async remove(id: string, deleteChats: boolean, caller: Caller): Promise<void> {
    const row = await this.findBenchmark(id);
    if ((LIVE_BENCHMARK_STATUSES as readonly string[]).includes(row.status)) {
      throw new ConflictException({
        code: 'BENCHMARK_LIVE',
        message: `Benchmark ${id} is ${row.status}: cancel it before deleting it`,
      });
    }
    const trials = await this.prisma.benchmarkTrial.count({ where: { benchmarkId: id } });
    const result = await this.prisma.$transaction(async (tx) => {
      const chats = deleteChats ? (await tx.dataChat.deleteMany({ where: { benchmarkId: id } })).count : 0;
      // Conditional: a benchmark that is not ended is never deleted.
      const deleted = await tx.benchmark.deleteMany({ where: { id, status: { in: [...TERMINAL_BENCHMARK_STATUSES] } } });
      if (deleted.count === 0) {
        throw new ConflictException({ code: 'BENCHMARK_LIVE', message: `Benchmark ${id} is not ended` });
      }
      return { chats };
    });
    await this.audit(caller.id, 'benchmark.deleted', id, {
      suiteKey: row.suiteKey,
      suiteVersion: row.suiteVersion,
      status: row.status,
      trials,
      deleteChats,
      deletedChats: result.chats,
    });
    this.logger.log(`Benchmark ${id} deleted (${trials} trials, ${result.chats} chats)`);
  }

  /** The scorecard as JSON (with the benchmark's settings) or CSV (per arm and per arm × category). */
  async exportBenchmark(id: string, format: 'json' | 'csv', caller: Caller): Promise<ExportFile> {
    const row = await this.findBenchmark(id);
    const scorecard = await this.runner.getScorecard(id);
    const base = `benchmark-${row.id}`;
    let file: ExportFile;
    if (format === 'csv') {
      file = { filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', body: scorecardToCsv(scorecard) };
    } else {
      const fresh = (await this.prisma.benchmark.findUnique({ where: { id } })) ?? row;
      const document = {
        format: 'benchmark-export',
        version: 1,
        exportedAt: new Date().toISOString(),
        benchmark: this.detail(fresh, scorecard),
        scorecard,
      };
      file = { filename: `${base}.json`, contentType: 'application/json; charset=utf-8', body: JSON.stringify(document, null, 2) };
    }
    await this.audit(caller.id, 'benchmark.exported', id, {
      format,
      status: row.status,
      arms: scorecard.arms.length,
      trials: scorecard.progress.total,
    });
    return file;
  }

  // ─── Compare with a baseline (BM.12, #249; §10) ───────────────────────────

  /**
   * Compare a benchmark with a baseline: the given one, else the benchmark's
   * stored `baselineId`. 404 for either unknown; 400 `NO_BASELINE` with none,
   * `INVALID_BASELINE` for itself; 409 `BENCHMARK_SUITE_MISMATCH` across
   * suite keys or versions.
   */
  async compare(id: string, baselineId: string | undefined): Promise<BenchmarkComparison> {
    const row = await this.findBenchmark(id);
    const otherId = baselineId ?? row.baselineId;
    if (!otherId) {
      throw new BadRequestException({ code: 'NO_BASELINE', message: `Benchmark ${id} has no baseline: pass ?baseline=` });
    }
    if (otherId === id) {
      throw new BadRequestException({ code: 'INVALID_BASELINE', message: 'A benchmark cannot be its own baseline' });
    }
    const other = await this.findBenchmark(otherId);
    this.assertSameSuite(row, other);
    const [current, baseline] = await Promise.all([this.compareSide(row), this.compareSide(other)]);
    return compareBenchmarks({ current, baseline });
  }

  /** `PATCH /api/benchmarks/:id { baselineId }`: remember (or, with null, forget) the baseline. Audited with ids only. */
  async setBaseline(id: string, baselineId: string | null, caller: Caller): Promise<BenchmarkDetailView> {
    const row = await this.findBenchmark(id);
    if (baselineId !== null) {
      if (baselineId === id) {
        throw new BadRequestException({ code: 'INVALID_BASELINE', message: 'A benchmark cannot be its own baseline' });
      }
      const other = await this.prisma.benchmark.findUnique({ where: { id: baselineId } });
      if (!other) {
        throw new BadRequestException({ code: 'INVALID_BASELINE', message: `Baseline benchmark ${baselineId} not found` });
      }
      this.assertSameSuite(row, other);
    }
    await this.prisma.benchmark.updateMany({ where: { id }, data: { baselineId } });
    await this.audit(caller.id, 'benchmark.baseline_set', id, { baselineId, previousBaselineId: row.baselineId });
    return this.get(id);
  }

  private assertSameSuite(row: Benchmark, other: Benchmark): void {
    if (!sameSuite(row, other)) {
      throw new ConflictException({
        code: 'BENCHMARK_SUITE_MISMATCH',
        message: 'Benchmarks of different suites or suite versions cannot be compared',
        details: {
          current: { suiteKey: row.suiteKey, suiteVersion: row.suiteVersion },
          baseline: { suiteKey: other.suiteKey, suiteVersion: other.suiteVersion },
        },
      });
    }
  }

  private async compareSide(row: Benchmark): Promise<CompareSideInput> {
    const [scorecard, trials] = await Promise.all([
      this.runner.getScorecard(row.id),
      this.prisma.benchmarkTrial.findMany({
        where: { benchmarkId: row.id },
        orderBy: [{ slot: 'asc' }],
        select: { id: true, questionId: true, armRef: true, trialIndex: true, verdict: true },
      }),
    ]);
    return {
      benchmark: {
        id: row.id,
        name: row.name,
        status: row.status,
        suiteKey: row.suiteKey,
        suiteVersion: row.suiteVersion,
        commit: row.commit,
        semanticsState: row.semanticsState,
        semanticsFingerprint: row.semanticsFingerprint,
        settingsSnapshot: row.settingsSnapshot ?? null,
        startedAt: iso(row.startedAt),
        completedAt: iso(row.completedAt),
      },
      scorecard,
      trials: trials.map((t) => ({
        id: t.id,
        questionId: t.questionId,
        armRef: t.armRef,
        trialIndex: t.trialIndex,
        verdict: (TRIAL_VERDICT_SET.has(t.verdict ?? '') ? t.verdict : null) as CompareSideInput['trials'][number]['verdict'],
      })),
    };
  }

  // ─── Trials ───────────────────────────────────────────────────────────────

  async listTrials(id: string, query: ListTrialsQuery) {
    const row = await this.findBenchmark(id);
    const modeOf = this.armModes(row);
    const where = {
      benchmarkId: id,
      ...(query.status ? { status: query.status } : {}),
      ...(query.verdict ? { verdict: query.verdict } : {}),
      ...(query.arm ? { armRef: query.arm } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.question ? { questionId: query.question } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.benchmarkTrial.count({ where }),
      this.prisma.benchmarkTrial.findMany({
        where,
        orderBy: [{ slot: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return {
      items: rows.map((t) => this.trialSummary(t, modeOf.get(t.armRef) ?? 'ontology')),
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: totalPagesOf(total, query.pageSize),
    };
  }

  async getTrial(id: string, trialId: string, caller: Caller) {
    const row = await this.findBenchmark(id);
    const trial = await this.prisma.benchmarkTrial.findFirst({ where: { id: trialId, benchmarkId: id } });
    if (!trial) throw new NotFoundException(`Trial ${trialId} of benchmark ${id} not found`);
    const siblings = await this.prisma.benchmarkTrial.findMany({
      where: { benchmarkId: id, questionId: trial.questionId },
      orderBy: [{ armRef: 'asc' }, { trialIndex: 'asc' }],
      select: { id: true, armRef: true, armLabel: true, trialIndex: true, status: true, verdict: true, failureReason: true },
    });
    const mode = this.armModes(row).get(trial.armRef) ?? 'ontology';
    const question = this.suiteOrNull(row.suiteKey)?.questions.find((q) => q.id === trial.questionId);
    const checks = benchmarkChecksSchema.safeParse(trial.checks);
    const summary = trial.resultSummary ? benchmarkResultSummarySchema.safeParse(trial.resultSummary) : null;
    const canSeeTrace = caller.permissions.includes(PERMISSIONS.DATA_AGENT_READ);
    // Grounding (BM.27): read from the stored message metadata only; a schema-only arm has none.
    const message =
      mode === 'ontology' && trial.messageId
        ? await this.prisma.dataChatMessage.findUnique({ where: { id: trial.messageId }, select: { metadata: true } })
        : null;
    const grounding = message ? trialGrounding(message.metadata, question?.referenceSql) : null;
    return {
      ...this.trialSummary(trial, mode),
      checks: checks.success ? checks.data : [],
      finalSql: trial.finalSql,
      /** Row counts and the kind of mismatch: never a row. */
      resultSummary: summary?.success ? summary.data : null,
      metrics: {
        durationMs: trial.durationMs,
        timeToFirstTextMs: trial.timeToFirstTextMs,
        llmCalls: trial.llmCalls,
        promptTokens: trial.promptTokens,
        completionTokens: trial.completionTokens,
        costUsd: trial.costUsd == null ? null : num(trial.costUsd),
        costKnown: trial.costKnown,
        phaseDurationsMs: trial.phaseDurationsMs ?? null,
        revisionsUsed: trial.revisionsUsed,
        retrievalRecall: trial.retrievalRecall,
        guards: trial.guards ?? null,
        caveatCount: trial.caveatCount,
        fallbackOccurred: trial.fallbackOccurred,
        models: trial.models ?? null,
      },
      question: question
        ? {
            text: question.question,
            referenceSql: question.referenceSql ?? null,
            expect: question.expect ?? 'answer',
            followUpOf: question.followUpOf ?? null,
            orderMatters: question.orderMatters ?? false,
            ...(question.category === 'research'
              ? { expectFindings: question.expectFindings ?? null, unansweredConcepts: question.unansweredConcepts ?? [] }
              : {}),
          }
        : null,
      /** The same question across arms and attempts (ids and outcomes only). */
      siblings: siblings.map((s) => ({
        id: s.id,
        armRef: s.armRef,
        armLabel: s.armLabel,
        trialIndex: s.trialIndex,
        status: s.status,
        verdict: s.verdict,
        failureReason: s.failureReason,
      })),
      /**
       * Context-pack datasets (needed ones marked from the reference SQL) and the
       * resolver's join path: names only, never a value. Null when not recorded.
       */
      grounding,
      /** A chat and message were recorded for this trial. */
      traceAvailable: !!(trial.chatId && trial.messageId),
      /** The chat and message of the full LLM trace: only for a caller who also has `data_agent:read`. */
      trace: canSeeTrace && trial.chatId && trial.messageId ? { chatId: trial.chatId, messageId: trial.messageId } : null,
    };
  }

  // ─── Estimate ─────────────────────────────────────────────────────────────

  async estimate(body: EstimateBenchmarkBody, caller?: Caller): Promise<BenchmarkEstimateResult> {
    const suiteKey = (body.suiteKey ?? body.suite)!;
    if (caller) this.assertSuiteAccess(suiteKey, caller);
    // 404 for an unknown suite; an ontology suite's questions are its active verified queries (BM.20).
    const all = isOntologySuiteKey(suiteKey)
      ? await this.ontologySuites().questions(suiteKey)
      : this.registry.load(suiteKey).questions;
    const questions = selectBenchmarkQuestions(all, body.questionIds, body.categories);
    const settings = await this.systemSettings.getSettings();
    const bs = settings.benchmarks;
    const providers = await this.llm.getEnabledProviders().catch(() => [] as LLMProviderInfo[]);
    const models = await readArmModels(this.llm, body.arms);
    const agentConfigs = isObject(settings.agentConfigs) ? settings.agentConfigs : {};

    const arms: EstimateArm[] = body.arms.map((arm, i) => {
      const common = {
        ref: arm.ref ?? `arm-${i + 1}`,
        mode: arm.mode,
        semantics: armSemantics(arm),
        ...(arm.agentMode === 'deep_research' && arm.mode !== 'schema_only' ? { agentMode: 'deep_research' as const } : {}),
      };
      const registered = arm.modelId ? models[arm.modelId] : null;
      if (registered) {
        const recorded = recordedNames(registered);
        return {
          ...common,
          label: arm.label ?? modelLabel(registered.name, arm.mode, arm.semantics),
          provider: registered.provider.type,
          model: registered.model,
          modelId: arm.modelId,
          modelName: registered.name,
          pricedAs: recorded.model,
          stepModels: recorded.steps,
          overrides: pricesOfModel(bs.prices ?? [], registered),
        };
      }
      const resolved = this.resolveProvider(arm, providers, false);
      const matching = providers.filter((p) => p.type === resolved || p.name === resolved);
      // Of several providers of a type, the default one runs, else the oldest (`LlmProviderService.resolveProvider`)
      const info = matching.find((p) => p.isDefault) ?? matching[0];
      const configured = isObject(agentConfigs.dataAgent) && isObject(agentConfigs.dataAgent[resolved]) ? agentConfigs.dataAgent[resolved] : null;
      const model = arm.model ?? (typeof configured?.model === 'string' && configured.model ? configured.model : null) ?? info?.model ?? null;
      return {
        ...common,
        label: arm.label ?? defaultLabel(resolved, arm.model, arm.mode, arm.semantics),
        provider: info?.type ?? resolved,
        model,
      };
    });
    // DRD.2 (#448): Deep research arms are priced from research history or the research caps
    const researchCaps = arms.some((a) => a.agentMode === 'deep_research')
      ? resolveDataAgentSettings((settings as { dataAgent?: unknown }).dataAgent).research
      : null;
    // Generated semantics (BM.19): a separate line, not part of the trial spend
    const wantsGenerated = arms.some((a) => a.semantics === 'generated');
    if (wantsGenerated && isOntologySuiteKey(suiteKey)) {
      // An ontology suite has no generated variant (BM.20), as start refuses it
      throw new BadRequestException({
        code: 'INVALID_BENCHMARK',
        message: 'An ontology suite cannot have a generated-semantics arm',
      });
    }
    const generation = wantsGenerated
      ? await this.generated.estimate(suiteKey, bs.prices ?? [])
      : null;

    return estimateBenchmark({
      questions: questions.length,
      trialsPerQuestion: body.trialsPerQuestion ?? bs.defaultTrials,
      arms,
      basis: await this.estimateBasis(suiteKey, researchCaps),
      overrides: withBenchmarkPrices(bs.prices ?? [], await statedPricesOf(this.llm, arms.filter((arm) => !arm.overrides && !isProviderId(arm.provider)))),
      budgetUsd: body.budgetUsd ?? bs.defaultBudgetUsd,
      generation,
    });
  }

  private async estimateBasis(suiteKey: string, researchCaps: ResearchCaps | null = null): Promise<EstimateBasis> {
    const recent = await this.prisma.benchmark.findMany({
      where: { suiteKey, status: 'completed' },
      orderBy: [{ completedAt: 'desc' }, { createdAt: 'desc' }],
      take: ESTIMATE_LOOKBACK,
      select: { id: true, name: true, completedAt: true, config: true },
    });
    let basis: EstimateBasis | null = null;
    let research: ResearchEstimateBasis | null = null;
    for (const b of recent) {
      if (basis && (research || !researchCaps)) break;
      const trials = await this.prisma.benchmarkTrial.findMany({
        where: { benchmarkId: b.id, status: 'completed', verdict: { in: ['pass', 'fail', 'error'] } },
        select: { armRef: true, promptTokens: true, completionTokens: true, llmCalls: true, durationMs: true },
      });
      const config = benchmarkConfigSchema.safeParse(b.config);
      const configArms = config.success ? config.data.arms : [];
      const schemaOnly = new Set(configArms.filter((a) => a.mode === 'schema_only').map((a) => a.ref));
      // DRD.2: research-arm trials are priced on their own, never mixed into the Standard profile
      const researchRefs = new Set(configArms.filter((a) => a.agentMode === 'deep_research').map((a) => a.ref));
      if (researchCaps && !research && researchRefs.size > 0) {
        const researchProfile = profileFromTrials(trials.filter((t) => researchRefs.has(t.armRef)));
        if (researchProfile) {
          research = {
            source: 'last_benchmark',
            benchmarkId: b.id,
            benchmarkName: b.name,
            completedAt: iso(b.completedAt),
            description:
              `Deep research arms: median and 90th percentile per trial of ${researchProfile.sampleTrials} research trials ` +
              `of the last completed benchmark on this suite with a research arm ("${b.name}"), ` +
              `each trial at most the research budget (${researchCaps.budgetUsd} USD)`,
            profile: researchProfile,
            spendCeilingUsd: researchCaps.budgetUsd,
          };
        }
      }
      if (basis) continue;
      const profile = profileFromTrials(trials.filter((t) => !schemaOnly.has(t.armRef) && !researchRefs.has(t.armRef)));
      if (!profile) continue;
      const schemaOnlyProfile = schemaOnly.size > 0 ? profileFromTrials(trials.filter((t) => schemaOnly.has(t.armRef))) : null;
      basis = {
        source: 'last_benchmark',
        benchmarkId: b.id,
        benchmarkName: b.name,
        completedAt: iso(b.completedAt),
        description: `Median and 90th percentile per trial of ${profile.sampleTrials} trials of the last completed benchmark on this suite ("${b.name}")`,
        profile,
        schemaOnlyProfile,
      };
    }
    basis ??= {
      source: 'pack_defaults',
      benchmarkId: null,
      benchmarkName: null,
      completedAt: null,
      description: 'No completed benchmark on this suite yet: the pack defaults (median and 90th percentile per question of the reference run)',
      profile: PACK_TRIAL_PROFILES[suiteKey] ?? DEFAULT_TRIAL_PROFILE,
      schemaOnlyProfile: null,
    };
    if (researchCaps) {
      research ??= {
        source: 'research_caps',
        benchmarkId: null,
        benchmarkName: null,
        completedAt: null,
        description:
          'Deep research arms: no completed benchmark on this suite has research trials, so the research caps: ' +
          `low end the Standard median, high end ${researchCaps.maxLlmCalls} model calls (maxLlmCalls) and ` +
          `${researchCaps.maxDurationSeconds} s (maxDurationSeconds) per trial, each trial at most ${researchCaps.budgetUsd} USD (budgetUsd)`,
        profile: researchProfileFromCaps(basis.profile, researchCaps),
        spendCeilingUsd: researchCaps.budgetUsd,
      };
      basis = { ...basis, research };
    }
    return basis;
  }

  // ─── Ontology suites (BM.20) ──────────────────────────────────────────────

  /** An ontology suite (`ontology:<id>`) also needs `ontologies:read`: its questions are the ontology's verified queries. */
  private assertSuiteAccess(suiteKey: string, caller: Caller): void {
    if (isOntologySuiteKey(suiteKey) && !caller.permissions.includes(PERMISSIONS.ONTOLOGIES_READ)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'A benchmark of an ontology needs the ontologies:read permission as well as benchmarks:run',
      });
    }
  }

  private ontologySuites(): OwnOntologySuiteService {
    if (!this.ownOntology) throw new Error('Ontology suites are not available (OwnOntologySuiteService missing)');
    return this.ownOntology;
  }

  // ─── Mapping ──────────────────────────────────────────────────────────────

  /** The runner's input from the web body: aliases resolved, providers by id resolved, default labels. */
  private async toStartInput(body: CreateBenchmarkBody): Promise<StartBenchmarkInput> {
    const models = await readArmModels(this.llm, body.arms);
    const needsLookup = body.arms.some((a) => !a.provider && a.providerId);
    const providers = needsLookup ? await this.llm.getEnabledProviders() : [];
    return {
      name: body.name,
      suiteKey: (body.suiteKey ?? body.suite)!,
      ...(body.questionIds ? { questionIds: body.questionIds } : {}),
      ...(body.categories ? { categories: body.categories } : {}),
      arms: body.arms.map((arm) => {
        const provider = arm.modelId ? '' : this.resolveProvider(arm, providers, true);
        return {
          ...(arm.ref ? { ref: arm.ref } : {}),
          ...(arm.modelId
            ? { modelId: arm.modelId, label: arm.label ?? modelLabel(models[arm.modelId].name, arm.mode, arm.semantics) }
            : { provider, label: arm.label ?? defaultLabel(provider, arm.model, arm.mode, arm.semantics) }),
          ...(arm.model ? { model: arm.model } : {}),
          mode: arm.mode,
          ...(arm.phases ? { phases: arm.phases } : {}),
          ...(arm.semantics ? { semantics: arm.semantics } : {}),
          ...(arm.agentMode ? { agentMode: arm.agentMode } : {}),
        };
      }),
      ...(body.trialsPerQuestion !== undefined ? { trialsPerQuestion: body.trialsPerQuestion } : {}),
      ...(body.budgetUsd !== undefined ? { budgetUsd: body.budgetUsd } : {}),
      ...(body.trialTimeoutSeconds !== undefined ? { trialTimeoutSeconds: body.trialTimeoutSeconds } : {}),
      ...(body.orderSeed !== undefined ? { orderSeed: body.orderSeed } : {}),
      ...(body.baselineId ? { baselineId: body.baselineId } : {}),
      ...(body.hints !== undefined ? { hints: body.hints } : {}),
    };
  }

  /** `provider` as given, else the type of the provider `providerId` names (400 when unknown and `strict`). */
  private resolveProvider(arm: { provider?: string; providerId?: string }, providers: LLMProviderInfo[], strict: boolean): string {
    if (arm.provider) return arm.provider;
    const found = providers.find((p) => p.id === arm.providerId);
    if (found) return found.type ?? found.name;
    if (strict) {
      throw new BadRequestException({
        code: 'PROVIDER_NOT_CONFIGURED',
        message: `LLM provider ${arm.providerId} is not configured or not enabled`,
      });
    }
    return arm.providerId ?? 'unknown';
  }

  private async findBenchmark(id: string): Promise<Benchmark> {
    const row = await this.prisma.benchmark.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`Benchmark ${id} not found`);
    return row;
  }

  /** Cached summary of an ended benchmark when current; otherwise the runner computes (and caches) it. */
  private async scorecardOf(row: Benchmark): Promise<Scorecard | null> {
    const terminal = (TERMINAL_BENCHMARK_STATUSES as readonly string[]).includes(row.status);
    if (terminal && isScorecardCurrent(row.summary)) return row.summary;
    try {
      return await this.runner.getScorecard(row.id);
    } catch (err) {
      this.logger.warn(`Benchmark ${row.id}: scorecard not available: ${messageOf(err)}`);
      return null;
    }
  }

  private config(row: Benchmark): BenchmarkConfig | null {
    const parsed = benchmarkConfigSchema.safeParse(row.config);
    return parsed.success ? parsed.data : null;
  }

  private armModes(row: Benchmark): Map<string, 'ontology' | 'schema_only'> {
    return new Map((this.config(row)?.arms ?? []).map((a) => [a.ref, a.mode]));
  }

  private armView(arm: BenchmarkArm, snapshot: unknown): BenchmarkArmView {
    const configs = isObject(snapshot) && isObject(snapshot.agentConfigs) && isObject(snapshot.agentConfigs.dataAgent)
      ? snapshot.agentConfigs.dataAgent
      : null;
    const providerModel = configs && isObject(configs[arm.provider]) && typeof configs[arm.provider].model === 'string'
      ? (configs[arm.provider].model as string)
      : null;
    return {
      ref: arm.ref,
      label: arm.label,
      provider: arm.provider,
      model: arm.model ?? providerModel ?? null,
      modelId: arm.modelId ?? null,
      modelName: arm.modelName ?? null,
      mode: arm.mode,
      semantics: armSemantics(arm),
      ...(arm.agentMode === 'deep_research' ? { agentMode: 'deep_research' as const } : {}),
      ...(arm.agentMode === 'deep_research' && typeof arm.trialTimeoutSeconds === 'number'
        ? { trialTimeoutSeconds: arm.trialTimeoutSeconds }
        : {}),
    };
  }

  private listItem(row: Benchmark, scorecard: Scorecard | null): BenchmarkListItemView {
    const spent = num(row.spentUsd);
    const costKnown = scorecard ? !scorecard.arms.some((a) => a.cost.atLeast) : true;
    const config = this.config(row);
    const progress = scorecard?.progress;
    const pendingOrRunning = (progress?.byStatus.pending ?? 0) + (progress?.byStatus.running ?? 0);
    const top = scorecard?.arms[0];
    const lift = scorecard?.ontologyLift?.find((l) => l.accuracyDeltaPoints !== null) ?? null;
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      suiteKey: row.suiteKey,
      suiteVersion: row.suiteVersion,
      semanticsState: row.semanticsState,
      arms: (config?.arms ?? []).map((a) => this.armView(a, row.settingsSnapshot)),
      progress: {
        total: progress?.total ?? 0,
        done: progress ? progress.total - pendingOrRunning : 0,
        byVerdict: {
          pass: progress?.byVerdict.pass ?? 0,
          fail: progress?.byVerdict.fail ?? 0,
          error: progress?.byVerdict.error ?? 0,
          skipped: progress?.byVerdict.skipped ?? 0,
        },
      },
      budgetUsd: config ? config.budgetUsd : null,
      spentUsd: spent === 0 && !costKnown ? null : spent,
      costKnown,
      topArm:
        top && top.accuracy.judged > 0
          ? {
              ref: top.ref,
              label: top.label,
              accuracy: top.accuracy.rate,
              interval: top.accuracy.interval ? [top.accuracy.interval.low, top.accuracy.interval.high] : null,
              provisional: top.ranking.provisional,
            }
          : null,
      headlineWithheld: scorecard?.health.headlineWithheld ?? false,
      headlineWithheldReason: scorecard?.health.reason ?? null,
      ontologyLift: lift && lift.accuracyDeltaPoints !== null ? { points: lift.accuracyDeltaPoints } : null,
      startedAt: iso(row.startedAt),
      completedAt: iso(row.completedAt),
      createdAt: row.createdAt.toISOString(),
    };
  }

  private detail(row: Benchmark, scorecard: Scorecard | null): BenchmarkDetailView {
    const config = this.config(row);
    let questionFilter: BenchmarkDetailView['questionFilter'] = null;
    if (config?.categories?.length) {
      questionFilter = { categories: config.categories };
    } else if (config) {
      const all = this.suiteOrNull(row.suiteKey)?.questions.length;
      if (all === undefined || config.questionIds.length < all) questionFilter = { questionIds: config.questionIds };
    }
    return {
      ...this.listItem(row, scorecard),
      trialsPerQuestion: config?.trialsPerQuestion ?? 0,
      questionFilter,
      errorMessage: row.errorMessage,
      cancelledAt: row.status === 'cancelled' ? iso(row.completedAt) : null,
      trialTimeoutSeconds: config?.trialTimeoutSeconds ?? null,
      orderSeed: config?.orderSeed ?? null,
      hints: typeof config?.hints === 'boolean' ? config.hints : null,
      commit: row.commit,
      semanticsFingerprint: row.semanticsFingerprint,
      baselineId: row.baselineId,
      userId: row.userId,
      settingsSnapshot: row.settingsSnapshot ?? null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private trialSummary(t: BenchmarkTrial, mode: 'ontology' | 'schema_only') {
    return {
      id: t.id,
      benchmarkId: t.benchmarkId,
      questionId: t.questionId,
      category: t.category,
      armRef: t.armRef,
      armLabel: t.armLabel,
      armMode: mode,
      trialIndex: t.trialIndex,
      slot: t.slot,
      status: t.status,
      verdict: t.verdict,
      failureReason: t.failureReason,
      expectedOutcome: t.expectedOutcome,
      outcome: t.outcome,
      durationMs: t.durationMs,
      llmCalls: t.llmCalls,
      costUsd: t.costUsd == null ? null : num(t.costUsd),
      costKnown: t.costKnown,
      startedAt: iso(t.startedAt),
      completedAt: iso(t.completedAt),
    };
  }

  private suiteOrNull(key: string): LoadedSuite | null {
    try {
      return this.registry.load(key);
    } catch {
      return null;
    }
  }

  /** Audit meta holds ids, counts, the format and outcomes: never a question, SQL or a value. */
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

/** "<provider> · <model>", with " (control)" for a schema-only arm and " (generated)" for generated semantics. */
export function defaultLabel(
  provider: string,
  model: string | undefined,
  mode: 'ontology' | 'schema_only',
  semantics?: 'gold' | 'generated',
): string {
  return modelLabel(model ? `${provider} · ${model}` : provider, mode, semantics);
}

/** The label of an arm on a registered model: its display name (#1395). */
function modelLabel(base: string, mode: 'ontology' | 'schema_only', semantics?: 'gold' | 'generated'): string {
  if (mode === 'schema_only') return `${base} (control)`.slice(0, 255);
  return (semantics === 'generated' ? `${base} (generated)` : base).slice(0, 255);
}
