/**
 * Source changes guard (OD.17, #585): which broken elements a question needs,
 * the words of the refusal and the guard object. Pure: no model, no database.
 */
import type { BreakingSubject, OpenBreakingSubjects } from '../../../../ontologies/doctor/doctor-read.service';
import { sourceChangesCaveats } from '../result-caveats';
import { mappedObjects, matchBreakingSubjects, SourceChangeGuard, sourceChangedText, type NeededElements } from '../source-changes';

const yamlOf = (name: string, fields: string[]) => `name: ${name}\nfields:\n${fields.map((f) => `  - name: ${f}`).join('\n')}\n`;
const SCHEMAS = [
  { name: 'orders', source: 'warehouse.sales.orders', yaml: yamlOf('orders', ['order_id', 'customer_id', 'amount', 'status']) },
  { name: 'customers', source: 'warehouse.crm.customers', yaml: yamlOf('customers', ['customer_id', 'region_code', 'status']) },
  { name: 'regions', source: 'warehouse.crm.regions', yaml: yamlOf('regions', ['region_code', 'region_name']) },
];

/** A removed source column: `dataset.column` is the subject. */
function column(dataset: string, name: string, over: Partial<BreakingSubject> = {}): BreakingSubject {
  return {
    kind: 'column',
    name: `${dataset}.${name}`,
    dataset,
    field: name,
    findingCode: 'column_removed',
    cause: { kind: 'column', name: `${dataset}.${name}`, dataset, field: name },
    ...over,
  };
}
const REGION = column('customers', 'region_code');
const TABLE: BreakingSubject = {
  kind: 'dataset',
  name: 'regions',
  findingCode: 'table_removed',
  cause: { kind: 'table', name: 'warehouse.crm.regions', dataset: 'regions' },
};
const RELATIONSHIP: BreakingSubject = {
  kind: 'relationship',
  name: 'customers_to_regions',
  findingCode: 'column_removed',
  cause: REGION.cause,
};
const METRIC: BreakingSubject = {
  kind: 'metric',
  name: 'Revenue per region',
  findingCode: 'metric_unresolved',
  cause: { kind: 'metric', name: 'Revenue per region' },
};

const PG = { databaseType: 'postgresql', schemas: SCHEMAS };
const sql = (statement: string, need: NeededElements = {}) => ({ ...PG, statements: [statement], ...need });
const names = (matched: BreakingSubject[]) => matched.map((m) => m.name);

describe('matchBreakingSubjects', () => {
  describe('dataset', () => {
    it('matches a declared dataset, its source table, a mapped object and a table the statement reads', () => {
      expect(names(matchBreakingSubjects([TABLE], { ...PG, datasets: ['Regions'] }))).toEqual(['regions']);
      expect(names(matchBreakingSubjects([TABLE], { ...PG, datasets: ['warehouse.crm.regions'] }))).toEqual(['regions']);
      expect(names(matchBreakingSubjects([TABLE], { ...PG, objects: ['regions'] }))).toEqual(['regions']);
      expect(names(matchBreakingSubjects([TABLE], sql('SELECT region_name FROM crm.regions')))).toEqual(['regions']);
    });

    it('matches the table an unknown-table error names', () => {
      const error = 'relation "crm.regions" does not exist';
      expect(names(matchBreakingSubjects([TABLE], { ...PG, error }))).toEqual(['regions']);
    });

    it('does not match another dataset or a column of the same name', () => {
      expect(matchBreakingSubjects([TABLE], sql('SELECT o.amount AS regions FROM sales.orders o', { datasets: ['orders'] }))).toEqual([]);
    });
  });

  describe('column and field', () => {
    it.each([
      ['qualified by an alias', 'SELECT c."region_code" FROM crm.customers c'],
      ['qualified by the table', 'SELECT customers.region_code FROM crm.customers'],
      ['unqualified, one table', 'SELECT region_code FROM crm.customers'],
      ['in a WHERE clause only', "SELECT c.customer_id FROM crm.customers c WHERE c.region_code = 'N'"],
      ['in a join condition', 'SELECT o.amount FROM sales.orders o JOIN crm.customers c ON o.customer_id = c.region_code'],
      ['renamed on output', 'SELECT c.region_code AS region FROM crm.customers c'],
      ['under its own alias', 'SELECT c.region_code AS region_code FROM crm.customers c'],
      ['inside a function', 'SELECT UPPER(region_code) AS r FROM crm.customers'],
      ['in a CASE under its own alias', "SELECT CASE WHEN region_code = 'N' THEN 'North' ELSE 'Other' END AS region_code, COUNT(*) FROM crm.customers GROUP BY 1"],
      ['in WHERE with another output of that name', 'SELECT COUNT(*) AS region_code FROM crm.customers WHERE region_code IS NOT NULL'],
      ['in a cast under its own alias', 'SELECT region_code::text AS region_code FROM crm.customers'],
      ['bare under its own alias', 'SELECT region_code AS region_code FROM crm.customers ORDER BY region_code'],
      ['in an ORDER BY expression', 'SELECT COUNT(*) AS region_code FROM crm.customers ORDER BY LOWER(region_code)'],
      ['in the ORDER BY of a window', 'SELECT ROW_NUMBER() OVER (ORDER BY region_code) AS region_code FROM crm.customers'],
    ])('matches a column %s', (_label, statement) => {
      expect(names(matchBreakingSubjects([REGION], sql(statement)))).toEqual(['customers.region_code']);
    });

    it.each([
      ['the column of another table', 'SELECT r.region_code FROM crm.regions r'],
      ['only an output alias of that name', 'SELECT c.customer_id AS region_code FROM crm.customers c'],
      ['an alias of an aggregate', 'SELECT COUNT(*) AS region_code FROM crm.customers'],
      ['an alias in ORDER BY', 'SELECT COUNT(*) AS region_code FROM crm.customers ORDER BY region_code'],
      ['an alias in ORDER BY with a direction and a limit', 'SELECT status, COUNT(*) AS region_code FROM crm.customers GROUP BY status ORDER BY status, "region_code" DESC NULLS LAST LIMIT 5'],
      ['an alias in GROUP BY and ORDER BY', 'SELECT UPPER(status) AS region_code, COUNT(*) FROM crm.customers GROUP BY region_code HAVING COUNT(*) > 1 ORDER BY region_code'],
      ['an alias in ORDER BY inside a CTE', 'WITH t AS (SELECT COUNT(*) AS region_code FROM crm.customers ORDER BY region_code) SELECT 1 FROM t'],
      ['a string literal', "SELECT customer_id FROM crm.customers WHERE status = 'region_code'"],
      ['a comment', 'SELECT customer_id FROM crm.customers -- region_code is gone'],
    ])('does not match %s', (_label, statement) => {
      expect(matchBreakingSubjects([REGION], sql(statement))).toEqual([]);
    });

    it('an unqualified name that another dataset of the query also has is ambiguous and not matched', () => {
      // Both customers and regions have region_code
      const statement = 'SELECT region_code FROM crm.customers, crm.regions';
      expect(matchBreakingSubjects([REGION], sql(statement))).toEqual([]);
    });

    it('matches a mapped field and the column an error names on a dataset of the query', () => {
      expect(names(matchBreakingSubjects([REGION], { ...PG, objects: ['Customers.Region_Code'] }))).toEqual(['customers.region_code']);
      const error = 'column "region_code" does not exist';
      expect(names(matchBreakingSubjects([REGION], { ...PG, datasets: ['customers'], error }))).toEqual(['customers.region_code']);
      expect(matchBreakingSubjects([REGION], { ...PG, datasets: ['orders'], error })).toEqual([]);
    });

    it('a dataset alone does not need its broken column', () => {
      expect(matchBreakingSubjects([REGION], { ...PG, datasets: ['customers'] })).toEqual([]);
    });

    it('a statement the parser cannot read is matched by name on the datasets the query declares', () => {
      const statement = 'SELECT region_code FROM customers WHERE ((';
      expect(names(matchBreakingSubjects([REGION], sql(statement, { datasets: ['customers'] })))).toEqual(['customers.region_code']);
      expect(matchBreakingSubjects([REGION], sql(statement, { datasets: ['orders'] }))).toEqual([]);
    });

    it('a field broken by a changed column is matched in SQL through its column, not by its own name', () => {
      const field: BreakingSubject = { kind: 'field', name: 'customers.region', dataset: 'customers', field: 'region', findingCode: 'column_removed', cause: REGION.cause };
      expect(matchBreakingSubjects([field], sql('SELECT region FROM crm.customers'))).toEqual([]);
      expect(names(matchBreakingSubjects([field], { ...PG, objects: ['customers.region'] }))).toEqual(['customers.region']);
      expect(names(matchBreakingSubjects([REGION, field], sql('SELECT region_code FROM crm.customers')))).toEqual(['customers.region_code']);
    });
  });

  describe('metric and relationship', () => {
    const metrics = { ...PG, packMetrics: [{ name: 'Revenue per region', expression: 'SUM(orders.amount) / COUNT(DISTINCT customers.region_code)' }] };

    it('matches a metric the plan names, a mapped metric and one the statement applies', () => {
      expect(names(matchBreakingSubjects([METRIC], { ...PG, metrics: ['revenue per region'] }))).toEqual(['Revenue per region']);
      expect(names(matchBreakingSubjects([METRIC], { ...PG, objects: ['Revenue per region'] }))).toEqual(['Revenue per region']);
      const applied = sql('SELECT SUM(o.amount) / COUNT(DISTINCT c.region_code) AS v FROM sales.orders o JOIN crm.customers c ON o.customer_id = c.customer_id');
      expect(names(matchBreakingSubjects([METRIC], { ...applied, packMetrics: metrics.packMetrics }))).toEqual(['Revenue per region']);
    });

    it('does not match other words or another formula', () => {
      expect(matchBreakingSubjects([METRIC], { ...metrics, metrics: ['revenue'], statements: ['SELECT SUM(amount) FROM sales.orders'] })).toEqual([]);
    });

    it('a metric of a dataset needs that dataset when the question names datasets', () => {
      const onOrders = { ...METRIC, dataset: 'orders' };
      expect(matchBreakingSubjects([onOrders], { ...PG, metrics: ['Revenue per region'], datasets: ['customers'] })).toEqual([]);
      expect(matchBreakingSubjects([onOrders], { ...PG, metrics: ['Revenue per region'], datasets: ['orders'] })).toHaveLength(1);
      expect(matchBreakingSubjects([onOrders], { ...PG, metrics: ['Revenue per region'] })).toHaveLength(1);
    });

    it('matches a declared relationship by name', () => {
      expect(names(matchBreakingSubjects([RELATIONSHIP], { ...PG, relationships: ['Customers_To_Regions'] }))).toEqual(['customers_to_regions']);
      expect(matchBreakingSubjects([RELATIONSHIP], { ...PG, relationships: ['orders_to_customers'] })).toEqual([]);
    });
  });

  it('keeps the order of the subjects and matches nothing when there is none', () => {
    const need = sql('SELECT c.region_code, r.region_name FROM crm.customers c JOIN crm.regions r ON 1 = 1', { relationships: ['customers_to_regions'] });
    expect(names(matchBreakingSubjects([REGION, TABLE, RELATIONSHIP], need))).toEqual(['customers.region_code', 'regions', 'customers_to_regions']);
    expect(matchBreakingSubjects([], need)).toEqual([]);
  });

  it('mappedObjects takes only the concepts the plan maps itself', () => {
    expect(mappedObjects(null, null, 'q')).toEqual([]);
    expect(mappedObjects(undefined, { datasets: [] } as any, 'q')).toEqual([]);
  });
});

describe('sourceChangedText', () => {
  it('names the element, what happened and where to look', () => {
    expect(sourceChangedText([REGION])).toBe(
      'I cannot answer this now: region_code on customers changed in the source (the column was removed). An administrator can see it in the Ontology Doctor.',
    );
  });

  it('says one clause per cause, and names what a dependent element depends on', () => {
    expect(sourceChangedText([REGION, RELATIONSHIP])).toContain('region_code on customers changed in the source');
    expect(sourceChangedText([REGION, RELATIONSHIP])).not.toContain('customers_to_regions');
    expect(sourceChangedText([RELATIONSHIP])).toBe(
      'I cannot answer this now: the relationship customers_to_regions depends on region_code on customers, which changed in the source (the column was removed). An administrator can see it in the Ontology Doctor.',
    );
  });

  it.each([
    [
      'relationship_proof_failed',
      'relationship',
      'orders_to_customers',
      'I cannot answer this now: the relationship orders_to_customers cannot be used (its last check found no matching rows). An administrator can see it in the Ontology Doctor.',
    ],
    [
      'metric_dry_run_failed',
      'metric',
      'Revenue',
      'I cannot answer this now: the metric Revenue cannot be used (its formula did not run in its last check). An administrator can see it in the Ontology Doctor.',
    ],
  ] as const)('%s of the full examination does not say that the source changed', (findingCode, kind, name, text) => {
    const subject: BreakingSubject = { kind, name, findingCode, cause: { kind, name } };
    expect(sourceChangedText([subject])).toBe(text);
    const outcome = { checked: true, matched: [name], findingCodes: [findingCode], runId: 'run-1', ageHours: 1 };
    const [caveat] = sourceChangesCaveats(outcome);
    expect(caveat).toBe(`The Ontology Doctor reports a breaking problem on data this question needs, so it was not used: ${name} (${findingCode}).`);
  });

  it('describes three causes and counts the rest', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map((n) => column('orders', n));
    expect(sourceChangedText(many)).toContain('; and 2 more.');
  });
});

describe('SourceChangeGuard', () => {
  const NOW = Date.parse('2026-12-20T12:00:00.000Z');
  const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  const open = (checkedAt: string, subjects: BreakingSubject[] = [REGION]): OpenBreakingSubjects => ({ runId: 'run-1', checkedAt, subjects });
  const guard = (read: () => Promise<OpenBreakingSubjects | null>, maxAgeHours = 48) => {
    const spy = jest.fn(read);
    return { spy, guard: new SourceChangeGuard({ ontologyId: 'ont-1', maxAgeHours, read: spy, now: () => NOW }) };
  };
  const needsIt = sql('SELECT region_code FROM crm.customers');
  const needsNothing = sql('SELECT amount FROM sales.orders');

  it('refuses with the reason, the text and the elements, and records the outcome', async () => {
    const { guard: g } = guard(async () => open(hoursAgo(5)));
    expect(g.outcome()).toBeNull();
    const refusal = await g.check(needsIt);
    expect(refusal).toEqual({
      reason: 'source_changed',
      detail: sourceChangedText([REGION]),
      changedElements: [{ kind: 'column', name: 'customers.region_code', findingCode: 'column_removed' }],
    });
    expect(g.outcome()).toEqual({
      checked: true,
      matched: ['customers.region_code'],
      findingCodes: ['column_removed'],
      runId: 'run-1',
      ageHours: 5,
    });
    expect(g.changedElements()).toEqual(refusal!.changedElements);
  });

  it('reads the diagnosis once, however often it is asked, and records a pass', async () => {
    const { guard: g, spy } = guard(async () => open(hoursAgo(1)));
    expect(await Promise.all([g.check(needsNothing), g.check(needsNothing)])).toEqual([null, null]);
    await g.check(needsNothing);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('ont-1');
    expect(g.outcome()).toEqual({ checked: true, matched: [], findingCodes: [], runId: 'run-1', ageHours: 1 });
  });

  it('a check with record: false refuses but is not listed', async () => {
    const { guard: g } = guard(async () => open(hoursAgo(1)));
    expect(await g.check(needsIt, { record: false })).toMatchObject({ reason: 'source_changed' });
    expect(g.outcome()).toMatchObject({ checked: true, matched: [], findingCodes: [] });
    expect(g.changedElements()).toEqual([]);
  });

  it.each([
    ['no_diagnosis', async () => null, { runId: null, ageHours: null }],
    ['diagnosis_too_old', async () => open(hoursAgo(49)), { runId: 'run-1', ageHours: 49 }],
    [
      'diagnosis_unavailable',
      async (): Promise<OpenBreakingSubjects> => {
        throw new Error('database is down');
      },
      { runId: null, ageHours: null },
    ],
  ])('%s: checked false, nothing refused', async (reason, read, rest) => {
    const { guard: g, spy } = guard(read as () => Promise<OpenBreakingSubjects | null>);
    expect(await g.check(needsIt)).toBeNull();
    expect(await g.check(needsIt)).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(g.outcome()).toEqual({ checked: false, matched: [], findingCodes: [], reason, ...rest });
  });

  it('uses a diagnosis as old as the limit and not an older one', async () => {
    expect(await guard(async () => open(hoursAgo(2)), 2).guard.check(needsIt)).not.toBeNull();
    expect(await guard(async () => open(hoursAgo(2.01)), 2).guard.check(needsIt)).toBeNull();
  });

  describe('checkPlan', () => {
    const tree = (datasets: string[], relationship: string) => ({ datasets, bridgeDatasets: [], edges: [{ relationshipName: relationship }] });
    const step = (over: Record<string, unknown>) => ({ stepId: 1, datasets: ['orders', 'customers'], bridgeDatasets: [], ...over });
    const state = { databaseType: 'postgresql', contextPack: { datasets: SCHEMAS, metrics: [] }, plan: { metrics: [] }, userQuestion: 'q' } as any;
    const broken = (names_: string[]): BreakingSubject[] => names_.map((name) => ({ ...RELATIONSHIP, name }));
    const planOf = (s: unknown) => ({ steps: [s] }) as any;
    const check = (subjects: BreakingSubject[], s: unknown) => guard(async () => open(hoursAgo(1), subjects)).guard.checkPlan(state, planOf(s));

    it('refuses a broken dataset of a step and a broken relationship of its join tree', async () => {
      expect(await check([TABLE], step({ datasets: ['regions'] }))).toMatchObject({ reason: 'source_changed' });
      expect(await check([RELATIONSHIP], step({ tree: tree(['orders', 'customers', 'regions'], RELATIONSHIP.name) }))).not.toBeNull();
      expect(await check([RELATIONSHIP], step({ tree: tree(['orders', 'customers'], 'orders_to_customers') }))).toBeNull();
    });

    it('with several join trees refuses only when each of them needs a broken element', async () => {
      const alternatives = [tree(['orders', 'customers'], 'by_shipping'), tree(['orders', 'customers'], 'by_billing')];
      expect(await check(broken(['by_shipping']), step({ alternatives }))).toBeNull();
      expect(await check(broken(['by_billing']), step({ alternatives }))).toBeNull();
      const both = await check(broken(['by_shipping', 'by_billing']), step({ alternatives }));
      expect(both!.changedElements!.map((e) => e.name)).toEqual(['by_shipping', 'by_billing']);
    });

    it('a broken bridge dataset of one of two trees is no refusal', async () => {
      const alternatives = [tree(['orders', 'regions', 'customers'], 'a'), tree(['orders', 'customers'], 'b')];
      expect(await check([TABLE], step({ alternatives }))).toBeNull();
    });

    it('refuses a metric the plan names', async () => {
      const g = guard(async () => open(hoursAgo(1), [METRIC])).guard;
      expect(await g.checkPlan({ ...state, plan: { metrics: ['Revenue per region'] } }, planOf(step({})))).not.toBeNull();
    });
  });
});

describe('a dataset whose query reads several connections (#676)', () => {
  /** As the graph shows it: no source, the tables it reads; a statement names it by its own name, in DuckDB. */
  const ACROSS = { name: 'order_customers', source: '', sourceKind: 'query', sourceTables: ['shop.public.orders', 'crm.public.customers'], yaml: yamlOf('order_customers', ['order_id', 'customer_id', 'total']) };
  const DUCK = { databaseType: 'duckdb', schemas: [...SCHEMAS, ACROSS] };
  /** What the Doctor names when a table the query reads is gone: the dataset, with the table and its connection as the cause. */
  const BROKEN: BreakingSubject = {
    kind: 'dataset',
    name: 'order_customers',
    findingCode: 'query_table_removed',
    cause: { kind: 'table', name: 'crm:public.customers', dataset: 'order_customers' },
  };
  const FIELD = column('order_customers', 'total', { findingCode: 'query_table_removed' });
  const reads = 'SELECT c.customer_id, SUM(c.total) AS total FROM order_customers c GROUP BY c.customer_id';

  it('is needed by a statement that reads it, by its name in a plan, and by a mapped object', () => {
    expect(names(matchBreakingSubjects([BROKEN], { ...DUCK, statements: [reads] }))).toEqual(['order_customers']);
    expect(names(matchBreakingSubjects([BROKEN], { ...DUCK, datasets: ['order_customers'] }))).toEqual(['order_customers']);
    expect(names(matchBreakingSubjects([BROKEN], { ...DUCK, objects: ['order_customers'] }))).toEqual(['order_customers']);
    expect(names(matchBreakingSubjects([FIELD], { ...DUCK, statements: [reads] }))).toEqual(['order_customers.total']);
  });

  it('is not needed by a question about a table of one of its connections', () => {
    expect(matchBreakingSubjects([BROKEN, FIELD], { ...DUCK, databaseType: 'postgresql', statements: ['SELECT amount FROM sales.orders'], datasets: ['orders'] })).toEqual([]);
  });

  it('the guard refuses the question with `source_changed`, and names the dataset, never a query', async () => {
    const NOW = Date.parse('2026-12-20T12:00:00.000Z');
    const read = jest.fn(async (): Promise<OpenBreakingSubjects> => ({ runId: 'run-1', checkedAt: new Date(NOW - 3_600_000).toISOString(), subjects: [BROKEN] }));
    const guard = new SourceChangeGuard({ ontologyId: 'ont-1', maxAgeHours: 48, read, now: () => NOW });

    const refusal = await guard.check({ ...DUCK, statements: [reads], datasets: ['order_customers'] });

    expect(refusal).toMatchObject({ reason: 'source_changed', changedElements: [{ kind: 'dataset', name: 'order_customers', findingCode: 'query_table_removed' }] });
    expect(refusal!.detail).toContain('order_customers');
    expect(refusal!.detail).not.toMatch(/select/i);
    expect(guard.outcome()).toMatchObject({ checked: true, matched: ['order_customers'] });
    // And a question that does not need it passes
    expect(await guard.check({ ...DUCK, databaseType: 'postgresql', statements: ['SELECT amount FROM sales.orders'] })).toBeNull();
  });
});
