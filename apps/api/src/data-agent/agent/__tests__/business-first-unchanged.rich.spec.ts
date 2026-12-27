/**
 * Business-first safety net (BF.0, #1227): the paths the other files leave
 * empty. Every optional prompt section (value-index matches, stored values and
 * date ranges, a verified example, preferences, business terms, embedding
 * hits), follow-up turns with history, an SQL repair, a verifier revision, a
 * streamed structured call, and the schemas as Anthropic is sent them. What is
 * protected, what is compared and the rule that NO ISSUE OF EPIC #1226 MAY
 * WRITE THESE SNAPSHOTS AGAIN are in the header of
 * `business-first-unchanged.spec.ts`.
 */
import { ChatAnthropic } from '@langchain/anthropic';
import type { ZodTypeAny } from 'zod';
import { planOutputSchemaFor } from '../nodes/planner.node';
import { routerOutputSchemaFor } from '../nodes/router.node';
import { StubChatModel } from '../utils/__tests__/stub-chat-model';
import { run, shop, silenceAndFix, type Case, type World } from './business-first-unchanged.fixture';

silenceAndFix();

const SQL =
  'SELECT r.region_name, SUM(o.amount) AS revenue FROM public.orders o JOIN public.customers c ON o.customer_id = c.id JOIN public.regions r ON c.region_id = r.id GROUP BY r.region_name';
const TOTAL_SQL = 'SELECT SUM(o.amount) AS revenue FROM public.orders o';

const concept = (phrase: string, kind: string, mappedTo: string | null) => ({ phrase, kind, mappedTo, derivedFrom: [] });
const CONCEPTS = [
  concept('revenue', 'measure', 'revenue'),
  concept('clients', 'entity', 'customers'),
  concept('region', 'attribute', 'regions.region_name'),
];

const shape = (datasets: string[], relationships: string[], groupBy: string[], columns: string[]) => ({
  relationshipsUsed: relationships,
  datasetsUsed: datasets,
  measureDatasets: ['orders'],
  groupByColumns: groupBy,
  reconcileSql: null,
  chart: null,
  expectedColumns: columns,
});
const REGION = shape(['orders', 'customers', 'regions'], ['orders_customers', 'customers_regions'], ['region_name'], ['region_name', 'revenue']);
const TOTAL = shape(['orders'], [], [], ['revenue']);

const routed = (route: string, requiredConcepts: unknown[], over: Record<string, unknown> = {}) => ({
  route,
  intent: 'Revenue by region',
  ambiguities: [],
  confidenceLevel: 'high',
  clarificationQuestions: [],
  followUpOf: null,
  query: null,
  requiredConcepts,
  ...over,
});
const query = (sql: string) => ({ sql, description: 'Revenue by region', assumptions: [], timeWindow: null, filters: [], ...REGION });
const simple = (requiredConcepts: unknown[] = CONCEPTS, sql = SQL) => routed('simple', requiredConcepts, { query: query(sql) });

const PLAN = {
  complexity: 'analytical',
  intent: 'Revenue by region and its share',
  metrics: ['revenue'],
  dimensions: ['region_name'],
  timeWindow: null,
  filters: [],
  grain: 'per region',
  ambiguities: [],
  acceptanceChecks: ['The revenue of the regions adds up to the total revenue'],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  requiredConcepts: CONCEPTS,
  steps: [
    { id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: REGION.datasetsUsed, expectedOutput: 'region_name, revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: ['regions'] },
    { id: 2, description: 'Total revenue', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: [] },
  ],
};
const QUERIES = {
  queries: [
    { stepId: 1, description: 'Revenue by region', fullSql: SQL, notes: '', ...REGION },
    { stepId: 2, description: 'Total revenue', fullSql: TOTAL_SQL, notes: '', ...TOTAL },
  ],
};
const ANALYTICAL = { route_question: [routed('analytical', CONCEPTS)], create_plan: [PLAN], generate_queries: [QUERIES] };

/** A shop whose grounding has something for every optional section. */
const richShop = (): World =>
  shop({
    valueIndex: {
      matches: [{ phrase: 'north', dataset: 'regions', field: 'region_name', value: 'North', matchType: 'exact' }],
      lists: [{ dataset: 'regions', field: 'region_name', values: ['North', 'South'], distinctCount: 2 }],
      ranges: [{ dataset: 'orders', field: 'order_date', min: '2023-01-01', max: '2025-12-31', refreshedAt: '2026-01-14T06:00:00.000Z' }],
    },
    verified: [
      { id: 'vq-1', question: 'Revenue of each region', sql: SQL, notes: 'Amounts are gross.', score: 0.93, datasets: [] },
    ],
    vector: {
      Dataset: [{ name: 'regions', datasetName: null, score: 0.91 }],
      Field: [{ name: 'amount', datasetName: 'orders', score: 0.88 }],
      Metric: [{ name: 'revenue', datasetName: null, score: 0.95 }],
    },
    businessVector: { concepts: [{ name: 'Client', score: 0.9 }], relationships: [] },
  });

const PREFERENCES = [
  { id: 'p1', key: 'region_scope', value: 'Report regions by name, never by id.', ontologyId: null },
];

const QUESTION = 'What is the revenue of clients by region, north included?';

const PACK_EXTRAS = ['fieldValues', 'timeRanges'];
const richSimple: Case = { world: richShop, packKeys: PACK_EXTRAS, question: QUESTION, preferences: PREFERENCES, script: { structured: { route_question: [simple()] } } };
const richAnalytical: Case = {
  world: richShop,
  packKeys: PACK_EXTRAS,
  question: 'Compare the revenue of clients by region, north included, with the total revenue',
  preferences: PREFERENCES,
  script: { structured: ANALYTICAL },
};

/** The chat so far: one answered turn, stored as the first run stores it. */
async function earlierTurn(coverage: boolean): Promise<unknown[]> {
  const first: Case = { world: shop, question: 'What is the revenue of clients by region?', script: { structured: { route_question: [simple()] } } };
  const answer = (await run(first, coverage)).answers[0];
  return [
    { id: 'msg-u0', chatId: 'chat-1', role: 'user', content: first.question, status: 'complete', metadata: null, createdAt: new Date('2026-01-15T11:59:00Z') },
    { id: 'msg-a0', chatId: 'chat-1', role: 'assistant', content: answer.content, status: answer.status, metadata: answer.metadata, createdAt: new Date('2026-01-15T11:59:05Z') },
  ];
}

const FOLLOW_UP_SQL = SQL.replace(' GROUP BY', " WHERE r.region_name = 'North' GROUP BY");

/** The warehouse refuses every statement with the misspelled column; the repaired one runs. */
const misspelled = (sql: string) => (sql.includes('amont') ? 'column o.amont does not exist' : null);

const repairSimple = (): Case => ({
  world: shop,
  question: 'What is the revenue of clients by region?',
  script: { structured: { route_question: [simple(CONCEPTS, SQL.replace('o.amount', 'o.amont'))], repair_query: [query(SQL)] } },
  warehouse: { fail: misspelled },
});

const repairAnalytical = (): Case => ({
  world: shop,
  question: 'Compare the revenue of clients by region with the total revenue',
  script: {
    structured: {
      ...ANALYTICAL,
      generate_queries: [{ queries: [QUERIES.queries[0], { ...QUERIES.queries[1], fullSql: TOTAL_SQL.replace('o.amount', 'o.amont') }] }],
    },
    text: (system) => (system.startsWith('You are a SQL repair expert') ? TOTAL_SQL : 'Summary of the result.'),
  },
  warehouse: { fail: misspelled },
});

const revision = (): Case => ({
  world: shop,
  question: 'Compare the revenue of clients by region with the total revenue',
  script: { structured: ANALYTICAL, checks: ['failed', 'passed'] },
});

/** The router's and the explainer's models really stream (the stub of the tracer's specs). */
const streamed = (): Case => ({
  world: shop,
  question: 'What is the revenue of clients by region?',
  script: {},
  models: (models, calls) => {
    const stub = new StubChatModel({ replies: { route_question: simple() } });
    const structured = stub.withStructuredOutput.bind(stub) as (schema: any, options: any) => any;
    models.router = {
      withStructuredOutput: (schema: ZodTypeAny, options: { name: string }) => {
        const runnable = structured(schema, options);
        return {
          invoke: async (messages: any, config: any) => {
            calls.push({ phase: 'router', method: 'streamed_structured', name: options.name, messages: messages.map((m: any) => ({ role: m._getType(), content: m.content })) });
            const result = await runnable.invoke(messages, config);
            return { parsed: result.parsed, raw: result.raw };
          },
        };
      },
    };
  },
});

const COVERAGE: Array<[string, boolean]> = [
  ['default settings', true],
  ['concept coverage off', false],
];

describe.each(COVERAGE)('business-first safety net, rich: %s', (_label, coverage) => {
  it('every optional prompt section, one query (simple)', async () => {
    expect(await run(richSimple, coverage)).toMatchSnapshot();
  });

  it('every optional prompt section, several steps (analytical)', async () => {
    expect(await run(richAnalytical, coverage)).toMatchSnapshot();
  });

  it('a follow-up turn with history, answered', async () => {
    const spec: Case = {
      world: shop,
      question: 'And only for the North region?',
      history: await earlierTurn(coverage),
      script: { structured: { route_question: [routed('simple', CONCEPTS.slice(0, 2), { followUpOf: 'previous', query: query(FOLLOW_UP_SQL) })] } },
    };
    expect(await run(spec, coverage)).toMatchSnapshot();
  });

  it('a follow-up turn with history, refused', async () => {
    const spec: Case = {
      world: shop,
      question: 'And by supplier?',
      history: await earlierTurn(coverage),
      script: { structured: { route_question: [simple([concept('supplier', 'entity', null)])] } },
    };
    expect(await run(spec, coverage)).toMatchSnapshot();
  });

  it('an SQL repair of a one-query answer', async () => {
    expect(await run(repairSimple(), coverage)).toMatchSnapshot();
  });

  it('an SQL repair of one step', async () => {
    expect(await run(repairAnalytical(), coverage)).toMatchSnapshot();
  });

  it('a verifier revision', async () => {
    expect(await run(revision(), coverage)).toMatchSnapshot();
  });

  it('a streamed structured call', async () => {
    expect(await run(streamed(), coverage)).toMatchSnapshot();
  });
});

describe('business-first safety net, rich: schemas as Anthropic is sent them', () => {
  const guards = [true, false].map((conceptCoverage) => ({ conceptCoverage, requirementsCheck: false, information: true }));
  const cases = guards.flatMap((g): Array<[string, ZodTypeAny]> => [
    [`route_question, concept coverage ${g.conceptCoverage}`, routerOutputSchemaFor(g)],
    [`create_plan, concept coverage ${g.conceptCoverage}`, planOutputSchemaFor(g)],
  ]);

  it.each(cases)('%s', async (name, schema) => {
    // The request of the real client, caught before it leaves
    let body: any;
    const model = new ChatAnthropic({
      apiKey: 'not-a-key',
      model: 'claude-sonnet-4-5',
      maxRetries: 0,
      clientOptions: {
        fetch: (async (_url: unknown, init: { body: string }) => {
          body = JSON.parse(init.body);
          throw new Error('not sent');
        }) as any,
      },
    });
    const runnable = model.withStructuredOutput(schema as any, { name: name.split(',')[0], includeRaw: true });
    await expect(runnable.invoke('question')).rejects.toThrow();
    expect({ tools: body.tools, tool_choice: body.tool_choice }).toMatchSnapshot();
  });
});
