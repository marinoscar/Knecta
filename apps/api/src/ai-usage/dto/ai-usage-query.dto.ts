import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AI_FEATURES } from '../ai-usage-features';
import { addDays, daysBetween, usageDayOf } from '../usage-day';

export const AI_USAGE_DEFAULT_DAYS = 30;
export const AI_USAGE_MAX_DAYS = 366;
export const AI_USAGE_PAGE_SIZE = 25;
export const AI_USAGE_MAX_PAGE_SIZE = 100;

/** An empty query value (`?feature=`) is the same as none. */
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

/** No usage is older, and the database client fails on the first years of the calendar. */
const FIRST_DAY = '2000-01-01';
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && usageDayOf(new Date(v)) === v;
const day = z.string().refine((v) => isDay(v) && v >= FIRST_DAY, `Expected a UTC day, YYYY-MM-DD, from ${FIRST_DAY}`);

/** What every statistics route takes. `userId` is added where a caller may choose the person. */
export const aiUsagePeriodFilters = {
  from: optional(day.describe('First UTC day (YYYY-MM-DD), included. Default: 29 days before `to`.')),
  to: optional(day.describe('Last UTC day (YYYY-MM-DD), included. Default: today. At most 366 days in all.')),
  feature: optional(z.enum(AI_FEATURES)),
  model: optional(z.string().max(100).describe('The exact name of a model.')),
};
export const aiUsagePersonFilter = { userId: optional(z.string().uuid()) };

/** Fills in the default days and checks the period. For `z.object({ ...aiUsagePeriodFilters, … }).transform(withPeriod)`. */
export function withPeriod<Q extends { from?: string; to?: string }>(query: Q, ctx: z.RefinementCtx): Q & { from: string; to: string } {
  const to = query.to ?? usageDayOf(new Date());
  const from = query.from ?? addDays(to, 1 - AI_USAGE_DEFAULT_DAYS);
  const refuse = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['from'], message });
  if (from > to) refuse('"from" must not be after "to"');
  else if (daysBetween(from, to) > AI_USAGE_MAX_DAYS) refuse(`The period must not be longer than ${AI_USAGE_MAX_DAYS} days`);
  return { ...query, from, to };
}

/** Query of `GET /ai-usage/me`: no `userId`, so one that is sent is ignored. */
export const myAiUsageQuerySchema = z.object(aiUsagePeriodFilters).transform(withPeriod);
export class MyAiUsageQueryDto extends createZodDto(myAiUsageQuerySchema) {}

/** Query of `GET /ai-usage/summary`. */
export const aiUsageSummaryQuerySchema = z.object({ ...aiUsagePeriodFilters, ...aiUsagePersonFilter }).transform(withPeriod);
export class AiUsageSummaryQueryDto extends createZodDto(aiUsageSummaryQuerySchema) {}

/** Query of `GET /ai-usage/users`. */
export const aiUsageUsersQuerySchema = z
  .object({
    ...aiUsagePeriodFilters,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(AI_USAGE_MAX_PAGE_SIZE).default(AI_USAGE_PAGE_SIZE),
  })
  .transform(withPeriod);
export class AiUsageUsersQueryDto extends createZodDto(aiUsageUsersQuerySchema) {}

export const AI_USAGE_EXPORT_DETAILS = ['daily', 'daily_feature_model', 'calls'] as const;
export type AiUsageExportDetail = (typeof AI_USAGE_EXPORT_DETAILS)[number];
export const AI_USAGE_EXPORT_FORMATS = ['csv', 'json'] as const;
export type AiUsageExportFormat = (typeof AI_USAGE_EXPORT_FORMATS)[number];

/** Query of `GET /ai-usage/export`. */
export const aiUsageExportQuerySchema = z
  .object({
    ...aiUsagePeriodFilters,
    ...aiUsagePersonFilter,
    detail: z.enum(AI_USAGE_EXPORT_DETAILS).default('daily'),
    format: z.enum(AI_USAGE_EXPORT_FORMATS).default('csv'),
  })
  .transform(withPeriod);
export class AiUsageExportQueryDto extends createZodDto(aiUsageExportQuerySchema) {}

/** The filters as the queries give them: the period is always set. */
export type AiUsageFilters = z.output<typeof aiUsageSummaryQuerySchema>;
export type AiUsageUsersQuery = z.output<typeof aiUsageUsersQuerySchema>;
export type AiUsageExportQuery = z.output<typeof aiUsageExportQuerySchema>;
