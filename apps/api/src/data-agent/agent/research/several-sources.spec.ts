/**
 * #649: Deep research over a model with two connections, `ventas` and `ops`.
 * Each sub-question runs, and is checked, on the connection that holds its
 * data. One that needs both reads each and joins the results in memory, on the
 * declared relationship; one that cannot be joined is a gap in the report.
 */
import { DuckDBSession } from '../../../connections/drivers/duckdb.util';
import { AnswerSources, type SourceElement } from '../../../ontologies/sources/answer-sources';
import { twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { analytical, buildPack, CROSS_EDGE, grounding, OWN_EDGES, planOf, queriesOf, routerQuery, simple } from '../__tests__/shop-world.fixture';
import { CUSTOMER_ROWS, CUSTOMERS, JOINED, OPS_ORDERS, OPS_ROWS } from '../__tests__/combined-answer.fixture';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { ResearchBudget, tagSubQuestionEvents } from './budget';
import { corroborateFindings } from './corroborate';
import { buildResearchGraph } from './graph';
import { createResearchInvestigateNode } from './investigate.node';
import type { LocateSubQuestionInput } from './locate';
import { createResearchReportNode } from './report.node';
import type { ResearchBrief } from './types';

const LIMITS = { maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 3, budgetUsd: 2, intermediateRowCap: 10000 };
const usage = { usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };

const PASSED: SourceElement = {
  kind: 'relationship',
  key: CROSS_EDGE.relationshipName,
  reviewStatus: 'accepted',
  checkStatus: 'passed',
  reasonCode: null,
  inModel: true,
  decidedAt: null,
};
const sources = (elements: SourceElement[]) =>
  new AnswerSources({
    sources: [
      { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
      { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'postgresql' },
    ],
    model: twoSourceModel(),
    elements,
  });

const totals = (dataset: string, database: string) =>
  simple(
    routerQuery({
      sql: `SELECT o.customer_id, SUM(o.amount) AS total FROM ${database}.public.orders o GROUP BY o.customer_id`,
      datasetsUsed: [dataset],
      measureDatasets: [dataset],
    }),
  );
/** Sub-questions by text: what the models reply, and the dataset Locate maps it to. */
const joined = { route: analytical(), plan: planOf(['ops_orders', 'customers']), queries: { queries: [OPS_ORDERS, CUSTOMERS] } };
const WORLD: Record<string, { dataset: string; route: any; plan?: any; queries?: any }> = {
  erp: { dataset: 'orders', route: totals('orders', 'erp') },
  ops: { dataset: 'ops_orders', route: totals('ops_orders', 'ops') },
  'ops again': { dataset: 'ops_orders', route: totals('ops_orders', 'ops') },
  joined: { dataset: 'ops_orders', ...joined },
  'joined for Ana': { dataset: 'ops_orders', ...joined },
  'orders of Ana': { dataset: 'orders', route: totals('orders', 'erp') },
  both: { dataset: 'ops_orders', route: analytical(), plan: planOf(['ops_orders']), queries: queriesOf({ sql: 'SELECT a.customer_id, a.total FROM finding_sq1 a', datasets: ['ops_orders'] }) },
};

const sub = (id: string, text: keyof typeof WORLD, dependsOn: string[] = []) => ({ id, text: String(text), purpose: 'p', dependsOn, concepts: ['Order'] });
const briefOf = (subQuestions: ReturnType<typeof sub>[]): ResearchBrief => ({
  interpretation: 'q',
  concepts: [],
  population: null,
  timeScope: null,
  subQuestions,
  noData: [],
  assumptions: [],
  dropped: { concepts: 0, subQuestions: 0 },
  toolCalls: 0,
});

async function setup(opts: { elements?: SourceElement[]; rowCap?: number; reflections?: any[] } = {}) {
  const { elements = [PASSED], rowCap = 10000, reflections = [] } = opts;
  const statements: Array<{ call: string; connectionId: string; sql: string }> = [];
  const discoveryService = {
    validateQuery: jest.fn(async (connectionId: string, sql: string) => {
      statements.push({ call: 'dry_run', connectionId, sql });
      // The warehouse takes no reference to an earlier result, but takes the whole as one statement
      const ok = !sql.includes('finding_') || sql.startsWith('WITH');
      return { data: ok ? { ok } : { ok, error: 'no such table' }, timings: {} };
    }),
    executeQuery: jest.fn(async (connectionId: string, sql: string, cap: number) => {
      statements.push({ call: 'execute', connectionId, sql });
      if (sql.includes('link_1_k1')) {
        const part = connectionId === 'conn-ops' ? OPS_ROWS : CUSTOMER_ROWS;
        const rows = part.rows.slice(0, cap);
        return { data: { columns: part.columns, rows, rowCount: rows.length, truncated: part.rows.length > cap }, timings: {} };
      }
      const total = sql.includes('corroborate_total');
      return { data: total ? { columns: ['corroborate_total_1'], rows: [[180]], rowCount: 1 } : { columns: ['customer_id', 'total'], rows: [[1, 100], [2, 80]], rowCount: 2 }, timings: {} };
    }),
  };
  /** The sub-question a prompt is about; one with earlier results in it is `both`. */
  const prompts: string[] = [];
  const textOf = (messages: any[]) =>
    messages.some((m) => String(m.content).includes('finding_sq1')) ? 'both' : (Object.keys(WORLD).find((t) => messages.some((m) => String(m.content) === t)) ?? 'joined');
  const llm: any = {
    withStructuredOutput: (_s: unknown, { name }: { name: string }) => ({
      invoke: async (messages: any[]) => {
        if (name !== 'research_reflect') prompts.push(messages.map((m) => String(m.content)).join('\n'));
        const world = WORLD[textOf(messages)];
        const parsed: Record<string, unknown> = {
          route_question: world.route,
          create_plan: world.plan,
          generate_queries: world.queries,
          research_reflect: name === 'research_reflect' ? (reflections.shift() ?? { decision: 'continue', reason: 'r', add: [], drop: [] }) : null,
        };
        return { parsed: parsed[name] ?? null, raw: usage };
      },
    }),
    invoke: async (messages: any[]) => ({
      content: String(messages[0].content).includes('You combine') && messages.some((m) => String(m.content).includes('step_2'))
        ? JOINED
        : String(messages[0].content).includes('You combine')
        ? '```sql\nSELECT a.customer_id, a.total + b.total AS total FROM finding_sq1 a JOIN finding_sq2 b USING (customer_id)\n```'
        : 'SELECT x.total FROM finding_sq1 x',
      ...usage,
    }),
  };
  const events: any[] = [];
  const emit = (e: any) => events.push(e);
  const answerSources = sources(elements);
  const { service, resolver } = grounding([...OWN_EDGES, CROSS_EDGE]);
  const pack = await buildPack(service, 'orders', { databaseType: 'postgresql', sources: answerSources });
  const budget = new ResearchBudget({ ...LIMITS, intermediateRowCap: rowCap });
  const openCombineSession = jest.fn(() => DuckDBSession.createInMemory());
  const graph: any = {
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: resolver,
    discoveryService,
    sandboxService: { executeCode: jest.fn() },
    ontologyId: 'ont-1',
    connectionId: '',
    databaseName: '',
    databaseType: 'postgresql',
    sources: answerSources,
    combineInputRowCap: rowCap,
    emit,
    tracer: new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, tagSubQuestionEvents(emit)),
    webSearchTool: null,
  };
  const investigate = createResearchInvestigateNode({
    graph,
    budget,
    openCombineSession,
    locate: async ({ subQuestion }: LocateSubQuestionInput) => ({
      located: {
        subQuestionId: subQuestion.id,
        concepts: ['Order'],
        mappings: [{ concept: 'Order', dataset: WORLD[subQuestion.text].dataset, fields: ['id'] }],
        datasets: pack.datasets.map((d) => d.name),
        metrics: [],
        joinStatus: 'resolved',
        warnings: [],
      },
      pack,
    }),
  });
  const run = (subQuestions: ReturnType<typeof sub>[], brief = briefOf(subQuestions)) =>
    investigate({ brief, chatId: 'c', messageId: 'm', userId: 'u', userPreferences: [], ontologyDatasetNames: [] });
  return { graph, run, statements, budget, openCombineSession, discoveryService, prompts, answerSources };
}

const connections = (statements: Array<{ connectionId: string }>) => [...new Set(statements.map((s) => s.connectionId))].sort();

describe('Deep research over two connections (#649)', () => {
  it('runs and corroborates each sub-question on its own connection', async () => {
    const t = await setup();
    const { research } = await t.run([sub('sq1', 'erp'), sub('sq2', 'ops')]);
    expect(research.findingsRaw.map((f) => [f.subQuestionId, f.outcome])).toEqual([['sq1', 'answered'], ['sq2', 'answered']]);
    for (const s of t.statements) expect(s.connectionId).toBe(s.sql.includes('erp.') ? 'conn-ventas' : 'conn-ops');
    expect(connections(t.statements)).toEqual(['conn-ops', 'conn-ventas']);

    t.statements.length = 0;
    const checked = await corroborateFindings(research.findingsRaw, {
      discoveryService: t.discoveryService as any,
      connectionId: '',
      databaseType: 'postgresql',
      sources: t.graph.sources,
      budget: t.budget,
    });
    expect(checked.corroboration.map((c) => c.totalCheck.outcome)).toEqual(['ok', 'ok']);
    expect(t.statements).toHaveLength(4);
    for (const s of t.statements) expect(s.connectionId).toBe(s.sql.includes('erp.') ? 'conn-ventas' : 'conn-ops');
  });

  it('one that needs both reads each connection, and joins the results on the declared relationship', async () => {
    const t = await setup();
    const { research } = await t.run([sub('sq1', 'joined')]);
    const [found] = research.findingsRaw;
    expect(found).toMatchObject({ outcome: 'answered', cannotAnswer: null, truncated: false });
    // By hand: 100.10 + 50.40 for customer 1, 80 for customer 2; only the joined result is the finding's
    expect(Object.keys(found.resultData)).toEqual(['1']);
    expect(found.resultData[1].rows.map((r) => [r[0], Number(r[1])])).toEqual([['Ana', 150.5], ['Berta', 80]]);
    for (const s of t.statements) expect(s.connectionId).toBe(s.sql.includes('erp.') ? 'conn-ventas' : 'conn-ops');
    expect(connections(t.statements)).toEqual(['conn-ops', 'conn-ventas']);
    expect(found.executedQueries!.map((q) => [q.engine, q.sourceKey])).toEqual([['warehouse', 'ops'], ['warehouse', 'ventas'], ['duckdb', undefined]]);

    // No database holds a second total of a result joined in memory
    t.statements.length = 0;
    const checked = await corroborateFindings(research.findingsRaw, {
      discoveryService: t.discoveryService as any,
      connectionId: '',
      databaseType: 'postgresql',
      sources: t.graph.sources,
      budget: t.budget,
    });
    expect(checked.corroboration[0]).toMatchObject({ totalCheck: { outcome: 'not_applicable' } });
    expect(t.statements).toEqual([]);
    expect(checked.findings[0].evidence!.joins).toEqual([expect.objectContaining({ relationship: CROSS_EDGE.relationshipName })]);
    expect(checked.findings[0].evidence!.queries.map((q) => q.sourceKey)).toEqual(['ops', 'ventas', undefined]);
  });

  it('one that builds on results of both reads them again: no statement and no value of one goes to the other', async () => {
    const t = await setup();
    const { research } = await t.run([sub('sq1', 'erp'), sub('sq2', 'ops'), sub('sq3', 'joined', ['sq1', 'sq2'])]);
    const last = research.findingsRaw.find((f) => f.subQuestionId === 'sq3')!;
    expect(last.outcome).toBe('answered');
    expect(last.combine).toBeUndefined();
    expect(t.openCombineSession).not.toHaveBeenCalled();
    expect(t.statements.filter((s) => s.sql.includes('finding_'))).toEqual([]);
    const own = t.prompts.filter((p) => p.includes('Earlier steps this step builds on'));
    expect(own.length).toBeGreaterThan(0);
    for (const p of own) {
      expect(p).not.toContain('finding_sq1');
      // The statements of the earlier steps
      expect(p).not.toContain('SUM(o.amount) AS total');
    }
  });

  it.each([
    ['a relationship nobody confirmed', { elements: [{ ...PASSED, reviewStatus: 'needs_review', checkStatus: 'inconclusive' }] }, 'connection_link_not_checked'],
    ['a cut result', { rowCap: 2 }, 'input_truncated'],
  ])('%s: that sub-question is not answerable, and the others go on', async (_name, opts, reason) => {
    const t = await setup(opts);
    const { research } = await t.run([sub('sq1', 'joined'), sub('sq2', 'ops')]);
    const found = [...research.findingsRaw].sort((a, b) => a.subQuestionId.localeCompare(b.subQuestionId));
    expect(found.map((f) => [f.subQuestionId, f.outcome, f.reason])).toEqual([
      ['sq1', 'not_answerable', reason],
      ['sq2', 'answered', undefined],
    ]);
    expect(found[0]).toMatchObject({ resultData: {}, cannotAnswer: { reason, detail: expect.any(String) } });
  });

  it('a step a reflection adds with a value of the other connection is not run', async () => {
    const add = (text: string) => ({ decision: 'add', reason: 'r', drop: [], add: [{ text, purpose: 'p', dependsOn: [], concepts: ['Order'] }] });
    const t = await setup({ reflections: [add('orders of Ana')] });
    const brief = { ...briefOf([sub('sq1', 'joined')]), concepts: [{ name: 'Order' }] } as any;
    const { research } = await t.run([sub('sq1', 'joined')], brief);
    const last = research.findingsRaw.find((f) => f.subQuestionId === 'sq2')!;
    expect(last).toMatchObject({ outcome: 'not_answerable', reason: 'several_connections', queries: 0 });
  });

  it('combines results of one connection, and tries the whole on that connection', async () => {
    const t = await setup();
    const { research } = await t.run([sub('sq1', 'ops'), sub('sq2', 'ops again'), sub('sq3', 'both', ['sq1', 'sq2'])]);
    const last = research.findingsRaw.find((f) => f.subQuestionId === 'sq3')!;
    expect(last).toMatchObject({ outcome: 'answered', engine: 'duckdb', resultData: { 1: { rows: [[1, 200], [2, 160]] } } });
    expect(last.combine!.query!.standaloneSql).toContain('WITH finding_sq1 AS');
    expect(connections(t.statements)).toEqual(['conn-ops']);
  });

  describe('the report', () => {
    async function runGraph(texts: Array<keyof typeof WORLD>, elements: SourceElement[]) {
      const t = await setup({ elements });
      const brief = briefOf(texts.map((text, i) => sub(`sq${i + 1}`, text)));
      const { research, caveats, durationMs } = await t.run([], brief);
      const report = createResearchReportNode({ llm: t.graph.llm, structuredLlm: t.graph.llm, emit: t.graph.emit, tracer: t.graph.tracer } as any);
      const run = await buildResearchGraph({
        graph: t.graph,
        limits: LIMITS,
        business: {} as any,
        grounding: {} as any,
        stages: {
          scope: async () => ({ outcome: 'brief', brief, caveats: [], toolCalls: [], llmCalls: 0, tokensUsed: { prompt: 0, completion: 0, total: 0 }, durationMs: 0 }),
          investigate: async () => ({ research, caveats, durationMs }),
          report,
        },
      }).invoke({ question: 'q', chatId: 'c', messageId: 'm', userId: 'u', userPreferences: [], ontologyDatasetNames: [] });
      return { run };
    }
    const UNCHECKED = [{ ...PASSED, reviewStatus: 'needs_review', checkStatus: 'inconclusive' }];

    it('a refused sub-question is a gap with its reason; the rest is reported', async () => {
      const { run } = await runGraph(['ops', 'joined'], UNCHECKED);
      expect(run).toMatchObject({ outcome: 'report' });
      expect((run as any).cannotAnswer).toBeUndefined();
      expect((run as any).report.report.unanswered).toEqual([expect.objectContaining({ reason: expect.stringContaining('connection_link_not_checked') })]);
    });

    it('nothing answered: cannot answer, with the reason and words of the refusal', async () => {
      const { run } = await runGraph(['joined'], UNCHECKED);
      expect((run as any).cannotAnswer).toMatchObject({ reason: 'connection_link_not_checked', sourceKeys: ['ops', 'ventas'], detail: expect.stringContaining('connection') });
      expect((run as any).report.report.findings.every((f: any) => f.status === 'not_answerable')).toBe(true);
    });
  });
});
