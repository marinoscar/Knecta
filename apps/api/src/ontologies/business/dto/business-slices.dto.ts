import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  ATTRIBUTES_MAX_CONCEPTS,
  HIERARCHY_DEFAULT_LIMIT,
  LIST_DEFAULT_PAGE_SIZE,
  LIST_MAX_PAGE_SIZE,
  NEIGHBOURHOOD_DEFAULT_LIMIT,
  NEIGHBOURHOOD_MAX_DEPTH,
  NEIGHBOURHOOD_MAX_LIMIT,
} from '../business-slices';

/** Query strings of the slice endpoints (BO.7). */
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const STATUSES = ['none', 'partial', 'conflicting', 'mapped'] as const;

/** One value, a comma-separated list, or a repeated parameter. */
const list = <T extends z.ZodTypeAny>(item: T) =>
  z.preprocess(
    (v) =>
      v === undefined
        ? undefined
        : (Array.isArray(v) ? v : [v])
            .flatMap((x) => String(x).split(','))
            .map((x) => x.trim())
            .filter(Boolean),
    z.array(item).max(50).optional(),
  );

export const listConceptsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(LIST_MAX_PAGE_SIZE).default(LIST_DEFAULT_PAGE_SIZE),
  /** Prefix or contains, case-insensitive, on name, display name and synonyms. */
  q: z.string().trim().max(200).optional(),
  /** A domain name; `Unassigned` matches concepts without one. */
  domain: z.string().trim().min(1).max(200).optional(),
  /** One status or a comma-separated list. */
  status: list(z.enum(STATUSES)),
  /** Concepts that are (transitively) a kind of this concept. */
  kindOf: z.string().trim().min(1).max(200).optional(),
  calculated: bool.optional(),
  /** Entity concepts with (true) or without (false) a link to another concept. */
  connected: bool.optional(),
  type: z.enum(['entity', 'value']).optional(),
  /** `name` ascending; `degree` and `attributes` descending, then name. */
  sort: z.enum(['name', 'degree', 'attributes']).default('name'),
});

export const neighbourhoodQuerySchema = z.object({
  depth: z.coerce.number().int().min(1).max(NEIGHBOURHOOD_MAX_DEPTH).default(1),
  limit: z.coerce.number().int().min(1).max(NEIGHBOURHOOD_MAX_LIMIT).default(NEIGHBOURHOOD_DEFAULT_LIMIT),
  /** Group ids to open (repeat the parameter or separate with commas). */
  expand: list(z.string().min(1).max(500)),
});

export const hierarchyQuerySchema = z.object({
  /** Omit for the roots (entity concepts without a declared supertype). */
  parent: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(HIERARCHY_DEFAULT_LIMIT),
});

export const conceptAttributesQuerySchema = z.object({
  /**
   * Concept names: repeat the parameter (one value arrives as a string).
   * Never split on commas; duplicates collapse before the count is checked.
   */
  concept: z.preprocess(
    (v) => (v === undefined ? [] : [...new Set((Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean))]),
    z
      .array(z.string().max(200))
      .min(1, 'Name at least one concept')
      .max(ATTRIBUTES_MAX_CONCEPTS, `Name at most ${ATTRIBUTES_MAX_CONCEPTS} concepts`),
  ),
});

export class ListConceptsQueryDto extends createZodDto(listConceptsQuerySchema) {}
export class NeighbourhoodQueryDto extends createZodDto(neighbourhoodQuerySchema) {}
export class HierarchyQueryDto extends createZodDto(hierarchyQuerySchema) {}
export class ConceptAttributesQueryDto extends createZodDto(conceptAttributesQuerySchema) {}
