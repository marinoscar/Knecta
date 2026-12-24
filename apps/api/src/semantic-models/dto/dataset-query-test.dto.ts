import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * Body of `POST /api/semantic-models/:id/dataset-queries/test` (#669). The
 * length a query may have is the setting `semanticModel.queryDatasets.maxQueryLength`
 * (422 `QUERY_TOO_LONG`); the limit here is the top of that setting's range.
 * More than one source key (#676): the query is DuckDB SQL, each table written
 * `<source>.<schema>.<table>`, and it runs in DuckDB over the rows of its tables.
 */
export const datasetQueryTestSchema = z
  .object({
    sql: z.string().min(1).max(100_000),
    sourceKeys: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  })
  .strict();
export class DatasetQueryTestDto extends createZodDto(datasetQueryTestSchema) {}
export type DatasetQueryTestBody = z.infer<typeof datasetQueryTestSchema>;
