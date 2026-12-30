/**
 * Runs and grades one benchmark trial through the product Data Agent
 * (BM.8, #245; docs/specs/BENCHMARKS.md §8.1 to §8.3).
 *
 * One trial = one question, one arm, one attempt:
 *
 * 1. A chat owned by the benchmark system user, marked with the benchmark
 *    (`data_chats.benchmark_id`, never listed). A follow-up question reuses
 *    the chat of its parent question for the same arm and attempt.
 * 2. `DataAgentService.createMessagePair` and `DataAgentAgentService.executeAgent`
 *    with the arm's provider and configuration (settings snapshot plus arm
 *    overrides, per-phase entries honoured); events are collected.
 * 3. Message metadata and `llm_traces` rows of the answer are read.
 * 4. The reference SQL and the agent's final SQL run on the suite database
 *    through `DiscoveryService.executeQuery` (read-only validator first);
 *    rows are compared in memory and never stored.
 * 5. Named checks, verdict and the §8.3 metrics are copied onto the trial.
 *
 * This service is the only caller of the availability bypass
 * (`allowDisabled`): suite ontologies install switched off
 * (`test/architecture/ontology-availability.spec.ts`).
 *
 * Queueing, order, budget and cancel are the runner's
 * (`runner/benchmarks.service.ts`): it claims the trial (`pending` →
 * `running`) before calling `run`, and the executor's writes are conditional
 * on that status.
 *
 * Dispatch on the arm's `mode` (BM.18, §14): an `ontology` arm runs the Data
 * Agent (`executeAgent`); a `schema_only` arm runs the control arm
 * (`ControlArmService.run`: one model call on the frozen schema dump, SQL
 * through `runValidatedQuery`). Both write their traces to the trial's
 * assistant message and emit the same events, so grading and metrics are
 * shared; `declared_joins` is not applied to `schema_only`.
 */
import { Injectable, Logger } from '@nestjs/common';
import type { BenchmarkTrial } from '@prisma/client';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import { PrismaService } from '../../prisma/prisma.service';
import { DataAgentService } from '../../data-agent/data-agent.service';
import { DataAgentAgentService } from '../../data-agent/agent/agent.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import type { ExecutedQuery } from '../../data-agent/agent/executed-queries/types';
import type { AnswerModel } from '../../llm/llm.service';
import { costOfAnswer, priceOverridesSchema, usdOrUnknown, type AnswerCost, type PriceOverride } from '../../llm/pricing';
import { ProviderNotAvailableException } from '../../llm/provider-ref';
import { pinnedAnswerModel } from '../../data-agent/agent/answer-model';
import { pricesOfModel, snapshotModel } from '../model-arms';
import { withBenchmarkPrices } from '../../llm/registered-model-facts';
import { resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import type { BenchmarkArm } from '../benchmarks.schemas';
import { finalStatement, rerunCombined, runReferenceAcrossSources, type GradedResult, type ReadSource } from '../grading/across-sources';
import type { GradingRuleName } from '../grading/pack-rules';
import { computeRunMetrics, countQueryCalls } from '../grading/metrics';
import { extractReferenceTables, retrievalRecall } from '../grading/retrieval';
import { gradeTrial, isWarehouseUnreachable, type TrialGrade, type TrialInfraError } from '../grading/trial-grade';
import type { PersonActor } from '../../access/access-actor';
import { ControlArmService } from '../control/control-arm.service';
import type { BenchmarkQuestion, ResultSet, RunMetrics, TimedEvent } from '../grading/types';
import { buildArmProviderConfig, providerConfigFromSettings, snapshotHasAgentConfigs } from './arm-config';
import { ensureBenchmarkSystemUser } from './benchmark-system-user';
import {
  caveatCount,
  eventsOfSubQuestion,
  finalQueries,
  guardOutcomes,
  joinViolationsOf,
  modelsOf,
  primaryFinding,
  primaryFindingSql,
  researchMetricsOf,
  researchReportOf,
  type TrialResearchMetrics,
} from './trial-metrics';
import { gradedOnRows } from '../suites/questions';
import { runReadOnlyQuery } from '../own-ontology/read-only-query';
import { readModelSources } from '../../semantic-models/sources/source-rows';
import { BUILT_IN_PACKS } from '../packs';
import { suiteSchemaTypes } from '../generated/suite-column-types';
import { discoveryOverOntology } from '../../ontologies/sources/load-query-datasets';
import { traceErrorText } from '../../llm/credential-redaction';

/** Rows the reference and the re-run final SQL may return. */
export const TRIAL_RESULT_ROW_CAP = 10_000;

/** Where the suite lives: its warehouse connection and ontology. */
export interface TrialSuiteTarget {
  connectionId: string;
  ontologyId: string;
  databaseName?: string | null;
  /** The generated variant's ontology (BM.19); an arm with semantics `generated` answers on it. */
  generatedOntologyId?: string | null;
}

export interface TrialRunContext {
  /** The administrator who started the benchmark, read again for each trial: their access counts, not that of the chat's owner (ACC.7, #1381). */
  startedBy: PersonActor;
  /** `userId`: who started the benchmark; the usage of the trial is recorded in their name (#989). */
  benchmark: { id: string; suiteKey: string; userId?: string | null; settingsSnapshot?: unknown };
  arm: BenchmarkArm;
  question: BenchmarkQuestion;
  /** `config.trialTimeoutSeconds` in milliseconds; a deep_research arm's own `trialTimeoutSeconds` (DRD.2). */
  timeoutMs: number;
  /** The suite install; read from `benchmark_suite_installs` when absent. */
  suite?: TrialSuiteTarget;
  /** BM.21: give the question's hint (a public pack's) with the question; the same for every arm. */
  hints?: boolean;
  /** BM.21: the `rows` check's rule; absent is Knecta's own. */
  gradingRule?: GradingRuleName;
  /**
   * An ontology suite (BM.20, `own-ontology/`): the owner's warehouse.
   * - The reference SQL runs first, through `runValidatedQuery`; when it
   *   fails the trial is an `error` (`reference_error`) and the agent is not
   *   called, so every arm records the same validation error.
   * - The final SQL is re-run the same way; execution errors are redacted.
   * - `heldOutVerifiedQueryIds` are left out of the verified examples of this
   *   trial's prompts (the query under test never sees its own answer).
   * Rows are compared in memory only: the trial keeps counts and the mismatch kind.
   */
  ownOntology?: { heldOutVerifiedQueryIds: string[] };
}

/** The text an arm is asked: the question, plus its hint when the benchmark gives hints (BM.21). */
export function questionText(question: Pick<BenchmarkQuestion, 'question' | 'hint'>, hints: boolean | undefined): string {
  return hints && question.hint ? `${question.question}\n\nHint: ${question.hint}` : question.question;
}

export interface TrialExecutionResult {
  trialId: string;
  chatId: string | null;
  messageId: string | null;
  grade: TrialGrade;
  outcome: string | null;
  finalSql: string | null;
  metrics: RunMetrics | null;
  /** Null: unknown, since no call of the trial had a price. */
  costUsd: number | null;
  costKnown: boolean;
}

/** Fields of `llm_traces` the executor reads. `responseContent` is only measured, never kept. */
interface TraceRead {
  phase: string;
  purpose: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  startedAt: Date;
  responseContent: string;
  toolCalls: unknown;
  error: string | null;
}

/** An LLM provider failure: HTTP 429/5xx, overload, quota, credentials, network. */
const PROVIDER_ERROR =
  /\b(?:401|403|408|429|500|502|503|504|529)\b|rate.?limit|overloaded|quota|api.?key|unauthori[sz]ed|authentication|permission denied|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|service unavailable|internal server error|bad gateway|timed? ?out|LLM provider (?:is switched off|changed)/i;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * An answer that ended in an error is infrastructure (`error` verdict) when
 * the last model call failed on the provider (`provider_error`), or when no
 * model call produced output (`provider_error` when a call or the agent error
 * reads as a provider failure, `no_model_output` otherwise). Otherwise the
 * error is the agent's (`fail`, `agent_error`).
 */
export function classifyAgentFailure(
  errorMessage: string | null,
  traces: ReadonlyArray<Pick<TraceRead, 'error' | 'responseContent' | 'toolCalls'>>,
): TrialInfraError | null {
  // The last call failed on the provider (retries exhausted): infrastructure.
  const last = traces[traces.length - 1];
  if (last?.error && PROVIDER_ERROR.test(last.error)) {
    return { reason: 'provider_error', message: `LLM provider error: ${last.error}` };
  }
  const produced = traces.some(
    (t) => !t.error && ((t.responseContent ?? '').trim().length > 0 || (Array.isArray(t.toolCalls) && t.toolCalls.length > 0)),
  );
  if (produced) return null;
  const messages = [errorMessage, ...traces.map((t) => t.error)].filter((m): m is string => !!m);
  const provider = messages.find((m) => PROVIDER_ERROR.test(m));
  if (provider) return { reason: 'provider_error', message: `LLM provider error: ${provider}` };
  return {
    reason: 'no_model_output',
    message: `no model output${errorMessage ? `: ${errorMessage}` : ''}`,
  };
}

@Injectable()
export class TrialExecutor {
  private readonly logger = new Logger(TrialExecutor.name);

  /** Waits for fire-and-forget trace rows: attempts × interval. */
  protected traceWaitAttempts = 20;
  protected traceWaitIntervalMs = 250;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dataAgentService: DataAgentService,
    private readonly agentService: DataAgentAgentService,
    private readonly discoveryService: DiscoveryService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly controlArm: ControlArmService,
  ) {}

  async run(trial: Pick<BenchmarkTrial, 'id' | 'questionId' | 'armRef' | 'trialIndex'>, ctx: TrialRunContext): Promise<TrialExecutionResult> {
    return startAiUsage(
      { userId: ctx.benchmark.userId ?? null, feature: 'benchmarks', countsTowardCap: false, sourceType: 'benchmark', sourceId: ctx.benchmark.id },
      () => this.runTrial(trial, ctx),
    );
  }

  private async runTrial(trial: Pick<BenchmarkTrial, 'id' | 'questionId' | 'armRef' | 'trialIndex'>, ctx: TrialRunContext): Promise<TrialExecutionResult> {
    const { question, arm, benchmark } = ctx;
    const asked = questionText(question, ctx.hints);
    const startedAtDate = new Date();
    // DA4.15: an ontology arm may answer in Deep research (never a schema_only arm)
    const deepResearch = arm.mode !== 'schema_only' && arm.agentMode === 'deep_research';
    let chatId: string | null = null;
    let messageId: string | null = null;

    // ── Ontology suite: the reference SQL must run before any model call ──
    let ownReference: ResultSet | null = null;
    if (ctx.ownOntology) {
      const pre = await this.ownReference(ctx);
      if (pre.grade) return this.save(trial.id, { chatId, messageId, grade: pre.grade, startedAt: startedAtDate });
      ownReference = pre.reference;
    }

    // ── Setup: suite, system user, chat, message pair ──
    let suite: TrialSuiteTarget;
    let userId: string;
    let model: AnswerModel;
    let prices: PriceOverride[];
    try {
      suite = ctx.suite ?? (await this.loadSuite(benchmark.suiteKey));
      userId = await ensureBenchmarkSystemUser(this.prisma);
      ({ model, prices } = await this.armConfig(benchmark.settingsSnapshot, arm));
      chatId = await this.chatFor(trial, ctx, suite, userId);
      const { assistantMessage } = await this.dataAgentService.createMessagePair(chatId, asked, ctx.startedBy, {
        allowDisabled: true,
        ownerId: userId,
        // DA4.15: a deep_research arm marks its pending message with the mode
        ...(deepResearch ? { mode: 'deep_research' as const } : {}),
      });
      messageId = assistantMessage.id;
      // Conditional: the runner claims the trial (pending → running) and may
      // stop it (cancel, timeout guard); a stopped trial is never revived.
      const started = await this.prisma.benchmarkTrial.updateMany({
        where: { id: trial.id, status: { in: ['pending', 'running'] } },
        data: { status: 'running', startedAt: startedAtDate, chatId, messageId },
      });
      if (started.count === 0) throw new Error('the trial was stopped before it started');
    } catch (err) {
      this.logger.warn(`Trial ${trial.id} could not start: ${messageOf(err)}`);
      const grade = gradeTrial({
        question,
        armMode: arm.mode,
        outcome: 'error',
        finalSql: null,
        queryCalls: 0,
        joinViolations: [],
        infraError: {
          reason: err instanceof ProviderNotAvailableException ? 'provider_error' : 'grader_error',
          message: `the trial could not start: ${messageOf(err)}`,
        },
      });
      return this.save(trial.id, { chatId, messageId, grade, startedAt: startedAtDate });
    }

    // ── Run the agent (or the control arm), bounded by the trial timeout ──
    const events: TimedEvent[] = [];
    let collecting = true;
    let timedOut = false;
    const startedAt = Date.now();
    const onEvent = (event: { type: string; [key: string]: any }) => {
      if (collecting) events.push({ at: Date.now(), event });
    };
    const control = arm.mode === 'schema_only';
    const run: Promise<unknown> = control
      ? this.controlArm.run({
          suiteKey: benchmark.suiteKey,
          messageId,
          question: asked,
          connectionId: suite.connectionId,
          databaseName: suite.databaseName,
          model,
          maxOutputTokens: await this.controlMaxOutputTokens(),
          onEvent,
        })
      : ctx.ownOntology || deepResearch
        ? this.agentService.executeAgent(chatId, messageId, asked, userId, onEvent, model, false, {
            ...(ctx.ownOntology ? { excludeVerifiedQueryIds: ctx.ownOntology.heldOutVerifiedQueryIds } : {}),
            // DA4.15: the arm's Data Agent mode
            ...(deepResearch ? { mode: 'deep_research' as const } : {}),
            // #1160: a benchmark counts today in UTC, so results compare
            todayZone: 'UTC',
          })
        : this.agentService.executeAgent(chatId, messageId, asked, userId, onEvent, model, false, { todayZone: 'UTC' });
    const agentRun = run
      .catch((err) => {
        if (collecting) events.push({ at: Date.now(), event: { type: 'message_error', message: traceErrorText(err) } });
      });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(1, ctx.timeoutMs));
    });
    try {
      timedOut = (await Promise.race([agentRun.then(() => 'done' as const), timeout])) === 'timeout';
    } finally {
      if (timer) clearTimeout(timer);
      collecting = false;
    }
    const endedAt = Date.now();
    if (timedOut) {
      // executeAgent takes no abort signal: the run is left to finish in the
      // background and its later events are ignored.
      this.logger.warn(`Trial ${trial.id} timed out after ${ctx.timeoutMs} ms`);
    }

    // ── Read traces and metadata ──
    const traces = await this.readTraces(messageId, events, timedOut);
    const message = await this.prisma.dataChatMessage.findUnique({
      where: { id: messageId },
      select: { metadata: true },
    });
    const metadata = message?.metadata ?? null;
    const metrics = computeRunMetrics({ events, startedAt, endedAt, traces });
    metrics.retrievalRecall = retrievalRecall(extractReferenceTables(question.referenceSql), metrics.retrievedTables ?? []);
    const ended = events.some((e) => e.event.type === 'message_complete' || e.event.type === 'message_error');
    if (!timedOut && !ended) {
      metrics.outcome = 'error';
      metrics.errorMessage = metrics.errorMessage ?? 'the agent ended without a final message';
    }

    // DA4.17: a Deep research answer is graded on its report. The primary
    // finding's last statement stands in for the final SQL; its joins are
    // checked on the events of its own sub-question.
    const report = researchReportOf(metadata);
    const primary = report ? primaryFindingSql(report) : null;
    if (report) metrics.finalSql = primary?.sql ?? null;
    // #649: the events of the graded answer, and its last statement as it ran
    const answerEvents = report ? eventsOfSubQuestion(events, primaryFinding(report)?.subQuestionId ?? null) : events;
    const ran = finalStatement(answerEvents);
    const last = ran && metrics.finalSql && ran.sql === metrics.finalSql ? ran : null;
    const research: TrialResearchMetrics | null = report ? researchMetricsOf(report) : null;

    // ── Grade ──
    let grade: TrialGrade;
    try {
      let infraError: TrialInfraError | null = null;
      if (timedOut) {
        infraError = { reason: 'timeout', message: `no answer within ${Math.round(ctx.timeoutMs / 1000)} s` };
      } else if (metrics.outcome === 'error') {
        infraError = classifyAgentFailure(metrics.errorMessage, traces);
        // The control arm's query could not reach the suite database: infrastructure.
        if (!infraError && control && isWarehouseUnreachable(metrics.errorMessage)) {
          infraError = { reason: 'warehouse_unreachable', message: metrics.errorMessage ?? 'warehouse unreachable' };
        }
      }

      let reference: ResultSet | null = null;
      let referenceError: string | null = null;
      let actual: ResultSet | null = null;
      let actualError: string | null = null;
      if (!infraError && gradedOnRows(question) && metrics.outcome === 'answer') {
        if (ctx.ownOntology) {
          // Ran (and passed) before the agent; kept in memory only.
          reference = ownReference;
          if (last?.sourceKey || last?.kind === 'combine') {
            ({ result: actual, error: actualError } = await this.rerunOnSources(suite, last, answerEvents, report ? null : metadata, true));
          } else if (metrics.finalSql) {
            ({ result: actual, error: actualError } = await runReadOnlyQuery(
              await this.discoveryOf(suite),
              suite,
              metrics.finalSql,
              TRIAL_RESULT_ROW_CAP,
            ));
          }
        } else if (question.referenceSql) {
          ({ result: reference, error: referenceError } = await this.reference(suite, benchmark.suiteKey, question.referenceSql));
        } else {
          referenceError = 'the question has no reference SQL';
        }
        if (!ctx.ownOntology && metrics.finalSql && !referenceError) {
          ({ result: actual, error: actualError } =
            last?.sourceKey || last?.kind === 'combine'
              ? await this.rerunOnSources(suite, last, answerEvents, report ? null : metadata, false)
              : await this.query(suite, metrics.finalSql, 'final'));
        }
      }

      grade = gradeTrial({
        question,
        armMode: arm.mode,
        outcome: metrics.outcome,
        errorMessage: metrics.errorMessage,
        finalSql: metrics.finalSql,
        queryCalls: countQueryCalls(events),
        reference,
        referenceError,
        actual,
        actualError,
        // Not applied to a schema_only arm (no ontology, §14).
        joinViolations:
          metrics.finalSql && !control
            ? report
              ? joinViolationsOf(answerEvents, null)
              : joinViolationsOf(events, metadata)
            : [],
        infraError,
        rule: ctx.gradingRule,
        research: report
          ? { findings: report.findings, unanswered: report.unanswered, primaryRerunnable: (primary?.rerunnable ?? true) || last?.kind === 'combine' }
          : null,
      });
    } catch (err) {
      grade = gradeTrial({
        question,
        armMode: arm.mode,
        outcome: metrics.outcome,
        finalSql: metrics.finalSql,
        queryCalls: 0,
        joinViolations: [],
        infraError: { reason: 'grader_error', message: `grading failed: ${messageOf(err)}` },
      });
    }

    const cost = costOfAnswer(traces, prices);
    return this.save(trial.id, {
      chatId,
      messageId,
      grade,
      startedAt: startedAtDate,
      outcome: timedOut ? null : metrics.outcome,
      finalSql: metrics.finalSql,
      metrics,
      cost,
      guards: guardOutcomes(metadata),
      caveats: caveatCount(metadata),
      models: modelsOf(traces),
      research,
    });
  }

  /**
   * Ontology suite (BM.20): runs the reference SQL on the owner's warehouse
   * before the agent. A failure (validation, execution, row cap, no SQL) is
   * the trial's `error` verdict with the reason in a `reference` check; a
   * connection failure is `warehouse_unreachable`. The rows stay in memory.
   */
  private async ownReference(ctx: TrialRunContext): Promise<{ reference: ResultSet | null; grade: TrialGrade | null }> {
    const { question, arm } = ctx;
    const fail = (reason: 'reference_error' | 'warehouse_unreachable' | 'grader_error', message: string) => ({
      reference: null,
      grade: gradeTrial({
        question,
        armMode: arm.mode,
        outcome: 'error',
        finalSql: null,
        queryCalls: 0,
        joinViolations: [],
        infraError: { reason, message, check: 'reference' },
      }),
    });
    if (!ctx.suite) return fail('grader_error', 'the ontology suite has no warehouse target');
    if (!question.referenceSql) return fail('reference_error', 'the verified query has no SQL');
    try {
      const r = await runReadOnlyQuery(await this.discoveryOf(ctx.suite), ctx.suite, question.referenceSql, TRIAL_RESULT_ROW_CAP);
      if (r.error !== null) {
        if (r.stage === 'execute' && isWarehouseUnreachable(r.error)) {
          return fail('warehouse_unreachable', `reference SQL: ${r.error}`);
        }
        return fail('reference_error', `reference SQL failed (${r.stage ?? 'execute'}): ${r.error}`);
      }
      return { reference: r.result, grade: null };
    } catch (err) {
      return fail('grader_error', `reference SQL could not run: ${messageOf(err)}`);
    }
  }

  /** The installed suite's connection and ontology (`benchmark_suite_installs`). */
  private async loadSuite(suiteKey: string): Promise<TrialSuiteTarget> {
    const install = await this.prisma.benchmarkSuiteInstall.findUnique({
      where: { suiteKey },
      select: { status: true, connectionId: true, ontologyId: true, databaseName: true, generatedOntologyId: true },
    });
    // A public pack (BM.21) has no gold ontology, only the generated one
    if (!install || !install.connectionId || (!install.ontologyId && !install.generatedOntologyId)) {
      throw new Error(`suite ${suiteKey} is not installed`);
    }
    if (install.status !== 'ready') throw new Error(`suite ${suiteKey} is ${install.status}`);
    return {
      connectionId: install.connectionId,
      ontologyId: install.ontologyId ?? '',
      databaseName: install.databaseName,
      generatedOntologyId: install.generatedOntologyId,
    };
  }

  /**
   * What the arm answers with, and the price overrides. An arm on a registered
   * model runs on the copy of the snapshot (#1395). Any other arm names provider
   * and model itself: a registered model and its settings per step take no part,
   * only the price stated for one of the same provider and name (in the snapshot).
   */
  private async armConfig(
    snapshot: unknown,
    arm: BenchmarkArm,
  ): Promise<{ model: AnswerModel; prices: PriceOverride[] }> {
    const fromSnapshot = snapshotHasAgentConfigs(snapshot);
    const live = fromSnapshot && snapshotPrices(snapshot) ? null : await this.systemSettingsService.getSettings();
    const overrides = snapshotPrices(snapshot) ?? parsePrices(live?.benchmarks?.prices);
    if (arm.modelId) {
      const pinned = snapshotModel(snapshot, arm.modelId);
      if (!pinned) throw new Error('the settings snapshot does not hold the model of the arm');
      const prices = pricesOfModel(overrides, pinned);
      const configs = (snapshot as { agentConfigs?: { dataAgent?: unknown } }).agentConfigs?.dataAgent;
      const model = pinnedAnswerModel(arm.modelId, pinned, configs, arm.phases, prices);
      await this.agentService.assertProviderUsable(model);
      return { model, prices };
    }
    const base = providerConfigFromSettings(fromSnapshot ? snapshot : live, arm.provider);
    const prices = withBenchmarkPrices(
      overrides,
      parsePrices((snapshot as { benchmarks?: { modelPrices?: unknown } } | null)?.benchmarks?.modelPrices),
    );
    return { model: await this.agentService.namedAnswerModel(arm.provider, buildArmProviderConfig(base, arm)), prices };
  }

  /** The live output-token limit (DA6.1), as an agent run reads it. */
  private async controlMaxOutputTokens(): Promise<number> {
    const settings = await this.systemSettingsService.getSettings().catch(() => undefined);
    return resolveDataAgentSettings(settings?.dataAgent).llm.maxOutputTokens;
  }

  /** A new benchmark chat, or the parent question's chat for a follow-up. */
  private async chatFor(
    trial: Pick<BenchmarkTrial, 'armRef' | 'trialIndex'>,
    ctx: TrialRunContext,
    suite: TrialSuiteTarget,
    userId: string,
  ): Promise<string> {
    const { question, benchmark, arm } = ctx;
    if (question.followUpOf) {
      const parent = await this.prisma.benchmarkTrial.findFirst({
        where: {
          benchmarkId: benchmark.id,
          questionId: question.followUpOf,
          armRef: trial.armRef,
          trialIndex: trial.trialIndex,
        },
        select: { chatId: true },
      });
      if (parent?.chatId) {
        const chat = await this.prisma.dataChat.findFirst({
          where: { id: parent.chatId, ownerId: userId, benchmarkId: benchmark.id },
          select: { id: true },
        });
        if (chat) return chat.id;
      }
      this.logger.warn(
        `Follow-up ${question.id}: no chat of ${question.followUpOf} for arm ${trial.armRef} attempt ${trial.trialIndex}; starting a new chat`,
      );
    }
    const chat = await this.dataAgentService.createChat(
      {
        name: `Benchmark ${question.id} · ${arm.label} · #${trial.trialIndex}`.slice(0, 255),
        ontologyId: ontologyForArm(arm, suite),
        llmProvider: arm.provider,
      } as any,
      ctx.startedBy,
      { allowDisabled: true, benchmarkId: benchmark.id, ownerId: userId },
    );
    return chat.id;
  }

  /** Trace rows of the answer; traces are written fire-and-forget, so wait briefly. */
  private async readTraces(messageId: string, events: readonly TimedEvent[], timedOut: boolean): Promise<TraceRead[]> {
    const expected = events.filter((e) => e.event.type === 'llm_call_end').length;
    const attempts = timedOut ? 1 : this.traceWaitAttempts;
    let traces: TraceRead[] = [];
    for (let attempt = 0; attempt < attempts; attempt++) {
      traces = (await this.prisma.llmTrace.findMany({
        where: { messageId },
        orderBy: { callIndex: 'asc' },
        select: {
          phase: true,
          purpose: true,
          provider: true,
          model: true,
          promptTokens: true,
          completionTokens: true,
          totalTokens: true,
          durationMs: true,
          startedAt: true,
          responseContent: true,
          toolCalls: true,
          error: true,
        },
      })) as TraceRead[];
      if (traces.length >= expected) break;
      await this.sleep(this.traceWaitIntervalMs);
    }
    return traces;
  }

  /** Reference SQL of a built-in suite: on its database, or over all of them (#649). */
  private async reference(suite: TrialSuiteTarget, suiteKey: string, sql: string): Promise<GradedResult> {
    const manifest = BUILT_IN_PACKS.find((p) => p.key === suiteKey);
    if (!manifest?.sources) return this.query(suite, sql, 'reference');
    const types = suiteSchemaTypes(manifest);
    if (!types) return { result: null, error: 'the column types of the suite could not be read' };
    try {
      const read = await this.readSource(suite, false);
      return await runReferenceAcrossSources(sql, { sources: manifest.sources.list, types }, read, TRIAL_RESULT_ROW_CAP);
    } catch (err) {
      return { result: null, error: messageOf(err) };
    }
  }

  /** The final statement of an answer of a model with several connections: on its own connection, or combined again (#649). */
  private async rerunOnSources(
    suite: TrialSuiteTarget,
    last: ExecutedQuery,
    events: readonly TimedEvent[],
    metadata: unknown,
    ownOntology: boolean,
  ): Promise<GradedResult> {
    try {
      const read = await this.readSource(suite, ownOntology);
      if (last.kind === 'combine') return await rerunCombined(last, events, finalQueries(events, metadata).joinPlan, read, TRIAL_RESULT_ROW_CAP);
      const { columns, rows } = await read(last.sourceKey!, last.sql, TRIAL_RESULT_ROW_CAP);
      return { result: { columns, rows }, error: null };
    } catch (err) {
      return { result: null, error: messageOf(err) };
    }
  }

  /**
   * The warehouse calls for an own ontology's statements (#674): a reference or a final statement
   * that names a query dataset is completed with the checked query of the dataset when it is sent.
   */
  private discoveryOf(suite: TrialSuiteTarget): Promise<DiscoveryService> {
    return discoveryOverOntology(this.prisma, this.discoveryService, suite.ontologyId);
  }

  /** Reads the connections of the suite's semantic model; an ontology suite through `runReadOnlyQuery`, as its other statements. */
  private async readSource(suite: TrialSuiteTarget, ownOntology: boolean): Promise<ReadSource> {
    const { semanticModelId } = await this.prisma.ontology.findUniqueOrThrow({ where: { id: suite.ontologyId }, select: { semanticModelId: true } });
    const sources = semanticModelId ? await readModelSources(this.prisma, semanticModelId) : [];
    const discovery = ownOntology ? await this.discoveryOf(suite) : this.discoveryService;
    return async (sourceKey, sql, maxRows) => {
      const source = sources.find((s) => s.key === sourceKey);
      if (!source) throw new Error(`the semantic model has no connection "${sourceKey}" any more`);
      if (ownOntology) {
        const { result, error, stage } = await runReadOnlyQuery(discovery, source, sql, maxRows);
        if (stage === 'row_cap') return { columns: [], rows: [], truncated: true };
        if (!result) throw new Error(error ?? 'the query did not run');
        return { ...result, truncated: false };
      }
      const { data } = await this.discoveryService.executeQuery(source.connectionId, sql, maxRows, source.databaseName ?? undefined);
      return { columns: data.columns, rows: data.rows, truncated: data.truncated };
    };
  }

  /** Runs SQL on the suite database through the read-only path; the result stays in memory. */
  private async query(
    suite: TrialSuiteTarget,
    sql: string,
    what: 'reference' | 'final',
  ): Promise<{ result: ResultSet | null; error: string | null }> {
    try {
      const { data } = await this.discoveryService.executeQuery(
        suite.connectionId,
        sql,
        TRIAL_RESULT_ROW_CAP,
        suite.databaseName ?? undefined,
      );
      if (data.truncated && what === 'reference') {
        return { result: null, error: `the reference result has more than ${TRIAL_RESULT_ROW_CAP} rows` };
      }
      return { result: { columns: data.columns, rows: data.rows }, error: null };
    } catch (err) {
      return { result: null, error: messageOf(err) };
    }
  }

  private async save(
    trialId: string,
    r: {
      chatId: string | null;
      messageId: string | null;
      grade: TrialGrade;
      startedAt: Date;
      outcome?: string | null;
      finalSql?: string | null;
      metrics?: RunMetrics;
      cost?: AnswerCost;
      guards?: Record<string, unknown>;
      caveats?: number;
      models?: unknown[];
      /** DA4.17: figures of a research answer, kept in `result_summary.research`. */
      research?: TrialResearchMetrics | null;
    },
  ): Promise<TrialExecutionResult> {
    const m = r.metrics;
    const costUsd = r.cost ? usdOrUnknown(r.cost) : 0;
    const costKnown = r.cost?.known ?? true;
    // Conditional on `running`: the result of a trial the runner stopped
    // (cancelled, or recorded as a timeout) is discarded, never written over it.
    const saved = await this.prisma.benchmarkTrial.updateMany({
      where: { id: trialId, status: 'running' },
      data: {
        status: 'completed',
        verdict: r.grade.verdict,
        failureReason: r.grade.failureReason,
        outcome: r.outcome ?? null,
        checks: r.grade.checks as any,
        finalSql: r.finalSql ?? null,
        resultSummary: (r.research ? { ...r.grade.resultSummary, research: r.research } : r.grade.resultSummary) as any,
        chatId: r.chatId,
        messageId: r.messageId,
        durationMs: m ? Math.round(m.durationMs) : null,
        timeToFirstTextMs: m?.timeToFirstTextMs ?? null,
        llmCalls: m?.llmCalls ?? null,
        promptTokens: m?.promptTokens ?? null,
        completionTokens: m?.completionTokens ?? null,
        costUsd,
        costKnown,
        phaseDurationsMs: (m?.phaseDurationsMs ?? undefined) as any,
        revisionsUsed: m?.revisionsUsed ?? null,
        retrievalRecall: m?.retrievalRecall ?? null,
        guards: (r.guards ?? undefined) as any,
        caveatCount: r.caveats ?? null,
        fallbackOccurred: m?.fallbackOccurred ?? false,
        models: (r.models ?? undefined) as any,
        startedAt: r.startedAt,
        completedAt: new Date(),
      },
    });
    if (saved.count === 0) {
      this.logger.warn(`Trial ${trialId}: no longer running (stopped by the runner); result discarded`);
    }
    // Ids, verdict and reason only: never the question, SQL or a value.
    this.logger.log(`Trial ${trialId}: ${r.grade.verdict}${r.grade.failureReason ? ` (${r.grade.failureReason})` : ''}`);
    return {
      trialId,
      chatId: r.chatId,
      messageId: r.messageId,
      grade: r.grade,
      outcome: r.outcome ?? null,
      finalSql: r.finalSql ?? null,
      metrics: m ?? null,
      costUsd,
      costKnown,
    };
  }

  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

function parsePrices(raw: unknown): PriceOverride[] {
  const parsed = priceOverridesSchema.safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/** `benchmarks.prices` of the snapshot, when the snapshot carries them. */
function snapshotPrices(snapshot: unknown): PriceOverride[] | null {
  const block = snapshot && typeof snapshot === 'object' ? (snapshot as any).benchmarks : null;
  return block && Array.isArray(block.prices) ? parsePrices(block.prices) : null;
}

/**
 * The ontology an arm answers on (BM.19): the generated variant's for
 * semantics `generated`, else the suite's installed ontology. A generated arm
 * without a generated ontology fails the trial (never a silent fallback to gold).
 */
export function ontologyForArm(arm: Pick<BenchmarkArm, 'semantics'>, suite: TrialSuiteTarget): string {
  if (arm.semantics === 'generated') {
    if (!suite.generatedOntologyId) throw new Error('the suite has no generated ontology: generate it first');
    return suite.generatedOntologyId;
  }
  if (!suite.ontologyId) throw new Error('the suite has no gold ontology (a public pack): use generated semantics');
  return suite.ontologyId;
}
