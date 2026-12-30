/** Connections of the "Choose tables" step (#641): untested ones, data imports, and the run estimate. */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import {
  ALL_PERMISSIONS, LAKE, SEARCH, WAREHOUSE, click, closeReview, fail, findSchemaCard, ok, openWarehouse, ref, renderWizard,
  draftOf, review, selectedCount, serveCatalog, tableBox, type, findStep, type FakeConnection, type SeededDraft,
} from './fixtures';

// The 500 ms pause after typing is covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

const without = (permission: string) => ALL_PERMISSIONS.filter((p) => p !== permission);
const ready = () => screen.findByRole('searchbox', { name: SEARCH });
/** Takes `public` whole from the browse list. */
async function addPublic() {
  fireEvent.click(within(await findSchemaCard('public')).getByRole('button', { name: 'Add the whole schema' }));
  await waitFor(() => expect(selectedCount()).not.toBe('0 tables'));
}

describe('untested connections', () => {
  const untested: FakeConnection = { ...WAREHOUSE, lastTestedAt: null };
  const WARNING = 'A run needs a tested connection.';

  it('warns in the selection and tests from there', async () => {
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
    const { unmount } = renderWizard({ draft: draftOf([ref('orders')]) });
    await ready();
    const panel = await review();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Test it' }));
    expect(await screen.findByText('The test failed: password refused')).toBeInTheDocument();
    unmount();

    renderWizard({ permissions: without('connections:test'), draft: draftOf([ref('orders')]) });
    await ready();
    await review();
    expect(await screen.findByText(WARNING)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test it' })).not.toBeInTheDocument();
  });

  it('labels a data import connection and does not ask to test it', async () => {
    const imported: FakeConnection = { ...LAKE, name: 'sales.csv', lastTestedAt: null };
    serveCatalog({ connections: [imported], imports: [{ id: 'import-1', connectionId: 'lake' }] });
    renderWizard({ draft: draftOf([ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })]) });
    await ready();
    click('Back');
    await findStep('Connections');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /^sales\.csv\s*Data import/ })).toBeChecked());
    expect(screen.queryByText(/Not tested|test/i)).not.toBeInTheDocument();
    click('Next: tables');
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
    await addPublic();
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
    await addPublic();
    expect(selectedCount()).toBe('2 tables');
    await review();
    await waitFor(() => expect(fact('Columns to profile')).toBe('more than 80'));
    expect(fact('Estimated time')).toBe('more than 1 to 3 minutes');
    expect(screen.getByText(/the columns of 1 of the tables, so they are not in the estimate/)).toBeInTheDocument();
  });

  it('counts in hours when the run is long', async () => {
    await selected(['a', 'b'], { columns: 3000 });
    expect(fact('Estimated time')).toBe('2 to 3 hours');
  });

  it('learns the column counts of a retried or resumed draft, reading each schema once', async () => {
    const log = serveCatalog();
    renderWizard({ draft: draftOf([ref('orders'), ref('customers')]) });
    await ready();
    await review();
    await waitFor(() => expect(fact('Columns to profile')).toBe('about 100'));
    expect(log.resolve).toHaveLength(1);
  });

  it('keeps "Not known" when they cannot be read, and learns them when the tables are listed', async () => {
    serveCatalog();
    server.use(http.post('*/api/catalog/tables/resolve', () => fail(503, 'CATALOG_UNAVAILABLE')));
    renderWizard({ draft: draftOf([ref('orders'), ref('customers')]) });
    await ready();
    await review();
    expect(fact('Columns to profile')).toBe('Not known');
    await closeReview();
    await openWarehouse();
    await review();
    await waitFor(() => expect(fact('Columns to profile')).toBe('about 100'));
  });

  it('warns that tables of two connections are joined in DuckDB', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard({ draft: draftOf([ref('orders'), ref('orders', { connectionId: 'lake', database: 'raw', schema: '_root' })]) });
    await ready();
    await review();
    expect(screen.getByText('Tables from two connections.')).toBeInTheDocument();
    expect(fact('Connections used')).toBe('2');
  });

  it('keeps working when the system settings cannot be read', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: [{ name: 'a', columns: 100 }] } } }] });
    server.use(http.get('*/api/system-settings', () => fail(500)));
    renderWizard();
    await addPublic();
    expect(selectedCount()).toBe('1 table');
    await review();
    await waitFor(() => expect(fact('Columns to profile')).toBe('about 100'));
    expect(screen.getByText(/the default setting/)).toBeInTheDocument();
  });
});

describe('the step "Connections"', () => {
  async function atConnections(connections: FakeConnection[], draft: SeededDraft = {}, permissions?: string[]) {
    const log = serveCatalog({ connections });
    renderWizard({ draft: { step: 'connections', connectionIds: [], ...draft }, permissions });
    await findStep('Connections');
    return log;
  }
  const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^${name}`) });
  const next = () => screen.getByRole('button', { name: 'Next: tables' });

  it('takes the ticked connections into the draft, and needs one to go on', async () => {
    const log = await atConnections([WAREHOUSE, LAKE]);
    await screen.findByRole('list', { name: 'Connections' });
    expect(next()).toBeDisabled();
    fireEvent.click(box('Lake'));
    await waitFor(() => expect(log.saved.at(-1)).toEqual({ connectionIds: ['lake'], selection: [] }), { timeout: 4000 });
    fireEvent.click(next());
    await findStep('Tables');
    // Only the ticked one is offered
    expect(within(screen.getByRole('group', { name: 'Where to search' })).getByRole('button', { name: /^Connection/ })).toHaveTextContent('Lake');
  });

  it('cannot choose a source without discovery, and says why', async () => {
    const log = await atConnections([{ ...WAREHOUSE, id: 'erp', name: 'ERP', dbType: 'mysql', discovery: false }, WAREHOUSE]);
    await screen.findByRole('list', { name: 'Connections' });
    expect(box('ERP')).toBeDisabled();
    expect(screen.getByText('Knecta cannot list its tables yet.')).toBeInTheDocument();
    expect(log.tree).toEqual([]);
  });

  it('asks before a connection takes its chosen tables with it', async () => {
    const log = await atConnections([WAREHOUSE], draftOf([ref('orders'), ref('customers')], { step: 'connections', connectionIds: ['wh'] }));
    await screen.findByRole('list', { name: 'Connections' });
    fireEvent.click(box('Warehouse'));
    const dialog = await screen.findByRole('dialog', { name: 'Take out Warehouse?' });
    expect(dialog).toHaveTextContent('Its 2 chosen tables leave the model too.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(box('Warehouse')).toBeChecked();
    fireEvent.click(box('Warehouse'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Take out' }));
    await waitFor(() => expect(box('Warehouse')).not.toBeChecked());
    await waitFor(() => expect(log.saved.at(-1)).toEqual({ connectionIds: [], selection: [] }), { timeout: 4000 });
    expect(next()).toBeDisabled();
  });

  it('says that a chosen connection is not available, and goes on once it is unticked', async () => {
    await atConnections([WAREHOUSE], { connectionIds: ['wh', 'gone'] });
    expect(await screen.findByText('Untick it to go on.')).toBeInTheDocument();
    expect(next()).toBeDisabled();
    fireEvent.click(box('Connection not available'));
    await waitFor(() => expect(next()).toBeEnabled());
  });

  it('takes at most 20 connections', async () => {
    const connections = Array.from({ length: 21 }, (_, i): FakeConnection => ({ id: `c${i}`, name: `Conn ${String(i).padStart(2, '0')}`, databaseName: 'sales', databases: {} }));
    await atConnections(connections, { connectionIds: connections.slice(0, 20).map((c) => c.id) });
    expect(await screen.findByText('This is the most connections a model takes: 20.')).toBeInTheDocument();
    expect(box('Conn 20')).toBeDisabled();
    expect(box('Conn 00')).toBeEnabled();
    // From ten on there is a search
    type('Search connections', 'conn 20');
    expect(within(screen.getByRole('list', { name: 'Connections' })).getAllByRole('listitem')).toHaveLength(1);
  });

  it('offers to add one, or names who can', async () => {
    await atConnections([]);
    expect(await screen.findByText('There are no connections yet')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'New connection' })).toHaveLength(1);
  });

  it('names who can when the API does not let this person add one, although the role may (#1382)', async () => {
    server.use(http.get('*/api/connections', () => HttpResponse.json({ data: { items: [], canCreate: false } })));
    await atConnections([]);
    expect(await screen.findByText('Ask an administrator to add one.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New connection' })).not.toBeInTheDocument();
  });

  it('names who can without connections:write', async () => {
    await atConnections([], {}, without('connections:write'));
    expect(await screen.findByText('Ask an administrator to add one.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New connection' })).not.toBeInTheDocument();
  });
});
