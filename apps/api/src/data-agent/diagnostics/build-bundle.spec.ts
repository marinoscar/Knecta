import { DiagnosticBundleSchema } from './bundle.types';
import { buildBundle, emptyRedactionCounts } from './build-bundle';
import { redactBundle } from './redact';
import { renderBundleMarkdown } from './render-markdown';
import { readTracesPurged } from './types';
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

describe('buildBundle and trace retention (DIAG.5, #519)', () => {
  const PURGED_AT = '2026-12-19T05:00:00.000Z';
  const marker = { tracesPurgedAt: PURGED_AT, tracesRetentionDays: 90 };
  const expected = { purged: true, purgedAt: PURGED_AT, retentionDays: 90 };

  /** A purged answer: the marker written, `activity` removed, the rest kept. */
  function purgedMetadata() {
    const meta = standardMetadata();
    delete meta.activity;
    meta.diagnostics = { ...meta.diagnostics, ...marker };
    return meta;
  }

  it('reports the marker in the full and the shareable bundle and in their Markdown', () => {
    const full = buildBundle(inputFor(purgedMetadata(), { traces: [] }));
    const shareable = redactBundle(full, { sensitiveValues: [] });
    for (const bundle of [full, shareable]) {
      expect(bundle.llmCalls).toEqual(expected);
      expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
      expect(renderBundleMarkdown(bundle)).toContain(
        `The traces of this message were deleted on ${PURGED_AT} after 90 days (retention)`,
      );
    }
    // Everything else of the answer is still there
    expect(full.header.context).not.toBeUndefined();
    expect(full.signals).toEqual(buildBundle(standardInput()).signals);
    expect(full.steps).toHaveLength(1);
    expect(shareable.llmCalls).not.toBe(full.llmCalls);
  });

  it('rows that outlived the cut-off are not shown as the run', () => {
    const bundle = buildBundle(inputFor(purgedMetadata()));
    expect(bundle.llmCalls).toEqual(expected);
  });

  it('a marker without a period leaves retentionDays out', () => {
    const bundle = buildBundle(inputFor({ diagnostics: { tracesPurgedAt: PURGED_AT } }, { traces: [] }));
    expect(bundle.llmCalls).toEqual({ purged: true, purgedAt: PURGED_AT });
    const md = renderBundleMarkdown(bundle);
    expect(md).toContain(`deleted on ${PURGED_AT} (retention)`);
  });

  it('a message from before DIAG.1 that holds only the marker builds', () => {
    const input = { message: { id: 'm', chatId: 'c', metadata: { diagnostics: { ...marker } } }, chat: { id: 'c' }, now: NOW };
    const full = buildBundle(input);
    expect(full.header.context).toBeNull();
    expect(full.signals).toEqual([]);
    expect(full.llmCalls).toEqual(expected);
    const shareable = redactBundle(full, { sensitiveValues: null });
    for (const bundle of [full, shareable]) {
      expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
      expect(() => renderBundleMarkdown(bundle)).not.toThrow();
    }
    expect(shareable.llmCalls).toEqual(expected);
  });

  it.each([
    ['no metadata', null],
    ['an array', [1]],
    ['no diagnostics', { plan: {} }],
    ['diagnostics that is not an object', { diagnostics: 'x' }],
    ['an empty time', { diagnostics: { tracesPurgedAt: '' } }],
    ['a time that is not a string', { diagnostics: { tracesPurgedAt: 1 } }],
  ])('readTracesPurged: %s is not purged', (_name, metadata) => {
    expect(readTracesPurged(metadata)).toBeNull();
  });
});

describe('how a clarification was settled (#961)', () => {
  const planted = ['amarillo reply', 'Zafiro label', 'Zafiro interpretation'];
  const input = (scope?: Record<string, unknown>) => {
    const base = researchInput();
    const metadata = base.message.metadata as Record<string, any>;
    if (scope) metadata.research.scope = scope;
    return base;
  };
  const scope = {
    clarificationResolved: 'ordinal',
    // Not part of the stored shape: the builder must copy the code only
    reply: planted[0],
    chosenReading: { label: planted[1], interpretation: planted[2] },
  };

  it('is in the bundle and its Markdown, full and shareable, as a code only', () => {
    const full = buildBundle(input(scope));
    const shareable = redactBundle(full, { sensitiveValues: [] });
    for (const bundle of [full, shareable]) {
      expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
      expect(bundle.research?.clarificationResolved).toBe('ordinal');
      const markdown = renderBundleMarkdown(bundle);
      expect(markdown).toContain('Clarification resolved: ordinal');
      for (const text of planted) expect(JSON.stringify(bundle.research) + markdown).not.toContain(text);
    }
  });

  it('is kept when redaction cannot read the sensitive values', () => {
    const shareable = redactBundle(buildBundle(input(scope)), { sensitiveValues: null });
    expect(shareable.research?.clarificationResolved).toBe('ordinal');
  });

  it('is null, with no line, for a run without one, and an older bundle without the field still parses', () => {
    const bundle = buildBundle(input());
    expect(bundle.research?.clarificationResolved).toBeNull();
    expect(renderBundleMarkdown(bundle)).not.toContain('Clarification resolved');
    const { clarificationResolved: _dropped, ...older } = bundle.research!;
    expect(() => DiagnosticBundleSchema.parse({ ...bundle, research: older })).not.toThrow();
  });
});

describe('a period the question does not name (#962)', () => {
  const input = () => {
    const base = researchInput();
    const metadata = base.message.metadata as Record<string, any>;
    metadata.research.scope = { periodDropped: true };
    metadata.research.brief = { ...metadata.research.brief, timeScope: null, periodSource: 'none' };
    return base;
  };

  it('is in the bundle and its Markdown, full and shareable', () => {
    const full = buildBundle(input());
    for (const bundle of [full, redactBundle(full, { sensitiveValues: [] }), redactBundle(full, { sensitiveValues: null })]) {
      expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
      expect(bundle.research).toMatchObject({ periodDropped: true, periodSource: 'none' });
      const markdown = renderBundleMarkdown(bundle);
      expect(markdown).toContain('Period dropped: the question names no period');
      expect(markdown).toContain('Period source: none');
    }
  });

  it('is false and null, with no line, for a run without it, and an older bundle without the fields still parses', () => {
    const bundle = buildBundle(researchInput());
    expect(bundle.research).toMatchObject({ periodDropped: false, periodSource: null });
    expect(renderBundleMarkdown(bundle)).not.toMatch(/Period dropped|Period source/);
    const { periodDropped: _a, periodSource: _b, ...older } = bundle.research!;
    expect(() => DiagnosticBundleSchema.parse({ ...bundle, research: older })).not.toThrow();
  });

  it('marks an assumed filter of the period coverage', () => {
    const base = researchInput();
    (base.message.metadata as Record<string, any>).periodCoverage = {
      overlap: 'none',
      filters: [{ dataset: 'orders', field: 'order_date', requested: { from: '2026-07-01', to: '2026-09-30' }, covered: { min: '2023-01-02', max: '2026-05-31' }, overlap: 'none', assumed: true }],
    };
    const bundle = redactBundle(buildBundle(base), { sensitiveValues: [] });
    expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
    expect(bundle.checks.guards.periodCoverage!.filters[0].assumed).toBe(true);
    expect(renderBundleMarkdown(bundle)).toContain('(period not named in the question)');
  });
});
