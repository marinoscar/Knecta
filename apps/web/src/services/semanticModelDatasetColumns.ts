/**
 * The columns behind a stored dataset (#673):
 * `GET /semantic-models/:id/elements/:elementId/columns`.
 *
 * A table dataset answers the live columns of its table. A dataset whose
 * source is a query answers the columns of the result of its query, read by
 * a run of zero rows in a read-only session: names and types, never a value.
 * The answer of a query is remembered per model version (`cached`), so only a
 * read that runs the query counts toward the limit of query tests.
 */
import { api } from './api';

export interface DatasetColumns {
  modelVersion: number;
  dataset: string;
  /** `query`: the columns are those of the result of the dataset's query. */
  sourceKind: 'table' | 'query';
  columns: { name: string; dataType: string }[];
  /** A query dataset only: read earlier for this model version. */
  cached: boolean;
}

export function getDatasetColumns(modelId: string, elementId: string): Promise<DatasetColumns> {
  return api.get<DatasetColumns>(`/semantic-models/${modelId}/elements/${elementId}/columns`);
}
