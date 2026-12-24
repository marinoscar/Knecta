/**
 * #676: a dataset whose query reads several sources is of none of them.
 * `sourceOfDataset` answers null for it, and every reader that asks for "the
 * source of the dataset" has to take that without picking a wrong connection:
 * the helpers of a run, the prompts of the AI steps, the candidates of a
 * relationship between connections, the relationship draft.
 */
import { finalizeRelationshipDrafts, relationshipPromptDatasets } from '../../drafts/relationship-draft';
import { sourceDatasets, codeCandidates } from '../../agent/relationships/cross-source/candidates';
import { knectaValue } from '../../agent/osi/knecta-extensions';
import { CROSS_SOURCE_ENGINE_KEY, datasetPlaceKey, isCrossSourceQueryDataset } from '../dataset-relation';
import { setDatasetQuery, sourceOfDataset, statedSourceKey } from '../dataset-source';
import { connectionOfDataset, engineOfDataset, promptConnection, promptConnectionOfDataset, queryRunTables, queryTableName, withSourceKeys, type RunSource } from '../run-sources';
import { dataset, field, profile, twoSourceDatasets, twoSourceModel } from './two-sources.fixture';

const SOURCES: RunSource[] = [
  { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
  { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'snowflake' },
];
/** In the query of the dataset, and in nothing built from the dataset here. */
const MARKER = 'query_marker_676p';

function across(): any {
  const d: any = dataset('order_customers', 'placeholder', null, [field('id'), field('customer_id'), field('name', 'text')], { primary_key: ['id'] });
  setDatasetQuery(d, `SELECT o.id, o.customer_id, c.name FROM ventas.public.orders o JOIN ops.public.customers c ON c.id = o.customer_id WHERE c.name <> '${MARKER}'`, ['ventas', 'ops']);
  return d;
}
function model(): any {
  const m = twoSourceModel();
  m.semantic_model[0].datasets.push(across());
  return m;
}

describe('where a dataset over several sources is', () => {
  it('is of no source: no connection, no engine of a connection, and its own place', () => {
    const d = across();
    expect(isCrossSourceQueryDataset(d, SOURCES)).toBe(true);
    expect(sourceOfDataset(d, SOURCES)).toBeNull();
    expect(statedSourceKey(d)).toBeNull();
    expect(connectionOfDataset(d, SOURCES)).toBeNull();
    expect(engineOfDataset(d, SOURCES)).toBeNull();
    expect(datasetPlaceKey(d, SOURCES)).toBe(CROSS_SOURCE_ENGINE_KEY);
  });

  it('a table dataset and a query over one source keep their source as place', () => {
    const [orders, , opsOrders] = twoSourceDatasets();
    expect(datasetPlaceKey(orders, SOURCES)).toBe('ventas');
    expect(datasetPlaceKey(opsOrders, SOURCES)).toBe('ops');
    const one: any = dataset('big_orders', 'placeholder', null, [field('id')], { primary_key: ['id'] });
    setDatasetQuery(one, 'SELECT id FROM public.orders', ['ops']);
    expect(isCrossSourceQueryDataset(one, SOURCES)).toBe(false);
    expect(datasetPlaceKey(one, SOURCES)).toBe('ops');
    // With one source nothing is across sources
    expect(isCrossSourceQueryDataset(across(), SOURCES.slice(0, 1))).toBe(false);
  });

  it('is never given a `source_key` when the model gets its keys written', () => {
    const before = model();
    const after = withSourceKeys(before, SOURCES);
    const stored = after.semantic_model[0].datasets.find((d: any) => d.name === 'order_customers');
    expect(statedSourceKey(stored)).toBeNull();
    expect(isCrossSourceQueryDataset(stored, SOURCES)).toBe(true);
    expect(stored.source).toBe(across().source);
  });

  it('is a table of a regeneration under `(query).<dataset>`, with no database of its own', () => {
    expect(queryTableName('order_customers')).toBe('(query).order_customers');
    expect(queryRunTables(['order_customers', 'orders', 'gone'], model(), SOURCES)).toEqual([
      // The run row needs a source: the first, as for any dataset whose source cannot be told. The profile reads the query, not this source
      { sourceKey: 'ventas', database: '', schema: '(query)', table: 'order_customers', queryDataset: 'order_customers' },
    ]);
  });
});

describe('prompts of a model with such a dataset', () => {
  it('name DuckDB and the sources it reads, where a table names its connection', () => {
    const [orders, , opsOrders] = twoSourceDatasets();
    expect(promptConnectionOfDataset(across(), SOURCES)).toBe('query over ventas, ops (DuckDB)');
    expect(promptConnectionOfDataset(across(), SOURCES, { stated: true })).toBe('query over ventas, ops (DuckDB)');
    expect(promptConnectionOfDataset(orders, SOURCES)).toBe(promptConnection('ventas', SOURCES));
    expect(promptConnectionOfDataset(opsOrders, SOURCES, { stated: true })).toBe('ops (Snowflake)');
    // One source: prompts name no connection, as before
    expect(promptConnectionOfDataset(orders, SOURCES.slice(0, 1))).toBeUndefined();
  });

  it('the relationship draft shows it with that place and never its query', () => {
    const { datasets } = relationshipPromptDatasets(model(), { pair: ['order_customers', 'customers'] }, { dataset: new Map(), fields: new Map() } as any, () => false, 100_000, SOURCES);
    expect(datasets.map((d) => [d.name, d.connection])).toEqual(expect.arrayContaining([['order_customers', 'query over ventas, ops (DuckDB)'], ['customers', 'ventas (PostgreSQL)']]));
    expect(JSON.stringify(datasets)).not.toContain(MARKER);
  });
});

describe('a relationship with such a dataset', () => {
  const ctx = (pair: [string, string]) => ({ doc: model(), scope: { pair }, max: 5, form: null, existing: [], exclude: [], takenNames: [], sources: SOURCES });
  const drafted = (from: string, to: string) => ({ description: null, from, to, from_columns: ['customer_id'], to_columns: ['id'], cardinality: 'many_to_one', reason: 'same key' });

  it('drafted to a table of a connection is between sources, whichever connection the table is on', () => {
    for (const to of ['customers', 'ops_customers']) {
      const out = finalizeRelationshipDrafts({ relationships: [drafted('order_customers', to)] }, ctx(['order_customers', to]) as any)!;
      expect(out.dropped).toEqual([]);
      expect(knectaValue(out.drafts[0].fragment, 'cross_source')).toBe(true);
    }
  });

  it('between two tables of one connection is not, as before', () => {
    const out = finalizeRelationshipDrafts({ relationships: [drafted('orders', 'customers')] }, ctx(['orders', 'customers']) as any)!;
    expect(knectaValue(out.drafts[0].fragment, 'cross_source')).toBeUndefined();
  });

  it('is no candidate of the generation between connections: code proposes none for it, and none crashes', () => {
    const datasets = [...twoSourceDatasets(), across()];
    const profiles = [profile('ventas', 'orders', ['id', 'customer_id']), profile('ops', 'customers', ['id'])];
    const known = sourceDatasets(datasets as any, profiles, SOURCES);
    expect(known.map((d) => d.dataset.name)).not.toContain('order_customers');
    expect(codeCandidates(known).some((c) => c.from === 'order_customers' || c.to === 'order_customers')).toBe(false);
  });
});

describe('the engine of formulas over such a dataset', () => {
  it('is DuckDB, where a statement over it runs; a table keeps the engine of its connection', () => {
    const { formulaEngineOfDataset } = jest.requireActual('../run-sources');
    const [orders, , opsOrders] = twoSourceDatasets();
    expect(formulaEngineOfDataset(across(), SOURCES)).toBe('duckdb');
    expect(formulaEngineOfDataset(orders, SOURCES)).toBe('postgresql');
    expect(formulaEngineOfDataset(opsOrders, SOURCES)).toBe('snowflake');
    expect(formulaEngineOfDataset({ name: 'x', source: 'nowhere.s.t' }, SOURCES)).toBeNull();
  });
});
