/**
 * The query history of Snowflake (#1349): the exact statements and binds, the
 * session tag, the limits of a read and what leaves the driver. The SDK is a
 * fake; nothing here was run on a real account.
 */
interface Executed {
  sqlText: string;
  binds?: unknown[];
}

const executed: Executed[] = [];
/** The rows of a history statement, or an error. */
let history: (sql: string) => Array<Record<string, unknown>> | Error = () => [];
/** What `SHOW PARAMETERS LIKE 'QUERY_TAG'` answers. */
let ownTag = '';
let tagError = false;
let tagHangs = false;
/** Time before each streamed row. */
let slowRowMs = 0;
let open = 0;
let cancelled = 0;
let failRunning: ((error: Error) => void) | null = null;

function connection() {
  const conn = {
    connect: (cb: (err: Error | null, c: unknown) => void) => {
      open++;
      cb(null, conn);
    },
    destroy: (cb: (err: Error | null) => void) => {
      open--;
      cb(null);
    },
    isUp: () => true,
    execute: ({ sqlText, binds, complete }: Executed & { complete: (err: Error | null, stmt: unknown, rows?: unknown[]) => void }) => {
      executed.push({ sqlText, ...(binds ? { binds } : {}) });
      let rows: Array<Record<string, unknown>> = [];
      const statement = {
        getColumns: () => [],
        getNumRows: () => rows.length,
        cancel: (cb: (err: Error | null) => void) => {
          cancelled++;
          failRunning?.(new Error('SQL execution canceled'));
          cb(null);
        },
        streamRows: ({ start, end }: { start: number; end: number }) =>
          (async function* () {
            for (const row of rows.slice(start, end + 1)) {
              if (slowRowMs) {
                await new Promise<void>((resolve, reject) => {
                  failRunning = reject;
                  setTimeout(resolve, slowRowMs);
                });
              }
              yield row;
            }
          })(),
      };
      const done = (error: Error | null, answer?: Array<Record<string, unknown>>) => complete(error, statement, answer);
      if (sqlText.startsWith('SHOW PARAMETERS')) {
        if (!tagHangs) done(null, [{ value: ownTag }]);
      } else if (sqlText.startsWith('ALTER SESSION')) {
        done(tagError && sqlText.includes('QUERY_TAG') ? new Error('Insufficient privileges') : null, []);
      } else {
        const answer = history(sqlText);
        if (answer instanceof Error) done(answer);
        else {
          rows = answer;
          done(null);
        }
      }
      return statement;
    },
  };
  return conn;
}

jest.mock('snowflake-sdk', () => ({ createConnection: () => connection() }));

import { randomBytes } from 'crypto';
import type { ConnectionParams, QueryHistoryOptions, QueryHistoryRequest, QueryHistoryStatement, QueryHistoryWindow } from '../driver.interface';
import { loginHasher } from '../login-hash';
import { askBeforeTagging, stopTagging } from '../session-tag';
import { ACCOUNT_HISTORY_SETTLE_MS, historyGrant, recentStart } from '../snowflake-query-history';
import { SnowflakeDriver } from '../snowflake.driver';
import { NoWarehouseError } from '../warehouse-error';

const DAY = 86_400_000;
const params: ConnectionParams = {
  host: 'acme.snowflakecomputing.com',
  port: 443,
  useSsl: true,
  databaseName: 'SALES',
  username: 'knecta_reader',
  password: randomBytes(16).toString('base64'),
  options: { account: 'acme', warehouse: 'WH', role: 'knecta_role' },
};
const SINCE = new Date('2026-12-01T00:00:00.000Z');
const UNTIL = new Date('2026-12-28T12:00:00.000Z');
const window: QueryHistoryWindow = { source: 'account', since: SINCE, until: UNTIL, databases: ['Sales', 'crm'], excludeLogins: ['etl_noche', ' ETL_NOCHE ', "x' OR 1=1 --"] };
const request: QueryHistoryRequest = { ...window, limit: 1000, maxTextLength: 50_000, maxCharacters: 1e9 };
const options: QueryHistoryOptions = { timeoutMs: 60_000 };

const sent = () => executed.filter((e) => !e.sqlText.startsWith('ALTER SESSION SET STATEMENT_TIMEOUT'));
const row = (endedAt: number, more: Record<string, unknown> = {}) => ({ wanted: true, endedAt, database: 'SALES', schema: 'PUBLIC', login: 'MARA_QUIROS', text: 'select 1', ...more });
const pagesOf = async (r: Partial<QueryHistoryRequest> = {}, o: Partial<QueryHistoryOptions> = {}) => {
  const pages: QueryHistoryStatement[][] = [];
  for await (const page of new SnowflakeDriver().readQueryHistory(params, { ...request, ...r }, { ...options, ...o })) pages.push(page);
  return pages;
};

const EXCLUDED = `UPPER(EXECUTION_STATUS) = 'SUCCESS'
  AND QUERY_TYPE = 'SELECT'
  AND (QUERY_TAG IS NULL OR QUERY_TAG <> 'knecta')
  AND USER_NAME <> CURRENT_USER()
  AND UPPER(USER_NAME) NOT IN (?, ?, ?)
  AND UPPER(DATABASE_NAME) IN (?, ?)`;
/** The excluded logins once each in capitals, then the login of the connection, then the databases. */
const BINDS = ['ETL_NOCHE', "X' OR 1=1 --", 'KNECTA_READER', 'SALES', 'CRM'];
const RANGE = `END_TIME >= TO_TIMESTAMP_LTZ(${SINCE.getTime()}, 3)
  AND END_TIME < TO_TIMESTAMP_LTZ(${UNTIL.getTime()}, 3)`;

describe('Snowflake query history (#1349)', () => {
  const KEY = process.env.ENCRYPTION_KEY;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });
  afterAll(() => {
    if (KEY === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = KEY;
  });
  beforeEach(() => {
    executed.length = 0;
    history = () => [];
    ownTag = '';
    tagError = false;
    tagHangs = false;
    slowRowMs = 0;
    cancelled = 0;
    open = 0;
    failRunning = null;
  });

  describe('the statements', () => {
    it('reads the account view: what a person typed is a bind, only digits of the times reach the text', async () => {
      await pagesOf();

      expect(sent()).toEqual([
        {
          sqlText: `SELECT TRUE AS "wanted", DATE_PART(EPOCH_MILLISECOND, END_TIME) AS "endedAt", DATABASE_NAME AS "database", SCHEMA_NAME AS "schema", USER_NAME AS "login", IFF(LENGTH(QUERY_TEXT) <= 50000, QUERY_TEXT, NULL) AS "text"
FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
WHERE ${RANGE}
  AND ${EXCLUDED}
ORDER BY END_TIME DESC
LIMIT 1000`,
          binds: BINDS,
        },
      ]);
    });

    it('counts the account view with the same conditions', async () => {
      history = () => [{ queries: 12, people: 3, seen: 12 }];

      await expect(new SnowflakeDriver().countQueryHistory(params, window, options)).resolves.toEqual({ queries: 12, people: 3, isExact: true });
      expect(sent()).toEqual([
        {
          sqlText: `SELECT COUNT(*) AS "queries", COUNT(DISTINCT USER_NAME) AS "people", COUNT(*) AS "seen"
FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
WHERE ${RANGE}
  AND ${EXCLUDED}`,
          binds: BINDS,
        },
      ]);
    });

    it('counts and reads the recent function of a quoted database, at most 10,000 newest rows', async () => {
      const now = Date.now();
      const recent: QueryHistoryWindow = { ...window, source: 'recent', since: new Date(now - DAY), until: new Date(now), databases: [], excludeLogins: [] };
      history = () => [{ queries: 1, people: 1, seen: 10_000 }];
      const call = `TABLE("SALES".INFORMATION_SCHEMA.QUERY_HISTORY(END_TIME_RANGE_START => TO_TIMESTAMP_LTZ(${now - DAY}, 3), END_TIME_RANGE_END => TO_TIMESTAMP_LTZ(${now}, 3), RESULT_LIMIT => 10000))`;
      const conditions = `UPPER(EXECUTION_STATUS) = 'SUCCESS'
  AND QUERY_TYPE = 'SELECT'
  AND (QUERY_TAG IS NULL OR QUERY_TAG <> 'knecta')
  AND USER_NAME <> CURRENT_USER()
  AND UPPER(USER_NAME) NOT IN (?)`;

      // A call that stopped at its limit did not count everything
      await expect(new SnowflakeDriver().countQueryHistory(params, recent, options)).resolves.toEqual({ queries: 1, people: 1, isExact: false });
      expect(sent()[0]).toEqual({
        sqlText: `SELECT COUNT_IF("wanted") AS "queries", COUNT(DISTINCT IFF("wanted", USER_NAME, NULL)) AS "people", COUNT(*) AS "seen"
FROM (
  SELECT USER_NAME, COALESCE(${conditions}, FALSE) AS "wanted"
  FROM ${call}
)`,
        binds: ['KNECTA_READER'],
      });

      executed.length = 0;
      history = () => [];
      await pagesOf(recent);
      expect(sent()[0].sqlText).toBe(`SELECT "wanted", "endedAt", IFF("wanted", DATABASE_NAME, NULL) AS "database", IFF("wanted", SCHEMA_NAME, NULL) AS "schema", IFF("wanted", USER_NAME, NULL) AS "login", IFF("wanted", IFF(LENGTH(QUERY_TEXT) <= 50000, QUERY_TEXT, NULL), NULL) AS "text"
FROM (
  SELECT COALESCE(${conditions}, FALSE) AS "wanted", DATE_PART(EPOCH_MILLISECOND, END_TIME) AS "endedAt", DATABASE_NAME, SCHEMA_NAME, USER_NAME, QUERY_TEXT
  FROM ${call}
)
ORDER BY "endedAt" DESC`);
    });

    it('never asks the function for more than the seven days it keeps', () => {
      const now = 1_800_000_000_000;

      expect(recentStart(new Date(now - 90 * DAY), now)).toBe(now - 7 * DAY + 5 * 60_000);
      expect(recentStart(new Date(now - DAY), now)).toBe(now - DAY);
    });

    it('shows the grant for the role of the connection, quoted where it must be', () => {
      const of = (role?: string) => historyGrant(role).split('TO ROLE ')[1];

      expect(historyGrant('knecta_role')).toBe('USE ROLE ACCOUNTADMIN;\nGRANT DATABASE ROLE SNOWFLAKE.GOVERNANCE_VIEWER TO ROLE KNECTA_ROLE;');
      expect(of()).toBe('<ROLE OF THE CONNECTION>;');
      expect(of('Read Only')).toBe('"Read Only";');
      expect(of('a"; DROP ROLE x; --')).toBe('"a""; DROP ROLE x; --";');
    });
  });

  describe('the session tag', () => {
    const access = () => new SnowflakeDriver().queryHistoryAccess(params, options);
    const tags = () => executed.map((e) => e.sqlText).filter((sql) => /QUERY_TAG'|SET QUERY_TAG/.test(sql));
    const SHOW = "SHOW PARAMETERS LIKE 'QUERY_TAG' IN SESSION";
    const SET = "ALTER SESSION SET QUERY_TAG = 'knecta'";
    let isOn: () => Promise<boolean>;

    const ask = (answer: () => Promise<boolean>) => {
      isOn = answer;
      askBeforeTagging(answer);
    };
    afterEach(() => stopTagging(isOn));

    it('sends nothing more when nobody says query history is on, or the question fails', async () => {
      await access();
      ask(async () => false);
      await access();
      stopTagging(isOn);
      ask(async () => {
        throw new Error('no database');
      });
      await access();

      expect(tags()).toEqual([]);
    });

    it('marks a new session when it is on, and stops with whoever asked for it', async () => {
      ask(async () => true);
      await access();
      expect(tags()).toEqual([SHOW, SET]);

      executed.length = 0;
      stopTagging(async () => true); // another application of the process
      await access();
      expect(tags()).toEqual([SHOW, SET]);
    });

    it('keeps a tag that is there, and works when the tag is refused', async () => {
      ask(async () => true);
      ownTag = 'cost-centre';
      await access();
      expect(tags()).toEqual([SHOW]);

      executed.length = 0;
      ownTag = '';
      tagError = true;
      await expect(access()).resolves.toMatchObject({ access: 'yes' });
      expect(tags()).toEqual([SHOW, SET]);
    });

    it('does not wait more than five seconds for it', async () => {
      ask(async () => true);
      tagHangs = true;
      jest.useFakeTimers();
      try {
        const answer = access();
        await jest.advanceTimersByTimeAsync(5_000);
        await expect(answer).resolves.toMatchObject({ access: 'yes' });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('access', () => {
    const access = (p: ConnectionParams = params) => new SnowflakeDriver().queryHistoryAccess(p, options);
    const refused = new Error("SQL compilation error: Object 'SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY' does not exist or not authorized.");
    Object.assign(refused, { code: '002003' });

    it('is a year of the account when the login may read the view', async () => {
      await expect(access()).resolves.toEqual({ access: 'yes', source: 'account', windowDays: 365, settleMs: ACCOUNT_HISTORY_SETTLE_MS });
      expect(sent()).toEqual([{ sqlText: 'SELECT 1 AS "readable"\nFROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY\nLIMIT 1' }]);
      expect(open).toBe(0);
    });

    it('is seven days when the function shows statements of others, and needs a permission when it shows none', async () => {
      let others = 4;
      history = (sql) => (sql.includes('ACCOUNT_USAGE') ? refused : [{ queries: others, people: 2, seen: others }]);

      await expect(access()).resolves.toMatchObject({ access: 'yes', source: 'recent', windowDays: 7 });
      others = 0;
      await expect(access()).resolves.toEqual({ access: 'needs_permission' });
      await expect(access({ ...params, databaseName: undefined })).resolves.toEqual({ access: 'needs_permission' });
      expect(open).toBe(0);
    });

    it('fails, and does not say a permission is missing, when the source cannot be asked', async () => {
      history = () => Object.assign(new Error('Network error: could not connect'), { code: 'ECONNREFUSED' });

      await expect(access()).rejects.toThrow('Network error');
      history = () => Object.assign(new Error('No active warehouse selected in the current session.'), { code: '000606' });
      await expect(access()).rejects.toThrow(NoWarehouseError);
      await expect(pagesOf()).rejects.toThrow(NoWarehouseError);
      expect(open).toBe(0);
    });
  });

  describe('a read', () => {
    const at = (i: number) => UNTIL.getTime() - 1 - i;

    it('gives pages of at most 500, up to the limit, and hashes each login where it is read', async () => {
      history = () =>
        Array.from({ length: 1300 }, (_, i) => row(at(i), { login: i % 2 ? 'Mara_Quiros' : 'MARA_QUIROS', database: i === 0 ? '' : 'SALES', text: i === 1 ? null : 'select 1' }));

      const pages = await pagesOf({ limit: 1200 });

      expect(pages.map((p) => p.length)).toEqual([500, 500, 200]);
      const all = pages.flat();
      const hashes = new Set(all.map((s) => s.loginHash));
      // One person in any letter case
      expect([...hashes]).toEqual([loginHasher()('mara_quiros')]);
      expect([...hashes][0]).toMatch(/^[0-9a-f]{32}$/);
      expect(JSON.stringify(all)).not.toMatch(/quiros/i);
      expect(all[0]).toEqual({ endedAt: new Date(at(0)), database: null, schema: 'PUBLIC', loginHash: [...hashes][0], text: 'select 1' });
      expect(all[1].text).toBeNull();
      expect(open).toBe(0);
    });

    it('hashes a login differently in another deployment', () => {
      const here = loginHasher()('MARA_QUIROS');
      const key = process.env.ENCRYPTION_KEY;
      process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
      try {
        expect(loginHasher()('MARA_QUIROS')).not.toBe(here);
      } finally {
        process.env.ENCRYPTION_KEY = key;
      }
    });

    it('leaves what is outside the asked time', async () => {
      history = () => [row(UNTIL.getTime()), row(UNTIL.getTime() - 1), row(SINCE.getTime()), row(SINCE.getTime() - 1)];

      expect((await pagesOf()).flat().map((s) => s.endedAt.getTime())).toEqual([UNTIL.getTime() - 1, SINCE.getTime()]);
    });

    it('stops at the characters of all texts together', async () => {
      history = () => Array.from({ length: 50 }, (_, i) => row(at(i), { text: 'x'.repeat(20) }));

      expect((await pagesOf({ maxCharacters: 205 })).flat()).toHaveLength(10);
    });

    it('asks the function again for what is older than a full answer, and reads each statement once', async () => {
      const now = Date.now();
      const times = Array.from({ length: 12_000 }, (_, i) => now - 1000 - Math.floor(i / 3));
      // Three statements in every millisecond, so that a full answer ends inside one
      const all = times.map((endedAt, i) => row(endedAt, { text: `select ${i}`, wanted: i % 5 !== 0 }));
      history = (sql) => {
        const end = Number([...sql.matchAll(/TO_TIMESTAMP_LTZ\((\d+), 3\)/g)][1][1]);
        return all.filter((r) => r.endedAt < end).slice(0, 10_000);
      };

      const read = (await pagesOf({ source: 'recent', since: new Date(now - DAY), until: new Date(now), limit: 100_000 })).flat();

      expect(sent()).toHaveLength(2);
      const wanted = all.filter((r) => r.wanted).map((r) => r.text);
      expect(read).toHaveLength(wanted.length);
      expect(new Set(read.map((s) => s.text))).toEqual(new Set(wanted));
    });

    it('ends without an error at its time', async () => {
      history = () => Array.from({ length: 500 }, (_, i) => row(at(i)));
      slowRowMs = 5;

      const read = (await pagesOf({}, { timeoutMs: 150 })).flat();

      expect(read.length).toBeGreaterThan(0);
      expect(read.length).toBeLessThan(500);
      expect(open).toBe(0);
    });

    it('cancels the statement and fails with the reason of the signal when it is stopped', async () => {
      history = () => Array.from({ length: 500 }, (_, i) => row(at(i)));
      slowRowMs = 5;
      const abort = new AbortController();
      setTimeout(() => abort.abort(new Error('stopped by the person')), 50);

      await expect(pagesOf({}, { signal: abort.signal })).rejects.toThrow('stopped by the person');

      expect(cancelled).toBeGreaterThan(0);
      expect(open).toBe(0);
    });

    it('opens nothing when it is stopped before it starts', async () => {
      const signal = AbortSignal.abort(new Error('stopped before'));

      await expect(pagesOf({}, { signal })).rejects.toThrow('stopped before');
      expect(executed).toEqual([]);
    });
  });
});
