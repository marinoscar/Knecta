/**
 * #676: a question over a dataset whose query reads two connections, through
 * the real grounding, resolver, router, planner and executor. The dataset is
 * on no connection: for routing it is of the stand-in source of DuckDB, and
 * its statements are sent to that connection id, where the wrapped discovery
 * service (`withQueryDatasets`) loads its tables and runs them. Here the
 * warehouse is scripted; the wrapping on real engines is in
 * `test/dataset-query-cross-source.pg.integration.spec.ts`.
 */
import { AnswerSources } from '../../../ontologies/sources/answer-sources';
import { CROSS_SOURCE_ENGINE_CONNECTION, CROSS_SOURCE_ENGINE_KEY } from '../../../semantic-models/sources/dataset-relation';
import { twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { analytical, answer, buildPack, grounding, planOf, queriesOf, routerQuery, simple, type Replies } from './shop-world.fixture';

/**
 * In the stored query of the dataset. No statement the agent sends holds it: code puts the query in
 * front at the warehouse boundary. (The graph of this fixture hands out `source` as stored, which the
 * real graph never does for a query dataset, so prompts are not searched for it here: #674's specs do.)
 */
const MARKER = 'query_marker_676a';

jest.mock('../../../semantic-models/sources/__tests__/two-sources.fixture', () => {
  const actual = jest.requireActual('../../../semantic-models/sources/__tests__/two-sources.fixture');
  const { setDatasetQuery } = jest.requireActual('../../../semantic-models/sources/dataset-source');
  const across = () => {
    const d = actual.dataset('order_customers', 'placeholder', null, [actual.field('id'), actual.field('amount', 'numeric'), actual.field('name', 'text')], { primary_key: ['id'] });
    setDatasetQuery(
      d,
      "SELECT o.id, o.amount, c.name FROM ventas.public.orders o JOIN ops.public.customers c ON c.id = o.customer_id WHERE c.name <> 'query_marker_676a'",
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

const MODEL_SOURCES = [
  { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
  { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'snowflake' },
];
const SQL = 'SELECT c.name, SUM(c.amount) AS total FROM order_customers c GROUP BY c.name';
const NAMES = ['orders', 'customers', 'ops_orders', 'ops_customers', 'order_customers'];

async function ask(replies: Replies, question = 'Total amount of the order customers by name') {
  const sources = new AnswerSources({ sources: MODEL_SOURCES, model: twoSourceModel(), elements: [] });
  const { service, resolver } = grounding();
  const pack = await buildPack(service, question, { databaseType: sources.commonDatabaseType, sources });
  const at = { connectionId: '', databaseName: '', databaseType: sources.commonDatabaseType };
  return { pack, sources, ...(await answer({ question, pack, resolver, replies, at, state: { sources, ontologyDatasetNames: NAMES } })) };
}

const inEngine = (statements: Array<{ connectionId: string }>) => statements.length > 0 && statements.every((s) => s.connectionId === CROSS_SOURCE_ENGINE_CONNECTION);

describe('a question over a dataset whose query reads two connections (#676)', () => {
  it('the dataset is of the stand-in source of DuckDB, and a statement over it is routed there', () => {
    const sources = new AnswerSources({ sources: MODEL_SOURCES, model: twoSourceModel(), elements: [] });
    expect(sources.sourceKeyOf('order_customers')).toBe(CROSS_SOURCE_ENGINE_KEY);
    expect(sources.forDatasets(['order_customers'])).toMatchObject({ status: 'source', source: { sourceKey: CROSS_SOURCE_ENGINE_KEY, connectionId: CROSS_SOURCE_ENGINE_CONNECTION, databaseType: 'duckdb' } });
    expect(sources.forSql(SQL)).toMatchObject({ status: 'source', source: { connectionId: CROSS_SOURCE_ENGINE_CONNECTION } });
    // With a table of a connection it is a question across connections, which code splits (#649)
    expect(sources.forDatasets(['order_customers', 'orders'])).toMatchObject({ status: 'cross_source' });
    // The datasets of one connection are placed as before
    expect(sources.forDatasets(['ops_orders'])).toMatchObject({ status: 'source', source: { sourceKey: 'ops', connectionId: 'conn-ops' } });
  });

  it('simple tier: the statement names the dataset and is sent to DuckDB, never with its query', async () => {
    const run = await ask({ route: simple(routerQuery({ sql: SQL, datasetsUsed: ['order_customers'], measureDatasets: ['order_customers'] })) });
    expect(run.state.cannotAnswer).toBeNull();
    expect(inEngine(run.statements)).toBe(true);
    expect(run.statements.map((s) => s.call)).toEqual(['dry_run', 'execute']);
    expect(run.statements.every((s) => s.sql.includes('order_customers') && !s.sql.includes(MARKER))).toBe(true);
    expect(run.state.databaseType).toBe('duckdb');
    expect(run.purposes).toEqual(['route', 'narrative']);
  });

  it('analytical tier: the SQL is written for DuckDB and run there', async () => {
    const run = await ask({ route: analytical(), plan: planOf(['order_customers']), queries: queriesOf({ sql: SQL, datasets: ['order_customers'] }) });
    expect(run.state.cannotAnswer).toBeNull();
    expect(inEngine(run.statements)).toBe(true);
    expect(run.calls.find((c) => c.purpose === 'query_generation')!.messages.join('\n').toLowerCase()).toContain('duckdb');
  });
});
