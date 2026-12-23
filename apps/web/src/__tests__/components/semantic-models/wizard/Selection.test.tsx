/** The selection of the "Choose tables" step (#641): kept across views, limited, removable, and "Select all". */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  LAKE, WAREHOUSE, click, fail, findTreeRow, many, ok, openWarehouse, ref, renderWizard, retryOf,
  selectedCount, serveCatalog, tableBox, treeRow, type, type FakeConnection,
} from './fixtures';

// The 500 ms pause after typing is covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

vi.mock('../../../../components/semantic-models/AgentLog', () => ({ AgentLog: () => <div /> }));

const twin: FakeConnection = { id: 'wh2', name: 'Replica', databaseName: 'sales', databases: { sales: { public: ['orders'] } } };

/** Renders with a selection already made and goes back to the tables. */
async function atTables(selection: ReturnType<typeof ref>[], connections: FakeConnection[]) {
  const log = serveCatalog({ connections });
  renderWizard({ state: retryOf(selection) });
  fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
  await screen.findByRole('tree');
  return log;
}

describe('what is selected', () => {
  it('keeps names with dots apart from their schema', async () => {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('order.items'));
    expect(tableBox('order.items').checked).toBe(true);
    expect(within(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).getByText('order.items')).toBeInTheDocument();

    click('Next: name and context');
    type('Model Name *', 'm');
    click(/next: generate/i);
    click('Start Agent');
    await waitFor(() => expect(log.runs).toHaveLength(1));
    expect((log.runs[0] as { selection: unknown }).selection).toEqual([ref('order.items')]);
  });

  it('holds the same table name of two connections as two tables', async () => {
    serveCatalog({ connections: [WAREHOUSE, twin] });
    renderWizard();
    await openWarehouse();
    fireEvent.click(treeRow('Replica'));
    fireEvent.click(await screen.findByLabelText('Select orders, Replica, sales / public'));
    fireEvent.click(treeRow('Warehouse'));
    fireEvent.click(await screen.findByLabelText('Select orders, Warehouse, sales / public'));

    expect(selectedCount()).toBe('2 tables');
    expect(within(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByRole('list', { name: 'Selected tables of Replica' })).getAllByRole('listitem')).toHaveLength(1);

  });

  it('stays through another page, a filter, and going on and back', async () => {
    const big: FakeConnection = { ...WAREHOUSE, databases: { sales: { public: many(60) } } };
    serveCatalog({ connections: [big] });
    renderWizard();
    fireEvent.click(await findTreeRow('Warehouse'));
    fireEvent.click(await screen.findByLabelText('Select table_0000, Warehouse, sales / public'));

    click('Next tables');
    await screen.findByLabelText('Select table_0050, Warehouse, sales / public');
    expect(screen.queryByLabelText('Select table_0000, Warehouse, sales / public')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Select table_0050, Warehouse, sales / public'));
    expect(selectedCount()).toBe('2 tables');

    type('Filter', 'nothing matches this');
    expect(await screen.findByText('No connection matches the filter.')).toBeInTheDocument();
    expect(selectedCount()).toBe('2 tables');
    type('Filter', '');

    click('Next: name and context');
    click('Back to tables');
    expect(selectedCount()).toBe('2 tables');
  });

  it('removes one table, and all tables of one connection', async () => {
    await atTables([ref('orders'), ref('customers'), ref('orders', { connectionId: 'wh2' })], [WAREHOUSE, twin]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove customers, sales / public' }));
    expect(selectedCount()).toBe('2 tables');
    fireEvent.click(screen.getByRole('button', { name: 'Remove all tables of Warehouse' }));
    expect(selectedCount()).toBe('1 table');
    expect(screen.queryByRole('list', { name: 'Selected tables of Warehouse' })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Selected tables of Replica' })).toBeInTheDocument();
  });

  it('empties the selection with Clear and brings it back with Undo', async () => {
    await atTables([ref('orders'), ref('customers')], [WAREHOUSE]);
    click('Clear');
    expect(selectedCount()).toBe('0 tables');
    expect(screen.getByText('The selection is empty.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next: name and context' })).toBeDisabled();
    click('Undo');
    expect(selectedCount()).toBe('2 tables');
    expect(screen.queryByText('The selection is empty.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next: name and context' })).toBeEnabled();
  });

  it('shows five tables of a connection, then fifty more at a time', async () => {
    await atTables(many(60).map((t) => ref(t)), [WAREHOUSE]);
    const rows = () => within(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).getAllByRole('listitem');
    expect(rows()).toHaveLength(5);
    click('Show 50 more of 55');
    expect(rows()).toHaveLength(55);
    click('Show 5 more');
    expect(rows()).toHaveLength(60);
    expect(screen.queryByRole('button', { name: /show \d+ more/i })).not.toBeInTheDocument();
  });
});

describe('limits', () => {
  it('adds nothing past 2,000 tables, says so, and Select all of more is not offered', async () => {
    await atTables(many(2000).map((t) => ref(t, { schema: 'x' })), [WAREHOUSE]);
    expect(screen.getByText('This is the most tables a model takes: 2,000.')).toBeInTheDocument();
    fireEvent.click(treeRow('Warehouse'));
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
    expect(screen.getByText('This is the most connections a model takes: 20.')).toBeInTheDocument();
    fireEvent.click(treeRow('Conn 20'));
    fireEvent.click(await screen.findByLabelText('Select t, Conn 20, sales / public'));
    expect(screen.getByText('A model takes tables from at most 20 connections, so nothing was added.')).toBeInTheDocument();
    expect(selectedCount()).toBe('20 tables');
  });
});

describe('Select all', () => {
  const big: FakeConnection = { ...WAREHOUSE, databases: { sales: { public: many(120) } } };

  it('asks the catalog for every match, not only the page shown', async () => {
    const log = serveCatalog({ connections: [big] });
    renderWizard();
    fireEvent.click(await findTreeRow('Warehouse'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 120 matches' }));
    expect(await screen.findByText('120 matching tables are selected.')).toBeInTheDocument();
    expect(selectedCount()).toBe('120 tables');
    expect(log.resolve).toEqual([{ filter: { connectionIds: ['wh'], database: 'sales' } }]);
    click('Next tables');
    expect(await screen.findByLabelText('Select table_0050, Warehouse, sales / public')).toBeChecked();
  });

  it('says which connections could not be read when the answer is partial', async () => {
    serveCatalog({ connections: [WAREHOUSE, twin] });
    server.use(
      http.post('*/api/catalog/tables/resolve', () =>
        ok({ items: [{ connectionId: 'wh', database: 'sales', schema: 'public', table: 'orders', type: 'table' }], total: 1, partial: [{ connectionId: 'wh2', reason: 'timeout' }] }),
      ),
    );
    renderWizard();
    await openWarehouse();
    fireEvent.click(await screen.findByRole('button', { name: /^Select all \d+ matches$/ }));
    // Fails today: useTablePicker.ts says "1 matching tables are selected" for one match of a partial answer
    expect(await screen.findByText('1 matching table is selected, but not every table could be read: Replica.')).toBeInTheDocument();
    expect(selectedCount()).toBe('1 table');
  });

  it('adds nothing when more than 2,000 tables match on the server', async () => {
    serveCatalog();
    server.use(http.post('*/api/catalog/tables/resolve', () => fail(422, 'SELECTION_TOO_LARGE', { max: 2000 })));
    renderWizard();
    await openWarehouse();
    fireEvent.click(screen.getByRole('button', { name: /^Select all \d+ matches$/ }));
    expect(await screen.findByText('More than 2,000 tables match. Narrow the search.')).toBeInTheDocument();
    expect(selectedCount()).toBe('0 tables');
  });

  it('is not offered when more than 2,000 tables match', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(2001) } } }] });
    renderWizard();
    fireEvent.click(await findTreeRow('Warehouse'));
    expect(await screen.findByText('A model takes at most 2,000 tables. Narrow the search to select every match at once.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /select all/i })).not.toBeInTheDocument();
  });

  it('is disabled while the typed search has not reached the list', async () => {
    serveCatalog();
    renderWizard();
    await openWarehouse();
    const all = screen.getByRole('button', { name: /^Select all \d+ matches$/ });
    expect(all).toBeEnabled();
    type('Search tables', 'ord');
    expect(all).toBeDisabled();
    expect(await screen.findByRole('button', { name: 'Select all 2 matches' })).toBeEnabled();
  });

  it('includes the two connections of a search over all of them', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard();
    await screen.findByRole('tree');
    fireEvent.click(screen.getByLabelText('Search all connections'));
    type('Search tables', 'orders');
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 2 matches' }));
    await screen.findByText('2 matching tables are selected.');
    expect(screen.getByRole('list', { name: 'Selected tables of Warehouse' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Selected tables of Lake' })).toBeInTheDocument();
  });
});
