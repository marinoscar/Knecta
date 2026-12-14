/**
 * Verified queries in the Data Agent (DA2.15): the examples reach the Planner
 * and SQL Builder prompts, and the "based on a verified query" label is set
 * only on a normalized match.
 */
import { createPlannerNode } from '../planner.node';
import { createSqlBuilderNode } from '../sql-builder.node';
import { buildVerifiedExamplesSection } from '../../prompts/verified-examples.prompt';
import { detectVerifiedQueryUsed } from '../../utils/verified-query-label';
import type { DataAgentStateType } from '../../state';
import type { VerifiedExample } from '../../../../ontologies/verified-queries/verified-query.types';

const EXAMPLES: VerifiedExample[] = [
  {
    id: 'vq-1',
    question: 'What was revenue by region in 2023?',
    sql: "SELECT r.region_name, SUM(o.amount) AS revenue FROM public.orders o JOIN public.regions r ON o.region_id = r.region_id WHERE o.order_date >= '2023-01-01' AND o.order_date < '2024-01-01' AND o.is_test = false GROUP BY r.region_name",
    notes: 'Revenue excludes test orders.',
    score: 0.91,
    datasets: ['orders', 'regions'],
  },
  {
    id: 'vq-2',
    question: 'How many active customers are there?',
    sql: "SELECT COUNT(*) FROM public.customers WHERE status = 'active' AND is_test = false",
    notes: null,
    score: 0.8,
    datasets: ['customers'],
  },
];

function state(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'What was revenue by region in 2024?',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: ['orders', 'regions'],
    relevantDatasetDetails: [],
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
    contextPack: { verifiedExamples: EXAMPLES } as any,
    ...overrides,
  } as DataAgentStateType;
}

const tracer = {
  trace: jest.fn().mockImplementation(async (_meta: any, _msgs: any, fn: () => any) => ({ response: await fn() })),
} as any;

/** An LLM whose structured output records the system prompt it was given. */
function recordingLlm(parsed: unknown) {
  const prompts: string[] = [];
  const llm = {
    withStructuredOutput: () => ({
      invoke: jest.fn().mockImplementation(async (messages: any[]) => {
        prompts.push(String(messages[0].content));
        return { parsed, raw: { usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } };
      }),
    }),
  };
  return { llm, prompts };
}

describe('buildVerifiedExamplesSection', () => {
  it('lists each pair with its notes and the follow-the-structure rule', () => {
    const section = buildVerifiedExamplesSection(EXAMPLES);
    expect(section).toContain('## Verified question and SQL pairs for this ontology');
    expect(section).toContain('apart from literals');
    expect(section).toContain('follow the example\'s structure');
    expect(section).toContain('Question: What was revenue by region in 2023?');
    expect(section).toContain('Notes: Revenue excludes test orders.');
    expect(section).toContain(EXAMPLES[1].sql);
    expect(section.indexOf('Example 1')).toBeLessThan(section.indexOf('Example 2'));
  });

  it('is empty without examples, so prompts are unchanged', () => {
    expect(buildVerifiedExamplesSection([])).toBe('');
    expect(buildVerifiedExamplesSection(undefined)).toBe('');
  });
});

describe('verified examples in the agent prompts', () => {
  it('the Planner prompt shows the examples from the context pack', async () => {
    const { llm, prompts } = recordingLlm({
      complexity: 'simple',
      intent: 'revenue by region',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'region',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high',
      steps: [{ id: 1, description: 'q', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table', chartType: null }],
    });
    await createPlannerNode(llm, jest.fn(), tracer)(state());
    expect(prompts[0]).toContain('## Verified question and SQL pairs for this ontology');
    expect(prompts[0]).toContain(EXAMPLES[0].sql);
  });

  it('the SQL Builder prompt shows the examples; none without them', async () => {
    const plan = {
      complexity: 'simple',
      intent: 'x',
      steps: [{ id: 1, description: 'q', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table' }],
    };
    const joinPlan = { relevantDatasets: [{ name: 'orders', description: '', source: 'public.orders', yaml: 'name: orders' }], joinPaths: [], notes: '' };
    const parsed = { queries: [{ stepId: 1, description: 'q', pilotSql: 'SELECT 1', fullSql: 'SELECT 1', expectedColumns: [], notes: '', chart: null }] };

    const withEx = recordingLlm(parsed);
    await createSqlBuilderNode(withEx.llm, {} as any, 'ont-1', 'postgresql', jest.fn(), tracer)(
      state({ plan: plan as any, joinPlan: joinPlan as any }),
    );
    expect(withEx.prompts[0]).toContain('## Verified question and SQL pairs for this ontology');
    expect(withEx.prompts[0]).toContain('Notes: Revenue excludes test orders.');

    const without = recordingLlm(parsed);
    await createSqlBuilderNode(without.llm, {} as any, 'ont-1', 'postgresql', jest.fn(), tracer)(
      state({ plan: plan as any, joinPlan: joinPlan as any, contextPack: { verifiedExamples: [] } as any }),
    );
    expect(without.prompts[0]).not.toContain('Verified question and SQL pairs');
  });
});

describe('detectVerifiedQueryUsed', () => {
  it('labels a match that differs only in literals, layout and case', () => {
    const generated =
      "select r.region_name, sum(o.amount) as revenue\nfrom public.orders o\njoin public.regions r on o.region_id = r.region_id\nwhere o.order_date >= '2024-01-01' and o.order_date < '2025-01-01' and o.is_test = false\ngroup by r.region_name;";
    expect(detectVerifiedQueryUsed(EXAMPLES, [generated])).toEqual({ id: 'vq-1', question: EXAMPLES[0].question });
  });

  it('uses a repaired statement too', () => {
    expect(detectVerifiedQueryUsed(EXAMPLES, ['SELECT 1', "SELECT COUNT(*) FROM public.customers WHERE status = 'x' AND is_test = false"])).toEqual({
      id: 'vq-2',
      question: EXAMPLES[1].question,
    });
  });

  it('does not label a different structure', () => {
    expect(detectVerifiedQueryUsed(EXAMPLES, ['SELECT r.region_name, SUM(o.amount) FROM public.orders o JOIN public.regions r ON o.region_id = r.region_id GROUP BY r.region_name'])).toBeNull();
    expect(detectVerifiedQueryUsed(EXAMPLES, ["SELECT COUNT(*) FROM public.customers WHERE status = 'active'"])).toBeNull();
  });

  it('is null without examples or SQL', () => {
    expect(detectVerifiedQueryUsed([], [EXAMPLES[0].sql])).toBeNull();
    expect(detectVerifiedQueryUsed(EXAMPLES, [])).toBeNull();
    expect(detectVerifiedQueryUsed(EXAMPLES, [undefined, '  '])).toBeNull();
  });
});
