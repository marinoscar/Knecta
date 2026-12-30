/**
 * The query history of a connection (SCE.15, #1349): whether Knecta may read
 * it, and the settings a person with `connections:write` keeps for it. Counts
 * only: never the text of a query. The logins to leave out come only to who may
 * change them.
 */
import { api } from './api';
import { hasErrorCode, QUERY_HISTORY_DISABLED, QUERY_HISTORY_NOT_SUPPORTED } from './errorCodes';

/** `unknown`: the data source did not answer, or was not asked as `available` is false. */
export type QueryHistoryAccess = 'yes' | 'needs_permission' | 'not_supported' | 'unknown';

export interface QueryHistorySummary {
  queries: number;
  people: number;
  days: number;
}

export interface ConnectionQueryHistory {
  supported: boolean;
  access: QueryHistoryAccess;
  /** The most days this login can look back. */
  windowDays: number | null;
  /** The switch of an administrator. Off: nobody can use query history. */
  available: boolean;
  enabled: boolean;
  days: number;
  /** Null without `connections:write`. */
  excludeLogins: string[] | null;
  /** With `needs_permission`: what an administrator of the data source runs. Shown, never run by Knecta. */
  grantSql: string | null;
  /** Only while it is on and can be read. */
  summary: QueryHistorySummary | null;
}

export interface QueryHistorySettings {
  enabled: boolean;
  days: number;
  excludeLogins: string[];
}

export const HISTORY_DAYS_RANGE = { min: 7, max: 365 } as const;
export const MAX_EXCLUDED_LOGINS = 100;
export const MAX_LOGIN_LENGTH = 256;

const pathOf = (connectionId: string) => `/connections/${encodeURIComponent(connectionId)}/query-history`;

export function getQueryHistory(connectionId: string): Promise<ConnectionQueryHistory> {
  return api.get<ConnectionQueryHistory>(pathOf(connectionId));
}

/** Stores all three settings and answers as `getQueryHistory` (`connections:write`, a web session). */
export function saveQueryHistory(connectionId: string, settings: QueryHistorySettings): Promise<ConnectionQueryHistory> {
  return api.put<ConnectionQueryHistory>(pathOf(connectionId), settings);
}

/** Words for settings that were not saved. */
export function queryHistoryErrorMessage(err: unknown): string {
  if (hasErrorCode(err, QUERY_HISTORY_DISABLED)) return 'An administrator switched query history off for all connections.';
  if (hasErrorCode(err, QUERY_HISTORY_NOT_SUPPORTED)) return 'Query history is not available for this type of connection yet.';
  return err instanceof Error && err.message ? err.message : 'The query history settings could not be saved';
}
