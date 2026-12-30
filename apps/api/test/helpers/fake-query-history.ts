/**
 * A Snowflake SDK that keeps a query history (#1349): it applies the
 * conditions of the statements Knecta sends to past statements a test puts in,
 * and refuses a history statement that does not leave Knecta's own out. No
 * Snowflake account is involved.
 *
 *   jest.mock('snowflake-sdk', () => require('../helpers/fake-query-history').fakeSnowflakeSdk);
 */
export interface Past {
  endedAt: number;
  user: string;
  db: string | null;
  schema: string | null;
  tag: string | null;
  status: string;
  text: string;
}

export const warehouse = {
  past: [] as Past[],
  /** Every statement sent, with its binds. */
  sent: [] as Array<{ sql: string; binds: unknown[] }>,
  /** The account view is not granted. */
  noGrant: false,
  /** No connection can be opened. */
  down: false,
  /** A read breaks after this many rows. */
  breakAfter: Infinity,
  /** Runs before the rows of the next read are given. */
  onRead: null as null | (() => Promise<void>),
  /** Connections open now. */
  open: 0,
  reset(): void {
    Object.assign(warehouse, { past: warehouse.past, sent: [], noGrant: false, down: false, breakAfter: Infinity, onRead: null });
  },
};

/** The statements that read texts. */
export const textReads = () => warehouse.sent.filter((s) => /QUERY_TEXT/.test(s.sql));

const failure = (message: string, code: string) => Object.assign(new Error(message), { code });

function matching(sql: string, binds: string[], self: string): Past[] {
  const times = [...sql.matchAll(/TO_TIMESTAMP_LTZ\((\d+), 3\)/g)].map((m) => Number(m[1]));
  const logins = binds.slice(0, (/NOT IN \(([?, ]*)\)/.exec(sql)?.[1].match(/\?/g) ?? []).length);
  const databases = binds.slice(logins.length);
  if (!/QUERY_TAG IS NULL OR QUERY_TAG <> 'knecta'/.test(sql) || !/USER_NAME <> CURRENT_USER\(\)/.test(sql)) {
    throw new Error("A history statement must leave Knecta's own statements out");
  }
  return warehouse.past
    .filter((p) => p.endedAt >= times[0] && p.endedAt < times[1] && p.status === 'SUCCESS' && p.tag !== 'knecta')
    .filter((p) => p.user !== self && !logins.includes(p.user.toUpperCase()))
    .filter((p) => !/UPPER\(DATABASE_NAME\) IN/.test(sql) || databases.includes((p.db ?? '').toUpperCase()))
    .sort((a, b) => b.endedAt - a.endedAt);
}

function connection(config: { username: string }) {
  const self = String(config.username).toUpperCase();
  const conn = {
    connect: (cb: (error: Error | null, c?: unknown) => void) => {
      if (warehouse.down) return cb(failure('Network error: could not connect', 'ECONNREFUSED'));
      warehouse.open++;
      cb(null, conn);
    },
    destroy: (cb: (error: Error | null) => void) => {
      warehouse.open--;
      cb(null);
    },
    isUp: () => true,
    execute({ sqlText, binds = [], complete }: { sqlText: string; binds?: string[]; complete: (error: Error | null, stmt: unknown, rows?: unknown[]) => void }) {
      warehouse.sent.push({ sql: sqlText, binds });
      let rows: unknown[] = [];
      const stmt = {
        getColumns: () => [],
        getNumRows: () => rows.length,
        cancel: (cb: (error: Error | null) => void) => cb(null),
        streamRows: ({ start, end }: { start: number; end: number }) =>
          (async function* () {
            let given = 0;
            for (const row of rows.slice(start, end + 1)) {
              // What a data source says can quote a statement
              if (given++ >= warehouse.breakAfter) throw failure('Network failure near MARK_ERROR_TEXT', 'ECONNRESET');
              yield row;
            }
          })(),
      };
      const done = (answer: unknown[]) => {
        rows = answer;
        setImmediate(() => complete(null, stmt));
      };
      const fail = (error: Error) => setImmediate(() => complete(error, stmt));
      if (/^SHOW PARAMETERS|^ALTER SESSION/.test(sqlText)) {
        setImmediate(() => complete(null, stmt, []));
      } else if (!/QUERY_HISTORY/.test(sqlText)) {
        fail(new Error(`Unexpected statement ${sqlText}`));
      } else if (warehouse.noGrant && /ACCOUNT_USAGE/.test(sqlText)) {
        fail(failure("SQL compilation error: Object 'SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY' does not exist or not authorized.", '002003'));
      } else if (/"readable"/.test(sqlText)) {
        done([{ readable: 1 }]);
      } else {
        const found = warehouse.noGrant ? [] : matching(sqlText, binds, self);
        const read = (statements: Past[]) =>
          statements.map((p) => ({ wanted: true, endedAt: p.endedAt, database: p.db, schema: p.schema, login: p.user, text: p.text.length > 50_000 ? null : p.text }));
        if (/COUNT\(/.test(sqlText)) done([{ queries: found.length, people: new Set(found.map((p) => p.user)).size, seen: found.length }]);
        else if (warehouse.onRead) {
          const before = warehouse.onRead;
          warehouse.onRead = null;
          void before().then(() => done(read(found)));
        } else done(read(found.slice(0, Number(/LIMIT (\d+)$/.exec(sqlText)?.[1] ?? 1e9))));
      }
      return stmt;
    },
  };
  return conn;
}

export const fakeSnowflakeSdk = { __esModule: true, createConnection: connection, default: {} };
