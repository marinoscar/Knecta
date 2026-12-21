import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { ChatView } from '../../../components/data-agent/ChatView';
import type { DataChat } from '../../../types';

// The thread's children pull in charts; the header is what is under test here.
vi.mock('../../../components/data-agent/ChatMessage', () => ({
  ChatMessage: () => null,
}));
vi.mock('../../../components/data-agent/AgentProgressFeed', () => ({
  AgentProgressFeed: () => null,
}));

const ONTOLOGY_NAME = 'Sales knowledge graph';

const chat: DataChat = {
  id: 'chat-1',
  name: 'Quarterly revenue by region',
  ontologyId: 'ont-1',
  ontology: {
    id: 'ont-1',
    name: ONTOLOGY_NAME,
    status: 'ready',
    datasetCount: 3,
    semanticModelId: 'sm-1',
  },
  ownerId: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function renderChatView(width: number) {
  restore = mockViewportWidth(width);
  const handlers = {
    onRename: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    onToggleInsightsPanel: vi.fn(),
    onOpenPreferences: vi.fn(),
    onShare: vi.fn(),
    onToggleSidebar: vi.fn(),
  };
  render(
    <ChatView
      chat={chat}
      messages={[]}
      streamEvents={[]}
      isStreaming={false}
      insightsPanelOpen={false}
      sidebarOpen={false}
      {...handlers}
    />,
  );
  return handlers;
}

let restore: (() => void) | null = null;

describe('ChatView header', () => {
  beforeAll(() => {
    // jsdom has no layout; the thread auto-scrolls on mount.
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    restore?.();
    restore = null;
  });

  describe('on a desktop', () => {
    it('shows the ontology chip with its full name in a tooltip', async () => {
      const user = userEvent.setup();
      renderChatView(1440);
      const chip = screen.getByText(ONTOLOGY_NAME).closest('.MuiChip-root') as HTMLElement;
      expect(chip).not.toBeNull();
      expect(chip).toHaveAttribute('aria-label', `Knowledge graph: ${ONTOLOGY_NAME}`);
      expect(screen.getByText(chat.name)).toBeInTheDocument();

      await user.hover(chip);
      expect(await screen.findByRole('tooltip')).toHaveTextContent(ONTOLOGY_NAME);
    });

    it('renders the individual action icons and no overflow menu', async () => {
      const user = userEvent.setup();
      const handlers = renderChatView(1440);

      expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show insights' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete conversation' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Agent Preferences' }));
      expect(handlers.onOpenPreferences).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: 'Share' }));
      expect(handlers.onShare).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: 'Delete conversation' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(handlers.onDelete).toHaveBeenCalledTimes(1));
    });
  });

  describe('on a phone (xs)', () => {
    it('keeps the title and insights toggle and hides the chip', () => {
      renderChatView(390);
      expect(screen.getByText(chat.name)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show insights' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Agent Preferences' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete conversation' })).not.toBeInTheDocument();
      expect(document.querySelector('.MuiChip-root')).toBeNull();
    });

    it('exposes Preferences, Share, Delete and the ontology name in the More actions menu', async () => {
      const user = userEvent.setup();
      renderChatView(390);

      await user.click(screen.getByRole('button', { name: 'More actions' }));
      const menu = await screen.findByRole('menu');
      expect(within(menu).getByText(ONTOLOGY_NAME)).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Agent Preferences' })).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Share' })).toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: 'Delete conversation' })).toBeInTheDocument();
    });

    it('calls the preferences handler from the menu', async () => {
      const user = userEvent.setup();
      const handlers = renderChatView(390);
      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Agent Preferences' }));
      expect(handlers.onOpenPreferences).toHaveBeenCalledTimes(1);
    });

    it('calls the share handler from the menu', async () => {
      const user = userEvent.setup();
      const handlers = renderChatView(390);
      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Share' }));
      expect(handlers.onShare).toHaveBeenCalledTimes(1);
    });

    it('asks for confirmation and deletes from the menu', async () => {
      const user = userEvent.setup();
      const handlers = renderChatView(390);
      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Delete conversation' }));

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Delete conversation?')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(handlers.onDelete).toHaveBeenCalledTimes(1));
    });
  });
});
