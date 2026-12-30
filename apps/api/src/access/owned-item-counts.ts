import { Prisma } from '@prisma/client';
import { ACCESS_ITEMS, ACCESS_ITEM_TYPES } from './access-items';
import { ownerIdOf } from './access-sql';

/** How many items of every type each of these people owns. A person without one is 0. */
export async function ownedItemCounts(db: Pick<Prisma.TransactionClient, '$queryRaw'>, userIds: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map(userIds.map((id) => [id, 0]));
  if (userIds.length === 0) return counts;
  const owners = ACCESS_ITEM_TYPES.filter((type) => ACCESS_ITEMS[type].ownerColumn).map(
    (type) => Prisma.sql`SELECT ${ownerIdOf(type, 'item')} AS owner_id FROM ${Prisma.raw(ACCESS_ITEMS[type].table)} item WHERE ${ownerIdOf(type, 'item')} = ANY(${[...userIds]}::uuid[])`,
  );
  const rows = await db.$queryRaw<{ ownerId: string; total: number }[]>`
    SELECT owner_id AS "ownerId", count(*)::int AS total FROM (${Prisma.join(owners, ' UNION ALL ')}) owned GROUP BY owner_id`;
  for (const { ownerId, total } of rows) counts.set(ownerId, total);
  return counts;
}
