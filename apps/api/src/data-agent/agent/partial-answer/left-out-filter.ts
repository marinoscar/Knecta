/**
 * An attribute without data was left out (BF.6, mode `on`): does the statement
 * have a condition in its place? Pure: no I/O and no model call.
 *
 * `conditionsOf` reads every condition of a statement (WHERE, HAVING, JOIN ON,
 * QUALIFY, an aggregate's FILTER, CASE WHEN and any other comparison) and
 * everything else that drops rows (LIMIT, TOP, a rank, DISTINCT ON, EXCEPT).
 * `filtersOnlyWhatIsKnown` accepts only what the question gives: a value, a
 * stored value the question matched, its period, a filter of the plan that uses
 * words of the question, a cut or an average it asks for. A join on two columns
 * of two tables, and an expression of the semantic model written as it is
 * stored, are left alone. Everything else is refused, also what is not known to
 * be a stand-in. Not checked: rows that a join itself drops, and whether a
 * known value is on the right column.
 *
 * Spec: docs/specs/DATA_AGENT.md, "Partial answers and data gaps".
 */
import { load } from 'js-yaml';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { normalizeText, questionTerms, tokenize } from '../../../ontologies/grounding/lexical';
import { datasetOfTable, type DatasetTableRef, ident, parseSelect, readStatement, type SqlDialect, subqueryAst } from '../sql/sql-analysis';
import { evaluateDate } from '../utils/date-expression';
import { meaningfulTokens } from '../utils/filter-probe';
import { namesPeriod } from '../utils/question-period';
import { askedWindows, numbersIn } from './asked-terms';
import type { PartialAnswer } from './partial-answer';

/** One literal of a condition, with the columns it is compared with, or something else that drops rows. */
export interface ConditionLiteral {
  /**
   * `day`: a date counted from today. `empty`: IS NULL or IS NOT NULL.
   * `rank`, `limit`: the first rows of an order. `average`: compared with one.
   * `other`: no value says what it keeps.
   */
  kind: 'text' | 'number' | 'boolean' | 'interval' | 'day' | 'empty' | 'rank' | 'limit' | 'average' | 'other';
  value: string;
  columns: string[];
  /** The part of a date a number is compared with. */
  part?: DatePart;
  /** `day`: the literals it is written with. */
  parts?: ConditionLiteral[];
}

type DatePart = 'year' | 'quarter' | 'month';

/** What a statement is read with. */
export interface ReadWith {
  /** The run's day, ISO. */
  today?: string;
  databaseType?: string;
  datasets?: readonly DatasetTableRef[];
  /** Expressions of the semantic model the question names; a field's has the dataset it belongs to. */
  expressions?: ReadonlyArray<{ dataset: string | null; expression: string }>;
}

/** A value of an earlier step: that step is checked itself. */
const STEP_VALUE = /\{\{[^{}]*\}\}/g;
/** Nodes with a `value` that is no literal of the statement. */
const NOT_LITERAL = new Set(['null', 'default', 'origin', 'star']);
const CONDITIONS = ['where', 'having', 'on', 'qualify', 'cond'];
const LOGICAL = new Set(['AND', 'OR', 'NOT']);
const ARITHMETIC = new Set(['+', '-', '*', '/', '%', '||', '->', '->>', 'DIV', 'MOD']);
/** Functions whose argument is a condition, or a value compared with the others. */
const CONDITIONAL = new Set(['IF', 'IFF', 'IIF', 'DECODE', 'COUNT_IF', 'COUNTIF', 'SUMIF', 'NULLIF']);
const RANKS = new Set(['ROW_NUMBER', 'RANK', 'DENSE_RANK']);
const AVERAGES = new Set(['AVG', 'MEDIAN']);
const AGGREGATES = new Set(['SUM', 'COUNT', 'MIN', 'MAX', 'AVG']);
const NOW = /^(?:CURRENT_DATE|CURDATE|TODAY|CURRENT_TIMESTAMP|NOW|GETDATE|GETUTCDATE|SYSDATE|SYSDATETIME|SYSTIMESTAMP|LOCALTIMESTAMP)$/;
const DATE_FUNCTION = /^(?:DATE|TIME|LAST_DAY|TRUNC|EXTRACT|ADD_MONTHS|EOMONTH)/;
const UNIT = /^(?:day|week|month|quarter|year)s?$/i;

type Node = Record<string, any>;
const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null;
const children = (node: Node): Node[] => Object.values(node).filter(isNode);
const isSelect = (node: Node): boolean => node.type === 'select';

/** The name of a column reference, whatever the grammar makes of it. */
function columnName(node: Node): string {
  const column = node.column;
  const name = isNode(column) ? column.expr?.value ?? column.value : column;
  return typeof name === 'string' ? name : '';
}
const qualifierOf = (node: Node): string | null => ident(node.table)?.toLowerCase() ?? null;

function functionName(node: Node): string {
  if (node.type === 'aggr_func' || node.type === 'window_func') return String(ident(node.name) ?? '').toUpperCase();
  if (node.type !== 'function') return '';
  const parts = isNode(node.name) && Array.isArray(node.name.name) ? node.name.name : [node.name];
  return String(ident(parts[parts.length - 1]) ?? '').toUpperCase();
}

const isLiteral = (node: Node): boolean => ['string', 'number', 'boolean', 'bigint'].includes(typeof node.value) && !NOT_LITERAL.has(node.type);
/** `day` in `DATEADD(day, …)`, which a grammar reads as a column. */
const isUnitOf = (parent: string, node: unknown): boolean => DATE_FUNCTION.test(parent) && isNode(node) && node.type === 'column_ref' && !qualifierOf(node) && UNIT.test(columnName(node));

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
}

/** The conditions of a statement; null when it cannot be read for certain. */
export function conditionsOf(sql: string, dialect: SqlDialect | null, using: ReadWith = {}): ConditionLiteral[] | null {
  if (!dialect) return null;
  const statement = readStatement(sql.replace(STEP_VALUE, 'NULL'), dialect);
  if (statement.state !== 'agreed') return null;
  const found: ConditionLiteral[] = [];
  const add = (kind: ConditionLiteral['kind'], value: string, columns: string[] = [], more: Partial<ConditionLiteral> = {}) => {
    found.push({ kind, value, columns, ...more });
  };
  const relations = readRelations(statement.root);
  const stored = storedExpressions(statement.root, dialect, using);
  const seen = new Set<unknown>();

  /** What a column of a subquery or CTE is there; nothing for a column of a table. */
  const derivedOf = (ref: Node): Node[] => {
    const qualifier = qualifierOf(ref);
    if (qualifier && relations.tables.has(qualifier) && !relations.derived.has(qualifier)) return [];
    return (relations.columns.get(columnName(ref).toLowerCase()) ?? []).filter((e) => e !== ref);
  };
  const operandOf = (node: unknown, trail: readonly Node[] = []): Operand => {
    const out: Operand = { columns: [], subquery: false, computed: null, derived: [] };
    const merge = (o: Operand) => {
      out.columns.push(...o.columns);
      out.derived.push(...o.derived);
      out.subquery ||= o.subquery;
      out.computed ??= o.computed;
    };
    const walk = (n: unknown, parent: string): void => {
      if (!isNode(n) || isUnitOf(parent, n)) return;
      const inner = isSelect(n) ? n : subqueryAst(n);
      if (inner) {
        out.subquery = true;
        const [only, second] = Array.isArray(inner.columns) ? inner.columns : [];
        if (!second && AVERAGES.has(functionName(only?.expr ?? {}))) out.computed ??= 'average';
        return;
      }
      if (n.type === 'column_ref') {
        const derived = derivedOf(n).filter((e) => !trail.includes(e));
        if (derived.length === 0) out.columns.push(columnName(n));
        for (const e of derived) {
          out.derived.push(e);
          merge(operandOf(e, [...trail, ...derived]));
        }
        return;
      }
      const name = functionName(n);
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

  /** The literals of a constant: as one day or number when it is counted from today, else as written. */
  const readConstant = (node: Node, columns: string[], part: DatePart | undefined): void => {
    const from = found.length;
    read(node, columns, false);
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
  const compare = (node: Node, operator: string): void => {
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
      if (!operands.some((o) => o.subquery) && !isJoin(operator, sides, operands)) add(comparesAverage(operands) ? 'average' : 'other', 'columns', columns);
      sides.forEach((s) => read(s, columns, false));
      return;
    }
    const at = variable.indexOf(true);
    if (at < 0 && sides.length === 2 && sides.every(isLiteral) && String(sides[0].value) === String(sides[1].value)) return;
    const part = partOf(sides[at]);
    const rank = at >= 0 && operands[at].computed === 'rank';
    const from = found.length;
    sides.forEach((side, i) => {
      if (i === at) read(side, columns, false);
      else {
        readConstant(side, columns, part);
        for (const e of operands[i].derived) readConstant(e, columns, part);
      }
    });
    if (rank) for (const literal of found.slice(from)) if (literal.kind === 'number') literal.kind = 'rank';
    // NULL stands for a value of an earlier step, and keeps no row by itself
    if (found.length === from && !sides.some((s, i) => i !== at && s.type === 'null')) add('other', 'no value', columns);
  };

  /** Inside a condition. `truth`: the node is a condition of its own, so a bare column stands for TRUE. */
  const read = (node: unknown, columns: string[], truth: boolean): void => {
    if (!isNode(node)) return;
    if (isSelect(node)) return visit(node);
    if (seen.has(node) && !relations.shared.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) return node.forEach((n) => read(n, columns, truth));
    if (stored.isMetric(node)) return;
    if (node.type === 'column_ref') {
      if (!truth) return;
      const derived = derivedOf(node);
      if (derived.length > 0) derived.forEach((e) => read(e, columns, true));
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
    if (LOGICAL.has(operator)) return children(node).forEach((c) => read(c, columns, true));
    if (operator && node.type === 'binary_expr' && !ARITHMETIC.has(operator)) return compare(node, operator);
    const name = functionName(node);
    if (NOW.test(name)) return add('interval', 'now', columns);
    const from = found.length;
    if (truth && node.type !== 'case' && operandOf(node).subquery) add('other', 'subquery', operandOf(node).columns);
    for (const key of CONDITIONS) if (isNode(node[key])) read(node[key], [], true);
    for (const child of children(node)) if (!isUnitOf(name, child)) read(child, columns, false);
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
    if (rows.length > 0) add(isLiteral(rows[0]) && rows.slice(1).every((r) => Number(r.value) === 0) ? 'limit' : 'other', String(rows[0].value ?? ''));
    if (select.top) add(select.top.percent ? 'other' : 'limit', String(ident(select.top.value) ?? select.top.value));
    if (isNode(select.distinct) && /ON/i.test(String(select.distinct.type ?? ''))) add('other', 'distinct on');
    if (typeof select.set_op === 'string' && !/^union/i.test(select.set_op)) add('other', select.set_op);
    for (const item of fromItems(select)) {
      if (/^(union)\b/i.test(String(item.join ?? ''))) continue;
      if (/\b(?:semi|anti|except|intersect|minus)\b/i.test(String(item.join ?? ''))) add('other', String(item.join));
      // Rows that are no table and no query: a list of values, or what a function makes
      if (!ident(item.table) && !subqueryAst(item.expr) && !isSelect(item) && !isNode(item.ast) && item.expr?.type !== 'tables') add('other', 'values');
      const named = Array.isArray(item.using) ? item.using.map((u) => String(ident(u) ?? '').toLowerCase()) : [];
      if (named.some((n) => (relations.columns.get(n) ?? []).some((e) => operandOf(e).columns.length === 0 || operandOf(e).computed))) add('other', 'using');
    }
  };

  visit(statement.root);
  if (relations.renamed) add('other', 'column names');
  return found.filter((l) => l.kind !== 'empty' || !l.columns.length || !l.columns.every((c) => relations.summed.has(c.toLowerCase())));
}

/** One side is an average, the other is not one. */
const comparesAverage = (operands: Operand[]): boolean => operands.length === 2 && operands.filter((o) => o.computed === 'average').length === 1;

/** A division that stays empty instead of failing: `NULLIF(x, 0)`. */
const isDivisionGuard = (name: string, node: Node): boolean => name === 'NULLIF' && Number(node.args?.value?.[1]?.value) === 0 && node.args.value[1].type === 'number';

/** `a.id = b.a_id`: the key of a join, two plain columns of two tables. */
function isJoin(operator: string, sides: Node[], operands: Operand[]): boolean {
  const plain = (n: Node): Node | null => (n.type === 'column_ref' ? n : n.type === 'cast' && isNode(n.expr) ? plain(n.expr) : null);
  if (operator !== '=' || sides.length !== 2 || operands.some((o) => o.computed !== null)) return false;
  const tables = sides.map((s) => plain(s)).map((c) => c && qualifierOf(c));
  return !!tables[0] && !!tables[1] && tables[0] !== tables[1];
}

const fromItems = (select: Node): Node[] => (Array.isArray(select.from) ? select.from : select.from ? [select.from] : []).filter(isNode);

interface Relations {
  /** Names and aliases of tables, with the table. */
  tables: Map<string, { name: string; schema: string | null }>;
  /** Names and aliases of CTEs and subqueries. */
  derived: Set<string>;
  /** What the columns of CTEs and subqueries are, by name; only those that are more than a column of the same name. */
  columns: Map<string, Node[]>;
  /** The nodes of `columns`: read again where a condition names them. */
  shared: Set<unknown>;
  /** Columns that are grouped by or inside an aggregate: without the empty ones they stay the same. */
  summed: Set<string>;
  /** A CTE or subquery gives its columns new names in brackets, which are not followed. */
  renamed: boolean;
}

function readRelations(root: Node): Relations {
  const out: Relations = { tables: new Map(), derived: new Set(), columns: new Map(), shared: new Set(), summed: new Set(), renamed: false };
  const ctes = new Set<string>();
  const items: Node[] = [];
  const walk = (node: unknown, nested: boolean): void => {
    if (!isNode(node)) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, nested));
    if (isSelect(node)) {
      for (const cte of Array.isArray(node.with) ? node.with : []) {
        ctes.add(String(ident(cte.name) ?? '').toLowerCase());
        if (Array.isArray(cte.columns) && cte.columns.length > 0) out.renamed = true;
      }
      items.push(...fromItems(node));
      for (const column of nested && Array.isArray(node.columns) ? node.columns : []) {
        const name = ident(column?.as)?.toLowerCase();
        if (!name || !isNode(column.expr) || (column.expr.type === 'column_ref' && columnName(column.expr).toLowerCase() === name)) continue;
        out.columns.set(name, [...(out.columns.get(name) ?? []), column.expr]);
      }
      for (const c of columnsIn(node.groupby)) out.summed.add(c.toLowerCase());
    }
    if (AGGREGATES.has(functionName(node)) && node.type === 'aggr_func') for (const c of columnsIn(node.args)) out.summed.add(c.toLowerCase());
    children(node).forEach((c) => walk(c, true));
  };
  walk(root, false);
  for (const item of items) {
    const name = ident(item.table);
    const alias = ident(item.as)?.toLowerCase();
    if (alias?.includes('(')) out.renamed = true;
    if (name && !ctes.has(name.toLowerCase())) out.tables.set(alias ?? name.toLowerCase(), { name, schema: ident(item.schema) ?? ident(item.db) });
    else if (alias ?? name) out.derived.add((alias ?? name!).toLowerCase());
  }
  const share = (node: unknown): void => {
    if (!isNode(node)) return;
    out.shared.add(node);
    children(node).forEach(share);
  };
  [...out.columns.values()].flat().forEach(share);
  return out;
}

function columnsIn(node: unknown): string[] {
  if (!isNode(node)) return [];
  return node.type === 'column_ref' ? [columnName(node)] : children(node).flatMap(columnsIn);
}

const FORMATTING = new Set(['loc', 'parentheses', 'surround', 'collate', 'as', 'tableList', 'columnList', 'suffix']);

/**
 * Which nodes are an expression of the semantic model, exactly as it is
 * stored. A qualifier is compared by the dataset it stands for; a column whose
 * dataset cannot be told is the same as none.
 */
function storedExpressions(root: Node, dialect: SqlDialect, { expressions = [], datasets = [] }: ReadWith): { isMetric(node: Node): boolean; isField(node: Node): boolean } {
  const relations = expressions.length > 0 ? readRelations(root) : null;
  if (!relations) return { isMetric: () => false, isField: () => false };
  const refs = [...datasets];
  const textOfExpression = (node: unknown, datasetOf: (ref: Node) => string | null): string => {
    if (!isNode(node)) return JSON.stringify(node ?? null);
    if (Array.isArray(node)) return `[${node.map((n) => textOfExpression(n, datasetOf)).join()}]`;
    if (node.type === 'column_ref') return `${datasetOf(node) ?? '?'} ${columnName(node).toLowerCase()}`;
    const name = functionName(node);
    const entries = Object.entries(node).filter(([k, v]) => v !== null && v !== undefined && !FORMATTING.has(k) && (k !== 'name' || !name));
    return `{${name}${entries.map(([k, v]) => `${k}:${k === 'operator' ? String(v).toUpperCase() : textOfExpression(v, datasetOf)}`).join()}}`;
  };
  const only = relations.tables.size === 1 && relations.derived.size === 0 ? [...relations.tables.values()][0] : null;
  const inStatement = (ref: Node): string | null => {
    const q = qualifierOf(ref);
    const table = q ? relations.tables.get(q) : only;
    return table ? datasetOfTable(table, refs) : null;
  };
  const metrics = new Set<string>();
  const fields = new Set<string>();
  for (const { dataset, expression } of expressions) {
    const parsed = parseSelect(`SELECT ${expression}`, dialect);
    const node = parsed.parsed ? parsed.root.columns?.[0]?.expr : null;
    if (!isNode(node) || parsed.parsed && parsed.root.columns.length !== 1) continue;
    const text = textOfExpression(node, (ref) => {
      const q = qualifierOf(ref);
      return q ? (refs.find((d) => d.name.toLowerCase() === q)?.name ?? datasetOfTable({ name: q, schema: null }, refs)) : dataset;
    });
    if (text.includes('? ')) continue;
    (operandHasAggregate(node) ? metrics : fields).add(text);
  }
  const has = (set: Set<string>) => (node: Node) => set.size > 0 && typeof node.type === 'string' && node.type !== 'column_ref' && set.has(textOfExpression(node, inStatement));
  return { isMetric: has(metrics), isField: has(fields) };
}

const operandHasAggregate = (node: unknown): boolean => isNode(node) && (node.type === 'aggr_func' || children(node).some(operandHasAggregate));

// ─── What the question gives ───

function fieldsOf(yaml: string): Array<{ name: string; expression?: any }> {
  try {
    const doc = load(yaml) as any;
    return (Array.isArray(doc?.fields) ? doc.fields : []).filter((f: any) => typeof f?.name === 'string');
  } catch {
    return [];
  }
}

/** The columns of a statement that are a field of one dataset only, under its own name: never one the statement names itself. */
export function shownFields(statement: { sql: string; expectedColumns?: string[] } | null | undefined, pack: ContextPack | null | undefined): string[] {
  const names = (pack?.datasets ?? []).flatMap((d) => fieldsOf(d.yaml).map((f) => f.name.toLowerCase()));
  return (statement?.expectedColumns ?? []).filter((column) => {
    const name = column.toLowerCase();
    const written = new RegExp(`\\b(?:as\\s+)?["\`[]?${name.replace(/\W/g, '\\$&')}\\b`, 'gi');
    return names.filter((n) => n === name).length === 1 && [...statement!.sql.matchAll(written)].every(([text]) => !/^as\s/i.test(text));
  });
}

/**
 * The metrics and calculated fields of the semantic model whose whole name is
 * in the question, without its left-out words: the conditions inside them
 * belong to what was asked for.
 */
export function namedExpressions(pack: ContextPack | null | undefined, partial: PartialAnswer): NonNullable<ReadWith['expressions']>[number][] {
  const left = new Set([...partial.phrases, ...(partial.doubtful ?? [])].flatMap(tokenize));
  const said = new Set(contentWords(partial.asked).filter((w) => !left.has(w)));
  const isNamed = (name: string) => tokenize(name).length > 0 && tokenize(name).every((w) => said.has(w));
  const fields = (pack?.datasets ?? []).flatMap((d) =>
    fieldsOf(d.yaml)
      .filter((f) => isNamed(f.name))
      .flatMap((f) => (Array.isArray(f.expression?.dialects) ? f.expression.dialects : []))
      .flatMap((e: any) => (typeof e?.expression === 'string' ? [{ dataset: d.name, expression: e.expression as string }] : [])),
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

  const isKnown = ({ kind, value, columns, part, parts }: ConditionLiteral): boolean => {
    switch (kind) {
      case 'other':
        return false;
      case 'average':
        return asksAverage(partial.asked, left);
      case 'rank':
      case 'limit':
        return rows !== null && (rows.any || rows.numbers.has(Number(value)));
      case 'interval':
        return period !== null;
      case 'day':
        // A day counted from today is one of the ends of the period that was asked for, when code can tell them
        return windows.length > 0 ? windows.some((w) => w.ends.has(value)) : period !== null && (parts ?? []).every(isKnown);
      case 'boolean':
      case 'empty':
        return columns.length > 0 && columns.every((c) => contentWords(c).length > 0 && contentWords(c).every((w) => said.has(w)));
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
