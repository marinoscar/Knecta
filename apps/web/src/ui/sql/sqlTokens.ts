/**
 * A small SQL tokenizer for the query editor: enough to colour keywords,
 * strings, numbers and comments, and to lay a query out. It never decides
 * what a query may do: the API does.
 */
export type SqlTokenKind = 'keyword' | 'string' | 'comment' | 'number' | 'word' | 'space' | 'punct';

export interface SqlToken {
  kind: SqlTokenKind;
  from: number;
  to: number;
  text: string;
  /**
   * The engines do not agree where this token ends (a backslash before a
   * quote, a triple quote, a `#`), so a tool that moves white space must
   * leave the text alone.
   */
  doubtful?: true;
}

const KEYWORDS = new Set(
  `select from where group by order having limit offset fetch union intersect except all distinct as on using join left right
   full inner outer cross natural lateral with recursive and or not in is null like ilike between exists case when then else end
   asc desc nulls first last over partition window filter values true false cast interval any some qualify
   insert update delete merge into set create alter drop truncate grant revoke call execute copy table view index
   begin commit rollback for share lock`
    .split(/\s+/)
    .filter(Boolean),
);

export const isSqlKeyword = (word: string): boolean => KEYWORDS.has(word.toLowerCase());

const WORD_START = /[A-Za-z_]/;
const WORD_PART = /[A-Za-z0-9_$]/;
const DIGIT = /[0-9]/;
/** `$tag$` that opens a dollar-quoted string: a tag is a name, so `$1` is not one. */
const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

/** Every character of `sql` belongs to exactly one token, in order. */
export function sqlTokens(sql: string): SqlToken[] {
  const out: SqlToken[] = [];
  const push = (kind: SqlTokenKind, from: number, to: number, doubtful = false) =>
    out.push({ kind, from, to, text: sql.slice(from, to), ...(doubtful ? { doubtful: true as const } : {}) });
  /** The end of a quoted text that starts at `at`; with `backslash`, `\x` is one character of it. */
  const quoted = (at: number, backslash: boolean): { end: number; doubtful: boolean } => {
    const q = sql[at];
    // A triple quote opens a string that may hold single quotes (BigQuery, Databricks): not read here
    let doubtful = sql.startsWith(q.repeat(3), at) && sql[at + 3] !== undefined && sql[at + 3] !== q;
    let j = at + 1;
    while (j < sql.length) {
      if (backslash && sql[j] === '\\') j += 2;
      else if (sql[j] === q) {
        // Some engines read a backslash before a quote as an escape, others as a plain character
        if (!backslash && sql[j - 1] === '\\') doubtful = true;
        // A doubled quote is the quote itself
        if (sql[j + 1] === q) j += 2;
        else break;
      } else j += 1;
    }
    return { end: Math.min(sql.length, j + 1), doubtful };
  };
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const start = i;
    if (/\s/.test(c)) {
      while (i < sql.length && /\s/.test(sql[i])) i += 1;
      push('space', start, i);
    } else if ((c === '-' && sql[i + 1] === '-') || (c === '/' && sql[i + 1] === '/')) {
      // `//` starts a comment on Snowflake and Databricks; elsewhere the rest of the line is kept as it is all the same
      while (i < sql.length && sql[i] !== '\n') i += 1;
      push('comment', start, i);
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? sql.length : end + 2;
      push('comment', start, i);
    } else if ((c === 'E' || c === 'e') && sql[i + 1] === "'") {
      // E'it\'s': a string with backslash escapes
      i = quoted(i + 1, true).end;
      push('string', start, i);
    } else if (c === "'" || c === '"' || c === '`') {
      const { end, doubtful } = quoted(i, false);
      i = end;
      push(c === "'" ? 'string' : 'word', start, i, doubtful);
    } else if (c === '$' && DOLLAR_TAG.test(sql.slice(i, i + 130))) {
      // $$ ... $$ or $tag$ ... $tag$: nothing inside is special
      const tag = (DOLLAR_TAG.exec(sql.slice(i, i + 130)) as RegExpExecArray)[0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end < 0 ? sql.length : end + tag.length;
      push('string', start, i);
    } else if (DIGIT.test(c)) {
      while (i < sql.length && (DIGIT.test(sql[i]) || (sql[i] === '.' && DIGIT.test(sql[i + 1] ?? '')))) i += 1;
      push('number', start, i);
    } else if (WORD_START.test(c)) {
      while (i < sql.length && WORD_PART.test(sql[i])) i += 1;
      push(isSqlKeyword(sql.slice(start, i)) ? 'keyword' : 'word', start, i);
    } else {
      i += 1;
      // `#` starts a comment on MySQL and is an operator on PostgreSQL
      push('punct', start, i, c === '#');
    }
  }
  return out;
}

/** The word, quoted name or sign that starts at a place of the text; `line` and `column` count from 1. */
export function sqlTokenAt(sql: string, line: number, column: number): SqlToken | null {
  const lines = sql.split('\n');
  if (line < 1 || line > lines.length) return null;
  const offset = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + Math.max(0, column - 1);
  return sqlTokens(sql).find((t) => t.kind !== 'space' && t.from <= offset && offset < t.to) ?? null;
}
