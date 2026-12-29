import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { contextPartsSchema, contextTextSchema } from '../context/context-parts';

/** The catalog's own name of a database, schema or table: kept as given, spaces and dots included. */
const catalogName = z.string().min(1).max(255);

/** The name of a new model, from a run or from a file. */
export const newModelNameSchema = z.string().min(1).max(255);

/** A table of any connection (#638). */
export const tableReferenceSchema = z.object({
  connectionId: z.string().uuid(),
  database: catalogName,
  schema: catalogName,
  table: catalogName,
});

/** The body before #638: one connection and database. Deprecated, still accepted and converted. */
const legacySelectionShape = {
  connectionId: z.string().uuid(),
  databaseName: z.string().min(1).max(255),
  selectedSchemas: z.array(z.string().min(1)).min(1),
  selectedTables: z.array(z.string().regex(/^[^.]+\.[^]+$/, 'A table is named schema.table')).min(1),
};
const LEGACY_FIELDS = Object.keys(legacySelectionShape) as (keyof typeof legacySelectionShape)[];

const createRunShape = z.object({
  /** #1340: a draft of the wizard, alone: name, description, tables and context are its own. */
  draftId: z.string().uuid().optional(),
  /** Limits (tables, connections) are checked by the service: 422 `SELECTION_TOO_LARGE`. */
  selection: z.array(tableReferenceSchema).min(1).optional(),
  ...z.object(legacySelectionShape).partial().shape,
  /** Required without `draftId`. */
  name: newModelNameSchema.optional(),
  /** The description of the model; without one the generated one is stored. */
  description: z.string().max(1000).optional(),
  /**
   * The generation context: `contextParts`, or one text in `context` or
   * `instructions` (the older name), at most one of the three. No length
   * limit; the route accepts a body of up to 20 MB (transport limit).
   */
  contextParts: contextPartsSchema.optional(),
  context: contextTextSchema.optional(),
  instructions: contextTextSchema.optional(),
  dataImportId: z.string().uuid().optional(),
});

export const createRunSchema = createRunShape.superRefine((body, ctx) => {
  if (body.draftId !== undefined) {
    for (const field of Object.keys(createRunShape.shape).filter((f) => f !== 'draftId' && body[f as keyof typeof body] !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} is not read with draftId; change the draft instead` });
    }
    return;
  }
  if (body.name === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: 'Required' });
  if ([body.contextParts, body.context, body.instructions].filter((v) => v !== undefined).length > 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['contextParts'], message: 'Send only one of contextParts, context and instructions' });
  }
  if (body.selection) {
    for (const field of LEGACY_FIELDS.filter((f) => body[f] !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} is not read with selection; send one of the two forms` });
    }
    return;
  }
  for (const field of LEGACY_FIELDS.filter((f) => body[f] === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: 'Required without selection' });
  }
});

export class CreateRunDto extends createZodDto(createRunSchema) {}
