import neo4j from 'neo4j-driver';
import { batchesOf, breather, deleteInBatches } from './neo-batch.util';

const collect = async <T>(batches: AsyncGenerator<T[]>) => {
  const out: T[][] = [];
  for await (const b of batches) out.push(b);
  return out;
};

describe('batchesOf', () => {
  it('cuts at the row limit and at the weight limit, and keeps the order', async () => {
    expect(await collect(batchesOf([1, 2, 3, 4, 5], { maxRows: 2 }))).toEqual([[1, 2], [3, 4], [5]]);
    expect(await collect(batchesOf([3, 3, 9, 1], { weigh: (n) => n, maxWeight: 6 }))).toEqual([[3, 3], [9], [1]]);
    expect(await collect(batchesOf([]))).toEqual([]);
  });
});

describe('breather', () => {
  it('pauses only once the slice is used up', async () => {
    expect(breather(10_000)()).toBeUndefined();
    await expect(breather(0)()).resolves.toBeUndefined();
  });
});

describe('deleteInBatches', () => {
  const store = (answers: unknown[]) => ({
    writeTransaction: jest.fn(async (work: any) => work({ run: async () => ({ records: [{ get: () => answers.shift() }] }) })),
  });

  it('goes on while batches are full', async () => {
    const neo = store([neo4j.int(1000), neo4j.int(1000), neo4j.int(0)]);
    expect(await deleteInBatches(neo as any, 'x', 'o')).toBe(2000);
    expect(neo.writeTransaction).toHaveBeenCalledTimes(3);
  });

  it('ends when no count comes back', async () => {
    const neo = { writeTransaction: jest.fn().mockResolvedValue(undefined) };
    expect(await deleteInBatches(neo as any, 'x', 'o')).toBe(0);
    expect(neo.writeTransaction).toHaveBeenCalledTimes(1);
  });
});
