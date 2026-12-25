import { deriveSignals, type DeriveSignalsInput } from './derive-signals';
import { DIAGNOSTIC_SIGNAL_CODES, type DiagnosticSignalCode } from './types';

const signals = (metadata: unknown, over: Partial<DeriveSignalsInput> = {}) => deriveSignals({ metadata, ...over });
const trace = (over: Record<string, unknown> = {}) => ({ phase: 'router', durationMs: 10, ...over });

const clean = {
  routing: { fastPath: true, route: 'simple', tier: 'simple', escalated: false, repairs: 0, conceptCoverage: { checked: true, missing: [], noDataYet: [] } },
  discovery: { retrievalMode: 'datasets' },
  stepResults: [{ stepId: 1, repaired: false, sqlResult: { truncated: false } }],
  verificationReport: { status: 'passed', passed: true, checks: [] },
  evidence: { checks: [{ name: 'a', outcome: 'passed' }] },
  guards: { metricConformance: { checked: true, adapted: [] } },
  answerCheck: { outcome: 'ok' },
  fanOut: [{ stepId: 1, classification: 'safe' }],
};

/** One input that produces each code. Completeness is asserted below. */
const CASES: Record<DiagnosticSignalCode, [string, DeriveSignalsInput, Record<string, unknown>][]> = {
  repair_used: [
    ['simple tier repair', { metadata: { routing: { repairs: 1 } } }, { code: 'repair_used', phase: 'validate' }],
    ['repaired step', { metadata: { stepResults: [{ stepId: 2, repaired: true }] } }, { code: 'repair_used', phase: 'executor', stepId: 2 }],
    ['research answer query', { metadata: { mode: 'deep_research', executedQueries: [{ kind: 'answer', origin: 'repaired' }] } }, { code: 'repair_used', phase: 'executor' }],
    ['research combine query', { metadata: { mode: 'deep_research', executedQueries: [{ kind: 'combine', origin: 'repaired' }] } }, { code: 'repair_used', phase: 'research_combine' }],
  ],
  fallback_taken: [
    ['escalated route', { metadata: { routing: { escalated: true } } }, { code: 'fallback_taken', phase: 'router', name: 'route_escalated' }],
    ['lexical retrieval', { metadata: { discovery: { retrievalMode: 'lexical' } } }, { code: 'fallback_taken', phase: 'grounding', name: 'lexical_retrieval' }],
    ['answer rows', { metadata: { answerCheck: { outcome: 'fallback' } } }, { code: 'fallback_taken', phase: 'explainer', name: 'answer_rows' }],
    ['report rows', { metadata: { research: { report: { writer: 'rows' } } } }, { code: 'fallback_taken', phase: 'research_report', name: 'report_rows' }],
    ['reflection', { metadata: { research: { reflections: [{ fallback: true }] } } }, { code: 'fallback_taken', phase: 'research_reflect', name: 'reflection' }],
    ['concept tools', { metadata: { research: { scope: { toolsUnavailable: { code: 'tools_not_supported' } } } } }, { code: 'fallback_taken', phase: 'research_scope', name: 'concept_tools_unavailable' }],
    ['investigation', { metadata: { research: { subQuestions: [{ investigation: { fallback: 'pipeline', rejected: [] } }] } } }, { code: 'fallback_taken', phase: 'research_investigate', name: 'investigation_pipeline' }],
  ],
  stream_fallback: [
    ['not streamed', { metadata: {}, traces: [trace({ streamFallback: 'not_streamed' })] as never }, { code: 'stream_fallback', phase: 'router', name: 'not_streamed' }],
    ['stream error', { metadata: {}, traces: [trace({ streamFallback: 'stream_error' })] as never }, { code: 'stream_fallback', phase: 'router', name: 'stream_error' }],
  ],
  llm_retry: [
    ['trace attempts', { metadata: {}, traces: [trace({ attempts: 3 })] as never }, { code: 'llm_retry', phase: 'router', count: 2 }],
    ['activity event', { metadata: {}, activity: [{ phase: 'planner', kind: 'llm_retry' }] }, { code: 'llm_retry', phase: 'planner' }],
    // DA6.2 (#846): a node's second try after an unusable reply
    ['invalid output', { metadata: {}, traces: [trace({ phase: 'planner' }), trace({ phase: 'planner', invalidOutputRetry: true })] as never }, { code: 'llm_retry', phase: 'planner' }],
    ['invalid output and attempts', { metadata: {}, traces: [trace({ attempts: 2 }), trace({ attempts: 2, invalidOutputRetry: true })] as never }, { code: 'llm_retry', phase: 'router', count: 3 }],
  ],
  llm_timeout: [
    ['trace', { metadata: {}, traces: [trace({ timedOut: true, failed: true })] as never }, { code: 'llm_timeout', phase: 'router' }],
    ['activity event', { metadata: {}, activity: [{ phase: 'planner', kind: 'llm_timeout' }] }, { code: 'llm_timeout', phase: 'planner' }],
    ['failed message', { metadata: { error: 'llm_timeout', failedPhase: 'executor' } }, { code: 'llm_timeout', phase: 'executor' }],
  ],
  degenerate_output: [
    ['trace', { metadata: {}, traces: [trace({ degenerateOutput: 2 })] as never }, { code: 'degenerate_output', phase: 'router', count: 2 }],
    [
      'activity events',
      {
        metadata: {},
        activity: [
          { phase: 'router', kind: 'llm_retry', detail: { reason: 'degenerate_output' } },
          { phase: 'router', kind: 'llm_retry', detail: { reason: 'timeout' } },
          { phase: 'router', kind: 'llm_timeout', detail: { kind: 'degenerate' } },
        ],
      },
      { code: 'degenerate_output', phase: 'router', count: 2 },
    ],
  ],
  slow_call: [
    ['trace over the limit', { metadata: {}, traces: [trace({ durationMs: 30000 })] as never, slowCallSeconds: 30 }, { code: 'slow_call', phase: 'router' }],
    ['activity event', { metadata: {}, activity: [{ phase: 'sql_builder', kind: 'llm_slow', detail: { callIndex: 1 } }] }, { code: 'slow_call', phase: 'sql_builder' }],
  ],
  result_truncated: [
    ['step result', { metadata: { stepResults: [{ stepId: 3, sqlResult: { truncated: true } }] } }, { code: 'result_truncated', phase: 'executor', stepId: 3 }],
    ['research findings', { metadata: { research: { report: { findings: [{ truncated: true }, { truncated: true }, { truncated: false }] } } } }, { code: 'result_truncated', count: 2 }],
  ],
  guard_fired: [
    ['concept coverage', { metadata: { routing: { conceptCoverage: { checked: true, missing: ['a'], noDataYet: ['b'] } } } }, { code: 'guard_fired', name: 'conceptCoverage', count: 2 }],
    ['ambiguous date', { metadata: { routing: { ambiguousDate: { clarified: true } } } }, { code: 'guard_fired', phase: 'router', name: 'ambiguousDate' }],
    ['ambiguous date at round limit', { metadata: { routing: { ambiguousDate: { roundLimitReached: true } } } }, { code: 'guard_fired', phase: 'router', name: 'ambiguousDate' }],
    ['ambiguous date of a plan (#853)', { metadata: { routing: { tier: 'analytical', ambiguousDate: { clarified: true } } } }, { code: 'guard_fired', phase: 'planner', name: 'ambiguousDate' }],
    ['competing measures (#853)', { metadata: { routing: { tier: 'clarify', fastPath: true, competingMeasures: { checked: true, clarified: true } } } }, { code: 'guard_fired', phase: 'router', name: 'competingMeasures' }],
    ['competing measures, fast path off', { metadata: { routing: { tier: 'analytical', fastPath: false, competingMeasures: { checked: true, roundLimitReached: true } } } }, { code: 'guard_fired', phase: 'planner', name: 'competingMeasures' }],
    ['empty result probe', { metadata: { stepResults: [{ stepId: 1, emptyResultProbe: { outcome: 'genuine_empty' } }] } }, { code: 'guard_fired', phase: 'executor', stepId: 1, name: 'emptyResultProbe' }],
    ['no data for the period', { metadata: { periodCoverage: { overlap: 'none', filters: [] } } }, { code: 'guard_fired', name: 'periodCoverage' }],
    ['a part of the period', { metadata: { periodCoverage: { overlap: 'partial', filters: [] } } }, { code: 'guard_fired', name: 'periodCoverage' }],
    ['metric repair', { metadata: { stepResults: [{ stepId: 1, metricRepair: {} }] } }, { code: 'guard_fired', phase: 'executor', stepId: 1, name: 'metricConformance' }],
    ['unmet requirements', { metadata: { requirements: { checked: [{ outcome: 'unmet' }] } } }, { code: 'guard_fired', name: 'requirementsCheck' }],
    ['requirements sent back', { metadata: { requirements: { sentBack: true, checked: [] } } }, { code: 'guard_fired', name: 'requirementsCheck' }],
    ['answer numbers rewrite', { metadata: { answerCheck: { outcome: 'rewritten' } } }, { code: 'guard_fired', phase: 'explainer', name: 'answerNumbers' }],
    ['report answer numbers', { metadata: { research: { report: { answerCheck: { outcome: 'rewritten' } } } } }, { code: 'guard_fired', phase: 'research_report', name: 'answerNumbers' }],
    ['metric adapted', { metadata: { guards: { metricConformance: { checked: true, adapted: ['m'] } } } }, { code: 'guard_fired', name: 'metricConformance' }],
    ['source changes matched', { metadata: { guards: { sourceChanges: { checked: true, matched: ['orders.amount'] } } } }, { code: 'guard_fired', name: 'sourceChanges' }],
    ['fan-out', { metadata: { fanOut: [{ stepId: 2, classification: 'multi_fact' }] } }, { code: 'guard_fired', stepId: 2, name: 'fanOut' }],
  ],
  check_inconclusive: [
    ['verification inconclusive', { metadata: { verificationReport: { status: 'inconclusive' } } }, { code: 'check_inconclusive', phase: 'verifier', name: 'verification' }],
    ['verification skipped', { metadata: { verificationReport: { status: 'skipped' } } }, { code: 'check_inconclusive', phase: 'verifier', name: 'verification_skipped' }],
    ['evidence checks', { metadata: { evidence: { checks: [{ outcome: 'inconclusive' }, { outcome: 'not_checked' }, { outcome: 'passed' }] } } }, { code: 'check_inconclusive', name: 'evidence_check', count: 2 }],
    ['finding evidence', { metadata: { research: { report: { findings: [{ evidence: { checks: [{ outcome: 'inconclusive' }] } }] } } } }, { code: 'check_inconclusive', name: 'evidence_check' }],
    ['metric conformance unchecked', { metadata: { guards: { metricConformance: { checked: false } } } }, { code: 'check_inconclusive', name: 'metricConformance' }],
    ['source changes unchecked', { metadata: { guards: { sourceChanges: { checked: false, matched: [] } } } }, { code: 'check_inconclusive', name: 'sourceChanges' }],
    ['competing measures unchecked', { metadata: { routing: { competingMeasures: { checked: false } } } }, { code: 'check_inconclusive', name: 'competingMeasures' }],
    ['coverage unchecked', { metadata: { routing: { conceptCoverage: { checked: false } } } }, { code: 'check_inconclusive', name: 'conceptCoverage' }],
    ['requirements inconclusive', { metadata: { requirements: { checked: [{ outcome: 'inconclusive' }] } } }, { code: 'check_inconclusive', name: 'requirementsCheck' }],
    ['period not checked', { metadata: { periodCoverage: { overlap: 'inconclusive', filters: [] } } }, { code: 'check_inconclusive', name: 'periodCoverage' }],
    ['probe inconclusive', { metadata: { stepResults: [{ stepId: 1, emptyResultProbe: { outcome: 'inconclusive' } }] } }, { code: 'check_inconclusive', phase: 'executor', stepId: 1, name: 'emptyResultProbe' }],
    ['declared join check', { metadata: { joinPlan: { steps: [{ stepId: 4, joinCheckSource: 'declared' }] } } }, { code: 'check_inconclusive', phase: 'sql_builder', stepId: 4, name: 'join_check' }],
    ['total check', { metadata: { research: { corroboration: [{ totalCheck: { outcome: 'inconclusive' } }] } } }, { code: 'check_inconclusive', name: 'total_check' }],
    ['second route', { metadata: { research: { corroboration: [{ secondRoute: { outcome: 'inconclusive' } }] } } }, { code: 'check_inconclusive', name: 'second_route' }],
  ],
  clarification_asked: [
    ['router', { metadata: { routing: { route: 'clarify' }, clarificationQuestions: [{}, {}] }, status: 'clarification_needed' }, { code: 'clarification_asked', phase: 'router', count: 2 }],
    ['a plan the router sent on', { metadata: { routing: { route: 'analytical', tier: 'analytical', competingMeasures: { clarified: true } }, clarificationQuestions: [{}] } }, { code: 'clarification_asked', phase: 'planner' }],
    ['planner', { metadata: { clarificationQuestions: [{}] } }, { code: 'clarification_asked', phase: 'planner' }],
    ['research scope', { metadata: { mode: 'deep_research' }, status: 'clarification_needed' }, { code: 'clarification_asked', phase: 'research_scope' }],
  ],
  cannot_answer: [
    ['reason code', { metadata: { cannotAnswer: { reason: 'no_data_yet' } } }, { code: 'cannot_answer', name: 'no_data_yet' }],
    ['research scope', { metadata: { research: { scopeOutcome: 'cannot_answer' } } }, { code: 'cannot_answer' }],
  ],
  budget_exhausted: [
    ['max queries', { metadata: { research: { report: { stoppedBy: 'maxQueries' } } } }, { code: 'budget_exhausted', name: 'maxQueries' }],
    ['budget', { metadata: { research: { report: { stoppedBy: 'budgetUsd' } } } }, { code: 'budget_exhausted', name: 'budgetUsd' }],
  ],
  submit_rejected: [
    [
      'investigation loop',
      { metadata: { research: { subQuestions: [{ investigation: { rejected: [{ code: 'fan_out' }, { code: 'empty_filter' }] } }, { investigation: { rejected: [{ code: 'fan_out' }] } }] } } },
      { code: 'submit_rejected', phase: 'research_investigate', count: 3 },
    ],
  ],
};

describe('deriveSignals', () => {
  it('has a case for every code', () => {
    expect(Object.keys(CASES).sort()).toEqual([...DIAGNOSTIC_SIGNAL_CODES].sort());
  });

  describe.each(DIAGNOSTIC_SIGNAL_CODES.map((c) => [c] as const))('%s', (code) => {
    it.each(CASES[code])('%s', (_label, input, expected) => {
      expect(deriveSignals(input)).toContainEqual(expected);
    });
  });

  it('gives no signal for a clean answer', () => {
    expect(signals(clean, { status: 'complete', traces: [trace()] as never, slowCallSeconds: 30, activity: [] })).toEqual([]);
  });

  it('gives no signal for empty or unusable input', () => {
    for (const metadata of [undefined, null, {}, 'text', []]) expect(signals(metadata)).toEqual([]);
  });

  it('does not count a user stop or enough evidence as an exhausted budget, nor a refusal as one', () => {
    for (const stoppedBy of ['user', 'enough_evidence', 'refused', null]) {
      expect(signals({ research: { report: { stoppedBy } } })).toEqual([]);
    }
  });

  it('does not derive slow calls without a slow call limit', () => {
    expect(signals({}, { traces: [trace({ durationMs: 999999 })] as never })).toEqual([]);
  });

  it('does not count a timeout twice when trace, activity and message all report it', () => {
    const result = signals(
      { error: 'llm_timeout', failedPhase: 'router' },
      { traces: [trace({ timedOut: true })] as never, activity: [{ phase: 'router', kind: 'llm_timeout' }] },
    );
    expect(result).toEqual([{ code: 'llm_timeout', phase: 'router' }]);
  });

  it('orders signals by code, then as found, the same way every time', () => {
    const metadata = {
      cannotAnswer: { reason: 'no_matching_data' },
      stepResults: [
        { stepId: 2, repaired: true, sqlResult: { truncated: true } },
        { stepId: 1, repaired: true },
      ],
      research: { report: { stoppedBy: 'maxLlmCalls' } },
      routing: { escalated: true },
    };
    const first = signals(metadata, { traces: [trace({ attempts: 2 })] as never });
    expect(first.map((s) => s.code)).toEqual([
      'repair_used',
      'repair_used',
      'fallback_taken',
      'llm_retry',
      'result_truncated',
      'cannot_answer',
      'budget_exhausted',
    ]);
    expect(first.slice(0, 2).map((s) => s.stepId)).toEqual([2, 1]);
    expect(signals(metadata, { traces: [trace({ attempts: 2 })] as never })).toEqual(first);
  });

  it('adds up signals that share code, phase, step and name', () => {
    expect(signals({}, { traces: [trace({ attempts: 2 }), trace({ attempts: 3 })] as never })).toEqual([
      { code: 'llm_retry', phase: 'router', count: 3 },
    ]);
  });

  it('never copies free text: question, SQL, refusal reason, check names, messages or a phase that is not an identifier', () => {
    const PLANTED = 'PLANTED';
    const result = signals(
      {
        question: `${PLANTED} question?`,
        error: `${PLANTED} error text`,
        failedPhase: `${PLANTED} phase`,
        cannotAnswer: { reason: `${PLANTED} we hold no revenue data`, detail: `${PLANTED}`, missingConcepts: [PLANTED] },
        clarificationQuestions: [{ question: `${PLANTED}?`, assumption: PLANTED }],
        routing: { repairs: 1, escalated: true, escalationReason: PLANTED, violations: [PLANTED], conceptCoverage: { checked: true, missing: [PLANTED], noDataYet: [] } },
        stepResults: [
          { stepId: 1, repaired: true, description: PLANTED, sql: `SELECT '${PLANTED}'`, sqlResult: { truncated: true }, emptyResultProbe: { outcome: 'inconclusive', filter: PLANTED } },
        ],
        evidence: { checks: [{ name: PLANTED, outcome: 'inconclusive', detail: PLANTED }] },
        requirements: { checked: [{ text: PLANTED, outcome: 'unmet' }] },
        fanOut: [{ stepId: 1, classification: 'fan_out', reasons: [PLANTED] }],
        executedQueries: [{ sql: `SELECT ${PLANTED}`, kind: 'answer', origin: 'repaired' }],
        research: { report: { stoppedBy: `${PLANTED}`, findings: [{ statement: PLANTED, truncated: true }] } },
      },
      {
        status: 'clarification_needed',
        traces: [trace({ phase: `${PLANTED} phase`, attempts: 2, streamFallback: PLANTED, prompt: PLANTED, error: PLANTED })] as never,
        activity: [{ phase: `${PLANTED}!`, kind: 'llm_timeout', detail: { text: PLANTED } }],
      },
    );
    expect(result.length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain(PLANTED);
  });
});

describe('deriveSignals and the source changes guard (OD.17, #585)', () => {
  it('a check that matched nothing is no signal, and the refusal is a cannot_answer with its code', () => {
    expect(signals({ guards: { sourceChanges: { checked: true, matched: [] } } }).filter((s) => s.name === 'sourceChanges')).toEqual([]);
    expect(signals({ cannotAnswer: { reason: 'source_changed' } })).toContainEqual(
      expect.objectContaining({ code: 'cannot_answer', name: 'source_changed' }),
    );
  });
});
