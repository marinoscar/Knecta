/**
 * OAuth provider information
 */
export class AuthProviderDto {
  name!: string;
  enabled!: boolean;
}

/**
 * Email and password sign-in state
 */
export class PasswordSignInDto {
  enabled!: boolean;
}

/**
 * Response for listing the enabled sign-in methods
 */
export class AuthProvidersResponseDto {
  providers!: AuthProviderDto[];
  password!: PasswordSignInDto;
}
