import type { DiscoveryService } from '../../../discovery/discovery.service';
import type { QueryResult } from '../../../connections/drivers';
import { shownWarehouseError } from '../../../connections/drivers/warehouse-error';
import { FULL_QUERY_ROW_CAP } from './result-caveats';
import { findPlaceholders, placeholderError, UNFILLED_PLACEHOLDER } from '../sql/step-values';
import type { CannotAnswerArtifact } from '../types';
import type { StatementRoute } from './source-routing';
import type { SqlFailure } from '../../diagnostics/sql-error-log';
import { sentDatasetsOf } from '../../../semantic-models/sources/dataset-statement-discovery';
import { isDatasetStatementRefused, QUERY_DATASET_FAILS } from '../../../semantic-models/sources/dataset-statement';
import { datasetQueryRefusal } from './dataset-queries';

/** Rows a step's full query may return; the warehouse sends at most one more. */
export const EXECUTOR_ROW_CAP = FULL_QUERY_ROW_CAP;

/**
 * Warehouse time of one step (DA2.11), emitted in the executor's `tool_end`
 * event so the Insights panel and the benchmark can show warehouse time apart
 * from LLM time. Times are summed over the dry runs and the execution.
 */
export interface WarehouseQueryMetrics {
  /** Dry run time (both dry runs when a repair happened). */
  validateMs: number;
  /** Time opening warehouse sessions; 0 when pooled sessions were reused. Null when unknown (no pool). */
  connectMs: number | null;
  /** Execution time of the full query; 0 when it never ran. */
  executeMs: number;
  /** Rows returned. */
  rows: number;
  /** More rows existed than the cap. */
  truncated: boolean;
  /** Every session used was reused from the pool. */
  reused: boolean;
  /** The dry run was skipped (statement cannot be dry-run, e.g. SHOW). */
  validateSkipped: boolean;
  /** The SQL was repaired once after a failed dry run. */
  repaired: boolean;
}

export type ValidatedQueryOutcome =
  | {
      ok: true;
      /** The SQL that ran (the repaired one, if a repair happened). */
      sql: string;
      result: QueryResult;
      repaired: boolean;
      metrics: WarehouseQueryMetrics;
      /**
       * The query datasets `sql` names (#674): the checked query of each was
       * put in front of it when it was sent. `sql` stays the statement as
       * written, which every check, repair, record and prompt reads.
       */
      queryDatasets?: string[];
      /**
       * Metric conformance repair (DA4.4): `repaired` when the conformance
       * problem was sent back and the repaired SQL ran, `kept_original` when
       * the repair returned nothing or failed its dry run and the original
       * (dry-run passed) SQL ran. Absent when no conformance repair was asked.
       */
      conformanceRepair?: 'repaired' | 'kept_original';
    }
  | {
      ok: false;
      /** The last SQL tried. */
      sql: string;
      error: string;
      /** Where it stopped: a dry run that still failed (after the one repair), or the execution. */
      stage: 'validate' | 'execute';
      repaired: boolean;
      metrics: WarehouseQueryMetrics;
      /** Stopped by `refuse`. */
      refused?: true;
      /**
       * Stopped by `route`, or by a query dataset the statement names that
       * cannot be read (#674): the last statement was not sent, and why. Also
       * when the database refused the query of a dataset: the statement was
       * sent, and no repair of it can help.
       */
      notRouted?: CannotAnswerArtifact;
      /** As on a success, when the statement that failed was sent with dataset queries in front. */
      queryDatasets?: string[];
    };

/**
 * One statement sent to the engine for execution (DA4.20): the text that ran,
 * after any repair, and how it ended. A statement stopped at its dry run never
 * ran and has no record.
 */
export interface QueryExecutionRecord {
  sql: string;
  ok: boolean;
  rowCount: number | null;
  truncated: boolean;
  /** Execution time (the dry runs are not counted). */
  durationMs: number;
  /** When the execution started (ISO 8601). */
  executedAt: string;
  error?: string;
  /** The text is a repair of the one given (dry-run failure or metric conformance). */
  repaired: boolean;
  /** The query datasets `sql` names, whose queries were put in front of it when it was sent (#674). */
  queryDatasets?: string[];
}

export interface RunValidatedQueryOptions {
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>;
  connectionId: string;
  databaseName?: string;
  /**
   * Where the statement runs, when the model has several connections (#649):
   * asked about every text before it is sent, the repaired one too, and used
   * in place of `connectionId` and `databaseName`. A text it refuses is not
   * sent and not repaired. Absent: `connectionId` and `databaseName`.
   */
  route?: StatementRoute;
  sql: string;
  maxRows?: number;
  /**
   * One repair attempt (DA2.2 rules): receives the failed SQL and the
   * warehouse error, returns corrected SQL or null. Called at most once.
   */
  repair: (sql: string, error: string) => Promise<string | null>;
  /** Called when a dry run fails, before the repair (for a `tool_error` event). */
  onValidationError?: (error: string, sql: string) => void;
  /**
   * The SQL already passed its dry run (the simple tier's `validate` phase,
   * DA2.13): execute it without a second one.
   */
  skipDryRun?: boolean;
  /**
   * String literals that code wrote into the SQL from data (#558): a stored
   * value that looks like a placeholder is not one. Read at each check, so a
   * repair can add to it.
   */
  filledLiterals?: ReadonlySet<string>;
  /**
   * Metric conformance (DA4.4, `dataAgent.guards.metricConformance.repair`):
   * called once on SQL whose dry run passed (or was skipped); a non-null
   * message (the metric definitions to apply) is sent to `repair` as the
   * one repair of this query. The repaired SQL is dry-run; when the repair
   * returns nothing or fails its dry run, the original SQL runs. A dry-run
   * failure that already used the repair is never followed by this one.
   */
  conformance?: (sql: string) => string | null;
  /**
   * Source changes guard (OD.17): asked when a dry run or the execution fails
   * (with the error), and about a repaired statement before it is sent
   * (`error` null). True ends the query there: no repair is asked, so a
   * repair never drops the broken element, and nothing more is run. With
   * `optional` the statement is a metric conformance repair: when it is
   * refused, the original runs.
   */
  refuse?: (sql: string, error: string | null, optional?: boolean) => Promise<boolean>;
  /**
   * Called once when the statement is sent for execution, after it ran or
   * failed (DA4.20, `metadata.executedQueries`). Not called when the query
   * stopped at its dry run. Never logs.
   */
  onExecuted?: (record: QueryExecutionRecord) => void;
  /**
   * Called for the error a repair replaced (`first`) and for the error the
   * query ended with (`final`), with the driver's code when it set one
   * (DIAG2.2, #544). For diagnostics only: it never changes the outcome.
   */
  onFailure?: (failure: SqlFailure) => void;
}

/** The code a driver or our validator set on an error. */
export function errorCodeOf(err: unknown): string | number | undefined {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' || typeof code === 'number' ? code : undefined;
}

/** The query datasets of a wrapped warehouse call, as a field to spread; nothing when the statement named none. */
function datasetsOf(value: unknown): { queryDatasets?: string[] } {
  const names = sentDatasetsOf(value);
  return names.length > 0 ? { queryDatasets: names } : {};
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * "Validate then full" (DA2.11): replaces the executor's "pilot then full".
 *
 * 1. Dry run (EXPLAIN) of the full SQL. The placeholder check (#558) and the
 *    read-only validator run first.
 * 2. On failure, one repair call, then a dry run of the repaired SQL. If that
 *    fails too, stop with the error: the query is never run unvalidated.
 * 3. Execute once, with the row cap pushed to the warehouse.
 *
 * A read-only violation counts as a failed dry run: the repaired SQL goes
 * through the same validator, so a repair can never get a write through.
 * A connection failure during a dry run is an execution-stage error (no
 * repair: the SQL is not at fault).
 */
export async function runValidatedQuery(opts: RunValidatedQueryOptions): Promise<ValidatedQueryOutcome> {
  const maxRows = opts.maxRows ?? EXECUTOR_ROW_CAP;
  const metrics: WarehouseQueryMetrics = {
    validateMs: 0,
    connectMs: 0,
    executeMs: 0,
    rows: 0,
    truncated: false,
    reused: true,
    validateSkipped: false,
    repaired: false,
  };
  const addConnect = (timings: { connectMs: number | null; reused: boolean } | undefined) => {
    if (!timings) return;
    metrics.connectMs = metrics.connectMs === null || timings.connectMs === null ? null : metrics.connectMs + timings.connectMs;
    metrics.reused = metrics.reused && timings.reused;
  };

  const fail = (attempt: SqlFailure['attempt'], stage: SqlFailure['stage'], message: string, code: string | number | undefined) => {
    try {
      opts.onFailure?.({ attempt, stage, message, ...(code !== undefined ? { code } : {}) });
    } catch {
      // Recording never changes the query's outcome
    }
  };
  /** Where the current text runs; `route` replaces it, for each text. */
  let target: { connectionId: string; databaseName?: string } = opts;
  const notRouted = (statement: string): CannotAnswerArtifact | null => {
    if (!opts.route) return null;
    const routed = opts.route(statement);
    if (!routed.ok) return routed.cannotAnswer;
    target = routed.source;
    return null;
  };
  const stopAt = (stopped: CannotAnswerArtifact): ValidatedQueryOutcome => {
    const error = stopped.detail ?? stopped.reason;
    fail('final', 'validate', error, stopped.reason);
    return { ok: false, sql, error, stage: 'validate', repaired, metrics, notRouted: stopped };
  };

  /** The driver's code of the last failed dry run. */
  let dryRunCode: string | number | undefined;
  /** The driver's text of it, for `onFailure` only: the error log keeps codes and names of the model, never text. */
  let dryRunText: string | undefined;
  /** What a dry run threw: there was no session to ask. */
  let unsent: unknown;

  /** SQL with a placeholder nothing fills is a failed validation (#558): it never reaches the warehouse. */
  const checkPlaceholders = (sql: string): string | null => {
    const found = findPlaceholders(sql, { filled: opts.filledLiterals });
    if (found.length === 0) return null;
    dryRunCode = UNFILLED_PLACEHOLDER;
    return placeholderError(found);
  };

  /** Dry run; returns the error text or null. Throws on a connection failure. */
  const dryRun = async (sql: string): Promise<string | null> => {
    dryRunText = undefined;
    const placeholders = checkPlaceholders(sql);
    if (placeholders !== null) return placeholders;
    const started = Date.now();
    try {
      const { data, timings } = await opts.discoveryService.validateQuery(target.connectionId, sql, target.databaseName);
      metrics.validateMs += timings?.elapsedMs ?? Date.now() - started;
      addConnect(timings);
      if (data.ok) {
        metrics.validateSkipped = data.skipped === true;
        return null;
      }
      dryRunCode = errorCodeOf(data);
      dryRunText = data.error;
      return shownWarehouseError({ code: data.code, message: data.error });
    } catch (err) {
      metrics.validateMs += Date.now() - started;
      dryRunCode = undefined;
      if ((err as { code?: string })?.code === 'READ_ONLY_VIOLATION') return messageOf(err);
      unsent = err;
      throw err;
    }
  };

  let sql = opts.sql;
  let repaired = false;
  let conformanceRepair: 'repaired' | 'kept_original' | undefined;
  const refused = async (statement: string, error: string | null, optional = false): Promise<{ refused?: true }> =>
    opts.refuse && (await opts.refuse(statement, error, optional)) ? { refused: true } : {};
  const elsewhere = notRouted(sql);
  if (elsewhere) return stopAt(elsewhere);
  try {
    const firstError = opts.skipDryRun ? checkPlaceholders(sql) : await dryRun(sql);
    if (firstError !== null) {
      const firstCode = dryRunCode;
      const firstText = dryRunText ?? firstError;
      opts.onValidationError?.(firstError, sql);
      const stop = await refused(sql, firstError);
      if (stop.refused) {
        fail('final', 'validate', firstText, firstCode);
        return { ok: false, sql, error: firstError, stage: 'validate', repaired, metrics, ...stop };
      }
      let fixed: string | null = null;
      try {
        fixed = await opts.repair(sql, firstError);
      } catch {
        fixed = null;
      }
      if (!fixed || !fixed.trim()) {
        fail('final', 'validate', firstText, firstCode);
        return { ok: false, sql, error: firstError, stage: 'validate', repaired, metrics };
      }
      const stopRepaired = await refused(fixed.trim(), null);
      if (stopRepaired.refused) {
        fail('final', 'validate', firstText, firstCode);
        return { ok: false, sql, error: firstError, stage: 'validate', repaired, metrics, ...stopRepaired };
      }
      const repairedElsewhere = notRouted(fixed.trim());
      if (repairedElsewhere) return stopAt(repairedElsewhere);
      fail('first', 'validate', firstText, firstCode);
      sql = fixed.trim();
      repaired = true;
      metrics.repaired = true;
      const secondError = await dryRun(sql);
      if (secondError !== null) {
        const code = dryRunCode;
        const text = dryRunText ?? secondError;
        const stopSecond = await refused(sql, secondError);
        fail('final', 'validate', text, code);
        return { ok: false, sql, error: secondError, stage: 'validate', repaired, metrics, ...stopSecond };
      }
    } else if (opts.conformance) {
      // The one repair of this query, spent on a metric not applied as defined
      const issue = opts.conformance(sql);
      if (issue) {
        let fixed: string | null = null;
        try {
          fixed = await opts.repair(sql, issue);
        } catch {
          fixed = null;
        }
        const candidate = fixed?.trim();
        let passes = false;
        if (candidate && candidate !== sql) {
          try {
            passes = !notRouted(candidate) && !(await refused(candidate, null, true)).refused && (await dryRun(candidate)) === null;
          } catch {
            passes = false;
          }
        }
        if (candidate && passes) {
          sql = candidate;
          repaired = true;
          metrics.repaired = true;
          conformanceRepair = 'repaired';
        } else {
          notRouted(sql); // the original runs where it was routed
          conformanceRepair = 'kept_original';
        }
      }
    }
  } catch (err) {
    // A query dataset the statement names cannot be read: nothing was sent, and no repair changes that
    if (isDatasetStatementRefused(err)) return stopAt(datasetQueryRefusal(err));
    const error = shownWarehouseError(err, { opening: err === unsent });
    fail('final', 'execute', messageOf(err), errorCodeOf(err));
    return { ok: false, sql, error, stage: 'execute', repaired, metrics };
  }

  const started = Date.now();
  const executedAt = new Date(started).toISOString();
  const report = (record: Omit<QueryExecutionRecord, 'sql' | 'executedAt' | 'repaired'>) => {
    try {
      opts.onExecuted?.({ sql, executedAt, repaired, ...record });
    } catch {
      // Recording never changes the query's outcome
    }
  };
  try {
    const executed = await opts.discoveryService.executeQuery(target.connectionId, sql, maxRows, target.databaseName);
    const { data, timings } = executed;
    const sent = datasetsOf(executed);
    metrics.executeMs = timings?.elapsedMs ?? Date.now() - started;
    addConnect(timings);
    metrics.rows = data.rowCount;
    metrics.truncated = data.truncated === true;
    report({ ok: true, rowCount: data.rowCount, truncated: data.truncated === true, durationMs: metrics.executeMs, ...sent });
    return { ok: true, sql, result: data, repaired, metrics, ...sent, ...(conformanceRepair ? { conformanceRepair } : {}) };
  } catch (err) {
    if (isDatasetStatementRefused(err)) {
      const stopped = datasetQueryRefusal(err);
      // The database refused the query of a dataset: the statement was sent, and its record says so, without the database's message
      if (err.code === QUERY_DATASET_FAILS) {
        metrics.executeMs = Date.now() - started;
        report({ ok: false, rowCount: null, truncated: false, durationMs: metrics.executeMs, error: stopped.detail ?? stopped.reason, queryDatasets: [...err.datasets] });
      }
      // Else the stored query of a dataset stopped passing its rules after the dry run: the statement never left
      return stopAt(stopped);
    }
    const sent = datasetsOf(err);
    const error = shownWarehouseError(err);
    metrics.executeMs = Date.now() - started;
    report({ ok: false, rowCount: null, truncated: false, durationMs: metrics.executeMs, error, ...sent });
    fail('final', 'execute', messageOf(err), errorCodeOf(err));
    return { ok: false, sql, error, stage: 'execute', repaired, metrics, ...sent, ...(await refused(sql, error)) };
  }
}

/** One-line summary of the warehouse metrics for logs and tool results. */
export function formatWarehouseMetrics(m: WarehouseQueryMetrics): string {
  return (
    `validate ${m.validateMs} ms, connect ${m.connectMs ?? '-'} ms${m.reused ? ' (reused)' : ''}, ` +
    `execute ${m.executeMs} ms, ${m.rows} rows${m.truncated ? ' (truncated)' : ''}`
  );
}
