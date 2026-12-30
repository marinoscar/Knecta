/**
 * An attribute without data was left out (BF.6, mode `on`): does the statement
 * have a condition in its place? Pure: no I/O and no model call.
 *
 * `conditionsOf` reads every condition of a statement (WHERE, HAVING, JOIN ON,
 * QUALIFY, an aggregate's FILTER, CASE WHEN and any other comparison) and
 * everything else that drops rows (LIMIT, TOP, a rank, DISTINCT ON, EXCEPT).
 * `filtersOnlyWhatIsKnown` accepts only what the question gives: a value, a
 * stored value the question matched, its period, a filter of the plan that uses
 * words of the question, a cut or an average it asks for, and the first rows
 * only in the order of what it asks for. A calculation may use the columns of
 * the measures it asks for and nothing else (`calculations.ts`). A join on a
 * declared relationship, and an expression of the semantic model written as it
 * is stored, are left alone. Everything else is refused, also what is not known
 * to be a stand-in. Not checked: rows that a join itself drops, and whether a
 * known value is on the right column.
 *
 * Spec: docs/specs/DATA_AGENT.md, "Partial answers and data gaps".
 */
import { load } from 'js-yaml';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { normalizeText, questionTerms, tokenize } from '../../../ontologies/grounding/lexical';
import type { TopologyEdge } from '../../../ontologies/join-paths/join-path-resolver';
import { datasetOfTable, type DatasetTableRef, ident, parseSelect, readStatement, type SqlDialect, subqueryAst } from '../../../common/sql/sql-analysis';
import { evaluateDate } from '../utils/date-expression';
import { meaningfulTokens } from '../utils/filter-probe';
import { namesPeriod } from '../utils/question-period';
import { askedWindows, numbersIn } from './asked-terms';
import { calculationsOf, type OrderKey, orderOf, outputNames } from './calculations';
import type { PartialAnswer } from './partial-answer';
import {
  ARITHMETIC,
  basisOf,
  children,
  columnName,
  columnsIn,
  derivedColumns,
  fromItems,
  functionName,
  isLiteral,
  isNode,
  isSelect,
  isUnitOf,
  type Node,
  NOW,
  orderNodes,
  qualifierOf,
  RANKS,
  readRelations,
  type StoredExpression,
  storedExpressions,
  TooMuchToReadError,
  walkStatement,
  windowOrder,
} from './statement-nodes';

/** One literal of a condition, with the columns it is compared with, or something else that drops rows. */
export interface ConditionLiteral {
  /**
   * `day`: a date counted from today. `empty`: IS NULL or IS NOT NULL.
   * `rank`, `limit`: the first rows of an order. `average`: compared with one.
   * `calculation`: columns calculated with each other or with a number.
   * `other`: no value says what it keeps.
   */
  kind: 'text' | 'number' | 'boolean' | 'interval' | 'day' | 'empty' | 'rank' | 'limit' | 'average' | 'calculation' | 'other';
  value: string;
  columns: string[];
  /** The part of a date a number is compared with. */
  part?: DatePart;
  /** `day`: the literals it is written with. */
  parts?: ConditionLiteral[];
  /** `rank`, `limit`: the orders the rows are taken in. */
  orders?: OrderKey[][];
  /** `calculation`: the numbers it adds or takes away. */
  numbers?: number[];
}

type DatePart = 'year' | 'quarter' | 'month';

/** What a statement is read with. */
export interface ReadWith {
  /** The run's day, ISO. */
  today?: string;
  databaseType?: string;
  datasets?: readonly DatasetTableRef[];
  /** Expressions of the semantic model the question names; a field's has the dataset it belongs to. */
  expressions?: readonly StoredExpression[];
  /** Expressions of the measures the question asks for: a calculation may be one of them as it is stored. */
  formulas?: readonly StoredExpression[];
  /** The declared relationships: two columns that are equal must be one. Without them any two columns of two tables are a join. */
  relationships?: ReadonlyArray<Pick<TopologyEdge, 'fromDataset' | 'toDataset' | 'fromColumns' | 'toColumns' | 'crossSource'>>;
}

/** A value of an earlier step: that step is checked itself. */
export const STEP_VALUE = /\{\{[^{}]*\}\}/g;
const CONDITIONS = ['where', 'having', 'on', 'qualify', 'cond'];
const LOGICAL = new Set(['AND', 'OR', 'NOT']);
/** Functions whose argument is a condition, or a value compared with the others. */
const CONDITIONAL = new Set(['IF', 'IFF', 'IIF', 'DECODE', 'COUNT_IF', 'COUNTIF', 'SUMIF', 'NULLIF']);
/** Of those, the ones whose first argument is a condition of its own. */
const IFS = new Set(['IF', 'IFF', 'IIF', 'COUNT_IF', 'COUNTIF']);
/** Most steps of one reading: CTEs that build on each other can need many times their own size. */
const MAX_STEPS = 100_000;
const AVERAGES = new Set(['AVG', 'MEDIAN']);

/** A constant as SQL text, for the reader of date expressions; null for a form it is not needed for. */
function textOf(node: unknown): string | null {
  if (!isNode(node)) return null;
  const all = (nodes: unknown[], join: string): string | null => {
    const texts = nodes.map(textOf);
    return texts.includes(null) ? null : texts.join(join);
  };
  if (node.type === 'binary_expr' && (node.operator === '+' || node.operator === '-')) {
    const text = all([node.left, node.right], ` ${node.operator} `);
    return text && `(${text})`;
  }
  if (node.type === 'interval') {
    const amount = isNode(node.expr) ? node.expr.value : node.value;
    return amount === undefined ? null : `INTERVAL '${amount}${node.unit ? ` ${node.unit}` : ''}'`;
  }
  if (node.type === 'extract') {
    const source = textOf(node.args?.source);
    return source && `EXTRACT(${node.args.field} FROM ${source})`;
  }
  if (node.type === 'cast') {
    const inner = textOf(node.expr);
    const type = Array.isArray(node.target) ? node.target[0]?.dataType : null;
    return inner && type ? `CAST(${inner} AS ${type})` : null;
  }
  const name = functionName(node);
  if (name && node.type === 'function') {
    const args = Array.isArray(node.args?.value) ? node.args.value : [];
    if (args.length === 0) return NOW.test(name) ? (name.startsWith('CURRENT_') ? name : `${name}()`) : null;
    const texts = args.map((a: unknown) => (isUnitOf(name, a) ? columnName(a as Node) : textOf(a)));
    return texts.includes(null) ? null : `${name}(${texts.join(', ')})`;
  }
  if (!isLiteral(node)) return null;
  if (typeof node.value === 'number' || node.type === 'number') return node.value < 0 ? `(${node.value})` : String(node.value);
  return typeof node.value === 'string' ? `'${node.value.replace(/'/g, "''")}'` : null;
}

/** What an operand is made of. */
interface Operand {
  columns: string[];
  /** It holds a subquery. */
  subquery: boolean;
  /** It is an aggregate or a window function, or a column of a subquery that is one. */
  computed: 'rank' | 'average' | 'aggregate' | null;
  /** The expressions of the subquery columns it names. */
  derived: Node[];
  /** The ranks it is or holds. */
  ranks: Node[];
}

/** The conditions of a statement; null when it cannot be read for certain, or is too much to read. */
export function conditionsOf(sql: string, dialect: SqlDialect | null, using: ReadWith = {}): ConditionLiteral[] | null {
  try {
    return readConditions(sql, dialect, using);
  } catch (error) {
    if (error instanceof TooMuchToReadError) return null;
    throw error;
  }
}

function readConditions(sql: string, dialect: SqlDialect | null, using: ReadWith): ConditionLiteral[] | null {
  if (!dialect) return null;
  const statement = readStatement(sql.replace(STEP_VALUE, 'NULL'), dialect);
  if (statement.state !== 'agreed') return null;
  const found: ConditionLiteral[] = [];
  const add = (kind: ConditionLiteral['kind'], value: string, columns: string[] = [], more: Partial<ConditionLiteral> = {}) => {
    found.push({ kind, value, columns, ...more });
  };
  const relations = readRelations(statement.root);
  const stored = storedExpressions(statement.root, dialect, using.expressions, using.datasets);
  const formulas = storedExpressions(statement.root, dialect, using.formulas, using.datasets);
  const seen = new Set<unknown>();
  let steps = 0;
  const step = (): void => {
    steps += 1;
    if (steps > MAX_STEPS) throw new TooMuchToReadError();
  };
  const rankOrders = new Map<Node, OrderKey[]>();

  const operandOf = (node: unknown, trail: readonly Node[] = []): Operand => {
    const out: Operand = { columns: [], subquery: false, computed: null, derived: [], ranks: [] };
    const merge = (o: Operand) => {
      out.columns.push(...o.columns);
      out.derived.push(...o.derived);
      out.ranks.push(...o.ranks);
      out.subquery ||= o.subquery;
      out.computed ??= o.computed;
    };
    const walk = (n: unknown, parent: string): void => {
      step();
      if (!isNode(n) || isUnitOf(parent, n)) return;
      const inner = isSelect(n) ? n : subqueryAst(n);
      if (inner) {
        out.subquery = true;
        const [only, second] = Array.isArray(inner.columns) ? inner.columns : [];
        if (!second && AVERAGES.has(functionName(only?.expr ?? {}))) out.computed ??= 'average';
        return;
      }
      if (n.type === 'column_ref') {
        const derived = derivedColumns(n, relations).filter((e) => !trail.includes(e));
        if (derived.length === 0) out.columns.push(columnName(n));
        for (const e of derived) {
          out.derived.push(e);
          merge(operandOf(e, [...trail, ...derived]));
        }
        return;
      }
      const name = functionName(n);
      if (n.type === 'window_func' && RANKS.has(name)) out.ranks.push(n);
      if (n.type === 'window_func') out.computed ??= RANKS.has(name) ? 'rank' : AVERAGES.has(name) ? 'average' : 'aggregate';
      if (n.type === 'aggr_func') out.computed ??= AVERAGES.has(name) ? 'average' : 'aggregate';
      children(n).forEach((c) => walk(c, name || parent));
    };
    walk(node, '');
    return out;
  };

  const partOf = (node: unknown): DatePart | undefined => {
    if (!isNode(node)) return undefined;
    const name = functionName(node);
    const args = Array.isArray(node.args?.value) ? node.args.value : [];
    const unit = node.type === 'extract' ? node.args?.field : /^(?:YEAR|QUARTER|MONTH)$/.test(name) ? name : /^DATE_?PART$/.test(name) ? (args[0]?.value ?? columnName(args[0] ?? {})) : null;
    const lower = String(unit ?? '').toLowerCase();
    return lower === 'year' || lower === 'quarter' || lower === 'month' ? lower : undefined;
  };

  const keys = using.relationships?.filter((e) => !e.crossSource).flatMap((e) => e.fromColumns.map((from, i) => ({ from: end(e.fromDataset, from), to: end(e.toDataset, e.toColumns[i] ?? '') })));
  /** The column of a table one side of a join is, and its dataset: null when a CTE is between, undefined for a table of none. */
  const endOf = (side: Node): { dataset: string | null | undefined; columns: string[] } => {
    const column = side.type === 'cast' ? columnIn(side)! : side;
    const qualifier = qualifierOf(column)!;
    const table = relations.derived.has(qualifier) ? undefined : relations.tables.get(qualifier);
    if (table) return { dataset: datasetOfTable(table, [...(using.datasets ?? [])])?.toLowerCase(), columns: [columnName(column).toLowerCase()] };
    const { columns, dates } = basisOf(column, relations);
    return { dataset: null, columns: [...columns, ...dates] };
  };
  /** Two columns are the key of a declared relationship, both the key to the same dataset, or one column of two CTEs. */
  const isDeclared = (sides: Node[]): boolean => {
    if (!keys) return true;
    const [a, b] = sides.map(endOf);
    if (a.columns.length !== 1 || b.columns.length !== 1 || a.dataset === undefined || b.dataset === undefined) return false;
    if (a.dataset === null && b.dataset === null && a.columns[0] === b.columns[0]) return true;
    const is = (side: typeof a, key: KeyEnd) => side.columns[0] === key.column && (side.dataset === null || side.dataset === key.dataset);
    return keys.some(
      (k) => (is(a, k.from) && is(b, k.to)) || (is(b, k.from) && is(a, k.to)) || (is(a, k.from) && keys.some((o) => is(b, o.from) && o.to.dataset === k.to.dataset && o.to.column === k.to.column)),
    );
  };
  /** `USING (name)`: the same, by the name alone. */
  const isDeclaredName = (name: string, select: Node): boolean =>
    !keys ||
    keys.some((k) => k.from.column === name && (k.to.column === name || keys.some((o) => o !== k && o.from.column === name && o.to.dataset === k.to.dataset && o.to.column === k.to.column))) ||
    fromItems(select).every((item) => relations.derived.has((ident(item.as) ?? ident(item.table) ?? '').toLowerCase()));

  /** The literals of a constant: as one day or number when it is counted from today, else as written. */
  const readConstant = (node: Node, columns: string[], part: DatePart | undefined, trail: readonly Node[]): void => {
    const from = found.length;
    read(node, columns, false, trail);
    if (part) for (const literal of found.slice(from)) literal.part = part;
    const text = isLiteral(node) || !using.today ? null : textOf(node);
    const tokens = text ? meaningfulTokens(text) : [];
    const value = text ? evaluateDate(tokens, 0, tokens.length, { today: using.today!, databaseType: using.databaseType ?? '' }) : null;
    if (value?.kind !== 'date' && value?.kind !== 'number') return;
    const parts = found.splice(from);
    if (value.kind === 'date') add('day', value.day, columns, { parts });
    else add('number', String(value.n), columns, { part, parts });
  };

  /** A comparison: its literals, or what else it keeps rows by. */
  const compare = (node: Node, operator: string, trail: readonly Node[]): void => {
    const right: Node[] = !isNode(node.right) ? [] : node.right.type === 'expr_list' && Array.isArray(node.right.value) ? node.right.value : [node.right];
    const sides = [node.left as unknown, ...right].filter(isNode);
    const operands = sides.map((s) => operandOf(s));
    const columns = operands.flatMap((o) => o.columns);
    if (/^IS\b/.test(operator) && right[0]?.type === 'null') {
      add('empty', operator, columns);
      return;
    }
    if (operands.some((o) => o.subquery)) add(comparesAverage(operands) ? 'average' : 'other', 'subquery', columns);
    const variable = operands.map((o) => o.columns.length > 0 || o.computed !== null);
    if (operands.some((o) => o.subquery) || variable.filter(Boolean).length > 1) {
      if (!operands.some((o) => o.subquery) && !(isJoin(operator, sides, operands) && isDeclared(sides))) add(comparesAverage(operands) ? 'average' : 'other', 'columns', columns);
      sides.forEach((s) => read(s, columns, false, trail));
      return;
    }
    const at = variable.indexOf(true);
    if (at < 0 && sides.length === 2 && sides.every(isLiteral) && String(sides[0].value) === String(sides[1].value)) return;
    const part = partOf(sides[at]);
    const rank = at >= 0 && operands[at].computed === 'rank';
    const from = found.length;
    sides.forEach((side, i) => {
      if (i === at) read(side, columns, false, trail);
      else {
        readConstant(side, columns, part, trail);
        for (const e of operands[i].derived) readConstant(e, columns, part, trail);
      }
    });
    if (rank) {
      const orders = operands[at].ranks.map((r) => rankOrders.get(r) ?? []);
      for (const literal of found.slice(from)) if (literal.kind === 'number') Object.assign(literal, { kind: 'rank', orders });
    }
    // NULL stands for a value of an earlier step, and keeps no row by itself
    if (found.length === from && !sides.some((s, i) => i !== at && s.type === 'null')) add('other', 'no value', columns);
  };

  /**
   * Inside a condition. `truth`: the node is a condition of its own, so a bare
   * column stands for TRUE. `trail`: the columns of CTEs that led here, so one
   * that is made from a column of the same name ends.
   */
  const read = (node: unknown, columns: string[], truth: boolean, trail: readonly Node[] = []): void => {
    step();
    if (!isNode(node)) return;
    if (isSelect(node)) return visit(node);
    if (seen.has(node) && !relations.shared.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) return node.forEach((n) => read(n, columns, truth, trail));
    if (stored.isMetric(node)) return;
    if (node.type === 'column_ref') {
      if (!truth) return;
      const derived = derivedColumns(node, relations).filter((e) => !trail.includes(e));
      if (derived.length > 0) derived.forEach((e) => read(e, columns, true, [...trail, ...derived]));
      else add('boolean', 'true', [columnName(node)]);
      return;
    }
    if (node.type === 'interval') {
      const text = isNode(node.expr) ? node.expr.value : node.value;
      return add('interval', `${text ?? ''} ${node.unit ?? ''}`, columns);
    }
    if (isLiteral(node)) {
      const kind = node.type === 'bool' || node.type === 'boolean' || typeof node.value === 'boolean' ? 'boolean' : node.type === 'number' || node.type === 'bigint' ? 'number' : 'text';
      return add(kind, String(node.value), columns);
    }
    const operator = typeof node.operator === 'string' ? node.operator.toUpperCase() : '';
    if (LOGICAL.has(operator)) return children(node).forEach((c) => read(c, columns, true, trail));
    if (operator && node.type === 'binary_expr' && !ARITHMETIC.has(operator)) return compare(node, operator, trail);
    const name = functionName(node);
    if (NOW.test(name)) return add('interval', 'now', columns);
    const from = found.length;
    if (truth && node.type !== 'case' && operandOf(node).subquery) add('other', 'subquery', operandOf(node).columns);
    for (const key of CONDITIONS) if (isNode(node[key])) read(node[key], [], true, trail);
    if (IFS.has(name)) read(node.args?.value?.[0] ?? node.args?.expr, columns, true, trail);
    for (const child of children(node)) if (!isUnitOf(name, child)) read(child, columns, false, trail);
    if (truth && found.length === from) add('other', name.toLowerCase() || String(node.type), operandOf(node).columns);
  };

  /** Outside conditions: looks for the next one, and for what else drops rows. */
  const visit = (node: unknown): void => {
    if (!isNode(node) || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) return node.forEach(visit);
    if (stored.isMetric(node) || stored.isField(node)) return;
    if (isSelect(node)) readCuts(node);
    const operator = typeof node.operator === 'string' ? node.operator.toUpperCase() : '';
    if (node.type === 'binary_expr' && operator && !ARITHMETIC.has(operator)) {
      seen.delete(node);
      return read(node, [], true);
    }
    const name = functionName(node);
    if (CONDITIONAL.has(name) && !isDivisionGuard(name, node)) {
      seen.delete(node);
      return read(node, [], false);
    }
    for (const key of CONDITIONS) if (isNode(node[key])) read(node[key], [], true);
    children(node).forEach(visit);
  };

  const readCuts = (select: Node): void => {
    const rows: Node[] = Array.isArray(select.limit?.value) ? select.limit.value : [];
    const orders = rows.length > 0 || select.top ? [orderOf(orderNodes(select.orderby), select, relations)] : [];
    if (rows.length > 0) add(isLiteral(rows[0]) && rows.slice(1).every((r) => Number(r.value) === 0) ? 'limit' : 'other', String(rows[0].value ?? ''), [], { orders });
    if (select.top) add(select.top.percent ? 'other' : 'limit', String(ident(select.top.value) ?? select.top.value), [], { orders });
    if (isNode(select.distinct) && /ON/i.test(String(select.distinct.type ?? ''))) add('other', 'distinct on');
    if (typeof select.set_op === 'string' && !/^union/i.test(select.set_op)) add('other', select.set_op);
    for (const item of fromItems(select)) {
      if (/^(union)\b/i.test(String(item.join ?? ''))) continue;
      if (/\b(?:semi|anti|except|intersect|minus|natural)\b/i.test(String(item.join ?? ''))) add('other', String(item.join));
      // Rows that are no table and no query: a list of values, or what a function makes
      if (!ident(item.table) && !subqueryAst(item.expr) && !isSelect(item) && !isNode(item.ast) && item.expr?.type !== 'tables') add('other', 'values');
      const named = Array.isArray(item.using) ? item.using.map((u) => String(ident(u) ?? '').toLowerCase()) : [];
      if (named.some((n) => (relations.columns.get(n) ?? []).some((e) => operandOf(e).columns.length === 0 || operandOf(e).computed))) add('other', 'using');
      else if (named.some((n) => !isDeclaredName(n, select))) add('other', 'using');
    }
  };

  walkStatement(statement.root, (node, select) => {
    step();
    if (node.type === 'window_func' && RANKS.has(functionName(node))) rankOrders.set(node, orderOf(windowOrder(node), select, relations));
    return true;
  });
  visit(statement.root);
  for (const { picks, operator, columns, numbers } of calculationsOf(statement.root, relations, (n) => stored.isMetric(n) || stored.isField(n) || formulas.isMetric(n) || formulas.isField(n))) {
    if (picks) add('other', operator.toLowerCase(), columns);
    else add('calculation', operator, columns, { numbers });
  }
  if (relations.renamed) add('other', 'column names');
  return found.filter((l) => l.kind !== 'empty' || !l.columns.length || !l.columns.every((c) => relations.summed.has(c.toLowerCase())));
}

/** One side is an average, the other is not one. */
const comparesAverage = (operands: Operand[]): boolean => operands.length === 2 && operands.filter((o) => o.computed === 'average').length === 1;

/** A division that stays empty instead of failing: `NULLIF(x, 0)`. */
const isDivisionGuard = (name: string, node: Node): boolean => name === 'NULLIF' && Number(node.args?.value?.[1]?.value) === 0 && node.args.value[1].type === 'number';

interface KeyEnd {
  dataset: string;
  column: string;
}
const end = (dataset: string, column: string): KeyEnd => ({ dataset: dataset.toLowerCase(), column: column.toLowerCase() });

/** The column a side of a comparison is, also inside a cast. */
const columnIn = (n: Node): Node | null => (n.type === 'column_ref' ? n : n.type === 'cast' && isNode(n.expr) ? columnIn(n.expr) : null);

/** `a.id = b.a_id`: two plain columns of two tables, as in a join. */
function isJoin(operator: string, sides: Node[], operands: Operand[]): boolean {
  if (operator !== '=' || sides.length !== 2 || operands.some((o) => o.computed !== null)) return false;
  const tables = sides.map((s) => columnIn(s)).map((c) => c && qualifierOf(c));
  return !!tables[0] && !!tables[1] && tables[0] !== tables[1];
}

// ─── What the question gives ───

function fieldsOf(yaml: string): Array<{ name: string; expression?: any }> {
  try {
    const doc = load(yaml) as any;
    return (Array.isArray(doc?.fields) ? doc.fields : []).filter((f: any) => typeof f?.name === 'string');
  } catch {
    return [];
  }
}

/**
 * The fields of the data a statement returns under their own names, read from
 * the statement itself: never one the model only says it returns, one the
 * statement names itself, or a name that several datasets have.
 */
export function shownFields(statement: { sql: string } | null | undefined, pack: ContextPack | null | undefined, dialect: SqlDialect | null): string[] {
  const read = statement && dialect ? readStatement(statement.sql.replace(STEP_VALUE, 'NULL'), dialect) : null;
  if (read?.state !== 'agreed' || read.root._next) return [];
  const relations = readRelations(read.root);
  const datasets = pack?.datasets ?? [];
  const fields = datasets.flatMap((d) => fieldsOf(d.yaml).map((f) => ({ dataset: d.name, name: f.name.toLowerCase() })));
  return (Array.isArray(read.root.columns) ? read.root.columns : []).flatMap((column: Node) => {
    const expr = column?.expr;
    if (!isNode(expr) || expr.type !== 'column_ref') return [];
    const name = columnName(expr).toLowerCase();
    const of = fields.filter((f) => f.name === name);
    const alias = ident(column.as)?.toLowerCase();
    if (of.length !== 1 || (alias && alias !== name) || derivedColumns(expr, relations).length > 0) return [];
    const qualifier = qualifierOf(expr);
    const table = qualifier && !relations.derived.has(qualifier) ? relations.tables.get(qualifier) : null;
    return table && datasetOfTable(table, datasets) !== of[0].dataset ? [] : [name];
  });
}

/** The names of the columns of a statement, for the check of names; none when it cannot be read, which `conditionsOf` refuses. */
export function namesOf(sql: string, dialect: SqlDialect | null): string[] {
  const read = dialect ? readStatement(sql.replace(STEP_VALUE, 'NULL'), dialect) : null;
  return read?.state === 'agreed' ? outputNames(read.root) : [];
}

const expressionsOf = (field: { expression?: any }): string[] =>
  (Array.isArray(field.expression?.dialects) ? field.expression.dialects : []).flatMap((e: any) => (typeof e?.expression === 'string' ? [e.expression as string] : []));

/**
 * What the measures of the question are in the semantic model: their columns,
 * which a calculation may use, and their formulas. `counts`: one of them is a
 * number of rows. `objects`: metrics, fields ("orders.amount") and datasets.
 */
export function measuresOf(pack: ContextPack | null | undefined, objects: readonly string[], dialect: SqlDialect | null): { columns: string[]; expressions: StoredExpression[]; counts: boolean } {
  const wanted = new Set(objects);
  const metrics = (pack?.metrics ?? []).filter((m) => m.expression && wanted.has(m.name)).map((m) => ({ dataset: null, expression: m.expression }));
  const fields = (pack?.datasets ?? []).flatMap((d) => fieldsOf(d.yaml).filter((f) => wanted.has(`${d.name}.${f.name}`)).map((f) => ({ dataset: d.name, field: f })));
  const expressions: StoredExpression[] = [...metrics, ...fields.flatMap(({ dataset, field }) => expressionsOf(field).map((expression) => ({ dataset, expression })))];
  const columns = new Set(fields.map(({ field }) => field.name.toLowerCase()));
  let counts = (pack?.datasets ?? []).some((d) => wanted.has(d.name));
  for (const { expression } of expressions) {
    const parsed = dialect ? parseSelect(`SELECT ${expression}`, dialect) : null;
    if (!parsed?.parsed) continue;
    for (const column of columnsIn(parsed.root.columns)) columns.add(column.toLowerCase());
    walkStatement(parsed.root, (n) => {
      if (functionName(n) === 'COUNT') counts = true;
      return true;
    });
  }
  return { columns: [...columns], expressions, counts };
}

/**
 * The metrics and calculated fields of the semantic model whose whole name is
 * in the question, without its left-out words: the conditions inside them
 * belong to what was asked for.
 */
export function namedExpressions(pack: ContextPack | null | undefined, partial: PartialAnswer): StoredExpression[] {
  const left = new Set([...partial.phrases, ...(partial.doubtful ?? [])].flatMap(tokenize));
  const said = new Set(contentWords(partial.asked).filter((w) => !left.has(w)));
  const isNamed = (name: string) => tokenize(name).length > 0 && tokenize(name).every((w) => said.has(w));
  const fields = (pack?.datasets ?? []).flatMap((d) =>
    fieldsOf(d.yaml)
      .filter((f) => isNamed(f.name))
      .flatMap((f) => expressionsOf(f).map((expression) => ({ dataset: d.name, expression }))),
  );
  return [...(pack?.metrics ?? []).filter((m) => m.expression && isNamed(m.name)).map((m) => ({ dataset: null, expression: m.expression })), ...fields];
}

/** What a filter may be on, beside the left-out one. */
export interface KnownFilters {
  /** Stored values that words of the question matched, with those words. */
  values: Array<{ phrase: string; value: string }>;
  /** Filters and period of the plan or of the Router's query, as the model wrote them. */
  planFilters: string[];
  timeWindow: string | null;
  /** The run's day, ISO: the period of the question is counted from it. */
  today?: string;
  /** The columns of the measures of the question (`measuresOf`), lower case. */
  measures?: readonly string[];
  /** A measure of the question is a number of rows. */
  counts?: boolean;
}

const contentWords = (text: string): string[] => [...questionTerms(text).tokens];
const isYear = (n: number): boolean => Number.isInteger(n) && n >= 1900 && n <= 2100;

const DATE = /^\s*(\d{4})-\d{1,2}(-\d{1,2})?([ T][\d:.+\-Z ]*)?$/;
/** Units of a date function ("month"), and formats of a date that have a year ("YYYY-MM", "%Y-%m"). */
const DATE_PART = /^(?:day|week|month|quarter|year)s?$|^(?=.*YYYY)(?:YYYY|MM|DD|MON|HH24|HH|MI|SS|IW|Q|[-/. :])+$|^(?=.*%Y)(?:%[A-Za-z]|[-/. :])+$/i;
const MONTHS = [
  ['january', 'enero'], ['february', 'febrero'], ['march', 'marzo'], ['april', 'abril'], ['may', 'mayo'], ['june', 'junio'],
  ['july', 'julio'], ['august', 'agosto'], ['september', 'septiembre'], ['october', 'octubre'], ['november', 'noviembre'], ['december', 'diciembre'],
].map((names) => names.map((name) => tokenize(name)[0]));

/** Words that ask for the first rows of an order. */
const RANKING = new Set(tokenize('top bottom highest lowest largest smallest biggest greatest best worst most least fewest leading mejor mejores peor peores mayor mayores menor menores principal principales primeros primeras'));
const AVERAGE = new Set(tokenize('average mean promedio media'));
const COMPARING = new Set(tokenize('above below over under than exceeding beyond encima debajo superior superiores inferior inferiores sobre bajo que'));
/** Words between that change nothing: "the highest of the". */
const FILLERS = new Set(tokenize('the a an of is are el la los las de del es son y and'));

/** The numbers of the rows the question asks for ("top 10"), or `any` when it asks for the first ones without a number; null when it does not ask. */
function askedRows(asked: string, left: ReadonlySet<string>): { any: boolean; numbers: Set<number> } | null {
  const sequence = tokenize(asked).filter((w) => !FILLERS.has(w));
  const places = sequence.flatMap((w, i) => (RANKING.has(w) && !(w === 'least' && sequence[i - 1] === 'at') && !left.has(w) && !left.has(sequence[i + 1]) && !left.has(sequence[i - 1]) ? [i] : []));
  if (places.length === 0) return null;
  const numbers = places.flatMap((i) => [sequence[i - 1], sequence[i + 1]].flatMap((w) => (w ? numbersIn(w) : [])));
  return { any: numbers.length === 0, numbers: new Set(numbers) };
}

/** Words that ask for a number of rows. */
const COUNTING = new Set(tokenize('number count many cantidad numero cuantos cuantas'));
/** Words after which the thing itself follows, not what it is ordered by: "top regions". */
const TOP = new Set(tokenize('top bottom best worst leading mejores peores principales primeros primeras'));

/** What the first rows are of: "region" in "top 10 regions by revenue". Its name is no order. */
function rankedThings(asked: string): Set<string> {
  const sequence = tokenize(asked).filter((w) => !FILLERS.has(w));
  return new Set(
    sequence.flatMap((w, i) => {
      if (!RANKING.has(w)) return [];
      const numbered = [i - 1, i + 1].some((at) => sequence[at] && numbersIn(sequence[at]).length > 0);
      const next = sequence[i + 1] && numbersIn(sequence[i + 1]).length > 0 ? sequence[i + 2] : sequence[i + 1];
      return next && (numbered || TOP.has(w)) ? [next] : [];
    }),
  );
}

/** Numbers that a calculation may add or take away: a share, a growth rate. */
const NEUTRAL = new Set([0, 1, 100]);

/** "above average", "more than the average": a comparison with one, and not of what is left out. */
function asksAverage(asked: string, left: ReadonlySet<string>): boolean {
  const sequence = tokenize(asked).filter((w) => !FILLERS.has(w));
  return sequence.some((w, i) => AVERAGE.has(w) && COMPARING.has(sequence[i - 1]) && !left.has(sequence[i + 1]) && !left.has(sequence[i - 2]));
}

/** True when every condition of a statement is one the question or the plan gives. */
export function filtersOnlyWhatIsKnown(conditions: readonly ConditionLiteral[], partial: PartialAnswer, known: KnownFilters): boolean {
  const leftOut = [...partial.phrases, ...(partial.doubtful ?? [])];
  const left = new Set(leftOut.flatMap(tokenize));
  const leftNumbers = new Set(leftOut.flatMap(numbersIn));
  const things = new Set(partial.things.flatMap(tokenize));
  const said = new Set(contentWords(partial.asked).filter((w) => !left.has(w)));
  // A filter of the plan counts when it says something of the question besides the things asked for, and nothing left out
  const planned = known.planFilters.filter((f) => {
    const own = contentWords(f);
    return !own.some((w) => left.has(w)) && own.some((w) => said.has(w) && !things.has(w) && !/^\d+$/.test(w));
  });
  const words = new Set([...said, ...planned.flatMap(contentWords)]);
  const values = new Set(known.values.filter((v) => !tokenize(v.phrase).some((w) => left.has(w))).map((v) => normalizeText(v.value)));
  const period = namesPeriod(partial.asked) ? `${partial.asked}\n${known.timeWindow ?? ''}` : null;
  const numbers = new Set([partial.asked, ...planned, period ?? ''].flatMap(numbersIn).filter((n) => !leftNumbers.has(n)));
  const years = [...numbers].filter(isYear);
  // The end of a period is often written as the start of the next year
  const inPeriod = (year: number) => period !== null && (years.length === 0 || years.some((y) => year === y || year === y + 1));
  const periodWords = new Set(period ? tokenize(period) : []);
  const windows = period ? askedWindows(period, known.today) : [];
  const isPeriodPart = (n: number) =>
    period !== null && ((n >= 1 && n <= 12 && MONTHS[n - 1]?.some((m) => periodWords.has(m))) || (n >= 1 && n <= 4 && periodWords.has(`q${n}`)));
  /** The year, quarter or month of a period the question asks for. */
  const isPartOfWindow = (n: number, part: DatePart): boolean =>
    windows.some(({ from, to }) => {
      const of = (day: string) => {
        const month = Number(day.slice(5, 7));
        return part === 'year' ? Number(day.slice(0, 4)) : part === 'month' ? month : Math.ceil(month / 3);
      };
      return (part === 'year' || from.slice(0, 4) === to.slice(0, 4)) && n >= of(from) && n <= of(to);
    });
  const rows = askedRows(partial.asked, left);

  const measures = new Set(known.measures ?? []);
  const isNamed = (column: string) => contentWords(column).length > 0 && contentWords(column).every((w) => said.has(w));
  const ranked = rankedThings(partial.asked);
  const countsAsked = known.counts || measures.size === 0 || tokenize(partial.asked).some((w) => COUNTING.has(w));
  /** The order rests on what the question asks for: a measure, a column it names, or a count it is shown. */
  const isAsked = ({ columns, counts, shown }: OrderKey) =>
    columns.length > 0 ? columns.every((c) => measures.has(c) || (isNamed(c) && !contentWords(c).every((w) => ranked.has(w)))) : counts && shown && countsAsked;
  const inAskedOrder = (orders: readonly OrderKey[][] = []) => orders.length > 0 && orders.every(([first, ...ties]) => first && isAsked(first) && ties.every((k) => k.shown || isAsked(k)));

  const isKnown = ({ kind, value, columns, part, parts, orders, numbers: added }: ConditionLiteral): boolean => {
    switch (kind) {
      case 'other':
        return false;
      case 'average':
        return asksAverage(partial.asked, left);
      case 'rank':
      case 'limit':
        return rows !== null && (rows.any || rows.numbers.has(Number(value))) && inAskedOrder(orders);
      case 'calculation':
        return columns.every((c) => measures.has(c) || isNamed(c)) && (added ?? []).every((n) => NEUTRAL.has(n) || numbers.has(n));
      case 'interval':
        return period !== null;
      case 'day':
        // A day counted from today is one of the ends of the period that was asked for, when code can tell them
        return windows.length > 0 ? windows.some((w) => w.ends.has(value)) : period !== null && (parts ?? []).every(isKnown);
      case 'boolean':
      case 'empty':
        return columns.length > 0 && columns.every(isNamed);
    }
    if (kind === 'text' && values.has(normalizeText(value))) return true;
    const number = value.trim() === '' ? NaN : Number(value);
    if (!Number.isNaN(number)) {
      if (part && isPartOfWindow(number, part)) return true;
      return numbers.has(number) || isPeriodPart(number) || (isYear(number) && period !== null && years.length > 0 && inPeriod(number));
    }
    if (kind === 'number') return false;
    const own = contentWords(value);
    if (own.length > 0 && own.every((w) => words.has(w))) return true;
    const date = DATE.exec(value);
    return date ? inPeriod(Number(date[1])) : period !== null && DATE_PART.test(value.trim());
  };
  return conditions.every(isKnown);
}
