/** #740: the one helper that writes a table, schema or column name into a driver's own SQL. */
const mockConnect = jest.fn();
jest.mock('pg', () => ({ ...jest.requireActual('pg'), Client: jest.fn(() => ({ connect: mockConnect })) }));

import { PostgreSQLDriver } from '../postgresql.driver';
import { quoteAddress, quoteIdentifier } from '../query-helpers';

const at = { schema: 's1', table: 'orders' };

describe('quoteIdentifier', () => {
  it.each([
    ['sec-ret', '"sec-ret"'],
    ['sec ret', '"sec ret"'],
    ['sec.ret', '"sec.ret"'],
    ['sec"ret', '"sec""ret"'],
    ['SecRet', '"SecRet"'],
    [' lead', '" lead"'],
    ['x"; DROP TABLE t; --', '"x""; DROP TABLE t; --"'],
    ['Überschrift 表 😀', '"Überschrift 表 😀"'],
  ])('writes %j as %s', (name, sql) => expect(quoteIdentifier(name, at, 63)).toBe(sql));

  it.each([
    ['an empty name', '', 'is empty'],
    ['a NUL character', 'a\0b', 'has a NUL character'],
    ['half a surrogate pair', 'a\ud800', 'is not valid text'],
  ])('refuses %s and names the table', (_title, name, problem) => {
    expect(() => quoteIdentifier(name, at)).toThrow(`Cannot read table "s1"."orders": the name ${JSON.stringify(name)} ${problem}`);
  });

  it('names the name alone when there is no table to name', () => {
    expect(() => quoteIdentifier('a\0b', {})).toThrow('Cannot quote the name "a\\u0000b": it has a NUL character');
  });

  it('counts the limit in bytes, and has none unless asked', () => {
    expect(quoteIdentifier('é'.repeat(31), at, 63)).toBe(`"${'é'.repeat(31)}"`);
    expect(() => quoteIdentifier('é'.repeat(32), at, 63)).toThrow('longer than the 63 bytes');
    expect(quoteIdentifier('a'.repeat(200), at)).toHaveLength(202);
  });
});

describe('quoteAddress', () => {
  it('quotes each part on its own', () => {
    expect(quoteAddress({ database: 'd.b', schema: 's"1', table: 't-1' })).toBe('"d.b"."s""1"."t-1"');
    expect(quoteAddress({ database: 'DB', schema: 'S' })).toBe('"DB"."S"');
  });

  it('refuses the address when one part cannot be quoted', () => {
    expect(() => quoteAddress({ database: 'DB', schema: '', table: 't' })).toThrow('Cannot read table "DB".""."t": the name "" is empty');
    expect(() => quoteAddress({ database: 'DB', schema: '' })).toThrow('Cannot read schema "DB".""');
    expect(() => quoteAddress({ database: '' })).toThrow('Cannot read database ""');
  });
});

describe('PostgreSQLDriver', () => {
  it('refuses a name it cannot quote before it connects', async () => {
    const driver = new PostgreSQLDriver();
    const params = { host: 'h', port: 5432, useSsl: false };
    const long = 'x'.repeat(64);
    for (const bad of ['', 'a\0b', long]) {
      await expect(driver.getSampleData(params, 'db', 's', bad)).rejects.toThrow('Cannot read table "s"');
      await expect(driver.getSampleData(params, 'db', bad, 't')).rejects.toThrow('Cannot read table');
      await expect(driver.getColumnStats(params, 'db', 's', 't', bad)).rejects.toThrow('Cannot read table "s"."t"');
      await expect(driver.getColumnValueOverlap(params, 'db', 's', 'c', 'id', 's', 'p', bad)).rejects.toThrow('Cannot read table "s"."p"');
    }
    expect(mockConnect).not.toHaveBeenCalled();
  });
});
