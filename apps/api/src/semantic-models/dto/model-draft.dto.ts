import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { contextPartWriteSchema, storable } from '../context/context-parts';
import { tableReferenceSchema } from './create-run.dto';

export const DRAFT_STEPS = ['name', 'context', 'connections', 'tables', 'generate'] as const;

const draftFields = {
  /** Empty while the person has not given one. */
  name: storable(255).optional(),
  description: storable(1000).optional(),
  step: z.enum(DRAFT_STEPS).optional(),
  connectionIds: z.array(z.string().uuid()).optional().describe('The connections chosen, at most 20'),
  queryHistory: z
    .record(z.string().uuid(), z.boolean())
    .optional()
    .describe('Whether the run reads the query history, by connection. It can only leave out a connection that has it switched on; one of no chosen connection is dropped'),
  selection: z.array(tableReferenceSchema).optional().describe('At most 2,000 tables, each on one of connectionIds'),
};

/** Body of `PATCH /api/semantic-models/drafts/:id` (#1340): what is left out stays. The service checks the limits. */
export const updateModelDraftSchema = z.object(draftFields).strict();
export class UpdateModelDraftDto extends createZodDto(updateModelDraftSchema) {}
export type ModelDraftFields = z.infer<typeof updateModelDraftSchema>;

/** Body of `POST /api/semantic-models/drafts`: another field given with `fromRunId` wins over that of the run. */
export const createModelDraftSchema = updateModelDraftSchema
  .extend({ fromRunId: z.string().uuid().optional().describe('A failed or cancelled run whose name, description, tables and context are copied') })
  .strict();
export class CreateModelDraftDto extends createZodDto(createModelDraftSchema) {}
export type CreateModelDraftBody = z.infer<typeof createModelDraftSchema>;

/** Body of `PUT /api/semantic-models/drafts/:id/context`: the whole list, as for a model. */
export const updateDraftContextSchema = z.object({ parts: z.array(contextPartWriteSchema) }).strict();
export class UpdateDraftContextDto extends createZodDto(updateDraftContextSchema) {}
