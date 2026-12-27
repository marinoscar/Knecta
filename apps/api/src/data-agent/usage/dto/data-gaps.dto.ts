import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { diagnosticsFilterFields, optional, orderedPeriod } from '../../diagnostics/dto/admin-diagnostics-query.dto';
import { MISSING_KINDS } from '../usage-codes';

export const DATA_GAPS_PAGE_SIZE = 25;
export const DATA_GAPS_MAX_PAGE_SIZE = 100;
export const DATA_GAP_SORTS = ['questions', 'people', 'lastAsked', 'name'] as const;
export const DATA_GAP_FORMATS = ['csv', 'xlsx'] as const;
export type DataGapsFormat = (typeof DATA_GAP_FORMATS)[number];

const filters = {
  from: diagnosticsFilterFields.from,
  to: diagnosticsFilterFields.to,
  /** A domain name; `Unassigned` for items of a concept without one. */
  domain: optional(z.string().trim().min(1).max(200)),
  kind: optional(z.enum(MISSING_KINDS)),
  sort: z.preprocess((v) => (v === '' ? undefined : v), z.enum(DATA_GAP_SORTS).default('questions')),
};

export const dataGapsQuerySchema = z
  .object({
    ...filters,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(DATA_GAPS_MAX_PAGE_SIZE).default(DATA_GAPS_PAGE_SIZE),
  })
  .superRefine(orderedPeriod);

export const dataGapsExportQuerySchema = z.object({ ...filters, format: z.enum(DATA_GAP_FORMATS).default('csv') }).superRefine(orderedPeriod);

export type DataGapsQuery = z.infer<typeof dataGapsQuerySchema>;
export type DataGapsExportQuery = z.infer<typeof dataGapsExportQuerySchema>;
export type DataGapsFilters = Pick<DataGapsQuery, 'from' | 'to' | 'domain' | 'kind' | 'sort'>;

export class DataGapsQueryDto extends createZodDto(dataGapsQuerySchema) {}
export class DataGapsExportQueryDto extends createZodDto(dataGapsExportQuerySchema) {}
