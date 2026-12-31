import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  mcpSettingsSchema,
  mcpSettingsPatchSchema,
  dataAgentSettingsSchema,
  dataAgentSettingsPatchSchema,
  benchmarksSettingsSchema,
  benchmarksSettingsPatchSchema,
  authSettingsInputSchema,
  authSettingsPatchSchema,
  semanticModelSettingsSchema,
  semanticModelSettingsPatchSchema,
  ontologyDoctorSettingsInputSchema,
  ontologyDoctorSettingsPatchSchema,
  apiDocsSettingsSchema,
  apiDocsSettingsPatchSchema,
  aiUsageSettingsSchema,
  aiUsageSettingsPatchSchema,
  changeHistorySettingsSchema,
  changeHistorySettingsPatchSchema,
  accessSettingsPatchSchema,
  llmSettingsPatchSchema,
  agentPhasesSchema,
  semanticModelAgentConfigSchema,
} from '../../common/schemas/settings.schema';

const notificationChannelConfigSchema = z.object({
  enabled: z.boolean(),
});

const agentProviderConfigSchema = z.object({
  temperature: z.number().min(0).max(2).optional(),
  model: z.string().max(100).optional(),
  reasoningLevel: z.string().max(50).optional(),
  /** Per-phase model and effort (DA2.9). Replaced as a whole on PATCH. */
  phases: agentPhasesSchema.optional(),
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
      semanticModel: semanticModelAgentConfigSchema.optional(),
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
  benchmarks: benchmarksSettingsSchema.optional(),
  auth: authSettingsInputSchema.optional(),
  semanticModel: semanticModelSettingsSchema.optional(),
  ontologyDoctor: ontologyDoctorSettingsInputSchema.optional(),
  apiDocs: apiDocsSettingsSchema.optional(),
  aiUsage: aiUsageSettingsSchema.optional(),
  changeHistory: changeHistorySettingsSchema.optional(),
  /** A switch left out keeps its stored value (ACC.8, #1382). */
  access: accessSettingsPatchSchema.optional(),
  /** Left out, it keeps its stored value (#1562). */
  llm: llmSettingsPatchSchema.optional(),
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
      semanticModel: semanticModelAgentConfigSchema.optional(),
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
  benchmarks: benchmarksSettingsPatchSchema.optional(),
  auth: authSettingsPatchSchema.optional(),
  semanticModel: semanticModelSettingsPatchSchema.optional(),
  ontologyDoctor: ontologyDoctorSettingsPatchSchema.optional(),
  apiDocs: apiDocsSettingsPatchSchema.optional(),
  aiUsage: aiUsageSettingsPatchSchema.optional(),
  changeHistory: changeHistorySettingsPatchSchema.optional(),
  access: accessSettingsPatchSchema.optional(),
  llm: llmSettingsPatchSchema.optional(),
});

export class PatchSystemSettingsDto extends createZodDto(
  patchSystemSettingsSchema,
) {}
