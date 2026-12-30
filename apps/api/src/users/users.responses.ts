import { z } from 'zod';
import { component, dateTime, pageOf } from '../openapi/response-schema';

const dailyTokenCap = () => z.number().nullable().describe('Most AI tokens in a UTC day; null: no cap of their own.');

export const UserDetailSchema = component(
  'UserDetail',
  z.object({
    id: z.string(),
    email: z.string(),
    displayName: z.string().nullable(),
    providerDisplayName: z.string().nullable(),
    profileImageUrl: z.string().nullable(),
    providerProfileImageUrl: z.string().nullable(),
    isActive: z.boolean(),
    dailyTokenCap: dailyTokenCap(),
    roles: z.array(z.string()),
    identities: z.array(z.object({
      createdAt: dateTime(),
      provider: z.string(),
      providerEmail: z.string().nullable(),
    })),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const UpdatedUserSchema = component(
  'UpdatedUser',
  z.object({
    id: z.string(),
    email: z.string(),
    displayName: z.string().nullable(),
    providerDisplayName: z.string().nullable(),
    profileImageUrl: z.string().nullable(),
    providerProfileImageUrl: z.string().nullable(),
    isActive: z.boolean(),
    dailyTokenCap: dailyTokenCap(),
    roles: z.array(z.string()),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const UserInvitationSchema = component(
  'UserInvitation',
  z.object({
    id: z.string(),
    email: z.string(),
    role: z.string(),
    status: z.literal('invited'),
  }),
);

export const GeneratedPasswordSchema = component(
  'GeneratedPassword',
  z.object({
    password: z.string(),
  }),
);

export const UserListItemSchema = component(
  'UserListItem',
  z.object({
    id: z.string(),
    email: z.string(),
    displayName: z.string().nullable(),
    providerDisplayName: z.string().nullable(),
    profileImageUrl: z.string().nullable(),
    providerProfileImageUrl: z.string().nullable(),
    isActive: z.boolean(),
    dailyTokenCap: dailyTokenCap(),
    roles: z.array(z.string()),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    signInMethods: z.array(z.enum(['google', 'microsoft', 'local'])),
    passwordStatus: z.enum(['set', 'none', 'must_change', 'locked']),
    status: z.enum(['active', 'disabled', 'invited']),
    lockedUntil: z.string().nullable(),
    ownedItemCount: z.number().describe('Connections, semantic models and ontologies the person owns. They keep their owner when the person is disabled.'),
  }).describe('One row of GET /api/users (and the result of POST /api/users).'),
);

export const UserPageSchema = component(
  'UserPage',
  z.object({
    ...pageOf(UserListItemSchema),
  }),
);
