import { z } from 'zod';
import { component, dateTime } from '../openapi/response-schema';

export const CreatedAccessTokenSchema = component(
  'CreatedAccessToken',
  z.object({
    token: z.string().describe('The raw token. Shown once; only its SHA-256 hash is stored.'),
    id: z.string(),
    name: z.string(),
    tokenPrefix: z.string().describe('Display prefix (pat_ + 4 hex characters)'),
    expiresAt: z.string(),
    createdAt: z.string(),
  }).describe('Returned once, at creation: the only response that carries the raw token.'),
);

export const AccessTokenSchema = component(
  'AccessToken',
  z.object({
    id: z.string(),
    name: z.string(),
    tokenPrefix: z.string(),
    durationValue: z.number(),
    durationUnit: z.string().describe('minutes, days or months'),
    expiresAt: dateTime(),
    lastUsedAt: dateTime().nullable(),
    createdAt: dateTime(),
    revokedAt: dateTime().nullable(),
  }).describe("A token in the caller's list: never the hash or the raw token."),
);
