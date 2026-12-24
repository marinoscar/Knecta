/**
 * #676: Deep research over a dataset whose query reads two connections. A
 * sub-question about it is run and corroborated on the stand-in connection of
 * DuckDB (where the wrapped discovery service loads its tables); one about a
 * table of a connection still runs there. The warehouse is scripted, as in
 * `several-sources.spec.ts`; the wrapping on real engines is in
 * `test/dataset-query-cross-source.pg.integration.spec.ts`.
 */
import { DuckDBSession } from '../../../connections/drivers/duckdb.util';
import { AnswerSources } from '../../../ontologies/sources/answer-sources';
import { CROSS_SOURCE_ENGINE_CONNECTION, CROSS_SOURCE_ENGINE_KEY } from '../../../semantic-models/sources/dataset-relation';
import { twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { buildPack, grounding, routerQuery, simple } from '../__tests__/shop-world.fixture';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { ResearchBudget, tagSubQuestionEvents } from './budget';
import { corroborateFindings } from './corroborate';
import { createResearchInvestigateNode } from './investigate.node';
import type { LocateSubQuestionInput } from './locate';
import type { ResearchBrief } from './types';

/** In the stored query of the dataset, and in nothing the research shows or a model reads. */
const MARKER = 'query_marker_676r';

jest.mock('../../../semantic-models/sources/__tests__/two-sources.fixture', () => {
  const actual = jest.requireActual('../../../semantic-models/sources/__tests__/two-sources.fixture');
  const { setDatasetQuery } = jest.requireActual('../../../semantic-models/sources/dataset-source');
  const across = () => {
    const d = actual.dataset('order_customers', 'placeholder', null, [actual.field('customer_id'), actual.field('amount', 'numeric'), actual.field('name', 'text')], { primary_key: ['customer_id'] });
    setDatasetQuery(
      d,
      "SELECT o.customer_id, o.amount, c.name FROM ventas.public.orders o JOIN ops.public.customers c ON c.id = o.customer_id WHERE c.name <> 'query_marker_676r'",
      ['ventas', 'ops'],
    );
    return d;
  };
  return {
    ...actual,
    twoSourceDatasets: () => [...actual.twoSourceDatasets(), across()],
    twoSourceModel: () => {
      const model = actual.twoSourceModel();
      model.semantic_model[0].datasets.push(across());
      return model;
    },
  };
});

const LIMITS = { maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 3, budgetUsd: 2, intermediateRowCap: 10000 };
const usage = { usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };

const totals = (dataset: string, from: string) =>
  simple(routerQuery({ sql: `SELECT o.customer_id, SUM(o.amount) AS total FROM ${from} o GROUP BY o.customer_id`, datasetsUsed: [dataset], measureDatasets: [dataset] }));
const WORLD: Record<string, { dataset: string; route: any }> = {
  across: { dataset: 'order_customers', route: totals('order_customers', 'order_customers') },
  erp: { dataset: 'orders', route: totals('orders', 'erp.public.orders') },
};

const sub = (id: string, text: keyof typeof WORLD) => ({ id, text: String(text), purpose: 'p', dependsOn: [] as string[], concepts: ['Order'] });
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
      return { data: { ok: true }, timings: {} };
    }),
    executeQuery: jest.fn(async (connectionId: string, sql: string) => {
      statements.push({ call: 'execute', connectionId, sql });
      const total = sql.includes('corroborate_total');
      return { data: total ? { columns: ['corroborate_total_1'], rows: [[180]], rowCount: 1 } : { columns: ['customer_id', 'total'], rows: [[1, 100], [2, 80]], rowCount: 2 }, timings: {} };
    }),
  };
  const prompts: string[] = [];
  const llm: any = {
    withStructuredOutput: (_s: unknown, { name }: { name: string }) => ({
      invoke: async (messages: any[]) => {
        prompts.push(messages.map((m) => String(m.content)).join('\n'));
        const world = WORLD[Object.keys(WORLD).find((t) => messages.some((m) => String(m.content) === t)) ?? 'across'];
        return { parsed: name === 'route_question' ? world.route : null, raw: usage };
      },
    }),
    invoke: async (messages: any[]) => {
      prompts.push(messages.map((m) => String(m.content)).join('\n'));
      return { content: 'The totals.', ...usage };
    },
  };
  const events: any[] = [];
  const emit = (e: any) => events.push(e);
  const answerSources = new AnswerSources({
    sources: [
      { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
      { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'postgresql' },
    ],
    model: twoSourceModel(),
    elements: [],
  });
  const { service, resolver } = grounding();
  const pack = await buildPack(service, 'order customers', { databaseType: answerSources.commonDatabaseType, sources: answerSources });
  const budget = new ResearchBudget(LIMITS);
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
    databaseType: answerSources.commonDatabaseType,
    sources: answerSources,
    combineInputRowCap: LIMITS.intermediateRowCap,
    emit,
    tracer: new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, tagSubQuestionEvents(emit)),
    webSearchTool: null,
  };
  const investigate = createResearchInvestigateNode({
    graph,
    budget,
    openCombineSession: jest.fn(() => DuckDBSession.createInMemory()),
    locate: async ({ subQuestion }: LocateSubQuestionInput) => ({
      located: {
        subQuestionId: subQuestion.id,
        concepts: ['Order'],
        mappings: [{ concept: 'Order', dataset: WORLD[subQuestion.text].dataset, fields: ['customer_id'] }],
        datasets: pack.datasets.map((d) => d.name),
        metrics: [],
        joinStatus: 'resolved',
        warnings: [],
      },
      pack,
    }),
  });
  const run = (subQuestions: ReturnType<typeof sub>[]) =>
    investigate({ brief: briefOf(subQuestions), chatId: 'c', messageId: 'm', userId: 'u', userPreferences: [], ontologyDatasetNames: ['orders', 'customers', 'ops_orders', 'ops_customers', 'order_customers'] });
  return { graph, run, statements, budget, discoveryService, prompts, events, pack };
}

describe('Deep research over a dataset whose query reads two connections (#676)', () => {
  it('a sub-question about it runs in DuckDB, one about a table on its connection; the query is in no prompt, event or finding', async () => {
    const t = await setup();
    const { research } = await t.run([sub('sq1', 'across'), sub('sq2', 'erp')]);

    expect(research.findingsRaw.map((f) => [f.subQuestionId, f.outcome, f.cannotAnswer])).toEqual([['sq1', 'answered', null], ['sq2', 'answered', null]]);
    for (const s of t.statements) expect(s.connectionId).toBe(s.sql.includes('erp.') ? 'conn-ventas' : CROSS_SOURCE_ENGINE_CONNECTION);
    expect(new Set(t.statements.map((s) => s.connectionId))).toEqual(new Set(['conn-ventas', CROSS_SOURCE_ENGINE_CONNECTION]));
    const [across] = research.findingsRaw;
    expect(across.executedQueries!.map((q) => [q.engine, q.sourceKey, q.dialect])).toEqual([['warehouse', CROSS_SOURCE_ENGINE_KEY, 'duckdb']]);
    expect(t.pack.datasets.find((d) => d.name === 'order_customers')).toMatchObject({ source: '', sourceKind: 'query' });
    expect(JSON.stringify([t.prompts, t.events, research, t.statements])).not.toContain(MARKER);
  });

  it('its total is checked again where it ran: in DuckDB, never on a connection', async () => {
    const t = await setup();
    const { research } = await t.run([sub('sq1', 'across')]);
    t.statements.length = 0;

    const checked = await corroborateFindings(research.findingsRaw, {
      discoveryService: t.discoveryService as any,
      connectionId: '',
      databaseType: t.graph.databaseType,
      sources: t.graph.sources,
      budget: t.budget,
    });

    expect(checked.corroboration.map((c) => c.totalCheck.outcome)).toEqual(['ok']);
    expect(t.statements.length).toBeGreaterThan(0);
    for (const s of t.statements) expect(s.connectionId).toBe(CROSS_SOURCE_ENGINE_CONNECTION);
    expect(JSON.stringify([checked, t.statements])).not.toContain(MARKER);
  });
});
