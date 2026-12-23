import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** An empty `?schema=` or `?q=` is the same as none. */
const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(max).optional());

export const availableTablesQuerySchema = z.object({
  schema: optionalText(500),
  q: optionalText(200),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export class AvailableTablesQueryDto extends createZodDto(availableTablesQuerySchema) {}
export type AvailableTablesQuery = z.infer<typeof availableTablesQuerySchema>;

export const datasetFromTableSchema = z
  .object({
    table: z.string().trim().max(1000).regex(/^[^.]+\..+$/, 'Must be schema.table'),
  })
  .strict();
export class DatasetFromTableDto extends createZodDto(datasetFromTableSchema) {}
