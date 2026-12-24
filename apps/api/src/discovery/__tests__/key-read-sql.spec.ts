/** The statements that read key values for a relationship across connections (#645). */
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { KeyReadRequest, MAX_HASHES_PER_READ, buildKeyReadSql, keyReadMaxRows } from '../key-read-sql';
import { ProfileDialect, profileTableRef } from '../table-profile-sql';

const HASH = 'a'.repeat(32);
const table = {
  schema: 'pu"blic',
  table: 'or"ders; DROP TABLE x',
  columns: [
    { name: 'cli"ent code', kind: 'text' as const },
    { name: 'n', kind: 'integer' as const },
    { name: 'amount', kind: 'decimal' as const },
    { name: 'ratio', kind: 'float' as const },
  ],
};
const REQUESTS: [string, KeyReadRequest, number][] = [
  ['sample', { kind: 'sample', table, limit: 5000 }, 5000],
  ['lookup', { kind: 'lookup', table, hashes: [HASH, HASH] }, 2],
  ['lookup_count', { kind: 'lookup_count', table, hashes: [HASH] }, 1],
  ['lookup_count without leading zeros', { kind: 'lookup_count', table, hashes: [HASH], stripZeros: true }, 1],
];

describe.each(['postgresql', 'snowflake', 'duckdb'] as ProfileDialect[])('key reads on %s', (dialect) => {
  const tableRef = profileTableRef(dialect, 'db', table.schema, table.table);
  const sql = (request: KeyReadRequest) => buildKeyReadSql(dialect, tableRef, request);

  it.each(REQUESTS)('%s: read-only, limited, key columns only, names quoted', (_name, request, rows) => {
    const statement = sql(request);
    expect(() => validateReadOnly(statement, { dialect: dialect === 'duckdb' ? 'duckdb' : dialect })).not.toThrow();
    expect(statement).toMatch(new RegExp(`LIMIT ${rows}$`));
    expect(keyReadMaxRows(request)).toBe(rows);
    expect(statement).not.toContain('*');
    // Every column it names is a key column, and the only table is the quoted one
    const columns = [...statement.matchAll(/\bt\.("(?:[^"]|"")*")/g)].map((m) => m[1]);
    expect(new Set(columns)).toEqual(new Set(['"cli""ent code"', '"n"', '"amount"', '"ratio"']));
    expect(statement.match(/FROM /g)!.length).toBeGreaterThan(0);
    expect(statement).toContain(`FROM ${tableRef} t WHERE`);
    expect(statement).toContain('"or""ders; DROP TABLE x"');
  });

  it('refuses a column whose name would not reach the engine as it is (#740)', () => {
    const read = (name: string) => () => sql({ kind: 'sample', table: { ...table, columns: [{ name, kind: 'text' }] }, limit: 1 });
    expect(read('')).toThrow('is empty');
    expect(read('a\0b')).toThrow('has a NUL character');
    if (dialect === 'postgresql') expect(read('c'.repeat(64))).toThrow('longer than the 63 bytes');
    else expect(read('c'.repeat(64))).not.toThrow();
  });

  it.each([
    ['no hash', []],
    ['more than one statement takes', Array(MAX_HASHES_PER_READ + 1).fill(HASH)],
    ['a key in place of its hash', ['C-1001']],
    ['a hash with a quote', [`${'a'.repeat(31)}'`]],
    ['upper case', [HASH.toUpperCase()]],
  ])('refuses %s', (_name, hashes) => {
    expect(() => sql({ kind: 'lookup', table, hashes })).toThrow(/hashes/);
    expect(() => sql({ kind: 'lookup_count', table, hashes })).toThrow(/hashes/);
  });

  it('refuses a read of no column', () => {
    expect(() => sql({ kind: 'sample', table: { ...table, columns: [] }, limit: 10 })).toThrow();
  });
});
