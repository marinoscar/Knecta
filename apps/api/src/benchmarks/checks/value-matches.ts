/**
 * Value index matches (BM.7, #244; docs/specs/BENCHMARKS.md §7): precision
 * and recall of `ValueIndexService.matchQuestion` against the pack's labelled
 * value phrases. Pure.
 *
 * Results name the expected dataset and field, counts and match types only:
 * never a stored value or the phrase (both are warehouse data).
 */
import type { ValueMatch } from '../../ontologies/value-index/value-index.types';
import type { BenchmarkValuePhrase } from '../suites/value-phrases';
import {
  CHECK_NAMES,
  type CheckQuestionResult,
  type CheckResult,
  checkOutcome,
  counts,
  round,
} from './check-types';

export interface ValuePhraseInput {
  phrase: BenchmarkValuePhrase;
  /** What `matchQuestion` returned for `phrase.question`, or null when it threw. */
  matches: ValueMatch[] | null;
  error?: string;
  durationMs?: number;
}

/** A match is correct when it names the labelled dataset, field and exact stored value. */
export function isExpectedMatch(phrase: BenchmarkValuePhrase, m: ValueMatch): boolean {
  return m.dataset === phrase.dataset && m.field === phrase.field && m.value === phrase.value;
}

export function gradeValuePhrase(input: ValuePhraseInput): CheckQuestionResult {
  const { phrase, matches } = input;
  const expected = `${phrase.dataset}.${phrase.field}`;
  if (!matches) {
    return {
      questionId: phrase.id,
      outcome: 'inconclusive',
      detail: `matchQuestion could not run: ${input.error ?? 'unknown error'}`,
      data: { expected },
    };
  }
  const correct = matches.filter((m) => isExpectedMatch(phrase, m));
  const found = correct.length > 0;
  const data = {
    expected,
    matches: matches.length,
    correctMatches: correct.length,
    matchTypes: [...new Set(matches.map((m) => m.matchType))].sort(),
    matchedFields: [...new Set(matches.map((m) => `${m.dataset}.${m.field}`))].sort(),
    ...(found ? { matchType: correct[0].matchType } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
  };
  return {
    questionId: phrase.id,
    outcome: found ? 'passed' : 'failed',
    detail: found
      ? `Expected value of ${expected} found (${correct[0].matchType}); ${matches.length} match(es) in all`
      : matches.length === 0
        ? `No match; expected a value of ${expected}`
        : `Expected value of ${expected} not among ${matches.length} match(es)`,
    data,
  };
}

/**
 * Recall: share of phrases whose labelled value was returned. Precision:
 * share of all returned matches that are a labelled value (null when nothing
 * matched).
 */
export function summarizeValueMatches(perQuestion: CheckQuestionResult[], durationMs?: number): CheckResult {
  const graded = perQuestion.filter((q) => q.outcome === 'passed' || q.outcome === 'failed');
  const sum = (key: string) => graded.reduce((acc, q) => acc + Number((q.data as Record<string, unknown>)[key] ?? 0), 0);
  const matches = sum('matches');
  const correct = sum('correctMatches');
  const { total, passed } = counts(perQuestion);
  const outcome = checkOutcome(perQuestion);
  const inconclusive = perQuestion.filter((q) => q.outcome === 'inconclusive').length;
  return {
    name: CHECK_NAMES.valueIndexMatches,
    outcome,
    total,
    passed,
    ...(outcome === 'inconclusive'
      ? { reason: graded.length === 0 ? 'No phrase could be checked' : `${inconclusive} phrase(s) could not be checked` }
      : {}),
    metrics: {
      phrases: graded.length,
      recall: graded.length > 0 ? round(graded.filter((q) => q.outcome === 'passed').length / graded.length) : null,
      precision: matches > 0 ? round(correct / matches) : null,
      matches,
      correctMatches: correct,
      inconclusive,
    },
    ...(durationMs !== undefined ? { durationMs } : {}),
    perQuestion,
  };
}
