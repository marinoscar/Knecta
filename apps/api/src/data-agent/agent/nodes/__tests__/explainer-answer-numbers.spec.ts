/**
 * DA3.4 (#171): the Explainer checks the numbers of a data answer against the
 * full result rows after the stream, rewrites once, and falls back to the rows.
 *
 * Uses the real DataAgentTracer, so `tracer.getTraces()` counts LLM calls.
 */

import { Logger } from '@nestjs/common';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { createExplainerNode } from '../explainer.node';
import { DataAgentTracer } from '../../utils/data-agent-tracer';
import { DataAgentStateType } from '../../state';
import { PlanArtifact, StepResultData } from '../../types';
import { ANSWER_FALLBACK_CAVEAT, ANSWER_REWRITTEN_CAVEAT } from '../../utils/result-caveats';

function plan(): PlanArtifact {
  return {
    complexity: 'simple',
    intent: 'Units by region',
    metrics: ['units'],
    dimensions: ['region'],
    timeWindow: null,
    filters: [],
    grain: 'region',
    ambiguities: [],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    steps: [{ id: 1, description: 'Units by region', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table' }],
  };
}

// 14 regions: the fallback shows at most 10 of them
const ROWS: unknown[][] = Array.from({ length: 14 }, (_, i) => [`Region ${String.fromCharCode(65 + i)}`, 17999 + i * 1013]);

function state(resultData: StepResultData = { columns: ['region', 'units'], rows: ROWS, rowCount: ROWS.length, truncated: false }, overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'How many units per region?',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: [],
    relevantDatasetDetails: [],
    userPreferences: [],
    clarificationRound: 0,
    plan: plan(),
    joinPlan: null,
    querySpecs: null,
    stepResults: [
      {
        stepId: 1,
        description: 'Units by region',
        strategy: 'sql',
        sqlResult: { rowCount: resultData.rowCount, columns: resultData.columns, data: 'region | units', truncated: resultData.truncated },
      },
    ],
    resultData: { 1: resultData },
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
    ...overrides,
  } as DataAgentStateType;
}

async function* streamOf(text: string) {
  yield new AIMessageChunk({ content: text });
  yield new AIMessageChunk({ content: '', usage_metadata: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } });
}

const GOOD = 'Region A leads with 17,999 units.';
const BAD = 'There is 1 region with a total of 587 units.';

function model(streamed: string, rewrites: Array<string | Error> = []) {
  const queue = [...rewrites];
  return {
    stream: jest.fn(async () => streamOf(streamed)),
    invoke: jest.fn(async () => {
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return new AIMessage({ content: next ?? '', usage_metadata: { input_tokens: 50, output_tokens: 5, total_tokens: 55 } });
    }),
  };
}

describe('createExplainerNode — answer numbers check (DA3.4)', () => {
  let events: Array<Record<string, any>>;
  let emit: jest.Mock;
  let tracer: DataAgentTracer;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    events = [];
    emit = jest.fn((e) => events.push(e));
    tracer = new DataAgentTracer('msg-1', 'anthropic', 'claude', 0, emit);
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => logSpy.mockRestore());

  const textEvents = () => events.filter((e) => e.type === 'text');

  it('records ok and makes no extra call when the answer cites the rows', async () => {
    const llm = model(GOOD);
    const result = await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(state());

    expect(tracer.getTraces()).toHaveLength(1);
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(result.explainerOutput!.answerCheck).toEqual({ outcome: 'ok', cited: 1, supported: 1 });
    expect(result.explainerOutput!.narrative).toBe(GOOD);
    expect(result.explainerOutput!.caveats).not.toContain(ANSWER_REWRITTEN_CAVEAT);
  });

  it('fail then a good rewrite gives rewritten and exactly one extra call', async () => {
    const llm = model(BAD, [GOOD]);
    const result = await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(state());

    const traces = tracer.getTraces();
    expect(traces).toHaveLength(2);
    expect(traces[1]).toMatchObject({ phase: 'explainer', purpose: 'narrative_rewrite' });
    expect(llm.invoke).toHaveBeenCalledTimes(1);
    expect(result.explainerOutput!.answerCheck).toEqual({ outcome: 'rewritten', cited: 1, supported: 1 });
    expect(result.explainerOutput!.narrative).toBe(GOOD);
    expect(result.explainerOutput!.caveats).toContain(ANSWER_REWRITTEN_CAVEAT);
    // The streamed text went out first; the final text event replaces it
    expect(events.filter((e) => e.type === 'message_chunk').map((e) => e.content).join('')).toBe(BAD);
    expect(textEvents()).toHaveLength(1);
    expect(textEvents()[0].content).toBe(GOOD);
    expect(result.tokensUsed).toEqual({ prompt: 150, completion: 15, total: 165 });
    // The rewrite prompt carries the rows and the instruction
    const rewritePrompt = (llm.invoke.mock.calls[0] as any[])[0][0].content as string;
    expect(rewritePrompt).toContain('The previous answer cited figures that are not in the result; write the answer from these rows only');
    expect(rewritePrompt).toContain('Region N | 31168');
  });

  it('tells the narrative and the rewrite how to write the numbers (NF.8)', async () => {
    const llm = model(BAD, [GOOD]);
    const formatted = state();
    formatted.stepResults![0].columns = [
      { name: 'region', label: 'region', type: 'string' },
      { name: 'units', label: 'units', type: 'number', format: { kind: 'count', decimals: 0, source: 'sql' } },
    ];
    await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(formatted);

    const line = '- `units`: a count, with thousands separators and no decimals';
    expect((llm.stream.mock.calls[0] as any[])[0][0].content).toContain(line);
    expect((llm.invoke.mock.calls[0] as any[])[0][0].content).toContain(line);
  });

  it('fail twice gives fallback with the row-based text and at most 10 rows', async () => {
    const llm = model(BAD, ['Still 587 units.']);
    const result = await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(state());

    expect(tracer.getTraces()).toHaveLength(2);
    const out = result.explainerOutput!;
    expect(out.answerCheck).toEqual({ outcome: 'fallback', cited: 1, supported: 0 });
    expect(out.caveats).toContain(ANSWER_FALLBACK_CAVEAT);
    expect(out.narrative.startsWith('Result of the query:')).toBe(true);
    const rowLines = out.narrative.split('\n').filter((l) => l.startsWith('- region = '));
    expect(rowLines).toHaveLength(10);
    expect(rowLines[0]).toBe('- region = Region A, units = 17999');
    expect(out.narrative).toContain('Showing 10 of 14 rows.');
    expect(out.narrative).toContain(`- ${ANSWER_FALLBACK_CAVEAT}`);
    expect(out.narrative).not.toContain('587');
    expect(textEvents()).toHaveLength(1);
    expect(textEvents()[0].content).toBe(out.narrative);
  });

  it('falls back when the rewrite call errors', async () => {
    const llm = model(BAD, [new Error('provider down')]);
    const result = await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(state());

    expect(result.explainerOutput!.answerCheck!.outcome).toBe('fallback');
    expect(result.explainerOutput!.narrative.startsWith('Result of the query:')).toBe(true);
    expect(tracer.getTraces()[1].error).toBe('provider down');
  });

  it('uses the full rows, not the 100-row state text', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => [i, i + 1]);
    const llm = model('The last row holds 150.', []);
    const result = await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(
      state({ columns: ['i', 'v'], rows, rowCount: 150, truncated: false }),
    );
    expect(result.explainerOutput!.answerCheck!.outcome).toBe('ok');
    expect(llm.invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['truncated', { columns: ['region', 'units'], rows: ROWS, rowCount: 500, truncated: true }],
    [
      'oversized',
      {
        columns: ['label', 'units'],
        rows: Array.from({ length: 480 }, (_, i) => [`a long label for row number ${i} of the result`, i * 1000 + 0.5]),
        rowCount: 480,
        truncated: false,
      },
    ],
  ])('a %s result gives not_applicable and no rewrite', async (_label, data) => {
    const llm = model(BAD, [GOOD]);
    const result = await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(state(data as StepResultData));

    expect(result.explainerOutput!.answerCheck).toEqual({ outcome: 'not_applicable', cited: 0, supported: 0 });
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(tracer.getTraces()).toHaveLength(1);
    expect(result.explainerOutput!.narrative).toBe(BAD);
  });

  it('with the setting off, no check runs and the call count is unchanged', async () => {
    for (const options of [undefined, { answerNumbers: false }]) {
      events.length = 0;
      tracer = new DataAgentTracer('msg-1', 'anthropic', 'claude', 0, emit);
      const llm = model(BAD, [GOOD]);
      const result = await createExplainerNode(llm, {} as any, emit, tracer, null, options)(state());

      expect(tracer.getTraces()).toHaveLength(1);
      expect(llm.invoke).not.toHaveBeenCalled();
      expect(result.explainerOutput!.answerCheck).toBeUndefined();
      expect(result.explainerOutput!.narrative).toBe(BAD);
    }
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('answer_check'));
  });

  it('logs one INFO line with counts only, never the answer or values', async () => {
    const llm = model(BAD, [GOOD]);
    await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(state());

    const lines = logSpy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('answer_check'));
    expect(lines).toEqual(['answer_check outcome=rewritten cited=1 supported=1 messageId=msg-1']);
    for (const l of lines) {
      expect(l).not.toMatch(/587|17,?999|Region|units per region/);
    }
  });

  it('does not check conversational answers', async () => {
    const llm = model(BAD, [GOOD]);
    const s = state(undefined, { plan: { ...plan(), complexity: 'conversational', steps: [] }, stepResults: null });
    const result = await createExplainerNode(llm, {} as any, emit, tracer, null, { answerNumbers: true })(s);

    expect(result.explainerOutput!.answerCheck).toBeUndefined();
    expect(llm.invoke).not.toHaveBeenCalled();
  });
});
