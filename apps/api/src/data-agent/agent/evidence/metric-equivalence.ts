import { STANDARD_RULES, SqlToken, SqlTokenSpan, tokenizeSqlSpans } from '../../../connections/drivers/read-only-sql';
import { AGGREGATE_FUNCTIONS } from '../../../semantic-models/agent/metrics/metric-expression';
import { portableMetricExpression } from '../../../semantic-models/agent/metrics/portable-expression';

/**
 * One spelling for the metric formulas that mean the same (#564), applied to
 * the definition and to the SQL that ran before they are compared:
 * - `AGG(x) FILTER (WHERE c)` is `AGG(CASE WHEN c THEN x END)` (#563);
 * - `IFF(c, x, y)` (also IIF, IF) is `CASE WHEN c THEN x ELSE y END`;
 * - an aggregate skips NULL, so `ELSE NULL` in its CASE is dropped;
 * - `ELSE 0` is dropped for SUM only: it changes AVG, MIN, MAX and COUNT;
 * - `COALESCE(SUM(...), 0)` (also IFNULL, NVL) is `SUM(...)`, and the same for COUNT.
 * Parentheses around a whole condition or argument are dropped too. Pure; for
 * comparison only: the text it returns is never run, shown or logged.
 */
export function canonicalMetricSql(sql: string): string {
  try {
    const tokens = tokenize(withoutFilterClauses(sql));
    return rewrite(tokens).map((t) => t.value).join(' ');
  } catch {
    return sql;
  }
}

const RULES = { ...STANDARD_RULES, dollarQuotes: true, backtickIdentifiers: true };
const CONDITIONALS = new Set(['IFF', 'IIF', 'IF']);
const NULL_DEFAULTS = new Set(['COALESCE', 'IFNULL', 'NVL']);

const tokenize = (sql: string): SqlTokenSpan[] => tokenizeSqlSpans(sql, RULES).filter((t) => t.type !== 'comment');
const word = (value: string): SqlToken => ({ type: 'word', value });
const isWord = (t: SqlToken | undefined, value: string) => t?.type === 'word' && t.value === value;
const isAggregateName = (t: SqlToken) => t.type === 'word' && AGGREGATE_FUNCTIONS.has(t.value.toLowerCase());

/** Index of the parenthesis that closes the one at `open`, or -1. */
function closingParen(tokens: SqlToken[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].type === 'open_paren') depth++;
    else if (tokens[i].type === 'close_paren' && --depth === 0) return i;
  }
  return -1;
}

/** Every `AGG(...) FILTER (WHERE ...)` of a statement in its portable form. */
function withoutFilterClauses(sql: string): string {
  if (!/\bfilter\b/i.test(sql)) return sql;
  const tokens = tokenize(sql);
  let out = '';
  let at = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (!isAggregateName(tokens[i]) || tokens[i + 1]?.type !== 'open_paren') continue;
    const close = closingParen(tokens, i + 1);
    if (close < 0 || !isWord(tokens[close + 1], 'FILTER') || tokens[close + 2]?.type !== 'open_paren') continue;
    const end = closingParen(tokens, close + 2);
    if (end < 0) continue;
    out += sql.slice(at, tokens[i].start) + portableMetricExpression(sql.slice(tokens[i].start, tokens[end].end));
    at = tokens[end].end;
    i = end;
  }
  return out + sql.slice(at);
}

/** Splits on the commas outside any parenthesis. */
function splitArguments(tokens: SqlToken[]): SqlToken[][] {
  const args: SqlToken[][] = [[]];
  let depth = 0;
  for (const t of tokens) {
    if (t.type === 'open_paren') depth++;
    else if (t.type === 'close_paren') depth--;
    if (t.type === 'comma' && depth === 0) args.push([]);
    else args[args.length - 1].push(t);
  }
  return args;
}

function withoutOuterParens(tokens: SqlToken[]): SqlToken[] {
  let t = tokens;
  while (t[0]?.type === 'open_paren' && closingParen(t, 0) === t.length - 1) t = t.slice(1, -1);
  return t;
}

const isZero = (t: SqlToken[]) => t.length === 1 && t[0].type === 'number' && Number(t[0].value) === 0;

/** The CASE an aggregate computes over, without an ELSE that cannot change it. */
function tidyCase(aggregate: string, tokens: SqlToken[]): SqlToken[] {
  if (!isWord(tokens[0], 'CASE')) return tokens;
  const parts: Array<{ keyword: SqlToken; body: SqlToken[] }> = [];
  let cases = 0;
  let parens = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'open_paren') parens++;
    else if (t.type === 'close_paren') parens--;
    const opens = isWord(t, 'CASE');
    if (opens) cases++;
    if (cases === 1 && parens === 0 && t.type === 'word' && ['CASE', 'WHEN', 'THEN', 'ELSE', 'END'].includes(t.value)) {
      // Something after END: the argument is more than the CASE
      if (t.value === 'END' && i !== tokens.length - 1) return tokens;
      parts.push({ keyword: t, body: [] });
    } else if (parts.length > 0) {
      parts[parts.length - 1].body.push(t);
    }
    if (isWord(t, 'END')) cases--;
  }
  return parts.flatMap(({ keyword, body }) => {
    const b = withoutOuterParens(body);
    if (keyword.value === 'ELSE' && ((b.length === 1 && isWord(b[0], 'NULL')) || (aggregate === 'SUM' && isZero(b)))) return [];
    return [keyword, ...b];
  });
}

function rewriteCall(name: string, args: SqlToken[][]): SqlToken[] {
  if (CONDITIONALS.has(name) && args.length === 3) {
    return [word('CASE'), word('WHEN'), ...args[0], word('THEN'), ...args[1], word('ELSE'), ...args[2], word('END')];
  }
  if (NULL_DEFAULTS.has(name) && args.length === 2 && isZero(args[1])) {
    const inner = withoutOuterParens(args[0]);
    if ((isWord(inner[0], 'SUM') || isWord(inner[0], 'COUNT')) && inner[1]?.type === 'open_paren' && closingParen(inner, 1) === inner.length - 1) {
      return inner;
    }
  }
  let finalArgs = args;
  if (AGGREGATE_FUNCTIONS.has(name.toLowerCase()) && args.length === 1) {
    const distinct = isWord(args[0][0], 'DISTINCT') ? args[0].slice(0, 1) : [];
    finalArgs = [[...distinct, ...tidyCase(name, withoutOuterParens(args[0].slice(distinct.length)))]];
  }
  const inner = finalArgs.flatMap((a, i): SqlToken[] => (i === 0 ? a : [{ type: 'comma', value: ',' }, ...a]));
  return [word(name), { type: 'open_paren', value: '(' }, ...inner, { type: 'close_paren', value: ')' }];
}

function rewrite(tokens: SqlToken[]): SqlToken[] {
  const out: SqlToken[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const known = t.type === 'word' && (CONDITIONALS.has(t.value) || NULL_DEFAULTS.has(t.value) || isAggregateName(t));
    const close = known && tokens[i + 1]?.type === 'open_paren' ? closingParen(tokens, i + 1) : -1;
    if (close < 0) {
      out.push(t);
      continue;
    }
    out.push(...rewriteCall(t.value, splitArguments(tokens.slice(i + 2, close)).map(rewrite)));
    i = close;
  }
  return out;
}
