import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { contextPartWriteSchema, storable } from '../context/context-parts';
import { SELECTED_VIA } from '../sources/run-selection';
import { tableReferenceSchema } from './create-run.dto';

export const DRAFT_STEPS = ['name', 'context', 'connections', 'tables', 'generate'] as const;

const draftTableSchema = tableReferenceSchema.extend({
  via: z.enum(SELECTED_VIA).optional().describe('How the table was added: with its whole schema, with all tables of a search, or from the tables named in the documents. Absent: picked one by one'),
  q: storable(200, z.string().trim())
    .optional()
    .describe('With `via` `search`: the search text. Not kept with another way'),
});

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
  selection: z.array(draftTableSchema).optional().describe('At most 2,000 tables, each on one of connectionIds. A table named twice keeps its first entry'),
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

/** Query of `GET /api/semantic-models/drafts/:id/tables-in-documents` (#1343). */
export const draftDocumentTablesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export class DraftDocumentTablesQueryDto extends createZodDto(draftDocumentTablesQuerySchema) {}
export type DraftDocumentTablesQuery = z.infer<typeof draftDocumentTablesQuerySchema>;

/** Body of `PUT /api/semantic-models/drafts/:id/context`: the whole list, as for a model. */
export const updateDraftContextSchema = z.object({ parts: z.array(contextPartWriteSchema) }).strict();
export class UpdateDraftContextDto extends createZodDto(updateDraftContextSchema) {}
