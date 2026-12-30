import { isColumnRef, isSelect, splitAnd, type StatementOutline } from '../../common/sql/sql-analysis';
import { fromItems, isBareColumn, isWritten, nodesOf } from '../../common/sql/sql-nodes';

/**
 * Whether a usage record can tell all that a statement does with its rows
 * (#1079). This is a list of what is accepted: a part of a SELECT, a FROM item
 * or a join that is not on it (PIVOT, a table as of a date, a RIGHT JOIN, or
 * what a later grammar adds) makes the pattern partial. Pure.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "Deriving it".
 */

/** The parts `readGrouping` reads, and those that change no row: the order and the limit of the result. */
const SELECT_PARTS = new Set([
  ...['type', 'with', 'distinct', 'columns', 'from', 'where', 'groupby', 'having', 'qualify', 'orderby', 'limit', 'top'],
  ...['_next', 'set_op', 'parentheses', 'loc', 'tableList', 'columnList'],
]);
const FROM_PARTS = new Set(['table', 'db', 'schema', 'catalog', 'as', 'expr', 'ast', 'join', 'on', 'using', 'surround', 'parentheses', 'loc']);

export function shapeRead(root: any, isJoin: StatementOutline['isJoin']): boolean {
  return (
    nodesOf(root, isSelect).every((s) => onlyHas(s, SELECT_PARTS) && fromItems(s).every((item) => itemRead(item) && joinRead(item, isJoin))) &&
    nodesOf(root, isColumnRef).every(isBareColumn)
  );
}

const onlyHas = (node: any, parts: ReadonlySet<string>): boolean => Object.keys(node).every((key) => parts.has(key) || !isWritten(node[key]));

function itemRead(item: any): boolean {
  const { table_hint: hint, type, ...rest } = item;
  return onlyHas(rest, FROM_PARTS) && (!isWritten(type) || type === 'expr') && (!isWritten(hint) || isNoLock(hint));
}

/** `WITH (NOLOCK)`, common in SQL Server, names how rows are read and not which. */
const isNoLock = (hint: any): boolean => {
  const texts = nodesOf(hint?.expr, (n) => typeof n.value === 'string').map((n) => n.value);
  return texts.length > 0 && texts.every((t) => /^nolock$/i.test(t));
};

/**
 * LEFT and INNER are outside the pattern. A condition in the ON of a LEFT JOIN
 * is no filter: it leaves the row in, without its match.
 */
function joinRead(item: any, isJoin: StatementOutline['isJoin']): boolean {
  const join = String(item.join ?? '').toUpperCase();
  // The analysis reads a comma after a JOIN as a FULL JOIN without a condition
  if (join === '' || (join === 'FULL JOIN' && !isWritten(item.on) && !isWritten(item.using))) return true;
  if (/^LEFT( OUTER)? JOIN$/.test(join)) return splitAnd(item.on).every((c) => isJoin(c));
  return /^((INNER|CROSS) )?JOIN$/.test(join);
}
