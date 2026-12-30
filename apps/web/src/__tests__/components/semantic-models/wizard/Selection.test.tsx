/** The selection of the step "Tables" (#641, #1343): kept across lists, limited, removable, and many tables at once. */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  SEARCH, WAREHOUSE, click, closeReview, fail, findSchemaCard, findStep, goToGenerate, many, ok, openSchema, openWarehouse, ref, renderWizard, draftOf,
  review, searchFor, selectedCount, serveCatalog, tableBox, last, type FakeConnection,
} from './fixtures';

// The 500 ms pause after typing is covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

vi.mock('../../../../components/semantic-models/runs/RunProgressView', () => ({ RunProgressView: () => <div /> }));

const soon = { timeout: 3000 };
const item = { connectionId: 'wh', connectionName: 'Warehouse', dbType: 'postgresql', database: 'sales', schema: 'public', name: 'orders', type: 'table' };
const twin: FakeConnection = { id: 'wh2', name: 'Replica', databaseName: 'sales', databases: { sales: { public: ['orders'] } } };
const ready = () => screen.findByRole('searchbox', { name: SEARCH });
const savedSelection = (log: ReturnType<typeof serveCatalog>) => log.saved.filter((body) => 'selection' in body).pop()?.selection;
const addWhole = async (schema = 'public') => fireEvent.click(within(await findSchemaCard(schema)).getByRole('button', { name: 'Add the whole schema' }));

/** Renders with a selection already made. */
async function atTables(selection: ReturnType<typeof ref>[], connections: FakeConnection[]) {
  const log = serveCatalog({ connections });
  renderWizard({ draft: draftOf(selection) });
  await ready();
  return log;
}

describe('what is selected', () => {
  it('keeps names with dots apart from their schema', async () => {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('order.items'));
    expect(tableBox('order.items').checked).toBe(true);
    await review();
    expect(within(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).getByText('order.items')).toBeInTheDocument();
    await closeReview();

    await goToGenerate();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled());
    click('Generate');
    await waitFor(() => expect(log.runs).toHaveLength(1));
    expect(log.saved.filter((body) => 'selection' in body).pop()?.selection).toEqual([ref('order.items')]);
  });

  it('holds the same table name of two connections as two tables', async () => {
    serveCatalog({ connections: [WAREHOUSE, twin] });
    renderWizard();
    await ready();
    searchFor('orders');
    fireEvent.click(await screen.findByLabelText('Select orders, Warehouse, sales / public', {}, soon));
    fireEvent.click(tableBox('orders', 'Replica'));

    expect(selectedCount()).toBe('2 tables');
    await review();
    expect(within(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByRole('list', { name: 'Selected tables of Replica' })).getAllByRole('listitem')).toHaveLength(1);
  });

  it('stays through another page, another list, and going on and back', async () => {
    const big: FakeConnection = { ...WAREHOUSE, databases: { sales: { public: many(60), hr: ['employees'] } } };
    serveCatalog({ connections: [big] });
    renderWizard();
    await openSchema('public');
    fireEvent.click(await screen.findByLabelText('Select table_0000, Warehouse, sales / public'));

    click('Next');
    await screen.findByLabelText('Select table_0025, Warehouse, sales / public');
    expect(screen.queryByLabelText('Select table_0000, Warehouse, sales / public')).not.toBeInTheDocument();
    fireEvent.click(tableBox('table_0025'));
    expect(selectedCount()).toBe('2 tables');

    await openSchema('hr');
    fireEvent.click(await screen.findByLabelText('Select employees, Warehouse, sales / hr'));
    expect(selectedCount()).toBe('3 tables');

    click('Next: generate');
    click('Back');
    expect(selectedCount()).toBe('3 tables');
    // The step comes back on the list it showed
    expect(await screen.findByLabelText('Select employees, Warehouse, sales / hr')).toBeChecked();
  });

  it('removes one table, and all tables of one connection', async () => {
    await atTables([...many(6).map((t) => ref(t)), ref('customers'), ref('orders', { connectionId: 'wh2' })], [WAREHOUSE, twin]);
    await review();
    fireEvent.click(screen.getByRole('button', { name: 'Remove customers' }));
    expect(selectedCount()).toBe('7 tables');
    fireEvent.click(screen.getByRole('button', { name: 'Remove all tables of Warehouse' }));
    expect(selectedCount()).toBe('1 table');
    expect(screen.queryByRole('list', { name: 'Selected tables of Warehouse' })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Selected tables of Replica' })).toBeInTheDocument();
  });

  it('empties the selection with Clear all and brings it back with Undo', async () => {
    await atTables([ref('orders'), ref('customers')], [WAREHOUSE]);
    const sheet = await review();
    click('Clear all');
    expect(selectedCount()).toBe('0 tables');
    expect(within(sheet).getByText('The selection is empty.')).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Clear all' })).not.toBeInTheDocument();
    await closeReview();
    // Closing the sheet keeps the way back, above the tray
    // (once the sheet has slid away)
    await waitFor(() => expect(screen.getAllByText('The selection is empty.')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Next: generate' })).toBeDisabled();
    click('Undo');
    expect(selectedCount()).toBe('2 tables');
    expect(screen.queryByText('The selection is empty.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next: generate' })).toBeEnabled();
  });

  it('shows fifty tables of a connection, then fifty more at a time', async () => {
    await atTables(many(120).map((t) => ref(t)), [WAREHOUSE]);
    await review();
    const rows = () => within(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).getAllByRole('listitem');
    expect(rows()).toHaveLength(50);
    click('Show 50 more of 70 tables of Warehouse');
    expect(rows()).toHaveLength(100);
    click('Show 20 more tables of Warehouse');
    expect(rows()).toHaveLength(120);
    expect(screen.queryByRole('button', { name: /show \d+ more/i })).not.toBeInTheDocument();
  });

  it('says where each table is, and moves the focus to the next one when it is removed', async () => {
    await atTables([ref('orders'), ref('customers')], [WAREHOUSE]);
    const sheet = await review();
    expect(within(sheet).getAllByText('Warehouse · sales / public')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Remove orders' })).toHaveAccessibleDescription('Warehouse · sales / public');
    click('Remove orders');
    expect(screen.getByRole('button', { name: 'Remove customers' })).toHaveFocus();
    click('Remove customers');
    expect(within(sheet).getByRole('heading', { name: 'Selected tables' })).toHaveFocus();
  });
});

describe('limits', () => {
  it('adds nothing past 2,000 tables, and says so', async () => {
    await atTables(many(2000).map((t) => ref(t, { schema: 'x' })), [WAREHOUSE]);
    await review();
    expect(screen.getByText('This is the most tables a model takes: 2,000.')).toBeInTheDocument();
    await closeReview();
    await openSchema('public');
    fireEvent.click(await screen.findByLabelText('Select orders, Warehouse, sales / public'));
    expect(screen.getByText('A model takes at most 2,000 tables. This would make 2,001, so nothing was added.')).toBeInTheDocument();
    expect(tableBox('orders').checked).toBe(false);
    expect(selectedCount()).toBe('2,000 tables');
  });
});

describe('a whole schema at once', () => {
  const big: FakeConnection = { ...WAREHOUSE, databases: { sales: { public: many(120), hr: ['employees'] } } };
  const answer = (items: { table: string }[], partial: unknown[] = []) =>
    ok({ items: items.map((t) => ({ connectionId: 'wh', database: 'sales', schema: 'public', type: 'table', ...t })), total: items.length, partial });

  it('takes every table with one request and keeps them as a list in the draft', async () => {
    const log = serveCatalog({ connections: [big] });
    renderWizard();
    await addWhole();
    await waitFor(() => expect(selectedCount()).toBe('120 tables'));
    expect(log.resolve).toEqual([{ filter: { connectionIds: ['wh'], database: 'sales', schema: 'public' } }]);
    expect(screen.getByText('120 tables added.')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'schema public' })).getByText('120 selected')).toBeInTheDocument();
    await waitFor(() => expect((savedSelection(log) as unknown[])?.length).toBe(120), { timeout: 4000 });
    expect((savedSelection(log) as unknown[])[0]).toEqual(ref('table_0000', { via: 'schema' }));

    // Every page of the list is ticked
    await openSchema('public');
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByLabelText('Select table_0025, Warehouse, sales / public')).toBeChecked();
  });

  it('says how many were chosen already', async () => {
    await atTables([ref('gone'), ref('orders'), ref('customers')], [WAREHOUSE]);
    await addWhole();
    expect(await screen.findByText('1 table added. 2 were selected already.')).toBeInTheDocument();
    expect(selectedCount()).toBe('4 tables');
    await addWhole();
    expect(await screen.findByText('All of these tables were selected already.')).toBeInTheDocument();
  });

  it('adds nothing when not every table could be read', async () => {
    serveCatalog();
    server.use(http.post('*/api/catalog/tables/resolve', () => answer([{ table: 'orders' }], [{ connectionId: 'wh', reason: 'timeout' }])));
    renderWizard();
    await addWhole();
    expect(await screen.findByText(/^public could not be read as a whole, so nothing was added\. Warehouse: /)).toBeInTheDocument();
    expect(selectedCount()).toBe('0 tables');
  });

  it('adds nothing when it holds more than 2,000 tables, and then offers to open it only', async () => {
    serveCatalog();
    server.use(http.post('*/api/catalog/tables/resolve', () => fail(422, 'SELECTION_TOO_LARGE', { max: 2000 })));
    renderWizard();
    await addWhole();
    expect(await screen.findByText('public has more than 2,000 tables, the most a model takes. Open it and pick, or search in it.')).toBeInTheDocument();
    expect(selectedCount()).toBe('0 tables');
    const card = screen.getByRole('region', { name: 'schema public' });
    expect(within(card).queryByRole('button', { name: 'Add the whole schema' })).not.toBeInTheDocument();
    expect(within(card).getByText(/This is more than a model takes/)).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /^Open / })).toBeEnabled();
  });

  it('offers no whole schema that is counted above 2,000', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(2001) } } }] });
    renderWizard();
    const card = await findSchemaCard('public');
    expect(within(card).queryByRole('button', { name: 'Add the whole schema' })).not.toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Open the 2,001 tables' })).toBeInTheDocument();
  });

  it('adds nothing when it would pass the limit with what is chosen', async () => {
    await atTables(many(1999).map((t) => ref(t, { schema: 'x' })), [WAREHOUSE]);
    await addWhole();
    expect(await screen.findByText('A model takes at most 2,000 tables. This would make 2,002, so nothing was added.')).toBeInTheDocument();
    expect(selectedCount()).toBe('1,999 tables');
  });

  /** Holds the answer for public until it is let go. */
  async function held() {
    serveCatalog();
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.post('*/api/catalog/tables/resolve', async () => {
        await wait;
        return answer([{ table: 'orders' }, { table: 'customers' }, { table: 'order.items' }]);
      }),
    );
    renderWizard({ draft: draftOf([ref('employees', { schema: 'hr' })]) });
    const card = await findSchemaCard('public');
    fireEvent.click(within(card).getByRole('button', { name: 'Add the whole schema' }));
    expect(within(card).getByRole('button', { name: 'Adding...' })).toBeDisabled();
    // The run does not start on half a selection
    expect(screen.getByRole('button', { name: 'Next: generate' })).toBeDisabled();
    return release;
  }

  it('takes the tables that were asked for, wherever the person went meanwhile', async () => {
    const release = await held();
    click('Back');
    await findStep('Connections');
    release();
    click('Next: tables');
    await waitFor(() => expect(selectedCount()).toBe('4 tables'));
  });

  it('adds nothing after Clear all', async () => {
    const release = await held();
    await review();
    click('Clear all');
    release();
    await closeReview();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add the whole schema' })).toBeEnabled());
    expect(selectedCount()).toBe('0 tables');
  });
});

describe('everything a search finds', () => {
  const action = () => screen.queryByRole('button', { name: /^Select all/ });

  it('takes exactly what the filter matches, and remembers the search', async () => {
    const log = serveCatalog();
    renderWizard({ draft: draftOf([ref('orders')]) });
    await ready();
    searchFor('ord');
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 2' }, soon));
    await waitFor(() => expect(selectedCount()).toBe('2 tables'));
    // (The first request of this draft reads its column counts)
    expect(last(log.resolve)).toEqual({ filter: { connectionIds: ['wh'], q: 'ord' } });
    expect(screen.getByText('1 table added. 1 was selected already.')).toBeInTheDocument();
    expect(tableBox('order.items')).toBeChecked();
    expect(tableBox('orders')).toBeChecked();
    // The one that was there keeps its way
    await waitFor(() => expect(savedSelection(log)).toEqual([ref('orders'), ref('order.items', { via: 'search', q: 'ord' })]), { timeout: 4000 });
  });

  it('counts the schema and type filters too', async () => {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    fireEvent.click(screen.getByRole('button', { name: /^Type/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Tables' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 3' }));
    await waitFor(() => expect(selectedCount()).toBe('3 tables'));
    expect(last(log.resolve as { filter: object }[]).filter).toEqual({ connectionIds: ['wh'], database: 'sales', schema: 'public', type: 'table' });
    // Not the whole schema: it has a type filter, and no word to name a search
    await waitFor(() => expect(savedSelection(log)).toBeDefined(), { timeout: 4000 });
    expect((savedSelection(log) as object[])[0]).toEqual(ref('orders'));
  });

  it('asks to narrow a search that matches more than 2,000', async () => {
    const log = serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(2001) } } }] });
    renderWizard();
    await ready();
    searchFor('table');
    expect(await screen.findByText('Narrow the search to select all', {}, soon)).toBeInTheDocument();
    expect(action()).not.toBeInTheDocument();
    expect(log.resolve).toEqual([]);
  });

  it('asks to narrow once the server refuses a search it did not count', async () => {
    serveCatalog();
    server.use(
      http.get('*/api/catalog/tables', () =>
        ok({ items: [item], total: null, totalIsExact: false, totalPages: null, hasMore: true, page: 1, pageSize: 25, partial: [] }),
      ),
      http.post('*/api/catalog/tables/resolve', () => fail(422, 'SELECTION_TOO_LARGE')),
    );
    renderWizard();
    await ready();
    searchFor('ord');
    fireEvent.click(await screen.findByRole('button', { name: 'Select all' }, soon));
    expect(await screen.findByText('More than 2,000 tables match. Narrow the search.')).toBeInTheDocument();
    expect(screen.getByText('Narrow the search to select all')).toBeInTheDocument();
    expect(action()).not.toBeInTheDocument();
    expect(selectedCount()).toBe('0 tables');
  });

  it('keeps what was found when part could not be searched, and says so', async () => {
    serveCatalog();
    server.use(
      http.post('*/api/catalog/tables/resolve', () =>
        ok({ items: [{ connectionId: 'wh', database: 'sales', schema: 'public', table: 'orders', type: 'table' }], total: 1, partial: [{ connectionId: 'wh', reason: 'timeout' }] }),
      ),
    );
    renderWizard();
    await ready();
    searchFor('ord');
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 2' }, soon));
    expect(await screen.findByText(/^1 table added\. Not everything could be searched\. Warehouse: /)).toBeInTheDocument();
    expect(selectedCount()).toBe('1 table');
  });

  it('offers nothing while the person still types', async () => {
    serveCatalog();
    renderWizard();
    await ready();
    searchFor('ord');
    await screen.findByRole('button', { name: 'Select all 2' }, soon);
    searchFor('orde');
    expect(action()).not.toBeInTheDocument();
  });
});
