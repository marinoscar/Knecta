/**
 * #649: Deep research over a model with two connections, `ventas` and `ops`.
 * Each sub-question runs, and is checked, on the connection that holds its
 * data. One that needs both ends the run in `cannotAnswer`.
 */
import { DuckDBSession } from '../../../connections/drivers/duckdb.util';
import { AnswerSources, type SourceElement } from '../../../ontologies/sources/answer-sources';
import { twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { analytical, buildPack, CROSS_EDGE, grounding, OWN_EDGES, planOf, queriesOf, routerQuery, simple } from '../__tests__/shop-world.fixture';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { ResearchBudget, tagSubQuestionEvents } from './budget';
import { corroborateFindings } from './corroborate';
import { buildResearchGraph } from './graph';
import { createResearchInvestigateNode } from './investigate.node';
import type { LocateSubQuestionInput } from './locate';
import type { ResearchBrief, ResearchFindingRaw } from './types';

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
const sources = () =>
  new AnswerSources({
    sources: [
      { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
      { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'postgresql' },
    ],
    model: twoSourceModel(),
    elements: [PASSED],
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
const WORLD: Record<string, { dataset: string; route: any; plan?: any; queries?: any }> = {
  erp: { dataset: 'orders', route: totals('orders', 'erp') },
  ops: { dataset: 'ops_orders', route: totals('ops_orders', 'ops') },
  'ops again': { dataset: 'ops_orders', route: totals('ops_orders', 'ops') },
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

async function setup() {
  const statements: Array<{ call: string; connectionId: string; sql: string }> = [];
  const discoveryService = {
    validateQuery: jest.fn(async (connectionId: string, sql: string) => {
      statements.push({ call: 'dry_run', connectionId, sql });
      // The warehouse takes no reference to an earlier result, but takes the whole as one statement
      const ok = !sql.includes('finding_') || sql.startsWith('WITH');
      return { data: ok ? { ok } : { ok, error: 'no such table' }, timings: {} };
    }),
    executeQuery: jest.fn(async (connectionId: string, sql: string) => {
      statements.push({ call: 'execute', connectionId, sql });
      const total = sql.includes('corroborate_total');
      return { data: total ? { columns: ['corroborate_total_1'], rows: [[180]], rowCount: 1 } : { columns: ['customer_id', 'total'], rows: [[1, 100], [2, 80]], rowCount: 2 }, timings: {} };
    }),
  };
  /** The sub-question a prompt is about; one with earlier results in it is `both`. */
  const textOf = (messages: any[]) =>
    messages.some((m) => String(m.content).includes('finding_sq1')) ? 'both' : (Object.keys(WORLD).find((t) => messages.some((m) => String(m.content) === t)) ?? 'erp');
  const llm: any = {
    withStructuredOutput: (_s: unknown, { name }: { name: string }) => ({
      invoke: async (messages: any[]) => {
        const world = WORLD[textOf(messages)];
        const parsed: Record<string, unknown> = {
          route_question: world.route,
          create_plan: world.plan,
          generate_queries: world.queries,
          research_reflect: { decision: 'continue', reason: 'r', add: [], drop: [] },
        };
        return { parsed: parsed[name] ?? null, raw: usage };
      },
    }),
    invoke: async (messages: any[]) => ({
      content: String(messages[0].content).includes('You combine')
        ? '```sql\nSELECT a.customer_id, a.total + b.total AS total FROM finding_sq1 a JOIN finding_sq2 b USING (customer_id)\n```'
        : 'SELECT x.total FROM finding_sq1 x',
      ...usage,
    }),
  };
  const events: any[] = [];
  const emit = (e: any) => events.push(e);
  const answerSources = sources();
  const { service, resolver } = grounding([...OWN_EDGES, CROSS_EDGE]);
  const pack = await buildPack(service, 'orders', { databaseType: 'postgresql', sources: answerSources });
  const budget = new ResearchBudget(LIMITS);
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
  const run = (subQuestions: ReturnType<typeof sub>[]) =>
    investigate({ brief: briefOf(subQuestions), chatId: 'c', messageId: 'm', userId: 'u', userPreferences: [], ontologyDatasetNames: [] });
  return { graph, run, statements, budget, openCombineSession, discoveryService };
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

  it('refuses one that builds on results of both, and combines nothing', async () => {
    const t = await setup();
    const { research } = await t.run([sub('sq1', 'erp'), sub('sq2', 'ops'), sub('sq3', 'both', ['sq1', 'sq2'])]);
    const refused = research.findingsRaw.find((f) => f.subQuestionId === 'sq3')!;
    expect(refused).toMatchObject({ outcome: 'not_answerable', reason: 'several_connections', resultData: {}, cannotAnswer: { sourceKeys: ['ops', 'ventas'] } });
    expect(t.openCombineSession).not.toHaveBeenCalled();
    expect(t.statements.filter((s) => s.sql.includes('finding_'))).toEqual([]);
  });

  it('combines results of one connection, and tries the whole on that connection', async () => {
    const t = await setup();
    const { research } = await t.run([sub('sq1', 'ops'), sub('sq2', 'ops again'), sub('sq3', 'both', ['sq1', 'sq2'])]);
    const last = research.findingsRaw.find((f) => f.subQuestionId === 'sq3')!;
    expect(last).toMatchObject({ outcome: 'answered', engine: 'duckdb', resultData: { 1: { rows: [[1, 200], [2, 160]] } } });
    expect(last.combine!.query!.standaloneSql).toContain('WITH finding_sq1 AS');
    expect(connections(t.statements)).toEqual(['conn-ops']);
  });

  it('a refused sub-question makes the whole answer cannot_answer: no report on the part one connection holds', async () => {
    const t = await setup();
    const brief = briefOf([sub('sq1', 'erp')]);
    const cannotAnswer = { reason: 'several_connections', detail: 'It needs both.', sourceKeys: ['ventas', 'ops'] };
    const raw = (id: string, over: Partial<ResearchFindingRaw>) => ({ subQuestionId: id, tokensUsed: { prompt: 0, completion: 0, total: 0 }, cannotAnswer: null, ...over }) as ResearchFindingRaw;
    const [report, corroborate] = [jest.fn(), jest.fn()];
    const run = await buildResearchGraph({
      graph: t.graph,
      limits: LIMITS,
      business: {} as any,
      grounding: {} as any,
      stages: {
        scope: async () => ({ outcome: 'brief', brief, caveats: [], toolCalls: [], llmCalls: 0, tokensUsed: { prompt: 0, completion: 0, total: 0 }, durationMs: 0 }),
        investigate: async () => ({
          research: { findingsRaw: [raw('sq1', { outcome: 'answered' }), raw('sq2', { outcome: 'not_answerable', cannotAnswer })], located: [], reflections: [], brief, droppedSubQuestions: [], stoppedBy: null },
          caveats: [],
          durationMs: 0,
        }),
        report,
        corroborate,
      },
    }).invoke({ question: 'q', chatId: 'c', messageId: 'm', userId: 'u', userPreferences: [], ontologyDatasetNames: [] });
    expect(run).toMatchObject({ outcome: 'cannot_answer', cannotAnswer, report: null, answer: 'I cannot answer this question.\n\nIt needs both.' });
    expect(report).not.toHaveBeenCalled();
    expect(corroborate).not.toHaveBeenCalled();
  });
});
