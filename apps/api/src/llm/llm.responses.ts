import { z } from 'zod';
import { STRUCTURED_OUTPUT_WAYS } from './own-server/config';
import { component, dateTime, jsonColumn, openObject } from '../openapi/response-schema';
import { DATA_AGENT_PHASES } from '../common/types/agent-phases';
import { modelPricesSchema } from './registered-model-facts';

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
  LlmProviderSchema.pick({ id: true, type: true, name: true, enabled: true, isDefault: true }).extend(
    // `model` and the last test: for callers with `llm_providers:write` only
    LlmProviderSchema.pick({ model: true, lastTestedAt: true, lastTestResult: true, lastTestMessage: true, lastTestChecks: true }).partial().shape,
  ),
);

export const LlmProviderListSchema = component(
  'LlmProviderList',
  z.object({
    providers: z.array(LlmProviderSummarySchema).describe('The enabled providers.'),
  }),
);

const ModelStepSchema = z.object({
  model: z.string().optional(),
  lookupModel: z.string().optional().describe('Azure OpenAI only: the model behind the deployment of this step.'),
  reasoningLevel: z.string().optional(),
  temperature: z.number().optional(),
});

export const LlmModelSchema = component(
  'LlmModel',
  z.object({
    id: z.string(),
    providerId: z.string(),
    model: z.string().describe('The exact name at the provider; for Azure OpenAI the deployment, for Databricks the endpoint.'),
    name: z.string().describe('The name people see.'),
    description: z.string().nullable(),
    enabled: z.boolean(),
    isDefault: z.boolean(),
    sharedWith: z
      .enum(['administrators', 'some', 'everyone'])
      .describe('Whom the grants of the model reach: `administrators` without a grant, `some` people or groups, or `everyone`. The default model can be used by everyone whatever this says.'),
    steps: z
      .object(Object.fromEntries(DATA_AGENT_PHASES.map((phase) => [phase, ModelStepSchema.optional()])))
      .nullable()
      .describe('Settings per step of the Data Agent; null when every step uses the model as it is.'),
    position: z.number().int(),
    contextWindow: z.number().int().nullable().describe('Tokens, as an administrator set it.'),
    prices: jsonColumn(modelPricesSchema).nullable().describe('USD per million tokens, as an administrator set them.'),
    lastTestedAt: dateTime().nullable(),
    lastTestResult: z.boolean().nullable().describe('Whether all three checks passed. For a model from before models were registered: the result of its provider, which was the connection alone.'),
    lastTestMessage: z.string().nullable(),
    lastTestChecks: LlmProviderTestChecksSchema.nullable(),
    needsTest: z.boolean().describe('No passed test of the model, its steps and the provider’s configuration as they are now. A model that is on goes on working; switching one on and making it the default need a test.'),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const LlmModelListSchema = component('LlmModelList', z.object({ models: z.array(LlmModelSchema) }));

export const AvailableLlmModelsSchema = component(
  'AvailableLlmModels',
  z.object({
    models: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().nullable(),
        provider: z.object({ id: z.string(), name: z.string() }),
        isDefault: z.boolean(),
        webSearch: z.boolean().describe('The provider of this model can search the web.'),
      }),
    ),
    available: z.boolean().describe('A question of yours finds something to answer with, also when `models` is empty.'),
    defaultWebSearch: z
      .boolean()
      .describe('Whether what answers a question of yours without a model from the list can search the web: a provider without a registered model, or the environment variables. False when nothing answers.'),
  }),
);

export const LlmProvidersWithModelsSchema = component(
  'LlmProvidersWithModels',
  z.object({
    providers: z.array(LlmProviderSchema.extend({ models: z.array(LlmModelSchema) })).describe('Every provider, disabled ones too (`scope=all`).'),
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

export const LlmModelTestResultSchema = component(
  'LlmModelTestResult',
  LlmProviderTestResultSchema.extend({
    testToken: z
      .string()
      .optional()
      .describe('Only when all three checks passed: send it when the model is saved with the same steps, within 15 minutes, in place of another test.'),
  }),
);
