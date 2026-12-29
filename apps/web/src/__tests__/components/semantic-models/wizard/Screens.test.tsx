/** The Sources and Databases screens of "Choose tables" (#893): moving between them, what a card says, and what keeps the screen still. */
import { describe, it, expect } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import {
  ALL_PERMISSIONS, LAKE, WAREHOUSE, bar, card, click, fail, findCard, findDatabase, ok, openWarehouse, ref, renderWizard,
  retryOf, serveCatalog, tableBox, type, type FakeConnection,
} from './fixtures';

const without = (permission: string) => ALL_PERMISSIONS.filter((p) => p !== permission);
const heading = (name: string | RegExp) => screen.queryByRole('heading', { name });
const SOURCES = 'Where are the tables?';

const BRANCHES: FakeConnection = {
  id: 'branches',
  name: 'Branches',
  databaseName: 'norte',
  listing: { status: 'complete' },
  databases: Object.fromEntries(['centro', 'este', 'norte', 'oeste', 'puerto', 'sur', 'valle', 'zona'].map((d) => [d, { public: ['stock', 'visits'] }])),
};

/** Holds the databases of one connection until released. */
function hold(id: string, databases: string[]) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let answered = false;
  server.use(
    http.get(`*/api/catalog/connections/${id}/tree`, async ({ request }) => {
      if (new URL(request.url).searchParams.get('database') !== null) return ok({ schemas: [] });
      await held;
      answered = true;
      return ok({ databases: databases.map((name) => ({ name })) });
    }),
  );
  return async () => {
    release();
    await waitFor(() => expect(answered).toBe(true));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
  };
}

describe('moving between the screens', () => {
  it('starts with one card per source, and reads no source for it', async () => {
    const log = serveCatalog({ connections: [WAREHOUSE, LAKE] });
    renderWizard();
    expect(await findCard('Warehouse')).toHaveAccessibleName('Warehouse, PostgreSQL');
    expect(card('Lake')).toBeInTheDocument();
    expect(heading(SOURCES)).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(log.tree).toEqual([]);
  });

  it('opens the tables of a source with one database, without the databases in between', async () => {
    const log = serveCatalog();
    renderWizard();
    const seen: string[] = [];
    await findCard('Warehouse');
    const watch = new MutationObserver(() => seen.push(document.querySelector('h2')?.textContent ?? ''));
    watch.observe(document.body, { childList: true, subtree: true });
    await openWarehouse();
    watch.disconnect();
    expect(seen.some((h) => /choose a database/.test(h))).toBe(false);
    expect(heading('Choose tables')).toHaveFocus();
    // One database is no choice: its name is no button
    expect(screen.queryByRole('button', { name: /^All databases/ })).not.toBeInTheDocument();
    expect(log.tree.filter((t) => t.database === null)).toHaveLength(1);

    click('All sources, from Warehouse');
    expect(card('Warehouse')).toHaveAccessibleName('Warehouse, PostgreSQL, 1 database');
    // Known now: a second opening asks nothing
    await openWarehouse();
    expect(log.tree.filter((t) => t.database === null)).toHaveLength(1);
  });

  it('opens the databases of a source with several, then the tables of one, and back', async () => {
    const log = serveCatalog({ connections: [BRANCHES] });
    renderWizard();
    fireEvent.click(await findCard('Branches'));
    const databasesHeading = await screen.findByRole('heading', { name: 'Branches: choose a database' });
    // The focus follows in an effect, after the screen is in the document
    await waitFor(() => expect(databasesHeading).toHaveFocus());
    expect(screen.getByText('This login can read 8 databases. The connection opens on norte by default.')).toBeInTheDocument();
    expect(await findDatabase('norte')).toHaveAccessibleName('norte, default');
    expect(within(screen.getByRole('list', { name: 'Databases' })).getAllByRole('button')).toHaveLength(8);

    fireEvent.click(await findDatabase('sur'));
    fireEvent.click(await screen.findByLabelText('Select stock, Branches, sur / public'));
    expect(log.tables[0].get('database')).toBe('sur');
    click('All databases, from sur');
    expect(await findDatabase('sur')).toHaveAccessibleName('sur, 1 selected');
    fireEvent.click(await findDatabase('norte'));
    fireEvent.click(await screen.findByLabelText('Select stock, Branches, norte / public'));
    // Two databases of one connection are two sources
    expect(bar()).toHaveTextContent('2 tables from 2 sources');
    click('Add from another source');
    expect(card('Branches')).toHaveAccessibleName('Branches, PostgreSQL, 8 databases, 2 selected');
  });

  it('goes back to the sources from the databases', async () => {
    serveCatalog({ connections: [LAKE] });
    renderWizard();
    fireEvent.click(await findCard('Lake'));
    expect(await screen.findByRole('heading', { name: 'Lake: choose a bucket' })).toBeInTheDocument();
    click('All sources');
    expect(heading(SOURCES)).toBeInTheDocument();
    expect(card('Lake')).toHaveAccessibleName('Lake, S3, 2 buckets');
  });

  it('returns to the same screen and selection from the next step', async () => {
    serveCatalog({ connections: [WAREHOUSE, BRANCHES] });
    renderWizard();
    await openWarehouse();
    fireEvent.click(tableBox('orders'));
    click('Next: name and context');
    click('Back to tables');
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeChecked();

    click('Add from another source');
    fireEvent.click(card('Branches'));
    await findDatabase('sur');
    click('Next: name and context');
    click('Back to tables');
    expect(heading('Branches: choose a database')).toBeInTheDocument();
    expect(bar()).toHaveTextContent('1 table from 1 source');
  });
});

describe('an answer that comes late', () => {
  it('shows progress on the card and stays until the databases are known', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    const release = hold('lake', ['raw', 'curated']);
    renderWizard();
    fireEvent.click(await findCard('Lake'));
    expect(card('Lake')).toHaveAttribute('aria-busy', 'true');
    expect(heading(SOURCES)).toBeInTheDocument();
    await release();
    expect(heading('Lake: choose a bucket')).toBeInTheDocument();
  });

  it('does not move the screen once another source was opened', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    const release = hold('lake', ['raw', 'curated']);
    renderWizard();
    fireEvent.click(await findCard('Lake'));
    await openWarehouse();
    await release();
    expect(heading('Choose tables')).toBeInTheDocument();
    expect(tableBox('orders')).toBeInTheDocument();
    click('Add from another source');
    expect(card('Lake')).toHaveAccessibleName(/2 buckets/);
    expect(heading(SOURCES)).toBeInTheDocument();
  });

  it('does not move the screen after the person went on to the next step and came back', async () => {
    serveCatalog({ connections: [WAREHOUSE, LAKE] });
    const release = hold('lake', ['raw', 'curated']);
    renderWizard({ state: retryOf([ref('orders')]) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to tables' }));
    fireEvent.click(await findCard('Lake'));
    click('Next: name and context');
    await release();
    click('Back to tables');
    expect(heading(SOURCES)).toBeInTheDocument();
  });
});

describe('what a card says', () => {
  it('cannot open a source without discovery, and says why', async () => {
    const log = serveCatalog({ connections: [{ ...WAREHOUSE, id: 'erp', name: 'ERP', dbType: 'mysql', discovery: false }, WAREHOUSE] });
    renderWizard();
    await findCard('Warehouse');
    const erp = screen.getByRole('group', { name: 'ERP' });
    expect(erp).toHaveTextContent('Knecta cannot list its tables yet.');
    expect(erp).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: /ERP/ })).not.toBeInTheDocument();
    fireEvent.click(erp);
    expect(heading(SOURCES)).toBeInTheDocument();
    expect(log.tree).toEqual([]);
  });

  it('says that a source was not tested, that a test failed, and tests it again', async () => {
    const log = serveCatalog({ connections: [{ ...WAREHOUSE, lastTestedAt: null }, LAKE] });
    server.use(http.post('*/api/connections/:id/test', () => ok({ success: false, message: 'password refused', latencyMs: 1 }), { once: true }));
    renderWizard();
    expect(await screen.findByText('Not tested. A run needs a tested connection.')).toBeInTheDocument();
    click('Test it: Warehouse');
    expect(await screen.findByText('The last test failed: password refused')).toBeInTheDocument();
    // The other source can still be opened
    expect(card('Lake')).toBeEnabled();
    click('Test again: Warehouse');
    await waitFor(() => expect(screen.queryByText(/test failed|Not tested/)).not.toBeInTheDocument());
    expect(log.tests).toEqual(['wh']);
  });

  it('offers no test without connections:test', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, lastTestedAt: null }] });
    renderWizard({ permissions: without('connections:test') });
    expect(await screen.findByText(/^Not tested/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Test/ })).not.toBeInTheDocument();
  });

  it('says why its databases could not be listed, keeps the others usable, and tries again past the memory', async () => {
    const log = serveCatalog({ connections: [WAREHOUSE, LAKE] });
    server.use(http.get('*/api/catalog/connections/lake/tree', () => fail(503, 'CATALOG_UNAVAILABLE', { reason: 'permission_denied' }), { once: true }));
    renderWizard();
    fireEvent.click(await findCard('Lake'));
    expect(await screen.findByText(/The connection's user may not read this/)).toBeInTheDocument();
    expect(heading(SOURCES)).toBeInTheDocument();
    expect(card('Warehouse')).toBeEnabled();
    click('Try again: Lake');
    expect(await screen.findByRole('heading', { name: 'Lake: choose a bucket' })).toBeInTheDocument();
    expect(log.tree).toEqual([{ id: 'lake', database: null, refresh: true }]);
  });

  it('says when no database is visible', async () => {
    serveCatalog({ connections: [{ ...LAKE, databases: {} }] });
    renderWizard();
    fireEvent.click(await findCard('Lake'));
    expect(await screen.findByText(/No bucket is visible/)).toBeInTheDocument();
    expect(heading(SOURCES)).toBeInTheDocument();
  });
});

describe('no connections', () => {
  it('offers to add one, or names who can', async () => {
    serveCatalog({ connections: [] });
    const { unmount } = renderWizard();
    expect(await screen.findByText('There are no connections yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New connection' })).toHaveLength(1);
    expect(screen.queryByRole('textbox', { name: /find a table/ })).not.toBeInTheDocument();
    unmount();

    renderWizard({ permissions: without('connections:write') });
    expect(await screen.findByText('Ask an administrator to add one.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New connection' })).not.toBeInTheDocument();
  });
});

describe('the databases', () => {
  const only = (reason: string): FakeConnection => ({ ...WAREHOUSE, listing: { status: 'saved_only', reason } });

  it('filters them by name, from eight on', async () => {
    serveCatalog({ connections: [BRANCHES, LAKE] });
    renderWizard();
    fireEvent.click(await findCard('Branches'));
    await findDatabase('sur');
    type('Filter databases', 'STE');
    expect(within(screen.getByRole('list', { name: 'Databases' })).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['este', 'oeste']);
    type('Filter databases', 'nada');
    expect(screen.getByText('No database matches the filter.')).toBeInTheDocument();

    click('All sources');
    fireEvent.click(card('Lake'));
    await findDatabase('raw');
    expect(screen.queryByLabelText(/^Filter/)).not.toBeInTheDocument();
  });

  it('says why only the saved database is there, and lists again', async () => {
    const log = serveCatalog({ connections: [only('permission_denied')] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    expect(await screen.findByText('Only the saved database could be listed: its login may not list the others.')).toBeInTheDocument();
    expect(await findDatabase('sales')).toHaveAccessibleName('sales, default');
    expect(screen.queryByText(/This login can read/)).not.toBeInTheDocument();
    click('Try again');
    await waitFor(() => expect(log.tree.filter((t) => t.refresh)).toHaveLength(1));
    fireEvent.click(await findDatabase('sales'));
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeInTheDocument();
  });

  it('says that the others need a running warehouse', async () => {
    serveCatalog({ connections: [only('no_warehouse')] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    expect(
      await screen.findByText('Only the saved database could be listed: the SQL warehouse is not running or did not answer, so start it or wait a few minutes, then try again.'),
    ).toBeInTheDocument();
  });

  it('goes to the tables when Knecta reads only one on this type', async () => {
    serveCatalog({ connections: [only('not_supported')] });
    renderWizard();
    await openWarehouse();
    expect(heading('Choose tables')).toBeInTheDocument();
  });

  it('takes the saved database as the default when the API does not say', async () => {
    serveCatalog({ connections: [{ ...BRANCHES, listing: undefined }] });
    renderWizard();
    fireEvent.click(await findCard('Branches'));
    expect(await findDatabase('norte')).toHaveAccessibleName('norte, default');
    expect(screen.queryByText(/Only the saved/)).not.toBeInTheDocument();
  });
});
