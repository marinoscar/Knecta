import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VersionView, modelHistoryPaths, type ElementPlace, type VersionViewProps } from '../../../components/history';
import type { HistoryElement, HistoryVersionDetail } from '../../../services/changeHistory';
import { setPreferredTimeZone } from '../../../ui';
import { counts } from '../../helpers/history';
import { historyElement, metricState, versionDetail } from '../../helpers/historyElements';
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';

const affected = historyElement({ lineageId: 'l-rate', elementId: 'e-rate', key: 'return_rate', fields: ['check_status'], affectedOnly: true, before: metricState('a'), after: metricState('a', {}, { checkStatus: 'not_checked' }) });
let asked: string[];
let restoreViewport: (() => void) | undefined;

function answer(detail: HistoryVersionDetail | ((page: number) => HistoryVersionDetail)) {
  server.use(
    http.get('*/api/semantic-models/m-1/history/:version', ({ request }) => {
      const url = new URL(request.url);
      asked.push(url.pathname + url.search);
      return HttpResponse.json({ data: typeof detail === 'function' ? detail(Number(url.searchParams.get('page') ?? 1)) : detail });
    }),
  );
}
const refuse = (status: number, code: string, details?: object) =>
  server.use(http.get('*/api/semantic-models/m-1/history/:version', () => HttpResponse.json({ statusCode: status, code, message: 'No', details }, { status })));

function Host({ start, ...props }: Partial<VersionViewProps> & { start?: ElementPlace }) {
  const [place, setPlace] = useState<ElementPlace>(start ?? { page: 1, element: null });
  return (
    <VersionView
      subject={{ layer: 'model', id: 'm-1' }}
      subjectName="Sales and customers"
      version={48}
      paths={modelHistoryPaths('m-1')}
      canWrite
      {...props}
      place={place}
      onPlace={(p) => setPlace((was) => ({ ...was, ...(p.page === undefined ? {} : { element: null }), ...p }))}
    />
  );
}
const show = (props: Partial<VersionViewProps> & { start?: ElementPlace } = {}) => render(<Host {...props} />);
const opened = (name: string) => screen.findByRole('region', { name });

describe('VersionView', () => {
  beforeEach(() => {
    asked = [];
    act(() => setPreferredTimeZone('America/Mexico_City'));
    restoreViewport = mockViewportWidth(1280);
  });
  afterEach(() => {
    restoreViewport?.();
    act(() => setPreferredTimeZone(null));
  });

  it('says who changed what and when, with UTC', async () => {
    answer(versionDetail([historyElement()], { current: true }));
    show();
    expect(await screen.findByText(/Dec 26, 2026, 15:14 UTC/)).toHaveTextContent(/Sales and customers · Javier Castillo · .*9:14/);
    expect(screen.getByRole('heading', { level: 1, name: 'Version 48' })).toBeInTheDocument();
    expect(screen.getByText('Current')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← History' })).toHaveAttribute('href', '/semantic-models/m-1/history');
    expect(screen.queryByRole('link', { name: 'Compare with current' })).not.toBeInTheDocument();
  });

  it('lists what changed and what was only affected, and opens each with its lines before and after', async () => {
    const user = userEvent.setup();
    answer(versionDetail([historyElement({ fields: ['expression', 'description'] }), affected]));
    show();
    const first = await opened('net_revenue');
    expect(within(first).getByRole('figure', { name: 'Formula · version 47' })).toHaveTextContent('SUM(orders.total_amount)');
    expect(within(first).getByRole('figure', { name: 'Formula · version 48' })).toHaveTextContent('orders.discount');
    expect(within(first).getByRole('link', { name: 'History of this metric' })).toHaveAttribute('href', '/semantic-models/m-1/history/elements/l-net');
    const nav = screen.getByRole('navigation', { name: 'Elements' });
    expect(within(nav).getByRole('list', { name: 'Changed in this version' })).toHaveTextContent('net_revenueMetric · formula and description');
    expect(within(nav).getByRole('list', { name: 'Affected, not changed' })).toHaveTextContent('return_rateMetric · check went back to Not checked');
    await user.click(within(nav).getByRole('button', { name: /return_rate/ }));
    expect(within(await opened('return_rate')).getByRole('group', { name: 'Check' })).toHaveTextContent(/Passed.*Not checked/);
    expect(within(nav).getByRole('button', { name: /return_rate/ })).toHaveAttribute('aria-current', 'true');
  });

  it('shows a rename, an added and a removed element', async () => {
    const user = userEvent.setup();
    const items: HistoryElement[] = [
      historyElement({ previousKey: 'revenue_net', fields: ['name'], before: metricState('a', { name: 'revenue_net' }) }),
      historyElement({ lineageId: 'l-add', key: 'orders_count', change: 'added', fields: [], before: null }),
      historyElement({ lineageId: 'l-del', key: 'old_total', change: 'removed', fields: [], after: null }),
      historyElement({ lineageId: 'l-field', kind: 'field', key: 'all_orders.id', previousKey: 'orders.id', fields: [] }),
    ];
    answer(versionDetail(items));
    show();
    expect(await opened('net_revenue')).toHaveTextContent('Renamed from revenue_net');
    await user.click(screen.getByRole('button', { name: /orders_count/ }));
    expect(within(await opened('orders_count')).getByText('Added')).toBeInTheDocument();
    expect(screen.queryByRole('figure', { name: /version 47/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /old_total/ }));
    expect(within(await opened('old_total')).getByText('Removed')).toBeInTheDocument();
    expect(screen.queryByRole('figure', { name: /version 48/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /all_orders\.id/ }));
    expect(await opened('all_orders.id')).toHaveTextContent('Renamed from orders.id. Nothing else of it changed.');
  });

  it('says what uses the element, and never shows an unknown count as none', async () => {
    answer(versionDetail([historyElement({ usedBy: { verifiedQueries: null, concepts: 1, metrics: 0 } })]));
    const { unmount } = show();
    const used = await screen.findByRole('region', { name: 'Used by, today' });
    expect(used).toHaveTextContent('1 business concept');
    expect(used).toHaveTextContent('Not known: how many verified queries use it.');
    expect(used).not.toHaveTextContent(/\b0\b|Nothing uses it/);
    unmount();
    answer(versionDetail([historyElement({ usedBy: { verifiedQueries: 0, concepts: 0, metrics: 0 } })]));
    show();
    expect(await screen.findByText('Nothing uses it.')).toBeInTheDocument();
  });

  it('pins a version by name', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    answer(versionDetail([historyElement()]));
    server.use(
      http.put('*/api/semantic-models/m-1/history/48/pin', async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ data: { version: 48, pin: { name: 'Before year-end', by: { id: 'u', displayName: 'María López' }, at: '2026-12-26T16:00:00.000Z' } } });
      }),
    );
    show();
    await user.click(await screen.findByRole('button', { name: 'Pin this version' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pin version 48' });
    expect(within(dialog).getByRole('button', { name: 'Pin version' })).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), '  Before year-end  ');
    await user.click(within(dialog).getByRole('button', { name: 'Pin version' }));
    expect(await screen.findByText('Version 48 is pinned')).toBeInTheDocument();
    expect(sent).toEqual([{ name: 'Before year-end' }]);
    expect(screen.getByText(/Pinned by María López/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Unpin' })).toBeInTheDocument();
  });

  it('refuses a pin name that is too long, and shows what the API refuses', async () => {
    const user = userEvent.setup();
    let calls = 0;
    answer(versionDetail([historyElement()]));
    server.use(
      http.put('*/api/semantic-models/m-1/history/48/pin', () => {
        calls++;
        return calls === 1
          ? HttpResponse.json({ statusCode: 422, code: 'PIN_NAME_INVALID', message: 'No' }, { status: 422 })
          : HttpResponse.json({ statusCode: 409, code: 'SEMANTIC_MODEL_DELETING', message: 'This semantic model is being deleted' }, { status: 409 });
      }),
    );
    show();
    await user.click(await screen.findByRole('button', { name: 'Pin this version' }));
    const name = await screen.findByRole('textbox', { name: /Name/ });
    const save = screen.getByRole('button', { name: 'Pin version' });
    await user.click(name);
    await user.paste('x'.repeat(121));
    await user.click(save);
    expect(name).toBeInvalid();
    expect(calls).toBe(0);
    await user.clear(name);
    await user.type(name, 'Ok');
    await user.click(save);
    expect(await screen.findByText('Use 1 to 120 characters, on one line.')).toBeInTheDocument();
    await user.click(save);
    expect(await screen.findByText('This semantic model is being deleted')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('renames a pin and takes it away after asking', async () => {
    const user = userEvent.setup();
    let deleted = 0;
    answer(versionDetail([historyElement()], { pin: { name: 'Before year-end', by: null, at: '2026-12-26T16:00:00.000Z' } }));
    server.use(
      http.delete('*/api/semantic-models/m-1/history/48/pin', () => {
        deleted++;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    show();
    expect(await screen.findByText(/Pinned by Deleted user/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rename the pin' }));
    expect(await screen.findByRole('textbox', { name: /Name/ })).toHaveValue('Before year-end');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Unpin' }));
    expect(deleted).toBe(0);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Unpin' }));
    expect(await screen.findByText('Version 48 is not pinned any more')).toBeInTheDocument();
    expect(deleted).toBe(1);
    expect(screen.queryByText(/Pinned by/)).not.toBeInTheDocument();
  });

  it('offers a reader no pin, and nobody a restore', async () => {
    answer(versionDetail([historyElement()]));
    const { unmount } = show({ canWrite: false });
    await opened('net_revenue');
    expect(screen.queryByRole('button', { name: /pin/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Compare with current' })).toHaveAttribute('href', '/semantic-models/m-1/history/compare?from=48');
    expect(document.body).not.toHaveTextContent(/restor/i);
    unmount();
    show();
    await opened('net_revenue');
    expect(document.body).not.toHaveTextContent(/restor/i);
  });

  it('has places for actions on the version and on the element', async () => {
    answer(versionDetail([historyElement()]));
    show({ actions: (v) => [{ key: 'x', label: `Act on ${v.version}`, onClick: () => undefined }], renderElementAction: (e, v) => <button>{`${e.key} of ${v.version}`}</button> });
    expect(await screen.findByRole('button', { name: 'Act on 48' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'net_revenue of 48' })).toBeInTheDocument();
  });

  it('explains a first version, a version without elements and one with too many', async () => {
    answer(versionDetail([], { action: 'baseline', actor: null, previousVersion: null, labels: [], counts: {}, elementCount: 0 }));
    const { unmount } = show();
    expect(await screen.findByText('Nothing to compare with')).toBeInTheDocument();
    expect(screen.queryByText('Deleted user')).not.toBeInTheDocument();
    unmount();
    answer(versionDetail([], { labels: [], counts: {}, elementCount: 0 }));
    const second = show();
    expect(await screen.findByText('No element changed in this version')).toBeInTheDocument();
    second.unmount();
    answer(versionDetail([historyElement()], { detailOmitted: true, counts: { metric: counts({ changed: 6000 }) } }));
    show();
    expect(await screen.findByText(/changed more elements than Knecta lists one by one/)).toBeInTheDocument();
    expect(await opened('net_revenue')).toBeInTheDocument();
  });

  it('names a deleted person', async () => {
    answer(versionDetail([historyElement()], { actor: null }));
    show();
    expect(await screen.findByText(/Dec 26, 2026, 15:14 UTC/)).toHaveTextContent('Deleted user');
  });

  it('says why a version cannot be shown', async () => {
    refuse(409, 'HISTORY_UNREADABLE', { version: 41 });
    const { unmount } = show();
    expect(await screen.findByText('Version 41 cannot be read back exactly')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry|try again/i })).not.toBeInTheDocument();
    unmount();
    refuse(404, 'HISTORY_VERSION_NOT_FOUND');
    show();
    expect(await screen.findByText('This version is not in the history')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the history' })).toHaveAttribute('href', '/semantic-models/m-1/history');
  });

  it('pages through the elements, and goes back from a page past the end', async () => {
    const user = userEvent.setup();
    const paged = { total: 120, pageSize: 50, totalPages: 3 };
    answer((page) => versionDetail(page > 3 ? [] : [historyElement({ lineageId: `l-${page}`, key: `metric_${page}` })], { ...paged, page }));
    show({ start: { page: 9, element: null } });
    expect(await opened('metric_3')).toBeInTheDocument();
    expect(asked).toEqual(['/api/semantic-models/m-1/history/48?page=9', '/api/semantic-models/m-1/history/48?page=3']);
    await user.click(screen.getByRole('button', { name: /previous/i }));
    expect(await opened('metric_2')).toBeInTheDocument();
  });

  it('says when the element of a link is not on the page', async () => {
    answer(versionDetail([historyElement()]));
    show({ start: { page: 1, element: 'l-other' } });
    expect(await screen.findByText('The element you asked for is not on this page of the list.')).toBeInTheDocument();
  });

  it('opens the list of elements as a sheet on a phone', async () => {
    restoreViewport?.();
    restoreViewport = mockViewportWidth(390);
    const user = userEvent.setup();
    answer(versionDetail([historyElement(), affected]));
    show();
    await opened('net_revenue');
    expect(screen.queryByRole('navigation', { name: 'Elements' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All 2 elements' }));
    await user.click(within(await screen.findByRole('dialog', { name: /Elements/ })).getByRole('button', { name: /return_rate/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await opened('return_rate')).toBeInTheDocument();
  });

  it('reads the business layer', async () => {
    server.use(
      http.get('*/api/ontologies/o-1/business/history/12', () =>
        HttpResponse.json({
          data: versionDetail([historyElement({ kind: 'concept', key: 'Customer', fields: ['description'], before: { fragment: { name: 'Customer', description: 'Old.' }, row: null }, after: { fragment: { name: 'Customer', description: 'New.' }, row: null }, usedBy: { verifiedQueries: null, concepts: 2, metrics: null } })], { version: 12, previousVersion: 11 }),
        }),
      ),
    );
    const at = (p: string) => `/ontologies/o-1?${p}`;
    show({ subject: { layer: 'business', id: 'o-1' }, version: 12, paths: { list: at('section=history'), version: (v) => at(`version=${v}`), compare: () => at('compare'), element: (l) => at(`lineage=${l}`) } });
    const concept = await opened('Customer');
    expect(within(concept).getByRole('figure', { name: 'Description · version 12' })).toHaveTextContent('New.');
    expect(within(concept).getByRole('link', { name: 'History of this concept' })).toHaveAttribute('href', '/ontologies/o-1?lineage=l-net');
    const used = screen.getByRole('region', { name: 'Used by, today' });
    expect(used).toHaveTextContent('2 other concepts');
    expect(used).not.toHaveTextContent('Not known');
  });
});
