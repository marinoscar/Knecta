import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { refineSourceChoice, sourceChoiceShape } from '../sources/source-choice.dto';

/** An empty `?schema=` or `?q=` is the same as none. */
const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(max).optional());

/** With no source named, the first source of the model (#647). */
export const availableTablesQuerySchema = z.object({
  ...sourceChoiceShape,
  schema: optionalText(500),
  q: optionalText(200),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
}).superRefine(refineSourceChoice);
export class AvailableTablesQueryDto extends createZodDto(availableTablesQuerySchema) {}
export type AvailableTablesQuery = z.infer<typeof availableTablesQuerySchema>;

export const datasetFromTableSchema = z
  .object({
    ...sourceChoiceShape,
    table: z.string().trim().max(1000).regex(/^[^.]+\..+$/, 'Must be schema.table'),
  })
  .strict()
  .superRefine(refineSourceChoice);
export class DatasetFromTableDto extends createZodDto(datasetFromTableSchema) {}
export type DatasetFromTableBody = z.infer<typeof datasetFromTableSchema>;
