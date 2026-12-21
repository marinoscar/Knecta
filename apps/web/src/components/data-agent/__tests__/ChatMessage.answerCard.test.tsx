import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { render } from '../../../__tests__/utils/test-utils';
import { ChatMessage } from '../ChatMessage';
import { findInsightsSqlSection } from '../insightsFocus';
import type { DataChatMessage, Evidence } from '../../../types';

vi.mock('@mui/x-charts', () => ({
  BarChart: () => <div data-testid="bar-chart" />,
  LineChart: () => <div data-testid="line-chart" />,
  PieChart: () => <div data-testid="pie-chart" />,
  ScatterChart: () => <div data-testid="scatter-chart" />,
}));
vi.mock('react-syntax-highlighter', () => ({
  Prism: ({ children }: any) => <pre>{children}</pre>,
}));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({
  oneDark: {},
}));

const sql = "SELECT a.region, COUNT(*) AS overdue_orders FROM work_orders w JOIN assets a ON a.id = w.asset_id GROUP BY a.region";

const evidence: Evidence = {
  concepts: [{ name: 'Work order', definition: 'A request to inspect or repair an asset.', rulesApplied: [] }],
  path: ['A work order belongs to an asset.'],
  mappings: [{ concept: 'Work order', dataset: 'work_orders', fields: ['status', 'due_date'] }],
  metrics: [{ name: 'overdue_work_orders', expression: "COUNT(*) FILTER (WHERE status <> 'completed')", fingerprint: 'f', usage: 'verbatim' }],
  datasets: ['work_orders', 'assets'],
  columns: ['work_orders.status', 'assets.region'],
  joins: [{ relationship: 'work_order_asset', from: 'work_orders', to: 'assets', on: 'work_orders.asset_id = assets.id' }],
  filters: [
    { column: 'work_orders.status', operator: '<>', value: "'completed'", resolvedFrom: 'value_index' },
    { column: 'work_orders.due_date', operator: '>=', value: "DATE '2026-12-01'" },
  ],
  timeWindow: '1 to 21 December 2026',
  grain: 'region',
  queries: [{ queryId: 'step-1', sql, engine: 'warehouse', rowCount: 3, truncated: false, executedAt: '2026-12-21T10:00:00Z' }],
  checks: [{ name: 'row_count', outcome: 'ok', detail: '3 rows' }],
  caveats: ['December is not complete. Figures cover 21 days.'],
  source: 'parsed_sql',
};

const content =
  'Permian has the most overdue work orders this month: **128** of 289.\n\n| Region | Overdue orders |\n|---|---:|\n| Permian | 128 |\n| Bakken | 64 |\n\nEagle Ford follows with 97.';

function cardMessage(over: Partial<NonNullable<DataChatMessage['metadata']>> = {}): DataChatMessage {
  return {
    id: 'msg-6',
    chatId: 'ch-4',
    role: 'assistant',
    content,
    status: 'complete',
    createdAt: '2026-12-21T10:00:00Z',
    metadata: {
      datasetsUsed: ['work_orders', 'assets'],
      verificationReport: { status: 'passed', passed: true, checks: [] },
      caveats: ['December is not complete. Figures cover 21 days.'],
      verifiedQueryUsed: { id: 'vq-9', question: 'Overdue work orders by region for a month' },
      evidence,
      stepResults: [
        {
          stepId: 1,
          description: 'Overdue work orders by region',
          strategy: 'sql',
          sqlResult: {
            rowCount: 3,
            columns: ['region', 'overdue_orders'],
            data: 'region | overdue_orders\n--- | ---\nPermian | 128',
            rows: [['Permian', 128], ['Eagle Ford', 97], ['Bakken', 64]],
          },
          columns: [
            { name: 'region', label: 'Region', type: 'string' },
            { name: 'overdue_orders', label: 'Overdue orders', type: 'number' },
          ],
          chartSpec: {
            type: 'bar',
            title: 'Overdue work orders by region',
            categories: ['Permian', 'Eagle Ford', 'Bakken'],
            series: [{ label: 'Overdue orders', data: [128, 97, 64] }],
            alternatives: ['bar', 'line', 'pie'],
          },
        },
      ],
      ...over,
    },
  } as DataChatMessage;
}

/** Document order of two elements. */
function before(a: Element, b: Element): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe('ChatMessage answer card (DA4.21)', () => {
  it('renders headline, how I read, chart, table, limitations, then the status row, in that order', () => {
    render(<ChatMessage message={cardMessage()} onViewSql={vi.fn()} />);
    const order = [
      screen.getByTestId('answer-headline'),
      screen.getByTestId('how-i-read'),
      screen.getByTestId('answer-chart'),
      screen.getByTestId('result-table'),
      screen.getByTestId('answer-limitations'),
      screen.getByTestId('answer-status-row'),
    ];
    for (let i = 1; i < order.length; i++) expect(before(order[i - 1], order[i])).toBe(true);
    expect(screen.getByTestId('answer-headline')).toHaveTextContent('Permian has the most overdue work orders this month: 128 of 289.');
    expect(screen.getByText('Eagle Ford follows with 97.')).toBeInTheDocument();
  });

  it('does not render the Markdown table the model wrote; the table comes from the rows', () => {
    render(<ChatMessage message={cardMessage()} />);
    const tables = screen.getAllByRole('table');
    expect(tables).toHaveLength(1);
    expect(within(tables[0]).getByText('Eagle Ford')).toBeInTheDocument(); // only in the stored rows
    expect(screen.getByRole('button', { name: 'Overdue orders' })).toBeInTheDocument();
  });

  it('"How I read your question" shows measure, grouping, period, filters and data from the evidence', () => {
    render(<ChatMessage message={cardMessage()} />);
    const reading = screen.getByTestId('how-i-read');
    expect(reading).toHaveTextContent('How I read your question');
    expect(reading).toHaveTextContent('MeasureOverdue work orders');
    expect(reading).toHaveTextContent('Grouped byRegion');
    expect(reading).toHaveTextContent('Period1 to 21 December 2026');
    expect(reading).toHaveTextContent('Status is not "completed" (matched from stored values)');
    expect(reading).toHaveTextContent('Due date is from "2026-12-01"');
    expect(reading).toHaveTextContent('DataWork order, Assets');
    // The full receipt stays behind "Details"
    expect(within(reading).getByRole('button', { name: 'Details' })).toBeInTheDocument();
    expect(screen.queryByText('How this was answered')).not.toBeInTheDocument();
  });

  it('hides "How I read your question" without an evidence receipt', () => {
    render(<ChatMessage message={cardMessage({ evidence: undefined })} />);
    expect(screen.queryByTestId('how-i-read')).not.toBeInTheDocument();
    expect(screen.getByTestId('result-table')).toBeInTheDocument();
  });

  it('status row: verification, dataset count, verified-query badge and View SQL', () => {
    const onViewSql = vi.fn();
    render(<ChatMessage message={cardMessage()} onViewSql={onViewSql} answerActions={<button type="button">Helpful</button>} />);
    const row = screen.getByTestId('answer-status-row');
    expect(row).toHaveTextContent('Verified');
    expect(row).toHaveTextContent('2 datasets');
    expect(row).toHaveTextContent('Based on a verified query');
    fireEvent.click(within(row).getByRole('button', { name: 'View SQL' }));
    expect(onViewSql).toHaveBeenCalledTimes(1);
    expect(within(screen.getByTestId('answer-actions')).getByRole('button', { name: 'Helpful' })).toBeInTheDocument();
  });

  it('answer feedback (#351) sits once in the status row, before other actions', () => {
    render(<ChatMessage message={cardMessage()} feedbackChatId="ch-1" answerActions={<button type="button">Share</button>} />);
    const actions = screen.getByTestId('answer-actions');
    expect(screen.getAllByLabelText('Feedback on this answer')).toHaveLength(1);
    expect(within(actions).getByLabelText('Feedback on this answer')).toBeInTheDocument();
    expect(within(actions).getByTestId('answer-feedback')).toHaveAttribute('data-variant', 'inline');
    expect(within(actions).getByRole('button', { name: 'Share' })).toBeInTheDocument();
  });

  it('a message stored before the card (no rows) renders as before: Markdown table, no card parts', () => {
    const old = cardMessage();
    old.metadata!.stepResults = old.metadata!.stepResults!.map((s) => ({
      ...s,
      columns: undefined,
      sqlResult: { rowCount: 3, columns: ['region', 'overdue_orders'], data: '' },
      chartSpec: { ...s.chartSpec!, alternatives: undefined },
    }));
    old.metadata!.evidence = undefined;
    render(<ChatMessage message={old} onViewSql={vi.fn()} />);
    expect(screen.queryByTestId('answer-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('how-i-read')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View SQL' })).not.toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveTextContent('Bakken'); // the model's Markdown table
    expect(screen.getByTestId('bar-chart')).toBeInTheDocument();
  });

  it('a conversational answer keeps the chat-bubble layout', () => {
    const msg = cardMessage({ plan: { complexity: 'conversational', intent: 'greeting', steps: [] } });
    render(<ChatMessage message={msg} />);
    expect(screen.queryByTestId('answer-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('result-table')).not.toBeInTheDocument();
  });
});

describe('findInsightsSqlSection', () => {
  it('finds the marked section, else the SQL heading inside the Insights panel', () => {
    document.body.innerHTML = '<div data-insights-panel><div class="MuiBox-root"><h6 class="MuiTypography-subtitle2">SQL Queries</h6></div></div>';
    expect(findInsightsSqlSection()?.textContent).toBe('SQL Queries');
    document.body.innerHTML = '<div data-insights-panel><section data-insights-section="sql">x</section></div>';
    expect(findInsightsSqlSection()?.tagName).toBe('SECTION');
    document.body.innerHTML = '<h6>SQL Queries</h6>';
    expect(findInsightsSqlSection()).toBeNull();
    document.body.innerHTML = '';
  });
});
