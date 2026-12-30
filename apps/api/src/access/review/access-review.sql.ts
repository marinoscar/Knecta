/**
 * The SQL of the access review (ACC.10, #1384): the items of a filter and every
 * way a person got to one. What a person reaches is not decided here: that
 * filter is `AccessService.sqlWhere`, and `test/access-review.pg.integration.spec.ts`
 * checks that the ways agree with it.
 */
import { Prisma } from '@prisma/client';
import { ROLES } from '../../common/constants/roles.constants';
import { ACCESS_ITEMS, ACCESS_ITEM_TYPES, type AccessItemType } from '../access-items';
import { ownerIdOf } from '../access-sql';

/** Types in the order of the review, what people ask on first: the reverse of what is built on what. */
const TYPE_ORDER = [...ACCESS_ITEM_TYPES].reverse();

export interface ItemRef {
  type: AccessItemType;
  id: string;
}

const union = (parts: Prisma.Sql[]): Prisma.Sql => Prisma.join(parts, ' UNION ALL ');

/** `type, rank, id, name, owner_id` of the items that match; `item` is the table inside `where`. */
export const itemsSql = (where: (type: AccessItemType) => Prisma.Sql, only?: AccessItemType): Prisma.Sql =>
  union(
    TYPE_ORDER.flatMap((type, rank) =>
      only && only !== type
        ? []
        : [
            Prisma.sql`SELECT ${type}::text AS type, ${rank}::int AS rank, item.id, item.name, ${ownerIdOf(type, 'item')} AS owner_id
              FROM ${Prisma.raw(ACCESS_ITEMS[type].table)} item WHERE ${where(type)}`,
          ],
    ),
  );

export const theseItems = (items: readonly ItemRef[]): Prisma.Sql =>
  itemsSql((type) => Prisma.sql`item.id = ANY(${items.filter((item) => item.type === type).map(({ id }) => id)}::uuid[])`);

export const ITEM_ORDER = Prisma.sql`items.rank, lower(items.name), items.id`;

/** The name of a user, the email for one without a name. */
export const nameOf = (alias: string): Prisma.Sql => {
  const user = Prisma.raw(alias);
  return Prisma.sql`coalesce(nullif(${user}.display_name, ''), nullif(${user}.provider_display_name, ''), ${user}.email)`;
};

const allGrants = union(
  ACCESS_ITEM_TYPES.map((type) => {
    const column = Prisma.raw(ACCESS_ITEMS[type].grantColumn);
    return Prisma.sql`SELECT ${type}::text AS type, ag.${column} AS item_id, ag.id, ag.subject::text AS subject, ag.user_id, ag.group_id,
      ag.level::text AS level, ag.created_at FROM access_grants ag WHERE ag.${column} IS NOT NULL`;
  }),
);

/** The people the review counts: active, and no administrator, who reaches everything. */
export const PEOPLE = Prisma.sql`
  SELECT u.id, ${nameOf('u')} AS name, u.email FROM users u
  WHERE u.is_active
    AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.name = ${ROLES.ADMIN})`;

/** `people`, `items` and `grants` (those of the items), to start a query with. */
export const withItems = (items: Prisma.Sql): Prisma.Sql => Prisma.sql`
  WITH people AS (${PEOPLE}),
    items AS (${items}),
    grants AS (SELECT ag.* FROM (${allGrants}) ag JOIN items ON items.type = ag.type AND items.id = ag.item_id)`;

/** One row per item, person and way, but for the grants to everyone. The person can be one the review leaves out. */
export const NAMED_WAYS = Prisma.sql`
  SELECT type, id AS item_id, owner_id AS user_id, 'owner' AS way, NULL::uuid AS group_id, NULL::text AS group_name, 'owner' AS level
  FROM items WHERE owner_id IS NOT NULL
  UNION ALL
  SELECT type, item_id, user_id, 'person', NULL, NULL, level FROM grants WHERE subject = 'user'
  UNION ALL
  SELECT g.type, g.item_id, m.user_id, 'group', g.group_id, ug.name, g.level
  FROM grants g JOIN user_groups ug ON ug.id = g.group_id JOIN user_group_members m ON m.group_id = g.group_id`;

/** The same for the grants to everyone: a row for each person. */
export const EVERYONE_WAYS = Prisma.sql`
  SELECT g.type, g.item_id, people.id, 'everyone', NULL::uuid, NULL::text, g.level FROM grants g CROSS JOIN people WHERE g.subject = 'everyone'`;
