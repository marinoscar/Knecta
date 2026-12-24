/** #740: the Parquet file of a data import, written and read back by the real DuckDB. */
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DuckDBSession, sqlString } from '../../../connections/drivers/duckdb.util';
import { writeParquet } from '../duckdb-writer';

const text = (...names: string[]) => names.map((outputName) => ({ outputName, outputType: 'VARCHAR' }));

describe('writeParquet', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'knecta-writer-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const readBack = async (file: string) => {
    const session = await DuckDBSession.createInMemory();
    try {
      const { rows } = await session.query(`SELECT name FROM parquet_schema(${sqlString(file)}) WHERE num_children IS NULL`);
      return { names: rows.map((r) => r[0]), rows: (await session.query(`SELECT * FROM read_parquet(${sqlString(file)})`)).rows };
    } finally {
      await session.close();
    }
  };

  it('keeps a column name with a double quote, a space or SQL in it', async () => {
    const file = join(dir, 'out.parquet');
    const names = ['a"b', 'x y', '"', 'select', `c" VARCHAR); DROP TABLE extract_data; --`, "it's"];
    const row = Object.fromEntries(names.map((n, i) => [n, `v${i}'"`]));
    await writeParquet([row], [...text(...names), { outputName: 'n"1', outputType: 'INTEGER' }], file);
    const back = await readBack(file);
    expect(back.names).toEqual([...names, 'n"1']);
    expect(back.rows).toEqual([[...names.map((_, i) => `v${i}'"`), null]]);
  });

  it('writes to a path with a single quote', async () => {
    const file = join(dir, "o'brien", "it's.parquet");
    await writeParquet([{ a: '1' }], text('a'), file);
    expect(existsSync(file)).toBe(true);
    expect((await readBack(file)).rows).toEqual([['1']]);
  });

  it('still refuses two columns that differ only by letter case: DuckDB names have no case', async () => {
    await expect(writeParquet([], text('a', 'A'), join(dir, 'out.parquet'))).rejects.toThrow(/already exists/);
  });
});
