/**
 * The result columns of a query dataset on the web (#673): how a screen tells
 * that a dataset reads a query, the columns as the pickers take them, and the
 * words for a read that was refused. Pure.
 *
 * The API decides what a query is. The test here is for choosing which route
 * to ask: the Knecta extension `source_kind`, else a source that starts as a
 * query does (SELECT or WITH), which no table name can.
 */
import { ApiError } from '../../services/api';
import type { DatasetColumns } from '../../services/semanticModelDatasetColumns';
import { retryAfterSeconds } from '../../services/semanticModelSuggestions';
import type { ColumnInfo } from '../../types';
import { knectaValue } from './review/datasetDocument';
import { queryReasonSentence } from './review/reasonSentences';

/** Comments, white space and opening brackets a query can start with. */
const LEADING = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|\()+/;

export function isQuerySource(dataset: unknown): boolean {
  if (typeof dataset !== 'object' || dataset === null) return false;
  if (knectaValue(dataset, 'source_kind') === 'query') return true;
  const source = (dataset as { source?: unknown }).source;
  return typeof source === 'string' && /^(select|with)\b/i.test(source.replace(LEADING, ''));
}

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
  if (err.status === 403) return 'You do not have permission to read the columns of this dataset.';
  if (err.status === 503 || err.code === 'CATALOG_UNAVAILABLE') {
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    const why = typeof reason === 'string' ? queryReasonSentence(reason) : null;
    return `The columns of the query could not be read. ${why ?? 'Check the connection, then try again.'}`;
  }
  if (err.code === 'ELEMENT_NOT_IN_MODEL' || err.code === 'ELEMENT_NOT_FOUND' || err.status === 404) {
    return 'This dataset is rejected or no longer in the model. Reload to see the latest version, then try again.';
  }
  return err.message || 'The columns of the query could not be read.';
}
