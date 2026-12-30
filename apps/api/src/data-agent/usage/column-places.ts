import { datasetOfTable, datasetsIn, ident, isColumnRef, isSelect, outlineSql, subqueryAst, tableKey, type DatasetTableRef, type SqlAnalysis, type SqlDialect } from '../../common/sql/sql-analysis';
import { aliasRefs } from './read-grouping';
import { ctesOf, fromItems, isBareColumn, nodesOf, type Cte } from '../../common/sql/sql-nodes';
import type { UsageModelFacts } from './usage.types';

/**
 * Where the columns of a formula come from (#1079). `SUM(o.amount)` has the
 * words of a metric defined as `SUM(order_items.amount)` and is another
 * number, so a formula is compared with the dataset of each column. Pure; it
 * holds names of datasets and columns only.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "Deriving it".
 */

/** The column cannot be traced, and more than one dataset of the answer has one of that name. */
export const UNSURE = Symbol('unsure');
/** The column is calculated in a subquery or a CTE (`ROUND(amount) AS amount`): it is no column of a dataset, whatever its name. */
export const COMPUTED = Symbol('computed');
/** `dataset.column` in lower case; null when nothing speaks against the column of the formula. */
export type Place = string | typeof UNSURE | typeof COMPUTED | null;
/** The place of a name as written: the column, and the alias, table or dataset before it. */
export type PlaceOf = (column: string, qualifier: string | null) => Place;

export interface ColumnPlaces {
  /** Of the columns in the definition of a metric. */
  metric: PlaceOf;
  /** Of the columns in one statement; `dialect` null when it is not known. */
  statement: (sql: string, dialect: SqlDialect | null, sourceKey: string | null) => PlaceOf;
}

/** `datasets` and `columns` (`dataset.column`) are those the answer read, from its evidence. */
export function columnPlaces(model: UsageModelFacts, datasets: string[], columns: string[]): ColumnPlaces {
  const known = new Set([...model.columns.keys(), ...columns].map((c) => c.toLowerCase()));
  const read = [...new Set(datasets.map((d) => d.toLowerCase()))];
  const untraced = (column: string): Place => (read.filter((d) => known.has(placeName(d, column))).length > 1 ? UNSURE : null);

  return {
    metric: (column, qualifier) => {
      if (qualifier === null) return untraced(column);
      const named = model.datasets.find((d) => d.name.toLowerCase() === qualifier.toLowerCase())?.name;
      const dataset = named ?? datasetOfTable({ name: qualifier, schema: null }, model.datasets);
      return dataset === null ? untraced(column) : placeName(dataset, column);
    },
    statement: (sql, dialect, sourceKey) => {
      const traced = dialect ? tracedNames(sql, dialect, datasetsIn(model.datasets, sourceKey)) : null;
      return (column, qualifier) => traced?.get(placeName(qualifier ?? '', column)) ?? untraced(column);
    },
  };
}

/** The dataset of a base table that the parse names by its key; null when it is no dataset, or it cannot be told which. */
export function datasetOfKey(key: string | null, tables: SqlAnalysis['tables'], refs: DatasetTableRef[]): { table: SqlAnalysis['tables'][number]; dataset: string | null } | null {
  const table = key === null ? undefined : tables.find((t) => tableKey(t).toLowerCase() === key.toLowerCase());
  return table ? { table, dataset: datasetOfTable(table, refs) } : null;
}

const placeName = (dataset: string, column: string): string => `${dataset}.${column}`.toLowerCase();

/**
 * The column behind each name of a statement, by `qualifier.column` as
 * written, through its subqueries and CTEs. A name that stands for different
 * columns in different places is unsure: the words do not say which it is.
 * Null for a name nothing can be told of.
 */
function tracedNames(sql: string, dialect: SqlDialect, refs: DatasetTableRef[]): Map<string, Place> | null {
  const outline = outlineSql(sql, dialect);
  if (!outline) return null;
  const selects = nodesOf(outline.root, isSelect);
  const ctes = new Map(selects.flatMap(ctesOf).map((cte) => [cte.name, cte]));
  const placeOf = (select: any, ref: any): Place => {
    const trace = outline.trace(select, ref);
    if (trace && trace.table === null) return isComputed(select, ref, ctes) ? COMPUTED : null;
    const dataset = trace && datasetOfKey(trace.table, outline.analysis.tables, refs)?.dataset;
    return trace && dataset ? placeName(dataset, trace.column) : null;
  };
  const read = (refsOf: (parts: any[]) => any[]): Map<string, Place> => {
    const found = new Map<string, Place>();
    for (const select of selects) {
      // `ORDER BY amount` names the result, not the column
      const aliases = new Set(aliasRefs(select));
      for (const ref of refsOf(Object.values(select))) {
        const column = ident(ref.column);
        if (!column || aliases.has(ref)) continue;
        const name = placeName(ident(ref.table) ?? '', column);
        const place = placeOf(select, ref);
        found.set(name, found.has(name) && found.get(name) !== place ? UNSURE : place);
      }
    }
    return found;
  };
  // The columns of a formula are inside its aggregates: `SELECT amount` around `SUM(amount) AS amount` says nothing of them
  return new Map([
    ...read((parts) => nodesOf(parts, isColumnRef, true)),
    ...read((parts) => nodesOf(nodesOf(parts, (n) => n.type === 'aggr_func', true), isColumnRef, true)),
  ]);
}

/** Whether a reference that has no base column names a calculation of a subquery or CTE below the SELECT. */
function isComputed(select: any, ref: any, ctes: ReadonlyMap<string, Cte>, depth = 0): boolean {
  // A recursive CTE reads itself
  if (depth > 20) return true;
  const qualifier = ident(ref.table)?.toLowerCase();
  const name = ident(ref.column)?.toLowerCase();
  return fromItems(select).some((item) => {
    const table = item.expr ? undefined : ident(item.table)?.toLowerCase();
    if (qualifier && qualifier !== (ident(item.as)?.toLowerCase() ?? table)) return false;
    const cte = table && !ident(item.db) && !ident(item.schema) ? ctes.get(table) : undefined;
    const inner = cte?.body ?? subqueryAst(item.expr) ?? subqueryAst(item.ast);
    // Neither a table nor a query: `(VALUES …) v` or a function
    if (!inner) return !table && qualifier !== undefined;
    const columns: any[] = Array.isArray(inner.columns) ? inner.columns : [];
    const position = cte?.columns.findIndex((c) => c?.toLowerCase() === name) ?? -1;
    const outputs = position >= 0 ? [columns[position]] : columns.filter((c) => (ident(c?.as) ?? (isColumnRef(c?.expr) ? ident(c.expr.column) : null))?.toLowerCase() === name);
    if (outputs.length > 0) return outputs.some((c) => !isBareColumn(c?.expr) || isComputed(inner, c.expr, ctes, depth + 1));
    return columns
      .filter((c) => isColumnRef(c?.expr) && ident(c.expr.column) === '*')
      .some((star) => isComputed(inner, { table: star.expr.table, column: ref.column }, ctes, depth + 1));
  });
}
