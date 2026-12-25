import { z } from 'zod';
import { component } from '../openapi/response-schema';

export const PasswordMethodStatusSchema = component(
  'PasswordMethodStatus',
  z.object({
    enabled: z.boolean().describe('Effective: the setting, or forced on'),
    setting: z.boolean().describe('The auth.password.enabled system setting'),
    forced: z.boolean().describe('No single sign-on provider is configured'),
    canSwitch: z.boolean().describe('The caller is the first administrator'),
  }).describe('Email and password sign-in: a system setting, not a variable. `enabled` is the effective state (setting on, or forced on because no single sign-on provider is configured); `canSwitch` is true only for the super administrator.'),
);

export const AuthMethodStatusSchema = component(
  'AuthMethodStatus',
  z.object({
    enabled: z.boolean(),
    variable: z.string(),
  }).describe('One sign-in method and the environment variable(s) that switch it on.'),
);

export const AuthStatusSchema = component(
  'AuthStatus',
  z.object({
    methods: z.object({
      password: PasswordMethodStatusSchema,
      google: AuthMethodStatusSchema,
      microsoft: AuthMethodStatusSchema,
    }),
    users: z.object({
      total: z.number(),
      withPassword: z.number(),
      withSso: z.number(),
      locked: z.number(),
      mustChange: z.number(),
      passwordOnly: z.number().describe('Users with a password and no single sign-on identity.'),
    }),
    initialAdmin: z.object({
      email: z.string().nullable(),
      method: z.enum(['password', 'sso']),
      state: z.enum(['not_created', 'temporary_password', 'set_up']),
    }),
  }).describe('`GET /api/admin/auth-status`. Counts and switches only: never a password or a hash.'),
);

export const PasswordSignInSwitchResultSchema = component(
  'PasswordSignInSwitchResult',
  z.object({
    enabled: z.boolean().describe('The stored setting after the change.'),
    effective: z.boolean().describe('Effective state: the setting, or forced on without single sign-on.'),
    forced: z.boolean().describe('No single sign-on provider is configured.'),
  }),
);
