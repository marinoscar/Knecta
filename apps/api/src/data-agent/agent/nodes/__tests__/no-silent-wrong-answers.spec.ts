/**
 * DA2.2 (#110) — no silent wrong answers.
 *
 *  A. Executor — a failing dry run repairs the FULL query (no added LIMIT), validates and
 *     runs it once, and a second failure fails the step with the database error (DA2.11:
 *     the dry run replaced the pilot query).
 *  B. SQL Builder → routing → Explainer — empty output executes no query and yields a
 *     "could not generate a query" answer.
 *  C. Planner — failure after one retry ends the run with an error and no plan.
 *  D. Verifier — passed / failed / skipped / inconclusive and their revision behaviour.
 *  E. Caveats — repair, verification status and truncation reach the Explainer prompt
 *     and its caveats.
 */

import { createExecutorNode, stripAddedLimit, stripSqlFences } from '../executor.node';
import { createSqlBuilderNode } from '../sql-builder.node';
import { createPlannerNode } from '../planner.node';
import { createVerifierNode } from '../verifier.node';
import { createExplainerNode } from '../explainer.node';
import { routeAfterPlanner, routeAfterSqlBuilder, routeAfterVerification } from '../../graph';
import { buildResultCaveats, verificationStatusOf } from '../../utils/result-caveats';
import { buildExplainerPrompt } from '../../prompts/explainer.prompt';
import { DataAgentStateType } from '../../state';
import { DataAgentTracer } from '../../utils/data-agent-tracer';
import type { ActivityOptions } from '../../utils/activity';
import { StubChatModel } from '../../utils/__tests__/stub-chat-model';
import { PlanArtifact, StepResult, VerificationReport } from '../../types';

// ─── Helpers ───

function buildBaseState(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'total revenue by region',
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

function buildTracer() {
  return {
    trace: jest.fn().mockImplementation(async (_meta: any, _msgs: any, fn: () => any) => ({
      response: await fn(),
    })),
  } as any;
}

/** The real tracer with activity on; `retries` reads the `llm_retry` details it sent. */
function realTracer(options: Partial<ActivityOptions> = {}) {
  const events: any[] = [];
  const tracer = new DataAgentTracer('msg-1', 'openai', 'stub', 0, (e) => events.push(e), undefined, { enabled: true, ...options });
  return { tracer, retries: () => events.filter((e) => e.kind === 'llm_retry').map((e) => ({ phase: e.phase, ...e.detail })) };
}

function buildPlan(overrides: Partial<PlanArtifact> = {}): PlanArtifact {
  return {
    complexity: 'analytical',
    intent: 'revenue by region',
    metrics: ['revenue'],
    dimensions: ['region'],
    timeWindow: null,
    filters: [],
    grain: 'per region',
    ambiguities: [],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    steps: [
      {
        id: 1,
        description: 'Revenue by region',
        strategy: 'sql',
        dependsOn: [],
        datasets: ['orders'],
        expectedOutput: 'region, revenue',
      },
    ],
    ...overrides,
  };
}

const FULL_SQL = 'SELECT region, SUM(amount) AS revenue FROM orders GROUP BY regin';
const REPAIRED_SQL = 'SELECT region, SUM(amount) AS revenue FROM orders GROUP BY region';

const querySpecs = [
  {
    stepId: 1,
    description: 'Revenue by region',
    fullSql: FULL_SQL,
    expectedColumns: ['region', 'revenue'],
    notes: '',
    measureDatasets: [],
    groupByColumns: [],
  },
];

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

function okResult(rowCount = 2, truncated = false) {
  return {
    data: {
      rowCount,
      columns: ['region', 'revenue'],
      rows: Array.from({ length: rowCount }, (_, i) => [`r${i}`, i]),
      truncated,
    },
    timings,
  };
}

const dryRunOk = { data: { ok: true }, timings };
const dryRunFails = (error: string) => ({ data: { ok: false, error }, timings });

function buildExecutor(llm: any, discoveryService: any) {
  return createExecutorNode(
    llm,
    { withStructuredOutput: jest.fn() },
    discoveryService,
    { executeCode: jest.fn() } as any,
    'conn-1',
    'testdb',
    jest.fn(),
    buildTracer(),
    null,
  );
}

// ─── A. Executor repair ───

describe('Executor — SQL repair of the full query', () => {
  it('repairs the full query after a failed dry run and the repaired query has no added LIMIT', async () => {
    const discoveryService = {
      validateQuery: jest
        .fn()
        .mockResolvedValueOnce(dryRunFails('column "regin" does not exist'))
        .mockResolvedValueOnce(dryRunOk),
      executeQuery: jest.fn().mockResolvedValueOnce(okResult()),
    };
    // The model adds a LIMIT anyway; it must be removed
    const llm = { invoke: jest.fn().mockResolvedValue({ content: `\`\`\`sql\n${REPAIRED_SQL} LIMIT 10;\n\`\`\`` }) };

    const node = buildExecutor(llm, discoveryService);
    const result = await node(buildBaseState({ plan: buildPlan(), querySpecs }));

    // The repair prompt was built from the full SQL
    const repairPrompt: string = llm.invoke.mock.calls[0][0][1].content;
    expect(repairPrompt).toContain(FULL_SQL);
    expect(repairPrompt).toContain('Do NOT reduce the size of the result set');

    // The repaired SQL is dry-run, then run exactly once with the full row cap
    expect(discoveryService.validateQuery).toHaveBeenNthCalledWith(2, 'conn-1', REPAIRED_SQL, 'testdb');
    expect(discoveryService.executeQuery).toHaveBeenCalledTimes(1);
    const [, executedSql, maxRows] = discoveryService.executeQuery.mock.calls[0];
    expect(executedSql).toBe(REPAIRED_SQL);
    expect(executedSql).not.toMatch(/LIMIT/i);
    expect(maxRows).toBe(500);

    const step = result.stepResults![0];
    expect(step.error).toBeUndefined();
    expect(step.repaired).toBe(true);
    expect(step.originalSql).toBe(FULL_SQL);
    expect(step.repairedSql).toBe(REPAIRED_SQL);
    expect(step.sqlResult?.rowCount).toBe(2);
  });

  it('fails the step with the database error when the repaired query fails its dry run again', async () => {
    const discoveryService = {
      validateQuery: jest
        .fn()
        .mockResolvedValueOnce(dryRunFails('column "regin" does not exist'))
        .mockResolvedValueOnce(dryRunFails('relation "orders" does not exist')),
      executeQuery: jest.fn(),
    };
    const llm = { invoke: jest.fn().mockResolvedValue({ content: REPAIRED_SQL }) };

    const node = buildExecutor(llm, discoveryService);
    const result = await node(buildBaseState({ plan: buildPlan(), querySpecs }));

    // One repair per step: one LLM call, and nothing runs unvalidated
    expect(llm.invoke).toHaveBeenCalledTimes(1);
    expect(discoveryService.executeQuery).not.toHaveBeenCalled();
    const step = result.stepResults![0];
    expect(step.error).toBe('SQL Error: relation "orders" does not exist');
    expect(step.sqlResult).toBeUndefined();
    expect(step.repaired).toBe(true);
    expect(step.repairedSql).toBe(REPAIRED_SQL);
  });

  it('fails the step with the dry-run error when the repair call itself fails', async () => {
    const discoveryService = {
      validateQuery: jest.fn().mockResolvedValueOnce(dryRunFails('column "regin" does not exist')),
      executeQuery: jest.fn(),
    };
    const llm = { invoke: jest.fn().mockRejectedValue(new Error('LLM down')) };

    const node = buildExecutor(llm, discoveryService);
    const result = await node(buildBaseState({ plan: buildPlan(), querySpecs }));

    expect(discoveryService.executeQuery).not.toHaveBeenCalled();
    expect(result.stepResults![0].error).toBe('SQL Error: column "regin" does not exist');
    expect(result.stepResults![0].repaired).toBeUndefined();
  });

  it('takes truncation from the driver (more rows existed than the cap)', async () => {
    const truncated = {
      validateQuery: jest.fn().mockResolvedValue(dryRunOk),
      executeQuery: jest.fn().mockResolvedValueOnce(okResult(500, true)),
    };
    const result = await buildExecutor({ invoke: jest.fn() }, truncated)(buildBaseState({ plan: buildPlan(), querySpecs }));
    expect(result.stepResults![0].sqlResult).toEqual(
      expect.objectContaining({ rowCount: 500, truncated: true, rowCap: 500 }),
    );

    // Exactly 500 rows and nothing more: not truncated
    const exact = {
      validateQuery: jest.fn().mockResolvedValue(dryRunOk),
      executeQuery: jest.fn().mockResolvedValueOnce(okResult(500, false)),
    };
    const exactResult = await buildExecutor({ invoke: jest.fn() }, exact)(buildBaseState({ plan: buildPlan(), querySpecs }));
    expect(exactResult.stepResults![0].sqlResult).toEqual(expect.objectContaining({ rowCount: 500, truncated: false }));
  });

  describe('stripAddedLimit / stripSqlFences', () => {
    it('removes a trailing LIMIT the original did not have', () => {
      expect(stripAddedLimit('SELECT * FROM t', 'SELECT * FROM t LIMIT 100')).toBe('SELECT * FROM t');
      expect(stripAddedLimit('SELECT * FROM t', 'SELECT * FROM t\nLIMIT 10 OFFSET 5;')).toBe('SELECT * FROM t');
    });

    it('keeps a LIMIT that the original already had', () => {
      expect(stripAddedLimit('SELECT * FROM t ORDER BY x LIMIT 5', 'SELECT * FROM t ORDER BY y LIMIT 5')).toBe(
        'SELECT * FROM t ORDER BY y LIMIT 5',
      );
    });

    it('strips markdown fences', () => {
      expect(stripSqlFences('```sql\nSELECT 1\n```')).toBe('SELECT 1');
      expect(stripSqlFences('SELECT 1')).toBe('SELECT 1');
    });
  });
});

// ─── B. SQL Builder failure executes no query ───

describe('SQL Builder failure — no query is executed', () => {
  it('empty structured output executes no query and yields a "could not generate a query" answer', async () => {
    const structuredInvoke = jest.fn().mockResolvedValue({ parsed: { queries: [] }, raw: {} });
    const sqlLlm = { withStructuredOutput: jest.fn().mockReturnValue({ invoke: structuredInvoke }) };
    const sqlBuilder = createSqlBuilderNode(
      sqlLlm,
      { getDatasetsByNames: jest.fn().mockResolvedValue([]) } as any,
      'ont-1',
      'postgresql',
      jest.fn(),
      buildTracer(),
      null,
    );

    const joinPlan = {
      relevantDatasets: [{ name: 'orders', description: '', source: 'public.orders', yaml: 'name: orders' }],
      joinPaths: [],
      notes: '',
    };
    let state = buildBaseState({ plan: buildPlan(), joinPlan });
    state = { ...state, ...(await sqlBuilder(state)) } as DataAgentStateType;

    // Retried once, no fallback query
    expect(structuredInvoke).toHaveBeenCalledTimes(2);
    expect(state.querySpecs).toEqual([]);
    expect(state.cannotAnswer?.reason).toBe('sql_generation_failed');

    // The graph routes to the Explainer, never the Executor
    expect(routeAfterSqlBuilder(state)).toBe('explainer');

    const explainerLlm = { invoke: jest.fn() };
    const explainer = createExplainerNode(explainerLlm, {} as any, jest.fn(), buildTracer(), null);
    const out = await explainer(state);

    expect(explainerLlm.invoke).not.toHaveBeenCalled();
    expect(out.explainerOutput!.narrative).toContain('could not generate a query');
    expect(out.explainerOutput!.narrative).toContain('no data was queried');
    expect(out.explainerOutput!.caveats.join(' ')).toContain('No query could be generated');
  });
});

// ─── C. Planner failure ───

describe('Planner failure — no invented plan', () => {
  function buildPlannerLlm(invoke: jest.Mock) {
    return { withStructuredOutput: jest.fn().mockReturnValue({ invoke }) };
  }

  it('ends the run with an error and no plan after one retry', async () => {
    const invoke = jest.fn().mockRejectedValue(new Error('provider timeout'));
    const emit = jest.fn();
    const node = createPlannerNode(buildPlannerLlm(invoke), emit, buildTracer(), null);

    const result = await node(buildBaseState());

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.plan).toBeNull();
    expect(result.error).toBe('Planning failed: provider timeout');
    expect(emit.mock.calls.some((c: any[]) => c[0].type === 'phase_artifact')).toBe(false);
    // The graph ends the run instead of continuing with a plan
    expect(routeAfterPlanner({ ...buildBaseState(), ...result } as DataAgentStateType)).toBe('__end__');
  });

  it('treats a null parsed plan as a failure', async () => {
    const invoke = jest.fn().mockResolvedValue({ parsed: null, raw: {} });
    const node = createPlannerNode(buildPlannerLlm(invoke), jest.fn(), buildTracer(), null);

    const result = await node(buildBaseState());

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.plan).toBeNull();
    expect(result.error).toContain('Planning failed');
  });

  it('uses the plan from the retry when the first attempt fails', async () => {
    const plan = buildPlan();
    const invoke = jest
      .fn()
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValueOnce({ parsed: plan, raw: {} });
    const node = createPlannerNode(buildPlannerLlm(invoke), jest.fn(), buildTracer(), null);

    const result = await node(buildBaseState());

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.plan).toEqual(plan);
    expect(result.error).toBeUndefined();
  });
});

// ─── D. Verifier statuses ───

describe('Second tries of a node are visible, and a stopped request is aborted (DA6.2, #846)', () => {
  it('the Planner shows its second try as llm_retry invalid_output', async () => {
    const { tracer, retries } = realTracer();
    const invoke = jest.fn().mockResolvedValue({ parsed: null, raw: {} });
    const result = await createPlannerNode({ withStructuredOutput: () => ({ invoke }) }, jest.fn(), tracer, null)(buildBaseState());
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.plan).toBeNull();
    expect(retries()).toEqual([{ phase: 'planner', callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'invalid_output' }]);
  });

  it('the SQL Builder shows its second try as llm_retry invalid_output', async () => {
    const { tracer, retries } = realTracer();
    const invoke = jest.fn().mockResolvedValue({ parsed: null, raw: {} });
    const node = createSqlBuilderNode(
      { withStructuredOutput: () => ({ invoke }) },
      { getDatasetsByNames: jest.fn().mockResolvedValue([]) } as any,
      'ont-1',
      'postgresql',
      jest.fn(),
      tracer,
      null,
    );
    const joinPlan = {
      relevantDatasets: [{ name: 'orders', description: '', source: 'public.orders', yaml: 'name: orders' }],
      joinPaths: [],
      notes: '',
    };
    const result = await node(buildBaseState({ plan: buildPlan(), joinPlan }));
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.cannotAnswer).toMatchObject({ reason: 'sql_generation_failed' });
    expect(retries()).toEqual([{ phase: 'sql_builder', callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'invalid_output' }]);
  });

  it('the Planner does not ask again after a timeout: the tracer already did', async () => {
    const { tracer, retries } = realTracer({ callMaxMs: 40, maxRetries: 1 });
    const model = new StubChatModel({ replies: {}, hang: true });
    await createPlannerNode(model, jest.fn(), tracer, null)(buildBaseState());
    expect(model.requests.generate + model.requests.stream).toBe(2);
    expect(retries().map((r) => r.reason)).toEqual(['total_timeout']);
  });

  it("the Verifier's call, which used to ignore the signal, is aborted on timeout", async () => {
    const { tracer } = realTracer({ callTimeoutMs: 40 });
    const model = new StubChatModel({ replies: {}, hang: true });
    const node = createVerifierNode(model, { executeCode: jest.fn() } as any, jest.fn(), tracer, null);
    const result = await node(
      buildBaseState({
        plan: buildPlan({ acceptanceChecks: ['Revenue values are positive'] }),
        stepResults: [
          { stepId: 1, description: 'Revenue', strategy: 'sql', sqlResult: { rowCount: 1, columns: ['region', 'revenue'], data: '' } },
        ],
        querySpecs,
        resultData: { 1: { columns: ['region', 'revenue'], rows: [['A', 1]], rowCount: 1, truncated: false } },
      }),
    );
    expect(model.requests.generate).toBe(1);
    expect(model.aborted).toBe(1);
    expect(result.verificationReport!.status).toBe('inconclusive');
  });
});

describe('Verifier — status and routing', () => {
  const stepResults: StepResult[] = [
    {
      stepId: 1,
      description: 'Revenue by region',
      strategy: 'sql',
      sqlResult: { rowCount: 2, columns: ['region', 'revenue'], data: 'region | revenue\n--- | ---\nA | 1' },
    },
  ];
  // Analytical plan with joins: verification really runs
  const joinPlan = {
    relevantDatasets: [],
    joinPaths: [
      {
        datasets: ['orders', 'regions'],
        edges: [{ fromDataset: 'orders', toDataset: 'regions', fromColumns: ['region_id'], toColumns: ['id'], relationshipName: 'r' }],
      },
    ],
    notes: '',
  };

  async function runVerifier(opts: { code?: string; stdout?: string; invokeError?: Error; plan?: PlanArtifact }) {
    const llm = {
      invoke: opts.invokeError
        ? jest.fn().mockRejectedValue(opts.invokeError)
        : jest.fn().mockResolvedValue({ content: opts.code ?? 'print(1)' }),
    };
    const sandbox = { executeCode: jest.fn().mockResolvedValue({ stdout: opts.stdout ?? '', stderr: '', returnCode: 0 }) };
    const node = createVerifierNode(llm, sandbox as any, jest.fn(), buildTracer(), null);
    // DA2.8: the LLM-written Python only evaluates acceptance checks the code checks do not cover
    const state = buildBaseState({
      plan: opts.plan ?? buildPlan({ acceptanceChecks: ['Revenue values are positive'] }),
      joinPlan,
      stepResults,
      querySpecs,
      resultData: { 1: { columns: ['region', 'revenue'], rows: [['A', 1], ['B', 2]], rowCount: 2, truncated: false } },
    });
    const result = await node(state);
    return { result, state: { ...state, ...result } as DataAgentStateType, llm, sandbox };
  }

  it('passed: checks ran and passed; no revision', async () => {
    const { result, state } = await runVerifier({
      stdout: '{"passed": true, "checks": [{"name": "grain", "passed": true, "message": "ok"}]}',
    });
    expect(result.verificationReport!.status).toBe('passed');
    expect(result.verificationReport!.passed).toBe(true);
    expect(result.revisionCount).toBeUndefined();
    expect(routeAfterVerification(state)).toBe('explainer');
  });

  it('failed: a check failed; revision is triggered', async () => {
    const { result, state } = await runVerifier({
      stdout: '{"passed": false, "checks": [{"name": "grain", "passed": false, "message": "duplicate rows"}]}',
    });
    expect(result.verificationReport!.status).toBe('failed');
    expect(result.verificationReport!.passed).toBe(false);
    expect(result.revisionCount).toBe(1);
    expect(result.revisionDiagnosis).toContain('duplicate rows');
    expect(routeAfterVerification(state)).toBe('sql_builder');
  });

  it('simple tier: code checks run, no LLM call, no bypass (DA2.8)', async () => {
    const { result, state, llm, sandbox } = await runVerifier({
      plan: buildPlan({ complexity: 'simple', acceptanceChecks: ['Revenue values are positive'] }),
    });
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(sandbox.executeCode).not.toHaveBeenCalled();
    expect(result.verificationReport!.status).toBe('passed');
    expect(result.verificationReport!.checks.every((c) => c.source === 'code')).toBe(true);
    expect(result.verificationReport!.checks.map((c) => c.name)).not.toContain('simple_query_bypass');
    expect(result.revisionCount).toBeUndefined();
    expect(routeAfterVerification(state)).toBe('explainer');
  });

  it('inconclusive: unparseable output; no revision', async () => {
    const { result, state } = await runVerifier({ stdout: 'Traceback: something broke' });
    expect(result.verificationReport!.status).toBe('inconclusive');
    expect(result.verificationReport!.passed).toBe(false);
    expect(result.revisionCount).toBeUndefined();
    expect(routeAfterVerification(state)).toBe('explainer');
  });

  it('inconclusive: JSON without a passed field', async () => {
    const { result } = await runVerifier({ stdout: '42' });
    expect(result.verificationReport!.status).toBe('inconclusive');
  });

  it('inconclusive: no code generated; no revision', async () => {
    const { result, state } = await runVerifier({ code: '' });
    expect(result.verificationReport!.status).toBe('inconclusive');
    expect(result.verificationReport!.checks.map((c) => c.name)).toContain('no_code');
    expect(result.revisionCount).toBeUndefined();
    expect(routeAfterVerification(state)).toBe('explainer');
  });

  it('inconclusive: the node throws; no revision', async () => {
    const { result, state } = await runVerifier({ invokeError: new Error('LLM down') });
    expect(result.verificationReport!.status).toBe('inconclusive');
    expect(result.verificationReport!.checks.map((c) => c.message).join(' ')).toContain('LLM down');
    expect(result.revisionCount).toBeUndefined();
    expect(routeAfterVerification(state)).toBe('explainer');
  });
});

// ─── E. Caveats ───

describe('Caveats — repair, verification status and truncation', () => {
  const report = (status: VerificationReport['status'], diagnosis = ''): VerificationReport => ({
    status,
    passed: status === 'passed',
    checks: [],
    diagnosis,
    recommendedTarget: null,
  });

  it('states a repair, truncation at the row cap and rows not shown', () => {
    const caveats = buildResultCaveats(
      [
        {
          stepId: 1,
          description: 'x',
          strategy: 'sql',
          repaired: true,
          originalSql: 'a',
          repairedSql: 'b',
          sqlResult: { rowCount: 500, columns: [], data: '', truncated: true, rowCap: 500 },
        },
      ],
      report('passed'),
    );
    expect(caveats.join('\n')).toMatch(/Step 1: the generated SQL failed and was repaired/);
    expect(caveats.join('\n')).toMatch(/showing the first 500 rows/);
    expect(caveats.join('\n')).toMatch(/first 100 of 500 rows/);
  });

  it('states skipped, inconclusive and failed verification; nothing for passed', () => {
    expect(buildResultCaveats([], report('passed'))).toEqual([]);
    expect(buildResultCaveats([], report('skipped'))[0]).toMatch(/not verified.*skipped/);
    expect(buildResultCaveats([], report('inconclusive', 'parse error'))[0]).toMatch(/not verified.*parse error/);
    expect(buildResultCaveats([], report('failed', 'duplicates'))[0]).toMatch(/Verification found issues: duplicates/);
  });

  it('maps stored reports without a status from the boolean', () => {
    expect(verificationStatusOf({ passed: true })).toBe('passed');
    expect(verificationStatusOf({ passed: false })).toBe('failed');
    expect(verificationStatusOf(null)).toBeNull();
  });

  it('passes the caveats into the Explainer prompt so the narrative does not claim more than was checked', () => {
    const prompt = buildExplainerPrompt(
      'q',
      buildPlan(),
      [],
      report('skipped'),
      '',
      [],
      false,
      ['The results were not verified: verification is skipped for simple queries.'],
    );
    expect(prompt).toContain('NOT VERIFIED');
    expect(prompt).toContain('Limitations (you MUST state these in your answer)');
    expect(prompt).toContain('The results were not verified');
    expect(prompt).toContain('Do not call the results verified unless verification passed');
  });

  it('Explainer output caveats include the repair and the skipped verification', async () => {
    const llm = { invoke: jest.fn().mockResolvedValue({ content: 'Revenue is 3.' }) };
    const explainer = createExplainerNode(llm, {} as any, jest.fn(), buildTracer(), null);
    const out = await explainer(
      buildBaseState({
        plan: buildPlan({ complexity: 'simple' }),
        stepResults: [
          {
            stepId: 1,
            description: 'x',
            strategy: 'sql',
            repaired: true,
            sqlResult: { rowCount: 2, columns: ['a'], data: 'a\n---\n1' },
          },
        ],
        verificationReport: report('skipped'),
      }),
    );
    const caveats = out.explainerOutput!.caveats.join('\n');
    expect(caveats).toMatch(/repaired automatically/);
    expect(caveats).toMatch(/not verified/);
    const systemPrompt: string = llm.invoke.mock.calls[0][0][0].content;
    expect(systemPrompt).toMatch(/repaired automatically/);
  });
});

describe('Caveats — code check findings (DA2.8)', () => {
  it('reports findings except truncation, which the step result already states', () => {
    const report: VerificationReport = {
      status: 'passed',
      passed: true,
      checks: [
        { name: 'row_count', passed: true, outcome: 'finding', source: 'code', message: 'Step 1: The query returned no rows.' },
        { name: 'truncated', passed: true, outcome: 'finding', source: 'code', message: 'Step 1: cap' },
        { name: 'grain', passed: true, outcome: 'ok', source: 'code', message: 'Step 1: unique' },
      ],
      diagnosis: '',
      recommendedTarget: null,
    };
    expect(buildResultCaveats([], report)).toEqual(['Step 1: The query returned no rows.']);
  });
});
