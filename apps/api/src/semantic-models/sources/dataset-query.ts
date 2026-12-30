/**
 * The rules of a dataset query (#668, docs/research/datasets-from-a-query.md
 * sections 9 to 11): whether the query of a query dataset may run, the tables
 * it reads, and how SQL over a dataset names it. Pure: no I/O, no logging.
 *
 * This is the only file that decides whether a dataset query is read-only
 * (`test/architecture/dataset-query.spec.ts`). The decision has three parts:
 * 1. Token rules over `tokenizeSqlSpans`, under every lexical rule the text
 *    could depend on: one statement, a SELECT or WITH … SELECT, no word that
 *    writes, no locking clause or hint. Every violation is reported with its
 *    line and column. `validateReadOnly` stays the final gate.
 * 2. The statement must parse (`parseSelect`). What no grammar reads is
 *    `not_parsed` and refused: never run on a guess.
 * 3. The table rules: every table has at least a schema, is no function and
 *    no file, and belongs to a source of the model.
 * 4. The relations are read twice, by the grammar and by the tokens that
 *    stand where a relation stands (`relation-tokens.ts`, the reading of
 *    #674), and the two must find the same ones, by name and by count. A
 *    relation only one reading sees is refused: the rules never pass a
 *    statement on what one reader alone took it for.
 *
 * A problem holds a code and a position, never the SQL. The tables a query
 * reads are derived here when needed and never stored.
 *
 * A query over several sources (#676, section 16) is written in DuckDB SQL and
 * names each table `<source>.<schema>.<table>` (`<source>.<database>.<schema>.<table>`
 * where the source covers several databases), `<source>` being the source key
 * with `-` written as `_`. `analyzeDatasetQuery` with `crossSource` holds it to
 * the same rules and returns the plan of its run: the statement DuckDB runs,
 * in which each table is one loaded input, and those inputs. A query over one
 * source is not touched by any of this.
 */
import {
  LOCKING_AFTER_FOR,
  WRITE_KEYWORDS,
  defaultLexicalRules,
  deniedFunctionAt,
  writeKeywordAt,
  ruleVariants,
  tokenizeSqlSpans,
  validateReadOnly,
  isReadOnlyViolation,
  type SqlTokenSpan,
} from '../../connections/drivers/read-only-sql';
import { ident, parseSelect, subqueryAst, type SqlDialect } from '../../common/sql/sql-analysis';
import { namesInExpression, type DenyMatcher } from '../../ontologies/value-index/deny-patterns';
import { datasetTable, formatDatasetSource, parseDatasetSource, sourceCovering, type SourceRef } from './dataset-source';
import { readRelationTokens, type TokenReading } from './relation-tokens';
import { statementTokens } from './statement-tokens';

export { LexicalDisagreementError, statementTokens, type StatementToken } from './statement-tokens';

/** `semanticModel.queryDatasets.maxQueryLength` when the caller passes none. */
export const DEFAULT_MAX_QUERY_LENGTH = 20000;

export type DatasetQueryProblemCode =
  | 'not_a_select'
  | 'multiple_statements'
  | 'writes_data'
  | 'locks_rows'
  | 'not_parsed'
  | 'query_too_long'
  | 'unknown_table';

export interface DatasetQueryProblem {
  code: DatasetQueryProblemCode;
  /** Position in the query text, both from 1. `1, 1` when the problem has no place of its own. */
  line: number;
  column: number;
  /** `unknown_table`: the reference as the query names it (a name, never a value). */
  table?: string;
  /** `unknown_table`: the qualified name of a table of the model with that name. */
  suggestion?: string;
  /** `unknown_table`: why the reference names no table of the model (always for a query over several sources). */
  reason?: CrossSourceTableReason;
}

/** Why a reference of a query over several sources is no table of the model. */
export type CrossSourceTableReason =
  /** The name does not start with a source of the model, or has no schema. */
  | 'source_missing'
  /** It starts with a source of the model that the query was not given. */
  | 'source_not_chosen'
  /** A function, a file or an address in FROM, or a function that reads outside the loaded tables. */
  | 'not_a_table'
  /** A table name stands where a column is read. */
  | 'table_as_column'
  /**
   * The grammar and the tokens do not find the same relations (also for a
   * query over one source): the statement is not read one way only.
   */
  | 'not_read_for_certain'
  /**
   * A table of the engine's own catalog (`pg_catalog`, `information_schema`,
   * Snowflake's `ACCOUNT_USAGE`): logins, grants, settings and the statements
   * of other sessions are no data of the model (also for a query over one source).
   */
  | 'system_catalog';

/** Schemas (and databases) that hold an engine's own catalog, lower case. */
const SYSTEM_SCHEMAS = new Set([
  'pg_catalog',
  'information_schema',
  'pg_toast',
  // Snowflake: the shared database and its schemas
  'snowflake',
  'account_usage',
  'reader_account_usage',
  'organization_usage',
  'data_sharing_usage',
]);

/** Whether the schema or the database a table is written with is an engine's own catalog. */
export function isSystemCatalog(qualifiers: ReadonlyArray<string | null | undefined>): boolean {
  return qualifiers.some((name, i) => {
    const n = (name ?? '').trim().toLowerCase();
    // DuckDB: `system.main.x` and `temp.main.x` are the catalogs of the session itself
    const sessionCatalog = i === 0 && qualifiers.length > 1 && (n === 'system' || n === 'temp');
    return sessionCatalog || SYSTEM_SCHEMAS.has(n) || /^pg_(temp|toast)/.test(n);
  });
}

export interface DatasetQueryCheck {
  ok: boolean;
  problems: DatasetQueryProblem[];
}

/** A table a query reads. */
export interface DatasetQueryRead {
  /** Null only when no sources were given to resolve it. */
  sourceKey: string | null;
  database: string | null;
  schema: string;
  table: string;
}

export interface DatasetQueryOptions {
  /** `semanticModel.queryDatasets.maxQueryLength`; `DEFAULT_MAX_QUERY_LENGTH` when absent. */
  maxQueryLength?: number;
  /** The sources of the model. Absent: tables are not matched to a source. */
  sources?: readonly SourceRef[];
  /** The sources the query may read; absent: all of `sources`. */
  sourceKeys?: readonly string[];
  /** The datasets of the model, for the qualified name suggested for a bare one. */
  datasets?: readonly unknown[];
  /**
   * #676: the query reads several sources and runs in DuckDB. `dialect` is
   * then `duckdb`, `sources` is required and every table is written with its
   * source in front. Absent or false: a query over one source, as ever.
   */
  crossSource?: boolean;
}

/** A source with its engine, as far as a query over several sources needs it (`ModelSource` and `RunSource` fit). */
export type CrossSourceRef = SourceRef & { dbType?: string | null };

/** One table of a query over several sources: read on its own connection and loaded under `name`. */
export interface CrossSourceInput {
  /** The table name in the statement DuckDB runs: a plain identifier the query does not hold. */
  name: string;
  sourceKey: string;
  /** Null when neither the reference nor the source names a database. */
  database: string | null;
  schema: string;
  table: string;
}

/** How a query over several sources runs. Pure data: no row, no value. */
export interface CrossSourcePlan {
  /** The statement DuckDB runs: the query with each table reference replaced by the name of its input. */
  sql: string;
  inputs: CrossSourceInput[];
  /**
   * Lower-case names of every identifier the query writes: a column of an
   * input that is not among them is not read. Null when that cannot be told
   * (`*`, `COLUMNS(...)`, a whole row): every column is read.
   */
  columnNames: string[] | null;
  /**
   * Per input (its `name`), the columns the query reads of it by a name that
   * can only mean that table (`o.amount`, where `o` is its one alias), as
   * written. A column among them that the table no longer has is known to be
   * missing on that source. Absent where nothing is certain.
   */
  qualifiedColumns?: Record<string, string[]>;
}

export interface DatasetQueryAnalysis extends DatasetQueryCheck {
  /** The tables read that passed the table rules; empty when the statement did not parse. */
  reads: DatasetQueryRead[];
  /** #676: the plan of a query over several sources that passed every rule; absent otherwise. */
  crossSource?: CrossSourcePlan;
}

// ─── Positions ───────────────────────────────────────────────────────────────

const START = { line: 1, column: 1 };

function positionAt(sql: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < sql.length; i += 1) {
    if (sql[i] === '\n') {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

// ─── Token rules ─────────────────────────────────────────────────────────────

/** SQL Server table hints, written `WITH (NOLOCK)` or, in the old form, `t (NOLOCK)`. */
const LOCK_HINTS = new Set([
  'NOLOCK', 'UPDLOCK', 'HOLDLOCK', 'ROWLOCK', 'PAGLOCK', 'TABLOCK', 'TABLOCKX', 'XLOCK', 'READPAST', 'NOWAIT',
  'READUNCOMMITTED', 'READCOMMITTED', 'READCOMMITTEDLOCK', 'REPEATABLEREAD', 'SERIALIZABLE', 'SNAPSHOT',
]);
/** The hints no column or function is named like: these are refused without `WITH` too. */
const BARE_LOCK_HINTS = new Set(['NOLOCK', 'UPDLOCK', 'HOLDLOCK', 'ROWLOCK', 'PAGLOCK', 'TABLOCK', 'TABLOCKX', 'XLOCK', 'READPAST']);

const isWord = (t: SqlTokenSpan | undefined, value?: string): boolean =>
  !!t && t.type === 'word' && (value === undefined || t.value === value);
const isHint = (t: SqlTokenSpan | undefined, hints: ReadonlySet<string> = LOCK_HINTS): boolean => !!t && t.type === 'word' && hints.has(t.value);

/** The first token of the main statement of the WITH at `withIdx` (after its last CTE body). */
function mainStatementOfWith(stmt: SqlTokenSpan[], withIdx: number): SqlTokenSpan | undefined {
  let depth = 0;
  for (let idx = withIdx + 1; idx < stmt.length; idx += 1) {
    const t = stmt[idx];
    if (t.type === 'open_paren') depth += 1;
    else if (t.type === 'close_paren') {
      depth -= 1;
      if (depth < 0) return undefined;
      if (depth === 0) {
        const after = stmt[idx + 1];
        if (after?.type === 'comma') continue; // another CTE follows
        if (isWord(after, 'AS')) continue; // that was a column list
        return after;
      }
    }
  }
  return undefined;
}

type Found = { code: DatasetQueryProblemCode; offset: number };

/** Every violation of the token rules in one reading of the text. */
function tokenProblems(tokens: SqlTokenSpan[], dialect: SqlDialect): Found[] {
  const found: Found[] = [];
  const code = tokens.filter((t) => t.type !== 'comment');
  let end = code.length;
  while (end > 0 && code[end - 1].type === 'semicolon') end -= 1;
  const stmt = code.slice(0, end);
  if (stmt.length === 0) return [{ code: 'not_a_select', offset: 0 }];

  const second = stmt.find((t) => t.type === 'semicolon');
  if (second) found.push({ code: 'multiple_statements', offset: second.start });

  // SELECT or WITH leads, after parentheses. A discovery word or DuckDB's FROM is not a dataset query.
  let k = 0;
  while (stmt[k]?.type === 'open_paren') k += 1;
  const lead = stmt[k];

  /** Tokens up to this index belong to a locking clause already reported (`FOR NO KEY UPDATE`). */
  let lockedUpTo = -1;
  for (let i = 0; i < stmt.length; i += 1) {
    const t = stmt[i];
    const prev = stmt[i - 1];
    const next = stmt[i + 1];
    if (i <= lockedUpTo) continue;
    if (t.type === 'open_paren' && next && isHint(next, BARE_LOCK_HINTS) && !isWord(prev, 'WITH')) {
      // The old hint form `FROM t (NOLOCK)`: only hint words up to the bracket
      let j = i + 1;
      while (isHint(stmt[j]) && stmt[j + 1]?.type === 'comma') j += 2;
      if (isHint(stmt[j]) && stmt[j + 1]?.type === 'close_paren') found.push({ code: 'locks_rows', offset: next.start });
    }
    // A denied function, its name written as a word or in quotes
    if (deniedFunctionAt(stmt, i)) found.push({ code: 'writes_data', offset: t.start });
    if (t.type !== 'word') continue;
    const isCall = next?.type === 'open_paren';
    // A statement word of the dialect that leads (`SET …`, `USE …`) is `not_a_select`, as on every other dialect
    const leadsAsStatement = t === lead && !WRITE_KEYWORDS.has(t.value);
    if (writeKeywordAt(stmt, i, dialect) && !leadsAsStatement) found.push({ code: 'writes_data', offset: t.start });
    if (t.value === 'FOR' && next?.type === 'word' && LOCKING_AFTER_FOR.has(next.value)) {
      found.push({ code: 'locks_rows', offset: t.start });
      lockedUpTo = i;
      while (stmt[lockedUpTo + 1]?.type === 'word' && LOCKING_AFTER_FOR.has(stmt[lockedUpTo + 1].value)) lockedUpTo += 1;
    }
    if (t.value === 'LOCK' && isWord(next, 'IN') && isWord(stmt[i + 2], 'SHARE') && isWord(stmt[i + 3], 'MODE')) {
      found.push({ code: 'locks_rows', offset: t.start });
    }
    if (t.value === 'WITH' && isCall && isHint(stmt[i + 2])) {
      found.push({ code: 'locks_rows', offset: t.start });
    }
    // A WITH that starts the statement or a subquery opens a CTE list: its main statement is a SELECT
    if (t.value === 'WITH' && !isCall && (i === 0 || prev?.type === 'open_paren')) {
      const main = mainStatementOfWith(stmt, i);
      if (main?.type !== 'open_paren' && !isWord(main, 'SELECT') && !(main?.type === 'word' && WRITE_KEYWORDS.has(main.value))) {
        found.push({ code: 'not_a_select', offset: main?.start ?? t.start });
      }
    }
  }

  const leads = isWord(lead, 'SELECT') || isWord(lead, 'WITH');
  if (!leads && !found.some((f) => f.code === 'writes_data')) found.push({ code: 'not_a_select', offset: lead?.start ?? stmt[0].start });
  return found;
}

/** The code of a refusal by `validateReadOnly` that the token rules did not report. */
function codeOfViolation(reason: string): DatasetQueryProblemCode {
  if (reason === 'multiple statements') return 'multiple_statements';
  if (reason === 'locking read') return 'locks_rows';
  if (reason.startsWith('function ') || WRITE_KEYWORDS.has(reason)) return 'writes_data';
  if (/unterminated|comment/.test(reason)) return 'not_parsed';
  return 'not_a_select';
}

function readOnlyProblems(sql: string, dialect: SqlDialect): DatasetQueryProblem[] {
  const problems = new Map<string, DatasetQueryProblem>();
  const add = (code: DatasetQueryProblemCode, at: { line: number; column: number }) => {
    const problem = { code, ...at };
    problems.set(JSON.stringify(problem), problem);
  };
  for (const rules of ruleVariants(sql, dialect)) {
    let tokens: SqlTokenSpan[];
    try {
      tokens = tokenizeSqlSpans(sql, rules);
    } catch {
      // An unclosed literal or comment, a nested or executable comment
      add('not_parsed', START);
      continue;
    }
    for (const f of tokenProblems(tokens, dialect)) add(f.code, positionAt(sql, f.offset));
  }
  if (problems.size === 0) {
    try {
      validateReadOnly(sql, { dialect });
    } catch (err) {
      add(isReadOnlyViolation(err) ? codeOfViolation(err.reason) : 'not_parsed', START);
    }
  }
  return [...problems.values()].sort((a, b) => a.line - b.line || a.column - b.column);
}

// ─── The tables a query reads ────────────────────────────────────────────────

/** Functions that may stand in FROM: they read no table and no file. */
const ALLOWED_FROM_FUNCTIONS = new Set(['generate_series', 'unnest']);

/** Statement types that are no query: one of them inside the tree means the walk does not know the statement. */
const NOT_A_QUERY = new Set(['insert', 'update', 'delete', 'replace', 'create', 'drop', 'alter', 'truncate', 'call', 'use', 'set', 'exec', 'grant', 'revoke']);

const lc = (s: string | null | undefined) => (s ?? '').toLowerCase();

class UnknownNode extends Error {}

interface TableReference {
  /** One to three names, the last the table. */
  names: string[];
  /** A function or another source that is no table. */
  notATable?: boolean;
  /** The name of a CTE that is visible where it is read: no table. */
  cte?: boolean;
  /** One of `ALLOWED_FROM_FUNCTIONS`: it reads no table and no file. */
  allowedFunction?: boolean;
}

/** Lower case of the ASCII letters only: what an engine folds for certain. */
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const asciiUpper = (s: string) => s.replace(/[a-z]/g, (c) => c.toUpperCase());

/**
 * How a name reads to the engine, by whether it is written in quotes:
 * PostgreSQL folds a bare name to lower case and Snowflake to upper case, and
 * both keep a quoted one; DuckDB and Databricks ignore case; MySQL and SQL
 * Server may or may not (it is a server setting), so there a name is only
 * itself.
 */
export function foldName(name: string, quoted: boolean, dialect: SqlDialect): string {
  switch (dialect) {
    case 'postgresql':
      return quoted ? name : asciiLower(name);
    case 'snowflake':
      return quoted ? name : asciiUpper(name);
    case 'duckdb':
    case 'databricks':
      return asciiLower(name);
    default:
      return name;
  }
}

interface NamesOfText {
  /**
   * The name as the engine reads it, for comparing a table reference with a
   * CTE name. The parser does not keep the quotes of a table name, so they
   * are read from the tokens: null when the text holds the name both bare and
   * quoted and the two read differently, or does not hold it at all. A null
   * name matches no CTE.
   */
  canon(name: string): string | null;
  /** Whether the text holds the name only as a string literal (`FROM 'file'`). */
  isLiteral(name: string): boolean;
  /** Every way the engine reads the name as the text writes it (bare, quoted or both); empty when the text does not hold it. */
  forms(name: string): string[];
}

function namesOfText(sql: string, dialect: SqlDialect): NamesOfText {
  const bare = new Set<string>();
  const quoted = new Set<string>();
  const literal = new Set<string>();
  try {
    for (const t of tokenizeSqlSpans(sql, defaultLexicalRules(dialect))) {
      const name = nameOfToken(sql, t);
      if (name === null) continue;
      (t.type === 'word' ? bare : t.type === 'quoted_identifier' ? quoted : literal).add(name);
    }
  } catch {
    return { canon: () => null, isLiteral: () => true, forms: () => [] };
  }
  const forms = (name: string) => {
    const found = new Set<string>();
    if (bare.has(name)) found.add(foldName(name, false, dialect));
    if (quoted.has(name)) found.add(foldName(name, true, dialect));
    return [...found];
  };
  return {
    canon(name) {
      const found = forms(name);
      return found.length === 1 ? found[0] : null;
    },
    isLiteral: (name) => literal.has(name) && !bare.has(name) && !quoted.has(name),
    forms,
  };
}

/** Whether a name of a query is a name of the catalog, as the engine of the query decides. */
export type DatasetQueryNameMatch = (written: string, actual: string) => boolean;

/**
 * Compares the names a query writes (the `schema` and `table` of its reads)
 * with names of the catalog, by the rules of `foldName`: in PostgreSQL and
 * Snowflake a quoted name is the catalog's name only letter for letter, and a
 * bare one after the engine folded it. Where letter case does not count
 * (DuckDB, Databricks) or is a server setting (MySQL, SQL Server), and for a
 * name whose spelling in the text cannot be told, letter case is ignored: a
 * table is called missing only when the engine would say so for certain. A
 * name written both bare and quoted matches when either reading does.
 */
export function datasetQueryNameMatch(sql: string, dialect: SqlDialect): DatasetQueryNameMatch {
  const lenient: DatasetQueryNameMatch = (written, actual) => lc(written) === lc(actual);
  if (dialect !== 'postgresql' && dialect !== 'snowflake') return lenient;
  const names = namesOfText(sql, dialect);
  return (written, actual) => {
    const forms = names.forms(written);
    return forms.length === 0 ? lenient(written, actual) : forms.includes(actual);
  };
}

/** A name that is a path or an address: DuckDB joins `"s3://bucket/key".parquet` to one file name. */
const looksLikePath = (name: string) => /[/\\]/.test(name);

/**
 * Every table reference of a statement, by a walk of its own (section 10):
 * CTE names are no tables, in every branch of a set operation and, when
 * recursive, in the CTE's own body; a function in FROM is reported; a node the
 * walk does not know throws.
 *
 * A CTE name covers a bare table name only when the engine reads the two as
 * the same name (`canon`), and only inside the query its WITH belongs to: a
 * WITH inside brackets ends at its bracket, so it does not reach the next
 * branch of a set operation.
 */
function tableReferences(root: any, canon: (name: string) => string | null): TableReference[] {
  const out: TableReference[] = [];

  const statement = (ast: any, outer: ReadonlySet<string>): void => {
    if (!ast || typeof ast !== 'object' || ast.type !== 'select') throw new UnknownNode();
    let ctes = outer;
    for (let select = ast; select; select = select._next) {
      if (typeof select !== 'object' || select.type !== 'select') throw new UnknownNode();
      let own = ctes;
      const withList: any[] = Array.isArray(select.with) ? select.with : select.with ? [select.with].flat() : [];
      if (withList.length > 0) {
        // Each CTE sees those before it, and itself only under WITH RECURSIVE
        const scope = new Set(ctes);
        const recursive = withList.some((c) => c?.recursive);
        for (const cte of withList) {
          const name = ident(cte?.name);
          const body = subqueryAst(cte?.stmt);
          if (!name || !body) throw new UnknownNode();
          const known = canon(name);
          statement(body, recursive && known !== null ? new Set([...scope, known]) : scope);
          if (known !== null) scope.add(known);
        }
        own = scope;
        // The WITH of the first branch, written outside brackets, covers the whole set operation
        if (select === ast && !select.parentheses_symbol) ctes = scope;
      }
      const from: any[] = Array.isArray(select.from) ? select.from : select.from ? [select.from] : [];
      for (const item of from) fromItem(item, own);
      for (const [key, value] of Object.entries(select)) {
        if (key !== 'with' && key !== 'from' && key !== '_next') walk(value, own);
      }
    }
  };

  const fromItem = (item: any, ctes: ReadonlySet<string>): void => {
    if (!item || typeof item !== 'object') throw new UnknownNode();
    if (item.type === 'dual') return;
    const sub = subqueryAst(item.expr) ?? (item.ast && typeof item.ast === 'object' ? item.ast : null);
    if (sub) {
      statement(sub, ctes);
      walk(item.on, ctes);
      return;
    }
    if (item.table !== undefined && item.table !== null) {
      const table = ident(item.table);
      if (!table) throw new UnknownNode();
      const [database, schema] = item.schema ? [ident(item.db), ident(item.schema)] : [null, ident(item.db)];
      const known = canon(table);
      if (!schema && !database && known !== null && ctes.has(known)) {
        out.push({ names: [table], cte: true });
        walk(item.on, ctes);
        return;
      }
      out.push({ names: [database, schema, table].filter((n): n is string => !!n) });
      for (const [key, value] of Object.entries(item)) {
        if (!['db', 'schema', 'table', 'catalog', 'as', 'surround'].includes(key)) walk(value, ctes);
      }
      return;
    }
    const expr = item.expr;
    if (!expr || typeof expr !== 'object') throw new UnknownNode();
    if (expr.type === 'values') {
      walk(expr, ctes);
      return;
    }
    // A table function, FLATTEN, TABLE(...), a file reader: no table of the model
    const parts: unknown[] = Array.isArray(expr.name?.name) ? expr.name.name : [];
    const name = ident(parts[parts.length - 1]) ?? ident(expr.name) ?? String(expr.type ?? 'function');
    const allowed = expr.type === 'function' && parts.length === 1 && !expr.name?.schema && ALLOWED_FROM_FUNCTIONS.has(lc(name));
    out.push(allowed ? { names: [name], allowedFunction: true } : { names: [name], notATable: true });
    walk(expr.args, ctes);
    walk(item.on, ctes);
  };

  /** Everything below a node that is no FROM list: nested queries are statements, the rest holds no table. */
  const walk = (node: any, ctes: ReadonlySet<string>): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, ctes);
      return;
    }
    if (node.ast && typeof node.ast === 'object') {
      statement(node.ast, ctes);
      return;
    }
    if (node.type === 'select') {
      statement(node, ctes);
      return;
    }
    if (NOT_A_QUERY.has(node.type) || 'from' in node) throw new UnknownNode();
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'tableList' && key !== 'columnList' && key !== 'loc') walk(value, ctes);
    }
  };

  statement(root, new Set());
  return out;
}

/** The text of a name token: a word as written, a quoted name or a quoted file name without its quotes. */
function nameOfToken(sql: string, t: SqlTokenSpan): string | null {
  const text = sql.slice(t.start, t.end);
  if (t.type === 'word') return text;
  if (t.type !== 'quoted_identifier' && t.type !== 'string') return null;
  const close = text[text.length - 1];
  return text.slice(1, -1).split(close + close).join(close);
}

/** Finds where each reference stands in the text; the n-th reference with the same names is the n-th place. */
function referenceLocator(sql: string, dialect: SqlDialect): (names: string[], isCall: boolean) => { line: number; column: number } {
  let tokens: SqlTokenSpan[];
  try {
    tokens = tokenizeSqlSpans(sql, defaultLexicalRules(dialect)).filter((t) => t.type !== 'comment');
  } catch {
    return () => START;
  }
  const from = new Map<string, number>();
  return (names, isCall) => {
    const key = JSON.stringify([names.map(lc), isCall]);
    for (let i = from.get(key) ?? 0; i < tokens.length; i += 1) {
      if (tokens[i - 1]?.type === 'dot') continue;
      const last = i + (names.length - 1) * 2;
      const matches = names.every((name, n) => {
        const t = tokens[i + n * 2];
        return !!t && lc(nameOfToken(sql, t)) === lc(name) && (n === 0 || tokens[i + n * 2 - 1].type === 'dot');
      });
      const after = tokens[last + 1]?.type;
      if (!matches || after === 'dot' || (after === 'open_paren') !== isCall) continue;
      from.set(key, last + 1);
      return positionAt(sql, tokens[i].start);
    }
    return START;
  };
}

/** The qualified name of the one table of the model's datasets that a bare name could mean. */
function suggestionFor(name: string, datasets: readonly unknown[], sources: readonly SourceRef[]): string | undefined {
  const found = new Set<string>();
  for (const dataset of datasets) {
    const table = datasetTable(dataset, sources);
    if (!table) continue;
    const datasetName = typeof (dataset as { name?: unknown }).name === 'string' ? (dataset as { name: string }).name : '';
    if (lc(table.table) === lc(name) || lc(datasetName) === lc(name)) found.add(formatDatasetSource({ schema: table.schema, table: table.table }));
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/**
 * The text for the grammar parser, which misreads a doubled quote inside a
 * quoted name (`FROM "a""b"` as the table `a`, `AS "a""b"` as an error): each
 * such name is replaced by a quoted stand-in that the text does not hold, and
 * `names` leads back from the stand-in to the name. Only the parse reads this
 * text: the token rules, the validator and every statement that runs keep the
 * text as written. Null when the text cannot be tokenized.
 */
function withoutDoubledQuotes(sql: string, dialect: SqlDialect): { sql: string; names: Map<string, string> } | null {
  const names = new Map<string, string>();
  let tokens: SqlTokenSpan[];
  try {
    tokens = tokenizeSqlSpans(sql, defaultLexicalRules(dialect));
  } catch {
    return null;
  }
  const doubled = tokens.filter((t) => {
    if (t.type !== 'quoted_identifier') return false;
    const text = sql.slice(t.start, t.end);
    const close = text[text.length - 1];
    return text.slice(1, -1).includes(close + close);
  });
  if (doubled.length === 0) return { sql, names };
  let stem = 'kq_name';
  while (sql.includes(stem)) stem += '_';
  const standIns = new Map<string, string>();
  let out = sql;
  for (const t of [...doubled].reverse()) {
    const text = sql.slice(t.start, t.end);
    const name = nameOfToken(sql, t)!;
    let standIn = standIns.get(text);
    if (!standIn) {
      standIn = `${stem}_${standIns.size}`;
      standIns.set(text, standIn);
      names.set(standIn, name);
    }
    out = out.slice(0, t.start) + text[0] + standIn + text[text.length - 1] + out.slice(t.end);
  }
  return { sql: out, names };
}

/** Writes the names back into a parsed statement, wherever a stand-in is a whole name (mutates the tree). */
function restoreNames(node: any, names: ReadonlyMap<string, string>, seen = new Set<object>()): void {
  if (names.size === 0 || !node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string') {
      const name = names.get(value);
      if (name !== undefined) node[key] = name;
    } else {
      restoreNames(value, names, seen);
    }
  }
}

/**
 * The text the grammar reads where the statement holds `FROM a JOIN b ON … , c`:
 * the grammar takes what follows that comma for part of the join condition,
 * so the comma is written `CROSS JOIN` for it, which reads the same relations.
 * Only the parse reads this text; what runs is the text as written.
 */
function withoutCommasAfterJoin(sql: string, reading: TokenReading): string {
  let out = sql;
  for (const at of [...reading.commasAfterJoin].sort((a, b) => b - a)) out = `${out.slice(0, at)} CROSS JOIN ${out.slice(at + 1)}`;
  return out;
}

const relationKey = (names: readonly string[], fn: boolean) => `${names.map(lc).join('\u0000')}${fn ? '()' : ''}`;

/**
 * The relations only one of the two readings found, or found more often: the
 * grammar's (tables, CTE names and the functions that may stand in FROM) and
 * the tokens'. Empty when the readings agree.
 */
function relationsNotAgreed(references: readonly TableReference[], reading: TokenReading): string[][] {
  const counts = new Map<string, { names: string[]; n: number }>();
  const add = (names: readonly string[], fn: boolean, by: number) => {
    const key = relationKey(names, fn);
    const entry = counts.get(key) ?? { names: [...names], n: 0 };
    entry.n += by;
    counts.set(key, entry);
  };
  for (const ref of references) add(ref.names, !!ref.allowedFunction || !!ref.notATable, 1);
  for (const r of reading.relations) add(r.parts.map((p) => p.text), r.fn, -1);
  return [...counts.values()].filter((c) => c.n !== 0).map((c) => c.names);
}

/**
 * The read-only rules and the tables of a dataset query in one pass. The order
 * is the token rules, then the parse, then the tables, so a locking clause is
 * `locks_rows` and not `not_parsed`.
 */
export function analyzeDatasetQuery(sql: string, dialect: SqlDialect, options: DatasetQueryOptions = {}): DatasetQueryAnalysis {
  const refused = (problems: DatasetQueryProblem[]): DatasetQueryAnalysis => ({ ok: false, problems, reads: [] });
  if (typeof sql !== 'string') return refused([{ code: 'not_parsed', ...START }]);
  if (sql.length > (options.maxQueryLength ?? DEFAULT_MAX_QUERY_LENGTH)) return refused([{ code: 'query_too_long', ...START }]);
  if (options.crossSource) return analyzeCrossSourceQuery(sql, options);

  const tokenRules = readOnlyProblems(sql, dialect);
  if (tokenRules.length > 0) return refused(tokenRules);

  // The second reading: the tokens that stand where a relation stands, under one lexical reading only
  let reading: TokenReading;
  try {
    reading = readRelationTokens(sql, statementTokens(sql, dialect));
  } catch {
    return refused([{ code: 'not_parsed', ...START }]);
  }
  // The grammar misreads a doubled quote inside a quoted name (`"a""b"` as `a`): it gets a stand-in name to parse
  const plain = withoutDoubledQuotes(withoutCommasAfterJoin(sql, reading), dialect);
  if (!plain) return refused([{ code: 'not_parsed', ...START }]);
  const parsed = parseSelect(plain.sql, dialect);
  if (!parsed.parsed) {
    const code = parsed.reason.startsWith('not_a_query') ? 'not_a_select' : parsed.reason.startsWith('multiple_statements') ? 'multiple_statements' : 'not_parsed';
    return refused([{ code, ...START }]);
  }
  restoreNames(parsed.root, plain.names);
  const names = namesOfText(sql, dialect);
  let references: TableReference[];
  try {
    references = tableReferences(parsed.root, names.canon);
  } catch {
    return refused([{ code: 'not_parsed', ...START }]);
  }

  const sources = options.sources;
  const allowed = sources && options.sourceKeys ? sources.filter((s) => options.sourceKeys!.includes(s.key)) : sources;
  const locate = referenceLocator(sql, dialect);
  const problems: DatasetQueryProblem[] = [];
  const reads = new Map<string, DatasetQueryRead>();
  for (const ref of references) {
    if (ref.cte || ref.allowedFunction) continue;
    const unknown = (suggestion?: string) =>
      problems.push({ code: 'unknown_table', ...locate(ref.names, !!ref.notATable), table: ref.names.join('.'), ...(suggestion ? { suggestion } : {}) });
    // A function, or a name DuckDB would read as a file: a part that is a path, an address or a string literal
    if (ref.notATable || ref.names.some((name) => looksLikePath(name) || names.isLiteral(name))) {
      unknown();
      continue;
    }
    // The catalog of the engine is no table of the model, whatever the listing of the connection shows
    if (isSystemCatalog(ref.names.slice(0, -1))) {
      problems.push({ code: 'unknown_table', ...locate(ref.names, false), table: ref.names.join('.'), reason: 'system_catalog' });
      continue;
    }
    // A bare name could be a dataset, a CTE of a statement around it, a file or a table of another schema
    if (ref.names.length < 2) {
      unknown(suggestionFor(ref.names[0], options.datasets ?? [], sources ?? []));
      continue;
    }
    const [table, schema, database = null] = [...ref.names].reverse();
    let read: DatasetQueryRead = { sourceKey: null, database, schema, table };
    if (allowed) {
      const source = database ? sourceCovering(database, allowed) : allowed.length === 1 ? allowed[0] : null;
      if (!source) {
        unknown();
        continue;
      }
      read = { sourceKey: source.key, database: database ?? source.databaseName, schema, table };
    }
    const key = JSON.stringify([read.sourceKey, lc(read.database), lc(schema), lc(table)]);
    if (!reads.has(key)) reads.set(key, read);
  }
  // Every relation passed the rules: both readings must have found the same ones
  if (problems.length === 0) {
    for (const names of relationsNotAgreed(references, reading)) {
      problems.push({ code: 'unknown_table', ...locate(names, false), table: names.join('.'), reason: 'not_read_for_certain' });
    }
    if (problems.length > 0) return { ok: false, problems, reads: [] };
  }
  return { ok: problems.length === 0, problems, reads: [...reads.values()] };
}

/**
 * Whether a dataset query may run: one read-only SELECT that parses, within
 * the length limit, over tables of the model's sources. The only decider.
 */
export function checkDatasetQuery(sql: string, dialect: SqlDialect, options: DatasetQueryOptions = {}): DatasetQueryCheck {
  const { ok, problems } = analyzeDatasetQuery(sql, dialect, options);
  return { ok, problems };
}

/**
 * The tables a query reads, each with its source: through joins, subqueries,
 * set operations and CTE bodies, never a CTE name. Derived, never stored.
 * Empty for a query `checkDatasetQuery` refuses before its tables are known;
 * a table that breaks a table rule is left out (it is an `unknown_table`
 * problem of the check).
 */
export function datasetQueryReads(
  sql: string,
  dialect: SqlDialect,
  sources: readonly SourceRef[],
  options: Omit<DatasetQueryOptions, 'sources'> = {},
): DatasetQueryRead[] {
  return analyzeDatasetQuery(sql, dialect, { ...options, sources }).reads;
}

// ─── A query over several sources (#676) ─────────────────────────────────────

/** The source key as a query over several sources writes it: `-` as `_` (a key holds no `_`, so the mapping is exact). */
export function sourceAlias(key: string): string {
  return key.replace(/-/g, '_');
}

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A name as DuckDB SQL writes it: bare when it is a plain identifier and no reserved word, else in double quotes. */
function duckdbName(name: string): string {
  return PLAIN_NAME.test(name) && !isReservedName(name, 'duckdb') ? name : quoteName(name, 'duckdb');
}

/**
 * A table as a query over several sources names it: `<source>.<schema>.<table>`,
 * with the database after the source where the source covers several. For
 * "Insert a table" and the catalog an AI draft is given.
 */
export function crossSourceTableName(source: SourceRef, table: { database?: string | null; schema: string; table: string }): string {
  const parts = [sourceAlias(source.key), ...(source.databaseName === null && table.database ? [table.database] : []), table.schema, table.table];
  return parts.map(duckdbName).join('.');
}

/** What stands in front of `schema.table` for the tables of a source in a query over several: `shop.`, or `lake.raw.`. */
export function crossSourceTablePrefix(source: SourceRef, database?: string | null): string {
  return `${[sourceAlias(source.key), ...(source.databaseName === null && database ? [database] : [])].map(duckdbName).join('.')}.`;
}

/** How the engine of a source reads a name of a query over several sources: as its own SQL would. */
function foldForSource(name: string, quoted: boolean, dbType: string | null | undefined): string {
  if (dbType === 'postgresql' || dbType === 'snowflake') return foldName(name, quoted, dbType);
  return name;
}

/**
 * Table and file functions a query over several sources may not call anywhere:
 * its session holds the loaded inputs and nothing else is read (the list of
 * the combine step of #649).
 */
const DENIED_CROSS_SOURCE_FUNCTIONS =
  /^(READ_\w+|SNIFF_CSV|GLOB|PARQUET_\w+|DUCKDB_\w+|PRAGMA_\w+|ICEBERG_\w+|DELTA_SCAN|SQLITE_\w+|POSTGRES_\w+|MYSQL_\w+|QUERY|QUERY_TABLE|WHICH_SECRET|LOAD_EXTENSION|HTTP_\w+|GETENV|CURRENT_SETTING|GETVARIABLE)$/;

const isNameToken = (t: SqlTokenSpan | undefined): t is SqlTokenSpan => !!t && (t.type === 'word' || t.type === 'quoted_identifier');

/** Every node of a parsed statement, subqueries included. */
function eachNode(node: any, visit: (n: any) => void, seen = new Set<object>()): void {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const n of node) eachNode(n, visit, seen);
    return;
  }
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'tableList' && key !== 'columnList' && key !== 'loc') eachNode(value, visit, seen);
  }
}

/**
 * The rules and the plan of a query over several sources. In this order:
 * the token rules on the text as written (DuckDB); each table reference, a
 * dotted name that starts with a source, replaced by the name of its input;
 * the parse of that statement; then every table it reads must be an input.
 * What reads anything else is refused: nothing is guessed.
 */
/** The calls of a function a query over several sources may not make, each as an `unknown_table` problem. */
function deniedCrossSourceCalls(sql: string, tokens: readonly SqlTokenSpan[]): DatasetQueryProblem[] {
  const problems: DatasetQueryProblem[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!isNameToken(t) || tokens[i + 1]?.type !== 'open_paren') continue;
    if (DENIED_CROSS_SOURCE_FUNCTIONS.test((nameOfToken(sql, t) ?? '').toUpperCase())) {
      problems.push({ code: 'unknown_table', ...positionAt(sql, t.start), table: nameOfToken(sql, t) ?? '', reason: 'not_a_table' });
    }
  }
  return problems;
}

function analyzeCrossSourceQuery(sql: string, options: DatasetQueryOptions): DatasetQueryAnalysis {
  const dialect: SqlDialect = 'duckdb';
  const refused = (problems: DatasetQueryProblem[]): DatasetQueryAnalysis => ({ ok: false, problems, reads: [] });
  const sources: readonly CrossSourceRef[] = options.sources ?? [];
  const allowed = options.sourceKeys ? sources.filter((s) => options.sourceKeys!.includes(s.key)) : sources;

  const tokenRules = readOnlyProblems(sql, dialect);
  if (tokenRules.length > 0) {
    // The validator of DuckDB statements refuses a function that reads the settings or the
    // environment too: the query is told which name is no table, as for one that reads a file
    if (tokenRules.every((p) => p.code === 'writes_data')) {
      try {
        const named = deniedCrossSourceCalls(sql, statementTokens(sql, dialect));
        if (named.length > 0) return refused(named);
      } catch {
        // not read one way only: the refusal of the rules stands
      }
    }
    return refused(tokenRules);
  }

  let tokens: SqlTokenSpan[];
  let asWritten: TokenReading;
  try {
    tokens = statementTokens(sql, dialect);
    asWritten = readRelationTokens(sql, tokens);
  } catch {
    return refused([{ code: 'not_parsed', ...START }]);
  }
  /** Where a relation stands in the text as written, by the tokens. */
  const relationStarts = new Set(asWritten.relations.map((r) => r.start));

  const problems: DatasetQueryProblem[] = [];
  const byAlias = new Map(sources.map((s) => [lc(sourceAlias(s.key)), s]));
  const lowered = sql.toLowerCase();
  let stem = 'knecta_in';
  while (lowered.includes(stem)) stem += '_';

  const inputs = new Map<string, CrossSourceInput>();
  /** Replacements in the order of the text. */
  const replaced: { start: number; end: number; name: string }[] = [];
  /** Each place a table of a source is named: as a relation, or in front of a column (`shop.public.orders.id`). */
  const places: { replacement: { start: number; end: number; name: string }; input: CrossSourceInput; relation: boolean; aliased: boolean; table: string }[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const first = tokens[i];
    if (!isNameToken(first) || tokens[i - 1]?.type === 'dot') continue;
    const chain = [first];
    while (tokens[i + chain.length * 2 - 1]?.type === 'dot' && isNameToken(tokens[i + chain.length * 2])) chain.push(tokens[i + chain.length * 2]);
    const source = byAlias.get(lc(nameOfToken(sql, first)));
    if (!source) continue;
    // Source, [database,] schema, table; a shorter name is a column of an alias named like the source
    const length = source.databaseName === null ? 4 : 3;
    if (chain.length < length) continue;
    const last = chain[length - 1];
    // `source.schema.name(...)` is a call, never a table
    if (chain.length === length && tokens[i + length * 2 - 1]?.type === 'open_paren') continue;
    const written = chain.slice(0, length).map((t) => nameOfToken(sql, t) ?? '').join('.');
    if (!allowed.includes(source)) {
      problems.push({ code: 'unknown_table', ...positionAt(sql, first.start), table: written, reason: 'source_not_chosen' });
      i += length * 2 - 2;
      continue;
    }
    const [database, schema, table] = [...(length === 4 ? [] : [null]), ...chain.slice(1, length)].map((t) =>
      t ? foldForSource(nameOfToken(sql, t) ?? '', t.type === 'quoted_identifier', source.dbType) : source.databaseName,
    ) as [string | null, string, string];
    if ([database, schema, table].some((name) => name !== null && looksLikePath(name))) {
      problems.push({ code: 'unknown_table', ...positionAt(sql, first.start), table: written, reason: 'not_a_table' });
      i += length * 2 - 2;
      continue;
    }
    if (isSystemCatalog([schema, ...(length === 4 ? [database] : [])])) {
      problems.push({ code: 'unknown_table', ...positionAt(sql, first.start), table: written, reason: 'system_catalog' });
      i += length * 2 - 2;
      continue;
    }
    const fold = source.dbType === 'postgresql' || source.dbType === 'snowflake' ? (n: string | null) => n ?? '' : lc;
    const key = JSON.stringify([source.key, fold(database), fold(schema), fold(table)]);
    let input = inputs.get(key);
    if (!input) {
      input = { name: `${stem}_${inputs.size}`, sourceKey: source.key, database, schema, table };
      inputs.set(key, input);
    }
    const replacement = { start: first.start, end: last.end, name: input.name };
    replaced.push(replacement);
    const after = tokens[i + length * 2 - 1];
    places.push({
      replacement,
      input,
      relation: chain.length === length && after?.type !== 'dot' && relationStarts.has(first.start),
      // `AS name`, or a name that is no clause word, follows: the table has an alias
      aliased: isWord(after, 'AS') || after?.type === 'quoted_identifier' || (after?.type === 'word' && !isReservedName(after.value, dialect)),
      table: nameOfToken(sql, last) ?? '',
    });
    i += length * 2 - 2;
  }

  // A table read without an alias answers to its own name, as it does on its engine (`SELECT orders.id FROM shop.public.orders`):
  // the loaded table gets that name as its alias. Not where the query also writes the whole name in front of a column
  // (`shop.public.orders.id`), which then reads the loaded table by its own name, and not where two tables would share it.
  const bare = places.filter((p) => p.relation && !p.aliased);
  for (const place of bare) {
    const qualifies = places.some((p) => p.input === place.input && !p.relation);
    const shared = bare.filter((p) => lc(p.table) === lc(place.table)).length > 1;
    if (!qualifies && !shared && place.table) place.replacement.name = `${place.input.name} AS ${quoteName(place.table, dialect)}`;
  }

  // A function that reads a file, an address, another catalog or the settings of the engine, wherever it stands:
  // by its name without quotes and without what stands in front of it (`"getenv"(…)`, `main.read_text(…)`)
  problems.push(...deniedCrossSourceCalls(sql, tokens));

  let engineSql = sql;
  for (const r of [...replaced].reverse()) engineSql = engineSql.slice(0, r.start) + r.name + engineSql.slice(r.end);
  /** The place in the query as written of a place in the statement DuckDB runs. */
  const written = (at: { line: number; column: number }): { line: number; column: number } => {
    let offset = 0;
    for (let line = 1, i = 0; i < engineSql.length && line < at.line; i += 1) {
      if (engineSql[i] === '\n') {
        line += 1;
        offset = i + 1;
      }
    }
    offset += at.column - 1;
    let shift = 0;
    for (const r of replaced) {
      const start = r.start + shift;
      if (offset < start) break;
      if (offset < start + r.name.length) return positionAt(sql, r.start);
      shift += r.name.length - (r.end - r.start);
    }
    return positionAt(sql, offset - shift);
  };

  // The second reading, of the statement DuckDB runs: the tokens that stand where a relation stands
  let reading: TokenReading;
  try {
    reading = readRelationTokens(engineSql, statementTokens(engineSql, dialect));
  } catch {
    return refused(problems.length > 0 ? problems : [{ code: 'not_parsed', ...START }]);
  }
  const plain = withoutDoubledQuotes(withoutCommasAfterJoin(engineSql, reading), dialect);
  if (!plain) return refused([{ code: 'not_parsed', ...START }]);
  const parsed = parseSelect(plain.sql, dialect);
  if (!parsed.parsed) {
    // A table that was refused above stays in the text as written, and may be why it does not parse
    if (problems.length > 0) return refused(problems);
    const code = parsed.reason.startsWith('not_a_query') ? 'not_a_select' : parsed.reason.startsWith('multiple_statements') ? 'multiple_statements' : 'not_parsed';
    return refused([{ code, ...START }]);
  }
  restoreNames(parsed.root, plain.names);
  const names = namesOfText(engineSql, dialect);
  let references: TableReference[];
  try {
    references = tableReferences(parsed.root, names.canon);
  } catch {
    return refused([{ code: 'not_parsed', ...START }]);
  }

  const byName = new Map([...inputs.values()].map((input) => [input.name, input]));
  const locate = referenceLocator(engineSql, dialect);
  const read = new Map<string, CrossSourceInput>();
  for (const ref of references) {
    if (ref.cte || ref.allowedFunction) continue;
    const input = !ref.notATable && ref.names.length === 1 ? byName.get(lc(ref.names[0])) : undefined;
    if (input) {
      read.set(input.name, input);
      continue;
    }
    const isFile = ref.notATable || ref.names.some((name) => looksLikePath(name) || names.isLiteral(name));
    problems.push({
      code: 'unknown_table',
      ...written(locate(ref.names, !!ref.notATable)),
      table: ref.names.join('.'),
      reason: isFile ? 'not_a_table' : 'source_missing',
    });
  }

  // What stands where a column is read: a table name there is a whole row, and an alias of a table too
  const aliases = new Set<string>();
  let wholeRow = false;
  eachNode(parsed.root, (n) => {
    // Of a table or a subquery in FROM only: an alias of the select list is no row
    if (typeof n.as === 'string' && ('table' in n || n.expr?.ast)) aliases.add(lc(n.as));
  });
  eachNode(parsed.root, (n) => {
    if (n.type !== 'column_ref') return;
    const column = lc(ident(n.column));
    if (ident(n.table) === null && byName.has(column)) {
      problems.push({ code: 'unknown_table', ...START, table: byName.get(column)!.table, reason: 'table_as_column' });
    } else if (ident(n.table) === null && aliases.has(column)) {
      wholeRow = true;
    }
  });
  // Every relation passed the rules: both readings must have found the same ones
  if (problems.length === 0) {
    for (const names of relationsNotAgreed(references, reading)) {
      const input = names.length === 1 ? byName.get(lc(names[0])) : undefined;
      problems.push({ code: 'unknown_table', ...written(locate(names, false)), table: input ? input.table : names.join('.'), reason: 'not_read_for_certain' });
    }
  }
  if (problems.length > 0) {
    const sorted = [...problems].sort((a, b) => a.line - b.line || a.column - b.column);
    return { ok: false, problems: sorted, reads: [] };
  }

  // Which columns the query can read: every name it writes, unless it reads columns it does not name
  const engineTokens = tokenizeSqlSpans(engineSql, defaultLexicalRules(dialect)).filter((t) => t.type !== 'comment');
  const operand = (t: SqlTokenSpan | undefined) =>
    !!t && (t.type === 'number' || t.type === 'string' || t.type === 'quoted_identifier' || t.type === 'close_paren' || (t.type === 'word' && !STAR_BEFORE.has(t.value)));
  /** What a multiplication can have on its right: a value, a name, a bracket. */
  const operandStart = (t: SqlTokenSpan | undefined) =>
    !!t && (t.type === 'number' || t.type === 'string' || t.type === 'quoted_identifier' || t.type === 'open_paren' || (t.type === 'word' && !isReservedName(t.value, dialect)) || isWord(t, 'CASE') || isWord(t, 'CAST') || isWord(t, 'NULL'));
  let products = 0;
  let unnamed = engineTokens.some((t, i) => {
    const text = engineSql.slice(t.start, t.end);
    // Constructs that read columns the query does not name, or name them by their place
    if (t.type === 'word' && UNNAMED_COLUMN_WORDS.has(t.value)) return true;
    // `TABLE t` stands for `SELECT * FROM t`
    if (isWord(t, 'TABLE') && isNameToken(engineTokens[i + 1])) return true;
    // A column list on an alias renames by position in the whole table: `orders AS o(id, amount)`
    if (isNameToken(t) && byName.has(lc(nameOfToken(engineSql, t)))) {
      let j = i + 1;
      if (isWord(engineTokens[j], 'AS')) j += 1;
      if (isNameToken(engineTokens[j]) && engineTokens[j + 1]?.type === 'open_paren') return true;
    }
    if (text !== '*') return false;
    const [prev, next] = [engineTokens[i - 1], engineTokens[i + 1]];
    // COUNT(*) reads no column
    if (prev?.type === 'open_paren' && next?.type === 'close_paren' && engineTokens[i - 2]?.type === 'word' && engineTokens[i - 2].value === 'COUNT') return false;
    // `a * b` multiplies: a value on both sides. Anything else is every column (`DISTINCT ON (x) *`)
    if (operand(prev) && operandStart(next)) {
      products += 1;
      return false;
    }
    return true;
  });
  // The grammar is asked too. Where it reads the select list differently, nothing is left out:
  // a `*` it takes for every column, an alias with a column list, or another number of products than the tokens found
  if (!unnamed) {
    let parsedProducts = 0;
    eachNode(parsed.root, (n) => {
      if (n.type === 'binary_expr' && n.operator === '*') parsedProducts += 1;
      if (typeof n.as === 'string' && 'table' in n && n.as.includes('(')) unnamed = true;
      if (n.type === 'column_ref' && n.column === '*' && n.table) unnamed = true;
    });
    if (parsedProducts !== products) unnamed = true;
  }
  const columnNames =
    unnamed || wholeRow
      ? null
      : [...new Set(engineTokens.filter(isNameToken).map((t) => lc(nameOfToken(engineSql, t))))].filter((name) => !byName.has(name));

  // The columns read of one table for certain: `alias.column`, where the alias is used once in the whole
  // statement and stands for an input (or is the name of the input itself)
  const aliasUses = new Map<string, number>();
  const aliasInput = new Map<string, CrossSourceInput>([...byName]);
  eachNode(parsed.root, (n) => {
    for (const cte of Array.isArray(n.with) ? n.with : []) {
      const name = lc(ident(cte?.name));
      if (name) aliasUses.set(name, (aliasUses.get(name) ?? 0) + 2);
    }
    if (typeof n.as !== 'string') return;
    const alias = lc(n.as);
    aliasUses.set(alias, (aliasUses.get(alias) ?? 0) + 1);
    const input = 'table' in n && !n.db && !n.schema ? byName.get(lc(ident(n.table))) : undefined;
    if (input) aliasInput.set(alias, input);
  });
  const qualified = new Map<string, Set<string>>();
  eachNode(parsed.root, (n) => {
    if (n.type !== 'column_ref' || n.column === '*') return;
    const [table, column] = [lc(ident(n.table)), ident(n.column)];
    const input = table ? aliasInput.get(table) : undefined;
    if (!input || !column || column === '*' || (aliasUses.get(table) ?? 0) > 1 || (byName.has(table) && aliasUses.has(table))) return;
    qualified.set(input.name, (qualified.get(input.name) ?? new Set()).add(column));
  });

  const used = [...inputs.values()].filter((input) => read.has(input.name));
  return {
    ok: true,
    problems: [],
    reads: used.map(({ sourceKey, database, schema, table }) => ({ sourceKey, database, schema, table })),
    crossSource: {
      sql: engineSql,
      inputs: used,
      columnNames,
      ...(qualified.size > 0 ? { qualifiedColumns: Object.fromEntries([...qualified].map(([name, columns]) => [name, [...columns]])) } : {}),
    },
  };
}

/** Words of a query that reads columns it does not name: every column of its tables is read then. */
const UNNAMED_COLUMN_WORDS = new Set(['COLUMNS', 'NATURAL', 'EXCLUDE', 'PIVOT', 'UNPIVOT', 'PIVOT_WIDER', 'PIVOT_LONGER', 'POSITIONAL', 'SUMMARIZE', 'DESCRIBE']);

/** Words after which `*` is every column, never a multiplication. */
const STAR_BEFORE = new Set(['SELECT', 'DISTINCT', 'ALL', 'ON', 'BY', 'WHEN', 'THEN', 'ELSE', 'AND', 'OR', 'NOT', 'RETURNING']);

/**
 * The plan of a stored query over several sources, decided again on every
 * read: null when it no longer passes the rules. The length limit is not
 * applied: a stored query was held to it when it was written.
 */
export function crossSourcePlanOf(sql: string, sources: readonly CrossSourceRef[], sourceKeys: readonly string[]): CrossSourcePlan | null {
  const analysis = analyzeDatasetQuery(sql, 'duckdb', { maxQueryLength: Number.MAX_SAFE_INTEGER, sources, sourceKeys, crossSource: true });
  return analysis.ok ? (analysis.crossSource ?? null) : null;
}

/**
 * The plan with each loaded table under `prefix` + its name. The names of a
 * plan are words the query as written does not hold (`analyzeCrossSource`
 * picks the stem so), so every place one stands is a table of the plan.
 */
export function prefixedCrossSourcePlan(plan: CrossSourcePlan, prefix: string): CrossSourcePlan {
  if (!prefix || plan.inputs.length === 0) return plan;
  const names = plan.inputs.map((input) => input.name).sort((a, b) => b.length - a.length);
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(?<![A-Za-z0-9_$])(${escaped.join('|')})(?![A-Za-z0-9_$])`, 'g');
  return {
    sql: plan.sql.replace(pattern, (name) => prefix + name),
    inputs: plan.inputs.map((input) => ({ ...input, name: prefix + input.name })),
    columnNames: plan.columnNames,
    ...(plan.qualifiedColumns ? { qualifiedColumns: Object.fromEntries(Object.entries(plan.qualifiedColumns).map(([name, columns]) => [prefix + name, columns])) } : {}),
  };
}

// ─── The relation in generated SQL ───────────────────────────────────────────

/** A dataset that SQL cannot name: its `source` is no table and no query, or its query cannot be read. */
export class DatasetRelationError extends Error {
  constructor(readonly code: 'no_source' | 'not_parsed' | 'multiple_statements') {
    super(`dataset relation: ${code}`);
    this.name = 'DatasetRelationError';
  }
}

const QUOTES: Partial<Record<SqlDialect, [string, string]>> = { mysql: ['`', '`'], databricks: ['`', '`'], sqlserver: ['[', ']'] };

function quoteName(name: string, dialect: SqlDialect): string {
  const [open, close] = QUOTES[dialect] ?? ['"', '"'];
  return `${open}${name.split(close).join(close + close)}${close}`;
}

const words = (text: string): string[] => text.trim().split(/\s+/);

/**
 * Words PostgreSQL does not take as a bare table, alias or CTE name: its
 * reserved key words, those that may only name a function or a type included.
 */
const POSTGRES_RESERVED = words(`
  all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate collation column
  concurrently constraint create cross current_catalog current_date current_role current_schema current_time current_timestamp
  current_user default deferrable desc distinct do else end except false fetch for foreign freeze from full grant group
  having ilike in initially inner intersect into is isnull join lateral leading left like limit localtime localtimestamp natural
  not notnull null offset on only or order outer overlaps placing primary references returning right select session_user
  similar some symmetric system_user table tablesample then to trailing true union unique user using variadic verbose when
  where window with`);

/** What DuckDB reserves beyond PostgreSQL; PostgreSQL reads each of these bare as a name. */
const DUCKDB_RESERVED = words(`anti asof describe pivot pivot_longer pivot_wider positional qualify semi show summarize unpivot`);

/** Snowflake's reserved words. Only these are quoted there: a quoted alias no longer folds to upper case. */
const SNOWFLAKE_RESERVED = words(`
  account all alter and any as between by case cast check column connect connection constraint create cross current current_date
  current_time current_timestamp current_user database delete distinct drop else exists false following for from full grant group
  gscluster having ilike in increment inner insert intersect into is issue join lateral left like localtime localtimestamp minus
  natural not null of on or order organization qualify regexp revoke right rlike row rows sample schema select set some start
  table tablesample then to trigger true try_cast union unique update using values view when whenever where with`);

/** Further words reserved by MySQL, SQL Server or Databricks, where quoting a name never changes how it reads. */
const OTHER_RESERVED = words(`
  add alter backup begin between break browse bulk by cascade change character checkpoint close clustered commit condition
  continue convert count cube current cursor database databases deallocate declare delete deny div double drop dual each exec
  execute exists exit explain external file float function goto holdlock identity if index insert int integer interval key keys
  kill lead lineno load lock long loop match merge minus mod national nocheck nonclustered numeric of off open option out over
  partition percent plan precision print proc procedure public range rank read reads real recursive regexp release rename
  repeat replace restore restrict return revert revoke rlike row row_number rowcount rows rule save schema schemas set
  shutdown smallint ssl statistics table top tran transaction trigger truncate update use values varchar view while write
  xor`);

const RESERVED_ALIASES: Record<SqlDialect, ReadonlySet<string>> = {
  postgresql: new Set(POSTGRES_RESERVED),
  duckdb: new Set([...POSTGRES_RESERVED, ...DUCKDB_RESERVED]),
  snowflake: new Set(SNOWFLAKE_RESERVED),
  mysql: new Set([...POSTGRES_RESERVED, ...DUCKDB_RESERVED, ...SNOWFLAKE_RESERVED, ...OTHER_RESERVED]),
  sqlserver: new Set([...POSTGRES_RESERVED, ...DUCKDB_RESERVED, ...SNOWFLAKE_RESERVED, ...OTHER_RESERVED]),
  databricks: new Set([...POSTGRES_RESERVED, ...DUCKDB_RESERVED, ...SNOWFLAKE_RESERVED, ...OTHER_RESERVED]),
};

/**
 * An alias or CTE name. A plain identifier is written without quotes, so that
 * it folds like the model's own references (Snowflake folds to upper case);
 * any other name is quoted, and so is a reserved word of the dialect (`order`,
 * `group`, `user`), which SQL cannot read bare. A quoted name is written as
 * the dataset is named, so on Snowflake and PostgreSQL a reference to it is
 * quoted the same way.
 */
export function relationAlias(alias: string, dialect: SqlDialect): string {
  const plain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(alias) && !RESERVED_ALIASES[dialect]?.has(alias.toLowerCase());
  return plain ? alias : quoteName(alias, dialect);
}

/** Whether a reserved word of the dialect: a name that is one is only read in quotes. */
export function isReservedName(name: string, dialect: SqlDialect): boolean {
  return !!RESERVED_ALIASES[dialect]?.has(name.toLowerCase());
}

/**
 * The query of a query dataset as it stands inside brackets: without its
 * trailing semicolon (removed by token, not by text), comments kept.
 */
export function datasetQueryBody(sql: string, dialect: SqlDialect): string {
  let tokens: SqlTokenSpan[];
  try {
    tokens = tokenizeSqlSpans(sql, defaultLexicalRules(dialect));
  } catch {
    throw new DatasetRelationError('not_parsed');
  }
  let last = tokens.length - 1;
  while (last >= 0 && (tokens[last].type === 'comment' || tokens[last].type === 'semicolon')) last -= 1;
  if (last < 0) throw new DatasetRelationError('not_parsed');
  if (tokens.slice(0, last).some((t) => t.type === 'semicolon')) throw new DatasetRelationError('multiple_statements');
  let body = sql;
  for (const t of tokens.slice(last + 1).reverse()) {
    if (t.type === 'semicolon') body = body.slice(0, t.start) + body.slice(t.end);
  }
  return body.trim();
}

/**
 * The text two dataset queries are compared by (section 8.3): without
 * comments and trailing semicolons, with one space between tokens. String
 * literals, names and letter case stay as written. A text no tokenizer reads
 * is compared with its white space folded only.
 */
export function normalizedDatasetQuery(sql: string, dialect: SqlDialect = 'postgresql'): string {
  let tokens: SqlTokenSpan[];
  try {
    tokens = tokenizeSqlSpans(sql, defaultLexicalRules(dialect));
  } catch {
    return sql.trim().split(/\s+/).join(' ');
  }
  let last = tokens.length - 1;
  while (last >= 0 && (tokens[last].type === 'comment' || tokens[last].type === 'semicolon')) last -= 1;
  return tokens
    .slice(0, last + 1)
    .filter((t) => t.type !== 'comment')
    .map((t) => sql.slice(t.start, t.end))
    .join(' ');
}

/** The table of a table dataset, quoted as the profile and the proofs write it. */
function tableReference(table: { database: string | null; schema: string; table: string }, dialect: SqlDialect): string {
  const q = (name: string) => quoteName(name, dialect);
  // Data lake files are registered as views with simple names
  if (dialect === 'duckdb') return q(table.table);
  if ((dialect === 'snowflake' || dialect === 'databricks') && table.database) return `${q(table.database)}.${q(table.schema)}.${q(table.table)}`;
  return `${q(table.schema)}.${q(table.table)}`;
}

/**
 * What stands after FROM for a dataset, with its alias: the quoted table of a
 * table dataset, or the query of a query dataset in brackets. Line breaks
 * surround the query so that a comment at its end cannot swallow the bracket.
 * The only way SQL over a dataset is written. It does not check the query:
 * `checkDatasetQuery` does, and the driver's validator is the final gate.
 */
export function datasetRelationSql(dataset: unknown, dialect: SqlDialect, alias: string, sources: readonly SourceRef[] = []): string {
  return `${datasetRelationRef(dataset, dialect, sources)} AS ${relationAlias(alias, dialect)}`;
}

/**
 * `datasetRelationSql` without the alias, for a statement that writes its own
 * (a metric names a dataset the way its formula does): the quoted table, or
 * the query in brackets on lines of its own.
 */
export function datasetRelationRef(dataset: unknown, dialect: SqlDialect, sources: readonly SourceRef[] = []): string {
  const parsed = parseDatasetSource(dataset, sources);
  if (parsed.kind === 'none') throw new DatasetRelationError('no_source');
  if (parsed.kind === 'table') return tableReference(parsed, dialect);
  return `(\n${queryBodyOf(parsed, dialect, sources)}\n)`;
}

/**
 * The query of a query dataset as a statement holds it. Over several sources
 * (#676) that is the statement DuckDB runs, in which each table is the name of
 * a loaded input: the text as written names tables no engine has.
 */
function queryBodyOf(parsed: { sql: string; sourceKeys: string[]; engine: 'connection' | 'duckdb' }, dialect: SqlDialect, sources: readonly SourceRef[]): string {
  if (parsed.engine !== 'duckdb') return datasetQueryBody(parsed.sql, dialect);
  const plan = crossSourcePlanOf(parsed.sql, sources, parsed.sourceKeys);
  if (!plan) throw new DatasetRelationError('not_parsed');
  return datasetQueryBody(plan.sql, 'duckdb');
}

/**
 * A query dataset as a CTE in front of a statement that names the dataset
 * (Data Agent answers and verified queries): `<name> AS (<query>)`, to be
 * joined after `WITH`. Null for a table dataset: it needs none.
 */
export function datasetCteSql(dataset: unknown, dialect: SqlDialect, name: string, sources: readonly SourceRef[] = []): string | null {
  const parsed = parseDatasetSource(dataset, sources);
  if (parsed.kind === 'none') throw new DatasetRelationError('no_source');
  if (parsed.kind === 'table') return null;
  return `${relationAlias(name, dialect)} AS (\n${queryBodyOf(parsed, dialect, sources)}\n)`;
}

// ─── Sensitive columns of a query (S4) ───────────────────────────────────────

/** Which result columns of a dataset query hold values of a sensitive column. */
export interface SensitiveColumns {
  /** The derivation of the columns is not certain and the query names a sensitive column: every column is sensitive. */
  all: boolean;
  /** Names of the sensitive result columns, lower case. */
  names: string[];
  /** Their places in the select list, from 0; null when a `*` makes the places unknown. */
  indexes: number[] | null;
}

const EVERY_COLUMN: SensitiveColumns = { all: true, names: [], indexes: null };

/**
 * The result columns of a dataset query that are derived from a column whose
 * name matches a deny pattern (`dataAgent.valueIndex.denyPatterns`), or from a
 * whole row. `SELECT ssn AS a` and `ssn || ''` hid nothing while only the name
 * of the result column was tested: the values came back in clear, and the
 * field `a` entered the value index and the prompts.
 *
 * Fail-safe. The derivation is read per column only for one SELECT over
 * tables: no CTE, no subquery, no set operation, no `*` beside a column that
 * has no name. Anywhere else, or when the tokens name a sensitive column that
 * the grammar does not show, every column is sensitive as soon as the query
 * names one. A query that is not read is sensitive as a whole. Pure; one
 * function for the test of a query, the value index and the profile.
 */
export function sensitiveColumnsOfQuery(sql: string, dialect: SqlDialect, deny: DenyMatcher): SensitiveColumns {
  return readSensitiveColumns(sql, dialect, deny) ?? EVERY_COLUMN;
}

/** The dialects in which a name in double quotes is always an identifier, never a text. */
const DOUBLE_QUOTES_ARE_NAMES: ReadonlySet<SqlDialect> = new Set<SqlDialect>(['postgresql', 'snowflake', 'duckdb']);

/**
 * Makes a column reference of each name in double quotes that the grammar took
 * for a text (mutates the tree): the Snowflake grammar does so with every
 * quoted name that has no table in front (#738). A text in single quotes is
 * another node and stays. Not touched: the parts of a column reference, the
 * names of CTEs and functions, and `"*"`, which is not a star. Returns whether
 * each one is a quoted name of the text too; if not, the readings differ.
 */
function readQuotedNamesAsColumns(root: any, sql: string, tokens: readonly SqlTokenSpan[]): boolean {
  const written = new Map<string, number>();
  for (const t of tokens) {
    const name = t.type === 'quoted_identifier' ? nameOfToken(sql, t) : null;
    if (name !== null) written.set(name, (written.get(name) ?? 0) + 1);
  }
  let agreed = true;
  const seen = new Set<object>();
  const visit = (node: any): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (node.type === 'column_ref') return;
    if (node.type === 'double_quote_string' && typeof node.value === 'string' && node.value !== '*') {
      const left = (written.get(node.value) ?? 0) - 1;
      written.set(node.value, left);
      if (left < 0) agreed = false;
      Object.assign(node, { type: 'column_ref', table: null, column: node.value });
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'name' && key !== 'tableList' && key !== 'columnList' && key !== 'loc') visit(value);
    }
  };
  visit(root);
  return agreed;
}

/** `sensitiveColumnsOfQuery`; null when the statement is not read in this dialect. */
function readSensitiveColumns(sql: string, dialect: SqlDialect, deny: DenyMatcher): SensitiveColumns | null {
  const matches = deny.name;
  let mentions: number;
  let root: any;
  try {
    const tokens = statementTokens(sql, dialect);
    mentions = tokens.filter((t) => (t.type === 'word' || t.type === 'quoted_identifier') && matches(nameOfToken(sql, t))).length;
    const plain = withoutDoubledQuotes(withoutCommasAfterJoin(sql, readRelationTokens(sql, tokens)), dialect);
    const parsed = plain ? parseSelect(plain.sql, dialect) : null;
    if (!plain || !parsed?.parsed) return null;
    restoreNames(parsed.root, plain.names);
    root = parsed.root;
    if (DOUBLE_QUOTES_ARE_NAMES.has(dialect) && !readQuotedNamesAsColumns(root, sql, tokens)) return EVERY_COLUMN;
  } catch {
    return null;
  }

  // `WITH x AS (<select>) SELECT * FROM x`: the result is the result of `x`, column for column
  const only = Array.isArray(root.with) && root.with.length === 1 ? root.with[0] : null;
  const outerFrom: any[] = Array.isArray(root.from) ? root.from : [];
  const outerColumns: any[] = Array.isArray(root.columns) ? root.columns : [];
  const lone = outerColumns.length === 1 ? (outerColumns[0]?.expr ?? outerColumns[0]) : null;
  if (
    only &&
    !only.recursive &&
    !only.columns &&
    root.type === 'select' &&
    !root._next &&
    !root.set_op &&
    !root.distinct?.type &&
    outerFrom.length === 1 &&
    !outerFrom[0].expr &&
    !ident(outerFrom[0].db) &&
    lc(ident(outerFrom[0].table)) === lc(ident(only.name?.value ?? only.name)) &&
    lone?.type === 'column_ref' &&
    !ident(lone.table) &&
    (lone.column === '*' || ident(lone.column) === '*')
  ) {
    const inner = subqueryAst(only.stmt) ?? only.stmt?.ast ?? null;
    if (inner?.type === 'select') root = inner;
  }

  const from: any[] = Array.isArray(root.from) ? root.from : [];
  let selects = 0;
  eachNode(root, (n) => {
    if (n.type === 'select') selects += 1;
  });
  const items: any[] = Array.isArray(root.columns) ? root.columns : [];
  // A PIVOT or UNPIVOT (`operator`) makes result columns that no item of the select list derives
  const simple =
    root.type === 'select' && selects === 1 && !root.with && !root._next && !root.set_op && Array.isArray(root.columns) && from.length > 0 && from.every((f) => f && typeof f === 'object' && !f.expr && !f.operator && ident(f.table));

  // The names a whole row is read by: the alias of a table, or its name
  const rowNames = new Set<string>();
  eachNode(root, (n) => {
    if ('table' in n && 'db' in n && n.type !== 'column_ref') for (const name of [typeof n.as === 'string' ? n.as : null, ident(n.table)]) if (name) rowNames.add(lc(name));
  });
  const isStar = (n: any) => n?.type === 'column_ref' && (n.column === '*' || ident(n.column) === '*');
  const wholeRow = (n: any, top: boolean) => n?.type === 'column_ref' && ((isStar(n) && !top) || (!ident(n.table) && rowNames.has(lc(ident(n.column)))));

  if (!simple) {
    let row = false;
    eachNode(root, (n) => {
      if (n.type === 'column_ref' && !isStar(n) && wholeRow(n, false)) row = true;
    });
    return mentions > 0 || row ? EVERY_COLUMN : { all: false, names: [], indexes: null };
  }

  // Every sensitive name the grammar shows: columns, result names, tables and their aliases
  let shown = 0;
  eachNode(root, (n) => {
    if (n.type === 'column_ref' && !isStar(n) && matches(ident(n.column))) shown += 1;
    if (n.type === 'column_ref' && matches(ident(n.table))) shown += 1;
  });
  for (const f of from) shown += [ident(f.table), ...String(ident(f.db) ?? '').split(/\s*\.\s*/), typeof f.as === 'string' ? f.as : null].filter(matches).length; // db: `catalog.schema` of the grammar, names only
  for (const item of items) if (typeof item?.as === 'string' && matches(item.as)) shown += 1;
  if (shown !== mentions) return EVERY_COLUMN;

  const nameOf = (item: any): string | null => {
    const expr = item?.expr ?? item;
    return typeof item?.as === 'string' && item.as !== '' ? item.as : expr?.type === 'column_ref' ? ident(expr.column) : null;
  };
  const names = new Set<string>();
  const found = new Set<number>();
  let star = false;
  let unnamed = false;
  // Again while a column is found: Snowflake and DuckDB let an item read the result name of another (`ssn AS a, a AS b`)
  for (let before = -1; before !== found.size; ) {
    before = found.size;
    items.forEach((item, i) => {
      const expr = item?.expr ?? item;
      if (item === '*' || isStar(expr)) {
        star = true;
        return;
      }
      if (found.has(i)) return;
      let sensitive = false;
      eachNode(expr, (n) => {
        if (n.type !== 'column_ref') return;
        if ((!isStar(n) && matches(ident(n.column))) || wholeRow(n, false) || (!ident(n.table) && names.has(lc(ident(n.column))))) sensitive = true;
      });
      if (!sensitive) return;
      found.add(i);
      const name = nameOf(item);
      if (name) names.add(lc(name));
      else unnamed = true;
    });
  }
  // Behind a `*` the place of a column is not known, and one without a name cannot be found again
  if (star && unnamed) return EVERY_COLUMN;
  return { all: false, names: [...names], indexes: star ? null : [...found].sort((a, b) => a - b) };
}

/** Whether a result column is sensitive: by `sensitiveColumnsOfQuery`, or by its own name. */
export function isSensitiveResultColumn(sensitive: SensitiveColumns, name: string, index: number | null, deny: DenyMatcher): boolean {
  return (
    sensitive.all ||
    deny.name(name) ||
    sensitive.names.includes(name.trim().toLowerCase()) ||
    (index !== null && (sensitive.indexes?.includes(index) ?? false))
  );
}

/**
 * The sensitive result columns of a stored query dataset, for a reader that
 * names fields: the value index and the profile. Computed from the stored
 * query each time, nothing is stored. Without a dialect the query is read in
 * each dialect a dataset query runs in, and a column any reading finds
 * sensitive is sensitive; a query no reading reads is sensitive as a whole.
 * Returns whether a field that reads `column` (a result column, or an
 * expression over result columns) is sensitive.
 */
export function sensitiveFieldsOfQueryDataset(
  dataset: unknown,
  deny: DenyMatcher,
  dialect?: SqlDialect | null,
): ((column: string) => boolean) & { queryNotRead: boolean } {
  const sql = typeof (dataset as { source?: unknown } | null)?.source === 'string' ? ((dataset as { source: string }).source as string) : '';
  const dialects: SqlDialect[] = dialect ? [dialect] : ['postgresql', 'snowflake', 'duckdb'];
  const readings = dialects.map((d) => readSensitiveColumns(sql, d, deny)).filter((r): r is SensitiveColumns => r !== null);
  const all = readings.length === 0 || readings.some((r) => r.all);
  const names = new Set(readings.flatMap((r) => r.names));
  const sensitive = (column: string): boolean => {
    // A result column by its name as it is, or the names an expression over result columns holds
    if (all || names.has(column.trim().toLowerCase())) return true;
    return namesInExpression(column).some((n) => names.has(n.toLowerCase()) || deny.name(n));
  };
  // No reading reads the query: the rules refuse it too, so no reader sends it (their reason is the one to show)
  return Object.assign(sensitive, { queryNotRead: readings.length === 0 });
}
