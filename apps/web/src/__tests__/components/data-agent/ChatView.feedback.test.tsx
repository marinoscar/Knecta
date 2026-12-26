// The feedback switch in the chat (ANS.9, #980): off, an answer has no
// buttons, and a rating already given shows read-only.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import { render, mockUser } from '../../utils/test-utils';
import { ChatView } from '../../../components/data-agent/ChatView';
import { ChatMessage } from '../../../components/data-agent/ChatMessage';
import type { DataChat, DataChatMessage } from '../../../types';

vi.mock('@mui/x-charts', () => ({ BarChart: () => null, LineChart: () => null, PieChart: () => null, ScatterChart: () => null }));

const chat = {
  id: 'c1', name: 'Ventas', ontologyId: 'o1', ontology: { id: 'o1', name: 'Ventas', status: 'ready', datasetCount: 3, semanticModelId: 'm1' },
  ownerId: 'u1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
} as DataChat;
const answer = (feedback?: DataChatMessage['feedback']) =>
  ({ id: 'a1', chatId: 'c1', role: 'assistant', content: 'La venta fue de 120.', status: 'complete', createdAt: '2026-01-01T00:00:00Z', feedback }) as DataChatMessage;
const down = { rating: 'down', reason: 'wrong_number', reviewRequested: true } as DataChatMessage['feedback'];

function show(message: DataChatMessage, { feedbackEnabled, shown = chat }: { feedbackEnabled?: boolean; shown?: DataChat } = {}) {
  render(
    <ChatView
      chat={shown} messages={[message]} streamEvents={[]} isStreaming={false} insightsPanelOpen={false} feedbackEnabled={feedbackEnabled}
      onRename={vi.fn()} onDelete={vi.fn()} onToggleInsightsPanel={vi.fn()} onShare={vi.fn()} onOpenPreferences={vi.fn()}
    />,
    { wrapperOptions: { user: { ...mockUser, permissions: ['data_agent:read', 'data_agent:write'] } } },
  );
}
const buttons = () => screen.queryByRole('group', { name: 'Feedback on this answer' });
const given = () => screen.queryByTestId('given-feedback');

describe('feedback in the chat', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it.each([undefined, true])('shows the buttons with feedbackEnabled=%s', (feedbackEnabled) => {
    show(answer(down), { feedbackEnabled });
    expect(buttons()).toBeInTheDocument();
    expect(given()).not.toBeInTheDocument();
  });

  it('shows nothing under an unrated answer when off', () => {
    show(answer(), { feedbackEnabled: false });
    expect(screen.getByText('La venta fue de 120.')).toBeInTheDocument();
    expect(buttons()).not.toBeInTheDocument();
    expect(given()).not.toBeInTheDocument();
  });

  it('still shows a rating already given when off, with nothing to press', () => {
    show(answer(down), { feedbackEnabled: false });
    expect(buttons()).not.toBeInTheDocument();
    expect(given()).toHaveTextContent('Your rating: Not right · A number is wrong · Review requested');
    expect(given()!.querySelector('button')).toBeNull();
  });

  it('keeps benchmark chats and shared views without any feedback', () => {
    show(answer(down), { feedbackEnabled: false, shown: { ...chat, benchmarkId: 'b1' } as DataChat });
    expect(given()).not.toBeInTheDocument();
    render(<ChatMessage message={answer(down)} />);
    expect(given()).not.toBeInTheDocument();
  });
});
