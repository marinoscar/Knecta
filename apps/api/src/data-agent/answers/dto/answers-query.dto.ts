import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { timeZoneSchema } from '../../../common/time/time-zone';
import {
  ADMIN_DIAGNOSTICS_MAX_PAGE_SIZE,
  ADMIN_DIAGNOSTICS_PAGE_SIZE,
  diagnosticsFilterFields,
  optional,
  orderedPeriod,
} from '../../diagnostics/dto/admin-diagnostics-query.dto';

export const ANSWERS_PAGE_SIZE = ADMIN_DIAGNOSTICS_PAGE_SIZE;
export const ANSWERS_MAX_PAGE_SIZE = ADMIN_DIAGNOSTICS_MAX_PAGE_SIZE;

export const ANSWERS_EXPORT_FORMATS = ['xlsx', 'csv'] as const;
export type AnswersExportFormat = (typeof ANSWERS_EXPORT_FORMATS)[number];

export const ANSWERS_VERIFIED = ['yes', 'no'] as const;
export const ANSWERS_SAVABLE = ['yes', 'no'] as const;

/** A model or deployment name at the provider. No spaces: a value of this form is audited as it is. */
const PROVIDER_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;

/** The `model` filter as an audit row holds it: a display name can be any text, so only that there was one (#1393). */
export const auditedModelFilter = (model: string | undefined): string | null =>
  model === undefined ? null : PROVIDER_MODEL_NAME.test(model) ? model : 'display_name';

/** The filters of the Answers list (ANS.2, #973): those of the diagnostics list, plus `verified`, `savable` and `model`. */
export const answersFilterFields = {
  ...diagnosticsFilterFields,
  /**
   * `yes`: a verified query was saved from the answer and is active, or the answer used one.
   * `no`: an answer of outcome `answer` that is not verified (#1063).
   */
  verified: optional(z.enum(ANSWERS_VERIFIED)),
  /**
   * `yes`: the answer can be saved as a verified query (`IS_SAVABLE_SQL`, the rule of `canSaveVerified`).
   * `no`: an answer of outcome `answer` that cannot (#1061).
   */
  savable: optional(z.enum(ANSWERS_SAVABLE)),
  /** The `modelName` or the `model` of the answer, exactly. */
  model: optional(z.string().trim().min(1).max(200)),
};

/** Query of `GET /ontologies/:id/answers`. */
export const answersListQuerySchema = z
  .object({
    ...answersFilterFields,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(ANSWERS_MAX_PAGE_SIZE).default(ANSWERS_PAGE_SIZE),
  })
  .superRefine(orderedPeriod);

/** Query of `GET /ontologies/:id/answers/summary`. */
export const answersSummaryQuerySchema = z
  .object({ from: diagnosticsFilterFields.from, to: diagnosticsFilterFields.to })
  .superRefine(orderedPeriod);

/** Days of Insights when the period has no `from`. */
export const INSIGHTS_DEFAULT_DAYS = 30;

/** Query of `GET /ontologies/:id/answers/insights`. The service fills in what is missing. */
export const answersInsightsQuerySchema = z
  .object({
    from: diagnosticsFilterFields.from,
    to: diagnosticsFilterFields.to,
    /** Every answer the history shows, up to `to` (#1027). A query string is text: only the words true and false are accepted. */
    allTime: optional(z.enum(['true', 'false']).transform((v) => v === 'true')),
    /** The IANA zone ISO weeks are cut in (#1157); `UTC` when absent. */
    timeZone: optional(timeZoneSchema),
  })
  .superRefine(orderedPeriod)
  .superRefine((v, ctx) => {
    if (v.allTime && v.from) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['allTime'], message: '"allTime" cannot be used with "from"' });
    }
  });

const format = z.enum(ANSWERS_EXPORT_FORMATS).default('xlsx');

/** Query of `GET /ontologies/:id/answers/export`. */
export const answersExportQuerySchema = z.object({ ...answersFilterFields, format }).superRefine(orderedPeriod);

/** Query of `GET /data-agent/answers/export`. */
export const allAnswersExportQuerySchema = z
  .object({ from: diagnosticsFilterFields.from, to: diagnosticsFilterFields.to, format })
  .superRefine(orderedPeriod);

export type AnswersListQuery = z.infer<typeof answersListQuerySchema>;
export type AnswersFilters = Omit<AnswersListQuery, 'page' | 'pageSize'>;
export type AnswersSummaryQuery = z.infer<typeof answersSummaryQuerySchema>;
export type AnswersExportQuery = z.infer<typeof answersExportQuerySchema>;
export type AnswersInsightsQuery = z.infer<typeof answersInsightsQuerySchema>;

export class AnswersListQueryDto extends createZodDto(answersListQuerySchema) {}
export class AnswersSummaryQueryDto extends createZodDto(answersSummaryQuerySchema) {}
export class AnswersExportQueryDto extends createZodDto(answersExportQuerySchema) {}
export class AllAnswersExportQueryDto extends createZodDto(allAnswersExportQuerySchema) {}
export class AnswersInsightsQueryDto extends createZodDto(answersInsightsQuerySchema) {}
