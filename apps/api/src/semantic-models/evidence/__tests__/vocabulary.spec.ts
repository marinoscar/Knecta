/** Which table a name of a statement means (#1346), table families, and the text reading of a statement. */
import { nestsTooDeep, queryOfStatement, splitStatements, sqlFingerprint } from '../../../common/sql/sql-text';
import { claimsOfStatement } from '../aggregate';
import { familyOf } from '../table-families';
import { compileVocabulary, type EvidenceTableInput } from '../vocabulary';
import { shopVocabulary, statement } from './fixtures';

const table = (name: string, schema = 'sales', database = 'shopdb'): EvidenceTableInput => ({
  sourceKey: 'shop',
  database,
  schema,
  name,
  columns: [{ name: 'id', isText: false, distinctCount: null }],
});
const vocabularyOf = (...tables: EvidenceTableInput[]) => compileVocabulary({ tables, denyPatterns: [], maxValuesPerField: 10 });
const found = (vocabulary: ReturnType<typeof vocabularyOf>, name: string, schema: string | null = null, database: string | null = null) => {
  const t = vocabulary.resolve({ name, schema, database }, { database: 'shopdb', schema: 'sales' });
  return t && `${t.database}.${t.schema}.${t.name}`;
};

describe('table families', () => {
  it.each([
    ['events_2026', 'events'],
    ['events_202601', 'events'],
    ['events_2026_01', 'events'],
    ['events_20260101', 'events'],
    ['events_2026_01_01', 'events'],
    ['events_2026q1', 'events'],
    ['events_p2026_01', 'events'],
    ['Events_20260101', 'events'],
    ['orders_shard_3', 'orders'],
    ['orders_part_12', 'orders'],
    ['orders_p3', 'orders'],
    ['orders_07', 'orders'],
  ])('%s belongs to the family %s', (name, family) => {
    expect(familyOf(name)).toBe(family);
  });

  it.each(['orders', 'address_1', 'address_2', '2026', '_2026', 'events_1999999', 'top100'])('%s has no suffix', (name) => {
    expect(familyOf(name)).toBeNull();
  });

  it('folds a member that is not listed into the only table of its family', () => {
    const vocabulary = vocabularyOf(table('events_20260101'));

    expect(found(vocabulary, 'events_20260315')).toBe('shopdb.sales.events_20260101');
    expect(found(vocabulary, 'events')).toBe('shopdb.sales.events_20260101');
  });

  it('does not fold into a family the vocabulary lists apart', () => {
    const vocabulary = vocabularyOf(table('events_2025'), table('events_2026'));

    expect(found(vocabulary, 'events_2025')).toBe('shopdb.sales.events_2025');
    expect(found(vocabulary, 'events_2024')).toBeNull();
    expect(found(vocabulary, 'events')).toBeNull();
  });

  it('counts two members as one table use', () => {
    const vocabulary = vocabularyOf(table('events_20260101'));
    const result = claimsOfStatement(statement('SELECT id FROM events_20260101 UNION ALL SELECT id FROM events_20260102'), vocabulary);

    expect(result.parsed && result.claims.filter((c) => c.kind === 'table_use')).toHaveLength(1);
  });
});

describe('which table a name means', () => {
  const vocabulary = vocabularyOf(table('orders'), table('orders', 'archive'), table('customers', 'archive'), table('Items'), table('items'));

  it('takes the default schema, else the only table of the name', () => {
    expect(found(vocabulary, 'orders')).toBe('shopdb.sales.orders');
    expect(found(vocabulary, 'ORDERS', 'ARCHIVE')).toBe('shopdb.archive.orders');
    expect(found(vocabulary, 'customers')).toBe('shopdb.archive.customers');
  });

  it('takes no table of another schema or database than the one named', () => {
    expect(found(vocabulary, 'customers', 'sales')).toBeNull();
    expect(found(vocabulary, 'orders', 'sales', 'otherdb')).toBeNull();
  });

  it('tells two tables apart that differ only in case, else takes none', () => {
    expect(found(vocabulary, 'Items')).toBe('shopdb.sales.Items');
    expect(found(vocabulary, 'ITEMS')).toBeNull();
  });
});

describe('the text of statements', () => {
  it('splits at the semicolons outside strings, names, comments and dollar quotes', () => {
    const { statements, comments, readable } = splitStatements(
      "-- the first\nSELECT ';' FROM \"a;b\"; /* second ; */ SELECT $$;$$ ;\n-- last",
      'postgresql',
    );

    expect(statements).toEqual(["SELECT ';' FROM \"a;b\"", 'SELECT $$;$$']);
    expect(comments).toEqual([
      { text: 'the first', statement: 0 },
      { text: 'second ;', statement: 1 },
      { text: 'last', statement: null },
    ]);
    expect(readable).toBe(true);
  });

  it('keeps a text it cannot read as one statement', () => {
    expect(splitStatements("SELECT 'open", 'postgresql')).toMatchObject({ statements: ["SELECT 'open"], readable: false });
  });

  it.each([
    ['CREATE VIEW v AS SELECT 1;', 'SELECT 1'],
    ['CREATE TABLE t AS WITH a AS (SELECT 1) SELECT * FROM a WITH NO DATA', 'WITH a AS (SELECT 1) SELECT * FROM a'],
    ['INSERT INTO t (a, b) SELECT 1, 2', 'SELECT 1, 2'],
    ["INSERT INTO t VALUES ('x')", null],
    ['CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$', null],
    ['WITH a AS (SELECT 1) UPDATE t SET b = 1', null],
    ['GRANT SELECT ON t TO someone', null],
  ])('reads the query of %p', (sql, query) => {
    expect(queryOfStatement(sql, 'postgresql')).toBe(query);
  });

  it('gives statements that differ only in values one fingerprint, and others another', () => {
    const print = (sql: string) => sqlFingerprint(sql, 'postgresql');
    const base = print("SELECT a FROM t WHERE b IN ('x') AND c = -1 AND d = TRUE");

    expect(print("select a from t /* note */ where b in ('y', 'z') and c = 2 and d = false;")).toBe(base);
    expect(print("SELECT a FROM t WHERE e IN ('x') AND c = -1 AND d = TRUE")).not.toBe(base);
    expect(print('SELECT a - 1 FROM t')).not.toBe(print('SELECT a + 1 FROM t'));
    expect(print('SELECT "A" FROM t')).not.toBe(print('SELECT "a" FROM t'));
  });
});

/** A parse cannot be interrupted, and its time can triple with each level: such a text never reaches a grammar. */
describe('nesting that is refused before a grammar reads it', () => {
  const wrap = (open: string, inner: string, close: string, n: number): string => Array.from({ length: n }).reduce<string>((s) => open + s + close, inner);
  const where = (condition: string) => `SELECT amount FROM orders WHERE ${condition}`;

  it.each([
    ['brackets', where(wrap('(', 'amount =', ')', 12))],
    ['NOT brackets', where(wrap('NOT (', 'amount =', ')', 12))],
    ['CASE brackets', where(wrap('CASE WHEN (', 'amount =', ') THEN 1 END = 1', 12))],
    ['square brackets', where(wrap('ARRAY[', 'amount', ']', 12))],
    // Each of these once took over a minute: a subquery must not start the count again
    ['EXISTS in brackets', where(wrap('EXISTS (SELECT 1 FROM orders WHERE (((amount = 1) AND ', 'amount =', ')))', 14))],
    ['IN below many brackets', where(wrap('((((((((amount IN (SELECT amount FROM orders WHERE ', 'amount =', '))))))))) ', 6))],
  ])('%s', (_name, sql) => {
    const started = performance.now();

    expect(nestsTooDeep(sql, 'postgresql')).toBe(true);
    expect(claimsOfStatement(statement(sql), shopVocabulary())).toEqual({ parsed: false, reason: 'parse_failed' });
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it.each([
    ['joins in brackets', `SELECT o.amount FROM ${wrap('(', 'orders o', ' JOIN customers c ON ((c.customer_id = o.customer_id)))', 20)}`],
    ['derived tables', `SELECT amount FROM ${wrap('(SELECT amount FROM ', 'orders', ') t', 20)}`],
    [
      'a view as PostgreSQL prints it',
      "SELECT o.amount FROM (orders o JOIN customers c ON ((c.customer_id = o.customer_id))) WHERE ((o.order_id IN ( SELECT x.order_id FROM orders x WHERE ((x.amount = 1) AND ((x.status)::text = ANY ((ARRAY['open'::character varying])::text[]))))) AND (COALESCE(o.amount, (0)::numeric) > (1)::numeric))",
    ],
  ])('lets %s through', (_name, sql) => {
    expect(nestsTooDeep(sql, 'postgresql')).toBe(false);
    expect(claimsOfStatement(statement(sql), shopVocabulary()).parsed).toBe(true);
  });
});
