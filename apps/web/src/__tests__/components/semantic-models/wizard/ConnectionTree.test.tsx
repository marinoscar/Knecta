/** The connection tree of the "Choose tables" step (#641): lazy levels, retries, and the keyboard. */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { LAKE, WAREHOUSE, fail, findTreeRow, many, ok, renderWizard, serveCatalog, treeRow, type FakeConnection, last } from './fixtures';

const twoDatabases: FakeConnection = {
  id: 'two',
  name: 'Two databases',
  databases: { alpha: { public: ['a'] }, beta: { public: ['b', 'c'] } },
};

/** Opens or closes a row by its arrow, without choosing it. */
const toggle = (row: HTMLElement) => fireEvent.click(within(row).getByTestId('tree-toggle'));
const items = () => screen.getAllByRole('treeitem');

describe('levels', () => {
  it('loads nothing until a node is opened, and each level once', async () => {
    const log = serveCatalog({ connections: [twoDatabases] });
    renderWizard();
    const root = await findTreeRow('Two databases');
    expect(log.tree).toEqual([]);

    toggle(root);
    await findTreeRow('alpha');
    expect(log.tree).toEqual([{ id: 'two', database: null, refresh: false }]);

    toggle(treeRow('beta'));
    expect(await screen.findByRole('treeitem', { name: 'public, 0 of 2 tables selected' })).toBeInTheDocument();
    expect(log.tree).toEqual([
      { id: 'two', database: null, refresh: false },
      { id: 'two', database: 'beta', refresh: false },
    ]);

    // Closing and opening again asks nothing
    toggle(treeRow('beta'));
    toggle(treeRow('beta'));
    toggle(treeRow('Two databases'));
    toggle(treeRow('Two databases'));
    expect(treeRow('public')).toBeInTheDocument();
    expect(log.tree).toHaveLength(2);
    // Counted schemas give the database its total
    expect(treeRow('beta')).toHaveAccessibleName('beta, 2 tables');
  });

  it('opens a sole database by itself', async () => {
    const log = serveCatalog();
    renderWizard();
    toggle(await findTreeRow('Warehouse'));
    expect(await screen.findByRole('treeitem', { name: 'public, 0 of 3 tables selected' })).toBeInTheDocument();
    expect(treeRow('sales')).toHaveAttribute('aria-expanded', 'true');
    expect(log.tree.map((t) => t.database)).toEqual([null, 'sales']);
    expect(treeRow('Warehouse')).toHaveAccessibleName('Warehouse, PostgreSQL · 1 database, 4 tables');
  });

  it('keeps the rest of the tree when one level fails, and reads it again past the API memory', async () => {
    const log = serveCatalog({ connections: [WAREHOUSE, twoDatabases] });
    let failures = 0;
    server.use(
      http.get('*/api/catalog/connections/wh/tree', () => {
        failures += 1;
        return fail(503, 'CATALOG_UNAVAILABLE', { reason: 'timeout' });
      }, { once: true }),
    );
    renderWizard();
    toggle(await findTreeRow('Warehouse'));
    const note = await screen.findByRole('treeitem', { name: /could not be read in time or at all.*Try again/ });

    toggle(treeRow('Two databases'));
    expect(await findTreeRow('alpha')).toBeInTheDocument();
    expect(note).toBeInTheDocument();

    fireEvent.click(note);
    expect(await findTreeRow('sales')).toBeInTheDocument();
    expect(failures).toBe(1);
    expect(log.tree.filter((t) => t.id === 'wh' && t.database === null)).toEqual([{ id: 'wh', database: null, refresh: true }]);
  });

  it('shows a schema that was not counted with its reason, and counts again on request', async () => {
    serveCatalog();
    server.use(
      http.get(
        '*/api/catalog/connections/wh/tree',
        ({ request }) =>
          new URL(request.url).searchParams.get('database')
            ? ok({ schemas: [{ name: 'public', tableCount: 3 }, { name: 'locked', tableCount: null, reason: 'permission_denied' }] })
            : undefined,
      ),
    );
    renderWizard();
    toggle(await findTreeRow('Warehouse'));
    const locked = await screen.findByRole('treeitem', { name: 'locked, 0 selected, tables not counted: the connection may not read it' });
    expect(locked).toHaveTextContent('The connection may not read it');
    expect(locked).toHaveTextContent('Not counted');
    // An incomplete count gives the database no total
    expect(treeRow('sales')).toHaveAccessibleName('sales');

    server.resetHandlers();
    const again = serveCatalog();
    fireEvent.click(screen.getByRole('treeitem', { name: '1 schema was not counted. Try again' }));
    expect(await screen.findByRole('treeitem', { name: 'hr, 0 of 1 tables selected' })).toBeInTheDocument();
    expect(again.tree).toEqual([{ id: 'wh', database: 'sales', refresh: true }]);
  });

  it('shows more than 100 schemas a hundred at a time', async () => {
    const schemas = Object.fromEntries(many(230, 'schema_').map((s) => [s, ['t']]));
    serveCatalog({ connections: [{ id: 'big', name: 'Big', databases: { db: schemas } }] });
    renderWizard();
    toggle(await findTreeRow('Big'));
    const rows = () => items().filter((r) => r.getAttribute('aria-label')?.startsWith('schema_'));
    await waitFor(() => expect(rows()).toHaveLength(100));
    fireEvent.click(screen.getByRole('treeitem', { name: 'Show 100 more of 130' }));
    expect(rows()).toHaveLength(200);
    fireEvent.click(screen.getByRole('treeitem', { name: 'Show 30 more of 30' }));
    expect(rows()).toHaveLength(230);
    expect(screen.queryByRole('treeitem', { name: /^Show/ })).not.toBeInTheDocument();
  });

  it('calls the root folder of a data lake "Top folder", and counts buckets', async () => {
    serveCatalog({ connections: [LAKE] });
    renderWizard();
    toggle(await findTreeRow('Lake'));
    await findTreeRow('raw');
    toggle(treeRow('raw'));
    expect(await screen.findByRole('treeitem', { name: 'Top folder, 0 of 1 tables selected' })).toBeInTheDocument();
    expect(screen.queryByText('_root')).not.toBeInTheDocument();
    expect(treeRow('Lake')).toHaveAccessibleName(/S3 · 2 buckets/);
    // Choosing it lists that folder only
    fireEvent.click(treeRow('Top folder'));
    expect(await screen.findByLabelText('Select orders, Lake, raw / Top folder')).toBeInTheDocument();
  });

  it('shows a connection without discovery, greyed with its reason, and never opens it', async () => {
    const log = serveCatalog({ connections: [{ id: 'my', name: 'Old MySQL', dbType: 'mysql', discovery: false }, WAREHOUSE] });
    renderWizard();
    const row = await findTreeRow('Old MySQL');
    expect(row).toHaveAccessibleName('Old MySQL, MySQL · Knecta cannot list its tables yet');
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).not.toHaveAttribute('aria-expanded');
    expect(treeRow('Warehouse')).not.toHaveAttribute('aria-disabled');
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.keyDown(row, { key: 'ArrowRight' });
    expect(log.tree).toEqual([]);
    expect(row).toHaveAttribute('aria-selected', 'false');
  });
});

describe('keyboard', () => {
  const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });
  const stops = () => items().filter((r) => r.tabIndex === 0);

  it('walks, opens, chooses and closes with a single Tab stop', async () => {
    const log = serveCatalog({ connections: [WAREHOUSE, twoDatabases] });
    renderWizard();
    const first = await findTreeRow('Warehouse');
    expect(stops()).toEqual([first]);
    first.focus();

    key('ArrowDown');
    expect(treeRow('Two databases')).toHaveFocus();
    key('ArrowUp');
    expect(first).toHaveFocus();
    key('End');
    expect(treeRow('Two databases')).toHaveFocus();
    key('Home');
    expect(first).toHaveFocus();
    expect(stops()).toEqual([first]);

    key('ArrowRight');
    await screen.findByRole('treeitem', { name: 'public, 0 of 3 tables selected' });
    // Open already: the same key goes to the first child
    key('ArrowRight');
    expect(treeRow('sales')).toHaveFocus();
    key('ArrowRight');
    expect(treeRow('public')).toHaveFocus();
    expect(stops()).toEqual([treeRow('public')]);

    key('Enter');
    expect(treeRow('public')).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByLabelText('Select orders, Warehouse, sales / public')).toBeInTheDocument();
    expect(last(log.tables)?.get('schema')).toBe('public');

    // A leaf: left goes to the parent, then left closes it, then up to the connection
    key('ArrowLeft');
    expect(treeRow('sales')).toHaveFocus();
    key('ArrowLeft');
    expect(treeRow('sales')).toHaveAttribute('aria-expanded', 'false');
    key('ArrowLeft');
    expect(first).toHaveFocus();
    key('ArrowLeft');
    expect(first).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps one Tab stop when the focused row disappears', async () => {
    serveCatalog();
    renderWizard();
    toggle(await findTreeRow('Warehouse'));
    await findTreeRow('public');
    fireEvent.focus(treeRow('public'));
    toggle(treeRow('Warehouse'));
    expect(stops()).toEqual([treeRow('Warehouse')]);
  });
});
