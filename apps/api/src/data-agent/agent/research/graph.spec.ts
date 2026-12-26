/**
 * The research graph (DA4.15, #348): scope → locate → investigate ⇄ reflect →
 * corroborate → report, wired with stubbed stages. Checks the stage order,
 * the end of a run at each scope outcome, the shared executed-query ids and
 * that "Answer now" (an aborted signal) still produces a report.
 */
import { StubChatModel } from '../utils/__tests__/stub-chat-model';
import type { ExecutedQuery } from '../executed-queries/types';
import { buildResearchGraph, collectExecutedQueries, type ResearchGraphDeps } from './graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { tagSubQuestionEvents } from './budget';
import type { ResearchInvestigateResult } from './investigate.node';
import { oneConceptBusiness } from './one-concept-business.fixture';
import type { ResearchReportInput, ResearchReportResult } from './report.node';
import { STOPPED_BEFORE_PLAN_CAVEAT, type ResearchScopeResult } from './scope.node';
import type { Finding, ResearchBrief, ResearchFindingRaw, ResearchLimits } from './types';

const limits: ResearchLimits = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
};

const zero = { prompt: 0, completion: 0, total: 0 };

const brief: ResearchBrief = {
  interpretation: 'Revenue by region in 2025',
  concepts: [
    { name: 'Revenue', displayName: 'Revenue', role: 'measure', status: 'full', definition: null, source: 'business_model' },
  ],
  population: null,
  timeScope: '2025',
  subQuestions: [
    { id: 'sq1', text: 'Revenue by region', purpose: 'the answer', dependsOn: [], concepts: ['Revenue'] },
  ],
  noData: [],
  assumptions: [],
  dropped: { concepts: 0, subQuestions: 0 },
  toolCalls: 2,
};

function scopeResult(over: Partial<ResearchScopeResult>): ResearchScopeResult {
  return {
    outcome: 'brief',
    brief,
    caveats: ['scope caveat'],
    toolCalls: [],
    llmCalls: 1,
    tokensUsed: { prompt: 10, completion: 5, total: 15 },
    durationMs: 1,
    ...over,
  };
}

function executed(id: string, at: string, over: Partial<ExecutedQuery> = {}): ExecutedQuery {
  return {
    id,
    stepId: 1,
    kind: 'step',
    origin: 'model',
    engine: 'warehouse',
    dialect: 'postgresql',
    sql: 'SELECT 1',
    runnableOnSource: true,
    rowCount: 1,
    truncated: false,
    durationMs: 1,
    executedAt: at,
    ...over,
  } as ExecutedQuery;
}

function rawFinding(over: Partial<ResearchFindingRaw> = {}): ResearchFindingRaw {
  return {
    subQuestionId: 'sq1',
    findingId: 'f1',
    subQuestion: brief.subQuestions[0],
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
    rowCap: 10000,
    truncated: false,
    dependencyIssues: [],
    queries: 1,
    llmCalls: 2,
    tokensUsed: { prompt: 100, completion: 50, total: 150 },
    durationMs: 1,
    ...over,
  };
}

function reportResult(input: ResearchReportInput): ResearchReportResult {
  return {
    report: {
      answer: 'The answer',
      findings: input.findings,
      unanswered: [],
      assumptions: [],
      stoppedBy: input.stop ? input.stop.cap : null,
      totals: { subQuestions: 1, plannedSubQuestions: 1, queries: 1, llmCalls: 1, durationMs: 1, costUsd: null, costKnown: false },
      writer: 'code',
      slots: { placed: 0, unknown: 0 },
      outsideContext: null,
    },
    evidence: null,
    caveats: input.caveats ?? [],
    cannotAnswer: null,
    tokensUsed: { prompt: 1, completion: 1, total: 2 },
    llmCalls: 1,
    durationMs: 1,
  };
}

function setup(stages: ResearchGraphDeps['stages'], signal?: AbortSignal) {
  const events: Array<Record<string, any>> = [];
  const emit = (e: Record<string, any>) => events.push(e);
  const discoveryService = { validateQuery: jest.fn(), executeQuery: jest.fn() };
  const report = jest.fn(async (input: ResearchReportInput) => {
    emit({ type: 'report' });
    return reportResult(input);
  });
  const deps: ResearchGraphDeps = {
    graph: {
      llm: {},
      emit,
      tracer: { trace: jest.fn() },
      ontologyId: 'ont-1',
      connectionId: 'conn-1',
      databaseType: 'postgresql',
      discoveryService,
    } as any,
    limits,
    business: { readService: {} as any, slices: {} as any, search: {} as any },
    grounding: {} as any,
    ...(signal ? { signal } : {}),
    stages: { report, ...stages },
  };
  const input = {
    question: 'q',
    chatId: 'c-1',
    messageId: 'm-1',
    userId: 'u-1',
    userPreferences: [],
    ontologyDatasetNames: ['orders'],
  };
  return { deps, events, report, input, discoveryService, run: () => buildResearchGraph(deps).invoke(input) };
}

describe('buildResearchGraph', () => {
  it('hands the day of the run to the scope and investigate stages (#1160)', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const day = { today: '2026-12-25', todayKind: 'local_differs' as const, todayZone: 'America/Costa_Rica' };
    const { deps, input } = setup({
      scope: async (scoped) => {
        seen.push({ today: scoped.today, todayKind: scoped.todayKind });
        return scopeResult({});
      },
      investigate: async (i): Promise<ResearchInvestigateResult> => {
        seen.push({ today: i.today, todayKind: i.todayKind, todayZone: i.todayZone });
        throw new Error('far enough');
      },
    });
    await buildResearchGraph(deps)
      .invoke({ ...input, ...day })
      .catch(() => undefined);
    expect(seen).toEqual([{ today: day.today, todayKind: day.todayKind }, day]);
  });

  it('runs scope, investigate, corroborate and report in order and records every statement once', async () => {
    const order: string[] = [];
    let corroborateDeps: any;
    const finding: Finding = {
      id: 'f1',
      subQuestionId: 'sq1',
      statement: 's',
      status: 'confirmed',
      primary: true,
      columns: [],
      rowCount: 1,
      truncated: false,
      evidence: {} as any,
    };
    const { deps, input, report, discoveryService } = setup({
      scope: async () => {
        order.push('scope');
        return scopeResult({});
      },
      investigate: async (input): Promise<ResearchInvestigateResult> => {
        order.push('investigate');
        expect(input.brief).toBe(brief);
        return {
          research: {
            findingsRaw: [
              rawFinding({
                executedQueries: [executed('q2', '2026-01-01T00:00:02Z', { subQuestionId: 'sq1' }), executed('q1', '2026-01-01T00:00:01Z')],
                combine: {
                  mode: 'duckdb',
                  inputs: [],
                  query: {
                    queryId: 'combine-sq1',
                    kind: 'combine',
                    origin: 'model',
                    engine: 'duckdb',
                    dialect: 'duckdb',
                    sql: 'SELECT * FROM t',
                    runnableOnSource: false,
                    rowCount: 1,
                    truncated: false,
                    durationMs: 1,
                    executedAt: '2026-01-01T00:00:03Z',
                  },
                },
              }),
            ],
            located: [],
            reflections: [],
            brief,
            droppedSubQuestions: [],
            stoppedBy: null,
          },
          caveats: ['loop caveat'],
          durationMs: 1,
        };
      },
      corroborate: (async (raws: ResearchFindingRaw[], d: any) => {
        order.push('corroborate');
        corroborateDeps = d;
        expect(raws).toHaveLength(1);
        for (const check of ['total_check', 'second_route'] as const) {
          d.onQuery({
            stepId: null,
            subQuestionId: 'sq1',
            findingId: 'f1',
            kind: 'corroboration',
            origin: 'code',
            engine: 'warehouse',
            dialect: 'postgresql',
            sql: 'SELECT 2',
            runnableOnSource: true,
            rowCount: 1,
            truncated: false,
            durationMs: 1,
            executedAt: '2026-01-01T00:00:04Z',
            check,
          });
        }
        return { findings: [finding], corroboration: [], queries: [], durationMs: 1 };
      }) as any,
    });

    // The sub-runs used q1 and q2 of the shared counter
    (deps.graph as any).research = { queryIds: { next: 3 } };
    const result = await buildResearchGraph(deps).invoke(input);

    expect(order).toEqual(['scope', 'investigate', 'corroborate']);
    expect(result.outcome).toBe('report');
    // Corroboration gets the run's own (unwrapped) discovery service
    expect(corroborateDeps.discoveryService).toBe(discoveryService);
    // The report gets the corroborated findings, no stop and the scope and loop caveats
    const reportInput = report.mock.calls[0][0];
    expect(reportInput.findings).toEqual([finding]);
    expect(reportInput.stop).toBeNull();
    expect(reportInput.caveats).toEqual(['scope caveat', 'loop caveat']);
    // Every statement once, in run order, with unique ids (corroboration continues the shared counter)
    expect(result.executedQueries.map((q) => q.id)).toEqual(['q1', 'q2', 'combine-sq1', 'q3', 'q4']);
    expect(new Set(result.executedQueries.map((q) => q.id)).size).toBe(5);
    expect(result.executedQueries.map((q) => q.kind)).toEqual(['step', 'step', 'combine', 'corroboration', 'corroboration']);
    expect(result.tokensUsed.total).toBe(15 + 150 + 2);
  });

  it('continues the executed-query id counter of the run for corroboration statements', async () => {
    const counter = { next: 5 };
    const { deps, input } = setup({
      scope: async () => scopeResult({}),
      investigate: async () => ({
        research: { findingsRaw: [rawFinding()], located: [], reflections: [], brief, droppedSubQuestions: [], stoppedBy: null },
        caveats: [],
        durationMs: 1,
      }),
      corroborate: (async (_r: unknown, d: any) => {
        d.onQuery({ subQuestionId: 'sq1', findingId: 'f1', dialect: 'postgresql', sql: 'S', rowCount: 1, truncated: false, durationMs: 1, executedAt: 'x', check: 'total_check' });
        return { findings: [], corroboration: [], queries: [], durationMs: 1 };
      }) as any,
    });
    (deps.graph as any).research = { queryIds: counter };
    const result = await buildResearchGraph(deps).invoke(input);
    expect(result.executedQueries.map((q) => q.id)).toEqual(['q5']);
    expect(counter.next).toBe(6);
  });

  it('ends at scope on a clarification, without a report', async () => {
    const investigate = jest.fn();
    const { run, report } = setup({
      scope: async () =>
        scopeResult({
          outcome: 'clarification',
          clarificationQuestions: [{ question: 'Which revenue?', assumption: 'Net', options: [{ label: 'Net', interpretation: 'after refunds' }] }] as any,
        }),
      investigate,
    });
    const result = await run();
    expect(result.outcome).toBe('clarification');
    expect(result.clarificationQuestions?.[0]).toMatchObject({ question: 'Which revenue?' });
    expect(investigate).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('ends at scope when the scope stage failed', async () => {
    const { run, report } = setup({ scope: async () => scopeResult({ outcome: 'failed', brief: null, error: 'scope_failed' }) });
    const result = await run();
    expect(result.outcome).toBe('failed');
    expect(result.error).toBe('scope_failed');
    expect(report).not.toHaveBeenCalled();
  });

  it('refuses in code when scope cannot answer and has no brief', async () => {
    const { run, report } = setup({
      scope: async () =>
        scopeResult({ outcome: 'cannot_answer', brief: null, cannotAnswer: { reason: 'no_matching_data', detail: 'nothing matches' } as any }),
    });
    const result = await run();
    expect(result.outcome).toBe('cannot_answer');
    expect(result.answer).toContain('nothing matches');
    expect(report).not.toHaveBeenCalled();
  });

  it('writes the report with no findings when scope cannot answer with a brief', async () => {
    const investigate = jest.fn();
    const { run, report } = setup({
      scope: async () => scopeResult({ outcome: 'cannot_answer', cannotAnswer: { reason: 'no_data_yet', detail: 'd' } as any }),
      investigate,
    });
    const result = await run();
    expect(result.outcome).toBe('cannot_answer');
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0].findings).toEqual([]);
    expect(investigate).not.toHaveBeenCalled();
    expect(result.cannotAnswer?.reason).toBe('no_data_yet');
  });

  it('"Answer now": an aborted signal stops the loop with cap user and the report is still written', async () => {
    const controller = new AbortController();
    controller.abort();
    const { run, report, events } = setup(
      {
        scope: async () => scopeResult({}),
        locate: jest.fn(),
      },
      controller.signal,
    );

    const result = await run();

    expect(result.outcome).toBe('report');
    expect(result.stoppedBy?.cap).toBe('user');
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0].stop?.cap).toBe('user');
    const types = events.map((e) => e.type);
    expect(types).toContain('research_stopped');
    expect(types.indexOf('research_stopped')).toBeLessThan(types.indexOf('report'));
    expect(events.find((e) => e.type === 'research_stopped')).toMatchObject({ cap: 'user' });
    expect(result.executedQueries).toEqual([]);
  });
});

describe('the caps stop work in flight (DA6.3, #847)', () => {
  afterEach(() => jest.useRealTimers());

  /** The real scope and report stages over a business layer of one concept, with this model. */
  function realRun(model: StubChatModel, over: Partial<ResearchGraphDeps> = {}) {
    const { deps, events, input } = setup({ locate: jest.fn() }, over.signal);
    const tracer = new DataAgentTracer('m-1', 'openai', 'stub', undefined, deps.graph.emit as any, undefined, {
      enabled: true, startedAt: Date.now(), slowCallMs: 0, callTimeoutMs: 0, maxRetries: 2, reasoningSummary: false, retryBackoffMs: 0,
    });
    const run = buildResearchGraph({
      ...deps,
      ...over,
      graph: { ...deps.graph, llm: model, structuredLlm: model, tracer } as any,
      business: oneConceptBusiness(),
      stages: { locate: jest.fn(), ...over.stages },
    }).invoke(input);
    return { run, events, tracer };
  }

  it('a run whose scope model call hangs ends with a report at maxDurationSeconds', async () => {
    jest.useFakeTimers();
    const model = new StubChatModel({ replies: {}, hang: true });
    const started = Date.now();
    const { run, events, tracer } = realRun(model);
    let ended: number | null = null;
    const done = run.then((r) => {
      ended = Date.now() - started;
      return r;
    });
    await jest.advanceTimersByTimeAsync(299_000);
    expect(ended).toBeNull();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(ended).toBe(300_000);
    const result = await done;

    expect(result.outcome).toBe('report');
    expect(result.stoppedBy?.cap).toBe('maxDurationSeconds');
    expect(result.scope.caveats).toEqual([STOPPED_BEFORE_PLAN_CAVEAT]);
    expect(result.findingsRaw.map((f) => `${f.outcome}:${f.reason}`)).toEqual(['not_run:maxDurationSeconds']);
    expect(result.report?.report.answer).toContain('maxDurationSeconds');
    // The request saw the abort, was not sent again, and is no time limit of the model
    expect(model.requests.generate + model.requests.stream).toBe(1);
    expect(model.aborted).toBe(1);
    expect(tracer.timeoutFailure()).toBeNull();
    expect(JSON.stringify(events)).not.toContain('llm_timeout');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('the report runs after the deadline, within its own limit', async () => {
    jest.useFakeTimers();
    const finding = { id: 'f1', subQuestionId: 'sq1', statement: 's', status: 'confirmed', primary: true, columns: ['n'], rowCount: 1, truncated: false,
      evidence: { concepts: [], path: [], mappings: [], metrics: [], datasets: [], columns: [], joins: [], filters: [], timeWindow: null, grain: null, queries: [], checks: [], caveats: [], source: 'parsed_sql' } } as any;
    const model = new StubChatModel({ replies: {}, hang: true });
    const started = Date.now();
    const { run, tracer } = realRun(model, {
      callMaxMs: 30_000,
      stages: {
        scope: async () => scopeResult({}),
        investigate: async () => {
          await new Promise((resolve) => setTimeout(resolve, 300_000));
          return { research: { findingsRaw: [rawFinding({ resultData: { 1: { columns: ['n'], rows: [[1]], rowCount: 1, truncated: false } } as any })], located: [], reflections: [], brief, droppedSubQuestions: [], stoppedBy: null }, caveats: [], durationMs: 1 } as any;
        },
        corroborate: async () => ({ findings: [finding], corroboration: [] }) as any,
      },
    });
    const done = run.then((r) => ({ r, ms: Date.now() - started }));
    await jest.advanceTimersByTimeAsync(400_000);
    const { r, ms } = await done;
    expect(ms).toBe(330_000);
    expect(r.report?.report.writer).toBe('rows');
    expect(model.aborted).toBeGreaterThan(0);
    expect(tracer.timeoutFailure()).toBeNull();
  });
});

describe('research activity (DA5.1)', () => {
  it('emits corroboration_checked once per finding, tagged with its sub-question, with the status only', async () => {
    const finding = (id: string, sq: string, status: Finding['status']): Finding => ({
      id,
      subQuestionId: sq,
      statement: 'Revenue by region was 100',
      status,
      primary: false,
      columns: [],
      rowCount: 1,
      truncated: false,
      evidence: {} as any,
    });
    const { deps, events, input } = setup({
      scope: async () => scopeResult({}),
      investigate: async (): Promise<ResearchInvestigateResult> => ({
        research: { findingsRaw: [rawFinding({})], located: [], reflections: [], brief, droppedSubQuestions: [], stoppedBy: null },
        caveats: [],
        durationMs: 1,
      }),
      corroborate: (async () => ({
        findings: [finding('f1', 'sq1', 'confirmed'), finding('f2', 'sq2', 'inconclusive')],
        corroboration: [],
        queries: [],
        durationMs: 1,
      })) as any,
    });
    const emit = deps.graph.emit as (e: any) => void;
    (deps.graph as any).tracer = new DataAgentTracer('m-1', 'openai', 'x', undefined, tagSubQuestionEvents(emit), undefined, {
      enabled: true,
      startedAt: Date.now(),
      slowCallMs: 30_000,
      callTimeoutMs: 0,
      maxRetries: 0,
      reasoningSummary: false,
    });
    await buildResearchGraph(deps).invoke(input);
    const checked = events.filter((e) => e.type === 'activity' && e.kind === 'corroboration_checked');
    expect(checked.map((e) => ({ subQuestionId: e.subQuestionId, phase: e.phase, detail: e.detail }))).toEqual([
      { subQuestionId: 'sq1', phase: 'research_corroborate', detail: { findingId: 'f1', status: 'confirmed' } },
      { subQuestionId: 'sq2', phase: 'research_corroborate', detail: { findingId: 'f2', status: 'inconclusive' } },
    ]);
    expect(JSON.stringify(checked)).not.toContain('Revenue');
  });

  it('emits nothing with activity off (a tracer without activity)', async () => {
    const { deps, events, input } = setup({
      scope: async () => scopeResult({}),
      investigate: async (): Promise<ResearchInvestigateResult> => ({
        research: { findingsRaw: [rawFinding({})], located: [], reflections: [], brief, droppedSubQuestions: [], stoppedBy: null },
        caveats: [],
        durationMs: 1,
      }),
      corroborate: (async () => ({ findings: [], corroboration: [], queries: [], durationMs: 1 })) as any,
    });
    (deps.graph as any).tracer = new DataAgentTracer('m-1', 'openai', 'x', undefined, deps.graph.emit as any);
    await buildResearchGraph(deps).invoke(input);
    expect(events.some((e) => e.type === 'activity')).toBe(false);
  });
});

describe('collectExecutedQueries', () => {
  it('orders by executedAt and keeps ties in the order found', () => {
    const a = executed('q1', '2026-01-01T00:00:01Z');
    const b = executed('q2', '2026-01-01T00:00:01Z');
    const c = executed('q3', '2026-01-01T00:00:00Z');
    expect(collectExecutedQueries([rawFinding({ executedQueries: [a, b] })], [c]).map((q) => q.id)).toEqual(['q3', 'q1', 'q2']);
  });
});
