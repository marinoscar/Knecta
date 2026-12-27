import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SemanticModelComparePage, SemanticModelElementHistoryPage, SemanticModelElementHistoryRedirect, SemanticModelVersionPage } from '../../pages/SemanticModelHistoryPages';
import type { HistoryTimeline } from '../../services/changeHistory';
import { setPreferredTimeZone } from '../../ui';
import { counts, historyPage, historyVersion } from '../helpers/history';
import { historyElement, historyTimeline, metricState, timelineEntry, versionDetail } from '../helpers/historyElements';
import { server } from '../mocks/server';
import { mockUser, render } from '../utils/test-utils';
import { mockViewportWidth } from '../utils/viewport';

const M = '/semantic-models/m-1';
const Address = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
};
const address = () => screen.getByTestId('address').textContent;
const show = (route: string, permissions: string[] = ['semantic_models:read']) =>
  render(
    <>
      <Routes>
        <Route path="/semantic-models/:id/history/compare" element={<SemanticModelComparePage />} />
        <Route path="/semantic-models/:id/history/elements/:lineageId" element={<SemanticModelElementHistoryPage />} />
        <Route path="/semantic-models/:id/history/:version" element={<SemanticModelVersionPage />} />
        <Route path="/semantic-models/:id/elements/:elementId/history" element={<SemanticModelElementHistoryRedirect />} />
      </Routes>
      <Address />
    </>,
    { wrapperOptions: { route, user: { ...mockUser, permissions } } },
  );

let compared: string[];
let restoreViewport: (() => void) | undefined;
const timeline = (data: HistoryTimeline | ((page: number) => HistoryTimeline)) =>
  server.use(
    http.get(`*/api${M}/history/elements/l-net`, ({ request }) =>
      HttpResponse.json({ data: typeof data === 'function' ? data(Number(new URL(request.url).searchParams.get('page') ?? 1)) : data }),
    ),
  );

const NEWEST = timelineEntry();
const OLDER = timelineEntry({ version: 44, actor: { id: 'u-andres', displayName: 'Andrés Morales' }, previousKey: 'revenue_net', fields: ['name', 'expression'], after: metricState('SUM(orders.net_amount)') });
const FIRST = timelineEntry({ version: 12, action: 'baseline', actor: null, change: 'unchanged', fields: [], after: metricState('SUM(orders.total)') });

beforeEach(() => {
  compared = [];
  act(() => setPreferredTimeZone('America/Mexico_City'));
  restoreViewport = mockViewportWidth(1280);
  server.use(
    http.get(`*/api${M}`, () => HttpResponse.json({ data: { id: 'm-1', name: 'Sales and customers' } })),
    http.get(`*/api${M}/history`, () => HttpResponse.json({ data: historyPage([historyVersion({ current: true }), historyVersion({ version: 47 }), historyVersion({ version: 46 })]) })),
    http.get(`*/api${M}/history/compare`, ({ request }) => {
      const q = new URL(request.url).searchParams;
      compared.push(`${q.get('from')}-${q.get('to')}`);
      return HttpResponse.json({ data: { ...versionDetail([historyElement()]), from: Number(q.get('from')), to: Number(q.get('to')), counts: { metric: counts({ changed: 1 }) } } });
    }),
  );
});
afterEach(() => {
  restoreViewport?.();
  act(() => setPreferredTimeZone(null));
});

describe('version page', () => {
  it('names the model, keeps the open element in the address and pins only with write permission', async () => {
    const user = userEvent.setup();
    server.use(http.get(`*/api${M}/history/48`, () => HttpResponse.json({ data: versionDetail([historyElement(), historyElement({ lineageId: 'l-b', key: 'orders_count' })]) })));
    const { unmount } = show(`${M}/history/48`);
    expect(await screen.findByText(/Sales and customers/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /orders_count/ }));
    expect(address()).toBe(`${M}/history/48?element=l-b`);
    expect(screen.queryByRole('button', { name: 'Pin this version' })).not.toBeInTheDocument();
    unmount();
    show(`${M}/history/48?element=l-b`, ['semantic_models:read', 'semantic_models:write']);
    expect(await screen.findByRole('region', { name: 'orders_count' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pin this version' })).toBeInTheDocument();
  });

  it('refuses an address that is no version without asking the API', () => {
    show(`${M}/history/latest`);
    expect(screen.getByText('There is no such version')).toBeInTheDocument();
  });
});

describe('compare page', () => {
  it('starts with the last two versions, swaps them and takes others', async () => {
    const user = userEvent.setup();
    show(`${M}/history/compare`);
    expect(await screen.findByText('1 element differs: 1 changed.')).toBeInTheDocument();
    expect(compared).toEqual(['47-48']);
    expect(screen.getByRole('figure', { name: 'Formula · version 47' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Swap the versions' }));
    await waitFor(() => expect(address()).toBe(`${M}/history/compare?from=48&to=47`));
    expect(await screen.findByRole('figure', { name: 'Formula · version 47' })).toHaveTextContent('+');
    await user.click(screen.getByRole('combobox', { name: 'From version' }));
    await user.click(await screen.findByRole('option', { name: /Version 46/ }));
    await waitFor(() => expect(compared[compared.length - 1]).toBe('46-47'));
  });

  it('takes the current version when only one is named', async () => {
    show(`${M}/history/compare?from=12`);
    await screen.findByText(/1 element differs/);
    expect(compared).toEqual(['12-48']);
  });

  it('asks for two different versions, and says when there is only one or nothing differs', async () => {
    const { unmount } = show(`${M}/history/compare?from=47&to=47`);
    expect(await screen.findByText('Choose two different versions')).toBeInTheDocument();
    expect(compared).toEqual([]);
    unmount();
    server.use(http.get(`*/api${M}/history/compare`, () => HttpResponse.json({ data: { ...versionDetail([]), from: 47, to: 48, counts: {} } })));
    const second = show(`${M}/history/compare?from=47&to=48`);
    expect(await screen.findByText('Nothing differs')).toBeInTheDocument();
    second.unmount();
    server.use(http.get(`*/api${M}/history`, () => HttpResponse.json({ data: historyPage([historyVersion({ current: true })]) })));
    show(`${M}/history/compare`);
    expect(await screen.findByText('There is only one version')).toBeInTheDocument();
  });
});

describe('element history page', () => {
  it('shows the versions of an element and compares one with how it is now', async () => {
    const user = userEvent.setup();
    timeline(historyTimeline([NEWEST, OLDER, FIRST]));
    show(`${M}/history/elements/l-net`);
    const list = await screen.findByRole('list', { name: 'Versions' });
    const entries = within(list).getAllByRole('listitem');
    expect(entries[0]).toHaveTextContent(/Version 48Current.*Changed: formula.*Javier Castillo/);
    expect(within(entries[0]).queryByRole('button')).not.toBeInTheDocument();
    expect(entries[1]).toHaveTextContent(/Renamed from revenue_net. Also changed: formula.*Andrés Morales/);
    expect(entries[2]).toHaveTextContent(/How it was when history starts.*Knecta/);
    expect(within(entries[1]).getByRole('link', { name: 'View version 44' })).toHaveAttribute('href', `${M}/history/44?element=l-net`);

    const pane = screen.getByRole('region', { name: 'Version 44 compared with current' });
    expect(within(pane).getByRole('figure', { name: 'Formula' })).toHaveTextContent('−Removed: SUM(orders.total_amount - orders.discount)+Added: SUM(orders.net_amount)');
    expect(pane).toHaveTextContent('Green lines, marked +, are how it was in version 44.');
    expect(document.body).not.toHaveTextContent(/restor/i);
    await user.click(within(entries[2]).getByRole('button', { name: 'Compare version 12 with current' }));
    expect(await screen.findByRole('region', { name: 'Version 12 compared with current' })).toBeInTheDocument();
    expect(address()).toBe(`${M}/history/elements/l-net?version=12`);
  });

  it('compares with the newest version from a later page', async () => {
    timeline((page) => historyTimeline(page === 2 ? [OLDER] : [NEWEST], { total: 51, page, totalPages: 2 }));
    show(`${M}/history/elements/l-net?page=2`);
    const pane = await screen.findByRole('region', { name: 'Version 44 compared with current' });
    expect(pane).toHaveTextContent('SUM(orders.total_amount - orders.discount)');
  });

  it('speaks of lines only when some differ', async () => {
    timeline(historyTimeline([NEWEST, timelineEntry({ version: 44, fields: ['check_status'], after: { ...NEWEST.after!, row: { ...NEWEST.after!.row, checkStatus: 'failed' } } })]));
    show(`${M}/history/elements/l-net`);
    const pane = await screen.findByRole('region', { name: 'Version 44 compared with current' });
    expect(within(pane).getByRole('group', { name: 'Check' })).toHaveTextContent(/Passed.*now.*Failed.*in version 44/);
    expect(pane).not.toHaveTextContent('lines');
  });

  it('shows a deleted element', async () => {
    timeline(historyTimeline([timelineEntry({ change: 'removed', fields: [], after: null }), OLDER], { exists: false }));
    show(`${M}/history/elements/l-net`);
    expect(await screen.findByText('Deleted')).toBeInTheDocument();
    expect(screen.queryByText('Current')).not.toBeInTheDocument();
    expect(screen.getByText(/The metric is not there now/)).toBeInTheDocument();
  });

  it('names versions that do not list their elements, and does not call an older state current', async () => {
    timeline(historyTimeline([NEWEST, OLDER], { omittedVersions: [50, 45] }));
    show(`${M}/history/elements/l-net`);
    expect(await screen.findByRole('link', { name: 'version 50' })).toHaveAttribute('href', `${M}/history/50`);
    expect(screen.queryByText('Current')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /with current/ })).not.toBeInTheDocument();
    expect(screen.getByText(/How this metric is now is not in its own history/)).toBeInTheDocument();
  });

  it('opens the comparison as a sheet on a phone, only when asked', async () => {
    restoreViewport?.();
    restoreViewport = mockViewportWidth(390);
    const user = userEvent.setup();
    timeline(historyTimeline([NEWEST, OLDER]));
    show(`${M}/history/elements/l-net`);
    await screen.findByRole('list', { name: 'Versions' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Compare version 44 with current' }));
    const sheet = await screen.findByRole('dialog', { name: /Version 44 compared with current/ });
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(address()).toBe(`${M}/history/elements/l-net`);
  });

  it('says when an element is not in the history', async () => {
    server.use(http.get(`*/api${M}/history/elements/l-net`, () => HttpResponse.json({ statusCode: 404, code: 'HISTORY_ELEMENT_NOT_FOUND', message: 'No' }, { status: 404 })));
    show(`${M}/history/elements/l-net`);
    expect(await screen.findByText('This element is not in the history')).toBeInTheDocument();
  });

  it('goes on to the history from the id of an element', async () => {
    timeline(historyTimeline([NEWEST, OLDER]));
    server.use(http.get(`*/api${M}/elements/e-net/history`, () => HttpResponse.json({ data: historyTimeline([NEWEST]) })));
    show(`${M}/elements/e-net/history`);
    await screen.findByRole('list', { name: 'Versions' });
    expect(address()).toBe(`${M}/history/elements/l-net`);
  });
});
