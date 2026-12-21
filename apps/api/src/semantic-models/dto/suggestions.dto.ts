import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { GENERATION_CONTEXT_MAX_LENGTH } from '../context/generation-context';
import { MAX_BULK_SYNONYM_TARGETS, MAX_SYNONYM_SUGGESTIONS, SUGGESTION_MODES, SUGGESTION_TARGETS } from '../suggestions/suggestion-types';

/**
 * Body of `POST /api/semantic-models/:id/elements/:elementId/suggestions`
 * (SMS.2). `context`, when present, is used instead of the saved generation
 * context for this request only (an empty string means no context). `count`
 * caps the suggestions: synonyms at most 8 (default 8), descriptions at most
 * 3 (default 3).
 */
export const suggestionsRequestSchema = z
  .object({
    target: z.enum(SUGGESTION_TARGETS),
    mode: z.enum(SUGGESTION_MODES).default('grounded'),
    context: z.string().max(GENERATION_CONTEXT_MAX_LENGTH).optional(),
    count: z.number().int().min(1).max(MAX_SYNONYM_SUGGESTIONS).optional(),
  })
  .strict();

export class SuggestionsRequestDto extends createZodDto(suggestionsRequestSchema) {}
export type SuggestionsRequestBody = z.infer<typeof suggestionsRequestSchema>;

/**
 * Body of `POST /api/semantic-models/:id/suggestions/synonyms` (SMS.4,
 * #463). `elementIds`: field elements to cover, with or without synonyms;
 * absent, every field of the model (of `datasets` when given) that is in the
 * model, not rejected and has no synonym. At most 200 fields are covered.
 */
export const bulkSynonymSuggestionsSchema = z
  .object({
    elementIds: z.array(z.string().uuid()).min(1).max(MAX_BULK_SYNONYM_TARGETS).optional(),
    datasets: z.array(z.string().min(1).max(500)).min(1).max(MAX_BULK_SYNONYM_TARGETS).optional(),
    mode: z.enum(SUGGESTION_MODES).default('grounded'),
    context: z.string().max(GENERATION_CONTEXT_MAX_LENGTH).optional(),
    countPerField: z.number().int().min(1).max(MAX_SYNONYM_SUGGESTIONS).optional(),
  })
  .strict();

export class BulkSynonymSuggestionsDto extends createZodDto(bulkSynonymSuggestionsSchema) {}
export type BulkSynonymSuggestionsBody = z.infer<typeof bulkSynonymSuggestionsSchema>;
