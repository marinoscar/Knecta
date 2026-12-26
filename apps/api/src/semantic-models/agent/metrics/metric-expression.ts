/**
 * A small parser for metric expressions (SMQ.8, #316).
 *
 * A metric expression is one scalar SQL expression over `dataset.field`
 * references with at least one aggregate, for example
 * `SUM(order_lines.quantity * order_lines.unit_price) / NULLIF(COUNT(DISTINCT orders.order_id), 0)`.
 * `check_metrics` parses it to find the columns it uses, the aggregates it
 * applies and a normalised form for the duplicate check. Pure: no warehouse,
 * no model.
 *
 * Supported: numbers, strings, NULL/TRUE/FALSE, column references (dotted,
 * double-quoted parts), function calls (`DISTINCT`, `*`, `FILTER (WHERE ...)`),
 * arithmetic, `||`, comparisons, AND/OR/NOT, IS [NOT] NULL, [NOT] IN (...),
 * [NOT] BETWEEN, [NOT] LIKE/ILIKE, CASE, CAST(x AS type), `x::type`, and
 * typed literals (`DATE '2024-01-01'`, `INTERVAL '1 day'`).
 * Refused (a parse error): several statements, comments, subqueries,
 * window functions, nested aggregates, a column outside any aggregate and an
 * expression without an aggregate.
 */

export type MetricAst =
  | { t: 'num'; v: string }
  | { t: 'str'; v: string }
  | { t: 'lit'; v: 'null' | 'true' | 'false' }
  | { t: 'col'; parts: string[] }
  | { t: 'star' }
  | { t: 'fn'; name: string; distinct: boolean; args: MetricAst[]; filter?: MetricAst }
  | { t: 'bin'; op: string; l: MetricAst; r: MetricAst }
  | { t: 'un'; op: string; e: MetricAst }
  | { t: 'is'; e: MetricAst; not: boolean; what: 'null' | 'true' | 'false' }
  | { t: 'in'; e: MetricAst; not: boolean; list: MetricAst[] }
  | { t: 'between'; e: MetricAst; not: boolean; lo: MetricAst; hi: MetricAst }
  | { t: 'like'; op: 'like' | 'ilike'; e: MetricAst; not: boolean; pattern: MetricAst }
  | { t: 'case'; operand?: MetricAst; whens: Array<{ w: MetricAst; then: MetricAst }>; else?: MetricAst }
  | { t: 'cast'; e: MetricAst; type: string }
  | { t: 'typed'; type: string; v: string };

export const AGGREGATE_FUNCTIONS = new Set([
  'sum',
  'avg',
  'count',
  'min',
  'max',
  'stddev',
  'stddev_pop',
  'stddev_samp',
  'variance',
  'var_pop',
  'var_samp',
  'median',
  'count_if',
  'approx_count_distinct',
  'bool_and',
  'bool_or',
]);

/** Words that start a clause a metric expression may not hold. */
const FORBIDDEN_WORDS = new Set([
  'select',
  'from',
  'where',
  'group',
  'having',
  'order',
  'limit',
  'union',
  'over',
  'within',
  'join',
  'insert',
  'update',
  'delete',
  'drop',
  'create',
  'alter',
  'into',
]);

const RESERVED = new Set([
  'and',
  'or',
  'not',
  'is',
  'in',
  'between',
  'like',
  'ilike',
  'case',
  'when',
  'then',
  'else',
  'end',
  'as',
  'distinct',
  'filter',
]);

const TYPED_LITERALS = new Set(['date', 'timestamp', 'time', 'interval']);

export class MetricParseError extends Error {
  /** Short reason, never the expression text. */
  constructor(readonly reason: string) {
    super(reason);
  }
}

interface Token {
  k: 'word' | 'qid' | 'str' | 'num' | 'op';
  v: string;
  /** Where the token stands in the text (`end` exclusive). */
  start: number;
  end: number;
}

/** Where one `FN(args) FILTER (WHERE condition)` stands in the text (ends exclusive). */
export interface FilteredCall {
  name: string;
  /** Number of arguments; `COUNT(*)` has one, the star. */
  args: number;
  star: boolean;
  /** From the first argument (after DISTINCT or ALL) to the end of the last. */
  argStart: number;
  argEnd: number;
  conditionStart: number;
  conditionEnd: number;
  /** After the closing parenthesis of the filter. */
  end: number;
}

/** One column reference in the text: its parts unquoted, and where its last part (the column) stands. */
export interface ColumnSpan {
  parts: string[];
  start: number;
  /** Exclusive. */
  end: number;
}

/** A piece of the text (`end` exclusive). */
export interface TextSpan {
  start: number;
  end: number;
}

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (c === '-' && text[i + 1] === '-') throw new MetricParseError('comment_not_allowed');
    if (c === '/' && text[i + 1] === '*') throw new MetricParseError('comment_not_allowed');
    if (c === ';') throw new MetricParseError('not_a_single_expression');
    if (c === "'") {
      let j = i + 1;
      let v = '';
      for (;;) {
        if (j >= text.length) throw new MetricParseError('unterminated_string');
        if (text[j] === "'") {
          if (text[j + 1] === "'") {
            v += "'";
            j += 2;
            continue;
          }
          break;
        }
        v += text[j];
        j += 1;
      }
      out.push({ k: 'str', v, start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let v = '';
      for (;;) {
        if (j >= text.length) throw new MetricParseError('unterminated_identifier');
        if (text[j] === '"') {
          if (text[j + 1] === '"') {
            v += '"';
            j += 2;
            continue;
          }
          break;
        }
        v += text[j];
        j += 1;
      }
      if (!v) throw new MetricParseError('empty_identifier');
      out.push({ k: 'qid', v, start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (num) {
      out.push({ k: 'num', v: num[0], start: i, end: i + num[0].length });
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(text.slice(i));
    if (word) {
      out.push({ k: 'word', v: word[0], start: i, end: i + word[0].length });
      i += word[0].length;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (['::', '<=', '>=', '<>', '!=', '||'].includes(two)) {
      out.push({ k: 'op', v: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if ('(),.+-*/%=<>'.includes(c)) {
      out.push({ k: 'op', v: c, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    throw new MetricParseError('unexpected_character');
  }
  return out;
}

class Parser {
  private i = 0;
  /** Every call with a FILTER clause, in the order they end. */
  readonly filtered: FilteredCall[] = [];
  /** Every column reference, in the order it stands in the text. */
  readonly columns: ColumnSpan[] = [];
  /** Where a node stands, with the brackets around it. Only nodes of `or`, `unary` and `postfix`: operands, arguments, conditions. */
  readonly spans = new Map<MetricAst, TextSpan>();
  constructor(private readonly toks: Token[]) {}

  /** Records that `node` is the text from the token at `from` to the last one read. */
  private mark(node: MetricAst, from: number): MetricAst {
    this.spans.set(node, { start: this.toks[from].start, end: this.toks[this.i - 1].end });
    return node;
  }

  private peek(offset = 0): Token | undefined {
    return this.toks[this.i + offset];
  }
  private isWord(w: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t?.k === 'word' && t.v.toLowerCase() === w;
  }
  private isOp(o: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t?.k === 'op' && t.v === o;
  }
  private eatWord(w: string): boolean {
    if (this.isWord(w)) {
      this.i += 1;
      return true;
    }
    return false;
  }
  private eatOp(o: string): boolean {
    if (this.isOp(o)) {
      this.i += 1;
      return true;
    }
    return false;
  }
  private expectOp(o: string): void {
    if (!this.eatOp(o)) throw new MetricParseError(this.peek() ? `expected_${o}` : 'unexpected_end');
  }
  private expectWord(w: string): void {
    if (!this.eatWord(w)) throw new MetricParseError(this.peek() ? `expected_${w}` : 'unexpected_end');
  }

  parse(): MetricAst {
    if (this.toks.length === 0) throw new MetricParseError('empty_expression');
    const e = this.or();
    if (this.i < this.toks.length) throw new MetricParseError('unexpected_token');
    return e;
  }

  private or(): MetricAst {
    const from = this.i;
    let l = this.and();
    while (this.eatWord('or')) l = { t: 'bin', op: 'or', l, r: this.and() };
    return this.mark(l, from);
  }
  private and(): MetricAst {
    let l = this.not();
    while (this.eatWord('and')) l = { t: 'bin', op: 'and', l, r: this.not() };
    return l;
  }
  private not(): MetricAst {
    if (this.eatWord('not')) return { t: 'un', op: 'not', e: this.not() };
    return this.comparison();
  }
  private comparison(): MetricAst {
    const e = this.additive();
    for (const op of ['=', '<>', '!=', '<=', '>=', '<', '>']) {
      if (this.eatOp(op)) return { t: 'bin', op: op === '!=' ? '<>' : op, l: e, r: this.additive() };
    }
    if (this.eatWord('is')) {
      const not = this.eatWord('not');
      for (const what of ['null', 'true', 'false'] as const) if (this.eatWord(what)) return { t: 'is', e, not, what };
      throw new MetricParseError('expected_null');
    }
    const not = this.isWord('not') && (this.isWord('in', 1) || this.isWord('between', 1) || this.isWord('like', 1) || this.isWord('ilike', 1));
    if (not) this.i += 1;
    if (this.eatWord('in')) {
      this.expectOp('(');
      if (this.isWord('select')) throw new MetricParseError('subquery_not_allowed');
      const list = [this.or()];
      while (this.eatOp(',')) list.push(this.or());
      this.expectOp(')');
      return { t: 'in', e, not, list };
    }
    if (this.eatWord('between')) {
      const lo = this.additive();
      this.expectWord('and');
      return { t: 'between', e, not, lo, hi: this.additive() };
    }
    for (const op of ['like', 'ilike'] as const) {
      if (this.eatWord(op)) return { t: 'like', op, e, not, pattern: this.additive() };
    }
    if (not) throw new MetricParseError('unexpected_token');
    return e;
  }
  private additive(): MetricAst {
    let l = this.mult();
    for (;;) {
      const op = ['+', '-', '||'].find((o) => this.isOp(o));
      if (!op) return l;
      this.i += 1;
      l = { t: 'bin', op, l, r: this.mult() };
    }
  }
  private mult(): MetricAst {
    let l = this.unary();
    for (;;) {
      const op = ['*', '/', '%'].find((o) => this.isOp(o));
      if (!op) return l;
      this.i += 1;
      l = { t: 'bin', op, l, r: this.unary() };
    }
  }
  private unary(): MetricAst {
    const from = this.i;
    if (this.eatOp('-')) return this.mark({ t: 'un', op: '-', e: this.unary() }, from);
    if (this.eatOp('+')) return this.unary();
    return this.postfix();
  }
  private postfix(): MetricAst {
    const from = this.i;
    let e = this.mark(this.primary(), from);
    while (this.eatOp('::')) e = this.mark({ t: 'cast', e, type: this.typeName() }, from);
    return e;
  }
  private typeName(): string {
    const words: string[] = [];
    while (this.peek()?.k === 'word' && !RESERVED.has(this.peek()!.v.toLowerCase()) && !FORBIDDEN_WORDS.has(this.peek()!.v.toLowerCase())) {
      words.push(this.peek()!.v.toLowerCase());
      this.i += 1;
      if (!['double', 'character', 'timestamp', 'time'].includes(words[words.length - 1]) && !['precision', 'varying', 'with', 'without', 'zone'].includes(this.peek()?.v?.toLowerCase() ?? '')) break;
    }
    if (words.length === 0) throw new MetricParseError('expected_type');
    let type = words.join(' ');
    if (this.eatOp('(')) {
      const nums: string[] = [];
      do {
        const t = this.peek();
        if (t?.k !== 'num') throw new MetricParseError('expected_type');
        nums.push(t.v);
        this.i += 1;
      } while (this.eatOp(','));
      this.expectOp(')');
      type += `(${nums.join(',')})`;
    }
    return type;
  }
  private primary(): MetricAst {
    const t = this.peek();
    if (!t) throw new MetricParseError('unexpected_end');
    if (t.k === 'num') {
      this.i += 1;
      return { t: 'num', v: t.v };
    }
    if (t.k === 'str') {
      this.i += 1;
      return { t: 'str', v: t.v };
    }
    if (this.eatOp('(')) {
      if (this.isWord('select') || this.isWord('with')) throw new MetricParseError('subquery_not_allowed');
      const e = this.or();
      this.expectOp(')');
      return e;
    }
    if (t.k === 'op') throw new MetricParseError('unexpected_token');
    const word = t.k === 'word' ? t.v.toLowerCase() : null;
    if (word !== null) {
      if (FORBIDDEN_WORDS.has(word)) throw new MetricParseError(word === 'over' ? 'window_not_allowed' : 'clause_not_allowed');
      if (word === 'null' || word === 'true' || word === 'false') {
        this.i += 1;
        return { t: 'lit', v: word };
      }
      if (word === 'case') return this.caseExpr();
      if (word === 'cast' && this.isOp('(', 1)) {
        this.i += 2;
        const e = this.or();
        this.expectWord('as');
        const type = this.typeName();
        this.expectOp(')');
        return { t: 'cast', e, type };
      }
      if (TYPED_LITERALS.has(word) && this.peek(1)?.k === 'str') {
        this.i += 2;
        return { t: 'typed', type: word, v: this.toks[this.i - 1].v };
      }
      if (RESERVED.has(word)) throw new MetricParseError('unexpected_token');
    }
    // Identifier chain or function call
    const parts = [t.v];
    this.i += 1;
    while (this.isOp('.') && (this.peek(1)?.k === 'word' || this.peek(1)?.k === 'qid')) {
      parts.push(this.toks[this.i + 1].v);
      this.i += 2;
    }
    if (this.isOp('.')) throw new MetricParseError('unexpected_token');
    if (this.isOp('(') && t.k === 'word') {
      if (parts.length > 1) throw new MetricParseError('qualified_function_not_allowed');
      return this.call(parts[0].toLowerCase());
    }
    const last = this.toks[this.i - 1];
    this.columns.push({ parts, start: last.start, end: last.end });
    return { t: 'col', parts };
  }
  private call(name: string): MetricAst {
    this.expectOp('(');
    if (this.isWord('select') || this.isWord('with')) throw new MetricParseError('subquery_not_allowed');
    let distinct = false;
    const args: MetricAst[] = [];
    let argStart = this.peek()?.start ?? 0;
    if (this.isOp('*') && this.isOp(')', 1)) {
      this.i += 1;
      args.push({ t: 'star' });
    } else if (!this.isOp(')')) {
      distinct = this.eatWord('distinct');
      if (!distinct) this.eatWord('all');
      argStart = this.peek()?.start ?? argStart;
      args.push(this.or());
      while (this.eatOp(',')) args.push(this.or());
    }
    const argEnd = this.toks[this.i - 1].end;
    this.expectOp(')');
    let filter: MetricAst | undefined;
    if (this.isWord('filter') && this.isOp('(', 1)) {
      this.i += 2;
      this.expectWord('where');
      const conditionStart = this.peek()?.start ?? 0;
      filter = this.or();
      const conditionEnd = this.toks[this.i - 1].end;
      this.expectOp(')');
      this.filtered.push({
        name,
        args: args.length,
        star: args[0]?.t === 'star',
        argStart,
        argEnd,
        conditionStart,
        conditionEnd,
        end: this.toks[this.i - 1].end,
      });
    }
    if (this.isWord('over')) throw new MetricParseError('window_not_allowed');
    if (this.isWord('within')) throw new MetricParseError('ordered_set_not_allowed');
    return { t: 'fn', name, distinct, args, ...(filter ? { filter } : {}) };
  }
  private caseExpr(): MetricAst {
    this.i += 1;
    const operand = this.isWord('when') ? undefined : this.or();
    const whens: Array<{ w: MetricAst; then: MetricAst }> = [];
    while (this.eatWord('when')) {
      const w = this.or();
      this.expectWord('then');
      whens.push({ w, then: this.or() });
    }
    if (whens.length === 0) throw new MetricParseError('expected_when');
    const elseExpr = this.eatWord('else') ? this.or() : undefined;
    this.expectWord('end');
    return { t: 'case', ...(operand ? { operand } : {}), whens, ...(elseExpr ? { else: elseExpr } : {}) };
  }
}

/** Children of a node, in order. */
export function childrenOf(n: MetricAst): MetricAst[] {
  switch (n.t) {
    case 'fn':
      return [...n.args, ...(n.filter ? [n.filter] : [])];
    case 'bin':
      return [n.l, n.r];
    case 'un':
    case 'is':
    case 'cast':
      return [n.e];
    case 'in':
      return [n.e, ...n.list];
    case 'between':
      return [n.e, n.lo, n.hi];
    case 'like':
      return [n.e, n.pattern];
    case 'case':
      return [...(n.operand ? [n.operand] : []), ...n.whens.flatMap((w) => [w.w, w.then]), ...(n.else ? [n.else] : [])];
    default:
      return [];
  }
}

export function isAggregate(n: MetricAst): n is Extract<MetricAst, { t: 'fn' }> {
  return n.t === 'fn' && AGGREGATE_FUNCTIONS.has(n.name);
}

/** Every column reference under `n`. */
export function columnsOf(n: MetricAst): Array<Extract<MetricAst, { t: 'col' }>> {
  if (n.t === 'col') return [n];
  return childrenOf(n).flatMap(columnsOf);
}

/** Every aggregate call in the expression (outermost first). */
export function aggregatesOf(n: MetricAst): Array<Extract<MetricAst, { t: 'fn' }>> {
  if (isAggregate(n)) return [n];
  return childrenOf(n).flatMap(aggregatesOf);
}

function checkStructure(n: MetricAst, insideAggregate: boolean): void {
  if (isAggregate(n)) {
    if (insideAggregate) throw new MetricParseError('nested_aggregate');
    if (n.args.length === 0) throw new MetricParseError('aggregate_without_argument');
    if (n.args.some((a) => a.t === 'star') && n.name !== 'count') throw new MetricParseError('unexpected_token');
    for (const c of childrenOf(n)) if (c.t !== 'star') checkStructure(c, true);
    return;
  }
  if (n.t === 'col' && !insideAggregate) throw new MetricParseError('column_outside_aggregate');
  if (n.t === 'star') throw new MetricParseError('unexpected_token');
  for (const c of childrenOf(n)) checkStructure(c, insideAggregate);
}

/**
 * Parse a metric expression. Throws `MetricParseError` with a short reason
 * (never the text) when it is not one aggregate expression.
 */
export function parseMetricExpression(text: string): MetricAst {
  return parseMetricWithFilters(text).ast;
}

/** `parseMetricExpression`, with where each FILTER clause stands in the text (#563). */
export function parseMetricWithFilters(text: string): { ast: MetricAst; filtered: FilteredCall[] } {
  const { ast, filtered } = parseMetricWithSpans(text);
  return { ast, filtered };
}

/** `parseMetricExpression`, with where the operands, arguments and conditions stand in the text (#883). */
export function parseMetricWithSpans(text: string): { ast: MetricAst; filtered: FilteredCall[]; spans: ReadonlyMap<MetricAst, TextSpan> } {
  const parser = new Parser(tokenize(String(text ?? '')));
  const ast = parser.parse();
  if (aggregatesOf(ast).length === 0) throw new MetricParseError('no_aggregate');
  checkStructure(ast, false);
  return { ast, filtered: parser.filtered, spans: parser.spans };
}

/** Where each column reference of a metric expression stands (#584). Throws as `parseMetricExpression` does. */
export function metricColumnSpans(text: string): ColumnSpan[] {
  const parser = new Parser(tokenize(String(text ?? '')));
  checkStructure(parser.parse(), false);
  return parser.columns;
}

/** Parse without throwing. */
export function tryParseMetricExpression(text: string): { ast: MetricAst } | { error: string } {
  try {
    return { ast: parseMetricExpression(text) };
  } catch (error) {
    if (error instanceof MetricParseError) return { error: error.reason };
    return { error: 'parse_failed' };
  }
}

/**
 * The normalised form of an expression for the duplicate check: lower-case
 * keywords and functions, one spelling per operator, every column through
 * `resolveColumn` (so `schema.orders.id` and `orders.id` are the same),
 * no whitespace differences. Strings keep their case.
 */
export function normaliseMetricAst(n: MetricAst, resolveColumn: (parts: string[]) => string): string {
  const r = (x: MetricAst) => normaliseMetricAst(x, resolveColumn);
  switch (n.t) {
    case 'num':
      return String(Number(n.v));
    case 'str':
      return `'${n.v.replace(/'/g, "''")}'`;
    case 'lit':
      return n.v;
    case 'col':
      return resolveColumn(n.parts);
    case 'star':
      return '*';
    case 'fn':
      return `${n.name}(${n.distinct ? 'distinct ' : ''}${n.args.map(r).join(',')})${n.filter ? ` filter(where ${r(n.filter)})` : ''}`;
    case 'bin':
      return `(${r(n.l)} ${n.op} ${r(n.r)})`;
    case 'un':
      return n.op === 'not' ? `(not ${r(n.e)})` : `(-${r(n.e)})`;
    case 'is':
      return `(${r(n.e)} is ${n.not ? 'not ' : ''}${n.what})`;
    case 'in':
      return `(${r(n.e)} ${n.not ? 'not ' : ''}in (${n.list.map(r).join(',')}))`;
    case 'between':
      return `(${r(n.e)} ${n.not ? 'not ' : ''}between ${r(n.lo)} and ${r(n.hi)})`;
    case 'like':
      return `(${r(n.e)} ${n.not ? 'not ' : ''}${n.op} ${r(n.pattern)})`;
    case 'case':
      return `case${n.operand ? ` ${r(n.operand)}` : ''}${n.whens.map((w) => ` when ${r(w.w)} then ${r(w.then)}`).join('')}${n.else ? ` else ${r(n.else)}` : ''} end`;
    case 'cast':
      return `cast(${r(n.e)} as ${n.type})`;
    case 'typed':
      return `${n.type} '${n.v.replace(/'/g, "''")}'`;
  }
}
