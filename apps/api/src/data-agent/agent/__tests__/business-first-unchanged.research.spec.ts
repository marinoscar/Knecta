/**
 * Business-first safety net (BF.0, #1227): Deep research with one part of the
 * question that has no data. What is protected, what is compared and the rule
 * that NO ISSUE OF EPIC #1226 MAY WRITE THESE SNAPSHOTS AGAIN are in the header
 * of `business-first-unchanged.spec.ts`.
 *
 * Both investigation modes of `dataAgent.research.investigation.mode`: `tools`
 * (the default) and `pipeline`. One sub-question runs and the other is not run,
 * so the order of the calls does not depend on timing.
 */
import { run, shop, silenceAndFix, type Case } from './business-first-unchanged.fixture';

silenceAndFix();

const SQL =
  'SELECT r.region_name, SUM(o.amount) AS revenue FROM public.orders o JOIN public.customers c ON o.customer_id = c.id JOIN public.regions r ON c.region_id = r.id GROUP BY r.region_name';
const DATASETS = ['orders', 'customers', 'regions'];
const RELATIONSHIPS = ['orders_customers', 'customers_regions'];

const BRIEF = {
  interpretation: 'Revenue of the clients by region and what suppliers cost',
  concepts: [
    { name: 'Client', role: 'entity' },
    { name: 'Supplier', role: 'entity' },
  ],
  population: null,
  timeScope: null,
  periodWords: null,
  subQuestions: [
    { id: 'sq1', text: 'Revenue of the clients by region', purpose: 'the revenue side', dependsOn: [], concepts: ['Client'] },
    { id: 'sq2', text: 'Purchases by supplier', purpose: 'the cost side', dependsOn: [], concepts: ['Supplier'] },
  ],
  noData: [],
  assumptions: [],
  alternatives: [],
};

const PLAN = {
  complexity: 'simple',
  intent: 'Revenue by region',
  metrics: ['revenue'],
  dimensions: ['region_name'],
  timeWindow: null,
  filters: [],
  grain: 'per region',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  requiredConcepts: [],
  steps: [
    { id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: DATASETS, expectedOutput: 'region_name, revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: ['regions'] },
  ],
};

const QUERIES = {
  queries: [
    {
      stepId: 1,
      description: 'Revenue by region',
      fullSql: SQL,
      notes: '',
      relationshipsUsed: RELATIONSHIPS,
      datasetsUsed: DATASETS,
      measureDatasets: ['orders'],
      groupByColumns: ['region_name'],
      reconcileSql: null,
      chart: null,
      expectedColumns: ['region_name', 'revenue'],
    },
  ],
};

/** The router of a pipeline sub-question: one query answers it. */
const ROUTE = {
  route: 'simple',
  intent: 'Revenue by region',
  ambiguities: [],
  confidenceLevel: 'high',
  clarificationQuestions: [],
  followUpOf: null,
  requiredConcepts: [],
  query: {
    sql: SQL,
    description: 'Revenue by region',
    assumptions: [],
    timeWindow: null,
    filters: [],
    relationshipsUsed: RELATIONSHIPS,
    datasetsUsed: DATASETS,
    measureDatasets: ['orders'],
    groupByColumns: ['region_name'],
    reconcileSql: null,
    chart: null,
    expectedColumns: ['region_name', 'revenue'],
  },
};

const research = (investigation: 'tools' | 'pipeline'): Case => ({
  world: shop,
  mode: 'deep_research',
  ...(investigation === 'pipeline' ? { dataAgent: { research: { investigation: { mode: 'pipeline' } } } } : {}),
  question: 'How does the revenue of clients by region compare with purchases by supplier?',
  script: {
    structured: {
      write_research_brief: [BRIEF],
      route_question: [ROUTE],
      create_plan: [PLAN],
      generate_queries: [QUERIES],
      research_reflect: [{ decision: 'continue', reason: 'Nothing to add', add: [], drop: [] }],
    },
    tools: [
      { name: 'retrieve', args: { query: 'revenue of clients by region' } },
      { name: 'submit', args: { sql: SQL, measures: ['revenue'], assumptions: [] } },
    ],
    text: () => 'Revenue is highest in the North. Purchases by supplier cannot be answered.',
  },
});

describe.each([
  ['default settings', true],
  ['concept coverage off', false],
])('business-first safety net, Deep research: %s', (_label, coverage) => {
  it.each(['tools', 'pipeline'] as const)('13. one part without data: a partial report (investigation %s)', async (investigation) => {
    expect(await run(research(investigation), coverage)).toMatchSnapshot();
  });
});
