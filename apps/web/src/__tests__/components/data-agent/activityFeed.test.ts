// The activity model of the line (DA5.2, #472): labels, in-place updates, the
// waiting line, the fallback without activity events, the rebuild from
// metadata and the Deep research grouping. Invented, generic data.
import { describe, it, expect } from 'vitest';
import {
  activityEventsFromMetadata,
  activityLineText,
  buildProgressFeed,
  formatLogTime,
  researchBudgetText,
} from '../../../components/data-agent/progressFeed';
import type { DataAgentActivityKind, DataAgentStreamEvent } from '../../../types';

const T0 = 1_000_000;
/** An `activity` event at `atMs`, arriving then. */
const act = (
  atMs: number,
  kind: DataAgentActivityKind,
  detail: Record<string, unknown> = {},
  phase = 'router',
  subQuestionId?: string,
): DataAgentStreamEvent => ({ type: 'activity', kind, detail, atMs, phase, subQuestionId, receivedAt: T0 + atMs });
const ev = (ms: number, e: DataAgentStreamEvent): DataAgentStreamEvent => ({ ...e, receivedAt: T0 + ms });

const one = (e: DataAgentStreamEvent) => {
  const feed = buildProgressFeed([ev(0, { type: 'message_start' }), e]);
  const last = feed.activity[feed.activity.length - 1];
  return { main: last.main, detail: last.detail, tone: last.tone };
};

describe('activity labels (one map from kind to words)', () => {
  it.each<[string, DataAgentStreamEvent, { main: string; detail?: string; tone?: string }]>([
    ['context_read, follow-up', act(100, 'context_read', { followUp: true }), { main: 'Reading the conversation', detail: 'follow-up of your last question' }],
    ['context_read, new question', act(100, 'context_read', { followUp: false }), { main: 'Reading the conversation', detail: undefined }],
    ['datasets_found', act(300, 'datasets_found', { count: 12, names: ['sales'], more: 11 }, 'grounding'), { main: 'Searching the ontology', detail: '12 datasets match' }],
    ['datasets_found, one', act(300, 'datasets_found', { count: 1 }, 'grounding'), { main: 'Searching the ontology', detail: '1 dataset matches' }],
    ['joins_resolved', act(500, 'joins_resolved', { count: 3 }, 'grounding'), { main: 'Resolving joins', detail: '3 join paths between them' }],
    ['examples_matched', act(550, 'examples_matched', { count: 2 }, 'grounding'), { main: 'Checking verified examples', detail: '2 match' }],
    [
      'llm_sent',
      act(600, 'llm_sent', { callIndex: 0, model: 'model-a', effort: 'medium', promptTokens: 8400 }),
      { main: 'Sent to the model', detail: 'model-a · medium effort · 8,400 tokens of context' },
    ],
    ['llm_first_token', act(900, 'llm_first_token', { callIndex: 0, waitedMs: 300 }), { main: 'Model is replying', detail: undefined }],
    [
      'llm_thinking',
      act(3200, 'llm_thinking', { callIndex: 0, text: 'No dataset holds stores; territory is the closest match' }),
      { main: 'Model is thinking', detail: '“No dataset holds stores; territory is the closest match”' },
    ],
    ['llm_field write request', act(6800, 'llm_field', { callIndex: 0, field: 'route', summary: 'write_request' }), { main: 'Model decided', detail: 'it asks to change data, and data can only be read' }],
    ['llm_field decision', act(6800, 'llm_field', { callIndex: 0, field: 'route', summary: 'simple' }), { main: 'Model decided', detail: 'one query answers this' }],
    [
      'llm_field datasets',
      act(7400, 'llm_field', { callIndex: 0, field: 'datasets', summary: { names: ['territory', 'orders', 'order_lines', 'product'], more: 2 } }),
      { main: 'Model picked the data', detail: 'territory, orders, order_lines, product +2 more' },
    ],
    ['llm_field SQL', act(9000, 'llm_field', { callIndex: 0, field: 'sql', summary: { lines: 14 } }), { main: 'Model is writing the query', detail: '14 lines so far' }],
    ['llm_slow', act(30_000, 'llm_slow', { callIndex: 0, waitedMs: 30_000 }), { main: 'The model is slow to reply', detail: 'no reply for 30 s', tone: 'warning' }],
    ['llm_retry', act(60_000, 'llm_retry', { callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'timeout' }), { main: 'Asking the model again', detail: 'attempt 2 of 2, the reply took too long', tone: 'warning' }],
    ['llm_timeout', act(120_000, 'llm_timeout', { callIndex: 0, limitMs: 120_000 }), { main: 'The model did not reply', detail: 'stopped after 120 s', tone: 'error' }],
    ['llm_timeout idle', act(120_000, 'llm_timeout', { callIndex: 0, limitMs: 120_000, kind: 'idle' }), { main: 'The model did not reply', detail: 'stopped after 120 s', tone: 'error' }],
    ['llm_timeout total', act(300_000, 'llm_timeout', { callIndex: 0, limitMs: 300_000, kind: 'total' }), { main: 'The model did not finish its reply', detail: 'stopped after 300 s', tone: 'error' }],
    ['llm_timeout degenerate', act(9000, 'llm_timeout', { callIndex: 0, limitMs: 0, kind: 'degenerate' }), { main: 'The model stopped making progress', detail: 'the reply went on with blank text only', tone: 'error' }],
    [
      'concept_lookup',
      act(400, 'concept_lookup', { tool: 'search_concepts', concept: 'Sales', used: 6, limit: 15 }, 'research_scope'),
      { main: 'Exploring business concepts', detail: 'Sales · 6 of 15 lookups used' },
    ],
    ['data_located', act(11_000, 'data_located', { datasets: 5, concepts: 3, unmapped: 0 }, 'research_locate'), { main: 'Locating the data', detail: '5 datasets mapped from 3 concepts' }],
    [
      'data_located with unmapped concepts',
      act(11_000, 'data_located', { datasets: 5, concepts: 3, unmapped: 2 }, 'research_locate'),
      { main: 'Locating the data', detail: '5 datasets mapped from 3 concepts · 2 concepts have no data yet' },
    ],
    ['combine_started', act(80_000, 'combine_started', { inputs: 3, engine: 'duckdb' }, 'research_combine'), { main: 'Combining results', detail: '3 inputs · in DuckDB' }],
    ['combine_started in the warehouse', act(80_000, 'combine_started', { inputs: 2, engine: 'warehouse' }, 'research_combine'), { main: 'Combining results', detail: '2 inputs · in the warehouse' }],
    [
      'corroboration_checked',
      act(90_000, 'corroboration_checked', { findingId: 'f1', status: 'confirmed' }, 'research_corroborate'),
      { main: 'Cross-checking the findings', detail: '1 of 1 checked' },
    ],
    ['research_brief', ev(9000, { type: 'research_brief', brief: { subQuestions: [{}, {}, {}, {}] } as never }), { main: 'Brief ready', detail: '4 sub-questions' }],
    [
      'research_stopped',
      ev(100_000, { type: 'research_stopped', cap: 'maxQueries', message: 'Stopped at the query limit.' }),
      { main: 'Stopped at a limit', detail: 'Stopped at the query limit.', tone: 'warning' },
    ],
  ])('%s', (_name, event, expected) => {
    expect(one(event)).toEqual({ main: expected.main, detail: expected.detail, tone: expected.tone ?? 'normal' });
  });

  it('names a sub-question and its finding', () => {
    const feed = buildProgressFeed([
      ev(12_000, { type: 'sub_question_start', subQuestionId: 'sq1', text: 'sales by territory and quarter', index: 1, total: 4 }),
      ev(31_000, { type: 'sub_question_complete', subQuestionId: 'sq1', status: 'confirmed', queries: 2 }),
    ]);
    expect(feed.activity.map((e) => [e.main, e.detail])).toEqual([
      ['Sub-question 1 of 4', 'sales by territory and quarter'],
      ['Finding 1 confirmed', '2 queries'],
    ]);
  });

  it('shows the finding statuses in words and a sub-question that could not be answered in the warning tone', () => {
    const run = (status: string) =>
      buildProgressFeed([
        ev(0, { type: 'sub_question_start', subQuestionId: 'sq1', text: 'x', index: 2, total: 2 }),
        ev(1, { type: 'sub_question_complete', subQuestionId: 'sq1', status, queries: 1 }),
      ]).activity[1];
    expect(run('inconclusive')).toMatchObject({ main: 'Finding 2 inconclusive', tone: 'normal' });
    expect(run('not_answerable')).toMatchObject({ main: 'Finding 2 could not be answered', tone: 'warning' });
  });

  it('keeps at most three concept names and counts the lookups in one row', () => {
    const feed = buildProgressFeed([
      act(100, 'concept_lookup', { concept: 'Sales', used: 1, limit: 15 }, 'research_scope'),
      act(200, 'concept_lookup', { concept: 'Territory', used: 2, limit: 15 }, 'research_scope'),
      act(300, 'concept_lookup', { concept: 'Product line', used: 3, limit: 15 }, 'research_scope'),
      act(400, 'concept_lookup', { concept: 'Customer', used: 4, limit: 15 }, 'research_scope'),
    ]);
    expect(feed.activity).toHaveLength(1);
    expect(feed.activity[0].detail).toBe('Sales, Territory, Product line · 4 of 15 lookups used');
  });
});

describe('in-place updates', () => {
  it('repeated thinking and SQL progress of one call update one row each', () => {
    const feed = buildProgressFeed([
      act(600, 'llm_sent', { callIndex: 1, model: 'model-a' }, 'sql_builder'),
      act(800, 'llm_thinking', { callIndex: 1, text: 'first idea' }, 'sql_builder'),
      act(1300, 'llm_thinking', { callIndex: 1, text: 'second idea' }, 'sql_builder'),
      act(2000, 'llm_field', { callIndex: 1, field: 'sql', summary: { lines: 3 } }, 'sql_builder'),
      act(2500, 'llm_field', { callIndex: 1, field: 'sql', summary: { lines: 9 } }, 'sql_builder'),
      act(3000, 'llm_field', { callIndex: 1, field: 'sql', summary: { lines: 14 } }, 'sql_builder'),
    ]);
    expect(feed.activity.map((e) => e.main)).toEqual(['Sent to the model', 'Model is thinking', 'Model is writing the query']);
    expect(feed.activity[1].detail).toBe('“second idea”');
    expect(feed.activity[2]).toMatchObject({ detail: '14 lines so far', atMs: 2000 });
    expect(feed.current?.main).toBe('Model is writing the query');
  });

  it('keeps two calls apart', () => {
    const feed = buildProgressFeed([
      act(100, 'llm_thinking', { callIndex: 0, text: 'a' }),
      act(200, 'llm_thinking', { callIndex: 1, text: 'b' }, 'planner'),
    ]);
    expect(feed.activity).toHaveLength(2);
  });
});

describe('the current entry', () => {
  it('reads "waiting for the first reply" until the model sends something', () => {
    const sent = act(600, 'llm_sent', { callIndex: 0, model: 'model-a', effort: 'medium' });
    const waiting = buildProgressFeed([sent]);
    expect(waiting.current).toMatchObject({ main: 'Sent to the model', detail: 'waiting for the first reply' });
    // The log keeps what was sent
    expect(waiting.activity[0].detail).toBe('model-a · medium effort');

    const replied = buildProgressFeed([sent, act(900, 'llm_first_token', { callIndex: 0 })]);
    expect(replied.current?.main).toBe('Model is replying');
  });

  it('a new attempt waits for its own first reply', () => {
    const feed = buildProgressFeed([
      act(600, 'llm_sent', { callIndex: 0 }),
      act(30_600, 'llm_slow', { callIndex: 0, waitedMs: 30_000 }),
    ]);
    expect(feed.current).toMatchObject({ main: 'The model is slow to reply', tone: 'warning' });
    expect(feed.line.slow).toBe(true);
    const retried = buildProgressFeed([
      act(600, 'llm_sent', { callIndex: 0 }),
      act(30_600, 'llm_slow', { callIndex: 0, waitedMs: 30_000 }),
      act(60_600, 'llm_retry', { callIndex: 0, attempt: 2, maxAttempts: 2 }),
    ]);
    expect(retried.line.slow).toBe(true);
    const recovered = buildProgressFeed([
      act(600, 'llm_sent', { callIndex: 0 }),
      act(30_600, 'llm_slow', { callIndex: 0, waitedMs: 30_000 }),
      act(31_000, 'llm_first_token', { callIndex: 0 }),
    ]);
    expect(recovered.line.slow).toBe(false);
  });

  it('repeated slow notices of one call update one row', () => {
    const feed = buildProgressFeed([
      act(600, 'llm_sent', { callIndex: 0 }),
      act(30_600, 'llm_slow', { callIndex: 0, waitedMs: 30_000 }),
      act(60_600, 'llm_slow', { callIndex: 0, waitedMs: 60_000 }),
    ]);
    expect(feed.activity.filter((e) => e.main === 'The model is slow to reply')).toHaveLength(1);
    expect(feed.current?.detail).toBe('no reply for 60 s');
  });

  it('a phase row stands for the phase until its own activity arrives', () => {
    const feed = buildProgressFeed([
      ev(0, { type: 'phase_start', phase: 'router' }),
      act(100, 'context_read', { followUp: true }),
      act(600, 'llm_sent', { callIndex: 0 }),
      ev(5000, { type: 'phase_complete', phase: 'router' }),
      ev(5000, { type: 'phase_start', phase: 'executor' }),
    ]);
    expect(feed.activity.map((e) => e.main)).toEqual(['Reading the conversation', 'Sent to the model', 'Running the query']);
    expect(feed.activity.map((e) => e.status)).toEqual(['done', 'done', 'running']);
    expect(feed.current?.main).toBe('Running the query');
  });

  it('a timeout then message_error gives the error tone and the server message', () => {
    const feed = buildProgressFeed([
      act(600, 'llm_sent', { callIndex: 0 }),
      act(120_600, 'llm_timeout', { callIndex: 0, limitMs: 120_000 }),
      ev(120_700, { type: 'message_error', message: 'The model did not reply within 120 s while understanding the question.' }),
    ]);
    expect(feed.line.error).toBe('The model did not reply within 120 s while understanding the question.');
    expect(feed.activity.at(-1)).toMatchObject({ main: 'The model did not reply', tone: 'error' });
    const text = activityLineText(feed, 'failed', 120_700);
    expect(text).toMatchObject({ main: 'The model did not reply within 120 s while understanding the question.', tone: 'error' });
  });
});

describe('fallback without activity events', () => {
  it('shows the phase steps as rows, as before', () => {
    const feed = buildProgressFeed([
      ev(0, { type: 'phase_start', phase: 'router' }),
      ev(800, { type: 'phase_complete', phase: 'router' }),
      ev(800, { type: 'phase_start', phase: 'planner' }),
      ev(2000, { type: 'phase_complete', phase: 'planner' }),
      ev(2000, { type: 'phase_start', phase: 'grounding' }),
      ev(2500, { type: 'phase_complete', phase: 'grounding' }),
      ev(2500, { type: 'phase_start', phase: 'executor' }),
    ]);
    expect(feed.line.hasActivity).toBe(false);
    // Router and planner share their step
    expect(feed.activity.map((e) => e.main)).toEqual(['Understanding the question', 'Finding the data', 'Running the query']);
    expect(feed.activity.map((e) => formatLogTime(e.atMs))).toEqual(['0.0 s', '2.0 s', '2.5 s']);
    expect(feed.current?.main).toBe('Running the query');
  });

  it('counts model calls from llm_call_start when there is no llm_sent', () => {
    const feed = buildProgressFeed([
      ev(0, { type: 'phase_start', phase: 'router' }),
      ev(10, { type: 'llm_call_start', callIndex: 0 }),
      ev(900, { type: 'llm_call_start', callIndex: 1 }),
      ev(1000, { type: 'message_complete' }),
    ]);
    expect(feed.line.modelCalls).toBe(2);
    expect(activityLineText(feed, 'answered', 1000)).toEqual({ main: 'Answered in 1.0 s', detail: '1 step · 2 model calls', tone: 'normal' });
    expect(activityLineText(feed, 'stopped', 17_000)).toEqual({ main: 'Stopped after 17 s', detail: '1 step · 2 model calls', tone: 'normal' });
    expect(activityLineText({ ...feed, line: { ...feed.line, spanMs: null } }, 'stopped', null)?.main).toBe('Stopped');
  });
});

describe('rebuilding from metadata.activity', () => {
  it('builds the same log, every row done, and the finished summary', () => {
    const stored = [
      { phase: 'router', kind: 'context_read' as const, detail: { followUp: true }, atMs: 100 },
      { phase: 'grounding', kind: 'datasets_found' as const, detail: { count: 12 }, atMs: 300 },
      { phase: 'grounding', kind: 'joins_resolved' as const, detail: { count: 3 }, atMs: 500 },
      { phase: 'router', kind: 'llm_sent' as const, detail: { callIndex: 0, model: 'model-a' }, atMs: 600 },
      { phase: 'router', kind: 'llm_thinking' as const, detail: { callIndex: 0, text: 'last summary' }, atMs: 3200 },
      { phase: 'sql_builder', kind: 'llm_sent' as const, detail: { callIndex: 1, model: 'model-a' }, atMs: 7000 },
      { phase: 'sql_builder', kind: 'llm_field' as const, detail: { callIndex: 1, field: 'sql', summary: { lines: 14 } }, atMs: 9000 },
    ];
    const feed = buildProgressFeed(activityEventsFromMetadata(stored), { ended: true });
    expect(feed.activity.map((e) => e.main)).toEqual([
      'Reading the conversation',
      'Searching the ontology',
      'Resolving joins',
      'Sent to the model',
      'Model is thinking',
      'Sent to the model',
      'Model is writing the query',
    ]);
    expect(feed.activity.every((e) => e.status === 'done')).toBe(true);
    expect(feed.line.modelCalls).toBe(2);
    expect(activityLineText(feed, 'answered', 12_000)).toEqual({ main: 'Answered in 12 s', detail: '7 steps · 2 model calls', tone: 'normal' });
  });

  it('ignores a missing or malformed list', () => {
    expect(activityEventsFromMetadata(undefined)).toEqual([]);
    expect(activityEventsFromMetadata([{ phase: 'x' } as never])).toEqual([]);
  });
});

describe('Deep research', () => {
  const budget = (queries: number, costUsd: number) => ({
    subQuestions: 4,
    maxSubQuestions: 8,
    queries,
    maxQueries: 20,
    llmCalls: 6,
    maxLlmCalls: 40,
    elapsedSeconds: 30,
    costUsd,
    costKnown: true,
    budgetUsd: 2,
  });
  const RUN: DataAgentStreamEvent[] = [
    ev(0, { type: 'phase_start', phase: 'research_scope' }),
    act(400, 'concept_lookup', { concept: 'Sales', used: 6, limit: 15 }, 'research_scope'),
    ev(9000, { type: 'research_brief', brief: { subQuestions: [{}, {}, {}, {}] } as never }),
    act(11_000, 'data_located', { datasets: 5, concepts: 3, unmapped: 0 }, 'research_locate'),
    ev(12_000, { type: 'sub_question_start', subQuestionId: 'sq1', text: 'sales by territory and quarter', index: 1, total: 4 }),
    ev(12_100, { type: 'sub_question_start', subQuestionId: 'sq2', text: 'sales by product line in one region', index: 2, total: 4 }),
    // Interleaved: the two sub-runs' events arrive mixed
    act(12_500, 'llm_sent', { callIndex: 0, model: 'model-a' }, 'router', 'sq1'),
    act(12_600, 'llm_sent', { callIndex: 0, model: 'model-a' }, 'router', 'sq2'),
    act(20_000, 'llm_field', { callIndex: 1, field: 'sql', summary: { lines: 8 } }, 'sql_builder', 'sq2'),
    act(24_000, 'llm_field', { callIndex: 1, field: 'sql', summary: { lines: 12 } }, 'sql_builder', 'sq1'),
    act(26_000, 'llm_field', { callIndex: 1, field: 'sql', summary: { lines: 22 } }, 'sql_builder', 'sq2'),
    ev(31_000, { type: 'sub_question_complete', subQuestionId: 'sq1', status: 'confirmed', queries: 2, budget: budget(6, 0.31) }),
    ev(33_000, { type: 'sub_question_start', subQuestionId: 'sq3', text: 'returns and discounts in one region', index: 3, total: 4 }),
  ];

  it('groups each sub-question’s rows under it, with two running at once', () => {
    const feed = buildProgressFeed(RUN);
    expect(feed.activity.map((e) => [e.parentId ?? null, e.main])).toEqual([
      [null, 'Exploring business concepts'],
      [null, 'Brief ready'],
      [null, 'Locating the data'],
      [null, 'Sub-question 1 of 4'],
      ['sq:sq1', 'Sent to the model'],
      ['sq:sq1', 'Model is writing the query'],
      ['sq:sq1', 'Finding 1 confirmed'],
      [null, 'Sub-question 2 of 4'],
      ['sq:sq2', 'Sent to the model'],
      ['sq:sq2', 'Model is writing the query'],
      [null, 'Sub-question 3 of 4'],
    ]);
    // sq2's query row was updated in place, not added twice
    expect(feed.activity[9].detail).toBe('22 lines so far');
    expect(feed.activity.filter((e) => e.group).map((e) => e.status)).toEqual(['done', 'running', 'running']);
    expect(feed.line.research?.running.map((r) => r.text)).toEqual([
      'sales by product line in one region',
      'returns and discounts in one region',
    ]);
  });

  it('writes the budget text from the last snapshot', () => {
    const feed = buildProgressFeed(RUN);
    expect(researchBudgetText(feed.line.research!)).toBe('1 of 4 done · 6 of 20 queries · $0.31 of $2.00');
    expect(activityLineText(feed, 'running', null)).toEqual({
      main: '2 sub-questions running',
      detail: '1 of 4 done · 6 of 20 queries · $0.31 of $2.00',
      tone: 'normal',
    });
  });

  it('names the single running sub-question, and the spend without a limit', () => {
    const feed = buildProgressFeed([
      ...RUN.slice(0, 5),
      ev(31_000, { type: 'sub_question_complete', subQuestionId: 'sqX', status: 'confirmed', queries: 1, budget: { ...budget(3, 0.12), budgetUsd: undefined } }),
    ]);
    expect(activityLineText(feed, 'running', null)?.main).toBe('sales by territory and quarter');
    expect(researchBudgetText(feed.line.research!)).toContain('$0.12 spent');
  });

  it('shows the scope activity before the first sub-question', () => {
    const feed = buildProgressFeed(RUN.slice(0, 2));
    expect(activityLineText(feed, 'running', null)).toEqual({
      main: 'Exploring business concepts',
      detail: 'Sales · 6 of 15 lookups used',
      tone: 'normal',
    });
  });

  it('sums up a finished run', () => {
    const feed = buildProgressFeed([...RUN, ev(65_000, { type: 'message_complete' })]);
    expect(activityLineText(feed, 'answered', 65_000)).toEqual({
      main: 'Researched in 1 min 5 s',
      detail: '3 sub-questions · 6 queries · $0.31',
      tone: 'normal',
    });
    expect(feed.activity.every((e) => e.status === 'done')).toBe(true);
  });

  it('formats the time column to fit "1 min 5 s"', () => {
    expect(formatLogTime(400)).toBe('0.4 s');
    expect(formatLogTime(24_000)).toBe('24 s');
    expect(formatLogTime(65_000)).toBe('1 min 5 s');
  });
});

// The llm_field summaries the API builds (apps/api/src/data-agent/agent/utils/activity.ts, summarizeField)
describe('llm_field summaries as the API sends them', () => {
  const feedOf = (...events: DataAgentStreamEvent[]) => buildProgressFeed([ev(0, { type: 'message_start' }), ...events]).activity;
  const ds = (names: string[], more = 0) => ({ count: names.length + more, names, more });

  it('planner steps: the step count and the datasets from the nested object', () => {
    const rows = feedOf(act(100, 'llm_field', { callIndex: 0, field: 'steps', summary: { count: 3, datasets: ds(['orders', 'regions'], 1) } }, 'planner'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ main: 'Model planned the steps', detail: '3 steps · orders, regions +1 more' });
  });

  it('SQL Builder queries: count and total lines, and the data they read', () => {
    const rows = feedOf(
      act(100, 'llm_field', { callIndex: 1, field: 'queries', summary: { count: 2, lines: [14, 17], datasets: ds(['work_orders', 'assets']) } }, 'sql_builder'),
    );
    expect(rows.map((r) => [r.main, r.detail])).toEqual([
      ['Model is writing the query', '2 queries · 31 lines'],
      ['Model picked the data', 'work_orders, assets'],
    ]);
  });

  it('router query: lines and datasets', () => {
    const rows = feedOf(act(100, 'llm_field', { callIndex: 0, field: 'query', summary: { lines: 9, datasets: ds(['orders']) } }));
    expect(rows.map((r) => [r.main, r.detail])).toEqual([
      ['Model is writing the query', '9 lines so far'],
      ['Model picked the data', 'orders'],
    ]);
  });

  it('reconcileSql has its own row and does not overwrite the query', () => {
    const rows = feedOf(
      act(100, 'llm_field', { callIndex: 2, field: 'sql', summary: { lines: 12 } }, 'validate'),
      act(200, 'llm_field', { callIndex: 2, field: 'reconcileSql', summary: { lines: 5 } }, 'validate'),
    );
    expect(rows.map((r) => [r.main, r.detail])).toEqual([
      ['Model is writing the query', '12 lines so far'],
      ['Model is writing the check query', '5 lines'],
    ]);
  });

  it('counts fold into the call\'s one row; no empty rows', () => {
    const rows = feedOf(
      act(100, 'llm_field', { callIndex: 0, field: 'ambiguities', summary: { count: 0 } }, 'planner'),
      act(150, 'llm_field', { callIndex: 0, field: 'metrics', summary: { count: 3 } }, 'planner'),
      act(200, 'llm_field', { callIndex: 0, field: 'filters', summary: { count: 2 } }, 'planner'),
      act(250, 'llm_field', { callIndex: 0, field: 'acceptanceChecks', summary: { count: 1 } }, 'planner'),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ main: 'Model is planning the steps', detail: '3 metrics · 2 filters · 1 acceptance check' });
    expect(rows.every((r) => r.detail)).toBe(true);
  });

  it('a call with only zero counts adds no row', () => {
    const rows = feedOf(act(100, 'llm_field', { callIndex: 0, field: 'clarificationQuestions', summary: { count: 0 } }, 'planner'));
    expect(rows).toHaveLength(0);
  });

  it('route and counts share one "Model decided" row', () => {
    const rows = feedOf(
      act(100, 'llm_field', { callIndex: 0, field: 'route', summary: 'analytical' }),
      act(200, 'llm_field', { callIndex: 0, field: 'requiredConcepts', summary: { count: 2 } }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ main: 'Model decided', detail: 'this needs a plan of several steps · 2 required concepts' });
  });

  it('reflect: decision add with the add count', () => {
    const rows = feedOf(
      act(100, 'llm_field', { callIndex: 3, field: 'decision', summary: 'add' }, 'research_reflect'),
      act(200, 'llm_field', { callIndex: 3, field: 'add', summary: { count: 2 } }, 'research_reflect'),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ main: 'Model decided', detail: 'investigate further · +2 new sub-questions' });
  });

  it('reflect: drop and stop read as words', () => {
    expect(feedOf(act(100, 'llm_field', { callIndex: 3, field: 'decision', summary: 'drop' }, 'research_reflect'))[0].detail).toBe('drop sub-questions that cannot help');
    expect(feedOf(act(100, 'llm_field', { callIndex: 3, field: 'decision', summary: 'stop' }, 'research_reflect'))[0].detail).toBe('enough evidence to write the report');
  });

  it('scope counts fold into one row', () => {
    const rows = feedOf(
      act(100, 'llm_field', { callIndex: 0, field: 'concepts', summary: { count: 4 } }, 'research_scope'),
      act(200, 'llm_field', { callIndex: 0, field: 'subQuestions', summary: { count: 5 } }, 'research_scope'),
      act(300, 'llm_field', { callIndex: 0, field: 'noData', summary: { count: 1 } }, 'research_scope'),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ main: 'Model is scoping the research', detail: '4 concepts · 5 sub-questions · 1 concept without data' });
  });

  it('shouldClarify true says so; false, confidenceLevel and followUpOf add no row', () => {
    expect(feedOf(act(100, 'llm_field', { callIndex: 0, field: 'shouldClarify', summary: true }))[0]).toMatchObject({
      main: 'Model decided',
      detail: 'will ask a clarifying question',
    });
    expect(
      feedOf(
        act(100, 'llm_field', { callIndex: 0, field: 'shouldClarify', summary: false }),
        act(150, 'llm_field', { callIndex: 0, field: 'confidenceLevel', summary: 'high' }),
        act(200, 'llm_field', { callIndex: 0, field: 'followUpOf', summary: 'previous' }),
      ),
    ).toHaveLength(0);
  });

  it('datasets field with no names adds no row', () => {
    expect(feedOf(act(100, 'llm_field', { callIndex: 0, field: 'datasetsUsed', summary: { count: 0, names: [], more: 0 } }))).toHaveLength(0);
  });

  it.each([
    ['timeout', 'the reply took too long'],
    ['total_timeout', 'the reply took too long'],
    ['degenerate_output', 'the model stopped making progress'],
    ['output_limit', 'the reply was cut at the output limit'],
    ['error', 'the request failed'],
    ['invalid_output', 'the reply was not valid'],
  ])('llm_retry says why the model is asked again: %s (#846)', (reason, phrase) => {
    const [row] = feedOf(act(100, 'llm_retry', { callIndex: 0, attempt: 2, maxAttempts: 4, reason }));
    expect(row).toMatchObject({ main: 'Asking the model again', detail: `attempt 2 of 4, ${phrase}` });
  });

  it('llm_retry with an unknown reason shows the attempt only', () => {
    expect(feedOf(act(100, 'llm_retry', { callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'new_reason' }))[0].detail).toBe('attempt 2 of 2');
  });

  it('a second try of the step after a retry of its call has a row of its own (#846)', () => {
    const rows = feedOf(
      act(100, 'llm_retry', { callIndex: 0, attempt: 2, maxAttempts: 4, reason: 'timeout' }),
      act(200, 'llm_retry', { callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'invalid_output' }),
    );
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
  });

  it('llm_retry without a call index gets a stable id per phase and attempt', () => {
    const events = [
      act(100, 'llm_retry', { callIndex: null, attempt: 2, maxAttempts: 3, reason: 'invalid_output' }),
      act(200, 'llm_retry', { callIndex: null, attempt: 3, maxAttempts: 3, reason: 'invalid_output' }),
    ];
    const a = feedOf(...events);
    const b = feedOf(...events);
    expect(a.map((r) => r.detail)).toEqual(['attempt 2 of 3, the reply was not valid', 'attempt 3 of 3, the reply was not valid']);
    expect(a.map((r) => r.id)).toEqual(b.map((r) => r.id));
    expect(a.some((r) => r.id.includes('?'))).toBe(false);
  });
});
