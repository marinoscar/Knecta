import { DiagnosticBundleSchema } from './bundle.types';
import { buildBundle, emptyRedactionCounts } from './build-bundle';
import {
  ALL_FIXTURES,
  NOW,
  clarificationInput,
  cannotAnswerInput,
  failedInput,
  inputFor,
  researchInput,
  standardInput,
  standardMetadata,
} from './__fixtures__/bundle.fixtures';

/** A full bundle without the places that copy stored texts verbatim by design. */
function structuredFields(bundle: ReturnType<typeof buildBundle>): string {
  const { llmCalls: _llm, answer: _answer, ...rest } = bundle;
  return JSON.stringify(rest);
}

describe('buildBundle (#516)', () => {
  it.each(ALL_FIXTURES)('%s validates against the schema and does not mutate the input', (_name, make) => {
    const input = make();
    const before = structuredClone(input);
    const bundle = buildBundle(input);
    expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
    expect(bundle.header.level).toBe('full');
    expect(bundle.header.generatedAt).toBe(NOW.toISOString());
    expect(input).toEqual(before);
  });

  it('builds the Standard answer sections', () => {
    const b = buildBundle(standardInput());
    expect(b.header.ids).toEqual({ messageId: 'msg-1', chatId: 'chat-1', ontologyId: 'onto-1', userId: 'user-1' });
    expect(b.header.context).toMatchObject({ commit: 'abc1234' });
    expect(b.outcome).toMatchObject({ outcome: 'answer', mode: 'standard', tier: 'simple', llmCalls: 12, durationMs: 12_000 });
    expect(b.outcome.tokens).toEqual({ prompt: 1200, completion: 240, total: 1440 });
    expect(b.outcome.cost.usd).toBeGreaterThan(0);
    expect(b.research).toBeNull();
    expect(b.steps[0]).toMatchObject({ stepId: 1, rowCount: 1, python: { charts: 1 }, chart: { type: 'bar' }, reconcile: { returnedRow: true } });
    expect(b.steps[0].columns.map((c) => c.name)).toEqual(['region', 'total']);
    expect(b.toolCalls.find((t) => t.name === 'query_database')?.rowCount).toBe(1);
    expect(b.signals).toEqual([{ code: 'repair_used', phase: 'validate', stepId: 1 }, { code: 'llm_retry', count: 2 }]);
    expect(Array.isArray(b.llmCalls) && b.llmCalls.length).toBe(12);
    expect(b.timeline.phases[0].phase).toBe('router');
    expect(b.redaction.counts).toEqual(emptyRedactionCounts());
  });

  it('builds the Deep research sections', () => {
    const b = buildBundle(researchInput());
    expect(b.outcome.mode).toBe('deep_research');
    expect(b.research?.subQuestions.map((s) => s.id)).toEqual(['sq1', 'sq2']);
    expect(b.research?.subQuestions[0].finding).toMatchObject({ id: 'f1', status: 'confirmed', rowCount: 1 });
    expect(b.research?.report?.unanswered).toHaveLength(1);
  });

  it('builds a cannot_answer', () => {
    const b = buildBundle(cannotAnswerInput());
    expect(b.outcome.outcome).toBe('cannot_answer');
    expect(b.outcome.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingDatasets: ['salaries'], concepts: ['Salary'] });
  });

  it('builds a clarification', () => {
    const b = buildBundle(clarificationInput());
    expect(b.outcome.outcome).toBe('clarification');
    expect(b.outcome.clarificationQuestions[0].options).toHaveLength(1);
  });

  it('builds a failed run', () => {
    const b = buildBundle(failedInput());
    expect(b.outcome).toMatchObject({ outcome: 'error', status: 'failed', failedPhase: 'executor' });
    expect(b.steps[0].failedStage).toBe('execute');
  });

  it.each(ALL_FIXTURES)('%s keeps result rows, python output, chart data and tool results out', (_name, make) => {
    const input = make();
    // Row-holding places only: the other planted strings are legitimate full-level text
    const meta = standardMetadata();
    const ROW = 'ROWCELL_Guadalupe_Ibarra';
    meta.stepResults[0].sqlResult.data = ROW;
    meta.stepResults[0].sqlResult.rows = [[ROW]];
    meta.stepResults[0].pythonResult = { stdout: ROW, charts: [ROW] };
    meta.stepResults[0].chartSpec = { type: 'pie', slices: [{ label: ROW, value: 1 }], points: [{ label: ROW }], categories: [ROW] };
    meta.stepResults[0].reconcile.row = [ROW];
    meta.stepResults[0].emptyResultProbe.changes = [{ column: 'c', operator: '=', from: ROW, to: ROW }];
    meta.toolCalls = [
      { phase: 'executor', stepId: 1, name: 'query_database', args: { sql: 'select 1' }, result: `3 rows\n${ROW}` },
      { phase: 'executor', stepId: 1, name: 'run_python', args: {}, result: ROW },
    ];
    meta.followUps = [{ kind: 'drill', text: ROW }];
    meta.research = {
      report: { findings: [{ subQuestionId: 'sq1', chart: { categories: [ROW] } }] },
      brief: { concepts: [{ name: 'Order', definition: ROW }] },
    };
    meta.evidence.concepts = [{ name: 'Order', definition: ROW }];
    const merged = { ...input, message: { ...input.message, metadata: meta }, traces: [] };
    expect(structuredFields(buildBundle(merged))).not.toContain('ROWCELL');
    expect(JSON.stringify(buildBundle(merged))).not.toContain('ROWCELL');
  });

  it('a message from before DIAG.1 has header.context null and no signals', () => {
    const meta = standardMetadata();
    delete meta.diagnostics;
    const b = buildBundle(inputFor(meta));
    expect(b.header.context).toBeNull();
    expect(b.signals).toEqual([]);
    expect(() => DiagnosticBundleSchema.parse(b)).not.toThrow();
  });

  it('model calls without trace rows are reported as purged', () => {
    const b = buildBundle(inputFor(standardMetadata(), { traces: [] }));
    expect(b.llmCalls).toEqual({ purged: true });
    expect(() => DiagnosticBundleSchema.parse(b)).not.toThrow();
    const byTokens = buildBundle(inputFor({ tokensUsed: { total: 5 } }, { traces: null }));
    expect(byTokens.llmCalls).toEqual({ purged: true });
    expect(buildBundle(inputFor({}, { traces: [] })).llmCalls).toEqual([]);
  });

  it.each([
    ['null', null],
    ['empty', {}],
    ['a string', 'garbage'],
    ['an array', [1]],
    ['wrong types', { plan: 3, stepResults: 'x', research: [], toolCalls: {}, executedQueries: [null, 1], activity: [{}], evidence: 'e', verificationReport: { checks: 'x' }, joinPlan: { steps: [null] }, discovery: { matchedDatasets: 7 }, clarificationQuestions: [{}], diagnostics: { signals: [{}] } }],
    ['partial research', { research: { brief: { subQuestions: [{}] }, report: {} } }],
    ['partial steps', { stepResults: [{}], evidence: {}, dataLineage: {}, cannotAnswer: {}, routing: {} }],
  ])('metadata that is %s never throws and stays valid', (_name, metadata) => {
    const b = buildBundle({
      message: { id: 'm', chatId: 'c', metadata },
      chat: { id: 'c' },
      now: NOW,
    });
    expect(() => DiagnosticBundleSchema.parse(b)).not.toThrow();
    expect(b.answer).toEqual({ text: null, chars: 0 });
    expect(b.question.text).toBeNull();
  });

  it('marks benchmark chats', () => {
    const b = buildBundle(inputFor({}, { chat: { id: 'chat-1', benchmarkId: 'bm' } }));
    expect(b.header.benchmark).toBe(true);
  });
});
