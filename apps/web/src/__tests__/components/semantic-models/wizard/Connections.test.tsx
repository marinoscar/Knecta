/** Connections of the "Choose tables" step (#641): chips and filter, a new connection, data imports, and the run estimate. */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  ALL_PERMISSIONS, LAKE, WAREHOUSE, click, fail, findTreeRow, ok, openWarehouse, ref, renderWizard,
  retryOf, selectedCount, serveCatalog, tableBox, treeRow, type, type FakeConnection,
} from './fixtures';

// The 500 ms pause after typing is covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

const without = (permission: string) => ALL_PERMISSIONS.filter((p) => p !== permission);
const names = () => screen.queryAllByRole('treeitem').map((r) => r.getAttribute('aria-label')!.split(',')[0]);
const chip = (label: RegExp) => screen.getByRole('button', { name: label });

describe('chips and filter', () => {
  it('shows warehouses, files, or only the connections with chosen tables', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard();
    await findTreeRow('Warehouse');
    expect(chip(/^All 2$/)).toHaveAttribute('aria-pressed', 'true');
    expect(chip(/^With selected 0$/)).toBeInTheDocument();

    fireEvent.click(chip(/^Files 1$/));
    expect(names()).toEqual(['Lake']);
    fireEvent.click(chip(/^Warehouses 1$/));
    expect(names()).toEqual(['Warehouse']);
    fireEvent.click(chip(/^With selected 0$/));
    expect(screen.getByText('No table is selected yet.')).toBeInTheDocument();

    fireEvent.click(chip(/^All 2$/));
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    fireEvent.click(chip(/^With selected 1$/));
    expect(names().filter((n) => n === 'Lake')).toEqual([]);
    expect(treeRow('Warehouse')).toBeInTheDocument();
  });

  it('filters by name or type as it is typed', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard();
    await findTreeRow('Warehouse');
    type('Filter', 'lak');
    expect(names()).toEqual(['Lake']);
    type('Filter', 'postgres');
    expect(names()).toEqual(['Warehouse']);
  });

  it('says there are no connections, and who can add one', async () => {
    serveCatalog({ connections: [] });
    const { unmount } = renderWizard();
    expect(await screen.findByText('There are no connections yet. Add one to choose its tables.')).toBeInTheDocument();
    unmount();
    renderWizard({ permissions: without('connections:write') });
    expect(await screen.findByText('There are no connections yet. Ask an administrator to add one.')).toBeInTheDocument();
  });
});

describe('New connection', () => {
  it('is not offered without connections:write', async () => {
    serveCatalog();
    renderWizard({ permissions: without('connections:write') });
    await findTreeRow('Warehouse');
    expect(screen.queryByRole('button', { name: 'New connection' })).not.toBeInTheDocument();
  });

  /** Creates "Fresh" in the dialog. The test answers `success`. */
  async function create(success: boolean, permissions?: string[]) {
    const connections: FakeConnection[] = [WAREHOUSE];
    const log = serveCatalog({ connections });
    server.use(
      http.post('*/api/connections', () => {
        connections.push({ id: 'new', name: 'Fresh', databaseName: 'db', lastTestedAt: null, databases: { db: { public: ['t'] } } });
        return ok({ id: 'new', name: 'Fresh' }, 201);
      }),
      http.post('*/api/connections/:id/test', ({ params }) => {
        log.tests.push(String(params.id));
        return ok({ success, message: success ? 'Connection successful' : 'password refused', latencyMs: 1 });
      }),
    );
    renderWizard({ permissions });
    await findTreeRow('Warehouse');
    // A filter that would hide the new connection is cleared when it is added
    fireEvent.click(chip(/^Files 0$/));
    click('New connection');
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Connection Name/), { target: { value: 'Fresh' } });
    fireEvent.change(within(dialog).getByLabelText(/^Host/), { target: { value: 'db.example.test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await findTreeRow('Fresh');
    return log;
  }

  it('tests it and opens it when the test passes', async () => {
    const log = await create(true);
    await waitFor(() => expect(treeRow('Fresh')).toHaveAttribute('aria-expanded', 'true'));
    expect(log.tests).toEqual(['new']);
    expect(treeRow('Fresh')).not.toHaveAccessibleName(/not tested|failed/);
    expect(chip(/^All 2$/)).toHaveAttribute('aria-pressed', 'true');
  });

  it('says the test failed and leaves it closed', async () => {
    const log = await create(false);
    await waitFor(() => expect(treeRow('Fresh')).toHaveAccessibleName(/the last test failed/));
    expect(log.tests).toEqual(['new']);
    expect(treeRow('Fresh')).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens it untested without connections:test', async () => {
    const log = await create(true, without('connections:test'));
    await waitFor(() => expect(treeRow('Fresh')).toHaveAttribute('aria-expanded', 'true'));
    expect(log.tests).toEqual([]);
    expect(treeRow('Fresh')).toHaveAccessibleName(/not tested yet/);
  });
});

describe('untested connections', () => {
  const untested: FakeConnection = { ...WAREHOUSE, lastTestedAt: null };
  const WARNING = 'A run needs a tested connection.';

  it('warns in "Selected" and tests from there', async () => {
    const log = serveCatalog({ connections: [untested] });
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    click('Test it');
    await waitFor(() => expect(screen.queryByText(WARNING)).not.toBeInTheDocument());
    expect(log.tests).toEqual(['wh']);
  });

  it('shows why a test failed, and offers none without connections:test', async () => {
    serveCatalog({ connections: [untested] });
    server.use(http.post('*/api/connections/:id/test', () => ok({ success: false, message: 'password refused', latencyMs: 1 })));
    const { unmount } = renderWizard({ state: retryOf([ref('orders')]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Test it' }));
    expect(await screen.findByText('The test failed: password refused')).toBeInTheDocument();
    unmount();

    renderWizard({ permissions: without('connections:test'), state: retryOf([ref('orders')]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    expect(await screen.findByText(WARNING)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test it' })).not.toBeInTheDocument();
  });

  it('labels a data import connection and does not ask to test it', async () => {
    const imported: FakeConnection = { ...LAKE, name: 'sales.csv', lastTestedAt: null };
    serveCatalog({ connections: [imported], imports: [{ id: 'import-1', connectionId: 'lake' }] });
    renderWizard({ state: retryOf([ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    await waitFor(() => expect(treeRow('sales.csv')).toHaveAccessibleName(/sales\.csv, Data import · /));
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    expect(treeRow('sales.csv')).not.toHaveAccessibleName(/not tested/);
  });
});

describe('estimate', () => {
  const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;
  async function selected(tables: string[], options: { permissions?: string[]; columnsPerCall?: number; columns?: number } = {}) {
    const listed = tables.map((name) => ({ name, ...(options.columns === undefined ? {} : { columns: options.columns }) }));
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: listed } } }], columnsPerCall: options.columnsPerCall });
    renderWizard({ permissions: options.permissions });
    fireEvent.click(await findTreeRow('Warehouse'));
    fireEvent.click(await screen.findByRole('button', { name: /^Select all \d+ matches$|^Select the match$/ }));
    await waitFor(() => expect(selectedCount()).not.toBe('0 tables'));
  }

  it('uses the columns per call of the system settings', async () => {
    await selected(['a', 'b'], { columns: 100, columnsPerCall: 20 });
    expect(fact('Connections used')).toBe('1');
    expect(fact('Columns to profile')).toBe('about 200');
    await waitFor(() => expect(fact('Estimated time')).toBe('8 to 12 minutes'));
    expect(screen.getByText('A rough guide: 20 columns per AI call, about a minute each.')).toBeInTheDocument();
  });

  it('uses the default, and says so, without system_settings:read', async () => {
    await selected(['a', 'b'], { columns: 100, columnsPerCall: 20, permissions: without('system_settings:read') });
    expect(fact('Estimated time')).toBe('4 to 6 minutes');
    expect(screen.getByText('A rough guide: 40 columns per AI call (the default setting; yours may differ), about a minute each.')).toBeInTheDocument();
  });

  it('is not known when the source reports no columns', async () => {
    await selected(['a', 'b']);
    expect(fact('Columns to profile')).toBe('Not known');
    expect(fact('Estimated time')).toBe('Not known');
    expect(screen.getByText(/The source does not report the columns of these tables\./)).toBeInTheDocument();
  });

  it('says "more than" when only some columns are known', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: [{ name: 'a', columns: 80 }, 'b'] } } }] });
    renderWizard();
    fireEvent.click(await findTreeRow('Warehouse'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 2 matches' }));
    await waitFor(() => expect(fact('Columns to profile')).toBe('more than 80'));
    expect(fact('Estimated time')).toBe('more than 1 to 3 minutes');
    expect(screen.getByText(/the columns of 1 of the tables, so they are not in the estimate/)).toBeInTheDocument();
  });

  it('counts in hours when the run is long', async () => {
    await selected(['a', 'b'], { columns: 3000 });
    expect(fact('Estimated time')).toBe('2 to 3 hours');
  });

  it('learns the column counts of a retried run when its tables are listed', async () => {
    serveCatalog();
    renderWizard({ state: retryOf([ref('orders'), ref('customers')]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    expect(fact('Columns to profile')).toBe('Not known');
    await openWarehouse();
    await waitFor(() => expect(fact('Columns to profile')).toBe('about 100'));
  });

  it('warns that tables of two connections are joined in DuckDB', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard({ state: retryOf([ref('orders'), ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    expect(screen.getByText('Tables from two connections.')).toBeInTheDocument();
    expect(fact('Connections used')).toBe('2');
  });

  it('keeps working when the system settings cannot be read', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: [{ name: 'a', columns: 100 }] } } }] });
    server.use(http.get('*/api/system-settings', () => fail(500)));
    renderWizard();
    fireEvent.click(await findTreeRow('Warehouse'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select the match' }));
    await waitFor(() => expect(fact('Columns to profile')).toBe('about 100'));
    expect(screen.getByText(/the default setting/)).toBeInTheDocument();
  });
});
