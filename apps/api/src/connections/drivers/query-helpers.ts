/**
 * Small helpers shared by the drivers' dry run and row-capped execution
 * (DA2.11). They never decide whether a statement is read-only: that is the
 * shared validator's job (read-only-sql.ts), which always runs first.
 */

/**
 * The first keyword of a statement, upper-cased, after leading whitespace,
 * comments and opening parentheses. Returns '' when there is none.
 */
export function leadingKeyword(sql: string): string {
  let s = sql;
  for (;;) {
    s = s.trimStart();
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      s = nl < 0 ? '' : s.slice(nl + 1);
    } else if (s.startsWith('/*')) {
      const end = s.indexOf('*/');
      s = end < 0 ? '' : s.slice(end + 2);
    } else if (s.startsWith('(')) {
      s = s.slice(1);
    } else {
      break;
    }
  }
  const match = /^[A-Za-z_]+/.exec(s);
  return match ? match[0].toUpperCase() : '';
}

/**
 * Whether a statement is a query the warehouse can dry-run with EXPLAIN.
 * Discovery statements (EXPLAIN, SHOW, DESCRIBE) are not: EXPLAIN SHOW is a
 * syntax error. `extraLeading` adds dialect forms such as DuckDB's FROM-first.
 */
export function isDryRunnable(sql: string, extraLeading: string[] = []): boolean {
  return ['SELECT', 'WITH', 'VALUES', ...extraLeading].includes(leadingKeyword(sql));
}

/** Removes trailing semicolons and whitespace so the statement can be embedded. */
export function stripTrailingSemicolons(sql: string): string {
  return sql.replace(/[\s;]+$/, '');
}

/** The message of an unknown error value. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Where the engine says an error is, counted in the statement the caller gave
 * and not in the text the driver sent (`prefix` is what the driver put in
 * front of it). `position`: offset of a character, from 0. `line`: from 1.
 * Numbers only; nothing of the message is kept.
 */
export interface StatementErrorPlace {
  position?: number;
  line?: number;
}

/**
 * The place of an error of a statement sent as `prefix + sql`. PostgreSQL
 * sets `position` on the error (characters, from 1); DuckDB prints `LINE n:`
 * in its message. Empty when the engine names no place, or one outside `sql`.
 */
export function statementErrorPlace(err: unknown, sql: string, prefix = ''): StatementErrorPlace {
  const raw = (err as { position?: unknown } | null | undefined)?.position;
  const characters = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : typeof raw === 'number' && Number.isInteger(raw) ? raw : 0;
  if (characters > 0) {
    // PostgreSQL counts characters; a JavaScript string counts UTF-16 units
    const sent = prefix + sql;
    let units = 0;
    for (let seen = 1; seen < characters && units < sent.length; seen += 1) units += sent.codePointAt(units)! > 0xffff ? 2 : 1;
    const position = units - prefix.length;
    return position >= 0 && position <= sql.length ? { position } : {};
  }
  const message = (err as { message?: unknown } | null | undefined)?.message;
  const found = typeof message === 'string' ? /(?:^|\n)LINE (\d+):/.exec(message) : null;
  if (!found) return {};
  const line = Number(found[1]) - (prefix.split('\n').length - 1);
  return line >= 1 && line <= sql.split('\n').length ? { line } : {};
}

/** The place of an error as set on a thrown error by `withStatementErrorPlace`. */
export function thrownStatementErrorPlace(err: unknown): StatementErrorPlace {
  const place = (err as { statementErrorPlace?: StatementErrorPlace } | null | undefined)?.statementErrorPlace;
  return place && typeof place === 'object' ? place : {};
}

/** The error itself, with the place of its cause in the caller's statement when the engine names one. */
export function withStatementErrorPlace<T>(err: T, sql: string, prefix = ''): T {
  const place = statementErrorPlace(err, sql, prefix);
  if ((place.position !== undefined || place.line !== undefined) && err && typeof err === 'object') {
    try {
      Object.defineProperty(err, 'statementErrorPlace', { value: place, enumerable: false, configurable: true });
    } catch {
      // A frozen error keeps what it has
    }
  }
  return err;
}

/**
 * A failed dry run: the engine's message and, when the client library sets one, its error code.
 * With `sent`, also the place of the error in the caller's statement.
 */
export function validationFailure(
  err: unknown,
  sent?: { sql: string; prefix: string },
): { ok: false; error: string; code?: string; position?: number; line?: number } {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return {
    ok: false,
    error: errorMessage(err),
    ...(typeof code === 'string' || typeof code === 'number' ? { code: String(code) } : {}),
    ...(sent ? statementErrorPlace(err, sent.sql, sent.prefix) : {}),
  };
}

/** Bytes PostgreSQL keeps of an identifier (`NAMEDATALEN - 1`); it cuts a longer one without an error. */
export const PG_MAX_IDENTIFIER_BYTES = 63;

/** Where a statement built in code reads; the parts an engine does not use are left out. */
export interface TableAddress {
  database?: string;
  schema?: string;
  table?: string;
}

const partsOf = (at: TableAddress) => [at.database, at.schema, at.table].filter((p): p is string => p !== undefined);

/**
 * Throws for a name that would not reach the engine as it is: an empty one, one
 * with a NUL character or half a surrogate pair, and, with `maxBytes`, one
 * longer than the engine keeps. `at` names the table in the error.
 */
function assertQuotable(name: string, at: TableAddress, maxBytes?: number): void {
  const problem =
    typeof name !== 'string' || name === ''
      ? 'is empty'
      : name.includes('\0')
        ? 'has a NUL character'
        : Buffer.from(name, 'utf8').toString('utf8') !== name
          ? 'is not valid text'
          : maxBytes !== undefined && Buffer.byteLength(name, 'utf8') > maxBytes
            ? `is longer than the ${maxBytes} bytes the database keeps`
            : null;
  if (problem) {
    const address = partsOf(at).map((p) => JSON.stringify(p)).join('.');
    // Without a table to name, the name itself is all there is to say
    if (!address) throw new Error(`Cannot quote the name ${JSON.stringify(name)}: it ${problem}`);
    const what = at.table !== undefined ? 'table' : at.schema !== undefined ? 'schema' : 'database';
    throw new Error(`Cannot read ${what} ${address}: the name ${JSON.stringify(name)} ${problem}`);
  }
}

/**
 * One identifier in double quotes, exactly as given: each double quote inside
 * it is doubled and nothing is removed or rewritten, so a read of one table is
 * never a read of another (#740). `at` names the table in the error.
 *
 * Throws for a name that would not reach the engine as it is (`assertQuotable`).
 * PostgreSQL cuts a name longer than `maxBytes` without an error, and the rest
 * can be the name of another table.
 */
export function quoteIdentifier(name: string, at: TableAddress, maxBytes?: number): string {
  assertQuotable(name, at, maxBytes);
  return `"${name.replace(/"/g, '""')}"`;
}

/** The address of a table (or schema, or database) with every part quoted by `quoteIdentifier`. */
export function quoteAddress(at: TableAddress, maxBytes?: number): string {
  return partsOf(at)
    .map((part) => quoteIdentifier(part, at, maxBytes))
    .join('.');
}

/**
 * `quoteIdentifier` for Databricks, whose identifiers stand in backticks:
 * double quotes hold a text there, so a name written in them would be read as
 * a value without an error.
 */
export function quoteBacktickIdentifier(name: string, at: TableAddress): string {
  assertQuotable(name, at);
  return `\`${name.replace(/`/g, '``')}\``;
}

/** `quoteAddress` with every part quoted by `quoteBacktickIdentifier`. */
export function quoteBacktickAddress(at: TableAddress): string {
  return partsOf(at)
    .map((part) => quoteBacktickIdentifier(part, at))
    .join('.');
}
