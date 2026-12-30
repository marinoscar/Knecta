import type { SqlDialect } from '../../../common/sql/sql-analysis';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../common/schemas/settings.schema';
import { createFileReader, type FileReader, type SourceTables } from '../statement-reader';
import type { EvidenceTableInput } from '../vocabulary';

const table = (sourceKey: string, name: string, ...columns: string[]): EvidenceTableInput => ({
  sourceKey,
  database: `${sourceKey}db`,
  schema: 'public',
  name,
  columns: columns.map((c) => ({ name: c, isText: false, distinctCount: null })),
});

const SHOP: SourceTables = { dialect: 'postgresql', tables: [table('shop', 'orders', 'id', 'customer_id'), table('shop', 'customers', 'id')] };
const SUPPORT: SourceTables = { dialect: 'postgresql', tables: [table('support', 'tickets', 'id', 'customer_id'), table('support', 'customers', 'id')] };

const reader = (...sources: SourceTables[]) => createFileReader(sources, { denyPatterns: [...DEFAULT_VALUE_INDEX_DENY_PATTERNS], maxValuesPerField: 1000 });
const texts = async (r: FileReader, file: string) => (await r.split(file)).map((s) => s.text.trim());

/** The tables a statement is taken to be about, `source.table`, or why it gives nothing. */
function about(r: FileReader, sql: string, dialect: SqlDialect = 'postgresql') {
  const result = r.read({ text: sql, dialect });
  if (!result.parsed) return result.reason;
  return result.claims.filter((c) => c.kind === 'table_use').map((c) => `${c.subject.tables[0].sourceKey}.${c.subject.tables[0].table}`).sort();
}

describe('createFileReader: the statements of a file (#1347)', () => {
  it('splits at semicolons, not at those inside quotes or comments', async () => {
    const file = [
      "-- orders; all of them",
      "SELECT ';' AS sep, \"a;b\" FROM orders;",
      '/* one; two */ SELECT id FROM customers;',
      "SELECT 'it''s; fine' FROM orders",
    ].join('\n');

    const split = await texts(reader(SHOP), file);

    expect(split).toHaveLength(3);
    expect(split[0]).toContain("';' AS sep");
    expect(split[1]).toContain('SELECT id FROM customers');
    expect(split[2]).toContain("'it''s; fine'");
  });

  it('reads each statement in the dialect that can split the file', async () => {
    // `//` starts a comment in Snowflake only: elsewhere the quote in it is never closed
    const file = "SELECT id FROM orders; // it's here\nSELECT id FROM customers;";
    const snowflake: SourceTables = { ...SHOP, dialect: 'snowflake' };

    const split = await reader(SHOP, snowflake).split(file);

    expect(split).toHaveLength(2);
    expect(split.map((s) => s.dialect)).toEqual(['snowflake', 'snowflake']);
  });

  it('keeps a file whole beyond the piece it reads at once, also with a semicolon inside a long string', async () => {
    const long = `SELECT '${'x;\n'.repeat(150_000)}' AS blob FROM orders`;
    const file = `${'SELECT id FROM orders;\n'.repeat(3)}${long};\nSELECT id FROM customers;\n`;

    const split = await texts(reader(SHOP), file);

    expect(split).toHaveLength(5);
    expect(split[3]).toHaveLength(long.length);
    expect(split[4]).toContain('customers');
  });

  it('stops at an abort', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stopped'));
    await expect(reader(SHOP).split('SELECT 1;', controller.signal)).rejects.toThrow('stopped');
  });
});

describe('createFileReader: which connection a statement is about (#1347)', () => {
  const both = reader(SHOP, SUPPORT);

  it('is the one whose tables it names', () => {
    expect(about(both, 'SELECT id FROM orders')).toEqual(['shop.orders']);
    expect(about(both, 'SELECT id FROM tickets')).toEqual(['support.tickets']);
    // The other table says which "customers" is meant
    expect(about(both, 'SELECT o.id FROM orders o JOIN customers c ON c.id = o.customer_id')).toEqual(['shop.customers', 'shop.orders']);
    expect(about(both, 'SELECT t.id FROM tickets t JOIN customers c ON c.id = t.customer_id')).toEqual(['support.customers', 'support.tickets']);
  });

  it('claims nothing about a name that two connections have and nothing tells apart', () => {
    expect(about(both, 'SELECT id FROM customers')).toBe('no_known_table');
  });

  it('keeps a statement that names tables of two connections, for candidates across them', () => {
    const result = both.read({ text: 'SELECT o.id FROM orders o JOIN tickets t ON t.customer_id = o.customer_id', dialect: 'postgresql' });

    expect(result.parsed && result.claims.filter((c) => c.kind === 'join').map((c) => c.subject.tables.map((t) => `${t.sourceKey}.${t.table}`).sort())).toEqual([
      ['shop.orders', 'support.tickets'],
    ]);
  });

  it('counts a statement that names no table of the run', () => {
    expect(about(both, 'SELECT id FROM suppliers')).toBe('no_known_table');
    expect(about(reader(SHOP), 'SELECT id FROM suppliers')).toBe('no_known_table');
    expect(about(both, 'DELETE FROM orders')).toBe('not_a_query');
  });
});

describe('createFileReader: a long file never holds up other work for long (#1347)', () => {
  const statements = (n: number) => Array.from({ length: n }, (_, i) => `SELECT id FROM orders WHERE id > ${i};`);

  it('splits a file that is one line', async () => {
    const split = await texts(reader(SHOP), statements(10_000).join(' '));

    expect(split).toHaveLength(10_000);
    expect(split.at(-1)).toContain('id > 9999');
  });

  it('passes over a quote that is never closed, and reads on behind it', async () => {
    const file = `SELECT 'open FROM orders;\n${statements(60_000).join('\n')}\nSELECT id FROM customers;`;

    const split = await texts(reader(SHOP), file);

    // What stood within reach of the quote is one statement, the rest is read
    expect(split.length).toBeGreaterThan(10_000);
    expect(split[0].length).toBeGreaterThan(50_000);
    expect(split[0].length).toBeLessThanOrEqual(1_600_000);
    expect(split.at(-1)).toBe('SELECT id FROM customers');
  });
});
