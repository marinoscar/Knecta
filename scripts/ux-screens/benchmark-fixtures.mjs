// Fixtures of the Benchmarks screens (epic #237, issue #261) for web.mjs.
//
// Sample numbers only: no figure here claims a real run. The questions are the
// built-in suite's own (apps/api/src/benchmarks/packs/knecta-fixture/questions.yaml),
// so ids, categories and texts match what an installed suite shows; the
// outcomes come from a seeded generator, and every figure of a scorecard is
// computed from those sample trials so the page is consistent with itself.
// Shapes follow apps/web/src/types/benchmarks.ts, benchmark-scorecard.ts and
// benchmark-public-packs.ts.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

/** The suite's questions, in pack order. */
function loadQuestions(root) {
  const yaml = require('js-yaml');
  const file = join(root, 'apps/api/src/benchmarks/packs/knecta-fixture/questions.yaml');
  const doc = yaml.load(readFileSync(file, 'utf8'));
  return doc.questions.map((q) => ({
    id: q.id,
    question: q.question,
    category: q.category,
    referenceSql: q.referenceSql ? q.referenceSql.trim() : null,
    expect: q.expect ?? null,
    followUpOf: q.followUpOf ?? null,
    orderMatters: !!q.orderMatters,
    tolerance: q.tolerance ?? null,
  }));
}

/**
 * Version and counts of a built-in pack, read from its manifest
 * (apps/api/src/benchmarks/packs/<key>/pack.ts), so the screens show the suite
 * as it ships and a new suite version needs no edit here.
 */
export function packFacts(root, key) {
  const text = readFileSync(join(root, 'apps/api/src/benchmarks/packs', key, 'pack.ts'), 'utf8');
  const version = Number(/^  version: (\d+),$/m.exec(text)?.[1]);
  const block = /^  counts: \{([^}]*)\}/m.exec(text)?.[1] ?? '';
  const counts = Object.fromEntries([...block.matchAll(/(\w+): (\d+)/g)].map(([, name, n]) => [name, Number(n)]));
  if (!version || !counts.questions || !counts.datasets) throw new Error(`could not read the manifest of pack ${key}`);
  return { version, counts };
}

/** Deterministic pseudo-random numbers (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit hash of a string (FNV-1a). */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const round = (n, d = 4) => (n === null || n === undefined ? null : Math.round(n * 10 ** d) / 10 ** d);
const median = (xs) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (xs, q) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/** Wilson 95% interval of a share. */
function wilson(passes, n) {
  if (n === 0) return null;
  const z = 1.96;
  const p = passes / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: round(Math.max(0, center - half)), high: round(Math.min(1, center + half)) };
}

const counted = (xs) =>
  Object.entries(xs.reduce((acc, x) => ((acc[x] = (acc[x] ?? 0) + 1), acc), {}))
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);

export function benchmarkFixtures({ root, ago, now }) {
  const QUESTIONS = loadQuestions(root);
  const CATEGORIES = [...new Set(QUESTIONS.map((q) => q.category))];
  const CATEGORY_COUNTS = Object.fromEntries(CATEGORIES.map((c) => [c, QUESTIONS.filter((q) => q.category === c).length]));
  const K = 3;
  // What the packs ship: version and counts of each built-in suite.
  const FIXTURE = packFacts(root, 'knecta-fixture');
  const SCALE = packFacts(root, 'knecta-scale');
  if (FIXTURE.counts.questions !== QUESTIONS.length) throw new Error('knecta-fixture: the manifest and questions.yaml disagree on the number of questions');
  const FIXTURE_VERSION = String(FIXTURE.version);

  // ─── Sample trials of a benchmark ──────────────────────────────────────────
  /**
   * One benchmark's trials. `arms[i].rates[category]` is the chance a trial
   * passes; `force` pins a question's passes on an arm; `errors` turns the
   * listed trials into infrastructure errors.
   */
  function simulate(benchmarkId, arms, seed, { force = {}, errors = [] } = {}) {
    const rand = rng(seed);
    const trials = [];
    let slot = 0;
    const startedAt = new Date(now - 140 * 60_000).getTime();
    for (const q of QUESTIONS) {
      for (const arm of arms) {
        const base = arm.rates[q.category] ?? arm.rates.default;
        // A question is as hard in every benchmark (its draw depends on the question and mode only):
        // mostly solved, flaky near the arm's rate, or mostly missed. A stronger arm solves what a weaker one does.
        // Spread evenly within the category (a fixed shuffle), so its rate stays near the arm's.
        const peers = QUESTIONS.filter((x) => x.category === q.category).sort((a, b) => hash(a.id) - hash(b.id));
        const u = (peers.indexOf(q) + 0.5) / peers.length;
        const p = u < base - 0.05 ? 0.985 : u < base + 0.03 ? 0.6 : 0.03;
        const pinned = force[`${q.id}:${arm.ref}`];
        for (let i = 0; i < K; i++) {
          const id = `t-${benchmarkId}-${q.id}-${arm.ref}-${i}`;
          // The same draw for a question, mode and attempt in every benchmark: results differ only where the rates do.
          const pass = pinned !== undefined ? i < pinned : rng(hash(`${q.id}:${arm.mode}:${i}`))() < p;
          const schemaOnly = arm.mode === 'schema_only';
          const durationMs = Math.round((schemaOnly ? 2600 : 5200) + rand() * (schemaOnly ? 3400 : 8800));
          const llmCalls = schemaOnly ? 1 : 2 + Math.floor(rand() * 3);
          const costUsd = round((schemaOnly ? 0.009 : 0.024) + rand() * (schemaOnly ? 0.008 : 0.019), 4);
          const err = errors.find((e) => e.question === q.id && e.arm === arm.ref && e.trial === i);
          const verdict = err ? 'error' : pass ? 'pass' : 'fail';
          const expected = q.expect ?? 'answer';
          let failureReason = null;
          if (err) failureReason = err.reason;
          else if (!pass) failureReason = expected === 'answer' ? 'wrong_result' : 'wrong_outcome';
          const at = startedAt + slot * 15_000;
          trials.push({
            id,
            benchmarkId,
            questionId: q.id,
            category: q.category,
            armRef: arm.ref,
            armLabel: arm.label,
            armMode: arm.mode,
            trialIndex: i,
            slot: slot++,
            status: 'completed',
            verdict,
            failureReason,
            expectedOutcome: expected,
            outcome: err ? null : pass ? expected : expected === 'answer' ? 'answer' : 'answer',
            durationMs,
            llmCalls,
            costUsd,
            costKnown: true,
            startedAt: new Date(at).toISOString(),
            completedAt: new Date(at + durationMs).toISOString(),
          });
        }
      }
    }
    return trials;
  }

  /** The scorecard's group figures of a set of trials. */
  function group(trials, ontologyArm) {
    const judged = trials.filter((t) => t.verdict === 'pass' || t.verdict === 'fail');
    const passes = judged.filter((t) => t.verdict === 'pass').length;
    const byQuestion = new Map();
    for (const t of trials) byQuestion.set(t.questionId, [...(byQuestion.get(t.questionId) ?? []), t]);
    const qJudged = [...byQuestion.values()].filter((ts) => ts.some((t) => t.verdict === 'pass' || t.verdict === 'fail'));
    const allPass = qJudged.filter((ts) => ts.every((t) => t.verdict !== 'fail')).length;
    const reliability = qJudged.length
      ? qJudged.reduce((n, ts) => {
          const j = ts.filter((t) => t.verdict === 'pass' || t.verdict === 'fail');
          const share = j.filter((t) => t.verdict === 'pass').length / j.length;
          return n + (share === 1 ? 1 : share === 0 ? -1 : 2 * share - 1) * 0.9;
        }, 0) / qJudged.length
      : null;
    const total = trials.reduce((n, t) => n + (t.costUsd ?? 0), 0);
    return {
      trials: trials.length,
      questions: byQuestion.size,
      errors: trials.filter((t) => t.verdict === 'error').length,
      skipped: trials.filter((t) => t.verdict === 'skipped').length,
      accuracy: {
        passes,
        fails: judged.length - passes,
        judged: judged.length,
        rate: judged.length ? round(passes / judged.length) : null,
        interval: wilson(passes, judged.length),
      },
      allTrialsPass: { questions: allPass, of: qJudged.length, share: qJudged.length ? round(allPass / qJudged.length) : null },
      reliabilityScore: round(reliability, 2),
      cost: {
        totalUsd: round(total, 2),
        medianPerTrialUsd: round(median(trials.map((t) => t.costUsd)), 4),
        perCorrectUsd: passes ? round(total / passes, 4) : null,
        atLeast: false,
      },
      latency: {
        medianMs: median(trials.map((t) => t.durationMs)),
        p90Ms: quantile(trials.map((t) => t.durationMs), 0.9),
        medianTimeToFirstTextMs: Math.round((median(trials.map((t) => t.durationMs)) ?? 0) * 0.62),
      },
      medianLlmCalls: median(trials.map((t) => t.llmCalls)),
      meanRetrievalRecall: ontologyArm ? 0.981 : null,
      guards: ontologyArm
        ? [
            { name: 'conceptCoverage', recorded: trials.length, fired: Math.round(trials.length * 0.06), firedAndPassed: Math.round(trials.length * 0.05) },
            { name: 'ambiguousDate', recorded: trials.length, fired: Math.round(trials.length * 0.04), firedAndPassed: Math.round(trials.length * 0.03) },
            { name: 'emptyResultProbe', recorded: trials.length, fired: Math.round(trials.length * 0.02), firedAndPassed: Math.round(trials.length * 0.02) },
          ]
        : [],
      failureReasons: counted(trials.filter((t) => t.verdict === 'fail').map((t) => t.failureReason)),
      errorReasons: counted(trials.filter((t) => t.verdict === 'error').map((t) => t.failureReason)),
    };
  }

  function cellOf(trials, armRef) {
    const ts = trials.filter((t) => t.armRef === armRef);
    const judged = ts.filter((t) => t.verdict === 'pass' || t.verdict === 'fail');
    const passes = judged.filter((t) => t.verdict === 'pass').length;
    const state = judged.length === 0 ? 'not_judged' : passes === judged.length ? 'all' : passes === 0 ? 'none' : 'mixed';
    return { armRef, state, passes, judged: judged.length, trials: ts.length };
  }

  /** A scorecard computed from sample trials (the API's v2 shape). */
  function scorecardOf(arms, trials, { maxErrorRate = 0.05 } = {}) {
    const scored = arms.map((arm) => {
      const own = trials.filter((t) => t.armRef === arm.ref);
      const ontology = arm.mode === 'ontology';
      return {
        ...group(own, ontology),
        ref: arm.ref,
        label: arm.label,
        mode: arm.mode,
        control: arm.mode === 'schema_only',
        categories: CATEGORIES.map((category) => ({ category, ...group(own.filter((t) => t.category === category), ontology) })),
      };
    });
    scored.sort((a, b) => (b.accuracy.rate ?? 0) - (a.accuracy.rate ?? 0));
    const cheapest = [...scored].filter((a) => a.cost.perCorrectUsd !== null).sort((a, b) => a.cost.perCorrectUsd - b.cost.perCorrectUsd)[0];
    const ranked = scored.map((a, i) => ({
      ...a,
      ranking: { rank: i + 1, tied: false, provisional: a.accuracy.judged < 30, leader: i === 0, cheapestPerCorrect: a === cheapest },
    }));
    const matrix = QUESTIONS.map((q) => {
      const ts = trials.filter((t) => t.questionId === q.id);
      return { questionId: q.id, category: q.category, cells: arms.map((a) => cellOf(ts, a.ref)) };
    });
    const reasons = (q, armRef) => {
      const fails = trials.filter((t) => t.questionId === q && t.armRef === armRef && t.failureReason);
      return counted(fails.map((t) => t.failureReason))[0]?.reason ?? null;
    };
    const notAlwaysPassed = matrix
      .filter((r) => r.cells.some((c) => c.state !== 'all'))
      .map((r) => {
        const worst = r.cells.find((c) => c.state !== 'all');
        const sample = trials.find((t) => t.questionId === r.questionId && t.armRef === worst.armRef && t.verdict !== 'pass');
        return { ...r, mostCommonReason: reasons(r.questionId, worst.armRef), sampleTrialId: sample?.id ?? null };
      });
    const errorTrials = trials.filter((t) => t.verdict === 'error').length;
    const errorRate = trials.length ? round(errorTrials / trials.length) : null;
    const withheld = errorRate !== null && errorRate > maxErrorRate;
    const byVerdict = { pass: 0, fail: 0, error: 0, skipped: 0, none: 0 };
    for (const t of trials) byVerdict[t.verdict ?? 'none'] += 1;
    const control = arms.find((a) => a.mode === 'schema_only');
    const onto = arms.find((a) => a.mode === 'ontology');
    let ontologyLift = null;
    if (control && onto) {
      const c = ranked.find((a) => a.ref === control.ref);
      const o = ranked.find((a) => a.ref === onto.ref);
      const cell = (r, ref) => r.cells.find((x) => x.armRef === ref);
      ontologyLift = [
        {
          controlArmRef: control.ref,
          ontologyArmRef: onto.ref,
          accuracyDeltaPoints: round((o.accuracy.rate - c.accuracy.rate) * 100, 1),
          fixedQuestionIds: matrix.filter((r) => cell(r, onto.ref).state === 'all' && cell(r, control.ref).state !== 'all').map((r) => r.questionId),
          brokenQuestionIds: matrix.filter((r) => cell(r, control.ref).state === 'all' && cell(r, onto.ref).state !== 'all').map((r) => r.questionId),
        },
      ];
    }
    return {
      format: 'benchmark-scorecard',
      version: 2,
      computedAt: trials[trials.length - 1]?.completedAt ?? new Date(now).toISOString(),
      trialsPerQuestion: K,
      progress: { total: trials.length, byStatus: { completed: trials.length }, byVerdict, judged: byVerdict.pass + byVerdict.fail },
      health: {
        executedTrials: trials.length,
        errorTrials,
        errorRate,
        maxErrorRate,
        headlineWithheld: withheld,
        reason: withheld ? `${Math.round(errorRate * 100)}% of trials ended in an error, above the ${Math.round(maxErrorRate * 100)}% limit` : null,
      },
      arms: ranked,
      categories: CATEGORIES,
      matrix,
      notAlwaysPassed,
      ontologyLift,
    };
  }

  // ─── The benchmarks ────────────────────────────────────────────────────────
  // Arms on registered models (MDL.9, #1395; `adminLlmProviders` of web.mjs). The arms without one are from before.
  const SONNET = { provider: 'anthropic', model: 'claude-sonnet', modelId: 'lm-1', modelName: 'Claude Sonnet' };
  const HOUSE = { provider: 'openai_compatible', model: 'house-70b', modelId: 'lm-5', modelName: 'House large' };
  const SONNET_ONTOLOGY = { ref: 'a1', label: 'With ontology', ...SONNET, mode: 'ontology', semantics: 'gold' };
  const SONNET_CONTROL = { ref: 'a2', label: 'Schema only', ...SONNET, mode: 'schema_only', semantics: null };
  const ONTOLOGY_RATES = { default: 0.86, single_table: 0.97, join_2: 0.93, join_3_4: 0.84, metric: 0.88, filter_literal: 0.9, time: 0.86, fan_out: 0.74, ambiguous_join: 0.7, follow_up: 0.82, cannot_answer: 0.86, empty_result: 0.92, information: 0.97 };
  const CONTROL_RATES = { default: 0.55, single_table: 0.9, join_2: 0.72, join_3_4: 0.46, metric: 0.42, filter_literal: 0.5, time: 0.58, fan_out: 0.34, ambiguous_join: 0.38, follow_up: 0.52, cannot_answer: 0.4, empty_result: 0.6, information: 0.55 };
  const BASELINE_ONTOLOGY_RATES = { ...ONTOLOGY_RATES, ambiguous_join: 0.42, fan_out: 0.55, time: 0.74, join_3_4: 0.76, cannot_answer: 0.95 };

  // The trial page's question: a1 passed it once and joined on the order date twice.
  const TRIAL_Q = 'aj_orders_shipped_by_month_2024';
  const RELEASE_ID = 'bm-release';
  const BASELINE_ID = 'bm-baseline';
  const releaseArms = [SONNET_ONTOLOGY, SONNET_CONTROL].map((a, i) => ({ ...a, rates: i === 0 ? ONTOLOGY_RATES : CONTROL_RATES }));
  const releaseTrials = simulate(RELEASE_ID, releaseArms, 7, {
    force: { [`${TRIAL_Q}:a1`]: 1, [`${TRIAL_Q}:a2`]: 0, 'ca_supplier_margin:a1': 1 },
    errors: [
      { question: 'j3_customers_per_region', arm: 'a2', trial: 2, reason: 'timeout' },
      { question: 'fo_revenue_and_stock_by_category', arm: 'a1', trial: 1, reason: 'provider_error' },
    ],
  });
  const releaseCard = scorecardOf(releaseArms, releaseTrials);

  const baselineArms = [
    { ...SONNET_ONTOLOGY, rates: BASELINE_ONTOLOGY_RATES },
    { ...SONNET_CONTROL, rates: CONTROL_RATES },
    { ref: 'a3', label: 'GPT · ontology', provider: 'openai', model: 'gpt-4o', mode: 'ontology', semantics: 'gold', rates: Object.fromEntries(Object.entries(ONTOLOGY_RATES).map(([c, r]) => [c, r * 0.9])) },
  ];
  const baselineTrials = simulate(BASELINE_ID, baselineArms, 11, { force: { [`${TRIAL_Q}:a1`]: 0, 'ca_supplier_margin:a1': 3 } });
  const baselineCard = scorecardOf(baselineArms, baselineTrials);

  const armSummary = ({ rates, ...a }) => a;
  const spent = (trials) => round(trials.reduce((n, t) => n + t.costUsd, 0), 2);
  const verdicts = (trials) => {
    const v = { pass: 0, fail: 0, error: 0, skipped: 0 };
    for (const t of trials) if (t.verdict) v[t.verdict] += 1;
    return v;
  };
  const topArmOf = (card) => {
    const a = card.arms[0];
    return { ref: a.ref, label: a.label, accuracy: a.accuracy.rate, interval: a.accuracy.interval ? [a.accuracy.interval.low, a.accuracy.interval.high] : null, provisional: a.ranking.provisional };
  };
  const commit = (seed) => `${seed}c2f9e1b7d40a6c93e58b1f2a7d6e0c4b3a9f81`.slice(0, 40);

  const release = {
    id: RELEASE_ID,
    name: 'Release check, full suite',
    status: 'completed',
    suiteKey: 'knecta-fixture',
    suiteVersion: FIXTURE_VERSION,
    semanticsState: 'factory',
    arms: releaseArms.map(armSummary),
    progress: { total: releaseTrials.length, done: releaseTrials.length, byVerdict: verdicts(releaseTrials) },
    budgetUsd: 40,
    spentUsd: spent(releaseTrials),
    costKnown: true,
    topArm: topArmOf(releaseCard),
    headlineWithheld: false,
    headlineWithheldReason: null,
    ontologyLift: { points: releaseCard.ontologyLift[0].accuracyDeltaPoints },
    startedAt: ago(140),
    completedAt: ago(140 - Math.round((releaseTrials.length * 15) / 60)),
    createdAt: ago(141),
    trialsPerQuestion: K,
    questionFilter: null,
    errorMessage: null,
    cancelledAt: null,
    trialTimeoutSeconds: 180,
    orderSeed: 7,
    commit: commit('4e1a'),
    semanticsFingerprint: 'sha256:9b21c4',
    baselineId: BASELINE_ID,
    updatedAt: ago(16),
  };
  const baseline = {
    ...release,
    id: BASELINE_ID,
    name: 'Before the ship-date wording fix',
    semanticsState: 'modified',
    arms: baselineArms.map(armSummary),
    progress: { total: baselineTrials.length, done: baselineTrials.length, byVerdict: verdicts(baselineTrials) },
    budgetUsd: 60,
    spentUsd: spent(baselineTrials),
    topArm: topArmOf(baselineCard),
    ontologyLift: { points: baselineCard.ontologyLift[0].accuracyDeltaPoints },
    startedAt: ago(60 * 24 * 6 + 120),
    completedAt: ago(60 * 24 * 6),
    createdAt: ago(60 * 24 * 6 + 121),
    commit: commit('0cb2'),
    semanticsFingerprint: 'sha256:51aa07',
    baselineId: null,
    updatedAt: ago(60 * 24 * 6),
  };
  // The live one runs on an ontology suite, so the built-in suite's page is not blocked by it.
  const running = {
    ...release,
    id: 'bm-sales-vq',
    name: 'Sales graph, verified queries',
    status: 'running',
    suiteKey: 'ontology:o-1',
    suiteVersion: 'vq:3f9a1c',
    semanticsState: 'modified',
    arms: [
      { ref: 'a1', label: 'Claude Sonnet', ...SONNET, mode: 'ontology', semantics: 'gold' },
      { ref: 'a2', label: 'GPT · ontology', provider: 'openai', model: 'gpt-4o', mode: 'ontology', semantics: 'gold' },
    ],
    progress: { total: 72, done: 29, byVerdict: { pass: 25, fail: 4, error: 0, skipped: 0 } },
    budgetUsd: 5,
    spentUsd: 0.94,
    topArm: { ref: 'a1', label: 'Claude Sonnet', accuracy: 0.875, interval: [0.64, 0.965], provisional: true },
    ontologyLift: null,
    startedAt: ago(9),
    completedAt: null,
    createdAt: ago(10),
    commit: release.commit,
    baselineId: null,
  };
  const withheld = {
    ...release,
    id: 'bm-fastpath',
    name: 'Fast path off',
    arms: [{ ref: 'a1', label: 'House large', ...HOUSE, mode: 'ontology', semantics: 'gold' }],
    progress: { total: 249, done: 249, byVerdict: { pass: 176, fail: 50, error: 23, skipped: 0 } },
    budgetUsd: 20,
    // No price is known for the model.
    spentUsd: null,
    costKnown: false,
    topArm: { ref: 'a1', label: 'House large', accuracy: 0.779, interval: [0.72, 0.828], provisional: false },
    headlineWithheld: true,
    headlineWithheldReason: '9% of trials ended in an error, above the 5% limit',
    ontologyLift: null,
    semanticsState: 'factory',
    startedAt: ago(60 * 24 * 2 + 70),
    completedAt: ago(60 * 24 * 2),
    createdAt: ago(60 * 24 * 2 + 71),
    baselineId: null,
  };
  const BENCHMARKS = [running, release, withheld, baseline];
  const listItem = ({ trialsPerQuestion, questionFilter, errorMessage, cancelledAt, trialTimeoutSeconds, orderSeed, commit: c, semanticsFingerprint, baselineId, updatedAt, ...item }) => item;

  // ─── Compare (release against baseline) ────────────────────────────────────
  const RATE_METRICS = new Set(['accuracy', 'allTrialsPass']);
  const HIGHER = { accuracy: true, allTrialsPass: true, reliabilityScore: true, costPerCorrectUsd: false, latencyMedianMs: false, medianLlmCalls: false, contextPackRecall: true };
  const pick = (g) => ({
    accuracy: { v: g.accuracy.rate, i: g.accuracy.interval },
    allTrialsPass: { v: g.allTrialsPass.share, i: wilson(g.allTrialsPass.questions, g.allTrialsPass.of) },
    reliabilityScore: { v: g.reliabilityScore },
    costPerCorrectUsd: { v: g.cost.perCorrectUsd },
    latencyMedianMs: { v: g.latency.medianMs },
    medianLlmCalls: { v: g.medianLlmCalls },
    contextPackRecall: { v: g.meanRetrievalRecall },
  });
  function deltas(cur, base) {
    const c = pick(cur);
    const b = pick(base);
    return Object.fromEntries(
      Object.keys(HIGHER).map((m) => {
        const kind = RATE_METRICS.has(m) ? 'rate' : 'value';
        const cv = c[m].v;
        const bv = b[m].v;
        if (cv === null || cv === undefined || bv === null || bv === undefined) {
          return [m, { kind, higherIsBetter: HIGHER[m], baseline: bv ?? null, current: cv ?? null, delta: null, relativeChange: null, direction: 'not_comparable', withinNoise: false }];
        }
        const delta = round(cv - bv, 4);
        const rel = bv !== 0 ? round(delta / Math.abs(bv), 4) : null;
        const withinNoise = kind === 'rate' ? !!(c[m].i && b[m].i && c[m].i.low <= b[m].i.high && b[m].i.low <= c[m].i.high) : rel !== null && Math.abs(rel) < 0.05;
        const direction = delta === 0 ? 'same' : (delta > 0) === HIGHER[m] ? 'better' : 'worse';
        return [
          m,
          {
            kind,
            higherIsBetter: HIGHER[m],
            baseline: bv,
            current: cv,
            delta,
            relativeChange: rel,
            direction,
            withinNoise,
            ...(kind === 'rate' ? { baselineInterval: b[m].i, currentInterval: c[m].i } : {}),
            ...(m === 'costPerCorrectUsd' ? { atLeast: { baseline: false, current: false } } : {}),
          },
        ];
      }),
    );
  }
  const passing = (trials, q, arm) => {
    const ts = trials.filter((t) => t.questionId === q && t.armRef === arm);
    return ts.length > 0 && ts.every((t) => t.verdict !== 'fail');
  };
  function armComparison(ref) {
    const cur = releaseCard.arms.find((a) => a.ref === ref);
    const base = baselineCard.arms.find((a) => a.ref === ref);
    const fixed = [];
    const broken = [];
    for (const q of QUESTIONS) {
      const now_ = passing(releaseTrials, q.id, ref);
      const then = passing(baselineTrials, q.id, ref);
      const curTrial = (want) => releaseTrials.find((t) => t.questionId === q.id && t.armRef === ref && (t.verdict === 'pass') === want)?.id ?? null;
      const baseTrial = (want) => baselineTrials.find((t) => t.questionId === q.id && t.armRef === ref && (t.verdict === 'pass') === want)?.id ?? null;
      if (now_ && !then) fixed.push({ questionId: q.id, category: q.category, currentTrialId: curTrial(true), baselineTrialId: baseTrial(false) });
      if (!now_ && then) broken.push({ questionId: q.id, category: q.category, currentTrialId: curTrial(false), baselineTrialId: baseTrial(true) });
    }
    return {
      current: { ref, label: cur.label, mode: cur.mode },
      baseline: { ref, label: base.label, mode: base.mode },
      matchedBy: 'ref',
      deltas: deltas(cur, base),
      categories: CATEGORIES.map((category) => ({
        category,
        inCurrent: true,
        inBaseline: true,
        deltas: deltas(cur.categories.find((c) => c.category === category), base.categories.find((c) => c.category === category)),
      })),
      comparedQuestions: QUESTIONS.length,
      flipped: { fixed, broken },
    };
  }
  const side = (b) => ({
    id: b.id,
    name: b.name,
    status: b.status,
    suiteKey: b.suiteKey,
    suiteVersion: b.suiteVersion,
    commit: b.commit,
    semanticsState: b.semanticsState,
    semanticsFingerprint: b.semanticsFingerprint,
    startedAt: b.startedAt,
    completedAt: b.completedAt,
    headlineWithheld: b.headlineWithheld,
    headlineWithheldReason: b.headlineWithheldReason,
  });
  const comparison = {
    format: 'benchmark-compare',
    version: 1,
    current: side(release),
    baseline: side(baseline),
    sameCommit: false,
    sameSemantics: false,
    settingsDifferences: ['dataAgent.guards.ambiguousDate.enabled', 'agentConfigs.dataAgent.anthropic.phases.sql.reasoningLevel'],
    arms: [armComparison('a1'), armComparison('a2')],
    unmatchedArms: { current: [], baseline: [{ ref: 'a3', label: 'GPT · ontology', mode: 'ontology' }] },
  };

  // ─── One trial: a fail on the ship-date question ───────────────────────────
  const trialQuestion = QUESTIONS.find((q) => q.id === TRIAL_Q);
  const trialRow = releaseTrials.find((t) => t.questionId === TRIAL_Q && t.armRef === 'a1' && t.verdict === 'fail');
  const failedSql = [
    'SELECT d.month_number, COUNT(*) AS orders_shipped',
    'FROM knecta_bench.orders o',
    'JOIN knecta_bench.dim_date d ON d.date_key = o.order_date',
    'WHERE d.calendar_year = 2024',
    '  AND o.ship_date IS NOT NULL',
    'GROUP BY d.month_number',
    'ORDER BY d.month_number',
  ].join('\n');
  const trialDetail = {
    ...trialRow,
    failureReason: 'wrong_result',
    durationMs: 8420,
    llmCalls: 3,
    costUsd: 0.0388,
    checks: [
      { name: 'outcome', pass: true, detail: null },
      { name: 'rows', pass: false, detail: 'Both have 12 rows; 11 of 12 rows differ in the count column' },
      { name: 'declared_joins', pass: true, detail: 'orders → dim_date is a declared relationship (orders_to_order_date)' },
    ],
    finalSql: failedSql,
    resultSummary: { expectedRowCount: 12, actualRowCount: 12, mismatchKind: 'row_values' },
    metrics: {
      durationMs: 8420,
      timeToFirstTextMs: 6180,
      llmCalls: 3,
      promptTokens: 11842,
      completionTokens: 612,
      costUsd: 0.0388,
      costKnown: true,
      phaseDurationsMs: { router: 1450, planner: 2210, sql: 2630, verifier: 840, explainer: 1290 },
      revisionsUsed: 0,
      retrievalRecall: 1,
      guards: { ambiguousDate: { fired: false, checked: true, clarified: false, roundLimitReached: false }, conceptCoverage: { fired: false, checked: true, missing: 0 } },
      caveatCount: 0,
      fallbackOccurred: false,
      models: [{ provider: 'anthropic', model: 'claude-sonnet', calls: 3 }],
    },
    question: {
      text: trialQuestion.question,
      referenceSql: trialQuestion.referenceSql,
      expect: 'answer',
      followUpOf: null,
      orderMatters: false,
    },
    siblings: releaseTrials
      .filter((t) => t.questionId === TRIAL_Q)
      .map((t) => ({ id: t.id, armRef: t.armRef, armLabel: t.armLabel, trialIndex: t.trialIndex, status: t.status, verdict: t.verdict, failureReason: t.failureReason })),
    traceAvailable: true,
    grounding: {
      datasets: [
        { name: 'orders', needed: true },
        { name: 'dim_date', needed: true },
        { name: 'order_items', needed: false },
        { name: 'stores', needed: false },
        { name: 'customers', needed: false },
      ],
      neededKnown: true,
      joinPath: [{ from: 'orders', to: 'dim_date', relationship: 'orders_to_order_date' }],
    },
    trace: { chatId: 'ch-bench-1', messageId: 'msg-bench-1' },
  };
  const trialTraces = [
    ['router', 'Route the question', 2210, 1450, 96],
    ['planner', 'Plan the steps', 3906, 2210, 188],
    ['sql', 'Write SQL for step 1', 5726, 2630, 328],
  ].map(([phase, purpose, promptTokens, durationMs, completionTokens], i) => ({
    id: `tr-${i}`,
    messageId: 'msg-bench-1',
    phase,
    callIndex: i,
    stepId: phase === 'sql' ? 1 : null,
    purpose,
    provider: 'anthropic',
    model: 'claude-sonnet',
    temperature: null,
    reasoningEffort: null,
    structuredOutput: true,
    promptMessages: [],
    responseContent: '{}',
    toolCalls: null,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    startedAt: ago(130 - i),
    completedAt: ago(130 - i),
    durationMs,
    error: null,
  }));

  // ─── Suites, checks and public packs ───────────────────────────────────────
  const counts = FIXTURE.counts;
  const installRow = {
    id: 'si-1',
    status: 'ready',
    suiteVersion: FIXTURE_VERSION,
    connectionId: 'c-bench',
    semanticModelId: 'm-bench',
    ontologyId: 'o-bench',
    databaseName: 'knecta_benchmark',
    dataFingerprint: 'sha256:7d0e93',
    factoryModelHash: 'sha256:a41f',
    factoryExamplesHash: 'sha256:e2c9',
    errorMessage: null,
    adminSql: null,
    retryable: false,
    installedAt: ago(60 * 24 * 8),
    restoredAt: null,
    updatedAt: ago(60 * 24 * 1),
    generated: { status: 'ready', semanticModelId: 'm-bench-gen', ontologyId: 'o-bench-gen', generatedAt: ago(60 * 26), errorMessage: null },
  };
  const fixtureSuite = {
    key: 'knecta-fixture',
    version: FIXTURE.version,
    title: 'Knecta fixture',
    description:
      'An invented retail business (stores, customers, orders, products, promotions and stock) with a hand-written gold semantic model.',
    kind: 'built_in',
    counts,
    changelog: [
      { version: 4, date: '2026-12-21', changes: 'Deep research: category research with questions one query cannot answer, and a curated business layer.' },
      { version: 3, date: '2026-12-21', changes: 'Schema-only control arm: the pack stores the frozen schema dump the control arm is given.' },
      { version: 2, date: '2026-12-21', changes: 'Grading in the product: named checks outcome, rows, no_sql and declared_joins.' },
      { version: 1, date: '2026-12-21', changes: 'First versioned release.' },
    ],
    install: installRow,
    state: 'factory',
    progress: null,
  };
  const scaleSuite = {
    key: 'knecta-scale',
    version: SCALE.version,
    title: 'Knecta scale',
    description: `A generated enterprise warehouse of ${SCALE.counts.tables} tables over sales, finance, supply and people, to stress retrieval and join resolution at width.`,
    kind: 'built_in',
    counts: SCALE.counts,
    changelog: [{ version: 1, date: '2026-12-21', changes: 'First release.' }],
    install: null,
    state: 'not_installed',
    progress: null,
  };
  const ontologySuites = [
    { key: 'ontology:o-1', kind: 'ontology', ontologyId: 'o-1', title: 'Sales knowledge graph', description: 'Customers, orders, products and territories', version: 'vq:3f9a1c', category: 'verified', verifiedQueries: 12, minVerifiedQueries: 5, available: true, state: 'available', dataAgentEnabled: true },
    { key: 'ontology:o-2', kind: 'ontology', ontologyId: 'o-2', title: 'Asset maintenance graph', description: 'Wells, equipment, work orders and crews', version: 'vq:08b2d4', category: 'verified', verifiedQueries: 3, minVerifiedQueries: 5, available: false, state: 'too_few_verified_queries', dataAgentEnabled: true },
  ];
  const suiteDetail = {
    ...fixtureSuite,
    categories: CATEGORY_COUNTS,
    versionMismatch: false,
    semantics: { state: 'factory', factoryModelHash: 'sha256:a41f', currentModelHash: 'sha256:a41f', factoryExamplesHash: 'sha256:e2c9', currentExamplesHash: 'sha256:e2c9', changeCount: 0 },
    ontology: { id: 'o-bench', name: 'Knecta fixture', status: 'ready', dataAgentEnabled: false, outOfDate: null, builtAt: ago(60 * 24 * 8) },
    valueIndex: { enabled: true, state: 'ready', lastRefreshedAt: ago(60 * 24 * 8), fieldsIndexed: 41, fieldsSkipped: 6, valuesStored: 912 },
    layers: {
      data: { editable: false, databaseName: 'knecta_benchmark', dataFingerprint: 'sha256:7d0e93' },
      semanticModel: { editable: true, id: 'm-bench' },
      ontology: { editable: true, id: 'o-bench' },
      questions: { editable: false, count: QUESTIONS.length },
    },
  };
  const suiteChanges = { key: 'knecta-fixture', state: 'factory', ontologyOutOfDate: false, ontologyOutOfDateReason: null, changes: [] };
  const suiteQuestions = { key: 'knecta-fixture', version: FIXTURE.version, categories: CATEGORY_COUNTS, total: QUESTIONS.length, questions: QUESTIONS };
  const elementScore = (gold, generated, matched, missed = [], extra = []) => ({
    gold,
    generated,
    matched,
    precision: round(matched / generated, 3),
    recall: round(matched / gold, 3),
    f1: round((2 * matched) / (gold + generated), 3),
    missed,
    extra,
  });
  const generated = {
    key: 'knecta-fixture',
    status: 'ready',
    progress: null,
    semanticModelId: 'm-bench-gen',
    ontology: { id: 'o-bench-gen', status: 'ready', dataAgentEnabled: false, builtAt: ago(60 * 26) },
    run: { id: 'smr-1', status: 'completed', promptTokens: 412_880, completionTokens: 38_410, totalTokens: 451_290, llmCalls: 64, llmProvider: 'anthropic', llmModel: 'claude-sonnet', startedAt: ago(60 * 26 + 9), completedAt: ago(60 * 26) },
    generatedAt: ago(60 * 26),
    errorMessage: null,
    stale: false,
    cacheKey: 'sha256:5c1e',
    currentCacheKey: 'sha256:5c1e',
    settings: { suiteVersion: FIXTURE_VERSION, dataFingerprint: 'sha256:7d0e93', provider: 'anthropic', model: 'claude-sonnet' },
    usage: { promptTokens: 412_880, completionTokens: 38_410, totalTokens: 451_290, llmCalls: 64 },
    cost: { usd: 1.82, known: true, unpricedModels: [] },
    score: {
      relationships: elementScore(18, 17, 15, ['orders_to_ship_date', 'stores_to_manager', 'inventory_to_snapshot_date'], ['orders_to_dim_date']),
      primaryKeys: elementScore(13, 13, 13),
      metrics: { ...elementScore(7, 5, 4, ['gross_margin', 'units_on_hand', 'average_discount'], ['order_count']), status: 'scored' },
    },
  };
  const checksRun = {
    id: 'cr-1',
    suiteKey: 'knecta-fixture',
    suiteVersion: FIXTURE_VERSION,
    semanticsFingerprint: 'sha256:9b21c4',
    status: 'completed',
    commit: release.commit,
    startedAt: ago(52),
    completedAt: ago(51),
    progress: null,
    results: {
      ontologyId: 'o-bench',
      durationMs: 47_800,
      checks: [
        { name: 'context_pack_recall', outcome: 'failed', total: 76, passed: 75, metrics: { questions: 76, meanRecall: 0.993, strictRecall: 0.987, meanPackDatasets: 9.4, meanPackTokens: 4620, inconclusive: 0 }, durationMs: 21_400, perQuestion: [] },
        { name: 'join_paths', outcome: 'failed', total: 47, passed: 45, metrics: { questions: 47, exactMatchRate: 0.957, wrongDirection: 1, notDerivable: 4, inconclusive: 0 }, durationMs: 9_800, perQuestion: [] },
        { name: 'value_index_matches', outcome: 'passed', total: 16, passed: 16, metrics: { phrases: 16, recall: 1, precision: 0.941, matches: 17, correctMatches: 16, inconclusive: 0 }, durationMs: 3_100, perQuestion: [] },
        {
          name: 'semantic_model_vs_gold',
          outcome: 'failed',
          total: 3,
          passed: 1,
          metrics: {
            relationshipsPrecision: generated.score.relationships.precision,
            relationshipsRecall: generated.score.relationships.recall,
            relationshipsF1: generated.score.relationships.f1,
            metricsPrecision: generated.score.metrics.precision,
            metricsRecall: generated.score.metrics.recall,
            metricsF1: generated.score.metrics.f1,
            primaryKeysPrecision: 1,
            primaryKeysRecall: 1,
            primaryKeysF1: 1,
          },
          durationMs: 1_200,
          perQuestion: [],
        },
      ],
    },
  };
  const artifact = (a) => ({
    ...a,
    host: new URL(a.url).host,
    checksum: { known: !!a.sha256, source: a.sha256 ? 'pinned' : null, envVar: a.envVar },
    downloaded: false,
  });
  const publicPacks = [
    {
      key: 'bird-minidev',
      version: '1',
      title: 'BIRD Mini-Dev (PostgreSQL)',
      description:
        "The BIRD team's 500-question development subset over 11 databases, in its PostgreSQL version. Graded with BIRD's execution accuracy. Public and known to have annotation errors: a reference point, not the headline.",
      source: {
        publisher: 'BIRD team (HKU and Alibaba DAMO)',
        homepage: 'https://github.com/bird-bench/mini_dev',
        licence: { name: 'CC-BY-SA-4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/', note: 'The repository shows a CC BY-SA 4.0 badge; share-alike, so Knecta does not ship the data.' },
        verifiedOn: '2026-12-21',
      },
      artifacts: [
        artifact({
          id: 'archive',
          fileName: 'minidev.zip',
          description: 'Mini-Dev archive (the PostgreSQL dump and questions are used)',
          url: 'https://bird-bench.oss-cn-beijing.aliyuncs.com/minidev.zip',
          sizeBytes: 800_943_648,
          sha256: 'cc48ba16838204e4e214512030cb572eeb5f7bcdd999bae4b9b6ff12ec13b92f',
          envVar: 'BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE',
        }),
      ],
      downloadBytes: 800_943_648,
      suppliedFiles: [],
      folder: 'data/benchmark-packs/bird-minidev',
      gradingRule: {
        name: 'bird_ex',
        title: 'BIRD execution accuracy (EX)',
        description: "BIRD's EX: the set of result rows of the final SQL equals the set of rows of the gold SQL.",
      },
      hints: { available: true, description: "BIRD's per-question evidence (expert-written external knowledge)." },
      sampling: { defaultSize: 150, strata: 'difficulty' },
      expected: { questions: 500, usableQuestions: 498, databases: 11, tables: 75 },
      databaseName: 'knecta_benchmark_bird',
      blockers: [],
      state: 'not_installed',
      progress: null,
      install: null,
      installed: null,
    },
    {
      key: 'livesqlbench-base-lite',
      version: '1',
      title: 'LiveSQLBench Base-Lite (read-only tasks)',
      description:
        "The BIRD team's LiveSQLBench Base-Lite: 18 end-user databases with a knowledge base each. Knecta uses the 180 SELECT-only tasks. The gold SQL is withheld by the publisher and sent by e-mail on request.",
      source: {
        publisher: 'BIRD team (HKU) and Google Cloud',
        homepage: 'https://huggingface.co/datasets/birdsql/livesqlbench-base-lite',
        licence: { name: 'CC-BY-SA-4.0 (stated inconsistently)', url: 'https://creativecommons.org/licenses/by-sa/4.0/', note: 'Treated as share-alike, so Knecta does not ship it.' },
        verifiedOn: '2026-12-21',
      },
      artifacts: [
        artifact({
          id: 'tasks',
          fileName: 'livesqlbench_data.jsonl',
          description: 'Task file: 270 tasks, gold SQL withheld',
          url: 'https://huggingface.co/datasets/birdsql/livesqlbench-base-lite/resolve/main/livesqlbench_data.jsonl',
          sizeBytes: 177_458,
          sha256: 'f2b2cd4402450f3bde1961e8f92f24100cc2ac6e908ef9a80b996d265c3a7884',
          envVar: 'BENCHMARK_PACK_SHA256_LIVESQLBENCH_BASE_LITE_TASKS',
        }),
        artifact({
          id: 'dumps',
          fileName: 'livesqlbench-base-lite-dumps.zip',
          description: 'PostgreSQL dumps of the 18 databases (Google Drive)',
          url: 'https://drive.usercontent.google.com/download?id=1QIGQlRKbkqApAOrQXPqFJgUg8rQ7HRRZ',
          sizeBytes: 29_986_540,
          sha256: 'fb1aa1f4108284e5d3af8d72b8e25c36b028832d3c525d500f9a4299e6370b44',
          envVar: 'BENCHMARK_PACK_SHA256_LIVESQLBENCH_BASE_LITE_DUMPS',
        }),
      ],
      downloadBytes: 30_163_998,
      suppliedFiles: [
        {
          fileName: 'livesqlbench_gt.jsonl',
          description: 'Ground truth: sol_sql and external_knowledge per instance_id (JSON lines)',
          howToObtain: 'Request it from the publisher by e-mail; an automatic reply sends the file. Save it in the pack folder under this name.',
          present: false,
          path: 'data/benchmark-packs/livesqlbench-base-lite/livesqlbench_gt.jsonl',
        },
      ],
      folder: 'data/benchmark-packs/livesqlbench-base-lite',
      gradingRule: {
        name: 'livesqlbench_soft_ex',
        title: 'LiveSQLBench soft EX (SELECT tasks)',
        description: 'Soft execution match for SELECT-only tasks: numbers rounded to 2 decimals; rows compared as a set unless order matters.',
      },
      hints: { available: true, description: 'The knowledge-base entries each task names (its external_knowledge).' },
      sampling: null,
      expected: { questions: 270, usableQuestions: 180, databases: 18, tables: 175 },
      databaseName: 'knecta_benchmark_livesql',
      blockers: ['livesqlbench_gt.jsonl is missing from data/benchmark-packs/livesqlbench-base-lite: request it from the publisher by e-mail.'],
      state: 'not_installed',
      progress: null,
      install: null,
      installed: null,
    },
  ];

  // ─── Steps of the background work (#829) ───────────────────────────────────
  // Shapes of `progress`: apps/api/src/benchmarks/suites/suite-job-steps.ts.
  const JOB_STEPS = {
    install: ['create_database', 'load_data', 'create_connection', 'create_model', 'build_ontology', 'index_values'],
    uninstall: ['delete_generated', 'delete_ontology', 'delete_model', 'delete_connection', 'drop_database'],
    generate: ['generate_model', 'build_ontology', 'score'],
    pack_install: ['download', 'verify', 'load_data', 'check_reference_sql'],
    component_checks: ['context_pack_recall', 'join_paths', 'value_index_matches', 'semantic_model_vs_gold'],
  };
  /** `states`: per step, its state with its counts and code; the steps after them wait. */
  const job = (kind, percent, states, errorCode = null) => ({
    kind, status: errorCode ? 'failed' : 'running', percent, stepIndex: states.length, stepCount: JOB_STEPS[kind].length,
    steps: JOB_STEPS[kind].map((key, i) => { const [state = 'waiting', done = null, total = null, code = null] = states[i] ?? []; return { key, state, done, total, errorCode: code }; }),
    startedAt: ago(4 / 3), finishedAt: errorCode ? ago(1) : null, updatedAt: ago(0), startedBy: null, errorCode, canCancel: false, canRetry: !!errorCode,
  });
  const DONE = ['done'];
  const installing = job('install', 31, [DONE, ['running', 8, 13]]);
  const uninstallFailed = job('uninstall', 80, [['skipped', null, null, 'nothing_to_delete'], DONE, DONE, DONE, ['failed', 0, 1, 'in_use']], 'in_use');
  const withSuite = (state, progress, install) => ({
    '/benchmarks/suites': [{ ...fixtureSuite, state, progress, install: install === null ? null : { ...installRow, status: state, ...install } }, scaleSuite],
    '/benchmarks/suites/knecta-fixture': { ...suiteDetail, state, progress, install: install === null ? null : { ...installRow, status: state, ...install }, semantics: null, ontology: null, valueIndex: null },
  });
  const packWith = (state, progress, install = null) => ({ '/benchmarks/public-packs': [{ ...publicPacks[0], state, progress, install }, publicPacks[1]] });
  const checksWith = (status, progress) => ({ '/benchmarks/checks/latest': { ...checksRun, status, completedAt: null, results: null, progress } });
  /** The answers that change, by state of the page. */
  const JOBS = {
    installing: withSuite('installing', installing),
    installFailed: withSuite('failed', job('install', 0, [['failed', null, null, 'insufficient_privilege']], 'insufficient_privilege'), {
      errorMessage: 'permission denied to create database', adminSql: 'ALTER ROLE knecta CREATEDB CREATEROLE;', retryable: true,
    }),
    uninstalling: withSuite('uninstalling', job('uninstall', 44, [DONE, DONE, ['running']])),
    uninstallFailed: withSuite('failed', uninstallFailed),
    notInstalled: withSuite('not_installed', null, null),
    generating: { '/benchmarks/suites/knecta-fixture/generated': { ...generated, status: 'generating', progress: job('generate', 29, [['running', 42, 100]]) } },
    generationFailed: { '/benchmarks/suites/knecta-fixture/generated': { ...generated, progress: job('generate', 38, [['failed', 55, 100, 'agent_failed']], 'agent_failed'), errorMessage: 'The semantic-model agent failed: the provider did not answer in time' } },
    packInstalling: packWith('installing', job('pack_install', 12, [['running', 312_000_000, 800_943_648]])),
    packFailed: packWith('failed', job('pack_install', 30, [DONE, ['failed', null, null, 'checksum_mismatch']], 'checksum_mismatch')),
    checksRunning: checksWith('running', job('component_checks', 62, [DONE, ['skipped', null, null, 'inconclusive'], ['running']])),
    checksFailed: checksWith('failed', job('component_checks', 25, [DONE, ['failed', null, null, 'interrupted']], 'interrupted')),
  };
  /** `respond` of a shot: the named states over the usual answers. */
  const respondJobs = (...names) => {
    const answers = Object.assign({}, ...names.map((name) => JOBS[name]));
    return (method, fullPath) => {
      const [p, search = ''] = fullPath.replace(/^\/api/, '').split('?');
      return method === 'GET' && !search.includes('kind=ontology') ? answers[p] : undefined;
    };
  };

  // ─── Estimate (new benchmark form) ─────────────────────────────────────────
  const estimate = {
    trials: QUESTIONS.length * K * 2,
    questions: QUESTIONS.length,
    trialsPerQuestion: K,
    spendUsd: { low: 9.4, high: 14.8 },
    costKnown: true,
    durationSeconds: { low: 5400, high: 7800 },
    budgetUsd: 40,
    mayExceedBudget: false,
    perArm: [
      { ref: 'a1', label: SONNET_ONTOLOGY.label, ...SONNET, mode: 'ontology', semantics: 'gold', trials: QUESTIONS.length * K, spendUsd: { low: 6.9, high: 10.6 }, priced: true },
      { ref: 'a2', label: SONNET_CONTROL.label, ...SONNET, mode: 'schema_only', semantics: null, trials: QUESTIONS.length * K, spendUsd: { low: 2.5, high: 4.2 }, priced: true },
    ],
    basis: {
      source: 'last_benchmark',
      benchmarkId: RELEASE_ID,
      benchmarkName: release.name,
      completedAt: release.completedAt,
      description: `From ${release.name}: median and 90th percentile per trial, at each model's current price.`,
      profile: { median: { promptTokens: 10_400, completionTokens: 520, llmCalls: 3, durationMs: 9_600 }, p90: { promptTokens: 16_900, completionTokens: 980, llmCalls: 4, durationMs: 14_100 }, sampleTrials: 247 },
      schemaOnlyProfile: { median: { promptTokens: 3_900, completionTokens: 240, llmCalls: 1, durationMs: 4_200 }, p90: { promptTokens: 4_100, completionTokens: 410, llmCalls: 1, durationMs: 5_900 }, sampleTrials: 248 },
    },
    generation: null,
  };
  /** The estimate for a model without a price (MDL.9, #1395). */
  const unpricedEstimate = {
    ...estimate,
    spendUsd: null, costKnown: false, mayExceedBudget: null,
    perArm: estimate.perArm.map((a) => ({ ...a, label: a.mode === 'schema_only' ? 'House large (control)' : 'House large', ...HOUSE, spendUsd: null, priced: false })),
  };
  const generationEstimate = { ...estimate, generation: { cached: true, needsGeneration: false, usd: 0, known: true, basis: 'cached', lastCost: { usd: 1.82, known: true }, arms: ['a1'] } };

  // 66 fields: the fields of the pack's gold model (osi-model.ts).
  const benchModel = (id, name, minutes) => ({
    id, name, description: `${name}: gold semantics of the built-in suite`, connectionId: 'c-bench', databaseName: 'knecta_benchmark', status: 'ready',
    model: { semantic_model: [{ name, datasets: [], relationships: [], metrics: [] }] }, modelVersion: 2, tableCount: counts.datasets, fieldCount: 66,
    relationshipCount: counts.relationships, metricCount: counts.metrics, createdByUserId: 'u-1', createdAt: ago(minutes + 60), updatedAt: ago(minutes),
    connection: { name: 'Knecta benchmark', dbType: 'postgresql' },
  });
  // The graph of the gold model as a build counts it: 13 datasets + 66 fields + 7 metrics + 1 meta node; 66 HAS_FIELD + 18 RELATES_TO + 11 USES.
  const benchOntology = { id: 'o-bench', name: 'Knecta fixture', description: 'Gold ontology of the built-in suite', semanticModelId: 'm-bench', semanticModel: { name: 'Knecta fixture', status: 'ready' }, status: 'ready', nodeCount: 87, relationshipCount: 95, errorMessage: null, dataAgentEnabled: false, createdByUserId: 'u-1', createdAt: ago(60 * 24 * 8), updatedAt: ago(60 * 24 * 8) };

  const TRIALS = { [RELEASE_ID]: releaseTrials, [BASELINE_ID]: baselineTrials };
  const CARDS = { [RELEASE_ID]: releaseCard, [BASELINE_ID]: baselineCard };

  /** Trials of a benchmark, filtered and paginated as the API does. */
  function trialPage(id, search) {
    const params = new URLSearchParams(search);
    let items = TRIALS[id] ?? [];
    for (const [key, field] of [['status', 'status'], ['verdict', 'verdict'], ['arm', 'armRef'], ['category', 'category'], ['question', 'questionId']]) {
      const v = params.get(key);
      if (v) items = items.filter((t) => t[field] === v);
    }
    const pageSize = Number(params.get('pageSize') ?? 50);
    const pageNo = Number(params.get('page') ?? 1);
    return { items: items.slice((pageNo - 1) * pageSize, pageNo * pageSize), total: items.length, page: pageNo, pageSize, totalPages: Math.max(1, Math.ceil(items.length / pageSize)) };
  }

  const byId = (id) => BENCHMARKS.find((b) => b.id === id) ?? release;

  /** The response of a benchmarks route, or `undefined` when the path is not one. */
  function respond(method, fullPath) {
    const [p, search = ''] = fullPath.replace(/^\/api/, '').split('?');
    if (!p.startsWith('/benchmarks') && !/^\/(semantic-models\/m-bench|ontologies\/o-bench)/.test(p)) return undefined;
    if (method === 'POST' && p === '/benchmarks/estimate') return estimate;
    if (method !== 'GET') return undefined;
    const params = new URLSearchParams(search);
    const table = [
      [/^\/semantic-models\/(m-bench(-gen)?)$/, (m) => benchModel(m[1], m[2] ? 'Knecta fixture (generated)' : 'Knecta fixture', 60 * 24 * 8)],
      [/^\/ontologies\/o-bench(-gen)?$/, () => benchOntology],
      [/^\/benchmarks\/suites$/, () => (params.get('kind') === 'ontology' ? ontologySuites : [fixtureSuite, scaleSuite])],
      [/^\/benchmarks\/suites\/[^/]+\/changes$/, () => suiteChanges],
      [/^\/benchmarks\/suites\/[^/]+\/questions$/, () => suiteQuestions],
      [/^\/benchmarks\/suites\/[^/]+\/generated$/, () => generated],
      [/^\/benchmarks\/suites\/[^/]+$/, () => suiteDetail],
      [/^\/benchmarks\/public-packs$/, () => publicPacks],
      [/^\/benchmarks\/public-packs\/([^/]+)$/, (m) => publicPacks.find((x) => x.key === m[1]) ?? publicPacks[0]],
      [/^\/benchmarks\/checks\/latest$/, () => checksRun],
      [/^\/benchmarks\/checks\/[^/]+$/, () => checksRun],
      [/^\/benchmarks$/, () => {
        const suite = params.get('suite');
        const items = BENCHMARKS.filter((b) => !suite || b.suiteKey === suite).map(listItem);
        return { items, total: items.length, page: 1, pageSize: Number(params.get('pageSize') ?? 20), totalPages: 1 };
      }],
      [/^\/benchmarks\/([^/]+)\/scorecard$/, (m) => CARDS[m[1]] ?? releaseCard],
      [/^\/benchmarks\/([^/]+)\/compare$/, () => comparison],
      [/^\/benchmarks\/([^/]+)\/trials\/[^/]+\/traces$/, () => trialTraces],
      [/^\/benchmarks\/([^/]+)\/trials\/([^/]+)$/, () => trialDetail],
      [/^\/benchmarks\/([^/]+)\/trials$/, (m) => trialPage(m[1], search)],
      [/^\/benchmarks\/([^/]+)$/, (m) => byId(m[1])],
    ];
    for (const [re, fn] of table) {
      const m = p.match(re);
      if (m) return fn(m);
    }
    return undefined;
  }

  return {
    respond,
    respondJobs,
    estimateForGeneration: generationEstimate,
    respondUnpriced: (method, path) => (method === 'POST' && path.endsWith('/benchmarks/estimate') ? unpricedEstimate : undefined),
    ids: { release: RELEASE_ID, baseline: BASELINE_ID, trial: trialDetail.id },
  };
}
