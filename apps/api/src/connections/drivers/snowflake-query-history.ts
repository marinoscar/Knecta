/**
 * The query history of a Snowflake account (#1349): the statements that read
 * it, and what a row becomes. Every text here is written by code; the names of
 * databases and logins are binds, and each statement passes the read-only
 * validator of the session (`SnowflakeSession.streamRows`).
 *
 * NOT VERIFIED on a real account: written from Snowflake's documentation.
 *
 * Two sources tell the history:
 * - `account`: the view `SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY`, a year of the
 *   whole account, some time after a statement ended. It needs a grant.
 * - `recent`: the function `INFORMATION_SCHEMA.QUERY_HISTORY`, seven days
 *   without a delay. A role sees the statements of others there only on
 *   warehouses it may monitor.
 *
 * Logged nowhere: a statement text and a login are content.
 */
import type { QueryHistoryStatement, QueryHistoryWindow } from './driver.interface';
import { quoteIdentifier } from './query-helpers';

/** The query tag of the sessions Knecta opens while query history is on (`session-tag.ts`), by which their statements are left out. */
export const KNECTA_QUERY_TAG = 'knecta';

export const ACCOUNT_HISTORY_DAYS = 365;
export const RECENT_HISTORY_DAYS = 7;

/**
 * How long after its end a statement is taken to be in the view. The
 * documentation says about 45 minutes at most; a read stops this long before
 * now, so that a statement that comes late is still read, and read once.
 */
export const ACCOUNT_HISTORY_SETTLE_MS = 2 * 60 * 60_000;
/** The function has no delay; the clocks of two machines differ a little. */
export const RECENT_HISTORY_SETTLE_MS = 60_000;

/** Most rows one call of the function gives, own statements and failed ones included. */
export const RECENT_HISTORY_CALL_LIMIT = 10_000;
/** The function refuses a time older than seven days, also when a call takes a while to start. */
const RECENT_HISTORY_MARGIN_MS = 5 * 60_000;

export interface HistoryStatement {
  sql: string;
  binds: string[];
}

/** An instant as a literal: only digits reach the text. */
const at = (time: number): string => `TO_TIMESTAMP_LTZ(${Math.trunc(time)}, 3)`;
const marks = (values: readonly string[]): string => values.map(() => '?').join(', ');

const ENDED = 'DATE_PART(EPOCH_MILLISECOND, END_TIME)';

/** Statements that ended well, read data, and that Knecta did not send itself. */
function wanted(window: QueryHistoryWindow, ownLogin: string | undefined): HistoryStatement {
  const logins = [...new Set([...window.excludeLogins, ...(ownLogin ? [ownLogin] : [])].map((l) => l.trim().toUpperCase()).filter(Boolean))];
  const conditions = [
    "UPPER(EXECUTION_STATUS) = 'SUCCESS'",
    "QUERY_TYPE = 'SELECT'",
    `(QUERY_TAG IS NULL OR QUERY_TAG <> '${KNECTA_QUERY_TAG}')`,
    // The name a person signs in with can differ from the name of the user, which the history holds
    'USER_NAME <> CURRENT_USER()',
    ...(logins.length > 0 ? [`UPPER(USER_NAME) NOT IN (${marks(logins)})`] : []),
    ...(window.databases.length > 0 ? [`UPPER(DATABASE_NAME) IN (${marks(window.databases)})`] : []),
  ];
  return { sql: conditions.join('\n  AND '), binds: [...logins, ...window.databases.map((d) => d.toUpperCase())] };
}

const ACCOUNT_VIEW = 'SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY';
const accountRange = ({ since, until }: QueryHistoryWindow) => `END_TIME >= ${at(since.getTime())}\n  AND END_TIME < ${at(until.getTime())}`;

/** The function, with the newest statements that ended between two times. Its limit counts before any condition. */
const recentCall = (database: string, since: number, until: number): string =>
  `TABLE(${quoteIdentifier(database, { database })}.INFORMATION_SCHEMA.QUERY_HISTORY(` +
  `END_TIME_RANGE_START => ${at(since)}, END_TIME_RANGE_END => ${at(until)}, RESULT_LIMIT => ${RECENT_HISTORY_CALL_LIMIT}))`;

export const recentStart = (since: Date, now = Date.now()): number => Math.max(since.getTime(), now - RECENT_HISTORY_DAYS * 86_400_000 + RECENT_HISTORY_MARGIN_MS);

/** Whether the login may read the view: a row, none, or an error. */
export const accountProbe = (): HistoryStatement => ({ sql: `SELECT 1 AS "readable"\nFROM ${ACCOUNT_VIEW}\nLIMIT 1`, binds: [] });

export function accountCount(window: QueryHistoryWindow, ownLogin: string | undefined): HistoryStatement {
  const { sql, binds } = wanted(window, ownLogin);
  return {
    sql: `SELECT COUNT(*) AS "queries", COUNT(DISTINCT USER_NAME) AS "people", COUNT(*) AS "seen"\nFROM ${ACCOUNT_VIEW}\nWHERE ${accountRange(window)}\n  AND ${sql}`,
    binds,
  };
}

/** Of the newest `RECENT_HISTORY_CALL_LIMIT` statements of the window. */
export function recentCount(database: string, window: QueryHistoryWindow, ownLogin: string | undefined): HistoryStatement {
  const { sql, binds } = wanted(window, ownLogin);
  return {
    sql: `SELECT COUNT_IF("wanted") AS "queries", COUNT(DISTINCT IFF("wanted", USER_NAME, NULL)) AS "people", COUNT(*) AS "seen"
FROM (
  SELECT USER_NAME, COALESCE(${sql}, FALSE) AS "wanted"
  FROM ${recentCall(database, recentStart(window.since), window.until.getTime())}
)`,
    binds,
  };
}

/** Text over the limit stays in the warehouse: its row says only that there was one. */
const text = (maxTextLength: number) => `IFF(LENGTH(QUERY_TEXT) <= ${Math.trunc(maxTextLength)}, QUERY_TEXT, NULL)`;

export function accountRead(window: QueryHistoryWindow, ownLogin: string | undefined, limit: number, maxTextLength: number): HistoryStatement {
  const { sql, binds } = wanted(window, ownLogin);
  return {
    sql: `SELECT TRUE AS "wanted", ${ENDED} AS "endedAt", DATABASE_NAME AS "database", SCHEMA_NAME AS "schema", USER_NAME AS "login", ${text(maxTextLength)} AS "text"
FROM ${ACCOUNT_VIEW}
WHERE ${accountRange(window)}
  AND ${sql}
ORDER BY END_TIME DESC
LIMIT ${Math.trunc(limit)}`,
    binds,
  };
}

/** One call of the function, newest first. Of a statement that is not wanted only the time it ended is read: the call may have stopped at its limit, and the next one goes on from the oldest. */
export function recentRead(database: string, window: QueryHistoryWindow, ownLogin: string | undefined, until: number, maxTextLength: number): HistoryStatement {
  const { sql, binds } = wanted(window, ownLogin);
  const only = (column: string) => `IFF("wanted", ${column}, NULL)`;
  return {
    sql: `SELECT "wanted", "endedAt", ${only('DATABASE_NAME')} AS "database", ${only('SCHEMA_NAME')} AS "schema", ${only('USER_NAME')} AS "login", ${only(text(maxTextLength))} AS "text"
FROM (
  SELECT COALESCE(${sql}, FALSE) AS "wanted", ${ENDED} AS "endedAt", DATABASE_NAME, SCHEMA_NAME, USER_NAME, QUERY_TEXT
  FROM ${recentCall(database, recentStart(window.since), until)}
)
ORDER BY "endedAt" DESC`,
    binds,
  };
}

/** A row as the caller gets it: the login is hashed here and goes no further. */
export function historyStatement(row: Record<string, unknown>, hash: (login: string) => string): QueryHistoryStatement {
  const name = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
  const login = name(row['login']);
  return {
    endedAt: new Date(Number(row['endedAt'])),
    database: name(row['database']),
    schema: name(row['schema']),
    loginHash: login && hash(login),
    text: name(row['text']),
  };
}

/** What an administrator runs so that the login may read the view. Shown to a person; Knecta never runs it. */
export function historyGrant(role: string | undefined): string {
  const name = !role ? '<ROLE OF THE CONNECTION>' : /^[A-Za-z_][A-Za-z0-9_$]*$/.test(role) ? role.toUpperCase() : `"${role.replace(/^"([\s\S]*)"$/, '$1').replace(/""/g, '"').replace(/"/g, '""')}"`;
  return `USE ROLE ACCOUNTADMIN;\nGRANT DATABASE ROLE SNOWFLAKE.GOVERNANCE_VIEWER TO ROLE ${name};`;
}
