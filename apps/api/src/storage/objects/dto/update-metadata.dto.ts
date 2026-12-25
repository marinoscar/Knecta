import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const updateMetadataSchema = z.object({
  metadata: z.record(z.unknown()),
});

export class UpdateMetadataDto extends createZodDto(updateMetadataSchema) {}
