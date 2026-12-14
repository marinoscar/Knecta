import {
  cosineSimilarity,
  datasetsReferencedBySql,
  normalizeSql,
  sqlDialectForDatabaseType,
  sqlMatchesNormalized,
} from './verified-query-match';

describe('verified query matching (DA2.15)', () => {
  describe('normalizeSql', () => {
    it('collapses whitespace and case, drops comments and a trailing semicolon', () => {
      expect(normalizeSql('SELECT  region,\n  SUM(amount) -- total\nFROM sales.orders GROUP BY region;')).toBe(
        normalizeSql('select region, sum(amount) from SALES.ORDERS group by region'),
      );
    });

    it('replaces string and number literals with placeholders', () => {
      expect(normalizeSql("SELECT * FROM t WHERE region = 'EMEA' AND year = 2024 LIMIT 10")).toBe(
        'select * from t where region = ? and year = ? limit ?',
      );
    });

    it('treats quoted and unquoted identifiers alike', () => {
      expect(normalizeSql('SELECT "Region" FROM "sales"."orders"')).toBe(normalizeSql('select region from sales.orders'));
    });

    it('never throws on text it cannot tokenize', () => {
      expect(normalizeSql("SELECT 'unterminated")).toBe("select 'unterminated");
      expect(normalizeSql(undefined as unknown as string)).toBe('');
    });
  });

  describe('sqlMatchesNormalized', () => {
    it('matches statements that differ only in literals and time window', () => {
      expect(
        sqlMatchesNormalized(
          "SELECT region, SUM(amount) FROM orders WHERE order_date >= '2023-01-01' GROUP BY region",
          "select region, sum(amount)\nfrom orders\nwhere order_date >= '2024-07-01'\ngroup by region;",
        ),
      ).toBe(true);
      expect(sqlMatchesNormalized('SELECT a FROM t WHERE x > -5', 'SELECT a FROM t WHERE x > 7')).toBe(true);
    });

    it('does not match statements with a different structure', () => {
      expect(sqlMatchesNormalized('SELECT region, SUM(amount) FROM orders GROUP BY region', 'SELECT region, AVG(amount) FROM orders GROUP BY region')).toBe(false);
      expect(sqlMatchesNormalized('SELECT a FROM t', 'SELECT a FROM t WHERE b = 1')).toBe(false);
      expect(sqlMatchesNormalized('', '')).toBe(false);
    });
  });

  describe('cosineSimilarity', () => {
    it('is 1 for the same direction and 0 for orthogonal vectors', () => {
      expect(cosineSimilarity([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
      expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    });

    it('is 0 for empty, zero or different-length vectors', () => {
      expect(cosineSimilarity([], [])).toBe(0);
      expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
      expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
    });
  });

  describe('datasetsReferencedBySql', () => {
    const datasets = [
      { name: 'orders', source: 'shop.public.orders' },
      { name: 'customers', source: 'shop.public.customers' },
      { name: 'products', source: 'shop.public.products' },
    ];

    it('finds datasets by qualified source, quoted or not', () => {
      expect(
        datasetsReferencedBySql(
          'SELECT c.name FROM public.orders o JOIN "public"."customers" c ON o.customer_id = c.id',
          datasets,
        ),
      ).toEqual(['orders', 'customers']);
    });

    it('finds datasets referenced by bare table name', () => {
      expect(datasetsReferencedBySql('SELECT * FROM products', datasets)).toEqual(['products']);
    });

    it('returns nothing for SQL that cannot be tokenized', () => {
      expect(datasetsReferencedBySql("SELECT 'x", datasets)).toEqual([]);
    });
  });

  it('maps database types to validator dialects', () => {
    expect(sqlDialectForDatabaseType('postgresql')).toBe('postgresql');
    expect(sqlDialectForDatabaseType('s3')).toBe('duckdb');
    expect(sqlDialectForDatabaseType('azure_blob')).toBe('duckdb');
    expect(sqlDialectForDatabaseType('snowflake')).toBe('snowflake');
    expect(sqlDialectForDatabaseType(undefined)).toBe('generic');
  });
});
