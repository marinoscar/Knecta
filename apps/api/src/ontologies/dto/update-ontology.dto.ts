import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * Body of PATCH /api/ontologies/:id. Today it carries only the "Available in
 * the Data Agent" switch (BM.2); unknown keys are refused.
 */
export const updateOntologySchema = z
  .object({
    dataAgentEnabled: z.boolean(),
  })
  .strict();

export class UpdateOntologyDto extends createZodDto(updateOntologySchema) {}
