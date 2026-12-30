/**
 * #649: a Standard answer over several connections. Code splits the plan, one
 * query runs per connection, and DuckDB (a real one here) joins the complete
 * results on the declared relationship. Figures are computed by hand in
 * `combined-answer.fixture.ts`.
 */
import { Logger } from '@nestjs/common';
import { StatementTimeoutError } from '../../../connections/drivers/duckdb-tables';
import { DuckDBSession } from '../../../connections/drivers/duckdb.util';
import { twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { sourcesMetadata } from '../agent.service';
import { checkAllQueryJoins } from '../utils/join-check';
import {
  askAcross, CUSTOMER_ROWS, CUSTOMERS, link, MODEL_SOURCES, OPS_ORDERS, OPS_ROWS, partQuery, type CombinedInput,
} from './combined-answer.fixture';
import { CROSS_EDGE, edge, OWN_EDGES, planOf, routerQuery, simple } from './shop-world.fixture';

const sql = (text: string) => `\`\`\`sql\n${text}\n\`\`\``;
type Run = Awaited<ReturnType<typeof askAcross>>;
const resultOf = (run: Run, stepId = 1) => run.state.stepResults.find((s: any) => s.stepId === stepId);
const rowsOf = (run: Run, stepId = 1) => resultOf(run, stepId).sqlResult?.rows.map((r: unknown[]) => r.map((v) => (v === null || Number.isNaN(Number(v)) ? v : Number(v))));

function expectNoAnswer(run: Run, reason: string, detail: RegExp) {
  expect(run.state.cannotAnswer).toMatchObject({ reason, detail: expect.stringMatching(detail) });
  expect(run.purposes).not.toContain('narrative');
}

describe('an answer over several connections (#649)', () => {
  it('reads each connection once, joins in memory, and gives the hand-computed figures', async () => {
    const run = await askAcross();
    expect(run.state.cannotAnswer).toBeNull();
    expect(rowsOf(run)).toEqual([['Ana', 150.5], ['Berta', 80]]);
    // Code split the plan: one route, one plan, one generation, one combine, one narrative
    expect(run.purposes).toEqual(['route', 'plan_generation', 'query_generation', 'combine_step_1', 'narrative']);
    expect(run.statements.map((s) => [s.call, s.connectionId, s.database])).toEqual([
      ['dry_run', 'conn-ops', 'ops'], ['execute', 'conn-ops', 'ops'],
      ['dry_run', 'conn-ventas', 'erp'], ['execute', 'conn-ventas', 'erp'],
    ]);
    // No statement holds a table of the other connection
    for (const s of run.statements) expect(s.sql.includes('erp.') !== s.sql.includes('ops.')).toBe(true);
  });

  it('gives the joined result its number formats, in the message and in step_result (NF.1)', async () => {
    const run = await askAcross();
    const formats = resultOf(run).columns.map((c: any) => c.format);
    expect(formats[0]).toBeUndefined();
    expect(formats[1]).toMatchObject({ kind: 'number' });
    const event = run.events.find((e: any) => e.type === 'step_result' && e.stepId === 1);
    expect(event.formats).toEqual([null, formats[1]]);
  });

  it('records the connection of each query, the join and its counts; the parts are marked', async () => {
    const run = await askAcross();
    expect(run.state.stepResults.map((s: any) => [s.stepId, s.sourceKey, s.partOf])).toEqual([[2, 'ops', 1], [3, 'ventas', 1], [1, undefined, undefined]]);
    expect(resultOf(run).combine).toEqual({
      inputs: [
        { stepId: 2, sourceKey: 'ops', datasets: ['ops_orders'], rowCount: 3 },
        { stepId: 3, sourceKey: 'ventas', datasets: ['customers'], rowCount: 3 },
      ],
      links: [{ relationship: 'ops_orders_erp_customers', from: 'ops_orders', to: 'customers', fromKeys: 3, toKeys: 3, matchedKeys: 2, unmatchedRows: 1, toFiltered: false }],
    });
    const { evidence } = run.state.explainerOutput;
    expect(evidence.queries.map((q: any) => [q.engine, q.sourceKey])).toEqual([['warehouse', 'ops'], ['warehouse', 'ventas'], ['duckdb', undefined]]);
    expect(evidence.joins).toEqual([expect.objectContaining({ relationship: 'ops_orders_erp_customers', from: 'ops_orders', to: 'customers' })]);
    // `revenue` is SUM(orders.amount) of the other connection's `orders`
    expect(evidence.metrics.map((m: any) => m.name)).not.toContain('revenue');
    expect(evidence.datasets).toEqual(['ops_orders', 'customers']);
    expect(run.state.explainerOutput.dataLineage.datasets).toEqual(['ops_orders', 'customers']);
    const caveats = JSON.stringify(evidence.caveats);
    expect(caveats).toContain('joins data of several connections');
    expect(caveats).toContain('1 row read from ops_orders has no match in customers');
    // The benchmark's rule holds for the combine too
    expect(checkAllQueryJoins(run.state.querySpecs, run.state.joinPlan)).toEqual([]);
  });

  it('message metadata names the connections used, first one first', async () => {
    const run = await askAcross();
    const { sources } = run.state;
    expect(sourcesMetadata(sources, run.state.executedQueries)).toEqual({
      sourcesUsed: [{ sourceKey: 'ops', label: sources!.label('ops') }, { sourceKey: 'ventas', label: sources!.label('ventas') }],
      crossSource: true,
    });
    expect(sourcesMetadata(sources, [{ sourceKey: 'ops' }])).not.toHaveProperty('crossSource');
    expect(sourcesMetadata(null, [{}])).toEqual({});
  });

  it('a simple question that needs two connections goes through the full path', async () => {
    const query = routerQuery({
      sql: 'SELECT c.name, SUM(o.amount) AS total FROM ops.public.orders o JOIN erp.public.customers c ON o.customer_id = c.id GROUP BY c.name',
      datasetsUsed: ['ops_orders', 'customers'],
    });
    const run = await askAcross({ replies: { route: simple(query) } });
    expect(rowsOf(run)).toEqual([['Ana', 150.5], ['Berta', 80]]);
    expect(run.purposes).toContain('plan_generation');
    expect(run.statements.some((s) => s.sql.includes('JOIN'))).toBe(false);
  });

  it('steps planned per connection are joined, not answered side by side', async () => {
    const run = await askAcross({ replies: { plan: planOf(['ops_orders'], ['customers']) } });
    // The two steps become step 1, whose parts are 2 and 3
    expect(run.state.stepResults.map((s: any) => [s.stepId, s.partOf])).toEqual([[2, 1], [3, 1], [1, undefined]]);
    expect(rowsOf(run)).toEqual([['Ana', 150.5], ['Berta', 80]]);
  });

  describe('fan-out', () => {
    // Credit is one figure per customer; customer 1 has two order rows
    const opsRows = partQuery(2, 'SELECT o.customer_id AS link_1_k1, o.amount FROM ops.public.orders o', ['ops_orders']);
    const customers = partQuery(3, 'SELECT c.id AS link_1_k1, c.name, SUM(c.id) AS credit FROM erp.public.customers c GROUP BY c.id, c.name', ['customers'], { measureDatasets: ['customers'] });
    const data = {
      'conn-ops': { columns: ['link_1_k1', 'amount'], rows: [[1, '100.10'], [1, '50.40'], [2, '80.00']] },
      'conn-ventas': { columns: ['link_1_k1', 'name', 'credit'], rows: [[1, 'Ana', '500'], [2, 'Berta', '40']] },
    };
    const trap = sql('SELECT SUM(c.credit) AS credit, SUM(o.amount) AS amount FROM step_2 o JOIN step_3 c ON o.link_1 = c.link_1');
    const right = sql(
      'WITH o AS (SELECT link_1, SUM(amount) AS amount FROM step_2 GROUP BY link_1) SELECT SUM(c.credit) AS credit, SUM(o.amount) AS amount FROM o JOIN step_3 c ON o.link_1 = c.link_1',
    );
    const ask = (combine: string[]) => askAcross({ data, replies: { queries: { queries: [opsRows, customers] }, combine } });

    it('a measure of the "one" side that the join would multiply is repaired', async () => {
      const run = await ask([trap, right]);
      // By hand: 500 + 40, not 500 + 500 + 40; 100.10 + 50.40 + 80
      expect(rowsOf(run)).toEqual([[540, 230.5]]);
      expect(run.purposes).toContain('sql_repair_combine_step_1');
      expect(resultOf(run).repaired).toBe(true);
    });

    it('and is never shown when the repair makes it again', async () => {
      const run = await ask([trap]);
      expectNoAnswer(run, 'combine_failed', /./);
      expect(resultOf(run).sqlResult).toBeUndefined();
    });
  });

  describe('a join that is not the declared one', () => {
    it.each([
      ['on another column', 'SELECT c.name, SUM(o.amount) AS total FROM step_2 o JOIN step_3 c ON o.orders = c.link_1 GROUP BY c.name'],
      ['on none', 'SELECT c.name, SUM(o.amount) AS total FROM step_2 o CROSS JOIN step_3 c GROUP BY c.name'],
      ['in a comma list', 'SELECT c.name, SUM(o.amount) AS total FROM step_2 o, step_3 c GROUP BY c.name'],
      ['with a table that is not there', 'SELECT c.name, SUM(o.amount) AS total FROM step_2 o JOIN customers c ON o.link_1 = c.link_1 GROUP BY c.name'],
    ])('%s: one repair, then an honest refusal', async (_name, wrong) => {
      const repaired = await askAcross({ replies: { combine: [sql(wrong), sql('SELECT c.name, SUM(o.amount) AS total FROM step_2 o JOIN step_3 c ON o.link_1 = c.link_1 GROUP BY c.name ORDER BY 2 DESC')] } });
      expect(rowsOf(repaired)).toEqual([['Ana', 150.5], ['Berta', 80]]);
      const run = await askAcross({ replies: { combine: [sql(wrong)] } });
      expectNoAnswer(run, 'combine_failed', /connections/);
      expect(run.purposes.filter((p) => p?.includes('combine_step'))).toEqual(['combine_step_1', 'sql_repair_combine_step_1']);
    });
  });

  it.each(['exec', 'query', 'queryCapped'] as const)('a combine past its time limit (%s) refuses the answer and says so, with no repair', async (step) => {
    const spy = jest.spyOn(DuckDBSession.prototype, step).mockRejectedValue(new StatementTimeoutError());
    if (step === 'exec') jest.spyOn(DuckDBSession.prototype as any, 'applyLimits').mockResolvedValue(undefined);
    const run = await askAcross().finally(() => jest.restoreAllMocks());
    expect(spy).toBeDefined();
    expectNoAnswer(run, 'combine_failed', /passed the time limit/);
    expect(resultOf(run).error).toContain('the combine statement passed its time limit');
    expect(resultOf(run).combine?.links ?? []).toEqual(step === 'queryCapped' ? [expect.any(Object)] : []);
    expect(run.purposes).not.toContain('sql_repair_combine_step_1');
  });

  describe('complete, or not at all', () => {
    it('a cut result is refused, names the side, and nothing is combined', async () => {
      const run = await askAcross({ combineInputRowCap: 2 });
      expectNoAnswer(run, 'input_truncated', /ops_orders/);
      expect(run.state.cannotAnswer.detail).toMatch(/2/);
      expect(run.state.cannotAnswer.detail).toMatch(/narrow|Deep research/i);
      expect(run.purposes.some((p) => p?.startsWith('combine_step'))).toBe(false);
    });

    it('a query without the key column is written again once, then refused before a warehouse is asked', async () => {
      const without = partQuery(2, 'SELECT SUM(o.amount) AS amount FROM ops.public.orders o', ['ops_orders']);
      const again = await askAcross({ replies: { queryRounds: [{ queries: [without, CUSTOMERS] }, { queries: [OPS_ORDERS, CUSTOMERS] }] } });
      expect(rowsOf(again)).toEqual([['Ana', 150.5], ['Berta', 80]]);
      const run = await askAcross({ replies: { queries: { queries: [without, CUSTOMERS] } } });
      expectNoAnswer(run, 'combine_failed', /./);
      expect(run.statements).toEqual([]);
    });

    it('no key in common is a caveat, never a plain empty answer', async () => {
      const run = await askAcross({ data: { 'conn-ventas': { columns: ['link_1_k1', 'name'], rows: [[70, 'Ana'], [80, 'Berta']] } } });
      expect(run.state.cannotAnswer).toBeNull();
      expect(rowsOf(run)).toEqual([]);
      expect(JSON.stringify(run.state.explainerOutput.evidence.caveats)).toContain('no key of ops_orders matched a key of customers');
    });

    it.each([
      ['1.50 and 1.5', [['1.50', '10', '1']], [['1.5', 'Ana']], [['Ana', 10]]],
      ['1 and 1.000', [['1', '10', '1']], [['1.000', 'Ana']], [['Ana', 10]]],
    ])('keys of another scale match: %s', async (_name, ops, erp, expected) => {
      const run = await askAcross({
        data: { 'conn-ops': { columns: OPS_ROWS.columns, rows: ops }, 'conn-ventas': { columns: CUSTOMER_ROWS.columns, rows: erp } },
      });
      expect(rowsOf(run)).toEqual(expected);
    });

    it('keys that cannot be compared exactly are refused', async () => {
      const run = await askAcross({ data: { 'conn-ops': { columns: OPS_ROWS.columns, rows: [['1e30', '10', '1']] } } });
      expectNoAnswer(run, 'combine_failed', /./);
    });
  });

  it('three connections, joined through two declared relationships', async () => {
    const model: any = twoSourceModel();
    const [semantic] = model.semantic_model;
    const third = structuredClone(semantic.datasets.find((d: any) => d.name === 'ops_customers'));
    third.source = 'crm.public.customers';
    third.custom_extensions = (third.custom_extensions ?? []).map((e: any) => ({ ...e, data: e.data.replace(/"ops"/g, '"crm"') }));
    semantic.datasets = semantic.datasets.map((d: any) => (d.name === 'ops_customers' ? third : d));
    const crm = edge('customers_crm', 'customers', 'ops_customers');
    const run = await askAcross({
      model,
      modelSources: [...MODEL_SOURCES, { key: 'crm', connectionId: 'conn-crm', databaseName: 'crm', dbType: 'postgresql' }],
      edges: [OWN_EDGES[0], CROSS_EDGE, { ...crm, fromColumns: ['id'] }],
      elements: [link(CROSS_EDGE.relationshipName), link('customers_crm')],
      data: { 'conn-ventas': { columns: ['link_1_k1', 'link_2_k1', 'name'], rows: [[1, 1, 'Ana'], [2, 2, 'Berta'], [3, 3, 'Carla']] }, 'conn-crm': { columns: ['link_2_k1', 'segment'], rows: [[1, 'Gold'], [2, 'Basic']] } },
      replies: {
        plan: planOf(['ops_orders', 'customers', 'ops_customers']),
        queries: {
          queries: [
            OPS_ORDERS,
            partQuery(3, 'SELECT c.id AS link_1_k1, c.id AS link_2_k1, c.name FROM erp.public.customers c', ['customers']),
            partQuery(4, 'SELECT c.id AS link_2_k1, c.name AS segment FROM crm.public.customers c', ['ops_customers']),
          ],
        },
        combine: [sql('SELECT s.segment, SUM(o.amount) AS total FROM step_2 o JOIN step_3 c ON o.link_1 = c.link_1 JOIN step_4 s ON c.link_2 = s.link_2 GROUP BY s.segment ORDER BY total DESC')],
      },
    } as CombinedInput & { data: any });
    expect(run.state.cannotAnswer).toBeNull();
    expect([...new Set(run.statements.map((s) => s.connectionId))].sort()).toEqual(['conn-crm', 'conn-ops', 'conn-ventas']);
    expect(rowsOf(run)).toEqual([['Gold', 150.5], ['Basic', 80]]);
  });

  describe('still refused, before a warehouse is asked', () => {
    it.each([
      ['an unchecked relationship', { elements: [link(CROSS_EDGE.relationshipName, { checkStatus: 'inconclusive' })] }, 'connection_link_not_checked'],
      ['no relationship', { edges: OWN_EDGES }, 'connections_not_related'],
    ])('%s', async (_name, opts, reason) => {
      const run = await askAcross(opts as CombinedInput);
      expectNoAnswer(run, reason, /./);
      expect(run.statements).toEqual([]);
    });
  });

  it('a metric over both connections is not computed in the combine', async () => {
    const run = await askAcross({
      replies: {
        plan: planOf(['ops_orders', 'orders', 'customers']),
        combine: [sql('SELECT SUM(orders.amount) + SUM(ops_orders.amount) AS total FROM step_3 orders JOIN step_2 ops_orders ON orders.link_1 = ops_orders.link_1')],
        queries: {
          queries: [
            OPS_ORDERS,
            partQuery(3, 'SELECT c.id AS link_1_k1, SUM(o.amount) AS amount FROM erp.public.customers c JOIN erp.public.orders o ON o.customer_id = c.id GROUP BY c.id', ['orders', 'customers'], { relationshipsUsed: ['orders_customers'], measureDatasets: ['orders'] }),
          ],
        },
      },
      data: { 'conn-ventas': { columns: ['link_1_k1', 'amount'], rows: [[1, '50.30'], [2, '5.50']] } },
    });
    expectNoAnswer(run, 'cross_source_metric', /all_revenue/);
  });

  it('writes no value, statement or question to the logs', async () => {
    const lines: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' '))),
    );
    try {
      await askAcross();
      await askAcross({ combineInputRowCap: 2 });
      await askAcross({ replies: { combine: [sql("SELECT 'Ana' FROM step_2 o, step_3 c")] } });
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    const text = lines.join('\n');
    for (const secret of ['Ana', 'Berta', '150.5', '80.00', 'SELECT', 'Total amount']) expect(text).not.toContain(secret);
  });

  it('a question on one connection of the same model is answered as before, with no combine', async () => {
    const run = await askAcross({
      replies: {
        plan: planOf(['ops_orders']),
        queries: { queries: [partQuery(1, 'SELECT o.customer_id, SUM(o.amount) AS amount FROM ops.public.orders o GROUP BY o.customer_id', ['ops_orders'])] },
      },
    });
    expect(run.purposes).toEqual(['route', 'plan_generation', 'query_generation', 'narrative']);
    expect(run.state.stepResults).toEqual([expect.not.objectContaining({ combine: expect.anything() })]);
  });
});
