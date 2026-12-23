import { SqlDialect } from '../../../data-agent/agent/sql/sql-analysis';
import {
  VerifiedQueryCatalog,
  VerifiedQueryCheckInput,
  VerifiedQueryRow,
  runVerifiedQueryChecks,
} from '../checks/verified-query-checks';
import { DependencyInput, buildDependencyIndex } from '../dependency-index';
import { doctorFixture, withQueries } from './doctor-fixture';

/** The catalog as the warehouse would answer for the fixture: every field is a column. */
function catalogOf(input: DependencyInput): VerifiedQueryCatalog & { tables: Map<string, { name: string }[]> } {
  const tables = new Map<string, { name: string }[]>();
  for (const d of input.model.semantic_model[0].datasets) {
    tables.set(
      d.source.split('.').slice(1).join('.'),
      (d.fields ?? []).map((f) => ({ name: f.name })),
    );
  }
  return {
    engineSupported: true,
    connectionAvailable: true,
    tables,
    missingTables: [],
    missingIsCertain: true,
    hiddenColumns: new Map(),
  };
}

type Catalog = ReturnType<typeof catalogOf>;

const dropColumn = (c: Catalog, table: string, column: string) =>
  c.tables.set(
    table,
    c.tables.get(table)!.filter((x) => x.name !== column),
  );

const dropTable = (c: Catalog, table: string) => {
  c.tables.delete(table);
  c.missingTables = [...c.missingTables, table];
};

/** The check input for these statements (ids `q1`, `q2`, ...). */
function checkInput(
  statements: string[],
  options: { dialect?: SqlDialect; vary?: (catalog: Catalog) => void; rows?: VerifiedQueryRow[] } = {},
): VerifiedQueryCheckInput {
  const input = doctorFixture((i) => {
    i.dialect = options.dialect ?? 'postgresql';
    withQueries(i, ...statements);
  });
  const catalog = catalogOf(input);
  options.vary?.(catalog);
  return {
    model: input.model,
    databaseName: 'warehouse',
    catalog,
    index: buildDependencyIndex(input),
    queries: options.rows ?? input.verifiedQueries.map((q) => ({ id: q.id, status: q.status, hasValidationError: false })),
  };
}

const run = (...args: Parameters<typeof checkInput>) => runVerifiedQueryChecks(checkInput(...args));
const evidence = (...args: Parameters<typeof checkInput>) => run(...args).findings.map((f) => f.evidence);

describe('runVerifiedQueryChecks', () => {
  it('queries that match the catalog give no finding and an ok layer', () => {
    expect(run(['SELECT region_code FROM crm.customers', 'SELECT amount FROM sales.orders'])).toEqual({
      findings: [],
      layer: { layer: 'verified_queries', status: 'ok', checked: 2 },
    });
  });

  describe('verified_query_will_fail', () => {
    it('names a dropped column, with the query id as subject and its concepts', () => {
      const result = run(['SELECT region_code FROM crm.customers'], { vary: (c) => dropColumn(c, 'crm.customers', 'region_code') });
      expect(result.findings).toEqual([
        expect.objectContaining({
          code: 'verified_query_will_fail',
          severity: 'breaking',
          layer: 'verified_queries',
          subject: { kind: 'verified_query', key: 'q1' },
          concepts: ['Customer'],
          evidence: { missingTables: [], missingColumns: ['crm.customers.region_code'] },
        }),
      ]);
      expect(result.layer).toEqual({ layer: 'verified_queries', status: 'issues', checked: 1 });
    });

    it('names a missing table, and not the columns of that table', () => {
      expect(evidence(['SELECT region_code, name FROM crm.customers'], { vary: (c) => dropTable(c, 'crm.customers') })).toEqual([
        { missingTables: ['crm.customers'], missingColumns: [] },
      ]);
    });

    it('a missing table of a join is the finding; an unqualified name beside it cannot be told', () => {
      const result = run(['SELECT name, amount FROM crm.customers JOIN sales.orders USING (customer_id)'], {
        vary: (c) => dropTable(c, 'sales.orders'),
      });
      expect(result.findings.map((f) => f.evidence)).toEqual([{ missingTables: ['sales.orders'], missingColumns: [] }]);
    });

    it('says nothing about a missing table that may exist without a grant', () => {
      const result = run(['SELECT name FROM crm.customers'], {
        vary: (c) => {
          dropTable(c, 'crm.customers');
          c.missingIsCertain = false;
        },
      });
      expect(result.findings).toEqual([]);
      expect(result.layer).toMatchObject({ status: 'inconclusive', checked: 0, notes: ['queries_not_compared:1'] });
    });

    it('says nothing about a hidden column, in any letter case', () => {
      const result = run(['SELECT email FROM crm.customers'], {
        vary: (c) => {
          dropColumn(c, 'crm.customers', 'email');
          c.hiddenColumns = new Map([['crm.customers', ['EMAIL']]]);
        },
      });
      expect(result.findings).toEqual([]);
      expect(result.layer).toMatchObject({ status: 'inconclusive', notes: ['queries_not_compared:1'] });
    });

    it('still reports the other missing column beside a hidden one', () => {
      expect(
        evidence(['SELECT email, name FROM crm.customers'], {
          vary: (c) => {
            dropColumn(c, 'crm.customers', 'email');
            dropColumn(c, 'crm.customers', 'name');
            c.hiddenColumns = new Map([['crm.customers', ['email']]]);
          },
        }),
      ).toEqual([{ missingTables: [], missingColumns: ['crm.customers.name'] }]);
    });

    it('compares names without letter case', () => {
      expect(evidence(['SELECT "Name", NAME, Region_Code FROM CRM.Customers'])).toEqual([]);
    });

    it('gives one finding per query with every missing name sorted', () => {
      expect(
        evidence(['SELECT c.region_code, c.email, o.amount FROM crm.customers c JOIN sales.orders o ON o.customer_id = c.customer_id'], {
          vary: (c) => {
            dropColumn(c, 'crm.customers', 'region_code');
            dropColumn(c, 'crm.customers', 'email');
            dropColumn(c, 'sales.orders', 'amount');
          },
        }),
      ).toEqual([
        { missingTables: [], missingColumns: ['crm.customers.email', 'crm.customers.region_code', 'sales.orders.amount'] },
      ]);
    });

    it('is not fooled by an alias with the name of the dropped column', () => {
      expect(
        evidence(['SELECT region_code AS region_code FROM crm.customers ORDER BY region_code'], {
          vary: (c) => dropColumn(c, 'crm.customers', 'region_code'),
        }),
      ).toEqual([{ missingTables: [], missingColumns: ['crm.customers.region_code'] }]);
    });

    it.each([
      ['through a star CTE', 'WITH a AS (SELECT * FROM crm.customers) SELECT region_code FROM a'],
      ['through a star subquery', 'SELECT t.region_code FROM (SELECT * FROM crm.customers) t'],
      ['beside a star', "SELECT * FROM crm.customers c WHERE c.region_code = 'x'"],
      ['under an output alias', 'SELECT region_code AS area FROM crm.customers ORDER BY area'],
      ['in a subquery', 'SELECT name FROM crm.customers WHERE customer_id IN (SELECT customer_id FROM crm.customers WHERE region_code IS NULL)'],
    ])('finds a dropped column %s', (_name, sql) => {
      expect(evidence([sql], { vary: (c) => dropColumn(c, 'crm.customers', 'region_code') })).toEqual([
        { missingTables: [], missingColumns: ['crm.customers.region_code'] },
      ]);
    });

    it('never compares a disabled query', () => {
      const result = run(['SELECT region_code FROM crm.customers'], {
        vary: (c) => dropColumn(c, 'crm.customers', 'region_code'),
        rows: [{ id: 'q1', status: 'disabled', hasValidationError: false }],
      });
      expect(result.findings).toEqual([]);
      expect(result.layer).toEqual({ layer: 'verified_queries', status: 'ok', checked: 0 });
    });

    it('holds no SQL or literal', () => {
      const result = run(["SELECT region_code FROM crm.customers WHERE name = 'SECRET_LITERAL'"], {
        vary: (c) => dropColumn(c, 'crm.customers', 'region_code'),
      });
      expect(result.findings).toHaveLength(1);
      expect(JSON.stringify(result)).not.toMatch(/SECRET_LITERAL|SELECT|WHERE/);
    });
  });

  describe('verified_query_disabled', () => {
    it('is an info finding for a disabled query with a stored error, with empty evidence', () => {
      const result = run([], { rows: [{ id: 'q9', status: 'disabled', hasValidationError: true }] });
      expect(result.findings).toEqual([
        expect.objectContaining({
          code: 'verified_query_disabled',
          severity: 'info',
          subject: { kind: 'verified_query', key: 'q9' },
          evidence: {},
        }),
      ]);
      expect(result.layer.status).toBe('ok');
    });

    it('is not raised for a disabled query without an error, nor for an active one with an old error', () => {
      const rows = [
        { id: 'a', status: 'disabled', hasValidationError: false },
        { id: 'q1', status: 'active', hasValidationError: true },
      ];
      expect(run(['SELECT name FROM crm.customers'], { rows }).findings).toEqual([]);
    });
  });

  describe('what cannot be compared', () => {
    it.each<[string, (i: VerifiedQueryCheckInput) => void]>([
      ['the catalog was not read', (i) => (i.catalog = null)],
      ['the engine is not supported', (i) => (i.catalog = { ...i.catalog!, engineSupported: false })],
      ['the connection is unavailable', (i) => (i.catalog = { ...i.catalog!, connectionAvailable: false })],
    ])('%s: queries_catalog_unread, inconclusive, disabled ones still reported', (_name, vary) => {
      const input = checkInput(['SELECT name FROM crm.customers', 'SELECT amount FROM sales.orders'], {
        rows: [
          { id: 'q1', status: 'active', hasValidationError: false },
          { id: 'q2', status: 'active', hasValidationError: false },
          { id: 'q3', status: 'disabled', hasValidationError: true },
        ],
      });
      vary(input);
      const result = runVerifiedQueryChecks(input);
      expect(result.findings.map((f) => f.code)).toEqual(['verified_query_disabled']);
      expect(result.layer).toEqual({
        layer: 'verified_queries',
        status: 'inconclusive',
        checked: 0,
        notes: ['queries_catalog_unread:2'],
      });

      // Nothing active: nothing was left out
      const none = checkInput([]);
      vary(none);
      expect(runVerifiedQueryChecks(none).layer).toEqual({ layer: 'verified_queries', status: 'ok', checked: 0 });
      const disabled = checkInput([], { rows: [{ id: 'q3', status: 'disabled', hasValidationError: false }] });
      vary(disabled);
      expect(runVerifiedQueryChecks(disabled).layer).toEqual({ layer: 'verified_queries', status: 'ok', checked: 0 });
    });

    it('SQL that cannot be read gives no finding: queries_sql_unread', () => {
      const result = run(['this is not sql (', 'DELETE FROM crm.customers', 'SELECT name FROM crm.customers']);
      expect(result.findings).toEqual([]);
      expect(result.layer).toEqual({
        layer: 'verified_queries',
        status: 'inconclusive',
        checked: 1,
        notes: ['queries_sql_unread:2'],
      });
    });

    it.each([
      ['a table outside the model', 'SELECT name FROM staging.scratch'],
      ['a system catalog', 'SELECT table_name FROM information_schema.tables'],
      ['a table in another database', 'SELECT name FROM otherdb.crm.customers'],
    ])('%s is unknown, not missing', (_name, sql) => {
      const result = run([sql]);
      expect(result.findings).toEqual([]);
      expect(result.layer).toMatchObject({ status: 'inconclusive', checked: 0, notes: ['queries_not_compared:1'] });
    });

    it('a table in another database is not compared even when a column is gone here', () => {
      expect(
        evidence(['SELECT name FROM otherdb.crm.customers'], { vary: (c) => dropColumn(c, 'crm.customers', 'name') }),
      ).toEqual([]);
    });

    it('accepts the database that was read and the database a source names', () => {
      const input = checkInput(['SELECT name FROM warehouse.crm.customers'], { vary: (c) => dropColumn(c, 'crm.customers', 'name') });
      input.databaseName = 'Warehouse';
      expect(runVerifiedQueryChecks(input).findings).toHaveLength(1);
      // The dataset's own `source` names `warehouse` too
      input.databaseName = 'something_else';
      expect(runVerifiedQueryChecks(input).findings).toHaveLength(1);
    });

    it('counts unread and uncompared queries apart from the checked ones', () => {
      const result = run(['nonsense (', 'SELECT name FROM staging.scratch', 'SELECT name FROM crm.customers']);
      expect(result.layer).toMatchObject({ checked: 1, notes: ['queries_sql_unread:1', 'queries_not_compared:1'] });
    });
  });

  describe('names that are no column', () => {
    it.each(['ctid', 'xmin', 'tableoid', 'filename'])('never reports the system column %s', (name) => {
      const result = run([`SELECT ${name}, order_id FROM sales.orders`]);
      expect(result.findings).toEqual([]);
    });

    it.each<[SqlDialect, string]>([
      ['snowflake', 'SELECT DATEDIFF(d, order_date, CURRENT_TIMESTAMP) FROM sales.orders'],
      ['snowflake', 'SELECT DATE_PART(dow, order_date), DATE_PART(yr, order_date) FROM sales.orders'],
    ])('leaves a short date word uncompared (%s: %s)', (dialect, sql) => {
      const result = run([sql], { dialect });
      expect(result.findings).toEqual([]);
      expect(result.layer).toMatchObject({ status: 'inconclusive', notes: ['queries_not_compared:1'] });
    });

    it.each(['d', 'yr', 'wk', 'current_schema', 'current_warehouse', 'epoch_second', 'timezone_hour'])(
      'does not report the unqualified word %s, and reports it when qualified',
      (word) => {
        expect(run([`SELECT ${word} FROM sales.orders`]).findings).toEqual([]);
        expect(evidence([`SELECT o.${word} FROM sales.orders o`])).toEqual([
          { missingTables: [], missingColumns: [`sales.orders.${word}`] },
        ]);
      },
    );
  });

  /** Statements that are right for the warehouse: a finding here is a false alarm. */
  describe('no false alarm', () => {
    it.each<[SqlDialect, string]>([
      ['postgresql', 'SELECT * FROM crm.customers'],
      ['postgresql', 'SELECT c.* FROM crm.customers c'],
      ['postgresql', 'SELECT region_code, COUNT(*) AS n FROM crm.customers GROUP BY region_code ORDER BY n DESC'],
      ['postgresql', 'SELECT region_code AS area, COUNT(*) AS n FROM crm.customers GROUP BY area HAVING COUNT(*) > 1'],
      ['postgresql', 'SELECT SUM(amount) AS total FROM sales.orders ORDER BY total'],
      ['postgresql', 'WITH a AS (SELECT region_code AS r FROM crm.customers) SELECT r FROM a ORDER BY r'],
      ['postgresql', 'WITH a(r, n) AS (SELECT region_code, COUNT(*) FROM crm.customers GROUP BY 1) SELECT r, n FROM a'],
      ['postgresql', 'SELECT t.x FROM (SELECT region_code AS x FROM crm.customers) t ORDER BY x'],
      ['postgresql', 'SELECT name FROM (SELECT * FROM crm.customers) t'],
      [
        'postgresql',
        'WITH a AS (SELECT c.*, o.amount FROM crm.customers c JOIN sales.orders o ON o.customer_id = c.customer_id) SELECT name, amount FROM a',
      ],
      ['postgresql', 'SELECT q.amount, q.name FROM (SELECT * FROM crm.customers c JOIN sales.orders o USING (customer_id)) q'],
      ['postgresql', 'SELECT name, amount FROM crm.customers JOIN sales.orders USING (customer_id)'],
      ['postgresql', 'SELECT name FROM crm.customers c WHERE EXISTS (SELECT 1 FROM sales.orders o WHERE o.customer_id = c.customer_id)'],
      [
        'postgresql',
        'SELECT (SELECT MAX(order_date) FROM sales.orders o WHERE o.customer_id = c.customer_id) AS last_order FROM crm.customers c ORDER BY last_order',
      ],
      ['postgresql', 'SELECT region_code FROM crm.customers UNION SELECT region_code FROM sales.sales_regions ORDER BY region_code'],
      ['postgresql', 'SELECT EXTRACT(YEAR FROM order_date) AS yr, SUM(amount) AS s FROM sales.orders GROUP BY yr ORDER BY yr'],
      ['postgresql', "SELECT DATE_TRUNC('month', order_date) AS month, SUM(amount) FROM sales.orders GROUP BY month"],
      ['postgresql', "SELECT order_id FROM sales.orders WHERE order_date > CURRENT_DATE - INTERVAL '30 days'"],
      ['postgresql', 'SELECT COUNT(o) FROM sales.orders o'],
      ['postgresql', 'SELECT order_id, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY order_date DESC) AS rn FROM sales.orders'],
      ['postgresql', 'SELECT name FROM customers'],
      ['postgresql', 'SELECT s.n, o.order_id FROM sales.orders o CROSS JOIN generate_series(1, 3) AS s(n)'],
      ['postgresql', 'SELECT v.a, c.name FROM crm.customers c JOIN (VALUES (1), (2)) AS v(a) ON v.a = c.customer_id'],
      ['postgresql', 'SELECT name::text, customer_id::varchar(10) FROM crm.customers'],
      ['postgresql', 'SELECT name AS "Who" FROM crm.customers ORDER BY "Who"'],
      ['postgresql', 'SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY amount) FROM sales.orders'],
      ['postgresql', 'SELECT SUM(amount) FILTER (WHERE order_date IS NOT NULL) FROM sales.orders'],
      ['postgresql', 'WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT n FROM r'],
      ['snowflake', 'SELECT region_code AS area, COUNT(*) AS n FROM crm.customers WHERE area IS NOT NULL GROUP BY area'],
      ['snowflake', 'SELECT amount * 2 AS double_amount, double_amount + 1 AS more FROM sales.orders'],
      ['snowflake', 'SELECT DATEDIFF(day, order_date, CURRENT_DATE) AS age FROM sales.orders'],
      ['snowflake', 'SELECT DATEADD(month, -1, order_date) FROM sales.orders'],
      ['snowflake', 'SELECT name, SYSDATE FROM crm.customers QUALIFY ROW_NUMBER() OVER (PARTITION BY region_code ORDER BY name) = 1'],
      ['snowflake', 'SELECT f.value, c.name FROM crm.customers c, LATERAL FLATTEN(input => c.email) f'],
      ['snowflake', 'SELECT name, value FROM crm.customers, LATERAL FLATTEN(input => email)'],
      ['sqlserver', 'SELECT TOP 5 name FROM crm.customers ORDER BY name'],
      ['sqlserver', 'SELECT DATEPART(yy, order_date), DATEDIFF(dd, order_date, GETDATE()) FROM sales.orders'],
      ['mysql', 'SELECT TIMESTAMPDIFF(MONTH, order_date, NOW()) FROM sales.orders'],
      ['mysql', 'SELECT name AS n FROM crm.customers ORDER BY n LIMIT 5'],
      ['databricks', 'SELECT region_code AS r, COUNT(*) FROM crm.customers GROUP BY r'],
      ['duckdb', 'SELECT filename, name FROM crm.customers'],
    ])('%s: %s', (dialect, sql) => {
      expect(run([sql], { dialect }).findings).toEqual([]);
    });
  });
});
