import type { ItemAccess } from '../access/access.service';

/**
 * What a person who may only use a connection sees of it (#1378). An
 * allow-list: a new field is for the owner until it is added here. The host,
 * the account and the last test message tell where the data is and how Knecta
 * signs in.
 */
const FOR_USE = ['id', 'name', 'description', 'dbType', 'databaseName', 'capabilities', 'access'] as const;
type ForUse = (typeof FOR_USE)[number];

/**
 * What an owner who is no administrator sees more of a connection that a data
 * import made: not the account, bucket, folder and host of Knecta's own
 * storage, nor the last test message, which can name them.
 */
const FOR_IMPORT_OWNER = [...FOR_USE, 'hasCredential', 'lastTestedAt', 'lastTestResult', 'createdAt', 'updatedAt', 'createdByUserId'] as const;

/**
 * A connection as its reader may see it. Without `access` (taken away during the
 * request) it is as with `use`. `ownStorage`: it signs in to Knecta's own
 * storage, and the reader is no administrator.
 */
export function connectionFor<T extends { access: ItemAccess }>(connection: T, ownStorage: boolean): Pick<T, ForUse & keyof T> & Partial<T> {
  const owner = (connection.access as ItemAccess | undefined)?.level === 'owner';
  if (owner && !ownStorage) return connection;
  const shown: readonly string[] = owner ? FOR_IMPORT_OWNER : FOR_USE;
  return Object.fromEntries(shown.filter((key) => key in connection).map((key) => [key, connection[key as keyof T]])) as Pick<T, ForUse & keyof T> & Partial<T>;
}
