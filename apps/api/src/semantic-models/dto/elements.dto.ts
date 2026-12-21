import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const ELEMENT_KIND_VALUES = ['dataset', 'field', 'relationship', 'metric'] as const;
export const REVIEW_STATUS_VALUES = ['needs_review', 'accepted', 'rejected'] as const;
export const CHECK_STATUS_VALUES = ['passed', 'failed', 'inconclusive', 'not_checked'] as const;

export const ELEMENT_ORIGIN_VALUES = ['declared', 'inferred', 'model_suggested', 'generated', 'imported', 'user'] as const;

/** One value or several: `failed`, `failed,inconclusive` (query) or an array (body). */
const oneOrMany = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v),
    z.array(z.enum(values)).min(1).max(values.length),
  );

const elementFilterShape = {
  status: z.enum(REVIEW_STATUS_VALUES).optional(),
  check: oneOrMany(CHECK_STATUS_VALUES).optional(),
  /** SMQ.13: how an element was found (`declared`, `inferred,model_suggested`). */
  origin: oneOrMany(ELEMENT_ORIGIN_VALUES).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  dataset: z.string().min(1).max(500).optional(),
};

export const elementQuerySchema = z.object({
  kind: z.enum(ELEMENT_KIND_VALUES).optional(),
  ...elementFilterShape,
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export class ElementQueryDto extends createZodDto(elementQuerySchema) {}
export type ElementQuery = z.infer<typeof elementQuerySchema>;

export const reviewElementSchema = z.object({
  reviewStatus: z.enum(REVIEW_STATUS_VALUES),
});
export class ReviewElementDto extends createZodDto(reviewElementSchema) {}

export const bulkElementsSchema = z
  .object({
    action: z.enum(['accept', 'reject', 'delete_rejected']),
    kind: z.enum(ELEMENT_KIND_VALUES).optional(),
    ids: z.array(z.string().uuid()).min(1).max(1000).optional(),
    filter: z.object(elementFilterShape).strict().optional(),
  })
  .strict();
export class BulkElementsDto extends createZodDto(bulkElementsSchema) {}
export type BulkElementsBody = z.infer<typeof bulkElementsSchema>;

/** SMQ.16: apply or dismiss the regenerated version of an element. */
export const resolveProposalSchema = z.object({ action: z.enum(['apply', 'dismiss']) }).strict();
export class ResolveProposalDto extends createZodDto(resolveProposalSchema) {}
