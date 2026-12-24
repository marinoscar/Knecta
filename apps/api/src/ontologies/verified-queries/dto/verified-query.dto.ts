import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const VERIFIED_QUERY_STATUSES = ['active', 'disabled'] as const;
export type VerifiedQueryStatus = (typeof VERIFIED_QUERY_STATUSES)[number];

/** Upper bounds keep one verified query small enough for every prompt it is shown in. */
export const VERIFIED_QUERY_LIMITS = { question: 2000, sql: 20000, notes: 4000 } as const;

const question = z.string().trim().min(3).max(VERIFIED_QUERY_LIMITS.question);
const sql = z.string().trim().min(1).max(VERIFIED_QUERY_LIMITS.sql);
const notes = z.string().trim().max(VERIFIED_QUERY_LIMITS.notes);
/**
 * The connection of the model that the SQL runs on, by its source key: only
 * needed when a table of the SQL could be of several (#648). It is stored with
 * the query only when it was needed.
 */
const sourceKey = z.string().trim().min(1).max(200);

export const createVerifiedQuerySchema = z.object({
  question,
  sql,
  notes: notes.optional().nullable(),
  /** The assistant message the pair came from ("Mark as verified" in a chat). */
  sourceMessageId: z.string().uuid().optional().nullable(),
  /** `active` (default) must pass the read-only validator and the dry run. */
  status: z.enum(VERIFIED_QUERY_STATUSES).optional(),
  sourceKey: sourceKey.optional().nullable(),
});

export const updateVerifiedQuerySchema = z
  .object({
    question: question.optional(),
    sql: sql.optional(),
    notes: notes.optional().nullable(),
    status: z.enum(VERIFIED_QUERY_STATUSES).optional(),
    /** Null clears the stored one. Changed SQL without it is decided by its tables alone. */
    sourceKey: sourceKey.optional().nullable(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to update' });

/** The body of `validate` is optional. */
export const validateVerifiedQuerySchema = z.object({ sourceKey: sourceKey.optional() });

export const verifiedQueryListQuerySchema = z.object({
  status: z.enum(VERIFIED_QUERY_STATUSES).optional(),
});

export class CreateVerifiedQueryDto extends createZodDto(createVerifiedQuerySchema) {}
export class UpdateVerifiedQueryDto extends createZodDto(updateVerifiedQuerySchema) {}
export class ValidateVerifiedQueryDto extends createZodDto(validateVerifiedQuerySchema) {}
export class VerifiedQueryListQueryDto extends createZodDto(verifiedQueryListQuerySchema) {}
