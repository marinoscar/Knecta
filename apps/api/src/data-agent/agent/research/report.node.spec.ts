import { webSearchRefused } from '../tools';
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
import { buildReportPrompt, type ReportPromptFinding, type ReportPromptInput } from './prompts/report.prompt';
import {
  buildUnanswered,
  createResearchReportNode,
  ensureAssumptionsFirst,
  ensureUnansweredSection,
  findingIsOrdered,
  substitutionAssumption,
  substitutionLead,
  unansweredReason,
  type ResearchReportInput,
} from './report.node';
import { buildValueSlots } from './report/value-slots';
import type { Finding, ResearchBrief, ResearchFindingRaw, ResearchLimits, SubstitutedMeasure } from './types';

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

  it('writes each slot in the format of the column of the step that returned the rows (NF.8)', async () => {
    const formatted = raw('f1', BRIEF.subQuestions[0], {
      stepResults: [
        {
          stepId: 1,
          description: 'Revenue by year',
          strategy: 'sql',
          sqlResult: { rowCount: 2, columns: ['order_year', 'revenue'], data: '' },
          columns: [
            { name: 'order_year', label: 'order_year', type: 'number', format: { kind: 'year', source: 'sql' } },
            { name: 'revenue', label: 'revenue', type: 'number', format: { kind: 'amount', decimals: 2, currency: 'USD', source: 'model' } },
          ],
        },
      ],
      resultData: { 1: { columns: ['order_year', 'revenue'], rows: [[2023, 100], [2024, 12480350.75]], rowCount: 2, truncated: false } },
    });
    const llm = { stream: jest.fn(async () => streamOf('[f1] In {{f1.r2.order_year}} revenue was {{f1.r2.revenue}}.')), invoke: jest.fn(), bindTools: jest.fn() };

    const out = await createResearchReportNode({ llm, emit, tracer, now: () => 1000 })(input({ findings: [F1], findingsRaw: [formatted] }));

    expect(out.report.answer).toContain('In 2024 revenue was $12,480,350.75.');
    const prompt = (llm.stream.mock.calls[0] as any[])[0][0].content as string;
    expect(prompt).toContain('{{f1.r1.order_year}} = 2023');
    expect(prompt).not.toContain('{{f1.order_year.sum}}');
  });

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

  it('a refused web search gives no outside context and no second call', async () => {
    const bound = {
      invoke: jest.fn(async () => {
        throw Object.assign(new Error('web search is blocked'), { status: 403 });
      }),
    };
    const llm = { stream: jest.fn(async () => streamOf(GOOD)), invoke: jest.fn(), bindTools: jest.fn(() => bound) };
    const tool = { type: 'web_search' };
    const { report, caveats } = await createResearchReportNode({ llm, emit, tracer, webSearchTool: tool })(input());

    expect(webSearchRefused(tool)).toBe(true);
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(report.outsideContext).toBeNull();
    expect(report.answer).not.toContain('## Outside context');
    expect(caveats).not.toContain('Outside context could not be fetched.');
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

// ─── A measure used in place of the one asked for (#1140) ───

describe('research report: a measure that does not exist (#1140)', () => {
  const NEAREST = { what: 'production per 1,000 ft', basis: 'gas equivalent' };
  const SUB: SubstitutedMeasure = { subQuestionId: 'sq1', substitutesFor: 'sq2', asked: 'oil peer benchmark', used: NEAREST.what, basis: NEAREST.basis, source: 'nearest' };
  const LEAD = 'This answer uses "production per 1,000 ft" (gas equivalent) in place of "oil peer benchmark", which the data does not have.';
  const STATED =
    'The measure asked for ("oil peer benchmark") was not found in the data. "production per 1,000 ft" (gas equivalent), the nearest measure the data has, was used in its place.';
  const F_NF: Finding = { ...F2, reason: 'no_matching_data' };
  const RAW_NF = raw('f2', BRIEF.subQuestions[1], {
    outcome: 'not_answerable',
    reason: 'no_matching_data',
    nearest: NEAREST,
    cannotAnswer: { reason: 'no_matching_data', missingConcepts: ['oil peer benchmark'] },
  });
  const nfInput = (over: Partial<ResearchReportInput> = {}) => input({ findings: [F1, F_NF], findingsRaw: [RAW1, RAW_NF], ...over });
  const emit = () => undefined;
  const tracer = () => new DataAgentTracer('msg-1', 'anthropic', 'claude', 0, emit);
  const write = async (text: string, over: Partial<ResearchReportInput> = {}) => {
    const llm = { stream: jest.fn(async () => streamOf(text)), invoke: jest.fn().mockRejectedValue(new Error('down')) };
    const t = tracer();
    const out = await createResearchReportNode({ llm, emit, tracer: t })(nfInput(over));
    return { ...out, prompt: () => t.getTraces()[0].promptMessages[0].content };
  };
  const assumptionsOf = (answer: string) =>
    answer.split('## Assumptions')[1].split(/\n## /)[0].split('\n').map((l) => l.trim()).filter(Boolean);
  const body = (assumptions: string | null) =>
    ['Corporate led.', '## What we found', '[f1] Revenue was {{f1.revenue.sum}}.', ...(assumptions === null ? [] : ['## Assumptions', assumptions])].join('\n\n');

  it('states the substitution in the first sentence of the answer and tells the writer', async () => {
    const out = await write(GOOD, { substitutedMeasure: [SUB] });
    expect(out.report.answer.startsWith(`${LEAD}\n\nCorporate`)).toBe(true);
    expect(out.report.substitutedMeasure).toEqual([SUB]);
    expect(out.report.assumptions[0]).toBe(STATED);
    expect(out.prompt()).toContain(`do not repeat it: ${LEAD}`);
  });

  it.each([
    ['the section is missing', body(null)],
    ['the line is left out', body('- Revenue is net of discounts')],
    ['the line is lower down', body(`- Revenue is net of discounts\n- ${STATED}`)],
    ['the section says none', body('None.')],
  ])('puts it first under "Assumptions" when %s', async (_name, text) => {
    const out = await write(text, { substitutedMeasure: [SUB] });
    const lines = assumptionsOf(out.report.answer);
    expect(lines[0]).toBe(`- ${STATED}`);
    expect(lines.filter((l) => l === `- ${STATED}`)).toHaveLength(1);
    expect(lines).not.toContain('None.');
  });

  it('states it in a report of rows too', async () => {
    const out = await write('Revenue was 987,654 in total.', { substitutedMeasure: [SUB] });
    expect(out.report.writer).toBe('rows');
    expect(out.report.answer.startsWith(LEAD)).toBe(true);
    expect(assumptionsOf(out.report.answer)[0]).toBe(`- ${STATED}`);
  });

  it('states nothing of a substitution whose replacement was not answered', async () => {
    const out = await write(GOOD, { substitutedMeasure: [{ ...SUB, subQuestionId: 'sq2' }] });
    expect(out.report.answer.startsWith('Corporate')).toBe(true);
    expect(out.report).not.toHaveProperty('substitutedMeasure');
    expect(out.report.assumptions).not.toContain(STATED);
    expect(out.prompt()).not.toContain('This answer uses');
  });

  it('states a restated sub-question that has a result, and no other', async () => {
    const out = await write(GOOD, { restatedSubQuestions: [{ subQuestionId: 'sq1', without: ['sq2'] }, { subQuestionId: 'sq2', without: ['sq9'] }] });
    const line = '"Revenue per segment in 2024" was asked without the result of an earlier step (sq2) that was not found, so it covers the whole population.';
    expect(out.report.assumptions[0]).toBe(line);
    expect(out.report.assumptions.filter((a) => a.includes('whole population'))).toHaveLength(1);
    expect(assumptionsOf(out.report.answer)[0]).toBe(`- ${line}`);
  });

  it('names a measure the agent chose itself as its own, and joins several in one sentence', () => {
    const own: SubstitutedMeasure = { subQuestionId: 'sq3', substitutesFor: 'sq3', asked: 'uptime', used: 'days producing', source: 'agent' };
    expect(substitutionAssumption(own)).toContain('"days producing", a measure the agent chose itself, was used in its place.');
    expect(substitutionLead([SUB, own])).toBe(`${LEAD.replace(', which the data does not have.', '')}, and "days producing" in place of "uptime", which the data does not have.`);
    expect(substitutionLead([])).toBeNull();
  });

  it('leaves a text alone when nothing has to be stated', () => {
    expect(ensureAssumptionsFirst('x\n\n## Assumptions\n\n- a', [], ['a'])).toBe('x\n\n## Assumptions\n\n- a');
  });

  it('carries the nearest measure to the unanswered part and its section', () => {
    const [part] = buildUnanswered(nfInput());
    expect(part).toEqual({ what: 'Returns per segment', reason: 'no_matching_data', missing: ['oil peer benchmark'], nearest: NEAREST });
    const sentence = 'The data does not have oil peer benchmark. The nearest measure it has is "production per 1,000 ft" (gas equivalent)';
    expect(unansweredReason(part)).toContain(sentence);
    expect(ensureUnansweredSection('x', [part], null)).toContain(`- Returns per segment: ${unansweredReason(part)}.`);
    // Added to a section the model wrote without it, and not twice
    const written = ensureUnansweredSection('## What we could not answer\n\n- Returns per segment: not there.', [part], null);
    expect(written).toContain(`- Returns per segment: ${sentence}.`);
    expect(ensureUnansweredSection(written, [part], null)).toBe(written);
  });

  it('takes the nearest measure from the refusal when the finding has none of its own, and omits both without one', () => {
    const fromRefusal = { ...RAW_NF, nearest: undefined, cannotAnswer: { reason: 'no_matching_data' as const, nearest: NEAREST } };
    expect(buildUnanswered(nfInput({ findingsRaw: [RAW1, fromRefusal] }))[0]).toEqual({ what: 'Returns per segment', reason: 'no_matching_data', nearest: NEAREST });
    const none = { ...RAW_NF, nearest: undefined };
    expect(buildUnanswered(nfInput({ findingsRaw: [RAW1, none] }))[0]).toEqual({ what: 'Returns per segment', reason: 'no_matching_data' });
  });

  it('a figure inside the name of the nearest measure is no typed figure', async () => {
    const text = GOOD.replace('## What we found', 'The data has production per 1,000 ft.\n\n## What we found');
    for (const over of [{}, { substitutedMeasure: [SUB] }]) {
      const out = await write(text, over);
      expect(out.report.writer).toBe('model');
      expect(out.report.answerCheck?.outcome).toBe('ok');
    }
    // Without the nearest measure the same figure is unsupported
    const control = await write(text, { findingsRaw: [RAW1, { ...RAW_NF, nearest: undefined }] });
    expect(control.report.writer).toBe('rows');
  });

  it('nothing answered and no substitute: cannot answer with no_matching_data, naming the nearest measure', async () => {
    const out = await write('', { findings: [F_NF], findingsRaw: [RAW_NF] });
    expect(out.cannotAnswer).toMatchObject({ reason: 'no_matching_data' });
    expect(out.report.writer).toBe('code');
    expect(out.report.answer).toContain('The nearest measure it has is "production per 1,000 ft" (gas equivalent).');
  });
});

// ─── A result shown in part (#960) ───

const SUPPLIER_COLUMNS = ['supplier', 'cost'];
const supplierRows = (n: number) =>
  Array.from({ length: n }, (_, i) => [`Supplier ${String(i + 1).padStart(2, '0')}`, (n - i) * 1000]);
const ORDERED_SQL = 'SELECT supplier, SUM(cost) AS cost FROM orders GROUP BY supplier ORDER BY cost DESC';
const UNORDERED_SQL = 'SELECT supplier, SUM(cost) AS cost FROM orders GROUP BY supplier';

function supplierRaw(n: number, sql: string, over: { truncated?: boolean } = {}): ResearchFindingRaw {
  return raw('f1', BRIEF.subQuestions[0], {
    querySpecs: [{ stepId: 1, fullSql: sql } as any],
    stepResults: [{ stepId: 1, description: 'Cost by supplier', strategy: 'sql', sqlResult: { rowCount: n, columns: SUPPLIER_COLUMNS, data: '' } }],
    resultData: { 1: { columns: SUPPLIER_COLUMNS, rows: supplierRows(n), rowCount: n, truncated: over.truncated ?? false } },
  });
}

describe('findingIsOrdered (#960)', () => {
  it('reads the statement of the last step with rows', () => {
    expect(findingIsOrdered(supplierRaw(36, ORDERED_SQL))).toBe(true);
    expect(findingIsOrdered(supplierRaw(36, UNORDERED_SQL))).toBe(false);

    const first = supplierRaw(36, ORDERED_SQL);
    const two = {
      ...first,
      querySpecs: [...first.querySpecs, { stepId: 2, fullSql: UNORDERED_SQL } as any],
      stepResults: [...first.stepResults, { ...first.stepResults[0], stepId: 2 }],
      resultData: { 1: first.resultData[1], 2: first.resultData[1] },
    };
    expect(findingIsOrdered(two)).toBe(false);
  });

  it('reads the repaired statement of a repaired step, not the planned one', () => {
    for (const [planned, repaired, expected] of [
      [UNORDERED_SQL, ORDERED_SQL, true],
      [ORDERED_SQL, UNORDERED_SQL, false],
    ] as const) {
      const r = supplierRaw(36, planned);
      r.stepResults = [{ ...r.stepResults[0], repairedSql: repaired }];
      expect(findingIsOrdered(r)).toBe(expected);
    }
  });

  it('reads with the dialect of the executed query, and tries every grammar without one', () => {
    // TOP is read by the SQL Server grammar and not by the PostgreSQL one
    const sql = 'SELECT TOP 40 supplier, cost FROM orders ORDER BY cost DESC';
    const r = supplierRaw(36, sql);
    expect(findingIsOrdered(r)).toBe(true);
    expect(findingIsOrdered({ ...r, executedQueries: [{ sql, dialect: 'sqlserver' } as any] })).toBe(true);
    expect(findingIsOrdered({ ...r, executedQueries: [{ sql, dialect: 'postgresql' } as any] })).toBe(false);
  });

  it('reads the DuckDB statement of a combined finding', () => {
    const combined = (sql: string) => ({
      // The step's own statement says the opposite: it is not the one read
      ...supplierRaw(36, sql === ORDERED_SQL ? UNORDERED_SQL : ORDERED_SQL),
      engine: 'duckdb' as const,
      combine: { mode: 'duckdb' as const, inputs: [], query: { sql, engine: 'duckdb', dialect: 'duckdb' } as any },
    });
    expect(findingIsOrdered(combined(ORDERED_SQL))).toBe(true);
    expect(findingIsOrdered(combined(UNORDERED_SQL))).toBe(false);
    expect(findingIsOrdered({ ...combined(ORDERED_SQL), combine: { mode: 'duckdb', inputs: [] } })).toBe(false);
  });

  it('is false with no finding, no rows, no statement or one that cannot be read', () => {
    expect(findingIsOrdered(undefined)).toBe(false);
    expect(findingIsOrdered(raw('f1', BRIEF.subQuestions[0]))).toBe(false);
    expect(findingIsOrdered(supplierRaw(36, ''))).toBe(false);
    expect(findingIsOrdered(supplierRaw(36, 'this is not sql ORDER BY'))).toBe(false);
  });
});

describe('report prompt for a result shown in part (#960)', () => {
  function promptFinding(n: number, over: Partial<ReportPromptFinding> = {}, truncated = false): ReportPromptFinding {
    const id = over.id ?? 'f1';
    return {
      id,
      subQuestionId: 'sq1',
      text: 'Cost per supplier',
      purpose: 'the main figure',
      status: 'confirmed',
      columns: SUPPLIER_COLUMNS,
      rowCount: n,
      slots: buildValueSlots({ findingId: id, data: { columns: SUPPLIER_COLUMNS, rows: supplierRows(n), rowCount: n, truncated } }),
      caveats: [],
      ...over,
    };
  }
  const promptOf = (...findings: ReportPromptFinding[]) => {
    const input: ReportPromptInput = {
      question: 'Which suppliers cost most?',
      brief: BRIEF,
      findings,
      unanswered: [],
      assumptions: [],
      caveats: [],
      definitions: [],
      stoppedLine: null,
    };
    return buildReportPrompt(input);
  };
  /** The lines that speak of a ranking. */
  const rankingLines = (prompt: string) => prompt.split('\n').filter((l) => /\b(largest|top|highest)\b/i.test(l));
  const RULES = '## Rules for a result shown in part';

  it('not sorted: forbids "largest" and "top", and allows them nowhere', () => {
    const prompt = promptOf(promptFinding(36, { ordered: false }));

    expect(prompt).toContain('the first 10 of 36 rows');
    expect(prompt).toContain('The other 26 rows are not shown: {{f1.rows.not_shown}}.');
    expect(prompt).toContain('Row order: not sorted. The statement does not sort its rows');
    expect(prompt).toContain(RULES);
    expect(rankingLines(prompt)).toEqual([
      expect.stringContaining('do not call any row the largest, top, highest, first, leading, smallest or lowest, and do not rank the rows'),
    ]);
    expect(prompt).not.toContain('you may rank the listed rows');
    // No row past the head reaches the prompt
    expect(prompt).toContain('Supplier 10');
    expect(prompt).not.toContain('Supplier 11');
    expect(prompt).not.toContain('{{f1.r11.');
  });

  it('a finding with no `ordered` flag is treated as not sorted', () => {
    expect(promptOf(promptFinding(36))).toContain('Row order: not sorted');
  });

  it('sorted: allows r1 to be called the largest', () => {
    const prompt = promptOf(promptFinding(36, { ordered: true }));

    expect(prompt).toContain('Row order: sorted. The statement sorts its rows');
    expect(prompt).toContain('you may rank the listed rows in the order given, and call r1 the largest, top or highest');
    expect(prompt).not.toContain('Row order: not sorted');
    expect(prompt).not.toContain('do not rank the rows');
  });

  it('one finding of each kind: each rule names its own row order', () => {
    const prompt = promptOf(promptFinding(36, { ordered: true }), promptFinding(36, { id: 'f2', ordered: false }));
    expect(prompt).toContain('- "Row order: sorted": you may rank');
    expect(prompt).toContain('- "Row order: not sorted": do not call');
  });

  it('a result cut at its row cap says that more rows exist', () => {
    const prompt = promptOf(promptFinding(36, { ordered: true }, true));
    expect(prompt).toContain('the first 10 of the 36 rows returned');
    expect(prompt).toContain('The result was cut at its row cap, so more rows exist than were returned: say so.');
    expect(prompt).not.toContain('{{f1.cost.sum}}');
  });

  it('20 rows or fewer: nothing about a result shown in part, whatever `ordered` says', () => {
    const prompt = promptOf(promptFinding(20));

    for (const text of [RULES, 'Rows shown in part', 'Row order', 'rows.not_shown', 'rows.count']) {
      expect(prompt).not.toContain(text);
    }
    expect(rankingLines(prompt)).toEqual([]);
    expect(prompt.endsWith('Do not add a caveats section: code lists the caveats.')).toBe(true);
    expect(promptOf(promptFinding(20, { ordered: true }))).toBe(prompt);
    expect(promptOf(promptFinding(20, { ordered: false }))).toBe(prompt);
    // Every cell, as before
    expect(prompt).toContain('{{f1.r20.supplier}} = Supplier 20');
  });
});

describe('research report node, a ranked result of 36 rows (#960)', () => {
  let events: Array<Record<string, any>>;
  let tracer: DataAgentTracer;
  const emit = (e: Record<string, any>) => events.push(e);

  beforeEach(() => {
    events = [];
    tracer = new DataAgentTracer('msg-1', 'anthropic', 'claude', 0, emit as any);
  });

  const F = { ...F1, columns: SUPPLIER_COLUMNS, rowCount: 36 };
  const ranked = (sql = ORDERED_SQL, truncated = false) =>
    input({ question: 'Which suppliers cost most?', findings: [F], findingsRaw: [supplierRaw(36, sql, { truncated })] });
  const report = (paragraph: string) =>
    ['{{f1.r1.supplier}} cost the most.', '', '## What we found', '', `[f1] ${paragraph}`, '', '## Assumptions', '', '- None'].join('\n');
  const PARAGRAPH =
    '{{f1.r1.supplier}} is the largest at {{f1.r1.cost}}, then {{f1.r2.supplier}}. {{f1.rows.not_shown}} of {{f1.rows.count}} suppliers are not shown.';
  const CAVEAT = 'Finding f1: the report could name only the first 10 of the 36 rows of its result; the other 26 are not named.';
  const run = (text: string, data = ranked()) =>
    createResearchReportNode({ llm: new StubChatModel({ replies: {}, text }), emit, tracer })(data);

  it('names the first row through its slot, states the rows not shown, and adds the caveat', async () => {
    const out = await run(report(PARAGRAPH));

    expect(out.report.writer).toBe('model');
    const found = out.report.answer.split('## What we found')[1].split('## Assumptions')[0];
    expect(found).toContain('Supplier 01 is the largest at 36,000, then Supplier 02.');
    expect(found).toContain('26 of 36 suppliers are not shown.');
    expect(out.report.findings[0].statement).toContain('Supplier 01');
    expect(out.report.slots).toEqual({ placed: 6, unknown: 0 });
    // The answer numbers check passes: every figure is a slot
    expect(out.report.answerCheck).toEqual({ outcome: 'ok', cited: 0, supported: 0 });
    expect(out.report.findings[0].evidence.checks.find((c) => c.name === 'answer_numbers')!.outcome).toBe('ok');
    expect(out.report.findings[0].status).toBe('confirmed');
    expect(out.caveats).toContain(CAVEAT);

    const prompt = tracer.getTraces()[0].promptMessages[0].content;
    expect(prompt).toContain('{{f1.r1.supplier}} = Supplier 01');
    expect(prompt).toContain('Row order: sorted');
    expect(prompt).not.toContain('Supplier 11');
    expect(prompt).not.toContain('ORDER BY');
  });

  it('tells the writer that rows of an unsorted statement cannot be ranked', async () => {
    await run(report(PARAGRAPH), ranked(UNORDERED_SQL));
    expect(tracer.getTraces()[0].promptMessages[0].content).toContain('Row order: not sorted');
  });

  it('a slot id of a row that is not listed is left out and flagged', async () => {
    const out = await run(report('{{f1.r11.supplier}} is next.'));
    expect(out.report.answer).not.toContain('Supplier 11');
    expect(out.report.slots.unknown).toBe(1);
  });

  it('a result cut at its row cap: a typed figure of a listed row is supported, and the caveat says "returned"', async () => {
    const out = await run(report('{{f1.r1.supplier}} is the largest at 36,000.'), ranked(ORDERED_SQL, true));
    expect(out.report.answerCheck).toEqual({ outcome: 'ok', cited: 1, supported: 1 });
    expect(out.caveats).toContain(
      'Finding f1: the report could name only the first 10 of the 36 rows returned; the other 26 are not named.',
    );
  });

  it('the row fallback has no such caveat: it lists the rows itself', async () => {
    const out = await run(report('The total was 987,654,321.'));
    expect(out.report.writer).toBe('rows');
    expect(out.caveats.some((c) => c.includes('could name only the first'))).toBe(false);
  });

  it('a result of 20 rows has no caveat', async () => {
    const out = await run(
      report('{{f1.r1.supplier}} is the largest.'),
      input({ findings: [{ ...F, rowCount: 20 }], findingsRaw: [supplierRaw(20, ORDERED_SQL)] }),
    );
    expect(out.caveats.some((c) => c.includes('could name only the first'))).toBe(false);
  });
});
