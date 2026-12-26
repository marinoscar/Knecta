/**
 * Role information
 */
export class RoleDto {
  name!: string;
}

/**
 * One way the user signs in: a linked identity (`google`, `microsoft`, or
 * `local` for email and password).
 */
export class SignInMethodDto {
  provider!: string;
  email!: string | null;
  linkedAt!: Date;
}

/**
 * The user's password status. Never the password or its hash.
 */
export class PasswordStatusDto {
  set!: boolean;
  changedAt!: Date | null;
  mustChange!: boolean;
}

/**
 * Current authenticated user information
 */
export class CurrentUserDto {
  id!: string;
  email!: string;
  displayName!: string | null;
  profileImageUrl!: string | null;
  isActive!: boolean;
  timeZone!: string | null;
  roles!: RoleDto[];
  permissions!: string[];
  signInMethods!: SignInMethodDto[];
  password!: PasswordStatusDto;
  activeSessions!: number;
  passwordChangeRequired!: boolean;
  isSuperAdmin!: boolean;
}

/**
 * JWT token response
 */
export class TokenResponseDto {
  accessToken!: string;
  expiresIn!: number;
}
