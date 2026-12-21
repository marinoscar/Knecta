// Fixtures of the benchmark detail page tests (issue #253): a benchmark, a
// scorecard of 1 to 6 arms in the API's v2 shape, and trial rows.
import type {
  BenchmarkArmScorecard,
  BenchmarkCategoryMetrics,
  BenchmarkGroupMetrics,
  BenchmarkScorecard,
} from '../../types/benchmark-scorecard';
import type { BenchmarkArmSummary, BenchmarkDetail, BenchmarkTrialSummary } from '../../types/benchmarks';

export function group(rate: number | null, over: Partial<BenchmarkGroupMetrics> = {}): BenchmarkGroupMetrics {
  return {
    trials: 24,
    questions: 8,
    errors: 0,
    skipped: 0,
    accuracy: {
      passes: rate === null ? 0 : Math.round(rate * 24),
      fails: rate === null ? 0 : 24 - Math.round(rate * 24),
      judged: rate === null ? 0 : 24,
      rate,
      interval: rate === null ? null : { low: Math.max(0, rate - 0.05), high: Math.min(1, rate + 0.04) },
    },
    allTrialsPass: { questions: 6, of: 8, share: rate === null ? null : 0.795 },
    reliabilityScore: rate === null ? null : 0.71,
    cost: { totalUsd: 10, medianPerTrialUsd: 0.04, perCorrectUsd: rate === null ? null : 0.048, atLeast: false },
    latency: { medianMs: 6900, p90Ms: 14200, medianTimeToFirstTextMs: 2100 },
    medianLlmCalls: 2,
    meanRetrievalRecall: 0.988,
    guards: [],
    failureReasons: [],
    errorReasons: [],
    ...over,
  };
}

export interface ArmSpec {
  ref: string;
  label: string;
  mode?: 'ontology' | 'schema_only';
  rate: number | null;
  leader?: boolean;
  tied?: boolean;
  cheapest?: boolean;
  provisional?: boolean;
  cost?: number;
}

export const CATEGORIES = ['single_table', 'join_2'];

export function scoreArm(spec: ArmSpec, rank: number): BenchmarkArmScorecard {
  const control = spec.mode === 'schema_only';
  const categories: BenchmarkCategoryMetrics[] = CATEGORIES.map((category, i) => ({
    category,
    ...group(spec.rate === null ? null : Math.max(0, spec.rate - i * 0.1)),
  }));
  const base = group(spec.rate);
  return {
    ...base,
    cost: { ...base.cost, perCorrectUsd: spec.rate === null ? null : spec.cost ?? 0.048 },
    meanRetrievalRecall: control ? null : 0.988,
    ref: spec.ref,
    label: spec.label,
    mode: spec.mode ?? 'ontology',
    control,
    ranking: { rank, tied: !!spec.tied, provisional: !!spec.provisional, leader: !!spec.leader, cheapestPerCorrect: !!spec.cheapest },
    categories,
  };
}

export const THREE_ARMS: ArmSpec[] = [
  { ref: 'a1', label: 'Ontology · gpt-5.5', rate: 0.867, leader: true, tied: true },
  { ref: 'a2', label: 'Ontology · sonnet-5.5', rate: 0.843, tied: true, cheapest: true, cost: 0.039 },
  { ref: 'a3', label: 'Schema only · gpt-5.5', mode: 'schema_only', rate: 0.554, cost: 0.031 },
];

export function scorecardOf(specs: ArmSpec[], over: Partial<BenchmarkScorecard> = {}): BenchmarkScorecard {
  const arms = specs.map((s, i) => scoreArm(s, i + 1));
  const cell = (ref: string, state: 'all' | 'mixed' | 'none' | 'not_judged', passes: number) => ({ armRef: ref, state, passes, judged: state === 'not_judged' ? 0 : 3, trials: 3 });
  return {
    format: 'benchmark-scorecard',
    version: 2,
    computedAt: '2026-12-21T11:06:00.000Z',
    trialsPerQuestion: 3,
    progress: { total: 747, byStatus: { completed: 747 }, byVerdict: { pass: 548, fail: 193, error: 6, skipped: 0, none: 0 }, judged: 741 },
    health: { executedTrials: 747, errorTrials: 6, errorRate: 0.008, maxErrorRate: 0.05, headlineWithheld: false, reason: null },
    arms,
    categories: CATEGORIES,
    matrix: [
      { questionId: 'q01', category: 'single_table', cells: specs.map((s) => cell(s.ref, 'all', 3)) },
      { questionId: 'q02', category: 'join_2', cells: specs.map((s, i) => cell(s.ref, i === 0 ? 'mixed' : i === 1 ? 'none' : 'not_judged', i === 0 ? 2 : 0)) },
    ],
    notAlwaysPassed: [
      {
        questionId: 'q02',
        category: 'join_2',
        cells: specs.map((s, i) => cell(s.ref, i === 0 ? 'mixed' : i === 1 ? 'none' : 'not_judged', i === 0 ? 2 : 0)),
        mostCommonReason: 'Joined on order date, not ship date',
        sampleTrialId: 't-q02',
      },
    ],
    ontologyLift: specs.some((s) => s.mode === 'schema_only')
      ? [{ controlArmRef: 'a3', ontologyArmRef: 'a1', accuracyDeltaPoints: 31.3, fixedQuestionIds: Array.from({ length: 27 }, (_, i) => `f${i}`), brokenQuestionIds: ['b1', 'b2'] }]
      : null,
    ...over,
  };
}

export function armSummaries(specs: ArmSpec[]): BenchmarkArmSummary[] {
  return specs.map((s) => ({ ref: s.ref, label: s.label, provider: 'openai', model: null, mode: s.mode ?? 'ontology' }));
}

export function benchmarkOf(specs: ArmSpec[], over: Partial<BenchmarkDetail> = {}): BenchmarkDetail {
  return {
    id: 'b1',
    name: 'DA3 guards, full suite',
    status: 'completed',
    suiteKey: 'knecta-fixture',
    suiteVersion: '3',
    semanticsState: 'factory',
    arms: armSummaries(specs),
    progress: { total: 747, done: 747, byVerdict: { pass: 548, fail: 193, error: 6, skipped: 0 } },
    budgetUsd: 60,
    spentUsd: 41.2,
    costKnown: true,
    topArm: { ref: 'a1', label: specs[0]?.label ?? '', accuracy: 0.867, interval: [0.817, 0.905], provisional: false },
    headlineWithheld: false,
    headlineWithheldReason: null,
    ontologyLift: { points: 31.3 },
    startedAt: '2026-12-21T09:14:00.000Z',
    completedAt: '2026-12-21T11:06:00.000Z',
    createdAt: '2026-12-21T09:13:00.000Z',
    trialsPerQuestion: 3,
    questionFilter: null,
    errorMessage: null,
    cancelledAt: null,
    commit: '1473ff3a9c',
    ...over,
  };
}

export function trialOf(over: Partial<BenchmarkTrialSummary> = {}): BenchmarkTrialSummary {
  return {
    id: 't1',
    benchmarkId: 'b1',
    questionId: 'q02',
    category: 'join_2',
    armRef: 'a1',
    armLabel: 'Ontology · gpt-5.5',
    armMode: 'ontology',
    trialIndex: 0,
    slot: 1,
    status: 'completed',
    verdict: 'fail',
    failureReason: 'Joined on order date, not ship date',
    expectedOutcome: 'answer',
    outcome: 'answer',
    durationMs: 6900,
    llmCalls: 2,
    costUsd: 0.04,
    costKnown: true,
    startedAt: '2026-12-21T09:14:00.000Z',
    completedAt: '2026-12-21T09:14:07.000Z',
    ...over,
  };
}
