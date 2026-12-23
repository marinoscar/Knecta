// The words and rules of an answer review (DIAG2.3, #545), shared by the form
// and the compact view on a review queue item.
import type { AnswerReview, AnswerReviewCause, AnswerReviewOutcome, AnswerReviewPayload, AnswerReviewProblem } from '../../types';
import { ApiError } from '../../services/api';

export const REVIEW_MAX_NAMES = 20;
export const REVIEW_MAX_SQL = 20_000;
export const REVIEW_MAX_NOTE = 2_000;

export const REVIEW_CAUSES: { value: AnswerReviewCause; label: string; hint: string }[] = [
  { value: 'wrong_dataset', label: 'Wrong dataset', hint: 'It read a table that does not hold this information.' },
  { value: 'missing_concept', label: 'Missing concept', hint: 'The business term in the question is not in the ontology.' },
  { value: 'wrong_concept_mapping', label: 'Concept points to the wrong data', hint: 'The concept exists, but it is mapped to the wrong dataset or field.' },
  { value: 'missing_join', label: 'Missing join', hint: 'The tables are related, but the model does not declare how.' },
  { value: 'wrong_join', label: 'Wrong join', hint: 'It combined the tables in the wrong way.' },
  { value: 'wrong_metric', label: 'Wrong metric', hint: 'It calculated the number with the wrong formula.' },
  { value: 'wrong_filter_or_date', label: 'Wrong filter or dates', hint: 'It kept or left out the wrong rows, or used the wrong period.' },
  { value: 'wrong_sql', label: 'Other SQL mistake', hint: 'The right data and joins, but the query itself is wrong.' },
  { value: 'wrong_explanation', label: 'Wrong explanation', hint: 'The data is right, but the text says something else.' },
  { value: 'should_have_refused', label: 'Should have said it cannot answer', hint: 'The data cannot answer this question.' },
  { value: 'should_have_asked', label: 'Should have asked first', hint: 'The question can mean more than one thing.' },
  { value: 'data_problem', label: 'Problem in the data', hint: 'The query is right, but the data is wrong or incomplete.' },
  { value: 'other', label: 'Something else', hint: 'None of the above. Say what in the note.' },
];

export const causeLabel = (cause: AnswerReviewCause): string => REVIEW_CAUSES.find((c) => c.value === cause)?.label ?? cause;

export const REVIEW_OUTCOMES: { value: AnswerReviewOutcome; label: string }[] = [
  { value: 'answer', label: 'Answer the question' },
  { value: 'clarification', label: 'Ask a clarifying question' },
  { value: 'cannot_answer', label: 'Say it cannot answer' },
];

export interface ReviewFormValues {
  rootCause: AnswerReviewCause | '';
  expectedOutcome: AnswerReviewOutcome | '';
  expectedDatasets: string[];
  expectedConcepts: string[];
  correctedSql: string;
  note: string;
  keepTraces: boolean;
}

export function toFormValues(review: AnswerReview | null): ReviewFormValues {
  return {
    rootCause: review?.rootCause ?? '',
    expectedOutcome: review?.expectedOutcome ?? '',
    expectedDatasets: review?.expectedDatasets ?? [],
    expectedConcepts: review?.expectedConcepts ?? [],
    correctedSql: review?.correctedSql ?? '',
    note: review?.note ?? '',
    keepTraces: review?.keepTraces ?? false,
  };
}

/** The whole review: PUT replaces everything, so nothing is left out. */
export function toPayload(values: ReviewFormValues, rootCause: AnswerReviewCause): AnswerReviewPayload {
  return {
    rootCause,
    expectedOutcome: values.expectedOutcome || null,
    expectedDatasets: values.expectedDatasets,
    expectedConcepts: values.expectedConcepts,
    correctedSql: values.correctedSql.trim() || null,
    note: values.note.trim() || null,
    keepTraces: values.keepTraces,
  };
}

/** The fields in the order they appear, so the first one with a problem gets the focus. */
export const REVIEW_FIELDS = ['rootCause', 'expectedOutcome', 'expectedDatasets', 'expectedConcepts', 'correctedSql', 'note', 'keepTraces'] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];
/** What to say beside each field, and the unknown names to mark in a list. */
export type ReviewFieldErrors = Partial<Record<ReviewField, { text: string; names?: string[] }>>;

const listed = (names: string[]) => names.map((n) => `“${n}”`).join(', ');

/** The checks the form makes itself before it sends anything. */
export function localErrors(values: ReviewFormValues): ReviewFieldErrors {
  const errors: ReviewFieldErrors = {};
  if (!values.rootCause) errors.rootCause = { text: 'Choose what went wrong.' };
  if (values.correctedSql.trim().length > REVIEW_MAX_SQL) errors.correctedSql = { text: `The SQL can have at most ${REVIEW_MAX_SQL.toLocaleString('en-US')} characters.` };
  if (values.note.trim().length > REVIEW_MAX_NOTE) errors.note = { text: `The note can have at most ${REVIEW_MAX_NOTE.toLocaleString('en-US')} characters.` };
  return errors;
}

function problemText(field: ReviewField, problems: AnswerReviewProblem[]): string {
  const names = problems.flatMap((p) => (p.value ? [p.value] : []));
  const first = problems[0];
  switch (first.code) {
    case 'UNKNOWN_DATASET':
      return `Not a dataset of this ontology: ${listed(names)}. Remove it or choose another.`;
    case 'UNKNOWN_CONCEPT':
      return `Not a concept of this ontology: ${listed(names)}. Remove it or choose another.`;
    case 'SQL_NOT_READ_ONLY':
      return 'The SQL must be one read-only statement (SELECT or WITH).';
    case 'SQL_CHECK_FAILED':
      return first.message ? `The dry run on the warehouse failed: ${first.message}` : 'The dry run on the warehouse failed.';
    // Only of a model with several connections (#648).
    case 'SQL_CROSS_SOURCE':
      return 'This SQL reads tables of several connections, and no one connection can run it. Use tables of only one, or leave the SQL out.';
    default:
      return first.message ?? (field === 'correctedSql' ? 'This SQL was not accepted.' : 'This value was not accepted.');
  }
}

/** The problems of a 422 `REVIEW_INVALID` by field; null for any other error, or when no problem names a field of the form. */
export function fieldErrorsOf(err: unknown): ReviewFieldErrors | null {
  if (!(err instanceof ApiError) || err.status !== 422) return null;
  const problems = (err.details as { problems?: AnswerReviewProblem[] } | undefined)?.problems;
  if (!Array.isArray(problems)) return null;
  const errors: ReviewFieldErrors = {};
  for (const field of REVIEW_FIELDS) {
    // `expectedDatasets.2` is about the list too.
    const own = problems.filter((p) => String(p.field).split(/[.[]/)[0] === field);
    if (own.length > 0) errors[field] = { text: problemText(field, own), names: own.flatMap((p) => (p.value ? [p.value] : [])) };
  }
  return Object.keys(errors).length > 0 ? errors : null;
}
