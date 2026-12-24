/** Answers of the dataset query routes for the tests of #672. No real data: the names are made up. */
import type { QueryTestResult } from '../../../../../../services/semanticModelDatasetQueries';

export const SQL = 'SELECT c.id, c.email, d.segment FROM public.customers c JOIN public.customer_details d ON d.customer_id = c.id';

export const reads = [
  { sourceKey: 'main', database: 'retail', schema: 'public', table: 'customers' },
  { sourceKey: 'main', database: 'retail', schema: 'public', table: 'customer_details' },
];

export const passed = (over: Partial<QueryTestResult> = {}): QueryTestResult => ({
  status: 'passed',
  checks: [
    { name: 'read_only', outcome: 'passed' },
    { name: 'tables_exist', outcome: 'passed' },
    { name: 'runs', outcome: 'passed' },
    { name: 'column_names', outcome: 'passed' },
  ],
  problems: [],
  columns: [
    { name: 'id', dataType: 'integer', fromTable: 'retail.public.customers' },
    { name: 'email', dataType: 'text', fromTable: 'retail.public.customers', hidden: true },
    { name: 'segment', dataType: 'text', fromTable: 'retail.public.customer_details' },
  ],
  reads,
  rows: [
    [1, '[hidden]', 'ROW-VALUE-GOLD'],
    [2, '[hidden]', 'ROW-VALUE-SILVER'],
  ],
  rowCount: 2,
  rowCountReason: null,
  truncated: false,
  durationMs: 420,
  readOnlyLogin: true,
  readOnlySession: 'in_place',
  ...over,
});

export const blocked = (): QueryTestResult => ({
  status: 'blocked',
  checks: [
    { name: 'read_only', outcome: 'failed' },
    { name: 'tables_exist', outcome: 'not_run' },
    { name: 'runs', outcome: 'not_run' },
    { name: 'column_names', outcome: 'not_run' },
  ],
  problems: [
    { code: 'writes_data', line: 2, column: 1 },
    { code: 'multiple_statements', line: 2, column: 1 },
  ],
  columns: [],
  reads: [],
  rows: [],
  rowCount: null,
  rowCountReason: null,
  truncated: false,
  durationMs: 2,
  readOnlyLogin: 'unknown',
  readOnlySession: 'not_checked',
});
