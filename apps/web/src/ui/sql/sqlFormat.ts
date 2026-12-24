/**
 * "Format" of the query editor: one clause per line, the select list and the
 * join conditions indented. Only white space between tokens changes: no
 * letter case, no name, no string and no comment is touched, so the query
 * means what it meant. Nothing inside a string, a comment or a quoted name
 * changes, a line comment keeps the line break that ends it, and two strings
 * next to each other stay apart or together as they were. A text with a token
 * the engines read differently (`doubtful`) is returned as it is.
 */
import { sqlTokens, type SqlToken } from './sqlTokens';

const CLAUSES = new Set(['select', 'from', 'where', 'group', 'order', 'having', 'limit', 'offset', 'fetch', 'union', 'intersect', 'except', 'window', 'qualify']);
const JOIN_WORDS = new Set(['join', 'left', 'right', 'full', 'inner', 'cross', 'natural']);
const JOIN_PREFIX = new Set(['left', 'right', 'full', 'inner', 'cross', 'natural', 'outer']);
const INDENT = '  ';

export function formatSql(sql: string): string {
  const tokens = sqlTokens(sql.trim());
  if (tokens.some((t) => t.doubtful)) return sql;
  const solid = tokens.filter((t) => t.kind !== 'space');
  let out = '';
  let depth = 0;
  let clause = '';
  /** The next token starts a line, with this indent. */
  let breakWith: string | null = null;
  /** `SELECT` was just written: its list starts on the next line. */
  let afterSelect = false;

  const gapBefore = (t: SqlToken): string => {
    const at = tokens.indexOf(t);
    return at > 0 && tokens[at - 1].kind === 'space' ? tokens[at - 1].text : '';
  };
  const spaceBefore = (t: SqlToken): boolean => gapBefore(t) !== '';
  const isLineComment = (t: SqlToken): boolean => t.kind === 'comment' && !t.text.startsWith('/*');
  const newline = (indent: string) => {
    out = out.replace(/[ \t]+$/, '');
    if (out !== '') out += `\n${indent}`;
  };

  solid.forEach((t, i) => {
    const lower = t.kind === 'keyword' ? t.text.toLowerCase() : '';
    const prev = solid[i - 1];
    const next = solid[i + 1];
    const prevLower = prev?.kind === 'keyword' ? prev.text.toLowerCase() : '';
    const top = depth === 0;
    let placed = false;

    if (breakWith !== null) {
      newline(breakWith);
      breakWith = null;
      placed = true;
    }
    if (top && lower) {
      const isFunction = next?.text === '(' && (lower === 'left' || lower === 'right');
      const startsJoin = JOIN_WORDS.has(lower) && !isFunction && !JOIN_PREFIX.has(prevLower);
      const startsClause = CLAUSES.has(lower) && !(lower === 'select' && prevLower === 'distinct');
      if (startsClause || startsJoin) {
        if (!placed) newline('');
        placed = true;
        if (startsClause) clause = lower;
      } else if (lower === 'on' || ((lower === 'and' || lower === 'or') && (clause === 'where' || clause === 'having' || clause === 'from'))) {
        if (!placed) newline(INDENT);
        placed = true;
      } else if (afterSelect && lower !== 'distinct' && lower !== 'all') {
        if (!placed) newline(INDENT);
        placed = true;
      }
    } else if (top && afterSelect) {
      if (!placed) newline(INDENT);
      placed = true;
    }
    if (afterSelect && !(lower === 'distinct' || lower === 'all')) afterSelect = false;
    // Two strings with a line break between them are one value; on one line they are not
    if (!placed && t.kind === 'string' && prev?.kind === 'string' && gapBefore(t).includes('\n')) {
      newline(top && clause === 'select' ? INDENT : '');
      placed = true;
    }

    if (!placed && out !== '' && spaceBefore(t)) out += ' ';
    out += t.text;

    if (t.text === '(') depth += 1;
    else if (t.text === ')') depth = Math.max(0, depth - 1);
    else if (top && lower === 'select') afterSelect = true;
    else if (top && t.text === ',' && clause === 'select') breakWith = INDENT;
    // A line comment ends at the end of its line
    if (isLineComment(t)) breakWith = depth === 0 && clause === 'select' ? INDENT : '';
  });
  return out;
}
