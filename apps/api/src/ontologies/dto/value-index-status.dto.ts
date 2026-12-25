import { ApiProperty } from '@nestjs/swagger';
import { JobProgressDto } from '../../common/jobs/job-progress.dto';
import type { ValueIndexJobState, ValueIndexStatus } from '../value-index/value-index.types';

export class ValueIndexProgressDto {
  @ApiProperty({ example: 3 })
  fieldsDone!: number;

  @ApiProperty({ example: 20, description: '0 until the fields are counted' })
  fieldsTotal!: number;

  @ApiProperty({ format: 'date-time' })
  startedAt!: string;
}

export class ValueIndexFieldDto {
  @ApiProperty({ example: 'customers' })
  dataset!: string;

  @ApiProperty({ example: 'state' })
  field!: string;

  @ApiProperty()
  indexed!: boolean;

  @ApiProperty({ type: Number, nullable: true, example: 50 })
  distinctCount!: number | null;

  @ApiProperty({ type: String, nullable: true, example: null, description: 'Code of the reason the field is not indexed' })
  reasonSkipped!: string | null;

  @ApiProperty({ format: 'date-time' })
  refreshedAt!: string;
}

/** The state of the value index: counts, names and codes, never a stored value. */
export class ValueIndexStatusDto implements ValueIndexStatus {
  @ApiProperty({ format: 'uuid' })
  ontologyId!: string;

  @ApiProperty({ description: 'dataAgent.valueIndex.enabled' })
  enabled!: boolean;

  @ApiProperty({ enum: ['idle', 'running'] })
  state!: ValueIndexJobState;

  @ApiProperty({ type: ValueIndexProgressDto, nullable: true, description: 'Of the running refresh; refresh has the same and its outcome' })
  progress!: ValueIndexProgressDto | null;

  @ApiProperty({
    type: JobProgressDto,
    nullable: true,
    description:
      'The last refresh (kind value_refresh, one step index_fields, counted in fields), running or ended (completed, failed or cancelled); null when there was none. errorCode of a failed one: interrupted, model_source_missing or internal',
  })
  refresh!: JobProgressDto | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastRefreshedAt!: string | null;

  @ApiProperty()
  fieldsIndexed!: number;

  @ApiProperty()
  fieldsSkipped!: number;

  @ApiProperty()
  valuesStored!: number;

  @ApiProperty({ type: [ValueIndexFieldDto] })
  fields!: ValueIndexFieldDto[];
}
