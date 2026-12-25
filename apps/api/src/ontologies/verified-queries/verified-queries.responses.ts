import { z } from 'zod';
import { component, dateTime } from '../../openapi/response-schema';

export const VerifiedQuerySchema = component(
  'VerifiedQuery',
  z.object({
    id: z.string(),
    notes: z.string().nullable(),
    status: z.string(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    sql: z.string(),
    createdByUserId: z.string().nullable(),
    createdByUser: z.object({
      id: z.string(),
      email: z.string(),
      displayName: z.string().nullable(),
    }).nullable(),
    ontologyId: z.string(),
    sourceKey: z.string().nullable(),
    question: z.string(),
    sourceMessageId: z.string().nullable(),
    lastValidatedAt: dateTime().nullable(),
    lastValidationError: z.string().nullable(),
  }),
);

export const VerifiedQueryListSchema = component(
  'VerifiedQueryList',
  z.object({
    items: z.array(VerifiedQuerySchema),
    total: z.number(),
  }),
);

export const VerifiedQueryValidationSchema = component(
  'VerifiedQueryValidation',
  z.union([z.object({
    ok: z.literal(true),
    stage: z.literal('dry_run'),
    skipped: z.boolean().optional(),
    method: z.literal('explain'),
  }), z.object({
    ok: z.literal(false),
    stage: z.enum(['connection', 'dry_run', 'read_only']),
    error: z.string(),
  }), z.object({
    ok: z.literal(false),
    stage: z.literal('source'),
    code: z.string(),
    error: z.string(),
  })]).describe('Outcome of the read-only validator and the warehouse dry run.'),
);

export const VerifiedQueryValidationResultSchema = component(
  'VerifiedQueryValidationResult',
  z.object({
    validation: VerifiedQueryValidationSchema,
    item: VerifiedQuerySchema,
  }),
);
