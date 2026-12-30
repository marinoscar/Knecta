import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { timeZoneSchema } from '../../common/time/time-zone';

/** Sent by clients from before #1393. */
const ignoredDefaultProvider = z.string().max(50).nullable().optional().describe('Deprecated and ignored: use defaultModelId');

// Full replacement (PUT)
export const updateUserSettingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  profile: z.object({
    displayName: z.string().max(100).optional(),
    useProviderImage: z.boolean(),
    customImageUrl: z.string().url().nullable().optional(),
  }),
  /** The model you ask with by default (`GET /llm/models`); absent or `null` removes it (#1393). */
  defaultModelId: z.string().uuid().nullable().optional(),
  defaultProvider: ignoredDefaultProvider,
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
  /** The model you ask with by default (`GET /llm/models`); `null` removes it, absent keeps it (#1393). */
  defaultModelId: z.string().uuid().nullable().optional(),
  defaultProvider: ignoredDefaultProvider,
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
