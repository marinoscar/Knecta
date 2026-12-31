/** #1345: the sampled statements of a profile run on a real DuckDB, where data lake files are read. */
import { buildColumnStatsSql, buildTopValuesOfColumnsSql, buildTopValuesSql, randomSampleOf } from '../../../src/discovery/table-profile-sql';
import { DuckFixture } from '../fixture/duckdb-fixture';

describe('the random sample on DuckDB (#1345)', () => {
  let db: DuckFixture;
  beforeAll(async () => {
    db = await DuckFixture.create();
    await db.exec(`CREATE TABLE sampled AS SELECT range AS id, CASE WHEN range < 9000 THEN 'early' ELSE 'late' END AS part FROM range(10000)`);
  });
  afterAll(() => db?.close());

  const columns = [{ name: 'id', kind: 'numeric' as const }];
  const stats = () => db.query(buildColumnStatsSql('sampled', columns, 1000, randomSampleOf('duckdb', 1000, null)));
  const value = (res: { columns: string[]; rows: unknown[][] }, name: string) => Number(res.rows[0][res.columns.indexOf(name)]);

  it('draws the asked number of rows from all over the table, the same every time', async () => {
    const first = await stats();
    expect(value(first, 'n')).toBe(1000);
    expect(value(first, 'd0')).toBe(1000);
    expect(value(first, 'hi0')).toBeGreaterThan(9000);
    expect((await stats()).rows).toEqual(first.rows);
  });

  it('runs both values statements over the sample', async () => {
    const random = randomSampleOf('duckdb', 1000, null);
    const top = await db.query(buildTopValuesSql('sampled', 'part', 1000, 5, random));
    expect(top.rows.map((r) => r[0])).toEqual(['early', 'late']);
    const several = await db.query(buildTopValuesOfColumnsSql('sampled', ['part'], 1000, 5, random));
    expect(several.rows.map((r) => r[1])).toEqual(['early', 'late']);
  });

  it('keeps two values that differ only after character 500 apart, each cut to 500 (#1555)', async () => {
    await db.exec(`CREATE TABLE long_values AS SELECT repeat('a', 500) || suffix AS body FROM (VALUES ('x'), ('x'), ('y')) v(suffix)`);
    const cut = 'a'.repeat(500);
    const one = await db.query(buildTopValuesSql('long_values', 'body', 1000, 5));
    expect(one.rows.map((r) => [r[0], Number(r[1])])).toEqual([[cut, 2], [cut, 1]]);
    const several = await db.query(buildTopValuesOfColumnsSql('long_values', ['body'], 1000, 5));
    expect(several.rows.map((r) => r[1])).toEqual([cut, cut]);
  });

  it('reads a table smaller than the sample as a whole', async () => {
    await db.exec(`CREATE TABLE few AS SELECT range AS id FROM range(12)`);
    const res = await db.query(buildColumnStatsSql('few', columns, 1000, randomSampleOf('duckdb', 1000, null)));
    expect(value(res, 'n')).toBe(12);
  });
});
