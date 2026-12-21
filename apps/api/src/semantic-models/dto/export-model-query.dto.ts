import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * `GET /api/semantic-models/:id/export` (SMQ.17, #325).
 * `spec=0.1.1` (default) is the stored shape; `spec=0.3` the Ossie
 * 0.3.0.dev0 development shape, produced by the export adapter.
 */
export const exportModelQuerySchema = z.object({
  format: z.enum(['yaml', 'json']).default('yaml'),
  spec: z.enum(['0.1.1', '0.3']).default('0.1.1'),
});

export type ExportModelQuery = z.infer<typeof exportModelQuerySchema>;

export class ExportModelQueryDto extends createZodDto(exportModelQuerySchema) {}
