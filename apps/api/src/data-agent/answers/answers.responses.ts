import { z } from 'zod';
import { component, dateTime, pageOf } from '../../openapi/response-schema';
import { DataAgentMessageSchema } from '../data-agent.responses';
import { DIAGNOSTIC_MODES, DIAGNOSTIC_OUTCOMES, type DiagnosticOutcome } from '../diagnostics/outcome';
import { DIAGNOSTIC_SIGNAL_CODES } from '../diagnostics/types';
import {
  ANSWER_FEEDBACK_RATINGS,
  ANSWER_FEEDBACK_REASONS,
  ANSWER_FEEDBACK_REVIEW_STATUSES,
} from '../feedback/answer-feedback.types';
import { AnswerReviewSchema, CanSaveVerifiedSchema } from '../feedback/feedback.responses';

export const AnswerSummarySchema = component(
  'AnswerSummary',
  z.object({
    messageId: z.string(),
    chatId: z.string(),
    userId: z.string().describe('The owner of the chat.'),
    userName: z.string().nullable().describe('Their display name, never an email; null when there is none.'),
    createdAt: dateTime(),
    question: z.string().nullable().describe('The last message of the user before the answer; a reply to a clarification comes with the question it completes. Null when there is none.'),
    followUp: z.boolean().describe('The message of the user is not the first of its chat, as for a reply to a clarification.'),
    mode: z.enum(DIAGNOSTIC_MODES),
    outcome: z.enum(DIAGNOSTIC_OUTCOMES),
    status: z.string(),
    tier: z.string().nullable(),
    durationMs: z.number().nullable(),
    llmCalls: z.number().nullable(),
    tokens: z.object({
      prompt: z.number(),
      completion: z.number(),
      total: z.number(),
    }).nullable().describe('Null when the answer recorded none.'),
    provider: z.string().nullable(),
    modelName: z.string().nullable().describe('The display name, at that time, of the model that answered; null when it was not recorded.'),
    model: z.string().nullable().describe('The name at the provider of the default model of the run; null when it was not recorded.'),
    models: z.array(z.string()).describe('Every model the run used, sorted; empty when none was recorded.'),
    rating: z.enum(ANSWER_FEEDBACK_RATINGS).nullable().describe('`down` when any feedback on the answer is down, else `up` when any is up, else null.'),
    reason: z.enum(ANSWER_FEEDBACK_REASONS).nullable().describe('The reason of the newest `down` feedback.'),
    reviewRequested: z.boolean(),
    reviewOpen: z.boolean(),
    verified: z.enum(['saved', 'matched']).nullable().describe('`saved`: an active verified query was saved from this answer; `matched`: the answer used a verified query.'),
    verifiedQueryId: z.string().nullable(),
    signals: z.array(z.enum(DIAGNOSTIC_SIGNAL_CODES)).describe('The distinct signal codes of the answer, in the stored order.'),
  }).describe('One finished answer of the Data Agent. A value that was not recorded is null, never 0.'),
);

export const AnswerSummaryPageSchema = component(
  'AnswerSummaryPage',
  z.object({
    ...pageOf(AnswerSummarySchema),
    historyFrom: dateTime().nullable().describe(
      'Answers created before this time are left out, unless a review keeps them (`keepTraces`). ' +
      'Null when the history (`dataAgent.diagnostics.retentionDays`) does not cut the period.',
    ),
  }),
);

export const AnswersSummarySchema = component(
  'AnswersSummary',
  z.object({
    answers: z.number(),
    rated: z.number(),
    helpful: z.number(),
    notRight: z.number(),
    openReviews: z.number(),
    cannotAnswer: z.number(),
    toVerify: z.number().describe('Helpful answers that are not verified yet and can be saved as a verified query: what the list returns for `outcome=answer&rating=up&verified=no&savable=yes`.'),
  }).describe('Counts of answers, not of ratings: an answer with any `down` counts as not right.'),
);

export const AnswersInsightsSchema = component(
  'AnswersInsights',
  z.object({
    period: z.object({ from: dateTime(), to: dateTime() }).describe('The period that was counted: `from` inclusive, moved to the start of the history when it was earlier, `to` exclusive. Older answers that a review keeps are counted when they are in the period asked for. With `allTime`, `from` is the oldest answer counted; without answers it equals `to`.'),
    timeZone: z.string().describe('The zone ISO weeks are cut in: the `timeZone` asked for, else `UTC`.'),
    truncated: z.boolean().describe('The period has more answers than are read, and the figures cover the newest.'),
    totals: z.object({
      answers: z.number(),
      rated: z.number(),
      helpful: z.number(),
      notRight: z.number(),
      openReviews: z.number(),
      toVerify: z.number().describe('Helpful answers that are not verified yet and can be saved as a verified query, as in the summary.'),
      verifiedQueries: z.number().describe('Active verified queries of the ontology, whatever the period.'),
      medianDurationMs: z.number().nullable(),
      tokensPerAnswer: z.number().nullable().describe('The average of the answers that recorded tokens.'),
      tokensTotal: z.number(),
    }),
    outcomes: z.object(
      Object.fromEntries(DIAGNOSTIC_OUTCOMES.map((o) => [o, z.number()])) as Record<DiagnosticOutcome, z.ZodNumber>,
    ),
    weekly: z.array(z.object({
      weekStart: z.string().describe('The Monday of the ISO week in `timeZone`, as a calendar day of that zone (YYYY-MM-DD).'),
      helpful: z.number(),
      notRight: z.number(),
    })).describe('Oldest first, by the time of the answer; a week with no rated answer has zeros. Before the start of the history only the weeks of rated answers that a review keeps are listed.'),
    reasons: z.array(z.object({
      reason: z.enum(ANSWER_FEEDBACK_REASONS),
      count: z.number(),
    })).describe('Every reason, most first.'),
    datasets: z.array(z.object({
      dataset: z.string(),
      answers: z.number(),
      rated: z.number(),
      helpful: z.number(),
      verifiedQueries: z.number().nullable().describe('Active verified queries that read it; null when the semantic model does not have the dataset.'),
    })).describe('An answer counts under each dataset it read, so the rows can add up to more than the total.'),
    models: z.array(z.object({
      provider: z.string().nullable(),
      model: z.string().nullable(),
      modelName: z.string().nullable().describe('The display name of the registered model; null when these answers recorded none, or more than one.'),
      answers: z.number(),
      rated: z.number(),
      helpful: z.number(),
      medianDurationMs: z.number().nullable(),
      tokensPerAnswer: z.number().nullable(),
    })).describe('By provider and default model; the answers that recorded no model are one row with nulls.'),
    cannotAnswer: z.array(z.object({
      topic: z.string().describe('The name of a missing concept, or a reason code.'),
      kind: z.enum(['concept', 'reason']),
      questions: z.number(),
      people: z.number().describe('Distinct owners of the chats.'),
    })),
  }).describe('Counts of answers, not of ratings: an answer with any `down` counts as not right.'),
);

export const AnswerDetailSchema = component(
  'AnswerDetail',
  z.object({
    fullAccess: z.boolean().describe('The caller read the answer with administrator access (`data_agent:diagnostics`, while Answers is on). When false, as for a reviewer, `conversation` can leave answers out, and `message.metadata` has no `diagnostics` or `activity` unless the chat is the caller\'s own.'),
    summary: AnswerSummarySchema,
    question: z.string().nullable(),
    message: DataAgentMessageSchema,
    feedback: z.array(z.object({
      userId: z.string(),
      userName: z.string().nullable(),
      rating: z.enum(ANSWER_FEEDBACK_RATINGS),
      reason: z.enum(ANSWER_FEEDBACK_REASONS).nullable(),
      comment: z.string().nullable(),
      reviewRequested: z.boolean(),
      reviewStatus: z.enum(ANSWER_FEEDBACK_REVIEW_STATUSES),
      createdAt: dateTime(),
    })).describe('Newest first.'),
    review: AnswerReviewSchema.nullable(),
    conversation: z.array(z.object({
      messageId: z.string(),
      question: z.string().nullable(),
      outcome: z.enum(DIAGNOSTIC_OUTCOMES),
      rating: z.enum(ANSWER_FEEDBACK_RATINGS).nullable(),
      current: z.boolean().describe('The answer that was opened.'),
    })).describe('The finished answers of the chat, oldest first, without those outside the history. A reviewer gets only those with feedback or a review.'),
    verifiedQuery: z.object({
      id: z.string(),
      status: z.enum(['active', 'disabled']),
      createdAt: dateTime(),
      createdByUserId: z.string().nullable(),
      createdByUserName: z.string().nullable(),
    }).nullable().describe('The verified query saved from this answer. With status `disabled` the answer does not count as verified.'),
    canSaveVerified: CanSaveVerifiedSchema,
  }),
);
