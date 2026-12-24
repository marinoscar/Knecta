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
 * What the database says about a statement never passes this file either. The
 * message about a statement sent with the query of a dataset in front can
 * quote the query (PostgreSQL names columns and literals, DuckDB prints the
 * line of the source), so `reducedFailure` puts in its place the kind of the
 * error and the engine's code, the names of the datasets, and a place only
 * when it lies in the statement as written, counted there. A statement of
 * such a model that was sent as written gets the same sentence, with its
 * place: one rule for everything that passes here, and no message to tell
 * apart. An error inside the query of a
 * dataset is that dataset's failure, not the author's: it is thrown as
 * `DatasetStatementRefusedError` (`QUERY_DATASET_FAILS`), which no repair
 * follows. Every caller of the wrapped service gets this, because it is done
 * here and nowhere else.
 *
 * A model without a query dataset is never wrapped: the service itself is
 * returned and nothing changes. Nothing here logs.
 */
import { thrownStatementErrorPlace, type StatementErrorPlace } from '../../connections/drivers/query-helpers';
import { classifyWarehouseError, type WarehouseFailure } from '../../connections/drivers/warehouse-error';
import { dryRunErrorKind } from '../agent/metrics/dry-run-error-kind';
import { DatasetStatementRefusedError, locateInStatement, QUERY_DATASET_FAILS, type ExpandedStatement, type QueryDatasets } from './dataset-statement';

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

type Sent = Extract<ExpandedStatement, { ok: true }>;

const mark = <T>(value: T, expanded: Sent): T => {
  if (expanded.datasets.length === 0 || !value || typeof value !== 'object') return value;
  return { ...value, queryDatasets: expanded.datasets };
};

const markError = (error: unknown, expanded: Sent): unknown => {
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
 * An error of a statement of a model with query datasets, with the reduced
 * sentence as its message. It keeps the engine's code, so the
 * failure is classified as before.
 */
export class WrappedStatementError extends Error {
  readonly code?: string | number;
  constructor(message: string, code: string | number | undefined) {
    super(message);
    this.name = 'WrappedStatementError';
    if (code !== undefined) this.code = code;
  }
}

/** What stands for a failure that does not judge the statement, in words `classifyWarehouseError` reads the same way. */
const NOT_JUDGED: Record<Exclude<WarehouseFailure['class'], 'sql' | 'read_only'>, string> = {
  connection: 'the connection failed',
  permission: 'permission denied',
  timeout: 'the statement timed out',
  unsupported: 'the statement is not supported for this kind of database',
  unavailable: 'the database is temporarily unavailable',
};

const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(', ');

/**
 * The word the author wrote at an offset of the statement: a name or a
 * number, never more. Of a qualified name (`o.amout`, where the database
 * points at the qualifier) it is the last part, which is the word that is
 * wrong; of a quoted name, the name without its quotes.
 */
function wordAt(written: string, offset: number): string | null {
  const text = written.slice(offset);
  const number = /^[0-9][0-9.]{0,30}/.exec(text);
  if (number) return number[0];
  const part = '(?:[A-Za-z_][A-Za-z0-9_$]{0,62}|"(?:[^"\n`]|""){1,63}")';
  const found = new RegExp(`^${part}(?:\\s*\\.\\s*${part}){0,3}`).exec(text);
  if (!found) return null;
  const last = new RegExp(`${part}$`).exec(found[0])![0];
  return last.startsWith('"') ? last.slice(1, -1).split('""').join('"') : last;
}

export type ReducedFailure =
  /** The sentence that stands for the message of the database. */
  | { kind: 'statement'; message: string }
  /** The database refused the query of a dataset: not the author's mistake. */
  | { kind: 'dataset'; refusal: DatasetStatementRefusedError };

/**
 * What may be said about a failure of a statement of a model with query
 * datasets, sent with their queries in front or as written. Nothing of the
 * database's message is copied: the kind is from a fixed list, the code is
 * the engine's, the names are the datasets', and a place is given only inside
 * `written`.
 */
export function reducedFailure(failure: { message: string; code?: string | number }, place: StatementErrorPlace, expanded: Sent, written: string): ReducedFailure {
  const cls = classifyWarehouseError({ message: failure.message, ...(failure.code !== undefined ? { code: failure.code } : {}) }).class;
  const names = expanded.datasets;
  const hidden =
    names.length === 0
      ? 'The model has datasets that are read through their own queries, so the message of the database is not shown'
      : `The statement reads ${names.length > 1 ? 'the datasets' : 'the dataset'} ${quoted(names)} through ${names.length > 1 ? 'their own queries' : 'its own query'}, so the message of the database is not shown`;
  if (cls !== 'sql' && cls !== 'read_only') return { kind: 'statement', message: `The database did not judge the statement: ${NOT_JUDGED[cls]}. ${hidden}.` };
  const kind = dryRunErrorKind(failure.message, failure.code);
  // A statement sent as written is its own layout
  const layout = expanded.layout ?? (names.length === 0 ? { written: [{ sent: 0, written: 0, length: written.length }], queries: [] } : undefined);
  const where = locateInStatement(layout, expanded.sql, written, place);
  if (where.in === 'query') {
    return {
      kind: 'dataset',
      refusal: new DatasetStatementRefusedError({
        code: QUERY_DATASET_FAILS,
        datasets: [where.dataset],
        problemCodes: [],
        message: `The query of the dataset "${where.dataset}" fails on the database: ${kind}.`,
      }),
    };
  }
  if (where.in === 'written') {
    const word = where.offset !== undefined ? wordAt(written, where.offset) : null;
    const at = `line ${where.line}${where.column !== undefined ? `, column ${where.column}` : ''}${word ? `, at \`${word}\`` : ''}`;
    return { kind: 'statement', message: `The database refused the statement: ${kind}, in ${at} of the SQL as written. ${hidden}.` };
  }
  return { kind: 'statement', message: `The database refused the statement: ${kind}. ${hidden}, and the place of the error is not known.` };
}

const codeOf = (value: unknown): string | number | undefined => {
  const code = (value as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' || typeof code === 'number' ? code : undefined;
};

/** The error to throw in place of one the wrapped service threw. */
function reducedError(error: unknown, expanded: Sent, written: string): unknown {
  // Our own validator: its message is a reason from a fixed list and never the SQL
  if (codeOf(error) === 'READ_ONLY_VIOLATION') return markError(error, expanded);
  // An error of the application (an HTTP exception: connection not found, no access): its text is ours, not the database's
  if (typeof (error as { getStatus?: unknown } | null)?.getStatus === 'function') return markError(error, expanded);
  const message = error instanceof Error ? error.message : String(error);
  const code = codeOf(error);
  const reduced = reducedFailure({ message, ...(code !== undefined ? { code } : {}) }, thrownStatementErrorPlace(error), expanded, written);
  return reduced.kind === 'dataset' ? reduced.refusal : markError(new WrappedStatementError(reduced.message, code), expanded);
}

/**
 * `discovery` with every statement expanded before it is sent. With no query
 * dataset (`queryDatasets` null or empty) the service itself is returned.
 *
 * A refusal the author of the statement can repair (a CTE named like a
 * dataset, a statement that cannot be read, a dataset named in a form that is
 * not understood) is a failed dry run, with a sentence that holds names only.
 * A dataset that cannot be read at all throws `DatasetStatementRefusedError`
 * before anything is sent, and so does a dataset whose query the database
 * refused. Any other failure of a statement comes back reduced
 * (`reducedFailure`), whether a query was put in front of it or not.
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
          let answer: any;
          try {
            answer = await target.validateQuery(connectionId, expanded.sql, databaseName);
          } catch (error) {
            throw reducedError(error, expanded, sql);
          }
          const data = answer?.data;
          if (!data || data.ok !== false) return mark(answer, expanded);
          const code = codeOf(data);
          const reduced = reducedFailure(
            { message: typeof data.error === 'string' ? data.error : '', ...(code !== undefined ? { code } : {}) },
            { position: data.position, line: data.line },
            expanded,
            sql,
          );
          if (reduced.kind === 'dataset') throw reduced.refusal;
          return mark({ ...answer, data: { ok: false, error: reduced.message, ...(code !== undefined ? { code } : {}) } }, expanded);
        };
      }
      if (prop === 'executeQuery') {
        return async (connectionId: string, sql: string, maxRows?: number, databaseName?: string) => {
          const expanded = queryDatasets.expand(sql, { connectionId, databaseName });
          if (!expanded.ok) throw new DatasetStatementRefusedError(expanded);
          try {
            return mark(await target.executeQuery(connectionId, expanded.sql, maxRows, databaseName), expanded);
          } catch (error) {
            throw reducedError(error, expanded, sql);
          }
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
