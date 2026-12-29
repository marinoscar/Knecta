/**
 * What a statement calculates and orders by, for the check of mode `on`
 * (BF.6): a calculation can put something in the place of a left-out attribute
 * without any condition (`SUM(o.amount * c.is_vip)`), and so can the order of
 * the first rows (`ORDER BY AVG(c.score) DESC LIMIT 5`). Pure.
 *
 * These functions only read; `filtersOnlyWhatIsKnown` decides.
 */
import { ident } from '../../../common/sql/sql-analysis';
import { ARITHMETIC, basisOf, children, functionName, isNode, type Node, NOW, outputOf, type Relations, walkStatement } from './statement-nodes';

/** A calculation: the columns it uses, and the numbers it adds or takes away. */
export interface Calculation {
  /** It cuts or picks values (`GREATEST`, `%`, `NULLIF` of two columns): no list of columns makes that right. */
  picks: boolean;
  operator: string;
  columns: string[];
  numbers: number[];
}

/** One part of the order the first rows are taken in. */
export interface OrderKey {
  columns: string[];
  counts: boolean;
  /** It is a column of the same SELECT. */
  shown: boolean;
}

/** Operators on text or JSON, which calculate nothing. */
const NO_CALCULATION = new Set(['||', '->', '->>']);
const PICKS = new Set(['GREATEST', 'LEAST', 'MOD']);
const REMAINDER = new Set(['%', 'MOD']);

/** `o.day + INTERVAL '1 day'`, `CURRENT_DATE - o.day`: a date, not an amount. */
const isDateMath = (sides: Node[], relations: Relations): boolean =>
  sides.some((s) => s.type === 'interval' || NOW.test(functionName(s))) || sides.every((s) => basisOf(s, relations).columns.size === 0);

/** Every calculation of a statement but those `isStored` knows: they are the semantic model's own. */
export function calculationsOf(root: Node, relations: Relations, isStored: (node: Node) => boolean): Calculation[] {
  const out: Calculation[] = [];
  walkStatement(root, (node) => {
    if (isStored(node)) return false;
    const operator = node.type === 'binary_expr' ? String(node.operator).toUpperCase() : '';
    const name = functionName(node);
    const add = (picks: boolean, what: string, numbers: number[] = []) => {
      const { columns, dates } = basisOf(node, relations);
      // `o.amount * DATEDIFF(day, c.since, …)`: the date counts too
      if (columns.size > 0) out.push({ picks, operator: what, columns: [...columns, ...dates], numbers });
    };
    if (ARITHMETIC.has(operator) && !NO_CALCULATION.has(operator)) {
      const sides = [node.left, node.right].filter(isNode);
      if (REMAINDER.has(operator)) add(true, operator);
      else if (!isDateMath(sides, relations)) {
        const constants = sides.map((s) => basisOf(s, relations)).filter((b) => b.columns.size === 0 && b.dates.size === 0 && !b.counts);
        // A factor is the same for every row; a number that is added or taken away is not
        add(false, operator, operator === '+' || operator === '-' ? constants.flatMap((b) => b.numbers.map(Math.abs)) : []);
      }
    } else if (PICKS.has(name)) add(true, name);
    else if (name === 'NULLIF' && isNode(node.args?.value?.[1]) && basisOf(node.args.value[1], relations).columns.size > 0) add(true, name);
    // `SUM(COALESCE(c.vip_amount, o.amount))`: two columns in one sum
    else if (node.type === 'aggr_func' && name !== 'COUNT' && basisOf(node.args, relations).columns.size > 1) add(false, name);
    return true;
  });
  return out;
}

const LAYOUT = new Set(['loc', 'parentheses', 'surround', 'tableList', 'columnList']);
const textOf = (node: Node): string => JSON.stringify(node, (key, value) => (LAYOUT.has(key) || value === null ? undefined : value)).toLowerCase();

/** What an `ORDER BY` of a SELECT, or of a window in it, rests on. */
export function orderOf(order: readonly Node[], select: Node, relations: Relations): OrderKey[] {
  const columns = (Array.isArray(select.columns) ? select.columns : []).filter((c) => isNode(c?.expr)).map((c: Node) => textOf(c.expr));
  return order.map((node) => {
    const output = outputOf(select, node);
    const basis = basisOf(output ?? node, relations);
    return { columns: [...basis.columns, ...basis.dates], counts: basis.counts, shown: output !== null || columns.includes(textOf(node)) };
  });
}

/** The columns and expressions a statement groups by, as the columns of tables they are made of. */
export function groupedBy(root: Node, relations: Relations): string[] {
  const out: string[] = [];
  walkStatement(root, (node) => {
    if (node.type !== 'select' || !isNode(node.groupby)) return true;
    const groups = Array.isArray(node.groupby) ? node.groupby : isNode(node.groupby.columns) ? children(node.groupby.columns) : [];
    for (const group of groups.filter(isNode)) {
      const { columns, dates } = basisOf(outputOf(node, group) ?? group, relations);
      out.push(...columns, ...dates);
    }
    return true;
  });
  return out;
}

/** The names of what a statement returns: with or without `AS`, and of a column as it is. */
export function outputNames(root: Node): string[] {
  const names: string[] = [];
  walkStatement(root, (node) => {
    if (node.type !== 'select') return true;
    for (const column of Array.isArray(node.columns) ? node.columns : []) {
      const name = ident(column?.as) ?? (column?.expr?.type === 'column_ref' ? ident(column.expr.column) : null);
      if (name && name !== '*') names.push(name);
    }
    return true;
  });
  return names;
}
