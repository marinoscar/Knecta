import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { GENERATION_CONTEXT_MAX_LENGTH } from '../context/generation-context';

/** Body of `PUT /api/semantic-models/:id/context` (SMS.1). An empty string clears the context. */
export const updateGenerationContextSchema = z
  .object({
    context: z.string().max(GENERATION_CONTEXT_MAX_LENGTH),
  })
  .strict();

export class UpdateGenerationContextDto extends createZodDto(updateGenerationContextSchema) {}
export type UpdateGenerationContextBody = z.infer<typeof updateGenerationContextSchema>;
