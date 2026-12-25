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

async function run(subQuestions: ResearchSubQuestion[], over: { mode?: 'tools' | 'pipeline' | null; located?: string[]; sources?: boolean; grounding?: boolean; brief?: Partial<ResearchBrief> } = {}) {
  const located = over.located ?? ['orders'];
  const limits: ResearchLimits = {
    maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 1, budgetUsd: 2, intermediateRowCap: 10000,
    ...(over.mode === null ? {} : { investigation: { mode: over.mode ?? 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 } }),
  };
  const llm = { withStructuredOutput: () => ({ invoke: async () => ({ parsed: { decision: 'continue', reason: '', add: [], drop: [] }, raw: {} }) }), invoke: jest.fn() };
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
  return (await node({ brief, chatId: 'c', messageId: 'm', userId: 'u', userPreferences: [], ontologyDatasetNames: [] })).research.findingsRaw;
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
