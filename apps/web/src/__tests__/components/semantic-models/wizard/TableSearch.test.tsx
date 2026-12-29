/** The Tables screen (#894): schemas as groups, their pages, the search, and what it says when it cannot list. */
import { describe, it, expect, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { mockViewportWidth } from '../../../utils/viewport';
import {
  LAKE, SEARCH, WAREHOUSE, card, click, fail, findCard, findDatabase, findGroup, group, groupAction, groupHeader, last, many, ok, openWarehouse,
  renderWizard, selectedCount, serveCatalog, tableBox, type, type FakeConnection,
} from './fixtures';

// The real 500 ms pause applies in this file
const soon = { timeout: 3000 };
const rest = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
const boxes = () => screen.queryAllByRole('checkbox', { name: /^Select / });
const groups = () => screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent);
const item = (name: string, schema = 'public') => ({ connectionId: 'wh', connectionName: 'Warehouse', dbType: 'postgresql', database: 'sales', schema, name, type: 'table' });

let restore = () => {};
afterEach(() => restore());

describe('the schemas of a database', () => {
  it('are groups with their counts, the first one open, the others read when they open', async () => {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    expect(groups()).toEqual(['public 0 of 3', 'hr 0 of 1']);
    expect(groupHeader('public')).toHaveAttribute('aria-expanded', 'true');
    expect(groupHeader('hr')).toHaveAttribute('aria-expanded', 'false');
    expect(log.tables.map((p) => p.get('schema'))).toEqual(['public']);

    fireEvent.click(tableBox('orders'));
    fireEvent.click(groupHeader('hr'));
    fireEvent.click(await screen.findByLabelText('Select employees, Warehouse, sales / hr'));
    expect(groups()).toEqual(['public 1 of 3', 'hr 1 of 1']);

    // Closing and opening again asks nothing
    fireEvent.click(groupHeader('hr'));
    expect(screen.queryByLabelText('Select employees, Warehouse, sales / hr')).not.toBeInTheDocument();
    fireEvent.click(groupHeader('hr'));
    expect(screen.getByLabelText('Select employees, Warehouse, sales / hr')).toBeChecked();
    expect(log.tables).toHaveLength(2);
  });

  it('adds up tables of two schemas and of another source', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    fireEvent.click(groupHeader('hr'));
    fireEvent.click(await screen.findByLabelText('Select employees, Warehouse, sales / hr'));
    click('Add from another source');
    fireEvent.click(card('Lake'));
    fireEvent.click(await findDatabase('raw'));
    fireEvent.click(await screen.findByLabelText('Select orders, Lake, raw / Top folder'));
    expect(screen.getByRole('region', { name: 'Selection' })).toHaveTextContent('3 tables from 2 sources');
  });

  it('marks a view, and says when the rows are not reported', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: ['orders', { name: 'daily', type: 'view', rows: 1200, columns: 1 }] } } }] });
    renderWizard();
    await openWarehouse();
    const [orders, daily] = within(screen.getByRole('list', { name: 'Tables of public' })).getAllByRole('listitem');
    expect(orders).toHaveTextContent(/^ordersrows not reported$/);
    expect(daily).toHaveTextContent(/^dailyview1\.2K rows1 column$/);
  });

  it('shows less on a phone, and the button to another source below the groups', async () => {
    restore = mockViewportWidth(390);
    serveCatalog();
    renderWizard();
    await openWarehouse();
    const [orders] = within(screen.getByRole('list', { name: 'Tables of public' })).getAllByRole('listitem');
    expect(orders).toHaveTextContent(/^orders1\.2K rows$/);
    click('Add tables from another source');
    expect(card('Warehouse')).toBeInTheDocument();
  });

  it('renders only the current page of a schema of 5,000 tables', async () => {
    const log = serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(5000) } } }] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await screen.findByText('1–50 of 5,000');
    expect(boxes()).toHaveLength(50);
    click('Next tables');
    await screen.findByText('51–100 of 5,000');
    expect(boxes()).toHaveLength(50);
    expect(last(log.tables).get('pageSize')).toBe('50');
    expect(last(log.tables).get('page')).toBe('2');
  });

  it('are shown a hundred at a time', async () => {
    const folders = Object.fromEntries(many(130, 'folder_').map((name) => [name, ['t']]));
    const log = serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: folders } }] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await findGroup('folder_0000');
    expect(groups()).toHaveLength(100);
    click('Show 30 more of 130 schemas');
    expect(groups()).toHaveLength(130);
    expect(log.tables.length).toBeLessThanOrEqual(1);
  });

  it('says why one could not be counted, and lists it on Try again', async () => {
    const log = serveCatalog({ connections: [{ ...WAREHOUSE, uncounted: { hr: 'timeout' } }] });
    renderWizard();
    await openWarehouse();
    expect(groupHeader('hr')).toHaveTextContent('hr 0 selected');
    expect(group('hr')).toHaveTextContent('Its tables cannot be shown: it could not be read in time or at all.');
    expect(within(group('hr')).queryByRole('button', { name: 'Select all, hr' })).not.toBeInTheDocument();
    const before = log.tables.length;
    click('Try again: hr');
    expect(await screen.findByLabelText('Select employees, Warehouse, sales / hr')).toBeInTheDocument();
    expect(log.tables.slice(before).map((p) => p.get('schema'))).toEqual(['hr']);
    expect(group('hr')).not.toHaveTextContent('cannot be shown');
    expect(groupHeader('hr')).toHaveTextContent('hr 0 of 1');
    expect(groupAction('hr')).toHaveTextContent('Select all');
  });
});

describe('search', () => {
  const wide: FakeConnection = {
    ...WAREHOUSE,
    databases: { sales: { public: ['orders', 'customers'], hr: ['employees'], ops: ['work_orders', 'shifts'] } },
  };

  it('waits for typing to rest, then asks once for the whole database', async () => {
    const log = serveCatalog({ connections: [wide] });
    renderWizard();
    await openWarehouse();
    const before = log.tables.length;
    for (const q of ['o', 'or', 'ord']) type(SEARCH, q);
    expect(log.tables).toHaveLength(before);
    await screen.findByText('2 matches', {}, soon);
    expect(log.tables.slice(before).map((p) => [p.get('q'), p.get('schema')])).toEqual([['ord', null]]);
  });

  it('opens the groups with matches, hides the others, and clearing brings the groups back', async () => {
    const log = serveCatalog({ connections: [wide] });
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('customers'));
    type(SEARCH, 'ord');
    await screen.findByText('2 matches', {}, soon);
    expect(groups()).toEqual(['public 1 of 2', 'ops 0 of 2']);
    expect(boxes()).toHaveLength(2);
    expect(groupAction('ops')).toHaveTextContent('Select matches');

    fireEvent.click(groupHeader('ops'));
    expect(boxes()).toHaveLength(1);

    const before = log.tables.length;
    type(SEARCH, '');
    await waitFor(() => expect(groups()).toEqual(['public 1 of 2', 'hr 0 of 1', 'ops 0 of 2']));
    expect(tableBox('customers')).toBeChecked();
    expect(groupHeader('ops')).toHaveAttribute('aria-expanded', 'false');
    expect(log.tables).toHaveLength(before);
  });

  it('says that later pages may have matches in more schemas, and reads them', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(60, 'orders_'), hr: ['orders'] } } }] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await findGroup('public');
    type(SEARCH, 'orders');
    await screen.findByText('61 matches · showing 1–50. The other pages may have matches in more schemas.', {}, soon);
    expect(groups()).toEqual(['public 0 of 60']);
    expect(boxes()).toHaveLength(50);
    click('Next tables');
    await screen.findByText(/showing 51–61/);
    expect(groups()).toEqual(['public 0 of 60', 'hr 0 of 1']);
    expect(boxes()).toHaveLength(11);
    // Another search starts at its first page
    type(SEARCH, 'orders_');
    await screen.findByText(/^60 matches · showing 1–50/, {}, soon);
  });

  it('drops an answer that a newer search overtook', async () => {
    serveCatalog();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let answered = false;
    server.use(
      http.get('*/api/catalog/tables', async ({ request }) => {
        const old = new URL(request.url).searchParams.get('q') === 'old';
        if (old) {
          await held;
          answered = true;
        }
        return ok({ items: [item(old ? 'stale_table' : 'fresh_table')], total: 1, page: 1, pageSize: 50, partial: [] });
      }),
    );
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await screen.findByText('fresh_table');
    type(SEARCH, 'old');
    await rest();
    type(SEARCH, 'new');
    await rest();
    release();
    await waitFor(() => expect(answered).toBe(true));
    await rest();
    expect(screen.queryByText('stale_table')).not.toBeInTheDocument();
    expect(screen.getByText('fresh_table')).toBeInTheDocument();
  });

  it('stays in its database: the next one starts with an empty search', async () => {
    const log = serveCatalog({ connections: [LAKE] });
    renderWizard();
    fireEvent.click(await findCard('Lake'));
    fireEvent.click(await findDatabase('raw'));
    await screen.findByLabelText('Select orders, Lake, raw / Top folder');
    type(SEARCH, 'ord');
    await rest();
    expect(last(log.tables).get('q')).toBe('ord');

    click('All databases, from raw');
    fireEvent.click(await findDatabase('curated'));
    await screen.findByLabelText('Select daily.v2, Lake, curated / exports');
    expect(screen.getByLabelText(SEARCH)).toHaveValue('');
    expect(log.tables.map((p) => [p.get('database'), p.get('q')])).toEqual([['raw', null], ['raw', 'ord'], ['curated', null]]);
    expect(log.tables.every((p) => p.getAll('connectionIds').join() === 'lake')).toBe(true);
  });

  it('names the search that matches nothing', async () => {
    serveCatalog();
    renderWizard();
    await openWarehouse();
    type(SEARCH, 'zzz');
    expect(await screen.findByText('No table matches “zzz”', {}, soon)).toBeInTheDocument();
    expect(groups()).toEqual([]);
  });

  it('says a partial, empty search found nothing so far, and asks again past the API memory', async () => {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    server.use(http.get('*/api/catalog/tables', () => ok({ items: [], total: 0, page: 1, pageSize: 50, partial: [{ connectionId: 'wh', reason: 'timeout' }] }), { once: true }));
    type(SEARCH, 'ord');
    expect(await screen.findByText('No table matching “ord” found so far', {}, soon)).toBeInTheDocument();
    expect(screen.getByText(/^There may be more matches/)).toBeInTheDocument();
    expect(screen.queryByText('No table matches “ord”')).not.toBeInTheDocument();
    click('Try again');
    expect(await screen.findByText('2 matches')).toBeInTheDocument();
    expect(last(log.tables).get('refresh')).toBe('true');
    expect(screen.queryByText(/There may be more matches/)).not.toBeInTheDocument();
  });

  it('says why a search failed, and tries again', async () => {
    serveCatalog();
    renderWizard();
    await openWarehouse();
    server.use(http.get('*/api/catalog/tables', () => fail(429, undefined, { retryAfterSeconds: 12 }), { once: true }));
    type(SEARCH, 'ord');
    const alert = await screen.findByRole('alert', {}, soon);
    expect(alert).toHaveTextContent('Too many requests. Try again in 12 seconds.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('2 matches')).toBeInTheDocument();
    expect(selectedCount()).toBe('0 tables');
  });
});

describe('when the catalog cannot list', () => {
  const failing = async (status: number, code?: string, details?: unknown) => {
    serveCatalog();
    server.use(http.get('*/api/catalog/tables', () => fail(status, code, details), { once: true }));
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
  };

  it.each([
    ['429 with a wait', 429, undefined, { retryAfterSeconds: 12 }, 'Too many requests. Try again in 12 seconds.'],
    ['429 without one', 429, undefined, undefined, 'Too many requests. Try again in a minute.'],
    ['503 timeout', 503, 'CATALOG_UNAVAILABLE', { reason: 'timeout' }, 'The data source could not be read in time or at all. Check the connection, then try again.'],
    ['503 denied', 503, 'CATALOG_UNAVAILABLE', { reason: 'permission_denied' }, "The connection's user may not read this. Ask for access in the data source, then try again."],
    ['503 no warehouse', 503, 'CATALOG_UNAVAILABLE', { reason: 'no_warehouse' }, 'The SQL warehouse of the connection is not running or did not answer. Start it, or wait a few minutes if it is starting, then try again.'],
    ['422 no Unity Catalog', 422, 'SOURCE_NOT_DISCOVERABLE', { reason: 'unity_catalog_required' }, 'Knecta reads Databricks tables only from Unity Catalog, and these are not in it. Choose tables that are in Unity Catalog, or another connection.'],
    ['403', 403, undefined, undefined, 'You do not have permission to read connections.'],
  ])('says it in words for %s, and can try again', async (_label, status, code, details, words) => {
    await failing(status, code, details);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(words);
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeInTheDocument();
  });

  it.each([
    ['no_warehouse', 'Not all of this schema is shown: its SQL warehouse is not running or did not answer, so start it or wait a few minutes, then try again.'],
    ['unity_catalog_required', 'Not all of this schema is shown: Knecta reads Databricks tables only from Unity Catalog, and these are not in it, so choose tables that are.'],
  ])('says why a schema is not complete: %s', async (reason, words) => {
    serveCatalog();
    server.use(http.get('*/api/catalog/tables', () => ok({ items: [item('orders')], total: 1, page: 1, pageSize: 50, partial: [{ connectionId: 'wh', reason }] })));
    renderWizard();
    await openWarehouse();
    expect(group('public')).toHaveTextContent(words);
    expect(group('public')).not.toHaveTextContent(/counted/);
  });

  it('says a schema is not complete when its answer is partial, and reads past the API memory on Try again', async () => {
    serveCatalog();
    const asked: URLSearchParams[] = [];
    server.use(
      http.get('*/api/catalog/tables', ({ request }) => {
        asked.push(new URL(request.url).searchParams);
        return ok({ items: [item('orders')], total: 1, page: 1, pageSize: 50, partial: asked.length === 1 ? [{ connectionId: 'wh', reason: 'permission_denied' }] : [] });
      }),
    );
    renderWizard();
    await openWarehouse();
    expect(group('public')).toHaveTextContent('Not all of this schema is shown: the connection may not read it.');
    expect(groupHeader('public')).toHaveTextContent('0 of 3');
    fireEvent.click(tableBox('orders'));
    expect(groupAction('public')).toHaveTextContent('Select all');
    click('Try again: public');
    await waitFor(() => expect(group('public')).not.toHaveTextContent('Not all of this schema'));
    expect(asked.map((p) => p.get('refresh'))).toEqual([null, 'true']);
  });

  it('says when the schemas cannot be read, and reads them again', async () => {
    serveCatalog({ connections: [LAKE] });
    renderWizard();
    fireEvent.click(await findCard('Lake'));
    await findDatabase('raw');
    server.use(http.get('*/api/catalog/connections/:id/tree', () => fail(503, 'CATALOG_UNAVAILABLE', { reason: 'timeout' }), { once: true }));
    fireEvent.click(await findDatabase('raw'));
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Select orders, Lake, raw / Top folder')).toBeInTheDocument();
  });

  it('says what to grant when a readable connection has no table', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: {} } }] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    expect(await screen.findByText('No tables here')).toBeInTheDocument();
    expect(screen.getByText(/Grant it SELECT on the tables and views/)).toBeInTheDocument();
    expect(boxes()).toHaveLength(0);
  });

  it('says when the connections cannot be read, and reads them again', async () => {
    serveCatalog();
    server.use(http.get('*/api/catalog/connections', () => fail(403), { once: true }));
    renderWizard();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You do not have permission to read connections.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await findCard('Warehouse')).toBeInTheDocument();
  });
});
