import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ChatView } from '../../../components/data-agent/ChatView';
import { mockViewportWidth } from '../../utils/viewport';
import type { DataChat } from '../../../types';

// The thread's children pull in charts; the frame is what is under test here.
vi.mock('../../../components/data-agent/ChatMessage', () => ({
  ChatMessage: () => null,
}));
vi.mock('../../../components/data-agent/AgentProgressFeed', () => ({
  AgentProgressFeed: () => null,
}));

const chat: DataChat = {
  id: 'chat-1',
  name: 'Quarterly revenue by region',
  ontologyId: 'ont-1',
  ontology: { id: 'ont-1', name: 'Sales', status: 'ready', datasetCount: 3, semanticModelId: 'sm-1' },
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('ChatView', () => {
  beforeAll(() => {
    // jsdom has no layout; the thread auto-scrolls on mount.
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('renders the chat header above the thread', () => {
    render(
      <ChatView
        chat={chat}
        messages={[]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
        onShare={vi.fn()}
        onOpenPreferences={vi.fn()}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: chat.name })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument();
    expect(screen.getByText('Ask a question about your data to get started')).toBeInTheDocument();
    // The old unlabelled icons are gone.
    expect(screen.queryByRole('button', { name: 'Delete conversation' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /conversations$/ })).not.toBeInTheDocument();
  });

  it.each([
    ['the header of a chat', chat],
    ['the placeholder before a chat has loaded', null],
  ])('offers "Show chat list" in %s while the list is hidden', async (_where, shownChat) => {
    const restore = mockViewportWidth(1440);
    const user = userEvent.setup();
    const onShowChatList = vi.fn();
    render(
      <ChatView
        chat={shownChat}
        messages={[]}
        streamEvents={[]}
        isStreaming={false}
        insightsPanelOpen={false}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onToggleInsightsPanel={vi.fn()}
        onShare={vi.fn()}
        onOpenPreferences={vi.fn()}
        chatListCollapsed
        onShowChatList={onShowChatList}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Show chat list' }));
    expect(onShowChatList).toHaveBeenCalledTimes(1);
    restore();
  });
});
