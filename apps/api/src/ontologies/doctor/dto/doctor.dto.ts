import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { timeZoneSchema } from '../../../common/time/time-zone';

const SEVERITIES = ['breaking', 'degraded', 'inconclusive', 'info'] as const;
const LAYERS = ['warehouse', 'semantic_model', 'business_ontology', 'verified_queries'] as const;

/** The value of `concept` that selects the findings of the whole ontology. */
export const WHOLE_ONTOLOGY = '~whole';

const paging = {
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
};

/** The body is optional: without one the quick check-up runs. */
export const startDoctorRunSchema = z.preprocess((v) => v ?? {}, z.object({ tier: z.enum(['quick', 'full']).default('quick') }));
export class StartDoctorRunDto extends createZodDto(startDoctorRunSchema) {}

export const doctorScheduleSchema = z.object({
  quickEnabled: z.boolean(),
  fullEnabled: z.boolean(),
  onChangeEnabled: z.boolean(),
  emailEnabled: z.boolean(),
});
export class DoctorScheduleDto extends createZodDto(doctorScheduleSchema) {}
export type DoctorScheduleSwitches = z.infer<typeof doctorScheduleSchema>;

export const doctorSchedulePreviewQuerySchema = z.object({
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time is HH:mm'),
  timeZone: timeZoneSchema,
  /** 0 is Sunday; absent: every day. Not z.coerce.number(): it reads an empty value as 0. */
  weekday: z
    .string()
    .regex(/^[0-6]$/, 'Weekday is 0 to 6')
    .transform(Number)
    .optional(),
});
export class DoctorSchedulePreviewQueryDto extends createZodDto(doctorSchedulePreviewQuerySchema) {}

export const doctorRunsQuerySchema = z.object(paging);
export class DoctorRunsQueryDto extends createZodDto(doctorRunsQuerySchema) {}

export const doctorFindingsQuerySchema = z.object({
  /** One value, a comma-separated list, or a repeated parameter. */
  severity: z.preprocess(
    (v) =>
      v === undefined
        ? undefined
        : (Array.isArray(v) ? v : [v])
            .flatMap((x) => String(x).split(','))
            .map((x) => x.trim())
            .filter(Boolean),
    z.array(z.enum(SEVERITIES)).max(20).optional(),
  ),
  layer: z.enum(LAYERS).optional(),
  concept: z.string().min(1).max(500).optional(),
  // Not z.coerce.boolean(): it reads "false" as true
  acknowledged: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  ...paging,
});
export class DoctorFindingsQueryDto extends createZodDto(doctorFindingsQuerySchema) {}
export type DoctorFindingsQuery = z.infer<typeof doctorFindingsQuerySchema>;

export const acknowledgeFindingSchema = z.object({ days: z.number().int().min(1).max(30) });
export class AcknowledgeFindingDto extends createZodDto(acknowledgeFindingSchema) {}

export const DOCTOR_EXPORT_FORMATS = ['json', 'md'] as const;
export type DoctorExportFormat = (typeof DOCTOR_EXPORT_FORMATS)[number];
export const doctorExportQuerySchema = z.object({ format: z.enum(DOCTOR_EXPORT_FORMATS).default('json') });
export class DoctorExportQueryDto extends createZodDto(doctorExportQuerySchema) {}
