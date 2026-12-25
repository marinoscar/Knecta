/** The table list of the "Choose tables" step (#641): debounce, pages, sort and type, and what it says when it cannot list. */
import { describe, it, expect } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { LAKE, WAREHOUSE, click, fail, findCard, findDatabase, many, ok, openWarehouse, renderWizard, serveCatalog, type, type FakeConnection, last } from './fixtures';

// The real 500 ms pause applies in this file
const soon = { timeout: 3000 };
const rest = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
const big: FakeConnection = { ...WAREHOUSE, databases: { sales: { public: many(120) } } };
const boxes = () => screen.queryAllByRole('checkbox', { name: /^Select / });
const choose = async (label: string, option: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
};

describe('asking the catalog', () => {
  it('waits for typing to rest, then asks once', async () => {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    const before = log.tables.length;
    for (const q of ['o', 'or', 'ord']) type('Search tables', q);
    expect(log.tables).toHaveLength(before);
    await screen.findByText('2 matches · showing 1–2', {}, soon);
    expect(log.tables.slice(before).map((p) => p.get('q'))).toEqual(['ord']);
  });

  it('drops an answer that a newer search overtook', async () => {
    serveCatalog();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let answered = false;
    server.use(
      http.get('*/api/catalog/tables', async ({ request }) => {
        const q = new URL(request.url).searchParams.get('q');
        const item = { connectionId: 'wh', connectionName: 'Warehouse', dbType: 'postgresql', database: 'sales', schema: 'public', name: q === 'old' ? 'stale_table' : 'fresh_table', type: 'table' };
        if (q === 'old') {
          await held;
          answered = true;
        }
        return ok({ items: [item], total: 1, page: 1, pageSize: 50, partial: [] });
      }),
    );
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await screen.findByText('fresh_table');
    type('Search tables', 'old');
    await rest();
    type('Search tables', 'new');
    await rest();
    release();
    await waitFor(() => expect(answered).toBe(true));
    await rest();
    expect(screen.queryByText('stale_table')).not.toBeInTheDocument();
    expect(screen.getByText('fresh_table')).toBeInTheDocument();
  });

  it('starts at the first page again after a new search, sort or type', async () => {
    const log = serveCatalog({ connections: [big] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await screen.findByText('120 matches · showing 1–50');
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous tables' })).toBeDisabled();
    const next = async () => {
      click('Next tables');
      await screen.findByText(/showing 51–100/);
      expect(last(log.tables)?.get('page')).toBe('2');
    };

    await next();
    await choose('Sort', 'Most rows');
    await screen.findByText(/showing 1–50/);
    expect(last(log.tables)?.get('sort')).toBe('rows');
    expect(last(log.tables)?.get('page')).toBe('1');

    await next();
    await choose('Type', 'Tables');
    await screen.findByText(/showing 1–50/);
    expect(last(log.tables)?.get('type')).toBe('table');
    expect(last(log.tables)?.get('page')).toBe('1');

    await next();
    type('Search tables', 'table_00');
    await screen.findByText('100 matches · showing 1–50', {}, soon);
    expect(last(log.tables)?.get('page')).toBe('1');
  });

  it('renders only the current page of a schema of 5,000 tables', async () => {
    const log = serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(5000) } } }] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await screen.findByText('5,000 matches · showing 1–50');
    const rows = () => within(screen.getByRole('table', { name: 'Tables' })).getAllByRole('row').length - 1;
    expect(rows()).toBe(50);
    expect(screen.getByText('Page 1 of 100')).toBeInTheDocument();
    click('Next tables');
    await screen.findByText(/showing 51–100/);
    expect(rows()).toBe(50);
    expect(last(log.tables)?.get('pageSize')).toBe('50');
  });

  it('lists only the chosen database, and starts the next one with an empty search', async () => {
    const log = serveCatalog({ connections: [LAKE] });
    renderWizard();
    fireEvent.click(await findCard('Lake'));
    fireEvent.click(await findDatabase('raw'));
    await screen.findByLabelText('Select orders, Lake, raw / Top folder');
    type('Search tables', 'ord');
    await rest();
    expect(last(log.tables).get('q')).toBe('ord');

    click('All databases, from raw');
    fireEvent.click(await findDatabase('curated'));
    await screen.findByLabelText('Select daily.v2, Lake, curated / exports');
    expect(screen.getByLabelText('Search tables')).toHaveValue('');
    expect(log.tables.map((p) => [p.get('database'), p.get('q')])).toEqual([['raw', null], ['raw', 'ord'], ['curated', null]]);
    expect(log.tables.every((p) => p.getAll('connectionIds').join() === 'lake')).toBe(true);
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
    ['403', 403, undefined, undefined, 'You do not have permission to read connections.'],
  ])('says it in words for %s, and can try again', async (_label, status, code, details, words) => {
    await failing(status, code, details);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(words);
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeInTheDocument();
  });

  it('warns about a partial answer and reads past the API memory on Try again', async () => {
    serveCatalog();
    const asked: URLSearchParams[] = [];
    server.use(
      http.get('*/api/catalog/tables', ({ request }) => {
        asked.push(new URL(request.url).searchParams);
        const item = { connectionId: 'wh', connectionName: 'Warehouse', dbType: 'postgresql', database: 'sales', schema: 'public', name: 'orders', type: 'table' };
        return ok({ items: [item], total: 1, page: 1, pageSize: 50, partial: asked.length === 1 ? [{ connectionId: 'wh', reason: 'timeout' }] : [] });
      }),
    );
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    const warning = (await screen.findByText('Warehouse: could not be read in time or at all, so tables may be missing.')).closest('[role="status"]') as HTMLElement;
    fireEvent.click(within(warning).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/tables may be missing/)).not.toBeInTheDocument());
    expect(asked.map((p) => p.get('refresh'))).toEqual([null, 'true']);
  });

  it('does not claim there are no tables when an empty answer is partial', async () => {
    serveCatalog();
    server.use(http.get('*/api/catalog/tables', () => ok({ items: [], total: 0, page: 1, pageSize: 50, partial: [{ connectionId: 'wh', reason: 'permission_denied' }] })));
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    expect(await screen.findByText('Not all of it could be read, so there may be more.')).toBeInTheDocument();
    expect(screen.getByText('Warehouse: the connection may not read some of it, so tables may be missing.')).toBeInTheDocument();
    expect(screen.queryByText(/can read no table here/)).not.toBeInTheDocument();
    expect(screen.queryByText('No tables here')).not.toBeInTheDocument();
  });

  it('says a partial, empty search found nothing so far, and asks again from the empty list', async () => {
    serveCatalog();
    const asked: URLSearchParams[] = [];
    server.use(
      http.get('*/api/catalog/tables', ({ request }) => {
        const params = new URL(request.url).searchParams;
        asked.push(params);
        const partial = params.get('q') ? [{ connectionId: 'wh', reason: 'timeout' }] : [];
        return ok({ items: [], total: 0, page: 1, pageSize: 50, partial });
      }),
    );
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await screen.findByText('No tables here');
    type('Search tables', 'ledger');
    const title = await screen.findByText('No table matching “ledger” found so far', {}, soon);
    expect(screen.queryByText('No table matches “ledger”')).not.toBeInTheDocument();
    const before = asked.length;
    // The warning above has the same button: the one of the empty list is next to its title
    fireEvent.click(within(title.parentElement!).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(asked).toHaveLength(before + 1));
    expect(last(asked).get('q')).toBe('ledger');
    expect(last(asked).get('refresh')).toBe('true');
  });

  it('says what to grant when a readable connection has no table', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: {} } }] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    expect(await screen.findByText('No tables here')).toBeInTheDocument();
    expect(screen.getByText(/Grant it SELECT on the tables and views/)).toBeInTheDocument();
    expect(boxes()).toHaveLength(0);
  });

  it('names the search that matches nothing', async () => {
    serveCatalog();
    renderWizard();
    await openWarehouse();
    type('Search tables', 'zzz');
    expect(await screen.findByText('No table matches “zzz”', {}, soon)).toBeInTheDocument();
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
