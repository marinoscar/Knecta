/**
 * #564: a check that cannot be decided from the results is `not_checked`, not
 * a failure. The graph tests run the real graph with real nodes; only the LLM,
 * the warehouse, the sandbox, the join path resolver and Neo4j are mocked.
 */
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { DEFAULT_GUARD_SETTINGS } from '../../../common/schemas/settings.schema';
import { isFormulaOnlyCheck, reportOfLlmChecks } from '../nodes/verifier.node';
import { buildVerifierPrompt } from '../prompts/verifier.prompt';
import { buildExplainerPrompt } from '../prompts/explainer.prompt';
import { buildResultCaveats } from '../utils/result-caveats';
import type { VerificationCheck, VerificationReport } from '../types';

const MIXED_CHECK =
  'Verify the average_work_order_cost calculation uses its semantic-model expression and that costed-order counts reconcile with recorded total cost.';
const FORMULA_CHECK = 'Verify the average_work_order_cost calculation uses its semantic-model expression.';

const check = (name: string, outcome: unknown, extra: object = {}) => ({ name, outcome, message: `${name} message`, ...extra });
const REPORTED_MIX = [
  ...Array.from({ length: 6 }, (_, i) => check(`Data check ${i + 1}`, 'passed')),
  check('Semantic-model average_work_order_cost expression', 'not_checked'),
  check('Semantic-model downtime expression', 'not_checked'),
  check('Counts use distinct work orders', 'not_checked'),
];

describe('reportOfLlmChecks: the status is computed in code', () => {
  it('any failed is failed; the diagnosis holds the failed checks only', () => {
    const r = reportOfLlmChecks([check('a', 'passed'), check('b', 'not_checked'), check('c', 'failed')]);
    expect(r).toMatchObject({ status: 'failed', passed: false, diagnosis: 'c message', recommendedTarget: 'sql_builder' });
  });

  it('the reported mix is inconclusive, with no diagnosis and no target', () => {
    const r = reportOfLlmChecks(REPORTED_MIX);
    expect(r).toMatchObject({ status: 'inconclusive', passed: false, diagnosis: '', recommendedTarget: null });
    expect(r.checks.filter((c) => c.outcome === 'not_checked').every((c) => c.passed === false)).toBe(true);
  });

  it('all passed is passed; an empty list is inconclusive', () => {
    expect(reportOfLlmChecks([check('a', 'passed')]).status).toBe('passed');
    expect(reportOfLlmChecks([]).status).toBe('inconclusive');
  });

  it('reads the older shape, and treats what it cannot read as not checked', () => {
    const outcomeOf = (c: unknown) => reportOfLlmChecks([c]).checks[0].outcome;
    expect(outcomeOf({ name: 'a', passed: true })).toBe('passed');
    expect(outcomeOf({ name: 'a', passed: false })).toBe('failed');
    expect(outcomeOf(check('a', 'skipped', { passed: true }))).toBe('not_checked');
    expect(outcomeOf({ name: 'a' })).toBe('not_checked');
    expect(outcomeOf('text')).toBe('not_checked');
    // The outcome wins over the script's own verdict
    expect(outcomeOf(check('a', 'not_checked', { passed: true }))).toBe('not_checked');
  });
});

describe('formula checks', () => {
  it('drops a check only when it asks about nothing but the formula', () => {
    expect(isFormulaOnlyCheck(FORMULA_CHECK)).toBe(true);
    expect(isFormulaOnlyCheck('downtime_hours follows the ontology definition')).toBe(true);
    expect(isFormulaOnlyCheck(MIXED_CHECK)).toBe(false);
    expect(isFormulaOnlyCheck('Costs are non-negative')).toBe(false);
  });

  it('the prompt has the three outcomes, forbids constant failures and leaves the formula to code', () => {
    const prompt = buildVerifierPrompt({ acceptanceChecks: [MIXED_CHECK] } as any, []);
    expect(prompt).toContain(MIXED_CHECK);
    expect(prompt).toContain('"outcome": "passed" | "failed" | "not_checked"');
    expect(prompt).toContain('Never write a constant failing result');
    expect(prompt).toContain('is handled in code: do not check it');
  });
});

describe('caveats of checks that were not made', () => {
  const report = (names: string[], extra: Partial<VerificationReport> = {}): VerificationReport => ({
    status: 'inconclusive',
    passed: false,
    checks: names.map((name): VerificationCheck => ({ name, passed: false, outcome: 'not_checked', source: 'llm', message: '' })),
    diagnosis: '',
    recommendedTarget: null,
    ...extra,
  });

  it('names at most three and counts the rest, without calling it a failure or verified', () => {
    const caveats = buildResultCaveats([], report(['A', 'B', 'C', 'D', 'E']));
    expect(caveats).toEqual(['Some checks could not be made from the results, so they do not confirm the answer: A; B; C and 2 more.']);
    expect(caveats[0]).not.toMatch(/fail|verified/i);
  });

  it('a failed report also names them; one with its own diagnosis keeps the diagnosis', () => {
    expect(buildResultCaveats([], report(['A'], { status: 'failed', diagnosis: 'wrong total' }))).toEqual([
      'Verification found issues: wrong total',
      expect.stringContaining('could not be made from the results'),
    ]);
    const error = buildResultCaveats([], report(['error_bypass'], { diagnosis: 'the sandbox is down' }));
    expect(error).toHaveLength(1);
    expect(error[0]).toContain('the sandbox is down');
  });

  it('the Explainer prompt never shows such a check as a failure or a pass', () => {
    const plan = { intent: '', steps: [], ambiguities: [] } as any;
    const prompt = buildExplainerPrompt('q', plan, [], report(['A']), '', [], false, []);
    expect(prompt).toContain('- A: COULD NOT CHECK');
    expect(prompt).toContain('NOT FULLY CHECKED');
    expect(prompt).not.toContain('All checks passed');
  });
});

// ─── Graph ───

const SQL = "SELECT site, SUM(cost) / NULLIF(COUNT(DISTINCT order_id), 0) AS average_work_order_cost FROM ops.work_orders GROUP BY site";
const PLAN = {
  complexity: 'analytical',
  intent: 'Work order cost by site',
  metrics: ['average_work_order_cost'],
  dimensions: ['site'],
  timeWindow: null,
  filters: [],
  grain: 'per site',
  ambiguities: [],
  acceptanceChecks: [MIXED_CHECK, FORMULA_CHECK],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  steps: [
    { id: 1, description: 'Cost by site', strategy: 'sql', dependsOn: [], datasets: ['work_orders'], expectedOutput: 'site, cost', chartType: null, measureDatasets: ['work_orders'], groupByDatasets: ['work_orders'] },
  ],
};
const QUERIES = {
  queries: [
    { stepId: 1, description: 'Cost by site', fullSql: SQL, expectedColumns: ['site', 'average_work_order_cost'], notes: '', chart: null, relationshipsUsed: [], datasetsUsed: ['work_orders'], measureDatasets: ['work_orders'], groupByColumns: ['site'], reconcileSql: null },
  ],
};
const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

async function runGraph(stdouts: unknown[], opts: { expression?: string; guardOn?: boolean } = {}) {
  const structured: Record<string, unknown> = { create_plan: PLAN, generate_queries: QUERIES };
  const llm: any = {
    withStructuredOutput: jest.fn((_s: unknown, o: { name: string }) => ({
      invoke: jest.fn(async () => {
        if (!structured[o.name]) throw new Error(`unexpected structured call ${o.name}`);
        return { parsed: structured[o.name], raw };
      }),
    })),
    invoke: jest.fn(async () => ({ content: 'print(1)', ...raw })),
    bindTools: jest.fn(),
  };
  const executeCode = jest.fn();
  for (const s of stdouts) executeCode.mockResolvedValueOnce({ stdout: JSON.stringify(s), stderr: '', returnCode: 0, files: [] });
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, jest.fn());
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: {
      getTopology: jest.fn().mockResolvedValue({ datasets: ['work_orders'], edges: [] }),
      resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: ['work_orders'], bridgeDatasets: [], edges: [] } }),
    },
    discoveryService: {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockResolvedValue({
        data: { rowCount: 2, columns: ['site', 'average_work_order_cost'], rows: [['A', 10], ['B', 8]], truncated: false },
        timings,
      }),
    },
    sandboxService: { executeCode },
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'snowflake',
    emit: jest.fn(),
    tracer,
    webSearchTool: null,
    fastPath: false,
    guards: { ...DEFAULT_GUARD_SETTINGS, metricConformance: { enabled: opts.guardOn ?? true, repair: false } },
  } as any);
  const dataset = { name: 'work_orders', source: 'ops.work_orders', description: '', yaml: 'name: work_orders\nfields:\n  - name: site\n  - name: cost\n  - name: order_id\n', role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false };
  const expression = opts.expression ?? 'SUM(work_orders.cost) / NULLIF(COUNT(DISTINCT work_orders.order_id), 0)';
  const state: any = await graph.invoke({
    userQuestion: 'Work order cost by site',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'snowflake',
    contextPack: {
      datasets: [dataset],
      metrics: [{ name: 'average_work_order_cost', expression, expressions: {}, description: '', synonyms: [], aiContext: '', datasets: ['work_orders'], unresolved: false, matched: true }],
      relationships: [],
      valueMatches: [],
      verifiedExamples: [],
      warnings: [],
    },
  } as any);
  const purposes = tracer.getTraces().map((t: any) => t.purpose);
  const verifierPrompt = llm.invoke.mock.calls.map((c: any[]) => c[0]).find((m: any[]) => String(m[0].content).includes('Python code generator'))?.[1].content as string;
  return { state, purposes, verifierPrompt };
}

describe('the graph with undecidable checks', () => {
  it('the reported mix ends inconclusive with one pass through the pipeline', async () => {
    const { state, purposes, verifierPrompt } = await runGraph([{ passed: false, checks: REPORTED_MIX }]);
    expect(state.verificationReport.status).toBe('inconclusive');
    expect(state.revisionCount).toBe(0);
    expect(purposes.filter((p) => p === 'verification_code')).toHaveLength(1);
    expect(purposes).toHaveLength(4); // plan, SQL, verification code, narrative
    // The mixed check stays, the formula-only one is decided in code
    expect(verifierPrompt).toContain(MIXED_CHECK);
    expect(verifierPrompt).not.toContain(FORMULA_CHECK);
    expect(state.verificationReport.checks.find((c: any) => c.name === 'metric_conformance')).toMatchObject({ outcome: 'ok', source: 'code' });
    // Evidence and caveats
    const { evidence, caveats } = state.explainerOutput;
    expect(evidence.checks.filter((c: any) => c.outcome === 'not_checked')).toHaveLength(3);
    expect(evidence.checks.filter((c: any) => c.name === 'metric_conformance')).toHaveLength(1);
    expect(caveats.filter((c: string) => c.includes('could not be made'))).toHaveLength(1);
  });

  it('a check the data contradicts is failed and revises once', async () => {
    const { state, purposes } = await runGraph([
      { checks: [check('Total cost', 'failed'), check('Provenance', 'not_checked')] },
      { checks: [check('Total cost', 'passed')] },
    ]);
    expect(state.revisionCount).toBe(1);
    expect(state.revisionDiagnosis).toBe('Total cost message');
    expect(purposes.filter((p) => p === 'verification_code')).toHaveLength(2);
    expect(state.verificationReport.status).toBe('passed');
  });

  it('a metric computed differently is a finding with one caveat, never a failure', async () => {
    const { state } = await runGraph([{ checks: [check('Total cost', 'passed')] }], { expression: 'AVG(work_orders.cost)' });
    expect(state.verificationReport.status).toBe('passed');
    expect(state.revisionCount).toBe(0);
    const c = state.verificationReport.checks.find((x: any) => x.name === 'metric_conformance');
    expect(c.outcome).toBe('finding');
    expect(c.message).toContain('average_work_order_cost');
    expect(state.explainerOutput.metricConformance).toEqual({ checked: true, verbatim: 0, adapted: ['average_work_order_cost'] });
    expect(state.explainerOutput.caveats.filter((x: string) => x.includes('not applied as defined'))).toHaveLength(1);
  });

  it('with the conformance guard off no check is added and the formula check stays with the model', async () => {
    const { state, verifierPrompt } = await runGraph([{ checks: [check('Total cost', 'passed')] }], { guardOn: false });
    expect(state.verificationReport.checks.some((c: any) => c.name === 'metric_conformance')).toBe(false);
    expect(state.verificationReport.metricConformance).toBeUndefined();
    expect(verifierPrompt).toContain(FORMULA_CHECK);
  });
});
