/** #649: the shared combine, and join keys written as the check of a relationship between connections writes them. */
import { DuckDBSession } from '../../../connections/drivers/duckdb.util';
import { buildKeyReadSql, type KeyColumn } from '../../../discovery/key-read-sql';
import { runLockedCombine, type CombineSession, type LockedCombineDeps } from './locked-combine';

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
