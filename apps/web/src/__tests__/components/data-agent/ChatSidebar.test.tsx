import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ChatSidebar } from '../../../components/data-agent/ChatSidebar';
import type { DataChat, LastAnswer } from '../../../types';
import { setPreferredTimeZone } from '../../../ui';

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

function makeChat(id: string, name: string, ontologyName: string, updatedAt: string, ontologyId = 'ont-1'): DataChat {
  return {
    id,
    name,
    ontologyId,
    ownerId: 'user-1',
    createdAt: updatedAt,
    updatedAt,
    ontology: { id: ontologyId, name: ontologyName, status: 'ready', datasetCount: 3, semanticModelId: 'sm-1' },
  };
}

const mockChats: DataChat[] = [
  makeChat('chat-1', 'First Chat', 'Sales Database', daysAgo(0)),
  makeChat('chat-2', 'Second Chat', 'Sales Database', daysAgo(1)),
  makeChat('chat-3', 'Old Chat', 'Inventory DB', daysAgo(4), 'ont-2'),
];

describe('ChatSidebar', () => {
  const onSelectChat = vi.fn();
  const onDeleteChat = vi.fn();
  const onRenameChat = vi.fn();

  const renderSidebar = (chats: DataChat[] = mockChats, extra: Partial<Parameters<typeof ChatSidebar>[0]> = {}) =>
    render(
      <ChatSidebar
        chats={chats}
        isLoading={false}
        onSelectChat={onSelectChat}
        onDeleteChat={onDeleteChat}
        onRenameChat={onRenameChat}
        {...extra}
      />,
    );

  beforeEach(() => {
    vi.clearAllMocks();
    onDeleteChat.mockResolvedValue(undefined);
    onRenameChat.mockResolvedValue(undefined);
  });

  describe('date groups in the display zone', () => {
    afterEach(() => {
      vi.useRealTimers();
      setPreferredTimeZone(null);
    });

    const show = (now: string, zone: string, ...times: string[]) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(now));
      setPreferredTimeZone(zone);
      renderSidebar(times.map((t) => makeChat(t, t, 'Sales', t)));
      return screen.getAllByRole('heading', { level: 2 }).map((h) => [h.textContent, h.parentElement!.textContent]);
    };

    it('turns over at midnight of the zone', () => {
      const [before, after] = ['2026-12-25T18:29:00Z', '2026-12-25T18:30:00Z'];
      expect(show('2026-12-26T06:00:00Z', 'Asia/Kolkata', after, before)).toEqual([
        ['Today', expect.stringContaining(after)],
        ['Yesterday', expect.stringContaining(before)],
      ]);
    });

    it('counts calendar days across a clock change', () => {
      // New York, 2 November 2026, 00:30 EST: 1 November had 25 hours.
      const [yesterday, week] = ['2026-11-01T04:00:00Z', '2026-11-01T03:59:00Z'];
      expect(show('2026-11-02T05:30:00Z', 'America/New_York', yesterday, week)).toEqual([
        ['Yesterday', expect.stringContaining(yesterday)],
        ['Previous 7 Days', expect.stringContaining(week)],
      ]);
    });
  });

  describe('Rendering', () => {
    it('renders each chat title', () => {
      renderSidebar();
      expect(screen.getByText('First Chat')).toBeInTheDocument();
      expect(screen.getByText('Second Chat')).toBeInTheDocument();
      expect(screen.getByText('Old Chat')).toBeInTheDocument();
    });

    it('has a "New question" link to home and no ontology picker', () => {
      renderSidebar();
      expect(screen.getByRole('link', { name: 'New question' })).toHaveAttribute('href', '/');
      expect(screen.queryByRole('button', { name: /new chat/i })).not.toBeInTheDocument();
    });

    it('has an "All chats" link at the foot of the rail', () => {
      renderSidebar();
      expect(screen.getByRole('link', { name: 'All chats' })).toHaveAttribute('href', '/agent');
    });

    it('drops the "All chats" link when the list is the page itself', () => {
      renderSidebar(mockChats, { variant: 'page' });
      expect(screen.queryByRole('link', { name: 'All chats' })).not.toBeInTheDocument();
    });

    it('shows a loading state', () => {
      renderSidebar([], { isLoading: true });
      expect(screen.getByText(/loading conversations/i)).toBeInTheDocument();
    });

    it('shows an empty state when there are no chats', () => {
      renderSidebar([]);
      expect(screen.getByText(/no conversations yet/i)).toBeInTheDocument();
    });
  });

  describe('Status line', () => {
    it('shows the ontology name as the status line, not as a pill', () => {
      renderSidebar([mockChats[0]]);
      expect(screen.getByText('Sales Database')).toBeInTheDocument();
      expect(document.querySelector('.MuiChip-root')).toBeNull();
    });

    it('adds the outcome of the last answer when the list carries it', () => {
      const lastAnswer: LastAnswer = { status: 'answered', mode: 'standard', verified: true, caveatCount: 0 };
      const withOutcome = { ...mockChats[0], lastAnswer } as DataChat;
      const failed = { ...mockChats[1], lastAnswer: { ...lastAnswer, status: 'failed', verified: false } } as DataChat;
      renderSidebar([withOutcome, failed]);
      const first = screen.getByText('First Chat').closest('li') as HTMLElement;
      expect(first).toHaveTextContent('Sales Database · Verified answer');
      const second = screen.getByText('Second Chat').closest('li') as HTMLElement;
      expect(second).toHaveTextContent('Sales Database · Failed');
    });
  });

  describe('Selection', () => {
    it('calls onSelectChat when a chat is clicked', async () => {
      const user = userEvent.setup();
      renderSidebar();
      await user.click(screen.getByText('First Chat'));
      expect(onSelectChat).toHaveBeenCalledWith('chat-1');
    });

    it('highlights the active chat', () => {
      const { container } = renderSidebar(mockChats, { activeChatId: 'chat-1' });
      const selected = container.querySelector('.Mui-selected');
      expect(selected?.textContent).toContain('First Chat');
      expect(selected).toHaveAttribute('aria-current', 'page');
    });
  });

  describe('Search', () => {
    it('filters chats by the query', async () => {
      const user = userEvent.setup();
      renderSidebar();
      await user.type(screen.getByRole('textbox', { name: 'Search conversations' }), 'First');
      expect(screen.getByText('First Chat')).toBeInTheDocument();
      expect(screen.queryByText('Second Chat')).not.toBeInTheDocument();
      expect(screen.queryByText('Old Chat')).not.toBeInTheDocument();
    });

    it('says when nothing matches', async () => {
      const user = userEvent.setup();
      renderSidebar();
      await user.type(screen.getByRole('textbox', { name: 'Search conversations' }), 'nonexistent');
      expect(screen.getByText(/no matching conversations/i)).toBeInTheDocument();
    });
  });

  describe('Date groups', () => {
    it('groups chats by date', () => {
      renderSidebar();
      expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Yesterday' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Previous 7 Days' })).toBeInTheDocument();
    });
  });

  describe('Row menu', () => {
    it('is reachable by keyboard: Tab from the row reaches its menu button, Enter opens Rename and Delete', async () => {
      const user = userEvent.setup();
      renderSidebar([mockChats[0]]);
      const row = screen.getByRole('button', { name: /^First Chat/ });
      row.focus();
      await user.tab();
      const more = screen.getByRole('button', { name: 'More actions for First Chat' });
      expect(more).toHaveFocus();
      await user.keyboard('{Enter}');
      const menu = await screen.findByRole('menu');
      expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Rename', 'Delete']);
    });

    it('keeps no always-visible rename or delete icons in the row', () => {
      renderSidebar([mockChats[0]]);
      expect(screen.queryByRole('button', { name: 'Rename First Chat' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete First Chat' })).not.toBeInTheDocument();
    });

    it('renames a chat', async () => {
      const user = userEvent.setup();
      renderSidebar();
      await user.click(screen.getByRole('button', { name: 'More actions for First Chat' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
      const dialog = await screen.findByRole('dialog', { name: 'Rename conversation' });
      const input = within(dialog).getByLabelText('Name');
      await user.clear(input);
      await user.type(input, 'Renamed Chat');
      await user.click(within(dialog).getByRole('button', { name: 'Rename' }));
      await waitFor(() => expect(onRenameChat).toHaveBeenCalledWith('chat-1', 'Renamed Chat'));
    });

    it('asks before deleting and deletes once confirmed', async () => {
      const user = userEvent.setup();
      renderSidebar();
      await user.click(screen.getByRole('button', { name: 'More actions for First Chat' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete conversation?' });
      expect(onDeleteChat).not.toHaveBeenCalled();
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(onDeleteChat).toHaveBeenCalledWith('chat-1'));
    });
  });
});

describe('ChatSidebar, hiding the list', () => {
  const renderList = (extra: Partial<Parameters<typeof ChatSidebar>[0]>) =>
    render(
      <ChatSidebar
        chats={mockChats}
        isLoading={false}
        onSelectChat={vi.fn()}
        onDeleteChat={vi.fn()}
        onRenameChat={vi.fn()}
        {...extra}
      />,
    );

  it('has a "Hide chat list" button that says it is expanded and points at the list', () => {
    renderList({ onCollapse: vi.fn() });
    const button = screen.getByRole('button', { name: 'Hide chat list' });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAttribute('data-testid', 'chat-list-hide');
    const nav = screen.getByRole('navigation', { name: 'Conversations' });
    expect(nav.id).not.toBe('');
    expect(button).toHaveAttribute('aria-controls', nav.id);
  });

  it('calls onCollapse', async () => {
    const user = userEvent.setup();
    const onCollapse = vi.fn();
    renderList({ onCollapse });
    await user.click(screen.getByRole('button', { name: 'Hide chat list' }));
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it('has no hide button without onCollapse', () => {
    renderList({});
    expect(screen.queryByRole('button', { name: 'Hide chat list' })).not.toBeInTheDocument();
  });

  it('has no hide button when the list is the page itself', () => {
    renderList({ variant: 'page', onCollapse: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Hide chat list' })).not.toBeInTheDocument();
  });
});
