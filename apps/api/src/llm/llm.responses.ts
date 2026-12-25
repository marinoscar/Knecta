import { z } from 'zod';
import { component, dateTime, openObject } from '../openapi/response-schema';

export const LlmProviderSchema = component(
  'LlmProvider',
  z.object({
    id: z.string(),
    type: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    isDefault: z.boolean(),
    config: openObject('Settings of the provider type. Secret fields are masked as ********.'),
    model: z.string(),
    lastTestedAt: dateTime().nullable(),
    lastTestResult: z.boolean().nullable(),
    lastTestMessage: z.string().nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const LlmProviderSummarySchema = component(
  'LlmProviderSummary',
  LlmProviderSchema.pick({ id: true, type: true, name: true, enabled: true, isDefault: true, model: true }),
);

export const LlmProviderListSchema = component(
  'LlmProviderList',
  z.object({
    providers: z.array(LlmProviderSummarySchema).describe('The enabled providers.'),
  }),
);

export const LlmProviderTestResultSchema = component(
  'LlmProviderTestResult',
  z.object({
    success: z.boolean(),
    message: z.string(),
  }),
);
