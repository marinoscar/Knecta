/** A research report gets the chat's ontology only for a user who can open ontologies (#508). */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen } from '@testing-library/react';
import { render, mockUser } from '../../utils/test-utils';
import { ChatView } from '../../../components/data-agent/ChatView';
import type { DataChat, DataChatMessage } from '../../../types';

vi.mock('../../../components/data-agent/ChatMessage', () => ({
  ChatMessage: ({ ontologyId }: { ontologyId?: string }) => <div data-testid="message">{ontologyId ?? 'no ontology'}</div>,
}));

const chat: DataChat = {
  id: 'chat-1',
  name: 'Maintenance',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const answer: DataChatMessage = {
  id: 'a-1',
  chatId: 'chat-1',
  role: 'assistant',
  content: 'Permian leads.',
  status: 'complete',
  createdAt: '',
  metadata: {},
};

function renderView(permissions: string[]) {
  return render(
    <ChatView
      chat={chat}
      messages={[answer]}
      streamEvents={[]}
      isStreaming={false}
      insightsPanelOpen={false}
      sidebarOpen={false}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      onToggleInsightsPanel={vi.fn()}
      onToggleSidebar={vi.fn()}
    />,
    { wrapperOptions: { user: { ...mockUser, permissions } } },
  );
}

describe('ChatView: ontology link (#508)', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('passes the ontology with ontologies:read', () => {
    renderView(['ontologies:read']);
    expect(screen.getByTestId('message')).toHaveTextContent('ont-1');
  });

  it('passes none without it', () => {
    renderView(['data_agent:read']);
    expect(screen.getByTestId('message')).toHaveTextContent('no ontology');
  });
});
