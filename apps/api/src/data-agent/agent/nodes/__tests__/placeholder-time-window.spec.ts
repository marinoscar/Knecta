/**
 * #952 — a placeholder a model writes for "no time window" ("null", ",") never
 * enters a plan: the router's query (first reply and repair) and the Planner.
 */
import { buildEvidence } from '../../evidence/build-evidence';
import { buildTurnSummary } from '../../conversation/turn-summary';
import type { DataAgentStateType } from '../../state';
import type { PlanArtifact, RouterQuery } from '../../types';
import { createPlannerNode } from '../planner.node';
import { createRouterNode, normalizeRouterQuery, planFromRouterQuery } from '../router.node';

const PLACEHOLDERS = ['null', 'NULL', ',', '/', 'None', 'n/a', '', "'null'"];
const PERIODS = ['2025', 'Q3 2025', 'last quarter'];

const query = (timeWindow: string | null): RouterQuery => ({
  sql: 'SELECT COUNT(*) AS "orders" FROM shop.orders',
  description: 'Number of orders',
  datasetsUsed: ['orders'],
  relationshipsUsed: [],
  measureDatasets: ['orders'],
  groupByColumns: [],
  expectedColumns: ['orders'],
  reconcileSql: null,
  chart: null,
  assumptions: [],
  timeWindow,
  filters: [],
});

const routed = { intent: 'Number of orders', ambiguities: [], confidenceLevel: 'high' as const, followUpOf: null };

const plan = (timeWindow: string | null, overrides: Partial<PlanArtifact> = {}): PlanArtifact => ({
  complexity: 'analytical',
  intent: 'Number of orders',
  metrics: [],
  dimensions: [],
  timeWindow,
  filters: [],
  grain: 'total',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  steps: [{ id: 1, description: 'Count', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'orders' }],
  followUpOf: null,
  ...overrides,
});

function llmOf(...replies: unknown[]) {
  const invoke = jest.fn();
  for (const parsed of replies) invoke.mockResolvedValueOnce({ parsed, raw: {} });
  return { withStructuredOutput: jest.fn().mockReturnValue({ invoke }) } as any;
}

const tracer = () => ({ trace: jest.fn(async (_meta: unknown, _messages: unknown, fn: () => unknown) => ({ response: await fn() })) }) as any;

const state = (): DataAgentStateType =>
  ({
    userQuestion: 'How many orders are there?',
    ontologyId: 'ont-1',
    databaseType: 'postgresql',
    conversationContext: '',
    previousTurn: null,
    relevantDatasets: ['orders'],
    relevantDatasetDetails: [],
    ontologyDatasetNames: ['orders'],
    semanticContext: null,
    contextPack: null,
    userPreferences: [],
    clarificationRound: 0,
    routing: null,
    toolCalls: [],
    messages: [],
  }) as unknown as DataAgentStateType;

describe('Router: placeholder time window (#952)', () => {
  it.each(PLACEHOLDERS)('%j is no time window in the query or the plan', (text) => {
    expect(normalizeRouterQuery(query(text)).timeWindow).toBeNull();
    expect(planFromRouterQuery(routed, query(text)).timeWindow).toBeNull();
  });

  it.each(PERIODS)('%j is kept as written', (text) => {
    expect(normalizeRouterQuery(query(text)).timeWindow).toBe(text);
    expect(planFromRouterQuery(routed, query(text)).timeWindow).toBe(text);
  });

  it.each([
    ['null', null],
    ['Q3 2025', 'Q3 2025'],
  ])('the node: %j gives %j in the plan, the query and the stream event', async (text, expected) => {
    const emit = jest.fn();
    const llm = llmOf({ ...routed, route: 'simple', clarificationQuestions: [], query: query(text) });
    const out = await createRouterNode(llm, emit, tracer())(state());
    expect(out.plan!.timeWindow).toBe(expected);
    expect(out.routerQuery!.timeWindow).toBe(expected);
    const artifact = emit.mock.calls.map(([e]) => e).find((e) => e.type === 'phase_artifact').artifact;
    expect(artifact.plan.timeWindow).toBe(expected);
  });
});

describe('Planner: placeholder time window (#952)', () => {
  const plannerOn = (llm: any, emit = jest.fn()) => createPlannerNode(llm, emit, tracer(), null)(state());

  it.each(PLACEHOLDERS)('%j is no time window in the plan, the evidence and the turn summary', async (text) => {
    const emit = jest.fn();
    const out = await plannerOn(llmOf(plan(text)), emit);
    expect(out.plan!.timeWindow).toBeNull();
    const artifact = emit.mock.calls.map(([e]) => e).find((e) => e.type === 'phase_artifact').artifact;
    expect(artifact.timeWindow).toBeNull();
    expect(buildTurnSummary({ question: 'q', plan: out.plan })!.timeWindow).toBeNull();
    const evidence = buildEvidence({
      contextPack: null,
      plan: out.plan,
      querySpecs: [],
      stepResults: [],
      verificationReport: null,
      joinPlan: null,
      caveats: [],
      databaseType: 'postgresql',
    });
    expect(evidence.timeWindow).toBeNull();
  });

  it.each(PERIODS)('%j is kept as written', async (text) => {
    expect((await plannerOn(llmOf(plan(text)))).plan!.timeWindow).toBe(text);
  });

  it('a plan of the second attempt is cleaned too', async () => {
    expect((await plannerOn(llmOf(null, plan(',')))).plan!.timeWindow).toBeNull();
  });

  it('a clarifying plan is cleaned too', async () => {
    const asks = plan('NULL', { shouldClarify: true, clarificationQuestions: [{ question: 'Which orders?', assumption: 'All' }], steps: [] });
    expect((await plannerOn(llmOf(asks))).plan).toMatchObject({ shouldClarify: true, timeWindow: null });
  });
});
