import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';
import { ChatsPage, CHATS_PAGE_SIZE, groupChatsByDay, type ChatsPageOntology } from '../../pages/ChatsPage';
import type { DataChat, DataChatsResponse, LastAnswer } from '../../types';
import { setPreferredTimeZone } from '../../ui';

vi.mock('../../services/api', () => ({ getDataChats: vi.fn() }));
import { getDataChats } from '../../services/api';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function chat(id: string, name: string, updatedAt: Date, lastAnswer: LastAnswer | null = null, ontology = { id: 'ont-1', name: 'Sales' }): DataChat {
  return {
    id,
    name,
    ontologyId: ontology.id,
    ontology: { id: ontology.id, name: ontology.name, status: 'ready', datasetCount: 3, semanticModelId: 'sm-1' },
    ownerId: 'user-1',
    createdAt: updatedAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    lastAnswer,
  };
}

function answer(status: LastAnswer['status'], extra: Partial<LastAnswer> = {}): LastAnswer {
  return { status, mode: 'standard', verified: false, caveatCount: 0, ...extra };
}

function response(items: DataChat[], page = 1, totalPages = 1): DataChatsResponse {
  return { items, total: items.length, page, pageSize: CHATS_PAGE_SIZE, totalPages };
}

const ontologies: ChatsPageOntology[] = [
  { id: 'ont-1', name: 'Sales' },
  { id: 'ont-2', name: 'Asset maintenance' },
];

let restore: (() => void) | null = null;

function renderPage(props: { ontologies?: ChatsPageOntology[] | null } = {}, width?: number) {
  if (width) restore = mockViewportWidth(width);
  return render(
    <Routes>
      <Route path="/" element={<div data-testid="home-page">Home</div>} />
      <Route path="/agent" element={<ChatsPage ontologies={props.ontologies === undefined ? ontologies : props.ontologies} />} />
      <Route path="/agent/:chatId" element={<div data-testid="chat-page">Chat</div>} />
    </Routes>,
    { wrapperOptions: { route: '/agent' } },
  );
}

const now = new Date();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDataChats).mockResolvedValue(
    response([
      chat('c-1', 'Top customers by revenue', new Date(now.getTime() - 60_000), answer('answered', { verified: true })),
      chat('c-2', 'Why did returns rise in the third quarter?', new Date(now.getTime() - 30_000), answer('running', { mode: 'deep_research' })),
    ]),
  );
});

afterEach(() => {
  restore?.();
  restore = null;
});

describe('ChatsPage', () => {
  it('shows the header, "New question" to home, and asks for 30 chats', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Chats' })).toBeInTheDocument();
    expect(await screen.findByText('Top customers by revenue')).toBeInTheDocument();
    expect(getDataChats).toHaveBeenCalledWith({ page: 1, pageSize: 30 });
    await user.click(screen.getByRole('link', { name: 'New question' }));
    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
  });

  it('shows a loading skeleton first', () => {
    vi.mocked(getDataChats).mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
  });

  it('rows show ontology, mode and the outcome in words; each links to its chat', async () => {
    const user = userEvent.setup();
    renderPage();
    const link = await screen.findByRole('link', { name: 'Why did returns rise in the third quarter?' });
    const row = link.closest('tr') as HTMLElement;
    expect(within(row).getByText('Sales')).toBeInTheDocument();
    expect(within(row).getByText('Deep research')).toBeInTheDocument();
    // A running research chat reads as running, in words (colour is never the only signal).
    expect(within(row).getByText('Deep research running')).toBeInTheDocument();
    const other = screen.getByRole('link', { name: 'Top customers by revenue' }).closest('tr') as HTMLElement;
    expect(within(other).getByText('Standard')).toBeInTheDocument();
    expect(within(other).getByText('Verified answer')).toBeInTheDocument();
    expect(link).toHaveAttribute('href', '/agent/c-2');
    await user.click(link);
    expect(await screen.findByTestId('chat-page')).toBeInTheDocument();
  });

  it('omits the mode when the chat has no answer yet', async () => {
    vi.mocked(getDataChats).mockResolvedValue(response([chat('c-9', 'Fresh chat', now, null)]));
    renderPage();
    const row = (await screen.findByRole('link', { name: 'Fresh chat' })).closest('tr') as HTMLElement;
    expect(within(row).getByText('No answer yet')).toBeInTheDocument();
    expect(within(row).queryByText('Standard')).not.toBeInTheDocument();
    expect(within(row).queryByText('Deep research')).not.toBeInTheDocument();
  });

  it('debounces the search and passes it to the API', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Top customers by revenue');
    expect(getDataChats).toHaveBeenCalledTimes(1);
    await user.type(screen.getByRole('searchbox', { name: 'Search your chats' }), 'returns');
    // Not one request per key: nothing yet right after typing.
    expect(getDataChats).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30, search: 'returns' }));
    expect(getDataChats).toHaveBeenCalledTimes(2);
  });

  it('ontology chips are toggle buttons that set ontologyId', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Top customers by revenue');
    const group = screen.getByRole('group', { name: 'Filter by ontology' });
    const all = within(group).getByRole('button', { name: 'All' });
    const assets = within(group).getByRole('button', { name: 'Asset maintenance' });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(assets).toHaveAttribute('aria-pressed', 'false');

    await user.click(assets);
    await waitFor(() => expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30, ontologyId: 'ont-2' }));
    expect(within(group).getByRole('button', { name: 'Asset maintenance' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');

    await user.click(within(group).getByRole('button', { name: 'All' }));
    await waitFor(() => expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30 }));
  });

  it('search and chip work together', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Top customers by revenue');
    await user.click(screen.getByRole('button', { name: 'Sales' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search your chats' }), 'margin');
    await waitFor(() =>
      expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30, search: 'margin', ontologyId: 'ont-1' }),
    );
  });

  describe('the "Deep research" filter (HOME.10)', () => {
    // The API mock has no features call: the filter depends on nothing (#540).
    it.each([['desktop', 1440], ['phone', 360]])('is there from the first render, not pressed (%s)', async (_name, width) => {
      renderPage({}, width);
      const group = screen.getByRole('group', { name: 'Filter by answer mode' });
      expect(within(group).getByRole('button', { name: 'Deep research' })).toHaveAttribute('aria-pressed', 'false');
      await screen.findByText('Top customers by revenue');
      expect(getDataChats).toHaveBeenCalledWith({ page: 1, pageSize: 30 });
    });

    it('is a toggle chip that asks for mode=deep_research, alone or with the other filters', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Top customers by revenue');
      const group = await screen.findByRole('group', { name: 'Filter by answer mode' });
      const chip = within(group).getByRole('button', { name: 'Deep research' });
      expect(chip).toHaveAttribute('aria-pressed', 'false');

      await user.click(chip);
      await waitFor(() =>
        expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30, mode: 'deep_research' }),
      );
      expect(within(group).getByRole('button', { name: 'Deep research' })).toHaveAttribute('aria-pressed', 'true');

      await user.click(screen.getByRole('button', { name: 'Sales' }));
      await waitFor(() =>
        expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30, ontologyId: 'ont-1', mode: 'deep_research' }),
      );

      await user.click(within(group).getByRole('button', { name: 'Deep research' }));
      await waitFor(() => expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30, ontologyId: 'ont-1' }));
    });

    it('"Clear filters" also clears it when nothing matches', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Top customers by revenue');
      vi.mocked(getDataChats).mockResolvedValueOnce(response([]));
      await user.click(await screen.findByRole('button', { name: 'Deep research' }));
      await user.click(await screen.findByRole('button', { name: 'Clear filters' }));
      await waitFor(() => expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30 }));
      expect(screen.getByRole('button', { name: 'Deep research' })).toHaveAttribute('aria-pressed', 'false');
    });
  });

  it('shows at most 6 ontology chips, then a "More" menu', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 8 }, (_, i) => ({ id: `ont-${i + 1}`, name: `Ontology ${i + 1}` }));
    renderPage({ ontologies: many });
    await screen.findByText('Top customers by revenue');
    const group = screen.getByRole('group', { name: 'Filter by ontology' });
    expect(within(group).getByRole('button', { name: 'Ontology 6' })).toBeInTheDocument();
    expect(within(group).queryByRole('button', { name: 'Ontology 7' })).not.toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Ontology 8' }));
    await waitFor(() => expect(getDataChats).toHaveBeenLastCalledWith({ page: 1, pageSize: 30, ontologyId: 'ont-8' }));
    expect(within(group).getByRole('button', { name: 'More · Ontology 8' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows no chips when no ontology is known', async () => {
    renderPage({ ontologies: null });
    await screen.findByText('Top customers by revenue');
    expect(screen.queryByRole('group', { name: 'Filter by ontology' })).not.toBeInTheDocument();
  });

  it('"Load more" appends the next page', async () => {
    const user = userEvent.setup();
    vi.mocked(getDataChats)
      .mockResolvedValueOnce(response([chat('c-1', 'First page chat', now, answer('answered'))], 1, 2))
      .mockResolvedValueOnce(response([chat('c-2', 'Second page chat', new Date(now.getTime() - 1000), answer('failed'))], 2, 2));
    renderPage();
    await screen.findByText('First page chat');
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Second page chat')).toBeInTheDocument();
    expect(screen.getByText('First page chat')).toBeInTheDocument();
    expect(getDataChats).toHaveBeenLastCalledWith({ page: 2, pageSize: 30 });
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('groups the list by day', async () => {
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 12);
    vi.mocked(getDataChats).mockResolvedValue(
      response([chat('c-1', 'Asked today', today, answer('answered')), chat('c-2', 'Asked yesterday', yesterday, answer('cannot_answer'))]),
    );
    renderPage();
    const todayGroup = await screen.findByRole('region', { name: 'Today' });
    expect(within(todayGroup).getByText('Asked today')).toBeInTheDocument();
    const yesterdayGroup = screen.getByRole('region', { name: 'Yesterday' });
    expect(within(yesterdayGroup).getByText('Asked yesterday')).toBeInTheDocument();
    expect(within(yesterdayGroup).getByText('Could not answer')).toBeInTheDocument();
  });

  it('shows the empty state with "Ask your first question" when there are no chats', async () => {
    const user = userEvent.setup();
    vi.mocked(getDataChats).mockResolvedValue(response([]));
    renderPage();
    expect(await screen.findByText('No chats yet')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Ask your first question' }));
    expect(await screen.findByTestId('home-page')).toBeInTheDocument();
  });

  it('shows "No chat matches" when a filter finds nothing, and clears it', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Top customers by revenue');
    vi.mocked(getDataChats).mockResolvedValue(response([]));
    await user.type(screen.getByRole('searchbox', { name: 'Search your chats' }), 'nothing');
    expect(await screen.findByText('No chat matches')).toBeInTheDocument();
    vi.mocked(getDataChats).mockResolvedValue(response([chat('c-1', 'Top customers by revenue', now, answer('answered'))]));
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Top customers by revenue')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search your chats' })).toHaveValue('');
  });

  it('shows an error with Retry', async () => {
    const user = userEvent.setup();
    vi.mocked(getDataChats).mockRejectedValueOnce(new Error('Network down'));
    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Network down');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Top customers by revenue')).toBeInTheDocument();
  });

  it('below sm the rows are stacked link cards', async () => {
    renderPage({}, 360);
    const card = await screen.findByRole('link', { name: /Why did returns rise/ });
    expect(card).toHaveAttribute('href', '/agent/c-2');
    expect(within(card).getByText('Sales · Deep research')).toBeInTheDocument();
    expect(within(card).getByText('Deep research running')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('groupChatsByDay', () => {
  it('groups into Today, Yesterday, Earlier this month, then months', () => {
    const ref = new Date(2026, 11, 21, 15, 0);
    const groups = groupChatsByDay(
      [
        chat('a', 'a', new Date(2026, 11, 21, 9)),
        chat('b', 'b', new Date(2026, 11, 20, 23)),
        chat('c', 'c', new Date(2026, 11, 12)),
        chat('d', 'd', new Date(2026, 11, 1, 0, 30)),
        chat('e', 'e', new Date(2026, 10, 30)),
        chat('f', 'f', new Date(2025, 9, 4)),
      ],
      ref,
    );
    expect(groups.map((g) => [g.label, g.chats.map((c) => c.id)])).toEqual([
      ['Today', ['a']],
      ['Yesterday', ['b']],
      ['Earlier this month', ['c', 'd']],
      ['November', ['e']],
      ['October 2025', ['f']],
    ]);
  });
});

describe('chat days in the display zone', () => {
  afterEach(() => {
    vi.useRealTimers();
    setPreferredTimeZone(null);
  });
  const at = (iso: string) => chat(iso, iso, new Date(iso));
  const labels = (chats: DataChat[], now: string, zone: string) =>
    groupChatsByDay(chats, new Date(now), zone).map((g) => [g.label, g.chats.map((c) => c.id)]);

  it('turns over at midnight of the zone, not of the machine', () => {
    // Midnight in Kolkata (UTC+5:30) is 18:30 UTC of the day before.
    const times = ['2026-12-25T18:30:00Z', '2026-12-25T18:29:00Z', '2026-11-30T18:30:00Z', '2026-11-30T18:29:00Z'];
    expect(labels(times.map(at), '2026-12-26T06:00:00Z', 'Asia/Kolkata')).toEqual([
      ['Today', [times[0]]],
      ['Yesterday', [times[1]]],
      ['Earlier this month', [times[2]]],
      ['November', [times[3]]],
    ]);
  });

  it('keeps the 25-hour day of a clock change as one day', () => {
    // New York, 1 November 2026, 23:30 EST; the day began at 04:00 UTC (EDT).
    const times = ['2026-11-01T04:00:00Z', '2026-11-01T03:59:00Z', '2026-10-31T03:59:00Z'];
    expect(labels(times.map(at), '2026-11-02T04:30:00Z', 'America/New_York')).toEqual([
      ['Today', [times[0]]],
      ['Yesterday', [times[1]]],
      ['October', [times[2]]],
    ]);
  });

  it('shows the groups and row times of the profile zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T06:00:00Z'));
    setPreferredTimeZone('Asia/Kolkata');
    vi.mocked(getDataChats).mockResolvedValue(response([at('2026-12-25T18:29:00Z')]));
    renderPage();
    const group = await screen.findByRole('region', { name: 'Yesterday' });
    expect(within(group).getByText('yesterday 23:59')).toBeInTheDocument();
  });
});
