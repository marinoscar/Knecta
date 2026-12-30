/** What a statement filters and groups by, per table column (#1346). Pure. */
import { claimTable, type StatementClaim } from '../claims';
import { columnCondition, conditionLeaves } from '../conditions';
import { groupedColumns, type StatementReading } from '../read-statement';
import type { EvidenceVocabulary } from '../vocabulary';

/** Comparisons of a column with a value in an ON or a WHERE, those of an OR included. */
export function extractFilters(statement: StatementReading, vocabulary: EvidenceVocabulary): StatementClaim[] {
  return statement.selects.flatMap((select) =>
    select.conditions.flatMap(conditionLeaves).flatMap((node): StatementClaim[] => {
      const condition = columnCondition(node, select, statement, vocabulary);
      if (!condition) return [];
      const { table, column } = condition.traced;
      return [{ kind: 'filter', subject: { tables: [claimTable(table, [column.name])] }, expression: condition.expression, alias: null, filters: [] }];
    }),
  );
}

/** The columns of each GROUP BY. */
export const extractGroupings = (statement: StatementReading): StatementClaim[] =>
  statement.selects.flatMap((select) =>
    groupedColumns(statement, select).map(
      ({ table, column }): StatementClaim => ({ kind: 'grouping', subject: { tables: [claimTable(table, [column.name])] }, expression: null, alias: null, filters: [] }),
    ),
  );
