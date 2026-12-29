/**
 * #1342: a data source that searches its own catalog may not say how many
 * tables match, the tree comes in pages, and schemas may not be counted.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { TablePager } from '../../../../components/semantic-models/tables';
import { listCatalogSchemas } from '../../../../services/catalog';
import {
  SEARCH, WAREHOUSE, findCard, findGroup, group, groupAction, many, ok, openWarehouse, renderWizard, serveCatalog, tableBox, type,
  type FakeConnection,
} from './fixtures';

const soon = { timeout: 3000 };
const nextPage = (scope = screen) => scope.getByRole('button', { name: 'Next tables' });
const box = () => screen.getByRole('searchbox', { name: 'Or find a table by name in every source' });

/** Every answer about tables: pages of `names`, without a total. */
function withoutTotal(names: string[]) {
  const asked: string[] = [];
  server.use(
    http.get('*/api/catalog/tables', ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page') ?? 1);
      asked.push(String(page));
      const items = names.slice((page - 1) * 50, page * 50).map((name) => ({
        connectionId: 'wh', connectionName: 'Warehouse', dbType: 'postgresql', database: 'sales', schema: 'public', name, type: 'table',
      }));
      const hasMore = page * 50 < names.length;
      return ok({ items, total: null, totalIsExact: false, totalPages: null, hasMore, page, pageSize: 50, partial: [] });
    }),
  );
  return asked;
}

describe('the pager without a total', () => {
  it('shows the range alone, and takes its next button from hasMore', () => {
    const onPage = vi.fn();
    const { rerender } = render(<TablePager page={2} pageSize={50} total={null} hasMore shown={50} onPage={onPage} />);
    expect(screen.getByText('51–100')).toBeInTheDocument();
    fireEvent.click(nextPage());
    expect(onPage).toHaveBeenCalledWith(3);

    rerender(<TablePager page={3} pageSize={50} total={null} hasMore={false} shown={7} onPage={onPage} />);
    expect(screen.getByText('101–107')).toBeInTheDocument();
    expect(nextPage()).toBeDisabled();

    rerender(<TablePager page={3} pageSize={50} total={null} hasMore shown={50} onPage={onPage} label="page" />);
    expect(screen.getByText('Page 3')).toBeInTheDocument();
  });
});

describe('screens without a total', () => {
  it('say how many there are at least when finding a table in every source, and page on', async () => {
    serveCatalog();
    const asked = withoutTotal(many(60, 'ord_'));
    renderWizard();
    await findCard('Warehouse');

    fireEvent.change(box(), { target: { value: 'ord' } });
    await screen.findByText('More than 50 tables found', {}, soon);
    fireEvent.click(nextPage());
    await screen.findByText('More than 60 tables found', {}, soon);

    expect(asked).toEqual(['1', '2']);
    expect(nextPage()).toBeDisabled();
  });

  it('keep the count of the schema, and page its tables', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(60) } } }] });
    withoutTotal(many(60));
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));

    const schema = await findGroup('public');
    await within(schema).findByText('1–50');
    expect(within(schema).getByText('0 of 60')).toBeInTheDocument();
    fireEvent.click(within(schema).getByRole('button', { name: 'Next tables' }));
    await within(schema).findByText('51–60');
    expect(within(schema).getByRole('button', { name: 'Next tables' })).toBeDisabled();
  });

  it('say "More than" for the matches in a database', async () => {
    serveCatalog({ connections: [{ ...WAREHOUSE, databases: { sales: { public: many(60) } } }] });
    renderWizard();
    fireEvent.click(await findCard('Warehouse'));
    await screen.findByText('1–50 of 60');
    withoutTotal(many(60));

    type(SEARCH, 'table');

    await screen.findByText(/^More than 50 matches · showing 1–50\./, {}, soon);
    expect(groupAction('public')).toHaveAccessibleName('Select matches, public');
  });
});

describe('the tree', () => {
  it('reads every page of a level and keeps their order', async () => {
    const names = Array.from({ length: 230 }, (_, i) => `s${String(i).padStart(3, '0')}`);
    const asked: { page: number; pageSize: string | null; refresh: string | null }[] = [];
    server.use(
      http.get('*/api/catalog/connections/:id/tree', ({ request }) => {
        const p = new URL(request.url).searchParams;
        const page = Number(p.get('page'));
        asked.push({ page, pageSize: p.get('pageSize'), refresh: p.get('refresh') });
        const items = names.slice((page - 1) * 100, page * 100).map((name) => ({ name, tableCount: 1 }));
        return ok({ items, total: 230, page, pageSize: 100, totalPages: 3, schemas: items });
      }),
    );

    const schemas = await listCatalogSchemas('wh', 'sales', true);

    expect(schemas.map((s) => s.name)).toEqual(names);
    expect(asked.map((a) => a.page).sort()).toEqual([1, 2, 3]);
    expect(asked.map((a) => a.pageSize)).toEqual(['100', '100', '100']);
    // Past the memory once is past it for every page
    expect(asked.filter((a) => a.refresh === 'true')).toHaveLength(1);
  });
});

describe('a schema that cannot be counted without a warehouse', () => {
  const uncounted: FakeConnection = { ...WAREHOUSE, uncounted: { public: 'no_warehouse', hr: 'no_warehouse' } };

  it('opens, lists its tables and can be selected, with no error', async () => {
    serveCatalog({ connections: [uncounted] });
    renderWizard();

    await openWarehouse();

    expect(tableBox('orders')).toBeInTheDocument();
    expect(within(group('public')).getByText('0 of 3')).toBeInTheDocument();
    expect(within(group('public')).queryByText(/cannot be shown/)).not.toBeInTheDocument();
    expect(groupAction('public')).toHaveAccessibleName('Select all, public');
    // One not opened yet has no count, and can still be taken whole
    expect(within(group('hr')).getByText('0 selected')).toBeInTheDocument();
    expect(groupAction('hr')).toBeEnabled();
  });
});
