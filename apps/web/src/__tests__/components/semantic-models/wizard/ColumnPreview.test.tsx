/** The column preview drawer (#641), in the wizard and in the dataset editor's table picker. */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http } from 'msw';
import { server } from '../../../mocks/server';
import { render } from '../../../utils/test-utils';
import { TablePicker } from '../../../../components/semantic-models/authoring/dataset/TablePicker';
import { fail, ok, openWarehouse, renderWizard, serveCatalog, tableBox, last } from './fixtures';

const open = () => fireEvent.click(screen.getByRole('button', { name: 'Show the columns of orders' }));
const drawer = () => screen.findByRole('dialog', { name: 'orders' });

describe('in the wizard', () => {
  async function atOrders() {
    const log = serveCatalog();
    renderWizard();
    await openWarehouse();
    return log;
  }

  it('loads, then shows the columns, and selects and removes the table', async () => {
    const log = await atOrders();
    server.use(
      http.get('*/api/catalog/tables/columns', async () => {
        await delay(50);
        return undefined;
      }, { once: true }),
    );
    open();
    let panel = await drawer();
    expect(within(panel).queryByRole('list', { name: 'Columns' })).not.toBeInTheDocument();
    expect(within(panel).getByText('One row per order')).toBeInTheDocument();
    expect(within(panel).getByText('Warehouse · sales / public')).toBeInTheDocument();
    expect(await within(panel).findByText('2 columns')).toBeInTheDocument();
    expect(within(panel).getByText('Primary key')).toBeInTheDocument();
    expect(within(panel).getByText('Free text')).toBeInTheDocument();
    expect(Object.fromEntries(last(log.columns)!)).toEqual({ connectionId: 'wh', database: 'sales', schema: 'public', table: 'orders' });
    // Opening it selects nothing
    expect(tableBox('orders').checked).toBe(false);

    fireEvent.click(within(panel).getByRole('button', { name: 'Select this table' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'orders' })).not.toBeInTheDocument());
    expect(tableBox('orders').checked).toBe(true);

    open();
    panel = await drawer();
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove from the selection' }));
    await waitFor(() => expect(tableBox('orders').checked).toBe(false));
  });

  it('shows why the columns could not be read and tries again', async () => {
    await atOrders();
    server.use(http.get('*/api/catalog/tables/columns', () => fail(503, 'CATALOG_UNAVAILABLE', { reason: 'timeout' }), { once: true }));
    open();
    const panel = await drawer();
    const alert = await within(panel).findByRole('alert');
    expect(alert).toHaveTextContent('could not be read in time or at all');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await within(panel).findByText('2 columns')).toBeInTheDocument();
  });

  it('says when the source reports no columns', async () => {
    await atOrders();
    server.use(http.get('*/api/catalog/tables/columns', () => ok([])));
    open();
    expect(await screen.findByText('The source reports no columns for this table.')).toBeInTheDocument();
  });
});

describe('inside the dataset dialog', () => {
  it('closes only the drawer on Escape, then the dialog', async () => {
    server.use(
      http.get('*/api/semantic-models/m1/tables/available', () =>
        ok({ schemas: [{ name: 'public', inModel: true }], schema: 'public', items: [{ schema: 'public', table: 'orders', type: 'TABLE' }], total: 1 }),
      ),
      http.get('*/api/catalog/tables/columns', () => ok([])),
    );
    const onClose = vi.fn();
    render(<TablePicker modelId="m1" source={{ connectionId: 'wh', connectionName: 'Warehouse', databaseName: 'sales' }} onUse={vi.fn()} onBack={vi.fn()} onClose={onClose} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Show the columns of orders' }));
    expect(await drawer()).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'orders' })).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Add dataset from a table' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('chooses the previewed table', async () => {
    server.use(
      http.get('*/api/semantic-models/m1/tables/available', () =>
        ok({ schemas: [{ name: 'public', inModel: true }], schema: 'public', items: [{ schema: 'public', table: 'orders', type: 'VIEW' }], total: 1 }),
      ),
      http.get('*/api/catalog/tables/columns', () => ok([])),
    );
    render(<TablePicker modelId="m1" source={{ connectionId: 'wh', connectionName: 'Warehouse', databaseName: 'sales' }} onUse={vi.fn()} onBack={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show the columns of orders' }));
    fireEvent.click(within(await drawer()).getByRole('button', { name: 'Choose this table' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Use this table' })).toBeEnabled());
    expect(screen.getByRole('radio')).toBeChecked();
    expect(screen.getByText('View')).toBeInTheDocument();
  });
});
