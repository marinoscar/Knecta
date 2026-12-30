/**
 * What kind of failure a warehouse error is (OD.10, #578). Pure. The message
 * is read to pick a class and is neither kept nor logged: it can quote SQL or
 * a value.
 *
 * Only `sql` says something about the statement. After any other class the
 * statement was not judged, so a caller must not report it as wrong.
 */
import { isReadOnlyViolation } from './read-only-sql';

export type WarehouseErrorClass =
  /** The warehouse refused the statement itself: a missing column, a syntax error, a division by zero. */
  | 'sql'
  /** Our read-only validator refused it; it never reached the warehouse. */
  | 'read_only'
  /** No session could be opened, or the session was lost. */
  | 'connection'
  | 'timeout'
  | 'permission'
  /** The engine has no such operation in Knecta. */
  | 'unsupported'
  /** The warehouse answered that it cannot do it now (resources, locks, shutdown, an internal error). */
  | 'unavailable';

export interface WarehouseFailure {
  class: WarehouseErrorClass;
  /** The engine's own error code (SQLSTATE or number), when the client library set one. Never text. */
  engineCode?: string;
}

/** The SQL warehouse of the connection does not run, so no statement can: it says nothing about the catalog. */
export class NoWarehouseError extends Error {
  constructor(message = 'The SQL warehouse of the connection is not running') {
    super(message);
    this.name = 'NoWarehouseError';
  }
}

/** The workspace, or the catalog asked for, is not in Unity Catalog, the only catalog Knecta reads in Databricks. */
export class UnityCatalogRequiredError extends Error {
  constructor() {
    super('Unity Catalog is needed to list the tables of a Databricks connection');
    this.name = 'UnityCatalogRequiredError';
  }
}

const NETWORK_CODE = /^(?:ECONN\w*|EPIPE|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|EHOSTDOWN|ENETUNREACH|ENETDOWN|ETIMEDOUT|ESOCKET\w*|ERR_(?:SSL|TLS)_\w+)$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const ENGINE_NUMBER = /^\d{1,6}$/;

/** SQLSTATE classes after which the statement was not judged. */
const UNAVAILABLE_SQLSTATE = /^(?:40|53|55|57|58|XX)/;

function classOfSqlState(code: string): WarehouseErrorClass {
  // Connection exception, invalid authorization, unknown database, shutdown, too many connections
  if (/^(?:08|28|3D|57P0)/.test(code) || code === '53300') return 'connection';
  if (code === '57014') return 'timeout';
  if (code === '42501') return 'permission';
  return UNAVAILABLE_SQLSTATE.test(code) ? 'unavailable' : 'sql';
}

const PERMISSION = /permission denied|insufficient privilege|not authori[sz]ed|access denied|forbidden/i;
/** Knecta's own texts; an engine that says a statement is "not supported" has judged it. */
const UNSUPPORTED = /not supported for|not yet implemented for|unsupported database type/i;
const CONNECTION = new RegExp(
  [
    'ECONN\\w+|EPIPE|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT',
    // The PostgreSQL client's text when a session does not open in time
    '^timeout expired$',
    'connection (?:is |was |has been )?(?:terminated|refused|reset|closed|lost|error|failure|failed|time(?:d)?[\\s-]?out|not open|already)',
    '(?:terminat\\w+|lost|closed|no) (?:the )?connection',
    '(?:unable|could not|failed) to (?:establish|connect)|could not connect',
    'network error|socket hang up|not queryable|authentication failed|incorrect username|no pg_hba\\.conf entry',
  ].join('|'),
  'i',
);
const TIMEOUT = /time(?:d)?[\s-]?out|canceling statement/i;
const UNAVAILABLE = /too many (?:clients|connections)|temporarily unavailable|service unavailable|try again later/i;
/** The embedded engine names the kind of error first; these judge the statement, whatever its identifiers say. */
const STATEMENT_ERROR = /^(?:Binder|Catalog|Parser|Conversion|Invalid Input|Out of Range|Not implemented) Error/i;

/** Quoted text is an identifier or a value: `"connection_error"` is no connection error. */
const withoutQuoted = (message: string): string => message.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '');

/**
 * The failure of a dry run that threw. `validateQuery` returns what is wrong
 * with the statement and throws when there was no session to ask, so an
 * unrecognised error is one of the connection.
 */
export function classifyThrownDryRunError(error: unknown): WarehouseFailure {
  const failure = classifyWarehouseError(error);
  return failure.class === 'sql' ? { ...failure, class: 'connection' } : failure;
}

/** What is said of a statement that was not judged; `classifyWarehouseError` reads each back as its class. */
const NOT_JUDGED: Record<Exclude<WarehouseErrorClass, 'sql' | 'read_only'>, string> = {
  connection: 'the connection failed',
  permission: 'permission denied',
  timeout: 'the statement timed out',
  unsupported: 'the statement is not supported for this kind of database',
  unavailable: 'the database is temporarily unavailable',
};
/** The sentences Knecta writes in place of a driver's text, here and in `dataset-statement-discovery.ts`. */
const OWN_SENTENCE = /^The database (?:did not judge|refused) the statement: /;
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`]+/gi;

/**
 * The text of a warehouse error for a person or a prompt. The writer of a
 * statement needs what the database says about it (a missing column); any other
 * text is about the connection and can name its host, login or storage, which a
 * person who may only use the connection does not see. `opening`: thrown by a
 * dry run (see `classifyThrownDryRunError`).
 */
export function shownWarehouseError(error: unknown, options: { opening?: boolean } = {}): string {
  const text = (error as { message?: unknown } | null | undefined)?.message;
  const message = typeof text === 'string' ? text : String(error);
  // An answer of the application (no such connection): its text is ours
  if (typeof (error as { getStatus?: unknown } | null | undefined)?.getStatus === 'function' || OWN_SENTENCE.test(message)) return message;
  const { class: kind } = options.opening ? classifyThrownDryRunError(error) : classifyWarehouseError(error);
  if (kind === 'read_only') return message;
  if (kind === 'sql') return message.replace(ADDRESS, '(address not shown)');
  return `The database did not judge the statement: ${NOT_JUDGED[kind]}.`;
}

export function classifyWarehouseError(error: unknown): WarehouseFailure {
  if (isReadOnlyViolation(error)) return { class: 'read_only' };
  if (error instanceof NoWarehouseError) return { class: 'unavailable' };
  if (error instanceof UnityCatalogRequiredError) return { class: 'unsupported' };
  const raw = (error as { code?: unknown } | null | undefined)?.code;
  const code = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
  // Before the message: a refused connection to a name with two addresses has an empty one
  if (NETWORK_CODE.test(code)) return { class: 'connection' };
  if (SQLSTATE.test(code)) return { class: classOfSqlState(code), engineCode: code };

  const text = (error as { message?: unknown } | null | undefined)?.message;
  const message = withoutQuoted(typeof text === 'string' ? text : '');
  return { class: classOfMessage(message), ...(ENGINE_NUMBER.test(code) ? { engineCode: code } : {}) };
}

/**
 * Whether a call ended because of a time limit: the engine's statement limit,
 * the client's, that of a connection being opened, or the wait for a session of
 * the pool. Asked by a caller that must not send more statements after one ran
 * out of time (relationship proof, table profile). Broader than the `timeout`
 * class, which leaves out a connection that did not open in time.
 */
export function isWarehouseTimeout(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return String(code ?? '') === '57014' || /time(d)?\s?out|canceling statement/i.test(withoutQuoted(String(message ?? '')));
}

function classOfMessage(message: string): WarehouseErrorClass {
  if (STATEMENT_ERROR.test(message)) return 'sql';
  if (PERMISSION.test(message)) return 'permission';
  if (UNSUPPORTED.test(message)) return 'unsupported';
  if (CONNECTION.test(message)) return 'connection';
  if (UNAVAILABLE.test(message)) return 'unavailable';
  return TIMEOUT.test(message) ? 'timeout' : 'sql';
}
