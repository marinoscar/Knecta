/**
 * #859: the investigation loop of a sub-question. A scripted tool-calling model
 * over the real tools, checks, budget and code verifier; the warehouse and the
 * grounding service are stubs.
 */
import { Logger } from '@nestjs/common';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ContextPack, ContextPackDataset } from '../../../ontologies/grounding/grounding.types';
import { QueryDatasets } from '../../../semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../../../semantic-models/sources/dataset-statement-discovery';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { todayLine } from '../prompts/output-rules.prompt';
import { ResearchBudget, tagSubQuestionEvents } from './budget';
import { createResearchInvestigateNode } from './investigate.node';
import { CALL_A_TOOL, INVESTIGATION_RULES } from './prompts/investigate.prompt';
import { runSubQuestion } from './sub-run';
import { NO_REASONING_CAVEAT, PIPELINE_FALLBACK_CAVEAT, runSubQuestionWithTools, type ToolModelState } from './tool-sub-run';
import type { ResearchLimits, ResearchSubQuestion } from './types';

jest.mock('./sub-run', () => {
  const actual = jest.requireActual('./sub-run');
  return { ...actual, runSubQuestion: jest.fn(actual.runSubQuestion) };
});

const CONN = '11111111-1111-4111-8111-111111111111';
const DATASETS = [
  { name: 'shipments', fields: ['id', 'supplier_id', 'late_days', 'shipped_on'] },
  { name: 'suppliers', fields: ['id', 'supplier_name'] },
];
const EDGE = { relationshipName: 'shipments_supplier', fromDataset: 'shipments', toDataset: 'suppliers', fromColumns: ['supplier_id'], toColumns: ['id'] };
const yamlOf = (d: (typeof DATASETS)[number]) => `name: ${d.name}\nprimary_key: [id]\nfields:\n${d.fields.map((f) => `  - name: ${f}\n    label: ${f.replace(/_/g, ' ')}\n`).join('')}`;
const MODEL = {
  semantic_model: [
    {
      name: 'm',
      datasets: DATASETS.map((d) => ({
        name: d.name, source: `shop.public.${d.name}`, primary_key: ['id'],
        fields: d.fields.map((name) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } })),
      })),
    },
  ],
};
const METRIC = { name: 'late_rate', expression: 'AVG(CASE WHEN late_days > 0 THEN 1.0 ELSE 0 END)', datasets: ['shipments'], description: 'Share of late shipments', synonyms: [] };

const pack = (names: string[], over: Partial<ContextPack> = {}): ContextPack =>
  ({
    ontologyId: 'ont',
    datasets: DATASETS.filter((d) => names.includes(d.name)).map(
      (d): ContextPackDataset => ({ name: d.name, source: `shop.public.${d.name}`, description: '', yaml: yamlOf(d), role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false }),
    ),
    joins: { status: names.length > 1 ? 'ok' : 'single' },
    relationships: names.length > 1 ? [EDGE] : [],
    metrics: [], valueMatches: [], fieldValues: [], verifiedExamples: [], warnings: [], ...over,
  }) as unknown as ContextPack;

const GOOD = 'SELECT s.supplier_name, COUNT(*) AS shipments FROM public.shipments t JOIN public.suppliers s ON t.supplier_id = s.id GROUP BY s.supplier_name';
const UNDECLARED = 'SELECT s.supplier_name, COUNT(*) AS shipments FROM public.shipments t JOIN public.suppliers s ON t.id = s.id GROUP BY s.supplier_name';
const PROBE = 'SELECT COUNT(*) AS n FROM public.suppliers';

type Call = { name: string; args: Record<string, unknown> };
type Turn = Call[] | Error | ((messages: BaseMessage[], options?: { signal?: AbortSignal }) => Promise<unknown>);
const retrieve = (query = 'supplier of a shipment'): Call => ({ name: 'retrieve', args: { query } });
const probe = (sql = PROBE): Call => ({ name: 'probe_sql', args: { sql, purpose: 'Look at the suppliers' } });
const submit = (sql = GOOD, over: Record<string, unknown> = {}): Call => ({ name: 'submit', args: { sql, measures: ['shipments'], assumptions: [], ...over } });
const giveUp = (): Call => ({ name: 'submit', args: { cannotAnswer: { reason: 'no_matching_data', missing: ['supplier'] }, measures: [], assumptions: [] } });

const LIMITS: ResearchLimits = {
  maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 3, budgetUsd: 2, intermediateRowCap: 10000,
  investigation: { mode: 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 },
};
const SQ: ResearchSubQuestion = { id: 'sq2', text: 'How many shipments did each supplier send?', purpose: 'Compare suppliers', dependsOn: [], concepts: ['Shipment'] };

function setup(
  turns: Turn[],
  over: {
    start?: ContextPack; found?: ContextPack; limits?: Partial<ResearchLimits>; calls?: number; signal?: AbortSignal; modelState?: ToolModelState;
    withoutReasoning?: Turn[] | null; noTools?: boolean; rows?: unknown[][]; subQuestion?: ResearchSubQuestion; guards?: Record<string, unknown>;
    sourceChanges?: { check: jest.Mock };
    /** #962: where the brief's time scope comes from, and what the investigate node passes for it. */
    periodSource?: 'none' | 'data';
    periodFromQuestion?: boolean;
    /** #1160: what the run says of its day beside `today`. */
    day?: Record<string, string>;
  } = {},
) {
  const prompts: BaseMessage[][] = [];
  const bound: Array<{ name: string }[]> = [];
  const model = (script: Turn[]) => {
    const queue = [...script];
    let n = 0;
    return {
      bindTools: (tools: { name: string }[]) => {
        bound.push(tools);
        return {
          invoke: async (messages: BaseMessage[], options?: { signal?: AbortSignal }) => {
            prompts.push([...messages]);
            const turn = queue.shift() ?? [];
            if (turn instanceof Error) throw turn;
            if (typeof turn === 'function') return turn(messages, options);
            n += 1;
            return new AIMessage({ content: '', tool_calls: turn.map((c, i) => ({ ...c, id: `c${n}_${i}`, type: 'tool_call' as const })), usage_metadata: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } });
          },
        };
      },
    };
  };
  const service = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true } }),
    executeQuery: jest.fn(async (_c: string, sql: string) => ({
      data: sql === PROBE
        ? { columns: ['n'], rows: [[4242]], rowCount: 1, truncated: false }
        : { columns: ['supplier_name', 'shipments'], rows: over.rows ?? [['Acorn', 12], ['Birch', 7]], rowCount: (over.rows ?? [1, 2]).length, truncated: false },
    })),
  };
  const events: Record<string, unknown>[] = [];
  const emit = (e: any) => void events.push(e);
  const tracer = new DataAgentTracer('m1', 'openai', 'test-model', undefined, tagSubQuestionEvents(emit), undefined, { enabled: true } as never);
  const limits = { ...LIMITS, ...over.limits, investigation: { ...LIMITS.investigation!, ...(over.calls ? { maxToolCallsPerSubQuestion: over.calls } : {}) } };
  const budget = new ResearchBudget(limits, { signal: over.signal });
  const grounding = { buildContextPackForSubQuestion: jest.fn().mockResolvedValue(over.found ?? pack(['shipments', 'suppliers'])) };
  const queryDatasets = new QueryDatasets(MODEL, [{ key: 'main', connectionId: CONN, databaseName: 'shop', dbType: 'postgresql' } as never]);
  const graph = () =>
    ({
      llm: {}, structuredLlm: {}, ontologyId: 'ont', connectionId: CONN, databaseName: 'shop', databaseType: 'postgresql', emit, tracer,
      discoveryService: withQueryDatasets(service as never, queryDatasets, {}),
      joinPathResolver: { resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: [], bridgeDatasets: [], edges: [EDGE] } }) },
      toolModels: {
        research_investigate: { model: over.noTools ? {} : model(turns), withoutReasoning: over.withoutReasoning ? model(over.withoutReasoning) : null },
      },
      ...(over.guards ? { guards: over.guards } : {}),
      ...(over.sourceChanges ? { sourceChanges: over.sourceChanges } : {}),
    }) as never;
  const run = () =>
    runSubQuestionWithTools(over.subQuestion ?? SQ, { located: { subQuestionId: 'sq2' } as never, pack: over.start ?? pack(['shipments']) }, {
      graph: graph(),
      budget,
      rowCap: 5000,
      signal: budget.deadlineSignal(),
      run: { chatId: 'c1', messageId: 'm1', userId: 'u1', userPreferences: [], ontologyDatasetNames: [], today: '2026-05-10', ...over.day },
      grounding: grounding as never,
      brief: { interpretation: 'Suppliers by shipments', population: null, timeScope: null, ...(over.periodSource ? { periodSource: over.periodSource } : {}) },
      ...(over.periodFromQuestion === undefined ? {} : { periodFromQuestion: over.periodFromQuestion }),
      connection: { connectionId: CONN, databaseName: 'shop', databaseType: 'postgresql' },
      ...(over.modelState ? { modelState: over.modelState } : {}),
    });
  const activity = () => events.filter((a: any) => a.type === 'activity' && ['retrieve_done', 'probe_done', 'submit_checked'].includes(a.kind)).map((a: any) => ({ sq: a.subQuestionId, kind: a.kind, ...a.detail }));
  const toolTexts = () => prompts[prompts.length - 1].filter((m) => m._getType() === 'tool').map((m) => String(m.content));
  return { run, graph, service, prompts, bound, events, tracer, budget, grounding, activity, toolTexts };
}

const logs: string[] = [];
beforeAll(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, level).mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
});
beforeEach(() => void (logs.length = 0));
afterAll(() => jest.restoreAllMocks());

describe('runSubQuestionWithTools (#859)', () => {
  it('finds the dataset the starting pack lacks, probes, and answers with a declared join', async () => {
    const t = setup([[retrieve()], [probe()], [submit()]]);
    const r = await t.run();

    expect(r.error).toBeNull();
    expect(r.cannotAnswer).toBeNull();
    expect(r.investigation).toEqual({ mode: 'tools', toolCalls: 3, retrieves: 1, probes: 1, submits: 1, rejected: [] });
    expect(r.resultData[1]).toEqual({ columns: ['supplier_name', 'shipments'], rows: [['Acorn', 12], ['Birch', 7]], rowCount: 2, truncated: false });
    expect(r.querySpecs).toEqual([expect.objectContaining({ fullSql: GOOD, datasetsUsed: ['shipments', 'suppliers'], relationshipsUsed: ['shipments_supplier'], groupByColumns: ['supplier_name'], dryRunPassed: true })]);
    expect(r.verificationReport?.status).toBe('passed');
    expect(r.stepResults[0].columns?.map((c) => c.label)).toEqual(['supplier name', 'shipments']);
    expect(r.joinPlan?.steps?.[0]).toMatchObject({ relationshipsUsed: ['shipments_supplier'], joinCheckSource: 'parsed_sql' });
    expect(r.pack?.datasets.map((d) => d.name)).toEqual(['shipments', 'suppliers']);
    expect(r.exploration?.map((c) => c.tool)).toEqual(['retrieve', 'probe_sql', 'submit']);
    expect([r.queries, r.llmCalls, r.tokensUsed.total]).toEqual([2, 3, 330]);

    expect(r.executedQueries.map((q) => [q.kind, q.sql, q.purpose, q.subQuestionId, q.findingId])).toEqual([
      ['exploration', PROBE, 'Look at the suppliers', 'sq2', 'f2'],
      ['answer', GOOD, undefined, 'sq2', 'f2'],
    ]);
    expect(r.stepResults[0].queryId).toBe(r.executedQueries[1].id);
    expect(t.activity()).toEqual([
      { sq: 'sq2', kind: 'retrieve_done', datasetsAdded: 1 },
      { sq: 'sq2', kind: 'probe_done', rowCount: 1 },
      { sq: 'sq2', kind: 'submit_checked', accepted: true },
    ]);
  });

  it('sends and keeps the number formats of the answering statement (NF.1)', async () => {
    const t = setup([[retrieve()], [submit()]]);
    const r = await t.run();

    const count = { kind: 'count', decimals: 0, source: 'sql' };
    expect(r.stepResults[0].columns?.map((c) => c.format)).toEqual([undefined, count]);
    expect(t.events.find((e) => e.type === 'step_result')?.formats).toEqual([null, count]);
  });

  it('gives the model the rules, the day, the pack as data and exactly three tools', async () => {
    const t = setup([[submit('SELECT COUNT(*) AS shipments FROM public.shipments')]]);
    await t.run();
    const system = String(t.prompts[0][0].content);
    INVESTIGATION_RULES.forEach((rule, i) => expect(system).toContain(`${i + 1}. ${rule}`));
    expect(system).toContain('2026-05-10');
    expect(system).toContain(SQ.text);
    expect(system.indexOf('## Starting context')).toBeGreaterThan(system.indexOf('## Your sub-question'));
    expect(system).toContain('shop.public.shipments');
    expect(system).not.toContain('suppliers.id');
    expect(t.bound[0].map((b) => b.name)).toEqual(['retrieve', 'probe_sql', 'submit']);
  });

  it('tells the model to write literal dates when the asker\'s day is not the UTC day, without the zone (#1160)', async () => {
    const t = setup([[submit('SELECT COUNT(*) AS shipments FROM public.shipments')]], { day: { todayKind: 'local_differs', todayZone: 'Asia/Tokyo' } });
    await t.run();
    const system = String(t.prompts[0][0].content);
    expect(system).toContain(todayLine('2026-05-10', 'local_differs'));
    expect(system).not.toContain('Tokyo');
  });

  it.each([
    ['Asia/Tokyo', 'none'],
    ['UTC', 'inconclusive'],
  ])('reads the day of a stored range in %s when it checks the period of a submitted statement (#1160)', async (todayZone, overlap) => {
    // Read at 20:00 UTC of the day before: today in Tokyo, yesterday in UTC
    const start = pack(['shipments'], {
      timeRanges: [{ dataset: 'shipments', field: 'shipped_on', min: '2024-01-02', max: '2026-05-08', refreshedAt: '2026-05-09T20:00:00.000Z' }],
    });
    start.datasets[0].yaml = start.datasets[0].yaml.replace('label: shipped on\n', 'label: shipped on\n    ai_context: { data_type: date }\n');
    const sql = "SELECT COUNT(*) AS shipments FROM public.shipments WHERE shipped_on >= DATE '2026-05-09'";
    const r = await setup([[submit(sql)]], { start, rows: [], day: { todayZone }, calls: 1 }).run();
    expect(r.stepResults[0]?.periodCoverage).toMatchObject({ overlap });
  });

  it('refuses an undeclared join without sending it, then takes the corrected statement', async () => {
    const t = setup([[submit(UNDECLARED)], [submit()]], { start: pack(['shipments', 'suppliers']) });
    const r = await t.run();
    expect(r.investigation?.rejected).toEqual([{ code: 'join_not_declared' }]);
    expect(t.service.validateQuery.mock.calls.concat(t.service.executeQuery.mock.calls as never).every((c: unknown[]) => c[1] !== UNDECLARED)).toBe(true);
    expect(r.querySpecs[0].fullSql).toBe(GOOD);
    expect(r.executedQueries).toHaveLength(1);
    expect(t.activity()[0]).toEqual({ sq: 'sq2', kind: 'submit_checked', accepted: false, code: 'join_not_declared' });
  });

  it.each([
    ['not_read_only', 'DELETE FROM public.shipments'],
    ['not_a_dataset', 'SELECT COUNT(*) FROM public.payroll'],
    ['fan_out', 'SELECT s.supplier_name, SUM(s.id) AS total FROM public.shipments t JOIN public.suppliers s ON t.supplier_id = s.id GROUP BY s.supplier_name'],
  ])('a statement refused as %s never reaches the warehouse', async (code, sql) => {
    const t = setup([[submit(sql, { measures: [] })]], { start: pack(['shipments', 'suppliers']), calls: 1 });
    const r = await t.run();
    expect(r.investigation?.rejected).toEqual([{ code }]);
    expect(t.service.validateQuery).not.toHaveBeenCalled();
    expect(t.service.executeQuery).not.toHaveBeenCalled();
    expect(r.executedQueries).toEqual([]);
    expect(r.cannotAnswer?.reason).toBe('tool_budget_exhausted');
  });

  it('refuses a metric that is not the defined one, before the warehouse', async () => {
    const own = 'SELECT SUM(late_days) AS late_rate FROM public.shipments';
    const defined = 'SELECT AVG(CASE WHEN late_days > 0 THEN 1.0 ELSE 0 END) AS late_rate FROM public.shipments';
    const t = setup([[submit(own, { measures: ['late_rate'] })], [submit(defined, { measures: ['late_rate'] })]], { start: pack(['shipments'], { metrics: [METRIC] } as never) });
    const r = await t.run();
    expect(r.investigation?.rejected).toEqual([{ code: 'metric_adapted' }]);
    expect(t.service.executeQuery).toHaveBeenCalledTimes(1);
    expect(r.querySpecs[0].fullSql).toBe(defined);
  });

  it('refuses "cannot answer" without a search once, then takes it', async () => {
    const t = setup([[giveUp()], [giveUp()]]);
    const r = await t.run();
    expect(r.investigation).toMatchObject({ submits: 2, rejected: [{ code: 'look_again_first' }] });
    expect(r.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['supplier'] });
    expect(r.stepResults).toEqual([]);
  });

  it('carries the substitution of a statement and the nearest measure of a refusal (#1140)', async () => {
    const substitution = { asked: 'late shipments', used: 'all shipments' };
    const answered = await setup([[submit('SELECT COUNT(*) AS shipments FROM public.shipments', { substitution })]]).run();
    expect(answered.substitution).toEqual(substitution);

    const nearest = { what: 'late_rate', basis: 'share of late shipments' };
    const refusal = (): Call => ({ name: 'submit', args: { cannotAnswer: { reason: 'no_matching_data', missing: ['returns'], nearest }, measures: [], assumptions: [] } });
    const refused = await setup([[retrieve()], [refusal()]]).run();
    expect(refused.cannotAnswer).toMatchObject({ reason: 'no_matching_data', nearest });
    expect(refused).not.toHaveProperty('substitution');
  });

  it('ends as not answerable when the tool calls are used up, and keeps the probes', async () => {
    const t = setup([[probe()], [probe()], [probe()]], { calls: 2 });
    const r = await t.run();
    expect(r.cannotAnswer).toMatchObject({ reason: 'tool_budget_exhausted' });
    expect(r.error).toBeNull();
    expect(r.executedQueries.map((q) => q.kind)).toEqual(['exploration', 'exploration']);
    expect(t.prompts).toHaveLength(2);
  });

  it('reminds the model once to call a tool, then fails', async () => {
    const t = setup([[], []]);
    const r = await t.run();
    expect(r.error).toBe('no_tool_call');
    expect(String(t.prompts[1][t.prompts[1].length - 1].content)).toBe(CALL_A_TOOL);
    expect(t.prompts).toHaveLength(2);
  });

  it('answers every call of a turn, and runs none after an accepted submit', async () => {
    const t = setup([[retrieve(), probe()], [submit(), probe()]]);
    const r = await t.run();
    const tools = t.prompts[1].filter((m) => m._getType() === 'tool') as Array<BaseMessage & { tool_call_id: string }>;
    expect(tools.map((m) => m.tool_call_id)).toEqual(['c1_0', 'c1_1']);
    expect(r.investigation).toMatchObject({ probes: 1, submits: 1, toolCalls: 3 });
    expect(t.service.executeQuery).toHaveBeenCalledTimes(2);
  });

  it('counts a call with invalid arguments or an unknown name, and says so without its text', async () => {
    const t = setup([[{ name: 'probe_sql', args: { sql: 7 } }, { name: 'drop_all', args: { secret: 'x' } }, { name: 'submit', args: { measures: [], assumptions: [] } }], [submit()]], { start: pack(['shipments', 'suppliers']) });
    const r = await t.run();
    const [bad, unknown, neither] = t.toolTexts();
    expect(bad).toContain('invalid input for probe_sql');
    expect(unknown).toContain('unknown tool');
    expect(neither).toContain('invalid_arguments');
    expect(r.investigation?.toolCalls).toBe(4);
    expect(r.querySpecs[0].fullSql).toBe(GOOD);
  });

  it('a statement that ran and was sent back is exploration; the accepted one is the answer', async () => {
    const filtered = "SELECT COUNT(*) AS shipments, MAX(late_days) AS worst FROM public.shipments WHERE shipped_on = 'nowhere' GROUP BY supplier_id";
    const t = setup([[submit(filtered)], [submit(filtered)]], { rows: [] });
    const r = await t.run();
    const kinds = r.executedQueries.filter((q) => q.sql === filtered).map((q) => q.kind);
    expect(r.investigation!.rejected).toEqual([{ code: 'empty_filter' }]);
    expect(kinds).toEqual(['exploration', 'answer']);
    expect(r.stepResults[0].sqlResult?.rowCount).toBe(0);
  });

  it('keeps what ran when the run is stopped', async () => {
    const stop = new AbortController();
    const t = setup([[probe()], async () => { stop.abort(); throw new Error('aborted'); }], { signal: stop.signal });
    const r = await t.run();
    expect(r.stoppedBy?.cap).toBe('user');
    expect(r.error).toBeNull();
    expect(r.executedQueries.map((q) => q.kind)).toEqual(['exploration']);
    expect(r.resultData).toEqual({});
  });

  describe('the deadline of the run, with a model call that hangs', () => {
    afterEach(() => void jest.useRealTimers());

    /** A turn that never answers; keeps the signal the loop gave the call. */
    function hanging() {
      const seen: { signal?: AbortSignal; aborted: boolean } = { aborted: false };
      const turn: Turn = (_messages, options) => {
        seen.signal = options?.signal;
        options?.signal?.addEventListener('abort', () => (seen.aborted = true), { once: true });
        return new Promise(() => undefined);
      };
      return { seen, turn };
    }

    it('aborts the call, ends the loop and records no model timeout', async () => {
      jest.useFakeTimers();
      const hang = hanging();
      const t = setup([[probe()], hang.turn, [submit()]], { limits: { maxDurationSeconds: 3 } });
      const running = t.run();
      await jest.advanceTimersByTimeAsync(2000);
      expect(hang.seen.signal).toBeDefined();
      expect(hang.seen.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(2000);
      const r = await running;

      expect(hang.seen.aborted).toBe(true);
      expect(r.stoppedBy?.cap).toBe('maxDurationSeconds');
      expect(r.error).toBeNull();
      expect(r.timedOut).toBeFalsy();
      expect(t.tracer.timeoutFailure()).toBeNull();
      expect(JSON.stringify(t.events)).not.toContain('llm_timeout');
      expect(t.prompts).toHaveLength(2);
      expect(r.investigation).toMatchObject({ probes: 1, submits: 0 });
      expect(r.executedQueries.map((q) => q.kind)).toEqual(['exploration']);
      expect(r.resultData).toEqual({});
    });

    it('leaves the sub-question abandoned with the duration cap', async () => {
      jest.useFakeTimers();
      const hang = hanging();
      const t = setup([hang.turn], { limits: { maxDurationSeconds: 3 } });
      const node = createResearchInvestigateNode({
        graph: t.graph(),
        budget: t.budget,
        grounding: t.grounding as never,
        locate: async () =>
          ({
            located: { subQuestionId: SQ.id, concepts: [], mappings: [{ concept: 'c', dataset: 'shipments', fields: [] }], datasets: ['shipments'], metrics: [], joinStatus: 'resolved', warnings: [] },
            pack: pack(['shipments']),
          }) as never,
      });
      const brief = { interpretation: 'i', concepts: [], population: null, timeScope: null, subQuestions: [{ ...SQ, dependsOn: [] }], noData: [], assumptions: [], dropped: { concepts: 0, subQuestions: 0 }, toolCalls: 0 };
      const running = node({ brief: brief as never, chatId: 'c1', messageId: 'm1', userId: 'u1', userPreferences: [], ontologyDatasetNames: [] });
      await jest.advanceTimersByTimeAsync(4000);
      const out = await running;

      expect(hang.seen.aborted).toBe(true);
      expect(out.research.findingsRaw[0]).toMatchObject({ outcome: 'abandoned', reason: 'maxDurationSeconds', investigation: { mode: 'tools', submits: 0 } });
      expect(out.research.stoppedBy?.cap).toBe('maxDurationSeconds');
      expect(JSON.stringify(t.events)).not.toContain('llm_timeout');
    });
  });

  it('stops at a cap of the run', async () => {
    const t = setup([[probe()], [submit()]], { limits: { maxLlmCalls: 1 } });
    const r = await t.run();
    expect(r.stoppedBy?.cap).toBe('maxLlmCalls');
    expect(r.investigation).toMatchObject({ probes: 1, submits: 0 });
  });

  it('a failed model call fails the sub-question', async () => {
    const r = await setup([[probe()], new Error('model overloaded')]).run();
    expect(r.error).toBe('model overloaded');
    expect(r.stoppedBy).toBeNull();
  });

  it('refuses an answer whose data changed in the source', async () => {
    const refusal = { reason: 'source_changed', detail: 'The column changed.' };
    const check = jest.fn().mockResolvedValue(refusal);
    const t = setup([[submit('SELECT COUNT(*) AS shipments FROM public.shipments')]], { sourceChanges: { check } });
    const r = await t.run();
    expect(r.cannotAnswer).toEqual(refusal);
    expect(t.service.executeQuery).not.toHaveBeenCalled();
    expect(t.activity()).toEqual([{ sq: 'sq2', kind: 'submit_checked', accepted: false, code: 'source_changed' }]);
  });

  describe('a model that cannot call tools', () => {
    const shape = () => Object.assign(new Error('Function tools with reasoning_effort are not supported'), { status: 400 });
    const pipeline = { caveats: ['x'], llmCalls: 2, stepResults: [], querySpecs: [] } as never;

    it('is asked once more without reasoning, for the whole run', async () => {
      const modelState: ToolModelState = {};
      const t = setup([shape()], { withoutReasoning: [[submit()]], start: pack(['shipments', 'suppliers']), modelState });
      const r = await t.run();
      expect(r.querySpecs[0].fullSql).toBe(GOOD);
      expect(r.caveats).toContain(NO_REASONING_CAVEAT);
      expect(modelState).toEqual({ withoutReasoning: true });
      expect(t.tracer.getTraces().map((x: any) => x.reasoningEffort)).toContain('none');
    });

    it('runs the pipeline and says so', async () => {
      const spy = jest.mocked(runSubQuestion).mockResolvedValue(pipeline);
      const modelState: ToolModelState = {};
      for (const t of [setup([shape()], { modelState }), setup([], { noTools: true }), setup([[submit()]], { modelState })]) {
        const r = await t.run();
        expect(r.investigation).toEqual({ mode: 'pipeline', toolCalls: 0, retrieves: 0, probes: 0, submits: 0, rejected: [], fallback: 'pipeline' });
        expect(r.caveats).toEqual(['x', PIPELINE_FALLBACK_CAVEAT]);
      }
      expect(spy).toHaveBeenCalledTimes(3);
    });
  });

  it('keeps tool results, statements and questions out of the logs and the live tool events', async () => {
    const t = setup([[retrieve('acorn supplier')], [probe()], [submit(UNDECLARED)], [submit()], new Error('late')], {});
    await t.run();
    expect(t.toolTexts().join()).toContain('4242');
    const quiet = JSON.stringify([logs, t.events.filter((e) => e.phase === 'research_investigate' && e.name !== 'query_database')]);
    for (const text of ['4242', 'SELECT', 'acorn', SQ.text, 'Look at the suppliers']) expect(quiet).not.toContain(text);
    expect(JSON.stringify(t.events)).not.toContain('4242');
  });
});


describe('the period of the question in the investigation loop (#962, #855)', () => {
  const noPeriodData = (): Call => ({ name: 'submit', args: { cannotAnswer: { reason: 'no_data_for_period', missing: [] }, measures: [], assumptions: [] } });
  const ALL = 'SELECT COUNT(*) AS shipments FROM public.shipments';

  it.each([
    ['the brief says no period was named', { periodSource: 'none' as const }],
    ['the brief read "recent" from the data', { periodSource: 'data' as const }],
    ['the caller says so', { periodFromQuestion: false }],
  ])('refuses no_data_for_period when %s, and takes the statement over all the data', async (_name, over) => {
    const t = setup([[retrieve()], [noPeriodData()], [submit(ALL, { measures: [] })]], over);
    const r = await t.run();

    expect(r.investigation?.rejected).toEqual([{ code: 'period_not_asked' }]);
    expect(t.toolTexts().join('\n')).toContain('The question names no period');
    expect(r.cannotAnswer).toBeNull();
    expect(r.querySpecs[0].fullSql).toBe(ALL);
  });

  it.each([
    ['nothing is said about the period', {}],
    ['the question states it', { periodFromQuestion: true }],
  ])('a stated period with no data still ends no_data_for_period (%s)', async (_name, over) => {
    const t = setup([[retrieve()], [noPeriodData()]], over);
    const r = await t.run();

    expect(r.investigation?.rejected).toEqual([]);
    expect(r.cannotAnswer).toMatchObject({ reason: 'no_data_for_period' });
  });
});
