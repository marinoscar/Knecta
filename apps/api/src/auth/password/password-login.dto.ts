import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * Body of POST /api/auth/login. The email is the user name (trimmed, lower
 * case). The password is checked as typed; anything over 1024 characters is
 * refused before hashing (no stored password is longer than 128).
 */
export const passwordLoginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1).max(320),
  password: z.string().min(1).max(1024),
});

export class PasswordLoginDto extends createZodDto(passwordLoginSchema) {}

export class PasswordLoginResponseDto {
  /** Web session access token (JWT). Carries `pcr: true` when a change is required. */
  accessToken!: string;
  /** Lifetime of the access token in seconds. */
  expiresIn!: number;
  /** The user must choose a new password before anything else. */
  passwordChangeRequired!: boolean;
}
