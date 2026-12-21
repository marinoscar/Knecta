import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * Body of POST /api/auth/password/change (AUTH.6). `currentPassword` may be
 * left out only when the user has no password yet or must change it, and
 * then only from a session that signed in less than 10 minutes ago. The new
 * password is checked against the policy (at most 128 characters); anything
 * over 1024 is refused before hashing.
 */
export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(1024).optional(),
  newPassword: z.string().min(1).max(1024),
});

export class PasswordChangeDto extends createZodDto(passwordChangeSchema) {}
