import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  ANSWER_FEEDBACK_COMMENT_MAX,
  ANSWER_FEEDBACK_RATINGS,
  ANSWER_FEEDBACK_REASONS,
  ANSWER_FEEDBACK_REVIEW_STATUSES,
} from './answer-feedback.types';

/**
 * Body of PUT /api/data-agent/chats/:chatId/messages/:messageId/feedback.
 * `down` needs a reason; `up` takes no reason or comment. "Ask for a review"
 * is allowed on either rating.
 */
export const putAnswerFeedbackSchema = z
  .object({
    rating: z.enum(ANSWER_FEEDBACK_RATINGS),
    reason: z.enum(ANSWER_FEEDBACK_REASONS).nullable().optional(),
    comment: z.string().trim().max(ANSWER_FEEDBACK_COMMENT_MAX).nullable().optional(),
    reviewRequested: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.rating === 'down' && !v.reason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reason'], message: 'A reason is required for "down"' });
    }
    if (v.rating === 'up' && v.reason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reason'], message: 'No reason for "up"' });
    }
    if (v.rating === 'up' && v.comment) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['comment'], message: 'No comment for "up"' });
    }
  });

/** Query of GET /api/ontologies/:id/answer-feedback. `review_status` is accepted as an alias. */
export const answerFeedbackQueueQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    reviewStatus: z.enum(ANSWER_FEEDBACK_REVIEW_STATUSES).optional(),
    review_status: z.enum(ANSWER_FEEDBACK_REVIEW_STATUSES).optional(),
    rating: z.enum(ANSWER_FEEDBACK_RATINGS).optional(),
  })
  .transform(({ review_status, ...rest }) => ({ ...rest, reviewStatus: rest.reviewStatus ?? review_status }));

/** Body of PATCH /api/ontologies/:id/answer-feedback/:feedbackId. */
export const updateAnswerFeedbackReviewSchema = z
  .object({
    reviewStatus: z.enum(ANSWER_FEEDBACK_REVIEW_STATUSES),
  })
  .strict();

export class PutAnswerFeedbackDto extends createZodDto(putAnswerFeedbackSchema) {}
export class AnswerFeedbackQueueQueryDto extends createZodDto(answerFeedbackQueueQuerySchema) {}
export class UpdateAnswerFeedbackReviewDto extends createZodDto(updateAnswerFeedbackReviewSchema) {}
