import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { MAX_SYNONYMS, MAX_SYNONYM_LENGTH } from '../agent/describe/describe-output';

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

/**
 * #466: the filter of a bulk action. `kind` and `reviewStatus` take one value
 * or several; `dataset` matches the dataset, its fields and metrics and the
 * relationships that touch it (narrow it with `kind`).
 */
export const bulkElementFilterSchema = z
  .object({
    ...elementFilterShape,
    kind: oneOrMany(ELEMENT_KIND_VALUES).optional(),
    reviewStatus: oneOrMany(REVIEW_STATUS_VALUES).optional(),
  })
  .strict();

/** SMS.4 (#463): most fields one `add_synonyms` request changes. */
export const MAX_ADD_SYNONYM_ITEMS = 200;

/** SMS.4: synonyms to append to one field element. */
export const addSynonymItemSchema = z
  .object({
    elementId: z.string().uuid(),
    synonyms: z.array(z.string().trim().min(1).max(MAX_SYNONYM_LENGTH)).min(1).max(MAX_SYNONYMS),
  })
  .strict();

export const bulkElementsSchema = z
  .object({
    action: z.enum(['accept', 'reject', 'delete_rejected', 'add_synonyms']),
    kind: oneOrMany(ELEMENT_KIND_VALUES).optional(),
    ids: z.array(z.string().uuid()).min(1).max(1000).optional(),
    filter: bulkElementFilterSchema.optional(),
    /** #466: a filtered accept also takes elements whose checks failed or were inconclusive. */
    includeFailedChecks: z.boolean().optional(),
    /** #466: return the counts that would be applied; nothing is written. */
    dryRun: z.boolean().optional(),
    /** SMS.4: `add_synonyms` only: the synonyms to append per field element. */
    items: z.array(addSynonymItemSchema).min(1).max(MAX_ADD_SYNONYM_ITEMS).optional(),
  })
  .strict()
  .refine((b) => (b.action === 'add_synonyms') === (b.items !== undefined), {
    message: 'items is required for add_synonyms and applies to it only',
    path: ['items'],
  })
  .refine(
    (b) => b.action !== 'add_synonyms' || (b.kind === undefined && b.ids === undefined && b.filter === undefined && b.dryRun === undefined),
    { message: 'add_synonyms takes items only', path: ['action'] },
  )
  .refine((b) => !(b.kind && b.filter?.kind), { message: 'Give kind once: at the top or in filter', path: ['kind'] })
  .refine((b) => !b.includeFailedChecks || b.action === 'accept', {
    message: 'includeFailedChecks applies to accept only',
    path: ['includeFailedChecks'],
  })
  .refine((b) => !b.dryRun || b.action !== 'delete_rejected', {
    message: 'dryRun applies to accept and reject only',
    path: ['dryRun'],
  });
export class BulkElementsDto extends createZodDto(bulkElementsSchema) {}
export type BulkElementsBody = z.infer<typeof bulkElementsSchema>;

/** SMQ.16: apply or dismiss the regenerated version of an element. */
export const resolveProposalSchema = z.object({ action: z.enum(['apply', 'dismiss']) }).strict();
export class ResolveProposalDto extends createZodDto(resolveProposalSchema) {}

/** OD.16 (#584): point a field at another column of its table. */
export const remapFieldSchema = z.object({ toColumn: z.string().min(1).max(500), dryRun: z.boolean().optional() }).strict();
export class RemapFieldDto extends createZodDto(remapFieldSchema) {}
export type RemapFieldBody = z.infer<typeof remapFieldSchema>;
