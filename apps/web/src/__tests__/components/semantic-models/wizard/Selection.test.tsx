/** The selection of the "Choose tables" step (#641): kept across views, limited, removable, and "Select all". */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  WAREHOUSE, SEARCH, bar, card, click, closeReview, fail, findCard, findGroup, goToGenerate, group, groupAction, groupHeader, many, ok, openWarehouse, ref, renderWizard, retryOf,
  review, selectedCount, serveCatalog, tableBox, type, type FakeConnection,
} from './fixtures';

// The 500 ms pause after typing is covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

vi.mock('../../../../components/semantic-models/runs/RunProgressView', () => ({ RunProgressView: () => <div /> }));

const twin: FakeConnection = { id: 'wh2', name: 'Replica', databaseName: 'sales', databases: { sales: { public: ['orders'] } } };

/** Renders with a selection already made and goes back to the tables. */
async function atTables(selection: ReturnType<typeof ref>[], connections: FakeConnection[]) {
  const log = serveCatalog({ connections });
  renderWizard({ state: retryOf(selection) });
  fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
  await screen.findByRole('list', { name: 'Sources' });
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

    click('Next: name and context');
    type('Model name *', 'm');
    await goToGenerate();
    click('Start Agent');
    await waitFor(() => expect(log.runs).toHaveLength(1));
    expect((log.runs[0] as { selection: unknown }).selection).toEqual([ref('order.items')]);
  });

  it('holds the same table name of two connections as two tables', async () => {
    serveCatalog({ connections: [WAREHOUSE, twin] });
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    click('Add from another source');
    fireEvent.click(card('Replica'));
    fireEvent.click(await screen.findByLabelText('Select orders, Replica, sales / public'));

    expect(selectedCount()).toBe('2 tables');
    expect(bar()).toHaveTextContent('2 tables from 2 sources');
    await review();
    expect(within(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByRole('list', { name: 'Selected tables of Replica' })).getAllByRole('listitem')).toHaveLength(1);
  });

  it('stays through another page, another screen, and going on and back', async () => {
    const big: FakeConnection = { ...WAREHOUSE, databases: { sales: { public: many(60) } } };
    serveCatalog({ connections: [big] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    fireEvent.click(await screen.findByLabelText('Select table_0000, Warehouse, sales / public'));

    click('Next tables');
    await screen.findByLabelText('Select table_0050, Warehouse, sales / public');
    expect(screen.queryByLabelText('Select table_0000, Warehouse, sales / public')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Select table_0050, Warehouse, sales / public'));
    expect(selectedCount()).toBe('2 tables');

    click('All sources, from Warehouse');
    expect(card('Warehouse')).toHaveAccessibleName(/2 selected/);
    expect(selectedCount()).toBe('2 tables');

    click('Next: name and context');
    click('Back to tables');
    expect(selectedCount()).toBe('2 tables');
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
    // Closing the sheet keeps the way back, in the bar
    expect(within(bar()).getByText('The selection is empty.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next: name and context' })).toBeDisabled();
    click('Undo');
    expect(selectedCount()).toBe('2 tables');
    expect(screen.queryByText('The selection is empty.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next: name and context' })).toBeEnabled();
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
    fireEvent.click(card('Warehouse'));
    fireEvent.click(await screen.findByLabelText('Select orders, Warehouse, sales / public'));
    expect(screen.getByText('A model takes at most 2,000 tables. This would make 2,001, so nothing was added.')).toBeInTheDocument();
    expect(tableBox('orders').checked).toBe(false);
    expect(selectedCount()).toBe('2,000 tables');
  });

  it('adds nothing from a 21st connection and says so', async () => {
    const connections = Array.from({ length: 21 }, (_, i): FakeConnection => ({
      id: `c${i}`, name: `Conn ${String(i).padStart(2, '0')}`, databaseName: 'sales', databases: { sales: { public: ['t'] } },
    }));
    await atTables(connections.slice(0, 20).map((c) => ref('t', { connectionId: c.id })), connections);
    await review();
    expect(screen.getByText('This is the most connections a model takes: 20.')).toBeInTheDocument();
    await closeReview();
    fireEvent.click(card('Conn 20'));
    fireEvent.click(await screen.findByLabelText('Select t, Conn 20, sales / public'));
    expect(screen.getByText('A model takes tables from at most 20 connections, so nothing was added.')).toBeInTheDocument();
    expect(selectedCount()).toBe('20 tables');
  });
});

describe('Select all of a schema', () => {
  const big: FakeConnection = { ...WAREHOUSE, databases: { sales: { public: many(120), hr: ['employees'] } } };
  const answer = (items: { table: string; schema?: string; type?: string }[], partial: unknown[] = []) =>
    ok({ items: items.map((t) => ({ connectionId: 'wh', database: 'sales', schema: 'public', type: 'table', ...t })), total: items.length, partial });

  it('takes every table on every page, then reads Clear and takes them back', async () => {
    const log = serveCatalog({ connections: [big] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await findGroup('public');
    expect(groupHeader('public')).toHaveTextContent('public 0 of 120');
    fireEvent.click(groupAction('public'));
    await waitFor(() => expect(selectedCount()).toBe('120 tables'));
    expect(log.resolve).toEqual([{ filter: { connectionIds: ['wh'], database: 'sales', schema: 'public' } }]);
    expect(groupHeader('public')).toHaveTextContent('public 120 of 120');
    expect(groupAction('public')).toHaveTextContent('Clear');
    expect(groupAction('hr')).toHaveTextContent('Select all');
    click('Next tables');
    const later = await screen.findByLabelText('Select table_0050, Warehouse, sales / public');
    expect(later).toBeChecked();

    // One missing: the rest is offered again
    fireEvent.click(later);
    expect(groupAction('public')).toHaveTextContent('Select all');
    fireEvent.click(later);
    fireEvent.click(groupAction('public'));
    expect(selectedCount()).toBe('0 tables');
    expect(log.resolve).toHaveLength(1);
  });

  it('turns to Clear when the last table, a view or a name with a dot, is ticked by hand', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: ['orders', 'order.items', { name: 'daily', type: 'view' }] } } }] });
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    fireEvent.click(tableBox('order.items'));
    expect(groupHeader('public')).toHaveTextContent('2 of 3');
    expect(groupAction('public')).toHaveTextContent('Select all');
    fireEvent.click(tableBox('daily'));
    expect(groupAction('public')).toHaveTextContent('Clear');
  });

  it('does not take the count of a retried run for every table: some may be gone', async () => {
    await atTables([ref('gone'), ref('orders'), ref('customers')], [WAREHOUSE]);
    await openWarehouse();
    // As many as the schema has, but not the same ones
    expect(groupHeader('public')).toHaveTextContent('3 of 3');
    expect(groupAction('public')).toHaveTextContent('Select all');
    fireEvent.click(groupAction('public'));
    await waitFor(() => expect(groupAction('public')).toHaveTextContent('Clear'));
    expect(groupHeader('public')).toHaveTextContent('4 selected');
    fireEvent.click(groupAction('public'));
    expect(selectedCount()).toBe('0 tables');
  });

  it('says when not every table could be read, and does not offer Clear', async () => {
    serveCatalog();
    server.use(http.post('*/api/catalog/tables/resolve', () => answer([{ table: 'orders' }], [{ connectionId: 'wh', reason: 'timeout' }])));
    renderWizard();
    await openWarehouse();
    fireEvent.click(groupAction('public'));
    expect(await screen.findByText('1 table of public is selected, but not every table could be read: Warehouse.')).toBeInTheDocument();
    expect(selectedCount()).toBe('1 table');
    expect(groupAction('public')).toHaveTextContent('Select all');
  });

  it('adds nothing when it holds more than 2,000 tables, and says so', async () => {
    serveCatalog();
    server.use(http.post('*/api/catalog/tables/resolve', () => fail(422, 'SELECTION_TOO_LARGE', { max: 2000 })));
    renderWizard();
    await openWarehouse();
    fireEvent.click(groupAction('public'));
    expect(await screen.findByText('More than 2,000 tables match. Narrow the search.')).toBeInTheDocument();
    expect(selectedCount()).toBe('0 tables');
  });

  it('adds nothing when it would pass the limit with what is chosen', async () => {
    await atTables(many(1999).map((t) => ref(t, { schema: 'x' })), [WAREHOUSE]);
    await openWarehouse();
    fireEvent.click(groupAction('public'));
    expect(await screen.findByText('A model takes at most 2,000 tables. This would make 2,002, so nothing was added.')).toBeInTheDocument();
    expect(selectedCount()).toBe('1,999 tables');
  });

  /** Holds the answer of "Select all" of public until it is let go. */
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
    renderWizard();
    await openWarehouse();
    fireEvent.click(groupAction('public'));
    expect(groupAction('public')).toBeDisabled();
    expect(groupAction('public')).toHaveTextContent('Selecting...');
    return release;
  }

  it('takes the tables that were asked for, wherever the person went meanwhile', async () => {
    const release = await held();
    click('All sources, from Warehouse');
    release();
    await waitFor(() => expect(selectedCount()).toBe('3 tables'));
    expect(card('Warehouse')).toHaveAccessibleName(/3 selected/);
  });

  it('adds nothing after Clear all', async () => {
    const release = await held();
    fireEvent.click(tableBox('orders'));
    await review();
    click('Clear all');
    release();
    await closeReview();
    await waitFor(() => expect(groupAction('public')).toHaveTextContent('Select all'));
    expect(selectedCount()).toBe('0 tables');
  });
});

describe('Select matches', () => {
  it('takes only what the search finds in the schema', async () => {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    type(SEARCH, 'ord');
    expect(groupAction('public')).toBeDisabled();
    await waitFor(() => expect(groupAction('public')).toHaveTextContent('Select matches'));
    fireEvent.click(groupAction('public'));
    await waitFor(() => expect(selectedCount()).toBe('2 tables'));
    expect(log.resolve).toEqual([{ filter: { connectionIds: ['wh'], database: 'sales', schema: 'public', q: 'ord' } }]);
    expect(groupAction('public')).toHaveTextContent('Clear');
    // The count is of the whole schema
    expect(within(group('public')).getByText('2 of 3')).toBeInTheDocument();

    type(SEARCH, '');
    await waitFor(() => expect(tableBox('customers')).not.toBeChecked());
    expect(groupAction('public')).toHaveTextContent('Select all');
  });

  it('Clear in a search leaves the other tables of the schema', async () => {
    await atTables([ref('orders'), ref('customers'), ref('order.items')], [WAREHOUSE]);
    await openWarehouse();
    // The rows show one step before their names count for the action of the schema: until then it reads "Select all"
    await waitFor(() => expect(groupAction('public')).toHaveTextContent('Clear'));
    type(SEARCH, 'ord');
    await screen.findByText('2 matches');
    expect(groupAction('public')).toHaveTextContent('Clear');
    fireEvent.click(groupAction('public'));
    expect(selectedCount()).toBe('1 table');
  });
});
