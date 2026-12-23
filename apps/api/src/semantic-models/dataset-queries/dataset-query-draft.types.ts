/**
 * QDS.5 (#671; docs/research/datasets-from-a-query.md, sections 7, 8.2 and
 * 13): limits and shapes of the dataset query draft.
 */
import { z } from 'zod';
import type { DatasetQueryProblem, DatasetQueryRead } from '../sources/dataset-query';

/** Characters of the request. */
export const MAX_QUERY_DRAFT_REQUEST_LENGTH = 2000;
/** Turns of history a request may carry. */
export const MAX_QUERY_DRAFT_HISTORY = 10;
/** Characters of one turn of history. */
export const MAX_QUERY_DRAFT_TURN_LENGTH = 4000;
/** The upper bound of `semanticModel.queryDatasets.maxQueryLength`. */
export const MAX_QUERY_DRAFT_SQL_LENGTH = 100_000;
/** Requests per user and minute. */
export const QUERY_DRAFT_RATE_LIMIT = 20;
export const QUERY_DRAFT_RATE_WINDOW_MS = 60_000;
/** Model calls of one request: the draft and one retry. */
export const MAX_QUERY_DRAFT_CALLS = 2;
/** Schemas of the source that are listed for one draft. */
export const MAX_QUERY_DRAFT_SCHEMAS = 20;
/** Tables whose columns are read for one draft, in the order of `rankTables` by name. */
export const MAX_QUERY_DRAFT_COLUMN_READS = 80;

/** The draft route's own problem: the person asked to change data. */
export const WRITE_REQUESTED = 'write_requested';

export type QueryDraftProblem = Omit<DatasetQueryProblem, 'code'> & { code: DatasetQueryProblem['code'] | typeof WRITE_REQUESTED };

export interface QueryDraftResponse {
  /** Null when no acceptable query was produced. */
  sql: string | null;
  explanation: string;
  /** The tables the draft reads; empty without a draft. */
  reads: DatasetQueryRead[];
  /** Lines of `sql` that differ from `currentSql`; empty without one. */
  changed: { line: number }[];
  problems: QueryDraftProblem[];
  traceId: string | null;
}

/** What the model answers. */
export const QueryDraftOutputSchema = z.object({
  sql: z.string().nullable().describe('The whole query, or null when none is written'),
  explanation: z.string().describe('Two or three plain sentences for the person; no SQL'),
  write_requested: z.boolean().describe('True only when the person asked to change data'),
});

export interface QueryDraftAnswer {
  sql: string | null;
  explanation: string;
  writeRequested: boolean;
}

/** Characters of an explanation that are returned. */
const MAX_EXPLANATION_LENGTH = 2000;

/**
 * The model's answer, read leniently: a query in a code fence or with a
 * trailing semicolon is the query. Null when the answer has neither a query,
 * nor an explanation, nor the write flag.
 */
export function readQueryDraftAnswer(candidate: unknown): QueryDraftAnswer | null {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return null;
  const c = candidate as Record<string, unknown>;
  const rawSql = typeof c.sql === 'string' ? c.sql : '';
  const fence = /^\s*```[a-zA-Z]*\s*\n([\s\S]*?)\n?```\s*$/.exec(rawSql);
  const sql = (fence ? fence[1] : rawSql).trim().replace(/;\s*$/, '').trimEnd();
  const explanation = typeof c.explanation === 'string' ? c.explanation.trim().slice(0, MAX_EXPLANATION_LENGTH) : '';
  const writeRequested = c.write_requested === true;
  if (!sql && !explanation && !writeRequested) return null;
  return { sql: sql || null, explanation, writeRequested };
}
