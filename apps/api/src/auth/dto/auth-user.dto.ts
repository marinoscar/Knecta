import { ApiProperty } from '@nestjs/swagger';

/**
 * Role information
 */
export class RoleDto {
  @ApiProperty({
    example: 'admin',
    description: 'Role name',
  })
  name!: string;
}

/**
 * One way the user signs in: a linked identity (`google`, `microsoft`, or
 * `local` for email and password).
 */
export class SignInMethodDto {
  @ApiProperty({ example: 'google', description: 'Provider: google, microsoft or local (email and password)' })
  provider!: string;

  @ApiProperty({ example: 'user@example.com', nullable: true, description: 'Email the provider reported' })
  email!: string | null;

  @ApiProperty({ example: '2026-12-21T10:00:00.000Z', description: 'When the method was linked' })
  linkedAt!: Date;
}

/**
 * The user's password status. Never the password or its hash.
 */
export class PasswordStatusDto {
  @ApiProperty({ example: true, description: 'Whether the user has a password' })
  set!: boolean;

  @ApiProperty({ example: '2026-12-21T10:00:00.000Z', nullable: true, description: 'When it was last set' })
  changedAt!: Date | null;

  @ApiProperty({ example: false, description: 'It must be changed before anything else' })
  mustChange!: boolean;
}

/**
 * Current authenticated user information
 */
export class CurrentUserDto {
  @ApiProperty({
    example: '123e4567-e89b-12d3-a456-426614174000',
    description: 'User ID',
  })
  id!: string;

  @ApiProperty({
    example: 'user@example.com',
    description: 'User email address',
  })
  email!: string;

  @ApiProperty({
    example: 'John Doe',
    description: 'Display name (computed from override or provider)',
    nullable: true,
  })
  displayName!: string | null;

  @ApiProperty({
    example: 'https://example.com/avatar.jpg',
    description: 'Profile image URL (computed from override or provider)',
    nullable: true,
  })
  profileImageUrl!: string | null;

  @ApiProperty({
    example: true,
    description: 'Whether the user account is active',
  })
  isActive!: boolean;

  @ApiProperty({
    type: [RoleDto],
    description: 'User roles',
  })
  roles!: RoleDto[];

  @ApiProperty({
    type: [String],
    example: ['system_settings:read', 'users:write'],
    description: 'User permissions (aggregated from roles)',
  })
  permissions!: string[];

  @ApiProperty({ type: [SignInMethodDto], description: 'Linked sign-in methods (AUTH.6)' })
  signInMethods!: SignInMethodDto[];

  @ApiProperty({ type: PasswordStatusDto, description: 'Password status (never the password or a hash)' })
  password!: PasswordStatusDto;

  @ApiProperty({ example: 2, description: 'Live sessions: refresh tokens neither revoked nor expired' })
  activeSessions!: number;

  @ApiProperty({
    example: false,
    description:
      'The user must choose a new password: until then only /auth/me, /auth/logout, /auth/refresh, ' +
      '/auth/password/change and /auth/providers answer; everything else is 403 PASSWORD_CHANGE_REQUIRED',
  })
  passwordChangeRequired!: boolean;

  @ApiProperty({
    example: false,
    description:
      'The first administrator: active, email equal to INITIAL_ADMIN_EMAIL and the Admin role. ' +
      'Only this user may switch email and password sign-in (PUT /api/admin/auth/password-sign-in)',
  })
  isSuperAdmin!: boolean;
}

/**
 * JWT token response
 */
export class TokenResponseDto {
  @ApiProperty({
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
    description: 'JWT access token',
  })
  accessToken!: string;

  @ApiProperty({
    example: 900,
    description: 'Token expiration time in seconds',
  })
  expiresIn!: number;
}
