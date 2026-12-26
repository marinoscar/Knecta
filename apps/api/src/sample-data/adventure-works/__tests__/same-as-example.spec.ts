import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { DATABASE, SCHEMA, SOURCE_COMMIT, SOURCE_URL, TABLES, type SampleColumn, type SampleTable } from '../tables';
import { records, valueOf } from '../rows';

/** The sample that Knecta installs is the published example kit (#1007). */
const KIT = join(__dirname, '../../../../../../examples/adventure-works');
const lib = (name: string) => JSON.stringify(pathToFileURL(join(KIT, 'lib', name)).href);

/** Runs a module of the kit, which is ESM, in a process of its own; `expression` sees `t` (tables), `b` (build-sql) and `input`. */
function fromKit(expression: string, input: unknown = null): any {
  const code = `const t = await import(${lib('tables.mjs')}); const b = await import(${lib('build-sql.mjs')}); const input = ${JSON.stringify(input)}; console.log(JSON.stringify(${expression}));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', maxBuffer: 1 << 24 }));
}

describe('the sample is the example kit', () => {
  it.each(['semantic-model.yaml', 'verified-queries.yaml', 'NOTICE.md'])('%s is the same file', (name) => {
    expect(readFileSync(join(__dirname, '..', name)).equals(readFileSync(join(KIT, name)))).toBe(true);
  });

  it('has the same tables, files and checksums', () => {
    expect(JSON.parse(JSON.stringify({ TABLES, SOURCE_COMMIT, SOURCE_URL, DATABASE, SCHEMA }))).toEqual(
      fromKit('{ TABLES: t.TABLES, SOURCE_COMMIT: t.SOURCE_COMMIT, SOURCE_URL: t.SOURCE_URL, DATABASE: t.DATABASE, SCHEMA: t.SCHEMA }'),
    );
  });

  it('reads records the same way', () => {
    const table = { file: 'x.csv', columns: [{ name: 'a' }, { name: 'b', multiline: true }, { name: 'c' }] } as SampleTable;
    const text = '1\tone\r\ntwo\tx\r\n2\t\ty\n3\tz\t';
    expect([...records(table, text)]).toEqual(fromKit('b.parseRecords(input.table, input.text)', { table, text }));
  });

  it('reads values the same way', () => {
    const cases: [SampleColumn, string][] = [
      [{ name: 'i', type: 'integer' }, '-12'],
      [{ name: 'n', type: 'numeric(19,4)' }, '.5000'],
      [{ name: 'd', type: 'date' }, '2011-05-31 00:00:00'],
      [{ name: 'b', type: 'boolean' }, '1'],
      [{ name: 'b', type: 'boolean' }, '0'],
      [{ name: 'u', type: 'text', uuid: true }, '{92C4279F-1207-48A3-8448-4636514EB7E2}'],
      [{ name: 't', type: 'text', trim: true }, 'USD  '],
      [{ name: 't', type: 'text' }, 'Ñandú  '],
      [{ name: 't', type: 'text' }, ''],
    ];
    expect(cases.map(([column, value]) => valueOf(column, value) ?? '\\N')).toEqual(fromKit('input.map(([c, v]) => b.copyValue(c, v))', cases));
  });
});
