/**
 * Which formulas in SQL that people wrote are a metric of the model (#1348).
 * The metric is written again the way their formulas were, its fields as
 * columns of the tables, by the same code. Two spellings of one formula
 * are then the same text, and the comparison is exact, values aside: a claim
 * holds none. Pure; no text is kept.
 */
import { ident, isColumnRef, parseSelect, sqlDialectOf, type SqlDialect } from '../../common/sql/sql-analysis';
import { nestsTooDeep } from '../../common/sql/sql-text';
import type { OSIDataset } from '../agent/osi/types';
import { sourceColumnOf } from '../elements/source-columns';
import type { RunSource } from '../sources/run-sources';
import { subjectHash } from './claims';
import { usedTables } from './extract/expressions';
import type { ObservedUsage } from './observed-usage';
import type { SelectReading, TracedColumn } from './read-statement';
import { renderExpression, type RenderedExpression } from './render-expression';
import { evidenceTableId, evidenceTableOf } from './run-tables';
import { compileVocabulary, type VocabularyTable } from './vocabulary';

const lc = (s: string) => s.toLowerCase();

/** Gives the claims that are the formula of a metric, whatever name people gave it. */
export function metricMatcher(datasets: readonly OSIDataset[], sources: readonly RunSource[], usage: readonly ObservedUsage[]): (expression: string) => ObservedUsage[] {
  const byFormula = new Map<string, ObservedUsage[]>();
  for (const u of usage) {
    if (u.kind !== 'expression') continue;
    const key = JSON.stringify([u.subjectHash, u.expression]);
    byFormula.set(key, [...(byFormula.get(key) ?? []), u]);
  }
  if (byFormula.size === 0) return () => [];
  const dialects = [...new Set(sources.flatMap((s) => sqlDialectOf(s.dbType) ?? []))];
  const byName = new Map(datasets.map((d) => [lc(d.name), d]));

  return (expression) => {
    const tables = new Map<string, VocabularyTable>();
    /** The table column behind `dataset.field`. */
    const columnOf = (ref: any): TracedColumn | null => {
      const dataset = byName.get(lc(ident(ref.table) ?? ''));
      const field = dataset?.fields?.find((f) => lc(f.name) === lc(ident(ref.column) ?? ''));
      const name = field ? sourceColumnOf(field) : null;
      const at = dataset && name !== null ? evidenceTableOf(dataset, sources) : null;
      if (!at || name === null) return null;
      const id = evidenceTableId(at);
      const table = tables.get(id) ?? compileVocabulary({ tables: [at], denyPatterns: [], maxValuesPerField: 0 }).tables[0];
      tables.set(id, table);
      const column = table.column(name);
      return column ? { table, column, regrouped: false } : null;
    };
    /** The formula alone, read as the only column of a query. */
    const readAs = (dialect: SqlDialect): string | null => {
      const text = `SELECT ${expression} AS metric_value`;
      const read = nestsTooDeep(text, dialect) ? null : parseSelect(text, dialect);
      if (!read?.parsed || read.root.columns?.length !== 1) return null;
      const select: SelectReading = { ast: read.root, sources: [], conditions: [], outer: new Set(), usings: [], parent: null };
      const formula = (): RenderedExpression | null =>
        renderExpression(read.root.columns[0].expr, select, {
          fingerprint: '',
          selects: [select],
          tables: [...tables.values()],
          isName: () => true,
          columnRef: (node) => (isColumnRef(node) ? node : null),
          resolve: (_select, ref) => {
            const traced = columnOf(ref);
            return traced && { source: { kind: 'table', qualifiers: [], table: traced.table }, traced };
          },
          resolveIn: () => null,
        });
      // The first reading finds the tables, by which the second one names the columns
      const rendered = formula() && formula();
      return rendered && rendered.columns.length > 0 ? JSON.stringify([subjectHash({ tables: usedTables(rendered.columns) }), rendered.text]) : null;
    };
    for (const dialect of dialects) {
      const key = readAs(dialect);
      const [at, ...others] = new Set([...tables.values()].map((t) => t.sourceKey));
      // Of two connections no single statement could compute it
      if (key && others.length === 0 && sqlDialectOf(sources.find((s) => s.key === at)?.dbType) === dialect) return byFormula.get(key) ?? [];
    }
    return [];
  };
}
