import type { ItemAccess } from '../access/access.service';

/**
 * What a person who may only use a connection sees of it (#1378). An
 * allow-list: a new field is for the owner until it is added here. The host,
 * the account and the last test message tell where the data is and how Knecta
 * signs in.
 */
const FOR_USE = ['id', 'name', 'description', 'dbType', 'databaseName', 'capabilities', 'access'] as const;
type ForUse = (typeof FOR_USE)[number];

/** A connection as its reader may see it. Without `access` (taken away during the request) it is as with `use`. */
export function connectionFor<T extends { access: ItemAccess }>(connection: T): Pick<T, ForUse & keyof T> & Partial<T> {
  if ((connection.access as ItemAccess | undefined)?.level === 'owner') return connection;
  return Object.fromEntries(FOR_USE.filter((key) => key in connection).map((key) => [key, connection[key as keyof T]])) as Pick<T, ForUse & keyof T> & Partial<T>;
}
