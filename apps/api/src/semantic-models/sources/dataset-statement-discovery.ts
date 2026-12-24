/**
 * The warehouse calls of an answer or a verified query over a model that has
 * query datasets (#674, docs/research/datasets-from-a-query.md section 14.2).
 *
 * `withQueryDatasets` wraps the two calls that send a statement to a
 * warehouse, the dry run and the execution: each statement is expanded at
 * that moment (`QueryDatasets.expand`), so the query of a dataset is in the
 * text that is sent and nowhere else. The expanded text then passes the
 * drivers' read-only validator and runs on the read-only path, inside the
 * wrapped service, as every statement does.
 *
 * The caller keeps the statement as it was written: repairs, the join check,
 * the lineage, the record of executed queries and the prompts of a later turn
 * never hold the query of a dataset. The names of the datasets whose query was
 * put in front are returned beside the result (`queryDatasets`).
 *
 * A model without a query dataset is never wrapped: the service itself is
 * returned and nothing changes. Nothing here logs.
 */
import { DatasetStatementRefusedError, type ExpandedStatement, type QueryDatasets } from './dataset-statement';

/** The two calls of the discovery service that send a statement. */
export interface StatementDiscovery {
  validateQuery(connectionId: string, sql: string, databaseName?: string): Promise<any>;
  executeQuery(connectionId: string, sql: string, maxRows?: number, databaseName?: string): Promise<any>;
}

/** The query datasets whose query a wrapped call put in front of its statement; empty when it was sent as written. */
export function sentDatasetsOf(value: unknown): string[] {
  const names = (value as { queryDatasets?: unknown } | null | undefined)?.queryDatasets;
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : [];
}

const mark = <T>(value: T, expanded: Extract<ExpandedStatement, { ok: true }>): T => {
  if (expanded.datasets.length === 0 || !value || typeof value !== 'object') return value;
  return { ...value, queryDatasets: expanded.datasets };
};

const markError = (error: unknown, expanded: Extract<ExpandedStatement, { ok: true }>): unknown => {
  if (expanded.datasets.length > 0 && error && typeof error === 'object') {
    try {
      Object.assign(error, { queryDatasets: expanded.datasets });
    } catch {
      // A frozen error keeps what it has
    }
  }
  return error;
};

/**
 * `discovery` with every statement expanded before it is sent. With no query
 * dataset (`queryDatasets` null or empty) the service itself is returned.
 *
 * A refusal the author of the statement can repair (a CTE named like a
 * dataset, a statement that cannot be read) is a failed dry run, with a
 * sentence that holds names only. A dataset that cannot be read at all throws
 * `DatasetStatementRefusedError` before anything is sent.
 */
export function withQueryDatasets<T extends StatementDiscovery>(discovery: T, queryDatasets: QueryDatasets | null | undefined): T {
  if (!queryDatasets || queryDatasets.isEmpty) return discovery;
  return new Proxy(discovery, {
    get(target, prop, receiver) {
      if (prop === 'validateQuery') {
        return async (connectionId: string, sql: string, databaseName?: string) => {
          const expanded = queryDatasets.expand(sql, { connectionId, databaseName });
          if (!expanded.ok) {
            if (!expanded.repairable) throw new DatasetStatementRefusedError(expanded);
            return { data: { ok: false, error: expanded.message, code: expanded.code }, timings: undefined };
          }
          try {
            return mark(await target.validateQuery(connectionId, expanded.sql, databaseName), expanded);
          } catch (error) {
            throw markError(error, expanded);
          }
        };
      }
      if (prop === 'executeQuery') {
        return async (connectionId: string, sql: string, maxRows?: number, databaseName?: string) => {
          const expanded = queryDatasets.expand(sql, { connectionId, databaseName });
          if (!expanded.ok) throw new DatasetStatementRefusedError(expanded);
          try {
            return mark(await target.executeQuery(connectionId, expanded.sql, maxRows, databaseName), expanded);
          } catch (error) {
            throw markError(error, expanded);
          }
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
