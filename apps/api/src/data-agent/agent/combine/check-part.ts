import { analyzeSql, datasetOfTable, parseSelect, type DatasetTableRef, type SqlDialect } from '../../../common/sql/sql-analysis';
import { selectShape, type ColumnKind, type ShapeColumn } from './select-shape';
import type { CombineLink, CombineLinkSide } from './types';

/**
 * The check of a query that reads one connection for a combine (#649): it
 * returns every key column of the relationships that join its result, as the
 * column of the dataset and nothing else, and all of its rows. Fails closed.
 */
export interface PartCheck {
  /** The result could not be joined, or not completely: it is not used. */
  problems: string[];
  /** Worth one correction, but the combine can still be right. */
  advice: string[];
  /** Kind per output column (lower case), for the check of the combine. */
  kinds: Map<string, ColumnKind>;
  /** The query filters or joins, so rows of a dataset may be left out. */
  filtered: boolean;
}

/** The sides of the links that the result of a step holds. */
export const sidesOf = (links: readonly CombineLink[], stepId: number): CombineLinkSide[] =>
  links.flatMap((l) => [l.from, l.to]).filter((s) => s.stepId === stepId);

export function checkPart(sql: string, dialect: SqlDialect | null, sides: readonly CombineLinkSide[], datasets: DatasetTableRef[]): PartCheck {
  const kinds = new Map<string, ColumnKind>();
  const failed = (problem: string): PartCheck => ({ problems: [problem], advice: [], kinds, filtered: true });
  const analysis = dialect && analyzeSql(sql, dialect);
  const statement = dialect && parseSelect(sql, dialect);
  if (!analysis || !analysis.parsed || !statement || !statement.parsed) {
    return failed('the query could not be read to check its join key columns; write plain SQL');
  }
  let columns: ShapeColumn[];
  try {
    columns = selectShape(statement.root, []).columns;
  } catch {
    return failed('the output columns of the query could not be read; name every column in the SELECT list');
  }
  for (const c of columns) kinds.set(c.name.toLowerCase(), c.kind);

  const problems: string[] = [];
  for (const side of sides) {
    side.aliases.forEach((alias, i) => {
      const wanted = `${side.dataset}.${side.columns[i]}`;
      const column = columns.find((c) => c.name.toLowerCase() === alias.toLowerCase());
      if (!column) problems.push(`the query does not return ${wanted} as ${alias}`);
      else if (!isColumn(column, side.dataset, side.columns[i], datasets)) {
        problems.push(`the column ${alias} is not ${wanted} itself; select ${wanted} AS ${alias} unchanged, with no function or cast`);
      }
    });
  }
  if (analysis.limit !== null) problems.push('the query has a LIMIT, so rows of the answer would be missing; return every row');
  const advice = columns
    .filter((c) => c.kind === 'other' && !c.table)
    .map((c) => `${c.name} is an average, a ratio, a distinct count or an extreme per group, which cannot be aggregated again after the join; return the sums and counts it is made from, or the rows`);
  return { problems, advice, kinds, filtered: analysis.filters.length > 0 || analysis.joins.length > 0 };
}

function isColumn(column: ShapeColumn, dataset: string, name: string, datasets: DatasetTableRef[]): boolean {
  if (column.column?.toLowerCase() !== name.toLowerCase()) return false;
  // A column without its table in a query over several: the name decides
  if (column.table === null) return true;
  const dot = column.table.lastIndexOf('.');
  const table = { schema: dot < 0 ? null : column.table.slice(0, dot), name: column.table.slice(dot + 1) };
  return datasetOfTable({ ...table, schema: table.schema?.split('.').pop() ?? null }, datasets) === dataset;
}
