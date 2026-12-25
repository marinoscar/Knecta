import type { PrismaService } from '../../../prisma/prisma.service';
import { countRows, deleteRows, type RowTable } from '../row-batches';

/** A table of rows by owner, deleted `batch` at a time. */
function table(name: string, ids: string[], log: string[], batch = 2): RowTable & { rows: string[] } {
  const rows = [...ids];
  return {
    rows,
    count: async () => rows.length,
    ids: async () => rows.slice(0, batch).map((id) => ({ id })),
    remove: async (_prisma, { in: chosen }) => {
      log.push(`${name}:${chosen.join(',')}`);
      for (const id of chosen) rows.splice(rows.indexOf(id), 1);
      return { count: chosen.length };
    },
  };
}

const prisma = {} as PrismaService;

describe('row batches', () => {
  it('counts the rows of all tables', async () => {
    expect(await countRows([table('a', ['1', '2'], []), table('b', ['3'], [])], prisma, 'owner')).toBe(3);
    expect(await countRows([], prisma, 'owner')).toBe(0);
  });

  it('deletes table by table in batches, asking before each and reporting what went', async () => {
    const log: string[] = [];
    const tables = [table('a', ['1', '2', '3'], log), table('b', ['4'], log)];

    await deleteRows(tables, prisma, 'owner', {
      beforeBatch: async () => void log.push('prove'),
      onProgress: (count) => log.push(`+${count}`),
    });

    // The last proof of each table finds nothing left
    expect(log).toEqual(['prove', 'a:1,2', '+2', 'prove', 'a:3', '+1', 'prove', 'prove', 'b:4', '+1', 'prove']);
    expect(tables.map((t) => t.rows)).toEqual([[], []]);
  });

  it('deletes nothing more once the proof fails, and goes on from there when run again', async () => {
    const log: string[] = [];
    const only = table('a', ['1', '2', '3'], log);
    let proofs = 0;
    const lost = new Error('lost');

    await expect(
      deleteRows([only], prisma, 'owner', {
        beforeBatch: async () => {
          if (++proofs === 2) throw lost;
        },
        onProgress: () => undefined,
      }),
    ).rejects.toBe(lost);
    expect(only.rows).toEqual(['3']);

    await deleteRows([only], prisma, 'owner', { beforeBatch: async () => undefined, onProgress: () => undefined });
    expect(only.rows).toEqual([]);
  });
});
