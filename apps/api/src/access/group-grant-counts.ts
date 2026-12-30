import type { Prisma, PrismaClient } from '@prisma/client';

type GrantCountDb = Pick<PrismaClient, 'accessGrant'> | Pick<Prisma.TransactionClient, 'accessGrant'>;

/**
 * How many items are shared with each of these groups. A group without a
 * grant is 0. It is here because only code under `access/` reads
 * `access_grants`.
 */
export async function groupGrantCounts(db: GrantCountDb, groupIds: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map(groupIds.map((id) => [id, 0]));
  if (groupIds.length === 0) return counts;
  const rows = await db.accessGrant.groupBy({ by: ['groupId'], where: { groupId: { in: [...groupIds] } }, _count: { _all: true } });
  for (const row of rows) if (row.groupId) counts.set(row.groupId, row._count._all);
  return counts;
}
