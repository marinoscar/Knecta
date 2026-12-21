/**
 * Compare a benchmark with a baseline (BM.12, #249; docs/specs/BENCHMARKS.md §10).
 *
 * Pure functions: no Nest, no Prisma, no I/O. The API service loads both
 * benchmarks, their scorecards and their trial rows (ids and verdicts only),
 * checks the suite (409 `BENCHMARK_SUITE_MISMATCH`) and calls
 * `compareBenchmarks`.
 *
 * - Arms are matched by ref, then by label (trimmed, case-insensitive);
 *   arms left over on either side are listed as unmatched.
 * - Every delta carries a `direction` (better, worse, same; `not_comparable`
 *   when a side has no value) and `withinNoise`. For a rate (accuracy, all
 *   trials pass) the delta is within noise when the two Wilson 95% intervals
 *   overlap; for any other metric when the relative change is under 5%.
 *   `direction` is the raw sign: the UI shows a delta within noise as neutral.
 * - Flipped questions use the scorecard matrix: `fixed` is not all-pass in the
 *   baseline and all-pass now, `broken` the reverse. A question not judged on
 *   either side is not compared. Each flip names one trial on each side.
 * - Settings differences are the dotted keys of `settings_snapshot` whose
 *   values differ: keys only, never values.
 */
import type { Scorecard, ScorecardGroupMetrics, ScorecardMatrixCell, ArmMode, TrialVerdict } from '../scorecard/scorecard.schema';
import { intervalsOverlap, wilsonInterval, type Interval } from '../scorecard/stats';

export const COMPARE_FORMAT = 'benchmark-compare' as const;
export const COMPARE_VERSION = 1 as const;

/** Relative change under which a non-rate metric is within noise (5%). */
export const RELATIVE_NOISE_THRESHOLD = 0.05;

const EPSILON = 1e-12;

export type DeltaDirection = 'better' | 'worse' | 'same' | 'not_comparable';

export const COMPARE_METRICS = [
  'accuracy',
  'allTrialsPass',
  'reliabilityScore',
  'costPerCorrectUsd',
  'latencyMedianMs',
  'medianLlmCalls',
  'contextPackRecall',
] as const;
export type CompareMetric = (typeof COMPARE_METRICS)[number];

export interface MetricDelta {
  /** `rate`: noise from the Wilson intervals; `value`: noise from the relative change. */
  kind: 'rate' | 'value';
  higherIsBetter: boolean;
  baseline: number | null;
  current: number | null;
  /** current − baseline; null when a side has no value. */
  delta: number | null;
  /** delta / |baseline|; null when a side has no value or the baseline is 0. */
  relativeChange: number | null;
  direction: DeltaDirection;
  withinNoise: boolean;
  /** Rates only: the Wilson 95% intervals. */
  baselineInterval?: Interval | null;
  currentInterval?: Interval | null;
  /** Cost only: a side's figure is a lower bound (a price was unknown). */
  atLeast?: { baseline: boolean; current: boolean };
}

export type GroupDeltas = Record<CompareMetric, MetricDelta>;

export interface CompareArmIdentity {
  ref: string;
  label: string;
  mode: ArmMode;
}

export interface ArmMatch<T extends { ref: string; label: string } = CompareArmIdentity> {
  current: T;
  baseline: T;
  matchedBy: 'ref' | 'label';
}

export interface FlippedQuestion {
  questionId: string;
  category: string;
  /** A trial of this benchmark: a passing one for `fixed`, a failing (or erroring) one for `broken`. */
  currentTrialId: string | null;
  /** A trial of the baseline: a failing (or erroring) one for `fixed`, a passing one for `broken`. */
  baselineTrialId: string | null;
}

export interface CategoryComparison {
  category: string;
  inCurrent: boolean;
  inBaseline: boolean;
  deltas: GroupDeltas;
}

export interface ArmComparison extends ArmMatch {
  deltas: GroupDeltas;
  categories: CategoryComparison[];
  /** Questions judged on both sides for this arm pair. */
  comparedQuestions: number;
  flipped: { fixed: FlippedQuestion[]; broken: FlippedQuestion[] };
}

/** The benchmark row fields the comparison reads. */
export interface CompareBenchmarkInfo {
  id: string;
  name: string;
  status: string;
  suiteKey: string;
  suiteVersion: string;
  commit: string | null;
  semanticsState: string | null;
  semanticsFingerprint: string | null;
  settingsSnapshot: unknown;
  startedAt: string | null;
  completedAt: string | null;
}

/** One trial row: ids and verdicts only. */
export interface CompareTrial {
  id: string;
  questionId: string;
  armRef: string;
  trialIndex: number;
  verdict: TrialVerdict | null;
}

export interface CompareSideInput {
  benchmark: CompareBenchmarkInfo;
  scorecard: Scorecard;
  trials: readonly CompareTrial[];
}

export interface CompareSide extends Omit<CompareBenchmarkInfo, 'settingsSnapshot'> {
  headlineWithheld: boolean;
  headlineWithheldReason: string | null;
}

export interface BenchmarkComparison {
  format: typeof COMPARE_FORMAT;
  version: typeof COMPARE_VERSION;
  current: CompareSide;
  baseline: CompareSide;
  /** Null when either side has no recorded commit. */
  sameCommit: boolean | null;
  /** Same semantics fingerprint (suite, model, examples, data); null when either is missing. */
  sameSemantics: boolean | null;
  /** Dotted keys of `settings_snapshot` whose values differ (keys only). */
  settingsDifferences: string[];
  arms: ArmComparison[];
  unmatchedArms: { current: CompareArmIdentity[]; baseline: CompareArmIdentity[] };
}

// ─── Suite ──────────────────────────────────────────────────────────────────

/** Two benchmarks can be compared only on the same suite key and version. */
export function sameSuite(
  a: Pick<CompareBenchmarkInfo, 'suiteKey' | 'suiteVersion'>,
  b: Pick<CompareBenchmarkInfo, 'suiteKey' | 'suiteVersion'>,
): boolean {
  return a.suiteKey === b.suiteKey && String(a.suiteVersion) === String(b.suiteVersion);
}

// ─── Deltas ─────────────────────────────────────────────────────────────────

const isNum = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

function directionOf(delta: number, higherIsBetter: boolean): DeltaDirection {
  if (Math.abs(delta) < EPSILON) return 'same';
  return delta > 0 === higherIsBetter ? 'better' : 'worse';
}

/** A rate delta: within noise when the two Wilson 95% intervals overlap. */
export function rateDelta(
  baseline: { rate: number | null; interval: Interval | null } | null,
  current: { rate: number | null; interval: Interval | null } | null,
): MetricDelta {
  const b = baseline?.rate ?? null;
  const c = current?.rate ?? null;
  const out: MetricDelta = {
    kind: 'rate',
    higherIsBetter: true,
    baseline: b,
    current: c,
    delta: null,
    relativeChange: null,
    direction: 'not_comparable',
    withinNoise: false,
    baselineInterval: baseline?.interval ?? null,
    currentInterval: current?.interval ?? null,
  };
  if (!isNum(b) || !isNum(c)) return out;
  out.delta = c - b;
  out.relativeChange = Math.abs(b) < EPSILON ? null : out.delta / Math.abs(b);
  out.direction = directionOf(out.delta, true);
  out.withinNoise = out.direction === 'same' || intervalsOverlap(out.baselineInterval, out.currentInterval);
  return out;
}

/** A non-rate delta: within noise when the relative change is under 5% (a change from 0 is never noise). */
export function valueDelta(baseline: number | null | undefined, current: number | null | undefined, higherIsBetter: boolean): MetricDelta {
  const b = isNum(baseline) ? baseline : null;
  const c = isNum(current) ? current : null;
  const out: MetricDelta = {
    kind: 'value',
    higherIsBetter,
    baseline: b,
    current: c,
    delta: null,
    relativeChange: null,
    direction: 'not_comparable',
    withinNoise: false,
  };
  if (b === null || c === null) return out;
  out.delta = c - b;
  out.direction = directionOf(out.delta, higherIsBetter);
  if (out.direction === 'same') {
    out.relativeChange = Math.abs(b) < EPSILON ? null : 0;
    out.withinNoise = true;
  } else if (Math.abs(b) >= EPSILON) {
    out.relativeChange = out.delta / Math.abs(b);
    out.withinNoise = Math.abs(out.relativeChange) < RELATIVE_NOISE_THRESHOLD;
  }
  return out;
}

function allPassRate(g: ScorecardGroupMetrics | null): { rate: number | null; interval: Interval | null } | null {
  if (!g) return null;
  return { rate: g.allTrialsPass.share, interval: wilsonInterval(g.allTrialsPass.questions, g.allTrialsPass.of) };
}

/** Deltas of every compared metric between two groups (an arm, or an arm and a category). */
export function groupDeltas(baseline: ScorecardGroupMetrics | null, current: ScorecardGroupMetrics | null): GroupDeltas {
  const cost = valueDelta(baseline?.cost.perCorrectUsd, current?.cost.perCorrectUsd, false);
  cost.atLeast = { baseline: baseline?.cost.atLeast ?? false, current: current?.cost.atLeast ?? false };
  return {
    accuracy: rateDelta(baseline?.accuracy ?? null, current?.accuracy ?? null),
    allTrialsPass: rateDelta(allPassRate(baseline), allPassRate(current)),
    reliabilityScore: valueDelta(baseline?.reliabilityScore, current?.reliabilityScore, true),
    costPerCorrectUsd: cost,
    latencyMedianMs: valueDelta(baseline?.latency.medianMs, current?.latency.medianMs, false),
    medianLlmCalls: valueDelta(baseline?.medianLlmCalls, current?.medianLlmCalls, false),
    contextPackRecall: valueDelta(baseline?.meanRetrievalRecall, current?.meanRetrievalRecall, true),
  };
}

// ─── Arms ───────────────────────────────────────────────────────────────────

const labelKey = (label: string) => label.trim().toLowerCase();

/** Match arms by ref, then the rest by label (trimmed, case-insensitive). Order follows `current`. */
export function matchArms<T extends { ref: string; label: string }>(
  current: readonly T[],
  baseline: readonly T[],
): { matched: Array<ArmMatch<T>>; unmatched: { current: T[]; baseline: T[] } } {
  const pairs = new Map<T, { baseline: T; matchedBy: 'ref' | 'label' }>();
  const usedBaseline = new Set<T>();

  for (const c of current) {
    const b = baseline.find((x) => !usedBaseline.has(x) && x.ref === c.ref);
    if (b) {
      pairs.set(c, { baseline: b, matchedBy: 'ref' });
      usedBaseline.add(b);
    }
  }
  for (const c of current) {
    if (pairs.has(c)) continue;
    const b = baseline.find((x) => !usedBaseline.has(x) && labelKey(x.label) === labelKey(c.label));
    if (b) {
      pairs.set(c, { baseline: b, matchedBy: 'label' });
      usedBaseline.add(b);
    }
  }

  const matched: Array<ArmMatch<T>> = [];
  for (const c of current) {
    const p = pairs.get(c);
    if (p) matched.push({ current: c, baseline: p.baseline, matchedBy: p.matchedBy });
  }
  return {
    matched,
    unmatched: {
      current: current.filter((c) => !pairs.has(c)),
      baseline: baseline.filter((b) => !usedBaseline.has(b)),
    },
  };
}

// ─── Flipped questions ──────────────────────────────────────────────────────

/** A not-passing trial, preferring a fail, then an error, then anything else that did not pass. */
const NOT_PASS_PRIORITY: Array<TrialVerdict | null> = ['fail', 'error', 'skipped', null];

function pickTrial(trials: readonly CompareTrial[], passing: boolean): string | null {
  const sorted = [...trials].sort((a, b) => a.trialIndex - b.trialIndex || a.id.localeCompare(b.id));
  if (passing) return sorted.find((t) => t.verdict === 'pass')?.id ?? null;
  for (const v of NOT_PASS_PRIORITY) {
    const hit = sorted.find((t) => t.verdict === v);
    if (hit) return hit.id;
  }
  return null;
}

function cellsByQuestion(scorecard: Scorecard, armRef: string): Map<string, { category: string; cell: ScorecardMatrixCell }> {
  const out = new Map<string, { category: string; cell: ScorecardMatrixCell }>();
  for (const row of scorecard.matrix) {
    const cell = row.cells.find((c) => c.armRef === armRef);
    if (cell) out.set(row.questionId, { category: row.category, cell });
  }
  return out;
}

function trialsByQuestion(trials: readonly CompareTrial[], armRef: string): Map<string, CompareTrial[]> {
  const out = new Map<string, CompareTrial[]>();
  for (const t of trials) {
    if (t.armRef !== armRef) continue;
    const list = out.get(t.questionId);
    if (list) list.push(t);
    else out.set(t.questionId, [t]);
  }
  return out;
}

/**
 * Questions that flipped between the baseline arm and the current arm.
 * `fixed`: not all-pass in the baseline, all-pass now. `broken`: the reverse.
 * Only questions judged on both sides (matrix state other than `not_judged`) count.
 */
export function flippedQuestions(
  current: { scorecard: Scorecard; trials: readonly CompareTrial[]; armRef: string },
  baseline: { scorecard: Scorecard; trials: readonly CompareTrial[]; armRef: string },
): { compared: number; fixed: FlippedQuestion[]; broken: FlippedQuestion[] } {
  const cur = cellsByQuestion(current.scorecard, current.armRef);
  const base = cellsByQuestion(baseline.scorecard, baseline.armRef);
  const curTrials = trialsByQuestion(current.trials, current.armRef);
  const baseTrials = trialsByQuestion(baseline.trials, baseline.armRef);
  const fixed: FlippedQuestion[] = [];
  const broken: FlippedQuestion[] = [];
  let compared = 0;

  for (const [questionId, c] of cur) {
    const b = base.get(questionId);
    if (!b || c.cell.state === 'not_judged' || b.cell.state === 'not_judged') continue;
    compared += 1;
    const nowAll = c.cell.state === 'all';
    const wasAll = b.cell.state === 'all';
    if (nowAll === wasAll) continue;
    const flip: FlippedQuestion = {
      questionId,
      category: c.category,
      currentTrialId: pickTrial(curTrials.get(questionId) ?? [], nowAll),
      baselineTrialId: pickTrial(baseTrials.get(questionId) ?? [], wasAll),
    };
    (nowAll ? fixed : broken).push(flip);
  }
  const byId = (a: FlippedQuestion, b: FlippedQuestion) => a.questionId.localeCompare(b.questionId);
  return { compared, fixed: fixed.sort(byId), broken: broken.sort(byId) };
}

// ─── Settings ───────────────────────────────────────────────────────────────

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Leaves of an object as dotted paths; arrays and scalars are leaves. */
function flatten(value: unknown, prefix: string, out: Map<string, string>): void {
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0 && prefix) out.set(prefix, '{}');
    for (const key of keys) flatten(value[key], prefix ? `${prefix}.${key}` : key, out);
    return;
  }
  if (prefix) out.set(prefix, stableStringify(value));
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(',')}}`;
  }
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

/** Dotted keys whose values differ between two settings snapshots (present on one side only counts). Sorted. */
export function diffSettingsKeys(baseline: unknown, current: unknown): string[] {
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  flatten(baseline ?? {}, '', a);
  flatten(current ?? {}, '', b);
  const keys = new Set([...a.keys(), ...b.keys()]);
  return [...keys].filter((k) => a.get(k) !== b.get(k)).sort();
}

// ─── The comparison ─────────────────────────────────────────────────────────

function side(input: CompareSideInput): CompareSide {
  const { settingsSnapshot: _snapshot, ...rest } = input.benchmark;
  return {
    ...rest,
    headlineWithheld: input.scorecard.health.headlineWithheld,
    headlineWithheldReason: input.scorecard.health.reason,
  };
}

const sameOrNull = (a: string | null, b: string | null): boolean | null => (a && b ? a === b : null);

/** The comparison of `current` against `baseline`. The caller has checked `sameSuite`. */
export function compareBenchmarks(input: { current: CompareSideInput; baseline: CompareSideInput }): BenchmarkComparison {
  const { current, baseline } = input;
  const identity = (a: { ref: string; label: string; mode: ArmMode }): CompareArmIdentity => ({
    ref: a.ref,
    label: a.label,
    mode: a.mode,
  });
  const curArms = current.scorecard.arms;
  const baseArms = baseline.scorecard.arms;
  const { matched, unmatched } = matchArms(curArms, baseArms);

  const arms: ArmComparison[] = matched.map((m) => {
    const categoryNames = [
      ...m.current.categories.map((c) => c.category),
      ...m.baseline.categories.map((c) => c.category).filter((name) => !m.current.categories.some((c) => c.category === name)),
    ];
    const categories: CategoryComparison[] = categoryNames.map((category) => {
      const c = m.current.categories.find((x) => x.category === category) ?? null;
      const b = m.baseline.categories.find((x) => x.category === category) ?? null;
      return { category, inCurrent: !!c, inBaseline: !!b, deltas: groupDeltas(b, c) };
    });
    const flips = flippedQuestions(
      { scorecard: current.scorecard, trials: current.trials, armRef: m.current.ref },
      { scorecard: baseline.scorecard, trials: baseline.trials, armRef: m.baseline.ref },
    );
    return {
      current: identity(m.current),
      baseline: identity(m.baseline),
      matchedBy: m.matchedBy,
      deltas: groupDeltas(m.baseline, m.current),
      categories,
      comparedQuestions: flips.compared,
      flipped: { fixed: flips.fixed, broken: flips.broken },
    };
  });

  return {
    format: COMPARE_FORMAT,
    version: COMPARE_VERSION,
    current: side(current),
    baseline: side(baseline),
    sameCommit: sameOrNull(current.benchmark.commit, baseline.benchmark.commit),
    sameSemantics: sameOrNull(current.benchmark.semanticsFingerprint, baseline.benchmark.semanticsFingerprint),
    settingsDifferences: diffSettingsKeys(baseline.benchmark.settingsSnapshot, current.benchmark.settingsSnapshot),
    arms,
    unmatchedArms: { current: unmatched.current.map(identity), baseline: unmatched.baseline.map(identity) },
  };
}
