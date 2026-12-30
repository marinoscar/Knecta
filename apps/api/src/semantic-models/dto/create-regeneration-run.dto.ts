import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { namesDatasets, REGENERATION_SCOPES } from '../regeneration/regeneration-types';
import { CONTEXT_MODES } from '../context/generation-context';
import { contextTextSchema } from '../context/context-parts';
import { tableReferenceSchema } from './create-run.dto';
import { MAX_RUN_TABLES } from '../sources/run-selection';

/** `schema.table`: two non-empty parts. */
const tableName = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .regex(/^[^.\s]+\.[^.\s]+$/, 'A table is named schema.table');

/**
 * A table of a regeneration (#644): `schema.table` is in the first source of
 * the model. An object names the source by its key, or a connection and
 * database, which the model need not have yet.
 */
const regenerationTableSchema = z.union([
  tableName,
  tableReferenceSchema.omit({ connectionId: true, database: true }).extend({ sourceKey: z.string().min(1).max(40) }).strict(),
  tableReferenceSchema.strict(),
]);
export type RegenerationTable = z.infer<typeof regenerationTableSchema>;

/** Body of `POST /api/semantic-models/:id/runs` (SMQ.16). */
export const createRegenerationRunSchema = z
  .object({
    scope: z.enum(REGENERATION_SCOPES),
    /** Scopes `datasets` and `context_change`: names of datasets of the model. */
    datasets: z.array(z.string().min(1).max(500)).min(1).max(MAX_RUN_TABLES).optional(),
    /** Scope `new_tables` (required) or `failed_tables` (optional, default all failed tables). */
    tables: z.array(regenerationTableSchema).min(1).max(200).optional(),
    /** One-off instructions of this run, read after the context. No length limit (20 MB transport limit). */
    instructions: contextTextSchema.optional(),
    /** Propose metrics again for the datasets in scope. Default false; true with scope `context_change`. */
    includeMetrics: z.boolean().optional(),
    /**
     * SMS.1: `model` (default) reads the model's saved generation context;
     * `override` reads `context` for this run only.
     */
    contextMode: z.enum(CONTEXT_MODES).optional().default('model'),
    /** Scope `override`: the context of this run (an empty string runs without one). */
    context: contextTextSchema.optional(),
    /** With `override`: also save `context` as the model's generation context. */
    saveContext: z.boolean().optional().default(false),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (namesDatasets(body.scope) && !body.datasets) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['datasets'], message: `Scope ${body.scope} needs the dataset names` });
    }
    if (body.scope === 'new_tables' && !body.tables) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tables'], message: 'Scope new_tables needs the tables to add' });
    }
    if (!namesDatasets(body.scope) && body.datasets) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['datasets'], message: 'datasets is only read with scope datasets or context_change' });
    }
    if (body.contextMode === 'override' && body.context === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['context'], message: 'contextMode override needs the context' });
    }
    if (body.contextMode !== 'override' && body.context !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['context'], message: 'context is only read with contextMode override' });
    }
    if (body.contextMode !== 'override' && body.saveContext) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['saveContext'], message: 'saveContext is only read with contextMode override' });
    }
    if (namesDatasets(body.scope) && body.tables) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tables'], message: `tables is not read with scope ${body.scope}` });
    }
  })
  .transform((body) => ({ ...body, includeMetrics: body.includeMetrics ?? body.scope === 'context_change' }));

export class CreateRegenerationRunDto extends createZodDto(createRegenerationRunSchema) {}
export type CreateRegenerationRunBody = z.infer<typeof createRegenerationRunSchema>;
