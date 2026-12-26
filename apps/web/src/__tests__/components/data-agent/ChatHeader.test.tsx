import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { ChatHeader } from '../../../components/data-agent/ChatHeader';
import type { DataChat } from '../../../types';

const ONTOLOGY_NAME = 'Sales';

const NOW = Date.parse('2026-12-26T12:00:00Z');

const chat: DataChat = {
  id: 'chat-1',
  name: 'Top customers by revenue',
  ontologyId: 'ont-1',
  ontology: { id: 'ont-1', name: ONTOLOGY_NAME, status: 'ready', datasetCount: 3, semanticModelId: 'sm-1' },
  ownerId: 'user-1',
  createdAt: new Date(NOW - 25 * 60_000).toISOString(),
  updatedAt: new Date(NOW).toISOString(),
};

let restore: (() => void) | null = null;

function renderHeader(width: number, insightsOpen = false) {
  restore = mockViewportWidth(width);
  const handlers = {
    onToggleInsights: vi.fn(),
    onShare: vi.fn(),
    onOpenPreferences: vi.fn(),
    onRename: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
  };
  render(<ChatHeader chat={chat} insightsOpen={insightsOpen} {...handlers} />);
  return handlers;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  restore?.();
  restore = null;
});

describe('ChatHeader on a desktop', () => {
  it('shows the title as the h1 and "Asking {ontology} · started {when}" with a link to the ontology', () => {
    renderHeader(1440);
    expect(screen.getByRole('heading', { level: 1, name: chat.name })).toBeInTheDocument();
    const subtitle = screen.getByTestId('chat-subtitle');
    expect(subtitle).toHaveTextContent(`Asking ${ONTOLOGY_NAME} · started 25 min ago`);
    expect(within(subtitle).getByRole('link', { name: ONTOLOGY_NAME })).toHaveAttribute('href', '/ontologies/ont-1');
  });

  it('has labelled Insights and Share buttons and one icon button, "More actions"', () => {
    renderHeader(1440);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['Insights', 'Share', 'More actions']);
    // No back arrow beside the rail.
    expect(screen.queryByRole('link', { name: 'Back to chats' })).not.toBeInTheDocument();
  });

  it('toggles the Insights panel and says whether it is open (aria-pressed)', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader(1440, true);
    const insights = screen.getByRole('button', { name: 'Insights' });
    expect(insights).toHaveAttribute('aria-pressed', 'true');
    await user.click(insights);
    expect(handlers.onToggleInsights).toHaveBeenCalledTimes(1);
  });

  it('opens Share', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader(1440);
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(handlers.onShare).toHaveBeenCalledTimes(1);
  });

  it('lists Rename, Preferences and Delete in the More menu', async () => {
    const user = userEvent.setup();
    renderHeader(1440);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Rename', 'Preferences', 'Delete']);
  });

  it('opens Preferences from the menu', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader(1440);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Preferences' }));
    expect(handlers.onOpenPreferences).toHaveBeenCalledTimes(1);
  });

  it('renames from the menu', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader(1440);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename conversation' });
    const input = within(dialog).getByLabelText('Name');
    await user.clear(input);
    await user.type(input, 'Revenue leaders');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(handlers.onRename).toHaveBeenCalledWith('Revenue leaders'));
  });

  it('asks before deleting, and does not delete on Cancel', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader(1440);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete conversation?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(handlers.onDelete).not.toHaveBeenCalled();
  });

  it('deletes once confirmed', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader(1440);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete conversation?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(handlers.onDelete).toHaveBeenCalledTimes(1));
  });
});

describe('ChatHeader on a phone (360 px)', () => {
  it('shows the back arrow to the chat list and the title, with Insights and Share inside More', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader(360);
    expect(screen.getByRole('link', { name: 'Back to chats' })).toHaveAttribute('href', '/agent');
    expect(screen.getByRole('heading', { level: 1, name: chat.name })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Insights' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Insights',
      'Share',
      'Rename',
      'Preferences',
      'Delete',
    ]);
    await user.click(within(menu).getByRole('menuitem', { name: 'Insights' }));
    expect(handlers.onToggleInsights).toHaveBeenCalledTimes(1);
  });

  it('opens Share from the menu', async () => {
    const user = userEvent.setup();
    const handlers = renderHeader(360);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Share' }));
    expect(handlers.onShare).toHaveBeenCalledTimes(1);
  });
});

describe('ChatHeader with the chat list hidden', () => {
  function renderWith(width: number, props: { chatListCollapsed?: boolean; onShowChatList?: () => void }) {
    restore = mockViewportWidth(width);
    render(
      <ChatHeader
        chat={chat}
        insightsOpen={false}
        onToggleInsights={vi.fn()}
        onShare={vi.fn()}
        onOpenPreferences={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        {...props}
      />,
    );
  }

  it.each([900, 1440])('leads with "Show chat list" at %i px and calls the handler', async (width) => {
    const user = userEvent.setup();
    const onShowChatList = vi.fn();
    renderWith(width, { chatListCollapsed: true, onShowChatList });
    const button = screen.getByRole('button', { name: 'Show chat list' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveAttribute('data-testid', 'chat-list-show');
    expect(screen.getAllByRole('button')[0]).toBe(button);
    await user.click(button);
    expect(onShowChatList).toHaveBeenCalledTimes(1);
  });

  it('has no button while the list is shown', () => {
    renderWith(1440, { chatListCollapsed: false, onShowChatList: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Show chat list' })).not.toBeInTheDocument();
  });

  it('has no button without a handler', () => {
    renderWith(1440, { chatListCollapsed: true });
    expect(screen.queryByRole('button', { name: 'Show chat list' })).not.toBeInTheDocument();
  });

  it.each([360, 899])('has no button at %i px, only "Back to chats"', (width) => {
    renderWith(width, { chatListCollapsed: true, onShowChatList: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Show chat list' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to chats' })).toBeInTheDocument();
  });
});
