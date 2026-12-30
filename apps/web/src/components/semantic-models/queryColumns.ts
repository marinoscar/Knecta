/**
 * The result columns of a query dataset on the web (#673): the columns as the
 * pickers take them, and the words for a read that was refused. Pure.
 *
 * Whether a dataset reads a query is told by `isQueryDataset` (#672,
 * `authoring/dataset/query/queryDataset`).
 */
import { ApiError } from '../../services/api';
import { accessSentence } from '../../services/errorCodes';
import type { DatasetColumns } from '../../services/semanticModelDatasetColumns';
import { retryAfterSeconds } from '../../services/semanticModelSuggestions';
import type { ColumnInfo } from '../../types';
import { queryReasonSentence } from './review/reasonSentences';

/** The columns in the shape of a catalog listing. A result says a name and a type, nothing more. */
export function resultColumns(answer: DatasetColumns, primaryKey: readonly string[] = []): ColumnInfo[] {
  const key = new Set(primaryKey.map((k) => k.toLowerCase()));
  return answer.columns.map((c) => ({ name: c.name, dataType: c.dataType, nativeType: c.dataType, isNullable: true, isPrimaryKey: key.has(c.name.toLowerCase()) }));
}

/** Words for the columns of a query that could not be read. */
export function queryColumnsErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return err instanceof Error && err.message ? err.message : 'The columns of the query could not be read.';
  if (err.code === 'QUERY_DATASETS_DISABLED') {
    return 'Datasets from a query are switched off, so the columns of this query cannot be read. An administrator can switch them on in Administration, Semantic models.';
  }
  if (err.status === 429) {
    const s = retryAfterSeconds(err);
    return `Too many query runs. Try again in ${s ? `${s} ${s === 1 ? 'second' : 'seconds'}` : 'a minute'}.`;
  }
  if (err.status === 403) return accessSentence(err.code) ?? 'You do not have permission to read the columns of this dataset.';
  if ((err.status === 503 && err.kind !== 'unavailable') || err.code === 'CATALOG_UNAVAILABLE') {
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    const why = typeof reason === 'string' ? queryReasonSentence(reason) : null;
    return `The columns of the query could not be read. ${why ?? 'Check the connection, then try again.'}`;
  }
  if (err.code === 'ELEMENT_NOT_IN_MODEL' || err.code === 'ELEMENT_NOT_FOUND' || err.status === 404) {
    return 'This dataset is rejected or no longer in the model. Reload to see the latest version, then try again.';
  }
  return err.message || 'The columns of the query could not be read.';
}
