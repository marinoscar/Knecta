import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { timeZoneSchema } from '../../common/time/time-zone';

// Full replacement (PUT)
export const updateUserSettingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  profile: z.object({
    displayName: z.string().max(100).optional(),
    useProviderImage: z.boolean(),
    customImageUrl: z.string().url().nullable().optional(),
  }),
  defaultProvider: z.string().max(50).optional(),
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
  timeZone: timeZoneSchema.optional(),
});

export class UpdateUserSettingsDto extends createZodDto(
  updateUserSettingsSchema,
) {}

// Partial update (PATCH) - JSON Merge Patch style
export const patchUserSettingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']).optional(),
  profile: z
    .object({
      displayName: z.string().max(100).optional(),
      useProviderImage: z.boolean().optional(),
      customImageUrl: z.string().url().nullable().optional(),
    })
    .optional(),
  defaultProvider: z.string().max(50).optional(),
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
  /** `null` removes the saved zone; absent keeps it. */
  timeZone: timeZoneSchema.nullable().optional(),
});

export class PatchUserSettingsDto extends createZodDto(
  patchUserSettingsSchema,
) {}
