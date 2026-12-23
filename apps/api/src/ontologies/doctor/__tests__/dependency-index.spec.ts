import { buildDependencyIndex, type DependencyIndex, type DependencyInput } from '../dependency-index';
import { doctorSubject, type Affects } from '../doctor.types';
import {
  computedField,
  conceptMapping,
  dataset,
  datasetIn,
  doctorFixture,
  type FixtureDataset,
  metric,
  plainField,
  relationship,
  VERIFIED_QUERY_IDS,
  withQueries,
} from './doctor-fixture';

const index = (vary?: (input: DependencyInput) => void): DependencyIndex => buildDependencyIndex(doctorFixture(vary));

/** The keys of every list, to compare whole impacts. */
const keys = (a: Affects) => ({
  fields: a.fields.map((r) => r.key),
  relationships: a.relationships.map((r) => r.key),
  metrics: a.metrics.map((r) => r.key),
  concepts: a.concepts.map((r) => r.key),
  verifiedQueries: a.verifiedQueries.map((r) => r.key),
  valueIndexFields: a.valueIndexFields.map((r) => r.key),
});

const NOTHING = { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] };

const BOTH_QUERIES = [VERIFIED_QUERY_IDS.customersByRegion, VERIFIED_QUERY_IDS.revenueByRegion];

/** `dataset.column` of everything a statement reads. */
const columnsRead = (ix: DependencyIndex, id: string) =>
  (ix.referencesOfVerifiedQuery(id)?.columns ?? []).map((c) => `${c.table}.${c.column}`);

describe('buildDependencyIndex on the mock ontology', () => {
  it('resolves everything of the unchanged fixture', () => {
    expect(index().unresolved).toEqual([]);
  });

  it('finds exactly 1 field, 1 relationship, 2 metrics, 1 concept and 2 verified queries for customers.region_code', () => {
    const impact = index().impactOfColumn('customers', 'region_code');

    expect(keys(impact)).toEqual({
      fields: ['customers.region_code'],
      relationships: ['customers_to_sales_regions'],
      metrics: ['Customers per region', 'Revenue by region'],
      concepts: ['Customer'],
      verifiedQueries: BOTH_QUERIES,
      valueIndexFields: [],
    });
  });

  it('references dependents by kind and name, and a verified query by its id only', () => {
    const impact = index().impactOfColumn('customers', 'region_code');

    expect(impact.fields[0]).toEqual({ kind: 'field', key: 'customers.region_code', name: 'region_code' });
    expect(impact.concepts[0]).toEqual({ kind: 'concept', key: 'Customer', name: 'Customer' });
    expect(impact.verifiedQueries[0]).toEqual({
      kind: 'verified_query',
      key: VERIFIED_QUERY_IDS.customersByRegion,
      name: VERIFIED_QUERY_IDS.customersByRegion,
    });
  });

  it('lists the fields of a column', () => {
    expect(index().fieldsOfColumn('customers', 'region_code').map((r) => r.key)).toEqual(['customers.region_code']);
  });

  it('gives the same impact for the field as for its column, without the field itself', () => {
    const ix = index();
    const column = keys(ix.impactOfColumn('customers', 'region_code'));

    expect(keys(ix.impactOfField('customers', 'region_code'))).toEqual({ ...column, fields: [] });
  });

  it('covers fields, relationships, metrics, concepts and verified queries of a dataset', () => {
    const impact = keys(index().impactOfDataset('customers'));

    expect(impact).toEqual({
      fields: ['customers.customer_id', 'customers.email', 'customers.name', 'customers.region_code'],
      relationships: ['customers_to_sales_regions', 'orders_to_customers'],
      metrics: ['Customers per region', 'Revenue by region'],
      concepts: ['Customer'],
      verifiedQueries: BOTH_QUERIES,
      valueIndexFields: [],
    });
  });

  it('includes the value-index field of a field and of its dataset', () => {
    const ix = index();

    expect(keys(ix.impactOfColumn('sales_regions', 'region_name')).valueIndexFields).toEqual(['sales_regions.region_name']);
    expect(keys(ix.impactOfDataset('shipments_legacy')).valueIndexFields).toEqual(['shipments_legacy.carrier']);
  });

  it('reports nothing that depends on an unused dataset column', () => {
    expect(keys(index().impactOfColumn('invoices', 'total'))).toEqual({ ...NOTHING, fields: ['invoices.total'] });
  });

  it('matches names without letter case', () => {
    const ix = index();

    expect(ix.impactOfColumn('CUSTOMERS', 'REGION_CODE')).toEqual(ix.impactOfColumn('customers', 'region_code'));
  });

  it('returns empty lists for an unknown dataset, column or field', () => {
    const ix = index();

    expect(keys(ix.impactOfColumn('customers', 'no_such_column'))).toEqual(NOTHING);
    expect(keys(ix.impactOfColumn('no_such_dataset', 'region_code'))).toEqual(NOTHING);
    expect(keys(ix.impactOfField('customers', 'no_such_field'))).toEqual(NOTHING);
    expect(keys(ix.impactOfDataset('no_such_dataset'))).toEqual(NOTHING);
    expect(ix.fieldsOfColumn('no_such_dataset', 'x')).toEqual([]);
    expect(ix.referencesOfMetric('no such metric')).toBeNull();
    expect(ix.referencesOfComputedField('customers', 'region_code')).toBeNull();
    expect(ix.referencesOfVerifiedQuery('no-such-id')).toBeNull();
  });

  it('returns copies, so a caller cannot change the index', () => {
    const ix = index();
    const first = ix.impactOfColumn('customers', 'region_code');
    first.fields[0].key = 'changed';
    first.metrics.length = 0;

    expect(ix.impactOfColumn('customers', 'region_code').fields[0].key).toBe('customers.region_code');
    expect(ix.impactOfColumn('customers', 'region_code').metrics).toHaveLength(2);
  });

  it('does not change its input', () => {
    const input = doctorFixture();
    const before = JSON.stringify(input);

    const ix = buildDependencyIndex(input);
    ix.impactOfDataset('customers');

    expect(JSON.stringify(input)).toBe(before);
  });

  it('accepts an empty model', () => {
    const ix = buildDependencyIndex({
      model: { semantic_model: [] },
      dialect: null,
      conceptMappings: [],
      verifiedQueries: [],
      valueIndexFields: [],
    });

    expect(ix.unresolved).toEqual([]);
    expect(keys(ix.impactOfDataset('customers'))).toEqual(NOTHING);
  });
});

describe('computed fields', () => {
  const withContact = (input: DependencyInput) => {
    datasetIn(input, 'customers').fields!.push(computedField('contact', "name || ' <' || email || '>'"));
  };

  it('is found from each column its expression names', () => {
    const ix = index(withContact);

    expect(keys(ix.impactOfColumn('customers', 'name')).fields).toEqual(['customers.contact', 'customers.name']);
    expect(keys(ix.impactOfColumn('customers', 'email')).fields).toEqual(['customers.contact', 'customers.email']);
    expect(keys(ix.impactOfColumn('customers', 'region_code')).fields).toEqual(['customers.region_code']);
  });

  it('reports the columns it names', () => {
    expect(index(withContact).referencesOfComputedField('customers', 'contact')).toEqual({
      columns: [
        { dataset: 'customers', column: 'email', inModel: true },
        { dataset: 'customers', column: 'name', inModel: true },
      ],
      fields: [],
      missing: [],
    });
  });

  it('is found from a column that no field reads', () => {
    const ix = index((input) => {
      datasetIn(input, 'customers').fields!.push(computedField('initials', 'LEFT(first_name, 1) || LEFT(last_name, 1)'));
    });

    expect(keys(ix.impactOfColumn('customers', 'last_name')).fields).toEqual(['customers.initials']);
    expect(ix.referencesOfComputedField('customers', 'initials')!.columns).toContainEqual({
      dataset: 'customers',
      column: 'last_name',
      inModel: false,
    });
  });

  it('follows computed fields built on computed fields, and what names them', () => {
    const ix = index((input) => {
      datasetIn(input, 'customers').fields!.push(
        computedField('email_lower', 'LOWER(email)'),
        computedField('email_domain', "SPLIT_PART(email_lower, '@', 2)"),
      );
      input.model.semantic_model[0].metrics!.push(metric('Domains', 'COUNT(DISTINCT customers.email_domain)'));
      input.conceptMappings.push(conceptMapping('Mail domain', 'customers', ['email_domain']));
    });

    const impact = keys(ix.impactOfColumn('customers', 'email'));

    expect(impact.fields).toEqual(['customers.email', 'customers.email_domain', 'customers.email_lower']);
    expect(impact.metrics).toEqual(['Domains']);
    expect(impact.concepts).toEqual(['Mail domain']);
    expect(keys(ix.impactOfField('customers', 'email_lower')).fields).toEqual(['customers.email_domain']);
  });

  it('follows a computed field that names a field called differently from its column', () => {
    const ix = index((input) => {
      datasetIn(input, 'customers').fields!.push(plainField('born', 'birth_date'), computedField('birth_year', 'EXTRACT(YEAR FROM born)'));
    });

    expect(keys(ix.impactOfColumn('customers', 'birth_date')).fields).toEqual(['customers.birth_year', 'customers.born']);
    expect(keys(ix.impactOfField('customers', 'born')).fields).toEqual(['customers.birth_year']);
  });

  it('does not read a date part as a column', () => {
    const ix = index((input) => {
      datasetIn(input, 'orders').fields!.push(computedField('due_date', 'DATEADD(month, 1, order_date)'));
    });

    expect(ix.referencesOfComputedField('orders', 'due_date')).toEqual({
      columns: [{ dataset: 'orders', column: 'order_date', inModel: true }],
      fields: [],
      missing: [],
    });
  });

  it('terminates when two computed fields name each other', () => {
    const ix = index((input) => {
      datasetIn(input, 'customers').fields!.push(computedField('a', 'UPPER(b)'), computedField('b', 'LOWER(a)'));
    });

    expect(keys(ix.impactOfField('customers', 'a')).fields).toEqual(['customers.b']);
    expect(keys(ix.impactOfDataset('customers')).fields).toContain('customers.a');
  });

  it('records a reference to a dataset the model does not have as missing', () => {
    const ix = index((input) => {
      datasetIn(input, 'customers').fields!.push(computedField('ghost', 'COALESCE(prospects.name, name)'));
    });

    expect(ix.referencesOfComputedField('customers', 'ghost')!.missing).toEqual(['prospects.name']);
  });
});

describe('metrics', () => {
  it('keys a metric declared on a dataset as dataset::name', () => {
    const ix = index((input) => {
      datasetIn(input, 'orders').metrics = [metric('Average order', 'AVG(amount)')];
    });

    expect(ix.impactOfColumn('orders', 'amount').metrics).toContainEqual({
      kind: 'metric',
      key: 'orders::Average order',
      name: 'Average order',
    });
    expect(keys(ix.impactOfDataset('orders')).metrics).toContain('orders::Average order');
    expect(ix.referencesOfMetric('orders::Average order')!.columns).toEqual([{ dataset: 'orders', column: 'amount', inModel: true }]);
  });

  it('counts a dataset metric without a column with its dataset', () => {
    const ix = index((input) => {
      datasetIn(input, 'invoices').metrics = [metric('Invoices', 'COUNT(*)')];
    });

    expect(keys(ix.impactOfDataset('invoices')).metrics).toEqual(['invoices::Invoices']);
  });

  it('reads the columns of a FILTER clause and of a source-qualified name', () => {
    const ix = index((input) => {
      input.model.semantic_model[0].metrics!.push(
        metric('Big spend', 'SUM(warehouse.finance.invoices.total) FILTER (WHERE orders.order_date IS NOT NULL)'),
      );
    });

    expect(keys(ix.impactOfColumn('invoices', 'total')).metrics).toEqual(['Big spend']);
    expect(keys(ix.impactOfColumn('orders', 'order_date')).metrics).toEqual(['Big spend']);
  });

  it('keeps the dependency on a column that is not a field, and reports it as missing', () => {
    const ix = index((input) => {
      input.model.semantic_model[0].metrics!.push(metric('Segments', 'COUNT(DISTINCT customers.segment)'));
    });

    expect(keys(ix.impactOfColumn('customers', 'segment')).metrics).toEqual(['Segments']);
    expect(ix.referencesOfMetric('Segments')!.missing).toEqual(['customers.segment']);
  });

  it('reports a reference without a dataset in a model metric as missing', () => {
    const ix = index((input) => {
      input.model.semantic_model[0].metrics!.push(metric('Loose', 'SUM(amount)'));
    });

    expect(ix.referencesOfMetric('Loose')!.missing).toEqual(['amount']);
  });

  it('gives every dataset on a shared table the metric that names the table', () => {
    const shared = (input: DependencyInput) => {
      input.model.semantic_model[0].datasets.push(
        dataset('orders_copy', 'sales', [plainField('amount', 'amount', 'numeric')], { source: 'warehouse.sales.orders' }),
      );
      input.model.semantic_model[0].metrics!.push(metric('By table', 'SUM(warehouse.sales.orders.amount)'));
    };
    const ix = index(shared);

    // the column is one column of one table: dropping it breaks the metric whichever dataset is asked
    expect(keys(ix.impactOfColumn('orders', 'amount')).metrics).toContain('By table');
    expect(keys(ix.impactOfColumn('orders_copy', 'amount')).metrics).toContain('By table');
  });
});

describe('unparseable input', () => {
  it('puts an unparseable metric, computed field and statement in unresolved', () => {
    const ix = index((input) => {
      input.model.semantic_model[0].metrics!.push(metric('Broken', 'SUM(orders.amount'));
      datasetIn(input, 'orders').metrics = [metric('Empty', '')];
      datasetIn(input, 'customers').fields!.push(computedField('broken', '((( name'));
      withQueries(input, 'SELEKT secret_column FROM nowhere (');
    });

    expect(ix.unresolved.map((u) => [u.kind, u.key])).toEqual([
      ['computed_field', 'customers.broken'],
      ['metric', 'Broken'],
      ['metric', 'orders::Empty'],
      ['verified_query', 'q1'],
    ]);
    for (const u of ix.unresolved) expect(u.reason).toMatch(/^parse_error/);
    expect(ix.referencesOfMetric('Broken')).toBeNull();
    expect(ix.referencesOfComputedField('customers', 'broken')).toBeNull();
    expect(ix.referencesOfVerifiedQuery('q1')).toBeNull();
  });

  it('still counts an unparseable dataset metric with its dataset', () => {
    const ix = index((input) => {
      datasetIn(input, 'orders').metrics = [metric('Empty', '')];
    });

    expect(keys(ix.impactOfDataset('orders')).metrics).toContain('orders::Empty');
  });

  it('puts every statement in unresolved when the dialect is unknown', () => {
    const ix = index((input) => {
      input.dialect = null;
    });

    expect(ix.unresolved.map((u) => u.key)).toEqual(BOTH_QUERIES);
    for (const u of ix.unresolved) expect(u.reason).toMatch(/^unsupported_dialect/);
    expect(ix.impactOfColumn('customers', 'region_code').verifiedQueries).toEqual([]);
    expect(ix.impactOfColumn('customers', 'region_code').metrics).toHaveLength(2);
  });

  it('does not treat a statement that is not a query as having no dependency', () => {
    const ix = index((input) => withQueries(input, 'DELETE FROM crm.customers', 'SELECT 1; SELECT 2'));

    expect(ix.unresolved.map((u) => u.key)).toEqual(['q1', 'q2']);
  });

  it('never puts a literal, an expression or SQL in a reason or a reference', () => {
    const secret = 'Guadalupe-Hernandez-secret';
    const ix = index((input) => {
      input.model.semantic_model[0].metrics!.push(metric('Broken', `SUM(orders.amount) + '${secret}`));
      datasetIn(input, 'customers').fields!.push(computedField('broken', `'${secret}`));
      withQueries(input, `SELECT name FROM crm.customers WHERE email = '${secret}`, `SELECT name FROM crm.customers WHERE email = '${secret}'`);
    });

    const everything = JSON.stringify([
      ix.unresolved,
      ix.referencesOfVerifiedQuery('q2'),
      ix.impactOfDataset('customers'),
    ]);

    expect(ix.unresolved.length).toBeGreaterThanOrEqual(3);
    expect(everything).not.toContain(secret);
  });
});

describe('verified-query SQL', () => {
  const read = (sql: string, vary?: (input: DependencyInput) => void) =>
    index((input) => {
      vary?.(input);
      withQueries(input, sql);
    });

  it.each([
    [
      'table aliases',
      'SELECT c.name, o.amount FROM crm.customers AS c JOIN sales.orders AS o ON o.customer_id = c.customer_id',
      ['customers.customer_id', 'customers.name', 'orders.amount', 'orders.customer_id'],
    ],
    [
      'an ORDER BY alias',
      'SELECT SUM(amount) AS total_revenue FROM sales.orders ORDER BY total_revenue DESC',
      ['orders.amount'],
    ],
    [
      'GROUP BY and ORDER BY of a computed alias',
      "SELECT DATE_TRUNC('month', order_date) AS month_start, SUM(amount) AS total FROM sales.orders GROUP BY month_start ORDER BY month_start, total",
      ['orders.amount', 'orders.order_date'],
    ],
    [
      'a CTE with an alias used outside it',
      'WITH per_region AS (SELECT region_code, COUNT(*) AS n FROM crm.customers GROUP BY region_code) SELECT region_code, n FROM per_region ORDER BY n',
      ['customers.region_code'],
    ],
    [
      'a CTE with a column list',
      'WITH t (code, how_many) AS (SELECT region_code, COUNT(*) FROM crm.customers GROUP BY region_code) SELECT code, how_many FROM t ORDER BY how_many',
      ['customers.region_code'],
    ],
    [
      'a subquery in FROM',
      'SELECT s.total FROM (SELECT customer_id, SUM(amount) AS total FROM sales.orders GROUP BY customer_id) s ORDER BY s.total',
      ['orders.amount', 'orders.customer_id'],
    ],
    [
      'a subquery in WHERE',
      'SELECT name FROM crm.customers WHERE region_code IN (SELECT region_code FROM sales.sales_regions WHERE manager IS NOT NULL)',
      ['customers.name', 'customers.region_code', 'sales_regions.manager', 'sales_regions.region_code'],
    ],
    [
      'a correlated subquery',
      'SELECT c.name FROM crm.customers c WHERE EXISTS (SELECT 1 FROM sales.orders o WHERE o.customer_id = c.customer_id)',
      ['customers.customer_id', 'customers.name', 'orders.customer_id'],
    ],
    [
      'a set operation ordered by its output',
      'SELECT region_code AS code FROM crm.customers UNION SELECT region_code FROM sales.sales_regions ORDER BY code',
      ['customers.region_code', 'sales_regions.region_code'],
    ],
    [
      'a window',
      'SELECT SUM(amount) OVER (PARTITION BY customer_id ORDER BY order_date) AS running FROM sales.orders',
      ['orders.amount', 'orders.customer_id', 'orders.order_date'],
    ],
    [
      'EXTRACT and a positional GROUP BY',
      'SELECT EXTRACT(YEAR FROM order_date) AS y, COUNT(*) FROM sales.orders GROUP BY 1 ORDER BY y',
      ['orders.order_date'],
    ],
    [
      'unqualified columns that only one joined table has',
      'SELECT region_name, amount FROM sales.orders, sales.sales_regions',
      ['orders.amount', 'sales_regions.region_name'],
    ],
    [
      'USING',
      'SELECT name, amount FROM crm.customers JOIN sales.orders USING (customer_id)',
      ['customers.customer_id', 'customers.name', 'orders.amount', 'orders.customer_id'],
    ],
    ['a three-part table name', 'SELECT carrier FROM warehouse.ops.shipments_legacy', ['shipments_legacy.carrier']],
    ['quoted, schema-qualified columns', 'SELECT "crm"."customers"."region_code" FROM "crm"."customers"', ['customers.region_code']],
    [
      'CTEs built on a star CTE',
      'WITH a AS (SELECT * FROM crm.customers), b AS (SELECT region_code FROM a) SELECT region_code FROM b',
      ['customers.region_code'],
    ],
  ])('reads %s', (_label, sql, expected) => {
    const ix = read(sql);

    expect(ix.unresolved).toEqual([]);
    expect(columnsRead(ix, 'q1')).toEqual(expected);
    expect(ix.referencesOfVerifiedQuery('q1')!.complete).toBe(true);
  });

  it('gives an unqualified column of a correlated subquery to the outer table that has it', () => {
    // orders has no region_code, so SQL reads the one of the outer customers
    const ix = read(
      "SELECT name FROM crm.customers c WHERE EXISTS (SELECT 1 FROM sales.orders o WHERE o.customer_id = c.customer_id AND region_code = 'N')",
    );

    expect(keys(ix.impactOfColumn('customers', 'region_code')).verifiedQueries).toEqual(['q1']);
    expect(columnsRead(ix, 'q1')).not.toContain('orders.region_code');
  });

  it('does not list the self-reference of a recursive CTE as a table', () => {
    const ix = read(
      'WITH RECURSIVE r AS (SELECT region_code FROM crm.customers UNION ALL SELECT region_code FROM r) SELECT region_code FROM r',
    );

    expect(ix.referencesOfVerifiedQuery('q1')!.tables.map((t) => t.table)).toEqual(['customers']);
  });

  it('reports the catalog key and the datasets of a table', () => {
    const ix = read('SELECT name FROM customers');

    expect(ix.referencesOfVerifiedQuery('q1')!.tables).toEqual([
      { catalogKey: 'crm.customers', schema: null, table: 'customers', datasets: ['customers'] },
    ]);
  });

  it('keeps a column the model does not have, so that a removed column is found', () => {
    const ix = read('SELECT segment FROM crm.customers');

    expect(ix.referencesOfVerifiedQuery('q1')!.columns).toEqual([
      { catalogKey: 'crm.customers', schema: 'crm', table: 'customers', datasets: ['customers'], column: 'segment', inModel: false },
    ]);
    expect(keys(ix.impactOfColumn('customers', 'segment')).verifiedQueries).toEqual(['q1']);
  });

  it('keeps a table the model does not have', () => {
    const ix = read('SELECT note FROM crm.prospects');

    expect(ix.referencesOfVerifiedQuery('q1')!.tables).toEqual([
      { catalogKey: 'crm.prospects', schema: 'crm', table: 'prospects', datasets: [] },
    ]);
  });

  it('counts a statement that names no column with its dataset', () => {
    const ix = read('SELECT COUNT(*) FROM finance.invoices');

    expect(keys(ix.impactOfDataset('invoices')).verifiedQueries).toEqual(['q1']);
    expect(keys(ix.impactOfColumn('invoices', 'total')).verifiedQueries).toEqual([]);
  });

  it('puts an unqualified column that two joined tables have in unresolved', () => {
    const ix = read('SELECT region_code, amount FROM crm.customers c, sales.sales_regions r, sales.orders o');

    expect(ix.unresolved).toEqual([{ kind: 'verified_query', key: 'q1', reason: 'unattributed_column' }]);
    expect(ix.referencesOfVerifiedQuery('q1')!.complete).toBe(false);
    expect(columnsRead(ix, 'q1')).toEqual(['orders.amount']);
    // still tied to the tables it reads
    expect(keys(ix.impactOfDataset('customers')).verifiedQueries).toEqual(['q1']);
  });

  it('puts an unqualified column that no joined table is known to have in unresolved', () => {
    const ix = read('SELECT mystery FROM crm.customers c JOIN sales.orders o ON o.customer_id = c.customer_id');

    expect(ix.unresolved).toEqual([{ kind: 'verified_query', key: 'q1', reason: 'unattributed_column' }]);
  });

  it('puts a table name that two schemas have in unresolved', () => {
    const ix = read('SELECT name FROM customers', (input) => {
      input.model.semantic_model[0].datasets.push(dataset('customers_archive', 'archive', [plainField('name')], { source: 'warehouse.archive.customers' }));
    });

    expect(ix.unresolved.map((u) => u.reason)).toEqual(['ambiguous_table']);
    expect(ix.referencesOfVerifiedQuery('q1')!.complete).toBe(false);
  });

  it('gives reasons that are codes only, never text of a formula or a statement', () => {
    const inputs = [
      // parser errors with formula and statement text
      index((input) => {
        datasetIn(input, 'customers').fields!.push(computedField('broken', "CASE WHEN 'Secret Value' = ((("));
        input.model.semantic_model[0].metrics!.push(metric('Broken', "SUM(customers.name WHERE 'Secret Value' ((("));
        withQueries(input, "SELECT 'Secret Value' FROM (((");
      }),
      // quoted identifiers that look like values
      read('SELECT "Secret Value" FROM crm.customers c JOIN sales.orders o ON o.customer_id = c.customer_id'),
      read('SELECT "Secret Alias"."Secret Value" FROM crm.customers'),
      read('SELECT "Secret Value" FROM customers', (input) => {
        input.model.semantic_model[0].datasets.push(
          dataset('customers_archive', 'archive', [plainField('name')], { source: 'warehouse.archive.customers' }),
        );
      }),
    ];

    for (const ix of inputs) {
      expect(ix.unresolved.length).toBeGreaterThan(0);
      for (const u of ix.unresolved) expect(u.reason).toMatch(/^[a-z0-9_]+$/);
    }
    expect(inputs[0].unresolved.map((u) => u.kind)).toEqual(['computed_field', 'metric', 'verified_query']);
  });

  it.each([
    [
      'a computed column next to a star in a CTE',
      'WITH b AS (SELECT *, amount * 2 AS total FROM sales.orders) SELECT total FROM b',
      ['orders.amount'],
    ],
    [
      'chained CTEs with computed columns next to stars',
      'WITH a AS (SELECT *, amount * 2 AS total FROM sales.orders), b AS (SELECT *, total + 1 AS more FROM a) SELECT total, more, order_date FROM b',
      ['orders.amount', 'orders.order_date'],
    ],
    [
      'a qualified star over a join',
      'WITH j AS (SELECT o.* FROM sales.orders o JOIN crm.customers c ON c.customer_id = o.customer_id) SELECT amount, order_date FROM j',
      ['customers.customer_id', 'orders.amount', 'orders.customer_id', 'orders.order_date'],
    ],
  ])('resolves %s', (_label, sql, expected) => {
    const ix = read(sql);

    expect(ix.unresolved).toEqual([]);
    expect(columnsRead(ix, 'q1')).toEqual(expected);
  });

  it('puts a name that matches nothing behind a star in unresolved', () => {
    const ix = read('WITH b AS (SELECT *, amount * 2 AS total FROM sales.orders) SELECT mystery FROM b, crm.customers');

    expect(ix.unresolved).toEqual([{ kind: 'verified_query', key: 'q1', reason: 'unattributed_column' }]);
  });

  it('gives a disabled query the same dependencies', () => {
    const ix = index((input) => {
      input.verifiedQueries[0].status = 'disabled';
    });

    expect(keys(ix.impactOfColumn('customers', 'region_code')).verifiedQueries).toEqual(BOTH_QUERIES);
  });

  it('matches upper-case identifiers of a Snowflake statement', () => {
    const ix = read('SELECT REGION_CODE, COUNT(*) AS N FROM CRM.CUSTOMERS GROUP BY REGION_CODE ORDER BY N', (input) => {
      input.dialect = 'snowflake';
    });

    expect(ix.unresolved).toEqual([]);
    expect(keys(ix.impactOfColumn('customers', 'region_code')).verifiedQueries).toEqual(['q1']);
  });
});

describe('conceptsOf', () => {
  it('names the concepts whose mapping names the field or column', () => {
    const ix = index();

    expect(ix.conceptsOf(doctorSubject.column('customers', 'region_code'))).toEqual(['Customer']);
    expect(ix.conceptsOf(doctorSubject.field('customers', 'region_code'))).toEqual(['Customer']);
  });

  it('falls back to the concepts of the dataset for a column or field no mapping names', () => {
    const ix = index((input) => {
      input.conceptMappings.push(conceptMapping('Buyer', 'customers', ['customer_id']));
    });

    expect(ix.conceptsOf(doctorSubject.field('customers', 'email'))).toEqual(['Buyer', 'Customer']);
    expect(ix.conceptsOf(doctorSubject.column('customers', 'dropped_column'))).toEqual(['Buyer', 'Customer']);
  });

  it('returns no concept for a dataset without a mapping, which means the whole ontology', () => {
    const ix = index();

    expect(ix.conceptsOf(doctorSubject.field('invoices', 'total'))).toEqual([]);
    expect(ix.conceptsOf(doctorSubject.dataset('invoices'))).toEqual([]);
    expect(ix.conceptsOf(doctorSubject.ontology())).toEqual([]);
  });

  it('groups a dataset, a table, a relationship, a metric and a verified query', () => {
    const ix = index();

    expect(ix.conceptsOf(doctorSubject.dataset('customers'))).toEqual(['Customer']);
    expect(ix.conceptsOf(doctorSubject.table('warehouse.ops.shipments_legacy'))).toEqual(['Shipment']);
    expect(ix.conceptsOf(doctorSubject.table('warehouse.ops.shipments_legacy', 'shipments_legacy'))).toEqual(['Shipment']);
    expect(ix.conceptsOf(doctorSubject.relationship('orders_to_customers'))).toEqual(['Customer', 'Order']);
    expect(ix.conceptsOf(doctorSubject.metric('Revenue by region'))).toEqual(['Customer', 'Order']);
    expect(ix.conceptsOf(doctorSubject.verifiedQuery(VERIFIED_QUERY_IDS.revenueByRegion))).toEqual(['Customer', 'Order']);
    expect(ix.conceptsOf(doctorSubject.concept('Order'))).toEqual(['Order']);
  });

  it('keeps the concept of a mapping whose dataset is gone from the model', () => {
    const ix = index((input) => {
      input.conceptMappings.push(conceptMapping('Return', 'returns', ['return_id']));
    });

    expect(ix.conceptsOf(doctorSubject.dataset('returns'))).toEqual(['Return']);
  });

  it('counts a mapping that names no field for every column of the dataset', () => {
    const ix = index((input) => {
      input.conceptMappings.push(conceptMapping('Invoice', 'invoices', []));
    });

    expect(keys(ix.impactOfColumn('invoices', 'total')).concepts).toEqual(['Invoice']);
    expect(keys(ix.impactOfDataset('invoices')).concepts).toEqual(['Invoice']);
  });
});

describe('determinism', () => {
  /** A repeatable shuffle. */
  function shuffle<T>(items: T[], seed: number): T[] {
    const out = [...items];
    let s = seed;
    for (let i = out.length - 1; i > 0; i--) {
      s = (s * 48271) % 2147483647;
      const j = s % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  const rich = (input: DependencyInput) => {
    datasetIn(input, 'customers').fields!.push(
      computedField('contact', 'name || email'),
      computedField('contact_upper', 'UPPER(contact)'),
      computedField('broken', '((('),
    );
    datasetIn(input, 'orders').metrics = [metric('Average order', 'AVG(amount)'), metric('Bad', 'AVG(')];
    input.verifiedQueries.push(
      { id: 'q3', status: 'active', sql: 'SELECT region_code FROM crm.customers, sales.sales_regions' },
      { id: 'q4', status: 'active', sql: 'nonsense (' },
    );
    input.conceptMappings.push(conceptMapping('Buyer', 'customers', ['name']));
  };

  const shuffled = (seed: number): DependencyInput => {
    const input = doctorFixture(rich);
    const def = input.model.semantic_model[0];
    def.datasets = shuffle(def.datasets, seed);
    for (const d of def.datasets as FixtureDataset[]) {
      d.fields = shuffle(d.fields!, seed + 1);
      if (d.metrics) d.metrics = shuffle(d.metrics, seed + 2);
    }
    def.relationships = shuffle(def.relationships!, seed + 3);
    def.metrics = shuffle(def.metrics!, seed + 4);
    input.conceptMappings = shuffle(input.conceptMappings, seed + 5);
    input.verifiedQueries = shuffle(input.verifiedQueries, seed + 6);
    input.valueIndexFields = shuffle(input.valueIndexFields, seed + 7);
    return input;
  };

  /** Everything the index can say, as text. */
  const dump = (input: DependencyInput) => {
    const ix = buildDependencyIndex(input);
    const def = doctorFixture(rich).model.semantic_model[0];
    return JSON.stringify([
      ix.unresolved,
      def.datasets.map((d) => [
        ix.impactOfDataset(d.name),
        ix.conceptsOf(doctorSubject.dataset(d.name)),
        d.fields!.map((f) => [
          ix.impactOfField(d.name, f.name),
          ix.impactOfColumn(d.name, f.name),
          ix.referencesOfComputedField(d.name, f.name),
          ix.conceptsOf(doctorSubject.field(d.name, f.name)),
        ]),
      ]),
      def.relationships!.map((r) => ix.conceptsOf(doctorSubject.relationship(r.name))),
      def.metrics!.map((m) => [ix.referencesOfMetric(m.name), ix.conceptsOf(doctorSubject.metric(m.name))]),
      input.verifiedQueries.map((q) => q.id).sort().map((id) => ix.referencesOfVerifiedQuery(id)),
    ]);
  };

  it('gives byte-identical output for the same input', () => {
    expect(dump(doctorFixture(rich))).toBe(dump(doctorFixture(rich)));
  });

  it.each([1, 7, 42, 1234])('gives byte-identical output for shuffled input (seed %i)', (seed) => {
    expect(dump(shuffled(seed))).toBe(dump(doctorFixture(rich)));
  });

  it('sorts every list by key without duplicates', () => {
    const ix = buildDependencyIndex(shuffled(99));

    for (const d of ['customers', 'orders', 'sales_regions']) {
      for (const list of Object.values(keys(ix.impactOfDataset(d)))) {
        expect(list).toEqual([...new Set(list)].sort());
      }
    }
  });
});

describe('a large model', () => {
  // The target is under 2 seconds, measured on an idle machine on the 3,000-concept ontology (issue #588).
  // The bound here only catches a build that stops being near linear: a shared, loaded CI machine is slower.
  it('builds the index of 3,000 datasets without slowing down out of proportion', () => {
    const count = 3000;
    const names = Array.from({ length: count }, (_, i) => `table_${i}`);
    const input: DependencyInput = {
      dialect: 'postgresql',
      model: {
        semantic_model: [
          {
            name: 'large',
            datasets: names.map((name, i) =>
              dataset(
                name,
                'bulk',
                [
                  plainField('id'),
                  plainField('parent_id'),
                  plainField('label'),
                  plainField('amount'),
                  plainField('created_at'),
                  plainField('region_code'),
                  plainField('status'),
                  plainField('owner'),
                  computedField('title', "label || ' - ' || status"),
                  // Mostly read by the metric parser; every tenth needs the SQL parser
                  computedField('year', i % 10 === 0 ? 'EXTRACT(YEAR FROM created_at)' : 'DATEPART(year, created_at)'),
                ],
                { primary_key: ['id'] },
              ),
            ),
            relationships: names.slice(1).map((name, i) => relationship(`r_${i}`, name, ['parent_id'], names[i], ['id'])),
            metrics: names.map((name, i) => metric(`m_${i}`, `SUM(${name}.amount) / NULLIF(COUNT(DISTINCT ${name}.owner), 0)`)),
          },
        ],
      },
      conceptMappings: names.map((name, i) => conceptMapping(`Concept${i}`, name, ['id', 'label'])),
      verifiedQueries: [],
      valueIndexFields: names.map((name) => ({ dataset: name, field: 'status' })),
    };

    const startedAt = Date.now();
    const ix = buildDependencyIndex(input);
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(10_000);
    expect(ix.unresolved).toEqual([]);
    expect(keys(ix.impactOfColumn('table_1500', 'label'))).toMatchObject({
      fields: ['table_1500.label', 'table_1500.title'],
      concepts: ['Concept1500'],
    });
  });
});
