/**
 * Literal filters of an empty result (DA3.2, #169). Pure; no I/O.
 *
 * When a filtered query returns no rows, the empty-result probe runs each
 * literal filter of the query alone to find a filter whose literal does not
 * match the stored form (`status = 'Shipped'` against `shipped`). This module
 * reads those filters out of the SQL, resolves their column to a dataset of
 * the context pack, writes the probe and evidence queries, matches a literal
 * against stored values, and checks that a repaired query changed only the
 * literals of the filters that matched nothing.
 *
 * The idea (run each literal filter alone, offer the stored values, send the
 * query back once) is ported from NVIDIA Auto Ontology,
 * `auto_ontology/retrieval/text_to_sql/react/empty_result.py`
 * (Apache-2.0, NVIDIA/auto-ontology commit 6fd52f0). The code here is
 * Knecta's own.
 *
 * The extractor is conservative. There is no SQL parser with an AST in the
 * API (the read-only validator only tokenizes), so it only recognises
 * `<qualified or bare column> (=|IN|LIKE|ILIKE|BETWEEN|>=|<=|>|<) <literal(s)>`
 * joined by top-level `AND` in the main statement's `WHERE` and `HAVING`.
 * Anything else (an `OR` group, a subquery, an expression, a negation, a
 * literal on the left) is skipped and counted in `unparsed`, never guessed.
 */
import { sourceNames } from '../../../semantic-models/sources/dataset-source';
import * as yaml from 'js-yaml';
import { normalizeValue } from '../../../ontologies/value-index/normalize';

// ─── Tokens ──────────────────────────────────────────────────────────────────

export type ProbeTokenType = 'word' | 'quoted' | 'string' | 'number' | 'op' | 'punct' | 'comment';

export interface ProbeToken {
  type: ProbeTokenType;
  /** The text exactly as written. */
  text: string;
  /** Upper-cased text for words; the text otherwise. */
  upper: string;
  start: number;
  end: number;
}

class FilterTokenizeError extends Error {}

const MULTI_CHAR_OPS = ['>=', '<=', '<>', '!=', '::', '||'];

/**
 * Tokens with their positions. Strings use doubled quotes as escapes;
 * double-quoted, backtick and bracket identifiers are `quoted`. Throws on an
 * unterminated literal or comment.
 */
export function tokenizeForProbe(sql: string): ProbeToken[] {
  const tokens: ProbeToken[] = [];
  const n = sql.length;
  let i = 0;
  const push = (type: ProbeTokenType, start: number, end: number) => {
    const text = sql.slice(start, end);
    tokens.push({ type, text, upper: type === 'word' ? text.toUpperCase() : text, start, end });
  };
  const readQuoted = (start: number, close: string): number => {
    let j = start + 1;
    while (j < n) {
      if (sql[j] === close) {
        if (sql[j + 1] === close) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    throw new FilterTokenizeError('unterminated literal');
  };

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '-' && next === '-') {
      let j = i;
      while (j < n && sql[j] !== '\n' && sql[j] !== '\r') j++;
      push('comment', i, j);
      i = j;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) throw new FilterTokenizeError('unterminated comment');
      push('comment', i, end + 2);
      i = end + 2;
      continue;
    }
    if (c === "'") {
      const end = readQuoted(i, "'");
      push('string', i, end);
      i = end;
      continue;
    }
    if (c === '"' || c === '`') {
      const end = readQuoted(i, c);
      push('quoted', i, end);
      i = end;
      continue;
    }
    if (c === '[') {
      const end = sql.indexOf(']', i + 1);
      if (end === -1) throw new FilterTokenizeError('unterminated identifier');
      push('quoted', i, end + 1);
      i = end + 1;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(next ?? ''))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(sql.slice(i))!;
      push('number', i, i + m[0].length);
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_\u0080-\uffff]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$\u0080-\uffff]/.test(sql[j])) j++;
      push('word', i, j);
      i = j;
      continue;
    }
    const two = sql.slice(i, i + 2);
    if (MULTI_CHAR_OPS.includes(two)) {
      push('op', i, i + 2);
      i += 2;
      continue;
    }
    if ('(),.;'.includes(c)) {
      push('punct', i, i + 1);
      i++;
      continue;
    }
    push('op', i, i + 1);
    i++;
  }
  return tokens;
}

/** The tokens that carry meaning: comments dropped, trailing semicolons dropped. */
export function meaningfulTokens(sql: string): ProbeToken[] {
  const tokens = tokenizeForProbe(sql).filter((t) => t.type !== 'comment');
  while (tokens.length > 0 && tokens[tokens.length - 1].text === ';') tokens.pop();
  return tokens;
}

// ─── Filters ─────────────────────────────────────────────────────────────────

export type FilterOperator = '=' | 'IN' | 'LIKE' | 'ILIKE' | 'BETWEEN' | '>=' | '<=' | '>' | '<';
export type LiteralKind = 'string' | 'number' | 'boolean' | 'date';

export interface FilterLiteral {
  /** The literal as written, prefix and cast included (`'Shipped'`, `DATE '2024-01-01'`, `-5`). */
  sql: string;
  kind: LiteralKind;
  /** The value without quotes (`Shipped`, `2024-01-01`, `-5`, `TRUE`). */
  value: string;
  /** Index of the token that holds the value in the query's meaningful tokens (comments and trailing `;` removed). */
  tokenIndex: number;
}

export interface TableReference {
  /** The table as written (`knecta_bench.orders`, `"Sales"."Orders"`). */
  sql: string;
  /** Name parts without quotes. */
  parts: string[];
  /** Alias without quotes, or null. */
  alias: string | null;
}

export interface LiteralFilter {
  /** The qualifier without quotes (alias or table), or null for a bare column. */
  qualifier: string | null;
  /** The column without quotes. */
  column: string;
  /** The column as written, without its qualifier (`status`, `"Status"`). */
  columnSql: string;
  operator: FilterOperator;
  literals: FilterLiteral[];
  clause: 'where' | 'having';
}

export interface FilterExtraction {
  /** The main statement has a WHERE or HAVING clause. */
  hasFilterClause: boolean;
  /** Literal filters, in SQL order, at most `maxFilters`. */
  filters: LiteralFilter[];
  /** Conditions that are not a literal filter (OR groups, subqueries, expressions), or a statement that could not be read. */
  unparsed: number;
  /** Literal filters past `maxFilters` (not probed). */
  overCap: number;
  /** Tables of the main statement's FROM and JOIN clauses (derived tables and CTE names included as written). */
  tables: TableReference[];
}

/** Default number of filters probed (`dataAgent.guards.emptyResultProbe.maxFilters`). */
export const DEFAULT_MAX_PROBE_FILTERS = 4;

const CLAUSE_END_WHERE = new Set(['GROUP', 'HAVING', 'ORDER', 'LIMIT', 'QUALIFY', 'WINDOW', 'OFFSET', 'FETCH']);
const CLAUSE_END_HAVING = new Set(['ORDER', 'LIMIT', 'QUALIFY', 'WINDOW', 'OFFSET', 'FETCH']);
const FROM_END = new Set(['WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'QUALIFY', 'WINDOW', 'OFFSET', 'FETCH', 'UNION', 'INTERSECT', 'EXCEPT']);
const NOT_AN_ALIAS = new Set([
  'ON', 'USING', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'NATURAL', 'LATERAL',
  'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'QUALIFY', 'WINDOW', 'OFFSET', 'FETCH', 'UNION',
  'INTERSECT', 'EXCEPT', 'AS', 'TABLESAMPLE', 'WITH',
]);
const TYPED_LITERAL_PREFIX = new Set(['DATE', 'TIMESTAMP', 'TIME']);
const COMPARISON_OPS = new Set(['=', '>=', '<=', '>', '<']);

export const unquote = (t: ProbeToken): string => (t.type === 'quoted' ? t.text.slice(1, -1).replace(/""/g, '"').replace(/``/g, '`') : t.text);
export const isName = (t: ProbeToken | undefined): boolean => !!t && (t.type === 'word' || t.type === 'quoted');

/** Depth of each token (parentheses), the depth before the token is read. */
export function depthsOf(tokens: ProbeToken[]): number[] {
  const depths: number[] = [];
  let depth = 0;
  for (const t of tokens) {
    if (t.text === ')') depth = Math.max(0, depth - 1);
    depths.push(depth);
    if (t.text === '(') depth++;
  }
  return depths;
}

/** Index of the parenthesis that closes the one at `open`, or -1. */
export function closingParen(tokens: ProbeToken[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].text === '(') depth++;
    else if (tokens[i].text === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Reads a literal at `i`; returns it and the index after it, or null. */
function readLiteral(tokens: ProbeToken[], i: number, sql: string): { literal: FilterLiteral; next: number } | null {
  const t = tokens[i];
  if (!t) return null;
  let start = i;
  let valueIndex = i;
  let kind: LiteralKind;
  let end = i + 1;
  if (t.type === 'string') {
    kind = 'string';
  } else if (t.type === 'number') {
    kind = 'number';
  } else if (t.text === '-' && tokens[i + 1]?.type === 'number') {
    kind = 'number';
    valueIndex = i + 1;
    end = i + 2;
  } else if (t.type === 'word' && (t.upper === 'TRUE' || t.upper === 'FALSE')) {
    kind = 'boolean';
  } else if (t.type === 'word' && TYPED_LITERAL_PREFIX.has(t.upper) && tokens[i + 1]?.type === 'string') {
    kind = 'date';
    valueIndex = i + 1;
    end = i + 2;
  } else {
    return null;
  }
  // Optional PostgreSQL cast: '2024-01-01'::date
  if (tokens[end]?.text === '::' && tokens[end + 1]?.type === 'word') {
    if (kind === 'string' && /^(DATE|TIMESTAMP|TIMESTAMPTZ|TIME)$/.test(tokens[end + 1].upper)) kind = 'date';
    end += 2;
  }
  const valueToken = tokens[valueIndex];
  const raw = valueToken.type === 'string' ? valueToken.text.slice(1, -1).replace(/''/g, "'") : valueToken.text;
  const value = tokens[start].text === '-' ? `-${raw}` : raw;
  return {
    literal: { sql: sql.slice(tokens[start].start, tokens[end - 1].end), kind, value, tokenIndex: valueIndex },
    next: end,
  };
}

/**
 * One condition (a conjunct of the clause, tokens `from`..`to` exclusive) as
 * a literal filter, or null when it is not one.
 */
function parseCondition(
  tokens: ProbeToken[],
  from: number,
  to: number,
  sql: string,
  clause: 'where' | 'having',
): LiteralFilter | null {
  let i = from;
  if (!isName(tokens[i])) return null;
  const names: ProbeToken[] = [tokens[i]];
  i++;
  while (i + 1 < to && tokens[i].text === '.' && isName(tokens[i + 1])) {
    names.push(tokens[i + 1]);
    i += 2;
  }
  if (names.length > 4) return null;
  const columnToken = names[names.length - 1];
  if (columnToken.type === 'word' && ['NOT', 'EXISTS', 'CASE', 'NULL', 'TRUE', 'FALSE'].includes(columnToken.upper) && names.length === 1) {
    return null;
  }
  const qualifier = names.length > 1 ? unquote(names[names.length - 2]) : null;
  const base = { qualifier, column: unquote(columnToken), columnSql: columnToken.text, clause };
  const op = tokens[i];
  if (!op || i >= to) return null;

  const done = (literals: FilterLiteral[], operator: FilterOperator, next: number): LiteralFilter | null =>
    next === to ? { ...base, operator, literals } : null;

  if (op.type === 'op' && COMPARISON_OPS.has(op.text)) {
    const lit = readLiteral(tokens, i + 1, sql);
    return lit ? done([lit.literal], op.text as FilterOperator, lit.next) : null;
  }
  if (op.type === 'word' && (op.upper === 'LIKE' || op.upper === 'ILIKE')) {
    const lit = readLiteral(tokens, i + 1, sql);
    if (!lit || lit.literal.kind !== 'string') return null;
    return done([lit.literal], op.upper as FilterOperator, lit.next);
  }
  if (op.type === 'word' && op.upper === 'BETWEEN') {
    const low = readLiteral(tokens, i + 1, sql);
    if (!low || tokens[low.next]?.upper !== 'AND') return null;
    const high = readLiteral(tokens, low.next + 1, sql);
    return high ? done([low.literal, high.literal], 'BETWEEN', high.next) : null;
  }
  if (op.type === 'word' && op.upper === 'IN' && tokens[i + 1]?.text === '(') {
    const close = closingParen(tokens, i + 1);
    if (close < 0 || close >= to) return null;
    const literals: FilterLiteral[] = [];
    let j = i + 2;
    while (j < close) {
      const lit = readLiteral(tokens, j, sql);
      if (!lit) return null;
      literals.push(lit.literal);
      j = lit.next;
      if (j < close) {
        if (tokens[j].text !== ',') return null;
        j++;
      }
    }
    if (literals.length === 0) return null;
    return done(literals, 'IN', close + 1);
  }
  return null;
}

/**
 * Split tokens `from`..`to` on `AND` at the given depth (an `AND` that closes
 * a `BETWEEN` is not a separator). Returns null when the range holds an `OR`
 * at that depth.
 */
export function splitConjuncts(tokens: ProbeToken[], depths: number[], from: number, to: number, depth: number): Array<[number, number]> | null {
  const parts: Array<[number, number]> = [];
  let start = from;
  let pendingBetween = false;
  for (let i = from; i < to; i++) {
    if (depths[i] !== depth || tokens[i].type !== 'word') continue;
    if (tokens[i].upper === 'OR') return null;
    if (tokens[i].upper === 'BETWEEN') pendingBetween = true;
    else if (tokens[i].upper === 'AND') {
      if (pendingBetween) {
        pendingBetween = false;
        continue;
      }
      parts.push([start, i]);
      start = i + 1;
    }
  }
  parts.push([start, to]);
  return parts;
}

/** Literal filters and unparsed conditions of tokens `from`..`to` at `depth`. */
function collectFilters(
  tokens: ProbeToken[],
  depths: number[],
  from: number,
  to: number,
  depth: number,
  sql: string,
  clause: 'where' | 'having',
  out: { filters: LiteralFilter[]; unparsed: number },
): void {
  if (from >= to) return;
  const parts = splitConjuncts(tokens, depths, from, to, depth);
  if (!parts) {
    out.unparsed += 1; // an OR group: probing its parts alone says nothing about the group
    return;
  }
  for (const [a, b] of parts) {
    if (a >= b) {
      out.unparsed += 1;
      continue;
    }
    // A condition wrapped in parentheses: read what is inside
    if (tokens[a].text === '(' && closingParen(tokens, a) === b - 1) {
      collectFilters(tokens, depths, a + 1, b - 1, depth + 1, sql, clause, out);
      continue;
    }
    const filter = parseCondition(tokens, a, b, sql, clause);
    if (filter) out.filters.push(filter);
    else out.unparsed += 1;
  }
}

/** Tables of the depth-0 FROM and JOIN clauses. */
export function tableReferences(tokens: ProbeToken[], depths: number[], sql: string): TableReference[] {
  const tables: TableReference[] = [];
  let inFrom = false;
  const readTable = (i: number): number => {
    if (tokens[i]?.text === '(') {
      // Derived table: recorded with its alias only, it never resolves to a dataset
      const close = closingParen(tokens, i);
      if (close < 0) return tokens.length;
      let j = close + 1;
      if (tokens[j]?.upper === 'AS') j++;
      const alias = isName(tokens[j]) && !NOT_AN_ALIAS.has(tokens[j].upper) ? unquote(tokens[j]) : null;
      tables.push({ sql: sql.slice(tokens[i].start, tokens[close].end), parts: [], alias });
      return alias ? j + 1 : j;
    }
    if (!isName(tokens[i])) return i + 1;
    const nameTokens = [tokens[i]];
    let j = i + 1;
    while (tokens[j]?.text === '.' && isName(tokens[j + 1])) {
      nameTokens.push(tokens[j + 1]);
      j += 2;
    }
    const ref: TableReference = {
      sql: sql.slice(nameTokens[0].start, nameTokens[nameTokens.length - 1].end),
      parts: nameTokens.map(unquote),
      alias: null,
    };
    if (tokens[j]?.upper === 'AS') j++;
    if (isName(tokens[j]) && !(tokens[j].type === 'word' && NOT_AN_ALIAS.has(tokens[j].upper))) {
      ref.alias = unquote(tokens[j]);
      j++;
    }
    tables.push(ref);
    return j;
  };
  for (let i = 0; i < tokens.length; i++) {
    if (depths[i] !== 0) continue;
    const t = tokens[i];
    if (t.type === 'word' && t.upper === 'FROM') {
      inFrom = true;
      i = readTable(i + 1) - 1;
    } else if (t.type === 'word' && t.upper === 'JOIN') {
      i = readTable(i + 1) - 1;
    } else if (inFrom && t.text === ',') {
      i = readTable(i + 1) - 1;
    } else if (t.type === 'word' && FROM_END.has(t.upper)) {
      inFrom = false;
    }
  }
  return tables;
}

/**
 * The literal filters of the main statement's WHERE and HAVING clauses, in
 * SQL order, at most `maxFilters`. Conditions inside CTEs and subqueries are
 * not read. A statement with a top-level UNION, INTERSECT or EXCEPT, or one
 * that cannot be tokenized, has no filters and one unparsed condition.
 */
export function extractLiteralFilters(sql: string, maxFilters: number = DEFAULT_MAX_PROBE_FILTERS): FilterExtraction {
  const mentionsFilter = /\b(WHERE|HAVING)\b/i.test(sql ?? '');
  let tokens: ProbeToken[];
  try {
    tokens = meaningfulTokens(sql ?? '');
  } catch {
    return { hasFilterClause: mentionsFilter, filters: [], unparsed: mentionsFilter ? 1 : 0, overCap: 0, tables: [] };
  }
  const depths = depthsOf(tokens);
  const top = (i: number, word: string) => depths[i] === 0 && tokens[i].type === 'word' && tokens[i].upper === word;
  const tables = tableReferences(tokens, depths, sql);

  let whereAt = -1;
  let havingAt = -1;
  let setOperator = false;
  tokens.forEach((t, i) => {
    if (top(i, 'WHERE') && whereAt < 0) whereAt = i;
    if (top(i, 'HAVING') && havingAt < 0) havingAt = i;
    if (top(i, 'UNION') || top(i, 'INTERSECT') || top(i, 'EXCEPT')) setOperator = true;
  });
  const hasFilterClause = whereAt >= 0 || havingAt >= 0;
  if (!hasFilterClause) return { hasFilterClause: false, filters: [], unparsed: 0, overCap: 0, tables };
  if (setOperator) return { hasFilterClause, filters: [], unparsed: 1, overCap: 0, tables };

  const clauseEnd = (start: number, ends: Set<string>): number => {
    for (let i = start + 1; i < tokens.length; i++) {
      if (depths[i] === 0 && tokens[i].type === 'word' && ends.has(tokens[i].upper)) return i;
    }
    return tokens.length;
  };
  const out = { filters: [] as LiteralFilter[], unparsed: 0 };
  if (whereAt >= 0) collectFilters(tokens, depths, whereAt + 1, clauseEnd(whereAt, CLAUSE_END_WHERE), 0, sql, 'where', out);
  if (havingAt >= 0) collectFilters(tokens, depths, havingAt + 1, clauseEnd(havingAt, CLAUSE_END_HAVING), 0, sql, 'having', out);

  const cap = Math.max(0, maxFilters);
  return {
    hasFilterClause,
    filters: out.filters.slice(0, cap),
    unparsed: out.unparsed,
    overCap: Math.max(0, out.filters.length - cap),
    tables,
  };
}

// ─── Resolution ──────────────────────────────────────────────────────────────

export interface ProbeDataset {
  name: string;
  source: string;
  yaml: string;
  /** `"query"`: read through a query, named in SQL by the dataset name with no schema (#674). */
  sourceKind?: 'query';
}

export interface ResolvedField {
  dataset: string;
  /** The ontology field name. */
  field: string;
  /** `ai_context.data_type` when the model records it. */
  dataType: string | null;
  /** The field or its dataset is marked sensitive in the model. */
  sensitive: boolean;
}

export interface ResolvedFilter extends ResolvedField {
  filter: LiteralFilter;
  /** The table as the query writes it (used in the probe). */
  tableSql: string;
}

interface YamlField {
  name?: string;
  expression?: { dialects?: Array<{ expression?: string }> };
  ai_context?: unknown;
  custom_extensions?: unknown;
}

const lower = (s: string) => s.toLowerCase();
const PLAIN_COLUMN = /^["`[]?([A-Za-z_][A-Za-z0-9_$]*)["`\]]?$/;
const SENSITIVE_FLAGS = ['sensitive', 'is_sensitive', 'pii', 'is_pii', 'contains_pii', 'personal_data', 'confidential'];
const SENSITIVE_LABELS = ['sensitivity', 'classification', 'data_classification', 'privacy', 'tags', 'labels'];
const SENSITIVE_WORD = /sensitive|pii|confidential|restricted|secret|personal/i;

/** Same rule as the value index (`isMarkedSensitive`): a flag or a label naming sensitive data. */
function marksSensitive(aiContext: unknown): boolean {
  if (!aiContext || typeof aiContext !== 'object') return false;
  for (const [key, value] of Object.entries(aiContext as Record<string, unknown>)) {
    const k = key.toLowerCase();
    if (SENSITIVE_FLAGS.includes(k) && (value === true || value === 'true' || value === 'yes')) return true;
    if (SENSITIVE_LABELS.includes(k)) {
      const labels = Array.isArray(value) ? value : [value];
      if (labels.some((l) => typeof l === 'string' && SENSITIVE_WORD.test(l))) return true;
    }
  }
  return false;
}

function parseDatasetYaml(text: string): { fields: YamlField[]; aiContext: unknown } | null {
  try {
    const doc = yaml.load(text) as { fields?: YamlField[]; ai_context?: unknown } | null;
    if (!doc || typeof doc !== 'object') return null;
    return { fields: Array.isArray(doc.fields) ? doc.fields : [], aiContext: doc.ai_context };
  } catch {
    return null;
  }
}

/** The field of a dataset whose name or plain column expression is `column` (case-insensitive). */
function fieldFor(dataset: ProbeDataset, column: string): ResolvedField | null {
  const doc = parseDatasetYaml(dataset.yaml ?? '');
  if (!doc) return null;
  const wanted = lower(column);
  const matches = doc.fields.filter((f) => {
    if (!f?.name) return false;
    const expr = f.expression?.dialects?.[0]?.expression?.trim() || f.name;
    const plain = PLAIN_COLUMN.exec(expr);
    return lower(f.name) === wanted || (plain !== null && lower(plain[1]) === wanted);
  });
  if (matches.length !== 1) return null;
  const f = matches[0];
  const ctx = f.ai_context && typeof f.ai_context === 'object' ? (f.ai_context as Record<string, unknown>) : {};
  return {
    dataset: dataset.name,
    field: f.name!,
    dataType: typeof ctx.data_type === 'string' && ctx.data_type ? ctx.data_type : null,
    sensitive: marksSensitive(f.ai_context) || marksSensitive(doc.aiContext),
  };
}

/** The one dataset a table reference reads, or null (a CTE, a derived table, several or none). */
function datasetForTable(table: TableReference, datasets: ProbeDataset[]): ProbeDataset | null {
  if (table.parts.length === 0) return null;
  const parts = table.parts.map(lower);
  // A query dataset is the relation of its own name, before any table of that name (#674)
  if (parts.length === 1) {
    const queries = datasets.filter((d) => d.sourceKind === 'query' && lower(d.name) === parts[0]);
    if (queries.length === 1) return queries[0];
  }
  const matches = datasets.filter((d) => {
    const src = (sourceNames(d.source) ?? []).map(lower);
    if (src.length === 0) return false;
    const n = Math.min(src.length, parts.length);
    return src.slice(-n).join('.') === parts.slice(-n).join('.');
  });
  return matches.length === 1 ? matches[0] : null;
}

/**
 * The one table of the query and the one field of a dataset a column names,
 * or null when it cannot be told (never guessed).
 */
export function resolveColumn(
  tables: TableReference[],
  datasets: ProbeDataset[],
  qualifier: string | null,
  column: string,
): (ResolvedField & { tableSql: string }) | null {
  let candidates: TableReference[];
  if (qualifier) {
    const q = lower(qualifier);
    const byAlias = tables.filter((t) => t.alias !== null && lower(t.alias) === q);
    candidates = byAlias.length > 0 ? byAlias : tables.filter((t) => t.alias === null && t.parts.length > 0 && lower(t.parts[t.parts.length - 1]) === q);
  } else {
    candidates = tables.length === 1 ? tables : tables.filter((t) => {
      const ds = datasetForTable(t, datasets);
      return ds !== null && fieldFor(ds, column) !== null;
    });
  }
  if (candidates.length !== 1) return null;
  const table = candidates[0];
  const dataset = datasetForTable(table, datasets);
  const field = dataset ? fieldFor(dataset, column) : null;
  return field ? { ...field, tableSql: table.sql } : null;
}

/**
 * Resolve each filter's column to exactly one table of the query and one
 * field of a dataset. A filter that cannot be resolved is returned in
 * `unresolved` (skipped, never guessed).
 */
export function resolveFilters(
  extraction: Pick<FilterExtraction, 'filters' | 'tables'>,
  datasets: ProbeDataset[],
): { resolved: ResolvedFilter[]; unresolved: LiteralFilter[] } {
  const resolved: ResolvedFilter[] = [];
  const unresolved: LiteralFilter[] = [];
  for (const filter of extraction.filters) {
    const field = resolveColumn(extraction.tables, datasets, filter.qualifier, filter.column);
    if (field) resolved.push({ ...field, filter });
    else unresolved.push(filter);
  }
  return { resolved, unresolved };
}

// ─── Probe and evidence SQL ──────────────────────────────────────────────────

/** The filter as SQL on its own table, without a qualifier. */
export function filterConditionSql(filter: LiteralFilter): string {
  const lits = filter.literals.map((l) => l.sql);
  switch (filter.operator) {
    case 'IN':
      return `${filter.columnSql} IN (${lits.join(', ')})`;
    case 'BETWEEN':
      return `${filter.columnSql} BETWEEN ${lits[0]} AND ${lits[1]}`;
    default:
      return `${filter.columnSql} ${filter.operator} ${lits[0]}`;
  }
}

/** `SELECT ... FROM t WHERE ... LIMIT n`, or `SELECT TOP n ...` on SQL Server. */
function limited(databaseType: string, select: string, rest: string, n: number): string {
  return databaseType === 'sqlserver' ? `SELECT TOP ${n} ${select} ${rest}` : `SELECT ${select} ${rest} LIMIT ${n}`;
}

/** The type a column is cast to for a case-insensitive text comparison. */
export function textTypeFor(databaseType: string): string {
  switch (databaseType) {
    case 'mysql':
      return 'CHAR';
    case 'sqlserver':
      return 'NVARCHAR(4000)';
    case 'databricks':
      return 'STRING';
    default:
      return 'VARCHAR';
  }
}

/** `SELECT 1 FROM <table> WHERE <filter alone> LIMIT 1`. */
export function buildProbeSql(r: Pick<ResolvedFilter, 'filter' | 'tableSql'>, databaseType: string): string {
  return limited(databaseType, '1', `FROM ${r.tableSql} WHERE ${filterConditionSql(r.filter)}`, 1);
}

/** SQL string literal (doubled quotes). */
export function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Maximum stored values offered for one filter. */
export const MAX_EVIDENCE_VALUES = 5;

/** Stored values equal to the literal ignoring case. */
export function buildCaseInsensitiveSql(r: Pick<ResolvedFilter, 'filter' | 'tableSql'>, databaseType: string): string | null {
  const values = r.filter.literals.filter((l) => l.kind === 'string').map((l) => l.value);
  if (values.length === 0) return null;
  const col = `LOWER(CAST(${r.filter.columnSql} AS ${textTypeFor(databaseType)}))`;
  const cond = values.length === 1 ? `${col} = LOWER(${sqlString(values[0])})` : `${col} IN (${values.map((v) => `LOWER(${sqlString(v)})`).join(', ')})`;
  return limited(databaseType, `DISTINCT ${r.filter.columnSql}`, `FROM ${r.tableSql} WHERE ${cond}`, MAX_EVIDENCE_VALUES);
}

/** Stored values that contain the literal ignoring case (one string literal of two or more characters). */
export function buildContainsSql(r: Pick<ResolvedFilter, 'filter' | 'tableSql'>, databaseType: string): string | null {
  const strings = r.filter.literals.filter((l) => l.kind === 'string');
  if (strings.length !== 1 || r.filter.literals.length !== 1) return null;
  const core = strings[0].value.replace(/[%_\\]/g, '').trim();
  if (core.length < 2) return null;
  const col = `LOWER(CAST(${r.filter.columnSql} AS ${textTypeFor(databaseType)}))`;
  return limited(databaseType, `DISTINCT ${r.filter.columnSql}`, `FROM ${r.tableSql} WHERE ${col} LIKE LOWER(${sqlString(`%${core}%`)})`, MAX_EVIDENCE_VALUES);
}

/** A sample of stored values. */
export function buildSampleSql(r: Pick<ResolvedFilter, 'filter' | 'tableSql'>, databaseType: string): string {
  return limited(databaseType, `DISTINCT ${r.filter.columnSql}`, `FROM ${r.tableSql} WHERE ${r.filter.columnSql} IS NOT NULL`, MAX_EVIDENCE_VALUES);
}

/** The stored range. */
export function buildRangeSql(r: { filter: Pick<LiteralFilter, 'columnSql'>; tableSql: string }): string {
  return `SELECT MIN(${r.filter.columnSql}), MAX(${r.filter.columnSql}) FROM ${r.tableSql}`;
}

const TEXT_TYPE = /^(character varying|varchar|nvarchar|text|ntext|citext|character|char|nchar|bpchar|string|enum|tinytext|mediumtext|longtext|varchar2|nvarchar2)\b/i;
const RANGE_TYPE = /int|numeric|decimal|number|float|double|real|money|date|time/i;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/;

/**
 * Whether evidence is a list of stored values (`values`) or the stored range
 * (`range`). The model's `data_type` decides when recorded; otherwise the
 * literal does (a string that is not a date reads as text).
 */
export function evidenceKindFor(r: Pick<ResolvedFilter, 'filter' | 'dataType'>): 'values' | 'range' {
  if (r.filter.operator === 'LIKE' || r.filter.operator === 'ILIKE') return 'values';
  if (r.dataType) {
    if (TEXT_TYPE.test(r.dataType.trim())) return 'values';
    if (RANGE_TYPE.test(r.dataType)) return 'range';
  }
  if (['>', '<', '>=', '<=', 'BETWEEN'].includes(r.filter.operator)) return 'range';
  const lit = r.filter.literals[0];
  if (lit.kind === 'number' || lit.kind === 'date') return 'range';
  if (lit.kind === 'string' && DATE_LIKE.test(lit.value)) return 'range';
  return 'values';
}

/** A year, or a month or quarter of one, as text or number: `2026`, `2026-11`, `202611`, `2026-Q3`. */
const PERIOD_VALUE = /^(19|20|21)\d{2}([-/ ]?(0?[1-9]|1[0-2]|Q[1-4]))?$/i;
const PERIOD_NAME = /year|yr|quarter|qtr|month|week|period|date|day/i;

/**
 * True when a filter asks for a period (#855): a date, or a year, month or
 * quarter of a column named after one. Its literal is what the question asked
 * for, so it is never offered for a change to what the data holds.
 */
export function isPeriodFilter(r: Pick<ResolvedFilter, 'filter' | 'dataType' | 'field'>): boolean {
  if (/date|time/i.test(r.dataType ?? '')) return true;
  if (r.filter.literals.some((l) => l.kind === 'date' || (l.kind === 'string' && DATE_LIKE.test(l.value)))) return true;
  return (PERIOD_NAME.test(r.field) || PERIOD_NAME.test(r.filter.column)) && r.filter.literals.some((l) => PERIOD_VALUE.test(l.value));
}

// ─── Stored value matching ───────────────────────────────────────────────────

function trigrams(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of normalizeValue(text).split(' ').filter(Boolean)) {
    const padded = `  ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  }
  return out;
}

/** Trigram similarity in the manner of pg_trgm (shared trigrams over all trigrams). */
export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}

/** Same threshold as the value index's trigram matching (`TRIGRAM_THRESHOLD`). */
export const EVIDENCE_TRIGRAM_THRESHOLD = 0.5;

/**
 * Stored values for a literal, as the value index matches them: the values
 * equal to the literal after the index's normalisation; else those that start
 * with it (or that it starts with); else the most similar by trigram. At most
 * `limit`.
 */
export function closestStoredValues(literal: string, values: string[], limit: number = MAX_EVIDENCE_VALUES): string[] {
  const wanted = normalizeValue(literal.replace(/[%_]/g, ' '));
  if (!wanted) return [];
  const unique = [...new Set(values)];
  const exact = unique.filter((v) => normalizeValue(v) === wanted);
  if (exact.length > 0) return exact.slice(0, limit);
  const prefix = unique.filter((v) => {
    const n = normalizeValue(v);
    return n.length > 0 && (n.startsWith(wanted) || wanted.startsWith(n));
  });
  if (prefix.length > 0) return prefix.slice(0, limit);
  return unique
    .map((v) => ({ v, s: trigramSimilarity(v, wanted) }))
    .filter((x) => x.s >= EVIDENCE_TRIGRAM_THRESHOLD)
    .sort((a, b) => b.s - a.s || (a.v < b.v ? -1 : a.v > b.v ? 1 : 0))
    .slice(0, limit)
    .map((x) => x.v);
}

// ─── Repair check ────────────────────────────────────────────────────────────

export interface LiteralChange {
  /** Index of the changed value token in the original query's meaningful tokens. */
  tokenIndex: number;
  from: string;
  to: string;
}

const LITERAL_TOKEN = (t: ProbeToken) =>
  t.type === 'string' || t.type === 'number' || (t.type === 'word' && (t.upper === 'TRUE' || t.upper === 'FALSE'));

/**
 * Whether `repaired` differs from `original` only in the value tokens listed
 * in `allowedTokenIndexes` (the literals of the filters that matched nothing).
 * Comments, whitespace, keyword case and a trailing semicolon are ignored.
 * Anything else (a new condition, another column, a changed operator, a
 * different number of literals) rejects the repair.
 */
export function literalOnlyChanges(
  original: string,
  repaired: string,
  allowedTokenIndexes: Set<number>,
): { ok: true; changes: LiteralChange[] } | { ok: false; reason: string } {
  let a: ProbeToken[];
  let b: ProbeToken[];
  try {
    a = meaningfulTokens(original);
    b = meaningfulTokens(repaired);
  } catch {
    return { ok: false, reason: 'the repaired query could not be read' };
  }
  if (a.length !== b.length) return { ok: false, reason: 'the repaired query changes more than literal values' };
  const changes: LiteralChange[] = [];
  for (let i = 0; i < a.length; i++) {
    const same = a[i].type === b[i].type && (a[i].type === 'word' ? a[i].upper === b[i].upper : a[i].text === b[i].text);
    if (same) continue;
    if (!allowedTokenIndexes.has(i) || !LITERAL_TOKEN(a[i]) || !LITERAL_TOKEN(b[i])) {
      return { ok: false, reason: 'the repaired query changes more than the literals of the filters that matched no rows' };
    }
    changes.push({ tokenIndex: i, from: a[i].text, to: b[i].text });
  }
  if (changes.length === 0) return { ok: false, reason: 'the repair did not change any literal' };
  return { ok: true, changes };
}

// ─── Empty result detection ──────────────────────────────────────────────────

const AGGREGATE = /\b(COUNT|SUM|AVG|MIN|MAX)\s*\(/i;

const isZeroOrNull = (v: unknown): boolean => {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return v === 0;
  if (typeof v === 'bigint') return v === BigInt(0);
  if (typeof v === 'string') return /^\s*-?0+(\.0+)?\s*$/.test(v);
  return false;
};

/**
 * The result says "nothing": no rows, or one aggregate row (no group-by)
 * whose every value is 0 or NULL, from a query with an aggregate.
 */
export function isEmptyResult(sql: string, rows: unknown[][], groupByColumns: string[] = []): boolean {
  if (rows.length === 0) return true;
  if (rows.length !== 1 || (groupByColumns ?? []).length > 0) return false;
  const row = rows[0] ?? [];
  return row.length > 0 && row.every(isZeroOrNull) && AGGREGATE.test(sql ?? '');
}
