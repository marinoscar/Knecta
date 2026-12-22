// DA5.2 (#472) wiring: a finished answer's line after a reload comes from
// `metadata.activity`; a trace row shows the reasoning summary when the API
// returns one. Invented, generic data.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ChatView } from '../../../components/data-agent/ChatView';
import { LlmTracesSection } from '../../../components/data-agent/LlmTracesSection';
import type { DataChat, DataChatMessage, LlmTraceRecord } from '../../../types';
import * as api from '../../../services/api';

vi.mock('../../../components/data-agent/ChatMessage', () => ({
  ChatMessage: () => <div data-testid="message" />,
}));
vi.mock('../../../services/api', async (orig) => ({
  ...(await orig<typeof import('../../../services/api')>()),
  getMessageTraces: vi.fn(),
}));

const chat: DataChat = {
  id: 'chat-1',
  name: 'Ventas',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const question: DataChatMessage = { id: 'u-1', chatId: 'chat-1', role: 'user', content: 'do it by location then', status: 'complete', createdAt: '' };
const answer: DataChatMessage = {
  id: 'a-1',
  chatId: 'chat-1',
  role: 'assistant',
  content: 'The south territory leads.',
  status: 'complete',
  createdAt: '',
  metadata: {
    durationMs: 12_000,
    activity: [
      { phase: 'router', kind: 'context_read', detail: { followUp: true }, atMs: 100 },
      { phase: 'router', kind: 'llm_sent', detail: { callIndex: 0, model: 'model-a' }, atMs: 600 },
    ],
  },
};

describe('ChatView after a reload (DA5.2)', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('shows the finished line from metadata.activity, its log closed', async () => {
    const user = userEvent.setup();
    render(
      <ChatView
        chat={chat}
        messages={[question, answer]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
      />,
    );
    const line = screen.getByRole('button', { name: /Answered in 12 s · 2 steps · 1 model call/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    await user.click(line);
    expect(screen.getAllByTestId('activity-entry')).toHaveLength(2);
  });

  it('shows no line for an older answer without activity', () => {
    render(
      <ChatView
        chat={chat}
        messages={[question, { ...answer, metadata: { durationMs: 12_000 } }]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('agent-progress-feed')).not.toBeInTheDocument();
  });
});

describe('LLM trace row (DA5.2)', () => {
  const trace = (reasoningSummary?: string | null): LlmTraceRecord => ({
    id: 't-1',
    messageId: 'a-1',
    phase: 'router',
    callIndex: 0,
    stepId: null,
    purpose: 'Route the question',
    provider: 'openai',
    model: 'model-a',
    temperature: null,
    reasoningSummary,
    structuredOutput: true,
    promptMessages: [],
    responseContent: '{"route":"simple"}',
    toolCalls: null,
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    startedAt: '',
    completedAt: '',
    durationMs: 900,
    error: null,
  });

  it('shows the reasoning summary when the API returns one', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMessageTraces).mockResolvedValue([trace('Territory is the closest match for location.')]);
    render(<LlmTracesSection streamEvents={[]} isLiveMode={false} chatId="chat-1" messageId="a-1" />);
    await user.click(await screen.findByText('Route the question'));
    await waitFor(() => expect(screen.getByTestId('trace-reasoning-summary')).toHaveTextContent('Territory is the closest match for location.'));
  });

  it('shows nothing extra without one', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getMessageTraces).mockResolvedValue([trace(null)]);
    render(<LlmTracesSection streamEvents={[]} isLiveMode={false} chatId="chat-1" messageId="a-1" />);
    await user.click(await screen.findByText('Route the question'));
    expect(screen.queryByTestId('trace-reasoning-summary')).not.toBeInTheDocument();
  });
});
