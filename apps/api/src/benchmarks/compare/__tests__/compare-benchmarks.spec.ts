import { computeScorecard, wilsonInterval, type Scorecard, type ScorecardTrialInput } from '../../scorecard';
import {
  COMPARE_FORMAT,
  compareBenchmarks,
  diffSettingsKeys,
  flippedQuestions,
  groupDeltas,
  matchArms,
  rateDelta,
  sameSuite,
  valueDelta,
  type CompareBenchmarkInfo,
  type CompareTrial,
} from '../compare-benchmarks';

let seq = 0;
function trial(over: Partial<ScorecardTrialInput> = {}): ScorecardTrialInput {
  seq += 1;
  const verdict = over.verdict === undefined ? 'pass' : over.verdict;
  return {
    id: `t${seq}`,
    questionId: 'q1',
    category: 'single_table',
    armRef: 'A',
    armLabel: 'Arm A',
    armMode: 'ontology',
    trialIndex: 1,
    status: 'completed',
    verdict,
    failureReason: verdict === 'fail' ? 'wrong_result' : verdict === 'error' ? 'timeout' : null,
    expectedOutcome: 'answer',
    outcome: 'answer',
    durationMs: 1000,
    timeToFirstTextMs: 500,
    llmCalls: 2,
    promptTokens: 100,
    completionTokens: 20,
    costUsd: 0.01,
    costKnown: true,
    retrievalRecall: 1,
    guards: null,
    ...over,
  };
}

/** k trials per question: `pattern[q]` lists the verdicts of question q. */
function armTrials(
  armRef: string,
  label: string,
  pattern: Record<string, Array<'pass' | 'fail' | 'error'>>,
  over: Partial<ScorecardTrialInput> = {},
): ScorecardTrialInput[] {
  return Object.entries(pattern).flatMap(([questionId, verdicts]) =>
    verdicts.map((verdict, i) => trial({ armRef, armLabel: label, questionId, trialIndex: i + 1, verdict, ...over })),
  );
}

const scorecardOf = (trials: ScorecardTrialInput[], arms: Array<{ ref: string; label: string }>, k = 2): Scorecard =>
  computeScorecard({
    trials,
    arms: arms.map((a) => ({ ...a, mode: 'ontology' as const })),
    healthMaxErrorRate: 0.5,
    trialsPerQuestion: k,
    now: new Date('2026-12-21T00:00:00Z'),
  });

const asCompareTrials = (trials: ScorecardTrialInput[]): CompareTrial[] =>
  trials.map((t) => ({ id: t.id!, questionId: t.questionId, armRef: t.armRef, trialIndex: t.trialIndex, verdict: t.verdict }));

const info = (over: Partial<CompareBenchmarkInfo> = {}): CompareBenchmarkInfo => ({
  id: 'b-current',
  name: 'Current',
  status: 'completed',
  suiteKey: 'knecta-fixture',
  suiteVersion: '3',
  commit: 'abc',
  semanticsState: 'factory',
  semanticsFingerprint: 'sha256:1',
  settingsSnapshot: {},
  startedAt: null,
  completedAt: null,
  ...over,
});

describe('sameSuite', () => {
  it('needs the same key and version', () => {
    expect(sameSuite(info(), info())).toBe(true);
    expect(sameSuite(info(), info({ suiteVersion: '4' }))).toBe(false);
    expect(sameSuite(info(), info({ suiteKey: 'other' }))).toBe(false);
  });
});

describe('rateDelta', () => {
  it('8/10 vs 9/10: better, within noise (Wilson intervals overlap)', () => {
    const d = rateDelta(
      { rate: 0.8, interval: wilsonInterval(8, 10) },
      { rate: 0.9, interval: wilsonInterval(9, 10) },
    );
    expect(d.kind).toBe('rate');
    expect(d.delta).toBeCloseTo(0.1);
    expect(d.relativeChange).toBeCloseTo(0.125);
    expect(d.direction).toBe('better');
    expect(d.withinNoise).toBe(true);
  });

  it('10/100 vs 90/100: better, outside noise', () => {
    const d = rateDelta(
      { rate: 0.1, interval: wilsonInterval(10, 100) },
      { rate: 0.9, interval: wilsonInterval(90, 100) },
    );
    expect(d.direction).toBe('better');
    expect(d.withinNoise).toBe(false);
  });

  it('90/100 vs 10/100: worse, outside noise', () => {
    const d = rateDelta(
      { rate: 0.9, interval: wilsonInterval(90, 100) },
      { rate: 0.1, interval: wilsonInterval(10, 100) },
    );
    expect(d.direction).toBe('worse');
    expect(d.withinNoise).toBe(false);
  });

  it('equal rates are same and within noise; a missing side is not comparable', () => {
    const same = rateDelta({ rate: 0.5, interval: wilsonInterval(5, 10) }, { rate: 0.5, interval: wilsonInterval(5, 10) });
    expect(same.direction).toBe('same');
    expect(same.withinNoise).toBe(true);
    const missing = rateDelta({ rate: null, interval: null }, { rate: 0.5, interval: wilsonInterval(5, 10) });
    expect(missing).toMatchObject({ direction: 'not_comparable', withinNoise: false, delta: null });
  });
});

describe('valueDelta', () => {
  it('a relative change under 5% is within noise', () => {
    const d = valueDelta(1000, 1040, false);
    expect(d.direction).toBe('worse');
    expect(d.relativeChange).toBeCloseTo(0.04);
    expect(d.withinNoise).toBe(true);
  });

  it('5% or more is outside noise; lower is better for latency and cost', () => {
    const d = valueDelta(1000, 900, false);
    expect(d.direction).toBe('better');
    expect(d.relativeChange).toBeCloseTo(-0.1);
    expect(d.withinNoise).toBe(false);
    expect(valueDelta(1000, 1050, false).withinNoise).toBe(false);
  });

  it('higher is better for recall and reliability', () => {
    expect(valueDelta(0.5, 0.8, true).direction).toBe('better');
    expect(valueDelta(0.8, 0.5, true).direction).toBe('worse');
  });

  it('from 0: no relative change, never noise unless unchanged', () => {
    expect(valueDelta(0, 0.2, true)).toMatchObject({ relativeChange: null, withinNoise: false, direction: 'better' });
    expect(valueDelta(0, 0, true)).toMatchObject({ direction: 'same', withinNoise: true });
  });

  it('null on a side is not comparable', () => {
    expect(valueDelta(null, 3, false)).toMatchObject({ direction: 'not_comparable', withinNoise: false, delta: null });
  });
});

describe('matchArms', () => {
  it('matches by ref first, then by label (case-insensitive), and lists the rest', () => {
    const current = [
      { ref: 'a1', label: 'GPT' },
      { ref: 'x9', label: 'claude ' },
      { ref: 'new', label: 'Gemini' },
    ];
    const baseline = [
      { ref: 'a2', label: 'Claude' },
      { ref: 'a1', label: 'Something else' },
      { ref: 'old', label: 'Llama' },
    ];
    const { matched, unmatched } = matchArms(current, baseline);
    expect(matched.map((m) => [m.current.ref, m.baseline.ref, m.matchedBy])).toEqual([
      ['a1', 'a1', 'ref'],
      ['x9', 'a2', 'label'],
    ]);
    expect(unmatched.current.map((a) => a.ref)).toEqual(['new']);
    expect(unmatched.baseline.map((a) => a.ref)).toEqual(['old']);
  });

  it('a baseline arm matched by ref is not matched again by label', () => {
    const { matched, unmatched } = matchArms(
      [{ ref: 'a1', label: 'X' }, { ref: 'b', label: 'X' }],
      [{ ref: 'a1', label: 'X' }],
    );
    expect(matched).toHaveLength(1);
    expect(unmatched.current.map((a) => a.ref)).toEqual(['b']);
  });
});

describe('flippedQuestions', () => {
  it('fixed and broken with a trial id on both sides; not-judged questions are skipped', () => {
    const baseTrials = armTrials('A', 'Arm A', {
      q1: ['fail', 'pass'], // mixed → all: fixed
      q2: ['pass', 'pass'], // all → mixed: broken
      q3: ['pass', 'pass'], // all → all
      q4: ['error', 'error'], // not judged in the baseline: skipped
      q5: ['fail', 'error'], // none → all: fixed (fail picked)
    });
    const curTrials = armTrials('A', 'Arm A', {
      q1: ['pass', 'pass'],
      q2: ['pass', 'error'],
      q3: ['pass', 'pass'],
      q4: ['pass', 'pass'],
      q5: ['pass', 'pass'],
    });
    const base = scorecardOf(baseTrials, [{ ref: 'A', label: 'Arm A' }]);
    const cur = scorecardOf(curTrials, [{ ref: 'A', label: 'Arm A' }]);
    const result = flippedQuestions(
      { scorecard: cur, trials: asCompareTrials(curTrials), armRef: 'A' },
      { scorecard: base, trials: asCompareTrials(baseTrials), armRef: 'A' },
    );
    expect(result.compared).toBe(4);
    expect(result.fixed.map((f) => f.questionId)).toEqual(['q1', 'q5']);
    expect(result.broken.map((f) => f.questionId)).toEqual(['q2']);

    const idOf = (list: ScorecardTrialInput[], q: string, i: number) => list.find((t) => t.questionId === q && t.trialIndex === i)!.id;
    const q1 = result.fixed[0];
    expect(q1.currentTrialId).toBe(idOf(curTrials, 'q1', 1)); // a pass
    expect(q1.baselineTrialId).toBe(idOf(baseTrials, 'q1', 1)); // the fail
    expect(q1.category).toBe('single_table');
    const q5 = result.fixed[1];
    expect(q5.baselineTrialId).toBe(idOf(baseTrials, 'q5', 1)); // fail before error
    const q2 = result.broken[0];
    expect(q2.currentTrialId).toBe(idOf(curTrials, 'q2', 2)); // the error (no fail)
    expect(q2.baselineTrialId).toBe(idOf(baseTrials, 'q2', 1)); // a pass
  });

  it('trial ids are null when no trial rows are given', () => {
    const b = armTrials('A', 'Arm A', { q1: ['fail', 'fail'] });
    const c = armTrials('A', 'Arm A', { q1: ['pass', 'pass'] });
    const r = flippedQuestions(
      { scorecard: scorecardOf(c, [{ ref: 'A', label: 'Arm A' }]), trials: [], armRef: 'A' },
      { scorecard: scorecardOf(b, [{ ref: 'A', label: 'Arm A' }]), trials: [], armRef: 'A' },
    );
    expect(r.fixed).toEqual([{ questionId: 'q1', category: 'single_table', currentTrialId: null, baselineTrialId: null }]);
  });
});

describe('diffSettingsKeys', () => {
  it('lists the dotted keys that differ, added or removed, sorted; never values', () => {
    const a = {
      dataAgent: { fastPath: { enabled: true }, grounding: { maxDatasets: 12 }, guards: { x: { enabled: false } } },
      agentConfigs: { dataAgent: { openai: { model: 'gpt-5' } } },
      benchmarks: { prices: [{ model: 'm', input: 1 }] },
    };
    const b = {
      dataAgent: { fastPath: { enabled: false }, grounding: { maxDatasets: 12 }, extra: 1 },
      agentConfigs: { dataAgent: { openai: { model: 'gpt-5' } } },
      benchmarks: { prices: [{ input: 1, model: 'm' }] }, // same object, keys reordered
    };
    expect(diffSettingsKeys(a, b)).toEqual(['dataAgent.extra', 'dataAgent.fastPath.enabled', 'dataAgent.guards.x.enabled']);
  });

  it('treats a missing snapshot as empty', () => {
    expect(diffSettingsKeys(null, { a: 1 })).toEqual(['a']);
    expect(diffSettingsKeys(undefined, undefined)).toEqual([]);
  });
});

describe('groupDeltas and compareBenchmarks', () => {
  const baseTrials = [
    ...armTrials('a1', 'GPT', { q1: ['fail', 'pass'], q2: ['pass', 'pass'] }, { durationMs: 1000, llmCalls: 4, retrievalRecall: 0.5 }),
    ...armTrials('a2', 'Claude', { q1: ['pass', 'pass'], q2: ['pass', 'pass'] }),
    ...armTrials('gone', 'Old arm', { q1: ['pass', 'pass'] }),
  ];
  const curTrials = [
    ...armTrials('a1', 'GPT', { q1: ['pass', 'pass'], q2: ['pass', 'pass'] }, { durationMs: 2000, llmCalls: 4, retrievalRecall: 1 }),
    ...armTrials('b2', 'claude', { q1: ['pass', 'fail'], q2: ['pass', 'pass'] }),
    ...armTrials('new', 'New arm', { q1: ['pass', 'pass'] }),
  ];
  const base = scorecardOf(baseTrials, [
    { ref: 'a1', label: 'GPT' },
    { ref: 'a2', label: 'Claude' },
    { ref: 'gone', label: 'Old arm' },
  ]);
  const cur = scorecardOf(curTrials, [
    { ref: 'a1', label: 'GPT' },
    { ref: 'b2', label: 'claude' },
    { ref: 'new', label: 'New arm' },
  ]);

  it('deltas for every metric of a group', () => {
    const d = groupDeltas(
      base.arms.find((a) => a.ref === 'a1')!,
      cur.arms.find((a) => a.ref === 'a1')!,
    );
    expect(Object.keys(d)).toEqual([
      'accuracy',
      'allTrialsPass',
      'reliabilityScore',
      'costPerCorrectUsd',
      'latencyMedianMs',
      'medianLlmCalls',
      'contextPackRecall',
    ]);
    expect(d.accuracy).toMatchObject({ baseline: 0.75, current: 1, direction: 'better', withinNoise: true });
    expect(d.allTrialsPass).toMatchObject({ baseline: 0.5, current: 1, direction: 'better', withinNoise: true });
    expect(d.latencyMedianMs).toMatchObject({ baseline: 1000, current: 2000, direction: 'worse', withinNoise: false });
    expect(d.medianLlmCalls).toMatchObject({ direction: 'same', withinNoise: true });
    expect(d.contextPackRecall).toMatchObject({ baseline: 0.5, current: 1, direction: 'better', withinNoise: false });
    // cost: 0.04 / 3 passes vs 0.04 / 4 passes
    expect(d.costPerCorrectUsd.direction).toBe('better');
    expect(d.costPerCorrectUsd.atLeast).toEqual({ baseline: false, current: false });
    expect(d.reliabilityScore).toMatchObject({ baseline: 0.5, current: 1, direction: 'better' });
  });

  it('compares matched arms, lists unmatched ones, and reports commit, semantics and settings', () => {
    const result = compareBenchmarks({
      current: {
        benchmark: info({ commit: 'def', semanticsState: 'modified', semanticsFingerprint: 'sha256:2', settingsSnapshot: { dataAgent: { a: 2 } } }),
        scorecard: cur,
        trials: asCompareTrials(curTrials),
      },
      baseline: {
        benchmark: info({ id: 'b-base', name: 'Base', settingsSnapshot: { dataAgent: { a: 1 } } }),
        scorecard: base,
        trials: asCompareTrials(baseTrials),
      },
    });
    expect(result.format).toBe(COMPARE_FORMAT);
    expect(result.current).toMatchObject({ id: 'b-current', commit: 'def', semanticsState: 'modified', headlineWithheld: false });
    expect(result.current).not.toHaveProperty('settingsSnapshot');
    expect(result.baseline).toMatchObject({ id: 'b-base', commit: 'abc', semanticsState: 'factory' });
    expect(result.sameCommit).toBe(false);
    expect(result.sameSemantics).toBe(false);
    expect(result.settingsDifferences).toEqual(['dataAgent.a']);

    expect(result.arms.map((a) => [a.current.ref, a.baseline.ref, a.matchedBy])).toEqual([
      ['a1', 'a1', 'ref'],
      ['b2', 'a2', 'label'],
    ]);
    expect(result.unmatchedArms.current.map((a) => a.ref)).toEqual(['new']);
    expect(result.unmatchedArms.baseline.map((a) => a.ref)).toEqual(['gone']);

    const a1 = result.arms[0];
    expect(a1.comparedQuestions).toBe(2);
    expect(a1.flipped.fixed.map((f) => f.questionId)).toEqual(['q1']);
    expect(a1.flipped.broken).toEqual([]);
    expect(a1.categories).toHaveLength(1);
    expect(a1.categories[0]).toMatchObject({ category: 'single_table', inCurrent: true, inBaseline: true });
    expect(a1.categories[0].deltas.accuracy.direction).toBe('better');

    const claude = result.arms[1];
    expect(claude.flipped.broken.map((f) => f.questionId)).toEqual(['q1']);
    expect(claude.deltas.accuracy.direction).toBe('worse');
  });

  it('same commit and semantics are true; missing ones are null', () => {
    const side = { scorecard: cur, trials: [] };
    const same = compareBenchmarks({ current: { ...side, benchmark: info() }, baseline: { ...side, benchmark: info({ id: 'x' }) } });
    expect(same.sameCommit).toBe(true);
    expect(same.sameSemantics).toBe(true);
    expect(same.settingsDifferences).toEqual([]);
    const missing = compareBenchmarks({
      current: { ...side, benchmark: info({ commit: null, semanticsFingerprint: null }) },
      baseline: { ...side, benchmark: info({ id: 'x' }) },
    });
    expect(missing.sameCommit).toBeNull();
    expect(missing.sameSemantics).toBeNull();
  });

  it('a category on one side only is listed with not-comparable deltas', () => {
    const b = armTrials('A', 'A', { q1: ['pass', 'pass'] });
    const c = [...armTrials('A', 'A', { q1: ['pass', 'pass'] }), ...armTrials('A', 'A', { q9: ['pass', 'pass'] }, { category: 'join_2' })];
    const result = compareBenchmarks({
      current: { benchmark: info(), scorecard: scorecardOf(c, [{ ref: 'A', label: 'A' }]), trials: [] },
      baseline: { benchmark: info({ id: 'x' }), scorecard: scorecardOf(b, [{ ref: 'A', label: 'A' }]), trials: [] },
    });
    const join = result.arms[0].categories.find((x) => x.category === 'join_2')!;
    expect(join).toMatchObject({ inCurrent: true, inBaseline: false });
    expect(join.deltas.accuracy.direction).toBe('not_comparable');
  });
});
