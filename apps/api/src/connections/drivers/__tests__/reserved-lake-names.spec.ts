/**
 * #706: the statement given to DuckDB for a bucket or folder with a reserved
 * name, with DuckDB's own parser on a session that is really locked down.
 */
import { DuckDBSession } from '../duckdb.util';
import { catalogOf, mayNameOwnTables, ParseTree, withoutReservedNames, withRealNames } from '../reserved-lake-names';

let duckdbInstalled = true;
try {
  require('duckdb');
} catch {
  duckdbInstalled = false;
}
const describeIfDuckDB = duckdbInstalled ? describe : describe.skip;

describeIfDuckDB('withoutReservedNames', () => {
  let session: DuckDBSession;
  const rewrite = (sql: string) => withoutReservedNames(sql, (text) => session.parseTree(text));

  beforeAll(async () => {
    session = await DuckDBSession.createInMemory();
    await session.lockDown();
  });
  afterAll(() => session.close());

  it.each([
    ['SELECT id FROM main.sales.o', 'SELECT id FROM "__knecta_lake_main".sales.o'],
    ['SELECT id FROM "MAIN" . "sales".o;', 'SELECT id FROM "__knecta_lake_main" . "sales".o;'],
    ['SELECT id FROM temp.o', 'SELECT id FROM "memory".temp.o'],
    ['SELECT "System".o.id FROM "System".o', 'SELECT "System".o.id FROM "memory"."System".o'],
    [
      `SELECT 'main.sales.o é🚀', main.sales.o.id /* main.sales.o */ FROM main.sales.o -- main.sales.o`,
      `SELECT 'main.sales.o é🚀', "__knecta_lake_main".sales.o.id /* main.sales.o */ FROM "__knecta_lake_main".sales.o -- main.sales.o`,
    ],
    // Not the table: a struct field of a CTE called main
    [
      'WITH main AS MATERIALIZED (SELECT * FROM memory.a.b) SELECT main.sales.o.id FROM main',
      'WITH main AS MATERIALIZED (SELECT * FROM "__knecta_lake_memory".a.b) SELECT main.sales.o.id FROM main',
    ],
  ])('%s', async (sql, expected) => {
    expect(await rewrite(sql)).toBe(expected);
  });

  it.each(['SELECT main.id FROM main', 'SELECT id FROM main.orders', 'SELECT temp.id FROM a.b.c AS temp', "SELECT 'temp.main.o'"])(
    'returns the same statement: %s',
    async (sql) => {
      expect(await rewrite(sql)).toBe(sql);
    },
  );

  it('fails when a position does not hold the name', async () => {
    // DuckDB counts a no-break space as one byte, so its positions are off by one
    await expect(rewrite('SELECT\u00a0id FROM main.sales.o')).rejects.toThrow('a table name is not where the parser reports it');
  });

  it('fails when the parser gives no position, or replacing changes anything else', async () => {
    const table = { type: 'BASE_TABLE', catalog_name: 'main', schema_name: 's', table_name: 'o' };
    const giving = (...trees: ParseTree[]) => async () => structuredClone(trees.length > 1 ? trees.shift()! : trees[0]);
    await expect(withoutReservedNames('FROM main.s.o', giving({ n: { ...table, query_location: 2 ** 64 } }))).rejects.toThrow('DuckDB reserves');
    await expect(withoutReservedNames('FROM main.s.o', giving({ n: { ...table, query_location: 5 } }))).rejects.toThrow('changes the statement');
  });

  it('fails on a statement DuckDB cannot serialize or parse', async () => {
    await expect(rewrite('SELECT * FROM (PIVOT main.s.o ON id USING sum(id))')).rejects.toThrow('Only SELECT statements can be serialized');
    await expect(rewrite('SELECT FROM WHERE')).rejects.toThrow(/^Parser Error: syntax error/);
  });
});

describe('mayNameOwnTables', () => {
  it('finds `temp.` and `memory.`, quoted, spaced or with comments between', () => {
    for (const sql of ['FROM temp.a', 'FROM "Memory" . a', 'FROM temp -- x\n /* a * b */ .a']) expect(mayNameOwnTables(sql)).toBe(true);
    for (const sql of ['FROM main.a', 'SELECT temp FROM a.b', 'FROM attempt.a', 'FROM temp a, b.c']) expect(mayNameOwnTables(sql)).toBe(false);
  });

  it('takes no time on many comments', () => {
    const started = Date.now();
    expect(mayNameOwnTables(`temp ${'/**/'.repeat(5000)}x`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('withRealNames', () => {
  it('shows the names of the statement, with the mark under the same place', () => {
    const text = 'Binder Error: no "x" in "__knecta_lake_main.s.o"\n\nLINE 1: SELECT a FROM "__knecta_lake_main".s.o WHERE x\n';
    const marked = `${text}${' '.repeat(text.split('\n')[2].indexOf('WHERE x') + 6)}^`;
    expect(withRealNames(marked)).toBe(
      `Binder Error: no "x" in "main.s.o"\n\nLINE 1: SELECT a FROM main.s.o WHERE x\n${' '.repeat('LINE 1: SELECT a FROM main.s.o WHERE '.length)}^`,
    );
    expect(withRealNames('FROM "memory".temp.o, "memory"."memory".o')).toBe('FROM temp.o, "memory".o');
  });

  it('leaves out a quote that was cut short', () => {
    expect(withRealNames('Binder Error: no "x"\n\nLINE 1: ...ecta_lake_main".s.o WHERE x\n                 ^')).toBe('Binder Error: no "x"');
  });

  it('gives an alias to the reserved names only', () => {
    expect(['MAIN', 'temp', 'system', 'memory', 'main2', 'my-lake'].map(catalogOf)).toEqual([
      '__knecta_lake_main', '__knecta_lake_temp', '__knecta_lake_system', '__knecta_lake_memory', 'main2', 'my-lake',
    ]);
  });
});
