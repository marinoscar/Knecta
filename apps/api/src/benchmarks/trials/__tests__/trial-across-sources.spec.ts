/**
 * Trials of the two-source suite (#649): a fake agent run emits what a
 * combined answer emits; the grader reads two real DuckDB databases, joins in
 * a third session and checks the declared joins. No model is called.
 */
import { Logger } from '@nestjs/common';
import { TrialExecutor } from '../trial-executor.service';
import { joinViolationsOf } from '../trial-metrics';
import { extractFinalSql } from '../../grading/metrics';
import { KNECTA_TWO_SOURCES_PACK } from '../../packs/knecta-two-sources/pack';
import { MODEL_SOURCES, openDatabases } from '../../packs/knecta-two-sources/__tests__/two-databases';
import { testAnswerModel } from '../../../../test/helpers/answer-model';

type Event = { type: string; [k: string]: any };

const REVENUE =
  "SELECT c.customer_code AS link_1_k1, c.segment AS segment, SUM(oi.line_total) AS net_revenue FROM bench_erp.customers c LEFT JOIN bench_erp.orders o ON o.customer_code = c.customer_code AND o.status <> 'Cancelled' LEFT JOIN bench_erp.order_items oi ON oi.order_id = o.order_id GROUP BY c.customer_code, c.segment";
const TICKETS = 'SELECT t.customer_ref AS link_1_k1, COUNT(*) AS tickets FROM bench_support.tickets t GROUP BY t.customer_ref';
const COMBINE = 'SELECT a.segment, SUM(a.net_revenue) AS net_revenue, SUM(b.tickets) AS tickets FROM step_2 a LEFT JOIN step_3 b ON a.link_1 = b.link_1 GROUP BY a.segment';

const edge = {
  fromDataset: 'tickets', toDataset: 'customers', relationshipName: 'tickets_to_customers', fromColumns: ['customer_ref'], toColumns: ['customer_code'], crossSource: true, usable: true,
};
const side = (stepId: number, dataset: string, column: string) => ({ stepId, dataset, columns: [column], aliases: ['link_1_k1'], kinds: ['text'] });
const step = (stepId: number, datasets: string[], edges: unknown[], more: object) => ({
  stepId, strategy: 'sql', datasets, bridgeDatasets: [], status: datasets.length > 1 ? 'resolved' : 'single', tree: edges.length ? { datasets, edges } : null, alternatives: [], droppedDatasets: [], warnings: [], ...more,
});
const within = (from: string, to: string, column: string) => ({ fromDataset: from, toDataset: to, relationshipName: `${from}_to_${to}`, fromColumns: [column], toColumns: [column] });
const ERP = ['customers', 'orders', 'order_items'];
const ERP_EDGES = [within('orders', 'customers', 'customer_code'), within('order_items', 'orders', 'order_id')];

function combinedEvents(over: { combine?: string; tickets?: string; relationship?: string } = {}): Event[] {
  const { combine = COMBINE, tickets = TICKETS, relationship = 'tickets_to_customers' } = over;
  const spec = (stepId: number, fullSql: string, datasetsUsed: string[], relationshipsUsed: string[]) => ({
    stepId, description: '', fullSql, expectedColumns: [], notes: '', datasetsUsed, relationshipsUsed, measureDatasets: [], groupByColumns: [],
  });
  const ran = (id: string, stepId: number, sql: string, more: object) => ({
    type: 'tool_end', phase: 'executor', name: 'query_database', stepId, result: '3 rows returned', queryId: id,
    executedQuery: { id, stepId, kind: 'answer', engine: 'warehouse', dialect: 'postgresql', sql, truncated: false, rowCount: 3, ...more },
  });
  const plan = {
    version: 2, joinPaths: [], notes: '',
    relevantDatasets: [
      ...ERP.map((name) => ({ name, description: '', yaml: '', source: `bench_erp.${name}`, sourceKey: 'erp' })),
      { name: 'tickets', description: '', yaml: '', source: 'bench_support.tickets', sourceKey: 'support' },
    ],
    steps: [
      step(2, ERP, ERP_EDGES, { sourceKey: 'erp', partOf: 1 }),
      step(3, ['tickets'], [], { sourceKey: 'support', partOf: 1 }),
      step(1, [...ERP, 'tickets'], [...ERP_EDGES, edge], {
        combine: {
          inputs: [{ stepId: 2, sourceKey: 'erp', datasets: ERP }, { stepId: 3, sourceKey: 'support', datasets: ['tickets'] }],
          links: [{ name: 'link_1', relationship, from: side(3, 'tickets', 'customer_ref'), to: side(2, 'customers', 'customer_code') }],
        },
      }),
    ],
  };
  return [
    { type: 'phase_artifact', phase: 'grounding', artifact: plan },
    { type: 'phase_artifact', phase: 'sql_builder', artifact: [spec(2, REVENUE, ERP, ['orders_to_customers', 'order_items_to_orders']), spec(3, tickets, ['tickets'], [])] },
    { type: 'tool_start', name: 'query_database', stepId: 2, args: { sql: REVENUE } },
    ran('q1', 2, REVENUE, { sourceKey: 'erp' }),
    { type: 'tool_start', name: 'query_database', stepId: 3, args: { sql: tickets } },
    ran('q2', 3, tickets, { sourceKey: 'support' }),
    { type: 'tool_start', name: 'combine_findings', stepId: 1, args: {} },
    { type: 'tool_end', name: 'combine_findings', stepId: 1, result: '3 rows returned' },
    ran('q3', 1, combine, { kind: 'combine', engine: 'duckdb', dialect: 'duckdb' }),
    { type: 'text', content: 'Done.' },
    { type: 'message_complete', content: 'Done.', metadata: {} },
  ];
}
const timed = (events: Event[]) => events.map((event, at) => ({ at, event }));

describe('a trial over two connections', () => {
  let world: Awaited<ReturnType<typeof openDatabases>>;
  beforeAll(async () => {
    world = await openDatabases();
  });
  afterAll(() => world.close());

  async function run(questionId: string, events: Event[], opts: { research?: boolean; executeQuery?: any } = {}) {
    const metadata = opts.research
      ? {
          research: {
            report: {
              findings: [{ id: 'f1', subQuestionId: 'sq1', status: 'single_source', primary: true, evidence: { queries: [{ sql: REVENUE, engine: 'warehouse' }, { sql: TICKETS, engine: 'warehouse' }, { sql: COMBINE, engine: 'duckdb' }] } }],
              unanswered: [],
              totals: {},
            },
          },
        }
      : {};
    const prisma: any = {
      user: { upsert: async () => ({ id: 'u' }) },
      benchmarkSuiteInstall: { findUnique: async () => ({ status: 'ready', connectionId: 'conn-erp', ontologyId: 'onto', databaseName: 'bench' }) },
      benchmarkTrial: { updateMany: jest.fn(async () => ({ count: 1 })) },
      dataChatMessage: { findUnique: async () => ({ metadata }) },
      llmTrace: { findMany: async () => [] },
      ontology: { findUniqueOrThrow: async () => ({ semanticModelId: 'model' }) },
      semanticModelSource: {
        findMany: async () => MODEL_SOURCES.map((s) => ({ ...s, connection: { name: s.connectionName, dbType: s.dbType } })),
      },
    };
    const executeQuery = jest.fn(opts.executeQuery ?? world.executeQuery);
    const executor = new TrialExecutor(
      prisma,
      { createChat: async () => ({ id: 'chat' }), createMessagePair: async () => ({ assistantMessage: { id: 'msg' } }) } as any,
      {
        namedAnswerModel: async () => testAnswerModel(),
        executeAgent: async (_c: any, _m: any, _q: any, _u: any, emit: any) =>
          events.forEach((e) => emit(opts.research && e.type !== 'message_complete' ? { ...e, subQuestionId: 'sq1' } : e)),
      } as any,
      { executeQuery } as any,
      { getSettings: async () => ({}) } as any,
      {} as any,
    );
    const question = world.suite.questions.find((q) => q.id === questionId)!;
    const arm = { ref: 'a1', label: 'A', provider: 'openai', mode: 'ontology', ...(opts.research ? { agentMode: 'deep_research' } : {}) } as any;
    const result = await executor.run({ id: 't', questionId, armRef: 'a1', trialIndex: 1 } as any, {
      startedBy: { id: 'starter-1', roles: ['admin'] }, benchmark: { id: 'b', suiteKey: KNECTA_TWO_SOURCES_PACK.key }, arm, question, timeoutMs: 10_000,
    });
    return { ...result, executeQuery, checks: Object.fromEntries(result.grade.checks.map((c) => [c.name, c.pass])), saved: prisma.benchmarkTrial.updateMany.mock.calls.at(-1)[0].data };
  }

  it.each([['standard', false], ['deep research', true]])('passes a correct combined answer (%s)', async (_mode, research) => {
    const logged = jest.spyOn(Logger.prototype, 'log');
    const { grade, checks, finalSql, executeQuery, saved } = await run('ts_x_revenue_and_tickets_by_segment', combinedEvents(), { research });
    expect([grade.verdict, grade.failureReason]).toEqual(['pass', null]);
    expect(checks).toMatchObject({ outcome: true, rows: true, declared_joins: true });
    expect(finalSql).toBe(COMBINE);
    // Every statement ran on the connection it reads, none on both
    for (const [connectionId, sql] of executeQuery.mock.calls) expect(sql.includes('bench_erp.') ? 'conn-erp' : 'conn-support').toBe(connectionId);
    // Row counts only: no value of either database is stored or logged
    for (const segment of ['Enterprise', 'Mid-market', 'Small business']) {
      expect(JSON.stringify(saved)).not.toContain(segment);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(segment);
    }
    logged.mockRestore();
  });

  it('fails wrong figures on the rows check', async () => {
    const wrong = await run('ts_x_revenue_and_tickets_by_segment', combinedEvents({ combine: COMBINE.replace('SUM(b.tickets)', 'COUNT(b.tickets)') }));
    expect(wrong.grade.verdict).toBe('fail');
    expect(wrong.checks).toMatchObject({ rows: false, declared_joins: true });
  });

  it('does not run a combine that joins on another column, or on nothing', async () => {
    for (const on of ['ON a.segment = b.link_1_k1', 'ON TRUE']) {
      const { grade, checks } = await run('ts_x_revenue_and_tickets_by_segment', combinedEvents({ combine: COMBINE.replace('ON a.link_1 = b.link_1', on) }));
      expect(grade.verdict).not.toBe('pass');
      expect(checks.rows).not.toBe(true);
    }
  });

  it('a relationship the plan does not hold fails declared_joins', async () => {
    const events = combinedEvents({ relationship: 'tickets_to_someone' });
    expect(joinViolationsOf(timed(events), {})).toEqual(expect.arrayContaining([expect.stringContaining('tickets_to_someone')]));
    expect(joinViolationsOf(timed(combinedEvents()), {})).toEqual([]);
    expect((await run('ts_x_revenue_and_tickets_by_segment', events)).checks.declared_joins).toBe(false);
  });

  it('an input that is now cut at the cap is not graded as an answer', async () => {
    const executeQuery = async (connectionId: string, sql: string, cap: number) => {
      const out = await world.executeQuery(connectionId, sql, cap);
      return sql === TICKETS ? { data: { ...out.data, truncated: true } } : out;
    };
    expect((await run('ts_x_revenue_and_tickets_by_segment', combinedEvents(), { executeQuery })).grade.verdict).not.toBe('pass');
  });

  it('an answer from one connection runs again on that connection', async () => {
    const sql = 'SELECT priority, COUNT(*) AS tickets FROM bench_support.tickets GROUP BY priority';
    const events = combinedEvents({ tickets: sql }).filter((e) => e.stepId === 3 || e.type === 'message_complete' || e.phase === 'grounding' || e.type === 'text');
    events.splice(1, 0, { type: 'phase_artifact', phase: 'sql_builder', artifact: [{ stepId: 3, fullSql: sql, datasetsUsed: ['tickets'], relationshipsUsed: [] }] });
    const { grade, executeQuery } = await run('ts_one_tickets_by_priority', events);
    expect([grade.verdict, grade.failureReason]).toEqual(['pass', null]);
    expect(executeQuery.mock.calls.at(-1)!.slice(0, 2)).toEqual(['conn-support', sql]);
  });

  it('extractFinalSql takes the combine, and a later revision over it', () => {
    expect(extractFinalSql(timed(combinedEvents()))).toBe(COMBINE);
    expect(extractFinalSql(timed([...combinedEvents(), ...combinedEvents({ combine: 'SELECT 1' })]))).toBe('SELECT 1');
  });
});
