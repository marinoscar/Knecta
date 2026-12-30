/**
 * How people compute numbers (#1346): the columns of a select list that have
 * an alias and hold an aggregate, with the tables they read and the filters
 * beside them. Pure.
 *
 * Left out: a column whose alias is written as a text, a window function, a subquery, a column that is computed or
 * regrouped by another query below, and anything `renderExpression` does not
 * know.
 */
import { ident } from '../../../common/sql/sql-analysis';
import { byText, claimTable, tableId, type ClaimTable, type StatementClaim } from '../claims';
import { columnCondition } from '../conditions';
import { holdsOnly } from '../literal-rule';
import { aggregates, type SelectReading, type StatementReading, type TracedColumn } from '../read-statement';
import { renderExpression } from '../render-expression';
import type { EvidenceVocabulary } from '../vocabulary';

export const MAX_ALIAS_LENGTH = 128;

/** An alias on one line, at most 128 characters. One written as a text is a literal, and none is kept. */
function aliasOf(item: any, statement: StatementReading): string | null {
  const written = ident(item?.as);
  if (!written || !statement.isName(written)) return null;
  return written.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, MAX_ALIAS_LENGTH) || null;
}

export function extractExpressions(statement: StatementReading, vocabulary: EvidenceVocabulary): StatementClaim[] {
  return statement.selects.flatMap((select) => {
    const items: any[] = Array.isArray(select.ast.columns) ? select.ast.columns : [];
    return items.flatMap((item): StatementClaim[] => {
      const alias = aliasOf(item, statement);
      if (!alias || !aggregates(item.expr)) return [];
      const rendered = renderExpression(item.expr, select, statement, vocabulary.keepsValues);
      if (!rendered || !holdsOnly(rendered.text, [])) return [];
      const tables = rendered.columns.length > 0 ? usedTables(rendered.columns) : readTables(select);
      if (tables.length === 0) return [];
      return [{ kind: 'expression', subject: { tables }, expression: rendered.text, alias, filters: filtersOf(select, statement, vocabulary) }];
    });
  });
}

const inOrder = (tables: ClaimTable[]): ClaimTable[] => tables.sort((a, b) => byText(tableId(a), tableId(b)));

/** The tables of the columns of an expression, as the subject of its claim. */
export function usedTables(columns: TracedColumn[]): ClaimTable[] {
  const byTable = new Map<TracedColumn['table'], string[]>();
  for (const c of columns) byTable.set(c.table, [...(byTable.get(c.table) ?? []), c.column.name]);
  return inOrder([...byTable].map(([table, names]) => claimTable(table, names.sort(byText))));
}

/** The tables of `COUNT(*)`: those of its FROM list; none when it also counts rows of something else. */
function readTables(select: SelectReading): ClaimTable[] {
  const tables = select.sources.map((s) => (s.kind === 'table' ? s.table : null));
  return tables.every((t) => t !== null) ? inOrder([...new Set(tables)].map((t) => claimTable(t))) : [];
}

/** The filters on what a SELECT reads that all hold at once: its own, and those of the queries its rows come from. */
function filtersOf(select: SelectReading, statement: StatementReading, vocabulary: EvidenceVocabulary): StatementClaim['filters'] {
  const found = new Map<string, StatementClaim['filters'][number]>();
  const seen = new Set<SelectReading>();
  const read = (from: SelectReading) => {
    if (seen.has(from)) return;
    seen.add(from);
    for (const node of from.conditions) {
      if (from.outer.has(node)) continue;
      const condition = columnCondition(node, from, statement, vocabulary);
      if (!condition) continue;
      const { columns: _none, ...table } = claimTable(condition.traced.table);
      const filter = { ...table, column: condition.traced.column.name, expression: condition.expression };
      found.set(JSON.stringify(filter), filter);
    }
    for (const source of from.sources) {
      // Each query of a set operation has filters of its own
      if (source.kind === 'derived' && source.output?.selects.length === 1) read(source.output.selects[0]);
    }
  };
  read(select);
  return [...found].sort(([a], [b]) => byText(a, b)).map(([, filter]) => filter);
}
