/**
 * The test of a dataset query (#669, docs/research/datasets-from-a-query.md
 * sections 8.1 and 12): the shapes of its answer and the pure parts of its
 * work. No I/O, no logging.
 *
 * It never decides whether a query is read-only: `sources/dataset-query.ts`
 * does, before any connection, and the drivers' validator and read-only
 * session after it. What a database says about a failure is reduced here to a
 * code, a position and a name of the query's own; its text is never kept.
 */
import type { WarehouseFailure } from '../../connections/drivers/warehouse-error';
import type { DenyMatcher } from '../../ontologies/value-index/deny-patterns';
import { isSensitiveResultColumn, type DatasetQueryRead, type SensitiveColumns } from '../sources/dataset-query';

export type DatasetQueryTestStatus = 'passed' | 'failed' | 'blocked' | 'inconclusive';
export type DatasetQueryCheckName = 'read_only' | 'tables_exist' | 'runs' | 'column_names';
export type DatasetQueryCheckOutcome = 'passed' | 'failed' | 'not_run' | 'inconclusive';

export interface DatasetQueryTestCheck {
  name: DatasetQueryCheckName;
  outcome: DatasetQueryCheckOutcome;
  /** Why, when the outcome is not `passed` or `not_run`. A code, never text of the database. */
  code?: string;
}

export interface DatasetQueryTestProblem {
  /** A code of `checkDatasetQuery`, or one of the test's own (`TEST_PROBLEM_CODES`). */
  code: string;
  /** Position in the query text, both from 1. */
  line?: number;
  column?: number;
  /** The table reference as the query names it. */
  table?: string;
  /** A result column, or a column the query names. */
  columnName?: string;
  /** The nearest name of the catalog. A name, never a value. */
  suggestion?: string;
  /** The engine's own error code (SQLSTATE or number) of a `query_failed`. */
  engineCode?: string;
}

/** The problem codes the test adds to those of `checkDatasetQuery`. */
export const TEST_PROBLEM_CODES = {
  duplicateColumn: 'duplicate_column',
  unnamedColumn: 'unnamed_column',
  unknownColumn: 'unknown_column',
  unknownTable: 'unknown_table',
  queryFailed: 'query_failed',
  /** The database's own read-only session refused the statement: it tried to write past the rules. */
  writeRefused: 'write_refused',
  /** #676: a table of a query over several sources has more rows than the cap; nothing ran. */
  inputTooLarge: 'input_too_large',
  /** #676: a column of a table of a query over several sources has a type or a value that cannot be loaded exactly; nothing ran. */
  inputTypeNotSupported: 'input_type_not_supported',
  /** #676: the login of a connection may not read a table (or a column) the query reads. */
  permissionDenied: 'permission_denied',
} as const;

export interface DatasetQueryTestColumn {
  name: string;
  dataType: string;
  /** `database.schema.table`, only when the engine traces the column to one table the query reads. */
  fromTable?: string;
  /** The name matches a deny pattern: every value of the column is `"[hidden]"`. */
  hidden?: true;
}

export type ReadOnlySessionState =
  /** The engine refuses a write in the session the query ran in. */
  | 'in_place'
  /** The engine has no read-only session (Snowflake, file connections): the rules and the login are the protection. */
  | 'not_offered'
  /** No session was opened. */
  | 'not_checked';

export interface DatasetQueryTestResponse {
  status: DatasetQueryTestStatus;
  checks: DatasetQueryTestCheck[];
  problems: DatasetQueryTestProblem[];
  columns: DatasetQueryTestColumn[];
  reads: DatasetQueryRead[];
  rows: unknown[][];
  rowCount: number | null;
  rowCountReason: 'timeout' | 'unavailable' | null;
  truncated: boolean;
  durationMs: number;
  /** Whether the login can only read the tables of the query; `unknown` where the engine cannot tell or nothing connected. */
  readOnlyLogin: true | false | 'unknown';
  /** The state of the engine's read-only session, as it is: never "in place" where the database offers none. */
  readOnlySession: ReadOnlySessionState;
  /**
   * #676, only for a query over several sources: what was read of each table
   * on its own connection (counts and timings, never a value), and the time
   * spent joining in DuckDB.
   */
  inputs?: DatasetQueryTestInput[];
  joinMs?: number;
  /** #676, only for a query over several sources: the most rows one table may have (`dataAgent.research.intermediateRowCap`); over it nothing runs. */
  inputRowCap?: number;
}

/** One table a query over several sources read. */
export interface DatasetQueryTestInput {
  sourceKey: string;
  /** `schema.table`, with the database in front where the source covers several. */
  table: string;
  rows: number;
  durationMs: number;
}

export const HIDDEN_VALUE = '[hidden]';

/** `passed` only when every check passed; a check that could not run is never a pass. */
export function statusOf(checks: readonly DatasetQueryTestCheck[]): DatasetQueryTestStatus {
  const outcome = (name: DatasetQueryCheckName) => checks.find((c) => c.name === name)?.outcome;
  if (outcome('read_only') === 'failed') return 'blocked';
  if (checks.some((c) => c.outcome === 'failed')) return 'failed';
  if (checks.every((c) => c.outcome === 'passed')) return 'passed';
  return 'inconclusive';
}

// ─── Names ───────────────────────────────────────────────────────────────────

function editDistance(a: string, b: string): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * The name of the catalog nearest to `name` by edit distance, without letter
 * case; none when nothing is near (more than a third of the longer name, and
 * more than two edits) or the name itself is there. Ties keep catalog order.
 */
export function nearestName(name: string, candidates: Iterable<string>): string | undefined {
  const wanted = name.toLowerCase();
  let best: { name: string; distance: number } | undefined;
  for (const candidate of candidates) {
    const distance = editDistance(wanted, candidate.toLowerCase());
    if (distance === 0) return undefined;
    if (!best || distance < best.distance) best = { name: candidate, distance };
  }
  if (!best) return undefined;
  const allowed = Math.max(2, Math.floor(Math.max(wanted.length, best.name.length) / 3));
  return best.distance <= allowed ? best.name : undefined;
}

/** Each column becomes a field: a name that is empty or used twice is a problem. Names without letter case. */
export function columnNameProblems(names: readonly string[]): DatasetQueryTestProblem[] {
  const problems: DatasetQueryTestProblem[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();
  for (const name of names) {
    // PostgreSQL names an expression without an alias `?column?`
    if (name.trim() === '' || name === '?column?') {
      problems.push({ code: TEST_PROBLEM_CODES.unnamedColumn });
      continue;
    }
    const key = name.toLowerCase();
    if (seen.has(key) && !reported.has(key)) {
      problems.push({ code: TEST_PROBLEM_CODES.duplicateColumn, columnName: name });
      reported.add(key);
    }
    seen.add(key);
  }
  return problems;
}

// ─── Rows ────────────────────────────────────────────────────────────────────

export const BINARY_VALUE = '[binary]';
/** In place of a value nested deeper than `MAX_VALUE_DEPTH`, or one that holds itself. */
export const NESTED_VALUE = '[nested]';
const MAX_VALUE_DEPTH = 32;

/**
 * A value as JSON can carry it, at any depth: a list or a struct of a file
 * connection can hold a bigint, a date or bytes like a plain column does.
 * Binary data is not returned.
 */
function jsonValue(value: unknown, ancestors: object[] = []): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'function' || typeof value === 'symbol') return null;
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return BINARY_VALUE;
  if (ancestors.length >= MAX_VALUE_DEPTH || ancestors.includes(value)) return NESTED_VALUE;
  const inside = [...ancestors, value];
  if (Array.isArray(value)) return value.map((item) => jsonValue(item, inside));
  if (value instanceof Map) {
    return [...value.entries()].map(([key, item]) => ({ key: jsonValue(key, inside), value: jsonValue(item, inside) }));
  }
  if (value instanceof Set) return [...value].map((item) => jsonValue(item, inside));
  const toJSON = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJSON === 'function') {
    // What the value says it is in JSON (a decimal, an interval), converted like any other
    try {
      return jsonValue(toJSON.call(value), inside);
    } catch {
      return null;
    }
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    // Defined, not assigned: a key of the data named `__proto__` stays a key
    Object.defineProperty(out, key, { value: jsonValue(item, inside), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/**
 * The rows as the response carries them: every value of a sensitive column is
 * replaced. A column is sensitive when its name matches a deny pattern, or
 * (`sensitive`, from `sensitiveColumnsOfQuery`) when the query derives it from
 * a column whose name does: `ssn AS a` and `ssn || ''` are hidden too. A
 * safeguard on screen, not access control.
 */
export function maskRows(
  columns: readonly { name: string }[],
  rows: readonly unknown[][],
  deny: DenyMatcher,
  sensitive: SensitiveColumns = { all: false, names: [], indexes: null },
): { hidden: boolean[]; rows: unknown[][] } {
  const hidden = columns.map((c, i) => isSensitiveResultColumn(sensitive, c.name, i, deny));
  return { hidden, rows: rows.map((row) => columns.map((_, i) => (hidden[i] ? HIDDEN_VALUE : jsonValue(row[i])))) };
}

// ─── What a database says about a failure ────────────────────────────────────

/** Line and column, both from 1, of an offset in the text; null when it is outside. */
export function lineAndColumn(text: string, offset: number): { line: number; column: number } | null {
  if (!Number.isInteger(offset) || offset < 0 || offset >= text.length) return null;
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset; i += 1) {
    if (text[i] === '\n') {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

/** The offset, from 0, of a line (from 1) and a place in it (from 0); null when the text has no such line. */
function offsetOfLine(text: string, line: number, place: number): number | null {
  let start = 0;
  for (let l = 1; l < line; l += 1) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) return null;
    start = nl + 1;
  }
  return start + place;
}

const IDENTIFIER = /^[^\s'"`;]{1,128}$/;

/** The last name of a dotted reference (`c.emial` gives `emial`). */
function lastName(reference: string): string {
  return /[^.]*$/.exec(reference)?.[0] ?? reference;
}

/** PostgreSQL's SQLSTATE codes the test tells apart. */
const UNDEFINED_COLUMN = '42703';
const UNDEFINED_TABLE = '42P01';
const READ_ONLY_TRANSACTION = '25006';

/** Whether the database's read-only session refused a statement as a write (#670 reads it for the key statements too). */
export const isWriteRefusal = (failure: WarehouseFailure): boolean => failure.engineCode === READ_ONLY_TRANSACTION;
/** Snowflake's error number of "invalid identifier" (`000904`). */
const SNOWFLAKE_INVALID_IDENTIFIER = 904;

/** Whether the engine's own code says the statement names a column it does not know. */
function isUndefinedColumnCode(engineCode: string | undefined): boolean {
  if (!engineCode) return false;
  return engineCode === UNDEFINED_COLUMN || (/^\d{1,6}$/.test(engineCode) && Number(engineCode) === SNOWFLAKE_INVALID_IDENTIFIER);
}

// PostgreSQL: column "emial" does not exist / column c.emial does not exist
const PG_UNKNOWN_COLUMN = /column (?:"((?:[^"]|"")+)"|([^\s"]+)) does not exist/;
// Snowflake: invalid identifier 'C.EMIAL'
const SNOWFLAKE_UNKNOWN_COLUMN = /invalid identifier '([^']+)'/i;
/**
 * Without an engine code only the message is left, and a message can quote a
 * row value (a cast failure does). It is believed only where the database
 * itself speaks: at its start, in the engine's own form of this one error.
 */
const UNCODED_UNKNOWN_COLUMN = [
  /^(?:ERROR:\s*)?column (?:"((?:[^"]|"")+)"|([^\s"]+)) does not exist/,
  /^SQL compilation error:[^'"]*\binvalid identifier '([^']+)'/i,
  // DuckDB: Binder Error: Referenced column "emial" not found in FROM clause
  /^Binder Error: Referenced column "([^"]+)" not found/,
];

/**
 * The column a database says it does not know, read out of its message, and
 * whether the database said so at all. The engine's code decides where it
 * gives one (PostgreSQL's SQLSTATE 42703, Snowflake's 000904): under any
 * other code the message is about something else and may quote a row value,
 * so it is not read. Only a name the query itself holds is returned: the
 * message is the database's text and is not trusted to hold nothing else.
 */
function unknownColumnIn(message: string, sql: string, engineCode: string | undefined): { unknown: boolean; name?: string } {
  let found: RegExpExecArray | null = null;
  if (engineCode) {
    if (!isUndefinedColumnCode(engineCode)) return { unknown: false };
    found = (engineCode === UNDEFINED_COLUMN ? PG_UNKNOWN_COLUMN : SNOWFLAKE_UNKNOWN_COLUMN).exec(message);
  } else {
    for (const pattern of UNCODED_UNKNOWN_COLUMN) {
      found = pattern.exec(message);
      if (found) break;
    }
    if (!found) return { unknown: false };
  }
  const raw = found?.[1] ?? found?.[2];
  if (!raw) return { unknown: true };
  const name = lastName(raw.split('"').join(''));
  if (!IDENTIFIER.test(name)) return { unknown: true };
  const at = sql.toLowerCase().indexOf(name.toLowerCase());
  // As the query writes it, so a name the engine folded to upper case reads as typed
  return at < 0 ? { unknown: true } : { unknown: true, name: sql.slice(at, at + name.length) };
}

/**
 * The offset in UTF-16 units, as JavaScript and the editor count, of an
 * offset in characters (code points), as PostgreSQL counts: a character
 * outside the basic plane (an emoji) is one character and two units.
 */
function utf16Offset(text: string, codePoints: number): number {
  let units = 0;
  for (let seen = 0; seen < codePoints && units < text.length; seen += 1) {
    units += text.codePointAt(units)! > 0xffff ? 2 : 1;
  }
  return units;
}

/**
 * Where in the statement that was sent the database places the error, as an
 * offset from 0 in UTF-16 units: PostgreSQL's `position` (from 1, in
 * characters), or Snowflake's "error line
 * L at position P" (line from 1, position from 0).
 */
function sentOffsetOf(error: unknown, sent: string): number | null {
  const position = Number((error as { position?: unknown } | null)?.position);
  if (Number.isInteger(position) && position > 0) return utf16Offset(sent, position - 1);
  const message = (error as { message?: unknown } | null)?.message;
  const found = typeof message === 'string' ? /error line (\d+) at position (\d+)/i.exec(message) : null;
  return found ? offsetOfLine(sent, Number(found[1]), Number(found[2])) : null;
}

export interface SentStatement {
  /** The statement as sent: `prefix`, the query's body, then more. */
  text: string;
  /** Length of what stands before the body. */
  prefixLength: number;
  /** Where the body starts in the query as the person wrote it. */
  bodyStart: number;
  bodyLength: number;
}

/**
 * The problem of a statement the database refused (`failure.class` is `sql`):
 * a code, the position in the person's query when the database gave one, and
 * the unknown column's name. Never the message.
 */
export function problemOfSqlError(error: unknown, failure: WarehouseFailure, sql: string, sent: SentStatement): DatasetQueryTestProblem {
  const message = typeof (error as { message?: unknown } | null)?.message === 'string' ? (error as { message: string }).message : '';
  const sentOffset = sentOffsetOf(error, sent.text);
  const inBody = sentOffset === null ? null : sentOffset - sent.prefixLength;
  const at = inBody !== null && inBody >= 0 && inBody < sent.bodyLength ? lineAndColumn(sql, sent.bodyStart + inBody) : null;
  const place = at ? { line: at.line, column: at.column } : {};

  if (failure.engineCode === READ_ONLY_TRANSACTION) return { code: TEST_PROBLEM_CODES.writeRefused, ...place };
  const column = unknownColumnIn(message, sql, failure.engineCode);
  if (column.unknown) {
    return { code: TEST_PROBLEM_CODES.unknownColumn, ...place, ...(column.name ? { columnName: column.name } : {}) };
  }
  if (failure.engineCode === UNDEFINED_TABLE) return { code: TEST_PROBLEM_CODES.unknownTable, ...place };
  return { code: TEST_PROBLEM_CODES.queryFailed, ...place, ...(failure.engineCode ? { engineCode: failure.engineCode } : {}) };
}

/** Why a check could not run, from the class of the failure. */
export function inconclusiveCode(failure: WarehouseFailure): string {
  switch (failure.class) {
    case 'timeout':
      return 'timeout';
    case 'permission':
      return 'permission_denied';
    case 'unsupported':
      return 'not_supported';
    default:
      return 'connection_unavailable';
  }
}
