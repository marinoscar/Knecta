/** #1430: after a refresh, what is asked next says when it was, so that another server of the API does not answer from an older listing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../services/api';
import { listCatalogSchemas, resolveCatalogTables, searchCatalogTables } from '../../services/catalog';

const FIRST = '2026-12-30T10:00:00.000Z';
const SECOND = '2026-12-30T10:00:05.000Z';
const page = (readAt?: string) => ({ items: [], total: 0, page: 1, pageSize: 50, totalPages: 0, partial: [], ...(readAt ? { readAt } : {}) });
const sent = (url: string) => {
  const params = new URLSearchParams(url.split('?')[1]);
  return { page: params.get('page'), refresh: params.get('refresh'), notBefore: params.get('notBefore') };
};

describe('catalog after a refresh', () => {
  const get = vi.spyOn(api, 'get');
  const post = vi.spyOn(api, 'post');
  const urls = () => get.mock.calls.map(([url]) => sent(url as string));

  beforeEach(() => {
    get.mockReset();
    post.mockReset().mockResolvedValue({ items: [], total: 0, partial: [] });
  });
  afterEach(() => vi.clearAllMocks());

  it('sends nothing before a refresh, nor when an older API does not say when it read', async () => {
    const filter = { connectionIds: ['older-api'], q: 'orders' };
    get.mockResolvedValue(page());

    await searchCatalogTables(filter, { sort: 'name', page: 1, refresh: true });
    await searchCatalogTables(filter, { sort: 'name', page: 2 });
    await resolveCatalogTables(filter);

    expect(urls()).toEqual([
      { page: '1', refresh: 'true', notBefore: null },
      { page: '2', refresh: null, notBefore: null },
    ]);
    expect(post).toHaveBeenCalledWith('/catalog/tables/resolve', { filter });
  });

  it('refreshes the first page of a level and sends its readAt with the others and with what follows', async () => {
    get.mockImplementation(async (url) => ({ items: [], totalPages: 3, ...(sent(url as string).refresh ? { readAt: FIRST } : {}) }));

    await listCatalogSchemas('tree', 'ventas', true);
    await searchCatalogTables({ connectionIds: ['tree'], q: 'orders' }, { sort: 'name', page: 1 });
    await resolveCatalogTables({ connectionIds: ['tree'], database: 'ventas' });

    expect(urls()).toEqual([
      { page: '1', refresh: 'true', notBefore: null },
      { page: '2', refresh: null, notBefore: FIRST },
      { page: '3', refresh: null, notBefore: FIRST },
      { page: '1', refresh: null, notBefore: FIRST },
    ]);
    expect(sent(post.mock.calls[0][0] as string).notBefore).toBe(FIRST);
  });

  it('keeps the latest of two refreshes and of several connections, and tells no other connection', async () => {
    get.mockResolvedValueOnce(page(SECOND)).mockResolvedValueOnce(page(FIRST)).mockResolvedValue(page());
    const search = (...connectionIds: string[]) => searchCatalogTables({ connectionIds, q: 'orders' }, { sort: 'name', page: 1 });

    await search('a');
    await search('a', 'b');
    await search('a', 'b');
    await search('b');
    await search('c');

    expect(urls().slice(2).map((u) => u.notBefore)).toEqual([SECOND, FIRST, null]);
  });
});
