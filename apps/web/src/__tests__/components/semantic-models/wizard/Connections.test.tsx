/** Connections of the "Choose tables" step (#641): a new connection, untested ones, data imports, and the run estimate. */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  ALL_PERMISSIONS, LAKE, WAREHOUSE, card, click, closeReview, fail, findCard, ok, openWarehouse, ref, renderWizard,
  retryOf, review, selectedCount, serveCatalog, tableBox, type FakeConnection,
} from './fixtures';

// The 500 ms pause after typing is covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

const without = (permission: string) => ALL_PERMISSIONS.filter((p) => p !== permission);

describe('New connection', () => {
  it('is not offered without connections:write', async () => {
    serveCatalog();
    renderWizard({ permissions: without('connections:write') });
    await findCard('Warehouse');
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
    await findCard('Warehouse');
    click('New connection');
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Connection Name/), { target: { value: 'Fresh' } });
    fireEvent.change(within(dialog).getByLabelText(/^Host/), { target: { value: 'db.example.test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    return log;
  }

  const tables = () => screen.findByLabelText('Select t, Fresh, db / public');

  it('tests it and opens its tables when the test passes', async () => {
    const log = await create(true);
    await tables();
    expect(log.tests).toEqual(['new']);
    click('All sources, from Fresh');
    expect(screen.queryByText(/Not tested|test failed/)).not.toBeInTheDocument();
  });

  it('says on its card that the test failed, and stays with the sources', async () => {
    const log = await create(false);
    expect(await screen.findByText('The last test failed: password refused')).toBeInTheDocument();
    expect(card('Fresh')).toBeInTheDocument();
    expect(log.tests).toEqual(['new']);
    expect(log.tree).toEqual([]);
  });

  it('opens it untested without connections:test', async () => {
    const log = await create(true, without('connections:test'));
    await tables();
    expect(log.tests).toEqual([]);
    click('All sources, from Fresh');
    expect(screen.getByText('Not tested. A run needs a tested connection.')).toBeInTheDocument();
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
    await review();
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
    const panel = await review();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Test it' }));
    expect(await screen.findByText('The test failed: password refused')).toBeInTheDocument();
    unmount();

    renderWizard({ permissions: without('connections:test'), state: retryOf([ref('orders')]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    await review();
    expect(await screen.findByText(WARNING)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test it' })).not.toBeInTheDocument();
  });

  it('labels a data import connection and does not ask to test it', async () => {
    const imported: FakeConnection = { ...LAKE, name: 'sales.csv', lastTestedAt: null };
    serveCatalog({ connections: [imported], imports: [{ id: 'import-1', connectionId: 'lake' }] });
    renderWizard({ state: retryOf([ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    await waitFor(() => expect(card('sales.csv')).toHaveAccessibleName(/sales\.csv, Data import, 1 selected/));
    expect(screen.queryByText(/Not tested/)).not.toBeInTheDocument();
    await review();
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
  });
});

describe('estimate', () => {
  const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;
  async function selected(tables: string[], options: { permissions?: string[]; columnsPerCall?: number; columns?: number } = {}) {
    const listed = tables.map((name) => ({ name, ...(options.columns === undefined ? {} : { columns: options.columns }) }));
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: listed } } }], columnsPerCall: options.columnsPerCall });
    renderWizard({ permissions: options.permissions });
    fireEvent.click(await findCard('Warehouse'));
    fireEvent.click(await screen.findByRole('button', { name: /^Select all \d+ matches$|^Select the match$/ }));
    await waitFor(() => expect(selectedCount()).not.toBe('0 tables'));
    await review();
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
    fireEvent.click(await findCard('Warehouse'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 2 matches' }));
    await waitFor(() => expect(selectedCount()).toBe('2 tables'));
    await review();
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
    await review();
    expect(fact('Columns to profile')).toBe('Not known');
    await closeReview();
    await openWarehouse();
    await review();
    await waitFor(() => expect(fact('Columns to profile')).toBe('about 100'));
  });

  it('warns that tables of two connections are joined in DuckDB', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard({ state: retryOf([ref('orders'), ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    await review();
    expect(screen.getByText('Tables from two connections.')).toBeInTheDocument();
    expect(fact('Connections used')).toBe('2');
  });

  it('keeps working when the system settings cannot be read', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: [{ name: 'a', columns: 100 }] } } }] });
    server.use(http.get('*/api/system-settings', () => fail(500)));
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    fireEvent.click(await screen.findByRole('button', { name: 'Select the match' }));
    await waitFor(() => expect(selectedCount()).toBe('1 table'));
    await review();
    await waitFor(() => expect(fact('Columns to profile')).toBe('about 100'));
    expect(screen.getByText(/the default setting/)).toBeInTheDocument();
  });
});
