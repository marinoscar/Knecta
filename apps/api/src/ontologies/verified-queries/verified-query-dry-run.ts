/**
 * The dry run of one verified query, classified (OD.10, #578). It stores
 * nothing and disables nothing: `VerifiedQueriesService` decides what a
 * failure does to the row, the Ontology Doctor only reports it.
 */
import type { DiscoveryService } from '../../discovery/discovery.service';
import { isReadOnlyViolation, validateReadOnly } from '../../connections/drivers/read-only-sql';
import { classifyThrownDryRunError, classifyWarehouseError, shownWarehouseError, type WarehouseFailure } from '../../connections/drivers/warehouse-error';
import {
  DATASET_NAME_REDEFINED,
  DATASET_REFERENCE_NOT_SUPPORTED,
  STATEMENT_NOT_READ,
  TABLE_NOT_A_DATASET,
  isDatasetStatementRefused,
  type StatementRefusalCode,
} from '../../semantic-models/sources/dataset-statement';
import { sqlDialectForDatabaseType } from './verified-query-match';
import type { VerifiedQueryValidation } from './verified-query.types';

/** Longest validation error kept on a row and returned to the client. */
const MAX_ERROR_LENGTH = 1000;

/** The connection a verified query runs on. */
export interface VerifiedQueryConnection {
  connectionId: string;
  databaseName: string;
  dbType: string;
}

export type VerifiedQueryDryRunErrorCode =
  | 'read_only_violation'
  | 'query_failed'
  | 'connection_failed'
  | 'permission_denied'
  | 'timeout'
  | 'unsupported_engine'
  | 'warehouse_unavailable';

export interface VerifiedQueryDryRun {
  /**
   * `failed`: the statement is at fault. `transient`: the warehouse did not
   * judge it (no connection, no permission, a timeout). `skipped`: the engine
   * cannot dry-run it. Only `ok` is a pass.
   */
  outcome: 'ok' | 'failed' | 'transient' | 'skipped';
  /** Set when the outcome is `failed` or `transient`. */
  errorCode?: VerifiedQueryDryRunErrorCode;
  /** The engine's own error code; never text. */
  engineCode?: string;
  /**
   * Set when the statement is of a model with query datasets (#674) and was refused as a
   * statement over them, before it was sent or because the query of a dataset fails
   * (`QUERY_DATASET_FAILS`): the code of the refusal and the datasets it names, never text.
   * `outcome` is then `failed`, which is what the verified-query routes store; a reader that
   * tells the refusals apart (the Ontology Doctor) reads this first.
   */
  refusal?: { code: StatementRefusalCode; datasets: string[]; /** #676: the table the refusal is about, by its source key and name. */ input?: { sourceKey: string; table: string } };
  /** What the verified-query routes store and return. Its error can quote the SQL or a value. */
  validation: VerifiedQueryValidation;
}

/** The refusals the wrapped dry run answers with instead of throwing: the author can write the statement differently. */
const WRITTEN_REFUSALS: ReadonlySet<string> = new Set([TABLE_NOT_A_DATASET, STATEMENT_NOT_READ, DATASET_REFERENCE_NOT_SUPPORTED, DATASET_NAME_REDEFINED]);

function refused(code: StatementRefusalCode, datasets: string[], error: string, input?: { sourceKey: string; table: string }): VerifiedQueryDryRun {
  return { outcome: 'failed', errorCode: 'query_failed', refusal: { code, datasets, ...(input ? { input } : {}) }, validation: { ok: false, stage: 'dry_run', error } };
}

const ERROR_CODES: Record<WarehouseFailure['class'], VerifiedQueryDryRunErrorCode> = {
  sql: 'query_failed',
  read_only: 'read_only_violation',
  connection: 'connection_failed',
  permission: 'permission_denied',
  timeout: 'timeout',
  unsupported: 'unsupported_engine',
  unavailable: 'warehouse_unavailable',
};

function notOk(failure: WarehouseFailure, stage: 'read_only' | 'dry_run', error: string): VerifiedQueryDryRun {
  return {
    outcome: failure.class === 'sql' || failure.class === 'read_only' ? 'failed' : 'transient',
    errorCode: ERROR_CODES[failure.class],
    ...(failure.engineCode ? { engineCode: failure.engineCode } : {}),
    validation: { ok: false, stage, error },
  };
}

/**
 * The read-only validator (DA2.3), then a warehouse dry run: the driver's
 * `EXPLAIN` (or the engine's equivalent) through
 * `DiscoveryService.validateQuery` (DA2.11). A driver that cannot dry-run
 * reports `skipped`. Never throws.
 */
export async function dryRunVerifiedQuery(
  discovery: Pick<DiscoveryService, 'validateQuery'>,
  connection: VerifiedQueryConnection,
  sql: string,
): Promise<VerifiedQueryDryRun> {
  try {
    validateReadOnly(sql, { dialect: sqlDialectForDatabaseType(connection.dbType) });
  } catch (error) {
    return notOk({ class: 'read_only' }, 'read_only', isReadOnlyViolation(error) ? error.message : clip(errorText(error)));
  }

  try {
    const { data } = await discovery.validateQuery(connection.connectionId, sql, connection.databaseName);
    if (!data.ok) {
      // A refusal of the statement over query datasets carries its code where a database has its own
      if (typeof data.code === 'string' && WRITTEN_REFUSALS.has(data.code)) return refused(data.code as StatementRefusalCode, [], clip(data.error));
      return notOk(classifyWarehouseError({ code: data.code, message: data.error }), 'dry_run', clip(shownWarehouseError({ code: data.code, message: data.error })));
    }
    return {
      outcome: data.skipped ? 'skipped' : 'ok',
      validation: { ok: true, stage: 'dry_run', method: 'explain', ...(data.skipped ? { skipped: true } : {}) },
    };
  } catch (error) {
    if (isReadOnlyViolation(error)) return notOk({ class: 'read_only' }, 'read_only', error.message);
    if (isDatasetStatementRefused(error)) return refused(error.code, [...error.datasets], clip(error.message), error.input);
    return notOk(classifyThrownDryRunError(error), 'dry_run', clip(shownWarehouseError(error, { opening: true })));
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clip(text: string): string {
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}
