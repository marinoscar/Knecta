import { ownedItemCounts } from './owned-item-counts';

describe('ownedItemCounts', () => {
  it('counts per person, 0 for one who owns nothing', async () => {
    const db = { $queryRaw: jest.fn().mockResolvedValue([{ ownerId: 'a', total: 3 }]) };
    await expect(ownedItemCounts(db as any, ['a', 'b'])).resolves.toEqual(new Map([['a', 3], ['b', 0]]));
  });

  it('reads nothing for nobody', async () => {
    const db = { $queryRaw: jest.fn() };
    await expect(ownedItemCounts(db as any, [])).resolves.toEqual(new Map());
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
