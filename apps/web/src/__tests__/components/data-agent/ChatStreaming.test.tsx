/**
 * DA2.10 — streamed answer text and the early result table.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ChatView } from '../../../components/data-agent/ChatView';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import { ChatInput } from '../../../components/data-agent/ChatInput';
import { StepResultPreview, extractEarlyResults } from '../../../components/data-agent/StepResultPreview';
import type { DataChat, DataChatMessage, DataAgentStreamEvent } from '../../../types';

vi.mock('@mui/x-charts', () => ({
  BarChart: () => <div data-testid="bar-chart" />,
  LineChart: () => <div data-testid="line-chart" />,
  PieChart: () => <div data-testid="pie-chart" />,
  ScatterChart: () => <div data-testid="scatter-chart" />,
}));

const chat: DataChat = {
  id: 'chat-1',
  name: 'Revenue by region',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const user: DataChatMessage = {
  id: 'u-1', chatId: 'chat-1', role: 'user', content: 'Revenue by region?', status: 'complete', createdAt: '2026-01-01T00:00:00Z',
};

const assistant = (overrides: Partial<DataChatMessage> = {}): DataChatMessage => ({
  id: 'a-1', chatId: 'chat-1', role: 'assistant', content: '', status: 'generating', createdAt: '2026-01-01T00:00:01Z', ...overrides,
});

const stepResult = (overrides: Partial<DataAgentStreamEvent> = {}): DataAgentStreamEvent => ({
  type: 'step_result',
  stepId: 1,
  columns: ['region', 'revenue'],
  rows: [['West', 20], ['East', null]],
  rowCount: 2,
  truncated: false,
  ...overrides,
});

const phaseEvents: DataAgentStreamEvent[] = [
  { type: 'phase_start', phase: 'executor', description: 'Executing queries and analysis' },
  { type: 'phase_complete', phase: 'executor' },
  { type: 'phase_start', phase: 'explainer', description: 'Synthesizing answer' },
];

function renderView(messages: DataChatMessage[], streamEvents: DataAgentStreamEvent[], isStreaming = true) {
  return render(
    <ChatView
      chat={chat}
      messages={messages}
      streamEvents={streamEvents}
      isStreaming={isStreaming}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      insightsPanelOpen={false}
      onToggleInsightsPanel={vi.fn()}
    />,
  );
}

describe('streaming answer in the chat', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('renders the early result table under the progress feed before the narrative starts', () => {
    renderView([user, assistant()], [...phaseEvents, stepResult()]);

    const preview = screen.getByRole('region', { name: 'Query results so far' });
    expect(within(preview).getByText('region')).toBeInTheDocument();
    expect(within(preview).getByText('West')).toBeInTheDocument();
    expect(within(preview).getByText('NULL')).toBeInTheDocument();
    expect(within(preview).getByText('2 rows')).toBeInTheDocument();
    // The progress feed (#357) is shown above it, the running step last
    const feed = screen.getByTestId('agent-progress-feed');
    expect(within(feed).getByText('Writing the answer')).toBeInTheDocument();
    expect(feed.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows streamed text as it arrives, with the early table still visible', () => {
    renderView([user, assistant({ content: 'West leads with **20**' })], [...phaseEvents, stepResult()]);

    expect(screen.getByText(/West leads with/)).toBeInTheDocument();
    expect(screen.getByText('20', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByTestId('step-result-preview')).toBeInTheDocument();
  });

  it('replaces the early table with the final message on message_complete', () => {
    renderView(
      [user, assistant({ content: 'West leads with 20.', status: 'complete', metadata: {} })],
      [...phaseEvents, stepResult(), { type: 'message_complete', content: 'West leads with 20.' }],
      false,
    );

    expect(screen.queryByTestId('step-result-preview')).not.toBeInTheDocument();
    expect(screen.getByText('West leads with 20.')).toBeInTheDocument();
  });

  it('jumps (no smooth animation) while streaming so auto-scroll keeps up', () => {
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    renderView([user, assistant({ content: 'Partial' })], phaseEvents, true);
    expect(spy).toHaveBeenLastCalledWith({ behavior: 'auto' });
  });
});

describe('StepResultPreview', () => {
  it('says how many rows are shown when the result was capped', () => {
    const rows = Array.from({ length: 50 }, (_, i) => [`r${i}`, i]);
    render(<StepResultPreview events={[stepResult({ rows, rowCount: 812, truncated: true })]} />);
    expect(screen.getByText('812 rows (showing first 50)')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(51);
  });

  it('labels each step when there are several, in step order, latest result per step', () => {
    const results = extractEarlyResults([
      stepResult({ stepId: 2, rowCount: 1, rows: [['b', 1]] }),
      stepResult({ stepId: 1, rowCount: 3 }),
      stepResult({ stepId: 1, rowCount: 1, rows: [['a', 1]] }),
    ]);
    expect(results.map((r) => [r.stepId, r.rowCount])).toEqual([[1, 1], [2, 1]]);

    render(<StepResultPreview events={[stepResult({ stepId: 2 }), stepResult({ stepId: 1 })]} />);
    expect(screen.getByText('Step 1 · 2 rows')).toBeInTheDocument();
    expect(screen.getByText('Step 2 · 2 rows')).toBeInTheDocument();
  });

  it('writes each cell as the final table does: formats of the event, else by name and values (NF.2)', () => {
    const rows = [
      [2023, 900, '02134', '2026-12-01T00:00:00.000Z', null],
      [2024, 1200.5, '10001', '2026-12-02T00:00:00.000Z', 'a'],
    ];
    const columns = ['order_year', 'total', 'zip', 'day', 'note'];
    const formats = [{ kind: 'year', source: 'sql' } as const, { kind: 'amount', decimals: 2, source: 'sql' } as const, null, null, null];
    expect(extractEarlyResults([stepResult({ columns, rows, formats })])[0].formats).toEqual(formats);

    for (const given of [formats, undefined]) {
      const { unmount } = render(<StepResultPreview events={[stepResult({ columns, rows, formats: given })]} />);
      const cells = screen.getAllByRole('cell').map((c) => c.textContent);
      expect(cells.slice(0, 5)).toEqual(['2023', given ? '900.00' : '900.0', '02134', '2026-12-01', 'NULL']);
      expect(screen.getByRole('columnheader', { name: 'order_year' })).toHaveClass('MuiTableCell-alignLeft');
      expect(screen.getByRole('columnheader', { name: 'total' })).toHaveClass('MuiTableCell-alignRight');
      unmount();
    }
  });

  it('renders nothing without step results', () => {
    const { container } = render(<StepResultPreview events={phaseEvents} />);
    expect(container.querySelector('[data-testid="step-result-preview"]')).toBeNull();
  });
});

describe('Stop', () => {
  it('marks a partial answer as interrupted', () => {
    render(<ChatMessage message={assistant({ content: 'Revenue grew', status: 'failed', interrupted: true })} />);
    expect(screen.getByText('Revenue grew')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Stopped. This answer is incomplete.');
  });

  it('says so when nothing was written yet', () => {
    render(<ChatMessage message={assistant({ status: 'failed', interrupted: true })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Stopped before an answer was written.');
  });

  it('shows no interrupted note on a normal answer', () => {
    render(<ChatMessage message={assistant({ content: 'Done', status: 'complete' })} />);
    expect(screen.queryByTestId('message-interrupted')).not.toBeInTheDocument();
  });

  it('turns the send button into Stop while streaming', async () => {
    const onStop = vi.fn();
    const u = userEvent.setup();
    const { rerender } = render(<ChatInput onSend={vi.fn()} isStreaming onStop={onStop} />);

    await u.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    rerender(<ChatInput onSend={vi.fn()} isStreaming={false} onStop={onStop} />);
    expect(screen.queryByRole('button', { name: 'Stop generating' })).not.toBeInTheDocument();
  });

  it('keeps the disabled send button when no Stop handler is given', () => {
    render(<ChatInput onSend={vi.fn()} isStreaming />);
    expect(screen.queryByRole('button', { name: 'Stop generating' })).not.toBeInTheDocument();
  });
});
