import { classifyOutcome, computeRunMetrics, countQueryCalls, extractFinalSql } from '../lib/metrics';
import { TimedEvent } from '../lib/types';

const T0 = 1_000_000;
const ev = (offset: number, event: TimedEvent['event']): TimedEvent => ({ at: T0 + offset, event });

/** A normal answered question with one revision-free pass through every phase. */
function happyPath(): TimedEvent[] {
  return [
    ev(0, { type: 'message_start', startedAt: T0 }),
    ev(10, { type: 'discovery_start' }),
    ev(510, { type: 'discovery_complete' }),
    ev(520, { type: 'phase_start', phase: 'planner' }),
    ev(530, { type: 'llm_call_start', phase: 'planner', callIndex: 0 }),
    ev(1530, { type: 'llm_call_end', phase: 'planner', callIndex: 0, promptTokens: 100, completionTokens: 20, totalTokens: 120 }),
    ev(1540, { type: 'phase_artifact', phase: 'planner', artifact: {} }),
    ev(1550, { type: 'phase_complete', phase: 'planner' }),
    ev(1560, { type: 'phase_start', phase: 'sql_builder' }),
    ev(2560, { type: 'llm_call_end', phase: 'sql_builder', callIndex: 1, promptTokens: 300, completionTokens: 60, totalTokens: 360 }),
    ev(2570, { type: 'phase_artifact', phase: 'sql_builder', artifact: [] }),
    ev(2580, { type: 'phase_complete', phase: 'sql_builder' }),
    ev(2590, { type: 'phase_start', phase: 'executor' }),
    ev(2600, { type: 'tool_start', phase: 'executor', stepId: 1, name: 'query_database', args: { sql: 'SELECT 1 LIMIT 10' } }),
    ev(2650, { type: 'tool_end', phase: 'executor', stepId: 1, name: 'query_database', result: 'Pilot OK: 1 rows' }),
    ev(2660, { type: 'tool_start', phase: 'executor', stepId: 1, name: 'query_database', args: { sql: 'SELECT 1' } }),
    ev(2700, { type: 'tool_end', phase: 'executor', stepId: 1, name: 'query_database', result: '1 rows returned' }),
    ev(2710, { type: 'phase_artifact', phase: 'executor', artifact: [] }),
    ev(2720, { type: 'phase_complete', phase: 'executor' }),
    ev(2730, { type: 'phase_start', phase: 'verifier' }),
    ev(2740, { type: 'phase_artifact', phase: 'verifier', artifact: { passed: true, checks: [{ name: 'simple_query_bypass', passed: true }] } }),
    ev(2750, { type: 'phase_complete', phase: 'verifier' }),
    ev(2760, { type: 'phase_start', phase: 'explainer' }),
    ev(3760, { type: 'llm_call_end', phase: 'explainer', callIndex: 2, promptTokens: 200, completionTokens: 80, totalTokens: 280 }),
    ev(3770, { type: 'phase_artifact', phase: 'explainer', artifact: {} }),
    ev(3780, { type: 'text', content: 'The answer is 1.' }),
    ev(3790, { type: 'phase_complete', phase: 'explainer' }),
    ev(3800, {
      type: 'message_complete',
      content: 'The answer is 1.',
      metadata: { revisionsUsed: 1, verificationReport: { passed: true, checks: [{ name: 'simple_query_bypass', passed: true }] } },
    }),
  ];
}

describe('computeRunMetrics', () => {
  it('derives timing, calls, tokens and phase durations from events', () => {
    const m = computeRunMetrics({ events: happyPath(), startedAt: T0, endedAt: T0 + 3900 });
    expect(m.durationMs).toBe(3900);
    expect(m.timeToFirstTextMs).toBe(3780);
    expect(m.llmCalls).toBe(3);
    expect(m.promptTokens).toBe(600);
    expect(m.completionTokens).toBe(160);
    expect(m.totalTokens).toBe(760);
    expect(m.phaseDurationsMs).toMatchObject({ discovery: 500, planner: 1030, sql_builder: 1020, executor: 130, verifier: 20, explainer: 1030 });
    expect(m.revisionsUsed).toBe(1);
    expect(m.outcome).toBe('answer');
    expect(m.finalSql).toBe('SELECT 1');
  });

  it('records the verifier bypass and no fallback on a healthy run', () => {
    const m = computeRunMetrics({ events: happyPath(), startedAt: T0, endedAt: T0 + 3900 });
    expect(m.verifierBypass).toBe(true);
    expect(m.verifierBypassChecks).toEqual(['simple_query_bypass']);
    expect(m.fallbackOccurred).toBe(false);
    expect(m.fallbackReasons).toEqual([]);
  });

  it('counts message_chunk as first text too, and uses the earliest', () => {
    const events = [ev(0, { type: 'message_start' }), ev(400, { type: 'message_chunk', content: 'a' }), ev(900, { type: 'text', content: 'b' })];
    expect(computeRunMetrics({ events, startedAt: T0, endedAt: T0 + 1000 }).timeToFirstTextMs).toBe(400);
  });

  it('reports null time to first text when nothing was written', () => {
    const m = computeRunMetrics({ events: [ev(0, { type: 'message_start' })], startedAt: T0, endedAt: T0 + 10 });
    expect(m.timeToFirstTextMs).toBeNull();
  });

  it('sums phase time across revisions', () => {
    const events = [
      ev(0, { type: 'phase_start', phase: 'sql_builder' }),
      ev(100, { type: 'phase_artifact', phase: 'sql_builder' }),
      ev(110, { type: 'phase_complete', phase: 'sql_builder' }),
      ev(200, { type: 'phase_start', phase: 'sql_builder' }),
      ev(500, { type: 'phase_artifact', phase: 'sql_builder' }),
      ev(520, { type: 'phase_complete', phase: 'sql_builder' }),
    ];
    expect(computeRunMetrics({ events, startedAt: T0, endedAt: T0 + 600 }).phaseDurationsMs.sql_builder).toBe(110 + 320);
  });

  it('flags a fallback when a phase ends without its artifact', () => {
    const events = [ev(0, { type: 'phase_start', phase: 'planner' }), ev(50, { type: 'phase_complete', phase: 'planner' })];
    const m = computeRunMetrics({ events, startedAt: T0, endedAt: T0 + 100 });
    expect(m.fallbackOccurred).toBe(true);
    expect(m.fallbackReasons).toEqual(['planner:no_artifact']);
  });

  it('flags a failed LLM call as a fallback reason', () => {
    const events = [ev(0, { type: 'llm_call_end', phase: 'navigator', error: 'timeout' })];
    const m = computeRunMetrics({ events, startedAt: T0, endedAt: T0 + 10 });
    expect(m.fallbackReasons).toContain('navigator:llm_call_error');
  });

  it('detects the error_bypass check from the verifier artifact', () => {
    const events = [
      ev(0, { type: 'phase_start', phase: 'verifier' }),
      ev(5, { type: 'phase_artifact', phase: 'verifier', artifact: { checks: [{ name: 'error_bypass' }] } }),
      ev(6, { type: 'phase_complete', phase: 'verifier' }),
    ];
    expect(computeRunMetrics({ events, startedAt: T0, endedAt: T0 + 10 }).verifierBypassChecks).toEqual(['error_bypass']);
  });

  it('prefers LlmTrace rows over events for calls and tokens', () => {
    const traces = [
      { phase: 'planner', promptTokens: 10, completionTokens: 5, totalTokens: 15, durationMs: 100 },
      { phase: 'explainer', promptTokens: 20, completionTokens: 5, totalTokens: 25, durationMs: 100 },
    ];
    const m = computeRunMetrics({ events: happyPath(), startedAt: T0, endedAt: T0 + 3900, traces });
    expect(m.llmCalls).toBe(2);
    expect(m.totalTokens).toBe(40);
  });

  it('closes phases left open by a failed run at the end time', () => {
    const events = [ev(0, { type: 'phase_start', phase: 'executor' }), ev(10, { type: 'message_error', message: 'boom' })];
    const m = computeRunMetrics({ events, startedAt: T0, endedAt: T0 + 100 });
    expect(m.phaseDurationsMs.executor).toBe(100);
    expect(m.outcome).toBe('error');
    expect(m.errorMessage).toBe('boom');
  });
});

describe('computeRunMetrics warehouse time (DA2.11)', () => {
  it('sums the warehouse timings of query steps into the "warehouse" pseudo-phase', () => {
    const events: TimedEvent[] = [
      ev(0, { type: 'tool_start', phase: 'executor', stepId: 1, name: 'query_database', args: { sql: 'SELECT 1' } }),
      ev(50, {
        type: 'tool_end', phase: 'executor', stepId: 1, name: 'query_database', result: '1 rows returned',
        warehouse: { validateMs: 3, connectMs: 0, executeMs: 7, rows: 1, truncated: false },
      }),
      ev(60, {
        type: 'tool_error', phase: 'executor', stepId: 2, name: 'query_database', error: 'x',
        warehouse: { validateMs: 4, connectMs: null, executeMs: 0 },
      }),
    ];
    const m = computeRunMetrics({ events, startedAt: T0, endedAt: T0 + 100 });
    expect(m.phaseDurationsMs.warehouse).toBe(14);
  });

  it('adds the empty-result probe time and takes the repaired query as the final SQL (DA3.2)', () => {
    const events: TimedEvent[] = [
      ev(0, { type: 'tool_start', phase: 'executor', stepId: 1, name: 'query_database', args: { sql: "SELECT COUNT(*) FROM t WHERE c = 'A'" } }),
      ev(10, { type: 'tool_start', phase: 'executor', stepId: 1, name: 'empty_result_probe', args: {} }),
      ev(20, { type: 'tool_end', phase: 'executor', stepId: 1, name: 'empty_result_probe', result: 'repaired: 1 filter(s) probed, 1 matched no rows' }),
      ev(30, { type: 'tool_start', phase: 'executor', stepId: 1, name: 'query_database', args: { sql: "SELECT COUNT(*) FROM t WHERE c = 'a'" } }),
      ev(40, {
        type: 'tool_end', phase: 'executor', stepId: 1, name: 'query_database', result: '1 rows returned',
        warehouse: { validateMs: 2, connectMs: 0, executeMs: 3, probeMs: 11 },
      }),
    ];
    const m = computeRunMetrics({ events, startedAt: T0, endedAt: T0 + 100 });
    expect(m.phaseDurationsMs.warehouse).toBe(16);
    expect(extractFinalSql(events)).toBe("SELECT COUNT(*) FROM t WHERE c = 'a'");
  });

  it('has no warehouse phase when no step reported timings', () => {
    const m = computeRunMetrics({ events: happyPath(), startedAt: T0, endedAt: T0 + 5000 });
    expect(m.phaseDurationsMs.warehouse).toBeUndefined();
  });
});

describe('classifyOutcome', () => {
  it('detects clarification from the event or the status', () => {
    expect(classifyOutcome([ev(0, { type: 'clarification_requested', questions: [] })])).toBe('clarification');
    expect(classifyOutcome([ev(0, { type: 'message_complete', status: 'clarification_needed', metadata: {} })])).toBe('clarification');
  });

  it('detects cannot_answer from message metadata', () => {
    expect(classifyOutcome([ev(0, { type: 'message_complete', metadata: { cannotAnswer: { reason: 'no data' } } })])).toBe('cannot_answer');
  });

  it('detects errors', () => {
    expect(classifyOutcome([ev(0, { type: 'message_error', message: 'x' })])).toBe('error');
    expect(classifyOutcome([ev(0, { type: 'message_complete', metadata: { error: 'no_datasets' } })])).toBe('error');
  });

  it('defaults to answer', () => {
    expect(classifyOutcome(happyPath())).toBe('answer');
  });

  it('detects an information answer from the routing tier or the plan (DA3.6)', () => {
    expect(classifyOutcome([ev(0, { type: 'message_complete', metadata: { routing: { tier: 'information' } } })])).toBe('information');
    expect(classifyOutcome([ev(0, { type: 'message_complete', metadata: { plan: { complexity: 'information' } } })])).toBe('information');
  });

  it('classifies an information question refused with no_matching_data as cannot_answer (DA3.6)', () => {
    const metadata = { routing: { tier: 'information' }, cannotAnswer: { reason: 'no_matching_data' } };
    expect(classifyOutcome([ev(0, { type: 'message_complete', metadata })])).toBe('cannot_answer');
  });
});

describe('countQueryCalls (DA3.6)', () => {
  it('counts every query_database call, dry runs included', () => {
    expect(countQueryCalls(happyPath())).toBe(2);
    expect(countQueryCalls([ev(0, { type: 'message_complete', metadata: {} })])).toBe(0);
  });
});

describe('extractFinalSql', () => {
  it('ignores pilot queries', () => {
    expect(extractFinalSql(happyPath())).toBe('SELECT 1');
  });

  it('returns null when only pilots succeeded or SQL failed', () => {
    const events = [
      ev(0, { type: 'tool_start', name: 'query_database', args: { sql: 'SELECT bad' } }),
      ev(1, { type: 'tool_error', name: 'query_database', error: 'syntax' }),
    ];
    expect(extractFinalSql(events)).toBeNull();
  });

  it('uses the repaired SQL and the last revision', () => {
    const events = [
      ev(0, { type: 'tool_start', name: 'query_database', args: { sql: 'SELECT broken LIMIT 10' } }),
      ev(1, { type: 'tool_error', name: 'query_database', error: 'column missing' }),
      ev(2, { type: 'tool_start', name: 'query_database', args: { sql: 'SELECT repaired' } }),
      ev(3, { type: 'tool_end', name: 'query_database', result: '4 rows returned' }),
      ev(4, { type: 'tool_start', name: 'query_database', args: { sql: 'SELECT revised' } }),
      ev(5, { type: 'tool_end', name: 'query_database', result: '1 rows returned' }),
    ];
    expect(extractFinalSql(events)).toBe('SELECT revised');
  });

  it('keeps the earlier SQL when a later one fails', () => {
    const events = [
      ev(0, { type: 'tool_start', name: 'query_database', args: { sql: 'SELECT good' } }),
      ev(1, { type: 'tool_end', name: 'query_database', result: '3 rows returned' }),
      ev(2, { type: 'tool_start', name: 'query_database', args: { sql: 'SELECT worse' } }),
      ev(3, { type: 'tool_error', name: 'query_database', error: 'boom' }),
    ];
    expect(extractFinalSql(events)).toBe('SELECT good');
  });
});
