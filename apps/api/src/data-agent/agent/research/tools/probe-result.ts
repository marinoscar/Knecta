import type { QueryResult } from '../../../../connections/drivers';
import type { DenyMatcher } from '../../../../ontologies/value-index/deny-patterns';
import { namesInExpression } from '../../../../ontologies/value-index/deny-patterns';
import { maskRows } from '../../../../semantic-models/dataset-queries/dataset-query-test';
import { sensitiveColumnsOfQuery, type SensitiveColumns } from '../../../../semantic-models/sources/dataset-query';
import type { SensitiveColumnMatcher } from '../../../../semantic-models/sources/sensitive-datasets';
import { ident, parseSelect, type SqlDialect } from '../../../../common/sql/sql-analysis';
import { fitToCap } from './concept-tool-format';
import { INVESTIGATION_DATA_PREAMBLE } from './pack-view';

/**
 * The rows of one probe as the model sees them (#858). Pure; nothing here
 * stores or logs a value.
 */

/** Hard cap of one probe result, wrapper included. */
export const PROBE_RESULT_MAX_CHARS = 6000;
const CELL_CHARS = 200;

const EVERY: SensitiveColumns = { all: true, names: [], indexes: null };
const NONE: SensitiveColumns = { all: false, names: [], indexes: null };

/**
 * Which result columns come from a sensitive field, by the derivation of the
 * dataset query test. That derivation follows names; where a statement gives
 * columns new names by their place, or uses a whole row of a subquery, their
 * origin cannot be read, and with a sensitive field in a dataset it reads
 * every column is hidden.
 */
export function sensitiveColumnsOfProbe(sql: string, dialect: SqlDialect | null, sensitive: SensitiveColumnMatcher): SensitiveColumns {
  const read = dialect ? readsByPosition(sql, dialect) : null;
  if (read === null) return sensitive.any || namesInExpression(sql).some((n) => sensitive.name(n)) ? EVERY : NONE;
  if (read && sensitive.any) return EVERY;
  return sensitiveColumnsOfQuery(sql, dialect!, sensitive);
}

/** Whether a statement names columns by their place (`t(a, b)`, a `*` in a set operation, `$2`) or a whole subquery row; null when it is not read. */
function readsByPosition(sql: string, dialect: SqlDialect): boolean | null {
  const parsed = parseSelect(sql, dialect);
  if (!parsed.parsed) return null;
  let position = /\$\d/.test(sql);
  let star = false;
  let set = false;
  const subqueries = new Set<string>();
  const bare: string[] = [];
  const seen = new Set<object>();
  const visit = (node: any): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (node.type === 'select' && (node.set_op || node._next)) set = true;
    if (Array.isArray(node.with) && node.with.some((cte: any) => Array.isArray(cte?.columns) && cte.columns.length > 0)) position = true;
    for (const item of Array.isArray(node.from) ? node.from : []) {
      if (typeof item?.as !== 'string') continue;
      // The grammar writes the column list of an alias into it: `c(a, b)`
      if (item.as.includes('(')) position = true;
      if (item.expr) subqueries.add(item.as.toLowerCase());
    }
    if (node.type === 'column_ref') {
      const column = ident(node.column);
      if (node.column === '*' || column === '*') star = true;
      else if (!ident(node.table) && column) bare.push(column.toLowerCase());
    }
    Object.values(node).forEach(visit);
  };
  visit(parsed.root);
  return position || (set && star) || bare.some((name) => subqueries.has(name));
}

/** The type of a column: the declared one of the field it is named after, else what its values are. */
function typeOf(name: string, index: number, rows: readonly unknown[][], declared: ReadonlyMap<string, string>): string | null {
  const stated = declared.get(name.toLowerCase());
  if (stated) return stated;
  const value = rows.map((r) => r[index]).find((v) => v !== null && v !== undefined);
  if (value === undefined) return null;
  if (value instanceof Date) return 'date';
  if (typeof value === 'bigint') return 'number';
  return typeof value === 'string' ? 'text' : typeof value;
}

const cutCell = (value: unknown): unknown => {
  const text = typeof value === 'string' ? value : value !== null && typeof value === 'object' ? JSON.stringify(value) : null;
  return text !== null && text.length > CELL_CHARS ? `${text.slice(0, CELL_CHARS - 1)}…` : value;
};

export interface ProbeView {
  text: string;
  hiddenColumns: string[];
}

export function renderProbe(
  result: QueryResult,
  options: { sensitive: SensitiveColumns; deny: DenyMatcher; declaredTypes: ReadonlyMap<string, string>; maxRows: number },
): ProbeView {
  const columns = result.columns.map((name) => ({ name }));
  const rows = result.rows.slice(0, options.maxRows);
  const masked = maskRows(columns, rows, options.deny, options.sensitive);
  const hiddenColumns = result.columns.filter((_, i) => masked.hidden[i]);
  const { text } = fitToCap(
    {
      columns: result.columns.map((name, i) => ({ name, type: typeOf(name, i, rows, options.declaredTypes) })),
      rows: masked.rows.map((row) => row.map(cutCell)),
      rowCount: result.rowCount,
      truncated: result.truncated === true,
      hiddenColumns,
    },
    // The rows go first; a result too wide for one row keeps the columns that fit
    ['rows', 'columns', 'hiddenColumns'],
    [],
    PROBE_RESULT_MAX_CHARS,
    INVESTIGATION_DATA_PREAMBLE,
  );
  return { text, hiddenColumns };
}
