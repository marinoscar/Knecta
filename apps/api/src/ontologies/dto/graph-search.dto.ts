import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const GRAPH_SEARCH_MAX_QUERY = 200;
export const GRAPH_SEARCH_MAX_LIMIT = 50;
export const GRAPH_SEARCH_DEFAULT_LIMIT = 20;

/** `GET /api/ontologies/:id/graph/search` query (OB.8). */
export const graphSearchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(1, 'q must not be empty')
    .max(GRAPH_SEARCH_MAX_QUERY, `q must be at most ${GRAPH_SEARCH_MAX_QUERY} characters`),
  limit: z.coerce.number().int().min(1).max(GRAPH_SEARCH_MAX_LIMIT).default(GRAPH_SEARCH_DEFAULT_LIMIT),
});

export class GraphSearchQueryDto extends createZodDto(graphSearchQuerySchema) {}
