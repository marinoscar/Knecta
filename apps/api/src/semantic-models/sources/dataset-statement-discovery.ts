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
 * A statement over datasets whose query reads several sources (#676) runs on
 * no connection: its target is `CROSS_SOURCE_ENGINE_CONNECTION`. For it the
 * tables of those queries are read on their own connections, each with one
 * read-only statement built in code, and the statement runs over them in a
 * locked DuckDB session (`sources/cross-source-relation.ts`). A dry run reads
 * no row. A table with more rows than the cap stops it
 * (`QUERY_DATASET_INPUT_TOO_LARGE`): never a result over part of the rows.
 * Each dataset is run alone with zero rows first, so a failure of its query
 * is told apart from a mistake of the statement.
 *
 * A model without a query dataset (#736) has the rule that a statement reads
 * its datasets only (`QueryDatasets.checkDatasetsOnly`). A statement that
 * passes is sent as written and the messages of the database come back as
 * they are. Nothing here logs.
 */
import type { StatementOptions } from '../../connections/drivers/driver.interface';
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { thrownStatementErrorPlace, type StatementErrorPlace } from '../../connections/drivers/query-helpers';
import { classifyWarehouseError, type WarehouseFailure } from '../../connections/drivers/warehouse-error';
import { dryRunErrorKind } from '../agent/metrics/dry-run-error-kind';
import {
  resolveCrossSourceRowCap,
  isCrossSourceError,
  prefixedCrossSource,
  prepareCrossSourceRelation,
  withCrossSourceTables,
  type CrossSource,
  type CrossSourceDiscovery,
  type CrossSourceError,
  type CrossSourceStatements,
  type PreparedCrossSource,
} from './cross-source-relation';
import { relationAlias } from './dataset-query';
import { sensitiveColumnsOf, type SensitiveColumnMatcher } from './sensitive-datasets';
import type { DenyMatcher } from '../../ontologies/value-index/deny-patterns';
import { CROSS_SOURCE_ENGINE_CONNECTION, QUERY_NOT_READ_ONLY } from './dataset-relation';
import {
  DatasetStatementRefusedError,
  STATEMENT_NOT_READ,
  TABLE_NOT_A_DATASET,
  locateInStatement,
  QUERY_DATASET_FAILS,
  QUERY_DATASET_INPUT_TOO_LARGE,
  QUERY_DATASET_INPUT_TYPE_NOT_SUPPORTED,
  type ExpandedStatement,
  type QueryDatasets,
  type StatementRefusalCode,
  type StatementTarget,
} from './dataset-statement';

/** What one call may take (#847). The signal ends a statement that runs in DuckDB over several connections; no database driver takes one. */
export interface StatementLimits extends StatementOptions {
  signal?: AbortSignal;
}

/** The two calls of the discovery service that send a statement. */
export interface StatementDiscovery {
  validateQuery(connectionId: string, sql: string, databaseName?: string, limits?: StatementLimits): Promise<any>;
  executeQuery(connectionId: string, sql: string, maxRows?: number, databaseName?: string, limits?: StatementLimits): Promise<any>;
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
 *
 * `why`: said in place of the reason the message is not shown, by a caller
 * that reduces the errors of a model without query datasets too (#858).
 */
export function reducedFailure(
  failure: { message: string; code?: string | number },
  place: StatementErrorPlace,
  expanded: Sent,
  written: string,
  why?: string,
): ReducedFailure {
  const cls = classifyWarehouseError({ message: failure.message, ...(failure.code !== undefined ? { code: failure.code } : {}) }).class;
  const names = expanded.datasets;
  const hidden =
    why ??
    (names.length === 0
      ? 'The model has datasets that are read through their own queries, so the message of the database is not shown'
      : `The statement reads ${names.length > 1 ? 'the datasets' : 'the dataset'} ${quoted(names)} through ${names.length > 1 ? 'their own queries' : 'its own query'}, so the message of the database is not shown`);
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

// ─── A statement that runs in DuckDB (#676) ──────────────────────────────────

/** How a statement over datasets of several sources is run. */
export interface CrossSourceStatementOptions {
  /** Rows a table of such a dataset may have; absent, the setting `dataAgent.research.intermediateRowCap`. */
  rowCap?: number;
  /** Time limit of each statement, on a connection and in DuckDB. */
  statementTimeoutMs?: number;
  /** When every statement has to be done, in ms since the epoch: each gets no more time than is left. */
  deadlineAt?: number;
  /** Aborted when the caller gives up: no further statement is started. */
  signal?: AbortSignal;
}

/** What the rule of a model without a query dataset said of one statement (#736); relation names only. */
export interface DatasetsOnlyEvent {
  status: 'passed' | 'inconclusive' | 'refused';
  relations: string[];
}

/** The rule that a statement reads datasets only, for a model without a query dataset (#736). */
export interface DatasetsOnlyOptions {
  /**
   * `false`: the statements of such a model are not checked. Read at each
   * statement. Only the agent sets it, from `dataAgent.guards.datasetsOnly`.
   */
  datasetsOnly?: boolean;
  onDatasetsOnly?: (event: DatasetsOnlyEvent) => void;
}

// ─── The rules of a statement, without sending it (#858) ─────────────────────

/** What the rules say of a statement that was not sent. `off`: the check is switched off for this model. */
export type StatementGuardCheck =
  | { status: 'passed' | 'inconclusive' | 'off' }
  | {
      status: 'refused';
      code: StatementRefusalCode;
      /** The relations that are no dataset, or the datasets the refusal is about; names only. */
      relations: string[];
      message: string;
    };

/**
 * The rules a wrapped service applies to each statement, for a caller that has
 * to know the outcome before anything is sent: the investigation tools of Deep
 * research check a statement in a fixed order. The service checks it again
 * when it is sent. Holds and returns no query of a dataset.
 */
export interface StatementGuard {
  /** Whether every relation of the statement is a dataset. */
  check(sql: string, target: StatementTarget): StatementGuardCheck;
  /** Whether every relation of the statement is a dataset on some connection of the model. */
  namesOnlyDatasets(sql: string, target: StatementTarget): boolean;
  /** `deny`, that also matches the columns behind the sensitive fields of the datasets the statement reads. */
  sensitiveColumns(sql: string, target: StatementTarget, deny: DenyMatcher): SensitiveColumnMatcher;
  /** The service itself reduces the errors of the database to a kind, a code and a place. */
  readonly reducesErrors: boolean;
}

const STATEMENT_GUARD = Symbol('statementGuard');

/** The rules of a service wrapped by `withQueryDatasets`, through later wrappers too; null for one that is not. */
export function statementGuardOf(discovery: unknown): StatementGuard | null {
  return (discovery as { [STATEMENT_GUARD]?: StatementGuard } | null | undefined)?.[STATEMENT_GUARD] ?? null;
}

const guardOver = (model: QueryDatasets, check: StatementGuard['check']): StatementGuard => ({
  check,
  namesOnlyDatasets: (sql, target) => model.namesOnlyDatasets(sql, target),
  sensitiveColumns: (sql, target, deny) => sensitiveColumnsOf(model.datasetsReadBy(sql, target), deny),
  reducesErrors: !model.isEmpty,
});

const DEFAULT_ENGINE_TIMEOUT_MS = 60_000;

/** The options of a statement in DuckDB with the limits of one call (#847): its time covers every table read and the join. */
function within<T extends CrossSourceStatementOptions>(options: T, limits: StatementLimits | undefined): T {
  if (!limits) return options;
  return {
    ...options,
    ...(limits.timeoutMs !== undefined ? { deadlineAt: Math.min(options.deadlineAt ?? Infinity, Date.now() + limits.timeoutMs) } : {}),
    ...(limits.signal ? { signal: limits.signal } : {}),
  };
}

const NOT_JUDGED_CODE: Partial<Record<CrossSourceError['reasonCode'], keyof typeof NOT_JUDGED>> = {
  timeout: 'timeout',
  permission_denied: 'permission',
  not_supported: 'unsupported',
  connection_unavailable: 'connection',
};

/** The sentence of a failure of a dataset's own table or query; names and codes only. */
function datasetFailure(error: CrossSourceError, dataset: string, rowCap: number): DatasetStatementRefusedError {
  const where = error.input ? ` (connection ${error.input.sourceKey}, table ${error.input.table})` : '';
  if (error.reasonCode === 'input_too_large') {
    return new DatasetStatementRefusedError({
      code: QUERY_DATASET_INPUT_TOO_LARGE,
      datasets: [dataset],
      problemCodes: [error.reasonCode],
      ...(error.input ? { input: error.input } : {}),
      message:
        `The dataset "${dataset}" is read through a query over several connections, and a table it reads${where} has more than ${rowCap} rows. ` +
        'Its rows are not read in part, so nothing was run.',
    });
  }
  if (error.reasonCode === 'input_type_not_supported') {
    const column = error.input?.column ? `the column "${error.input.column}" of a table it reads${where}` : `a column of a table it reads${where}`;
    return new DatasetStatementRefusedError({
      code: QUERY_DATASET_INPUT_TYPE_NOT_SUPPORTED,
      datasets: [dataset],
      problemCodes: [error.reasonCode],
      ...(error.input ? { input: error.input } : {}),
      message:
        `The dataset "${dataset}" is read through a query over several connections, and ${column} has a type or a value that cannot be read exactly outside its database. ` +
        'A result that could differ from the database\'s is not given, so nothing was run.',
    });
  }
  if (error.reasonCode === 'query_not_read_only') {
    return new DatasetStatementRefusedError({
      code: QUERY_NOT_READ_ONLY,
      datasets: [dataset],
      problemCodes: [],
      message: `The query of the dataset "${dataset}" no longer passes the read-only rules, so nothing was run.`,
    });
  }
  return new DatasetStatementRefusedError({
    code: QUERY_DATASET_FAILS,
    datasets: [dataset],
    problemCodes: [error.reasonCode],
    ...(error.input ? { input: error.input } : {}),
    message: `The query of the dataset "${dataset}" fails: ${error.kind ?? error.reasonCode.replace(/_/g, ' ')}${where}.`,
  });
}

/**
 * Runs `work` in a DuckDB session that holds the tables of the datasets the
 * statement names. Every failure leaves as a refusal of a dataset, or as an
 * error whose message is a sentence of ours: never a message of a database.
 */
async function inEngine<R>(
  target: StatementDiscovery,
  queryDatasets: QueryDatasets,
  expanded: Sent,
  options: CrossSourceStatementOptions,
  rows: 'all' | 'none',
  work: (session: CrossSourceStatements) => Promise<R>,
): Promise<{ value: R; inputsMs: number; joinMs: number }> {
  // The shared validator before any connection, as on every path; its error is ours and names no text
  validateReadOnly(expanded.sql, { dialect: 'duckdb' });
  const rowCap = await resolveCrossSourceRowCap(target as unknown as CrossSourceDiscovery, options.rowCap);
  const parts: Array<{ dataset: string; prepared: PreparedCrossSource }> = [];
  for (const part of expanded.engineParts ?? []) {
    const stored = queryDatasets.crossSourceOf(part.dataset);
    const prepared = stored ? prepareCrossSourceRelation(stored.dataset, stored.sources as readonly CrossSource[], { datasets: stored.datasets }) : null;
    if (!prepared?.ok) {
      throw new DatasetStatementRefusedError({
        code: QUERY_NOT_READ_ONLY,
        datasets: [part.dataset],
        problemCodes: prepared?.problemCodes ?? [],
        message: `The query of the dataset "${part.dataset}" no longer passes the read-only rules (${prepared?.problemCodes.join(', ') || prepared?.reasonCode || 'not readable'}), so nothing was run.`,
      });
    }
    parts.push({ dataset: part.dataset, prepared: prefixedCrossSource(prepared, part.prefix) });
  }
  const started = Date.now();
  let inputsMs = 0;
  let judging = false;
  try {
    return await withCrossSourceTables(
      target as unknown as CrossSourceDiscovery,
      parts.map((p) => p.prepared),
      {
        statementTimeoutMs: options.statementTimeoutMs ?? DEFAULT_ENGINE_TIMEOUT_MS,
        rowCap,
        rows,
        ...(options.deadlineAt !== undefined ? { deadlineAt: options.deadlineAt } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      },
      async (session) => {
        inputsMs = Date.now() - started;
        // Each dataset alone, with no row: a failure here is the dataset's, not the author's
        for (const part of parts) {
          try {
            await session.describe(`SELECT * FROM (\n${part.prepared.plan.sql.trim().replace(/;+\s*$/, '')}\n) AS ${relationAlias(part.dataset, 'duckdb')} LIMIT 0`);
          } catch (error) {
            if (isCrossSourceError(error) && (error.reasonCode === 'query_fails' || error.reasonCode === 'query_column_missing')) throw datasetFailure(error, part.dataset, rowCap);
            throw error;
          }
        }
        judging = true;
        const value = await work(session);
        return { value, inputsMs, joinMs: session.joinMs() };
      },
    );
  } catch (error) {
    if (!isCrossSourceError(error)) throw error;
    const cls = NOT_JUDGED_CODE[error.reasonCode];
    if (cls) {
      const where = error.input ? ` (connection ${error.input.sourceKey})` : '';
      throw markError(new WrappedStatementError(`The database did not judge the statement: ${NOT_JUDGED[cls]}${where}. ${hiddenFor(expanded.datasets)}.`, undefined), expanded);
    }
    // The statement as written, after every dataset ran alone: the author's to correct
    if (judging && (error.reasonCode === 'query_fails' || error.reasonCode === 'query_column_missing')) {
      throw new EngineStatementError(
        `The database refused the statement: ${error.kind ?? 'the statement was refused'}. ${hiddenFor(expanded.datasets)}, and the place of the error is not known.`,
      );
    }
    throw datasetFailure(error, error.dataset ?? expanded.datasets[0] ?? '', rowCap);
  }
}

/** The statement as written failed in DuckDB: a failed dry run, or a failed execution, with a sentence of ours. */
class EngineStatementError extends Error {}

const hiddenFor = (names: readonly string[]): string =>
  `The statement reads ${names.length > 1 ? 'the datasets' : 'the dataset'} ${quoted(names)} through ${names.length > 1 ? 'their own queries' : 'its own query'}, so the message of the database is not shown`;

/**
 * `discovery` with every statement expanded before it is sent. With a model
 * that has no query dataset, `datasetsOnlyDiscovery`.
 *
 * A refusal the author of the statement can repair (a CTE named like a
 * dataset, a statement that cannot be read, a dataset named in a form that is
 * not understood) is a failed dry run, with a sentence that holds names only.
 * A dataset that cannot be read at all throws `DatasetStatementRefusedError`
 * before anything is sent, and so does a dataset whose query the database
 * refused. Any other failure of a statement comes back reduced
 * (`reducedFailure`), whether a query was put in front of it or not.
 */
export function withQueryDatasets<T extends StatementDiscovery>(
  discovery: T,
  queryDatasets: QueryDatasets | null | undefined,
  engineOptions: CrossSourceStatementOptions & DatasetsOnlyOptions = {},
): T {
  if (!queryDatasets) return discovery;
  if (queryDatasets.isEmpty) return datasetsOnlyDiscovery(discovery, queryDatasets, engineOptions);
  const guard = guardOver(queryDatasets, (sql, target) => {
    const expanded = queryDatasets.expand(sql, target);
    if (expanded.ok) return { status: 'passed' };
    return { status: 'refused', code: expanded.code, relations: expanded.relations ?? expanded.datasets, message: expanded.message };
  });
  return new Proxy(discovery, {
    get(target, prop, receiver) {
      if (prop === STATEMENT_GUARD) return guard;
      if (prop === 'validateQuery') {
        return async (connectionId: string, sql: string, databaseName?: string, limits?: StatementLimits) => {
          const expanded = queryDatasets.expand(sql, { connectionId, databaseName });
          if (!expanded.ok) {
            if (!expanded.repairable) throw new DatasetStatementRefusedError(expanded);
            return { data: { ok: false, error: expanded.message, code: expanded.code }, timings: undefined };
          }
          if (connectionId === CROSS_SOURCE_ENGINE_CONNECTION) {
            // #676: no connection runs it; a dry run in DuckDB over tables loaded with no row
            try {
              const ran = await inEngine(target, queryDatasets, expanded, within(engineOptions, limits), 'none', (session) => session.describe(expanded.sql));
              return mark({ data: { ok: true }, timings: { connectMs: ran.inputsMs, elapsedMs: ran.joinMs } }, expanded);
            } catch (error) {
              if (error instanceof EngineStatementError) return mark({ data: { ok: false, error: error.message }, timings: undefined }, expanded);
              throw markError(error, expanded);
            }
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
        return async (connectionId: string, sql: string, maxRows?: number, databaseName?: string, limits?: StatementLimits) => {
          const expanded = queryDatasets.expand(sql, { connectionId, databaseName });
          if (!expanded.ok) throw new DatasetStatementRefusedError(expanded);
          if (connectionId === CROSS_SOURCE_ENGINE_CONNECTION) {
            try {
              const ran = await inEngine(target, queryDatasets, expanded, within(engineOptions, limits), 'all', (session) => session.query(expanded.sql, maxRows ?? 100));
              return mark({ data: ran.value, timings: { connectMs: ran.inputsMs, elapsedMs: ran.joinMs } }, expanded);
            } catch (error) {
              throw markError(error instanceof EngineStatementError ? new WrappedStatementError(error.message, undefined) : error, expanded);
            }
          }
          try {
            return mark(await target.executeQuery(connectionId, expanded.sql, maxRows, databaseName, ...(limits ? [limits] : [])), expanded);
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

const refusalCodeOf = (reason: 'not_a_dataset' | 'not_read'): StatementRefusalCode => (reason === 'not_read' ? STATEMENT_NOT_READ : TABLE_NOT_A_DATASET);

/**
 * `discovery` for a model without a query dataset (#736): each statement is
 * checked before it is sent (`checkDatasetsOnly`) and goes as written. One
 * that writes is refused as one that writes, with the error of the read-only
 * validator. Any other refusal is a failed dry run with a sentence of names;
 * a caller that executes without one gets a `DatasetStatementRefusedError`.
 */
function datasetsOnlyDiscovery<T extends StatementDiscovery>(discovery: T, model: QueryDatasets, options: DatasetsOnlyOptions): T {
  /** The dry run and the execution of a statement tell its outcome once. */
  const told = new Set<string>();
  const tell = (event: DatasetsOnlyEvent, connectionId: string, sql: string) => {
    const key = `${connectionId}\u0000${sql}`;
    if (!options.onDatasetsOnly || told.has(key)) return;
    told.add(key);
    options.onDatasetsOnly(event);
  };
  const refusal = (connectionId: string, sql: string, databaseName: string | undefined): { code: StatementRefusalCode; message: string } | null => {
    if (options.datasetsOnly === false) return null;
    const check = model.checkDatasetsOnly(sql, { connectionId, databaseName });
    if (!check) return null;
    if (check.status !== 'refused') {
      tell({ status: check.status, relations: [] }, connectionId, sql);
      return null;
    }
    // A statement that writes is refused as one that writes, as the service itself would
    validateReadOnly(sql, { dialect: model.dialectAt({ connectionId, databaseName }) });
    tell({ status: 'refused', relations: check.relations }, connectionId, sql);
    return { code: refusalCodeOf(check.reason), message: check.message };
  };
  const guard = guardOver(model, (sql, target) => {
    if (options.datasetsOnly === false) return { status: 'off' };
    const check = model.checkDatasetsOnly(sql, target);
    if (!check) return { status: 'inconclusive' };
    // A statement that passes tells its outcome when it is sent
    if (check.status !== 'refused') return { status: check.status };
    tell({ status: 'refused', relations: check.relations }, target.connectionId, sql);
    return { status: 'refused', code: refusalCodeOf(check.reason), relations: check.relations, message: check.message };
  });
  return new Proxy(discovery, {
    get(target, prop, receiver) {
      if (prop === STATEMENT_GUARD) return guard;
      if (prop === 'validateQuery') {
        return async (connectionId: string, sql: string, databaseName?: string) => {
          const refused = refusal(connectionId, sql, databaseName);
          if (refused) return { data: { ok: false, error: refused.message, code: refused.code }, timings: undefined };
          return target.validateQuery(connectionId, sql, databaseName);
        };
      }
      if (prop === 'executeQuery') {
        return async (connectionId: string, sql: string, maxRows?: number, databaseName?: string, limits?: StatementLimits) => {
          const refused = refusal(connectionId, sql, databaseName);
          if (refused) throw new DatasetStatementRefusedError({ code: refused.code, datasets: [], problemCodes: [], message: refused.message });
          return target.executeQuery(connectionId, sql, maxRows, databaseName, ...(limits ? [limits] : []));
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * `client` with the last error its two statement methods threw kept: a caller
 * that goes through `runValidatedQuery`, which reduces every error to a
 * sentence, reads from it why nothing judged a statement (#676).
 */
export function rememberingFailure<T extends StatementDiscovery>(client: T): { client: Pick<T, 'validateQuery' | 'executeQuery'>; lastFailure: () => unknown } {
  let thrown: unknown;
  const keep = async <R>(run: () => Promise<R>): Promise<R> => {
    try {
      return await run();
    } catch (error) {
      thrown = error;
      throw error;
    }
  };
  return {
    client: {
      validateQuery: ((...args: Parameters<T['validateQuery']>) => keep(() => client.validateQuery(...(args as Parameters<StatementDiscovery['validateQuery']>)))) as T['validateQuery'],
      executeQuery: ((...args: Parameters<T['executeQuery']>) => keep(() => client.executeQuery(...(args as Parameters<StatementDiscovery['executeQuery']>)))) as T['executeQuery'],
    },
    lastFailure: () => thrown,
  };
}
