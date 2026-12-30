import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { PROVIDER_TYPES } from '../types/provider-config.types';

export const testLlmProviderSchema = z.object({
  type: z.enum(PROVIDER_TYPES),
  config: z.record(z.string(), z.any()).describe('As in a new provider. With `providerId`, a secret sent as ******** or left out is the stored one.'),
  model: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('Exact name of the model at the provider. Without it: the one of the config, else the default of the type.'),
  providerId: z.string().uuid().optional().describe('The stored provider that is being edited.'),
});

export class TestLlmProviderDto extends createZodDto(testLlmProviderSchema) {}
