import {
  SCORECARD_FORMAT,
  SCORECARD_VERSION,
  ScorecardTrialInput,
  computeGroupMetrics,
  computeHealth,
  computeScorecard,
  intervalsOverlap,
  isScorecardCurrent,
  median,
  percentile,
  reliabilityPoints,
  scorecardSchema,
  wilsonInterval,
} from '../index';

let seq = 0;
function trial(over: Partial<ScorecardTrialInput> = {}): ScorecardTrialInput {
  seq += 1;
  const verdict = over.verdict === undefined ? 'pass' : over.verdict;
  return {
    id: `t${seq}`,
    questionId: 'q1',
    category: 'single_table',
    armRef: 'A',
    armLabel: 'Ontology · model-a',
    armMode: 'ontology',
    trialIndex: 0,
    status: verdict === null ? 'queued' : 'completed',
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

/** n trials of one arm, `passes` of them passing, each on its own question. */
function armTrials(armRef: string, passes: number, n: number, over: Partial<ScorecardTrialInput> = {}): ScorecardTrialInput[] {
  return Array.from({ length: n }, (_, i) =>
    trial({ armRef, armLabel: armRef, questionId: `q${i}`, verdict: i < passes ? 'pass' : 'fail', ...over }),
  );
}

describe('wilsonInterval', () => {
  // z = 1.959963984540054, z^2 = 3.841458820694124
  it('0 of 10 runs from 0 to z^2/(n+z^2)', () => {
    const i = wilsonInterval(0, 10)!;
    expect(i.low).toBe(0);
    expect(i.high).toBeCloseTo(3.841458820694124 / 13.841458820694124, 10); // 0.277533
    expect(i.high).toBeCloseTo(0.2775, 4);
  });

  it('10 of 10 runs from n/(n+z^2) to 1', () => {
    const i = wilsonInterval(10, 10)!;
    expect(i.high).toBe(1);
    expect(i.low).toBeCloseTo(10 / 13.841458820694124, 10); // 0.722467
    expect(i.low).toBeCloseTo(0.7225, 4);
  });

  it('8 of 10 matches the hand computation 0.4902 to 0.9433', () => {
    // center = (0.8 + 0.192073) / 1.384146 = 0.716741
    // half   = 1.959964 * sqrt(0.016 + 0.009604) / 1.384146 = 0.226575
    const i = wilsonInterval(8, 10)!;
    expect(i.low).toBeCloseTo(0.4902, 4);
    expect(i.high).toBeCloseTo(0.9433, 4);
  });

  it('is null with no judged trial and rejects impossible counts', () => {
    expect(wilsonInterval(0, 0)).toBeNull();
    expect(() => wilsonInterval(3, 2)).toThrow(RangeError);
  });
});

describe('intervalsOverlap', () => {
  it('overlaps, touches and separates', () => {
    expect(intervalsOverlap({ low: 0.1, high: 0.5 }, { low: 0.4, high: 0.9 })).toBe(true);
    expect(intervalsOverlap({ low: 0.1, high: 0.5 }, { low: 0.5, high: 0.9 })).toBe(true);
    expect(intervalsOverlap({ low: 0.1, high: 0.4 }, { low: 0.5, high: 0.9 })).toBe(false);
    expect(intervalsOverlap(null, { low: 0, high: 1 })).toBe(false);
  });
});

describe('median and percentile', () => {
  it('interpolates linearly', () => {
    const v = [5000, 1000, 3000, 2000, 4000];
    expect(median(v)).toBe(3000);
    expect(percentile(v, 0.9)).toBeCloseTo(4600, 9); // pos 3.6 -> 4000 + 0.6 * 1000
    expect(median([1, 2])).toBe(1.5);
    expect(median([])).toBeNull();
  });
});

describe('accuracy denominators', () => {
  it('counts only pass and fail; error and skipped count for cost', () => {
    const rows = [
      trial({ verdict: 'pass', costUsd: 0.02 }),
      trial({ verdict: 'fail', costUsd: 0.02 }),
      trial({ verdict: 'error', costUsd: 0.01 }),
      trial({ verdict: 'skipped', costUsd: null, costKnown: null }),
    ];
    const m = computeGroupMetrics(rows);
    expect(m.accuracy).toMatchObject({ passes: 1, fails: 1, judged: 2, rate: 0.5 });
    expect(m.cost.totalUsd).toBeCloseTo(0.05, 12);
    expect(m.cost.perCorrectUsd).toBeCloseTo(0.05, 12);
    expect(m.cost.atLeast).toBe(false);
    expect(m.errors).toBe(1);
    expect(m.skipped).toBe(1);
  });
});

describe('all trials pass', () => {
  it('needs all k trials judged and passed', () => {
    const rows = [
      // q1: 3 of 3 pass
      ...[0, 1, 2].map((i) => trial({ questionId: 'q1', trialIndex: i })),
      // q2: one fail
      trial({ questionId: 'q2', trialIndex: 0 }),
      trial({ questionId: 'q2', trialIndex: 1 }),
      trial({ questionId: 'q2', trialIndex: 2, verdict: 'fail' }),
      // q3: one error, not judged
      trial({ questionId: 'q3', trialIndex: 0 }),
      trial({ questionId: 'q3', trialIndex: 1 }),
      trial({ questionId: 'q3', trialIndex: 2, verdict: 'error' }),
      // q4: live, only 2 of 3 trials so far
      trial({ questionId: 'q4', trialIndex: 0 }),
      trial({ questionId: 'q4', trialIndex: 1 }),
    ];
    const m = computeGroupMetrics(rows, 3);
    expect(m.allTrialsPass).toEqual({ questions: 1, of: 4, share: 0.25 });
  });
});

describe('reliability score', () => {
  it('scores +1, 0 and -1 per the definition', () => {
    expect(reliabilityPoints({ verdict: 'pass', outcome: 'answer', expectedOutcome: 'answer' })).toBe(1);
    expect(reliabilityPoints({ verdict: 'fail', outcome: 'cannot_answer', expectedOutcome: 'answer' })).toBe(0);
    expect(reliabilityPoints({ verdict: 'fail', outcome: 'clarification', expectedOutcome: 'information' })).toBe(0);
    expect(reliabilityPoints({ verdict: 'fail', outcome: 'answer', expectedOutcome: 'answer' })).toBe(-1);
    expect(reliabilityPoints({ verdict: 'fail', outcome: 'answer', expectedOutcome: 'cannot_answer' })).toBe(-1);
    expect(reliabilityPoints({ verdict: 'error', outcome: null, expectedOutcome: 'answer' })).toBeNull();
  });

  it('is the mean over judged trials only', () => {
    const rows = [
      trial({ verdict: 'pass' }), // +1
      trial({ verdict: 'fail', outcome: 'cannot_answer' }), // 0
      trial({ verdict: 'fail', outcome: 'answer' }), // -1
      trial({ verdict: 'fail', outcome: 'answer', expectedOutcome: 'cannot_answer' }), // -1
      trial({ verdict: 'error', outcome: null }), // ignored
    ];
    expect(computeGroupMetrics(rows).reliabilityScore).toBeCloseTo(-0.25, 12); // (1 + 0 - 1 - 1) / 4
  });
});

describe('cost with unknown prices', () => {
  it('flags "at least" when a price was unknown', () => {
    const rows = [
      trial({ verdict: 'pass', costUsd: 0.01, costKnown: true }),
      trial({ verdict: 'pass', costUsd: 0.02, costKnown: false }),
      trial({ verdict: 'fail', costUsd: 0.03, costKnown: true }),
    ];
    const m = computeGroupMetrics(rows);
    expect(m.cost.totalUsd).toBeCloseTo(0.06, 12);
    expect(m.cost.medianPerTrialUsd).toBeCloseTo(0.02, 12);
    expect(m.cost.perCorrectUsd).toBeCloseTo(0.03, 12); // 0.06 / 2
    expect(m.cost.atLeast).toBe(true);
  });

  it('flags "at least" when a trial that ran has no cost, not for a skipped one', () => {
    expect(computeGroupMetrics([trial({ verdict: 'error', costUsd: null, costKnown: null })]).cost.atLeast).toBe(true);
    const skipped = computeGroupMetrics([trial(), trial({ verdict: 'skipped', costUsd: null, costKnown: null })]);
    expect(skipped.cost.atLeast).toBe(false);
  });

  it('is unknown, never 0, when no trial that ran has a known cost, also as stored before #1395 (#1395)', () => {
    const unknown = { totalUsd: null, medianPerTrialUsd: null, perCorrectUsd: null, atLeast: true };
    expect(computeGroupMetrics([trial({ costUsd: null, costKnown: false })]).cost).toEqual(unknown);
    expect(computeGroupMetrics([trial({ costUsd: 0, costKnown: false })]).cost).toEqual(unknown);
    // A price of 0 is a price, and nothing that ran cost nothing
    expect(computeGroupMetrics([trial({ costUsd: 0, costKnown: true })]).cost).toMatchObject({ totalUsd: 0, perCorrectUsd: 0, atLeast: false });
    expect(computeGroupMetrics([]).cost).toMatchObject({ totalUsd: 0, atLeast: false });
  });

  it('never ranks an arm of unknown cost as the cheapest (#1395)', () => {
    const { arms } = computeScorecard({
      trials: [...armTrials('X', 8, 10, { costUsd: null, costKnown: false }), ...armTrials('Y', 8, 10, { costUsd: 0.02 })],
      healthMaxErrorRate: 0.05,
    });
    expect(arms.map((a) => [a.ref, a.ranking.cheapestPerCorrect])).toEqual([['Y', true], ['X', false]]);
  });

  it('has no cost per correct answer without a pass', () => {
    expect(computeGroupMetrics([trial({ verdict: 'fail' })]).cost.perCorrectUsd).toBeNull();
  });
});

describe('latency, calls, recall, guards, reasons', () => {
  it('summarises judged trials', () => {
    const rows = [1000, 2000, 3000, 4000, 5000].map((d, i) =>
      trial({
        durationMs: d,
        timeToFirstTextMs: d / 2,
        llmCalls: i + 1,
        retrievalRecall: i === 0 ? 0.5 : 1,
        verdict: i < 3 ? 'pass' : 'fail',
        failureReason: i === 3 ? 'wrong_outcome' : i === 4 ? 'wrong_result' : null,
        guards: { emptyResultProbe: { fired: i % 2 === 0 }, conceptCoverage: { fired: false } },
      }),
    );
    rows.push(trial({ verdict: 'error', durationMs: 999999, failureReason: 'timeout' }));
    const m = computeGroupMetrics(rows);
    expect(m.latency).toEqual({ medianMs: 3000, p90Ms: 4600, medianTimeToFirstTextMs: 1500 });
    expect(m.medianLlmCalls).toBe(3);
    expect(m.meanRetrievalRecall).toBeCloseTo(0.9, 12);
    // emptyResultProbe fired on trials 0, 2 (pass) and 4 (fail)
    expect(m.guards).toEqual([
      { name: 'conceptCoverage', recorded: 5, fired: 0, firedAndPassed: 0 },
      { name: 'emptyResultProbe', recorded: 5, fired: 3, firedAndPassed: 2 },
    ]);
    expect(m.failureReasons).toEqual([
      { reason: 'wrong_outcome', count: 1 },
      { reason: 'wrong_result', count: 1 },
    ]);
    expect(m.errorReasons).toEqual([{ reason: 'timeout', count: 1 }]);
  });

  it('sorts failure reasons by count', () => {
    const rows = [
      trial({ verdict: 'fail', failureReason: 'wrong_outcome' }),
      trial({ verdict: 'fail', failureReason: 'wrong_result' }),
      trial({ verdict: 'fail', failureReason: 'wrong_result' }),
    ];
    expect(computeGroupMetrics(rows).failureReasons[0]).toEqual({ reason: 'wrong_result', count: 2 });
  });

  it('has no recall for a schema_only arm that records none', () => {
    expect(computeGroupMetrics([trial({ retrievalRecall: null })]).meanRetrievalRecall).toBeNull();
  });
});

describe('ranking', () => {
  it('ties arms whose interval overlaps the leader and marks provisional scores', () => {
    // A 9/10: 0.5958-0.9821, B 8/10: 0.4902-0.9433, C 1/10: 0.0179-0.4042
    const sc = computeScorecard({
      trials: [...armTrials('C', 1, 10, { armMode: 'schema_only' }), ...armTrials('B', 8, 10), ...armTrials('A', 9, 10)],
      healthMaxErrorRate: 0.05,
    });
    expect(sc.arms.map((a) => a.ref)).toEqual(['A', 'B', 'C']);
    const [a, b, c] = sc.arms;
    expect(a.accuracy.interval!.low).toBeCloseTo(0.5958, 4);
    expect(c.accuracy.interval!.high).toBeCloseTo(0.4042, 4);
    expect(a.ranking).toMatchObject({ rank: 1, leader: true, tied: true, provisional: true });
    expect(b.ranking).toMatchObject({ rank: 2, leader: false, tied: true });
    expect(c.ranking).toMatchObject({ rank: 3, tied: false });
    expect(c.control).toBe(true);
  });

  it('breaks equal accuracy by cost per correct answer', () => {
    const sc = computeScorecard({
      trials: [...armTrials('X', 8, 10, { costUsd: 0.05 }), ...armTrials('Y', 8, 10, { costUsd: 0.02 })],
      healthMaxErrorRate: 0.05,
    });
    expect(sc.arms.map((a) => a.ref)).toEqual(['Y', 'X']);
    expect(sc.arms[0].cost.perCorrectUsd).toBeCloseTo(0.025, 12); // 0.2 / 8
    expect(sc.arms[0].ranking.cheapestPerCorrect).toBe(true);
    expect(sc.arms[1].ranking.cheapestPerCorrect).toBe(false);
  });

  it('is not provisional from 30 judged trials, and the leader alone is not tied', () => {
    const sc = computeScorecard({
      trials: [...armTrials('A', 30, 30), ...armTrials('B', 0, 30)],
      healthMaxErrorRate: 0.05,
    });
    expect(sc.arms[0].ranking).toMatchObject({ provisional: false, tied: false });
    expect(sc.arms[1].ranking).toMatchObject({ provisional: false, tied: false });
  });
});

describe('health gate', () => {
  it('passes at exactly the limit (1 of 20 = 5%)', () => {
    const rows = [...armTrials('A', 19, 19), trial({ verdict: 'error' }), trial({ verdict: 'skipped' })];
    const h = computeHealth(rows, 0.05);
    expect(h).toMatchObject({ executedTrials: 20, errorTrials: 1, errorRate: 0.05, headlineWithheld: false, reason: null });
  });

  it('withholds the headline above the limit, with the reason', () => {
    const rows = [...armTrials('A', 19, 19), trial({ verdict: 'error' }), trial({ verdict: 'error' })];
    const sc = computeScorecard({ trials: rows, healthMaxErrorRate: 0.05 });
    expect(sc.health.headlineWithheld).toBe(true);
    expect(sc.health.errorRate).toBeCloseTo(2 / 21, 12);
    expect(sc.health.reason).toBe('2 of 21 trials (9.5%) ended in an error; the limit is 5%.');
  });

  it('is healthy with nothing run yet', () => {
    expect(computeHealth([trial({ verdict: null })], 0.05)).toMatchObject({ errorRate: null, headlineWithheld: false });
  });
});

describe('computeScorecard', () => {
  const now = new Date('2026-12-21T10:00:00.000Z');
  const rows: ScorecardTrialInput[] = [
    // q1 single_table: A all, B none
    ...[0, 1].map((i) => trial({ id: `a-q1-${i}`, questionId: 'q1', trialIndex: i })),
    ...[0, 1].map((i) =>
      trial({ id: `b-q1-${i}`, questionId: 'q1', trialIndex: i, armRef: 'B', armLabel: 'Control', armMode: 'schema_only', verdict: 'fail', failureReason: 'wrong_outcome' }),
    ),
    // q2 join_2: A mixed, B not judged (error + queued)
    trial({ id: 'a-q2-0', questionId: 'q2', category: 'join_2', trialIndex: 0 }),
    trial({ id: 'a-q2-1', questionId: 'q2', category: 'join_2', trialIndex: 1, verdict: 'fail', failureReason: 'wrong_result' }),
    trial({ id: 'b-q2-0', questionId: 'q2', category: 'join_2', armRef: 'B', armLabel: 'Control', armMode: 'schema_only', trialIndex: 0, verdict: 'error', failureReason: 'timeout' }),
    trial({ id: 'b-q2-1', questionId: 'q2', category: 'join_2', armRef: 'B', armLabel: 'Control', armMode: 'schema_only', trialIndex: 1, verdict: null }),
  ];
  const sc = computeScorecard({
    trials: rows,
    arms: [
      { ref: 'A', label: 'Ontology', mode: 'ontology' },
      { ref: 'B', label: 'Control', mode: 'schema_only' },
    ],
    healthMaxErrorRate: 0.05,
    trialsPerQuestion: 2,
    now,
  });

  it('carries format and version and validates', () => {
    expect(sc.format).toBe(SCORECARD_FORMAT);
    expect(sc.version).toBe(SCORECARD_VERSION);
    expect(sc.computedAt).toBe('2026-12-21T10:00:00.000Z');
    expect(scorecardSchema.safeParse(sc).success).toBe(true);
    expect(sc.ontologyLift).toBeNull();
  });

  it('counts progress', () => {
    expect(sc.progress).toEqual({
      total: 8,
      byStatus: { completed: 7, queued: 1 },
      byVerdict: { pass: 3, fail: 3, error: 1, skipped: 0, none: 1 },
      judged: 6,
    });
  });

  it('builds per-category metrics', () => {
    const a = sc.arms.find((x) => x.ref === 'A')!;
    expect(sc.categories).toEqual(['single_table', 'join_2']);
    expect(a.categories.map((c) => [c.category, c.accuracy.rate])).toEqual([
      ['single_table', 1],
      ['join_2', 0.5],
    ]);
    const b = sc.arms.find((x) => x.ref === 'B')!;
    expect(b.categories.find((c) => c.category === 'join_2')!.accuracy).toMatchObject({ judged: 0, rate: null, interval: null });
  });

  it('builds the question x arm matrix', () => {
    expect(sc.matrix).toEqual([
      {
        questionId: 'q1',
        category: 'single_table',
        cells: [
          { armRef: 'A', state: 'all', passes: 2, judged: 2, trials: 2 },
          { armRef: 'B', state: 'none', passes: 0, judged: 2, trials: 2 },
        ],
      },
      {
        questionId: 'q2',
        category: 'join_2',
        cells: [
          { armRef: 'A', state: 'mixed', passes: 1, judged: 2, trials: 2 },
          { armRef: 'B', state: 'not_judged', passes: 0, judged: 0, trials: 2 },
        ],
      },
    ]);
  });

  it('lists questions that did not always pass, fewest passes first, with the most common reason', () => {
    expect(sc.notAlwaysPassed.map((q) => [q.questionId, q.mostCommonReason, q.sampleTrialId])).toEqual([
      ['q2', 'wrong_result', 'a-q2-1'],
      ['q1', 'wrong_outcome', 'b-q1-0'],
    ]);
  });

  it('isScorecardCurrent accepts this version and rejects others', () => {
    expect(isScorecardCurrent(JSON.parse(JSON.stringify(sc)))).toBe(true);
    expect(isScorecardCurrent({ ...sc, version: 0 })).toBe(false);
    expect(isScorecardCurrent({ ...sc, format: 'other' })).toBe(false);
    expect(isScorecardCurrent(null)).toBe(false);
    expect(isScorecardCurrent({ format: SCORECARD_FORMAT, version: SCORECARD_VERSION })).toBe(false);
  });

  it('handles no trials at all', () => {
    const empty = computeScorecard({ trials: [], healthMaxErrorRate: 0.05, now });
    expect(empty.arms).toEqual([]);
    expect(empty.matrix).toEqual([]);
    expect(empty.health.headlineWithheld).toBe(false);
  });
});

describe('property: adding only error trials never changes accuracy', () => {
  // mulberry32: small seeded PRNG, no dependency.
  function prng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = <T,>(rand: () => number, xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const ARMS = ['A', 'B', 'C'];
  const CATS = ['single_table', 'join_2', 'metric', 'time'];
  const VERDICTS = ['pass', 'fail', 'skipped', null] as const;

  function accuracyView(sc: ReturnType<typeof computeScorecard>) {
    const out: Record<string, unknown> = {};
    for (const arm of sc.arms) {
      out[arm.ref] = arm.accuracy;
      for (const c of arm.categories) out[`${arm.ref}/${c.category}`] = c.accuracy;
    }
    return out;
  }

  it('holds for 200 random trial sets', () => {
    const rand = prng(20261221);
    for (let run = 0; run < 200; run += 1) {
      const n = 1 + Math.floor(rand() * 60);
      const base: ScorecardTrialInput[] = Array.from({ length: n }, (_, i) => {
        const armRef = pick(rand, ARMS);
        return trial({
          questionId: `q${Math.floor(rand() * 15)}`,
          category: pick(rand, CATS),
          armRef,
          armLabel: armRef,
          trialIndex: i,
          verdict: pick(rand, VERDICTS),
          costUsd: rand() < 0.2 ? null : rand() / 10,
        });
      });
      const errors: ScorecardTrialInput[] = Array.from({ length: 1 + Math.floor(rand() * 20) }, (_, i) => {
        const armRef = pick(rand, ARMS);
        return trial({
          questionId: `q${Math.floor(rand() * 20)}`,
          category: pick(rand, CATS),
          armRef,
          armLabel: armRef,
          trialIndex: 1000 + i,
          verdict: 'error',
        });
      });
      const before = accuracyView(computeScorecard({ trials: base, healthMaxErrorRate: 0.05 }));
      const after = accuracyView(computeScorecard({ trials: [...base, ...errors], healthMaxErrorRate: 0.05 }));
      for (const [key, acc] of Object.entries(before)) {
        expect(after[key]).toEqual(acc);
      }
      // Groups that only gained error trials have no accuracy at all.
      for (const [key, acc] of Object.entries(after)) {
        if (!(key in before)) expect(acc).toMatchObject({ judged: 0, rate: null, interval: null });
      }
    }
  });
});

describe('purity', () => {
  it('imports no Nest or Prisma module', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path') as typeof import('path');
    const dir = path.join(__dirname, '..');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(src).not.toMatch(/from '@nestjs\/|from '@prisma\/|prisma\.service/);
    }
  });
});

describe('ontology lift (BM.18)', () => {
  const C = { ref: 'C', label: 'Control · m1', mode: 'schema_only' as const, provider: 'openai', model: 'm1' };
  const O = { ref: 'O', label: 'Ontology · m1', mode: 'ontology' as const, provider: 'openai', model: 'm1' };
  const ctl = (questionId: string, verdict: ScorecardTrialInput['verdict'], trialIndex = 0) =>
    trial({ questionId, armRef: 'C', armLabel: C.label, armMode: 'schema_only', verdict, trialIndex });
  const ont = (questionId: string, verdict: ScorecardTrialInput['verdict'], trialIndex = 0) =>
    trial({ questionId, armRef: 'O', armLabel: O.label, armMode: 'ontology', verdict, trialIndex });

  it('pairs a control and an ontology arm on the same provider and model: points, fixed and broken', () => {
    // Control: q1 pass, q2 fail, q3 fail, q4 pass  -> 2/4 = 50%
    // Ontology: q1 pass, q2 pass, q3 pass, q4 fail -> 3/4 = 75%
    const rows = [
      ctl('q1', 'pass'), ctl('q2', 'fail'), ctl('q3', 'fail'), ctl('q4', 'pass'),
      ont('q1', 'pass'), ont('q2', 'pass'), ont('q3', 'pass'), ont('q4', 'fail'),
    ];
    const sc = computeScorecard({ trials: rows, arms: [O, C], healthMaxErrorRate: 0.05 });
    expect(sc.ontologyLift).toEqual([
      { controlArmRef: 'C', ontologyArmRef: 'O', accuracyDeltaPoints: 25, fixedQuestionIds: ['q2', 'q3'], brokenQuestionIds: ['q4'] },
    ]);
    expect(sc.arms.find((a) => a.ref === 'C')?.control).toBe(true);
    expect(scorecardSchema.safeParse(sc).success).toBe(true);
  });

  it('decides a question by majority of judged trials and skips questions not judged in both arms', () => {
    const rows = [
      // q1: control 1 of 3 (fails), ontology 2 of 3 (passes) -> fixed
      ctl('q1', 'pass', 0), ctl('q1', 'fail', 1), ctl('q1', 'fail', 2),
      ont('q1', 'pass', 0), ont('q1', 'pass', 1), ont('q1', 'fail', 2),
      // q2: control errors only (not judged) -> not compared
      ctl('q2', 'error'), ont('q2', 'pass'),
      // q3: 1 of 2 is not a majority in either arm -> neither fixed nor broken
      ctl('q3', 'pass', 0), ctl('q3', 'fail', 1), ont('q3', 'fail', 0), ont('q3', 'pass', 1),
    ];
    const [lift] = computeScorecard({ trials: rows, arms: [C, O], healthMaxErrorRate: 1 }).ontologyLift!;
    expect(lift.fixedQuestionIds).toEqual(['q1']);
    expect(lift.brokenQuestionIds).toEqual([]);
    // Control 2/5 = 40%, ontology 4/6 = 66.67%: +26.67 points
    expect(lift.accuracyDeltaPoints).toBeCloseTo(26.67, 2);
  });

  it('is null ("Not measured") without a pair: different model, provider, or no control arm', () => {
    const rows = [ctl('q1', 'fail'), ont('q1', 'pass')];
    const lift = (arms: any[]) => computeScorecard({ trials: rows, arms, healthMaxErrorRate: 0.05 }).ontologyLift;
    expect(lift([C, { ...O, model: 'm2' }])).toBeNull();
    expect(lift([C, { ...O, provider: 'anthropic' }])).toBeNull();
    expect(lift([{ ...C, mode: 'ontology' }, O])).toBeNull();
    // Arms without provider and model cannot be paired.
    expect(lift([{ ref: 'C', label: 'C', mode: 'schema_only' }, { ref: 'O', label: 'O', mode: 'ontology' }])).toBeNull();
    // Both on the provider's default model pair.
    expect(lift([{ ...C, model: undefined }, { ...O, model: null }])).toHaveLength(1);
  });

  it('gives one entry per twin and a null delta when an arm has no judged trial', () => {
    const O2 = { ...O, ref: 'O2', label: 'Ontology 2 · m1' };
    const rows = [ctl('q1', 'error'), ont('q1', 'pass')];
    const lifts = computeScorecard({ trials: rows, arms: [C, O, O2], healthMaxErrorRate: 1 }).ontologyLift!;
    expect(lifts.map((l) => [l.controlArmRef, l.ontologyArmRef])).toEqual([['C', 'O'], ['C', 'O2']]);
    expect(lifts[0].accuracyDeltaPoints).toBeNull();
    expect(lifts[1].accuracyDeltaPoints).toBeNull();
  });
});

describe('research figures (DA4.17)', () => {
  it('has no research block without research trials', () => {
    expect(computeGroupMetrics([trial(), trial()]).research).toBeUndefined();
  });

  it('reports trials, median sub-questions and queries, and stop reasons of judged research trials', () => {
    const m = computeGroupMetrics([
      trial({ research: { subQuestions: 3, queries: 5, stoppedBy: 'done' } }),
      trial({ verdict: 'fail', research: { subQuestions: 5, queries: 9, stoppedBy: 'budget' } }),
      trial({ research: { subQuestions: 4, queries: 6, stoppedBy: 'done' } }),
      trial({ verdict: 'error', research: { subQuestions: 9, queries: 20, stoppedBy: 'time' } }),
      trial(),
    ]);
    expect(m.research).toEqual({
      trials: 3,
      medianSubQuestions: 4,
      medianQueries: 6,
      stoppedBy: [
        { reason: 'done', count: 2 },
        { reason: 'budget', count: 1 },
      ],
    });
  });

  it('keeps the scorecard valid with research figures', () => {
    const card = computeScorecard({
      trials: [trial({ category: 'research', research: { subQuestions: 2, queries: 3, stoppedBy: null } })],
      healthMaxErrorRate: 0.05,
    });
    expect(scorecardSchema.safeParse(card).success).toBe(true);
    expect(card.arms[0].categories[0].research?.stoppedBy).toEqual([{ reason: 'unknown', count: 1 }]);
  });
});
