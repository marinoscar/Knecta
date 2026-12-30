import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { contextPartSchema, contextPartWriteSchema, contextTextSchema } from '../context/context-parts';

const oneOf = (body: Record<string, unknown>, keys: [string, string]) => keys.filter((k) => body[k] !== undefined).length === 1;

/**
 * Body of `PUT /api/semantic-models/:id/context` (SMS.1, SMC.7): the whole
 * list of parts, or one text. An empty list or an empty text clears the
 * context. A part with the id of a stored one keeps who added it and when, and
 * with an id and no text it stays as it is stored.
 * No length limit; the route accepts a body of up to 20 MB (transport limit).
 */
export const updateGenerationContextSchema = z
  .object({
    parts: z.array(contextPartWriteSchema).optional(),
    context: contextTextSchema.optional(),
  })
  .strict()
  .refine((body) => oneOf(body, ['parts', 'context']), { message: 'Send either parts or context' });

export class UpdateGenerationContextDto extends createZodDto(updateGenerationContextSchema) {}
export type UpdateGenerationContextBody = z.infer<typeof updateGenerationContextSchema>;

/** Body of `POST /api/semantic-models/:id/context/impact` (SCE.7, #1341): the parts as the `PUT` would take them. Nothing of it is stored. */
export const contextImpactSchema = z.object({ parts: z.array(contextPartWriteSchema) }).strict();

export class ContextImpactDto extends createZodDto(contextImpactSchema) {}

/** Body of `POST /api/semantic-models/context/measure` (SMC.7). Nothing of it is stored. */
export const measureContextSchema = z
  .object({
    parts: z.array(contextPartSchema.extend({ id: z.string().optional() }).strict()).optional(),
    text: z.string().optional(),
    /** Provider the run would answer on; default the default provider. */
    provider: z.string().trim().min(1).max(100).optional(),
    tables: z.number().int().min(0).max(100_000).optional(),
    /** Columns of all those tables together. */
    columns: z.number().int().min(0).max(10_000_000).optional(),
  })
  .strict()
  .refine((body) => oneOf(body, ['parts', 'text']), { message: 'Send either parts or text' });

export class MeasureContextDto extends createZodDto(measureContextSchema) {}
export type MeasureContextBody = z.infer<typeof measureContextSchema>;
