import { z } from 'zod';
import { component } from '../openapi/response-schema';

export const AboutApiInfoSchema = component(
  'AboutApiInfo',
  z.object({
    commit: z.string().nullable(),
    commitShort: z.string().nullable(),
    ref: z.string().nullable(),
    builtAt: z.string().nullable(),
    startedAt: z.string(),
    uptimeSeconds: z.number(),
    nodeVersion: z.string(),
    environment: z.string(),
  }),
);

export const AboutDatabaseInfoSchema = component(
  'AboutDatabaseInfo',
  z.object({
    status: z.enum(['up', 'down']),
    latestMigration: z.string().nullable(),
    appliedMigrations: z.number().nullable(),
  }),
);

export const AboutRepositoryInfoSchema = component(
  'AboutRepositoryInfo',
  z.object({
    url: z.string(),
    commitUrl: z.string().nullable(),
  }),
);

export const AboutInfoSchema = component(
  'AboutInfo',
  z.object({
    api: AboutApiInfoSchema,
    database: AboutDatabaseInfoSchema,
    repository: AboutRepositoryInfoSchema,
  }),
);
