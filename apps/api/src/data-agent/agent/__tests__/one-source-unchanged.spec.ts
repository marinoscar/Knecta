/**
 * #649: a model with one connection is answered as before it could have
 * several. The snapshot was written by the code before #649: the context
 * pack, every prompt, the model calls and the statements sent to the
 * warehouse. A change of the snapshot is a change of what models are told.
 * Written again for #855 only: the "Today" section of three prompts.
 */
import { DuckDBSession } from '../../../connections/drivers/duckdb.util';
import { ResearchBudget } from '../research/budget';
import { combineFindings } from '../research/combine';
import { analytical, answer, buildPack, grounding, planOf, queriesOf, routerQuery, simple } from './shop-world.fixture';

const QUESTION = 'Total amount of the orders of each customer by name, and revenue';
const JOINED =
  'SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o JOIN public.customers c ON o.customer_id = c.id GROUP BY o.customer_id';

beforeAll(() => {
  jest.useFakeTimers({
    now: new Date('2026-01-15T12:00:00Z'),
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'],
  });
});
afterAll(() => jest.useRealTimers());

describe('one connection: nothing of an answer changes (#649)', () => {
  it('the context pack', async () => {
    const pack: any = await buildPack(grounding().service, QUESTION);
    delete pack.timings;
    expect(pack).toMatchSnapshot();
  });

  it.each([
    ['simple tier', { route: simple(routerQuery({ sql: JOINED, datasetsUsed: ['orders', 'customers'], relationshipsUsed: ['orders_customers'] })) }, undefined],
    [
      'analytical tier with a repaired statement',
      { route: analytical(), plan: planOf(['orders', 'customers']), queries: queriesOf({ sql: JOINED, datasets: ['orders', 'customers'], relationships: ['orders_customers'] }), text: `\`\`\`sql\n${JOINED} \n\`\`\`` },
      [{ ok: false, error: 'column "nope" does not exist' }],
    ],
    ['analytical tier, two unconnected datasets', { route: analytical(), plan: planOf(['orders', 'ops_orders']) }, undefined],
  ])('prompts, model calls and statements: %s', async (_name, replies, dryRuns) => {
    const { service, resolver } = grounding();
    const pack = await buildPack(service, QUESTION);
    const run = await answer({ question: QUESTION, pack, resolver, replies, dryRuns });
    expect({ calls: run.calls, statements: run.statements, answer: run.state.explainerOutput?.narrative, cannotAnswer: run.state.cannotAnswer }).toMatchSnapshot();
  });

  it('the combine of a Deep research run', async () => {
    const seen: any[] = [];
    const events: any[] = [];
    const reply = (content: string) => ({
      invoke: async (messages: any[]) => {
        seen.push(messages.map((m) => m.content));
        return { content };
      },
    });
    const dep = (id: string, rows: unknown[][]) => ({
      subQuestionId: id,
      findingId: `f-${id}`,
      text: `step ${id}`,
      sql: `SELECT segment, n FROM t_${id}`,
      engine: 'warehouse' as const,
      data: { columns: ['segment', 'n'], rows, rowCount: rows.length, truncated: false },
    });
    const validateQuery = jest.fn(async (..._args: unknown[]) => ({ data: { ok: true } }));
    const out = await combineFindings(
      {
        subQuestion: { id: 'sq3', text: 'Change by segment', purpose: 'change', dependsOn: ['sq1', 'sq2'], concepts: [] },
        dependencies: [dep('sq1', [['A', 1], ['B', '2.50'], [null, 3]]), dep('sq2', [['A', 4], ['B', 6]])],
        rowCap: 500,
        reason: 'push_down_failed_validation',
      },
      {
        writeLlm: reply('```sql\nSELECT * FROM elsewhere\n```'),
        repairLlm: reply('```sql\nSELECT a.segment, b.n - a.n AS change FROM finding_sq1 a JOIN finding_sq2 b ON a.segment = b.segment ORDER BY 1\n```'),
        tracer: { trace: async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn(), trace: {} }) } as any,
        emit: (e) => events.push(e),
        budget: new ResearchBudget({ maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 3, budgetUsd: 2, intermediateRowCap: 10000 }),
        counter: { queries: 0, llmCalls: 0 },
        openSession: () => DuckDBSession.createInMemory(),
        warehouse: { discoveryService: { validateQuery }, connectionId: 'conn-1', databaseName: 'db' },
      },
    );
    expect({ seen, events, data: out.data, combine: out.combine, dryRun: validateQuery.mock.calls }).toMatchSnapshot();
  });
});
