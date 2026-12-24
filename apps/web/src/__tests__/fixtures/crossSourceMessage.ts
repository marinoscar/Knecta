/** An answer that joined two connections in memory, and a refusal between them (#649). */
import type { DataChatMessage, ExecutedQuery, StepCombineOutcome } from '../../types';

export const combine: StepCombineOutcome = {
  inputs: [
    { stepId: 2, sourceKey: 'finanzas', datasets: ['invoices'], rowCount: 412 },
    { stepId: 3, sourceKey: 'ventas', datasets: ['customers'], rowCount: 9240 },
  ],
  links: [{ relationship: 'invoices_to_customers', from: 'invoices', to: 'customers', fromKeys: 412, toKeys: 9240, matchedKeys: 405, unmatchedRows: 7, toFiltered: false }],
};

const query = (id: string, stepId: number, over: Partial<ExecutedQuery>): ExecutedQuery => ({
  id, stepId, subQuestionId: null, findingId: null, kind: 'answer', origin: 'model', engine: 'warehouse', dialect: 'postgresql', runnableOnSource: true,
  sql: `SELECT ${id}`, rowCount: 5, truncated: false, durationMs: 10, executedAt: '2026-12-24T10:00:00Z', ...over,
} as ExecutedQuery);

export const queries: ExecutedQuery[] = [
  query('q1', 2, { sourceKey: 'finanzas', rowCount: 412 }),
  query('q2', 3, { sourceKey: 'ventas', rowCount: 9240 }),
  query('q3', 1, { kind: 'combine', engine: 'duckdb', dialect: 'duckdb', runnableOnSource: false }),
];

export const crossSourceMessage = {
  id: 'a-1', chatId: 'ch-1', role: 'assistant', status: 'complete', createdAt: '2026-12-24T10:00:00Z',
  content: 'María López owes the most: **48,210**.',
  metadata: {
    plan: {
      complexity: 'analytical', intent: 'Overdue balance',
      steps: [
        { id: 2, description: 'Read from connection finanzas', strategy: 'sql', datasets: ['invoices'], partOf: 1 },
        { id: 3, description: 'Read from connection ventas', strategy: 'sql', datasets: ['customers'], partOf: 1 },
        { id: 1, description: 'Customers by overdue balance', strategy: 'sql', datasets: ['invoices', 'customers'] },
      ],
    },
    stepResults: [
      { stepId: 2, description: 'Read from connection finanzas', strategy: 'sql', sourceKey: 'finanzas', partOf: 1, sqlResult: { rowCount: 412, columns: ['join_key_1'], data: '', rows: [['PART-ROW-A']] }, chartSpec: { type: 'bar', title: 'Part chart', categories: ['a'], series: [{ label: 'x', data: [1] }] } },
      { stepId: 3, description: 'Read from connection ventas', strategy: 'sql', sourceKey: 'ventas', partOf: 1, sqlResult: { rowCount: 9240, columns: ['join_key_1'], data: '', rows: [['PART-ROW-B']] } },
      { stepId: 1, description: 'Customers by overdue balance', strategy: 'sql', combine, sqlResult: { rowCount: 2, columns: ['full_name', 'open_amount'], data: '', rows: [['María López', 48210], ['Javier Castillo', 37980]] } },
    ],
    sourcesUsed: [{ sourceKey: 'finanzas', label: 'finanzas (SQL Server)' }, { sourceKey: 'ventas', label: 'ventas (Snowflake)' }],
    crossSource: true,
    executedQueries: queries,
    evidence: {
      concepts: [], path: [], mappings: [], metrics: [], datasets: ['invoices', 'customers'], columns: [],
      joins: [{ relationship: 'invoices_to_customers', from: 'invoices', to: 'customers', on: 'invoices.customer_id = customers.id' }],
      filters: [], grain: 'full_name',
      queries: [
        { queryId: 'q1', sql: 'SELECT q1', engine: 'warehouse', rowCount: 412, truncated: false, executedAt: '', sourceKey: 'finanzas' },
        { queryId: 'q2', sql: 'SELECT q2', engine: 'warehouse', rowCount: 9240, truncated: false, executedAt: '', sourceKey: 'ventas' },
        { queryId: 'q3', sql: 'SELECT q3', engine: 'duckdb', rowCount: 2, truncated: false, executedAt: '' },
      ],
      checks: [], caveats: [], source: 'parsed_sql',
    },
  },
} as unknown as DataChatMessage;

const blocked = { fromDataset: 'invoices', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'], relationshipName: 'invoices_to_customers', blockedBy: 'not_checked' };

export const refusalMessage = {
  ...crossSourceMessage,
  id: 'a-2',
  content: 'I cannot answer this question.',
  metadata: {
    cannotAnswer: { reason: 'connection_link_not_checked', detail: 'Not confirmed.', sourceKeys: ['finanzas', 'ventas'] },
    joinPlan: { version: 2, relevantDatasets: [], joinPaths: [], notes: '', steps: [{ stepId: 1, blocked: [blocked] }] },
  },
} as unknown as DataChatMessage;
