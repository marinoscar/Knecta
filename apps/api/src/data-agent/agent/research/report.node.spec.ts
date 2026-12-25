/**
 * DA4.14 (#347): the research report node, with the real DataAgentTracer and
 * a stub streaming model. Slots are placed by code, a typed unsupported
 * figure is caught and rewritten (then the rows), a cap is named under "What
 * we could not answer", no raw slot id reaches the stream, outside context is
 * its own section, and nothing answered is a cannotAnswer written in code.
 */
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import type { Evidence } from '../evidence/types';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { ANSWER_FALLBACK_CAVEAT, ANSWER_REWRITTEN_CAVEAT } from '../utils/result-caveats';
import { StubChatModel } from '../utils/__tests__/stub-chat-model';
import { ResearchBudget } from './budget';
import { createResearchReportNode, type ResearchReportInput } from './report.node';
import type { Finding, ResearchBrief, ResearchFindingRaw, ResearchLimits } from './types';

const LIMITS: ResearchLimits = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
};

const BRIEF: ResearchBrief = {
  interpretation: 'Revenue by customer segment in 2024, and returns by segment',
  concepts: [
    { name: 'Revenue', displayName: 'Revenue', role: 'measure', status: 'full', definition: 'Money received for orders', source: 'business_model' },
    { name: 'Supplier', displayName: 'Supplier', role: 'entity', status: 'none', definition: null, source: 'business_model' },
  ],
  population: null,
  timeScope: '2024',
  subQuestions: [
    { id: 'sq1', text: 'Revenue per segment in 2024', purpose: 'the main figure', dependsOn: [], concepts: ['Revenue'] },
    { id: 'sq2', text: 'Returns per segment', purpose: 'context', dependsOn: [], concepts: ['Revenue'] },
    { id: 'sq3', text: 'Revenue per supplier', purpose: 'breakdown', dependsOn: [], concepts: ['Revenue'] },
  ],
  noData: ['Supplier'],
  assumptions: ['Revenue is net of discounts'],
  dropped: { concepts: 0, subQuestions: 0 },
  toolCalls: 2,
};

function evidence(over: Partial<Evidence> = {}): Evidence {
  return {
    concepts: [{ name: 'Revenue', definition: 'Money received for orders', rulesApplied: [] }],
    path: [],
    mappings: [{ concept: 'Revenue', dataset: 'orders', fields: ['amount'] }],
    metrics: [{ name: 'total_revenue', expression: 'SUM(orders.amount)', fingerprint: 'abc', usage: 'verbatim' }],
    datasets: ['orders', 'customers'],
    columns: ['orders.amount', 'customers.segment'],
    joins: [],
    filters: [],
    timeWindow: '2024',
    grain: 'segment',
    queries: [{ queryId: 'q1', sql: 'SELECT 1', engine: 'warehouse', rowCount: 2, truncated: false, executedAt: '2026-01-01T00:00:00.000Z' }],
    checks: [{ name: 'total_check', outcome: 'ok', detail: 'groups add up' }],
    caveats: ['The result covers orders with a known segment.'],
    source: 'parsed_sql',
    ...over,
  };
}

const F1: Finding = {
  id: 'f1',
  subQuestionId: 'sq1',
  statement: 'Revenue per segment in 2024',
  status: 'confirmed',
  primary: true,
  columns: ['segment', 'revenue'],
  rowCount: 2,
  truncated: false,
  evidence: evidence(),
};

const F2: Finding = {
  id: 'f2',
  subQuestionId: 'sq2',
  statement: 'Returns per segment',
  status: 'not_answerable',
  reason: 'no_join_path',
  primary: false,
  columns: [],
  rowCount: null,
  truncated: false,
  evidence: evidence({ concepts: [], metrics: [], queries: [], checks: [], caveats: [] }),
};

function raw(id: string, sq: ResearchBrief['subQuestions'][number], over: Partial<ResearchFindingRaw> = {}): ResearchFindingRaw {
  return {
    subQuestionId: sq.id,
    findingId: id,
    subQuestion: sq,
    outcome: 'answered',
    located: null,
    querySpecs: [],
    stepResults: [],
    verificationReport: null,
    routing: null,
    caveats: [],
    cannotAnswer: null,
    assumptions: [],
    resultData: {},
    rowCap: 500,
    truncated: false,
    dependencyIssues: [],
    queries: 1,
    llmCalls: 2,
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    durationMs: 10,
    ...over,
  };
}

const RAW1 = raw('f1', BRIEF.subQuestions[0], {
  stepResults: [{ stepId: 1, description: 'Revenue by segment', strategy: 'sql', sqlResult: { rowCount: 2, columns: ['segment', 'revenue'], data: '' } }],
  resultData: { 1: { columns: ['segment', 'revenue'], rows: [['Consumer', 1200000], ['Corporate', 1500000]], rowCount: 2, truncated: false } },
  assumptions: ['Segments as recorded on the customer'],
});
const RAW2 = raw('f2', BRIEF.subQuestions[1], { outcome: 'not_answerable', reason: 'no_join_path' });
const RAW3 = raw('f3', BRIEF.subQuestions[2], { outcome: 'not_run', reason: 'maxQueries' });

function input(over: Partial<ResearchReportInput> = {}): ResearchReportInput {
  return {
    question: 'How does revenue split by segment in 2024?',
    brief: BRIEF,
    findings: [F1, F2],
    findingsRaw: [RAW1, RAW2],
    stop: null,
    caveats: [],
    startedAt: 0,
    ...over,
  };
}

async function* streamOf(text: string, size = 7) {
  for (let i = 0; i < text.length; i += size) yield new AIMessageChunk({ content: text.slice(i, i + size) });
  yield new AIMessageChunk({ content: '', usage_metadata: { input_tokens: 300, output_tokens: 40, total_tokens: 340 } });
}

const GOOD = [
  'Corporate brought in the most revenue in 2024: {{f1.r2.revenue}}, {{f1.revenue.pct_change}} more than Consumer.',
  '',
  '## What we found',
  '',
  '[f1] Revenue was {{f1.revenue.sum}} across {{f1.row_count}} segments; Corporate had {{f1.r2.revenue}}. This finding is confirmed.',
  '',
  '## What we could not answer',
  '',
  '- Returns per segment: no declared relationship connects the data.',
  '- Supplier: no data is mapped to it yet.',
  '',
  '## Assumptions',
  '',
  '- Revenue is net of discounts',
].join('\n');

describe('research report node (DA4.14)', () => {
  let events: Array<Record<string, any>>;
  let tracer: DataAgentTracer;
  const emit = (e: Record<string, any>) => events.push(e);

  beforeEach(() => {
    events = [];
    tracer = new DataAgentTracer('msg-1', 'anthropic', 'claude', 0, emit as any);
  });

  const chunks = () => events.filter((e) => e.type === 'message_chunk').map((e) => e.content as string);

  it('places every figure from the rows and writes each finding statement', async () => {
    const llm = { stream: jest.fn(async () => streamOf(GOOD)), invoke: jest.fn(), bindTools: jest.fn() };
    const node = createResearchReportNode({ llm, emit, tracer, now: () => 1000 });

    const out = await node(input());

    const { report } = out;
    expect(report.writer).toBe('model');
    expect(report.answer).toContain('Corporate brought in the most revenue in 2024: 1,500,000, +25% more than Consumer.');
    expect(report.answer).toContain('Revenue was 2,700,000 across 2 segments');
    expect(report.answer).not.toMatch(/\{\{|\}\}/);
    expect(report.slots).toEqual({ placed: 5, unknown: 0 });
    expect(report.answerCheck).toEqual({ outcome: 'ok', cited: 0, supported: 0 });
    expect(report.findings[0].statement).toBe('Revenue was 2,700,000 across 2 segments; Corporate had 1,500,000. This finding is confirmed.');
    // A not-answerable finding keeps its sub-question as statement
    expect(report.findings[1].statement).toBe('Returns per segment');
    expect(report.findings[0].evidence.checks.find((c) => c.name === 'answer_numbers')!.outcome).toBe('ok');
    expect(report.unanswered).toEqual([
      { what: 'Returns per segment', reason: 'no_join_path' },
      { what: 'Supplier', reason: 'no_data_yet' },
    ]);
    expect(report.assumptions).toEqual(['Revenue is net of discounts', 'Segments as recorded on the customer']);
    expect(report.stoppedBy).toBeNull();
    expect(report.outsideContext).toBeNull();
    expect(report.totals).toMatchObject({ subQuestions: 2, plannedSubQuestions: 3, durationMs: 1000 });
    expect(out.cannotAnswer).toBeNull();
    expect(out.evidence!.datasets).toEqual(['orders', 'customers']);
    expect(out.evidence!.checks.every((c) => c.detail!.startsWith('f'))).toBe(true);
    expect(out.caveats).toContain('The result covers orders with a known segment.');

    // One call, the explainer model, no tools; the prompt holds ids and values, definitions with their source
    expect(llm.stream).toHaveBeenCalledTimes(1);
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(llm.bindTools).not.toHaveBeenCalled();
    const [trace] = tracer.getTraces();
    expect(trace).toMatchObject({ phase: 'research_report', purpose: 'research_report' });
    const prompt = trace.promptMessages[0].content;
    expect(prompt).toContain('{{f1.revenue.sum}} = 2,700,000');
    expect(prompt).toContain('total_revenue (metric, from the semantic model): SUM(orders.amount)');
    expect(prompt).toContain('Revenue (concept, from the business model): Money received for orders');
    expect(prompt).not.toContain('SELECT 1');

    // Events: report, then text equal to the answer, then phase_complete
    const types = events.map((e) => e.type);
    expect(types.indexOf('report')).toBeLessThan(types.indexOf('text'));
    expect(events.find((e) => e.type === 'text')!.content).toBe(report.answer);
    expect(types[types.length - 1]).toBe('phase_complete');
  });

  it('a report request that times out is aborted, and the report is written in code (DA6.2, #846)', async () => {
    const model = new StubChatModel({ replies: {}, hang: true });
    const limited = new DataAgentTracer('msg-1', 'openai', 'stub', 0, emit as any, undefined, { enabled: true, callTimeoutMs: 40 });
    const out = await createResearchReportNode({ llm: model, emit, tracer: limited })(input());
    const requests = model.requests.stream + model.requests.generate;
    expect(requests).toBeGreaterThan(0);
    expect(model.aborted).toBe(requests);
    expect(out.report.writer).not.toBe('model');
  });

  it('its own limit ends the stage: the rows are shown, and it is no model time-out (#847)', async () => {
    const model = new StubChatModel({ replies: {}, hang: true });
    const own = new DataAgentTracer('msg-1', 'openai', 'stub', 0, emit as any, undefined, { enabled: true });
    const out = await createResearchReportNode({ llm: model, emit, tracer: own, limitMs: 40 })(input());
    expect(model.aborted).toBe(1);
    expect(out.report.writer).toBe('rows');
    expect(out.report.answer).toContain('segment = Corporate, revenue = 1500000');
    expect(out.caveats).toContain('The report text could not be written, so the results are shown as rows.');
    expect(own.timeoutFailure()).toBeNull();
  });

  it('never sends a raw slot id in a streamed chunk', async () => {
    // One character at a time: every slot id is split over many deltas
    const llm = { stream: jest.fn(async () => streamOf(GOOD, 1)), invoke: jest.fn() };
    const node = createResearchReportNode({ llm, emit, tracer });

    const out = await node(input());

    const sent = chunks();
    expect(sent.length).toBeGreaterThan(3);
    for (const c of sent) expect(c).not.toMatch(/\{|\}/);
    expect(sent.join('')).toBe(out.report.answer);
  });

  it('removes, flags and counts a slot id that does not exist', async () => {
    const text = 'Revenue was {{f1.revenue.sum}}. Margin was {{f1.margin.sum}}.\n\n## What we found\n\n[f1] Confirmed.';
    const llm = { stream: jest.fn(async () => streamOf(text)), invoke: jest.fn() };
    const out = await createResearchReportNode({ llm, emit, tracer })(input());
    expect(out.report.answer).toContain('Margin was [figure not available].');
    expect(out.report.slots).toEqual({ placed: 1, unknown: 1 });
    expect(out.caveats.some((c) => c.includes('do not exist in the results'))).toBe(true);
  });

  it('catches a typed unsupported figure and rewrites the report once', async () => {
    const typed = GOOD.replace('{{f1.revenue.sum}}', '3,100,000');
    const llm = {
      stream: jest.fn(async () => streamOf(typed)),
      invoke: jest.fn(async () => new AIMessage({ content: GOOD })),
    };
    const out = await createResearchReportNode({ llm, emit, tracer })(input());

    expect(llm.invoke).toHaveBeenCalledTimes(1);
    expect(tracer.getTraces().map((t) => t.purpose)).toEqual(['research_report', 'research_report_rewrite']);
    expect(tracer.getTraces()[1].promptMessages[0].content).toContain('## Rewrite');
    expect(out.report.writer).toBe('rewritten');
    expect(out.report.answerCheck).toEqual({ outcome: 'rewritten', cited: 0, supported: 0 });
    expect(out.report.answer).toContain('Revenue was 2,700,000');
    expect(out.report.answer).not.toContain('3,100,000');
    expect(out.caveats).toContain(ANSWER_REWRITTEN_CAVEAT);
    expect(out.report.findings[0].status).toBe('confirmed');
  });

  it('a typed figure the rows support is accepted', async () => {
    const typed = GOOD.replace('{{f1.revenue.sum}}', '2.7 million');
    const llm = { stream: jest.fn(async () => streamOf(typed)), invoke: jest.fn() };
    const out = await createResearchReportNode({ llm, emit, tracer })(input());
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(out.report.answerCheck).toEqual({ outcome: 'ok', cited: 1, supported: 1 });
  });

  it('falls back to the rows when the rewrite still types an unsupported figure', async () => {
    const typed = GOOD.replace('{{f1.revenue.sum}}', '3,100,000');
    const llm = {
      stream: jest.fn(async () => streamOf(typed)),
      invoke: jest.fn(async () => new AIMessage({ content: typed })),
    };
    const out = await createResearchReportNode({ llm, emit, tracer })(input());

    expect(out.report.writer).toBe('rows');
    expect(out.report.answerCheck!.outcome).toBe('fallback');
    expect(out.report.answer).toContain('segment = Corporate, revenue = 1500000');
    expect(out.report.answer).toContain('## What we could not answer');
    expect(out.report.answer).not.toContain('3,100,000');
    expect(out.caveats).toContain(ANSWER_FALLBACK_CAVEAT);
    // A fallback makes the finding inconclusive (DATA_AGENT_RESEARCH.md section 2)
    expect(out.report.findings[0]).toMatchObject({ status: 'inconclusive', primary: true });
    expect(out.report.findings[0].evidence.checks.find((c) => c.name === 'answer_numbers')!.outcome).toBe('failed');
  });

  it('a run stopped by a cap says so first and under "What we could not answer"', async () => {
    const stop = { cap: 'maxQueries' as const, limit: 20, used: 20, message: 'Stopped at the maxQueries cap: 20 of 20 queries used.' };
    // The model leaves the cap out of its section: code adds it
    const llm = { stream: jest.fn(async () => streamOf(GOOD)), invoke: jest.fn() };
    const budget = new ResearchBudget(LIMITS, { now: () => 0 });
    budget.llmCalls = LIMITS.maxLlmCalls; // the call cap is spent: the report is still written
    budget.queries = 20;
    const out = await createResearchReportNode({ llm, emit, tracer, budget })(
      input({ stop, findingsRaw: [RAW1, RAW2, RAW3] }),
    );

    const { report } = out;
    expect(report.stoppedBy).toBe('maxQueries');
    expect(report.answer.startsWith('> Stopped at the maxQueries cap: 20 of 20 queries used.')).toBe(true);
    const section = report.answer.split('## What we could not answer')[1].split('## Assumptions')[0];
    expect(section).toContain('Stopped at the maxQueries cap');
    expect(report.unanswered).toEqual([
      { what: 'Returns per segment', reason: 'no_join_path' },
      { what: 'Revenue per supplier', reason: 'maxQueries' },
      { what: 'Supplier', reason: 'no_data_yet' },
      { what: 'The rest of the research', reason: 'maxQueries' },
    ]);
    expect(llm.stream).toHaveBeenCalledTimes(1);
    expect(report.totals.llmCalls).toBe(LIMITS.maxLlmCalls + 1);
    expect(report.totals.queries).toBe(20);
    expect(chunks()[0]).toBe('> Stopped at the maxQueries cap: 20 of 20 queries used.\n\n');
    // The stopped-by line is the prompt's too
    expect(tracer.getTraces()[0].promptMessages[0].content).toContain('The run stopped early');
  });

  it('adds the whole section from the list when the model leaves it out', async () => {
    const text = 'Corporate led.\n\n## What we found\n\n[f1] Revenue was {{f1.revenue.sum}}.\n\n## Assumptions\n\n- None';
    const llm = { stream: jest.fn(async () => streamOf(text)), invoke: jest.fn() };
    const out = await createResearchReportNode({ llm, emit, tracer })(input());
    const a = out.report.answer;
    expect(a.indexOf('## What we could not answer')).toBeGreaterThan(a.indexOf('## What we found'));
    expect(a.indexOf('## What we could not answer')).toBeLessThan(a.indexOf('## Assumptions'));
    expect(a).toContain('- Supplier: the business model defines it, but no data is mapped to it yet.');
  });

  it('with web search on, outside context is a separate call in its own labelled section', async () => {
    const bound = { invoke: jest.fn(async () => new AIMessage({ content: '- Segment shares shifted in 2024 (source: a trade report).' })) };
    const llm = { stream: jest.fn(async () => streamOf(GOOD)), invoke: jest.fn(), bindTools: jest.fn(() => bound) };
    const tool = { type: 'web_search' };
    const out = await createResearchReportNode({ llm, emit, tracer, webSearchTool: tool })(input());

    // The report call has no tools; only the outside-context call binds web search
    expect(llm.bindTools).toHaveBeenCalledTimes(1);
    expect(llm.bindTools).toHaveBeenCalledWith([tool]);
    expect(llm.stream).toHaveBeenCalledTimes(1);
    const traces = tracer.getTraces();
    expect(traces.map((t) => t.phase)).toEqual(['research_report', 'research_outside_context']);
    // It sees no finding and no value
    expect(traces[1].promptMessages[0].content).not.toMatch(/1,500,000|f1|revenue\.sum/);

    const { report } = out;
    expect(report.outsideContext).toBe('- Segment shares shifted in 2024 (source: a trade report).');
    const [main, outside] = report.answer.split('## Outside context');
    expect(outside).toContain('From a web search, not from your data');
    expect(outside).toContain('Segment shares shifted');
    expect(main).not.toContain('Segment shares shifted');
    expect(report.findings[0].statement).not.toContain('Segment shares');
  });

  it('nothing confirmed or inconclusive: a cannotAnswer written in code, no model call', async () => {
    const llm = { stream: jest.fn(), invoke: jest.fn() };
    const out = await createResearchReportNode({ llm, emit, tracer })(
      input({ findings: [F2], findingsRaw: [RAW2] }),
    );
    expect(llm.stream).not.toHaveBeenCalled();
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(out.report.writer).toBe('code');
    expect(out.report.stoppedBy).toBe('refused');
    expect(out.cannotAnswer).toMatchObject({ reason: 'no_join_path' });
    expect(out.report.answer).toContain('The evidence so far does not answer the question.');
    expect(out.report.answer).toContain('- Returns per segment: no declared relationship connects the data it needs.');
    expect(out.llmCalls).toBe(0);
  });

  it('every part refused by the source changes guard (OD.17): the reason is source_changed, in plain words, no model call', async () => {
    const llm = { stream: jest.fn(), invoke: jest.fn() };
    const out = await createResearchReportNode({ llm, emit, tracer })(
      input({
        findings: [{ ...F2, reason: 'source_changed' }],
        findingsRaw: [{ ...RAW2, reason: 'source_changed' }],
      }),
    );
    expect(llm.stream).not.toHaveBeenCalled();
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(out.cannotAnswer).toMatchObject({ reason: 'source_changed' });
    expect(out.report.answer).toContain('a data element it needs changed in the source or no longer works');
    expect(out.report.answer).not.toContain('source_changed');
  });

  it('a failed report call shows the rows (one attempt only)', async () => {
    const llm = {
      stream: jest.fn(async () => {
        throw new Error('provider down');
      }),
      invoke: jest.fn(),
    };
    const out = await createResearchReportNode({ llm, emit, tracer })(input());
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(out.report.writer).toBe('rows');
    expect(out.report.answerCheck).toBeUndefined();
    expect(out.report.findings[0].status).toBe('confirmed');
    expect(out.caveats).toContain('The report text could not be written, so the results are shown as rows.');
  });

  const NO_DATA = 'There is no data for 2026-07-01 to 2026-09-30. The data for orders covers 2023-01-02 to 2026-05-31.';

  it('writes that there is no data for the period first, streamed or not (#855)', async () => {
    const llm = { stream: jest.fn(async () => streamOf(GOOD)), invoke: jest.fn() };
    const out = await createResearchReportNode({ llm, emit, tracer })(input({ noDataText: NO_DATA }));
    expect(chunks()[0]).toBe(`${NO_DATA}\n\n`);
    expect(out.report.answer.startsWith(`${NO_DATA}\n\nCorporate`)).toBe(true);
    const prompt = tracer.getTraces()[0].promptMessages[0].content;
    expect(prompt).toContain(`do not repeat it: ${NO_DATA}`);
    // The finding keeps the status corroboration gave it
    expect(out.report.findings[0].status).toBe('confirmed');
    expect(out.cannotAnswer).toBeNull();

    const failing = { stream: jest.fn(async () => { throw new Error('down'); }), invoke: jest.fn() };
    const rows = await createResearchReportNode({ llm: failing, emit, tracer })(input({ noDataText: NO_DATA }));
    expect(rows.report.writer).toBe('rows');
    expect(rows.report.answer.startsWith(NO_DATA)).toBe(true);
  });

  it('a report cut at the output limit says so (DA6.1); a complete one, and one replaced by the rows, does not', async () => {
    const CUT = 'The answer was cut at the output limit.';
    async function* cutAfter(text: string) {
      yield* streamOf(text);
      yield new AIMessageChunk({ content: '', response_metadata: { finish_reason: 'length' } });
    }
    const run = async (stream: () => AsyncIterable<AIMessageChunk>) =>
      createResearchReportNode({
        llm: { stream: jest.fn(async () => stream()), invoke: jest.fn().mockRejectedValue(new Error('down')), bindTools: jest.fn() },
        emit,
        tracer,
        now: () => 1000,
      })(input());
    expect((await run(() => cutAfter(GOOD))).caveats).toContain(CUT);
    expect((await run(() => streamOf(GOOD))).caveats).not.toContain(CUT);
    const rows = await run(() => cutAfter('Revenue was 987,654 in total.'));
    expect(rows.report.writer).toBe('rows');
    expect(rows.caveats).not.toContain(CUT);
  });
});
