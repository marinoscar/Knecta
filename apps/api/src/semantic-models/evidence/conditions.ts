/**
 * A condition on one column as evidence keeps it (#1346): `= ?`, `<> 'TEST'`,
 * `IN ('store', 'web')`, `BETWEEN ? AND ?`, `IS NOT NULL`. Shared by the
 * filters of a statement and those beside an expression. Pure.
 */
import { splitAnd, subqueryAst } from '../../common/sql/sql-analysis';
import { holdsOnly, REPLACED, shownValue } from './literal-rule';
import { columnRefsOf, functionName, keywordOf, type SelectReading, type StatementReading, type TracedColumn } from './read-statement';
import type { EvidenceVocabulary, VocabularyColumn } from './vocabulary';

export interface ColumnCondition {
  traced: TracedColumn;
  expression: string;
}

/** Most values of an IN list a claim shows; a longer list is `IN (?)`. */
const MAX_SHOWN_VALUES = 20;

const TEXT_TYPE = /^(text|string|n?varchar2?|char|character|character varying|bpchar|nchar)(\[\])?$/i;
const FLIPPED: Readonly<Record<string, string>> = { '=': '=', '<>': '<>', '!=': '<>', '<': '>', '>': '<', '<=': '>=', '>=': '<=' };

/** What is inside a cast to text: PostgreSQL writes one around each side when it prints a view. */
export function withoutTextCast(node: any): any {
  const type = node?.type === 'cast' && Array.isArray(node.target) && node.target.length === 1 ? node.target[0]?.dataType : null;
  return typeof type === 'string' && TEXT_TYPE.test(type.trim()) ? withoutTextCast(node.expr) : node;
}

/** The table column a side of a comparison is; a cast to text of a text column is that column, any other function around it is not. */
export function tracedSide(node: any, select: SelectReading, statement: StatementReading) {
  const inner = withoutTextCast(node);
  const ref = statement.columnRef(inner);
  const resolved = ref ? statement.resolve(select, ref) : null;
  return resolved?.traced && (inner === node || resolved.traced.column.isText) ? { source: resolved.source, traced: resolved.traced } : null;
}

/** The SELECT of a statement a condition stands in. */
interface Place {
  statement: StatementReading;
  select: SelectReading;
}

const listOf = (node: any): any[] | null => (node?.type === 'expr_list' && Array.isArray(node.value) ? node.value : null);

/** A side with a value and no column: a literal, a parameter, or a calculation over them (`CURRENT_DATE - 7`). */
const isValue = (node: any, { statement, select }: Place): boolean =>
  !!node && typeof node === 'object' && !holdsQuery(node) && columnRefsOf(statement, node).every((ref) => keywordOf(statement, select, ref) !== null);

const holdsQuery = (node: any): boolean => !!node && typeof node === 'object' && (!!subqueryAst(node) || Object.values(node).some(holdsQuery));

/** `= ANY (ARRAY[…])` and `<> ALL (ARRAY[…])`: how PostgreSQL prints IN and NOT IN. The values, or null. */
function arrayValues(node: any, quantifier: string): any[] | null {
  if (node?.type !== 'function' || functionName(node)?.toUpperCase() !== quantifier) return null;
  const args = listOf(node.args);
  const array = args?.length === 1 ? withoutTextCast(args[0]) : null;
  return array?.type === 'array' ? listOf(array.expr_list) : null;
}

function inList(values: any[], not: boolean, column: VocabularyColumn, vocabulary: EvidenceVocabulary): string {
  const shown = values.map((v) => shownValue(withoutTextCast(v), column, vocabulary));
  const distinct = [...new Set(shown)].sort();
  // All or none: a list with one replaced value would read as if the others were all
  const text = distinct.length > MAX_SHOWN_VALUES || shown.length === 0 || shown.includes(null) ? REPLACED : distinct.join(', ');
  return `${not ? 'NOT IN' : 'IN'} (${text})`;
}

function comparison(operator: string, right: any, column: VocabularyColumn, place: Place, vocabulary: EvidenceVocabulary): string | null {
  const values = listOf(right);
  switch (operator) {
    case 'IS':
    case 'IS NOT':
      if (right?.type === 'null') return `${operator} NULL`;
      if (right?.type !== 'bool' && right?.type !== 'boolean') return null;
      return vocabulary.keepsValues ? `${operator} ${String(right.value).toUpperCase() === 'TRUE' ? 'TRUE' : 'FALSE'}` : `${operator} ${REPLACED}`;
    case 'IN':
    case 'NOT IN':
      return values && values.every((v) => isValue(v, place)) ? inList(values, operator === 'NOT IN', column, vocabulary) : null;
    case 'BETWEEN':
    case 'NOT BETWEEN':
      return values?.length === 2 && values.every((v) => isValue(v, place)) ? `${operator} ${REPLACED} AND ${REPLACED}` : null;
    case 'LIKE':
    case 'NOT LIKE':
    case 'ILIKE':
    case 'NOT ILIKE':
    case 'RLIKE':
    case 'REGEXP':
    case 'SIMILAR TO':
    case 'NOT SIMILAR TO':
      return isValue(right, place) ? `${operator} ${REPLACED}` : null;
    default: {
      const symbol = operator === '!=' ? '<>' : operator;
      if (!(symbol in FLIPPED)) return null;
      const array = symbol === '=' ? arrayValues(right, 'ANY') : symbol === '<>' ? arrayValues(right, 'ALL') : null;
      if (array) return array.every((v) => isValue(v, place)) ? inList(array, symbol === '<>', column, vocabulary) : null;
      if (values || !isValue(right, place)) return null;
      const shown = symbol === '=' || symbol === '<>' ? shownValue(withoutTextCast(right), column, vocabulary) : null;
      return `${symbol} ${shown ?? REPLACED}`;
    }
  }
}

/** The condition a node puts on one table column, or null: an OR, a NOT, a function around the column, two columns. */
export function columnCondition(node: any, select: SelectReading, statement: StatementReading, vocabulary: EvidenceVocabulary): ColumnCondition | null {
  if (node?.type !== 'binary_expr') return null;
  const operator = String(node.operator).toUpperCase();
  let side = tracedSide(node.left, select, statement);
  let expression = side && comparison(operator, node.right, side.traced.column, { statement, select }, vocabulary);
  if (!side && operator in FLIPPED) {
    // `10 < amount`
    side = tracedSide(node.right, select, statement);
    expression = side && comparison(FLIPPED[operator], node.left, side.traced.column, { statement, select }, vocabulary);
  }
  if (!side || !expression) return null;
  const allowed = expression.match(/'[^']*'/g) ?? [];
  // The values it shows are the ones the rule let through; the text itself is read once more
  return allowed.every((a) => side.traced.column.keepsValues && a.length <= vocabulary.maxLiteralLength + 2) && holdsOnly(expression, allowed)
    ? { traced: side.traced, expression }
    : null;
}

/** The nodes of a condition below AND and OR, not below NOT. */
export function conditionLeaves(node: any): any[] {
  return splitAnd(node).flatMap((n) => (n?.type === 'binary_expr' && String(n.operator).toUpperCase() === 'OR' ? [...conditionLeaves(n.left), ...conditionLeaves(n.right)] : [n]));
}
