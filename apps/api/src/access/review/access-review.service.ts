import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { escapeLike } from '../../common/utils/like';
import { totalPagesOf } from '../../common/utils/paging';
import { PrismaService } from '../../prisma/prisma.service';
import { isAdministrator, type PersonActor } from '../access-actor';
import { ACCESS_ITEMS, type AccessItemType } from '../access-items';
import { AccessService } from '../access.service';
import { grantsOf, ownerIdOf, sharedWith } from '../access-sql';
import { NO_OWNER, type AccessReviewFilters, type AccessReviewQuery } from './access-review.dto';
import { ITEM_ORDER, NAMED_WAYS, PEOPLE, itemsSql, nameOf, theseItems, withItems, type ItemRef } from './access-review.sql';

/** Grants a row shows. */
const GRANTS_SHOWN = 5;

export interface ReviewGrant {
  id: string;
  subject: { kind: 'user' | 'group'; id: string; name: string; detail: string | number };
  level: 'use' | 'edit';
}

export interface ReviewItem extends ItemRef {
  name: string;
  owner: { id: string; displayName: string } | null;
  everyone: 'use' | 'edit' | null;
  grants: ReviewGrant[];
  grantCount: number;
  peopleCount: number;
}

/** Whose access is asked for. An administrator reaches everything, and is in no way of the review. */
export type ReviewSubject = { kind: 'group'; id: string } | { kind: 'user'; id: string; administrator: boolean };

interface GrantRow {
  type: AccessItemType;
  itemId: string;
  id: string;
  kind: 'user' | 'group';
  subjectId: string;
  name: string;
  email: string | null;
  members: number | null;
  level: 'use' | 'edit';
  total: number;
}

const keyOf = ({ type, id }: ItemRef) => `${type}:${id}`;

/** Who can reach what, for administrators (ACC.10, #1384; docs/specs/ACCESS-CONTROL.md, "Access review API"). */
@Injectable()
export class AccessReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  async review({ page, pageSize, ...filters }: AccessReviewQuery) {
    const { items } = await this.select(filters);
    const [refs, [{ total }]] = await Promise.all([
      this.prisma.$queryRaw<ItemRef[]>`SELECT type, id FROM (${items}) items ORDER BY ${ITEM_ORDER} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.prisma.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${items}) items`,
    ]);
    return { items: await this.describe(refs), total, page, pageSize, totalPages: totalPagesOf(total, pageSize) };
  }

  /** The items of a filter, as SQL, and whose access was asked for. */
  async select({ q, type, ownerId, subjectKind, subjectId, shared }: AccessReviewFilters): Promise<{ items: Prisma.Sql; subject: ReviewSubject | null }> {
    const person = subjectKind === 'user' && subjectId ? await this.activePerson(subjectId) : null;

    const reached = (of: AccessItemType): Prisma.Sql => {
      if (subjectKind === 'group') return Prisma.sql`EXISTS (SELECT 1 FROM ${grantsOf(of, 'item')} AND ag.group_id = ${subjectId}::uuid)`;
      // Someone unknown or disabled reaches nothing
      return person ? this.access.sqlWhere(person, of, 'item') : Prisma.sql`FALSE`;
    };
    const owned = (of: AccessItemType): Prisma.Sql => {
      if (ownerId !== NO_OWNER) return Prisma.sql`${ownerIdOf(of, 'item')} = ${ownerId}::uuid`;
      // A type nobody owns misses no owner
      return ACCESS_ITEMS[of].ownerColumn ? Prisma.sql`${ownerIdOf(of, 'item')} IS NULL` : Prisma.sql`FALSE`;
    };
    const items = itemsSql((of) => {
      const conditions = [Prisma.sql`TRUE`];
      if (q) conditions.push(Prisma.sql`item.name ILIKE ${`%${escapeLike(q)}%`}`);
      if (ownerId) conditions.push(owned(of));
      if (shared) conditions.push(Prisma.sql`${sharedWith(of, 'item')} = ${shared}`);
      if (subjectKind) conditions.push(reached(of));
      return Prisma.join(conditions, ' AND ');
    }, type);

    let subject: ReviewSubject | null = null;
    if (subjectId) subject = subjectKind === 'group' ? { kind: 'group', id: subjectId } : { kind: 'user', id: subjectId, administrator: !!person && isAdministrator(person) };
    return { items, subject };
  }

  /** The people the review counts. */
  async countPeople(): Promise<number> {
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${PEOPLE}) people`;
    return total;
  }

  private async activePerson(id: string): Promise<PersonActor | null> {
    const user = await this.prisma.user.findUnique({ where: { id }, select: { isActive: true, userRoles: { select: { role: { select: { name: true } } } } } });
    return user?.isActive ? { id, roles: user.userRoles.map(({ role }) => role.name) } : null;
  }

  /** The rows of one page, in its order. An item deleted since then is left out. */
  private async describe(refs: readonly ItemRef[]): Promise<ReviewItem[]> {
    if (refs.length === 0) return [];
    const start = withItems(theseItems(refs));
    const [items, grants, everybody] = await Promise.all([
      this.prisma.$queryRaw<(ItemRef & Pick<ReviewItem, 'name' | 'everyone'> & { ownerId: string | null; ownerName: string | null; people: number })[]>`
        ${start}
        SELECT items.type, items.id, items.name, owner.id AS "ownerId", ${nameOf('owner')} AS "ownerName",
          (SELECT max(g.level) FROM grants g WHERE g.type = items.type AND g.item_id = items.id AND g.subject = 'everyone') AS everyone,
          coalesce(reached.people, 0) AS people
        FROM items
        LEFT JOIN users owner ON owner.id = items.owner_id
        LEFT JOIN (
          SELECT ways.type, ways.item_id, count(DISTINCT ways.user_id)::int AS people
          FROM (${NAMED_WAYS}) ways JOIN people ON people.id = ways.user_id
          GROUP BY ways.type, ways.item_id
        ) reached ON reached.type = items.type AND reached.item_id = items.id`,
      this.prisma.$queryRaw<GrantRow[]>`
        ${start}
        SELECT g.type, g.item_id AS "itemId", g.id, g.subject AS kind, coalesce(u.id, ug.id) AS "subjectId",
          coalesce(ug.name, ${nameOf('u')}) AS name, u.email,
          (SELECT count(*)::int FROM user_group_members m WHERE m.group_id = ug.id) AS members, g.level, g.total
        FROM (
          SELECT grants.*, row_number() OVER (PARTITION BY type, item_id ORDER BY created_at, id) AS place,
            count(*) OVER (PARTITION BY type, item_id)::int AS total
          FROM grants WHERE subject <> 'everyone'
        ) g
        LEFT JOIN users u ON u.id = g.user_id
        LEFT JOIN user_groups ug ON ug.id = g.group_id
        WHERE g.place <= ${GRANTS_SHOWN}
        ORDER BY g.place`,
      this.countPeople(),
    ]);
    const byKey = new Map(items.map((item) => [keyOf(item), item]));
    return refs.flatMap((ref) => {
      const item = byKey.get(keyOf(ref));
      if (!item) return [];
      const own = grants.filter((grant) => grant.type === ref.type && grant.itemId === ref.id);
      return [
        {
          type: item.type,
          id: item.id,
          name: item.name,
          owner: item.ownerId ? { id: item.ownerId, displayName: item.ownerName ?? '' } : null,
          everyone: item.everyone,
          grants: own.map(({ id, kind, subjectId, name, email, members, level }) => ({
            id,
            subject: { kind, id: subjectId, name, detail: (kind === 'user' ? email : members) ?? '' },
            level,
          })),
          grantCount: own[0]?.total ?? 0,
          peopleCount: item.everyone ? everybody : item.people,
        },
      ];
    });
  }
}
