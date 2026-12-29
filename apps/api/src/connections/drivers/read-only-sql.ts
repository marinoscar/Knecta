/**
 * Read-only SQL validator shared by every warehouse driver.
 *
 * The SQL the Data Agent and the semantic model agent send to a warehouse is
 * written by an LLM that reads user questions and, with web search on, web
 * content. It must not be able to change data. This module is the
 * application layer of that guarantee; each driver adds an engine layer where
 * the engine offers one (read-only transaction, single-statement protocol,
 * locked DuckDB configuration). See docs/specs/DATABASE-CONNECTIONS.md,
 * "Read-only by construction".
 *
 * How it works:
 * 1. A small SQL tokenizer splits the text into words, quoted identifiers,
 *    string literals (including dollar-quoted strings), comments and
 *    punctuation. No full parser per dialect is needed.
 * 2. Comments and literals are dropped before any keyword check, so
 *    `'DELETE'` in a literal or `updated_at` as a column is allowed.
 * 3. The token stream must hold exactly one statement (a trailing `;` is
 *    ignored), starting with SELECT or WITH (or a read-only discovery
 *    statement where the dialect supports it), with no write keyword in it,
 *    and a WITH whose main statement is a SELECT.
 *
 * Lexical rules that differ between engines (backslash escapes in strings,
 * `#` and `//` comments, dollar quoting, `[bracket]` and backtick
 * identifiers) are fixed by the dialect where they are certain, and are not
 * guessed where they are not: when the text contains one of those characters,
 * the statement is validated under every combination of the remaining
 * ambiguous rules and must pass under all of them. Whatever rule the engine
 * really follows, it is one of the combinations checked. A nested block
 * comment opener, MySQL and MariaDB executable comments (`/*!`, `/*M!`) and
 * a `U&"..."` identifier (its escapes could spell any name) are always
 * rejected.
 *
 * A function is denied by its name, written as a word or in quotes
 * (`"pg_sleep"(1)`, `` `sleep`(1) ``, `[sleep](1)`), with or without a schema.
 *
 * Errors say "read-only: statement type not allowed (<reason>)" and never
 * echo the SQL, so they are safe to log and to return to the agent.
 */

export type SqlDialect =
  | 'postgresql'
  | 'snowflake'
  | 'duckdb'
  | 'mysql'
  | 'sqlserver'
  | 'databricks'
  | 'generic';

export interface ValidateReadOnlyOptions {
  /** Decides which discovery statements may lead (SHOW, DESCRIBE, EXPLAIN, ...). */
  dialect?: SqlDialect;
}

export const READ_ONLY_ERROR_PREFIX = 'read-only: statement type not allowed';

/**
 * Thrown when a statement is not provably read-only. The message holds a
 * short reason (a keyword or a category), never the SQL text.
 */
export class ReadOnlyViolationError extends Error {
  readonly code = 'READ_ONLY_VIOLATION';
  readonly reason: string;

  constructor(reason: string) {
    super(`${READ_ONLY_ERROR_PREFIX} (${reason})`);
    this.name = 'ReadOnlyViolationError';
    this.reason = reason;
  }
}

// ==========================================
// Tokenizer
// ==========================================

export type SqlTokenType =
  | 'word'
  | 'quoted_identifier'
  | 'string'
  | 'number'
  | 'comment'
  | 'semicolon'
  | 'open_paren'
  | 'close_paren'
  | 'comma'
  | 'dot'
  | 'other';

export interface SqlToken {
  type: SqlTokenType;
  /** Raw text. For words this is upper-cased. */
  value: string;
}

/** Lexical rules that are not the same on every engine. */
export interface LexicalRules {
  /** `\'` escapes a quote inside a quoted string (MySQL, Snowflake, Databricks, PostgreSQL E'..'). */
  backslashEscapes: boolean;
  /** `#` starts a line comment (MySQL). */
  hashComments: boolean;
  /** `//` starts a line comment (Snowflake). */
  slashSlashComments: boolean;
  /** `$tag$ ... $tag$` is a string (PostgreSQL, Snowflake, DuckDB). */
  dollarQuotes: boolean;
  /** `[name]` is a quoted identifier (SQL Server). */
  bracketIdentifiers: boolean;
  /** `` `name` `` is a quoted identifier (MySQL, Databricks, DuckDB). */
  backtickIdentifiers: boolean;
  /** `--` starts a comment only before a space or at the end of the text; elsewhere it is two minus signs (MySQL, MariaDB). */
  dashDashNeedsSpace: boolean;
  /**
   * `\"` escapes a quote inside `"..."`. Never where `"..."` is an identifier
   * (PostgreSQL, Snowflake, DuckDB, SQL Server: only `""` does, so `"x\"` is a
   * whole name); it can where `"..."` is a string (MySQL, Databricks).
   */
  doubleQuoteBackslash: boolean;
}

export const STANDARD_RULES: LexicalRules = {
  backslashEscapes: false,
  hashComments: false,
  slashSlashComments: false,
  dollarQuotes: false,
  bracketIdentifiers: false,
  backtickIdentifiers: false,
  dashDashNeedsSpace: false,
  doubleQuoteBackslash: false,
};

class TokenizeError extends Error {}

const isWordStart = (c: string) => /[A-Za-z_\u0080-￿]/.test(c);
const isWordPart = (c: string) => /[A-Za-z0-9_$\u0080-￿]/.test(c);
const isDigit = (c: string) => c >= '0' && c <= '9';
/** The characters MySQL takes as the space after `--`. */
const isAsciiSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f';

/**
 * The tag of a dollar-quoted string, by PostgreSQL's identifier rules: letters
 * (non-ASCII included), digits and underscores, not starting with a digit, and
 * no dollar sign.
 */
const DOLLAR_TAG = /^\$([A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/;

/** Where the number that starts at `start` ends: digits, a fraction, an exponent; or `0x` and hex digits. */
function numberEnd(sql: string, start: number): number {
  const digits = (from: number): number => {
    let j = from;
    while (j < sql.length && (isDigit(sql[j]) || (sql[j] === '_' && isDigit(sql[j + 1] ?? '')))) j++;
    return j;
  };
  if (sql[start] === '0' && (sql[start + 1] === 'x' || sql[start + 1] === 'X') && /[0-9A-Fa-f]/.test(sql[start + 2] ?? '')) {
    let j = start + 2;
    while (j < sql.length && /[0-9A-Fa-f]/.test(sql[j])) j++;
    return j;
  }
  let j = digits(start);
  if (sql[j] === '.') j = digits(j + 1);
  if (sql[j] === 'e' || sql[j] === 'E') {
    const sign = sql[j + 1] === '+' || sql[j + 1] === '-' ? 1 : 0;
    if (isDigit(sql[j + 1 + sign] ?? '')) j = digits(j + 1 + sign);
  }
  return j;
}

/**
 * Tokenizes SQL under the given lexical rules. Throws on an unterminated
 * literal, identifier or comment, on a nested block comment opener, on a
 * MySQL or MariaDB executable comment, on a `U&"..."` identifier and on a
 * `--` whose next character MySQL may or may not take as a space.
 *
 * A number ends where its digits end: the letters after it are a word of
 * their own (`1.e0INTO` is a number and INTO), so no keyword hides in one.
 */
export function tokenizeSql(sql: string, rules: LexicalRules = STANDARD_RULES): SqlToken[] {
  return scanSql(sql, rules).tokens;
}

/** A token with its position in the text (`end` exclusive). */
export interface SqlTokenSpan extends SqlToken {
  start: number;
  end: number;
}

/** `tokenizeSql` with the position of each token (#558). Throws in the same cases. */
export function tokenizeSqlSpans(sql: string, rules: LexicalRules = STANDARD_RULES): SqlTokenSpan[] {
  const { tokens, spans } = scanSql(sql, rules);
  return tokens.map((t, i) => ({ ...t, ...spans[i] }));
}

function scanSql(sql: string, rules: LexicalRules): { tokens: SqlToken[]; spans: Array<{ start: number; end: number }> } {
  const spans: Array<{ start: number; end: number }> = [];
  const tokens: SqlToken[] = [];
  const n = sql.length;
  let i = 0;

  /** Reads a quoted run closed by `close`, where a doubled `close` is an escaped one. */
  const readQuoted = (start: number, close: string, allowBackslash: boolean): number => {
    let j = start + 1;
    while (j < n) {
      const c = sql[j];
      if (allowBackslash && c === '\\') {
        j += 2;
        continue;
      }
      if (c === close) {
        if (sql[j + 1] === close) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    throw new TokenizeError('unterminated string or identifier');
  };

  // Each pass of the loop reads one token or one space: a token added by the last pass ends at `i`
  let passStart = 0;
  const closeSpan = () => {
    if (spans.length < tokens.length) spans.push({ start: passStart, end: i });
    passStart = i;
  };

  while (i < n) {
    closeSpan();
    const c = sql[i];
    const next = sql[i + 1];

    // Whitespace
    if (/\s/.test(c)) {
      i++;
      continue;
    }

    // MySQL: `--` is a comment only before a space (or at the end); `1--1` is arithmetic
    let dashComment = c === '-' && next === '-';
    if (dashComment && rules.dashDashNeedsSpace && i + 2 < n) {
      const after = sql[i + 2];
      if (!isAsciiSpace(after)) {
        // A control character or a non-ASCII space: engines differ, so it is not guessed
        if (after < ' ' || after === '\u007f' || /\s/.test(after)) throw new TokenizeError('ambiguous comment');
        dashComment = false;
      }
    }

    // Line comments
    if (
      dashComment ||
      (rules.hashComments && c === '#') ||
      (rules.slashSlashComments && c === '/' && next === '/')
    ) {
      let j = i;
      while (j < n && sql[j] !== '\n' && sql[j] !== '\r') j++;
      tokens.push({ type: 'comment', value: sql.slice(i, j) });
      i = j;
      continue;
    }

    // Block comments. Nesting differs between engines (PostgreSQL nests,
    // MySQL does not), so a nested opener is rejected instead of guessed.
    // MySQL runs the body of `/*! ... */` and MariaDB of `/*M! ... */`, so
    // those forms are rejected too.
    if (c === '/' && next === '*') {
      if (sql[i + 2] === '!' || ((sql[i + 2] === 'M' || sql[i + 2] === 'm') && sql[i + 3] === '!')) {
        throw new TokenizeError('executable comment');
      }
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) throw new TokenizeError('unterminated comment');
      const body = sql.slice(i + 2, end);
      if (body.includes('/*')) throw new TokenizeError('nested comment');
      tokens.push({ type: 'comment', value: sql.slice(i, end + 2) });
      i = end + 2;
      continue;
    }

    // String literals
    if (c === "'") {
      const end = readQuoted(i, "'", rules.backslashEscapes);
      tokens.push({ type: 'string', value: sql.slice(i, end) });
      i = end;
      continue;
    }

    // Double-quoted identifiers (strings on MySQL/Databricks; opaque either way)
    if (c === '"') {
      // U&"..." (PostgreSQL): its Unicode escapes could spell a denied function
      if (sql[i - 1] === '&' && (sql[i - 2] === 'U' || sql[i - 2] === 'u') && !isWordPart(sql[i - 3] ?? ' ')) {
        throw new TokenizeError('unicode escape identifier');
      }
      const end = readQuoted(i, '"', rules.doubleQuoteBackslash);
      tokens.push({ type: 'quoted_identifier', value: sql.slice(i, end) });
      i = end;
      continue;
    }

    if (rules.backtickIdentifiers && c === '`') {
      const end = readQuoted(i, '`', false);
      tokens.push({ type: 'quoted_identifier', value: sql.slice(i, end) });
      i = end;
      continue;
    }

    if (rules.bracketIdentifiers && c === '[') {
      const end = readQuoted(i, ']', false);
      tokens.push({ type: 'quoted_identifier', value: sql.slice(i, end) });
      i = end;
      continue;
    }

    // Dollar-quoted strings: $$...$$ or $tag$...$tag$ (tag does not start with a digit)
    if (rules.dollarQuotes && c === '$') {
      const tagMatch = DOLLAR_TAG.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const end = sql.indexOf(tag, i + tag.length);
        if (end === -1) throw new TokenizeError('unterminated dollar-quoted string');
        tokens.push({ type: 'string', value: sql.slice(i, end + tag.length) });
        i = end + tag.length;
        continue;
      }
    }

    // Words (keywords and unquoted identifiers)
    if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWordPart(sql[j])) j++;
      tokens.push({ type: 'word', value: sql.slice(i, j).toUpperCase() });
      i = j;
      continue;
    }

    // Numbers
    if (isDigit(c) || (c === '.' && next !== undefined && isDigit(next))) {
      const j = numberEnd(sql, i);
      tokens.push({ type: 'number', value: sql.slice(i, j) });
      i = j;
      continue;
    }

    switch (c) {
      case ';':
        tokens.push({ type: 'semicolon', value: c });
        break;
      case '(':
        tokens.push({ type: 'open_paren', value: c });
        break;
      case ')':
        tokens.push({ type: 'close_paren', value: c });
        break;
      case ',':
        tokens.push({ type: 'comma', value: c });
        break;
      case '.':
        tokens.push({ type: 'dot', value: c });
        break;
      default:
        tokens.push({ type: 'other', value: c });
    }
    i++;
  }
  closeSpan();

  return { tokens, spans };
}

// ==========================================
// Rules
// ==========================================

/** Statements every dialect may start with. */
const BASE_LEADING = ['SELECT', 'WITH'];

/** Read-only discovery statements, per dialect. */
const DIALECT_LEADING: Record<SqlDialect, string[]> = {
  postgresql: ['EXPLAIN', 'SHOW'],
  snowflake: ['EXPLAIN', 'SHOW', 'DESCRIBE', 'DESC'],
  duckdb: ['FROM', 'DESCRIBE', 'SHOW', 'SUMMARIZE'],
  mysql: ['EXPLAIN', 'SHOW', 'DESCRIBE', 'DESC'],
  sqlserver: [],
  databricks: ['EXPLAIN', 'SHOW', 'DESCRIBE', 'DESC'],
  generic: [],
};

/**
 * Words that change data, schema, privileges, session state or files, or
 * run code. Matched as whole words outside literals and comments, so a column
 * such as `updated_at` or a literal such as 'DELETE' never matches. A word
 * directly followed by `(` is a function call (REPLACE(...), INSERT(...) on
 * MySQL) and a word directly after `.` is a qualified column (t.update); both
 * are allowed.
 */
export const WRITE_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'UPSERT',
  'REPLACE',
  'DROP',
  'CREATE',
  'ALTER',
  'TRUNCATE',
  'RENAME',
  'UNDROP',
  'GRANT',
  'REVOKE',
  'COPY',
  'CALL',
  'EXEC',
  'EXECUTE',
  'PUT',
  'UNLOAD',
  'INSTALL',
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'VACUUM',
  'REINDEX',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  // SELECT ... INTO creates a table (PostgreSQL, SQL Server) or writes a file (MySQL)
  'INTO',
]);

/**
 * Statement words of one dialect that no SELECT holds. SQL Server needs no
 * semicolon between statements, so `SELECT a FROM dbo.t SHUTDOWN` is two
 * statements that read like a table alias. These are refused anywhere outside
 * literals, comments and quoted names, also before a bracket; only a
 * qualified column (`t.use`) passes. A column named like one is written in
 * brackets.
 */
export const DIALECT_STATEMENT_KEYWORDS: Partial<Record<SqlDialect, ReadonlySet<string>>> = {
  sqlserver: new Set([
    'EXEC', 'EXECUTE', 'USE', 'KILL', 'BACKUP', 'RESTORE', 'WAITFOR', 'SHUTDOWN', 'CHECKPOINT', 'RECONFIGURE', 'REVERT', 'DBCC',
    'SET', 'DECLARE', 'DENY', 'SETUSER', 'BEGIN', 'IF', 'WHILE', 'GOTO', 'PRINT', 'RAISERROR', 'THROW',
    'WRITETEXT', 'UPDATETEXT', 'SAVE', 'DUMP',
  ]),
};

/**
 * Functions with side effects outside the data (sessions, locks, sequences,
 * server files, other servers, messages) or that run SQL given as text.
 * Matched on the upper-cased name of a call, quoted or not, whatever its
 * schema. Every Snowflake `SYSTEM$` function is denied: Snowflake has no
 * read-only session, and the family grows.
 */
export const DENIED_FUNCTIONS: RegExp[] = [
  // PostgreSQL: sessions and server
  /^PG_(TERMINATE|CANCEL)_BACKEND$/,
  /^PG_RELOAD_CONF$/,
  /^PG_ROTATE_LOGFILE/,
  // PostgreSQL: the write-ahead log, backups, replication and statistics. None is stopped by a read-only transaction
  /^PG_SWITCH_(WAL|XLOG)$/,
  /^PG_CREATE_RESTORE_POINT$/,
  /^PG_PROMOTE$/,
  /^PG_WAL_REPLAY_(PAUSE|RESUME)$/,
  /^PG_(BACKUP_START|BACKUP_STOP|START_BACKUP|STOP_BACKUP)$/,
  /^PG_LOGICAL_SLOT_(GET|PEEK)_(BINARY_)?CHANGES$/,
  /^PG_REPLICATION_SLOT_ADVANCE$/,
  /^PG_DROP_REPLICATION_SLOT$/,
  /^PG_(CREATE|COPY)_(PHYSICAL|LOGICAL)_REPLICATION_SLOT$/,
  /^PG_REPLICATION_ORIGIN_/,
  /^PG_STAT_RESET/,
  /^PG_STAT_STATEMENTS_RESET$/,
  /^PG_IMPORT_SYSTEM_COLLATIONS$/,
  /^PG_EXPORT_SNAPSHOT$/,
  /^SET_CONFIG$/,
  /^PG_SLEEP/,
  /^PG_(TRY_)?ADVISORY_/,
  /^PG_NOTIFY$/,
  /^PG_LOGICAL_EMIT_MESSAGE$/,
  // PostgreSQL: sequences
  /^(NEXTVAL|SETVAL)$/,
  // PostgreSQL: server files and large objects
  /^PG_READ_/,
  /^PG_LS_/,
  /^PG_STAT_FILE$/,
  /^PG_FILE_/,
  /^LO_/,
  // PostgreSQL: SQL given as text, other servers
  /^(QUERY|TABLE|CURSOR|DATABASE|SCHEMA)_TO_XML/,
  /^DBLINK/,
  /^TS_(STAT|REWRITE)$/,
  // PostgreSQL: the `http` extension calls other servers
  /^HTTP(_[A-Z_]+)?$/,
  // Snowflake
  /^SYSTEM\$/,
  // MySQL
  /^LOAD_FILE$/,
  /^SLEEP$/,
  /^BENCHMARK$/,
  /^(GET_LOCK|RELEASE_LOCK|RELEASE_ALL_LOCKS)$/,
];

/**
 * DuckDB: what shows the settings, the secrets and the environment of the
 * session. The keys of a data lake connection are a secret of its session
 * (#741), whose key DuckDB redacts; this refusal is the second layer, and the
 * environment of the process has other secrets. Refused in every DuckDB statement of a person or of the agent, called or named as a
 * relation, quoted or not, whatever its schema.
 */
export const DUCKDB_DENIED_NAMES: RegExp[] = [/^CURRENT_SETTING$/, /^GETENV$/, /^GETVARIABLE$/, /^WHICH_SECRET$/, /^DUCKDB_(SETTINGS|SECRETS)$/, /^PG_SETTINGS$/, /^PRAGMA_/];

/**
 * The denied DuckDB name at `idx`, or null: one that is called, or that stands
 * where a relation does (`FROM pg_settings`). A column of that name
 * (`t.setting`) or a text is not one.
 */
export function deniedDuckDbNameAt(stmt: readonly SqlToken[], idx: number): string | null {
  const t = stmt[idx];
  if (!t || (t.type !== 'word' && t.type !== 'quoted_identifier')) return null;
  const name = t.type === 'word' ? t.value : quotedName(t.value);
  if (!DUCKDB_DENIED_NAMES.some((re) => re.test(name))) return null;
  if (stmt[idx + 1]?.type === 'open_paren') return name;
  // Named as a relation: after FROM, JOIN or a comma, with its schema and catalog in front or not
  let at = idx - 1;
  while (at >= 1 && stmt[at].type === 'dot') at -= 2;
  const before = stmt[at];
  return before?.type === 'comma' || (before?.type === 'word' && (before.value === 'FROM' || before.value === 'JOIN' || before.value === 'TABLE')) ? name : null;
}

/**
 * Databricks: functions of a SELECT that leave the data of the catalog. They
 * run code of the cluster (`reflect`), show a secret, call a model or an
 * address, or read files and other databases by a text. `IDENTIFIER('...')`
 * makes a table name out of a text, which no check here can read. Databricks
 * has no read-only session, so this scan and the privileges of the login are
 * what refuses them.
 */
export const DATABRICKS_DENIED_CALLS: RegExp[] = [
  /^(TRY_)?REFLECT$/, /^JAVA_METHOD$/, /^(TRY_)?SECRET$/, /^LIST_SECRETS$/,
  /^(TRY_)?AI_/, /^CLOUD_FILES_STATE$/, /^VECTOR_SEARCH$/, /^HTTP_REQUEST$/, /^REMOTE_QUERY$/, /^READ_(FILES|KAFKA|KINESIS|PUBSUB|PULSAR|STATESTORE|STATE_METADATA)$/, /^IDENTIFIER$/,
];

/** The denied Databricks function called at `idx`, or null; quoted or not. */
export function deniedDatabricksCallAt(stmt: readonly SqlToken[], idx: number): string | null {
  const t = stmt[idx];
  if (!t || stmt[idx + 1]?.type !== 'open_paren' || (t.type !== 'word' && t.type !== 'quoted_identifier')) return null;
  const name = t.type === 'word' ? t.value : quotedName(t.value);
  return DATABRICKS_DENIED_CALLS.some((re) => re.test(name)) ? name : null;
}

/** Formats of which Databricks reads the files of a path named as a table: ``csv.`s3://...` ``. */
const DATABRICKS_FILE_FORMATS = new Set(['AVRO', 'BINARYFILE', 'CSV', 'DELTA', 'EXCEL', 'IMAGE', 'JSON', 'LIBSVM', 'ORC', 'PARQUET', 'TEXT', 'XML']);

/** The format of a file read by its path at `idx` (where a relation stands, a quoted name with a `/`), or null. */
function databricksPathReadAt(stmt: readonly SqlToken[], idx: number): string | null {
  const t = stmt[idx];
  if (!t || (t.type !== 'word' && t.type !== 'quoted_identifier')) return null;
  const format = t.type === 'word' ? t.value : quotedName(t.value);
  const path = stmt[idx + 2];
  if (!DATABRICKS_FILE_FORMATS.has(format) || stmt[idx + 1]?.type !== 'dot' || path?.type !== 'quoted_identifier' || !path.value.includes('/')) {
    return null;
  }
  const before = stmt[idx - 1];
  const relation =
    before?.type === 'comma' || before?.type === 'open_paren' || (before?.type === 'word' && ['FROM', 'JOIN', 'TABLE', 'LATERAL', 'STREAM', 'DESCRIBE', 'DESC', 'EXTENDED', 'FORMATTED'].includes(before.value));
  return relation ? format : null;
}

/** A hint that holds names, numbers and brackets only: it ends where this tokenizer ends the comment. */
const PLAIN_HINT = /^\/\*\+[\w\s.,()]*\*\/$/;

/**
 * Throws where Databricks could read a text in another way than the tokenizer,
 * which would hide code from the checks:
 * - a `--` comment that ends with a backslash goes on in the next line;
 * - `/*+` opens a hint, whose content Databricks reads as code;
 * - in a raw text (`r'...'`) a backslash is a character, in any other it
 *   escapes the quote after it.
 */
function assertDatabricksReading(sql: string, spans: readonly SqlTokenSpan[]): void {
  const escapedQuote = /\\['"]/.test(sql);
  spans.forEach((t, i) => {
    if (t.type === 'comment') {
      if (t.value.startsWith('--') && t.value.endsWith('\\') && t.end < sql.length) {
        throw new ReadOnlyViolationError('a comment that goes on in the next line');
      }
      if (t.value.startsWith('/*+') && !PLAIN_HINT.test(t.value)) throw new ReadOnlyViolationError('a hint with a text or a comment');
    }
    // JavaScript's `\s` knows more spaces than the tokenizer: whether the engine ends a word there is not certain
    if (t.type === 'word' && /\s/.test(t.value)) throw new ReadOnlyViolationError('a space of another kind than an ordinary one');
    const next = spans[i + 1];
    const text = next && next.start === t.end && (next.type === 'string' || next.value.startsWith('"'));
    if (escapedQuote && t.type === 'word' && t.value === 'R' && text) {
      throw new ReadOnlyViolationError('a raw text and a backslash before a quote');
    }
  });
}

/** NEXTVAL or CURRVAL after a dot (`seq.NEXTVAL`, Snowflake and Oracle): it advances or reads a sequence with no call. */
export function sequenceWordAt(stmt: readonly SqlToken[], idx: number): string | null {
  const t = stmt[idx];
  if (!t || stmt[idx - 1]?.type !== 'dot' || (t.type !== 'word' && t.type !== 'quoted_identifier')) return null;
  const name = t.type === 'word' ? t.value : quotedName(t.value);
  return name === 'NEXTVAL' || name === 'CURRVAL' ? name : null;
}

/** The name inside a quoted identifier token, upper-cased: `"a""b"` is `A"B`. */
function quotedName(raw: string): string {
  const close = raw[raw.length - 1];
  return raw.slice(1, -1).split(close + close).join(close).toUpperCase();
}

/**
 * The upper-cased name of the denied function called at `idx`, or null. A
 * name in quotes is the same function: `"pg_sleep"(1)`, `` `sleep`(1) ``.
 */
export function deniedFunctionAt(stmt: readonly SqlToken[], idx: number): string | null {
  const t = stmt[idx];
  if (!t || stmt[idx + 1]?.type !== 'open_paren') return null;
  if (t.type !== 'word' && t.type !== 'quoted_identifier') return null;
  const name = t.type === 'word' ? t.value : quotedName(t.value);
  return DENIED_FUNCTIONS.some((re) => re.test(name)) ? name : null;
}

/**
 * Whether the word at `idx` is a write word of the dialect in a place where it
 * is one: not a call and not a qualified column for the shared words, not a
 * qualified column for the statement words of the dialect.
 */
export function writeKeywordAt(stmt: readonly SqlToken[], idx: number, dialect: SqlDialect): boolean {
  const t = stmt[idx];
  if (!t || t.type !== 'word' || stmt[idx - 1]?.type === 'dot') return false;
  if (DIALECT_STATEMENT_KEYWORDS[dialect]?.has(t.value)) return true;
  return WRITE_KEYWORDS.has(t.value) && stmt[idx + 1]?.type !== 'open_paren';
}

/** Locking reads: SELECT ... FOR UPDATE / FOR SHARE / FOR NO KEY UPDATE / FOR KEY SHARE. */
export const LOCKING_AFTER_FOR = new Set(['UPDATE', 'SHARE', 'NO', 'KEY']);

function checkStatement(tokens: SqlToken[], dialect: SqlDialect): void {
  // Drop comments: they are not code.
  const code = tokens.filter((t) => t.type !== 'comment');

  // Exactly one statement: ignore trailing semicolons, reject any other.
  let end = code.length;
  while (end > 0 && code[end - 1].type === 'semicolon') end--;
  const stmt = code.slice(0, end);
  if (stmt.length === 0) throw new ReadOnlyViolationError('empty statement');
  if (stmt.some((t) => t.type === 'semicolon')) {
    throw new ReadOnlyViolationError('multiple statements');
  }

  // Leading keyword (a SELECT may be wrapped in parentheses).
  let k = 0;
  while (k < stmt.length && stmt[k].type === 'open_paren') k++;
  const lead = stmt[k];
  const allowedLeading = new Set([...BASE_LEADING, ...DIALECT_LEADING[dialect]]);
  if (!lead || lead.type !== 'word' || !allowedLeading.has(lead.value)) {
    const what = lead && lead.type === 'word' ? lead.value : 'unknown';
    throw new ReadOnlyViolationError(what);
  }
  if (k > 0 && lead.value !== 'SELECT' && lead.value !== 'WITH') {
    throw new ReadOnlyViolationError(lead.value);
  }

  // Keywords and functions anywhere in the statement.
  for (let idx = 0; idx < stmt.length; idx++) {
    const t = stmt[idx];
    const denied = deniedFunctionAt(stmt, idx);
    if (denied) throw new ReadOnlyViolationError(`function ${denied}`);
    // On PostgreSQL and DuckDB `t.nextval` is a column of `t` and nothing else: a sequence moves only by a call
    const sequence = dialect === 'postgresql' || dialect === 'duckdb' ? null : sequenceWordAt(stmt, idx);
    if (sequence) throw new ReadOnlyViolationError(`sequence ${sequence}`);
    if (dialect === 'duckdb') {
      const name = deniedDuckDbNameAt(stmt, idx);
      if (name) throw new ReadOnlyViolationError(`${stmt[idx + 1]?.type === 'open_paren' ? 'function' : 'catalog'} ${name}`);
    }
    if (dialect === 'databricks') {
      const name = deniedDatabricksCallAt(stmt, idx);
      if (name) throw new ReadOnlyViolationError(`function ${name}`);
      const format = databricksPathReadAt(stmt, idx);
      if (format) throw new ReadOnlyViolationError(`files read as ${format}`);
    }
    if (t.type !== 'word') continue;
    const nextTok = stmt[idx + 1];

    if (writeKeywordAt(stmt, idx, dialect)) {
      throw new ReadOnlyViolationError(t.value);
    }
    if (t.value === 'FOR' && nextTok?.type === 'word' && LOCKING_AFTER_FOR.has(nextTok.value)) {
      throw new ReadOnlyViolationError('locking read');
    }
  }

  // A WITH statement's main statement must be a SELECT (no data-modifying CTE).
  // Only a WITH that starts a statement or a subquery opens a CTE list; other
  // uses (TIMESTAMP WITH TIME ZONE, WITH ORDINALITY, WITH ROLLUP) are not CTEs.
  for (let idx = 0; idx < stmt.length; idx++) {
    const startsQuery = idx === 0 || stmt[idx - 1].type === 'open_paren';
    if (startsQuery && stmt[idx].type === 'word' && stmt[idx].value === 'WITH') {
      const main = findWithMainStatement(stmt, idx);
      const allowedMain = dialect === 'duckdb' ? ['SELECT', 'FROM'] : ['SELECT'];
      if (!main || main.type !== 'word' || !allowedMain.includes(main.value)) {
        if (main?.type === 'open_paren') continue; // WITH ... (SELECT ...) — checked by the keyword scan
        throw new ReadOnlyViolationError(
          `WITH ... ${main && main.type === 'word' ? main.value : 'non-SELECT'}`,
        );
      }
    }
  }
}

/**
 * Returns the first token of the main statement of the WITH at `withIdx`:
 * the token after the closing parenthesis of the last CTE body.
 * `name (cols) AS (body), name2 AS (body2) <main>`.
 */
function findWithMainStatement(stmt: SqlToken[], withIdx: number): SqlToken | undefined {
  let depth = 0;
  for (let idx = withIdx + 1; idx < stmt.length; idx++) {
    const t = stmt[idx];
    if (t.type === 'open_paren') {
      depth++;
    } else if (t.type === 'close_paren') {
      depth--;
      if (depth < 0) return undefined; // WITH was inside a subquery that just closed
      if (depth === 0) {
        const after = stmt[idx + 1];
        if (after?.type === 'comma') continue; // another CTE follows
        if (after?.type === 'word' && after.value === 'AS') continue; // that was a column list
        return after;
      }
    }
  }
  return undefined;
}

/**
 * Lexical rules that are certain for a dialect. A rule left out stays
 * ambiguous and is checked both ways (for example backslash escapes on
 * MySQL depend on the server's NO_BACKSLASH_ESCAPES mode, and on PostgreSQL
 * on standard_conforming_strings and E'' strings).
 */
const DIALECT_RULES: Record<SqlDialect, Partial<LexicalRules>> = {
  postgresql: {
    // `doubleQuoteBackslash` is left out on purpose. PostgreSQL never escapes with a backslash inside
    // "…", but the statements Knecta builds over a person's names are also read by other engines'
    // rules: a name that ends in a backslash is read both ways, and a disagreement is refused.
    hashComments: false, // # is the XOR operator
    slashSlashComments: false,
    dollarQuotes: true,
    bracketIdentifiers: false, // [ ] are array subscripts
    backtickIdentifiers: false,
    dashDashNeedsSpace: false,
  },
  snowflake: {
    backslashEscapes: true, // in '...' only
    doubleQuoteBackslash: false,
    hashComments: false,
    slashSlashComments: true,
    dollarQuotes: true,
    bracketIdentifiers: false,
    backtickIdentifiers: false,
    dashDashNeedsSpace: false,
  },
  duckdb: {
    doubleQuoteBackslash: false,
    hashComments: false,
    slashSlashComments: false, // // is integer division
    dollarQuotes: true,
    bracketIdentifiers: false, // [ ] are list literals and subscripts
    dashDashNeedsSpace: false,
  },
  mysql: {
    hashComments: true,
    slashSlashComments: false,
    dollarQuotes: false,
    bracketIdentifiers: false,
    backtickIdentifiers: true,
    dashDashNeedsSpace: true, // `1--1` is 1 - (-1)
  },
  sqlserver: {
    backslashEscapes: false,
    doubleQuoteBackslash: false,
    hashComments: false, // #name is a temp table
    slashSlashComments: false,
    dollarQuotes: false,
    bracketIdentifiers: true,
    backtickIdentifiers: false,
    dashDashNeedsSpace: false,
  },
  databricks: {
    backslashEscapes: true,
    hashComments: false,
    slashSlashComments: false,
    // `dollarQuotes` is left out: a routine body may stand in `$$`, so both readings are checked
    bracketIdentifiers: false,
    backtickIdentifiers: true,
    dashDashNeedsSpace: false,
  },
  generic: {},
};

/**
 * The lexical rules of a dialect with each ambiguous rule off, except
 * backslash escapes on MySQL, which are on by default there (#558).
 */
export function defaultLexicalRules(dialect: SqlDialect): LexicalRules {
  // Where `"..."` is a string it follows the rule of strings by default; the validator reads it both ways
  const strings = dialect === 'mysql' || dialect === 'databricks';
  const rules = { ...STANDARD_RULES, ...(dialect === 'mysql' ? { backslashEscapes: true } : {}), ...DIALECT_RULES[dialect] };
  return { ...rules, ...(strings && DIALECT_RULES[dialect].doubleQuoteBackslash === undefined ? { doubleQuoteBackslash: rules.backslashEscapes } : {}) };
}

/**
 * Lists every combination of the lexical rules that the text could depend
 * on. Rules fixed by the dialect are not varied; rules whose trigger
 * character is absent from the text do not matter and are left off.
 */
export function ruleVariants(sql: string, dialect: SqlDialect): LexicalRules[] {
  const fixed = DIALECT_RULES[dialect];
  const triggers: Array<[keyof LexicalRules, boolean]> = [
    ['backslashEscapes', sql.includes('\\')],
    // MySQL (ANSI_QUOTES, NO_BACKSLASH_ESCAPES), Databricks and an unknown engine: not certain, so both readings are checked
    ['doubleQuoteBackslash', sql.includes('\\') && sql.includes('"')],
    ['hashComments', sql.includes('#')],
    ['slashSlashComments', sql.includes('//')],
    ['dollarQuotes', sql.includes('$')],
    ['bracketIdentifiers', sql.includes('[')],
    ['backtickIdentifiers', sql.includes('`')],
    ['dashDashNeedsSpace', sql.includes('--')],
  ];
  const flags = triggers
    .filter(([flag, present]) => present && fixed[flag] === undefined)
    .map(([flag]) => flag);

  const variants: LexicalRules[] = [];
  for (let mask = 0; mask < 1 << flags.length; mask++) {
    const rules: LexicalRules = { ...STANDARD_RULES, ...fixed };
    flags.forEach((flag, bit) => {
      rules[flag] = (mask & (1 << bit)) !== 0;
    });
    variants.push(rules);
  }
  return variants;
}

/**
 * Throws a ReadOnlyViolationError unless `sql` is exactly one read-only
 * statement. Every driver calls this before it sends agent SQL.
 */
export function validateReadOnly(sql: string, options: ValidateReadOnlyOptions = {}): void {
  const dialect = options.dialect ?? 'generic';
  if (typeof sql !== 'string' || sql.trim().length === 0) {
    throw new ReadOnlyViolationError('empty statement');
  }
  for (const rules of ruleVariants(sql, dialect)) {
    let tokens: SqlTokenSpan[];
    try {
      tokens = tokenizeSqlSpans(sql, rules);
    } catch (err) {
      if (err instanceof TokenizeError) throw new ReadOnlyViolationError(err.message);
      throw err;
    }
    if (dialect === 'databricks') assertDatabricksReading(sql, tokens);
    checkStatement(tokens, dialect);
  }
}

export function isReadOnlyViolation(err: unknown): err is ReadOnlyViolationError {
  return err instanceof ReadOnlyViolationError;
}
