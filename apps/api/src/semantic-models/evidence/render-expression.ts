/**
 * An expression of a statement as evidence keeps it (#1346): written again
 * from the parsed tree, columns as `table.column` of the vocabulary, every
 * literal as `?`, types without their length, names of functions in upper
 * case, brackets only where the order of evaluation needs them. Two spellings
 * of one formula come out the same.
 *
 * A list of what is known, on purpose: a node, a property or an operator that
 * is not in it gives no expression, never one with a part missing. Pure.
 */
import { LITERAL_TYPES, subqueryAst } from '../../common/sql/sql-analysis';
import { functionName, keywordOf, type SelectReading, type StatementReading, type TracedColumn } from './read-statement';
import type { VocabularyTable } from './vocabulary';

export interface RenderedExpression {
  text: string;
  /** Each column it uses, once. */
  columns: TracedColumn[];
}

/** Characters; a longer formula is no evidence a person or a prompt can use. */
const MAX_EXPRESSION_LENGTH = 2_000;

class NotRendered extends Error {}

const PRECEDENCE: Readonly<Record<string, number>> = {
  OR: 1, AND: 2,
  '=': 4, '<>': 4, '!=': 4, '<': 4, '>': 4, '<=': 4, '>=': 4,
  IS: 4, 'IS NOT': 4, IN: 4, 'NOT IN': 4, BETWEEN: 4, 'NOT BETWEEN': 4,
  LIKE: 4, 'NOT LIKE': 4, ILIKE: 4, 'NOT ILIKE': 4,
  '||': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7,
};
const NOT = 3;
const UNARY = 8;
const ATOM = 9;

const FUNCTION_NAME = /^[A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*)*$/;
const TYPE_NAME = /^[A-Za-z_][A-Za-z_ ]*(?:\[\])?$/;
const WORD = /^[A-Za-z_]+$/;
const PLAIN_NAME = /^[A-Za-z_][\w$]*$/;

const nameSql = (name: string): string => (PLAIN_NAME.test(name) ? name : `"${name.replace(/"/g, '""')}"`);

/** Whether a property of a node says nothing. */
const isEmpty = (value: unknown): boolean =>
  value === null || value === undefined || value === false || value === '' || (Array.isArray(value) && value.length === 0);

/** The nodes of `node` other than `known`, `type`, brackets and places say nothing; else there is no expression. */
function only(node: any, ...known: string[]): void {
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'type' && key !== 'parentheses' && key !== 'loc' && !known.includes(key) && !isEmpty(value)) throw new NotRendered();
  }
}

interface Part {
  text: string;
  precedence: number;
}

class Renderer {
  readonly columns: TracedColumn[] = [];

  constructor(
    private readonly statement: StatementReading,
    private readonly select: SelectReading,
    private readonly keepsValues: boolean,
  ) {}

  part(node: any): Part {
    if (!node || typeof node !== 'object' || subqueryAst(node)) throw new NotRendered();
    const ref = this.statement.columnRef(node);
    if (ref) return this.column(ref);
    if (node.type === 'null') return { text: 'NULL', precedence: ATOM };
    if (LITERAL_TYPES.has(node.type) || node.type === 'param' || node.type === 'var') return { text: '?', precedence: ATOM };
    switch (node.type) {
      case 'binary_expr':
        return this.binary(node);
      case 'unary_expr': {
        only(node, 'operator', 'expr');
        const operator = String(node.operator).toUpperCase();
        if (operator === 'NOT') return { text: `NOT ${this.inside(node.expr, NOT)}`, precedence: NOT };
        if (operator !== '-' && operator !== '+') throw new NotRendered();
        return { text: `${operator}${this.inside(node.expr, ATOM)}`, precedence: UNARY };
      }
      case 'aggr_func':
        return { text: this.aggregate(node), precedence: ATOM };
      case 'function':
        return this.call(node);
      case 'cast':
        return { text: this.cast(node), precedence: ATOM };
      case 'case':
        return { text: this.cases(node), precedence: ATOM };
      case 'extract': {
        only(node, 'args');
        only(node.args, 'field', 'source');
        if (!WORD.test(node.args.field)) throw new NotRendered();
        // As the function some data sources have for it: two spellings, one formula
        return { text: `DATE_PART(${String(node.args.field).toUpperCase()}, ${this.text(node.args.source)})`, precedence: ATOM };
      }
      case 'interval': {
        only(node, 'expr', 'unit');
        if (node.unit && !WORD.test(node.unit)) throw new NotRendered();
        return { text: `INTERVAL ${this.text(node.expr)}${node.unit ? ` ${String(node.unit).toUpperCase()}` : ''}`, precedence: ATOM };
      }
      case 'expr_list':
        only(node, 'value');
        if (!Array.isArray(node.value)) throw new NotRendered();
        return node.value.length === 1 ? this.part(node.value[0]) : { text: `(${this.list(node.value)})`, precedence: ATOM };
      default:
        throw new NotRendered();
    }
  }

  text(node: any): string {
    return this.part(node).text;
  }

  private inside(node: any, atLeast: number): string {
    const part = this.part(node);
    return part.precedence < atLeast ? `(${part.text})` : part.text;
  }

  private list(nodes: any[]): string {
    return nodes.map((n) => this.text(n)).join(', ');
  }

  private column(ref: any): Part {
    const traced = this.statement.resolve(this.select, ref)?.traced;
    if (!traced) {
      const word = keywordOf(this.statement, this.select, ref);
      if (word) return { text: word, precedence: ATOM };
      throw new NotRendered();
    }
    // A sum over rows another query put together is not a sum over the table
    if (traced.regrouped) throw new NotRendered();
    if (!this.columns.some((c) => c.table === traced.table && c.column === traced.column)) this.columns.push(traced);
    return { text: this.columnName(traced.table, traced.column.name), precedence: ATOM };
  }

  private columnName(table: VocabularyTable, column: string): string {
    // Two tables of one name are told apart by their schema and database
    const twins = this.statement.tables.filter((t) => t !== table && t.name.toLowerCase() === table.name.toLowerCase());
    const path = twins.length === 0 ? [] : [...(twins.some((t) => t.schema.toLowerCase() === table.schema.toLowerCase()) && table.database ? [table.database] : []), table.schema];
    return [...path, table.name, column].map(nameSql).join('.');
  }

  private binary(node: any): Part {
    only(node, 'operator', 'left', 'right');
    const written = String(node.operator).toUpperCase();
    const operator = written === '!=' ? '<>' : written;
    const own = PRECEDENCE[operator];
    if (!own) throw new NotRendered();
    const left = this.inside(node.left, own);
    if (operator.endsWith('BETWEEN')) {
      const bounds = node.right?.value;
      if (!Array.isArray(bounds) || bounds.length !== 2) throw new NotRendered();
      return { text: `${left} ${operator} ${this.inside(bounds[0], own + 1)} AND ${this.inside(bounds[1], own + 1)}`, precedence: own };
    }
    if (operator === 'IN' || operator === 'NOT IN') {
      if (!Array.isArray(node.right?.value)) throw new NotRendered();
      const items = [...new Set(node.right.value.map((v: any) => this.text(v)))];
      return { text: `${left} ${operator} (${items.join(', ')})`, precedence: own };
    }
    if (operator.startsWith('IS') && !['null', 'bool', 'boolean'].includes(node.right?.type)) throw new NotRendered();
    const right = operator.startsWith('IS') && node.right.type !== 'null' ? (!this.keepsValues ? '?' : String(node.right.value).toUpperCase() === 'TRUE' ? 'TRUE' : 'FALSE') : null;
    // `a - (b - c)` keeps its brackets; `a + (b + c)` does not need them
    const associative = operator === 'AND' || operator === 'OR' || operator === '+' || operator === '*' || operator === '||';
    return { text: `${left} ${operator} ${right ?? this.inside(node.right, associative && node.right?.operator === node.operator ? own : own + 1)}`, precedence: own };
  }

  private aggregate(node: any): string {
    only(node, 'name', 'args', 'filter', 'within_group_orderby');
    if (!FUNCTION_NAME.test(node.name)) throw new NotRendered();
    only(node.args, 'expr', 'distinct');
    const { expr, distinct } = node.args;
    // `COUNT(*)`, and `COUNT(DISTINCT a, b)` with its list
    const inner = expr?.type === 'star' ? '*' : expr?.type === 'expr_list' && Array.isArray(expr.value) ? this.list(expr.value) : this.text(expr);
    const order = Array.isArray(node.within_group_orderby)
      ? ` WITHIN GROUP (ORDER BY ${node.within_group_orderby.map((o: any) => `${this.text(o.expr)}${String(o.type).toUpperCase() === 'DESC' ? ' DESC' : ''}`).join(', ')})`
      : '';
    let filter = '';
    if (node.filter) {
      only(node.filter, 'keyword', 'where');
      filter = ` FILTER (WHERE ${this.text(node.filter.where)})`;
    }
    return `${String(node.name).toUpperCase()}(${distinct ? 'DISTINCT ' : ''}${inner})${order}${filter}`;
  }

  private call(node: any): Part {
    only(node, 'name', 'args');
    const name = functionName(node);
    if (!name || !FUNCTION_NAME.test(name)) throw new NotRendered();
    const args: any[] | null = !node.args ? null : Array.isArray(node.args.value) ? node.args.value : null;
    if (node.args && !args) throw new NotRendered();
    // `NOT (…)`, which a grammar takes for a function
    if (name.toUpperCase() === 'NOT' && args?.length === 1) return { text: `NOT ${this.inside(args[0], NOT)}`, precedence: NOT };
    if (args) only(node.args, 'value');
    return { text: args || !/^(current|local|sys)/i.test(name) ? `${name.toUpperCase()}(${this.list(args ?? [])})` : name.toUpperCase(), precedence: ATOM };
  }

  private cast(node: any): string {
    only(node, 'keyword', 'symbol', 'expr', 'target', 'as');
    const type = Array.isArray(node.target) && node.target.length === 1 ? node.target[0]?.dataType : node.target?.dataType;
    if (typeof type !== 'string' || !TYPE_NAME.test(type)) throw new NotRendered();
    return `CAST(${this.text(node.expr)} AS ${type.toUpperCase()})`;
  }

  private cases(node: any): string {
    only(node, 'expr', 'args');
    const arms = (node.args as any[]).map((arm) => {
      only(arm, 'cond', 'result');
      if (arm.type === 'else') return `ELSE ${this.text(arm.result)}`;
      return `WHEN ${this.text(arm.cond)} THEN ${this.text(arm.result)}`;
    });
    return `CASE ${node.expr ? `${this.text(node.expr)} ` : ''}${arms.join(' ')} END`;
  }
}

/** The expression of a node of a SELECT, or null when any part of it is not known. */
export function renderExpression(node: any, select: SelectReading, statement: StatementReading, keepsValues = true): RenderedExpression | null {
  const renderer = new Renderer(statement, select, keepsValues);
  try {
    const text = renderer.text(node);
    if (text.length > MAX_EXPRESSION_LENGTH) return null;
    return { text, columns: renderer.columns };
  } catch (error) {
    // Another error is a shape no grammar gave before; it is no expression either
    if (error instanceof NotRendered || error instanceof TypeError) return null;
    throw error;
  }
}
