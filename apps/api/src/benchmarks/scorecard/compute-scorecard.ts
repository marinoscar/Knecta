/**
 * Turns benchmark trial rows into the scorecard (docs/specs/BENCHMARKS.md §9).
 * Pure: no Nest, no Prisma, no I/O. The service maps `benchmark_trials` rows
 * to `ScorecardTrialInput` and calls `computeScorecard`.
 */
import { gradingRuleInfo, type GradingRuleName } from '../grading/pack-rules';
import {
  ArmMode,
  MatrixState,
  SCORECARD_FORMAT,
  SCORECARD_VERSION,
  Scorecard,
  ScorecardArm,
  ScorecardOntologyLift,
  ScorecardGroupMetrics,
  ScorecardMatrixCell,
  TrialVerdict,
  scorecardSchema,
} from './scorecard.schema';
import { intervalsOverlap, mean, median, percentile, wilsonInterval } from './stats';

/** A guard outcome as recorded on the trial (`guards` of §8.3). Only `fired` is read. */
export interface ScorecardGuardOutcome {
  fired: boolean;
  [key: string]: unknown;
}

/** One trial, field names as in `benchmark_trials` (§8.3, §12) in camelCase. */
export interface ScorecardTrialInput {
  /** Trial row id; used for the "Open trial" link. */
  id?: string;
  questionId: string;
  category: string;
  armRef: string;
  armLabel: string;
  armMode: ArmMode;
  trialIndex: number;
  status: string;
  verdict: TrialVerdict | null;
  failureReason: string | null;
  expectedOutcome: string | null;
  outcome: string | null;
  durationMs: number | null;
  timeToFirstTextMs: number | null;
  llmCalls: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
  costKnown: boolean | null;
  retrievalRecall: number | null;
  guards: Record<string, ScorecardGuardOutcome> | null;
  /**
   * DA4.17: figures of a Deep research answer (`result_summary.research`);
   * absent or null for a Standard or schema-only trial.
   */
  research?: ScorecardTrialResearch | null;
}

/** The research figures of one trial the scorecard reads. */
export interface ScorecardTrialResearch {
  subQuestions: number | null;
  queries: number | null;
  stoppedBy: string | null;
}

export interface ScorecardArmInput {
  ref: string;
  label: string;
  mode: ArmMode;
  /** Provider and model of the arm: a schema_only arm and an ontology arm with the same pair are twins (ontology lift). */
  provider?: string;
  model?: string | null;
}

export interface ComputeScorecardInput {
  trials: readonly ScorecardTrialInput[];
  /** Arms of the benchmark config. Arms seen only in trials are added after these. */
  arms?: readonly ScorecardArmInput[];
  /** `benchmarks.healthMaxErrorRate` (0.05 by default). */
  healthMaxErrorRate: number;
  /** k. When omitted, the number of trial rows of each question and arm. */
  trialsPerQuestion?: number;
  /** Judged trials below which a score is provisional (30). */
  provisionalBelow?: number;
  /** Category order; categories not listed follow in order of first appearance. */
  categoryOrder?: readonly string[];
  now?: Date;
  /** BM.21: the `rows` check's rule of the benchmark (`config.gradingRule`); absent is Knecta's own. */
  gradingRule?: GradingRuleName;
  /** BM.21: whether a public pack's per-question hints were given (`config.hints`). */
  hints?: boolean;
}

export const DEFAULT_PROVISIONAL_BELOW = 30;

const ABSTENTIONS = new Set(['cannot_answer', 'clarification']);

const isJudged = (t: ScorecardTrialInput): boolean => t.verdict === 'pass' || t.verdict === 'fail';
const ran = (t: ScorecardTrialInput): boolean => isJudged(t) || t.verdict === 'error';
const num = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Reliability points of one judged trial: +1 pass; 0 for abstaining
 * (cannot_answer or clarification) on a question that expected an answer;
 * -1 for a wrong answer or for answering a question that expected an abstention.
 */
export function reliabilityPoints(t: Pick<ScorecardTrialInput, 'verdict' | 'outcome' | 'expectedOutcome'>): number | null {
  if (t.verdict === 'pass') return 1;
  if (t.verdict !== 'fail') return null;
  const abstained = t.outcome != null && ABSTENTIONS.has(t.outcome);
  const expectedAbstention = t.expectedOutcome != null && ABSTENTIONS.has(t.expectedOutcome);
  return abstained && !expectedAbstention ? 0 : -1;
}

function countReasons(values: Array<string | null>): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const v of values) {
    const key = v ?? 'unknown';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

/** k for a question: the configured value, or the number of trial rows, whichever is larger. */
function kFor(rows: readonly ScorecardTrialInput[], trialsPerQuestion: number | undefined): number {
  return Math.max(trialsPerQuestion ?? 0, rows.length);
}

function cellFor(armRef: string, rows: readonly ScorecardTrialInput[], trialsPerQuestion: number | undefined): ScorecardMatrixCell {
  const judged = rows.filter(isJudged);
  const passes = judged.filter((t) => t.verdict === 'pass').length;
  const k = kFor(rows, trialsPerQuestion);
  let state: MatrixState;
  if (judged.length === 0) state = 'not_judged';
  else if (passes === 0) state = 'none';
  else if (passes === judged.length && judged.length === k) state = 'all';
  else state = 'mixed';
  return { armRef, state, passes, judged: judged.length, trials: k };
}

/** Metrics of one group of trials (an arm, or an arm and a category). */
export function computeGroupMetrics(
  trials: readonly ScorecardTrialInput[],
  trialsPerQuestion?: number,
): ScorecardGroupMetrics {
  const judged = trials.filter(isJudged);
  const passes = judged.filter((t) => t.verdict === 'pass').length;
  const fails = judged.length - passes;

  // All trials pass: per question, all k trials judged and passed.
  const byQuestion = groupBy(trials, (t) => t.questionId);
  let allPass = 0;
  for (const rows of byQuestion.values()) {
    const k = kFor(rows, trialsPerQuestion);
    const p = rows.filter((t) => t.verdict === 'pass').length;
    if (k > 0 && p === k) allPass += 1;
  }

  const points = judged.map((t) => reliabilityPoints(t) as number);

  // Cost: every trial with a cost counts (errors and skipped included).
  const costed = trials.filter((t) => num(t.costUsd));
  const sum = costed.reduce((s, t) => s + (t.costUsd as number), 0);
  const atLeast =
    costed.some((t) => t.costKnown === false) || trials.some((t) => ran(t) && !num(t.costUsd));
  // "At least 0" says nothing: unknown is null, else an arm without a price would rank as the cheapest
  const totalUsd = atLeast && sum === 0 ? null : sum;

  // Guards: judged trials only.
  const guardMap = new Map<string, { recorded: number; fired: number; firedAndPassed: number }>();
  for (const t of judged) {
    for (const [name, outcome] of Object.entries(t.guards ?? {})) {
      const g = guardMap.get(name) ?? { recorded: 0, fired: 0, firedAndPassed: 0 };
      g.recorded += 1;
      if (outcome?.fired === true) {
        g.fired += 1;
        if (t.verdict === 'pass') g.firedAndPassed += 1;
      }
      guardMap.set(name, g);
    }
  }

  // Research figures (DA4.17): judged trials with a research report only.
  const researched = judged.filter((t) => t.research != null);
  const research =
    researched.length > 0
      ? {
          research: {
            trials: researched.length,
            medianSubQuestions: median(researched.map((t) => t.research?.subQuestions).filter(num)),
            medianQueries: median(researched.map((t) => t.research?.queries).filter(num)),
            stoppedBy: countReasons(researched.map((t) => t.research?.stoppedBy ?? null)),
          },
        }
      : {};

  const durations = judged.map((t) => t.durationMs).filter(num);
  const recall = judged.map((t) => t.retrievalRecall).filter(num);

  return {
    trials: trials.length,
    questions: byQuestion.size,
    errors: trials.filter((t) => t.verdict === 'error').length,
    skipped: trials.filter((t) => t.verdict === 'skipped').length,
    accuracy: {
      passes,
      fails,
      judged: judged.length,
      rate: judged.length > 0 ? passes / judged.length : null,
      interval: wilsonInterval(passes, judged.length),
    },
    allTrialsPass: {
      questions: allPass,
      of: byQuestion.size,
      share: byQuestion.size > 0 ? allPass / byQuestion.size : null,
    },
    reliabilityScore: mean(points),
    cost: {
      totalUsd,
      medianPerTrialUsd: totalUsd === null ? null : median(costed.map((t) => t.costUsd as number)),
      perCorrectUsd: passes > 0 && totalUsd !== null ? totalUsd / passes : null,
      atLeast,
    },
    latency: {
      medianMs: median(durations),
      p90Ms: percentile(durations, 0.9),
      medianTimeToFirstTextMs: median(judged.map((t) => t.timeToFirstTextMs).filter(num)),
    },
    medianLlmCalls: median(judged.map((t) => t.llmCalls).filter(num)),
    meanRetrievalRecall: mean(recall),
    guards: [...guardMap.entries()]
      .map(([name, g]) => ({ name, ...g }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    failureReasons: countReasons(judged.filter((t) => t.verdict === 'fail').map((t) => t.failureReason)),
    errorReasons: countReasons(trials.filter((t) => t.verdict === 'error').map((t) => t.failureReason)),
    ...research,
  };
}

type UnrankedArm = Omit<ScorecardArm, 'ranking'>;

/**
 * Ranking: accuracy (higher first), then cost per correct answer (lower
 * first). An arm is `tied` when its interval overlaps the leader's; the
 * leader is tied when any other arm is. `provisional` below the threshold.
 */
export function rankArms<T extends UnrankedArm>(arms: readonly T[], provisionalBelow = DEFAULT_PROVISIONAL_BELOW): Array<T & Pick<ScorecardArm, 'ranking'>> {
  const sorted = [...arms].sort((a, b) => {
    const ra = a.accuracy.rate;
    const rb = b.accuracy.rate;
    if (ra !== rb) {
      if (ra == null) return 1;
      if (rb == null) return -1;
      return rb - ra;
    }
    const ca = a.cost.perCorrectUsd;
    const cb = b.cost.perCorrectUsd;
    if (ca !== cb) {
      if (ca == null) return 1;
      if (cb == null) return -1;
      return ca - cb;
    }
    return a.label.localeCompare(b.label) || a.ref.localeCompare(b.ref);
  });
  const leader = sorted[0];
  const tiedWithLeader = sorted.map(
    (a, i) => i > 0 && intervalsOverlap(a.accuracy.interval, leader.accuracy.interval),
  );
  const leaderTied = tiedWithLeader.some(Boolean);
  const costs = sorted.map((a) => a.cost.perCorrectUsd).filter(num);
  const cheapest = costs.length > 0 ? Math.min(...costs) : null;
  return sorted.map((a, i) => ({
    ...a,
    ranking: {
      rank: i + 1,
      leader: i === 0 && a.accuracy.judged > 0,
      tied: i === 0 ? leaderTied : tiedWithLeader[i],
      provisional: a.accuracy.judged < provisionalBelow,
      cheapestPerCorrect: cheapest != null && a.cost.perCorrectUsd === cheapest,
    },
  }));
}

/** Health gate (§8.4): withhold the headline when the share of `error` trials exceeds the limit. */
export function computeHealth(trials: readonly ScorecardTrialInput[], maxErrorRate: number): Scorecard['health'] {
  const executed = trials.filter(ran).length;
  const errors = trials.filter((t) => t.verdict === 'error').length;
  const errorRate = executed > 0 ? errors / executed : null;
  const withheld = errorRate != null && errorRate > maxErrorRate;
  const pct = (v: number) => `${(Math.round(v * 1000) / 10).toString()}%`;
  return {
    executedTrials: executed,
    errorTrials: errors,
    errorRate,
    maxErrorRate,
    headlineWithheld: withheld,
    reason: withheld
      ? `${errors} of ${executed} trials (${pct(errorRate as number)}) ended in an error; the limit is ${pct(maxErrorRate)}.`
      : null,
  };
}

/**
 * A question's outcome for one arm in the lift: it passes when more than half
 * of its judged trials passed (with one trial: that trial). Null when the arm
 * has no judged trial of the question.
 */
function majorityPass(rows: readonly ScorecardTrialInput[]): boolean | null {
  const judged = rows.filter(isJudged);
  if (judged.length === 0) return null;
  return judged.filter((t) => t.verdict === 'pass').length * 2 > judged.length;
}

/** Twin key: same provider and the same model setting (an unset model is the provider's default). */
const twinKey = (a: ScorecardArmInput): string | null =>
  a.provider ? `${a.provider}\u0000${a.model ?? ''}` : null;

/**
 * Ontology lift (§9, §14): for each schema_only arm and each ontology arm with
 * the same provider and model, the accuracy difference in points (ontology
 * minus control; null when either arm has no judged trial), the questions the
 * ontology fixes (control fails, ontology passes) and breaks (the reverse).
 * Only questions judged in both arms are compared. Null ("Not measured") when
 * the benchmark has no such pair.
 */
export function computeOntologyLift(
  trials: readonly ScorecardTrialInput[],
  armInputs: readonly ScorecardArmInput[],
  arms: ReadonlyArray<Pick<ScorecardArm, 'ref' | 'accuracy'>>,
): ScorecardOntologyLift[] | null {
  const rate = new Map(arms.map((a) => [a.ref, a.accuracy.rate]));
  const byArmQuestion = groupBy(trials, (t) => `${t.armRef}\u0000${t.questionId}`);
  const questionIds = orderedUnique(trials.map((t) => t.questionId));
  const lifts: ScorecardOntologyLift[] = [];
  for (const control of armInputs.filter((a) => a.mode === 'schema_only')) {
    const key = twinKey(control);
    if (!key) continue;
    for (const twin of armInputs.filter((a) => a.mode === 'ontology' && twinKey(a) === key)) {
      const fixed: string[] = [];
      const broken: string[] = [];
      for (const q of questionIds) {
        const c = majorityPass(byArmQuestion.get(`${control.ref}\u0000${q}`) ?? []);
        const o = majorityPass(byArmQuestion.get(`${twin.ref}\u0000${q}`) ?? []);
        if (c === null || o === null) continue;
        if (!c && o) fixed.push(q);
        if (c && !o) broken.push(q);
      }
      const rc = rate.get(control.ref);
      const ro = rate.get(twin.ref);
      lifts.push({
        controlArmRef: control.ref,
        ontologyArmRef: twin.ref,
        accuracyDeltaPoints: rc == null || ro == null ? null : Math.round((ro - rc) * 100 * 100) / 100,
        fixedQuestionIds: fixed,
        brokenQuestionIds: broken,
      });
    }
  }
  return lifts.length > 0 ? lifts : null;
}

function orderedUnique(values: Iterable<string>, first: readonly string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of [...first, ...values]) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

export function computeScorecard(input: ComputeScorecardInput): Scorecard {
  const { trials, healthMaxErrorRate, trialsPerQuestion } = input;
  const provisionalBelow = input.provisionalBelow ?? DEFAULT_PROVISIONAL_BELOW;

  // Arms: config order first, then any seen only in trials.
  const armInfo = new Map<string, ScorecardArmInput>();
  for (const a of input.arms ?? []) armInfo.set(a.ref, a);
  for (const t of trials) {
    if (!armInfo.has(t.armRef)) armInfo.set(t.armRef, { ref: t.armRef, label: t.armLabel, mode: t.armMode });
  }
  const armRefs = [...armInfo.keys()];

  const presentCategories = new Set(trials.map((t) => t.category));
  const categories = orderedUnique(
    trials.map((t) => t.category),
    (input.categoryOrder ?? []).filter((c) => presentCategories.has(c)),
  );
  const questionIds = orderedUnique(trials.map((t) => t.questionId));
  const questionCategory = new Map<string, string>();
  for (const t of trials) if (!questionCategory.has(t.questionId)) questionCategory.set(t.questionId, t.category);

  const byArm = groupBy(trials, (t) => t.armRef);

  const unranked: UnrankedArm[] = armRefs.map((ref) => {
    const info = armInfo.get(ref) as ScorecardArmInput;
    const rows = byArm.get(ref) ?? [];
    const byCat = groupBy(rows, (t) => t.category);
    return {
      ref,
      label: info.label,
      mode: info.mode,
      control: info.mode === 'schema_only',
      ...computeGroupMetrics(rows, trialsPerQuestion),
      categories: categories
        .filter((c) => byCat.has(c))
        .map((category) => ({ category, ...computeGroupMetrics(byCat.get(category) ?? [], trialsPerQuestion) })),
    };
  });
  const arms = rankArms(unranked, provisionalBelow);

  // Question x arm matrix, arms in config order.
  const byQuestionArm = groupBy(trials, (t) => `${t.questionId}\u0000${t.armRef}`);
  const matrix = questionIds.map((questionId) => ({
    questionId,
    category: questionCategory.get(questionId) as string,
    cells: armRefs
      .filter((ref) => byQuestionArm.has(`${questionId}\u0000${ref}`))
      .map((ref) => cellFor(ref, byQuestionArm.get(`${questionId}\u0000${ref}`) ?? [], trialsPerQuestion)),
  }));

  // Questions that did not always pass: any fail or error trial in any arm.
  const byQuestion = groupBy(trials, (t) => t.questionId);
  const armIndex = new Map(armRefs.map((r, i) => [r, i]));
  const notAlwaysPassed = matrix
    .filter((row) => (byQuestion.get(row.questionId) ?? []).some((t) => t.verdict === 'fail' || t.verdict === 'error'))
    .map((row) => {
      const rows = byQuestion.get(row.questionId) ?? [];
      const fails = rows.filter((t) => t.verdict === 'fail');
      const pool = fails.length > 0 ? fails : rows.filter((t) => t.verdict === 'error');
      const top = countReasons(pool.map((t) => t.failureReason))[0];
      const mostCommonReason = top ? top.reason : null;
      const sample = pool
        .filter((t) => (t.failureReason ?? 'unknown') === mostCommonReason)
        .sort((a, b) => (armIndex.get(a.armRef) ?? 0) - (armIndex.get(b.armRef) ?? 0) || a.trialIndex - b.trialIndex)[0];
      return { ...row, mostCommonReason, sampleTrialId: sample?.id ?? null };
    })
    .sort((a, b) => {
      const pa = a.cells.reduce((s, c) => s + c.passes, 0);
      const pb = b.cells.reduce((s, c) => s + c.passes, 0);
      return pa - pb || questionIds.indexOf(a.questionId) - questionIds.indexOf(b.questionId);
    });

  const byStatus: Record<string, number> = {};
  for (const t of trials) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
  const verdictCount = (v: TrialVerdict | null) => trials.filter((t) => t.verdict === v).length;

  const scorecard: Scorecard = {
    format: SCORECARD_FORMAT,
    version: SCORECARD_VERSION,
    computedAt: (input.now ?? new Date()).toISOString(),
    trialsPerQuestion: trialsPerQuestion ?? null,
    progress: {
      total: trials.length,
      byStatus,
      byVerdict: {
        pass: verdictCount('pass'),
        fail: verdictCount('fail'),
        error: verdictCount('error'),
        skipped: verdictCount('skipped'),
        none: verdictCount(null),
      },
      judged: trials.filter(isJudged).length,
    },
    health: computeHealth(trials, healthMaxErrorRate),
    arms,
    categories,
    matrix,
    notAlwaysPassed,
    ontologyLift: computeOntologyLift(trials, [...armInfo.values()], arms),
    gradingRule: gradingRuleInfo(input.gradingRule),
    hints: input.hints ?? null,
  };
  return scorecardSchema.parse(scorecard);
}
