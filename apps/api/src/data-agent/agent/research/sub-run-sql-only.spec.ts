/**
 * DA4.12 (#345): in a research sub-run Python is not offered for combining
 * (the Planner plans SQL steps only) and the SQL Builder receives the
 * dependencies' SQL to reuse as CTEs. Standard mode's nodes are unchanged.
 */
import { createPlannerNode, PLANNER_SQL_ONLY_SECTION } from '../nodes/planner.node';
import { createSqlBuilderNode } from '../nodes/sql-builder.node';
import type { DataAgentStateType } from '../state';

function state(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'How did orders change by segment?',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: ['orders'],
    relevantDatasetDetails: [],
    userPreferences: [],
    clarificationRound: 3,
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
    contextPack: { verifiedExamples: [] } as any,
    ...overrides,
  } as DataAgentStateType;
}

const tracer = {
  trace: jest.fn().mockImplementation(async (_meta: any, _msgs: any, fn: () => any) => ({ response: await fn() })),
} as any;

function recordingLlm(parsed: () => unknown) {
  const prompts: string[] = [];
  const llm = {
    withStructuredOutput: () => ({
      invoke: jest.fn().mockImplementation(async (messages: any[]) => {
        prompts.push(String(messages[0].content));
        return { parsed: parsed(), raw: { usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } };
      }),
    }),
  };
  return { llm, prompts };
}

const pythonPlan = () => ({
  complexity: 'analytical',
  intent: 'change by segment',
  metrics: [],
  dimensions: [],
  timeWindow: null,
  filters: [],
  grain: 'segment',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  steps: [
    { id: 1, description: 'orders by segment and year', strategy: 'sql_then_python', dependsOn: [], datasets: ['orders'], expectedOutput: 'table', chartType: null },
    { id: 2, description: 'difference', strategy: 'python', dependsOn: [1], datasets: [], expectedOutput: 'table', chartType: null },
  ],
});

describe('research sub-run: SQL only (DA4.12)', () => {
  it('the Planner offers only SQL and turns python steps into SQL steps', async () => {
    const { llm, prompts } = recordingLlm(pythonPlan);
    const out = await createPlannerNode(llm, jest.fn(), tracer, null, false, false, false, true)(state());
    expect(prompts[0]).toContain(PLANNER_SQL_ONLY_SECTION.trim());
    expect(out.plan!.steps.map((s) => s.strategy)).toEqual(['sql', 'sql']);
  });

  it('Standard mode keeps python steps and its prompt', async () => {
    const { llm, prompts } = recordingLlm(pythonPlan);
    const out = await createPlannerNode(llm, jest.fn(), tracer)(state());
    expect(prompts[0]).not.toContain('Strategy in this research step');
    expect(out.plan!.steps.map((s) => s.strategy)).toEqual(['sql_then_python', 'python']);
  });

  it('the SQL Builder receives the dependencies\' SQL only when given', async () => {
    const plan = {
      complexity: 'simple',
      intent: 'x',
      steps: [{ id: 1, description: 'q', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table' }],
    };
    const joinPlan = { relevantDatasets: [{ name: 'orders', description: '', source: 'public.orders', yaml: 'name: orders' }], joinPaths: [], notes: '' };
    const parsed = () => ({ queries: [{ stepId: 1, description: 'q', pilotSql: 'SELECT 1', fullSql: 'SELECT 1', expectedColumns: [], notes: '', chart: null }] });
    const context = '## Results this step builds on\n\n### finding_sq1: step\n```sql\nSELECT 1\n```';

    const withDeps = recordingLlm(parsed);
    await createSqlBuilderNode(withDeps.llm, {} as any, 'ont-1', 'postgresql', jest.fn(), tracer, null, false, context)(
      state({ plan: plan as any, joinPlan: joinPlan as any }),
    );
    expect(withDeps.prompts[0].endsWith(context)).toBe(true);

    const standard = recordingLlm(parsed);
    await createSqlBuilderNode(standard.llm, {} as any, 'ont-1', 'postgresql', jest.fn(), tracer)(state({ plan: plan as any, joinPlan: joinPlan as any }));
    expect(standard.prompts[0]).not.toContain('Results this step builds on');
  });
});
