/** #859: which sub-run a sub-question gets, and what the investigate node makes of the loop's result. */
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { ResearchBudget } from './budget';
import { createResearchInvestigateNode } from './investigate.node';
import { DATA_PERIOD_INVESTIGATE_NOTE, NO_PERIOD_INVESTIGATE_LINE } from './prompts/investigate.prompt';
import { runSubQuestion, type SubRunResult } from './sub-run';
import { runSubQuestionWithTools } from './tool-sub-run';
import type { ResearchBrief, ResearchLimits, ResearchSubQuestion } from './types';

jest.mock('./sub-run', () => ({ ...jest.requireActual('./sub-run'), runSubQuestion: jest.fn() }));
jest.mock('./tool-sub-run', () => ({ ...jest.requireActual('./tool-sub-run'), runSubQuestionWithTools: jest.fn() }));
const pipeline = jest.mocked(runSubQuestion);
const loop = jest.mocked(runSubQuestionWithTools);

const TOOLS = { mode: 'tools' as const, toolCalls: 3, retrieves: 1, probes: 1, submits: 1, rejected: [] };
const result = (over: Partial<SubRunResult> = {}): SubRunResult => ({
  querySpecs: [{ stepId: 1, fullSql: 'SELECT 1 AS n', datasetsUsed: ['orders'] } as never],
  stepResults: [{ stepId: 1, description: '', strategy: 'sql', sqlResult: { rowCount: 1, columns: ['n'], data: '', truncated: false } }],
  verificationReport: null, routing: null, caveats: [], cannotAnswer: null, assumptions: [], plan: null, joinPlan: null, requirementsReport: null, pack: null,
  resultData: { 1: { columns: ['n'], rows: [[1]], rowCount: 1, truncated: false } },
  error: null, stoppedBy: null, clarificationAsAssumption: false, queries: 1, llmCalls: 1, tokensUsed: { prompt: 0, completion: 0, total: 0 }, durationMs: 1, executedQueries: [], ...over,
});
const nothing = { querySpecs: [], stepResults: [], resultData: {} };

const sq = (id: string, dependsOn: string[] = []): ResearchSubQuestion => ({ id, text: `Question ${id}`, purpose: 'p', dependsOn, concepts: [] });

/** Sources: `orders` on `a`, `tickets` on `b`. */
const place = (key: string) => ({ sourceKey: key, connectionId: `conn-${key}`, databaseName: `db_${key}`, databaseType: 'postgresql' });
const keyOf = (d: string) => (d === 'orders' ? 'a' : 'b');
const sources = {
  sourceKeyOf: keyOf,
  label: (k: string) => k,
  forDatasets: (names: string[]) => {
    const keys = [...new Set(names.map(keyOf))];
    return keys.length === 1 ? { status: 'source', source: place(keys[0]) } : { status: 'cross_source', sourceKeys: keys, datasets: names };
  },
};

type RunOptions = { mode?: 'tools' | 'pipeline' | null; located?: string[]; sources?: boolean; grounding?: boolean; brief?: Partial<ResearchBrief>; reflections?: object[]; maxSubQuestions?: number };

async function run(subQuestions: ResearchSubQuestion[], over: RunOptions = {}) {
  return (await runAll(subQuestions, over)).research.findingsRaw;
}

async function runAll(subQuestions: ResearchSubQuestion[], over: RunOptions = {}) {
  const located = over.located ?? ['orders'];
  const limits: ResearchLimits = {
    maxSubQuestions: over.maxSubQuestions ?? 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 1, budgetUsd: 2, intermediateRowCap: 10000,
    ...(over.mode === null ? {} : { investigation: { mode: over.mode ?? 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 } }),
  };
  const reflections = [...(over.reflections ?? [])];
  const reflectPrompts: string[] = [];
  const invoke = async (messages: Array<{ content: unknown }>) => {
    reflectPrompts.push(String(messages[0].content));
    return { parsed: { decision: 'continue', reason: '', add: [], drop: [], ...reflections.shift() }, raw: {} };
  };
  const llm = { withStructuredOutput: () => ({ invoke }), invoke: jest.fn() };
  const node = createResearchInvestigateNode({
    graph: {
      llm, structuredLlm: llm, ontologyId: 'ont', connectionId: 'conn-1', databaseName: 'db', databaseType: 'snowflake', discoveryService: {}, emit: jest.fn(),
      tracer: new DataAgentTracer('m', 'openai', 'x', undefined, () => undefined), ...(over.sources ? { sources } : {}),
    } as never,
    budget: new ResearchBudget(limits),
    ...(over.grounding === false ? {} : { grounding: { buildContextPackForSubQuestion: jest.fn() } as never }),
    locate: async ({ subQuestion }) =>
      ({
        located: { subQuestionId: subQuestion.id, concepts: [], mappings: located.map((dataset) => ({ concept: 'c', dataset, fields: [] })), datasets: located, metrics: [], joinStatus: 'resolved', warnings: [] },
        pack: { datasets: located.map((name) => ({ name })), relationships: [], metrics: [] },
      }) as never,
  });
  const brief = { interpretation: 'i', concepts: [], population: null, timeScope: null, subQuestions, noData: [], assumptions: [], dropped: { concepts: 0, subQuestions: 0 }, toolCalls: 0, ...over.brief } as unknown as ResearchBrief;
  const out = await node({ brief, chatId: 'c', messageId: 'm', userId: 'u', userPreferences: [], ontologyDatasetNames: [] });
  return { ...out, reflectPrompts };
}

beforeEach(() => {
  pipeline.mockReset().mockResolvedValue(result());
  loop.mockReset().mockResolvedValue(result({ investigation: TOOLS, pack: { datasets: [{ name: 'orders' }, { name: 'stores' }] } as never, exploration: [{ tool: 'retrieve' } as never] }));
});

describe('investigate node: the sub-run of a sub-question (#859)', () => {
  it.each([['pipeline'], [null]] as const)('mode %s runs the pipeline and records no investigation', async (mode) => {
    const [f] = await run([sq('sq1')], { mode });
    expect(loop).not.toHaveBeenCalled();
    expect(pipeline).toHaveBeenCalledTimes(1);
    expect(Object.keys(pipeline.mock.calls[0][2]).sort()).toEqual(['budget', 'conversationContext', 'graph', 'rowCap', 'run', 'signal']);
    expect(f).not.toHaveProperty('investigation');
    expect(f).not.toHaveProperty('exploration');
  });

  it('mode tools runs the loop on the connection of the model, and keeps its pack', async () => {
    const [f] = await run([sq('sq1')]);
    expect(pipeline).not.toHaveBeenCalled();
    expect(loop.mock.calls[0][2]).toMatchObject({ connection: { connectionId: 'conn-1', databaseName: 'db', databaseType: 'snowflake' }, rowCap: 500 });
    expect(f).toMatchObject({ outcome: 'answered', engine: 'warehouse', investigation: TOOLS, exploration: [{ tool: 'retrieve' }] });
    expect(f.pack?.datasets.map((d) => d.name)).toEqual(['orders', 'stores']);
  });

  it('uses the connection of the located datasets', async () => {
    await run([sq('sq1')], { sources: true, located: ['tickets'] });
    expect(loop.mock.calls[0][2].connection).toEqual(place('b'));
  });

  it('a sub-question over two connections runs the pipeline, and says why', async () => {
    const [f] = await run([sq('sq1')], { sources: true, located: ['orders', 'tickets'] });
    expect(loop).not.toHaveBeenCalled();
    expect(f.investigation).toEqual({ mode: 'pipeline', toolCalls: 0, retrieves: 0, probes: 0, submits: 0, rejected: [], crossSource: 'pipeline' });
  });

  it('gives the loop the statement of a dependency, and combines nothing when it fails', async () => {
    loop.mockResolvedValueOnce(result({ investigation: TOOLS })).mockResolvedValueOnce(
      result({ ...nothing, investigation: TOOLS, cannotAnswer: { reason: 'tool_budget_exhausted' }, stepResults: [{ stepId: 1, description: '', strategy: 'sql', error: 'x', failedStage: 'validate' }] }),
    );
    const [, f] = await run([sq('sq1'), sq('sq2', ['sq1'])]);
    expect(loop.mock.calls[1][2].dependencyContext).toContain('finding_sq1');
    expect(f.outcome).toBe('failed');
    expect(f.engine).toBeUndefined();
    expect(f.combine?.mode).toBe('push_down');
  });

  it.each([
    ['not_answerable', 'tool_budget_exhausted', { cannotAnswer: { reason: 'tool_budget_exhausted' } }],
    ['not_answerable', 'no_matching_data', { cannotAnswer: { reason: 'no_matching_data' } }],
    ['not_answerable', 'llm_timeout', { timedOut: { phase: 'research_investigate', limitMs: 1000 } as never }],
    ['failed', 'no_tool_call', { error: 'no_tool_call' }],
    ['abandoned', 'maxQueries', { stoppedBy: { cap: 'maxQueries', limit: 1, used: 1, message: '' } as never }],
  ] as const)('ends %s (%s)', async (outcome, reason, over) => {
    loop.mockResolvedValue(result({ ...nothing, investigation: TOOLS, ...(over as Partial<SubRunResult>) }));
    expect((await run([sq('sq1')]))[0]).toMatchObject({ outcome, reason, investigation: TOOLS });
  });
});

describe('investigate node: a period the question did not state (#962)', () => {
  const none = { periodSource: 'none' as const, timeScope: null };
  const data = { periodSource: 'data' as const, timeScope: 'May 2026 (2026-05-01 to 2026-05-31)' };

  it.each([
    ['none', none, [NO_PERIOD_INVESTIGATE_LINE]],
    ['data', data, [`Time scope: ${data.timeScope}`, DATA_PERIOD_INVESTIGATE_NOTE]],
  ])('the pipeline is told (periodSource %s): the flag and the line in its context', async (_name, brief, lines) => {
    await run([sq('sq1')], { mode: 'pipeline', brief });
    const deps = pipeline.mock.calls[0][2];
    expect(deps.periodFromQuestion).toBe(false);
    for (const line of lines) expect(deps.conversationContext).toContain(line);
  });

  it('the loop gets the flag and the brief', async () => {
    await run([sq('sq1')], { brief: none });
    expect(loop.mock.calls[0][2]).toMatchObject({ periodFromQuestion: false, brief: { periodSource: 'none' } });
  });

  it.each([['pipeline'], ['tools']] as const)('a stated period adds nothing (%s)', async (mode) => {
    await run([sq('sq1')], { mode, brief: { timeScope: 'last quarter' } });
    const deps = (mode === 'tools' ? loop.mock.calls[0][2] : pipeline.mock.calls[0][2]) as unknown as Record<string, unknown>;
    expect(deps).not.toHaveProperty('periodFromQuestion');
    expect(String(deps.conversationContext ?? '')).not.toContain('Time scope');
  });
});

describe('investigate node: a measure that does not exist (#1140)', () => {
  const NEAREST = { what: 'production per 1,000 ft', basis: 'gas equivalent' };
  const notFound = (nearest?: typeof NEAREST) =>
    result({ ...nothing, investigation: TOOLS, cannotAnswer: { reason: 'no_matching_data', missingConcepts: ['oil peer benchmark'], ...(nearest ? { nearest } : {}) } });
  /** sq1 finds nothing; every other sub-question is answered. */
  const sq1NotFound = (nearest?: typeof NEAREST, other: Partial<SubRunResult> = {}) =>
    loop.mockImplementation(async (s) => (s.id === 'sq1' ? notFound(nearest) : result({ investigation: TOOLS, ...other })));
  const brief = { concepts: [{ name: 'Well', displayName: 'Well', role: 'entity' as const, status: 'full' as const, definition: null, source: 'business_model' as const }] };
  const go = (plan: ResearchSubQuestion[], reflections: object[], over: RunOptions = {}) => runAll(plan, { brief, reflections, ...over });
  const add = (over: Record<string, unknown> = {}) => ({ text: 'Wells below their peers per 1,000 ft', purpose: 'p', dependsOn: [], concepts: ['Well'], substitutesFor: 'sq1', ...over });
  const plan = () => [sq('sq1'), sq('sq2', ['sq1']), sq('sq3', ['sq1'])];
  const outcomes = (r: { findingsRaw: Array<{ subQuestionId: string; outcome: string }> }) => r.findingsRaw.map((f) => `${f.subQuestionId}:${f.outcome}`);

  it('keeps the nearest measure of the not-found outcome, and shows it to the reflection', async () => {
    sq1NotFound(NEAREST);
    const { research, reflectPrompts } = await go(plan(), []);
    expect(research.findingsRaw[0]).toMatchObject({ outcome: 'not_answerable', reason: 'no_matching_data', nearest: NEAREST });
    expect(reflectPrompts[0]).toContain('## A result that was not found');
    expect(reflectPrompts[0]).toContain('Missing: oil peer benchmark. Nearest measure that exists: "production per 1,000 ft" (gas equivalent).');
  });

  it('(1) substitutes: the replacement takes over the dependents and the substitution is recorded', async () => {
    sq1NotFound(NEAREST);
    const { research } = await go(plan(), [{ decision: 'add', add: [add({ dependsOn: ['sq1'], measure: 'something the reviewer wrote' })] }]);
    expect(research.brief.subQuestions.map((s) => [s.id, s.dependsOn])).toEqual([
      ['sq1', []],
      ['sq2', ['sq4']],
      ['sq3', ['sq4']],
      ['sq4', []],
    ]);
    expect(research.substitutedMeasure).toEqual([
      { subQuestionId: 'sq4', substitutesFor: 'sq1', asked: 'oil peer benchmark', used: NEAREST.what, basis: NEAREST.basis, source: 'nearest' },
    ]);
    expect(research.reflections[0]).toMatchObject({ added: ['sq4'], substitutions: [{ subQuestionId: 'sq4', substitutesFor: 'sq1' }] });
    expect(outcomes(research)).toEqual(['sq1:not_answerable', 'sq4:answered', 'sq2:answered', 'sq3:answered']);
    expect(research.droppedSubQuestions).toEqual([]);
  });

  it('records source `agent` with the measure the reflection defined when none was reported', async () => {
    sq1NotFound();
    const { research } = await go(plan(), [{ decision: 'add', add: [add({ measure: '  barrels per day\nagainst the subplay median  ' })] }]);
    expect(research.substitutedMeasure).toEqual([
      { subQuestionId: 'sq4', substitutesFor: 'sq1', asked: 'oil peer benchmark', used: 'barrels per day against the subplay median', source: 'agent' },
    ]);
  });

  it('(2) keeps the independent parts: a restated sub-question loses the dependency and runs', async () => {
    sq1NotFound(NEAREST);
    const { research } = await go(plan(), [{ decision: 'drop', reason: 'needs the benchmark', drop: ['sq3'], restate: [{ id: 'sq2', text: 'Downtime of all wells' }] }]);
    expect(research.brief.subQuestions.find((s) => s.id === 'sq2')).toMatchObject({ text: 'Downtime of all wells', dependsOn: [] });
    expect(research.restatedSubQuestions).toEqual([{ subQuestionId: 'sq2', without: ['sq1'] }]);
    expect(research.reflections[0]).toMatchObject({ restated: ['sq2'], dropped: ['sq3'] });
    expect(research.droppedSubQuestions).toEqual([{ subQuestionId: 'sq3', reason: 'needs the benchmark' }]);
    expect(outcomes(research)).toEqual(['sq1:not_answerable', 'sq2:answered']);
    expect(loop.mock.calls[1][0].text).toBe('Downtime of all wells');
    expect(research.substitutedMeasure).toEqual([]);
  });

  it('(3) neither: every dependent is dropped and only the not-found result is left', async () => {
    sq1NotFound();
    const { research, caveats } = await go([sq('sq1'), sq('sq2', ['sq1']), sq('sq3', ['sq2'])], [{ decision: 'drop', reason: 'nothing to ask', drop: ['sq2'] }]);
    expect(outcomes(research)).toEqual(['sq1:not_answerable']);
    expect(research.droppedSubQuestions.map((d) => d.subQuestionId)).toEqual(['sq2', 'sq3']);
    expect(research.substitutedMeasure).toEqual([]);
    expect(research.restatedSubQuestions).toEqual([]);
    expect(caveats).toEqual([]);
  });

  it.each([
    ['a target that was answered', { substitutesFor: 'sq0' }, 'add:substitute:sq0:unknown'],
    ['a target that does not exist', { substitutesFor: 'sq9' }, 'add:substitute:sq9:unknown'],
  ])('refuses %s', async (_name, over, refusal) => {
    sq1NotFound(NEAREST);
    const { research, caveats } = await go([sq('sq0'), ...plan()], [{}, { decision: 'add', add: [add(over)] }]);
    expect(research.reflections.flatMap((r) => r.refused ?? [])).toContain(refusal);
    expect(research.substitutedMeasure).toEqual([]);
    expect(research.brief.subQuestions).toHaveLength(4);
    expect(caveats.join(' ')).toContain('not made');
  });

  it('refuses a second replacement of the same sub-question', async () => {
    sq1NotFound(NEAREST);
    const { research } = await go(plan(), [{ decision: 'add', add: [add(), add({ text: 'Again' })] }]);
    expect(research.reflections[0]).toMatchObject({ added: ['sq4'], refused: ['add:substitute:sq1:repeated'] });
    expect(research.substitutedMeasure).toHaveLength(1);
  });

  it('refuses a replacement that names no measure', async () => {
    sq1NotFound();
    const { research } = await go(plan(), [{ decision: 'add', add: [add({ measure: '  ' })] }]);
    expect(research.reflections[0]).toMatchObject({ refused: ['add:substitute:sq1:no_measure'] });
    expect(research.reflections[0]).not.toHaveProperty('added');
  });

  it('maxSubQuestions still caps a substitute', async () => {
    sq1NotFound(NEAREST);
    const { research } = await go(plan(), [{ decision: 'add', add: [add()] }], { maxSubQuestions: 3 });
    expect(research.reflections[0]).toMatchObject({ refused: ['add:maxSubQuestions'] });
    expect(research.substitutedMeasure).toEqual([]);
    expect(research.brief.subQuestions).toHaveLength(3);
  });

  it('refuses a restatement of an unknown or ended sub-question, an empty one and one that waits for nothing', async () => {
    sq1NotFound(NEAREST);
    const restate = [{ id: 'sq9', text: 'x' }, { id: 'sq1', text: 'x' }, { id: 'sq2', text: '  ' }, { id: 'sq4', text: 'x' }];
    // maxParallel 1: after the first batch (sq1), sq4 is still planned and needs nothing
    const { research } = await go([...plan(), sq('sq4')], [{ restate }]);
    expect(research.reflections[0].refused).toEqual(['restate:sq9:unknown', 'restate:sq1:unknown', 'restate:sq2:unknown', 'restate:sq4:not_blocked']);
    expect(research.restatedSubQuestions).toEqual([]);
  });

  it('a replacement cannot wait for a sub-question that now waits for it', async () => {
    sq1NotFound(NEAREST);
    const { research } = await go([sq('sq1'), sq('sq2', ['sq1']), sq('sq3', ['sq2'])], [{ decision: 'add', add: [add({ dependsOn: ['sq2', 'sq3'] })] }]);
    expect(research.brief.subQuestions.find((s) => s.id === 'sq4')!.dependsOn).toEqual([]);
    expect(outcomes(research)).toEqual(['sq1:not_answerable', 'sq4:answered', 'sq2:answered', 'sq3:answered']);
  });

  it('records a substitution an investigation declared at submit, only with a result', async () => {
    const substitution = { asked: 'oil rate', used: 'gas-equivalent rate', basis: 'boe per day' };
    loop.mockResolvedValue(result({ investigation: TOOLS, substitution }));
    const answered = (await go([sq('sq1')], [])).research;
    expect(answered.findingsRaw[0].substitution).toEqual(substitution);
    expect(answered.substitutedMeasure).toEqual([{ subQuestionId: 'sq1', substitutesFor: 'sq1', ...substitution, source: 'agent' }]);

    loop.mockResolvedValue(result({ ...nothing, investigation: TOOLS, substitution, cannotAnswer: { reason: 'no_matching_data' } }));
    const none = (await go([sq('sq1')], [])).research;
    expect(none.findingsRaw[0]).not.toHaveProperty('substitution');
    expect(none.substitutedMeasure).toEqual([]);
  });
});
