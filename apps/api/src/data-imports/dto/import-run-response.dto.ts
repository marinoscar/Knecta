import { ApiProperty } from '@nestjs/swagger';
import { DataImportRunStatus } from '@prisma/client';
import { JobProgressDto } from '../../common/jobs/job-progress.dto';

/** The progress of an import run: a job with the steps `parsing`, `converting`, `uploading` and `connecting`. */
export class DataImportProgressDto extends JobProgressDto {
  @ApiProperty({ example: 1200, description: 'Rows converted so far, of all tables' })
  rowsDone!: number;

  @ApiProperty({ type: String, nullable: true, deprecated: true, description: 'Use steps' })
  phase!: string | null;

  @ApiProperty({ deprecated: true, description: 'Use steps' })
  tablesDone!: number;

  @ApiProperty({ deprecated: true, description: 'Use steps' })
  tablesTotal!: number;

  @ApiProperty({ type: String, required: false, deprecated: true, description: 'Use errorCode' })
  code?: string;
}

export class DataImportRunDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  importId!: string;

  @ApiProperty({ enum: DataImportRunStatus, description: 'While it runs, the step it is in' })
  status!: DataImportRunStatus;

  @ApiProperty({ type: String, nullable: true })
  currentPhase!: string | null;

  @ApiProperty({ type: DataImportProgressDto })
  progress!: DataImportProgressDto;

  @ApiProperty({ type: Object, nullable: true, description: 'The parsing settings of the import when the run started' })
  config!: object | null;

  @ApiProperty({ type: String, nullable: true })
  errorMessage!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  startedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  completedAt!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class DataImportRunResponseDto {
  @ApiProperty({ type: DataImportRunDto })
  data!: DataImportRunDto;
}
