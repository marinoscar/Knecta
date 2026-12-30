import {
  defaultLexicalRules,
  ruleVariants,
  tokenizeSqlSpans,
  type SqlDialect as LexicalDialect,
  type SqlTokenSpan,
} from '../../../connections/drivers/read-only-sql';
import type { StepResultData } from '../types';
import type { SqlDialect } from '../../../common/sql/sql-analysis';

/**
 * Values of earlier steps in SQL (#558). Every step's SQL is written before
 * any step runs, so a query that needs what an earlier step finds holds a
 * reference, `{{step<N>.<column>}}`, and code fills in the real values before
 * the query runs. `findPlaceholders` finds what nothing will fill (`:name`,
 * `'<CLASS_1_FROM_STEP_1>'`, `${name}`), which never reaches the warehouse.
 *
 * Pure: no I/O, no logging. Messages name the step, the column and the
 * placeholder, never a value or the SQL.
 */

/** Most values one reference may stand for. */
export const MAX_STEP_VALUES = 1000;

/** Code of the failure when a statement still holds a placeholder. */
export const UNFILLED_PLACEHOLDER = 'UNFILLED_PLACEHOLDER';

const STEP_REF = /\{\{\s*step\s*(\d+)\s*\.\s*(?:"((?:[^"]|"")+)"|([\p{L}_][\p{L}\p{N}_$]*))\s*\}\}/giu;

export interface StepRef {
  stepId: number;
  column: string;
  /** The text replaced: the token, with its quotes when the model quoted it. */
  start: number;
  end: number;
  /** The token is directly inside `IN ( ... )`, where several values are allowed. */
  inList: boolean;
  /** The token is only part of a string or a quoted name: it cannot be filled there. */
  embedded: boolean;
}

export interface StepValueUse {
  stepId: number;
  column: string;
  /** Distinct values filled in. */
  count: number;
}

export type FillResult =
  | {
      ok: true;
      sql: string;
      used: StepValueUse[];
      /** The string literals written by this fill: data, so never a placeholder (`findPlaceholders`). */
      literals: string[];
    }
  | { ok: false; error: string };

const refLabel = (r: { stepId: number; column: string }) =>
  `{{step${r.stepId}.${/^[\p{L}_][\p{L}\p{N}_$]*$/u.test(r.column) ? r.column : `"${r.column.replace(/"/g, '""')}"`}}}`;

const isWord = (t: SqlTokenSpan | undefined, ...words: string[]) => t?.type === 'word' && words.includes(t.value);

/** The token at `index` stands alone between `IN (` or a comma, and a comma or `)`. */
function isInList(tokens: SqlTokenSpan[], index: number, next: SqlTokenSpan | undefined): boolean {
  if (next?.type !== 'comma' && next?.type !== 'close_paren') return false;
  const before = tokens[index - 1];
  if (before?.type !== 'comma' && before?.type !== 'open_paren') return false;
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    if (tokens[i].type === 'close_paren') depth++;
    else if (tokens[i].type === 'open_paren' && depth-- === 0) return isWord(tokens[i - 1], 'IN');
  }
  return false;
}

/** The references of a statement in text order, or null when its strings and comments cannot be told apart. */
function readStepRefs(sql: string, dialect: SqlDialect | null): StepRef[] | null {
  const matches = [...sql.matchAll(STEP_REF)];
  if (matches.length === 0) return [];
  const rules = defaultLexicalRules(dialect ?? 'generic');
  let all: SqlTokenSpan[];
  try {
    all = tokenizeSqlSpans(sql, rules);
  } catch {
    return null;
  }
  const code = all.filter((t) => t.type !== 'comment');
  const doubleQuotedStrings = dialect === 'mysql' || dialect === 'databricks';
  const refs: StepRef[] = [];
  for (const m of matches) {
    let start = m.index!;
    let end = start + m[0].length;
    if (all.some((t) => t.type === 'comment' && t.start <= start && t.end > start)) continue;
    const index = code.findIndex((t) => t.start <= start && t.end > start);
    const holder = code[index];
    let embedded = false;
    if (holder && (holder.type === 'string' || holder.type === 'quoted_identifier')) {
      const quote = sql[holder.start];
      const isString = quote === "'" || (quote === '"' && doubleQuotedStrings);
      if (isString && holder.value.slice(1, -1).trim() === m[0]) {
        start = holder.start;
        end = holder.end;
      } else {
        embedded = true;
      }
    }
    const next = code.find((t) => t.start >= end);
    refs.push({
      stepId: Number(m[1]),
      column: m[2] !== undefined ? m[2].replace(/""/g, '"') : m[3],
      start,
      end,
      inList: !embedded && isInList(code, index, next),
      embedded,
    });
  }
  return refs;
}

/** The references to earlier steps in a statement (comments ignored). */
export function findStepRefs(sql: string | null | undefined, dialect: SqlDialect | null = null): StepRef[] {
  if (typeof sql !== 'string' || !sql) return [];
  return (
    readStepRefs(sql, dialect) ??
    // Unreadable text: still references, so nobody runs it; `fillStepRefs` refuses it
    [...sql.matchAll(STEP_REF)].map((m) => ({
      stepId: Number(m[1]),
      column: m[2] !== undefined ? m[2].replace(/""/g, '"') : m[3],
      start: m.index!,
      end: m.index! + m[0].length,
      inList: false,
      embedded: true,
    }))
  );
}

/** Replaces the spans of the original text in one pass, so nothing written is read again. */
function replaceSpans(sql: string, parts: Array<{ start: number; end: number; text: string }>): string {
  let out = '';
  let at = 0;
  for (const p of parts) {
    // A value never merges with its neighbours (`x -{{..}}` with -5, `E{{..}}` with a string)
    const left = /[\p{L}\p{N}_$'"`\-/*]$/u.test(sql.slice(0, p.start)) ? ' ' : '';
    const right = /^[\p{L}\p{N}_$'"`]/u.test(sql.slice(p.end)) ? ' ' : '';
    out += sql.slice(at, p.start) + left + p.text + right;
    at = p.end;
  }
  return out + sql.slice(at);
}

/**
 * The statement with a neutral literal in place of each reference, for parsers
 * only (join check, requirements check). Never sent to a warehouse.
 */
export function neutraliseStepRefs(sql: string, dialect: SqlDialect | null = null): string {
  if (typeof sql !== 'string' || !sql) return sql;
  const refs = findStepRefs(sql, dialect).filter((r) => !r.embedded);
  return replaceSpans(
    sql,
    // A row count must be a number for the parser
    refs.map((r) => ({ start: r.start, end: r.end, text: /\b(?:LIMIT|OFFSET|TOP)\s*\(?\s*$/i.test(sql.slice(0, r.start)) ? '1' : "'x'" })),
  );
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** A driver's Date as text: the date alone at UTC midnight, else with the time. */
function dateText(d: Date): string {
  const day = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;
  return time === '00:00:00.000' ? day : `${day} ${time}`;
}

/** Dialects whose plain string literals treat a backslash as an escape. */
const BACKSLASH_DIALECTS: ReadonlySet<SqlDialect | null> = new Set<SqlDialect | null>(['snowflake', 'mysql', 'databricks']);

function stringLiteral(value: string, dialect: SqlDialect | null): string {
  if ((dialect === 'postgresql' || dialect === 'duckdb') && /\\(?:'|$)/.test(value)) {
    // A plain literal is right here, but the read-only validator also reads `\'` as an escape and refuses it
    return `E'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
  }
  const text = BACKSLASH_DIALECTS.has(dialect) ? value.replace(/\\/g, '\\\\') : value;
  // SQL Server reads a plain literal in the database's code page, and would change other characters
  const prefix = dialect === 'sqlserver' && /[^\x00-\x7f]/.test(value) ? 'N' : '';
  // Spark reads 'a''b' as two literals joined, and drops the quote
  return `${prefix}'${text.replace(/'/g, dialect === 'databricks' ? "\\'" : "''")}'`;
}

/** The SQL literal of a value, or null when its type has none. */
function literalOf(value: unknown, dialect: SqlDialect | null): string | null {
  switch (typeof value) {
    case 'string':
      return value.includes('\0') ? null : stringLiteral(value, dialect);
    case 'bigint':
      return value.toString();
    case 'boolean':
      if (dialect === 'sqlserver') return value ? '1' : '0';
      return value ? 'TRUE' : 'FALSE';
    case 'number':
      // An integer past 2^53 was rounded by the driver: not the stored value
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) return null;
      return Object.is(value, -0) ? '0' : String(value);
    default:
      return value instanceof Date && !Number.isNaN(value.getTime()) ? stringLiteral(dateText(value), dialect) : null;
  }
}

/** The column of a result: the exact name, else the one name that matches without case. */
function columnIndex(columns: string[], name: string): number {
  const exact = columns.indexOf(name);
  if (exact >= 0) return exact;
  const loose = columns.flatMap((c, i) => (c.toLowerCase() === name.toLowerCase() ? [i] : []));
  return loose.length === 1 ? loose[0] : -1;
}

const UNREADABLE = 'The query refers to an earlier step, but its text could not be read.';

/** True for an error text of `fillStepRefs`: it names a step and a column, never a value. */
export function isFillError(error: string): boolean {
  return error === UNREADABLE || /^\{\{step\d+\.[^\n]*\}\} could not be filled in: /.test(error);
}

/**
 * Fills every reference with the distinct non-null values of the named result
 * column. An error, never a guess, when that cannot be done.
 */
export function fillStepRefs(sql: string, results: ReadonlyMap<number, StepResultData>, dialect: SqlDialect | null): FillResult {
  const refs = readStepRefs(sql, dialect);
  if (refs === null) return { ok: false, error: UNREADABLE };

  const used: StepValueUse[] = [];
  const literals = new Set<string>();
  const parts: Array<{ start: number; end: number; text: string }> = [];
  for (const ref of refs) {
    const label = refLabel(ref);
    const fail = (why: string): FillResult => ({ ok: false, error: `${label} could not be filled in: ${why}.` });
    if (ref.embedded) return fail('it is inside a longer string or a quoted name, not a value of its own');
    const result = results.get(ref.stepId);
    if (!result) return fail(`step ${ref.stepId} has no query result`);
    const index = columnIndex(result.columns, ref.column);
    if (index < 0) return fail(`the result of step ${ref.stepId} has no column "${ref.column}"`);
    if (result.truncated) return fail(`the result of step ${ref.stepId} was cut at the row limit, so its values are incomplete`);

    const values = new Set<string>();
    for (const row of result.rows) {
      const value = row[index];
      if (value === null || value === undefined) continue;
      const literal = literalOf(value, dialect);
      if (literal === null) return fail(`column "${ref.column}" of step ${ref.stepId} holds a value that cannot be written as a SQL literal`);
      values.add(literal);
    }
    if (values.size === 0) return fail(`step ${ref.stepId} returned no value in column "${ref.column}"`);
    if (values.size > 1 && !ref.inList) {
      return fail(`step ${ref.stepId} returned ${values.size} values in column "${ref.column}" where the query needs exactly one`);
    }
    if (values.size > MAX_STEP_VALUES) {
      return fail(`step ${ref.stepId} returned ${values.size} values in column "${ref.column}"; at most ${MAX_STEP_VALUES} can be filled in`);
    }
    parts.push({ start: ref.start, end: ref.end, text: [...values].join(', ') });
    for (const v of values) if (v.endsWith("'")) literals.add(v.slice(v.indexOf("'")));
    const column = result.columns[index];
    if (!used.some((u) => u.stepId === ref.stepId && u.column === column)) used.push({ stepId: ref.stepId, column, count: values.size });
  }
  return { ok: true, sql: replaceSpans(sql, parts), used, literals: [...literals] };
}

// ─── Placeholders nothing fills ───

/** Words after which SQL expects a value, so a `:name` there is a bind variable. */
const VALUE_KEYWORDS: ReadonlySet<string> = new Set([
  'SELECT', 'DISTINCT', 'WHERE', 'ON', 'AND', 'OR', 'NOT', 'IN', 'LIKE', 'ILIKE', 'RLIKE', 'REGEXP', 'TO', 'IS', 'BETWEEN',
  'CASE', 'WHEN', 'THEN', 'ELSE', 'HAVING', 'QUALIFY', 'BY', 'LIMIT', 'OFFSET', 'TOP', 'FIRST', 'NEXT', 'ESCAPE',
  'INTERVAL', 'DATE', 'TIME', 'TIMESTAMP', 'VALUES', 'FROM', 'JOIN', 'DIV', 'MOD',
]);

const OPERATORS: ReadonlySet<string> = new Set(['=', '<', '>', '!', '+', '-', '*', '/', '%', '|', '&', '^', '~']);

/** `{{...}}` and `${...}`; inside a string only around a name, so a regular expression or JSON text passes. */
const TEMPLATE_IN_CODE = /\{\{[^{}]*\}\}|\$\{[^{}]*\}/y;
const TEMPLATE_IN_STRING = /\{\{\s*[\p{L}_][^{}]*\}\}|\$\{\s*[\p{L}_][^{}]*\}/gu;

/** A string that is only `<...>` is a placeholder when it reads like a slot; `'<unknown>'` is data. */
const SLOT = /^\s*<([^<>]+)>\s*$/;
const SLOT_WORDS = /step[\s_-]*\d|placeholder|_\d+(?![\p{L}\p{N}])|(?:^|[\s_])from_/iu;

function placeholdersIn(sql: string, tokens: SqlTokenSpan[], known: ReadonlySet<string>): string[] {
  const code = tokens.filter((t) => t.type !== 'comment');
  const found: string[] = [];
  let skipTo = 0;
  code.forEach((t, i) => {
    if (t.start < skipTo) return;
    if (t.type === 'string' || t.type === 'quoted_identifier') {
      if (known.has(t.value)) return;
      const inner = t.value.slice(1, -1);
      const slot = SLOT.exec(inner);
      if (slot && SLOT_WORDS.test(slot[1])) found.push(t.value);
      else for (const m of inner.matchAll(TEMPLATE_IN_STRING)) found.push(m[0]);
      return;
    }
    // `sales_${year}`: the tokenizer reads the `$` as part of the word
    const at = t.type === 'word' && t.value.endsWith('$') ? t.end - 1 : t.start;
    if (at !== t.start || t.value === '{' || t.value === '$') {
      TEMPLATE_IN_CODE.lastIndex = at;
      const m = TEMPLATE_IN_CODE.exec(sql);
      if (m) {
        found.push(m[0]);
        skipTo = at + m[0].length;
      }
      return;
    }
    if (t.type !== 'other') return;
    if (t.value !== ':') return;
    const name = code[i + 1];
    if (name?.type !== 'word' || name.start !== t.end) return;
    const prev = code[i - 1];
    const expectsValue =
      !prev ||
      prev.type === 'open_paren' ||
      prev.type === 'comma' ||
      (prev.type === 'other' && OPERATORS.has(prev.value)) ||
      // `date:year` is a path into a column: a keyword is followed by a space
      (prev.type === 'word' && prev.end < t.start && VALUE_KEYWORDS.has(prev.value) && code[i - 2]?.type !== 'dot');
    if (expectsValue) found.push(sql.slice(t.start, name.end));
  });
  return found;
}

/**
 * The placeholders of a statement that nothing will fill in, as written:
 * bind variables, `{{...}}`, `${...}` and strings that are only a slot.
 * References to earlier steps count too: neutralise or fill them first.
 * Where the dialect leaves a lexical rule open, a placeholder must be one
 * under every reading. `filled` holds literals that code wrote from data.
 * Text that cannot be tokenized gives none: the dry run reports it.
 */
export function findPlaceholders(
  sql: string | null | undefined,
  options: { dialect?: SqlDialect | null; filled?: Iterable<string> } = {},
): string[] {
  if (typeof sql !== 'string' || !/[:{<]/.test(sql)) return [];
  const known = new Set(options.filled ?? []);
  const lexical: LexicalDialect = options.dialect ?? 'generic';
  let common: string[] | null = null;
  for (const rules of ruleVariants(sql, lexical)) {
    let tokens: SqlTokenSpan[];
    try {
      tokens = tokenizeSqlSpans(sql, rules);
    } catch {
      continue;
    }
    const found: string[] = placeholdersIn(sql, tokens, known);
    common = common === null ? found : common.filter((p) => found.includes(p));
    if (common.length === 0) return [];
  }
  return [...new Set(common ?? [])];
}

const MAX_LISTED = 5;
const MAX_LISTED_CHARS = 80;

function listPlaceholders(found: string[]): string {
  const shown = found.slice(0, MAX_LISTED).map((p) => (p.length > MAX_LISTED_CHARS ? `${p.slice(0, MAX_LISTED_CHARS)}...` : p));
  return shown.join(', ') + (found.length > MAX_LISTED ? ` and ${found.length - MAX_LISTED} more` : '');
}

/** The fixed error text of a statement with placeholders: names them, never the SQL. */
export function placeholderError(found: string[]): string {
  return (
    `The query holds ${found.length === 1 ? 'a placeholder' : 'placeholders'} that nothing fills in: ${listPlaceholders(found)}. ` +
    'Write the actual value, or compute it from the datasets of this query.'
  );
}

/** What the SQL Builder may write instead of a placeholder. */
export const PLACEHOLDER_FEEDBACK =
  'Nothing fills in a bind variable or a placeholder. Write the actual value; use {{step<N>.<column>}} for a result of an earlier step ' +
  "the step depends on; or compute the value from the step's own datasets.";

export interface StepRefProblemInput {
  /** Whether a step may use values of an earlier one; absent: always (one connection). */
  shares?: (stepId: number, earlierId: number) => boolean;
  /** Every plan step, in plan order. */
  steps: Array<{ id: number; strategy: string }>;
  querySpecs: Array<{ stepId: number; fullSql: string; reconcileSql?: string; expectedColumns?: string[] }>;
  dialect: SqlDialect | null | ((stepId: number) => SqlDialect | null);
}

/** The references and placeholders of generated queries that cannot be filled, one sentence each. */
export function stepValueProblems({ steps, querySpecs, dialect: dialectOf, shares }: StepRefProblemInput): string[] {
  const order = new Map(steps.filter((s) => s.strategy !== 'python').map((s, i) => [s.id, i]));
  const specById = new Map(querySpecs.map((q) => [q.stepId, q]));
  const problems = new Set<string>();
  for (const spec of querySpecs) {
    const dialect = typeof dialectOf === 'function' ? dialectOf(spec.stepId) : dialectOf;
    for (const [field, sql] of [['fullSql', spec.fullSql], ['reconcileSql', spec.reconcileSql]] as const) {
      if (!sql) continue;
      const where = `Step ${spec.stepId}${field === 'reconcileSql' ? ' (reconcileSql)' : ''}`;
      for (const ref of findStepRefs(sql, dialect)) {
        const label = refLabel(ref);
        const own = order.get(spec.stepId);
        const target = order.get(ref.stepId);
        if (target === undefined || (own !== undefined && target >= own)) {
          problems.add(`${where}: ${label} does not name an earlier SQL step of the plan.`);
          continue;
        }
        if (shares && !shares(spec.stepId, ref.stepId)) {
          problems.add(`${where}: ${label} is a value of another connection, which this query cannot use; the results are joined later.`);
          continue;
        }
        const columns = specById.get(ref.stepId)?.expectedColumns ?? [];
        if (columns.length > 0 && !columns.some((c) => c.toLowerCase() === ref.column.toLowerCase())) {
          problems.add(`${where}: ${label} names a column that step ${ref.stepId} does not return (its expectedColumns: ${columns.join(', ')}).`);
        }
        if (ref.embedded) problems.add(`${where}: ${label} must stand alone as a value, not inside a longer string or a quoted name.`);
      }
      const isRef = (p: string) => p.replace(STEP_REF, '') === '';
      const placeholders = findPlaceholders(neutraliseStepRefs(sql, dialect), { dialect }).filter((p) => !isRef(p));
      if (placeholders.length > 0) problems.add(`${where}: nothing fills in ${listPlaceholders(placeholders)}.`);
    }
  }
  return [...problems];
}
