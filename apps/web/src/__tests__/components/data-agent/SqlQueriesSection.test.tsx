/**
 * DA4.20 (#353): the Insights panel's SQL queries come from
 * metadata.executedQueries, are copyable one by one and all at once, are
 * grouped by finding in a research message, and fall back to the trace parser
 * for messages stored before the change.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { AgentInsightsPanel } from '../../../components/data-agent/AgentInsightsPanel';
import {
  buildCopyAllText,
  buildSqlQueriesView,
  COMBINE_NOTE,
  entriesFromExecutedQueries,
} from '../../../components/data-agent/executedQueries';
import { extractLiveExecutedQueries } from '../../../components/data-agent/insightsUtils';
import type { DataAgentStreamEvent, DataChatMessage, ExecutedQuery, LlmTraceRecord } from '../../../types';

vi.mock('../../../hooks/useElapsedTimer', () => ({ useElapsedTimer: vi.fn(() => '--') }));

const getMessageTraces = vi.fn();
vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getMessageTraces: (...args: unknown[]) => getMessageTraces(...args) };
});

function q(overrides: Partial<ExecutedQuery>): ExecutedQuery {
  return {
    id: 'q1',
    stepId: 1,
    subQuestionId: null,
    findingId: null,
    kind: 'answer',
    origin: 'model',
    engine: 'warehouse',
    dialect: 'postgresql',
    sql: 'SELECT 1',
    runnableOnSource: true,
    rowCount: 6,
    truncated: false,
    durationMs: 412,
    executedAt: '2026-12-21T10:00:00.000Z',
    ...overrides,
  };
}

function message(metadata: NonNullable<DataChatMessage['metadata']>): DataChatMessage {
  return { id: 'm-2', chatId: 'c-1', role: 'assistant', content: 'Answer', status: 'complete', createdAt: '2026-12-21T10:00:00.000Z', metadata };
}

const PLAN = {
  complexity: 'analytical' as const,
  intent: 'Overdue orders',
  steps: [{ id: 1, description: 'Overdue orders by region', strategy: 'sql' }],
};

const STANDARD = [
  q({ id: 'q1', origin: 'repaired', sql: 'SELECT region, COUNT(*) FROM work_orders GROUP BY region' }),
  q({ id: 'q2', kind: 'reconcile', origin: 'code', sql: 'SELECT COUNT(*) FROM work_orders', rowCount: 1, durationMs: 80 }),
];

function renderPanel(msg: DataChatMessage, extra: Partial<Parameters<typeof AgentInsightsPanel>[0]> = {}) {
  return render(
    <AgentInsightsPanel messages={[msg]} streamEvents={[]} isStreaming={false} onClose={vi.fn()} {...extra} />,
  );
}

beforeEach(() => {
  getMessageTraces.mockReset();
  getMessageTraces.mockResolvedValue([]);
});

describe('SQL queries section: Standard answer', () => {
  it('lists the statement that ran, marked Repaired, with row count and duration', () => {
    renderPanel(message({ plan: PLAN, executedQueries: STANDARD }));
    const section = screen.getByTestId('sql-queries-section');
    expect(within(section).getByText('SQL queries')).toBeInTheDocument();
    expect(within(section).getAllByText('Overdue orders by region').length).toBeGreaterThan(0);
    expect(within(section).getByText('Repaired')).toBeInTheDocument();
    expect(within(section).getAllByText('PostgreSQL').length).toBeGreaterThan(0);
    expect(within(section).getByText('6 rows · 412 ms')).toBeInTheDocument();
    // The reconcile query is collapsed under Supporting queries
    expect(within(section).getByText('Supporting queries')).toBeInTheDocument();
  });

  it('puts the section above the execution plan', () => {
    renderPanel(message({ plan: PLAN, executedQueries: STANDARD }));
    const sqlHeading = screen.getByText('SQL queries');
    const planHeading = screen.getByText('Execution plan');
    expect(sqlHeading.compareDocumentPosition(planHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('labels a compiled statement', () => {
    renderPanel(message({ plan: PLAN, executedQueries: [q({ origin: 'compiled' })] }));
    expect(screen.getByText('Compiled')).toBeInTheDocument();
  });

  it('Copy puts the statement on the clipboard from the click handler', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderPanel(message({ plan: PLAN, executedQueries: STANDARD }));
    await user.click(screen.getByRole('button', { name: 'Copy SQL: Overdue orders by region' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(STANDARD[0].sql);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('Copy all copies answer and combine queries in order, each named by a comment line', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const queries = [
      q({ id: 'a', stepId: 1, sql: 'SELECT a FROM t;' }),
      q({ id: 'p', stepId: 1, kind: 'probe', origin: 'code', sql: 'SELECT 1 FROM t LIMIT 1' }),
      q({ id: 'b', stepId: 2, sql: 'SELECT b FROM u' }),
    ];
    renderPanel(
      message({
        plan: { ...PLAN, steps: [{ id: 1, description: 'First step', strategy: 'sql' }, { id: 2, description: 'Second step', strategy: 'sql' }] },
        executedQueries: queries,
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Copy all' }));
    expect(writeText).toHaveBeenCalledWith('-- 1. First step\nSELECT a FROM t;\n\n-- 2. Second step\nSELECT b FROM u;');
  });

  it('shows no section when the answer ran no query', () => {
    renderPanel(message({ plan: PLAN, executedQueries: [] }));
    expect(screen.queryByTestId('sql-queries-section')).toBeNull();
  });
});

describe('SQL queries section: research message', () => {
  const RESEARCH = {
    brief: {
      subQuestions: [
        { id: 'sq1', text: 'How much did maintenance cost rise in Q3?' },
        { id: 'sq2', text: 'Which regions drove the rise?' },
      ],
    },
    report: {
      findings: [
        { id: 'f1', subQuestionId: 'sq1' },
        { id: 'f2', subQuestionId: 'sq2' },
      ],
    },
  };
  const QUERIES = [
    q({ id: 'r1', subQuestionId: 'sq1', findingId: 'f1', sql: 'SELECT SUM(cost) FROM work_orders' }),
    q({ id: 'r2', subQuestionId: 'sq1', findingId: 'f1', kind: 'corroboration', origin: 'code', sql: 'SELECT SUM(cost) FROM wo_lines' }),
    q({
      id: 'r3', subQuestionId: 'sq2', findingId: 'f2', kind: 'combine', engine: 'duckdb', dialect: 'duckdb',
      runnableOnSource: false, sql: 'SELECT * FROM finding_f1',
    }),
  ];

  it('groups the queries by finding with supporting queries collapsed', async () => {
    const user = userEvent.setup();
    renderPanel(message({ executedQueries: QUERIES, research: RESEARCH } as any));
    const groups = screen.getAllByTestId('sql-query-group');
    expect(groups).toHaveLength(2);
    expect(within(groups[0]).getByText('Finding 1')).toBeInTheDocument();
    expect(within(groups[0]).getByText('How much did maintenance cost rise in Q3?')).toBeInTheDocument();
    expect(within(groups[1]).getByText('Finding 2')).toBeInTheDocument();
    await user.click(within(groups[0]).getByText('Finding 1'));
    expect(within(groups[0]).getByText('Supporting queries')).toBeInTheDocument();
  });

  it('explains a combine step that cannot run on the database as one statement', async () => {
    const user = userEvent.setup();
    renderPanel(message({ executedQueries: QUERIES, research: RESEARCH } as any));
    await user.click(screen.getByText('Finding 2'));
    expect(screen.getByText(COMBINE_NOTE)).toBeInTheDocument();
  });

  it('Copy copies the standalone statement of a combine query when there is one', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const standalone = 'WITH finding_f1 AS (SELECT SUM(cost) FROM work_orders) SELECT * FROM finding_f1';
    const queries = [QUERIES[0], { ...QUERIES[2], standaloneSql: standalone }];
    renderPanel(message({ executedQueries: queries, research: RESEARCH } as any));
    await user.click(screen.getByText('Finding 2'));
    expect(screen.queryByText(COMBINE_NOTE)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Copy SQL: Which regions drove the rise?' }));
    expect(writeText).toHaveBeenCalledWith(standalone);
  });
});

describe('SQL queries section: messages stored before #353', () => {
  it('still shows the queries read out of the traces', async () => {
    const trace = {
      id: 't1', messageId: 'm-2', phase: 'sql_builder', callIndex: 0, stepId: null, purpose: 'sql', provider: 'openai', model: 'gpt',
      temperature: null, structuredOutput: true, promptMessages: [], responseContent: JSON.stringify({ queries: [{ stepId: 1, description: 'Count orders', fullSql: 'SELECT COUNT(*) FROM orders' }] }),
      toolCalls: null, promptTokens: 1, completionTokens: 1, totalTokens: 2, startedAt: '2026-12-21T10:00:00.000Z', completedAt: '2026-12-21T10:00:01.000Z', durationMs: 1000, error: null,
    } as unknown as LlmTraceRecord;
    getMessageTraces.mockResolvedValue([trace]);
    renderPanel(message({ plan: PLAN }), { chatId: 'c-1' });
    await waitFor(() => expect(screen.getByText('Step 1: Count orders')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Copy SQL: Step 1: Count orders' })).toBeInTheDocument();
  });
});

describe('executed queries helpers', () => {
  it('builds the live list from query_database tool events', () => {
    const events = [
      { type: 'tool_start', name: 'query_database', stepId: 1, args: { sql: 'SELECT 1' } },
      { type: 'tool_start', name: 'query_database', stepId: 1, args: { sql: 'SELECT 2' } },
      { type: 'tool_end', name: 'query_database', stepId: 1, queryId: 'step-1', result: '3 rows returned', warehouse: { rows: 3, repaired: true, executeMs: 40 } },
      { type: 'tool_end', name: 'empty_result_probe', stepId: 1 },
    ] as unknown as DataAgentStreamEvent[];
    const live = extractLiveExecutedQueries(events);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ id: 'step-1', sql: 'SELECT 2', origin: 'repaired', rowCount: 3, durationMs: 40 });
  });

  it('uses the whole entry when the event carries it', () => {
    const entry = q({ id: 'x', sql: 'SELECT 9' });
    const events = [{ type: 'tool_end', name: 'query_database', queryId: 'x', executedQuery: entry }] as unknown as DataAgentStreamEvent[];
    expect(extractLiveExecutedQueries(events)).toEqual([entry]);
  });

  it('Copy all leaves supporting queries out and notes a combine step that cannot run as one statement', () => {
    const entries = entriesFromExecutedQueries([
      q({ id: 'a', sql: 'SELECT a' }),
      q({ id: 'c', kind: 'corroboration', sql: 'SELECT c' }),
      q({ id: 'e', kind: 'exploration', sql: 'SELECT e' }),
      q({ id: 'd', stepId: 2, kind: 'combine', engine: 'duckdb', runnableOnSource: false, sql: 'SELECT * FROM finding_f1' }),
    ]);
    const text = buildCopyAllText(entries);
    expect(text).not.toContain('SELECT c');
    expect(text).not.toContain('SELECT e');
    expect(buildSqlQueriesView(entries, { research: false }).supporting.map((e) => e.kind)).toEqual(['corroboration', 'exploration']);
    expect(text).toContain('-- 2. Step 2 (combine)\n-- Ran on combined results');
  });

  it('groups queries without a finding id by their sub-question', () => {
    const entries = entriesFromExecutedQueries([q({ id: 'a', subQuestionId: 'sq1' }), q({ id: 'b', stepId: null })]);
    const view = buildSqlQueriesView(entries, { subQuestions: [{ id: 'sq1', text: 'What?' }] });
    expect(view.research).toBe(true);
    expect(view.groups.map((g) => g.title)).toEqual(['Sub-question 1', 'Other queries']);
  });
});
