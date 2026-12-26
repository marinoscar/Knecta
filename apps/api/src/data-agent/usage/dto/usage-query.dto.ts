import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { diagnosticsFilterFields, optional, orderedPeriod } from '../../diagnostics/dto/admin-diagnostics-query.dto';
import { ELEMENT_KINDS } from '../usage-codes';

/** Days of a period without `from`. */
export const USAGE_DEFAULT_DAYS = 30;
export const USAGE_PAGE_SIZE = 50;
export const USAGE_MAX_PAGE_SIZE = 100;

/** A group always has a pattern, so `none` is no filter. */
export const GROUP_STATUSES = ['complete', 'partial'] as const;
export const GROUP_SORTS = ['answers', 'people', 'tokens'] as const;
export type GroupSort = (typeof GROUP_SORTS)[number];

export const USAGE_EXPORT_FORMATS = ['csv', 'jsonl'] as const;
export type UsageExportFormat = (typeof USAGE_EXPORT_FORMATS)[number];

const period = { from: diagnosticsFilterFields.from, to: diagnosticsFilterFields.to };
const paging = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(USAGE_MAX_PAGE_SIZE).default(USAGE_PAGE_SIZE),
};

export const usageSummaryQuerySchema = z.object(period).superRefine(orderedPeriod);

export const usagePatternsQuerySchema = z
  .object({ ...period, status: optional(z.enum(GROUP_STATUSES)), sort: z.enum(GROUP_SORTS).default('answers'), ...paging })
  .superRefine(orderedPeriod);

export const usageElementsQuerySchema = z
  .object({
    kind: z.enum(ELEMENT_KINDS),
    ...period,
    // A query string is text: only the words true and false are accepted
    used: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    ...paging,
  })
  .superRefine(orderedPeriod);

export const usageExportQuerySchema = z.object({ ...period, format: z.enum(USAGE_EXPORT_FORMATS).default('csv') }).superRefine(orderedPeriod);

export type UsageSummaryQuery = z.infer<typeof usageSummaryQuerySchema>;
export type UsagePatternsQuery = z.infer<typeof usagePatternsQuerySchema>;
export type UsageElementsQuery = z.infer<typeof usageElementsQuerySchema>;
export type UsageExportQuery = z.infer<typeof usageExportQuerySchema>;

export class UsageSummaryQueryDto extends createZodDto(usageSummaryQuerySchema) {}
export class UsagePatternsQueryDto extends createZodDto(usagePatternsQuerySchema) {}
export class UsageElementsQueryDto extends createZodDto(usageElementsQuerySchema) {}
export class UsageExportQueryDto extends createZodDto(usageExportQuerySchema) {}
