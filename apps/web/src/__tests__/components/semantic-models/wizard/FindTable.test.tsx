/** "Find a table by name in every source", on the Sources screen (#895). */
import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { LAKE, WAREHOUSE, card, click, fail, findCard, last, many, ok, ref, renderWizard, retryOf, selectedCount, serveCatalog, tableBox, type FakeConnection } from './fixtures';

const box = () => screen.getByRole('searchbox', { name: 'Or find a table by name in every source' });
const find = (q: string) => fireEvent.change(box(), { target: { value: q } });
const rest = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
const results = () => within(screen.getByRole('list', { name: 'Tables found' })).getAllByRole('listitem').map((li) => li.textContent);
const soon = { timeout: 3000 };
const found = (count: string) => screen.findByText(`${count} found`, {}, soon);

async function start(connections: FakeConnection[]) {
  const log = serveCatalog({ connections });
  renderWizard();
  await findCard(connections[0].name);
  return log;
}

describe('finding a table in every source', () => {
  it('waits for two characters and for typing to rest, then lists the matches with their source', async () => {
    const log = await start([WAREHOUSE, LAKE, { ...WAREHOUSE, id: 'erp', name: 'ERP', dbType: 'mysql', discovery: false }]);
    find('o');
    await rest();
    expect(log.tables).toEqual([]);
    for (const q of ['or', 'ord', 'order']) find(q);
    await found('3 tables');

    expect(log.tables).toHaveLength(1);
    const [asked] = log.tables;
    expect(asked.get('q')).toBe('order');
    expect(asked.get('sort')).toBe('name');
    expect(asked.get('database')).toBeNull();
    // Not the one that cannot list its tables
    expect(asked.getAll('connectionIds')).toEqual(['wh', 'lake']);
    expect(results()).toEqual(['ordersWarehouse · sales / public', 'order.itemsWarehouse · sales / public', 'ordersLake · raw / Top folder']);

    find('');
    expect(screen.queryByRole('list', { name: 'Tables found' })).not.toBeInTheDocument();
  });

  it('ticks into the one selection: the bar and the cards follow', async () => {
    await start([WAREHOUSE, LAKE]);
    find('orders');
    await found('2 tables');
    fireEvent.click(tableBox('orders'));
    fireEvent.click(tableBox('orders', 'Lake', 'raw / Top folder'));
    expect(selectedCount()).toBe('2 tables');
    expect(card('Warehouse')).toHaveAccessibleName(/1 selected/);
    expect(card('Lake')).toHaveAccessibleName(/1 selected/);
    fireEvent.click(tableBox('orders'));
    expect(selectedCount()).toBe('1 table');
    expect(card('Warehouse')).not.toHaveAccessibleName(/selected/);
  });

  it('says why a table was not added', async () => {
    serveCatalog();
    renderWizard({ state: retryOf(many(2000).map((name) => ref(name))) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    await findCard('Warehouse');
    find('orders');
    await found('1 table');
    fireEvent.click(tableBox('orders'));
    expect(screen.getByRole('alert')).toHaveTextContent('A model takes at most 2,000 tables.');
    expect(tableBox('orders')).not.toBeChecked();
  });

  it('pages, and starts another search at its first page', async () => {
    const log = await start([{ ...WAREHOUSE, databases: { sales: { public: many(120) } } }]);
    find('table');
    await found('120 tables');
    expect(results()).toHaveLength(50);
    click('Next tables');
    await screen.findByText('51–100 of 120');
    expect(last(log.tables).get('page')).toBe('2');
    find('table_');
    await waitFor(() => expect(last(log.tables).get('q')).toBe('table_'), soon);
    expect(last(log.tables).get('page')).toBe('1');
  });

  it('names the sources that could not be read, keeps the rest, and asks again', async () => {
    const log = await start([WAREHOUSE, LAKE]);
    const item = { connectionId: 'wh', connectionName: 'Warehouse', dbType: 'postgresql', database: 'sales', schema: 'public', name: 'orders', type: 'table' };
    server.use(
      http.get('*/api/catalog/tables', () => ok({ items: [item], total: 1, page: 1, pageSize: 50, partial: [{ connectionId: 'lake', reason: 'permission_denied' }] }), { once: true }),
    );
    find('orders');
    expect(await screen.findByText('Lake: the connection may not read it.', {}, soon)).toBeInTheDocument();
    expect(tableBox('orders')).toBeInTheDocument();
    click('Try again');
    await found('2 tables');
    expect(last(log.tables).get('refresh')).toBe('true');
    expect(screen.queryByText(/may not read it/)).not.toBeInTheDocument();
  });

  it('says that nothing matches, but not of a source it could not read', async () => {
    await start([WAREHOUSE, LAKE]);
    find('nada');
    expect(await screen.findByText('No table matches in any source.', {}, soon)).toBeInTheDocument();
    server.use(http.get('*/api/catalog/tables', () => ok({ items: [], total: 0, page: 1, pageSize: 50, partial: [{ connectionId: 'lake', reason: 'timeout' }] })));
    find('nadie');
    expect(await screen.findByText('No table matches in the sources that could be read.', {}, soon)).toBeInTheDocument();
  });

  it('says why a search failed and tries again', async () => {
    await start([WAREHOUSE]);
    server.use(http.get('*/api/catalog/tables', () => fail(429), { once: true }));
    find('orders');
    expect(await screen.findByText('Too many requests. Try again in a minute.', {}, soon)).toBeInTheDocument();
    click('Try again');
    await found('1 table');
  });

  it('searches twenty sources and says how many are left out', async () => {
    const log = await start(Array.from({ length: 23 }, (_, i) => ({ ...WAREHOUSE, id: `c${i}`, name: `Source ${i}`, databaseName: null })));
    expect(box()).toHaveAccessibleDescription('Searches the first 20 sources; 3 sources are left out.');
    find('orders');
    await found('20 tables');
    expect(log.tables[0].getAll('connectionIds')).toHaveLength(20);
  });

  it('says that it reads the default database, unless a source is known to have no other', async () => {
    await start([{ ...WAREHOUSE, listing: { status: 'complete' } }]);
    expect(box()).toHaveAccessibleDescription("Searches each source's default database.");
    fireEvent.click(card('Warehouse'));
    click(await screen.findByRole('button', { name: 'All sources, from Warehouse' }).then((b) => b.getAttribute('aria-label')!));
    expect(box()).not.toHaveAccessibleDescription();
  });
});
