import { Prisma } from '@prisma/client';
import { ACCESS_ITEMS, type AccessItemType } from './access-items';

/**
 * Parts of SQL that `AccessService` and the access review share. `alias` is the
 * name the query gives the table of the items: a constant of the code, never a value.
 */

/** The id of the owner of an item; always null for a type without owners. */
export const ownerIdOf = (type: AccessItemType, alias: string): Prisma.Sql => {
  const column = ACCESS_ITEMS[type].ownerColumn;
  return column ? Prisma.raw(`${alias}.${column}`) : Prisma.sql`NULL::uuid`;
};

/** Whether everyone may use an item without a grant. */
export const openToAll = (type: AccessItemType, alias: string): Prisma.Sql => {
  const column = ACCESS_ITEMS[type].openToAll;
  return column ? Prisma.raw(`${alias}.${column}`) : Prisma.sql`FALSE`;
};

/** The grants `ag` of an item, to go on with `AND`. */
export const grantsOf = (type: AccessItemType, alias: string): Prisma.Sql =>
  Prisma.sql`access_grants ag WHERE ag.${Prisma.raw(ACCESS_ITEMS[type].grantColumn)} = ${Prisma.raw(alias)}.id`;

/** `private`, `some` or `everyone`. */
export const sharedWith = (type: AccessItemType, alias: string): Prisma.Sql => Prisma.sql`CASE
  WHEN EXISTS (SELECT 1 FROM ${grantsOf(type, alias)} AND ag.subject = 'everyone') THEN 'everyone'
  WHEN EXISTS (SELECT 1 FROM ${grantsOf(type, alias)}) THEN 'some'
  ELSE 'private'
END`;
