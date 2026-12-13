import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const consentDecisionSchema = z.object({
  approve: z.boolean(),
  scopes: z.array(z.string().min(1).max(64)).max(16).optional(),
});

export class ConsentDecisionDto extends createZodDto(consentDecisionSchema) {}
