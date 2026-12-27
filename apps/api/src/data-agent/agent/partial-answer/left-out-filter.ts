/**
 * A filter was left out because its attribute has no data (BF.6, mode `on`):
 * is another column filtered in its place? Pure: no I/O and no model call.
 *
 * `conditionsOf` reads every condition of a statement (WHERE, HAVING, JOIN ON,
 * QUALIFY, an aggregate's FILTER and CASE WHEN). `filtersOnlyWhatIsKnown`
 * accepts a literal only when the question, a stored value the question
 * matched, its period, or a filter of the plan that uses words of the question
 * gives it. What is not checked: a condition without a literal, such as
 * `tier_id IS NOT NULL`, or a join that drops rows.
 *
 * Spec: docs/specs/DATA_AGENT.md, "Partial answers and data gaps".
 */
import { normalizeText, questionTerms, tokenize } from '../../../ontologies/grounding/lexical';
import { readStatement, type SqlDialect } from '../sql/sql-analysis';
import { namesPeriod } from '../utils/question-period';
import type { PartialAnswer } from './partial-answer';

/** One literal of a condition, with the columns it is compared with. */
export interface ConditionLiteral {
  kind: 'text' | 'number' | 'boolean' | 'interval';
  value: string;
  columns: string[];
}

/** A value of an earlier step: that step is checked itself. */
const STEP_VALUE = /\{\{[^{}]*\}\}/g;
/** Nodes with a `value` that is no literal of the statement. */
const NOT_LITERAL = new Set(['null', 'default', 'origin', 'star']);
const CONDITIONS = ['where', 'having', 'on', 'qualify', 'cond'];
const COMPARISONS = new Set(['=', '==', '<>', '!=', '<', '>', '<=', '>=', '<=>', 'IN', 'NOT IN', 'LIKE', 'NOT LIKE', 'ILIKE', 'NOT ILIKE', 'BETWEEN', 'NOT BETWEEN', 'IS', 'IS NOT']);

const isNode = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null;
const children = (node: Record<string, any>): Array<Record<string, any>> => Object.values(node).filter(isNode);

/** The name of a column reference, whatever the grammar makes of it. */
function columnName(node: Record<string, any>): string {
  const column = node.column;
  const name = isNode(column) ? column.expr?.value ?? column.value : column;
  return typeof name === 'string' ? name : '';
}

function columnsIn(node: unknown): string[] {
  if (!isNode(node)) return [];
  return node.type === 'column_ref' ? [columnName(node)] : children(node).flatMap(columnsIn);
}

/** The literals in the conditions of a statement; null when it cannot be read for certain. */
export function conditionsOf(sql: string, dialect: SqlDialect | null): ConditionLiteral[] | null {
  if (!dialect) return null;
  const statement = readStatement(sql.replace(STEP_VALUE, 'NULL'), dialect);
  if (statement.state !== 'agreed') return null;
  const literals: ConditionLiteral[] = [];
  const seen = new Set<unknown>();

  /** Inside a condition. `truth`: the node is a condition of its own, so a bare column stands for TRUE. */
  const read = (node: unknown, columns: string[], truth: boolean): void => {
    if (!isNode(node) || seen.has(node)) return;
    if (node.type === 'select') return visit(node);
    seen.add(node);
    if (Array.isArray(node)) return node.forEach((n) => read(n, columns, truth));
    if (node.type === 'column_ref') {
      if (truth) literals.push({ kind: 'boolean', value: 'true', columns: [columnName(node)] });
      return;
    }
    if (node.type === 'interval') {
      const text = isNode(node.expr) ? node.expr.value : node.value;
      literals.push({ kind: 'interval', value: `${text ?? ''} ${node.unit ?? ''}`, columns });
      return;
    }
    if (['string', 'number', 'boolean', 'bigint'].includes(typeof node.value)) {
      if (NOT_LITERAL.has(node.type)) return;
      const kind = node.type === 'bool' || node.type === 'boolean' || typeof node.value === 'boolean' ? 'boolean' : node.type === 'number' || node.type === 'bigint' ? 'number' : 'text';
      literals.push({ kind, value: String(node.value), columns });
      return;
    }
    const operator = typeof node.operator === 'string' ? node.operator.toUpperCase() : '';
    if (operator === 'AND' || operator === 'OR' || operator === 'NOT') {
      for (const child of children(node)) read(child, columns, true);
      return;
    }
    const own = COMPARISONS.has(operator) ? columnsIn(node) : columns;
    for (const child of children(node)) read(child, own, false);
  };
  /** Outside conditions: looks for the next one. */
  const visit = (node: unknown): void => {
    if (!isNode(node) || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) return node.forEach(visit);
    for (const key of CONDITIONS) if (isNode(node[key])) read(node[key], [], true);
    children(node).forEach(visit);
  };
  visit(statement.root);
  return literals;
}

/** What a filter may be on, beside the left-out one. */
export interface KnownFilters {
  /** Stored values that words of the question matched, with those words. */
  values: Array<{ phrase: string; value: string }>;
  /** Filters and period of the plan or of the Router's query, as the model wrote them. */
  planFilters: string[];
  timeWindow: string | null;
}

const contentWords = (text: string): string[] => [...questionTerms(text).tokens];
const numbersIn = (text: string): number[] =>
  [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].flatMap(([n]) => {
    const value = Number(n.replace(/,/g, ''));
    return new RegExp(`${n.replace(/\./g, '\\.')}\\s*%`).test(text) ? [value, value / 100] : [value];
  });
const isYear = (n: number): boolean => Number.isInteger(n) && n >= 1900 && n <= 2100;

const DATE = /^\s*(\d{4})-\d{1,2}(-\d{1,2})?([ T][\d:.+\-Z ]*)?$/;
/** Units of a date function ("month"), and formats of a date that have a year ("YYYY-MM", "%Y-%m"). */
const DATE_PART = /^(?:day|week|month|quarter|year)s?$|^(?=.*YYYY)(?:YYYY|MM|DD|MON|HH24|HH|MI|SS|IW|Q|[-/. :])+$|^(?=.*%Y)(?:%[A-Za-z]|[-/. :])+$/i;
const MONTHS = [
  ['january', 'enero'], ['february', 'febrero'], ['march', 'marzo'], ['april', 'abril'], ['may', 'mayo'], ['june', 'junio'],
  ['july', 'julio'], ['august', 'agosto'], ['september', 'septiembre'], ['october', 'octubre'], ['november', 'noviembre'], ['december', 'diciembre'],
].map((names) => names.map((name) => tokenize(name)[0]));

/** True when every literal of the conditions is one the question or the plan gives. */
export function filtersOnlyWhatIsKnown(conditions: readonly ConditionLiteral[], partial: PartialAnswer, known: KnownFilters): boolean {
  const left = new Set(partial.phrases.flatMap(tokenize));
  const leftNumbers = new Set(partial.phrases.flatMap(numbersIn));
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
  const isPeriodPart = (n: number) =>
    period !== null && ((n >= 1 && n <= 12 && MONTHS[n - 1]?.some((m) => periodWords.has(m))) || (n >= 1 && n <= 4 && periodWords.has(`q${n}`)));

  const isKnown = ({ kind, value, columns }: ConditionLiteral): boolean => {
    if (kind === 'interval') return period !== null;
    if (kind === 'boolean') return columns.length > 0 && columns.every((c) => contentWords(c).length > 0 && contentWords(c).every((w) => said.has(w)));
    if (kind === 'text' && values.has(normalizeText(value))) return true;
    const number = value.trim() === '' ? NaN : Number(value);
    if (!Number.isNaN(number)) return numbers.has(number) || isPeriodPart(number) || (isYear(number) && period !== null && years.length > 0 && inPeriod(number));
    if (kind === 'number') return false;
    const own = contentWords(value);
    if (own.length > 0 && own.every((w) => words.has(w))) return true;
    const date = DATE.exec(value);
    return date ? inPeriod(Number(date[1])) : period !== null && DATE_PART.test(value.trim());
  };
  return conditions.every(isKnown);
}
