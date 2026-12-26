import { z } from 'zod';
import { component, dateTime, pageOf } from '../../openapi/response-schema';

export const AnswerEvidenceSummarySchema = component(
  'AnswerEvidenceSummary',
  z.object({
    datasets: z.array(z.string()),
    concepts: z.array(z.string()),
    metrics: z.array(z.string()),
    queryCount: z.number(),
    rowCount: z.number().nullable(),
    timeWindow: z.string().nullable(),
    grain: z.string().nullable(),
    verification: z.string().nullable(),
    findings: z.array(z.string()).describe('Names of evidence checks whose outcome was not ok or not applicable.'),
  }).describe('A short summary of the evidence receipt for the review queue, built in code.'),
);

export const AnswerReviewPersonSchema = component(
  'AnswerReviewPerson',
  z.object({
    id: z.string(),
    displayName: z.string().nullable(),
  }),
);

export const AnswerReviewSchema = component(
  'AnswerReview',
  z.object({
    messageId: z.string(),
    chatId: z.string(),
    ontologyId: z.string(),
    rootCause: z.enum(['other', 'wrong_dataset', 'missing_concept', 'wrong_concept_mapping', 'missing_join', 'wrong_join', 'wrong_metric', 'wrong_filter_or_date', 'wrong_sql', 'wrong_explanation', 'should_have_refused', 'should_have_asked', 'data_problem']),
    expectedOutcome: z.enum(['answer', 'clarification', 'cannot_answer']).nullable(),
    expectedDatasets: z.array(z.string()),
    expectedConcepts: z.array(z.string()),
    correctedSql: z.string().nullable(),
    correctedSqlCheckedAt: dateTime().nullable().describe('When the warehouse accepted the SQL in a dry run; null without SQL, or when the statement cannot be dry-run or does not tell which connection of the model it reads.'),
    note: z.string().nullable(),
    keepTraces: z.boolean(),
    keepTracesSetAt: dateTime().nullable(),
    createdBy: AnswerReviewPersonSchema.nullable(),
    updatedBy: AnswerReviewPersonSchema.nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }).describe('Response of GET and PUT .../answer-reviews/:messageId, and `review` of a queue item.'),
);

export const CanSaveVerifiedSchema = component(
  'CanSaveVerified',
  z.object({
    allowed: z.boolean(),
    reason: z
      .enum(['already_verified', 'not_finished', 'verification_failed', 'cross_connection', 'no_sql'])
      .nullable()
      .describe('Why not. `already_verified`: an active verified query was saved from this answer; a disabled one does not count.'),
    sql: z.string().nullable(),
  }).describe('Whether the answer has a query that can be saved as a verified query. It does not say whether you may save one.'),
);

export const AnswerFeedbackQueueItemSchema = component(
  'AnswerFeedbackQueueItem',
  z.object({
    id: z.string(),
    chatId: z.string(),
    messageId: z.string(),
    ontologyId: z.string(),
    rating: z.enum(['up', 'down']),
    reason: z.enum(['wrong_number', 'wrong_data', 'misunderstood', 'incomplete', 'other']).nullable(),
    comment: z.string().nullable(),
    reviewRequested: z.boolean(),
    reviewStatus: z.enum(['none', 'open', 'resolved', 'dismissed']),
    question: z.string().nullable(),
    sql: z.string().nullable().describe('The last query that ran, to show it. To save one, use `canSaveVerified.sql`.'),
    canSaveVerified: CanSaveVerifiedSchema,
    evidenceSummary: AnswerEvidenceSummarySchema.nullable(),
    outcome: z.enum(['error', 'answer', 'clarification', 'cannot_answer', 'stopped']),
    user: z.object({
      id: z.string(),
      displayName: z.string().nullable(),
    }).nullable(),
    resolvedBy: z.object({
      id: z.string(),
      displayName: z.string().nullable(),
    }).nullable(),
    resolvedAt: dateTime().nullable(),
    review: AnswerReviewSchema.nullable().describe("The reviewers' diagnosis of the answer; null when there is none."),
    tracesPurged: z.boolean().describe("Retention already deleted the answer's traces: keeping them now has nothing to keep."),
    messageCreatedAt: dateTime(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const AnswerFeedbackPageSchema = component(
  'AnswerFeedbackPage',
  z.object({
    ...pageOf(AnswerFeedbackQueueItemSchema),
  }),
);

export const AnswerFeedbackSchema = component(
  'AnswerFeedback',
  z.object({
    id: z.string(),
    messageId: z.string(),
    chatId: z.string(),
    ontologyId: z.string(),
    createdAt: dateTime(),
    rating: z.enum(['up', 'down']),
    reason: z.enum(['wrong_number', 'wrong_data', 'misunderstood', 'incomplete', 'other']).nullable(),
    comment: z.string().nullable(),
    reviewRequested: z.boolean(),
    reviewStatus: z.enum(['none', 'open', 'resolved', 'dismissed']),
    updatedAt: dateTime(),
  }).describe('Response of PUT .../feedback.'),
);

export const OwnFeedbackSchema = component(
  'OwnFeedback',
  AnswerFeedbackSchema.omit({ id: true, messageId: true, chatId: true, ontologyId: true, createdAt: true }),
);
