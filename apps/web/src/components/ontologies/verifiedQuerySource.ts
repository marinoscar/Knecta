/**
 * What the API says when a verified query cannot run on one connection of the
 * semantic model (#648). Only a model with several connections gives these
 * answers. Pure: codes and source keys in, sentences out.
 */
import { ApiError } from '../../services/api';
import { joinNames } from './doctor/findingText';

export type SourceRefusalKind = 'cross_source' | 'ambiguous' | 'invalid';

export interface SourceRefusal {
  kind: SourceRefusalKind;
  /** The connections it reads, or those to choose from. */
  sourceKeys: string[];
}

const KINDS: Record<string, SourceRefusalKind> = {
  VERIFIED_QUERY_CROSS_SOURCE: 'cross_source',
  VERIFIED_QUERY_SOURCE_AMBIGUOUS: 'ambiguous',
  VERIFIED_QUERY_SOURCE_INVALID: 'invalid',
};

/** null for any other error. */
export function sourceRefusalOf(err: unknown): SourceRefusal | null {
  if (!(err instanceof ApiError) || err.status !== 422 || !err.code || !Object.prototype.hasOwnProperty.call(KINDS, err.code)) return null;
  const keys = (err.details as { sourceKeys?: unknown } | undefined)?.sourceKeys;
  return { kind: KINDS[err.code], sourceKeys: Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string') : [] };
}

/** `nameOf`: the connection's name for a source key. */
export function sourceRefusalText({ kind, sourceKeys }: SourceRefusal, nameOf: (key: string) => string): string {
  switch (kind) {
    case 'cross_source': {
      const names = sourceKeys.map(nameOf);
      return `This SQL reads tables of several connections${names.length > 0 ? `: ${joinNames(names)}` : ''}. A verified query reads one connection, so use tables of only one.`;
    }
    case 'ambiguous':
      return 'The SQL does not tell which connection of the semantic model it reads. Choose the connection, or name the schema or the database of its tables in the SQL.';
    default:
      return 'That connection is not in the semantic model, or it does not hold the tables of the SQL. Choose another one.';
  }
}
