import { buildSemanticContextSection, selectMetricsInScope, SemanticContext } from '../metrics.prompt';
import { buildPlannerPrompt } from '../planner.prompt';
import { buildSqlBuilderPrompt } from '../sql-builder.prompt';
import { createPlannerNode } from '../../nodes/planner.node';
import { createSqlBuilderNode } from '../../nodes/sql-builder.node';
import type { OntologyMetric } from '../../../../ontologies/neo-ontology.service';
import type { DataAgentStateType } from '../../state';

const metric = (overrides: Partial<OntologyMetric>): OntologyMetric => ({
  name: 'm',
  description: '',
  expressions: { ANSI_SQL: 'SUM(x)' },
  synonyms: [],
  aiContext: '',
  datasets: [],
  unresolved: false,
  ...overrides,
});

const revenue = metric({
  name: 'total_revenue',
  description: 'Net revenue after refunds',
  expressions: { ANSI_SQL: 'SUM(public.orders.amount)', SNOWFLAKE: 'SUM(PUBLIC.ORDERS.AMOUNT)' },
  synonyms: ['revenue', 'sales'],
  datasets: ['orders'],
});
const perRegion = metric({
  name: 'revenue_per_region',
  expressions: { ANSI_SQL: 'SUM(public.orders.amount) / COUNT(DISTINCT public.customers.region)' },
  datasets: ['customers', 'orders'],
});
const inventory = metric({ name: 'stock_on_hand', expressions: { ANSI_SQL: 'SUM(public.stock.qty)' }, datasets: ['stock'] });
const mystery = metric({ name: 'mystery', expressions: { ANSI_SQL: 'SUM(unknown)' }, unresolved: true });

const context: SemanticContext = {
  metrics: [revenue, perRegion, inventory, mystery],
  modelContext: { name: 'Sales', description: 'Sales model', aiContext: 'Fiscal year starts in April.', graphVersion: 2 },
};

describe('selectMetricsInScope', () => {
  it('"any" keeps metrics with at least one dataset in scope, plus unresolved ones', () => {
    expect(selectMetricsInScope(context.metrics, ['orders'], 'any').map((m) => m.name)).toEqual([
      'total_revenue',
      'revenue_per_region',
      'mystery',
    ]);
  });
  it('"all" keeps metrics whose datasets are all in scope, plus unresolved ones', () => {
    expect(selectMetricsInScope(context.metrics, ['orders'], 'all').map((m) => m.name)).toEqual([
      'total_revenue',
      'mystery',
    ]);
  });
  it('keeps every metric when nothing is in scope', () => {
    expect(selectMetricsInScope(context.metrics, [], 'all')).toHaveLength(4);
  });
});

describe('buildSemanticContextSection', () => {
  it('is empty for a version 1 ontology (no context)', () => {
    expect(buildSemanticContextSection(null, ['orders'], 'postgresql', 'any')).toBe('');
    expect(buildSemanticContextSection({ metrics: [], modelContext: null }, [], 'postgresql', 'any')).toBe('');
  });

  it('lists model context and in-scope metrics with the expression for the dialect', () => {
    const section = buildSemanticContextSection(context, ['orders'], 'postgresql', 'all');
    expect(section).toContain('## Model Context');
    expect(section).toContain('Fiscal year starts in April.');
    expect(section).toContain('## Metrics (defined in the semantic model)');
    expect(section).toContain('MUST use its expression exactly as defined');
    expect(section).toContain('### total_revenue');
    expect(section).toContain('Expression: `SUM(public.orders.amount)`');
    expect(section).toContain('Also called: revenue, sales');
    expect(section).toContain('### mystery');
    expect(section).toContain('not resolved');
    expect(section).not.toContain('revenue_per_region');
    expect(section).not.toContain('stock_on_hand');
  });

  it('uses the Snowflake expression for a Snowflake connection', () => {
    const section = buildSemanticContextSection(context, ['orders'], 'snowflake', 'all');
    expect(section).toContain('Expression: `SUM(PUBLIC.ORDERS.AMOUNT)`');
  });
});

describe('Planner and SQL Builder prompts', () => {
  const details = [{ name: 'orders', description: 'Orders', source: 'db.public.orders', yaml: 'name: orders' }];
  const plan: any = {
    steps: [{ id: 1, description: 'Total revenue', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'one number' }],
  };
  const joinPlan: any = { relevantDatasets: details, joinPaths: [], notes: '' };

  it('the planner prompt has the Metrics section for in-scope metrics', () => {
    const prompt = buildPlannerPrompt('', ['orders'], details, [], 0, false, context, 'postgresql');
    expect(prompt).toContain('### total_revenue');
    expect(prompt).toContain('### revenue_per_region'); // "any" scope
    expect(prompt).not.toContain('### stock_on_hand');
    expect(prompt).toContain('Fiscal year starts in April.');
  });

  it('the planner prompt is unchanged without a semantic context (v1 ontology)', () => {
    expect(buildPlannerPrompt('', ['orders'], details, [], 0, false, null, 'postgresql')).toBe(
      buildPlannerPrompt('', ['orders'], details, [], 0, false),
    );
  });

  it('the SQL builder prompt has the Metrics section; unchanged without context', () => {
    const prompt = buildSqlBuilderPrompt(plan, joinPlan, 'postgresql', null, false, context);
    expect(prompt).toContain('Expression: `SUM(public.orders.amount)`');
    expect(prompt).not.toContain('revenue_per_region');
    expect(buildSqlBuilderPrompt(plan, joinPlan, 'postgresql', null, false, null)).toBe(
      buildSqlBuilderPrompt(plan, joinPlan, 'postgresql', null, false),
    );
  });
});

describe('nodes pass the metrics to the LLM (mocked)', () => {
  const tracer: any = {
    trace: jest.fn(async (_meta: any, _msgs: any, fn: () => any) => ({ response: await fn() })),
  };

  function mockLlm(parsed: any) {
    const invoke = jest.fn().mockResolvedValue({ parsed, raw: {} });
    return { llm: { withStructuredOutput: jest.fn().mockReturnValue({ invoke }) }, invoke };
  }

  const baseState = {
    userQuestion: 'What is total revenue?',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: ['orders'],
    relevantDatasetDetails: [{ name: 'orders', description: 'Orders', source: 'db.public.orders', yaml: 'name: orders' }],
    userPreferences: [],
    clarificationRound: 0,
    revisionDiagnosis: null,
    semanticContext: context,
  } as unknown as DataAgentStateType;

  it('planner: system prompt contains the metric definition', async () => {
    const { llm, invoke } = mockLlm({ steps: [], shouldClarify: false, clarificationQuestions: [], ambiguities: [] });
    await createPlannerNode(llm, jest.fn(), tracer)(baseState);
    const systemPrompt = invoke.mock.calls[0][0][0].content as string;
    expect(systemPrompt).toContain('## Metrics (defined in the semantic model)');
    expect(systemPrompt).toContain('Expression: `SUM(public.orders.amount)`');
  });

  it('SQL builder: a question naming a metric gets its expression in the prompt', async () => {
    const sql = 'SELECT SUM(public.orders.amount) AS total_revenue FROM public.orders';
    const { llm, invoke } = mockLlm({
      queries: [{ stepId: 1, description: 'x', pilotSql: `${sql} LIMIT 10`, fullSql: sql, expectedColumns: [], notes: '' }],
    });
    const state = {
      ...baseState,
      plan: {
        steps: [{ id: 1, description: 'Total revenue', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'n' }],
      },
      joinPlan: { relevantDatasets: baseState.relevantDatasetDetails, joinPaths: [], notes: '' },
    } as unknown as DataAgentStateType;

    const result = await createSqlBuilderNode(llm, {} as any, 'ont-1', 'postgresql', jest.fn(), tracer)(state);

    const systemPrompt = invoke.mock.calls[0][0][0].content as string;
    expect(systemPrompt).toContain('### total_revenue');
    expect(systemPrompt).toContain('Expression: `SUM(public.orders.amount)`');
    expect(result.querySpecs![0].fullSql).toContain('SUM(public.orders.amount)');
  });
});
