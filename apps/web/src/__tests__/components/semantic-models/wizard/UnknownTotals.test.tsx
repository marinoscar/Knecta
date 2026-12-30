/** #1342: a data source that searches its own catalog may not say how many tables match, and a level comes in pages. */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { http } from 'msw';
import { server } from '../../../mocks/server';
import { listCatalogDatabases } from '../../../../services/catalog';
import { SEARCH, click, last, many, ok, openSchema, renderWizard, searchFor, serveCatalog } from './fixtures';

// The pause after typing is covered in TableSearch.test.tsx
vi.mock('../../../../components/semantic-models/tables', async () => {
  const actual = await vi.importActual<typeof import('../../../../components/semantic-models/tables')>('../../../../components/semantic-models/tables');
  return { ...actual, useDebounced: <T,>(value: T) => actual.useDebounced(value, 5) };
});

const soon = { timeout: 3000 };
const title = (text: string) => screen.findByRole('heading', { level: 2, name: text }, soon);
const pages = () => within(screen.getByRole('navigation', { name: 'Pages of tables' }));

/** Every answer about tables: pages of `names`, without a total. */
function withoutTotal(names: string[]) {
  const asked: string[] = [];
  server.use(
    http.get('*/api/catalog/tables', ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page') ?? 1);
      asked.push(String(page));
      const items = names.slice((page - 1) * 25, page * 25).map((name) => ({
        connectionId: 'wh', connectionName: 'Warehouse', dbType: 'postgresql', database: 'sales', schema: 'public', name, type: 'table',
      }));
      return ok({ items, total: null, totalIsExact: false, totalPages: null, hasMore: page * 25 < names.length, page, pageSize: 25, partial: [] });
    }),
  );
  return asked;
}

async function start() {
  serveCatalog();
  const asked = withoutTotal(many(30, 'ord_'));
  renderWizard();
  await screen.findByRole('searchbox', { name: SEARCH });
  return asked;
}

describe('a search without a total', () => {
  it('says "More than" only while there is a next page, and pages on', async () => {
    const asked = await start();
    searchFor('ord');
    await title('More than 25 tables match');
    expect(pages().getByText('1 to 25')).toBeInTheDocument();
    fireEvent.click(pages().getByRole('button', { name: 'Next' }));
    await title('30 tables match');
    expect(pages().getByText('26 to 30')).toBeInTheDocument();
    expect(pages().getByRole('button', { name: 'Next' })).toBeDisabled();
    click('Previous');
    await title('More than 25 tables match');
    expect(last(asked)).toBe('1');
  });

  it('says it for an opened schema too', async () => {
    await start();
    await openSchema('public');
    await title('More than 25 tables in public');
  });

  it('offers "Select all" without a number', async () => {
    await start();
    searchFor('ord');
    await title('More than 25 tables match');
    expect(screen.getByRole('button', { name: 'Select all' })).toBeInTheDocument();
  });
});

describe('the list of databases', () => {
  it('reads every page and keeps their order', async () => {
    const names = many(230, 'db_');
    const asked: { page: number; pageSize: string | null; refresh: string | null }[] = [];
    server.use(
      http.get('*/api/catalog/connections/:id/tree', ({ request }) => {
        const p = new URL(request.url).searchParams;
        const page = Number(p.get('page'));
        asked.push({ page, pageSize: p.get('pageSize'), refresh: p.get('refresh') });
        const items = names.slice((page - 1) * 100, page * 100).map((name) => ({ name }));
        return ok({ items, total: 230, page, pageSize: 100, totalPages: 3, databases: items });
      }),
    );

    const { databases } = await listCatalogDatabases('wh', true);

    expect(databases.map((d) => d.name)).toEqual(names);
    expect(asked.map((a) => a.page).sort()).toEqual([1, 2, 3]);
    expect(asked.map((a) => a.pageSize)).toEqual(['100', '100', '100']);
    // Past the memory once is past it for every page
    expect(asked.filter((a) => a.refresh === 'true')).toHaveLength(1);
  });
});
