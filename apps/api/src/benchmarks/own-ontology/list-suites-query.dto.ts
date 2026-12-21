import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** `GET /api/benchmarks/suites?kind=`: narrow the list to built-in or ontology suites (BM.20). */
export const listSuitesQuerySchema = z.object({
  kind: z.enum(['built_in', 'ontology']).optional(),
});

export class ListSuitesQueryDto extends createZodDto(listSuitesQuerySchema) {}
