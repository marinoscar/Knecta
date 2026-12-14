import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PAT_DURATION_UNITS } from './create-pat.dto';

/** Returned once, at creation: the only response that carries the raw token. */
export class CreatedPatResponseDto {
  @ApiProperty({ description: 'The raw token. Shown once; only its SHA-256 hash is stored.', example: 'pat_3f2a…' })
  token!: string;

  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ description: 'Display prefix (pat_ + 4 hex characters)', example: 'pat_3f2a' })
  tokenPrefix!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

/** A token in the caller's list: never the hash or the raw token. */
export class PatListItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: 'pat_3f2a' })
  tokenPrefix!: string;

  @ApiProperty()
  durationValue!: number;

  @ApiProperty({ enum: PAT_DURATION_UNITS })
  durationUnit!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: Date;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  lastUsedAt!: Date | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  revokedAt!: Date | null;
}
