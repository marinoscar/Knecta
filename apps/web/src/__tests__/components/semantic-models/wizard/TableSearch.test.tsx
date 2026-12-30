/** The search of the step "Tables" (#1343): when it asks, where it looks, its pages, and what it says when it cannot. */
import { describe, it, expect } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  LAKE, SEARCH, WAREHOUSE, click, fail, last, many, ok, openSchema, openWarehouse, renderWizard, searchFor, serveCatalog, tableBox, type FakeConnection,
} from './fixtures';

// The real 500 ms pause applies in this file
const soon = { timeout: 3000 };
const pause = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const rest = () => pause(700);
const boxes = () => screen.queryAllByRole('checkbox', { name: /^Select / });
const title = (text: string | RegExp) => screen.findByRole('heading', { level: 2, name: text }, soon);
const results = () => within(screen.getByRole('region', { name: 'Results' }));
const rows = () => within(screen.getByRole('list', { name: 'Tables' })).getAllByRole('listitem').map((li) => li.textContent);
const scopeBar = () => within(screen.getByRole('group', { name: 'Where to search' }));
const scope = (label: string) => scopeBar().getByRole('button', { name: new RegExp(`^${label} `) });
const item = (name: string) => ({ connectionId: 'wh', connectionName: 'Warehouse', dbType: 'postgresql', database: 'sales', schema: 'public', name, type: 'table' });
const page = (names: string[], over: Record<string, unknown> = {}) =>
  ok({ items: names.map(item), total: names.length, totalIsExact: true, page: 1, pageSize: 25, totalPages: 1, hasMore: false, partial: [], ...over });
const ready = () => screen.findByRole('searchbox', { name: SEARCH });
const ERP: FakeConnection = { ...WAREHOUSE, id: 'erp', name: 'ERP', dbType: 'mysql', discovery: false };
/** A second warehouse: no saved database, two databases. */
const BRANCHES: FakeConnection = {
  id: 'branches',
  name: 'Branches',
  databases: { norte: { public: ['stock', { name: 'stock_daily', type: 'view' }] }, sur: { ops: ['stock'] } },
};

async function start(connections: FakeConnection[] = [WAREHOUSE]) {
  const log = serveCatalog({ connections });
  renderWizard();
  await ready();
  return log;
}

describe('when it asks', () => {
  it('waits for two characters and for typing to rest, then asks once', async () => {
    const log = await start();
    expect(results().getByRole('status')).toHaveTextContent('Type at least 2 characters to search, or browse below.');
    searchFor('o');
    await rest();
    expect(log.tables).toEqual([]);
    for (const q of ['or', 'ord', 'orde', 'order']) searchFor(q);
    expect(results().getByRole('status')).toHaveTextContent('Searching...');
    await pause(300);
    expect(log.tables).toEqual([]);
    await title('2 tables match');
    expect(log.tables).toHaveLength(1);
    expect(Object.fromEntries(log.tables[0])).toMatchObject({ q: 'order', sort: 'name', page: '1', pageSize: '25', connectionIds: 'wh' });
    expect(log.tables[0].get('database')).toBeNull();

    searchFor('');
    expect(screen.queryByRole('list', { name: 'Tables' })).not.toBeInTheDocument();
    expect(results().getByRole('status')).toHaveTextContent('Type at least 2 characters');
  });

  it('searches every chosen connection that can be listed, and says where each table is', async () => {
    const log = await start([WAREHOUSE, LAKE, ERP]);
    searchFor('order');
    await title('3 tables match');
    expect(log.tables[0].getAll('connectionIds')).toEqual(['wh', 'lake']);
    expect(rows()).toEqual([
      'ordersWarehouse · sales › public · Table',
      'order.itemsWarehouse · sales › public · Table',
      'ordersLake · raw › Top folder · Files',
    ]);
    fireEvent.click(tableBox('orders', 'Lake', 'raw / Top folder'));
    expect(tableBox('orders', 'Lake', 'raw / Top folder')).toBeChecked();
    expect(tableBox('orders')).not.toBeChecked();
  });

  it('cancels the request a newer word overtook, and never shows its answer', async () => {
    serveCatalog();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let old: AbortSignal | undefined;
    let answered = false;
    server.use(
      http.get('*/api/catalog/tables', async ({ request }) => {
        if (new URL(request.url).searchParams.get('q') !== 'old') return page(['fresh_table']);
        old = request.signal;
        await held;
        answered = true;
        return page(['stale_table']);
      }),
    );
    renderWizard();
    await ready();
    searchFor('old');
    await rest();
    expect(old?.aborted).toBe(false);
    searchFor('new');
    expect(await screen.findByText('fresh_table', {}, soon)).toBeInTheDocument();
    expect(old?.aborted).toBe(true);
    release();
    await waitFor(() => expect(answered).toBe(true));
    await rest();
    expect(screen.queryByText('stale_table')).not.toBeInTheDocument();
  });
});

describe('pages', () => {
  const big: FakeConnection = { ...WAREHOUSE, databases: { sales: { public: many(60) } } };

  it('turns a page at a time, puts the focus on the title, and starts another search at page 1', async () => {
    const log = await start([big]);
    searchFor('table');
    await title('60 tables match');
    const pages = within(screen.getByRole('navigation', { name: 'Pages of tables' }));
    expect(pages.getByText('1 to 25 of 60')).toBeInTheDocument();
    expect(boxes()).toHaveLength(25);
    expect(pages.getByRole('button', { name: 'Previous' })).toBeDisabled();

    fireEvent.click(pages.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { level: 2, name: '60 tables match' })).toHaveFocus();
    await screen.findByText('26 to 50 of 60');
    expect(last(log.tables).get('page')).toBe('2');
    click('Next');
    await screen.findByText('51 to 60 of 60');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    click('Previous');
    await screen.findByText('26 to 50 of 60');

    searchFor('table_');
    await waitFor(() => expect(last(log.tables).get('q')).toBe('table_'), soon);
    expect(last(log.tables).get('page')).toBe('1');
  });

  it('lists an opened schema without a word, and takes the focus there', async () => {
    const log = await start([big]);
    await openSchema('public');
    expect(results().getByRole('heading', { level: 2 })).toHaveTextContent('60 tables in public');
    expect(screen.getByRole('region', { name: 'Results' })).toHaveFocus();
    expect(Object.fromEntries(last(log.tables)!)).toMatchObject({ connectionIds: 'wh', database: 'sales', schema: 'public' });
    expect(last(log.tables).get('q')).toBeNull();
    expect(scope('Schema')).toHaveTextContent('public');
    expect(scope('Database')).toHaveTextContent('sales');
  });
});

describe('where it looks', () => {
  async function choose(label: string, name: string) {
    fireEvent.click(scope(label));
    fireEvent.click(screen.getByRole('menuitemradio', { name }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  }
  /** Opens the list of databases or schemas and takes a name of it. */
  async function pick(label: string, noun: string, name: RegExp) {
    fireEvent.click(scope(label));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(await within(dialog).findByRole('list', { name: noun })).findByRole('button', { name }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  }

  it('narrows by connection, database, schema and type, and widens below a changed one', async () => {
    const log = await start([WAREHOUSE, BRANCHES]);
    const asked = () => Object.fromEntries(last(log.tables)!);
    expect(scope('Connection')).toHaveTextContent('Any of 2');
    searchFor('stock');
    await title('3 tables match');

    await choose('Connection', 'Branches');
    await waitFor(() => expect(last(log.tables).getAll('connectionIds')).toEqual(['branches']));
    // How many databases there are is known once they were listed, and it has no saved one
    await waitFor(() => expect(scope('Database')).toHaveTextContent('Any of 2'));
    await pick('Database', 'databases', /^norte/);
    await waitFor(() => expect(asked()).toMatchObject({ database: 'norte', q: 'stock' }));
    await pick('Schema', 'schemas', /^public/);
    await waitFor(() => expect(asked()).toMatchObject({ database: 'norte', schema: 'public' }));
    await choose('Type', 'Views');
    await waitFor(() => expect(asked()).toMatchObject({ type: 'view' }));
    await title('1 table matches');

    fireEvent.click(scope('Database'));
    fireEvent.click(await screen.findByRole('button', { name: 'Any database' }));
    await waitFor(() => expect(last(log.tables).get('database')).toBeNull());
    expect(last(log.tables).get('schema')).toBeNull();
    expect(asked()).toMatchObject({ connectionIds: 'branches', type: 'view' });
    expect(scope('Schema')).toHaveTextContent('Any');
  });

  it('asks for the level above first', async () => {
    await start([WAREHOUSE, BRANCHES]);
    fireEvent.click(scope('Database'));
    expect(within(await screen.findByRole('dialog')).getByText('Choose a connection first.')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await choose('Connection', 'Branches');
    fireEvent.click(scope('Schema'));
    expect(within(await screen.findByRole('dialog')).getByText('Choose a database first.')).toBeInTheDocument();
  });

  it('filters the databases of the menu by name', async () => {
    const log = await start([BRANCHES]);
    fireEvent.click(scope('Database'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('list', { name: 'databases' });
    fireEvent.change(within(dialog).getByRole('searchbox', { name: 'Filter databases' }), { target: { value: 'su' } });
    await waitFor(() => expect(within(within(dialog).getByRole('list', { name: 'databases' })).getAllByRole('button')).toHaveLength(1), soon);
    expect(last(log.tree)).toMatchObject({ id: 'branches', database: null, q: 'su', page: 1 });
  });

  it('offers the types the connections have', async () => {
    await start([LAKE]);
    expect(scopeBar().queryByRole('button', { name: /^Type/ })).not.toBeInTheDocument();
    expect(scopeBar().getByRole('button', { name: /^Bucket/ })).toBeInTheDocument();
    expect(scopeBar().getByRole('button', { name: /^Folder/ })).toBeInTheDocument();
  });

  it('says when only the saved database of a connection was searched', async () => {
    serveCatalog();
    server.use(http.get('*/api/catalog/tables', () => page(['orders'], { scope: [{ connectionId: 'wh', searched: 'saved_database' }] })));
    renderWizard();
    await ready();
    searchFor('ord');
    expect(await screen.findByText('Searched only in the saved database of Warehouse (sales). To search in another, choose the connection and the database.', {}, soon)).toBeInTheDocument();
  });
});

describe('what it says', () => {
  it('names a search that matches nothing', async () => {
    await start();
    searchFor('zzz');
    await title('No table matches');
    expect(screen.getByText('Check the spelling, or search in more places.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Tables' })).not.toBeInTheDocument();
  });

  it('marks views', async () => {
    await start([BRANCHES]);
    searchFor('daily');
    await title('1 table matches');
    expect(rows()).toEqual(['stock_dailynorte › public · View']);
  });

  it('never reads as complete when part was not searched, says why, and asks again past the memory', async () => {
    const log = await start([WAREHOUSE, LAKE]);
    server.use(http.get('*/api/catalog/tables', () => page(['orders'], { totalIsExact: false, partial: [{ connectionId: 'lake', reason: 'permission_denied' }] }), { once: true }));
    searchFor('orders');
    await title('1 table found where the search could look');
    expect(screen.getByRole('alert')).toHaveTextContent('Part of this could not be searched, so tables may be missing. Lake: the connection may not read it.');
    expect(screen.getByRole('button', { name: 'Select all' })).toBeInTheDocument();
    click('Try again');
    await title('2 tables match');
    expect(last(log.tables).get('refresh')).toBe('true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says that a partial, empty search found nothing where it could look', async () => {
    await start();
    server.use(http.get('*/api/catalog/tables', () => page([], { partial: [{ connectionId: 'wh', reason: 'too_many_matches' }] })));
    searchFor('ord');
    await title('No table found where the search could look');
    expect(screen.getByRole('alert')).toHaveTextContent('Warehouse: too many tables match, so type more of the name.');
    expect(screen.queryByText('Check the spelling, or search in more places.')).not.toBeInTheDocument();
  });

  it.each([
    ['timeout', 'it could not be read in time or at all'],
    ['no_warehouse', 'its SQL warehouse is not running or did not answer, so start it or wait a few minutes, then try again'],
    ['unity_catalog_required', 'Knecta reads Databricks tables only from Unity Catalog, and these are not in it, so choose tables that are'],
  ])('words the reason %s of a partial answer', async (reason, words) => {
    await start();
    server.use(http.get('*/api/catalog/tables', () => page(['orders'], { partial: [{ connectionId: 'wh', reason }] })));
    searchFor('ord');
    expect(await screen.findByRole('alert', {}, soon)).toHaveTextContent(`Warehouse: ${words}.`);
  });

  it('reads the list again on request', async () => {
    const log = await start();
    await openWarehouse();
    click('Read again');
    await waitFor(() => expect(last(log.tables).get('refresh')).toBe('true'));
  });

  it.each([
    ['429 with a wait', 429, undefined, { retryAfterSeconds: 12 }, 'Too many requests. Try again in 12 seconds.'],
    ['429 without one', 429, undefined, undefined, 'Too many requests. Try again in a minute.'],
    ['503 timeout', 503, 'CATALOG_UNAVAILABLE', { reason: 'timeout' }, 'The data source could not be read in time or at all. Check the connection, then try again.'],
    ['503 denied', 503, 'CATALOG_UNAVAILABLE', { reason: 'permission_denied' }, "The connection's user may not read this. Ask for access in the data source, then try again."],
    ['503 no warehouse', 503, 'CATALOG_UNAVAILABLE', { reason: 'no_warehouse' }, 'The SQL warehouse of the connection is not running or did not answer. Start it, or wait a few minutes if it is starting, then try again.'],
    ['422 no Unity Catalog', 422, 'SOURCE_NOT_DISCOVERABLE', { reason: 'unity_catalog_required' }, 'Knecta reads Databricks tables only from Unity Catalog, and these are not in it. Choose tables that are in Unity Catalog, or another connection.'],
    ['404 database', 404, 'DATABASE_NOT_FOUND', undefined, 'The connection has no such database any more, or its user may not read it.'],
    ['403', 403, undefined, undefined, 'You do not have permission to read connections.'],
  ])('says why a search failed with %s, and tries again', async (_label, status, code, details, words) => {
    await start();
    server.use(http.get('*/api/catalog/tables', () => fail(status, code, details), { once: true }));
    searchFor('ord');
    const alert = await screen.findByRole('alert', {}, soon);
    expect(alert).toHaveTextContent(words);
    expect(screen.getByRole('heading', { level: 2, name: 'The search did not work' })).toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await title('2 tables match');
  });

  it('says when the connections cannot be read, and reads them again', async () => {
    serveCatalog();
    server.use(http.get('*/api/catalog/connections', () => fail(403), { once: true }));
    renderWizard();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You do not have permission to read connections.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await ready()).toBeInTheDocument();
  });
});
