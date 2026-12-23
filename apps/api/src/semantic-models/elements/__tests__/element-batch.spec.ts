/** #533: the pure helpers that keep bulk writes set-based and within the parameter limit. */
import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BULK_TRANSACTION_OPTIONS,
  CREATE_CHUNK_SIZE,
  ID_CHUNK_SIZE,
  bulkTimeout,
  chunked,
  groupByData,
  isTransactionTimeout,
  runBulkTransaction,
} from '../element-batch';

const prismaError = (code: string) => new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'test' });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);

describe('chunked', () => {
  it('has the documented sizes, under the 32,767 bind parameter limit', () => {
    expect(ID_CHUNK_SIZE).toBe(5000);
    expect(CREATE_CHUNK_SIZE).toBe(1000);
    expect(BULK_TRANSACTION_OPTIONS).toEqual({ timeout: 60_000, maxWait: 10_000 });
  });

  it('gives no part for an empty list', () => {
    expect(chunked([])).toEqual([]);
  });

  it('keeps exactly 5000 in one part and splits 5001 in two, in order', () => {
    expect(chunked(ids(5000)).map((p) => p.length)).toEqual([5000]);
    const parts = chunked(ids(5001));
    expect(parts.map((p) => p.length)).toEqual([5000, 1]);
    expect(parts.flat()).toEqual(ids(5001));
  });

  it('takes a size', () => {
    expect(chunked([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('groupByData', () => {
  it('groups equal data, including an equal Date held by different objects', () => {
    const groups = groupByData([
      { id: 'a', data: { decidedAt: new Date(1000), reviewStatus: 'accepted' } },
      { id: 'b', data: { decidedAt: new Date(1000), reviewStatus: 'accepted' } },
      { id: 'c', data: { decidedAt: new Date(2000), reviewStatus: 'accepted' } },
    ]);
    expect(groups.map((g) => g.ids)).toEqual([['a', 'b'], ['c']]);
    expect(groups[0].data.decidedAt).toEqual(new Date(1000));
  });

  it('keeps DbNull, JsonNull, null and an absent key apart', () => {
    const groups = groupByData<Record<string, unknown>>([
      { id: 'absent', data: { inModel: true } },
      { id: 'db', data: { inModel: true, proposal: Prisma.DbNull } },
      { id: 'json', data: { inModel: true, proposal: Prisma.JsonNull } },
      { id: 'null', data: { inModel: true, proposal: null } },
      { id: 'db2', data: { inModel: true, proposal: Prisma.DbNull } },
    ]);
    expect(groups.map((g) => g.ids)).toEqual([['absent'], ['db', 'db2'], ['json'], ['null']]);
    // The sentinel itself goes to Prisma, not its grouping key
    expect(groups[1].data.proposal).toBe(Prisma.DbNull);
  });

  it('orders groups by first appearance and ids by arrival', () => {
    const groups = groupByData([
      { id: '1', data: { s: 'b' } },
      { id: '2', data: { s: 'a' } },
      { id: '3', data: { s: 'b' } },
      { id: '4', data: { s: 'a' } },
    ]);
    expect(groups).toEqual([
      { ids: ['1', '3'], data: { s: 'b' } },
      { ids: ['2', '4'], data: { s: 'a' } },
    ]);
    expect(groupByData([])).toEqual([]);
  });
});

describe('runBulkTransaction', () => {
  const runner = (error?: unknown) => ({
    $transaction: jest.fn(async (fn: (tx: any) => Promise<any>) => {
      if (error) throw error;
      return fn({});
    }),
  });

  it('runs with BULK_TRANSACTION_OPTIONS and returns the result', async () => {
    const prisma = runner();
    await expect(runBulkTransaction(prisma as any, async () => 7)).resolves.toBe(7);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), BULK_TRANSACTION_OPTIONS);
  });

  it('turns P2028 into 503 BULK_TIMEOUT', async () => {
    const error = await runBulkTransaction(runner(prismaError('P2028')) as any, async () => 1).catch((e) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(503);
    expect(error.getResponse()).toEqual(bulkTimeout().getResponse());
    expect(error.getResponse().code).toBe('BULK_TIMEOUT');
  });

  it('passes every other error through unchanged', async () => {
    for (const error of [prismaError('P2025'), new Error('P2028'), { code: 'P2028' }]) {
      expect(isTransactionTimeout(error)).toBe(false);
      await expect(runBulkTransaction(runner(error) as any, async () => 1)).rejects.toBe(error);
    }
  });
});
