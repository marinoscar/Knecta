/**
 * #649: an answer over a model with two connections, `ventas` (database `erp`)
 * and `ops`, through the real grounding, resolver, router, planner and
 * executor. Code picks the connection; what does not fit on one is refused
 * before a warehouse is asked.
 */
import { AnswerSources, type SourceElement } from '../../../ontologies/sources/answer-sources';
import { twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { analytical, answer, buildPack, CROSS_EDGE, grounding, OWN_EDGES, planOf, queriesOf, routerQuery, simple, type Replies, type RunInput } from './shop-world.fixture';

const MODEL_SOURCES = [
  { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
  { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'snowflake' },
];
const element = (over: Partial<SourceElement>): SourceElement => ({
  kind: 'relationship',
  key: CROSS_EDGE.relationshipName,
  reviewStatus: 'needs_review',
  checkStatus: 'inconclusive',
  reasonCode: null,
  inModel: true,
  decidedAt: null,
  ...over,
});
const OPS_SQL = 'SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o GROUP BY o.customer_id';
const opsQuery = (over = {}) => routerQuery({ sql: OPS_SQL, datasetsUsed: ['ops_orders'], measureDatasets: ['ops_orders'], ...over });
const onOps = (statements: Array<{ connectionId: string; database: unknown }>) =>
  statements.length > 0 && statements.every((s) => s.connectionId === 'conn-ops' && s.database === 'ops');

async function ask(replies: Replies, opts: { elements?: SourceElement[]; graphSourceKeys?: Record<string, string>; model?: unknown; edges?: typeof OWN_EDGES } & Partial<RunInput> = {}) {
  const { elements = [element({})], graphSourceKeys, model = twoSourceModel(), edges = [...OWN_EDGES, CROSS_EDGE], ...run } = opts;
  const sources = new AnswerSources({ sources: MODEL_SOURCES, model, elements, graphSourceKeys });
  const { service, resolver } = grounding(edges);
  const question = 'Total amount of the orders of each customer';
  const pack = await buildPack(service, question, { databaseType: sources.commonDatabaseType, sources });
  // As `agent.service.ts` starts such a run: no connection until one is decided
  const at = { connectionId: '', databaseName: '', databaseType: sources.commonDatabaseType };
  return { pack, ...(await answer({ question, pack, resolver, replies, at, ...run, state: { sources, ...run.state } })) };
}

/** Refused with the reason: nothing sent, nothing explained by a model. */
function expectRefused(run: Awaited<ReturnType<typeof ask>>, reason: string) {
  expect(run.state.cannotAnswer).toMatchObject({ reason, detail: expect.any(String) });
  expect(run.statements).toEqual([]);
  expect(run.purposes).not.toContain('narrative');
  expect(run.state.explainerOutput.narrative).toContain(run.state.cannotAnswer.detail);
}

describe('a model with two connections (#649)', () => {
  describe('the context pack', () => {
    it('gives each dataset its connection, from the stored model when the graph names none', async () => {
      const { pack } = await ask({ route: simple(opsQuery()) });
      expect(Object.fromEntries(pack.datasets.map((d) => [d.name, d.sourceKey]))).toEqual({
        orders: 'ventas',
        customers: 'ventas',
        ops_orders: 'ops',
        ops_customers: 'ops',
      });
    });

    it('a dataset neither tells is unknown, not in the first connection, and a question on it is refused', async () => {
      const model = twoSourceModel();
      delete model.semantic_model[0].datasets[2].custom_extensions;
      model.semantic_model[0].datasets[2].source = 'elsewhere.public.orders';
      const run = await ask({ route: simple(opsQuery()) }, { model });
      expect(run.pack.datasets.find((d) => d.name === 'ops_orders')).not.toHaveProperty('sourceKey', 'ventas');
      expectRefused(run, 'connection_unknown');
    });

    it('offers a verified example only when its connection is known', async () => {
      const { pack, calls } = await ask({ route: simple(opsQuery()) });
      expect(pack.verifiedExamples.map((e) => [e.id, e.sourceKey])).toEqual([['vq-erp', 'ventas']]);
      expect(pack.warnings).toContain('verified_examples_without_connection');
      expect(calls[0].messages.join('\n')).toContain('Connection: ventas');
    });
  });

  describe('one connection holds everything the answer needs', () => {
    it('simple tier: runs on the second connection', async () => {
      const run = await ask({ route: simple(opsQuery()) });
      expect(run.state.cannotAnswer).toBeNull();
      expect(onOps(run.statements)).toBe(true);
      expect(run.state.databaseType).toBe('snowflake');
      expect(run.purposes).toEqual(['route', 'narrative']);
    });

    it('analytical tier: the SQL is written, repaired and run for the second connection', async () => {
      const run = await ask(
        { route: analytical(), plan: planOf(['ops_orders']), queries: queriesOf({ sql: OPS_SQL, datasets: ['ops_orders'] }), text: `\`\`\`sql\n${OPS_SQL} \n\`\`\`` },
        { dryRuns: [{ ok: false, error: 'no such column' }] },
      );
      expect(onOps(run.statements)).toBe(true);
      expect(run.statements.map((s) => s.call)).toEqual(['dry_run', 'dry_run', 'execute']);
      expect(run.calls.find((c) => c.purpose === 'query_generation')!.messages.join('\n')).toContain('snowflake');
    });
  });

  describe('refused before a warehouse is asked', () => {
    const across = { route: analytical(), plan: planOf(['ops_orders', 'customers']) };

    it('a relationship between connections that nobody confirmed', async () => {
      expectRefused(await ask(across), 'connection_link_not_checked');
    });

    it.each([
      ['its check passed', element({ checkStatus: 'passed' })],
      ['a person accepted it', element({ reviewStatus: 'accepted', decidedAt: new Date() })],
    ])('a relationship that may be used, as %s: not combined yet', async (_name, e) => {
      expectRefused(await ask(across, { elements: [e] }), 'several_connections');
    });

    it('accepted by a check alone, or rejected, does not count as confirmed', async () => {
      expectRefused(await ask(across, { elements: [element({ reviewStatus: 'accepted' })] }), 'connection_link_not_checked');
      expectRefused(await ask(across, { elements: [element({ checkStatus: 'passed', reviewStatus: 'rejected' })] }), 'connection_link_not_checked');
    });

    it('datasets that no relationship connects', async () => {
      expectRefused(await ask(across, { edges: OWN_EDGES }), 'connections_not_related');
    });

    it('steps that each fit on one connection, but not on the same', async () => {
      expectRefused(await ask({ route: analytical(), plan: planOf(['orders'], ['ops_orders']) }), 'several_connections');
    });

    it('datasets of an earlier result in another connection', async () => {
      expectRefused(await ask({ route: simple(opsQuery()) }, { state: { carriedDatasets: ['orders'] } }), 'several_connections');
    });

    it('SQL that reads the other connection than its step', async () => {
      const sql = 'SELECT o.customer_id, SUM(o.amount) AS total FROM erp.public.orders o GROUP BY o.customer_id';
      expectRefused(await ask({ route: analytical(), plan: planOf(['ops_orders']), queries: queriesOf({ sql, datasets: ['ops_orders'] }) }), 'connection_unknown');
    });

    it('a metric over both connections', async () => {
      const sql = 'SELECT SUM(orders.amount) + SUM(ops_orders.amount) AS total FROM erp.public.orders orders, ops.public.orders ops_orders';
      const run = await ask({ route: simple(routerQuery({ sql, datasetsUsed: ['orders'] })) });
      expect(run.pack.metrics.find((m) => m.name === 'all_revenue')).toMatchObject({ crossSource: true });
      expectRefused(run, 'cross_source_metric');
    });
  });

  it('a repaired statement that leaves the connection is not run', async () => {
    const run = await ask(
      {
        route: analytical(),
        plan: planOf(['ops_orders']),
        queries: queriesOf({ sql: OPS_SQL, datasets: ['ops_orders'] }),
        text: '```sql\nSELECT o.customer_id, 1 AS total FROM erp.public.orders o\n```',
      },
      { dryRuns: [{ ok: false, error: 'no such column' }] },
    );
    expect(run.statements.map((s) => s.call)).toEqual(['dry_run']);
    expect(onOps(run.statements)).toBe(true);
    expect(run.state.cannotAnswer.reason).toBe('connection_unknown');
  });
});
