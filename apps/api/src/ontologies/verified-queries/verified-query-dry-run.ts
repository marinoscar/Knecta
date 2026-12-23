/**
 * The dry run of one verified query, classified (OD.10, #578). It stores
 * nothing and disables nothing: `VerifiedQueriesService` decides what a
 * failure does to the row, the Ontology Doctor only reports it.
 */
import type { DiscoveryService } from '../../discovery/discovery.service';
import { isReadOnlyViolation, validateReadOnly } from '../../connections/drivers/read-only-sql';
import { classifyThrownDryRunError, classifyWarehouseError, type WarehouseFailure } from '../../connections/drivers/warehouse-error';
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
  /** What the verified-query routes store and return. Its error can quote the SQL or a value. */
  validation: VerifiedQueryValidation;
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
    if (!data.ok) return notOk(classifyWarehouseError({ code: data.code, message: data.error }), 'dry_run', clip(data.error));
    return {
      outcome: data.skipped ? 'skipped' : 'ok',
      validation: { ok: true, stage: 'dry_run', method: 'explain', ...(data.skipped ? { skipped: true } : {}) },
    };
  } catch (error) {
    if (isReadOnlyViolation(error)) return notOk({ class: 'read_only' }, 'read_only', error.message);
    return notOk(classifyThrownDryRunError(error), 'dry_run', clip(errorText(error)));
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clip(text: string): string {
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}
