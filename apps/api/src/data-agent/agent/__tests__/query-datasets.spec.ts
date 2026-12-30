/**
 * #674 — the Data Agent over a query dataset (docs/research/datasets-from-a-query.md,
 * section 14.2): what the model is shown, how its SQL is resolved and checked,
 * and what is sent to the warehouse. No model call and no database.
 */
import { buildRouterPrompt } from '../prompts/router.prompt';
import { buildPlannerPrompt } from '../prompts/planner.prompt';
import { buildSqlBuilderPrompt } from '../prompts/sql-builder.prompt';
import { buildConversationalPrompt } from '../prompts/explainer.prompt';
import { datasetOfTable, tableRef, type DatasetTableRef } from '../../../common/sql/sql-analysis';
import { checkAllQueryJoins } from '../utils/join-check';
import { findInlinedQueryTables } from '../utils/simple-query-check';
import { datasetSourceLine, datasetQueryRefusal, queryDatasetFields } from '../utils/dataset-queries';
import { runValidatedQuery } from '../utils/validated-query';
import { DATASET_QUERY_REFUSED, isSourceRefusal } from '../utils/source-routing';
import { ExecutedQueryRecorder } from '../executed-queries/recorder';
import { QueryDatasets } from '../../../semantic-models/sources/dataset-statement';
import { setDatasetQuery } from '../../../semantic-models/sources/dataset-source';
import { withQueryDatasets } from '../../../semantic-models/sources/dataset-statement-discovery';
import { decideQuerySource } from '../../../ontologies/verified-queries/verified-query-source';
import type { GroundedStep, JoinPlanArtifact, PlanArtifact, QuerySpec } from '../types';

const SECRET_QUERY = 'SELECT c.id, c.name, c.region_id FROM sales.customers_raw c WHERE c.lifetime_value > 100';
const SOURCES = [{ key: 'main', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql', connectionName: 'Shop' }];
const MODEL = {
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        { name: 'big_customers', source: SECRET_QUERY, primary_key: ['id'], fields: [{ name: 'id' }, { name: 'name' }, { name: 'region_id' }] },
        { name: 'orders', source: 'shop.public.orders', fields: [{ name: 'customer_id' }, { name: 'amount' }] },
      ],
    },
  ],
};

// As grounding hands them on: a query dataset has no source, a kind and the tables it reads
const BIG = {
  name: 'big_customers',
  description: 'Customers worth more than 100',
  source: '',
  yaml: 'name: big_customers\nfields:\n  - name: id\n  - name: name\n',
  sourceKind: 'query' as const,
  sourceTables: ['shop.sales.customers_raw'],
};
const ORDERS = { name: 'orders', description: 'Orders', source: 'shop.public.orders', yaml: 'name: orders\nsource: shop.public.orders\nfields:\n  - name: customer_id\n' };

const EDGE = { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'big_customers', fromColumns: ['customer_id'], toColumns: ['id'] };
const step: GroundedStep = {
  stepId: 1,
  strategy: 'sql',
  datasets: ['orders', 'big_customers'],
  bridgeDatasets: [],
  status: 'ok',
  tree: { datasets: ['orders', 'big_customers'], bridgeDatasets: [], edges: [EDGE] },
  alternatives: [],
  droppedDatasets: [],
  warnings: [],
} as GroundedStep;
const joinPlan: JoinPlanArtifact = { version: 2, relevantDatasets: [ORDERS, BIG], joinPaths: [], notes: '', steps: [step] };
const spec = (fullSql: string): QuerySpec =>
  ({
    stepId: 1,
    description: 'Step 1',
    fullSql,
    expectedColumns: [],
    notes: '',
    relationshipsUsed: ['orders_customer'],
    datasetsUsed: ['orders', 'big_customers'],
    measureDatasets: ['orders'],
    groupByColumns: [],
  }) as QuerySpec;
const joins = (sql: string) => checkAllQueryJoins([spec(sql)], joinPlan, { dialect: 'postgresql' });

const GOOD = 'SELECT b.name, SUM(o.amount) AS total FROM public.orders o JOIN big_customers b ON o.customer_id = b.id GROUP BY b.name';

describe('prompts over a query dataset', () => {
  const plan = { complexity: 'simple', intent: 'x', metrics: [], dimensions: [], filters: [], ambiguities: [], steps: [{ id: 1, description: 's', strategy: 'sql', dependsOn: [], datasets: ['orders', 'big_customers'], expectedOutput: 'x' }] } as unknown as PlanArtifact;
  const prompts = () => [
    buildRouterPrompt({
      databaseType: 'postgresql',
      clarificationRound: 0,
      datasets: [ORDERS, BIG],
      otherDatasetNames: [],
      relationships: [],
      semanticContext: null,
      userPreferences: [],
      previousTurn: null,
      conversationContext: '',
    }),
    buildPlannerPrompt('', ['orders', 'big_customers'], [ORDERS, BIG]),
    buildSqlBuilderPrompt(plan, joinPlan, 'postgresql', null),
    buildConversationalPrompt('what is there?', plan, '', [ORDERS, BIG]),
  ];

  it('name the dataset as a relation and never show a Source line or the query', () => {
    for (const prompt of prompts()) {
      expect(prompt).toContain('big_customers');
      expect(prompt).not.toContain('customers_raw');
      expect(prompt).not.toContain('lifetime_value');
      expect(prompt).not.toMatch(/big_customers\nSource:/);
    }
    for (const prompt of prompts().slice(0, 3)) {
      expect(prompt).toContain('Relation: `big_customers` (read it by exactly this name after FROM or JOIN, with no schema in front; never declare a CTE with this name)');
      expect(prompt).toContain('Source: `shop.public.orders`');
    }
  });

  it('a table dataset keeps its Source line byte for byte, and carries no new field', () => {
    expect(datasetSourceLine(ORDERS)).toBe('Source: `shop.public.orders`');
    expect(queryDatasetFields(ORDERS as { sourceKind?: 'query' })).toEqual({});
    expect(queryDatasetFields(BIG)).toEqual({ sourceKind: 'query', sourceTables: ['shop.sales.customers_raw'] });
    expect(datasetSourceLine({ ...BIG, name: 'Big Customers' })).toContain('Relation: `"Big Customers"`');
  });
});

describe('resolving a relation name', () => {
  const refs: DatasetTableRef[] = [tableRef(BIG), tableRef(ORDERS), { name: 'customers', source: 'shop.public.big_customers' }];

  it('a name with no schema that is a query dataset is that dataset first', () => {
    expect(datasetOfTable({ name: 'big_customers', schema: null }, refs)).toBe('big_customers');
    expect(datasetOfTable({ name: 'BIG_CUSTOMERS', schema: null }, refs)).toBe('big_customers');
  });

  it('a name with a schema never is', () => {
    expect(datasetOfTable({ name: 'big_customers', schema: 'public' }, refs)).toBe('customers');
    expect(datasetOfTable({ name: 'big_customers', schema: 'crm' }, refs)).toBeNull();
  });

  it('a record written before #674, whose source is the query, resolves the same way and matches no table', () => {
    const old: DatasetTableRef[] = [{ name: 'big_customers', source: SECRET_QUERY }, tableRef(ORDERS)];
    expect(datasetOfTable({ name: 'big_customers', schema: null }, old)).toBe('big_customers');
    expect(datasetOfTable({ name: 'customers_raw', schema: 'crm' }, old)).toBeNull();
  });
});

describe('the join check', () => {
  it('takes a query dataset as one relation: a declared join to a table passes', () => {
    expect(joins(GOOD)).toEqual([]);
  });

  it('refuses a join to the dataset that is not the declared relationship', () => {
    const out = joins('SELECT 1 FROM public.orders o JOIN big_customers b ON o.amount = b.id');
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('big_customers');
  });

  it('refuses SQL that reads the table behind the dataset in place of the dataset', () => {
    const out = joins('SELECT c.name FROM public.orders o JOIN sales.customers_raw c ON o.customer_id = c.id');
    expect(out.join('\n')).toContain('reads the table sales.customers_raw, which is not a dataset');
    expect(out.join('\n')).toContain('big_customers');
    expect(findInlinedQueryTables('SELECT * FROM sales.customers_raw', [ORDERS, BIG])).toHaveLength(1);
    expect(findInlinedQueryTables('SELECT * FROM shop.sales.customers_raw', [ORDERS, BIG])).toHaveLength(1);
    expect(findInlinedQueryTables(GOOD, [ORDERS, BIG])).toEqual([]);
  });

  it('a table that is a dataset of its own is not an inlined table', () => {
    const raw = { name: 'customers_raw', description: '', source: 'shop.sales.customers_raw', yaml: '' };
    expect(findInlinedQueryTables('SELECT * FROM sales.customers_raw', [ORDERS, BIG, raw])).toEqual([]);
  });
});

describe('the warehouse boundary', () => {
  const discovery = () => ({
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: { elapsedMs: 1 } }),
    executeQuery: jest.fn().mockResolvedValue({ data: { columns: ['name', 'total'], rows: [['a', 1]], rowCount: 1, truncated: false }, timings: { elapsedMs: 2 } }),
  });
  const run = (inner: ReturnType<typeof discovery>, model: unknown, sql: string, repair: jest.Mock = jest.fn().mockResolvedValue(null), onExecuted?: (r: any) => void) =>
    runValidatedQuery({
      discoveryService: withQueryDatasets(inner, new QueryDatasets(model, SOURCES)) as any,
      connectionId: 'c1',
      databaseName: 'shop',
      sql,
      repair,
      onExecuted,
    });

  it('sends the statement with the checked query in front; everything else keeps the statement as written', async () => {
    const inner = discovery();
    const recorder = new ExecutedQueryRecorder('postgresql');
    const out = await run(inner, MODEL, GOOD, undefined, recorder.hook({ kind: 'answer', origin: 'model', stepId: 1 }));
    const sent = `WITH big_customers AS (\n${SECRET_QUERY}\n)\n${GOOD}`;
    expect(inner.validateQuery).toHaveBeenCalledWith('c1', sent, 'shop');
    expect(inner.executeQuery).toHaveBeenCalledWith('c1', sent, expect.any(Number), 'shop');
    expect(out).toMatchObject({ ok: true, sql: GOOD, queryDatasets: ['big_customers'] });
    const [recorded] = recorder.list();
    expect(recorded).toMatchObject({ sql: GOOD, queryDatasets: ['big_customers'] });
    expect(JSON.stringify([out, recorded])).not.toContain('customers_raw');
  });

  it('a stored query that writes: cannot answer with a recorded reason, zero warehouse statements, no repair', async () => {
    const inner = discovery();
    const repair = jest.fn();
    const bad = JSON.parse(JSON.stringify(MODEL));
    bad.semantic_model[0].datasets[0].source = 'SELECT id FROM sales.customers_raw; DELETE FROM sales.customers_raw';
    const out = await run(inner, bad, GOOD, repair);
    expect(inner.validateQuery).not.toHaveBeenCalled();
    expect(inner.executeQuery).not.toHaveBeenCalled();
    expect(repair).not.toHaveBeenCalled();
    expect(out.ok).toBe(false);
    const refusal = out.ok ? null : out.notRouted;
    expect(refusal).toMatchObject({ reason: DATASET_QUERY_REFUSED, missingDatasets: ['big_customers'] });
    expect(isSourceRefusal(refusal)).toBe(true);
    expect(refusal?.detail).toContain('no query was sent');
    expect(JSON.stringify(out)).not.toContain('DELETE');
  });

  it('model SQL that redefines the dataset is a failed dry run: one repair, which never holds the query', async () => {
    const inner = discovery();
    const repair = jest.fn().mockResolvedValue(GOOD);
    const out = await run(inner, MODEL, `WITH big_customers AS (SELECT 1 AS id, 'x' AS name) ${GOOD}`, repair);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair.mock.calls[0][1]).toContain('declares a CTE named "big_customers"');
    expect(JSON.stringify(repair.mock.calls)).not.toContain('customers_raw');
    expect(out).toMatchObject({ ok: true, sql: GOOD, repaired: true });
    expect(inner.executeQuery).toHaveBeenCalledTimes(1);
  });

  it('model SQL that still redefines it after the repair runs nothing', async () => {
    const inner = discovery();
    const redefined = `WITH big_customers AS (SELECT 1 AS id) SELECT * FROM big_customers`;
    const out = await run(inner, MODEL, redefined, jest.fn().mockResolvedValue(`${redefined} LIMIT 1`));
    expect(out.ok).toBe(false);
    expect(inner.validateQuery).not.toHaveBeenCalled();
    expect(inner.executeQuery).not.toHaveBeenCalled();
  });

  it('the refusal names the dataset and codes only', () => {
    const refusal = datasetQueryRefusal({ message: 'The query of the dataset "big_customers" no longer passes the read-only rules (writes_data), so nothing was run.', code: 'QUERY_NOT_READ_ONLY', datasets: ['big_customers'] });
    expect(refusal.reason).toBe('dataset_query_refused');
    expect(refusal.detail).toContain('writes_data');
  });
});

describe('across connections (#649)', () => {
  const two = [...SOURCES, { key: 'crm', connectionId: 'c2', databaseName: 'crm', dbType: 'postgresql', connectionName: 'CRM' }];
  const model = JSON.parse(JSON.stringify(MODEL));
  model.semantic_model[0].datasets.push({ name: 'accounts', source: 'crm.public.accounts', fields: [] });
  // With several sources a query dataset states the one it reads
  setDatasetQuery(model.semantic_model[0].datasets[0], SECRET_QUERY, ['main']);

  it('a statement over a query dataset runs on the connection of that dataset', () => {
    expect(decideQuerySource(model, two, 'SELECT * FROM big_customers')).toMatchObject({ status: 'source', source: { key: 'main' } });
    expect(decideQuerySource(model, two, GOOD)).toMatchObject({ status: 'source', source: { key: 'main' } });
  });

  it('a query dataset joined in SQL to a table of another connection is across connections', () => {
    expect(decideQuerySource(model, two, 'SELECT * FROM big_customers b JOIN public.accounts a ON a.id = b.id').status).toBe('cross_source');
  });

  it('a query dataset is not run on another connection than its own', () => {
    const inner = { validateQuery: jest.fn(), executeQuery: jest.fn() };
    const wrapped = withQueryDatasets(inner, new QueryDatasets(model, two));
    return expect(wrapped.executeQuery('c2', 'SELECT * FROM big_customers', 1, 'crm')).rejects.toMatchObject({ code: 'QUERY_DATASET_OTHER_CONNECTION' });
  });
});
