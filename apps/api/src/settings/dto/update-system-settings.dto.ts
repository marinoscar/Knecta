import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  mcpSettingsSchema,
  mcpSettingsPatchSchema,
  dataAgentSettingsSchema,
  dataAgentSettingsPatchSchema,
} from '../../common/schemas/settings.schema';

const notificationChannelConfigSchema = z.object({
  enabled: z.boolean(),
});

const agentProviderConfigSchema = z.object({
  temperature: z.number().min(0).max(2).optional(),
  model: z.string().max(100).optional(),
  reasoningLevel: z.string().max(50).optional(),
});

const agentConfigSchema = z.record(z.string(), agentProviderConfigSchema.optional());

// Full replacement (PUT)
export const updateSystemSettingsSchema = z.object({
  ui: z.object({
    allowUserThemeOverride: z.boolean(),
  }),
  features: z.record(z.string(), z.boolean()),
  agentConfigs: z
    .object({
      dataAgent: agentConfigSchema.optional(),
      semanticModel: agentConfigSchema.optional(),
    })
    .optional(),
  notifications: z
    .object({
      email: notificationChannelConfigSchema.optional(),
      sms: notificationChannelConfigSchema.optional(),
    })
    .optional(),
  mcp: mcpSettingsSchema.optional(),
  dataAgent: dataAgentSettingsSchema.optional(),
});

export class UpdateSystemSettingsDto extends createZodDto(
  updateSystemSettingsSchema,
) {}

// Partial update (PATCH)
export const patchSystemSettingsSchema = z.object({
  ui: z
    .object({
      allowUserThemeOverride: z.boolean().optional(),
    })
    .optional(),
  features: z.record(z.string(), z.boolean()).optional(),
  agentConfigs: z
    .object({
      dataAgent: agentConfigSchema.optional(),
      semanticModel: agentConfigSchema.optional(),
    })
    .optional(),
  notifications: z
    .object({
      email: notificationChannelConfigSchema.optional(),
      sms: notificationChannelConfigSchema.optional(),
    })
    .optional(),
  mcp: mcpSettingsPatchSchema.optional(),
  dataAgent: dataAgentSettingsPatchSchema.optional(),
});

export class PatchSystemSettingsDto extends createZodDto(
  patchSystemSettingsSchema,
) {}
