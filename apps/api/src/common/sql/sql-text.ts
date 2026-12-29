/**
 * SQL as text, before any grammar reads it (#1346): the statements of a file,
 * the query inside a statement, its fingerprint, and the literals of a piece
 * of SQL. Pure: no I/O, no logging. No error thrown here holds SQL text.
 */
import { createHash } from 'crypto';
import {
  defaultLexicalRules,
  ruleVariants,
  STANDARD_RULES,
  tokenizeSqlSpans,
  type LexicalRules,
  type SqlTokenSpan,
} from '../../connections/drivers/read-only-sql';
import type { SqlDialect } from './sql-analysis';

export interface SqlComment {
  /** Without its comment marks. */
  text: string;
  /** Index of the statement it stands in or before; null after the last one. */
  statement: number | null;
}

export interface SplitSql {
  /** Each without the semicolon that ends it and the comments around it; those inside stay. */
  statements: string[];
  comments: SqlComment[];
  /** False when the text has no readable tokens (an open quote, a nested comment): it is then one statement. */
  readable: boolean;
}

/** The tokens under the default lexical rules of the dialect, else under the first reading that works; null when none does. */
function tokensOf(sql: string, dialect: SqlDialect): SqlTokenSpan[] | null {
  const readings: LexicalRules[] = [defaultLexicalRules(dialect), ...ruleVariants(sql, dialect)];
  for (const rules of readings) {
    try {
      return tokenizeSqlSpans(sql, rules);
    } catch {
      // the next reading
    }
  }
  return null;
}

/** The text of a comment, without `--`, `#`, `//` or the slash and star marks. */
const commentText = (raw: string): string =>
  (raw.startsWith('/*') ? raw.slice(2, -2).replace(/^[ \t]*\*+[ \t]?/gm, '') : raw.replace(/^(--+|#+|\/\/+)/, '')).trim();

/**
 * The statements of a text, split at the semicolons outside strings, quoted
 * names, comments and dollar quotes. A part that holds only comments is no
 * statement. One text whose strings could be read in two ways is split by the
 * default of its dialect; each statement is judged on its own when it is parsed.
 */
export function splitStatements(sql: string, dialect: SqlDialect): SplitSql {
  const tokens = tokensOf(sql, dialect);
  if (!tokens) return { statements: sql.trim() ? [sql.trim()] : [], comments: [], readable: false };
  const statements: string[] = [];
  const comments: Array<{ text: string; statement: number }> = [];
  let start = -1;
  let end = -1;
  const close = () => {
    if (start >= 0) statements.push(sql.slice(start, end));
    start = -1;
  };
  for (const token of tokens) {
    if (token.type === 'semicolon') close();
    else if (token.type === 'comment') {
      const text = commentText(token.value);
      if (text) comments.push({ text, statement: statements.length });
    } else {
      if (start < 0) start = token.start;
      end = token.end;
    }
  }
  close();
  return {
    statements,
    comments: comments.map((c) => ({ text: c.text, statement: c.statement < statements.length ? c.statement : null })),
    readable: true,
  };
}

const isWord = (t: SqlTokenSpan | undefined, ...words: string[]): boolean => t?.type === 'word' && words.includes(t.value);

/**
 * The query of a statement: the statement itself when it starts as one, the
 * query of `CREATE [OR REPLACE] … VIEW|TABLE … AS <query>` and of
 * `INSERT INTO … <query>`, else null. The query is a piece of the text from
 * its first word to the end of the statement, so nothing is rewritten; a tail
 * no grammar knows (`ON CONFLICT …`) makes the parse fail.
 */
export function queryOfStatement(sql: string, dialect: SqlDialect): string | null {
  const tokens = tokensOf(sql, dialect)?.filter((t) => t.type !== 'comment' && t.type !== 'semicolon');
  // Not readable: the parse says so
  if (!tokens) return sql;
  const startsQuery = (t: SqlTokenSpan | undefined) => t?.type === 'open_paren' || isWord(t, 'SELECT', 'WITH');
  if (tokens.length === 0) return null;
  // Without the semicolon at the end: PostgreSQL prints one after the query of a view
  if (startsQuery(tokens[0])) return writesAfterWith(tokens) ? null : sql.slice(tokens[0].start, tokens[tokens.length - 1].end);

  const creates = isWord(tokens[0], 'CREATE');
  if (!creates && !isWord(tokens[0], 'INSERT')) return null;
  // CREATE FUNCTION … AS and its like hold no query that is known to be one
  if (creates && !tokens.slice(1, 8).some((t) => isWord(t, 'VIEW', 'TABLE'))) return null;
  if (creates && tokens.slice(1, 8).some((t) => isWord(t, 'FUNCTION', 'PROCEDURE', 'TRIGGER', 'RULE'))) return null;

  let depth = 0;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'open_paren') depth++;
    else if (t.type === 'close_paren') depth--;
    if (depth !== 0) continue;
    const at = creates ? (isWord(t, 'AS') && startsQuery(tokens[i + 1]) ? i + 1 : -1) : isWord(t, 'SELECT', 'WITH') ? i : -1;
    if (at < 0) continue;
    return sql.slice(tokens[at].start, tokens[endOfQuery(tokens)].end);
  }
  return null;
}

/** `WITH a AS (…) DELETE …`. */
function writesAfterWith(tokens: SqlTokenSpan[]): boolean {
  if (!isWord(tokens[0], 'WITH')) return false;
  let depth = 0;
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i].type === 'open_paren') depth++;
    else if (tokens[i].type === 'close_paren') depth--;
    else if (depth === 0 && tokens[i - 1].type === 'close_paren') {
      if (isWord(tokens[i], 'SELECT')) return false;
      if (isWord(tokens[i], 'INSERT', 'UPDATE', 'DELETE', 'MERGE')) return true;
    }
  }
  return false;
}

/** The text with a space in place of each comment; as it is when its tokens cannot be read. */
export function withoutComments(sql: string, dialect: SqlDialect): string {
  const comments = tokensOf(sql, dialect)?.filter((t) => t.type === 'comment') ?? [];
  return comments.reduceRight((text, c) => `${text.slice(0, c.start)} ${text.slice(c.end)}`, sql);
}

/** The last token of the query of a CREATE: before `WITH [NO] DATA` and `WITH NO SCHEMA BINDING`, which follow it. */
function endOfQuery(tokens: SqlTokenSpan[]): number {
  const last = tokens.length - 1;
  if (isWord(tokens[last], 'DATA')) {
    if (isWord(tokens[last - 1], 'WITH')) return last - 2;
    if (isWord(tokens[last - 1], 'NO') && isWord(tokens[last - 2], 'WITH')) return last - 3;
  }
  if (isWord(tokens[last], 'BINDING') && isWord(tokens[last - 1], 'SCHEMA') && isWord(tokens[last - 2], 'NO') && isWord(tokens[last - 3], 'WITH')) return last - 4;
  return last;
}

/** Dialects where `"…"` is a string by default, not a name. */
export const DOUBLE_QUOTED_STRINGS: ReadonlySet<SqlDialect> = new Set<SqlDialect>(['mysql', 'databricks']);

/**
 * The names a statement writes as names, in lower case: its words and quoted
 * names. A text in quotes is none, so a label that stands only as one
 * (`AS 'Ana'`, or `AS "Ana"` where double quotes make a string) is not here.
 */
export function writtenNames(sql: string, dialect: SqlDialect): Set<string> {
  const names = new Set<string>();
  for (const t of tokensOf(sql, dialect) ?? []) {
    if (t.type === 'word') names.add(t.value.toLowerCase());
    else if (t.type === 'quoted_identifier' && !(DOUBLE_QUOTED_STRINGS.has(dialect) && t.value.startsWith('"'))) {
      const close = t.value.slice(-1);
      names.add(t.value.slice(1, -1).split(close + close).join(close).toLowerCase());
    }
  }
  return names;
}

/** After these a sign belongs to the number that follows it. */
const BEFORE_SIGN = ['SELECT', 'WHERE', 'AND', 'OR', 'NOT', 'ON', 'WHEN', 'THEN', 'ELSE', 'BETWEEN', 'IN', 'BY', 'LIMIT', 'OFFSET', 'HAVING', 'VALUES', 'LIKE'];

/**
 * SHA-256 of a statement with every literal replaced, comments dropped, and
 * case and whitespace normalised: two statements that differ only in values,
 * also in how many values an IN list has, have one fingerprint. Quoted names
 * keep their case. Null when the text has no readable tokens.
 */
export function sqlFingerprint(sql: string, dialect: SqlDialect): string | null {
  const tokens = tokensOf(sql, dialect)?.filter((t) => t.type !== 'comment' && t.type !== 'semicolon');
  if (!tokens) return null;
  const out: string[] = [];
  /** Per open bracket: whether it holds the values of an IN. */
  const lists: boolean[] = [];
  const strings = DOUBLE_QUOTED_STRINGS.has(dialect);
  tokens.forEach((t, i) => {
    const before = tokens[i - 1];
    if (t.type === 'open_paren') lists.push(isWord(before, 'IN'));
    else if (t.type === 'close_paren') lists.pop();
    const literal =
      t.type === 'string' ||
      t.type === 'number' ||
      (strings && t.type === 'quoted_identifier' && t.value.startsWith('"')) ||
      (isWord(t, 'TRUE', 'FALSE') && !isWord(before, 'IS') && !(isWord(before, 'NOT') && isWord(tokens[i - 2], 'IS')));
    if (!literal) {
      out.push(t.value);
      return;
    }
    if (t.type === 'number' && (out[out.length - 1] === '-' || out[out.length - 1] === '+')) {
      const owner = tokens[i - 2];
      if (!owner || owner.type === 'open_paren' || owner.type === 'comma' || owner.type === 'other' || isWord(owner, ...BEFORE_SIGN)) out.pop();
    }
    // `$1` of a prepared statement is a value too
    if (out[out.length - 1] === '$') out.pop();
    if (lists[lists.length - 1] && out[out.length - 1] === ',' && out[out.length - 2] === '?') {
      out.pop();
      return;
    }
    out.push('?');
  });
  return createHash('sha256').update(out.join(' ')).digest('hex');
}

/**
 * The string and number literals in a piece of standard SQL, raw; null when
 * its tokens cannot be read. The last check of an expression before it is
 * kept: what it holds is what its text says, not what a tree said.
 */
export function literalsIn(sql: string): string[] | null {
  try {
    return tokenizeSqlSpans(sql, STANDARD_RULES)
      .filter((t) => t.type === 'string' || t.type === 'number' || t.type === 'comment')
      .map((t) => t.value);
  } catch {
    return null;
  }
}

/**
 * Deepest nesting a statement may have. With each level the time of the
 * grammars can triple, most of all for a text they cannot read: at 8 levels
 * the slowest text found takes about 1.5 s, at 10 about 20 s.
 */
const MAX_DEPTH = { brackets: 60, expression: 8, casts: 3, scalarSubqueries: 3 } as const;

/**
 * Whether a statement nests so deep that a grammar could take seconds for it:
 * brackets and square brackets inside one another, those of an IN, EXISTS or
 * scalar subquery and everything inside it included, CASTs in CASTs, scalar
 * subqueries in scalar subqueries. A query of a FROM, a WITH or a set
 * operation and the brackets around joins add nothing. Such a
 * statement is not given to a grammar, because a parse cannot be interrupted.
 */
export function nestsTooDeep(sql: string, dialect: SqlDialect): boolean {
  const tokens = tokensOf(sql, dialect)?.filter((t) => t.type !== 'comment');
  if (!tokens) return false;
  /** `relation`: a bracket around a join of a FROM list. */
  const stack = [{ expression: 0, casts: 0, scalarSubqueries: 0, relation: false }];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const square = t.type === 'other' && t.value === '[';
    if (t.type === 'close_paren' || (t.type === 'other' && t.value === ']')) {
      if (stack.length === 1) return false;
      stack.pop();
    }
    if (t.type !== 'open_paren' && !square) continue;
    const top = stack[stack.length - 1];
    const before = tokens[i - 1];
    const query = isWord(tokens[i + 1], 'SELECT', 'WITH');
    const inFrom = !square && (isWord(before, 'FROM', 'JOIN', 'LATERAL') || (top.relation && before.type === 'open_paren'));
    // A query that is itself part of an expression (IN, EXISTS, a scalar one) is one level more of it: the depth
    // goes on inside it. A query of a FROM, a WITH or a set operation adds none, and starts nothing over
    const bodyOrOperand = isWord(before, 'AS', 'MATERIALIZED', 'UNION', 'ALL', 'DISTINCT', 'EXCEPT', 'INTERSECT');
    const added = inFrom || (query && bodyOrOperand) ? 0 : 1;
    const next = {
      expression: top.expression + added,
      casts: top.casts + (isWord(before, 'CAST', 'TRY_CAST', 'SAFE_CAST') ? 1 : 0),
      scalarSubqueries: top.scalarSubqueries + (query && !inFrom && !bodyOrOperand && !isWord(before, 'IN', 'EXISTS') ? 1 : 0),
      relation: inFrom && !query,
    };
    if (stack.length > MAX_DEPTH.brackets || next.expression > MAX_DEPTH.expression || next.casts > MAX_DEPTH.casts || next.scalarSubqueries > MAX_DEPTH.scalarSubqueries) return true;
    stack.push(next);
  }
  return false;
}
