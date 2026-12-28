/**
 * Change history (CH.5, #1166; docs/specs/CHANGE-HISTORY.md, "API"): what the
 * routes of both layers take.
 */
import { Injectable, type ArgumentMetadata, type PipeTransform } from '@nestjs/common';
import { createZodDto, ZodValidationException } from 'nestjs-zod';
import { z } from 'zod';
import type { ChangeAction } from './change-types';

export const HISTORY_PAGE_SIZE = 25;
export const HISTORY_MAX_PAGE_SIZE = 100;
export const ELEMENTS_PAGE_SIZE = 50;
export const ELEMENTS_MAX_PAGE_SIZE = 200;

/** The `type` of a version, by its action. */
export const ACTIONS_OF_TYPE = {
  edit: [
    'element_added',
    'element_edited',
    'synonyms_added',
    'model_edited',
    'domains_changed',
    'context_updated',
    'field_remapped',
    'maintenance',
    'concept_added',
    'concept_edited',
    'concept_deleted',
    'mapping_edited',
    'domain_assigned',
    'domain_added',
    'domain_described',
    'domain_renamed',
    'domain_removed',
    'domains_filled',
    'data_connected',
    'mappings_connected',
  ],
  review: ['element_reviewed', 'bulk_reviewed', 'rejected_deleted', 'proposal_applied', 'proposal_dismissed'],
  import: ['imported'],
  generation: ['created', 'regenerated', 'seeded', 'suite_reinstalled'],
  check: ['relationship_checked', 'metric_checked'],
  restore: ['restored'],
} as const satisfies Record<string, readonly ChangeAction[]>;

/** `pinned` is not a kind of action: it means that the version is pinned. */
export const VERSION_TYPES = ['edit', 'review', 'import', 'generation', 'check', 'restore', 'pinned'] as const satisfies readonly (
  | keyof typeof ACTIONS_OF_TYPE
  | 'pinned'
)[];

/** An empty query value (`?type=`) is the same as none. */
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

const instant = z
  .string()
  .datetime({ offset: true, message: 'Expected an ISO 8601 date and time with a time zone' })
  .transform((v) => new Date(v));

/** `version` is a PostgreSQL integer. */
const versionNumber = z.coerce.number({ invalid_type_error: 'Expected a version number' }).int().min(1).max(2_147_483_647);

const page = z.coerce.number().int().min(1).max(1_000_000).default(1);

export const historyListQuerySchema = z
  .object({
    page,
    pageSize: z.coerce.number().int().min(1).max(HISTORY_MAX_PAGE_SIZE).default(HISTORY_PAGE_SIZE),
    /** Versions this person made. */
    userId: optional(z.string().uuid()),
    type: optional(z.enum(VERSION_TYPES)),
    /** Versions recorded at or after this time. */
    from: optional(instant),
    /** Versions recorded before this time. */
    to: optional(instant),
    /** Part of the name of an element that a version changed. */
    q: optional(z.string().trim().min(1).max(200)),
  })
  .superRefine((v, ctx) => {
    if (v.from && v.to && v.from.getTime() >= v.to.getTime()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: '"to" must be after "from"' });
    }
  });

export const historyElementsQuerySchema = z.object({
  page,
  pageSize: z.coerce.number().int().min(1).max(ELEMENTS_MAX_PAGE_SIZE).default(ELEMENTS_PAGE_SIZE),
});

export const historyCompareQuerySchema = historyElementsQuerySchema.extend({ from: versionNumber, to: versionNumber });

/** Loose on the length on purpose: the service answers 422 `PIN_NAME_INVALID`. */
export const pinVersionSchema = z.object({ name: z.string().describe('1 to 120 characters after trimming, without control characters') }).strict();

export class PinVersionDto extends createZodDto(pinVersionSchema) {}

export class HistoryListQueryDto extends createZodDto(historyListQuerySchema) {}
export class HistoryElementsQueryDto extends createZodDto(historyElementsQuerySchema) {}
export class HistoryCompareQueryDto extends createZodDto(historyCompareQuerySchema) {}

export type HistoryListQuery = z.infer<typeof historyListQuerySchema>;
export type HistoryElementsQuery = z.infer<typeof historyElementsQuerySchema>;
export type HistoryCompareQuery = z.infer<typeof historyCompareQuerySchema>;

/** A version number in the path: a 400 that names the parameter when it is not one. */
@Injectable()
export class ParseVersionPipe implements PipeTransform<string, number> {
  transform(value: string, metadata: ArgumentMetadata): number {
    const name = metadata.data ?? 'version';
    const parsed = z.object({ [name]: z.string().regex(/^\d+$/, 'Expected a version number').pipe(versionNumber) }).safeParse({ [name]: value });
    if (!parsed.success) throw new ZodValidationException(parsed.error);
    return parsed.data[name];
  }
}
