import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { render } from '../../utils/test-utils';
import { ChatView } from '../../../components/data-agent/ChatView';
import type { DataChat, DataChatMessage } from '../../../types';
import { evidence, runningEvents } from '../../fixtures/researchMessage';

// The message body is under test elsewhere; here only its actions are shown.
vi.mock('../../../components/data-agent/ChatMessage', () => ({
  ChatMessage: ({ answerActions }: { answerActions?: ReactNode }) => <div data-testid="message">{answerActions}</div>,
}));

const chat: DataChat = {
  id: 'chat-1',
  name: 'Maintenance',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const question: DataChatMessage = {
  id: 'u-1',
  chatId: 'chat-1',
  role: 'user',
  content: 'Which regions have the most overdue work orders?',
  status: 'complete',
  createdAt: '',
};
const answer: DataChatMessage = {
  id: 'a-1',
  chatId: 'chat-1',
  role: 'assistant',
  content: 'Permian leads.',
  status: 'complete',
  createdAt: '',
  metadata: { evidence },
};

function renderView(props: Partial<Parameters<typeof ChatView>[0]> = {}) {
  return render(
    <ChatView
      chat={chat}
      messages={[question, answer]}
      streamEvents={[]}
      isStreaming={false}
      insightsPanelOpen={false}
      sidebarOpen={false}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      onToggleInsightsPanel={vi.fn()}
      onToggleSidebar={vi.fn()}
      {...props}
    />,
  );
}

describe('ChatView — Deep research (DA4.16)', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('"Investigate further" resends the question in Deep research', async () => {
    const user = userEvent.setup();
    const onInvestigateFurther = vi.fn();
    renderView({ onInvestigateFurther });
    await user.click(screen.getByRole('button', { name: 'Investigate further' }));
    expect(onInvestigateFurther).toHaveBeenCalledWith(question.content);
  });

  it('has no "Investigate further" when the page passes no handler (ontology not available)', () => {
    renderView();
    expect(screen.queryByRole('button', { name: 'Investigate further' })).not.toBeInTheDocument();
  });

  it('shows the running research with "Answer now" in place of the typing dots', async () => {
    const user = userEvent.setup();
    const onAnswerNow = vi.fn();
    const running: DataChatMessage = { ...answer, content: '', status: 'generating', metadata: { mode: 'deep_research' } };
    renderView({ messages: [question, running], streamEvents: runningEvents, isStreaming: true, onAnswerNow });
    expect(screen.getByTestId('research-run')).toBeInTheDocument();
    expect(screen.getAllByTestId('message')).toHaveLength(1); // the question only
    await user.click(screen.getByRole('button', { name: 'Answer now' }));
    expect(onAnswerNow).toHaveBeenCalled();
  });
});
