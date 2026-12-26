import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const restoreElementSchema = z.object({
  dryRun: z.boolean().optional().describe('Write nothing and answer what the restore would do.'),
  reason: z.string().max(500).optional().describe('Why, kept with the new version. Never logged or audited.'),
});

export class RestoreElementDto extends createZodDto(restoreElementSchema) {}
