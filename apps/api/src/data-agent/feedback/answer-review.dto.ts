import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  ANSWER_REVIEW_CAUSES,
  ANSWER_REVIEW_NAME_LENGTH_MAX,
  ANSWER_REVIEW_NAMES_MAX,
  ANSWER_REVIEW_NOTE_MAX,
  ANSWER_REVIEW_OUTCOMES,
  ANSWER_REVIEW_SQL_MAX,
} from './answer-review.types';

/** PostgreSQL text cannot hold U+0000: refuse it here, not with a database error. */
const noNul = (value: string) => !value.includes('\u0000');
const NUL_MESSAGE = 'Must not contain a null character';

const names = z
  .array(z.string().min(1).max(ANSWER_REVIEW_NAME_LENGTH_MAX).refine(noNul, NUL_MESSAGE))
  .max(ANSWER_REVIEW_NAMES_MAX)
  .optional();
const text = (max: number) => z.string().trim().max(max).refine(noNul, NUL_MESSAGE).nullable().optional();

/**
 * Body of PUT /api/ontologies/:id/answer-reviews/:messageId. A full
 * replacement: an absent optional field is cleared.
 */
export const putAnswerReviewSchema = z
  .object({
    rootCause: z.enum(ANSWER_REVIEW_CAUSES),
    expectedOutcome: z.enum(ANSWER_REVIEW_OUTCOMES).nullable().optional(),
    expectedDatasets: names,
    expectedConcepts: names,
    correctedSql: text(ANSWER_REVIEW_SQL_MAX),
    note: text(ANSWER_REVIEW_NOTE_MAX),
    keepTraces: z.boolean().optional(),
  })
  .strict();

export class PutAnswerReviewDto extends createZodDto(putAnswerReviewSchema) {}
