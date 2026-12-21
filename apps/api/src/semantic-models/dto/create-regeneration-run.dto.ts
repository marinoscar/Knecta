import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { REGENERATION_SCOPES } from '../regeneration/regeneration-types';

/** `schema.table`: two non-empty parts. */
const tableName = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .regex(/^[^.\s]+\.[^.\s]+$/, 'A table is named schema.table');

/** Body of `POST /api/semantic-models/:id/runs` (SMQ.16). */
export const createRegenerationRunSchema = z
  .object({
    scope: z.enum(REGENERATION_SCOPES),
    /** Scope `datasets`: names of datasets of the model. */
    datasets: z.array(z.string().min(1).max(500)).min(1).max(200).optional(),
    /** Scope `new_tables` (required) or `failed_tables` (optional, default all failed tables): `schema.table`. */
    tables: z.array(tableName).min(1).max(200).optional(),
    instructions: z.string().max(2000).optional(),
    /** Propose metrics again for the datasets in scope (default false). */
    includeMetrics: z.boolean().optional().default(false),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.scope === 'datasets' && !body.datasets) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['datasets'], message: 'Scope datasets needs the dataset names' });
    }
    if (body.scope === 'new_tables' && !body.tables) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tables'], message: 'Scope new_tables needs the tables to add' });
    }
    if (body.scope !== 'datasets' && body.datasets) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['datasets'], message: 'datasets is only read with scope datasets' });
    }
    if (body.scope === 'datasets' && body.tables) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tables'], message: 'tables is not read with scope datasets' });
    }
  });

export class CreateRegenerationRunDto extends createZodDto(createRegenerationRunSchema) {}
export type CreateRegenerationRunBody = z.infer<typeof createRegenerationRunSchema>;
