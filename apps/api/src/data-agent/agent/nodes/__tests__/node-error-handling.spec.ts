/**
 * Error handling tests for executor, sql-builder, and verifier nodes.
 *
 * Covers three bug fixes:
 *  A. Executor — records a stepResult.error when querySpec is missing (querySpecs empty or null)
 *  B. SQL Builder — null-safe parsing of structured output; one retry, then sql_generation_failed (no fallback query)
 *  C. Verifier — simple query bypass (status skipped) + improved diagnosis when no results are available
 */

import { createExecutorNode } from '../executor.node';
import { createSqlBuilderNode } from '../sql-builder.node';
import { createVerifierNode } from '../verifier.node';
import { DataAgentStateType } from '../../state';

// ---------------------------------------------------------------------------
// Base state factory
// ---------------------------------------------------------------------------

function buildBaseState(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'what are the product categories?',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'testdb',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: [],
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
    ...overrides,
  } as DataAgentStateType;
}

// ---------------------------------------------------------------------------
// Shared mock builders
// ---------------------------------------------------------------------------

function buildMockEmit() {
  return jest.fn();
}

/**
 * Minimal tracer mock: the trace() method calls the user-supplied fn() and
 * wraps the result in { response: <result> }.
 */
function buildMockTracer() {
  return {
    trace: jest.fn().mockImplementation(async (_meta: any, _msgs: any, fn: () => any) => ({
      response: await fn(),
    })),
  } as any;
}

// ---------------------------------------------------------------------------
// A. Executor — missing querySpec error recording
// ---------------------------------------------------------------------------

describe('createExecutorNode — missing querySpec error recording', () => {
  let mockDiscoveryService: any;
  let mockSandboxService: any;
  let mockLlm: any;
  let mockStructuredLlm: any;
  let mockEmit: jest.Mock;
  let mockTracer: any;

  beforeEach(() => {
    jest.clearAllMocks();

    mockDiscoveryService = {
      validateQuery: jest.fn().mockResolvedValue({
        data: { ok: true },
        timings: { connectMs: 0, elapsedMs: 1, reused: true, pooled: true },
      }),
      executeQuery: jest.fn().mockResolvedValue({
        data: { rowCount: 1, columns: ['id', 'name'], rows: [['1', 'Electronics']], truncated: false },
        timings: { connectMs: 0, elapsedMs: 2, reused: true, pooled: true },
      }),
    };

    mockSandboxService = {
      executeCode: jest.fn().mockResolvedValue({ stdout: '', stderr: '', returnCode: 0, files: [] }),
    };

    // The executor calls llm.bindTools() at factory creation time (not per-invocation)
    // and then uses the result (invoker) to invoke. Mock it so nothing breaks.
    mockLlm = {
      bindTools: jest.fn().mockReturnThis(),
      invoke: jest.fn().mockResolvedValue({ content: '' }),
    };

    mockStructuredLlm = {
      withStructuredOutput: jest.fn().mockReturnValue({
        invoke: jest.fn().mockResolvedValue({ parsed: null, raw: { usage: {} } }),
      }),
    };

    mockEmit = buildMockEmit();
    mockTracer = buildMockTracer();
  });

  it('should record an error on stepResult when querySpecs is an empty array and strategy is sql', async () => {
    const plan = {
      complexity: 'simple' as const,
      intent: 'list categories',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'row',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high' as const,
      steps: [
        {
          id: 1,
          description: 'Fetch product categories',
          strategy: 'sql' as const,
          dependsOn: [],
          datasets: ['products'],
          expectedOutput: 'category list',
        },
      ],
    };

    const state = buildBaseState({ plan, querySpecs: [] });

    const node = createExecutorNode(
      mockLlm,
      mockStructuredLlm,
      mockDiscoveryService,
      mockSandboxService,
      'conn-1',
      'testdb',
      mockEmit,
      mockTracer,
      null,
    );

    const result = await node(state);

    expect(result.stepResults).toBeDefined();
    expect(result.stepResults).toHaveLength(1);
    expect(result.stepResults![0].error).toContain('No SQL query was generated');
  });

  it('should emit a tool_error event when querySpec is missing', async () => {
    const plan = {
      complexity: 'simple' as const,
      intent: 'list categories',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'row',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high' as const,
      steps: [
        {
          id: 1,
          description: 'Fetch product categories',
          strategy: 'sql' as const,
          dependsOn: [],
          datasets: ['products'],
          expectedOutput: 'category list',
        },
      ],
    };

    const state = buildBaseState({ plan, querySpecs: [] });

    const node = createExecutorNode(
      mockLlm,
      mockStructuredLlm,
      mockDiscoveryService,
      mockSandboxService,
      'conn-1',
      'testdb',
      mockEmit,
      mockTracer,
      null,
    );

    await node(state);

    const toolErrorCalls = mockEmit.mock.calls.filter(
      (call: any[]) => call[0].type === 'tool_error',
    );
    expect(toolErrorCalls.length).toBeGreaterThanOrEqual(1);
    const toolError = toolErrorCalls[0][0];
    expect(toolError.name).toBe('query_database');
    expect(toolError.error).toContain('No SQL query was generated');
  });

  it('should record an error on stepResult when querySpecs is null and strategy is sql', async () => {
    const plan = {
      complexity: 'simple' as const,
      intent: 'list categories',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'row',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high' as const,
      steps: [
        {
          id: 1,
          description: 'Fetch product categories',
          strategy: 'sql' as const,
          dependsOn: [],
          datasets: ['products'],
          expectedOutput: 'category list',
        },
      ],
    };

    // querySpecs is explicitly null
    const state = buildBaseState({ plan, querySpecs: null });

    const node = createExecutorNode(
      mockLlm,
      mockStructuredLlm,
      mockDiscoveryService,
      mockSandboxService,
      'conn-1',
      'testdb',
      mockEmit,
      mockTracer,
      null,
    );

    const result = await node(state);

    expect(result.stepResults).toBeDefined();
    expect(result.stepResults).toHaveLength(1);
    expect(result.stepResults![0].error).toContain('No SQL query was generated');
  });

  it('should execute query and populate sqlResult when a matching querySpec exists', async () => {
    const plan = {
      complexity: 'simple' as const,
      intent: 'list categories',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'row',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high' as const,
      steps: [
        {
          id: 1,
          description: 'Fetch product categories',
          strategy: 'sql' as const,
          dependsOn: [],
          datasets: ['products'],
          expectedOutput: 'category list',
        },
      ],
    };

    const querySpecs = [
      {
        stepId: 1,
        description: 'Fetch product categories',
        fullSql: 'SELECT * FROM products',
        expectedColumns: ['id', 'name'],
        notes: '',
        measureDatasets: [],
        groupByColumns: [],
      },
    ];

    const state = buildBaseState({ plan, querySpecs });

    const node = createExecutorNode(
      mockLlm,
      mockStructuredLlm,
      mockDiscoveryService,
      mockSandboxService,
      'conn-1',
      'testdb',
      mockEmit,
      mockTracer,
      null,
    );

    const result = await node(state);

    // Dry run first, then the full query exactly once
    expect(mockDiscoveryService.validateQuery).toHaveBeenCalledTimes(1);
    expect(mockDiscoveryService.executeQuery).toHaveBeenCalledTimes(1);
    expect(result.stepResults).toBeDefined();
    expect(result.stepResults).toHaveLength(1);
    // sqlResult should be populated (no error)
    expect(result.stepResults![0].sqlResult).toBeDefined();
    expect(result.stepResults![0].error).toBeUndefined();
  });

  it('should not call executeQuery when querySpecs is empty', async () => {
    const plan = {
      complexity: 'simple' as const,
      intent: 'list categories',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'row',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high' as const,
      steps: [
        {
          id: 1,
          description: 'Fetch product categories',
          strategy: 'sql' as const,
          dependsOn: [],
          datasets: ['products'],
          expectedOutput: 'category list',
        },
      ],
    };

    const state = buildBaseState({ plan, querySpecs: [] });

    const node = createExecutorNode(
      mockLlm,
      mockStructuredLlm,
      mockDiscoveryService,
      mockSandboxService,
      'conn-1',
      'testdb',
      mockEmit,
      mockTracer,
      null,
    );

    await node(state);

    expect(mockDiscoveryService.executeQuery).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// B. SQL Builder — null-safe parsing + fallback query generation
// ---------------------------------------------------------------------------

describe('createSqlBuilderNode — null-safe parsing, retry, no fallback queries', () => {
  let mockEmit: jest.Mock;
  let mockTracer: any;
  let mockNeoOntologyService: any;

  // The sql-builder node internally calls:
  //   const baseLlm = webSearchTool ? llm.bindTools([...]) : llm;
  //   const structuredLlm = baseLlm.withStructuredOutput(...);
  //   const { response } = await tracer.trace(..., () => structuredLlm.invoke(messages));
  //
  // So we need an llm object whose withStructuredOutput() returns an object with invoke().
  function buildStructuredLlmMock(invokeResult: any) {
    const invokeFn = jest.fn().mockResolvedValue(invokeResult);
    const structuredLlmObj = { invoke: invokeFn };
    const withStructuredOutput = jest.fn().mockReturnValue(structuredLlmObj);
    const llm = {
      bindTools: jest.fn().mockReturnThis(),
      withStructuredOutput,
    };
    return { llm, invokeFn, withStructuredOutput };
  }

  function buildPlan(datasets = ['products']) {
    return {
      complexity: 'simple' as const,
      intent: 'list categories',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'row',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high' as const,
      steps: [
        {
          id: 1,
          description: 'Fetch categories',
          strategy: 'sql' as const,
          dependsOn: [],
          datasets,
          expectedOutput: 'category rows',
        },
      ],
    };
  }

  function buildJoinPlan(source = 'public.products') {
    return {
      relevantDatasets: [
        {
          name: 'products',
          description: 'Product catalog',
          source,
          yaml: 'name: products\nfields:\n  - name: id\n  - name: category',
        },
      ],
      joinPaths: [],
      notes: '',
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockEmit = buildMockEmit();
    mockTracer = buildMockTracer();
    mockNeoOntologyService = {
      getDatasetsByNames: jest.fn().mockResolvedValue([]),
    };
  });

  it('should retry once and then report sql_generation_failed (no fallback query) when parsed is null', async () => {
    const mockRaw = { usage_metadata: { input_tokens: 10, output_tokens: 5 } };
    const { llm, invokeFn } = buildStructuredLlmMock({ parsed: null, raw: mockRaw });

    const plan = buildPlan();
    const joinPlan = buildJoinPlan('public.products');
    const state = buildBaseState({ plan, joinPlan });

    const node = createSqlBuilderNode(
      llm,
      mockNeoOntologyService,
      'ont-1',
      'postgresql',
      mockEmit,
      mockTracer,
      null,
    );

    const result = await node(state);

    expect(invokeFn).toHaveBeenCalledTimes(2);
    expect(result.querySpecs).toEqual([]);
    expect(result.cannotAnswer).toEqual(
      expect.objectContaining({ reason: 'sql_generation_failed' }),
    );
    expect(result.error).toContain('SQL Builder error');
    // Token usage from both attempts is counted
    expect(result.tokensUsed).toEqual({ prompt: 20, completion: 10, total: 30 });
  });

  it('should report sql_generation_failed when structured output returns empty queries twice', async () => {
    const mockRaw = { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
    const { llm, invokeFn } = buildStructuredLlmMock({ parsed: { queries: [] }, raw: mockRaw });

    const plan = buildPlan();
    const joinPlan = buildJoinPlan('public.products');
    const state = buildBaseState({ plan, joinPlan });

    const node = createSqlBuilderNode(
      llm,
      mockNeoOntologyService,
      'ont-1',
      'postgresql',
      mockEmit,
      mockTracer,
      null,
    );

    const result = await node(state);

    expect(invokeFn).toHaveBeenCalledTimes(2);
    expect(result.querySpecs).toEqual([]);
    expect(result.cannotAnswer?.reason).toBe('sql_generation_failed');
  });

  it('should use the retry result when the first structured output is empty', async () => {
    const generatedQuery = {
      stepId: 1,
      description: 'Fetch all categories',
      fullSql: 'SELECT DISTINCT category FROM products',
      expectedColumns: ['category'],
      notes: '',
      measureDatasets: [],
      groupByColumns: [],
    };
    const invokeFn = jest
      .fn()
      .mockResolvedValueOnce({ parsed: null, raw: { usage: {} } })
      .mockResolvedValueOnce({ parsed: { queries: [generatedQuery] }, raw: { usage: {} } });
    const llm = {
      bindTools: jest.fn().mockReturnThis(),
      withStructuredOutput: jest.fn().mockReturnValue({ invoke: invokeFn }),
    };

    const state = buildBaseState({ plan: buildPlan(), joinPlan: buildJoinPlan() });
    const node = createSqlBuilderNode(llm, mockNeoOntologyService, 'ont-1', 'postgresql', mockEmit, mockTracer, null);

    const result = await node(state);

    expect(invokeFn).toHaveBeenCalledTimes(2);
    expect(result.querySpecs).toHaveLength(1);
    expect(result.querySpecs![0].fullSql).toBe(generatedQuery.fullSql);
    expect(result.cannotAnswer).toBeUndefined();
  });

  it('should use the LLM-generated queries when structured output is valid and non-empty', async () => {
    const generatedQuery = {
      stepId: 1,
      description: 'Fetch all categories',
      fullSql: 'SELECT DISTINCT category FROM products ORDER BY category',
      expectedColumns: ['category'],
      notes: 'Fetches all product categories',
    };
    const mockRaw = { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
    const { llm } = buildStructuredLlmMock({ parsed: { queries: [generatedQuery] }, raw: mockRaw });

    const plan = buildPlan();
    const joinPlan = buildJoinPlan('public.products');
    const state = buildBaseState({ plan, joinPlan });

    const node = createSqlBuilderNode(
      llm,
      mockNeoOntologyService,
      'ont-1',
      'postgresql',
      mockEmit,
      mockTracer,
      null,
    );

    const result = await node(state);

    expect(result.querySpecs).toBeDefined();
    expect(result.querySpecs).toHaveLength(1);
    // Should use the LLM-generated SQL, not the fallback
    expect(result.querySpecs![0].fullSql).toBe(generatedQuery.fullSql);
    expect(result.querySpecs![0]).not.toHaveProperty('pilotSql');
  });

  it('should retry once and then report sql_generation_failed when invoke throws', async () => {
    const invokeFn = jest.fn().mockRejectedValue(new Error('LLM connection timeout'));
    const structuredLlmObj = { invoke: invokeFn };
    const llm = {
      bindTools: jest.fn().mockReturnThis(),
      withStructuredOutput: jest.fn().mockReturnValue(structuredLlmObj),
    };

    const plan = buildPlan();
    const joinPlan = buildJoinPlan('public.products');
    const state = buildBaseState({ plan, joinPlan });

    const node = createSqlBuilderNode(
      llm,
      mockNeoOntologyService,
      'ont-1',
      'postgresql',
      mockEmit,
      mockTracer,
      null,
    );

    const result = await node(state);

    expect(invokeFn).toHaveBeenCalledTimes(2);
    // No fallback query is produced
    expect(result.querySpecs).toEqual([]);
    expect(result.cannotAnswer).toEqual({
      reason: 'sql_generation_failed',
      detail: 'LLM connection timeout',
    });
    expect(result.error).toContain('SQL Builder error');
    expect(result.error).toContain('LLM connection timeout');
  });

  it('should not call the LLM when no plan step needs SQL', async () => {
    const { llm, invokeFn } = buildStructuredLlmMock({ parsed: null, raw: { usage: {} } });
    const plan = buildPlan();
    plan.steps[0] = { ...plan.steps[0], strategy: 'python' as any };
    const state = buildBaseState({ plan, joinPlan: buildJoinPlan() });

    const node = createSqlBuilderNode(llm, mockNeoOntologyService, 'ont-1', 'postgresql', mockEmit, mockTracer, null);
    const result = await node(state);

    expect(invokeFn).not.toHaveBeenCalled();
    expect(result.querySpecs).toEqual([]);
    expect(result.cannotAnswer).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// C. Verifier — simple query bypass + better diagnosis
// ---------------------------------------------------------------------------

describe('createVerifierNode — simple query bypass and diagnosis', () => {
  let mockEmit: jest.Mock;
  let mockTracer: any;
  let mockSandboxService: any;
  let mockLlm: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockEmit = buildMockEmit();
    mockTracer = buildMockTracer();
    mockSandboxService = {
      executeCode: jest.fn().mockResolvedValue({
        stdout: '{"passed":true,"checks":[]}',
        stderr: '',
        returnCode: 0,
        files: [],
      }),
    };
    mockLlm = {
      bindTools: jest.fn().mockReturnThis(),
      invoke: jest.fn().mockResolvedValue({ content: '' }),
    };
  });

  function buildSimplePlan(numDatasets = 1) {
    return {
      complexity: 'simple' as const,
      intent: 'simple question',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'row',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high' as const,
      steps: [
        {
          id: 1,
          description: 'Simple query',
          strategy: 'sql' as const,
          dependsOn: [],
          datasets: Array.from({ length: numDatasets }, (_, i) => `dataset_${i + 1}`),
          expectedOutput: 'rows',
        },
      ],
    };
  }

  function buildAnalyticalPlan(numDatasets = 1) {
    return {
      complexity: 'analytical' as const,
      intent: 'analytical question',
      metrics: ['revenue'],
      dimensions: ['region'],
      timeWindow: 'last 30 days',
      filters: [],
      grain: 'daily',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high' as const,
      steps: [
        {
          id: 1,
          description: 'Analytical query',
          strategy: 'sql' as const,
          dependsOn: [],
          datasets: Array.from({ length: numDatasets }, (_, i) => `dataset_${i + 1}`),
          expectedOutput: 'aggregated rows',
        },
      ],
    };
  }

  function buildJoinPlanWithPaths(numPaths = 0) {
    const joinPaths = Array.from({ length: numPaths }, (_, i) => ({
      datasets: [`dataset_${i + 1}`, `dataset_${i + 2}`],
      edges: [
        {
          fromDataset: `dataset_${i + 1}`,
          toDataset: `dataset_${i + 2}`,
          fromColumns: ['id'],
          toColumns: [`dataset_${i + 1}_id`],
          relationshipName: 'has',
        },
      ],
    }));
    return {
      relevantDatasets: [],
      joinPaths,
      notes: '',
    };
  }

  it('runs the code checks for a simple single-step query, with no LLM call and no bypass (DA2.8)', async () => {
    const plan = buildSimplePlan(1);
    const joinPlan = buildJoinPlanWithPaths(5);
    const stepResults = [
      {
        stepId: 1,
        description: 'Simple query',
        strategy: 'sql' as const,
        sqlResult: { rowCount: 2, columns: ['id', 'n'], data: 'id | n\n--- | ---\n1 | 2' },
      },
    ];
    const state = buildBaseState({
      plan,
      joinPlan,
      stepResults,
      resultData: { 1: { columns: ['id', 'n'], rows: [[1, 2], [2, 3]], rowCount: 2, truncated: false } },
    });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);
    const result = await node(state);

    expect(result.verificationReport!.status).toBe('passed');
    const checkNames = result.verificationReport!.checks.map((c) => c.name);
    expect(checkNames).not.toContain('simple_query_bypass');
    expect(checkNames).toEqual(['row_count', 'grain', 'null_keys', 'fan_out_reconcile', 'truncated']);
    expect(mockLlm.invoke).not.toHaveBeenCalled();
    expect(mockSandboxService.executeCode).not.toHaveBeenCalled();
  });

  it('no longer bypasses a simple query with no results: it fails and revises (DA2.8)', async () => {
    const plan = buildSimplePlan(2);
    const joinPlan = buildJoinPlanWithPaths(1);
    const state = buildBaseState({ plan, joinPlan, stepResults: null });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);
    const result = await node(state);

    expect(result.verificationReport!.status).toBe('failed');
    expect(result.verificationReport!.checks[0].name).toBe('no_results');
    expect(mockSandboxService.executeCode).not.toHaveBeenCalled();
  });

  it('should NOT bypass verification for a simple single-step query with 3 or more datasets', async () => {
    const plan = buildSimplePlan(3);
    // hasJoins = true (joinPlan has paths), isSingleStepSimple = false (3 datasets > 2)
    const joinPlan = buildJoinPlanWithPaths(2);

    // Provide a stepResult so the verifier has something to verify
    const stepResults = [
      {
        stepId: 1,
        description: 'Simple query',
        strategy: 'sql' as const,
        sqlResult: { rowCount: 5, columns: ['id'], data: 'id\n---\n1' },
      },
    ];

    const state = buildBaseState({ plan, joinPlan, stepResults });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);

    const result = await node(state);

    // The bypass should NOT have kicked in — the LLM path (or at least the no-code path) runs
    const checkNames = result.verificationReport!.checks.map((c) => c.name);
    expect(checkNames).not.toContain('simple_query_bypass');
  });

  it('should NOT bypass verification for an analytical single-step query with 1 dataset', async () => {
    const plan = buildAnalyticalPlan(1);
    // No join paths — but complexity is analytical, so the simple bypass does not apply
    const joinPlan = buildJoinPlanWithPaths(0);

    const stepResults = [
      {
        stepId: 1,
        description: 'Analytical query',
        strategy: 'sql' as const,
        sqlResult: { rowCount: 10, columns: ['revenue'], data: 'revenue\n---\n100' },
      },
    ];

    const state = buildBaseState({ plan, joinPlan, stepResults });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);

    const result = await node(state);

    const checkNames = result.verificationReport!.checks.map((c) => c.name);
    expect(checkNames).not.toContain('simple_query_bypass');
  });

  it('should diagnose "SQL Builder failed" and target sql_builder when querySpecs is empty and no results', async () => {
    const plan = buildAnalyticalPlan(2);
    const joinPlan = buildJoinPlanWithPaths(1);

    // No step results, no query specs — SQL Builder never ran or produced nothing
    const state = buildBaseState({ plan, joinPlan, stepResults: [], querySpecs: [] });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);

    const result = await node(state);

    expect(result.verificationReport).toBeDefined();
    expect(result.verificationReport!.passed).toBe(false);
    expect(result.verificationReport!.diagnosis).toContain('SQL Builder failed');
    expect(result.revisionTarget).toBe('sql_builder');
  });

  it('should diagnose "SQL Builder failed" and target sql_builder when querySpecs is null and no results', async () => {
    const plan = buildAnalyticalPlan(2);
    const joinPlan = buildJoinPlanWithPaths(1);

    // querySpecs is null (SQL Builder never ran)
    const state = buildBaseState({ plan, joinPlan, stepResults: [], querySpecs: null });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);

    const result = await node(state);

    expect(result.verificationReport!.passed).toBe(false);
    expect(result.verificationReport!.diagnosis).toContain('SQL Builder failed');
    expect(result.revisionTarget).toBe('sql_builder');
  });

  it('should target sql_builder when querySpecs exist but execution produced no results', async () => {
    const plan = buildAnalyticalPlan(1);
    const joinPlan = buildJoinPlanWithPaths(1);

    // There ARE query specs (SQL Builder ran) but execution failed to produce any results
    const querySpecs = [
      {
        stepId: 1,
        description: 'Analytical query',
        fullSql: 'SELECT revenue FROM sales',
        expectedColumns: ['revenue'],
        notes: '',
        measureDatasets: [],
        groupByColumns: [],
      },
    ];

    const state = buildBaseState({ plan, joinPlan, stepResults: [], querySpecs });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);

    const result = await node(state);

    expect(result.verificationReport!.passed).toBe(false);
    expect(result.revisionTarget).toBe('sql_builder');
  });

  it('should increment revisionCount when verification fails due to missing results', async () => {
    const plan = buildAnalyticalPlan(2);
    const joinPlan = buildJoinPlanWithPaths(1);
    const state = buildBaseState({
      plan,
      joinPlan,
      stepResults: [],
      querySpecs: null,
      revisionCount: 1,
    });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);

    const result = await node(state);

    expect(result.revisionCount).toBe(2);
  });

  it('should set revisionDiagnosis when verification fails due to missing results', async () => {
    const plan = buildAnalyticalPlan(2);
    const joinPlan = buildJoinPlanWithPaths(1);
    const state = buildBaseState({ plan, joinPlan, stepResults: [], querySpecs: null });

    const node = createVerifierNode(mockLlm, mockSandboxService, mockEmit, mockTracer, null);

    const result = await node(state);

    expect(result.revisionDiagnosis).toBeDefined();
    expect(typeof result.revisionDiagnosis).toBe('string');
    expect(result.revisionDiagnosis!.length).toBeGreaterThan(0);
  });
});
