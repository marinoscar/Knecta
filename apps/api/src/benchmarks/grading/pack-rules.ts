/**
 * Grading rules of the `rows` check (BM.21, #258; docs/specs/BENCHMARKS.md
 * §4.6 and §8.2).
 *
 * Knecta's own rule (`knecta`, `compareResultSets`) ignores column order and
 * extra columns and compares numbers with a tolerance. A public pack keeps
 * its publisher's rule where it differs, so a figure can be set beside the
 * published ones; the rule is named in the benchmark config and the scorecard.
 */
import { compareResultSets, normalizeValue, type CompareResult } from './compare';
import type { ResultSet } from './types';

export const GRADING_RULE_NAMES = ['knecta', 'bird_ex', 'livesqlbench_soft_ex'] as const;
export type GradingRuleName = (typeof GRADING_RULE_NAMES)[number];

export interface GradingRuleInfo {
  name: GradingRuleName;
  title: string;
  description: string;
}

export const GRADING_RULES: Record<GradingRuleName, GradingRuleInfo> = {
  knecta: {
    name: 'knecta',
    title: 'Knecta rows rule',
    description:
      'Rows compared as a multiset (in order when the question says so); column order and extra columns ignored; numbers equal within a relative tolerance of 1e-6.',
  },
  bird_ex: {
    name: 'bird_ex',
    title: 'BIRD execution accuracy (EX)',
    description:
      "BIRD's EX: the set of result rows of the final SQL equals the set of rows of the gold SQL. Row order and duplicate rows are ignored; column order and column count count; values must be equal (no tolerance).",
  },
  livesqlbench_soft_ex: {
    name: 'livesqlbench_soft_ex',
    title: 'LiveSQLBench soft EX (SELECT tasks)',
    description:
      'LiveSQLBench soft execution match for SELECT-only tasks: numbers rounded to 2 decimals; rows compared as a list when the task says order matters, else as a set. Column order counts.',
  },
};

export function gradingRuleInfo(name: GradingRuleName | null | undefined): GradingRuleInfo {
  return GRADING_RULES[name ?? 'knecta'] ?? GRADING_RULES.knecta;
}

type Value = string | number | boolean | null;

function key(row: Value[]): string {
  return JSON.stringify(row);
}

function round2(v: Value): Value {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : v;
}

/**
 * Compare a reference result and an actual result with a named rule. The
 * reason strings follow `compareResultSets` (`row count differs`, `column
 * count differs`, `order matters`), so `mismatchKindOf` reads them; they
 * never quote a value.
 */
export function compareWithRule(
  rule: GradingRuleName | null | undefined,
  expected: ResultSet,
  actual: ResultSet,
  options: { orderMatters?: boolean; tolerance?: number } = {},
): CompareResult {
  if (!rule || rule === 'knecta') return compareResultSets(expected, actual, options);

  const exp = expected.rows.map((r) => r.map(normalizeValue));
  const act = actual.rows.map((r) => r.map(normalizeValue));
  const width = (rows: Value[][], set: ResultSet) => (rows[0]?.length ?? set.columns.length);
  if (exp.length > 0 && act.length > 0 && width(exp, expected) !== width(act, actual)) {
    return { equal: false, reason: `column count differs: expected ${width(exp, expected)}, got ${width(act, actual)}` };
  }

  if (rule === 'bird_ex') {
    const e = new Set(exp.map(key));
    const a = new Set(act.map(key));
    if (e.size !== a.size) return { equal: false, reason: `row count differs: expected ${e.size} distinct rows, got ${a.size}` };
    for (const k of e) if (!a.has(k)) return { equal: false, reason: 'an expected row is missing' };
    return { equal: true, reason: null };
  }

  // livesqlbench_soft_ex
  const er = exp.map((r) => r.map(round2));
  const ar = act.map((r) => r.map(round2));
  if (options.orderMatters) {
    if (er.length !== ar.length) return { equal: false, reason: `row count differs: expected ${er.length}, got ${ar.length}` };
    for (let i = 0; i < er.length; i++) {
      if (key(er[i]) !== key(ar[i])) {
        const sameSet = new Set(er.map(key));
        const inSet = ar.every((r) => sameSet.has(key(r)));
        return { equal: false, reason: inSet ? 'rows differ in order (order matters)' : 'an expected row is missing' };
      }
    }
    return { equal: true, reason: null };
  }
  const e = new Set(er.map(key));
  const a = new Set(ar.map(key));
  if (e.size !== a.size) return { equal: false, reason: `row count differs: expected ${e.size} distinct rows, got ${a.size}` };
  for (const k of e) if (!a.has(k)) return { equal: false, reason: 'an expected row is missing' };
  return { equal: true, reason: null };
}
