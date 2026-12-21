import {
  aggregate,
  buildQuestionResult,
  buildReport,
  compareReports,
  median,
  percentile,
  renderComparison,
  renderMarkdown,
  runVerdict,
  RUNNER_ARM_REF,
} from '../lib/report';
import { scorecardSchema } from '../../../src/benchmarks/scorecard';
import { Category, ReportSettings, RunMetrics, RunResult } from '../lib/types';

const settings: ReportSettings = {
  provider: 'openai',
  model: 'test-model',
  temperature: 0,
  runsPerQuestion: 2,
  questionCount: 3,
  filter: null,
  fixtureFingerprint: 'abc',
  gitSha: 'deadbeef',
};

function metrics(over: Partial<RunMetrics> = {}): RunMetrics {
  return {
    durationMs: 1000,
    timeToFirstTextMs: 900,
    llmCalls: 4,
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    phaseDurationsMs: { planner: 200 },
    revisionsUsed: 0,
    fallbackOccurred: false,
    fallbackReasons: [],
    verifierBypass: false,
    verifierBypassChecks: [],
    outcome: 'answer',
    finalSql: 'SELECT 1',
    errorMessage: null,
    ...over,
  };
}

const run = (n: number, correct: boolean, over: Partial<RunMetrics> = {}): RunResult => ({
  run: n,
  correct,
  failureReason: correct ? null : 'result mismatch: row count differs',
  metrics: metrics(over),
});

const question = (id: string, category: Category, runs: RunResult[]) =>
  buildQuestionResult({ id, category, question: `question ${id}` }, runs);

describe('median and percentile', () => {
  it('computes the median of odd and even lists', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('uses nearest-rank percentiles', () => {
    const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(values, 90)).toBe(9);
    expect(percentile(values, 100)).toBe(10);
    expect(percentile([5], 90)).toBe(5);
    expect(percentile([], 90)).toBeNull();
  });
});

describe('aggregate', () => {
  it('computes accuracy as the share of correct runs', () => {
    const stats = aggregate([question('a', 'join_2', [run(1, true), run(2, false)]), question('b', 'join_2', [run(1, true), run(2, true)])]);
    expect(stats.questions).toBe(2);
    expect(stats.runs).toBe(4);
    expect(stats.correctRuns).toBe(3);
    expect(stats.accuracy).toBeCloseTo(0.75);
  });

  it('computes median and p90 of duration, first text and LLM calls', () => {
    const runs = [1000, 2000, 3000, 4000, 10000].map((d, i) => run(i + 1, true, { durationMs: d, timeToFirstTextMs: d - 100, llmCalls: i + 1 }));
    const stats = aggregate([question('a', 'metric', runs)]);
    expect(stats.durationMs).toEqual({ median: 3000, p90: 10000 });
    expect(stats.timeToFirstTextMs).toEqual({ median: 2900, p90: 9900 });
    expect(stats.llmCalls).toEqual({ median: 3, p90: 5 });
  });

  it('skips runs without a first text when computing that distribution', () => {
    const stats = aggregate([question('a', 'metric', [run(1, true, { timeToFirstTextMs: null }), run(2, true, { timeToFirstTextMs: 500 })])]);
    expect(stats.timeToFirstTextMs).toEqual({ median: 500, p90: 500 });
  });

  it('computes revision, fallback and bypass rates and phase medians', () => {
    const stats = aggregate([
      question('a', 'fan_out', [
        run(1, true, { revisionsUsed: 2, fallbackOccurred: true, phaseDurationsMs: { planner: 100 } }),
        run(2, true, { revisionsUsed: 0, verifierBypass: true, phaseDurationsMs: { planner: 300 } }),
      ]),
    ]);
    expect(stats.meanRevisions).toBe(1);
    expect(stats.fallbackRate).toBe(0.5);
    expect(stats.verifierBypassRate).toBe(0.5);
    expect(stats.phaseMedianMs.planner).toBe(200);
  });

  it('handles an empty list', () => {
    const stats = aggregate([]);
    expect(stats.accuracy).toBe(0);
    expect(stats.durationMs.median).toBeNull();
  });
});

describe('buildReport and renderMarkdown', () => {
  const questions = [
    question('s1', 'single_table', [run(1, true), run(2, true)]),
    question('j1', 'join_2', [run(1, true), run(2, false)]),
    question('c1', 'cannot_answer', [run(1, true, { llmCalls: 2 }), run(2, true, { llmCalls: 2 })]),
  ];
  const report = buildReport(settings, questions, new Date('2026-01-02T03:04:05Z'));

  it('groups questions by category with an overall row', () => {
    expect(Object.keys(report.categories).sort()).toEqual(['cannot_answer', 'join_2', 'single_table']);
    expect(report.overall.runs).toBe(6);
    expect(report.overall.accuracy).toBeCloseTo(5 / 6);
    expect(report.generatedAt).toBe('2026-01-02T03:04:05.000Z');
  });

  it('is JSON serialisable and round-trips', () => {
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it('renders every measure in the Markdown summary', () => {
    const md = renderMarkdown(report);
    expect(md).toContain('# Data Agent benchmark');
    expect(md).toContain('openai / test-model');
    expect(md).toContain('| Category | Questions | Runs | Accuracy | Duration p50 | Duration p90 | First text p50 | First text p90 | LLM calls p50 | LLM calls p90 |');
    expect(md).toMatch(/\| single_table \| 1 \| 2 \| 100\.0% \| 1\.0s \| 1\.0s \| 0\.9s \| 0\.9s \| 4 \| 4 \|/);
    expect(md).toMatch(/\| join_2 \| 1 \| 2 \| 50\.0% /);
    expect(md).toContain('**overall**');
    expect(md).toContain('Fallback rate');
    expect(md).toContain('Median time per phase');
  });

  it('lists questions that are not always correct, with the failure', () => {
    const md = renderMarkdown(report);
    expect(md).toContain('Questions not always correct (1)');
    expect(md).toMatch(/\| j1 \| join_2 \| 50\.0% \| result mismatch: row count differs \|/);
  });

  it('says so when every question is always correct', () => {
    const md = renderMarkdown(buildReport(settings, [question('a', 'metric', [run(1, true)])]));
    expect(md).toContain('None.');
  });
});

describe('compareReports', () => {
  const base = buildReport(settings, [
    question('s1', 'single_table', [run(1, true, { durationMs: 2000 }), run(2, false, { durationMs: 2000 })]),
    question('j1', 'join_2', [run(1, true), run(2, true)]),
    question('old', 'metric', [run(1, true)]),
  ]);
  const current = buildReport({ ...settings, model: 'other' }, [
    question('s1', 'single_table', [run(1, true, { durationMs: 1000 }), run(2, true, { durationMs: 1000 })]),
    question('j1', 'join_2', [run(1, false), run(2, true)]),
    question('new', 'time', [run(1, true)]),
  ]);

  it('gives per-category differences', () => {
    const cmp = compareReports(base, current);
    const single = cmp.categories.find((c) => c.category === 'single_table')!;
    expect(single.accuracy).toEqual({ before: 0.5, after: 1, delta: 0.5 });
    expect(single.durationMedianMs.delta).toBe(-1000);
    const join = cmp.categories.find((c) => c.category === 'join_2')!;
    expect(join.accuracy.delta).toBeCloseTo(-0.5);
    expect(cmp.categories[cmp.categories.length - 1].category).toBe('overall');
  });

  it('finds improved, regressed and unmatched questions', () => {
    const cmp = compareReports(base, current);
    expect(cmp.improved).toEqual(['s1']);
    expect(cmp.regressed).toEqual(['j1']);
    expect(cmp.onlyInBase).toEqual(['old']);
    expect(cmp.onlyInCurrent).toEqual(['new']);
  });

  it('renders the differences as text', () => {
    const text = renderComparison(base, current);
    expect(text).toMatch(/\| single_table \| 50\.0% -> 100\.0% \(\+50\.0%\) \| 2\.0s -> 1\.0s \(-1\.0s\)/);
    expect(text).toContain('Improved questions (1): s1');
    expect(text).toContain('Regressed questions (1): j1');
  });
});

describe('retrieval recall (DA2.6)', () => {
  it('averages recall over runs that have one and shows it in the report and comparison', () => {
    const q1 = question('a', 'join_2', [run(1, true, { retrievalRecall: 1 }), run(2, true, { retrievalRecall: 0.5 })]);
    const q2 = question('b', 'cannot_answer', [run(1, true, { retrievalRecall: null })]);
    const stats = aggregate([q1, q2]);
    expect(stats.retrievalRecall).toBe(0.75);
    expect(aggregate([q2]).retrievalRecall).toBeNull();

    const report = buildReport(settings, [q1, q2], new Date('2026-01-01T00:00:00Z'));
    const md = renderMarkdown(report);
    expect(md).toContain('Retrieval recall');
    expect(md).toMatch(/\| join_2 \|.*\| 75\.0% \|/);

    const older = buildReport(settings, [question('a', 'join_2', [run(1, true)])], new Date('2025-12-01T00:00:00Z'));
    const cmp = compareReports(older, report);
    expect(cmp.categories.find((c) => c.category === 'join_2')!.retrievalRecall).toEqual({ before: null, after: 0.75, delta: null });
    expect(renderComparison(older, report)).toContain('75.0% (new)');
  });
});

describe('scorecard (BM.23)', () => {
  const now = new Date('2026-12-21T00:00:00Z');

  it('adds the product scorecard object to the report, valid against its schema', () => {
    const questions = [
      question('b', 'join_2', [run(1, true), run(2, false)]),
      question('a', 'single_table', [run(1, true), run(2, true)]),
    ];
    const report = buildReport(settings, questions, now);
    const card = scorecardSchema.parse(report.scorecard);
    expect(card.format).toBe('benchmark-scorecard');
    expect(card.trialsPerQuestion).toBe(2);
    expect(card.arms).toHaveLength(1);
    const arm = card.arms[0];
    expect(arm.ref).toBe(RUNNER_ARM_REF);
    expect(arm.label).toBe('openai · test-model');
    expect(arm.accuracy).toMatchObject({ passes: 3, fails: 1, judged: 4, rate: 0.75 });
    expect(arm.accuracy.interval).not.toBeNull();
    expect(arm.allTrialsPass).toEqual({ questions: 1, of: 2, share: 0.5 });
    expect(arm.failureReasons).toEqual([{ reason: 'wrong_result', count: 1 }]);
    // In the suite's category order (CATEGORIES), not in order of appearance.
    expect(card.categories).toEqual(['single_table', 'join_2']);
    expect(card.health.headlineWithheld).toBe(false);
    // Older runs carry no cost: every figure is a lower bound.
    expect(arm.cost.atLeast).toBe(true);
    expect(JSON.parse(JSON.stringify(report)).scorecard).toEqual(report.scorecard);
  });

  it('sums the run costs and knows them when every model had a price', () => {
    const priced = (n: number, correct: boolean): RunResult => ({ ...run(n, correct), costUsd: 0.01, costKnown: true });
    const report = buildReport({ ...settings, runsPerQuestion: 1 }, [question('a', 'single_table', [priced(1, true)]), question('b', 'single_table', [priced(1, false)])], now);
    const arm = report.scorecard!.arms[0];
    expect(arm.cost.totalUsd).toBeCloseTo(0.02);
    expect(arm.cost.perCorrectUsd).toBeCloseTo(0.02);
    expect(arm.cost.atLeast).toBe(false);
  });

  it('withholds the headline when too many runs ended in a grader error', () => {
    const refFailed: RunResult = { ...run(1, false), failureReason: 'reference SQL failed: boom' };
    const report = buildReport({ ...settings, runsPerQuestion: 1 }, [question('a', 'single_table', [refFailed]), question('b', 'single_table', [run(1, true)])], now);
    expect(report.scorecard!.health.headlineWithheld).toBe(true);
    expect(report.scorecard!.arms[0].errorReasons).toEqual([{ reason: 'grader_error', count: 1 }]);
    const md = renderMarkdown(report);
    expect(md).toContain('## Scorecard');
    expect(md).toContain('Headline withheld');
  });

  it('shows the accuracy with its interval in the Markdown when healthy', () => {
    const report = buildReport(settings, [question('a', 'single_table', [run(1, true), run(2, true)])], now);
    expect(renderMarkdown(report)).toMatch(/- Accuracy: 100\.0% \(95% interval \d+\.\d% to 100\.0%; 2\/2 judged runs\), provisional/);
  });

  it('maps runner grades to product verdicts and reasons', () => {
    expect(runVerdict({}, run(1, true))).toEqual({ verdict: 'pass', failureReason: null });
    expect(runVerdict({}, { ...run(1, false), failureReason: 'agent error: x' , metrics: metrics({ outcome: 'error' }) })).toEqual({ verdict: 'fail', failureReason: 'agent_error' });
    expect(runVerdict({}, { ...run(1, false), failureReason: 'expected an answer, got clarification', metrics: metrics({ outcome: 'clarification' }) })).toEqual({ verdict: 'fail', failureReason: 'wrong_outcome' });
    expect(runVerdict({ expect: 'information' }, { ...run(1, false), failureReason: 'expected no SQL for an information answer, but a query ran', metrics: metrics({ outcome: 'information' }) })).toEqual({ verdict: 'fail', failureReason: 'wrong_outcome' });
    expect(runVerdict({}, run(1, false))).toEqual({ verdict: 'fail', failureReason: 'wrong_result' });
    expect(runVerdict({}, { ...run(1, false), failureReason: 'reference result not available' })).toEqual({ verdict: 'error', failureReason: 'grader_error' });
  });
});
