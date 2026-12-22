import { ApiProperty } from '@nestjs/swagger';

/**
 * OAuth provider information
 */
export class AuthProviderDto {
  @ApiProperty({
    example: 'google',
    description: 'OAuth provider name',
  })
  name!: string;

  @ApiProperty({
    example: true,
    description: 'Whether the provider is enabled',
  })
  enabled!: boolean;
}

/**
 * Email and password sign-in state
 */
export class PasswordSignInDto {
  @ApiProperty({
    example: false,
    description: 'Whether email and password sign-in is on: the auth.password.enabled setting, or forced on without single sign-on',
  })
  enabled!: boolean;
}

/**
 * Response for listing the enabled sign-in methods
 */
export class AuthProvidersResponseDto {
  @ApiProperty({
    type: [AuthProviderDto],
    description:
      'Enabled OAuth providers (only those whose client id and secret are set; may be empty)',
  })
  providers!: AuthProviderDto[];

  @ApiProperty({
    type: PasswordSignInDto,
    description: 'Email and password sign-in',
  })
  password!: PasswordSignInDto;
}
