import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryList, type HistoryListProps } from '../../../components/history';
import type { HistoryPage, HistoryVersion } from '../../../services/changeHistory';
import { setPreferredTimeZone } from '../../../ui';
import { counts, historyPage, historyVersion } from '../../helpers/history';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';

const MODEL = { layer: 'model', id: 'm-1' } as const;
const VERSIONS: HistoryVersion[] = [
  historyVersion({ current: true }),
  historyVersion({ version: 47, action: 'imported', fileName: 'sales-model.yaml', labels: [], counts: { field: counts({ added: 2 }) }, elementCount: 2, actor: { id: 'u-lucia', displayName: 'Lucía Fernández' }, createdAt: '2026-12-25T23:40:00.000Z' }),
  historyVersion({ version: 46, marks: ['before_import'], actor: null, untrackedBefore: true }),
  historyVersion({ version: 45, marks: ['before_restore', 'ontology_build'], reason: 'Finance asked for it' }),
  historyVersion({ version: 44, pin: { name: 'Before year-end remodel', by: null, at: '2026-12-20T16:05:00.000Z' } }),
];

let asked: Record<string, string>[];
let restoreViewport: (() => void) | undefined;

function answer(page: HistoryPage | ((query: Record<string, string>) => HistoryPage)) {
  server.use(
    http.get('*/api/semantic-models/m-1/history/authors', () =>
      HttpResponse.json({ data: { items: [{ id: 'u-javier', displayName: 'Javier Castillo' }, { id: 'u-lucia', displayName: 'Lucía Fernández' }] } }),
    ),
    http.get('*/api/semantic-models/m-1/history', ({ request }) => {
      const query = Object.fromEntries(new URL(request.url).searchParams);
      asked.push(query);
      return HttpResponse.json({ data: typeof page === 'function' ? page(query) : page });
    }),
  );
}

const Address = () => <output data-testid="address">{useLocation().search}</output>;
const address = () => Object.fromEntries(new URLSearchParams(screen.getByTestId('address').textContent ?? ''));
const last = () => asked[asked.length - 1];

const show = (props: Partial<HistoryListProps> = {}, route = '/') =>
  render(
    <>
      <HistoryList subject={MODEL} {...props} />
      <Address />
    </>,
    { wrapperOptions: { route } },
  );
const row = (version: number) => screen.getByText(`v${version}`).closest('tr')!;

async function choose(label: string, option: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
}

describe('HistoryList', () => {
  beforeEach(() => {
    asked = [];
    vi.useFakeTimers({ now: new Date('2026-12-26T18:14:00.000Z'), shouldAdvanceTime: true });
    act(() => setPreferredTimeZone('America/Mexico_City'));
    restoreViewport = mockViewportWidth(1280);
  });
  afterEach(() => {
    restoreViewport?.();
    act(() => setPreferredTimeZone(null));
    vi.useRealTimers();
  });

  it('shows the version that connected a model the reader has no access to, with no link and no name (#1380)', async () => {
    answer(historyPage([historyVersion({ action: 'data_connected', labels: [], counts: {}, elementCount: 0, semanticModel: { hidden: true } })]));
    const { container } = show();
    await screen.findByRole('table', { name: 'Versions' });
    expect(row(48)).toHaveTextContent('Connected a semantic model');
    expect(container).not.toHaveTextContent('undefined');
    expect(container.querySelector('a[href*="semantic-models"]')).toBeNull();
  });

  it('lists the versions with what changed, who, when and how many elements', async () => {
    answer(historyPage(VERSIONS));
    show();
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Versions' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Version', 'What changed', 'Who', 'When', 'Elements']);

    expect(row(48)).toHaveTextContent('Edited the formula of the metric net_revenue');
    expect(row(48)).toHaveTextContent('Javier Castillo');
    expect(row(48)).toHaveTextContent('3 h ago');
    expect(row(48)).toHaveTextContent('1 metric');
    expect(row(47)).toHaveTextContent('Imported sales-model.yaml: 2 elements added');
    expect(row(47)).toHaveTextContent('yesterday 17:40');
    expect(row(46)).toHaveTextContent('Deleted user');
    expect(row(45)).toHaveTextContent('Reason: Finance asked for it');
  });

  it('marks versions with chips', async () => {
    answer(historyPage(VERSIONS));
    show();
    await screen.findByText('v48');
    const chips = (version: number) => within(row(version).cells[0]).queryAllByText(/^(Current|Before|Pinned|Ontology)/).map((c) => c.textContent);
    expect(chips(48)).toEqual(['Current']);
    expect(chips(47)).toEqual([]);
    expect(chips(46)).toEqual(['Before import']);
    expect(chips(45)).toEqual(['Before restore', 'Ontology built']);
    expect(chips(44)).toEqual(['Pinned: Before year-end remodel']);
  });

  it('says that a change before a version was not recorded, on that row only', async () => {
    answer(historyPage(VERSIONS));
    show();
    await screen.findByText('v46');
    expect(screen.getAllByText('Something changed this model outside the history before this version')).toHaveLength(1);
    expect(row(46)).toHaveTextContent('Something changed this model outside the history before this version');
  });

  it('shows times in the zone of the person, with UTC on focus, and says so', async () => {
    answer(historyPage(VERSIONS));
    show();
    await screen.findByText('v48');
    expect(screen.getByText(/^America\/Mexico_City \(UTC.6\)$/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Change time zone' })).toHaveAttribute('href', '/settings/profile');
    act(() => within(row(48)).getByText('3 h ago').focus());
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Dec 26, 2026, 09:14');
    expect(tooltip).toHaveTextContent('Dec 26, 2026, 15:14 UTC');
  });

  it('shows the range, the total, where history starts and what is kept', async () => {
    answer(historyPage(VERSIONS, { total: 48, pageSize: 5, totalPages: 10 }));
    show();
    expect(await screen.findByText(/Showing 1 to 5 of 48/)).toBeInTheDocument();
    expect(screen.getByText(/History starts/)).toHaveTextContent(
      'History starts Nov 2, 2026. History is kept for 365 days. Pinned versions and the versions an ontology was built from are kept for good.',
    );
  });

  it('says when nothing is removed by age', async () => {
    answer(historyPage(VERSIONS, { retentionDays: 0 }));
    show();
    expect(await screen.findByText(/Every version is kept for good/)).toBeInTheDocument();
  });

  it('pages through the address and goes back to the first page when a filter changes', async () => {
    answer((q) => historyPage(VERSIONS, { total: 48, pageSize: 25, totalPages: 2, page: Number(q.page) }));
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Next versions' }));
    await waitFor(() => expect(last().page).toBe('2'));
    expect(address()).toEqual({ page: '2' });
    await choose('Kind of change', 'Imports');
    await waitFor(() => expect(last()).toMatchObject({ page: '1', type: 'import' }));
    expect(address()).toEqual({ change: 'import' });
  });

  it('goes to the last page when the address names one past it', async () => {
    answer((q) => historyPage(q.page === '9' ? [] : VERSIONS, { total: 30, totalPages: 2, page: Number(q.page) }));
    show({}, '/?page=9');
    await screen.findByText('v48');
    expect(address()).toEqual({ page: '2' });
  });

  describe('filters', () => {
    it('asks for the last 90 days of the person zone unless told otherwise', async () => {
      answer(historyPage(VERSIONS));
      show();
      await screen.findByText('v48');
      expect(asked).toEqual([{ page: '1', pageSize: '25', from: '2026-09-28T06:00:00.000Z' }]);
    });

    it('filters by person', async () => {
      answer(historyPage(VERSIONS));
      show();
      await screen.findByText('v48');
      await choose('Person', 'Lucía Fernández');
      await waitFor(() => expect(last().userId).toBe('u-lucia'));
      expect(address()).toEqual({ who: 'u-lucia' });
      await choose('Person', 'Anyone');
      await waitFor(() => expect(last().userId).toBeUndefined());
      expect(address()).toEqual({});
    });

    it.each([
      ['Edits', 'edit'],
      ['Reviews', 'review'],
      ['Imports', 'import'],
      ['Generation', 'generation'],
      ['Checks', 'check'],
      ['Restores', 'restore'],
      ['Pinned versions', 'pinned'],
    ])('filters by kind of change: %s', async (text, type) => {
      answer(historyPage(VERSIONS));
      show();
      await screen.findByText('v48');
      await choose('Kind of change', text);
      await waitFor(() => expect(last().type).toBe(type));
    });

    it.each([
      ['Last 30 days', '30', '2026-11-27T06:00:00.000Z'],
      ['Last 365 days', '365', '2025-12-27T06:00:00.000Z'],
      ['All time', 'all', undefined],
    ])('filters by period: %s', async (text, period, from) => {
      answer(historyPage(VERSIONS));
      show();
      await screen.findByText('v48');
      await choose('Period', text);
      await waitFor(() => expect(address()).toEqual({ period }));
      await waitFor(() => expect(asked).toHaveLength(2));
      expect(last().from).toBe(from);
    });

    it('searches an element once typing rests', async () => {
      answer(historyPage(VERSIONS));
      show();
      await screen.findByText('v48');
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.type(screen.getByRole('searchbox', { name: 'Search an element' }), 'net_rev');
      await waitFor(() => expect(last().q).toBe('net_rev'));
      expect(asked).toHaveLength(2);
      expect(address()).toEqual({ find: 'net_rev' });
      await user.click(screen.getByRole('button', { name: 'Clear the search' }));
      await waitFor(() => expect(last().q).toBeUndefined());
    });

    it('reads every filter from the address and ignores values it does not know', async () => {
      answer(historyPage(VERSIONS));
      show({}, '/?who=u-gone&change=review&period=all&find=orders');
      await screen.findByText('v48');
      expect(last()).toEqual({ page: '1', pageSize: '25', userId: 'u-gone', type: 'review', q: 'orders' });
      expect(screen.getByRole('combobox', { name: 'Person' })).toHaveTextContent('Another person');
      expect(screen.getByRole('searchbox')).toHaveValue('orders');
    });

    it('asks for nothing it does not know', async () => {
      answer(historyPage(VERSIONS));
      show({}, '/?change=nonsense&period=12&page=-3');
      await screen.findByText('v48');
      expect(last()).toEqual({ page: '1', pageSize: '25', from: '2026-09-28T06:00:00.000Z' });
    });
  });

  describe('empty and failed', () => {
    it('offers all time when the period has no change', async () => {
      answer((q) => historyPage(q.from ? [] : VERSIONS));
      show();
      expect(await screen.findByText('No changes in the last 90 days')).toBeInTheDocument();
      expect(screen.getByText(/History starts/)).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Show all time' }));
      expect(await screen.findByText('v48')).toBeInTheDocument();
    });

    it('offers to clear filters that match nothing', async () => {
      answer((q) => historyPage(q.type ? [] : VERSIONS));
      show({}, '/?change=restore');
      expect(await screen.findByText('No versions match')).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear filters' }));
      expect(await screen.findByText('v48')).toBeInTheDocument();
      expect(address()).toEqual({});
    });

    it('says when there is no history at all', async () => {
      answer(historyPage([], { currentVersion: 0, historyStartsAt: null }));
      show();
      expect(await screen.findByText('No history yet')).toBeInTheDocument();
      expect(screen.queryByText(/History starts/)).not.toBeInTheDocument();
    });

    it('offers nothing more when all time is empty', async () => {
      answer(historyPage([]));
      show({}, '/?period=all');
      expect(await screen.findByText('No history yet')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show all time' })).not.toBeInTheDocument();
    });

    it('shows an error with a retry', async () => {
      let fail = true;
      server.use(
        http.get('*/api/semantic-models/m-1/history/authors', () => HttpResponse.json({ code: 'INTERNAL', message: 'x' }, { status: 500 })),
        http.get('*/api/semantic-models/m-1/history', () => (fail ? HttpResponse.json({ code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Try again in a minute.' }, { status: 429 }) : HttpResponse.json({ data: historyPage(VERSIONS) }))),
      );
      show();
      expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests. Try again in a minute.');
      expect(screen.queryByText('No history yet')).not.toBeInTheDocument();
      fail = false;
      await userEvent.setup().click(screen.getByRole('button', { name: /retry/i }));
      expect(await screen.findByText('v48')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('reads again when the version of the subject changes', async () => {
    answer(historyPage(VERSIONS));
    const view = show({ currentVersion: 47 });
    await screen.findByText('v48');
    expect(asked).toHaveLength(1);
    view.rerender(<HistoryList subject={MODEL} currentVersion={48} />);
    await waitFor(() => expect(asked).toHaveLength(2));
  });

  it('has a place for tools and for an action per version, and shows neither by itself', async () => {
    answer(historyPage(VERSIONS));
    const view = show();
    await screen.findByText('v48');
    expect(screen.queryByRole('button', { name: /compare/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /view/i })).not.toBeInTheDocument();
    view.unmount();
    show({ tools: <button>Compare two versions</button>, renderAction: (v) => <a href={`/v/${v.version}`}>View v{v.version}</a> });
    await screen.findByText('v48');
    expect(screen.getByRole('button', { name: 'Compare two versions' })).toBeInTheDocument();
    expect(within(row(47)).getByRole('link', { name: 'View v47' })).toHaveAttribute('href', '/v/47');
  });

  it('reads and words the history of a business layer', async () => {
    server.use(
      http.get('*/api/ontologies/o-1/business/history/authors', () => HttpResponse.json({ data: { items: [] } })),
      http.get('*/api/ontologies/o-1/business/history', () =>
        HttpResponse.json({
          data: historyPage([historyVersion({ version: 12, action: 'concept_deleted', labels: [{ kind: 'concept', key: 'Loyalty tier', fields: [] }], counts: { concept: counts({ removed: 1 }) }, untrackedBefore: true })]),
        }),
      ),
    );
    show({ subject: { layer: 'business', id: 'o-1' } });
    expect(await screen.findByText('v12')).toBeInTheDocument();
    expect(row(12)).toHaveTextContent('Deleted the concept Loyalty tier');
    expect(row(12)).toHaveTextContent('Something changed this business ontology outside the history before this version');
    expect(screen.getByText(/History starts/)).toHaveTextContent('Pinned versions are kept for good.');
    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Kind of change' }));
    expect(screen.queryByRole('option', { name: 'Reviews' })).not.toBeInTheDocument();
  });

  describe('on a phone', () => {
    beforeEach(() => {
      restoreViewport?.();
      restoreViewport = mockViewportWidth(390);
    });

    it('shows cards', async () => {
      answer(historyPage(VERSIONS));
      show();
      const list = await screen.findByRole('list', { name: 'Versions' });
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      const [first] = within(list).getAllByRole('listitem');
      for (const text of ['v48', 'Current', 'Edited the formula of the metric net_revenue', 'Javier Castillo', '3 h ago · 1 metric']) expect(first).toHaveTextContent(text);
    });

    it('opens the filters in a sheet and counts those that are set', async () => {
      answer(historyPage(VERSIONS));
      show();
      await screen.findByText('v48');
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
      expect(screen.getByRole('searchbox', { name: 'Search an element' })).toBeInTheDocument();
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Filters' }));
      const sheet = await screen.findByRole('dialog', { name: 'Filters' });
      expect(within(sheet).getByRole('button', { name: 'Clear filters' })).toBeDisabled();
      await choose('Kind of change', 'Imports');
      await waitFor(() => expect(last().type).toBe('import'));
      await user.click(within(sheet).getByRole('button', { name: 'Show versions' }));
      expect(await screen.findByRole('button', { name: 'Filters (1)' })).toBeInTheDocument();
    });
  });
});
