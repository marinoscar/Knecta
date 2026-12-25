// #817: the chat while an answer is written with no stream open here, and an
// answer that was stopped. Invented, generic data.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { ChatView } from '../../../components/data-agent/ChatView';
import type { DataChat, DataChatMessage } from '../../../types';

// The charts of a message do not load in jsdom, and none is shown here
vi.mock('@mui/x-charts', () => ({
  BarChart: (props: any) => <div data-testid="bar-chart" data-height={props.height} />,
  LineChart: (props: any) => <div data-testid="line-chart" data-height={props.height} />,
  PieChart: (props: any) => <div data-testid="pie-chart" data-height={props.height} />,
  ScatterChart: (props: any) => <div data-testid="scatter-chart" data-height={props.height} />,
}));

const chat: DataChat = {
  id: 'chat-1',
  name: 'Ventas',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const question: DataChatMessage = { id: 'u-1', chatId: 'chat-1', role: 'user', content: 'Sales by city?', status: 'complete', createdAt: '' };
const answer = (over: Partial<DataChatMessage>): DataChatMessage => ({
  id: 'a-1',
  chatId: 'chat-1',
  role: 'assistant',
  content: '',
  status: 'generating',
  createdAt: new Date().toISOString(),
  ...over,
});
const activity = [
  { phase: 'router', kind: 'context_read', detail: { followUp: false }, atMs: 100 },
  { phase: 'router', kind: 'llm_sent', detail: { callIndex: 0, model: 'model-a' }, atMs: 600 },
];

function show(messages: DataChatMessage[], props: { connectionLost?: boolean; isStreaming?: boolean; onStop?: () => void } = {}) {
  return render(
    <ChatView
      chat={chat}
      messages={messages}
      streamEvents={[]}
      isStreaming={false}
      insightsPanelOpen={false}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      onToggleInsightsPanel={vi.fn()}
      {...props}
    />,
  );
}

describe('ChatView: catching up with an answer (#817)', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('says that the connection is lost, outside the scrolling thread', () => {
    show([question, answer({})], { connectionLost: true, isStreaming: true });
    const notice = screen.getByRole('status', { name: '' });
    expect(notice).toHaveTextContent('Connection lost.');
    const thread = screen.getByText('Sales by city?').closest<HTMLElement>('[data-testid="chat-thread"]');
    expect(thread).toBeInTheDocument();
    expect(thread).not.toContainElement(notice);
    expect(screen.getByText(/Your answer is still being written on Knecta/)).toBeInTheDocument();
  });

  it('shows no notice with the connection, and none once the answer ended', () => {
    const { unmount } = show([question, answer({})], { isStreaming: true });
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    unmount();
    show([question, answer({ status: 'complete', content: 'Monterrey leads.' })], { connectionLost: true });
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('shows the stored activity of an answer that is still being written', () => {
    show([question, answer({ metadata: { activity } })], { isStreaming: true });
    const feed = screen.getByTestId('agent-progress-feed');
    expect(feed).toHaveAttribute('data-state', 'running');
    expect(screen.getByTestId('activity-line-elapsed')).toBeInTheDocument();
  });

  it('shows a stopped answer with what was written, not as failed or running', () => {
    show([question, answer({ status: 'cancelled', content: 'Monterrey leads', metadata: { activity, durationMs: 4000 } })]);
    expect(screen.getByText('Monterrey leads')).toBeInTheDocument();
    expect(screen.getByTestId('message-interrupted')).toHaveTextContent('Stopped. This answer is incomplete.');
    expect(screen.getByTestId('agent-progress-feed')).toHaveAttribute('data-state', 'stopped');
    expect(screen.queryByTestId('activity-line-elapsed')).not.toBeInTheDocument();
  });
});
