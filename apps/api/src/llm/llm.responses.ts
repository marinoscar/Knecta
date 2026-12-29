import { z } from 'zod';
import { STRUCTURED_OUTPUT_WAYS } from './own-server/config';
import { component, dateTime, openObject } from '../openapi/response-schema';

const CheckSchema = z.object({
  status: z.enum(['passed', 'failed', 'skipped']),
  message: z.string().optional().describe('Why the check failed or was skipped, or what a pass depended on. At most 500 characters, never a credential.'),
});

const LlmProviderTestChecksSchema = component(
  'LlmProviderTestChecks',
  z.object({
    connection: CheckSchema,
    structuredOutput: CheckSchema,
    toolCalling: CheckSchema,
  }),
);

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
    lastTestChecks: LlmProviderTestChecksSchema.nullable().describe('The three checks of the last test; null before the first test that ran them.'),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const LlmProviderSummarySchema = component(
  'LlmProviderSummary',
  LlmProviderSchema.pick({ id: true, type: true, name: true, enabled: true, isDefault: true, model: true }).extend(
    LlmProviderSchema.pick({ lastTestedAt: true, lastTestResult: true, lastTestMessage: true, lastTestChecks: true }).partial().shape,
  ),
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
    success: z.boolean().describe('The result of the connection check alone.'),
    message: z.string(),
    checks: LlmProviderTestChecksSchema,
    structuredOutputProposal: z
      .enum(STRUCTURED_OUTPUT_WAYS)
      .optional()
      .describe('Only for `openai_compatible`: the `structuredOutput` setting that works, when the configured one does not.'),
  }),
);
