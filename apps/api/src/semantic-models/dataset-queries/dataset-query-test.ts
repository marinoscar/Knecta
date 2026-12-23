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
import type { DatasetQueryRead } from '../sources/dataset-query';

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

/** A value as JSON can carry it. Binary data is not returned. */
function jsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Uint8Array) return '[binary]';
  return value;
}

/**
 * The rows as the response carries them: every value of a column whose name
 * matches a deny pattern is replaced. A safeguard on screen, not access
 * control: a column renamed by the query is not hidden.
 */
export function maskRows(
  columns: readonly { name: string }[],
  rows: readonly unknown[][],
  deny: readonly RegExp[],
): { hidden: boolean[]; rows: unknown[][] } {
  const hidden = columns.map((c) => deny.some((re) => re.test(c.name)));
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

/**
 * The column a database says it does not know, read out of its message. Only
 * a name the query itself holds is returned: the message is the database's
 * text and is not trusted to hold nothing else.
 */
function unknownColumnIn(message: string, sql: string): string | undefined {
  const found =
    // PostgreSQL: column "emial" does not exist / column c.emial does not exist
    /column (?:"((?:[^"]|"")+)"|([^\s"]+)) does not exist/.exec(message) ??
    // Snowflake: invalid identifier 'C.EMIAL'
    /invalid identifier '([^']+)'/i.exec(message) ??
    // DuckDB: Referenced column "emial" not found in FROM clause
    /Referenced column "([^"]+)" not found/.exec(message);
  const raw = found?.[1] ?? found?.[2];
  if (!raw) return undefined;
  const name = lastName(raw.split('"').join(''));
  if (!IDENTIFIER.test(name)) return undefined;
  const at = sql.toLowerCase().indexOf(name.toLowerCase());
  // As the query writes it, so a name the engine folded to upper case reads as typed
  return at < 0 ? undefined : sql.slice(at, at + name.length);
}

/**
 * Where in the statement that was sent the database places the error, as an
 * offset from 0: PostgreSQL's `position` (from 1), or Snowflake's "error line
 * L at position P" (line from 1, position from 0).
 */
function sentOffsetOf(error: unknown, sent: string): number | null {
  const position = Number((error as { position?: unknown } | null)?.position);
  if (Number.isInteger(position) && position > 0) return position - 1;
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

/** PostgreSQL's SQLSTATE codes the test tells apart. */
const UNDEFINED_COLUMN = '42703';
const UNDEFINED_TABLE = '42P01';
const READ_ONLY_TRANSACTION = '25006';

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
  const columnName = unknownColumnIn(message, sql);
  if (failure.engineCode === UNDEFINED_COLUMN || columnName) {
    return { code: TEST_PROBLEM_CODES.unknownColumn, ...place, ...(columnName ? { columnName } : {}) };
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
