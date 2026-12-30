/** #1430: after a refresh, what is asked next says when it was, so that another server of the API does not answer from an older listing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../services/api';
import { listCatalogDatabases, readCatalogLevel, resolveCatalogTables, searchCatalogTables } from '../../services/catalog';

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

  it('sends the readAt of a refreshed page of a level with its next pages and with the searches that follow', async () => {
    get.mockImplementation(async (url) => ({ items: [], total: 120, totalPages: 3, ...(sent(url as string).refresh ? { readAt: FIRST } : {}) }));
    const { signal } = new AbortController();
    const level = { connectionId: 'level', database: 'ventas' };

    await readCatalogLevel({ ...level, page: 1, refresh: true }, signal);
    await readCatalogLevel({ ...level, page: 2 }, signal);
    await readCatalogLevel({ connectionId: 'level', q: 'ven', page: 1 }, signal);
    await searchCatalogTables({ connectionIds: ['level'], q: 'orders' }, { sort: 'name', page: 1 }, signal);
    await resolveCatalogTables({ connectionIds: ['level'], database: 'ventas' });

    expect(urls()).toEqual([
      { page: '1', refresh: 'true', notBefore: null },
      { page: '2', refresh: null, notBefore: FIRST },
      { page: '1', refresh: null, notBefore: FIRST },
      { page: '1', refresh: null, notBefore: FIRST },
    ]);
    expect(get.mock.calls.map(([, options]) => options)).toEqual(Array(4).fill({ signal }));
    expect(sent(post.mock.calls[0][0] as string).notBefore).toBe(FIRST);
  });

  it('refreshes the first page of the databases and sends its readAt with the others and with what follows', async () => {
    get.mockImplementation(async (url) => ({ items: [], totalPages: 3, ...(sent(url as string).refresh ? { readAt: FIRST } : {}) }));

    await listCatalogDatabases('tree', true);
    await searchCatalogTables({ connectionIds: ['tree'], q: 'orders' }, { sort: 'name', page: 1 });
    await searchCatalogTables({ connectionIds: ['tree'], q: 'orders' }, { sort: 'name', page: 2 });

    expect(urls()).toEqual([
      { page: '1', refresh: 'true', notBefore: null },
      { page: '2', refresh: null, notBefore: FIRST },
      { page: '3', refresh: null, notBefore: FIRST },
      { page: '1', refresh: null, notBefore: FIRST },
      { page: '2', refresh: null, notBefore: FIRST },
    ]);
  });

  it('sends the readAt of a refreshed table search with the next page, the levels and the resolve', async () => {
    get.mockImplementation(async (url) => (sent(url as string).refresh ? page(FIRST) : page()));
    const filter = { connectionIds: ['search'], q: 'orders' };
    const { signal } = new AbortController();

    await searchCatalogTables(filter, { sort: 'name', page: 1, refresh: true }, signal);
    await searchCatalogTables(filter, { sort: 'name', page: 2 }, signal);
    await readCatalogLevel({ connectionId: 'search', page: 1 }, signal);
    await resolveCatalogTables(filter);

    expect(urls().map((u) => u.notBefore)).toEqual([null, FIRST, FIRST]);
    expect(get.mock.calls.map(([, options]) => options)).toEqual(Array(3).fill({ signal }));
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
