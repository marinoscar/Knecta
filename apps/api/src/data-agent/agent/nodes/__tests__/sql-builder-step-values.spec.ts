/**
 * #558 — the SQL Builder: the prompt section for dependent steps, the join
 * check of a query that holds a reference, and the one regeneration for
 * references and placeholders nothing can fill.
 */
import { createSqlBuilderNode } from '../sql-builder.node';
import { buildSqlBuilderPrompt } from '../../prompts/sql-builder.prompt';
import { checkQueryJoinsDetailed } from '../../utils/join-check';
import type { GroundedStep, JoinPlanArtifact, PlanArtifact, QuerySpec } from '../../types';

const EDGE = {
  relationshipName: 'failure_equipment',
  fromDataset: 'failures',
  toDataset: 'equipment',
  fromColumns: ['equipment_id'],
  toColumns: ['equipment_id'],
};

const planStep = (id: number, dependsOn: number[], strategy = 'sql') => ({
  id,
  description: `Step ${id}`,
  strategy,
  dependsOn,
  datasets: ['failures', 'equipment'],
  expectedOutput: 'x',
});
const plan = (steps: ReturnType<typeof planStep>[]) =>
  ({ complexity: 'analytical', intent: 'x', metrics: [], dimensions: [], filters: [], ambiguities: [], steps }) as unknown as PlanArtifact;

const grounded = (stepId: number): GroundedStep => ({
  stepId,
  strategy: 'sql',
  datasets: ['failures', 'equipment'],
  bridgeDatasets: [],
  status: 'ok',
  tree: { datasets: ['failures', 'equipment'], bridgeDatasets: [], edges: [EDGE] },
  alternatives: [],
  droppedDatasets: [],
  warnings: [],
});
const joinPlan = (ids: number[]): JoinPlanArtifact => ({
  version: 2,
  relevantDatasets: [
    { name: 'failures', description: '', source: 'plant.failures', yaml: 'name: failures' },
    { name: 'equipment', description: '', source: 'plant.equipment', yaml: 'name: equipment' },
  ],
  joinPaths: [],
  notes: '',
  steps: ids.map(grounded),
});

const FROM = 'FROM plant.failures f JOIN plant.equipment e ON f.equipment_id = e.equipment_id';
const GOOD_1 = `SELECT e.class AS class, COUNT(*) AS failures ${FROM} GROUP BY e.class`;
const GOOD_2 = `SELECT COUNT(*) AS n ${FROM} WHERE e.class IN ({{step1.class}})`;
const BAD_JOIN_2 = `SELECT COUNT(*) AS n FROM plant.failures f JOIN plant.equipment e ON f.failure_id = e.equipment_id WHERE e.class IN ({{step1.class}})`;

const spec = (stepId: number, fullSql: string, expectedColumns: string[] = []): QuerySpec =>
  ({
    stepId,
    description: `Step ${stepId}`,
    fullSql,
    expectedColumns,
    notes: '',
    relationshipsUsed: ['failure_equipment'],
    datasetsUsed: ['failures', 'equipment'],
    measureDatasets: ['failures'],
    groupByColumns: [],
  }) as QuerySpec;

describe('join check of a query with a reference', () => {
  const sql = { dialect: 'postgresql' as const, datasets: joinPlan([2]).relevantDatasets };

  it('keeps parsed_sql and passes a valid join', () => {
    expect(checkQueryJoinsDetailed(spec(2, GOOD_2), grounded(2), sql)).toEqual({ stepId: 2, violations: [], source: 'parsed_sql' });
  });

  it('rejects an undeclared join in a query with a reference', () => {
    const check = checkQueryJoinsDetailed(spec(2, BAD_JOIN_2), grounded(2), sql);
    expect(check.source).toBe('parsed_sql');
    expect(check.violations.length).toBeGreaterThan(0);
  });
});

describe('SQL Builder prompt', () => {
  const prompt = (steps: ReturnType<typeof planStep>[]) => buildSqlBuilderPrompt(plan(steps), joinPlan([1, 2]), 'postgresql', null);

  it('names the dependency and explains the reference', () => {
    const out = prompt([planStep(1, []), planStep(2, [1])]);
    expect(out).toContain('## Values From an Earlier Step');
    expect(out).toContain('{{step<N>.<column>}}');
    expect(out).toContain('  Depends on: Step 1');
  });

  it.each([
    ['no dependency', [planStep(1, []), planStep(2, [])]],
    ['a dependency on a python step only', [planStep(1, [], 'python'), planStep(2, [1])]],
    ['a python step that depends on a SQL step', [planStep(1, []), planStep(2, [1], 'python')]],
  ])('is unchanged with %s', (_name, steps) => {
    const out = prompt(steps);
    expect(out).toBe(prompt(steps.map((s) => ({ ...s, dependsOn: [] }))));
    expect(out).not.toMatch(/\{\{|Values From an Earlier Step|Depends on/);
  });
});

describe('SQL Builder node: references and placeholders', () => {
  function run(replies: QuerySpec[][]) {
    const queue = [...replies];
    const invoke = jest.fn(async (_messages: Array<{ content: string }>) => ({ parsed: { queries: queue.shift() ?? [] }, raw: {} }));
    const purposes: string[] = [];
    const tracer = {
      trace: jest.fn(async (meta: { purpose: string }, _m: unknown, fn: () => Promise<unknown>) => {
        purposes.push(meta.purpose);
        return { response: await fn() };
      }),
    };
    const emit = jest.fn();
    const node = createSqlBuilderNode(
      { withStructuredOutput: jest.fn().mockReturnValue({ invoke }) },
      { getDatasetsByNames: jest.fn().mockResolvedValue([]) } as any,
      'ont-1',
      'postgresql',
      emit,
      tracer as any,
      null,
    );
    const result = node({
      userQuestion: 'q',
      plan: plan([planStep(1, []), planStep(2, [1])]),
      joinPlan: joinPlan([1, 2]),
      revisionDiagnosis: null,
    } as any);
    return { result, invoke, purposes, emit };
  }
  const first = spec(1, GOOD_1, ['class', 'failures']);
  const feedbackOf = (invoke: jest.Mock) => {
    const messages = invoke.mock.calls[1][0];
    return messages[messages.length - 1].content as string;
  };

  it('accepts a good reference with one call', async () => {
    const t = run([[first, spec(2, GOOD_2)]]);
    const out = await t.result;
    expect(t.invoke).toHaveBeenCalledTimes(1);
    expect(out.querySpecs![1].fullSql).toBe(GOOD_2);
    expect(out.cannotAnswer).toBeFalsy();
  });

  it.each([
    ['a bind variable', GOOD_2.replace('{{step1.class}}', ':class_1'), /nothing fills in :class_1/],
    ['an invented placeholder', GOOD_2.replace('({{step1.class}})', "('<CLASS_1_FROM_STEP_1>')"), /nothing fills in '<CLASS_1_FROM_STEP_1>'/],
    ['an unknown column', GOOD_2.replace('step1.class', 'step1.kind'), /does not return \(its expectedColumns: class, failures\)/],
    ['a later step', GOOD_2.replace('step1.class', 'step2.class'), /does not name an earlier SQL step/],
    ['a reference inside a string', GOOD_2.replace('IN ({{step1.class}})', "LIKE '%{{step1.class}}%'"), /must stand alone as a value/],
  ])('sends %s back once', async (_name, bad, message) => {
    const t = run([[first, spec(2, bad)], [first, spec(2, GOOD_2)]]);

    const out = await t.result;

    expect(t.invoke).toHaveBeenCalledTimes(2);
    expect(t.purposes).toEqual(['query_generation', 'query_generation_placeholder_retry']);
    expect(feedbackOf(t.invoke)).toMatch(message);
    expect(feedbackOf(t.invoke)).toContain('Nothing fills in a bind variable');
    expect(out.querySpecs![1].fullSql).toBe(GOOD_2);
  });

  it('keeps a leftover placeholder for the executor instead of refusing the answer', async () => {
    const bad = spec(2, GOOD_2.replace('{{step1.class}}', ':class_1'));
    const t = run([[first, bad], [first, bad]]);

    const out = await t.result;

    expect(t.invoke).toHaveBeenCalledTimes(2);
    expect(out.cannotAnswer).toBeFalsy();
    expect(out.querySpecs![1].fullSql).toContain(':class_1');
  });

  it('keeps the original queries when the placeholder regeneration comes back empty', async () => {
    const bad = spec(2, GOOD_2.replace('{{step1.class}}', ':class_1'));
    const out = await run([[first, bad], []]).result;
    expect(out.cannotAnswer).toBeFalsy();
    expect(out.querySpecs).toHaveLength(2);
  });

  it('sends a join violation and a placeholder back in one regeneration', async () => {
    const both = spec(2, BAD_JOIN_2.replace('{{step1.class}}', ':class_1'));
    const t = run([[first, both], [first, spec(2, GOOD_2)]]);

    const out = await t.result;

    expect(t.invoke).toHaveBeenCalledTimes(2);
    expect(t.purposes).toEqual(['query_generation', 'query_generation_join_check_retry']);
    expect(feedbackOf(t.invoke)).toContain('rejected by the join check');
    expect(feedbackOf(t.invoke)).toMatch(/nothing fills in :class_1/);
    expect(out.cannotAnswer).toBeFalsy();
  });
});

describe('SQL Builder node: a model Anthropic does not serve (#1569)', () => {
  it('keeps the whole sentence, the model name included, as the detail of the failure', async () => {
    const sentence =
      'Anthropic does not offer the model "claude-sonnet-4-5-20250929": it is retired or its name is not known. ' +
      'An administrator can choose another model under Administration, LLM providers.';
    const invoke = jest.fn().mockRejectedValue(new Error(sentence));
    const tracer = { trace: jest.fn(async (_meta: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })) };
    const node = createSqlBuilderNode(
      { withStructuredOutput: jest.fn().mockReturnValue({ invoke }) },
      { getDatasetsByNames: jest.fn().mockResolvedValue([]) } as any,
      'ont-1',
      'postgresql',
      jest.fn(),
      tracer as any,
      null,
    );

    const result = await node({ userQuestion: 'q', plan: plan([planStep(1, [])]), joinPlan: joinPlan([1]), revisionDiagnosis: null } as any);

    expect(result.querySpecs).toEqual([]);
    expect(result.cannotAnswer).toEqual({ reason: 'sql_generation_failed', detail: sentence });
  });
});
