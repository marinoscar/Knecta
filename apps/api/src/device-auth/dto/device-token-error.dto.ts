import { ApiProperty } from '@nestjs/swagger';

/**
 * Error response DTO for device token polling
 * The RFC 8628 (section 3.5) body, sent unchanged with status 400.
 */
export class DeviceTokenErrorDto {
  @ApiProperty({
    description: 'Error code',
    enum: [
      'authorization_pending',
      'slow_down',
      'expired_token',
      'access_denied',
      'invalid_grant',
      'invalid_request',
    ],
    example: 'authorization_pending',
  })
  error!: string;

  @ApiProperty({
    description: 'Human-readable error description',
    example: 'The authorization request is still pending',
  })
  error_description!: string;
}
