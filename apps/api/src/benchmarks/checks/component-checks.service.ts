/**
 * Component checks (BM.7, #244; docs/specs/BENCHMARKS.md §7): the stages that
 * feed the Data Agent, measured without any chat-model call. Embedding calls
 * are made where grounding makes them.
 *
 * - context-pack recall: `GroundingService.buildContextPack` against the
 *   tables of each reference SQL;
 * - join paths: `JoinPathResolverService.resolve` against the joins of each
 *   multi-table reference SQL, oriented by the gold relationships;
 * - value index matches: `ValueIndexService.matchQuestion` against the pack's
 *   labelled value phrases;
 * - semantic model against gold (BM.19): the cached generated semantic model
 *   (`generated/`) scored against the gold one; `skipped` when the suite has
 *   no generated variant. It calls no model: generation is a separate,
 *   explicit step (`POST /api/benchmarks/suites/:key/generated`).
 *
 * A run is a background job (#829) with one step per check, all of it in its
 * `benchmark_check_runs` row; one whose process stopped is ended `failed` by
 * any API process. A check that cannot run is `inconclusive` with the reason,
 * never a pass.
 *
 * Results and logs hold ids, table, dataset and field names, counts and
 * timings: never a warehouse value.
 */
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, type BenchmarkCheckRun, type BenchmarkSuiteInstall } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { JobRecorder, rowHooks, type JobState } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { interruptSteps, JOB_STARTER_SELECT, JobSteps, type CommonJobCode, type JobProgressView, type JobStatus, type JobStep } from '../../common/jobs/job-steps';
import { ago, CLAIM_STALE_MS, NO_HEARTBEAT_STALE_MS } from '../../common/jobs/job-timing';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { errorKind } from '../../common/utils/error-kind';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import { EmbeddingService } from '../../embedding/embedding.service';
import { GroundingService } from '../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../ontologies/join-paths/join-path-resolver.service';
import { ValueIndexService } from '../../ontologies/value-index/value-index.service';
import type { OSISemanticModel } from '../../semantic-models/agent/osi/types';
import { hashSemanticModel, hashVerifiedExamples } from '../../semantic-models/utils/semantic-model-hash';
import { benchmarkCheckRunResultsSchema, type BenchmarkCheckRunResults } from '../benchmarks.schemas';
import { extractReferenceTables, tableKey } from '../grading/retrieval';
import type { AnswerSources } from '../../ontologies/sources/answer-sources';
import { loadAnswerSources } from '../../ontologies/sources/load-answer-sources';
import { readModelSources } from '../../semantic-models/sources/source-rows';
import { suiteSubject } from '../suites/suite-jobs';
import { SuiteRegistry } from '../suites/suite-registry';
import { computeSemanticsFingerprint } from '../suites/semantics-fingerprint';
import type { LoadedSuite } from '../suites/suite.types';
import { CHECK_NAMES, type CheckName, type CheckQuestionResult, type CheckResult, checkOutcome, counts, inconclusiveCheck } from './check-types';
import { gradeContextPackQuestion, summarizeContextPackRecall } from './context-pack-recall';
import {
  deriveExpectedJoins,
  gradeJoinQuestion,
  type JoinQuestionInput,
  type KeyedEdge,
  summarizeJoinPaths,
  treeToTableKeys,
} from './join-paths';
import { gradeValuePhrase, summarizeValueMatches } from './value-matches';
import { DiscoveryService } from '../../discovery/discovery.service';
import { scoreSemanticModel, type ElementScore, type MetricScore } from '../generated/semantic-model-score';
import { suiteSchemaTypes } from '../generated/suite-column-types';

export type CheckRunStatus = 'running' | 'completed' | 'failed';
export const INTERRUPTED_MESSAGE = 'Knecta restarted while this was running. Start the checks again.';

type CheckStepCode = 'inconclusive' | 'not_applicable';
type CheckStep = JobStep<CheckName, CheckStepCode | CommonJobCode>;
interface CheckJobState extends JobState {
  steps: CheckStep[];
}
type CheckJob = JobRecorder<CheckJobState>;

/** One step per check. `done` is a check that ran, whatever it found; `skipped` one that could not say anything. */
export const CHECK_STEPS = new JobSteps<CheckName, CheckStepCode>(
  [
    { key: CHECK_NAMES.contextPackRecall, weight: 60 },
    { key: CHECK_NAMES.joinPaths, weight: 15 },
    { key: CHECK_NAMES.valueIndexMatches, weight: 15 },
    { key: CHECK_NAMES.semanticModelVsGold, weight: 10 },
  ],
  ['inconclusive', 'not_applicable'],
);
const JOB_TYPE = 'benchmark_checks';
const STARTER = { startedByUser: JOB_STARTER_SELECT } as const;

/** A run nobody works on. One without a heartbeat was started by a version before #829, whose process can live on for a while. */
const leftBehind = () => ({
  status: 'running',
  OR: [
    { heartbeatAt: { lt: ago(CLAIM_STALE_MS) } },
    { heartbeatAt: { not: null }, claimToken: null },
    { heartbeatAt: null, startedAt: { lt: ago(NO_HEARTBEAT_STALE_MS) } },
  ],
});

const toRow = ({ status, steps, finishedAt, errorCode }: CheckJobState) => ({
  status,
  steps: steps as unknown as Prisma.InputJsonValue,
  completedAt: finishedAt ?? null,
  errorCode: errorCode ?? null,
  heartbeatAt: new Date(),
});

type StarterOfRun = Prisma.BenchmarkCheckRunGetPayload<{ include: typeof STARTER }>['startedByUser'];
type ProgressColumns = Pick<BenchmarkCheckRun, 'status' | 'steps' | 'errorCode' | 'startedAt' | 'completedAt' | 'updatedAt'> & { startedByUser?: StarterOfRun };

/** Null for a run recorded before steps were. */
const checksProgress = (row: ProgressColumns): JobProgressView | null =>
  row.steps
    ? CHECK_STEPS.view(
        {
          kind: 'component_checks',
          status: row.status as JobStatus,
          steps: row.steps,
          errorCode: row.errorCode,
          startedAt: row.startedAt,
          finishedAt: row.completedAt,
          updatedAt: row.updatedAt ?? row.startedAt,
          startedByUser: row.startedByUser,
        },
        { retry: true },
      )
    : null;

/** Why no check of a run can run: the suite or its ontology is not usable. */
interface Blocker {
  reason: string;
}

interface RunContext {
  suite: LoadedSuite;
  install: BenchmarkSuiteInstall | null;
}

@Injectable()
export class ComponentChecksService {
  private readonly logger = new Logger(ComponentChecksService.name);
  private readonly runner: JobRunner;
  /** Runs in this process, by suite key. */
  private readonly jobs = new Map<string, Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: SuiteRegistry,
    private readonly grounding: GroundingService,
    private readonly joinPaths: JoinPathResolverService,
    private readonly valueIndex: ValueIndexService,
    private readonly embeddings: EmbeddingService,
    @Optional() private readonly discovery?: DiscoveryService,
    @Optional() runner?: JobRunner,
  ) {
    this.runner = runner ?? new JobRunner();
    this.runner.register<{ id: string }>({
      name: JOB_TYPE,
      noun: 'component checks',
      findAbandoned: async () => (await prisma.benchmarkCheckRun.findMany({ where: leftBehind(), select: { id: true } })) ?? [],
      onAbandoned: 'interrupt',
      recover: ({ id }) => this.interrupt(id),
      release: (claims) =>
        prisma.benchmarkCheckRun.updateMany({
          where: { status: 'running', OR: claims.map(({ id, token }) => ({ id, claimToken: token })) },
          data: { claimToken: null },
        }),
      swept: (ended) => {
        if (ended.length > 0) this.logger.warn(`Ended ${ended.length} interrupted component-check run(s) (${ended.map(({ id }) => id).join(', ')})`);
      },
      mine: { permission: PERMISSIONS.BENCHMARKS_READ, listMine: (query) => this.mine(query) },
    });
  }

  /** The check runs a person started that run, or ended since (#830). Never their results. */
  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.benchmarkCheckRun.findMany({
      where: { startedByUserId: userId, OR: [{ status: 'running' }, { completedAt: { gte: since } }] },
      orderBy: { completedAt: LIVE_FIRST },
      take,
      select: {
        id: true,
        suiteKey: true,
        status: true,
        steps: true,
        errorCode: true,
        startedAt: true,
        completedAt: true,
        updatedAt: true,
        ...STARTER,
      },
    });
    return rows.map((row) => ({
      id: row.id,
      ...suiteSubject(row.suiteKey, (key) => this.registry.getManifest(key).title),
      progress: checksProgress(row),
    }));
  }

  /** Resolves when the suite's running check run (if any) ends. For tests and shutdown. */
  async waitForIdle(key: string): Promise<void> {
    await this.jobs.get(key);
  }

  // ─── Endpoints ────────────────────────────────────────────────────────────

  /**
   * `POST /api/benchmarks/checks`: create the run row and start it in the
   * background. 404 for an unknown suite, 409 `CHECKS_RUNNING` while a run of
   * the suite is going. A suite that is not installed or not ready still gets
   * a run, whose checks are `inconclusive` with the reason.
   */
  async start(suiteKey: string, userId: string) {
    const suite = this.registry.load(suiteKey); // 404 for an unknown suite
    if (suite.manifest.publicPack) {
      // BM.21: a public pack has no gold model, gold ontology or labelled value phrases to check against
      throw new ConflictException({
        code: 'PUBLIC_PACK',
        message: `Suite "${suiteKey}" is a public pack: component checks need a gold model, which it does not have`,
      });
    }
    if (this.jobs.has(suiteKey)) {
      throw checksRunning(suiteKey);
    }
    // Claim the suite before the first await, so two requests cannot both start
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    this.jobs.set(suiteKey, gate);
    const token = randomUUID();
    const now = new Date();
    const steps = CHECK_STEPS.initial();
    let row: Prisma.BenchmarkCheckRunGetPayload<{ include: typeof STARTER }>;
    let install: BenchmarkSuiteInstall | null;
    try {
      // Of another process
      const live = await this.prisma.benchmarkCheckRun.findFirst({ where: { suiteKey, status: 'running' }, select: { id: true } });
      if (live) throw checksRunning(suiteKey);
      install = await this.prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey } });
      const fingerprint = install ? await this.semanticsFingerprint(install).catch(() => null) : null;
      row = await this.prisma.benchmarkCheckRun.create({
        data: {
          suiteKey,
          suiteVersion: String(suite.manifest.version),
          semanticsFingerprint: fingerprint,
          status: 'running',
          commit: currentCommit(),
          steps: steps as unknown as Prisma.InputJsonValue,
          startedByUserId: userId,
          startedAt: now,
          heartbeatAt: now,
          claimToken: token,
        },
        include: STARTER,
      });
    } catch (error) {
      this.jobs.delete(suiteKey);
      release();
      throw error;
    }
    const runId = row.id;
    const job: CheckJob = new JobRecorder<CheckJobState>(
      { id: runId, token, since: now },
      { status: 'running', steps },
      {
        ...rowHooks<CheckJobState, ReturnType<typeof toRow>>({
          prisma: this.prisma,
          token,
          update: (client, where, data) => client.benchmarkCheckRun.updateMany({ where: { id: runId, ...where }, data }),
          toRow,
        }),
        onWriteError: (error) => this.logger.warn(`Could not record the progress of component-check run ${runId} (${errorKind(error)})`),
      },
    );
    const run = this.runner.start(JOB_TYPE, job, () =>
      startAiUsage(
        { userId, feature: 'benchmarks', countsTowardCap: false, sourceType: 'benchmark_check_run', sourceId: runId },
        () => this.execute(job, { suite, install }, userId),
      ),
    );
    this.jobs.set(suiteKey, run.done);
    void run.done.then(() => {
      this.jobs.delete(suiteKey);
      release();
    });
    return this.view(row);
  }

  async latest(suiteKey: string) {
    this.registry.getManifest(suiteKey); // 404 for an unknown suite
    const row = await this.prisma.benchmarkCheckRun.findFirst({ where: { suiteKey }, orderBy: { startedAt: 'desc' }, include: STARTER });
    if (!row) throw new NotFoundException(`No component-check run for suite "${suiteKey}"`);
    return this.view(row);
  }

  async get(id: string) {
    const row = await this.prisma.benchmarkCheckRun.findUnique({ where: { id }, include: STARTER });
    if (!row) throw new NotFoundException(`Component-check run ${id} not found`);
    return this.view(row);
  }

  // ─── The run ──────────────────────────────────────────────────────────────

  /** A run whose process stopped: failed, with no results. False when somebody else ended it meanwhile. */
  private async interrupt(id: string): Promise<boolean> {
    const row = await this.prisma.benchmarkCheckRun.findFirst({ where: { id, ...leftBehind() }, select: { steps: true } });
    if (!row) return false;
    const { count } = await this.prisma.benchmarkCheckRun.updateMany({
      where: { id, ...leftBehind() },
      data: {
        status: 'failed',
        completedAt: new Date(),
        results: { checks: [], error: INTERRUPTED_MESSAGE },
        ...(row.steps ? { steps: interruptSteps(CHECK_STEPS.parse(row.steps), 'interrupted') as unknown as Prisma.InputJsonValue } : {}),
        errorCode: 'interrupted',
        claimToken: null,
      },
    });
    return count > 0;
  }

  /** Runs the checks and stores the results together with the end of the job. */
  private async execute(job: CheckJob, ctx: RunContext, userId: string): Promise<void> {
    const runId = job.id;
    const started = Date.now();
    let results: BenchmarkCheckRunResults;
    let status: 'completed' | 'failed' = 'completed';
    try {
      results = await this.runChecks(ctx, job);
    } catch (error) {
      if (job.stopReason) throw error;
      status = 'failed';
      results = { checks: [], error: `The checks stopped on an unexpected error: ${errorText(error)}`.slice(0, 2000) };
      this.logger.error(`Component-check run ${runId} failed: ${errorText(error)}`);
    }
    results.durationMs = Date.now() - started;
    const parsed = benchmarkCheckRunResultsSchema.parse(results);
    const stored = await job.end(status, {
      errorCode: status === 'failed' ? 'internal' : undefined,
      alongside: async (tx) => {
        await tx.benchmarkCheckRun.update({ where: { id: runId }, data: { status, results: parsed as any, completedAt: new Date() } });
        return true;
      },
    });
    if (!stored) {
      this.logger.error(`Component-check run ${runId}: the results could not be stored`);
      return;
    }
    await this.audit(userId, runId, {
      suiteKey: ctx.suite.manifest.key,
      suiteVersion: String(ctx.suite.manifest.version),
      ontologyId: parsed.ontologyId ?? null,
      status,
      checks: parsed.checks.map((c) => ({ name: c.name, outcome: c.outcome, total: c.total, passed: c.passed })),
    }).catch((error) => this.logger.warn(`Could not audit component-check run ${runId}: ${errorText(error)}`));
    this.logger.log(
      `Component-check run ${runId} (${ctx.suite.manifest.key}) ${status} in ${results.durationMs} ms: ` +
        parsed.checks.map((c) => `${c.name}=${c.outcome} ${c.passed}/${c.total}`).join(', '),
    );
  }

  /** The checks, one step each; the blockers that stop them all come first. */
  private async runChecks(ctx: RunContext, job: CheckJob): Promise<BenchmarkCheckRunResults> {
    const ontologyId = ctx.install?.ontologyId ?? null;
    const blocker = await this.blocker(ctx);
    if (blocker) {
      for (const { key } of CHECK_STEPS.definitions) await job.skip(key, 'inconclusive');
      return {
        ontologyId,
        checks: [
          inconclusiveCheck(CHECK_NAMES.contextPackRecall, blocker.reason),
          inconclusiveCheck(CHECK_NAMES.joinPaths, blocker.reason),
          inconclusiveCheck(CHECK_NAMES.valueIndexMatches, blocker.reason),
          inconclusiveCheck(CHECK_NAMES.semanticModelVsGold, blocker.reason),
        ],
      };
    }
    const id = ontologyId!;
    const datasetTables = await this.datasetTables(ctx);
    return {
      ontologyId: id,
      checks: [
        await checkStep(job, CHECK_NAMES.contextPackRecall, () => this.contextPackCheck(ctx.suite, id, job)),
        await checkStep(job, CHECK_NAMES.joinPaths, () => this.joinPathCheck(ctx.suite, id, datasetTables)),
        await checkStep(job, CHECK_NAMES.valueIndexMatches, () => this.valueIndexCheck(ctx.suite, id)),
        await checkStep(job, CHECK_NAMES.semanticModelVsGold, () => this.semanticModelCheck(ctx)),
      ],
    };
  }

  private async blocker(ctx: RunContext): Promise<Blocker | null> {
    const { install } = ctx;
    if (!install) return { reason: 'suite_not_installed: install the suite first' };
    if (install.status !== 'ready') return { reason: `suite_not_ready: the suite install is ${install.status}` };
    if (!install.ontologyId) return { reason: 'ontology_not_ready: the suite has no ontology' };
    const ontology = await this.prisma.ontology.findUnique({ where: { id: install.ontologyId }, select: { status: true } });
    if (!ontology) return { reason: 'ontology_not_ready: the suite ontology was deleted' };
    if (ontology.status !== 'ready') return { reason: `ontology_not_ready: the ontology is ${ontology.status}` };
    if (String(ctx.suite.manifest.version) !== install.suiteVersion) {
      return {
        reason: `suite_version_mismatch: installed version ${install.suiteVersion}, pack version ${ctx.suite.manifest.version}; restore or reinstall the suite`,
      };
    }
    return null;
  }

  // ─── Context-pack recall ──────────────────────────────────────────────────

  private async contextPackCheck(suite: LoadedSuite, ontologyId: string, job: CheckJob): Promise<CheckResult> {
    const started = Date.now();
    try {
      this.embeddings.getProvider();
    } catch (error) {
      return inconclusiveCheck(CHECK_NAMES.contextPackRecall, `embeddings_unavailable: ${errorText(error)}`);
    }
    const perQuestion: CheckQuestionResult[] = [];
    const questions = referenceQuestions(suite);
    for (const [questionId, sql] of questions) {
      job.advance(CHECK_NAMES.contextPackRecall, perQuestion.length, questions.length);
      await job.prove();
      const question = suite.questions.find((q) => q.id === questionId)!;
      const referenceTables = extractReferenceTables(sql);
      try {
        const pack = await this.grounding.buildContextPack(ontologyId, question.question);
        perQuestion.push(
          gradeContextPackQuestion({
            questionId,
            referenceTables,
            pack: {
              datasets: pack.datasets.map((d) => ({ name: d.name, source: d.source })),
              schemaTokens: pack.trimming.estimatedTokensAfter,
              retrievalMode: pack.retrievalMode,
              warnings: pack.warnings,
              totalMs: pack.timings.totalMs,
            },
          }),
        );
      } catch (error) {
        perQuestion.push(gradeContextPackQuestion({ questionId, referenceTables, pack: null, error: errorText(error) }));
      }
    }
    const result = summarizeContextPackRecall(perQuestion, Date.now() - started);
    if (
      result.outcome === 'inconclusive' &&
      perQuestion.length > 0 &&
      perQuestion.every((q) => q.outcome !== 'passed' && q.outcome !== 'failed') &&
      perQuestion.some((q) => (q.detail ?? '').includes('question_embedding_failed'))
    ) {
      result.reason = 'embeddings_unavailable: every question embedding failed';
    }
    return result;
  }

  // ─── Join paths ───────────────────────────────────────────────────────────

  private async joinPathCheck(
    suite: LoadedSuite,
    ontologyId: string,
    datasetTables: Map<string, string>,
  ): Promise<CheckResult> {
    const started = Date.now();
    const gold = goldEdges(suite.manifest.buildSemanticModel());
    const tableDataset = new Map<string, string>();
    for (const [dataset, table] of datasetTables) if (!tableDataset.has(table)) tableDataset.set(table, dataset);
    const toTable = (dataset: string) => datasetTables.get(dataset) ?? tableKey(dataset);

    // #649: with several connections, the paths the agent may use across them
    const sources = suite.manifest.sources ? await this.answerSources(ontologyId) : null;
    const perQuestion: CheckQuestionResult[] = [];
    for (const [questionId, sql] of referenceQuestions(suite)) {
      const expected = deriveExpectedJoins(sql, gold);
      if (expected.status !== 'ok') {
        perQuestion.push(gradeJoinQuestion({ questionId, expected, resolution: null }));
        continue;
      }
      const required = [expected.baseTable, ...expected.tables.filter((t) => t !== expected.baseTable)].map(
        (t) => tableDataset.get(t) ?? t,
      );
      const t0 = Date.now();
      try {
        const res = await this.joinPaths.resolve(ontologyId, required, ...(sources ? [{ sources }] : []));
        const resolution: JoinQuestionInput['resolution'] = {
          status: res.status,
          ...(res.tree ? { edges: treeToTableKeys(res.tree, toTable) } : {}),
          ...(res.alternatives ? { alternatives: res.alternatives.map((t) => treeToTableKeys(t, toTable)) } : {}),
          ...(res.alternativesTruncated !== undefined ? { alternativesTruncated: res.alternativesTruncated } : {}),
          ...(res.unknown ? { unknown: res.unknown } : {}),
          ...(res.disconnected ? { disconnected: res.disconnected } : {}),
        };
        perQuestion.push(gradeJoinQuestion({ questionId, expected, resolution, durationMs: Date.now() - t0 }));
      } catch (error) {
        perQuestion.push(gradeJoinQuestion({ questionId, expected, resolution: null, error: errorText(error) }));
      }
    }
    return summarizeJoinPaths(perQuestion, Date.now() - started);
  }

  private async answerSources(ontologyId: string): Promise<AnswerSources | null> {
    const { semanticModelId } = await this.prisma.ontology.findUniqueOrThrow({ where: { id: ontologyId }, select: { semanticModelId: true } });
    if (!semanticModelId) return null;
    const sources = await readModelSources(this.prisma, semanticModelId);
    return loadAnswerSources(this.prisma, this.joinPaths, { ontologyId, semanticModelId, sources });
  }

  /** Dataset name → table key, from the installed semantic model (gold model as fallback). */
  private async datasetTables(ctx: RunContext): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const add = (model: unknown) => {
      for (const def of (model as OSISemanticModel | null)?.semantic_model ?? []) {
        for (const d of def.datasets ?? []) {
          if (d?.name && !map.has(d.name)) map.set(d.name, tableKey(d.source || d.name));
        }
      }
    };
    if (ctx.install?.semanticModelId) {
      const row = await this.prisma.semanticModel.findUnique({
        where: { id: ctx.install.semanticModelId },
        select: { model: true },
      });
      add(row?.model ?? null);
    }
    add(ctx.suite.manifest.buildSemanticModel());
    return map;
  }

  // ─── Value index ──────────────────────────────────────────────────────────

  private async valueIndexCheck(suite: LoadedSuite, ontologyId: string): Promise<CheckResult> {
    const started = Date.now();
    if (suite.valuePhrases.length === 0) {
      return { ...inconclusiveCheck(CHECK_NAMES.valueIndexMatches, 'no_value_phrases: the suite labels no value phrase'), outcome: 'skipped' };
    }
    const status = await this.valueIndex.getStatus(ontologyId);
    if (!status.enabled) {
      return inconclusiveCheck(CHECK_NAMES.valueIndexMatches, 'value_index_off: dataAgent.valueIndex.enabled is false');
    }
    if (status.state === 'running') {
      return inconclusiveCheck(CHECK_NAMES.valueIndexMatches, 'value_index_building: wait for the build to finish');
    }
    if (!status.lastRefreshedAt || status.valuesStored === 0) {
      return inconclusiveCheck(CHECK_NAMES.valueIndexMatches, 'value_index_empty: the value index holds no value; refresh it');
    }
    const perQuestion: CheckQuestionResult[] = [];
    for (const phrase of suite.valuePhrases) {
      const t0 = Date.now();
      try {
        const matches = await this.valueIndex.matchQuestion(ontologyId, phrase.question, true);
        perQuestion.push(gradeValuePhrase({ phrase, matches, durationMs: Date.now() - t0 }));
      } catch (error) {
        perQuestion.push(gradeValuePhrase({ phrase, matches: null, error: errorText(error) }));
      }
    }
    return summarizeValueMatches(perQuestion, Date.now() - started);
  }

  // ─── Semantic model against gold (BM.19) ──────────────────────────────────

  /**
   * The suite's generated semantic model scored against the gold one. One
   * entry per element kind (`relationships`, `metrics`, `primary_keys`):
   * passed when its F1 is 1, failed below, inconclusive when the metrics
   * could not be evaluated. Metric values are never stored.
   *
   * SMQ.10 (#318) appends, after those three: `unique_keys` and
   * `time_dimensions` (same rule, F1 of 1 passes), `datatypes` (accuracy of 1
   * passes; inconclusive without a reference or recorded types), and
   * `rejected_proposals` (`skipped`: counts by kind and reason code, not
   * graded). The metrics entry also gives `basis` and the gold plain
   * aggregates matched by a default aggregation. Grading stays
   * deterministic: no model judges anything.
   */
  async semanticModelCheck(ctx: RunContext): Promise<CheckResult> {
    const started = Date.now();
    const name = CHECK_NAMES.semanticModelVsGold;
    const install = ctx.install;
    if (!install?.generatedSemanticModelId || install.generatedStatus !== 'ready') {
      return {
        ...inconclusiveCheck(name, 'no_generated_semantics: generate the suite semantic model first (it spends tokens)'),
        outcome: 'skipped',
      };
    }
    if (!install.connectionId || !this.discovery) {
      return inconclusiveCheck(name, 'no_connection: the suite has no warehouse connection to evaluate metrics on');
    }
    const generated = await this.prisma.semanticModel.findUnique({
      where: { id: install.generatedSemanticModelId },
      select: { model: true },
    });
    if (!generated?.model) return inconclusiveCheck(name, 'generated_model_missing: the generated semantic model was deleted');
    const discovery = this.discovery;
    const connectionId = install.connectionId;
    const databaseName = install.databaseName ?? undefined;
    let score: Awaited<ReturnType<typeof scoreSemanticModel>>;
    try {
      // SMQ.10: element rows (SMQ.5) give the rejected proposals by reason code
      const elements = await this.prisma.semanticModelElement.findMany({
        where: { semanticModelId: install.generatedSemanticModelId },
        select: { kind: true, inModel: true, reasonCode: true },
      });
      score = await scoreSemanticModel(
        ctx.suite.manifest.buildSemanticModel(),
        generated.model,
        async (sql) => {
          const { data } = await discovery.executeQuery(connectionId, sql, 1, databaseName);
          return data.rows[0]?.[0] ?? null;
        },
        { schemaTypes: suiteSchemaTypes(ctx.suite.manifest), elements },
      );
    } catch (error) {
      return inconclusiveCheck(name, `score_failed: ${errorText(error)}`.slice(0, 500));
    }
    const entry = (questionId: string, s: ElementScore | MetricScore): CheckQuestionResult => {
      const metric = 'status' in s ? s : null;
      const outcome = metric?.status === 'inconclusive' ? 'inconclusive' : s.f1 === 1 ? 'passed' : 'failed';
      return {
        questionId,
        outcome,
        detail:
          metric?.status === 'inconclusive'
            ? metric.reason
            : `${s.matched} of ${s.gold} gold matched; ${s.generated} generated (precision ${s.precision ?? 'n/a'}, recall ${s.recall ?? 'n/a'}, F1 ${s.f1 ?? 'n/a'})`,
        data: {
          gold: s.gold,
          generated: s.generated,
          matched: s.matched,
          precision: s.precision,
          recall: s.recall,
          f1: s.f1,
          missed: s.missed,
          extra: s.extra,
          ...(metric
            ? {
                unevaluated: metric.unevaluated,
                pairs: metric.pairs,
                basis: metric.basis ?? 'value',
                matchedViaDefaultAggregation: metric.matchedViaDefaultAggregation ?? [],
              }
            : {}),
        },
      };
    };
    const perQuestion = [
      entry('relationships', score.relationships),
      entry('metrics', score.metrics),
      entry('primary_keys', score.primaryKeys),
      ...(score.uniqueKeys ? [entry('unique_keys', score.uniqueKeys)] : []),
      ...(score.timeDimensions ? [entry('time_dimensions', score.timeDimensions)] : []),
    ];
    const types = score.datatypes;
    if (types) {
      perQuestion.push({
        questionId: 'datatypes',
        outcome: types.status === 'inconclusive' ? 'inconclusive' : types.accuracy === 1 ? 'passed' : 'failed',
        detail:
          types.status === 'inconclusive'
            ? types.reason
            : `${types.correct} of ${types.compared} field types match the ${types.reference} reference (accuracy ${types.accuracy ?? 'n/a'})`,
        data: {
          reference: types.reference,
          compared: types.compared,
          correct: types.correct,
          accuracy: types.accuracy,
          mismatches: types.mismatches,
          missingType: types.missingType,
          unreferenced: types.unreferenced,
        },
      });
    }
    const rejected = score.rejected;
    if (rejected) {
      // Not graded: what the generation rejected, and why
      perQuestion.push({
        questionId: 'rejected_proposals',
        outcome: 'skipped',
        detail: rejected.total === null ? 'no element rows for the generated model' : `${rejected.total} proposals rejected`,
        data: { total: rejected.total, byKind: rejected.byKind },
      });
    }
    const rejectedOf = (kind: string) =>
      rejected?.total === null || !rejected ? null : Object.values(rejected.byKind[kind] ?? {}).reduce((a, b) => a + b, 0);
    return {
      name,
      outcome: checkOutcome(perQuestion),
      // Graded questions only: `rejected_proposals` is skipped (SMQ.10)
      ...counts(perQuestion),
      metrics: {
        relationshipsPrecision: score.relationships.precision,
        relationshipsRecall: score.relationships.recall,
        relationshipsF1: score.relationships.f1,
        metricsPrecision: score.metrics.precision,
        metricsRecall: score.metrics.recall,
        metricsF1: score.metrics.f1,
        primaryKeysPrecision: score.primaryKeys.precision,
        primaryKeysRecall: score.primaryKeys.recall,
        primaryKeysF1: score.primaryKeys.f1,
        // SMQ.10
        metricsMatchedViaDefaultAggregation: score.metrics.status === 'scored' ? (score.metrics.matchedViaDefaultAggregation ?? []).length : null,
        uniqueKeysPrecision: score.uniqueKeys?.precision ?? null,
        uniqueKeysRecall: score.uniqueKeys?.recall ?? null,
        uniqueKeysF1: score.uniqueKeys?.f1 ?? null,
        timeDimensionsPrecision: score.timeDimensions?.precision ?? null,
        timeDimensionsRecall: score.timeDimensions?.recall ?? null,
        timeDimensionsF1: score.timeDimensions?.f1 ?? null,
        datatypeAccuracy: score.datatypes?.accuracy ?? null,
        rejectedProposals: rejected?.total ?? null,
        rejectedRelationships: rejectedOf('relationship'),
        rejectedMetrics: rejectedOf('metric'),
      },
      durationMs: Date.now() - started,
      perQuestion,
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * The semantics a run measured (§8.4): the same fingerprint the runner
   * records on a benchmark (`computeSemanticsFingerprint`): suite key and
   * version, current model and verified-examples hashes, data fingerprint.
   */
  private async semanticsFingerprint(install: BenchmarkSuiteInstall): Promise<string | null> {
    if (!install.semanticModelId || !install.ontologyId) return null;
    const [model, examples] = await Promise.all([
      this.prisma.semanticModel.findUnique({ where: { id: install.semanticModelId }, select: { model: true } }),
      this.prisma.dataAgentVerifiedQuery.findMany({
        where: { ontologyId: install.ontologyId },
        select: { question: true, sql: true, notes: true, status: true },
      }),
    ]);
    if (!model) return null;
    return computeSemanticsFingerprint({
      suiteKey: install.suiteKey,
      suiteVersion: install.suiteVersion,
      modelHash: hashSemanticModel(model.model),
      examplesHash: hashVerifiedExamples(examples),
      dataFingerprint: install.dataFingerprint,
    });
  }

  private view(row: BenchmarkCheckRun & { startedByUser?: StarterOfRun }) {
    const parsed = row.results ? benchmarkCheckRunResultsSchema.safeParse(row.results) : null;
    return {
      id: row.id,
      suiteKey: row.suiteKey,
      suiteVersion: row.suiteVersion,
      semanticsFingerprint: row.semanticsFingerprint,
      status: row.status as CheckRunStatus,
      commit: row.commit,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      /** One step per check (#829); null for a run recorded before steps were. */
      progress: checksProgress(row),
      results: parsed?.success ? parsed.data : null,
    };
  }

  private async audit(actorUserId: string, targetId: string, meta: Record<string, unknown>) {
    await this.prisma.auditEvent.create({
      data: { actorUserId, action: 'benchmark.checks_run', targetType: 'benchmark_check_run', targetId, meta: meta as any },
    });
  }
}

const checksRunning = (suiteKey: string) =>
  new ConflictException({ code: 'CHECKS_RUNNING', message: `Component checks of suite "${suiteKey}" are already running` });

/** Runs one check as a step of the job. */
async function checkStep(job: CheckJob, key: CheckName, check: () => Promise<CheckResult>): Promise<CheckResult> {
  await job.stepStarted(key);
  const result = await check();
  if (result.outcome === 'inconclusive') await job.skip(key, 'inconclusive');
  else if (result.outcome === 'skipped') await job.skip(key, 'not_applicable');
  else await job.stepEnded(key, 'done');
  return result;
}

/**
 * Questions with reference SQL, in suite order. `research` questions (DA4.17)
 * are left out: a research answer runs several queries over several context
 * packs and join plans, so one pack or one join set per question says nothing
 * about it.
 */
export function referenceQuestions(suite: Pick<LoadedSuite, 'questions' | 'referenceSql'>): Array<[string, string]> {
  return suite.questions
    .filter((q) => q.category !== 'research' && suite.referenceSql[q.id])
    .map((q) => [q.id, suite.referenceSql[q.id]]);
}

/** Gold relationships in table-key space. */
export function goldEdges(model: OSISemanticModel): KeyedEdge[] {
  const edges: KeyedEdge[] = [];
  for (const def of model.semantic_model ?? []) {
    const table = new Map((def.datasets ?? []).map((d) => [d.name, tableKey(d.source || d.name)]));
    for (const r of def.relationships ?? []) {
      edges.push({
        name: r.name,
        from: table.get(r.from) ?? tableKey(r.from),
        to: table.get(r.to) ?? tableKey(r.to),
        fromColumns: r.from_columns,
        toColumns: r.to_columns,
      });
    }
  }
  return edges;
}

/** The deployed commit (`KNECTA_GIT_SHA`), or null when not recorded. */
export function currentCommit(): string | null {
  const sha = process.env.KNECTA_GIT_SHA?.trim().toLowerCase();
  return sha && /^[0-9a-f]{7,64}$/.test(sha) ? sha : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
