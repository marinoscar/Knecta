import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { ACCESS_ITEM_TYPES } from '../access-items';

/** `ownerId` of the items without an owner. */
export const NO_OWNER = 'none';

/** What the page and the export take. */
const filters = {
  /** Text in the name of an item, without letter case; empty is the same as none. */
  q: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(200).optional()),
  type: z.enum(ACCESS_ITEM_TYPES).optional(),
  ownerId: z.union([z.literal(NO_OWNER), z.string().uuid()]).optional(),
  subjectKind: z.enum(['user', 'group']).optional(),
  subjectId: z.string().uuid().optional(),
  shared: z.enum(['private', 'some', 'everyone']).optional(),
};

const isPair = ({ subjectKind, subjectId }: { subjectKind?: string; subjectId?: string }) => !subjectKind === !subjectId;
const NO_PAIR = { message: 'subjectKind and subjectId go together', path: ['subjectId'] };

export const accessReviewQuerySchema = z
  .object({
    ...filters,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine(isPair, NO_PAIR);

export const accessReviewExportQuerySchema = z.object({ ...filters, format: z.enum(['csv', 'xlsx']).default('csv') }).refine(isPair, NO_PAIR);

export type AccessReviewQuery = z.infer<typeof accessReviewQuerySchema>;
export type AccessReviewExportQuery = z.infer<typeof accessReviewExportQuerySchema>;
export type AccessReviewFilters = Omit<AccessReviewExportQuery, 'format'>;

export class AccessReviewQueryDto extends createZodDto(accessReviewQuerySchema) {}
export class AccessReviewExportQueryDto extends createZodDto(accessReviewExportQuerySchema) {}
