/**
 * Is an expression portable Ossie SQL (`OSSIE_SQL_2026`)? (SMQ.17, #325)
 *
 * The 0.3 export writes an expression to `expression.sql` only when this check
 * says yes; anything else goes to `nonportable_dialects` with a reason code.
 * The check is deliberately conservative: it accepts the subset of
 * `core-spec/expression_language.md` (pinned commit, see `schema/README.md`)
 * that Knecta models use, and refuses the rest. A refusal is never a loss of
 * the expression, only of its portable label.
 *
 * Accepted: literals (numbers, '...' strings, TRUE, FALSE, NULL, typed
 * DATE/TIME/TIMESTAMP/TIMESTAMP_NTZ literals); "quoted" and plain identifiers;
 * arithmetic, comparison, `||`, AND/OR/NOT, BETWEEN, IN (value list), LIKE,
 * ILIKE, IS [NOT] NULL, IS [NOT] DISTINCT FROM; CASE; CAST/TRY_CAST to the
 * portable types; EXTRACT(part FROM x); POSITION(a IN b); calls of the
 * functions the spec lists, with DISTINCT, COUNT(*), FILTER (WHERE ...) and
 * WITHIN GROUP (ORDER BY ...) where the spec allows them.
 *
 * Refused: anything else, including window functions (OVER), AGG and METRIC
 * (reserved), subqueries, `::` casts, vendor functions, comments, backtick or
 * bracket quoting. References are checked against the scope rules of the
 * spec ("Name Spaces"): a field expression names source columns with one
 * part; a model-scoped metric names `dataset.field` of a declared dataset and
 * field.
 *
 * Reason codes and details carry function and element names only, never a
 * literal (a literal can be a warehouse value) or the expression text.
 */

export type PortableSqlContext =
  | { kind: 'field' }
  /** Dataset-scoped metric: unqualified names are the dataset's fields; `source.column` is a source column. */
  | { kind: 'dataset_metric'; fields: readonly string[] }
  /** Model-scoped metric: `dataset.field` of a declared dataset and field. */
  | { kind: 'model_metric'; datasets: ReadonlyMap<string, readonly string[]> };

export type PortableSqlReason =
  | 'empty'
  | 'unsupported_token'
  | 'parse_error'
  | 'unsupported_syntax'
  | 'unsupported_function'
  | 'reserved_function'
  | 'window_function'
  | 'unsupported_cast_type'
  | 'qualified_reference_in_field'
  | 'unqualified_reference'
  | 'reference_too_many_parts'
  | 'unknown_dataset'
  | 'unknown_field';

export type PortableSqlResult = { portable: true } | { portable: false; reason: PortableSqlReason; detail?: string };

class NotPortable extends Error {
  constructor(
    readonly reason: PortableSqlReason,
    readonly detail?: string,
  ) {
    super(reason);
  }
}

type Token =
  | { t: 'num' }
  | { t: 'str' }
  | { t: 'ident'; v: string; upper: string; quoted: false }
  | { t: 'ident'; v: string; upper: string; quoted: true }
  | { t: 'op'; v: string }
  | { t: 'eof' };

const OPERATORS = ['<>', '!=', '<=', '>=', '||', '+', '-', '*', '/', '%', '=', '<', '>', '(', ')', ',', '.'];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
      i += m![0].length;
      if (/[A-Za-z_]/.test(src[i] ?? '')) throw new NotPortable('unsupported_token');
      out.push({ t: 'num' });
      continue;
    }
    if (c === "'") {
      i++;
      for (;;) {
        if (i >= src.length) throw new NotPortable('parse_error', 'unterminated_string');
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out.push({ t: 'str' });
      continue;
    }
    if (c === '"') {
      let v = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new NotPortable('parse_error', 'unterminated_identifier');
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            v += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        v += src[i++];
      }
      if (!v) throw new NotPortable('parse_error', 'empty_identifier');
      out.push({ t: 'ident', v, upper: v, quoted: true });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      i += m[0].length;
      if (src[i] === '$') throw new NotPortable('unsupported_token');
      out.push({ t: 'ident', v: m[0], upper: m[0].toUpperCase(), quoted: false });
      continue;
    }
    if (src.startsWith('--', i) || src.startsWith('/*', i) || src.startsWith('::', i)) throw new NotPortable('unsupported_token');
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) throw new NotPortable('unsupported_token');
    out.push({ t: 'op', v: op });
    i += op.length;
  }
  out.push({ t: 'eof' });
  return out;
}

/** Aggregates: DISTINCT and FILTER (WHERE ...) allowed. */
const AGGREGATES = new Set([
  'SUM', 'COUNT', 'AVG', 'MIN', 'MAX', 'STDDEV', 'STDDEV_POP', 'STDDEV_SAMP', 'VARIANCE', 'VAR_POP', 'VAR_SAMP',
  'MEDIAN', 'APPROX_COUNT_DISTINCT', 'APPROX_PERCENTILE',
]);
/** Percentiles: `PERCENTILE_CONT(p) WITHIN GROUP (ORDER BY expr)`. */
const PERCENTILES = new Set(['PERCENTILE_CONT', 'PERCENTILE_DISC']);
/** Window-only functions: never portable in the export (OVER is not accepted). */
const WINDOW_ONLY = new Set([
  'ROW_NUMBER', 'RANK', 'DENSE_RANK', 'NTILE', 'PERCENT_RANK', 'CUME_DIST', 'LAG', 'LEAD', 'FIRST_VALUE', 'LAST_VALUE', 'NTH_VALUE',
]);
const RESERVED = new Set(['AGG', 'METRIC']);
/** Scalar functions of the portable language. */
const SCALARS = new Set([
  // date and time
  'CURRENT_DATE', 'CURRENT_TIMESTAMP', 'CURRENT_TIME', 'YEAR', 'QUARTER', 'MONTH', 'DAY', 'DAYOFYEAR', 'HOUR', 'MINUTE',
  'SECOND', 'DATE_PART', 'DATE_TRUNC', 'DATEADD', 'DATEDIFF', 'TO_DATE', 'TO_TIMESTAMP', 'TO_CHAR',
  // string
  'CONCAT', 'LENGTH', 'LOWER', 'UPPER', 'TRIM', 'LTRIM', 'RTRIM', 'LEFT', 'RIGHT', 'SUBSTRING', 'REPLACE', 'SPLIT_PART',
  'CHARINDEX', 'CONTAINS', 'STARTSWITH', 'ENDSWITH', 'REGEXP_LIKE', 'REGEXP_EXTRACT', 'REGEXP_REPLACE', 'REGEXP_COUNT',
  // math
  'ABS', 'ROUND', 'FLOOR', 'CEIL', 'CEILING', 'TRUNC', 'TRUNCATE', 'MOD', 'SIGN', 'POWER', 'SQRT', 'EXP', 'LN', 'LOG',
  'LOG10', 'SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN', 'ATAN2', 'RADIANS', 'DEGREES', 'PI', 'GREATEST', 'LEAST',
  // conditional
  'IF', 'IFF', 'NULLIF', 'COALESCE', 'IFNULL', 'NVL', 'NVL2', 'ZEROIFNULL', 'NULLIFZERO',
]);
/** Functions whose first argument may be a bare date part (DATEADD(day, 1, d)). */
const DATE_PART_FIRST = new Set(['DATE_TRUNC', 'DATEADD', 'DATEDIFF', 'DATE_PART']);
const DATE_PARTS = new Set([
  'YEAR', 'QUARTER', 'MONTH', 'WEEK', 'DAY', 'DAYOFWEEK', 'DAYOFYEAR', 'HOUR', 'MINUTE', 'SECOND', 'MILLISECOND',
]);
const CAST_TYPES = new Set([
  'VARCHAR', 'STRING', 'INTEGER', 'INT', 'BIGINT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE', 'BOOLEAN', 'DATE',
  'TIMESTAMP', 'TIMESTAMP_NTZ', 'TIME',
]);
const TYPED_LITERALS = new Set(['DATE', 'TIME', 'TIMESTAMP', 'TIMESTAMP_NTZ']);
/** Niladic functions that may be written without parentheses. */
const NILADIC = new Set(['CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP']);
/** Words that start a construct the portable language does not have. */
const FORBIDDEN_WORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'GROUP', 'HAVING', 'UNION', 'INTERSECT', 'EXCEPT', 'WITH', 'INSERT', 'UPDATE',
  'DELETE', 'MERGE', 'CREATE', 'DROP', 'ALTER', 'EXISTS', 'ANY', 'SOME', 'ALL', 'LIMIT', 'ORDER', 'INTERVAL', 'ARRAY',
]);
/** Words that end an operand (so they are never read as a reference). */
const KEYWORDS = new Set([
  'AND', 'OR', 'NOT', 'IS', 'NULL', 'TRUE', 'FALSE', 'IN', 'BETWEEN', 'LIKE', 'ILIKE', 'CASE', 'WHEN', 'THEN', 'ELSE',
  'END', 'AS', 'DISTINCT', 'FILTER', 'OVER', 'WITHIN', 'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST', 'BY', 'ESCAPE',
]);

interface Reference {
  parts: Array<{ v: string; upper: string; quoted: boolean }>;
}

class Parser {
  private pos = 0;
  readonly refs: Reference[] = [];

  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private next(): Token {
    return this.tokens[this.pos++];
  }

  private isWord(word: string, offset = 0): boolean {
    const tk = this.peek(offset);
    return tk.t === 'ident' && !tk.quoted && tk.upper === word;
  }

  private isOp(op: string, offset = 0): boolean {
    const tk = this.peek(offset);
    return tk.t === 'op' && tk.v === op;
  }

  private expectWord(word: string): void {
    if (!this.isWord(word)) throw new NotPortable('parse_error', `expected_${word.toLowerCase()}`);
    this.pos++;
  }

  private expectOp(op: string): void {
    if (!this.isOp(op)) throw new NotPortable('parse_error', `expected_${op}`);
    this.pos++;
  }

  parseAll(): void {
    this.expr();
    if (this.peek().t !== 'eof') throw new NotPortable('parse_error', 'trailing_input');
  }

  expr(): void {
    this.and();
    while (this.isWord('OR')) {
      this.pos++;
      this.and();
    }
  }

  private and(): void {
    this.not();
    while (this.isWord('AND')) {
      this.pos++;
      this.not();
    }
  }

  private not(): void {
    if (this.isWord('NOT')) {
      this.pos++;
      this.not();
      return;
    }
    this.predicate();
  }

  private predicate(): void {
    this.additive();
    for (;;) {
      const tk = this.peek();
      if (tk.t === 'op' && ['=', '<>', '!=', '<', '>', '<=', '>='].includes(tk.v)) {
        this.pos++;
        this.additive();
        continue;
      }
      if (this.isWord('IS')) {
        this.pos++;
        if (this.isWord('NOT')) this.pos++;
        if (this.isWord('NULL')) {
          this.pos++;
          continue;
        }
        if (this.isWord('DISTINCT')) {
          this.pos++;
          this.expectWord('FROM');
          this.additive();
          continue;
        }
        throw new NotPortable('unsupported_syntax', 'is');
      }
      const negated = this.isWord('NOT') && (this.isWord('BETWEEN', 1) || this.isWord('IN', 1) || this.isWord('LIKE', 1) || this.isWord('ILIKE', 1));
      const at = negated ? 1 : 0;
      if (this.isWord('BETWEEN', at)) {
        this.pos += at + 1;
        this.additive();
        this.expectWord('AND');
        this.additive();
        continue;
      }
      if (this.isWord('IN', at)) {
        this.pos += at + 1;
        this.expectOp('(');
        if (this.isWord('SELECT')) throw new NotPortable('unsupported_syntax', 'subquery');
        this.expr();
        while (this.isOp(',')) {
          this.pos++;
          this.expr();
        }
        this.expectOp(')');
        continue;
      }
      if (this.isWord('LIKE', at) || this.isWord('ILIKE', at)) {
        this.pos += at + 1;
        this.additive();
        if (this.isWord('ESCAPE')) throw new NotPortable('unsupported_syntax', 'escape');
        continue;
      }
      return;
    }
  }

  private additive(): void {
    this.multiplicative();
    while (this.isOp('+') || this.isOp('-') || this.isOp('||')) {
      this.pos++;
      this.multiplicative();
    }
  }

  private multiplicative(): void {
    this.unary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      this.pos++;
      this.unary();
    }
  }

  private unary(): void {
    if (this.isOp('+') || this.isOp('-')) {
      this.pos++;
      this.unary();
      return;
    }
    this.primary();
  }

  private primary(): void {
    const tk = this.peek();
    if (tk.t === 'num' || tk.t === 'str') {
      this.pos++;
      return;
    }
    if (tk.t === 'op') {
      if (tk.v === '(') {
        this.pos++;
        if (this.isWord('SELECT') || this.isWord('WITH')) throw new NotPortable('unsupported_syntax', 'subquery');
        this.expr();
        this.expectOp(')');
        return;
      }
      throw new NotPortable('parse_error', 'unexpected_operator');
    }
    if (tk.t === 'eof') throw new NotPortable('parse_error', 'unexpected_end');
    if (tk.quoted) {
      this.reference();
      return;
    }
    const word = tk.upper;
    if (word === 'TRUE' || word === 'FALSE' || word === 'NULL') {
      this.pos++;
      return;
    }
    if (FORBIDDEN_WORDS.has(word)) throw new NotPortable('unsupported_syntax', word.toLowerCase());
    if (word === 'CASE') return this.caseExpr();
    if (TYPED_LITERALS.has(word) && this.peek(1).t === 'str') {
      this.pos += 2;
      return;
    }
    if (word === 'CAST' || word === 'TRY_CAST') return this.cast();
    if (word === 'EXTRACT' && this.isOp('(', 1)) return this.extract();
    if (word === 'POSITION' && this.isOp('(', 1)) return this.position();
    if (NILADIC.has(word) && !this.isOp('(', 1)) {
      this.pos++;
      return;
    }
    if (this.isOp('(', 1)) return this.call(word);
    if (KEYWORDS.has(word)) throw new NotPortable('parse_error', `unexpected_${word.toLowerCase()}`);
    this.reference();
  }

  private reference(): void {
    const parts: Reference['parts'] = [];
    for (;;) {
      const tk = this.next();
      if (tk.t !== 'ident') throw new NotPortable('parse_error', 'expected_identifier');
      parts.push({ v: tk.v, upper: tk.upper, quoted: tk.quoted });
      if (!this.isOp('.')) break;
      this.pos++;
    }
    if (this.isOp('(')) throw new NotPortable('unsupported_function', parts.map((p) => p.v).join('.'));
    this.refs.push({ parts });
  }

  private caseExpr(): void {
    this.pos++; // CASE
    if (!this.isWord('WHEN')) this.expr();
    let whens = 0;
    while (this.isWord('WHEN')) {
      this.pos++;
      this.expr();
      this.expectWord('THEN');
      this.expr();
      whens++;
    }
    if (whens === 0) throw new NotPortable('parse_error', 'case_without_when');
    if (this.isWord('ELSE')) {
      this.pos++;
      this.expr();
    }
    this.expectWord('END');
  }

  private cast(): void {
    this.pos += 1;
    this.expectOp('(');
    this.expr();
    this.expectWord('AS');
    const type = this.next();
    if (type.t !== 'ident' || type.quoted || !CAST_TYPES.has(type.upper)) {
      throw new NotPortable('unsupported_cast_type', type.t === 'ident' ? type.v : undefined);
    }
    if (this.isWord('PRECISION') && type.upper === 'DOUBLE') this.pos++;
    if (this.isOp('(') && (type.upper === 'DECIMAL' || type.upper === 'NUMERIC' || type.upper === 'VARCHAR')) {
      this.pos++;
      this.number();
      if (this.isOp(',')) {
        this.pos++;
        this.number();
      }
      this.expectOp(')');
    }
    this.expectOp(')');
  }

  private number(): void {
    if (this.peek().t !== 'num') throw new NotPortable('parse_error', 'expected_number');
    this.pos++;
  }

  private extract(): void {
    this.pos += 2; // EXTRACT (
    const part = this.next();
    if (part.t !== 'ident' || part.quoted || !DATE_PARTS.has(part.upper)) throw new NotPortable('unsupported_syntax', 'extract_part');
    this.expectWord('FROM');
    this.expr();
    this.expectOp(')');
  }

  private position(): void {
    this.pos += 2; // POSITION (
    this.additive();
    this.expectWord('IN');
    this.additive();
    this.expectOp(')');
  }

  private call(name: string): void {
    if (RESERVED.has(name)) throw new NotPortable('reserved_function', name);
    if (WINDOW_ONLY.has(name)) throw new NotPortable('window_function', name);
    const aggregate = AGGREGATES.has(name);
    const percentile = PERCENTILES.has(name);
    if (!aggregate && !percentile && !SCALARS.has(name)) throw new NotPortable('unsupported_function', name);
    this.pos += 2; // name (
    if (this.isOp(')')) {
      this.pos++;
    } else {
      if (aggregate && this.isWord('DISTINCT')) this.pos++;
      if (name === 'COUNT' && this.isOp('*')) {
        this.pos++;
      } else if (DATE_PART_FIRST.has(name) && this.peek().t === 'ident' && !(this.peek() as { quoted: boolean }).quoted && DATE_PARTS.has((this.peek() as { upper: string }).upper) && this.isOp(',', 1)) {
        this.pos++; // a bare date part, not a reference
      } else {
        this.expr();
      }
      while (this.isOp(',')) {
        this.pos++;
        this.expr();
      }
      this.expectOp(')');
    }
    if (percentile) {
      this.expectWord('WITHIN');
      this.expectWord('GROUP');
      this.expectOp('(');
      this.expectWord('ORDER');
      this.expectWord('BY');
      this.expr();
      if (this.isWord('ASC') || this.isWord('DESC')) this.pos++;
      this.expectOp(')');
    }
    if ((aggregate || percentile) && this.isWord('FILTER')) {
      this.pos++;
      this.expectOp('(');
      this.expectWord('WHERE');
      this.expr();
      this.expectOp(')');
    }
    if (this.isWord('OVER')) throw new NotPortable('window_function', name);
  }
}

function sameName(written: { v: string; upper: string; quoted: boolean }, declared: string): boolean {
  return written.quoted ? written.v === declared : written.upper === declared.toUpperCase();
}

function checkReferences(refs: Reference[], ctx: PortableSqlContext): void {
  for (const ref of refs) {
    const parts = ref.parts;
    const shown = parts.map((p) => p.v).join('.');
    if (ctx.kind === 'field') {
      if (parts.length > 1) throw new NotPortable('qualified_reference_in_field', shown);
      continue;
    }
    if (ctx.kind === 'dataset_metric') {
      if (parts.length === 1) continue;
      if (parts.length === 2 && sameName({ ...parts[0], upper: parts[0].upper }, 'source')) continue;
      throw new NotPortable(parts.length === 2 ? 'unknown_dataset' : 'reference_too_many_parts', shown);
    }
    if (parts.length === 1) throw new NotPortable('unqualified_reference', shown);
    if (parts.length > 2) throw new NotPortable('reference_too_many_parts', shown);
    const dataset = [...ctx.datasets.keys()].find((d) => sameName(parts[0], d));
    if (dataset === undefined) throw new NotPortable('unknown_dataset', parts[0].v);
    if (!ctx.datasets.get(dataset)!.some((f) => sameName(parts[1], f))) throw new NotPortable('unknown_field', shown);
  }
}

/** Check one expression. Pure; never throws. */
export function checkPortableSql(expression: unknown, ctx: PortableSqlContext): PortableSqlResult {
  if (typeof expression !== 'string' || expression.trim() === '') return { portable: false, reason: 'empty' };
  try {
    const parser = new Parser(tokenize(expression));
    parser.parseAll();
    checkReferences(parser.refs, ctx);
    return { portable: true };
  } catch (err) {
    if (err instanceof NotPortable) return { portable: false, reason: err.reason, ...(err.detail ? { detail: err.detail } : {}) };
    return { portable: false, reason: 'parse_error' };
  }
}
