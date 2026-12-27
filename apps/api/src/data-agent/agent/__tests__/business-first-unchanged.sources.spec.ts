/**
 * Business-first safety net (BF.0, #1227): two connections, split and combined,
 * and a dataset from a query. What is protected, what is compared and the rule
 * that NO ISSUE OF EPIC #1226 MAY WRITE THESE SNAPSHOTS AGAIN are in the header
 * of `business-first-unchanged.spec.ts`.
 *
 * The combine step really runs in DuckDB over the rows of the fake warehouses.
 */
import { run, queryShop, twoConnections, silenceAndFix, type Case } from './business-first-unchanged.fixture';

silenceAndFix();

const concept = (phrase: string, kind: string, mappedTo: string | null) => ({ phrase, kind, mappedTo, derivedFrom: [] });

const part = (stepId: number, fullSql: string, datasetsUsed: string[], over: Record<string, unknown> = {}) => ({
  stepId,
  description: `Step ${stepId}`,
  fullSql,
  expectedColumns: [],
  notes: '',
  chart: null,
  relationshipsUsed: [],
  datasetsUsed,
  measureDatasets: [],
  groupByColumns: [],
  reconcileSql: null,
  ...over,
});

const ACROSS_CONCEPTS = [concept('total amount', 'measure', 'ops_orders.amount'), concept('customer name', 'attribute', 'customers.name')];

const ACROSS_PLAN = {
  complexity: 'analytical',
  intent: 'Totals',
  metrics: ['total'],
  dimensions: [],
  timeWindow: null,
  filters: [],
  grain: 'per customer',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  requiredConcepts: ACROSS_CONCEPTS,
  steps: [
    {
      id: 1,
      description: 'Amount of the ops orders by customer name',
      strategy: 'sql',
      dependsOn: [],
      datasets: ['ops_orders', 'customers'],
      expectedOutput: 'customer, total',
      chartType: null,
      measureDatasets: ['ops_orders'],
      groupByDatasets: ['customers'],
    },
  ],
};

const twoConnectionsCase: Case = {
  world: twoConnections,
  question: 'Total amount of the ops orders of each customer name',
  script: {
    structured: {
      route_question: [
        { route: 'analytical', intent: 'Totals', ambiguities: [], confidenceLevel: 'high', clarificationQuestions: [], followUpOf: null, query: null, requiredConcepts: ACROSS_CONCEPTS },
      ],
      create_plan: [ACROSS_PLAN],
      // The plan is split by connection: steps 2 and 3, joined in DuckDB by step 1
      generate_queries: [
        {
          queries: [
            part(2, 'SELECT o.customer_id AS link_1_k1, SUM(o.amount) AS amount, COUNT(*) AS orders FROM ops.public.orders o GROUP BY o.customer_id', ['ops_orders'], { measureDatasets: ['ops_orders'] }),
            part(3, 'SELECT c.id AS link_1_k1, c.name FROM erp.public.customers c', ['customers']),
          ],
        },
      ],
    },
    text: (system) =>
      system.startsWith('You combine the results')
        ? '```sql\nSELECT c.name AS customer, SUM(o.amount) AS total FROM step_2 o JOIN step_3 c ON o.link_1 = c.link_1 GROUP BY c.name ORDER BY total DESC\n```'
        : 'Ana has the highest total.',
  },
  warehouse: {
    rows: (connectionId) =>
      connectionId === 'conn-ops'
        ? { columns: ['link_1_k1', 'amount', 'orders'], rows: [[1, '150.50', '2'], [2, '80.00', '1'], [9, '7.00', '1']] }
        : { columns: ['link_1_k1', 'name'], rows: [['1', 'Ana'], ['2', 'Berta'], ['3', 'Carla']] },
  },
};

const QUERY_SQL =
  'SELECT b.state, SUM(o.amount) AS revenue FROM public.orders o JOIN big_customers b ON o.customer_id = b.id GROUP BY b.state';
const QUERY_CONCEPTS = [concept('revenue', 'measure', 'revenue'), concept('state', 'attribute', 'big_customers.state')];

const queryDatasetCase: Case = {
  world: queryShop,
  question: 'What is the revenue by state of the customers?',
  script: {
    structured: {
      route_question: [
        {
          route: 'simple',
          intent: 'Revenue by state',
          ambiguities: [],
          confidenceLevel: 'high',
          clarificationQuestions: [],
          followUpOf: null,
          requiredConcepts: QUERY_CONCEPTS,
          query: {
            sql: QUERY_SQL,
            description: 'Revenue by state',
            assumptions: [],
            timeWindow: null,
            filters: [],
            relationshipsUsed: ['orders_big_customers'],
            datasetsUsed: ['orders', 'big_customers'],
            measureDatasets: ['orders'],
            groupByColumns: ['state'],
            reconcileSql: null,
            chart: null,
            expectedColumns: ['state', 'revenue'],
          },
        },
      ],
    },
    text: () => 'Texas leads revenue.',
  },
  warehouse: { rows: () => ({ columns: ['state', 'revenue'], rows: [['TX', 100], ['CA', 80]] }) },
};

const CASES: Array<[string, Case]> = [
  ['11. two connections: split and combine', twoConnectionsCase],
  ['12. a dataset from a query: the completed statement', queryDatasetCase],
];

describe.each([
  ['default settings', true],
  ['concept coverage off', false],
])('business-first safety net, sources: %s', (_label, coverage) => {
  it.each(CASES)('%s', async (_name, spec) => {
    expect(await run(spec, coverage)).toMatchSnapshot();
  });
});
