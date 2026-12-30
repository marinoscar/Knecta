import { UnprocessableEntityException } from '@nestjs/common';
import { supportsDiscovery } from './drivers';

/** Why tables cannot be picked from a connection; `details.reason` of the 422. */
export type NotDiscoverableReason = 'not_tested' | 'no_discovery' | 'unity_catalog_required';

const MESSAGES: Record<NotDiscoverableReason, string> = {
  not_tested: 'The connection was never tested successfully. Test it first.',
  no_discovery: 'Knecta cannot list the tables of this type of connection yet.',
  unity_catalog_required: 'Knecta lists the tables of a Databricks connection from Unity Catalog. Unity Catalog is needed for this connection.',
};

/** 422 `SOURCE_NOT_DISCOVERABLE`, with `details: { connectionId, reason }`. */
export function sourceNotDiscoverable(connectionId: string, reason: NotDiscoverableReason): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'SOURCE_NOT_DISCOVERABLE',
    message: MESSAGES[reason],
    details: { connectionId, reason },
  });
}

/** Throws 422 `SOURCE_NOT_DISCOVERABLE` (`no_discovery`) when the connection's engine has no catalog Knecta can read. */
export function assertCanListTables(connection: { id: string; dbType: string }): void {
  if (!supportsDiscovery(connection.dbType)) throw sourceNotDiscoverable(connection.id, 'no_discovery');
}
