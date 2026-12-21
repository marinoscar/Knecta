import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * Bodies of the administrator routes of AUTH.5 (epic #381). The email is
 * trimmed and lower case. A password is checked against the policy in the
 * service (400 PASSWORD_POLICY); here only its type and an upper bound
 * (nothing over 1024 characters reaches the hasher; the policy allows 128).
 */
const emailField = z.string().trim().toLowerCase().email('Invalid email format').max(320);
const roleField = z.string().trim().min(1, 'A role is required').max(50);
const passwordField = z.string().min(1, 'A password is required').max(1024);

export const createUserSchema = z.object({
  email: emailField,
  role: roleField,
  password: passwordField,
  mustChange: z.boolean().default(true),
});

export class CreateUserDto extends createZodDto(createUserSchema) {}

export const setUserPasswordSchema = z.object({
  password: passwordField,
  mustChange: z.boolean().default(true),
});

export class SetUserPasswordDto extends createZodDto(setUserPasswordSchema) {}

export const inviteUserSchema = z.object({
  email: emailField,
  role: roleField,
});

export class InviteUserDto extends createZodDto(inviteUserSchema) {}
