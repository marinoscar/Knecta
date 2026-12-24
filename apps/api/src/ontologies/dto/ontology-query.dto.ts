import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const ontologyQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
  status: z.enum(['creating', 'ready', 'failed', 'deleting']).optional(),
  // "Available in the Data Agent" filter; a query string is text, so only
  // the words true and false are accepted.
  dataAgentEnabled: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  sortBy: z.enum(['name', 'status', 'createdAt', 'updatedAt']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

export class OntologyQueryDto extends createZodDto(ontologyQuerySchema) {}
