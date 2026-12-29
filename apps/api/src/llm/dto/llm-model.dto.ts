import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { agentPhaseConfigSchema } from '../../common/schemas/settings.schema';
import { DATA_AGENT_PHASES, type DataAgentModelPhase } from '../../common/types/agent-phases';
import { modelPricesSchema } from '../registered-model-facts';

/** The lengths of the columns of `llm_models`. */
const modelName = z.string().trim().min(1).max(200);
const displayName = z.string().trim().min(1).max(100);
const description = z.string().trim().max(200);

const stepSchema = agentPhaseConfigSchema
  .extend({
    model: z.string().trim().max(200).optional(),
    lookupModel: z.string().trim().max(200).optional().describe('Azure OpenAI only: the model behind the deployment of this step, for its capabilities, context window and price.'),
  })
  .strict();

/** Settings per step of the Data Agent. A step without an entry uses the model itself and the Agent configuration. */
export const modelStepsSchema = z
  .object(
    Object.fromEntries(DATA_AGENT_PHASES.map((phase) => [phase, stepSchema.optional()])) as Record<
      DataAgentModelPhase,
      z.ZodOptional<typeof stepSchema>
    >,
  )
  .strict();

const testToken = z.string().max(100).describe('From a passed test of the same model and steps, at most 15 minutes old. One that does not fit counts as no test.');
const test = z.boolean().describe('Run the test first, unless `testToken` is one of a passed test.');

/** What POST and PATCH share. Strict: a field that cannot be changed is refused, not dropped. */
const facts = {
  steps: modelStepsSchema.nullable().optional(),
  contextWindow: z.number().int().min(1).max(100_000_000).nullable().optional(),
  prices: modelPricesSchema.nullable().optional(),
  testToken: testToken.optional(),
  test: test.optional(),
};

export const createLlmModelSchema = z
  .object({ model: modelName, name: displayName, description: description.nullable().optional(), ...facts })
  .strict();

export const updateLlmModelSchema = z
  .object({
    name: displayName.optional(),
    description: description.nullable().optional(),
    position: z.number().int().min(0).max(10_000).optional(),
    enabled: z.boolean().optional(),
    ...facts,
  })
  .strict();

export const testLlmModelSchema = z.object({ model: modelName, steps: modelStepsSchema.nullable().optional() }).strict();

/** The first model of a new provider. */
export const firstModelSchema = createLlmModelSchema.pick({ model: true, name: true, description: true });

export class CreateLlmModelDto extends createZodDto(createLlmModelSchema) {}
export class UpdateLlmModelDto extends createZodDto(updateLlmModelSchema) {}
export class TestLlmModelDto extends createZodDto(testLlmModelSchema) {}
export class SetDefaultLlmModelDto extends createZodDto(z.object({ modelId: z.string().uuid() }).strict()) {}
export class ListLlmProvidersQueryDto extends createZodDto(
  z.object({ scope: z.enum(['all']).optional().describe('`all`: every provider, disabled ones too, with its models.') }),
) {}
