import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { oneOfSourceKeysAndSource, sourceChoiceSchema } from '../sources/source-choice.dto';
import {
  MAX_QUERY_DRAFT_HISTORY,
  MAX_QUERY_DRAFT_REQUEST_LENGTH,
  MAX_QUERY_DRAFT_SQL_LENGTH,
  MAX_QUERY_DRAFT_TURN_LENGTH,
} from '../dataset-queries/dataset-query-draft.types';

/**
 * Body of `POST /api/semantic-models/:id/dataset-queries/draft` (QDS.5, #671).
 * `history` is sent by the client on every request and is not stored. The
 * length of `currentSql` is checked against
 * `semanticModel.queryDatasets.maxQueryLength` in the service; the limit here
 * is the setting's upper bound.
 */
export const datasetQueryDraftSchema = z
  .object({
    request: z.string().trim().min(1).max(MAX_QUERY_DRAFT_REQUEST_LENGTH),
    currentSql: z.string().max(MAX_QUERY_DRAFT_SQL_LENGTH).nullish(),
    sourceKeys: z.array(z.string().trim().min(1).max(200)).max(20).nullish(),
    /** #1325: the one source of the query instead of `sourceKeys`, as for the test. */
    datasetSource: sourceChoiceSchema.optional(),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(MAX_QUERY_DRAFT_TURN_LENGTH) }).strict())
      .max(MAX_QUERY_DRAFT_HISTORY)
      .nullish(),
  })
  .strict()
  .superRefine(oneOfSourceKeysAndSource);

export class DatasetQueryDraftDto extends createZodDto(datasetQueryDraftSchema) {}
export type DatasetQueryDraftBody = z.infer<typeof datasetQueryDraftSchema>;
