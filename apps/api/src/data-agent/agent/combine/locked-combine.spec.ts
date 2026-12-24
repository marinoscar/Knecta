/** #649: the shared combine, and join keys written as the check of a relationship between connections writes them. */
import { DuckDBSession } from '../../../connections/drivers/duckdb.util';
import { DuckDBProcess } from '../../../connections/drivers/duckdb-process';
import { buildKeyReadSql, type KeyColumn } from '../../../discovery/key-read-sql';
import { COMBINE_TIMED_OUT, runLockedCombine, type CombineSession, type LockedCombineDeps } from './locked-combine';

const table = (name: string, columns: string[], rows: unknown[][], key: KeyColumn[], truncated = false) => ({
  name,
  text: name,
  data: { columns, rows, rowCount: rows.length, truncated },
  keys: [{ name: 'link_key', columns: key }],
});

function run(tables: ReturnType<typeof table>[], replies: string[], over: Partial<LockedCombineDeps> = {}) {
  const prompts: string[] = [];
  const call = jest.fn(async (_kind: string, messages: any[]) => {
    prompts.push(String(messages[0].content));
    return replies.shift() ?? '';
  });
  return runLockedCombine({ tables, rowCap: 100, question: 'q', queryId: 'combine-1' }, { call, emit: jest.fn(), phase: 'executor', ...over }).then((out) => ({ out, call, prompts }));
}

const KEYS = 'SELECT a.v, b.v AS w FROM a JOIN b ON a.link_key = b.link_key ORDER BY 1';

describe('runLockedCombine (#649)', () => {
  it('joins on keys whose text differs only in what the check ignores', async () => {
    const { out, prompts } = await run(
      [
        table('a', ['id', 'code', 'v'], [['1.00', '  AB-1 ', 'x'], ['2.50', 'c', 'y'], ['3', null, 'null part'], ['4', ' ', 'blank part']], [{ name: 'id', kind: 'decimal' }, { name: 'code', kind: 'text' }]),
        table('b', ['ref', 'code', 'v'], [[1, 'ab-1', 'X'], [2, 'c', 'not 2.5'], [3, null, 'N'], [4, '', 'B']], [{ name: 'ref', kind: 'integer' }, { name: 'code', kind: 'text' }]),
      ],
      [KEYS],
    );
    expect(out.data?.rows).toEqual([['x', 'X']]);
    expect(prompts[0]).toContain('Join keys: link_key (id, code)');
    expect(prompts[0]).toContain('link_key VARCHAR');
  });

  it('text stays text: "1.50" is not 1.5, and a leading zero counts', async () => {
    const { out } = await run(
      [
        table('a', ['k', 'v'], [['1.50', 'a'], ['007', 'b'], ['12', 'c']], [{ name: 'k', kind: 'text' }]),
        table('b', ['k', 'v'], [['1.5', 'A'], ['7', 'B'], ['12', 'C']], [{ name: 'k', kind: 'text' }]),
      ],
      [KEYS],
    );
    expect(out.data?.rows).toEqual([['c', 'C']]);
  });

  it('writes a key as the relationship check reads it', async () => {
    const session = await DuckDBSession.createInMemory();
    try {
      await session.exec(`CREATE SCHEMA s; CREATE TABLE s.t (id DECIMAL(10,2), code VARCHAR); INSERT INTO s.t VALUES (1.00, ' Ab '), (2.50, 'X');`);
      const columns: KeyColumn[] = [{ name: 'id', kind: 'decimal' }, { name: 'code', kind: 'text' }];
      const read = await session.query(buildKeyReadSql('duckdb', '"s"."t"', { kind: 'sample', table: { schema: 's', table: 't', columns }, limit: 10 }));
      const { out } = await run([table('a', ['id', 'code', 'v'], [['1.00', ' Ab ', 1], ['2.50', 'X', 2]], columns)], ['SELECT link_key FROM a']);
      expect(out.data!.rows.map(String).sort()).toEqual(read.rows.map(String).sort());
      expect(read.rows).toHaveLength(2);
    } finally {
      await session.close();
    }
  });

  it('runs nothing on a result that was cut', async () => {
    const openSession = jest.fn();
    const { out, call } = await run([table('a', ['k'], [[1]], [{ name: 'k', kind: 'integer' }], true)], [KEYS], { openSession });
    expect(out).toEqual({ data: null, query: null, incomplete: ['a'] });
    expect(call).not.toHaveBeenCalled();
    expect(openSession).not.toHaveBeenCalled();
  });

  it.each([
    ['a file', "SELECT * FROM read_csv('/etc/passwd')"],
    ['another database', "ATTACH 'host=x' AS w (TYPE postgres)"],
    ['a write', 'DELETE FROM a'],
  ])('refuses %s, twice, and closes the session', async (_name, sql) => {
    let closed = 0;
    const openSession = async (): Promise<CombineSession> => {
      const real = await DuckDBSession.createInMemory();
      const close = real.close.bind(real);
      return Object.assign(real, { close: async () => { closed += 1; await close(); } });
    };
    const { out, call } = await run([table('a', ['k'], [[1]], [{ name: 'k', kind: 'integer' }])], [sql, `${sql} `], { openSession });
    expect(out.data).toBeNull();
    expect(out.error).toContain('failed validation twice');
    expect(call).toHaveBeenCalledTimes(2);
    expect(closed).toBe(1);
  });
});

describe('the time limit of a combine (#686)', () => {
  const key: KeyColumn[] = [{ name: 'k', kind: 'integer' }];
  const rows = Array.from({ length: 20_000 }, (_, i) => [i]);
  /** 8 * 10^12 rows: hours of work, if nothing stops it. */
  const LONG = 'SELECT SUM(a.k * b.k + c.k) AS s FROM a, a b, a c';

  afterEach(() => jest.restoreAllMocks());

  it('kills the session, repairs nothing and says why', async () => {
    const start = jest.spyOn(DuckDBProcess, 'start');
    const emit = jest.fn();
    const record = jest.fn();
    const { out, call } = await run([table('a', ['k'], rows, key)], [LONG, LONG], { statementTimeoutMs: 1_000, emit, sqlErrors: { record } as any });

    expect(out).toEqual({ data: null, error: COMBINE_TIMED_OUT, query: expect.objectContaining({ sql: LONG, origin: 'model', error: COMBINE_TIMED_OUT }) });
    expect(call.mock.calls.map(([kind]) => kind)).toEqual(['write']);
    expect(emit).toHaveBeenCalledWith({ type: 'tool_error', phase: 'executor', name: 'combine_findings', error: COMBINE_TIMED_OUT });
    expect(record).toHaveBeenCalledTimes(1);
    const { pid } = await start.mock.results[0].value;
    expect(() => process.kill(pid, 0)).toThrow('ESRCH');
  });

  /** A session in which statements that match hang until it is interrupted. */
  function hangingAt(match: RegExp) {
    const interrupt = jest.fn();
    const answer = (sql: string) => (match.test(sql) ? new Promise<never>(() => undefined) : Promise.resolve({ columns: ['s'], rows: [[1]] }));
    const openSession = async (): Promise<CombineSession> => ({ exec: async (sql) => void (await answer(sql)), query: answer, queryCapped: answer, lockDown: async () => undefined, close: async () => undefined, interrupt });
    return { openSession, interrupt };
  }

  it.each([
    ['loading a table', /^CREATE TABLE/, 0],
    ['building the keys', /^CREATE OR REPLACE TABLE/, 0],
    ['reading the tables', /^SELECT inspect/, 0],
    ['the dry run', /^EXPLAIN/, 1],
    ['the run', /^SELECT k/, 1],
  ])('covers %s', async (_name, match, calls) => {
    const { openSession, interrupt } = hangingAt(match);
    const call = jest.fn(async () => 'SELECT k FROM a');
    const out = await runLockedCombine(
      { tables: [table('a', ['k'], [[1]], key)], rowCap: 10, question: 'q', queryId: 'c', inspect: async (session) => void (await session.query('SELECT inspect')) },
      { call, emit: jest.fn(), phase: 'executor', openSession, statementTimeoutMs: 20 },
    );
    expect(out).toMatchObject({ data: null, error: COMBINE_TIMED_OUT });
    expect(call).toHaveBeenCalledTimes(calls);
    expect(interrupt).toHaveBeenCalledTimes(1);
  });

  it('does not count the time the model takes', async () => {
    const { openSession, interrupt } = hangingAt(/never/);
    const call = async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return 'SELECT k FROM a';
    };
    const { out } = await run([table('a', ['k'], [[1]], key)], [], { call, openSession, statementTimeoutMs: 20 });
    expect(out.data?.rows).toEqual([[1]]);
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('repairs nothing either when the session dies under the dry run', async () => {
    const openSession = async (): Promise<CombineSession> => ({
      exec: async () => undefined,
      query: async () => Promise.reject(new Error('connection closed: the DuckDB process ended (SIGKILL)')),
      queryCapped: jest.fn(),
      lockDown: async () => undefined,
      close: async () => undefined,
    });
    const { out, call } = await run([table('a', ['k'], [[1]], key)], ['SELECT k FROM a', 'SELECT k FROM a'], { openSession });
    expect(out.error).toBe('the combine session ended before the statement did');
    expect(call).toHaveBeenCalledTimes(1);
  });
});
