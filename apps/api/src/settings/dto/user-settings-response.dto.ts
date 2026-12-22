import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const userSettingsResponseSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  profile: z.object({
    displayName: z.string().nullable().optional(),
    useProviderImage: z.boolean(),
    customImageUrl: z.string().url().nullable().optional(),
  }),
  defaultProvider: z.string().optional(),
  notifications: z
    .object({
      browser: z.boolean().optional(),
      email: z.boolean().optional(),
      sms: z.boolean().optional(),
    })
    .optional(),
  dataAgent: z
    .object({
      activityLogOpen: z.boolean().optional(),
    })
    .optional(),
  updatedAt: z.date(),
  version: z.number(),
});

export class UserSettingsResponseDto extends createZodDto(
  userSettingsResponseSchema,
) {}
