import { tableRefsForDuckDb } from '../../connections/drivers/datalake-base.driver';
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import {
  buildColumnStatsSql,
  buildTopValuesOfColumnsSql,
  buildTopValuesSql,
  buildUniqueColumnsSql,
  columnKind,
  parseColumnStatsRow,
  parseTopValuesOfColumns,
  parseUniqueColumnsRow,
  profileDialectFor,
  profileTableRef,
  randomSampleOf,
  quoteIdent,
} from '../table-profile-sql';

describe('table profiling SQL (SMQ.6)', () => {
  it('classifies column types', () => {
    expect(columnKind('character varying')).toBe('text');
    expect(columnKind('USER-DEFINED')).toBe('text');
    expect(columnKind('integer')).toBe('numeric');
    expect(columnKind('numeric')).toBe('numeric');
    expect(columnKind('double precision')).toBe('numeric');
    expect(columnKind('timestamp without time zone')).toBe('temporal');
    expect(columnKind('date')).toBe('temporal');
    expect(columnKind('timestamp_ns')).toBe('temporal'); // DuckDB, passed through by mapDuckDBType
    expect(columnKind('boolean')).toBe('boolean');
    expect(columnKind('jsonb')).toBe('other');
    expect(columnKind('point')).toBe('other');
    expect(columnKind(undefined)).toBe('other');
  });

  it('quotes identifiers and doubles embedded quotes', () => {
    expect(quoteIdent('Order Date')).toBe('"Order Date"');
    expect(quoteIdent('a"b')).toBe('"a""b"');
  });

  it('refuses a name that would not reach the engine as it is (#740)', () => {
    expect(() => quoteIdent('')).toThrow('is empty');
    expect(() => quoteIdent('a\0b')).toThrow('has a NUL character');
    expect(() => profileTableRef('snowflake', 'DB', '', 'T')).toThrow('Cannot read table "DB".""."T"');
    const long = 'x'.repeat(64);
    expect(() => profileTableRef('postgresql', 'db', 's', long)).toThrow(`Cannot read table "s"."${long}"`);
    // Only PostgreSQL cuts a name; the database is not part of the reference there
    expect(profileTableRef('postgresql', '', 's', long.slice(1))).toBe(`"s"."${long.slice(1)}"`);
    expect(profileTableRef('snowflake', 'DB', 'S', long)).toBe(`"DB"."S"."${long}"`);
    expect(profileTableRef('duckdb', 'b', 'f', long)).toBe(`"b"."f"."${long}"`);
  });

  it('builds the table reference per dialect', () => {
    expect(profileTableRef('postgresql', 'db', 'sales', 'orders')).toBe('"sales"."orders"');
    expect(profileTableRef('snowflake', 'DB', 'S', 'T')).toBe('"DB"."S"."T"');
    // #650: without its folder and bucket, the driver cannot tell which file is meant
    expect(profileTableRef('duckdb', 'my-bucket', 'sales', 'orders')).toBe('"my-bucket"."sales"."orders"');
    expect(profileDialectFor('s3')).toBe('duckdb');
    expect(profileDialectFor('mysql')).toBeNull();
  });

  it('builds one read-only statement over a bounded sample', () => {
    const sql = buildColumnStatsSql('"s"."t"', [
      { name: 'id', kind: 'numeric' },
      { name: 'name', kind: 'text' },
      { name: 'payload', kind: 'other' },
    ], 1000);
    expect(sql).toContain('FROM (SELECT * FROM "s"."t" LIMIT 1000) "knecta_sample"');
    expect(sql).toContain('COUNT(DISTINCT "id") AS "d0"');
    expect(sql).toContain(`TRIM(CAST("name" AS VARCHAR)) = ''`);
    expect(sql).toContain('COUNT(DISTINCT CAST("payload" AS VARCHAR)) AS "d2"');
    expect(sql).toContain('CAST(MIN("id") AS VARCHAR) AS "lo0"');
    expect(sql).toContain('NULL AS "lo1"');
    expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
    expect(() => validateReadOnly(sql, { dialect: 'snowflake' })).not.toThrow();
    expect(() => validateReadOnly(sql, { dialect: 'duckdb' })).not.toThrow();
  });

  it('cannot be turned into a write by a hostile column name', () => {
    const sql = buildColumnStatsSql('"s"."t"', [{ name: 'x"; DROP TABLE t; --', kind: 'text' }], 10);
    expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
    expect(sql).toContain('"x""; DROP TABLE t; --"');
  });

  it('builds the top-values statement, most frequent first', () => {
    const sql = buildTopValuesSql('"s"."t"', 'status', 500, 10);
    expect(sql).toContain('LIMIT 500');
    expect(sql).toContain('ORDER BY COUNT(*) DESC');
    expect(sql).toMatch(/LIMIT 10$/);
    expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
  });

  it('returns at most 500 characters of a value and groups on the whole value (#1555)', () => {
    const one = buildTopValuesSql('"s"."t"', 'status', 500, 10);
    expect(one).toMatch(/^SELECT SUBSTRING\(CAST\("status" AS VARCHAR\), 1, 500\) AS "v", COUNT\(\*\) AS "c" FROM /);
    expect(one).toContain('GROUP BY CAST("status" AS VARCHAR) ORDER BY COUNT(*) DESC, CAST("status" AS VARCHAR) LIMIT 10');
    const several = buildTopValuesOfColumnsSql('"s"."t"', ['status', 'region'], 500, 10);
    expect(several).toMatch(/^SELECT "c", SUBSTRING\("v", 1, 500\) AS "v" FROM \(/);
    expect(several).toContain('GROUP BY "c", "v"');
    for (const sql of [one, several]) expect(sql.match(/SUBSTRING/g)).toHaveLength(1);
  });

  describe('the top values of several columns (#756)', () => {
    const sql = buildTopValuesOfColumnsSql('"DB"."S"."V"', ['STATUS', 'odd "na.me; DROP TABLE t; --'], 500, 10);

    it('names the relation once and selects only the given columns of its sample', () => {
      expect(sql.split('"DB"."S"."V"')).toHaveLength(2);
      expect(sql).toContain('(SELECT "STATUS", "odd ""na.me; DROP TABLE t; --" FROM "DB"."S"."V" LIMIT 500) "knecta_sample"');
      expect(sql).toContain('WHEN 1 THEN CAST("knecta_sample"."odd ""na.me; DROP TABLE t; --" AS VARCHAR)');
      expect(sql).toMatch(/WHERE "r" <= 10 ORDER BY "c", "r"$/);
    });

    it.each(['postgresql', 'snowflake', 'duckdb'] as const)('is one read-only statement on %s, also behind the WITH clause of a query dataset', (dialect) => {
      expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
      const over = `WITH knecta_rows AS (SELECT 1 AS a)\n${buildTopValuesOfColumnsSql('knecta_rows', ['a'], 10, 5)}`;
      expect(() => validateReadOnly(over, { dialect })).not.toThrow();
    });

    it('the DuckDB driver finds its one table by analysis, not by searching the text', () => {
      const read = buildTopValuesOfColumnsSql('"lake"."sales"."orders"', ['status', 'region'], 500, 10);
      expect(tableRefsForDuckDb(read)).toEqual({ exact: true, refs: [{ database: 'lake', schema: 'sales', name: 'orders' }] });
    });

    it('takes 1 to 50 columns', () => {
      const names = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
      expect(() => buildTopValuesOfColumnsSql('"t"', names(50), 10, 5)).not.toThrow();
      expect(() => buildTopValuesOfColumnsSql('"t"', names(51), 10, 5)).toThrow('1 to 50 columns');
      expect(() => buildTopValuesOfColumnsSql('"t"', [], 10, 5)).toThrow('1 to 50 columns');
    });

    it('reads positions in every form an engine returns, and ignores what is no position', () => {
      const rows = [[0, 'a'], ['0', 'b'], [1n, 'c'], ['1.0', 'd'], [2, null], [null, 'x'], [7, 'y'], [-1, 'z'], [2, '']];
      expect(parseTopValuesOfColumns(rows, 3)).toEqual([['a', 'b'], ['c', 'd'], []]);
      expect(parseTopValuesOfColumns([], 2)).toEqual([[], []]);
    });
  });

  describe('whether columns are unique over the whole table (#775)', () => {
    const sql = buildUniqueColumnsSql('"DB"."S"."V"', ['TICKET_NO', 'odd "na.me; DROP TABLE t; --']);

    it('counts over the relation, named once, with no sample', () => {
      expect(sql).toBe(
        'SELECT COUNT(*) AS "n", COUNT(DISTINCT "TICKET_NO") AS "d0", COUNT("TICKET_NO") AS "k0", ' +
          'COUNT(DISTINCT "odd ""na.me; DROP TABLE t; --") AS "d1", COUNT("odd ""na.me; DROP TABLE t; --") AS "k1" FROM "DB"."S"."V"',
      );
    });

    it.each(['postgresql', 'snowflake', 'duckdb'] as const)('is one read-only statement on %s, also behind the WITH clause of a query dataset', (dialect) => {
      expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
      expect(() => validateReadOnly(`WITH knecta_rows AS (SELECT 1 AS a)\n${buildUniqueColumnsSql('knecta_rows', ['a'])}`, { dialect })).not.toThrow();
    });

    it('the DuckDB driver finds its one table by analysis', () => {
      expect(tableRefsForDuckDb(buildUniqueColumnsSql('"lake"."sales"."orders"', ['id', 'code']))).toEqual({
        exact: true,
        refs: [{ database: 'lake', schema: 'sales', name: 'orders' }],
      });
    });

    it('takes 1 to 50 columns', () => {
      const names = Array.from({ length: 51 }, (_, i) => `c${i}`);
      expect(() => buildUniqueColumnsSql('"t"', names.slice(1))).not.toThrow();
      expect(() => buildUniqueColumnsSql('"t"', names)).toThrow('1 to 50 columns');
      expect(() => buildUniqueColumnsSql('"t"', [])).toThrow('1 to 50 columns');
    });

    it('reads counts in every form an engine returns; a missing one is unknown', () => {
      expect(parseUniqueColumnsRow(['5', 5n, 4], 1)).toEqual({ rowCount: 5, columns: [{ distinctCount: 5, nonNullCount: 4 }] });
      expect(parseUniqueColumnsRow([], 1)).toEqual({ rowCount: null, columns: [{ distinctCount: null, nonNullCount: null }] });
    });
  });

  it('parses the positional result', () => {
    const row = ['3', '3', '0', '1', '3', 2, '1', null, null];
    expect(parseColumnStatsRow(row, 2)).toEqual({
      sampledRows: 3,
      columns: [
        { distinctCount: 3, emptyCount: 0, min: '1', max: '3' },
        { distinctCount: 2, emptyCount: 1, min: null, max: null },
      ],
    });
    // SUM over an empty sample is NULL: zero empty rows
    expect(parseColumnStatsRow(['0', '0', null, null, null], 1).columns[0].emptyCount).toBe(0);
  });
});

describe('the random sample of a profile (#1345)', () => {
  const columns = [{ name: 'id', kind: 'numeric' as const }];
  const statements = (random: ReturnType<typeof randomSampleOf>) => [
    buildColumnStatsSql('"s"."t"', columns, 1000, random),
    buildTopValuesSql('"s"."t"', 'status', 1000, 5, random),
    buildTopValuesOfColumnsSql('"s"."t"', ['status'], 1000, 5, random),
  ];

  it('samples a small PostgreSQL table by row and a large one by page, with a fixed seed and a row cap', () => {
    expect(randomSampleOf('postgresql', 1000, 6000)).toEqual({ clause: 'TABLESAMPLE BERNOULLI (16.666667) REPEATABLE (1345)', maxRows: 3000, leastRows: 500 });
    expect(randomSampleOf('postgresql', 1000, 100_000)!.clause).toMatch(/BERNOULLI \(1\.000000\)/);
    expect(randomSampleOf('postgresql', 1000, 2_000_000)!.clause).toBe('TABLESAMPLE SYSTEM (0.050000) REPEATABLE (1345)');
  });

  it('writes the clause of Snowflake and of DuckDB', () => {
    expect(randomSampleOf('snowflake', 1000, 10_000)).toEqual({ clause: 'SAMPLE BERNOULLI (10.000000) SEED (1345)', maxRows: 3000, leastRows: 500 });
    const duck = { clause: 'TABLESAMPLE reservoir(1000 ROWS) REPEATABLE (1345)', maxRows: null, leastRows: 0 };
    expect(randomSampleOf('duckdb', 1000, 10_000)).toEqual(duck);
    // A file has no row estimate and needs none
    expect(randomSampleOf('duckdb', 1000, null)).toEqual(duck);
  });

  it('never writes an exponent for the share of a huge table', () => {
    expect(randomSampleOf('postgresql', 10, 1e15)!.clause).toContain('(0.000001)');
    expect(randomSampleOf('snowflake', 10, 1e15)!.clause).toContain('(0.000001)');
  });

  it('takes none without a row estimate (a view, a table never analysed) or of a table no larger than the sample', () => {
    expect(randomSampleOf('postgresql', 1000, null)).toBeNull();
    expect(randomSampleOf('snowflake', 1000, null)).toBeNull();
    for (const dialect of ['postgresql', 'snowflake', 'duckdb'] as const) {
      expect(randomSampleOf(dialect, 1000, 1000)).toBeNull();
      expect(randomSampleOf(dialect, 1000, 0)).toBeNull();
    }
  });

  it.each(['postgresql', 'snowflake', 'duckdb'] as const)('builds read-only statements over the %s sample', (dialect) => {
    const random = randomSampleOf(dialect, 1000, 6000)!;
    for (const sql of statements(random)) {
      expect(sql).toContain(`"s"."t" ${random.clause}`);
      expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
    }
  });

  it('limits the rows drawn, after the condition of the column', () => {
    const [stats, top] = statements(randomSampleOf('postgresql', 1000, 6000));
    expect(stats).toContain('REPEATABLE (1345) LIMIT 3000)');
    expect(top).toContain('REPEATABLE (1345) WHERE "status" IS NOT NULL LIMIT 3000)');
    expect(statements(randomSampleOf('duckdb', 1000, 6000))[0]).toContain('reservoir(1000 ROWS) REPEATABLE (1345)) "knecta_sample"');
  });

  it('is left out of the statements of the first rows', () => {
    for (const sql of statements(null)) expect(sql).not.toMatch(/SAMPLE|reservoir/);
  });
});
