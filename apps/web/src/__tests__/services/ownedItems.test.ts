import { describe, expect, it, vi } from 'vitest';

import { ownedBy, ownedPage } from '../../services/ownedItems';

const all = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: i, access: { level: 'use' as const, owner: i % 10 === 0 ? { id: 'me', displayName: null } : i % 10 === 1 ? null : { id: 'other', displayName: null } } }));
const reader = (count: number) =>
  vi.fn(async ({ page = 1, pageSize = 20 }: { page?: number; pageSize?: number; search?: string }) => ({
    items: all(count).slice((page - 1) * pageSize, page * pageSize),
    total: count,
    page,
    pageSize,
    totalPages: Math.ceil(count / pageSize),
  }));

describe('ownedPage', () => {
  it('keeps the own items of every page and cuts them into pages again', async () => {
    const read = reader(250);
    const page = await ownedPage(read, { page: 2, pageSize: 20, search: 'x' }, { kind: 'mine', userId: 'me' });
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenCalledWith({ page: 3, pageSize: 100, search: 'x' });
    expect(page).toMatchObject({ total: 25, page: 2, pageSize: 20, totalPages: 2, truncated: false });
    expect(page.items.map((i) => i.id)).toEqual([200, 210, 220, 230, 240]);
  });

  it('"Shared with me" is the rest, also what nobody owns', async () => {
    const page = await ownedPage(reader(10), {}, { kind: 'shared', userId: 'me' });
    expect(page.items.map((i) => i.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('goes to the last page when the one asked for is gone', async () => {
    expect((await ownedPage(reader(30), { page: 9, pageSize: 2 }, { kind: 'mine', userId: 'me' })).page).toBe(2);
    expect(await ownedPage(reader(0), { page: 3 }, { kind: 'mine', userId: 'me' })).toMatchObject({ page: 1, total: 0, items: [] });
  });

  it('searches the first 1,000 items and says that there were more', async () => {
    const read = reader(1001);
    expect((await ownedPage(read, {}, { kind: 'mine', userId: 'me' })).truncated).toBe(true);
    expect(read).toHaveBeenCalledTimes(10);
  });
});

it('no choice, or nobody signed in, is no filter', () => {
  expect(ownedBy('', 'me')).toBeUndefined();
  expect(ownedBy('mine', undefined)).toBeUndefined();
  expect(ownedBy('mine', 'me')).toEqual({ kind: 'mine', userId: 'me' });
});
