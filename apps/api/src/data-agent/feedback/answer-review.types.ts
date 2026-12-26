/**
 * Answer review (DIAG2.3, #545): shapes and pure helpers.
 *
 * A reviewer (`ontologies:write`) records what the right answer was and why
 * the agent missed it: one review per assistant message, shared by every
 * reviewer. It is separate from the chat owner's rating
 * (`answer-feedback.types.ts`) and never creates or changes a verified query.
 *
 * The note and the corrected SQL are user text: never logged or audited.
 *
 * The web types mirror these in apps/web/src/types/index.ts.
 */

import type { Prisma } from '@prisma/client';

export const ANSWER_REVIEW_CAUSES = [
  'wrong_dataset',
  'missing_concept',
  'wrong_concept_mapping',
  'missing_join',
  'wrong_join',
  'wrong_metric',
  'wrong_filter_or_date',
  'wrong_sql',
  'wrong_explanation',
  'should_have_refused',
  'should_have_asked',
  'data_problem',
  'other',
] as const;
export type AnswerReviewCause = (typeof ANSWER_REVIEW_CAUSES)[number];

export const ANSWER_REVIEW_OUTCOMES = ['answer', 'clarification', 'cannot_answer'] as const;
export type AnswerReviewOutcome = (typeof ANSWER_REVIEW_OUTCOMES)[number];

export const ANSWER_REVIEW_NAMES_MAX = 20;
export const ANSWER_REVIEW_NAME_LENGTH_MAX = 500;
export const ANSWER_REVIEW_SQL_MAX = 20_000;
export const ANSWER_REVIEW_NOTE_MAX = 2_000;

export interface AnswerReviewPerson {
  id: string;
  displayName: string | null;
}

/** Response of GET and PUT .../answer-reviews/:messageId, and `review` of a queue item. */
export interface AnswerReviewView {
  messageId: string;
  chatId: string;
  ontologyId: string;
  rootCause: AnswerReviewCause;
  expectedOutcome: AnswerReviewOutcome | null;
  expectedDatasets: string[];
  expectedConcepts: string[];
  correctedSql: string | null;
  /** When the warehouse accepted the SQL in a dry run; null without SQL, or when the statement cannot be dry-run or does not tell which connection of the model it reads. */
  correctedSqlCheckedAt: Date | null;
  note: string | null;
  keepTraces: boolean;
  keepTracesSetAt: Date | null;
  createdBy: AnswerReviewPerson | null;
  updatedBy: AnswerReviewPerson | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What a stored review is read with, for `toAnswerReviewView`. */
export const ANSWER_REVIEW_INCLUDE = {
  createdBy: { select: { id: true, displayName: true } },
  updatedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.DataAgentAnswerReviewInclude;

type ReviewRow = Prisma.DataAgentAnswerReviewGetPayload<{ include: typeof ANSWER_REVIEW_INCLUDE }>;

export function toAnswerReviewView(row: ReviewRow): AnswerReviewView {
  const person = (p: { id: string; displayName: string | null } | null) => (p ? { id: p.id, displayName: p.displayName ?? null } : null);
  return {
    messageId: row.messageId,
    chatId: row.chatId,
    ontologyId: row.ontologyId,
    rootCause: row.rootCause,
    expectedOutcome: row.expectedOutcome,
    expectedDatasets: row.expectedDatasets,
    expectedConcepts: row.expectedConcepts,
    correctedSql: row.correctedSql,
    correctedSqlCheckedAt: row.correctedSqlCheckedAt,
    note: row.note,
    keepTraces: row.keepTraces,
    keepTracesSetAt: row.keepTracesSetAt,
    createdBy: person(row.createdBy),
    updatedBy: person(row.updatedBy),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** 409 code: benchmark trial chats take no review. */
export const BENCHMARK_CHAT_NO_REVIEW = 'BENCHMARK_CHAT_NO_REVIEW';
/** 422 code: a name is unknown or the corrected SQL did not pass; `details.problems` says which. */
export const REVIEW_INVALID = 'REVIEW_INVALID';

export type AnswerReviewProblem =
  | { field: 'expectedDatasets'; code: 'UNKNOWN_DATASET'; value: string }
  | { field: 'expectedConcepts'; code: 'UNKNOWN_CONCEPT'; value: string }
  /** `message` is for the reviewer only: it can quote the SQL. */
  | { field: 'correctedSql'; code: 'SQL_NOT_READ_ONLY' | 'SQL_CHECK_FAILED' | 'SQL_CROSS_SOURCE'; message: string };

/** Dataset names of a stored semantic model document (`semantic_models.model`); none when it has another shape. */
export function datasetNamesOf(model: unknown): Set<string> {
  const roots = (model as { semantic_model?: unknown } | null | undefined)?.semantic_model;
  const out = new Set<string>();
  for (const root of Array.isArray(roots) ? roots : []) {
    for (const dataset of Array.isArray(root?.datasets) ? root.datasets : []) {
      if (typeof dataset?.name === 'string') out.add(dataset.name);
    }
  }
  return out;
}
