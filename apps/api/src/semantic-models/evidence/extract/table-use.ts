import { claimTable, type StatementClaim } from '../claims';
import type { StatementReading } from '../read-statement';

/** The selected tables a statement reads, wherever it reads them. */
export const extractTableUse = (statement: StatementReading): StatementClaim[] =>
  statement.tables.map((table) => ({ kind: 'table_use', subject: { tables: [claimTable(table)] }, expression: null, alias: null, filters: [] }));
