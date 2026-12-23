import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { contextPartsSchema, contextTextSchema } from '../context/context-parts';

/**
 * The generation context comes as `contextParts`, or as one text in `context`
 * or `instructions` (the older name): at most one of the three. No length
 * limit; the route accepts a body of up to 20 MB (transport limit).
 */
export const createRunSchema = z.object({
  connectionId: z.string().uuid(),
  databaseName: z.string().min(1).max(255),
  selectedSchemas: z.array(z.string().min(1)).min(1),
  selectedTables: z.array(z.string().min(1)).min(1), // format: "schema.table"
  name: z.string().min(1).max(255),
  contextParts: contextPartsSchema.optional(),
  context: contextTextSchema.optional(),
  instructions: contextTextSchema.optional(),
  dataImportId: z.string().uuid().optional(),
}).refine((body) => [body.contextParts, body.context, body.instructions].filter((v) => v !== undefined).length <= 1, {
  path: ['contextParts'],
  message: 'Send only one of contextParts, context and instructions',
});

export class CreateRunDto extends createZodDto(createRunSchema) {}
