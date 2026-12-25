import { ApiProperty } from '@nestjs/swagger';
import { JOB_STATUSES, JOB_STEP_STATES, type JobProgressView, type JobStatus, type JobStep, type JobStepState } from './job-steps';

/** One step of a background job: keys, codes and counts only. */
export class JobStepDto implements JobStep {
  @ApiProperty({ example: 'load_data', description: 'Stable key of the step' })
  key!: string;

  @ApiProperty({ enum: JOB_STEP_STATES, example: 'running' })
  state!: JobStepState;

  @ApiProperty({ type: Number, nullable: true, example: 46, description: 'Items done; null until counted' })
  done!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 120, description: 'Items to do; null until counted' })
  total!: number | null;

  @ApiProperty({ type: String, nullable: true, example: null, description: 'Why the step failed or was skipped' })
  errorCode!: string | null;
}

export class JobStartedByDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Lucía Herrera' })
  name!: string;
}

/** The progress of a background job, the same for every kind of job (epic #812). */
export class JobProgressDto implements JobProgressView {
  @ApiProperty({ example: 'import', description: 'What kind of run it is' })
  kind!: string;

  @ApiProperty({ enum: JOB_STATUSES, description: 'partial: it ended, but a step failed or did not run; stopped: it can go on' })
  status!: JobStatus;

  @ApiProperty({ example: 42, description: 'Whole number that never goes down within a run; 100 only when completed' })
  percent!: number;

  @ApiProperty({ example: 2, description: '1-based: the running step, or the one that failed or was stopped' })
  stepIndex!: number;

  @ApiProperty({ example: 4 })
  stepCount!: number;

  @ApiProperty({ type: [JobStepDto], description: 'In order; a step this run does not have is absent' })
  steps!: JobStepDto[];

  @ApiProperty({ format: 'date-time' })
  startedAt!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  finishedAt!: string | null;

  @ApiProperty({ format: 'date-time', description: 'Last progress or sign of life of the job' })
  updatedAt!: string;

  @ApiProperty({ type: JobStartedByDto, nullable: true, description: 'Null when nobody started it, or their name is not known' })
  startedBy!: JobStartedByDto | null;

  @ApiProperty({ type: String, nullable: true, example: null, description: 'Why the job ended short; interrupted: its process stopped' })
  errorCode!: string | null;

  @ApiProperty()
  canCancel!: boolean;

  @ApiProperty()
  canRetry!: boolean;
}
