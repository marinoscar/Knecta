import { groupGrantCounts } from './group-grant-counts';

describe('groupGrantCounts', () => {
  const db = (rows: { groupId: string | null; _count: { _all: number } }[]) => ({ accessGrant: { groupBy: jest.fn().mockResolvedValue(rows) } });

  it('counts per group, 0 for a group without a grant', async () => {
    const mock = db([{ groupId: 'a', _count: { _all: 3 } }]);
    await expect(groupGrantCounts(mock as any, ['a', 'b'])).resolves.toEqual(new Map([['a', 3], ['b', 0]]));
    expect(mock.accessGrant.groupBy).toHaveBeenCalledWith({ by: ['groupId'], where: { groupId: { in: ['a', 'b'] } }, _count: { _all: true } });
  });

  it('adds no group for a row without one', async () => {
    await expect(groupGrantCounts(db([{ groupId: null, _count: { _all: 2 } }]) as any, ['a'])).resolves.toEqual(new Map([['a', 0]]));
  });

  it('reads nothing for no groups', async () => {
    const mock = db([]);
    await expect(groupGrantCounts(mock as any, [])).resolves.toEqual(new Map());
    expect(mock.accessGrant.groupBy).not.toHaveBeenCalled();
  });
});
