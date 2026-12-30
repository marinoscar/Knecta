import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { oneOfSourceKeysAndSource, sourceChoiceSchema } from '../sources/source-choice.dto';
import { MAX_SYNONYMS, MAX_SYNONYM_LENGTH } from '../agent/describe/describe-output';

export const ELEMENT_KIND_VALUES = ['dataset', 'field', 'relationship', 'metric'] as const;
export const REVIEW_STATUS_VALUES = ['needs_review', 'accepted', 'rejected'] as const;
export const CHECK_STATUS_VALUES = ['passed', 'failed', 'inconclusive', 'not_checked'] as const;

export const ELEMENT_ORIGIN_VALUES = ['declared', 'inferred', 'model_suggested', 'generated', 'imported', 'user'] as const;

export const ELEMENT_SORT_VALUES = ['review', 'name'] as const;
export const ELEMENT_SOURCE_VALUES = ['names_only'] as const;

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
  /** #1350: no provenance beyond the database itself. */
  source: z.enum(ELEMENT_SOURCE_VALUES).optional(),
  /** #1350: absent is `name`: by kind, then key. */
  sort: z.enum(ELEMENT_SORT_VALUES).optional(),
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

/** #620: an Ossie fragment a person wrote. Its shape is checked with the model, so the problems carry pointers. */
const fragmentSchema = z.record(z.string(), z.unknown());

/** #620: most relationships stored together with a new dataset. */
export const MAX_DATASET_RELATIONSHIPS = 20;

export const createElementSchema = z
  .object({
    kind: z.enum(ELEMENT_KIND_VALUES),
    /** The dataset of a field. Refused for a metric (400 METRIC_SCOPE_NOT_SUPPORTED). */
    dataset: z.string().min(1).max(500).nullish(),
    fragment: fragmentSchema,
    relationships: z.array(fragmentSchema).max(MAX_DATASET_RELATIONSHIPS).optional(),
    /** #647: where the table of a dataset is; a connection the model does not have becomes a source of it. */
    datasetSource: sourceChoiceSchema.optional(),
  })
  .strict()
  .refine((b) => b.kind === 'dataset' || !b.datasetSource, { message: 'datasetSource applies to a dataset only', path: ['datasetSource'] })
  .refine((b) => b.kind !== 'field' || !!b.dataset, { message: 'dataset is required for a field', path: ['dataset'] })
  .refine((b) => b.kind === 'dataset' || !b.relationships?.length, { message: 'relationships applies to a dataset only', path: ['relationships'] });
export class CreateElementDto extends createZodDto(createElementSchema) {}
export type CreateElementBody = z.infer<typeof createElementSchema>;

/**
 * Body of `POST elements/from-query` (#670). The length a query may have is
 * the setting `semanticModel.queryDatasets.maxQueryLength` (422
 * `QUERY_TOO_LONG`). `primaryKey` is optional here so that leaving it out is
 * answered 422 `PRIMARY_KEY_REQUIRED` by the service, not 400.
 */
export const datasetFromQuerySchema = z
  .object({
    sql: z.string().min(1).max(100_000),
    name: z.string().trim().min(1).max(500),
    sourceKeys: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    /** Result columns of the query. */
    primaryKey: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    /** #1325: the one source of the query instead of `sourceKeys`; a connection the model does not have becomes a source of it. */
    datasetSource: sourceChoiceSchema.optional(),
  })
  .strict()
  .superRefine(oneOfSourceKeysAndSource);
export class DatasetFromQueryDto extends createZodDto(datasetFromQuerySchema) {}
export type DatasetFromQueryBody = z.infer<typeof datasetFromQuerySchema>;

export const replaceElementSchema = z.object({ fragment: fragmentSchema, dryRun: z.boolean().optional() }).strict();
export class ReplaceElementDto extends createZodDto(replaceElementSchema) {}
export type ReplaceElementBody = z.infer<typeof replaceElementSchema>;

export const checkElementSchema = z
  .object({
    kind: z.enum(ELEMENT_KIND_VALUES),
    dataset: z.string().min(1).max(500).nullish(),
    fragment: fragmentSchema,
    /** Set when the candidate replaces a stored element. */
    elementId: z.string().uuid().nullish(),
    /** A dataset that is not stored yet, used as one side of a relationship. */
    datasetFragment: fragmentSchema.nullish(),
    run: z.boolean().default(true),
    /** #647: where the table of the dataset that is not stored yet is (`fragment` or `datasetFragment`), as in the create body. */
    datasetSource: sourceChoiceSchema.optional(),
  })
  .strict()
  .refine((b) => !b.datasetSource || (b.kind === 'dataset' && !b.elementId) || (b.kind === 'relationship' && !!b.datasetFragment), {
    message: 'datasetSource applies to a new dataset, or to the datasetFragment of a relationship',
    path: ['datasetSource'],
  })
  .refine((b) => b.kind !== 'field' || !!b.dataset || !!b.elementId, { message: 'dataset is required for a new field', path: ['dataset'] })
  .refine((b) => b.kind === 'relationship' || !b.datasetFragment, { message: 'datasetFragment applies to a relationship only', path: ['datasetFragment'] });
export class CheckElementDto extends createZodDto(checkElementSchema) {}
export type CheckElementBody = z.infer<typeof checkElementSchema>;
