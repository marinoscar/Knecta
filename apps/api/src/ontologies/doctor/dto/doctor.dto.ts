import { ApiProperty } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { JobProgressDto, JobStepDto } from '../../../common/jobs/job-progress.dto';
import { DOCTOR_RUN_ERROR_CODES, DOCTOR_STAGE_NAMES, type DoctorStageName } from '../doctor-run.types';
import { DOCTOR_JOB_KINDS } from '../doctor-steps';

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

class DoctorStepDto extends JobStepDto {
  @ApiProperty({
    enum: DOCTOR_STAGE_NAMES,
    description:
      'A quick check-up has no proving_relationships, dry_running_metrics or dry_running_verified_queries. Only those three count items: keys of query datasets and relationships, metrics, verified queries',
  })
  declare key: DoctorStageName;

  @ApiProperty({ enum: DOCTOR_RUN_ERROR_CODES, nullable: true, description: 'Why the step failed' })
  declare errorCode: string | null;
}

/**
 * `progress` of a check-up, live or ended. The property is null for a run
 * recorded before runs kept their steps (#824).
 */
export class DoctorProgressDto extends JobProgressDto {
  @ApiProperty({ enum: DOCTOR_JOB_KINDS })
  declare kind: string;

  @ApiProperty({ type: [DoctorStepDto], description: 'In order; a step this run does not have is absent' })
  declare steps: DoctorStepDto[];

  @ApiProperty({ enum: DOCTOR_RUN_ERROR_CODES, nullable: true, description: 'Why the run failed; interrupted: its process stopped' })
  declare errorCode: string | null;

  @ApiProperty({ description: 'True while the run is live. Cancelling needs ontologies:write' })
  declare canCancel: boolean;

  @ApiProperty({ description: 'Always false: start a new check-up instead' })
  declare canRetry: boolean;
}
