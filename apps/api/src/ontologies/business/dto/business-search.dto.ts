import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/** Result types of the business search (BO.8). */
export const BUSINESS_SEARCH_TYPES = ['concept', 'relationship', 'kpi', 'rule'] as const;
export type BusinessSearchType = (typeof BUSINESS_SEARCH_TYPES)[number];

/** Kinds of concept a search can be limited to (#851). */
export const BUSINESS_CONCEPT_KINDS = ['entity', 'value'] as const;
export type BusinessConceptKind = (typeof BUSINESS_CONCEPT_KINDS)[number];

export const BUSINESS_SEARCH_MIN_QUERY = 2;
export const BUSINESS_SEARCH_MAX_QUERY = 200;
export const BUSINESS_SEARCH_MAX_LIMIT = 50;
export const BUSINESS_SEARCH_DEFAULT_LIMIT = 20;

/**
 * `GET /api/ontologies/:id/business/search` query (BO.8).
 * `types` is a comma-separated list (default: every type). `conceptKind`
 * limits the concept results to entities or to value types (default: both).
 */
export const businessSearchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(BUSINESS_SEARCH_MIN_QUERY, `q must be at least ${BUSINESS_SEARCH_MIN_QUERY} characters`)
    .max(BUSINESS_SEARCH_MAX_QUERY, `q must be at most ${BUSINESS_SEARCH_MAX_QUERY} characters`),
  types: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === '') return [...BUSINESS_SEARCH_TYPES];
      const parts = [...new Set(v.split(',').map((s) => s.trim()).filter(Boolean))];
      const bad = parts.filter((p) => !(BUSINESS_SEARCH_TYPES as readonly string[]).includes(p));
      if (bad.length > 0 || parts.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `types must be a comma-separated list of ${BUSINESS_SEARCH_TYPES.join(', ')}`,
        });
        return z.NEVER;
      }
      return parts as BusinessSearchType[];
    }),
  limit: z.coerce.number().int().min(1).max(BUSINESS_SEARCH_MAX_LIMIT).default(BUSINESS_SEARCH_DEFAULT_LIMIT),
  conceptKind: z.enum(BUSINESS_CONCEPT_KINDS).optional(),
});

export type BusinessSearchQuery = z.infer<typeof businessSearchQuerySchema>;

export class BusinessSearchQueryDto extends createZodDto(businessSearchQuerySchema) {}
