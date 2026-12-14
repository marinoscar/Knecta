/**
 * DA2.16 (#124) — follow-up questions start from the previous query.
 *
 * Mocked LLMs: asserts what the Planner and SQL Builder prompts contain for a
 * follow-up, and that a follow-up's SQL keeps the previous filters and changes
 * only the grouping. Behaviour with a real model is measured on the benchmark.
 */
import { createPlannerNode } from '../planner.node';
import { createSqlBuilderNode } from '../sql-builder.node';
import { buildConversationContext } from '../../conversation/conversation-context';
import { buildTurnSummary } from '../../conversation/turn-summary';
import { buildPlannerFollowUpSection, buildSqlBuilderFollowUpSection } from '../../prompts/follow-up.prompt';
import { DataAgentStateType } from '../../state';
import { PlanArtifact } from '../../types';

const PREVIOUS_SQL =
  'SELECT c.category_name, SUM(oi.line_total) AS revenue\n' +
  'FROM order_items oi\n' +
  'JOIN orders o ON o.order_id = oi.order_id\n' +
  'JOIN products p ON p.product_id = oi.product_id\n' +
  'JOIN categories c ON c.category_id = p.category_id\n' +
  "WHERE o.status = 'Completed' AND o.order_date >= DATE '2024-01-01' AND o.order_date < DATE '2025-01-01'\n" +
  'GROUP BY c.category_name';

const FOLLOW_UP_SQL =
  'SELECT r.region_name, SUM(oi.line_total) AS revenue\n' +
  'FROM order_items oi\n' +
  'JOIN orders o ON o.order_id = oi.order_id\n' +
  'JOIN customers cu ON cu.customer_id = o.customer_id\n' +
  'JOIN regions r ON r.region_id = cu.region_id\n' +
  "WHERE o.status = 'Completed' AND o.order_date >= DATE '2024-01-01' AND o.order_date < DATE '2025-01-01'\n" +
  'GROUP BY r.region_name';

function previousPlan(): PlanArtifact {
  return {
    complexity: 'analytical',
    intent: 'revenue by category',
    metrics: ['revenue'],
    dimensions: ['category'],
    timeWindow: '2024',
    filters: ["orders.status = 'Completed'"],
    grain: 'per category',
    ambiguities: [],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    steps: [
      { id: 1, description: 'Revenue by category', strategy: 'sql', dependsOn: [], datasets: ['order_items', 'orders', 'products', 'categories'], expectedOutput: '' },
    ],
  };
}

function previousTurnMessages() {
  const turnSummary = buildTurnSummary({
    question: 'Revenue by category for completed orders in 2024',
    plan: previousPlan(),
    querySpecs: [{ stepId: 1, description: '', fullSql: PREVIOUS_SQL, expectedColumns: [], notes: '', measureDatasets: [], groupByColumns: [] }],
    stepResults: [{ stepId: 1, description: '', strategy: 'sql', sqlResult: { rowCount: 4, columns: ['category_name', 'revenue'], data: '' } }],
    metrics: [{ name: 'revenue', expression: 'SUM(order_items.line_total)', matched: true, datasets: ['order_items'] }],
  });
  return [
    { role: 'user', content: 'Revenue by category for completed orders in 2024', status: 'complete', metadata: {} },
    { role: 'assistant', content: 'Revenue by category: ...', status: 'complete', metadata: { turnSummary } },
    { role: 'user', content: 'Now by region', status: 'complete', metadata: {} },
  ];
}

function buildTracer() {
  return {
    trace: jest.fn().mockImplementation(async (_meta: any, _msgs: any, fn: () => any) => ({ response: await fn() })),
  } as any;
}

function baseState(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'Now by region',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    previousTurn: null,
    relevantDatasets: [],
    relevantDatasetDetails: [],
    semanticContext: null,
    contextPack: null,
    userPreferences: [],
    clarificationRound: 0,
    plan: null,
    joinPlan: null,
    querySpecs: null,
    stepResults: null,
    verificationReport: null,
    explainerOutput: null,
    cannotAnswer: null,
    currentPhase: null,
    revisionCount: 0,
    revisionDiagnosis: null,
    revisionTarget: null,
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    error: null,
    messages: [],
    ...overrides,
  } as DataAgentStateType;
}

function structuredLlm(parsed: unknown) {
  const invoke = jest.fn().mockResolvedValue({ parsed, raw: {} });
  return { llm: { withStructuredOutput: jest.fn().mockReturnValue({ invoke }) }, invoke };
}

function systemPromptOf(invoke: jest.Mock): string {
  return invoke.mock.calls[0][0][0].content as string;
}

describe('Follow-up questions (DA2.16)', () => {
  it('a follow-up keeps the previous filters and changes only the grouping', async () => {
    const ctx = buildConversationContext(previousTurnMessages());
    expect(ctx.previousTurn).not.toBeNull();

    // ── Planner (router): sees the previous SQL, filters and the follow-up rule ──
    const followUpPlan: PlanArtifact = {
      ...previousPlan(),
      intent: 'revenue by region',
      dimensions: ['region'],
      grain: 'per region',
      ambiguities: [{ question: 'What changed from the previous query?', assumption: 'grouped by region instead of category' }],
      steps: [{ id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: ['order_items', 'orders', 'customers', 'regions'], expectedOutput: '' }],
      followUpOf: 'previous',
    };
    const planner = structuredLlm(followUpPlan);
    const plannerNode = createPlannerNode(planner.llm, jest.fn(), buildTracer(), null);
    let state = baseState({ conversationContext: ctx.text, previousTurn: ctx.previousTurn });
    state = { ...state, ...(await plannerNode(state)) } as DataAgentStateType;

    const plannerPrompt = systemPromptOf(planner.invoke);
    expect(plannerPrompt).toContain(PREVIOUS_SQL);
    expect(plannerPrompt).toContain("Filters: orders.status = 'Completed'");
    expect(plannerPrompt).toContain('Time window: 2024');
    expect(plannerPrompt).toContain('## Follow-up Questions');
    expect(plannerPrompt).toContain('start from the previous query and change only what the user asked to change');
    expect(plannerPrompt).toContain('ignore the previous SQL');
    expect(state.plan!.followUpOf).toBe('previous');
    expect(state.plan!.filters).toEqual(previousPlan().filters);

    // ── SQL Builder: gets the previous SQL to start from ──
    const sqlBuilder = structuredLlm({
      queries: [{ stepId: 1, description: 'Revenue by region', fullSql: FOLLOW_UP_SQL, expectedColumns: [], notes: 'grouped by region instead of category' }],
    });
    const sqlNode = createSqlBuilderNode(
      sqlBuilder.llm,
      { getDatasetsByNames: jest.fn().mockResolvedValue([]) } as any,
      'ont-1',
      'postgresql',
      jest.fn(),
      buildTracer(),
      null,
    );
    state = {
      ...state,
      joinPlan: { relevantDatasets: [{ name: 'orders', description: '', source: 'public.orders', yaml: '' }], joinPaths: [], notes: '' },
    } as DataAgentStateType;
    state = { ...state, ...(await sqlNode(state)) } as DataAgentStateType;

    const sqlPrompt = systemPromptOf(sqlBuilder.invoke);
    expect(sqlPrompt).toContain('## Previous Query (this question is a follow-up)');
    expect(sqlPrompt).toContain(PREVIOUS_SQL);
    expect(sqlPrompt).toContain('Keep the metric expressions, joins, filters (WHERE and HAVING) and time window exactly as they are');
    expect(sqlPrompt).toContain('revenue = SUM(order_items.line_total)');

    // The generated SQL keeps the previous WHERE clause and changes only the grouping
    const whereOf = (sql: string) => sql.split('\n').find((l) => l.startsWith('WHERE'));
    const groupOf = (sql: string) => sql.split('\n').find((l) => l.startsWith('GROUP BY'));
    const out = state.querySpecs![0].fullSql;
    expect(whereOf(out)).toBe(whereOf(PREVIOUS_SQL));
    expect(groupOf(out)).not.toBe(groupOf(PREVIOUS_SQL));
  });

  it('a new topic gets no previous query in the SQL Builder prompt', async () => {
    const ctx = buildConversationContext(previousTurnMessages());
    const sqlBuilder = structuredLlm({
      queries: [{ stepId: 1, description: '', fullSql: 'SELECT COUNT(*) FROM customers', expectedColumns: [], notes: '', measureDatasets: [], groupByColumns: [] }],
    });
    const sqlNode = createSqlBuilderNode(
      sqlBuilder.llm,
      { getDatasetsByNames: jest.fn().mockResolvedValue([]) } as any,
      'ont-1',
      'postgresql',
      jest.fn(),
      buildTracer(),
      null,
    );
    await sqlNode(
      baseState({
        previousTurn: ctx.previousTurn,
        plan: { ...previousPlan(), followUpOf: null },
        joinPlan: { relevantDatasets: [{ name: 'customers', description: '', source: 'public.customers', yaml: '' }], joinPaths: [], notes: '' },
      }),
    );
    expect(systemPromptOf(sqlBuilder.invoke)).not.toContain('## Previous Query');
  });

  it('the planner clears followUpOf when there is no previous data turn', async () => {
    const planner = structuredLlm({ ...previousPlan(), followUpOf: 'previous' });
    const node = createPlannerNode(planner.llm, jest.fn(), buildTracer(), null);
    const result = await node(baseState());
    expect(result.plan!.followUpOf).toBeNull();
    expect(systemPromptOf(planner.invoke)).toContain('There is no previous data answer in this conversation');
  });

  it('prompt sections', () => {
    expect(buildPlannerFollowUpSection(null)).toContain('Set `followUpOf` to null');
    const prev = buildConversationContext(previousTurnMessages()).previousTurn;
    expect(buildSqlBuilderFollowUpSection(null, prev)).toBe('');
    expect(buildSqlBuilderFollowUpSection({ followUpOf: 'previous' }, null)).toBe('');
    expect(buildSqlBuilderFollowUpSection({ followUpOf: 'previous' }, { ...prev!, sql: [] })).toBe('');
    expect(buildSqlBuilderFollowUpSection({ followUpOf: 'previous' }, prev)).toContain("Previous filters: orders.status = 'Completed'");
  });
});
