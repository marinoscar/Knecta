import type { CatalogConnection } from '../../../services/catalog';

/** What a connection calls its two levels: a data lake has buckets or containers, and folders. */
export function levelWords(connection: Pick<CatalogConnection, 'kind' | 'dbType'> | undefined) {
  if (connection?.kind !== 'files') return { database: 'database', databases: 'databases', schema: 'schema', schemas: 'schemas' };
  const database = connection.dbType === 'azure_blob' ? 'container' : 'bucket';
  return { database, databases: `${database}s`, schema: 'folder', schemas: 'folders' };
}
