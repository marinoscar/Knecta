import type { PrismaService } from '../../prisma/prisma.service';

/** Rows per transaction. */
export const DELETE_BATCH_ROWS = 1000;

/** What a job that deletes rows does around a batch. */
export interface DeleteHooks {
  /** Before every batch; throws when the job is no longer this worker's. */
  beforeBatch: () => Promise<void>;
  onProgress: (deleted: number) => void;
}

/** The rows of one kind that belong to an owner, by its id. */
export interface RowTable {
  count(prisma: PrismaService, ownerId: string): Promise<number>;
  /** The next batch. */
  ids(prisma: PrismaService, ownerId: string): Promise<{ id: string }[]>;
  remove(prisma: PrismaService, id: { in: string[] }): Promise<{ count: number }>;
}

export async function countRows(tables: readonly RowTable[], prisma: PrismaService, ownerId: string): Promise<number> {
  let sum = 0;
  for (const table of tables) sum += await table.count(prisma, ownerId);
  return sum;
}

/** Deletes them all, table by table, one batch per transaction. */
export async function deleteRows(tables: readonly RowTable[], prisma: PrismaService, ownerId: string, hooks: DeleteHooks): Promise<void> {
  for (const table of tables) {
    for (;;) {
      await hooks.beforeBatch();
      const rows = await table.ids(prisma, ownerId);
      if (rows.length === 0) break;
      hooks.onProgress((await table.remove(prisma, { in: rows.map((r) => r.id) })).count);
    }
  }
}
