import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DIAGNOSTIC_BUNDLE_LEVELS } from '../bundle.types';
import { DIAGNOSTIC_MODES, DIAGNOSTIC_OUTCOMES } from '../outcome';
import { DIAGNOSTIC_SIGNAL_CODES } from '../types';
import { MESSAGE_DIAGNOSTICS_FORMATS } from './diagnostics-query.dto';

export const ADMIN_DIAGNOSTICS_RATINGS = ['up', 'down', 'none'] as const;
export type AdminDiagnosticsRating = (typeof ADMIN_DIAGNOSTICS_RATINGS)[number];

export const ADMIN_DIAGNOSTICS_EXPORT_FORMATS = ['jsonl', 'md'] as const;
export type AdminDiagnosticsExportFormat = (typeof ADMIN_DIAGNOSTICS_EXPORT_FORMATS)[number];

export const ADMIN_DIAGNOSTICS_PAGE_SIZE = 50;
export const ADMIN_DIAGNOSTICS_MAX_PAGE_SIZE = 100;

/** An empty query value (`?outcome=`) is the same as none. */
export const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

const instant = z
  .string()
  .datetime({ offset: true, message: 'Expected an ISO 8601 date and time with a time zone' })
  .transform((v) => new Date(v));

const level = z.enum(DIAGNOSTIC_BUNDLE_LEVELS).default('shareable');

/**
 * The filters of the administrator list and export (DIAG.4, #518). Every
 * value is an enumerated code, an id or a time: there is no free-text filter,
 * so the filters can be written to the audit log as they are.
 */
export const diagnosticsFilterFields = {
  /** Answers created at or after this time. */
  from: optional(instant),
  /** Answers created before this time. */
  to: optional(instant),
  outcome: optional(z.enum(DIAGNOSTIC_OUTCOMES)),
  mode: optional(z.enum(DIAGNOSTIC_MODES)),
  /** `none`: no feedback on the answer. */
  rating: optional(z.enum(ADMIN_DIAGNOSTICS_RATINGS)),
  signal: optional(z.enum(DIAGNOSTIC_SIGNAL_CODES)),
  /** The owner of the chat. */
  userId: optional(z.string().uuid()),
};

export const orderedPeriod = (v: { from?: Date; to?: Date }, ctx: z.RefinementCtx) => {
  if (v.from && v.to && v.from.getTime() >= v.to.getTime()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: '"to" must be after "from"' });
  }
};

/** Query of `GET /ontologies/:id/diagnostics`. */
export const adminDiagnosticsListQuerySchema = z
  .object({
    ...diagnosticsFilterFields,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(ADMIN_DIAGNOSTICS_MAX_PAGE_SIZE).default(ADMIN_DIAGNOSTICS_PAGE_SIZE),
  })
  .superRefine(orderedPeriod);

/** Query of `GET /ontologies/:id/diagnostics/export`. */
export const adminDiagnosticsExportQuerySchema = z
  .object({
    ...diagnosticsFilterFields,
    format: z.enum(ADMIN_DIAGNOSTICS_EXPORT_FORMATS).default('jsonl'),
    level,
  })
  .superRefine(orderedPeriod);

/** Query of `GET /ontologies/:id/diagnostics/:messageId`. */
export const adminMessageDiagnosticsQuerySchema = z.object({
  format: z.enum(MESSAGE_DIAGNOSTICS_FORMATS).default('json'),
  level,
});

export type AdminDiagnosticsFilters = Pick<
  z.infer<typeof adminDiagnosticsListQuerySchema>,
  'from' | 'to' | 'outcome' | 'mode' | 'rating' | 'signal' | 'userId'
>;
export type AdminDiagnosticsListQuery = z.infer<typeof adminDiagnosticsListQuerySchema>;
export type AdminDiagnosticsExportQuery = z.infer<typeof adminDiagnosticsExportQuerySchema>;

export class AdminDiagnosticsListQueryDto extends createZodDto(adminDiagnosticsListQuerySchema) {}
export class AdminDiagnosticsExportQueryDto extends createZodDto(adminDiagnosticsExportQuerySchema) {}
export class AdminMessageDiagnosticsQueryDto extends createZodDto(adminMessageDiagnosticsQuerySchema) {}
