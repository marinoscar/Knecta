import { z } from 'zod';
import { component, dateTime } from '../openapi/response-schema';

export const RefreshedSessionSchema = component(
  'RefreshedSession',
  z.object({
    accessToken: z.string().describe('JWT access token'),
    expiresIn: z.number().describe('Token expiration time in seconds'),
  }),
);

export const AuthProviderSchema = component(
  'AuthProvider',
  z.object({
    name: z.string().describe('OAuth provider name'),
    enabled: z.boolean().describe('Whether the provider is enabled'),
  }).describe('OAuth provider information'),
);

export const PasswordSignInSchema = component(
  'PasswordSignIn',
  z.object({
    enabled: z.boolean().describe('Whether email and password sign-in is on: the auth.password.enabled setting, or forced on without single sign-on'),
  }).describe('Email and password sign-in state'),
);

export const AuthProvidersSchema = component(
  'AuthProviders',
  z.object({
    providers: z.array(AuthProviderSchema).describe('Enabled OAuth providers (only those whose client id and secret are set; may be empty)'),
    password: PasswordSignInSchema.describe('Email and password sign-in'),
  }).describe('Response for listing the enabled sign-in methods'),
);

export const UserRoleSchema = component(
  'UserRole',
  z.object({
    name: z.string().describe('Role name'),
  }).describe('Role information'),
);

export const LinkedSignInMethodSchema = component(
  'LinkedSignInMethod',
  z.object({
    provider: z.string().describe('Provider: google, microsoft or local (email and password)'),
    email: z.string().nullable().describe('Email the provider reported'),
    linkedAt: dateTime().describe('When the method was linked'),
  }).describe('One way the user signs in: a linked identity (`google`, `microsoft`, or `local` for email and password).'),
);

export const OwnPasswordStatusSchema = component(
  'OwnPasswordStatus',
  z.object({
    set: z.boolean().describe('Whether the user has a password'),
    changedAt: dateTime().nullable().describe('When it was last set'),
    mustChange: z.boolean().describe('It must be changed before anything else'),
  }).describe("The user's password status. Never the password or its hash."),
);

export const CurrentUserSchema = component(
  'CurrentUser',
  z.object({
    id: z.string().describe('User ID'),
    email: z.string().describe('User email address'),
    displayName: z.string().nullable().describe('Display name (computed from override or provider)'),
    profileImageUrl: z.string().nullable().describe('Profile image URL (computed from override or provider)'),
    isActive: z.boolean().describe('Whether the user account is active'),
    timeZone: z.string().nullable().describe('The saved IANA time zone id or "UTC"; null when not chosen'),
    roles: z.array(UserRoleSchema).describe('User roles'),
    permissions: z.array(z.string()).describe('User permissions (aggregated from roles)'),
    signInMethods: z.array(LinkedSignInMethodSchema).describe('Linked sign-in methods (AUTH.6)'),
    password: OwnPasswordStatusSchema.describe('Password status (never the password or a hash)'),
    activeSessions: z.number().describe('Live sessions: refresh tokens neither revoked nor expired'),
    passwordChangeRequired: z.boolean().describe('The user must choose a new password: until then only /auth/me, /auth/logout, /auth/refresh, /auth/password/change and /auth/providers answer; everything else is 403 PASSWORD_CHANGE_REQUIRED'),
    isSuperAdmin: z.boolean().describe('The first administrator: active, email equal to INITIAL_ADMIN_EMAIL and the Admin role. Only this user may switch email and password sign-in (PUT /api/admin/auth/password-sign-in)'),
  }).describe('Current authenticated user information'),
);

export const PasswordSessionSchema = component(
  'PasswordSession',
  z.object({
    accessToken: z.string().describe('Web session access token (JWT). Carries `pcr: true` when a change is required.'),
    expiresIn: z.number().describe('Lifetime of the access token in seconds.'),
    passwordChangeRequired: z.boolean().describe('The user must choose a new password before anything else.'),
  }),
);
