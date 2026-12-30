/** "Or browse, one level at a time" of the step "Tables" (#1343): databases, their schemas, a schema to take whole or open, and data lakes. */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  LAKE, WAREHOUSE, SEARCH, click, fail, findLevelItem, findSchemaCard, last, many, ok, openSchema, renderWizard, selectedCount, serveCatalog, tableBox,
  type FakeConnection,
} from './fixtures';

// The pause after typing is the same as the search's, covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

const soon = { timeout: 3000 };
const ready = () => screen.findByRole('searchbox', { name: SEARCH });
const browse = () => within(screen.getByRole('region', { name: 'Browse' }));
const names = (noun: string) => within(browse().getByRole('list', { name: noun })).getAllByRole('button').map((b) => b.textContent);
const filter = (noun: string, value: string) => fireEvent.change(browse().getByRole('searchbox', { name: `Filter ${noun}` }), { target: { value } });
/** Chooses the connection to browse. */
async function chooseConnection(name: string) {
  fireEvent.mouseDown(browse().getByRole('combobox', { name: /Connection to browse/ }));
  fireEvent.click(await screen.findByRole('option', { name }));
}

const BRANCHES: FakeConnection = {
  id: 'branches',
  name: 'Branches',
  databaseName: 'norte',
  listing: { status: 'complete' },
  databases: Object.fromEntries(['centro', 'este', 'norte', 'oeste'].map((d) => [d, { public: ['stock', 'visits'] }])),
};

async function start(connections: FakeConnection[] = [WAREHOUSE]) {
  const log = serveCatalog({ connections });
  renderWizard();
  await ready();
  return log;
}

describe('the databases and schemas', () => {
  it('shows the schemas of the only database at once, with their table counts', async () => {
    const log = await start();
    expect(await findLevelItem('schemas', 'public')).toHaveAttribute('aria-pressed', 'false');
    expect(await findLevelItem('databases', 'sales')).toHaveAttribute('aria-pressed', 'true');
    expect(browse().getByRole('heading', { name: 'Schemas in sales · 2' })).toBeInTheDocument();
    expect(browse().getByLabelText('3 tables')).toBeInTheDocument();
    expect(browse().getByLabelText('1 table')).toBeInTheDocument();
    expect(browse().queryByRole('combobox')).not.toBeInTheDocument();
    // One request for each level, the first page
    expect(log.tree.map((t) => [t.database, t.page])).toEqual([[null, 1], ['sales', 1]]);
    // No table is listed before a schema is opened
    expect(log.tables).toEqual([]);
  });

  it('starts in the saved database of several, marks it, and browses another', async () => {
    await start([BRANCHES]);
    expect(await findLevelItem('databases', 'norte')).toHaveAttribute('aria-pressed', 'true');
    expect(names('databases')).toEqual(['centro', 'este', 'nortesaved', 'oeste']);
    expect(browse().getByRole('heading', { name: 'Databases · 4' })).toBeInTheDocument();
    fireEvent.click(await findLevelItem('databases', 'oeste'));
    expect(await browse().findByRole('heading', { name: 'Schemas in oeste · 1' })).toBeInTheDocument();
    await openSchema('public');
    fireEvent.click(await screen.findByLabelText('Select stock, Branches, oeste / public'));
    const card = screen.getByRole('region', { name: 'schema public' });
    expect(within(card).getByText('1 selected')).toBeInTheDocument();
    expect(selectedCount()).toBe('1 table');
  });

  it('asks which database when none is saved and there are several', async () => {
    await start([{ ...BRANCHES, databaseName: undefined, listing: undefined }]);
    await findLevelItem('databases', 'norte');
    expect(browse().getByText('Choose a database to see its schemas.')).toBeInTheDocument();
  });

  it('browses one connection at a time, and reads another only when it is chosen', async () => {
    const log = await start([WAREHOUSE, BRANCHES]);
    await findLevelItem('schemas', 'public');
    expect(log.tree.every((t) => t.id === 'wh')).toBe(true);
    await chooseConnection('Branches');
    expect(await findLevelItem('databases', 'norte')).toHaveAttribute('aria-pressed', 'true');
    expect(last(log.tree)!.id).toBe('branches');
  });

  it('keeps the place that was browsed through the next step', async () => {
    await start([BRANCHES]);
    fireEvent.click(await findLevelItem('databases', 'este'));
    await findSchemaCard('public');
    fireEvent.click(within(screen.getByRole('region', { name: 'schema public' })).getByRole('button', { name: 'Add the whole schema' }));
    await waitFor(() => expect(selectedCount()).toBe('2 tables'));
    click('Next: generate');
    click('Back');
    expect(await findLevelItem('databases', 'este')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'schema public' })).toBeInTheDocument();
  });

  it('pages and filters the databases on the server, and finds the saved one on a later page', async () => {
    const big: FakeConnection = { ...BRANCHES, databaseName: 'db_0055', databases: Object.fromEntries(many(60, 'db_').map((d) => [d, { public: ['stock'] }])) };
    const log = await start([big]);
    await findLevelItem('databases', 'db_0000');
    expect(names('databases')).toHaveLength(50);
    expect(browse().getByText('Showing 50 of 60. Type to find another.')).toBeInTheDocument();
    expect(browse().getByText('Page 1 of 2')).toBeInTheDocument();
    expect(await browse().findByRole('heading', { name: 'Schemas in db_0055 · 1' })).toBeInTheDocument();
    expect(browse().getByRole('button', { name: 'Previous databases' })).toBeDisabled();
    click('Next databases');
    await findLevelItem('databases', 'db_0055');
    expect(names('databases')).toHaveLength(10);
    expect(browse().getByRole('button', { name: 'Next databases' })).toBeDisabled();

    filter('databases', 'db_000');
    await waitFor(() => expect(names('databases')).toHaveLength(10), soon);
    expect(last(log.tree)).toMatchObject({ database: null, q: 'db_000', page: 1 });
    expect(browse().getByText('Showing all 10 with this name.')).toBeInTheDocument();
    // A filtered level has no total in its title
    expect(browse().getByRole('heading', { name: 'Databases' })).toBeInTheDocument();
    filter('databases', 'zzz');
    expect(await browse().findByText('No databases have this in their name.', {}, soon)).toBeInTheDocument();
  });

  it('pages and filters the schemas of a database on the server', async () => {
    const schemas = Object.fromEntries(many(70, 's_').map((s) => [s, ['t']]));
    const log = await start([{ ...WAREHOUSE, databases: { sales: schemas } }]);
    await findLevelItem('schemas', 's_0000');
    expect(names('schemas')).toHaveLength(50);
    click('Next schemas');
    await findLevelItem('schemas', 's_0069');
    expect(browse().getByText('Page 2 of 2')).toBeInTheDocument();
    expect(last(log.tree)).toMatchObject({ database: 'sales', page: 2 });
    filter('schemas', 's_0007');
    await waitFor(() => expect(names('schemas')).toHaveLength(1), soon);
    expect(last(log.tree)).toMatchObject({ database: 'sales', q: 's_0007', page: 1 });
    expect(browse().getByText('Showing the only one with this name.')).toBeInTheDocument();
  });

  it('works with the keyboard', async () => {
    await start();
    const user = userEvent.setup();
    const schema = await findLevelItem('schemas', 'public');
    schema.focus();
    await user.keyboard('{Enter}');
    expect(schema).toHaveAttribute('aria-pressed', 'true');
    const card = await screen.findByRole('region', { name: 'schema public' });
    within(card).getByRole('button', { name: 'Open the 3 tables' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('region', { name: 'Results' })).toHaveFocus();
    (await screen.findByLabelText('Select orders, Warehouse, sales / public')).focus();
    await user.keyboard(' ');
    expect(tableBox('orders')).toBeChecked();
    expect(selectedCount()).toBe('1 table');
  });

  it('says that there is nothing to choose in an empty schema', async () => {
    await start([{ ...WAREHOUSE, databases: { sales: { empty: [] } } }]);
    const card = await findSchemaCard('empty');
    expect(within(card).getByText('There is nothing to choose in this schema.')).toBeInTheDocument();
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
  });

  it('opens and takes a schema whose tables could not be counted', async () => {
    await start([{ ...WAREHOUSE, uncounted: { public: 'no_warehouse' } }]);
    const card = await findSchemaCard('public');
    expect(within(card).getByText(/Its tables were not counted: its SQL warehouse is not running/)).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Add the whole schema' })).toBeEnabled();
    fireEvent.click(within(card).getByRole('button', { name: 'Open its tables' }));
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeInTheDocument();
  });
});

describe('when a level cannot be read', () => {
  it('says why, and tries again', async () => {
    serveCatalog();
    server.use(http.get('*/api/catalog/connections/wh/tree', () => fail(503, 'CATALOG_UNAVAILABLE', { reason: 'permission_denied' }), { once: true }));
    renderWizard();
    await ready();
    const alert = await browse().findByRole('alert');
    expect(alert).toHaveTextContent("The connection's user may not read this.");
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await findLevelItem('databases', 'sales')).toBeInTheDocument();
  });

  it('says when no database is visible', async () => {
    await start([{ ...LAKE, databases: {} }]);
    expect(await browse().findByText("No buckets are visible. The connection's user needs access.")).toBeInTheDocument();
  });

  const only = (reason: string): FakeConnection => ({ ...WAREHOUSE, listing: { status: 'saved_only', reason } });

  it('says why only the saved database is there, and lists again past the memory', async () => {
    const log = await start([only('permission_denied')]);
    expect(await browse().findByText('Only the saved database is listed: its login may not list the others.')).toBeInTheDocument();
    expect(await findLevelItem('databases', 'sales')).toHaveAttribute('aria-pressed', 'true');
    expect(browse().getByRole('heading', { name: 'Databases · 1' })).toBeInTheDocument();
    click('Try again');
    await waitFor(() => expect(log.tree.filter((t) => t.refresh && t.database === null)).toHaveLength(1));
    expect(await findLevelItem('schemas', 'public')).toBeInTheDocument();
  });

  it('says that the others need a running warehouse', async () => {
    await start([only('no_warehouse')]);
    expect(
      await browse().findByText('Only the saved database is listed: the SQL warehouse is not running or did not answer, so start it or wait a few minutes, then try again.'),
    ).toBeInTheDocument();
  });

  it('says nothing when Knecta reads only one on this type', async () => {
    await start([only('not_supported')]);
    await findLevelItem('schemas', 'public');
    expect(browse().queryByText(/Only the saved/)).not.toBeInTheDocument();
  });

  it('never shows the databases of a connection that was left before they came', async () => {
    serveCatalog({ connections: [BRANCHES, WAREHOUSE] });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let answered = false;
    server.use(
      http.get('*/api/catalog/connections/branches/tree', async () => {
        await held;
        answered = true;
        return ok({ items: [{ name: 'late' }], total: 1, page: 1, pageSize: 50, totalPages: 1 });
      }),
    );
    renderWizard();
    await ready();
    expect(browse().getByText('Reading the databases...')).toBeInTheDocument();
    await chooseConnection('Warehouse');
    await findLevelItem('schemas', 'public');
    release();
    await waitFor(() => expect(answered).toBe(true));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(names('databases')).toEqual(['sales']);
  });
});

describe('no connection', () => {
  it('leads back to "Connections" when none is chosen', async () => {
    serveCatalog({ connections: [] });
    renderWizard();
    expect(await screen.findByText('No connection is chosen')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox', { name: SEARCH })).not.toBeInTheDocument();
    click('Choose connections');
    expect(await screen.findByText('There are no connections yet')).toBeInTheDocument();
  });
});

describe('a data lake', () => {
  it('calls its levels buckets and folders, and takes a folder whole', async () => {
    const log = await start([LAKE]);
    expect(browse().getByRole('heading', { name: 'Buckets · 2' })).toBeInTheDocument();
    fireEvent.click(await findLevelItem('buckets', 'curated'));
    const card = await findSchemaCard('exports', 'folder');
    expect(card).toHaveTextContent('exports · 1 file');
    fireEvent.click(within(card).getByRole('button', { name: 'Add the whole folder' }));
    await waitFor(() => expect(selectedCount()).toBe('1 table'));
    expect(last(log.resolve)).toEqual({ filter: { connectionIds: ['lake'], database: 'curated', schema: 'exports' } });
    expect(within(card).getByRole('button', { name: 'Open the file' })).toBeInTheDocument();
  });

  it('shows the folders alone for its only bucket, the top one included', async () => {
    await start([{ ...LAKE, databases: { raw: { _root: ['orders'] } } }]);
    expect(await findSchemaCard('Top folder', 'folder')).toHaveTextContent('Top folder · 1 file');
    expect(browse().queryByRole('list', { name: 'buckets' })).not.toBeInTheDocument();
  });

  it('calls a bucket a container on Azure', async () => {
    await start([{ ...LAKE, dbType: 'azure_blob' }]);
    expect(browse().getByRole('heading', { name: /^Containers/ })).toBeInTheDocument();
  });
});
