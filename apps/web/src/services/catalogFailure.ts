/**
 * Words for the two catalog failures that have their own remedy (#1344),
 * shared by every screen that reads tables or columns from a data source.
 */
import { ApiError } from './api';

export const NO_WAREHOUSE_SENTENCE =
  'The SQL warehouse of the connection is not running or did not answer. Start it, or wait a few minutes if it is starting, then try again.';
export const UNITY_CATALOG_SENTENCE =
  'Knecta reads Databricks tables only from Unity Catalog, and these are not in it. Choose tables that are in Unity Catalog, or another connection.';

/** `no_warehouse` comes with 503 `CATALOG_UNAVAILABLE`, `unity_catalog_required` with 422 `SOURCE_NOT_DISCOVERABLE`; null for any other error. */
export function catalogFailureMessage(err: unknown): string | null {
  if (!(err instanceof ApiError) || (err.code !== 'CATALOG_UNAVAILABLE' && err.code !== 'SOURCE_NOT_DISCOVERABLE')) return null;
  const reason = (err.details as { reason?: unknown } | null | undefined)?.reason;
  if (reason === 'no_warehouse') return NO_WAREHOUSE_SENTENCE;
  return reason === 'unity_catalog_required' ? UNITY_CATALOG_SENTENCE : null;
}
