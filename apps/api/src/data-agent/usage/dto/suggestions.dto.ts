import { Injectable, type PipeTransform } from '@nestjs/common';
import { createZodDto, ZodValidationException } from 'nestjs-zod';
import { z } from 'zod';
import { diagnosticsFilterFields, orderedPeriod } from '../../diagnostics/dto/admin-diagnostics-query.dto';

/** Days of a period without `from`. */
export const SUGGESTIONS_DEFAULT_DAYS = 90;
export const SUGGESTIONS_PAGE_SIZE = 20;
export const SUGGESTIONS_MAX_PAGE_SIZE = 50;

const paging = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(SUGGESTIONS_MAX_PAGE_SIZE).default(SUGGESTIONS_PAGE_SIZE),
};

export const suggestionsQuerySchema = z
  .object({
    from: diagnosticsFilterFields.from,
    to: diagnosticsFilterFields.to,
    ...paging,
  })
  .superRefine(orderedPeriod);

export const dismissedQuerySchema = z.object(paging);

export type SuggestionsQuery = z.infer<typeof suggestionsQuerySchema>;
export type DismissedQuery = z.infer<typeof dismissedQuerySchema>;

export class SuggestionsQueryDto extends createZodDto(suggestionsQuerySchema) {}
export class DismissedQueryDto extends createZodDto(dismissedQuerySchema) {}

const patternKeyParam = z.object({ patternKey: z.string().regex(/^[0-9a-f]{64}$/, 'Expected 64 hex characters, lower case') });

/** The pattern key of a path; 400 naming the parameter when it is none. */
@Injectable()
export class PatternKeyPipe implements PipeTransform<string, string> {
  transform(patternKey: string): string {
    const parsed = patternKeyParam.safeParse({ patternKey });
    if (!parsed.success) throw new ZodValidationException(parsed.error);
    return parsed.data.patternKey;
  }
}
