/**
 * DA2.8: fan-out guard (grounding classification, SQL Builder pattern) and the
 * code checks in the Executor and Verifier.
 */
import { groundStep, classifyStepFanOut } from '../grounding.node';
import { createExecutorNode } from '../executor.node';
import { createVerifierNode, uncoveredAcceptanceChecks, buildResultFilesPrelude } from '../verifier.node';
import { normalizeQuerySpecs } from '../sql-builder.node';
import { buildSqlBuilderPrompt, buildFanOutPatternSection } from '../../prompts/sql-builder.prompt';
import { routeAfterVerification } from '../../graph';
import type { GroundedStep, JoinPlanArtifact, PlanArtifact, PlanStep } from '../../types';
import type { JoinTreeEdge } from '../../../../ontologies/join-paths/join-path-resolver';

const edge = (name: string, many: string, one: string): JoinTreeEdge => ({
  relationshipName: name,
  fromDataset: many,
  toDataset: one,
  fromColumns: [`${one}_id`],
  toColumns: [`${one}_id`],
});

const tracer = {
  trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })),
} as any;

function plan(overrides: Partial<PlanArtifact> = {}): PlanArtifact {
  return {
    complexity: 'analytical',
    intent: 'x',
    metrics: [],
    dimensions: [],
    timeWindow: null,
    filters: [],
    grain: 'per store',
    ambiguities: [],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    steps: [{ id: 1, description: 'Shipping and revenue per store', strategy: 'sql', dependsOn: [], datasets: ['orders', 'order_items', 'stores'], expectedOutput: 'x' }],
    ...overrides,
  };
}

function groundedStep(fanOut: GroundedStep['fanOut']): GroundedStep {
  return {
    stepId: 1,
    strategy: 'sql',
    datasets: ['orders', 'order_items', 'stores'],
    bridgeDatasets: [],
    status: 'ok',
    tree: {
      datasets: ['orders', 'order_items', 'stores'],
      bridgeDatasets: [],
      edges: [edge('items_order', 'order_items', 'orders'), edge('orders_store', 'orders', 'stores')],
    },
    alternatives: [],
    droppedDatasets: [],
    warnings: [],
    fanOut,
  };
}

describe('grounding: fan-out classification', () => {
  const resolver = {
    getTopology: jest.fn(),
    resolve: jest.fn().mockResolvedValue({
      status: 'ok',
      tree: {
        datasets: ['orders', 'order_items', 'stores'],
        bridgeDatasets: [],
        edges: [edge('items_order', 'order_items', 'orders'), edge('orders_store', 'orders', 'stores')],
      },
    }),
  };
  const resolveName = (n: string) => (['orders', 'order_items', 'stores'].includes(n.toLowerCase()) ? n.toLowerCase() : null);

  it('classifies the step from its measure datasets and warns the SQL Builder', async () => {
    const step: PlanStep = { ...plan().steps[0], measureDatasets: ['ORDERS', 'order_items'], groupByDatasets: ['stores'] };
    const g = await groundStep(step, resolveName, resolver, 'ont');
    expect(g.fanOut?.classification).toBe('fan_out');
    expect(g.fanOut?.measureDatasets).toEqual(['orders', 'order_items']);
    expect(g.warnings.join(' ')).toContain('Fan-out risk (fan_out)');
  });

  it('is safe when only the many side is measured', async () => {
    const step: PlanStep = { ...plan().steps[0], measureDatasets: ['order_items'] };
    const g = await groundStep(step, resolveName, resolver, 'ont');
    expect(g.fanOut?.classification).toBe('safe');
    expect(g.warnings.join(' ')).not.toContain('Fan-out risk');
  });

  it('uses the resolver service labelDirections when it has one', async () => {
    const labelDirections = jest.fn().mockReturnValue({ measureDataset: 'orders', edges: [], fanOutRisk: false });
    const step: PlanStep = { ...plan().steps[0], measureDatasets: ['orders'] };
    await groundStep(step, resolveName, { ...resolver, labelDirections }, 'ont');
    expect(labelDirections).toHaveBeenCalled();
  });

  it('takes the worst classification across join alternatives', () => {
    const g: GroundedStep = {
      ...groundedStep(undefined),
      status: 'ambiguous',
      tree: null,
      alternatives: [
        { datasets: ['orders', 'stores'], bridgeDatasets: [], edges: [edge('orders_store', 'orders', 'stores')] },
        { datasets: ['orders', 'order_items'], bridgeDatasets: [], edges: [edge('items_order', 'order_items', 'orders')] },
      ],
    };
    const r = classifyStepFanOut(g, ['orders']);
    expect(r.classification).toBe('fan_out');
    expect(r.reasons.some((x) => x.startsWith('Alternative B'))).toBe(true);
  });
});

describe('SQL Builder: required CTE pattern', () => {
  const joinPlan = (fanOut: GroundedStep['fanOut']): JoinPlanArtifact => ({
    version: 2,
    relevantDatasets: [],
    joinPaths: [],
    notes: '',
    steps: [groundedStep(fanOut)],
  });

  it('requires the pre-aggregation pattern with a worked example when a step is not safe', () => {
    for (const classification of ['fan_out', 'multi_fact'] as const) {
      const prompt = buildSqlBuilderPrompt(plan(), joinPlan({ classification, measureDatasets: ['orders'], reasons: [] }), 'postgresql', null);
      expect(prompt).toContain('REQUIRED: Pre-aggregate Before Joining');
      expect(prompt).toContain(`Step 1 (${classification}`);
      expect(prompt).toContain('WITH ship AS');
      expect(prompt).toContain('reconcileSql');
      expect(prompt).toContain(`Fan-out classification: ${classification}`);
    }
  });

  it('does not add the pattern when every step is safe', () => {
    const prompt = buildSqlBuilderPrompt(plan(), joinPlan({ classification: 'safe', measureDatasets: ['order_items'], reasons: [] }), 'postgresql', null);
    expect(prompt).not.toContain('REQUIRED: Pre-aggregate');
    expect(buildFanOutPatternSection([groundedStep(undefined)])).toBe('');
  });

  it('normalizes the builder output fields', () => {
    const [spec] = normalizeQuerySpecs([{ stepId: 1, fullSql: 'x', reconcileSql: '  ', groupByColumns: ['a'] }]);
    expect(spec.measureDatasets).toEqual([]);
    expect(spec.groupByColumns).toEqual(['a']);
    expect(spec.reconcileSql).toBeUndefined();
    expect(normalizeQuerySpecs([{ stepId: 1, reconcileSql: 'SELECT 1' }])[0].reconcileSql).toBe('SELECT 1');
  });
});

describe('Executor: structured result and reconcile query', () => {
  const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

  function run(fanOut: GroundedStep['fanOut'], reconcileSql?: string) {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
      executeQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { columns: ['store_name', 'shipping_total'], rows: [['A', 30], ['B', 20]], rowCount: 2, truncated: false }, timings })
        .mockResolvedValueOnce({ data: { columns: ['shipping_total'], rows: [[25]], rowCount: 1, truncated: false }, timings }),
    };
    const node = createExecutorNode({ invoke: jest.fn() }, {}, discovery as any, { executeCode: jest.fn() } as any, 'conn', 'db', jest.fn(), tracer);
    const state = {
      plan: plan(),
      querySpecs: [{ stepId: 1, description: 'x', fullSql: 'SELECT 1', expectedColumns: [], notes: '', measureDatasets: ['orders'], groupByColumns: ['store_name'], reconcileSql }],
      joinPlan: { version: 2, relevantDatasets: [], joinPaths: [], notes: '', steps: [groundedStep(fanOut)] },
      stepResults: null,
      databaseType: 'postgresql',
    } as any;
    return { result: node(state), discovery };
  }

  it('keeps columns and rows in state and runs reconcileSql for a risky step', async () => {
    const { result, discovery } = run({ classification: 'fan_out', measureDatasets: ['orders'], reasons: [] }, 'SELECT SUM(shipping_cost) AS shipping_total FROM orders');
    const r = await result;
    expect(r.resultData![1]).toEqual({ columns: ['store_name', 'shipping_total'], rows: [['A', 30], ['B', 20]], rowCount: 2, truncated: false });
    expect(discovery.executeQuery).toHaveBeenCalledTimes(2);
    expect(r.stepResults![0].reconcile).toEqual({ sql: 'SELECT SUM(shipping_cost) AS shipping_total FROM orders', columns: ['shipping_total'], row: [25] });
  });

  it('does not run a reconcile query for a safe step', async () => {
    const { result, discovery } = run({ classification: 'safe', measureDatasets: ['order_items'], reasons: [] }, 'SELECT 1');
    const r = await result;
    expect(discovery.executeQuery).toHaveBeenCalledTimes(1);
    expect(r.stepResults![0].reconcile).toBeUndefined();
  });
});

describe('Verifier: code checks route to the SQL Builder', () => {
  function verify(opts: { fanOut?: GroundedStep['fanOut']; rows: unknown[][]; reconcileRow?: unknown[]; planOverrides?: Partial<PlanArtifact>; stdout?: string }) {
    const llm = { invoke: jest.fn().mockResolvedValue({ content: 'print(1)' }) };
    const sandbox = { executeCode: jest.fn().mockResolvedValue({ stdout: opts.stdout ?? '{"checks": [{"name": "Shipping totals", "outcome": "passed", "message": "ok"}]}', stderr: '', returnCode: 0, files: [] }) };
    const node = createVerifierNode(llm, sandbox as any, jest.fn(), tracer, null);
    const state = {
      plan: plan(opts.planOverrides),
      joinPlan: { version: 2, relevantDatasets: [], joinPaths: [], notes: '', steps: [groundedStep(opts.fanOut ?? { classification: 'safe', measureDatasets: [], reasons: [] })] },
      querySpecs: [{ stepId: 1, description: 'x', fullSql: 'SELECT', expectedColumns: [], notes: '', measureDatasets: ['orders'], groupByColumns: ['store_name'] }],
      stepResults: [
        {
          stepId: 1,
          description: 'x',
          strategy: 'sql',
          sqlResult: { rowCount: opts.rows.length, columns: ['store_name', 'shipping_total'], data: 'store_name | shipping_total' },
          ...(opts.reconcileRow ? { reconcile: { sql: 'r', columns: ['shipping_total'], row: opts.reconcileRow } } : {}),
        },
      ],
      resultData: { 1: { columns: ['store_name', 'shipping_total'], rows: opts.rows, rowCount: opts.rows.length, truncated: false } },
      revisionCount: 0,
    } as any;
    return { promise: node(state), llm, sandbox, state };
  }

  it('a multiplied total fails fan_out_reconcile and routes to the SQL Builder', async () => {
    const { promise, llm, state } = verify({
      fanOut: { classification: 'fan_out', measureDatasets: ['orders'], reasons: [] },
      rows: [['A', 60], ['B', 40]],
      reconcileRow: [50],
    });
    const result = await promise;
    expect(result.verificationReport!.status).toBe('failed');
    expect(result.revisionDiagnosis).toContain('Fan-out check failed');
    expect(result.revisionDiagnosis).toContain('2.00x');
    expect(result.revisionTarget).toBe('sql_builder');
    expect(routeAfterVerification({ ...state, ...result })).toBe('sql_builder');
    expect(llm.invoke).not.toHaveBeenCalled();
  });

  it('a duplicated group fails grain', async () => {
    const result = await verify({ rows: [['A', 1], ['A', 2]] }).promise;
    expect(result.verificationReport!.status).toBe('failed');
    expect(result.revisionDiagnosis).toContain('Grain check failed');
  });

  it('matching totals pass', async () => {
    const result = await verify({
      fanOut: { classification: 'multi_fact', measureDatasets: ['orders'], reasons: [] },
      rows: [['A', 30], ['B', 20]],
      reconcileRow: [50],
      planOverrides: { complexity: 'simple' },
    }).promise;
    expect(result.verificationReport!.status).toBe('passed');
    expect(result.verificationReport!.checks.find((c) => c.name === 'fan_out_reconcile')!.outcome).toBe('ok');
  });

  it('analytical tier: the LLM checks only uncovered acceptance checks, with the full result as a file', async () => {
    const { promise, llm, sandbox } = verify({
      rows: [['A', 30], ['B', 20]],
      planOverrides: { acceptanceChecks: ['No duplicate stores', 'Row count > 0', 'Shipping totals are non-negative'] },
    });
    const result = await promise;
    expect(llm.invoke).toHaveBeenCalledTimes(1);
    const prompt = llm.invoke.mock.calls[0][0][1].content as string;
    expect(prompt).toContain('Shipping totals are non-negative');
    expect(prompt).not.toContain('No duplicate stores');
    expect(prompt).toContain('RESULT_FILES[1]');
    const code = sandbox.executeCode.mock.calls[0][0] as string;
    expect(code).toContain('RESULT_FILES = {}');
    expect(code.endsWith('print(1)')).toBe(true);
    expect(result.verificationReport!.status).toBe('passed');
    expect(result.verificationReport!.checks.some((c) => c.source === 'code')).toBe(true);
  });

  it('analytical tier with only covered acceptance checks makes no LLM call', async () => {
    const { promise, llm } = verify({ rows: [['A', 1]], planOverrides: { acceptanceChecks: ['One row per store', 'No NULL store keys'] } });
    await promise;
    expect(llm.invoke).not.toHaveBeenCalled();
  });
});

describe('verifier helpers', () => {
  it('uncoveredAcceptanceChecks drops what the code checks decide', () => {
    expect(
      uncoveredAcceptanceChecks([
        'Row count > 0',
        'Each store appears once (unique)',
        'No double counting from the join',
        'NULL values in group keys are rare',
        'Revenue is between 0 and 1e9',
      ]),
    ).toEqual(['Revenue is between 0 and 1e9']);
  });

  it('the prelude embeds every row of each step, bigint included', () => {
    const prelude = buildResultFilesPrelude({ 2: { columns: ['n'], rows: [[BigInt(7)]], rowCount: 1, truncated: false } });
    const b64 = /2: '([^']+)'/.exec(prelude)![1];
    expect(JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))).toEqual({ columns: ['n'], rows: [['7']] });
  });
});

describe('message metadata', () => {
  it('fanOutSummary lists the classification per step', () => {
    const { fanOutSummary } = jest.requireActual('../../agent.service');
    expect(fanOutSummary({ version: 2, relevantDatasets: [], joinPaths: [], notes: '', steps: [groundedStep({ classification: 'multi_fact', measureDatasets: ['a', 'b'], reasons: ['r'] })] })).toEqual([
      { stepId: 1, classification: 'multi_fact', measureDatasets: ['a', 'b'], reasons: ['r'] },
    ]);
    expect(fanOutSummary(null)).toBeUndefined();
  });
});
