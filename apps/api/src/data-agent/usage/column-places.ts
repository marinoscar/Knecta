import { datasetOfTable, datasetsIn, ident, isColumnRef, isSelect, outlineSql, tableKey, type DatasetTableRef, type SqlAnalysis, type SqlDialect } from '../agent/sql/sql-analysis';
import { aliasRefs, nodesOf } from './read-grouping';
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
/** `dataset.column` in lower case; null when nothing speaks against the column of the formula. */
export type Place = string | typeof UNSURE | null;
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
 * columns in different places is left out: the words do not say which it is.
 */
function tracedNames(sql: string, dialect: SqlDialect, refs: DatasetTableRef[]): Map<string, string> | null {
  const outline = outlineSql(sql, dialect);
  if (!outline) return null;
  const found = new Map<string, string | null>();
  for (const select of nodesOf(outline.root, isSelect)) {
    // `ORDER BY amount` names the result, not the column
    const aliases = new Set(aliasRefs(select));
    for (const ref of nodesOf(Object.values(select), isColumnRef, true)) {
      const column = ident(ref.column);
      if (!column || aliases.has(ref)) continue;
      const trace = outline.trace(select, ref);
      const dataset = trace && datasetOfKey(trace.table, outline.analysis.tables, refs)?.dataset;
      const place = trace && dataset ? placeName(dataset, trace.column) : null;
      const name = placeName(ident(ref.table) ?? '', column);
      found.set(name, found.has(name) && found.get(name) !== place ? null : place);
    }
  }
  return new Map([...found].flatMap(([name, place]) => (place === null ? [] : [[name, place] as const])));
}
