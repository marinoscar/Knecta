// The calls behind Administration → Groups and → Access review.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { changeOwner, getSubject, searchActivePeople, searchPeople } from '../../services/access';
import { downloadAccessReview, getAccessReview } from '../../services/accessReview';
import { api, ApiError } from '../../services/api';
import { getGroups, setGroupMembers } from '../../services/groups';

const respond = (body: unknown, init: ResponseInit = {}) => {
  const fetch = vi.fn().mockImplementation(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'Content-Type': 'application/json' }, ...init }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
const asked = (fetch: ReturnType<typeof respond>) => String(fetch.mock.calls[0][0]);
const person = (id: string, isActive: boolean) => ({ id, email: `${id}@example.com`, displayName: null, isActive });

afterEach(() => vi.unstubAllGlobals());

describe('the access review', () => {
  it('sends only the filters that are set', async () => {
    const fetch = respond({ data: { items: [], total: 0, page: 2, pageSize: 20, totalPages: 0 } });
    await getAccessReview({ q: 'fin', ownerId: 'none', type: undefined, page: 2, pageSize: 20 });
    expect(new URL(asked(fetch), 'http://x').search).toBe('?q=fin&ownerId=none&page=2&pageSize=20');
  });

  it('reads name and counts of a file from its headers', async () => {
    const fetch = respond('a;b', {
      headers: { 'Content-Disposition': 'attachment; filename="access-review.csv"', 'X-Access-Count': '100000', 'X-Access-Total': '123456', 'X-Access-Truncated': 'true' },
    });
    const file = await downloadAccessReview({ shared: 'everyone' }, 'csv');
    expect(asked(fetch)).toContain('/access/review/export?shared=everyone&format=csv');
    expect(file).toMatchObject({ filename: 'access-review.csv', truncated: true, count: 100_000, total: 123_456 });
  });

  it('says why a file was refused', async () => {
    respond({ code: 'RATE_LIMITED', message: 'Too many requests' }, { status: 429 });
    await expect(downloadAccessReview({}, 'xlsx')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('people, owners and groups', () => {
  it('finds disabled people as owners, and only active ones as new owners', async () => {
    const fetch = respond({ data: { items: [person('sofia', true), { ...person('invite:1', true), status: 'invited' }], total: 2 } });
    expect((await searchPeople('so')).map((p) => p.id)).toEqual(['sofia']);
    await searchActivePeople('so');
    const [all, active] = fetch.mock.calls.map(([url]) => new URL(String(url), 'http://x').searchParams);
    expect(all.get('search')).toBe('so');
    expect(all.has('isActive')).toBe(false);
    expect(active.get('isActive')).toBe('true');
  });

  it('names the person of an address, and says whether they are active', async () => {
    respond({ data: person('lucia', false) });
    expect(await getSubject({ kind: 'user', id: 'lucia' })).toEqual({ subject: { kind: 'user', id: 'lucia', name: 'lucia@example.com', detail: 'lucia@example.com' }, active: false });
  });

  it('gives an item to another person, with a plain sentence for a refusal', async () => {
    const put = vi.spyOn(api, 'put').mockResolvedValue(undefined);
    await changeOwner('semantic_model', 's1', 'u1');
    expect(put).toHaveBeenCalledWith('/semantic-models/s1/access/owner', { userId: 'u1' });
    put.mockRestore();
    respond({ code: 'OWNER_NOT_ALLOWED', message: 'raw' }, { status: 422 });
    await expect(changeOwner('ontology', 'o1', 'u1')).rejects.not.toThrow('raw');
  });

  it('pages the groups and replaces the whole list of members', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(undefined);
    await getGroups({ q: '', page: 1, pageSize: 20 });
    expect(get.mock.calls[0][0]).toBe('/groups?page=1&pageSize=20');
    const put = vi.spyOn(api, 'put').mockResolvedValue(undefined);
    await setGroupMembers('g1', ['a', 'b']);
    expect(put).toHaveBeenCalledWith('/groups/g1/members', { memberIds: ['a', 'b'] });
  });
});
