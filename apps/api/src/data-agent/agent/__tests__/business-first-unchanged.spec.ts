/**
 * BUSINESS-FIRST SAFETY NET (BF.0, #1227; epic #1226).
 *
 * What the Data Agent does today for an ontology that has a semantic model:
 * every prompt in full, the structured-output schema of every model call, the
 * order of the calls, the statements sent to the warehouse, the context pack,
 * `cannotAnswer`, the final text, the message metadata and the streamed
 * events. The snapshots were written by the code of `main` before any other
 * change of epic #1226.
 *
 * NO ISSUE OF EPIC #1226 MAY WRITE THESE SNAPSHOTS AGAIN. A failure here means
 * the epic changed what an ontology with a semantic model gets. Fix the code,
 * never the snapshot (see docs/TESTING.md, "Business-first safety net").
 *
 * Files: this one (questions answered or refused on one connection), and
 * `business-first-unchanged.sources.spec.ts` (two connections, a dataset from a
 * query), `.research.spec.ts` (Deep research), `.mcp.spec.ts` (`ask_question`) and
 * `.rich.spec.ts` (every optional prompt section, follow-ups, repair, revision,
 * a streamed call, the Anthropic form of the router and planner schemas).
 * The harness is `business-first-unchanged.fixture.ts`. Every case runs with the
 * default settings and with `dataAgent.guards.conceptCoverage.enabled` off.
 *
 * Compared over today's keys only, so that a key added later does not fail:
 * - message metadata: `METADATA_KEYS` of the fixture, by name;
 * - `metadata.diagnostics.context.settings.dataAgent` (a copy of the settings):
 *   `SETTING_PATHS` of the fixture, by name;
 * - `metadata.diagnostics.context.modelsByPhase`: `MODEL_PHASES` of the fixture;
 * - the context pack: `PACK_KEYS` of the fixture, by name, without `timings`.
 * Values of those keys are compared in full.
 *
 * Normalized: nothing is rewritten. The clock is fixed (dates, ids of the run
 * and durations are constants: `performance` and `hrtime` are faked), the build
 * commit (`KNECTA_GIT_SHA`) is unset, and `timings` is left out of the pack. In
 * `message_complete` the metadata that equals the stored one is printed once.
 */
import { run, shop, shopWithoutConcepts, silenceAndFix, type Case } from './business-first-unchanged.fixture';

silenceAndFix();

const SQL =
  'SELECT r.region_name, SUM(o.amount) AS revenue FROM public.orders o JOIN public.customers c ON o.customer_id = c.id JOIN public.regions r ON c.region_id = r.id GROUP BY r.region_name';
const SQL_2025 = SQL.replace(' GROUP BY', " WHERE o.order_date >= DATE '2025-01-01' AND o.order_date < DATE '2026-01-01' GROUP BY");

const SQL_PLATINUM = SQL.replace(' GROUP BY', " WHERE c.name = 'platinum' GROUP BY");

const concept = (phrase: string, kind: string, mappedTo: string | null) => ({ phrase, kind, mappedTo, derivedFrom: [] });

const shape = (datasets: string[], relationships: string[], measure: string[], groupBy: string[]) => ({
  relationshipsUsed: relationships,
  datasetsUsed: datasets,
  measureDatasets: measure,
  groupByColumns: groupBy,
  reconcileSql: null,
  chart: null,
  expectedColumns: ['region_name', 'revenue'],
});
const REGION_SHAPE = shape(['orders', 'customers', 'regions'], ['orders_customers', 'customers_regions'], ['orders'], ['region_name']);

function routed(route: string, requiredConcepts: unknown[], over: Record<string, unknown> = {}) {
  return {
    route,
    intent: 'Revenue by region',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: null,
    requiredConcepts,
    ...over,
  };
}

const simpleRoute = (requiredConcepts: unknown[], sql = SQL) =>
  routed('simple', requiredConcepts, {
    query: { sql, description: 'Revenue by region', assumptions: [], timeWindow: null, filters: [], ...REGION_SHAPE },
  });

const REVENUE_BY_REGION = [
  concept('revenue', 'measure', 'revenue'),
  concept('clients', 'entity', 'customers'),
  concept('region', 'attribute', 'regions.region_name'),
];

const PLAN = {
  complexity: 'analytical',
  intent: 'Revenue by region and its share',
  metrics: ['revenue'],
  dimensions: ['region_name'],
  timeWindow: null,
  filters: [],
  grain: 'per region',
  ambiguities: [],
  acceptanceChecks: ['Every region with orders appears once', 'The revenue of the regions adds up to the total revenue'],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  requiredConcepts: REVENUE_BY_REGION,
  steps: [
    { id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: REGION_SHAPE.datasetsUsed, expectedOutput: 'region_name, revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: ['regions'] },
    { id: 2, description: 'Total revenue', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: [] },
  ],
};
const QUERIES = {
  queries: [
    { stepId: 1, description: 'Revenue by region', fullSql: SQL, notes: '', ...REGION_SHAPE },
    { stepId: 2, description: 'Total revenue', fullSql: 'SELECT SUM(o.amount) AS revenue FROM public.orders o', notes: '', ...shape(['orders'], [], ['orders'], []), expectedColumns: ['revenue'] },
  ],
};

const unmatched = (question: string, phrase: string, kind: string): Case => ({
  world: shop,
  question,
  script: { structured: { route_question: [simpleRoute([concept('revenue', 'measure', 'revenue'), concept(phrase, kind, null)])] } },
});

const CASES: Array<[string, Case]> = [
  [
    '1. a question one query answers (simple)',
    { world: shop, question: 'What is the revenue of clients by region?', script: { structured: { route_question: [simpleRoute(REVENUE_BY_REGION)] } } },
  ],
  [
    '2. a question with several steps (analytical)',
    {
      world: shop,
      question: 'Compare the revenue of clients by region with the total revenue',
      script: { structured: { route_question: [routed('analytical', REVENUE_BY_REGION)], create_plan: [PLAN], generate_queries: [QUERIES] } },
    },
  ],
  [
    '3. a question that needs a choice (clarification)',
    {
      world: shop,
      question: 'What are the best clients by region?',
      script: {
        structured: {
          route_question: [
            routed('clarify', [concept('clients', 'entity', 'customers')], {
              ambiguities: ['best is not defined'],
              confidenceLevel: 'low',
              clarificationQuestions: [{ question: 'What makes a client the best?', assumption: 'The highest revenue' }],
            }),
          ],
        },
      },
    },
  ],
  ['4a. a measure that matches nothing (no_matching_data)', unmatched('What is the churn rate and revenue by region?', 'churn rate', 'measure')],
  ['4b. an entity that matches nothing (no_matching_data)', unmatched('What is the revenue by warehouse?', 'warehouse', 'entity')],
  ['5. a business concept with no mapping (no_data_yet)', unmatched('What is the revenue by supplier?', 'supplier', 'entity')],
  [
    '6. a mapped concept with an attribute that has no mapping',
    {
      world: shop,
      question: 'What is the revenue of clients by loyalty tier?',
      script: {
        structured: {
          route_question: [
            simpleRoute([concept('revenue', 'measure', 'revenue'), concept('clients', 'entity', 'customers'), concept('loyalty tier', 'attribute', null)]),
          ],
        },
      },
    },
  ],
  [
    '7a. a filter on a period that has no data',
    {
      world: shop,
      question: 'What is the revenue of clients by region in 2025?',
      script: { structured: { route_question: [simpleRoute(REVENUE_BY_REGION, SQL_2025)] } },
      // The orders end in June 2024: no rows, and the period check reads the dates the data covers
      warehouse: {
        rows: (_c, sql) => {
          if (sql.includes('GROUP BY')) return { columns: ['region_name', 'revenue'], rows: [] };
          if (sql.startsWith('SELECT MIN(')) return { columns: ['min', 'max'], rows: [['2023-01-01', '2024-06-30']] };
          return { columns: ['one'], rows: sql.includes("'2025-01-01'") ? [] : [[1]] };
        },
      },
    },
  ],
  [
    '7b. a filter on a value that has no data',
    {
      world: shop,
      question: 'What is the revenue by region for platinum clients?',
      script: {
        structured: {
          route_question: [simpleRoute([...REVENUE_BY_REGION, concept('platinum', 'filter_value', null)], SQL_PLATINUM)],
        },
      },
      warehouse: {
        rows: (_c, sql) =>
          sql.includes('platinum') ? { columns: ['region_name', 'revenue'], rows: [] } : { columns: ['one'], rows: [[1]] },
      },
    },
  ],
  [
    '8. what does a term mean (information)',
    {
      world: shop,
      question: 'What does supplier mean?',
      script: {
        structured: { route_question: [routed('information', [concept('supplier', 'entity', null)], { intent: 'Meaning of supplier' })] },
        text: () => 'A supplier is a company the shop buys goods from.',
      },
    },
  ],
  [
    '9. a greeting (conversational)',
    {
      world: shop,
      question: 'Hello, how are you?',
      script: { structured: { route_question: [routed('conversational', [], { intent: 'Greeting' })] }, text: () => 'Hello. Ask me about your data.' },
    },
  ],
  [
    '10. a request to change data (write_request)',
    {
      world: shop,
      question: 'Delete the orders of 2025',
      script: { structured: { route_question: [routed('write_request', [], { intent: 'Delete orders' })] } },
    },
  ],
  [
    '15a. an ontology with no business concepts, a question answered (no business block)',
    { world: shopWithoutConcepts, question: 'What is the revenue of clients by region?', script: { structured: { route_question: [simpleRoute(REVENUE_BY_REGION)] } } },
  ],
  [
    '15b. an ontology with no business concepts, several steps (no business block)',
    {
      world: shopWithoutConcepts,
      question: 'Compare the revenue of clients by region with the total revenue',
      script: { structured: { route_question: [routed('analytical', REVENUE_BY_REGION)], create_plan: [PLAN], generate_queries: [QUERIES] } },
    },
  ],
];

describe.each([
  ['default settings', true],
  ['concept coverage off', false],
])('business-first safety net: %s', (_label, coverage) => {
  it.each(CASES)('%s', async (_name, spec) => {
    expect(await run(spec, coverage)).toMatchSnapshot();
  });
});
