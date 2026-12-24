/** Unit tests of the read-access template (OD.7, #575). */
import { buildGrantStatement, buildGrantStatements, granteeOf, ROLE_PLACEHOLDER } from '../grant-statements';

const postgres = (source: string, grantee: string | null = null, hiddenColumns?: string[]) =>
  buildGrantStatement({ dbType: 'postgresql', source, grantee, hiddenColumns });
const snowflake = (source: string, grantee: string | null = null, hiddenColumns?: string[]) =>
  buildGrantStatement({ dbType: 'snowflake', source, grantee, hiddenColumns });

/** What is left of a statement when every quoted identifier is replaced by `X`. */
const skeleton = (sql: string) => sql.replace(/"(?:[^"]|"")*"/g, 'X');

describe('PostgreSQL', () => {
  it('grants USAGE on the schema and SELECT on the table', () => {
    expect(postgres('sales.orders', '"lector"')).toBe(
      'GRANT USAGE ON SCHEMA "sales" TO "lector";\nGRANT SELECT ON "sales"."orders" TO "lector";',
    );
  });

  it('leaves the database of a three-part source out', () => {
    expect(postgres('warehouse.sales.orders')).toBe(postgres('sales.orders'));
  });

  it('has no USAGE line for a table without a schema', () => {
    expect(postgres('orders')).toBe('GRANT SELECT ON "orders" TO <role>;');
  });

  it('grants only the hidden columns, without USAGE', () => {
    expect(postgres('sales.orders', null, ['amount', 'Order Date'])).toBe(
      'GRANT SELECT ("amount", "Order Date") ON "sales"."orders" TO <role>;',
    );
  });

  it('keeps the letter case and reads quoted names of the source', () => {
    expect(postgres('"Sales"."Order.Lines"')).toContain('GRANT SELECT ON "Sales"."Order.Lines" TO');
    expect(postgres('`Sales`.[Orders]')).toContain('GRANT SELECT ON "Sales"."Orders" TO');
  });

  it.each([
    'sales.ord"ers',
    'sales.orders"; DROP TABLE users; --',
    'sales.ord\ners; DROP TABLE users',
    "sales.o'rders",
  ])('cannot break out of the identifier: %j', (source) => {
    const statement = postgres(source);
    expect(skeleton(statement)).toBe('GRANT USAGE ON SCHEMA X TO <role>;\nGRANT SELECT ON X.X TO <role>;');
  });

  // Text after a closed quote: the source names no table, so there is no statement
  it.each(['sales."orders"; DROP TABLE users; --', '"sales"; DROP SCHEMA x CASCADE; --.orders'])('writes no statement for %j', (source) => {
    expect(postgres(source)).toBe(`Give the connection's user read access to ${source}.`);
  });

  it('doubles a quote in a name', () => {
    expect(postgres('sales.ord"ers')).toContain('"ord""ers"');
  });

  it('quotes a hidden column with a quote', () => {
    const statement = postgres('sales.orders', null, ['a"); DROP TABLE users; --']);
    expect(statement).toContain('"a""); DROP TABLE users; --"');
    expect(skeleton(statement)).toBe('GRANT SELECT (X) ON X.X TO <role>;');
  });

  it.each(['a.b.c.d', 'sales..orders', '', 'sales.'])('gives a sentence when the source is not a table name: %j', (source) => {
    expect(postgres(source)).toBe(`Give the connection's user read access to ${source}.`);
  });
});

describe('Snowflake', () => {
  it('grants SELECT on the whole three-part name to the role', () => {
    expect(snowflake('WAREHOUSE.SALES.ORDERS', 'ANALISTA')).toBe('GRANT SELECT ON TABLE "WAREHOUSE"."SALES"."ORDERS" TO ROLE ANALISTA;');
  });

  it('gives the same statement for hidden columns', () => {
    expect(snowflake('A.B.C', null, ['X'])).toBe(snowflake('A.B.C'));
    expect(snowflake('A.B.C')).toBe('GRANT SELECT ON TABLE "A"."B"."C" TO ROLE <role>;');
  });

  it('cannot be broken out of with a quote in the table name', () => {
    const statement = snowflake('db.sales.orders" TO ROLE public; --');
    expect(skeleton(statement)).toBe('GRANT SELECT ON TABLE X.X.X TO ROLE <role>;');
  });
});

describe('other engines', () => {
  it.each(['s3', 'azure_blob', 'mysql'])('%s gets a sentence, never SQL', (dbType) => {
    const text = buildGrantStatement({ dbType, grantee: null, source: 'lake/sales/orders.parquet' });
    expect(text).toContain('lake/sales/orders.parquet');
    expect(text).toMatch(/^Give /);
    expect(text).not.toContain('GRANT');
  });
});

describe('granteeOf', () => {
  const of = (dbType: string, userName: string | null, role: string | null = null) => granteeOf({ dbType, userName, role });

  it('takes the user in PostgreSQL, quoted', () => {
    expect(of('postgresql', ' carlos ', 'ignored')).toBe('"carlos"');
    expect(of('postgresql', 'car"los')).toBe('"car""los"');
  });

  it('takes the role in Snowflake, never the user', () => {
    expect(of('snowflake', 'carlos', 'ANALISTA')).toBe('ANALISTA');
    expect(of('snowflake', 'carlos')).toBeNull();
  });

  it('quotes a Snowflake role that is not a plain name', () => {
    expect(of('snowflake', null, 'Sales Readers')).toBe('"Sales Readers"');
    expect(of('snowflake', null, '"Sales Readers"')).toBe('"Sales Readers"');
    expect(of('snowflake', null, '"a" TO ROLE public; --')).toBe('"""a"" TO ROLE public; --"');
  });

  it.each([
    ['postgresql', null],
    ['postgresql', '   '],
    ['s3', 'carlos'],
  ])('is null for %s with user %j', (dbType, userName) => {
    expect(of(dbType, userName)).toBeNull();
  });

  it('leaves the placeholder unquoted', () => {
    expect(ROLE_PLACEHOLDER).toBe('<role>');
  });
});

describe('the tables a dataset query reads (#675)', () => {
  it('grants each table once, and the schema of several tables once', () => {
    expect(buildGrantStatements({ dbType: 'postgresql', grantee: '"lector"', sources: ['sales.orders', 'sales.customers', 'crm.accounts', 'sales.orders'] })).toBe(
      [
        'GRANT USAGE ON SCHEMA "sales" TO "lector";',
        'GRANT SELECT ON "sales"."orders" TO "lector";',
        'GRANT SELECT ON "sales"."customers" TO "lector";',
        'GRANT USAGE ON SCHEMA "crm" TO "lector";',
        'GRANT SELECT ON "crm"."accounts" TO "lector";',
      ].join('\n'),
    );
  });

  it('is empty without a table', () => {
    expect(buildGrantStatements({ dbType: 'postgresql', grantee: null, sources: [] })).toBe('');
  });
});
